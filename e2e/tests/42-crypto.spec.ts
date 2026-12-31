// The crypto inventory (#88): an administrator allows crypto scans of HQ
// devices, runs one, and reads what the lab's TLS servers on 127.0.0.1 offer
// (server/test/cryptoLab.ts): core1 (192.0.2.1) TLS 1.2 and 1.3 with a lab CA
// certificate, dist1 (.11) TLS 1.2 only and self-signed, access1 (.21) TLS 1.0
// to 1.2 with an expired RSA 1024 certificate, fw1 (.254) TLS 1.3 only with
// post-quantum groups on 443 and 10443, and ups1 (.250) TLS 1.0 and 1.1 only.
// access2 (.22) runs the lab's STARTTLS services and Remote Desktop (#90).
// It raises the scan rate on Settings so a scan takes seconds, and puts
// the limits back at the end.
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { answerYes, api, confirmDialog, ensureHqDevices, ensureNetwork, ensureUser, ensureV2c, expect, networkBody, scan, signedIn, test, type Api, openSettings } from "./lab.js";

test.describe.configure({ mode: "serial" });

let networkId = 0;
const EDGE_KEY = "SHA256:LabEdge1HostKeyPlaceholder0000000000000000000";

/** The Edge network of the devices tests: edge1 answers SNMP, and SSH discovery signs in to it and pins its host key. */
async function ensureEdge(client: Api): Promise<number> {
  const credentials = (await client.get("/credentials")).body.items as { id: number; name: string }[];
  let sshId = credentials.find((item) => item.name === "Lab SSH")?.id;
  if (!sshId) {
    const created = await client.post("/credentials", { kind: "ssh", name: "Lab SSH", username: "nerdpoll", secrets: { secret: "placeholder-ssh-1" } });
    expect(created.status).toBe(201);
    sshId = created.body.credential.id as number;
  }
  const edgeId = await ensureNetwork(client, "Edge", { site: "Edge", targets: "203.0.113.10", snmpCredentialIds: [await ensureV2c(client)], sshCredentialIds: [sshId], sshMode: "fallback" });
  const runs = (await client.get(`/scans?networkId=${edgeId}`)).body.items as { status: string }[];
  if (!runs.some((run) => run.status === "completed")) expect((await scan(client, edgeId)).status).toBe("completed");
  return edgeId;
}

const DEFAULT_LIMITS = { cryptoConnectionsPerSecond: 20, cryptoMaxInFlight: 16, cryptoPerHost: 2, cryptoTimeoutMs: 3000, cryptoExpiryWarningDays: 30 };

test.beforeAll(async ({ browser }) => {
  const admin = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(admin.request);
  networkId = await ensureHqDevices(client);
  await ensureUser(client, "vera");
  await admin.close();
});

test.afterAll(async ({ browser }) => {
  const admin = await browser.newContext({ storageState: ".auth/admin.json" });
  await api(admin.request).put("/settings", DEFAULT_LIMITS);
  await admin.close();
});

/** Wait for the crypto scan to finish, through the API the page polls. */
async function finished(client: Api, scanId: number, timeoutMs = 60_000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const { scan } = (await client.get(`/crypto/scans/${scanId}`)).body;
    if (scan.status !== "running" && scan.status !== "queued") return scan;
    if (Date.now() > until) throw new Error(`crypto scan ${scanId} is still ${scan.status}`);
    await new Promise((done) => setTimeout(done, 500));
  }
}

function networkRow(page: Page, name: string) {
  return page.locator("main tbody tr", { has: page.locator("strong", { hasText: new RegExp(`^${name}$`) }) });
}

async function editNetwork(page: Page, name: string) {
  await page.goto("/networks?size=100");
  await networkRow(page, name).getByRole("button", { name: "Edit" }).click();
  return page.getByRole("dialog", { name: `Edit ${name}` });
}

test("K28 an administrator allows crypto scans of a network after confirming they may, and the audit log records it", { tag: "@quick" }, async ({ page }) => {
  const client = api(page.request);
  // Start from a network that is not allowed, whatever an earlier run left.
  const network = ((await client.get("/networks")).body.items as { id: number; cryptoAllowed: boolean }[]).find((item) => item.id === networkId)!;
  if (network.cryptoAllowed) expect((await client.put(`/networks/${networkId}`, { ...networkBody(network), cryptoAllowed: false })).status).toBe(200);

  await page.goto("/networks?size=100");
  const row = networkRow(page, "HQ devices");
  await expect(row.getByRole("button", { name: "Crypto scan" })).toHaveCount(0);

  let dialog = await editNetwork(page, "HQ devices");
  const fieldset = dialog.locator("fieldset", { has: page.locator("legend", { hasText: "Crypto inventory" }) });
  await expect(fieldset).toContainText("A crypto scan connects to 61 TCP ports of each address, or more if you choose them below");
  const allow = fieldset.getByRole("checkbox", { name: "Allow crypto scans of this network's addresses" });
  // Ticking asks first, and leaves it off until the answer; Cancel keeps it off.
  await allow.click();
  await expect(allow).not.toBeChecked();
  const question = confirmDialog(page);
  await expect(question).toContainText("I am authorized to scan the addresses of HQ devices");
  await question.getByRole("button", { name: "Cancel" }).click();
  await expect(allow).not.toBeChecked();
  // Yes ticks it.
  await allow.click();
  expect(await answerYes(page)).toContain("The audit log records that I allowed it.");
  await expect(allow).toBeChecked();
  await dialog.getByRole("button", { name: "Save network" }).click();
  await expect(page.locator(".banner-ok")).toHaveText("Saved HQ devices.");

  await expect(row.locator(".crypto-allowed-pill")).toHaveText("Crypto scans allowed");
  await expect(row.getByRole("button", { name: "Crypto scan" })).toBeVisible();
  dialog = await editNetwork(page, "HQ devices");
  await expect(dialog.locator(".crypto-authorized")).toContainText("Allowed by admin");
  await dialog.getByRole("button", { name: "Cancel" }).click();

  // A cloud network has no such choice.
  const cloud = ((await client.get("/networks")).body.items as { name: string; kind: string }[]).find((item) => item.kind !== "devices");
  if (cloud) {
    const cloudDialog = await editNetwork(page, cloud.name);
    await expect(cloudDialog.locator("legend", { hasText: "Crypto inventory" })).toHaveCount(0);
    await cloudDialog.getByRole("button", { name: "Cancel" }).click();
  }

  await page.goto("/audit");
  await expect(page.locator("main tbody tr", { hasText: "network.crypto_authorize" }).first()).toContainText("HQ devices");
});

test("K51 before a network's first crypto scan, the overview shows how to start, and how far along it is, in place of empty cards", { tag: "@quick" }, async ({ page }) => {
  const client = api(page.request);
  const startId = await ensureNetwork(client, "Crypto start", { site: "Lab", targets: "198.51.100.77", snmpCredentialIds: [await ensureV2c(client)], cryptoAllowed: true, cryptoUdp: true });
  const closedId = await ensureNetwork(client, "Crypto closed", { site: "Lab", targets: "198.51.100.78", snmpCredentialIds: [await ensureV2c(client)] });
  try {
    await page.goto(`/crypto?networkId=${startId}`);
    const overview = page.getByRole("region", { name: "Overview" });
    const start = overview.getByRole("group", { name: "Start your crypto inventory" });
    await expect(start).toBeVisible();
    await expect(overview.locator(".crypto-stat")).toHaveCount(0);
    await expect(overview).toContainText("No crypto scan has run yet.");
    const steps = start.locator(".crypto-steps > li");
    await expect(steps).toHaveCount(3);
    // Allowed here: the first step is done, and says so.
    await expect(steps.nth(0)).toHaveClass(/done/);
    await expect(steps.nth(0)).toContainText("Done Allowed on Crypto start, with UDP on Crypto start.");
    await expect(steps.nth(2)).toContainText("TLS directly and after STARTTLS on mail, file, chat, directory, and database ports, and SSH; with UDP allowed, IKE on VPN gateways, DTLS, and QUIC too.");
    await expect(page.locator(".page-head")).toContainText("TLS (directly and after STARTTLS), SSH, and, over UDP, IKE, DTLS, and QUIC.");

    // A network that does not allow crypto scans: the first step says how.
    await page.getByRole("combobox", { name: "Network", exact: true }).selectOption({ label: "Crypto closed" });
    await expect(steps.nth(0)).not.toHaveClass(/done/);
    await expect(steps.nth(0)).toContainText("edit a network and turn on Allow crypto scans");
    await expect(steps.nth(0).getByRole("link", { name: "Networks" })).toHaveAttribute("href", "/networks");

    // The guide fits a phone.
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.setViewportSize({ width: 1280, height: 800 });
  } finally {
    await client.del(`/networks/${startId}`);
    await client.del(`/networks/${closedId}`);
  }
});

