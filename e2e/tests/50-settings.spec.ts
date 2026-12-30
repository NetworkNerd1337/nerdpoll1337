import { NERDGRAM_READONLY_TOKEN, NERDGRAM_TOKEN, NERDGRAM_URL, api, answerYes, ensureHqDevices, expect, syncSummary, test, openSettings } from "./lab.js";

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  await ensureHqDevices(api(context.request));
  await context.close();
});

const connections = (page: import("@playwright/test").Page) => page.locator("section", { has: page.locator("h2", { hasText: "NerdGram connections" }) });

test("G1 Add NerdGram saves a connection, never shows the token again, and refuses a bad folder", { tag: "@quick" }, async ({ page }) => {
  await openSettings(page);
  await expect(connections(page).locator(".empty")).toHaveText("No NerdGram connection yet. Add one so NerdPoll knows where to send diagrams.");
  await page.getByRole("button", { name: "Add NerdGram" }).click();
  const modal = page.locator(".modal");
  await modal.getByLabel("Name", { exact: true }).fill("Lab NerdGram");
  await modal.getByLabel("NerdGram address").fill(NERDGRAM_URL);
  // The lab's NerdGram is on this machine, over plain HTTP: that needs its own tick (#117).
  await expect(modal.locator(".banner-warn")).toHaveText("This is a plain HTTP address. Use https://, or tick Allow plain HTTP if NerdGram is on this machine or a network you control.");
  await modal.getByLabel("Allow plain HTTP for this connection").check();
  await modal.getByLabel("API token").fill(NERDGRAM_TOKEN);
  const folder = modal.getByLabel("Folder in NerdGram");
  await folder.fill("Lab*Diagrams");
  await modal.getByRole("button", { name: "Save connection" }).click();
  // The browser refuses the pattern; nothing is sent.
  await expect(modal).toBeVisible();
  expect(await folder.evaluate((input: HTMLInputElement) => input.validity.patternMismatch)).toBe(true);
  expect((await api(page.request).get("/nerdgram")).body.items).toHaveLength(0);
  // The server refuses it too.
  const refused = await api(page.request).post("/nerdgram", { name: "x", baseUrl: NERDGRAM_URL, allowHttp: true, token: NERDGRAM_TOKEN, folder: "Lab*Diagrams" });
  expect(refused.status).toBe(400);
  await folder.fill("Lab/Diagrams_1.0 - test");
  await modal.getByRole("button", { name: "Save connection" }).click();
  await expect(modal).toHaveCount(0);
  await expect(connections(page).locator(".banner-ok")).toHaveText("Saved Lab NerdGram. Use Test to check the token.");
  const row = connections(page).locator("tbody tr", { hasText: "Lab NerdGram" });
  await expect(row).toContainText(NERDGRAM_URL);
  await expect(row).toContainText("Lab/Diagrams_1.0 - test/");
  const listed = JSON.stringify((await api(page.request).get("/nerdgram")).body);
  expect(listed).not.toContain(NERDGRAM_TOKEN);
  expect(listed).toContain('"hasToken":true');
  await row.getByRole("button", { name: "Edit" }).click();
  await expect(modal.getByLabel("API token")).toHaveValue("");
  await expect(modal).toContainText("A token is stored. Leave empty to keep it.");
  expect(await page.content()).not.toContain(NERDGRAM_TOKEN);
  await modal.getByRole("button", { name: "Cancel" }).click();
});

test("G2 Test reports the token's name and scope; a read-only token is reported as unusable", { tag: "@quick" }, async ({ page }) => {
  const client = api(page.request);
  const created = await client.post("/nerdgram", { name: "Read-only NerdGram", baseUrl: NERDGRAM_URL, allowHttp: true, token: NERDGRAM_READONLY_TOKEN, folder: "NerdPoll" });
  expect(created.status).toBe(201);
  await openSettings(page);
  const card = connections(page);
  await card.locator("tbody tr", { hasText: "Lab NerdGram" }).getByRole("button", { name: "Test" }).click();
  await expect(card.locator(".banner-ok")).toHaveText('Connected as token "lab" with read-write scope.');
  await card.locator("tbody tr", { hasText: "Read-only NerdGram" }).getByRole("button", { name: "Test" }).click();
  await expect(card.locator(".banner-error")).toHaveText('Connected as token "lab-readonly", but its scope is read. NerdPoll needs a read-write token to write diagrams.');
});

