import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { answerYes, api, confirmDialog, ensureNetwork, ensureUser, ensureV2c, expect, scan, signedIn, test } from "./lab.js";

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
/** A switch maker NerdPoll does not know, whose two switches are in the lab. */
const oddMib = (updated: string, models: string) => `ODD-PRODUCTS-MIB DEFINITIONS ::= BEGIN
IMPORTS
    MODULE-IDENTITY, OBJECT-IDENTITY, enterprises FROM SNMPv2-SMI;

oddNetworks MODULE-IDENTITY
    LAST-UPDATED "${updated}0000Z"
    ORGANIZATION "Odd Networks, Inc."
    CONTACT-INFO "noc@example.com"
    DESCRIPTION "A test MIB."
    ::= { enterprises 99986 }

oddProducts OBJECT IDENTIFIER ::= { oddNetworks 1 }
${models}
END
`;
const MODEL_48 = "oddEdge48 OBJECT IDENTIFIER ::= { oddProducts 48 }";
const MODEL_24 = "oddEdge24 OBJECT IDENTIFIER ::= { oddProducts 24 }";
const file = (name: string, source: string | Buffer) => ({ name, mimeType: "text/plain", buffer: Buffer.from(source) });

const imported = (page: Page) => page.locator("section", { has: page.locator("h2", { hasText: "Imported MIBs" }) }).locator("tbody tr");
const review = (page: Page) => page.getByRole("dialog");
/** Chooses files, and waits for what NerdPoll says of them. */
async function choose(page: Page, files: ReturnType<typeof file>[] | string, label = "MIB files") {
  await page.getByLabel(label, { exact: true }).setInputFiles(files);
  await expect(review(page).locator("tbody tr").first()).toBeVisible();
  return review(page).locator("tbody tr");
}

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

