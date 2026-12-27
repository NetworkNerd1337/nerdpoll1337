// IP and VLAN plans checked against what is in use (#130): after a sync, NerdPoll reads the IP and
// VLAN plans the diagram links in NerdGram, or the connection names, and compares them with the
// addresses, VRFs, VLANs, and hosts it found. Nothing is written to NerdGram. Diagrams and each
// device page show where they differ.
// This file adds its own network and connection, and deletes both at the end.
import type { Page } from "@playwright/test";
import { NERDGRAM_TOKEN, NERDGRAM_URL, answerYes, api, ensureNetwork, ensureV2c, expect, scan, test, openSettings } from "./lab.js";

test.describe.configure({ mode: "serial" });

const CONNECTION = "Plans NerdGram";
const NETWORK = "Plan site";
const PATH = `Plans/${NETWORK}.mmd`;
const PLAN = "Plans/Plan site.ipplan.json";

const connections = (page: Page) => page.locator("section", { has: page.locator("h2", { hasText: "NerdGram connections" }) });

/** The plan in the lab's NerdGram, with VLAN 200 named `users`. */
const plan = (page: Page, users: string) =>
  page.request.post(`${NERDGRAM_URL}/lab/nerdgram/ipplan`, {
    data: {
      path: PLAN,
      plan: {
        name: "Plan site addressing",
        subnets: [
          { id: "mgmt", prefix: "203.0.113.48/28", name: "Management", vlan: "100", vrf: "", gateway: "203.0.113.49", status: "Active" },
          { id: "users", prefix: "192.0.2.192/26", name: "Users", vlan: "200", vrf: "", gateway: "192.0.2.193", status: "Active" },
          { id: "users6", prefix: "2001:db8:200::/64", name: "Users v6", vlan: "200", vrf: "", gateway: "2001:db8:200::1", status: "Active" },
          { id: "printers", prefix: "192.0.2.224/27", name: "Printers", vlan: "", vrf: "", gateway: "", status: "Active" },
          { id: "later", prefix: "203.0.113.224/28", name: "Next year", vlan: "", vrf: "", gateway: "", status: "Planned" },
        ],
        vlans: [
          { id: "v100", vlanId: "100", name: "MGMT", status: "Active" },
          { id: "v200", vlanId: "200", name: users, status: "Active" },
          { id: "v300", vlanId: "300", name: "CAMERAS", status: "Active" },
          { id: "v400", vlanId: "400", name: "LATER", status: "Reserved" },
        ],
        hosts: [],
      },
      linkedFrom: [],
    },
  });

let networkId = 0;

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(context.request);
  networkId = await ensureNetwork(client, NETWORK, { targets: "203.0.113.55", snmpCredentialIds: [await ensureV2c(client)] });
  expect((await scan(client, networkId)).status).toBe("completed");
  const created = await client.post("/nerdgram", {
    name: CONNECTION,
    baseUrl: NERDGRAM_URL,
    allowHttp: true,
    token: NERDGRAM_TOKEN,
    folder: "Plans",
    allNetworks: false,
    networkIds: [networkId],
    autoSync: false,
    baselineKeep: 0,
    tagFacts: [],
    cableCheck: false,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  // Checking IP plans is on for a new connection, with no plan of its own.
  expect(created.body.consumer.planCheck).toBe(true);
  expect(created.body.consumer.ipPlans).toEqual([]);
  await context.close();
});

