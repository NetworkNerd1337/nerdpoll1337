// API tokens (#44), made by tara, an administrator with two-factor sign-in
// (lab.ts tokenAdmin), so the built-in admin's session is left alone. A script
// is a request context with no cookies that sends only the token. The rows
// leave the scan token in place for the Every page rows.
import { request as playwrightRequest, type APIRequestContext } from "@playwright/test";
import { BASE_URL } from "./ports.js";
import { TOKEN_ADMIN, bearer, answerYes, ensureHqDevices, expect, test, tokenAdmin, waitForRun } from "./lab.js";

test.describe.configure({ mode: "serial" });

let tara: Awaited<ReturnType<typeof tokenAdmin>>;
let script: APIRequestContext;
let viewerToken = "";
let scanToken = "";

test.beforeAll(async ({ browser }) => {
  tara = await tokenAdmin(browser);
  await tara.context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE_URL });
  // No cookies: the project's storage state would sign it in as the admin.
  script = await playwrightRequest.newContext({ storageState: { cookies: [], origins: [] } });
});
test.afterAll(async () => {
  await script.dispose();
  await tara.context.close();
});
test.afterEach(() => expect(tara.watched.problems, "problems seen in the browser").toEqual([]));

/** Fill the Create token dialog and submit it. */
async function create(name: string, role: string, days: string, code: string) {
  const { page } = tara;
  const modal = page.locator(".modal");
  await modal.getByLabel(/^Name/).fill(name);
  await modal.getByLabel("Role").selectOption(role);
  await modal.getByLabel("Expires after").selectOption(days);
  await modal.getByLabel("Code from your authenticator app").fill(code);
  await modal.getByRole("button", { name: "Create token" }).click();
}

