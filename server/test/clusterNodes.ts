// Nodes for the cluster suites (#161): each is a real NerdPoll with its own
// database, and they talk TLS on 127.0.0.1.
import { createServer, type AddressInfo } from "node:net";
import request from "supertest";
import { expect } from "vitest";
import type { ClusterStatus, ClusterTimings } from "../src/cluster/service.js";
import { SESSION_COOKIE } from "../src/security/sessions.js";
import { adminAgent, makeTestApp, type TestApp } from "./helpers.js";

export const FAST: ClusterTimings = { heartbeatMs: 40, offlineMs: 300, callMs: 3_000, retryMs: 60, takeoverMs: 400, cutMs: 20 };

const open: TestApp[] = [];
/** For afterEach: stop every node a test started. */
export async function closeNodes(): Promise<void> {
  for (const each of open.splice(0).reverse()) await each.close();
}

export type Agent = Awaited<ReturnType<typeof adminAgent>>;
export type Node = { app: TestApp; admin: Agent };

/** An administrator signed in with a session made here, not at the sign-in page: these suites start many nodes. */
export function signedIn(app: TestApp): Agent {
  app.ctx.db.run("UPDATE users SET must_change_password = 0, mfa_enabled = 1 WHERE username = 'admin'");
  const { token } = app.ctx.sessions.create(app.ctx.users.byUsername("admin")!.id, "session", "127.0.0.1", "test");
  return request.agent(app.app).set("Cookie", `${SESSION_COOKIE}=${token}`) as unknown as Agent;
}

/** Stop as NerdPoll stops, then start again on the same data. */
export async function restart(each: Node): Promise<void> {
  await each.app.restart();
  each.admin = signedIn(each.app);
  await each.app.ctx.cluster.start();
}

export async function node(options: Parameters<typeof makeTestApp>[0] & { signIn?: boolean } = {}): Promise<Node> {
  const app = await makeTestApp({ clusterTimings: FAST, ...options });
  // Port 0: the system picks a free one.
  app.ctx.config.clusterPort = 0;
  app.ctx.config.clusterHost = "127.0.0.1";
  open.push(app);
  return { app, admin: options.signIn ? await adminAgent(app) : signedIn(app) };
}

export async function until<T>(what: string, check: () => T | Promise<T>, ms = 5_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value as NonNullable<T>;
    if (Date.now() > end) throw new Error(`Timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

export const status = async (each: Node): Promise<ClusterStatus> => (await each.admin.get("/api/cluster")).body as ClusterStatus;

/** A master on a port of its own, with its real address known to the cluster. */
export async function master(options: Parameters<typeof node>[0] = {}): Promise<Node> {
  const made = await node(options);
  const res = await made.admin.post("/api/cluster/master").send({ clusterName: "Example cluster", nodeName: "poller1", address: "127.0.0.1:1" });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const saved = await made.admin.put("/api/cluster").send({ clusterName: "Example cluster", address: `127.0.0.1:${res.body.listener.port}` });
  expect(saved.status).toBe(200);
  return made;
}

export async function labNetwork(each: Node): Promise<number> {
  const credential = await each.admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: "placeholder-community" } });
  const made = await each.admin.post("/api/networks").send({ name: "Lab", targets: "192.0.2.0/30", snmpCredentialIds: [credential.body.credential.id] });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  return made.body.network.id as number;
}

/** Each code works once, so tokens after the first are made at the service. */
export const joinToken = (each: Node, role: "slave" | "master" = "slave") => each.app.ctx.cluster.createJoinToken(role, "admin").token;

export async function slave(of: Node, name = "poller2", options: Parameters<typeof node>[0] = {}): Promise<Node> {
  const made = await node(options);
  const res = await made.admin.post("/api/cluster/join").send({ token: joinToken(of), nodeName: name });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return made;
}

export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/** An agent with a session made here, for a user this node already has. */
export function sessionOn(each: Node, username = "admin"): Agent {
  const { token } = each.app.ctx.sessions.create(each.app.ctx.users.byUsername(username)!.id, "session", "127.0.0.1", "test");
  return request.agent(each.app.app).set("Cookie", `${SESSION_COOKIE}=${token}`) as unknown as Agent;
}

/** A master on a port it keeps over a restart. */
export async function fixedMaster(options: Parameters<typeof node>[0] = {}): Promise<Node> {
  const made = await node(options);
  made.app.ctx.config.clusterPort = await freePort();
  const res = await made.admin.post("/api/cluster/master").send({ clusterName: "Example cluster", nodeName: "poller1", address: `127.0.0.1:${made.app.ctx.config.clusterPort}` });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return made;
}

/** An HA master that has its first copy, with an administrator of the cluster signed in to it. */
export async function haMaster(of: Node, name = "poller2", options: Parameters<typeof node>[0] = {}): Promise<Node> {
  const made = await node(options);
  made.app.ctx.config.clusterPort = await freePort();
  const res = await made.admin.post("/api/cluster/join").send({ token: joinToken(of, "master"), nodeName: name, address: `127.0.0.1:${made.app.ctx.config.clusterPort}` });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(res.body.role).toBe("standby");
  await inStep(of, made);
  made.admin = sessionOn(made);
  return made;
}

/** Wait until the HA master has everything the master has now. */
export async function inStep(of: Node, standby: Node): Promise<void> {
  await until("the HA master is in step", () => of.app.ctx.cluster.status().ha?.copy === "in_step" && standby.app.ctx.cluster.status().ha?.copy === "in_step");
  of.app.ctx.audit.record(null, "test.mark", String((marks += 1)));
  await until("the last change arrived", () => standby.app.ctx.audit.page(0, 1).items[0]?.target === String(marks));
}
let marks = 0;
