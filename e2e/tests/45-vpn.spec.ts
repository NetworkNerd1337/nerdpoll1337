// VPNs checked from both ends (#136). The lab's AWS VPN (core-tgw,
// vpn-0a1b2c3d4e5f60001) has two tunnels to the customer gateway 203.0.113.46:
// tunnel 1 configured for IKEv2 only (AES-GCM-16-256, SHA2-384, ECP-384), and
// tunnel 2 on AWS's defaults. Google Cloud's HA VPN tunnel-0 ends there too
// (IKEv2). The gateway at 203.0.113.46 (wan-rtr1, polled in the WAN network) is
// an IKE responder behind the crypto probe's seam that answers IKEv1 only, with
// AES-CBC-128 or 3DES, SHA-1, and MODP-1024 (server/test/cryptoLab.ts). The WAN,
// AWS, Azure, and GCP networks were scanned by the files before this. These rows
// make `VPN check` (203.0.113.46, crypto scans with UDP), raise the crypto scan
// rate, then put it back and delete `VPN check`, so the files after these see
// the inventory as it was.
import type { Page } from "@playwright/test";
import { api, ensureNetwork, ensureV2c, expect, test, type Api } from "./lab.js";

test.describe.configure({ mode: "serial" });

const VPN = "vpn-0a1b2c3d4e5f60001";
const DEFAULT_LIMITS = { cryptoConnectionsPerSecond: 20, cryptoMaxInFlight: 16, cryptoPerHost: 2, cryptoTimeoutMs: 3000 };
let networkId = 0;

async function deviceId(client: Api, name: string): Promise<number> {
  const found = (await client.get(`/devices?search=${encodeURIComponent(name)}`)).body.items.find((item: { name: string }) => item.name === name);
  expect(found, `${name} is in the inventory`).toBeTruthy();
  return found.id;
}

async function cryptoScan(client: Api): Promise<void> {
  const started = await client.post(`/networks/${networkId}/crypto-scan`, { scope: "all" });
  expect(started.status, JSON.stringify(started.body)).toBe(202);
  const end = Date.now() + 60_000;
  for (;;) {
    const { scan } = (await client.get(`/crypto/scans/${started.body.scan.id}`)).body;
    if (scan.status !== "queued" && scan.status !== "running") {
      expect(scan.status).toBe("completed");
      return;
    }
    if (Date.now() > end) throw new Error(`crypto scan ${scan.id} still ${scan.status}`);
    await new Promise((done) => setTimeout(done, 300));
  }
}

function tunnelRow(page: Page, name: string) {
  return page.locator("table.tunnel-table > tbody > tr:not(.tunnel-detail-row)", { hasText: name });
}

test.beforeAll(async ({ browser }) => {
  const admin = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(admin.request);
  expect((await client.put("/settings", { cryptoConnectionsPerSecond: 500, cryptoMaxInFlight: 64, cryptoPerHost: 8, cryptoTimeoutMs: 1500 })).status).toBe(200);
  networkId = await ensureNetwork(client, "VPN check", { site: "WAN", targets: "203.0.113.46", snmpCredentialIds: [await ensureV2c(client)], cryptoAllowed: true, cryptoUdp: true });
  await admin.close();
});

test.afterAll(async ({ browser }) => {
  const admin = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(admin.request);
  await client.put("/settings", DEFAULT_LIMITS);
  if (networkId) await client.del(`/networks/${networkId}`);
  await admin.close();
});

