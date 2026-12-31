// Devices read again after a trap or a syslog message (#309): what a message says, which device it is from, how several
// become one scan, and that the scan leaves the rest of the network alone. Synthetic devices behind the SNMP seam, messages
// this test makes, and one real datagram on loopback.
import { createSocket, type Socket } from "node:dgram";
import { afterEach, describe, expect, it } from "vitest";
import { readSyslog, readTrap } from "../src/messages/read.js";
import type { MessageProtocol } from "../src/messages/service.js";
import { adminAgent, apiToken, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type TestApp } from "./helpers.js";

// --- making a trap ----------------------------------------------------------------

const tlv = (tag: number, content: Buffer) => Buffer.concat([Buffer.from(content.length < 128 ? [tag, content.length] : [tag, 0x82, content.length >> 8, content.length & 255]), content]);
const seq = (...parts: Buffer[]) => tlv(0x30, Buffer.concat(parts));
const int = (value: number) => tlv(0x02, Buffer.from(value > 0x7fff ? [0, value >> 16, (value >> 8) & 255, value & 255] : value > 127 ? [value >> 8, value & 255] : [value]));
const text = (value: string) => tlv(0x04, Buffer.from(value));
function oid(value: string): Buffer {
  const [a, b, ...rest] = value.split(".").map(Number) as [number, number, ...number[]];
  const bytes = [a * 40 + b, ...rest].flatMap((n) => {
    const out = [n & 127];
    for (let left = Math.floor(n / 128); left > 0; left = Math.floor(left / 128)) out.unshift((left & 127) | 128);
    return out;
  });
  return tlv(0x06, Buffer.from(bytes));
}
const TRAP_OID = "1.3.6.1.6.3.1.1.4.1.0";
const pdu = (trap: string, values: [string, Buffer][] = [], tag = 0xa7) =>
  tlv(tag, Buffer.concat([int(7), int(0), int(0), seq(seq(oid("1.3.6.1.2.1.1.3.0"), tlv(0x43, Buffer.from([1, 2, 3]))), seq(oid(TRAP_OID), oid(trap)), ...values.map(([name, value]) => seq(oid(name), value)))]));
const v2 = (trap: string, values: [string, Buffer][] = [], tag = 0xa7) => seq(int(1), text("placeholder-community"), pdu(trap, values, tag));
const v1 = (enterprise: string, generic: number, specific = 0, values: [string, Buffer][] = []) =>
  seq(int(0), text("placeholder-community"), tlv(0xa4, Buffer.concat([oid(enterprise), tlv(0x40, Buffer.from([192, 0, 2, 1])), int(generic), int(specific), tlv(0x43, Buffer.from([9])), seq(...values.map(([name, value]) => seq(oid(name), value)))])));
const v3 = (trap: string, flags: number) => seq(int(3), seq(int(1), int(1500), tlv(0x04, Buffer.from([flags])), int(3)), text("usm"), seq(text("engine"), text(""), pdu(trap)));

const LINK_DOWN = "1.3.6.1.6.3.1.1.5.3";

