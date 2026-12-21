// HTTP feeds (#73): the lab's fake NerdGram is also a feed receiver
// (server/test/lab.ts): POST /feed/ok… answers 204, /feed/fail 500, and GET
// /feed/received lists what it got, each body decompressed, with its
// signature header. The rows check the signature themselves, with the secret
// they set. They delete their feeds at the end, so later scans send nothing.
import { createHmac } from "node:crypto";
import type { APIRequestContext, Page } from "@playwright/test";
import { NERDGRAM_URL, answerYes, api, ensureHqDevices, expect, scan, test } from "./lab.js";

test.describe.configure({ mode: "serial" });

/** The part of the address that stands for a secret path. */
const SECRET_PATH = "placeholderfeedpath";
const INVENTORY_URL = `${NERDGRAM_URL}/feed/ok/inventory/${SECRET_PATH}`;
const SIGNING_SECRET = "placeholder-lab-feed-secret";

type Received = { path: string; event: string; delivery: string; signature: string; gzip: boolean; text: string };

async function received(request: APIRequestContext): Promise<Received[]> {
  return (await (await request.get(`${NERDGRAM_URL}/feed/received`)).json()).items as Received[];
}

/** Whether X-NerdPoll-Signature is HMAC-SHA256 of `<t>.<body>` with the secret. */
function signedBy(secret: string, item: Received): boolean {
  const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(item.signature);
  return match !== null && createHmac("sha256", secret).update(`${match[1]}.${item.text}`).digest("hex") === match[2];
}

const card = (page: Page) => page.locator("section", { has: page.locator("h2", { hasText: "HTTP feeds" }) });
const row = (page: Page, name: string) => card(page).locator("tbody tr", { hasText: name });

/** The names on the Devices list for a network. */
async function deviceNames(page: Page, networkId: number): Promise<string[]> {
  const items = (await api(page.request).get(`/devices?networkId=${networkId}&pageSize=200`)).body.items as { name: string }[];
  return items.map((item) => item.name).sort();
}

test("K18 Add feed refuses plain HTTP until it is allowed, sends only the chosen network, and never shows the address or secret again", async ({ page }) => {
  await ensureHqDevices(api(page.request));
  await page.goto("/settings");
  await expect(card(page).locator(".empty")).toHaveText("No feed yet. Add one to send each network's topology to another app after every scan.");
  await card(page).getByRole("button", { name: "Add feed" }).click();
  const modal = page.locator(".modal");
  await expect(modal.locator(".modal-head")).toContainText("Add feed");
  await modal.getByLabel("Name", { exact: true }).fill("Lab inventory");
  await modal.getByLabel("Address").fill(INVENTORY_URL);
  await modal.getByLabel("Signing secret (optional)").fill(SIGNING_SECRET);
  await expect(modal.getByLabel("Every network, including ones added later")).toBeChecked();
  await expect(modal.getByLabel("Send after scans")).toBeChecked();
  await expect(modal.getByLabel("Leave out stale devices")).not.toBeChecked();
  await modal.getByLabel("Only the networks I choose").check();
  await expect(modal.getByRole("button", { name: "Save feed" })).toBeDisabled();
  await modal.locator(".check-grid").getByLabel("HQ devices", { exact: true }).check();
  await modal.getByRole("button", { name: "Save feed" }).click();
  await expect(modal.locator(".banner-error")).toHaveText("url: Use an https:// address, or turn on Allow plain HTTP for this feed.");

  await expect(modal.locator(".banner-warn")).toHaveCount(0);
  await modal.getByLabel("Allow plain HTTP for this feed").check();
  await expect(modal.locator(".banner-warn")).toContainText("Over plain HTTP, every device name, address, and interface in the network crosses the network unencrypted");
  await modal.getByRole("button", { name: "Save feed" }).click();
  await expect(modal).toHaveCount(0);
  await expect(card(page).locator(".banner-ok")).toHaveText("Saved Lab inventory. Use Send test to check it.");

  const inventory = row(page, "Lab inventory");
  await expect(inventory).toContainText(`${NERDGRAM_URL}/…`);
  await expect(inventory).toContainText("After each scan");
  await expect(inventory).toContainText("HQ devices");
  await expect(inventory.locator(".pill", { hasText: "Signed" })).toBeVisible();
  await expect(inventory.locator(".pill", { hasText: "Plain HTTP" })).toBeVisible();
  await expect(inventory).toContainText("Never");
  // A row's five actions wrap inside their cell rather than push the table past its card, even in a narrower window.
  const viewport = page.viewportSize()!;
  for (const width of [viewport.width, 1100]) {
    await page.setViewportSize({ width, height: viewport.height });
    const fits = await card(page).locator(".table-wrap").evaluate((wrap) => wrap.scrollWidth <= wrap.clientWidth + 1);
    expect(fits, `the feeds table is no wider than its card at ${width} px`).toBe(true);
  }
  await page.setViewportSize(viewport);
  await expect(page.locator("body")).not.toContainText(SECRET_PATH);
  const listed = JSON.stringify((await api(page.request).get("/feeds")).body);
  expect(listed).not.toContain(SECRET_PATH);
  expect(listed).not.toContain(SIGNING_SECRET);
  expect(listed).toContain(`"urlOrigin":"${NERDGRAM_URL}"`);

  await inventory.getByRole("button", { name: "Edit" }).click();
  await expect(modal.getByLabel("Address")).toHaveValue("");
  await expect(modal).toContainText(`It sends to ${NERDGRAM_URL}/… now. Leave empty to keep the address; it is never shown again.`);
  await expect(modal).toContainText("A secret is stored. Leave empty to keep it.");
  await modal.getByRole("button", { name: "Cancel" }).click();
});

