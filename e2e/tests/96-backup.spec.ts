// Backups (#48). These rows run a NerdPoll of their own (ownServer.ts): they
// back it up while it runs, check the backup, damage a copy, then restore the
// backup into an empty data folder and use it in the browser.
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, NERDGRAM_URL, test } from "./lab.js";
import { OwnServer, ownApi, settingsStillWork } from "./ownServer.js";

test.describe.configure({ mode: "serial" });

const WEBHOOK = { name: "Backup alerts", path: "/hook/ok/backup", secret: "placeholder-backup-signing-secret" };
let server: OwnServer;
let restored: OwnServer | undefined;
let backupFile = "";
let scratch = "";

test.beforeAll(async ({ playwright }) => {
  server = new OwnServer();
  await server.start();
  await server.firstRun(playwright, WEBHOOK);
  scratch = mkdtempSync(join(tmpdir(), "nerdpoll-backup-scratch-"));
});

test.afterAll(async () => {
  await server?.remove();
  await restored?.remove();
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

test("K11 backup beside the running NerdPoll writes a checked 0600 file; verify-backup passes it from a file and from standard input, and fails a damaged copy", async ({ browser }) => {
  const made = server.command(["backup"]);
  expect(made.code, made.out).toBe(0);
  const lines = made.out.trimEnd().split("\n");
  const name = /^Wrote backups\/(nerdpoll-\d{4}-\d\d-\d\dT\d{6}Z\.db) in the data folder, and checked it:$/.exec(lines[0]!)?.[1];
  expect(name, made.out).toBeTruthy();
  expect(lines.slice(1, 4)).toEqual(["Integrity check: ok.", "Schema: migration 38, the current one.", "Secrets: 4 stored secrets decrypt with the current key."]);
  expect(lines.at(-1)).toBe("It holds every stored secret, encrypted: keep it where only you can read it. Restoring it needs the current key, which is not in it: store the key apart from it.");
  backupFile = join(server.dataDir, "backups", name!);
  expect(statSync(backupFile).mode & 0o777).toBe(0o600);
  const key = readFileSync(join(server.dataDir, "secret.key"), "utf8").trim();
  expect(made.out).not.toContain(key);

  const fromFile = server.command(["verify-backup", backupFile]);
  expect(fromFile.code, fromFile.out).toBe(0);
  expect(fromFile.out).toMatch(/^The backup is good\.\nIntegrity check: ok\.\nSchema: migration 38, the current one\.\nSecrets: 4 stored secrets decrypt with the current key\.\nIt holds 1 user, 0 networks, 0 devices, and 0 credential sets\./);
  const fromInput = server.command(["verify-backup", "-"], readFileSync(backupFile));
  expect(fromInput.code, fromInput.out).toBe(0);
  expect(fromInput.out).toBe(fromFile.out);

  const damaged = join(scratch, "damaged.db");
  const bytes = readFileSync(backupFile);
  for (let i = 4096; i < bytes.length; i++) bytes[i] = (i * 31) & 0xff;
  writeFileSync(damaged, bytes);
  const broken = server.command(["verify-backup", damaged]);
  expect(broken.code).toBe(1);
  expect(broken.out).toMatch(/^The backup did not pass: .*It is damaged; use another backup\.\n$/);

  // The backup is in the audit log, without a user: the command runs outside the web app.
  const { context, page, watched } = await server.signIn(browser, await server.nextCode());
  await page.goto("/audit");
  const entry = page.locator("tbody tr", { hasText: "backup.create" });
  await expect(entry).toContainText(name!);
  await expect(entry).toContainText("4 stored secrets; checked with the current key");
  await expect(entry.locator("td").nth(1)).toHaveText("—");
  // A change after the backup, which the restore must not have.
  const after = await ownApi(page.request)("POST", "/webhooks", { name: "After the backup", url: `${NERDGRAM_URL}/hook/ok/after`, events: ["cloud.failing"], allowHttp: true });
  expect(after.status, JSON.stringify(after.body)).toBe(201);
  expect(watched.problems).toEqual([]);
  await context.close();
});

test("K12 the backup restored into an empty data folder with the key passes verify-backup, starts, signs in, and its NerdGram connection and webhook still work", async ({ browser }) => {
  await server.stop();
  restored = new OwnServer();
  restored.inherit(server);
  // As data-and-backups.md says: the key beside an empty folder, check the backup with it, then put it in place.
  const key = join(restored.dataDir, "secret.key");
  copyFileSync(join(server.dataDir, "secret.key"), key);
  chmodSync(key, 0o600);
  const checked = restored.command(["verify-backup", backupFile]);
  expect(checked.code, checked.out).toBe(0);
  const db = join(restored.dataDir, "nerdpoll.db");
  copyFileSync(backupFile, db);
  chmodSync(db, 0o600);
  await restored.start();

  const { context, page, watched } = await restored.signIn(browser, await restored.nextCode());
  await settingsStillWork(page, WEBHOOK.name);
  const webhooks = page.locator("section", { has: page.locator("h2", { hasText: "Webhooks" }) });
  await expect(webhooks.locator("tbody tr")).toHaveCount(1);
  await expect(webhooks).not.toContainText("After the backup");
  await page.goto("/audit");
  await expect(page.locator("tbody tr", { hasText: "backup.create" })).toHaveCount(0);
  expect(watched.problems).toEqual([]);
  await context.close();
});
