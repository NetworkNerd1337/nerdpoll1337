// A device's redundancy and a controller's access points on its page (#295, #296), and the routing protocols' names (#297).
import { describe, expect, it } from "vitest";
import { matchingAccessPoints } from "../src/components/AccessPointsCard";
import { roleText, unknownMember } from "../src/components/RedundancyCard";
import { peerProtocol } from "../src/lib/format";
import { mapModel } from "../src/lib/mapLayout";
import type { AccessPoint } from "../src/lib/types";

const accessPoint = (fields: Partial<AccessPoint>): AccessPoint => ({ mac: "02:00:5e:00:61:10", ethernetMac: "", name: "", model: "", serial: "", ip: "", osVersion: "", location: "", status: "up", ...fields });

describe("redundancy", () => {
  it("says the role, with the protocol's own word when it adds something", () => {
    expect(roleText({ role: "active", state: "Active" })).toBe("Active");
    expect(roleText({ role: "standby", state: "Backup" })).toBe("Standby (Backup)");
    expect(roleText({ role: "", state: "non-functional" })).toBe("non-functional");
    expect(roleText({ role: "", state: "" })).toBe("Unknown");
  });

  it("does not guess a peer the firewall does not name", () => {
    expect(unknownMember({ kind: "ha", others: [{ name: "", serial: "", address: "", state: "passive" }] })).toBe("The firewall does not say which device its peer is, only its state: passive.");
    expect(unknownMember({ kind: "ha", others: [] })).toBe("The firewall does not say which device its peer is.");
    expect(unknownMember({ kind: "hsrp", others: [] })).toBe("No other member seen");
  });

  it("goes on the map with its device", () => {
    const device = { id: 1, networkId: 1, name: "fw-a", role: "firewall", site: "", status: "up", polledVia: "snmp", staleSince: null };
    const { nodes } = mapModel({ networks: [], devices: [{ ...device, redundancy: "HA active" }, { ...device, id: 2 }], links: [], leftOutStale: 0 });
    expect(nodes.map((node) => node.redundancy)).toEqual(["HA active", ""]);
  });
});

it("finds an access point by its name, serial number, or address", () => {
  const items = [accessPoint({ name: "ap-lobby", serial: "LAB0061AP01" }), accessPoint({ name: "ap-attic", ip: "192.0.2.162", mac: "02:00:5e:00:61:20" })];
  const names = (filter: string) => matchingAccessPoints(items, filter).map((item) => item.name);
  expect(names("")).toEqual(["ap-lobby", "ap-attic"]);
  expect(names(" LOBBY ")).toEqual(["ap-lobby"]);
  expect(names("ap01")).toEqual(["ap-lobby"]);
  expect(names("192.0.2.162")).toEqual(["ap-attic"]);
  expect(names("61:20")).toEqual(["ap-attic"]);
});

it("names EIGRP and IS-IS as they are spoken of", () => {
  expect(peerProtocol({ protocol: "eigrp", remoteAddress: "192.0.2.1" })).toBe("EIGRP");
  expect(peerProtocol({ protocol: "isis", remoteAddress: "" })).toBe("IS-IS");
});
