// NerdPoll remembers each diagram it sent to NerdGram (#118): links to open it,
// a Diagrams list on each connection with the JSON a sync would send, a
// NerdGram column on Networks, and a folder change that moves the diagrams in
// NerdGram. This file adds its own connection and deletes it at the end.
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { NERDGRAM_TOKEN, NERDGRAM_URL, answerYes, api, ensureHqDevices, ensureNetwork, ensureV2c, expect, test, openSettings } from "./lab.js";

test.describe.configure({ mode: "serial" });

const CONNECTION = "Tracking NerdGram";
const HQ_PATH = "Tracking/HQ devices.mmd";
const MOVED_PATH = "Tracking moved/HQ devices.mmd";
const editorUrl = (path: string) => `${NERDGRAM_URL}/edit/${path.split("/").map(encodeURIComponent).join("/")}`;

const connections = (page: Page) => page.locator("section", { has: page.locator("h2", { hasText: "NerdGram connections" }) });
type LabNerdGram = { items: { path: string; text: string }[]; files: string[]; renamed: { from: string; to: string; updateLinks: boolean }[] };
const labNerdGram = async (page: Page) => (await (await page.request.get(`${NERDGRAM_URL}/lab/diagrams`)).json()) as LabNerdGram;

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(context.request);
  const hq = await ensureHqDevices(client);
  const never = await ensureNetwork(client, "Never scanned", { targets: "192.0.2.240", snmpCredentialIds: [await ensureV2c(client)] });
  const created = await client.post("/nerdgram", {
    name: CONNECTION,
    baseUrl: NERDGRAM_URL,
    allowHttp: true,
    token: NERDGRAM_TOKEN,
    folder: "Tracking",
    allNetworks: false,
    networkIds: [hq, never],
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  await context.close();
});

test("G10 Sync now links each sent diagram to NerdGram, and Diagrams lists what the connection sent with the JSON a sync would send", async ({ page }) => {
  await openSettings(page);
  const card = connections(page);
  const row = card.locator("tbody tr", { hasText: CONNECTION });
  await row.getByRole("button", { name: "Sync now" }).click();
  await expect(card.locator(".banner-ok")).toHaveText(`Sent 1 network to ${CONNECTION}. Skipped 1 network with nothing to draw.`);
  const sent = card.locator("ul li", { hasText: "HQ devices →" });
  await expect(sent).toContainText(new RegExp(`HQ devices → ${HQ_PATH}: Sent \\d+ devices\\.`));
  const open = sent.getByRole("link", { name: "Open HQ devices in NerdGram" });
  await expect(open).toHaveAttribute("href", editorUrl(HQ_PATH));
  await expect(open).toHaveAttribute("target", "_blank");
  await expect(open).toHaveAttribute("rel", "noopener noreferrer");
  // A network with nothing to send yet has no diagram to open.
  const skipped = card.locator("ul li", { hasText: "Never scanned →" });
  await expect(skipped).toContainText("Skipped: no devices discovered yet.");
  await expect(skipped.getByRole("link")).toHaveCount(0);

  await row.getByRole("button", { name: "Diagrams" }).click();
  const modal = page.locator(".modal");
  await expect(modal.getByRole("heading", { name: `Diagrams of ${CONNECTION}` })).toBeVisible();
  const hqRow = modal.locator("tbody tr", { hasText: "HQ devices" });
  await expect(hqRow).toContainText(HQ_PATH);
  await expect(hqRow).toContainText(/\d+ devices/);
  // The Last sync column's pill: the Checks column has its own (#128).
  await expect(hqRow.locator("td").nth(2).locator(".pill")).toHaveText("ok");
  await expect(hqRow.locator("td").nth(4)).toHaveText("No problems");
  await expect(hqRow.getByRole("link", { name: "Open HQ devices in NerdGram" })).toHaveAttribute("href", editorUrl(HQ_PATH));
  const neverRow = modal.locator("tbody tr", { hasText: "Never scanned" });
  await expect(neverRow).toContainText("Never");
  await expect(neverRow.locator("td").nth(2).locator(".pill")).toHaveText("skipped");
  await expect(neverRow.locator("td").nth(4)).toHaveText("Not checked yet");
  await expect(neverRow).toContainText("Skipped: no devices discovered yet.");
  await expect(neverRow.getByRole("link", { name: /in NerdGram/ })).toHaveCount(0);

  // Download JSON: exactly the network JSON the sync sent.
  const [download] = await Promise.all([page.waitForEvent("download"), hqRow.getByRole("link", { name: "Download the network JSON of HQ devices" }).click()]);
  expect(download.suggestedFilename()).toBe("HQ-devices.network.json");
  const saved = JSON.parse(readFileSync(await download.path(), "utf8")) as { format: string; devices: unknown[] };
  const last = (await labNerdGram(page)).items.filter((item) => item.path === HQ_PATH).at(-1)!;
  expect(saved).toEqual(JSON.parse(last.text));
  expect(saved.format).toBe("network");
  await modal.locator(".form-actions").getByRole("button", { name: "Close" }).click();
  await expect(modal).toHaveCount(0);
});

