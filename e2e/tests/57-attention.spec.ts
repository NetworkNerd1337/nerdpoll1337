// The dashboard's Needs attention card (#258), and which devices answer to a credential (#264). It counts what the
// files before it left in the lab, and adds one credential of its own, taken away at the end.
import { api, confirmDialog, ensureCryptoScanned, ensureHqDevices, ensureNetwork, ensureUser, ensureV2c, expect, signedIn, test, type Api } from "./lab.js";

type Attention = { lines: { id: string; count: number }[]; notChecked: string[]; expiringDays: number; changes: { total: number; summary: string } };
const attention = async (client: Api) => (await client.get("/dashboard")).body.attention as Attention;

test("D24 Needs attention opens a list of as many for each line, and says what was not checked", async ({ page, browser }) => {
  const client = api(page.request);
  await ensureCryptoScanned(client);
  const now = await attention(client);
  expect(now.lines.map((line) => line.id)).toEqual(expect.arrayContaining(["findings", "certificates"]));
  await page.goto("/dashboard");
  const card = page.locator("#dashboard-attention");
  await expect(card.locator(".attention-line")).toHaveCount(now.lines.length);
  await expect(card.locator(".attention-line strong")).toHaveText(now.lines.map((line) => line.count.toLocaleString("en-US")));
  // Above the device table.
  const [above, below] = await Promise.all([card.boundingBox(), page.locator("#dashboard-devices").boundingBox()]);
  expect(above!.y).toBeLessThan(below!.y);
  await expect(page.locator(".attention-changes")).toContainText(now.changes.total ? now.changes.summary : "none");

  const LISTS: Record<string, { api: string; heading: string }> = {
    findings: { api: "/api/crypto/findings", heading: "Crypto inventory" },
    certificates: { api: "/api/crypto/certificates", heading: "Crypto inventory" },
    hostKeys: { api: "/api/devices", heading: "Devices" },
    plans: { api: "/api/checks", heading: "Checks" },
    configRules: { api: "/api/configs/rules/results", heading: "Configurations" },
    stale: { api: "/api/devices", heading: "Devices" },
    scans: { api: "/api/scans", heading: "Scans" },
  };
  for (const [at, line] of now.lines.entries()) {
    const list = LISTS[line.id];
    if (!list) continue;
    await page.goto("/dashboard");
    // The list's own request: the one with a page.
    const answered = page.waitForResponse((response) => new URL(response.url()).pathname === list.api && new URL(response.url()).searchParams.has("page"));
    await card.locator(".attention-line").nth(at).click();
    await expect(page.locator("h1")).toHaveText(list.heading);
    expect((await (await answered).json()).total, line.id).toBe(line.count);
  }
  await page.goto("/dashboard");
  await page.getByRole("link", { name: "Changes since the last scan" }).click();
  await expect(page.locator("h1")).toHaveText("Changes");

  // Every line on a phone, in both themes: inside the page.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/dashboard");
  await expect(card.locator(".attention-line").first()).toBeVisible();
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => localStorage.setItem("nerdpoll.appearance", value), theme);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(card.locator(".attention-line").first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  }

  // The lines this lab may have nothing for: each still opens its list with the filter chosen.
  await page.setViewportSize({ width: 1280, height: 800 });
  const rest = ["hostKeys", "configRules", "stale", "scans", "outputs", "names"].map((id) => ({ id, count: 1 }));
  await page.route("**/api/dashboard", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), attention: { ...now, lines: rest } } });
  });
  const status = page.locator("main").getByLabel("Status", { exact: true });
  for (const [line, heading, chosen] of [["1 device presented another SSH host key", "Devices", "hostkey"], ["1 time a device breaks a configuration rule", "Configurations", ""], ["1 stale device", "Devices", "stale"], ["1 network whose last scan failed", "Scans", "lastfailed"], ["1 output that failed last time", "Settings", ""], ["1 suggested name waiting for a decision", "Devices", ""]] as const) {
    await page.goto("/dashboard");
    await card.getByRole("link", { name: line.replace(/^1 /, "") }).click();
    await expect(page.locator("h1")).toContainText(heading);
    if (chosen) await expect(status).toHaveValue(chosen);
  }
  await expect(page.getByRole("tab", { name: "Unknown hosts" })).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(/status=suggested/);
  await page.unrouteAll({ behavior: "wait" });

  await ensureUser(client, "vera");
  const vera = await signedIn(browser, "vera");
  expect((await attention(api(vera.page.request))).lines.filter((line) => line.id === "outputs" || line.id === "names")).toEqual([]);
  // A new install: nothing was looked at, so nothing is said to be well.
  await vera.page.route("**/api/dashboard", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), attention: { lines: [], notChecked: ["discovery", "crypto", "plans"], expiringDays: 30, changes: { total: 0, summary: "" } } } });
  });
  await vera.page.goto("/dashboard");
  await expect(vera.page.locator("#dashboard-attention")).toContainText("Nothing has been checked yet");
  await expect(vera.page.locator("#dashboard-attention")).toContainText("Not checked: devices, crypto, plans");
  await expect(vera.page.locator("#dashboard-attention")).not.toContainText("Nothing needs attention");
  await vera.page.unrouteAll({ behavior: "wait" });
  await vera.context.close();
});

