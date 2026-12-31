// The access points of wireless controllers (#295): read from Cisco's and
// Aruba's own tables, kept with the controller, found by search, exported, and
// used to name a switch's neighbor. Synthetic controllers only.
import { afterEach, describe, expect, it } from "vitest";
import { accessPointFinder, type AccessPointRow } from "../src/devices/accessPoints.js";
import { collectAccessPoints } from "../src/discovery/accessPoints.js";
import type { SnmpClient } from "../src/discovery/snmp.js";
import { accessPointTable, setAccessPoints } from "./depthMibs.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type FakeAgent, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

const COMMUNITY = "placeholder-community";
const WLC = "192.0.2.61";
const SWITCH = "192.0.2.62";

const AIREOS = { sysObjectId: "1.3.6.1.4.1.9.1.2170", sysDescr: "Cisco Controller" };
const C9800 = { sysObjectId: "1.3.6.1.4.1.9.1.2530", sysDescr: "Cisco IOS Software [Cupertino], C9800 Software (C9800_IOSXE-K9), Version 17.9.4a, RELEASE SOFTWARE" };
const ARUBA = { sysObjectId: "1.3.6.1.4.1.14823.1.1.45", sysDescr: "ArubaOS (MODEL: Aruba7205), Version 8.10.0.6" };
const INSTANT = { sysObjectId: "1.3.6.1.4.1.14823.1.2.111", sysDescr: "ArubaOS (MODEL: 505), Version 8.10.0.6" };

const lobby = { mac: "02:00:5e:00:61:10", ethernetMac: "02:00:5e:00:61:01", name: "ap-lobby", model: "C9120AXI-B", serial: "LAB0061AP01", ip: "192.0.2.161", version: "17.9.4.27", location: "Lobby" };
const attic = { mac: "02:00:5e:00:61:20", name: "ap-attic", model: "C9120AXI-B", serial: "LAB0061AP02", ip: "192.0.2.162", up: false };

const controller = (facts: { sysObjectId: string; sysDescr: string }, sysName = "wlc1.example.com") =>
  syntheticDevice({ sysName, ...facts, community: COMMUNITY, interfaces: [{ ifIndex: 1, name: "management", ip: WLC, mask: "255.255.255.0" }] });
const clientOf = (agent: FakeAgent) => fakeSnmpFactory({ [WLC]: agent })(WLC, { id: 1, name: "lab", kind: "snmp_v2c", community: COMMUNITY }, { port: 161, timeoutMs: 250, retries: 0 });

describe("reading a controller's access points", () => {
  it.each([
    ["Cisco AireOS", AIREOS, "cisco"],
    ["a Catalyst 9800", C9800, "cisco"],
    ["an Aruba mobility controller", ARUBA, "aruba"],
    ["Aruba Instant", INSTANT, "instant"],
  ] as const)("reads those of %s", async (_name, facts, kind) => {
    const found = await collectAccessPoints(clientOf(setAccessPoints(controller(facts), kind, [lobby, attic])), facts);
    expect(found!.map((item) => [item.name, item.model, item.serial, item.mac, item.ip, item.status])).toEqual([
      ["ap-attic", "C9120AXI-B", "LAB0061AP02", attic.mac, "192.0.2.162", "down"],
      ["ap-lobby", "C9120AXI-B", "LAB0061AP01", lobby.mac, "192.0.2.161", "up"],
    ]);
    // What a controller's MIB lacks stays empty.
    expect(found![1]).toMatchObject({
      ethernetMac: kind === "cisco" ? lobby.ethernetMac : "",
      location: kind === "instant" ? "" : "Lobby",
      osVersion: kind === "instant" ? "" : "17.9.4.27",
    });
  });

  it("asks no other device, and tells no access points from no answer", async () => {
    const never: SnmpClient = { get: () => Promise.reject(new Error("asked")), walk: () => Promise.reject(new Error("asked")), close: () => undefined } as unknown as SnmpClient;
    for (const facts of [
      { sysObjectId: "1.3.6.1.4.1.9.1.1", sysDescr: "Cisco IOS Software, ISR4000 Software, Version 15.6" },
      { sysObjectId: "1.3.6.1.4.1.2636.1.1.1.2.29", sysDescr: "Juniper Networks, Inc. mx240 internet router, kernel JUNOS 21.4R3" },
    ]) {
      expect(await collectAccessPoints(never, facts)).toBeUndefined();
    }
    expect(await collectAccessPoints(clientOf(controller(AIREOS)), AIREOS)).toEqual([]);
    const silent = controller(AIREOS);
    silent.silentTables = [accessPointTable("cisco")];
    expect(await collectAccessPoints(clientOf(silent), AIREOS)).toBeUndefined();
  });
});

