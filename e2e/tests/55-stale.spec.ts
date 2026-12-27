// Stale devices (#40): age-sw1 (198.51.100.221) answers its first scan only,
// and each later scan finds it last seen 45 days further back
// (server/test/lab.ts). The network Ageing marks a device stale after 30 days
// and removes it after 60, so the second scan marks it stale and the third
// removes it. age-sw2 (198.51.100.222) always answers. Runs after the
// NerdGram rows (50-settings), which need an empty connection list at first.
import { api, ensureNetwork, ensureV2c, expect, scan, test, type Api, openSettings } from "./lab.js";

test.describe.configure({ mode: "serial" });

const TARGETS = "198.51.100.221-198.51.100.222";

async function completed(client: Api, networkId: number): Promise<number[]> {
  const items = (await client.get(`/scans?networkId=${networkId}`)).body.items as { id: number; status: string }[];
  return items
    .filter((run) => run.status === "completed")
    .map((run) => run.id)
    .sort((a, b) => a - b);
}

/** The network Ageing, with its timers set (Y1 sets them in the form), scanned `times` times in all. */
async function scanned(client: Api, times: number): Promise<{ networkId: number; runIds: number[] }> {
  const networkId = await ensureNetwork(client, "Ageing", {
    targets: TARGETS,
    snmpTimeoutMs: 500,
    snmpCredentialIds: [await ensureV2c(client)],
    staleAfterDays: 30,
    removeAfterDays: 60,
    omitStale: true,
  });
  for (let done = (await completed(client, networkId)).length; done < times; done += 1) expect((await scan(client, networkId)).status).toBe("completed");
  return { networkId, runIds: await completed(client, networkId) };
}

test("Y1 the network form sets Stale after and Remove after, warns before removal, and refuses a removal timer that is not longer", async ({ page }) => {
  const client = api(page.request);
  await ensureNetwork(client, "Ageing", { targets: TARGETS, snmpTimeoutMs: 500, snmpCredentialIds: [await ensureV2c(client)] });
  await page.goto("/networks?size=100");
  await page.locator("tr", { hasText: "Ageing" }).getByRole("button", { name: "Edit" }).click();
  const modal = page.locator(".modal");
  const stale = modal.getByLabel("Mark a device stale when it stops answering");
  const remove = modal.getByLabel("Remove a device when it has not answered for longer");
  await expect(stale).not.toBeChecked();
  await expect(modal.getByLabel("Stale after (days)")).toHaveCount(0);
  await expect(modal.getByLabel("Leave stale devices out of outputs")).toHaveCount(0);

  await stale.check();
  await expect(modal.getByLabel("Stale after (days)")).toHaveValue("30");
  await expect(modal.locator("fieldset", { hasText: "Stale devices" })).toContainText(
    "NerdGram diagrams and HTTP feeds then leave out stale devices, their links, and the hybrid links that end on one, and a NetBox sync leaves them as NetBox has them. The topology export leaves them out only when a script asks for it.",
  );
  await remove.check();
  await expect(modal.getByLabel("Remove after (days)")).toHaveValue("90");
  await expect(modal.locator(".banner-warn")).toContainText("A completed scan deletes a device that has not answered for this many days");
  await modal.getByLabel("Remove after (days)").fill("30");
  await modal.getByRole("button", { name: "Save network" }).click();
  await expect(modal.locator(".banner-error")).toHaveText("removeAfterDays: Remove after more days than Stale after, so a device is stale before it is removed.");

  await modal.getByLabel("Remove after (days)").fill("60");
  await modal.getByLabel("Leave stale devices out of outputs").check();
  await modal.getByRole("button", { name: "Save network" }).click();
  await expect(modal).toHaveCount(0);
  const saved = (await client.get("/networks")).body.items.find((item: { name: string }) => item.name === "Ageing");
  expect(saved).toMatchObject({ staleAfterDays: 30, removeAfterDays: 60, omitStale: true });
  expect((await client.put(`/networks/${saved.id}`, { name: "Ageing", targets: TARGETS, snmpCredentialIds: saved.snmpCredentialIds, staleAfterDays: 0, removeAfterDays: 60, omitStale: true })).body.error).toBe(
    "omitStale: Turn on Stale after first.",
  );

  // Edit again: the form shows what was saved.
  await page.locator("tr", { hasText: "Ageing" }).getByRole("button", { name: "Edit" }).click();
  await expect(modal.getByLabel("Stale after (days)")).toHaveValue("30");
  await expect(modal.getByLabel("Remove after (days)")).toHaveValue("60");
  await expect(modal.getByLabel("Leave stale devices out of outputs")).toBeChecked();
});

test("Y2 a device silent past Stale after is marked stale: the scan log says so, Devices dims it with a stale pill and filters by it, and its page says since when", async ({ page }) => {
  const { runIds } = await scanned(api(page.request), 2);
  await page.goto(`/scans/${runIds[1]}`);
  const main = page.locator("main");
  await expect(main).toContainText("Changes since the last scan: 1 status change, 1 device went stale.");
  await expect(main).toContainText("age-sw1.example.com: stale: not seen in the last 30 days.");

  await page.goto("/devices");
  await page.getByLabel("Status").selectOption("stale");
  const rows = main.locator("tbody tr");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("age-sw1.example.com");
  await expect(rows.first()).toHaveClass(/\bstale\b/);
  await expect(rows.first().locator(".stale-pill")).toHaveText("stale");
  await page.getByLabel("Search devices").fill("age-sw");
  await page.getByLabel("Status").selectOption("");
  await expect(rows).toHaveCount(2);
  await expect(main.locator("tbody tr", { hasText: "age-sw2.example.com" })).not.toHaveClass(/\bstale\b/);

  await main.getByRole("link", { name: "age-sw1.example.com" }).click();
  await expect(main.locator(".banner-warn", { hasText: "Stale since" })).toHaveText(/^Stale since .+: it last answered .+\. A scan that reaches it again clears this\.$/);
});

test("Y3 a NerdGram sync leaves the stale device out of a network that says so, and says how many it left out", async ({ page }) => {
  await scanned(api(page.request), 2);
  await openSettings(page);
  const card = page.locator("section", { has: page.locator("h2", { hasText: "NerdGram connections" }) });
  await card.locator("tbody tr", { hasText: "Lab NerdGram" }).getByRole("button", { name: "Sync now" }).click();
  await expect(card.locator(".banner-ok")).toBeVisible();
  await expect(card.locator("ul li", { hasText: "Ageing →" })).toContainText("Sent 1 device. Left out 1 stale.");
});

test("Y4 a device silent past Remove after is removed by the next completed scan, and Changes keeps why", async ({ page }) => {
  const client = api(page.request);
  const { networkId, runIds } = await scanned(client, 3);
  await page.goto(`/scans/${runIds[2]}`);
  const main = page.locator("main");
  await expect(main).toContainText("Changes since the last scan: 1 device removed.");
  await expect(main).toContainText("age-sw1.example.com: removed: not seen in the last 60 days.");
  const left = (await client.get(`/devices?networkId=${networkId}`)).body.items as { name: string }[];
  expect(left.map((item) => item.name)).toEqual(["age-sw2.example.com"]);

  await page.goto(`/changes?networkId=${networkId}&kind=devices&range=all`);
  const cells = main.locator("tbody tr td:last-child");
  await expect(cells).toContainText(["removed: not seen in the last 60 days", "stale: not seen in the last 30 days"]);
  // The removed device is a name, not a link.
  await expect(main.getByRole("link", { name: "age-sw1.example.com" })).toHaveCount(0);
});
