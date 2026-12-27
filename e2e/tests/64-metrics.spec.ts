// Prometheus metrics (#50), read as Prometheus reads them: a request context
// with no cookies that sends only a viewer API token, made by tara (lab.ts
// tokenAdmin). The rows compare the numbers before and after a scan or a sync,
// so they hold whatever earlier rows did. They delete the token and the
// connection they make.
import { request as playwrightRequest, type APIRequestContext } from "@playwright/test";
import { BASE_URL } from "./ports.js";
import { NERDGRAM_TOKEN, NERDGRAM_URL, api, answerYes, ensureCryptoScanned, ensureHqDevices, ensureNetwork, expect, scan, test, tokenAdmin, type Api, openSettings } from "./lab.js";

test.describe.configure({ mode: "serial" });

let tara: Awaited<ReturnType<typeof tokenAdmin>>;
let prometheus: APIRequestContext;
let token = "";
let tokenId = 0;
let scrapes = 0;

test.beforeAll(async ({ browser }) => {
  tara = await tokenAdmin(browser);
  const created = await tara.client.post("/tokens", { name: "Prometheus", role: "viewer", expiresInDays: 30, code: await tara.codes.next() });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  token = created.body.secret;
  tokenId = created.body.token.id;
  // No cookies: the project's storage state would sign it in as the admin.
  prometheus = await playwrightRequest.newContext({ storageState: { cookies: [], origins: [] } });
});
test.afterAll(async () => {
  await prometheus.dispose();
  if (tokenId) await tara.client.del(`/tokens/${tokenId}`);
  await tara.context.close();
});
test.afterEach(() => expect(tara.watched.problems, "problems seen in the browser").toEqual([]));

/** Scrape as Prometheus does, and return each sample as `name{labels}` to its value. */
async function scrape(): Promise<Map<string, number>> {
  const response = await prometheus.get(`${BASE_URL}/api/metrics`, { headers: { Authorization: `Bearer ${token}` } });
  scrapes += 1;
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toBe("text/plain; version=0.0.4; charset=utf-8");
  const samples = new Map<string, number>();
  for (const line of (await response.text()).split("\n")) {
    const match = /^([a-z_]+(?:\{.*\})?) (\S+)$/.exec(line);
    if (match) samples.set(match[1]!, Number(match[2]));
  }
  return samples;
}

/** AWS prod as the AWS rows leave it: us-east-1 reads, eu-west-1 does not. */
async function ensureAwsProd(client: Api): Promise<number> {
  let credential = (await client.get("/credentials")).body.items.find((item: { name: string }) => item.name === "Lab AWS");
  if (!credential) {
    // The lab's placeholder key (server/test/fakeAws.ts). Not a real key.
    const created = await client.post("/credentials", { kind: "aws", name: "Lab AWS", username: "AKIAPLACEHOLDER00001", secrets: { secret: "placeholder-aws-secret-access-key-0001" } });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    credential = created.body.credential;
  }
  return ensureNetwork(client, "AWS prod", { kind: "aws", cloudCredentialId: credential.id, cloudScope: "us-east-1\neu-west-1" });
}

