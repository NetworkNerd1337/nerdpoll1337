// AI identification (#199, #238): the setup on Settings & outputs, the Unknown hosts of the CBOM and of Devices, and
// where an accepted name shows: the migration plan, the Map, and the switch's page. The providers are the lab's fake ones, so no question leaves this
// computer. Four hosts nobody polls are in a network of their own, "Unknown floor". The file turns the feature off,
// forgets every suggestion, and deletes its networks at the end. The hosts discovery finds are in "Office floor".
import type { Page } from "@playwright/test";
import { NERDGRAM_URL, answerYes, api, ensureNetwork, ensureUser, ensureV2c, expect, openSettings, scan, signedIn, test, type Api } from "./lab.js";

test.describe.configure({ mode: "serial" });

const NAS = "198.51.100.52";
const FIREWALL = "198.51.100.53";
const SERVER = "198.51.100.54";
const BLANK = "198.51.100.55";
const AI_KEY = "placeholder-lab-ai-key";

let floorId = 0;
let officeId = 0;
let limits: Record<string, unknown> = {};

test.beforeAll(async ({ browser }) => {
  const admin = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(admin.request);
  await ensureUser(client, "vera");
  const { settings } = (await client.get("/settings")).body;
  limits = Object.fromEntries(["cryptoConnectionsPerSecond", "cryptoMaxInFlight", "cryptoPerHost", "cryptoTimeoutMs"].map((key) => [key, settings[key]]));
  expect((await client.put("/settings", { cryptoConnectionsPerSecond: 500, cryptoMaxInFlight: 64, cryptoPerHost: 8, cryptoTimeoutMs: 1500 })).status).toBe(200);
  floorId = await ensureNetwork(client, "Unknown floor", { site: "Lab", targets: [NAS, FIREWALL, SERVER, BLANK].join("\n"), snmpCredentialIds: [await ensureV2c(client)], cryptoAllowed: true });
  const started = await client.post(`/networks/${floorId}/crypto-scan`, { scope: "all" });
  expect(started.status, JSON.stringify(started.body)).toBe(202);
  await expect.poll(async () => (await client.get(`/crypto/scans/${started.body.scan.id}`)).body.scan.status, { timeout: 60_000 }).toBe("completed");
  await admin.close();
});

test.afterAll(async ({ browser }) => {
  const admin = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(admin.request);
  await admin.request.post(`${NERDGRAM_URL}/lab/ai`, { data: { delayMs: 0 } });
  await client.put("/ai/settings", { enabled: false, afterScans: false, afterDiscovery: false, includeNames: true, includeLabels: false, drawAccepted: true, maxHosts: 50 });
  await client.del("/ai/identities");
  await client.put("/settings", limits);
  await client.del(`/networks/${floorId}`);
  if (officeId) await client.del(`/networks/${officeId}`);
  await admin.close();
});

const card = (page: Page) => page.getByRole("region", { name: "AI identification" });
const setup = (page: Page) => page.getByRole("dialog", { name: "Set up AI identification" });
const modelField = (page: Page) => setup(page).locator(".ai-model .field").locator("input, select");
const panel = (page: Page) => page.getByRole("tabpanel");
const row = (page: Page, address: string) => panel(page).locator("table.ai-table > tbody > tr").filter({ has: page.getByText(address, { exact: true }) });
const asked = async (page: Page) => (await (await page.request.get(`${NERDGRAM_URL}/lab/ai`)).json()).items as { provider: string; body: Record<string, unknown> }[];
const counts = async (client: Api) => (await client.get(`/ai/hosts?networkId=${floorId}`)).body.counts as Record<string, number>;

