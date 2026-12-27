// What NerdPoll says and does at the edges of a NerdGram connection, as the released NerdGram behaves:
// pictures get a page color (#211),
// what a sync says it did (#213), why NerdGram could not be reached (#214), and the address for links (#215).
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectionProblem } from "../src/consumers/nerdgram.js";
import { DARK_PAGE, LIGHT_PAGE, lightness, withPage } from "../src/consumers/nerdgramPicture.js";
import { listenFakeNerdgram } from "./fakeNerdgram.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, type FakeAgent, type TestApp } from "./helpers.js";

const TOKEN = "ngp_placeholder_token_for_connection";

let test: TestApp | undefined;
let nerdgram: Awaited<ReturnType<typeof listenFakeNerdgram>> | undefined;
const servers: Server[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await test?.close();
  test = undefined;
  await nerdgram?.close();
  nerdgram = undefined;
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

type Result = { networkName: string; path: string; ok: boolean; message: string; url?: string; baseline?: { name: string } };

const device = (name: string, ip: string): FakeAgent =>
  syntheticDevice({ sysName: `${name}.example.com`, sysObjectId: "1.3.6.1.4.1.9.1.1", sysDescr: "Cisco IOS Software, Version 15.2", interfaces: [{ ifIndex: 1, name: "Gi0/1", ip }] });

/** Branch (branch1) and HQ (core1) scanned. Empty has no device, so it is never sent. */
async function setup(options: Record<string, unknown> = {}) {
  const agents: Record<string, FakeAgent> = {
    "192.0.2.1": device("core1", "192.0.2.1"),
    "192.0.2.2": device("branch1", "192.0.2.2"),
  };
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory(agents) });
  nerdgram = await listenFakeNerdgram({ [TOKEN]: "read-write" });
  const admin = await adminAgent(test);
  const cred = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: agents["192.0.2.1"]!.community } });
  const make = async (name: string, targets: string) =>
    (await admin.post("/api/networks").send({ name, targets, snmpCredentialIds: [cred.body.credential.id] })).body.network.id as number;
  const branch = await make("Branch", "192.0.2.2");
  const hq = await make("HQ", "192.0.2.1");
  const empty = await make("Empty", "192.0.2.9");
  for (const id of [branch, hq]) {
    await admin.post(`/api/networks/${id}/scan`).send();
    await test.ctx.discovery.idle();
  }
  const body = { name: "Main", baseUrl: nerdgram.url, allowHttp: true, token: TOKEN, autoSync: false, baselineKeep: 0, tagFacts: [], ...options };
  const created = await admin.post("/api/nerdgram").send(body);
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const id = created.body.consumer.id as number;
  const sync = async (networkId?: number) => (await admin.post(`/api/nerdgram/${id}/sync`).send(networkId ? { networkId } : {})).body.results as Result[];
  const last = async () => (await admin.get("/api/nerdgram")).body.items[0].lastSyncMessage as string;
  return { admin, id, branch, hq, empty, body, sync, last };
}

const svgOf = (inner: string, root = `<svg id="nerdgram-render" viewBox="4 -50 1454.5 968" data-note="a > b">`) => `${root}${inner}</svg>`;

