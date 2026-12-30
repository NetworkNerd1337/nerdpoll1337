// Rules that hold on every page: loading and empty states, banners, busy
// buttons, dialogs, destructive actions, and a clean console.
import type { Page, Request } from "@playwright/test";
import { api, confirmDialog, ensureCryptoScanned, ensureUser, expect, signedIn, test, tokenAdmin, type Api, addCredential, visit } from "./lab.js";

test.describe.configure({ mode: "serial" });

const TINY_MIB = `E2E-TINY-MIB DEFINITIONS ::= BEGIN
IMPORTS
    MODULE-IDENTITY, enterprises FROM SNMPv2-SMI;

e2eTinyMib MODULE-IDENTITY
    LAST-UPDATED "202601010000Z"
    ORGANIZATION "Example"
    CONTACT-INFO "noc@example.com"
    DESCRIPTION "A test MIB."
    ::= { enterprises 99998 }

END
`;

let deviceId = 0;
let networkId = 0;
let scanId = 0;

/** Every page of the app, with the ids of a device and a scan that exist. */
const pages = () => ["/dashboard", "/devices", `/devices/${deviceId}`, "/map", "/subnets", "/configurations?tab=rules", "/crypto", "/cbom", "/networks", "/scans", `/scans/${scanId}`, "/changes", "/cluster", "/credentials", "/mibs", "/settings", "/users", "/tokens", "/audit", "/profile"];

test.beforeAll(async ({ browser }) => {
  const admin = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(admin.request);
  // The CBOM pages have their buttons only once a crypto scan found something.
  networkId = await ensureCryptoScanned(client);
  await ensureUser(client, "vera");
  deviceId = (await client.get("/devices?search=core1")).body.items[0].id;
  scanId = (await client.get("/scans")).body.items[0].id;
  // An API token to delete; the API tokens rows leave one.
  if (!((await client.get("/tokens")).body.items as unknown[]).length) {
    const tara = await tokenAdmin(browser);
    expect((await tara.client.post("/tokens", { name: "Spare token", role: "viewer", code: await tara.codes.next() })).status).toBe(201);
    await tara.context.close();
  }
  await admin.close();
});