test("K83 AI identification is off until an administrator sets it up with Ollama, and the test asks only about a made-up host", async ({ page }) => {
  await page.goto("/cbom?tab=hosts");
  await expect(page.getByRole("tab", { name: "Assets" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tab", { name: "Unknown hosts" })).toHaveCount(0);

  await page.goto("/settings#ai");
  await expect(card(page)).toContainText("While it is off, nothing is sent to any model.");
  await card(page).getByRole("button", { name: "Set up" }).click();
  await setup(page).getByRole("radio", { name: /^Ollama/ }).check();
  await expect(setup(page).getByRole("radiogroup", { name: "Provider" }).getByRole("radio")).toHaveCount(5);
  await expect(setup(page)).toContainText("ollama pull qwen4:35b-a3b");
  await expect(setup(page).locator("input[type=url]")).toHaveValue("http://localhost:11434");
  await setup(page).getByRole("button", { name: "This computer, from Docker" }).click();
  await expect(setup(page).locator("input[type=url]")).toHaveValue("http://host.docker.internal:11434");
  await setup(page).locator("input[type=url]").fill(`${NERDGRAM_URL}/ai`);
  await setup(page).getByRole("button", { name: "Load models" }).click();
  // The model NerdPoll suggests is chosen, because this Ollama has it.
  await expect(modelField(page)).toHaveValue("qwen4:35b-a3b");
  // A model Ollama passes on to its cloud is not local.
  await modelField(page).selectOption("gpt-large:cloud");
  await expect(setup(page)).toContainText("These clues leave your network");
  await expect(setup(page).getByRole("button", { name: "Save and turn on" })).toBeDisabled();
  await modelField(page).selectOption("qwen4:35b-a3b");
  await expect(setup(page)).not.toContainText("These clues leave your network");

  const before = (await asked(page)).length;
  await setup(page).getByRole("button", { name: "Test", exact: true }).click();
  await expect(setup(page).getByRole("status")).toContainText("qwen4:35b-a3b named the sample host correctly");
  await expect(setup(page).getByRole("status")).toContainText("Synology DiskStation (storage).");
  const [question] = (await asked(page)).slice(before);
  expect(JSON.stringify(question!.body)).not.toContain("198.51.100");
  await setup(page).getByRole("button", { name: "Save and turn on" }).click();
  await expect(setup(page)).toHaveCount(0);
  await expect(card(page)).toContainText("AI identification is on.");
  await expect(card(page)).toContainText("Stays on your network");
  await expect(card(page)).toContainText("Only when you ask. At most 50 hosts at a time.");
  await card(page).getByRole("button", { name: "Test", exact: true }).click();
  await expect(card(page)).toContainText("Passed");
  await page.goto("/audit");
  await expect(page.getByRole("row").filter({ hasText: "ai.settings" }).first()).toContainText("turned on");
});

test("K84 Unknown hosts shows what is sent, asks about each host, and a person accepts, corrects, or rejects each suggestion", async ({ page }) => {
  const client = api(page.request);
  await page.goto("/cbom");
  await page.getByRole("tab", { name: "Unknown hosts" }).click();
  await expect(page.getByRole("tab", { name: "Unknown hosts" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("combobox", { name: "Network" }).selectOption({ label: "Unknown floor" });
  await expect(panel(page).getByRole("button", { name: "Not asked yet: 4. Show them." })).toBeVisible();
  await expect(row(page, NAS)).toContainText("Not known");

  // The whole question, without the host's address.
  await row(page, NAS).getByRole("button", { name: `Show the clues of ${NAS}` }).click();
  await expect(panel(page).locator(".ai-clues")).toContainText("Synology Inc.");
  await panel(page).getByRole("button", { name: "See what is sent" }).click();
  const preview = page.getByRole("dialog", { name: `What is sent about ${NAS}` });
  await expect(preview).toContainText("It stays on your network.");
  await expect(preview.locator("pre").first()).toContainText("Synology Inc.");
  await expect(preview.locator("pre").first()).not.toContainText(NAS);
  const text = await preview.locator("pre").first().innerText();
  await preview.getByRole("button", { name: "Close" }).last().click();
  await row(page, NAS).getByRole("button", { name: `Hide the clues of ${NAS}` }).click();

  const before = (await asked(page)).length;
  await page.request.post(`${NERDGRAM_URL}/lab/ai`, { data: { delayMs: 1200 } });
  await panel(page).getByRole("button", { name: "Identify 4 hosts" }).click();
  expect(await answerYes(page)).toContain("Ollama runs on your network, so nothing leaves it.");
  await expect(panel(page).locator(".ai-run")).toContainText("of 4 hosts");
  await expect(panel(page)).toContainText("Asked about 4 hosts: 3 suggested, 1 could not tell.", { timeout: 30_000 });
  await page.request.post(`${NERDGRAM_URL}/lab/ai`, { data: { delayMs: 0 } });
  const questions = (await asked(page)).slice(before);
  expect(questions).toHaveLength(4);
  // What the preview showed is what was sent.
  expect(questions.map((item) => (item.body.messages as { content: string }[]).at(-1)!.content.trim())).toContain(text.trim());

  await expect(row(page, NAS)).toContainText("Synology DiskStation");
  await expect(row(page, NAS)).toContainText("Named in the clues");
  await expect(row(page, NAS)).toContainText("High confidence");
  await expect(row(page, BLANK)).toContainText("The clues fit too many products to name one.");
  await expect(row(page, BLANK)).toContainText("Could not tell");

  await row(page, NAS).getByRole("button", { name: `Accept the suggestion for ${NAS}` }).click();
  await expect(panel(page)).toContainText(`Accepted: ${NAS} is Synology DiskStation. NerdPoll shows it by that name now.`);
  await row(page, SERVER).getByRole("button", { name: `Reject the suggestion for ${SERVER}` }).click();
  await expect(row(page, SERVER)).toContainText("Rejected");
  await row(page, FIREWALL).getByRole("button", { name: `Correct the suggestion for ${FIREWALL}` }).click();
  const correct = page.getByRole("dialog", { name: `What ${FIREWALL} is` });
  await correct.getByLabel("Product").fill("FortiGate 60F");
  await correct.getByRole("button", { name: "Save and accept" }).click();
  await expect(row(page, FIREWALL)).toContainText("Fortinet FortiGate 60F");
  await expect(row(page, FIREWALL)).toContainText("Corrected by hand");
  expect(await counts(client)).toEqual({ new: 0, suggested: 0, unknown: 1, failed: 0, accepted: 2, rejected: 1 });

  // The tiles filter, and Earlier runs has the run.
  await panel(page).getByRole("button", { name: "Accepted: 2. Show them." }).click();
  await expect(panel(page).locator("table.ai-table > tbody > tr")).toHaveCount(2);
  await panel(page).getByText("Earlier runs").click();
  await expect(panel(page).locator(".ai-runs tbody tr").first()).toContainText("qwen4:35b-a3b");
  await expect(panel(page).locator(".ai-runs tbody tr").first()).toContainText("3 suggested, 1 could not tell");
});

test("K85 The migration plan names an accepted host as identified and not polled, and a viewer sees the suggestions but decides nothing", async ({ page, browser }) => {
  await page.goto(`/cbom?tab=plan&networkId=${floorId}`);
  const platforms = page.getByRole("region", { name: "Move many at once" });
  const firewall = platforms.locator("tbody tr").filter({ hasText: "Fortinet FortiGate 60F" });
  await expect(firewall).toContainText("Firewall · FortiOS");
  await expect(firewall).toContainText("Identified, not polled");
  await expect(platforms.locator("tbody tr").filter({ hasText: "Not a known device" })).toContainText("Discovery has not polled it");
  await firewall.getByRole("button", { name: "Show the endpoints of Fortinet FortiGate 60F" }).click();
  await expect(page.locator("table.plan-items > tbody > tr")).toHaveCount(2);
  await expect(page.locator("table.plan-items > tbody > tr").first()).toContainText("Fortinet FortiGate 60FIdentified, not polled");
  await platforms.getByRole("link", { name: "Find out what they are" }).click();
  await expect(page.getByRole("tab", { name: "Unknown hosts" })).toHaveAttribute("aria-selected", "true");

  const viewer = await signedIn(browser, "vera");
  await viewer.page.goto(`/cbom?tab=hosts&networkId=${floorId}`);
  await expect(row(viewer.page, NAS)).toContainText("Synology DiskStation");
  await expect(panel(viewer.page).getByRole("button", { name: /Identify|Ask again|Accept the|Correct|Reject/ })).toHaveCount(0);
  await row(viewer.page, NAS).getByRole("button", { name: `Show the clues of ${NAS}` }).click();
  await expect(panel(viewer.page).getByRole("button", { name: "See what is sent" })).toBeVisible();
  expect(viewer.watched.problems).toEqual([]);
  await viewer.context.close();
});

test("K86 A cloud provider needs a key and a recorded confirmation, several suggestions are decided at once, and turning it off changes the CBOM page back", async ({ page }) => {
  const client = api(page.request);
  await client.del("/ai/identities");
  // The name corrected by hand in K84 is a person's, so that leaves it. It goes on its own.
  const named = (await client.get(`/ai/hosts?networkId=${floorId}`)).body.items.find((item: { address: string }) => item.address === FIREWALL).identity as { id: number };
  expect((await client.del(`/ai/identities/${named.id}`)).status).toBe(200);
  await page.goto("/settings#ai");
  await card(page).getByRole("button", { name: "Change setup" }).click();
  await setup(page).getByRole("radio", { name: /^Anthropic/ }).check();
  await expect(setup(page).getByRole("link", { name: "platform.claude.com/settings/keys" })).toBeVisible();
  await expect(modelField(page)).toHaveValue("claude-opus-5-6");
  await expect(setup(page)).toContainText("These clues leave your network");
  // A wrong key: the provider's refusal, without the key.
  await setup(page).locator("input[type=password]").fill("placeholder-wrong-key");
  await setup(page).getByRole("button", { name: "Test", exact: true }).click();
  await expect(setup(page).getByRole("alert")).toContainText("Anthropic refused the API key");
  await expect(setup(page)).not.toContainText("placeholder-wrong-key");
  await setup(page).locator("input[type=password]").fill(AI_KEY);
  await setup(page).getByRole("button", { name: "Test", exact: true }).click();
  await expect(setup(page).getByRole("status")).toContainText("claude-opus-5-6 named the sample host correctly");
  await expect(setup(page).getByRole("button", { name: "Save setup" })).toBeDisabled();
  await setup(page).getByLabel("I may send this information there").check();
  await setup(page).getByLabel(/^Most hosts at a time/).fill("3");
  await setup(page).getByRole("button", { name: "Save setup" }).click();
  await expect(card(page)).toContainText("Leaves your network");
  await expect(card(page)).toContainText("API key stored");
  expect(JSON.stringify((await client.get("/ai/settings")).body)).not.toContain(AI_KEY);

  await page.goto(`/cbom?tab=hosts&networkId=${floorId}`);
  await panel(page).getByRole("button", { name: "Identify 3 hosts" }).click();
  const question = await answerYes(page);
  expect(question).toContain("Their clues go to Anthropic and leave your network.");
  expect(question).toContain("1 more is left for the next run.");
  await expect(panel(page)).toContainText("Asked about 3 hosts: 3 suggested, 0 could not tell.");
  await panel(page).getByLabel("Select the 3 suggestions on this page").check();
  await panel(page).getByRole("button", { name: "Accept selected (3)" }).click();
  await expect(panel(page)).toContainText("Accepted 3 suggestions.");
  expect(await counts(client)).toMatchObject({ accepted: 3, new: 1 });

  // A run can be stopped; what it learned stays.
  await page.request.post(`${NERDGRAM_URL}/lab/ai`, { data: { delayMs: 8000 } });
  await panel(page).getByRole("button", { name: "Identify 1 host" }).click();
  await answerYes(page);
  await panel(page).getByRole("button", { name: "Stop", exact: true }).click();
  await answerYes(page);
  await expect(panel(page)).toContainText("Stopped after 0 of 1 host");

  await page.goto("/settings#ai");
  await card(page).getByRole("button", { name: "Turn off" }).click();
  await answerYes(page);
  await expect(card(page)).toContainText("AI identification is off. Nothing is sent.");
  await page.goto(`/cbom?tab=plan&networkId=${floorId}`);
  // What was accepted stays (#259).
  await expect(page.getByRole("region", { name: "Move many at once" }).locator("tbody tr").filter({ hasText: "Identified, not polled" })).toHaveCount(3);
  await expect(page.getByRole("region", { name: "Move many at once" })).toContainText("Not a known device");
  await expect(page.getByRole("tab", { name: "Unknown hosts" })).toHaveCount(0);
  // Turned on again, the tab is back.
  await page.goto("/settings#ai");
  await card(page).getByRole("button", { name: "Turn on" }).click();
  await expect(card(page)).toContainText("AI identification is on.");
  expect(await counts(client)).toMatchObject({ accepted: 3 });
});

const SWITCH = "floor-sw1.example.com";
const FILES = "198.51.100.57";
const PRINTER = "198.51.100.58";
const PHONE = "198.51.100.59";
const LOCKED = "198.51.100.60";

test("K88 Devices has an Unknown hosts tab with what discovery found: how, on which switch port, and what a run leaves out", async ({ page }) => {
  const client = api(page.request);
  officeId = await ensureNetwork(client, "Office floor", { site: "Lab", targets: "198.51.100.56\n198.51.100.60", snmpCredentialIds: [await ensureV2c(client)], collectEndpoints: true });
  expect((await scan(client, officeId)).status).toBe("completed");
  await openSettings(page);
  await card(page).getByRole("link", { name: "Unknown hosts" }).click();
  await expect(page).toHaveURL(/\/devices\?tab=hosts$/);
  await expect(page.getByRole("tab", { name: "Unknown hosts" })).toHaveAttribute("aria-selected", "true");
  await panel(page).getByRole("combobox", { name: "Network" }).selectOption({ label: "Office floor" });
  await expect(panel(page).getByRole("button", { name: "Not asked yet: 4. Show them." })).toContainText("2 with too little to go by");
  await expect(row(page, FILES)).toContainText(`Office floor · neighborOn ${SWITCH} Ethernet1`);
  await expect(row(page, PRINTER)).toContainText(`Office floor · switch portOn ${SWITCH} Ethernet2, VLAN 10`);
  await expect(row(page, PHONE)).toContainText("Too little to go by, so a run leaves it out.");
  await expect(row(page, LOCKED)).toContainText("Office floor · answers TCP");
  await row(page, LOCKED).getByRole("button", { name: `Show the clues of ${LOCKED}` }).click();
  await expect(panel(page).locator(".ai-clues")).toContainText("Of its management ports, TCP 22 open, TCP 443 open.");

  await panel(page).getByRole("combobox", { name: "Found by" }).selectOption({ label: "CDP or LLDP neighbor" });
  await expect(panel(page).locator("table.ai-table > tbody > tr")).toHaveCount(1);
  await expect(page).toHaveURL(/foundBy=neighbor/);
  await panel(page).getByRole("button", { name: "Clear filters" }).click();
  // The other tab is the devices, and starts without these filters.
  await page.getByRole("tab", { name: "Polled devices" }).click();
  await expect(page.getByRole("searchbox", { name: "Search devices" })).toBeVisible();
  // The CBOM's tab has only what crypto scans found.
  await page.goto(`/cbom?tab=hosts&networkId=${officeId}`);
  await expect(panel(page)).toContainText("No unknown host here.");
  await panel(page).getByRole("link", { name: "Devices" }).click();
  await expect(page).toHaveURL(/\/devices\?tab=hosts/);
});

test("K89 Port descriptions are sent only when chosen, a discovery scan asks by itself when chosen, and an accepted name shows on the switch's page", async ({ page }) => {
  const client = api(page.request);
  await page.goto("/settings#ai");
  await card(page).getByRole("button", { name: "Change setup" }).click();
  await expect(setup(page).getByLabel(/^Send VLAN names and port descriptions/)).not.toBeChecked();
  await setup(page).getByLabel(/^Send VLAN names and port descriptions/).check();
  await setup(page).getByLabel(/^Ask after each discovery scan/).check();
  await setup(page).getByRole("button", { name: "Save setup" }).click();
  await expect(card(page)).toContainText("After each discovery scan, and when you ask. At most 3 hosts at a time. VLAN names and port descriptions are sent.");
  await page.request.post(`${NERDGRAM_URL}/lab/ai`, { data: { delayMs: 0 } });
  expect((await scan(client, officeId)).status).toBe("completed");
  await expect.poll(async () => (await client.get(`/ai/hosts?networkId=${officeId}`)).body.counts.suggested).toBe(2);

  await page.goto(`/devices?tab=hosts&networkId=${officeId}`);
  await panel(page).getByText("Earlier runs").click();
  await expect(panel(page).locator(".ai-runs tbody tr").first()).toContainText("after a discovery scan");
  await row(page, FILES).getByRole("button", { name: `Accept the suggestion for ${FILES}` }).click();
  await expect(panel(page)).toContainText(`Accepted: ${FILES} is Synology DiskStation. NerdPoll shows it by that name now.`);
  await row(page, PRINTER).getByRole("button", { name: `Accept the suggestion for ${PRINTER}` }).click();
  await expect(panel(page)).toContainText(`Accepted: ${PRINTER} is Network printer.`);

  await row(page, FILES).getByRole("link", { name: SWITCH }).click();
  const section = (name: RegExp) => page.locator("section", { has: page.locator("h2", { hasText: name }) });
  const neighbor = section(/^Neighbors/).locator("tbody tr").filter({ hasText: FILES });
  await expect(neighbor).toContainText("files.example.com");
  await expect(neighbor).toContainText("Synology DiskStationIdentified by AI");
  await expect(section(/^Endpoints/).locator("tbody tr").filter({ hasText: PRINTER })).toContainText("Network printerIdentified by AI");
  await section(/^Endpoints/).getByRole("link", { name: "Network printer" }).click();
  await expect(row(page, PRINTER)).toContainText("Accepted");
});

test("K90 The Map draws accepted hosts with an AI mark, a neighbor by its name and a host on its switch port, and leaves them out on request", async ({ page }) => {
  const client = api(page.request);
  await page.goto(`/map?networkId=${officeId}`);
  const map = page.locator("svg.map");
  const node = (name: string) => map.locator(".map-node", { has: page.locator(".map-name", { hasText: name }) });
  await expect(node("files")).toContainText("Synology DiskStation");
  await expect(node("files").locator("title").first()).toHaveText(`files: server, neighbor NerdPoll did not poll, identified by AI as Synology DiskStation, ${FILES}`);
  await expect(node("files").locator(".map-ai")).toHaveText("AI");
  await expect(node("Network printer")).toContainText(PRINTER);
  await expect(node("Network printer").locator("title").first()).toHaveText(`Network printer: endpoint, neighbor NerdPoll did not poll, identified by AI, ${PRINTER}`);
  await expect(map.locator(".map-link[data-kind=port]")).toHaveCount(1);
  await expect(page.locator(".map-legend")).toContainText("Identified by AI and accepted, not polled");
  await page.getByRole("button", { name: "Tables" }).click();
  await expect(page.getByRole("table", { name: "Devices on the map" }).getByRole("row").filter({ hasText: PRINTER })).toContainText("identified by AI, not polled");
  await expect(page.getByRole("table", { name: "Links on the map" })).toContainText("learned on the switch port");
  await page.getByRole("button", { name: "Map", exact: true }).click();
  await page.getByLabel("Show identified hosts").click();
  await expect(node("Network printer")).toHaveCount(0);
  await expect(page).toHaveURL(/hosts=hide/);

  // Kept out of the drawings altogether by the setting.
  expect((await client.put("/ai/settings", { drawAccepted: false })).status).toBe(200);
  await page.goto(`/map?networkId=${officeId}`);
  await expect(node("files")).toBeVisible();
  await expect(map.locator(".map-ai")).toHaveCount(0);
  await expect(page.getByLabel("Show identified hosts")).toHaveCount(0);
});