test("K62 Cloud tunnels on the VPN (IKE) tab compares each cloud tunnel's IKE policy with the gateway at its peer address: not scanned until a crypto scan reads it, then what the two ends share", async ({ page }) => {
  const client = api(page.request);
  await page.goto("/crypto?tab=ike");
  const views = page.getByRole("group", { name: "VPN view" });
  await expect(views.getByRole("button", { name: "Gateways" })).toHaveAttribute("aria-pressed", "true");
  await views.getByRole("button", { name: "Cloud tunnels" }).click();
  await expect(page).toHaveURL(/view=tunnels/);
  await expect(page.locator(".ike-view-switch")).toContainText("Each cloud IPsec tunnel against the gateway at its peer address");
  await expect(page.locator(".crypto-filter-note")).toContainText("never its key");

  // Before any crypto scan reads 203.0.113.46, nothing is compared, and nothing is a finding.
  const one = tunnelRow(page, `${VPN} tunnel 1`);
  await expect(one.locator(".pill")).toHaveText("Gateway not scanned");
  await expect(one).toContainText("203.0.113.46");
  await expect(one.getByRole("link", { name: "wan-rtr1" })).toBeVisible();
  await expect(one).toContainText("AWS · AWS prod");
  await one.getByRole("button", { name: `Compare both ends of ${VPN} tunnel 1` }).click();
  const detail = page.locator(".tunnel-detail-row");
  await expect(detail.getByRole("region", { name: `Cloud side of ${VPN} tunnel 1` })).toContainText("Configured");
  await expect(detail.getByRole("region", { name: `Gateway of ${VPN} tunnel 1` })).toContainText(
    "No crypto scan has read IKE at this address. Add 203.0.113.46 to a network's targets, tick Also probe UDP in its crypto settings, and run a crypto scan of every target address.",
  );
  await page.getByRole("combobox", { name: "Tunnel match" }).selectOption("findings");
  await expect(page.getByText("No cloud tunnel matches the filters.")).toBeVisible();
  await page.getByRole("combobox", { name: "Tunnel match" }).selectOption("");

  await cryptoScan(client);
  await page.reload();

  // Tunnel 1 asks for IKEv2 only; the gateway answers IKEv1 only.
  await expect(one.locator(".severity")).toHaveText("High");
  await expect(one).toContainText("no common IKE version · gateway takes weaker than the cloud needs");
  await one.getByRole("button", { name: `Compare both ends of ${VPN} tunnel 1` }).click();
  const cloud = detail.getByRole("region", { name: `Cloud side of ${VPN} tunnel 1` });
  await expect(cloud.locator(".tunnel-facts")).toContainText("IKEv2");
  await expect(cloud).toContainText("AES-GCM-16-256");
  await expect(cloud).toContainText("SHA2-384");
  await expect(cloud).toContainText("ECP-384 (20)");
  const gateway = detail.getByRole("region", { name: `Gateway of ${VPN} tunnel 1` });
  await expect(gateway.getByRole("button", { name: "203.0.113.46:500/udp" })).toBeVisible();
  await expect(gateway).toContainText("in VPN check");
  await expect(gateway.locator(".crypto-version")).toHaveText(["IKEv1"]);
  await expect(gateway.getByRole("link", { name: "wan-rtr1" })).toBeVisible();
  const common = detail.getByRole("region", { name: `In common on ${VPN} tunnel 1` });
  await expect(common).toContainText("No proposal both ends take.");
  await expect(common).toContainText("Post-quantum (ML-KEM): cloud does not, gateway does not.");
  await expect(common.locator(".tunnel-findings li")).toHaveCount(3);
  await expect(common.locator(".tunnel-findings li").first()).toContainText("VPN: no common IKE version");
  await expect(common.locator(".tunnel-findings li").first()).toContainText("the cloud allows IKEv2; the gateway answered IKEv1");

  // The gateway's endpoint opens its details, and closing them comes back here.
  await gateway.getByRole("button", { name: "203.0.113.46:500/udp" }).click();
  const endpoint = page.getByRole("dialog", { name: /203\.0\.113\.46:500/ });
  await expect(endpoint).toContainText("IKEv1");
  await endpoint.getByRole("button", { name: "Close" }).click();
  await expect(common).toBeVisible();

  // Tunnel 2 sets nothing: AWS's defaults stand in, and they share IKEv1 with the gateway.
  const two = tunnelRow(page, `${VPN} tunnel 2`);
  await two.getByRole("button", { name: `Compare both ends of ${VPN} tunnel 2` }).click();
  await expect(detail.getByRole("region", { name: `Cloud side of ${VPN} tunnel 2` })).toContainText("AWS defaults");
  const shared = detail.getByRole("region", { name: `In common on ${VPN} tunnel 2` });
  // SHA-1 and MODP-1024 are weak (RFC 8247): in red, and read out as weak.
  await expect(shared.locator(".chips .pill")).toHaveText(["IKEv1", "AES-CBC-128", "SHA1 (weak)", "MODP-1024 (2) (weak)"]);
  await expect(shared.locator(".chips .pill.pill-bad")).toHaveText(["IKEv1", "SHA1 (weak)", "MODP-1024 (2) (weak)"]);
  await expect(shared.locator(".tunnel-findings li").first()).toContainText("VPN: weak proposal in common");
  await expect(two.locator(".severity")).toHaveText("High");

  // The match filter and the search.
  const counts = (await client.get("/crypto/tunnels")).body.counts;
  expect(counts.matched).toBe(3);
  await page.getByRole("combobox", { name: "Tunnel match" }).selectOption("not_scanned");
  await expect(page.locator("table.tunnel-table > tbody > tr .pill-warn")).toHaveCount(counts.notScanned);
  await page.getByRole("combobox", { name: "Tunnel match" }).selectOption("findings");
  await expect(page.locator("table.tunnel-table > tbody > tr:not(.tunnel-detail-row)")).toHaveCount(3);
  await expect(tunnelRow(page, "tunnel-0")).toContainText("ha-vpn-central");
  const search = page.getByRole("searchbox", { name: "Search cloud tunnels" });
  await search.fill("tunnel 2");
  await search.press("Enter");
  await expect(page.locator("table.tunnel-table > tbody > tr:not(.tunnel-detail-row)")).toHaveCount(1);
  await expect(page).toHaveURL(/q=tunnel\+2|q=tunnel%202/);
});

