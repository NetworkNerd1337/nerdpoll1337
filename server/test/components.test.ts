// Hardware inventory (#132): the whole ENTITY-MIB tree read from a device, kept
// as its components, compared between scans, exported, searched, and sent to
// NetBox as inventory items. Synthetic devices, a fake NetBox on 127.0.0.1,
// documentation addresses, and example.com names only.
import { afterEach, describe, expect, it } from "vitest";
import { componentKeys } from "../src/devices/store.js";
import { collectEntity, MAX_COMPONENTS, OID } from "../src/discovery/collect.js";
import { startFakeNetbox, type FakeNetbox } from "./fakeNetbox.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type FakeAgent, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
let netbox: FakeNetbox | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
  await netbox?.close();
  netbox = undefined;
});

const COMMUNITY = "placeholder-community";
const SWITCH = "192.0.2.71";
const TOKEN = "0123456789abcdef0123456789abcdef01234567";
const IOSXE = "Cisco IOS Software, Catalyst L3 Switch Software (CAT9K_IOSXE), IOS-XE Software, Version 17.9.4a";

type Part = NonNullable<Parameters<typeof syntheticDevice>[0]["components"]>[number];

/**
 * A chassis (index 1) with a slot container holding a line card, a second card in a slot of its own, two power
 * supplies, a fan tray, a temperature sensor, two optics on the first card, and a port with no optic.
 */
function parts(change: { optic2Serial?: string; withoutPsu2?: boolean; withPsu3?: boolean } = {}): Part[] {
  return [
    { index: 1000, parent: 1, class: 5, name: "Slot 1", position: 1 },
    { index: 1001, parent: 1000, class: 9, name: "Linecard 1", descr: "8-port 10G line card", model: "C9500-NM-8X", serial: "LAB0000M001", hardwareRev: "V02", fru: true, manufacturer: "Cisco" },
    { index: 1100, parent: 1, class: 5, name: "Slot 2", position: 2 },
    { index: 1101, parent: 1100, class: 9, name: "Linecard 2", model: "C9500-NM-2Q", serial: "LAB0000M002", fru: true },
    { index: 2001, parent: 1, class: 6, name: "Power Supply 1", model: "C9K-PWR-650WAC-R", serial: "LAB0000P001", fru: true, position: 1 },
    ...(change.withoutPsu2 ? [] : [{ index: 2002, parent: 1, class: 6, name: "Power Supply 2", model: "C9K-PWR-650WAC-R", serial: "LAB0000P002", fru: true, position: 2 }]),
    ...(change.withPsu3 ? [{ index: 2003, parent: 1, class: 6, name: "Power Supply 3", model: "C9K-PWR-650WAC-R", serial: "LAB0000P003", fru: true, position: 3 }] : []),
    { index: 3001, parent: 1, class: 7, name: "Fan Tray 1", fru: true },
    { index: 4001, parent: 1, class: 8, name: "Inlet Temp Sensor" },
    { index: 10001, parent: 1001, class: 10, name: "TenGigabitEthernet1/1/1", model: "SFP-10G-LR", serial: "LAB0000O001", manufacturer: "Example Optics", fru: true },
    { index: 10002, parent: 1001, class: 10, name: "TenGigabitEthernet1/1/2", model: "SFP-10G-SR", serial: change.optic2Serial ?? "LAB0000O002", fru: true },
    { index: 10003, parent: 1001, class: 10, name: "TenGigabitEthernet1/1/3" },
  ];
}

function core(change: Parameters<typeof parts>[0] = {}): FakeAgent {
  return syntheticDevice({
    sysName: "hw-core1.example.com",
    sysObjectId: "1.3.6.1.4.1.9.1.2494",
    sysDescr: IOSXE,
    community: COMMUNITY,
    model: "C9500-48Y4C",
    serial: "LAB0000H001",
    interfaces: [{ ifIndex: 1, name: "Vlan1", ip: SWITCH, mask: "255.255.255.0" }],
    components: parts(change),
  });
}

