// First run on an empty lab. Saves the admin session for every later file.
import { mkdirSync } from "node:fs";
import type { Page } from "@playwright/test";
import { ADMIN, ADMIN_FIRST_PASSWORD, ADMIN_PASSWORD, expect, test, watch } from "./lab.js";

test.describe.configure({ mode: "serial" });

let page: Page;
let problems: string[];
test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  problems = watch(page).problems;
});
test.afterEach(() => expect(problems, "problems seen in the browser").toEqual([]));

test("S1 a wrong password and an unknown user get the same message", async () => {
  await page.goto("/");
  await page.getByLabel("Username").fill(ADMIN);
  await page.getByLabel("Password").fill("Placeholder-Wrong-1");
  await page.getByRole("button", { name: "Sign in" }).click();
  const banner = page.locator(".banner-error");
  await expect(banner).toHaveText("Sign-in failed. Check the username and password, or ask an administrator.");
  await page.getByLabel("Username").fill("nobody");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(banner).toHaveText("Sign-in failed. Check the username and password, or ask an administrator.");
});

test("S2 the first sign-in forces a password change before any other page", async () => {
  await page.getByLabel("Username").fill(ADMIN);
  await page.getByLabel("Password").fill(ADMIN_FIRST_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/change-password");
  await page.goto("/devices");
  await page.waitForURL("**/change-password");
  const passwords = page.locator("input[type=password]");
  await passwords.nth(0).fill(ADMIN_FIRST_PASSWORD);
  await passwords.nth(1).fill(ADMIN_PASSWORD);
  await passwords.nth(2).fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Save and continue" }).click();
  await page.waitForURL("**/dashboard");
});

test("S3 the dashboard greets the built-in admin by user name", async () => {
  await expect(page.locator("h1")).toHaveText("Hello, admin");
});

test("D1 an empty dashboard says what to do first", async () => {
  const main = page.locator("main");
  await expect(main).toContainText("run a scan");
  await expect(main.getByRole("link", { name: "Networks" }).first()).toBeVisible();
  await expect(main).toContainText("Nothing discovered yet.");
});

test("S6 the theme changes, on the landing page and in the app, and is kept", async ({ browser }) => {
  const theme = () => page.getAttribute("html", "data-theme");
  await page.locator(".sidebar .segmented").getByText("Dark").click();
  expect(await theme()).toBe("dark");
  await page.reload();
  expect(await theme()).toBe("dark");
  await page.locator(".sidebar .segmented").getByText("Light").click();
  expect(await theme()).toBe("light");

  const anonymous = await browser.newPage();
  await anonymous.goto("/");
  await anonymous.locator(".segmented").getByText("Dark").click();
  expect(await anonymous.getAttribute("html", "data-theme")).toBe("dark");
  await anonymous.reload();
  expect(await anonymous.getAttribute("html", "data-theme")).toBe("dark");
  await anonymous.close();

  // Later files start signed in, in the light theme.
  mkdirSync(".auth", { recursive: true });
  await page.context().storageState({ path: ".auth/admin.json" });
});
