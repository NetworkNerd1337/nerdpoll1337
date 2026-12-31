// The menu, the settings area, the dashboard's sections, and the theme's controls (#231 to #234): one way to find
// things, kept as it was left in this browser.
import type { Page } from "@playwright/test";
import { api, ensureHqDevices, expect, openSettings, test } from "./lab.js";

test.beforeAll(async ({ browser }) => {
  const admin = await browser.newContext({ storageState: ".auth/admin.json" });
  await ensureHqDevices(api(admin.request));
  await admin.close();
});

const PHONE = { width: 390, height: 844 };
const menu = (page: Page) => page.getByRole("navigation", { name: "Main" });
const card = (page: Page, id: string) => page.locator(`#${id}`);

test("E12 the menu has three sections, each folds to its icons, and the counts are the lists' own", async ({ page }) => {
  await page.goto("/dashboard");
  await expect(menu(page).getByRole("group")).toHaveCount(3);
  // Checks is there only with a NerdGram connection, and which rows ran before this one decides that.
  const nerdgrams = ((await api(page.request).get("/nerdgram")).body.items as unknown[]).length;
  await expect(menu(page).getByRole("link")).toHaveText([/^Dashboard/, /^Devices/, /^Map/, /^Subnets & VLANs/, /^Configurations/, /^Changes/, ...(nerdgrams > 0 ? [/^Checks/] : []), /^Networks/, /^Scans/, /^Credentials/, /^MIBs & vendors/, /^Crypto inventory/, /^CBOM/]);
  const total = (await api(page.request).get("/devices")).body.total as number;
  await expect(menu(page).getByRole("link", { name: "Devices" }).locator(".nav-count")).toHaveText(String(total));

  // Folded, a section is a row of icons that still have their names, on hover and for a screen reader.
  const discovery = menu(page).getByRole("group", { name: "Discovery" });
  await discovery.getByRole("button", { name: "Discovery names" }).click();
  await expect(discovery.locator(".nav-label").first()).not.toBeInViewport({ ratio: 0.5 });
  const tops = await discovery.getByRole("link").evaluateAll((links) => new Set(links.map((link) => Math.round(link.getBoundingClientRect().top))).size);
  expect(tops, "the icons share one row").toBe(1);
  await page.reload();
  await expect(discovery.getByRole("button", { name: "Discovery names" })).toHaveAttribute("aria-expanded", "false");
  await expect(discovery.getByRole("link", { name: "Credentials" })).toHaveAttribute("title", "Credentials");
  await discovery.getByRole("link", { name: "Credentials" }).click();
  await expect(page.locator("h1")).toHaveText("Credentials");
  await discovery.getByRole("button", { name: "Discovery names" }).click();
  await expect(discovery.locator(".nav-label").first()).toBeInViewport();
});

test("E13 the sidebar resizes by mouse and keyboard, never past half the window, and keeps its width", async ({ page }) => {
  await page.goto("/dashboard");
  const divider = page.getByRole("separator", { name: "Resize sidebar" });
  const width = async () => Math.round((await page.locator("#sidebar").boundingBox())!.width);
  expect(await width()).toBe(264);
  const box = (await divider.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, 400);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 96, 400, { steps: 4 });
  await page.mouse.up();
  expect(await width()).toBe(360);
  await expect(divider).toHaveAttribute("aria-valuenow", "360");
  await page.reload();
  expect(await width()).toBe(360);
  // The page begins where the sidebar ends.
  expect((await page.locator("main").boundingBox())!.x).toBeGreaterThanOrEqual(360);

  await divider.focus();
  await page.keyboard.press("ArrowLeft");
  expect(await width()).toBe(344);
  await page.keyboard.press("End");
  expect(await width()).toBe(560);
  // A smaller window shows less of it, and a larger one gives it back.
  await page.setViewportSize({ width: 1000, height: 800 });
  await expect.poll(width).toBe(500);
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect.poll(width).toBe(560);
  await divider.dblclick();
  expect(await width()).toBe(264);
});

