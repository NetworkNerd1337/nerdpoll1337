// What a viewer (role "user") and an operator (#285) see and may do.
import { answerYes, api, ensureHqDevices, ensureNetwork, ensureUser, ensureV2c, expect, signedIn, test, waitForRun } from "./lab.js";

test.describe.configure({ mode: "serial" });

let viewer: Awaited<ReturnType<typeof signedIn>>;
let hqNetwork = 0;
let emptyNetwork = 0;

test.beforeAll(async ({ browser }) => {
  const admin = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(admin.request);
  hqNetwork = await ensureHqDevices(client);
  emptyNetwork = await ensureNetwork(client, "Not scanned yet", { targets: "192.0.2.241", snmpCredentialIds: [await ensureV2c(client)] });
  await ensureUser(client, "vera");
  expect((await client.put("/settings", { allowUserScans: false })).status).toBe(200);
  await admin.close();
  viewer = await signedIn(browser, "vera");
});
test.afterAll(async () => viewer.context.close());
test.afterEach(() => expect(viewer.watched.problems, "problems seen in the browser").toEqual([]));

test("R1 a viewer has no Users, API tokens, Audit log, or Settings, and those addresses go to the dashboard", { tag: "@quick" }, async () => {
  const { page } = viewer;
  await page.goto("/dashboard");
  const nav = page.locator("#sidebar");
  await expect(nav.getByRole("link", { name: "Devices" })).toBeVisible();
  for (const label of ["Users", "API tokens", "Audit log", "Settings"]) await expect(nav.getByRole("link", { name: label })).toHaveCount(0);
  // Cluster is the one settings page a viewer has, so its link stands in for Settings, and it has no tabs over it.
  await nav.getByRole("link", { name: "Cluster" }).click();
  await expect(page.locator("h1")).toHaveText("Cluster");
  await expect(page.getByRole("navigation", { name: "Settings pages" })).toHaveCount(0);
  await page.goto("/dashboard");
  // The dashboard's Outputs card shows each output's last result, but nothing to manage.
  const outputs = page.locator("section", { has: page.locator("h2", { hasText: "Outputs" }) });
  await expect(outputs).toBeVisible();
  await expect(outputs.getByRole("link", { name: "Manage outputs" })).toHaveCount(0);
  for (const path of ["/users", "/tokens", "/audit", "/settings"]) {
    await page.goto(path);
    await page.waitForURL("**/dashboard");
  }
});

test("R2 a viewer sees no add, edit, or delete buttons; credentials show name, kind, and description only", { tag: "@quick" }, async () => {
  const { page, client } = viewer;
  const device = (await client.get("/devices?search=edge1")).body.items[0] ?? (await client.get("/devices")).body.items[0];
  const runs = (await client.get("/scans")).body.items as { id: number }[];
  const pages = ["/dashboard", "/devices", `/devices/${device.id}`, "/networks", "/scans", `/scans/${runs[0]!.id}`, "/subnets", "/configurations", "/configurations?tab=rules", "/changes", "/credentials", "/mibs"];
  const changes = /^(Add|Edit|Delete|Import|Forget|Scan now|Scan again|Cancel scan|Test|Sync)/;
  for (const path of pages) {
    await page.goto(path);
    await expect(page.locator("main h1")).toBeVisible();
    await page.waitForLoadState("networkidle");
    const buttons = (await page.locator("main").getByRole("button").allInnerTexts()).map((text) => text.trim());
    expect(buttons.filter((text) => changes.test(text)), `${path} buttons`).toEqual([]);
  }
  await expect(page.getByText("Import MIB files")).toHaveCount(0);
  await page.goto("/credentials");
  await expect(page.locator("thead th")).toHaveText(["Name", "Kind"]);
  const listed = (await client.get("/credentials")).body.items as Record<string, unknown>[];
  expect(listed.length).toBeGreaterThan(0);
  for (const item of listed) expect(Object.keys(item).sort()).toEqual(["description", "id", "kind", "name"]);
});

