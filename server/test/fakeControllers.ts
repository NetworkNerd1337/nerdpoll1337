// A UniFi console and a Meraki dashboard behind the controller seam (#305, #306), answered from memory: a GET for a path
// gives JSON as the real ones do, the key is checked, lists come in pages, and anything the products hold that NerdPoll
// must not keep (an access point's sign-in key) is in the answers, so a test can look for it. The labs of the acceptance
// guide use the same ones. Field names follow Ubiquiti's and Meraki's published API and recorded answers.
import type { ControllerGet, ControllerRequest, ControllerResponse, ControllerSignIn } from "../src/controllers/http.js";
import { fakeHypervisors, hypervisorGet, hypervisorSignIn, type FakeHypervisors } from "./fakeHypervisors.js";
import { campusGet, campusSignIn, fakeCampus, type FakeCampus } from "./fakeCampusControllers.js";

export const LAB_UNIFI_URL = "https://unifi.example.com";
export const LAB_UNIFI_KEY = "placeholder-unifi-api-key-0001";
export const LAB_MERAKI_URL = "https://api.meraki.com";
export const LAB_MERAKI_KEY = "placeholder-meraki-api-key-0001";
/** What a UniFi device signs in to its console with. It must never be stored, logged, or returned. */
export const LAB_UNIFI_DEVICE_SECRET = "placeholder-x-authkey-0001";

type Json = Record<string, unknown>;
export const unifiMac = (n: number) => `02:00:5e:00:90:${n.toString(16).padStart(2, "0")}`;
export const merakiMac = (n: number) => `02:00:5e:00:91:${n.toString(16).padStart(2, "0")}`;

export type UnifiSite = { id: string; ref: string; name: string; devices: UnifiDevice[]; clients: Json[]; locked?: boolean };
/** `official` is what Ubiquiti's API says of a device; `detail` what the interface's own read does. */
export type UnifiDevice = { official: Json; ports?: Json[]; detail: Json };

function unifiDevice(n: number, name: string, model: string, type: string, features: string[], ip: string, detail: Json, state = "ONLINE"): UnifiDevice {
  const mac = unifiMac(n);
  return {
    official: { id: `00000000-0000-4000-8000-0000000090${n.toString(16).padStart(2, "0")}`, macAddress: mac, ipAddress: ip, name, model, state, supported: true, firmwareVersion: "7.1.26", firmwareUpdatable: false, features, interfaces: ["ports"] },
    ports: [{ idx: 1, state: "UP", connector: "RJ45", maxSpeedMbps: 1000, speedMbps: 1000 }, { idx: 2, state: "DOWN", connector: "RJ45", maxSpeedMbps: 1000 }],
    detail: { mac, ip, name, model, type, serial: mac.replaceAll(":", "").toUpperCase(), version: "7.1.26.15869", state: state === "ONLINE" ? 1 : 0, uptime: 86400, adopted: true, x_authkey: LAB_UNIFI_DEVICE_SECRET, x_aes_gcm: true, x_fingerprint: "00:11", ...detail },
  };
}

const portRow = (index: number, fields: Json = {}): Json => ({ port_idx: index, name: `Port ${index}`, media: "GE", enable: true, up: true, speed: 1000, full_duplex: true, op_mode: "switch", masked: false, aggregated_by: false, is_uplink: false, stp_state: "forwarding", ...fields });

/** The addresses every site gives its networks: both sites use the same ones, as sites do. */
const siteNetworks = [
  { _id: "n1", name: "Default", purpose: "corporate", ip_subnet: "198.51.100.65/27", vlan_enabled: false, x_wan_password: LAB_UNIFI_DEVICE_SECRET },
  { _id: "n2", name: "Cameras", purpose: "corporate", ip_subnet: "198.51.100.97/27", vlan: 20, vlan_enabled: true },
];