describe("what a message says", () => {
  it("reads traps of every version by their OID", () => {
    expect(readTrap(v2(LINK_DOWN))).toBe("link");
    expect(readTrap(v2("1.0.8802.1.1.2.0.0.1"))).toBe("neighbor");
    expect(readTrap(v2("1.3.6.1.4.1.12356.101.6.0.1003"))).toBe("configuration");
    expect(readTrap(v1("1.3.6.1.4.1.9.1.2494", 3))).toBe("link");
    expect(readTrap(v1("1.3.6.1.4.1.9.1.2494", 0))).toBe("restart");
    // SNMPv1 names an enterprise trap without the 0 of SNMPv2, or with it.
    expect(readTrap(v1("1.3.6.1.2.1.68", 6, 1))).toBe("redundancy");
    expect(readTrap(v1("1.3.6.1.2.1.68.0", 6, 1))).toBe("redundancy");
    expect(readTrap(v3(LINK_DOWN, 1))).toBe("link");
  });

  it("does not take a configuration that was only shown or saved for a change", () => {
    const cisco = "1.3.6.1.4.1.9.9.43.2.0.1";
    const to = (column: string, medium: number): [string, Buffer][] => [[`${column}.12`, int(medium)]];
    expect(readTrap(v2(cisco, to("1.3.6.1.4.1.9.9.43.1.1.6.1.5", 3)))).toBe("configuration");
    expect(readTrap(v2(cisco, to("1.3.6.1.4.1.9.9.43.1.1.6.1.5", 2)))).toBeNull();
    expect(readTrap(v2(cisco))).toBeNull();
    expect(readTrap(v1("1.3.6.1.4.1.9.9.43.2", 6, 1, to("1.3.6.1.4.1.9.9.43.1.1.6.1.5", 3)))).toBe("configuration");
    expect(readTrap(v2("1.3.6.1.4.1.25506.2.4.2.1", to("1.3.6.1.4.1.25506.2.4.1.1.7.1.5", 2)))).toBe("configuration");
    expect(readTrap(v2("1.3.6.1.4.1.2011.6.10.2.1", to("1.3.6.1.4.1.2011.6.10.1.1.7.1.5", 4)))).toBeNull();
  });

  it("leaves out what is encrypted, an inform, another trap, and what is no trap", () => {
    expect(readTrap(v3(LINK_DOWN, 3))).toBeNull();
    expect(readTrap(v2(LINK_DOWN, [], 0xa6))).toBeNull();
    // authenticationFailure.
    expect(readTrap(v2("1.3.6.1.6.3.1.1.5.5"))).toBeNull();
    const good = v2(LINK_DOWN);
    // Cut short anywhere, and with any one byte changed, it is an answer or none, never an error.
    for (let at = 0; at < good.length; at += 1) {
      expect(readTrap(good.subarray(0, at))).toBeNull();
      const bad = Buffer.from(good);
      bad[at] = bad[at]! ^ 0xff;
      expect(() => readTrap(bad)).not.toThrow();
    }
    expect(readTrap(Buffer.from("<189>1: %LINK-3-UPDOWN"))).toBeNull();
    expect(readTrap(Buffer.alloc(1400, 0x30))).toBeNull();
  });

  it("reads the vendors' own syslog lines", () => {
    const lines: [string, string | null][] = [
      ["<187>45: *Mar  1 00:01:02.003: %LINK-3-UPDOWN: Interface GigabitEthernet1/0/1, changed state to down", "link"],
      ["<189>46: %LINEPROTO-5-UPDOWN: Line protocol on Interface Gi1/0/1, changed state to up", "link"],
      ["<189>47: %SYS-5-CONFIG_I: Configured from console by example on vty0", "configuration"],
      ["<189>: 2026 Dec 31 10:00:00 UTC: %VSHD-5-VSHD_SYSLOG_CONFIG_I: Configured from vty by example", "configuration"],
      ["<189>: %ETHPORT-5-IF_DOWN_LINK_FAILURE: Interface Ethernet1/1 is down", "link"],
      ["<189>48: %OSPF-5-ADJCHG: Process 1, Nbr 192.0.2.9 on Vlan10 from FULL to DOWN", "neighbor"],
      ["<189>49: %BGP-5-ADJCHANGE: neighbor 192.0.2.9 Up", "neighbor"],
      ["<189>50: %HSRP-5-STATECHANGE: Vlan10 Grp 1 state Standby -> Active", "redundancy"],
      ["<166>%ASA-5-111010: User 'example', running 'CLI' from IP 192.0.2.8, executed 'write'", "configuration"],
      ["<166>%ASA-5-111008: User 'example' executed the 'terminal pager 0' command.", null],
      ["<28>Dec 31 10:00:00 sw1 mib2d[1]: SNMP_TRAP_LINK_DOWN: ifIndex 502, ifAdminStatus up(1)", "link"],
      ["<189>Dec 31 10:00:00 sw1 mgd[1]: UI_COMMIT: User 'example' requested 'commit' operation", "configuration"],
      ['<189>date=2026-12-31 devname="fw1" logdesc="Interface status changed" status="down"', "link"],
      ["<189>Dec 31 10:00:00 2026 sw2 %%10IFNET/3/PHY_UPDOWN: Physical state on the interface GigabitEthernet1/0/1 changed to down.", "link"],
      ["interface,info ether1 link down", "link"],
      ["<189>51: %SEC_LOGIN-5-LOGIN_SUCCESS: Login Success [user: example]", null],
      ["", null],
    ];
    for (const [line, topic] of lines) expect([line, readSyslog(Buffer.from(line))]).toEqual([line, topic]);
  });

  it("takes no time over a hostile line", () => {
    const started = performance.now();
    for (const part of ["Link status for interface ", "interface,a ", "%LINK-", "a", " "]) readSyslog(Buffer.from(part.repeat(65_000 / part.length)));
    expect(performance.now() - started).toBeLessThan(500);
  });
});