describe("which access point a neighbor is", () => {
  const row = (id: number, facts: Partial<AccessPointRow>): AccessPointRow => ({ id, device_id: 1, mac: `02:00:00:00:00:0${id}`, ethernet_mac: "", name: "", model: "", serial: "", ip: "", os_version: "", location: "", status: "up", ...facts });
  const neighbor = (facts: { name?: string; ip?: string; mac?: string }, device_id = 9) => ({ device_id, remote_name: facts.name ?? "", remote_ip: facts.ip ?? "", remote_chassis_id: facts.mac ?? "" });
  // Devices 1, 2, and 9 are in network 1; device 3 is in network 2.
  const find = (rows: AccessPointRow[]) => accessPointFinder(rows, (deviceId) => (deviceId === 3 ? 2 : 1));

  it("goes by either MAC address, then the name, then the address, in the controller's own network", () => {
    const rows = [row(1, { ethernet_mac: "02:00:00:00:01:01", name: "ap-1", ip: "192.0.2.11" }), row(2, { name: "ap-2.example.com", ip: "192.0.2.12" })];
    expect(find(rows)(neighbor({ mac: "02:00:00:00:01:01" }))?.name).toBe("ap-1");
    expect(find(rows)(neighbor({ mac: "02:00:00:00:00:01" }))?.name).toBe("ap-1");
    expect(find(rows)(neighbor({ name: "AP-1" }))?.name).toBe("ap-1");
    expect(find(rows)(neighbor({ ip: "192.0.2.12" }))?.name).toBe("ap-2.example.com");
    expect(find(rows)(neighbor({ name: "ap-3" }))).toBeUndefined();
    expect(find(rows)(neighbor({ name: "ap-1" }, 3))).toBeUndefined();
  });

  it("is none when two fit, and one when two controllers list the same access point", () => {
    expect(find([row(1, { name: "ap" }), row(2, { name: "ap" })])(neighbor({ name: "ap" }))).toBeUndefined();
    expect(find([row(1, { name: "ap" }), { ...row(1, { name: "ap" }), id: 5, device_id: 2 }])(neighbor({ name: "ap" }))?.name).toBe("ap");
  });
});

