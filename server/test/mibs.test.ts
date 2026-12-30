import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { inflateRawSync } from "node:zlib";
import snmp from "net-snmp";
import { afterEach, describe, expect, it } from "vitest";
import { MibIndex } from "../src/mibs/index.js";
import { MibReadError, readMib } from "../src/mibs/reader.js";
import { companyName } from "../src/mibs/store.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type TestApp } from "./helpers.js";

// Importing and managing vendor MIBs (#286). Every vendor here is made up, under placeholder enterprise numbers.

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

const ROOT = `EXAMPLE-SMI DEFINITIONS ::= BEGIN
IMPORTS
    MODULE-IDENTITY, OBJECT-IDENTITY, enterprises FROM SNMPv2-SMI;

example MODULE-IDENTITY
    LAST-UPDATED "202601010000Z"
    ORGANIZATION "Example Networks, Inc."
    CONTACT-INFO "noc@example.com"
    DESCRIPTION "The root -- with a comment sign, ::= { and END in it."
    ::= { enterprises 99999 }

exampleProducts OBJECT IDENTIFIER ::= { example 1 }

END
`;
const PRODUCTS = `EXAMPLE-PRODUCTS-MIB DEFINITIONS ::= BEGIN
IMPORTS
    OBJECT-IDENTITY FROM SNMPv2-SMI
    InetAddress FROM INET-ADDRESS-MIB   -- only a data type
    exampleProducts FROM EXAMPLE-SMI;

switches OBJECT IDENTIFIER ::= { exampleProducts models(7) }
edgeSwitch48 OBJECT-IDENTITY STATUS current DESCRIPTION "48 ports." ::= { switches 48 }
edgeSwitch24 OBJECT IDENTIFIER ::= { switches 24 }
END
`;
const newer = (source: string, date = "202606010000Z") => source.replace("202601010000Z", date);
const DEVICE = "1.3.6.1.4.1.99999.1.7.48";

const lineOf = (source: string): number | null => {
  try {
    readMib(source);
  } catch (error) {
    if (error instanceof MibReadError) return error.line;
    throw error;
  }
  throw new Error("It was read.");
};

