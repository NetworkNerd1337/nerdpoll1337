// The Cluster page's tools and facts: a whole copy on demand (#312), comparing the copies (#313), each node's details
// (#314), and the connections between the nodes (#315). Every node is a real NerdPoll, talking TLS on 127.0.0.1.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import type { ClusterLink, NodeDetails } from "../src/cluster/service.js";
import { ownAddresses, readFacts } from "../src/cluster/facts.js";
import { differences, Snapshot } from "../src/cluster/compare.js";
import { Database } from "../src/db/database.js";
import { logger, recentProblems } from "../src/logger.js";
import { prepareKeys } from "../src/security/keys.js";
import { closeNodes, fixedMaster, haMaster, inStep, labNetwork, restart, sessionOn, slave, status, until, type Node } from "./clusterNodes.js";
import { apiToken, userAgent } from "./helpers.js";

afterEach(closeNodes);

const idOf = (on: Node, name: string) => on.app.ctx.cluster.nodes().find((each) => each.name === name)!.id;
const nameOf = (on: Node, id: string) => on.app.ctx.cluster.nodes().find((each) => each.id === id)!.name;
const drawn = (on: Node) => on.app.ctx.cluster.links().map((link: ClusterLink) => `${nameOf(on, link.from)} ${link.kind} ${nameOf(on, link.to)} ${link.state}`).sort();
const details = async (on: Node, name: string) => (await on.admin.get(`/api/cluster/nodes/${idOf(on, name)}`)).body as NodeDetails & { installedOn: unknown };
const kinds = (each: NodeDetails) => each.history.map((event) => event.kind);
const comparison = async (on: Node) => {
  const started = await on.admin.post("/api/cluster/compare").send({});
  expect(started.status, JSON.stringify(started.body)).toBe(202);
  expect(started.body.ha.comparison.running).toBe(true);
  return until("the comparison ended", async () => {
    const { comparison: made } = (await status(on)).ha!;
    return made!.running ? null : made;
  });
};

describe("a whole copy on demand (#312)", () => {
  it("puts right what was changed on the HA master behind its back, from either master, while the old copy stays", async () => {
    const first = await fixedMaster();
    await labNetwork(first);
    const second = await haMaster(first);
    for (const from of [first, second]) {
      second.app.ctx.db.run("UPDATE networks SET name = 'Wrong'");
      const asked = await from.admin.post("/api/cluster/copy").send({});
      expect(asked.status, JSON.stringify(asked.body)).toBe(202);
      expect(asked.body.ha.copy).toBe("copying");
      // It has a copy all the time, so it could still take over.
      expect(second.app.ctx.networks.list()).toHaveLength(1);
      expect((await from.admin.post("/api/cluster/copy").send({})).status).toBe(409);
      await until("the name is right again", () => second.app.ctx.networks.list()[0]?.name === "Lab");
      await inStep(first, second);
    }
    expect(kinds(await details(first, "poller2")).filter((kind) => kind === "copied").length).toBeGreaterThanOrEqual(3);
    expect(first.app.ctx.audit.page(0, 50).items.filter((entry) => entry.action === "cluster.copy").map((entry) => entry.target)).toEqual(["poller2", "poller2"]);
  });

  it("is refused without an HA master, when it does not answer, and to anyone but an administrator", async () => {
    const first = await fixedMaster({ signIn: true });
    expect((await first.admin.post("/api/cluster/copy").send({})).body.error).toContain("no HA master");
    expect((await first.admin.post("/api/cluster/compare").send({})).body.error).toContain("no HA master");
    const second = await haMaster(first);
    const viewer = await userAgent(first.app, first.admin);
    expect((await viewer.agent.post("/api/cluster/copy").send({})).status).toBe(403);
    expect((await viewer.agent.post("/api/cluster/compare").send({})).status).toBe(403);
    const token = (await apiToken(first.app, first.admin, "admin")).secret;
    for (const change of ["copy", "compare"]) expect((await request(first.app.app).post(`/api/cluster/${change}`).set("Authorization", `Bearer ${token}`).send({})).status, change).toBe(403);
    await second.app.ctx.cluster.stop();
    await until("the HA master is offline", async () => (await status(first)).ha!.copy === "offline");
    const refused = await first.admin.post("/api/cluster/copy").send({});
    expect([refused.status, refused.body.error]).toEqual([409, "poller2 does not answer. It takes a copy by itself when it is back, if it needs one."]);
    expect((await first.admin.post("/api/cluster/compare").send({})).status).toBe(409);
  });
});

