// A combined diagram (#54): one NerdGram diagram of several networks, here the
// lab's WAN and AWS prod, which files before this one scanned. wan-rtr1 (WAN)
// has two IPsec tunnels to core-tgw (AWS prod): in each network's own diagram
// the other end is an edge device; in the combined one both are real devices,
// each drawn once. The lab's NerdGram keeps what it is sent (GET /lab/diagrams).
import type { APIRequestContext, Page } from "@playwright/test";
import { NERDGRAM_TOKEN, NERDGRAM_URL, api, answerYes, expect, test } from "./lab.js";

test.describe.configure({ mode: "serial" });

const CONNECTION = "Combined NerdGram";
const FOLDER = "Combined";
const NAME = "WAN and AWS";
const VPN = "vpn-0a1b2c3d4e5f60001";

type Doc = { devices: { name: string }[]; interfaces: { device: string; name: string }[]; links: { a: { device: string }; b: { device: string }; label?: string }[] };

const connections = (page: Page) => page.locator("section", { has: page.locator("h2", { hasText: "NerdGram connections" }) });

/** The newest diagram the lab's NerdGram got at this path. */
async function lastDiagram(request: APIRequestContext, path: string): Promise<{ view: string; doc: Doc } | undefined> {
  const items = (await (await request.get(`${NERDGRAM_URL}/lab/diagrams`)).json()).items as { path: string; view: string; text: string }[];
  const found = items.filter((item) => item.path === path).at(-1);
  return found ? { view: found.view, doc: JSON.parse(found.text) as Doc } : undefined;
}

const between = (doc: Doc, one: string, other: string) =>
  doc.links.filter((link) => (link.a.device === one && link.b.device === other) || (link.a.device === other && link.b.device === one));