test("K19 Send test delivers a signed test body, and Send now posts HQ devices' topology, which the Deliveries log lists", async ({ page }) => {
  const networkId = await ensureHqDevices(api(page.request));
  const mine = async () => (await received(page.request)).filter((item) => item.path === `/feed/ok/inventory/${SECRET_PATH}`);
  const before = (await mine()).length;
  await page.goto("/settings");
  await row(page, "Lab inventory").getByRole("button", { name: "Send test" }).click();
  await expect(card(page).locator(".banner-ok")).toHaveText("Lab inventory: Delivered: HTTP 204.");
  await expect(row(page, "Lab inventory").locator(".pill", { hasText: "delivered" })).toBeVisible();
  let got = (await mine()).slice(before);
  expect(got).toHaveLength(1);
  expect(got[0]!.event).toBe("test");
  expect(JSON.parse(got[0]!.text)).toMatchObject({ type: "nerdpoll.feed.test", feed: "Lab inventory", text: "Test delivery from NerdPoll1337: this feed is set up." });
  expect(signedBy(SIGNING_SECRET, got[0]!)).toBe(true);

  await row(page, "Lab inventory").getByRole("button", { name: "Send now" }).click();
  await expect(card(page).locator(".banner-ok")).toHaveText("Lab inventory: Sent 1 network.");
  await expect(row(page, "Lab inventory")).toContainText("HQ devices: delivered: HTTP 204.");
  got = (await mine()).slice(before);
  expect(got).toHaveLength(2);
  const sent = got[1]!;
  expect(sent.event).toBe("topology");
  expect(signedBy(SIGNING_SECRET, sent)).toBe(true);
  expect(signedBy("placeholder-wrong-secret", sent)).toBe(false);
  const topology = JSON.parse(sent.text) as { format: string; schemaVersion: number; networks: { id: number; name: string }[]; devices: { name: string }[] };
  expect(topology.format).toBe("nerdpoll.topology");
  expect(topology.schemaVersion).toBe(1);
  expect(topology.networks).toEqual([expect.objectContaining({ id: networkId, name: "HQ devices" })]);
  const names = await deviceNames(page, networkId);
  expect(topology.devices.map((device) => device.name).sort()).toEqual(names);

  await row(page, "Lab inventory").getByRole("button", { name: "Deliveries" }).click();
  const log = page.locator(".modal");
  await expect(log.locator(".modal-head")).toContainText("Deliveries to Lab inventory");
  await expect(log.locator("tbody tr")).toHaveCount(2);
  const first = log.locator("tbody tr").first();
  await expect(first).toContainText("HQ devices");
  await expect(first).toContainText("Send now");
  await expect(first).toContainText("delivered");
  await expect(first).toContainText("1 attempt");
  await expect(first).toContainText("HTTP 204");
  await expect(first).toContainText(`${names.length} devices`);
  await expect(log.locator("tbody tr").nth(1)).toContainText("Test");
  await log.locator(".form-actions").getByRole("button", { name: "Close" }).click();
});

test("D10 the dashboard's Outputs card lists each NerdGram connection, then each HTTP feed, with its last result", async ({ page }) => {
  const dashboard = (await api(page.request).get("/dashboard")).body as { consumers: { name: string }[]; feeds: { name: string }[]; netbox: { name: string }[] };
  expect(dashboard.feeds.map((feed) => feed.name)).toContain("Lab inventory");
  expect(JSON.stringify(dashboard)).not.toContain(SECRET_PATH);
  await page.goto("/dashboard");
  const outputs = page.locator("section", { has: page.locator("h2", { hasText: "Outputs" }) });
  const items = outputs.locator("li");
  await expect(items).toHaveCount(dashboard.consumers.length + dashboard.feeds.length + dashboard.netbox.length);
  for (const [index, consumer] of dashboard.consumers.entries()) {
    await expect(items.nth(index).locator("strong")).toHaveText(consumer.name);
    await expect(items.nth(index).locator(".pill").first()).toHaveText("NerdGram");
  }
  const inventory = outputs.locator("li", { hasText: "Lab inventory" });
  await expect(inventory.locator(".pill").first()).toHaveText("HTTP feed");
  await expect(inventory.locator("time.when")).toHaveText(/^sent (just now|\d+ min ago)$/);
  await expect(inventory.locator(".pill", { hasText: "delivered" })).toBeVisible();
  await outputs.getByRole("link", { name: "Manage outputs" }).click();
  await expect(page.locator("h1")).toHaveText("Settings & outputs");
});

