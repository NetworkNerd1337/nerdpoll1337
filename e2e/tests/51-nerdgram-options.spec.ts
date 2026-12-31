// A NerdGram connection's own choices (#117): plain HTTP must be ticked, the
// diagrams' layout (view, grouping, direction, down links), and which networks
// it sends. The lab's NerdGram keeps what it is sent, with the layout
// (GET /lab/diagrams). This file adds its own connection and deletes it, so the
// files after it find the settings as they were.
import { createServer, type AddressInfo } from "node:net";
import type { Page } from "@playwright/test";
import { NERDGRAM_TOKEN, NERDGRAM_URL, answerYes, api, ensureHqDevices, ensureNetwork, ensureV2c, expect, test, openSettings } from "./lab.js";

test.describe.configure({ mode: "serial" });

const CONNECTION = "Options NerdGram";
const FOLDER = "Options";

const connections = (page: Page) => page.locator("section", { has: page.locator("h2", { hasText: "NerdGram connections" }) });

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(context.request);
  await ensureHqDevices(client);
  // A second network, which this connection does not send (20-networks makes the same one).
  await ensureNetwork(client, "Never scanned", { targets: "192.0.2.240", snmpCredentialIds: [await ensureV2c(client)] });
  await context.close();
});

test("G8 A NerdGram connection needs Allow plain HTTP for an http:// address, and saves its layout and the networks it sends", async ({ page }) => {
  await openSettings(page);
  await page.getByRole("button", { name: "Add NerdGram" }).click();
  const modal = page.locator(".modal");
  // A new connection suggests an https:// address.
  await expect(modal.getByLabel("NerdGram address")).toHaveValue("https://nerdgram.example.com");
  await modal.getByLabel("Name", { exact: true }).fill(CONNECTION);
  await modal.getByLabel("NerdGram address").fill(NERDGRAM_URL);
  await modal.getByLabel("API token").fill(NERDGRAM_TOKEN);
  await modal.getByLabel("Folder in NerdGram").fill(FOLDER);
  await expect(modal.locator(".banner-warn")).toHaveText("This is a plain HTTP address. Use https://, or tick Allow plain HTTP if NerdGram is on this machine or a network you control.");
  await modal.getByRole("button", { name: "Save connection" }).click();
  await expect(modal.locator(".banner-error")).toHaveText("Use an https:// address, or turn on Allow plain HTTP for this connection.");
  await modal.getByLabel("Allow plain HTTP for this connection").check();
  await expect(modal.locator(".banner-warn")).toContainText("Over plain HTTP, the read-write token and every device name, address, and interface cross the network unencrypted");

  // The layered view groups nothing; Layer 3 groups by VRF, site, or role.
  const group = modal.getByLabel("Group devices by");
  await modal.getByLabel("Diagram view").selectOption("layered");
  await expect(group).toBeDisabled();
  await expect(modal).toContainText("The layered view tags site, VRF, and VLAN instead, so it groups nothing.");
  await modal.getByLabel("Diagram view").selectOption("l3");
  await expect(group).toBeEnabled();
  await expect(group.locator("option")).toHaveText(["No grouping", "VRF", "Site", "Role"]);
  await group.selectOption("vrf");
  // Layer 2 has no VRF grouping: the choice falls back to none.
  await modal.getByLabel("Diagram view").selectOption("l2");
  await expect(group).toHaveValue("");
  await expect(group.locator("option")).toHaveText(["No grouping", "Site", "Role", "Platform"]);
  await modal.getByLabel("Diagram view").selectOption("l3");
  await group.selectOption("vrf");
  await modal.getByLabel("Direction").selectOption("TD");
  await modal.getByLabel("Draw links that are down").check();

  // Only the networks I choose: Save waits for one.
  const sends = modal.locator("fieldset", { hasText: "Networks to send" });
  await sends.getByLabel("Only the networks I choose").check();
  await expect(sends).toContainText("Choose at least one network.");
  await expect(modal.getByRole("button", { name: "Save connection" })).toBeDisabled();
  await sends.getByLabel("HQ devices", { exact: true }).check();
  await modal.getByRole("button", { name: "Save connection" }).click();
  await expect(modal).toHaveCount(0);

  const row = connections(page).locator("tbody tr", { hasText: CONNECTION });
  await expect(row.locator(".pill", { hasText: "Plain HTTP" })).toBeVisible();
  await expect(row).toContainText("Layer 3 (subnets) · grouped by VRF · top to bottom · down links drawn");
  await expect(row).toContainText("Only HQ devices");
  const saved = ((await api(page.request).get("/nerdgram")).body.items as { name: string }[]).find((item) => item.name === CONNECTION);
  const hq = ((await api(page.request).get("/networks")).body.items as { id: number; name: string }[]).find((network) => network.name === "HQ devices")!;
  expect(saved).toMatchObject({ allowHttp: true, view: "l3", groupBy: "vrf", direction: "TD", includeDown: true, allNetworks: false, networkIds: [hq.id] });

  // Edit shows the choices as saved.
  await row.getByRole("button", { name: "Edit" }).click();
  await expect(modal.getByLabel("Group devices by")).toHaveValue("vrf");
  await expect(modal.getByLabel("Direction")).toHaveValue("TD");
  await expect(modal.getByLabel("Allow plain HTTP for this connection")).toBeChecked();
  await expect(modal.locator("fieldset", { hasText: "Networks to send" }).getByLabel("HQ devices", { exact: true })).toBeChecked();
  await modal.getByRole("button", { name: "Cancel" }).click();
});

