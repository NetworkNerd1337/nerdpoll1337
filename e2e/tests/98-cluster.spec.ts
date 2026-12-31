// Distributed nodes (#162). These rows run NerdPolls of their own
// (ownServer.ts), each a real process with its own data folder: a master, and
// slaves that join it over TLS on loopback.
import { createRequire } from "node:module";
import type { BrowserContext, Page } from "@playwright/test";
import { answerYes, COMMUNITY, confirmDialog, expect, networkBody, test } from "./lab.js";
import type { Watch } from "./lab.js";
import { OwnServer, ownApi } from "./ownServer.js";
import { AGENT_PORT, CLUSTER_PORT, HA_PORT, NODE_PORT } from "./ports.js";

test.describe.configure({ mode: "serial" });
test.setTimeout(150_000);

type Window = { context: BrowserContext; page: Page; watched: Watch };

const master = new OwnServer(undefined, { env: { NERDPOLL_CLUSTER_PORT: String(CLUSTER_PORT), NERDPOLL_CLUSTER_HOST: "127.0.0.1", NERDPOLL_NODE_NAME: "poller1" } });
const slave = new OwnServer(undefined, { port: NODE_PORT, env: { NERDPOLL_NODE_NAME: "poller2" } });
let headless: OwnServer | undefined;
let onMaster: Window;
let onSlave: Window;
let token = "";

/** A device on loopback for the nodes to poll: net-snmp's agent, from the server's packages, with the system group. */
function loopbackDevice(): { close(): void } {
  const lib = createRequire(new URL("../../server/package.json", import.meta.url))("net-snmp") as any;
  const agent = lib.createAgent({ port: AGENT_PORT, address: "127.0.0.1", disableAuthorization: false }, () => undefined);
  agent.getAuthorizer().addCommunity(COMMUNITY);
  const mib = agent.getMib();
  for (const [name, oid, type, value] of [
    ["sysDescr", "1.3.6.1.2.1.1.1", lib.ObjectType.OctetString, "Linux loopback 6.1.0 #1 SMP"],
    ["sysObjectID", "1.3.6.1.2.1.1.2", lib.ObjectType.OID, "1.3.6.1.4.1.8072.3.2.10"],
    ["sysUpTime", "1.3.6.1.2.1.1.3", lib.ObjectType.TimeTicks, 4200],
    ["sysName", "1.3.6.1.2.1.1.5", lib.ObjectType.OctetString, "loopback.example.com"],
  ]) {
    mib.registerProvider({ name, type: lib.MibProviderType.Scalar, oid, scalarType: type, maxAccess: lib.MaxAccess["read-only"] });
    mib.setScalarValue(name, value);
  }
  return agent;
}
let device: { close(): void } | undefined;

/** Networks, with the row of the network the cluster polls. */
async function branchRow(page: Page) {
  await page.goto("/networks");
  return page.locator("tbody tr", { hasText: "Branch" });
}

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
  device = loopbackDevice();
  await Promise.all([master.start(), slave.start()]);
  await Promise.all([master.firstRun(playwright), slave.firstRun(playwright)]);
  onMaster = await master.signIn(browser, await master.nextCode());
  onSlave = await slave.signIn(browser, await slave.nextCode());
});

test.afterAll(async () => {
  device?.close();
  await onMaster?.context.close();
  await onSlave?.context.close();
  await Promise.all([master.remove(), slave.remove(), headless?.remove()]);
});

