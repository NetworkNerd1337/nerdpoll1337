// The upgrade path (#52). These rows run a NerdPoll of their own (ownServer.ts)
// on a database the first build left: migration 1 only, written here with the
// first build's schema and its stored formats (AES-256-GCM "v1" values bound to
// their row and field, and its weaker scrypt password hash), so a change to how
// secrets or passwords are stored that breaks old installs fails here.
import { createCipheriv, randomBytes, scryptSync } from "node:crypto";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ADMIN_PASSWORD, expect, NERDGRAM_TOKEN, NERDGRAM_URL, test, openSettings } from "./lab.js";
import { OwnServer } from "./ownServer.js";

test.describe.configure({ mode: "serial" });

const MIGRATIONS_JS = fileURLToPath(new URL("../../server/dist/db/migrations.js", import.meta.url));
/** A placeholder authenticator secret, base32. Tests only. */
const MFA_SECRET = "KRUGS4ZANFZSAYJAOBWGCY3FNBXWYZDFOI";
const AT = "2026-01-01T00:00:00.000Z";

let server: OwnServer;
let scratch = "";

/** A secret as the first build stored it: v1:<iv>:<tag>:<ciphertext>, base64url, with its row and field as associated data. */
function firstBuildSecret(key: Buffer, plain: string, context: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(context, "utf8"));
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), body.toString("base64url")].join(":");
}

/** The first build's password hash: scrypt N=2^15, r=8, p=1. */
function firstBuildPasswordHash(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password.normalize("NFKC"), salt, 64, { N: 2 ** 15, r: 8, p: 1, maxmem: 128 * 2 ** 15 * 8 * 2 });
  return ["scrypt", 2 ** 15, 8, 1, salt.toString("base64url"), hash.toString("base64url")].join("$");
}

/** The data folder the first build left: its key file, and a database at migration 1 with an admin, an inventory, a credential, and a NerdGram connection. */
async function firstBuildDataFolder(dataDir: string): Promise<void> {
  const key = randomBytes(32);
  writeFileSync(join(dataDir, "secret.key"), `${key.toString("hex")}\n`, { mode: 0o600 });
  const { MIGRATIONS } = (await import(pathToFileURL(MIGRATIONS_JS).href)) as { MIGRATIONS: { id: number; name: string; sql: string }[] };
  const first = MIGRATIONS.find((migration) => migration.id === 1)!;
  const db = new DatabaseSync(join(dataDir, "nerdpoll.db"));
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
  db.exec(first.sql);
  const run = (sql: string, ...params: (string | number | null)[]) => db.prepare(sql).run(...params);
  run("INSERT INTO schema_migrations VALUES (1, ?, ?)", first.name, AT);
  run(
    `INSERT INTO users (id, username, first_name, last_name, role, is_builtin, password_hash, password_changed_at, mfa_enabled, mfa_secret_enc, mfa_last_counter, created_at, updated_at)
     VALUES (1, 'admin', 'Built-in', 'Administrator', 'admin', 1, ?, ?, 1, ?, 1000, ?, ?)`,
    firstBuildPasswordHash(ADMIN_PASSWORD), AT, firstBuildSecret(key, MFA_SECRET, "users:1:mfa:active"), AT, AT,
  );
  run("INSERT INTO audit_log (at, user_id, username, action, target, detail, ip) VALUES (?, 1, 'admin', 'network.create', 'Old HQ', 'before the upgrade', '127.0.0.1')", AT);
  run("INSERT INTO credentials (id, name, kind, secret_enc, created_at, updated_at) VALUES (1, 'Old community', 'snmp_v2c', ?, ?, ?)", firstBuildSecret(key, "placeholder-old-community", "credentials:1:secret"), AT, AT);
  run("INSERT INTO networks (id, name, targets, snmp_credential_ids, created_at, updated_at) VALUES (1, 'Old HQ', '192.0.2.1', '[1]', ?, ?)", AT, AT);
  run("INSERT INTO scan_runs (id, network_id, trigger, requested_by, status, started_at, finished_at, hosts_total, hosts_done, devices_found, devices_new, created_at) VALUES (1, 1, 'manual', 'admin', 'completed', ?, ?, 2, 2, 2, 2, ?)", AT, AT, AT);
  run(
    `INSERT INTO devices (id, network_id, management_ip, hostname, sys_name, model, serial, status, snmp_credential_id, first_seen_at, last_seen_at, last_polled_at, last_scan_run_id)
     VALUES (1, 1, '192.0.2.1', 'old-core.example.com', 'old-core', 'OLD-MODEL-1', 'OLDSERIAL1', 'up', 1, ?, ?, ?, 1)`,
    AT, AT, AT,
  );
  run("INSERT INTO devices (id, network_id, management_ip, hostname, sys_name, status, first_seen_at, last_seen_at, last_polled_at, last_scan_run_id) VALUES (2, 1, '192.0.2.2', 'old-dist.example.com', 'old-dist', 'unreachable', ?, ?, ?, 1)", AT, AT, AT);
  run("INSERT INTO interfaces (device_id, if_index, name, admin_status, oper_status, ipv4) VALUES (1, 1, 'Gi0/1', 'up', 'up', '[{\"address\":\"192.0.2.1\",\"prefix\":24}]')");
  run("INSERT INTO interfaces (device_id, if_index, name, admin_status, oper_status, ipv4) VALUES (1, 2, 'Gi0/2', 'up', 'down', '[]')");
  run("INSERT INTO neighbors (device_id, protocol, source, local_interface, remote_name, remote_interface, remote_ip) VALUES (1, 'lldp', 'snmp', 'Gi0/1', 'old-dist', 'Gi1/0/1', '192.0.2.2')");
  run(
    "INSERT INTO consumers (id, kind, name, base_url, token_enc, folder, created_at, updated_at) VALUES (1, 'nerdgram', 'Old NerdGram', ?, ?, 'NerdPoll', ?, ?)",
    NERDGRAM_URL, firstBuildSecret(key, NERDGRAM_TOKEN, "consumers:1:token"), AT, AT,
  );
  run("INSERT INTO settings (key, value) VALUES ('scanHistoryPerNetwork', '20')");
  db.close();
}

