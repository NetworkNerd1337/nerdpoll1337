// What someone meets who uses NerdPoll all day: signing in again, a link to
// something deleted, many tabs, a half-filled form, and a small window.
import type { Page } from "@playwright/test";
import { api, ensureHqDevices, ensureNetwork, ensureUser, ensureV2c, expect, test, USER_PASSWORD, watch } from "./lab.js";

test.describe.configure({ mode: "serial" });

let networkId = 0;
let deviceId = 0;
let scanId = 0;

test.beforeAll(async ({ browser }) => {
  const admin = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(admin.request);
  networkId = await ensureHqDevices(client);
  await ensureUser(client, "vera");
  deviceId = (await client.get("/devices?search=core1")).body.items[0].id;
  scanId = (await client.get(`/scans?networkId=${networkId}`)).body.items[0].id;
  await admin.close();
});

/** Sign vera in on the landing page, waiting out the sign-in rate limit. */
async function signInHere(page: Page): Promise<void> {
  await page.getByLabel("Username").fill("vera");
  await page.getByLabel("Password").fill(USER_PASSWORD);
  await expect(async () => {
    if (await page.locator("#sidebar").count()) return;
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.locator("#sidebar")).toBeVisible({ timeout: 4_000 });
  }).toPass({ timeout: 80_000, intervals: [5_000] });
}

test("E27 signing in goes on to the page that was asked for, and a session that ended says so", { tag: "@quick" }, async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  const watched = watch(page);
  const ended = page.getByText("Your session ended. Sign in to go on where you were.");

  await page.goto("/devices?search=core1");
  await expect(page.getByLabel("Username")).toBeVisible();
  await expect(ended).toHaveCount(0);
  await signInHere(page);
  await expect(page).toHaveURL(/\/devices\?search=core1$/);
  await expect(page.locator("main h1")).toHaveText("Devices");

  // The session ends while the page is open, as after 12 hours.
  expect((await api(context.request).post("/auth/logout", {})).status).toBeLessThan(300);
  await page.locator("#sidebar").getByRole("link", { name: "Scans", exact: true }).click();
  await expect(ended).toBeVisible();
  await signInHere(page);
  await expect(page).toHaveURL(/\/scans$/);

  // Someone who signs out starts at the dashboard the next time.
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByLabel("Username")).toBeVisible();
  await expect(ended).toHaveCount(0);
  await signInHere(page);
  await expect(page).toHaveURL(/\/dashboard$/);
  expect(watched.problems).toEqual([]);
  await context.close();
});

test("E28 the browser's tab names the page, or the device, that is open", async ({ page }) => {
  for (const [path, title] of [
    ["/dashboard", "Dashboard"],
    ["/devices", "Devices"],
    [`/devices/${deviceId}`, "core1.example.com"],
    ["/networks", "Networks"],
    ["/settings", "Settings & outputs"],
  ] as const) {
    await page.goto(path);
    await expect(page).toHaveTitle(`${title} · NerdPoll1337`);
  }
  await page.locator("#sidebar").getByRole("link", { name: "Map", exact: true }).click();
  await expect(page).toHaveTitle("Map · NerdPoll1337");
});

test("E29 the address of a deleted device or scan says so, with a way back to the list", async ({ page }) => {
  for (const [path, title, back, list] of [
    ["/devices/99999999", "Device", "See all devices", "/devices"],
    ["/scans/99999999", "Scan", "See all scans", "/scans"],
  ] as const) {
    await page.goto(path);
    await expect(page.locator("main h1")).toHaveText(title);
    await expect(page.locator("main .banner-error")).toBeVisible();
    await page.locator("main").getByRole("link", { name: back }).click();
    await expect(page).toHaveURL(new RegExp(`${list}$`));
  }
});

test("E30 a form with something entered stays open at a click beside it, and says what is wrong in words", { tag: "@quick" }, async ({ page }) => {
  await page.goto("/networks");
  await page.getByRole("button", { name: "Add network", exact: true }).click();
  const modal = page.locator(".modal");
  await modal.getByLabel("Name", { exact: true }).fill("Half filled");
  await page.locator(".modal-backdrop").click({ position: { x: 5, y: 5 } });
  await expect(modal.getByLabel("Name", { exact: true })).toHaveValue("Half filled");

  // The API's own name of the field, targets, is not in what the form says.
  await modal.getByLabel("Targets").fill("192.0.2.300");
  await modal.getByLabel(/^Lab v2c/).check();
  await modal.getByRole("button", { name: "Save network" }).click();
  await expect(modal.locator(".banner-error")).toHaveText("192.0.2.300 is not a valid address, range, or CIDR block.");
  await page.keyboard.press("Escape");
  await expect(modal).toHaveCount(0);
});

test("E31 at 820, 1024, and 1280 px no page is wider than the window, and a list's buttons share its rows", async ({ page }) => {
  const client = api(page.request);
  const long = await ensureNetwork(client, "Commas without spaces", {
    targets: "198.51.100.1,198.51.100.2,198.51.100.3,198.51.100.4,198.51.100.5,198.51.100.6,198.51.100.7,198.51.100.8",
    snmpCredentialIds: [await ensureV2c(client)],
  });
  try {
    for (const width of [820, 1024, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      for (const path of ["/dashboard", "/devices", `/devices/${deviceId}`, "/networks", "/users", "/settings", `/scans/${scanId}`]) {
        await page.goto(path);
        await expect(page.locator("main h1")).toBeVisible();
        await page.waitForLoadState("networkidle");
        expect(await page.evaluate(() => document.documentElement.scrollWidth), `${path} at ${width}`).toBeLessThanOrEqual(width);
      }
    }
    await page.goto("/networks");
    const row = page.locator("tbody tr", { hasText: "Commas without spaces" });
    await expect(row).toContainText("198.51.100.3");
    await expect(row).not.toContainText("198.51.100.8");
    for (const [path, name] of [["/networks", "Commas without spaces"], ["/users", "vera"]] as const) {
      await page.goto(path);
      const buttons = page.locator("tbody tr", { hasText: name }).locator("td.actions .btn");
      await expect(buttons.last()).toBeInViewport();
      const boxes = await buttons.evaluateAll((all) => all.map((button) => button.getBoundingClientRect().top));
      expect(boxes.length, path).toBeGreaterThan(2);
      expect(new Set(boxes.map(Math.round)).size, `${path}: rows of buttons`).toBeLessThan(boxes.length);
    }
  } finally {
    expect((await client.del(`/networks/${long}`)).status).toBe(200);
  }
});

test("E32 a field that cannot be changed looks different from one that can, in both themes", async ({ page }) => {
  await page.goto("/users");
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => localStorage.setItem("nerdpoll.appearance", value), theme);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    const look = async (row: string) => {
      await page.locator("tbody tr", { hasText: row }).first().getByRole("button", { name: "Edit" }).click();
      const role = page.locator(".modal").getByLabel("Role");
      const [locked, color] = await role.evaluate((field: HTMLSelectElement) => [field.disabled, getComputedStyle(field).backgroundColor] as const);
      await page.keyboard.press("Escape");
      await expect(page.locator(".modal")).toHaveCount(0);
      return { locked, color };
    };
    const [admin, vera] = [await look("Built-in"), await look("vera")];
    expect([admin.locked, vera.locked]).toEqual([true, false]);
    expect(admin.color, theme).not.toBe(vera.color);
  }
});
