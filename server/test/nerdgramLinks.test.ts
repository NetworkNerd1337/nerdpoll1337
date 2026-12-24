// NerdGram links in webhooks, feeds, and the topology document (#138): each event about a device or a link,
// scan.failed, and sync.failed lists the diagrams NerdGram holds of its network, one entry per diagram of each
// connection that is on; Slack and Teams show them as links and buttons; the topology document's networks and
// devices carry the same list, with url null for anyone but an administrator.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { NerdgramLink } from "../src/consumers/store.js";
import type { WebhookBatch } from "../src/webhooks/events.js";
import { buildPayload, deliveryLinks } from "../src/webhooks/payload.js";
import { listenFakeNerdgram } from "./fakeNerdgram.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type FakeAgent, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
let nerdgram: Awaited<ReturnType<typeof listenFakeNerdgram>> | undefined;
const servers: Server[] = [];
afterEach(async () => {
  await test?.close();
  test = undefined;
  await nerdgram?.close();
  nerdgram = undefined;
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

const TOKEN = "ngp_placeholder_token_for_links";
const BAD_TOKEN = "ngp_placeholder_token_not_known";

const device = (name: string, ip: string): FakeAgent =>
  syntheticDevice({ sysName: `${name}.example.com`, sysObjectId: "1.3.6.1.4.1.9.1.1", sysDescr: "Cisco IOS Software, Version 15.2", interfaces: [{ ifIndex: 1, name: "Gi0/1", ip }] });

/** A local endpoint that answers 204 and keeps each body. */
async function receiver(): Promise<{ url: string; received: { path: string; body: string }[] }> {
  const received: { path: string; body: string }[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk: Buffer) => (raw += chunk.toString("utf8")));
    req.on("end", () => {
      received.push({ path: req.url ?? "", body: raw });
      res.writeHead(204).end();
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, received };
}

/**
 * HQ (core1), Lab (lab1), and Edge (edge1) scanned. Two connections to one NerdGram: Main draws HQ and Lab, and a
 * combined diagram of both; Backup draws HQ only. Edge is in no diagram.
 */
async function setup() {
  const agents: Record<string, FakeAgent> = { "192.0.2.1": device("core1", "192.0.2.1"), "192.0.2.2": device("lab1", "192.0.2.2"), "192.0.2.3": device("edge1", "192.0.2.3") };
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory(agents) });
  const fake = await listenFakeNerdgram({ [TOKEN]: "read-write" });
  nerdgram = fake;
  const admin = await adminAgent(test);
  const cred = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: agents["192.0.2.1"]!.community } });
  const make = async (name: string, targets: string) =>
    (await admin.post("/api/networks").send({ name, targets, snmpTimeoutMs: 250, snmpCredentialIds: [cred.body.credential.id] })).body.network.id as number;
  const hq = await make("HQ", "192.0.2.1");
  const lab = await make("Lab", "192.0.2.2");
  const edge = await make("Edge", "192.0.2.3");
  const scan = async (networkId: number) => {
    await admin.post(`/api/networks/${networkId}/scan`).send();
    await test!.ctx.discovery.idle();
    await test!.ctx.webhooks.idle();
  };
  for (const id of [hq, lab, edge]) await scan(id);
  const common = { baseUrl: fake.url, allowHttp: true, token: TOKEN, autoSync: false, baselineKeep: 0, tagFacts: [], cableCheck: false, planCheck: false };
  const main = { ...common, name: "Main", folder: "NerdPoll", allNetworks: false, networkIds: [hq, lab], combined: { name: "Everything", networkIds: [hq, lab] } };
  const backup = { ...common, name: "Backup", folder: "Mirror", allNetworks: false, networkIds: [hq] };
  const mainId = (await admin.post("/api/nerdgram").send(main)).body.consumer.id as number;
  const backupId = (await admin.post("/api/nerdgram").send(backup)).body.consumer.id as number;
  const link = (path: string) => `${fake.url}/edit/${path.split("/").map(encodeURIComponent).join("/")}`;
  return { admin, agents, hq, lab, edge, scan, main, backup, mainId, backupId, link };
}

type Topo = { networks: { id: number; nerdgram: NerdgramLink[] }[]; devices: { name: string; networkId: number; nerdgram: NerdgramLink[] }[] };