describe("comparing the copies (#313)", () => {
  it("finds them the same while the master goes on writing, and names each table that is not", async () => {
    const first = await fixedMaster();
    // As at every start: the HA master checks its key against the master's row.
    prepareKeys(first.app.ctx.db, first.app.ctx.box);
    await labNetwork(first);
    const second = await haMaster(first);
    // Signing in to the HA master is written there only, and is no difference.
    second.app.ctx.db.run("UPDATE users SET last_login_at = '2020-01-01T00:00:00.000Z', failed_logins = 3");
    const writing = setInterval(() => first.app.ctx.audit.record(null, "test.write", "x"), 5);
    try {
      const same = await comparison(first);
      expect(same).toMatchObject({ differ: [], problem: "" });
      expect(same.tables).toBeGreaterThan(40);
      expect(same.rows).toBeGreaterThan(10);
      second.app.ctx.db.run("UPDATE networks SET name = 'Wrong'");
      second.app.ctx.db.run("DELETE FROM credentials");
      const found = await comparison(first);
      expect(found.differ).toEqual(expect.arrayContaining([{ table: "networks", here: 1, there: 1 }, { table: "credentials", here: 1, there: 0 }]));
    } finally {
      clearInterval(writing);
    }
    const history = (await details(first, "poller2")).history.filter((event) => event.kind === "compared").map((event) => event.detail);
    expect(history[1]).toBe("The same as the master");
    expect(history[0]).toContain("networks");
    // The copying goes on after it, and a whole copy puts it right.
    await first.admin.post("/api/cluster/copy").send({});
    await inStep(first, second);
    expect((await comparison(first)).differ).toEqual([]);
    // Only the masters can be asked, and the HA master has nothing to compare with.
    expect((await second.admin.post("/api/cluster/compare").send({})).status).toBe(409);
  });

  it("tells values of another type, and missing and extra rows, apart", async () => {
    const folder = mkdtempSync(join(tmpdir(), "nerdpoll-compare-"));
    const open: Database[] = [];
    const made = (rows: [number, unknown][]) => {
      const db = new Database(join(folder, `${open.length}.db`));
      open.push(db);
      db.raw.exec("CREATE TABLE things (id INTEGER PRIMARY KEY, value)");
      for (const [id, value] of rows) db.run("INSERT INTO things VALUES (?, ?)", [id, value as string]);
      const snapshot = new Snapshot(db);
      // Written after the snapshot, so not in it.
      db.run("INSERT INTO things VALUES (99, 'later')");
      return snapshot;
    };
    const digests = async (rows: [number, unknown][]) => {
      const snapshot = made(rows);
      try {
        return (await snapshot.digests(new AbortController().signal)).filter((each) => each.name === "things");
      } finally {
        snapshot.close();
      }
    };
    const base = await digests([[1, "1"], [2, null]]);
    expect(differences(base, await digests([[1, "1"], [2, null]]))).toEqual([]);
    for (const other of [[[1, 1], [2, null]], [[1, "1"], [2, ""]], [[1, Buffer.from("1")], [2, null]], [[1, "1"]], [[1, "1"], [2, null], [3, null]]] as [number, unknown][][]) {
      expect(differences(base, await digests(other)), JSON.stringify(other)).toEqual([{ table: "things", here: 2, there: other.length }]);
    }
    expect(differences([], base)).toEqual([{ table: "things", here: 0, there: 2 }]);
    for (const db of open) db.close();
    rmSync(folder, { recursive: true, force: true });
  });
});

