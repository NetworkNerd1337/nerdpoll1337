import { api, ensureUser, expect, signedIn, test } from "./lab.js";

test("S5 Sign out returns to the landing page, and Back does not show a signed-in page", { tag: "@quick" }, async ({ page, browser }) => {
  await ensureUser(api(page.request), "vera");
  const vera = await signedIn(browser, "vera");
  // Two signed-in pages in the history, so Back has one to return to.
  await vera.page.goto("/dashboard");
  await vera.page.getByRole("link", { name: "Devices", exact: true }).click();
  await expect(vera.page.locator("main h1")).toHaveText("Devices");
  await vera.page.getByRole("button", { name: "Sign out" }).click();
  await expect(vera.page.getByRole("button", { name: "Sign in" })).toBeVisible();
  expect(new URL(vera.page.url()).pathname).toBe("/");
  await vera.page.goBack();
  await expect(vera.page.getByRole("button", { name: "Sign in" })).toBeVisible();
  expect(new URL(vera.page.url()).pathname).toBe("/");
  await expect(vera.page.locator("#sidebar")).toHaveCount(0);
  expect((await vera.client.get("/auth/me")).status).toBe(401);
  expect((await vera.client.get("/devices")).status).toBe(401);
  expect(vera.watched.problems).toEqual([]);
  await vera.context.close();
});
