import { afterEach, describe, expect, it } from "vitest";
import { buildNetworkJson, canonicalInterface, shortName } from "../src/consumers/networkJson.js";
import { collectDevice, collectSystem, cdpCapabilities, lldpCapabilities } from "../src/discovery/collect.js";
import { parseCdpDetail, parseLldpDetail } from "../src/discovery/neighborText.js";
import { mergeNeighbors, SSH_COMMANDS } from "../src/discovery/poller.js";
import type { SshRunner } from "../src/discovery/ssh.js";
import { HostKeyMismatchError } from "../src/discovery/ssh.js";
import { identify } from "../src/mibs/vendors.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type FakeAgent, type TestApp } from "./helpers.js";

const CORE = syntheticDevice({
  sysName: "core1.example.com",
  sysObjectId: "1.3.6.1.4.1.9.1.2494",
  sysDescr: "Cisco IOS Software [Cupertino], Catalyst L3 Switch Software (CAT9K_IOSXE), Version 17.9.4, RELEASE SOFTWARE (fc5)",
  interfaces: [
    { ifIndex: 1, name: "GigabitEthernet1/0/1", ip: "192.0.2.1", mac: "02:00:00:00:01:01" },
    { ifIndex: 2, name: "GigabitEthernet1/0/2" },
    { ifIndex: 3, name: "GigabitEthernet1/0/3" },
  ],
  lldp: [{ localPort: 2, remoteName: "access1.example.com", remotePort: "Ethernet1", remoteIp: "192.0.2.2" }],
  cdp: [{ ifIndex: 3, remoteName: "dist1.example.com", remotePort: "GigabitEthernet0/1", remoteIp: "198.51.100.7" }],
  model: "C9300-48P",
  serial: "PLACEHOLDER01",
});

const ACCESS = syntheticDevice({
  sysName: "access1",
  sysObjectId: "1.3.6.1.4.1.30065.1.3011.7048.427.3648",
  sysDescr: "Arista Networks EOS version 4.30.1F running on an Arista Networks DCS-7050SX3-48YC8",
  interfaces: [
    { ifIndex: 1, name: "Ethernet1" },
    { ifIndex: 99, name: "Management1", ip: "192.0.2.2" },
  ],
  lldp: [{ localPort: 1, remoteName: "core1.example.com", remotePort: "Gi1/0/2", remoteIp: "192.0.2.1" }],
});

const DIST = syntheticDevice({
  sysName: "dist1.example.com",
  sysObjectId: "1.3.6.1.4.1.2636.1.1.1.2.29",
  sysDescr: "Juniper Networks, Inc. ex4300-48t Ethernet Switch, kernel JUNOS 21.4R3",
  interfaces: [{ ifIndex: 5, name: "ge-0/0/1", ip: "198.51.100.7" }],
});

const AGENTS: Record<string, FakeAgent> = { "192.0.2.1": CORE, "192.0.2.2": ACCESS, "198.51.100.7": DIST };

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

describe("collectors", () => {
  it("read the system group, interfaces, LLDP, CDP, and ENTITY-MIB", async () => {
    const client = fakeSnmpFactory(AGENTS)("192.0.2.1", { kind: "snmp_v2c", id: 1, name: "c", community: CORE.community }, { port: 161, retries: 0, timeoutMs: 100 });
    const system = await collectSystem(client);
    expect(system.sysName).toBe("core1.example.com");
    expect(system.uptimeSeconds).toBe(1234);
    const device = await collectDevice(client, "192.0.2.1", system);
    expect(device.model).toBe("C9300-48P");
    expect(device.serial).toBe("PLACEHOLDER01");
    expect(device.interfaces.map((item) => item.name)).toEqual(["GigabitEthernet1/0/1", "GigabitEthernet1/0/2", "GigabitEthernet1/0/3"]);
    expect(device.interfaces[0]).toMatchObject({ mac: "02:00:00:00:01:01", speedMbps: 1000, operStatus: "up", ipv4: [{ address: "192.0.2.1", prefix: 24 }] });
    const lldp = device.neighbors.find((item) => item.protocol === "lldp");
    expect(lldp).toMatchObject({ localInterface: "GigabitEthernet1/0/2", remoteName: "access1.example.com", remoteInterface: "Ethernet1", remoteIp: "192.0.2.2" });
    const cdp = device.neighbors.find((item) => item.protocol === "cdp");
    expect(cdp).toMatchObject({ localInterface: "GigabitEthernet1/0/3", remoteName: "dist1.example.com", remoteIp: "198.51.100.7", remotePlatform: "cisco C9300-48P" });
  });

  it("decode capability bitmaps", () => {
    expect(lldpCapabilities(Buffer.from([0x28, 0x00]))).toMatch(/bridge/i);
    expect(lldpCapabilities(Buffer.from([0x28, 0x00]))).toMatch(/router/i);
    expect(cdpCapabilities(Buffer.from([0, 0, 0, 0x29]))).toMatch(/router/i);
  });
});