// --- the scan it starts -----------------------------------------------------------

const COMMUNITY = "placeholder-community";
const CORE = "192.0.2.1";
const EDGE = "192.0.2.2";
const SETTLE = 60;
const DOWN = v2(LINK_DOWN);
const CONFIGURED = Buffer.from("<189>47: %SYS-5-CONFIG_I: Configured from console by example on vty0");

let test: TestApp | undefined;
let sender: Socket | undefined;
afterEach(async () => {
  sender?.close();
  sender = undefined;
  await test?.close();
  test = undefined;
});

const device = (name: string, ip: string, neighbor: string, extra: { ifIndex: number; name: string; ip: string }[] = []) =>
  syntheticDevice({
    sysName: `${name}.example.com`, sysObjectId: "1.3.6.1.4.1.9.1.2494", sysDescr: "Cisco IOS Software, Version 17.9.4a", community: COMMUNITY,
    interfaces: [{ ifIndex: 1, name: "GigabitEthernet0/0/0", ip }, ...extra],
    lldp: [{ localPort: 1, remoteName: `${neighbor}.example.com`, remotePort: "Gi0/0/0" }],
  });

/** A free UDP port. */
async function freePort(): Promise<number> {
  const socket = createSocket("udp4");
  await new Promise<void>((resolve) => socket.bind(0, "127.0.0.1", resolve));
  const { port } = socket.address();
  await new Promise<void>((resolve) => socket.close(() => resolve()));
  return port;
}

async function setup(network: Record<string, unknown> = {}, minuteMs = 1) {
  const agents = { [CORE]: device("core1", CORE, "edge1", [{ ifIndex: 9, name: "Loopback0", ip: "198.51.100.1" }]), [EDGE]: device("edge1", EDGE, "core1") };
  const calls: string[] = [];
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory(agents, calls), messageTimings: { settleMs: SETTLE, minuteMs }, env: { NERDPOLL_MESSAGES_HOST: "127.0.0.1" } });
  const { ctx } = test;
  const admin = await adminAgent(test);
  const snmp = (await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } })).body.credential.id as number;
  const body = { name: "HQ", targets: `${CORE}\n${EDGE}`, snmpCredentialIds: [snmp], rescanOnMessages: true, ...network };
  const created = await admin.post("/api/networks").send(body);
  expect(created.status).toBe(201);
  const networkId = created.body.network.id as number;
  await admin.post(`/api/networks/${networkId}/scan`);
  await ctx.discovery.idle();
  calls.length = 0;
  const runs = () => ctx.db.all<{ id: number; only_devices: string; status: string }>("SELECT id, only_devices, status FROM scan_runs ORDER BY id");
  const idOf = (ip: string) => ctx.db.get<{ id: number }>("SELECT id FROM devices WHERE management_ip = ?", [ip])!.id;
  const say = (from: string, data = DOWN, protocol: MessageProtocol = "trap") => ctx.messages.receive(protocol, from, data);
  /** Wait for the scans of the messages so far, and a little longer for one that should not come. */
  const settled = async () => {
    await new Promise((resolve) => setTimeout(resolve, SETTLE * 3));
    await ctx.discovery.idle();
  };
  return { admin, ctx, networkId, body, agents, calls, runs, idOf, say, settled };
}

const listening = async (admin: Awaited<ReturnType<typeof adminAgent>>) => (await admin.get("/api/settings")).body.deviceMessages;

