// Encryption key rotation (#46). These rows run a NerdPoll of their own
// (ownServer.ts) with a key file: they store secrets in it, stop it, run
// `index.js rotate-key` as an operator does, start it again, and check in the
// browser that every secret still works.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./lab.js";
import { OwnServer, receivedAt, settingsStillWork } from "./ownServer.js";

test.describe.configure({ mode: "serial" });

const WEBHOOK = { name: "Rotation alerts", path: "/hook/ok/rotation", secret: "placeholder-rotation-signing-secret" };
let server: OwnServer;

test.beforeAll(async ({ playwright }) => {
  server = new OwnServer();
  await server.start();
  await server.firstRun(playwright, WEBHOOK);
});

test.afterAll(async () => {
  await server?.remove();
});

test("K9 rotate-key refuses while NerdPoll runs; once it is stopped, the key changes, and after a restart sign-in, NerdGram Test, and Send test still work", async ({ browser }) => {
  const refused = server.command(["rotate-key"]);
  expect(refused.code).toBe(1);
  expect(refused.out).toMatch(/^NerdPoll is running on this data folder \(it was last seen \d+ seconds? ago\), so nothing was changed\. Stop it, then run rotate-key again\./);

  await server.stop();
  const keyFile = join(server.dataDir, "secret.key");
  const oldKey = readFileSync(keyFile, "utf8").trim();
  const rotated = server.command(["rotate-key"]);
  expect(rotated.code, rotated.out).toBe(0);
  // The admin's authenticator secret, the NerdGram token, and the webhook's address and signing secret.
  expect(rotated.out).toBe(
    [
      "Re-encrypted 4 stored secrets under the new key and checked that each decrypts. Recovery codes keep working.",
      "secret.key now holds the new key. Start NerdPoll. The old key no longer opens this database.",
      "Backups made before now still need the old key. Make a new backup now.",
      "",
    ].join("\n"),
  );
  const newKey = readFileSync(keyFile, "utf8").trim();
  expect(newKey).toMatch(/^[0-9a-f]{64}$/);
  expect(newKey).not.toBe(oldKey);
  expect(rotated.out).not.toContain(newKey);
  expect(statSync(keyFile).mode & 0o777).toBe(0o600);
  expect(existsSync(join(server.dataDir, "secret.key.new"))).toBe(false);

  await server.start();
  const { context, page, watched } = await server.signIn(browser, await server.nextCode());
  await settingsStillWork(page, WEBHOOK.name);
  expect(await receivedAt(page, WEBHOOK.path)).toEqual([expect.objectContaining({ path: WEBHOOK.path, signed: true })]);

  await page.goto("/audit");
  const entry = page.locator("tbody tr", { hasText: "key.rotate" });
  await expect(entry).toContainText("4 stored secrets re-encrypted under a new key");
  await expect(entry.locator("td").nth(1)).toHaveText("—");
  expect(await page.content()).not.toContain(newKey);
  expect(watched.problems).toEqual([]);
  await context.close();
});

test("K10 a recovery code saved before the rotation still signs in after it", async ({ browser }) => {
  const { context, page, watched } = await server.signIn(browser, server.recoveryCodes[0]!);
  await page.goto("/profile");
  await expect(page.locator("main")).toContainText(`${server.recoveryCodes.length - 1} unused recovery codes remain.`);
  expect(watched.problems).toEqual([]);
  await context.close();
});
