import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { modelNamed } from "../src/mibs/models.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, type TestApp } from "./helpers.js";

/** Models named by sysObjectID without an imported MIB (#291). */

const E = "1.3.6.1.4.1";
const NEXUS = `${E}.9.12.3.1.3.2193`;
const CATALYST = `${E}.9.1.2440`;
const NXOS = "Cisco NX-OS(tm) n9000, Software (n9000-dk9), Version 9.3(5), RELEASE SOFTWARE";
const XE = "Cisco IOS Software [Cupertino], Catalyst L3 Switch Software (CAT9K_IOSXE), Version 17.9.4a, RELEASE SOFTWARE (fc3)";

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

describe("the list of models", () => {
  it.each([
    [NEXUS, "N9K-C93180YC-FX3"],
    [`${E}.9.12.3.1.3.1084`, "N5K-C5548UP"],
    [`${E}.9.12.3.1.3.612`, "N7K-C7010"],
    [`${E}.9.12.3.1.3.1692`, "N3K-C3132QX-OE"],
    [CATALYST, "C9300-48P"],
    [`${E}.9.1.2494`, "Catalyst 9300 stack"],
    [`${E}.9.1.1641`, "Catalyst 3850-48P"],
    [`${E}.9.1.2068`, "ISR4331"],
    [`${E}.2636.1.1.1.4.63.7`, "EX4300-48P"],
    [`${E}.2636.1.1.1.2.144`, "MX204"],
    [`${E}.47196.4.1.1.1.100`, "JL658A 6300M 24SFP+/4SFP56"],
    [`${E}.14823.1.1.32`, "7210"],
    [`${E}.12356.101.1.1000`, "FortiGate-100F"],
    [`${E}.25461.2.3.54`, "PA-440"],
    [`${E}.1916.2.349`, "5520-24T"],
    // Only the exact number, and nothing guessed from one near it.
    [`${NEXUS}.1`, ""],
    [`${E}.9.12.3.1.3`, ""],
    [`${E}.8072.3.2.10`, ""],
    ["", ""],
  ])("%s is %s", (oid, model) => {
    expect(modelNamed(oid)).toBe(model);
    if (oid) expect(modelNamed(`.${oid}`)).toBe(model);
  });

  it("has one name for each number, in a form every output takes", () => {
    const source = readFileSync(new URL("../src/mibs/models.ts", import.meta.url), "utf8");
    const lists = [...source.matchAll(/^ {2}"([\d.]+)": `\n([^`]+)`,$/gm)];
    expect(lists).toHaveLength(12);
    for (const [, under, text] of lists) {
      const lines = text!.trim().split("\n");
      expect(lines.filter((line) => !/^\d+(?:\.\d+)* [\w+][\w +./()-]{0,59}$/.test(line)), under).toEqual([]);
      expect(new Set(lines.map((line) => line.split(" ")[0])).size, under).toBe(lines.length);
    }
  });
});

describe("devices that report no model", () => {
  const agents = {
    "192.0.2.1": syntheticDevice({ sysName: "nx1", sysDescr: NXOS, sysObjectId: NEXUS, interfaces: [] }),
    "192.0.2.2": syntheticDevice({ sysName: "cat1", sysDescr: XE, sysObjectId: CATALYST, interfaces: [] }),
    "192.0.2.3": syntheticDevice({ sysName: "cat2", sysDescr: XE, sysObjectId: CATALYST, model: "C9300-48P-A", interfaces: [] }),
    "192.0.2.4": syntheticDevice({ sysName: "new1", sysDescr: XE, sysObjectId: `${E}.9.1.999999`, interfaces: [] }),
  };
  const MIB = `NEWER-PRODUCTS-MIB DEFINITIONS ::= BEGIN IMPORTS enterprises FROM SNMPv2-SMI;
    exProducts OBJECT IDENTIFIER ::= { enterprises 9 1 }
    itsOwnNameForC9300 OBJECT IDENTIFIER ::= { exProducts 2440 } brandNewSwitch OBJECT IDENTIFIER ::= { exProducts 999999 } END`;

  async function scanned() {
    test = await makeTestApp({ snmpFactory: fakeSnmpFactory(agents) });
    const admin = await adminAgent(test);
    const credential = await admin.post("/api/credentials").send({ name: "ro", kind: "snmp_v2c", secrets: { secret: agents["192.0.2.1"].community } });
    const network = await admin.post("/api/networks").send({ name: "Lab", targets: "192.0.2.1-192.0.2.4", snmpCredentialIds: [credential.body.credential.id] });
    expect((await admin.post(`/api/networks/${network.body.network.id}/scan`)).status).toBe(202);
    await test.ctx.discovery.idle();
    const devices = async (query = "") =>
      ((await admin.get(`/api/devices?sort=name${query}`)).body.items as Record<string, string>[]).map((item) => [item.name, item.model || item.productName, item.sysObjectName]);
    return { admin, devices };
  }

  it("get it after a scan, are found by it, and keep it when a MIB has another name", async () => {
    const { admin, devices } = await scanned();
    const before = [["cat1", "C9300-48P", ""], ["cat2", "C9300-48P-A", ""], ["new1", "", ""], ["nx1", "N9K-C93180YC-FX3", ""]];
    expect(await devices()).toEqual(before);
    expect(await devices("&search=93180yc")).toEqual([before[3]]);
    expect((await admin.get("/api/devices?search=nx1")).body.items[0]).toMatchObject({ platform: "Cisco NX-OS", model: "", productName: "N9K-C93180YC-FX3" });

    // A MIB names what the list does not have.
    const imported = await admin.post("/api/mibs").send({ fileName: "newer.my", source: MIB });
    expect(imported.body.devices).toHaveLength(1);
    const after = before.map((row) => (row[0] === "new1" ? ["new1", "brandNewSwitch", "NEWER-PRODUCTS-MIB::brandNewSwitch"] : row));
    expect(await devices()).toEqual(after);
    expect((await admin.get("/api/mibs")).body.items[0].devices).toBe(1);
    const impact = await admin.post("/api/mibs/impact").send({ ids: [imported.body.mib.id] });
    expect(impact.body.devices.map((item: { name: string }) => item.name)).toEqual(["new1"]);
    await admin.delete(`/api/mibs/${imported.body.mib.id}`);
    expect(await devices()).toEqual(before);
  });

  it("get it at the start when an earlier version stored them", async () => {
    const { devices } = await scanned();
    const { ctx } = test!;
    ctx.db.run("UPDATE devices SET sys_object_name = ''");
    expect(await devices("&search=nx1")).toEqual([["nx1", "", ""]]);
    // What index.ts does at every start.
    ctx.devices.nameByMibs((oid) => ctx.mibs.namesOf(oid), new Map());
    expect(await devices("&search=nx1")).toEqual([["nx1", "N9K-C93180YC-FX3", ""]]);
  });
});
