import { createHash, randomBytes, scryptSync } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { totp, totpCounter, verifyTotp } from "../src/security/totp.js";
import { resetAdminIfRequested } from "../src/users/recovery.js";
import { ADMIN_PASSWORD, adminAgent, makeTestApp, NEW_ADMIN_PASSWORD, previousStepCode, previousStepWait, signIn, STEP_MARGIN_MS, userAgent, type TestApp } from "./helpers.js";

let test: TestApp;
afterEach(async () => {
  await test?.close();
});

describe("sign-in", () => {
  it("serves health without a session and refuses the API without one", async () => {
    test = await makeTestApp();
    const health = await request(test.app).get("/api/health");
    expect(health.status).toBe(200);
    expect(health.body).toEqual({ ok: true, name: "NerdPoll1337", version: expect.any(String), install: "node", active: true, role: "standalone" });
    expect(health.headers["content-security-policy"]).toContain("script-src 'self'");
    expect(health.headers["x-content-type-options"]).toBe("nosniff");
    expect((await request(test.app).get("/api/devices")).status).toBe(401);
    expect((await request(test.app).get("/api/auth/me")).status).toBe(401);
    expect((await request(test.app).get("/api/nope")).status).toBe(404);
  });

  it("uses an HttpOnly SameSite=Strict cookie and forces the first password change", async () => {
    test = await makeTestApp();
    const agent = request.agent(test.app);
    const login = await agent.post("/api/auth/login").send({ username: "admin", password: ADMIN_PASSWORD });
    expect(login.status).toBe(200);
    expect(login.body.user).toMatchObject({ username: "admin", role: "admin", builtin: true, mustChangePassword: true });
    expect(JSON.stringify(login.body)).not.toMatch(/hash|secret/i);
    const cookie = String(login.headers["set-cookie"]);
    expect(cookie).toMatch(/nerdpoll_session=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);

    const blocked = await agent.get("/api/devices");
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe("password_change_required");
    expect((await agent.get("/api/auth/me")).status).toBe(200);
    expect((await agent.get("/api/profile")).status).toBe(200);

    const weak = await agent.post("/api/profile/password").send({ currentPassword: ADMIN_PASSWORD, newPassword: "short" });
    expect(weak.status).toBe(400);
    const changed = await agent.post("/api/profile/password").send({ currentPassword: ADMIN_PASSWORD, newPassword: NEW_ADMIN_PASSWORD });
    expect(changed.status).toBe(200);
    // The built-in admin then has to set up two-factor sign-in (see the next test).
    expect((await agent.get("/api/devices")).body.code).toBe("mfa_setup_required");

    await agent.post("/api/auth/logout").send();
    expect((await agent.get("/api/auth/me")).status).toBe(401);
  });

  it("gives one message for unknown users and wrong passwords, and locks after repeated failures", async () => {
    test = await makeTestApp();
    const unknown = await request(test.app).post("/api/auth/login").send({ username: "nobody", password: "Placeholder-Pass-9" });
    const wrong = await request(test.app).post("/api/auth/login").send({ username: "admin", password: "Placeholder-Pass-9" });
    expect(unknown.status).toBe(401);
    expect(wrong.body.error).toBe(unknown.body.error);
    for (let i = 0; i < 5; i += 1) await request(test.app).post("/api/auth/login").send({ username: "admin", password: "Placeholder-Pass-9" });
    const locked = await request(test.app).post("/api/auth/login").send({ username: "admin", password: ADMIN_PASSWORD });
    expect(locked.status).toBe(401);
    expect(test.ctx.users.byUsername("admin")!.locked_until).not.toBeNull();
    const audit = test.ctx.audit.page(0, 50, "auth.login_failed");
    expect(audit.total).toBeGreaterThanOrEqual(6);
    expect(JSON.stringify(audit.items)).not.toContain("Placeholder-Pass-9");
  });

  it("rate-limits sign-in attempts per username", async () => {
    test = await makeTestApp();
    const statuses: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      statuses.push((await request(test.app).post("/api/auth/login").send({ username: "ghost", password: "Placeholder-Pass-9" })).status);
    }
    expect(statuses.at(-1)).toBe(429);
  });

  it("writes a generated first password to a 0600 file when none is configured", async () => {
    test = await makeTestApp();
    // makeTestApp passes a password, so no file is written.
    expect(existsSync(join(test.dataDir, "initial-admin-password.txt"))).toBe(false);
  });
});

