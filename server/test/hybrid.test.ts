// Hybrid links (issue #14): cloud links and BGP sessions that end on a polled device.
// Each join rule and the ambiguity rule, on hand-made rows; then the whole path with
// synthetic routers and the fake AWS, Azure, and GCP accounts.
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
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
import { listenFakeNerdgram } from "./fakeNerdgram.js";

let test: TestApp | undefined;
let nerdgramServer: Server | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
  await new Promise((resolve) => (nerdgramServer ? nerdgramServer.close(resolve) : resolve(undefined)));
  nerdgramServer = undefined;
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
    polled_node: "",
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
    gnmi_credential_id: null,
    snmp_version: "",
    ssh_host_key: "", host_key_changed_at: "",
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
    controller_id: "",
    controller_scope: "",
    controller_site: "",
    base_mac: "",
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
    source: owner.polled_via as RoutingPeerRow["source"],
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

// --- combined diagrams (#54): several networks as one NerdGram diagram ---

const NERDGRAM_TOKEN = "placeholder-nerdgram-token";
type Diagram = { path: string; view: string; doc: { devices: { name: string; platform?: string }[]; interfaces: { device: string; name: string }[]; links: { a: { device: string; interface: string }; b: { device: string; interface: string }; label?: string }[] } };

/** A NerdGram that takes every diagram and keeps what it got. */
async function recordingNerdGram(): Promise<{ url: string; diagrams: Diagram[] }> {
  const diagrams: Diagram[] = [];
  nerdgramServer = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      res.setHeader("Content-Type", "application/json");
      if (req.headers.authorization !== `Bearer ${NERDGRAM_TOKEN}`) {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: "Invalid token" }));
        return;
      }
      // NerdGram's checks after each sync (#128): every diagram here is clean.
      if (req.method === "GET" && (req.url ?? "").startsWith("/api/v1/lint?")) {
        res.end(JSON.stringify({ path: new URL(req.url!, "http://nerdgram.invalid").searchParams.get("path"), diagnostics: [] }));
        return;
      }
      const body = JSON.parse(raw) as { path: string; view: string; text: string };
      diagrams.push({ path: body.path, view: body.view, doc: JSON.parse(body.text) as Diagram["doc"] });
      res.end(JSON.stringify({ path: body.path, created: true }));
    });
  });
  await new Promise<void>((resolve) => nerdgramServer!.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(nerdgramServer!.address() as AddressInfo).port}`, diagrams };
}

const between = (doc: Diagram["doc"], one: string, other: string) =>
  doc.links.filter((link) => (link.a.device === one && link.b.device === other) || (link.a.device === other && link.b.device === one));

describe("topology export (#72)", () => {
  type TopoLink = { kind: string; inferred: boolean; label: string; a: { deviceId: number; interface: string }; b: { deviceId: number | null; interface: string; external: { name: string; deviceId: number | null } | null } };
  type Topo = { devices: { id: number; name: string }[]; links: TopoLink[]; routingPeers: { deviceId: number; remoteAddress: string; knownDeviceId: number | null }[] };
  /** A device's links as its page lists them, read from a topology document. */
  const seenFrom = (topo: Topo, id: number) => {
    const names = new Map(topo.devices.map((device) => [device.id, device.name]));
    return topo.links
      .filter((link) => link.a.deviceId === id || link.b.deviceId === id)
      .map((link) => {
        const local = link.a.deviceId === id;
        const remoteId = local ? (link.b.deviceId ?? link.b.external?.deviceId ?? null) : link.a.deviceId;
        const remoteName = local ? (link.b.deviceId !== null ? names.get(link.b.deviceId) : link.b.external?.name) : names.get(link.a.deviceId);
        return `${link.kind} ${local ? link.a.interface : link.b.interface} -> ${remoteName} ${local ? link.b.interface : link.a.interface} [${remoteId}] ${link.label}${link.inferred ? " inferred" : ""}`;
      })
      .sort();
  };
  const fromPage = (links: LinkEntry[]) =>
    links.map((entry) => `${entry.kind} ${entry.localInterface} -> ${entry.remoteName} ${entry.remoteInterface} [${entry.remoteDeviceId}] ${entry.label}${entry.inferred ? " inferred" : ""}`).sort();

  it("has every device page's links, hybrid ones included, and joins two networks' devices in one document", async () => {
    const { admin, networks, scan, deviceByName } = await setup();
    await scan(networks.wan);
    await scan(networks.aws);
    await scan(networks.gcp);

    // Each network's own document has exactly the links each of its devices' pages lists.
    for (const networkId of [networks.wan, networks.aws, networks.gcp]) {
      const res = await admin.get(`/api/networks/${networkId}/topology`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const topo = res.body as Topo;
      expect(topo.devices.length).toBeGreaterThan(0);
      for (const device of topo.devices) {
        const page = (await admin.get(`/api/devices/${device.id}`)).body;
        expect(seenFrom(topo, device.id), device.name).toEqual(fromPage(page.links));
      }
    }

    // WAN alone: core-tgw is at the edge, named by its device id.
    const tgw = (await deviceByName("core-tgw")).device.id as number;
    const wanRtr = (await deviceByName("wan-rtr1.example.com")).device.id as number;
    const wanOnly = (await admin.get(`/api/networks/${networks.wan}/topology`)).body as Topo;
    const edge = wanOnly.links.filter((link) => link.b.external?.deviceId === tgw);
    expect(edge.length).toBeGreaterThan(0);
    expect(edge.every((link) => link.b.deviceId === null && link.a.deviceId === wanRtr)).toBe(true);
    // The routing peer in the settled tunnel names core-tgw, as on the device page.
    expect(wanOnly.routingPeers.find((peer) => peer.deviceId === wanRtr && peer.remoteAddress === "169.254.11.1")!.knownDeviceId).toBe(tgw);

    // WAN and AWS together: the same tunnels end on core-tgw itself; GCP's gateway stays at the edge.
    const both = (await admin.get(`/api/topology?networkIds=${networks.wan},${networks.aws}`)).body as Topo;
    const between = both.links.filter((link) => (link.a.deviceId === wanRtr && link.b.deviceId === tgw) || (link.a.deviceId === tgw && link.b.deviceId === wanRtr));
    expect(between.map((link) => link.label).sort()).toEqual(["BGP AS 64512", "IPsec tunnel", "IPsec tunnel"]);
    expect(both.links.some((link) => link.b.external?.deviceId === tgw)).toBe(false);
    expect(both.links.some((link) => link.b.external?.name === "ha-vpn-central")).toBe(true);
    expect(new Set(both.devices.map((device) => device.id)).size).toBe(both.devices.length);
  });
});

describe("links from one diagram to another (#118, #212)", () => {
  it("lead only to diagrams there are, and are checked once every diagram is sent", async () => {
    const { admin, networks, scan } = await setup();
    await scan(networks.wan);
    await scan(networks.aws);
    const nerdgram = await listenFakeNerdgram({ [NERDGRAM_TOKEN]: "read-write" });
    try {
      const make = async (name: string, folder: string) => {
        const body = { name, baseUrl: nerdgram.url, allowHttp: true, token: NERDGRAM_TOKEN, folder, autoSync: false, baselineKeep: 0, tagFacts: [], cableCheck: false, planCheck: false };
        const id = (await admin.post("/api/nerdgram").send(body)).body.consumer.id as number;
        return async (networkId?: number) =>
          (await admin.post(`/api/nerdgram/${id}/sync`).send(networkId ? { networkId } : {})).body.results as { networkName: string; message: string; lint?: { warnings: number } }[];
      };
      const text = (path: string) => nerdgram.state.files.get(path)!.text;

      // The first sync of all: AWS goes before WAN, which it links. NerdGram's checks find both.
      const all = await make("All", "All");
      const results = await all();
      expect(text("All/AWS.mmd")).toContain('click wan-rtr1 "nerdgram:All/WAN.mmd"');
      expect(text("All/WAN.mmd")).toContain('click core-tgw "nerdgram:All/AWS.mmd"');
      for (const result of results.filter((item) => item.networkName === "AWS" || item.networkName === "WAN")) {
        expect(result.message).toMatch(/^Sent \d+ devices\.$/);
        expect(result.lint).toMatchObject({ warnings: 0 });
      }

      // One at a time: a diagram NerdGram does not hold is not linked until it is sent.
      const one = await make("One", "One");
      expect((await one(networks.aws))[0]!.lint).toMatchObject({ warnings: 0 });
      expect(text("One/AWS.mmd")).not.toContain("click ");
      await one(networks.wan);
      expect(text("One/WAN.mmd")).toContain('click core-tgw "nerdgram:One/AWS.mmd"');
      await one(networks.aws);
      expect(text("One/AWS.mmd")).toContain('click wan-rtr1 "nerdgram:One/WAN.mmd"');

      // A renamed network is linked where NerdGram holds its diagram, and at the new path once it moves.
      test!.ctx.db.run("UPDATE networks SET name = 'WAN edge' WHERE id = ?", [networks.wan]);
      expect((await one(networks.aws))[0]!.lint).toMatchObject({ warnings: 0 });
      expect(text("One/AWS.mmd")).toContain('click wan-rtr1 "nerdgram:One/WAN.mmd"');
      await one();
      expect(text("One/AWS.mmd")).toContain('click wan-rtr1 "nerdgram:One/WAN edge.mmd"');
    } finally {
      await nerdgram.close();
    }
  });
});

describe("combined diagrams", () => {
  it("draw each device of several networks once, with hybrid links between real devices, sent on sync and after a scan", async () => {
    const { admin, networks, scan } = await setup();
    await scan(networks.wan);
    await scan(networks.aws);
    await scan(networks.gcp);
    const nerdgram = await recordingNerdGram();
    const body = { name: "Main", baseUrl: nerdgram.url, allowHttp: true, token: NERDGRAM_TOKEN, folder: "NerdPoll", view: "layered", autoSync: false, baselineKeep: 0, tagFacts: [], cableCheck: false, planCheck: false, combined: { name: "WAN and AWS", networkIds: [networks.wan, networks.aws] } };
    const created = await admin.post("/api/nerdgram").send(body);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.consumer.combined).toEqual({ name: "WAN and AWS", networkIds: [networks.wan, networks.aws] });
    const id = created.body.consumer.id as number;

    // Sync now: each network's own diagram, then the combined one.
    const sync = await admin.post(`/api/nerdgram/${id}/sync`).send({});
    expect(sync.status, JSON.stringify(sync.body)).toBe(200);
    const results = sync.body.results as { networkId: number | null; networkName: string; path: string; ok: boolean; message: string; combined?: boolean }[];
    expect(results.map((result) => result.networkName)).toEqual(["AWS", "Azure", "GCP", "WAN", "WAN and AWS"]);
    const wanDevices = (await admin.get(`/api/devices?networkId=${networks.wan}&pageSize=200`)).body.items as { name: string }[];
    const awsDevices = (await admin.get(`/api/devices?networkId=${networks.aws}&pageSize=200`)).body.items as { name: string }[];
    expect(results.at(-1)).toEqual({
      networkId: null,
      networkName: "WAN and AWS",
      path: "NerdPoll/WAN and AWS.mmd",
      ok: true,
      message: `Sent ${wanDevices.length + awsDevices.length} devices from 2 networks.`,
      combined: true,
      url: `${nerdgram.url}/edit/NerdPoll/WAN%20and%20AWS.mmd`,
      lint: { errors: 0, warnings: 0, messages: [] },
    });
    expect(sync.body.consumer).toMatchObject({ lastSyncStatus: "ok", lastSyncMessage: "Sent 3 networks and the combined diagram WAN and AWS. Skipped 1 network with nothing to draw." });

    const combined = nerdgram.diagrams.find((diagram) => diagram.path === "NerdPoll/WAN and AWS.mmd")!;
    const own = nerdgram.diagrams.find((diagram) => diagram.path === "NerdPoll/WAN.mmd")!;
    expect(combined.view).toBe("layered");
    // Each device once: every device of both networks, no name drawn twice.
    const names = combined.doc.devices.map((device) => device.name);
    expect(new Set(names.map((name) => name.toLowerCase())).size).toBe(names.length);
    expect(names).toEqual(expect.arrayContaining(["wan-rtr1", "br-rtr1", "core-tgw"]));
    expect(names.filter((name) => /^(wan-rtr1|core-tgw)-\d+$/.test(name))).toEqual([]);
    // The devices of the two networks' own diagrams together, edge devices included, each once; less one:
    // wan-rtr1's BGP peer in tunnel 2, an address at the edge of WAN's own diagram, is core-tgw's here.
    const ownAws = nerdgram.diagrams.find((diagram) => diagram.path === "NerdPoll/AWS.mmd")!;
    const union = new Set([...own.doc.devices, ...ownAws.doc.devices].map((device) => device.name.toLowerCase()));
    expect([...union].filter((name) => !names.map((one) => one.toLowerCase()).includes(name))).toEqual(["169.254.10.1"]);
    expect(names.filter((name) => !union.has(name.toLowerCase()))).toEqual([]);
    // wan-rtr1's IPsec tunnels and BGP session to core-tgw are links between the two real devices,
    // core-tgw with its own interfaces, each link once.
    const tunnels = between(combined.doc, "wan-rtr1", "core-tgw");
    expect(tunnels.map((link) => link.label).sort()).toEqual(["BGP AS 64512", "IPsec tunnel", "IPsec tunnel"]);
    expect(combined.doc.interfaces.filter((item) => item.device === "core-tgw").map((item) => item.name)).toEqual(expect.arrayContaining([`${ID.vpn} tunnel 1`, `${ID.vpn} tunnel 2`]));
    // In WAN's own diagram, core-tgw is only an edge device with no interfaces of its own.
    expect(own.doc.devices.map((device) => device.name)).toContain("core-tgw");
    expect(own.doc.interfaces.filter((item) => item.device === "core-tgw")).toEqual([]);
    // GCP is not in the combined diagram: its gateway stays at the edge, as in WAN's own.
    expect(between(combined.doc, "wan-rtr1", "ha-vpn-central")).toHaveLength(1);
    expect(combined.doc.interfaces.filter((item) => item.device === "ha-vpn-central")).toEqual([]);
    expect(names).not.toContain("cr-central");

    // One network: the combined diagram goes too when the network is in it, and not otherwise.
    const onlyGcp = await admin.post(`/api/nerdgram/${id}/sync`).send({ networkId: networks.gcp });
    expect(onlyGcp.body.results.map((result: { networkName: string }) => result.networkName)).toEqual(["GCP"]);
    const onlyWan = await admin.post(`/api/nerdgram/${id}/sync`).send({ networkId: networks.wan });
    expect(onlyWan.body.results.map((result: { networkName: string }) => result.networkName)).toEqual(["WAN", "WAN and AWS"]);

    // Auto sync: a scan of AWS sends AWS and the combined diagram.
    expect((await admin.put(`/api/nerdgram/${id}`).send({ ...body, token: undefined, autoSync: true })).status).toBe(200);
    nerdgram.diagrams.length = 0;
    await scan(networks.aws);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(nerdgram.diagrams.map((diagram) => diagram.path)).toEqual(["NerdPoll/AWS.mmd", "NerdPoll/WAN and AWS.mmd"]);

    // A stale device is left out only when its own network leaves stale devices out.
    const wanRtr = test!.ctx.db.get<{ id: number }>("SELECT id FROM devices WHERE sys_name = 'wan-rtr1.example.com'")!.id;
    test!.ctx.db.run("UPDATE devices SET stale_since = ? WHERE id = ?", [new Date().toISOString(), wanRtr]);
    const keptStale = (await admin.post(`/api/nerdgram/${id}/sync`).send({ networkId: networks.wan })).body.results.at(-1);
    expect(keptStale.message).toBe(`Sent ${wanDevices.length + awsDevices.length} devices from 2 networks.`);
    test!.ctx.db.run("UPDATE networks SET omit_stale = 1 WHERE id = ?", [networks.wan]);
    nerdgram.diagrams.length = 0;
    const leftStale = (await admin.post(`/api/nerdgram/${id}/sync`).send({ networkId: networks.wan })).body.results.at(-1);
    expect(leftStale.message).toBe(`Sent ${wanDevices.length + awsDevices.length - 1} devices from 2 networks. Left out 1 stale.`);
    const withoutRtr = nerdgram.diagrams.find((diagram) => diagram.path === "NerdPoll/WAN and AWS.mmd")!;
    expect(withoutRtr.doc.devices.map((device) => device.name)).not.toContain("wan-rtr1");
    expect(between(withoutRtr.doc, "wan-rtr1", "core-tgw")).toEqual([]);
  });

  it("needs two networks that exist and a name no network's diagram has, drops deleted networks, and reports a clash found later", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const nerdgram = await recordingNerdGram();
    const snmp = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: "placeholder-community" } });
    const network = async (name: string) =>
      (await admin.post("/api/networks").send({ name, targets: "192.0.2.1", snmpCredentialIds: [snmp.body.credential.id] })).body.network.id as number;
    const hq = await network("HQ");
    const branch = await network("Branch");
    const base = { name: "Main", baseUrl: nerdgram.url, allowHttp: true, token: NERDGRAM_TOKEN, folder: "Sites", baselineKeep: 0, tagFacts: [], cableCheck: false, planCheck: false };
    const save = (combined: unknown) => admin.post("/api/nerdgram").send({ ...base, combined });

    expect((await save({ name: "Both", networkIds: [hq] })).status).toBe(400);
    const twice = await save({ name: "Both", networkIds: [hq, hq] });
    expect(twice.status).toBe(400);
    expect(twice.body.error).toBe("combined: Choose at least two networks for a combined diagram.");
    const missing = await save({ name: "Both", networkIds: [hq, 999] });
    expect(missing.status).toBe(400);
    expect(missing.body.error).toBe("combined: Network 999 does not exist.");
    const clash = await save({ name: "hq", networkIds: [hq, branch] });
    expect(clash.status).toBe(409);
    expect(clash.body.error).toBe("combined: The network HQ has the same diagram, Sites/hq.mmd. Give the combined diagram another name.");
    expect((await save({ name: "Both", networkIds: [hq, branch], extra: true })).status).toBe(400);
    const created = await save({ name: "Both", networkIds: [hq, branch] });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = created.body.consumer.id as number;

    // No devices yet: skipped, like an empty network.
    const empty = await admin.post(`/api/nerdgram/${id}/sync`).send({});
    expect(empty.body.results.at(-1)).toMatchObject({ networkName: "Both", ok: true, message: "Skipped: no devices discovered yet.", combined: true });
    expect(nerdgram.diagrams).toEqual([]);

    // A network named like it, added later: the sync says so and sends nothing over it.
    await network("Both");
    const later = await admin.post(`/api/nerdgram/${id}/sync`).send({});
    expect(later.body.results.at(-1)).toMatchObject({
      networkId: null,
      networkName: "Both",
      ok: false,
      message: "The network Both has the same diagram, so the combined diagram was not sent. Give it another name.",
    });
    expect(later.body.consumer).toMatchObject({ lastSyncStatus: "partial", lastSyncMessage: "Both: The network Both has the same diagram, so the combined diagram was not sent. Give it another name." });

    // A deleted network drops out; none left: skipped.
    expect((await admin.delete(`/api/networks/${branch}`)).status).toBe(200);
    expect((await admin.get("/api/nerdgram")).body.items[0].combined).toEqual({ name: "Both", networkIds: [hq] });
    expect((await admin.delete(`/api/networks/${hq}`)).status).toBe(200);
    expect((await admin.get("/api/nerdgram")).body.items[0].combined).toEqual({ name: "Both", networkIds: [] });

    // Saving without it removes it.
    const cleared = await admin.put(`/api/nerdgram/${id}`).send({ name: "Main", baseUrl: nerdgram.url, allowHttp: true, folder: "Sites", combined: null, baselineKeep: 0, tagFacts: [], cableCheck: false, planCheck: false });
    expect(cleared.status).toBe(200);
    expect(cleared.body.consumer.combined).toBeNull();
    expect(test.ctx.db.get("SELECT combined_name, combined_network_ids FROM consumers WHERE id = ?", [id])).toEqual({ combined_name: "", combined_network_ids: "[]" });
  });
});

describe("click-through between diagrams (#118)", () => {
  it("links a device at a diagram's edge, and each device of a combined diagram, to its own network's diagram when the connection sends it", async () => {
    const { admin, networks, scan } = await setup();
    await scan(networks.wan);
    await scan(networks.aws);
    await scan(networks.gcp);
    const nerdgram = await recordingNerdGram();
    const created = await admin.post("/api/nerdgram").send({
      name: "Main",
      baseUrl: nerdgram.url,
      allowHttp: true,
      token: NERDGRAM_TOKEN,
      // NerdGram baselines (#126) are tested in nerdgramBaselines.test.ts.
      baselineKeep: 0, tagFacts: [], cableCheck: false, planCheck: false,
      folder: "NerdPoll",
      view: "layered",
      allNetworks: false,
      networkIds: [networks.wan, networks.aws],
      combined: { name: "WAN and AWS", networkIds: [networks.wan, networks.aws] },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = created.body.consumer.id as number;
    const sync = await admin.post(`/api/nerdgram/${id}/sync`).send({});
    expect(sync.body.results.map((result: { networkName: string; ok: boolean }) => `${result.networkName} ${result.ok}`)).toEqual(["AWS true", "WAN true", "WAN and AWS true"]);
    type Linked = { name: string; diagram?: string };
    const doc = (path: string) => nerdgram.diagrams.find((diagram) => diagram.path === path)!.doc as unknown as { devices: Linked[] };
    const linkOf = (path: string, name: string) => doc(path).devices.find((device) => device.name === name)?.diagram;

    // WAN's own diagram: core-tgw at its edge opens AWS's diagram. GCP's gateway does not: this connection does not send GCP.
    expect(linkOf("NerdPoll/WAN.mmd", "core-tgw")).toBe("NerdPoll/AWS.mmd");
    expect(doc("NerdPoll/WAN.mmd").devices.map((device) => device.name)).toContain("ha-vpn-central");
    expect(linkOf("NerdPoll/WAN.mmd", "ha-vpn-central")).toBeUndefined();
    // WAN's own devices link nowhere in their own diagram.
    expect(linkOf("NerdPoll/WAN.mmd", "wan-rtr1")).toBeUndefined();
    // AWS's diagram: wan-rtr1 at its edge opens WAN's.
    expect(linkOf("NerdPoll/AWS.mmd", "wan-rtr1")).toBe("NerdPoll/WAN.mmd");
    expect(linkOf("NerdPoll/AWS.mmd", "core-tgw")).toBeUndefined();
    // The combined diagram: each device opens its own network's diagram.
    expect(linkOf("NerdPoll/WAN and AWS.mmd", "wan-rtr1")).toBe("NerdPoll/WAN.mmd");
    expect(linkOf("NerdPoll/WAN and AWS.mmd", "br-rtr1")).toBe("NerdPoll/WAN.mmd");
    expect(linkOf("NerdPoll/WAN and AWS.mmd", "core-tgw")).toBe("NerdPoll/AWS.mmd");
    expect(linkOf("NerdPoll/WAN and AWS.mmd", "ha-vpn-central")).toBeUndefined();

    // The preview is exactly what the sync sent, as a file; nothing is sent.
    const sent = nerdgram.diagrams.length;
    const preview = await admin.get(`/api/nerdgram/${id}/preview?networkId=${networks.wan}`);
    expect(preview.status).toBe(200);
    expect(preview.headers["content-disposition"]).toBe('attachment; filename="WAN.network.json"');
    expect(preview.body).toEqual(doc("NerdPoll/WAN.mmd"));
    const combinedPreview = await admin.get(`/api/nerdgram/${id}/preview?combined=true`);
    expect(combinedPreview.headers["content-disposition"]).toBe('attachment; filename="WAN-and-AWS.network.json"');
    expect(combinedPreview.body).toEqual(doc("NerdPoll/WAN and AWS.mmd"));
    expect(nerdgram.diagrams.length).toBe(sent);
    // A network the connection does not send, and a query that names neither or both, are refused.
    const notSent = await admin.get(`/api/nerdgram/${id}/preview?networkId=${networks.gcp}`);
    expect(notSent.status).toBe(400);
    expect(notSent.body.error).toBe("networkId: This connection does not send GCP. Edit it to add the network.");
    expect((await admin.get(`/api/nerdgram/${id}/preview`)).status).toBe(400);
    expect((await admin.get(`/api/nerdgram/${id}/preview?networkId=${networks.wan}&combined=true`)).status).toBe(400);
    expect((await admin.get(`/api/nerdgram/${id}/preview?networkId=${networks.wan}&extra=1`)).status).toBe(400);
  });
});