describe("a page color for NerdGram's pictures (#211)", () => {
  it("puts a dark page behind light ink and a white one behind dark ink, in every form NerdGram draws", () => {
    const page = (fill: string) => `data-note="a > b"><rect x="4" y="-50" width="1454.5" height="968" fill="${fill}"/>`;
    // Since 3.5: attributes. The > in an attribute of the root does not end it.
    expect(withPage(svgOf('<g class="edgePaths" fill="none" stroke="#d3d3d3"></g>'))).toContain(page(DARK_PAGE));
    expect(withPage(svgOf('<g class="edgePaths" fill="none" stroke="#333333"></g>'))).toContain(page(LIGHT_PAGE));
    // Before: a style sheet, whose line color can be a name.
    expect(withPage(svgOf("<style>#nerdgram-render{font-size:16px;fill:#ccc;}#nerdgram-render .flowchart-link{stroke:lightgrey;fill:none;}</style>"))).toContain(page(DARK_PAGE));
    expect(withPage(svgOf("<style>#nerdgram-render{font-size:16px;fill:#333;}</style>"))).toContain(page(LIGHT_PAGE));
    // Nothing that says what the ink is: white, as a browser's page.
    expect(withPage(svgOf("<g/>"))).toContain(page(LIGHT_PAGE));
  });

  it("leaves a picture it cannot measure as it was", () => {
    for (const svg of ["<svg><g/></svg>", '<svg viewBox="0 0 10"><g/></svg>', '<svg viewBox="0 0 10 10"/>', "not a picture"]) expect(withPage(svg)).toBe(svg);
  });

  it("reads colors as NerdGram writes them", () => {
    expect(lightness("#fff")).toBeCloseTo(1);
    expect(lightness("rgb(0, 0, 0)")).toBe(0);
    expect(lightness("LightGrey")).toBeGreaterThan(0.5);
    for (const color of ["none", "currentColor", "var(--ink)", "constructor", "#12"]) expect(lightness(color)).toBeNull();
  });

  it("serves the SVG with its page", async () => {
    const { admin, hq, sync } = await setup();
    await sync();
    const diagrams = (await admin.get("/api/nerdgram/diagrams")).body.items as { id: number; networkId: number }[];
    const url = `/api/nerdgram/diagrams/${diagrams.find((item) => item.networkId === hq)!.id}/picture`;
    const read = async () =>
      ((await admin.get(url).buffer(true).parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => done(null, Buffer.concat(chunks)));
      })).body as Buffer).toString("utf8");
    expect(await read()).toMatch(/^<svg [^>]*><rect x="0" y="0" width="320" height="\d+" fill="#333333"\/>/);
    // A diagram in a light theme.
    nerdgram!.state.ink = "#333333";
    test!.ctx.db.run("UPDATE nerdgram_diagrams SET mermaid_hash = 'changed'");
    expect(await read()).toContain('fill="#ffffff"/>');
  });
});

describe("what a sync says (#213)", () => {
  it("counts the networks it sent, and those it skipped apart", async () => {
    const { sync, last } = await setup();
    expect((await sync()).map((result) => result.message)).toContain("Sent 1 device.");
    expect(await last()).toBe("Sent 2 networks. Skipped 1 network with nothing to draw.");
  });

  it("names a baseline apart from one named in the same second", async () => {
    const { hq, sync } = await setup({ baselineKeep: 30 });
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-05-04T10:00:00Z") });
    const first = (await sync(hq))[0]!.baseline!.name;
    test!.ctx.db.run("UPDATE devices SET sys_name = 'core9.example.com' WHERE network_id = ?", [hq]);
    const second = (await sync(hq))[0]!;
    expect(second.baseline?.name).toBe(`${first} (2)`);
    expect(second.message).toContain(`Named NerdGram baseline "${first} (2)".`);
  });

  it("says a NerdGram before 3.5.0 cannot tag devices", async () => {
    const { hq, sync } = await setup({ tagFacts: ["role", "vendor"] });
    nerdgram!.state.readsTags = false;
    const [result] = await sync(hq);
    expect(result).toMatchObject({ ok: true });
    expect(result!.message).toBe("Sent 1 device. Could not set NerdPoll tags: This NerdGram cannot tag devices. Update it to 3.5.0 or later, or untick Tag diagrams with NerdPoll facts.");
  });

  it("fails when another app answers, and records no diagram", async () => {
    const { admin, id, body, sync } = await setup();
    const other = createServer((req, res) => {
      req.resume();
      res.setHeader("Content-Type", "application/json");
      res.end('{"status":"ok"}');
    });
    servers.push(other);
    await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
    expect((await admin.put(`/api/nerdgram/${id}`).send({ ...body, baseUrl: url })).status).toBe(200);
    const results = (await sync()).filter((result) => result.networkName !== "Empty");
    for (const result of results) expect(result).toMatchObject({ ok: false, message: expect.stringContaining("The answer did not name the diagram, so another app may answer at this address.") });
    expect((await admin.get("/api/nerdgram/diagrams")).body.items.every((item: { sentAt: string | null }) => item.sentAt === null)).toBe(true);
  });
});

