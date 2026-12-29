// Exports (#104): every inventory list downloads as a file, with the list's
// filters and every page of it. Each row downloads through the page, as a
// person does, and reads the file the browser saved.
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { api, COMMUNITY, ensureHqDevices, ensureUser, expect, signedIn, test, USER_PASSWORD } from "./lab.js";

test.describe.configure({ mode: "serial" });

let hqNetwork = 0;
test.beforeAll(async ({ request }) => {
  hqNetwork = await ensureHqDevices(api(request));
});

/** Click, and read the file the browser saves. */
async function download(page: Page, click: () => Promise<unknown>): Promise<{ name: string; text: string }> {
  const [file] = await Promise.all([page.waitForEvent("download"), click()]);
  return { name: file.suggestedFilename(), text: readFileSync((await file.path())!, "utf8") };
}
const rows = (text: string) => text.trimEnd().split("\r\n");
const column = (lines: string[], name: string) => {
  const at = lines[0]!.split(",").indexOf(name);
  expect(at, `column ${name}`).toBeGreaterThanOrEqual(0);
  return lines.slice(1).map((line) => line.split(",")[at]!);
};

type Device = { id: number; name: string };

test("K52 Devices' Export menu downloads the filtered devices as CSV and JSON, their interfaces, and their endpoints", async ({ page }) => {
  const client = api(page.request);
  const listed = (await client.get(`/devices?networkId=${hqNetwork}&pageSize=200`)).body.items as Device[];
  expect(listed.length).toBeGreaterThan(1);
  const names = listed.map((device) => device.name).sort();
  let interfaceCount = 0;
  for (const device of listed) interfaceCount += ((await client.get(`/devices/${device.id}`)).body.interfaces as unknown[]).length;

  await page.goto("/devices");
  await page.getByRole("combobox", { name: "Network" }).selectOption({ label: "HQ devices" });
  await expect(page.locator("main tbody tr")).toHaveCount(Math.min(10, listed.length));
  const button = page.getByRole("button", { name: "Export" });
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await button.click();
  await expect(button).toHaveAttribute("aria-expanded", "true");
  const menu = page.getByRole("list", { name: "Export" });
  await expect(menu.getByRole("link")).toHaveCount(4);
  await expect(menu.locator(".choice-menu-label")).toHaveText(["Devices", "Devices", "Interfaces", "Endpoints"]);
  await expect(menu.locator(".choice-menu-tag")).toHaveText(["CSV", "JSON", "CSV", "CSV"]);
  // The menu fits in the page and Escape closes it, back on its button.
  const box = (await menu.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(1280);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(button).toBeFocused();

  const pick = async (index: number) => {
    await button.click();
    return download(page, () => page.getByRole("list", { name: "Export" }).getByRole("link").nth(index).click());
  };
  const csv = await pick(0);
  expect(csv.name).toBe("nerdpoll-devices.csv");
  expect(column(rows(csv.text), "name").sort()).toEqual(names);
  await expect(page.getByRole("list", { name: "Export" }), "a choice closes the menu").toHaveCount(0);

  const json = await pick(1);
  expect(json.name).toBe("nerdpoll-devices.json");
  const doc = JSON.parse(json.text) as { format: string; schemaVersion: number; count: number; devices: (Device & { networkName: string })[] };
  expect(doc).toMatchObject({ format: "nerdpoll-devices", schemaVersion: 1, count: listed.length });
  expect(doc.devices.map((device) => device.name).sort()).toEqual(names);
  expect(new Set(doc.devices.map((device) => device.networkName))).toEqual(new Set(["HQ devices"]));
  expect(json.text).not.toContain(COMMUNITY);

  const interfaces = await pick(2);
  expect(interfaces.name).toBe("nerdpoll-interfaces.csv");
  const interfaceRows = rows(interfaces.text);
  expect(interfaceRows[0]).toBe("device,managementIp,network,ifIndex,name,description,alias,type,adminStatus,operStatus,speedMbps,mtu,mac,ipv4,ipv6,vrf,memberOf,switchport");
  expect(interfaceRows).toHaveLength(interfaceCount + 1);
  expect(new Set(column(interfaceRows, "device"))).toEqual(new Set(names));

  const endpoints = await pick(3);
  expect(endpoints.name).toBe("nerdpoll-endpoints.csv");
  expect(rows(endpoints.text)[0]).toBe("device,managementIp,network,interface,vlan,mac,ips,firstSeenAt,lastSeenAt");

  // On a phone the button wraps to the start of its row, and the menu opens toward the room it has.
  await page.setViewportSize({ width: 390, height: 844 });
  await button.click();
  const phone = (await page.getByRole("list", { name: "Export" }).boundingBox())!;
  expect(phone.x).toBeGreaterThanOrEqual(0);
  expect(phone.x + phone.width).toBeLessThanOrEqual(390);
});

test("K53 each table of a device's page exports every row as CSV, whatever its filter", async ({ page }) => {
  const client = api(page.request);
  const core = ((await client.get("/devices?search=core1.example.com")).body.items as Device[]).find((device) => device.name === "core1.example.com")!;
  const detail = (await client.get(`/devices/${core.id}`)).body as Record<string, unknown[]>;
  await page.goto(`/devices/${core.id}`);
  await expect(page.locator("h1")).toHaveText("core1.example.com");

  // Only up or addressed hides some interfaces; the export still has them all.
  const interfacesCard = page.locator("section", { has: page.locator("h2", { hasText: "Interfaces (" }) });
  await interfacesCard.getByLabel("Only up or addressed").check();
  const tables: [string, string, string, number][] = [
    ["interfaces", "Export the interfaces as CSV", "nerdpoll-core1.example.com-interfaces.csv", detail.interfaces!.length],
    ["neighbors", "Export the neighbors as CSV", "nerdpoll-core1.example.com-neighbors.csv", detail.neighbors!.length],
    ["routing peers", "Export the routing peers as CSV", "nerdpoll-core1.example.com-routing-peers.csv", detail.routingPeers!.length],
    ["links", "Export the links as CSV", "nerdpoll-core1.example.com-links.csv", detail.links!.length],
  ];
  for (const [what, name, file, count] of tables) {
    const link = page.getByRole("link", { name, exact: true });
    await expect(link, what).toBeVisible();
    const saved = await download(page, () => link.click());
    expect(saved.name, what).toBe(file);
    expect(rows(saved.text), what).toHaveLength(count + 1);
  }
  expect(await interfacesCard.locator("tbody tr").count()).toBeLessThanOrEqual(detail.interfaces!.length);
  const neighbors = rows((await download(page, () => page.getByRole("link", { name: "Export the neighbors as CSV" }).click())).text);
  expect(neighbors[0]).toBe("protocol,localInterface,remoteName,remoteInterface,remotePlatform,remoteIp,remoteChassisId,remoteCapabilities,source");
  // The export link stays beside the heading, inside its card, at a phone's width too.
  await page.setViewportSize({ width: 390, height: 844 });
  const card = (await interfacesCard.boundingBox())!;
  const button = (await page.getByRole("link", { name: "Export the interfaces as CSV" }).boundingBox())!;
  expect(button.x + button.width).toBeLessThanOrEqual(card.x + card.width);
});

test("K54 Networks and Scans export as CSV: networks with their credentials by name, scans with the network filter", async ({ page }) => {
  const client = api(page.request);
  const networks = (await client.get("/networks")).body.items as { name: string }[];
  await page.goto("/networks?size=100");
  const saved = await download(page, () => page.getByRole("link", { name: "Export CSV" }).click());
  expect(saved.name).toBe("nerdpoll-networks.csv");
  const lines = rows(saved.text);
  expect(column(lines, "name").sort()).toEqual(networks.map((network) => network.name).sort());
  const hq = lines.find((line) => line.startsWith("HQ devices,"))!;
  expect(hq).toContain("Lab v2c");
  expect(saved.text).not.toContain(COMMUNITY);

  const total = (await client.get(`/scans?networkId=${hqNetwork}`)).body.total as number;
  await page.goto("/scans");
  await page.getByRole("combobox", { name: "Network" }).selectOption({ label: "HQ devices" });
  const scans = await download(page, () => page.getByRole("link", { name: "Export CSV" }).click());
  expect(scans.name).toBe("nerdpoll-scans.csv");
  const scanLines = rows(scans.text);
  expect(scanLines[0]).toBe("id,network,trigger,requestedBy,status,createdAt,startedAt,finishedAt,hostsTotal,hostsDone,devicesFound,devicesNew,changeCount,changeSummary,error");
  expect(scanLines).toHaveLength(total + 1);
  expect(new Set(column(scanLines, "network"))).toEqual(new Set(["HQ devices"]));
  const ids = column(scanLines, "id").map(Number);
  expect(ids).toEqual([...ids].sort((a, b) => b - a));
});

test("K55 an administrator exports Credentials, Users, and the Audit log, with no secret in any; a viewer cannot", async ({ page, browser }) => {
  await ensureUser(api(page.request), "vera");
  await page.goto("/credentials");
  const credentials = await download(page, () => page.getByRole("link", { name: "Export CSV" }).click());
  expect(credentials.name).toBe("nerdpoll-credentials.csv");
  const credentialLines = rows(credentials.text);
  expect(credentialLines[0]).toBe("name,kind,description,username,snmpLevel,authProtocol,privProtocol,secretSet,usedBy,createdAt,updatedAt,deviceCount,protection");
  const v2c = credentialLines.find((line) => line.startsWith("Lab v2c,"))!;
  expect(v2c).toMatch(/^Lab v2c,snmp_v2c,.*,yes,.*HQ devices/);
  expect(credentials.text).not.toContain(COMMUNITY);
  expect(credentials.text).not.toMatch(/placeholder-(ssh|auth|priv|lab)/i);

  await page.goto("/users");
  const users = await download(page, () => page.getByRole("link", { name: "Export CSV" }).click());
  expect(users.name).toBe("nerdpoll-users.csv");
  expect(column(rows(users.text), "username")).toEqual(expect.arrayContaining(["admin", "vera"]));
  expect(users.text).not.toContain(USER_PASSWORD);
  expect(users.text).not.toMatch(/scrypt|\$[0-9a-z]+\$/i);

  await page.goto("/audit?size=50");
  await page.getByRole("searchbox", { name: "Search the audit log" }).fill("credential.export");
  await expect(page.locator("tbody tr").first()).toContainText("credential.export");
  const audit = await download(page, () => page.getByRole("link", { name: "Export CSV" }).click());
  expect(audit.name).toBe("nerdpoll-audit.csv");
  const auditLines = rows(audit.text);
  expect(auditLines[0]).toBe("at,username,action,target,detail,ip");
  expect(auditLines.length).toBeGreaterThan(1);
  expect(new Set(column(auditLines, "action"))).toEqual(new Set(["credential.export"]));

  const viewer = await signedIn(browser, "vera");
  try {
    await viewer.page.goto("/credentials");
    await expect(viewer.page.locator("h1")).toHaveText("Credentials");
    await expect(viewer.page.getByRole("link", { name: "Export CSV" })).toHaveCount(0);
    for (const path of ["/credentials/export.csv", "/users/export.csv", "/audit/export.csv"]) expect((await viewer.client.get(path)).status, path).toBe(403);
    expect((await viewer.client.get("/networks/export.csv")).status).toBe(200);
  } finally {
    await viewer.context.close();
  }
});

test("K56 the Map's Download JSON saves the topology it draws", async ({ page }) => {
  const client = api(page.request);
  const topology = (await client.get(`/networks/${hqNetwork}/topology?omitStale=true`)).body as { devices: { name: string }[]; links: unknown[] };
  await page.goto(`/map?networkId=${hqNetwork}`);
  await expect(page.locator(".map-summary")).toBeVisible();
  const saved = await download(page, () => page.getByRole("link", { name: "Download JSON" }).click());
  expect(saved.name).toBe("nerdpoll-topology-hq-devices.json");
  const doc = JSON.parse(saved.text) as { format: string; devices: { name: string }[]; links: unknown[] };
  expect(doc.format).toBe("nerdpoll.topology");
  expect(doc.devices.map((device) => device.name).sort()).toEqual(topology.devices.map((device) => device.name).sort());
  expect(doc.links).toHaveLength(topology.links.length);
});
