// Network import (#133): networks from a CSV file, or from NetBox's sites and prefixes, previewed first and then
// imported. Documentation addresses, example.com names, placeholder credentials, and a fake NetBox on 127.0.0.1.
import { afterEach, describe, expect, it } from "vitest";
import { csvField, parseCsv } from "../src/networks/csv.js";
import { MAX_IMPORT_ROWS, overlap, parseSchedule } from "../src/networks/import.js";
import { parseTargets } from "../src/discovery/targets.js";
import { startFakeNetbox, type FakeNetbox } from "./fakeNetbox.js";
import { adminAgent, makeTestApp, userAgent, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
let netbox: FakeNetbox | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
  await netbox?.close();
  netbox = undefined;
});

const TOKEN = "0123456789abcdef0123456789abcdef01234567";

type Row = { line: number; name: string; action: string; reason: string; changes: string[]; site: string; hostCount: number; networkId: number | null; netboxSite: { id: number; name: string } | null };

async function setup() {
  test = await makeTestApp();
  const admin = await adminAgent(test);
  const credential = async (body: Record<string, unknown>) => {
    const made = await admin.post("/api/credentials").send(body);
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    return made.body.credential.id as number;
  };
  const v2c = await credential({ kind: "snmp_v2c", name: "Lab v2c", secrets: { secret: "placeholder-community" } });
  const v3 = await credential({ kind: "snmp_v3", name: "Lab v3", username: "nerdpoll", snmpLevel: "authPriv", authProtocol: "sha256", privProtocol: "aes", secrets: { authKey: "placeholder-auth-key", privKey: "placeholder-priv-key" } });
  const ssh = await credential({ kind: "ssh", name: "Lab SSH", username: "nerdpoll", secrets: { secret: "placeholder-ssh-pass" } });
  return { admin, v2c, v3, ssh };
}

type Admin = Awaited<ReturnType<typeof setup>>["admin"];

const preview = async (admin: Admin, csv: string) => admin.post("/api/networks/import/preview").send({ csv });
const rowsOf = (body: { rows: Row[] }) => body.rows.map((row) => [row.line, row.name, row.action, row.reason || row.changes.join("; ")]);

describe("CSV for the network import", () => {
  it("reads quotes, commas and line breaks in quotes, doubled quotes, CRLF, a byte-order mark, and blank lines", () => {
    const text = '\uFEFFname,description,targets\r\nHQ,"Main office, floor 2","192.0.2.0/25\n192.0.2.200"\r\n\r\nLab,"The ""lab"" rack", 198.51.100.0/28 \n';
    expect(parseCsv(text)).toEqual({
      records: [
        { line: 1, fields: ["name", "description", "targets"] },
        { line: 2, fields: ["HQ", "Main office, floor 2", "192.0.2.0/25\n192.0.2.200"] },
        { line: 5, fields: ["Lab", 'The "lab" rack', "198.51.100.0/28"] },
      ],
      error: null,
    });
    expect(parseCsv("name\nHQ")).toEqual({ records: [{ line: 1, fields: ["name"] }, { line: 2, fields: ["HQ"] }], error: null });
    expect(parseCsv('name,targets\nHQ,"192.0.2.0/24\n').error).toBe("Line 2: a quoted field is never closed.");
    expect(parseCsv('name\nH"Q\n').error).toBe("Line 2: a quote in the middle of a field. Put the whole field in quotes, and double each quote inside it.");
    expect(parseCsv('name\n"HQ" x\n').error).toBe("Line 2: text after a closing quote. Double each quote inside a quoted field.");
    expect(csvField('a "b", c')).toBe('"a ""b"", c"');
    expect(csvField("plain")).toBe("plain");
  });

  it("reads a schedule as off, minutes, hours, days, or a name, from 15 minutes to 30 days", () => {
    expect(parseSchedule("")).toEqual({ enabled: false, minutes: null });
    expect(parseSchedule("Off")).toEqual({ enabled: false, minutes: null });
    expect(parseSchedule("90")).toEqual({ enabled: true, minutes: 90 });
    expect(parseSchedule("6h")).toEqual({ enabled: true, minutes: 360 });
    expect(parseSchedule("1 day")).toEqual({ enabled: true, minutes: 1440 });
    expect(parseSchedule("weekly")).toEqual({ enabled: true, minutes: 10080 });
    expect(parseSchedule("5m")).toBe("schedule: Scan at most every 15 minutes, and at least every 30 days.");
    expect(parseSchedule("sometimes")).toMatch(/^schedule: "sometimes" is not a schedule\./);
  });

  it("finds where two networks' targets meet", () => {
    const specs = (text: string) => parseTargets(text).specs;
    expect(overlap(specs("192.0.2.0/24"), specs("192.0.2.130-192.0.2.140"))).toEqual(["192.0.2.0/24", "192.0.2.130-192.0.2.140"]);
    expect(overlap(specs("192.0.2.0/25"), specs("192.0.2.128/25"))).toBeNull();
    expect(overlap(specs("2001:db8::/120"), specs("2001:db8::10"))).toEqual(["2001:db8::/120", "2001:db8::10"]);
    expect(overlap(specs("core.example.com"), specs("CORE.example.com"))).toEqual(["core.example.com", "CORE.example.com"]);
  });
});

