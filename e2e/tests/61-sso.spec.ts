// Single sign-on with OpenID Connect (#135), against the lab's provider at /oidc on the fake NerdGram's port: its keys
// are made when the lab starts, and it signs in whoever POST /lab/oidc names. Single sign-on is turned off again at
// the end, so the sign-in page of every later file is as before.
import type { Browser } from "@playwright/test";
import { ADMIN, ADMIN_PASSWORD, NERDGRAM_URL, USER_PASSWORD, api, ensureUser, expect, test, watch } from "./lab.js";
import { BASE_URL } from "./ports.js";

test.describe.configure({ mode: "serial" });

const ISSUER = `${NERDGRAM_URL}/oidc`;
const SECRET = "placeholder-oidc-client-secret";

/** A browser with no session, as someone arriving at the sign-in page. */
async function stranger(browser: Browser) {
  const context = await browser.newContext({ baseURL: BASE_URL, viewport: { width: 1280, height: 800 }, storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  return { context, page, watched: watch(page) };
}

async function nextUser(request: import("@playwright/test").APIRequestContext, user: Record<string, unknown>, mode = "ok") {
  const res = await request.post(`${NERDGRAM_URL}/lab/oidc`, { data: { user, mode } });
  expect(res.status()).toBe(200);
}

test.afterAll(async ({ browser }) => {
  const admin = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(admin.request);
  const current = (await client.get("/settings/oidc")).body.settings;
  if (current?.issuer) {
    const { hasClientSecret: _set, updatedAt: _at, ...rest } = current;
    await client.put("/settings/oidc", { ...rest, enabled: false, localSignIn: "everyone" });
  }
  await admin.close();
});

test("U4 Single sign-on on Users is set up with the provider's issuer, client, and groups; Test finds the provider; the secret is never shown", async ({ page }) => {
  await page.goto("/users");
  const card = page.locator("section", { has: page.getByRole("heading", { name: "Single sign-on" }) });
  await expect(card).toContainText("Single sign-on is not set up. Everyone signs in with a NerdPoll user name and password.");
  await card.getByRole("button", { name: "Set up single sign-on" }).click();
  const modal = page.locator(".modal");
  await expect(modal.getByLabel("Offer single sign-on on the sign-in page")).toBeChecked();
  await modal.getByLabel("Button name").fill("Lab SSO");
  await modal.getByLabel("Client ID").fill("nerdpoll");
  await modal.getByLabel("Issuer").fill(ISSUER);
  await modal.getByLabel("Client secret").fill(SECRET);
  await expect(modal.locator(".sso-redirect code")).toHaveText(`${BASE_URL}/api/auth/oidc/callback`);
  await modal.getByLabel("Administrator groups").fill("nerdpoll-admins");
  await modal.getByLabel("Operator groups").fill("nerdpoll-operators");
  await modal.getByLabel("Viewer groups").fill("nerdpoll-viewers");
  // Plain HTTP is refused until allowed: the lab's provider has no TLS.
  await modal.getByRole("button", { name: "Save single sign-on" }).click();
  await expect(modal.locator(".banner-error")).toHaveText("issuer: Use an https:// address, or turn on Allow plain HTTP for single sign-on.");
  await modal.getByText("Claims, scopes, and address").click();
  await modal.getByLabel("Allow plain HTTP for single sign-on").check();
  await expect(modal.locator(".banner-warn")).toContainText("the client secret and the sign-in code cross the network unencrypted");
  await modal.getByRole("button", { name: "Save single sign-on" }).click();
  await expect(modal).toHaveCount(0);
  await expect(card.locator(".banner-ok")).toHaveText("Saved. The sign-in page now offers Sign in with Lab SSO.");
  const summary = card.locator(".sso-summary");
  await expect(summary).toContainText("On");
  await expect(summary).toContainText(ISSUER);
  await expect(summary).toContainText("1 administrator group, 1 operator group, and 1 viewer group; no one else");
  await expect(summary).toContainText(`${BASE_URL}/api/auth/oidc/callback`);

  await card.getByRole("button", { name: "Test" }).click();
  await expect(card.locator(".banner-ok")).toHaveText(`Found ${ISSUER}: 3 signing keys, a userinfo endpoint.`);
  await expect(card.locator(".sso-found")).toContainText(`${ISSUER}/authorize`);
  await expect(card.locator(".sso-found")).toContainText("RS256, PS256, ES256, EdDSA · 3 keys · PKCE S256");

  // The secret is stored, encrypted, and never comes back to the page.
  await card.getByRole("button", { name: "Edit" }).click();
  await expect(modal.getByLabel("Client secret")).toHaveValue("");
  await expect(modal).toContainText("A secret is stored. Leave empty to keep it.");
  await modal.getByRole("button", { name: "Cancel" }).click();
  const settings = (await api(page.request).get("/settings/oidc")).body;
  expect(settings.settings.hasClientSecret).toBe(true);
  expect(JSON.stringify(settings)).not.toContain(SECRET);
});

test("U5 Sign in with the provider signs a new user in as the role their groups give; Users marks them, and Profile has no password form", async ({ browser, page }) => {
  await nextUser(page.request, { sub: "lab-sso-olive", preferred_username: "olive", email: "olive@example.com", given_name: "Olive", family_name: "Ng", groups: ["nerdpoll-viewers"] });
  const visitor = await stranger(browser);
  await visitor.page.goto("/");
  const button = visitor.page.getByRole("link", { name: "Sign in with Lab SSO" });
  await expect(button).toBeVisible();
  await expect(visitor.page.getByRole("separator")).toHaveText("or with a NerdPoll password");
  await expect(visitor.page.getByRole("button", { name: "Sign in with password" })).toBeVisible();
  await button.click();
  // Back from the provider, signed in: the dashboard, as Olive, a viewer.
  await expect(visitor.page).toHaveURL(`${BASE_URL}/dashboard`);
  await expect(visitor.page.locator(".sidebar")).toContainText("Olive Ng");
  const me = (await api(visitor.context.request).get("/auth/me")).body.user;
  expect(me).toMatchObject({ username: "olive", role: "user", sso: true, email: "olive@example.com" });

  await visitor.page.goto("/profile");
  const sso = visitor.page.locator("section", { has: visitor.page.getByRole("heading", { name: "Password and two-factor sign-in" }) });
  await expect(sso).toContainText("You sign in through your organization's identity provider.");
  await expect(visitor.page.getByLabel("Current password")).toHaveCount(0);
  expect(visitor.watched.problems).toEqual([]);
  await visitor.context.close();

  await page.goto("/users");
  const row = page.locator("tbody tr", { has: page.locator(".mono", { hasText: /^olive$/ }) });
  await expect(row).toContainText("Viewer");
  await expect(row.locator(".pill", { hasText: "Single sign-on" })).toBeVisible();
  await expect(row.getByRole("button", { name: "Reset password" })).toHaveCount(0);

  // Put in the operator group at the provider: the next sign-in makes Olive an operator.
  await nextUser(page.request, { sub: "lab-sso-olive", preferred_username: "olive", email: "olive@example.com", groups: ["nerdpoll-viewers", "nerdpoll-operators"] });
  const between = await stranger(browser);
  await between.page.goto("/");
  await between.page.getByRole("link", { name: "Sign in with Lab SSO" }).click();
  await expect(between.page).toHaveURL(`${BASE_URL}/dashboard`);
  expect((await api(between.context.request).get("/auth/me")).body.user).toMatchObject({ id: me.id, role: "operator" });
  await between.context.close();
  await page.reload();
  await expect(row).toContainText("Operator");

  // Put in the admin group: the next sign-in makes Olive an administrator.
  await nextUser(page.request, { sub: "lab-sso-olive", preferred_username: "olive", email: "olive@example.com", groups: ["nerdpoll-admins"] });
  const again = await stranger(browser);
  await again.page.goto("/");
  await again.page.getByRole("link", { name: "Sign in with Lab SSO" }).click();
  await expect(again.page).toHaveURL(`${BASE_URL}/dashboard`);
  expect((await api(again.context.request).get("/auth/me")).body.user).toMatchObject({ id: me.id, role: "admin" });
  await again.context.close();
  await page.reload();
  await expect(row).toContainText("Administrator");
});

test("U6 A refused single sign-on says why on the sign-in page, and the audit log has the reason", async ({ browser, page }) => {
  await nextUser(page.request, { sub: "lab-sso-nobody", preferred_username: "nobody", groups: ["staff"] });
  const visitor = await stranger(browser);
  await visitor.page.goto("/");
  await visitor.page.getByRole("link", { name: "Sign in with Lab SSO" }).click();
  await expect(visitor.page.locator(".banner-error")).toHaveText("You are signed in at the identity provider, but in no group that may use NerdPoll. Ask your administrator for access.");
  // The reason is read once: the address no longer holds it.
  await expect(visitor.page).toHaveURL(`${BASE_URL}/`);

  await nextUser(page.request, { sub: "lab-sso-olive", preferred_username: "olive", groups: ["nerdpoll-viewers"] }, "bad_signature");
  await visitor.page.getByRole("link", { name: "Sign in with Lab SSO" }).click();
  await expect(visitor.page.locator(".banner-error")).toHaveText(
    "Single sign-on did not work: NerdPoll could not confirm who you are. Your administrator can see why in the audit log.",
  );
  expect((await api(visitor.context.request).get("/auth/me")).status).toBe(401);
  await visitor.context.close();
  await nextUser(page.request, { sub: "lab-sso-olive", preferred_username: "olive", groups: ["nerdpoll-viewers"] });

  await page.goto("/audit");
  await page.getByLabel("Search the audit log").fill("auth.oidc_failed");
  await expect(page.locator("tbody")).toContainText("The ID token's signature does not match the provider's keys.");
  await expect(page.locator("tbody")).toContainText("in no group with access to NerdPoll (1 group in groups)");
});

test("U7 Password sign-in can be kept for the built-in admin alone", async ({ browser, page }) => {
  const client = api(page.request);
  await ensureUser(client, "lena", "user");
  await page.goto("/users");
  const card = page.locator("section", { has: page.getByRole("heading", { name: "Single sign-on" }) });
  await card.getByRole("button", { name: "Edit" }).click();
  const modal = page.locator(".modal");
  await modal.getByLabel("Only the built-in admin signs in with a password; everyone else through the provider").check();
  await modal.getByRole("button", { name: "Save single sign-on" }).click();
  await expect(card.locator(".sso-summary")).toContainText("Only the built-in admin");

  const visitor = await stranger(browser);
  await visitor.page.goto("/");
  await expect(visitor.page.getByRole("separator")).toHaveText("or, for the built-in admin");
  await expect(visitor.page.locator(".login-card")).toContainText("Sign in with Lab SSO. Password sign-in is only for the built-in admin.");
  await visitor.page.getByLabel("Username").fill("lena");
  await visitor.page.getByLabel("Password").fill(USER_PASSWORD);
  await visitor.page.getByRole("button", { name: "Sign in with password" }).click();
  await expect(visitor.page.locator(".banner-error")).toHaveText("Sign in with Lab SSO: password sign-in is only for the built-in admin.");
  // The built-in admin still gets its password and code steps.
  await visitor.page.getByLabel("Username").fill(ADMIN);
  await visitor.page.getByLabel("Password").fill(ADMIN_PASSWORD);
  await visitor.page.getByRole("button", { name: "Sign in with password" }).click();
  await expect(visitor.page.getByRole("heading", { name: "Two-factor check" })).toBeVisible();
  expect(visitor.watched.problems).toEqual([]);
  await visitor.context.close();

  // Off again: everyone signs in with a password, and the button is gone.
  await card.getByRole("button", { name: "Edit" }).click();
  await modal.getByLabel("Offer single sign-on on the sign-in page").uncheck();
  await modal.getByRole("button", { name: "Save single sign-on" }).click();
  await expect(card.locator(".banner-ok")).toHaveText("Saved. Single sign-on is off.");
  const after = await stranger(browser);
  await after.page.goto("/");
  await expect(after.page.getByRole("link", { name: /Sign in with/ })).toHaveCount(0);
  await expect(after.page.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  await after.context.close();
});