describe("vendor identification", () => {
  it.each([
    ["1.3.6.1.4.1.9.1.2494", "Cisco IOS Software, IOS-XE Software, Version 17.9.4", "Cisco", "Cisco IOS-XE", "17.9.4"],
    ["1.3.6.1.4.1.30065.1.3011", "Arista Networks EOS version 4.30.1F running on DCS-7050", "Arista Networks", "Arista EOS", "4.30.1F"],
    ["1.3.6.1.4.1.2636.1.1.1.2.29", "Juniper Networks, Inc. ex4300 kernel JUNOS 21.4R3", "Juniper Networks", "Junos", "21.4R3"],
    ["1.3.6.1.4.1.8072.3.2.10", "Linux gw 6.1.0-18-amd64 #1 SMP", "Net-SNMP", "Linux", "6.1.0-18-amd64"],
  ])("%s", (oid, descr, vendor, platform, version) => {
    const identity = identify(oid, descr);
    expect(identity.vendor).toContain(vendor);
    expect(identity.platform).toBe(platform);
    expect(identity.osVersion).toBe(version);
  });

  it("names power and edge vendors, and calls a UPS or PDU power, not a router (#115)", () => {
    // An APC card answers sysServices 72 (layers 4 and 7) or 6 on some firmware: that is no router.
    const ups = identify("1.3.6.1.4.1.318.1.3.27", "APC Web/SNMP Management Card (MB:v4.1.0 PF:v6.9.6 PN:apc_hw05_aos_696.bin)", 6);
    expect(ups).toMatchObject({ vendor: "APC (Schneider Electric)", platform: "APC NMC", osVersion: "6.9.6", role: "power" });
    expect(identify("1.3.6.1.4.1.534.6.6.7", "Eaton 5PX Network Management Card", 6)).toMatchObject({ vendor: "Eaton", role: "power" });
    expect(identify("1.3.6.1.4.1.476.1.42", "Liebert GXT5 UPS", 6)).toMatchObject({ vendor: "Vertiv (Liebert)", role: "power" });
    expect(identify("1.3.6.1.4.1.3808.1.1.1", "CyberPower Systems PDU", 6)).toMatchObject({ vendor: "CyberPower", role: "power" });
    expect(identify("1.3.6.1.4.1.13742.6", "Raritan PX3 PDU", 6)).toMatchObject({ vendor: "Raritan", role: "power" });
    expect(identify("1.3.6.1.4.1.1718.4", "Sentry Switched CDU", 6)).toMatchObject({ vendor: "Server Technology", role: "power" });
    for (const [enterprise, vendor] of [
      [6574, "Synology"],
      [24681, "QNAP"],
      [29671, "Cisco Meraki"],
      [11863, "TP-Link"],
      [368, "Axis Communications"],
      [39165, "Hikvision"],
      [3097, "WatchGuard"],
      [7779, "Infoblox"],
    ] as const) {
      expect(identify(`1.3.6.1.4.1.${enterprise}.1`, "").vendor).toBe(vendor);
    }
  });

  it("falls back to sysServices for the role", () => {
    expect(identify("1.3.6.1.4.1.99999.1", "Unknown box", 6).role).toBe("router");
    expect(identify("1.3.6.1.4.1.99999.1", "Unknown box", 2).role).toBe("switch");
    expect(identify("1.3.6.1.4.1.99999.1", "Unknown box").vendor).toBe("Enterprise 99999");
  });

  it("calls a known switch or firewall what its model is, though it says that it routes (#348)", () => {
    const ios = "Cisco IOS Software, IOS-XE Software, Version 17.9.4a";
    const role = (oid: string, descr: string) => identify(oid, descr, 6).role;
    expect(role("1.3.6.1.4.1.9.1.2494", ios)).toBe("switch"); // Catalyst 9300 stack
    expect(role("1.3.6.1.4.1.9.1.2440", ios)).toBe("switch"); // C9300-48P
    expect(role("1.3.6.1.4.1.9.1.1208", "Cisco IOS Software, Version 15.2(7)E")).toBe("switch"); // Catalyst 29xx stack
    expect(role("1.3.6.1.4.1.9.1.1041", "Cisco IOS Software, Version 15.7(3)M")).toBe("router"); // 3945
    expect(role("1.3.6.1.4.1.9.1.202", "Cisco IOS Software, Version 12.1")).toBe("router"); // Catalyst 8540msr
    expect(role("1.3.6.1.4.1.9.1.2530", "Cisco IOS Software, C9800 Software, Version 17.9.4")).toBe("wireless"); // C9800-40-K9
    const junos = "Juniper Networks, Inc. kernel JUNOS 21.4R3";
    expect(role("1.3.6.1.4.1.2636.1.1.1.2.63", junos)).toBe("switch"); // EX4300
    expect(role("1.3.6.1.4.1.2636.1.1.1.2.84", junos)).toBe("switch"); // QFX3000
    expect(role("1.3.6.1.4.1.2636.1.1.1.2.135", junos)).toBe("firewall"); // SRX340
    expect(role("1.3.6.1.4.1.2636.1.1.1.2.29", junos)).toBe("router"); // MX240
  });
});