describe("why NerdGram could not be reached (#214)", () => {
  const failed = (cause: unknown) => connectionProblem(Object.assign(new TypeError("fetch failed"), { cause }));

  it("says each reason in words", () => {
    expect(failed({ code: "ECONNREFUSED" })).toBe("nothing listens there");
    expect(failed({ errors: [{ code: "ECONNREFUSED" }, { code: "ECONNREFUSED" }] })).toBe("nothing listens there");
    expect(failed({ code: "ENOTFOUND" })).toBe("the name does not resolve");
    expect(failed({ code: "ERR_TLS_CERT_ALTNAME_INVALID" })).toBe("its certificate is for another name");
    expect(failed({ code: "CERT_HAS_EXPIRED" })).toBe("its certificate has expired");
    expect(failed({ code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE" })).toBe("its certificate is not trusted (UNABLE_TO_VERIFY_LEAF_SIGNATURE)");
    expect(failed({ code: "DEPTH_ZERO_SELF_SIGNED_CERT" })).toBe("its certificate is not trusted (DEPTH_ZERO_SELF_SIGNED_CERT)");
    expect(failed({ code: "EPROTO" })).toBe("the connection failed (EPROTO)");
    expect(failed(undefined)).toBe("the connection failed");
    expect(failed({ message: "bad port" })).toBe("web clients never use that port");
    expect(connectionProblem(Object.assign(new Error("x"), { name: "TimeoutError" }))).toBe("the request timed out");
  });

  it("answers Test with the reason, for a closed port and a redirect", async () => {
    const { admin, id, body } = await setup();
    const redirect = createServer((_req, res) => res.writeHead(301, { Location: "https://nerdgram.example.com/" }).end());
    servers.push(redirect);
    await new Promise<void>((resolve) => redirect.listen(0, "127.0.0.1", resolve));
    const at = async (port: number) => {
      const baseUrl = `http://127.0.0.1:${port}`;
      await admin.put(`/api/nerdgram/${id}`).send({ ...body, baseUrl });
      const answer = await admin.post(`/api/nerdgram/${id}/test`).send({});
      return JSON.stringify(answer.body);
    };
    const port = (redirect.address() as AddressInfo).port;
    expect(await at(port)).toContain(`Could not reach NerdGram at http://127.0.0.1:${port}: it redirects to another address, which NerdPoll does not follow.`);
    redirect.closeAllConnections();
    await new Promise<void>((resolve) => redirect.close(() => resolve()));
    servers.length = 0;
    expect(await at(port)).toContain(`Could not reach NerdGram at http://127.0.0.1:${port}: nothing listens there.`);
  });
});

describe("the address for links (#215)", () => {
  it("starts every link with it, sends nothing there, and falls back to the connection's own", async () => {
    const { admin, id, hq, body, sync } = await setup({ linkUrl: "https://nerdgram.example.com/" });
    expect((await admin.get("/api/nerdgram")).body.items[0]).toMatchObject({ baseUrl: nerdgram!.url, linkUrl: "https://nerdgram.example.com" });
    const [result] = await sync(hq);
    // Sent to the connection's address: the link address does not exist.
    expect(result).toMatchObject({ ok: true, message: "Sent 1 device." });
    expect(result!.url).toMatch(/^https:\/\/nerdgram\.example\.com\//);
    const diagram = async () => ((await admin.get("/api/nerdgram/diagrams")).body.items as { url: string; networkId: number }[]).find((item) => item.networkId === hq)!.url;
    expect(await diagram()).toBe(result!.url);
    const topology = (await admin.get(`/api/networks/${hq}/topology`)).text;
    expect(topology).toContain("https://nerdgram.example.com/");
    expect(topology).not.toContain(nerdgram!.url);

    expect((await admin.put(`/api/nerdgram/${id}`).send({ ...body, linkUrl: "" })).body.consumer.linkUrl).toBe("");
    expect((await diagram()).startsWith(`${nerdgram!.url}/`)).toBe(true);
  });

  it("refuses what is not a web address", async () => {
    const { admin, id, body } = await setup();
    for (const linkUrl of ["javascript:alert(1)", "ftp://nerdgram.example.com", "nerdgram", "https://user:pass@nerdgram.example.com"]) {
      const answer = await admin.put(`/api/nerdgram/${id}`).send({ ...body, linkUrl });
      expect(answer.status, linkUrl).toBe(400);
      expect(answer.body.error, linkUrl).toMatch(/^linkUrl: /);
      expect(answer.body.error).not.toContain("pass");
    }
  });
});
