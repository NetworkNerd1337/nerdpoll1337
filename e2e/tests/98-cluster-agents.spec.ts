// The polling agent on network devices (#204). These rows run a NerdPoll of
// their own as the master (ownServer.ts), a synthetic Catalyst on loopback
// (server/test/fakeSwitch.ts), and the agent itself, server/dist/agent/main.js,
// as a real process. The file is made of a few stand-in files, not of Debian's:
// scripts/agent-smoke.sh loads the real one into Docker.
import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BrowserContext, Page } from "@playwright/test";
import { fakeRuntime } from "../../server/test/agentRuntime.js";
import { FakeSwitch, SWITCH_PASSWORD, SWITCH_USER } from "../../server/test/fakeSwitch.js";
import { COMMUNITY, expect, test, type Watch } from "./lab.js";
import { OwnServer, ownApi } from "./ownServer.js";
import { CLUSTER_PORT, SWITCH_PORT } from "./ports.js";

test.describe.configure({ mode: "serial" });
test.setTimeout(150_000);

const AGENT = fileURLToPath(new URL("../../server/dist/agent/main.js", import.meta.url));
const runtime = fakeRuntime();
const master = new OwnServer(undefined, {
  env: { NERDPOLL_CLUSTER_PORT: String(CLUSTER_PORT), NERDPOLL_CLUSTER_HOST: "127.0.0.1", NERDPOLL_NODE_NAME: "poller1", NERDPOLL_AGENT_RUNTIME: runtime },
});
const folders: string[] = [runtime];
const running = new Set<ChildProcess>();
let device: FakeSwitch;
let snmp: number[] = [];
let onMaster: { context: BrowserContext; page: Page; watched: Watch };

/** Start the agent as its container does. A container that is made anew has an empty data folder. */
function startAgent(env: Record<string, string>, folder: string): { stop(): Promise<void> } {
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", AGENT], { env: { PATH: process.env.PATH, NERDPOLL_DATA_DIR: folder, NERDPOLL_LOG_LEVEL: "warn", ...env }, stdio: ["ignore", "ignore", "inherit"] });
  running.add(child);
  return {
    stop: async () => {
      running.delete(child);
      if (child.exitCode !== null) return;
      const exited = new Promise((done) => child.once("exit", done));
      child.kill("SIGTERM");
      await exited;
    },
  };
}
const newFolder = () => {
  const folder = mkdtempSync(join(tmpdir(), "nerdpoll-agent-"));
  folders.push(folder);
  return folder;
};

const card = () => onMaster.page.locator("section", { has: onMaster.page.getByRole("heading", { name: "Polling agents" }) });
const dialog = () => onMaster.page.locator(".modal");
const tile = (name: string) => onMaster.page.locator(".cluster-node", { has: onMaster.page.locator("strong", { hasText: new RegExp(`^${name}$`) }) });
const code = async () => dialog().getByLabel("Code from your authenticator app").fill(await master.nextCode());
const commands = async () => (await dialog().locator("pre").allInnerTexts()).join("\n");
const api = () => ownApi(onMaster.page.request, master.base);

/** Fill the form for an agent on a switch. */
async function form(vlan: string) {
  await dialog().getByLabel("The agent's name").fill("branch-sw1");
  await dialog().getByPlaceholder("10", { exact: true }).fill(vlan);
  await dialog().getByLabel("The agent's own address").fill("192.0.2.50/24");
  await dialog().getByLabel("Gateway").fill("192.0.2.254");
}

/** Nothing on the page, or in an open dialog, is wider than a phone. */
async function fitsPhone() {
  const { page } = onMaster;
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  if (await dialog().count()) expect(await dialog().evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1280, height: 800 });
}

test.beforeAll(async ({ playwright, browser }) => {
  const { utils } = createRequire(new URL("../../server/package.json", import.meta.url))("ssh2") as typeof import("ssh2");
  let hostKey = "";
  // Now and then ssh2 makes an Ed25519 key it cannot read.
  while (!hostKey || utils.parseKey(hostKey) instanceof Error) hostKey = utils.generateKeyPairSync("ed25519").private;
  let folder = "";
  device = await new FakeSwitch({ hostKey, port: SWITCH_PORT, onStart: (env, fresh) => startAgent(env, fresh || !folder ? (folder = newFolder()) : folder) }).start();
  await master.start();
  await master.firstRun(playwright);
  onMaster = await master.signIn(browser, await master.nextCode());
  expect((await api()("POST", "/cluster/master", { clusterName: "Example cluster", nodeName: "poller1", address: `127.0.0.1:${CLUSTER_PORT}` })).status).toBe(201);
  expect((await api()("POST", "/credentials", { kind: "ssh", name: "Switches", username: SWITCH_USER, secrets: { secret: SWITCH_PASSWORD } })).status).toBe(201);
  const community = await api()("POST", "/credentials", { kind: "snmp_v2c", name: "Community", secrets: { secret: COMMUNITY } });
  snmp = [community.body.credential.id as number];
  await onMaster.page.goto("/cluster");
});

