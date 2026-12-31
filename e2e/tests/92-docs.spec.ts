// The guides behind the Docs button (#243): NerdPoll's own Markdown files and screenshots, built into the interface.
import { readdirSync, readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { api, ensureHqDevices, ensureUser, expect, signedIn, test, watch } from "./lab.js";

const REPOSITORY = new URL("../../", import.meta.url);
/** Every guide, by its address in the docs tab. */
const GUIDES = ["README.md", "CHANGELOG.md", "SECURITY.md", ...readdirSync(new URL("docs/", REPOSITORY)).filter((name) => name.endsWith(".md")).map((name) => `docs/${name}`)].map((path) => `/docs/${path}`);

let deviceId = 0;
let scanId = 0;
test.beforeAll(async ({ browser }) => {
  const admin = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(admin.request);
  await ensureHqDevices(client);
  await ensureUser(client, "vera");
  deviceId = (await client.get("/devices?search=core1")).body.items[0].id;
  scanId = (await client.get("/scans")).body.items[0].id;
  await admin.close();
});

const docs = (page: Page) => page.getByRole("link", { name: "Docs", exact: true });
const guide = (page: Page) => page.locator(".docs-guide article");
const section = (page: Page, name: string) => guide(page).getByRole("heading", { name, exact: true });

/** The page's guide, opened by its button. */
async function open(page: Page): Promise<Page> {
  const [tab] = await Promise.all([page.waitForEvent("popup"), docs(page).click()]);
  await expect(guide(tab)).toBeVisible();
  return tab;
}

test("E21 Docs on every page opens the guide to that page in a new tab, at its section", async ({ page }) => {
  const guides: [path: string, heading: string][] = [
    ["/dashboard", "Documentation"],
    ["/devices", "Devices"],
    [`/devices/${deviceId}`, "Device details"],
    ["/map", "Map"],
    ["/subnets", "Subnets and VLANs"],
    ["/configurations", "Configurations"],
    ["/changes", "Changes"],
    ["/networks", "Networks"],
    ["/scans", "Scans"],
    [`/scans/${scanId}`, "Scan details"],
    ["/credentials", "Credentials"],
    ["/mibs", "MIBs and vendors"],
    ["/crypto", "Crypto inventory"],
    ["/cbom", "CBOM"],
    ["/settings", "Settings and outputs"],
    ["/cluster", "The Cluster page"],
    ["/users", "Users, roles, and sign-in"],
    ["/tokens", "API tokens"],
    ["/audit", "Audit log"],
    ["/profile", "Your profile"],
  ];
  for (const [path, heading] of guides) {
    await page.goto(path);
    await expect(docs(page), path).toHaveCount(1);
    // After About, before the page's own buttons, at the right of its title.
    await expect(page.locator(".page-head .toolbar > *").first(), path).toHaveText("About");
    await expect(page.locator(".page-head .toolbar > *").nth(1), path).toHaveText("Docs");
    expect((await docs(page).boundingBox())!.x, path).toBeGreaterThan((await page.locator("main h1").boundingBox())!.x + 100);
    const tab = await open(page);
    const watched = watch(tab);
    await expect(section(tab, heading), path).toBeInViewport();
    // With every screenshot above it loaded, it still stands at the top of the screen.
    await tab.waitForLoadState("networkidle");
    await expect.poll(async () => (await section(tab, heading).boundingBox())!.y, { message: path }).toBeLessThan(400);
    expect((await section(tab, heading).boundingBox())!.y, path).toBeGreaterThanOrEqual(-1);
    expect(watched.problems).toEqual([]);
    await tab.close();
    expect(new URL(page.url()).pathname).toBe(path);
  }
});

test("E22 the docs tab has the version and no menu, keeps links between guides, and Back returns to the place", async ({ page }) => {
  await page.goto("/dashboard");
  const tab = await open(page);
  const { version, codename } = (await api(page.request).get("/about")).body as { version: string; codename: string };
  await expect(tab.getByText(`Docs for v${version} ${codename}`.trim(), { exact: true })).toBeVisible();
  await expect(tab).toHaveTitle("Docs · NerdPoll1337");
  await expect(tab.getByRole("banner").getByRole("heading", { name: "Docs" })).toBeVisible();
  await expect(tab.getByRole("banner").getByRole("link", { name: "NerdPoll1337 home" })).toBeVisible();
  await expect(tab.getByRole("navigation")).toHaveCount(0);

  // To another guide, to a section of it, and back to where the link was.
  await guide(tab).getByRole("link", { name: "Security", exact: true }).click();
  await expect(tab).toHaveURL(/\/docs\/docs\/security\.md$/);
  await expect(section(tab, "Security")).toBeInViewport();
  await expect.poll(() => tab.evaluate(() => window.scrollY)).toBe(0);
  await tab.goBack();
  await expect(tab).toHaveURL(/\/docs\/docs\/README\.md$/);
  await expect(guide(tab).getByRole("link", { name: "Security", exact: true })).toBeInViewport();

  await guide(tab).getByRole("link", { name: "Users, roles, and sign-in" }).click();
  await guide(tab).getByRole("link", { name: "Single sign-on", exact: true }).first().click();
  await expect(tab).toHaveURL(/users\.md#single-sign-on$/);
  await expect(section(tab, "Single sign-on")).toBeInViewport();
  await expect(section(tab, "Single sign-on")).toBeFocused();
  await tab.goBack();
  await expect(tab).toHaveURL(/users\.md$/);

  // Out of NerdPoll: marked, and in a tab of its own. Nothing is opened here.
  await tab.goto("/docs/docs/README.md");
  const outside = guide(tab).getByRole("link", { name: "License (opens outside NerdPoll)" });
  await expect(outside).toHaveAttribute("href", `https://github.com/NetworkNerd1337/nerdpoll1337/blob/v${version}/LICENSE`);
  await expect(outside).toHaveAttribute("target", "_blank");
  await expect(outside.locator("svg")).toBeVisible();
  // /docs alone is the index.
  await tab.goto("/docs");
  await expect(section(tab, "Documentation")).toBeVisible();
  await tab.close();
});

test("E23 no guide asks another host for anything or logs an error, and every screenshot loads", async ({ page, baseURL }) => {
  const elsewhere: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).origin !== baseURL) elsewhere.push(request.url());
  });
  expect(GUIDES.length).toBeGreaterThan(30);
  let pictures = 0;
  for (const path of GUIDES) {
    await page.goto(path);
    await expect(guide(page).locator("h1").first(), path).toBeVisible();
    await page.waitForLoadState("networkidle");
    const images = await guide(page).locator("img").evaluateAll((all) => all.map((image) => ({ src: (image as HTMLImageElement).src, width: (image as HTMLImageElement).naturalWidth })));
    expect(images.filter((image) => image.width === 0), path).toEqual([]);
    pictures += images.length;
  }
  expect(pictures).toBeGreaterThan(50);
  expect(elsewhere).toEqual([]);
  await page.goto("/docs/docs/nothing.md");
  await expect(page.locator(".banner-error")).toHaveText("That page is not in the guides that ship with NerdPoll.");
});

