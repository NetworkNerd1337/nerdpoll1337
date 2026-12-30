// Subnets & VLANs (#274), on the HQ devices. The lab has no two devices with one address and no VLAN with two names,
// so D26 gives the page an answer with each; server/test/subnets.test.ts covers how they are found.
import { readFile } from "node:fs/promises";
import { api, ensureHqDevices, ensureUser, expect, signedIn, test } from "./lab.js";

test("D25 Subnets & VLANs lists what is in use in each subnet, what has each address, and the ranges nothing was seen in", { tag: "@quick" }, async ({ page, browser }) => {
  const client = api(page.request);
  const networkId = await ensureHqDevices(client);
  await ensureUser(client, "vera");
  const listed = (await client.get(`/subnets?networkId=${networkId}&search=192.0.2.0/24`)).body.items[0] as { used: number; share: number };
  expect(listed.used).toBeGreaterThanOrEqual(7);

  await page.goto("/dashboard");
  await page.getByRole("link", { name: "Subnets & VLANs" }).click();
  await page.getByLabel("Network", { exact: true }).selectOption(String(networkId));
  await page.getByLabel("Search subnets").fill("192.0.2.21");
  const rows = page.locator(".subnets-table tbody tr");
  const row = rows.filter({ has: page.getByRole("button", { name: "192.0.2.0/24", exact: true }) });
  await expect(page).toHaveURL(/search=192\.0\.2\.21/);
  await page.reload();
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(`${listed.used} of 254`);
  await expect(row).toContainText(`${listed.share}%`);
  await expect(row.locator("td").nth(5)).toContainText("fw1.example.com");
  await expect(row.locator("td").last()).toHaveText("10, 100");
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Export CSV" }).click()]);
  expect(download.suggestedFilename()).toBe("nerdpoll-subnets.csv");
  expect(await readFile(await download.path(), "utf8")).toContain(`HQ devices,,192.0.2.0/24,${listed.used},254,${listed.share},`);

  await row.getByRole("button", { name: "192.0.2.0/24" }).click();
  const dialog = page.getByRole("dialog", { name: "Subnet 192.0.2.0/24" });
  await expect(dialog.getByRole("row").filter({ hasText: "192.0.2.21" }).first()).toContainText("access1.example.com Vlan100");
  await expect(dialog.getByRole("heading", { name: "Not seen in use" })).toBeVisible();
  await expect(dialog).toContainText("192.0.2.2 to 192.0.2.10 (9)");
  await expect(page.locator("body")).not.toContainText(/\bfree\b/i);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  const vera = await signedIn(browser, "vera");
  await vera.page.goto(`/subnets?networkId=${networkId}&search=192.0.2.21`);
  await expect(vera.page.locator(".subnets-table tbody tr").filter({ hasText: "192.0.2.0/24" }).first()).toContainText(`${listed.used} of 254`);
  expect(vera.watched.problems).toEqual([]);
  await vera.context.close();

  await page.setViewportSize({ width: 390, height: 844 });
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => localStorage.setItem("nerdpoll.appearance", value), theme);
    for (const tab of ["", "?tab=vlans", "?tab=duplicates"]) {
      await page.goto(`/subnets${tab}`);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(page.getByRole("tabpanel").getByRole("table")).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth), `${theme} ${tab}`).toBeLessThanOrEqual(390);
    }
  }
});

test("D26 VLANs joins what switches call a VLAN with its ports, and Duplicate addresses lists every device of one", { tag: "@quick" }, async ({ page }) => {
  const client = api(page.request);
  const networkId = await ensureHqDevices(client);
  await page.goto(`/subnets?tab=vlans&networkId=${networkId}&search=users`);
  const table = page.getByRole("table", { name: "VLANs" });
  const row = table.locator("tbody tr");
  await expect(row).toHaveCount(1);
  await expect(row.locator("td").nth(2)).toHaveText("USERS");
  await expect(row.locator("td").nth(3)).toHaveText("4");
  const ports = row.locator("td").nth(4).getByRole("link");
  const count = Number(await ports.innerText());
  await ports.click();
  await expect(page).toHaveURL(/tab=interfaces/);
  await expect(page.getByRole("table", { name: "Interfaces" }).locator("tbody tr").first()).toBeVisible();
  expect((await client.get(`/interfaces?networkId=${networkId}&vlan=10`)).body.total).toBe(count);

  await page.route(
    (url) => url.pathname === "/api/vlans" && url.searchParams.get("severalNames") === "true",
    (route) => route.fulfill({ json: { items: [{ networkId, networkName: "HQ devices", vlan: 30, names: [{ name: "PRINTERS", switches: 2 }, { name: "CAMERAS", switches: 1 }], switches: 3, accessPorts: 1, trunks: 1, hosts: 0, subnets: [] }], total: 1, page: 1, pageSize: 25 } }),
  );
  await page.goto("/subnets?tab=vlans");
  await page.getByLabel("Names", { exact: true }).selectOption("several");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("2 names");
  await expect(row).toContainText("CAMERAS on 1 switch");

  await page.goto(`/subnets?tab=duplicates&networkId=${networkId}&search=no-such-device`);
  await expect(page.getByText("No duplicate addresses match these filters.")).toBeVisible();
  await page.route(
    (url) => url.pathname === "/api/duplicate-addresses",
    (route) => route.fulfill({ json: { items: [{ networkId, networkName: "HQ devices", vrf: "", address: "192.0.2.99", devices: [{ id: 1, name: "one.example.com", interface: "Vlan10" }, { id: 2, name: "two.example.com", interface: "Vlan10" }] }], total: 1, page: 1, pageSize: 25 } }),
  );
  await page.goto("/subnets?tab=duplicates");
  await expect(page.getByRole("table", { name: "Duplicate addresses" }).locator("tbody tr")).toContainText(["one.example.com Vlan10"]);
  await expect(page.getByRole("link", { name: "two.example.com" })).toBeVisible();
});
