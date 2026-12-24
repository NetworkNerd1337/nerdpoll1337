// The CBOM over time (#188) and CBOMs from other tools (#189). The history is
// of a network of its own, "CBOM history", scanned first with core1 alone and
// then with ups1 too, whose old TLS is what drifted. The imported file stands
// for a source code scanner's and runs on HQ devices' core1. The file deletes
// the network, its webhook, and what it imported at the end.
import { readFileSync } from "node:fs";
import type { Locator, Page } from "@playwright/test";
import { NERDGRAM_URL, answerYes, api, ensureCryptoScanned, ensureNetwork, ensureUser, ensureV2c, expect, networkBody, signedIn, test, type Api } from "./lab.js";

test.describe.configure({ mode: "serial" });

let hqId = 0;
let historyId = 0;
let limits: Record<string, unknown> = {};

const cryptoScan = async (client: Api) => {
  const started = await client.post(`/networks/${historyId}/crypto-scan`, { scope: "all" });
  expect(started.status, JSON.stringify(started.body)).toBe(202);
  await expect.poll(async () => (await client.get(`/crypto/scans/${started.body.scan.id}`)).body.scan.status, { timeout: 60_000 }).toBe("completed");
};
const target = async (client: Api, targets: string) => {
  const network = (await client.get("/networks")).body.items.find((item: { id: number }) => item.id === historyId) as object;
  expect((await client.put(`/networks/${historyId}`, { ...networkBody(network), targets, cryptoAllowed: true })).status).toBe(200);
};

test.beforeAll(async ({ browser }) => {
  const admin = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(admin.request);
  hqId = await ensureCryptoScanned(client);
  await ensureUser(client, "vera");
  const { settings } = (await client.get("/settings")).body;
  limits = Object.fromEntries(["cryptoConnectionsPerSecond", "cryptoMaxInFlight", "cryptoPerHost", "cryptoTimeoutMs"].map((key) => [key, settings[key]]));
  expect((await client.put("/settings", { cryptoConnectionsPerSecond: 500, cryptoMaxInFlight: 64, cryptoPerHost: 8, cryptoTimeoutMs: 1500 })).status).toBe(200);
  historyId = await ensureNetwork(client, "CBOM history", { site: "Lab", targets: "192.0.2.1", snmpCredentialIds: [await ensureV2c(client)], cryptoAllowed: true });
  await cryptoScan(client);
  await admin.close();
});

test.afterAll(async ({ browser }) => {
  const admin = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(admin.request);
  await client.put("/settings", limits);
  for (const item of (await client.get("/crypto/cbom/imports")).body.items as { id: number }[]) await client.del(`/crypto/cbom/imports/${item.id}`);
  for (const item of (await client.get("/webhooks")).body.items as { id: number; name: string }[]) if (item.name === "Lab drift") await client.del(`/webhooks/${item.id}`);
  await client.del(`/networks/${historyId}`);
  await admin.close();
});

const panel = (page: Page) => page.getByRole("tabpanel");
const rows = (page: Page, table: string) => panel(page).locator(`table.${table} > tbody > tr`);
const changes = (page: Page) => page.getByRole("region", { name: "What changed" });

async function saved(page: Page, link: Locator): Promise<{ name: string; text: string }> {
  const [file] = await Promise.all([page.waitForEvent("download"), link.click()]);
  return { name: file.suggestedFilename(), text: readFileSync(await file.path(), "utf8") };
}

