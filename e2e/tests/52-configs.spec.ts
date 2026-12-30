// Configuration backups (#134): cfg-rtr1 answers SNMP, and over SSH prints a running configuration with ten
// LABSECRET placeholders. A network with backups on keeps it, encrypted, and the device page shows it masked;
// POST /lab/config {edited: true} changes a description, an ACL, and a secret, so a second scan keeps a new backup,
// a side-by-side diff, and a change in the device's history. Only an administrator downloads it unmasked, after
// confirming, and the download is in the audit log. This file adds its own network and deletes it at the end.
import type { Page } from "@playwright/test";
import { NERDGRAM_URL, answerYes, api, ensureNetwork, ensureUser, ensureV2c, expect, scan, signedIn, test, type Api } from "./lab.js";

test.describe.configure({ mode: "serial" });

const NETWORK = "Config site";
const DEVICE = "cfg-rtr1.example.com";
let networkId = 0;

const edit = (page: Page, edited: boolean) => page.request.post(`${NERDGRAM_URL}/lab/config`, { data: { edited } });

async function sshCredential(client: Api): Promise<number> {
  const found = (await client.get("/credentials")).body.items.find((item: { name: string }) => item.name === "Config SSH");
  if (found) return found.id;
  const created = await client.post("/credentials", { kind: "ssh", name: "Config SSH", username: "netops", secrets: { secret: "placeholder-ssh-config" } });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.credential.id;
}

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(context.request);
  expect((await context.request.post(`${NERDGRAM_URL}/lab/config`, { data: { edited: false } })).ok()).toBe(true);
  networkId = await ensureNetwork(client, NETWORK, {
    targets: "203.0.113.58",
    snmpCredentialIds: [await ensureV2c(client)],
    sshCredentialIds: [await sshCredential(client)],
    configBackups: true,
  });
  expect((await scan(client, networkId)).status).toBe("completed");
  await context.close();
});

test.afterAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  await context.request.post(`${NERDGRAM_URL}/lab/config`, { data: { edited: false } });
  if (networkId) expect((await api(context.request).del(`/networks/${networkId}`)).status).toBeLessThan(300);
  await context.close();
});

async function openRouter(page: Page) {
  await page.goto("/devices");
  await page.getByLabel("Search devices").fill("cfg-rtr1");
  await page.getByRole("link", { name: DEVICE }).click();
  await expect(page.getByRole("heading", { name: DEVICE, level: 1 })).toBeVisible();
  return page.locator("section.config-card");
}

