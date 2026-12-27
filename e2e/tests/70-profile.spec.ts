// Profile, as the viewer pat, so the admin session the other files use is not signed out.
import type { Browser, Page } from "@playwright/test";
import { BASE_URL } from "./ports.js";
import { USER_PASSWORD, api, confirmDialog, ensureUser, expect, signedIn, test, totp, watch, type Watch } from "./lab.js";

test.describe.configure({ mode: "serial" });

const NEW_PASSWORD = "Placeholder-Profile-Pass-2";
let pat: Awaited<ReturnType<typeof signedIn>>;
let secret = "";
let recoveryCodes: string[] = [];
let enabledWindow = 0;

test.beforeAll(async ({ browser }) => {
  const admin = await browser.newContext({ storageState: ".auth/admin.json" });
  await ensureUser(api(admin.request), "pat");
  await admin.close();
  pat = await signedIn(browser, "pat");
});
test.afterAll(async () => pat.context.close());
test.afterEach(() => expect(pat.watched.problems, "problems seen in the browser").toEqual([]));

const card = (page: Page, title: string) => page.locator("section.card", { has: page.locator("h2", { hasText: title }) });

test("P1 Profile saves your details and says Saved details.", async () => {
  const { page } = pat;
  await page.goto("/profile");
  const details = card(page, "Details");
  await details.getByLabel("First name").fill("Pat");
  await details.getByLabel("Last name").fill("Example");
  await details.getByLabel("Phone number").fill("+1 555 0100");
  await details.getByRole("button", { name: "Save details" }).click();
  await expect(details.locator(".banner-ok")).toHaveText("Saved details.");
  await expect(page.locator(".sidebar-foot")).toContainText("Pat Example");
  await page.reload();
  await expect(card(page, "Details").getByLabel("Phone number")).toHaveValue("+1 555 0100");
});

test("P2 changing your password signs out your other sessions, and the list updates", async ({ browser }) => {
  const other = await signedIn(browser, "pat");
  const { page } = pat;
  await page.goto("/profile");
  const sessions = card(page, "Sessions").locator("tbody tr");
  await expect(sessions).toHaveCount(2);
  const password = card(page, "Password");
  await password.getByLabel("Current password").fill(USER_PASSWORD);
  await password.getByLabel(/^New password/).fill(NEW_PASSWORD);
  await password.getByLabel("Confirm new password").fill(NEW_PASSWORD);
  await password.getByRole("button", { name: "Change password" }).click();
  await expect(password.locator(".banner-ok")).toHaveText("Password changed. Your other sessions were signed out.");
  await expect(sessions).toHaveCount(1);
  await expect(sessions.first()).toContainText("This browser");
  expect((await other.client.get("/auth/me")).status).toBe(401);
  await other.context.close();
});