describe("the MIB reader", () => {
  it("gives every number net-snmp's parser gives, for the built-in modules and a made-up vendor's", () => {
    const folder = join(dirname(createRequire(import.meta.url).resolve("net-snmp")), "lib", "mibs");
    const made = mkdtempSync(join(tmpdir(), "nerdpoll-mibs-"));
    const store = snmp.createModuleStore();
    const quiet = console.log;
    console.log = () => undefined;
    try {
      writeFileSync(join(made, "a.mib"), ROOT);
      writeFileSync(join(made, "b.mib"), PRODUCTS.replace(/^.*INET-ADDRESS-MIB.*\n/m, ""));
      for (const file of [join(folder, "IANAifType-MIB.mib"), join(folder, "IF-MIB.mib"), join(made, "a.mib"), join(made, "b.mib")]) store.loadFromFile(file);
    } finally {
      console.log = quiet;
      rmSync(made, { recursive: true });
    }
    const index = new MibIndex([...readdirSync(folder).map((file) => readFileSync(join(folder, file), "utf8")), PRODUCTS, ROOT].flatMap(readMib));
    let compared = 0;
    for (const name of store.getModuleNames(true)) {
      for (const entry of Object.values(store.getModule(name) as Record<string, { OID?: string; ObjectName?: string }>)) {
        if (!entry?.OID || !entry.ObjectName) continue;
        expect(index.oidOf(name, entry.ObjectName), `${name}::${entry.ObjectName}`).toBe(entry.OID);
        compared += 1;
      }
    }
    expect(compared).toBeGreaterThan(580);
  });

  it("reads what vendors write: numbers in names, no ; after the imports, old macros, and several modules", () => {
    const modules = readMib(`-- A-MIB DEFINITIONS ::= BEGIN
      FIRST-MIB { iso org(3) 99 } DEFINITIONS IMPLICIT TAGS ::= BEGIN
      IMPORTS a, b FROM SECOND-MIB c FROM THIRD-MIB
      long OBJECT IDENTIFIER ::= { iso org(3) dod(6) internet(1) private(4) enterprises(1) 99998 }
      plain OBJECT IDENTIFIER ::= {1 3 6}
      Type ::= SEQUENCE { one INTEGER, two OBJECT IDENTIFIER }
      size OBJECT-TYPE--no space
        SYNTAX INTEGER { up(1), down(2) } ACCESS read-only STATUS mandatory DEFVAL { up } ::= { long 1 }
      trap TRAP-TYPE ENTERPRISE long ::= 6
      broken OBJECT IDENTIFIER ::= { long x }
      END
      SECOND-MIB DEFINITIONS ::= BEGIN a OBJECT IDENTIFIER ::= { long2 1 } END`);
    expect(modules.map((module) => module.name)).toEqual(["FIRST-MIB", "SECOND-MIB"]);
    expect([...modules[0]!.imports]).toEqual([["SECOND-MIB", ["a", "b"]], ["THIRD-MIB", ["c"]]]);
    const index = new MibIndex(modules);
    expect(["long", "plain", "size", "trap", "broken"].map((name) => index.oidOf("FIRST-MIB", name))).toEqual(["1.3.6.1.4.1.99998", "1.3.6", "1.3.6.1.4.1.99998.1", null, null]);
    // Its parent is in no module it names: no other file would help.
    expect(index.missing(modules[1]!)).toEqual([]);
  });

  it("says what is wrong with a file, and on which line", () => {
    expect(() => readMib("hello world")).toThrow(/No MIB module found/);
    expect(() => readMib("PK\x03\x04\0")).toThrow(/not a text file/);
    expect(() => readMib(ROOT.replace(/END\s*$/, ""))).toThrow(/EXAMPLE-SMI has no END, so the file may be cut off/);
    expect(lineOf(ROOT.replace(/END\s*$/, ""))).toBe(12);
    expect(lineOf(ROOT.replace('sign, ::= { and END in it."', "sign"))).toBe(9);
    expect(() => readMib(ROOT.replace('in it."', "in it."))).toThrow(/quoted text/);
    expect(() => readMib(ROOT + ROOT)).toThrow(/defines EXAMPLE-SMI twice/);
  });

  it("takes a time that grows with the length only, and stops at loops", () => {
    const started = performance.now();
    for (const text of ["\n", "--", "IMPORTS ", "{ ", '"" ', "a OBJECT-TYPE ", "a OBJECT IDENTIFIER ::= { ", "x MACRO ", "DEFINITIONS ", "a FROM B ", "END "]) {
      for (const source of [text.repeat(150_000), `X-MIB DEFINITIONS ::= BEGIN ${text.repeat(150_000)}`]) {
        try {
          readMib(source);
        } catch (error) {
          expect(error).toBeInstanceOf(MibReadError);
        }
      }
    }
    const chain = Array.from({ length: 50_000 }, (_, at) => `n${at + 1} OBJECT IDENTIFIER ::= { n${at} 1 }`).join("\n");
    const deep = readMib(`DEEP-MIB DEFINITIONS ::= BEGIN n0 OBJECT IDENTIFIER ::= { enterprises 99999 }\n${chain}\nloop OBJECT IDENTIFIER ::= { pool 1 } pool OBJECT IDENTIFIER ::= { loop 1 }\nEND`);
    const index = new MibIndex(deep);
    expect(index.oidOf("DEEP-MIB", "n2")).toBe("1.3.6.1.4.1.99999.1.1");
    expect([index.oidOf("DEEP-MIB", "n50000"), index.oidOf("DEEP-MIB", "loop")]).toEqual([null, null]);
    // Two modules that each take the name from the other.
    const circle = new MibIndex(readMib("A-MIB DEFINITIONS ::= BEGIN IMPORTS x FROM B-MIB; y OBJECT IDENTIFIER ::= { x 1 } END B-MIB DEFINITIONS ::= BEGIN IMPORTS x FROM A-MIB; END"));
    expect(circle.oidOf("A-MIB", "y")).toBeNull();
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it("shortens a company's name as people say it", () => {
    expect(["Example Networks, Inc.", "Example Co., Ltd.", "Example GmbH", " Example\n  Systems ", "Inc."].map(companyName)).toEqual(["Example Networks", "Example", "Example", "Example Systems", "Inc"]);
  });
});

/** A download, as it is. */
function bytes(answer: unknown, done: (error: Error | null, body: Buffer) => void): void {
  const res = answer as NodeJS.ReadableStream;
  const parts: Buffer[] = [];
  res.on("data", (part: Buffer) => parts.push(Buffer.from(part)));
  res.on("end", () => done(null, Buffer.concat(parts)));
}

describe("importing MIBs", () => {
  const file = (fileName: string, source: string) => ({ fileName, source });

  it("takes files in any order, with one that waits for another, and says what would happen first", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const files = [
      file("products.my", PRODUCTS),
      file("readme.txt", "hello world"),
      file("cut.mib", ROOT.replace(/END\s*$/, "")),
      file("SNMPv2-SMI.txt", "SNMPv2-SMI DEFINITIONS ::= BEGIN END"),
    ];
    const check = await admin.post("/api/mibs/check").send({ files });
    expect(check.status).toBe(200);
    expect(check.body.items).toMatchObject([
      // The data type it takes from INET-ADDRESS-MIB is no name, so it is not missed.
      { status: "new", modules: ["EXAMPLE-PRODUCTS-MIB"], objects: 3, missing: [{ module: "EXAMPLE-SMI", names: 3 }] },
      { status: "unreadable", error: expect.stringContaining("No MIB module found") },
      { status: "unreadable", error: expect.stringContaining("has no END"), line: 12 },
      { status: "builtIn" },
    ]);
    expect((await admin.post("/api/mibs/check").send({ files: [files[0], file("smi.my", ROOT)] })).body.items.map((item: { missing: unknown[] }) => item.missing)).toEqual([[], []]);
    expect((await admin.get("/api/mibs")).body.items, "a check stores nothing").toEqual([]);

    expect((await admin.post("/api/mibs/import").send({ files: [files[0]] })).status).toBe(201);
    let listed = (await admin.get("/api/mibs")).body.items;
    expect(listed).toMatchObject([{ moduleName: "EXAMPLE-PRODUCTS-MIB", loaded: true, missing: [{ module: "EXAMPLE-SMI", names: 3 }] }]);
    expect((await admin.get(`/api/mibs/translate?oid=${DEVICE}`)).body.name).toBe("SNMPv2-SMI::enterprises.99999.1.7.48");

    // It completes when the other arrives.
    expect((await admin.post("/api/mibs/import").send({ files: [file("smi.my", ROOT)] })).status).toBe(201);
    listed = (await admin.get("/api/mibs")).body.items;
    expect(listed).toMatchObject([
      { moduleName: "EXAMPLE-PRODUCTS-MIB", vendor: "Example Networks", enterprise: 99999, missing: [], objectCount: 3 },
      { moduleName: "EXAMPLE-SMI", vendor: "Example Networks", lastUpdated: "2026-01-01T00:00", size: Buffer.byteLength(ROOT) },
    ]);
    expect((await admin.get(`/api/mibs/translate?oid=${DEVICE}`)).body.name).toBe("EXAMPLE-PRODUCTS-MIB::edgeSwitch48");
    expect((await admin.get("/api/mibs/translate?name=edgeSwitch24")).body.oid).toBe("1.3.6.1.4.1.99999.1.7.24");
  });

  it("stores all files or none, and never one module twice", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    for (const [files, error] of [
      [[file("smi.my", ROOT), file("bad.my", "nothing")], /^bad\.my: No MIB module/],
      [[file("smi.my", ROOT), file("copy.my", newer(ROOT))], /copy\.my and smi\.my both define EXAMPLE-SMI/],
      [[file("smi.my", ROOT), file("if.my", "IF-MIB DEFINITIONS ::= BEGIN END")], /IF-MIB is built in/],
    ] as const) {
      const answer = await admin.post("/api/mibs/import").send({ files });
      expect(answer.status).toBeGreaterThanOrEqual(400);
      expect(answer.body.error).toMatch(error);
    }
    expect((await admin.get("/api/mibs")).body.items).toEqual([]);
    for (const name of ["__proto__.mib", "../../etc/x"]) expect((await admin.post("/api/mibs").send(file(name, ROOT.replaceAll("EXAMPLE-SMI", name.startsWith("_") ? "A-MIB" : "B-MIB")))).status).toBe(201);
    expect(Object.keys(Object.prototype)).toEqual([]);
  });

  it("replaces a MIB in one step, and keeps the old one when the new one cannot be read", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const first = await admin.post("/api/mibs").send(file("smi.my", ROOT));
    expect(first.status).toBe(201);
    await admin.post("/api/mibs").send(file("products.my", PRODUCTS));
    const again = await admin.post("/api/mibs").send(file("smi.my", newer(ROOT)));
    expect([again.status, again.body.error]).toEqual([409, expect.stringContaining("EXAMPLE-SMI is already imported")]);

    const verdict = async (source: string) => (await admin.post("/api/mibs/check").send({ files: [file("smi.my", source)] })).body.items[0];
    expect(await verdict(ROOT)).toMatchObject({ status: "same" });
    expect(await verdict(newer(ROOT))).toMatchObject({ status: "newer", replaces: [{ id: first.body.mib.id, moduleName: "EXAMPLE-SMI", lastUpdated: "2026-01-01T00:00", objects: 2 }] });
    expect(await verdict(newer(ROOT, "9901010000Z"))).toMatchObject({ status: "older", lastUpdated: "1999-01-01T00:00" });
    expect(await verdict(ROOT.replace("noc@", "help@"))).toMatchObject({ status: "changed" });

    expect((await admin.post("/api/mibs").send({ ...file("cut.my", newer(ROOT).replace(/END\s*$/, "")), replace: true })).status).toBe(400);
    expect((await admin.get(`/api/mibs/${first.body.mib.id}/source`)).text).toBe(ROOT);
    // While another MIB builds on it, too.
    const done = await admin.post("/api/mibs").send({ ...file("smi-2.my", newer(ROOT)), replace: true });
    expect(done.body.mib).toMatchObject({ id: first.body.mib.id, fileName: "smi-2.my", lastUpdated: "2026-06-01T00:00" });
    expect((await admin.get("/api/mibs")).body.items).toMatchObject([{ missing: [] }, { moduleName: "EXAMPLE-SMI" }]);
    expect((await admin.get("/api/audit?search=mib.import")).body.items[0].detail).toContain("replaced");
  });

  it("deletes several at once, and says before what that takes away", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const { items } = (await admin.post("/api/mibs/import").send({ files: [file("p.my", PRODUCTS), file("s.my", ROOT)] })).body;
    const [products, root] = items as { id: number }[];
    const impact = await admin.post("/api/mibs/impact").send({ ids: [root!.id] });
    expect(impact.body).toEqual({ modules: ["EXAMPLE-SMI"], devices: [], dependents: [{ moduleName: "EXAMPLE-PRODUCTS-MIB", missing: [{ module: "EXAMPLE-SMI", names: 3 }] }] });
    expect((await admin.post("/api/mibs/delete").send({ ids: [root!.id, 9999] })).status).toBe(404);
    expect((await admin.get("/api/mibs")).body.items).toHaveLength(2);
    // The one that builds on it stays.
    expect((await admin.delete(`/api/mibs/${root!.id}`)).status).toBe(200);
    expect((await admin.get("/api/mibs")).body.items).toMatchObject([{ id: products!.id, missing: [{ module: "EXAMPLE-SMI" }] }]);
    const again = (await admin.post("/api/mibs").send(file("s.my", ROOT))).body.mib;
    expect((await admin.post("/api/mibs/delete").send({ ids: [again.id, products!.id] })).body.deleted).toEqual(["EXAMPLE-PRODUCTS-MIB", "EXAMPLE-SMI"]);
    expect((await admin.get("/api/mibs")).body.items).toEqual([]);
  });

  it("gives the files back as a .zip", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    expect((await admin.get("/api/mibs/archive")).status).toBe(404);
    const { items } = (await admin.post("/api/mibs/import").send({ files: [file("p.my", PRODUCTS), file("../s.my", ROOT)] })).body;
    const all = (await admin.get("/api/mibs/archive").buffer(true).parse(bytes)).body as Buffer;
    expect(all.readUInt16LE(all.length - 12), "files in it").toBe(2);
    const nameLength = all.readUInt16LE(26);
    expect(all.subarray(30, 30 + nameLength).toString()).toBe("EXAMPLE-PRODUCTS-MIB.mib");
    expect(inflateRawSync(all.subarray(30 + nameLength, 30 + nameLength + all.readUInt32LE(18))).toString()).toBe(PRODUCTS);
    const one = (await admin.get(`/api/mibs/archive?ids=${items[1].id}`).buffer(true).parse(bytes)).body as Buffer;
    expect(one.readUInt16LE(one.length - 12)).toBe(1);
    expect((await admin.get("/api/mibs/archive?ids=1;2")).status).toBe(400);
  });

  it("takes files up to 8 MB, and from no viewer", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const large = (bytes: number) => ROOT.replace("noc@example.com", "\n".repeat(bytes - ROOT.length));
    expect((await admin.post("/api/mibs").send(file("a.mib", large(5 * 1024 * 1024)))).status).toBe(201);
    expect((await admin.post("/api/mibs").send(file("a.mib", "x".repeat(8 * 1024 * 1024 + 1)))).status).toBe(400);
    expect((await admin.post("/api/mibs").send(file("a.mib", "x".repeat(13 * 1024 * 1024)))).status).toBe(413);
    const { agent } = await userAgent(test, admin);
    for (const [path, body] of [["", file("t.mib", ROOT)], ["/check", { files: [file("t.mib", ROOT)] }], ["/import", { files: [file("t.mib", ROOT)] }], ["/impact", { ids: [1] }], ["/delete", { ids: [1] }]] as const) {
      expect((await agent.post(`/api/mibs${path}`).send(body)).status, path).toBe(403);
    }
    expect((await agent.put("/api/mibs/vendors/99999").send({ name: "x" })).status).toBe(403);
    expect((await agent.get("/api/mibs")).status).toBe(200);
  });
});

