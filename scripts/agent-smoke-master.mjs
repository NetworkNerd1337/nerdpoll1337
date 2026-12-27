// The master's side of agent-smoke.sh. Runs inside the NerdPoll image, on the
// modules that image holds: makes the agent's file, becomes a master, writes a
// join token, waits for the agent, and gives it a job.
import { createWriteStream, existsSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const load = (path) => import(`/app/server/dist/${path}.js`);
const { AgentPackage, findRuntime } = await load("agent/package");
const { loadConfig } = await load("config");
const { createContext } = await load("context");
const { Database } = await load("db/database");
const { SecretBox } = await load("security/secretBox");
const { randomBytes } = await import("node:crypto");

const version = JSON.parse((await import("node:fs")).readFileSync("/app/package.json", "utf8")).version;
const out = "/out";
const until = async (what, check, seconds = 120) => {
  for (let i = 0; i < seconds * 4; i += 1) {
    const value = await check();
    if (value) return value;
    await new Promise((done) => setTimeout(done, 250));
  }
  throw new Error(`Timed out: ${what}`);
};

const file = new AgentPackage({ version, runtime: findRuntime("/app", "docker"), app: "/app", dist: "/app/server/dist" });
const info = await file.info();
await pipeline(Readable.from(file.stream()), createWriteStream(`${out}/${info.name}`));

const ctx = createContext(loadConfig({ ...process.env, NERDPOLL_SCHEDULER: "off" }, version), new Database(":memory:"), new SecretBox(randomBytes(32)));
const own = Object.values(networkInterfaces()).flat().find((each) => each.family === "IPv4" && !each.internal).address;
await ctx.cluster.makeMaster({ clusterName: "Smoke", nodeName: "master", address: `${own}:8791` });
const { token } = ctx.cluster.createJoinToken("slave", "smoke");
writeFileSync(`${out}/package.json`, JSON.stringify({ ...info, token }));

const agent = async () => (await until("the agent is online", () => ctx.cluster.nodes().find((node) => node.role === "slave" && node.state === "online")));
const node = await agent();
if (!node.agent) throw new Error("The master does not know that the node is a polling agent.");
if (node.name !== "switch-1") throw new Error(`The agent has another name: ${node.name}`);

const stop = { stopped: false };
const run = async (job) => ctx.cluster.nodeForJob(node.id).run(job, stop);
const names = await run({ kind: "resolve", name: "localhost" });
if (!names.addresses.includes("127.0.0.1")) throw new Error(`The agent did not resolve a name: ${JSON.stringify(names)}`);
const refused = await run({ kind: "test", credential: { id: 1, name: "smoke", kind: "ssh", username: "smoke", password: "placeholder" }, host: "127.0.0.1", hostKey: "" });
if (refused.ok || !/refused|answer|reach/i.test(refused.message)) throw new Error(`The agent did not run a job: ${JSON.stringify(refused)}`);
writeFileSync(`${out}/joined`, "");

await until("the agent was restarted", () => existsSync(`${out}/restarted`));
await until("the agent came back", () => {
  const now = ctx.cluster.nodes().find((each) => each.id === node.id);
  return now?.state === "online" && Date.parse(now.lastSeenAt) > Date.now() - 3000;
});
if (ctx.cluster.nodes().length !== 2) throw new Error("The restarted agent joined a second time.");
await run({ kind: "resolve", name: "localhost" });
writeFileSync(`${out}/passed`, "");
process.exit(0);
