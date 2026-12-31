// Accepted crypto findings (#273), on core1's SNMP finding. It is accepted here and no longer at the end.
import { api, answerYes, ensureHqDevices, ensureUser, expect, signedIn, test } from "./lab.js";

type Findings = { items: { key: string; accepted: { id: number } | null }[]; total: number; counts: Record<string, number> };

test("K96 an accepted finding leaves the list and its counts, says who and why, and comes back when someone stops", async ({ page, browser }) => {
  const client = api(page.request);
  await ensureHqDevices(client);
  await ensureUser(client, "vera");
  const core = ((await client.get("/devices?search=core1")).body.items as { id: number; name: string }[]).find((item) => item.name === "core1.example.com")!;
  const query = `deviceId=${core.id}&rule=snmp-unprotected`;
  const list = async (more = "") => (await client.get(`/crypto/findings?${query}${more}`)).body as Findings;
  const before = await list();
  expect(before.total).toBe(1);

  try {
    await page.goto(`/crypto?tab=findings&${query}`);
    const rows = page.locator(".findings-table .finding-row");
    const count = (name: string) => page.getByRole("group", { name: "Severity" }).getByRole("button", { name }).locator(".tab-count");
    await expect(rows).toHaveCount(1);
    await expect(count("High")).toHaveText(String(before.counts.high));
    await rows.getByRole("button", { name: "Accept" }).click();
    const dialog = page.getByRole("dialog", { name: "Accept this finding" });
    await expect(dialog).toContainText("core1.example.com");
    await expect(dialog.getByRole("button", { name: "Accept" })).toBeDisabled();
    // The dialog opens from a table's cell, and its text still wraps inside it.
    expect(await dialog.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
    await dialog.getByLabel("Reason").fill("Replaced in the spring");
    const day = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    await dialog.getByLabel("Last day").fill(day);
    await dialog.getByRole("button", { name: "Accept" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(rows).toHaveCount(0);
    await expect(count("High")).toHaveText(String(before.counts.high! - 1));
    await page.getByLabel("Accepted", { exact: true }).selectOption("true");
    await expect(rows).toHaveCount(1);
    await expect(rows.locator(".accepted-note")).toContainText(/Accepted by admin .*, until .*: Replaced in the spring/);

    // On a phone, in both themes: inside the page.
    await page.setViewportSize({ width: 390, height: 844 });
    for (const theme of ["light", "dark"]) {
      await page.evaluate((value) => localStorage.setItem("nerdpoll.appearance", value), theme);
      await page.reload();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(rows).toHaveCount(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    }
    await page.setViewportSize({ width: 1280, height: 800 });

    const vera = await signedIn(browser, "vera");
    await vera.page.goto(`/crypto?tab=findings&${query}&accepted=true`);
    await expect(vera.page.locator(".accepted-note")).toContainText("Replaced in the spring");
    await expect(vera.page.getByRole("button", { name: /accept/i })).toHaveCount(0);
    expect(vera.watched.problems).toEqual([]);
    await vera.context.close();

    await rows.getByRole("button", { name: "Stop accepting" }).click();
    await answerYes(page);
    await expect(rows).toHaveCount(0);
    await page.getByLabel("Accepted", { exact: true }).selectOption("");
    await expect(rows).toHaveCount(1);
  } finally {
    for (const item of (await list("&accepted=true")).items) await client.del(`/acceptances/${item.accepted!.id}`);
  }
});