test("E1 every page shows Loading while it loads, and an empty state when there is nothing", async ({ page }) => {
  // Hold every API answer but the session check for a moment.
  await page.route(
    (url) => url.pathname.startsWith("/api/") && url.pathname !== "/api/auth/me",
    async (route) => {
      if (route.request().method() === "GET") await new Promise((done) => setTimeout(done, 1_200));
      await route.continue();
    },
  );
  for (const path of pages()) {
    await visit(page, path);
    await expect(page.locator("main .empty").filter({ hasText: /^Loading .+…$/ }).first(), path).toBeVisible();
    await expect(page.locator("main .empty").filter({ hasText: /^Loading / }), path).toHaveCount(0, { timeout: 15_000 });
  }
  await page.unrouteAll({ behavior: "wait" });

  // Empty lists, as a new installation has them.
  const empty: Record<string, unknown> = {
    "/api/networks": { items: [] },
    "/api/credentials": { items: [] },
    "/api/mibs": { items: [], modules: [] },
    "/api/nerdgram": { items: [] },
    "/api/webhooks": { items: [] },
    "/api/tokens": { items: [] },
    "/api/audit": { items: [], total: 0, page: 1, pageSize: 50 },
    "/api/scans": { items: [], total: 0, page: 1, pageSize: 25 },
    "/api/devices": { items: [], total: 0, page: 1, pageSize: 25, pages: 0, vendors: [] },
    "/api/subnets": { items: [], total: 0, page: 1, pageSize: 25, unplaced: { outside: 0, ambiguous: 0 } },
    "/api/configs/rules": { items: [], checking: false },
    "/api/configs/rules/results": { items: [], total: 0, page: 1, pageSize: 25, checking: false },
    "/api/changes": { items: [], total: 0, page: 1, pageSize: 25, counts: {}, summary: "" },
    "/api/crypto/endpoints": { items: [], total: 0, page: 1, pageSize: 25 },
    "/api/crypto/findings": { items: [], total: 0, page: 1, pageSize: 50, counts: { critical: 0, high: 0, medium: 0, low: 0 }, byRule: {}, rules: [] },
    "/api/crypto/cbom/assets": { items: [], total: 0, page: 1, pageSize: 10, counts: { kinds: { protocol: 0, certificate: 0, key: 0, algorithm: 0 }, quantum: { weak: 0, vulnerable: 0, partly: 0, safe: 0, unknown: 0 }, reused: 0 }, sources: { imported: 0, both: 0 }, families: [] },
    "/api/crypto/cbom/snapshots": { items: [] },
    "/api/crypto/cbom/imports": { items: [] },
    "/api/crypto/cbom/policies": { policies: [{ id: "nist", name: "NIST transition", description: "", sources: [], configured: true, days: [{ at: "2026-01-01", label: "Today", pass: false, counts: { total: 0, meets: 0, partly: 0, fails: 0, deprecated: 0 }, imports: { total: 0, fails: 0 }, issues: {} }] }] },
    "/api/crypto/plan": { quantumYear: 2035, summary: { endpoints: 0, done: 0, now: 0, priority: 0, exposed: 0 }, milestones: [], platforms: [], items: [], total: 0, page: 1, pageSize: 10 },
    "/api/crypto/summary": {
      summary: {
        endpoints: 0,
        tlsEndpoints: 0,
        certificates: 0,
        expired: 0,
        expiringSoon: 0,
        expiringDays: 30,
        selfSigned: 0,
        untrusted: 0,
        legacyTls: 0,
        postQuantum: 0,
        tls13: 0,
        sshEndpoints: 0,
        sshPostQuantum: 0,
        sshLegacy: 0,
        hostKeys: 0,
        starttlsEndpoints: 0,
        starttlsUpgraded: 0,
        starttlsMissing: 0,
        findings: { critical: 0, high: 0, medium: 0, low: 0 },
        readiness: { keyExchange: { endpoints: 0, postQuantum: 0 }, certificateKeys: [], hostKeys: [] },
        lastScan: null,
      },
    },
  };
  await page.route(
    (url) => url.pathname in empty,
    (route) => (route.request().method() === "GET" ? route.fulfill({ json: empty[new URL(route.request().url()).pathname] }) : route.continue()),
  );
  for (const [path, text] of [
    ["/networks", "No networks yet. Add one to start discovering devices."],
    ["/credentials", "No credentials yet."],
    ["/mibs", "No custom MIBs imported."],
    ["/settings", "No NerdGram connection yet. Add one so NerdPoll knows where to send diagrams."],
    ["/settings", "No webhook yet. Add one to hear about changes without opening NerdPoll."],
    ["/tokens", "No API token yet. Create one for each script, with the smallest role it needs."],
    ["/audit", "No entries."],
    ["/scans", "No scans yet. Start one from the Networks page."],
    ["/devices", "No devices discovered yet. Define a network and run a scan to fill this list."],
    ["/subnets", "No subnets yet. A scan that reads interface addresses fills this list."],
    ["/configurations?tab=rules", "No rule yet. Add one for a line that every device must have, or must not have."],
    ["/changes", "No changes since the last scan."],
    ["/map", "No networks yet. Add one and run a scan to see it here."],
    ["/crypto", "No findings. Run a crypto scan on Networks to read TLS and SSH; SNMP findings come from discovery, and a network without them has none to show."],
    ["/crypto?tab=endpoints", "No endpoints yet. Run a crypto scan from Networks."],
    ["/cbom", "The CBOM is empty. Allow crypto scans of a network on Networks and run one: every protocol, certificate, key, and algorithm it finds is listed here."],
    ["/cbom?tab=policies", "Nothing to check yet: no crypto scan has found TLS, SSH, or IKE here."],
    ["/cbom?tab=plan", "Nothing to plan yet: no crypto scan has found TLS, SSH, or IKE here."],
    ["/cbom?tab=history", "No snapshot yet. Every crypto scan that completes keeps one, so the history of a network starts with its next scan."],
    ["/cbom?tab=imported", "No CBOM from another tool yet. A crypto scan sees what the network shows; a source code or container scanner sees what the software uses inside. Import its CycloneDX file to have both in one bill, held to the same policies."],
  ] as const) {
    await visit(page, path);
    await expect(page.locator("main .empty", { hasText: text }), path).toBeVisible();
  }
  await page.unrouteAll({ behavior: "wait" });
});

const rgb = (color: string) => (color.match(/\d+/g) ?? []).slice(0, 3).map(Number) as [number, number, number];

test("E2 an error shows in a red banner near the top, scrolled into view; a success in a green banner", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 500 });
  const file = { name: "E2E-TINY-MIB.mib", mimeType: "text/plain", buffer: Buffer.from(TINY_MIB) };
  await page.goto("/mibs");
  const row = page.locator("tbody tr", { hasText: "E2E-TINY-MIB" });
  const bring = async () => {
    await page.getByLabel("MIB files", { exact: true }).setInputFiles(file);
    await page.getByRole("dialog").getByRole("button", { name: "Import 1 MIB" }).click();
    // The dialog lists the file too, so a row alone does not say that the page has the MIB.
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(row.getByRole("button", { name: "Delete" })).toHaveCount(1);
  };
  await bring();
  // Someone else deletes it while this page is open.
  const stored = ((await api(page.request).get("/mibs")).body.items as { id: number; moduleName: string }[]).find((item) => item.moduleName === "E2E-TINY-MIB")!;
  expect((await api(page.request).del(`/mibs/${stored.id}`)).status).toBe(200);
  await expect(page.locator("main table").last().locator("tbody tr").first()).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(200);
  await row.getByRole("button", { name: "Delete" }).evaluate((button: HTMLElement) => button.click());
  const error = page.locator(".banner-error");
  await expect(error).toBeVisible();
  await expect(error).toHaveAttribute("role", "alert");
  await expect(error).toBeInViewport();
  const [r, g] = rgb(await error.evaluate((element) => getComputedStyle(element).backgroundColor));
  expect(r, "red banner").toBeGreaterThan(g);
  const firstCard = await page.locator("main .card").first().boundingBox();
  expect((await error.boundingBox())!.y, "the banner is above the page's cards").toBeLessThan(firstCard!.y);

  await bring();
  const ok = page.locator(".banner-ok");
  await expect(ok).toHaveText(/^Imported E2E-TINY-MIB/);
  await expect(ok).toHaveAttribute("role", "status");
  await expect(error).toHaveCount(0);
  const [r2, g2] = rgb(await ok.evaluate((element) => getComputedStyle(element).backgroundColor));
  expect(g2, "green banner").toBeGreaterThan(r2);
  const mib = ((await api(page.request).get("/mibs")).body.items as { id: number; moduleName: string }[]).find((item) => item.moduleName === "E2E-TINY-MIB")!;
  expect((await api(page.request).del(`/mibs/${mib.id}`)).status).toBe(200);
});

