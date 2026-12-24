// Webhooks (#42): the lab's fake NerdGram is also a webhook endpoint
// (server/test/lab.ts): POST /hook/ok… answers 204, /hook/fail 500, and
// /hook/redirect 302, and GET /hook/received lists what it got. Runs after
// the NerdGram rows (50-settings) and the AWS rows (36-aws), whose network
// AWS prod reads us-east-1 and cannot read eu-west-1. The rows delete their
// endpoints at the end, so later rows get no deliveries.
import type { APIRequestContext, Page } from "@playwright/test";
import { NERDGRAM_URL, api, answerYes, ensureCryptoScanned, ensureNetwork, expect, scan, test, type Api } from "./lab.js";

test.describe.configure({ mode: "serial" });

/** The part of the address that stands for a chat service's secret path. */
const SECRET_PATH = "placeholderpathsecret";
const ALERTS_URL = `${NERDGRAM_URL}/hook/ok/alerts/${SECRET_PATH}`;
const SIGNING_SECRET = "placeholder-lab-signing-secret";

type Received = { path: string; event: string; signed: boolean; body: { text?: string } | null };

async function received(request: APIRequestContext): Promise<Received[]> {
  return (await (await request.get(`${NERDGRAM_URL}/hook/received`)).json()).items as Received[];
}

const card = (page: Page) => page.locator("section", { has: page.locator("h2", { hasText: "Webhooks" }) });
const row = (page: Page, name: string) => card(page).locator("tbody tr", { hasText: name });

async function hookId(client: Api, name: string): Promise<number> {
  return ((await client.get("/webhooks")).body.items as { id: number; name: string }[]).find((item) => item.name === name)!.id;
}

test("O1 Add webhook refuses plain HTTP until it is allowed, warns about it, saves, and never shows the address again", async ({ page }) => {
  await page.goto("/settings");
  await expect(card(page).locator(".empty")).toHaveText("No webhook yet. Add one to hear about changes without opening NerdPoll.");
  await card(page).getByRole("button", { name: "Add webhook" }).click();
  const modal = page.locator(".modal");
  await expect(modal.locator(".modal-head")).toContainText("Add webhook");
  await modal.getByLabel("Name", { exact: true }).fill("Lab alerts");
  await modal.getByLabel("Format").selectOption("slack");
  await modal.getByLabel("Endpoint address").fill(ALERTS_URL);
  // A new endpoint starts with the events that need attention.
  for (const label of ["A device stops answering", "A device answers again", "A device's configuration changes (with configuration backups on)", "A device presents a different SSH host key", "A scan fails", "A NerdGram sync fails", "A feed delivery fails", "A NetBox sync fails, or NetBox refuses objects", "A cloud region, subscription, or project cannot be read", "A certificate an endpoint sends comes within the expiry warning, or expires"]) {
    await expect(modal.getByLabel(label), label).toBeChecked();
  }
  for (const label of ["A new device is found", "A device turns stale", "A device is removed", "A link is lost"]) await expect(modal.getByLabel(label), label).not.toBeChecked();
  await modal.getByRole("button", { name: "Save webhook" }).click();
  await expect(modal.locator(".banner-error")).toHaveText("url: Use an https:// address, or turn on Allow plain HTTP for this endpoint.");

  await expect(modal.locator(".banner-warn")).toHaveCount(0);
  await modal.getByLabel("Allow plain HTTP for this endpoint").check();
  await expect(modal.locator(".banner-warn")).toContainText("Over plain HTTP, device names and addresses cross the network unencrypted");
  await modal.getByRole("button", { name: "Save webhook" }).click();
  await expect(modal).toHaveCount(0);
  await expect(card(page).locator(".banner-ok")).toHaveText("Saved Lab alerts. Use Send test to check it.");

  const alerts = row(page, "Lab alerts");
  await expect(alerts).toContainText(`${NERDGRAM_URL}/…`);
  await expect(alerts).toContainText("Slack");
  await expect(alerts.locator(".pill", { hasText: "Plain HTTP" })).toBeVisible();
  await expect(alerts).toContainText("Never");
  await expect(page.locator("body")).not.toContainText(SECRET_PATH);
  const listed = JSON.stringify((await api(page.request).get("/webhooks")).body);
  expect(listed).not.toContain(SECRET_PATH);
  expect(listed).toContain(`"urlOrigin":"${NERDGRAM_URL}"`);
});

