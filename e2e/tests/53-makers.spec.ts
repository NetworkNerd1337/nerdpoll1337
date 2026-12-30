// Makers' own agents (#282 to #284): six devices whose sysObjectID or sysDescr alone would name wrongly, or without a
// model, version, or serial number. This file adds its own network and deletes it at the end.
import type { Page } from "@playwright/test";
import { api, ensureNetwork, ensureV2c, expect, scan, test } from "./lab.js";

test.describe.configure({ mode: "serial" });

let networkId = 0;

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(context.request);
  networkId = await ensureNetwork(client, "Makers site", { targets: "203.0.113.177-182", snmpCredentialIds: [await ensureV2c(client)] });
  expect((await scan(client, networkId)).status).toBe("completed");
  await context.close();
});

test.afterAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  if (networkId) expect((await api(context.request).del(`/networks/${networkId}`)).status).toBeLessThan(300);
  await context.close();
});

/** Opens a device from the list, and reads its details: each name with its value. */
async function details(page: Page, name: string): Promise<Record<string, string>> {
  await page.goto(`/devices?networkId=${networkId}`);
  await page.getByRole("link", { name: `${name}.example.com` }).click();
  await expect(page.getByRole("heading", { name: `${name}.example.com`, level: 1 })).toBeVisible();
  return page.locator("dl").first().evaluate((list) => Object.fromEntries([...list.querySelectorAll("dt")].map((term) => [term.textContent!.trim(), term.nextElementSibling!.textContent!.trim()])));
}

test.describe("makers' own agents", () => {
  test("D29 a UniFi switch and access point, a FortiGate without a description, and an Aruba 2930F are named as what they are, with the model, version, and serial number their maker's MIB has", async ({ page }) => {
    expect(await details(page, "mk-usw1")).toMatchObject({ Vendor: "Ubiquiti", Role: "switch" });
    expect(await details(page, "mk-ap1")).toMatchObject({ Vendor: "Ubiquiti", Role: "wireless", Model: "U6-Pro" });
    expect(await details(page, "mk-fw1")).toMatchObject({ Vendor: "Fortinet", Role: "firewall", Serial: "LAB0000M003" });
    expect(await details(page, "mk-sw1")).toMatchObject({ Role: "switch", Model: "JL253A 2930F-24G-4SFP+", Serial: "LAB0000M004" });
    // None is left as the Linux server its agent looks like, and the filter lists them by what they are.
    await page.goto(`/devices?networkId=${networkId}&platform=UniFi`);
    await expect(page.locator("tbody tr")).toHaveCount(2);
    await expect(page.locator("tbody tr").filter({ hasText: "mk-ap1" })).toContainText("6.6.55.15189");
    await page.goto(`/devices?networkId=${networkId}&platform=FortiOS`);
    await expect(page.locator("tbody tr")).toHaveCount(1);
    await expect(page.locator("tbody tr")).toContainText("7.4.3");
    await page.goto(`/devices?networkId=${networkId}&role=server`);
    await expect(page.locator("tbody tr")).toHaveCount(1);
    await expect(page.locator("tbody tr")).toContainText("mk-bmc1");
  });

  test("D30 a Zyxel switch and a Supermicro management controller have their vendor, model, version, and serial number, and the search finds them", async ({ page }) => {
    expect(await details(page, "mk-zy1")).toMatchObject({ Vendor: "Zyxel", Role: "switch", Model: "XGS4600-32F", Serial: "LAB0000M005" });
    expect(await details(page, "mk-bmc1")).toMatchObject({ Vendor: "Supermicro", Role: "server", Model: "SYS-1019P-WTR", Serial: "LAB0000M006" });
    await page.goto("/devices");
    await page.getByLabel("Search devices").fill("LAB0000M006");
    await expect(page.locator("tbody tr")).toHaveCount(1);
    await expect(page.locator("tbody tr")).toContainText("mk-bmc1.example.com");
    // The new makers are in the vendor list too.
    await page.goto("/mibs");
    const table = page.locator("section", { has: page.locator("h2", { hasText: "Vendor identification" }) });
    for (const vendor of ["Zyxel", "DrayTek", "EnGenius", "Grandstream", "Peplink", "Sophos", "Allied Telesis", "Cradlepoint", "Supermicro", "NVIDIA"]) {
      await table.getByLabel("Filter vendors").fill(vendor);
      await expect(table.locator("tbody tr").first()).toContainText(vendor);
    }
  });
});