test("E24 a guide has NerdPoll's look in both themes, and fits a phone, where Docs is its icon", async ({ page }) => {
  for (const theme of ["light", "dark"]) {
    await page.addInitScript((value) => localStorage.setItem("nerdpoll.appearance", value), theme);
    await page.goto("/docs/docs/https.md");
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(guide(page).locator("h1")).toBeVisible();
    const found = await page.evaluate(() => {
      const style = (selector: string) => getComputedStyle(document.querySelector(`.docs-guide ${selector}`)!);
      const variable = (name: string) => {
        const probe = document.createElement("i");
        probe.style.color = `var(${name})`;
        document.body.append(probe);
        const { color } = getComputedStyle(probe);
        probe.remove();
        return color;
      };
      const family = (selector: string) => style(selector).fontFamily.split(",")[0]!.replaceAll('"', "");
      return {
        families: [family("h1"), family("h2"), family("p"), family("pre code")],
        size: style("p").fontSize,
        text: style("p").color === variable("--ink"),
        link: style("p a").color === variable("--accent"),
        code: style("pre").backgroundColor === variable("--bg-muted"),
        table: style(".docs-table").backgroundColor === variable("--bg-elevated"),
      };
    });
    expect(found, theme).toEqual({ families: ["Fraunces", "Fraunces", "IBM Plex Sans", "IBM Plex Mono"], size: "16px", text: true, link: true, code: true, table: true });
  }

  await page.setViewportSize({ width: 390, height: 844 });
  const wide: string[] = [];
  for (const path of GUIDES) {
    await page.goto(path);
    await expect(guide(page).locator("h1").first(), path).toBeVisible();
    const width = await page.evaluate(() => {
      // The page clips what is too wide, so ask each block too.
      const blocks = [...document.querySelectorAll(".docs-top > *, .docs-guide article > *")].map((block) => Math.ceil(block.getBoundingClientRect().right));
      const inside = [...document.querySelectorAll(".docs-guide :is(p, li, h1, h2, h3, h4)")].filter((block) => !block.closest(".docs-table")).map((block) => (block.scrollWidth > block.clientWidth + 1 ? 9_999 : 0));
      return Math.max(document.documentElement.scrollWidth, ...blocks, ...inside);
    });
    if (width > 391) wide.push(`${path}: ${width}`);
  }
  expect(wide).toEqual([]);
  await page.goto("/devices");
  const box = (await docs(page).boundingBox())!;
  expect(box.width).toBeLessThan(40);
  await expect(docs(page).locator("svg")).toBeVisible();
});

