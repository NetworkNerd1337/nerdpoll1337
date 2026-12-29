// The Map's overlays (#137): what changed, and what crypto scans found, over the
// same layout. Runs after the change history (35-changes: chg-sw1 found, then
// upgraded), the crypto scans (42-crypto: core1's TLS and SSH), and ageing
// (55-stale: age-sw1 removed by the Ageing network's last scan).
import { readFileSync } from "node:fs";
import type { Locator, Page } from "@playwright/test";
import { api, expect, test, type Api } from "./lab.js";

test.describe.configure({ mode: "serial" });

const networkId = async (client: Api, name: string): Promise<number> => {
  const found = ((await client.get("/networks")).body.items as { id: number; name: string }[]).find((item) => item.name === name);
  expect(found, `the lab has the network ${name}`).toBeDefined();
  return found!.id;
};

const deviceId = async (client: Api, search: string): Promise<{ id: number; networkId: number; name: string }> => (await client.get(`/devices?search=${search}`)).body.items[0];

const node = (page: Page, id: number) => page.locator(`svg.map .map-node[data-device-id="${id}"]`);

type Severity = "critical" | "high" | "medium" | "low";
type CryptoDevice = { deviceId: number; endpoints: number; worst: Severity | null; postQuantumReady: boolean };

/** The mark the Map should draw for a device, from the API's own summary. */
const cryptoMark = (device: CryptoDevice | undefined) => device?.worst ?? (device && device.endpoints > 0 ? "clean" : "unscanned");