test("L2 a new NerdPoll works on its own; Make this the master opens the cluster port and shows the master", async () => {
  const { page } = onMaster;
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.getByRole("navigation", { name: "Settings pages" }).getByRole("link", { name: "Cluster" }).click();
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
  // On a phone the whole token and the whole command show, with no line cut off.
  await page.setViewportSize({ width: 390, height: 844 });
  for (const box of [page.getByLabel("The new join token"), page.getByLabel("Docker command for a slave")]) {
    expect(await box.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole("button", { name: "Done" }).click();
  const waiting = page.locator("section", { has: page.getByRole("heading", { name: "Join tokens not used yet" }) });
  await expect(waiting.locator("li")).toHaveCount(1);
  await expect(waiting).toContainText("For one slave, made by admin.");
  await expect(page.locator("body")).not.toContainText(token);
});

test("L4 a second NerdPoll joins with the token: it becomes a slave with only its own pages, refuses changes, and the master shows it online", async () => {
  const { page } = onSlave;
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.getByRole("navigation", { name: "Settings pages" }).getByRole("link", { name: "Cluster" }).click();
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
  // Its certificate is its own (#218), and it has no settings page to put one on.
  await expect(page.locator("#https").getByRole("button", { name: "Generate my own certificate" })).toBeVisible();
  // It has no dashboard, so the warning before the certificate expires is here (#224).
  await page.route("**/api/https/expiry", (route) =>
    route.fulfill({ json: { expiry: { checkedAt: "2026-01-01T00:00:00.000Z", notAfter: "2026-02-01T00:00:00.000Z", name: "poller2.example.com", daysLeft: 31, expired: false, due: true, generated: true, autoRenew: false } } }),
  );
  await page.reload();
  await expect(page.locator(".toast")).toContainText("The HTTPS certificate expires in 31 days");
  await expect(page.locator(".toast").getByRole("link", { name: "Renew certificate" })).toHaveAttribute("href", "/cluster#https");
  await page.unroute("**/api/https/expiry");
  await page.goto("/networks");
  await page.waitForURL("**/cluster");
  // The guides (#243) are here too.
  const [guide] = await Promise.all([page.waitForEvent("popup"), page.getByRole("link", { name: "Docs", exact: true }).click()]);
  await expect(guide.getByRole("heading", { name: "The Cluster page" })).toBeInViewport();
  await guide.close();
  // And About (#325).
  await page.getByRole("button", { name: "About NerdPoll1337" }).click();
  await expect(page.getByRole("dialog", { name: "About NerdPoll1337" }).locator("dd").first()).toHaveText(/^v\d/);
  await page.keyboard.press("Escape");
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
  // The bar on top keeps its height on a page shorter than the screen.
  await page.goto("/tokens");
  await page.setViewportSize({ width: 390, height: 844 });
  expect((await page.locator(".mobile-bar").boundingBox())!.height).toBeLessThan(90);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/cluster");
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

test("L8 a network's form chooses the nodes that poll it; the slave reads the device, and the master stores it and says who did", async () => {
  const { page } = onMaster;
  const call = ownApi(page.request, master.base);
  const credential = await call("POST", "/credentials", { kind: "snmp_v2c", name: "Loopback", secrets: { secret: COMMUNITY } });
  expect(credential.status, JSON.stringify(credential.body)).toBe(201);
  expect((await call("POST", "/networks", { name: "Branch", targets: "127.0.0.1", snmpPort: AGENT_PORT, snmpCredentialIds: [credential.body.credential.id] })).status).toBe(201);
  const row = await branchRow(page);
  await expect(row).toContainText("Polled by poller1");
  await row.getByRole("button", { name: "Edit" }).click();
  const nodes = page.locator("fieldset", { has: page.locator("legend", { hasText: "Polled by" }) });
  await expect(nodes.getByLabel(/poller1/)).toBeChecked();
  await nodes.getByLabel(/poller1/).uncheck();
  await expect(nodes.locator(".banner-error")).toContainText("Choose at least one node.");
  await nodes.getByLabel("Every node, and each one that joins later").check();
  await expect(nodes.getByLabel(/branch-poller/)).toBeDisabled();
  await nodes.getByLabel("Every node, and each one that joins later").uncheck();
  await nodes.getByLabel(/branch-poller/).check();
  await nodes.getByLabel(/poller1/).uncheck();
  await page.locator(".modal").getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".banner-ok")).toHaveText("Saved Branch.");
  await expect(row).toContainText("Polled by branch-poller");
  await row.getByRole("button", { name: "Scan now" }).click();
  await expect(page.locator("body")).toContainText("loopback.example.com", { timeout: 30_000 });
  await expect(page.locator("body")).toContainText("by branch-poller");
  const { items } = (await call("GET", "/devices")).body;
  expect(items).toMatchObject([{ sysName: "loopback.example.com", polledNode: "branch-poller" }]);
  await page.goto(`/devices/${items[0].id}`);
  await expect(page.locator("dd", { hasText: "SNMP, by branch-poller" })).toBeVisible();
  await page.goto("/cluster");
  await expect(tile("branch-poller")).toContainText("Branch");
  await expect(tile("branch-poller")).toContainText("Idle");
  await expect(tile("poller1")).toContainText("No network");
  expect(onMaster.watched.problems).toEqual([]);
});

test("L20 a scan that finds nothing says that another node may reach the network", async () => {
  const { page } = onMaster;
  const call = ownApi(page.request, master.base);
  const { items } = (await call("GET", "/networks")).body;
  // Nothing answers SNMP at this address.
  const made = await call("POST", "/networks", { ...networkBody(items[0]), name: "Far away", targets: "127.0.0.9", snmpPort: AGENT_PORT + 1000, pollNodes: ["master"] });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  await page.goto("/networks");
  await page.locator("tbody tr", { hasText: "Far away" }).getByRole("button", { name: "Scan now" }).click();
  await expect(page.locator("body")).toContainText("Nothing answered poller1. If branch-poller reaches these addresses, choose it under Polled by on the network's form.", { timeout: 30_000 });
  expect((await call("DELETE", `/networks/${made.body.network.id}`)).status).toBeLessThan(300);
  await page.goto("/cluster");
});

test("L9 a scan waits for its only node, and completes when it is back; Remove says which network nobody would poll", async () => {
  const { page } = onMaster;
  await slave.stop();
  await expect(tile("branch-poller")).toContainText("Offline", { timeout: 30_000 });
  const row = await branchRow(page);
  await row.getByRole("button", { name: "Scan now" }).click();
  await expect(page.locator("body")).toContainText("Waiting for branch-poller to come online.", { timeout: 20_000 });
  await slave.start();
  await expect(page.locator("h1 ~ *, .pill", { hasText: /^completed$/i }).first()).toBeVisible({ timeout: 45_000 });
  await page.goto("/cluster");
  await tile("branch-poller").getByRole("button", { name: "Remove" }).click();
  await expect(confirmDialog(page)).toContainText("Only branch-poller polls Branch: that network is not scanned until you choose another node on its form.");
  await confirmDialog(page).getByRole("button", { name: "Cancel" }).click();
});

test("L11 Test on a credential runs from the node that is chosen", async () => {
  const { page } = onMaster;
  await page.goto("/credentials");
  await page.locator("tbody tr", { hasText: "Loopback" }).getByRole("button", { name: "Test" }).click();
  const dialog = page.locator(".modal");
  const from = dialog.getByLabel("From");
  await expect(from.locator("option:checked")).toHaveText("poller1 (the master)");
  await from.selectOption({ label: "branch-poller" });
  // Nothing answers SNMP on port 161 here, and the slave says so.
  await dialog.getByLabel("Device address or host name").fill("127.0.0.1");
  await dialog.getByRole("button", { name: "Run test" }).click();
  await expect(dialog.locator(".banner-error")).toContainText("No SNMP answer.", { timeout: 20_000 });
  await dialog.getByRole("button", { name: "Close", exact: true }).last().click();
  await page.goto("/audit");
  await page.getByLabel("Search the audit log").fill("credential.test");
  await expect(page.locator("tbody tr").first()).toContainText("host 127.0.0.1, from branch-poller");
});

test("L12 a crypto scan of a network comes from the slave that polls it", async () => {
  const { page } = onMaster;
  const call = ownApi(page.request, master.base);
  const { items } = (await call("GET", "/networks")).body;
  // The master's own cluster port speaks TLS, so the scan finds something on loopback.
  const saved = await call("PUT", `/networks/${items[0].id}`, { ...networkBody(items[0]), cryptoAllowed: true, cryptoPortTier: "custom", cryptoCustomPorts: String(CLUSTER_PORT) });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  expect((await call("PUT", "/settings", { cryptoConnectionsPerSecond: 200, cryptoTimeoutMs: 1000 })).status).toBe(200);
  const row = await branchRow(page);
  await row.getByRole("button", { name: "Crypto scan" }).click();
  const dialog = page.locator(".modal");
  await expect(dialog).toContainText("from branch-poller, at a fixed rate.");
  await dialog.getByRole("button", { name: "Start crypto scan" }).click();
  await page.waitForURL("**/crypto?tab=scans**");
  const found = page.locator("body");
  await expect(found).toContainText(`127.0.0.1:${CLUSTER_PORT}`, { timeout: 45_000 });
  await expect(found).toContainText("Read by branch-poller.");
  await page.goto("/cluster");
});

test("L21 Replace gives a slave's name and networks to another machine, and shuts the old one out", async ({ playwright, browser }) => {
  const { page } = onMaster;
  const replace = async (to: Page) => {
    await tile("branch-poller").getByRole("button", { name: "Replace" }).click();
    const dialog = page.locator(".modal");
    await expect(dialog).toContainText("Another machine takes the place of branch-poller: it gets the same name and polls the same networks.");
    await dialog.getByLabel("Code from your authenticator app").fill(await master.nextCode());
    await dialog.getByRole("button", { name: "Make a join token" }).click();
    const made = (await page.getByLabel("The new join token").innerText()).trim();
    await page.getByRole("button", { name: "Done" }).click();
    await expect(page.locator("section", { has: page.getByRole("heading", { name: "Join tokens not used yet" }) })).toContainText("To replace branch-poller, made by admin.");
    await to.goto("/cluster");
    const card = to.locator("section", { has: to.getByRole("heading", { name: "Join a cluster" }) });
    await card.getByLabel("Join token").fill(made);
    await card.getByLabel("This node's name").fill("new-hardware");
    await card.getByRole("button", { name: "Join as a slave" }).click();
    await expect(to.locator(".banner-ok")).toHaveText("Joined Example cluster as branch-poller.");
  };
  const fresh = new OwnServer(undefined, { port: HA_PORT });
  try {
    await fresh.start();
    await fresh.firstRun(playwright);
    const onFresh = await fresh.signIn(browser, await fresh.nextCode());
    await replace(onFresh.page);
    await expect(onSlave.page.locator(".banner-warn")).toContainText("The master removed this node from the cluster", { timeout: 30_000 });
    await expect(page.getByText("2 of 2 nodes online")).toBeVisible();
    await expect(tile("branch-poller")).toContainText("Branch");
    // And back: the first machine takes the place again.
    await onSlave.page.getByRole("button", { name: "Leave the cluster" }).click();
    await answerYes(onSlave.page);
    await expect(onSlave.page.getByRole("heading", { name: "This NerdPoll works on its own" })).toBeVisible();
    await replace(onSlave.page);
    await expect(onFresh.page.locator(".banner-warn")).toContainText("The master removed this node from the cluster", { timeout: 30_000 });
    await expect(tile("branch-poller")).toContainText("Branch");
    await onFresh.context.close();
  } finally {
    await fresh.remove();
  }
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

test("L10 a network whose only node was removed says so, and the master reads it once it is chosen", async () => {
  const { page } = onMaster;
  const row = await branchRow(page);
  await expect(row).toContainText("No node polls it");
  await row.getByRole("button", { name: "Edit" }).click();
  const nodes = page.locator("fieldset", { has: page.locator("legend", { hasText: "Polled by" }) });
  await expect(nodes.locator(".banner-error")).toContainText("Choose at least one node.");
  await nodes.getByLabel(/poller1/).check();
  await page.locator(".modal").getByRole("button", { name: "Save" }).click();
  await expect(row).toContainText("Polled by poller1");
  await row.getByRole("button", { name: "Scan now" }).click();
  await expect(page.locator("body")).toContainText("loopback.example.com, Linux", { timeout: 30_000 });
  await expect(page.locator("body")).toContainText("by poller1");
  await page.goto("/cluster");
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
  // The log pages, so each entry is searched for.
  for (const action of ["cluster.create", "cluster.token_create", "cluster.token_failed", "cluster.node_joined", "cluster.node_rename", "cluster.node_remove", "cluster.leave"]) {
    await onMaster.page.getByLabel("Search the audit log").fill(action);
    await expect(onMaster.page.locator("td .pill").first()).toHaveText(action);
  }
});
