// Rules that hold on every page: loading and empty states, banners, busy
// buttons, dialogs, destructive actions, and a clean console.
import type { Page, Request } from "@playwright/test";
import { api, confirmDialog, ensureHqDevices, ensureUser, expect, signedIn, test, tokenAdmin, type Api } from "./lab.js";

test.describe.configure({ mode: "serial" });

const JUNK_MIB = { name: "junk.txt", mimeType: "text/plain", buffer: Buffer.from("hello world") };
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
let scanId = 0;

/** Every page of the app, with the ids of a device and a scan that exist. */
const pages = () => ["/dashboard", "/devices", `/devices/${deviceId}`, "/map", "/crypto", "/networks", "/scans", `/scans/${scanId}`, "/changes", "/credentials", "/mibs", "/settings", "/users", "/tokens", "/audit", "/profile"];

test.beforeAll(async ({ browser }) => {
  const admin = await browser.newContext({ storageState: ".auth/admin.json" });
  const client = api(admin.request);
  await ensureHqDevices(client);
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
    await page.goto(path);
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
    "/api/changes": { items: [], total: 0, page: 1, pageSize: 25, counts: {}, summary: "" },
    "/api/crypto/endpoints": { items: [], total: 0, page: 1, pageSize: 25 },
    "/api/crypto/findings": { items: [], total: 0, page: 1, pageSize: 50, counts: { critical: 0, high: 0, medium: 0, low: 0 }, byRule: {}, rules: [] },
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
    ["/changes", "No changes since the last scan."],
    ["/map", "No networks yet. Add one and run a scan to see it here."],
    ["/crypto", "No findings. Run a crypto scan on Networks to read TLS and SSH; SNMP findings come from discovery, and a network without them has none to show."],
    ["/crypto?tab=endpoints", "No endpoints yet. Run a crypto scan from Networks."],
  ] as const) {
    await page.goto(path);
    await expect(page.locator("main .empty", { hasText: text }), path).toBeVisible();
  }
  await page.unrouteAll({ behavior: "wait" });
});

const rgb = (color: string) => (color.match(/\d+/g) ?? []).slice(0, 3).map(Number) as [number, number, number];

test("E2 an error shows in a red banner near the top, scrolled into view; a success in a green banner", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 500 });
  await page.goto("/mibs");
  await expect(page.locator("main table").last().locator("tbody tr").first()).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(200);
  await page.locator("input[type=file]").setInputFiles(JUNK_MIB);
  const error = page.locator(".banner-error");
  await expect(error).toBeVisible();
  await expect(error).toHaveAttribute("role", "alert");
  await expect(error).toBeInViewport();
  const [r, g] = rgb(await error.evaluate((element) => getComputedStyle(element).backgroundColor));
  expect(r, "red banner").toBeGreaterThan(g);
  const firstCard = await page.locator("main .card").first().boundingBox();
  expect((await error.boundingBox())!.y, "the banner is above the page's cards").toBeLessThan(firstCard!.y);

  await page.locator("input[type=file]").setInputFiles({ name: "E2E-TINY-MIB.mib", mimeType: "text/plain", buffer: Buffer.from(TINY_MIB) });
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
  await page.getByRole("button", { name: "Add SNMP v2c" }).click();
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
    if (new URL(page.url()).pathname !== path) await page.goto(path);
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
    expect((await client.post("/nerdgram", { name: "Spare NerdGram", baseUrl: "http://127.0.0.1:9", token: "placeholder-spare-token" })).status).toBe(201);
  }
  const deletes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "DELETE") deletes.push(new URL(request.url()).pathname);
  });
  const destructive = /delete|remove|erase|destroy|drop/i;
  // Each page answers no a different way; the watch fixture fails the row if
  // the browser's own confirm ever opens.
  const ways = ["Cancel", "Escape", "✕"] as const;
  const paths = ["/networks", "/credentials", "/mibs", "/settings", "/users", "/tokens", `/devices/${deviceId}`];
  for (const [index, path] of paths.entries()) {
    const way = ways[index % ways.length]!;
    await page.goto(path);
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

test("E6 no page logs a script error, as an administrator or as a viewer", async ({ page, browser }) => {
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
  for (const path of pages()) {
    await page.goto(path);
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
  ];
  for (const [path, button, row] of dialogs) {
    await page.goto(path);
    const scope = row ? page.locator("tbody tr", { hasText: row }) : page.locator("main");
    await scope.getByRole("button", { name: button, exact: true }).click();
    const submit = page.locator(".modal button[type=submit]");
    await expect(submit, `${path} ${button}`).toHaveCount(1);
    const words = (await submit.innerText()).trim();
    if (!/^(Save|Create) \S/.test(words)) problems.push(`${path} ${button}: the submit button says "${words}"`);
    await page.keyboard.press("Escape");
    await expect(page.locator(".modal")).toHaveCount(0);
  }
  // Credentials offers six equal choices: none is singled out as the main one.
  await page.goto("/credentials");
  await expect(page.locator(".page-head .btn")).toHaveCount(6);
  await expect(page.locator(".page-head .btn-primary")).toHaveCount(0);
  expect(problems).toEqual([]);
});

test("E9 at phone width no page scrolls sideways: a wide table scrolls inside its own box", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const tabs = ["findings", "endpoints", "ssh", "ike", "certificates", "known", "scans"].map((tab) => `/crypto?tab=${tab}`);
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