test("K20 a scan of HQ devices posts its topology after the scan; a feed that fails says so, retries, and counts in the metrics", async ({ page }) => {
  const client = api(page.request);
  const networkId = await ensureHqDevices(client);
  const metric = async (line: string) => {
    const text = await (await page.request.get("/api/metrics")).text();
    return Number(new RegExp(`^${line.replace(/[{}"=,]/g, (c) => `\\${c}`)} (\\S+)$`, "m").exec(text)?.[1] ?? Number.NaN);
  };
  const delivered = 'nerdpoll_feed_deliveries_total{feed="Lab inventory",result="delivered"}';
  const countBefore = await metric(delivered);
  const before = (await received(page.request)).length;
  expect((await scan(client, networkId)).status).toBe("completed");
  await expect
    .poll(async () => (await received(page.request)).slice(before).filter((item) => item.path === `/feed/ok/inventory/${SECRET_PATH}`).map((item) => item.event), { timeout: 15_000 })
    .toEqual(["topology"]);
  await expect.poll(() => metric(delivered), { timeout: 15_000 }).toBe(countBefore + 1);
  expect(await metric('nerdpoll_feed_last_delivery_success{feed="Lab inventory"}')).toBe(1);

  await page.goto("/settings");
  await row(page, "Lab inventory").getByRole("button", { name: "Deliveries" }).click();
  await expect(page.locator(".modal tbody tr").first()).toContainText("After a scan");
  await expect(page.locator(".modal tbody tr").first()).toContainText("delivered");
  await page.locator(".modal .form-actions").getByRole("button", { name: "Close" }).click();

  // A receiver that answers 500.
  await card(page).getByRole("button", { name: "Add feed" }).click();
  const modal = page.locator(".modal");
  await modal.getByLabel("Name", { exact: true }).fill("Lab failing");
  await modal.getByLabel("Address").fill(`${NERDGRAM_URL}/feed/fail`);
  await modal.getByLabel("Only the networks I choose").check();
  await modal.locator(".check-grid").getByLabel("HQ devices", { exact: true }).check();
  await modal.getByLabel("Send after scans").uncheck();
  await modal.getByLabel("Allow plain HTTP for this feed").check();
  await modal.getByRole("button", { name: "Save feed" }).click();
  await expect(modal).toHaveCount(0);
  await expect(row(page, "Lab failing")).toContainText("Only with Send now");
  await row(page, "Lab failing").getByRole("button", { name: "Send now" }).click();
  await expect(card(page).locator(".banner-error")).toHaveText("Lab failing: Sent 0 of 1 networks. HQ devices: HTTP 500. Trying again in 1 minute.");
  await expect(row(page, "Lab failing").locator(".pill", { hasText: "retrying" })).toBeVisible();
  await row(page, "Lab failing").getByRole("button", { name: "Deliveries" }).click();
  await expect(page.locator(".modal tbody tr").first()).toContainText("retrying");
  await expect(page.locator(".modal tbody tr").first()).toContainText("Next try");
  await page.locator(".modal .form-actions").getByRole("button", { name: "Close" }).click();
});

test("K21 Delete asks first and removes each feed with its delivery log", async ({ page }) => {
  const asked: string[] = [];
  await page.goto("/settings");
  for (const name of ["Lab failing", "Lab inventory"]) {
    await row(page, name).getByRole("button", { name: "Delete" }).click();
    asked.push(await answerYes(page));
    await expect(card(page).locator(".banner-ok")).toHaveText(`Deleted ${name}.`);
    expect(asked.at(-1)).toBe(`Delete the feed ${name} and its delivery log?`);
  }
  await expect(card(page).locator(".empty")).toHaveText("No feed yet. Add one to send each network's topology to another app after every scan.");
  expect((await api(page.request).get("/feeds")).body.items).toEqual([]);
  const audit = JSON.stringify((await api(page.request).get("/audit?search=feed")).body);
  expect(audit).toContain("feed.delete");
  expect(audit).toContain("feed.send");
  expect(audit).not.toContain(SECRET_PATH);
  expect(audit).not.toContain(SIGNING_SECRET);
});