/** Hold requests that match for a second, and count them. */
async function slowAndCount(page: Page, method: string, path: RegExp): Promise<Request[]> {
  const seen: Request[] = [];
  await page.route(
    (url) => path.test(url.pathname),
    async (route) => {
      if (route.request().method() !== method) return route.continue();
      seen.push(route.request());
      await new Promise((done) => setTimeout(done, 1_000));
      await route.continue();
    },
  );
  return seen;
}

test("E3 a button that sends a request is disabled until it returns, so a double click does one thing", async ({ page }) => {
  const client = api(page.request);
  // A form submit button.
  const profile = await slowAndCount(page, "PUT", /^\/api\/profile$/);
  await page.goto("/profile");
  const save = page.getByRole("button", { name: "Save details" });
  await save.dblclick();
  await expect(save).toBeDisabled();
  await expect(page.locator(".banner-ok", { hasText: "Saved details." })).toBeVisible();
  await expect(save).toBeEnabled();
  expect(profile).toHaveLength(1);

  // A dialog's save button.
  const created = await slowAndCount(page, "POST", /^\/api\/credentials$/);
  await page.goto("/credentials");
  await addCredential(page, "Add SNMP v2c");
  const modal = page.locator(".modal");
  await modal.getByLabel("Name").fill("Double click");
  await modal.getByLabel("Community string").fill("placeholder-double");
  await modal.getByRole("button", { name: /^Save/ }).dblclick();
  await expect(modal).toHaveCount(0);
  await expect(page.locator(".banner-ok")).toHaveText("Saved Double click.");
  expect(created).toHaveLength(1);
  const mine = ((await client.get("/credentials")).body.items as { id: number; name: string }[]).filter((item) => item.name === "Double click");
  expect(mine).toHaveLength(1);

  // A button that asks first: a double click opens one question, whose
  // dialog the second click does not close, and one yes deletes once. Reload
  // first: clearing the banner above the table would move the rows under the
  // second click.
  const deleted = await slowAndCount(page, "DELETE", /^\/api\/credentials\/\d+$/);
  await page.reload();
  const remove = page.locator("tr", { hasText: "Double click" }).getByRole("button", { name: "Delete" });
  await remove.dblclick();
  const question = confirmDialog(page);
  await expect(question).toHaveCount(1);
  await expect(question.locator(".confirm-question")).toHaveText("Delete the credential Double click?");
  await question.getByRole("button", { name: "Delete" }).click();
  await expect(question).toHaveCount(0);
  await expect(page.locator(".banner-ok")).toHaveText("Deleted Double click.");
  expect(deleted).toHaveLength(1);

  // Scan now.
  const scans = await slowAndCount(page, "POST", /^\/api\/networks\/\d+\/scan$/);
  await page.goto("/networks");
  await page.locator("tr", { hasText: "HQ devices" }).getByRole("button", { name: "Scan now" }).dblclick();
  await page.waitForURL(/\/scans\/\d+$/);
  expect(scans).toHaveLength(1);
  await page.unrouteAll({ behavior: "wait" });
});

/** The checks for one dialog: focus in its first field, Tab kept inside, and three ways to close it. */
async function checkDialog(page: Page, open: () => Promise<void>, name: string) {
  const modal = page.locator(".modal");
  const inside = () => page.evaluate(() => !!document.activeElement?.closest(".modal"));
  await open();
  await expect(modal, name).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => ({ tag: document.activeElement?.tagName, head: !!document.activeElement?.closest(".modal-head") })), { message: `${name}: focus in the first field` })
    .toMatchObject({ tag: expect.stringMatching(/^(INPUT|SELECT|TEXTAREA)$/), head: false });
  for (let i = 0; i < 25; i += 1) {
    await page.keyboard.press("Tab");
    expect(await inside(), `${name}: Tab ${i + 1}`).toBe(true);
  }
  for (let i = 0; i < 5; i += 1) {
    await page.keyboard.press("Shift+Tab");
    expect(await inside(), `${name}: Shift+Tab ${i + 1}`).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(modal, `${name}: Escape`).toHaveCount(0);
  await open();
  await page.locator(".modal-backdrop").click({ position: { x: 5, y: 5 } });
  await expect(modal, `${name}: backdrop`).toHaveCount(0);
  await open();
  await modal.locator(".modal-head").getByRole("button", { name: "Close" }).click();
  await expect(modal, `${name}: ✕`).toHaveCount(0);
}