test("K77 History draws each measure after every crypto scan, says what the last one changed, and a webhook tells what got worse", async ({ page }) => {
  const client = api(page.request);
  // One scan is one snapshot, with nothing to compare it with yet.
  await page.goto("/cbom?tab=history");
  await rows(page, "history-table").filter({ hasText: "CBOM history" }).getByRole("button", { name: "CBOM history" }).click();
  await expect(panel(page)).toContainText("One snapshot so far. The trend starts with the next crypto scan.");
  await expect(changes(page).locator(".empty")).toHaveText("Nothing changed: the same cryptography at the same places.");

  const hook = await client.post("/webhooks", { name: "Lab drift", url: `${NERDGRAM_URL}/hook/ok/drift/placeholder`, format: "slack", events: ["crypto.drift"], allowHttp: true });
  expect(hook.status, JSON.stringify(hook.body)).toBe(201);
  await target(client, "192.0.2.1\n192.0.2.250");
  await cryptoScan(client);
  const told = async () => ((await (await page.request.get(`${NERDGRAM_URL}/hook/received`)).json()).items as { path: string; body: { text?: string } | null }[]).filter((item) => item.path === "/hook/ok/drift/placeholder").map((item) => item.body?.text ?? "");
  await expect.poll(told, { timeout: 15_000 }).toHaveLength(1);
  const [text] = await told();
  expect(text).toMatch(/^\*NerdPoll1337 · CBOM history: \d+ cryptography drifts\*/);
  expect(text).toContain("RC4-128 is new on this network (broken or too weak today; NIST's transition does not allow it): at 192.0.2.250:992");
  expect(text).toContain("192.0.2.250:443 is new and cannot meet NIST's transition");

  await page.reload();
  const [now, before] = (await client.get(`/crypto/cbom/snapshots?networkId=${historyId}`)).body.items as { id: number; counts: { endpoints: number; postQuantum: number; assets: { weak: number }; policies: { nist: { fails: number } } } }[];
  expect(before!.counts.assets.weak).toBe(0);
  const share = (part: number, counts: { endpoints: number }) => Math.round((part / counts.endpoints) * 100);
  const charts = panel(page).locator("figure.trend");
  await expect(charts.locator(".trend-title")).toHaveText(["Take post-quantum key exchange", "Can meet NIST's transition today", "Broken assets"]);
  await expect(charts.locator(".trend-figure strong")).toHaveText([`${share(now!.counts.postQuantum, now!.counts)}%`, `${share(now!.counts.endpoints - 2, now!.counts)}%`, String(now!.counts.assets.weak)]);
  await expect(charts.nth(2)).toContainText(`Up ${now!.counts.assets.weak} since`);
  // Each point's numbers on hover.
  const plot = charts.nth(1).locator(".trend-plot");
  await plot.hover({ position: { x: 2, y: 40 } });
  await expect(plot.locator(".trend-tip")).toContainText(`${before!.counts.endpoints} of ${before!.counts.endpoints} endpoints`);

  // What the last scan changed is there without choosing.
  await expect(changes(page).getByLabel("Compare from")).toHaveValue(String(before!.id));
  await expect(changes(page).getByLabel("Compare to")).toHaveValue(String(now!.id));
  const all = (await client.get(`/crypto/cbom/compare?from=${before!.id}&to=${now!.id}&pageSize=200`)).body as { counts: { added: number; changed: number; gone: number } };
  expect(all.counts.gone).toBe(0);
  await expect(changes(page).getByRole("group", { name: "Change" }).getByRole("button")).toHaveText([`All ${all.counts.added + all.counts.changed}`, `New ${all.counts.added}`, `Changed ${all.counts.changed}`, "Gone 0"]);
  await expect(changes(page).getByRole("navigation", { name: "Change pages" }).locator(".pager-count")).toHaveText(`1–10 of ${all.counts.added + all.counts.changed}`);
  await changes(page).getByRole("button", { name: /^New/ }).click();
  await changes(page).getByRole("combobox", { name: "Quantum status" }).selectOption("weak");
  await changes(page).getByRole("searchbox", { name: "Search changes" }).fill("rc4-128");
  await changes(page).getByRole("searchbox", { name: "Search changes" }).press("Enter");
  await expect(rows(page, "history-changes")).toHaveCount(1);
  await expect(rows(page, "history-changes")).toContainText("Seen at192.0.2.250:992");
  const csv = await saved(page, changes(page).getByRole("link", { name: "Export CSV" }));
  expect(csv.name).toBe("nerdpoll-cbom-changes.csv");
  expect(csv.text.trim().split("\r\n")[1]).toMatch(/^added,RC4-128,algorithm,/);
  await rows(page, "history-changes").getByRole("button", { name: "RC4-128" }).click();
  await expect(page.getByRole("dialog", { name: "RC4-128" })).toBeVisible();

  // Prometheus reads the same counts.
  const metrics = await (await page.request.get("/api/metrics")).text();
  expect(metrics).toContain(`nerdpoll_cbom_assets{network="CBOM history",quantum="weak"} ${now!.counts.assets.weak}\n`);
  expect(metrics).toContain('nerdpoll_cbom_policy_endpoints{network="CBOM history",policy="nist",state="fails"} 2\n');
});