describe("a device that says something changed", () => {
  it("is read again alone, once for several messages", async () => {
    const { admin, ctx, networkId, agents, runs, idOf, say, settled } = await setup({ staleAfterDays: 1 });
    // The other device is gone from the network, and not seen for days: this scan must not notice.
    const edge = idOf(EDGE);
    delete (agents as Record<string, unknown>)[EDGE];
    ctx.db.run("UPDATE devices SET last_seen_at = '2026-01-01T00:00:00.000Z' WHERE id = ?", [edge]);
    const untouched = ctx.db.get("SELECT * FROM devices WHERE id = ?", [edge]);
    const before = ctx.db.get<{ last_run_at: string; next_run_at: string | null }>("SELECT last_run_at, next_run_at FROM networks WHERE id = ?", [networkId]);
    agents[CORE] = device("core1-renamed", CORE, "edge1");

    expect(say(CORE)).toBe("rescan");
    expect(say(CORE, CONFIGURED, "syslog")).toBe("rescan");
    // From another address of the same device, as an IPv6 socket gives an IPv4 one.
    expect(say("::ffff:198.51.100.1")).toBe("rescan");
    await settled();

    expect(runs()).toHaveLength(2);
    const run = (await admin.get("/api/scans")).body.items[0];
    expect(run).toMatchObject({ trigger: "message", requestedBy: "configuration, link", status: "completed", hostsTotal: 1, devicesFound: 1, deviceIds: [idOf(CORE)] });
    expect(run.changeCount).toBeGreaterThan(0);
    const log = (await admin.get(`/api/scans/${run.id}`)).body.log as string;
    expect(JSON.stringify(log)).toContain("Reading core1.example.com (192.0.2.1) again");
    expect(JSON.stringify(log)).not.toContain("vty0");
    expect((await admin.get(`/api/devices/${idOf(CORE)}`)).body.device.name).toContain("core1-renamed");
    expect(ctx.db.get("SELECT * FROM devices WHERE id = ?", [edge])).toEqual(untouched);
    // The network's own last scan and schedule stay as they were.
    expect(ctx.db.get("SELECT last_run_at, next_run_at FROM networks WHERE id = ?", [networkId])).toEqual(before);
    expect((await admin.get(`/api/networks/${networkId}`)).body.network.lastRun.id).toBe(runs()[0]!.id);
    // What it found counts as found since the last scan.
    const latest = (await admin.get("/api/changes?latest=true")).body.items as { runId: number }[];
    expect(latest.map((change) => change.runId)).toContain(run.id);
  });

  it("waits its minutes for the next scan, and its messages are not lost", async () => {
    const { runs, say } = await setup({}, 100);
    say(CORE);
    await expect.poll(() => runs().length).toBe(2);
    // Five "minutes" of 100 ms from the first scan.
    say(CORE);
    await new Promise((resolve) => setTimeout(resolve, SETTLE * 3));
    expect(runs()).toHaveLength(2);
    await expect.poll(() => runs().length, { timeout: 3000 }).toBe(3);
  });

  it("counts and drops what is not from a device of a network that asks for it", async () => {
    const { admin, ctx, networkId, body, runs, say, settled } = await setup();
    expect(say("203.0.113.9")).toBe("unknown");
    expect(say(CORE, Buffer.from("hello"), "syslog")).toBe("ignored");
    expect((await admin.put(`/api/networks/${networkId}`).send({ ...body, rescanOnMessages: false })).body.network.rescanOnMessages).toBe(false);
    expect(say(CORE)).toBe("unknown");
    // Left out of an update, it stays as it is.
    const { rescanOnMessages: _left, ...rest } = body;
    expect((await admin.put(`/api/networks/${networkId}`).send(rest)).body.network.rescanOnMessages).toBe(false);
    // Turned off for the network while a message waits.
    await admin.put(`/api/networks/${networkId}`).send(body);
    expect(say(CORE)).toBe("rescan");
    await admin.put(`/api/networks/${networkId}`).send({ ...body, rescanOnMessages: false });
    await settled();
    expect(runs()).toHaveLength(1);
    expect(ctx.messages.status()).toMatchObject({ counts: { trap: { rescan: 1, ignored: 0, unknown: 2, dropped: 0 }, syslog: { ignored: 1 } }, scans: 0, lastUnknown: CORE });
    const { agent: viewer } = await userAgent(test!, admin);
    expect((await viewer.get("/api/settings")).body.deviceMessages).toMatchObject({ scans: 0, lastUnknown: "" });
  });

  it("chooses no device when two have the address", async () => {
    const { admin, ctx, networkId, agents, say } = await setup();
    expect(say("198.51.100.1")).toBe("rescan");
    agents[EDGE] = device("edge1", EDGE, "core1", [{ ifIndex: 9, name: "Loopback0", ip: "198.51.100.1" }]);
    await admin.post(`/api/networks/${networkId}/scan`);
    await ctx.discovery.idle();
    expect(say("198.51.100.1")).toBe("unknown");
    expect(say(EDGE)).toBe("rescan");
  });

  it("looks at a thousand messages a second", async () => {
    const { ctx, say } = await setup();
    for (let i = 0; i < 1500; i += 1) say("203.0.113.9");
    const { unknown, dropped } = ctx.messages.status().counts.trap;
    expect(unknown + dropped).toBe(1500);
    expect(dropped).toBeGreaterThan(0);
  });

  it("does not run beside a scan of the whole network, and does not stand in for one", async () => {
    const { ctx, networkId, idOf, runs } = await setup();
    ctx.discovery.requestDevices(networkId, [idOf(CORE)], "link");
    expect(ctx.discovery.request(networkId, "manual", "admin").alreadyRunning).toBe(false);
    expect(ctx.discovery.request(networkId, "manual", "admin").alreadyRunning).toBe(true);
    expect(runs().map((run) => run.status)).toEqual(["completed", "running", "queued"]);
    await ctx.discovery.idle();
    expect(runs().map((run) => run.status)).toEqual(["completed", "completed", "completed"]);
    expect(runs().map((run) => run.only_devices !== "")).toEqual([false, true, false]);
    expect(ctx.discovery.requestDevices(networkId, [9999], "link")).toBeUndefined();
  });

  it("keeps scans of single devices from pushing the others out of the history", async () => {
    const { ctx, networkId, idOf, runs } = await setup();
    for (let i = 0; i < 4; i += 1) ctx.scans.finish(ctx.scans.create(networkId, "manual", "link", [idOf(CORE)]).id, "completed");
    ctx.scans.prune(networkId, 2);
    expect(runs().map((run) => run.only_devices !== "")).toEqual([false, true, true]);
  });
});