test("E4 every dialog focuses its first field, keeps Tab inside, and closes on Escape, the backdrop, or ✕", async ({ page }) => {
  const click = (path: string, button: string, row?: string) => async () => {
    if (new URL(page.url()).pathname !== path) await visit(page, path);
    if (path === "/credentials" && button.startsWith("Add ")) return addCredential(page, button);
    const scope = row ? page.locator("tbody tr", { hasText: row }) : page.locator("main");
    await scope.getByRole("button", { name: button, exact: true }).click();
  };
  await checkDialog(page, click("/networks", "Add network"), "Add network");
  await checkDialog(page, click("/networks", "Edit", "HQ devices"), "Edit network");
  await checkDialog(page, click("/credentials", "Add SNMP v2c"), "Add SNMP v2c");
  await checkDialog(page, click("/credentials", "Add SNMP v3"), "Add SNMP v3");
  await checkDialog(page, click("/credentials", "Add SSH"), "Add SSH");
  await checkDialog(page, click("/credentials", "Test", "Lab v2c"), "Test credential");
  await checkDialog(page, click("/users", "Add user"), "Add user");
  await checkDialog(page, click("/tokens", "Create token"), "Create API token");
  await checkDialog(page, click("/settings", "Add NerdGram"), "Add NerdGram");
  await checkDialog(page, click("/settings", "Add webhook"), "Add webhook");
  await checkDialog(page, click(`/devices/${deviceId}`, "Edit role & site"), "Edit device");
});

test("E5 every destructive action asks first in NerdPoll's own dialog, says Delete, and answering no deletes nothing", async ({ page }) => {
  const client = api(page.request);
  // Something to delete on each page that has deletes.
  const mib = await client.post("/mibs", { fileName: "E2E-TINY-MIB.mib", source: TINY_MIB });
  expect(mib.status).toBe(201);
  if (!((await client.get("/nerdgram")).body.items as unknown[]).length) {
    expect((await client.post("/nerdgram", { name: "Spare NerdGram", baseUrl: "http://127.0.0.1:9", allowHttp: true, token: "placeholder-spare-token" })).status).toBe(201);
  }
  const deletes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "DELETE" || request.url().endsWith("/mibs/delete")) deletes.push(new URL(request.url()).pathname);
  });
  const destructive = /delete|remove|erase|destroy|drop/i;
  // Each page answers no a different way; the watch fixture fails the row if
  // the browser's own confirm ever opens.
  const ways = ["Cancel", "Escape", "✕"] as const;
  const paths = ["/networks", "/credentials", "/mibs", "/settings", "/users", "/tokens", `/devices/${deviceId}`];
  for (const [index, path] of paths.entries()) {
    const way = ways[index % ways.length]!;
    await visit(page, path);
    await expect(page.locator("main h1")).toBeVisible();
    await page.waitForLoadState("networkidle");
    const labels = (await page.locator("main").getByRole("button").allInnerTexts()).map((text) => text.trim()).filter((text) => destructive.test(text));
    expect(labels.length, `${path} has a Delete button`).toBeGreaterThan(0);
    expect(new Set(labels), `${path} destructive buttons`).toEqual(new Set(["Delete"]));
    const before = await page.locator("main tbody tr").count();
    await page.locator("main").getByRole("button", { name: "Delete" }).first().click();

    // The question: titled Delete, worded "Delete …", red Delete beside Cancel, focus on Cancel.
    const dialog = confirmDialog(page);
    await expect(dialog, `${path} asks first`).toBeVisible();
    await expect(dialog.locator("h2")).toHaveText("Delete");
    await expect(dialog.locator(".confirm-question"), path).toHaveText(/^Delete /);
    await expect(dialog).toHaveAttribute("aria-modal", "true");
    const buttons = dialog.locator(".form-actions .btn");
    await expect(buttons).toHaveText(["Cancel", "Delete"]);
    await expect(buttons.last()).toHaveClass(/btn-danger/);
    await expect(buttons.first(), `${path}: focus on Cancel`).toBeFocused();
    for (let i = 0; i < 4; i += 1) {
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => !!document.activeElement?.closest("[role=alertdialog]")), `${path}: Tab ${i + 1}`).toBe(true);
    }
    // A click outside does not answer it.
    await page.locator(".modal-backdrop").click({ position: { x: 5, y: 5 } });
    await expect(dialog, `${path}: backdrop`).toBeVisible();

    if (way === "Cancel") await buttons.first().click();
    else if (way === "Escape") await page.keyboard.press("Escape");
    else await dialog.locator(".modal-head").getByRole("button", { name: "Close" }).click();
    await expect(dialog, `${path}: ${way}`).toHaveCount(0);
    await page.waitForTimeout(300);
    expect(await page.locator("main tbody tr").count(), `${path} rows`).toBe(before);
    await expect(page.locator(".banner-ok")).toHaveCount(0);
  }
  expect(deletes, "no DELETE was sent").toEqual([]);
  expect((await client.del(`/mibs/${mib.body.mib.id}`)).status).toBe(200);
});

