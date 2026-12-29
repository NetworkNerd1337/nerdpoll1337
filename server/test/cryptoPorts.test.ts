// Wider port coverage and scheduled crypto scans (#92): the port tiers and
// their lists, custom ports and ranges, the estimate before a wide scan, a
// scan of each tier against the lab's app1 (cryptoLab.ts), what changed since
// the scan before, and crypto scans on their own schedule.
import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ALL_PORTS, CRYPTO_PORTS, EXTENDED_PORTS, MAX_CUSTOM_PORTS, parseCustomPorts, portCount, portsFor, portService } from "../src/crypto/ports.js";
import { startDueCryptoScans } from "../src/scheduler.js";
import { APP_ADDRESS, startCryptoLab, type CryptoLab } from "./cryptoLab.js";
import { adminAgent, makeTestApp, userAgent, type TestApp } from "./helpers.js";

const DAY = 86_400_000;

let lab: CryptoLab | undefined;
let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
  await lab?.close();
  lab = undefined;
});

/** A NerdPoll with the crypto lab, fast crypto limits, and a network of app1 alone that allows crypto scans. */
async function appNetwork() {
  lab = await startCryptoLab();
  test = await makeTestApp({ cryptoProbe: lab.probe });
  const admin = await adminAgent(test);
  const snmp = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: "placeholder-community" } });
  expect((await admin.put("/api/settings").send({ cryptoConnectionsPerSecond: 500, cryptoMaxInFlight: 64, cryptoPerHost: 8, cryptoTimeoutMs: 2000 })).status).toBe(200);
  const body = { name: "Apps", targets: APP_ADDRESS, snmpCredentialIds: [snmp.body.credential.id] };
  const created = await admin.post("/api/networks").send({ ...body, cryptoAllowed: true });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const networkId = created.body.network.id as number;
  const ctx = test.ctx;
  /** Save the network's crypto settings, everything else as created. */
  const save = async (crypto: Record<string, unknown>) => admin.put(`/api/networks/${networkId}`).send({ ...body, ...crypto });
  /** Run a crypto scan of every target address and wait for it; returns the scan, its log, and its changes. */
  const scan = async () => {
    const started = await admin.post(`/api/networks/${networkId}/crypto-scan`).send({ scope: "all" });
    expect(started.status, JSON.stringify(started.body)).toBe(202);
    await ctx.cryptoScans.idle();
    return (await admin.get(`/api/crypto/scans/${started.body.scan.id}`)).body as { scan: Record<string, unknown>; log: string; changes: Record<string, unknown>[] };
  };
  const ports = async () =>
    ((await admin.get(`/api/crypto/endpoints?networkId=${networkId}`)).body.items as { port: number; tls: boolean }[]).map((endpoint) => endpoint.port).sort((a, b) => a - b);
  return { admin, networkId, body, ctx, save, scan, ports };
}

