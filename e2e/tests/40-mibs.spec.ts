import { api, answerYes, ensureUser, expect, signedIn, test } from "./lab.js";

test.describe.configure({ mode: "serial" });

// A tiny vendor MIB under a placeholder enterprise number, and a child that imports it.
const TINY_MIB = `TINY-TEST-MIB DEFINITIONS ::= BEGIN
IMPORTS
    MODULE-IDENTITY, OBJECT-IDENTITY, enterprises FROM SNMPv2-SMI;

tinyTestMib MODULE-IDENTITY
    LAST-UPDATED "202601010000Z"
    ORGANIZATION "Example"
    CONTACT-INFO "noc@example.com"
    DESCRIPTION "A test MIB."
    ::= { enterprises 99999 }

tinyProducts OBJECT IDENTIFIER ::= { tinyTestMib 1 }

tinySwitch48 OBJECT-IDENTITY
    STATUS current
    DESCRIPTION "The 48-port model."
    ::= { tinyProducts 48 }

END
`;
const CHILD_MIB = `CHILD-TEST-MIB DEFINITIONS ::= BEGIN
IMPORTS
    MODULE-IDENTITY, OBJECT-IDENTITY FROM SNMPv2-SMI
    tinyProducts FROM TINY-TEST-MIB;

childTestMib MODULE-IDENTITY
    LAST-UPDATED "202601010000Z"
    ORGANIZATION "Example"
    CONTACT-INFO "noc@example.com"
    DESCRIPTION "A test MIB that imports another."
    ::= { tinyProducts 2 }

childSwitch24 OBJECT-IDENTITY
    STATUS current
    DESCRIPTION "The 24-port model."
    ::= { childTestMib 24 }

END
`;
const file = (name: string, source: string) => ({ name, mimeType: "text/plain", buffer: Buffer.from(source) });

test("M1 Translate turns OIDs into names and names into OIDs", { tag: "@quick" }, async ({ page }) => {
  await page.goto("/mibs");
  const box = page.getByLabel("OID or name");
  const answer = page.locator("main p.mono");
  const ask = async (text: string, expected: string | RegExp) => {
    await box.fill(text);
    await page.getByRole("button", { name: "Translate" }).click();
    await expect(answer, text).toHaveText(expected);
  };
  await ask("1.3.6.1.2.1.31.1.1.1.1", "1.3.6.1.2.1.31.1.1.1.1 = IF-MIB::ifName");
  await ask("ifName", /= 1\.3\.6\.1\.2\.1\.31\.1\.1\.1\.1$/);
  await ask("sysName.0", /= 1\.3\.6\.1\.2\.1\.1\.5\.0$/);
  await ask("IF-MIB::ifName", /= 1\.3\.6\.1\.2\.1\.31\.1\.1\.1\.1$/);
  await ask("noSuchObjectName", "No loaded MIB defines noSuchObjectName.");
});

test("M2 Import MIB files imports one or several files and names a missing dependency", { tag: "@quick" }, async ({ page }) => {
  await page.goto("/mibs");
  await expect(page.locator(".empty", { hasText: "No custom MIBs imported." })).toBeVisible();
  const input = page.locator("input[type=file]");
  // The child alone: its dependency is not loaded.
  await input.setInputFiles(file("CHILD-TEST-MIB.mib", CHILD_MIB));
  await expect(page.locator(".banner-error")).toContainText("TINY-TEST-MIB");
  await expect(page.locator("tbody tr", { hasText: "CHILD-TEST-MIB" })).toHaveCount(0);
  // Both, in order.
  await input.setInputFiles([file("TINY-TEST-MIB.mib", TINY_MIB), file("CHILD-TEST-MIB.mib", CHILD_MIB)]);
  await expect(page.locator(".banner-ok")).toHaveText(/^Imported TINY-TEST-MIB \(\d+ objects\), CHILD-TEST-MIB \(\d+ objects\)\.$/);
  await expect(page.locator(".banner-error")).toHaveCount(0);
  const imported = page.locator("section", { has: page.locator("h2", { hasText: "Imported MIBs" }) }).locator("tbody tr");
  await expect(imported).toHaveCount(2);
  await expect(imported.filter({ hasText: "CHILD-TEST-MIB" })).toContainText("TINY-TEST-MIB");
  await page.getByLabel("OID or name").fill("1.3.6.1.4.1.99999.1.48");
  await page.getByRole("button", { name: "Translate" }).click();
  await expect(page.locator("main p.mono")).toHaveText("1.3.6.1.4.1.99999.1.48 = TINY-TEST-MIB::tinySwitch48");
});

