// The CBOM page (#185 to #187): the assets of HQ devices' crypto scan and what
// depends on them, the policies, and the migration plan. The scan is the one
// 42-crypto.spec.ts runs; run alone, this file runs one. It sets your policy
// and HQ devices' priority, and puts both back at the end.
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { api, ensureHqDevices, ensureUser, expect, networkBody, signedIn, test, type Api } from "./lab.js";

test.describe.configure({ mode: "serial" });

const DEFAULT_LIMITS = { cryptoConnectionsPerSecond: 20, cryptoMaxInFlight: 16, cryptoPerHost: 2, cryptoTimeoutMs: 3000 };
const NO_RULES = { minTls: "", minRsaBits: 0, banned: [], postQuantumKeyExchange: false, maxCertificateDays: 0, quantumYear: 2035 };
let networkId = 0;
let coreId = 0;

async function ensureCryptoScan(client: Api): Promise<void> {
  if ((await client.get(`/crypto/plan?networkIds=${networkId}`)).body.summary.endpoints > 0) return;
  expect((await client.put("/settings", { cryptoConnectionsPerSecond: 500, cryptoMaxInFlight: 64, cryptoPerHost: 8, cryptoTimeoutMs: 1500 })).status).toBe(200);
  const network = (await client.get("/networks")).body.items.find((item: { id: number }) => item.id === networkId) as object;
  expect((await client.put(`/networks/${networkId}`, { ...networkBody(network), cryptoAllowed: true })).status).toBe(200);
  const started = await client.post(`/networks/${networkId}/crypto-scan`, { scope: "all" });
  expect(started.status, JSON.stringify(started.body)).toBe(202);
  await expect.poll(async () => (await client.get(`/crypto/scans/${started.body.scan.id}`)).body.scan.status, { timeout: 60_000 }).toBe("completed");
  expect((await client.put("/settings", DEFAULT_LIMITS)).status).toBe(200);
}

test.beforeAll(async ({ browser }) => {
  const admin = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(admin.request);
  networkId = await ensureHqDevices(client);
  await ensureUser(client, "vera");
  await ensureCryptoScan(client);
  coreId = (await client.get("/devices?search=core1.example.com")).body.items[0].id;
  await admin.close();
});

test.afterAll(async ({ browser }) => {
  const admin = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(admin.request);
  await client.put("/crypto/policy", NO_RULES);
  await client.put(`/crypto/plan/networks/${networkId}`, { priority: false, secretYears: 0 });
  await client.put(`/crypto/plan/devices/${coreId}`, { priority: null, secretYears: null });
  await admin.close();
});

const panel = (page: Page) => page.getByRole("tabpanel");
const rows = (page: Page, table: string) => panel(page).locator(`table.${table} > tbody > tr`);