describe("port tiers", () => {
  it("lists the extended ports once each, in order, none of them in the default list, and docs/crypto.md lists the same", () => {
    const ports = EXTENDED_PORTS.map((entry) => entry.port);
    expect(new Set(ports).size).toBe(ports.length);
    expect([...ports].sort((a, b) => a - b)).toEqual(ports);
    const defaults = new Set(CRYPTO_PORTS.map((entry) => entry.port));
    expect(ports.filter((port) => defaults.has(port))).toEqual([]);
    expect(ports).toEqual(expect.arrayContaining([2222, 5000, 6379, 8200, 9042, 15671, 26257]));
    const doc = readFileSync(join(import.meta.dirname, "..", "..", "docs", "crypto.md"), "utf8");
    const start = doc.indexOf("### Extended ports");
    expect(start).toBeGreaterThan(0);
    // To the next heading: the UDP ports follow.
    const section = doc.slice(start, doc.slice(start + 1).search(/\n##+ /) + start + 1);
    const documented = [...section.matchAll(/^\| (\d+) \| ([^|]+) \|/gm)].map((match) => ({ port: Number(match[1]), service: match[2]!.trim() }));
    expect(documented).toEqual(EXTENDED_PORTS);
    expect(portService(15671)).toBe("RabbitMQ management over TLS");
    expect(portService(8050)).toBe("TCP 8050");
  });

  it("reads custom ports and ranges, and says what is wrong with each item", () => {
    expect(parseCustomPorts("8000-8003, 9999\n443;8001")).toEqual({ ports: [443, 8000, 8001, 8002, 8003, 9999], errors: [] });
    expect(parseCustomPorts("").ports).toEqual([]);
    expect(parseCustomPorts("0").errors).toEqual(["0: a port is from 1 to 65535."]);
    expect(parseCustomPorts("65536").errors).toEqual(["65536: a port is from 1 to 65535."]);
    expect(parseCustomPorts("9000-8000").errors).toEqual(["9000-8000: a range runs from the lower port to the higher."]);
    expect(parseCustomPorts("https").errors).toEqual(['"https" is not a port or a range such as 8000-8100.']);
    expect(parseCustomPorts("1-5000").errors).toEqual(["1-5000: that is 5000 ports, more than the 4096 a custom list takes. Choose All ports instead."]);
    expect(parseCustomPorts("1-4000, 10000-10200").errors).toEqual([`That is more than ${MAX_CUSTOM_PORTS} ports, the most a custom list takes. Choose All ports instead.`]);
    expect(parseCustomPorts(`1-${MAX_CUSTOM_PORTS}`)).toMatchObject({ errors: [] });
  });

  it("tries the default list first, then what the tier adds, each port once", () => {
    expect(portsFor("default", "8050").map((entry) => entry.port)).toEqual(CRYPTO_PORTS.map((entry) => entry.port));
    const extended = portsFor("extended", "");
    expect(extended).toHaveLength(CRYPTO_PORTS.length + EXTENDED_PORTS.length);
    expect(extended.slice(CRYPTO_PORTS.length)).toEqual(EXTENDED_PORTS);
    // 443 and 8006 are in the default list already, so each is tried once.
    const custom = portsFor("custom", "443, 8000-8100");
    expect(custom).toHaveLength(CRYPTO_PORTS.length + 100);
    expect(custom.at(-1)).toEqual({ port: 8100, service: "TCP 8100" });
    const all = portsFor("all", "");
    expect(all).toHaveLength(ALL_PORTS);
    expect(all[0]).toEqual({ port: 1, service: "TCP 1" });
    expect(all[442]).toEqual({ port: 443, service: "HTTPS" });
    expect(portCount("all", "")).toBe(65535);
    expect(portCount("custom", "9999")).toBe(CRYPTO_PORTS.length + 1);
  });
});

describe("network crypto settings", () => {
  it("validates the tier, the custom ports, and the schedule, and returns them with the network", async () => {
    const { admin, networkId, body, save } = await appNetwork();
    const fail = async (crypto: Record<string, unknown>) => (await save(crypto)).body.error as string;
    expect(await fail({ cryptoPortTier: "custom" })).toBe("cryptoCustomPorts: Add the ports or ranges to scan, such as 8000-8100, 9999.");
    expect(await fail({ cryptoPortTier: "custom", cryptoCustomPorts: "0-10" })).toBe("cryptoCustomPorts: 0-10: a port is from 1 to 65535.");
    expect(await fail({ cryptoPortTier: "custom", cryptoCustomPorts: "70000" })).toBe("cryptoCustomPorts: 70000: a port is from 1 to 65535.");
    expect(await fail({ cryptoPortTier: "custom", cryptoCustomPorts: "1-65535" })).toBe(
      "cryptoCustomPorts: 1-65535: that is 65535 ports, more than the 4096 a custom list takes. Choose All ports instead.",
    );
    expect(await fail({ cryptoPortTier: "every" })).toMatch(/^cryptoPortTier: /);
    expect(await fail({ cryptoScheduleEnabled: true, cryptoScheduleMinutes: 30 })).toMatch(/^cryptoScheduleMinutes: /);

    const saved = await save({ cryptoPortTier: "custom", cryptoCustomPorts: "8000-8100, 9999", cryptoScheduleEnabled: true, cryptoScheduleMinutes: 1440, cryptoScheduleScope: "all" });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.network).toMatchObject({
      cryptoAllowed: true,
      cryptoPortTier: "custom",
      cryptoCustomPorts: "8000-8100, 9999",
      cryptoScheduleEnabled: true,
      cryptoScheduleMinutes: 1440,
      cryptoScheduleScope: "all",
      cryptoLastRunAt: null,
    });
    const next = Date.parse(saved.body.network.cryptoNextRunAt as string);
    expect(Math.abs(next - (Date.now() + DAY))).toBeLessThan(60_000);
    // Saving again with the same schedule keeps the time of the next run.
    expect((await save({ cryptoPortTier: "extended", cryptoScheduleEnabled: true, cryptoScheduleMinutes: 1440, cryptoScheduleScope: "all" })).body.network.cryptoNextRunAt).toBe(
      saved.body.network.cryptoNextRunAt,
    );

    // A body without the crypto fields, as a script written before #92 sends, keeps them as they are.
    const unchanged = await admin.put(`/api/networks/${networkId}`).send({ ...body, description: "Application servers" });
    expect(unchanged.status, JSON.stringify(unchanged.body)).toBe(200);
    expect(unchanged.body.network).toMatchObject({ description: "Application servers", cryptoPortTier: "extended", cryptoScheduleEnabled: true, cryptoScheduleMinutes: 1440, cryptoScheduleScope: "all" });

    // Revoking the authorization stops the schedule too.
    const revoked = await save({ cryptoAllowed: false });
    expect(revoked.body.network).toMatchObject({ cryptoAllowed: false, cryptoScheduleEnabled: false, cryptoNextRunAt: null });
    expect(await fail({ cryptoScheduleEnabled: true })).toBe(
      "cryptoScheduleEnabled: Allow crypto scans of the network first. A scheduled crypto scan needs the same authorization as one started by hand.",
    );
    // A new network may allow crypto scans and schedule them at once; a cloud network may not schedule one.
    const both = await admin.post("/api/networks").send({ ...body, name: "Apps 2", cryptoAllowed: true, cryptoScheduleEnabled: true });
    expect(both.status, JSON.stringify(both.body)).toBe(201);
    expect(both.body.network).toMatchObject({ cryptoScheduleEnabled: true, cryptoScheduleMinutes: 10080, cryptoScheduleScope: "devices", cryptoPortTier: "default" });
    expect(networkId).toBeGreaterThan(0);
  });

  it("estimates a scan before it is saved or started: connections, and time at the current rate", async () => {
    const { admin, networkId, body, save } = await appNetwork();
    const plan = async (query: string) => (await admin.get(`/api/networks/${networkId}/crypto-plan?scope=all${query}`)).body as Record<string, unknown>;
    expect(await plan("")).toEqual({ scope: "all", portTier: "default", addresses: 1, devices: 0, ports: 61, connections: 61, udpPorts: 0, datagrams: 0, perSecond: 500, seconds: 1, nodes: [], error: "" });
    expect(await plan("&portTier=extended")).toMatchObject({ portTier: "extended", ports: 61 + EXTENDED_PORTS.length, connections: 61 + EXTENDED_PORTS.length });
    expect(await plan(`&portTier=custom&customPorts=${encodeURIComponent("8000-8100, 9999")}`)).toMatchObject({ portTier: "custom", ports: 162, connections: 162 });
    expect(await plan("&portTier=custom&customPorts=0")).toMatchObject({ ports: 0, connections: 0, error: "0: a port is from 1 to 65535." });
    expect(await plan("&portTier=custom")).toMatchObject({ ports: 0, error: "Add the ports or ranges to scan." });

    // All ports of 254 addresses at 100 a second: 16,645,890 connections, about 46 hours.
    expect((await admin.put("/api/settings").send({ cryptoConnectionsPerSecond: 100 })).status).toBe(200);
    expect((await save({ targets: "192.0.2.0/24", cryptoPortTier: "all" })).status).toBe(200);
    const wide = await plan("");
    expect(wide).toEqual({ scope: "all", portTier: "all", addresses: 254, devices: 0, ports: 65535, connections: 254 * 65535, udpPorts: 0, datagrams: 0, perSecond: 100, seconds: Math.ceil((254 * 65535) / 100), nodes: [], error: "" });
    expect((wide.seconds as number) / 3600).toBeCloseTo(46.24, 1);
    // The saved tier is what a scan uses; the query only counts another choice.
    expect(await plan("&portTier=default")).toMatchObject({ ports: 61, connections: 254 * 61 });
    expect(body.name).toBe("Apps");
  });

  it("estimates a crypto scan from the form, before a network is saved, and only for an administrator", async () => {
    const { admin } = await appNetwork();
    const estimate = async (sent: Record<string, unknown>) => (await admin.post("/api/networks/crypto-estimate").send(sent)).body as Record<string, unknown>;
    expect(await estimate({ targets: "192.0.2.0/24", exclusions: "192.0.2.0/26", portTier: "all" })).toEqual({
      addresses: 191,
      ports: 65535,
      connections: 191 * 65535,
      udpPorts: 0,
      datagrams: 0,
      perSecond: 500,
      seconds: Math.ceil((191 * 65535) / 500),
      tooMany: false,
      error: "",
    });
    expect(await estimate({ targets: "192.0.2.10\napp.example.com", portTier: "extended" })).toMatchObject({ addresses: 2, ports: 61 + EXTENDED_PORTS.length });
    // A crypto scan takes as many addresses as discovery does (#108): a /112 is 65,535 of them.
    expect(await estimate({ targets: "2001:db8::/115", portTier: "default" })).toMatchObject({ addresses: 8191, tooMany: false });
    expect(await estimate({ targets: "2001:db8::/112", portTier: "default" })).toMatchObject({ addresses: 65535, connections: 65535 * 61, tooMany: false });
    expect(await estimate({ targets: "192.0.2.10", portTier: "custom", customPorts: "9000-8000" })).toMatchObject({
      connections: 0,
      error: "9000-8000: a range runs from the lower port to the higher.",
    });
    expect(await estimate({ targets: "192.0.2.10", portTier: "custom" })).toMatchObject({ error: "Add the ports or ranges to scan." });
    expect(((await estimate({ targets: "192.0.2.300", portTier: "default" })).error as string).length).toBeGreaterThan(0);
    expect((await admin.post("/api/networks/crypto-estimate").send({ targets: "192.0.2.10", portTier: "every" })).status).toBe(400);
    const { agent: viewer } = await userAgent(test!, admin);
    expect((await viewer.post("/api/networks/crypto-estimate").send({ targets: "192.0.2.10", portTier: "all" })).status).toBe(403);
  });
});

describe("crypto scans of each tier", () => {
  it("finds what only the extended list or a custom range holds, and lists what changed since the scan before", async () => {
    const { save, scan, ports, admin, networkId } = await appNetwork();
    expect(networkId).toBeGreaterThan(0);

    // The default list: HTTPS on 443 only. A network's first scan has nothing to compare with.
    const first = await scan();
    expect(first.scan).toMatchObject({ status: "completed", portTier: "default", portsPerHost: 61, trigger: "manual", changes: null });
    expect(await ports()).toEqual([443]);
    expect(first.changes).toEqual([]);
    expect(first.log).toContain("Crypto scan of 1 address on 61 TCP ports (the network's targets and devices).");
    expect(first.log).not.toContain("Since the last crypto scan");

    // The extended list adds the RabbitMQ console on 15671.
    expect((await save({ cryptoPortTier: "extended" })).status).toBe(200);
    const extended = await scan();
    expect(extended.scan).toMatchObject({ status: "completed", portTier: "extended", portsPerHost: 61 + EXTENDED_PORTS.length, changes: { endpointsNew: 1, endpointsGone: 0, certificatesChanged: 0 } });
    expect(await ports()).toEqual([443, 15671]);
    expect(extended.changes).toEqual([
      { kind: "new", address: APP_ADDRESS, port: 15671, service: "RabbitMQ management over TLS", detail: expect.stringMatching(/^TLS, certificate app1\.example\.com, expires \d{4}-\d\d-\d\d$/), transport: "tcp", device: null, heldBy: [] },
    ]);
    expect(extended.log).toContain(`Crypto scan of 1 address on ${61 + EXTENDED_PORTS.length} TCP ports, the extended list (the network's targets and devices).`);
    expect(extended.log).toContain("Since the last crypto scan: 1 new endpoint, 0 endpoints gone, 0 certificates changed.");

    // A custom range finds the metrics endpoint on 8050, which no list holds. 15671 is not tried, so it stays as it was.
    expect((await save({ cryptoPortTier: "custom", cryptoCustomPorts: "8000-8100" })).status).toBe(200);
    const custom = await scan();
    expect(custom.scan).toMatchObject({ portTier: "custom", portsPerHost: 161, changes: { endpointsNew: 1, endpointsGone: 0, certificatesChanged: 0 } });
    expect(await ports()).toEqual([443, 8050, 15671]);
    expect(custom.changes).toEqual([expect.objectContaining({ kind: "new", port: 8050, service: "TCP 8050" })]);
    // 8006 is a default port, so the range adds 100.
    expect(custom.log).toContain("on 161 TCP ports, the default list and 100 custom ports");

    // app1 changes: HTTPS on 443 stops, and 15671 sends a renewed certificate.
    lab!.changeApp();
    expect((await save({ cryptoPortTier: "custom", cryptoCustomPorts: "8000-8100, 15671" })).status).toBe(200);
    const changed = await scan();
    expect(changed.scan).toMatchObject({ changes: { endpointsNew: 0, endpointsGone: 1, certificatesChanged: 1 } });
    expect(await ports()).toEqual([8050, 15671]);
    const expires = (der: Buffer) => new X509Certificate(der).validToDate.toISOString().slice(0, 10);
    expect(changed.changes).toEqual([
      {
        kind: "certificate",
        address: APP_ADDRESS,
        port: 15671,
        service: "RabbitMQ management over TLS",
        detail: `app1.example.com, expires ${expires(lab!.certs.app.der)} → app1.example.com, expires ${expires(lab!.certs.appRenewed.der)}`,
        transport: "tcp",
        device: null,
        heldBy: [],
      },
      { kind: "gone", address: APP_ADDRESS, port: 443, service: "HTTPS", detail: "was TLS", transport: "tcp", device: null, heldBy: [] },
    ]);
    expect(changed.log).toContain("Since the last crypto scan: 0 new endpoints, 1 endpoint gone, 1 certificate changed.");

    // The list of scans says the same.
    const listed = (await admin.get(`/api/crypto/scans?networkId=${networkId}`)).body.items as { portTier: string; changes: unknown }[];
    expect(listed.map((item) => item.portTier)).toEqual(["custom", "custom", "extended", "default"]);
    expect(listed[0]!.changes).toEqual({ endpointsNew: 0, endpointsGone: 1, certificatesChanged: 1 });
  });

  it("names an endpoint's device only from its own network, not another network's device at the same address", async () => {
    const { scan, admin, networkId, body, ctx } = await appNetwork();
    // Another network holds a device at app1's address, as a cloud load balancer or an overlapping private range does.
    const other = await admin.post("/api/networks").send({ ...body, name: "Other site" });
    expect(other.status, JSON.stringify(other.body)).toBe(201);
    const now = new Date().toISOString();
    ctx.db.run("INSERT INTO devices (network_id, management_ip, sys_name, first_seen_at, last_seen_at, last_polled_at) VALUES (?, ?, ?, ?, ?, ?)", [other.body.network.id, APP_ADDRESS, "other-lb.example.com", now, now, now]);
    await scan();
    const items = (await admin.get(`/api/crypto/endpoints?networkId=${networkId}`)).body.items as { port: number; device: unknown }[];
    expect(items.map((item) => [item.port, item.device])).toEqual([[443, null]]);
    const otherId = (ctx.db.get<{ id: number }>("SELECT id FROM devices WHERE management_ip = ?", [APP_ADDRESS]))!.id;
    expect((await admin.get(`/api/crypto/endpoints?deviceId=${otherId}`)).body.items).toEqual([]);
  });

  it("records the tier in the audit log, and a viewer reads the changes but cannot change the tier", async () => {
    const { save, scan, admin, networkId, body } = await appNetwork();
    expect((await save({ cryptoPortTier: "extended" })).status).toBe(200);
    await scan();
    const audit = (await admin.get("/api/audit?search=crypto.scan_start")).body.items as { detail: string }[];
    expect(audit[0]!.detail).toMatch(/^crypto scan \d+, every address, extended ports$/);
    const { agent: viewer } = await userAgent(test!, admin);
    expect((await viewer.put(`/api/networks/${networkId}`).send({ ...body, cryptoPortTier: "all" })).status).toBe(403);
    const scans = (await viewer.get(`/api/crypto/scans?networkId=${networkId}`)).body.items as { id: number }[];
    expect((await viewer.get(`/api/crypto/scans/${scans[0]!.id}`)).body.changes).toEqual([]);
  });
});

describe("scheduled crypto scans", () => {
  it("run when due, on the network's tier and scope, never twice at once nor with discovery, and list what changed", async () => {
    const { save, scan, admin, networkId, ctx } = await appNetwork();
    await scan();
    const saved = await save({ cryptoPortTier: "extended", cryptoScheduleEnabled: true, cryptoScheduleMinutes: 1440, cryptoScheduleScope: "all" });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const due = Date.parse(saved.body.network.cryptoNextRunAt as string);

    // Not yet due.
    expect(startDueCryptoScans(ctx, new Date(due - 60_000))).toBe(0);
    expect(ctx.crypto.activeScan(networkId)).toBeUndefined();

    // Due, but a discovery scan of the network is queued: it waits.
    const run = ctx.scans.create(networkId, "manual", "admin");
    expect(startDueCryptoScans(ctx, new Date(due + 1000))).toBe(0);
    ctx.scans.finish(run.id, "completed");

    // Due: it starts, as the scheduler, on the extended list, and the next is a day on.
    expect(startDueCryptoScans(ctx, new Date(due + 1000))).toBe(1);
    const active = ctx.crypto.activeScan(networkId)!;
    expect(active).toMatchObject({ trigger: "schedule", requested_by: "scheduler", scope: "all", port_tier: "extended" });
    // Due again while it runs: no second scan of the network, and its next run moves on.
    ctx.db.run("UPDATE networks SET crypto_next_run_at = ? WHERE id = ?", [new Date(due).toISOString(), networkId]);
    expect(startDueCryptoScans(ctx, new Date(due + 2000))).toBe(0);
    await ctx.cryptoScans.idle();
    const network = (await admin.get(`/api/networks/${networkId}`)).body.network;
    expect(network.cryptoLastRunAt).toBe(new Date(due + 2000).toISOString());
    expect(network.cryptoNextRunAt).toBe(new Date(due + 2000 + DAY).toISOString());
    expect(ctx.crypto.scans({ networkId, offset: 0, limit: 10 }).total).toBe(2);

    const detail = (await admin.get(`/api/crypto/scans/${active.id}`)).body;
    expect(detail.scan).toMatchObject({ status: "completed", trigger: "schedule", requestedBy: "scheduler", portTier: "extended", changes: { endpointsNew: 1, endpointsGone: 0, certificatesChanged: 0 } });
    expect(detail.log).toContain("Scheduled crypto scan of 1 address on");
    expect(detail.changes).toEqual([expect.objectContaining({ kind: "new", port: 15671 })]);
    const audit = (await admin.get("/api/audit?search=crypto.scan_start")).body.items as { detail: string; username: string }[];
    expect(audit[0]).toMatchObject({ detail: `crypto scan ${active.id}, scheduled, every address, extended ports`, username: "" });
  });

  it("says why a scheduled crypto scan could not start, and a schedule of discovered devices waits for discovery to find some", async () => {
    const { save, admin, networkId, ctx } = await appNetwork();
    const saved = await save({ cryptoScheduleEnabled: true, cryptoScheduleMinutes: 60, cryptoScheduleScope: "devices" });
    const due = Date.parse(saved.body.network.cryptoNextRunAt as string);
    expect(Math.abs(due - (Date.now() + 3_600_000))).toBeLessThan(60_000);
    expect(startDueCryptoScans(ctx, new Date(due + 1000))).toBe(1);
    const scans = (await admin.get(`/api/crypto/scans?networkId=${networkId}`)).body.items as Record<string, unknown>[];
    expect(scans[0]).toMatchObject({
      status: "failed",
      trigger: "schedule",
      error: "The network has no discovered devices yet. Run a discovery scan first, or scan every target address.",
    });
    const audit = (await admin.get("/api/audit?search=crypto.scan_start")).body.items as { detail: string }[];
    expect(audit[0]!.detail).toBe(`crypto scan ${scans[0]!.id as number}, scheduled, discovered devices; it could not start: The network has no discovered devices yet. Run a discovery scan first, or scan every target address.`);
    // The next is an hour on; nothing runs before it.
    expect(startDueCryptoScans(ctx, new Date(due + 2000))).toBe(0);
  });
});
