// AI identification (#199): the setup on Settings & outputs, the Unknown hosts tab of the CBOM, and what the
// migration plan makes of an accepted name. The providers are the lab's fake ones, so no question leaves this
// computer. Four hosts nobody polls are in a network of their own, "Unknown floor". The file turns the feature off,
// forgets every suggestion, and deletes the network at the end.
import type { Page } from "@playwright/test";
import { NERDGRAM_URL, answerYes, api, ensureNetwork, ensureUser, ensureV2c, expect, signedIn, test, type Api, openSettings } from "./lab.js";

test.describe.configure({ mode: "serial" });

const NAS = "198.51.100.52";
const FIREWALL = "198.51.100.53";
const SERVER = "198.51.100.54";
const BLANK = "198.51.100.55";
const AI_KEY = "placeholder-lab-ai-key";

let floorId = 0;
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
  await client.put("/ai/settings", { enabled: false, afterScans: false, includeNames: true, maxHosts: 50 });
  await client.del("/ai/identities");
  await client.put("/settings", limits);
  await client.del(`/networks/${floorId}`);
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
  await openSettings(page);
  await card(page).getByRole("link", { name: "Unknown hosts" }).click();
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
  await expect(panel(page)).toContainText(`Accepted: ${NAS} is Synology DiskStation. The migration plan names it now.`);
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
  await expect(page.getByRole("region", { name: "Move many at once" }).locator("tbody tr")).toHaveCount(1);
  await expect(page.getByRole("region", { name: "Move many at once" })).toContainText("Not a known device");
  await expect(page.getByRole("tab", { name: "Unknown hosts" })).toHaveCount(0);
  // Turned on again, the decisions are still there.
  await page.goto("/settings#ai");
  await card(page).getByRole("button", { name: "Turn on" }).click();
  await expect(card(page)).toContainText("AI identification is on.");
  expect(await counts(client)).toMatchObject({ accepted: 3 });
});