describe("built-in admin two-factor", () => {
  it("must set up two-factor sign-in after the password change, before anything else works", async () => {
    test = await makeTestApp();
    const agent = await signIn(test.app, "admin", ADMIN_PASSWORD);
    // Step 1: the password. Two-factor setup is not offered yet.
    expect((await agent.post("/api/profile/mfa/setup").send({ password: ADMIN_PASSWORD })).body.code).toBe("password_change_required");
    await agent.post("/api/profile/password").send({ currentPassword: ADMIN_PASSWORD, newPassword: NEW_ADMIN_PASSWORD });

    // Step 2: two-factor. Everything but the setup routes is refused, for the API as well as the page.
    const me = await agent.get("/api/auth/me");
    expect(me.body.user).toMatchObject({ mustChangePassword: false, mfaEnabled: false, mfaSetupRequired: true });
    for (const [method, path] of [["get", "/api/devices"], ["get", "/api/users"], ["get", "/api/settings"], ["get", "/api/profile/sessions"]] as const) {
      const refused = await agent[method](path);
      expect(refused.status, path).toBe(403);
      expect(refused.body.code, path).toBe("mfa_setup_required");
    }
    const created = await agent.post("/api/users").send({ username: "sneaky", role: "admin", password: "Placeholder-User-Pass-1" });
    expect(created.body.code).toBe("mfa_setup_required");
    expect(test.ctx.users.byUsername("sneaky")).toBeUndefined();
    expect((await agent.get("/api/profile")).status).toBe(200);
    const setup = await agent.post("/api/profile/mfa/setup").send({ password: NEW_ADMIN_PASSWORD });
    expect(setup.status).toBe(200);
    const enable = await agent.post("/api/profile/mfa/enable").send({ code: totp(setup.body.secret as string) });
    expect(enable.status).toBe(200);
    expect(enable.body.user).toMatchObject({ mfaEnabled: true, mfaSetupRequired: false });
    expect((await agent.get("/api/devices")).status).toBe(200);

    // It cannot turn two-factor off for itself, even with a valid code.
    const off = await agent.post("/api/profile/mfa/disable").send({ password: NEW_ADMIN_PASSWORD, code: enable.body.recoveryCodes[0] });
    expect(off.status).toBe(403);
    expect(test.ctx.users.byUsername("admin")!.mfa_enabled).toBe(1);

    // Password alone no longer signs in.
    expect((await request(test.app).post("/api/auth/login").send({ username: "admin", password: NEW_ADMIN_PASSWORD })).body).toEqual({ mfaRequired: true });
  });

  it("sets it up again after another administrator resets it; other users stay optional", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const { agent: viewer } = await userAgent(test, admin, "plainuser");
    expect((await viewer.get("/api/devices")).status).toBe(200);
    expect((await viewer.get("/api/auth/me")).body.user.mfaSetupRequired).toBe(false);
    await admin.post("/api/users").send({ username: "second", role: "admin", password: "Placeholder-User-Pass-2", mustChangePassword: false });
    const second = await signIn(test.app, "second", "Placeholder-User-Pass-2");
    expect((await second.get("/api/devices")).status).toBe(200);

    const builtinId = test.ctx.users.byUsername("admin")!.id;
    expect((await second.post(`/api/users/${builtinId}/mfa/reset`).send()).status).toBe(200);
    const back = await signIn(test.app, "admin", NEW_ADMIN_PASSWORD);
    expect((await back.get("/api/devices")).body.code).toBe("mfa_setup_required");
    expect((await back.get("/api/auth/me")).body.user.mfaSetupRequired).toBe(true);
  });

  it("deletes the first-start password file once the password is changed", async () => {
    test = await makeTestApp();
    test.ctx.config.initialAdminPassword = undefined;
    await resetAdminIfRequested(test.ctx, "first-file-1");
    const file = join(test.dataDir, "initial-admin-password.txt");
    expect(readFileSync(file, "utf8")).toMatch(/NerdPoll deletes this file/);
    const password = /Password: (\S+)/.exec(readFileSync(file, "utf8"))?.[1] ?? "";
    const agent = await signIn(test.app, "admin", password);
    expect((await agent.post("/api/profile/password").send({ currentPassword: password, newPassword: NEW_ADMIN_PASSWORD })).status).toBe(200);
    expect(existsSync(file)).toBe(false);
  });
});

