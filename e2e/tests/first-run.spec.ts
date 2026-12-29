// First run on an empty lab. Saves the admin session for every later file.
import { mkdirSync } from "node:fs";
import type { Page } from "@playwright/test";
import { ADMIN, ADMIN_FIRST_PASSWORD, ADMIN_PASSWORD, expect, test, totp, watch } from "./lab.js";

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

test("S8 the landing page says what NerdPoll does, under the sign-in form, and fits a phone", async ({ browser }) => {
  const anonymous = await browser.newPage();
  const watched = watch(anonymous);
  await anonymous.goto("/");
  await expect(anonymous.locator(".hero-kicker")).toHaveText("Part of Nerd Fabric");
  await expect(anonymous.getByRole("link", { name: "Nerd Fabric", exact: true })).toHaveAttribute("href", "https://getnerdfabric.com");
  const tour = anonymous.locator(".tour");
  await expect(tour.locator(".flow-side", { hasText: "It reads" }).locator("li strong")).toHaveText([
    "SNMP v2c and v3",
    "SSH",
    "gNMI",
    "AWS, Azure, and Google Cloud",
    "Agents on your switches",
    "TLS, SSH, IKE, and DTLS",
  ]);
  await expect(tour.locator(".flow-side", { hasText: "It feeds" }).locator("li strong")).toHaveText([
    "NerdGram1337",
    "NetBox",
    "Prometheus and Ansible",
    "Slack, Teams, and your own apps",
    "AI assistants and scripts",
    "CycloneDX CBOM",
  ]);
  await expect(tour.getByRole("row", { name: /^RSA-2048/ }).getByRole("cell")).toHaveText(["Allowed", "Deprecated", "Not allowed"]);
  await expect(tour.getByRole("row", { name: /^X25519MLKEM768/ }).getByRole("cell")).toHaveText(["Allowed", "Allowed", "Allowed"]);
  await expect(tour.locator("tbody tr")).toHaveCount(5);
  await expect(tour.getByRole("img", { name: /^A polling agent in a container on a switch\./ })).toBeVisible();
  for (const name of ["Discover", "See", "Run it safely"]) await expect(tour.getByRole("heading", { name, exact: true })).toBeVisible();
  const { version } = (await (await anonymous.request.get("/api/health")).json()) as { version: string };
  expect(version).toMatch(/\d/);
  await expect(anonymous.locator("body")).not.toContainText(version);

  await anonymous.setViewportSize({ width: 390, height: 844 });
  expect(await anonymous.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const table = await tour.locator(".tour-nist").evaluate((box) => box.scrollWidth - box.clientWidth);
  expect(table, "the algorithms' table is wider than its box").toBeLessThanOrEqual(0);
  const form = (await anonymous.locator(".login-card").boundingBox())!;
  expect(form.y + form.height).toBeLessThanOrEqual((await tour.boundingBox())!.y);
  expect(watched.problems).toEqual([]);
  await anonymous.close();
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
  await page.waitForURL("**/setup-two-factor");
});

test("S7 the built-in admin must set up two-factor sign-in next, before any other page", async () => {
  await page.goto("/devices");
  await page.waitForURL("**/setup-two-factor");
  await expect(page.locator("h1")).toHaveText("Set up two-factor sign-in");
  await page.getByLabel("Confirm your password").fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByAltText("QR code for your authenticator app")).toBeVisible();
  const code = page.getByLabel("Code from the app");
  await expect(code).toBeFocused();
  await page.getByText("Can't scan? Enter the key by hand").click();
  const secret = (await page.locator("details .mono").innerText()).replace(/\s/g, "");
  expect(secret).toMatch(/^[A-Z2-7]{32}$/);
  // A code from an hour ago is refused.
  await code.fill(totp(secret, Date.now() - 3_600_000));
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.locator(".banner-error")).toContainText("That code did not match");
  await expect(code).toHaveValue("");
  await expect(code).toBeFocused();
  await code.fill(totp(secret));
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(page.locator(".banner-ok")).toHaveText("Two-factor sign-in is on.");
  const codes = page.locator(".codes span");
  await expect(codes).toHaveCount(10);
  for (const item of await codes.allInnerTexts()) expect(item).toMatch(/^[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{4}$/);
  await page.getByRole("button", { name: "I saved them, continue" }).click();
  await page.waitForURL("**/dashboard");
});

test("S3 the dashboard greets the built-in admin by user name", async () => {
  await expect(page.locator("h1")).toHaveText("Dashboard");
  await expect(page.locator(".page-head")).toContainText("Hello, admin.");
});

test("D1 an empty dashboard says what to do first, and that no output is set up yet", async () => {
  const main = page.locator("main");
  await expect(main).toContainText("run a scan");
  await expect(main.getByRole("link", { name: "Networks" }).first()).toBeVisible();
  await expect(main).toContainText("Nothing discovered yet.");
  const outputs = main.locator("section", { has: page.locator("h2", { hasText: "Outputs" }) });
  await expect(outputs.locator("p")).toHaveText(
    "No output yet. Add a NerdGram connection to draw each network as a diagram, an HTTP feed to send each network's topology to another app, or a NetBox to keep its inventory, under Settings & outputs.",
  );
  await outputs.getByRole("link", { name: "Settings & outputs" }).click();
  await expect(page.locator("h1")).toHaveText("Settings & outputs");
  await expect(page.locator("#sidebar").getByRole("link", { name: "Settings", exact: true })).toHaveAttribute("aria-current", "page");
  await page.goto("/dashboard");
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
