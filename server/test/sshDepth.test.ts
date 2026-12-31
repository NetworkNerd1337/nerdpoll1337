// Endpoints, access points, and Arista MLAG over SSH (#301, #302), and the VLANs, VRFs, and port-channels of Comware,
// FortiOS, and RouterOS (#303). Synthetic output only (sshDepthLab.ts).
import { afterEach, describe, expect, it } from "vitest";
import { parseComwareAggregation, parseComwareBrief, parseComwareVpnColumn } from "../src/discovery/cli.js";
import { fortiInterfaces, parseFortiAggregates, parseFortiSettings, parseFortiVlans, parseFortiVrfs, parseRouterOsBonds, parseRouterOsInterfaces, parseRouterOsVlans, parseRouterOsVrfs } from "../src/discovery/cliPlatforms.js";
import { parseApSummary, parseEosMlag, parseIpv6Neighbors, parseJunosMacTable, parseMacTable, parseRouterOsHosts, refused } from "../src/discovery/cliTables.js";
import { edgeEndpoints } from "../src/discovery/endpoints.js";
import type { SshRunner } from "../src/discovery/ssh.js";
import { pollCommands, PROFILES, READ_ONLY, snapshotFromSsh } from "../src/discovery/sshProfiles.js";
import { parseComwareVlans } from "../src/discovery/vlanText.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, sshPortProbe, syntheticDevice, type TestApp } from "./helpers.js";
import {
  AP_SUMMARY, COMWARE_AGGREGATION, COMWARE_BRIEF, COMWARE_HYBRID, COMWARE_IP_BRIEF, COMWARE_MACS, COMWARE_ND, COMWARE_TRUNK, COMWARE_VLANS, EOS_MACS, EOS_MLAG_INTERFACES, eosMlag, FORTI_SETTINGS,
  IOS_MACS, IOS_REFUSAL, JUNOS_MACS, JUNOS_OLD_MACS, NXOS_MACS, NXOS_ND, ROUTEROS_BRIDGES, ROUTEROS_HOSTS, ROUTEROS_INTERFACES, ROUTEROS_PORTS, ROUTEROS_VLAN_INTERFACES, ROUTEROS_VLAN_TABLE,
  SSH_DEPTH_DEVICES, SSH_DEPTH_TARGETS, VRP_MACS, VRP_ND,
} from "./sshDepthLab.js";

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

const rows = (list: { mac: string; interface: string; vlan: number }[]) => list.map((row) => `${row.mac.slice(-5)} ${row.interface} ${row.vlan}`);