/** Open every page and wait for its requests; return the API paths it called. */
async function sweep(page: Page, list: string[]): Promise<Set<string>> {
  const called = new Set<string>();
  const onRequest = (request: Request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/api/")) called.add(`${request.method()} ${url.pathname.replace(/\/\d+(?=\/|$)/g, "/:id")}`);
  };
  page.on("request", onRequest);
  for (const path of list) {
    await page.goto(path);
    await expect(page.locator("main h1"), path).toBeVisible();
    await page.waitForLoadState("networkidle");
  }
  page.off("request", onRequest);
  return called;
}

test("E6 no page logs a script error, as an administrator or as a viewer", { tag: "@quick" }, async ({ page, browser }) => {
  // The watched fixture fails this test on any script error or unexpected console message.
  await sweep(page, pages());
  const viewer = await signedIn(browser, "vera");
  await sweep(viewer.page, pages());
  expect(viewer.watched.problems).toEqual([]);
  await viewer.context.close();
});

test("E7 every API call the web app makes is to a route the server has", async ({ page }) => {
  // The watched fixture fails the test on any "No such API route." answer.
  const called = await sweep(page, pages());
  expect(called.size, [...called].join("\n")).toBeGreaterThanOrEqual(12);
  const client: Api = api(page.request);
  expect((await client.get("/no-such-route")).body.error, "the server's answer for an unknown route").toBe("No such API route.");
});

/** What breaks a page's shared look: read in the browser, so a failure names every case at once. */
async function lookProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const problems: string[] = [];
    const main = document.querySelector("main");
    if (!main) return ["no main"];
    const say = (element: Element) => (element.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 60);
    // Every relative time is a <time class="when"> with its exact time, on one line.
    const relative = /^(?:(?:synced|next|Updated) )?(?:just now|in a moment|(?:in )?\d+ (?:min|h|days?)(?: ago)?)$/;
    for (const element of main.querySelectorAll("td, dd, strong, span, div, a")) {
      const own = [...element.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent ?? "").join("").trim();
      if (own && relative.test(own) && !element.closest("time.when")) problems.push(`relative time without <When>: "${own}"`);
    }
    for (const time of main.querySelectorAll("time.when")) {
      if (!time.getAttribute("title")) problems.push(`no exact time on hover: "${say(time)}"`);
      const tops = new Set([...time.getClientRects()].map((rect) => Math.round(rect.top)));
      if (tops.size !== 1) problems.push(`time on more than one line: "${say(time)}"`);
    }
    // An exact time in a table, like the audit log's, stays on one line too.
    for (const cell of main.querySelectorAll("td")) {
      if (!/^\d{1,2}\/\d{1,2}\/\d{4}, \d{1,2}:\d{2}/.test(say(cell))) continue;
      const range = document.createRange();
      range.selectNodeContents(cell);
      const tops = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)));
      if (tops.size > 1) problems.push(`time on more than one line: "${say(cell)}"`);
    }
    // No table is wider than its card, and no row action is cut off.
    for (const wrap of main.querySelectorAll(".table-wrap")) {
      if (wrap.scrollWidth > wrap.clientWidth + 1) problems.push(`table wider than its card (${wrap.scrollWidth} > ${wrap.clientWidth}): ${say(wrap.querySelector("thead") ?? wrap)}`);
    }
    // A list's search box and filters sit inside its card, above the table, never in the page heading.
    for (const control of main.querySelectorAll(".page-head input:not([type=file]), .page-head select, .page-head .segmented")) {
      problems.push(`filter in the page heading: ${control.getAttribute("aria-label") ?? say(control)}`);
    }
    // A card's link in its heading is a small button, like the dashboard's.
    for (const link of main.querySelectorAll(".card-head > a:not(.btn)")) problems.push(`plain link in a card heading: "${say(link)}"`);
    // A page's buttons and a card's action end at the right edge of the heading's row.
    for (const head of main.querySelectorAll(".page-head, .card-head")) {
      const last = head.lastElementChild;
      if (!last || last === head.firstElementChild) continue;
      const gap = head.getBoundingClientRect().right - last.getBoundingClientRect().right;
      if (Math.abs(gap) > 1) problems.push(`"${say(last)}" ends ${Math.round(gap)} px short of the right of "${say(head.firstElementChild ?? head)}"`);
    }
    return problems;
  });
}