test("K13 a viewer token reads the Prometheus metrics: scans, devices by status, and AWS prod's unreadable region", async ({ page }) => {
  const client = api(page.request);
  const hq = await ensureHqDevices(client);
  const aws = await ensureAwsProd(client);
  // Prometheus has only its token: without it, the metrics are refused.
  expect((await prometheus.get(`${BASE_URL}/api/metrics`)).status()).toBe(401);
  const before = await scrape();

  expect((await scan(client, hq)).status).toBe("completed");
  expect((await scan(client, aws)).status).toBe("completed");
  const after = await scrape();

  expect(after.get('nerdpoll_network_info{network="HQ devices",kind="devices"}')).toBe(1);
  expect(after.get('nerdpoll_network_info{network="AWS prod",kind="aws"}')).toBe(1);
  const completed = 'nerdpoll_scans_total{network="HQ devices",status="completed"}';
  expect(after.get(completed)).toBe(before.get(completed)! + 1);
  const ran = 'nerdpoll_scan_duration_seconds_count{network="HQ devices"}';
  expect(after.get(ran)).toBe(before.get(ran)! + 1);
  expect(after.get('nerdpoll_last_scan_success{network="HQ devices"}')).toBe(1);
  expect(after.get('nerdpoll_last_successful_scan_timestamp_seconds{network="HQ devices"}')).toBeGreaterThan(Date.now() / 1000 - 120);
  // The device counts match the inventory.
  for (const status of ["up", "reachable", "unreachable"]) {
    const total = (await client.get(`/devices?networkId=${hq}&status=${status}`)).body.total as number;
    expect(after.get(`nerdpoll_devices{network="HQ devices",status="${status}"}`), status).toBe(total);
  }
  expect(after.get('nerdpoll_devices{network="HQ devices",status="up"}')).toBeGreaterThan(0);
  // AWS prod completed, but could not read eu-west-1.
  expect(after.get('nerdpoll_last_scan_success{network="AWS prod"}')).toBe(1);
  const errors = 'nerdpoll_cloud_collection_errors_total{network="AWS prod",provider="aws"}';
  expect(after.get(errors)).toBe(before.get(errors)! + 1);
  expect(after.get('nerdpoll_cloud_scopes_unread{network="AWS prod",provider="aws"}')).toBe(1);
  expect(after.get('nerdpoll_scans{status="running"}')).toBe(0);

  // A signed-in user can open it in the browser too.
  await page.goto("/api/metrics");
  await expect(page.locator("body")).toContainText("# TYPE nerdpoll_scans_total counter");
  await expect(page.locator("body")).toContainText('nerdpoll_devices{network="HQ devices",status="up"}');

  // The token's row shows each scrape; a read writes nothing to the audit log.
  await tara.page.goto("/tokens");
  await expect(tara.page.locator("main tbody tr", { hasText: "Prometheus" })).toContainText(`from 127.0.0.1 · ${scrapes} calls`);
  await tara.page.goto("/audit");
  await tara.page.getByLabel("Search the audit log").fill(token.slice(0, 11));
  await expect(tara.page.locator("main tbody tr", { hasText: "token.use" })).toHaveCount(0);
});

