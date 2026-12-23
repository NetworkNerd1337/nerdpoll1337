// NerdPoll facts as nerdpoll: tags on NerdGram diagrams (#127): after each sync NerdPoll reads the
// diagram's tags, sets the ones its facts call for, takes off its own that are no longer true, and
// never touches a tag anyone else set. The fake NerdGram keeps tag lines as NerdGram does.
import { afterEach, describe, expect, it } from "vitest";
import { deviceCrypto } from "../src/crypto/findings.js";
import { cryptoFindings, SEVERITIES } from "../src/crypto/findings.js";
import { baseNodeId, deviceRefs, deviceTags, encodeTagValue, parseTagFacts, planTagChanges, withoutOwnTags } from "../src/consumers/nerdgramTags.js";
import { listenFakeNerdgram, nerdgramNodeId } from "./fakeNerdgram.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, type FakeAgent, type TestApp } from "./helpers.js";

const TOKEN = "ngp_placeholder_token_for_tags";

let test: TestApp | undefined;
let nerdgram: Awaited<ReturnType<typeof listenFakeNerdgram>> | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
  await nerdgram?.close();
  nerdgram = undefined;
});

type Result = { networkName: string; path: string; ok: boolean; message: string; tags?: { devices: number; added: number; removed: number }; baseline?: { name: string } };

const device = (name: string, ip: string, lldp: { localPort: number; remoteName: string; remotePort: string; remoteIp?: string }[] = []) =>
  syntheticDevice({
    sysName: `${name}.example.com`,
    sysObjectId: "1.3.6.1.4.1.9.1.1",
    sysDescr: "Cisco IOS Software, Version 15.2",
    interfaces: [{ ifIndex: 1, name: "Gi0/1", ip }],
    lldp,
  });

async function setup(extra: Record<string, unknown> = {}) {
  const agents: Record<string, FakeAgent> = {
    "192.0.2.1": device("core1", "192.0.2.1", [{ localPort: 1, remoteName: "sw1.example.com", remotePort: "Gi0/1", remoteIp: "192.0.2.2" }]),
    "192.0.2.2": device("sw1", "192.0.2.2", [{ localPort: 1, remoteName: "core1.example.com", remotePort: "Gi0/1", remoteIp: "192.0.2.1" }]),
  };
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory(agents) });
  nerdgram = await listenFakeNerdgram({ [TOKEN]: "read-write" });
  const admin = await adminAgent(test);
  const cred = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: agents["192.0.2.1"]!.community } });
  const network = (await admin.post("/api/networks").send({ name: "HQ", targets: "192.0.2.1, 192.0.2.2", snmpCredentialIds: [cred.body.credential.id] })).body.network.id as number;
  const body = { name: "Main", baseUrl: nerdgram.url, allowHttp: true, token: TOKEN, autoSync: true, baselineKeep: 5, ...extra };
  const created = await admin.post("/api/nerdgram").send(body);
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const id = created.body.consumer.id as number;
  const scan = async (): Promise<number> => {
    const before = nerdgram!.state.uploads.length;
    const run = (await admin.post(`/api/networks/${network}/scan`).send()).body.run.id as number;
    await test!.ctx.discovery.idle();
    for (let i = 0; i < 100 && nerdgram!.state.uploads.length === before; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    await new Promise((resolve) => setTimeout(resolve, 150));
    return run;
  };
  const sync = async () => (await admin.post(`/api/nerdgram/${id}/sync`).send({})).body.results as Result[];
  const devices = () => test!.ctx.db.all<{ id: number; sys_name: string; role: string; vendor: string }>("SELECT id, sys_name, role, vendor FROM devices ORDER BY sys_name");
  return { admin, network, id, body, scan, sync, devices };
}

const path = "NerdPoll/HQ.mmd";
const tagsOf = (ref: string) => nerdgram!.state.tags(path).get(ref) ?? [];
const ours = (ref: string) => tagsOf(ref).filter((tag) => tag.startsWith("nerdpoll:"));

