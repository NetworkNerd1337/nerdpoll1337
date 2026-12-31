import { ADMIN, USER_PASSWORD, api, answerYes, enableMfa, ensureUser, expect, signIn, signedIn, test } from "./lab.js";

test.describe.configure({ mode: "serial" });

const row = (page: import("@playwright/test").Page, username: string) => page.locator("tbody tr", { has: page.locator(".mono", { hasText: new RegExp(`^${username}$`) }) });

test("U1 Add user creates a viewer, an operator, or an administrator; a generated password is shown once", { tag: "@quick" }, async ({ page }) => {
  await page.goto("/users");
  await page.getByRole("button", { name: "Add user" }).click();
  const modal = page.locator(".modal");
  await expect(modal.getByLabel("First name")).toBeFocused();
  await modal.getByLabel("First name").fill("Uma");
  await modal.getByLabel("Username").fill("uma");
  await modal.getByLabel("Email address").fill("uma@example.com");
  await modal.getByRole("button", { name: "Create user" }).click();
  await expect(modal).toHaveCount(0);
  await expect(page.locator(".banner-ok")).toHaveText("Saved uma.");
  const warning = page.locator(".banner-warn");
  await expect(warning).toContainText("One-time password for uma:");
  expect((await warning.locator("code").innerText()).length).toBeGreaterThanOrEqual(12);
  await expect(warning.getByRole("button", { name: "Copy" })).toBeVisible();
  await warning.getByRole("button", { name: "Done" }).click();
  await expect(warning).toHaveCount(0);
  await expect(row(page, "uma")).toContainText("Viewer");
  await expect(row(page, "uma")).toContainText("Must change password");

  await page.getByRole("button", { name: "Add user" }).click();
  await modal.getByLabel("First name").fill("Ada");
  await modal.getByLabel("Username").fill("ada");
  await modal.getByLabel("Role").selectOption("admin");
  await modal.getByLabel("Initial password").fill(USER_PASSWORD);
  await modal.getByRole("button", { name: "Create user" }).click();
  await expect(page.locator(".banner-ok")).toHaveText("Saved ada.");
  await expect(page.locator(".banner-warn")).toHaveCount(0);
  await expect(row(page, "ada")).toContainText("Administrator");

  await page.getByRole("button", { name: "Add user" }).click();
  await modal.getByLabel("First name").fill("Otto");
  await modal.getByLabel("Username").fill("otto");
  await modal.getByLabel("Role").selectOption({ label: "Operator — sees data, manages MIB files" });
  await modal.getByLabel("Initial password").fill(USER_PASSWORD);
  await modal.getByRole("button", { name: "Create user" }).click();
  await expect(page.locator(".banner-ok")).toHaveText("Saved otto.");
  await expect(row(page, "otto").locator(".pill").first()).toHaveText("Operator");

  const accounts = (await api(page.request).get("/users")).body.items as unknown[];
  await expect(page.locator("tbody tr")).toHaveCount(accounts.length);
});

test("U2 editing your own name in Users updates the sidebar at once", { tag: "@quick" }, async ({ page }) => {
  const client = api(page.request);
  const me = (await client.get("/auth/me")).body.user as { id: number; firstName: string; lastName: string };
  await page.goto("/users");
  const sidebar = page.locator(".sidebar-foot");
  await expect(sidebar).not.toContainText("Avery");
  await row(page, ADMIN).getByRole("button", { name: "Edit" }).click();
  const modal = page.locator(".modal");
  await expect(modal.getByLabel("Username")).toBeDisabled();
  await expect(modal.getByLabel("Role")).toBeDisabled();
  await expect(modal).toContainText("The built-in administrator always stays an administrator.");
  await modal.getByLabel("First name").fill("Avery");
  await modal.getByLabel("Last name").fill("Admin");
  await modal.getByRole("button", { name: "Save user" }).click();
  await expect(modal).toHaveCount(0);
  await expect(sidebar).toContainText("Avery Admin");
  expect((await client.put(`/users/${me.id}`, { firstName: me.firstName, lastName: me.lastName })).status).toBe(200);
});