test("G6 A connection's combined diagram of WAN and AWS prod is sent by Sync now with each device once and wan-rtr1's tunnels ending on core-tgw", async ({ page }) => {
  const client = api(page.request);
  const networks = (await client.get("/networks")).body.items as { id: number; name: string }[];
  const wan = networks.find((network) => network.name === "WAN")!;
  const aws = networks.find((network) => network.name === "AWS prod")!;
  expect(wan && aws, "the WAN and AWS prod networks").toBeTruthy();

  await page.goto("/settings");
  await page.getByRole("button", { name: "Add NerdGram" }).click();
  const modal = page.locator(".modal");
  await modal.getByLabel("Name", { exact: true }).fill(CONNECTION);
  await modal.getByLabel("NerdGram address").fill(NERDGRAM_URL);
  await modal.getByLabel("Allow plain HTTP for this connection").check();
  await modal.getByLabel("API token").fill(NERDGRAM_TOKEN);
  await modal.getByLabel("Folder in NerdGram").fill(FOLDER);
  await modal.getByLabel("Diagram view").selectOption("layered");
  await modal.getByText("Send a network's diagram after each completed scan").click();
  await modal.getByText("Also send a combined diagram of several networks").click();
  await modal.getByLabel("Combined diagram name").fill(NAME);
  await expect(modal).toContainText(`Sent as ${FOLDER}/${NAME}.mmd.`);
  const choices = modal.locator("fieldset", { hasText: "Networks in the combined diagram" });
  await choices.getByLabel("WAN", { exact: true }).check();
  // One network is not enough: Save waits for a second.
  await expect(choices).toContainText("Choose two or more networks.");
  await expect(modal.getByRole("button", { name: "Save connection" })).toBeDisabled();
  await choices.getByLabel("AWS prod", { exact: true }).check();
  await expect(choices).not.toContainText("Choose two or more networks.");
  await modal.getByRole("button", { name: "Save connection" }).click();
  await expect(modal).toHaveCount(0);
  const card = connections(page);
  await expect(card.locator(".banner-ok")).toHaveText(`Saved ${CONNECTION}. Use Test to check the token.`);
  const row = card.locator("tbody tr", { hasText: CONNECTION });
  await expect(row).toContainText(`Combined: ${NAME} (WAN, AWS prod)`);
  const saved = ((await client.get("/nerdgram")).body.items as { name: string; combined: unknown }[]).find((item) => item.name === CONNECTION);
  expect(saved?.combined).toEqual({ name: NAME, networkIds: [wan.id, aws.id] });

  // Sync now: every network's own diagram, then the combined one.
  await row.getByRole("button", { name: "Sync now" }).click();
  await expect(card.locator(".banner-ok")).toHaveText(`Sent ${networks.length} network${networks.length === 1 ? "" : "s"} and the combined diagram to ${CONNECTION}.`);
  const results = card.locator("ul li");
  await expect(results).toHaveCount(networks.length + 1);
  const wanTotal = (await client.get(`/devices?networkId=${wan.id}`)).body.total as number;
  const awsTotal = (await client.get(`/devices?networkId=${aws.id}`)).body.total as number;
  await expect(results.last()).toContainText(`${NAME} → ${FOLDER}/${NAME}.mmd: Sent ${wanTotal + awsTotal} devices from 2 networks.`);

  // What NerdGram got: each device of both networks once, and the tunnels between the two real devices.
  const combined = await lastDiagram(page.request, `${FOLDER}/${NAME}.mmd`);
  expect(combined?.view).toBe("layered");
  // Each device once, every one of them from WAN's or AWS prod's own diagram (edge devices, neighbors NerdPoll did not poll, included).
  const names = combined!.doc.devices.map((device) => device.name);
  expect(new Set(names.map((name) => name.toLowerCase())).size).toBe(names.length);
  expect(names.length).toBeGreaterThanOrEqual(wanTotal + awsTotal);
  const ownWan = await lastDiagram(page.request, `${FOLDER}/WAN.mmd`);
  const ownAws = await lastDiagram(page.request, `${FOLDER}/AWS prod.mmd`);
  const either = new Set([...ownWan!.doc.devices, ...ownAws!.doc.devices].map((device) => device.name.toLowerCase()));
  expect(names.filter((name) => !either.has(name.toLowerCase()))).toEqual([]);
  expect(names).toEqual(expect.arrayContaining(["wan-rtr1", "core-tgw"]));
  expect(between(combined!.doc, "wan-rtr1", "core-tgw").filter((link) => link.label === "IPsec tunnel")).toHaveLength(2);
  const tgwPorts = combined!.doc.interfaces.filter((item) => item.device === "core-tgw").map((item) => item.name);
  expect(tgwPorts).toEqual(expect.arrayContaining([`${VPN} tunnel 1`, `${VPN} tunnel 2`]));
  // WAN's own diagram still has core-tgw only at its edge.
  const own = ownWan;
  expect(own!.doc.devices.map((device) => device.name)).toContain("core-tgw");
  expect(own!.doc.interfaces.filter((item) => item.device === "core-tgw")).toEqual([]);

  // Sync of one network: the combined diagram goes too only when that network is in it.
  await card.getByRole("combobox").selectOption({ label: "only WAN" });
  await row.getByRole("button", { name: "Sync now" }).click();
  await expect(card.locator(".banner-ok")).toHaveText(`Sent 1 network and the combined diagram to ${CONNECTION}.`);
  await expect(results).toHaveCount(2);
  const other = networks.find((network) => network.id !== wan.id && network.id !== aws.id)!;
  await card.getByRole("combobox").selectOption({ label: `only ${other.name}` });
  await row.getByRole("button", { name: "Sync now" }).click();
  await expect(card.locator(".banner-ok")).toHaveText(`Sent 1 network to ${CONNECTION}.`);
  await expect(results).toHaveCount(1);
  await card.getByRole("combobox").selectOption({ label: "every network it sends" });
});

test("G7 A combined diagram named like a network is refused, and turning it off removes it", async ({ page }) => {
  const client = api(page.request);
  await page.goto("/settings");
  const card = connections(page);
  const row = card.locator("tbody tr", { hasText: CONNECTION });
  await row.getByRole("button", { name: "Edit" }).click();
  const modal = page.locator(".modal");
  await expect(modal.getByLabel("Combined diagram name")).toHaveValue(NAME);
  // Its diagram would be Combined/WAN.mmd, which is the WAN network's.
  await modal.getByLabel("Combined diagram name").fill("wan");
  await modal.getByRole("button", { name: "Save connection" }).click();
  await expect(modal.locator(".banner-error")).toHaveText(
    `combined: The network WAN has the same diagram, ${FOLDER}/wan.mmd. Give the combined diagram another name.`,
  );
  await modal.getByText("Also send a combined diagram of several networks").click();
  await expect(modal.getByLabel("Combined diagram name")).toHaveCount(0);
  await modal.getByRole("button", { name: "Save connection" }).click();
  await expect(modal).toHaveCount(0);
  await expect(row).not.toContainText("Combined:");
  const saved = ((await client.get("/nerdgram")).body.items as { name: string; combined: unknown }[]).find((item) => item.name === CONNECTION);
  expect(saved?.combined).toBeNull();
  // Leave the settings as the files after this one expect: one connection.
  const asked: string[] = [];
  await row.getByRole("button", { name: "Delete" }).click();
  asked.push(await answerYes(page));
  await expect(card.locator(".banner-ok")).toHaveText(`Deleted ${CONNECTION}.`);
  expect(asked).toHaveLength(1);
});