test("K78 an administrator keeps the CBOM of a moment under a label, downloads it, compares it with now, and deletes it; a viewer only reads", async ({ page, browser }) => {
  const client = api(page.request);
  await page.goto(`/cbom?tab=history&networkId=${historyId}`);
  await panel(page).getByRole("button", { name: "Take a snapshot" }).click();
  const dialog = page.getByRole("dialog", { name: "Take a snapshot" });
  await dialog.getByLabel("Label").fill("Before the TLS change");
  await dialog.getByRole("button", { name: "Take snapshot" }).click();
  await expect(dialog).toHaveCount(0);
  const kept = rows(page, "history-table").filter({ hasText: "Kept by admin: Before the TLS change" });
  await expect(kept).toHaveCount(1);
  const file = await saved(page, kept.getByRole("link", { name: /^Download the CBOM of/ }));
  expect(file.name).toMatch(/^nerdpoll-cbom-CBOM_history-\d{4}-\d{2}-\d{2}\.cdx\.json$/);
  expect(JSON.parse(file.text)).toMatchObject({ bomFormat: "CycloneDX", specVersion: "1.7" });

  // ups1 leaves the network: what only it had is gone.
  await target(client, "192.0.2.1");
  await cryptoScan(client);
  await page.reload();
  await kept.getByRole("button", { name: /^Compare the snapshot of .* with now$/ }).click();
  await expect(changes(page).getByLabel("Compare to")).toHaveValue("now");
  await changes(page).getByRole("button", { name: /^Gone/ }).click();
  await changes(page).getByRole("searchbox", { name: "Search changes" }).fill("rc4-128");
  await changes(page).getByRole("searchbox", { name: "Search changes" }).press("Enter");
  await expect(rows(page, "history-changes")).toHaveCount(1);
  await expect(rows(page, "history-changes")).toContainText("Was at192.0.2.250:992");

  const { context, page: viewer } = await signedIn(browser, "vera");
  await viewer.goto(`/cbom?tab=history&networkId=${historyId}`);
  await expect(rows(viewer, "history-table")).toHaveCount(4);
  await expect(panel(viewer).getByRole("button", { name: /^(Take|Delete)/ })).toHaveCount(0);
  await viewer.goto("/cbom?tab=imported");
  await expect(panel(viewer).locator(".empty")).toContainText("No CBOM from another tool yet.");
  await expect(panel(viewer).getByRole("button", { name: "Import a CBOM" })).toHaveCount(0);
  await context.close();

  await kept.getByRole("button", { name: "Delete" }).click();
  expect(await answerYes(page)).toMatch(/^Delete the snapshot of .*\? The trend loses its point, and it can no longer be compared\.$/);
  await expect(kept).toHaveCount(0);
  const audit = (await client.get("/audit?search=crypto.snapshot")).body.items as { action: string; target: string }[];
  expect(audit.slice(0, 2).map((entry) => [entry.action, entry.target])).toEqual([["crypto.snapshot_delete", "CBOM history"], ["crypto.snapshot", "CBOM history"]]);
});

