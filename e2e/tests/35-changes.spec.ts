// Change history (#36): chg-sw1 (198.51.100.211) is upgraded in the lab between
// its first and second poll (server/test/lab.ts). Each scan's log says what
// changed since the scan before.
import { api, ensureNetwork, ensureV2c, expect, scan, test } from "./lab.js";

test.describe.configure({ mode: "serial" });

async function runs(client: ReturnType<typeof api>, networkId: number): Promise<number[]> {
  const items = (await client.get(`/scans?networkId=${networkId}`)).body.items as { id: number; status: string }[];
  return items
    .filter((run) => run.status === "completed")
    .map((run) => run.id)
    .sort((a, b) => a - b);
}

test("X1 each scan logs what changed since the one before: a device found, then a new OS version, interface, and link, then nothing", async ({ page }) => {
  const client = api(page.request);
  const networkId = await ensureNetwork(client, "Changes", { targets: "198.51.100.211", snmpTimeoutMs: 500, snmpCredentialIds: [await ensureV2c(client)] });
  for (let done = (await runs(client, networkId)).length; done < 3; done += 1) expect((await scan(client, networkId)).status).toBe("completed");
  const [first, second, third] = await runs(client, networkId);

  await page.goto(`/scans/${first}`);
  const main = page.locator("main");
  await expect(main).toContainText("Changes since the last scan: 1 device found.");
  await expect(main).toContainText("chg-sw1.example.com: found, new to NerdPoll (up).");

  await page.goto(`/scans/${second}`);
  await expect(main).toContainText("Changes since the last scan: 1 OS version changed, 1 interface added, 1 link gained.");
  await expect(main).toContainText("chg-sw1.example.com: OS version 4.30.1F → 4.31.2F.");
  await expect(main).toContainText("chg-sw1.example.com: interface Ethernet2 added.");
  await expect(main).toContainText("chg-sw1.example.com: link gained: Ethernet2 to chg-ap1 eth0 (LLDP).");

  await page.goto(`/scans/${third}`);
  await expect(main).toContainText("No changes since the last scan.");
  await expect(main).not.toContainText("Changes since the last scan:");
});

test("X2 Settings saves Change history (days), and the server refuses values out of range", async ({ page }) => {
  const client = api(page.request);
  const before = (await client.get("/settings")).body.settings;
  expect(before.changeRetentionDays).toBe(90);
  await page.goto("/settings");
  const card = page.locator("section", { has: page.locator("h2", { hasText: "Scanning" }) });
  await expect(card.getByLabel("Change history (days)")).toHaveValue("90");
  await card.getByLabel("Change history (days)").fill("365");
  await card.getByRole("button", { name: "Save settings" }).click();
  await expect(card.locator(".banner-ok")).toHaveText("Saved settings.");
  expect((await client.get("/settings")).body.settings.changeRetentionDays).toBe(365);
  await page.reload();
  await expect(card.getByLabel("Change history (days)")).toHaveValue("365");
  expect((await client.put("/settings", { changeRetentionDays: 0 })).status).toBe(400);
  expect((await client.put("/settings", { changeRetentionDays: 3651 })).status).toBe(400);
  expect((await client.put("/settings", { changeRetentionDays: 90 })).status).toBe(200);
});
