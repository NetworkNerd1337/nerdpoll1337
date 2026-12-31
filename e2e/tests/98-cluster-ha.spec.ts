// The HA master (#165). These rows run NerdPolls of their own (ownServer.ts),
// each a real process with its own data folder: a master, the HA master, and a
// slave. The takeover waits its real 30 seconds.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Page } from "@playwright/test";
import { answerYes, COMMUNITY, confirmDialog, expect, NERDGRAM_URL, test, openSettings } from "./lab.js";
import type { Watch } from "./lab.js";
import { OwnServer, ownApi } from "./ownServer.js";
import { AGENT_PORT, CLUSTER_PORT, HA_CLUSTER_PORT, HA_PORT, NODE_PORT } from "./ports.js";

test.describe.configure({ mode: "serial" });
test.setTimeout(150_000);

type Window = { context: BrowserContext; page: Page; watched: Watch };

const clusterEnv = (name: string, port: number) => ({ NERDPOLL_CLUSTER_PORT: String(port), NERDPOLL_CLUSTER_HOST: "127.0.0.1", NERDPOLL_NODE_NAME: name });
const first = new OwnServer(undefined, { env: clusterEnv("poller1", CLUSTER_PORT) });
const second = new OwnServer(undefined, { port: HA_PORT, env: clusterEnv("poller2", HA_CLUSTER_PORT) });
let slave: OwnServer | undefined;
let one: Window;
let two: Window;

const tile = (page: Page, name: string) => page.locator(".cluster-node", { has: page.locator("strong", { hasText: new RegExp(`^${name}$`) }) });
const ha = (page: Page) => page.locator("section", { has: page.locator("h2", { hasText: "High availability" }) });

const HOOK_PATH = "/hook/ok/cluster-alerts";
type Told = { event: string; text: string; subject?: string; before?: string; after?: string };
/** What the lab's webhook endpoint was told, in order. */
async function told(page: Page): Promise<Told[]> {
  const items = (await (await page.request.get(`${NERDGRAM_URL}/hook/received`)).json()).items as { path: string; body: { events: Told[] } }[];
  return items.filter((item) => item.path === HOOK_PATH).flatMap((item) => item.body.events);
}

test.beforeAll(async ({ playwright, browser }) => {
  await Promise.all([first.start(), second.start()]);
  await Promise.all([first.firstRun(playwright), second.firstRun(playwright)]);
  one = await first.signIn(browser, await first.nextCode());
  two = await second.signIn(browser, await second.nextCode());
  const call = ownApi(one.page.request, first.base);
  expect((await call("POST", "/cluster/master", { clusterName: "Example cluster", nodeName: "poller1", address: `127.0.0.1:${CLUSTER_PORT}` })).status).toBe(201);
  const credential = await call("POST", "/credentials", { kind: "snmp_v2c", name: "Loopback", secrets: { secret: COMMUNITY } });
  expect((await call("POST", "/networks", { name: "Branch", targets: "127.0.0.1", snmpPort: AGENT_PORT, snmpCredentialIds: [credential.body.credential.id] })).status).toBe(201);
  const token = await call("POST", "/cluster/tokens", { code: await first.nextCode() });
  expect(token.status, JSON.stringify(token.body)).toBe(201);
  slave = new OwnServer(undefined, { port: NODE_PORT, env: { NERDPOLL_NODE_NAME: "branch-poller", NERDPOLL_JOIN: token.body.token } });
  await slave.start();
});

test.afterAll(async () => {
  await one?.context.close();
  await two?.context.close();
  await Promise.all([first.remove(), second.remove(), slave?.remove()]);
});

