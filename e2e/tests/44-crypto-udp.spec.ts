// IKE, DTLS, and QUIC over UDP (#93, #332). VPN edge is four of the lab's addresses
// (server/test/cryptoLab.ts), each with UDP responders on 127.0.0.1 behind the
// crypto probe's seam: fw1 (192.0.2.254), a modern gateway with IKEv2 on 500
// and 4500 that takes ML-KEM-768, DTLS 1.3 and 1.2 on 4433, and HTTP/3 over QUIC on 443; dist1
// (192.0.2.11), a gateway that takes 3DES, SHA-1, and MODP-1024 in IKEv2 and
// still answers IKEv1; access1 (192.0.2.21), an old gateway that answers IKEv1
// only, with DES, MD5, and MODP-768; and access2 (192.0.2.22), a Remote Desktop
// gateway with DTLS 1.2 and 1.0 on 3391 and a self-signed certificate. The rows
// raise the crypto scan rate, then put it back, and delete VPN edge, so the
// rows after these see HQ devices' inventory alone.
import type { Page } from "@playwright/test";
import { api, ensureNetwork, ensureV2c, expect, test } from "./lab.js";

test.describe.configure({ mode: "serial" });

const TARGETS = "192.0.2.11\n192.0.2.21\n192.0.2.22\n192.0.2.254";
const DEFAULT_LIMITS = { cryptoConnectionsPerSecond: 20, cryptoMaxInFlight: 16, cryptoPerHost: 2, cryptoTimeoutMs: 3000 };
let networkId = 0;

test.beforeAll(async ({ browser }) => {
  const admin = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(admin.request);
  expect((await client.put("/settings", { cryptoConnectionsPerSecond: 500, cryptoMaxInFlight: 64, cryptoPerHost: 8, cryptoTimeoutMs: 1500 })).status).toBe(200);
  networkId = await ensureNetwork(client, "VPN edge", { site: "Edge", targets: TARGETS, snmpCredentialIds: [await ensureV2c(client)], cryptoAllowed: true });
  await admin.close();
});

test.afterAll(async ({ browser }) => {
  const admin = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(admin.request);
  await client.put("/settings", DEFAULT_LIMITS);
  if (networkId) await client.del(`/networks/${networkId}`);
  await admin.close();
});

function networkRow(page: Page) {
  return page.locator("main tbody tr", { has: page.locator("strong", { hasText: /^VPN edge$/ }) });
}

test("K46 the network form's UDP option adds IKE, DTLS, and QUIC to its crypto scans, counts their datagrams, and says gateways log them", async ({ page }) => {
  await page.goto("/networks?size=100");
  await networkRow(page).getByRole("button", { name: "Edit" }).click();
  const dialog = page.getByRole("dialog", { name: "Edit VPN edge" });
  const crypto = dialog.locator("fieldset", { has: page.locator("legend", { hasText: "Crypto inventory" }) });
  const udp = crypto.getByRole("checkbox", { name: /^Also probe UDP \(IKEv2 on 500 and 4500, DTLS on 4433, 3391, and 5684, QUIC on 443 and 853\)/ });
  await expect(udp).not.toBeChecked();
  await expect(crypto).toContainText("gateways log each probe as a failed negotiation: tell the people who run them first.");
  const numbers = crypto.getByLabel("Crypto scan estimate").locator(".crypto-plan-numbers");
  await expect(numbers).toContainText("244connections at least");
  await expect(numbers.locator(".udp-count")).toHaveCount(0);

  await udp.check();
  await expect(crypto.locator(".udp-option")).toHaveClass(/selected/);
  // 4 addresses × 155 datagrams, at most: the seven UDP ports.
  await expect(numbers.locator(".udp-count")).toHaveText("620UDP datagrams at most, 7 ports each");
  // 244 connections and 620 datagrams at 500 a second.
  await expect(numbers).toContainText("about 2 sat 500 a second");
  await dialog.getByRole("button", { name: "Save network" }).click();
  await expect(page.locator(".banner-ok")).toHaveText("Saved VPN edge.");
  expect((await api(page.request).get(`/networks/${networkId}`)).body.network.cryptoUdp).toBe(true);
  await expect(networkRow(page).locator(".crypto-udp-pill")).toHaveText("+ UDP: IKE, DTLS, QUIC");

  await networkRow(page).getByRole("button", { name: "Crypto scan" }).click();
  const scan = page.getByRole("dialog", { name: "Crypto scan of VPN edge" });
  await scan.getByRole("radio", { name: /Every target address/ }).check();
  await expect(scan.locator(".crypto-plan-numbers .udp-count")).toHaveText("620UDP datagrams at most, 7 ports each");
  await expect(scan).toContainText("UDP is on: IKE_SA_INIT to 500 and 4500, which VPN gateways log as failed negotiations, DTLS ClientHellos to 4433, 3391, and 5684, and QUIC openings to 443 and 853.");
  await expect(scan).toContainText("and over UDP the first message of IKE (never IKE_AUTH), DTLS ClientHellos, and QUIC openings up to the server's certificate,");
  await scan.getByRole("button", { name: "Cancel" }).click();
});

