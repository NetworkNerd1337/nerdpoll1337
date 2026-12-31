import { describe, expect, it } from "vitest";
import { matchingVirtualMachines } from "../src/components/VirtualMachinesCard";
import type { VirtualMachine } from "../src/lib/types";

const machine = (name: string, fields: Partial<VirtualMachine> = {}): VirtualMachine => ({ id: `proxmox:1:${name}`, name, kind: "vm", status: "up", guestOs: "Linux", hostName: "", deviceId: null, interfaces: [], ...fields });
const ITEMS = [
  machine("web-01", { hostName: "web-01.example.com", interfaces: [{ name: "net0", mac: "02:00:5e:00:97:21", ips: ["198.51.100.45"], network: "VM Network", vlan: 210 }] }),
  machine("db-01", { guestOs: "Windows 11 or Server 2022" }),
];
const names = (filter: string) => matchingVirtualMachines(ITEMS, filter).map((item) => item.name);

describe("the filter of a host's virtual machines (#308)", () => {
  it("looks in everything the card shows, and takes a MAC address in any form", () => {
    expect(names(" ")).toEqual(["web-01", "db-01"]);
    expect(names("windows")).toEqual(["db-01"]);
    for (const filter of ["198.51.100.45", "vm network", "VLAN 210", "02-00-5E-00-97-21", "0200.5e00.9721", "web-01.example"]) expect(names(filter)).toEqual(["web-01"]);
    expect(names("nothing")).toEqual([]);
  });
});
