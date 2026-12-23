import { describe, expect, it } from "vitest";
import { comparePlan, macKey, parseIp, parsePrefix, planSummary, readPlanDocument, vrfKey, type PlanDocument, type PlanFacts, type PlanRow } from "../src/consumers/nerdgramPlans.js";

let rowId = 0;
const row = (cells: Record<string, string>): PlanRow => ({ id: `r${(rowId += 1)}`, ...cells });

const facts = (partial: Partial<PlanFacts>): PlanFacts => ({
  devices: [
    { id: 1, name: "core1.example.com" },
    { id: 2, name: "access1.example.com" },
    { id: 3, name: "fw1.example.com" },
  ],
  interfaces: [],
  vlans: [],
  endpoints: [],
  ...partial,
});

const plan = (partial: Partial<PlanDocument>): PlanDocument => ({ name: "HQ", subnets: [], vlans: [], hosts: [], ...partial });

describe("addresses and prefixes (#130)", () => {
  it("reads IPv4 and IPv6 in every written form, and refuses the rest", () => {
    expect(parseIp("192.0.2.1")).toEqual({ family: 4, value: 0xc0000201n });
    expect(parseIp("2001:db8::1")).toEqual({ family: 6, value: 0x20010db8000000000000000000000001n });
    expect(parseIp("2001:DB8:0:0:0:0:0:1")).toEqual(parseIp("2001:db8::1"));
    expect(parseIp("::ffff:192.0.2.1")).toEqual({ family: 6, value: 0xffffc0000201n });
    expect(parseIp("fe80::1%eth0")?.family).toBe(6);
    for (const bad of ["192.0.2.256", "192.0.2", "2001:db8::1::2", "2001:db8:g::1", "example.com", "", "1:2:3:4:5:6:7:8:9"]) expect(parseIp(bad)).toBeNull();
    expect(parsePrefix("192.0.2.77/24")).toMatchObject({ family: 4, value: 0xc0000200n, length: 24 });
    expect(parsePrefix("2001:db8:10::/48")).toMatchObject({ family: 6, length: 48 });
    expect(parsePrefix("192.0.2.0/33")).toBeNull();
    expect(parsePrefix("192.0.2.0")).toBeNull();
  });

  it("reads VRFs, MACs, and NerdGram's plan document as NerdGram writes them", () => {
    expect(vrfKey(" Default ")).toBe("");
    expect(vrfKey("GLOBAL")).toBe("");
    expect(vrfKey("Guest")).toBe("guest");
    expect(macKey("02-00-00-AA-00-01")).toBe("02:00:00:aa:00:01");
    expect(macKey("0200.00aa.0001")).toBe("02:00:00:aa:00:01");
    expect(macKey("02:00")).toBe("");
    expect(readPlanDocument({ name: "HQ", subnets: [{ id: "s1", prefix: "192.0.2.0/24", extra: 5 }], vlans: "no", hosts: [null] })).toEqual({
      name: "HQ",
      subnets: [{ id: "s1", prefix: "192.0.2.0/24" }],
      vlans: [],
      hosts: [],
    });
    expect(readPlanDocument({ kind: "something else" })).toBeNull();
    expect(readPlanDocument(null)).toBeNull();
  });
});