test("K47 a crypto scan with UDP lists each VPN gateway's IKE versions, chosen proposal, and every transform it takes, and DTLS and QUIC beside TLS", async ({ page }) => {
  await page.goto("/networks?size=100");
  await networkRow(page).getByRole("button", { name: "Crypto scan" }).click();
  const start = page.getByRole("dialog", { name: "Crypto scan of VPN edge" });
  await start.getByRole("radio", { name: /Every target address/ }).check();
  await start.getByRole("button", { name: "Start crypto scan" }).click();
  await expect(page).toHaveURL(/\/crypto\?tab=scans&scan=\d+/);
  const scanId = Number(new URL(page.url()).searchParams.get("scan"));
  const log = page.getByRole("dialog", { name: `Crypto scan ${scanId} · VPN edge` });
  await expect(log.locator(".crypto-scan-facts > .pill")).toHaveText("completed", { timeout: 60_000 });
  await expect(log.locator(".crypto-scan-facts")).toContainText("4 IKE · 2 DTLS · 1 QUIC");
  await expect(log).toContainText("Every target address · Default ports, 61 each, and 7 UDP ports");
  const lines = log.getByLabel("Crypto scan log");
  await expect(lines).toContainText("192.0.2.254:500 UDP IKE (IPsec VPN): IKEv2; chose AES-GCM-16-256, HMAC-SHA2-512, Curve25519 (31), ML-KEM-768 (36).");
  await expect(lines).toContainText("192.0.2.21:500 UDP IKE (IPsec VPN): IKEv1.");
  await expect(lines).toContainText("over UDP, 4 IKE endpoints, 2 DTLS endpoints, 1 QUIC endpoint");
  await log.getByRole("button", { name: "Close" }).click();
  await expect(page.locator("main tbody tr", { hasText: `Crypto scan ${scanId}` })).toContainText("4 IKE · 2 DTLS · 1 QUIC");

  // The VPN (IKE) tab: four IKE endpoints, the modern gateway's proposal post-quantum.
  await page.goto(`/crypto?tab=ike&networkId=${networkId}`);
  await expect(page.getByRole("tab", { name: /VPN \(IKE\)/ }).locator(".tab-count")).toHaveText("4");
  const rows = page.locator("main tbody tr");
  await expect(rows).toHaveCount(4);
  const fw1 = rows.filter({ hasText: "192.0.2.254:500/udp" });
  await expect(fw1.locator(".crypto-version")).toHaveText(["IKEv2"]);
  await expect(fw1.locator(".pill-pq")).toHaveText("PQML-KEM-768 (36)");
  await expect(fw1).toContainText("Takes 2 ciphers, 3 groups, 1 additional");
  const natT = rows.filter({ hasText: "192.0.2.254:4500/udp" });
  await expect(natT.locator(".pill-udp")).toHaveText("UDP · IKE NAT-T");
  const old = rows.filter({ hasText: "192.0.2.21:500/udp" });
  await expect(old.locator(".crypto-version")).toHaveText(["IKEv1"]);
  await expect(old).toContainText("IKEv1 only: no IKEv2 proposal chosen");
  await expect(old.locator(".text-bad", { hasText: "Weakest:" })).toHaveText("Weakest: DES, MD5, MODP-768 (1), pre-shared key");

  // Its details: the versions, what it chose, and each transform by type.
  await fw1.getByRole("button", { name: "Details of 192.0.2.254:500/udp" }).click();
  const detail = page.getByRole("dialog", { name: "192.0.2.254:500/udp · IKE (IPsec VPN)" });
  await expect(detail.locator(".crypto-version-tile")).toHaveText(["IKEv2Answered", "IKEv1No answer"]);
  await expect(detail).toContainText("never IKE_AUTH, so no IKE SA or tunnel was made");
  await expect(detail).toContainText("It takes ML-KEM: traffic recorded today stays safe from a future quantum computer.");
  const types = detail.locator(".crypto-ike-type");
  await expect(types).toHaveCount(5);
  await expect(types.nth(0)).toContainText("EncryptionAES-GCM-16-256AES-GCM-16-128");
  await expect(types.nth(2)).toContainText("IntegrityNone: AEAD ciphers only");
  await expect(types.nth(4)).toContainText("Additional key exchange (RFC 9370)PQML-KEM-768 (36)");
  await detail.getByRole("button", { name: "Close" }).click();

  // The weak gateway's details mark what RFC 8247 says not to use.
  await rows.filter({ hasText: "192.0.2.11:500/udp" }).getByRole("button", { name: /^Details of/ }).click();
  const weak = page.getByRole("dialog", { name: "192.0.2.11:500/udp · IKE (IPsec VPN)" });
  await expect(weak.locator(".crypto-ike-type").nth(0).locator(".pill-bad")).toHaveText(["3DES (weak)"]);
  await expect(weak.locator(".crypto-ike-type").nth(3).locator(".pill-bad")).toHaveText(["MODP-1024 (2) (weak)"]);
  await expect(weak).toContainText("Weakest it takes3DES, SHA1, MODP-1024 (2), RSA signatures");
  await weak.getByRole("button", { name: "Close" }).click();

  // Filters: the gateways that still answer IKEv1, and those that take ML-KEM.
  await page.getByLabel("IKE version", { exact: true }).selectOption({ label: "Still answers IKEv1" });
  await expect(rows).toHaveCount(2);
  await page.getByLabel("IKE version", { exact: true }).selectOption({ label: "Any IKE version" });
  await page.getByLabel("IKE key exchange", { exact: true }).selectOption({ label: "Takes ML-KEM" });
  await expect(rows).toHaveCount(2);
  await expect(rows.locator(".mono").first()).toContainText("192.0.2.254:");

  // DTLS is with the TLS endpoints, marked UDP, with DTLS versions; DTLS 1.0 reads as deprecated.
  await page.goto(`/crypto?tab=endpoints&networkId=${networkId}`);
  await page.getByLabel("Protocol").selectOption({ label: "DTLS (UDP)" });
  await expect(rows).toHaveCount(2);
  const rdp = rows.filter({ hasText: "192.0.2.22:3391/udp" });
  await expect(rdp.locator(".pill-udp")).toHaveText("UDP · DTLS");
  await expect(rdp.locator(".crypto-version")).toHaveText(["DTLS 1.2", "DTLS 1.0"]);
  await expect(rdp.locator(".crypto-version.pill-bad")).toHaveText("DTLS 1.0");
  await rdp.getByRole("button", { name: "Details of 192.0.2.22:3391/udp" }).click();
  const dtls = page.getByRole("dialog", { name: "192.0.2.22:3391/udp · Remote Desktop Gateway (DTLS)" });
  await expect(dtls.locator(".crypto-version-tile")).toHaveText(["DTLS 1.3Refused", "DTLS 1.2Accepted", "DTLS 1.0Accepted"]);
  await expect(dtls).toContainText("Self-signed");
  await expect(dtls.locator(".crypto-chain-item")).toHaveCount(1);
  await dtls.getByRole("button", { name: "Close" }).click();

  // HTTP/3 on fw1: TLS 1.3 in QUIC, with ML-KEM, apart from TCP 443.
  await page.getByLabel("Protocol").selectOption({ label: "QUIC (UDP)" });
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("192.0.2.254:443/udp");
  await expect(rows.locator(".pill-udp")).toHaveText("UDP · QUIC");
  await expect(rows.locator(".crypto-version")).toHaveText(["TLS 1.3"]);
  await rows.getByRole("button", { name: "Details of 192.0.2.254:443/udp" }).click();
  const quic = page.getByRole("dialog", { name: "192.0.2.254:443/udp · HTTP/3 and SMB over QUIC" });
  await expect(quic).toContainText("QUIC versionsQUIC 1, QUIC 2");
  await expect(quic).toContainText("X25519MLKEM768");
  await expect(quic).toContainText("fw1.example.com");
  await quic.getByRole("button", { name: "Close" }).click();
});