test("M2 Import MIB files takes files in any order, shows what each would do, and stores nothing before Import", { tag: "@quick" }, async ({ page }) => {
  await page.goto("/mibs");
  await expect(page.locator(".empty", { hasText: "No custom MIBs imported." })).toBeVisible();
  // The child alone works, and says which file its names wait for.
  let rows = await choose(page, [file("CHILD-TEST-MIB.mib", CHILD_MIB)]);
  await expect(rows).toContainText(["Works, some names missing"]);
  await expect(rows).toContainText(["2 names wait for TINY-TEST-MIB."]);
  await review(page).getByRole("button", { name: "Cancel" }).click();
  await expect(imported(page)).toHaveCount(0);
  await choose(page, [file("CHILD-TEST-MIB.mib", CHILD_MIB)]);
  await review(page).getByRole("button", { name: "Import 1 MIB" }).click();
  await expect(page.locator(".banner-ok")).toHaveText("Imported CHILD-TEST-MIB.");
  await expect(imported(page)).toContainText(["Some names missing"]);
  // The other one completes it. A broken file and a file that is no MIB stop nothing.
  rows = await choose(page, [file("broken.mib", "BROKEN-MIB DEFINITIONS ::= BEGIN\nbroken OBJECT IDENTIFIER ::= { enterprises\n"), file("README.txt", "Read me."), file("CHILD-TEST-MIB.mib", CHILD_MIB), file("TINY-TEST-MIB.mib", TINY_MIB)]);
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: "broken.mib" })).toContainText(/Can't be read.*Line \d+: /);
  await expect(rows.filter({ hasText: "CHILD-TEST-MIB" })).toContainText("Already imported");
  await expect(rows.filter({ hasText: "TINY-TEST-MIB" })).toContainText("New");
  await expect(review(page).getByText("1 file left out")).toBeVisible();
  await review(page).getByRole("button", { name: "Import 1 MIB" }).click();
  await expect(page.locator(".banner-ok")).toHaveText("Imported TINY-TEST-MIB.");
  await expect(page.locator(".banner-error")).toHaveCount(0);
  await expect(imported(page)).toHaveCount(2);
  await expect(page.getByText("Some names missing")).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Example", exact: true })).toContainText("2 files");
  await page.getByLabel("OID or name").fill("1.3.6.1.4.1.99999.1.2.24");
  await page.getByRole("button", { name: "Translate" }).click();
  await expect(page.locator("main p.mono")).toHaveText("1.3.6.1.4.1.99999.1.2.24 = CHILD-TEST-MIB::childSwitch24");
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

test("M4 Delete says what loses its names, and deletes one MIB or all that are selected", { tag: "@quick" }, async ({ page }) => {
  await page.goto("/mibs");
  const rows = imported(page);
  await rows.filter({ hasText: "TINY-TEST-MIB.mib" }).getByRole("button", { name: "Delete" }).click();
  await expect(confirmDialog(page)).toContainText("Some names will be missing in CHILD-TEST-MIB");
  expect(await answerYes(page)).toBe("Delete TINY-TEST-MIB?");
  await expect(page.locator(".banner-ok")).toHaveText("Deleted TINY-TEST-MIB.");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText(["Some names missing"]);
  await choose(page, [file("TINY-TEST-MIB.mib", TINY_MIB)]);
  await review(page).getByRole("button", { name: "Import 1 MIB" }).click();
  await expect(rows).toHaveCount(2);
  await page.getByLabel("Select all of Example").check();
  await expect(page.getByText("2 selected")).toBeVisible();
  await page.getByRole("button", { name: "Delete selected" }).click();
  await expect(confirmDialog(page)).toContainText("No device and no other MIB uses them.");
  expect(await answerYes(page)).toBe("Delete 2 MIBs?");
  await expect(page.locator(".banner-ok")).toContainText("CHILD-TEST-MIB and TINY-TEST-MIB");
  await expect(page.locator(".empty", { hasText: "No custom MIBs imported." })).toBeVisible();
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

test("M19 a folder, a .zip, and files dropped on the page import in one go, and Download gives them back as a .zip", async ({ page }, info) => {
  const folder = info.outputPath("vendor");
  mkdirSync(`${folder}/v2`, { recursive: true });
  writeFileSync(`${folder}/v2/CHILD-TEST-MIB.my`, CHILD_MIB);
  writeFileSync(`${folder}/TINY-TEST-MIB.txt`, TINY_MIB);
  writeFileSync(`${folder}/TINY-TEST-MIB.old`, TINY_MIB.replace("202601", "201901"));
  writeFileSync(`${folder}/notes.pdf`, Buffer.from([37, 80, 68, 70, 0, 1]));
  await page.goto("/mibs");
  let rows = await choose(page, folder, "Folder of MIB files");
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: "TINY-TEST-MIB.old" })).toContainText("TINY-TEST-MIB.txt holds the same MIB");
  await expect(review(page).getByLabel("Import TINY-TEST-MIB").and(page.locator(":checked"))).toHaveCount(1);
  await expect(review(page).getByText("1 file left out")).toBeVisible();
  await review(page).getByRole("button", { name: "Import 2 MIBs" }).click();
  await expect(imported(page)).toHaveCount(2);
  await expect(imported(page).filter({ hasText: "TINY-TEST-MIB.txt" })).toContainText("2026");
  // Out as a .zip, and in again from it.
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download the MIBs of Example" }).click()]);
  expect(download.suggestedFilename()).toBe("nerdpoll-mibs.zip");
  const archive = readFileSync(await download.path());
  await page.getByRole("button", { name: "Delete all of Example" }).click();
  expect(await answerYes(page)).toBe("Delete all 2 MIBs of Example?");
  await expect(imported(page)).toHaveCount(0);
  rows = await choose(page, [file("vendor.zip", archive)]);
  await expect(rows).toHaveCount(2);
  await review(page).getByRole("button", { name: "Import 2 MIBs" }).click();
  await expect(imported(page)).toHaveCount(2);
  // Dropped.
  const data = await page.evaluateHandle((text) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([text], "TINY-TEST-MIB.mib"));
    return transfer;
  }, TINY_MIB);
  await page.getByRole("group", { name: "Import MIB files" }).dispatchEvent("drop", { dataTransfer: data });
  await expect(review(page).locator("tbody tr")).toContainText(["Already imported"]);
  await expect(review(page).getByRole("button", { name: "Nothing to import" })).toBeDisabled();
  await review(page).getByRole("button", { name: "Close" }).last().click();
  const client = api(page.request);
  const items = (await client.get("/mibs")).body.items as { id: number }[];
  expect((await client.post("/mibs/delete", { ids: items.map((mib) => mib.id) })).status).toBe(200);
});