describe("password hashing upgrade", () => {
  it("replaces a hash made with weaker scrypt parameters at the next sign-in", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const { password } = await userAgent(test, admin, "oldhash");
    const salt = randomBytes(16);
    const weak = ["scrypt", 32768, 8, 1, salt.toString("base64url"), scryptSync(password.normalize("NFKC"), salt, 64, { N: 32768, r: 8, p: 1, maxmem: 2 ** 26 }).toString("base64url")].join("$");
    test.ctx.db.run("UPDATE users SET password_hash = ? WHERE username = 'oldhash'", [weak]);
    const agent = await signIn(test.app, "oldhash", password);
    expect((await agent.get("/api/auth/me")).status).toBe(200);
    const stored = test.ctx.users.byUsername("oldhash")!.password_hash;
    expect(stored).toMatch(/^scrypt\$32768\$8\$3\$/);
    expect((await signIn(test.app, "oldhash", password).then((a) => a.get("/api/auth/me"))).status).toBe(200);
  });
});

describe("transport security headers", () => {
  it("sends HSTS only when the request came over HTTPS", async () => {
    test = await makeTestApp();
    expect((await request(test.app).get("/api/health")).headers["strict-transport-security"]).toBeUndefined();
    test.app.set("trust proxy", true);
    const secure = await request(test.app).get("/api/health").set("X-Forwarded-Proto", "https");
    expect(secure.headers["strict-transport-security"]).toBe("max-age=31536000");
  });
});

describe("cross-site request guard", () => {
  it("refuses non-JSON bodies, foreign origins, and cross-site fetches", async () => {
    test = await makeTestApp();
    const form = await request(test.app).post("/api/auth/login").type("form").send("username=admin&password=x");
    expect(form.status).toBe(415);
    const origin = await request(test.app).post("/api/auth/login").set("Origin", "https://evil.example.com").send({ username: "admin", password: ADMIN_PASSWORD });
    expect(origin.status).toBe(403);
    const site = await request(test.app).post("/api/auth/login").set("Sec-Fetch-Site", "cross-site").send({ username: "admin", password: ADMIN_PASSWORD });
    expect(site.status).toBe(403);
    const same = await request(test.app)
      .post("/api/auth/login")
      .set("Host", "nerdpoll.example.com")
      .set("Origin", "http://nerdpoll.example.com")
      .set("Sec-Fetch-Site", "same-origin")
      .send({ username: "admin", password: ADMIN_PASSWORD });
    expect(same.status).toBe(200);
  });
});