test("K29 Settings sets the crypto scan limits; Crypto scan shows what it will send, and its log says what it found", { tag: "@quick" }, async ({ page }) => {
  await openSettings(page);
  const card = page.locator("section.card", { has: page.getByRole("heading", { name: "Crypto scans", exact: true }) });
  await expect(card).toContainText("no bursts and no random timing");
  const rate = card.getByLabel("New connections a second");
  await expect(rate).toHaveValue("20");
  await rate.fill("501");
  await card.getByRole("button", { name: "Save crypto limits" }).click();
  // The browser stops a number over its max; the server would too.
  await expect(card.locator(".banner-ok")).toHaveCount(0);
  await rate.fill("500");
  await card.getByLabel(/^Connections open at once/).fill("64");
  await card.getByLabel("Connections to one address at once").fill("4");
  await card.getByLabel("Time to answer (ms)").fill("2000");
  await card.getByRole("button", { name: "Save crypto limits" }).click();
  await expect(card.locator(".banner-ok")).toHaveText("Saved the crypto scan limits.");
  // Saving the Scanning card does not put the crypto limits back.
  const scanning = page.locator("section.card", { has: page.getByRole("heading", { name: "Scanning", exact: true }) });
  await scanning.getByRole("button", { name: "Save settings" }).click();
  await expect(scanning.locator(".banner-ok")).toHaveText("Saved settings.");
  expect((await api(page.request).get("/settings")).body.settings).toMatchObject({ cryptoConnectionsPerSecond: 500, cryptoMaxInFlight: 64, cryptoPerHost: 4, cryptoTimeoutMs: 2000 });

  await page.goto("/networks?size=100");
  await networkRow(page, "HQ devices").getByRole("button", { name: "Crypto scan" }).click();
  const dialog = page.getByRole("dialog", { name: "Crypto scan of HQ devices" });
  await expect(dialog.getByRole("radio", { name: /Discovered devices/ })).toBeChecked();
  const plan = dialog.locator(".crypto-plan-numbers");
  await expect(plan).toContainText("7addresses");
  await expect(plan).toContainText("61TCP ports each");
  await expect(plan).toContainText("427connections at least");
  await expect(plan).toContainText("at 500 a second");
  await dialog.getByRole("radio", { name: /Every target address/ }).check();
  await expect(plan).toContainText("7addresses");
  await expect(dialog).toContainText("Only TCP connects, TLS handshakes (after STARTTLS where a service needs it, with no login or message), and SSH openings that name NerdPoll and end before login are sent");
  await dialog.getByRole("radio", { name: /Discovered devices/ }).check();
  await dialog.getByRole("button", { name: "Start crypto scan" }).click();

  await expect(page).toHaveURL(/\/crypto\?tab=scans&scan=\d+/);
  const scanId = Number(new URL(page.url()).searchParams.get("scan"));
  const log = page.getByRole("dialog", { name: `Crypto scan ${scanId} · HQ devices` });
  await expect(log.locator(".crypto-scan-facts > .pill")).toHaveText("completed", { timeout: 60_000 });
  const text = log.getByLabel("Crypto scan log");
  await expect(text).toContainText("Crypto scan of 7 addresses on 61 TCP ports (discovered devices).");
  await expect(text).toContainText(
    "At most 500 new connections a second, 64 open at once, 4 per address; 2000 ms to answer. Only TCP connects, TLS handshakes (after STARTTLS on the ports that use it, with no login or message), and SSH openings (as SSH-2.0-NerdPoll_crypto, with no login) are sent.",
  );
  await expect(text).toContainText("192.0.2.254:443 (fw1.example.com) HTTPS: TLS. TLS 1.3;");
  await expect(text).toContainText("192.0.2.1:22 (core1.example.com) SSH: SSH, OpenSSH_9.6. 11 key exchanges, none post-quantum;");
  await expect(text).toContainText("192.0.2.250:22 (ups1.example.com) SSH: SSH, dropbear_2012.55, but its KEXINIT is malformed: the message ends early. Skipped.");
  await expect(text).toContainText("host keys ssh-ed25519 SHA256:");
  await expect(text).toContainText("192.0.2.22:110 (access2.example.com) POP3 (STARTTLS): POP3 in plain text only. It refused STARTTLS: TLS is turned off on this server.");
  await expect(text).toContainText("192.0.2.22:25 (access2.example.com) SMTP (STARTTLS): TLS after STARTTLS. TLS 1.3, TLS 1.2;");
  await expect(text).toContainText("Done: 7 addresses, 20 open ports, 14 speaking TLS, 4 speaking SSH, 9 STARTTLS ports, 8 certificates");
  await expect(log).toContainText("20 open ports · 14 TLS · 4 SSH · 9 STARTTLS · 8 certificates");
  await log.getByRole("button", { name: "Close" }).click();
  await expect(page.locator("main tbody tr").first()).toContainText("completed");

  await page.goto("/audit");
  await expect(page.locator("main tbody tr", { hasText: "crypto.scan_start" }).first()).toContainText(`crypto scan ${scanId}, discovered devices`);
});