test("E25 a viewer can read the guides, and nobody who has not signed in", async ({ browser, baseURL }) => {
  const viewer = await signedIn(browser, "vera");
  await viewer.page.goto("/networks");
  const tab = await open(viewer.page);
  await expect(section(tab, "Networks")).toBeInViewport();
  await viewer.page.goto("/devices");
  await expect(docs(viewer.page)).toBeVisible();
  expect(viewer.watched.problems).toEqual([]);
  await viewer.context.close();

  const anonymous = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  const page = await anonymous.newPage();
  await page.goto("/docs/docs/features.md");
  await page.waitForURL(`${baseURL}/`);
  await expect(page.locator(".docs-guide")).toHaveCount(0);
  await anonymous.close();
});

test("E26 About on every page says what is running and links to the project, asking no other host", async ({ page, browser, baseURL }) => {
  const about = (on: Page) => on.getByRole("button", { name: "About NerdPoll1337" });
  const dialog = (on: Page) => on.getByRole("dialog", { name: "About NerdPoll1337" });
  const fact = (on: Page, name: string) => dialog(on).locator("dt", { hasText: name }).locator("+ dd");
  const elsewhere: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).origin !== baseURL) elsewhere.push(request.url());
  });
  const running = (await api(page.request).get("/about")).body as { version: string; codename: string };
  for (const path of ["/dashboard", `/devices/${deviceId}`, "/map", "/settings", "/profile", "/docs/docs/README.md"]) {
    await page.goto(path);
    await about(page).click();
    await expect(fact(page, "Version"), path).toHaveText(`v${running.version}`);
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toHaveCount(0);
    await expect(about(page), path).toBeFocused();
  }

  // By keyboard, with everything it says.
  await page.keyboard.press("Enter");
  if (running.codename) await expect(fact(page, "Code name")).toHaveText(running.codename);
  await expect(fact(page, "Install")).toHaveText("Node.js");
  // three.js is listed by the version that is installed, once NerdPoll uses it.
  const { dependencies } = JSON.parse(readFileSync(new URL("client/package.json", REPOSITORY), "utf8")) as { dependencies: Record<string, string> };
  if (dependencies.three) {
    const { version } = JSON.parse(readFileSync(new URL("client/node_modules/three/package.json", REPOSITORY), "utf8")) as { version: string };
    await expect(fact(page, "Three.js")).toHaveText(`Three.js ${version}`);
    await expect(fact(page, "Three.js").getByRole("link")).toHaveAttribute("href", `https://github.com/mrdoob/three.js/releases/tag/r${version.split(".")[1]}`);
  } else await expect(fact(page, "Three.js")).toHaveCount(0);
  for (const [name, href] of [
    ["NerdPoll1337 on GitHub", "https://github.com/NetworkNerd1337/nerdpoll1337"],
    ["Releases", "https://github.com/NetworkNerd1337/nerdpoll1337/releases"],
    ["Report a bug or request a feature", "https://github.com/NetworkNerd1337/nerdpoll1337/issues"],
    ["Documentation", "/docs/docs/README.md"],
    ["MIT + No Capture License (MITNC-1.1)", "https://github.com/NetworkNerd1337/nerdpoll1337/blob/main/LICENSE"],
  ] as const) {
    await expect(dialog(page).getByRole("link", { name, exact: true })).toHaveAttribute("href", href);
    await expect(dialog(page).getByRole("link", { name, exact: true })).toHaveAttribute("target", "_blank");
  }
  await dialog(page).getByText("Close", { exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);

  // On a phone the button is its icon, and the pop-up fits.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/devices");
  expect((await about(page).boundingBox())!.width).toBeLessThan(40);
  await about(page).click();
  await expect(fact(page, "Version")).toBeVisible();
  expect(await dialog(page).evaluate((box) => box.scrollWidth - box.clientWidth)).toBeLessThanOrEqual(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(elsewhere).toEqual([]);

  const viewer = await signedIn(browser, "vera");
  await viewer.page.goto("/devices");
  await about(viewer.page).click();
  await expect(fact(viewer.page, "Version")).toHaveText(`v${running.version}`);
  expect(viewer.watched.problems).toEqual([]);
  await viewer.context.close();
});
