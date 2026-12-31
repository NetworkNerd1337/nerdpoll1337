// Webhook notifications (#20 step 4, #42): endpoints an administrator sets
// up, the events a scan or a NerdGram sync sends them, how a delivery is
// signed, retried, and logged, and that the API never shows an endpoint's
// address or secret.
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { Database } from "../src/db/database.js";
import { MIGRATIONS } from "../src/db/migrations.js";
import { CHANGE_KINDS, type ChangeEvent, type ChangeKind } from "../src/devices/changes.js";
import { HostKeyMismatchError, type SshRunner } from "../src/discovery/ssh.js";
import { SSH_COMMANDS } from "../src/discovery/poller.js";
import { CHANGE_WEBHOOKS, eventsFromChanges, summarizeEvents, WEBHOOK_EVENTS, type WebhookBatch } from "../src/webhooks/events.js";
import { RETRY_MINUTES, signature } from "../src/delivery/send.js";
import { buildPayload } from "../src/webhooks/payload.js";
import { fakeAwsFactory, LAB_AWS_ACCESS_KEY_ID, LAB_AWS_SECRET, labAwsAccount } from "./fakeAws.js";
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
const SECRET = "placeholder-signing-secret";
/** A path that stands for the secret part of a chat service's webhook address. */
const SECRET_PATH = "/hook/ok/T0000/B0000/placeholderpathsecret";
const SW1 = "192.0.2.61";
const SW2 = "192.0.2.62";

type Received = { path: string; headers: IncomingHttpHeaders; body: string };

/**
 * A local endpoint. /hook/ok… answers 204, /hook/fail 500, /hook/busy 429,
 * /hook/auth 401, /hook/redirect 302, /hook/slow never answers.
 */