/** WCAG contrast of two computed CSS colours. */
async function contrast(locator: Locator, background?: Locator): Promise<number> {
  const ink = await locator.evaluate((element) => getComputedStyle(element).color);
  const paper = await (background ?? locator).evaluate((element) => {
    for (let at: Element | null = element; at; at = at.parentElement) {
      const color = getComputedStyle(at).backgroundColor;
      if (color && color !== "rgba(0, 0, 0, 0)" && color !== "transparent") return color;
    }
    return "rgb(255, 255, 255)";
  });
  const luminance = (css: string) => {
    const [r, g, b] = css.match(/[\d.]+/g)!.slice(0, 3).map((part) => {
      const value = Number(part) / 255;
      return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const [a, b] = [luminance(ink), luminance(paper)].sort((x, y) => y - x);
  return (a! + 0.05) / (b! + 0.05);
}

test("M17 Show on map opens the Map with the device in the middle and marked, and says why when the device is not drawn", async ({ page }) => {
  const client = api(page.request);
  const core1 = await deviceId(client, "core1");
  await page.goto(`/devices/${core1.id}`);
  await page.getByRole("link", { name: "Show on map" }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/map\\?networkId=${core1.networkId}&deviceId=${core1.id}$`));
  const centered = async () => {
    await expect(node(page, core1.id).locator(".map-focus-ring")).toHaveCount(1);
    await expect(page.locator(".map-focus-ring")).toHaveCount(1);
    const map = (await page.locator("svg.map").boundingBox())!;
    const ring = (await node(page, core1.id).locator(".map-focus-ring").boundingBox())!;
    expect(Math.abs(ring.x + ring.width / 2 - (map.x + map.width / 2))).toBeLessThan(5);
    expect(Math.abs(ring.y + ring.height / 2 - (map.y + map.height / 2))).toBeLessThan(5);
  };
  await centered();
  await page.reload();
  await centered();

  // The drawing alone, without the ring.
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download SVG" }).click()]);
  expect(readFileSync(await download.path(), "utf8")).not.toContain("<circle class=\"map-focus-ring\"");

  // Another network leaves the device behind; a stale device says why it is not drawn.
  const other = await networkId(client, "Changes");
  await page.goto(`/map?networkId=${other}&deviceId=${core1.id}`);
  await expect(page.locator(".banner")).toContainText(`${core1.name} is not on this map: it is in`);
  await page.goto(`/map?deviceId=${core1.id}`);
  await page.getByLabel("Network", { exact: true }).selectOption(String(other));
  await expect(page).not.toHaveURL(/deviceId=/);
  await page.goto("/map?deviceId=999999");
  await expect(page.locator(".banner")).toContainText("The device this link shows is not on the map");
});

test("M12 the Changes overlay marks what is new since a window, the address keeps the overlay and the window, and Since a date picks a day", async ({ page }) => {
  const client = api(page.request);
  const changesId = await networkId(client, "Changes");
  const sw = await deviceId(client, "chg-sw1");

  await page.goto(`/map?networkId=${changesId}`);
  await expect(node(page, sw.id)).toBeVisible();
  await expect(page.getByRole("group", { name: "Overlay" }).getByRole("button", { name: "None" })).toHaveAttribute("aria-pressed", "true");
  await expect(node(page, sw.id)).not.toHaveAttribute("data-overlay", /.+/);

  await page.getByRole("group", { name: "Overlay" }).getByRole("button", { name: "Changes", exact: true }).click();
  await expect(page).toHaveURL(/overlay=changes/);
  // The last scan of Changes found nothing new: chg-sw1 is faded, with no badge.
  await expect(node(page, sw.id)).toHaveAttribute("data-overlay", "unchanged");
  await expect(node(page, sw.id)).toHaveCSS("opacity", "0.4");
  await expect(page.locator(".map-summary")).toContainText("Changes: 0 new, 0 changed, 0 removed, 0 links gained, 0 lost.");

  await page.getByLabel("Changes since", { exact: true }).selectOption("7d");
  await expect(page).toHaveURL(/overlay=changes&since=7d|since=7d&overlay=changes/);
  await expect(node(page, sw.id)).toHaveAttribute("data-overlay", "new");
  await expect(node(page, sw.id).locator(".map-ov-badge text")).toHaveText("+");
  await expect(node(page, sw.id).locator(".map-halo")).toHaveCount(1);
  await expect(node(page, sw.id).locator("title")).toContainText(/new, \d+ changes/);
  // Every link of a new device is new with it: drawn heavy.
  const links = page.locator("svg.map .map-link");
  expect(await links.count()).toBeGreaterThan(0);
  for (const link of await links.all()) await expect(link).toHaveAttribute("data-overlay", "gained");
  await expect(page.locator(".map-summary")).toContainText("Changes: 1 new");

  // The legend names each mark with its sign, not by colour alone.
  const key = page.getByRole("list", { name: "Changes legend" });
  await expect(key.locator("li")).toHaveText([/^\+ New: found or moved in$/, /^Δ Changed$/, /^− Removed/, /No change: faded$/, /Link gained: heavy line$/, /Link lost: dotted, where it was$/]);

  // A reload keeps the overlay and its window.
  await page.reload();
  await expect(page.getByRole("group", { name: "Overlay" }).getByRole("button", { name: "Changes", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel("Changes since", { exact: true })).toHaveValue("7d");
  await expect(node(page, sw.id)).toHaveAttribute("data-overlay", "new");

  // Since a date: a week ago by default, and the address keeps the day.
  await page.getByLabel("Changes since", { exact: true }).selectOption("date");
  const day = page.getByLabel("Since date");
  await expect(day).toBeVisible();
  await expect(page).toHaveURL(/since=\d{4}-\d{2}-\d{2}/);
  await day.fill("2000-01-01");
  await expect(page).toHaveURL(/since=2000-01-01/);
  await expect(node(page, sw.id)).toHaveAttribute("data-overlay", "new");
  await page.getByRole("group", { name: "Overlay" }).getByRole("button", { name: "None" }).click();
  await expect(page).not.toHaveURL(/overlay=|since=/);
  await expect(page.getByRole("list", { name: "Changes legend" })).toHaveCount(0);
});

test("M13 with an overlay a click lists the device's changes, with links to Changes and its page; a removed device is drawn dashed on a row of its own", async ({ page }) => {
  const client = api(page.request);
  const sw = await deviceId(client, "chg-sw1");
  await page.goto(`/map?networkId=${sw.networkId}&overlay=changes&since=7d`);
  await node(page, sw.id).click();
  // The click lists, it does not leave the Map.
  await expect(page).toHaveURL(/\/map\?/);
  const detail = page.getByRole("region", { name: "Changes to chg-sw1.example.com" });
  await expect(detail).toBeVisible();
  await expect(detail.locator(".map-detail-list li")).toContainText(["OS version 4.30.1F → 4.31.2F"]);
  await expect(detail).toContainText("interface Ethernet2 added");
  await expect(node(page, sw.id)).toHaveAttribute("aria-pressed", "true");
  await expect(detail.getByRole("link", { name: "Open in Changes" })).toHaveAttribute("href", `/changes?deviceId=${sw.id}&range=7d`);
  await expect(detail.getByRole("link", { name: "Open the device page" })).toHaveAttribute("href", `/devices/${sw.id}`);
  await detail.getByRole("link", { name: "Open in Changes" }).click();
  await expect(page).toHaveURL(new RegExp(`/changes\\?deviceId=${sw.id}&range=7d$`));
  await expect(page.locator("main tbody tr").first()).toContainText("chg-sw1");

  // From the keyboard: Enter on a device lists, Close closes.
  await page.goto(`/map?networkId=${sw.networkId}&overlay=changes&since=7d`);
  await node(page, sw.id).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "Changes to chg-sw1.example.com" })).toBeVisible();
  await page.getByRole("region", { name: "Changes to chg-sw1.example.com" }).getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("region", { name: "Changes to chg-sw1.example.com" })).toHaveCount(0);

  // The Ageing network's last scan removed age-sw1: a ghost under the map, dashed, with a minus.
  const ageing = await networkId(client, "Ageing");
  await page.goto(`/map?networkId=${ageing}&overlay=changes`);
  const ghost = page.locator('svg.map .map-node[data-overlay="removed"]');
  await expect(ghost).toHaveCount(1);
  await expect(ghost.locator(".map-name")).toHaveText("age-sw1.example.com");
  await expect(ghost.locator(".map-note")).toHaveText("removed");
  await expect(ghost.locator(".map-ov-badge text")).toHaveText("−");
  await expect(ghost.locator(".map-halo")).toHaveCSS("stroke-dasharray", /4(px)?,? 4(px)?/);
  await expect(page.locator("svg.map .map-band", { hasText: "Removed" })).toHaveCount(1);
  // It is a name, not a device to open.
  await expect(ghost).not.toHaveAttribute("tabindex", "0");
  await expect(page.locator(".map-summary")).toContainText("1 removed");
});

test("M14 the Crypto overlay colours each device by its worst finding, says which no crypto scan read, and a click lists its findings", async ({ page }) => {
  const client = api(page.request);
  const core1 = await deviceId(client, "core1");
  const overlay = (await client.get(`/topology?networkIds=${core1.networkId}&overlay=crypto`)).body.overlay as { devices: CryptoDevice[] };
  const byId = new Map(overlay.devices.map((item) => [item.deviceId, item]));
  expect(byId.get(core1.id)?.endpoints, "a crypto scan read core1").toBeGreaterThan(0);

  await page.goto(`/map?networkId=${core1.networkId}&overlay=crypto`);
  await expect(page.getByRole("group", { name: "Overlay" }).getByRole("button", { name: "Crypto" })).toHaveAttribute("aria-pressed", "true");
  const drawn = page.locator("svg.map .map-node[data-device-id]");
  await expect(drawn.first()).toBeVisible();
  let unscanned = 0;
  const own = new Set(((await client.get(`/topology?networkIds=${core1.networkId}`)).body.devices as { id: number }[]).map((device) => device.id));
  for (const item of await drawn.all()) {
    const id = Number(await item.getAttribute("data-device-id"));
    if (!own.has(id)) continue; // a device of another network, at the edge
    const mark = cryptoMark(byId.get(id));
    await expect(item, `device ${id}`).toHaveAttribute("data-overlay", mark);
    const badge = { critical: "C", high: "H", medium: "M", low: "L", clean: "✓", unscanned: "?" }[mark];
    await expect(item.locator(".map-ov-badge text")).toHaveText(badge);
    await expect(item.locator(".map-pq")).toHaveCount(byId.get(id)?.postQuantumReady ? 1 : 0);
    if (mark === "unscanned") unscanned += 1;
  }
  await expect(page.locator(".map-summary")).toContainText(`${unscanned} not scanned`);
  await expect(page.getByRole("list", { name: "Crypto legend" }).locator("li")).toHaveText([/^C Critical finding$/, /^H High$/, /^M Medium$/, /^L Low$/, /^✓ Scanned, no findings$/, /^\? Not crypto scanned$/, /^PQ Post-quantum ready$/]);

  await node(page, core1.id).click();
  const detail = page.getByRole("region", { name: `Crypto findings of ${core1.name}` });
  await expect(detail).toBeVisible();
  const findings = (await client.get(`/crypto/findings?deviceId=${core1.id}&pageSize=20`)).body as { items: { title: string }[] };
  await expect(detail.locator(".map-detail-list li")).toHaveCount(findings.items.length);
  if (findings.items.length) await expect(detail.locator(".map-detail-list li").first()).toContainText(findings.items[0]!.title);
  await expect(detail).toContainText(/endpoints? a crypto scan read/);
  await expect(detail.getByRole("link", { name: "Open in the crypto inventory" })).toHaveAttribute("href", `/crypto?tab=findings&deviceId=${core1.id}`);

  // dist2 had no crypto scan: what discovery knows (SNMP v2c) still counts, and the panel says so.
  const dist2 = await deviceId(client, "dist2");
  await node(page, dist2.id).click();
  const other = page.getByRole("region", { name: `Crypto findings of ${dist2.name}` });
  await expect(other).toContainText("No crypto scan has read it.");
  await expect(node(page, dist2.id).locator("title")).toContainText("known from discovery, no crypto scan");
});

test("M15 each overlay's legend and marks keep their contrast in the light and the dark theme", async ({ page }) => {
  const client = api(page.request);
  const core1 = await deviceId(client, "core1");
  await page.goto("/map");
  for (const theme of ["light", "dark"]) {
    for (const kind of ["changes", "crypto"]) {
      // The theme as the app keeps it, so nothing puts it back.
      await page.evaluate((value) => localStorage.setItem("nerdpoll.appearance", value), theme);
      await page.goto(`/map?networkId=${core1.networkId}&overlay=${kind}&since=7d`);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      const key = page.getByRole("list", { name: kind === "changes" ? "Changes legend" : "Crypto legend" });
      await expect(key).toBeVisible();
      for (const item of await key.locator("li").all()) expect(await contrast(item), `${theme} ${kind} legend text`).toBeGreaterThanOrEqual(4.5);
      for (const badge of await key.locator(".map-key, .map-key-pq").all()) {
        if (!(await badge.textContent())?.trim()) continue;
        expect(await contrast(badge), `${theme} ${kind} key ${await badge.textContent()}`).toBeGreaterThanOrEqual(3);
      }
      // The map's own badges: the sign against its disc.
      for (const badge of (await page.locator("svg.map .map-ov-badge").all()).slice(0, 6)) {
        const [ink, disc] = await badge.evaluate((group) => [getComputedStyle(group.querySelector("text")!).fill, getComputedStyle(group.querySelector("circle")!).fill]);
        expect(ink, `${theme} ${kind} badge`).not.toBe(disc);
      }
    }
  }
  await page.evaluate(() => localStorage.removeItem("nerdpoll.appearance"));
});

test("M16 Tables gains the overlay's column and lists lost links and removed devices; Download SVG keeps the overlay and draws its legend", async ({ page }) => {
  const client = api(page.request);
  const sw = await deviceId(client, "chg-sw1");
  await page.goto(`/map?networkId=${sw.networkId}&overlay=changes&since=7d&view=tables`);
  const devices = page.getByRole("table", { name: "Devices on the map" });
  await expect(devices.locator("thead th")).toHaveText(["Name", "Role", "Site", "Status", "Change"]);
  await expect(devices.locator("tbody tr", { hasText: "chg-sw1" }).locator("td").last()).toHaveText(/^new, \d+ changes$/);
  await expect(page.getByRole("table", { name: "Links on the map" }).locator("thead th").last()).toHaveText("Change");

  const ageing = await networkId(client, "Ageing");
  await page.goto(`/map?networkId=${ageing}&overlay=changes&view=tables`);
  await expect(page.getByRole("table", { name: "Devices on the map" }).locator("tbody tr", { hasText: "age-sw1" }).locator("td").last()).toContainText("removed");

  const core1 = await deviceId(client, "core1");
  await page.goto(`/map?networkId=${core1.networkId}&overlay=crypto&view=tables`);
  await expect(page.getByRole("table", { name: "Devices on the map" }).locator("thead th").last()).toHaveText("Crypto");
  await expect(page.getByRole("table", { name: "Devices on the map" }).locator("tbody tr", { hasText: "core1" }).locator("td").last()).toContainText(/worst finding|no crypto findings/);

  // The file keeps the marks and carries its own legend, the overlay's first.
  await page.goto(`/map?networkId=${sw.networkId}&overlay=changes&since=7d`);
  await expect(node(page, sw.id)).toHaveAttribute("data-overlay", "new");
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download SVG" }).click()]);
  expect(download.suggestedFilename()).toBe("nerdpoll-map-changes-changes-last-7-days.svg");
  const text = await (await download.createReadStream()).toArray().then((chunks) => Buffer.concat(chunks).toString("utf8"));
  expect(text).toContain("<title>NerdPoll map: Changes, changes last 7 days</title>");
  expect(text).toContain('data-overlay="new"');
  expect(text).toContain("Legend: changes overlay first");
  expect(text).toContain("New: found or moved in");
  expect(text).toContain("Link lost: dotted, where it was");
  expect(text).toContain("Unreachable");
  expect(text).toContain(".ov-new .map-halo");
  expect(text).not.toMatch(/<script|href=|tabindex|on[a-z]+="/i);
  const image = await page.evaluate(async (svg) => {
    const element = new Image();
    element.src = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`;
    await element.decode();
    return { width: element.naturalWidth, height: element.naturalHeight };
  }, text);
  expect(image.height).toBeGreaterThan(200);
});