describe("a network with a controller", () => {
  async function setup() {
    const wlc = setAccessPoints(controller(AIREOS), "cisco", [lobby, attic]);
    const edge = syntheticDevice({
      sysName: "sw1.example.com",
      sysObjectId: "1.3.6.1.4.1.9.1.2494",
      sysDescr: "Cisco IOS Software [Cupertino], Catalyst L3 Switch Software (CAT9K_IOSXE), Version 17.9.4a, RELEASE SOFTWARE",
      community: COMMUNITY,
      interfaces: [
        { ifIndex: 1, name: "Vlan1", ip: SWITCH, mask: "255.255.255.0" },
        { ifIndex: 11, name: "GigabitEthernet1/0/11" },
      ],
      lldp: [{ localPort: 11, remoteName: "", remotePort: "Gi0", chassisMac: lobby.ethernetMac }],
    });
    test = await makeTestApp({ snmpFactory: fakeSnmpFactory({ [WLC]: wlc, [SWITCH]: edge }) });
    const admin = await adminAgent(test);
    const credential = (await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } })).body.credential.id as number;
    const networkId = (await admin.post("/api/networks").send({ name: "Wireless", targets: `${WLC}, ${SWITCH}`, snmpTimeoutMs: 250, snmpCredentialIds: [credential] })).body.network.id as number;
    const scan = async () => {
      const started = await admin.post(`/api/networks/${networkId}/scan`).send();
      expect(started.status, JSON.stringify(started.body)).toBe(202);
      await test!.ctx.discovery.idle();
      return (await admin.get(`/api/scans/${started.body.run.id}`)).body.log as string;
    };
    const log = await scan();
    const idOf = async (name: string) => (await admin.get(`/api/devices?search=${name}`)).body.items[0].id as number;
    return { admin, networkId, scan, log, wlc, wlcId: await idOf("wlc1"), switchId: await idOf("sw1") };
  }

  it("keeps them with the controller, as no devices of their own, and answers them to anyone signed in", async () => {
    const { admin, networkId, log, wlcId, switchId } = await setup();
    expect(log).toContain("wlc1.example.com, Cisco AireOS, 1 interface, 0 neighbors, 2 access points (new).");
    expect((await admin.get("/api/devices")).body.total).toBe(2);
    const { agent: viewer } = await userAgent(test!, admin, "viewer");
    const listed = await viewer.get(`/api/devices/${wlcId}/access-points`);
    expect(listed.status).toBe(200);
    expect(listed.body.items.map((item: { name: string }) => item.name)).toEqual(["ap-attic", "ap-lobby"]);
    expect(listed.body.items[1]).toEqual({ mac: lobby.mac, ethernetMac: lobby.ethernetMac, name: "ap-lobby", model: "C9120AXI-B", serial: "LAB0061AP01", ip: "192.0.2.161", osVersion: "17.9.4.27", location: "Lobby", status: "up" });
    expect((await viewer.get("/api/devices/999/access-points")).status).toBe(404);
    expect((await admin.get(`/api/devices/${wlcId}`)).body).toMatchObject({ accessPointCount: 2, accessPointsDown: 1 });
    expect((await admin.get(`/api/devices/${switchId}`)).body).toMatchObject({ accessPointCount: 0, accessPointsDown: 0 });

    const csv = await admin.get(`/api/devices/${wlcId}/export.csv?table=accessPoints`);
    expect(csv.headers["content-disposition"]).toContain("nerdpoll-wlc1.example.com-access-points.csv");
    expect(csv.text.split("\r\n")[2]).toBe("ap-lobby,C9120AXI-B,LAB0061AP01,02:00:5e:00:61:10,02:00:5e:00:61:01,192.0.2.161,17.9.4.27,Lobby,up");
    const topology = (await admin.get(`/api/networks/${networkId}/topology`)).body;
    expect(topology.accessPoints.map((item: { deviceId: number; name: string }) => [item.deviceId, item.name])).toEqual([[wlcId, "ap-attic"], [wlcId, "ap-lobby"]]);
  });

  it("finds the controller by an access point's name, serial number, or address, and says why", async () => {
    const { admin } = await setup();
    for (const [search, text] of [
      ["ap-lobby", "Access point ap-lobby"],
      ["LAB0061AP02", "Access point ap-attic · LAB0061AP02"],
      ["192.0.2.162", "Access point ap-attic · 192.0.2.162"],
      ["0200.5e00.6120", "Access point ap-attic · 02:00:5e:00:61:20"],
    ]) {
      const found = (await admin.get(`/api/devices?search=${search}`)).body;
      expect(found.items.map((item: { name: string; matched: { text: string } | null }) => [item.name, item.matched?.text]), search).toEqual([["wlc1.example.com", text]]);
    }
  });

  it("names a switch's neighbor by what its controller says of it", async () => {
    const { admin, networkId, wlcId, switchId } = await setup();
    const { neighbors } = (await admin.get(`/api/devices/${switchId}`)).body;
    expect(neighbors[0].accessPoint).toEqual({ name: "ap-lobby", model: "C9120AXI-B", serial: "LAB0061AP01", controllerId: wlcId, controllerName: "wlc1.example.com" });
    const link = (await admin.get(`/api/networks/${networkId}/topology`)).body.links[0];
    expect(link.b.external).toEqual({ name: "ap-lobby", platform: "C9120AXI-B", role: "wireless", address: "192.0.2.161", deviceId: null });
  });

  it("drops one that left the controller, and keeps all when the controller does not answer for them", async () => {
    const { admin, scan, wlc, wlcId } = await setup();
    const names = async () => (await admin.get(`/api/devices/${wlcId}/access-points`)).body.items.map((item: { name: string }) => item.name);
    setAccessPoints(wlc, "cisco", [lobby]);
    await scan();
    expect(await names()).toEqual(["ap-lobby"]);
    wlc.silentTables = [accessPointTable("cisco")];
    await scan();
    expect(await names()).toEqual(["ap-lobby"]);
    delete wlc.silentTables;
    setAccessPoints(wlc, "cisco", []);
    await scan();
    expect(await names()).toEqual([]);
  });
});