describe("a node's details (#314)", () => {
  it("say where every node runs, since when, and its history, also when it is offline or the master restarted", async () => {
    const first = await fixedMaster();
    const second = await haMaster(first);
    const branch = await slave(first, "branch-poller");
    await until("the facts arrived", async () => (await details(first, "branch-poller")).facts);
    for (const name of ["poller1", "poller2", "branch-poller"]) {
      const { facts, runningSince, node } = await details(first, name);
      expect(facts, name).toMatchObject({ node: process.versions.node, arch: process.arch });
      expect(facts!.memory, name).toBeGreaterThan(0);
      expect(Date.parse(runningSince!), name).toBeLessThan(Date.now());
      expect(node.name).toBe(name);
    }
    expect((await details(first, "branch-poller")).history).toMatchObject([{ kind: "joined", detail: "As a slave, from 127.0.0.1" }]);
    expect((await details(first, "poller2")).history.at(-1)).toMatchObject({ kind: "joined", detail: "As the HA master, from 127.0.0.1" });
    expect((await details(first, "poller1")).history.at(-1)).toMatchObject({ kind: "master", detail: "Made Example cluster" });
    expect((await details(first, "branch-poller")).reads).toMatchObject({ done: 0 });
    expect((await details(first, "poller2")).reads).toBeNull();

    await first.admin.patch(`/api/cluster/nodes/${idOf(first, "branch-poller")}`).send({ name: "east" });
    await branch.app.ctx.cluster.stop();
    await until("it is offline", async () => kinds(await details(first, "east")).includes("offline"));
    first.app.ctx.db.run("UPDATE cluster_nodes SET version = '0.0.0-old', facts = replace(facts, '\"startedAt\":\"2', '\"startedAt\":\"1') WHERE name = 'poller1'");
    await restart(first);
    expect(kinds(await details(first, "poller1")).sort()).toEqual(["master", "started", "updated"]);
    const gone = await details(first, "east");
    expect(gone.runningSince).toBeNull();
    expect(gone.facts).toMatchObject({ node: process.versions.node });
    // It was last heard about when it was renamed, so either may come first.
    expect(kinds(gone).sort()).toEqual(["joined", "offline", "renamed"]);
    // The HA master has the same, and a slave knows itself.
    await inStep(first, second);
    second.admin = sessionOn(second);
    expect((await details(second, "east")).history).toEqual(gone.history);
    const itself = (await branch.admin.get("/api/cluster")).body.node.id as string;
    const own = await branch.admin.get(`/api/cluster/nodes/${itself}`);
    expect(own.body).toMatchObject({ node: { role: "slave", self: true }, facts: { arch: process.arch }, history: [] });
    expect((await branch.admin.get("/api/cluster/nodes/unknown")).status).toBe(404);
  });

  it("give a node's last problems to administrators only, redacted", async () => {
    const first = await fixedMaster();
    await slave(first, "branch-poller");
    logger.warn("Something went wrong", { address: "192.0.2.1", token: "placeholder-token" });
    const seen = await until("the problem arrived", async () => (await details(first, "branch-poller")).problems.find((problem) => problem.text.startsWith("Something went wrong")));
    expect(seen).toMatchObject({ level: "warn", text: "Something went wrong · address: 192.0.2.1, token: [redacted]" });
    const viewer = await userAgent(first.app, first.admin);
    const shown = await viewer.agent.get(`/api/cluster/nodes/${idOf(first, "branch-poller")}`);
    expect(shown.status).toBe(200);
    expect(shown.body.problems).toBeNull();
    expect(JSON.stringify(shown.body)).not.toContain("Something went wrong");
    for (let n = 0; n < 30; n += 1) logger.error(`Problem ${n}`);
    expect(recentProblems()).toHaveLength(20);
    expect(recentProblems().at(-1)!.text).toBe("Problem 29");
  });

  it("keep a history over a switch, and drop it with the node", async () => {
    const first = await fixedMaster();
    const second = await haMaster(first);
    await first.app.ctx.cluster.switchOver("admin");
    await inStep(second, first);
    expect((await details(second, "poller2")).history[0]).toMatchObject({ kind: "master", detail: "Switched over from poller1" });
    expect((await details(second, "poller1")).history.find((event) => event.kind === "standby")).toMatchObject({ detail: "Handed over to poller2" });
    second.app.ctx.cluster.removeNode(idOf(second, "poller1"));
    expect(second.app.ctx.db.all("SELECT DISTINCT node_id FROM cluster_events")).toHaveLength(1);
    const { store } = second.app.ctx.cluster;
    const id = idOf(second, "poller2");
    for (let n = 0; n < 250; n += 1) store.event(id, "started", String(n));
    expect(store.events(id)).toHaveLength(200);
    expect(store.events(id)[0]!.detail).toBe("249");
  });

  it("leave out loopback and link-local addresses, and facts nobody can read", () => {
    const each = (address: string, family: "IPv4" | "IPv6", internal = false) => ({ address, family, internal, netmask: "", mac: "", cidr: null, scopeid: 0 }) as never;
    expect(ownAddresses({ lo: [each("127.0.0.1", "IPv4", true)], eth1: [each("2001:db8::5", "IPv6"), each("fe80::1", "IPv6"), each("198.51.100.5", "IPv4")], eth0: [each("192.0.2.5", "IPv4"), each("169.254.1.1", "IPv4")] })).toEqual([
      { name: "eth0", address: "192.0.2.5" },
      { name: "eth1", address: "198.51.100.5" },
      { name: "eth1", address: "2001:db8::5" },
    ]);
    expect([readFacts(""), readFacts("{"), readFacts("{}")]).toEqual([null, null, null]);
  });
});