async function setup(agents: Record<string, FakeAgent>, netboxUrl?: string) {
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory(agents) });
  const admin = await adminAgent(test);
  const credential = (await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } })).body.credential.id as number;
  const created = await admin.post("/api/networks").send({ name: "Hardware", site: "HQ", targets: SWITCH, snmpTimeoutMs: 250, snmpCredentialIds: [credential] });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const networkId = created.body.network.id as number;
  let netboxId = 0;
  if (netboxUrl) {
    const connection = await admin.post("/api/netbox").send({ name: "Lab NetBox", url: netboxUrl, token: TOKEN, allowHttp: true, syncAfterScans: false });
    expect(connection.status, JSON.stringify(connection.body)).toBe(201);
    netboxId = connection.body.connection.id as number;
  }
  return { admin, networkId, netboxId };
}

type Admin = Awaited<ReturnType<typeof setup>>["admin"];

async function scan(admin: Admin, networkId: number): Promise<string> {
  const started = await admin.post(`/api/networks/${networkId}/scan`).send();
  expect(started.status, JSON.stringify(started.body)).toBe(202);
  await test!.ctx.discovery.idle();
  const run = await admin.get(`/api/scans/${started.body.run.id}`);
  expect(run.body.run.status, run.body.log).toBe("completed");
  return run.body.log as string;
}

async function deviceId(admin: Admin): Promise<number> {
  const items = (await admin.get("/api/devices?search=hw-core1")).body.items as { id: number }[];
  expect(items).toHaveLength(1);
  return items[0]!.id;
}

describe("ENTITY-MIB hardware (#132)", () => {
  it("reads the tree: what each part is, what it sits in, and leaves out sensors and empty ports", async () => {
    const client = fakeSnmpFactory({ [SWITCH]: core() })(SWITCH, { id: 1, name: "lab", kind: "snmp_v2c", community: COMMUNITY }, { port: 161, timeoutMs: 250, retries: 0 });
    const found = await collectEntity(client);
    // The device's own model and serial are the chassis', as before.
    expect(found.model).toBe("C9500-48Y4C");
    expect(found.serial).toBe("LAB0000H001");
    expect(found.components.map((item) => [item.index, item.class, item.name, item.parent])).toEqual([
      [1, "chassis", "", 0],
      [1001, "module", "Linecard 1", 1],
      [1101, "module", "Linecard 2", 1],
      [2001, "powerSupply", "Power Supply 1", 1],
      [2002, "powerSupply", "Power Supply 2", 1],
      [3001, "fan", "Fan Tray 1", 1],
      [10001, "port", "TenGigabitEthernet1/1/1", 1001],
      [10002, "port", "TenGigabitEthernet1/1/2", 1001],
    ]);
    expect(found.components.find((item) => item.index === 1001)).toEqual({
      index: 1001,
      parent: 1,
      class: "module",
      position: null,
      name: "Linecard 1",
      descr: "8-port 10G line card",
      model: "C9500-NM-8X",
      serial: "LAB0000M001",
      hardwareRev: "V02",
      firmwareRev: "",
      softwareRev: "",
      manufacturer: "Cisco",
      fru: true,
    });
    // The chassis made by model and serial says nothing of being replaceable.
    expect(found.components[0]!.fru).toBeNull();
    expect(found.components.find((item) => item.index === 2001)!.position).toBe(1);
  });

  it("keeps at most 2,000 entries, guards against a loop in ContainedIn, and gives an empty list for an agent without ENTITY-MIB", async () => {
    const agent = syntheticDevice({ sysName: "big.example.com", sysObjectId: "1.3.6.1.4.1.9.1.2494", sysDescr: IOSXE, community: COMMUNITY, interfaces: [] });
    for (let i = 1; i <= MAX_COMPONENTS + 500; i++) {
      agent.values.set(`${OID.entPhysicalClass}.${i}`, 6);
      agent.values.set(`${OID.entPhysicalName}.${i}`, Buffer.from(`PSU ${i}`));
      // Each points at the next: the last points back at the first.
      agent.values.set(`${OID.entPhysicalContainedIn}.${i}`, i === MAX_COMPONENTS + 500 ? 1 : i + 1);
    }
    const client = fakeSnmpFactory({ [SWITCH]: agent })(SWITCH, { id: 1, name: "lab", kind: "snmp_v2c", community: COMMUNITY }, { port: 161, timeoutMs: 250, retries: 0 });
    const found = await collectEntity(client);
    expect(found.components).toHaveLength(MAX_COMPONENTS);
    expect(found.model).toBe("");

    const bare = syntheticDevice({ sysName: "bare.example.com", sysObjectId: "1.3.6.1.4.1.9.1.2494", sysDescr: IOSXE, community: COMMUNITY, interfaces: [] });
    const none = await collectEntity(fakeSnmpFactory({ [SWITCH]: bare })(SWITCH, { id: 1, name: "lab", kind: "snmp_v2c", community: COMMUNITY }, { port: 161, timeoutMs: 250, retries: 0 }));
    expect(none).toEqual({ model: "", serial: "", components: [] });
  });

  it("names each part the same way across polls, whatever ENTITY-MIB numbers it", () => {
    const keys = componentKeys([
      { class: "powerSupply", name: "Power Supply 1", descr: "", model: "" },
      { class: "port", name: "", descr: "SFP-10G-LR", model: "SFP-10G-LR" },
      { class: "port", name: "", descr: "SFP-10G-LR", model: "SFP-10G-LR" },
      { class: "fan", name: "", descr: "", model: "FAN-T1" },
    ]);
    expect(keys).toEqual(["powerSupply|power supply 1", "port|sfp-10g-lr", "port|sfp-10g-lr#1", "fan|fan-t1"]);
  });
});