test("G3 Sync now lists each network's result and path", { tag: "@quick" }, async ({ page }) => {
  await openSettings(page);
  const card = connections(page);
  const client = api(page.request);
  const networks = (await client.get("/networks")).body.items as { id: number; name: string }[];
  await card.locator("tbody tr", { hasText: "Lab NerdGram" }).getByRole("button", { name: "Sync now" }).click();
  await expect(card.locator(".banner-ok")).toHaveText(await syncSummary(client, networks, "Lab NerdGram"));
  const results = card.locator("ul li");
  await expect(results).toHaveCount(networks.length);
  const hq = results.filter({ hasText: "HQ devices →" });
  await expect(hq).toHaveCount(1);
  await expect(hq.locator(".mono")).not.toHaveText("");
  await expect(card.locator("tbody tr", { hasText: "Lab NerdGram" })).toContainText("ok");
  // The read-only connection's sync fails for every network with devices and
  // says why; a network with no devices yet is skipped.
  let withDevices = 0;
  for (const network of networks) if ((await client.get(`/devices?networkId=${network.id}`)).body.total > 0) withDevices += 1;
  await card.locator("tbody tr", { hasText: "Read-only NerdGram" }).getByRole("button", { name: "Sync now" }).click();
  await expect(card.locator(".banner-error")).toHaveText(`${withDevices} of ${networks.length} networks failed.`);
  await expect(results.filter({ hasText: "HQ devices →" })).toContainText("read-write scope");
  await expect(results.filter({ hasText: "Skipped: no devices discovered yet." })).toHaveCount(networks.length - withDevices);
});

test("G4 Delete on a connection asks first and says diagrams in NerdGram stay", { tag: "@quick" }, async ({ page }) => {
  const asked: string[] = [];
  await openSettings(page);
  const card = connections(page);
  await card.locator("tbody tr", { hasText: "Read-only NerdGram" }).getByRole("button", { name: "Delete" }).click();
  asked.push(await answerYes(page));
  await expect(card.locator(".banner-ok")).toHaveText("Deleted Read-only NerdGram.");
  expect(asked).toEqual(["Delete the connection Read-only NerdGram? Diagrams already in NerdGram stay."]);
  await expect(card.locator("tbody tr")).toHaveCount(1);
});

test("G5 Scanning saves its settings and says Saved settings.", { tag: "@quick" }, async ({ page }) => {
  const client = api(page.request);
  const before = (await client.get("/settings")).body.settings;
  await openSettings(page);
  const card = page.locator("section", { has: page.locator("h2", { hasText: "Scanning" }) });
  await card.getByLabel("Scans at the same time").fill("3");
  await card.getByLabel("Scan history kept per network").fill("150");
  await card.getByText("Let viewers (non-admin users) start and cancel scans.").click();
  await card.getByRole("button", { name: "Save settings" }).click();
  await expect(card.locator(".banner-ok")).toHaveText("Saved settings.");
  expect((await client.get("/settings")).body.settings).toMatchObject({ maxConcurrentScans: 3, scanHistoryPerNetwork: 150, allowUserScans: !before.allowUserScans });
  await page.reload();
  await expect(card.getByLabel("Scans at the same time")).toHaveValue("3");
  // Put it back for the viewer checks.
  expect((await client.put("/settings", { maxConcurrentScans: before.maxConcurrentScans, scanHistoryPerNetwork: before.scanHistoryPerNetwork, allowUserScans: before.allowUserScans })).status).toBe(200);
});
