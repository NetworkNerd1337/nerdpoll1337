// Distributed nodes (#162). These rows run NerdPolls of their own
// (ownServer.ts), each a real process with its own data folder: a master, and
// slaves that join it over TLS on loopback.
import type { BrowserContext, Page } from "@playwright/test";
import { answerYes, expect, test } from "./lab.js";
import type { Watch } from "./lab.js";
import { OwnServer, ownApi } from "./ownServer.js";
import { CLUSTER_PORT, NODE_PORT } from "./ports.js";

test.describe.configure({ mode: "serial" });
test.setTimeout(150_000);

type Window = { context: BrowserContext; page: Page; watched: Watch };

const master = new OwnServer(undefined, { env: { NERDPOLL_CLUSTER_PORT: String(CLUSTER_PORT), NERDPOLL_CLUSTER_HOST: "127.0.0.1", NERDPOLL_NODE_NAME: "poller1" } });
const slave = new OwnServer(undefined, { port: NODE_PORT, env: { NERDPOLL_NODE_NAME: "poller2" } });
let headless: OwnServer | undefined;
let onMaster: Window;
let onSlave: Window;
let token = "";

/** A node's tile on the master's Cluster page. */
const tile = (name: string) => onMaster.page.locator(".cluster-node", { has: onMaster.page.locator("strong", { hasText: new RegExp(`^${name}$`) }) });

/** Make a join token on the master's page, and leave its dialog open. */
async function addNode(): Promise<string> {
  await onMaster.page.getByRole("button", { name: "Add a node" }).click();
  await onMaster.page.getByLabel("Code from your authenticator app").fill(await master.nextCode());
  await onMaster.page.getByRole("button", { name: "Make a join token" }).click();
  return (await onMaster.page.getByLabel("The new join token").innerText()).trim();
}

test.beforeAll(async ({ playwright, browser }) => {
  await Promise.all([master.start(), slave.start()]);
  await Promise.all([master.firstRun(playwright), slave.firstRun(playwright)]);
  onMaster = await master.signIn(browser, await master.nextCode());
  onSlave = await slave.signIn(browser, await slave.nextCode());
});

test.afterAll(async () => {
  await onMaster?.context.close();
  await onSlave?.context.close();
  await Promise.all([master.remove(), slave.remove(), headless?.remove()]);
});

test("L2 a new NerdPoll works on its own; Make this the master opens the cluster port and shows the master", async () => {
  const { page } = onMaster;
  await page.getByRole("link", { name: "Cluster" }).click();
  await expect(page.getByRole("heading", { name: "This NerdPoll works on its own" })).toBeVisible();
  const card = page.locator("section", { has: page.getByRole("heading", { name: "Make this the master" }) });
  await expect(card.getByLabel("This node's name")).toHaveValue("poller1");
  await card.getByLabel("Cluster name").fill("Example cluster");
  await card.getByLabel("Address for the other nodes").fill("https://poller1.example.com");
  await card.getByRole("button", { name: "Make this the master" }).click();
  await expect(card.locator(".banner-error")).toContainText("Enter a name or an IP address the other nodes can reach");
  await card.getByLabel("Address for the other nodes").fill(`127.0.0.1:${CLUSTER_PORT}`);
  await card.getByRole("button", { name: "Make this the master" }).click();
  await expect(page.locator(".banner-ok")).toHaveText("poller1 is now the master of Example cluster. Add the other nodes from here.");
  await expect(page.locator(".banner-warn")).toContainText(`127.0.0.1:${CLUSTER_PORT}, which only this machine can reach`);
  await expect(tile("poller1")).toContainText("Master · this node");
  await expect(tile("poller1")).toContainText("Online");
  await expect(page.getByText("No slave yet.")).toBeVisible();
  expect(onMaster.watched.problems).toEqual([]);
});

test("L3 Add a node asks for a two-factor code, shows the join token once with a Docker command, and lists it until it is used", async () => {
  const { page } = onMaster;
  await page.getByRole("button", { name: "Add a node" }).click();
  await page.getByLabel("Code from your authenticator app").fill("000000");
  await page.getByRole("button", { name: "Make a join token" }).click();
  await expect(page.locator(".modal .banner-error")).toContainText("That code did not work");
  await page.locator(".modal").getByRole("button", { name: "Cancel" }).click();
  token = await addNode();
  expect(token).toMatch(/^npj_[A-Za-z0-9_-]+$/);
  await expect(page.getByLabel("Docker command for a slave")).toContainText(`NERDPOLL_JOIN=${token}`);
  await page.getByRole("button", { name: "Done" }).click();
  const waiting = page.locator("section", { has: page.getByRole("heading", { name: "Join tokens not used yet" }) });
  await expect(waiting.locator("li")).toHaveCount(1);
  await expect(waiting).toContainText("For one slave, made by admin.");
  await expect(page.locator("body")).not.toContainText(token);
});

