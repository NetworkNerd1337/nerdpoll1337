// Search configurations, and configuration rules (#275): by masked text only, with a device without a backup never
// counted as following a rule, and a webhook only for a device that stopped following one. Synthetic configurations.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { judge, lineMatcher, linesOf, sectionsOf } from "../src/configs/lines.js";
import { holdsSecret } from "../src/configs/rules.js";
import { searchConfigs } from "../src/configs/search.js";
import { ConfigTexts } from "../src/configs/texts.js";
import type { WebhookBatch } from "../src/webhooks/events.js";
import { adminAgent, apiToken, makeTestApp, userAgent, type TestApp } from "./helpers.js";
import { connect, data } from "./mcpClient.js";

type Body = Record<string, any>;
const NOW = "2026-12-30T00:00:00.000Z";
const SECRET = "LABSECRETcommunity";

const config = (name: string, { ntp = "192.0.2.1", vty = [" access-class MGMT in", " transport input ssh"], extra = [] as string[] } = {}) =>
  [`hostname ${name}`, "!", `snmp-server community ${SECRET} RO`, `ntp server ${ntp}`, "!", "line con 0", " logging synchronous", "line vty 0 4", ...vty, "line vty 5 15", " access-class MGMT in", " transport input ssh", ...extra, "end", ""].join("\n");

