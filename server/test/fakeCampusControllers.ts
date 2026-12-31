// Juniper Mist, Aruba Central, and Catalyst Center behind the controller seams (#307), answered from memory. Mist takes a
// token; the other two give one for a sign-in, which runs out when a test says so. Field names follow Juniper's published
// API description, HPE's and Cisco's own client libraries, and Cisco's API description. Anything NerdPoll must not keep is in
// the answers, so a test can look for it.
import type { ControllerRequest, ControllerResponse } from "../src/controllers/http.js";

type Json = Record<string, unknown>;

export const LAB_MIST_URL = "https://api.mist.com";
export const LAB_MIST_TOKEN = "placeholder-mist-api-token-0001";
export const LAB_ARUBA_URL = "https://us5.api.central.arubanetworks.com";
export const LAB_ARUBA_CLIENT = "00000000-0000-4000-8000-0000000000a1";
export const LAB_ARUBA_SECRET = "placeholder-aruba-client-secret-0001";
export const LAB_CATALYST_URL = "https://catalyst.example.com";
export const LAB_CATALYST_USER = "nerdpoll-observer";
export const LAB_CATALYST_PASSWORD = "placeholder-catalyst-password-0001";
/** Something each product says that NerdPoll has no use for and must not store. */
export const LAB_CAMPUS_SECRET = "placeholder-not-for-nerdpoll-0001";

export const mistMac = (n: number) => `02:00:5e:00:94:${n.toString(16).padStart(2, "0")}`;
export const arubaMac = (n: number) => `02:00:5e:00:95:${n.toString(16).padStart(2, "0")}`;
export const catalystMac = (n: number) => `02:00:5e:00:96:${n.toString(16).padStart(2, "0")}`;
/** Mist writes a MAC address without separators. */
const bare = (mac: string) => mac.replaceAll(":", "");

// --- Mist ----------------------------------------------------------------------------

export type MistOrg = { id: string; name: string; locked?: boolean; sites: Json[]; devices: Json[]; ports: Json[]; clients: Json[]; refusePorts?: boolean };
const HQ = "00000000-0000-4000-8000-00000000c001";
const DEPOT = "00000000-0000-4000-8000-00000000c002";