describe("MAC address tables over SSH", () => {
  it("reads learned addresses only, with the VLAN before the address on Cisco and Arista and after it on VRP and Comware", () => {
    expect(rows(parseMacTable(IOS_MACS))).toEqual(["80:50 Gi1/0/5 10", "80:51 Gi1/0/6 10", "80:61 Gi1/0/1 10", "80:62 Gi1/0/2 20"]);
    expect(rows(parseMacTable(NXOS_MACS))).toEqual(["81:50 Eth1/5 10", "81:51 Po20 20"]);
    expect(rows(parseMacTable(EOS_MACS))).toEqual(["82:50 Et5 10", "82:51 Vx1 10"]);
    // The second entry is in a VSI, which has no VLAN number.
    expect(rows(parseMacTable(VRP_MACS))).toEqual(["84:50 GE0/0/5 10", "84:51 Eth-Trunk1 0"]);
    expect(rows(parseMacTable(COMWARE_MACS))).toEqual(["84:50 GE1/0/5 10", "84:60 BAGG1 10"]);
    // The Catalyst 6500's extra columns.
    expect(rows(parseMacTable("*   10  0200.5e00.8055   dynamic  Yes         15   Gi1/1"))).toEqual(["80:55 Gi1/1 10"]);
  });

  it("reads Junos's table, new and old, by the VLAN's name, and RouterOS's without the router's own addresses", () => {
    expect(parseJunosMacTable(JUNOS_MACS)).toEqual([{ mac: "02:00:5e:00:83:50", interface: "ge-0/0/5.0", vlan: 0, vlanName: "USERS" }]);
    expect(parseJunosMacTable(JUNOS_OLD_MACS)).toEqual([{ mac: "02:00:5e:00:83:52", interface: "ge-0/0/7.0", vlan: 0, vlanName: "USERS" }]);
    expect(rows(parseRouterOsHosts(ROUTEROS_HOSTS))).toEqual(["86:50 ether5 10", "86:60 bond1 10"]);
  });

  it("numbers a Junos VLAN by its name, and gives a port its own name", () => {
    const { snapshot } = snapshotFromSsh("203.0.113.87", PROFILES.junos, "Hostname: sd-ex1\nJunos: 21.4R3", {
      "show interfaces terse": "Interface               Admin Link Proto    Local                 Remote\nge-0/0/5                up    up\nge-0/0/5.0              up    up   eth-switch",
      "show vlans extensive": "Routing instance: default-switch\n  VLAN Name: USERS                        State: Active\n  Tag: 83\n  Interfaces:\n    ge-0/0/5.0*,untagged,access",
      "show ethernet-switching table": JUNOS_MACS,
    });
    expect(snapshot.fdb).toEqual([{ mac: "02:00:5e:00:83:50", interface: "ge-0/0/5", vlan: 83 }]);
  });

  it("tells a refused command from an empty table, so what is stored of a device's hosts stays", () => {
    const read = (text: string) => snapshotFromSsh("203.0.113.80", PROFILES.ios, "Cisco IOS Software", { "show mac address-table": text }).snapshot.fdb;
    expect(read(IOS_REFUSAL)).toBeUndefined();
    expect(read("")).toBeUndefined();
    expect(read("Vlan    Mac Address       Type        Ports\n----    -----------       --------    -----")).toEqual([]);
    for (const text of ["Unknown action 0\nCommand fail. Return code -1", "bad command name show (line 1 column 1)", "Error: Unrecognized command found at '^' position.", "syntax error, expecting <command>."]) expect(refused(text), text).toBe(true);
  });

  it("leaves out uplinks however the neighbor command spells their name", () => {
    const outputs = SSH_DEPTH_DEVICES["203.0.113.80"]!.outputs;
    const { snapshot } = snapshotFromSsh("203.0.113.80", PROFILES.ios, outputs["show version"]!, { ...outputs, "show cdp neighbors detail": outputs["show cdp neighbors detail"]!.replace("GigabitEthernet1/0/1,", "Gi1/0/1,") });
    expect(edgeEndpoints(snapshot).map((entry) => entry.interface)).toEqual(["GigabitEthernet1/0/5", "GigabitEthernet1/0/6"]);
  });
});

describe("IPv6 neighbor tables over SSH", () => {
  it("reads one line, wrapped lines, and blocks, without link-local addresses", () => {
    expect(parseIpv6Neighbors(NXOS_ND)).toEqual([{ ip: "2001:db8:81:0:200:5eff:fe00:8150", mac: "02:00:5e:00:81:50", interface: "Vlan10" }]);
    expect(parseIpv6Neighbors(VRP_ND)).toEqual([{ ip: "2001:db8:84::50", mac: "02:00:5e:00:84:50", interface: "GE0/0/5" }]);
    expect(parseIpv6Neighbors(COMWARE_ND)).toEqual([{ ip: "2001:db8:84::50", mac: "02:00:5e:00:84:50", interface: "GE1/0/5" }]);
    expect(parseIpv6Neighbors("2001:db8:83::50   02:00:5e:00:83:50  reachable   23   no  no      ge-0/0/5.0")).toEqual([{ ip: "2001:db8:83::50", mac: "02:00:5e:00:83:50", interface: "ge-0/0/5.0" }]);
    // One not resolved yet has no MAC address, and does not lend its address to the next.
    expect(parseIpv6Neighbors("2001:DB8::9    0 -               INCMP Vl10\n2001:DB8::8    0 0200.5e00.8009  REACH Vl10")).toEqual([{ ip: "2001:db8::8", mac: "02:00:5e:00:80:09", interface: "Vl10" }]);
  });
});