test("K5 Create token needs a current code, shows the token once with Copy, and lists it as Never used", async () => {
  const { page, codes } = tara;
  await page.goto("/tokens");
  await expect(page.locator("main h1")).toHaveText("API tokens");
  await expect(page.locator("main .empty")).toHaveText("No API token yet. Create one for each script, with the smallest role it needs.");
  await page.locator("main").getByRole("button", { name: "Create token" }).click();
  const modal = page.locator(".modal");
  await expect(modal.getByLabel(/^Name/)).toBeFocused();
  await expect(modal.getByLabel("Expires after")).toHaveValue("90");

  await create("Inventory export", "viewer", "30", "000000");
  await expect(modal.locator(".banner-error")).toHaveText("That code did not work. Enter the current six-digit code from your authenticator app.");
  await expect(modal.getByLabel("Code from your authenticator app")).toHaveValue("");

  await modal.getByLabel("Code from your authenticator app").fill(await codes.next());
  await modal.getByRole("button", { name: "Create token" }).click();
  await expect(modal.locator(".banner-ok")).toHaveText("The token is ready. Copy it now: it is not shown again.");
  viewerToken = (await modal.locator(".token-secret").innerText()).trim();
  expect(viewerToken).toMatch(/^np_[A-Za-z0-9_-]{43}$/);
  await modal.getByRole("button", { name: "Copy" }).click();
  await expect(modal.getByRole("button", { name: "Copied" })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(viewerToken);
  await modal.getByRole("button", { name: "I saved it" }).click();
  await expect(modal).toHaveCount(0);

  const row = page.locator("main tbody tr", { hasText: "Inventory export" });
  await expect(row).toContainText(`${viewerToken.slice(0, 11)}…`);
  await expect(row).toContainText("Viewer");
  await expect(row).toContainText(`by ${TOKEN_ADMIN}`);
  await expect(row).toContainText("Never used");
  // The page never shows the token again.
  await page.reload();
  await expect(page.locator("main tbody tr")).toHaveCount(1);
  expect(await page.locator("main").innerText()).not.toContain(viewerToken.slice(11));
});

test("K6 a viewer token reads but changes nothing and never reaches the profile; the list shows its last use", async () => {
  const { page } = tara;
  const viewer = bearer(script, viewerToken);
  const me = await viewer.get("/auth/me");
  expect(me.status).toBe(200);
  expect(me.body.user.username).toBe(TOKEN_ADMIN);
  expect(me.body.token).toMatchObject({ name: "Inventory export", role: "viewer" });
  expect((await viewer.get("/devices")).status).toBe(200);
  const refused = await viewer.post("/networks", { name: "Token network", targets: "192.0.2.99" });
  expect(refused.status).toBe(403);
  const profile = await viewer.get("/profile");
  expect(profile.status).toBe(403);
  expect(profile.body.error).toBe("An API token cannot be used here. Sign in to the web interface for this.");

  await page.goto("/tokens");
  const row = page.locator("main tbody tr", { hasText: "Inventory export" });
  await expect(row).toContainText("just now");
  await expect(row).toContainText("from 127.0.0.1 · 4 calls");
  await page.goto("/audit");
  await page.getByLabel("Search the audit log").fill("token.use");
  const entry = page.locator("main tbody tr", { hasText: "token.use" }).first();
  await expect(entry).toContainText(`${TOKEN_ADMIN} via token ${viewerToken.slice(0, 11)}`);
  await expect(entry).toContainText("POST /api/networks → 403");
});

test("K7 a scan token starts a scan, and the scan and audit log name the token", async () => {
  const { page, client, codes } = tara;
  const networkId = await ensureHqDevices(client);
  await page.goto("/tokens");
  await page.locator("main").getByRole("button", { name: "Create token" }).click();
  await create("Nightly scan", "scan", "365", await codes.next());
  const modal = page.locator(".modal");
  scanToken = (await modal.locator(".token-secret").innerText()).trim();
  await modal.getByRole("button", { name: "I saved it" }).click();
  await expect(page.locator("main tbody tr", { hasText: "Nightly scan" })).toContainText("Scan");

  const started = await bearer(script, scanToken).post(`/networks/${networkId}/scan`);
  expect(started.status, JSON.stringify(started.body)).toBe(202);
  expect((await waitForRun(client, started.body.run.id)).status).toBe("completed");
  const by = `${TOKEN_ADMIN} via token ${scanToken.slice(0, 11)}`;
  await page.goto(`/scans/${started.body.run.id}`);
  await expect(page.locator("main")).toContainText(`started by ${by}`);
  await page.goto("/audit");
  await page.getByLabel("Search the audit log").fill("scan.start");
  await expect(page.locator("main tbody tr", { hasText: "scan.start" }).first()).toContainText(by);
  // A scan token changes no configuration.
  expect((await bearer(script, scanToken).post("/networks", { name: "Token network", targets: "192.0.2.99" })).status).toBe(403);
});

test("K8 Delete asks first, says Deleted, and the token stops working at once", async () => {
  const { page } = tara;
  const asked: string[] = [];
  await page.goto("/tokens");
  await page.locator("main tbody tr", { hasText: "Inventory export" }).getByRole("button", { name: "Delete" }).click();
  asked.push(await answerYes(page));
  await expect(page.locator(".banner-ok")).toHaveText("Deleted Inventory export. It no longer works.");
  expect(asked).toEqual(["Delete the API token Inventory export? Scripts that use it stop working at once."]);
  await expect(page.locator("main tbody tr")).toHaveCount(1);
  const gone = await bearer(script, viewerToken).get("/devices");
  expect(gone.status).toBe(401);
  expect(gone.body.error).toBe("The API token is not valid: it is unknown, expired, or was deleted.");
  expect((await bearer(script, scanToken).get("/devices")).status).toBe(200);
  await page.goto("/audit");
  await page.getByLabel("Search the audit log").fill("token.delete");
  await expect(page.locator("main tbody tr", { hasText: "token.delete" }).first()).toContainText(`Inventory export (${viewerToken.slice(0, 11)})`);
});
