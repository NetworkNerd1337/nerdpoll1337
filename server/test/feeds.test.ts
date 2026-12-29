// HTTP feeds (#73): after a scan, NerdPoll posts each network's topology
// document (#72) to a feed an administrator set up. These tests post to a
// receiver on 127.0.0.1 and check the body, the signature, gzip, retries,
// the delivery log, the webhook event and metrics, and that the API never
// shows a feed's address or secret.
import { createHmac } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { Database } from "../src/db/database.js";
import { MIGRATIONS } from "../src/db/migrations.js";
import { RETRY_MINUTES } from "../src/delivery/send.js";
import { GZIP_OVER_BYTES } from "../src/consumers/feeds.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type FakeAgent, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
const servers: Server[] = [];

afterEach(async () => {
  await test?.close();
  test = undefined;
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

const COMMUNITY = "placeholder-community";
const SECRET = "placeholder-feed-signing-secret";
/** A path that stands for a secret part of the address. */
const SECRET_PATH = "/feed/ok/placeholderfeedpath";
const SW1 = "192.0.2.71";
const SW2 = "192.0.2.72";
const SW3 = "198.51.100.73";

type Received = { path: string; headers: IncomingHttpHeaders; raw: Buffer; text: string };

/** A local receiver. /feed/ok… and /hook/ok… answer 204, /feed/fail 500, /feed/auth 401; anything else 404. */
async function receiver(): Promise<{ url: string; received: Received[] }> {
  const received: Received[] = [];
  const server = createServer((req, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const path = req.url ?? "";
      const raw = Buffer.concat(chunks);
      const text = req.headers["content-encoding"] === "gzip" ? gunzipSync(raw).toString("utf8") : raw.toString("utf8");
      received.push({ path, headers: req.headers, raw, text });
      if (path.startsWith("/feed/ok") || path.startsWith("/hook/ok")) res.writeHead(204).end();
      else if (path === "/feed/fail") res.writeHead(500).end("boom");
      else if (path === "/feed/auth") res.writeHead(401).end();
      else res.writeHead(404).end();
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, received };
}

const device = (name: string, ip: string, neighbor?: { name: string; ip: string }): FakeAgent =>
  syntheticDevice({
    sysName: name,
    sysObjectId: "1.3.6.1.4.1.30065.1.3011.7050.3741.48",
    sysDescr: "Arista Networks EOS version 4.30.1F running on an Arista Networks DCS-7050SX3-48YC8",
    community: COMMUNITY,
    interfaces: [{ ifIndex: 1, name: "Management1", ip }],
    lldp: neighbor ? [{ localPort: 1, remoteName: neighbor.name, remotePort: "Management1", remoteIp: neighbor.ip }] : [],
  });

const labAgents = (): Record<string, FakeAgent> => ({
  [SW1]: device("sw71.example.com", SW1, { name: "sw72.example.com", ip: SW2 }),
  [SW2]: device("sw72.example.com", SW2),
  [SW3]: device("sw73.example.com", SW3),
});

async function setup() {
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory(labAgents()) });
  const admin = await adminAgent(test);
  const credential = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } });
  const network = async (name: string, targets: string) =>
    (await admin.post("/api/networks").send({ name, targets, snmpTimeoutMs: 250, snmpCredentialIds: [credential.body.credential.id] })).body.network.id as number;
  const core = await network("Core", `${SW1}\n${SW2}`);
  const branch = await network("Branch", SW3);
  return { admin, core, branch };
}

type Admin = Awaited<ReturnType<typeof setup>>["admin"];

const feedBody = (url: string, fields: Record<string, unknown> = {}) => ({ name: "Inventory", url, allowHttp: true, ...fields });

async function createFeed(admin: Admin, url: string, fields: Record<string, unknown> = {}): Promise<number> {
  const created = await admin.post("/api/feeds").send(feedBody(url, fields));
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.feed.id as number;
}