describe("access points over SSH", () => {
  it("reads show ap summary: names with spaces, both MAC addresses, the location, and which are registered", () => {
    expect(parseApSummary(AP_SUMMARY)).toEqual([
      { mac: "02:00:5e:00:81:90", ethernetMac: "02:00:5e:00:81:72", name: "sd ap roof", model: "C9124AXI-B", serial: "", ip: "2001:db8:81::172", osVersion: "", location: "default location", status: "down" },
      { mac: "02:00:5e:00:81:80", ethernetMac: "02:00:5e:00:81:71", name: "sd-ap-hall", model: "C9120AXI-B", serial: "", ip: "203.0.113.88", osVersion: "", location: "First floor", status: "up" },
    ]);
    expect(parseApSummary("Number of APs: 0\n")).toEqual([]);
    expect(parseApSummary(IOS_REFUSAL)).toBeUndefined();
  });

  it("asks only IOS-XE for them", () => {
    expect(pollCommands(PROFILES.ios, { arp: false, platform: "Cisco IOS-XE" })).toContain("show ap summary");
    expect(pollCommands(PROFILES.ios, { arp: false, platform: "Cisco IOS" })).not.toContain("show ap summary");
  });
});

describe("Arista MLAG over SSH", () => {
  const interfaces = ["Port-Channel20", "Port-Channel999", "Ethernet47"].map((name, i) => ({ ifIndex: i + 1, name, descr: name, alias: "", type: null, mtu: null, speedMbps: null, mac: "", adminStatus: "up", operStatus: "up", ipv4: [], ipv6: [], ...(name === "Ethernet47" ? { memberOf: "Port-Channel999" } : {}) }));
  const neighbor = { protocol: "lldp" as const, source: "ssh" as const, localInterface: "Et47", remoteName: "sd-ar2.example.com", remoteInterface: "Ethernet47", remotePlatform: "", remoteIp: "", remoteChassisId: "", remoteCapabilities: "" };

  it("reads the domain, the part in the pair, the peer link and address, and the shared port-channels", () => {
    expect(parseEosMlag([eosMlag("primary", "192.0.2.213"), EOS_MLAG_INTERFACES], interfaces, [neighbor])).toEqual([
      { kind: "mlag", interface: "Port-Channel999", group: null, addresses: [], role: "", state: "Primary", priority: null, unit: "", mode: "domain rack1", peers: [{ name: "sd-ar2.example.com", serial: "", address: "192.0.2.213", state: "Secondary" }], ports: ["Port-Channel20"] },
    ]);
  });

  it("says nothing of a switch that runs none, and keeps what is stored when the command is refused", () => {
    expect(parseEosMlag(["MLAG Configuration:\ndomain-id                          :\nlocal-interface                    :\npeer-address                       :             0.0.0.0\npeer-link                          :\n\nMLAG Status:\nstate                              :            Disabled", ""], interfaces, [])).toEqual([]);
    expect(parseEosMlag(["% Invalid input", ""], interfaces, [])).toBeNull();
    const { snapshot } = snapshotFromSsh("203.0.113.82", PROFILES.eos, "Arista DCS-7050", { "show mlag detail": "% Invalid input" });
    expect(snapshot.redundancy).toEqual({ items: [], unanswered: ["hsrp", "vrrp", "ha", "mlag"] });
  });
});