test("K71 CBOM lists every asset once, the broken ones first; the bar, the filters, and the search agree; it exports what they match", { tag: "@quick" }, async ({ page }) => {
  const client = api(page.request);
  await page.goto("/dashboard");
  await page.locator("#sidebar").getByRole("link", { name: "CBOM" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "CBOM" })).toBeVisible();
  await page.getByRole("combobox", { name: "Network" }).selectOption({ label: "HQ devices" });
  await expect(page).toHaveURL(new RegExp(`/cbom\\?networkId=${networkId}$`));

  const all = (await client.get(`/crypto/cbom/assets?networkIds=${networkId}&pageSize=200`)).body as { total: number; counts: { quantum: Record<string, number> } };
  const { weak, vulnerable, partly, safe } = all.counts.quantum;
  expect(weak! + vulnerable! + partly! + safe!).toBe(all.total);
  await expect(panel(page).getByRole("img", { name: /^Assets by quantum status/ })).toHaveAttribute("aria-label", `Assets by quantum status: ${weak} Broken now, ${vulnerable} Quantum-vulnerable, ${partly} Key exchange safe, ${safe} Quantum-safe, 0 Not known`);
  await expect(panel(page).getByRole("button", { name: /^All/ })).toHaveText(`All ${all.total}`);
  await expect(rows(page, "cbom-table").first()).toContainText("3DES-EDE-CBC");
  await expect(rows(page, "cbom-table").first()).toContainText("Broken now");

  // A status, then a kind.
  await panel(page).getByRole("button", { name: /^Broken now/ }).click();
  await expect(panel(page).getByRole("navigation", { name: "Asset pages" }).locator(".pager-count")).toHaveText(`1–10 of ${weak}`);
  await panel(page).getByRole("combobox", { name: "Kind" }).selectOption("certificate");
  await expect(rows(page, "cbom-table")).toHaveCount(1);
  await expect(rows(page, "cbom-table")).toContainText("access1.example.com");
  await expect(rows(page, "cbom-table")).toContainText("80 bits");
  const [file] = await Promise.all([page.waitForEvent("download"), panel(page).getByRole("link", { name: "Export CSV" }).click()]);
  expect(file.suggestedFilename()).toBe("nerdpoll-cbom-assets.csv");
  const lines = readFileSync(await file.path(), "utf8").trim().split("\r\n");
  expect(lines).toHaveLength(2);
  expect(lines[1]).toMatch(/^access1\.example\.com,certificate,/);

  // An address finds what was seen there, under any name.
  await panel(page).getByRole("button", { name: "Clear filters" }).click();
  const search = panel(page).getByRole("searchbox", { name: "Search assets" });
  await search.fill("192.0.2.250:992");
  await search.press("Enter");
  await expect(rows(page, "cbom-table").filter({ hasText: "RC4-128" })).toHaveCount(1);
  await expect(rows(page, "cbom-table").filter({ hasText: "SSL 3.0 at 192.0.2.250:992" })).toHaveCount(1);
  // The address holds it all: a reload shows the same.
  await page.reload();
  await expect(search).toHaveValue("192.0.2.250:992");
  await expect(rows(page, "cbom-table").filter({ hasText: "RC4-128" })).toHaveCount(1);

  await page.getByRole("button", { name: "Download CBOM" }).click();
  await expect(page.getByRole("link", { name: /^CycloneDX 1\.7/ })).toHaveAttribute("href", `/api/crypto/cbom?networkIds=${networkId}`);

  // A network, then another tab at once, before the network has rendered: the tab opens for that network.
  await page.goto("/cbom");
  const network = page.getByRole("combobox", { name: "Network" });
  await expect(network.locator("option", { hasText: "HQ devices" })).toHaveCount(1);
  await network.evaluate((select: HTMLSelectElement, id) => {
    select.value = id;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((tab) => tab.textContent === "Policies")?.click();
  }, String(networkId));
  await expect(page).toHaveURL(/tab=policies/);
  await expect(page).toHaveURL(new RegExp(`networkId=${networkId}(&|$)`));
  await expect(network).toHaveValue(String(networkId));
});

