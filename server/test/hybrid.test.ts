// Hybrid links (issue #14): cloud links and BGP sessions that end on a polled device.
// Each join rule and the ambiguity rule, on hand-made rows; then the whole path with
// synthetic routers and the fake AWS, Azure, and GCP accounts.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { buildNetworkJson } from "../src/consumers/networkJson.js";
import { Database } from "../src/db/database.js";
import { MIGRATIONS } from "../src/db/migrations.js";
import { joinHybrid, type HybridInput } from "../src/devices/hybrid.js";
import type { DeclaredLinkRow, DeviceRow, InterfaceRow, RoutingPeerRow } from "../src/devices/store.js";
import { fakeAwsFactory, LAB_AWS_ACCESS_KEY_ID, LAB_AWS_IDS, LAB_AWS_SECRET, labAwsAccount } from "./fakeAws.js";
import { fakeAzureFactory, LAB_AZURE_CLIENT, LAB_AZURE_SECRET, LAB_AZURE_TENANT, labAzureTenant } from "./fakeAzure.js";
import { fakeGcpFactory, gcpKeyFile, labGcpAccount, LAB_GCP_PROJECT, placeholderKeyPair } from "./fakeGcp.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

describe("migration 6", () => {
  it("adds the cloud side's AS to routing peers and keeps every peer already stored", () => {
    const dir = mkdtempSync(joinPath(tmpdir(), "nerdpoll-migrate-"));
    try {
      const file = joinPath(dir, "nerdpoll.db");
      const old = new DatabaseSync(file);
      old.exec("CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
      for (const migration of MIGRATIONS.filter((item) => item.id <= 5)) {
        old.exec(migration.sql);
        old.prepare("INSERT INTO schema_migrations VALUES (?, ?, ?)").run(migration.id, migration.name, "2026-01-01T00:00:00.000Z");
      }
      old.prepare("INSERT INTO devices (management_ip, first_seen_at, last_seen_at, last_polled_at) VALUES ('192.0.2.1', 'now', 'now', 'now')").run();
      old.prepare("INSERT INTO routing_peers (device_id, protocol, source, remote_address, remote_as, state, up) VALUES (1, 'bgp', 'gcp', '169.254.10.2', 65010, 'Established', 1)").run();
      old.close();
      const db = new Database(file);
      expect(db.all("SELECT source, remote_address, remote_as, local_as, up FROM routing_peers")).toEqual([{ source: "gcp", remote_address: "169.254.10.2", remote_as: 65010, local_as: null, up: 1 }]);
      db.run("UPDATE routing_peers SET local_as = 64512");
      expect(db.get("SELECT local_as FROM routing_peers")).toEqual({ local_as: 64512 });
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// --- the join rules, on hand-made rows ------------------------------------------------

let nextId = 1;
function device(fields: Partial<DeviceRow> & Pick<DeviceRow, "sys_name" | "polled_via">): DeviceRow {
  return {
    id: nextId++,
    network_id: fields.polled_via === "snmp" || fields.polled_via === "ssh" ? 1 : 2,
    management_ip: "",
    hostname: "",
    sys_descr: "",
    sys_object_id: "",
    sys_object_name: "",
    sys_location: "",
    sys_contact: "",
    uptime_seconds: null,
    vendor: "",
    platform: "",
    os_version: "",
    model: "",
    serial: "",
    role: "router",
    site: "",
    status: "up",
    snmp_credential_id: null,
    ssh_credential_id: null,
    snmp_version: "",
    ssh_host_key: "",
    first_seen_at: "",
    last_seen_at: "",
    last_polled_at: "",
    last_scan_run_id: null,
    cloud_resource_id: fields.polled_via === "snmp" || fields.polled_via === "ssh" ? "" : `res-${fields.sys_name}`,
    cloud_account: "",
    cloud_region: "",
    cloud_details: "{}",
    tcp_answer: "",
    stale_since: null,
    ...fields,
  };
}
function port(owner: DeviceRow, name: string, addresses: string[]): InterfaceRow {
  const parsed = addresses.map((text) => ({ address: text.split("/")[0]!, prefix: Number(text.split("/")[1]) }));
  return {
    id: nextId++,
    device_id: owner.id,
    if_index: nextId,
    name,
    descr: name,
    alias: "",
    if_type: null,
    mtu: null,
    speed_mbps: null,
    mac: "",
    admin_status: "up",
    oper_status: "up",
    ipv4: JSON.stringify(parsed.filter((entry) => !entry.address.includes(":"))),
    ipv6: JSON.stringify(parsed.filter((entry) => entry.address.includes(":"))),
    vrf: "",
    member_of: "",
    switchport_mode: "",
    access_vlan: null,
    native_vlan: null,
    trunk_vlans: null,
  };
}
function cloudLink(owner: DeviceRow, local: string, fields: Partial<DeclaredLinkRow>): DeclaredLinkRow {
  return { id: nextId++, device_id: owner.id, local_interface: local, remote_resource_id: "", remote_interface: "", remote_name: "", remote_platform: "", remote_role: "router", remote_ip: "", label: "IPsec tunnel", state: "", ...fields };
}
function peer(owner: DeviceRow, fields: Partial<RoutingPeerRow> & Pick<RoutingPeerRow, "remote_address">): RoutingPeerRow {
  return {
    id: nextId++,
    device_id: owner.id,
    protocol: "bgp",
    source: owner.polled_via,
    local_interface: "",
    local_address: "",
    remote_id: "",
    local_id: "",
    remote_as: null,
    local_as: null,
    state: "established",
    up: 1,
    vrf: "",
    ...fields,
  };
}
const join = (input: Partial<HybridInput>) => joinHybrid({ devices: [], interfaces: [], declaredLinks: [], routingPeers: [], ...input });

describe("hybrid joins: a cloud link's far address", () => {
  it("ends on the one polled device with that address, on the interface that holds it", () => {
    const router = device({ sys_name: "edge-rtr.example.com", polled_via: "snmp" });
    const gateway = device({ sys_name: "vpn-gw", polled_via: "aws" });
    const tunnel = cloudLink(gateway, "vpn tunnel 1", { remote_ip: "203.0.113.46", remote_resource_id: "cgw-not-a-device" });
    const result = join({ devices: [router, gateway], interfaces: [port(router, "Gi0/0/1", ["203.0.113.46/30"])], declaredLinks: [tunnel] });
    expect(result.notes).toEqual([]);
    expect(result.joins).toEqual([
      {
        kind: "cloud",
        cloud: { deviceId: gateway.id, interface: "vpn tunnel 1", label: "IPsec tunnel" },
        terrestrial: { deviceId: router.id, interface: "Gi0/0/1", label: "IPsec tunnel" },
        declaredLinkId: tunnel.id,
      },
    ]);
  });

  it("matches a management address that is on no interface, standing for itself", () => {
    const router = device({ sys_name: "br-rtr", polled_via: "ssh", management_ip: "198.51.100.1" });
    const gateway = device({ sys_name: "hub-vpngw", polled_via: "azure" });
    const result = join({ devices: [router, gateway], declaredLinks: [cloudLink(gateway, "branch-lng", { remote_ip: "198.51.100.1" })] });
    expect(result.joins.map((entry) => entry.terrestrial)).toEqual([{ deviceId: router.id, interface: "198.51.100.1", label: "IPsec tunnel" }]);
  });

  it("leaves out a link-local address, a far end that is a cloud resource NerdPoll holds, and a polled device's own links", () => {
    const router = device({ sys_name: "rtr", polled_via: "snmp" });
    const gateway = device({ sys_name: "gw", polled_via: "gcp" });
    const other = device({ sys_name: "peer-gw", polled_via: "gcp" });
    const result = join({
      devices: [router, gateway, other],
      interfaces: [port(router, "Tunnel1", ["169.254.20.2/29"]), port(router, "Gi0/0/1", ["203.0.113.46/30"])],
      declaredLinks: [
        cloudLink(gateway, "VLAN 100", { remote_ip: "169.254.20.2" }),
        cloudLink(gateway, "tunnel-9", { remote_ip: "203.0.113.46", remote_resource_id: other.cloud_resource_id }),
        cloudLink(router, "Gi0/0/1", { remote_ip: "203.0.113.46" }),
      ],
    });
    expect(result.joins).toEqual([]);
    expect(result.notes).toEqual([]);
  });

  it("notes an address two polled devices have, and draws neither", () => {
    const a = device({ sys_name: "rtr-a.example.com", polled_via: "snmp" });
    const b = device({ sys_name: "rtr-b.example.com", polled_via: "snmp" });
    const gateway = device({ sys_name: "core-tgw", polled_via: "aws" });
    const result = join({
      devices: [a, b, gateway],
      interfaces: [port(a, "Gi0/0/1", ["203.0.113.46/30"]), port(b, "ge-0/0/0", ["203.0.113.46/30"])],
      declaredLinks: [cloudLink(gateway, "vpn tunnel 1", { remote_ip: "203.0.113.46" })],
    });
    expect(result.joins).toEqual([]);
    expect(result.notes).toEqual([{ text: "core-tgw vpn tunnel 1 (IPsec tunnel) ends at 203.0.113.46, an address of 2 polled devices: rtr-a, rtr-b. Not drawn.", deviceIds: [gateway.id, a.id, b.id] }]);
  });
});

describe("hybrid joins: BGP sessions", () => {
  function pair() {
    const router = device({ sys_name: "wan-rtr.example.com", polled_via: "snmp" });
    const gateway = device({ sys_name: "core-tgw", polled_via: "aws" });
    return { router, gateway };
  }

  it("pairs a cloud session with the polled router's peer at its address, on the interface that holds the far address", () => {
    const { router, gateway } = pair();
    const session = peer(gateway, { local_interface: "dxvif-1", local_address: "198.51.100.241", remote_address: "198.51.100.242", remote_as: 65010, local_as: 64513 });
    const theirs = peer(router, { remote_address: "198.51.100.241", remote_as: 64513 });
    const result = join({ devices: [router, gateway], interfaces: [port(router, "Gi0/0/2", ["198.51.100.242/30"])], routingPeers: [session, theirs] });
    expect(result.joins).toEqual([
      {
        kind: "bgp",
        cloud: { deviceId: gateway.id, interface: "dxvif-1", label: "BGP AS 65010" },
        terrestrial: { deviceId: router.id, interface: "Gi0/0/2", label: "BGP AS 64513" },
        cloudPeerId: session.id,
        polledPeerId: theirs.id,
      },
    ]);
  });

  it("needs the far address on the router, and AS numbers that agree", () => {
    const { router, gateway } = pair();
    const session = peer(gateway, { local_interface: "dxvif-1", local_address: "198.51.100.241", remote_address: "198.51.100.242", local_as: 64513 });
    const interfaces = [port(router, "Gi0/0/2", ["198.51.100.242/30"])];
    // The router's peer names another AS.
    expect(join({ devices: [router, gateway], interfaces, routingPeers: [session, peer(router, { remote_address: "198.51.100.241", remote_as: 64999 })] }).joins).toEqual([]);
    // The session's far address is not the router's.
    expect(join({ devices: [router, gateway], routingPeers: [session, peer(router, { remote_address: "198.51.100.241", remote_as: 64513 })] }).joins).toEqual([]);
    // Without an interface list, the peer's own local address will do.
    expect(join({ devices: [router, gateway], routingPeers: [session, peer(router, { remote_address: "198.51.100.241", local_address: "198.51.100.242", local_interface: "ge-0/0/2" })] }).joins).toHaveLength(1);
  });

  it("matches a link-local inside address only with the AS or the tunnel's outside address", () => {
    const { router, gateway } = pair();
    const interfaces = [port(router, "Tunnel1", ["169.254.11.2/30"]), port(router, "Gi0/0/1", ["203.0.113.46/30"])];
    const session = (fields: Partial<RoutingPeerRow> = {}) => peer(gateway, { local_interface: "vpn tunnel 1", local_address: "169.254.11.1", remote_address: "169.254.11.2", ...fields });
    const theirs = (fields: Partial<RoutingPeerRow> = {}) => peer(router, { remote_address: "169.254.11.1", ...fields });
    const outside = cloudLink(gateway, "vpn tunnel 1", { remote_ip: "203.0.113.46" });
    // Neither: the address alone is not enough.
    expect(join({ devices: [router, gateway], interfaces, routingPeers: [session(), theirs()] }).joins).toEqual([]);
    // The AS on both sides.
    expect(join({ devices: [router, gateway], interfaces, routingPeers: [session({ local_as: 64512 }), theirs({ remote_as: 64512 })] }).joins).toHaveLength(1);
    // The outside address of the tunnel the session runs over is on the router.
    expect(join({ devices: [router, gateway], interfaces, declaredLinks: [outside], routingPeers: [session(), theirs()] }).joins.map((entry) => entry.kind)).toEqual(["cloud", "bgp"]);
  });

  it("follows a Cloud Router's session to its tunnel, one hop, for the outside address", () => {
    const router = device({ sys_name: "wan-rtr", polled_via: "snmp" });
    const cloudRouter = device({ sys_name: "cr-central", polled_via: "gcp" });
    const vpn = device({ sys_name: "ha-vpn-central", polled_via: "gcp" });
    const result = join({
      devices: [router, cloudRouter, vpn],
      interfaces: [port(router, "Tunnel3", ["169.254.12.2/30"]), port(router, "Gi0/0/1", ["203.0.113.46/30"])],
      declaredLinks: [
        cloudLink(cloudRouter, "if-tunnel-0", { remote_resource_id: vpn.cloud_resource_id, remote_interface: "tunnel-0", label: "BGP over IPsec" }),
        cloudLink(vpn, "tunnel-0", { remote_ip: "203.0.113.46" }),
      ],
      routingPeers: [peer(cloudRouter, { local_interface: "if-tunnel-0", local_address: "169.254.12.1", remote_address: "169.254.12.2" }), peer(router, { remote_address: "169.254.12.1" })],
    });
    expect(result.joins.filter((entry) => entry.kind === "bgp").map((entry) => [entry.cloud.interface, entry.terrestrial.interface])).toEqual([["if-tunnel-0", "Tunnel3"]]);
  });

  it("notes a router's peer that fits two cloud sessions equally, and draws neither", () => {
    const router = device({ sys_name: "wan-rtr1.example.com", polled_via: "snmp" });
    const tgw = device({ sys_name: "core-tgw", polled_via: "aws" });
    const cloudRouter = device({ sys_name: "cr-central", polled_via: "gcp" });
    const theirs = peer(router, { remote_address: "169.254.10.1", remote_as: 64512 });
    const result = join({
      devices: [router, tgw, cloudRouter],
      interfaces: [port(router, "Tunnel2", ["169.254.10.2/30"])],
      routingPeers: [
        peer(tgw, { local_interface: "vpn tunnel 2", local_address: "169.254.10.1", remote_address: "169.254.10.2", local_as: 64512 }),
        peer(cloudRouter, { local_interface: "if-tunnel-0", local_address: "169.254.10.1", remote_address: "169.254.10.2", local_as: 64512 }),
        theirs,
      ],
    });
    expect(result.joins).toEqual([]);
    expect(result.notes).toEqual([
      {
        text: "wan-rtr1's BGP peer 169.254.10.1 (AS 64512) matches 2 cloud BGP sessions: core-tgw (vpn tunnel 2, AS 64512), cr-central (if-tunnel-0, AS 64512). Not drawn.",
        deviceIds: [router.id, tgw.id, cloudRouter.id],
      },
    ]);
  });

  it("lets the session with more evidence win: the tunnel's outside address as well as the AS", () => {
    const router = device({ sys_name: "wan-rtr1", polled_via: "snmp" });
    const tgw = device({ sys_name: "core-tgw", polled_via: "aws" });
    const cloudRouter = device({ sys_name: "cr-central", polled_via: "gcp" });
    const winner = peer(tgw, { local_interface: "vpn tunnel 1", local_address: "169.254.11.1", remote_address: "169.254.11.2", local_as: 64512 });
    const result = join({
      devices: [router, tgw, cloudRouter],
      interfaces: [port(router, "Tunnel1", ["169.254.11.2/30"]), port(router, "Gi0/0/1", ["203.0.113.46/30"])],
      declaredLinks: [cloudLink(tgw, "vpn tunnel 1", { remote_ip: "203.0.113.46" })],
      routingPeers: [winner, peer(cloudRouter, { local_interface: "if-tunnel-1", local_address: "169.254.11.1", remote_address: "169.254.11.2", local_as: 64512 }), peer(router, { remote_address: "169.254.11.1", remote_as: 64512 })],
    });
    expect(result.notes).toEqual([]);
    expect(result.joins.filter((entry) => entry.kind === "bgp").map((entry) => entry.cloudPeerId)).toEqual([winner.id]);
  });

  it("notes a cloud session that fits peers on two polled devices, and draws neither", () => {
    const a = device({ sys_name: "rtr-a", polled_via: "snmp", management_ip: "192.0.2.61" });
    const b = device({ sys_name: "rtr-b", polled_via: "snmp", management_ip: "192.0.2.62" });
    const gateway = device({ sys_name: "corp-er", polled_via: "azure" });
    const result = join({
      devices: [a, b, gateway],
      routingPeers: [
        peer(gateway, { local_interface: "AzurePrivatePeering primary", local_address: "198.51.100.246", remote_address: "198.51.100.245", local_as: 12076 }),
        peer(a, { remote_address: "198.51.100.246", local_address: "198.51.100.245", remote_as: 12076 }),
        peer(b, { remote_address: "198.51.100.246", local_address: "198.51.100.245", remote_as: 12076 }),
      ],
    });
    expect(result.joins).toEqual([]);
    expect(result.notes.map((entry) => entry.text)).toEqual([
      "corp-er (AzurePrivatePeering primary, AS 12076)'s BGP session from 198.51.100.246 to 198.51.100.245 matches BGP peers on 2 polled devices: rtr-a, rtr-b. Not drawn.",
    ]);
  });
});

// --- the whole path: synthetic routers, fake clouds, the API, the scan log, NerdGram's JSON ---

const COMMUNITY = "placeholder-community";
const KEY = placeholderKeyPair();
const ID = LAB_AWS_IDS;

/** The acceptance lab's WAN and branch routers, as far as hybrid links need them. */
function routers() {
  return {
    "198.51.100.65": syntheticDevice({
      community: COMMUNITY,
      sysName: "wan-rtr1.example.com",
      sysObjectId: "1.3.6.1.4.1.9.1.1",
      sysDescr: "Cisco IOS Software, ISR4000 Software (X86_64_LINUX_IOSD-UNIVERSALK9-M), Version 17.6.5",
      interfaces: [
        { ifIndex: 2, name: "GigabitEthernet0/0/1", ip: "203.0.113.46", mask: "255.255.255.252" },
        { ifIndex: 9, name: "Loopback0", ip: "198.51.100.65", mask: "255.255.255.255" },
        { ifIndex: 11, name: "Tunnel1", ip: "169.254.11.2", mask: "255.255.255.252" },
        { ifIndex: 12, name: "Tunnel2", ip: "169.254.10.2", mask: "255.255.255.252" },
      ],
      bgp: [
        { remote: "203.0.113.45", as: 64500 },
        { remote: "169.254.11.1", as: 64512, local: "169.254.11.2" },
        { remote: "169.254.10.1", as: 64512, local: "169.254.10.2" },
      ],
    }),
    "198.51.100.1": syntheticDevice({
      community: COMMUNITY,
      sysName: "br-rtr1.example.com",
      sysObjectId: "1.3.6.1.4.1.2636.1.1.1.2.135",
      sysDescr: "Juniper Networks, Inc. srx345 internet router, kernel JUNOS 22.4R2-S2",
      interfaces: [{ ifIndex: 502, name: "ge-0/0/1", ip: "198.51.100.1" }],
      bgp: [{ remote: "203.0.113.142", as: 65515, local: "198.51.100.1" }],
    }),
  };
}

async function setup() {
  test = await makeTestApp({
    snmpFactory: fakeSnmpFactory(routers()),
    awsApi: fakeAwsFactory([labAwsAccount()]),
    azureApi: fakeAzureFactory([labAzureTenant()]),
    gcpApi: fakeGcpFactory([{ ...labGcpAccount(), publicKey: KEY.publicKey }]),
  });
  const admin = await adminAgent(test);
  const credential = async (body: Record<string, unknown>) => {
    const created = await admin.post("/api/credentials").send(body);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    return created.body.credential.id as number;
  };
  const snmp = await credential({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } });
  const aws = await credential({ kind: "aws", name: "Lab AWS", username: LAB_AWS_ACCESS_KEY_ID, secrets: { secret: LAB_AWS_SECRET } });
  const azure = await credential({ kind: "azure", name: "Lab Azure", tenantId: LAB_AZURE_TENANT, username: LAB_AZURE_CLIENT, secrets: { secret: LAB_AZURE_SECRET } });
  const gcp = await credential({ kind: "gcp", name: "Lab GCP", secrets: { secret: gcpKeyFile(KEY.privateKey) } });
  const network = async (body: Record<string, unknown>) => {
    const created = await admin.post("/api/networks").send(body);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    return created.body.network.id as number;
  };
  const networks = {
    wan: await network({ name: "WAN", targets: "198.51.100.65\n198.51.100.1", snmpCredentialIds: [snmp], snmpTimeoutMs: 250 }),
    aws: await network({ name: "AWS", kind: "aws", cloudCredentialId: aws, cloudScope: "us-east-1" }),
    azure: await network({ name: "Azure", kind: "azure", cloudCredentialId: azure, cloudScope: "" }),
    gcp: await network({ name: "GCP", kind: "gcp", cloudCredentialId: gcp, cloudScope: LAB_GCP_PROJECT }),
  };
  const scan = async (networkId: number) => {
    const started = await admin.post(`/api/networks/${networkId}/scan`).send();
    expect(started.status).toBe(202);
    await test!.ctx.discovery.idle();
    const run = await admin.get(`/api/scans/${started.body.run.id}`);
    expect(run.body.run.status, run.body.log).toBe("completed");
    return run.body.log as string;
  };
  const deviceByName = async (name: string) => {
    const list = await admin.get(`/api/devices?search=${encodeURIComponent(name)}&pageSize=200`);
    const item = list.body.items.find((entry: { name: string }) => entry.name === name);
    expect(item, `device ${name}`).toBeTruthy();
    return (await admin.get(`/api/devices/${item.id}`)).body;
  };
  return { admin, networks, scan, deviceByName };
}

type LinkEntry = { kind: string; localInterface: string; remoteName: string; remoteInterface: string; label: string; inferred: boolean; remoteDeviceId: number | null };
const lines = (links: LinkEntry[]) => links.map((entry) => `${entry.kind} ${entry.localInterface} -> ${entry.remoteName} ${entry.remoteInterface}${entry.label ? ` (${entry.label})` : ""}${entry.inferred ? " inferred" : ""}`);

describe("hybrid links end to end", () => {
  it("join cloud tunnels, circuits, and BGP sessions to polled routers, and log what they cannot settle", async () => {
    const { networks, scan, deviceByName } = await setup();
    await scan(networks.wan);
    // The terrestrial scan alone has nothing to join.
    const awsLog = await scan(networks.aws);
    expect(awsLog).toContain("Hybrid links: joined to wan-rtr1 in other networks.");

    const wan = await deviceByName("wan-rtr1.example.com");
    const tgw = await deviceByName("core-tgw");
    // With AWS alone, both tunnels' BGP sessions are settled.
    expect(wan.routingPeers.find((entry: { remoteAddress: string }) => entry.remoteAddress === "169.254.10.1").knownDeviceId).toBe(tgw.device.id);

    await scan(networks.azure);
    const gcpLog = await scan(networks.gcp);
    expect(gcpLog).toContain("Hybrid links: joined to wan-rtr1 in other networks.");
    expect(gcpLog).toContain(
      `Hybrid links: wan-rtr1's BGP peer 169.254.10.1 (AS 64512) matches 2 cloud BGP sessions: core-tgw (${ID.vpn} tunnel 2, AS 64512), cr-central (if-tunnel-0, AS 64512). Not drawn.`,
    );
    // The terrestrial scan logs the same, from its side.
    const wanLog = await scan(networks.wan);
    expect(wanLog).toContain("Hybrid links: joined to core-tgw (AWS), ha-vpn-central (GCP), hub-vpngw (Azure) in other networks.");
    expect(wanLog).toContain("Hybrid links: wan-rtr1's BGP peer 169.254.10.1 (AS 64512) matches 2 cloud BGP sessions");

    // The cloud side: the customer gateway stub is wan-rtr1, on the interface with 203.0.113.46.
    const tgwAfter = await deviceByName("core-tgw");
    const wanAfter = await deviceByName("wan-rtr1.example.com");
    expect(lines(tgwAfter.links)).toEqual(
      expect.arrayContaining([
        `cloud ${ID.vpn} tunnel 1 -> wan-rtr1 GigabitEthernet0/0/1 (IPsec tunnel)`,
        `cloud ${ID.vpn} tunnel 2 -> wan-rtr1 GigabitEthernet0/0/1 (IPsec tunnel)`,
        `bgp ${ID.vpn} tunnel 1 -> wan-rtr1 Tunnel1 (BGP AS 65010) inferred`,
      ]),
    );
    expect(lines(tgwAfter.links).some((line) => line.includes("hq-wan-rtr1"))).toBe(false);
    expect(tgwAfter.links.filter((entry: LinkEntry) => entry.remoteName === "wan-rtr1").every((entry: LinkEntry) => entry.remoteDeviceId === wanAfter.device.id)).toBe(true);
    // Tunnel 2's session is the ambiguous one: no BGP link. Its tunnel is down in any case.
    expect(lines(tgwAfter.links).filter((line) => line.startsWith(`bgp ${ID.vpn} tunnel 2`))).toEqual([]);

    // The polled side: wan-rtr1 shows the cloud gateways at its edge.
    expect(lines(wanAfter.links)).toEqual(
      expect.arrayContaining([
        `cloud GigabitEthernet0/0/1 -> core-tgw ${ID.vpn} tunnel 1 (IPsec tunnel)`,
        `cloud GigabitEthernet0/0/1 -> core-tgw ${ID.vpn} tunnel 2 (IPsec tunnel)`,
        "cloud GigabitEthernet0/0/1 -> ha-vpn-central tunnel-0 (IPsec tunnel)",
        `bgp Tunnel1 -> core-tgw ${ID.vpn} tunnel 1 (BGP AS 64512) inferred`,
        // The ambiguous peer is drawn as before: a BGP peer named by its address.
        "bgp Tunnel2 -> 169.254.10.1 169.254.10.1 (BGP AS 64512) inferred",
      ]),
    );
    expect(wanAfter.links.find((entry: LinkEntry) => entry.remoteName === "core-tgw").remoteDeviceId).toBe(tgwAfter.device.id);
    const peers = Object.fromEntries(wanAfter.routingPeers.map((entry: { remoteAddress: string; knownDeviceId: number | null }) => [entry.remoteAddress, entry.knownDeviceId]));
    expect(peers).toEqual({ "169.254.10.1": null, "169.254.11.1": tgwAfter.device.id, "203.0.113.45": null });

    // GCP: tunnel-0 ends on wan-rtr1; tunnel-1's peer 203.0.113.45 is no polled device, so it stays the external gateway.
    const haVpn = await deviceByName("ha-vpn-central");
    expect(lines(haVpn.links)).toEqual(expect.arrayContaining(["cloud tunnel-0 -> wan-rtr1 GigabitEthernet0/0/1 (IPsec tunnel)", "cloud tunnel-1 -> branch-peer interface 1 (IPsec tunnel)"]));
    const cloudRouter = await deviceByName("cr-central");
    expect(cloudRouter.routingPeers.map((entry: { knownDeviceId: number | null }) => entry.knownDeviceId)).toEqual([null, null, null]);
    expect(lines(cloudRouter.links).filter((line) => line.startsWith("bgp"))).toEqual([]);

    // Azure: the local network gateway is br-rtr1, and the gateway's BGP session (not link-local) is br-rtr1's peer.
    const vpnGateway = await deviceByName("hub-vpngw");
    const branch = await deviceByName("br-rtr1.example.com");
    // The session runs between the same two interfaces as the tunnel, so the tunnel's link stands for both.
    expect(lines(vpnGateway.links)).toContain("cloud branch-lng -> br-rtr1 ge-0/0/1 (IPsec tunnel)");
    expect(lines(branch.links)).toContain("cloud ge-0/0/1 -> hub-vpngw branch-lng (IPsec tunnel)");
    expect(lines(branch.links).filter((line) => line.startsWith("bgp"))).toEqual([]);
    expect(vpnGateway.routingPeers[0].knownDeviceId).toBe(branch.device.id);

    // NerdGram: each network stays one diagram, with the other side's device at its edge.
    const awsJson = buildNetworkJson(test!.ctx.devices.forNetwork(networks.aws));
    expect(awsJson.devices).toContainEqual({ name: "wan-rtr1", platform: expect.any(String), role: expect.any(String), managementIp: "198.51.100.65" });
    expect(awsJson.devices.some((entry) => entry.name === "hq-wan-rtr1")).toBe(false);
    expect(awsJson.links).toContainEqual({ a: { device: "core-tgw", interface: `${ID.vpn} tunnel 1` }, b: { device: "wan-rtr1", interface: "GigabitEthernet0/0/1" }, label: "IPsec tunnel" });
    expect(awsJson.links).toContainEqual({ a: { device: "core-tgw", interface: `${ID.vpn} tunnel 1` }, b: { device: "wan-rtr1", interface: "Tunnel1" }, label: "BGP AS 65010", inferred: true });
    const wanJson = buildNetworkJson(test!.ctx.devices.forNetwork(networks.wan));
    expect(wanJson.devices).toContainEqual({ name: "core-tgw", platform: "AWS Transit Gateway", role: "router" });
    expect(wanJson.links).toContainEqual({ a: { device: "wan-rtr1", interface: "GigabitEthernet0/0/1" }, b: { device: "core-tgw", interface: `${ID.vpn} tunnel 1` }, label: "IPsec tunnel" });
    for (const json of [awsJson, wanJson, buildNetworkJson(test!.ctx.devices.forNetwork(networks.gcp)), buildNetworkJson(test!.ctx.devices.forNetwork(networks.azure))]) {
      const names = json.devices.map((entry) => entry.name);
      expect(new Set(names.map((name) => name.toLowerCase())).size).toBe(names.length);
      for (const link of json.links) for (const end of [link.a, link.b]) expect(names).toContain(end.device);
    }
  });
});