test("E8 the same thing looks the same on every page: times, tables, filters, heading buttons, and dialog buttons", async ({ page }) => {
  const problems: string[] = [];
  for (const path of [...pages(), "/cbom?tab=policies", "/cbom?tab=plan", `/cbom?tab=history&networkId=${networkId}`, "/cbom?tab=imported"]) {
    await visit(page, path);
    await expect(page.locator("main h1"), path).toBeVisible();
    await page.waitForLoadState("networkidle");
    await expect(page.locator("main .empty", { hasText: /^Loading/ }), path).toHaveCount(0);
    problems.push(...(await lookProblems(page)).map((problem) => `${path}: ${problem}`));
  }
  // The device's Polling card shows each moment the same way: exact, then how long ago.
  await page.goto(`/devices/${deviceId}`);
  const polling = page.locator("section", { has: page.locator("h2", { hasText: "Polling" }) });
  for (const label of ["First seen", "Last answered", "Last polled"]) {
    await expect(polling.locator("dt", { hasText: label }).locator("+ dd time.when"), label).toHaveText(/^\S.* \((just now|\d+ (min|h|days?) ago)\)$/);
  }
  // Each dialog's submit button names what it saves.
  const dialogs: [string, string, string?][] = [
    ["/networks", "Add network"],
    ["/networks", "Edit", "HQ devices"],
    ["/credentials", "Add SNMP v2c"],
    ["/credentials", "Edit", "Lab v2c"],
    ["/users", "Add user"],
    ["/users", "Edit", "vera"],
    ["/tokens", "Create token"],
    ["/settings", "Add NerdGram"],
    ["/settings", "Add webhook"],
    [`/devices/${deviceId}`, "Edit role & site"],
    ["/cbom?tab=policies", "Set rules"],
    ["/cbom?tab=plan", "Priorities and secrecy"],
    [`/cbom?tab=history&networkId=${networkId}`, "Take a snapshot"],
    ["/cbom?tab=imported", "Import a CBOM"],
  ];
  for (const [path, button, row] of dialogs) {
    await visit(page, path);
    const scope = row ? page.locator("tbody tr", { hasText: row }) : page.locator("main");
    if (path === "/credentials" && !row) await addCredential(page, button);
    else await scope.getByRole("button", { name: button, exact: true }).click();
    const submit = page.locator(".modal button[type=submit]");
    await expect(submit, `${path} ${button}`).toHaveCount(1);
    const words = (await submit.innerText()).trim();
    if (!/^(Save|Create) \S/.test(words)) problems.push(`${path} ${button}: the submit button says "${words}"`);
    await page.keyboard.press("Escape");
    await expect(page.locator(".modal")).toHaveCount(0);
  }
  // Credentials has one menu with a form for each kind. Beside it, its export.
  await page.goto("/credentials");
  await expect(page.locator(".page-head button.btn")).toHaveText(["Add credential"]);
  await expect(page.locator(".page-head a.btn")).toHaveText(["Export CSV"]);
  expect(problems).toEqual([]);
});

test("E9 at phone width no page scrolls sideways: a wide table scrolls inside its own box", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const tabs = ["findings", "endpoints", "ssh", "ike", "certificates", "known", "scans"].map((tab) => `/crypto?tab=${tab}`);
  tabs.push("/cbom?tab=policies", "/cbom?tab=plan", `/cbom?tab=history&networkId=${networkId}`, "/cbom?tab=imported");
  const problems: string[] = [];
  for (const path of [...pages(), ...tabs]) {
    await page.goto(path);
    await expect(page.locator("main h1"), path).toBeVisible();
    await page.waitForLoadState("networkidle");
    await expect(page.locator("main .empty", { hasText: /^Loading/ }), path).toHaveCount(0);
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    if (width > 391) problems.push(`${path}: the page is ${width} px wide at 390 px`);
  }
  expect(problems).toEqual([]);
});

/**
 * Answer `path` with `total` copies of the first item the server really has, as a long list. A list the server pages
 * gets the page it asks for; a whole list gets every copy. Copies take new ids so each is a row of its own.
 */
async function longList(page: Page, path: string, total: number, { paged }: { paged: boolean }): Promise<Request[]> {
  const asked: Request[] = [];
  const real = (await api(page.request).get(path.replace(/^\/api/, ""))).body as Record<string, unknown> & { items: Record<string, unknown>[] };
  expect(real.items.length, `${path} has an item to copy`).toBeGreaterThan(0);
  const copy = (index: number) => {
    const item = structuredClone(real.items[0]!);
    for (const key of ["id", "enterprise"]) if (typeof item[key] === "number") item[key] = 900_000 + index;
    if (typeof item.endpointId === "number") item.endpointId = 900_000 + index;
    for (const key of ["name", "username", "vendor", "ref", "location"]) if (typeof item[key] === "string") item[key] = `${item[key] as string} ${index + 1}`;
    return item;
  };
  await page.route(
    (url) => url.pathname === path.split("?")[0],
    (route) => {
      asked.push(route.request());
      if (!paged) return route.fulfill({ json: { ...real, items: Array.from({ length: total }, (_, index) => copy(index)), total } });
      const url = new URL(route.request().url());
      const pageSize = Number(url.searchParams.get("pageSize"));
      const number = Number(url.searchParams.get("page") ?? 1);
      const from = (number - 1) * pageSize;
      const items = Array.from({ length: Math.max(0, Math.min(pageSize, total - from)) }, (_, index) => copy(from + index));
      return route.fulfill({ json: { ...real, items, total, page: number, pageSize, pages: Math.ceil(total / pageSize) } });
    },
  );
  return asked;
}