describe("CLI neighbor parsers", () => {
  it("parse IOS show cdp neighbors detail", () => {
    const text = [
      "-------------------------",
      "Device ID: dist1.example.com",
      "Entry address(es): ",
      "  IP address: 198.51.100.7",
      "Platform: cisco WS-C3850-24T,  Capabilities: Router Switch IGMP ",
      "Interface: GigabitEthernet1/0/3,  Port ID (outgoing port): GigabitEthernet0/1",
      "Holdtime : 128 sec",
      "-------------------------",
      "Device ID: phone1",
      "Entry address(es): ",
      "  IP address: 192.0.2.50",
      "Platform: Cisco IP Phone 8851,  Capabilities: Host Phone ",
      "Interface: GigabitEthernet1/0/9,  Port ID (outgoing port): Port 1",
    ].join("\n");
    const neighbors = parseCdpDetail(text);
    expect(neighbors).toHaveLength(2);
    expect(neighbors[0]).toMatchObject({
      protocol: "cdp",
      source: "ssh",
      remoteName: "dist1.example.com",
      remoteIp: "198.51.100.7",
      remotePlatform: "cisco WS-C3850-24T",
      localInterface: "GigabitEthernet1/0/3",
      remoteInterface: "GigabitEthernet0/1",
    });
  });

  it("parse IOS show lldp neighbors detail", () => {
    const text = [
      "------------------------------------------------",
      "Local Intf: Gi1/0/2",
      "Chassis id: 0200.0000.0002",
      "Port id: Et1",
      "Port Description: Ethernet1",
      "System Name: access1.example.com",
      "",
      "System Description: ",
      "Arista Networks EOS version 4.30.1F",
      "",
      "System Capabilities: B,R",
      "Enabled Capabilities: B",
      "Management Addresses:",
      "    IP: 192.0.2.2",
      "------------------------------------------------",
    ].join("\n");
    expect(parseLldpDetail(text)).toEqual([
      expect.objectContaining({
        localInterface: "Gi1/0/2",
        remoteName: "access1.example.com",
        remoteInterface: "Et1",
        remoteIp: "192.0.2.2",
        remotePlatform: "Arista Networks EOS version 4.30.1F",
        remoteCapabilities: "B",
      }),
    ]);
  });

  it("parse Arista EOS show lldp neighbors detail", () => {
    const text = [
      "Interface Ethernet1 detected 1 LLDP neighbors:",
      "",
      "  Neighbor 0200.0000.0001/Gi1/0/2, age 9 seconds",
      "  Discovered 1 day, 2:03:04 ago; Last changed 1 day, 2:03:04 ago",
      '  - Chassis ID type: MAC address (4)',
      "    Chassis ID     : 0200.0000.0001",
      '  - Port ID type: Interface name (5)',
      '    Port ID     : "Gi1/0/2"',
      '  - System Name: "core1.example.com"',
      "  - System Description: \"Cisco IOS Software\"",
      "  - System Capabilities : Bridge, Router",
      "    Enabled Capabilities: Bridge, Router",
      "  - Management Address Subtype: IPv4 (1)",
      "    Management Address        : 192.0.2.1",
    ].join("\n");
    expect(parseLldpDetail(text)).toEqual([
      expect.objectContaining({ localInterface: "Ethernet1", remoteName: "core1.example.com", remoteInterface: "Gi1/0/2", remoteIp: "192.0.2.1" }),
    ]);
  });

  it("merge SSH neighbors without duplicating SNMP ones", () => {
    const snmp = parseCdpDetail("Device ID: a\nInterface: Gi1,  Port ID (outgoing port): Gi2\n");
    const ssh = [...parseCdpDetail("Device ID: A\nInterface: gi1,  Port ID (outgoing port): Gi2\n"), ...parseCdpDetail("Device ID: b\nInterface: Gi3,  Port ID (outgoing port): Gi4\n")];
    expect(mergeNeighbors(snmp, ssh).map((item) => item.remoteName)).toEqual(["a", "b"]);
  });
});