test("L13 Add an HA master makes a token of its own; the node that joins with it says what is replaced, and copies the master", async ({ browser }) => {
  const { page } = one;
  await page.goto("/cluster");
  await expect(ha(page)).toContainText("This cluster has one master");
  await ha(page).getByRole("button", { name: "Add an HA master" }).click();
  await expect(page.getByLabel(/^The HA master/)).toBeChecked();
  await expect(page.locator(".modal")).toContainText("The HA master is given the whole database");
  await page.getByLabel("Code from your authenticator app").fill(await first.nextCode());
  await page.getByRole("button", { name: "Make a join token" }).click();
  const token = (await page.getByLabel("The new join token").innerText()).trim();
  await page.getByLabel("Address of that machine").fill("poller2.example.com");
  await expect(page.getByLabel("Docker command for the HA master")).toContainText("-e NERDPOLL_CLUSTER_ADDRESS=poller2.example.com \\");
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.locator(".cluster-tokens")).toContainText("For the HA master, made by admin");

  await two.page.goto("/cluster");
  await two.page.getByLabel("Join token").fill(token);
  await expect(two.page.locator(".banner-warn")).toContainText("The master's database replaces this node's, users included.");
  await two.page.getByLabel("Address for the other nodes").last().fill(`127.0.0.1:${HA_CLUSTER_PORT}`);
  await two.page.getByRole("button", { name: "Join as the HA master" }).click();
  // Its own users are gone, so it asks to sign in: with the master's account, password, and authenticator.
  await expect(two.page.getByLabel("Username")).toBeVisible({ timeout: 30_000 });
  await two.context.close();
  second.inherit(first);
  two = await second.signIn(browser, await second.nextCode());
  first.inherit(second);

  await expect(tile(page, "poller2")).toContainText("HA master");
  await expect(tile(page, "poller2")).toContainText("Online");
  await expect(ha(page)).toContainText("In step");
  await expect(ha(page)).toContainText("poller2 takes over when poller1 is gone.");
  await expect(ha(page)).toContainText("After a takeover, poller2 polls Branch.");
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 1280, height: 800 });
  expect(one.watched.problems).toEqual([]);
});

test("L14 the HA master shows the master's inventory and changes nothing", async () => {
  const { page } = two;
  await page.goto("/networks");
  await expect(page.locator(".standby-note")).toContainText("This is a copy of poller1, to look at.");
  const row = page.locator("tbody tr", { hasText: "Branch" });
  await expect(row).toBeVisible();
  await expect(row.getByRole("button")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Add network" })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Settings & outputs" })).toHaveCount(0);
  const refused = await ownApi(page.request, second.base)("DELETE", "/networks/1");
  expect(refused).toMatchObject({ status: 409, body: { code: "not_master" } });
  // A change on the master is here in about a second.
  expect((await ownApi(one.page.request, first.base)("POST", "/users", { username: "viewer1", firstName: "Viewer", email: "viewer1@example.com", role: "user", password: "Placeholder-Viewer-1", mustChangePassword: false })).status).toBe(201);
  await expect.poll(async () => (await ownApi(page.request, second.base)("GET", "/users")).body.items?.length, { timeout: 10_000 }).toBe(2);
  await page.goto("/cluster");
  await expect(page.getByRole("heading", { name: "poller2 is the HA master, behind poller1" })).toBeVisible();
  await expect(page.locator(".cluster-facts")).toContainText("In step");
  await expect(page.getByRole("button", { name: "Take over" })).toBeDisabled();
  await expect(tile(page, "branch-poller")).toContainText("Online", { timeout: 20_000 });
});

test("L22 the sign-in page says whose accounts a slave and an HA master take", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(slave!.base);
  await expect(page.locator(".login-card .banner-info")).toHaveText("This is a slave of a cluster. It has accounts of its own: the master's do not work here.");
  await page.goto(second.base);
  await expect(page.locator(".login-card .banner-info")).toHaveText("This is the HA master of a cluster. Sign in with your account on the master to look; changes are made there.");
  await page.goto(first.base);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(page.locator(".login-card .banner-info")).toHaveCount(0);
  await context.close();
});