/** The rows of the table a pager pages: the last table before it. */
const pagedRows = (pager: ReturnType<Page["getByRole"]>) => pager.locator("xpath=preceding::table[1]").locator(":scope > tbody > tr");

test("E10 every long list pages with the same control, 10 a page to start, with 10 to 100 a page to choose", async ({ page }) => {
  const sizes = ["10", "20", "30", "40", "50", "60", "70", "80", "90", "100"];
  // [address, API path, whether the server pages it, the pager's name]
  const lists: [string, string, boolean, string][] = [
    ["/devices", "/api/devices", true, "Device pages"],
    ["/scans", "/api/scans", true, "Scan pages"],
    ["/changes?range=all", "/api/changes", true, "Change pages"],
    ["/subnets", "/api/subnets", true, "Subnet pages"],
    ["/configurations?tab=rules", "/api/configs/rules/results?status=unchecked", true, "Pages of devices by rule"],
    ["/audit", "/api/audit", true, "Audit log pages"],
    ["/crypto?tab=findings", "/api/crypto/findings", true, "Finding pages"],
    ["/crypto?tab=endpoints", "/api/crypto/endpoints", true, "Endpoint pages"],
    ["/crypto?tab=ssh", "/api/crypto/ssh", true, "SSH server pages"],
    ["/crypto?tab=certificates", "/api/crypto/certificates", true, "Certificate pages"],
    ["/crypto?tab=scans", "/api/crypto/scans", true, "Crypto scan pages"],
    ["/crypto?tab=known", "/api/crypto/known", true, "Pages of what discovery knows"],
    ["/cbom", "/api/crypto/cbom/assets", true, "Asset pages"],
    ["/cbom?tab=policies", "/api/crypto/cbom/policies/nist", true, "Endpoint pages"],
    ["/cbom?tab=plan", "/api/crypto/plan", true, "Plan pages"],
    ["/cbom?tab=history", "/api/crypto/cbom/snapshots", false, "Network pages"],
    [`/cbom?tab=history&networkId=${networkId}`, `/api/crypto/cbom/snapshots?networkId=${networkId}`, false, "Snapshot pages"],
    ["/cbom?tab=imported", "/api/crypto/cbom/imports", false, "Import pages"],
    ["/networks", "/api/networks", false, "Network pages"],
    ["/credentials", "/api/credentials", false, "Credential pages"],
    ["/users", "/api/users", false, "User pages"],
    ["/tokens", "/api/tokens", false, "API token pages"],
    ["/mibs", "/api/mibs/vendors", false, "Vendor pages"],
  ];
  const client = api(page.request);
  const scanned = { bomFormat: "CycloneDX", specVersion: "1.6", components: [{ type: "cryptographic-asset", name: "MD5", cryptoProperties: { assetType: "algorithm" } }] };
  const imported = await client.post("/crypto/cbom/imports?name=Paged", scanned);
  expect(imported.status, JSON.stringify(imported.body)).toBe(201);
  // With a rule, the devices by rule have a row for each device, also for one with no backup yet.
  const rule = await client.post("/configs/rules", { name: "Paged", must: ["hostname *"] });
  expect(rule.status, JSON.stringify(rule.body)).toBe(201);
  for (const [address, path, paged, name] of lists) {
    const asked = await longList(page, path, 37, { paged });
    await page.goto(address);
    const pager = page.getByRole("navigation", { name });
    await expect(pager, address).toBeVisible();
    await expect(pager.locator(".pager-count"), address).toHaveText("1–10 of 37");
    await expect(pager.getByRole("button", { name: "Previous" }), address).toBeDisabled();
    await expect(pager.getByRole("button", { name: "Next" }), address).toBeEnabled();
    await expect(pager.locator(".pager-number"), address).toHaveText(["1", "2", "3", "4"]);
    await expect(pager.getByRole("button", { name: "Page 1", exact: true }), address).toHaveAttribute("aria-current", "page");
    await expect(pager.getByLabel("Per page"), address).toHaveValue("10");
    expect(await pager.getByLabel("Per page").locator("option").allInnerTexts(), address).toEqual(sizes);
    await expect(pagedRows(pager), address).toHaveCount(10);
    if (paged) expect(new URL(asked.at(-1)!.url()).searchParams.get("pageSize"), address).toBe("10");
    await page.unrouteAll({ behavior: "wait" });
  }
  await client.del(`/crypto/cbom/imports/${imported.body.import.id}`);
  await client.del(`/configs/rules/${rule.body.rule.id}`);
  // A list that fits on one page has no control.
  await page.route(
    (url) => url.pathname === "/api/tokens",
    async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { items: unknown[] };
      await route.fulfill({ json: { ...body, items: body.items.slice(0, 1) } });
    },
  );
  await page.goto("/tokens");
  await expect(page.locator("main tbody tr")).toHaveCount(1);
  await expect(page.locator(".pager")).toHaveCount(0);
  await page.unrouteAll({ behavior: "wait" });
});