describe("the ports", () => {
  it("are closed until an administrator opens them, and take a real datagram", async () => {
    const { admin, runs } = await setup();
    expect(await listening(admin)).toMatchObject({ listeners: { trap: { state: "off", port: 1162 }, syslog: { state: "off", port: 1514 } } });
    const [trapPort, syslogPort] = [await freePort(), await freePort()];
    const { agent: viewer } = await userAgent(test!, admin);
    expect((await viewer.put("/api/settings").send({ deviceMessages: true })).status).toBe(403);
    expect((await admin.put("/api/settings").send({ trapPort: 5000, syslogPort: 5000 })).body.error).toContain("a port each");
    expect((await admin.put("/api/settings").send({ deviceMessages: true, trapPort: 0, syslogPort: 0 })).status).toBe(400);
    const on = await admin.put("/api/settings").send({ deviceMessages: true, trapPort, syslogPort });
    expect(on.body.deviceMessages.listeners).toEqual({ trap: { state: "open", port: trapPort, error: "" }, syslog: { state: "open", port: syslogPort, error: "" } });

    sender = createSocket("udp4");
    sender.send(DOWN, trapPort, "127.0.0.1");
    // Loopback is no device here: it is counted, and starts nothing.
    await expect.poll(async () => (await listening(admin)).counts.trap.unknown).toBe(1);
    expect((await listening(admin)).lastUnknown).toBe("127.0.0.1");
    expect(runs()).toHaveLength(1);
    const token = await apiToken(test!, admin, "viewer");
    const metrics = (await admin.get("/api/metrics").set("Authorization", `Bearer ${token}`)).text;
    expect(metrics).toContain('nerdpoll_device_messages_listening{protocol="trap"} 1');
    expect(metrics).toContain('nerdpoll_device_messages_total{protocol="trap",result="unknown"} 1');

    const off = await admin.put("/api/settings").send({ deviceMessages: false });
    expect(off.body.deviceMessages.listeners.trap).toMatchObject({ state: "off", port: trapPort });
    // The port is free again.
    const other = createSocket("udp4");
    await new Promise<void>((resolve, reject) => other.once("error", reject).bind(trapPort, "127.0.0.1", resolve));
    // Taken by another program: said, and tried again.
    const taken = await admin.put("/api/settings").send({ deviceMessages: true });
    expect(taken.body.deviceMessages.listeners.trap).toMatchObject({ state: "failed", error: expect.stringContaining("EADDRINUSE") });
    expect(taken.body.deviceMessages.listeners.syslog.state).toBe("open");
    await new Promise<void>((resolve) => other.close(() => resolve()));
    await test!.ctx.messages.sync();
    expect((await listening(admin)).listeners.trap.state).toBe("open");
  });

  it("are not for a cloud network", async () => {
    const { admin } = await setup();
    const aws = (await admin.post("/api/credentials").send({ kind: "aws", name: "AWS", username: "AKIAEXAMPLEPLACEHOLD", secrets: { secret: "placeholder" } })).body.credential?.id as number | undefined;
    const refused = await admin.post("/api/networks").send({ name: "Cloud", kind: "aws", cloudCredentialId: aws ?? 1, cloudScope: "us-east-1", rescanOnMessages: true });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toContain("rescanOnMessages");
  });
});
