// The Map (#76): every network drawn together, after the WAN, branch, AWS,
// Azure, and GCP scans and the hybrid links of the files before this one. The
// counts come from the same topology export the page draws from.
import { api, expect, joins, test, type Api } from "./lab.js";

test.describe.configure({ mode: "serial" });

type Topology = {
  networks: { id: number; name: string }[];
  devices: { id: number; name: string; staleSince: string | null }[];
  links: { kind: string; inferred: boolean; a: { deviceId: number }; b: { deviceId: number | null; external: unknown } }[];
};

async function everything(client: Api): Promise<Topology> {
  const networks = (await client.get("/networks")).body.items as { id: number }[];
  const answer = await client.get(`/topology?networkIds=${networks.map((network) => network.id).join(",")}`);
  expect(answer.status).toBe(200);
  return answer.body as Topology;
}

const named = (topology: Topology, name: string) => topology.devices.find((device) => device.name === name)!;

test("M6 the Map draws every network together: each device once, each link once, hybrid links between the WAN and the clouds, in layers", async ({ page }) => {
  const topology = await everything(api(page.request));
  expect(topology.networks.length).toBeGreaterThan(3);
  await page.goto("/map");
  await expect(page.locator("main h1")).toHaveText("Map");
  await expect(page.locator("main .empty", { hasText: /^Loading/ })).toHaveCount(0);
  const map = page.locator("svg.map");
  await expect(map).toBeVisible();
  // Each device of every network, and each link the topology lists, once.
  await expect(map.locator(".map-node[data-device-id]:not(.map-neighbor)")).toHaveCount(topology.devices.length);
  await expect(map.locator(".map-link")).toHaveCount(topology.links.length);
  await expect(page.locator(".map-summary")).toContainText(`All networks: ${topology.devices.length} devices`);
  await expect(page.locator(".map-summary")).toContainText(`${topology.links.length} links`);
  // The view-only note points at NerdGram.
  await expect(page.locator(".page-head").getByRole("link", { name: "Sending diagrams to NerdGram" })).toHaveAttribute("href", /docs\/nerdgram\.md$/);

  // A hybrid link joins the WAN router and the AWS transit gateway, drawn as cloud links.
  const wan = named(topology, "wan-rtr1.example.com");
  const tgw = named(topology, "core-tgw");
  const hybrid = topology.links.filter((link) => link.kind === "cloud" && [link.a.deviceId, link.b.deviceId].includes(wan.id) && [link.a.deviceId, link.b.deviceId].includes(tgw.id));
  expect(hybrid.length).toBeGreaterThan(0);
  const titles = await map.locator(".map-link[data-kind=cloud] > title").allTextContents();
  expect(titles.filter((title) => joins(title, "wan-rtr1.example.com", "core-tgw")).length).toBe(hybrid.length);

  // Layers: the cloud gateway is above the WAN router, which is above an access switch.
  const y = async (name: string) => {
    const transform = (await map.locator(`.map-node[data-device-id="${named(topology, name).id}"]`).getAttribute("transform")) ?? "";
    return Number(/translate\(\S+ (\S+)\)/.exec(transform)?.[1]);
  };
  expect(await y("core-tgw")).toBeLessThan(await y("wan-rtr1.example.com"));
  await expect(map.locator(".map-band").first()).toHaveText("Cloud and WAN");
  // Groups of linked devices stack onto shelves, each naming its own layers.
  expect(await map.locator(".map-band", { hasText: "Core" }).count()).toBeGreaterThan(0);
  // The legend says what each mark means, in words as well as colour.
  await expect(page.locator(".map-legend")).toContainText("Unreachable");
  await expect(page.locator(".map-legend")).toContainText("Inferred: routing neighbors, or shared subnet");
});

test("M7 inferred links are dashed and the rest solid, and a port-channel is one thick line", async ({ page }) => {
  const topology = await everything(api(page.request));
  const inferred = topology.links.filter((link) => link.inferred).length;
  expect(inferred).toBeGreaterThan(0);
  await page.goto("/map");
  const map = page.locator("svg.map");
  await expect(map.locator(".map-link")).toHaveCount(topology.links.length);
  const dashes = await map.locator(".map-link").evaluateAll((groups) =>
    groups.map((group) => ({
      kind: group.getAttribute("data-kind"),
      dashed: getComputedStyle(group.querySelector(".map-link-line")!).strokeDasharray !== "none",
      width: getComputedStyle(group.querySelector(".map-link-line")!).strokeWidth,
      title: group.querySelector("title")?.textContent ?? "",
    })),
  );
  for (const line of dashes) expect(line.dashed, `${line.kind}: ${line.title}`).toBe(["ospf", "bgp", "subnet"].includes(line.kind ?? ""));
  expect(dashes.filter((line) => line.dashed)).toHaveLength(inferred);
  expect(await page.locator(".map-summary").textContent()).toContain(`(${inferred} inferred, dashed)`);
  // dist1 and dist2's port-channel: one line, thicker, its title naming both ends and its members.
  const bundle = dashes.filter((line) => line.title.includes("Port-Channel2000") && line.title.includes("port-channel of 2"));
  expect(bundle).toHaveLength(1);
  expect(parseFloat(bundle[0]!.width)).toBeGreaterThan(2);
  expect(bundle[0]!.title).toMatch(/dist1\.example\.com Port-Channel2000 to dist2\.example\.com Port-Channel2000|dist2\.example\.com Port-Channel2000 to dist1\.example\.com Port-Channel2000/);
});