export function labUnifiSites(): UnifiSite[] {
  return [
    {
      id: "00000000-0000-4000-8000-000000000001",
      ref: "default",
      name: "Campus",
      devices: [
        unifiDevice(1, "ug-gw1", "UDMPRO", "udm", ["switching", "gateway"], "203.0.113.201", {
          port_table: [
            portRow(1, { name: "Downlink to ug-sw1" }),
            portRow(9, { name: "WAN", ifname: "eth8", ip: "203.0.113.201", netmask: "255.255.255.248", mac: "02:00:5e:00:90:a1" }),
          ],
          network_table: siteNetworks,
          lldp_table: [{ chassis_id: unifiMac(2), is_wired: true, local_port_idx: 1, local_port_name: "eth0", port_id: "Port 8" }],
        }),
        unifiDevice(2, "ug-sw1", "USW-Pro-24", "usw", ["switching"], "198.51.100.66", {
          port_table: [
            portRow(1, { name: "ug-ap1", poe_enable: true }),
            portRow(2, { name: "Reception" }),
            portRow(3, { up: false, speed: 0 }),
            portRow(4, { enable: false, up: false, speed: 0 }),
            portRow(5, { speed: 10000 }),
            portRow(6, { speed: 10000, aggregated_by: 5 }),
            portRow(8, { is_uplink: true }),
          ],
          lldp_table: [
            { chassis_id: unifiMac(1), is_wired: true, local_port_idx: 8, local_port_name: "eth0/8", port_id: unifiMac(1) },
            { chassis_id: unifiMac(3), is_wired: true, local_port_idx: 1, local_port_name: "eth0/1", port_id: unifiMac(3) },
            { chassis_id: unifiMac(5), is_wired: true, local_port_idx: 5, local_port_name: "eth0/5", port_id: "0/1" },
            { chassis_id: "02:00:5e:00:99:09", is_wired: true, local_port_idx: 2, local_port_name: "eth0/2", port_id: "eth0" },
          ],
          uplink: { uplink_mac: unifiMac(1), port_idx: 8, type: "wire", up: true },
        }),
        unifiDevice(3, "ug-ap1", "U6-Pro", "uap", ["accessPoint"], "198.51.100.67", {
          port_table: [{ port_idx: 1, name: "Main", media: "GE", enable: true, masked: false, aggregated_by: false }],
          lldp_table: [{ chassis_id: unifiMac(2), is_wired: true, local_port_name: "eth0", port_id: "Port 1" }],
          uplink: { uplink_mac: unifiMac(2), uplink_remote_port: 1, port_idx: 1, type: "wire", up: true },
        }),
        unifiDevice(4, "ug-sw2", "USW-Flex-Mini", "usw", ["switching"], "198.51.100.68", { port_table: [portRow(1)] }, "OFFLINE"),
        // The lab polls this one over SNMP too.
        unifiDevice(5, "mk-usw1", "USW-24", "usw", ["switching"], "203.0.113.177", { port_table: [portRow(1)] }),
      ],
      clients: [
        { mac: "02:00:5e:00:92:01", ip: "198.51.100.80", is_wired: true, sw_mac: unifiMac(2), sw_port: 2, hostname: "reception-pc", network: "Default" },
        { mac: "02:00:5e:00:92:02", ip: "198.51.100.100", is_wired: true, sw_mac: unifiMac(2), sw_port: 3, vlan: 20, network: "Cameras" },
        { mac: "02:00:5e:00:92:03", ip: "198.51.100.81", is_wired: false, ap_mac: unifiMac(3), essid: "Office" },
        { mac: unifiMac(3), ip: "198.51.100.67", is_wired: true, sw_mac: unifiMac(2), sw_port: 1 },
      ],
    },
    {
      id: "00000000-0000-4000-8000-000000000002",
      ref: "brnch001",
      name: "Branch 12",
      devices: [
        unifiDevice(17, "ub-gw1", "UXG-Lite", "uxg", ["gateway"], "203.0.113.209", {
          port_table: [portRow(1), portRow(2, { name: "WAN", ip: "203.0.113.209", netmask: "255.255.255.248" })],
          network_table: siteNetworks,
          lldp_table: [{ chassis_id: unifiMac(18), is_wired: true, local_port_idx: 1, local_port_name: "eth0", port_id: "Port 8" }],
        }),
        unifiDevice(18, "ub-sw1", "USW-Lite-8", "usw", ["switching"], "198.51.100.66", { port_table: [portRow(1), portRow(8, { is_uplink: true })], lldp_table: [{ chassis_id: unifiMac(17), is_wired: true, local_port_idx: 8, local_port_name: "eth0/8", port_id: "Port 1" }] }),
      ],
      clients: [],
    },
    { id: "00000000-0000-4000-8000-000000000003", ref: "wareh001", name: "Warehouse", devices: [], clients: [], locked: true },
  ];
}

