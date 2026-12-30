import { api, answerYes, ensureNetwork, ensureV2c, expect, scan, test, waitForRun } from "./lab.js";

test.describe.configure({ mode: "serial" });

let hqRun = 0;

test("N1 Add network and Edit save a network; bad target lines are listed before saving", { tag: "@quick" }, async ({ page }) => {
  await ensureV2c(api(page.request));
  await page.goto("/networks?size=100");
  await page.getByRole("button", { name: "Add network" }).click();
  const modal = page.locator(".modal");
  await modal.getByLabel("Name", { exact: true }).fill("HQ");
  await modal.getByLabel("Site").fill("HQ");
  await modal.getByLabel("Targets").fill("192.0.2.0/24\nnot-an-address!");
  await expect(modal).toContainText("not-an-address!");
  await modal.getByLabel("Targets").fill("192.0.2.0/24");
  await modal.getByLabel("Exclusions").fill("192.0.2.200-192.0.2.210");
  await modal.getByLabel("Lab v2c").check();
  await modal.getByText("Also poll CDP, LLDP, OSPF, and BGP neighbors").click();
  await modal.getByRole("button", { name: "Save network" }).click();
  await expect(modal).toHaveCount(0);
  await expect(page.locator(".banner-ok")).toHaveText("Saved HQ.");
  const network = (await api(page.request).get("/networks")).body.items.find((item: { name: string }) => item.name === "HQ");
  expect(network).toMatchObject({ targets: "192.0.2.0/24", exclusions: "192.0.2.200-192.0.2.210", crawlNeighbors: true, site: "HQ" });
});

test("N2 the network form keeps what you typed through background refreshes, and Tab stays inside it", { tag: "@quick" }, async ({ page }) => {
  await page.goto("/networks?size=100");
  await page.locator("tr", { hasText: "HQ" }).getByRole("button", { name: "Edit" }).click();
  const modal = page.locator(".modal");
  await expect(modal.getByLabel("Name", { exact: true })).toBeFocused();
  await modal.getByLabel("Description").fill("Core, distribution, and access");
  // The Networks page refreshes every 10 seconds behind the dialog.
  await page.waitForTimeout(11_000);
  await expect(modal.getByLabel("Description")).toBeFocused();
  await expect(modal.getByLabel("Description")).toHaveValue("Core, distribution, and access");
  for (let i = 0; i < 40; i += 1) {
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => !!document.activeElement?.closest(".modal")), `Tab ${i + 1} left the dialog`).toBe(true);
  }
  await modal.getByRole("button", { name: "Save network" }).click();
  await expect(modal).toHaveCount(0);
  expect((await api(page.request).get("/networks")).body.items.find((item: { name: string }) => item.name === "HQ").description).toBe("Core, distribution, and access");
});

test("N3 Scan now opens the new scan; on a network already scanning it opens that scan", { tag: "@quick" }, async ({ page }) => {
  await page.goto("/networks?size=100");
  await page.locator("tr", { hasText: "HQ" }).getByRole("button", { name: "Scan now" }).click();
  await page.waitForURL(/\/scans\/\d+$/);
  hqRun = Number(page.url().split("/").pop());
  await page.goto("/networks?size=100");
  await page.locator("tr", { hasText: "HQ" }).getByRole("button", { name: "Scan now" }).click();
  await page.waitForURL(`**/scans/${hqRun}`);
  const runs = (await api(page.request).get("/scans")).body.items as { id: number }[];
  expect(runs.map((run) => run.id)).toEqual([hqRun]);
});

test("C2 a running scan's page updates its counters and log", { tag: "@quick" }, async ({ page }) => {
  await page.goto(`/scans/${hqRun}`);
  const stats = page.locator(".stats");
  await expect(stats).toContainText("Addresses probed");
  const before = await stats.innerText();
  await expect(stats).not.toHaveText(before, { timeout: 8_000 });
  await expect(page.getByRole("progressbar", { name: "Scan progress" }).or(page.getByLabel("Scan progress"))).toBeVisible();
  await expect(page.locator("main")).toContainText("core1.example.com");
});

test("C5 with the crawl on and an empty scope, the log names the neighbor outside the scope", { tag: "@quick" }, async ({ page }) => {
  const run = await waitForRun(api(page.request), hqRun);
  expect(run).toMatchObject({ status: "completed", devicesFound: 7 });
  await page.goto(`/scans/${hqRun}`);
  await expect(page.locator("main")).toContainText("not following 1 neighbor outside the crawl scope: isp-edge.example.net (203.0.113.1).");
});

test("C4 Scan again starts a new run and opens it", { tag: "@quick" }, async ({ page }) => {
  await page.goto(`/scans/${hqRun}`);
  await page.getByRole("button", { name: "Scan again" }).click();
  await page.waitForURL((url) => /\/scans\/\d+$/.test(url.pathname) && !url.pathname.endsWith(`/${hqRun}`));
  await expect(page.locator("main")).toContainText("running");
});