describe("devices named by MIBs", () => {
  const agents = {
    "192.0.2.1": syntheticDevice({ sysName: "edge1", sysDescr: "Edge switch", sysObjectId: DEVICE, interfaces: [] }),
    "192.0.2.2": syntheticDevice({ sysName: "edge2", sysDescr: "Edge switch", sysObjectId: "1.3.6.1.4.1.99999.1.7.99", interfaces: [] }),
  };
  const scan = async (admin: Awaited<ReturnType<typeof adminAgent>>, id: number) => {
    const run = await admin.post(`/api/networks/${id}/scan`);
    expect(run.status).toBe(202);
    await test!.ctx.discovery.idle();
  };

  it("get their vendor and model at once, are found by them, and lose them with the MIB", async () => {
    test = await makeTestApp({ snmpFactory: fakeSnmpFactory(agents) });
    const admin = await adminAgent(test);
    const credential = await admin.post("/api/credentials").send({ name: "ro", kind: "snmp_v2c", secrets: { secret: agents["192.0.2.1"].community } });
    const network = await admin.post("/api/networks").send({ name: "Lab", targets: "192.0.2.1-192.0.2.2", snmpCredentialIds: [credential.body.credential.id] });
    await scan(admin, network.body.network.id);
    const devices = async (query = "") => ((await admin.get(`/api/devices?sort=name${query}`)).body.items as Record<string, string>[]).map((item) => [item.name, item.vendor, item.model, item.productName]);
    expect(await devices()).toEqual([["edge1", "Enterprise 99999", "", ""], ["edge2", "Enterprise 99999", "", ""]]);

    const products = await admin.post("/api/mibs").send({ fileName: "p.my", source: PRODUCTS });
    expect(products.body.devices, "its names wait for the other file").toEqual([]);
    const root = await admin.post("/api/mibs").send({ fileName: "s.my", source: ROOT });
    expect(root.body.devices).toHaveLength(2);
    const named = [["edge1", "Example Networks", "", "edgeSwitch48"], ["edge2", "Example Networks", "", ""]];
    expect(await devices()).toEqual(named);
    expect(await devices("&search=edgeswitch48")).toEqual([named[0]]);
    expect(await devices("&vendor=Example%20Networks")).toEqual(named);
    expect((await admin.get("/api/devices?sort=model&dir=desc")).body.items[0].name).toBe("edge1");
    expect((await admin.get(`/api/topology?networkIds=${network.body.network.id}`)).body.devices.find((item: { name: string }) => item.name === "edge1").model).toBe("edgeSwitch48");
    expect((await admin.get("/api/mibs")).body.items.map((item: { devices: number }) => item.devices)).toEqual([1, 2]);

    // The next scan reads the same.
    await scan(admin, network.body.network.id);
    expect(await devices()).toEqual(named);
    expect((await admin.get("/api/changes")).body.items.filter((item: { summary?: string }) => /Enterprise/.test(JSON.stringify(item)))).toEqual([]);

    // A person's own name for the vendor, and back.
    expect((await admin.get("/api/mibs/vendors")).body.items.find((item: { enterprise: number }) => item.enterprise === 99999)).toEqual({ enterprise: 99999, vendor: "Example Networks", module: "EXAMPLE-SMI", given: "Example Networks", oid: "1.3.6.1.4.1.99999" });
    expect((await admin.put("/api/mibs/vendors/99999").send({ name: "Example" })).body).toMatchObject({ vendor: { name: "Example" }, devices: [expect.any(Number), expect.any(Number)] });
    expect((await devices()).map((item) => item[1])).toEqual(["Example", "Example"]);
    expect((await admin.put("/api/mibs/vendors/9").send({ name: "Other" })).status).toBe(409);
    expect((await admin.put("/api/mibs/vendors/99998").send({ name: "Other" })).status).toBe(404);
    await admin.put("/api/mibs/vendors/99999").send({ name: "" });
    expect(await devices()).toEqual(named);

    const impact = await admin.post("/api/mibs/impact").send({ ids: [root.body.mib.id] });
    expect(impact.body.devices.map((item: { name: string }) => item.name)).toEqual(["edge1", "edge2"]);
    await admin.delete(`/api/mibs/${root.body.mib.id}`);
    expect(await devices()).toEqual([["edge1", "Enterprise 99999", "", ""], ["edge2", "Enterprise 99999", "", ""]]);
  });

  it("keep what NerdPoll or the device says itself", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    // A known vendor's number, the number of an agent's software, and tables and modules, which are no products.
    const source = `KNOWN-MIB DEFINITIONS ::= BEGIN IMPORTS enterprises FROM SNMPv2-SMI;
      cisco OBJECT IDENTIFIER ::= { enterprises 9 } model OBJECT IDENTIFIER ::= { cisco 1 }
      value OBJECT-TYPE SYNTAX INTEGER ::= { cisco 2 } linux OBJECT IDENTIFIER ::= { enterprises 8072 3 2 10 } END`;
    expect((await admin.post("/api/mibs").send({ fileName: "k.mib", source })).body.mib).toMatchObject({ vendor: "Cisco" });
    const { mibs } = test.ctx;
    expect(["9", "9.1", "9.2", "8072.3.2.10"].map((end) => mibs.namesOf(`1.3.6.1.4.1.${end}`))).toEqual([
      { product: "", vendor: "" },
      { product: "KNOWN-MIB::model", vendor: "" },
      { product: "", vendor: "" },
      { product: "", vendor: "" },
    ]);
    expect(mibs.vendorNames()).toEqual([]);
  });
});