describe("importing networks from a CSV file (#133)", () => {
  it("previews each row as new, update, unchanged, or an error with the reason, then imports only the good rows and deletes nothing", async () => {
    const { admin, v2c, v3, ssh } = await setup();
    const existing = await admin.post("/api/networks").send({ name: "Branch", site: "Branch", targets: "198.51.100.0/28", snmpCredentialIds: [v2c] });
    expect(existing.status).toBe(201);
    const kept = await admin.post("/api/networks").send({ name: "Kept", targets: "203.0.113.200", snmpCredentialIds: [v2c] });
    expect(kept.status).toBe(201);
    const csv = [
      "name,site,description,targets,exclusions,snmp_credentials,ssh_credentials,schedule",
      'HQ,HQ,"Main office, all floors","192.0.2.0/25; 192.0.2.200",192.0.2.1,Lab v2c;lab V3,Lab SSH,6h',
      "branch,Branch West,,198.51.100.0/28 198.51.100.20,,Lab v2c,,daily",
      "Kept,,,203.0.113.200,,Lab v2c,,",
      "Edge,Edge,,203.0.113.0/30,,No such credential,,",
      "Edge2,Edge,,203.0.113.300,,Lab v2c,,",
      "Lab SSH net,,,203.0.113.64/29,,Lab SSH,,",
      "Overlap,,,192.0.2.100,,Lab v2c,,",
      "Overlap2,,,198.51.100.5,,Lab v2c,,",
      "hq,,,203.0.113.128/29,,Lab v2c,,",
      "No credentials,,,203.0.113.96/29,,,,",
      "Too many,,,203.0.113.32/29,,Lab v2c,,,extra",
      "Slow,,,203.0.113.48/29,,Lab v2c,,5m",
    ].join("\r\n");
    const shown = await preview(admin, csv);
    expect(shown.status, JSON.stringify(shown.body)).toBe(200);
    expect(rowsOf(shown.body)).toEqual([
      [2, "HQ", "new", ""],
      [3, "branch", "update", "site: \"Branch\" → \"Branch West\"; targets: +198.51.100.20; schedule: off → every 1 d"],
      [4, "Kept", "unchanged", ""],
      [5, "Edge", "error", 'snmp_credentials: No credential is named "No such credential". Add it under Credentials first.'],
      [6, "Edge2", "error", "targets: 203.0.113.300 is not a valid address, range, or CIDR block."],
      [7, "Lab SSH net", "error", 'snmp_credentials: "Lab SSH" is not an SNMP credential.'],
      [8, "Overlap", "error", "targets: 192.0.2.100 overlaps 192.0.2.0/25 of the network HQ."],
      [9, "Overlap2", "error", "targets: 198.51.100.5 overlaps 198.51.100.0/28 of the network Branch."],
      [10, "hq", "error", "name: An earlier row is also named hq."],
      [11, "No credentials", "error", "snmpCredentialIds: Choose at least one SNMP credential, or turn on SSH discovery or gNMI for devices without SNMP."],
      [12, "Too many", "error", "The row has 9 fields; the header has 8. Put a field with a comma in double quotes."],
      [13, "Slow", "error", "schedule: Scan at most every 15 minutes, and at least every 30 days."],
    ]);
    expect(shown.body.counts).toEqual({ new: 1, update: 1, unchanged: 1, skipped: 0, error: 9 });
    expect(shown.body.message).toBe("1 created, 1 updated, 1 unchanged, 9 with errors");
    expect(shown.body.rows[0]).toMatchObject({ site: "HQ", hostCount: 127, networkId: null });
    // A preview changes nothing.
    expect((await admin.get("/api/networks")).body.items.map((item: { name: string }) => item.name)).toEqual(["Branch", "Kept"]);

    const done = await admin.post("/api/networks/import").send({ csv });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.counts).toEqual(shown.body.counts);
    const networks = (await admin.get("/api/networks")).body.items as { id: number; name: string; site: string; description: string; targets: string; exclusions: string; snmpCredentialIds: number[]; sshCredentialIds: number[]; scheduleEnabled: boolean; scheduleMinutes: number }[];
    expect(networks.map((item) => item.name)).toEqual(["Branch", "HQ", "Kept"]);
    expect(networks.find((item) => item.name === "HQ")).toMatchObject({
      site: "HQ",
      description: "Main office, all floors",
      targets: "192.0.2.0/25\n192.0.2.200",
      exclusions: "192.0.2.1",
      snmpCredentialIds: [v2c, v3],
      sshCredentialIds: [ssh],
      scheduleEnabled: true,
      scheduleMinutes: 360,
    });
    // An update keeps the name it had and changes only the columns the file has.
    expect(networks.find((item) => item.name === "Branch")).toMatchObject({ site: "Branch West", targets: "198.51.100.0/28\n198.51.100.20", scheduleEnabled: true, scheduleMinutes: 1440 });
    expect(done.body.rows[1].networkId).toBe(existing.body.network.id);

    const audit = (await admin.get("/api/audit?search=network.import")).body.items as { action: string; target: string; detail: string }[];
    expect(audit[0]).toMatchObject({ action: "network.import", target: "CSV file", detail: "1 created, 1 updated, 1 unchanged, 9 with errors" });

    // The same file again: nothing more to do.
    expect((await preview(admin, csv)).body.counts).toMatchObject({ new: 0, update: 0, unchanged: 3 });
  });

  it("takes back the networks export, by column names in any case, and says which columns it does not read", async () => {
    const { admin, v2c } = await setup();
    await admin.post("/api/networks").send({ name: "HQ", site: "HQ", targets: "192.0.2.0/24\n2001:db8:10::/120", snmpCredentialIds: [v2c], scheduleEnabled: true, scheduleMinutes: 720 });
    const exported = (await admin.get("/api/networks/export.csv")).text;
    const shown = await preview(admin, exported);
    expect(shown.status, JSON.stringify(shown.body)).toBe(200);
    expect(rowsOf(shown.body)).toEqual([[2, "HQ", "unchanged", ""]]);
    expect(shown.body.ignoredColumns).toEqual(expect.arrayContaining(["deviceCount", "lastRunAt", "cryptoAllowed"]));
    expect(shown.body.ignoredColumns).not.toContain("snmpCredentials");

    // A cloud network in the file is not imported.
    const cloud = await preview(admin, "Name,Kind,Targets\nAWS prod,aws,");
    expect(rowsOf(cloud.body)).toEqual([[2, "AWS prod", "error", "kind: Only networks of devices are imported. Add a aws network on the Networks page."]]);
  });

  it("refuses a file without a name column, a bad quote, more than 1,000 rows, more than 1 MB, and anyone but an administrator", async () => {
    const { admin } = await setup();
    expect((await preview(admin, "")).body.error).toBe("csv: The file is empty. Start it with a header line: name, site, description, targets, …");
    expect((await preview(admin, "site,targets\nHQ,192.0.2.0/24")).body.error).toMatch(/^csv: The header has no name column\./);
    expect((await preview(admin, "name,name\nHQ,HQ")).body.error).toBe("csv: The column name is in the header twice.");
    expect((await preview(admin, 'name\n"HQ\n')).body.error).toBe("csv: Line 2: a quoted field is never closed.");
    const many = ["name,targets", ...Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => `N${i},192.0.2.${i % 250}`)].join("\n");
    const tooMany = await preview(admin, many);
    expect(tooMany.status).toBe(413);
    expect(tooMany.body.error).toBe("The file has 1001 rows. Import at most 1000 at a time.");
    const big = await preview(admin, `name,description\nHQ,${"é".repeat(600_000)}`);
    expect(big.status).toBe(413);
    expect(big.body.error).toBe("The file is larger than 1 MB. Split it into smaller files.");
    expect((await admin.post("/api/networks/import/preview").send({ csv: "name", extra: 1 })).status).toBe(400);

    const viewer = await userAgent(test!, admin);
    for (const path of ["/api/networks/import/preview", "/api/networks/import"]) expect((await viewer.agent.post(path).send({ csv: "name\nHQ" })).status).toBe(403);
    for (const path of ["/api/networks/import/netbox/preview", "/api/networks/import/netbox"]) expect((await viewer.agent.post(path).send({ connectionId: 1 })).status).toBe(403);
  });
});