test.afterAll(async () => {
  await onMaster?.context.close();
  await device?.stop();
  for (const child of running) child.kill("SIGTERM");
  await master.remove();
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

test("L23 Polling agents names the agent's file, and Download gives that file", async () => {
  await expect(card().locator(".agent-file")).toContainText(/nerdpoll-agent-\d+\.\d+\.\d+-amd64\.tar/);
  await expect(card()).toContainText("NerdPoll has installed no agent yet.");
  const { file } = (await api()("GET", "/agents")).body;
  await expect(card().locator(".agent-file")).toContainText(file.sha256);
  const [download] = await Promise.all([onMaster.page.waitForEvent("download"), card().getByRole("link", { name: "Download" }).click()]);
  expect(download.suggestedFilename()).toBe(file.name);
  const bytes = readFileSync(await download.path());
  expect(bytes.length).toBe(file.size);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(file.sha256);
});

test("L24 the commands to install an agent by hand show once after a code, and an agent started with their token joins and polls", async () => {
  await card().getByRole("button", { name: "Install an agent" }).click();
  await dialog().getByLabel("Run it on a Docker host").check();
  await dialog().getByLabel("The agent's name").fill("site-7");
  await dialog().getByLabel("Code from your authenticator app").fill("000000");
  await dialog().getByRole("button", { name: "Show the commands" }).click();
  await expect(dialog().locator(".banner-error")).toContainText("That code did not work");
  await code();
  await dialog().getByRole("button", { name: "Show the commands" }).click();
  await expect(dialog().locator(".banner-ok")).toContainText("Copy them now");
  const docker = await commands();
  expect(docker).toMatch(/docker load -i nerdpoll-agent-\S+-amd64\.tar/);
  const env = Object.fromEntries([...docker.matchAll(/-e (NERDPOLL_\w+)=(\S+)/g)].map((match) => [match[1]!, match[2]!]));
  expect(env.NERDPOLL_NODE_NAME).toBe("site-7");
  await fitsPhone();
  await dialog().getByRole("button", { name: "Done" }).click();
  await expect(onMaster.page.locator("body")).not.toContainText(env.NERDPOLL_JOIN_1!);

  startAgent(env, newFolder());
  await expect(tile("site-7")).toContainText("Online");
  await expect(tile("site-7")).toContainText("Slave · polling agent");
  // It polls a network of its own. Nothing answers there, and the scan's log says who asked.
  const agent = (await api()("GET", "/cluster")).body.nodes.find((node: { name: string }) => node.name === "site-7");
  const network = await api()("POST", "/networks", { name: "Site 7", targets: "127.0.0.1", pollNodes: [agent.id], snmpCredentialIds: snmp });
  expect(network.status, JSON.stringify(network.body)).toBe(201);
  const { body: { run } } = await api()("POST", `/networks/${network.body.network.id}/scan`);
  await expect.poll(async () => (await api()("GET", `/scans/${run.id}`)).body.run.status, { timeout: 60_000 }).toBe("completed");
  expect((await api()("GET", `/scans/${run.id}`)).body.log).toContain("Nothing answered site-7.");
  await expect(tile("site-7")).toContainText("Site 7");

  await card().getByRole("button", { name: "Install an agent" }).click();
  await dialog().getByLabel("Type the commands on the switch yourself").check();
  await form("10");
  await code();
  await dialog().getByRole("button", { name: "Show the commands" }).click();
  await expect(dialog().locator(".banner-ok")).toContainText("Copy them now");
  const typed = await commands();
  expect(typed).toContain("guest-ipaddress 192.0.2.50 netmask 255.255.255.0");
  const options = [...typed.matchAll(/run-opts \d+ "(.*)"/g)].map((match) => match[1]!);
  expect(options.length).toBeGreaterThan(2);
  for (const option of options) expect(option.length).toBeLessThanOrEqual(235);
  await dialog().getByRole("button", { name: "Done" }).click();

  await tile("site-7").getByRole("button", { name: "Replace" }).click();
  await code();
  await dialog().getByRole("button", { name: "Make a join token" }).click();
  const token = (await onMaster.page.getByLabel("The new join token").innerText()).trim();
  const update = await onMaster.page.getByLabel("Commands for the switch").innerText();
  expect([...update.matchAll(/NERDPOLL_JOIN_\d=([^"]+)"/g)].map((match) => match[1]).join("")).toBe(token);
  expect(update).toContain("app-hosting uninstall appid nerdpoll");
  await expect(onMaster.page.getByLabel("Commands for Docker")).toContainText("docker rm -f nerdpoll-agent");
  await dialog().getByRole("button", { name: "Done" }).click();
  expect(onMaster.watched.problems).toEqual([]);
});

test("L25 NerdPoll checks a switch, shows every command, and installs the agent over SSH with a log", async () => {
  await card().getByRole("button", { name: "Install an agent" }).click();
  await dialog().getByLabel("The switch's address").fill(`127.0.0.1:${SWITCH_PORT}`);
  await dialog().getByLabel("SSH credential").selectOption({ label: "Switches" });
  await form("77");
  await dialog().getByRole("button", { name: "Check the switch" }).click();
  const problem = dialog().locator(".agent-finding-problem");
  await expect(problem).toHaveCount(1);
  await expect(problem).toContainText("VLAN 77 is not on this switch");
  await expect(dialog().getByRole("button", { name: "Install the agent" })).toHaveCount(0);
  await dialog().getByRole("button", { name: "Back" }).click();
  await dialog().getByPlaceholder("10", { exact: true }).fill("10");
  await dialog().getByRole("button", { name: "Check the switch" }).click();
  await expect(dialog().getByRole("heading", { name: "What NerdPoll will do on the switch" })).toBeVisible();
  await expect(problem).toHaveCount(0);
  await fitsPhone();
  const shown = await commands();
  expect(shown).toContain("<join token>");
  expect(shown).not.toContain("npj_");
  expect(device.typed.every((line) => /^(show|terminal) /.test(line))).toBe(true);
  await code();
  await dialog().getByRole("button", { name: "Install the agent" }).click();
  await expect(dialog().locator(".banner-ok")).toContainText("branch-sw1 runs, and has joined the cluster.", { timeout: 60_000 });
  const log = await dialog().getByLabel("Log", { exact: true }).innerText();
  expect(log).toContain("branch-sw1 is online.");
  expect(log).not.toContain("npj_");
  await fitsPhone();
  await dialog().getByRole("button", { name: "Close", exact: true }).last().click();
  // Every command that changed the switch was shown.
  const known = new Set(shown.split("\n").map((line) => line.trim()));
  const changes = device.typed.map((line) => line.trim()).filter((line) => !/^(show|terminal) /.test(line) && !line.includes("NERDPOLL_JOIN_"));
  expect(changes.length).toBeGreaterThan(10);
  expect(changes.filter((line) => !known.has(line))).toEqual([]);
  await expect(tile("branch-sw1")).toContainText("Slave · polling agent");
  await expect(card().locator(".agent-list li")).toContainText("Online");
  expect(onMaster.watched.problems).toEqual([]);
});

test("L26 Update replaces the agent on its switch, and the cluster has it once, with its networks", async () => {
  const before = (await api()("GET", "/cluster")).body.nodes.find((node: { name: string }) => node.name === "branch-sw1");
  expect((await api()("POST", "/networks", { name: "Branch", targets: "127.0.0.1", pollNodes: [before.id], snmpCredentialIds: snmp })).status).toBe(201);
  await card().getByRole("button", { name: "Update branch-sw1" }).click();
  await dialog().getByRole("button", { name: "Check the switch" }).click();
  await code();
  await dialog().getByRole("button", { name: "Update the agent" }).click();
  await expect(dialog().locator(".banner-ok")).toContainText("branch-sw1 runs version", { timeout: 90_000 });
  await dialog().getByRole("button", { name: "Close", exact: true }).last().click();
  await expect(tile("branch-sw1")).toHaveCount(1);
  await expect(tile("branch-sw1")).toContainText("Online");
  await expect(tile("branch-sw1")).toContainText("Branch");
  expect((await api()("GET", "/cluster")).body.nodes.find((node: { name: string }) => node.name === "branch-sw1").id).toBe(before.id);
});

test("L27 Remove takes the agent off the switch and out of the cluster, and the audit log has every step", async () => {
  await card().getByRole("button", { name: "Remove branch-sw1 from its switch" }).click();
  await dialog().getByRole("button", { name: "Check the switch" }).click();
  await code();
  await dialog().getByRole("button", { name: "Remove the agent" }).click();
  await expect(dialog().locator(".banner-ok")).toHaveText("Removed branch-sw1 from the switch and the cluster.", { timeout: 60_000 });
  await dialog().getByRole("button", { name: "Close", exact: true }).last().click();
  await expect(tile("branch-sw1")).toHaveCount(0);
  await expect(card()).toContainText("NerdPoll has installed no agent yet.");
  expect(device.files.size).toBe(0);
  expect(device.appConfig).toBeNull();
  await fitsPhone();
  const steps = (await api()("GET", "/audit?search=agent.&pageSize=100")).body.items.map((entry: { action: string }) => entry.action);
  for (const action of ["agent.download", "agent.code_failed", "agent.check", "agent.install_start", "agent.install", "agent.update", "agent.remove"]) expect(steps).toContain(action);
  expect(onMaster.watched.problems).toEqual([]);
});