test("G11 Networks shows where each network stands in NerdGram, and a new folder moves the diagram in NerdGram at the next sync", async ({ page }) => {
  await page.goto("/networks?size=100");
  await expect(page.locator("thead th", { hasText: "NerdGram" })).toBeVisible();
  const line = (network: string) =>
    page
      .locator("tbody tr")
      .filter({ has: page.locator("td:first-child strong", { hasText: new RegExp(`^${network}$`) }) })
      .locator(`.nerdgram-line[data-connection="${CONNECTION}"]`);
  // With more than one connection, each line names its connection.
  if ((await api(page.request).get("/nerdgram")).body.items.length > 1) await expect(line("HQ devices").locator(".nerdgram-who")).toHaveText(CONNECTION);
  await expect(line("HQ devices").getByRole("link")).toContainText(/^Sent (just now|\d+ \w+ ago)/);
  await expect(line("HQ devices").getByRole("link")).toHaveAttribute("href", editorUrl(HQ_PATH));
  await expect(line("Never scanned")).toContainText("Nothing to send yet");

  // A new folder: the next Sync now renames the diagram in NerdGram, then sends to it.
  await openSettings(page);
  const card = connections(page);
  const row = card.locator("tbody tr", { hasText: CONNECTION });
  await row.getByRole("button", { name: "Edit" }).click();
  const modal = page.locator(".modal");
  await modal.getByLabel("Folder in NerdGram").fill("Tracking moved");
  await modal.getByRole("button", { name: "Save connection" }).click();
  await expect(modal).toHaveCount(0);
  await row.getByRole("button", { name: "Sync now" }).click();
  await expect(card.locator("ul li", { hasText: "HQ devices →" })).toContainText(
    new RegExp(`HQ devices → ${MOVED_PATH}: Renamed ${HQ_PATH} to ${MOVED_PATH} in NerdGram\\. Sent \\d+ devices\\.`),
  );
  const lab = await labNerdGram(page);
  expect(lab.renamed).toContainEqual({ from: HQ_PATH, to: MOVED_PATH, updateLinks: true });
  expect(lab.files).toContain(MOVED_PATH);
  expect(lab.files).not.toContain(HQ_PATH);

  await page.goto("/networks?size=100");
  await expect(line("HQ devices").getByRole("link")).toHaveAttribute("href", editorUrl(MOVED_PATH));

  // Leave the settings as the files after this one expect.
  await openSettings(page);
  await connections(page).locator("tbody tr", { hasText: CONNECTION }).getByRole("button", { name: "Delete" }).click();
  await answerYes(page);
  await expect(connections(page).locator(".banner-ok")).toHaveText(`Deleted ${CONNECTION}.`);
});