describe("a plan compared with what is in use (#130)", () => {
  it("finds every kind of difference, in IPv4 and IPv6, per VRF", () => {
    const users = row({ prefix: "192.0.2.0/25", name: "Users", vlan: "10", vrf: "", gateway: "192.0.2.1", status: "Active" });
    const voice = row({ prefix: "192.0.2.128/26", name: "Voice", vrf: "", gateway: "192.0.2.129", status: "Active" });
    const guest = row({ prefix: "198.51.100.0/24", name: "Guest", vrf: "Guest", gateway: "198.51.100.1", status: "Active" });
    const loopbacks = row({ prefix: "203.0.113.0/27", name: "Loopbacks", purpose: "Loopbacks", status: "Active" });
    const v6 = row({ prefix: "2001:db8:10::/64", name: "Users v6", gateway: "2001:db8:10::1", status: "Active" });
    const servers = row({ prefix: "203.0.113.64/27", name: "Servers", status: "Active" });
    const later = row({ prefix: "203.0.113.96/27", name: "Next year", status: "Planned" });
    const vlans = [row({ vlanId: "10", name: "USERS", status: "Active" }), row({ vlanId: "20", name: "VOICE", status: "Active" }), row({ vlanId: "30", name: "CAMERAS", status: "Active" }), row({ vlanId: "40", name: "LATER", status: "Reserved" })];
    const hosts = [
      row({ address: "192.0.2.10", hostname: "printer", device: "access1", interface: "Vlan10", status: "Active" }),
      row({ address: "192.0.2.20", hostname: "nas", mac: "02:00:00:aa:00:99", status: "Active" }),
      row({ address: "192.0.2.30", hostname: "gone", status: "Active" }),
      row({ address: "192.0.2.40", hostname: "spare", status: "Planned" }),
    ];
    const result = comparePlan(
      plan({ subnets: [users, voice, guest, loopbacks, v6, servers, later], vlans, hosts }),
      facts({
        interfaces: [
          // As planned: the gateway on the SVI.
          { deviceId: 1, name: "Vlan10", vrf: "", addresses: [{ address: "192.0.2.1", prefix: 25 }, { address: "2001:db8:10::1", prefix: 64 }] },
          // A /24 where the plan has a /26, on an SVI that is not the gateway.
          { deviceId: 1, name: "Vlan20", vrf: "", addresses: [{ address: "192.0.2.130", prefix: 24 }] },
          // In the Guest VRF's subnet, but in the global table.
          { deviceId: 3, name: "ge-0/0/2", vrf: "default", addresses: [{ address: "198.51.100.5", prefix: 24 }] },
          // A loopback carved from the Loopbacks pool, and a host route: both as planned.
          { deviceId: 1, name: "Loopback0", vrf: "", addresses: [{ address: "203.0.113.1", prefix: 32 }] },
          { deviceId: 3, name: "lo0.0", vrf: "", addresses: [{ address: "203.0.113.2", prefix: 30 }] },
          // Not planned at all, and link-local, which is never compared.
          { deviceId: 3, name: "ge-0/0/3", vrf: "", addresses: [{ address: "192.0.2.200", prefix: 30 }, { address: "fe80::1", prefix: 64 }, { address: "169.254.0.1", prefix: 16 }] },
          // The printer's address, on another device; and core1's gateway again on the firewall.
          { deviceId: 3, name: "ge-0/0/4", vrf: "", addresses: [{ address: "192.0.2.10", prefix: 25 }] },
          { deviceId: 3, name: "ge-0/0/5", vrf: "", addresses: [{ address: "192.0.2.1", prefix: 25 }] },
        ],
        vlans: [
          { deviceId: 2, id: 1, name: "default" },
          { deviceId: 2, id: 10, name: "users" },
          { deviceId: 2, id: 20, name: "PHONES" },
          { deviceId: 2, id: 99, name: "ROGUE" },
          { deviceId: 1, id: 99, name: "ROGUE" },
          { deviceId: 2, id: 1002, name: "fddi-default" },
        ],
        endpoints: [{ deviceId: 2, interface: "GigabitEthernet1/0/5", mac: "02:00:00:aa:00:01", ips: ["192.0.2.20"] }],
      }),
    );
    expect(result.findings.map((finding) => [finding.kind, finding.message])).toEqual([
      ["no-subnet", "fw1.example.com ge-0/0/3: 192.0.2.200/30 is in no subnet of the plan in the global table."],
      ["vrf", "fw1.example.com ge-0/0/2: 198.51.100.5/24 is in the global table, but the plan puts 198.51.100.0/24 in VRF Guest."],
      ["prefix-length", "core1.example.com Vlan20: 192.0.2.130/24 is a /24, but the plan subnet 192.0.2.128/26 is a /26."],
      ["gateway", "The plan's gateway 192.0.2.129 of 192.0.2.128/26 is on no interface NerdPoll found, though the subnet is in use."],
      ["gateway", "core1.example.com Vlan20: 192.0.2.130 is not the gateway of 192.0.2.128/26. The plan's gateway is 192.0.2.129."],
      ["duplicate", "192.0.2.1 is on both core1.example.com Vlan10 and fw1.example.com ge-0/0/5 in the global table."],
      ["host", "192.0.2.20 is planned with MAC 02:00:00:aa:00:99 but was seen with 02:00:00:aa:00:01 on access1.example.com GigabitEthernet1/0/5."],
      ["host", "192.0.2.10 is planned on access1 but is on fw1.example.com ge-0/0/4."],
      ["vlan-missing", "VLAN 99 (ROGUE) is on access1.example.com but is not in the plan."],
      ["vlan-name", "VLAN 20 is named PHONES on access1.example.com and VOICE in the plan."],
      ["unseen", "VLAN 30 (CAMERAS) is Active in the plan, but no switch NerdPoll read has it."],
      ["unseen", "192.0.2.30 (gone) is Active in the plan, but NerdPoll did not see it."],
      // The Guest subnet's one address is in the global table, so nothing is in it in VRF Guest.
      ["unseen", "198.51.100.0/24 (Guest) is Active in the plan, but no address NerdPoll found is in it."],
      ["unseen", "203.0.113.64/27 (Servers) is Active in the plan, but no address NerdPoll found is in it."],
    ]);
    // Each finding names its NerdPoll device and the plan row, for the device page and NerdGram.
    expect(result.findings[2]).toMatchObject({ deviceId: 1, device: "core1.example.com", interface: "Vlan20", address: "192.0.2.130/24", table: "subnets", rowId: voice.id });
    expect(result.findings[1]!.rowId).toBe(guest.id);
    expect(result).toMatchObject({ addresses: 9, vlans: 5, differences: 10, unseen: 4, more: 0 });
    // As planned: the gateway SVI and its IPv6 address, both loopbacks, the printer's and the gateway's addresses on fw1, and VLAN 10.
    // VLAN 20's name differs, and VLANs 1 and 1002 are defaults: none of them counts.
    expect(result.matched).toBe(7);
    expect(planSummary(result)).toBe("9 addresses and 5 VLANs compared, 10 differences, 4 planned but not seen");
  });

  it("reports nothing for a network as planned, and nothing NerdPoll could not see", () => {
    const result = comparePlan(
      plan({
        subnets: [row({ prefix: "2001:db8:20::/64", vrf: "Blue", gateway: "2001:db8:20::1", status: "Active" })],
        vlans: [row({ vlanId: "10", name: "USERS", status: "Active" }), row({ vlanId: "50", name: "FUTURE", status: "Active" })],
        hosts: [row({ address: "2001:db8:20::50", hostname: "server", status: "Active" }), row({ address: "2001:db8:20::1", device: "core1", status: "Active" })],
      }),
      // A router only: no VLAN table and no endpoints, so planned VLANs and plain hosts are not reported as unseen.
      facts({ interfaces: [{ deviceId: 1, name: "irb.20", vrf: "blue", addresses: [{ address: "2001:db8:20::1", prefix: 64 }] }] }),
    );
    expect(result.findings).toEqual([]);
    expect(result).toMatchObject({ addresses: 1, vlans: 0, matched: 1, differences: 0, unseen: 0 });
    expect(planSummary(result)).toBe("1 address and 0 VLANs compared, no differences");
  });

  it("keeps the first 500 findings and counts the rest", () => {
    const interfaces = Array.from({ length: 620 }, (_, index) => ({ deviceId: 1, name: `Gi1/0/${index}`, vrf: "", addresses: [{ address: `198.51.100.${index % 250}`, prefix: 32 }] }));
    const result = comparePlan(plan({}), facts({ interfaces: interfaces.map((item, index) => ({ ...item, vrf: `v${Math.floor(index / 250)}` })) }));
    expect(result.findings).toHaveLength(500);
    expect(result.more).toBe(120);
    expect(result.differences).toBe(620);
  });
});
