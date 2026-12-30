import { api, COMMUNITY, answerYes, ensureNetwork, expect, test, addCredential } from "./lab.js";

/** Form controls in the open dialog that no label names. */
async function unlabeled(page: import("@playwright/test").Page): Promise<string[]> {
  return page.locator(".modal").evaluate((modal) =>
    [...modal.querySelectorAll<HTMLInputElement>("input:not([type=hidden]), select, textarea")]
      .filter((element) => !(element.labels && element.labels.length > 0) && !element.getAttribute("aria-label"))
      .map((element) => element.outerHTML.slice(0, 80)),
  );
}

test("K1 each credential kind has its own form with a label on every field", { tag: "@quick" }, async ({ page }) => {
  await page.goto("/credentials");
  const modal = page.locator(".modal");
  for (const [button, field] of [
    ["Add SNMP v3", "Authentication passphrase"],
    ["Add SSH", "Private key"],
  ] as const) {
    await addCredential(page, button);
    await expect(modal.getByLabel(field, { exact: true })).toBeVisible();
    expect(await unlabeled(page), button).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(modal).toHaveCount(0);
  }
  await addCredential(page, "Add SNMP v2c");
  expect(await unlabeled(page)).toEqual([]);
  await modal.getByLabel("Name").fill("Lab v2c");
  await modal.getByLabel("Community string").fill(COMMUNITY);
  await modal.getByRole("button", { name: /^Save/ }).click();
  await expect(modal).toHaveCount(0);
  await expect(page.locator(".banner-ok")).toHaveText("Saved Lab v2c.");
  const row = page.locator("tr", { hasText: "Lab v2c" });
  await expect(row).toContainText("SNMP v2c");
  await expect(row).toContainText("Community stored");
  await expect(row).not.toContainText(COMMUNITY);
});

test("K2 an empty secret field keeps the secret; clearing the only SSH secret is refused in the dialog", { tag: "@quick" }, async ({ page }) => {
  const client = api(page.request);
  await page.goto("/credentials");
  const modal = page.locator(".modal");
  await page.locator("tr", { hasText: "Lab v2c" }).getByRole("button", { name: "Edit" }).click();
  await expect(modal.getByLabel("Community string")).toHaveAttribute("placeholder", "Stored. Leave empty to keep it.");
  await modal.getByLabel("Description").fill("Read-only community for the lab");
  await modal.getByRole("button", { name: /^Save/ }).click();
  await expect(modal).toHaveCount(0);
  const v2c = (await client.get("/credentials")).body.items.find((item: { name: string }) => item.name === "Lab v2c");
  expect((await client.get(`/credentials/${v2c.id}`)).body.credential).toMatchObject({ description: "Read-only community for the lab", has: { secret: true } });

  const ssh = await client.post("/credentials", { kind: "ssh", name: "Lab SSH", username: "nerdpoll", secrets: { secret: "placeholder-ssh-1" } });
  expect(ssh.status).toBe(201);
  await page.reload();
  await page.locator("tr", { hasText: "Lab SSH" }).getByRole("button", { name: "Edit" }).click();
  await expect(modal.getByLabel("Password", { exact: true })).toHaveAttribute("placeholder", "Stored. Leave empty to keep it.");
  await modal.getByText("Remove the stored value").first().click();
  await modal.getByRole("button", { name: /^Save/ }).click();
  await expect(modal.locator(".banner-error")).toContainText("Enter a password, a private key, or both.");
  await page.keyboard.press("Escape");
  expect((await client.get(`/credentials/${ssh.body.credential.id}`)).body.credential.has.secret).toBe(true);
});

test("K3 Run test reports an answering device by name and a silent one as silent", { tag: "@quick" }, async ({ page }) => {
  await page.goto("/credentials");
  await page.locator("tr", { hasText: "Lab v2c" }).getByRole("button", { name: "Test" }).click();
  const modal = page.locator(".modal");
  await modal.getByLabel("Device address or host name").fill("192.0.2.1");
  await modal.getByRole("button", { name: "Run test" }).click();
  await expect(modal.locator(".banner").first()).toHaveText("SNMP answered: core1.example.com.");
  await modal.getByLabel("Device address or host name").fill("192.0.2.77");
  await modal.getByRole("button", { name: "Run test" }).click();
  await expect(modal.getByRole("button", { name: "Testing…" })).toBeDisabled();
  await expect(modal.locator(".banner").first()).toContainText("No SNMP answer.", { timeout: 15_000 });
  await modal.locator(".form-actions").getByRole("button", { name: "Close" }).click();
  await expect(modal).toHaveCount(0);
});

test("K4 a credential a network uses cannot be deleted until no network uses it", { tag: "@quick" }, async ({ page }) => {
  const client = api(page.request);
  const spare = await client.post("/credentials", { kind: "snmp_v2c", name: "Spare v2c", secrets: { secret: "placeholder-spare" } });
  const networkId = await ensureNetwork(client, "Uses spare", { targets: "192.0.2.200", snmpCredentialIds: [spare.body.credential.id] });
  const asked: string[] = [];
  await page.goto("/credentials");
  await page.locator("tr", { hasText: "Spare v2c" }).getByRole("button", { name: "Delete" }).click();
  asked.push(await answerYes(page));
  await expect(page.locator(".banner-error")).toHaveText("Remove this credential from Uses spare first.");
  expect(asked).toEqual(["Delete the credential Spare v2c?"]);

  expect((await client.del(`/networks/${networkId}`)).status).toBe(200);
  await page.reload();
  await page.locator("tr", { hasText: "Spare v2c" }).getByRole("button", { name: "Delete" }).click();
  asked.push(await answerYes(page));
  await expect(page.locator(".banner-ok")).toHaveText("Deleted Spare v2c.");
  await expect(page.locator("tr", { hasText: "Spare v2c" })).toHaveCount(0);
});