test("G18 A connection names its IP plans; a sync says how what is in use compared, Diagrams lists each finding by kind with a link to the plan, and Check IP plans now checks again", async ({ page }) => {
  expect((await plan(page, "USERS")).ok()).toBe(true);
  await openSettings(page);
  const card = connections(page);
  const row = card.locator("tbody tr", { hasText: CONNECTION });

  // The form: Check IP plans ticked, and the plans for a diagram that links none, one per line.
  await row.getByRole("button", { name: "Edit" }).click();
  const modal = page.locator(".modal");
  const settings = modal.locator(".plan-settings");
  await expect(settings.locator("legend")).toHaveText("IP and VLAN plans in NerdGram");
  await expect(settings.getByLabel("Check what is in use against NerdGram’s IP and VLAN plans")).toBeChecked();
  await expect(settings).toContainText("NerdPoll only reads the plans: nothing is written to NerdGram.");
  const plans = settings.getByRole("textbox", { name: /^IP plans/ });
  await expect(plans).toHaveValue("");
  await plans.fill(`${PLAN}\n${PLAN}\n`);
  // The textarea sits inside the fieldset's padding, below its hint: nothing overlaps.
  const box = (await settings.boundingBox())!;
  const field = (await plans.boundingBox())!;
  expect(field.x).toBeGreaterThan(box.x + 8);
  expect(field.x + field.width).toBeLessThan(box.x + box.width - 4);
  const hint = (await settings.locator("p.small").boundingBox())!;
  expect(field.y).toBeGreaterThan(hint.y + hint.height);
  await modal.getByRole("button", { name: "Save connection" }).click();
  await expect(modal).toHaveCount(0);
  expect((await api(page.request).get("/nerdgram")).body.items.find((item: { name: string }) => item.name === CONNECTION).ipPlans).toEqual([PLAN]);

  // Sync now: the result says how what is in use compared with the plan.
  await row.getByRole("button", { name: "Sync now" }).click();
  const sent = card.locator("ul li", { hasText: `${NETWORK} →` });
  await expect(sent).toContainText(`${NETWORK} → ${PATH}: Sent 1 device.`);
  await expect(sent).toContainText(`IP plan ${PLAN}: 4 addresses and 4 VLANs compared, 5 differences, 2 planned but not seen.`);

  // Diagrams: an IP plans column, then a section with each finding, by kind.
  await row.getByRole("button", { name: "Diagrams" }).click();
  const diagram = modal.locator("tbody tr", { hasText: NETWORK }).first();
  await expect(modal.locator(".diagrams-table > thead th")).toHaveText(["Diagram", "Last sent", "Last sync", "Baseline", "Checks", "Cabling", "IP plans", ""]);
  await expect(diagram.locator("td").nth(6).locator(".pill")).toHaveText(["5 differences", "2 not seen"]);
  const section = modal.locator("section", { has: page.getByRole("heading", { name: "IP and VLAN plans", exact: true }) });
  await expect(section).toContainText("Nothing is written to NerdGram.");
  const check = section.locator(".cabling-check");
  await expect(check).toHaveCount(1);
  await expect(check.getByRole("heading")).toHaveText(NETWORK);
  await expect(check).toContainText(`against Plan site addressing · ${PLAN}`);
  // An administrator gets the plan's link, which opens NerdGram's editor in a new tab.
  const open = check.getByRole("link", { name: "Open the plan in NerdGram" });
  await expect(open).toHaveAttribute("href", `${NERDGRAM_URL}/tools/ipplans/edit/Plans/Plan%20site.ipplan.json`);
  await expect(open).toHaveAttribute("target", "_blank");
  await expect(check.locator(".cabling-count")).toHaveText(["4 addresses", "4 VLANs", "3 as planned", "5 differences", "2 not seen"]);
  await expect(check.locator("tr.cabling-kind")).toHaveText([
    "1 An address in no planned subnet",
    "2 A gateway that differs from the plan",
    "1 A VLAN the plan does not have",
    "1 A VLAN named otherwise than planned",
    "2 Active in the plan, but not seen",
  ]);
  const findings = check.locator("tr.cabling-finding");
  await expect(findings).toHaveCount(7);
  await expect(findings.nth(0)).toContainText("pl-sw1GigabitEthernet1/0/48");
  await expect(findings.nth(0)).toContainText("198.51.100.249/30");
  await expect(findings.nth(0)).toContainText("Subnets · no row");
  await expect(findings.nth(0)).toContainText("pl-sw1 GigabitEthernet1/0/48: 198.51.100.249/30 is in no subnet of the plan in the global table.");
  await expect(findings.nth(1)).toContainText("In the plan");
  await expect(findings.nth(1)).toContainText("Subnets · mgmt");
  await expect(findings.nth(1)).toContainText("The plan's gateway 203.0.113.49 of 203.0.113.48/28 is on no interface NerdPoll found, though the subnet is in use.");
  await expect(findings.nth(2)).toContainText("pl-sw1 Vlan100: 203.0.113.55 is not the gateway of 203.0.113.48/28. The plan's gateway is 203.0.113.49.");
  await expect(findings.nth(3)).toContainText("VLAN 999");
  await expect(findings.nth(3)).toContainText("VLAN 999 (PARKING) is on pl-sw1 but is not in the plan.");
  await expect(findings.nth(4)).toContainText("VLAN 200 is named STAFF on pl-sw1 and USERS in the plan.");
  await expect(findings.nth(5)).toContainText("VLAN 300 (CAMERAS) is Active in the plan, but no switch NerdPoll read has it.");
  await expect(findings.nth(6)).toContainText("192.0.2.224/27 (Printers) is Active in the plan, but no address NerdPoll found is in it.");
  // A finding about a NerdPoll device links to its page.
  await expect(findings.nth(0).getByRole("link", { name: "pl-sw1" })).toHaveAttribute("href", /\/devices\/\d+$/);

  // In the dark theme the findings keep their contrast, and a difference keeps its red edge.
  const theme = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  const colors = await check.evaluate((item) => ({ ink: getComputedStyle(item).color, background: getComputedStyle(item).backgroundColor }));
  expect(colors.ink).not.toBe(colors.background);
  const edge = await findings.nth(0).locator("td").first().evaluate((cell) => getComputedStyle(cell).borderLeftColor);
  const warnEdge = await findings.nth(5).locator("td").first().evaluate((cell) => getComputedStyle(cell).borderLeftColor);
  expect(edge).not.toBe(warnEdge);
  await page.evaluate((value) => (value ? document.documentElement.setAttribute("data-theme", value) : document.documentElement.removeAttribute("data-theme")), theme);

  // The plan is put right in NerdGram: Check IP plans now checks again, without a sync.
  expect((await plan(page, "Staff")).ok()).toBe(true);
  await section.getByRole("button", { name: "Check IP plans now" }).click();
  await expect(section.locator(".banner-ok")).toHaveText(`${NETWORK}: IP plan ${PLAN}: 4 addresses and 4 VLANs compared, 4 differences, 2 planned but not seen.`);
  await expect(check.locator(".cabling-count")).toHaveText(["4 addresses", "4 VLANs", "4 as planned", "4 differences", "2 not seen"]);
  await expect(diagram.locator("td").nth(6).locator(".pill")).toHaveText(["4 differences", "2 not seen"]);
  await modal.locator(".form-actions").getByRole("button", { name: "Close" }).click();
  await expect(modal).toHaveCount(0);
});