async function receiver(): Promise<{ url: string; received: Received[] }> {
  const received: Received[] = [];
  const server = createServer((req, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const path = req.url ?? "";
      received.push({ path, headers: req.headers, body: Buffer.concat(chunks).toString("utf8") });
      if (path.startsWith("/hook/ok")) res.writeHead(204).end();
      else if (path === "/hook/fail") res.writeHead(500).end("boom");
      else if (path === "/hook/busy") res.writeHead(429).end();
      else if (path === "/hook/auth") res.writeHead(401).end();
      else if (path === "/hook/redirect") res.writeHead(302, { Location: "https://hooks.example.com/elsewhere" }).end();
      else if (path === "/hook/slow") return;
      else res.writeHead(404).end();
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, received };
}

const sw = (n: 1 | 2): FakeAgent =>
  syntheticDevice({
    sysName: `sw6${n}.example.com`,
    sysObjectId: "1.3.6.1.4.1.30065.1.3011.7050.3741.48",
    sysDescr: "Arista Networks EOS version 4.30.1F running on an Arista Networks DCS-7050SX3-48YC8",
    community: COMMUNITY,
    interfaces: [{ ifIndex: 1, name: "Management1", ip: n === 1 ? SW1 : SW2 }],
    lldp: n === 1 ? [{ localPort: 1, remoteName: "sw62.example.com", remotePort: "Management1", remoteIp: SW2 }] : [],
  });

async function setup(seams: Parameters<typeof makeTestApp>[0] = {}) {
  test = await makeTestApp(seams);
  return { admin: await adminAgent(test) };
}

type Admin = Awaited<ReturnType<typeof setup>>["admin"];

const hookBody = (url: string, fields: Record<string, unknown> = {}) => ({
  name: "Alerts",
  url,
  format: "json",
  events: ["device.new", "device.unreachable", "device.back", "link.lost", "host_key.changed", "scan.failed", "sync.failed", "cloud.failing"],
  allowHttp: true,
  ...fields,
});

async function createHook(admin: Admin, url: string, fields: Record<string, unknown> = {}): Promise<number> {
  const created = await admin.post("/api/webhooks").send(hookBody(url, fields));
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.webhook.id as number;
}

async function scan(admin: Admin, networkId: number): Promise<string> {
  const started = await admin.post(`/api/networks/${networkId}/scan`).send();
  expect(started.status, JSON.stringify(started.body)).toBe(202);
  await test!.ctx.discovery.idle();
  await test!.ctx.webhooks.idle();
  return (await admin.get(`/api/scans/${started.body.run.id}`)).body.run.status as string;
}

type JsonDelivery = { type: string; network: { id: number; name: string } | null; run: { id: number; status: string } | null; summary: string; events: { event: string; text: string; device?: { name: string; address: string } }[]; more: number };

const bodies = (received: Received[]) => received.map((item) => JSON.parse(item.body) as JsonDelivery);

describe("webhook endpoints", () => {
  it("stores the address and secret encrypted and never returns them", async () => {
    const { admin } = await setup();
    const hook = await receiver();
    const id = await createHook(admin, `${hook.url}${SECRET_PATH}`, { secret: SECRET });

    const list = await admin.get("/api/webhooks");
    expect(list.status).toBe(200);
    expect(list.body.items).toEqual([
      expect.objectContaining({ id, name: "Alerts", urlOrigin: hook.url, format: "json", hasSecret: true, allowHttp: true, enabled: true, lastDeliveryStatus: "" }),
    ]);
    const text = JSON.stringify(list.body);
    expect(text).not.toContain("placeholderpathsecret");
    expect(text).not.toContain(SECRET);

    const row = test!.ctx.db.get<Record<string, unknown>>("SELECT * FROM webhooks WHERE id = ?", [id])!;
    expect(String(row.url_enc)).not.toContain("placeholderpathsecret");
    expect(String(row.secret_enc)).not.toContain(SECRET);
    const audit = await admin.get("/api/audit?search=webhook");
    expect(JSON.stringify(audit.body)).not.toContain("placeholderpathsecret");
    expect(audit.body.items[0]).toEqual(expect.objectContaining({ action: "webhook.create", target: "Alerts", detail: hook.url }));
  });

  it("checks the address, the name, and the events", async () => {
    const { admin } = await setup();
    const bad = async (fields: Record<string, unknown>) => {
      const response = await admin.post("/api/webhooks").send({ ...hookBody("https://hooks.example.com/services/x"), ...fields });
      expect(response.status, JSON.stringify(response.body)).toBeGreaterThanOrEqual(400);
      return `${response.status} ${response.body.error as string}`;
    };
    expect(await bad({ url: "" })).toBe("400 url: Enter the endpoint's address.");
    expect(await bad({ url: "hooks.example.com/x" })).toMatch(/^400 url: Enter a full address/);
    expect(await bad({ url: "ftp://hooks.example.com/x" })).toBe("400 url: Use an https:// address.");
    expect(await bad({ url: "http://hooks.example.com/x", allowHttp: false })).toBe("400 url: Use an https:// address, or turn on Allow plain HTTP for this endpoint.");
    expect(await bad({ url: "https://user:pass@hooks.example.com/x" })).toMatch(/^400 url: Put no user name or password/);
    expect(await bad({ events: [] })).toMatch(/^400 .*Choose at least one event/);
    expect(await bad({ events: ["device.exploded"] })).toMatch(/^400 /);
    expect(await bad({ format: "xml" })).toMatch(/^400 /);
    expect(await bad({ extra: true })).toMatch(/^400 /);

    await createHook(admin, "https://hooks.example.com/services/x", { allowHttp: false });
    expect(await bad({ name: "ALERTS" })).toBe("409 A webhook with that name already exists.");
  });

  it("keeps the address and secret on a change that leaves them empty, and replaces or removes them", async () => {
    const { admin } = await setup();
    const hook = await receiver();
    const id = await createHook(admin, `${hook.url}/hook/ok/one`, { secret: SECRET });
    const put = (fields: Record<string, unknown>) => admin.put(`/api/webhooks/${id}`).send(hookBody("", { name: "Renamed", ...fields }));

    const kept = await put({});
    expect(kept.status, JSON.stringify(kept.body)).toBe(200);
    expect(kept.body.webhook).toEqual(expect.objectContaining({ name: "Renamed", urlOrigin: hook.url, hasSecret: true }));
    expect((await admin.post(`/api/webhooks/${id}/test`).send()).body.ok).toBe(true);
    expect(hook.received.at(-1)?.path).toBe("/hook/ok/one");

    expect((await put({ url: `${hook.url}/hook/ok/two`, secret: "placeholder-second-secret" })).status).toBe(200);
    expect((await admin.post(`/api/webhooks/${id}/test`).send()).body.ok).toBe(true);
    const second = hook.received.at(-1)!;
    expect(second.path).toBe("/hook/ok/two");
    const [, t, mac] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(String(second.headers["x-nerdpoll-signature"]))!;
    expect(createHmac("sha256", "placeholder-second-secret").update(`${t}.${second.body}`).digest("hex")).toBe(mac);

    const cleared = await put({ clearSecret: true });
    expect(cleared.body.webhook.hasSecret).toBe(false);
    expect((await admin.post(`/api/webhooks/${id}/test`).send()).body.ok).toBe(true);
    expect(hook.received.at(-1)?.headers["x-nerdpoll-signature"]).toBeUndefined();

    // Turning plain HTTP off checks the stored address too.
    const refused = await put({ allowHttp: false });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(/Use an https:\/\/ address, or turn on Allow plain HTTP/);

    const audit = await admin.get("/api/audit?search=webhook.update");
    expect(audit.body.items.map((item: { detail: string }) => item.detail)).toEqual(["secret removed", "address replaced, secret replaced", ""]);

    expect((await admin.delete(`/api/webhooks/${id}`)).body).toEqual({ ok: true });
    expect((await admin.get("/api/webhooks")).body.items).toEqual([]);
    expect((await admin.delete(`/api/webhooks/${id}`)).status).toBe(404);
    expect((await admin.get(`/api/webhooks/${id}/deliveries`)).status).toBe(404);
    expect(test!.ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM webhook_deliveries")!.n).toBe(0);
  });

  it("is for administrators only", async () => {
    const { admin } = await setup();
    const { agent: viewer } = await userAgent(test!, admin);
    expect((await viewer.get("/api/webhooks")).status).toBe(403);
    expect((await viewer.post("/api/webhooks").send(hookBody("https://hooks.example.com/x"))).status).toBe(403);
  });
});

describe("webhook deliveries", () => {
  it("sends a signed test delivery and logs it", async () => {
    const { admin } = await setup();
    const hook = await receiver();
    const id = await createHook(admin, `${hook.url}${SECRET_PATH}`, { secret: SECRET });
    const result = await admin.post(`/api/webhooks/${id}/test`).send();
    expect(result.status).toBe(200);
    expect(result.body).toEqual(expect.objectContaining({ ok: true, message: "Delivered: HTTP 204." }));
    expect(result.body.webhook).toEqual(expect.objectContaining({ lastDeliveryStatus: "delivered", lastDeliveryMessage: "Delivered: HTTP 204." }));

    const [request] = hook.received;
    expect(request!.path).toBe(SECRET_PATH);
    expect(request!.headers["content-type"]).toBe("application/json");
    expect(request!.headers["user-agent"]).toBe("NerdPoll1337-Webhook");
    expect(request!.headers["x-nerdpoll-event"]).toBe("test");
    expect(request!.headers["x-nerdpoll-delivery"]).toBe(String(result.body.delivery.id));
    const [, t, mac] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(String(request!.headers["x-nerdpoll-signature"]))!;
    expect(Math.abs(Number(t) - Date.now() / 1000)).toBeLessThan(60);
    expect(createHmac("sha256", SECRET).update(`${t}.${request!.body}`).digest("hex")).toBe(mac);
    expect(JSON.parse(request!.body)).toEqual(
      expect.objectContaining({
        type: "nerdpoll.events",
        deliveryId: result.body.delivery.id,
        network: null,
        run: null,
        summary: "1 test event",
        // No NerdGram connection: no diagram to link (#138).
        events: [{ event: "test", text: "Test delivery from NerdPoll1337: this endpoint is set up.", nerdgram: [] }],
        more: 0,
      }),
    );

    const log = await admin.get(`/api/webhooks/${id}/deliveries`);
    expect(log.body.items).toEqual([
      expect.objectContaining({ id: result.body.delivery.id, events: ["test"], summary: "1 test event", status: "delivered", attempts: 1, responseCode: 204, error: "", nextAttemptAt: null }),
    ]);
  });

  it("sends Slack and Microsoft Teams messages", async () => {
    const { admin } = await setup();
    const hook = await receiver();
    const slack = await createHook(admin, `${hook.url}/hook/ok/slack`, { name: "Slack", format: "slack" });
    const teams = await createHook(admin, `${hook.url}/hook/ok/teams`, { name: "Teams", format: "teams" });
    await admin.post(`/api/webhooks/${slack}/test`).send();
    await admin.post(`/api/webhooks/${teams}/test`).send();
    expect(JSON.parse(hook.received[0]!.body)).toEqual({ text: "*NerdPoll1337 · 1 test event*\n• Test delivery from NerdPoll1337: this endpoint is set up." });
    const card = JSON.parse(hook.received[1]!.body);
    expect(card.type).toBe("message");
    expect(card.attachments[0].contentType).toBe("application/vnd.microsoft.card.adaptive");
    expect(card.attachments[0].content).toEqual(
      expect.objectContaining({
        type: "AdaptiveCard",
        version: "1.4",
        body: [
          expect.objectContaining({ type: "TextBlock", text: "NerdPoll1337 · 1 test event", weight: "Bolder" }),
          expect.objectContaining({ type: "TextBlock", text: "- Test delivery from NerdPoll1337: this endpoint is set up." }),
        ],
      }),
    );
  });

  it("retries a server error after 1, 5, 30, and 120 minutes, then gives up", async () => {
    const { admin } = await setup();
    const hook = await receiver();
    const id = await createHook(admin, `${hook.url}/hook/fail`, { events: ["device.new"] });
    const store = test!.ctx.webhooks;
    const start = Date.now();
    store.notify({ network: null, run: null, events: [{ event: "device.new", text: "sw61.example.com: found" }] });
    await store.idle();
    const latest = async () => (await admin.get(`/api/webhooks/${id}/deliveries`)).body.items[0];
    let delivery = await latest();
    expect(delivery).toEqual(expect.objectContaining({ status: "retrying", attempts: 1, responseCode: 500, error: "HTTP 500. Trying again in 1 minute." }));

    // Not due yet: nothing is sent.
    store.kick(start + 30_000);
    await store.idle();
    expect(hook.received).toHaveLength(1);

    let at = start;
    for (const [index, wait] of RETRY_MINUTES.entries()) {
      at += wait * 60_000 + 1000;
      store.kick(at);
      await store.idle();
      delivery = await latest();
      expect(delivery.attempts).toBe(index + 2);
    }
    expect(hook.received).toHaveLength(5);
    expect(delivery).toEqual(expect.objectContaining({ status: "failed", nextAttemptAt: null, error: "HTTP 500. Gave up after 5 attempts." }));
    const [webhook] = (await admin.get("/api/webhooks")).body.items;
    expect(webhook).toEqual(expect.objectContaining({ lastDeliveryStatus: "failed", lastDeliveryMessage: "HTTP 500. Gave up after 5 attempts." }));
  });

  it("does not follow a redirect, does not retry a refusal, and times out", async () => {
    const { admin } = await setup();
    const hook = await receiver();
    const test1 = async (path: string) => {
      const id = await createHook(admin, `${hook.url}${path}`, { name: path });
      return (await admin.post(`/api/webhooks/${id}/test`).send()).body;
    };
    expect((await test1("/hook/redirect")).message).toBe("Not delivered: HTTP 302: the endpoint redirects, and NerdPoll does not follow redirects. Use the final address.");
    expect((await test1("/hook/auth")).message).toBe("Not delivered: HTTP 401. Check the address and the secret.");
    expect((await test1("/hook/missing")).message).toBe("Not delivered: HTTP 404. Check the address.");
    // A test is sent once: it is not retried.
    const busy = await test1("/hook/busy");
    expect(busy.message).toBe("Not delivered: HTTP 429.");
    expect(busy.delivery).toEqual(expect.objectContaining({ status: "failed", nextAttemptAt: null }));
    expect(hook.received.map((item) => item.path)).toEqual(["/hook/redirect", "/hook/auth", "/hook/missing", "/hook/busy"]);

    test!.ctx.webhooks.timeoutMs = 300;
    expect((await test1("/hook/slow")).message).toBe("Not delivered: No answer within 1 second.");
  });

  it("names neither the address nor the secret when it cannot connect", async () => {
    const { admin } = await setup();
    const hook = await receiver();
    const closed = servers.pop()!;
    closed.closeAllConnections();
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    const id = await createHook(admin, `${hook.url}${SECRET_PATH}`, { secret: SECRET });
    const result = await admin.post(`/api/webhooks/${id}/test`).send();
    expect(result.body.message).toBe("Not delivered: Could not connect (ECONNREFUSED).");
    const everything = JSON.stringify([result.body, (await admin.get(`/api/webhooks/${id}/deliveries`)).body, (await admin.get("/api/webhooks")).body]);
    expect(everything).not.toContain("placeholderpathsecret");
    expect(everything).not.toContain(SECRET);
  });

  it("fails a delivery at once when the encryption key cannot read the address, and takes a new one", async () => {
    const { admin } = await setup();
    const hook = await receiver();
    const id = await createHook(admin, `${hook.url}/hook/ok/old`, { secret: SECRET });
    // As after the key changed: the stored values no longer decrypt.
    test!.ctx.db.run("UPDATE webhooks SET url_enc = ?, secret_enc = ? WHERE id = ?", ["v1:AAAA:AAAA:AAAA", "v1:AAAA:AAAA:AAAA", id]);
    test!.ctx.webhooks.notify({ network: null, run: null, events: [{ event: "scan.failed", text: "Scan failed: placeholder" }] });
    await test!.ctx.webhooks.idle();
    const [delivery] = (await admin.get(`/api/webhooks/${id}/deliveries`)).body.items;
    expect(delivery).toEqual(expect.objectContaining({ status: "failed", attempts: 1, error: "The stored address or secret cannot be read with this encryption key. Enter them again in Edit." }));
    expect(hook.received).toEqual([]);

    const fixed = await admin.put(`/api/webhooks/${id}`).send(hookBody(`${hook.url}/hook/ok/new`, { secret: "placeholder-new-secret" }));
    expect(fixed.status, JSON.stringify(fixed.body)).toBe(200);
    expect((await admin.post(`/api/webhooks/${id}/test`).send()).body.ok).toBe(true);
    expect(hook.received.map((item) => item.path)).toEqual(["/hook/ok/new"]);
  });

  it("deletes finished deliveries past the delivery log's days", async () => {
    const { admin } = await setup();
    const hook = await receiver();
    const id = await createHook(admin, `${hook.url}/hook/ok`);
    await admin.post(`/api/webhooks/${id}/test`).send();
    await admin.post(`/api/webhooks/${id}/test`).send();
    const [newer, older] = (await admin.get(`/api/webhooks/${id}/deliveries`)).body.items as { id: number }[];
    test!.ctx.db.run("UPDATE webhook_deliveries SET created_at = ? WHERE id = ?", [new Date(Date.now() - 31 * 86_400_000).toISOString(), older!.id]);
    expect(test!.ctx.webhooks.prune(test!.ctx.settings.get().webhookLogDays)).toBe(1);
    expect((await admin.get(`/api/webhooks/${id}/deliveries`)).body.items.map((item: { id: number }) => item.id)).toEqual([newer!.id]);
  });

  it("keeps the delivery log 30 days by default, 1 to 365", async () => {
    const { admin } = await setup();
    expect((await admin.get("/api/settings")).body.settings.webhookLogDays).toBe(30);
    expect((await admin.put("/api/settings").send({ webhookLogDays: 0 })).status).toBe(400);
    expect((await admin.put("/api/settings").send({ webhookLogDays: 366 })).status).toBe(400);
    expect((await admin.put("/api/settings").send({ webhookLogDays: 365 })).body.settings.webhookLogDays).toBe(365);
  });
});

describe("webhook events", () => {
  it("tells an endpoint about new, unreachable, and returning devices and lost links, with only the events it chose", async () => {
    const agents: Record<string, FakeAgent> = { [SW1]: sw(1), [SW2]: sw(2) };
    const { admin } = await setup({ snmpFactory: fakeSnmpFactory(agents) });
    const hook = await receiver();
    await createHook(admin, `${hook.url}/hook/ok/all`, { name: "All" });
    await createHook(admin, `${hook.url}/hook/ok/down`, { name: "Down only", events: ["device.unreachable"] });
    await createHook(admin, `${hook.url}/hook/ok/off`, { name: "Off", enabled: false });
    const credential = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } });
    const network = await admin.post("/api/networks").send({ name: "Core", targets: `${SW1}\n${SW2}`, snmpTimeoutMs: 250, snmpCredentialIds: [credential.body.credential.id] });
    const networkId = network.body.network.id as number;

    expect(await scan(admin, networkId)).toBe("completed");
    const all = () => hook.received.filter((item) => item.path === "/hook/ok/all");
    expect(all()).toHaveLength(1);
    let delivery = bodies(all())[0]!;
    expect(delivery.network).toEqual({ id: networkId, name: "Core" });
    expect(delivery.run).toEqual(expect.objectContaining({ status: "completed" }));
    expect(delivery.summary).toBe("2 new devices");
    expect(delivery.events).toEqual([
      expect.objectContaining({ event: "device.new", device: expect.objectContaining({ name: "sw61.example.com", address: SW1 }) }),
      expect.objectContaining({ event: "device.new", device: expect.objectContaining({ name: "sw62.example.com", address: SW2 }) }),
    ]);
    expect(all()[0]!.headers["x-nerdpoll-event"]).toBe("device.new");
    expect(hook.received.filter((item) => item.path !== "/hook/ok/all")).toEqual([]);

    // A scan with no change sends nothing.
    await scan(admin, networkId);
    expect(all()).toHaveLength(1);

    delete agents[SW2];
    agents[SW1] = syntheticDevice({ sysName: "sw61.example.com", sysObjectId: "1.3.6.1.4.1.30065.1.3011.7050.3741.48", sysDescr: "Arista Networks EOS version 4.30.1F running on an Arista Networks DCS-7050SX3-48YC8", community: COMMUNITY, interfaces: [{ ifIndex: 1, name: "Management1", ip: SW1 }], lldp: [] });
    await scan(admin, networkId);
    delivery = bodies(all())[1]!;
    expect(delivery.summary).toBe("1 device unreachable, 1 link lost");
    expect(delivery.events.map((item) => item.event)).toEqual(expect.arrayContaining(["device.unreachable", "link.lost"]));
    expect(delivery.events.find((item) => item.event === "device.unreachable")?.text).toBe("sw62.example.com: status up → unreachable");
    expect(all()[1]!.headers["x-nerdpoll-event"]).toBe("nerdpoll.events");
    const down = hook.received.filter((item) => item.path === "/hook/ok/down");
    expect(bodies(down).map((item) => item.events.map((event) => event.event))).toEqual([["device.unreachable"]]);

    agents[SW2] = sw(2);
    await scan(admin, networkId);
    delivery = bodies(all())[2]!;
    expect(delivery.events.map((item) => item.event)).toEqual(["device.back"]);
    expect(delivery.events[0]!.text).toBe("sw62.example.com: status unreachable → up");
    expect(hook.received.filter((item) => item.path === "/hook/ok/off")).toEqual([]);
  });

  it("sends each new event once for its change, in every format, and nothing new to an endpoint that did not choose it (#263)", async () => {
    const router = (state: number, version = "17.6.5", serial = "LAB0000W001"): FakeAgent =>
      syntheticDevice({
        sysName: "rtr61.example.com",
        sysObjectId: "1.3.6.1.4.1.9.1.1",
        sysDescr: `Cisco IOS Software, ISR4000 Software (X86_64_LINUX_IOSD-UNIVERSALK9-M), Version ${version}`,
        model: "ISR4451-X",
        serial,
        community: COMMUNITY,
        interfaces: [{ ifIndex: 1, name: "GigabitEthernet0/0/0", ip: SW1 }],
        bgp: [{ remote: "203.0.113.61", as: 64500, state, id: "203.0.113.61" }],
      });
    const agents: Record<string, FakeAgent> = { [SW1]: router(6) };
    let answersTcp = true;
    const { admin } = await setup({ snmpFactory: fakeSnmpFactory(agents), tcpProbe: (address, port) => Promise.resolve(answersTcp && address === SW1 && port === 22 ? "open" : "silent") });
    const hook = await receiver();
    const chosen = ["device.back", "device.no_access", "device.unreachable", "os.changed", "serial.changed", "peer.down", "peer.up"];
    for (const format of ["json", "slack", "teams"]) await createHook(admin, `${hook.url}/hook/ok/${format}`, { name: format, format, events: chosen });
    // As an endpoint saved before these events existed.
    await createHook(admin, `${hook.url}/hook/ok/old`, { name: "Old", events: ["device.new", "device.unreachable", "device.back", "device.stale", "device.removed", "link.lost", "config.changed", "host_key.changed"] });
    const credential = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } });
    const network = await admin.post("/api/networks").send({ name: "WAN", targets: SW1, snmpTimeoutMs: 250, snmpCredentialIds: [credential.body.credential.id] });
    const networkId = network.body.network.id as number;
    /** What one scan sent: the JSON endpoint's events, checked against the other two formats. */
    const told = async () => {
      hook.received.splice(0);
      expect(await scan(admin, networkId)).toBe("completed");
      const at = (path: string) => hook.received.filter((item) => item.path === `/hook/ok/${path}`);
      expect(at("json").length).toBeLessThanOrEqual(1);
      expect([at("slack").length, at("teams").length]).toEqual([at("json").length, at("json").length]);
      const events = bodies(at("json")).flatMap((item) => item.events);
      for (const event of events) {
        expect((JSON.parse(at("slack")[0]!.body).text as string).split(event.text)).toHaveLength(2);
        expect(at("teams")[0]!.body).toContain(event.text);
      }
      return events.map((event) => `${event.event}: ${event.text}`);
    };
    const old = () => bodies(hook.received.filter((item) => item.path === "/hook/ok/old")).flatMap((item) => item.events.map((event) => event.event));

    expect(await told()).toEqual([]);
    agents[SW1] = router(1, "17.9.4a", "LAB0000W002");
    expect(await told()).toEqual([
      "os.changed: rtr61.example.com: OS version 17.6.5 → 17.9.4a",
      "serial.changed: rtr61.example.com: serial number LAB0000W001 → LAB0000W002: the hardware may have been replaced",
      expect.stringMatching(/^peer\.down: rtr61\.example\.com: routing peer BGP .*203\.0\.113\.61.* down$/),
    ]);
    expect(old()).toEqual([]);
    expect(await told()).toEqual([]);
    agents[SW1] = router(6, "17.9.4a", "LAB0000W002");
    expect(await told()).toEqual([expect.stringMatching(/^peer\.up: /)]);

    // SNMP goes away while SSH's port still answers, then everything, then only the port again.
    delete agents[SW1];
    expect(await told()).toEqual(["device.no_access: rtr61.example.com: status up → no management access"]);
    expect(old()).toEqual([]);
    answersTcp = false;
    expect(await told()).toEqual(["device.unreachable: rtr61.example.com: status no management access → unreachable"]);
    answersTcp = true;
    expect(await told()).toEqual(["device.back: rtr61.example.com: status unreachable → no management access"]);
    expect(old()).toEqual(["device.back"]);
  });

  it("tells an endpoint that a device presented a different SSH host key", async () => {
    let hostKey = "SHA256:placeholderkeyA";
    const runner: SshRunner = {
      async run(_host, _port, _credential, _commands, knownHostKey) {
        if (knownHostKey && knownHostKey !== hostKey) throw new HostKeyMismatchError();
        return { hostKey, outputs: { [SSH_COMMANDS.cdp]: "", [SSH_COMMANDS.lldp]: "" } };
      },
    };
    const quiet = syntheticDevice({ sysName: "edge9.example.com", sysObjectId: "1.3.6.1.4.1.9.1.1", sysDescr: "Cisco IOS Software, Version 15.2(7)E8", community: COMMUNITY, interfaces: [{ ifIndex: 1, name: "GigabitEthernet0/1", ip: "203.0.113.61" }] });
    const { admin } = await setup({ snmpFactory: fakeSnmpFactory({ "203.0.113.61": quiet }), sshRunner: runner });
    const hook = await receiver();
    await createHook(admin, `${hook.url}/hook/ok`, { events: ["host_key.changed"] });
    const snmp = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } });
    const ssh = await admin.post("/api/credentials").send({ kind: "ssh", name: "Lab SSH", username: "netops", secrets: { secret: "placeholder-ssh-pass" } });
    const network = await admin.post("/api/networks").send({ name: "Edge", targets: "203.0.113.61", snmpTimeoutMs: 250, snmpCredentialIds: [snmp.body.credential.id], sshCredentialIds: [ssh.body.credential.id], sshMode: "always" });
    const networkId = network.body.network.id as number;
    await scan(admin, networkId);
    expect(hook.received).toEqual([]);

    hostKey = "SHA256:placeholderkeyB";
    await scan(admin, networkId);
    expect(bodies(hook.received)).toEqual([
      expect.objectContaining({
        summary: "1 SSH host key changed",
        events: [
          {
            event: "host_key.changed",
            text: "edge9.example.com: presented a different SSH host key than the one stored. NerdPoll did not sign in.",
            device: expect.objectContaining({ name: "edge9.example.com", address: "203.0.113.61" }),
            // No NerdGram connection draws Edge (#138).
            nerdgram: [],
          },
        ],
      }),
    ]);
    expect(hook.received[0]!.body).not.toContain("placeholderkey");
  });

  it("tells an endpoint that a cloud scan failed, and which scopes could not be read", async () => {
    const account = labAwsAccount();
    const { admin } = await setup({ awsApi: fakeAwsFactory([account]) });
    const hook = await receiver();
    await createHook(admin, `${hook.url}/hook/ok`, { events: ["scan.failed", "cloud.failing"] });
    const credential = await admin.post("/api/credentials").send({ kind: "aws", name: "Lab AWS", username: LAB_AWS_ACCESS_KEY_ID, secrets: { secret: LAB_AWS_SECRET } });
    const create = (name: string, cloudScope: string) => admin.post("/api/networks").send({ name, kind: "aws", cloudCredentialId: credential.body.credential.id, cloudScope });

    const partial = (await create("Partly", "us-east-1\neu-west-1")).body.network.id as number;
    expect(await scan(admin, partial)).toBe("completed");
    expect(bodies(hook.received)[0]).toEqual(
      expect.objectContaining({
        network: { id: partial, name: "Partly" },
        summary: "1 cloud read failing",
        events: [{ event: "cloud.failing", text: "Partly: could not read eu-west-1. See the scan's log.", subject: "eu-west-1" }],
      }),
    );

    const failing = (await create("Refused", "eu-west-1")).body.network.id as number;
    expect(await scan(admin, failing)).toBe("failed");
    const failed = bodies(hook.received)[1]!;
    expect(failed.run).toEqual(expect.objectContaining({ status: "failed" }));
    expect(failed.summary).toBe("1 scan failed, 1 cloud read failing");
    expect(failed.events.map((item) => item.text)).toEqual([
      "Scan failed: No region could be read. See the log for each region's error.",
      "Refused: could not read eu-west-1. See the scan's log.",
    ]);
    expect(JSON.stringify(hook.received)).not.toContain(LAB_AWS_SECRET);
  });

  it("tells an endpoint that a NerdGram sync failed", async () => {
    const agents: Record<string, FakeAgent> = { [SW1]: sw(1) };
    const { admin } = await setup({ snmpFactory: fakeSnmpFactory(agents) });
    const hook = await receiver();
    await createHook(admin, `${hook.url}/hook/ok`, { events: ["sync.failed"] });
    const credential = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } });
    const network = await admin.post("/api/networks").send({ name: "Core", targets: SW1, snmpTimeoutMs: 250, snmpCredentialIds: [credential.body.credential.id] });
    const networkId = network.body.network.id as number;
    await scan(admin, networkId);
    const edge = await admin.post("/api/networks").send({ name: "Edge", targets: "192.0.2.99", snmpCredentialIds: [credential.body.credential.id] });
    // NerdGram answers 500 at this address. The connection also has a combined diagram (#54) of Core and Edge.
    const consumer = await admin.post("/api/nerdgram").send({
      name: "Main",
      baseUrl: `${hook.url}/hook/fail`,
      allowHttp: true,
      token: "ngp_placeholder_webhook_token",
      folder: "NerdPoll",
      view: "l2",
      combined: { name: "Core and Edge", networkIds: [networkId, edge.body.network.id] },
    });
    const sync = await admin.post(`/api/nerdgram/${consumer.body.consumer.id}/sync`).send({ networkId });
    expect(sync.body.results.map((result: { ok: boolean; networkId: number | null }) => [result.networkId, result.ok])).toEqual([
      [networkId, false],
      [null, false],
    ]);
    await test!.ctx.webhooks.idle();
    const delivered = bodies(hook.received.filter((item) => item.path === "/hook/ok"));
    expect(delivered).toEqual([
      expect.objectContaining({
        network: { id: networkId, name: "Core" },
        run: null,
        summary: "1 NerdGram sync failed",
        events: [expect.objectContaining({ event: "sync.failed", subject: "Main", text: expect.stringMatching(/^Main: Core: /) })],
      }),
      // The combined diagram belongs to no one network.
      expect.objectContaining({
        network: null,
        run: null,
        summary: "1 NerdGram sync failed",
        events: [expect.objectContaining({ event: "sync.failed", subject: "Main", text: expect.stringMatching(/^Main: Core and Edge: /) })],
      }),
    ]);
    expect(JSON.stringify(delivered)).not.toContain("ngp_placeholder_webhook_token");
  });
});