export type MerakiNetwork = { id: string; name: string; vlans?: Json[]; clients?: Json[] };
export type MerakiOrganization = { id: string; name: string; locked?: boolean; networks: MerakiNetwork[]; devices: Json[]; uplinks: Json[]; ports: Json[]; states: Json[]; neighbors: Json[] };

const device = (n: number, network: string, name: string, model: string, productType: string, lanIp: string | null, status: string, firmware: string): Json => ({
  name,
  networkId: network,
  serial: `Q2XX-LAB1-${String(n).padStart(4, "0")}`,
  mac: merakiMac(n),
  model,
  lanIp,
  firmware,
  productType,
  tags: [],
  // In the list of availabilities, not in this one. The fake moves it there.
  status,
});
export const merakiSerial = (n: number) => `Q2XX-LAB1-${String(n).padStart(4, "0")}`;

const storeVlans = [
  { id: 1, name: "Default", subnet: "198.51.100.128/27", applianceIp: "198.51.100.129" },
  { id: "30", name: "Registers", subnet: "198.51.100.160/27", applianceIp: "198.51.100.161" },
];

export function labMerakiOrganizations(): MerakiOrganization[] {
  const of = (n: number, network: MerakiNetwork, model: string) => ({ serial: merakiSerial(n), mac: merakiMac(n), model, network: { id: network.id, name: network.name } });
  const store1: MerakiNetwork = {
    id: "L_900001",
    name: "Store 1",
    vlans: storeVlans,
    clients: [
      { id: "k1", mac: "02:00:5e:00:93:01", ip: "198.51.100.170", vlan: "30", switchport: "2", recentDeviceSerial: merakiSerial(3), recentDeviceConnection: "Wired", status: "Online", description: "register-1", user: "someone" },
      { id: "k2", mac: "02:00:5e:00:93:02", ip: "198.51.100.140", ip6: "2001:db8:93::2", vlan: "1", switchport: null, recentDeviceSerial: merakiSerial(4), recentDeviceConnection: "Wireless", status: "Online" },
    ],
  };
  const store2: MerakiNetwork = { id: "N_900002", name: "Store 2", vlans: storeVlans };
  return [
    {
      id: "900001",
      name: "Example Retail",
      networks: [store1, store2],
      devices: [
        device(1, store1.id, "st1-mx1", "MX68", "appliance", null, "online", "wired-18-211"),
        device(2, store1.id, "st1-mx2", "MX68", "appliance", null, "online", "wired-18-211"),
        device(3, store1.id, "st1-sw1", "MS120-8", "switch", "198.51.100.130", "alerting", "switch-16-8"),
        device(4, store1.id, "st1-ap1", "MR46", "wireless", "198.51.100.131", "online", "wireless-30-7"),
        device(5, store1.id, "st1-cam1", "MV12", "camera", "198.51.100.132", "online", "camera-5-2"),
        device(6, store2.id, "st2-mx1", "MX67", "appliance", null, "offline", "Not running configured version"),
      ],
      uplinks: [
        { networkId: store1.id, serial: merakiSerial(1), model: "MX68", highAvailability: { enabled: true, role: "primary" }, uplinks: [{ interface: "wan1", status: "active", ip: "203.0.113.217", gateway: "203.0.113.222", publicIp: "203.0.113.217" }, { interface: "wan2", status: "not connected", ip: null }] },
        { networkId: store1.id, serial: merakiSerial(2), model: "MX68", highAvailability: { enabled: true, role: "spare" }, uplinks: [{ interface: "wan1", status: "ready", ip: "203.0.113.218", gateway: "203.0.113.222" }] },
        { networkId: store2.id, serial: merakiSerial(6), model: "MX67", highAvailability: { enabled: false, role: "primary" }, uplinks: [{ interface: "wan1", status: "failed", ip: "203.0.113.225" }] },
      ],
      ports: [
        {
          ...of(3, store1, "MS120-8"),
          name: "st1-sw1",
          ports: [
            { portId: "1", name: "st1-ap1", enabled: true, type: "trunk", vlan: 1, allowedVlans: "1,30-32" },
            { portId: "2", name: null, enabled: true, type: "access", vlan: 30, voiceVlan: null, allowedVlans: "all" },
            { portId: "3", name: null, enabled: false, type: "access", vlan: 1, allowedVlans: "all" },
            { portId: "8", name: "Uplink", enabled: true, type: "trunk", vlan: 1, allowedVlans: "all" },
          ],
        },
      ],
      states: [
        {
          ...of(3, store1, "MS120-8"),
          name: "st1-sw1",
          ports: [
            { portId: "1", enabled: true, status: "Connected", isUplink: false, speed: "1 Gbps", duplex: "full" },
            { portId: "2", enabled: true, status: "Connected", isUplink: false, speed: "100 Mbps", duplex: "full" },
            { portId: "3", enabled: false, status: "Disabled", isUplink: false, speed: "" },
            { portId: "8", enabled: true, status: "Connected", isUplink: true, speed: "2.5 Gbps" },
          ],
        },
      ],
      neighbors: [
        {
          ...of(3, store1, "MS120-8"),
          name: "st1-sw1",
          ports: [
            { portId: "1", lldp: [{ name: "System name", value: "Meraki MR46 - st1-ap1" }, { name: "Port ID", value: "0" }, { name: "Port description", value: "eth0" }], cdp: [{ name: "Device ID", value: merakiMac(4).replaceAll(":", "") }, { name: "Port ID", value: "Port 0" }] },
            { portId: "8", lldp: [{ name: "System name", value: "Meraki MX68 - st1-mx1" }, { name: "Port ID", value: "5" }, { name: "Chassis ID", value: merakiMac(1) }], cdp: [] },
            { portId: "2", lldp: [], cdp: [{ name: "Device ID", value: "lobby-phone" }, { name: "Platform", value: "Example Phone 8800" }, { name: "Port ID", value: "Port 1" }, { name: "Address", value: "198.51.100.171" }, { name: "Capabilities", value: "Telephone" }] },
          ],
        },
      ],
    },
    { id: "900002", name: "Example Labs", locked: true, networks: [], devices: [], uplinks: [], ports: [], states: [], neighbors: [] },
  ];
}