describe("Comware's ports, VLANs, VPN instances, and aggregates", () => {
  it("reads every port, its state, speed, and description, and leaves out NULL0's address", () => {
    expect(parseComwareBrief(COMWARE_BRIEF).interfaces.map((item) => [item.name, item.adminStatus, item.operStatus, item.speedMbps, item.alias])).toEqual([
      ["Loop0", "up", "up", null, ""],
      ["NULL0", "up", "up", null, ""],
      ["Vlan10", "up", "up", null, "users"],
      ["Vlan30", "up", "up", null, "customer A"],
      ["BAGG1", "up", "up", 20000, "to core"],
      ["GE1/0/5", "up", "up", 1000, "desk 5"],
      ["GE1/0/6", "down", "down", null, ""],
      ["GE1/0/7", "up", "up", 1000, "phone"],
      ["GE1/0/8", "up", "up", 1000, ""],
      ["XGE1/0/49", "up", "up", 10000, ""],
      ["XGE1/0/50", "up", "down", null, ""],
    ]);
  });

  it("reads VLAN names, access, trunk, and hybrid ports, a wrapped list, and leaves out a trunk with no list", () => {
    const { vlans, ports } = parseComwareVlans(COMWARE_VLANS, COMWARE_BRIEF, COMWARE_TRUNK, COMWARE_HYBRID);
    expect(vlans).toEqual([{ id: 1, name: "VLAN 0001" }, { id: 10, name: "USERS" }, { id: 20, name: "VOICE" }, { id: 30, name: "CUST A" }]);
    expect(ports.map((port) => [port.interface, port.mode, port.accessVlan, port.nativeVlan, port.trunkVlans])).toEqual([
      ["BAGG1", "trunk", null, 1, [1, 10, 20, 30]],
      ["GE1/0/5", "access", 10, null, null],
      ["GE1/0/6", "access", 20, null, null],
      ["GE1/0/7", "trunk", null, 10, [10, 20]],
      ["XGE1/0/49", "trunk", null, 1, [1, 10, 20, 30]],
      ["XGE1/0/50", "trunk", null, 1, [1, 10, 20, 30]],
    ]);
  });

  it("reads VPN instances from the column that has them, and the ports of an aggregate once", () => {
    expect(parseComwareVpnColumn(COMWARE_IP_BRIEF)).toEqual([{ vrf: "CUST-A", interface: "Vlan30" }]);
    expect(parseComwareVpnColumn("Interface                     Physical Protocol IP Address      Description\nVlan10                        up       up       203.0.113.84    users floor")).toEqual([]);
    expect(parseComwareAggregation(COMWARE_AGGREGATION)).toEqual([
      { bundle: "Bridge-Aggregation1", member: "XGE1/0/49" },
      { bundle: "Bridge-Aggregation1", member: "XGE1/0/50" },
    ]);
  });
});

describe("FortiOS interface settings", () => {
  it("reads VLAN interfaces, VRFs, and aggregates, and keeps nothing of a password", () => {
    expect(parseFortiVlans(FORTI_SETTINGS)).toEqual({ vlans: [{ id: 110, name: "cust-a" }, { id: 120, name: "voice" }], ports: [] });
    expect(parseFortiVrfs(FORTI_SETTINGS)).toEqual([{ vrf: "10", interface: "cust-a" }]);
    expect(parseFortiAggregates(FORTI_SETTINGS)).toEqual([{ bundle: "agg1", member: "port3" }, { bundle: "agg1", member: "port4" }]);
    expect(parseFortiSettings(FORTI_SETTINGS).map((item) => [item.name, item.alias, item.adminStatus, item.ipv4[0]?.address, item.ipv6[0]?.address])).toEqual([
      ["port1", "uplink", "up", "203.0.113.85", undefined],
      ["wan2", "", "down", undefined, undefined],
      ["agg1", "", "up", undefined, undefined],
      ["red1", "", "up", undefined, undefined],
      ["cust-a", "", "up", "192.0.2.221", "2001:db8:85::1"],
      ["voice", "", "up", undefined, undefined],
    ]);
    expect(JSON.stringify(fortiInterfaces(FORTI_SETTINGS))).not.toMatch(/PLACEHOLDER|lab-user/);
  });
});