test("L4 a second NerdPoll joins with the token: it becomes a slave with only its own pages, refuses changes, and the master shows it online", async () => {
  const { page } = onSlave;
  await page.getByRole("link", { name: "Cluster" }).click();
  const card = page.locator("section", { has: page.getByRole("heading", { name: "Join a cluster" }) });
  await card.getByLabel("Join token").fill("not a token");
  await card.getByRole("button", { name: "Join as a slave" }).click();
  await expect(card.locator(".banner-error")).toContainText("This is not a join token.");
  await card.getByLabel("Join token").fill(token);
  await card.getByRole("button", { name: "Join as a slave" }).click();
  await expect(page.locator(".banner-ok")).toHaveText("Joined Example cluster as poller2.");
  await expect(page.getByRole("heading", { name: "poller2 is a slave of poller1" })).toBeVisible();
  await expect(page.locator(".cluster-facts")).toContainText("Connected");
  const nav = page.getByRole("navigation", { name: "Main" });
  await expect(nav.getByRole("link")).toHaveText([/Cluster/, /Users/, /API tokens/, /Audit log/]);
  await page.goto("/networks");
  await page.waitForURL("**/cluster");
  const refused = await ownApi(page.request, slave.base)("PUT", "/settings", { allowUserScans: true });
  expect(refused.status).toBe(409);
  expect(refused.body.code).toBe("not_master");

  await expect(tile("poller2")).toContainText("Online");
  await expect(tile("poller2")).toContainText("Slave");
  await expect(tile("poller2")).toContainText("127.0.0.1");
  await expect(onMaster.page.getByText("2 of 2 nodes online")).toBeVisible();
  await expect(onMaster.page.getByRole("heading", { name: "Join tokens not used yet" })).toHaveCount(0);
  // On a phone the tiles stack, and nothing is wider than the screen.
  await onMaster.page.setViewportSize({ width: 390, height: 844 });
  expect(await onMaster.page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await onMaster.page.setViewportSize({ width: 1280, height: 800 });
});

test("L5 a rename reaches the slave; a slave that stops shows Offline on the master, and Online when it is back", async () => {
  await onMaster.page.getByRole("button", { name: "Rename poller2" }).click();
  await onMaster.page.locator(".modal").getByLabel("Name").fill("branch-poller");
  await onMaster.page.locator(".modal").getByRole("button", { name: "Rename" }).click();
  await expect(tile("branch-poller")).toContainText("Online");
  await expect(onSlave.page.getByRole("heading", { name: "branch-poller is a slave of poller1" })).toBeVisible({ timeout: 20_000 });
  await slave.stop();
  await expect(tile("branch-poller")).toContainText("Offline", { timeout: 30_000 });
  await expect(onMaster.page.getByText("1 of 2 nodes online")).toBeVisible();
  await slave.start();
  await expect(tile("branch-poller")).toContainText("Online", { timeout: 20_000 });
});

test("L6 a slave says when the master does not answer; Remove shuts a node out, and Leave the cluster gives it back its own pages", async () => {
  await master.stop();
  await expect(onSlave.page.locator(".cluster-facts")).toContainText("Not connected", { timeout: 30_000 });
  await expect(onSlave.page.locator(".banner-error")).toContainText(`127.0.0.1:${CLUSTER_PORT} did not answer: nothing listens there. This node keeps trying.`);
  await master.start();
  await expect(onSlave.page.locator(".cluster-facts")).toContainText("Connected", { timeout: 30_000 });

  await tile("branch-poller").getByRole("button", { name: "Remove" }).click();
  await answerYes(onMaster.page);
  await expect(onMaster.page.locator(".banner-ok")).toHaveText("Removed branch-poller.");
  await expect(tile("branch-poller")).toHaveCount(0);
  await expect(onSlave.page.locator(".banner-warn")).toContainText("The master removed this node from the cluster", { timeout: 30_000 });
  await onSlave.page.getByRole("button", { name: "Leave the cluster" }).click();
  await answerYes(onSlave.page);
  await expect(onSlave.page.getByRole("heading", { name: "This NerdPoll works on its own" })).toBeVisible();
  await expect(onSlave.page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Networks" })).toBeVisible();
});

test("L7 a NerdPoll started with NERDPOLL_JOIN joins by itself, with nobody signed in; the cluster ends when the master is the last node", async () => {
  const made = await addNode();
  await onMaster.page.getByRole("button", { name: "Done" }).click();
  await slave.stop();
  headless = new OwnServer(undefined, { port: NODE_PORT, env: { NERDPOLL_NODE_NAME: "headless", NERDPOLL_JOIN: made } });
  await headless.start();
  await expect(tile("headless")).toContainText("Online", { timeout: 20_000 });
  const leave = onMaster.page.getByRole("button", { name: "Leave the cluster" });
  await expect(leave).toBeDisabled();
  await tile("headless").getByRole("button", { name: "Remove" }).click();
  await answerYes(onMaster.page);
  await expect(tile("headless")).toHaveCount(0);
  await leave.click();
  await answerYes(onMaster.page);
  await expect(onMaster.page.getByRole("heading", { name: "This NerdPoll works on its own" })).toBeVisible();
  await onMaster.page.goto("/audit");
  for (const action of ["cluster.create", "cluster.token_create", "cluster.token_failed", "cluster.node_joined", "cluster.node_rename", "cluster.node_remove", "cluster.leave"]) await expect(onMaster.page.locator("td .pill", { hasText: new RegExp(`^${action}$`) }).first()).toBeVisible();
});
