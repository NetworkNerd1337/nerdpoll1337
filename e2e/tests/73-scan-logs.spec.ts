// Scan logs line by line (#109): a long log pages with the shared control,
// searches, narrows to its problems, and downloads whole. The lab writes the
// long log through the product's own appendLog (POST /lab/scan-log).
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { api, ensureCryptoScanned, ensureHqDevices, expect, NERDGRAM_URL, scan, test } from "./lab.js";

test.describe.configure({ mode: "serial" });

async function download(page: Page, click: () => Promise<unknown>): Promise<{ name: string; text: string }> {
  const [file] = await Promise.all([page.waitForEvent("download"), click()]);
  return { name: file.suggestedFilename(), text: readFileSync((await file.path())!, "utf8") };
}

test("K59 a long scan log pages 100 lines at a time, searches, keeps its problems only, and downloads every line", async ({ page }) => {
  const client = api(page.request);
  const networkId = await ensureHqDevices(client);
  const run = await scan(client, networkId);
  expect(run.status).toBe("completed");
  const own = (await client.get(`/scans/${run.id}/log`)).body.total as number;
  expect((await page.request.post(`${NERDGRAM_URL}/lab/scan-log?run=${run.id}&lines=1200`)).ok()).toBe(true);
  const total = own + 1200;

  await page.goto(`/scans/${run.id}`);
  const log = page.getByLabel("Scan log", { exact: true });
  const lines = log.locator(".log-line");
  await expect(page.locator(".log-count")).toHaveText(`${total.toLocaleString("en-US")} lines.`);
  await expect(lines).toHaveCount(100);
  await expect(lines.first()).toHaveAttribute("data-n", "1");
  await expect(lines.first()).toContainText("Scanning 7 addresses");
  const pager = page.getByRole("navigation", { name: "Log pages" });
  await expect(pager).toContainText(`1–100 of ${total.toLocaleString("en-US")}`);
  await pager.getByRole("button", { name: "Page 2" }).click();
  await expect(lines.first()).toHaveAttribute("data-n", "101");
  await expect(pager.getByLabel("Per page")).toHaveValue("100");

  // 198.51.100.17 is named by 5 of the lab's 1,200 lines; the third of them is a refused credential.
  const search = page.getByRole("searchbox", { name: "Search log lines" });
  await search.fill("198.51.100.17:");
  await search.press("Enter");
  await expect(page.locator(".log-count")).toHaveText(`5 of ${total.toLocaleString("en-US")} lines match.`);
  await expect(lines).toHaveCount(5);
  await expect(log.locator(".log-problem")).toHaveCount(1);
  await expect(log.locator(".log-problem")).toContainText("198.51.100.17: Lab v2c: authentication failed.");
  await expect(pager).toHaveCount(0);

  // Every 25th of them is a problem: 48, on one page.
  await search.fill("Lab v2c: authentication failed");
  await search.press("Enter");
  await page.getByLabel("Problems only").check();
  await expect(page.locator(".log-count")).toHaveText(`48 of ${total.toLocaleString("en-US")} lines match.`);
  await expect(log.locator(".log-problem")).toHaveCount(48);
  await expect(lines).toHaveCount(48);
  await search.fill("no such line");
  await search.press("Enter");
  await expect(log).toHaveText("No line matches.");

  const file = await download(page, () => page.getByRole("link", { name: "Download log" }).click());
  expect(file.name).toBe(`nerdpoll-scan-${run.id}.log`);
  const saved = file.text.trimEnd().split("\n");
  expect(saved).toHaveLength(total);
  expect(saved[0]).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z Scanning 7 addresses/);
  expect(saved.at(-1)).toMatch(/Z 198\.51\.100\.184: Lab v2c: authentication failed\.$/);

  // At 390 pixels the tools wrap and the log stays inside its card.
  await page.setViewportSize({ width: 390, height: 844 });
  await search.fill("");
  await search.press("Enter");
  await page.getByLabel("Problems only").uncheck();
  await expect(lines).toHaveCount(100);
  const card = (await page.locator("section.card", { has: page.getByRole("heading", { name: "Log" }) }).boundingBox())!;
  for (const part of [log, page.getByRole("link", { name: "Download log" }), pager]) {
    const box = (await part.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(card.x);
    expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width + 1);
  }
});

test("K60 a crypto scan's log is read line by line in its dialog, and downloads whole", async ({ page }) => {
  const client = api(page.request);
  const networkId = await ensureCryptoScanned(client);
  const scanId = (await client.get(`/crypto/scans?networkId=${networkId}`)).body.items.at(-1).id as number;
  const total = (await client.get(`/crypto/scans/${scanId}/log`)).body.total as number;
  await page.goto(`/crypto?tab=scans&scan=${scanId}`);
  const dialog = page.getByRole("dialog", { name: `Crypto scan ${scanId} · HQ devices` });
  const log = dialog.getByLabel("Crypto scan log");
  await expect(dialog.locator(".log-count")).toHaveText(`${total} lines.`);
  await expect(log.locator(".log-line").first()).toContainText("Crypto scan of 7 addresses on 61 TCP ports (discovered devices).");
  const search = dialog.getByRole("searchbox", { name: "Search log lines" });
  await search.fill("192.0.2.254:443");
  await search.press("Enter");
  await expect(log.locator(".log-line")).toHaveCount(1);
  await expect(log).toContainText("192.0.2.254:443 (fw1.example.com) HTTPS: TLS. TLS 1.3;");
  const file = await download(page, () => dialog.getByRole("link", { name: "Download log" }).click());
  expect(file.name).toBe(`nerdpoll-crypto-scan-${scanId}.log`);
  expect(file.text.trimEnd().split("\n")).toHaveLength(total);
  expect(file.text).toContain("(fw1.example.com) HTTPS: TLS. TLS 1.3;");
});