describe("RouterOS interfaces, VLANs, VRFs, and bonds", () => {
  it("reads every interface, with its type, state, and MAC address", () => {
    expect(parseRouterOsInterfaces(ROUTEROS_INTERFACES).slice(0, 5).map((item) => [item.name, item.type, item.mac, item.adminStatus, item.operStatus, item.alias])).toEqual([
      ["ether1", 6, "02:00:5e:00:86:01", "up", "up", "to core"],
      ["ether2", 6, "02:00:5e:00:86:02", "up", "up", ""],
      ["ether5", 6, "02:00:5e:00:86:05", "up", "up", ""],
      ["ether6", 6, "02:00:5e:00:86:06", "down", "down", ""],
      ["bond1", 161, "02:00:5e:00:86:01", "up", "up", ""],
    ]);
    expect(parseRouterOsBonds(" 0 R name=bond1 slaves=ether1,ether2 mode=802.3ad")).toEqual([{ bundle: "bond1", member: "ether1" }, { bundle: "bond1", member: "ether2" }]);
    expect(parseRouterOsVrfs(" 0   name=CUST-A interfaces=cust-a\n 1 * name=main interfaces=all")).toEqual([{ vrf: "CUST-A", interface: "cust-a" }]);
  });

  it("places the ports of a bridge that filters by VLAN, and of no other", () => {
    const { vlans, ports } = parseRouterOsVlans([ROUTEROS_BRIDGES, ROUTEROS_VLAN_TABLE, ROUTEROS_PORTS, ROUTEROS_VLAN_INTERFACES]);
    expect(vlans).toEqual([{ id: 1, name: "" }, { id: 10, name: "users" }, { id: 20, name: "" }, { id: 21, name: "" }, { id: 30, name: "cust-a" }]);
    expect(ports).toEqual([
      { interface: "bond1", mode: "trunk", accessVlan: null, nativeVlan: null, trunkVlans: [10, 20, 21, 30] },
      { interface: "ether5", mode: "access", accessVlan: 10, nativeVlan: null, trunkVlans: null },
    ]);
  });
});

// --- scans ---------------------------------------------------------------------------

function runner(seen: { host: string; commands: string[] }[]): SshRunner {
  return {
    async run(host, _port, _credential, commands) {
      seen.push({ host, commands });
      const device = SSH_DEPTH_DEVICES[host];
      if (!device) throw Object.assign(new Error(`connect ECONNREFUSED ${host}:22`), { code: "ECONNREFUSED" });
      return { hostKey: device.hostKey, outputs: Object.fromEntries(commands.map((command) => [command, device.outputs[command] ?? device.refusal])) };
    },
  };
}