test("E14 Find a device in the menu opens Devices with what matches, from any page", async ({ page }) => {
  await page.goto("/audit");
  const find = page.getByRole("searchbox", { name: "Find a device" });
  await find.fill("core1");
  await find.press("Enter");
  await page.waitForURL("**/devices?search=core1");
  const rows = page.locator("main tbody tr");
  const core1 = rows.filter({ has: page.getByRole("link", { name: "core1.example.com", exact: true }) });
  await expect(core1).toHaveCount(1);
  await expect(rows.filter({ hasNotText: "core1" })).toHaveCount(0);
  await expect(find).toHaveValue("");
  // Again, from Devices itself: the list and its own search box follow.
  await find.fill("192.0.2.254");
  await find.press("Enter");
  await expect(core1).toHaveCount(0);
  await expect(rows.filter({ hasText: "192.0.2.254" })).toHaveCount(1);
  await expect(page.locator("main").getByRole("searchbox")).toHaveValue("192.0.2.254");
});

test("E15 Settings at the foot of the menu opens the settings pages, with tabs from one to the next", { tag: "@quick" }, async ({ page }) => {
  await page.goto("/dashboard");
  const settings = page.locator("#sidebar").getByRole("link", { name: "Settings", exact: true });
  await settings.click();
  const tabs = page.getByRole("navigation", { name: "Settings pages" });
  await expect(tabs.getByRole("link")).toHaveText(["Settings & outputs", "Cluster", "Users", "API tokens", "Audit log"]);
  for (const name of ["Cluster", "Users", "API tokens", "Audit log", "Settings & outputs"]) {
    await tabs.getByRole("link", { name }).click();
    await expect(page.locator("h1")).toHaveText(name);
    await expect(tabs.getByRole("link", { name })).toHaveAttribute("aria-current", "page");
    await expect(settings).toHaveAttribute("aria-current", "page");
  }
  await menu(page).getByRole("link", { name: "Devices" }).click();
  await expect(tabs).toHaveCount(0);
});

test("E16 each settings card folds to its name and state, stays as it was left, and opens from its address", async ({ page }) => {
  await page.goto("/settings");
  const ids = ["https", "nerdgram", "feeds", "netbox", "webhooks", "mcp", "ai", "scanning", "messages", "crypto-scans"];
  for (const id of ids) {
    await expect(card(page, id).locator("h2 button"), id).toHaveAttribute("aria-expanded", "false");
    await expect(page.locator(`#${id}-body`), id).toBeHidden();
  }
  // Folded, a card still says where it stands.
  await expect(card(page, "https").locator(".fold-line")).toContainText("Plain HTTP");
  await expect(card(page, "mcp").locator(".fold-line")).toContainText(/On|Off/);

  await card(page, "scanning").getByRole("button", { name: "Scanning" }).click();
  await expect(card(page, "scanning").getByRole("button", { name: "Save settings" })).toBeVisible();
  await page.reload();
  await expect(card(page, "scanning").getByRole("button", { name: "Save settings" })).toBeVisible();
  await expect(page.locator("#mcp-body")).toBeHidden();

  // The links over the cards, and an address with a card's name, open it and bring it into view.
  const links = page.getByRole("navigation", { name: "On this page" });
  await links.getByRole("link", { name: "MCP" }).click();
  await expect(page.locator("#mcp-body")).toBeVisible();
  await expect(card(page, "mcp").locator("h2")).toBeInViewport();
  await page.getByRole("button", { name: "Collapse all" }).click();
  await expect(page.locator("#mcp-body")).toBeHidden();
  await page.getByRole("button", { name: "Expand all" }).click();
  for (const id of ids) await expect(page.locator(`#${id}-body`), id).toBeVisible();

  await page.goto("about:blank");
  await page.goto("/settings#webhooks");
  await expect(card(page, "webhooks").locator("h2")).toBeInViewport();
  await expect(links.getByRole("link", { name: "Webhooks" })).toHaveAttribute("aria-current", "true");
  const under = (await page.locator(".settings-nav").boundingBox())!;
  await expect.poll(async () => Math.round((await card(page, "webhooks").boundingBox())!.y - (under.y + under.height)), { message: "the card starts right under the links" }).toBeLessThan(40);
});