test.describe("configuration backups", () => {
  test("D14 a network with configuration backups on keeps the device's configuration, and the device page shows it with every secret masked", async ({ page }) => {
    const card = await openRouter(page);
    await expect(card.getByRole("heading", { name: "Configuration (1)" })).toBeVisible();
    await expect(card).toContainText("Read over SSH with show running-config.");
    await expect(card.locator("tbody tr")).toHaveCount(1);
    await expect(card.locator("tbody tr").first()).toContainText("first backup");
    await expect(card).toContainText("53 lines · 10 secrets masked");
    const text = card.locator("pre.config-pre");
    await expect(text).toContainText("hostname cfg-rtr1");
    await expect(text).toContainText("snmp-server community <masked> RO");
    await expect(text).toContainText("enable secret 9 <masked>");
    await expect(text).not.toContainText("LABSECRET");
    // Numbered lines, with no empty line after the last.
    await expect(text.locator(".config-row")).toHaveCount(53);
    await expect(text.locator(".config-row").last()).toHaveText("53end");

    // The scan says what it kept; the network form says backups are on.
    const runs = (await api(page.request).get(`/scans?networkId=${networkId}`)).body.items as { id: number }[];
    await page.goto(`/scans/${runs[0]!.id}`);
    await expect(page.locator("main")).toContainText(/203\.0\.113\.58: configuration backed up as backup \d+ \(53 lines, 10 secrets masked\)/);
    await page.goto("/networks?size=100");
    await page.locator("tr", { hasText: NETWORK }).getByRole("button", { name: "Edit" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByLabel("Back up each device's configuration over SSH at every scan")).toBeChecked();
    await dialog.getByRole("button", { name: "Cancel" }).click();
  });

  test("D15 a changed configuration is a new backup with a side-by-side diff and a change in the device's history; a scan with nothing new keeps no backup", async ({ page }) => {
    const client = api(page.request);
    // Nothing changed: no new backup.
    expect((await scan(client, networkId)).status).toBe("completed");
    let card = await openRouter(page);
    await expect(card.getByRole("heading", { name: "Configuration (1)" })).toBeVisible();

    expect((await edit(page, true)).ok()).toBe(true);
    expect((await scan(client, networkId)).status).toBe("completed");
    card = await openRouter(page);
    await expect(card.getByRole("heading", { name: "Configuration (2)" })).toBeVisible();
    await expect(card.locator("tbody tr").first()).toContainText("+3 −3");
    await expect(card.locator("pre.config-pre")).toContainText("description uplink to isp-a.example.net (circuit LAB-0042)");

    await card.getByRole("button", { name: "Compare" }).click();
    await expect(card).toContainText("+3 −3 lines");
    const diff = card.getByRole("table", { name: "Differences between the two backups" });
    await expect(diff.locator("tbody")).toHaveCount(2);
    const changed = diff.locator("tr.config-changed").first();
    await expect(changed.locator("td.config-old")).toHaveText(" description uplink to isp-a.example.net");
    await expect(changed.locator("td.config-new")).toHaveText(" description uplink to isp-a.example.net (circuit LAB-0042)");
    await expect(diff.locator("td.config-new", { hasText: "10 permit tcp 198.51.100.0 0.0.0.255 any eq 443" })).toHaveCount(1);
    // The rotated TACACS key reads the same once masked: it is not a change, and no secret is in the diff.
    await expect(diff).not.toContainText("LABSECRET");
    await expect(diff.locator("td.config-old, td.config-new", { hasText: "key 7" })).toHaveCount(0);

    const history = page.locator("section.card", { has: page.getByRole("heading", { name: /^History/ }) });
    await expect(history).toContainText(/configuration changed: backup \d+ → backup \d+ \(\+3 −3 lines\)/);
    await page.goto(`/changes?networkId=${networkId}`);
    await page.getByLabel("Kind").selectOption({ label: "Configuration" });
    await expect(page.locator("tbody tr")).toHaveCount(1);
    await expect(page.locator("tbody tr")).toContainText(DEVICE);
  });

  test("X7 a changed configuration opens its comparison, which the address keeps, and a backup no longer kept says so", async ({ page }) => {
    const deviceId = (await api(page.request).get(`/devices?search=cfg-rtr1`)).body.items[0].id as number;
    const [newest, older] = (await api(page.request).get(`/devices/${deviceId}/configs`)).body.items as { id: number }[];
    const card = page.locator("section.config-card");
    const diff = card.getByRole("table", { name: "Differences between the two backups" });
    await page.goto(`/changes?networkId=${networkId}&range=all`);
    const link = page.getByRole("link", { name: /^configuration changed: / }).first();
    await link.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/devices/${deviceId}\\?compare=${older!.id},${newest!.id}$`));
    await expect(diff).toBeInViewport();
    await page.reload();
    await expect(diff.locator("tr.config-changed").first()).toBeVisible();
    await expect(card.getByLabel("Compare from")).toHaveValue(String(older!.id));
    // History on the device's page has the same link.
    await card.getByRole("button", { name: "Backup", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/devices/${deviceId}$`));
    await page.locator("section.card", { has: page.getByRole("heading", { name: /^History/ }) }).getByRole("link", { name: /^configuration changed: / }).first().click();
    await expect(diff).toBeVisible();

    await page.goto(`/devices/${deviceId}?compare=999999,${newest!.id}`);
    await expect(card.locator(".banner")).toContainText("Backup 999999 is no longer kept");
    await card.getByLabel("Compare from").selectOption(String(older!.id));
    await expect(diff).toBeVisible();
  });

  test("D16 an administrator downloads a backup unmasked only after confirming, and the audit log records it; a viewer reads it masked and cannot download it", async ({ page, browser }) => {
    const card = await openRouter(page);
    const deviceId = (await api(page.request).get(`/devices?search=cfg-rtr1`)).body.items[0].id as number;
    const backups = (await api(page.request).get(`/devices/${deviceId}/configs`)).body.items as { id: number }[];
    const newest = backups[0]!.id;

    await card.getByRole("button", { name: `Download backup ${newest} unmasked` }).click();
    const dialog = page.getByRole("alertdialog", { name: "Download the configuration unmasked" });
    await expect(dialog).toContainText("holds its secrets as the device printed them");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);

    await card.getByRole("button", { name: `Download backup ${newest} unmasked` }).click();
    const download = page.waitForEvent("download");
    await page.getByRole("alertdialog").getByRole("button", { name: "Download unmasked" }).click();
    const file = await download;
    expect(file.suggestedFilename()).toBe(`nerdpoll-${DEVICE}-config-${newest}.txt`);
    const text = await (await file.createReadStream()).toArray().then((parts) => Buffer.concat(parts).toString("utf8"));
    expect(text).toContain(" key 7 LABSECRETtacacsRotated");
    expect(text).not.toContain("<masked>");

    await page.goto("/audit");
    const row = page.locator("main tbody tr", { hasText: "config.download" }).first();
    await expect(row).toContainText(DEVICE);
    await expect(row).toContainText(`backup ${newest}, unmasked`);
    await expect(row).not.toContainText("LABSECRET");

    const admin = api(page.request);
    await ensureUser(admin, "vera");
    const viewer = await signedIn(browser, "vera");
    try {
      await viewer.page.goto(`/devices/${deviceId}`);
      const seen = viewer.page.locator("section.config-card");
      await expect(seen.getByRole("heading", { name: "Configuration (2)" })).toBeVisible();
      await expect(seen.locator("pre.config-pre")).toContainText("tacacs server TAC1");
      await expect(seen.locator("pre.config-pre")).not.toContainText("LABSECRET");
      await expect(seen.getByRole("button", { name: /^Download/ })).toHaveCount(0);
      expect((await viewer.client.get(`/devices/${deviceId}/configs/${newest}/download`)).status).toBe(403);
      expect(viewer.watched.problems, "problems seen in the browser").toEqual([]);
    } finally {
      await viewer.context.close();
    }
  });

  test("D27 Search finds the devices with a line in their newest backup, or without it, and never a secret", async ({ page, browser }) => {
    const client = api(page.request);
    await page.goto("/dashboard");
    await page.getByRole("link", { name: "Configurations" }).click();
    await expect(page.getByText("Type part of a line. * stands for any characters.")).toBeVisible();
    await page.getByLabel("Network", { exact: true }).selectOption({ label: NETWORK });
    const search = page.getByLabel("Search configurations");
    const rows = page.locator(".config-matches tbody tr");
    await search.fill("NTP server * key");
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText(DEVICE);
    await expect(rows.locator(".config-row")).toHaveText([/^\d+\s*ntp server 192\.0\.2\.123 key 1$/]);
    await page.reload();
    await expect(rows).toHaveCount(1);
    const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Export CSV" }).click()]);
    expect(download.suggestedFilename()).toBe("nerdpoll-configuration-search.csv");
    expect(await (await download.createReadStream()).toArray().then((parts) => Buffer.concat(parts).toString("utf8"))).toContain("ntp server 192.0.2.123 key 1");

    await page.getByLabel("Show", { exact: true }).selectOption({ label: "Devices without it" });
    await expect(page.getByText("Every configuration searched has it.")).toBeVisible();
    await search.fill("ntp server 192.0.2.124");
    await expect(rows).toHaveCount(1);
    // A secret the device printed is nowhere to be found.
    await page.getByLabel("Show", { exact: true }).selectOption({ label: "Devices with it" });
    await search.fill("LABSECRET");
    await expect(page.getByText("No configuration searched has it.")).toBeVisible();
    await search.fill("snmp-server community");
    await expect(rows.locator(".config-row")).toHaveText([/snmp-server community <masked> RO$/]);
    // A device of another network has no backup: the page says so, and lists it neither way.
    const all = (await client.get("/configs/search?text=hostname")).body as { withoutBackup: number };
    await page.goto("/configurations?text=hostname");
    if (all.withoutBackup > 1) await expect(page.getByText(`${all.withoutBackup.toLocaleString("en-US")} devices have no backup, so nothing is said of them.`)).toBeVisible();

    await ensureUser(client, "vera");
    const vera = await signedIn(browser, "vera");
    await vera.page.goto("/configurations?text=hostname cfg-rtr1");
    await expect(vera.page.locator(".config-matches tbody tr")).toHaveCount(1);
    await vera.page.goto("/configurations?tab=rules");
    await expect(vera.page.getByText("No rule yet. An administrator adds them.")).toBeVisible();
    await expect(vera.page.getByRole("button", { name: "Add rule" })).toHaveCount(0);
    expect(vera.watched.problems).toEqual([]);
    await vera.context.close();
  });

  test("D28 a rule says which devices follow and break it and why, a scan checks it again, and a broken one can be accepted", async ({ page }) => {
    const client = api(page.request);
    const deviceId = (await client.get("/devices?search=cfg-rtr1")).body.items[0].id as number;
    const broken = async () => (((await client.get("/dashboard")).body.attention.lines as { id: string; count: number }[]).find((line) => line.id === "configRules")?.count ?? 0);
    try {
      await page.goto("/configurations?tab=rules");
      await page.getByRole("button", { name: "Add rule" }).click();
      const dialog = page.getByRole("dialog", { name: "Add rule" });
      await dialog.getByLabel("Name", { exact: true }).fill("Log what is denied");
      await dialog.getByRole("textbox", { name: "Must have", exact: true }).fill("20 deny ip any any log");
      await dialog.getByRole("textbox", { name: "Must not have", exact: true }).fill("snmp-server community LABSECRETtyped");
      await dialog.getByLabel("In each section (optional)").fill("ip access-list extended *");
      await dialog.getByRole("combobox", { name: "Network", exact: true }).selectOption({ label: NETWORK });
      await dialog.getByRole("button", { name: "Save" }).click();
      await expect(dialog.locator(".banner-error")).toContainText("Put * in its place");
      await dialog.getByRole("textbox", { name: "Must not have", exact: true }).fill("");
      await dialog.getByRole("button", { name: "Save" }).click();
      await expect(page.getByText("Saved Log what is denied.")).toBeVisible();
      const rule = page.locator(".config-rules tbody tr");
      await expect(rule).toContainText("network Config site");
      await expect(rule.getByRole("button", { name: "1 follows it" })).toBeVisible();
      await expect(rule.getByRole("button", { name: "0 break it" })).toBeVisible();
      await expect(page.getByText("No device that was checked breaks a rule.")).toBeVisible();
      expect(await broken()).toBe(0);

      // The device's configuration goes back to what it was: no line is logged.
      await edit(page, false);
      expect((await scan(client, networkId)).status).toBe("completed");
      await expect.poll(broken).toBe(1);
      await page.goto("/dashboard");
      await page.getByRole("link", { name: "time a device breaks a configuration rule" }).click();
      const result = page.locator(".config-results tbody tr");
      await expect(result).toHaveCount(1);
      await expect(result).toContainText(DEVICE);
      await expect(result.locator(".config-problems")).toHaveText(/^Missing 20 deny ip any any log in ip access-list extended USERS-IN \(line \d+\)$/);
      await result.getByRole("link", { name: DEVICE }).click();
      await expect(page.getByRole("group", { name: "Broken rules" })).toContainText("1 rule broken");
      await expect(page.getByRole("group", { name: "Broken rules" })).toContainText("Log what is denied");
      await page.getByRole("link", { name: "Open on Configurations" }).click();
      await expect(page).toHaveURL(new RegExp(`deviceId=${deviceId}`));

      await page.setViewportSize({ width: 390, height: 844 });
      for (const theme of ["light", "dark"]) {
        await page.evaluate((value) => localStorage.setItem("nerdpoll.appearance", value), theme);
        for (const path of ["/configurations?tab=rules", "/configurations?text=snmp"]) {
          await page.goto(path);
          await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
          await expect(page.locator("main tbody tr").first()).toBeVisible();
          expect(await page.evaluate(() => document.documentElement.scrollWidth), `${theme} ${path}`).toBeLessThanOrEqual(390);
        }
      }
      await page.setViewportSize({ width: 1280, height: 800 });

      await page.goto("/configurations?tab=rules");
      await result.getByRole("button", { name: "Accept" }).click();
      const accept = page.getByRole("dialog", { name: "Accept this finding" });
      await accept.getByLabel("Reason").fill("Logged on the firewall");
      await accept.getByRole("button", { name: "Accept" }).click();
      await expect(result).toHaveCount(0);
      await expect(rule).toContainText("1 accepted");
      expect(await broken()).toBe(0);
      await page.getByLabel("Accepted", { exact: true }).selectOption("true");
      await expect(result.locator(".accepted-note")).toContainText("Logged on the firewall");

      await rule.getByRole("button", { name: "Delete" }).click();
      await answerYes(page);
      await expect(page.getByText("Deleted Log what is denied.")).toBeVisible();
      await expect(rule).toHaveCount(0);
    } finally {
      for (const item of (await client.get("/configs/rules")).body.items as { id: number }[]) await client.del(`/configs/rules/${item.id}`);
    }
  });
});