/** Name cards that cover each other, or reach out of the picture. */
const crowded = (page: Page) =>
  page.locator(".fabric-stage").evaluate((stage) => {
    const edge = stage.getBoundingClientRect();
    const cards = [...stage.querySelectorAll(".fabric-card:not(.fabric-dot)")].map((card) => ({ name: card.textContent, box: card.getBoundingClientRect() }));
    const out = cards.filter(({ box }) => box.left < edge.left || box.right > edge.right || box.top < edge.top || box.bottom > edge.bottom).map(({ name }) => `${name} is cut off`);
    const over = cards.flatMap((a, at) => cards.slice(at + 1).filter((b) => a.box.left < b.box.right && b.box.left < a.box.right && a.box.top < b.box.bottom && b.box.top < a.box.bottom).map((b) => `${a.name} covers ${b.name}`));
    return [...out, ...over];
  });

test("L28 the picture of the cluster shows each node and connection, turns and zooms, and keeps its name cards apart", async () => {
  const { page } = one;
  await page.goto("/cluster");
  const picture = page.locator(".fabric");
  const panel = page.getByLabel("About the picture");
  const card = (name: string) => picture.getByRole("button", { name: new RegExp(`^${name}, `) });
  await expect(card("poller1")).toHaveAccessibleName("poller1, Master, Online");
  await expect(card("poller2")).toHaveAccessibleName("poller2, HA master, Online");
  await expect(card("branch-poller")).toHaveAccessibleName("branch-poller, Slave, Online");
  await expect(panel).toContainText("3 of 3 online");
  await expect(panel).toContainText("3 of 3 working", { timeout: 20_000 });

  await card("branch-poller").click();
  await expect(panel.getByRole("button", { name: "poller1 Connected" })).toBeVisible();
  await panel.getByRole("button", { name: "poller2 Ready" }).click();
  await expect(panel).toContainText("branch-poller reaches poller2, and works for it after a takeover.");
  await panel.getByRole("button", { name: "Back to the overview" }).click();

  await expect(page.locator(".fabric-canvas-ready")).toBeVisible();
  // The name cards go with the devices. The view glides, so wait until it rests.
  const places = () => page.locator(".fabric-cards li").evaluateAll((items) => items.map((item) => item.getAttribute("style")).join());
  const rested = async () => {
    let last = "";
    await expect.poll(async () => {
      const [before, now] = [last, await places()];
      last = now;
      return before === now;
    }).toBe(true);
    return last;
  };
  const moved = async (act: () => Promise<unknown>) => {
    const before = await rested();
    await act();
    await expect.poll(places).not.toBe(before);
  };
  await moved(() => picture.getByRole("button", { name: "Zoom in" }).click());
  await moved(() => picture.getByRole("button", { name: "Reset view" }).click());
  const stage = page.locator(".fabric-stage");
  await moved(async () => {
    const box = (await stage.boundingBox())!;
    await page.mouse.move(box.x + 30, box.y + 40);
    await page.mouse.down();
    await page.mouse.move(box.x + 150, box.y + 60, { steps: 4 });
    await page.mouse.up();
  });
  await moved(async () => {
    await stage.focus();
    await page.keyboard.press("ArrowLeft");
  });
  await moved(() => picture.getByRole("button", { name: "Reset view" }).click());
  await rested();
  // The device itself is over its name, which is below it.
  const name = (await card("branch-poller").boundingBox())!;
  await page.mouse.click(name.x + name.width / 2, name.y - 40);
  await expect(card("branch-poller")).toHaveAttribute("aria-pressed", "true");
  await panel.getByRole("button", { name: "Back to the overview" }).click();

  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const theme of ["dark", "light"]) {
      await page.evaluate((name) => document.documentElement.setAttribute("data-theme", name), theme);
      for (const view of ["2-D view", "3-D view"]) {
        await picture.getByRole("button", { name: view }).click();
        await expect(card("poller1")).toBeVisible();
        await expect.poll(() => crowded(page), { message: `${view} at ${width}, ${theme}` }).toEqual([]);
      }
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await picture.getByRole("button", { name: "2-D view" }).click();
  await page.reload();
  await expect(picture.getByRole("button", { name: "2-D view" })).toHaveAttribute("aria-pressed", "true");
  await picture.getByRole("button", { name: "3-D view" }).click();

  const plain = await page.context().newPage();
  await plain.addInitScript(() => {
    const own = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...more: unknown[]) {
      return kind.startsWith("webgl") ? null : Reflect.apply(own, this, [kind, ...more]);
    } as typeof own;
  });
  await plain.goto("/cluster");
  await expect(plain.locator(".fabric")).toContainText("This browser cannot draw the 3-D view.");
  await expect(plain.getByRole("button", { name: "2-D view" })).toHaveAttribute("aria-pressed", "true");
  await plain.close();

  await two.page.goto("/cluster");
  await expect(two.page.locator(".fabric")).toContainText("branch-poller");
  expect(one.watched.problems).toEqual([]);
});