export type FakeControllers = {
  get: ControllerGet;
  signIn: ControllerSignIn;
  /** Mist, Aruba Central, and Catalyst Center (#307). */
  campus: FakeCampus;
  hypervisors: FakeHypervisors;
  /** Every request, as its path and query. */
  calls: string[];
  unifi: UnifiSite[];
  meraki: MerakiOrganization[];
  /** The console refuses the interface's own reads. */
  refuseDetails: boolean;
  /** How many of the next Meraki requests are told to slow down. */
  slowDown: number;
  /** How many items a page of a Meraki list holds. */
  pageSize: number;
};

/** Every controller in one. A host that is none of them does not exist. */
export function fakeControllers(): FakeControllers {
  const nowhere = () => Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
  const fake: FakeControllers = { campus: fakeCampus(), hypervisors: fakeHypervisors(), signIn: async (request) => {
    const answer = campusSignIn(fake.campus, request) ?? hypervisorSignIn(fake.hypervisors, request);
    if (!answer) throw nowhere();
    return answer;
  }, calls: [], unifi: labUnifiSites(), meraki: labMerakiOrganizations(), refuseDetails: false, slowDown: 0, pageSize: 2, get: async (request) => {
    fake.calls.push(`${request.url.host}${request.url.pathname}${request.url.search}`);
    if (request.url.origin === LAB_UNIFI_URL) return unifi(fake, request);
    if (request.url.origin === LAB_MERAKI_URL) return meraki(fake, request);
    const answer = campusGet(fake.campus, request) ?? hypervisorGet(fake.hypervisors, request);
    if (!answer) throw nowhere();
    return answer;
  } };
  return fake;
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}): ControllerResponse => ({ status, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

function unifi(fake: FakeControllers, { url, headers }: ControllerRequest): ControllerResponse {
  if (headers["x-api-key"] !== LAB_UNIFI_KEY) return json({ statusCode: 401, message: "Unauthorized" }, 401);
  const paged = (items: unknown[]) => {
    const offset = Number(url.searchParams.get("offset"));
    const limit = Math.min(Number(url.searchParams.get("limit") ?? 25), 3);
    const data = items.slice(offset, offset + limit);
    return json({ offset, limit, count: data.length, totalCount: items.length, data });
  };
  const official = /^\/proxy\/network\/integration\/v1\/sites(?:\/([^/]+)\/devices(?:\/([^/]+))?)?$/.exec(url.pathname);
  if (official) {
    const [, siteId, deviceId] = official;
    if (!siteId) return paged(fake.unifi.map((site) => ({ id: site.id, internalReference: site.ref, name: site.name })));
    const site = fake.unifi.find((item) => item.id === siteId);
    if (!site) return json({ statusCode: 404 }, 404);
    if (site.locked) return json({ statusCode: 403 }, 403);
    if (!deviceId) return paged(site.devices.map((item) => item.official));
    const found = site.devices.find((item) => item.official.id === deviceId);
    return found ? json({ ...found.official, interfaces: { ports: found.ports } }) : json({ statusCode: 404 }, 404);
  }
  const own = /^\/proxy\/network\/api\/s\/([^/]+)\/stat\/(device|sta)$/.exec(url.pathname);
  const site = fake.unifi.find((item) => item.ref === own?.[1]);
  if (!own || !site) return json({ meta: { rc: "error" }, data: [] }, 404);
  if (fake.refuseDetails) return json({ meta: { rc: "error", msg: "api.err.LoginRequired" }, data: [] }, 401);
  return json({ meta: { rc: "ok" }, data: own[2] === "device" ? site.devices.map((item) => item.detail) : site.clients });
}

function meraki(fake: FakeControllers, { url, headers }: ControllerRequest): ControllerResponse {
  if (headers.authorization !== `Bearer ${LAB_MERAKI_KEY}`) return json({ errors: ["Invalid API key"] }, 401);
  if (fake.slowDown > 0) {
    fake.slowDown -= 1;
    return json({ errors: ["API rate limit exceeded for organization"] }, 429, { "retry-after": "1" });
  }
  const paged = (items: Json[], wrap = false) => {
    if (!url.searchParams.has("perPage")) return json(wrap ? { items } : items);
    const after = Number(url.searchParams.get("startingAfter") ?? 0);
    const page = items.slice(after, after + fake.pageSize);
    const next = new URL(url);
    next.searchParams.set("startingAfter", String(after + fake.pageSize));
    const first = new URL(url);
    first.searchParams.delete("startingAfter");
    const link = [`<${first.href}>; rel=first`, ...(after + fake.pageSize < items.length ? [`<${next.href}>; rel=next`] : [])].join(", ");
    return json(wrap ? { items: page, meta: { counts: { items: { total: items.length } } } } : page, 200, { link });
  };
  if (url.pathname === "/api/v1/organizations") return json(fake.meraki.map(({ id, name }) => ({ id, name })));
  const ofNetwork = /^\/api\/v1\/networks\/([^/]+)\/(appliance\/vlans|clients)$/.exec(url.pathname);
  if (ofNetwork) {
    const network = fake.meraki.flatMap((item) => item.networks).find((item) => item.id === ofNetwork[1]);
    if (!network) return json({ errors: ["Not found"] }, 404);
    if (ofNetwork[2] === "clients") return paged(network.clients ?? []);
    return network.vlans ? json(network.vlans) : json({ errors: ["VLANs are not enabled for this network"] }, 400);
  }
  const [, id, call] = /^\/api\/v1\/organizations\/([^/]+)\/(.+)$/.exec(url.pathname) ?? [];
  const organization = fake.meraki.find((item) => item.id === id);
  if (!organization) return json({ errors: ["Not found"] }, 404);
  if (organization.locked) return json({ errors: ["API access is not enabled"] }, 403);
  const plain = ({ status: _status, ...rest }: Json) => rest;
  switch (call) {
    case "networks":
      return paged(organization.networks.map(({ id: networkId, name }) => ({ id: networkId, organizationId: organization.id, name })));
    case "devices":
      return paged(organization.devices.map(plain));
    case "devices/availabilities":
      return paged(organization.devices.map(({ serial, status, productType, networkId }) => ({ serial, status, productType, network: { id: networkId } })));
    case "uplinks/statuses":
      return paged(organization.uplinks);
    case "switch/ports/bySwitch":
      return paged(organization.ports);
    case "switch/ports/statuses/bySwitch":
      return paged(organization.states, true);
    case "switch/ports/topology/discovery/byDevice":
      return paged(organization.neighbors, true);
    default:
      return json({ errors: ["Not found"] }, 404);
  }
}
