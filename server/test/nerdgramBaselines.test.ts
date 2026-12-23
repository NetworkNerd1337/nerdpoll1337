// NerdGram baselines (#126): after a sync that changed a diagram, NerdPoll names the
// revision it wrote as a NerdGram baseline, keeps only its own newest ones, and shows
// NerdGram's comparison of a scan's baseline with the one before it.
import { afterEach, describe, expect, it } from "vitest";
import request from "supertest";
import { listenFakeNerdgram } from "./fakeNerdgram.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type FakeAgent, type TestApp } from "./helpers.js";

const TOKEN = "ngp_placeholder_token_for_baselines";

let test: TestApp | undefined;
let nerdgram: Awaited<ReturnType<typeof listenFakeNerdgram>> | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
  await nerdgram?.close();
  nerdgram = undefined;
});

type Result = { networkName: string; path: string; ok: boolean; message: string; baseline?: { id: string; name: string } };
type ScanItem = {
  consumerName: string;
  networkName: string;
  path: string;
  url: string;
  baseline: { name: string; createdAt: string };
  previous: { name: string } | null;
  diff: { counts: Record<string, number>; summary: string[] } | null;
  error: string;
};

const device = (name: string, ip: string) =>
  syntheticDevice({ sysName: `${name}.example.com`, sysObjectId: "1.3.6.1.4.1.9.1.1", sysDescr: "Cisco IOS Software, Version 15.2", interfaces: [{ ifIndex: 1, name: "Gi0/1", ip }] });

async function setup(baselineKeep: number) {
  const agents: Record<string, FakeAgent> = { "192.0.2.1": device("core1", "192.0.2.1") };
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory(agents) });
  nerdgram = await listenFakeNerdgram({ [TOKEN]: "read-write" });
  const admin = await adminAgent(test);
  const cred = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: agents["192.0.2.1"]!.community } });
  const network = (await admin.post("/api/networks").send({ name: "HQ", targets: "192.0.2.1, 192.0.2.2, 192.0.2.3", snmpCredentialIds: [cred.body.credential.id] })).body.network.id as number;
  const created = await admin.post("/api/nerdgram").send({ name: "Main", baseUrl: nerdgram.url, allowHttp: true, token: TOKEN, autoSync: true, baselineKeep, tagFacts: [] });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  expect(created.body.consumer.baselineKeep).toBe(baselineKeep);
  /** Scan HQ, and wait for the sync that follows it. */
  const scan = async (): Promise<number> => {
    const before = nerdgram!.state.uploads.length;
    const run = (await admin.post(`/api/networks/${network}/scan`).send()).body.run.id as number;
    await test!.ctx.discovery.idle();
    for (let i = 0; i < 100 && nerdgram!.state.uploads.length === before; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    await new Promise((resolve) => setTimeout(resolve, 100));
    return run;
  };
  return { admin, agents, network, id: created.body.consumer.id as number, scan };
}

