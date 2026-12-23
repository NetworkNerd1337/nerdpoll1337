import { afterEach, describe, expect, it } from "vitest";
import { addressesByMac, ArpAddresses, IPS_PER_MAC } from "../src/discovery/endpoints.js";
import type { SshRunner } from "../src/discovery/ssh.js";
import { sshListens, tableTcpProbe } from "../src/discovery/tcp.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, type TestApp } from "./helpers.js";

/** Discovery on large, sparse ranges (#108). */

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

const ARISTA = syntheticDevice({
  sysName: "leaf7.example.com",
  sysObjectId: "1.3.6.1.4.1.30065.1.3011.7048.427.3648",
  sysDescr: "Arista Networks EOS version 4.30.1F running on an Arista Networks DCS-7050SX3-48YC8",
  interfaces: [{ ifIndex: 1, name: "Management1", ip: "192.0.2.21" }],
});

describe("credential order", () => {
  it("asks a known device first with the credential that answered last time", async () => {
    const calls: string[] = [];
    test = await makeTestApp({ snmpFactory: fakeSnmpFactory({ "192.0.2.21": ARISTA }, calls) });
    const admin = await adminAgent(test);
    const wrong = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Old", secrets: { secret: "placeholder-old" } });
    const right = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: ARISTA.community } });
    const created = await admin.post("/api/networks").send({ name: "Leaf", targets: "192.0.2.21", snmpCredentialIds: [wrong.body.credential.id, right.body.credential.id], snmpTimeoutMs: 250 });
    const run = async () => {
      calls.length = 0;
      await admin.post(`/api/networks/${created.body.network.id}/scan`).send();
      await test!.ctx.discovery.idle();
      return calls.length;
    };
    // First scan: the wrong credential, then the right one.
    expect(await run()).toBe(2);
    // Next scans: the right one only.
    expect(await run()).toBe(1);
    const device = (await admin.get("/api/devices")).body.items[0];
    expect(device).toMatchObject({ status: "up" });
  });
});

describe("SSH discovery on a silent address", () => {
  it("tries SSH only where port 22 answers the TCP probe", async () => {
    const tried: string[] = [];
    const sshRunner: SshRunner = {
      async run(host) {
        tried.push(host);
        throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
      },
    };
    const tcpProbe = tableTcpProbe({ "192.0.2.31": { 22: "open" }, "192.0.2.32": { 443: "open" } });
    test = await makeTestApp({ sshRunner, tcpProbe });
    const admin = await adminAgent(test);
    const ssh = await admin.post("/api/credentials").send({ kind: "ssh", name: "Lab SSH", username: "netops", secrets: { secret: "placeholder-ssh-pass" } });
    const created = await admin.post("/api/networks").send({ name: "Sparse", targets: "192.0.2.30-33", sshCredentialIds: [ssh.body.credential.id], sshDiscovery: true });
    expect(created.status).toBe(201);
    const started = await admin.post(`/api/networks/${created.body.network.id}/scan`).send();
    await test.ctx.discovery.idle();
    expect(tried).toEqual(["192.0.2.31"]);
    const log = (await admin.get(`/api/scans/${started.body.run.id}`)).body.log as string;
    expect(log).toMatch(/192\.0\.2\.31 \(22 open\)/);
    expect(log).toMatch(/192\.0\.2\.32 \(443 open\)/);
  });

  it("reads port 22 from the probe's answer", () => {
    expect(sshListens("22 open, 443 refused")).toBe(true);
    expect(sshListens("443 open, 22 refused")).toBe(false);
    expect(sshListens("")).toBe(false);
    expect(sshListens("2222 open")).toBe(false);
  });
});

describe("ARP tables merged as they are read", () => {
  it("gives the same addresses as the whole tables, and keeps a proxy-ARP MAC's lowest addresses", () => {
    const router = "02:00:00:00:00:aa";
    const tables = [
      Array.from({ length: 500 }, (_, index) => ({ ip: `198.51.100.${(index % 250) + 1}`, mac: router, interface: "Vlan10" })),
      [{ ip: "192.0.2.9", mac: "02:00:00:00:00:01", interface: "Vlan10" }],
      [{ ip: "192.0.2.10", mac: "02:00:00:00:00:01", interface: "Vlan20" }, { ip: "192.0.2.11", mac: "", interface: "" }],
    ];
    const merged = new ArpAddresses();
    for (const table of tables) merged.add(table);
    expect(merged.result()).toEqual(addressesByMac(tables));
    expect(merged.result().get(router)).toEqual(["198.51.100.1", "198.51.100.2", "198.51.100.3", "198.51.100.4"].slice(0, IPS_PER_MAC));
    expect(merged.result().get("02:00:00:00:00:01")).toEqual(["192.0.2.9", "192.0.2.10"]);
  });
});

describe("POST /api/networks/validate-targets estimate", () => {
  it("counts the addresses less the exclusions, and how long a scan takes when nothing answers", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    // A /116 is 4,095 addresses to probe (the subnet-router address is skipped); one is excluded.
    const answer = await admin.post("/api/networks/validate-targets").send({ targets: "2001:db8::/116", exclusions: "2001:db8::1", snmpCredentials: 2, snmpTimeoutMs: 2000, snmpRetries: 1, concurrency: 32 });
    expect(answer.status).toBe(200);
    // 2 credentials × 2 s × 2 tries + 1.5 s of TCP probe = 9.5 s an address; 128 rounds of 32; 16 rounds of 256.
    expect(answer.body).toMatchObject({ hostCount: 4095, errors: [], estimate: { addresses: 4094, perAddressSeconds: 9.5, seconds: 1216, secondsAtMax: 152 } });
    // The defaults: one credential, 2 s, one retry, 32 at once.
    const defaults = await admin.post("/api/networks/validate-targets").send({ targets: "192.0.2.0/24" });
    expect(defaults.body.estimate).toMatchObject({ addresses: 254, perAddressSeconds: 5.5, seconds: 44 });
    const bad = await admin.post("/api/networks/validate-targets").send({ targets: "192.0.2.0/33" });
    expect(bad.body).toMatchObject({ estimate: null });
    expect(bad.body.errors.length).toBe(1);
    expect((await admin.post("/api/networks/validate-targets").send({ targets: "192.0.2.1", concurrency: 999 })).status).toBe(400);
  });
});