describe("NerdGram links (#138)", () => {
  it("lists in the topology document each diagram NerdGram holds of a network, from each connection that is on, with addresses for administrators only", async () => {
    const { admin, hq, lab, edge, mainId, backupId, backup, link } = await setup();

    // Before NerdGram takes a diagram, there is nothing to link.
    let topo = (await admin.get(`/api/networks/${hq}/topology`)).body as Topo;
    expect(topo.networks[0]!.nerdgram).toEqual([]);
    expect(topo.devices[0]!.nerdgram).toEqual([]);

    expect((await admin.post(`/api/nerdgram/${mainId}/sync`).send({})).status).toBe(200);
    expect((await admin.post(`/api/nerdgram/${backupId}/sync`).send({})).status).toBe(200);

    // HQ: Backup's own diagram, then Main's own and its combined diagram, by connection name.
    const hqLinks = [
      { connection: "Backup", path: "Mirror/HQ.mmd", url: link("Mirror/HQ.mmd") },
      { connection: "Main", path: "NerdPoll/HQ.mmd", url: link("NerdPoll/HQ.mmd") },
      { connection: "Main", path: "NerdPoll/Everything.mmd", url: link("NerdPoll/Everything.mmd") },
    ];
    const labLinks = [
      { connection: "Main", path: "NerdPoll/Lab.mmd", url: link("NerdPoll/Lab.mmd") },
      { connection: "Main", path: "NerdPoll/Everything.mmd", url: link("NerdPoll/Everything.mmd") },
    ];
    topo = (await admin.get(`/api/networks/${hq}/topology`)).body as Topo;
    expect(topo.networks).toEqual([expect.objectContaining({ id: hq, nerdgram: hqLinks })]);
    expect(topo.devices.map((item) => [item.name, item.nerdgram])).toEqual([["core1.example.com", hqLinks]]);
    // A network in no diagram: an empty list, not a missing field.
    topo = (await admin.get(`/api/networks/${edge}/topology`)).body as Topo;
    expect(topo.devices.map((item) => [item.name, item.nerdgram])).toEqual([["edge1.example.com", []]]);

    // Several networks as one document: each device lists its own network's diagrams.
    topo = (await admin.get(`/api/topology?networkIds=${hq},${lab},${edge}`)).body as Topo;
    expect(Object.fromEntries(topo.devices.map((item) => [item.name, item.nerdgram]))).toEqual({ "core1.example.com": hqLinks, "edge1.example.com": [], "lab1.example.com": labLinks });
    expect(topo.networks.map((item) => item.nerdgram)).toEqual([hqLinks, labLinks, []]);

    // A viewer gets the connection and path, never NerdGram's address.
    const { agent: viewer } = await userAgent(test!, admin);
    topo = (await viewer.get(`/api/networks/${hq}/topology`)).body as Topo;
    expect(topo.devices[0]!.nerdgram).toEqual(hqLinks.map((item) => ({ ...item, url: null })));
    expect(JSON.stringify(topo)).not.toContain(nerdgram!.url);

    // A connection turned off links nothing; one that no longer sends a network links nothing for it.
    const { token: _kept, ...backupKept } = backup;
    expect((await admin.put(`/api/nerdgram/${backupId}`).send({ ...backupKept, enabled: false })).status).toBe(200);
    topo = (await admin.get(`/api/networks/${hq}/topology`)).body as Topo;
    expect(topo.devices[0]!.nerdgram.map((item) => item.path)).toEqual(["NerdPoll/HQ.mmd", "NerdPoll/Everything.mmd"]);
    expect(test!.ctx.consumers.diagramLinks(lab).map((item) => item.path)).toEqual(["NerdPoll/Lab.mmd", "NerdPoll/Everything.mmd"]);
  });

  it("links device and link events, scan.failed, sync.failed, and a test delivery in every format, and logs the links", async () => {
    const { admin, agents, hq, edge, scan, mainId, backupId, main, link } = await setup();
    await admin.post(`/api/nerdgram/${mainId}/sync`).send({});
    await admin.post(`/api/nerdgram/${backupId}/sync`).send({});
    const hook = await receiver();
    const events = ["device.unreachable", "device.back", "scan.failed", "sync.failed"];
    const ids: Record<string, number> = {};
    for (const format of ["json", "slack", "teams"]) {
      const created = await admin.post("/api/webhooks").send({ name: `Alerts ${format}`, url: `${hook.url}/hook/${format}`, format, events, allowHttp: true });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      ids[format] = created.body.webhook.id as number;
    }
    const bodyOf = (format: string) => JSON.parse(hook.received.filter((item) => item.path === `/hook/${format}`).at(-1)!.body);

    // core1 stops answering: one event, linked to HQ's three diagrams.
    delete agents["192.0.2.1"];
    await scan(hq);
    const hqLinks = [
      { connection: "Backup", path: "Mirror/HQ.mmd", url: link("Mirror/HQ.mmd") },
      { connection: "Main", path: "NerdPoll/HQ.mmd", url: link("NerdPoll/HQ.mmd") },
      { connection: "Main", path: "NerdPoll/Everything.mmd", url: link("NerdPoll/Everything.mmd") },
    ];
    expect(bodyOf("json").events).toEqual([expect.objectContaining({ event: "device.unreachable", device: expect.objectContaining({ name: "core1.example.com" }), nerdgram: hqLinks })]);
    // Slack: one line of links under the events, each named by its path and, with two connections, the connection.
    const slack = bodyOf("slack").text as string;
    expect(slack.split("\n").at(-1)).toBe(
      `Open in NerdGram: <${link("Mirror/HQ.mmd")}|Mirror/HQ.mmd (Backup)> · <${link("NerdPoll/HQ.mmd")}|NerdPoll/HQ.mmd (Main)> · <${link("NerdPoll/Everything.mmd")}|NerdPoll/Everything.mmd (Main)>`,
    );
    // Teams: a button each.
    expect(bodyOf("teams").attachments[0].content.actions).toEqual([
      { type: "Action.OpenUrl", title: "Open Mirror/HQ.mmd (Backup) in NerdGram", url: link("Mirror/HQ.mmd") },
      { type: "Action.OpenUrl", title: "Open NerdPoll/HQ.mmd (Main) in NerdGram", url: link("NerdPoll/HQ.mmd") },
      { type: "Action.OpenUrl", title: "Open NerdPoll/Everything.mmd (Main) in NerdGram", url: link("NerdPoll/Everything.mmd") },
    ]);
    // The delivery log keeps them, for an administrator.
    const logged = (await admin.get(`/api/webhooks/${ids.json}/deliveries`)).body.items as { summary: string; nerdgram: NerdgramLink[] }[];
    expect(logged[0]).toMatchObject({ summary: "1 device unreachable", nerdgram: hqLinks });

    // A device in no diagram: an empty list, no Slack line, no Teams buttons.
    delete agents["192.0.2.3"];
    await scan(edge);
    expect(bodyOf("json").events).toEqual([expect.objectContaining({ event: "device.unreachable", nerdgram: [] })]);
    expect(bodyOf("slack").text).not.toContain("Open in NerdGram");
    expect(bodyOf("teams").attachments[0].content.actions).toBeUndefined();
    expect(((await admin.get(`/api/webhooks/${ids.json}/deliveries`)).body.items as { nerdgram: NerdgramLink[] }[])[0]!.nerdgram).toEqual([]);

    // scan.failed links the network's diagrams.
    test!.ctx.webhooks.notify({ network: { id: hq, name: "HQ" }, run: null, events: [{ event: "scan.failed", text: "HQ: scan failed" }] });
    await test!.ctx.webhooks.idle();
    expect(bodyOf("json").events[0].nerdgram).toEqual(hqLinks);

    // sync.failed links the diagram that failed, which NerdGram held from the send before.
    // HQ's sync sends the combined diagram too, and both fail: one delivery each, each linking its own diagram.
    expect((await admin.put(`/api/nerdgram/${mainId}`).send({ ...main, token: BAD_TOKEN })).status).toBe(200);
    const before = hook.received.length;
    await admin.post(`/api/nerdgram/${mainId}/sync`).send({ networkId: hq });
    await test!.ctx.webhooks.idle();
    const sent = hook.received.slice(before);
    const failed = sent.filter((item) => item.path === "/hook/json").map((item) => JSON.parse(item.body) as { network: { name: string } | null; events: { event: string; nerdgram: NerdgramLink[] }[] });
    expect(failed.map((item) => [item.network?.name ?? null, item.events.map((event) => [event.event, event.nerdgram])])).toEqual([
      ["HQ", [["sync.failed", [{ connection: "Main", path: "NerdPoll/HQ.mmd", url: link("NerdPoll/HQ.mmd") }]]]],
      [null, [["sync.failed", [{ connection: "Main", path: "NerdPoll/Everything.mmd", url: link("NerdPoll/Everything.mmd") }]]]],
    ]);
    // One connection: the Slack line names only the path, and the Teams button says Open in NerdGram.
    const slackFailed = JSON.parse(sent.find((item) => item.path === "/hook/slack")!.body).text as string;
    expect(slackFailed.split("\n").at(-1)).toBe(`Open in NerdGram: <${link("NerdPoll/HQ.mmd")}|NerdPoll/HQ.mmd>`);
    const teamsFailed = JSON.parse(sent.find((item) => item.path === "/hook/teams")!.body);
    expect(teamsFailed.attachments[0].content.actions).toEqual([{ type: "Action.OpenUrl", title: "Open in NerdGram", url: link("NerdPoll/HQ.mmd") }]);

    // A test delivery links one diagram NerdGram holds, so the endpoint shows how a link looks: HQ's first, Backup's.
    const tested = await admin.post(`/api/webhooks/${ids.json}/test`).send({});
    expect(tested.body.ok).toBe(true);
    expect(bodyOf("json").events).toEqual([{ event: "test", text: "Test delivery from NerdPoll1337: this endpoint is set up.", nerdgram: [hqLinks[0]] }]);
    expect(tested.body.delivery.nerdgram).toEqual([hqLinks[0]]);
  });

  it("builds every format with no, one, and two connections' links, each diagram once", () => {
    const one = { connection: "Main", path: "NerdPoll/HQ.mmd", url: "https://nerdgram.example.com/edit/NerdPoll/HQ.mmd" };
    const other = { connection: "Backup", path: "Mirror/HQ & Lab.mmd", url: "https://nerdgram.example.com/edit/Mirror/HQ%20%26%20Lab.mmd?a=1&b=2" };
    const batch = (links: NerdgramLink[] | undefined): WebhookBatch => ({
      network: { id: 1, name: "HQ" },
      run: { id: 7, status: "completed" },
      events: [
        { event: "device.unreachable", text: "core1.example.com: status up → unreachable", ...(links ? { nerdgram: links } : {}) },
        { event: "link.lost", text: "core1.example.com: link lost: Gi0/1 to dist2 Gi0/48", ...(links ? { nerdgram: links } : {}) },
      ],
    });

    // None: JSON keeps the empty list; Slack and Teams add nothing.
    for (const links of [undefined, []]) {
      const slack = JSON.parse(buildPayload("slack", batch(links), 1, "2026-01-01T00:00:00.000Z").body);
      expect(slack.text).not.toContain("NerdGram");
      const teams = JSON.parse(buildPayload("teams", batch(links), 1, "2026-01-01T00:00:00.000Z").body);
      expect(teams.attachments[0].content.actions).toBeUndefined();
      expect(buildPayload("json", batch(links), 1, "2026-01-01T00:00:00.000Z").links).toEqual([]);
    }
    expect(JSON.parse(buildPayload("json", batch([]), 1, "2026-01-01T00:00:00.000Z").body).events[0].nerdgram).toEqual([]);

    // One: each diagram once, though both events link it.
    const single = buildPayload("slack", batch([one]), 1, "2026-01-01T00:00:00.000Z");
    expect(single.links).toEqual([one]);
    expect(JSON.parse(single.body).text.split("\n")).toEqual([
      "*NerdPoll1337 · HQ: 1 device unreachable, 1 link lost*",
      "• core1.example.com: status up → unreachable",
      "• core1.example.com: link lost: Gi0/1 to dist2 Gi0/48",
      "Open in NerdGram: <https://nerdgram.example.com/edit/NerdPoll/HQ.mmd|NerdPoll/HQ.mmd>",
    ]);

    // Two connections: named, and Slack's markup characters written as entities.
    const two = JSON.parse(buildPayload("slack", batch([one, other]), 1, "2026-01-01T00:00:00.000Z").body).text.split("\n").at(-1);
    expect(two).toBe(
      "Open in NerdGram: <https://nerdgram.example.com/edit/NerdPoll/HQ.mmd|NerdPoll/HQ.mmd (Main)> · <https://nerdgram.example.com/edit/Mirror/HQ%20%26%20Lab.mmd?a=1&amp;b=2|Mirror/HQ &amp; Lab.mmd (Backup)>",
    );
    const teams = JSON.parse(buildPayload("teams", batch([one, other]), 1, "2026-01-01T00:00:00.000Z").body);
    expect(teams.attachments[0].content.actions.map((action: { title: string }) => action.title)).toEqual(["Open NerdPoll/HQ.mmd (Main) in NerdGram", "Open Mirror/HQ & Lab.mmd (Backup) in NerdGram"]);
    const json = JSON.parse(buildPayload("json", batch([one, other]), 1, "2026-01-01T00:00:00.000Z").body);
    expect(json.events.map((item: { nerdgram: NerdgramLink[] }) => item.nerdgram)).toEqual([[one, other], [one, other]]);

    // A link without an address (as a viewer would see it) is never sent as one.
    expect(deliveryLinks([{ event: "device.new", text: "x", nerdgram: [{ ...one, url: null }] }])).toEqual([]);
    // Past five diagrams, Slack counts the rest.
    const many = Array.from({ length: 7 }, (_, i) => ({ connection: "Main", path: `NerdPoll/N${i}.mmd`, url: `https://nerdgram.example.com/edit/NerdPoll/N${i}.mmd` }));
    expect(JSON.parse(buildPayload("slack", batch(many), 1, "2026-01-01T00:00:00.000Z").body).text).toMatch(/N4\.mmd> and 2 more$/);
    expect(JSON.parse(buildPayload("teams", batch(many), 1, "2026-01-01T00:00:00.000Z").body).attachments[0].content.actions).toHaveLength(5);
  });
});