describe("NerdGram baselines (#126)", () => {
  it("names a baseline after each sync that changed the diagram, compares it with the one before, and keeps only its own newest", async () => {
    const { admin, agents, id, scan } = await setup(2);
    const path = "NerdPoll/HQ.mmd";

    // The first scan's sync creates the diagram and names it.
    const first = await scan();
    const names = () => nerdgram!.state.baselines(path);
    expect(names()).toHaveLength(1);
    expect(names()[0]).toMatch(new RegExp(`^NerdPoll scan ${first} · \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d:\\d\\d UTC$`));
    const { agent: viewer } = await userAgent(test!, admin);
    // Viewers cannot read it: it calls NerdGram with the connection's token.
    expect((await viewer.get(`/api/scans/${first}/nerdgram`)).status).toBe(403);
    let items = (await admin.get(`/api/scans/${first}/nerdgram`)).body.items as ScanItem[];
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ consumerName: "Main", networkName: "HQ", path, previous: null, diff: null, error: "" });
    expect(items[0]!.baseline.name).toBe(names()[0]);
    expect(items[0]!.url).toBe(`${nerdgram!.url}/edit/NerdPoll/HQ.mmd`);
    // The baseline's note says what NerdPoll sent.
    expect(nerdgram!.state.files.get(path)!.revisions.at(-1)!.note).toBe("Sent by NerdPoll: 1 devices.");

    // Sync now with nothing changed: NerdGram's text is the same, so no baseline.
    const same = (await admin.post(`/api/nerdgram/${id}/sync`).send({})).body.results as Result[];
    expect(same[0]).toMatchObject({ ok: true, message: "Sent 1 devices. Unchanged in NerdGram." });
    expect(same[0]!.baseline).toBeUndefined();
    expect(names()).toHaveLength(1);

    // Someone in NerdGram names a baseline of their own: NerdPoll never touches it.
    const theirs = await request(nerdgram!.url).post("/api/v1/history/baseline").set("Authorization", `Bearer ${TOKEN}`).send({ path, name: "Before the move" });
    expect(theirs.status).toBe(201);

    // A second device answers: the next scan's sync changes the diagram and names a baseline.
    agents["192.0.2.2"] = { ...device("dist1", "192.0.2.2"), community: agents["192.0.2.1"]!.community };
    const second = await scan();
    expect(names()).toEqual([expect.stringMatching(`^NerdPoll scan ${first} `), "Before the move", expect.stringMatching(`^NerdPoll scan ${second} `)]);
    items = (await admin.get(`/api/scans/${second}/nerdgram`)).body.items as ScanItem[];
    expect(items).toHaveLength(1);
    expect(items[0]!.previous!.name).toMatch(`NerdPoll scan ${first} `);
    expect(items[0]!.diff!.counts).toMatchObject({ nodesAdded: 1, nodesRemoved: 0 });
    expect(items[0]!.diff!.summary).toEqual(["1 node added: dist1"]);

    // A third: NerdPoll keeps 2 of its own, so it takes the name off its oldest, and leaves theirs.
    agents["192.0.2.3"] = { ...device("dist2", "192.0.2.3"), community: agents["192.0.2.1"]!.community };
    const third = await scan();
    expect(names()).toEqual(["Before the move", expect.stringMatching(`^NerdPoll scan ${second} `), expect.stringMatching(`^NerdPoll scan ${third} `)]);
    // The first scan's baseline is gone from NerdPoll's list too.
    expect((await admin.get(`/api/scans/${first}/nerdgram`)).body.items).toEqual([]);
    const diagrams = (await admin.get("/api/nerdgram/diagrams")).body.items as { baseline: { name: string } | null }[];
    expect(diagrams[0]!.baseline!.name).toMatch(`NerdPoll scan ${third} `);

    // At NerdGram's cap a sync still succeeds, and says why it named nothing.
    nerdgram!.state.baselineCap = names().length;
    // Drawn top-down instead, so NerdGram's text changes.
    expect((await admin.put(`/api/nerdgram/${id}`).send({ name: "Main", baseUrl: nerdgram!.url, allowHttp: true, autoSync: true, baselineKeep: 2, tagFacts: [], direction: "TD" })).status).toBe(200);
    const capped = (await admin.post(`/api/nerdgram/${id}/sync`).send({})).body.results as Result[];
    expect(capped[0]!.ok).toBe(true);
    expect(capped[0]!.message).toBe(
      "Sent 3 devices. NerdGram holds as many baselines of this diagram as it allows, so none was named. Remove some in NerdGram, or lower Baselines to keep.",
    );

    // A revision NerdGram no longer has is reported, not thrown.
    nerdgram!.state.files.get(path)!.revisions.length = 0;
    items = (await admin.get(`/api/scans/${third}/nerdgram`)).body.items as ScanItem[];
    expect(items[0]).toMatchObject({ diff: null, error: "NerdGram answered 404: Revision not found." });
  });

  it("names none when Baselines to keep is 0, and refuses a scan that does not exist", async () => {
    const { admin, scan } = await setup(0);
    const run = await scan();
    expect(nerdgram!.state.files.has("NerdPoll/HQ.mmd")).toBe(true);
    expect(nerdgram!.state.baselines("NerdPoll/HQ.mmd")).toEqual([]);
    expect((await admin.get(`/api/scans/${run}/nerdgram`)).body.items).toEqual([]);
    expect((await admin.get("/api/scans/9999/nerdgram")).status).toBe(404);
    expect((await request(test!.app).get(`/api/scans/${run}/nerdgram`)).status).toBe(401);
    // Out of range is refused.
    const refused = await admin.put("/api/nerdgram/1").send({ name: "Main", baseUrl: nerdgram!.url, allowHttp: true, baselineKeep: 101 });
    expect(refused.status).toBe(400);
  });
});
