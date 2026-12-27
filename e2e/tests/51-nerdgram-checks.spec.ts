// NerdGram's checks and pictures (#128): after a sync, NerdPoll asks NerdGram to check the
// diagram it wrote and shows what was found; Diagrams shows each diagram as NerdGram draws it,
// as an image only, so a script in the SVG never runs. This file adds its own network and
// connection, and deletes both at the end.
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { NERDGRAM_TOKEN, NERDGRAM_URL, answerYes, api, ensureNetwork, ensureV2c, expect, scan, test, openSettings } from "./lab.js";

test.describe.configure({ mode: "serial" });

const CONNECTION = "Checks NerdGram";
const NETWORK = "Checks site";
const PATH = `Checks/${NETWORK}.mmd`;

const connections = (page: Page) => page.locator("section", { has: page.locator("h2", { hasText: "NerdGram connections" }) });

let networkId = 0;

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(context.request);
  networkId = await ensureNetwork(client, NETWORK, { targets: "203.0.113.53", snmpCredentialIds: [await ensureV2c(client)] });
  expect((await scan(client, networkId)).status).toBe("completed");
  const created = await client.post("/nerdgram", {
    name: CONNECTION,
    baseUrl: NERDGRAM_URL,
    allowHttp: true,
    token: NERDGRAM_TOKEN,
    folder: "Checks",
    allNetworks: false,
    networkIds: [networkId],
    autoSync: false,
    baselineKeep: 0,
    tagFacts: [],
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  await context.close();
});

test("G15 A sync says what NerdGram's checks found, and Diagrams lists them and shows each diagram as NerdGram draws it, as an image only", async ({ page }) => {
  // Someone has edited the diagram in NerdGram: its checks now find an error and two warnings.
  const lint = await page.request.post(`${NERDGRAM_URL}/lab/nerdgram/lint`, {
    data: {
      path: PATH,
      diagnostics: [
        { ruleId: "duplicate-sibling", severity: "warning", message: "Two siblings are both named WAN.", line: 6 },
        { ruleId: "parse", severity: "error", message: "Parse error on line 9: expecting a node.", line: 9 },
        { ruleId: "empty-node", severity: "warning", message: "This node has no text.", line: 11 },
      ],
    },
  });
  expect(lint.ok()).toBe(true);

  await openSettings(page);
  const card = connections(page);
  const row = card.locator("tbody tr", { hasText: CONNECTION });
  await row.getByRole("button", { name: "Sync now" }).click();
  await expect(card.locator("ul li", { hasText: `${NETWORK} →` })).toContainText(`${NETWORK} → ${PATH}: Sent 1 device. NerdGram's checks found 1 error and 2 warnings.`);

  // Diagrams: a Checks column with a pill for each kind, then the messages, the error first, with their lines.
  await row.getByRole("button", { name: "Diagrams" }).click();
  const modal = page.locator(".modal");
  const diagram = modal.locator("tbody tr", { hasText: NETWORK });
  await expect(modal.locator("thead th")).toHaveText(["Diagram", "Last sent", "Last sync", "Baseline", "Checks", "Cabling", "IP plans", ""]);
  const checks = diagram.locator(".lint-cell");
  await expect(checks.locator(".pill")).toHaveText(["1 error", "2 warnings"]);
  await expect(checks.locator(".lint-list li")).toHaveText([
    "Line 9Parse error on line 9: expecting a node.",
    "Line 6Two siblings are both named WAN.",
    "Line 11This node has no text.",
  ]);
  await expect(checks.locator(".lint-list li").first()).toHaveClass(/lint-error/);

  // Show: NerdGram's picture, shown as an image from a blob: URL. The fake's SVG carries a script; it never runs.
  await diagram.getByRole("button", { name: `Show ${NETWORK} as NerdGram draws it` }).click();
  const picture = modal.locator(".diagram-picture");
  await expect(picture.getByRole("heading", { name: `${NETWORK} as NerdGram draws it` })).toBeVisible();
  await expect(picture).toContainText(PATH);
  const image = picture.locator("img");
  await expect(image).toHaveAttribute("src", /^blob:/);
  await expect(image).toHaveAttribute("alt", `${NETWORK}, as NerdGram draws it`);
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(320);
  expect(await page.evaluate(() => (window as unknown as { __nerdgramPictureScript?: number }).__nerdgramPictureScript)).toBeUndefined();
  // Nothing of the SVG is put into the page itself.
  expect(await modal.locator("svg title", { hasText: PATH }).count()).toBe(0);
  await expect(diagram.getByRole("button", { name: `Show ${NETWORK} as NerdGram draws it` })).toHaveText("Hide");

  // Download SVG and PNG save the picture under the diagram's name.
  const [svg] = await Promise.all([page.waitForEvent("download"), picture.getByRole("button", { name: "Download SVG" }).click()]);
  expect(svg.suggestedFilename()).toBe(`${NETWORK}.svg`);
  // NerdGram draws light lines for a dark page and leaves the page out; NerdPoll puts it in, so any viewer shows them.
  expect(readFileSync(await svg.path(), "utf8")).toMatch(/^<svg [^>]*><rect x="0" y="0" width="320" height="\d+" fill="#333333"\/>/);
  const [png] = await Promise.all([page.waitForEvent("download"), picture.getByRole("button", { name: "Download PNG" }).click()]);
  expect(png.suggestedFilename()).toBe(`${NETWORK}.png`);

  // In the dark theme the messages keep their contrast, and the picture's frame takes the theme's color.
  const theme = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
  await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
  const colors = await checks.locator(".lint-list li").first().evaluate((item) => ({ ink: getComputedStyle(item).color, background: getComputedStyle(item).backgroundColor }));
  expect(colors.ink).not.toBe(colors.background);
  const frame = await picture.locator(".diagram-picture-frame").evaluate((item) => getComputedStyle(item).backgroundColor);
  expect(frame).not.toBe("rgb(255, 255, 255)");
  expect(frame).not.toBe("rgba(0, 0, 0, 0)");
  // Nothing overlaps: the picture's buttons sit beside its heading, inside the panel's padding.
  const panel = (await picture.boundingBox())!;
  const head = (await picture.getByRole("heading").boundingBox())!;
  expect(head.x).toBeGreaterThan(panel.x + 8);
  await page.evaluate((value) => (value ? document.documentElement.setAttribute("data-theme", value) : document.documentElement.removeAttribute("data-theme")), theme);

  await picture.getByRole("button", { name: "Hide" }).click();
  await expect(picture).toHaveCount(0);
  await modal.locator(".form-actions").getByRole("button", { name: "Close" }).click();
  await expect(modal).toHaveCount(0);

  // Leave the lab as the files after this one expect.
  await page.request.post(`${NERDGRAM_URL}/lab/nerdgram/lint`, { data: { path: PATH, diagnostics: [] } });
  await row.getByRole("button", { name: "Delete" }).click();
  await answerYes(page);
  await expect(card.locator(".banner-ok")).toHaveText(`Deleted ${CONNECTION}.`);
  expect((await api(page.request).del(`/networks/${networkId}`)).status).toBeLessThan(300);
});