test("G19 A device page lists how its addresses and VLANs differ from the IP and VLAN plan, each finding a padded row of its own", async ({ page }) => {
  const items = (await api(page.request).get("/devices?search=pl-sw1")).body.items as { id: number; name: string }[];
  const device = items.find((item) => item.name === "pl-sw1.example.com")!;
  await page.goto(`/devices/${device.id}`);
  const interfaces = page.locator("section", { has: page.locator("h2", { hasText: "Interfaces (" }) });
  const plans = interfaces.locator(".device-plans");
  await expect(plans.locator(".plans-note")).toContainText("Checked against the IP plan Plan site addressing");
  await expect(plans.locator(".plans-note")).toContainText("3 differences from the plan.");
  const findings = plans.locator(".plan-finding");
  // Only the findings about this device: the plan's own gateway and the unseen rows name no device, and after G18
  // VLAN 200 is named Staff in the plan, which matches STAFF, as names compare without case.
  await expect(findings).toHaveCount(3);
  await expect(findings.locator(".pill")).toHaveText(["Not planned", "Gateway", "VLAN not planned"]);
  await expect(findings.nth(0).locator(".pill")).toHaveClass(/pill-bad/);
  await expect(findings.nth(1)).toContainText("pl-sw1 Vlan100: 203.0.113.55 is not the gateway of 203.0.113.48/28. The plan's gateway is 203.0.113.49.");
  await expect(findings.nth(2)).toContainText("VLAN 999 (PARKING) is on pl-sw1 but is not in the plan.");
  // Each finding is a padded row of its own, in the theme's colors: nothing stacks on the next.
  const first = (await findings.nth(0).boundingBox())!;
  const second = (await findings.nth(1).boundingBox())!;
  expect(second.y).toBeGreaterThanOrEqual(first.y + first.height);
  const padding = await findings.nth(0).evaluate((item) => Number.parseFloat(getComputedStyle(item).paddingLeft));
  expect(padding).toBeGreaterThan(6);

  // An administrator's list links to the plan in NerdGram; the server test shows a viewer's does not.
  const listed = (await api(page.request).get(`/nerdgram/ipplans?deviceId=${device.id}`)).body.items as { planUrl: string | null; findings: unknown[] }[];
  expect(listed[0]!.planUrl).toContain("/tools/ipplans/edit/");
  expect(listed[0]!.findings).toHaveLength(3);

  // Leave the lab as the files after this one expect.
  expect((await page.request.post(`${NERDGRAM_URL}/lab/nerdgram/ipplan`, { data: { path: PLAN } })).ok()).toBe(true);
  await openSettings(page);
  const card = connections(page);
  const row = card.locator("tbody tr", { hasText: CONNECTION });
  await row.getByRole("button", { name: "Delete" }).click();
  await answerYes(page);
  await expect(card.locator(".banner-ok")).toHaveText(`Deleted ${CONNECTION}.`);
  expect((await api(page.request).del(`/networks/${networkId}`)).status).toBeLessThan(300);
});