test("O2 Send test delivers a Slack message; adding a signing secret keeps the address, and the next delivery is signed", async ({ page }) => {
  await page.goto("/settings");
  await row(page, "Lab alerts").getByRole("button", { name: "Send test" }).click();
  await expect(card(page).locator(".banner-ok")).toHaveText("Lab alerts: Delivered: HTTP 204.");
  await expect(row(page, "Lab alerts").locator(".pill", { hasText: "delivered" })).toBeVisible();
  let got = (await received(page.request)).filter((item) => item.path === `/hook/ok/alerts/${SECRET_PATH}`);
  expect(got).toHaveLength(1);
  expect(got[0]).toMatchObject({ event: "test", signed: false, body: { text: "*NerdPoll1337 · 1 test event*\n• Test delivery from NerdPoll1337: this endpoint is set up." } });

  await row(page, "Lab alerts").getByRole("button", { name: "Edit" }).click();
  const modal = page.locator(".modal");
  await expect(modal.getByLabel("Endpoint address")).toHaveValue("");
  await expect(modal).toContainText(`It sends to ${NERDGRAM_URL}/… now. Leave empty to keep the address; it is never shown again.`);
  await modal.getByLabel("Signing secret (optional)").fill(SIGNING_SECRET);
  await modal.getByRole("button", { name: "Save webhook" }).click();
  await expect(modal).toHaveCount(0);
  await expect(row(page, "Lab alerts").locator(".pill", { hasText: "Signed" })).toBeVisible();
  await row(page, "Lab alerts").getByRole("button", { name: "Send test" }).click();
  await expect(card(page).locator(".banner-ok")).toHaveText("Lab alerts: Delivered: HTTP 204.");
  got = (await received(page.request)).filter((item) => item.path === `/hook/ok/alerts/${SECRET_PATH}`);
  expect(got.map((item) => item.signed)).toEqual([false, true]);
  expect(JSON.stringify((await api(page.request).get("/webhooks")).body)).not.toContain(SIGNING_SECRET);

  await row(page, "Lab alerts").getByRole("button", { name: "Deliveries" }).click();
  const log = page.locator(".modal");
  await expect(log.locator(".modal-head")).toContainText("Deliveries to Lab alerts");
  await expect(log.locator("tbody tr")).toHaveCount(2);
  await expect(log.locator("tbody tr").first()).toContainText("1 test event");
  await expect(log.locator("tbody tr").first()).toContainText("delivered");
  await expect(log.locator("tbody tr").first()).toContainText("1 attempt");
  await expect(log.locator("tbody tr").first()).toContainText("HTTP 204");
  await log.locator(".form-actions").getByRole("button", { name: "Close" }).click();
});

test("O3 an endpoint that fails or redirects is reported, and NerdPoll does not follow the redirect", async ({ page }) => {
  await page.goto("/settings");
  await card(page).getByRole("button", { name: "Add webhook" }).click();
  const modal = page.locator(".modal");
  await modal.getByLabel("Name", { exact: true }).fill("Lab failing");
  await modal.getByLabel("Endpoint address").fill(`${NERDGRAM_URL}/hook/fail`);
  await modal.getByLabel("Allow plain HTTP for this endpoint").check();
  await modal.getByRole("button", { name: "Save webhook" }).click();
  await expect(modal).toHaveCount(0);

  await row(page, "Lab failing").getByRole("button", { name: "Send test" }).click();
  await expect(card(page).locator(".banner-error")).toHaveText("Lab failing: Not delivered: HTTP 500.");
  await expect(row(page, "Lab failing").locator(".pill", { hasText: "failed" })).toBeVisible();
  await expect(row(page, "Lab failing")).toContainText("HTTP 500.");

  await row(page, "Lab failing").getByRole("button", { name: "Edit" }).click();
  await modal.getByLabel("Endpoint address").fill(`${NERDGRAM_URL}/hook/redirect`);
  await modal.getByRole("button", { name: "Save webhook" }).click();
  await expect(modal).toHaveCount(0);
  await row(page, "Lab failing").getByRole("button", { name: "Send test" }).click();
  await expect(card(page).locator(".banner-error")).toHaveText(
    "Lab failing: Not delivered: HTTP 302: the endpoint redirects, and NerdPoll does not follow redirects. Use the final address.",
  );
  expect((await received(page.request)).filter((item) => item.path === "/hook/redirect")).toHaveLength(1);
});