test("R3 the server refuses administrator routes to a viewer, and scan routes unless viewers may scan", { tag: "@quick" }, async ({ browser }) => {
  const { page, client } = viewer;
  const refused: [string, Promise<{ status: number }>][] = [
    ["GET /users", client.get("/users")],
    ["GET /audit", client.get("/audit")],
    ["GET /nerdgram", client.get("/nerdgram")],
    ["POST /networks", client.post("/networks", { name: "Viewer network", targets: "192.0.2.9" })],
    ["PUT /settings", client.put("/settings", { allowUserScans: true })],
    ["POST /credentials", client.post("/credentials", { kind: "snmp_v2c", name: "Viewer", secrets: { secret: "placeholder-viewer" } })],
    [`DELETE /networks/${hqNetwork}`, client.del(`/networks/${hqNetwork}`)],
    [`POST /networks/${hqNetwork}/scan`, client.post(`/networks/${hqNetwork}/scan`)],
  ];
  for (const [name, call] of refused) expect((await call).status, name).toBe(403);

  // With the switch on, the viewer can start and cancel a scan, and the page offers both.
  const admin = await browser.newContext({ storageState: ".auth/admin.json" });
  expect((await api(admin.request).put("/settings", { allowUserScans: true })).status).toBe(200);
  await page.goto("/networks?size=100");
  const row = page.locator("tbody tr", { hasText: "HQ devices" });
  await expect(row.getByRole("button", { name: "Edit" })).toHaveCount(0);
  await row.getByRole("button", { name: "Scan now" }).click();
  await page.waitForURL(/\/scans\/\d+$/);
  const runId = Number(page.url().split("/").pop());
  await expect(page.getByRole("button", { name: "Cancel scan" }).or(page.getByRole("button", { name: "Scan again" }))).toBeVisible();
  const cancel = await client.post(`/scans/${runId}/cancel`);
  const run = await waitForRun(client, runId);
  if (cancel.status === 409) {
    // The lab's scan can finish before the cancel arrives. The server checks the role first, so the viewer was let
    // through and told the scan is over; a refused viewer gets 403.
    expect(cancel.body.error).toBe("That scan is not running.");
    expect(run.status).toBe("completed");
  } else {
    expect(cancel.status, JSON.stringify(cancel.body)).toBeLessThan(300);
  }
  expect((await api(admin.request).put("/settings", { allowUserScans: false })).status).toBe(200);
  await admin.close();
  expect((await client.post(`/networks/${hqNetwork}/scan`)).status).toBe(403);
});

test("R4 with viewer scans off, Scans tells a viewer that an administrator starts scans", { tag: "@quick" }, async () => {
  const { page } = viewer;
  await page.goto("/scans");
  await page.getByLabel("Network").selectOption({ label: "Not scanned yet" });
  await expect(page.locator("main .empty")).toHaveText("No scans yet. An administrator starts scans from the Networks page.");
  expect(emptyNetwork).toBeGreaterThan(0);
});

// A tiny vendor MIB under a placeholder enterprise number no other file uses.
const OPERATOR_MIB = `OPERATOR-TEST-MIB DEFINITIONS ::= BEGIN
IMPORTS
    enterprises FROM SNMPv2-SMI;

operatorTest OBJECT IDENTIFIER ::= { enterprises 99985 }

END
`;