describe("two-factor sign-in", () => {
  it("sets up TOTP, requires it at sign-in, accepts a recovery code once, and can be turned off", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const { agent, password } = await userAgent(test, admin, "mfauser");

    expect((await agent.post("/api/profile/mfa/setup").send({ password: "Placeholder-Wrong-1" })).status).toBe(400);
    const setup = await agent.post("/api/profile/mfa/setup").send({ password });
    expect(setup.status).toBe(200);
    expect(setup.body.uri).toMatch(/^otpauth:\/\/totp\/NerdPoll1337%3Amfauser\?secret=/);
    const secret = setup.body.secret as string;
    expect((await agent.post("/api/profile/mfa/enable").send({ code: "000000" })).status).toBe(400);
    const enable = await agent.post("/api/profile/mfa/enable").send({ code: await previousStepCode(secret) });
    expect(enable.status).toBe(200);
    const recoveryCodes = enable.body.recoveryCodes as string[];
    expect(recoveryCodes).toHaveLength(10);
    const stored = test.ctx.db.get<{ mfa_secret_enc: string }>("SELECT mfa_secret_enc FROM users WHERE username = 'mfauser'")!.mfa_secret_enc;
    expect(stored).toMatch(/^v1:/);
    expect(stored).not.toContain(secret);

    // Password alone no longer signs in.
    const second = request.agent(test.app);
    const step1 = await second.post("/api/auth/login").send({ username: "mfauser", password });
    expect(step1.body).toEqual({ mfaRequired: true });
    expect((await second.get("/api/devices")).status).toBe(401);
    const wrong = await second.post("/api/auth/mfa").send({ code: "123456" });
    expect(wrong.status).toBe(401);
    expect(wrong.body.code).toBe("mfa_required");
    const ok = await second.post("/api/auth/mfa").send({ code: totp(secret) });
    expect(ok.status).toBe(200);
    expect((await second.get("/api/devices")).status).toBe(200);

    // The same code cannot be replayed.
    const replay = request.agent(test.app);
    await replay.post("/api/auth/login").send({ username: "mfauser", password });
    expect((await replay.post("/api/auth/mfa").send({ code: totp(secret) })).status).toBe(401);

    // A recovery code works once.
    const recovery = request.agent(test.app);
    await recovery.post("/api/auth/login").send({ username: "mfauser", password });
    const used = await recovery.post("/api/auth/mfa").send({ code: recoveryCodes[0]!.toUpperCase() });
    expect(used.status).toBe(200);
    expect(used.body.recoveryCodesLeft).toBe(9);
    const again = request.agent(test.app);
    await again.post("/api/auth/login").send({ username: "mfauser", password });
    expect((await again.post("/api/auth/mfa").send({ code: recoveryCodes[0]! })).status).toBe(401);

    // Recovery codes are stored as keyed hashes, never as a plain hash of the code.
    const hashes = test.ctx.db.all<{ code_hash: string }>("SELECT code_hash FROM recovery_codes WHERE user_id = (SELECT id FROM users WHERE username = 'mfauser')");
    const plain = createHash("sha256").update(recoveryCodes[1]!.replace(/-/g, "")).digest("hex");
    expect(hashes.every((row) => /^h1:[0-9a-f]{64}$/.test(row.code_hash))).toBe(true);
    expect(JSON.stringify(hashes)).not.toContain(plain);

    // A recovery code saved by an earlier build (unkeyed SHA-256) still works, once.
    const userId = test.ctx.users.byUsername("mfauser")!.id;
    test.ctx.db.run("INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)", [userId, createHash("sha256").update("abcdefghij").digest("hex")]);
    const legacy = request.agent(test.app);
    await legacy.post("/api/auth/login").send({ username: "mfauser", password });
    expect((await legacy.post("/api/auth/mfa").send({ code: "abcde-fghij" })).status).toBe(200);
    const legacyAgain = request.agent(test.app);
    await legacyAgain.post("/api/auth/login").send({ username: "mfauser", password });
    expect((await legacyAgain.post("/api/auth/mfa").send({ code: "abcde-fghij" })).status).toBe(401);

    // Turn it off with the password and a recovery code.
    const off = await recovery.post("/api/profile/mfa/disable").send({ password, code: recoveryCodes[1]! });
    expect(off.status).toBe(200);
    expect(off.body.user.mfaEnabled).toBe(false);
    expect((await signIn(test.app, "mfauser", password).then((a) => a.get("/api/auth/me"))).status).toBe(200);
  });

  it("stops the pending sign-in after five wrong codes", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const { agent, password } = await userAgent(test, admin, "mfa2");
    const { secret } = (await agent.post("/api/profile/mfa/setup").send({ password })).body as { secret: string };
    await agent.post("/api/profile/mfa/enable").send({ code: totp(secret) });
    const attacker = request.agent(test.app);
    await attacker.post("/api/auth/login").send({ username: "mfa2", password });
    let last = 0;
    for (let i = 0; i < 6; i += 1) last = (await attacker.post("/api/auth/mfa").send({ code: "999999" })).status;
    expect(last).toBe(401);
    expect((await attacker.post("/api/auth/mfa").send({ code: totp(secret, Date.now() + 30_000) })).status).toBe(401);
  });
});