test("M22 choosing another network leaves nothing of the drawing before: each layer's name once, in its place", async ({ page }) => {
  const networks = (await everything(api(page.request))).networks;
  const bands = page.locator("svg.map .map-band");
  const drawn = () => bands.evaluateAll((all) => all.map((band) => `${band.textContent} ${band.getAttribute("y") ?? band.getAttribute("transform")}`).sort());
  const hq = networks.find((network) => network.name === "HQ devices")!;
  await page.goto(`/map?networkId=${hq.id}`);
  await expect(page.locator(".map-summary")).toContainText("HQ devices:");
  const alone = await drawn();
  expect(alone.length).toBeGreaterThan(1);

  await page.goto("/map");
  await expect(page.locator(".map-summary")).toContainText("All networks:");
  expect((await drawn()).length).toBeGreaterThan(alone.length);
  await page.getByLabel("Network", { exact: true }).selectOption({ label: "HQ devices" });
  await expect(page.locator(".map-summary")).toContainText("HQ devices:");
  await expect.poll(drawn).toEqual(alone);
});

test("M8 a click on a device opens its page; a neighbor NerdPoll did not poll opens nothing", async ({ page }) => {
  const topology = await everything(api(page.request));
  await page.goto("/map");
  const map = page.locator("svg.map");
  const core = named(topology, "core1.example.com");
  const node = map.locator(`.map-node[data-device-id="${core.id}"]`);
  await expect(node.locator("> title")).toContainText("core1.example.com: ");
  await node.click();
  await expect(page).toHaveURL(new RegExp(`/devices/${core.id}$`));
  await expect(page.locator("h1")).toHaveText("core1.example.com");
  await page.goBack();
  const neighbor = map.locator(".map-node.map-neighbor:not([data-device-id])").first();
  await expect(neighbor).toBeVisible();
  await neighbor.click();
  await expect(page).toHaveURL(/\/map$/);
});

