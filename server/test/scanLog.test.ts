import { afterEach, describe, expect, it } from "vitest";
import { DISCOVERY_LOG, isProblem, MAX_LINE, ScanLog } from "../src/scans/logLines.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type TestApp } from "./helpers.js";

/** Scan logs line by line (#109). */

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

const LEAF = syntheticDevice({
  sysName: "leaf1.example.com",
  sysObjectId: "1.3.6.1.4.1.30065.1.3011.7048.427.3648",
  sysDescr: "Arista Networks EOS version 4.30.1F running on an Arista Networks DCS-7050SX3-48YC8",
  interfaces: [{ ifIndex: 1, name: "Management1", ip: "192.0.2.41" }],
});

async function scanned() {
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory({ "192.0.2.41": LEAF }) });
  const admin = await adminAgent(test);
  const credential = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: LEAF.community } });
  const network = await admin.post("/api/networks").send({ name: "Leaves", targets: "192.0.2.40-42", snmpCredentialIds: [credential.body.credential.id], snmpTimeoutMs: 250 });
  const started = await admin.post(`/api/networks/${network.body.network.id}/scan`).send();
  await test.ctx.discovery.idle();
  return { admin, runId: started.body.run.id as number, networkId: network.body.network.id as number };
}

describe("the line store", () => {
  it("keeps a scan's first lines and its newest, and counts the lines between", async () => {
    test = await makeTestApp();
    const { runId } = await scanned();
    const log = new ScanLog(test.ctx.db, DISCOVERY_LOG, { head: 5, tail: 3 });
    const before = log.page(runId, {}, 0, 1000).lines;
    log.append(runId, Array.from({ length: 20 }, (_, index) => `line ${index + 1}`));
    const page = log.page(runId, {}, 0, 1000);
    // The scan's own lines fill the head; of the 20 added, the newest 3 are kept.
    expect(page.lines).toBe(Math.min(before, 5) + 3);
    expect(page.items.slice(-3).map((line) => line.text)).toEqual(["line 18", "line 19", "line 20"]);
    expect(page.dropped).toBe(before + 20 - page.lines);
    const numbers = page.items.map((line) => line.n);
    expect(numbers).toEqual(numbers.toSorted((a, b) => a - b));
    const text = [...log.text(runId)].join("");
    expect(text).toContain(`[${page.dropped} lines not kept: a scan keeps its first 5 lines and its newest 3]`);
    expect(text.trimEnd().split("\n").at(-1)).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z line 20$/);
  });

  it("marks lines that report a problem, and cuts a line that is too long", () => {
    expect(isProblem("192.0.2.9: answered SNMP, then stopped answering while NerdPoll read ifDescr.")).toBe(true);
    expect(isProblem("Lab: authentication failed.")).toBe(true);
    expect(isProblem("192.0.2.9:22: connect timed out.")).toBe(true);
    expect(isProblem("192.0.2.9: The device presented a different SSH host key than the one stored.")).toBe(true);
    expect(isProblem("192.0.2.41: leaf1.example.com, Arista Networks, 1 interface.")).toBe(false);
    expect(isProblem("Done: 3 addresses, 1 device answered.")).toBe(false);
    expect(MAX_LINE).toBe(2000);
  });
});