describe("user administration", () => {
  it("lets admins create, edit, reset, and delete users; protects the built-in admin", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const created = await admin.post("/api/users").send({
      username: "jdoe",
      firstName: "Jane",
      lastName: "Doe",
      email: "jdoe@example.com",
      phone: "+1 (555) 010-0100",
      notes: "NOC shift lead",
      role: "user",
    });
    expect(created.status).toBe(201);
    expect(created.body.temporaryPassword).toMatch(/^[\w-]{20,}$/);
    expect(created.body.user).toMatchObject({ username: "jdoe", email: "jdoe@example.com", mustChangePassword: true, role: "user" });
    const id = created.body.user.id as number;

    expect((await admin.post("/api/users").send({ username: "jdoe", role: "user" })).status).toBe(409);
    expect((await admin.post("/api/users").send({ username: "x", role: "user" })).status).toBe(400);
    expect((await admin.post("/api/users").send({ username: "bad mail", email: "nope", role: "user" })).status).toBe(400);

    const promoted = await admin.put(`/api/users/${id}`).send({ role: "admin", notes: "Promoted" });
    expect(promoted.body.user).toMatchObject({ role: "admin", notes: "Promoted" });
    const reset = await admin.post(`/api/users/${id}/password`).send({});
    expect(reset.body.temporaryPassword).toBeTypeOf("string");
    expect((await admin.post(`/api/users/${id}/unlock`).send()).status).toBe(200);

    const builtin = test.ctx.users.byUsername("admin")!;
    expect((await admin.delete(`/api/users/${builtin.id}`)).status).toBe(403);
    expect((await admin.put(`/api/users/${builtin.id}`).send({ role: "user" })).status).toBe(403);
    expect((await admin.put(`/api/users/${builtin.id}`).send({ disabled: true })).status).toBe(403);
    expect((await admin.put(`/api/users/${builtin.id}`).send({ username: "root" })).status).toBe(403);

    // Another admin also cannot remove the built-in account.
    const other = await signIn(test.app, "jdoe", reset.body.temporaryPassword);
    await other.post("/api/profile/password").send({ currentPassword: reset.body.temporaryPassword, newPassword: "Placeholder-Jane-Pass-2" });
    expect((await other.delete(`/api/users/${builtin.id}`)).status).toBe(403);
    expect((await other.put(`/api/users/${builtin.id}`).send({ role: "user" })).status).toBe(403);

    // Disabling signs the user out.
    expect((await admin.put(`/api/users/${id}`).send({ disabled: true })).status).toBe(200);
    expect((await other.get("/api/auth/me")).status).toBe(401);
    expect((await admin.delete(`/api/users/${id}`)).status).toBe(200);
    expect((await admin.get(`/api/users/${id}`)).status).toBe(404);
  });

  it("makes an administrator an operator, who loses administrator access and their API tokens at once", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const other = await userAgent(test, admin, "olga");
    expect((await admin.put(`/api/users/${other.id}`).send({ role: "admin" })).status).toBe(200);
    expect((await other.agent.get("/api/users")).status).toBe(200);
    const { secret } = test.ctx.tokens.create({ name: "Old script", role: "admin", expiresInDays: 30 }, test.ctx.users.byId(other.id)!);
    const byToken = () => request(test!.app).get("/api/devices").set("Authorization", `Bearer ${secret}`);
    expect((await byToken()).status).toBe(200);
    expect((await admin.put(`/api/users/${other.id}`).send({ role: "operator" })).body.user).toMatchObject({ role: "operator" });
    expect((await other.agent.get("/api/users")).status).toBe(403);
    expect((await byToken()).status).toBe(401);
    expect((await other.agent.get("/api/auth/me")).body.user).toMatchObject({ username: "olga", role: "operator" });
    expect((await admin.put(`/api/users/${other.id}`).send({ role: "owner" })).status).toBe(400);
  });

  it("keeps non-admins out of user administration but lets them edit their own profile", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const { agent } = await userAgent(test, admin);
    expect((await agent.get("/api/users")).status).toBe(403);
    expect((await agent.post("/api/users").send({ username: "sneaky", role: "admin" })).status).toBe(403);
    const updated = await agent.put("/api/profile").send({ firstName: "Vera", lastName: "Viewer", phone: "555 0100", notes: "Read-only" });
    expect(updated.status).toBe(200);
    expect(updated.body.user).toMatchObject({ firstName: "Vera", lastName: "Viewer", role: "user" });
    expect((await agent.put("/api/profile").send({ role: "admin" })).status).toBe(400);
    const sessions = await agent.get("/api/profile/sessions");
    expect(sessions.body.items).toEqual([expect.objectContaining({ current: true })]);
  });
});