describe("NerdPoll facts as NerdGram tags (#127)", () => {
  it("tags each device with its facts after a scan, keeps others' tags, and takes off its own once they are no longer true", async () => {
    const { admin, id, body, scan, sync, devices } = await setup();
    const created = await admin.get("/api/nerdgram");
    expect(created.body.items[0].tagFacts).toEqual(["role", "vendor", "stale", "crypto", "changed"]);

    await scan();
    const [core, sw] = devices();
    expect(core!.vendor).not.toBe("");
    const vendorTag = `nerdpoll:vendor=${encodeTagValue(core!.vendor)}`;
    // The first scan added both devices, so both are changed.
    for (const row of [core!, sw!]) {
      const ref = baseNodeId(row.sys_name.split(".")[0]!);
      expect(ours(ref)).toContain(vendorTag);
      expect(ours(ref)).toContain("nerdpoll:changed");
      if (row.role) expect(ours(ref)).toContain(`nerdpoll:role=${encodeTagValue(row.role)}`);
      else expect(ours(ref).some((tag) => tag.startsWith("nerdpoll:role="))).toBe(false);
      expect(ours(ref)).not.toContain("nerdpoll:stale");
    }
    // The tag lines sit after the generated block, so they survive the next upsert (l2 view).
    const text = nerdgram!.state.files.get(path)!.text;
    expect(text.indexOf("%% nerdgram:tag core1")).toBeGreaterThan(text.indexOf("%% nerdgram:generated end"));

    // Someone tags core1 in NerdGram by hand; NerdPoll leaves those tags alone.
    const patch = await fetch(`${nerdgram!.url}/api/v1/diagrams/tags`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ path, changes: [{ ref: "core1", add: ["site:hq", "l3"] }] }),
    });
    expect(patch.status).toBe(200);

    // sw1 goes stale; a sync by hand tags it, and still says how many devices it tagged.
    test!.ctx.db.run("UPDATE devices SET stale_since = ? WHERE id = ?", [new Date().toISOString(), sw!.id]);
    let results = await sync();
    expect(results[0]).toMatchObject({ ok: true, tags: { devices: 2, added: 1, removed: 0 } });
    expect(results[0]!.message).toBe("Sent 2 devices. Tagged 2 devices with NerdPoll facts. Named NerdGram baseline \"" + results[0]!.baseline!.name + "\".");
    expect(ours("sw1")).toContain("nerdpoll:stale");
    expect(tagsOf("core1")).toEqual(expect.arrayContaining(["site:hq", "l3"]));

    // A scan that changes nothing takes the changed tag off; the hand tags stay.
    test!.ctx.db.run("UPDATE devices SET stale_since = NULL WHERE id = ?", [sw!.id]);
    await scan();
    expect(ours("core1")).not.toContain("nerdpoll:changed");
    expect(ours("sw1")).not.toContain("nerdpoll:changed");
    expect(ours("sw1")).not.toContain("nerdpoll:stale");
    expect(tagsOf("core1")).toEqual(expect.arrayContaining(["site:hq", "l3", vendorTag]));

    // Nothing changed since: the diagram NerdGram holds is the same, tags and all, so no baseline.
    const baselines = nerdgram!.state.baselines(path).length;
    results = await sync();
    expect(results[0]).toMatchObject({ ok: true, tags: { devices: 2, added: 0, removed: 0 } });
    expect(results[0]!.message).toBe("Sent 2 devices. Tagged 2 devices with NerdPoll facts. Unchanged in NerdGram.");
    expect(nerdgram!.state.baselines(path)).toHaveLength(baselines);

    // Only the vendor fact: the role tags go.
    expect((await admin.put(`/api/nerdgram/${id}`).send({ ...body, token: undefined, tagFacts: ["vendor"] })).status).toBe(200);
    await sync();
    expect(ours("core1")).toEqual([vendorTag]);

    // No facts: every nerdpoll: tag goes, and the next sync does not read the tags at all. (Checking cabling reads a
    // diagram's linked cable maps from the same call (#129), so it is off here.)
    expect((await admin.put(`/api/nerdgram/${id}`).send({ ...body, token: undefined, tagFacts: [], cableCheck: false, planCheck: false })).status).toBe(200);
    results = await sync();
    expect(results[0]!.message).toContain("Took 2 NerdPoll tags off.");
    expect(ours("core1")).toEqual([]);
    expect(tagsOf("core1")).toEqual(["site:hq", "l3"]);
    const reads = () => nerdgram!.state.calls.filter((call) => call.url.startsWith("/api/v1/diagrams/tags")).length;
    const before = reads();
    results = await sync();
    expect(results[0]!.tags).toBeUndefined();
    expect(reads()).toBe(before);

    // A fact name the API does not know is refused.
    expect((await admin.put(`/api/nerdgram/${id}`).send({ ...body, token: undefined, tagFacts: ["colour"] })).status).toBe(400);
  });

  it("re-tags a layered diagram after each upsert drops the tags inside the generated block, without a new baseline", async () => {
    const { scan, sync } = await setup({ view: "layered" });
    await scan();
    expect(tagsOf("core1")).toContain("l2");
    expect(ours("core1").some((tag) => tag.startsWith("nerdpoll:vendor="))).toBe(true);
    // NerdGram put them on the generated line, inside the block.
    const text = nerdgram!.state.files.get(path)!.text;
    expect(text.indexOf("%% nerdgram:tag core1 l2 nerdpoll:")).toBeLessThan(text.indexOf("%% nerdgram:generated end"));
    const baselines = nerdgram!.state.baselines(path).length;
    const results = await sync();
    expect(results[0]!.message).toContain("Unchanged in NerdGram.");
    expect(results[0]!.tags!.added).toBeGreaterThan(0);
    expect(ours("core1").some((tag) => tag.startsWith("nerdpoll:vendor="))).toBe(true);
    expect(nerdgram!.state.baselines(path)).toHaveLength(baselines);
  });

  it("reads the diagram again once after a conflict, and still counts a sync whose tags failed", async () => {
    const { admin, scan, sync } = await setup({ baselineKeep: 0 });
    await scan();
    // Someone saved between the read and the change: NerdPoll reads again and tags.
    nerdgram!.state.files.get(path)!.text += "%% nerdgram:tag ghost nerdpoll:stale keep:me\n";
    nerdgram!.state.conflicts = 1;
    let results = await sync();
    expect(results[0]).toMatchObject({ ok: true });
    expect(results[0]!.message).toContain("Tagged 2 devices with NerdPoll facts.");
    // NerdPoll's tag on a ref the diagram no longer draws goes; the other tag on that line stays.
    expect(tagsOf("ghost")).toEqual(["keep:me"]);

    // Twice in a row: NerdPoll gives up on the tags for this sync, which still counts as sent.
    test!.ctx.db.run("UPDATE devices SET stale_since = ?", [new Date().toISOString()]);
    nerdgram!.state.conflicts = 2;
    results = await sync();
    expect(results[0]).toMatchObject({ ok: true });
    expect(results[0]!.message).toContain("Sent 2 devices. Could not set NerdPoll tags: NerdGram answered 409: The diagram changed since it was read.");

    nerdgram!.state.locked.add(path);
    results = await sync();
    expect(results[0]).toMatchObject({ ok: true });
    expect(results[0]!.message).toContain("Sent 2 devices. Could not set NerdPoll tags: NerdGram answered 423: Alex is editing this diagram.");
    const listed = (await admin.get("/api/nerdgram/diagrams")).body.items as { status: string }[];
    expect(listed[0]!.status).toBe("ok");
  });

  it("tags the worst crypto finding of each device and whether its key exchange is post-quantum", async () => {
    const { admin, id, scan, devices } = await setup({ baselineKeep: 0 });
    await scan();
    const [core, sw] = devices();
    test!.ctx.consumers.cryptoFacts = () =>
      new Map([
        [core!.id, { worst: "high" as const, pqReady: false }],
        [sw!.id, { worst: "ok" as const, pqReady: true }],
      ]);
    await admin.post(`/api/nerdgram/${id}/sync`).send({});
    expect(ours("core1")).toContain("nerdpoll:crypto=high");
    expect(ours("core1")).not.toContain("nerdpoll:pq-ready");
    expect(ours("sw1")).toEqual(expect.arrayContaining(["nerdpoll:crypto=ok", "nerdpoll:pq-ready"]));
  });
});