describe("a scan over SSH alone", () => {
  it("stores endpoints, access points, an MLAG pair, and the VLANs and VRFs of Comware, FortiOS, and RouterOS", async () => {
    const seen: { host: string; commands: string[] }[] = [];
    test = await makeTestApp({ sshRunner: runner(seen), tcpProbe: sshPortProbe });
    const admin = await adminAgent(test);
    const ssh = await admin.post("/api/credentials").send({ kind: "ssh", name: "Lab SSH", username: "netops", secrets: { secret: "placeholder-ssh-pass" } });
    const network = await admin.post("/api/networks").send({ name: "SSH depth", targets: SSH_DEPTH_TARGETS, sshDiscovery: true, sshCredentialIds: [ssh.body.credential.id], collectEndpoints: true });
    expect(network.status, JSON.stringify(network.body)).toBe(201);
    const started = await admin.post(`/api/networks/${network.body.network.id}/scan`).send();
    await test.ctx.discovery.idle();
    const { run, log } = (await admin.get(`/api/scans/${started.body.run.id}`)).body;
    expect(run, log).toMatchObject({ status: "completed", devicesFound: 7 });
    for (const call of seen) for (const command of call.commands) expect(command).toMatch(READ_ONLY);

    const list = (await admin.get("/api/devices")).body.items as { id: number; name: string; role: string }[];
    const id = (name: string) => list.find((item) => item.name.startsWith(name))!.id;
    const detail = async (name: string) => (await admin.get(`/api/devices/${id(name)}`)).body;
    const hosts = async (name: string) => ((await admin.get(`/api/devices/${id(name)}/endpoints`)).body.items as { interface: string; vlan: number; mac: string; ips: string[] }[]).map((item) => `${item.interface} ${item.vlan} ${item.mac} ${item.ips.join(" ")}`);

    // Not the uplink with a CDP neighbor, and not the trunk.
    expect(await hosts("sd-cat1")).toEqual(["GigabitEthernet1/0/5 10 02:00:5e:00:80:50 203.0.113.93", "GigabitEthernet1/0/6 10 02:00:5e:00:80:51 2001:db8:80::51"]);
    expect(await hosts("sd-hc1")).toEqual(["GE1/0/5 10 02:00:5e:00:84:50 203.0.113.87 2001:db8:84::50"]);
    expect(await hosts("sd-mt1")).toEqual(["ether5 10 02:00:5e:00:86:50 203.0.113.95 2001:db8:86::50"]);

    expect(list.find((item) => item.name === "sd-wlc1")).toMatchObject({ role: "wireless" });
    expect((await admin.get(`/api/devices/${id("sd-wlc1")}/access-points`)).body.items.map((item: { name: string; status: string }) => [item.name, item.status])).toEqual([["sd ap roof", "down"], ["sd-ap-hall", "up"]]);

    // A BGP session inside a VRF, which IOS's summaries leave out (#329).
    const peers = (await admin.get(`/api/devices/${id("sd-cat1")}`)).body.routingPeers as Record<string, unknown>[];
    expect(peers).toHaveLength(1);
    expect(peers[0]).toMatchObject({ protocol: "bgp", remoteAddress: "192.0.2.234", vrf: "CUST-A", localInterface: "Vlan30", remoteAs: 64999, state: "Established" });
    // What no command listed before (#336).
    expect((await detail("sd-fg1")).neighbors).toMatchObject([{ protocol: "lldp", localInterface: "port3", remoteName: "sd-core9.example.com", remoteInterface: "Ethernet1/7" }]);
    expect((await detail("sd-mt1")).routingPeers).toMatchObject([{ protocol: "bgp", remoteAddress: "192.0.2.226", localInterface: "cust-a", remoteAs: 64996, up: true }]);
    const pair = await detail("sd-ar1");
    expect(pair.redundancy).toMatchObject([{ kind: "mlag", group: null, mode: "domain rack1", state: "Primary", interface: "Port-Channel999", ports: ["Port-Channel20"], members: [{ deviceId: id("sd-ar2"), state: "Secondary" }], others: [] }]);

    type Iface = { name: string; memberOf: string; vrf: string; switchport: { mode: string } | null };
    const facts = async (name: string) => {
      const body = await detail(name);
      const interfaces = body.interfaces as Iface[];
      return {
        vlans: (body.vlans as { id: number; name: string }[]).map((vlan) => `${vlan.id} ${vlan.name}`.trim()),
        vrfs: interfaces.filter((item) => item.vrf).map((item) => `${item.name} ${item.vrf}`),
        bundles: interfaces.filter((item) => item.memberOf).map((item) => `${item.name} ${item.memberOf}`),
      };
    };
    expect(await facts("sd-hc1")).toEqual({ vlans: ["1 VLAN 0001", "10 USERS", "20 VOICE", "30 CUST A"], vrfs: ["Vlan30 CUST-A"], bundles: ["XGE1/0/49 BAGG1", "XGE1/0/50 BAGG1"] });
    expect(await facts("sd-fg1")).toEqual({ vlans: ["110 cust-a", "120 voice"], vrfs: ["cust-a 10"], bundles: ["port3 agg1", "port4 agg1"] });
    expect(await facts("sd-mt1")).toEqual({ vlans: ["1", "10 users", "20", "21", "30 cust-a"], vrfs: ["cust-a CUST-A"], bundles: ["ether1 bond1", "ether2 bond1"] });
    // What a setting holds is not in the inventory or the log.
    expect(JSON.stringify([await detail("sd-fg1"), log])).not.toContain("PLACEHOLDERnotasecret");
  });

  it("does not ask for MAC address tables in a network that does not collect endpoints", async () => {
    const seen: { host: string; commands: string[] }[] = [];
    test = await makeTestApp({ sshRunner: runner(seen), tcpProbe: sshPortProbe });
    const admin = await adminAgent(test);
    const ssh = await admin.post("/api/credentials").send({ kind: "ssh", name: "Lab SSH", username: "netops", secrets: { secret: "placeholder-ssh-pass" } });
    const network = await admin.post("/api/networks").send({ name: "SSH depth", targets: "203.0.113.80", sshDiscovery: true, sshCredentialIds: [ssh.body.credential.id] });
    await admin.post(`/api/networks/${network.body.network.id}/scan`).send();
    await test.ctx.discovery.idle();
    const asked = seen.flatMap((call) => call.commands);
    expect(asked).toContain("show vlan brief");
    for (const command of ["show mac address-table", "show ip arp", "show ipv6 neighbors"]) expect(asked).not.toContain(command);
  });
});