test("L29 a node's name opens its page: what it runs on, its addresses, its connections, and its history", async () => {
  const { page } = one;
  await page.goto("/cluster");
  await tile(page, "branch-poller").getByRole("link", { name: "branch-poller" }).click();
  await expect(page.getByRole("heading", { name: "branch-poller", level: 1 })).toBeVisible();
  const section = (name: string) => page.locator("section", { has: page.getByRole("heading", { name, exact: true }) });
  await expect(section("What it runs on")).toContainText(process.version.slice(1));
  await expect(section("What it runs on")).toContainText(/\d+ cores?, /);
  await expect(section("Addresses")).toContainText("Connects from127.0.0.1");
  await expect(section("Now")).toContainText(/Running for\d+/);
  await expect(section("Connections")).toContainText("branch-poller reaches poller2, and works for it after a takeover.");
  await expect(section("History in the cluster")).toContainText("Joined the cluster");
  await expect(section("Latest warnings and errors")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 1280, height: 800 });
  await section("Connections").getByRole("link", { name: "poller1" }).click();
  await expect(page.getByRole("heading", { name: "poller1", level: 1 })).toBeVisible();
  await expect(section("Networks it polls")).toContainText("Branch");
  await page.getByRole("link", { name: "← Cluster" }).click();
  await expect(page.getByRole("heading", { name: "Cluster", level: 1 })).toBeVisible();
  expect(one.watched.problems).toEqual([]);
});

test("L30 Compare the copies says they are the same, and Copy again makes a whole new one", async () => {
  const { page } = one;
  await page.goto("/cluster");
  await expect(ha(page)).toContainText("In step", { timeout: 20_000 });
  await ha(page).getByRole("button", { name: "Compare the copies" }).click();
  await expect(ha(page)).toContainText(/The copies are the same: [\d,]+ rows in \d+ tables\./, { timeout: 30_000 });
  await ha(page).getByRole("button", { name: "Copy again" }).click();
  await expect(confirmDialog(page)).toContainText("Copy everything from poller1 to poller2 again?");
  await answerYes(page);
  await expect(page.locator(".banner-ok")).toHaveText("poller2 takes a whole new copy now.");
  const node = (await ownApi(page.request, first.base)("GET", "/cluster")).body.nodes.find((each: { name: string }) => each.name === "poller2") as { id: string };
  const kinds = async () => ((await ownApi(page.request, first.base)("GET", `/cluster/nodes/${node.id}`)).body.history as { kind: string }[]).map((event) => event.kind);
  await expect.poll(kinds, { timeout: 30_000 }).toEqual(expect.arrayContaining(["compared", "copied"]));
  await expect.poll(async () => (await kinds())[0], { timeout: 30_000 }).toBe("copied");
  await expect(ha(page)).toContainText("In step", { timeout: 20_000 });
  await two.page.goto("/cluster");
  await expect(two.page.getByRole("button", { name: "Copy again" })).toBeEnabled({ timeout: 20_000 });
  expect(one.watched.problems).toEqual([]);
});