test("E11 paging: numbers and Next, page size, the address, a filter or a short list going back to a page that exists, and a phone", async ({ page }) => {
  const asked = await longList(page, "/api/scans", 87, { paged: true });
  await page.goto("/scans");
  const pager = page.getByRole("navigation", { name: "Scan pages" });
  const rows = pagedRows(pager);
  const last = () => new URL(asked.at(-1)!.url()).searchParams;
  // Nine pages: the first six, a gap for 7 and 8, and the last.
  await expect(pager.locator(".pager-numbers > li")).toHaveText(["1", "2", "3", "4", "5", "6", "…", "9"]);
  // The last page by its number: the rest of the rows, and Next is off.
  await pager.getByRole("button", { name: "Page 9", exact: true }).click();
  await expect(pager.locator(".pager-count")).toHaveText("81–87 of 87");
  await expect(rows).toHaveCount(7);
  await expect(pager.getByRole("button", { name: "Next" })).toBeDisabled();
  await expect(page).toHaveURL(/[?&]page=9(&|$)/);
  expect(last().get("page")).toBe("9");
  // Previous; in the middle a gap would hide one page alone, so every number shows.
  for (let step = 0; step < 4; step++) await pager.getByRole("button", { name: "Previous" }).click();
  await expect(pager.locator(".pager-count")).toHaveText("41–50 of 87");
  await expect(pager.locator(".pager-numbers > li")).toHaveText(["1", "2", "3", "4", "5", "6", "7", "8", "9"]);
  await expect(pager.getByRole("button", { name: "Page 5", exact: true })).toHaveAttribute("aria-current", "page");
  // A new page size starts again at page 1, and the address keeps it through a reload.
  await pager.getByLabel("Per page").selectOption("30");
  await expect(pager.locator(".pager-count")).toHaveText("1–30 of 87");
  await expect(rows).toHaveCount(30);
  await expect(page).toHaveURL(/[?&]size=30(&|$)/);
  await expect(page).not.toHaveURL(/[?&]page=/);
  expect(last().get("pageSize")).toBe("30");
  await pager.getByRole("button", { name: "Next" }).click();
  await expect(pager.locator(".pager-count")).toHaveText("31–60 of 87");
  await page.reload();
  await expect(pager.locator(".pager-count")).toHaveText("31–60 of 87");
  await expect(pager.getByLabel("Per page")).toHaveValue("30");
  // A filter starts again at page 1.
  await page.getByLabel("Network").selectOption({ index: 1 });
  await expect(pager.locator(".pager-count")).toHaveText("1–30 of 87");
  await expect(page).not.toHaveURL(/[?&]page=/);
  // An address past the end shows the last page.
  await page.goto("/scans?page=40");
  await expect(pager.locator(".pager-count")).toHaveText("81–87 of 87");
  await expect(page).toHaveURL(/[?&]page=9(&|$)/);
  // A size that is not offered falls back to 10.
  await page.goto("/scans?size=7");
  await expect(pager.getByLabel("Per page")).toHaveValue("10");
  await expect(rows).toHaveCount(10);
  await page.unrouteAll({ behavior: "wait" });

  // A list paged in the browser: the MIB vendors, with a filter.
  await longList(page, "/api/mibs/vendors", 23, { paged: false });
  await page.goto("/mibs");
  const vendors = page.getByRole("navigation", { name: "Vendor pages" });
  await vendors.getByRole("button", { name: "Page 3", exact: true }).click();
  await expect(pagedRows(vendors)).toHaveCount(3);
  await expect(page).toHaveURL(/[?&]vendorsPage=3(&|$)/);
  await page.getByLabel("Filter vendors").fill(" 1");
  await expect(vendors.locator(".pager-count")).toHaveText(/^1–10 of \d+$/);
  await expect(page).not.toHaveURL(/vendorsPage=/);
  await page.unrouteAll({ behavior: "wait" });

  // On a phone the numbers give way to "Page 2 of 9", and the control fits the screen.
  await longList(page, "/api/scans", 87, { paged: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/scans?page=2");
  await expect(pager.locator(".pager-numbers")).toBeHidden();
  await expect(pager.locator(".pager-where")).toBeVisible();
  await expect(pager.locator(".pager-where")).toHaveText("Page 2 of 9");
  for (const name of ["Previous", "Next"]) await expect(pager.getByRole("button", { name })).toBeVisible();
  const box = (await pager.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
  await page.unrouteAll({ behavior: "wait" });
});
