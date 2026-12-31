import { accessSync, chmodSync, constants, mkdirSync } from "node:fs";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createContext } from "./context.js";
import { openDataDatabase } from "./db/database.js";
import { errorSummary } from "./http.js";
import { FrontDoor } from "./https/door.js";
import { logger } from "./logger.js";
import { readRelease } from "./release.js";
import { startScheduler } from "./scheduler.js";
import { assertSupportedNode } from "./runtime.js";
import { resetAdminIfRequested } from "./users/recovery.js";
import { makeBackup, verifyBackup } from "./cli/backup.js";
import { rotateKey } from "./cli/rotateKey.js";
import { stopServer } from "./cli/stop.js";
import { prepareKeys, startPresence } from "./security/keys.js";
import { loadMasterKey, SecretBox } from "./security/secretBox.js";

/** Commands the same entry point runs instead of the server: `node dist/index.js <command>`. */
const COMMANDS = ["stop", "rotate-key", "backup", "verify-backup"] as const;

async function main(): Promise<void> {
  assertSupportedNode();
  const release = readRelease();
  const config = loadConfig(process.env, release.version, release.codename);
  const command = process.argv[2];
  if (command === "stop") {
    process.exit(await stopServer({ dataDir: config.dataDir, install: config.install, say: (line) => process.stdout.write(`${line}\n`) }));
  }
  if (command === "rotate-key") {
    const newSecretKey = process.env.NERDPOLL_NEW_SECRET_KEY?.trim() || undefined;
    process.exit(rotateKey({ dataDir: config.dataDir, secretKey: config.secretKey, newSecretKey, say: (line) => process.stdout.write(`${line}\n`) }));
  }
  if (command === "backup" || command === "verify-backup") {
    const say = (line: string) => process.stdout.write(`${line}\n`);
    const extra = process.argv.slice(3);
    if (extra.length > 1 || (command === "verify-backup" && extra.length !== 1)) {
      process.stderr.write(command === "backup" ? "Usage: backup [destination file or folder]\n" : "Usage: verify-backup <file>, or verify-backup - to read the backup from standard input.\n");
      process.exit(2);
    }
    const options = { dataDir: config.dataDir, secretKey: config.secretKey, say };
    process.exit(command === "backup" ? await makeBackup({ ...options, destination: extra[0] }) : await verifyBackup({ ...options, file: extra[0]!, input: process.stdin }));
  }
  if (command !== undefined) {
    process.stderr.write(`Unknown command. Run with no command to start the server, or with one of: ${COMMANDS.join(", ")}.\n`);
    process.exit(2);
  }
  try {
    mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
    accessSync(config.dataDir, constants.W_OK);
  } catch {
    throw new Error(
      config.install === "docker"
        ? "The data directory is not writable. A bind mount must be owned by uid 1001 (sudo chown -R 1001:1001 <dir>), or use a named volume."
        : "The data directory is not writable by the user running NerdPoll. Set NERDPOLL_DATA_DIR to a directory this user owns.",
    );
  }
  try {
    chmodSync(config.dataDir, 0o700);
  } catch {
    // A mounted volume may not allow chmod. The files inside are still 0600.
  }

  const box = new SecretBox(loadMasterKey(config.dataDir, config.secretKey));
  const db = openDataDatabase(config.dataDir);
  const keyStatus = prepareKeys(db, box);
  if (keyStatus === "mismatch" || keyStatus === "unknown") {
    logger.warn("The secret key is not the one this database was saved with: stored secrets cannot be read until the right key is restored or each secret is entered again.");
  }
  const stopPresence = startPresence(db);
  const ctx = createContext(config, db, box);

  // An HA master holds the master's accounts, and changes none of them (#165).
  if (ctx.cluster.role !== "standby") {
    await ctx.users.ensureBuiltinAdmin(config.dataDir, config.initialAdminPassword);
    await resetAdminIfRequested(ctx, process.env.NERDPOLL_RESET_ADMIN);
  } else if (process.env.NERDPOLL_RESET_ADMIN) logger.warn("NERDPOLL_RESET_ADMIN does nothing on an HA master, whose accounts are the master's. Set it on the master.");

  // First of all, a master asks the HA master whether it took over in the meantime.
  await ctx.cluster.start();

  // Scans the last process left queued or running go on where they left off (#110). A slave has none of its own (#162).
  const interrupted = ctx.cluster.active ? ctx.discovery.resumeInterrupted() : 0;
  if (interrupted > 0) logger.info("Resuming scans left by the last shutdown", { count: interrupted });
  const cryptoInterrupted = ctx.cluster.active ? ctx.cryptoScans.resumeInterrupted() : 0;
  if (cryptoInterrupted > 0) logger.info("Resuming crypto scans left by the last shutdown", { count: cryptoInterrupted });

  // A question cannot be taken up again: the run says so, and what it learned stays.
  if (ctx.cluster.active) {
    ctx.aiStore.closeInterrupted();
    ctx.agentInstalls.closeInterrupted();
    // The names NerdPoll (#291) and the imported MIBs (#286) have for devices an earlier version stored.
    ctx.devices.nameByMibs((oid) => ctx.mibs.namesOf(oid), new Map());
  }

  await ctx.messages.sync();

  const stopScheduler = config.scheduler ? startScheduler(ctx) : () => undefined;
  const app = createApp(ctx);
  const server = new FrontDoor(app);
  // Before the port opens: with HTTPS on, not one request is answered over plain HTTP.
  ctx.https.open(server);
  server.listen(config.port, config.host, () => {
    logger.info("NerdPoll1337 is listening", { host: config.host, port: config.port, https: server.secure, version: config.version, install: config.install });
  });
  server.onError((error) => {
    logger.error("The HTTP server failed", { error: errorSummary(error) });
    process.exit(1);
  });

  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info("Shutting down", { signal });
    stopScheduler();
    const force = setTimeout(() => process.exit(1), 15000);
    force.unref();
    server.close(() => {
      void Promise.all([ctx.messages.stop(), ctx.cluster.stop(), ctx.discovery.stop(), ctx.cryptoScans.stop(), ctx.ai.stop(), ctx.agents.stop()])
        .catch(() => undefined)
        // A delivery under way finishes; the rest wait in the database for the next start.
        .then(async () => {
          ctx.feeds.stop();
          await ctx.feeds.idle();
          ctx.webhooks.stop();
          await ctx.webhooks.idle();
          // A NetBox sync under way finishes; the next scan or Sync now picks up from NetBox as it is.
          await ctx.netbox.idle();
        })
        .finally(() => {
          stopPresence();
          db.close();
          process.exit(0);
        });
    });
    server.closeAllConnections();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((error: unknown) => {
  logger.error("NerdPoll1337 could not start", { error: errorSummary(error) });
  process.exit(1);
});
