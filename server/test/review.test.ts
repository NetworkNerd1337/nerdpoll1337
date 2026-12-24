// Bugs found in the user review (#115): unknown query fields refused, crypto
// exports audited, and a bad key file named as the file.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadMasterKey } from "../src/security/secretBox.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

describe("unknown query fields", () => {
  it("refuses a mistyped filter instead of listing everything", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const viewer = (await userAgent(test, admin)).agent;
    for (const [path, field] of [
      ["/api/devices?networkid=3", "networkid"],
      ["/api/devices/export.csv?networkid=3", "networkid"],
      ["/api/scans?network=3", "network"],
      ["/api/mibs/translate?oid=1.3.6.1&nmae=x", "nmae"],
    ] as const) {
      const res = await viewer.get(path);
      expect(res.status, path).toBe(400);
      expect(res.body.error, path).toBe(`${field}: Unknown field. Check its spelling: fields are case-sensitive.`);
    }
    const audit = await admin.get("/api/audit?serach=x");
    expect(audit.status).toBe(400);
    expect(audit.body.details.fields).toEqual([{ field: "serach", message: "Unknown field. Check its spelling: fields are case-sensitive." }]);
    // The right spelling still works.
    expect((await viewer.get("/api/devices?networkId=3")).status).toBe(200);
    expect((await admin.get("/api/audit?search=x")).status).toBe(200);
  });
});

describe("crypto exports", () => {
  it("records each in the audit log with what it held", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const viewer = (await userAgent(test, admin)).agent;
    for (const path of ["/api/crypto/cbom", "/api/crypto/endpoints.csv", "/api/crypto/certificates.csv", "/api/crypto/findings.csv"]) {
      expect((await viewer.get(path)).status, path).toBe(200);
    }
    const audit = await admin.get("/api/audit?search=crypto.export");
    const details = (audit.body.items as { action: string; detail: string; username: string }[]).filter((item) => item.action === "crypto.export");
    expect(details.map((item) => item.detail).sort()).toEqual(["CBOM 1.7, 0 networks", "certificates, 0 rows", "endpoints, 0 rows", "findings, 0 rows"]);
    expect(new Set(details.map((item) => item.username))).toEqual(new Set(["viewer"]));
  });
});

describe("a bad secret key", () => {
  it("names the key file when the file is bad, and the variable when the variable is", () => {
    const dir = mkdtempSync(join(tmpdir(), "nerdpoll-key-"));
    try {
      writeFileSync(join(dir, "secret.key"), "too short\n");
      expect(() => loadMasterKey(dir, undefined)).toThrow("secret.key in the data folder must be 32 bytes, written as 64 hex characters or base64. Make one with: openssl rand -hex 32");
      expect(() => loadMasterKey(dir, "also too short")).toThrow("NERDPOLL_SECRET_KEY must be 32 bytes, written as 64 hex characters or base64. Make one with: openssl rand -hex 32");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("a UPS found by an earlier version", () => {
  it("becomes power at its next scan, unless someone set its role", async () => {
    const ups = syntheticDevice({
      community: "placeholder-community",
      sysName: "ups1.example.com",
      sysObjectId: "1.3.6.1.4.1.318.1.3.27",
      sysDescr: "APC Web/SNMP Management Card (MB:v4.1.0 PF:v6.9.6 PN:apc_hw05_aos_696.bin)",
      interfaces: [{ ifIndex: 1, name: "eth0", ip: "192.0.2.250" }],
    });
    test = await makeTestApp({ snmpFactory: fakeSnmpFactory({ "192.0.2.250": ups }) });
    const admin = await adminAgent(test);
    const snmp = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: "placeholder-community" } });
    const created = await admin.post("/api/networks").send({ name: "Rack", targets: "192.0.2.250", snmpCredentialIds: [snmp.body.credential.id], snmpTimeoutMs: 250 });
    const scan = async () => {
      await admin.post(`/api/networks/${created.body.network.id}/scan`).send();
      await test!.ctx.discovery.idle();
      const list = await admin.get("/api/devices");
      return list.body.items[0] as { id: number; role: string; vendor: string; platform: string };
    };
    const first = await scan();
    expect(first).toMatchObject({ role: "power", vendor: "APC (Schneider Electric)", platform: "APC NMC" });

    // As stored before #115: sysServices made it a router.
    test.ctx.db.run("UPDATE devices SET role = 'router' WHERE id = ?", [first.id]);
    expect((await scan()).role).toBe("power");

    // A role set by hand stays.
    expect((await admin.patch(`/api/devices/${first.id}`).send({ role: "ups" })).status).toBe(200);
    expect((await scan()).role).toBe("ups");
  });
});
