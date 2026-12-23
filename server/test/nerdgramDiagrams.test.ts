// NerdPoll remembers each diagram it sends to NerdGram (#118): where it is, when
// it was sent, and how the last send went. A renamed network, combined diagram,
// or folder moves the diagram in NerdGram before the next send.
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, userAgent, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
let server: Server | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
  await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
  server = undefined;
});

const TOKEN = "ngp_placeholder_token_for_diagrams";

type Call = { url: string; body: Record<string, unknown> };

/**
 * A NerdGram that holds files: upsert writes one; rename moves one as NerdGram
 * does, with its codes: 404 not_found, 409 collision, and 423 for a path set as locked.
 */
async function workspaceNerdGram(): Promise<{ url: string; files: Set<string>; calls: Call[]; locked: Set<string> }> {
  const files = new Set<string>();
  const locked = new Set<string>();
  const calls: Call[] = [];
  server = createServer((req: IncomingMessage, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      res.setHeader("Content-Type", "application/json");
      if (req.headers.authorization !== `Bearer ${TOKEN}`) {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: "Invalid token" }));
        return;
      }
      if ((req.url ?? "").startsWith("/api/v1/lint?")) {
        // NerdGram's checks after each sync (#128): every diagram here is clean. A read, so not kept in calls.
        res.end(JSON.stringify({ path: new URL(req.url!, "http://nerdgram.invalid").searchParams.get("path"), diagnostics: [] }));
        return;
      }
      const body = (raw ? JSON.parse(raw) : {}) as Record<string, unknown>;
      calls.push({ url: req.url ?? "", body });
      if (req.url === "/api/v1/generate/upsert") {
        files.add(String(body.path));
        res.end(JSON.stringify({ path: body.path, created: true }));
      } else if (req.url === "/api/v1/diagrams/rename") {
        const from = String(body.from);
        const to = String(body.to);
        if (!files.has(from)) {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: "Not found", code: "not_found" }));
        } else if (files.has(to)) {
          res.statusCode = 409;
          res.end(JSON.stringify({ error: "Something already exists at that path.", code: "collision", path: to }));
        } else if (locked.has(from)) {
          res.statusCode = 423;
          res.end(JSON.stringify({ error: "Alex is editing this diagram.", code: "locked" }));
        } else {
          files.delete(from);
          files.add(to);
          res.end(JSON.stringify({ path: to, updated: [], skippedLocked: [], dataFiles: [] }));
        }
      } else {
        res.statusCode = 404;
        res.end(JSON.stringify({ error: "Not found" }));
      }
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server!.address() as AddressInfo).port}`, files, calls, locked };
}

async function twoNetworks() {
  const hqDevice = syntheticDevice({ sysName: "core1.example.com", sysObjectId: "1.3.6.1.4.1.9.1.1", sysDescr: "Cisco IOS Software, Version 15.2", interfaces: [{ ifIndex: 1, name: "Gi0/1", ip: "192.0.2.1" }] });
  const labDevice = syntheticDevice({ sysName: "lab1.example.com", sysObjectId: "1.3.6.1.4.1.9.1.1", sysDescr: "Cisco IOS Software, Version 15.2", interfaces: [{ ifIndex: 1, name: "Gi0/1", ip: "192.0.2.2" }] });
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory({ "192.0.2.1": hqDevice, "192.0.2.2": labDevice }) });
  const admin = await adminAgent(test);
  const cred = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: hqDevice.community } });
  const make = async (name: string, targets: string) =>
    (await admin.post("/api/networks").send({ name, targets, snmpCredentialIds: [cred.body.credential.id] })).body.network.id as number;
  const hq = await make("HQ", "192.0.2.1");
  const lab = await make("Lab", "192.0.2.2");
  const empty = await make("Empty", "192.0.2.3");
  for (const id of [hq, lab]) {
    await admin.post(`/api/networks/${id}/scan`).send();
    await test.ctx.discovery.idle();
  }
  return { admin, hq, lab, empty };
}

type Result = { networkName: string; path: string; ok: boolean; message: string; url?: string };
type Diagram = { consumerName: string; networkId: number | null; networkName: string; combined: boolean; path: string; url: string | null; devices: number; status: string; message: string; sentAt: string | null };

describe("diagrams sent to NerdGram (#118)", () => {
  it("records each diagram, links it, and renames it in NerdGram when its network or folder is renamed", async () => {
    const nerdgram = await workspaceNerdGram();
    const { admin, hq, lab, empty } = await twoNetworks();
    const body = { name: "Main", baseUrl: nerdgram.url, allowHttp: true, token: TOKEN, folder: "NerdPoll", baselineKeep: 0, tagFacts: [], cableCheck: false, planCheck: false, combined: { name: "Everything", networkIds: [hq, lab] } };
    const created = await admin.post("/api/nerdgram").send(body);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = created.body.consumer.id as number;
    const link = (path: string) => `${nerdgram.url}/edit/${path.split("/").map(encodeURIComponent).join("/")}`;

    // Nothing sent yet: nothing recorded.
    expect((await admin.get("/api/nerdgram/diagrams")).body.items).toEqual([]);

    const first = (await admin.post(`/api/nerdgram/${id}/sync`).send({})).body.results as Result[];
    expect(first).toEqual([
      { networkId: empty, networkName: "Empty", path: "NerdPoll/Empty.mmd", ok: true, message: "Skipped: no devices discovered yet." },
      { networkId: hq, networkName: "HQ", path: "NerdPoll/HQ.mmd", ok: true, message: "Sent 1 devices.", url: link("NerdPoll/HQ.mmd"), lint: { errors: 0, warnings: 0, messages: [] } },
      { networkId: lab, networkName: "Lab", path: "NerdPoll/Lab.mmd", ok: true, message: "Sent 1 devices.", url: link("NerdPoll/Lab.mmd"), lint: { errors: 0, warnings: 0, messages: [] } },
      { networkId: null, networkName: "Everything", path: "NerdPoll/Everything.mmd", ok: true, message: "Sent 2 devices from 2 networks.", combined: true, url: link("NerdPoll/Everything.mmd"), lint: { errors: 0, warnings: 0, messages: [] } },
    ]);
    let diagrams = (await admin.get("/api/nerdgram/diagrams")).body.items as Diagram[];
    expect(diagrams.map((item) => [item.networkName, item.path, item.status, item.devices, item.url !== null, item.combined])).toEqual([
      ["Empty", "NerdPoll/Empty.mmd", "skipped", 0, false, false],
      ["HQ", "NerdPoll/HQ.mmd", "ok", 1, true, false],
      ["Lab", "NerdPoll/Lab.mmd", "ok", 1, true, false],
      ["Everything", "NerdPoll/Everything.mmd", "ok", 2, true, true],
    ]);
    expect(diagrams[1]).toMatchObject({ consumerName: "Main", networkId: hq, url: link("NerdPoll/HQ.mmd"), message: "Sent 1 devices." });
    expect(diagrams[1]!.sentAt).not.toBeNull();
    expect(diagrams[0]!.sentAt).toBeNull();
    // Viewers cannot list them: they hold the NerdGram address.
    const { agent: viewer } = await userAgent(test!, admin);
    expect((await viewer.get("/api/nerdgram/diagrams")).status).toBe(403);
    expect((await viewer.get(`/api/nerdgram/${id}/preview?networkId=${hq}`)).status).toBe(403);

    // Renaming HQ renames its diagram in NerdGram, then sends to the new path.
    const hqNetwork = (await admin.get(`/api/networks/${hq}`)).body.network;
    const renamedNetwork = await admin.put(`/api/networks/${hq}`).send({ ...networkBody(hqNetwork), name: "HQ campus" });
    expect(renamedNetwork.status, JSON.stringify(renamedNetwork.body)).toBe(200);
    nerdgram.calls.length = 0;
    const second = (await admin.post(`/api/nerdgram/${id}/sync`).send({ networkId: hq })).body.results as Result[];
    expect(second[0]).toEqual({
      networkId: hq,
      networkName: "HQ campus",
      path: "NerdPoll/HQ campus.mmd",
      ok: true,
      message: "Renamed NerdPoll/HQ.mmd to NerdPoll/HQ campus.mmd in NerdGram. Sent 1 devices.",
      url: link("NerdPoll/HQ campus.mmd"),
      lint: { errors: 0, warnings: 0, messages: [] },
    });
    expect(nerdgram.calls.map((call) => call.url)).toEqual(["/api/v1/diagrams/rename", "/api/v1/generate/upsert", "/api/v1/generate/upsert"]);
    expect(nerdgram.calls[0]!.body).toEqual({ from: "NerdPoll/HQ.mmd", to: "NerdPoll/HQ campus.mmd", updateLinks: true });
    expect([...nerdgram.files].sort()).toEqual(["NerdPoll/Everything.mmd", "NerdPoll/HQ campus.mmd", "NerdPoll/Lab.mmd"]);

    // A folder change moves every diagram NerdGram holds, the combined one too.
    expect((await admin.put(`/api/nerdgram/${id}`).send({ ...body, token: undefined, folder: "Sites" })).status).toBe(200);
    const third = (await admin.post(`/api/nerdgram/${id}/sync`).send({})).body.results as Result[];
    expect(third.map((result) => result.message)).toEqual([
      "Skipped: no devices discovered yet.",
      "Renamed NerdPoll/HQ campus.mmd to Sites/HQ campus.mmd in NerdGram. Sent 1 devices.",
      "Renamed NerdPoll/Lab.mmd to Sites/Lab.mmd in NerdGram. Sent 1 devices.",
      "Renamed NerdPoll/Everything.mmd to Sites/Everything.mmd in NerdGram. Sent 2 devices from 2 networks.",
    ]);
    expect([...nerdgram.files].sort()).toEqual(["Sites/Everything.mmd", "Sites/HQ campus.mmd", "Sites/Lab.mmd"]);
    // Empty was never in NerdGram: its record follows the folder with no rename.
    diagrams = (await admin.get("/api/nerdgram/diagrams")).body.items as Diagram[];
    expect(diagrams.map((item) => item.path)).toEqual(["Sites/Empty.mmd", "Sites/HQ campus.mmd", "Sites/Lab.mmd", "Sites/Everything.mmd"]);

    // The old diagram gone from NerdGram: sent to the new path, and said so.
    nerdgram.files.delete("Sites/Lab.mmd");
    const labNetwork = (await admin.get(`/api/networks/${lab}`)).body.network;
    await admin.put(`/api/networks/${lab}`).send({ ...networkBody(labNetwork), name: "Lab east" });
    const gone = (await admin.post(`/api/nerdgram/${id}/sync`).send({ networkId: lab })).body.results as Result[];
    expect(gone[0]!.message).toBe("Sites/Lab.mmd was no longer in NerdGram. Sent 1 devices.");
    expect(nerdgram.files.has("Sites/Lab east.mmd")).toBe(true);

    // The new path taken in NerdGram: the old diagram is left, and the new one sent.
    nerdgram.files.add("Sites/Lab west.mmd");
    await admin.put(`/api/networks/${lab}`).send({ ...networkBody(labNetwork), name: "Lab west" });
    const taken = (await admin.post(`/api/nerdgram/${id}/sync`).send({ networkId: lab })).body.results as Result[];
    expect(taken[0]!.message).toBe("Sites/Lab west.mmd was already in NerdGram, so Sites/Lab east.mmd was left as it was. Sent 1 devices.");
    expect(nerdgram.files.has("Sites/Lab east.mmd")).toBe(true);

    // A diagram someone has open in NerdGram is not renamed, and nothing is sent: the next sync tries again.
    nerdgram.locked.add("Sites/HQ campus.mmd");
    await admin.put(`/api/networks/${hq}`).send({ ...networkBody(hqNetwork), name: "HQ north" });
    nerdgram.calls.length = 0;
    const locked = (await admin.post(`/api/nerdgram/${id}/sync`).send({ networkId: hq })).body.results as Result[];
    expect(locked[0]).toEqual({
      networkId: hq,
      networkName: "HQ north",
      path: "Sites/HQ north.mmd",
      ok: false,
      message: "Could not rename Sites/HQ campus.mmd to Sites/HQ north.mmd in NerdGram: NerdGram answered 423: Alex is editing this diagram.",
    });
    expect(nerdgram.calls.filter((call) => call.url === "/api/v1/generate/upsert").map((call) => call.body.path)).toEqual(["Sites/Everything.mmd"]);
    let hqRecord = ((await admin.get("/api/nerdgram/diagrams")).body.items as Diagram[]).find((item) => item.networkId === hq)!;
    expect(hqRecord).toMatchObject({ path: "Sites/HQ campus.mmd", status: "failed", url: link("Sites/HQ campus.mmd") });
    nerdgram.locked.clear();
    const unlocked = (await admin.post(`/api/nerdgram/${id}/sync`).send({ networkId: hq })).body.results as Result[];
    expect(unlocked[0]!.message).toBe("Renamed Sites/HQ campus.mmd to Sites/HQ north.mmd in NerdGram. Sent 1 devices.");
    hqRecord = ((await admin.get("/api/nerdgram/diagrams")).body.items as Diagram[]).find((item) => item.networkId === hq)!;
    expect(hqRecord).toMatchObject({ path: "Sites/HQ north.mmd", status: "ok" });

    // A deleted network's record goes with it; its diagram stays in NerdGram. Deleting the connection drops the rest.
    expect((await admin.delete(`/api/networks/${empty}`)).status).toBe(200);
    expect(((await admin.get("/api/nerdgram/diagrams")).body.items as Diagram[]).map((item) => item.networkName)).toEqual(["HQ north", "Lab west", "Everything"]);
    expect((await admin.delete(`/api/nerdgram/${id}`)).status).toBe(200);
    expect((await admin.get("/api/nerdgram/diagrams")).body.items).toEqual([]);
    expect(test!.ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM nerdgram_diagrams")!.n).toBe(0);
  });

  it("previews a network with nothing to send as a refusal, and a missing combined diagram as not found", async () => {
    const nerdgram = await workspaceNerdGram();
    const { admin, empty } = await twoNetworks();
    const created = await admin.post("/api/nerdgram").send({ name: "Main", baseUrl: nerdgram.url, allowHttp: true, token: TOKEN, baselineKeep: 0, tagFacts: [], cableCheck: false, planCheck: false });
    const id = created.body.consumer.id as number;
    const nothing = await admin.get(`/api/nerdgram/${id}/preview?networkId=${empty}`);
    expect(nothing.status).toBe(409);
    expect(nothing.body.error).toBe("Nothing to send: no devices discovered yet.");
    const noCombined = await admin.get(`/api/nerdgram/${id}/preview?combined=true`);
    expect(noCombined.status).toBe(404);
    expect(noCombined.body.error).toBe("This connection has no combined diagram.");
    expect((await admin.get(`/api/nerdgram/999/preview?networkId=${empty}`)).status).toBe(404);
    expect(nerdgram.calls).toEqual([]);
  });
});

/** The fields PUT /api/networks/:id takes, from a network as GET returns it. */
function networkBody(network: Record<string, unknown>): Record<string, unknown> {
  return {
    name: network.name,
    targets: network.targets,
    snmpCredentialIds: network.snmpCredentialIds,
  };
}
