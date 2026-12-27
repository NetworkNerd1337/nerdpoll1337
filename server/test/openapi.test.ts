// GET /api/openapi.json: every route in docs/api.md, with the parameters and body its own zod schema takes, and what
// an API token may call. The list of routes is generated; this fails while it is out of date.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { CATALOG } from "../src/openapi/catalog.js";
import { openApiDocument, tokenMayCall } from "../src/openapi/document.js";
import { adminAgent, apiToken, makeTestApp, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

type Operation = { operationId: string; security: Record<string, unknown>[]; parameters: { name: string; in: string; required: boolean; schema: Record<string, unknown> }[]; requestBody?: { required: boolean; content: Record<string, { schema: Record<string, any> }> }; responses: Record<string, unknown> };
const paths = openApiDocument("x").paths as unknown as Record<string, Record<string, Operation>>;
const operations = Object.entries(paths).flatMap(([path, methods]) => Object.entries(methods).map(([method, operation]) => ({ path, method, operation })));

describe("the OpenAPI document", () => {
  it("is generated from docs/api.md and the routes as they are now", async () => {
    // @ts-expect-error A script of the repository, in plain JavaScript.
    const { CATALOG: file, catalogSource } = (await import("../../scripts/embed-api-catalog.mjs")) as { CATALOG: string; catalogSource: () => string };
    expect(readFileSync(file, "utf8") === catalogSource(), "Run: node scripts/embed-api-catalog.mjs").toBe(true);
  });

  it("has a schema for every route that checks a query or a body", () => {
    // Every parseWith(…, req.query | req.body) of the route files is in the document, but for a query that must be empty.
    const missing = CATALOG.filter((route) => ["POST", "PUT", "PATCH"].includes(route.method) && !route.body).map((route) => `${route.method} ${route.path}`);
    expect(missing.sort()).toEqual([
      "POST /api/auth/logout",
      "POST /api/cluster/leave",
      "POST /api/crypto/cbom/imports",
      "POST /api/crypto/scans/:id/cancel",
      "POST /api/devices/:id/clear-host-key",
      "POST /api/feeds/:id/test",
      "POST /api/https/off",
      "POST /api/https/on",
      "POST /api/https/renew",
      "POST /api/mcp",
      "POST /api/nerdgram/:id/cabling/check",
      "POST /api/nerdgram/:id/ipplans/check",
      "POST /api/nerdgram/:id/test",
      "POST /api/networks/:id/scan",
      "POST /api/profile/sessions/revoke-others",
      "POST /api/scans/:id/cancel",
      "POST /api/users/:id/mfa/reset",
      "POST /api/users/:id/unlock",
      "POST /api/webhooks/:id/test",
    ]);
    expect(operations).toHaveLength(CATALOG.length);
    expect(new Set(operations.map(({ operation }) => operation.operationId)).size).toBe(CATALOG.length);
    for (const { path, operation } of operations) {
      const named = [...path.matchAll(/\{(\w+)\}/g)].map((match) => match[1]);
      expect(operation.parameters.filter((item) => item.in === "path").map((item) => item.name), path).toEqual(named);
    }
  });

  it("describes a request as the server checks it", () => {
    const list = paths["/api/devices"]!.get!.parameters;
    expect(list.find((item) => item.name === "status")).toMatchObject({ in: "query", required: false, schema: { enum: ["up", "reachable", "unreachable"] } });
    expect(list.find((item) => item.name === "pageSize")!.schema).toMatchObject({ type: "integer", default: 25, minimum: 5, maximum: 200 });
    const network = paths["/api/networks"]!.post!.requestBody!;
    expect(network.required).toBe(true);
    expect(network.content["application/json"]!.schema).toMatchObject({ type: "object", required: ["name"], additionalProperties: false });
    expect(network.content["application/json"]!.schema.properties.targets).toMatchObject({ type: "string" });
    expect(Object.keys((paths["/api/devices/export.csv"]!.get!.responses["2XX"] as { content: object }).content)).toEqual(["text/csv"]);
  });

  it("is given to anyone signed in, by version, and says which routes refuse an API token", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const anonymous = (await import("supertest")).default(test.app);
    const { secret } = await apiToken(test, admin, "viewer");
    const res = await anonymous.get("/api/openapi.json").set("Authorization", `Bearer ${secret}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ openapi: "3.1.0", info: { title: "NerdPoll1337 API", version: "0.0.0-test" }, servers: [{ url: "/" }] });
    expect((await anonymous.get("/api/openapi.json")).status).toBe(401);

    // What it says of tokens is what the server does: an admin token gets past the door where it says so, and nowhere else.
    const token = (await apiToken(test, admin, "admin")).secret;
    const wrong: string[] = [];
    for (const route of CATALOG.filter((item) => item.who !== "anyone")) {
      const method = route.method.toLowerCase() as "get";
      const answer = await anonymous[method](route.path.replace(/:\w+/g, "999")).set("Authorization", `Bearer ${token}`).send({});
      const refused = answer.status === 403 && /API token cannot be used here/.test(answer.body.error);
      if (refused === tokenMayCall(route.method, route.path)) wrong.push(`${route.method} ${route.path}: ${answer.status}`);
    }
    expect(wrong).toEqual([]);
  });
});
