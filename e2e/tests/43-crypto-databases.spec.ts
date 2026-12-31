// A crypto scan of database servers (#327): db1 (198.51.100.186) has MySQL and SQL Server with TLS, and db2 (.187) both
// without (server/test/cryptoLab.ts). This file adds its own network and deletes it at the end.
import { api, ensureNetwork, ensureV2c, expect, test } from "./lab.js";

test.describe.configure({ mode: "serial" });

const DB = "198.51.100.186";
const PLAIN = "198.51.100.187";
const DEFAULT_LIMITS = { cryptoConnectionsPerSecond: 20, cryptoMaxInFlight: 16, cryptoPerHost: 2, cryptoTimeoutMs: 3000 };
let networkId = 0;

test.beforeAll(async ({ browser }) => {
  const admin = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(admin.request);
  expect((await client.put("/settings", { cryptoConnectionsPerSecond: 500, cryptoMaxInFlight: 64, cryptoPerHost: 4, cryptoTimeoutMs: 2000 })).status).toBe(200);
  networkId = await ensureNetwork(client, "Databases", { targets: `${DB}-187`, snmpCredentialIds: [await ensureV2c(client)], cryptoAllowed: true });
  expect((await client.post(`/networks/${networkId}/crypto-scan`, { scope: "all" })).status).toBe(202);
  await expect.poll(async () => (await client.get(`/crypto/scans?networkId=${networkId}`)).body.items[0].status, { timeout: 60_000 }).toBe("completed");
  await admin.close();
});

test.afterAll(async ({ browser }) => {
  const admin = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(admin.request);
  await client.put("/settings", DEFAULT_LIMITS);
  if (networkId) await client.del(`/networks/${networkId}`);
  await admin.close();
});

test("K97 MySQL and SQL Server show their TLS and certificate, or that they take none, and what NerdPoll sent", async ({ page }) => {
  await page.goto(`/crypto?tab=endpoints&networkId=${networkId}`);
  const row = (place: string) => page.locator("main .crypto-table tbody tr", { hasText: place });
  for (const [port, name] of [[3306, "MySQL"], [1433, "SQL Server"]] as const) {
    for (const text of [`STARTTLS · ${name}`, "TLS 1.3", "TLS 1.2", "db1.example.com", "Verifies"]) await expect(row(`${DB}:${port}`)).toContainText(text);
    await expect(row(`${PLAIN}:${port}`)).toContainText(`Plain text · ${name}`);
  }

  const details = page.getByRole("dialog");
  await row(`${DB}:3306`).getByRole("button").first().click();
  await expect(details.locator(".crypto-sent")).toHaveText("SSLRequest (36 bytes, which name no one)");
  await expect(details).toContainText("NerdPoll asks MySQL for its versions only");
  await page.keyboard.press("Escape");
  await expect(details).toHaveCount(0);
  await row(`${DB}:1433`).getByRole("button").first().click();
  await expect(details.locator(".crypto-sent")).toHaveText("PRELOGIN asking for encryption (47 bytes)");
  await expect(details).not.toContainText("for its versions only");
  await page.keyboard.press("Escape");

  await page.goto(`/crypto?tab=findings&networkId=${networkId}&rule=plain-text-only`);
  await expect(page.locator("main tbody tr", { hasText: `${PLAIN}:3306` })).toContainText("Its greeting does not offer TLS");
  await expect(page.locator("main tbody tr", { hasText: `${PLAIN}:1433` })).toContainText("It answered that encryption is not available");
});