test("K63 a tunnel finding is in Findings and opens its tunnel, and the cloud gateway's and the polled router's pages list their tunnels checked from both ends", async ({ page }) => {
  const client = api(page.request);
  await page.goto("/crypto?tab=findings&rule=vpn-version-mismatch");
  const row = page.locator("main tbody tr", { hasText: `core-tgw ${VPN} tunnel 1 to 203.0.113.46` });
  await expect(row.locator(".severity")).toHaveText("High");
  await expect(row).toContainText("Cloud VPN tunnel · AWS");
  await row.getByRole("button", { name: `core-tgw ${VPN} tunnel 1 to 203.0.113.46` }).click();
  await expect(page).toHaveURL(/tab=ike/);
  await expect(page).toHaveURL(/view=tunnels/);
  await expect(page.locator("table.tunnel-table > tbody > tr:not(.tunnel-detail-row)")).toHaveCount(1);
  await expect(tunnelRow(page, `${VPN} tunnel 1`)).toBeVisible();

  for (const name of ["core-tgw", "wan-rtr1.example.com"]) {
    await page.goto(`/devices/${await deviceId(client, name)}`);
    const card = page.locator("section.card", { has: page.locator("h2", { hasText: "VPN tunnels, checked from both ends" }) });
    await expect(card).toContainText("What the cloud side of each tunnel asks for in IKE, against what the gateway takes.");
    await expect(tunnelRow(page, `${VPN} tunnel 1`).locator(".severity")).toHaveText("High");
    await expect(tunnelRow(page, `${VPN} tunnel 2`)).toBeVisible();
  }
  // A device with no cloud tunnel has no such card.
  await page.goto(`/devices/${await deviceId(client, "core1.example.com")}`);
  await expect(page.locator("h2", { hasText: "Cryptography" })).toBeVisible();
  await expect(page.locator("h2", { hasText: "VPN tunnels, checked from both ends" })).toHaveCount(0);
});