test("M9 Download SVG gives a file of the whole map that stands alone", async ({ page }) => {
  const topology = await everything(api(page.request));
  await page.goto("/map");
  await expect(page.locator("svg.map .map-node").first()).toBeVisible();
  // Zoomed in, the file is still the whole map.
  await page.getByRole("button", { name: "Zoom in" }).click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download SVG" }).click()]);
  expect(download.suggestedFilename()).toBe("nerdpoll-map-all-networks.svg");
  const text = await (await download.createReadStream()).toArray().then((chunks) => Buffer.concat(chunks).toString("utf8"));
  expect(text.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<svg')).toBe(true);
  expect(text).toContain('xmlns="http://www.w3.org/2000/svg"');
  expect(text).toContain("<title>NerdPoll map: all networks</title>");
  expect(text).toContain("stroke-dasharray");
  const viewBox = /<svg[^>]* viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(text);
  expect(viewBox, "the file shows the whole map").not.toBeNull();
  for (const device of topology.devices.slice(0, 20)) expect(text, device.name).toContain(`data-device-id="${device.id}"`);
  // Nothing in it runs or loads anything, and the page's focus handles are gone.
  expect(text).not.toMatch(/<script|href=|tabindex|on[a-z]+="/i);
  // It opens as an image.
  const image = await page.evaluate(async (svg) => {
    const element = new Image();
    element.src = `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svg)))}`;
    await element.decode();
    return { width: element.naturalWidth, height: element.naturalHeight };
  }, text);
  expect(image.width).toBeGreaterThan(300);
  expect(image.height).toBeGreaterThan(200);
});

test("M10 over 500 devices the Map asks for one network or a site, and draws a site that fits", async ({ page }) => {
  // A synthetic document of 520 devices: 420 at North, 100 at South, each South device linked to the next.
  const devices = Array.from({ length: 520 }, (_, index) => ({
    id: 90_000 + index,
    networkId: 1,
    name: `big${index}.example.com`,
    role: index % 10 === 0 ? "router" : "switch",
    site: index < 420 ? "North" : "South",
    status: "up",
    polledVia: "snmp",
    staleSince: null,
  }));
  const links = devices.slice(420, 519).map((device, index) => ({
    kind: "lldp",
    inferred: false,
    label: "",
    a: { deviceId: device.id, interface: "Ethernet1" },
    b: { deviceId: devices[421 + index]!.id, interface: "Ethernet2", external: null },
    members: [],
  }));
  await page.route(
    (url) => url.pathname === "/api/topology",
    (route) => route.fulfill({ json: { format: "nerdpoll.topology", schemaVersion: 1, networks: [{ id: 1, name: "Big", kind: "devices" }], devices, interfaces: [], links, routingPeers: [], vlans: [], leftOutStale: 0 } }),
  );
  await page.goto("/map");
  await expect(page.locator("main .empty")).toHaveText("That is 520 devices, more than the 500 the map draws at once. Choose one network or a site to see it here, or see every device on Devices.");
  await expect(page.locator("svg.map")).toHaveCount(0);
  await expect(page.locator("main .empty").getByRole("link", { name: "Devices" })).toHaveAttribute("href", "/devices");
  await page.getByLabel("Site").selectOption("South");
  await expect(page.locator("svg.map .map-node")).toHaveCount(100);
  await expect(page.locator("svg.map .map-link")).toHaveCount(99);
  await expect(page).toHaveURL(/site=South/);
  await page.unrouteAll({ behavior: "wait" });
});

test("M11 the Map works from the keyboard: filters, the stale switch, moving and zooming, opening a device, and the tables", async ({ page }) => {
  const topology = await everything(api(page.request));
  await page.goto("/map");
  const map = page.locator("svg.map");
  await expect(map.locator(".map-node").first()).toBeVisible();

  // Show stale devices: off asks the server to leave them out.
  const stale = page.getByLabel("Show stale devices");
  await expect(stale).toBeChecked();
  await stale.focus();
  const [asked] = await Promise.all([page.waitForRequest((request) => request.url().includes("/api/topology") && request.url().includes("omitStale=true")), page.keyboard.press("Space")]);
  expect(asked.url()).toContain("omitStale=true");
  await expect(stale).not.toBeChecked();
  await expect(page).toHaveURL(/stale=hide/);
  // Back on: wait for the whole topology before moving the map, since a new topology is fitted afresh.
  await Promise.all([page.waitForResponse((response) => response.url().includes("/api/topology") && !response.url().includes("omitStale=true")), page.keyboard.press("Space")]);
  await expect(stale).toBeChecked();
  await expect(page.locator(".map-summary")).toContainText(`${topology.devices.length} devices`);

  // The drawing takes the focus; the arrow keys move it, + and - zoom, 0 fits it again.
  await map.focus();
  await expect(map).toBeFocused();
  const box = () => map.getAttribute("viewBox");
  const whole = await box();
  await page.keyboard.press("+");
  const zoomed = await box();
  expect(zoomed).not.toBe(whole);
  expect(Number(zoomed!.split(" ")[2])).toBeLessThan(Number(whole!.split(" ")[2]));
  await page.keyboard.press("ArrowRight");
  expect(Number((await box())!.split(" ")[0])).toBeGreaterThan(Number(zoomed!.split(" ")[0]));
  await page.keyboard.press("0");
  expect(await box()).toBe(whole);
  await page.getByRole("button", { name: "Zoom out" }).click();
  await page.getByRole("button", { name: "Fit to screen" }).click();
  expect(await box()).toBe(whole);

  // Tab from the drawing reaches a device; Enter opens it.
  await map.focus();
  await page.keyboard.press("Tab");
  const focused = page.locator(".map-node:focus");
  await expect(focused).toHaveCount(1);
  const id = await focused.getAttribute("data-device-id");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/devices/${id}$`));
  await page.goBack();

  // The text alternative: the same devices and links as tables, one key press away.
  await page.getByRole("button", { name: "Tables" }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/view=tables/);
  const rows = page.getByRole("table", { name: "Devices on the map" }).locator("tbody tr");
  // Each table pages; 100 a page shows every row here.
  await expect(page.getByRole("navigation", { name: "Device pages" }).locator(".pager-count")).toHaveText(/^1–10 of \d+$/);
  await page.getByRole("navigation", { name: "Device pages" }).getByLabel("Per page").selectOption("100");
  if (topology.links.length > 10) await page.getByRole("navigation", { name: "Link pages" }).getByLabel("Per page").selectOption("100");
  await expect(rows.filter({ has: page.locator(".pill") })).toHaveCount(topology.devices.length);
  await expect(page.getByRole("table", { name: "Links on the map" }).locator("tbody tr")).toHaveCount(topology.links.length);
  await expect(page.getByRole("table", { name: "Links on the map" }).locator("tbody tr", { hasText: "Dashed (inferred)" })).toHaveCount(topology.links.filter((link) => link.inferred).length);
  await page.getByRole("table", { name: "Devices on the map" }).getByRole("link", { name: "core1.example.com" }).click();
  await expect(page.locator("h1")).toHaveText("core1.example.com");

  // Two filters changed at once, the second before the first has rendered: the address keeps both.
  await page.goto("/map");
  await expect(stale).toBeChecked();
  await stale.evaluate((input: HTMLInputElement) => {
    input.click();
    [...document.querySelectorAll("button")].find((button) => button.textContent === "Tables")?.click();
  });
  await expect(page).toHaveURL(/view=tables/);
  await expect(page).toHaveURL(/stale=hide/);
  await expect(stale).not.toBeChecked();
});