test("P4 Sign out other sessions asks first and leaves this session signed in", async ({ browser }) => {
  const other = await signedIn(browser, "pat", NEW_PASSWORD);
  const { page } = pat;
  await page.goto("/profile");
  const sessions = card(page, "Sessions");
  await expect(sessions.locator("tbody tr")).toHaveCount(2);
  await sessions.getByRole("button", { name: "Sign out other sessions" }).click();
  const dialog = confirmDialog(page);
  await expect(dialog.locator(".confirm-question")).toHaveText("Sign out your 1 other session?");
  await dialog.getByRole("button", { name: "Sign out other sessions" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(sessions.locator(".banner-ok")).toHaveText("Signed out everywhere else.");
  await expect(sessions.locator("tbody tr")).toHaveCount(1);
  await expect(sessions.getByRole("button", { name: "Sign out other sessions" })).toBeDisabled();
  expect((await other.client.get("/auth/me")).status).toBe(401);
  await page.reload();
  await expect(page.locator("h1")).toHaveText("Your profile");
  await other.context.close();
});

test("P3 turning on two-factor shows a QR code and the secret, then recovery codes once", async () => {
  const { page } = pat;
  await page.goto("/profile");
  const mfa = card(page, "Two-factor sign-in");
  await expect(mfa.locator(".pill")).toHaveText("Off");
  await mfa.getByRole("button", { name: "Set up two-factor sign-in" }).click();
  await mfa.getByLabel("Confirm your password").fill(NEW_PASSWORD);
  await mfa.getByRole("button", { name: "Continue" }).click();
  await expect(mfa.getByRole("img", { name: "QR code for your authenticator app" })).toBeVisible();
  await mfa.getByText("Can't scan? Enter the key by hand").click();
  secret = (await mfa.locator("p.mono").innerText()).replace(/\s/g, "");
  expect(secret).toMatch(/^[A-Z2-7]{16,}$/);
  await mfa.getByLabel("Code from the app").fill("000000");
  await mfa.getByRole("button", { name: "Turn on" }).click();
  await expect(mfa.locator(".banner-error")).toContainText("That code did not match.");
  enabledWindow = Math.floor(Date.now() / 30_000);
  await mfa.getByLabel("Code from the app").fill(totp(secret));
  await mfa.getByRole("button", { name: "Turn on" }).click();
  await expect(mfa.locator(".banner-ok")).toHaveText("Two-factor sign-in is on. Your other sessions were signed out.");
  await expect(mfa).toContainText("Save these recovery codes now.");
  recoveryCodes = (await mfa.locator(".codes span").allInnerTexts()).map((code) => code.trim());
  expect(recoveryCodes.length).toBeGreaterThanOrEqual(8);
  await mfa.getByRole("button", { name: "I saved them" }).click();
  await expect(mfa.locator(".codes")).toHaveCount(0);
  await page.reload();
  await expect(card(page, "Two-factor sign-in").locator(".pill")).toHaveText("On");
  await expect(card(page, "Two-factor sign-in")).toContainText(`${recoveryCodes.length} unused recovery codes remain.`);
  expect(await page.content()).not.toContain(recoveryCodes[0]!);
});

/** Sign in as pat through the landing page, with this code at the second step. */
async function signInWithCode(browser: Browser, code: string): Promise<{ page: Page; watched: Watch; close: () => Promise<void> }> {
  const context = await browser.newContext({ baseURL: BASE_URL, viewport: { width: 1280, height: 800 }, storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  const watched = watch(page);
  await page.goto("/");
  await page.getByLabel("Username").fill("pat");
  await page.getByLabel("Password", { exact: true }).fill(NEW_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  // The second step puts the cursor in the code box.
  await expect(page.getByLabel("Authentication code")).toBeFocused();
  await page.getByLabel("Authentication code").fill(code);
  await page.getByRole("button", { name: "Verify" }).click();
  return { page, watched, close: () => context.close() };
}

test("S4 with two-factor on, sign-in asks for a code; a recovery code works once", async ({ browser }) => {
  // A code is accepted once: wait for a new 30-second window after the one used to turn it on.
  while (Math.floor(Date.now() / 30_000) <= enabledWindow) await new Promise((done) => setTimeout(done, 1_000));
  const withApp = await signInWithCode(browser, totp(secret));
  await withApp.page.waitForURL("**/dashboard");
  await expect(withApp.page.locator(".page-head")).toContainText("Hello, Pat.");
  expect(withApp.watched.problems).toEqual([]);
  await withApp.close();

  const recovery = recoveryCodes[0]!;
  const first = await signInWithCode(browser, recovery);
  await first.page.waitForURL("**/dashboard");
  expect(first.watched.problems).toEqual([]);
  await first.close();

  const again = await signInWithCode(browser, recovery);
  await expect(again.page.locator(".banner-error")).toHaveText("That code did not work. Try the current code from your authenticator app.");
  // A wrong code clears the box and puts the cursor back in it.
  await expect(again.page.getByLabel("Authentication code")).toHaveValue("");
  await expect(again.page.getByLabel("Authentication code")).toBeFocused();
  await expect(again.page).toHaveURL(`${BASE_URL}/`);
  await again.close();

  await pat.page.goto("/profile");
  await expect(card(pat.page, "Two-factor sign-in")).toContainText(`${recoveryCodes.length - 1} unused recovery codes remain.`);
});

test("P5 the built-in admin's two-factor sign-in is on and cannot be turned off", async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  const page = await context.newPage();
  const watched = watch(page);
  await page.goto("/profile");
  const mfa = card(page, "Two-factor sign-in");
  await expect(mfa.locator(".pill")).toHaveText("On");
  await expect(mfa).toContainText("The built-in admin must use two-factor sign-in, so it cannot be turned off.");
  await expect(mfa).toContainText("Reset 2FA");
  await expect(mfa.getByRole("button", { name: "Turn off" })).toHaveCount(0);
  expect(watched.problems).toEqual([]);
  await context.close();
});