test("K30 the overview counts what the scan found, each card opens what it counts, and an endpoint's details list its versions, groups, suites, and chain", { tag: "@quick" }, async ({ page }) => {
  await page.goto("/crypto?tab=endpoints");
  await expect(page.locator("main h1")).toHaveText("Crypto inventory");
  await expect(page.getByRole("link", { name: "Crypto inventory" })).toHaveAttribute("aria-current", "page");
  const stats = page.getByRole("group", { name: "TLS" });
  const card = (label: string) => stats.getByRole("button", { name: new RegExp(`^${label}: `) });
  await expect(card("TLS endpoints")).toContainText("14TLS endpointsof 20 open ports");
  await expect(card("Post-quantum key exchange")).toContainText("8");
  await expect(card("Post-quantum key exchange")).toContainText("57% of TLS endpoints");
  await expect(card("Take TLS 1.3")).toContainText("8");
  await expect(card("Take SSL 3.0, TLS 1.0, or 1.1")).toContainText("4");
  await expect(card("Expired certificates")).toContainText("1Expired certificatesof 8");
  await expect(card("Expire within 30 days")).toContainText("1");
  await expect(card("Self-signed")).toContainText("5");
  await expect(card("Do not verify")).toContainText("4");
  await expect(page.locator(".crypto-last-scan")).toContainText("HQ devices");

  const rows = page.locator("main .crypto-table tbody tr");
  const pager = page.getByRole("navigation", { name: "Endpoint pages" });
  await expect(pager.locator(".pager-count")).toHaveText("1–10 of 20");
  await expect(rows).toHaveCount(10);
  await pager.getByLabel("Per page").selectOption("20");
  await expect(rows).toHaveCount(20);
  // Long TLS 1.2 suite names wrap: the table fits its card on a laptop screen and a narrower window.
  for (const width of [1280, 1100]) {
    await page.setViewportSize({ width, height: 800 });
    const fits = await page.locator("main .table-wrap").evaluate((wrap) => wrap.scrollWidth <= wrap.clientWidth + 1);
    expect(fits, `the endpoints table is no wider than its card at ${width} px`).toBe(true);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await card("Post-quantum key exchange").click();
  await expect(page).toHaveURL(/postQuantum=true/);
  await expect(rows).toHaveCount(8);
  await expect(page.locator(".crypto-filter-note")).toHaveText("Showing only endpoints that take a post-quantum group.");
  await card("Take SSL 3.0, TLS 1.0, or 1.1").click();
  await expect(rows).toHaveCount(4);
  await expect(page.getByRole("combobox", { name: "TLS version", exact: true })).toHaveValue("legacy");
  await expect(rows.first().locator(".crypto-version", { hasText: "TLS 1.0" })).toHaveClass(/pill-bad/);
  await card("Do not verify").click();
  await expect(rows).toHaveCount(4);
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(rows).toHaveCount(20);
  // The Protocol filter: SSH servers show their software and host keys in the same table.
  await page.getByRole("combobox", { name: "Protocol", exact: true }).selectOption("ssh");
  await expect(rows).toHaveCount(4);
  await expect(rows.filter({ hasText: "192.0.2.1:22" })).toContainText("OpenSSH_9.6");
  await expect(rows.filter({ hasText: "192.0.2.1:22" })).toContainText("ECDSA P-384");
  await page.getByRole("combobox", { name: "Protocol", exact: true }).selectOption("tls");
  await expect(rows).toHaveCount(14);
  await page.getByRole("combobox", { name: "Protocol", exact: true }).selectOption("");
  await expect(rows).toHaveCount(20);
  await page.getByRole("combobox", { name: "Key type", exact: true }).selectOption("EC");
  await expect(rows).toHaveCount(9);
  await page.getByRole("combobox", { name: "Key type", exact: true }).selectOption("");
  await page.getByLabel("Search endpoints").fill("access1");
  await page.getByLabel("Search endpoints").press("Enter");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("192.0.2.21:8443");
  await expect(rows.first()).toContainText("RSA 1024");
  await expect(rows.first().locator(".pill", { hasText: "Expired" })).toHaveClass(/pill-bad/);
  await page.getByRole("button", { name: "Clear filters" }).click();

  // fw1's HTTPS: TLS 1.3 only, a post-quantum group, a chain of two.
  const fw1 = rows.filter({ hasText: "192.0.2.254:443" });
  await expect(fw1.locator(".pill-pq").first()).toContainText("PQ");
  await fw1.getByRole("button", { name: "Details of 192.0.2.254:443" }).click();
  const detail = page.getByRole("dialog", { name: "192.0.2.254:443 · HTTPS" });
  await expect(detail.locator(".crypto-version-tile.on")).toHaveCount(1);
  await expect(detail.locator(".crypto-version-tile.on")).toContainText("TLS 1.3Accepted");
  await expect(detail.locator(".pill-pq", { hasText: "X25519MLKEM768" })).toBeVisible();
  await expect(detail.locator(".pill-pq", { hasText: "SecP256r1MLKEM768" })).toBeVisible();
  await expect(detail).toContainText("TLS_AES_256_GCM_SHA384");
  await expect(detail.locator(".crypto-chain-item")).toHaveCount(2);
  await expect(detail.locator(".crypto-chain-item").first()).toContainText("fw1.example.com");
  await expect(detail.locator(".crypto-chain-item").first()).toContainText("EC P-384");
  await expect(detail.locator(".crypto-chain-item").nth(1)).toContainText("NerdPoll Lab CA");
  // The lab's probe trusts the lab CA, as NerdPoll trusts a company's own CA once it is in the trust store.
  await expect(detail.locator("dd .pill").first()).toHaveText("Verifies");
  const download = page.waitForEvent("download");
  await detail.locator(".crypto-chain-item").first().getByRole("link", { name: "Download PEM" }).click();
  expect((await download).suggestedFilename()).toBe("fw1.example.com.pem");
  await detail.getByRole("button", { name: "Close" }).click();
  await expect(detail).toHaveCount(0);
});

test("K31 Certificates lists each certificate once, filters by expiry, key, and self-signed, and downloads one as PEM", { tag: "@quick" }, async ({ page }) => {
  await page.goto("/crypto?tab=certificates");
  await expect(page.getByRole("tab", { name: /Certificates/ })).toHaveAttribute("aria-selected", "true");
  const rows = page.locator("main .crypto-table tbody tr");
  await expect(rows).toHaveCount(8);
  for (const width of [1280, 1100]) {
    await page.setViewportSize({ width, height: 800 });
    const fits = await page.locator("main .table-wrap").evaluate((wrap) => wrap.scrollWidth <= wrap.clientWidth + 1);
    expect(fits, `the certificates table is no wider than its card at ${width} px`).toBe(true);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  // fw1's certificate is sent on two ports, and listed once.
  await expect(rows.filter({ hasText: "fw1.example.com" })).toHaveCount(1);
  await expect(rows.filter({ hasText: "fw1.example.com" }).locator("td").nth(4)).toHaveText("2");
  // Names are shown without their "DNS:" prefix.
  await expect(rows.filter({ hasText: "fw1.example.com" }).locator("td").first()).toContainText("fw1.example.com, vpn.example.com");
  await page.getByRole("combobox", { name: "Certificate expiry", exact: true }).selectOption("expired");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("access1.example.com");
  await expect(rows.first()).toContainText("SHA-1 with RSA");
  // An RSA key under 2048 bits and a SHA-1 signature are both marked bad.
  await expect(rows.first().locator("td").nth(2).locator(".text-bad")).toHaveText(["RSA 1024", "SHA-1 with RSA"]);
  await page.getByRole("combobox", { name: "Certificate expiry", exact: true }).selectOption("30");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("fw1.example.com");
  await expect(rows.first().locator(".pill-warn")).toContainText("Expires in");
  await page.getByRole("combobox", { name: "Certificate expiry", exact: true }).selectOption("");
  await page.getByRole("combobox", { name: "Self-signed", exact: true }).selectOption("true");
  await expect(rows).toHaveCount(5);
  await page.getByRole("combobox", { name: "Self-signed", exact: true }).selectOption("");
  await page.getByLabel("Search certificates").fill("vpn.example");
  await page.getByLabel("Search certificates").press("Enter");
  await expect(rows).toHaveCount(1);
  const download = page.waitForEvent("download");
  await rows.first().getByRole("link", { name: "Download fw1.example.com as PEM" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("fw1.example.com.pem");
  const path = await file.path();
  const { readFileSync } = await import("node:fs");
  expect(readFileSync(path, "utf8")).toMatch(/^-----BEGIN CERTIFICATE-----\n[A-Za-z0-9+/=\n]+-----END CERTIFICATE-----\n$/);
});

test("K49 a certificate's Details show what it says and every endpoint that sends it, as its own or in its chain, each opening that endpoint", { tag: "@quick" }, async ({ page }) => {
  await page.goto("/crypto?tab=certificates");
  const rows = page.locator("main .crypto-table tbody tr");
  await expect(rows).toHaveCount(8);
  const client = api(page.request);
  const fw = ((await client.get("/crypto/certificates?q=fw1.example.com")).body.items as { id: number; fingerprint: string }[])[0]!;

  await rows.filter({ hasText: "fw1.example.com" }).getByRole("button", { name: "Details of fw1.example.com" }).click();
  const dialog = page.getByRole("dialog", { name: "Certificate · fw1.example.com" });
  await expect(dialog.locator(".crypto-cert-head .pill-warn")).toContainText("Expires in");
  await expect(dialog.locator(".crypto-cert-head")).toContainText("EC P-384");
  const facts = dialog.locator("section", { has: page.getByRole("heading", { name: "What it says" }) });
  await expect(facts.locator("dt", { hasText: /^Names$/ }).locator("+ dd")).toHaveText("fw1.example.com, vpn.example.com");
  await expect(facts.locator("dt", { hasText: /^SHA-256$/ }).locator("+ dd")).toHaveText(fw.fingerprint);
  await expect(facts.locator("dt", { hasText: /^First seen$/ }).locator("+ dd time.when")).toHaveCount(1);
  await expect(dialog.getByRole("heading", { name: "Sent by (2)" })).toBeVisible();
  const sent = dialog.locator(".crypto-cert-endpoints tbody tr");
  await expect(sent).toHaveCount(2);
  await expect(sent.nth(0)).toContainText("192.0.2.254:443");
  await expect(sent.nth(1)).toContainText("192.0.2.254:10443");
  for (const row of [sent.nth(0), sent.nth(1)]) {
    await expect(row).toContainText("fw1.example.com");
    await expect(row.locator("td").nth(1)).toHaveText("HQ devices");
    await expect(row.locator("td").nth(2)).toHaveText("Its own certificate");
  }
  const download = page.waitForEvent("download");
  await dialog.getByRole("link", { name: "Download PEM" }).click();
  expect((await download).suggestedFilename()).toBe("fw1.example.com.pem");

  // An endpoint's Details opens that endpoint; closing it comes back to the certificate.
  await sent.nth(1).getByRole("button", { name: "Details of 192.0.2.254:10443 in HQ devices" }).click();
  const endpoint = page.getByRole("dialog", { name: "192.0.2.254:10443 · HTTPS (SSL VPN)" });
  await expect(endpoint.getByRole("heading", { name: "Certificate chain (2)" })).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await endpoint.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // The lab CA signs three servers' certificates: each sends it in its chain.
  await rows.filter({ hasText: "NerdPoll Lab CA" }).getByRole("button", { name: "Details of NerdPoll Lab CA" }).click();
  const ca = page.getByRole("dialog", { name: "Certificate · NerdPoll Lab CA" });
  await expect(ca.locator(".crypto-cert-head .pill", { hasText: /^CA$/ })).toBeVisible();
  const chained = ca.locator(".crypto-cert-endpoints tbody tr");
  expect(await chained.count()).toBeGreaterThanOrEqual(3);
  await expect(chained.locator("td:nth-child(3)")).toHaveText(Array(await chained.count()).fill("In its chain: the CA that signed it"));
  await page.keyboard.press("Escape");

  // The table, with Details beside Download, still fits its card.
  for (const width of [1280, 1100]) {
    await page.setViewportSize({ width, height: 800 });
    const fits = await page.locator("main .table-wrap").evaluate((wrap) => wrap.scrollWidth <= wrap.clientWidth + 1);
    expect(fits, `the certificates table is no wider than its card at ${width} px`).toBe(true);
  }
});

test("K32 a device's page has a Cryptography card with the ports the crypto scan found on it and what discovery knows", { tag: "@quick" }, async ({ page }) => {
  const core1 = (await api(page.request).get("/devices?search=core1")).body.items[0];
  await page.goto(`/devices/${core1.id}`);
  const card = page.locator("section.card", { has: page.getByRole("heading", { name: "Cryptography (3)" }) });
  await expect(card).toContainText("1 speaks TLS, 1 SSH");
  const rows = card.locator("tbody tr");
  await expect(rows).toHaveCount(2);
  await expect(rows.filter({ hasText: "443" })).toContainText("TLS 1.3");
  await expect(rows.filter({ hasText: "443" })).toContainText("core1.example.com");
  await expect(rows.filter({ hasText: "OpenSSH_9.6" })).toContainText("Ed25519");
  // Discovery read core1 over SNMP v2c: the community travels in clear text.
  const known = card.locator(".crypto-known-list li");
  await expect(known).toHaveCount(1);
  await expect(known.first()).toContainText("SNMP v2c");
  await expect(known.first().locator(".pill")).toHaveText("Unprotected");
  await expect(known.first().locator(".pill")).toHaveClass(/pill-bad/);
  await card.getByRole("link", { name: "Open in Crypto inventory" }).click();
  await expect(page).toHaveURL(new RegExp(`/crypto\\?deviceId=${core1.id}&tab=endpoints$`));
  await expect(page.locator("main .crypto-table tbody tr")).toHaveCount(2);
  await expect(page.locator(".crypto-filter-note")).toHaveText("Showing only endpoints of one device.");

  // A device no crypto scan reached shows only what discovery knows.
  const dist2 = (await api(page.request).get("/devices?search=dist2")).body.items[0];
  await page.goto(`/devices/${dist2.id}`);
  await expect(page.locator("main h1")).toContainText("dist2");
  const dist2Card = page.locator("section.card", { has: page.getByRole("heading", { name: "Cryptography (1)" }) });
  await expect(dist2Card.getByRole("heading", { name: "From discovery" })).toBeVisible();
  await expect(dist2Card.getByRole("heading", { name: "From crypto scans" })).toHaveCount(0);
  await expect(dist2Card.locator("table")).toHaveCount(0);
  await dist2Card.getByRole("link", { name: "Open in Crypto inventory" }).click();
  await expect(page).toHaveURL(new RegExp(`/crypto\\?deviceId=${dist2.id}&tab=known$`));
  await expect(page.getByRole("tab", { name: "From discovery" })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("main .crypto-table tbody tr")).toHaveCount(1);
});

test("K34 the SSH tab lists each SSH server's software, key exchange, legacy algorithms, and host keys, filters them, and the overview's SSH cards open them", { tag: "@quick" }, async ({ page }) => {
  await page.goto("/crypto");
  const stats = page.getByRole("group", { name: "SSH" });
  const card = (label: string) => stats.getByRole("button", { name: new RegExp(`^${label}: `) });
  await expect(card("SSH endpoints")).toContainText("4SSH endpointsof 20 open ports");
  await expect(card("Post-quantum key exchange")).toContainText("1Post-quantum key exchange25% of SSH endpoints");
  await expect(card("Offer legacy algorithms")).toContainText("1");
  await expect(card("Offer legacy algorithms")).toHaveClass(/tone-bad/);
  await expect(card("Host keys")).toContainText("4");
  await expect(page.getByRole("tab", { name: /SSH/ })).toContainText("4");

  await card("SSH endpoints").click();
  await expect(page).toHaveURL(/tab=ssh/);
  await expect(page.getByRole("tab", { name: /SSH/ })).toHaveAttribute("aria-selected", "true");
  const rows = page.locator("main .crypto-table tbody tr");
  await expect(rows).toHaveCount(4);
  for (const width of [1280, 1100]) {
    await page.setViewportSize({ width, height: 800 });
    const fits = await page.locator("main .table-wrap").evaluate((wrap) => wrap.scrollWidth <= wrap.clientWidth + 1);
    expect(fits, `the SSH table is no wider than its card at ${width} px`).toBe(true);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  const row = (address: string) => rows.filter({ hasText: `${address}:22` });
  await expect(row("192.0.2.1")).toContainText("OpenSSH_9.6");
  await expect(row("192.0.2.1")).toContainText("Classical only");
  await expect(row("192.0.2.1").locator(".crypto-host-keys li")).toHaveCount(2);
  await expect(row("192.0.2.1").locator(".crypto-host-keys li").first()).toContainText(/ECDSA P-384\s*SHA256:/);
  await expect(row("192.0.2.11")).toContainText("Cisco-1.25");
  await expect(row("192.0.2.11").locator(".pill-bad")).toHaveText("7 legacy");
  await expect(row("192.0.2.11").locator(".crypto-host-keys .text-bad")).toHaveText("RSA 1024");
  await expect(row("192.0.2.254").locator(".pill-pq")).toContainText("Post-quantum");
  await expect(row("192.0.2.254").locator(".crypto-host-keys li")).toHaveText([/Ed25519\s*SHA256:/]);
  await expect(row("192.0.2.250")).toContainText("SSH, but its KEXINIT is malformed: the message ends early.");

  await card("Post-quantum key exchange").click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("OpenSSH_10.0");
  await card("Offer legacy algorithms").click();
  await expect(rows).toHaveCount(1);
  await expect(page.getByRole("combobox", { name: "Legacy algorithms", exact: true })).toHaveValue("true");
  await expect(rows.first()).toContainText("192.0.2.11:22");
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(rows).toHaveCount(4);
  await page.getByRole("combobox", { name: "Key exchange", exact: true }).selectOption("false");
  await expect(rows).toHaveCount(2);
  await page.getByRole("combobox", { name: "Key exchange", exact: true }).selectOption("");
  await page.getByRole("combobox", { name: "Host key type", exact: true }).selectOption("ssh-ed25519");
  await expect(rows).toHaveCount(2);
  await expect(row("192.0.2.1")).toBeVisible();
  await expect(row("192.0.2.254")).toBeVisible();
  await page.getByRole("combobox", { name: "Host key type", exact: true }).selectOption("");
  await page.getByLabel("Search SSH endpoints").fill("dropbear");
  await page.getByLabel("Search SSH endpoints").press("Enter");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("ups1.example.com");
  // A bookmark can ask for one algorithm.
  await page.goto("/crypto?tab=ssh&algorithm=3des-cbc");
  await expect(rows).toHaveCount(1);
  await expect(page.locator(".crypto-filter-note")).toHaveText("Showing only SSH endpoints that offer 3des-cbc.");
});

test("K35 an SSH server's details list every algorithm, mark post-quantum and legacy ones, and show its host keys against the key discovery pinned", { tag: "@quick" }, async ({ page }) => {
  const client = api(page.request);
  await page.goto("/crypto?tab=ssh");
  const rows = page.locator("main .crypto-table tbody tr");
  await rows.filter({ hasText: "192.0.2.11:22" }).getByRole("button", { name: "Details of 192.0.2.11:22" }).click();
  const legacy = page.getByRole("dialog", { name: "192.0.2.11:22 · SSH" });
  await expect(legacy.locator("dd .pill-accent")).toHaveText("SSH");
  // SNI is a TLS name: an SSH server's details do not show one.
  await expect(legacy.locator("dt", { hasText: "SNI name" })).toHaveCount(0);
  await expect(legacy).toContainText("SSH-2.0-Cisco-1.25");
  await expect(legacy).toContainText("SSH-2.0-NerdPoll_crypto");
  for (const name of ["diffie-hellman-group1-sha1", "3des-cbc", "aes128-cbc", "hmac-md5", "ssh-rsa"]) {
    await expect(legacy.locator(".crypto-algorithm.pill-bad", { hasText: new RegExp(`^${name}`) }).first()).toBeVisible();
  }
  await expect(legacy.locator(".crypto-algorithm", { hasText: /^aes128-ctr$/ })).not.toHaveClass(/pill-bad/);
  await expect(legacy.locator(".banner-warn")).toContainText("Offers 7 algorithms past their time");
  await expect(legacy).toContainText("No post-quantum key exchange");
  await expect(legacy.locator(".crypto-chain-item")).toHaveCount(1);
  await expect(legacy.locator(".crypto-chain-item strong.text-bad")).toHaveText("RSA 1024");
  await legacy.getByRole("button", { name: "Close" }).click();

  await rows.filter({ hasText: "192.0.2.254:22" }).getByRole("button", { name: "Details of 192.0.2.254:22" }).click();
  const pq = page.getByRole("dialog", { name: "192.0.2.254:22 · SSH" });
  await expect(pq.locator(".crypto-algorithm.pill-pq")).toHaveCount(3);
  await expect(pq.locator(".crypto-algorithm.pill-pq").first()).toContainText("PQmlkem768nistp256-sha256");
  // The strict key exchange marker is not an algorithm, so it is not listed.
  await expect(pq.locator(".crypto-algorithm", { hasText: "kex-strict" })).toHaveCount(0);
  // NerdPoll's SSH client has none of these key exchanges, so the host key was read by hand (#333).
  await expect(pq.locator(".crypto-notes")).toHaveCount(0);
  await expect(pq.locator(".crypto-chain-item")).toHaveCount(1);
  await expect(pq.locator(".crypto-chain-item")).toContainText("SHA256:");
  await pq.getByRole("button", { name: "Close" }).click();

  // edge1 signs in over SSH for discovery, which pinned its host key. The key its SSH server presents now is another one.
  const edgeNetwork = await ensureEdge(client);
  const edgeNetworkBody = ((await client.get("/networks")).body.items as { id: number }[]).find((item) => item.id === edgeNetwork)!;
  expect((await client.put(`/networks/${edgeNetwork}`, { ...networkBody(edgeNetworkBody), cryptoAllowed: true })).status).toBe(200);
  const edgeScan = await client.post(`/networks/${edgeNetwork}/crypto-scan`, { scope: "devices" });
  expect(edgeScan.status).toBe(202);
  expect((await finished(client, edgeScan.body.scan.id)).status).toBe("completed");
  await page.goto("/crypto?tab=ssh&q=203.0.113.10");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("OpenSSH_9.8");
  await expect(rows.first().locator(".crypto-pin")).toHaveCount(0);
  await rows.first().getByRole("button", { name: "Details of 203.0.113.10:22" }).click();
  const changed = page.getByRole("dialog", { name: "203.0.113.10:22 · SSH" });
  await expect(changed.locator("p.text-warn")).toHaveText(
    `Discovery pinned ${EDGE_KEY}, which this scan did not see. If the key changed on purpose, forget it on the device's page.`,
  );
  await expect(changed.locator(".crypto-chain-item")).toHaveCount(1);
  await expect(changed.locator(".crypto-chain-item")).not.toContainText("Pinned by discovery");
  await changed.getByRole("button", { name: "Close" }).click();
});

test("K36 From discovery lists the SNMP, pinned SSH keys, and VPN crypto NerdPoll already knows, rated, with no secret", { tag: "@quick" }, async ({ page }) => {
  // 100 a page: every row on one page, so the check for secrets below reads them all.
  await page.goto("/crypto?tab=known&size=100");
  await expect(page.getByRole("tab", { name: "From discovery" })).toHaveAttribute("aria-selected", "true");
  const rows = page.locator("main .crypto-table tbody tr");
  await expect(rows.first()).toBeVisible();
  // core1 answered SNMP v2c and signs in to nothing; edge1's pinned key is not the one its server presents now (K35).
  const core = rows.filter({ hasText: "core1.example.com" });
  await expect(core).toHaveCount(1);
  await expect(core.locator(".pill")).toHaveText("Unprotected");
  await expect(core).toContainText("Community string, sent in clear text; no encryption");
  const edge = rows.filter({ hasText: "edge1" }).filter({ hasText: "SSH host key" });
  await expect(edge).toContainText(EDGE_KEY);
  await expect(edge).toContainText("the last crypto scan saw other keys");
  await expect(edge.locator(".pill")).toHaveText("Weak");
  await expect(edge.locator(".pill")).toHaveClass(/pill-warn/);
  await page.getByRole("combobox", { name: "Kind", exact: true }).selectOption("sshHostKey");
  await expect(rows.filter({ hasText: "SNMP" })).toHaveCount(0);
  await expect(rows.filter({ hasText: "SSH host key" }).first()).toBeVisible();
  for (const width of [1280, 1100]) {
    await page.setViewportSize({ width, height: 800 });
    const fits = await page.locator("main .table-wrap").evaluate((wrap) => wrap.scrollWidth <= wrap.clientWidth + 1);
    expect(fits, `the From discovery table is no wider than its card at ${width} px`).toBe(true);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  // Never a community or passphrase, here or in the answer.
  const body = await page.locator("main").innerText();
  const answer = JSON.stringify((await api(page.request).get("/crypto/known")).body);
  for (const text of [body, answer]) expect(text).not.toMatch(/placeholder-(community|auth|priv)/i);
});

test("K37 STARTTLS: the overview counts the ports that upgrade and those left in plain text, each card opens them, and the Protocol filter tells them apart", { tag: "@quick" }, async ({ page }) => {
  const client = api(page.request);
  await page.goto(`/crypto?networkId=${networkId}`);
  const group = page.getByRole("group", { name: "STARTTLS" });
  await expect(group.locator(".crypto-stat")).toHaveCount(3);
  await expect(group.locator(".crypto-stat").nth(0)).toHaveText("9STARTTLS portsmail, files, chat, directory, database");
  await expect(group.locator(".crypto-stat").nth(1)).toHaveText("7Upgrade to TLS78% of STARTTLS ports");
  await expect(group.locator(".crypto-stat").nth(1)).toHaveClass(/tone-ok/);
  await expect(group.locator(".crypto-stat").nth(2)).toHaveText("2Plain text onlyno STARTTLS, or it refused");
  await expect(group.locator(".crypto-stat").nth(2)).toHaveClass(/tone-bad/);

  await group.getByRole("button", { name: "Plain text only: 2. Show them." }).click();
  await expect(page).toHaveURL(/tab=endpoints/);
  await expect(page).toHaveURL(/starttls=missing/);
  const protocol = page.getByRole("combobox", { name: "Protocol", exact: true });
  await expect(protocol).toHaveValue("plain");
  const rows = page.locator("main .crypto-table tbody tr");
  await expect(rows).toHaveCount(2);
  const pop3 = rows.filter({ hasText: "192.0.2.22:110" });
  await expect(pop3.locator(".pill-bad.crypto-proto")).toHaveText("Plain text · POP3");
  await expect(pop3.locator(".crypto-plain-note")).toHaveText("It offers STARTTLS but refused it: TLS is turned off on this server.");
  const submission = rows.filter({ hasText: "192.0.2.22:587" });
  await expect(submission.locator(".crypto-proto")).toHaveText("Plain text · SMTP");
  await expect(submission.locator(".crypto-plain-note")).toHaveText("Its EHLO reply lists no STARTTLS.");

  await protocol.selectOption("starttls");
  await expect(page).toHaveURL(/starttls=upgraded/);
  await expect(rows).toHaveCount(7);
  await expect(rows.locator(".crypto-proto.pill-ok")).toHaveCount(7);
  await expect(rows.filter({ hasText: "192.0.2.22:25" }).locator(".crypto-proto")).toHaveText("STARTTLS · SMTP");
  await expect(rows.filter({ hasText: "192.0.2.22:3389" }).locator(".crypto-proto")).toHaveText("TLS · RDP");
  await expect(rows.filter({ hasText: "192.0.2.22:389" }).locator(".pill-bad", { hasText: "TLS 1.0" })).toBeVisible();
  await protocol.selectOption("starttlsAny");
  await expect(rows).toHaveCount(9);
  for (const width of [1280, 1100]) {
    await page.setViewportSize({ width, height: 800 });
    const fits = await page.locator("main .table-wrap").evaluate((wrap) => wrap.scrollWidth <= wrap.clientWidth + 1);
    expect(fits, `the STARTTLS endpoints fit at ${width}px`).toBe(true);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(protocol).toHaveValue("");
  expect((await client.get(`/crypto/endpoints?networkId=${networkId}&starttls=missing`)).body.total).toBe(2);
});

test("K38 a STARTTLS endpoint's details say what NerdPoll sent before TLS and what came of it, with no login", { tag: "@quick" }, async ({ page }) => {
  const client = api(page.request);
  await page.goto(`/crypto?tab=endpoints&networkId=${networkId}&starttls=any`);
  const rows = page.locator("main .crypto-table tbody tr");
  await rows.filter({ hasText: "192.0.2.22:25" }).getByRole("button", { name: "Details of 192.0.2.22:25" }).click();
  const smtp = page.getByRole("dialog", { name: "192.0.2.22:25 · SMTP (STARTTLS)" });
  await expect(smtp.locator("dd .crypto-proto")).toHaveText("STARTTLS · SMTP");
  const section = smtp.locator(".crypto-section", { has: page.getByRole("heading", { name: "STARTTLS: what NerdPoll sent" }) });
  // Exactly what was sent: after an upgrade there is no QUIT.
  await expect(section.locator(".crypto-sent li")).toHaveText(["EHLO nerdpoll-crypto.invalid", "STARTTLS"]);
  await expect(section).toContainText("No sender, login, user name, password, or query is ever sent.");
  await expect(smtp).toContainText("Not offered after STARTTLS: this protocol does not use ALPN.");
  await expect(smtp.locator(".crypto-version-tile.on")).toHaveCount(2);
  await expect(smtp.locator(".crypto-chain-item")).toHaveCount(2);
  await expect(smtp).toContainText("mail.example.com");
  await smtp.getByRole("button", { name: "Close" }).click();

  await rows.filter({ hasText: "192.0.2.22:110" }).getByRole("button", { name: "Details of 192.0.2.22:110" }).click();
  const pop3 = page.getByRole("dialog", { name: "192.0.2.22:110 · POP3 (STARTTLS)" });
  await expect(pop3.locator("dd .crypto-proto.pill-bad")).toHaveText("Plain text · POP3");
  await expect(pop3.locator(".crypto-sent li")).toHaveText(["CAPA", "STLS", "QUIT"]);
  await pop3.getByRole("button", { name: "Close" }).click();
  await rows.filter({ hasText: "192.0.2.22:587" }).getByRole("button", { name: "Details of 192.0.2.22:587" }).click();
  const submission = page.getByRole("dialog", { name: "192.0.2.22:587 · SMTP submission (STARTTLS)" });
  // No STARTTLS was offered, so none was sent.
  await expect(submission.locator(".crypto-sent li")).toHaveText(["EHLO nerdpoll-crypto.invalid", "QUIT"]);
  await submission.getByRole("button", { name: "Close" }).click();
  await rows.filter({ hasText: "192.0.2.22:110" }).getByRole("button", { name: "Details of 192.0.2.22:110" }).click();
  await expect(pop3.locator("p.crypto-plain-note")).toHaveText(
    "It offers STARTTLS but refused it: TLS is turned off on this server. Everything on this port travels in plain text.",
  );
  await expect(pop3.locator(".crypto-version-grid")).toHaveCount(0);
  await expect(pop3.locator("dt", { hasText: "SNI name" })).toHaveCount(0);
  await pop3.getByRole("button", { name: "Close" }).click();

  await rows.filter({ hasText: "192.0.2.22:3389" }).getByRole("button", { name: "Details of 192.0.2.22:3389" }).click();
  const rdp = page.getByRole("dialog", { name: "192.0.2.22:3389 · Remote Desktop (X.224, then TLS)" });
  await expect(rdp.getByRole("heading", { name: "Before TLS: what NerdPoll sent" })).toBeVisible();
  await expect(rdp.locator(".crypto-sent li")).toHaveText(["X.224 Connection Request asking for TLS or CredSSP (19 bytes, with no cookie or routing token)"]);
  await expect(rdp.locator("dd .crypto-proto")).toHaveText("TLS · RDP");
  await expect(rdp.locator("dd .pill-warn", { hasText: "Self-signed" })).toBeVisible();
  await rdp.getByRole("button", { name: "Close" }).click();

  // Nothing NerdPoll sent was a login: the API says the same.
  const items = (await client.get(`/crypto/endpoints?networkId=${networkId}&starttls=any&pageSize=50`)).body.items as { starttls: { sent: string[] } }[];
  for (const item of items) for (const line of item.starttls.sent) expect(line).not.toMatch(/MAIL FROM|\bLOGIN\b|\bPASS\b|\bUSER\b|AUTHENTICATE/i);
});

test("K39 Findings lists what is past its time, most severe first, with its rule, why, what to do, and its source; filters by severity, rule, and text", { tag: "@quick" }, async ({ page }) => {
  await page.goto(`/crypto?networkId=${networkId}`);
  // Findings is the first tab, and the overview counts them by severity.
  await expect(page.getByRole("tab", { name: /Findings/ })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tab", { name: /Findings/ })).toContainText("30");
  const tiles = page.getByRole("group", { name: "Findings" });
  await expect(tiles.locator(".crypto-stat")).toHaveText(["2Criticalbroken: fix now", "19Highdeprecated or disallowed", "7Mediumweakens trust", "2Lowpast its best"]);
  await expect(tiles.locator(".crypto-stat").first()).toHaveClass(/severity-critical/);
  await expect(page.locator(".severity-bar-part")).toHaveCount(4);

  const severity = page.getByRole("group", { name: "Severity" });
  await expect(severity.getByRole("button")).toHaveText(["All 30", "Critical 2", "High 19", "Medium 7", "Low 2"]);
  const rows = page.locator("main .findings-table tbody tr.finding-row");
  // 10 a page to start; 30 a page shows them all, and a severity or rule keeps that size.
  const pager = page.getByRole("navigation", { name: "Finding pages" });
  await expect(pager.locator(".pager-count")).toHaveText("1–10 of 30");
  await expect(rows).toHaveCount(10);
  await pager.getByLabel("Per page").selectOption("30");
  await expect(rows).toHaveCount(30);
  await expect(rows.first()).toContainText("Critical");
  await expect(rows.first()).toContainText("SSL 3.0 offered");
  await expect(rows.first()).toContainText("tls-ssl3");
  await expect(rows.first()).toContainText("192.0.2.250:992 Telnet over TLS");
  await expect(rows.first()).toContainText("ups1.example.com · HQ devices");
  await expect(rows.nth(1)).toContainText("Certificate expired");
  await expect(rows.nth(1)).toContainText("Sent by 1 endpoint");
  await expect(rows.last()).toContainText("Only CBC suites");
  // Long details wrap: the table fits its card on a laptop screen and a narrower window.
  for (const width of [1280, 1100]) {
    await page.setViewportSize({ width, height: 800 });
    const fits = await page.locator("main .table-wrap").evaluate((wrap) => wrap.scrollWidth <= wrap.clientWidth + 1);
    expect(fits, `the findings table is no wider than its card at ${width} px`).toBe(true);
  }
  await page.setViewportSize({ width: 1280, height: 800 });

  // Why and what to do, with the standard behind the rule.
  await rows.first().getByRole("button", { name: "Why and what to do" }).click();
  const more = page.locator("tr.finding-more");
  await expect(more).toContainText("POODLE");
  await expect(more).toContainText("Turn SSL 3.0 off.");
  await expect(more.locator(".finding-source")).toHaveText("RFC 7568");
  await rows.first().getByRole("button", { name: "Hide" }).click();
  await expect(more).toHaveCount(0);

  // A severity keeps the others' counts, so you can see what is left at each level.
  await severity.getByRole("button", { name: /^Critical/ }).click();
  await expect(page).toHaveURL(/severity=critical/);
  await expect(rows).toHaveCount(2);
  await expect(severity.getByRole("button", { name: /^High/ })).toHaveText("High 19");
  await expect(severity.getByRole("button", { name: /^Critical/ })).toHaveAttribute("aria-pressed", "true");
  await severity.getByRole("button", { name: /^All/ }).click();
  await expect(rows).toHaveCount(30);
  const rule = page.getByRole("combobox", { name: "Rule", exact: true });
  await expect(rule.locator("option", { hasText: "SNMP without protection (7)" })).toHaveCount(1);
  await rule.selectOption("tls-rc4");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("TLS_RSA_WITH_RC4_128_SHA");
  // Clear filters, then a search typed at once, before the cleared address has rendered: the search starts from the cleared filters, not the rule before them.
  await page.getByLabel("Search findings").evaluate((input: HTMLInputElement) => {
    const clear = [...document.querySelectorAll("button")].find((button) => button.textContent === "Clear filters");
    clear?.click();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "ldap");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await expect(page).toHaveURL(/q=ldap/);
  await expect(page).not.toHaveURL(/rule=/);
  await expect(rows.filter({ hasText: "TLS 1.1, TLS 1.0" })).toHaveCount(1);
  await expect(rows).toHaveCount(1);
  await page.getByRole("button", { name: "Clear filters" }).click();

  // A legacy-only endpoint: a modern client is refused, and the hand-built ClientHello found SSL 3.0, RC4, and 3DES.
  await rows.first().getByRole("button", { name: "192.0.2.250:992 Telnet over TLS" }).click();
  const ups = page.getByRole("dialog", { name: "192.0.2.250:992 · Telnet over TLS" });
  await expect(ups.locator(".crypto-version-tile.on")).toHaveText(["TLS 1.0Accepted", "SSL 3.0Accepted"]);
  await expect(ups.locator(".crypto-version-tile.on").last()).toHaveClass(/tone-bad/);
  await expect(ups).toContainText("A modern client is refused.");
  await expect(ups.locator("dd .pill").first()).toHaveText("Legacy only");
  await expect(ups.locator("dd .pill").first()).toHaveClass(/pill-bad/);
  await expect(ups).toContainText("TLS_RSA_WITH_RC4_128_SHA");
  await expect(ups).toContainText("TLS_RSA_WITH_3DES_EDE_CBC_SHA");
  await expect(ups.getByRole("heading", { name: /Key exchange groups/ })).toHaveCount(0);
  await ups.getByRole("button", { name: "Close" }).click();

  // A certificate's finding opens the certificate.
  await rows.filter({ hasText: "Certificate expired" }).getByRole("button", { name: "access1.example.com (certificate)" }).click();
  await expect(page).toHaveURL(/tab=certificates/);
  await expect(page.locator("main .crypto-table tbody tr")).toHaveCount(1);
  await expect(page.locator("main .crypto-table tbody tr")).toContainText("access1.example.com");
});

test("K40 the overview's post-quantum readiness counts key exchange and the key types that authenticate, and the expiry warning follows its setting", { tag: "@quick" }, async ({ page }) => {
  await page.goto(`/crypto?networkId=${networkId}`);
  const readiness = page.getByRole("group", { name: "Post-quantum readiness" });
  const kex = readiness.getByRole("region", { name: "Key exchange" });
  await expect(kex.locator(".readiness-figure")).toHaveText("56%9 of 16 endpoints offer ML-KEM or another post-quantum key exchange");
  const certs = readiness.getByRole("region", { name: "Certificate keys" });
  await expect(certs.locator(".readiness-figure strong")).toHaveText("0 of 8");
  await expect(certs.locator(".readiness-types li")).toHaveText(["RSA5Classical", "EC3Classical"]);
  const hostKeys = readiness.getByRole("region", { name: "SSH host keys" });
  await expect(hostKeys.locator(".readiness-types li")).toHaveText(["ssh-ed255192Classical", "ecdsa-sha2-nistp3841Classical", "ssh-rsa1Classical"]);
  await certs.getByRole("button", { name: "RSA" }).click();
  await expect(page).toHaveURL(/tab=certificates/);
  await expect(page.getByRole("combobox", { name: "Key type", exact: true })).toHaveValue("RSA");
  await expect(page.locator("main .crypto-table tbody tr")).toHaveCount(5);
  await kex.getByRole("button", { name: "SSH without it" }).click();
  await expect(page).toHaveURL(/tab=ssh/);
  await expect(page.getByRole("combobox", { name: "Key exchange", exact: true })).toHaveValue("false");
  await kex.getByRole("button", { name: "TLS without it" }).click();
  await expect(page).toHaveURL(/tab=endpoints/);
  await expect(page).toHaveURL(/postQuantum=false/);

  // The expiry warning: fw1's certificate expires in about 20 days, so a 10-day window leaves it out.
  await openSettings(page);
  const limits = page.locator("section.card", { has: page.getByRole("heading", { name: "Crypto scans" }) });
  const days = limits.getByLabel("Certificate expiry warning (days)");
  await expect(days).toHaveValue("30");
  await days.fill("10");
  await limits.getByRole("button", { name: "Save crypto limits" }).click();
  await expect(limits.locator(".banner-ok")).toHaveText("Saved the crypto scan limits.");
  await page.goto(`/crypto?networkId=${networkId}`);
  const tls = page.getByRole("group", { name: "TLS" });
  await expect(tls.getByRole("button", { name: /^Expire within 10 days: 0\./ })).toBeVisible();
  await expect(page.getByRole("group", { name: "Severity" }).getByRole("button", { name: /^Medium/ })).toHaveText("Medium 6");
  await openSettings(page);
  await days.fill("30");
  await limits.getByRole("button", { name: "Save crypto limits" }).click();
  await expect(limits.locator(".banner-ok")).toHaveText("Saved the crypto scan limits.");
  await page.goto(`/crypto?networkId=${networkId}`);
  await expect(page.getByRole("group", { name: "TLS" }).getByRole("button", { name: /^Expire within 30 days: 1\./ })).toBeVisible();
});

test("K41 Download CBOM saves a CycloneDX 1.7 CBOM of the network chosen, or 1.6, and Export CSV saves every row a list's filters match", { tag: "@quick" }, async ({ page }) => {
  await page.goto(`/crypto?networkId=${networkId}`);
  const overview = page.getByRole("region", { name: "Overview" });
  const menu = overview.getByRole("button", { name: "Download CBOM" });
  await menu.click();
  const cbomLink = overview.getByRole("link", { name: /^CycloneDX 1\.7/ });
  await expect(cbomLink).toHaveAttribute("href", `/api/crypto/cbom?networkIds=${networkId}`);
  const [cbom] = await Promise.all([page.waitForEvent("download"), cbomLink.click()]);
  expect(cbom.suggestedFilename()).toBe("nerdpoll-cbom-HQ_devices.cdx.json");
  const bom = JSON.parse(readFileSync(await cbom.path(), "utf8")) as {
    bomFormat: string;
    specVersion: string;
    serialNumber: string;
    metadata: { properties: { name: string; value: string }[] };
    components: { name: string; type: string; "bom-ref": string; manufacturer?: { name: string }; evidence?: { occurrences: { location: string }[] }; cryptoProperties: { assetType: string; algorithmProperties?: Record<string, unknown> } }[];
    dependencies: { ref: string; dependsOn: string[] }[];
    vulnerabilities: { id: string; affects: { ref: string }[] }[];
  };
  expect(bom.bomFormat).toBe("CycloneDX");
  expect(bom.specVersion).toBe("1.7");
  expect(bom.serialNumber).toMatch(/^urn:uuid:[0-9a-f-]{36}$/);
  expect(bom.metadata.properties).toContainEqual({ name: "nerdpoll:networks", value: "HQ devices" });
  const names = bom.components.map((component) => component.name);
  for (const name of ["TLS 1.3 at 192.0.2.1:443", "SSL 3.0 at 192.0.2.250:992", "TLS 1.2 at 192.0.2.22:25", "SSH 2.0 at 192.0.2.11:22", "access1.example.com", "RSA-1024 public key of access1.example.com", "RC4-128"]) expect(names, name).toContain(name);
  // Each version's own key exchange, where each asset is used, the devices, and what the findings affect.
  const component = (name: string) => bom.components.find((item) => item.name === name)!;
  const uses = (name: string) => bom.dependencies.find((item) => item.ref === component(name)["bom-ref"])!.dependsOn;
  expect(uses("TLS 1.3 at 192.0.2.1:443")).toContain(component("X25519MLKEM768")["bom-ref"]);
  expect(uses("TLS 1.2 at 192.0.2.1:443")).toContain(component("X25519")["bom-ref"]);
  expect(uses("TLS 1.2 at 192.0.2.1:443")).not.toContain(component("X25519MLKEM768")["bom-ref"]);
  expect(component("RSA-1024").evidence!.occurrences.map((item) => item.location)).toContain("192.0.2.21:8443");
  expect(bom.components.find((item) => item.type === "device" && item.name === "core1.example.com")!.manufacturer).toEqual({ name: "Cisco" });
  expect(bom.vulnerabilities.find((item) => item.id === "tls-ssl3")!.affects).toEqual([{ ref: component("SSL 3.0 at 192.0.2.250:992")["bom-ref"] }]);
  await menu.click();
  const [older] = await Promise.all([page.waitForEvent("download"), overview.getByRole("link", { name: /^CycloneDX 1\.6/ }).click()]);
  const bom16 = JSON.parse(readFileSync(await older.path(), "utf8")) as typeof bom;
  expect(bom16.specVersion).toBe("1.6");
  expect(bom16.components.map((item) => item.name)).toEqual(names);
  expect(bom.components.find((component) => component.name === "X25519MLKEM768")!.cryptoProperties.algorithmProperties).toMatchObject({ primitive: "kem", nistQuantumSecurityLevel: 3 });
  expect(bom.components.find((component) => component.name === "X25519")!.cryptoProperties.algorithmProperties).toMatchObject({ primitive: "key-agree", nistQuantumSecurityLevel: 0 });
  // The link follows the picker: all networks.
  await overview.getByRole("combobox", { name: "Network" }).selectOption("");
  await menu.click();
  await expect(cbomLink).toHaveAttribute("href", "/api/crypto/cbom");

  const csv = async () => {
    const link = page.getByRole("tabpanel").getByRole("link", { name: "Export CSV" });
    const [file] = await Promise.all([page.waitForEvent("download"), link.click()]);
    return { name: file.suggestedFilename(), lines: readFileSync(await file.path(), "utf8").split("\r\n").filter(Boolean) };
  };
  // Findings: Critical, as the list shows it, not only one page.
  await page.goto(`/crypto?networkId=${networkId}&severity=critical`);
  await expect(page.locator("main .findings-table tbody tr.finding-row")).toHaveCount(2);
  const findings = await csv();
  expect(findings.name).toBe("nerdpoll-crypto-findings.csv");
  expect(findings.lines[0]).toBe("severity,rule,title,about,detail,network,device,certificate_fingerprint_sha256,fix,source,device_interface,held_by,accepted_by,accepted_at,accepted_reason,accepted_until");
  expect(findings.lines.slice(1).map((line) => line.split(",").slice(0, 2).join(" "))).toEqual(["critical tls-ssl3", "critical certificate-expired"]);
  // Endpoints that take SSL 3.0, TLS 1.0, or 1.1.
  await page.goto(`/crypto?tab=endpoints&networkId=${networkId}&tlsVersion=legacy`);
  const endpoints = await csv();
  expect(endpoints.name).toBe("nerdpoll-crypto-endpoints.csv");
  expect(endpoints.lines[0]).toMatch(/^network,device,address,port,transport,service,protocol,starttls,tls_versions,/);
  expect(endpoints.lines).toHaveLength(5);
  for (const line of endpoints.lines.slice(1)) {
    expect(line).toContain("TLS 1.0");
    expect(line).toMatch(/^HQ devices,[^,]*,[\d.]+,\d+,tcp,/);
  }
  // Expired certificates: access1's, with its days left below zero.
  await page.goto(`/crypto?tab=certificates&networkId=${networkId}&expires=expired`);
  const certificates = await csv();
  expect(certificates.name).toBe("nerdpoll-crypto-certificates.csv");
  expect(certificates.lines).toHaveLength(2);
  expect(certificates.lines[1]).toMatch(/^access1\.example\.com,CN=access1\.example\.com,/);
  expect(certificates.lines[1]).toMatch(/,-\d+,RSA,1024,,sha1WithRSAEncryption,yes,no,1,/);
});

test("K33 an administrator cancels a crypto scan and keeps what it found; revoking cancels one too; a viewer reads but cannot start or cancel", { tag: "@quick" }, async ({ page, browser }) => {
  const client = api(page.request);
  // Slow enough to cancel: one connection a second.
  expect((await client.put("/settings", { cryptoConnectionsPerSecond: 1 })).status).toBe(200);
  const started = await client.post(`/networks/${networkId}/crypto-scan`, { scope: "all" });
  expect(started.status).toBe(202);
  const scanId = started.body.scan.id as number;

  // The viewer sees the inventory and the running scan, and no button to start or cancel one.
  const vera = await signedIn(browser, "vera");
  await vera.page.goto("/crypto?tab=scans");
  const veraRow = vera.page.locator("main tbody tr", { hasText: `Crypto scan ${scanId}` });
  await expect(veraRow).toContainText("running");
  await expect(veraRow.getByRole("button", { name: "Cancel scan" })).toHaveCount(0);
  await vera.page.goto("/networks?size=100");
  await expect(networkRow(vera.page, "HQ devices").locator(".crypto-allowed-pill")).toBeVisible();
  await expect(vera.page.getByRole("button", { name: "Crypto scan" })).toHaveCount(0);
  expect((await vera.client.post(`/networks/${networkId}/crypto-scan`, {})).status).toBe(403);
  expect((await vera.client.post(`/crypto/scans/${scanId}/cancel`)).status).toBe(403);
  expect(vera.watched.problems).toEqual([]);
  await vera.context.close();

  await page.goto("/crypto?tab=scans");
  const row = page.locator("main tbody tr", { hasText: `Crypto scan ${scanId}` });
  await row.getByRole("button", { name: "Cancel scan" }).click();
  expect(await answerYes(page)).toBe("Cancel the crypto scan of HQ devices? What it found so far is kept.");
  await expect(row.locator("td").nth(1)).toHaveText("cancelled");
  await row.getByRole("button", { name: "Log" }).click();
  const log = page.getByRole("dialog", { name: `Crypto scan ${scanId} · HQ devices` });
  await expect(log.locator(".banner-warn")).toHaveText("Cancelled by a user.");
  await expect(log.getByLabel("Crypto scan log")).toContainText("Cancelled. What was found before the cancel is kept.");
  await log.getByRole("button", { name: "Close" }).click();
  expect((await client.get("/crypto/summary")).body.summary.tlsEndpoints).toBeGreaterThanOrEqual(6);

  // Revoking the authorization cancels a running scan.
  const again = await client.post(`/networks/${networkId}/crypto-scan`, { scope: "all" });
  expect(again.status).toBe(202);
  const dialog = await editNetwork(page, "HQ devices");
  await dialog.getByRole("checkbox", { name: "Allow crypto scans of this network's addresses" }).uncheck();
  await expect(dialog.locator(".banner-warn")).toContainText("Saving revokes the authorization and cancels a running crypto scan of this network.");
  await dialog.getByRole("button", { name: "Save network" }).click();
  await expect(page.locator(".banner-ok")).toHaveText("Saved HQ devices.");
  expect((await finished(client, again.body.scan.id)).status).toBe("cancelled");
  await expect(networkRow(page, "HQ devices").getByRole("button", { name: "Crypto scan" })).toHaveCount(0);
  expect((await client.post(`/networks/${networkId}/crypto-scan`, {})).status).toBe(400);

  await page.goto("/audit");
  await expect(page.locator("main tbody tr", { hasText: "crypto.scan_cancel" }).first()).toBeVisible();
  await expect(page.locator("main tbody tr", { hasText: "network.crypto_revoke" }).first()).toContainText("HQ devices");
  // What the scans found stays readable.
  expect((await client.get("/crypto/endpoints")).body.total).toBeGreaterThanOrEqual(7);
});
