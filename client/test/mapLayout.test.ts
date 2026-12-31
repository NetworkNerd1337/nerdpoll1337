// The Map's model and layout (#76): synthetic topology documents only,
// example.com names and documentation addresses.
import { describe, expect, it } from "vitest";
import { MAP_LIMIT, NODE_GAP, ROW_GAP, ROW_MAX, bends, iconFor, layout, linkText, mapModel, type MapNode, type MapTopology } from "../src/lib/mapLayout";

type Device = MapTopology["devices"][number];
type Link = MapTopology["links"][number];

const device = (id: number, name: string, role: string, extra: Partial<Device> = {}): Device => ({
  id,
  networkId: 1,
  name,
  role,
  site: "HQ",
  status: "up",
  polledVia: "snmp",
  staleSince: null,
  ...extra,
});

const link = (a: number, aPort: string, b: number | null, bPort: string, extra: Partial<Link> = {}): Link => ({
  kind: "lldp",
  inferred: false,
  label: "",
  a: { deviceId: a, interface: aPort },
  b: { deviceId: b, interface: bPort, external: null },
  members: [],
  ...extra,
});

/** A campus: a cloud gateway, two core routers, a firewall, two distribution and four access switches, an AP, and a server. */
function campus(): MapTopology {
  return {
    networks: [
      { id: 1, name: "HQ devices", kind: "devices" },
      { id: 2, name: "AWS", kind: "aws" },
    ],
    devices: [
      device(1, "core1.example.com", "router"),
      device(2, "core2.example.com", "router"),
      device(3, "fw1.example.com", "firewall"),
      device(4, "dist1.example.com", "switch"),
      device(5, "dist2.example.com", "switch"),
      device(6, "acc1.example.com", "switch"),
      device(7, "acc2.example.com", "switch"),
      device(8, "acc3.example.com", "switch", { status: "unreachable" }),
      device(9, "acc4.example.com", "switch", { staleSince: "2026-01-01T00:00:00.000Z" }),
      device(10, "ap1.example.com", "wireless", { status: "reachable" }),
      device(11, "srv1.example.com", "server", { site: "DC" }),
      device(20, "tgw-0placeholder", "gateway", { networkId: 2, polledVia: "aws", site: "us-east-1" }),
      device(21, "vpc-router", "router", { networkId: 2, polledVia: "aws", site: "us-east-1" }),
    ],
    links: [
      link(1, "Gi0/1", 4, "Eth1"),
      link(1, "Gi0/2", 5, "Eth1"),
      link(2, "Gi0/1", 4, "Eth2"),
      link(2, "Gi0/2", 5, "Eth2"),
      link(1, "Gi0/3", 2, "Gi0/3", { kind: "ospf", inferred: true, label: "area 0" }),
      link(1, "Gi0/4", 2, "Gi0/4", { kind: "cdp" }),
      link(3, "eth1", 1, "Gi0/5"),
      link(4, "Po1", 6, "Po1", { members: [{ a: "Eth3", b: "Eth49" }, { a: "Eth4", b: "Eth50" }] }),
      link(4, "Eth5", 7, "Eth49"),
      link(5, "Eth3", 8, "Eth49"),
      link(5, "Eth4", 9, "Eth49"),
      link(6, "Eth1", 10, "eth0"),
      link(7, "Eth2", 11, "eno1"),
      link(1, "Tunnel1", 20, "vpn-0placeholder", { kind: "cloud" }),
      link(20, "attachment", 21, "", { kind: "cloud" }),
      // A neighbor NerdPoll did not poll, seen from two switches, and a device in a network not drawn.
      link(6, "Eth48", null, "Gi0/1", { b: { deviceId: null, interface: "Gi0/1", external: { name: "Phone-1.example.com", platform: "IP phone", role: "", address: "", deviceId: null } } }),
      link(7, "Eth48", null, "Gi0/2", { b: { deviceId: null, interface: "Gi0/2", external: { name: "phone-1.example.com", platform: "IP phone", role: "", address: "", deviceId: null } } }),
      link(3, "eth2", null, "ge-0/0/0", { b: { deviceId: null, interface: "ge-0/0/0", external: { name: "branch-rtr1.example.com", platform: "Junos", role: "router", address: "198.51.100.1", deviceId: 77 } } }),
    ],
    leftOutStale: 0,
  };
}

