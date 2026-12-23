// Scans resume after NerdPoll restarts (#110). The lab stops its scan
// services as NerdPoll stops on SIGTERM and starts new ones, as NerdPoll does
// on its next start (POST /lab/restart-scans). "Restart lab" is 24 silent
// addresses, one at a time, each taking the 500 ms SNMP timeout: about 12 s.
import { api, ensureNetwork, ensureV2c, expect, NERDGRAM_URL, test } from "./lab.js";

test("K61 a scan running when NerdPoll restarts carries on from where it stopped, says so in its log, and is marked Resumed", async ({ page }) => {
  const client = api(page.request);
  const credentialId = await ensureV2c(client);
  await ensureNetwork(client, "Restart lab", { site: "Lab", targets: "203.0.113.160-183", snmpCredentialIds: [credentialId], snmpTimeoutMs: 500, snmpRetries: 0, concurrency: 1 });
  await page.goto("/networks?size=100");
  await page.locator("tr", { hasText: "Restart lab" }).getByRole("button", { name: "Scan now" }).click();
  await page.waitForURL(/\/scans\/\d+$/);
  const runId = Number(page.url().split("/").pop());
  await expect.poll(async () => (await client.get(`/scans/${runId}`)).body.run.hostsDone, { timeout: 20_000 }).toBeGreaterThanOrEqual(5);

  const restarted = await page.request.post(`${NERDGRAM_URL}/lab/restart-scans`);
  expect(restarted.ok()).toBe(true);
  expect((await restarted.json()).resumed).toBeGreaterThanOrEqual(1);

  const head = page.locator(".page-head");
  await expect(head.locator(".pill")).toHaveText("completed", { timeout: 30_000 });
  const tag = head.locator(".tag-resumed");
  await expect(tag).toHaveText("↻ Resumed");
  await expect(tag).toHaveAttribute("title", "NerdPoll restarted while this scan ran, and the scan carried on where it stopped (once).");
  const log = page.getByLabel("Scan log", { exact: true });
  await expect(log).toContainText("Scanning 24 addresses with 1 SNMP credential.");
  await expect(log).toContainText("NerdPoll is stopping: this scan stops here, and resumes where it left off when NerdPoll starts again.");
  await expect(log).toContainText("NerdPoll stopped while this scan ran, and started again: the scan resumes.");
  await expect(log).toContainText(/\d+ addresses of 24 were done before the restart, with 0 devices found; carrying on from 203\.0\.113\.1[6-8]\d\./);
  const stats = page.locator(".stats");
  await expect(stats).toContainText("24/24");
  const run = (await client.get(`/scans/${runId}`)).body.run;
  expect(run).toMatchObject({ status: "completed", resumes: 1, hostsDone: 24, hostsTotal: 24 });

  // The Scans list marks the run Resumed beside its status.
  await page.goto("/scans");
  const row = page.locator("tr", { has: page.getByText(`Run ${runId}`, { exact: true }) });
  await expect(row.locator(".pill")).toHaveText("completed");
  await expect(row.locator(".tag-resumed")).toHaveText("↻ Resumed");
});