test("E17 the dashboard's tiles open the devices they count, and its sections fold", async ({ page }) => {
  const client = api(page.request);
  await page.goto("/dashboard");
  const tile = (name: string) => page.locator(".stats").getByRole("link", { name });
  await expect(tile("New in 24 hours").locator("strong")).toHaveText(/^\d+$/);
  const fresh = await tile("New in 24 hours").locator("strong").innerText();
  expect(Number(fresh)).toBe((await client.get("/devices?newWithinHours=24")).body.total);
  await tile("New in 24 hours").click();
  await page.waitForURL("**/devices?status=new");
  await expect(page.getByLabel("Status")).toHaveValue("new");
  await expect(page.locator("main tbody tr").first()).toBeVisible();
  await page.goBack();
  await tile("Answering").click();
  await page.waitForURL("**/devices?status=up");
  await expect(page.getByLabel("Status")).toHaveValue("up");

  await page.goto("/dashboard");
  const vendors = card(page, "dashboard-vendors");
  await expect(vendors.getByRole("heading", { name: "Platforms", exact: true })).toBeVisible();
  await vendors.locator("h2 button").click();
  await expect(vendors.getByRole("heading", { name: "Platforms", exact: true })).toBeHidden();
  await page.reload();
  await expect(vendors.locator("h2 button")).toHaveAttribute("aria-expanded", "false");
  await expect(card(page, "dashboard-devices").locator("table")).toBeVisible();
});

test("E18 every select, check box, and radio button wears the theme, light and dark", async ({ page }) => {
  const seen = { select: 0, checkbox: 0, radio: 0 };
  for (const theme of ["Light", "Dark"]) {
    await page.goto("/dashboard");
    await page.locator(".sidebar .segmented").getByText(theme).click();
    const wrong: string[] = [];
    const look = async (where: string) => {
      const found = await page.evaluate(() => {
        const lightness = (color: string) => {
          const [r = 0, g = 0, b = 0, a = 1] = (color.match(/[\d.]+/g) ?? []).map(Number);
          return a === 0 ? null : (r + g + b) / 3;
        };
        const dark = document.documentElement.dataset.theme === "dark";
        return [...document.querySelectorAll<HTMLElement>("select, input[type=checkbox], input[type=radio]")]
          .filter((control) => control.offsetParent && !control.closest(".segmented, .sr-only"))
          .map((control) => {
            const style = getComputedStyle(control);
            const back = lightness(style.backgroundColor);
            const checked = control instanceof HTMLInputElement && control.checked;
            const named = control.closest("label")?.textContent?.trim().slice(0, 40) ?? control.getAttribute("aria-label") ?? "";
            const problems = [style.appearance === "none" ? "" : "the browser's own look", back !== null && !checked && dark === back > 128 ? `background ${style.backgroundColor}` : ""].filter(Boolean);
            return { kind: control instanceof HTMLInputElement ? control.type : "select", problem: problems.length ? `${named}: ${problems.join(", ")}` : "" };
          });
      });
      for (const { kind, problem } of found) {
        seen[kind as keyof typeof seen] += 1;
        if (problem) wrong.push(`${where} ${theme}: ${problem}`);
      }
    };
    await page.goto("/devices");
    await expect(page.locator("main tbody tr").first()).toBeVisible();
    await look("/devices");
    await page.goto("/networks");
    await page.getByRole("button", { name: "Add network" }).click();
    await expect(page.locator(".modal")).toBeVisible();
    await look("Add network");
    await openSettings(page);
    await page.getByRole("button", { name: "Add feed" }).click();
    await expect(page.locator(".modal")).toBeVisible();
    await look("Add feed");
    expect(wrong).toEqual([]);
  }
  expect(seen.select).toBeGreaterThan(4);
  expect(seen.checkbox).toBeGreaterThan(4);
  expect(seen.radio).toBeGreaterThan(0);
});

