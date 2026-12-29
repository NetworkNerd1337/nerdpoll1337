// Distributed nodes (#162): the cluster's certificate authority, join tokens,
// the channel between nodes, and each node's role. Every node here is a real
// NerdPoll with its own database, talking TLS on 127.0.0.1.
import { X509Certificate } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer as createHttps } from "node:https";
import { connect as tcpConnect } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { connect } from "node:tls";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { rotateKey } from "../src/cli/rotateKey.js";
import { formatAddress, onlyLocal, parseAddress } from "../src/cluster/address.js";
import { daysLeft, fingerprint, newAuthority, newKeyPair, readNodeCertificate, readPublicKey, signNode } from "../src/cluster/certificates.js";
import { ChannelCallError, ChannelClient } from "../src/cluster/channel.js";
import { loadIdentity, NEW_NODE_FILE, NODE_FILE, removeIdentity, rotateIdentity, saveIdentity } from "../src/cluster/identity.js";
import { readJoinToken, writeJoinToken } from "../src/cluster/joinToken.js";
import { SecretBox } from "../src/security/secretBox.js";
import { makeCertificate } from "./certs.js";
import { closeNodes, joinToken, labNetwork, master, node, restart, slave, status, until } from "./clusterNodes.js";
import { adminCode } from "./helpers.js";

afterEach(closeNodes);

describe("addresses", () => {
  it("reads names, IPv4, and IPv6, with the default port when none is given", () => {
    expect(formatAddress(parseAddress("poller1.example.com")!)).toBe("poller1.example.com:8791");
    expect(formatAddress(parseAddress(" 192.0.2.10:9000 ")!)).toBe("192.0.2.10:9000");
    expect(formatAddress(parseAddress("2001:db8::5")!)).toBe("[2001:db8::5]:8791");
    expect(formatAddress(parseAddress("[2001:db8::5]:9000")!)).toBe("[2001:db8::5]:9000");
  });
  it("refuses what is not an address", () => {
    for (const bad of ["", "https://poller1.example.com", "192.0.2.300", "poller 1", "poller1:port", "poller1:70000", "[poller1]:8791", "a/b"]) expect(parseAddress(bad), bad).toBeNull();
  });
  it("knows an address no other machine can use", () => {
    for (const local of ["localhost", "127.0.0.1", "[::1]:8791", "0.0.0.0"]) expect(onlyLocal(parseAddress(local)!), local).toBe(true);
    expect(onlyLocal(parseAddress("192.0.2.10")!)).toBe(false);
  });
});

describe("certificates", () => {
  it("makes an authority that signs a node's own key, with its role and no private key passed", () => {
    const authority = newAuthority("cluster-a");
    const keys = newKeyPair();
    const ca = new X509Certificate(authority.certificate);
    const cert = new X509Certificate(signNode(authority, "cluster-a", { id: "node-1", role: "slave", publicKeyDer: keys.publicKeyDer }));
    expect(ca.ca).toBe(true);
    expect(cert.ca).toBe(false);
    expect(cert.checkIssued(ca)).toBe(true);
    expect(cert.verify(ca.publicKey)).toBe(true);
    expect(cert.publicKey.export({ type: "spki", format: "der" }).toString("base64")).toBe(keys.publicKeyDer);
    expect(readNodeCertificate(cert)).toEqual({ clusterId: "cluster-a", role: "slave", nodeId: "node-1" });
    expect(readNodeCertificate(ca)).toBeNull();
    expect(daysLeft(cert.toString())).toBeGreaterThan(700);
  });
  it("takes only a P-256 key from a node", () => {
    expect(readPublicKey(newKeyPair().publicKeyDer)).not.toBeNull();
    expect(readPublicKey("AAAA")).toBeNull();
    const other = makeCertificate({ commonName: "x", key: { type: "ed25519" } });
    expect(readPublicKey(new X509Certificate(other.cert).publicKey.export({ type: "spki", format: "der" }).toString("base64"))).toBeNull();
  });
});