test("G9 Sync now sends only the connection's networks, with its layout, and refuses one it does not send", async ({ page }) => {
  await openSettings(page);
  const card = connections(page);
  const row = card.locator("tbody tr", { hasText: CONNECTION });
  await row.getByRole("button", { name: "Sync now" }).click();
  await expect(card.locator(".banner-ok")).toHaveText(`Sent 1 network to ${CONNECTION}.`);
  await expect(card.locator("ul li")).toHaveCount(1);
  await expect(card.locator("ul li")).toContainText(`HQ devices → ${FOLDER}/HQ devices.mmd: Sent`);

  // What NerdGram got: the layout with the diagram.
  const items = (await (await page.request.get(`${NERDGRAM_URL}/lab/diagrams`)).json()).items as { path: string; view: string; groupBy?: string; direction?: string; includeDown?: boolean }[];
  const sent = items.filter((item) => item.path.startsWith(`${FOLDER}/`));
  expect(sent.map((item) => item.path)).toEqual([`${FOLDER}/HQ devices.mmd`]);
  expect(sent[0]).toMatchObject({ view: "l3", groupBy: "vrf", direction: "TD", includeDown: true });

  // A network the connection does not send is refused by name.
  await card.getByRole("combobox").selectOption({ label: "only Never scanned" });
  await row.getByRole("button", { name: "Sync now" }).click();
  await expect(card.locator(".banner-error")).toHaveText("This connection does not send Never scanned. Edit it to add the network.");
  await card.getByRole("combobox").selectOption({ label: "every network it sends" });

  // Leave the settings as the files after this one expect.
  await row.getByRole("button", { name: "Delete" }).click();
  await answerYes(page);
  await expect(card.locator(".banner-ok")).toHaveText(`Deleted ${CONNECTION}.`);
});

test("G22 A NerdGram connection's Address for links is where its links open, and nothing is sent there", async ({ page }) => {
  await openSettings(page);
  const card = connections(page);
  await page.getByRole("button", { name: "Add NerdGram" }).click();
  const modal = page.locator(".modal");
  await modal.getByLabel("Name", { exact: true }).fill("Links NerdGram");
  await modal.getByLabel("NerdGram address").fill(NERDGRAM_URL);
  await modal.getByLabel("Allow plain HTTP for this connection").check();
  await modal.getByLabel("API token").fill(NERDGRAM_TOKEN);
  await modal.getByLabel("Folder in NerdGram").fill("Links");
  const links = modal.getByLabel("Address for links");
  await expect(links).toHaveValue("");
  await modal.locator("fieldset", { hasText: "Networks to send" }).getByLabel("Only the networks I choose").check();
  await modal.locator("fieldset", { hasText: "Networks to send" }).getByLabel("HQ devices", { exact: true }).check();

  await links.fill("ftp://nerdgram.example.com");
  await modal.getByRole("button", { name: "Save connection" }).click();
  await expect(modal.locator(".banner-error")).toHaveText("Use an http:// or https:// address.");
  await links.fill("https://nerdgram.example.com/");
  await modal.getByRole("button", { name: "Save connection" }).click();
  await expect(modal).toHaveCount(0);

  // The diagram goes to the connection's own address; the link opens the other.
  const row = card.locator("tbody tr", { hasText: "Links NerdGram" });
  await expect(row).toContainText("Links open https://nerdgram.example.com");
  await row.getByRole("button", { name: "Sync now" }).click();
  await expect(card.locator(".banner-ok")).toHaveText("Sent 1 network to Links NerdGram.");
  await expect(card.locator("ul li").getByRole("link", { name: "Open HQ devices in NerdGram" })).toHaveAttribute("href", "https://nerdgram.example.com/edit/Links/HQ%20devices.mmd");
  const items = (await (await page.request.get(`${NERDGRAM_URL}/lab/diagrams`)).json()).items as { path: string }[];
  expect(items.some((item) => item.path === "Links/HQ devices.mmd")).toBe(true);

  // Emptied, links use the connection's address again.
  await row.getByRole("button", { name: "Edit" }).click();
  await expect(links).toHaveValue("https://nerdgram.example.com");
  await links.fill("");
  await modal.getByRole("button", { name: "Save connection" }).click();
  await expect(modal).toHaveCount(0);
  await row.getByRole("button", { name: "Diagrams" }).click();
  await expect(modal.getByRole("link", { name: /Open.*NerdGram/ }).first()).toHaveAttribute("href", `${NERDGRAM_URL}/edit/Links/HQ%20devices.mmd`);
  await modal.locator(".form-actions").getByRole("button", { name: "Close" }).click();

  await row.getByRole("button", { name: "Delete" }).click();
  await answerYes(page);
  await expect(card.locator(".banner-ok")).toHaveText("Deleted Links NerdGram.");
});

test("G23 Test says in words why NerdGram could not be reached", async ({ page }) => {
  // A port that was free a moment ago: nothing listens there.
  const free = createServer();
  await new Promise<void>((resolve) => free.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${(free.address() as AddressInfo).port}`;
  await new Promise<void>((resolve) => free.close(() => resolve()));
  const created = await api(page.request).post("/nerdgram", { name: "Down NerdGram", baseUrl, allowHttp: true, token: NERDGRAM_TOKEN, autoSync: false });
  expect(created.status).toBe(201);
  await openSettings(page);
  const card = connections(page);
  const row = card.locator("tbody tr", { hasText: "Down NerdGram" });
  await row.getByRole("button", { name: "Test" }).click();
  await expect(card.locator(".banner-error")).toContainText(`Could not reach NerdGram at ${baseUrl}: nothing listens there.`);
  expect((await api(page.request).del(`/nerdgram/${created.body.consumer.id}`)).status).toBeLessThan(300);
});