test("E19 on a phone the menu keeps focus and gives it back, and a table's row stays short", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await page.goto("/credentials");
  const open = page.locator(".mobile-bar").getByRole("button", { name: "Menu" });
  const drawer = page.getByRole("dialog", { name: "Menu" });
  await expect(page.getByRole("link", { name: "Devices" })).toHaveCount(0);
  await open.click();
  await expect(drawer).toBeVisible();
  const inside = () => page.evaluate(() => !!document.activeElement?.closest("#sidebar"));
  await expect.poll(inside).toBe(true);
  for (let i = 0; i < 25; i += 1) {
    await page.keyboard.press("Tab");
    expect(await inside(), `Tab ${i + 1}`).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(open).toBeFocused();
  await open.click();
  await drawer.getByRole("link", { name: "Networks" }).click();
  await expect(page.locator("h1")).toHaveText("Networks");
  await expect(drawer).toHaveCount(0);

  // A row's buttons sit side by side, and the table scrolls inside its own box.
  const row = page.locator("main tbody tr", { hasText: "HQ devices" });
  const tops = await row.locator("td.actions .btn").evaluateAll((buttons) => new Set(buttons.map((button) => Math.round(button.getBoundingClientRect().top))).size);
  expect(tops).toBe(1);
  const wrap = page.locator("main .table-wrap").first();
  expect(await wrap.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("K87 Add credential is one menu with a line on each kind, and closes on Escape, back on its button", async ({ page }) => {
  await page.goto("/credentials");
  const add = page.getByRole("button", { name: "Add credential" });
  await add.click();
  const kinds = page.getByRole("list", { name: "Add credential" });
  await expect(kinds.locator(".choice-menu-label")).toHaveText(["Add SNMP v2c", "Add SNMP v3", "Add SSH", "Add gNMI", "Add UniFi", "Add Meraki", "Add Juniper Mist", "Add Aruba Central", "Add Catalyst Center", "Add vCenter", "Add Proxmox VE", "Add AWS", "Add Azure", "Add GCP"]);
  await expect(kinds.getByRole("button", { name: /^Add SSH/ })).toContainText("A login with a password or a private key.");
  const box = (await kinds.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(1280);
  await page.keyboard.press("Escape");
  await expect(kinds).toHaveCount(0);
  await expect(add).toBeFocused();
  await add.click();
  await kinds.getByRole("button", { name: /^Add SNMP v3/ }).click();
  await expect(page.locator(".modal .modal-head")).toContainText("Add SNMP v3");
});

test("E20 every page sets its text in NerdGram's fonts, sizes, and weights", async ({ page }) => {
  const paths = ["/dashboard", "/devices", "/map", "/subnets", "/subnets?tab=vlans", "/configurations", "/configurations?tab=rules", "/crypto", "/crypto?tab=findings", "/cbom", "/cbom?tab=plan", "/networks", "/scans", "/changes", "/cluster", "/credentials", "/mibs", "/settings", "/users", "/tokens", "/audit", "/profile"];
  for (const path of paths) {
    await page.goto(path);
    await expect(page.locator("h1")).toBeVisible();
    await page.waitForLoadState("networkidle");
    const found = await page.evaluate(async () => {
      await document.fonts.ready;
      const loaded = [...document.fonts].filter((font) => font.status === "loaded").map((font) => font.family.replaceAll('"', ""));
      const families = new Set<string>();
      const titles = new Set<string>();
      const words = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (words.nextNode()) {
        const holder = words.currentNode.parentElement!;
        if (!words.currentNode.textContent!.trim() || ["SCRIPT", "STYLE"].includes(holder.tagName) || !holder.getClientRects().length) continue;
        const style = getComputedStyle(holder);
        const family = style.fontFamily.split(",")[0]!.replaceAll('"', "");
        families.add(family);
        if (holder.matches("h1, h2")) titles.add(`${holder.tagName} ${family} ${style.fontWeight}`);
      }
      for (const control of document.querySelectorAll("input, select, textarea, button")) families.add(getComputedStyle(control).fontFamily.split(",")[0]!.replaceAll('"', ""));
      const button = document.querySelector("main .btn:not(.btn-small)");
      return { families: [...families], titles: [...titles], loaded: [...new Set(loaded)], body: getComputedStyle(document.body).fontSize, button: button ? `${getComputedStyle(button).fontSize} ${getComputedStyle(button).fontWeight}` : null };
    });
    expect(["Fraunces", "IBM Plex Mono", "IBM Plex Sans"], path).toEqual(expect.arrayContaining(found.families));
    expect(["H1 Fraunces 650", "H2 Fraunces 700"], path).toEqual(expect.arrayContaining(found.titles));
    expect(found.loaded, path).toEqual(expect.arrayContaining(["Fraunces", "IBM Plex Sans"]));
    expect(found.body, path).toBe("16px");
    if (found.button) expect(found.button, path).toBe("16px 400");
    // The seven tabs of Crypto inventory have room on one line.
    if (path === "/crypto") expect((await page.locator(".tabs").first().boundingBox())!.height).toBeLessThan(50);
  }
});