describe("matching lines", () => {
  const search = (pattern: string, line: string) => lineMatcher(pattern, "search")(line);
  const rule = (pattern: string, line: string) => lineMatcher(pattern, "rule")(line);

  it("finds text anywhere in a line for a search, in any case, with * for any characters", () => {
    expect(search("NTP server", " ntp  server 192.0.2.1")).toBe(true);
    expect(search("ntp*2.1", "ntp server 192.0.2.1 prefer")).toBe(true);
    expect(search("2.1*ntp", "ntp server 192.0.2.1")).toBe(false);
    // Every other sign is itself: there are no regular expressions.
    expect(search("ntp.server", "ntp server")).toBe(false);
    expect(search("(a+)+$", "x (a+)+$ y")).toBe(true);
  });

  it("wants a rule's line from its first word to its last", () => {
    expect(rule("ntp server 192.0.2.1", " NTP server   192.0.2.1 ")).toBe(true);
    expect(rule("ntp server 192.0.2.1", "ntp server 192.0.2.10")).toBe(false);
    expect(rule("ntp server 192.0.2.1", "no ntp server 192.0.2.1")).toBe(false);
    expect(rule("ntp server 192.0.2.1*", "ntp server 192.0.2.1 prefer")).toBe(true);
    expect(rule("*server*2.1", "ntp server 192.0.2.1")).toBe(true);
    // No character counts for two parts.
    expect(rule("aba*aba", "ababa")).toBe(false);
    expect(rule("a*bc*c", "abc")).toBe(false);
  });

  it("takes a line made to be slow in no time", () => {
    const started = performance.now();
    expect(rule(`${"a*".repeat(100)}b`, "a".repeat(20_000))).toBe(false);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("ends a section at the next line that is not indented under it", () => {
    const lines = linesOf(config("a"));
    expect(sectionsOf(lines, lineMatcher("line vty *", "rule"))).toEqual([{ heading: 8, from: 9, to: 10 }, { heading: 11, from: 12, to: 13 }]);
    // FortiOS nests, and a section inside another is one of its own.
    const forti = ["config system ntp", "    set type custom", "    config ntpserver", "        edit 1", "            set server 192.0.2.1", "        next", "    end", "end", "config x"];
    expect(sectionsOf(forti, lineMatcher("config system ntp", "rule"))).toEqual([{ heading: 1, from: 2, to: 7 }]);
    expect(sectionsOf(forti, lineMatcher("config ntpserver", "rule"))).toEqual([{ heading: 3, from: 4, to: 6 }]);
  });

  it("judges each section by itself, and says when there is none", () => {
    const vty = { must: ["access-class * in"], mustNot: ["transport input telnet*"], section: "line vty *" };
    expect(judge(linesOf(config("a")), vty)).toEqual({ status: "follows", problems: [], more: 0 });
    expect(judge(linesOf(config("a", { vty: [" transport input telnet ssh"] })), vty)).toEqual({
      status: "breaks",
      problems: [
        { kind: "missing", pattern: "access-class * in", section: 8, line: null },
        { kind: "present", pattern: "transport input telnet*", section: 8, line: 9 },
      ],
      more: 0,
    });
    expect(judge(["hostname a"], vty).status).toBe("nothing");
    expect(judge(Array.from({ length: 30 }, () => "bad"), { must: [], mustNot: ["bad"], section: "" })).toMatchObject({ status: "breaks", more: 10 });
  });

  it("knows a secret typed into a rule, and takes * in its place", () => {
    for (const line of [`snmp-server community ${SECRET} RO`, "enable secret 9 $9$LABSECRETenable", "username netops secret LABSECRETnetops", "set system root-authentication encrypted-password \"$6$LABSECRETroot\""]) expect(holdsSecret(line), line).toBe(true);
    for (const line of ["snmp-server community * RO", "snmp-server community *", "enable secret 9 *", "ntp server 192.0.2.1", "username * privilege 15 *", 'set snmp community "*" authorization read-only', "no ip http server"]) expect(holdsSecret(line), line).toBe(false);
    expect(holdsSecret(" key LABSECRETtacacs", "tacacs server ISE")).toBe(true);
    expect(holdsSecret(" key *", "tacacs server *")).toBe(false);
  });
});

describe("the page", () => {
  let test: TestApp;
  let admin: Awaited<ReturnType<typeof adminAgent>>;
  let viewer: typeof admin;
  let hq: number;
  let branch: number;
  const ids: Record<string, number> = {};
  const get = async (path: string, agent = viewer) => {
    const answer = await agent.get(path);
    expect(answer.status, `${path}: ${JSON.stringify(answer.body)}`).toBe(200);
    return answer.body as Body;
  };
  const backup = (name: string, text: string) => test.ctx.configs.record(ids[name]!, null, "show running-config", text, 10);
  const device = (networkId: number, name: string, ip: string, fields: { site?: string; vendor?: string; role?: string } = {}) =>
    (ids[name] = Number(test.ctx.db.run("INSERT INTO devices (network_id, management_ip, sys_name, site, vendor, role, first_seen_at, last_seen_at, last_polled_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", [networkId, ip, `${name}.example.com`, fields.site ?? "", fields.vendor ?? "Cisco", fields.role ?? "switch", NOW, NOW, NOW]).lastInsertRowid));
  const names = (body: Body) => body.items.map((item: Body) => item.device.name.split(".")[0] as string);
  const make = async (body: object) => {
    const answer = await admin.post("/api/configs/rules").send(body);
    expect(answer.status, JSON.stringify(answer.body)).toBe(201);
    return answer.body.rule as Body;
  };
  const counts = async (id: number) => ((await viewer.get("/api/configs/rules")).body as Body).items.find((item: Body) => item.id === id).counts as Body;
  const scanned = async (network: number) => {
    test.ctx.configRules.afterScan({ id: 7, network_id: network, status: "completed" });
    await test.ctx.configRules.settled();
  };

  beforeAll(async () => {
    test = await makeTestApp({});
    admin = await adminAgent(test);
    viewer = (await userAgent(test, admin)).agent;
    const network = (name: string, kind = "devices") => Number(test.ctx.db.run("INSERT INTO networks (name, kind, targets, created_at, updated_at) VALUES (?, ?, '192.0.2.1', ?, ?)", [name, kind, NOW, NOW]).lastInsertRowid);
    hq = network("HQ");
    branch = network("Branch");
    device(hq, "sw1", "192.0.2.1", { site: "West" });
    device(hq, "sw2", "192.0.2.2");
    device(hq, "ups1", "192.0.2.3", { vendor: "APC" });
    device(branch, "br1", "198.51.100.1", { role: "router" });
    // A cloud has no configuration to back up: it is never counted.
    device(network("Cloud", "aws"), "vpc1", "203.0.113.1");
    backup("sw1", config("sw1"));
    backup("sw2", config("sw2", { ntp: "192.0.2.99" }));
    backup("br1", config("br1", { vty: [" transport input telnet"], extra: ["ip http server"] }));
  }, 30_000);
  afterAll(async () => {
    await test.close();
  });

  it("finds the devices with a line, with its number, and those without it, and says who has no backup", async () => {
    const found = (await viewer.get("/api/configs/search?text=NTP server *2.1")).body as Body;
    expect(found).toMatchObject({ total: 2, lines: 2, searched: 3, withoutBackup: 1, notSearched: 0 });
    expect(found.items[1]).toMatchObject({ device: { name: "sw1.example.com", networkName: "HQ", site: "West" }, lines: [{ line: 4, text: "ntp server 192.0.2.1" }], count: 1 });
    const without = await get("/api/configs/search?text=ntp server 192.0.2.1&without=true");
    // ups1 has no backup, so nothing is said of it.
    expect(names(without)).toEqual(["sw2"]);
    expect(without.withoutBackup).toBe(1);
    expect(names(await get("/api/configs/search?text=hostname&site=West"))).toEqual(["sw1"]);
    expect(names(await get(`/api/configs/search?text=hostname&networkId=${branch}`))).toEqual(["br1"]);
    expect(names(await get("/api/configs/search?text=hostname&role=router"))).toEqual(["br1"]);
    // Only the newest backup counts.
    expect((await get("/api/configs/search?text=transport input ssh")).items.map((item: Body) => item.count)).toEqual([1, 2, 2]);
    for (const text of ["", "a", "**", "* a"]) expect((await viewer.get("/api/configs/search").query({ text })).status, text).toBe(400);
  });

  it("finds no secret, in the page or the export", async () => {
    for (const text of [SECRET, SECRET.slice(0, 9), `community ${SECRET}`]) expect(await get(`/api/configs/search?text=${text}`)).toMatchObject({ total: 0, searched: 3 });
    const masked = await get("/api/configs/search?text=snmp-server community");
    expect(masked.items[0].lines[0].text).toBe("snmp-server community <masked> RO");
    const csv = (await viewer.get("/api/configs/search/export.csv?text=community")).text;
    expect(csv.trimEnd().split("\r\n")).toHaveLength(4);
    expect(csv).not.toContain("LABSECRET");
    expect((await admin.get("/api/audit?search=config.search_export")).body.items[0]).toMatchObject({ target: "", detail: "3 rows" });
  });

  it("stops at its time and goes on from there, and lets other work have its turn", async () => {
    const texts = new ConfigTexts(test.ctx.configs);
    const cut = await searchConfigs(test.ctx.db, texts, { text: "hostname", without: false }, { budgetMs: -1 });
    expect(cut).toMatchObject({ searched: 0, notSearched: 3, withoutBackup: 1 });
    let turns = 0;
    const other = setInterval(() => (turns += 1), 0);
    let asked = 0;
    const left = await searchConfigs(test.ctx.db, texts, { text: "hostname", without: false }, { stopped: () => (asked += 1) > 2 });
    clearInterval(other);
    expect(left).toMatchObject({ searched: 2, notSearched: 1 });
    // A cache too small for two still answers right.
    const small = new ConfigTexts(test.ctx.configs, 1);
    for (let round = 0; round < 2; round += 1) expect((await searchConfigs(test.ctx.db, small, { text: "hostname", without: false })).lines).toBe(3);
  });

  it("checks a new rule at once, and counts who follows it, who breaks it and why, and who was not checked", async () => {
    const notify = vi.spyOn(test.ctx.webhooks, "notify");
    const ntp = await make({ name: "Our NTP server", must: ["ntp server 192.0.2.1"] });
    expect(await counts(ntp.id)).toEqual({ follows: 2, breaks: 1, accepted: 0, nothing: 0, unchecked: 1 });
    const broken = (await viewer.get(`/api/configs/rules/results?ruleId=${ntp.id}`)).body as Body;
    expect(names(broken)).toEqual(["sw2"]);
    expect(broken.items[0]).toMatchObject({ rule: { name: "Our NTP server" }, status: "breaks", problems: [{ kind: "missing", pattern: "ntp server 192.0.2.1", line: null }], accepted: null });
    expect(names(await get(`/api/configs/rules/results?ruleId=${ntp.id}&status=unchecked`))).toEqual(["ups1"]);
    // A new rule tells nobody of what was so before it.
    expect(notify).not.toHaveBeenCalled();

    const vty = await make({ name: "Terminal lines", must: ["access-class * in"], mustNot: ["transport input telnet*"], section: "line vty *", vendor: "Cisco" });
    expect(await counts(vty.id)).toEqual({ follows: 2, breaks: 1, accepted: 0, nothing: 0, unchecked: 0 });
    expect((await get(`/api/configs/rules/results?deviceId=${ids.br1}&ruleId=${vty.id}`)).items[0].problems).toEqual([
      { kind: "missing", pattern: "access-class * in", section: 8, line: null, sectionText: "line vty 0 4", text: "" },
      { kind: "present", pattern: "transport input telnet*", section: 8, line: 9, sectionText: "line vty 0 4", text: "transport input telnet" },
    ]);
    const bgp = await make({ name: "BGP logs", must: ["bgp log-neighbor-changes"], section: "router bgp *", networkId: hq });
    expect(await counts(bgp.id)).toEqual({ follows: 0, breaks: 0, accepted: 0, nothing: 2, unchecked: 1 });
    // Needs attention counts as many as the list it opens.
    const lines = (await get("/api/dashboard")).attention.lines as Body[];
    expect(lines).toContainEqual({ id: "configRules", count: (await get("/api/configs/rules/results")).total });
    const csv = (await viewer.get("/api/configs/rules/results/export.csv")).text.split("\r\n");
    expect(csv).toContain(`sw2.example.com,HQ,,Our NTP server,breaks,"missing ""ntp server 192.0.2.1""",2,${broken.items[0].checkedAt},,,,`);
    notify.mockRestore();
  });

  it("tells a webhook of a device that followed a rule and stops, once, and not of one never seen to follow it", async () => {
    const batches: WebhookBatch[] = [];
    const notify = vi.spyOn(test.ctx.webhooks, "notify").mockImplementation((batch) => batches.push(batch));
    // sw2 broke it before, and still does, with another configuration.
    backup("sw2", config("sw2", { ntp: "192.0.2.98" }));
    backup("sw1", config("sw1", { ntp: "192.0.2.97" }));
    backup("ups1", config("ups1", { ntp: "192.0.2.97" }));
    await scanned(branch);
    expect(batches).toEqual([]);
    await scanned(hq);
    expect(batches).toHaveLength(1);
    expect(batches[0]).toMatchObject({ network: { id: hq, name: "HQ" }, run: { id: 7, status: "completed" } });
    expect(batches[0]!.events).toEqual([
      { event: "config.rule_broken", text: 'sw1.example.com: no longer follows the rule Our NTP server: missing "ntp server 192.0.2.1"', device: { id: ids.sw1, name: "sw1.example.com", address: "192.0.2.1" }, subject: "Our NTP server", before: "follows", after: "breaks" },
    ]);
    await scanned(hq);
    expect(batches).toHaveLength(1);
    // Back, then away again, but accepted in between: an administrator knows.
    backup("sw1", config("sw1"));
    await scanned(hq);
    backup("sw1", config("sw1", { ntp: "192.0.2.96" }));
    await scanned(hq);
    expect(batches).toHaveLength(2);
    notify.mockRestore();
  });

  it("lets an administrator accept a break, which then leaves the counts, and forgets it with the rule", async () => {
    const [first] = (await get(`/api/configs/rules/results?deviceId=${ids.sw2}`)).items as Body[];
    const before = await counts(first!.rule.id);
    const accepted = await admin.post("/api/acceptances").send({ source: "config", key: first!.key, reason: "Lab switch" });
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(201);
    expect(await counts(first!.rule.id)).toEqual({ ...before, breaks: before.breaks - 1, accepted: 1 });
    expect((await get(`/api/configs/rules/results?deviceId=${ids.sw2}`)).total).toBe(0);
    expect((await get(`/api/configs/rules/results?deviceId=${ids.sw2}&accepted=true`)).items[0].accepted).toMatchObject({ reason: "Lab switch", by: "admin" });
    expect((await admin.post("/api/acceptances").send({ source: "config", key: "rule:99:x:device:1", reason: "x" })).status).toBe(404);
    expect((await admin.delete(`/api/configs/rules/${first!.rule.id}`)).body).toEqual({ ok: true });
    expect(test.ctx.db.get("SELECT COUNT(*) AS n FROM accepted_findings")).toEqual({ n: 0 });
    expect(test.ctx.db.get("SELECT COUNT(*) AS n FROM config_rule_results WHERE rule_id = ?", [first!.rule.id])).toEqual({ n: 0 });
    expect((await admin.delete(`/api/configs/rules/${first!.rule.id}`)).status).toBe(404);
  });

  it("checks again when a rule changes, keeps nothing of its old lines, and nothing while it is off", async () => {
    const body = { name: "Web server off", mustNot: ["ip http server"], description: "Management is over SSH." };
    const rule = await make(body);
    expect(await counts(rule.id)).toMatchObject({ follows: 3, breaks: 1 });
    const saved = await admin.put(`/api/configs/rules/${rule.id}`).send({ ...body, mustNot: ["ip https server"] });
    expect(saved.body.rule).toMatchObject({ id: rule.id, mustNot: ["ip https server"], enabled: true });
    expect(await counts(rule.id)).toMatchObject({ follows: 4, breaks: 0 });
    // One role only: the others are out of it at once.
    await admin.put(`/api/configs/rules/${rule.id}`).send({ ...body, role: "router" });
    expect(await counts(rule.id)).toEqual({ follows: 0, breaks: 1, accepted: 0, nothing: 0, unchecked: 0 });
    await admin.put(`/api/configs/rules/${rule.id}`).send({ ...body, enabled: false });
    expect(await counts(rule.id)).toEqual({ follows: 0, breaks: 0, accepted: 0, nothing: 0, unchecked: 0 });
    expect((await get(`/api/configs/rules/results?ruleId=${rule.id}`)).total).toBe(0);
    // A verdict on the rule as it was comes too late.
    await admin.put(`/api/configs/rules/${rule.id}`).send(body);
    const late = test.ctx.configRules.create({ ...rule, name: "Late", must: ["never there"], mustNot: [] } as never);
    test.ctx.configRules.update(late.id, { ...late, must: ["hostname *"] });
    await test.ctx.configRules.settled();
    expect(await counts(late.id)).toMatchObject({ follows: 4, breaks: 0 });
    await admin.delete(`/api/configs/rules/${late.id}`);
  });

  it("refuses a rule without lines, with a secret, or with a name in use, and one from a viewer", async () => {
    const refused = async (body: object, status: number) => {
      const answer = await admin.post("/api/configs/rules").send(body);
      expect(answer.status, JSON.stringify(body)).toBe(status);
      expect(JSON.stringify(answer.body)).not.toContain("LABSECRET");
      return answer.body.error as string;
    };
    await refused({ name: "None" }, 400);
    await refused({ name: "Star", must: ["*"] }, 400);
    await refused({ name: "Other", must: ["x"], extra: 1 }, 400);
    expect(await refused({ name: "Secret", mustNot: [`snmp-server community ${SECRET} RO`] }, 400)).toContain("Put * in its place");
    await refused({ name: "web SERVER off", must: ["x"] }, 409);
    await refused({ name: "Nowhere", must: ["x"], networkId: 999 }, 400);
    expect((await viewer.post("/api/configs/rules").send({ name: "Mine", must: ["x"] })).status).toBe(403);
    // A community that is there reads as masked: * finds it.
    const rule = await make({ name: "No SNMP v2c", mustNot: ["snmp-server community *"] });
    expect(await counts(rule.id)).toMatchObject({ breaks: 4 });
    expect((await get(`/api/configs/rules/results?ruleId=${rule.id}`)).items[0].problems[0].text).toBe("snmp-server community <masked> RO");
    expect(JSON.stringify(test.ctx.db.all("SELECT * FROM config_rule_results"))).not.toMatch(/LABSECRET|masked/);
    await admin.delete(`/api/configs/rules/${rule.id}`);
  });

  it("answers an MCP client the same, and lets it make rules only once changes are allowed", async () => {
    await admin.put("/api/settings").send({ mcpEnabled: true });
    const client = await connect(test.app, (await apiToken(test, admin, "admin")).secret);
    expect(data(await client.call("search_configs", { text: "hostname", limit: 10 }))).toMatchObject({ total: 4, withoutBackup: 0 });
    expect(data(await client.call("list_config_rules")).items.map((item: Body) => item.name)).toEqual((await get("/api/configs/rules")).items.map((item: Body) => item.name));
    expect(data(await client.call("list_config_rule_results", { status: "breaks" })).total).toBe((await get("/api/configs/rules/results")).total);
    expect(((await client.rpc("tools/list")).body.result.tools as Body[]).map((tool: Body) => tool.name)).not.toContain("create_config_rule");
  });
});