export function labMistOrgs(): MistOrg[] {
  const mistPort = (device: number, id: string, fields: Json = {}): Json => ({ mac: bare(mistMac(device)), port_id: id, port_mac: bare(mistMac(device + 64)), site_id: HQ, type: "switch", up: true, disabled: false, speed: 1000, full_duplex: true, ...fields });
  return [
    {
      id: "00000000-0000-4000-8000-00000000b001",
      name: "Example Campus",
      sites: [{ id: HQ, name: "Headquarters" }, { id: DEPOT, name: "Depot" }, { id: "00000000-0000-4000-8000-00000000c003", name: "Empty lot" }],
      devices: [
        { type: "gateway", mac: bare(mistMac(1)), name: "mi-gw1", hostname: "mi-gw1", model: "SRX320", serial: "LABMIST0001", version: "23.4R2.13", status: "connected", uptime: 86400.5, ip: "198.51.100.193", ext_ip: "203.0.113.233", site_id: HQ, cert_expiry: 1, if_stat: { "ge-0/0/0.0": { port_id: "ge-0/0/0", ips: ["203.0.113.233/29"], network_name: "WAN", up: true }, "irb.0": { port_id: "irb", ips: ["198.51.100.193/27", "2001:db8:94::1/64"], up: true }, "ge-0/0/3.0": { port_id: "ge-0/0/3", up: true } } },
        { type: "switch", mac: bare(mistMac(2)), name: "mi-sw1", model: "EX4100-48P", serial: "LABMIST0002", version: "23.4R2.13", status: "connected", uptime: 3600, ip: "198.51.100.194", site_id: HQ, if_stat: { "irb.30": { port_id: "irb", ips: ["198.51.100.194/27"], vlan: 30, up: true }, "vme.0": { port_id: "vme", up: true } }, x_root_password: LAB_CAMPUS_SECRET },
        {
          type: "ap",
          mac: bare(mistMac(3)),
          name: "Lobby 2.5G AP",
          model: "AP45",
          serial: "LABMIST0003",
          version: "0.14.29313",
          status: "connected",
          uptime: 120,
          ip: "198.51.100.195",
          ip_stat: { ip: "198.51.100.195" },
          site_id: HQ,
          port_stat: { eth0: { up: true, speed: 2500, full_duplex: true }, eth1: { up: false, speed: 0 } },
          lldp_stat: { chassis_id: mistMac(2), system_name: "mi-sw1", port_id: "ge-0/0/1", port_desc: "ge-0/0/1", mgmt_addr: "198.51.100.194", system_desc: "Juniper Networks, Inc. ex4100-48p" },
        },
        { type: "switch", mac: bare(mistMac(4)), name: "mi-sw2", model: "EX2300-C-12P", serial: "LABMIST0004", version: "22.4R3.25", status: "disconnected", ip: "198.51.100.194", site_id: DEPOT },
        { type: "mxedge", mac: bare(mistMac(5)), name: "mi-edge1", model: "ME-X1", status: "connected" },
      ],
      ports: [
        mistPort(1, "ge-0/0/3", { type: "gateway", neighbor_mac: bare(mistMac(2)), neighbor_system_name: "mi-sw1", neighbor_port_desc: "ge-0/0/47" }),
        mistPort(1, "ge-0/0/0", { type: "gateway" }),
        mistPort(2, "ge-0/0/1", { speed: 2500, neighbor_mac: bare(mistMac(3)), neighbor_system_name: "Lobby 2.5G AP", neighbor_port_desc: "eth0" }),
        mistPort(2, "ge-0/0/2", { neighbor_mac: "02005e009909", neighbor_system_name: "printer-1", neighbor_port_desc: "nic1" }),
        mistPort(2, "ge-0/0/3", { up: false, disabled: true, speed: 0 }),
        mistPort(2, "ge-0/0/47", { neighbor_mac: bare(mistMac(1)), neighbor_system_name: "mi-gw1", neighbor_port_desc: "ge-0/0/3" }),
      ],
      clients: [
        { mac: "02005e009701", ip: ["198.51.100.200"], vlan: [30], port_id: ["ge-0/0/2.0"], device_mac: [bare(mistMac(2))], site_id: HQ, dhcp_hostname: "desk-1" },
        // Moved in the day: the last port counts.
        { mac: "02005e009702", ip: ["198.51.100.201"], port_id: ["ge-0/0/1", "ge-0/0/2"], device_mac: [bare(mistMac(2))], device_mac_port: [{ device_mac: bare(mistMac(2)), port_id: "ge-0/0/2", vlan: 30, ip: "198.51.100.201", when: "2026-12-31T08:00:00Z" }, { device_mac: bare(mistMac(2)), port_id: "ge-0/0/1", vlan: 1, when: "2026-12-30T08:00:00Z" }] },
        { mac: bare(mistMac(3)), port_id: ["ge-0/0/1"], device_mac: [bare(mistMac(2))] },
      ],
    },
    { id: "00000000-0000-4000-8000-00000000b002", name: "Example Partner", locked: true, sites: [], devices: [], ports: [], clients: [] },
  ];
}

export type FakeCampus = {
  mist: MistOrg[];
  aruba: ArubaAccount;
  catalyst: CatalystCenter;
  /** How many items a page holds, whatever was asked for. */
  pageSize: number;
  /** Every sign-in, as the address it went to. */
  signIns: string[];
  /** The next request with a token is told that the token has run out. */
  tokensExpire: number;
  /** The token given last. An older one is refused. */
  token: string;
};
export const fakeCampus = (): FakeCampus => ({ mist: labMistOrgs(), aruba: labArubaAccount(), catalyst: labCatalystCenter(), pageSize: 2, signIns: [], tokensExpire: 0, token: "" });