test("K48 the findings name IKEv1, DES, 3DES, MD5, SHA-1, and weak groups on VPN gateways, and DTLS 1.0; the Overview counts IKE, DTLS, and QUIC", async ({ page }) => {
  // 50 findings a page: the test reads them all on one page.
  await page.goto(`/crypto?networkId=${networkId}&size=50`);
  const udp = page.getByRole("group", { name: /VPN, DTLS, and QUIC/ });
  await expect(udp.locator(".crypto-stat")).toHaveCount(5);
  await expect(udp).toContainText("4IKE endpoints");
  await expect(udp).toContainText("2Post-quantum IKE");
  await expect(udp).toContainText("2Still take IKEv1");
  await expect(udp).toContainText("2DTLS endpoints");
  await expect(udp).toContainText("1QUIC endpoints");

  // The Findings tab: the old gateway's DES is critical.
  const findings = page.locator("main tbody tr");
  const des = findings.filter({ hasText: "192.0.2.21:500 UDP IKE (IPsec VPN)" }).filter({ hasText: "IKE with DES or NULL encryption" });
  await expect(des).toHaveCount(1);
  await expect(des).toContainText("Critical");
  await expect(findings.filter({ hasText: "IKEv1 only" })).toContainText("IKEv1 answered; IKEv2 did not");
  await expect(findings.filter({ hasText: "192.0.2.22:3391 UDP Remote Desktop Gateway (DTLS)" }).filter({ hasText: "DTLS 1.0" })).toHaveCount(1);
  // The modern gateway has none.
  await expect(findings.filter({ hasText: "192.0.2.254:500 UDP" })).toHaveCount(0);

  // Still take IKEv1 opens the IKE tab with that filter.
  await udp.getByRole("button", { name: /Still take IKEv1/ }).click();
  await expect(page).toHaveURL(/tab=ike/);
  await expect(page.getByLabel("IKE version", { exact: true })).toHaveValue("IKEv1");
  await expect(page.locator("main tbody tr")).toHaveCount(2);

  // Key exchange counts the gateways, so the ones without ML-KEM can be opened from there.
  await page.getByRole("group", { name: "Post-quantum readiness" }).getByRole("button", { name: "VPN without it" }).click();
  await expect(page.getByLabel("IKE key exchange", { exact: true })).toHaveValue("false");
  await expect(page.locator("main tbody tr")).toHaveCount(2);

  // A crypto scan's dialog says what it loads.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/api\/crypto\/scans\/\d+$/, async (route) => {
    await held;
    await route.continue();
  });
  await page.getByRole("button", { name: "Open its log" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Loading the crypto scan…");
  release();
  await expect(dialog.locator(".crypto-scan-facts")).toBeVisible();
});