describe("the hardware of a device in the API", () => {
  it("stores the components, answers them to anyone signed in, exports them, finds the device by a part's serial, and puts them in the topology", async () => {
    const agents = { [SWITCH]: core() };
    const { admin, networkId } = await setup(agents);
    await scan(admin, networkId);
    const id = await deviceId(admin);

    const listed = await admin.get(`/api/devices/${id}/components`);
    expect(listed.status).toBe(200);
    expect(listed.body.items.map((item: { name: string; class: string }) => `${item.class} ${item.name}`)).toEqual([
      "chassis ",
      "module Linecard 1",
      "module Linecard 2",
      "powerSupply Power Supply 1",
      "powerSupply Power Supply 2",
      "fan Fan Tray 1",
      "port TenGigabitEthernet1/1/1",
      "port TenGigabitEthernet1/1/2",
    ]);
    expect(listed.body.items[6]).toMatchObject({ index: 10001, parent: 1001, model: "SFP-10G-LR", serial: "LAB0000O001", manufacturer: "Example Optics", fru: true });
    expect(listed.body.items[6].firstSeenAt).toBe(listed.body.items[6].lastSeenAt);

    // A viewer reads them; an unknown device is a 404.
    const viewer = await userAgent(test!, admin);
    expect((await viewer.agent.get(`/api/devices/${id}/components`)).body.items).toHaveLength(8);
    expect((await admin.get("/api/devices/999999/components")).status).toBe(404);

    // CSV, one row each.
    const csv = await admin.get(`/api/devices/${id}/export.csv?table=components`);
    expect(csv.status).toBe(200);
    expect(csv.headers["content-disposition"]).toContain("nerdpoll-hw-core1.example.com-hardware.csv");
    const lines = csv.text.trim().split(/\r?\n/);
    expect(lines[0]).toBe("index,parent,class,position,name,description,manufacturer,model,serial,hardwareRev,firmwareRev,softwareRev,fru,firstSeenAt,lastSeenAt");
    expect(lines).toHaveLength(9);
    expect(lines[2]).toMatch(/^1001,1,module,,Linecard 1,8-port 10G line card,Cisco,C9500-NM-8X,LAB0000M001,V02,,,yes,/);

    // The Devices search finds the switch by an optic's serial number.
    const search = await admin.get("/api/devices?search=LAB0000O002");
    expect(search.body.items.map((item: { name: string }) => item.name)).toEqual(["hw-core1.example.com"]);

    // The topology document carries them, in the same schema version.
    const topology = await admin.get(`/api/networks/${networkId}/topology`);
    expect(topology.body.schemaVersion).toBe(1);
    expect(topology.body.components).toHaveLength(8);
    expect(topology.body.components[1]).toMatchObject({ deviceId: id, index: 1001, class: "module", serial: "LAB0000M001" });
  });

  it("keeps the stored hardware when a poll lists none, and records a swapped optic, a pulled and an added power supply as changes", async () => {
    const agents: Record<string, FakeAgent> = { [SWITCH]: core() };
    const { admin, networkId } = await setup(agents);
    await scan(admin, networkId);
    const id = await deviceId(admin);
    const firstSeen = (await admin.get(`/api/devices/${id}/components`)).body.items[7].firstSeenAt as string;

    // A poll that answers nothing for ENTITY-MIB keeps the inventory, and records nothing.
    const bare = core();
    for (const key of bare.values.keys()) if (key.startsWith("1.3.6.1.2.1.47.")) bare.values.delete(key);
    agents[SWITCH] = bare;
    const quiet = await scan(admin, networkId);
    expect(quiet).not.toContain("hardware");
    expect((await admin.get(`/api/devices/${id}/components`)).body.items).toHaveLength(8);

    // The second optic swapped, power supply 2 pulled, and a third one added.
    agents[SWITCH] = core({ optic2Serial: "LAB0000O009", withoutPsu2: true, withPsu3: true });
    const log = await scan(admin, networkId);
    expect(log).toContain("1 component added, 1 component removed, 1 component replaced");
    const changes = (await admin.get(`/api/changes?deviceId=${id}`)).body.items as { kind: string; subject: string; before: string; after: string; description: string }[];
    const hardware = changes.filter((item) => item.kind.startsWith("component_"));
    expect(hardware.map((item) => [item.kind, item.subject, item.before, item.after])).toEqual([
      ["component_added", "Power Supply 3", "", "C9K-PWR-650WAC-R, serial LAB0000P003"],
      ["component_replaced", "TenGigabitEthernet1/1/2", "SFP-10G-SR, serial LAB0000O002", "SFP-10G-SR, serial LAB0000O009"],
      ["component_removed", "Power Supply 2", "C9K-PWR-650WAC-R, serial LAB0000P002", ""],
    ]);
    expect(hardware[1]!.description).toBe("hardware replaced: TenGigabitEthernet1/1/2, SFP-10G-SR, serial LAB0000O002 → SFP-10G-SR, serial LAB0000O009");
    // The swapped optic is new to NerdPoll; the first one keeps when it was first seen.
    const now = (await admin.get(`/api/devices/${id}/components`)).body.items as { name: string; serial: string; firstSeenAt: string }[];
    expect(now.find((item) => item.name === "TenGigabitEthernet1/1/2")!.firstSeenAt).not.toBe(firstSeen);
    expect(now.find((item) => item.name === "TenGigabitEthernet1/1/1")!.firstSeenAt).toBe((await admin.get(`/api/devices/${id}/components`)).body.items[6].firstSeenAt);
    expect(now.map((item) => item.name)).toContain("Power Supply 3");
    expect(now.map((item) => item.name)).not.toContain("Power Supply 2");
  });

  it("makes no hardware changes for a device's first inventory, as after an upgrade", async () => {
    const plain = syntheticDevice({ sysName: "hw-core1.example.com", sysObjectId: "1.3.6.1.4.1.9.1.2494", sysDescr: IOSXE, community: COMMUNITY, interfaces: [{ ifIndex: 1, name: "Vlan1", ip: SWITCH, mask: "255.255.255.0" }] });
    const agents: Record<string, FakeAgent> = { [SWITCH]: plain };
    const { admin, networkId } = await setup(agents);
    await scan(admin, networkId);
    agents[SWITCH] = core();
    const log = await scan(admin, networkId);
    expect(log).not.toContain("component");
    const id = await deviceId(admin);
    expect((await admin.get(`/api/devices/${id}/components`)).body.items).toHaveLength(8);
  });
});

