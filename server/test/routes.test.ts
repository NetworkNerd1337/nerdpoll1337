// The route contract. scripts/check-routes.mjs keeps the table in docs/api.md
// equal to the routes the server registers; this suite checks that the server
// enforces the table's "Who" column, and covers routes no other suite calls.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import type { SnmpClientFactory } from "../src/discovery/snmp.js";
import { totp } from "../src/security/totp.js";
import { adminAgent, apiToken, fakeSnmpFactory, makeTestApp, signIn, signInAdmin, syntheticDevice, userAgent, type TestApp } from "./helpers.js";

type Who = "anyone" | "user" | "operator" | "admin" | "scan";
type DocumentedRoute = { method: "get" | "post" | "put" | "patch" | "delete"; path: string; who: Who };

/** The route table in docs/api.md. */
function documentedRoutes(): DocumentedRoute[] {
  const text = readFileSync(new URL("../../docs/api.md", import.meta.url), "utf8");
  const routes: DocumentedRoute[] = [];
  for (const line of text.split("\n")) {
    const match = line.match(/^\|\s*`(GET|POST|PUT|PATCH|DELETE) (\/api\/[^`\s]*)`\s*\|\s*([^|]+?)\s*\|/);
    if (match) routes.push({ method: match[1]!.toLowerCase() as DocumentedRoute["method"], path: match[2]!, who: match[3] as Who });
  }
  return routes;
}

const ROUTES = documentedRoutes();
const concrete = (path: string) => path.replace(/:\w+/g, "1");

const CORE = syntheticDevice({
  sysName: "core1.example.com",
  sysObjectId: "1.3.6.1.4.1.9.1.2494",
  sysDescr: "Cisco IOS Software, IOS-XE Software, Version 17.9.4",
  interfaces: [
    { ifIndex: 1, name: "GigabitEthernet1/0/1", ip: "192.0.2.1" },
    { ifIndex: 2, name: "GigabitEthernet1/0/2" },
    { ifIndex: 3, name: "GigabitEthernet1/0/3" },
  ],
  lldp: [{ localPort: 2, remoteName: "access1.example.com", remotePort: "Ethernet1", remoteIp: "192.0.2.2" }],
  cdp: [{ ifIndex: 3, remoteName: "dist1.example.com", remotePort: "GigabitEthernet0/1", remoteIp: "198.51.100.7" }],
});
const ACCESS = syntheticDevice({
  sysName: "access1.example.com",
  sysObjectId: "1.3.6.1.4.1.30065.1.3011",
  sysDescr: "Arista Networks EOS version 4.30.1F",
  interfaces: [{ ifIndex: 1, name: "Ethernet1", ip: "192.0.2.2" }],
});

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

/** An admin, a Lab credential, and one network over the given targets. */
async function withNetwork(targets: string, extra: Record<string, unknown> = {}, snmpFactory?: SnmpClientFactory) {
  test = await makeTestApp({ snmpFactory: snmpFactory ?? fakeSnmpFactory({ "192.0.2.1": CORE, "192.0.2.2": ACCESS }) });
  const admin = await adminAgent(test);
  const credential = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: CORE.community } });
  expect(credential.status).toBe(201);
  const network = await admin.post("/api/networks").send({ name: "Lab", site: "HQ", targets, snmpCredentialIds: [credential.body.credential.id], ...extra });
  expect(network.status).toBe(201);
  return { admin, credentialId: credential.body.credential.id as number, networkId: network.body.network.id as number };
}

describe("route contract", () => {
  it("the table in docs/api.md is readable and uses only known roles", () => {
    expect(ROUTES.length).toBeGreaterThan(50);
    for (const route of ROUTES) expect(["anyone", "user", "operator", "admin", "scan"]).toContain(route.who);
  });

  it("refuses every route that needs a sign-in to an anonymous caller", async () => {
    test = await makeTestApp();
    const anonymous = (await import("supertest")).default(test.app);
    const wrong: string[] = [];
    for (const route of ROUTES.filter((item) => item.who !== "anyone")) {
      const res = await anonymous[route.method](concrete(route.path)).send({});
      if (res.status !== 401) wrong.push(`${route.method.toUpperCase()} ${route.path}: ${res.status}`);
    }
    expect(wrong).toEqual([]);
  });

  it("refuses admin and operator routes, and scan routes unless allowed, to a viewer", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const { agent: viewer } = await userAgent(test, admin);
    const wrong: string[] = [];
    for (const route of ROUTES.filter((item) => item.who === "admin" || item.who === "operator" || item.who === "scan")) {
      const res = await viewer[route.method](concrete(route.path)).send({});
      if (res.status !== 403) wrong.push(`${route.method.toUpperCase()} ${route.path}: ${res.status}`);
    }
    // Read-only user routes answer a viewer.
    for (const route of ROUTES.filter((item) => item.who === "user" && item.method === "get")) {
      const res = await viewer.get(concrete(route.path));
      if (res.status === 401 || res.status === 403) wrong.push(`${route.method.toUpperCase()} ${route.path}: ${res.status}`);
    }
    expect(wrong).toEqual([]);

    // With viewer scans allowed, the scan routes get past the role check (no such network or scan).
    expect((await admin.put("/api/settings").send({ allowUserScans: true })).status).toBe(200);
    for (const route of ROUTES.filter((item) => item.who === "scan")) {
      const res = await viewer[route.method](concrete(route.path)).send({});
      expect(res.status, `${route.method.toUpperCase()} ${route.path}`).toBe(404);
    }
  });

  it("lets an operator (#285) call the operator routes and refuses it every admin route", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const { agent: operator } = await userAgent(test, admin, "olga", "operator");
    expect(ROUTES.filter((item) => item.who === "operator").length).toBeGreaterThan(0);
    const wrong: string[] = [];
    for (const route of ROUTES.filter((item) => item.who !== "anyone")) {
      if (route.who === "user" && route.method !== "get") continue;
      const res = await operator[route.method](concrete(route.path)).send({});
      const refused = route.who === "admin" || route.who === "scan";
      if (res.status === 401 || (res.status === 403) !== refused) wrong.push(`${route.method.toUpperCase()} ${route.path}: ${res.status}`);
    }
    expect(wrong).toEqual([]);

    // The switch for viewers counts for an operator too.
    expect((await admin.put("/api/settings").send({ allowUserScans: true })).status).toBe(200);
    for (const route of ROUTES.filter((item) => item.who === "scan")) {
      expect((await operator[route.method](concrete(route.path)).send({})).status, `${route.method.toUpperCase()} ${route.path}`).toBe(404);
    }
  });
});

/**
 * Routes an API token can never reach, as docs/api.md says: sign-in and out,
 * the caller's profile, the single sign-on settings (#135), and changes to users, API tokens, and the cluster (#162),
 * but for a switchover; GET /api/auth/me excepted. Of the polling agents (#204), it reaches the list and the file. The OpenAPI document says the same (openapi.test.ts).
 */
const sessionOnly = (route: DocumentedRoute) =>
  (/^\/api\/(auth|profile|settings\/oidc)(\/|$)/.test(route.path) && !(route.method === "get" && route.path === "/api/auth/me")) ||
  (/^\/api\/(users|tokens|cluster)(\/|$)/.test(route.path) && route.method !== "get" && route.path !== "/api/cluster/switchover") ||
  (route.path.startsWith("/api/agents") && !["/api/agents", "/api/agents/package"].includes(route.path)) ||
  (route.path === "/api/agents" && route.method !== "get");

describe("route contract for API tokens", () => {
  it("documents the session-only routes in docs/api.md", () => {
    const text = readFileSync(new URL("../../docs/api.md", import.meta.url), "utf8");
    expect(text).toContain("An API token can never reach");
    expect(ROUTES.filter(sessionOnly).length).toBeGreaterThan(10);
  });

  it("gives each token role exactly what its Who allows, and never a session-only route", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const anonymous = (await import("supertest")).default(test.app);
    const tokens = {
      viewer: (await apiToken(test, admin, "viewer")).secret,
      scan: (await apiToken(test, admin, "scan")).secret,
      admin: (await apiToken(test, admin, "admin")).secret,
    };
    // The MCP server (#139) is off until an administrator turns it on, and off it refuses every role alike: turned on,
    // its route gets past the role check like any other user route.
    expect((await admin.put("/api/settings").send({ mcpEnabled: true })).status).toBe(200);
    const wrong: string[] = [];
    const call = (route: DocumentedRoute, secret: string) =>
      anonymous[route.method](concrete(route.path)).set("Authorization", `Bearer ${secret}`).send({});
    for (const route of ROUTES.filter((item) => item.who !== "anyone")) {
      const label = `${route.method.toUpperCase()} ${route.path}`;
      for (const role of ["viewer", "scan", "admin"] as const) {
        const res = await call(route, tokens[role]);
        let allowed: boolean;
        if (sessionOnly(route)) allowed = false;
        else if (route.who === "admin" || route.who === "operator") allowed = role === "admin";
        else if (route.who === "scan") allowed = role !== "viewer";
        else allowed = true;
        if (res.status === 401) wrong.push(`${role} ${label}: 401`);
        else if (allowed && res.status === 403) wrong.push(`${role} ${label}: 403 ${JSON.stringify(res.body)}`);
        else if (!allowed && res.status !== 403) wrong.push(`${role} ${label}: ${res.status}`);
      }
    }
    expect(wrong).toEqual([]);
  });
});

describe("routes", () => {
  it("GET /api/interfaces and GET /api/endpoints list every device's, with filters and pages, each with its device", async () => {
    const { admin, networkId } = await withNetwork("192.0.2.1-2");
    await admin.post(`/api/networks/${networkId}/scan`).send();
    await test!.ctx.discovery.idle();
    const core = test!.ctx.db.get<{ id: number }>("SELECT id FROM devices WHERE sys_name = ?", ["core1.example.com"])!.id;
    const all = await admin.get("/api/interfaces");
    expect(all.status).toBe(200);
    expect(all.body).toMatchObject({ total: 4, page: 1, pageSize: 25 });
    expect(all.body.items.map((item: { name: string }) => item.name)).toEqual(["Ethernet1", "GigabitEthernet1/0/1", "GigabitEthernet1/0/2", "GigabitEthernet1/0/3"]);
    expect(all.body.items[1]).toMatchObject({ device: { id: expect.any(Number), name: "core1.example.com", managementIp: "192.0.2.1", networkId, networkName: "Lab" } });
    // The same interface as the device's own page gives, with its device beside it.
    const { device: _device, ...first } = all.body.items.find((item: { device: { id: number } }) => item.device.id === core);
    expect((await admin.get(`/api/devices/${core}`)).body.interfaces).toContainEqual(first);
    const names = async (query: string) => (await admin.get(`/api/interfaces?${query}`)).body.items.map((item: { name: string }) => item.name);
    expect(await names("search=Ethernet1/0/3")).toEqual(["GigabitEthernet1/0/3"]);
    expect(await names("search=192.0.2.2")).toEqual(["Ethernet1"]);
    expect(await names(`deviceId=${core}`)).toHaveLength(3);
    expect(await names("networkId=9999")).toEqual([]);
    test!.ctx.db.run("UPDATE interfaces SET oper_status = 'down' WHERE name = 'GigabitEthernet1/0/2'");
    expect(await names("status=down")).toEqual(["GigabitEthernet1/0/2"]);
    expect((await admin.get("/api/interfaces?pageSize=5&page=2")).body).toMatchObject({ items: [], total: 4, page: 2 });
    expect((await admin.get("/api/interfaces?colour=red")).status).toBe(400);

    for (const [mac, vlan, seen] of [["00:00:5e:00:53:42", 20, "2026-12-20T00:00:00.000Z"], ["00:00:5e:00:53:43", 30, "2026-12-01T00:00:00.000Z"]] as const) {
      test!.ctx.db.run("INSERT INTO endpoints (device_id, interface, vlan, mac, ips, first_seen_at, last_seen_at) VALUES (?, 'GigabitEthernet1/0/3', ?, ?, ?, ?, ?)", [core, vlan, mac, `203.0.113.${vlan}`, seen, seen]);
    }
    const hosts = await admin.get("/api/endpoints");
    expect(hosts.body).toMatchObject({ total: 2 });
    const macs = async (query: string) => (await admin.get(`/api/endpoints?${query}`)).body.items.map((item: { mac: string }) => item.mac);
    expect(await macs("vlan=20")).toEqual(["00:00:5e:00:53:42"]);
    expect(await macs("search=203.0.113.30")).toEqual(["00:00:5e:00:53:43"]);
    expect(await macs("seenSince=2026-12-10T00:00:00Z")).toEqual(["00:00:5e:00:53:42"]);
    expect(hosts.body.items[0]).toMatchObject({ interface: "GigabitEthernet1/0/3", ips: [expect.stringMatching(/^203/)], device: { id: core, name: "core1.example.com" } });
  });

  it("GET /api/nerdgram/:id, /api/netbox/:id, /api/feeds/:id, and /api/webhooks/:id answer one output as its list does", async () => {
    const { admin } = await withNetwork("192.0.2.1");
    const made = [
      await admin.post("/api/nerdgram").send({ name: "Main", baseUrl: "https://nerdgram.example.com", token: "ngp_placeholder_token", folder: "NerdPoll", allNetworks: true, autoSync: false }),
      await admin.post("/api/netbox").send({ name: "NetBox", url: "https://netbox.example.com", token: "placeholder-netbox-token" }),
      await admin.post("/api/feeds").send({ name: "Lake", url: "https://lake.example.com/placeholder-path", allNetworks: true, secret: "placeholder-feed-secret-1" }),
      await admin.post("/api/webhooks").send({ name: "Alerts", url: "https://hooks.example.com/placeholder-path", events: ["scan.failed"] }),
    ];
    expect(made.map((res) => res.status), JSON.stringify(made.map((res) => res.body))).toEqual([201, 201, 201, 201]);
    for (const [answer, list, key] of [
      [await admin.get("/api/nerdgram/1"), await admin.get("/api/nerdgram"), "consumer"],
      [await admin.get("/api/netbox/1"), await admin.get("/api/netbox"), "connection"],
      [await admin.get("/api/feeds/1"), await admin.get("/api/feeds"), "feed"],
      [await admin.get("/api/webhooks/1"), await admin.get("/api/webhooks"), "webhook"],
    ] as const) {
      expect(answer.status, key).toBe(200);
      expect(answer.body, key).toEqual({ [key]: list.body.items[0] });
      expect(answer.text, key).not.toMatch(/placeholder-(netbox|feed|path)|ngp_placeholder/);
    }
    expect([(await admin.get("/api/nerdgram/9")).status, (await admin.get("/api/netbox/9")).status, (await admin.get("/api/feeds/9")).status, (await admin.get("/api/webhooks/9")).status]).toEqual([404, 404, 404, 404]);
  });

  it("GET /api/about answers a signed-in user", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const res = await admin.get("/api/about");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ version: "0.0.0-test" });
    expect(Object.keys(res.body).sort()).toEqual(["codename", "commit", "install", "version"]);
  });

  it("GET /api/networks/:id answers one network, for viewers too", async () => {
    const { admin, networkId } = await withNetwork("192.0.2.1");
    const res = await admin.get(`/api/networks/${networkId}`);
    expect(res.status).toBe(200);
    expect(res.body.network).toMatchObject({ id: networkId, name: "Lab", site: "HQ" });
    const { agent: viewer } = await userAgent(test!, admin);
    expect((await viewer.get(`/api/networks/${networkId}`)).body.network.name).toBe("Lab");
    expect((await admin.get("/api/networks/9999")).status).toBe(404);
    expect((await admin.get("/api/networks/abc")).status).toBe(400);
  });

  it("PUT and DELETE /api/networks/:id change a network, then delete it and keep its devices", async () => {
    const { admin, credentialId, networkId } = await withNetwork("192.0.2.1");
    await admin.post(`/api/networks/${networkId}/scan`).send();
    await test!.ctx.discovery.idle();

    const changed = await admin.put(`/api/networks/${networkId}`).send({
      name: "Lab core",
      site: "HQ",
      targets: "192.0.2.1\n192.0.2.2",
      exclusions: "192.0.2.3",
      snmpCredentialIds: [credentialId],
      scheduleEnabled: true,
      scheduleMinutes: 60,
    });
    expect(changed.status).toBe(200);
    expect(changed.body.network).toMatchObject({ name: "Lab core", targets: "192.0.2.1\n192.0.2.2", exclusions: "192.0.2.3", scheduleEnabled: true, scheduleMinutes: 60 });
    expect((await admin.get(`/api/networks/${networkId}`)).body.network.name).toBe("Lab core");
    expect((await admin.put(`/api/networks/${networkId}`).send({ name: "Lab core", targets: "not an address!", snmpCredentialIds: [credentialId] })).status).toBe(400);
    expect((await admin.put("/api/networks/9999").send({ name: "X", targets: "192.0.2.9", snmpCredentialIds: [credentialId] })).status).toBe(404);

    expect((await admin.delete(`/api/networks/${networkId}`)).status).toBe(200);
    expect((await admin.get(`/api/networks/${networkId}`)).status).toBe(404);
    expect((await admin.delete(`/api/networks/${networkId}`)).status).toBe(404);
    const devices = await admin.get("/api/devices");
    expect(devices.body.items).toHaveLength(1);
    expect(devices.body.items[0]).toMatchObject({ name: "core1.example.com", networkId: null });
  });

  it("GET /api/credentials/:id answers an admin without the secret", async () => {
    const { admin, credentialId } = await withNetwork("192.0.2.1");
    const res = await admin.get(`/api/credentials/${credentialId}`);
    expect(res.status).toBe(200);
    expect(res.body.credential).toMatchObject({ id: credentialId, name: "Lab", kind: "snmp_v2c", has: { secret: true } });
    expect(res.text).not.toContain(CORE.community);
    expect((await admin.get("/api/credentials/9999")).status).toBe(404);
  });

  it("GET /api/users lists accounts without password hashes or MFA secrets", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    await userAgent(test, admin, "jordan");
    const res = await admin.get("/api/users");
    expect(res.status).toBe(200);
    expect(res.body.items.map((user: { username: string }) => user.username).sort()).toEqual(["admin", "jordan"]);
    expect(res.body.items.find((user: { username: string }) => user.username === "admin")).toMatchObject({ builtin: true, role: "admin" });
    expect(res.text).not.toMatch(/password_?hash|scrypt|mfa_?secret/i);
  });

  it("POST /api/scans/:id/cancel stops a running scan and a queued one", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const inner = fakeSnmpFactory({ "192.0.2.1": CORE, "192.0.2.2": ACCESS });
    // Every SNMP request waits for the gate, so the first scan is still running when it is cancelled.
    const slow: SnmpClientFactory = (host, credential, options) => {
      const client = inner(host, credential, options);
      return {
        get: async (oids) => (await gate, client.get(oids)),
        walk: async (oid, maxRows) => (await gate, client.walk(oid, maxRows)),
        close: () => client.close(),
      };
    };
    const { admin, credentialId, networkId } = await withNetwork("192.0.2.1", {}, slow);
    expect((await admin.put("/api/settings").send({ maxConcurrentScans: 1 })).status).toBe(200);
    const other = await admin.post("/api/networks").send({ name: "Other", targets: "192.0.2.2", snmpCredentialIds: [credentialId] });

    const running = await admin.post(`/api/networks/${networkId}/scan`).send();
    const queued = await admin.post(`/api/networks/${other.body.network.id}/scan`).send();
    expect((await admin.get(`/api/scans/${running.body.run.id}`)).body.run.status).toBe("running");
    expect((await admin.get(`/api/scans/${queued.body.run.id}`)).body.run.status).toBe("queued");

    expect((await admin.post(`/api/scans/${queued.body.run.id}/cancel`).send()).status).toBe(200);
    expect((await admin.get(`/api/scans/${queued.body.run.id}`)).body.run.status).toBe("cancelled");

    expect((await admin.post(`/api/scans/${running.body.run.id}/cancel`).send()).status).toBe(200);
    release();
    await test!.ctx.discovery.idle();
    expect((await admin.get(`/api/scans/${running.body.run.id}`)).body.run.status).toBe("cancelled");

    expect((await admin.post(`/api/scans/${running.body.run.id}/cancel`).send()).status).toBe(409);
    expect((await admin.post("/api/scans/9999/cancel").send()).status).toBe(404);
    const audit = await admin.get("/api/audit?search=scan.cancel");
    expect(audit.body.items).toHaveLength(2);

    // The unfiltered list has both runs, newest first.
    const list = await admin.get("/api/scans");
    expect(list.body.items.map((run: { id: number }) => run.id)).toEqual([queued.body.run.id, running.body.run.id]);
  });

  it("DELETE /api/networks/:id during a scan stops the scan and leaves no dangling rows", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const inner = fakeSnmpFactory({ "192.0.2.1": CORE, "192.0.2.2": ACCESS });
    const slow: SnmpClientFactory = (host, credential, options) => {
      const client = inner(host, credential, options);
      return {
        get: async (oids) => (await gate, client.get(oids)),
        walk: async (oid, maxRows) => (await gate, client.walk(oid, maxRows)),
        close: () => client.close(),
      };
    };
    const { admin, networkId } = await withNetwork("192.0.2.1-2", {}, slow);
    const scan = await admin.post(`/api/networks/${networkId}/scan`).send();
    expect((await admin.get(`/api/scans/${scan.body.run.id}`)).body.run.status).toBe("running");

    expect((await admin.delete(`/api/networks/${networkId}`)).status).toBe(200);
    release();
    await test!.ctx.discovery.idle();

    // A network's runs go with it (ON DELETE CASCADE), and the cancelled scan writes nothing after.
    expect((await admin.get(`/api/scans/${scan.body.run.id}`)).status).toBe(404);
    const devices = (await admin.get("/api/devices")).body.items as { networkId: number | null }[];
    for (const device of devices) expect(device.networkId).toBeNull();
    expect((await admin.get("/api/dashboard")).status).toBe(200);
    expect((await admin.get("/api/scans")).status).toBe(200);
  });

  it("PATCH and DELETE /api/devices/:id; a rescan keeps a hand-set role and site", async () => {
    const { admin, networkId } = await withNetwork("192.0.2.1");
    await admin.post(`/api/networks/${networkId}/scan`).send();
    await test!.ctx.discovery.idle();
    const device = (await admin.get("/api/devices")).body.items[0] as { id: number; role: string; site: string };
    expect(device.site).toBe("HQ");

    const patched = await admin.patch(`/api/devices/${device.id}`).send({ role: "firewall", site: "Lab B" });
    expect(patched.status).toBe(200);
    expect(patched.body.device).toMatchObject({ role: "firewall", site: "Lab B" });
    expect((await admin.patch(`/api/devices/${device.id}`).send({ vendor: "x" })).status).toBe(400);
    expect((await admin.patch("/api/devices/9999").send({ role: "x" })).status).toBe(404);

    await admin.post(`/api/networks/${networkId}/scan`).send();
    await test!.ctx.discovery.idle();
    expect((await admin.get(`/api/devices/${device.id}`)).body.device).toMatchObject({ role: "firewall", site: "Lab B" });

    expect((await admin.delete(`/api/devices/${device.id}`)).status).toBe(200);
    expect((await admin.get(`/api/devices/${device.id}`)).status).toBe(404);
    expect((await admin.delete(`/api/devices/${device.id}`)).status).toBe(404);
    expect((await admin.get("/api/devices")).body.total).toBe(0);

    // A deleted device that still answers comes back as new on the next scan.
    const again = await admin.post(`/api/networks/${networkId}/scan`).send();
    await test!.ctx.discovery.idle();
    expect((await admin.get(`/api/scans/${again.body.run.id}`)).body.run).toMatchObject({ devicesFound: 1, devicesNew: 1 });
  });

  it("logs the neighbors the crawl does not follow, and why", async () => {
    const { admin, networkId } = await withNetwork("192.0.2.1", { crawlNeighbors: true, crawlScope: "192.0.2.0/24", exclusions: "192.0.2.2" });
    const scan = await admin.post(`/api/networks/${networkId}/scan`).send();
    await test!.ctx.discovery.idle();
    const { log } = (await admin.get(`/api/scans/${scan.body.run.id}`)).body as { log: string };
    expect(log).toContain("192.0.2.1: not following 1 neighbor outside the crawl scope: dist1.example.com (198.51.100.7).");
    expect(log).toContain("192.0.2.1: not following 1 excluded neighbor: access1.example.com (192.0.2.2).");
    expect(log).not.toMatch(/following (LLDP|CDP) neighbor/);
  });

  it("GET /api/mibs/:id/source and name lookups with and without a module", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const source = "TINY-SOURCE-MIB DEFINITIONS ::= BEGIN\nIMPORTS enterprises FROM SNMPv2-SMI;\ntinySource OBJECT IDENTIFIER ::= { enterprises 99998 }\nEND\n";
    const imported = await admin.post("/api/mibs").send({ fileName: "TINY-SOURCE-MIB.mib", source });
    expect(imported.status).toBe(201);
    const { agent: viewer } = await userAgent(test, admin);
    const res = await viewer.get(`/api/mibs/${imported.body.mib.id}/source`);
    expect(res.status).toBe(200);
    expect(res.type).toBe("text/plain");
    expect(res.text).toBe(source);
    expect((await viewer.get("/api/mibs/9999/source")).status).toBe(404);

    const lookups: [string, string | null][] = [
      ["ifName", "1.3.6.1.2.1.31.1.1.1.1"],
      ["sysName.0", "1.3.6.1.2.1.1.5.0"],
      ["IF-MIB::ifName.3", "1.3.6.1.2.1.31.1.1.1.1.3"],
      ["tinySource", "1.3.6.1.4.1.99998"],
      ["noSuchThing", null],
    ];
    for (const [name, oid] of lookups) {
      const answer = await viewer.get(`/api/mibs/translate?name=${encodeURIComponent(name)}`);
      expect(answer.body, name).toEqual({ name, oid });
    }
  });

  it("DELETE /api/nerdgram/:id removes a connection", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const created = await admin.post("/api/nerdgram").send({ name: "Test NerdGram", baseUrl: "https://nerdgram.example.com", token: "placeholder-token-1" });
    expect(created.status).toBe(201);
    expect((await admin.delete(`/api/nerdgram/${created.body.consumer.id}`)).status).toBe(200);
    expect((await admin.get("/api/nerdgram")).body.items).toEqual([]);
    expect((await admin.delete(`/api/nerdgram/${created.body.consumer.id}`)).status).toBe(404);
  });

  it("POST /api/profile/sessions/revoke-others signs out only the other sessions", async () => {
    test = await makeTestApp();
    const here = await adminAgent(test);
    const there = await signInAdmin(test);
    expect((await here.get("/api/profile/sessions")).body.items).toHaveLength(2);
    expect((await here.post("/api/profile/sessions/revoke-others").send()).status).toBe(200);
    expect((await there.get("/api/auth/me")).status).toBe(401);
    expect((await here.get("/api/auth/me")).status).toBe(200);
    expect((await here.get("/api/profile/sessions")).body.items).toHaveLength(1);
  });

  it("POST /api/users/:id/mfa/reset turns off a user's two-factor sign-in and signs them out", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const { agent: viewer, id, password } = await userAgent(test, admin, "mfauser");
    const { secret } = (await viewer.post("/api/profile/mfa/setup").send({ password })).body as { secret: string };
    expect((await viewer.post("/api/profile/mfa/enable").send({ code: totp(secret) })).status).toBe(200);
    expect((await admin.get(`/api/users/${id}`)).body.user.mfaEnabled).toBe(true);

    const reset = await admin.post(`/api/users/${id}/mfa/reset`).send();
    expect(reset.status).toBe(200);
    expect(reset.body.user.mfaEnabled).toBe(false);
    expect((await viewer.get("/api/auth/me")).status).toBe(401);
    // The password alone signs in again.
    const again = await signIn(test.app, "mfauser", password);
    expect((await again.get("/api/auth/me")).body.user.username).toBe("mfauser");
    expect((await admin.post("/api/users/9999/mfa/reset").send()).status).toBe(404);
  });
});