test("L15 Switch over makes the HA master the master, and the slave follows it", async () => {
  await one.page.goto("/cluster");
  await expect(ha(one.page)).toContainText("In step");
  await ha(one.page).getByRole("button", { name: "Switch over" }).click();
  await expect(confirmDialog(one.page)).toContainText("Make poller2 the master, and poller1 the HA master?");
  await answerYes(one.page);
  await expect(one.page.locator(".banner-ok")).toHaveText("poller2 is the master now.", { timeout: 30_000 });
  await expect(one.page.getByRole("heading", { name: "poller1 is the HA master, behind poller2" })).toBeVisible();
  await expect(one.page.locator(".standby-note")).toContainText("This is a copy of poller2");
  await expect(ha(two.page)).toContainText("poller1 takes over when poller2 is gone.", { timeout: 20_000 });
  await expect(two.page.locator(".standby-note")).toHaveCount(0);
  await expect(tile(two.page, "branch-poller")).toContainText("Online", { timeout: 20_000 });
  await expect(ha(two.page)).toContainText("In step", { timeout: 20_000 });
  await two.page.goto("/networks");
  await expect(two.page.locator("tbody tr", { hasText: "Branch" }).getByRole("button", { name: "Edit" })).toBeVisible();
  await two.page.goto("/audit");
  await expect(two.page.locator("tbody")).toContainText("switched over from poller1 by admin; poller2 is the master now");
  await two.page.goto("/cluster");
});

test("L18 a webhook is told when a node goes offline and when it is back; its events are ticked for a new endpoint", async () => {
  await openSettings(two.page);
  await two.page.locator("section", { has: two.page.locator("h2", { hasText: "Webhooks" }) }).getByRole("button", { name: "Add webhook" }).click();
  const modal = two.page.locator(".modal");
  for (const label of ["A node of the cluster goes offline", "A node of the cluster is back", "Another node becomes the master: a takeover or a switch"]) await expect(modal.getByLabel(label), label).toBeChecked();
  await modal.getByLabel("Name", { exact: true }).fill("Cluster alerts");
  await modal.getByLabel("Format").selectOption("json");
  await modal.getByLabel("Endpoint address").fill(`${NERDGRAM_URL}${HOOK_PATH}`);
  await modal.getByLabel("Allow plain HTTP for this endpoint").check();
  await modal.getByRole("button", { name: "Save webhook" }).click();
  await expect(modal).toHaveCount(0);
  await slave!.stop();
  await expect.poll(async () => (await told(two.page)).length, { timeout: 60_000 }).toBe(1);
  await slave!.start();
  await expect.poll(async () => (await told(two.page)).length, { timeout: 30_000 }).toBe(2);
  expect(await told(two.page)).toEqual([
    { event: "node.offline", text: "branch-poller (slave) is offline.", subject: "branch-poller", before: "online", after: "offline" },
    { event: "node.back", text: "branch-poller (slave) is back.", subject: "branch-poller", before: "offline", after: "online" },
  ]);
  await two.page.goto("/cluster");
});

test("L16 when the master is gone the HA master takes over by itself, and the old master comes back as the HA master", async () => {
  await expect(tile(one.page, "branch-poller")).toContainText("Online", { timeout: 20_000 });
  // Nobody looks at poller2 while it is gone: its page would log every call that is refused.
  await two.page.goto("about:blank");
  await second.stop();
  await expect(one.page.locator(".banner-warn")).toContainText(/poller2 does not answer\. This node takes over in \d+ seconds\./, { timeout: 25_000 });
  await expect(ha(one.page)).toContainText("poller2 takes over when poller1 is gone.", { timeout: 60_000 });
  await expect(ha(one.page)).toContainText("Not connected");
  await expect(tile(one.page, "branch-poller")).toContainText("Online", { timeout: 20_000 });
  await second.start();
  await expect(tile(one.page, "poller2")).toContainText("Online", { timeout: 20_000 });
  await expect(ha(one.page)).toContainText("In step", { timeout: 20_000 });
  await two.page.goto("/cluster");
  await expect(two.page.getByRole("heading", { name: "poller2 is the HA master, behind poller1" })).toBeVisible();
});