const shuffle = <T>(items: T[], seed: number): T[] => {
  const out = [...items];
  let state = seed;
  for (let index = out.length - 1; index > 0; index -= 1) {
    state = (state * 1103515245 + 12345) % 2147483648;
    const other = state % (index + 1);
    [out[index], out[other]] = [out[other]!, out[index]!];
  }
  return out;
};

const asObject = (result: ReturnType<typeof layout>) => ({
  positions: Object.fromEntries([...result.positions].sort(([left], [right]) => left.localeCompare(right))),
  width: result.width,
  height: result.height,
  layers: result.layers,
});

describe("the map model", () => {
  it("names an accepted host nobody polls by what it reported, else by what it is, and takes its role from what a person accepted", () => {
    const link = (index: number, external: { name: string; role: string; address: string; identified?: { name: string; role: string; by: string } }) => ({
      kind: "cdp", inferred: false, label: "", a: { deviceId: 1, interface: `Ethernet${index}` }, b: { deviceId: null, interface: "", external: { platform: "", deviceId: null, ...external } }, members: [],
    });
    const model = mapModel({
      networks: [],
      devices: [{ id: 1, networkId: 1, name: "sw1", role: "switch", site: "", status: "up", polledVia: "snmp", staleSince: null }],
      links: [
        link(1, { name: "desk", role: "switch", address: "192.0.2.7", identified: { name: "Example phone", role: "endpoint", by: "identified by AI" } }),
        link(2, { name: "", role: "", address: "192.0.2.8", identified: { name: "Example printer", role: "endpoint", by: "from the IP plan HQ" } }),
        link(3, { name: "", role: "", address: "192.0.2.9" }),
      ],
      leftOutStale: 0,
    });
    expect(model.nodes.slice(1).map((node) => [node.id, node.name, node.icon, node.identified, node.identifiedBy, node.address])).toEqual([
      ["x:desk", "desk", "server", "Example phone", "identified by AI", "192.0.2.7"],
      ["x:192.0.2.8", "Example printer", "server", "Example printer", "from the IP plan HQ", "192.0.2.8"],
      ["x:192.0.2.9", "192.0.2.9", "unknown", "", "", "192.0.2.9"],
    ]);
  });

  it("makes a node of each device and each neighbor at the edge, and a line of each link", () => {
    const model = mapModel(campus());
    expect(model.nodes).toHaveLength(13 + 2);
    // The phone seen from two switches is one node; its name's case does not make two.
    const phone = model.nodes.find((node) => node.id === "x:phone-1.example.com")!;
    expect(phone).toMatchObject({ deviceId: null, status: "neighbor", icon: "unknown" });
    // A device in a network not drawn still opens its own page.
    expect(model.nodes.find((node) => node.id === "d77")).toMatchObject({ deviceId: 77, elsewhere: true, icon: "router", name: "branch-rtr1.example.com" });
    expect(model.links).toHaveLength(18);
    expect(model.links.filter((line) => line.inferred).map((line) => line.kind)).toEqual(["ospf"]);
    // A port-channel is one line, with its members counted.
    expect(model.links.filter((line) => line.a === "d4" && line.b === "d6")).toEqual([expect.objectContaining({ aInterface: "Po1", members: 2 })]);
    expect(model.nodes.find((node) => node.id === "d9")!.stale).toBe(true);
    expect(model.nodes.find((node) => node.id === "d20")).toMatchObject({ icon: "cloud", cloud: true });
  });

  it("draws one site: its devices, their neighbors, and the links between them", () => {
    const model = mapModel(campus(), "DC");
    expect(model.nodes.map((node) => node.id)).toEqual(["d11"]);
    expect(model.links).toEqual([]);
    const hq = mapModel(campus(), "HQ");
    expect(hq.nodes.some((node) => node.id === "d11" || node.id === "d20")).toBe(false);
    expect(hq.links.some((line) => line.b === "d11" || line.b === "d20")).toBe(false);
  });

  it("puts devices whose role an administrator named core, distribution, or access in that layer", () => {
    const topology = campus();
    topology.devices.push(device(30, "c9500.example.com", "core"), device(31, "agg.example.com", "Distribution"), device(32, "edge-sw.example.com", "access"), device(33, "mpls.example.com", "wan"));
    topology.links.push(link(30, "Te1", 31, "Te1"), link(31, "Te2", 32, "Te1"), link(33, "Gi0", 30, "Te9"));
    const model = mapModel(topology);
    const result = layout(model.nodes, model.links);
    expect(["d33", "d30", "d31", "d32"].map((id) => result.positions.get(id)!.layer)).toEqual([0, 1, 2, 3]);
    expect(model.nodes.find((node) => node.id === "d31")!.icon).toBe("switch");
  });

  it("lays out groups of linked devices side by side, and devices linked to nothing last", () => {
    const topology = campus();
    topology.devices.push(device(40, "lab-rtr.example.com", "router"), device(41, "lab-sw.example.com", "switch"), device(42, "alone.example.com", "router"));
    topology.links.push(link(40, "Gi0", 41, "Gi0"));
    const model = mapModel(topology);
    const result = layout(model.nodes, model.links);
    const x = (id: string) => result.positions.get(id)!.x;
    const campusXs = model.nodes.filter((node) => !["d40", "d41", "d42"].includes(node.id)).map((node) => x(node.id));
    const y = (id: string) => result.positions.get(id)!.y;
    // The small group sits right of the big one, on the same rows: the lab router is on the campus core row.
    expect(Math.min(x("d40"), x("d41"))).toBeGreaterThan(Math.max(...campusXs));
    expect(y("d40")).toBe(y("d1"));
    // The lone router comes last: right of the small group on its shelf, or on a shelf below.
    expect(x("d42") > Math.max(x("d40"), x("d41")) || y("d42") > Math.max(...model.nodes.filter((node) => node.id !== "d42").map((node) => y(node.id)))).toBe(true);
  });

  it("stacks many groups onto shelves about a screen's shape, each with its own layers", () => {
    const nodes: MapNode[] = [];
    const links: { a: string; b: string }[] = [];
    for (let group = 0; group < 30; group += 1) {
      for (const [offset, role] of [[0, "router"], [1, "switch"], [2, "switch"]] as const) {
        const id = `d${group * 10 + offset}`;
        nodes.push({ id, deviceId: group * 10 + offset, name: `${id}.example.com`, role, icon: iconFor(role), status: "up", stale: false, networkId: group, site: "", cloud: false, elsewhere: false, identified: "", identifiedBy: "", address: "", redundancy: "" });
      }
      links.push({ a: `d${group * 10}`, b: `d${group * 10 + 1}` }, { a: `d${group * 10}`, b: `d${group * 10 + 2}` });
    }
    const result = layout(nodes, links);
    expect(result.width / result.height).toBeGreaterThan(1);
    expect(result.width / result.height).toBeLessThan(4);
    // Each shelf names its layers: Core then Distribution, once per shelf.
    const shelves = result.layers.filter((band) => band.name === "Core").length;
    expect(shelves).toBeGreaterThan(1);
    expect(result.layers.filter((band) => band.name === "Distribution")).toHaveLength(shelves);
    // Every router is above its own switches.
    for (let group = 0; group < 30; group += 1) {
      expect(result.positions.get(`d${group * 10}`)!.y).toBe(result.positions.get(`d${group * 10 + 1}`)!.y - ROW_GAP);
    }
  });

  it("gives each role its icon", () => {
    expect(["gateway", "router", "Switch", "firewall", "wireless", "server", "load balancer", "endpoint", "power", "", "phone"].map(iconFor)).toEqual([
      "cloud",
      "router",
      "switch",
      "firewall",
      "wireless",
      "server",
      "server",
      "server",
      "power",
      "unknown",
      "unknown",
    ]);
  });

  it("says what a link is, both ends and how NerdPoll knows of it", () => {
    const model = mapModel(campus());
    const names = new Map(model.nodes.map((node) => [node.id, node.name]));
    expect(linkText(model.links.find((line) => line.kind === "ospf")!, names)).toBe("core1.example.com Gi0/3 to core2.example.com Gi0/3 (OSPF, inferred): area 0");
    expect(linkText(model.links.find((line) => line.members)!, names)).toBe("dist1.example.com Po1 to acc1.example.com Po1 (LLDP, port-channel of 2)");
  });

  it("curves links between the same two devices apart", () => {
    const model = mapModel(campus());
    const bent = bends(model.links);
    const between = model.links.filter((line) => [line.a, line.b].sort().join() === "d1,d2").map((line) => bent.get(line.id));
    expect(between).toEqual([-13, 13]);
    expect(bent.get(model.links.find((line) => line.a === "d3" && line.b === "d1")!.id)).toBe(0);
  });
});