describe("NetBox inventory items (#132)", () => {
  it("creates an inventory item for each part with a serial, changes only its own, and deletes only when asked", async () => {
    netbox = await startFakeNetbox({ tokens: { [TOKEN]: "write" } });
    const agents: Record<string, FakeAgent> = { [SWITCH]: core() };
    const { admin, networkId, netboxId } = await setup(agents, netbox.url);
    await scan(admin, networkId);

    // Someone else's item with the serial of linecard 2 is left alone.
    const first = await admin.post(`/api/netbox/${netboxId}/sync`).send({});
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const items = () => netbox!.objects("dcim/inventory-items");
    // The chassis is the device itself, which has its serial: it is no inventory item.
    expect(items().map((item) => [item.name, item.part_id, item.serial, item.discovered])).toEqual([
      ["Linecard 1", "C9500-NM-8X", "LAB0000M001", true],
      ["Linecard 2", "C9500-NM-2Q", "LAB0000M002", true],
      ["Power Supply 1", "C9K-PWR-650WAC-R", "LAB0000P001", true],
      ["Power Supply 2", "C9K-PWR-650WAC-R", "LAB0000P002", true],
      ["TenGigabitEthernet1/1/1", "SFP-10G-LR", "LAB0000O001", true],
      ["TenGigabitEthernet1/1/2", "SFP-10G-SR", "LAB0000O002", true],
    ]);
    const device = netbox.objects("dcim/devices")[0]!;
    expect(items().every((item) => item.device === device.id && (item.tags as number[]).length === 1)).toBe(true);
    const makers = netbox.objects("dcim/manufacturers").map((item) => item.name);
    expect(makers).toEqual(expect.arrayContaining(["Cisco", "Example Optics"]));
    expect(first.body.lines.filter((line: { object: string }) => line.object === "inventory item")).toHaveLength(6);

    // A second sync changes nothing.
    const second = await admin.post(`/api/netbox/${netboxId}/sync`).send({});
    expect(second.body.lines.filter((line: { object: string }) => line.object === "inventory item")).toEqual([]);

    // Swap the optic and pull a power supply: a new item for the new optic; the old ones stay until the connection deletes what was removed.
    netbox.seed("dcim/inventory-items", { device: device.id, name: "Spare optic", serial: "LAB0000O009" });
    agents[SWITCH] = core({ optic2Serial: "LAB0000O009", withoutPsu2: true });
    await scan(admin, networkId);
    const third = await admin.post(`/api/netbox/${netboxId}/sync`).send({});
    const lines = third.body.lines.filter((line: { object: string }) => line.object === "inventory item") as { action: string; name: string; detail: string }[];
    expect(lines.map((line) => [line.action, line.name])).toEqual([
      ["conflict", "hw-core1.example.com TenGigabitEthernet1/1/2"],
      ["leave", "hw-core1.example.com Power Supply 2"],
      ["leave", "hw-core1.example.com TenGigabitEthernet1/1/2"],
    ]);
    expect(lines[0]!.detail).toBe("NetBox already has serial LAB0000O009 on this device, not made by NerdPoll. Left alone.");
    expect(lines[1]!.detail).toBe("No longer in the device. Left in NetBox: Delete removed devices is off.");

    expect((await admin.put(`/api/netbox/${netboxId}`).send({ name: "Lab NetBox", allowHttp: true, syncAfterScans: false, deleteRemoved: true })).status).toBe(200);
    const fourth = await admin.post(`/api/netbox/${netboxId}/sync`).send({});
    expect(fourth.body.lines.filter((line: { object: string; action: string }) => line.object === "inventory item" && line.action === "delete")).toHaveLength(2);
    expect(items().map((item) => item.serial)).not.toContain("LAB0000P002");
    expect(items().map((item) => item.serial)).toContain("LAB0000O009");
  });
});
