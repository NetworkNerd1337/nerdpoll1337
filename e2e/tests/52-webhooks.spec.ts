// Webhooks (#42): the lab's fake NerdGram is also a webhook endpoint
// (server/test/lab.ts): POST /hook/ok… answers 204, /hook/fail 500, and
// /hook/redirect 302, and GET /hook/received lists what it got. Runs after
// the NerdGram rows (50-settings) and the AWS rows (36-aws), whose network
// AWS prod reads us-east-1 and cannot read eu-west-1. The rows delete their
// endpoints at the end, so later rows get no deliveries.
import type { APIRequestContext, Page } from "@playwright/test";
import { NERDGRAM_URL, api, answerYes, ensureCryptoScanned, ensureNetwork, ensureV2c, expect, scan, test, type Api, openSettings } from "./lab.js";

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

type Link = { connection: string; path: string; url: string | null };

/**
 * The diagram a test delivery links (#138): of the networks by name, the first that a diagram in NerdGram draws,
 * its first link, as the topology document lists them for an administrator. null when NerdGram holds none.
 */
async function sampleLink(client: Api): Promise<Link | null> {
  const networks = ((await client.get("/networks")).body.items as { id: number; name: string }[]).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  for (const network of networks) {
    const first = ((await client.get(`/networks/${network.id}/topology`)).body.networks[0].nerdgram as Link[])[0];
    if (first) return first;
  }
  return null;
}

/** A test delivery's banner: it names the diagram it links, when there is one. */
const testBanner = (name: string, link: Link | null) => `${name}: Delivered: HTTP 204.${link ? ` It links ${link.path} in NerdGram, as events about a device or a link do.` : ""}`;

/** The Slack line a delivery's links make. One connection: each diagram by its path. */
const slackLinks = (links: Link[]) => `Open in NerdGram: ${links.map((link) => `<${link.url!.replace(/&/g, "&amp;")}|${link.path}>`).join(" · ")}`;

async function hookId(client: Api, name: string): Promise<number> {
  return ((await client.get("/webhooks")).body.items as { id: number; name: string }[]).find((item) => item.name === name)!.id;
}

