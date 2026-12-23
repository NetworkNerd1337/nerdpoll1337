// Large networks (#108): the network form estimates how long a discovery scan
// of its targets takes when nothing answers, and running discovery and crypto
// scans show the time they have left.
import type { Page } from "@playwright/test";
import { api, ensureCryptoScanned, ensureHqDevices, ensureV2c, expect, test } from "./lab.js";

test.describe.configure({ mode: "serial" });

test.beforeAll(async ({ request }) => {
  await ensureV2c(api(request));
});

test("K57 the network form estimates a discovery scan of its targets when nothing answers, and says what 256 at once saves on a large range", async ({ page }) => {
  await page.goto("/networks");
  await page.getByRole("button", { name: "Add network" }).click();
  const modal = page.locator(".modal");
  const estimate = modal.getByLabel("Discovery scan estimate");
  await modal.getByLabel("Targets").fill("2001:db8:77::/112");
  await modal.locator("label.chip-option", { hasText: "Lab v2c" }).locator("input").check();
  // One credential, 2 s and one retry, then the 1.5 s TCP probe: 5.5 s an address; 2,048 rounds of 32.
  await expect(estimate).toContainText("65,535addresses");
  await expect(estimate).toContainText("5.5 sfor each that answers nothing");
  await expect(estimate).toContainText("about 3.1 hat most, 32 at once");
  await expect(estimate).toContainText("Raise Hosts at once for a range this large: at 256 it takes about 23 min.");

  await modal.getByLabel("Hosts at once").fill("256");
  await expect(estimate).toContainText("about 23 minat most, 256 at once");
  await expect(estimate).not.toContainText("Raise Hosts at once");

  // The exclusions come off the count, and a shorter timeout costs less.
  await modal.getByLabel("Exclusions").fill("2001:db8:77::/120");
  await modal.getByLabel("Timeout (ms)").fill("1000");
  await expect(estimate).toContainText("65,280addresses");
  await expect(estimate).toContainText("3.5 sfor each that answers nothing");

  // A line it cannot read: no estimate, and the hint names the line.
  await modal.getByLabel("Targets").fill("2001:db8:77::/90");
  await expect(estimate).toHaveCount(0);
  await expect(modal).toContainText("2001:db8:77::/90");

  // At 390 pixels the three numbers wrap inside the dialog.
  await page.setViewportSize({ width: 390, height: 844 });
  await modal.getByLabel("Targets").fill("198.51.100.0/24");
  await expect(estimate).toContainText("254addresses");
  const box = (await estimate.boundingBox())!;
  const dialog = (await modal.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(dialog.x);
  expect(box.x + box.width).toBeLessThanOrEqual(dialog.x + dialog.width + 1);
});

/** Answer one API path with a copy of the real answer, changed. */
async function rewrite(page: Page, path: string, change: (body: Record<string, unknown>) => void) {
  await page.route(
    (url) => url.pathname === path,
    async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as Record<string, unknown>;
      change(body);
      await route.fulfill({ response, json: body });
    },
  );
}

const TEN_MINUTES_IN = () => new Date(Date.now() - 600_000).toISOString();
type Run = { id: number; status: string; hostsDone: number; hostsTotal: number; startedAt: string | null; finishedAt: string | null; changeCount: number | null };
const running = (run: Run) => Object.assign(run, { status: "running", hostsDone: 2000, hostsTotal: 4000, startedAt: TEN_MINUTES_IN(), finishedAt: null, changeCount: null });

test("K58 a running discovery or crypto scan shows its time left, from its rate so far", async ({ page }) => {
  const client = api(page.request);
  const networkId = await ensureHqDevices(client);
  await ensureCryptoScanned(client);
  const run = (await client.get(`/scans?networkId=${networkId}`)).body.items[0] as Run;

  // Half of 4,000 addresses in 10 minutes: about 10 more.
  await rewrite(page, "/api/scans", (body) => running((body.items as Run[])[0]!));
  await page.goto("/scans");
  const row = page.locator("main tbody tr").first();
  await expect(row).toContainText("2,000/4,000");
  await expect(row.locator(".time-left")).toHaveText("about 10 min left");
  // A finished scan shows none.
  await expect(page.locator("main tbody tr").nth(1).locator(".time-left")).toHaveCount(0);
  await page.unrouteAll({ behavior: "wait" });

  await rewrite(page, `/api/scans/${run.id}`, (body) => running(body.run as Run));
  await page.goto(`/scans/${run.id}`);
  await expect(page.locator(".stat", { hasText: "Addresses probed" }).locator(".time-left")).toHaveText("about 10 min left");
  await page.unrouteAll({ behavior: "wait" });

  await rewrite(page, "/api/crypto/scans", (body) => running((body.items as Run[])[0]!));
  await page.goto("/crypto?tab=scans");
  const cryptoRow = page.locator("main tbody tr").first();
  await expect(cryptoRow.getByRole("progressbar", { name: "Crypto scan progress" })).toHaveAttribute("aria-valuenow", "50");
  await expect(cryptoRow.locator(".time-left")).toHaveText("about 10 min left");
  await page.unrouteAll({ behavior: "wait" });
});
