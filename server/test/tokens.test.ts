// API tokens (#21 step 1, #44): bearer tokens for scripts. Shown once, stored
// as a hash, scoped to a role, tied to the administrator who made them, and
// kept away from sign-in, profiles, users, and other tokens.
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { Database } from "../src/db/database.js";
import { MIGRATIONS } from "../src/db/migrations.js";
import { hashToken } from "../src/security/sessions.js";
import { MAX_TOKENS } from "../src/tokens/store.js";
import { adminAgent, adminCode, apiToken, fakeSnmpFactory, makeTestApp, signIn, syntheticDevice, userAgent, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

const COMMUNITY = "placeholder-community";
const SW = syntheticDevice({
  sysName: "sw71.example.com",
  sysObjectId: "1.3.6.1.4.1.30065.1.3011",
  sysDescr: "Arista Networks EOS version 4.30.1F",
  community: COMMUNITY,
  interfaces: [{ ifIndex: 1, name: "Management1", ip: "192.0.2.71" }],
});

async function setup() {
  test = await makeTestApp({ snmpFactory: fakeSnmpFactory({ "192.0.2.71": SW }) });
  const admin = await adminAgent(test);
  return { admin, anonymous: request(test.app) };
}

const bearer = (secret: string) => ({ Authorization: `Bearer ${secret}` });

describe("API tokens", () => {
  it("migration 17 makes the api_tokens table", () => {
    const db = new Database(":memory:");
    expect(MIGRATIONS.find((item) => item.id === 17)?.name).toBe("API tokens");
    const columns = db.all<{ name: string }>("PRAGMA table_info(api_tokens)").map((row) => row.name);
    expect(columns).toEqual(["id", "name", "prefix", "token_hash", "role", "created_by", "created_at", "expires_at", "last_used_at", "last_used_ip", "use_count"]);
    db.close();
  });

  it("creates a token once, stores only its hash, and never shows it again", async () => {
    const { admin } = await setup();
    const created = await admin.post("/api/tokens").send({ name: "Inventory export", role: "viewer", expiresInDays: 30, code: adminCode(test!) });
    expect(created.status).toBe(201);
    const secret = created.body.secret as string;
    expect(secret).toMatch(/^np_[A-Za-z0-9_-]{43}$/);
    expect(created.body.token).toMatchObject({ name: "Inventory export", role: "viewer", createdBy: "admin", expired: false, lastUsedAt: null, useCount: 0 });
    expect(created.body.token.prefix).toBe(secret.slice(0, 11));
    const days = (Date.parse(created.body.token.expiresAt) - Date.parse(created.body.token.createdAt)) / 86_400_000;
    expect(days).toBe(30);

    const row = test!.ctx.db.get<{ token_hash: string }>("SELECT token_hash FROM api_tokens");
    expect(row?.token_hash).toBe(hashToken(secret));
    const dump = JSON.stringify(test!.ctx.db.all("SELECT * FROM api_tokens"));
    expect(dump).not.toContain(secret);
    expect(dump).not.toContain(secret.slice(11));

    const list = await admin.get("/api/tokens");
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toContain(secret.slice(11));
    expect(Object.keys(list.body.items[0]).sort()).toEqual(
      ["createdAt", "createdBy", "expired", "expiresAt", "id", "lastUsedAt", "lastUsedIp", "name", "prefix", "role", "useCount"],
    );

    const audit = test!.ctx.audit.page(0, 50).items.find((item) => item.action === "token.create");
    expect(audit).toMatchObject({ username: "admin", target: `Inventory export (${secret.slice(0, 11)})` });
    expect(JSON.stringify(test!.ctx.audit.page(0, 100).items)).not.toContain(secret.slice(11));
  });

  it("needs a current authenticator code, not a recovery code, and two-factor sign-in turned on", async () => {
    const { admin } = await setup();
    const wrong = await admin.post("/api/tokens").send({ name: "A", role: "viewer", code: "000000" });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error).toMatch(/code did not work/);
    const recovery = await admin.post("/api/tokens").send({ name: "A", role: "viewer", code: test!.adminRecoveryCodes[0] });
    expect(recovery.status).toBe(400);
    // The recovery code was not spent.
    expect(test!.ctx.users.recoveryCodesLeft(test!.ctx.users.byUsername("admin")!.id)).toBe(test!.adminRecoveryCodes.length);
    expect(test!.ctx.audit.page(0, 50).items.filter((item) => item.action === "token.create_failed")).toHaveLength(2);

    // A code cannot be used twice.
    const code = adminCode(test!);
    expect((await admin.post("/api/tokens").send({ name: "A", role: "viewer", code })).status).toBe(201);
    expect((await admin.post("/api/tokens").send({ name: "B", role: "viewer", code })).status).toBe(400);

    // The default lifetime is 90 days; the range is 1 to 365.
    const plain = await admin.post("/api/tokens").send({ name: "C", role: "scan", code: adminCode(test!) });
    expect((Date.parse(plain.body.token.expiresAt) - Date.parse(plain.body.token.createdAt)) / 86_400_000).toBe(90);
    expect((await admin.post("/api/tokens").send({ name: "D", role: "scan", expiresInDays: 366, code: adminCode(test!) })).status).toBe(400);
    expect((await admin.post("/api/tokens").send({ name: "D", role: "owner", code: adminCode(test!) })).status).toBe(400);
    expect((await admin.post("/api/tokens").send({ name: "D", role: "scan", code: adminCode(test!), extra: 1 })).status).toBe(400);
    // Names are unique, whatever their case.
    const same = await admin.post("/api/tokens").send({ name: "a", role: "viewer", code: adminCode(test!) });
    expect(same.status).toBe(409);

    // An administrator without two-factor sign-in cannot make a token.
    expect((await admin.post("/api/users").send({ username: "second", role: "admin", password: "Placeholder-User-Pass-1", mustChangePassword: false })).status).toBe(201);
    const second = await signIn(test!.app, "second", "Placeholder-User-Pass-1");
    const refused = await second.post("/api/tokens").send({ name: "E", role: "viewer", code: "123456" });
    expect(refused.status).toBe(403);
    expect(refused.body.error).toBe("Turn on two-factor sign-in on your Profile to create API tokens.");
  });

  it("slows down a run of wrong codes", async () => {
    const { admin } = await setup();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i += 1) statuses.push((await admin.post("/api/tokens").send({ name: "A", role: "viewer", code: "000000" })).status);
    expect(statuses).toEqual([400, 400, 400, 400, 400, 429]);
  });

  it("holds at most the limit of tokens", async () => {
    const { admin } = await setup();
    const admin1 = test!.ctx.users.byUsername("admin")!;
    for (let i = 0; i < MAX_TOKENS; i += 1) test!.ctx.tokens.create({ name: `t${i}`, role: "viewer", expiresInDays: 1 }, admin1);
    const res = await admin.post("/api/tokens").send({ name: "one more", role: "viewer", code: adminCode(test!) });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/at most 100 API tokens/);
  });

  it("a viewer token reads, and records when and from where it was used", async () => {
    const { admin, anonymous } = await setup();
    const { secret, id } = await apiToken(test!, admin, "viewer");
    const devices = await anonymous.get("/api/devices").set(bearer(secret));
    expect(devices.status).toBe(200);
    expect(devices.body.items).toEqual([]);
    expect((await anonymous.get("/api/networks").set(bearer(secret))).status).toBe(200);
    const listed = (await admin.get("/api/tokens")).body.items.find((item: { id: number }) => item.id === id);
    expect(listed.useCount).toBe(2);
    expect(listed.lastUsedAt).not.toBeNull();
    expect(listed.lastUsedIp).toMatch(/127\.0\.0\.1|::1/);
    // Reads are not written to the audit log; the count above is their record.
    expect(test!.ctx.audit.page(0, 50).items.filter((item) => item.action === "token.use")).toEqual([]);

    const me = await anonymous.get("/api/auth/me").set(bearer(secret));
    expect(me.status).toBe(200);
    expect(me.body.user.username).toBe("admin");
    expect(me.body.token).toMatchObject({ name: "viewer token", role: "viewer", prefix: secret.slice(0, 11) });

    // A viewer token changes nothing and scans nothing, even when viewers may scan.
    expect((await anonymous.post("/api/networks").set(bearer(secret)).send({ name: "X", targets: "192.0.2.71" })).status).toBe(403);
    expect((await admin.put("/api/settings").send({ allowUserScans: true })).status).toBe(200);
    expect((await anonymous.post("/api/networks/1/scan").set(bearer(secret)).send()).status).toBe(403);
    expect((await anonymous.get("/api/settings").set(bearer(secret))).status).toBe(200);
  });

  it("a scan token starts and cancels scans but changes no configuration, and its writes are audited", async () => {
    const { admin, anonymous } = await setup();
    const credential = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } });
    const network = await admin.post("/api/networks").send({ name: "Lab", targets: "192.0.2.71", snmpCredentialIds: [credential.body.credential.id] });
    const networkId = network.body.network.id as number;
    const { secret } = await apiToken(test!, admin, "scan");

    const started = await anonymous.post(`/api/networks/${networkId}/scan`).set(bearer(secret)).send();
    expect(started.status).toBe(202);
    await test!.ctx.discovery.idle();
    const run = (await admin.get(`/api/scans/${started.body.run.id}`)).body.run;
    expect(run).toMatchObject({ status: "completed", requestedBy: `admin via token ${secret.slice(0, 11)}` });
    expect((await anonymous.get("/api/devices").set(bearer(secret))).body.items).toHaveLength(1);

    expect((await anonymous.put(`/api/networks/${networkId}`).set(bearer(secret)).send({ name: "Renamed", targets: "192.0.2.71", snmpCredentialIds: [] })).status).toBe(403);
    expect((await anonymous.put("/api/settings").set(bearer(secret)).send({ allowUserScans: true })).status).toBe(403);

    const audit = test!.ctx.audit.page(0, 50).items;
    const start = audit.find((item) => item.action === "scan.start");
    expect(start?.username).toBe(`admin via token ${secret.slice(0, 11)}`);
    const uses = audit.filter((item) => item.action === "token.use").map((item) => item.detail);
    expect(uses).toContain(`POST /api/networks/${networkId}/scan → 202`);
    expect(uses).toContain("PUT /api/settings → 403");
    expect(JSON.stringify(audit)).not.toContain(secret.slice(11));
  });

  it("an admin token changes configuration", async () => {
    const { admin, anonymous } = await setup();
    const { secret } = await apiToken(test!, admin, "admin");
    const credential = await anonymous.post("/api/credentials").set(bearer(secret)).send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: COMMUNITY } });
    expect(credential.status).toBe(201);
    const network = await anonymous.post("/api/networks").set(bearer(secret)).send({ name: "Lab", targets: "192.0.2.71", snmpCredentialIds: [credential.body.credential.id] });
    expect(network.status).toBe(201);
    expect((await anonymous.put("/api/settings").set(bearer(secret)).send({ allowUserScans: true })).status).toBe(200);
    expect(test!.ctx.audit.page(0, 50).items.find((item) => item.action === "network.create")?.username).toBe(`admin via token ${secret.slice(0, 11)}`);
  });

  it("can never reach sign-in or profiles, nor change users or tokens", async () => {
    const { admin, anonymous } = await setup();
    const { secret } = await apiToken(test!, admin, "admin");
    const refused = [
      anonymous.post("/api/auth/logout").set(bearer(secret)).send(),
      anonymous.post("/api/auth/login").set(bearer(secret)).send({ username: "admin", password: "x" }),
      anonymous.get("/api/profile").set(bearer(secret)),
      anonymous.post("/api/profile/password").set(bearer(secret)).send({ currentPassword: "x", newPassword: "y" }),
      anonymous.post("/API/Users").set(bearer(secret)).send({}),
      anonymous.put("/api/users/1").set(bearer(secret)).send({ role: "viewer" }),
      anonymous.post("/api/users").set(bearer(secret)).send({ username: "eve", role: "admin", password: "Placeholder-User-Pass-1" }),
      anonymous.post("/api/tokens").set(bearer(secret)).send({ name: "child", role: "admin", code: adminCode(test!) }),
      anonymous.delete("/api/tokens/1").set(bearer(secret)),
    ];
    for (const [index, res] of (await Promise.all(refused)).entries()) {
      expect(res.status, `request ${index}`).toBe(403);
      expect(res.body.error).toBe("An API token cannot be used here. Sign in to the web interface for this.");
    }
    expect(test!.ctx.users.byUsername("eve")).toBeUndefined();
    expect(test!.ctx.tokens.list()).toHaveLength(1);

    // An admin token reads who has access; the other roles do not.
    const viewer = (await apiToken(test!, admin, "viewer")).secret;
    for (const path of ["/api/users", "/api/users/1", "/api/users/export.csv", "/api/tokens"]) {
      expect((await anonymous.get(path).set(bearer(secret))).status, path).toBe(200);
      expect((await anonymous.get(path).set(bearer(viewer))).status, path).toBe(403);
    }
    expect((await anonymous.get("/api/tokens").set(bearer(secret))).text).not.toContain(secret);
  });

  it("refuses an unknown, expired, or deleted token, even beside a good session", async () => {
    const { admin, anonymous } = await setup();
    const { secret, id } = await apiToken(test!, admin, "viewer");
    const unknown = await anonymous.get("/api/devices").set(bearer(`np_${"A".repeat(43)}`));
    expect(unknown.status).toBe(401);
    expect(unknown.body.error).toBe("The API token is not valid: it is unknown, expired, or was deleted.");
    expect(unknown.headers["www-authenticate"]).toMatch(/^Bearer/);
    // A bad token is not rescued by the session cookie that comes with it.
    expect((await admin.get("/api/devices").set(bearer(`np_${"B".repeat(43)}`))).status).toBe(401);

    test!.ctx.db.run("UPDATE api_tokens SET expires_at = ? WHERE id = ?", [new Date(Date.now() - 1000).toISOString(), id]);
    expect((await anonymous.get("/api/devices").set(bearer(secret))).status).toBe(401);
    expect((await admin.get("/api/tokens")).body.items[0].expired).toBe(true);

    test!.ctx.db.run("UPDATE api_tokens SET expires_at = ? WHERE id = ?", [new Date(Date.now() + 86_400_000).toISOString(), id]);
    expect((await anonymous.get("/api/devices").set(bearer(secret))).status).toBe(200);
    const deleted = await admin.delete(`/api/tokens/${id}`);
    expect(deleted.status).toBe(200);
    expect((await anonymous.get("/api/devices").set(bearer(secret))).status).toBe(401);
    expect((await admin.delete(`/api/tokens/${id}`)).status).toBe(404);
    expect(test!.ctx.audit.page(0, 50).items.find((item) => item.action === "token.delete")?.target).toBe(`viewer token (${secret.slice(0, 11)})`);
  });

  it("ignores an Authorization header that is not a NerdPoll token, so a proxy's own sign-in does not get in the way", async () => {
    const { admin, anonymous } = await setup();
    expect((await admin.get("/api/devices").set({ Authorization: "Basic dXNlcjpwYXNz" })).status).toBe(200);
    expect((await admin.get("/api/devices").set({ Authorization: "Bearer eyJhbGciOiJub25lIn0.e30." })).status).toBe(200);
    expect((await anonymous.get("/api/devices").set({ Authorization: "Basic dXNlcjpwYXNz" })).status).toBe(401);
  });

  it("slows down a run of bad tokens from one address", async () => {
    const { anonymous } = await setup();
    const statuses: number[] = [];
    for (let i = 0; i < 31; i += 1) statuses.push((await anonymous.get("/api/devices").set(bearer(`np_bad${i}`))).status);
    expect(statuses.slice(0, 30).every((status) => status === 401)).toBe(true);
    expect(statuses[30]).toBe(429);
  });

  it("stops working when its creator is disabled, deleted, or no longer an administrator", async () => {
    const { admin, anonymous } = await setup();
    expect((await admin.post("/api/users").send({ username: "ops", role: "admin", password: "Placeholder-User-Pass-1", mustChangePassword: false })).status).toBe(201);
    const ops = test!.ctx.users.byUsername("ops")!;
    const { secret } = test!.ctx.tokens.create({ name: "ops token", role: "viewer", expiresInDays: 30 }, ops);
    expect((await anonymous.get("/api/devices").set(bearer(secret))).status).toBe(200);
    expect((await admin.get("/api/tokens")).body.items[0].createdBy).toBe("ops");

    const fields = { firstName: "", lastName: "", email: "", phone: "", notes: "" };
    expect((await admin.put(`/api/users/${ops.id}`).send({ ...fields, role: "user", disabled: false })).status).toBe(200);
    expect((await anonymous.get("/api/devices").set(bearer(secret))).status).toBe(401);
    expect((await admin.put(`/api/users/${ops.id}`).send({ ...fields, role: "admin", disabled: true })).status).toBe(200);
    expect((await anonymous.get("/api/devices").set(bearer(secret))).status).toBe(401);
    expect((await admin.put(`/api/users/${ops.id}`).send({ ...fields, role: "admin", disabled: false })).status).toBe(200);
    expect((await anonymous.get("/api/devices").set(bearer(secret))).status).toBe(200);

    expect((await admin.delete(`/api/users/${ops.id}`)).status).toBe(200);
    expect((await anonymous.get("/api/devices").set(bearer(secret))).status).toBe(401);
    expect(test!.ctx.tokens.list()).toEqual([]);
  });

  it("only administrators see or manage tokens", async () => {
    const { admin } = await setup();
    const { agent: viewer } = await userAgent(test!, admin);
    expect((await viewer.get("/api/tokens")).status).toBe(403);
    expect((await viewer.post("/api/tokens").send({ name: "A", role: "viewer", code: "000000" })).status).toBe(403);
    expect((await viewer.delete("/api/tokens/1")).status).toBe(403);
  });
});