test("M20 a vendor's MIB names the vendor and the models of the devices there are, at once, and the vendor can be renamed", async ({ page }) => {
  const client = api(page.request);
  const networkId = await ensureNetwork(client, "Odd site", { targets: "203.0.113.183-184", snmpCredentialIds: [await ensureV2c(client)] });
  expect((await scan(client, networkId)).status).toBe("completed");
  await page.goto("/mibs");
  await choose(page, [file("ODD-PRODUCTS-MIB.mib", oddMib("20240101", `${MODEL_48}\n${MODEL_24}`))]);
  await review(page).getByRole("button", { name: "Import 1 MIB" }).click();
  await expect(page.locator(".banner-ok")).toContainText("Imported ODD-PRODUCTS-MIB. 2 devices have a new model or vendor name.");
  await expect(imported(page)).toContainText(["names 2 devices"]);
  await page.getByRole("link", { name: "Show devices" }).click();
  await expect(page.locator("tbody tr")).toHaveCount(2);
  await expect(page.locator("tbody tr").filter({ hasText: "odd-sw1" })).toContainText("oddEdge48");
  await expect(page.locator("tbody tr").filter({ hasText: "odd-sw2" })).toContainText("oddEdge24");
  await page.getByRole("link", { name: "odd-sw1.example.com" }).click();
  await expect(page.locator("dl").first()).toContainText("Odd Networks");
  await expect(page.locator("dl").first()).toContainText("ODD-PRODUCTS-MIB::oddEdge48");
  await page.goto("/devices");
  await page.getByLabel("Search devices").fill("oddEdge24");
  await expect(page.locator("tbody tr")).toHaveCount(1);
  // The vendor's name is a person's to correct, and the MIB's to have back.
  await page.goto("/mibs");
  await page.getByLabel("Filter vendors").fill("99986");
  const vendor = page.locator("section", { has: page.locator("h2", { hasText: "Vendor identification" }) }).locator("tbody tr");
  await expect(vendor).toContainText(["from ODD-PRODUCTS-MIB"]);
  await vendor.getByRole("button", { name: "Rename Odd Networks" }).click();
  await page.getByLabel("Vendor name").fill("OddNet");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".banner-ok")).toContainText("Enterprise 99986 is now OddNet.");
  await expect(vendor).toContainText(["ODD-PRODUCTS-MIB says Odd Networks"]);
  await expect(page.getByRole("group", { name: "OddNet" })).toBeVisible();
  await page.goto("/devices?vendor=OddNet");
  await expect(page.locator("tbody tr")).toHaveCount(2);
  await page.goto("/mibs");
  await page.getByLabel("Filter vendors").fill("99986");
  await vendor.getByRole("button", { name: "Rename OddNet" }).click();
  await page.getByRole("button", { name: "Use the MIB's name" }).click();
  await expect(vendor).toContainText(["from ODD-PRODUCTS-MIB"]);
});

test("M21 Replace shows what the new file changes first, and keeps the old one when the new one can't be read", async ({ page }) => {
  await page.goto("/mibs");
  const row = imported(page).filter({ hasText: "ODD-PRODUCTS-MIB" });
  const replace = async (content: string) => {
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), row.getByRole("button", { name: "Replace" }).click()]);
    await chooser.setFiles(file("ODD-PRODUCTS-MIB.mib", content));
    await expect(review(page).locator("tbody tr")).toHaveCount(1);
  };
  await replace("ODD-PRODUCTS-MIB DEFINITIONS ::= BEGIN\noddNetworks OBJECT IDENTIFIER ::= {");
  await expect(review(page)).toContainText("Can't be read");
  await expect(review(page).getByRole("button", { name: "Nothing to import" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(row).toContainText("names 2 devices");
  await replace(TINY_MIB);
  await expect(review(page)).toContainText("This file does not hold ODD-PRODUCTS-MIB.");
  await page.keyboard.press("Escape");
  await replace(oddMib("20250601", MODEL_48));
  await expect(review(page)).toContainText("Newer version");
  await review(page).getByRole("button", { name: "Replace" }).click();
  await expect(page.locator(".banner-ok")).toContainText("Imported ODD-PRODUCTS-MIB.");
  await expect(imported(page)).toHaveCount(1);
  await expect(row).toContainText("2025");
  // An older one only when it is asked for.
  await replace(oddMib("20240101", `${MODEL_48}\n${MODEL_24}`));
  await expect(review(page)).toContainText("Older version");
  await review(page).getByLabel("Import ODD-PRODUCTS-MIB").check();
  await review(page).getByRole("button", { name: "Replace" }).click();
  await expect(page.locator(".banner-ok")).toContainText("Imported ODD-PRODUCTS-MIB. 1 device has a new model or vendor name.");
  // The names go with the MIB.
  await row.getByRole("button", { name: "Delete" }).click();
  await expect(confirmDialog(page)).toContainText("2 devices will lose a model or vendor name: odd-sw1.example.com and odd-sw2.example.com.");
  await answerYes(page);
  await expect(imported(page)).toHaveCount(0);
  await page.goto("/devices?vendor=Odd+Networks");
  await expect(page.locator("tbody tr")).toHaveCount(0);
  const client = api(page.request);
  const networks = (await client.get("/networks")).body.items as { id: number; name: string }[];
  expect((await client.del(`/networks/${networks.find((network) => network.name === "Odd site")!.id}`)).status).toBeLessThan(300);
});