test("K50 with All networks, each row of Endpoints, SSH, and VPN (IKE) names its network, so an address two networks scan is told apart", async ({ page }) => {
  // HQ devices and VPN edge both scan access2's FTP on 192.0.2.22:21: only HQ devices sends the device's name.
  await page.goto("/crypto?tab=endpoints&q=192.0.2.22");
  const rows = page.locator("main .crypto-table tbody tr").filter({ has: page.locator(".mono", { hasText: /^192\.0\.2\.22:21$/ }) });
  await expect(rows).toHaveCount(2);
  await expect(rows.locator(".crypto-row-network")).toHaveCount(2);
  expect((await rows.locator(".crypto-row-network").allInnerTexts()).sort()).toEqual(["HQ devices", "VPN edge"]);
  await expect(rows.filter({ has: page.locator(".crypto-row-network", { hasText: "HQ devices" }) })).toContainText("Verifies");
  await expect(rows.filter({ has: page.locator(".crypto-row-network", { hasText: "VPN edge" }) })).toContainText("Name differs");
  // With one network chosen, the line is not repeated on every row.
  await page.getByRole("combobox", { name: "Network", exact: true }).selectOption({ label: "VPN edge" });
  await expect(rows).toHaveCount(1);
  await expect(page.locator("main .crypto-row-network")).toHaveCount(0);

  await page.goto("/crypto?tab=ssh");
  const fw = page.locator("main .crypto-table tbody tr").filter({ has: page.locator(".mono", { hasText: /^192\.0\.2\.254:22$/ }) });
  await expect(fw).toHaveCount(2);
  await expect(fw.locator(".crypto-row-network")).toHaveCount(2);
  expect((await fw.locator(".crypto-row-network").allInnerTexts()).sort()).toEqual(["HQ devices", "VPN edge"]);

  await page.goto("/crypto?tab=ike");
  const gateways = page.locator("main .crypto-table tbody tr");
  await expect(gateways).toHaveCount(4);
  await expect(gateways.locator(".crypto-row-network")).toHaveText(Array(4).fill("VPN edge"));
});