const algorithm = (name: string, properties: object, location: string, line: number) => ({ type: "cryptographic-asset", "bom-ref": name, name, cryptoProperties: { assetType: "algorithm", algorithmProperties: properties }, evidence: { occurrences: [{ location, line }] } });
const payments = (weak: boolean) => ({
  bomFormat: "CycloneDX",
  specVersion: "1.6",
  metadata: { component: { type: "application", name: "payments-api", version: weak ? "1.4.2" : "1.5.0" }, tools: { components: [{ type: "application", name: "example-scanner", version: "2.0" }] } },
  components: [algorithm("AES", { primitive: "ae", parameterSetIdentifier: "256", mode: "gcm" }, "src/Vault.java", 42), ...(weak ? [algorithm("MD5", { primitive: "hash" }, "src/Legacy.java", 118)] : [])],
});
const asFile = (name: string, value: unknown) => ({ name, mimeType: "application/json", buffer: Buffer.from(typeof value === "string" ? value : JSON.stringify(value)) });

test("K79 a CBOM from a source code scanner joins the network's: its assets, marked and at their lines of code, the policies, and the download", async ({ page }) => {
  await page.goto("/cbom?tab=imported");
  await panel(page).getByRole("button", { name: "Import a CBOM" }).click();
  const dialog = page.getByRole("dialog", { name: "Import a CBOM" });
  await dialog.getByLabel("CycloneDX file").setInputFiles(asFile("notes.json", "not json"));
  await expect(dialog.locator(".banner-error")).toHaveText("notes.json is not a JSON file.");
  await dialog.getByLabel("CycloneDX file").setInputFiles(asFile("package.json", { name: "payments" }));
  await expect(dialog.getByLabel("Name")).toHaveValue("package");
  await dialog.getByRole("button", { name: "Import", exact: true }).click();
  await expect(dialog.locator(".banner-error")).toHaveText("This is not a CycloneDX file: bomFormat is not CycloneDX.");
  await dialog.getByLabel("Name").fill("");
  await dialog.getByLabel("CycloneDX file").setInputFiles(asFile("payments.cdx.json", payments(true)));
  await expect(dialog.getByLabel("Name")).toHaveValue("payments-api");
  await dialog.getByLabel("Runs on").fill("no such device");
  await dialog.getByRole("button", { name: "Import", exact: true }).click();
  await expect(dialog.locator(".banner-error")).toHaveText("Choose a device NerdPoll knows from the list, or leave the field empty.");
  await dialog.getByLabel("Runs on").fill("core1.example.com");
  await expect(page.locator("#import-devices option")).toHaveAttribute("value", "core1.example.com (192.0.2.1)");
  await dialog.getByLabel("Runs on").fill("core1.example.com (192.0.2.1)");
  await dialog.getByRole("button", { name: "Import", exact: true }).click();
  await expect(panel(page).locator(".banner-ok")).toHaveText("Imported payments-api: 2 assets, 1 broken, 0 quantum-vulnerable.");
  await expect(rows(page, "imports-table")).toHaveCount(1);
  await expect(rows(page, "imports-table")).toContainText("example-scanner 2.0");
  await expect(rows(page, "imports-table").getByRole("link", { name: "core1.example.com" })).toBeVisible();

  // Its assets: one the network shows too, one only the code has.
  await rows(page, "imports-table").getByRole("button", { name: "payments-api", exact: true }).click();
  await expect(rows(page, "cbom-table")).toHaveCount(2);
  await expect(rows(page, "cbom-table").filter({ hasText: "MD5" })).toContainText("Imported");
  await expect(rows(page, "cbom-table").filter({ hasText: "AES-256-GCM" })).toContainText("Network and imported");
  await rows(page, "cbom-table").filter({ hasText: "AES-256-GCM" }).getByRole("button", { name: /^Details/ }).click();
  const detail = page.getByRole("dialog", { name: "AES-256-GCM" });
  await expect(detail.getByRole("heading", { name: "In payments-api (1)" })).toBeVisible();
  await expect(detail).toContainText("src/Vault.java:42");
  await page.keyboard.press("Escape");
  await page.goto(`/cbom?networkId=${hqId}`);
  await panel(page).getByRole("combobox", { name: "Source" }).selectOption("both");
  await expect(rows(page, "cbom-table")).toHaveCount(1);

  // The policies hold it to the same rules, beside the endpoints.
  await page.getByRole("tab", { name: "Policies" }).click();
  await expect(panel(page).locator(".policy-verdict")).toContainText("1 of 1 imported CBOM uses what it does not allow.");
  const judged = panel(page).locator("section", { has: page.getByRole("heading", { name: "Imported CBOMs (1)" }) }).locator("tbody tr");
  await expect(judged).toContainText("Does not meet it");
  await expect(judged).toContainText("ReplaceMD5");

  await page.getByRole("button", { name: "Download CBOM" }).click();
  const joined = await saved(page, page.getByRole("link", { name: /^With imported CBOMs/ }));
  expect(joined.text).toContain("src/Legacy.java:118");
  await page.getByRole("button", { name: "Download CBOM" }).click();
  const own = await saved(page, page.getByRole("link", { name: /^CycloneDX 1\.7/ }));
  expect(own.text).not.toContain("payments-api");
});