test("K95 Credentials says how many devices answer to each credential and how well it protects them, and a device and a finding lead to it", async ({ page, browser }) => {
  const client = api(page.request);
  const hq = await ensureHqDevices(client);
  const v2c = await ensureV2c(client);
  const idle = (await client.post("/credentials", { kind: "snmp_v3", name: "Lab idle v3", username: "poller", snmpLevel: "authPriv", authProtocol: "sha256", privProtocol: "aes", secrets: { authKey: "placeholder-auth-key", privKey: "placeholder-priv-key" } })).body.credential.id as number;
  const aws = (await client.post("/credentials", { kind: "aws", name: "Lab long role", username: "AKIAPLACEHOLDER00002", roleArn: "arn:aws:iam::123456789012:role/nerdpoll-read-only-for-every-network", secrets: { secret: "placeholder-aws-secret" } })).body.credential.id as number;
  const network = await ensureNetwork(client, "Two credentials", { targets: "192.0.2.241", snmpCredentialIds: [v2c, idle] });
  try {
    await page.goto("/credentials?size=100");
    const row = (name: string) => page.locator("tbody tr").filter({ has: page.locator("strong", { hasText: new RegExp(`^${name}$`) }) });
    // A long role ARN wraps in its cell, and the table stays inside its card.
    await expect(row("Lab long role")).toContainText("role/nerdpoll-read-only-for-every-network");
    expect(await page.locator(".table-wrap").evaluate((wrap) => wrap.scrollWidth - wrap.clientWidth)).toBeLessThanOrEqual(1);
    const total = (await client.get(`/devices?credentialId=${v2c}`)).body.total as number;
    expect(total).toBeGreaterThan(0);
    await expect(row("Lab v2c").locator("td").nth(4)).toHaveText(total.toLocaleString("en-US"));
    await expect(row("Lab v2c").locator("td").nth(5)).toContainText("Unprotected");
    await expect(row("Lab v2c").locator("td").nth(5)).toContainText("Move the device to SNMPv3 with authPriv.");
    await expect(row("Lab idle v3").locator("td").nth(4).locator(".pill-warn")).toHaveText("0");
    await expect(row("Lab idle v3").locator("td").nth(5)).toHaveText("Current");
    const answered = `${total.toLocaleString("en-US")} ${total === 1 ? "device" : "devices"} last answered to it.`;
    await row("Lab v2c").getByRole("button", { name: "Edit" }).click();
    await expect(page.getByRole("dialog")).toContainText(answered);
    await page.keyboard.press("Escape");
    await row("Lab v2c").getByRole("button", { name: "Delete" }).click();
    await expect(confirmDialog(page)).toContainText(answered);
    await confirmDialog(page).getByRole("button", { name: "Cancel" }).click();
    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: "Export CSV" }).click();
    let csv = "";
    for await (const part of await (await download).createReadStream()) csv += String(part);
    expect(csv.split("\r\n").find((line) => line.startsWith("Lab v2c,"))).toMatch(new RegExp(`,${total},unprotected$`));

    await row("Lab v2c").getByRole("link", { name: total.toLocaleString("en-US"), exact: true }).click();
    await expect(page.locator("h1")).toHaveText("Devices");
    await expect(page.getByRole("tabpanel")).toContainText("Credential: Lab v2c");
    await expect(page.getByRole("tabpanel").locator("tbody tr")).toHaveCount(Math.min(10, total));
    await page.getByRole("button", { name: "Show the devices of every credential" }).click();
    await expect(page).not.toHaveURL(/credentialId/);

    // The other way: from the device, and from what is wrong with it.
    const device = (await client.get(`/devices?networkId=${hq}&search=core1.example.com`)).body.items[0] as { id: number };
    await page.goto(`/devices/${device.id}`);
    await page.getByRole("link", { name: "Lab v2c" }).first().click();
    await expect(page.locator("h1")).toHaveText("Credentials");
    await expect(page.locator("tr.asked")).toContainText("Lab v2c");
    await expect(page.locator("tr.asked")).toBeInViewport();
    await page.goto(`/crypto?tab=findings&deviceId=${device.id}&rule=snmp-unprotected`);
    await page.getByRole("link", { name: "Lab v2c" }).click();
    await expect(page.locator("tr.asked")).toContainText("Lab v2c");
    await page.goto(`/crypto?tab=known&deviceId=${device.id}`);
    await expect(page.getByRole("link", { name: "Lab v2c" })).toBeVisible();

    await ensureUser(client, "vera");
    const vera = await signedIn(browser, "vera");
    await vera.page.goto("/credentials");
    await expect(vera.page.locator("thead th")).toHaveText(["Name", "Kind"]);
    await vera.page.goto(`/devices/${device.id}`);
    await expect(vera.page.locator("main")).toContainText("with Lab v2c");
    await expect(vera.page.getByRole("link", { name: "Lab v2c" })).toHaveCount(0);
    await vera.context.close();
  } finally {
    await client.del(`/networks/${network}`);
    await client.del(`/credentials/${idle}`);
    await client.del(`/credentials/${aws}`);
  }
});