test("U3 Reset password, Unlock, Reset 2FA, and Delete work; the built-in admin and yourself are protected", { tag: "@quick" }, async ({ page, browser }) => {
  const client = api(page.request);
  const asked: string[] = [];
  // lou is locked out by five wrong passwords; mia has two-factor sign-in on.
  const louId = await ensureUser(client, "lou");
  await ensureUser(client, "mia");
  const anonymous = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  for (let i = 0; i < 5; i += 1) expect((await signIn(api(anonymous.request), "lou", "Placeholder-Wrong-1")).status).toBe(401);
  await anonymous.close();
  const mia = await signedIn(browser, "mia");
  await enableMfa(mia.client);
  await mia.context.close();

  await page.goto("/users");
  await row(page, "uma").getByRole("button", { name: "Reset password" }).click();
  asked.push(await answerYes(page));
  await expect(page.locator(".banner-ok")).toHaveText("Reset the password for uma. They are signed out and must choose a new password.");
  await expect(page.locator(".banner-warn")).toContainText("One-time password for uma:");

  const lou = row(page, "lou");
  await expect(lou).toContainText("Locked");
  expect((await signIn(api(page.request), "lou", USER_PASSWORD)).status, "a locked account refuses the right password").toBe(401);
  await page.goto("/users");
  await lou.getByRole("button", { name: "Unlock" }).click();
  await expect(page.locator(".banner-ok")).toHaveText("Unlocked lou.");
  await expect(lou).not.toContainText("Locked");
  await expect(lou.getByRole("button", { name: "Unlock" })).toHaveCount(0);

  await expect(row(page, "mia")).toContainText("2FA on");
  await row(page, "mia").getByRole("button", { name: "Reset 2FA" }).click();
  asked.push(await answerYes(page));
  await expect(page.locator(".banner-ok")).toHaveText("Two-factor sign-in is off for mia.");
  await expect(row(page, "mia")).toContainText("2FA off");

  await lou.getByRole("button", { name: "Delete" }).click();
  asked.push(await answerYes(page));
  await expect(page.locator(".banner-ok")).toHaveText("Deleted lou.");
  await expect(lou).toHaveCount(0);

  expect(asked).toEqual([
    "Reset the password for uma? They are signed out everywhere.",
    "Turn off two-factor sign-in for mia? They can set it up again from their profile.",
    "Delete lou? This cannot be undone.",
  ]);
  expect((await client.get(`/users/${louId}`)).status).toBe(404);

  // The built-in admin (also yourself here) has no Delete or Reset password, and the server refuses both.
  const admin = row(page, ADMIN);
  await expect(admin.getByRole("button", { name: "Delete" })).toHaveCount(0);
  await expect(admin.getByRole("button", { name: "Reset password" })).toHaveCount(0);
  const adminId = (await client.get("/auth/me")).body.user.id as number;
  expect((await client.del(`/users/${adminId}`)).body.error).toBe("You cannot delete your own account.");
  expect((await client.put(`/users/${adminId}`, { role: "user" })).status).toBe(403);
  // Another administrator cannot delete or demote the built-in admin either, nor delete themselves.
  const ada = await signedIn(browser, "ada");
  // Created with an initial password, ada changes it first, as at a first sign-in.
  const changed = await ada.client.post("/profile/password", { currentPassword: USER_PASSWORD, newPassword: "Placeholder-Second-Pass-2" });
  expect(changed.status, JSON.stringify(changed.body)).toBe(200);
  const adaId = (await ada.client.get("/auth/me")).body.user.id as number;
  expect((await ada.client.del(`/users/${adminId}`)).body.error).toBe("The built-in admin cannot be deleted.");
  expect((await ada.client.put(`/users/${adminId}`, { role: "user" })).body.error).toBe("The built-in admin must stay an administrator.");
  expect((await ada.client.del(`/users/${adaId}`)).body.error).toBe("You cannot delete your own account.");
  await ada.page.goto("/users");
  await expect(row(ada.page, "ada")).toBeVisible();
  await expect(row(ada.page, "ada").getByRole("button", { name: "Delete" })).toHaveCount(0);
  await expect(row(ada.page, ADMIN).getByRole("button", { name: "Delete" })).toHaveCount(0);
  await expect(row(ada.page, ADMIN).getByRole("button", { name: "Reset password" })).toBeVisible();
  expect(ada.watched.problems).toEqual([]);
  await ada.context.close();
});

test("L1 Audit log lists sign-ins and changes, newest first, and searches", { tag: "@quick" }, async ({ page }) => {
  await page.goto("/audit?size=50");
  const rows = page.locator("tbody tr");
  await expect(rows.first()).toBeVisible();
  const actions = (await rows.locator("td:nth-child(3)").allInnerTexts()).map((text) => text.trim());
  for (const action of ["auth.login", "auth.login_failed", "user.create", "user.unlock", "user.mfa_reset", "user.delete"]) expect(actions, action).toContain(action);
  const { items } = (await api(page.request).get("/audit?page=1&pageSize=50")).body as { items: { at: string }[] };
  const times = items.map((item) => Date.parse(item.at));
  expect(times).toEqual([...times].sort((a, b) => b - a));
  await expect(rows.first().locator("td").first()).not.toHaveText("");

  await page.getByLabel("Search the audit log").fill("lou");
  await expect.poll(async () => (await rows.locator("td:nth-child(4)").allInnerTexts()).every((target) => target.includes("lou"))).toBe(true);
  await expect(rows.filter({ hasText: "user.delete" })).toHaveCount(1);
  await page.getByLabel("Search the audit log").fill("no-such-entry-anywhere");
  await expect(page.locator(".empty")).toHaveText("No entries.");
});