test("R5 an operator imports and deletes a MIB, under their own name in the audit log; a viewer cannot", { tag: "@quick" }, async ({ page: admin, browser }) => {
  await ensureUser(api(admin.request), "olga", "operator");
  const operator = await signedIn(browser, "olga");
  const { page } = operator;
  await page.goto("/mibs");
  await expect(page.getByText("Import MIB files")).toBeVisible();
  await page.getByLabel("MIB files", { exact: true }).setInputFiles({ name: "OPERATOR-TEST-MIB.mib", mimeType: "text/plain", buffer: Buffer.from(OPERATOR_MIB) });
  await page.getByRole("dialog").getByRole("button", { name: "Import 1 MIB" }).click();
  await expect(page.locator(".banner-ok")).toHaveText(/^Imported OPERATOR-TEST-MIB/);
  const row = page.locator("tbody tr", { hasText: "OPERATOR-TEST-MIB.mib" });
  await expect(row).toContainText("olga");

  const { page: seen, client } = viewer;
  await seen.goto("/mibs");
  await expect(seen.locator("tbody tr", { hasText: "OPERATOR-TEST-MIB.mib" })).toBeVisible();
  await expect(seen.getByText("Import MIB files")).toHaveCount(0);
  const listed = (await client.get("/mibs")).body.items as { id: number; moduleName: string }[];
  const { id } = listed.find((item) => item.moduleName === "OPERATOR-TEST-MIB")!;
  expect((await client.del(`/mibs/${id}`)).status).toBe(403);
  expect((await client.post("/mibs", { fileName: "x.mib", source: OPERATOR_MIB })).status).toBe(403);
  expect((await client.post("/mibs/delete", { ids: [id] })).status).toBe(403);

  await row.getByRole("button", { name: "Delete" }).click();
  expect(await answerYes(page)).toBe("Delete OPERATOR-TEST-MIB?");
  await expect(row).toHaveCount(0);
  const entries = (await api(admin.request).get("/audit?search=OPERATOR-TEST-MIB")).body.items as { action: string; username: string }[];
  expect(entries.map((entry) => `${entry.action} ${entry.username}`)).toEqual(["mib.delete olga", "mib.import olga"]);
  expect(operator.watched.problems).toEqual([]);
  await operator.context.close();
});

test("R6 an operator otherwise sees and may do what a viewer does; made a viewer, they lose the import", { tag: "@quick" }, async ({ page: admin, browser }) => {
  const asAdmin = api(admin.request);
  const id = await ensureUser(asAdmin, "olga", "operator");
  const operator = await signedIn(browser, "olga");
  const { page, client } = operator;
  await page.goto("/profile");
  await expect(page.locator("main")).toContainText("Signed in as olga · Operator");
  const nav = page.locator("#sidebar");
  for (const label of ["Users", "API tokens", "Audit log", "Settings"]) await expect(nav.getByRole("link", { name: label })).toHaveCount(0);
  for (const path of ["/users", "/tokens", "/audit", "/settings"]) {
    await page.goto(path);
    await page.waitForURL("**/dashboard");
  }
  const device = (await client.get("/devices")).body.items[0];
  const changes = /^(Add|Edit|Delete|Import|Forget|Scan now|Scan again|Cancel scan|Test|Sync)/;
  for (const path of ["/devices", `/devices/${device.id}`, "/networks", "/scans", "/configurations?tab=rules", "/credentials"]) {
    await page.goto(path);
    await expect(page.locator("main h1")).toBeVisible();
    await page.waitForLoadState("networkidle");
    const buttons = (await page.locator("main").getByRole("button").allInnerTexts()).map((text) => text.trim());
    expect(buttons.filter((text) => changes.test(text)), `${path} buttons`).toEqual([]);
  }
  expect((await client.get("/users")).status).toBe(403);
  expect((await client.put("/settings", { allowUserScans: true })).status).toBe(403);
  expect((await client.put(`/users/${id}`, { role: "admin" })).status).toBe(403);
  expect((await client.post(`/networks/${hqNetwork}/scan`)).status).toBe(403);
  for (const item of (await client.get("/credentials")).body.items as Record<string, unknown>[]) expect(Object.keys(item).sort()).toEqual(["description", "id", "kind", "name"]);

  await admin.goto("/users?size=100");
  const row = admin.locator("tbody tr", { has: admin.locator(".mono", { hasText: /^olga$/ }) });
  await expect(row.locator(".pill").first()).toHaveText("Operator");
  await row.getByRole("button", { name: "Edit" }).click();
  await admin.locator(".modal").getByLabel("Role").selectOption("user");
  await admin.locator(".modal").getByRole("button", { name: "Save user" }).click();
  await expect(row.locator(".pill").first()).toHaveText("Viewer");
  await page.goto("/mibs");
  await expect(page.locator("main h1")).toBeVisible();
  await expect(page.getByText("Import MIB files")).toHaveCount(0);
  expect(operator.watched.problems).toEqual([]);
  await operator.context.close();
  expect((await asAdmin.put(`/users/${id}`, { role: "operator" })).status).toBe(200);
});