test("K80 the same name replaces an imported CBOM, as a pipeline would; it can be renamed, moved, and deleted", async ({ page }) => {
  const client = api(page.request);
  await page.goto("/cbom?tab=imported");
  await panel(page).getByRole("button", { name: "Import a CBOM" }).click();
  const dialog = page.getByRole("dialog", { name: "Import a CBOM" });
  await dialog.getByLabel("CycloneDX file").setInputFiles(asFile("payments.cdx.json", payments(false)));
  await expect(dialog).toContainText("A CBOM of this name is imported already: this file replaces it.");
  await dialog.getByRole("button", { name: "Import", exact: true }).click();
  await expect(panel(page).locator(".banner-ok")).toHaveText("Replaced payments-api: 1 asset, 0 broken, 0 quantum-vulnerable.");
  await expect(rows(page, "imports-table")).toHaveCount(1);
  await expect(rows(page, "imports-table"), "it stays on its device").toContainText("core1.example.com");
  await page.goto(`/cbom?tab=policies&networkId=${hqId}`);
  await expect(panel(page)).toContainText("Meets it");

  await page.goto("/cbom?tab=imported");
  await panel(page).getByRole("button", { name: "Edit payments-api" }).click();
  const edit = page.getByRole("dialog", { name: "Edit payments-api" });
  await edit.getByLabel("Name").fill("Payments");
  await edit.getByLabel("Runs on").fill("");
  await edit.getByRole("button", { name: "Save import" }).click();
  await expect(panel(page).locator(".banner-ok")).toHaveText("Saved Payments.");
  await expect(rows(page, "imports-table")).toContainText("No device");
  await page.getByRole("combobox", { name: "Network" }).selectOption({ label: "HQ devices" });
  await expect(panel(page)).toContainText("No imported CBOM runs on a device of this network. All networks shows the one there is.");
  await page.getByRole("combobox", { name: "Network" }).selectOption("");

  await rows(page, "imports-table").getByRole("button", { name: "Delete" }).click();
  expect(await answerYes(page)).toBe("Delete Payments? Its assets leave the CBOM and the policies. The file it came from is not touched.");
  await expect(panel(page).locator(".banner-ok")).toHaveText("Deleted Payments.");
  await expect(panel(page).locator(".empty")).toContainText("No CBOM from another tool yet.");
  const actions = ((await client.get("/audit?search=crypto.import")).body.items as { action: string }[]).map((entry) => entry.action);
  expect(actions.slice(0, 4)).toEqual(["crypto.import_delete", "crypto.import_update", "crypto.import", "crypto.import"]);
});
