// NerdGram's checks and pictures (#128): after each sync NerdPoll asks NerdGram to lint the diagram it
// wrote and keeps the counts and the first messages; the Diagrams dialog shows the diagram as NerdGram
// draws it, fetched with the connection's token, kept for 10 minutes, and served so a script in it never runs.
import { afterEach, describe, expect, it } from "vitest";
import { FAKE_PNG, listenFakeNerdgram } from "./fakeNerdgram.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, syntheticDevice, type FakeAgent, type TestApp } from "./helpers.js";

const TOKEN = "ngp_placeholder_token_for_lint";

let test: TestApp | undefined;
let nerdgram: Awaited<ReturnType<typeof listenFakeNerdgram>> | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
  await nerdgram?.close();
  nerdgram = undefined;
});

type Lint = { errors: number; warnings: number; messages: { ruleId: string; severity: string; message: string; line: number }[] };
type Result = { networkName: string; path: string; ok: boolean; message: string; lint?: Lint };
type Diagram = { id: number; networkName: string; path: string; lint: (Lint & { checkedAt: string }) | null };

const device = (name: string, ip: string) =>
  syntheticDevice({
    sysName: `${name}.example.com`,
    sysObjectId: "1.3.6.1.4.1.9.1.1",
    sysDescr: "Cisco IOS Software, Version 15.2",
    interfaces: [{ ifIndex: 1, name: "Gi0/1", ip }],
  });

async function setup() {
  const agents: Record<string, FakeAgent> = { "192.0.2.1": device("core1", "192.0.2.1"), "192.0.2.2": device("sw1", "192.0.2.2") };
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory(agents) });
  nerdgram = await listenFakeNerdgram({ [TOKEN]: "read-write" });
  const admin = await adminAgent(test);
  const cred = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: agents["192.0.2.1"]!.community } });
  const network = (await admin.post("/api/networks").send({ name: "HQ", targets: "192.0.2.1, 192.0.2.2", snmpCredentialIds: [cred.body.credential.id] })).body.network.id as number;
  await admin.post(`/api/networks/${network}/scan`).send();
  await test.ctx.discovery.idle();
  const created = await admin
    .post("/api/nerdgram")
    .send({ name: "Main", baseUrl: nerdgram.url, allowHttp: true, token: TOKEN, autoSync: false, baselineKeep: 0, tagFacts: [] });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const id = created.body.consumer.id as number;
  const sync = async () => (await admin.post(`/api/nerdgram/${id}/sync`).send({})).body.results as Result[];
  const diagrams = async () => (await admin.get("/api/nerdgram/diagrams")).body.items as Diagram[];
  return { admin, id, network, sync, diagrams };
}

const path = "NerdPoll/HQ.mmd";