describe("the connections between the nodes (#315)", () => {
  it("are what the nodes say: working, broken, or unknown, from either master and on a slave", async () => {
    const first = await fixedMaster();
    const second = await haMaster(first);
    const branch = await slave(first, "branch-poller");
    await until("every connection works", () => drawn(first).every((line) => line.endsWith(" up")) && drawn(first).length === 3);
    expect(drawn(first)).toEqual(["branch-poller spare poller2 up", "branch-poller work poller1 up", "poller1 copy poller2 up"]);
    await until("the HA master sees the same", () => drawn(second).join() === ["branch-poller spare poller2 up", "branch-poller work poller1 up", "poller1 copy poller2 up"].join());
    for (const link of (await status(first)).links) expect(link.ms, link.kind).toBeGreaterThan(0);
    const own = (await status(branch)).masters.map(({ name, active, state }) => ({ name, active, state }));
    expect(own).toEqual([{ name: "poller1", active: true, state: "up" }, { name: "poller2", active: false, state: "up" }]);

    // The slave says it cannot reach the HA master, while the master can.
    first.app.ctx.cluster.renameNode(idOf(first, "poller2"), "poller2", "127.0.0.1:1");
    await until("the slave misses the HA master", () => drawn(first).includes("branch-poller spare poller2 down"));
    expect(drawn(first)).toContain("poller1 copy poller2 up");
    expect((await status(branch)).masters[1]).toMatchObject({ state: "down", ms: null });

    await branch.app.ctx.cluster.stop();
    await until("the slave is gone", () => drawn(first).includes("branch-poller work poller1 down"));
    expect(drawn(first)).toContain("branch-poller spare poller2 unknown");
    await second.app.ctx.cluster.stop();
    await until("the HA master is gone", () => drawn(first).includes("poller1 copy poller2 down"));
  });
});