describe("network JSON for NerdGram", () => {
  it("normalizes interface names", () => {
    expect(canonicalInterface("GigabitEthernet1/0/2")).toBe(canonicalInterface("Gi1/0/2"));
    expect(canonicalInterface("Ethernet1")).toBe(canonicalInterface("Et1"));
    expect(shortName("core1.example.com")).toBe("core1");
  });
});

async function setupScan(agents: Record<string, FakeAgent>, sshRunner?: SshRunner) {
  const calls: string[] = [];
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory(agents, calls), ...(sshRunner ? { sshRunner } : {}) });
  const admin = await adminAgent(test);
  const wrong = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Wrong", secrets: { secret: "placeholder-wrong" } });
  const right = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: CORE.community } });
  expect(right.status).toBe(201);
  return { admin, calls, credentialIds: [wrong.body.credential.id as number, right.body.credential.id as number] };
}

describe("scans", () => {
  it("discover devices, crawl neighbors in scope, and list them with pagination", async () => {
    const { admin, calls, credentialIds } = await setupScan(AGENTS);
    const created = await admin.post("/api/networks").send({
      name: "Lab",
      site: "HQ",
      targets: "192.0.2.1-3",
      snmpCredentialIds: credentialIds,
      crawlNeighbors: true,
      crawlScope: "198.51.100.0/24",
      snmpTimeoutMs: 250,
    });
    expect(created.status).toBe(201);
    const networkId = created.body.network.id as number;

    const scan = await admin.post(`/api/networks/${networkId}/scan`).send();
    expect(scan.status).toBe(202);
    await test!.ctx.discovery.idle();

    const run = await admin.get(`/api/scans/${scan.body.run.id}`);
    expect(run.body.run).toMatchObject({ status: "completed", devicesFound: 3, devicesNew: 3 });
    expect(run.body.log).toMatch(/following CDP neighbor dist1\.example\.com/);
    expect(run.body.log).not.toContain(CORE.community);
    // 192.0.2.3 has no agent; the crawl reached 198.51.100.7.
    expect(new Set(calls)).toEqual(new Set(["192.0.2.1", "192.0.2.2", "192.0.2.3", "198.51.100.7"]));

    const page1 = await admin.get("/api/devices?pageSize=5&sort=ip");
    expect(page1.status).toBe(200);
    expect(page1.body.total).toBe(3);
    expect(page1.body.items.map((item: { managementIp: string }) => item.managementIp)).toEqual(["192.0.2.1", "192.0.2.2", "198.51.100.7"]);
    expect(page1.body.vendors).toEqual(expect.arrayContaining(["Cisco", "Arista Networks", "Juniper Networks"]));

    const searched = await admin.get("/api/devices?search=arista");
    expect(searched.body.items).toHaveLength(1);
    const paged = await admin.get("/api/devices?pageSize=5&page=1&vendor=Cisco");
    expect(paged.body.items[0]).toMatchObject({ name: "core1.example.com", platform: "Cisco IOS-XE", model: "C9300-48P", site: "HQ", status: "up" });

    const coreId = paged.body.items[0].id as number;
    const detail = await admin.get(`/api/devices/${coreId}`);
    expect(detail.body.interfaces).toHaveLength(3);
    expect(detail.body.neighbors.find((item: { remoteName: string }) => item.remoteName === "access1.example.com").knownDeviceId).toBeTypeOf("number");

    const csv = await admin.get("/api/devices/export.csv");
    expect(csv.status).toBe(200);
    expect(csv.text.split("\r\n")[0]).toMatch(/^name,managementIp,status/);
    expect(csv.text).toContain("core1.example.com");

    const json = buildNetworkJson({
      devices: test!.ctx.devices.forNetwork(networkId).devices,
      interfaces: test!.ctx.devices.forNetwork(networkId).interfaces,
      neighbors: test!.ctx.devices.forNetwork(networkId).neighbors,
    });
    expect(json.schemaVersion).toBe(1);
    expect(json.format).toBe("network");
    expect(json.devices.map((device) => device.name).sort()).toEqual(["access1", "core1", "dist1"]);
    expect(json.links).toHaveLength(2);
    const coreAccess = json.links.find((link) => [link.a.device, link.b.device].sort().join() === "access1,core1")!;
    expect([coreAccess.a.interface, coreAccess.b.interface].sort()).toEqual(["Ethernet1", "GigabitEthernet1/0/2"]);
    // NerdGram's validator: every link and interface names a declared device, and device names are unique.
    const names = new Set(json.devices.map((device) => device.name.toLowerCase()));
    expect(names.size).toBe(json.devices.length);
    for (const link of json.links) for (const end of [link.a, link.b]) expect(names.has(end.device.toLowerCase())).toBe(true);
    for (const item of json.interfaces) expect(names.has(item.device.toLowerCase())).toBe(true);
    // Interfaces that carry a link or an address are declared.
    expect(json.interfaces).toEqual(expect.arrayContaining([
      expect.objectContaining({ device: "core1", name: "GigabitEthernet1/0/2" }),
      expect.objectContaining({ device: "access1", name: "Ethernet1" }),
      expect.objectContaining({ device: "access1", name: "Management1", ipv4: [{ address: "192.0.2.2", prefix: 24 }] }),
    ]));
  });

  it("marks devices unreachable when they stop answering", async () => {
    const agents: Record<string, FakeAgent> = { "192.0.2.1": CORE, "192.0.2.2": ACCESS };
    const { admin, credentialIds } = await setupScan(agents);
    const created = await admin.post("/api/networks").send({ name: "Lab", targets: "192.0.2.1-2", snmpCredentialIds: credentialIds });
    const networkId = created.body.network.id as number;
    await admin.post(`/api/networks/${networkId}/scan`).send();
    await test!.ctx.discovery.idle();
    delete agents["192.0.2.2"];
    await admin.post(`/api/networks/${networkId}/scan`).send();
    await test!.ctx.discovery.idle();
    const down = await admin.get("/api/devices?status=unreachable");
    expect(down.body.items.map((item: { managementIp: string }) => item.managementIp)).toEqual(["192.0.2.2"]);
    const runs = await admin.get(`/api/scans?networkId=${networkId}`);
    expect(runs.body.total).toBe(2);
  });

  it("adds SSH neighbors in fallback mode and refuses a changed host key", async () => {
    const quiet = syntheticDevice({
      sysName: "edge1",
      sysObjectId: "1.3.6.1.4.1.9.1.1",
      sysDescr: "Cisco IOS Software, Version 15.2(7)E8",
      interfaces: [{ ifIndex: 1, name: "GigabitEthernet0/1", ip: "203.0.113.1" }],
    });
    let hostKey = "SHA256:placeholderkeyA";
    const seen: string[] = [];
    const runner: SshRunner = {
      async run(_host, _port, credential, _commands, knownHostKey) {
        seen.push(credential.username);
        if (knownHostKey && knownHostKey !== hostKey) throw new HostKeyMismatchError();
        return {
          hostKey,
          outputs: {
            [SSH_COMMANDS.cdp]: "Device ID: upstream.example.com\n  IP address: 203.0.113.9\nPlatform: cisco ISR4331,  Capabilities: Router\nInterface: GigabitEthernet0/1,  Port ID (outgoing port): GigabitEthernet0/0/0\n",
            [SSH_COMMANDS.lldp]: "",
          },
        };
      },
    };
    const { admin, credentialIds } = await setupScan({ "203.0.113.1": quiet }, runner);
    const ssh = await admin.post("/api/credentials").send({ kind: "ssh", name: "Lab SSH", username: "netops", secrets: { secret: "placeholder-ssh-pass" } });
    expect(ssh.status).toBe(201);
    const created = await admin.post("/api/networks").send({
      name: "Edge",
      targets: "203.0.113.1",
      snmpCredentialIds: credentialIds,
      sshCredentialIds: [ssh.body.credential.id],
      sshMode: "fallback",
    });
    expect(created.status).toBe(201);
    const networkId = created.body.network.id as number;
    await admin.post(`/api/networks/${networkId}/scan`).send();
    await test!.ctx.discovery.idle();
    const list = await admin.get("/api/devices");
    const device = list.body.items[0];
    const detail = await admin.get(`/api/devices/${device.id}`);
    expect(detail.body.neighbors).toEqual([expect.objectContaining({ source: "ssh", remoteName: "upstream.example.com", remoteIp: "203.0.113.9" })]);
    expect(seen).toEqual(["netops"]);

    hostKey = "SHA256:placeholderkeyB";
    const second = await admin.post(`/api/networks/${networkId}/scan`).send();
    await test!.ctx.discovery.idle();
    const log = await admin.get(`/api/scans/${second.body.run.id}`);
    expect(log.body.log).toMatch(/different SSH host key/);

    // One change (#254), however many scans see it, and the page says since when.
    const scanAgain = async () => {
      await admin.post(`/api/networks/${networkId}/scan`).send();
      await test!.ctx.discovery.idle();
    };
    const changes = async () => (await admin.get(`/api/changes?deviceId=${device.id}&kind=host_key_changed`)).body.items as { kind: string; description: string; before: string; after: string }[];
    const page = async () => (await admin.get(`/api/devices/${device.id}`)).body.device as { sshHostKey: string; hostKeyChangedAt: string | null };
    const since = (await page()).hostKeyChangedAt;
    expect(since).toMatch(/^\d{4}-/);
    await scanAgain();
    expect(await changes()).toEqual([expect.objectContaining({ kind: "host_key_changed", description: "presented a different SSH host key than the one stored", before: "", after: "", configBackups: null })]);
    expect(await page()).toMatchObject({ sshHostKey: "SHA256:placeholderkeyA", hostKeyChangedAt: since });
    // In the export and on the Map; neither key is in either.
    const csv = (await admin.get("/api/changes/export.csv?kind=host_key_changed")).text;
    expect(csv).toContain("edge1,host_key_changed,presented a different SSH host key than the one stored");
    expect(csv).not.toContain("placeholderkey");
    const overlay = (await admin.get(`/api/networks/${networkId}/topology?overlay=changes&since=24h`)).body.overlay;
    expect(overlay.devices.find((item: { deviceId: number }) => item.deviceId === device.id).kinds.host_key_changed).toBe(1);

    // The stored key again ends it, and another key after that is a new change.
    hostKey = "SHA256:placeholderkeyA";
    await scanAgain();
    expect((await page()).hostKeyChangedAt).toBeNull();
    hostKey = "SHA256:placeholderkeyB";
    await scanAgain();
    expect(await changes()).toHaveLength(2);

    // Forgotten, the next key is stored, and that is no change.
    expect((await admin.post(`/api/devices/${device.id}/clear-host-key`).send()).status).toBe(200);
    expect((await page()).hostKeyChangedAt).toBeNull();
    await scanAgain();
    expect(await page()).toMatchObject({ sshHostKey: "SHA256:placeholderkeyB", hostKeyChangedAt: null });
    expect(await changes()).toHaveLength(2);
  });

  it("lets non-admins view but not configure or scan unless allowed", async () => {
    const { admin, credentialIds } = await setupScan(AGENTS);
    const created = await admin.post("/api/networks").send({ name: "Lab", targets: "192.0.2.1", snmpCredentialIds: credentialIds });
    const networkId = created.body.network.id as number;
    const { agent: viewer } = await userAgent(test!, admin);
    expect((await viewer.get("/api/networks")).status).toBe(200);
    expect((await viewer.get("/api/devices")).status).toBe(200);
    expect((await viewer.get("/api/dashboard")).status).toBe(200);
    expect((await viewer.post("/api/networks").send({ name: "X", targets: "192.0.2.9", snmpCredentialIds: credentialIds })).status).toBe(403);
    expect((await viewer.put(`/api/networks/${networkId}`).send({ name: "X", targets: "192.0.2.9", snmpCredentialIds: credentialIds })).status).toBe(403);
    expect((await viewer.delete(`/api/networks/${networkId}`)).status).toBe(403);
    expect((await viewer.post(`/api/networks/${networkId}/scan`).send()).status).toBe(403);
    expect((await viewer.put("/api/settings").send({ allowUserScans: true })).status).toBe(403);
    expect((await viewer.get("/api/audit")).status).toBe(403);
    expect((await viewer.get("/api/nerdgram")).status).toBe(403);

    expect((await admin.put("/api/settings").send({ allowUserScans: true })).status).toBe(200);
    expect((await viewer.post(`/api/networks/${networkId}/scan`).send()).status).toBe(202);
    await test!.ctx.discovery.idle();
  });

  it("validates networks", async () => {
    const { admin, credentialIds } = await setupScan({});
    const ssh = await admin.post("/api/credentials").send({ kind: "ssh", name: "S", username: "u", secrets: { secret: "placeholder" } });
    const bad = async (body: Record<string, unknown>) => (await admin.post("/api/networks").send({ name: "N", targets: "192.0.2.0/24", snmpCredentialIds: credentialIds, ...body })).body.error as string;
    expect(await bad({ targets: "10.0.0.0/8" })).toMatch(/^targets: .*too large/);
    expect(await bad({ exclusions: "nope!" })).toMatch(/^exclusions:/);
    expect(await bad({ snmpCredentialIds: [ssh.body.credential.id] })).toMatch(/SNMP credentials only/);
    expect(await bad({ snmpCredentialIds: [] })).toMatch(/at least one SNMP credential/);
    expect(await bad({ sshMode: "always" })).toMatch(/Choose an SSH credential/);
    expect(await bad({ scheduleMinutes: 1 })).toMatch(/^scheduleMinutes:/);
    const preview = await admin.post("/api/networks/validate-targets").send({ targets: "192.0.2.0/30\n198.51.100.1" });
    expect(preview.body).toMatchObject({ hostCount: 3, errors: [], estimate: { addresses: 3 } });
  });
});