test.beforeAll(async () => {
  server = new OwnServer();
  await firstBuildDataFolder(server.dataDir);
  server.mfaSecret = MFA_SECRET;
  scratch = mkdtempSync(join(tmpdir(), "nerdpoll-upgrade-scratch-"));
});

test.afterAll(async () => {
  await server?.remove();
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

test("K15 NerdPoll started on the first build's database upgrades it: the admin signs in with the old password and authenticator, and the old inventory, credential, NerdGram connection, and audit log are all there", async ({ browser }) => {
  // As upgrading.md says: check the old database with the new version before it starts on it.
  const copy = join(scratch, "before-upgrade.db");
  copyFileSync(join(server.dataDir, "nerdpoll.db"), copy);
  const checked = server.command(["verify-backup", copy]);
  expect(checked.code, checked.out).toBe(0);
  expect(checked.out).toContain("Schema: migration 1, from an older NerdPoll. The 69 newer migrations NerdPoll applies when it starts on it apply cleanly.\nSecrets: 3 stored secrets decrypt with the current key.\n");

  await server.start();
  const { context, page, watched } = await server.signIn(browser, await server.nextCode());

  await page.goto("/devices");
  await page.getByLabel("Network").selectOption({ label: "Old HQ" });
  await expect(page.locator("tbody tr")).toHaveCount(2);
  await page.getByRole("link", { name: "old-core", exact: true }).click();
  await page.waitForURL(/\/devices\/1$/);
  await expect(page.locator("h1")).toHaveText("old-core");
  await expect(page.locator("dl.facts").first()).toContainText("OLD-MODEL-1");
  const interfaces = page.locator("section", { has: page.locator("h2", { hasText: "Interfaces (" }) });
  await expect(interfaces.locator("tbody tr")).toHaveCount(2);
  await expect(interfaces).toContainText("192.0.2.1/24");
  const neighbors = page.locator("section", { has: page.locator("h2", { hasText: "Neighbors (" }) });
  await expect(neighbors.locator("tbody tr")).toHaveCount(1);
  await neighbors.getByRole("link", { name: "old-dist", exact: true }).click();
  await expect(page.locator("h1")).toHaveText("old-dist");

  await page.goto("/credentials");
  await expect(page.locator("tbody tr", { hasText: "Old community" })).toContainText("SNMP v2c");

  // The NerdGram token the first build encrypted still works.
  await openSettings(page);
  const nerdgram = page.locator("section", { has: page.locator("h2", { hasText: "NerdGram connections" }) });
  await nerdgram.locator("tbody tr", { hasText: "Old NerdGram" }).getByRole("button", { name: "Test" }).click();
  await expect(nerdgram.locator(".banner-ok")).toHaveText('Connected as token "lab" with read-write scope.');

  await page.goto("/audit");
  await expect(page.locator("tbody tr", { hasText: "network.create" })).toContainText("before the upgrade");
  expect(watched.problems).toEqual([]);
  await context.close();
});

test("K16 an older NerdPoll does not start on a database a newer one has changed: it exits 1, says why, and changes nothing", async ({ browser }) => {
  await server.stop();
  // As if a newer NerdPoll had run on this folder.
  const file = join(server.dataDir, "nerdpoll.db");
  const db = new DatabaseSync(file);
  const newest = (db.prepare("SELECT MAX(id) AS id FROM schema_migrations").get() as { id: number }).id;
  db.prepare("INSERT INTO schema_migrations (id, name, applied_at) VALUES (?, 'from a newer NerdPoll', ?)").run(newest + 1, new Date().toISOString());
  db.close();

  const refused = server.startFails();
  expect(refused.code, refused.out).toBe(1);
  expect(refused.out).toContain(
    `This database was changed by a newer NerdPoll (migration ${newest + 1}; this version knows up to ${newest}), so this version does not start on it. Start the newer version, or restore the backup made before the upgrade.`,
  );
  const after = new DatabaseSync(file);
  expect((after.prepare("SELECT MAX(id) AS id FROM schema_migrations").get() as { id: number }).id).toBe(newest + 1);
  expect(after.prepare("SELECT COUNT(*) AS n FROM server_presence").get()).toEqual({ n: 0 });
  // The newer version's record taken away again, as restoring the backup from before it would.
  after.prepare("DELETE FROM schema_migrations WHERE id = ?").run(newest + 1);
  after.close();

  await server.start();
  const { context, page, watched } = await server.signIn(browser, await server.nextCode());
  await page.goto("/devices");
  await expect(page.getByRole("link", { name: "old-core", exact: true })).toBeVisible();
  expect(watched.problems).toEqual([]);
  await context.close();
});