describe("join tokens", () => {
  const token = { addresses: ["192.0.2.10:8791"], authority: "A".repeat(43), id: "abc", secret: "B".repeat(43), role: "slave" as const };
  it("survive a round trip, and the line breaks of a paste", () => {
    const text = writeJoinToken(token);
    expect(text).toMatch(/^npj_[A-Za-z0-9_-]+$/);
    expect(readJoinToken(`  ${text.slice(0, 40)}\n${text.slice(40)} `)).toEqual(token);
  });
  it("are refused when cut short or not one", () => {
    const text = writeJoinToken(token);
    for (const bad of ["", "np_abc", text.slice(0, -10), text.slice(4)]) expect(readJoinToken(bad)).toBeNull();
  });
});

describe("a master and its slaves", () => {
  it("says which role it has to anyone, for the sign-in page, and no name", async () => {
    const first = await master();
    const second = await slave(first, "branch-east");
    const [on, off] = [await request(first.app.app).get("/api/health"), await request(second.app.app).get("/api/health")];
    expect([on.body.role, off.body.role]).toEqual(["master", "slave"]);
    expect(JSON.stringify(off.body)).not.toMatch(/branch-east|poller1|Example cluster/);
  });

  it("a new installation is standalone, with no cluster port and no node file", async () => {
    const one = await node();
    expect(await status(one)).toMatchObject({ role: "standalone", cluster: null, node: null, listener: null, master: null, nodes: [], restored: null });
    expect(existsSync(join(one.app.dataDir, NODE_FILE))).toBe(false);
    expect((await one.admin.get("/api/auth/me")).body.node).toEqual({ role: "standalone" });
  });

  it("becomes a master, then a slave joins with a token made in the web interface, and shows online", async () => {
    const first = await node({ signIn: true });
    const made = await first.admin.post("/api/cluster/master").send({ clusterName: "Example cluster", nodeName: "poller1", address: "127.0.0.1:1" });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ role: "master", cluster: { name: "Example cluster" }, node: { name: "poller1" }, listener: { open: true, localOnly: true } });
    await first.admin.put("/api/cluster").send({ clusterName: "Example cluster", address: `127.0.0.1:${made.body.listener.port}` });

    const token = await first.admin.post("/api/cluster/tokens").send({ code: adminCode(first.app) });
    expect(token.status).toBe(201);
    expect((await status(first)).joinTokens).toEqual([{ id: expect.any(String), role: "slave", createdBy: "admin", expiresAt: token.body.expiresAt, replaces: "" }]);
    // Only a hash of the secret is stored, and the audit log has no part of it.
    const secret = readJoinToken(token.body.token)!.secret;
    const kept = JSON.stringify([first.app.ctx.db.all("SELECT * FROM cluster_join_tokens"), first.app.ctx.db.all("SELECT * FROM audit_log")]);
    expect(kept).not.toContain(secret);

    const second = await node();
    const joined = await second.admin.post("/api/cluster/join").send({ token: token.body.token, nodeName: "poller2" });
    expect(joined.status, JSON.stringify(joined.body)).toBe(200);
    expect(joined.body).toMatchObject({ role: "slave", cluster: { name: "Example cluster" }, node: { name: "poller2" }, master: { name: "poller1", reachable: true, removed: false } });
    const seen = await until("the slave is online", async () => (await status(first)).nodes.find((each) => each.name === "poller2" && each.state === "online"));
    expect(seen).toMatchObject({ role: "slave", self: false, ip: "127.0.0.1", version: "0.0.0-test", clockSkewSeconds: null });
    expect((await status(first)).joinTokens).toEqual([]);
    const actions = first.app.ctx.audit.page(0, 50).items.map((entry) => entry.action);
    expect(actions).toEqual(expect.arrayContaining(["cluster.create", "cluster.token_create", "cluster.node_joined"]));
    expect(second.app.ctx.audit.page(0, 50).items.map((entry) => entry.action)).toContain("cluster.join");
  });

  it("a join token works once, and an administrator can withdraw one", async () => {
    const first = await master();
    const token = joinToken(first);
    const second = await node();
    expect((await second.admin.post("/api/cluster/join").send({ token, nodeName: "poller2" })).status).toBe(200);
    const third = await node();
    const again = await third.admin.post("/api/cluster/join").send({ token, nodeName: "poller3" });
    expect(again.status).toBe(409);
    expect(again.body.error).toContain("The join token is not valid");
    expect((await status(third)).role).toBe("standalone");
    expect(first.app.ctx.audit.page(0, 50).items.map((entry) => entry.action)).toContain("cluster.join_failed");

    const withdrawn = joinToken(first);
    const id = readJoinToken(withdrawn)!.id;
    expect((await first.admin.delete(`/api/cluster/tokens/${id}`)).body.joinTokens).toEqual([]);
    expect((await third.admin.post("/api/cluster/join").send({ token: withdrawn, nodeName: "poller3" })).status).toBe(409);
    expect((await first.admin.delete(`/api/cluster/tokens/${id}`)).status).toBe(404);
  });

  it("an expired token is refused", async () => {
    const first = await master();
    const token = joinToken(first);
    first.app.ctx.db.run("UPDATE cluster_join_tokens SET expires_at = ?", [new Date(Date.now() - 1000).toISOString()]);
    const second = await node();
    expect((await second.admin.post("/api/cluster/join").send({ token, nodeName: "poller2" })).status).toBe(409);
  });

  it("making a join token needs a current two-factor code", async () => {
    const first = await master({ signIn: true });
    const res = await first.admin.post("/api/cluster/tokens").send({ code: "000000" });
    expect(res.status).toBe(400);
    expect((await status(first)).joinTokens).toEqual([]);
  });

  it("a node of another version is told so and keeps its token", async () => {
    const first = await master();
    const token = joinToken(first);
    const second = await node({ version: "0.0.1-test" });
    const res = await second.admin.post("/api/cluster/join").send({ token, nodeName: "poller2" });
    expect(res.status).toBe(409);
    expect(res.body.error).toContain("The master runs NerdPoll 0.0.0-test and this node runs 0.0.1-test");
    expect((await status(first)).joinTokens).toHaveLength(1);
  });

  it("a slave upgraded on its own shows as another version", async () => {
    const first = await master();
    const second = await slave(first);
    second.app.ctx.config.version = "0.0.1-test";
    expect(await until("the version shows", async () => (await status(first)).nodes.find((each) => each.state === "version"))).toMatchObject({ name: "poller2", version: "0.0.1-test" });
  });

  it("a slave whose clock is off shows by how much", async () => {
    const first = await master();
    const second = await slave(first);
    const identity = loadIdentity(second.app.dataDir, second.app.ctx.box)!;
    await second.app.ctx.cluster.stop();
    const client = new ChannelClient(identity);
    await client.call(parseAddress(identity.masters[0]!.address)!, "heartbeat", { version: "0.0.0-test", time: new Date(Date.now() + 300_000).toISOString() }, { timeoutMs: 3000 });
    client.close();
    expect((await status(first)).nodes.find((each) => each.name === "poller2")!.clockSkewSeconds).toBeGreaterThan(295);
  });

  it("two nodes with one name get different ones, and a rename reaches the node", async () => {
    const first = await master();
    await slave(first, "poller2");
    const third = await slave(first, "poller2");
    expect((await status(third)).node!.name).toBe("poller2-2");
    const id = (await status(third)).node!.id;
    expect((await first.admin.patch(`/api/cluster/nodes/${id}`).send({ name: "poller2" })).status).toBe(409);
    expect((await first.admin.patch(`/api/cluster/nodes/${id}`).send({ name: "poller3" })).status).toBe(200);
    await until("the new name arrives", async () => (await status(third)).node!.name === "poller3");
    expect((await first.admin.patch("/api/cluster/nodes/nobody").send({ name: "x" })).status).toBe(404);
  });

  it("a node that stops shows offline after three missed heartbeats, and online again when it is back", async () => {
    const first = await master();
    const second = await slave(first);
    await until("online", async () => (await status(first)).nodes.some((each) => each.name === "poller2" && each.state === "online"));
    await second.app.ctx.cluster.stop();
    await until("offline", async () => (await status(first)).nodes.some((each) => each.name === "poller2" && each.state === "offline"));
    await restart(second);
    expect(second.app.ctx.cluster.role).toBe("slave");
    await until("online again", async () => (await status(first)).nodes.some((each) => each.name === "poller2" && each.state === "online"));
  });

  it("a slave says so when the master stops, and finds it again", async () => {
    const first = await master();
    const second = await slave(first);
    const port = (await status(first)).listener!.port;
    await first.app.ctx.cluster.stop();
    // The first try after the stop can still find its connection closed under it.
    await until("the master is unreachable, and why", async () => {
      const now = (await status(second)).master!;
      return !now.reachable && now.error === `127.0.0.1:${port} did not answer: nothing listens there.`;
    });
    first.app.ctx.config.clusterPort = port;
    await restart(first);
    await until("the master answers again", async () => (await status(second)).master!.reachable);
  });

  it("a master stops at once, with a connection still in its handshake", async () => {
    const first = await master();
    const socket = tcpConnect((await status(first)).listener!.port, "127.0.0.1");
    const closed = new Promise((resolve) => socket.on("close", resolve).on("error", () => undefined));
    await new Promise((resolve) => socket.once("connect", resolve));
    await new Promise((resolve) => setTimeout(resolve, 50));
    const from = Date.now();
    await first.app.ctx.cluster.stop();
    await closed;
    expect(Date.now() - from).toBeLessThan(2_000);
  });

  it("a removed node is shut out at once, takes no more work, and can leave", async () => {
    const first = await master();
    const second = await slave(first);
    const id = (await status(second)).node!.id;
    expect((await first.admin.delete(`/api/cluster/nodes/${id}`)).body.nodes.map((each: { name: string }) => each.name)).toEqual(["poller1"]);
    await until("the node learns it was removed", async () => (await status(second)).master!.removed);
    expect((await first.admin.delete(`/api/cluster/nodes/${id}`)).status).toBe(404);
    // Its certificate is still signed by the authority, and still refused.
    const identity = loadIdentity(second.app.dataDir, second.app.ctx.box)!;
    const client = new ChannelClient(identity);
    await expect(client.call(parseAddress(identity.masters[0]!.address)!, "heartbeat", {}, { timeoutMs: 3000 })).rejects.toMatchObject({ kind: "refused", code: "removed" });
    client.close();
    const left = await second.admin.post("/api/cluster/leave").send({});
    expect(left.body).toMatchObject({ role: "standalone", note: "" });
    expect(existsSync(join(second.app.dataDir, NODE_FILE))).toBe(false);
  });

  it("another machine takes a slave's place: the same name and networks, and the old one is shut out", async () => {
    const first = await master({ signIn: true });
    const old = await slave(first, "branch-east");
    const { id } = (await status(old)).node!;
    const network = await labNetwork(first);
    expect((await first.admin.put(`/api/networks/${network}`).send({ name: "Lab", targets: "192.0.2.0/30", snmpCredentialIds: [1], pollNodes: [id] })).status).toBe(200);
    const made = await first.admin.post("/api/cluster/tokens").send({ code: adminCode(first.app), replaces: id });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect((await status(first)).joinTokens).toMatchObject([{ role: "slave", replaces: "branch-east" }]);
    // The token alone changes nothing.
    expect((await status(old)).master).toMatchObject({ reachable: true, removed: false });

    const fresh = await node();
    const joined = await fresh.admin.post("/api/cluster/join").send({ token: made.body.token, nodeName: "new-hardware" });
    expect(joined.status, JSON.stringify(joined.body)).toBe(200);
    expect(joined.body.node).toEqual({ id, name: "branch-east" });
    await until("the old machine learns it", async () => (await status(old)).master!.removed);
    const now = await status(first);
    expect(now.nodes.map((each) => [each.name, each.state, each.networks.map(({ name }) => name)])).toEqual([["poller1", "online", []], ["branch-east", "online", ["Lab"]]]);
    expect(now.joinTokens).toEqual([]);
    expect((await status(fresh)).master).toMatchObject({ reachable: true, removed: false });
    expect(first.app.ctx.audit.page(0, 5).items.find((each) => each.action === "cluster.node_replaced")).toMatchObject({ target: "branch-east" });
    // Once more with the same token: it is used.
    const third = await node();
    expect((await third.admin.post("/api/cluster/join").send({ token: made.body.token, nodeName: "again" })).body.error).toContain("it was used");
  });

  it("only a slave of the cluster is replaced, and removing it withdraws the token", async () => {
    const first = await master();
    const second = await slave(first);
    const { id } = (await status(second)).node!;
    const { cluster } = first.app.ctx;
    expect(() => cluster.createJoinToken("slave", "admin", "nothere")).toThrow("Node not found.");
    expect(() => cluster.createJoinToken("slave", "admin", cluster.status().node!.id)).toThrow("Only a slave can be replaced.");
    const { token } = cluster.createJoinToken("slave", "admin", id);
    expect((await first.admin.delete(`/api/cluster/nodes/${id}`)).body.joinTokens).toEqual([]);
    const third = await node();
    expect((await third.admin.post("/api/cluster/join").send({ token, nodeName: "late" })).status).toBeGreaterThanOrEqual(400);
    expect((await status(first)).nodes).toHaveLength(1);
  });

  it("a slave that leaves is gone from the master's list; when the master is down it says to remove it there", async () => {
    const first = await master();
    const second = await slave(first, "poller2");
    const third = await slave(first, "poller3");
    expect((await second.admin.post("/api/cluster/leave").send({})).body).toMatchObject({ role: "standalone", note: "" });
    expect((await status(first)).nodes.map((each) => each.name)).toEqual(["poller1", "poller3"]);
    await first.app.ctx.cluster.stop();
    expect((await third.admin.post("/api/cluster/leave").send({})).body.note).toBe("The master did not answer, so it still lists poller3. Remove it there.");
  });

  it("the cluster ends only when the master is the last node", async () => {
    const first = await master();
    const second = await slave(first);
    const early = await first.admin.post("/api/cluster/leave").send({});
    expect(early.status).toBe(409);
    expect(early.body.error).toContain("Remove the other node first");
    const self = (await status(first)).node!.id;
    expect((await first.admin.delete(`/api/cluster/nodes/${self}`)).status).toBe(409);
    await second.admin.post("/api/cluster/leave").send({});
    expect((await first.admin.post("/api/cluster/leave").send({})).body.role).toBe("standalone");
    expect(first.app.ctx.cluster.store.cluster()).toBeUndefined();
    expect((await first.admin.post("/api/cluster/leave").send({})).status).toBe(409);
  });

  it("a slave refuses changes and scans, and keeps its own sign-ins and accounts", async () => {
    const first = await master();
    const second = await node();
    const network = await labNetwork(second);
    expect((await second.admin.post("/api/cluster/join").send({ token: joinToken(first), nodeName: "poller2" })).status).toBe(200);
    for (const res of [
      await second.admin.post("/api/networks").send({ name: "Other", targets: "192.0.2.0/30" }),
      await second.admin.post(`/api/networks/${network}/scan`).send({}),
      await second.admin.put("/api/settings").send({ allowUserScans: true }),
    ]) {
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: "not_master", error: "This node is a slave of poller1, so nothing is changed or scanned from here. Do it on the master." });
    }
    expect((await request(second.app.app).post("/api/networks").send({})).status).toBe(401);
    expect((await second.admin.get("/api/networks")).status).toBe(200);
    expect((await second.admin.post("/api/users").send({ username: "viewer1", firstName: "V", lastName: "One", role: "user" })).status).toBeLessThan(500);
    // Back on its own, it works as before.
    await second.admin.post("/api/cluster/leave").send({});
    expect((await second.admin.put("/api/settings").send({ allowUserScans: true })).status).toBe(200);
  });

  it("a node with a scan queued or running does not join until it ends", async () => {
    const first = await master();
    const second = await node();
    const network = await labNetwork(second);
    const run = second.app.ctx.scans.create(network, "manual", "admin");
    const token = joinToken(first);
    const res = await second.admin.post("/api/cluster/join").send({ token, nodeName: "poller2" });
    expect(res.status).toBe(409);
    expect(res.body.error).toContain("A scan is queued or running here");
    second.app.ctx.db.run("UPDATE scan_runs SET status = 'cancelled' WHERE id = ?", [run.id]);
    expect((await second.admin.post("/api/cluster/join").send({ token, nodeName: "poller2" })).status).toBe(200);
  });

  it("says what is wrong when the port is taken or nothing answers, and changes nothing", async () => {
    const first = await master();
    const port = (await status(first)).listener!.port;
    const second = await node();
    second.app.ctx.config.clusterPort = port;
    const taken = await second.admin.post("/api/cluster/master").send({ clusterName: "Other", nodeName: "poller9", address: "192.0.2.9" });
    expect(taken.status).toBe(409);
    expect(taken.body.error).toBe(`The cluster port did not open: another program already uses port ${port}. Set NERDPOLL_CLUSTER_PORT to a free one.`);
    expect(await status(second)).toMatchObject({ role: "standalone", restored: null });
    expect((await second.admin.post("/api/cluster/master").send({ clusterName: "Other", nodeName: "poller9", address: "https://192.0.2.9" })).status).toBe(400);
    expect((await second.admin.post("/api/cluster/join").send({ token: "np_nonsense", nodeName: "x" })).body.error).toContain("This is not a join token");
    const token = joinToken(first);
    await first.app.ctx.cluster.stop();
    const down = await second.admin.post("/api/cluster/join").send({ token, nodeName: "poller9" });
    expect(down.status).toBe(502);
    expect(down.body.error).toBe(`127.0.0.1:${port} did not answer: nothing listens there.`);
  });
});