test("O1 Add webhook refuses plain HTTP until it is allowed, warns about it, saves, and never shows the address again", async ({ page }) => {
  await openSettings(page);
  await expect(card(page).locator(".empty")).toHaveText("No webhook yet. Add one to hear about changes without opening NerdPoll.");
  await card(page).getByRole("button", { name: "Add webhook" }).click();
  const modal = page.locator(".modal");
  await expect(modal.locator(".modal-head")).toContainText("Add webhook");
  await modal.getByLabel("Name", { exact: true }).fill("Lab alerts");
  await modal.getByLabel("Format").selectOption("slack");
  await modal.getByLabel("Endpoint address").fill(ALERTS_URL);
  // A new endpoint starts with the events that need attention.
  for (const label of ["A device stops answering", "A device answers again", "A device that was up answers, but gives no management access", "A routing session (OSPF, BGP, EIGRP, or IS-IS) goes down, or is no longer reported", "A device becomes active or standby: a failover of a firewall pair, of a shared gateway address, or of an MLAG pair", "A device's serial number changes: it may have been replaced", "A device's configuration changes (with configuration backups on)", "A device's configuration stops following one of your configuration rules", "A device presents a different SSH host key", "A scan fails", "A NerdGram sync fails", "A feed delivery fails", "A NetBox sync fails, or NetBox refuses objects", "A controller, or a cloud region, subscription, or project, cannot be read", "A certificate an endpoint sends comes within the expiry warning, or expires", "A crypto scan finds weaker cryptography than the scan before: a new algorithm or old version, or an endpoint that no longer meets the policy"]) {
    await expect(modal.getByLabel(label), label).toBeChecked();
  }
  for (const label of ["A new device is found", "A device turns stale", "A device is removed", "A link is lost", "A routing session that was down is up again", "A device's OS version changes", "A device's hardware changes: a part is added, removed, or replaced"]) await expect(modal.getByLabel(label), label).not.toBeChecked();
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
  await openSettings(page);
  // The lab's NerdGram holds diagrams by now (50-settings), so the test links one (#138, row O8).
  const sample = await sampleLink(api(page.request));
  expect(sample).not.toBeNull();
  await row(page, "Lab alerts").getByRole("button", { name: "Send test" }).click();
  await expect(card(page).locator(".banner-ok")).toHaveText(testBanner("Lab alerts", sample));
  await expect(row(page, "Lab alerts").locator(".pill", { hasText: "delivered" })).toBeVisible();
  let got = (await received(page.request)).filter((item) => item.path === `/hook/ok/alerts/${SECRET_PATH}`);
  expect(got).toHaveLength(1);
  expect(got[0]).toMatchObject({ event: "test", signed: false, body: { text: `*NerdPoll1337 · 1 test event*\n• Test delivery from NerdPoll1337: this endpoint is set up.\n${slackLinks([sample!])}` } });

  await row(page, "Lab alerts").getByRole("button", { name: "Edit" }).click();
  const modal = page.locator(".modal");
  await expect(modal.getByLabel("Endpoint address")).toHaveValue("");
  await expect(modal).toContainText(`It sends to ${NERDGRAM_URL}/… now. Leave empty to keep the address; it is never shown again.`);
  await modal.getByLabel("Signing secret (optional)").fill(SIGNING_SECRET);
  await modal.getByRole("button", { name: "Save webhook" }).click();
  await expect(modal).toHaveCount(0);
  await expect(row(page, "Lab alerts").locator(".pill", { hasText: "Signed" })).toBeVisible();
  await row(page, "Lab alerts").getByRole("button", { name: "Send test" }).click();
  await expect(card(page).locator(".banner-ok")).toHaveText(testBanner("Lab alerts", sample));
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

test("O8 a test delivery links a diagram NerdGram holds: the Slack line, the JSON event, and the Teams button carry it, and Deliveries opens it", async ({ page }) => {
  const client = api(page.request);
  const sample = (await sampleLink(client))!;
  // The link is the diagram's address in the lab's NerdGram, from a connection an administrator set up.
  expect(sample.url!.startsWith(`${NERDGRAM_URL}/edit/`)).toBe(true);
  const held = (await client.get("/nerdgram/diagrams")).body.items as { path: string; url: string | null }[];
  expect(held.some((item) => item.path === sample.path && item.url === sample.url)).toBe(true);

  // Slack (Lab alerts, from O2): Deliveries shows the diagram it linked, opening NerdGram in a new tab.
  await openSettings(page);
  await row(page, "Lab alerts").getByRole("button", { name: "Deliveries" }).click();
  const log = page.locator(".modal");
  await expect(log.locator("thead")).toContainText("NerdGram");
  const opens = log.locator("tbody tr").first().locator(".delivery-links a");
  await expect(opens).toHaveText([`${sample.path} ↗`]);
  await expect(opens).toHaveAttribute("href", sample.url!);
  await expect(opens).toHaveAttribute("target", "_blank");
  await expect(opens).toHaveAttribute("rel", "noopener noreferrer");
  await expect(opens).toHaveAttribute("title", `Open ${sample.path} in NerdGram`);
  await log.locator(".form-actions").getByRole("button", { name: "Close" }).click();

  // JSON and Teams endpoints get the same link: the event's nerdgram list, and an Open in NerdGram button.
  for (const [name, format] of [["Lab JSON links", "json"], ["Lab Teams links", "teams"]] as const) {
    const created = await client.post("/webhooks", { name, url: `${NERDGRAM_URL}/hook/ok/${format}-links`, format, events: ["device.unreachable"], allowHttp: true });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
  }
  await page.reload();
  for (const name of ["Lab JSON links", "Lab Teams links"]) {
    await row(page, name).getByRole("button", { name: "Send test" }).click();
    await expect(card(page).locator(".banner-ok")).toHaveText(testBanner(name, sample));
  }
  const got = await received(page.request);
  const json = got.filter((item) => item.path === "/hook/ok/json-links").at(-1)!.body as unknown as { events: { event: string; nerdgram: Link[] }[] };
  expect(json.events).toEqual([{ event: "test", text: "Test delivery from NerdPoll1337: this endpoint is set up.", nerdgram: [sample] }]);
  const teams = got.filter((item) => item.path === "/hook/ok/teams-links").at(-1)!.body as unknown as { attachments: { content: { actions: unknown[] } }[] };
  expect(teams.attachments[0]!.content.actions).toEqual([{ type: "Action.OpenUrl", title: "Open in NerdGram", url: sample.url }]);

  // The JSON endpoint's log links the same diagram.
  await row(page, "Lab JSON links").getByRole("button", { name: "Deliveries" }).click();
  await expect(page.locator(".modal tbody tr").first().locator(".delivery-links a")).toHaveAttribute("href", sample.url!);
  await page.locator(".modal .form-actions").getByRole("button", { name: "Close" }).click();

  // Later rows get no deliveries from these two.
  for (const name of ["Lab JSON links", "Lab Teams links"]) expect((await client.del(`/webhooks/${await hookId(client, name)}`)).status).toBe(200);
});

test("O3 an endpoint that fails or redirects is reported, and NerdPoll does not follow the redirect", async ({ page }) => {
  await openSettings(page);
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

  await openSettings(page);
  await row(page, "Lab alerts").getByRole("button", { name: "Deliveries" }).click();
  await expect(page.locator(".modal tbody tr").first()).toContainText("1 cloud read failing");
  await expect(page.locator(".modal tbody tr").first()).toContainText("delivered");
});

test("O9 a swapped part reaches an endpoint that chose hardware changes, once, and no other", async ({ page }) => {
  const client = api(page.request);
  const swap = async (swapped: boolean) => expect((await page.request.post(`${NERDGRAM_URL}/lab/hardware`, { data: { swapped } })).ok()).toBe(true);
  await swap(false);
  const networkId = await ensureNetwork(client, "Webhook hardware", { targets: "203.0.113.57", snmpCredentialIds: [await ensureV2c(client)] });
  const hook = await client.post("/webhooks", { name: "Parts", url: `${NERDGRAM_URL}/hook/ok/parts`, format: "slack", events: ["hardware.changed"], allowHttp: true });
  expect(hook.status, JSON.stringify(hook.body)).toBe(201);
  try {
    expect((await scan(client, networkId)).status).toBe("completed");
    const before = (await received(page.request)).length;
    await swap(true);
    for (let round = 0; round < 2; round += 1) expect((await scan(client, networkId)).status).toBe("completed");
    const got = async () => (await received(page.request)).slice(before);
    await expect.poll(async () => (await got()).filter((item) => item.path === "/hook/ok/parts").length, { timeout: 15_000 }).toBe(1);
    const text = (await got())[0]!.body!.text!;
    expect(text).toMatch(/^\*NerdPoll1337 · Webhook hardware: \d+ hardware changes\*/);
    expect(text).toContain("hw-sw1.example.com: hardware replaced: ");
    expect(text).toContain("hw-sw1.example.com: hardware removed: ");
    expect(await got()).toHaveLength(1);
  } finally {
    await swap(false);
    await client.del(`/webhooks/${hook.body.webhook.id}`);
    await client.del(`/networks/${networkId}`);
  }
});

test("O10 a webhook limited to a network and a site gets only their events, and its row says so", async ({ page }) => {
  const client = api(page.request);
  const credentials = [await ensureV2c(client)];
  // Earlier rows scanned these two, and a device outlives its network: a device that comes back has moved, it is not new.
  for (const address of ["203.0.113.57", "203.0.113.53"]) {
    for (const device of (await client.get(`/devices?search=${address}`)).body.items as { id: number; managementIp: string }[]) {
      if (device.managementIp === address) await client.del(`/devices/${device.id}`);
    }
  }
  const here = await ensureNetwork(client, "Limit here", { site: "Limit site", targets: "203.0.113.57", snmpCredentialIds: credentials });
  const there = await ensureNetwork(client, "Limit there", { site: "Other site", targets: "203.0.113.53", snmpCredentialIds: credentials });
  try {
    await openSettings(page);
    await card(page).getByRole("button", { name: "Add webhook" }).click();
    const modal = page.locator(".modal");
    await modal.getByLabel("Name", { exact: true }).fill("Limited");
    await modal.getByLabel("Endpoint address").fill(`${NERDGRAM_URL}/hook/ok/limited`);
    await modal.getByLabel("Allow plain HTTP for this endpoint").check();
    await modal.getByLabel("A new device is found").check();
    await expect(modal.getByLabel("Every network, including ones added later")).toBeChecked();
    await modal.getByLabel("Only the networks I choose").check();
    await expect(modal.getByText("Choose at least one network.")).toBeVisible();
    await expect(modal.getByRole("button", { name: "Save webhook" })).toBeDisabled();
    await modal.getByLabel("Limit here", { exact: true }).check();
    await modal.getByLabel("Only the sites I choose").check();
    await modal.getByLabel("Limit site", { exact: true }).check();
    await expect(modal.getByText("Events of the whole installation, such as a cluster node that goes offline, belong to no network.")).toBeVisible();
    await modal.getByRole("button", { name: "Save webhook" }).click();
    await expect(modal).toHaveCount(0);
    await expect(row(page, "Limited")).toContainText("Only Limit here, at Limit site");

    const before = (await received(page.request)).length;
    for (const id of [there, here]) expect((await scan(client, id)).status).toBe("completed");
    const got = async () => (await received(page.request)).slice(before).filter((item) => item.path === "/hook/ok/limited");
    await expect.poll(async () => (await got()).length, { timeout: 15_000 }).toBe(1);
    expect((await got())[0]!.body).toMatchObject({ network: { name: "Limit here" } });

    await row(page, "Limited").getByRole("button", { name: "Edit" }).click();
    await expect(modal.getByLabel("Limit here", { exact: true })).toBeChecked();
    await modal.getByRole("button", { name: "Cancel" }).click();
  } finally {
    await client.del(`/webhooks/${await hookId(client, "Limited")}`);
    for (const id of [here, there]) await client.del(`/networks/${id}`);
  }
});

test("O6 a longer certificate expiry warning tells Lab alerts of each certificate it brings in, once", async ({ page }) => {
  const client = api(page.request);
  await ensureCryptoScanned(client);
  // The crypto scan already told of access1's expired certificate and fw1's, which expires within 30 days.
  const before = (await received(page.request)).length;
  const alerts = async () => (await received(page.request)).slice(before).filter((item) => item.path === `/hook/ok/alerts/${SECRET_PATH}`).map((item) => item.body?.text ?? "");
  await openSettings(page);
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
  await openSettings(page);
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