describe("the map layout", () => {
  it("puts devices in layers by role: cloud and WAN, core, distribution, access, endpoints", () => {
    const model = mapModel(campus());
    const result = layout(model.nodes, model.links);
    const layer = (id: string) => result.positions.get(id)!.layer;
    expect([layer("d20"), layer("d21")]).toEqual([0, 0]);
    expect([layer("d1"), layer("d2"), layer("d3"), layer("d77")]).toEqual([1, 1, 1, 1]);
    expect([layer("d4"), layer("d5")]).toEqual([2, 2]);
    expect([layer("d6"), layer("d7"), layer("d8"), layer("d9"), layer("d10")]).toEqual([3, 3, 3, 3, 3]);
    // A neighbor of no known role goes one layer under what it links to.
    expect(layer("x:phone-1.example.com")).toBe(4);
    expect(layer("d11")).toBe(4);
    // Higher layers are higher on the page.
    expect(result.positions.get("d20")!.y).toBeLessThan(result.positions.get("d1")!.y);
    expect(result.positions.get("d1")!.y).toBeLessThan(result.positions.get("d4")!.y);
    expect(result.layers.map((band) => band.name)).toEqual(["Cloud and WAN", "Core", "Distribution", "Access", "Endpoints"]);
  });

  it("puts a UPS or PDU (role power) with the endpoints, not with the routers", () => {
    const node = (id: string, role: string): MapNode => ({ id, deviceId: Number(id.slice(1)), name: `${id}.example.com`, role, icon: iconFor(role), status: "up", stale: false, networkId: 1, site: "", cloud: false, elsewhere: false, identified: "", identifiedBy: "", address: "", redundancy: "" });
    const linked = layout([node("d1", "firewall"), node("d2", "power")], [{ a: "d1", b: "d2" }]);
    expect(linked.positions.get("d2")!.layer).toBe(4);
    // On its own too: a role that says what it is does not fall back to the access layer.
    expect(layout([node("d3", "power")], []).positions.get("d3")!.layer).toBe(4);
  });

  it("gives the same network the same layout, in whatever order its devices and links come", () => {
    const model = mapModel(campus());
    const first = asObject(layout(model.nodes, model.links));
    expect(asObject(layout(model.nodes, model.links))).toEqual(first);
    for (const seed of [1, 7, 42, 1999]) {
      expect(asObject(layout(shuffle(model.nodes, seed), shuffle(model.links, seed + 1)))).toEqual(first);
    }
    // And from the document again, with its lists in another order.
    const again = campus();
    again.devices = shuffle(again.devices, 3);
    again.links = shuffle(again.links, 5);
    const remodel = mapModel(again);
    expect(asObject(layout(remodel.nodes, remodel.links))).toEqual(first);
  });

  it("keeps devices in a row apart, and inside the drawing", () => {
    const model = mapModel(campus());
    const result = layout(model.nodes, model.links);
    const rows = new Map<number, number[]>();
    for (const place of result.positions.values()) rows.set(place.y, [...(rows.get(place.y) ?? []), place.x]);
    for (const xs of rows.values()) {
      xs.sort((left, right) => left - right);
      for (let index = 1; index < xs.length; index += 1) expect(xs[index]! - xs[index - 1]!).toBeGreaterThanOrEqual(NODE_GAP - 0.01);
    }
    for (const place of result.positions.values()) {
      expect(place.x).toBeGreaterThan(0);
      expect(place.x).toBeLessThan(result.width);
      expect(place.y).toBeGreaterThan(0);
      expect(place.y).toBeLessThan(result.height);
    }
  });

  it("pulls linked devices together: an access switch sits nearer its own distribution switch", () => {
    const model = mapModel(campus());
    const result = layout(model.nodes, model.links);
    const x = (id: string) => result.positions.get(id)!.x;
    // acc3 links to dist2 only, acc1 to dist1 only.
    expect(Math.abs(x("d8") - x("d5"))).toBeLessThan(Math.abs(x("d8") - x("d4")));
    expect(Math.abs(x("d6") - x("d4"))).toBeLessThan(Math.abs(x("d6") - x("d5")));
  });

  it("wraps a long layer onto rows and draws the most the page allows quickly", () => {
    const nodes: MapNode[] = [];
    const links: { a: string; b: string }[] = [];
    const add = (id: string, role: string) =>
      nodes.push({ id, deviceId: Number(id.slice(1)), name: `${id}.example.com`, role, icon: iconFor(role), status: "up", stale: false, networkId: 1, site: "", cloud: false, elsewhere: false, identified: "", identifiedBy: "", address: "", redundancy: "" });
    for (let core = 0; core < 4; core += 1) add(`d${core}`, "router");
    for (let dist = 0; dist < 16; dist += 1) {
      add(`d${100 + dist}`, "switch");
      links.push({ a: `d${dist % 4}`, b: `d${100 + dist}` });
    }
    for (let access = 0; access < MAP_LIMIT - 20; access += 1) {
      add(`d${1000 + access}`, "switch");
      links.push({ a: `d${100 + (access % 16)}`, b: `d${1000 + access}` });
    }
    expect(nodes).toHaveLength(MAP_LIMIT);
    const started = performance.now();
    const result = layout(nodes, links);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(result.positions.size).toBe(MAP_LIMIT);
    // Four groups, one per core router; each group's 120 access switches wrap onto rows of ROW_MAX.
    for (let core = 0; core < 4; core += 1) {
      expect(result.positions.get(`d${core}`)!.layer).toBe(1);
      const access = nodes.filter((node) => node.deviceId! >= 1000 && (node.deviceId! - 1000) % 4 === core);
      expect(access).toHaveLength(120);
      const rows = new Set(access.map((node) => result.positions.get(node.id)!.y));
      expect(rows.size).toBe(Math.ceil(120 / ROW_MAX));
      for (const node of access) expect(result.positions.get(node.id)!.y).toBeGreaterThan(result.positions.get(`d${core}`)!.y);
    }
    expect(asObject(layout(shuffle(nodes, 9), shuffle(links, 10)))).toEqual(asObject(result));
  });

  it("lays out nothing as an empty drawing", () => {
    const result = layout([], []);
    expect(result.positions.size).toBe(0);
    expect(result.layers).toEqual([]);
  });
});