describe("the channel", () => {
  it("a joining node sends nothing to a server that is not the token's cluster", async () => {
    const seen: string[] = [];
    const fakeCa = makeCertificate({ commonName: "Impostor CA", isCa: true });
    const fake = makeCertificate({ commonName: "impostor", issuer: fakeCa });
    const impostor = createHttps({ key: fake.key, cert: fake.cert + fakeCa.cert }, (req, res) => {
      seen.push(req.url ?? "");
      res.end("{}");
    });
    await new Promise<void>((resolve) => impostor.listen(0, "127.0.0.1", resolve));
    const port = (impostor.address() as { port: number }).port;
    const first = await master();
    const token = readJoinToken(joinToken(first))!;
    const second = await node();
    const res = await second.admin.post("/api/cluster/join").send({ token: writeJoinToken({ ...token, addresses: [`127.0.0.1:${port}`] }), nodeName: "poller2" });
    expect(res.status).toBe(502);
    expect(res.body.error).toContain("it is not the cluster this token is for");
    expect(seen).toEqual([]);
    impostor.closeAllConnections();
    await new Promise((resolve) => impostor.close(resolve));
  });

  it("serves TLS 1.3 only, and answers nothing useful to a caller without a certificate or with another authority's", async () => {
    const first = await master();
    const port = (await status(first)).listener!.port;
    await expect(
      new Promise((resolve, reject) => {
        const socket = connect({ host: "127.0.0.1", port, maxVersion: "TLSv1.2" }, () => resolve("connected"));
        socket.on("error", reject);
      }),
      // Refused for its version, before any certificate is looked at.
    ).rejects.toMatchObject({ code: "ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION" });
    const identity = loadIdentity(first.app.dataDir, first.app.ctx.box)!;
    const other = newAuthority(identity.clusterId);
    const keys = newKeyPair();
    const certificate = signNode(other, identity.clusterId, { id: identity.nodeId, role: "master", publicKeyDer: keys.publicKeyDer });
    const client = new ChannelClient({ certificate, authority: identity.authority, privateKeyPem: keys.privateKeyPem, clusterId: identity.clusterId });
    await expect(client.call(parseAddress(`127.0.0.1:${port}`)!, "heartbeat", {}, { timeoutMs: 3000 })).rejects.toBeInstanceOf(ChannelCallError);
    client.close();
  });

  it("a slave's certificate cannot pass for a master's", async () => {
    const first = await master();
    const second = await slave(first);
    const own = loadIdentity(second.app.dataDir, second.app.ctx.box)!;
    const server = createHttps({ key: own.privateKeyPem, cert: own.certificate + own.authority }, (_req, res) => res.end("{}"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const client = new ChannelClient(own);
    await expect(client.call({ host: "127.0.0.1", port: (server.address() as { port: number }).port }, "heartbeat", {}, { timeoutMs: 3000 })).rejects.toMatchObject({ kind: "untrusted" });
    client.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  it("a node's certificate is renewed over the key it has, and only that key", async () => {
    const first = await master();
    const second = await slave(first);
    const identity = loadIdentity(second.app.dataDir, second.app.ctx.box)!;
    const address = parseAddress(identity.masters[0]!.address)!;
    const client = new ChannelClient(identity);
    const { certificate } = await client.call<{ certificate: string }>(address, "renew", { publicKey: identity.publicKeyDer }, { timeoutMs: 3000 });
    expect(new X509Certificate(certificate).verify(new X509Certificate(identity.authority).publicKey)).toBe(true);
    expect(fingerprint(new X509Certificate(certificate).raw)).not.toBe(fingerprint(new X509Certificate(identity.certificate).raw));
    client.renew({ ...identity, certificate });
    await client.call(address, "heartbeat", { version: "0.0.0-test", time: new Date().toISOString() }, { timeoutMs: 3000 });
    await expect(client.call(address, "renew", { publicKey: newKeyPair().publicKeyDer }, { timeoutMs: 3000 })).rejects.toMatchObject({ code: "invalid" });
    client.close();
  });
});

describe("joining without a browser", () => {
  it("NERDPOLL_JOIN joins at start, keeps trying while the master is down, and is not used twice", async () => {
    const first = await master();
    const port = (await status(first)).listener!.port;
    const token = joinToken(first);
    await first.app.ctx.cluster.stop();
    const second = await node({ env: { NERDPOLL_JOIN: token, NERDPOLL_NODE_NAME: "branch-poller" } });
    await second.app.ctx.cluster.start();
    expect(await until("it says why it waits", async () => (await status(second)).joining?.error)).toContain("nothing listens there");
    first.app.ctx.config.clusterPort = port;
    await restart(first);
    await until("it joined", async () => (await status(second)).role === "slave");
    expect(await status(second)).toMatchObject({ node: { name: "branch-poller" }, joining: null });
    // Restarted with the same variable, it is still the same node.
    const id = (await status(second)).node!.id;
    await restart(second);
    expect((await status(second)).node!.id).toBe(id);
    // Removed, then started with a new token: it joins again.
    await first.admin.delete(`/api/cluster/nodes/${id}`);
    await until("removed", async () => (await status(second)).master?.removed);
    second.app.ctx.config.joinToken = joinToken(first);
    await restart(second);
    await until("it joined again", async () => (await status(second)).role === "slave" && !(await status(second)).master!.removed);
    expect((await status(second)).node!.id).not.toBe(id);
  });

  it("a refused token leaves the node standalone and says why", async () => {
    const first = await master();
    const token = joinToken(first);
    first.app.ctx.db.run("DELETE FROM cluster_join_tokens");
    const second = await node({ env: { NERDPOLL_JOIN: token } });
    await second.app.ctx.cluster.start();
    expect((await until("refused", async () => (await status(second)).joining?.error)) as string).toContain("The join token is not valid");
    expect((await status(second)).role).toBe("standalone");
  });
});

describe("what a node keeps", () => {
  it("node.json is private, and its key is encrypted", async () => {
    const first = await master();
    const file = join(first.app.dataDir, NODE_FILE);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const text = readFileSync(file, "utf8");
    expect(text).not.toContain("PRIVATE KEY");
    expect(first.app.ctx.db.get<{ ca_key_enc: string }>("SELECT ca_key_enc FROM cluster")!.ca_key_enc).toMatch(/^v1:/);
    // Nothing the API answers holds a key.
    expect(JSON.stringify(await status(first))).not.toMatch(/PRIVATE KEY|CERTIFICATE|v1:/);
  });

  it("rotate-key re-encrypts node.json, and a rotation cut off before it finishes is finished at the next start", async () => {
    const first = await master();
    const { dataDir } = first.app;
    const oldKey = Buffer.alloc(32, 7);
    const newKey = Buffer.alloc(32, 8);
    const before = loadIdentity(dataDir, new SecretBox(oldKey))!;
    // Cut off after the database committed: node.json is still under the old key.
    rotateIdentity(dataDir, new SecretBox(oldKey), new SecretBox(newKey));
    expect(loadIdentity(dataDir, new SecretBox(newKey))).toEqual(before);
    expect(existsSync(join(dataDir, NEW_NODE_FILE))).toBe(false);
    // Whole: back to the old key through the command itself is a rotation like any other.
    rotateIdentity(dataDir, new SecretBox(newKey), new SecretBox(oldKey))!.finish();
    const lines: string[] = [];
    expect(rotateKey({ dataDir, secretKey: oldKey.toString("hex"), newSecretKey: newKey.toString("hex"), say: (line) => lines.push(line) }), lines.join("\n")).toBe(0);
    expect(loadIdentity(dataDir, new SecretBox(newKey))).toEqual(before);
    expect(() => loadIdentity(dataDir, new SecretBox(oldKey))).toThrow("was saved with another secret key");
    writeFileSync(join(dataDir, NODE_FILE), "{");
    expect(() => loadIdentity(dataDir, new SecretBox(newKey))).toThrow("is damaged");
  });

  it("a master restored from a backup takes its cluster up again, and the slaves come back to it", async () => {
    const first = await master();
    const second = await slave(first);
    const port = (await status(first)).listener!.port;
    await first.app.ctx.cluster.stop();
    // A backup holds the database, not node.json.
    removeIdentity(first.app.dataDir);
    first.app.ctx.config.clusterPort = port;
    await restart(first);
    expect(await status(first)).toMatchObject({ role: "standalone", restored: { name: "Example cluster", slaves: 1 } });
    const res = await first.admin.post("/api/cluster/master").send({ clusterName: "Example cluster", nodeName: "poller1", address: `127.0.0.1:${port}` });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    await until("the slave is back", async () => (await status(first)).nodes.some((each) => each.name === "poller2" && each.state === "online"));
    await until("the slave knows the new master", async () => (await status(second)).master!.reachable);
  });

  // One takeover since the backup gives the restored master the very epoch the slaves know; more leave it below.
  it.each([1, 3])("so does one restored from before %i takeover(s): the slaves follow another master, and still come back", async (takeovers) => {
    const first = await master();
    const second = await slave(first);
    const port = (await status(first)).listener!.port;
    await second.app.ctx.cluster.stop();
    // As after takeovers: it works for another master, which is gone as well.
    const known = loadIdentity(second.app.dataDir, second.app.ctx.box)!;
    const gone = { id: "gone", name: "poller9", address: "127.0.0.1:1" };
    saveIdentity(second.app.dataDir, second.app.ctx.box, { ...known, epoch: known.epoch + takeovers, masters: [gone, ...known.masters] });
    await restart(second);
    await first.app.ctx.cluster.stop();
    removeIdentity(first.app.dataDir);
    first.app.ctx.config.clusterPort = port;
    await restart(first);
    expect((await first.admin.post("/api/cluster/master").send({ clusterName: "Example cluster", nodeName: "poller1", address: `127.0.0.1:${port}` })).status).toBe(201);
    await until("the slave follows it", async () => (await status(second)).master!.reachable);
    expect((await status(first)).nodes.find((each) => each.name === "poller2")!.state).toBe("online");
    expect((await status(second)).master!.name).toBe("poller1");
    expect(first.app.ctx.cluster.store.cluster()!.epoch).toBeGreaterThan(known.epoch + takeovers);
  });

  it("does not believe a node that claims a takeover no cluster could have seen", async () => {
    const first = await master();
    const second = await slave(first);
    await until("online", async () => (await status(second)).master!.reachable);
    const epoch = () => first.app.ctx.cluster.store.cluster()!.epoch;
    const before = epoch();
    await second.app.ctx.cluster.stop();
    saveIdentity(second.app.dataDir, second.app.ctx.box, { ...loadIdentity(second.app.dataDir, second.app.ctx.box)!, epoch: 900_000_000 });
    await restart(second);
    await until("it called", async () => (await status(second)).master!.error !== "");
    expect(epoch()).toBe(before);
  });

  // GitHub's runners have IPv6; a machine without it cannot say anything about this.
  it.runIf(Object.values(networkInterfaces()).some((each) => each?.some(({ address }) => address === "::1")))("nodes find each other over IPv6", async () => {
    const first = await node();
    first.app.ctx.config.clusterHost = "::1";
    const made = await first.admin.post("/api/cluster/master").send({ clusterName: "Example cluster", nodeName: "poller1", address: "[2001:db8::1]:1" });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const { port } = made.body.listener;
    expect((await first.admin.put("/api/cluster").send({ clusterName: "Example cluster", address: `[::1]:${port}` })).body.listener.address).toBe(`[::1]:${port}`);
    const second = await slave(first);
    await until("connected", async () => (await status(second)).master!.reachable);
    expect((await status(first)).nodes.map(({ state, ip }) => [state, ip])).toEqual([["online", ""], ["online", "::1"]]);
  });
});
