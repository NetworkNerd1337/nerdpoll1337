// Network import (#133): networks from a CSV file, and from the sites and prefixes of the lab's fake NetBox,
// which the lab seeds with three sites tagged nerdpoll-import. Each row deletes what it made.
import { NERDGRAM_URL, api, ensureV2c, expect, test } from "./lab.js";

test.describe.configure({ mode: "serial" });

const NETBOX_TOKEN = "placeholder-lab-netbox-token";

type Net = { id: number; name: string; site: string; description: string; targets: string; snmpCredentialIds: number[]; netboxSite: { connectionId: number; siteId: number } | null };

async function networksNamed(request: Parameters<typeof api>[0], names: string[]): Promise<Net[]> {
  return ((await api(request).get("/networks")).body.items as Net[]).filter((item) => names.includes(item.name));
}

test("N6 Import reads a CSV file, previews each row with what it would do and why a row cannot be imported, then imports the good rows", async ({ page }) => {
  const credential = await ensureV2c(api(page.request));
  for (const old of await networksNamed(page.request, ["Import CSV A", "Import CSV B"])) await api(page.request).del(`/networks/${old.id}`);
  await page.goto("/networks?size=100");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  const modal = page.locator(".modal");
  await expect(modal.getByRole("heading", { name: "Import networks" })).toBeVisible();
  await expect(modal.getByRole("button", { name: "CSV file", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(modal.getByRole("link", { name: "Download template" })).toHaveAttribute("download", "nerdpoll-networks-template.csv");
  await modal.getByLabel("CSV text").fill(
    [
      "name,site,description,targets,snmp_credentials,schedule",
      'Import CSV A,Import,"Racks 1, 2, and 3","203.0.113.120/30; 203.0.113.126",Lab v2c,6h',
      "Import CSV B,Import,,203.0.113.300,Lab v2c,",
      "Import CSV C,Import,,203.0.113.124,No such credential,",
    ].join("\n"),
  );
  await modal.getByRole("button", { name: "Preview" }).click();
  await expect(modal.locator(".import-counts")).toHaveText("1 new · 2 errors");
  const rowOf = (name: string) => modal.locator(".import-table tbody tr", { hasText: name });
  await expect(rowOf("Import CSV A")).toContainText("New");
  await expect(rowOf("Import CSV A").locator("td").nth(3)).toHaveText("3");
  await expect(rowOf("Import CSV B")).toContainText("targets: 203.0.113.300 is not a valid address, range, or CIDR block.");
  await expect(rowOf("Import CSV C")).toContainText('snmp_credentials: No credential is named "No such credential". Add it under Credentials first.');
  // A preview creates nothing.
  expect(await networksNamed(page.request, ["Import CSV A"])).toEqual([]);

  await modal.getByRole("button", { name: "Import 1 network" }).click();
  await expect(modal).toHaveCount(0);
  await expect(page.locator(".banner-ok")).toHaveText("Imported networks: 1 created, 0 updated, 0 unchanged, 2 with errors.");
  await expect(page.locator("tr", { hasText: "Import CSV A" })).toBeVisible();
  const made = (await networksNamed(page.request, ["Import CSV A"]))[0]!;
  expect(made).toMatchObject({ site: "Import", description: "Racks 1, 2, and 3", targets: "203.0.113.120/30\n203.0.113.126", snmpCredentialIds: [credential] });

  // The same file again: the network is unchanged, and there is nothing to import.
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await modal.getByLabel("CSV text").fill("name,targets\nImport CSV A,203.0.113.120/30;203.0.113.126");
  await modal.getByRole("button", { name: "Preview" }).click();
  await expect(modal.locator(".import-counts")).toHaveText("1 unchanged");
  await expect(modal.getByRole("button", { name: "Nothing to import" })).toBeDisabled();
  await modal.getByText("Close", { exact: true }).click();
  await expect(modal).toHaveCount(0);
  await api(page.request).del(`/networks/${made.id}`);
});

test("N7 Import from NetBox proposes a network per tagged site with its prefixes, leaves out what cannot be scanned, and remembers the site", async ({ page }) => {
  const credential = await ensureV2c(api(page.request));
  const names = ["Import East", "Import West", "Import Depot"];
  for (const old of await networksNamed(page.request, names)) await api(page.request).del(`/networks/${old.id}`);
  const connection = await api(page.request).post("/netbox", { name: "Import NetBox", url: `${NERDGRAM_URL}/netbox`, token: NETBOX_TOKEN, allowHttp: true, syncAfterScans: false });
  expect(connection.status, JSON.stringify(connection.body)).toBe(201);
  const connectionId = connection.body.connection.id as number;

  await page.goto("/networks?size=100");
  await page.getByRole("button", { name: "Import", exact: true }).click();
  const modal = page.locator(".modal");
  await modal.getByRole("button", { name: "NetBox", exact: true }).click();
  await modal.getByLabel("NetBox connection").selectOption({ label: "Import NetBox" });
  await modal.getByLabel("Only sites with the tag").fill("nerdpoll-import");
  await modal.getByLabel("Lab v2c").check();
  await modal.getByRole("button", { name: "Preview" }).click();
  await expect(modal.locator(".import-counts")).toHaveText("2 new · 1 skipped");
  const rowOf = (name: string) => modal.locator(".import-table tbody tr", { hasText: name });
  await expect(rowOf("Import East")).toContainText("Left out 2001:db8:77::/64: 2001:db8:77::/64 is too large. Use /112 or smaller IPv6 blocks.");
  await expect(rowOf("Import West")).toContainText("New");
  await expect(rowOf("Import Depot")).toContainText("NetBox has no prefixes at this site.");

  await modal.getByRole("button", { name: "Import 2 networks" }).click();
  await expect(modal).toHaveCount(0);
  await expect(page.locator(".banner-ok")).toHaveText("Imported networks: 2 created, 0 updated, 0 unchanged, 1 skipped.");
  const made = await networksNamed(page.request, names);
  expect(made.map((item) => [item.name, item.site, item.targets, item.snmpCredentialIds]).sort()).toEqual([
    ["Import East", "Import East", "203.0.113.96/28", [credential]],
    ["Import West", "Import West", "203.0.113.112/29", [credential]],
  ]);
  expect(made.every((item) => item.netboxSite?.connectionId === connectionId)).toBe(true);
  await expect(page.locator("tr", { hasText: "Import East" })).toContainText("NetBox");

  for (const item of made) await api(page.request).del(`/networks/${item.id}`);
  await api(page.request).del(`/netbox/${connectionId}`);
});