test("K72 an asset's details say what stops if it is turned off, what the policies say, and what depends on it, each a step to the next", { tag: "@quick" }, async ({ page }) => {
  await page.goto(`/cbom?networkId=${networkId}&q=HMAC-SHA-1`);
  await panel(page).getByRole("button", { name: "Details of HMAC-SHA-1", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { level: 2 })).toHaveText("HMAC-SHA-1");
  const off = dialog.getByRole("region", { name: "If you turn it off" });
  await expect(off).toContainText(/2 of \d+ places would stop, with nothing to use instead\. The other \d+ would keep working\./);
  await off.getByRole("button", { name: "Show what would stop" }).click();
  await expect(off.locator("tbody tr")).toHaveCount(2);
  await expect(off.locator("tbody tr").first()).toContainText("192.0.2.250:443");
  await expect(off.locator("tbody tr").first()).toContainText("ups1.example.com");
  await expect(off.locator("tbody tr").first()).toContainText("encryption");
  const policies = dialog.locator(".cbom-verdicts li");
  await expect(policies.nth(0)).toContainText("NIST transition");
  await expect(policies.nth(0)).toContainText("Allowed");
  await expect(policies.nth(1)).toContainText("CNSA 2.0");
  await expect(policies.nth(1)).toContainText("Not allowed");
  // The devices are links; a protocol that uses it opens in its place.
  await expect(dialog.getByRole("link", { name: "core1.example.com" })).toHaveAttribute("href", `/devices/${coreId}`);
  const usedBy = dialog.locator("section", { has: page.getByRole("heading", { name: /^Used by/ }) });
  await usedBy.getByRole("button", { name: /^Show all/ }).click();
  await usedBy.getByRole("button", { name: "TLS 1.0 at 192.0.2.250:443" }).click();
  await expect(dialog.getByRole("heading", { level: 2 })).toHaveText("TLS 1.0 at 192.0.2.250:443");
  await expect(dialog).toContainText("TLS 1.0 or 1.1 offered");
  await dialog.getByRole("button", { name: "ups1.example.com", exact: true }).click();
  await expect(dialog.getByRole("heading", { level: 2 })).toHaveText("ups1.example.com");
  await expect(dialog.getByRole("region", { name: "If you turn it off" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // Nothing stops without X448: every place that takes it takes another group.
  await page.goto(`/cbom?networkId=${networkId}&q=X448`);
  await panel(page).getByRole("button", { name: "Details of X448", exact: true }).click();
  await expect(dialog.getByRole("region", { name: "If you turn it off" })).toContainText(/Nothing stops\. All \d+ places that offer X448 have something else to use\./);
});

test("K73 Policies says what NIST's transition and CNSA 2.0 allow today, in 2031, and in 2036, why not, and what to do on each endpoint", { tag: "@quick" }, async ({ page }) => {
  const client = api(page.request);
  const { policies } = (await client.get(`/crypto/cbom/policies?networkIds=${networkId}`)).body as { policies: { id: string; days: { counts: Record<string, number> }[] }[] };
  const [today, , last] = policies[0]!.days;
  const total = today!.counts.total!;
  expect(today!.counts.fails).toBe(4);
  expect(last!.counts.fails).toBe(total);
  await page.goto(`/cbom?networkId=${networkId}`);
  await page.getByRole("tab", { name: "Policies" }).click();
  const nist = page.getByRole("region", { name: "NIST transition" });
  await expect(nist.locator(".policy-day")).toHaveCount(3);
  await expect(nist.locator(".policy-day").first()).toContainText(`${total - 4} of ${total} can`);
  await expect(page.getByRole("region", { name: "CNSA 2.0" }).locator(".policy-day")).toHaveCount(3);
  await expect(page.getByRole("region", { name: "Your policy" })).toContainText("No rules yet.");
  await expect(panel(page).getByRole("status")).toContainText(`NIST transition today: 4 of ${total} endpoints cannot meet it`);

  // Why: the reasons, then the endpoints with what each lacks or must turn off.
  const issue = rows(page, "policy-issues").filter({ hasText: "RSA-1024" }).first();
  await expect(issue).toContainText("Not allowed");
  await expect(issue).toContainText("80 bits of strength, less than the 112 NIST requires (SP 800-131A)");
  await panel(page).getByRole("combobox", { name: "Result" }).selectOption("fails");
  await expect(rows(page, "policy-places")).toHaveCount(4);
  await expect(rows(page, "policy-places").filter({ hasText: "192.0.2.250:992" })).toContainText("Has no allowed protocol version, key exchange, encryption.");
  await panel(page).getByRole("combobox", { name: "Result" }).selectOption("partly");
  const starttls = rows(page, "policy-places").filter({ hasText: "192.0.2.22:389" });
  await expect(starttls.locator(".cbom-chip")).toHaveText(["X25519", "TLS 1.1", "TLS 1.0"]);

  // In 2036 nothing here is left: RSA and elliptic curves are disallowed.
  await nist.locator(".policy-day").nth(2).click();
  await expect(panel(page).getByRole("status")).toContainText(`NIST transition at the start of 2036: ${total} of ${total} endpoints cannot meet it`);
  const curve = rows(page, "policy-issues").filter({ hasText: "ECDSA-secp256r1" }).first();
  await expect(curve).toContainText("from Jan 1, 2036");
  // What it does not accept opens as an asset.
  await curve.getByRole("button").click();
  await expect(page.getByRole("tab", { name: "Assets" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("dialog").getByRole("heading", { level: 2 })).toHaveText("ECDSA-secp256r1");
});

test("K74 an administrator sets rules of their own, which are checked at once and recorded; a viewer reads them and cannot change them", { tag: "@quick" }, async ({ page, browser }) => {
  const client = api(page.request);
  await page.goto(`/cbom?tab=policies&networkId=${networkId}`);
  const card = page.getByRole("region", { name: "Your policy" });
  await card.getByRole("button", { name: "Set rules" }).click();
  const dialog = page.getByRole("dialog", { name: "Your policy" });
  await dialog.getByLabel("Oldest TLS version").selectOption("1.2");
  await dialog.getByLabel("Smallest RSA key").selectOption("2048");
  await dialog.getByLabel("Banned algorithms").fill("3DES\nrc4");
  await dialog.getByRole("button", { name: "Save rules" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(panel(page).getByRole("status")).toContainText("Your policy today: 4 of");
  const banned = rows(page, "policy-issues").filter({ hasText: "RC4-128" });
  await expect(banned).toContainText("Your policy does not allow rc4");
  await expect(rows(page, "policy-issues").filter({ hasText: "TLS 1.0" })).toContainText("Your policy starts at TLS 1.2");
  await panel(page).getByRole("combobox", { name: "Result" }).selectOption("fails");
  await expect(rows(page, "policy-places").filter({ hasText: "192.0.2.21:8443" })).toContainText("Has no allowed certificate.");
  expect((await client.get("/audit?search=crypto.policy")).body.items[0].detail).toContain('"banned":["3DES","rc4"]');
  // What a pipeline asks.
  expect((await client.get("/crypto/cbom/policies/own")).body.pass).toBe(false);

  // Edit shows what was set.
  await card.getByRole("button", { name: "Edit rules" }).click();
  await expect(dialog.getByLabel("Banned algorithms")).toHaveValue("3DES\nrc4");
  await dialog.getByRole("button", { name: "Cancel" }).click();

  const vera = await signedIn(browser, "vera");
  await vera.page.goto(`/cbom?tab=policies&networkId=${networkId}&policy=own`);
  await expect(vera.page.getByRole("tabpanel").getByRole("status")).toContainText("Your policy today: 4 of");
  await expect(vera.page.getByRole("button", { name: "Edit rules" })).toHaveCount(0);
  expect((await vera.client.put("/crypto/policy", { minTls: "" })).status).toBe(403);
  await vera.page.goto(`/cbom?tab=plan&networkId=${networkId}`);
  await expect(vera.page.getByRole("heading", { name: "The steps, in order" })).toBeVisible();
  await expect(vera.page.getByRole("button", { name: "Priorities and secrecy" })).toHaveCount(0);
  expect((await vera.client.put(`/crypto/plan/networks/${networkId}`, { priority: true, secretYears: 1 })).status).toBe(403);
  expect(vera.watched.problems.filter((problem) => !problem.includes("403"))).toEqual([]);
  await vera.context.close();
});

test("K75 Migration plan orders the steps with their dates, groups the work by software version, and says which version has ML-KEM", { tag: "@quick" }, async ({ page }) => {
  await page.goto(`/cbom?networkId=${networkId}`);
  await page.getByRole("tab", { name: "Migration plan" }).click();
  const steps = panel(page).locator(".plan-step");
  await expect(steps.locator("strong")).toHaveText([
    "Turn off SSL 3.0, TLS 1.0, TLS 1.1, and DTLS 1.0",
    "Replace RSA keys under 2048 bits",
    "Turn on TLS 1.3",
    "Turn on ML-KEM key exchange",
    "Replace certificates and host keys with ML-DSA",
    "Turn off key exchange without ML-KEM",
  ]);
  await expect(steps.nth(0)).toContainText("Now");
  await expect(steps.nth(2)).toContainText("By Jan 2, 2030");
  await expect(steps.nth(3)).toContainText("By Dec 31, 2035");

  // The tile's five, then the step's two.
  const tiles = page.getByRole("group", { name: "The plan at a glance" });
  await tiles.getByRole("button", { name: "To fix now: 5. Show them." }).click();
  await expect(rows(page, "plan-items")).toHaveCount(5);
  await steps.nth(1).getByRole("button").click();
  await expect(rows(page, "plan-items")).toHaveCount(2);
  await rows(page, "plan-items").filter({ hasText: "192.0.2.21:8443" }).getByRole("button", { name: /^Show the steps/ }).click();
  await expect(panel(page).locator(".plan-item-steps > li strong")).toHaveText([
    "Turn off SSL 3.0, TLS 1.0, TLS 1.1, and DTLS 1.0",
    "Replace RSA keys under 2048 bits",
    "Turn on TLS 1.3",
    "Turn on ML-KEM key exchange",
    "Replace certificates and host keys with ML-DSA",
  ]);
  await expect(panel(page).locator(".plan-item-steps > li").nth(1)).toContainText("Its certificate's key has 1024 bits");
  await panel(page).getByRole("button", { name: "Hide the steps of 192.0.2.21:8443" }).click();
  await expect(panel(page).locator(".plan-item-steps")).toHaveCount(0);
  await panel(page).getByRole("button", { name: "Clear filters" }).click();

  // The access switches' software has no ML-KEM yet; core1's newer release does.
  const platform = rows(page, "plan-platforms").filter({ hasText: "17.6.5" });
  await expect(platform).toContainText("Cisco C9300-48P");
  await expect(platform).toContainText("ML-KEM seen on 17.9.4a");
  await platform.getByRole("button", { name: /^Show the endpoints of/ }).click();
  await expect(panel(page)).toContainText("Platform: Cisco C9300-48P 17.6.5");
  await expect(panel(page).getByRole("heading", { name: "Endpoints (8)" })).toBeVisible();
  await expect(rows(page, "plan-items")).toHaveCount(8);
  const devices = await rows(page, "plan-items").locator("td:nth-child(2) a").allInnerTexts();
  expect([...new Set(devices)].sort()).toEqual(["access1.example.com", "access2.example.com"]);

  // The export holds what is listed, with the inventory fields.
  const [file] = await Promise.all([page.waitForEvent("download"), panel(page).getByRole("link", { name: "Export CSV" }).click()]);
  expect(file.suggestedFilename()).toBe("nerdpoll-migration-plan.csv");
  const lines = readFileSync(await file.path(), "utf8").trim().split("\r\n");
  expect(lines).toHaveLength(8 + 1);
  expect(lines[0]).toMatch(/^Network,Address,Service,Protocol,Device,Vendor,Model,Operating system,/);
});

test("K76 a network's data that must stay secret past the quantum computer shows as exposed, with the earlier dates; one device can differ", { tag: "@quick" }, async ({ page }) => {
  const client = api(page.request);
  await page.goto(`/cbom?tab=plan&networkId=${networkId}`);
  const tiles = page.getByRole("group", { name: "The plan at a glance" });
  await expect(tiles.getByRole("button", { name: /^Exposed to later decryption: 0\./ })).toBeVisible();
  await panel(page).getByRole("button", { name: "Priorities and secrecy" }).click();
  const dialog = page.getByRole("dialog", { name: "Priorities and secrecy" });
  await dialog.getByLabel("Years HQ devices's data stays secret").fill("25");
  await dialog.getByRole("button", { name: "Save priorities" }).click();
  await expect(dialog).toHaveCount(0);
  const { summary } = (await client.get(`/crypto/plan?networkIds=${networkId}`)).body as { summary: { endpoints: number; exposed: number; priority: number } };
  expect(summary.exposed).toBeGreaterThan(0);
  expect(summary.priority).toBe(summary.endpoints);
  await tiles.getByRole("button", { name: `Exposed to later decryption: ${summary.exposed}. Show them.` }).click();
  await expect(panel(page).getByRole("heading", { name: `Endpoints (${summary.exposed})` })).toBeVisible();
  await expect(rows(page, "plan-items").first()).toContainText("Exposed");
  await expect(rows(page, "plan-items").first()).toContainText("Priority");
  await expect(panel(page).locator(".plan-step", { hasText: "Turn on ML-KEM key exchange" })).toContainText(/priority systems: \d+ of \d+, by Dec 31, 2030/);

  // core1's SSH has no ML-KEM; its own data is not secret for long.
  const core = rows(page, "plan-items").filter({ hasText: "192.0.2.1:22" });
  await panel(page).getByRole("searchbox", { name: "Search the plan" }).fill("192.0.2.1:22");
  await panel(page).getByRole("searchbox", { name: "Search the plan" }).press("Enter");
  await core.getByRole("button", { name: /^Show the steps/ }).click();
  await panel(page).getByRole("button", { name: "Priority of core1.example.com" }).click();
  const device = page.getByRole("dialog", { name: "Priority of core1.example.com" });
  await device.getByLabel("Priority system").selectOption("false");
  await device.getByLabel("Data stays secret for, in years").fill("0");
  await device.getByRole("button", { name: "Save priority" }).click();
  await expect(device).toHaveCount(0);
  await expect(tiles.getByRole("button", { name: `Exposed to later decryption: ${summary.exposed - 1}. Show them.` })).toBeVisible();
  await expect(panel(page)).toContainText("No endpoint matches these filters.");
  const audit = (await client.get("/audit?search=crypto.plan")).body.items as { target: string; detail: string }[];
  expect(audit.slice(0, 2).map((entry) => [entry.target, entry.detail])).toEqual([
    ["core1.example.com", "not a priority system, data secret for 0 years"],
    ["HQ devices", "not a priority system, data secret for 25 years"],
  ]);
});