test("C3 Cancel scan asks first, then the run ends cancelled", { tag: "@quick" }, async ({ page }) => {
  const runId = Number(page.url().split("/").pop()) || (await api(page.request).get("/scans")).body.items[0].id;
  await page.goto(`/scans/${runId}`);
  const asked: string[] = [];
  await page.getByRole("button", { name: "Cancel scan" }).click();
  asked.push(await answerYes(page));
  await expect.poll(async () => (await api(page.request).get(`/scans/${runId}`)).body.run.status).toBe("cancelled");
  expect(asked).toEqual(["Cancel this scan of HQ? Devices it already found are kept."]);
  await expect(page.locator("main")).toContainText("cancelled");
});

test("C1 Scans lists runs newest first, filters by network, and pages", { tag: "@quick" }, async ({ page }) => {
  await page.goto("/scans");
  const rows = page.locator("tbody tr");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("cancelled");
  await expect(rows.nth(1)).toContainText("completed");
  // Two runs fit on one page, so no pager shows; E10 and E11 page a long list of runs.
  await expect(page.locator(".pager")).toHaveCount(0);
  const asked = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/scans");
  await page.goto("/scans?size=20&page=2");
  const query = new URL((await asked).url()).searchParams;
  expect([query.get("page"), query.get("pageSize")]).toEqual(["2", "20"]);
  await page.goto("/scans");
  await expect(rows).toHaveCount(2);
  const client = api(page.request);
  await ensureNetwork(client, "Never scanned", { targets: "192.0.2.240", snmpCredentialIds: [await ensureV2c(client)] });
  await page.reload();
  const status = page.getByRole("combobox", { name: "Status" });
  await status.selectOption("cancelled");
  await expect(rows).toHaveCount(1);
  await page.reload();
  await expect(status).toHaveValue("cancelled");
  await expect(rows).toHaveCount(1);
  const last = page.waitForRequest((request) => new URL(request.url()).searchParams.get("latest") === "true");
  await status.selectOption({ label: "Failed last time" });
  expect(new URL((await last).url()).searchParams.get("status")).toBe("failed");
  await expect(page.locator("main")).toContainText("No scan matches these filters.");
  await status.selectOption("");
  await page.getByRole("combobox", { name: "Network" }).selectOption({ label: "Never scanned" });
  await expect(page.locator("main")).toContainText("No scans yet. Start one from the Networks page.");
});

test("C6 a device that stops answering is marked unreachable, and the dashboard counts it", { tag: "@quick" }, async ({ page }) => {
  const client = api(page.request);
  const branch = await ensureNetwork(client, "Branch", { site: "Branch", targets: "198.51.100.0/28\n198.51.100.20", snmpTimeoutMs: 500, snmpCredentialIds: [await ensureV2c(client)] });
  expect((await scan(client, branch)).status).toBe("completed");
  // br-ap1 goes silent 5 seconds after its first poll.
  await page.waitForTimeout(5_500);
  expect((await scan(client, branch)).status).toBe("completed");
  const down = (await client.get("/devices?status=unreachable")).body.items.map((item: { name: string }) => item.name);
  expect(down).toEqual(["br-ap1.example.com"]);
  await page.goto("/dashboard");
  await expect(page.locator(".stats")).toContainText(/1\s*Unreachable/);
});

test("C7 no page or answer shows a community, passphrase, or password", { tag: "@quick" }, async ({ page }) => {
  const client = api(page.request);
  const secrets = ["placeholder-lab", "placeholder-ssh-1"];
  for (const path of ["/scans", `/scans/${hqRun}`, "/credentials", "/networks", "/devices", "/dashboard", "/audit"]) {
    const answer = JSON.stringify((await client.get(path)).body);
    for (const secret of secrets) expect(answer, `${path} contains a secret`).not.toContain(secret);
  }
  for (const path of [`/scans/${hqRun}`, "/credentials", "/networks", "/devices", "/audit"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    const text = await page.locator("main").innerText();
    for (const secret of secrets) expect(text, `${path} shows a secret`).not.toContain(secret);
  }
});

test("N4 Delete on a network asks first and keeps its devices without a network", { tag: "@quick" }, async ({ page }) => {
  const asked: string[] = [];
  await page.goto("/networks?size=100");
  await page.locator("tr", { hasText: "Branch" }).getByRole("button", { name: "Delete" }).click();
  asked.push(await answerYes(page));
  await expect(page.locator(".banner-ok")).toHaveText("Deleted Branch. Its devices stay in the inventory.");
  expect(asked).toEqual(["Delete the network Branch? Discovered devices stay in the inventory."]);
  const left = (await api(page.request).get("/devices?search=br-")).body.items as { networkId: number | null }[];
  expect(left).toHaveLength(3);
  for (const device of left) expect(device.networkId).toBeNull();
});