describe("NerdGram's checks after each sync (#128)", () => {
  it("keeps the counts and the first messages, errors first, and says what was found", async () => {
    const { sync, diagrams } = await setup();
    expect((await diagrams()).length).toBe(0);

    // A clean diagram: counted, and nothing more to say.
    let results = await sync();
    expect(results[0]).toMatchObject({ ok: true, message: "Sent 2 devices.", lint: { errors: 0, warnings: 0, messages: [] } });
    let [diagram] = await diagrams();
    expect(diagram!.lint).toMatchObject({ errors: 0, warnings: 0, messages: [] });
    expect(Date.parse(diagram!.lint!.checkedAt)).not.toBeNaN();
    expect(nerdgram!.state.calls.some((call) => call.method === "GET" && call.url === `/api/v1/lint?path=${encodeURIComponent(path)}`)).toBe(true);

    // Someone adds a click link to a diagram NerdGram does not hold, after the generated block; NerdGram's
    // broken-click rule finds it. Six more problems come from an edit NerdGram's checks dislike.
    const file = nerdgram!.state.files.get(path)!;
    file.text += 'click core1 "NerdPoll/Gone.mmd"\n';
    const line = file.text.split("\n").length - 1;
    nerdgram!.state.lint.set(path, [
      { ruleId: "duplicate-sibling", severity: "warning", message: "Duplicate sibling A.", line: 2 },
      { ruleId: "parse", severity: "error", message: "Parse error on line 3.", line: 3 },
      { ruleId: "empty-node", severity: "warning", message: "Empty node one.", line: 4 },
      { ruleId: "empty-node", severity: "warning", message: "Empty node two.", line: 5 },
      { ruleId: "empty-node", severity: "warning", message: "Empty node three.", line: 6 },
      { ruleId: "empty-node", severity: "warning", message: "Empty node four.", line: 7 },
    ]);
    results = await sync();
    expect(results[0]!.ok).toBe(true);
    expect(results[0]!.message).toBe("Sent 2 devices. NerdGram's checks found 1 error and 6 warnings.");
    expect(results[0]!.lint!.errors).toBe(1);
    expect(results[0]!.lint!.warnings).toBe(6);
    // Five are kept: the error first, then the warnings in NerdGram's order.
    expect(results[0]!.lint!.messages.map((item) => item.message)).toEqual([
      "Parse error on line 3.",
      "Gone.mmd isn't in this library. Use Link to diagram to pick a diagram in this library, or Repair links if the file was renamed.",
      "Duplicate sibling A.",
      "Empty node one.",
      "Empty node two.",
    ]);
    expect(results[0]!.lint!.messages[1]).toEqual({ ruleId: "broken-click", severity: "warning", message: expect.any(String), line });
    [diagram] = await diagrams();
    expect(diagram!.lint).toMatchObject({ errors: 1, warnings: 6 });
    expect(diagram!.lint!.messages).toEqual(results[0]!.lint!.messages);

    // Only warnings: said as such, and stored.
    nerdgram!.state.lint.set(path, []);
    results = await sync();
    expect(results[0]!.message).toBe("Sent 2 devices. Unchanged in NerdGram. NerdGram's checks found 1 warning.");
    [diagram] = await diagrams();
    expect(diagram!.lint).toMatchObject({ errors: 0, warnings: 1 });
  });

  it("leaves the send a success, and the last counts, when NerdGram's checks fail", async () => {
    const { sync, diagrams } = await setup();
    nerdgram!.state.lint.set(path, [{ ruleId: "parse", severity: "error", message: "Parse error.", line: 1 }]);
    await sync();
    nerdgram!.state.lintFails = 1;
    const results = await sync();
    expect(results[0]).toMatchObject({ ok: true, message: "Sent 2 devices. Unchanged in NerdGram. Could not run NerdGram's checks: NerdGram answered 500: Lint failed." });
    expect(results[0]!.lint).toBeUndefined();
    const [diagram] = await diagrams();
    expect(diagram!.lint).toMatchObject({ errors: 1, warnings: 0 });
  });
});