describe("webhook payloads", () => {
  const batch = (n: number): WebhookBatch => ({
    network: { id: 1, name: "HQ <lab> & co" },
    run: { id: 9, status: "completed" },
    events: Array.from({ length: n }, (_, index) => ({ event: "device.new" as const, text: `sw${index}.example.com: found` })),
  });

  it("lists at most 50 events and counts the rest", () => {
    const json = JSON.parse(buildPayload("json", batch(53), 7, "2026-01-01T00:00:00.000Z").body);
    expect(json.events).toHaveLength(50);
    expect(json.more).toBe(3);
    expect(json.summary).toBe("53 new devices");
    const slack = JSON.parse(buildPayload("slack", batch(53), 7, "2026-01-01T00:00:00.000Z").body).text as string;
    expect(slack.split("\n")).toHaveLength(52);
    expect(slack.split("\n").at(-1)).toBe("• and 3 more.");
    expect(slack.split("\n")[0]).toBe("*NerdPoll1337 · HQ &lt;lab&gt; &amp; co: 53 new devices*");
  });

  it("signs <t>.<body> with HMAC-SHA256", () => {
    const expected = createHmac("sha256", "k").update("1700000000.{}").digest("hex");
    expect(signature("k", "{}", 1_700_000_000)).toBe(`t=1700000000,v1=${expected}`);
  });

  it("maps change events to webhook events and leaves the rest out", () => {
    const change = (kind: ChangeEvent["kind"], before = "", after = ""): ChangeEvent => ({ kind, deviceId: 4, otherDeviceId: null, deviceName: "sw1.example.com", subject: "", before, after });
    const events = eventsFromChanges(
      [change("device_found"), change("device_status", "up", "unreachable"), change("device_status", "unreachable", "up"), change("device_status", "up", "no management access"), change("device_stale"), change("device_removed"), change("os_changed", "1", "2"), change("device_seen_again")],
      () => "192.0.2.4",
    );
    expect(events.map((item) => item.event)).toEqual(["device.new", "device.unreachable", "device.back", "device.no_access", "device.stale", "device.removed", "os.changed"]);
    expect(events[0]!.device).toEqual({ id: 4, name: "sw1.example.com", address: "192.0.2.4" });
    expect(summarizeEvents(events)).toBe("1 new device, 1 device unreachable, 1 device back, 1 device stale, 1 device removed, 1 device without management access, 1 OS version changed");
  });

  it("says for every kind of change which events it can be, or that it has none on purpose (#263)", () => {
    const none: ChangeKind[] = ["device_moved", "device_seen_again", "host_key_changed", "interface_added", "interface_removed", "interface_status", "interface_addresses", "link_gained", "hybrid_link_gained", "spanning_tree_changed", "crypto_endpoint_new", "crypto_endpoint_gone", "crypto_certificate_changed", "cabling_differs", "cabling_cleared", "ipplan_differs", "ipplan_cleared"];
    expect(Object.keys(CHANGE_WEBHOOKS).sort()).toEqual([...CHANGE_KINDS].sort());
    expect(CHANGE_KINDS.filter((kind) => CHANGE_WEBHOOKS[kind] === null)).toEqual(none);
    for (const names of Object.values(CHANGE_WEBHOOKS)) for (const name of names ?? []) expect(WEBHOOK_EVENTS).toContain(name);
    // docs/webhooks.md names each kind that has none.
    const guide = readFileSync(new URL("../../docs/webhooks.md", import.meta.url), "utf8");
    const listed = guide.slice(guide.indexOf("### Changes that send nothing"));
    for (const kind of none) expect(listed, kind).toContain(`\`${kind}\``);
    for (const name of WEBHOOK_EVENTS) expect(guide, name).toContain(`| \`${name}\` |`);
  });

  it("tells of routing peers, hardware, and serial numbers, but not of the sessions of a device that is gone (#263)", () => {
    const change = (kind: ChangeKind, deviceId: number, subject: string, before = "", after = ""): ChangeEvent => ({ kind, deviceId, otherDeviceId: null, deviceName: `rtr${deviceId}`, subject, before, after });
    const events = eventsFromChanges(
      [
        change("serial_changed", 1, "", "LAB1", "LAB2"),
        change("component_added", 1, "PSU 2", "", "PWR-1"),
        change("component_removed", 1, "PSU 1", "PWR-1", ""),
        change("component_replaced", 1, "SFP 1", "a", "b"),
        change("peer_down", 1, "BGP 192.0.2.9 (AS 64500)", "up", "down"),
        change("peer_down", 1, "OSPF 192.0.2.8", "up", "gone"),
        change("peer_up", 1, "BGP 192.0.2.7 (AS 64500)", "down", "up"),
        // Seen for the first time, and one that was no longer reported and is back.
        change("peer_up", 1, "BGP 192.0.2.6 (AS 64500)", "", "up"),
        change("peer_up", 1, "OSPF 192.0.2.5", "", "up"),
        // rtr2 does not answer, and rtr3 gives no access: their sessions are not news of their own.
        change("device_status", 2, "", "up", "unreachable"),
        change("peer_down", 2, "BGP 192.0.2.1 (AS 64500)", "up", "gone"),
        change("device_status", 3, "", "unreachable", "no management access"),
        change("peer_down", 3, "BGP 192.0.2.1 (AS 64500)", "up", "gone"),
      ],
      () => "",
      (item) => item.subject === "OSPF 192.0.2.5",
    );
    expect(events.map((item) => [item.event, item.text])).toEqual([
      ["serial.changed", "rtr1: serial number LAB1 → LAB2: the hardware may have been replaced"],
      ["hardware.changed", "rtr1: hardware added: PSU 2 (PWR-1)"],
      ["hardware.changed", "rtr1: hardware removed: PSU 1 (PWR-1)"],
      ["hardware.changed", "rtr1: hardware replaced: SFP 1, a → b"],
      ["peer.down", "rtr1: routing peer BGP 192.0.2.9 (AS 64500) down"],
      ["peer.down", "rtr1: routing peer OSPF 192.0.2.8 down: no longer reported"],
      ["peer.up", "rtr1: routing peer BGP 192.0.2.7 (AS 64500) up"],
      ["peer.up", "rtr1: routing peer OSPF 192.0.2.5 up"],
      ["device.unreachable", "rtr2: status up → unreachable"],
      ["device.back", "rtr3: status unreachable → no management access"],
    ]);
  });

  it("sends a limited endpoint only the events of its networks and sites (#272)", async () => {
    const agents: Record<string, FakeAgent> = { [SW1]: sw(1), [SW2]: sw(2) };
    const { admin } = await setup({ snmpFactory: fakeSnmpFactory(agents) });
    const hook = await receiver();
    const credential = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } });
    const network = async (name: string, site: string, targets: string) =>
      (await admin.post("/api/networks").send({ name, site, targets, snmpTimeoutMs: 250, snmpCredentialIds: [credential.body.credential.id] })).body.network.id as number;
    const hq = await network("HQ", "Main", SW1);
    const branch = await network("Branch", "Annex", SW2);
    const events = ["device.new", "device.removed", "link.lost", "scan.failed", "node.offline", "crypto.certificate_expiring"];
    await createHook(admin, `${hook.url}/hook/ok/all`, { name: "All", events });
    await createHook(admin, `${hook.url}/hook/ok/hq`, { name: "HQ only", events, allNetworks: false, networkIds: [hq] });
    await createHook(admin, `${hook.url}/hook/ok/annex`, { name: "Annex only", events, sites: ["Annex"] });
    await createHook(admin, `${hook.url}/hook/ok/neither`, { name: "HQ at Annex", events, allNetworks: false, networkIds: [hq], sites: ["Annex"] });
    await scan(admin, hq);
    await scan(admin, branch);
    const got = (path: string) => bodies(hook.received.filter((item) => item.path === `/hook/ok/${path}`)).flatMap((body) => body.events.map((event) => event.text));
    expect(got("all")).toHaveLength(2);
    expect(got("hq")).toEqual([expect.stringContaining("sw61.example.com")]);
    expect(got("annex")).toEqual([expect.stringContaining("sw62.example.com")]);
    expect(got("neither")).toEqual([]);

    const { webhooks, devices } = test!.ctx;
    const [one, two] = [devices.byIp(SW1)!.id, devices.byIp(SW2)!.id];
    const tell = async (batch: WebhookBatch) => {
      const before = hook.received.length;
      webhooks.notify(batch);
      await webhooks.idle();
      const sent = hook.received.slice(before);
      expect(sent.map((item) => item.body).join()).not.toContain("deviceIds");
      return sent.map((item) => item.path.replace("/hook/ok/", "")).sort();
    };
    const at = (id: number, name: string) => ({ network: { id, name }, run: null });
    // About no device: the network's site.
    expect(await tell({ ...at(branch, "Branch"), events: [{ event: "scan.failed", text: "Scan failed" }] })).toEqual(["all", "annex"]);
    expect(await tell({ ...at(branch, "Branch"), events: [{ event: "device.removed", text: "gone", device: { id: null, name: "gone", address: "" } }] })).toEqual(["all", "annex"]);
    // A link is at the site of either end.
    expect(await tell({ ...at(hq, "HQ"), events: [{ event: "link.lost", text: "lost", device: { id: one, name: "sw61", address: SW1 }, deviceIds: [one, two] }] })).toEqual(["all", "annex", "hq", "neither"]);
    // The whole installation's: everyone who chose it. One with a device and no network is in the device's.
    expect(await tell({ network: null, run: null, events: [{ event: "node.offline", text: "offline" }] })).toEqual(["all", "annex", "hq", "neither"]);
    expect(await tell({ network: null, run: null, events: [{ event: "link.lost", text: "lost", device: { id: two, name: "sw62", address: SW2 } }] })).toEqual(["all", "annex"]);

    // A test goes out whatever the limits.
    const list = (await admin.get("/api/webhooks")).body.items as { id: number; name: string; networkIds: number[]; allNetworks: boolean; sites: string[] }[];
    const only = list.find((item) => item.name === "HQ only")!;
    expect(only).toMatchObject({ allNetworks: false, networkIds: [hq], sites: [] });
    expect((await admin.post(`/api/webhooks/${only.id}/test`)).body.ok).toBe(true);
    // A change that leaves the limits out keeps them.
    const body = hookBody("", { name: "HQ only", events });
    expect((await admin.put(`/api/webhooks/${only.id}`).send(body)).body.webhook).toMatchObject({ allNetworks: false, networkIds: [hq] });
    expect((await admin.put(`/api/webhooks/${only.id}`).send({ ...body, allNetworks: false, networkIds: [] })).status).toBe(400);
    expect((await admin.put(`/api/webhooks/${only.id}`).send({ ...body, networkIds: [999] })).body.error).toBe("networkIds: Network 999 does not exist.");
    // With its only network deleted, it gets nothing rather than everything, also after such a change.
    await admin.delete(`/api/networks/${hq}`);
    expect((await admin.put(`/api/webhooks/${only.id}`).send(body)).body.webhook).toMatchObject({ allNetworks: false, networkIds: [] });
    expect(await tell({ ...at(branch, "Branch"), events: [{ event: "scan.failed", text: "Scan failed" }] })).toEqual(["all", "annex"]);
    expect((await admin.put(`/api/webhooks/${only.id}`).send({ ...body, allNetworks: true })).body.webhook).toMatchObject({ allNetworks: true });
  });

  it("adds migration 16", () => {
    const migration = MIGRATIONS.find((item) => item.id === 16);
    expect(migration?.name).toBe("Webhooks");
    const db = new Database(":memory:");
    expect(db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'webhook%' ORDER BY name").map((row) => row.name)).toEqual(["webhook_deliveries", "webhooks"]);
    db.close();
  });
});
