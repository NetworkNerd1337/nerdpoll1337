// The HA master (#165). These rows run NerdPolls of their own (ownServer.ts),
// each a real process with its own data folder: a master, the HA master, and a
// slave. The takeover waits its real 30 seconds.
import type { BrowserContext, Page } from "@playwright/test";
import { answerYes, COMMUNITY, confirmDialog, expect, test } from "./lab.js";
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