/** Scan, then wait for the feeds and webhooks it set off. */
async function scan(admin: Admin, networkId: number): Promise<string> {
  const started = await admin.post(`/api/networks/${networkId}/scan`).send();
  expect(started.status, JSON.stringify(started.body)).toBe(202);
  await test!.ctx.discovery.idle();
  await test!.ctx.feeds.idle();
  await test!.ctx.webhooks.idle();
  return (await admin.get(`/api/scans/${started.body.run.id}`)).body.run.status as string;
}

/** Check X-NerdPoll-Signature against the JSON text, after decompression. */
function signedBy(secret: string, item: Received): boolean {
  const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(String(item.headers["x-nerdpoll-signature"] ?? ""));
  if (!match) return false;
  return createHmac("sha256", secret).update(`${match[1]}.${item.text}`).digest("hex") === match[2];
}

/** A topology without its generatedAt, which differs between two builds. */
const withoutTime = (text: string) => {
  const { generatedAt: _generatedAt, ...rest } = JSON.parse(text) as Record<string, unknown>;
  return rest;
};

describe("HTTP feeds", () => {
  it("stores the address and secret encrypted and never returns them", async () => {
    const { admin } = await setup();
    const sink = await receiver();
    const id = await createFeed(admin, `${sink.url}${SECRET_PATH}`, { secret: SECRET });

    const list = await admin.get("/api/feeds");
    expect(list.status).toBe(200);
    expect(list.body.items).toEqual([
      {
        id,
        name: "Inventory",
        urlOrigin: sink.url,
        hasSecret: true,
        allNetworks: true,
        networkIds: [],
        allowHttp: true,
        enabled: true,
        sendAfterScans: true,
        omitStale: false,
        lastDeliveryAt: null,
        lastDeliveryStatus: "",
        lastDeliveryMessage: "",
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
      },
    ]);
    const text = JSON.stringify(list.body);
    expect(text).not.toContain("placeholderfeedpath");
    expect(text).not.toContain(SECRET);

    const row = test!.ctx.db.get<Record<string, unknown>>("SELECT * FROM feeds WHERE id = ?", [id])!;
    expect(String(row.url_enc)).not.toContain("placeholderfeedpath");
    expect(String(row.secret_enc)).not.toContain(SECRET);
    expect(test!.ctx.box.decrypt(String(row.url_enc), `feeds:${id}:url`)).toBe(`${sink.url}${SECRET_PATH}`);
    expect(test!.ctx.box.decrypt(String(row.secret_enc), `feeds:${id}:secret`)).toBe(SECRET);
    const audit = await admin.get("/api/audit?search=feed");
    expect(JSON.stringify(audit.body)).not.toContain("placeholderfeedpath");
    expect(audit.body.items[0]).toEqual(expect.objectContaining({ action: "feed.create", target: "Inventory", detail: sink.url }));
  });

  it("checks the address, the name, and the networks", async () => {
    const { admin, core } = await setup();
    const bad = async (fields: Record<string, unknown>) => {
      const response = await admin.post("/api/feeds").send({ ...feedBody("https://inventory.example.com/nerdpoll"), ...fields });
      expect(response.status, JSON.stringify(response.body)).toBeGreaterThanOrEqual(400);
      return `${response.status} ${response.body.error as string}`;
    };
    expect(await bad({ url: "" })).toBe("400 url: Enter the address to send to.");
    expect(await bad({ url: "inventory.example.com/x" })).toBe("400 url: Enter a full address, such as https://inventory.example.com/nerdpoll");
    expect(await bad({ url: "ftp://inventory.example.com/x" })).toBe("400 url: Use an https:// address.");
    expect(await bad({ url: "http://inventory.example.com/x", allowHttp: false })).toBe("400 url: Use an https:// address, or turn on Allow plain HTTP for this feed.");
    expect(await bad({ url: "https://user:pass@inventory.example.com/x" })).toMatch(/^400 url: Put no user name or password/);
    expect(await bad({ allNetworks: false, networkIds: [] })).toBe("400 networkIds: Choose at least one network, or send every network.");
    expect(await bad({ allNetworks: false, networkIds: [999] })).toBe("400 networkIds: Network 999 does not exist.");
    expect(await bad({ extra: true })).toMatch(/^400 /);

    await createFeed(admin, "https://inventory.example.com/nerdpoll", { allowHttp: false, allNetworks: false, networkIds: [core, core] });
    expect((await admin.get("/api/feeds")).body.items[0].networkIds).toEqual([core]);
    expect(await bad({ name: "INVENTORY" })).toBe("409 A feed with that name already exists.");
  });

  it("keeps the address and secret on a change that leaves them empty, and replaces or removes them", async () => {
    const { admin } = await setup();
    const sink = await receiver();
    const id = await createFeed(admin, `${sink.url}/feed/ok/one`, { secret: SECRET });
    const put = (fields: Record<string, unknown>) => admin.put(`/api/feeds/${id}`).send(feedBody("", { name: "Renamed", ...fields }));

    const kept = await put({});
    expect(kept.status, JSON.stringify(kept.body)).toBe(200);
    expect(kept.body.feed).toEqual(expect.objectContaining({ name: "Renamed", urlOrigin: sink.url, hasSecret: true }));
    expect((await admin.post(`/api/feeds/${id}/test`).send()).body.ok).toBe(true);
    expect(sink.received.at(-1)?.path).toBe("/feed/ok/one");
    expect(signedBy(SECRET, sink.received.at(-1)!)).toBe(true);

    expect((await put({ url: `${sink.url}/feed/ok/two`, secret: "placeholder-second-secret" })).status).toBe(200);
    expect((await admin.post(`/api/feeds/${id}/test`).send()).body.ok).toBe(true);
    expect(sink.received.at(-1)?.path).toBe("/feed/ok/two");
    expect(signedBy("placeholder-second-secret", sink.received.at(-1)!)).toBe(true);

    const cleared = await put({ clearSecret: true });
    expect(cleared.body.feed.hasSecret).toBe(false);
    expect((await admin.post(`/api/feeds/${id}/test`).send()).body.ok).toBe(true);
    expect(sink.received.at(-1)?.headers["x-nerdpoll-signature"]).toBeUndefined();

    // Turning plain HTTP off checks the stored address too.
    const refused = await put({ allowHttp: false });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe("url: Use an https:// address, or turn on Allow plain HTTP for this feed.");

    const audit = await admin.get("/api/audit?search=feed.update");
    expect(audit.body.items.map((item: { detail: string }) => item.detail)).toEqual(["secret removed", "address replaced, secret replaced", ""]);

    expect((await admin.delete(`/api/feeds/${id}`)).body).toEqual({ ok: true });
    expect((await admin.get("/api/feeds")).body.items).toEqual([]);
    expect((await admin.delete(`/api/feeds/${id}`)).status).toBe(404);
    expect((await admin.get(`/api/feeds/${id}/deliveries`)).status).toBe(404);
    expect((await admin.post(`/api/feeds/${id}/test`).send()).status).toBe(404);
    expect((await admin.post(`/api/feeds/${id}/send`).send({})).status).toBe(404);
    expect(test!.ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM feed_deliveries")!.n).toBe(0);
  });

  it("is for administrators only", async () => {
    const { admin } = await setup();
    const id = await createFeed(admin, "https://inventory.example.com/nerdpoll");
    const { agent: viewer } = await userAgent(test!, admin);
    expect((await viewer.get("/api/feeds")).status).toBe(403);
    expect((await viewer.post("/api/feeds").send(feedBody("https://inventory.example.com/x"))).status).toBe(403);
    expect((await viewer.put(`/api/feeds/${id}`).send(feedBody(""))).status).toBe(403);
    expect((await viewer.delete(`/api/feeds/${id}`)).status).toBe(403);
    expect((await viewer.post(`/api/feeds/${id}/test`).send()).status).toBe(403);
    expect((await viewer.post(`/api/feeds/${id}/send`).send({})).status).toBe(403);
    expect((await viewer.get(`/api/feeds/${id}/deliveries`)).status).toBe(403);
  });
});

describe("feed deliveries", () => {
  it("sends a signed test body that is not a topology, and logs it", async () => {
    const { admin } = await setup();
    const sink = await receiver();
    const id = await createFeed(admin, `${sink.url}/feed/ok`, { secret: SECRET });
    const result = await admin.post(`/api/feeds/${id}/test`).send();
    expect(result.status).toBe(200);
    expect(result.body).toEqual(expect.objectContaining({ ok: true, message: "Delivered: HTTP 204." }));
    expect(result.body.feed).toEqual(expect.objectContaining({ lastDeliveryStatus: "delivered", lastDeliveryMessage: "Test: delivered: HTTP 204." }));
    const [got] = sink.received;
    expect(got!.headers).toEqual(
      expect.objectContaining({ "content-type": "application/json", "user-agent": "NerdPoll1337-Feed", "x-nerdpoll-event": "test", "x-nerdpoll-delivery": String(result.body.delivery.id) }),
    );
    expect(got!.headers["content-encoding"]).toBeUndefined();
    expect(JSON.parse(got!.text)).toEqual({ type: "nerdpoll.feed.test", feed: "Inventory", createdAt: expect.any(String), text: "Test delivery from NerdPoll1337: this feed is set up." });
    expect(signedBy(SECRET, got!)).toBe(true);
    expect(signedBy("placeholder-wrong-secret", got!)).toBe(false);

    const log = (await admin.get(`/api/feeds/${id}/deliveries`)).body.items;
    expect(log).toEqual([
      expect.objectContaining({ kind: "test", networkId: null, networkName: "", status: "delivered", attempts: 1, responseCode: 204, devices: null, gzipped: false, nextAttemptAt: null }),
    ]);
    const audit = await admin.get("/api/audit?search=feed.test");
    expect(audit.body.items[0]).toEqual(expect.objectContaining({ action: "feed.test", target: "Inventory", detail: "delivered" }));

    // A refusal is not retried, and says what to check.
    const auth = await createFeed(admin, `${sink.url}/feed/auth`, { name: "Locked" });
    expect((await admin.post(`/api/feeds/${auth}/test`).send()).body).toEqual(
      expect.objectContaining({ ok: false, message: "Not delivered: HTTP 401. Check the address and the secret." }),
    );
  });

  it("posts each network's topology after a scan, signed, the same as the topology export, only to the feeds that take it", async () => {
    const { admin, core, branch } = await setup();
    const sink = await receiver();
    const all = await createFeed(admin, `${sink.url}/feed/ok/all`, { name: "All", secret: SECRET });
    await createFeed(admin, `${sink.url}/feed/ok/branch`, { name: "Branch only", allNetworks: false, networkIds: [branch] });
    await createFeed(admin, `${sink.url}/feed/ok/off`, { name: "Off", enabled: false });
    await createFeed(admin, `${sink.url}/feed/ok/manual`, { name: "Manual", sendAfterScans: false });

    expect(await scan(admin, core)).toBe("completed");
    expect(sink.received.map((item) => item.path)).toEqual(["/feed/ok/all"]);
    const [got] = sink.received;
    expect(got!.headers["x-nerdpoll-event"]).toBe("topology");
    expect(got!.headers["content-type"]).toBe("application/json");
    expect(signedBy(SECRET, got!)).toBe(true);
    const body = JSON.parse(got!.text) as { format: string; schemaVersion: number; networks: unknown[]; devices: { name: string }[]; links: unknown[] };
    expect(body).toEqual(expect.objectContaining({ format: "nerdpoll.topology", schemaVersion: 1, networks: [{ id: core, name: "Core", kind: "devices", nerdgram: [] }] }));
    expect(body.devices.map((item) => item.name).sort()).toEqual(["sw71.example.com", "sw72.example.com"]);
    expect(body.links).toHaveLength(1);
    // The same document GET /api/networks/:id/topology gives.
    const exported = await admin.get(`/api/networks/${core}/topology`);
    expect(withoutTime(got!.text)).toEqual(withoutTime(JSON.stringify(exported.body)));

    const log = (await admin.get(`/api/feeds/${all}/deliveries`)).body.items;
    expect(log).toEqual([
      expect.objectContaining({
        kind: "scan",
        networkId: core,
        networkName: "Core",
        status: "delivered",
        attempts: 1,
        responseCode: 204,
        devices: 2,
        bytes: got!.raw.length,
        gzipped: false,
        deliveredAt: expect.any(String),
      }),
    ]);
    expect(got!.headers["x-nerdpoll-delivery"]).toBe(String(log[0].id));
    expect((await admin.get("/api/feeds")).body.items.find((item: { name: string }) => item.name === "All")).toEqual(
      expect.objectContaining({ lastDeliveryStatus: "delivered", lastDeliveryMessage: "Core: delivered: HTTP 204." }),
    );

    expect(await scan(admin, branch)).toBe("completed");
    expect(sink.received.slice(1).map((item) => item.path).sort()).toEqual(["/feed/ok/all", "/feed/ok/branch"]);

    // Metrics count what was delivered.
    const metrics = (await admin.get("/api/metrics")).text;
    expect(metrics).toContain('nerdpoll_feed_deliveries_total{feed="All",result="delivered"} 2');
    expect(metrics).toContain('nerdpoll_feed_deliveries_total{feed="All",result="failed"} 0');
    expect(metrics).toContain('nerdpoll_feed_last_delivery_success{feed="All"} 1');
    expect(metrics).toMatch(/nerdpoll_feed_last_delivery_timestamp_seconds\{feed="All"\} \d+/);
    // Before its first delivery, a feed has counters but no last delivery.
    expect(metrics).toContain('nerdpoll_feed_deliveries_total{feed="Manual",result="delivered"} 0');
    expect(metrics).not.toContain('nerdpoll_feed_last_delivery_success{feed="Manual"}');
  });

  it("gzip-compresses a body over the size limit and signs the JSON before compression", async () => {
    const { admin, core } = await setup();
    const sink = await receiver();
    expect(GZIP_OVER_BYTES).toBe(65536);
    const id = await createFeed(admin, `${sink.url}/feed/ok`, { secret: SECRET, sendAfterScans: false });
    await scan(admin, core);
    expect(sink.received).toEqual([]);

    // Small: sent as it is.
    expect((await admin.post(`/api/feeds/${id}/send`).send({})).body.ok).toBe(true);
    const plain = sink.received.at(-1)!;
    expect(plain.headers["content-encoding"]).toBeUndefined();
    expect((JSON.parse(plain.text) as { devices: { name: string }[] }).devices.map((item) => item.name)).toContain("sw71.example.com");

    test!.ctx.feeds.gzipOverBytes = 100;
    const sent = await admin.post(`/api/feeds/${id}/send`).send({ networkId: core });
    expect(sent.body.ok).toBe(true);
    const zipped = sink.received.at(-1)!;
    expect(zipped.headers["content-encoding"]).toBe("gzip");
    expect(zipped.raw.length).toBeLessThan(Buffer.byteLength(zipped.text));
    expect(signedBy(SECRET, zipped)).toBe(true);
    expect(withoutTime(zipped.text)).toEqual(withoutTime(plain.text));
    expect((await admin.get(`/api/feeds/${id}/deliveries`)).body.items[0]).toEqual(expect.objectContaining({ gzipped: true, bytes: zipped.raw.length, devices: 2 }));
  });

  it("Send now sends every network the feed takes, or one of them, and refuses a feed that is off", async () => {
    const { admin, core, branch } = await setup();
    const sink = await receiver();
    await scan(admin, core);
    const all = await createFeed(admin, `${sink.url}/feed/ok/all`, { name: "All" });
    const sent = await admin.post(`/api/feeds/${all}/send`).send({});
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    expect(sent.body.ok).toBe(true);
    expect(sent.body.message).toBe("Sent 2 networks.");
    // A network with no devices yet is sent as it is: empty.
    const names = sink.received.map((item) => (JSON.parse(item.text) as { networks: { name: string }[]; devices: unknown[] }));
    expect(names.map((item) => [item.networks[0]!.name, item.devices.length])).toEqual([
      ["Branch", 0],
      ["Core", 2],
    ]);
    expect((await admin.get(`/api/feeds/${all}/deliveries`)).body.items.map((item: { kind: string; networkName: string }) => `${item.kind} ${item.networkName}`)).toEqual([
      "manual Core",
      "manual Branch",
    ]);
    const audit = await admin.get("/api/audit?search=feed.send");
    expect(audit.body.items[0]).toEqual(expect.objectContaining({ action: "feed.send", target: "All", detail: "2/2 networks" }));

    const one = await admin.post(`/api/feeds/${all}/send`).send({ networkId: core });
    expect(one.body.message).toBe("Sent 1 network.");

    const coreOnly = await createFeed(admin, `${sink.url}/feed/ok/core`, { name: "Core only", allNetworks: false, networkIds: [core] });
    const refused = await admin.post(`/api/feeds/${coreOnly}/send`).send({ networkId: branch });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe("networkId: This feed does not send Branch.");
    expect((await admin.post(`/api/feeds/${coreOnly}/send`).send({ networkId: 999 })).status).toBe(404);
    expect((await admin.post(`/api/feeds/${coreOnly}/send`).send({ extra: 1 })).status).toBe(400);

    const off = await createFeed(admin, `${sink.url}/feed/ok/off`, { name: "Off", enabled: false });
    const offSent = await admin.post(`/api/feeds/${off}/send`).send({});
    expect(offSent.status).toBe(409);
    expect(offSent.body.error).toBe("This feed is turned off.");
  });

  it("leaves stale devices out when the feed asks", async () => {
    const { admin, core } = await setup();
    const sink = await receiver();
    await scan(admin, core);
    const id = await createFeed(admin, `${sink.url}/feed/ok`, { omitStale: true, allNetworks: false, networkIds: [core] });
    test!.ctx.db.run("UPDATE devices SET stale_since = ? WHERE management_ip = ?", ["2026-01-01T00:00:00.000Z", SW2]);
    await admin.post(`/api/feeds/${id}/send`).send({});
    const body = JSON.parse(sink.received.at(-1)!.text) as { devices: { name: string }[]; leftOutStale: number };
    expect(body.devices.map((item) => item.name)).toEqual(["sw71.example.com"]);
    expect(body.leftOutStale).toBe(1);
    expect((await admin.get(`/api/feeds/${id}/deliveries`)).body.items[0].devices).toBe(1);
  });

  it("leaves stale devices out when the network asks, even if the feed does not", async () => {
    const { admin, core } = await setup();
    const sink = await receiver();
    await scan(admin, core);
    const id = await createFeed(admin, `${sink.url}/feed/ok`, { allNetworks: false, networkIds: [core] });
    test!.ctx.db.run("UPDATE devices SET stale_since = ? WHERE management_ip = ?", ["2026-01-01T00:00:00.000Z", SW2]);
    await admin.post(`/api/feeds/${id}/send`).send({});
    expect((JSON.parse(sink.received.at(-1)!.text) as { devices: unknown[] }).devices).toHaveLength(2);
    const { snmpCredentialIds } = (await admin.get(`/api/networks/${core}`)).body.network as { snmpCredentialIds: number[] };
    const changed = await admin
      .put(`/api/networks/${core}`)
      .send({ name: "Core", targets: `${SW1}\n${SW2}`, snmpTimeoutMs: 250, snmpCredentialIds, staleAfterDays: 30, omitStale: true });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    // Saving the network works staleness out again from when each device last answered.
    test!.ctx.db.run("UPDATE devices SET stale_since = ? WHERE management_ip = ?", ["2026-01-01T00:00:00.000Z", SW2]);
    await admin.post(`/api/feeds/${id}/send`).send({});
    const body = JSON.parse(sink.received.at(-1)!.text) as { devices: { name: string }[]; leftOutStale: number };
    expect(body.devices.map((item) => item.name)).toEqual(["sw71.example.com"]);
    expect(body.leftOutStale).toBe(1);
  });

  it("shows each feed's last delivery on the dashboard, without its address", async () => {
    const { admin, core } = await setup();
    const sink = await receiver();
    await scan(admin, core);
    const id = await createFeed(admin, `${sink.url}${SECRET_PATH}`, { allNetworks: false, networkIds: [core], secret: SECRET });
    await createFeed(admin, `${sink.url}/feed/ok/off`, { name: "Off", enabled: false });
    await admin.post(`/api/feeds/${id}/send`).send({});
    const { agent: viewer } = await userAgent(test!, admin);
    const dashboard = await viewer.get("/api/dashboard");
    expect(dashboard.status).toBe(200);
    expect(dashboard.body.feeds).toEqual([
      { id, name: "Inventory", enabled: true, lastDeliveryAt: expect.any(String), lastDeliveryStatus: "delivered" },
      { id: expect.any(Number), name: "Off", enabled: false, lastDeliveryAt: null, lastDeliveryStatus: "" },
    ]);
    const text = JSON.stringify(dashboard.body);
    expect(text).not.toContain(SECRET_PATH);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("127.0.0.1");
  });

  it("retries a server error after 1, 5, 30, and 120 minutes, then gives up, raises feed.failed, and counts it", async () => {
    const { admin, core } = await setup();
    const sink = await receiver();
    await scan(admin, core);
    const hook = await admin.post("/api/webhooks").send({ name: "Alerts", url: `${sink.url}/hook/ok`, format: "json", events: ["feed.failed"], allowHttp: true });
    expect(hook.status, JSON.stringify(hook.body)).toBe(201);
    const id = await createFeed(admin, `${sink.url}/feed/fail`, { allNetworks: false, networkIds: [core] });
    const store = test!.ctx.feeds;
    const start = Date.now();
    expect(store.afterScan(core)).toBe(1);
    await store.idle();
    const latest = async () => (await admin.get(`/api/feeds/${id}/deliveries`)).body.items[0];
    let delivery = await latest();
    expect(delivery).toEqual(expect.objectContaining({ kind: "scan", status: "retrying", attempts: 1, responseCode: 500, error: "HTTP 500. Trying again in 1 minute." }));

    // Not due yet: nothing is sent.
    store.kick(start + 30_000);
    await store.idle();
    expect(sink.received.filter((item) => item.path === "/feed/fail")).toHaveLength(1);

    let at = start;
    for (const [index, wait] of RETRY_MINUTES.entries()) {
      at += wait * 60_000 + 1000;
      store.kick(at);
      await store.idle();
      delivery = await latest();
      expect(delivery.attempts).toBe(index + 2);
    }
    expect(sink.received.filter((item) => item.path === "/feed/fail")).toHaveLength(5);
    expect(delivery).toEqual(expect.objectContaining({ status: "failed", nextAttemptAt: null, error: "HTTP 500. Gave up after 5 attempts." }));
    expect((await admin.get("/api/feeds")).body.items[0]).toEqual(expect.objectContaining({ lastDeliveryStatus: "failed", lastDeliveryMessage: "Core: HTTP 500. Gave up after 5 attempts." }));

    // The webhook hears of it once, when the delivery gives up.
    await test!.ctx.webhooks.idle();
    const events = sink.received.filter((item) => item.path === "/hook/ok").map((item) => JSON.parse(item.text) as { summary: string; network: unknown; events: { event: string; text: string; subject: string }[] });
    expect(events).toEqual([
      expect.objectContaining({
        summary: "1 feed delivery failed",
        network: { id: core, name: "Core" },
        events: [expect.objectContaining({ event: "feed.failed", subject: "Inventory", text: "Inventory: Core: HTTP 500. Gave up after 5 attempts." })],
      }),
    ]);
    expect(JSON.stringify(events)).not.toContain(sink.url);

    const metrics = (await admin.get("/api/metrics")).text;
    expect(metrics).toContain('nerdpoll_feed_deliveries_total{feed="Inventory",result="failed"} 1');
    expect(metrics).toContain('nerdpoll_feed_last_delivery_success{feed="Inventory"} 0');
  });

  it("replaces a delivery still waiting with a newer one of the same network", async () => {
    const { admin, core } = await setup();
    const sink = await receiver();
    await scan(admin, core);
    const id = await createFeed(admin, `${sink.url}/feed/fail`);
    const store = test!.ctx.feeds;
    store.afterScan(core);
    await store.idle();
    store.afterScan(core);
    await store.idle();
    const log = (await admin.get(`/api/feeds/${id}/deliveries`)).body.items as { id: number; status: string; error: string }[];
    expect(log.map((item) => item.status)).toEqual(["retrying", "replaced"]);
    expect(log[1]!.error).toBe(`Replaced by delivery ${log[0]!.id}, which sends the newer topology.`);
    // A replaced delivery is not a failure.
    expect((await admin.get("/api/metrics")).text).toContain('nerdpoll_feed_deliveries_total{feed="Inventory",result="failed"} 0');
  });

  it("fails a delivery at once when its network was deleted or the key cannot read the address", async () => {
    const { admin, core, branch } = await setup();
    const sink = await receiver();
    const id = await createFeed(admin, `${sink.url}/feed/fail`);
    const store = test!.ctx.feeds;
    store.afterScan(branch);
    await store.idle();
    expect((await admin.delete(`/api/networks/${branch}`)).status).toBe(200);
    store.kick(Date.now() + 2 * 60_000);
    await store.idle();
    expect((await admin.get(`/api/feeds/${id}/deliveries`)).body.items[0]).toEqual(expect.objectContaining({ networkName: "Branch", status: "failed", attempts: 2, error: "The network was deleted." }));

    // A value saved under another key.
    test!.ctx.db.run("UPDATE feeds SET url_enc = ? WHERE id = ?", ["v1.AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAA.AAAA", id]);
    const sent = await admin.post(`/api/feeds/${id}/send`).send({ networkId: core });
    expect(sent.body.ok).toBe(false);
    expect(sent.body.message).toBe("Sent 0 of 1 networks. Core: The stored address or secret cannot be read with this encryption key. Enter them again in Edit.");
  });

  it("deletes finished deliveries past the delivery log's days", async () => {
    const { admin } = await setup();
    const sink = await receiver();
    const id = await createFeed(admin, `${sink.url}/feed/ok`);
    await admin.post(`/api/feeds/${id}/test`).send();
    await admin.post(`/api/feeds/${id}/test`).send();
    test!.ctx.db.run("UPDATE feed_deliveries SET created_at = ? WHERE id = (SELECT MIN(id) FROM feed_deliveries)", ["2020-01-01T00:00:00.000Z"]);
    expect(test!.ctx.feeds.prune(test!.ctx.settings.get().webhookLogDays)).toBe(1);
    expect((await admin.get(`/api/feeds/${id}/deliveries`)).body.items).toHaveLength(1);
  });

  it("adds migration 20", () => {
    const migration = MIGRATIONS.find((item) => item.id === 20);
    expect(migration?.name).toBe("HTTP feeds");
    const db = new Database(":memory:");
    expect(db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'feed%' ORDER BY name").map((row) => row.name)).toEqual(["feed_deliveries", "feeds"]);
    db.close();
  });
});
