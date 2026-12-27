// NerdGram baselines (#126): after a sync that changes a diagram, NerdPoll names
// that version a baseline in NerdGram's history; a scan's page shows NerdGram's
// comparison of its baseline with the one before. This file adds its own network
// and connection, and deletes both at the end.
import type { Page } from "@playwright/test";
import { NERDGRAM_TOKEN, NERDGRAM_URL, answerYes, api, ensureNetwork, ensureV2c, expect, networkBody, scan, test, openSettings } from "./lab.js";

test.describe.configure({ mode: "serial" });

const CONNECTION = "Baselines NerdGram";
const NETWORK = "Baseline site";
const PATH = `Baselines/${NETWORK}.mmd`;
const editorUrl = (path: string) => `${NERDGRAM_URL}/edit/${path.split("/").map(encodeURIComponent).join("/")}`;
const STAMP = "\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d:\\d\\d UTC";

const connections = (page: Page) => page.locator("section", { has: page.locator("h2", { hasText: "NerdGram connections" }) });
const baselines = async (page: Page) => ((await (await page.request.get(`${NERDGRAM_URL}/lab/diagrams`)).json()) as { baselines: Record<string, string[]> }).baselines[PATH] ?? [];

let networkId = 0;

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(context.request);
  // One device to start with; the second scan adds a second.
  networkId = await ensureNetwork(client, NETWORK, { targets: "203.0.113.50", snmpCredentialIds: [await ensureV2c(client)] });
  expect((await scan(client, networkId)).status).toBe("completed");
  const created = await client.post("/nerdgram", {
    name: CONNECTION,
    baseUrl: NERDGRAM_URL,
    allowHttp: true,
    token: NERDGRAM_TOKEN,
    folder: "Baselines",
    allNetworks: false,
    networkIds: [networkId],
    autoSync: true,
    baselineKeep: 2,
    // Tags have their own test (G14); here the messages say only what baselines do.
    tagFacts: [],
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  await context.close();
});

test("G12 Baselines to keep is saved with the connection; Sync now names a NerdGram baseline when the diagram changed, and Diagrams shows it", async ({ page }) => {
  await openSettings(page);
  const card = connections(page);
  const row = card.locator("tbody tr", { hasText: CONNECTION });
  await row.getByRole("button", { name: "Edit" }).click();
  const modal = page.locator(".modal");
  const keep = modal.getByLabel("Baselines to keep");
  await expect(keep).toHaveValue("2");
  await expect(modal).toContainText("never touches baselines you name");
  await keep.fill("3");
  await modal.getByRole("button", { name: "Save connection" }).click();
  await expect(modal).toHaveCount(0);
  expect((await api(page.request).get("/nerdgram")).body.items.find((item: { name: string }) => item.name === CONNECTION).baselineKeep).toBe(3);

  // The first send creates the diagram: NerdPoll names it.
  await row.getByRole("button", { name: "Sync now" }).click();
  const sent = card.locator("ul li", { hasText: `${NETWORK} →` });
  await expect(sent).toContainText(new RegExp(`Sent 1 device\\. Named NerdGram baseline "NerdPoll sync · ${STAMP}"\\.`));
  expect(await baselines(page)).toEqual([expect.stringMatching(new RegExp(`^NerdPoll sync · ${STAMP}$`))]);

  // Nothing changed since: nothing named.
  await row.getByRole("button", { name: "Sync now" }).click();
  await expect(sent).toContainText("Sent 1 device. Unchanged in NerdGram.");
  expect(await baselines(page)).toHaveLength(1);

  await row.getByRole("button", { name: "Diagrams" }).click();
  const dialog = page.locator(".modal");
  await expect(dialog.locator("thead th", { hasText: "Baseline" })).toBeVisible();
  const diagram = dialog.locator("tbody tr", { hasText: NETWORK });
  await expect(diagram.locator(".baseline-name")).toHaveText(new RegExp(`^NerdPoll sync · ${STAMP}$`));
  await expect(diagram).toContainText(/Named (just now|\d+ \w+ ago)/);
  await dialog.locator(".form-actions").getByRole("button", { name: "Close" }).click();
  await expect(dialog).toHaveCount(0);
});

test("G13 A scan whose sync changed a diagram shows In NerdGram: its baseline, the one before, and NerdGram's comparison of the two", async ({ page }) => {
  const client = api(page.request);
  // A second device: the next scan finds the access point behind it, and its sync adds a node.
  const network = (await client.get(`/networks/${networkId}`)).body.network;
  expect((await client.put(`/networks/${networkId}`, { ...networkBody(network), targets: "203.0.113.50\n203.0.113.51" })).status).toBe(200);
  const run = await scan(client, networkId);
  expect(run.status).toBe("completed");
  await expect.poll(() => baselines(page), { timeout: 15_000 }).toHaveLength(2);

  await page.goto(`/scans/${run.id}`);
  const card = page.locator("section.in-nerdgram");
  await expect(card.getByRole("heading", { name: "In NerdGram" })).toBeVisible();
  // Each connection that sends the network has its own; the lab's Lab connection sends every network.
  const item = card.locator(`.baseline-item[data-connection="${CONNECTION}"]`, { hasText: NETWORK });
  await expect(item).toContainText(CONNECTION);
  await expect(item).toContainText(PATH);
  const names = item.locator(".baseline-names .baseline-name");
  await expect(names.nth(0)).toHaveText(new RegExp(`^NerdPoll scan ${run.id} · ${STAMP}$`));
  await expect(names.nth(1)).toHaveText(new RegExp(`^NerdPoll sync · ${STAMP}$`));
  // Scanning bl-sw1 finds bl-ap1, which only it sees, and the link to it.
  await expect(item.locator(".diff-count")).toHaveText(["1 node added", "1 link added"]);
  await expect(item.locator(".diff-count.diff-added")).toHaveCount(2);
  await expect(item.locator(".diff-summary li")).toHaveText(["1 node added: bl-ap1", "1 link added"]);
  await expect(item.getByRole("link", { name: `Open ${NETWORK} in NerdGram` })).toHaveAttribute("href", editorUrl(PATH));

  // A scan that changed nothing in NerdGram has no In NerdGram card.
  const quiet = await scan(client, networkId);
  await page.goto(`/scans/${quiet.id}`);
  await expect(page.getByRole("heading", { name: "Log" })).toBeVisible();
  await page.waitForTimeout(1000);
  await expect(page.locator("section.in-nerdgram")).toHaveCount(0);

  // Leave the lab as the files after this one expect.
  await openSettings(page);
  await connections(page).locator("tbody tr", { hasText: CONNECTION }).getByRole("button", { name: "Delete" }).click();
  await answerYes(page);
  await expect(connections(page).locator(".banner-ok")).toHaveText(`Deleted ${CONNECTION}.`);
  expect((await client.del(`/networks/${networkId}`)).status).toBeLessThan(300);
});