describe("an Arista switch that answers SNMP", () => {
  it("is asked for its MLAG pair with the neighbor commands, and keeps the pair when SSH fails", async () => {
    let up = true;
    const seen: { host: string; commands: string[] }[] = [];
    const inner = runner(seen);
    const agents = Object.fromEntries(
      ["203.0.113.82", "203.0.113.83"].map((ip, i) => [
        ip,
        syntheticDevice({ sysName: `sd-ar${i + 1}.example.com`, sysObjectId: "1.3.6.1.4.1.30065.1.3011.7050.3741.3.48.1654.2", sysDescr: "Arista Networks EOS version 4.32.1F running on an Arista Networks DCS-7050SX3-48YC8", community: "placeholder-community", interfaces: [{ ifIndex: 1, name: "Management1", ip, mask: "255.255.255.240" }, { ifIndex: 1000999, name: "Port-Channel999" }, { ifIndex: 2004094, name: "Vlan4094", ip: `192.0.2.${212 + i}`, mask: "255.255.255.254" }] }),
      ]),
    );
    test = await makeTestApp({ snmpFactory: fakeSnmpFactory(agents), sshRunner: { run: (...args) => (up ? inner.run(...args) : Promise.reject(new Error("All configured authentication methods failed"))) }, tcpProbe: sshPortProbe });
    const admin = await adminAgent(test);
    const snmp = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: "placeholder-community" } });
    const ssh = await admin.post("/api/credentials").send({ kind: "ssh", name: "Lab SSH", username: "netops", secrets: { secret: "placeholder-ssh-pass" } });
    const network = await admin.post("/api/networks").send({ name: "Pair", targets: "203.0.113.82-83", snmpTimeoutMs: 250, snmpCredentialIds: [snmp.body.credential.id], sshCredentialIds: [ssh.body.credential.id], sshMode: "always" });
    expect(network.status, JSON.stringify(network.body)).toBe(201);
    const scan = async () => {
      await admin.post(`/api/networks/${network.body.network.id}/scan`).send();
      await test!.ctx.discovery.idle();
      const items = (await admin.get("/api/devices")).body.items as { id: number; name: string }[];
      return (await admin.get(`/api/devices/${items.find((item) => item.name.startsWith("sd-ar1"))!.id}`)).body.redundancy;
    };
    const pair = [{ kind: "mlag", mode: "domain rack1", state: "Primary", interface: "Port-Channel999", members: [{ name: "sd-ar2.example.com", state: "Secondary" }] }];
    expect(await scan()).toMatchObject(pair);
    expect(seen.find((call) => call.host === "203.0.113.82")!.commands).toEqual(["show lldp neighbors detail", "show mlag detail", "show mlag interfaces"]);
    up = false;
    expect(await scan()).toMatchObject(pair);
  });
});