const json = (body: unknown, status = 200, headers: Record<string, string> = {}): ControllerResponse => ({ status, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

function mist(fake: FakeCampus, { url, headers }: ControllerRequest): ControllerResponse {
  if (headers.authorization !== `Token ${LAB_MIST_TOKEN}`) return json({ detail: "Authentication credentials were not provided." }, 401);
  if (url.pathname === "/api/v1/self") return json({ name: "nerdpoll", privileges: fake.mist.map((org) => ({ scope: "org", role: "read", org_id: org.id, name: org.name })) });
  const [, id, call] = /^\/api\/v1\/orgs\/([^/]+)\/(.+)$/.exec(url.pathname) ?? [];
  const org = fake.mist.find((item) => item.id === id);
  if (!org) return json({ detail: "Not found" }, 404);
  if (org.locked) return json({ detail: "You do not have permission to perform this action." }, 403);
  const page = Number(url.searchParams.get("page") ?? 1);
  const from = (page - 1) * fake.pageSize;
  const paged = (items: Json[]) => json(items.slice(from, from + fake.pageSize), 200, { "x-page-limit": String(fake.pageSize), "x-page-page": String(page), "x-page-total": String(items.length) });
  const searched = (items: Json[]) => {
    const after = Number(url.searchParams.get("search_after") ?? 0);
    const next = after + fake.pageSize;
    return json({ results: items.slice(after, next), total: items.length, limit: fake.pageSize, ...(next < items.length ? { next: `/api/v1/orgs/${org.id}/${call}?limit=${fake.pageSize}&search_after=${next}` } : {}) });
  };
  if (call === "sites") return paged(org.sites);
  // Without a type it lists the access points alone.
  if (call === "stats/devices") return paged(org.devices.filter((item) => url.searchParams.get("type") === "all" || item.type === "ap"));
  if (call === "stats/ports/search") return org.refusePorts ? json({ detail: "forbidden" }, 403) : searched(org.ports);
  if (call === "wired_clients/search") return searched(org.clients);
  return json({ detail: "Not found" }, 404);
}

// --- Aruba Central -------------------------------------------------------------------

export type ArubaAccount = { switches: Json[]; aps: Json[]; gateways: Json[]; clients: Json[]; interfaces: Record<string, Json[]>; vlans: Record<string, Json[]>; ports: Record<string, Json[]>; gatewayVlans: Record<string, Json[]>; neighbors: Record<string, Json[] | Record<string, Json>> };

export function labArubaAccount(): ArubaAccount {
  const site = (n: number) => ({ siteId: String(5000 + n), siteName: ["", "Plant 1", "Plant 2"][n]! });
  const own = (n: number, name: string, model: string, version: string): Json => ({ serialNumber: `LABARUBA${String(n).padStart(4, "0")}`, deviceName: name, macAddress: arubaMac(n), model, firmwareVersion: version, status: "Up", uptimeInMillis: 7_200_999, preSharedKey: LAB_CAMPUS_SECRET });
  return {
    switches: [
      { ...own(1, "ar-sw1", "6300M 48G", "FL.10.13.1000"), ...site(1), ipv4: "198.51.100.210", deployment: "Stack", stackId: "stack-1", switchRole: "Conductor", stackMemberId: 1 },
      { ...own(2, "ar-sw1-member", "6300M 48G", "FL.10.13.1000"), ...site(1), deployment: "Stack", stackId: "stack-1", switchRole: "Member", stackMemberId: 2 },
      { ...own(3, "ar-sw2", "2930F-8G", "WC.16.11.0012"), ...site(2), ipv4: "198.51.100.210", status: "Down" },
    ],
    aps: [{ ...own(4, "ar-ap1", "AP-635", "10.6.0.2"), ...site(1), ipv4: "198.51.100.211", clientCount: 3 }, { ...own(7, "ar-ap2", "AP-505", "10.6.0.2"), ipv4: "198.51.100.212" }],
    gateways: [
      { ...own(5, "ar-gw1", "A9004", "10.6.0.2"), ...site(1), ipAddress: "198.51.100.209", deviceFunction: "Branch Gateway" },
      { ...own(6, "ar-mc1", "A9240", "10.6.0.2"), ...site(1), ipAddress: "203.0.113.241", deviceFunction: "Mobility Gateway" },
    ],
    interfaces: {
      LABARUBA0001: [
        { name: "1/1/1", serialNumber: "LABARUBA0001", alias: "AP", adminStatus: "Up", operStatus: "Up", speed: 2_500_000_000, mtu: 1500, neighbour: "ar-ap1", neighbourSerial: "LABARUBA0004", neighbourPort: "eth0" },
        { name: "1/1/2", adminStatus: "Up", operStatus: "Up", speed: 1000, neighbour: "lobby-tv", neighbourSerial: "tpd_02005e009908", neighbourPort: "port-1" },
        { name: "2/1/1", serialNumber: "LABARUBA0002", adminStatus: "Down", operStatus: "Down", speed: 0 },
        { name: "2/1/48", serialNumber: "LABARUBA0002", adminStatus: "Up", operStatus: "Up", speed: 10_000_000_000, lag: "lag1", neighbour: "ar-gw1", neighbourSerial: "LABARUBA0005", neighbourPort: "GE0/0/1" },
      ],
    },
    vlans: {
      LABARUBA0001: [
        { id: "10", name: "Users", status: "Up", ipv4: "198.51.100.210/28", untaggedPorts: ["1/1/2"], taggedPorts: ["1/1/1"] },
        { id: "20", name: "Management", status: "Up", untaggedPorts: ["1/1/1"], taggedPorts: [] },
      ],
    },
    ports: { LABARUBA0005: [{ name: "GE0/0/1", portNumber: "1", adminState: "Up", operState: "Up", speed: "1000", macAddress: arubaMac(69) }], LABARUBA0006: [{ portNumber: "0/0/1", adminState: "Up", operState: "Down", speed: "Auto" }] },
    gatewayVlans: { LABARUBA0005: [{ vlanId: 10, name: "Users", ipv4: "198.51.100.209", ipv4MaskAddr: "255.255.255.240", status: "Up", adminStatus: "Up" }], LABARUBA0006: [] },
    neighbors: {
      LABARUBA0004: [{ type: "Switch", _serial: "LABARUBA0004", serial: "LABARUBA0002", localPort: "eth0", toPort: "1/1/1", name: "ar-sw1" }, { type: "Client", _serial: "LABARUBA0004", serial: "02:00:5e:00:97:11", localPort: "radio0", name: "phone-1" }],
      // An object with one entry for each, as some answers are.
      LABARUBA0005: { LABARUBA0001: { type: "Switch", serial: "LABARUBA0001", localPort: "GE0/0/1", toPort: "2/1/48", name: "ar-sw1" } },
    },
    clients: [
      { macAddress: "02:00:5e:00:97:12", clientConnectionType: "Wired", connectedDeviceSerial: "LABARUBA0002", port: "1/1/2", vlanId: "10", ipv4: "198.51.100.220", hostName: "press-1", status: "Connected" },
      { macAddress: "02:00:5e:00:97:13", clientConnectionType: "Wireless", connectedDeviceSerial: "LABARUBA0004", ipv4: "198.51.100.221" },
      { macAddress: arubaMac(4), clientConnectionType: "Wired", connectedDeviceSerial: "LABARUBA0001", port: "1/1/1" },
    ],
  };
}

function tokenRefused(fake: FakeCampus, given: string | undefined, expected: string): boolean {
  if (fake.tokensExpire > 0) {
    fake.tokensExpire -= 1;
    fake.token = "";
  }
  return fake.token === "" || given !== expected;
}

function aruba(fake: FakeCampus, { url, headers }: ControllerRequest): ControllerResponse {
  if (tokenRefused(fake, headers.authorization, `Bearer ${fake.token}`)) return json({ message: "Unauthorized" }, 401);
  const account = fake.aruba;
  const limit = Math.min(Number(url.searchParams.get("limit")), fake.pageSize);
  const cursor = (items: Json[]) => {
    const start = Number(url.searchParams.get("next") ?? 1) - 1;
    const more = start + limit < items.length;
    return json({ items: items.slice(start, start + limit), count: limit, total: items.length, next: more ? String(start + limit + 1) : null });
  };
  const offset = (items: Json[]) => {
    const start = Number(url.searchParams.get("offset") ?? 0);
    return json({ response: { items: items.slice(start, start + limit) }, total: items.length });
  };
  const [, call = "", serial = "", detail = ""] = /^\/network-monitoring\/v1\/([a-z]+)(?:\/([^/]+)(?:\/([a-z]+))?)?$/.exec(url.pathname) ?? [];
  if (!serial) {
    const list = { switches: account.switches, aps: account.aps, gateways: account.gateways, clients: account.clients }[call];
    return list ? cursor(list) : json({ message: "Not found" }, 404);
  }
  if (call === "neighbours") {
    const found = account.neighbors[serial];
    return found ? json(Array.isArray(found) ? { items: found } : found) : json({ message: "Not found" }, 404);
  }
  const details: Record<string, Record<string, Json[]>> = { "switches/interfaces": account.interfaces, "switches/vlans": account.vlans, "gateways/ports": account.ports, "gateways/vlans": account.gatewayVlans };
  const found = details[`${call}/${detail}`]?.[serial];
  if (!found) return json({ message: "Not found" }, 404);
  return call === "switches" ? offset(found) : cursor(found);
}

// --- Catalyst Center -----------------------------------------------------------------

export type CatalystCenter = {
  devices: Json[];
  /** null: a release that does not have the call. */
  sites: Json[] | null;
  /** The site ID each device is assigned to. */
  assigned: Record<string, string>;
  /** Whether asking for an area also gives what is assigned below it. */
  includesBelow: boolean;
  interfaces: Json[];
  links: Json[];
  nodes: Json[];
  clients: Json[] | null;
};
const catalystId = (n: number) => `00000000-0000-4000-8000-0000000096${n.toString(16).padStart(2, "0")}`;

export function labCatalystCenter(): CatalystCenter {
  const device = (n: number, hostname: string, family: string, platformId: string, ip: string, fields: Json = {}): Json => ({
    id: catalystId(n),
    instanceUuid: catalystId(n),
    hostname,
    family,
    type: `Cisco ${platformId} ${family}`,
    platformId,
    serialNumber: `LABCATC${String(n).padStart(4, "0")}`,
    macAddress: catalystMac(n),
    managementIpAddress: ip,
    softwareType: "IOS-XE",
    softwareVersion: "17.12.4",
    reachabilityStatus: "Reachable",
    uptimeSeconds: 5000,
    role: "ACCESS",
    description: "Cisco IOS Software [IOSXE], Catalyst",
    ...fields,
  });
  const face = (n: number, name: string, index: number, fields: Json = {}): Json => ({ id: `${catalystId(n)}-${index}`, deviceId: catalystId(n), portName: name, ifIndex: String(index), status: "up", adminStatus: "UP", speed: "1000000", mtu: "1500", macAddress: catalystMac(n + 64), interfaceType: "Physical", portMode: "dynamic_auto", vlanId: "", nativeVlanId: "", ipv4Address: null, ipv4Mask: null, ...fields });
  return {
    devices: [
      device(1, "cc-core1.example.com", "Switches and Hubs", "C9500-24Y4C", "203.0.113.249", { role: "CORE" }),
      device(2, "cc-acc1", "Switches and Hubs", "C9300-48U, C9300-48U", "203.0.113.250", { serialNumber: "LABCATC0002, LABCATC0102" }),
      device(3, "cc-wlc1", "Wireless Controller", "C9800-L-F-K9", "203.0.113.251"),
      device(4, "cc-ap1", "Unified AP", "C9136I-B", "203.0.113.252", { type: "Cisco Catalyst 9136I Unified Access Point", softwareType: null, apEthernetMacAddress: catalystMac(68), associatedWlcIp: "203.0.113.251", role: "ACCESS" }),
      device(5, "cc-rtr1", "Routers", "ISR4331/K9", "203.0.113.253", { reachabilityStatus: "Unreachable" }),
    ],
    sites: [
      { id: "s0", name: "Global", nameHierarchy: "Global", type: "global" },
      { id: "s1", name: "Campus East", nameHierarchy: "Global/Campus East", type: "area" },
      { id: "s2", name: "Building A", nameHierarchy: "Global/Campus East/Building A", type: "building" },
      { id: "s3", name: "Floor 2", nameHierarchy: "Global/Campus East/Building A/Floor 2", type: "floor" },
      { id: "s4", name: "Campus West", nameHierarchy: "Global/Campus West", type: "area" },
    ],
    assigned: { [catalystId(1)]: "s2", [catalystId(2)]: "s2", [catalystId(3)]: "s2", [catalystId(4)]: "s3" },
    includesBelow: true,
    interfaces: [
      face(1, "TwentyFiveGigE1/0/1", 9, { speed: "25000000" }),
      face(1, "Vlan1", 40, { ipv4Address: "203.0.113.249", ipv4Mask: "255.255.255.248", interfaceType: "Virtual", portMode: "routed" }),
      face(2, "GigabitEthernet1/0/1", 9, { description: "cc-ap1", portMode: "access", vlanId: "30" }),
      face(2, "GigabitEthernet1/0/2", 10, { portMode: "access", vlanId: "40" }),
      face(2, "GigabitEthernet1/0/3", 11, { status: "down", adminStatus: "DOWN" }),
      face(2, "TenGigabitEthernet1/1/1", 60, { portMode: "trunk", nativeVlanId: "1", speed: "10000000" }),
      face(5, "GigabitEthernet0/0/0", 1),
    ],
    nodes: [
      ...[1, 2, 3, 4, 5].map((n) => ({ id: catalystId(n), nodeType: "device", label: ["", "cc-core1", "cc-acc1", "cc-wlc1", "cc-ap1", "cc-rtr1"][n] })),
      { id: "node-phone", nodeType: "device", label: "unmanaged-sw", ip: "203.0.113.254" },
      { id: "cloud", nodeType: "cloud node", label: "cloud node" },
    ],
    links: [
      { source: catalystId(2), target: catalystId(1), startPortName: "TenGigabitEthernet1/1/1", endPortName: "TwentyFiveGigE1/0/1", linkStatus: "up" },
      { source: catalystId(4), target: catalystId(2), startPortName: "GigabitEthernet0", endPortName: "GigabitEthernet1/0/1", linkStatus: "up" },
      { source: catalystId(2), target: "node-phone", startPortName: "GigabitEthernet1/0/3", linkStatus: "up" },
      { source: catalystId(1), target: "cloud", startPortName: "TwentyFiveGigE1/0/2", linkStatus: "up" },
      { source: catalystId(3), target: catalystId(4), linkStatus: "up" },
    ],
    clients: [
      { id: "c1", macAddress: "02:00:5E:00:97:21", type: "Wired", connectionStatus: "connected", ipv4Address: "203.0.113.246", ipv6Addresses: ["2001:db8:97::21"], username: LAB_CAMPUS_SECRET, connectedNetworkDevice: { connectedNetworkDeviceId: catalystId(2), interfaceName: "GigabitEthernet1/0/2" }, connection: { vlanId: "40" } },
      { id: "c2", macAddress: "02:00:5E:00:97:22", type: "Wired", connectionStatus: "disconnected", connectedNetworkDevice: { connectedNetworkDeviceId: catalystId(2), interfaceName: "GigabitEthernet1/0/3" } },
    ],
  };
}

function catalyst(fake: FakeCampus, { url, headers }: ControllerRequest): ControllerResponse {
  if (tokenRefused(fake, headers["x-auth-token"], fake.token)) return json({ exp: "token expired" }, 401);
  const center = fake.catalyst;
  const missing = json({ response: { errorCode: "NCND00050", message: "An internal error occurred" } }, 404);
  const paged = (items: Json[]) => {
    const start = Number(url.searchParams.get("offset")) - 1;
    return json({ response: items.slice(start, start + Number(url.searchParams.get("limit"))), version: "1.0" });
  };
  switch (url.pathname) {
    case "/dna/intent/api/v1/network-device":
      return paged(center.devices);
    case "/dna/intent/api/v1/interface":
      return paged(center.interfaces);
    case "/dna/intent/api/v1/topology/physical-topology":
      return json({ response: { nodes: center.nodes, links: center.links }, version: "1.0" });
    case "/dna/data/api/v1/clients":
      return center.clients ? paged(center.clients.filter((item) => item.type === url.searchParams.get("type"))) : missing;
    case "/dna/intent/api/v1/sites":
      return center.sites ? paged(center.sites) : missing;
    case "/dna/intent/api/v1/networkDevices/assignedToSite": {
      const asked = center.sites?.find((item) => item.id === url.searchParams.get("siteId"));
      if (!asked || asked.type === "global") return json({ response: { message: "siteId is not valid" } }, 400);
      return paged(
        Object.entries(center.assigned).flatMap(([deviceId, siteId]) => {
          const site = center.sites!.find((item) => item.id === siteId)!;
          const below = `${site.nameHierarchy as string}/`.startsWith(`${asked.nameHierarchy as string}/`);
          return site === asked || (center.includesBelow && below) ? [{ deviceId, siteId, siteNameHierarchy: site.nameHierarchy, siteType: site.type }] : [];
        }),
      );
    }
    default:
      return missing;
  }
}

/** Any of the three, or undefined for another host. */
export function campusGet(fake: FakeCampus, request: ControllerRequest): ControllerResponse | undefined {
  if (request.url.origin === LAB_MIST_URL) return mist(fake, request);
  if (request.url.origin === LAB_ARUBA_URL) return aruba(fake, request);
  if (request.url.origin === LAB_CATALYST_URL) return catalyst(fake, request);
  return undefined;
}

/** The two sign-ins: a POST to one address each, with the name and secret in the Authorization header. */
export function campusSignIn(fake: FakeCampus, { url, headers, body }: ControllerRequest & { body: string }): ControllerResponse | undefined {
  const basic = (name: string, secret: string) => headers.authorization === `Basic ${Buffer.from(`${name}:${secret}`).toString("base64")}`;
  fake.signIns.push(url.href);
  const token = `placeholder-token-${fake.signIns.length}`;
  if (url.href === "https://sso.common.cloud.hpe.com/as/token.oauth2") {
    if (!basic(LAB_ARUBA_CLIENT, LAB_ARUBA_SECRET) || body !== "grant_type=client_credentials" || headers["content-type"] !== "application/x-www-form-urlencoded") return json({ error: "invalid_client" }, 400);
    fake.token = token;
    return json({ access_token: token, token_type: "Bearer", expires_in: 7199 });
  }
  if (url.href === `${LAB_CATALYST_URL}/dna/system/api/v1/auth/token`) {
    if (!basic(LAB_CATALYST_USER, LAB_CATALYST_PASSWORD) || body !== "") return json({ error: "Authentication has failed. Please provide valid credentials." }, 401);
    fake.token = token;
    return json({ Token: token });
  }
  return undefined;
}