describe("GET /api/scans/:id/log", () => {
  it("pages, searches, keeps problems only, gives the newest page, and downloads every line", async () => {
    const { admin, runId } = await scanned();
    test!.ctx.scans.appendLog(runId, [...Array.from({ length: 150 }, (_, index) => `192.0.2.${index}: noted.`), "198.51.100.7: Lab: authentication failed."]);
    const { agent: viewer } = await userAgent(test!, admin);

    const first = (await viewer.get(`/api/scans/${runId}/log`)).body;
    expect(first).toMatchObject({ page: 1, pageSize: 100, dropped: 0 });
    expect(first.items).toHaveLength(100);
    expect(first.items[0]).toMatchObject({ n: 1, problem: false });
    expect(first.items[0].at).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(first.total).toBe(first.lines);
    expect(first.total).toBeGreaterThan(151);

    const last = (await viewer.get(`/api/scans/${runId}/log?last=true&pageSize=50`)).body;
    expect(last.page).toBe(Math.ceil(first.total / 50));
    expect(last.items.at(-1)).toMatchObject({ n: first.total, text: "198.51.100.7: Lab: authentication failed.", problem: true });

    const searched = (await viewer.get(`/api/scans/${runId}/log?q=192.0.2.14`)).body;
    // 192.0.2.14, and 140 to 149.
    expect(searched.total).toBe(11);
    expect(searched.lines).toBe(first.lines);
    const problems = (await viewer.get(`/api/scans/${runId}/log?problems=true`)).body;
    expect(problems.items.map((line: { text: string }) => line.text)).toContain("198.51.100.7: Lab: authentication failed.");
    expect(problems.items.every((line: { problem: boolean }) => line.problem)).toBe(true);
    expect((await viewer.get(`/api/scans/${runId}/log?pageSize=1000`)).status).toBe(400);
    expect((await viewer.get(`/api/scans/${runId}/log?tail=1`)).status).toBe(400);
    expect((await viewer.get("/api/scans/9999/log")).status).toBe(404);

    // The run's own answer keeps its log: the newest lines.
    const run = (await viewer.get(`/api/scans/${runId}`)).body;
    expect(run.log).toMatch(/\d\d:\d\d:\d\d 198\.51\.100\.7: Lab: authentication failed\.\n$/);

    const file = await viewer.get(`/api/scans/${runId}/log.txt`).buffer(true).parse((res, done) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (text += chunk));
      res.on("end", () => done(null, text));
    });
    expect(file.status).toBe(200);
    expect(file.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(file.headers["content-disposition"]).toBe(`attachment; filename="nerdpoll-scan-${runId}.log"`);
    const lines = (file.body as string).trimEnd().split("\n");
    expect(lines).toHaveLength(first.total);
    expect(lines.at(-1)).toMatch(/Z 198\.51\.100\.7: Lab: authentication failed\.$/);
    expect((await viewer.get("/api/scans/9999/log.txt")).status).toBe(404);
  });

  it("reads a scan from before line-by-line logs from its text column, and its lines go with the scan", async () => {
    const { runId, networkId, admin } = await scanned();
    const db = test!.ctx.db;
    db.run("INSERT INTO scan_runs (id, network_id, trigger, requested_by, status, log, created_at) VALUES (900, ?, 'manual', 'admin', 'completed', ?, '2025-03-01T09:00:00.000Z')", [
      networkId,
      "[earlier lines trimmed]\n09:00:01 Scanning 2 addresses.\n09:00:03 192.0.2.9: Lab: authentication failed.\n",
    ]);
    const old = (await admin.get("/api/scans/900/log")).body;
    expect(old).toMatchObject({ total: 3, lines: 3, dropped: 0 });
    expect(old.items).toEqual([
      { n: 1, at: "2025-03-01T09:00:00.000Z", text: "[earlier lines trimmed]", problem: false },
      { n: 2, at: "2025-03-01T09:00:01.000Z", text: "Scanning 2 addresses.", problem: false },
      { n: 3, at: "2025-03-01T09:00:03.000Z", text: "192.0.2.9: Lab: authentication failed.", problem: true },
    ]);
    expect((await admin.get("/api/scans/900/log?problems=true")).body.total).toBe(1);
    expect((await admin.get("/api/scans/900")).body.log).toBe("09:00:00 [earlier lines trimmed]\n09:00:01 Scanning 2 addresses.\n09:00:03 192.0.2.9: Lab: authentication failed.\n");
    // Never rewritten on read.
    expect(db.get<{ log: string }>("SELECT log FROM scan_runs WHERE id = 900")?.log).toContain("Scanning 2 addresses.");

    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM scan_log_lines WHERE run_id = ?", [runId])?.n).toBeGreaterThan(0);
    db.run("DELETE FROM scan_runs WHERE id = ?", [runId]);
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM scan_log_lines WHERE run_id = ?", [runId])?.n).toBe(0);
  });
});

describe("GET /api/crypto/scans/:id/log", () => {
  it("pages, searches, and downloads a crypto scan's log", async () => {
    const { admin, networkId } = await scanned();
    const crypto = test!.ctx.crypto;
    const scan = crypto.createScan(networkId, "devices", "admin");
    crypto.appendLog(scan.id, ["Crypto scan of 1 address on 61 TCP ports.", "192.0.2.41:443 HTTPS: TLS. TLS 1.3.", "192.0.2.41:22 SSH: connect timed out."]);
    const { agent: viewer } = await userAgent(test!, admin);
    const page = (await viewer.get(`/api/crypto/scans/${scan.id}/log?pageSize=10`)).body;
    expect(page).toMatchObject({ total: 3, lines: 3, page: 1, pageSize: 10 });
    expect(page.items.map((line: { text: string; problem: boolean }) => [line.text, line.problem])).toEqual([
      ["Crypto scan of 1 address on 61 TCP ports.", false],
      ["192.0.2.41:443 HTTPS: TLS. TLS 1.3.", false],
      ["192.0.2.41:22 SSH: connect timed out.", true],
    ]);
    expect((await viewer.get(`/api/crypto/scans/${scan.id}/log?q=https`)).body.total).toBe(1);
    expect((await viewer.get(`/api/crypto/scans/${scan.id}`)).body.log).toMatch(/SSH: connect timed out\.\n$/);
    const file = await viewer.get(`/api/crypto/scans/${scan.id}/log.txt`);
    expect(file.status).toBe(200);
    expect(file.headers["content-disposition"]).toBe(`attachment; filename="nerdpoll-crypto-scan-${scan.id}.log"`);
    expect(file.text.trimEnd().split("\n")).toHaveLength(3);
    expect((await viewer.get("/api/crypto/scans/9999/log")).status).toBe(404);
    expect((await viewer.get("/api/crypto/scans/9999/log.txt")).status).toBe(404);
  });
});