describe("NerdPoll tag rules (#127)", () => {
  it("makes NerdGram's node id from a device name", () => {
    for (const name of ["core1", "Core-SW 01", "1st-floor", "end", "", "a__b..c", "Ünïcode name"]) {
      expect(baseNodeId(name)).toBe(nerdgramNodeId(name, new Set()));
    }
  });

  it("encodes values without whitespace, within 200 characters, and reads facts", () => {
    expect(encodeTagValue("Palo Alto 100%")).toBe("Palo%20Alto%20100%25");
    const long = encodeTagValue("x ".repeat(200), 50);
    expect(long.length).toBeLessThanOrEqual(50);
    expect(long).not.toMatch(/%[0-9A-F]?$/);
    expect(parseTagFacts("vendor,bogus, role")).toEqual(["role", "vendor"]);
    expect(parseTagFacts("")).toEqual([]);
  });

  it("maps devices to drawn nodes, leaving out names that collide", () => {
    const names = new Map([
      [1, "core1"],
      [2, "Core 2"],
      [3, "dup"],
      [4, "DUP"],
      [5, "gone"],
    ]);
    const element = (ref: string, found = true) => ({ ref, kind: "node" as const, label: ref, tags: [], found });
    const refs = deviceRefs(names, [element("core1"), element("core_2"), element("dup"), element("dup_2"), element("gone", false)]);
    expect([...refs]).toEqual([
      [1, "core1"],
      [2, "core_2"],
    ]);
  });

  it("plans only changes to nerdpoll: tags", () => {
    const changes = planTagChanges(
      [
        { ref: "a", kind: "node", label: "a", tags: ["site:hq", "nerdpoll:stale", "nerdpoll:vendor=Cisco"], found: true },
        { ref: "b", kind: "node", label: "b", tags: ["nerdpoll:vendor=Cisco"], found: true },
        { ref: "x>y#0", kind: "link", label: null, tags: ["nerdpoll:changed", "l1"], found: false },
      ],
      new Map([
        ["a", ["nerdpoll:vendor=Cisco", "nerdpoll:changed"]],
        ["b", ["nerdpoll:vendor=Cisco"]],
      ]),
    );
    expect(changes).toEqual([
      { ref: "a", add: ["nerdpoll:changed"], remove: ["nerdpoll:stale"] },
      { ref: "x>y#0", remove: ["nerdpoll:changed"] },
    ]);
  });

  it("works out each device's facts from what NerdPoll stored", async () => {
    const { scan, devices } = await setup({ baselineKeep: 0 });
    await scan();
    const [core, sw] = devices();
    test!.ctx.db.run("UPDATE devices SET role = 'core router', vendor = 'Cisco' WHERE id = ?", [core!.id]);
    test!.ctx.db.run("UPDATE devices SET role = '', stale_since = ? WHERE id = ?", [new Date().toISOString(), sw!.id]);
    const rows = test!.ctx.db.all<{ id: number; network_id: number | null; role: string; vendor: string; stale_since: string | null }>(
      "SELECT id, network_id, role, vendor, stale_since FROM devices ORDER BY sys_name",
    );
    const tags = deviceTags(test!.ctx.db, rows, ["role", "vendor", "stale", "changed"], undefined);
    expect(tags.get(core!.id)).toEqual(["nerdpoll:role=core%20router", "nerdpoll:vendor=Cisco", "nerdpoll:changed"]);
    expect(tags.get(sw!.id)).toContain("nerdpoll:stale");
    expect(deviceTags(test!.ctx.db, rows, [], () => new Map([[core!.id, { worst: "low", pqReady: true }]])).get(core!.id)).toEqual([]);
  });

  it("gives each device its worst crypto finding and post-quantum readiness from the crypto inventory", async () => {
    const { scan, network, devices } = await setup({ baselineKeep: 0 });
    await scan();
    const [core, sw] = devices();
    const crypto = test!.ctx.crypto;
    const scanRow = crypto.createScan(network, "devices", "admin");
    const ssh = (address: string, kex: string[], postQuantum: boolean) =>
      crypto.recordEndpoint({
        networkId: network,
        scanId: scanRow.id,
        address,
        port: 22,
        service: "SSH",
        servername: "",
        tls: false,
        note: "",
        versions: [],
        suites: [],
        groups: [],
        alpn: [],
        negotiated: null,
        trusted: false,
        trustError: "",
        nameMatches: false,
        handshakes: 1,
        incomplete: false,
        chain: [],
        ssh: {
          banner: "SSH-2.0-Example",
          algorithms: { kex, hostKey: ["ssh-ed25519"], ciphers: ["aes256-gcm@openssh.com"], macs: ["hmac-sha2-256-etm@openssh.com"], compression: ["none"] },
          legacy: [],
          postQuantum,
          hostKeys: [],
          hostKeyNotes: [],
        },
      });
    ssh("192.0.2.1", ["diffie-hellman-group1-sha1"], false);
    ssh("192.0.2.2", ["mlkem768x25519-sha256", "kex-strict-s-v00@openssh.com"], true);
    const facts = deviceCrypto(test!.ctx.db, crypto, [network], { expiringDays: 30 });
    const findings = cryptoFindings(test!.ctx.db, crypto, { networkId: network }, { expiringDays: 30 }).items;
    const worstOf = (deviceId: number) => {
      const found = findings.filter((item) => item.device?.id === deviceId);
      return SEVERITIES.find((severity) => found.some((item) => item.severity === severity)) ?? "ok";
    };
    // SHA-1 key exchange on core1's SSH is a finding of its own; sw1's SSH has none.
    expect(findings.some((item) => item.device?.id === core!.id && item.target.kind === "endpoint")).toBe(true);
    expect(findings.some((item) => item.device?.id === sw!.id && item.target.kind === "endpoint")).toBe(false);
    expect(facts.get(core!.id)).toEqual({ worst: worstOf(core!.id), pqReady: false });
    expect(facts.get(sw!.id)).toEqual({ worst: worstOf(sw!.id), pqReady: true });
    // A device with no crypto in the inventory and no findings is left out.
    test!.ctx.db.run("DELETE FROM crypto_endpoints WHERE address = '192.0.2.2'");
    const without = deviceCrypto(test!.ctx.db, crypto, [network], { expiringDays: 30 });
    expect(without.get(sw!.id)?.pqReady ?? false).toBe(false);
  });
});

describe("what counts as a changed diagram (#127)", () => {
  it("leaves NerdPoll's own tags out, and keeps every other tag", () => {
    const text = ["flowchart LR", "%% nerdgram:tag a l2 nerdpoll:changed site:hq", "%% nerdgram:tag b nerdpoll:stale", "  a --- b", ""].join("\n");
    expect(withoutOwnTags(text)).toBe(["flowchart LR", "%% nerdgram:tag a l2 site:hq", "  a --- b", ""].join("\n"));
  });
});