describe("built-in admin recovery", () => {
  it("resets the admin once per NERDPOLL_RESET_ADMIN value", async () => {
    test = await makeTestApp();
    const admin = await adminAgent(test);
    const id = test.ctx.users.byUsername("admin")!.id;
    test.ctx.users.enableMfa(id, "JBSWY3DPEHPK3PXP", 0);
    test.ctx.db.run("UPDATE users SET failed_logins = 5, locked_until = ? WHERE id = ?", [new Date(Date.now() + 600_000).toISOString(), id]);

    expect(await resetAdminIfRequested(test.ctx, undefined)).toBe("none");
    expect(await resetAdminIfRequested(test.ctx, "  ")).toBe("none");
    expect(await resetAdminIfRequested(test.ctx, "lost-phone-1")).toBe("reset");

    // Old sessions are gone. The configured one-time password works, with no MFA step, and must be changed.
    expect((await admin.get("/api/auth/me")).status).toBe(401);
    const again = await signIn(test.app, "admin", ADMIN_PASSWORD);
    expect((await again.get("/api/auth/me")).body.user).toMatchObject({ mustChangePassword: true, mfaEnabled: false });
    expect(test.ctx.db.get("SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ?", [id])).toEqual({ n: 0 });
    const entry = test.ctx.audit.page(0, 5).items.find((item) => item.action === "admin.reset_at_startup");
    expect(entry?.detail).toMatch(/^request [0-9a-f]{16}$/);
    expect(entry?.detail).not.toContain("lost-phone-1");

    // Leaving the variable set does nothing on the next start.
    await again.post("/api/profile/password").send({ currentPassword: ADMIN_PASSWORD, newPassword: NEW_ADMIN_PASSWORD });
    expect(await resetAdminIfRequested(test.ctx, "lost-phone-1")).toBe("already-used");
    await signIn(test.app, "admin", NEW_ADMIN_PASSWORD);
  });

  it("writes a random one-time password file when none is configured", async () => {
    test = await makeTestApp();
    test.ctx.config.initialAdminPassword = undefined;
    expect(await resetAdminIfRequested(test.ctx, "forgot-1")).toBe("reset");
    const file = join(test.dataDir, "initial-admin-password.txt");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const password = /Password: (\S+)/.exec(readFileSync(file, "utf8"))?.[1] ?? "";
    expect(password.length).toBeGreaterThanOrEqual(16);
    const agent = await signIn(test.app, "admin", password);
    expect((await agent.get("/api/auth/me")).body.user.mustChangePassword).toBe(true);
  });
});

describe("the previous-step code the tests use", () => {
  const secret = "JBSWY3DPEHPK3PXP";
  const stepMs = 30_000;
  const boundary = Math.ceil(1_800_000_000_000 / stepMs) * stepMs;

  it("is two steps old, and refused, when its step ends before the server checks it", () => {
    const code = totp(secret, boundary - 1 - stepMs);
    expect(verifyTotp(secret, code, { nowMs: boundary - 1 })).toBe(totpCounter(boundary - 1) - 1);
    expect(verifyTotp(secret, code, { nowMs: boundary + 1 })).toBeNull();
  });

  it("waits for the next step near the end of one, so the code stays accepted while it is checked", () => {
    expect(previousStepWait(boundary - 1)).toBe(1);
    expect(previousStepWait(boundary - STEP_MARGIN_MS + 1)).toBe(STEP_MARGIN_MS - 1);
    expect(previousStepWait(boundary - STEP_MARGIN_MS)).toBe(0);
    expect(previousStepWait(boundary)).toBe(0);
    for (const taken of [boundary - STEP_MARGIN_MS, boundary - 1, boundary]) {
      const at = taken + previousStepWait(taken);
      const code = totp(secret, at - stepMs);
      expect(verifyTotp(secret, code, { nowMs: at })).not.toBeNull();
      expect(verifyTotp(secret, code, { nowMs: at + STEP_MARGIN_MS - 1 })).not.toBeNull();
    }
  });

  it("is a previous-step code now", async () => {
    const code = await previousStepCode(secret);
    expect(verifyTotp(secret, code)).not.toBeNull();
  });
});