describe("importing networks from NetBox (#133)", () => {
  async function withNetbox() {
    netbox = await startFakeNetbox({ tokens: { [TOKEN]: "write" } });
    const base = await setup();
    const connection = await base.admin.post("/api/netbox").send({ name: "Lab NetBox", url: netbox.url, token: TOKEN, allowHttp: true, syncAfterScans: false });
    expect(connection.status, JSON.stringify(connection.body)).toBe(201);
    const nb = netbox;
    const tag = nb.seed("extras/tags", { name: "Scan", slug: "scan" });
    const hq = nb.seed("dcim/sites", { name: "HQ", slug: "hq", status: "active", description: "Main office", tags: [tag.id] });
    const branch = nb.seed("dcim/sites", { name: "Branch", slug: "branch", status: "active", description: "", tags: [tag.id] });
    const empty = nb.seed("dcim/sites", { name: "Warehouse", slug: "warehouse", status: "active", description: "", tags: [tag.id] });
    const planned = nb.seed("dcim/sites", { name: "New site", slug: "new-site", status: "planned", description: "", tags: [tag.id] });
    const other = nb.seed("dcim/sites", { name: "Untagged", slug: "untagged", status: "active", description: "" });
    const prefix = (fields: Record<string, unknown>) => nb.seed("ipam/prefixes", { status: "active", ...fields });
    prefix({ prefix: "192.0.2.0/25", scope_type: "dcim.site", scope_id: hq.id });
    prefix({ prefix: "192.0.2.128/26", scope_type: "dcim.site", scope_id: hq.id });
    prefix({ prefix: "2001:db8:10::/64", scope_type: "dcim.site", scope_id: hq.id });
    prefix({ prefix: "10.0.0.0/8", status: "container", scope_type: "dcim.site", scope_id: hq.id });
    // An older NetBox gives a prefix its site, not a scope.
    prefix({ prefix: "198.51.100.0/27", site: branch.id });
    prefix({ prefix: "203.0.113.0/28", scope_type: "dcim.site", scope_id: planned.id });
    prefix({ prefix: "203.0.113.64/28", scope_type: "dcim.site", scope_id: other.id });
    return { ...base, connectionId: connection.body.connection.id as number, sites: { hq, branch, empty, other } };
  }

  it("proposes one network per site, its prefixes the targets, imports them with the chosen credentials, and remembers the site", async () => {
    const { admin, connectionId, v2c, sites } = await withNetbox();
    const body = { connectionId, tag: "scan", activeOnly: true, snmpCredentialIds: [v2c], scheduleEnabled: true, scheduleMinutes: 1440 };
    const shown = await admin.post("/api/networks/import/netbox/preview").send(body);
    expect(shown.status, JSON.stringify(shown.body)).toBe(200);
    expect(rowsOf(shown.body)).toEqual([
      [1, "HQ", "new", "Left out 2001:db8:10::/64: 2001:db8:10::/64 is too large. Use /112 or smaller IPv6 blocks."],
      [2, "Branch", "new", ""],
      [3, "Warehouse", "skipped", "NetBox has no prefixes at this site."],
    ]);
    expect(shown.body.rows[0]).toMatchObject({ site: "HQ", hostCount: 126 + 62, netboxSite: { id: sites.hq.id, name: "HQ" } });
    // Read only: NerdPoll asked for sites and prefixes, active and tagged, and wrote nothing.
    const asked = netbox!.requests.filter((request) => request.path.startsWith("/api/dcim/sites/") || request.path.startsWith("/api/ipam/prefixes/"));
    expect(asked.map((request) => [request.method, request.path, request.query.status, request.query.tag])).toEqual([
      ["GET", "/api/dcim/sites/", "active", "scan"],
      ["GET", "/api/ipam/prefixes/", "active", undefined],
    ]);

    const done = await admin.post("/api/networks/import/netbox").send(body);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.message).toBe("2 created, 0 updated, 0 unchanged, 1 skipped");
    const networks = (await admin.get("/api/networks")).body.items as { id: number; name: string; site: string; description: string; targets: string; snmpCredentialIds: number[]; scheduleEnabled: boolean; netboxSite: { connectionId: number; siteId: number } | null }[];
    const hq = networks.find((item) => item.name === "HQ")!;
    expect(hq).toMatchObject({ site: "HQ", description: "Main office", targets: "192.0.2.0/25\n192.0.2.128/26", snmpCredentialIds: [v2c], scheduleEnabled: true, netboxSite: { connectionId, siteId: sites.hq.id } });
    expect((await admin.get("/api/audit?search=network.import")).body.items[0]).toMatchObject({ target: "NetBox Lab NetBox", detail: "2 created, 0 updated, 0 unchanged, 1 skipped" });

    // Renamed in NerdPoll, then NetBox's prefixes change: the next import updates the network it made, by its site.
    const renamed = await admin.put(`/api/networks/${hq.id}`).send({ ...hq, name: "Head office", id: undefined, netboxSite: undefined, deviceCount: undefined, lastRun: undefined, nextRunAt: undefined, lastRunAt: undefined, cryptoAllowed: undefined, cryptoAuthorizedBy: undefined, cryptoAuthorizedAt: undefined, cryptoNextRunAt: undefined, cryptoLastRunAt: undefined, createdAt: undefined, updatedAt: undefined });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    netbox!.seed("ipam/prefixes", { prefix: "192.0.2.224/27", status: "active", scope_type: "dcim.site", scope_id: sites.hq.id });
    const again = await admin.post("/api/networks/import/netbox/preview").send(body);
    expect(rowsOf(again.body)).toEqual([
      [1, "HQ", "update", "targets: +192.0.2.224/27; Left out 2001:db8:10::/64: 2001:db8:10::/64 is too large. Use /112 or smaller IPv6 blocks."],
      [2, "Branch", "unchanged", ""],
      [3, "Warehouse", "skipped", "NetBox has no prefixes at this site."],
    ]);
    expect(again.body.rows[0].networkId).toBe(hq.id);
    await admin.post("/api/networks/import/netbox").send(body);
    const after = (await admin.get(`/api/networks/${hq.id}`)).body.network as { name: string; targets: string };
    expect(after).toMatchObject({ name: "Head office", targets: "192.0.2.0/25\n192.0.2.128/26\n192.0.2.224/27" });
  });

  it("matches a network of the same name, changing only its targets, and reads every site without a tag", async () => {
    const { admin, connectionId, v2c, v3, sites } = await withNetbox();
    const made = await admin.post("/api/networks").send({ name: "branch", site: "Our branch", targets: "198.51.100.0/28", snmpCredentialIds: [v3] });
    expect(made.status).toBe(201);
    const shown = await admin.post("/api/networks/import/netbox/preview").send({ connectionId, activeOnly: false, snmpCredentialIds: [v2c] });
    expect(rowsOf(shown.body).map((row) => row.slice(1, 3))).toEqual([
      ["HQ", "new"],
      ["Branch", "update"],
      ["Warehouse", "skipped"],
      ["New site", "new"],
      ["Untagged", "new"],
    ]);
    // A container prefix of any size is read without activeOnly, and is too large to scan.
    expect(shown.body.rows[0].changes).toContain("Left out 10.0.0.0/8: 10.0.0.0/8 is too large. Use /16 or smaller blocks.");
    expect(shown.body.rows[1].changes).toEqual(["targets: +198.51.100.0/27, −198.51.100.0/28", `remembers NetBox site Branch`]);
    await admin.post("/api/networks/import/netbox").send({ connectionId, activeOnly: false, snmpCredentialIds: [v2c] });
    const branch = (await admin.get(`/api/networks/${made.body.network.id}`)).body.network;
    expect(branch).toMatchObject({ name: "branch", site: "Our branch", targets: "198.51.100.0/27", snmpCredentialIds: [v3], netboxSite: { connectionId, siteId: sites.branch.id } });
  });

  it("says what the NetBox user needs when NetBox refuses, and names a tag NetBox does not have", async () => {
    const { admin, connectionId, v2c } = await withNetbox();
    netbox!.refuseReads("ipam/prefixes");
    const refused = await admin.post("/api/networks/import/netbox/preview").send({ connectionId, snmpCredentialIds: [v2c] });
    expect(refused.status).toBe(502);
    expect(refused.body.error).toBe("NetBox refused to list its sites or prefixes (403). Give the token's NetBox user View on DCIM › Site and IPAM › Prefix, then try again.");
    netbox!.refuseReads(null);
    const tag = await admin.post("/api/networks/import/netbox/preview").send({ connectionId, tag: "nope", snmpCredentialIds: [v2c] });
    expect(tag.status).toBe(400);
    expect(tag.body.error).toBe("tag: NetBox has no tag with the slug nope.");
    expect((await admin.post("/api/networks/import/netbox/preview").send({ connectionId: 9999 })).status).toBe(404);
    expect((await admin.post("/api/networks/import/netbox/preview").send({ connectionId, tag: "bad tag" })).status).toBe(400);
    // Nothing was written to NetBox.
    expect(netbox!.requests.filter((request) => request.method !== "GET")).toEqual([]);
  });
});