test("O4 a scan's events reach the endpoint: AWS prod's unreadable region is a cloud read failing", async ({ page }) => {
  const client = api(page.request);
  // Lab failing would fail every delivery: turn it off for this row.
  const failing = await hookId(client, "Lab failing");
  const off = await client.put(`/webhooks/${failing}`, { name: "Lab failing", url: "", events: ["cloud.failing"], allowHttp: true, enabled: false });
  expect(off.status, JSON.stringify(off.body)).toBe(200);
  const networkId = await ensureNetwork(client, "AWS prod", {});
  const before = (await received(page.request)).length;
  expect((await scan(client, networkId)).status).toBe("completed");
  await expect
    .poll(async () => (await received(page.request)).slice(before).filter((item) => item.path === `/hook/ok/alerts/${SECRET_PATH}`).map((item) => item.body?.text ?? ""), { timeout: 15_000 })
    .toEqual([expect.stringContaining("• AWS prod: could not read eu-west-1. See the scan's log.")]);
  const [delivery] = (await received(page.request)).slice(before);
  expect(delivery!.body?.text).toMatch(/^\*NerdPoll1337 · AWS prod: 1 cloud read failing\*/);
  expect(delivery!.signed).toBe(true);
  expect((await received(page.request)).slice(before).filter((item) => item.path === "/hook/redirect")).toEqual([]);

  await page.goto("/settings");
  await row(page, "Lab alerts").getByRole("button", { name: "Deliveries" }).click();
  await expect(page.locator(".modal tbody tr").first()).toContainText("1 cloud read failing");
  await expect(page.locator(".modal tbody tr").first()).toContainText("delivered");
});

test("O6 a longer certificate expiry warning tells Lab alerts of each certificate it brings in, once", async ({ page }) => {
  const client = api(page.request);
  await ensureCryptoScanned(client);
  // The crypto scan already told of access1's expired certificate and fw1's, which expires within 30 days.
  const before = (await received(page.request)).length;
  const alerts = async () => (await received(page.request)).slice(before).filter((item) => item.path === `/hook/ok/alerts/${SECRET_PATH}`).map((item) => item.body?.text ?? "");
  await page.goto("/settings");
  const limits = page.locator("section.card", { has: page.getByRole("heading", { name: "Crypto scans" }) });
  const days = limits.getByLabel("Certificate expiry warning (days)");
  await expect(days).toHaveValue("30");
  await days.fill("365");
  await limits.getByRole("button", { name: "Save crypto limits" }).click();
  await expect(limits.locator(".banner-ok")).toHaveText("Saved the crypto scan limits.");
  // The lab's other certificates last a year, so 365 days brings them in.
  await expect.poll(alerts, { timeout: 15_000 }).toEqual([expect.stringMatching(/^\*NerdPoll1337 · HQ devices: \d+ certificates expiring\*/)]);
  const [text] = await alerts();
  expect(text).toMatch(/• Certificate core1\.example\.com: expires \d{4}-\d{2}-\d{2}, in 36[45] days\. Sent by 192\.0\.2\.1:443 \(core1\.example\.com\)\./);
  expect(text).toMatch(/• Certificate NerdPoll Lab CA: expires .*Sent by 192\.0\.2\.1:443 \(core1\.example\.com\), .* and \d+ more\./);
  expect(text).not.toContain("access1.example.com");

  // Back to 30 days: nothing new to tell, and saving again tells nothing twice.
  await days.fill("30");
  await limits.getByRole("button", { name: "Save crypto limits" }).click();
  await expect(limits.locator(".banner-ok")).toHaveText("Saved the crypto scan limits.");
  await row(page, "Lab alerts").getByRole("button", { name: "Deliveries" }).click();
  await expect(page.locator(".modal tbody tr").first()).toContainText("certificates expiring");
  await expect(page.locator(".modal tbody tr").first()).toContainText("delivered");
  expect(await alerts()).toHaveLength(1);
});

test("O5 Delete asks first and removes an endpoint with its log; the delivery log's days save with the scan settings", async ({ page }) => {
  const asked: string[] = [];
  await page.goto("/settings");
  const days = page.getByLabel("Delivery log (days)");
  await expect(days).toHaveValue("30");
  await days.fill("60");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.locator(".banner-ok", { hasText: "Saved settings." })).toBeVisible();
  expect((await api(page.request).get("/settings")).body.settings.webhookLogDays).toBe(60);

  for (const name of ["Lab failing", "Lab alerts"]) {
    await row(page, name).getByRole("button", { name: "Delete" }).click();
    asked.push(await answerYes(page));
    await expect(card(page).locator(".banner-ok")).toHaveText(`Deleted ${name}.`);
    expect(asked.at(-1)).toBe(`Delete the webhook ${name} and its delivery log?`);
  }
  await expect(card(page).locator(".empty")).toHaveText("No webhook yet. Add one to hear about changes without opening NerdPoll.");
  expect((await api(page.request).get("/webhooks")).body.items).toEqual([]);
  const audit = JSON.stringify((await api(page.request).get("/audit?search=webhook")).body);
  expect(audit).toContain("webhook.delete");
  expect(audit).not.toContain(SECRET_PATH);

  // Back to the default, for the rows after these.
  const settings = (await api(page.request).get("/settings")).body.settings;
  expect((await api(page.request).put("/settings", { ...settings, webhookLogDays: 30 })).status).toBe(200);
});