test("M3 Source opens the imported file's text, for viewers too", { tag: "@quick" }, async ({ page, browser }) => {
  await ensureUser(api(page.request), "vera");
  const viewer = await signedIn(browser, "vera");
  await viewer.page.goto("/mibs");
  const row = viewer.page.locator("tbody tr", { hasText: "TINY-TEST-MIB.mib" });
  await expect(row.getByRole("button", { name: "Delete" })).toHaveCount(0);
  const [source] = await Promise.all([viewer.context.waitForEvent("page"), row.getByRole("link", { name: "Source" }).click()]);
  await source.waitForLoadState();
  expect(await source.locator("body").innerText()).toContain("TINY-TEST-MIB DEFINITIONS ::= BEGIN");
  expect(viewer.watched.problems).toEqual([]);
  await viewer.context.close();
});

test("M4 Delete refuses a MIB another imports, and deletes it once nothing does", { tag: "@quick" }, async ({ page }) => {
  const asked: string[] = [];
  await page.goto("/mibs");
  const rows = page.locator("section", { has: page.locator("h2", { hasText: "Imported MIBs" }) }).locator("tbody tr");
  await rows.filter({ hasText: "TINY-TEST-MIB.mib" }).getByRole("button", { name: "Delete" }).click();
  asked.push(await answerYes(page));
  await expect(page.locator(".banner-error")).toContainText("CHILD-TEST-MIB");
  await expect(rows).toHaveCount(2);
  await rows.filter({ hasText: "CHILD-TEST-MIB.mib" }).getByRole("button", { name: "Delete" }).click();
  asked.push(await answerYes(page));
  await expect(page.locator(".banner-ok")).toHaveText("Deleted CHILD-TEST-MIB.");
  await rows.filter({ hasText: "TINY-TEST-MIB.mib" }).getByRole("button", { name: "Delete" }).click();
  asked.push(await answerYes(page));
  await expect(page.locator(".banner-ok")).toHaveText("Deleted TINY-TEST-MIB.");
  await expect(page.locator(".empty", { hasText: "No custom MIBs imported." })).toBeVisible();
  expect(asked).toEqual(["Delete TINY-TEST-MIB?", "Delete CHILD-TEST-MIB?", "Delete TINY-TEST-MIB?"]);
});

test("M5 the vendor table filters by name or number", { tag: "@quick" }, async ({ page }) => {
  await page.goto("/mibs");
  const table = page.locator("section", { has: page.locator("h2", { hasText: "Vendor identification" }) });
  const rows = table.locator("tbody tr");
  await expect(rows.first()).toBeVisible();
  const all = await rows.count();
  expect(all).toBeGreaterThan(5);
  await table.getByLabel("Filter vendors").fill("cisco");
  await expect(rows.first()).toContainText("Cisco");
  expect(await rows.count()).toBeLessThan(all);
  for (const vendor of await rows.locator("td:first-child").allInnerTexts()) expect(vendor.toLowerCase()).toContain("cisco");
  await table.getByLabel("Filter vendors").fill("30065");
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText("Arista");
  await table.getByLabel("Filter vendors").fill("");
  await expect(rows).toHaveCount(all);
});
