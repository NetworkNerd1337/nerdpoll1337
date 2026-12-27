// NerdPoll facts as tags on NerdGram diagrams (#127): after a sync, NerdPoll sets
// nerdpoll: tags on each device it drew, from the facts its connection chooses, and
// takes its own off when they are turned off. This file adds its own network and
// connection, and deletes both at the end.
import type { Page } from "@playwright/test";
import { NERDGRAM_TOKEN, NERDGRAM_URL, answerYes, api, ensureNetwork, ensureV2c, expect, scan, test, openSettings } from "./lab.js";

test.describe.configure({ mode: "serial" });

const CONNECTION = "Tags NerdGram";
const NETWORK = "Tag site";
const PATH = `Tags/${NETWORK}.mmd`;

const connections = (page: Page) => page.locator("section", { has: page.locator("h2", { hasText: "NerdGram connections" }) });
/** The tags the lab's NerdGram holds on tg-rtr1 in this network's diagram. */
const tags = async (page: Page) =>
  ((await (await page.request.get(`${NERDGRAM_URL}/lab/diagrams`)).json()) as { tags: Record<string, Record<string, string[]>> }).tags[PATH]?.["tg-rtr1"] ?? [];

let networkId = 0;

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(context.request);
  networkId = await ensureNetwork(client, NETWORK, { targets: "203.0.113.53", snmpCredentialIds: [await ensureV2c(client)] });
  expect((await scan(client, networkId)).status).toBe("completed");
  // Facts left out: a new connection tags them all.
  const created = await client.post("/nerdgram", {
    name: CONNECTION,
    baseUrl: NERDGRAM_URL,
    allowHttp: true,
    token: NERDGRAM_TOKEN,
    folder: "Tags",
    allNetworks: false,
    networkIds: [networkId],
    autoSync: false,
    baselineKeep: 0,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  expect(created.body.consumer.tagFacts).toEqual(["role", "vendor", "stale", "crypto", "changed"]);
  await context.close();
});

test("G14 A NerdGram connection tags diagrams with the NerdPoll facts it chooses, and takes its own tags off when tagging is turned off", async ({ page }) => {
  await openSettings(page);
  const card = connections(page);
  const row = card.locator("tbody tr", { hasText: CONNECTION });
  await expect(row).toContainText("nerdpoll: tags: role, vendor, stale, crypto, changed");

  // The form: tagging on, every fact ticked, each with the tag it sets.
  await row.getByRole("button", { name: "Edit" }).click();
  const modal = page.locator(".modal");
  const tagging = modal.getByLabel("Tag diagrams with NerdPoll facts");
  await expect(tagging).toBeChecked();
  await expect(modal.locator(".tag-facts")).toContainText("Tags you set yourself are never touched.");
  const facts = modal.locator(".tag-fact");
  await expect(facts).toHaveCount(5);
  await expect(facts.locator(".tag-examples")).toHaveText(["nerdpoll:role=switch", "nerdpoll:vendor=Cisco", "nerdpoll:stale", "nerdpoll:crypto=highnerdpoll:pq-ready", "nerdpoll:changed"]);
  // Each tag is a chip of its own, never broken across lines.
  await expect(facts.nth(3).locator(".tag-example")).toHaveText(["nerdpoll:crypto=high", "nerdpoll:pq-ready"]);
  for (const fact of await facts.locator("input").all()) await expect(fact).toBeChecked();
  // The example sits below its label, inside the form's padding: nothing overlaps.
  const label = await facts.first().locator("span").first().boundingBox();
  const example = await facts.first().locator(".tag-example").boundingBox();
  expect(label && example && example.y >= label.y).toBe(true);
  await facts.nth(0).locator("input").uncheck();
  await modal.getByRole("button", { name: "Save connection" }).click();
  await expect(modal).toHaveCount(0);
  await expect(row).toContainText("nerdpoll: tags: vendor, stale, crypto, changed");

  // Sync now: the result says how many devices it tagged, and NerdGram holds the tags.
  await row.getByRole("button", { name: "Sync now" }).click();
  const sent = card.locator("ul li", { hasText: `${NETWORK} →` });
  await expect(sent).toContainText(`${NETWORK} → ${PATH}: Sent 1 device. Tagged 1 device with NerdPoll facts.`);
  const held = await tags(page);
  expect(held).toContain("nerdpoll:vendor=Juniper%20Networks");
  // The first scan found tg-rtr1, so it changed.
  expect(held).toContain("nerdpoll:changed");
  expect(held.some((tag) => tag.startsWith("nerdpoll:role="))).toBe(false);

  // Tagging off: the form says what the next sync does, and that sync takes NerdPoll's tags off.
  await row.getByRole("button", { name: "Edit" }).click();
  await tagging.uncheck();
  await expect(modal.locator(".tag-fact")).toHaveCount(0);
  await expect(modal.locator(".tag-facts")).toContainText("The next sync takes NerdPoll’s tags off its diagrams.");
  await modal.getByRole("button", { name: "Save connection" }).click();
  await expect(modal).toHaveCount(0);
  await expect(row).toContainText("No NerdPoll tags");
  await row.getByRole("button", { name: "Sync now" }).click();
  await expect(sent).toContainText(`Took ${held.length} NerdPoll tags off.`);
  expect(await tags(page)).toEqual([]);

  // Leave the lab as the files after this one expect.
  await row.getByRole("button", { name: "Delete" }).click();
  await answerYes(page);
  await expect(card.locator(".banner-ok")).toHaveText(`Deleted ${CONNECTION}.`);
  expect((await api(page.request).del(`/networks/${networkId}`)).status).toBeLessThan(300);
});