test("K14 Sync now shows in the NerdGram metrics, a sync that works as ok and one that fails as failed or partial", async ({ page }) => {
  const client = api(page.request);
  await ensureHqDevices(client);
  if (!(await client.get("/nerdgram")).body.items.some((item: { name: string }) => item.name === "Lab NerdGram")) {
    expect((await client.post("/nerdgram", { name: "Lab NerdGram", baseUrl: NERDGRAM_URL, allowHttp: true, token: NERDGRAM_TOKEN, folder: "Lab Diagrams" })).status).toBe(201);
  }
  // Nothing listens on port 9.
  const dead = await client.post("/nerdgram", { name: "Unreachable NerdGram", baseUrl: "http://127.0.0.1:9", allowHttp: true, token: "placeholder-unreachable-token", folder: "NerdPoll" });
  expect(dead.status, JSON.stringify(dead.body)).toBe(201);
  // Every network with devices fails there. A network with no devices is skipped, which counts as sent, so the sync is
  // partial when there is one, and failed when there is none.
  const networks = (await client.get("/networks")).body.items as { id: number }[];
  let empty = 0;
  for (const network of networks) if ((await client.get(`/devices?networkId=${network.id}`)).body.total === 0) empty += 1;
  const deadResult = empty > 0 ? "partial" : "failed";
  const before = await scrape();
  expect(before.get(`nerdpoll_consumer_syncs_total{consumer="Unreachable NerdGram",result="${deadResult}"}`)).toBe(0);
  expect(before.has('nerdpoll_consumer_last_sync_success{consumer="Unreachable NerdGram"}')).toBe(false);

  await openSettings(page);
  const card = page.locator("section", { has: page.locator("h2", { hasText: "NerdGram connections" }) });
  await card.locator("tbody tr", { hasText: "Lab NerdGram" }).getByRole("button", { name: "Sync now" }).click();
  await expect(card.locator(".banner-ok")).toContainText("to Lab NerdGram.");
  await card.locator("tbody tr", { hasText: "Unreachable NerdGram" }).getByRole("button", { name: "Sync now" }).click();
  await expect(card.locator(".banner-error")).toBeVisible();

  const after = await scrape();
  const ok = 'nerdpoll_consumer_syncs_total{consumer="Lab NerdGram",result="ok"}';
  expect(after.get(ok)).toBe(before.get(ok)! + 1);
  expect(after.get('nerdpoll_consumer_last_sync_success{consumer="Lab NerdGram"}')).toBe(1);
  expect(after.get('nerdpoll_consumer_last_sync_timestamp_seconds{consumer="Lab NerdGram"}')).toBeGreaterThan(Date.now() / 1000 - 120);
  expect(after.get(`nerdpoll_consumer_syncs_total{consumer="Unreachable NerdGram",result="${deadResult}"}`)).toBe(1);
  expect(after.get('nerdpoll_consumer_syncs_total{consumer="Unreachable NerdGram",result="ok"}')).toBe(0);
  expect(after.get('nerdpoll_consumer_last_sync_success{consumer="Unreachable NerdGram"}')).toBe(0);

  // A deleted connection drops out.
  const asked: string[] = [];
  await card.locator("tbody tr", { hasText: "Unreachable NerdGram" }).getByRole("button", { name: "Delete" }).click();
  asked.push(await answerYes(page));
  await expect(card.locator(".banner-ok")).toHaveText("Deleted Unreachable NerdGram.");
  expect(asked).toHaveLength(1);
  const gone = await scrape();
  expect([...gone.keys()].some((key) => key.includes("Unreachable NerdGram"))).toBe(false);
  expect(gone.get(ok)).toBe(after.get(ok));
});

test("K42 the metrics carry when each certificate an endpoint sends expires, and the crypto findings by network and severity as Crypto inventory counts them", async () => {
  const networkId = await ensureCryptoScanned(tara.client);
  const counts = (await tara.client.get(`/crypto/findings?networkId=${networkId}`)).body.counts as Record<string, number>;
  const samples = await scrape();
  for (const severity of ["critical", "high", "medium", "low"]) {
    expect(samples.get(`nerdpoll_crypto_findings{network="HQ devices",severity="${severity}"}`), severity).toBe(counts[severity]);
  }
  expect(counts.critical).toBeGreaterThan(0);
  // core1's certificate on 443, and the lab CA above it.
  const core1 = (await tara.client.get(`/crypto/endpoints/${(await tara.client.get(`/crypto/endpoints?networkId=${networkId}&address=192.0.2.1&port=443`)).body.items[0].id}`)).body.endpoint as {
    chain: { fingerprint: string; commonName: string; notAfter: string }[];
  };
  expect(core1.chain.map((cert) => cert.commonName)).toEqual(["core1.example.com", "NerdPoll Lab CA"]);
  core1.chain.forEach((cert, position) => {
    const key = `nerdpoll_crypto_certificate_expiry_timestamp_seconds{network="HQ devices",endpoint="192.0.2.1:443",chain_position="${position}",fingerprint="${cert.fingerprint}",subject="${cert.commonName}"}`;
    expect(samples.get(key), key).toBe(Math.floor(Date.parse(cert.notAfter) / 1000));
  });
  // access1's expired certificate is there too, in the past.
  const expired = [...samples.entries()].find(([key]) => key.includes('endpoint="192.0.2.21:8443",chain_position="0"'));
  expect(expired![1]).toBeLessThan(Date.now() / 1000);
});