describe("Pictures NerdGram draws (#128)", () => {
  it("serves the SVG sandboxed, as PNG too, keeps it 10 minutes per text, and says when NerdGram is busy", async () => {
    const { admin, sync, diagrams } = await setup();
    await sync();
    const [diagram] = await diagrams();
    const url = `/api/nerdgram/diagrams/${diagram!.id}/picture`;

    const svg = await admin.get(url).buffer(true).parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => done(null, Buffer.concat(chunks)));
    });
    expect(svg.status).toBe(200);
    expect(svg.headers["content-type"]).toMatch(/^image\/svg\+xml/);
    expect(svg.headers["content-security-policy"]).toBe("default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox");
    expect(svg.headers["x-content-type-options"]).toBe("nosniff");
    expect(svg.headers["cache-control"]).toBe("private, no-store");
    expect(svg.headers["content-disposition"]).toBe('inline; filename="HQ.svg"');
    const text = (svg.body as Buffer).toString("utf8");
    expect(text).toContain("core1");
    expect(text).toContain("<script>");
    expect(nerdgram!.state.renders).toBe(1);
    const render = nerdgram!.state.calls.find((call) => call.url.startsWith("/api/v1/render"))!;
    expect(render.url).toBe(`/api/v1/render?path=${encodeURIComponent(path)}&format=svg`);

    // Shown again: kept, so NerdGram draws nothing.
    expect((await admin.get(url)).status).toBe(200);
    expect(nerdgram!.state.renders).toBe(1);

    const png = await admin.get(`${url}?format=png`).buffer(true).parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => done(null, Buffer.concat(chunks)));
    });
    expect(png.status).toBe(200);
    expect(png.headers["content-type"]).toBe("image/png");
    expect(png.headers["content-disposition"]).toBe('inline; filename="HQ.png"');
    expect(Buffer.compare(png.body as Buffer, FAKE_PNG)).toBe(0);
    expect(nerdgram!.state.renders).toBe(2);

    // A sync that changes the diagram draws it anew.
    test!.ctx.db.run("UPDATE nerdgram_diagrams SET mermaid_hash = 'changed' WHERE id = ?", [diagram!.id]);
    nerdgram!.state.renderBusy = 1;
    const busy = await admin.get(url);
    expect(busy.status).toBe(429);
    expect(busy.body).toMatchObject({ code: "rate_limited", error: "NerdGram is busy; try again in 12 seconds.", details: { retryAfter: 12 } });
    expect((await admin.get(url)).status).toBe(200);
    expect(nerdgram!.state.renders).toBe(3);

    // A format it does not draw, a diagram it does not know, and one NerdGram no longer has.
    expect((await admin.get(`${url}?format=pdf`)).status).toBe(400);
    expect((await admin.get(`${url}?size=2`)).status).toBe(400);
    expect((await admin.get("/api/nerdgram/diagrams/9999/picture")).status).toBe(404);
    test!.ctx.db.run("UPDATE nerdgram_diagrams SET mermaid_hash = 'moved' WHERE id = ?", [diagram!.id]);
    nerdgram!.state.files.delete(path);
    const gone = await admin.get(url);
    expect(gone.status).toBe(404);
    expect(gone.body.error).toBe(`NerdGram no longer has ${path}. Sync it again, or look for it in NerdGram.`);
  });

  it("refuses a diagram NerdGram never took, and a picture that is not what was asked for", async () => {
    const { admin, id, sync, diagrams } = await setup();
    await sync();
    const [diagram] = await diagrams();
    test!.ctx.db.run("UPDATE nerdgram_diagrams SET sent_at = NULL WHERE id = ?", [diagram!.id]);
    const never = await admin.get(`/api/nerdgram/diagrams/${diagram!.id}/picture`);
    expect(never.status).toBe(409);
    expect(never.body.error).toBe("NerdGram does not have this diagram yet. Sync it first.");
    expect(nerdgram!.state.renders).toBe(0);

    // A NerdGram that answers with HTML where an SVG was asked for is refused, never passed on.
    test!.ctx.db.run("UPDATE nerdgram_diagrams SET sent_at = ? WHERE id = ?", [new Date().toISOString(), diagram!.id]);
    const { createServer } = await import("node:http");
    const odd = createServer((_req, res) => {
      res.setHeader("Content-Type", "text/html");
      res.end("<script>alert(1)</script>");
    });
    await new Promise<void>((resolve) => odd.listen(0, "127.0.0.1", resolve));
    const port = (odd.address() as { port: number }).port;
    test!.ctx.db.run("UPDATE consumers SET base_url = ? WHERE id = ?", [`http://127.0.0.1:${port}`, id]);
    const html = await admin.get(`/api/nerdgram/diagrams/${diagram!.id}/picture`);
    expect(html.status).toBe(502);
    expect(html.body.error).toBe("NerdGram answered with text/html, not image/svg+xml.");
    await new Promise((resolve) => odd.close(resolve));
  });
});