test("L19 the takeover is told to the webhook, the health check for load balancers answers on the master in charge only, and a new key made on the master reaches the HA master", async () => {
  // The endpoint is told a moment after the page shows it.
  await expect.poll(async () => (await told(one.page)).length, { timeout: 15_000 }).toBe(4);
  expect((await told(one.page)).slice(2).map(({ event, text }) => ({ event, text }))).toEqual([
    { event: "cluster.master_changed", text: expect.stringMatching(/^poller1 is the master now: poller2 was silent for \d+ seconds\.$/) },
    { event: "node.back", text: "poller2 (HA master) is back." },
  ]);
  expect([(await one.page.request.get("/api/health/active")).status(), (await two.page.request.get("/api/health/active")).status()]).toEqual([200, 503]);
  expect(await (await two.page.request.get("/api/metrics")).text()).toContain("nerdpoll_cluster_copy_in_step 1\n");

  const copied = second.command(["backup"]);
  expect(copied.code, copied.out).toBe(0);
  expect(copied.out).toContain("This node is the HA master of a cluster, so the backup is of its copy of the master's database.");
  const refused = second.command(["rotate-key"]);
  expect(refused.code).toBe(1);
  expect(refused.out).toContain("Run rotate-key on the master: this node takes the new key over by itself.");

  const key = (of: OwnServer) => readFileSync(join(of.dataDir, "secret.key"), "utf8").trim();
  const before = key(first);
  expect(key(second)).toBe(before);
  await one.page.goto("about:blank");
  await first.stop();
  const rotated = first.command(["rotate-key"]);
  expect(rotated.code, rotated.out).toBe(0);
  expect(rotated.out).toContain("This cluster has an HA master. It takes the new key over by itself once both run.");
  await first.start();
  expect(key(first)).not.toBe(before);
  await expect.poll(() => key(second), { timeout: 30_000 }).toBe(key(first));
  await one.page.goto("/cluster");
  await expect(ha(one.page)).toContainText("In step", { timeout: 20_000 });
  await expect(tile(one.page, "branch-poller")).toContainText("Online", { timeout: 20_000 });
  await two.page.goto("/cluster");
  await expect(two.page.getByRole("heading", { name: "poller2 is the HA master, behind poller1" })).toBeVisible();
});

test("L17 with automatic takeover off, the HA master waits until an administrator chooses Take over", async () => {
  await ha(one.page).getByLabel("Take over by itself").uncheck();
  await expect(one.page.locator(".banner-ok")).toHaveText("poller2 now waits for an administrator.");
  await expect(two.page.locator(".cluster-facts")).toContainText("In step");
  // The setting is in the copy within about a second.
  await expect.poll(async () => (await ownApi(two.page.request, second.base)("GET", "/cluster")).body.ha.autoTakeover).toBe(false);
  await first.stop();
  await expect(two.page.locator(".banner-warn")).toContainText("Automatic takeover is off. An administrator can take over here.", { timeout: 25_000 });
  await two.page.getByRole("button", { name: "Take over" }).click();
  await expect(confirmDialog(two.page)).toContainText("Make poller2 the master now?");
  await answerYes(two.page);
  await expect(two.page.locator(".banner-ok")).toHaveText("poller2 is the master now.");
  // The old master is gone for good: it is removed, and the cluster has room for another.
  await expect(tile(two.page, "poller1")).toContainText("Offline", { timeout: 30_000 });
  await tile(two.page, "poller1").getByRole("button", { name: "Remove" }).click();
  await answerYes(two.page);
  await expect(ha(two.page)).toContainText("This cluster has one master");
  await expect(two.page.getByRole("button", { name: "Add an HA master" })).toBeEnabled();
  await expect(tile(two.page, "branch-poller")).toContainText("Online", { timeout: 20_000 });
  expect(two.watched.problems).toEqual([]);
});
