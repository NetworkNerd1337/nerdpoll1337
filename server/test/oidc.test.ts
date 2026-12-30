// Single sign-on with OpenID Connect (#135): the authorization code flow with PKCE against a fake provider on
// 127.0.0.1 whose keys are made at run time. Each way an ID token can be wrong is refused, a state is used once,
// groups give the role, the client secret is never returned, and the built-in admin keeps its password.
import request from "supertest";
import { generateKeyPairSync, sign } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { FlowStore, JwksCache, OidcError, roleFor, usernameFrom, verifyIdToken, type Jwk } from "../src/auth/oidc.js";
import { settingsProblem, OidcSettingsBody } from "../src/auth/oidcStore.js";
import { startFakeOidc, type FakeOidc } from "./fakeOidc.js";
import { adminAgent, makeTestApp, NEW_ADMIN_PASSWORD, signIn, userAgent, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
let closeProvider: (() => Promise<void>) | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
  await closeProvider?.();
  closeProvider = undefined;
});

type Agent = ReturnType<typeof request.agent>;

async function setUp(settings: Record<string, unknown> = {}) {
  test = await makeTestApp();
  const started = await startFakeOidc();
  closeProvider = started.close;
  const provider = started.provider;
  const admin = await adminAgent(test);
  const saved = await admin.put("/api/settings/oidc").send({
    enabled: true,
    name: "Lab SSO",
    issuer: provider.issuer,
    clientId: provider.clientId,
    clientSecret: provider.clientSecret,
    adminGroups: "nerdpoll-admins",
    operatorGroups: "nerdpoll-operators",
    viewerGroups: "nerdpoll-viewers",
    allowHttp: true,
    ...settings,
  });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  return { provider, admin };
}

/** Start at NerdPoll, let the provider answer, and bring its answer back: the callback's redirect. */
async function signInThrough(agent: Agent): Promise<string> {
  const start = await agent.get("/api/auth/oidc/start");
  expect(start.status).toBe(302);
  const authorize = await fetch(start.headers.location as string, { redirect: "manual" });
  expect(authorize.status).toBe(302);
  const back = new URL(authorize.headers.get("location")!);
  const done = await agent.get(`${back.pathname}${back.search}`);
  expect(done.status).toBe(302);
  return done.headers.location as string;
}

const audit = (t: TestApp, action: string) => t.ctx.db.all<{ username: string; target: string; detail: string }>("SELECT username, target, detail FROM audit_log WHERE action = ? ORDER BY id", [action]);

describe("single sign-on (#135)", () => {
  it("signs a new user in through the provider, as the role their groups give, and updates the role at each sign-in", async () => {
    const { provider } = await setUp();
    const info = await request(test!.app).get("/api/auth/oidc");
    expect(info.body).toEqual({ enabled: true, name: "Lab SSO", localSignIn: "everyone" });

    const browser = request.agent(test!.app);
    const start = await browser.get("/api/auth/oidc/start");
    const location = new URL(start.headers.location as string);
    expect(location.origin + location.pathname).toBe(`${provider.issuer}/authorize`);
    expect(Object.fromEntries(location.searchParams)).toMatchObject({ response_type: "code", client_id: "nerdpoll", scope: "openid profile email", code_challenge_method: "S256" });
    expect(location.searchParams.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api\/auth\/oidc\/callback$/);
    for (const name of ["state", "nonce", "code_challenge"]) expect(location.searchParams.get(name)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // The cookie that binds the flow to this browser: Lax, so it comes back from the provider, and only to /api/auth/oidc.
    const cookie = (start.headers["set-cookie"] as unknown as string[]).find((value) => value.startsWith("nerdpoll_oidc="))!;
    expect(cookie).toMatch(/Path=\/api\/auth\/oidc; HttpOnly; SameSite=Lax; Max-Age=600/);

    expect(await signInThrough(browser)).toBe("/");
    const me = await browser.get("/api/auth/me");
    expect(me.status).toBe(200);
    expect(me.body.user).toMatchObject({ username: "oidc-viewer", role: "user", sso: true, email: "oidc-viewer@example.com", firstName: "Olive", lastName: "Viewer", mfaEnabled: false, mustChangePassword: false });
    // The client secret went to the token endpoint, with Basic authentication, and nowhere else.
    expect(provider.secretsSeen).toEqual([provider.clientSecret]);
    expect(provider.requests.find((item) => item.path === "/token")?.auth).toBe("basic");
    expect(audit(test!, "user.create").at(-1)).toMatchObject({ target: "oidc-viewer", detail: "first single sign-on, as viewer" });
    expect(audit(test!, "auth.login").at(-1)).toMatchObject({ username: "oidc-viewer", detail: "single sign-on (Lab SSO)" });

    // In the operator group too: the higher role counts.
    provider.user = { ...provider.user, groups: ["nerdpoll-viewers", "nerdpoll-operators"] };
    const between = request.agent(test!.app);
    expect(await signInThrough(between)).toBe("/");
    expect((await between.get("/api/auth/me")).body.user).toMatchObject({ id: me.body.user.id, role: "operator" });

    // Moved to the admin group at the provider: the next sign-in makes them an administrator, the same user.
    provider.user = { ...provider.user, groups: ["nerdpoll-viewers", "nerdpoll-admins"] };
    const again = request.agent(test!.app);
    expect(await signInThrough(again)).toBe("/");
    const promoted = await again.get("/api/auth/me");
    expect(promoted.body.user).toMatchObject({ id: me.body.user.id, role: "admin" });
    expect(audit(test!, "user.role_from_sso").at(-1)).toMatchObject({ target: "oidc-viewer", detail: "operator → admin, from the groups" });
    expect(test!.ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE oidc_subject = 'lab-sub-0001'")!.n).toBe(1);
  });

  it("refuses each ID token that is wrong, and says why in the audit log", async () => {
    const { provider } = await setUp();
    const cases: [FakeOidc["mode"], string][] = [
      ["bad_signature", "The ID token's signature does not match the provider's keys."],
      ["wrong_audience", "The ID token is for another client: its audience is not this client ID."],
      ["wrong_issuer", "The ID token was issued by https://idp.example.com/other"],
      ["expired", "The ID token has expired."],
      ["wrong_nonce", "The ID token's nonce is not the one this sign-in sent: it may be replayed."],
      ["alg_none", "The ID token is signed with none. NerdPoll accepts RS256, PS256, ES256, EdDSA."],
    ];
    for (const [mode, reason] of cases) {
      provider.mode = mode;
      const browser = request.agent(test!.app);
      expect(await signInThrough(browser), mode).toBe("/?sso=failed");
      expect((await browser.get("/api/auth/me")).status, mode).toBe(401);
      expect(audit(test!, "auth.oidc_failed").at(-1)!.detail, mode).toContain(reason);
    }
    expect(test!.ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE oidc_subject IS NOT NULL")!.n).toBe(0);

    // The provider says no.
    provider.mode = "deny";
    expect(await signInThrough(request.agent(test!.app))).toBe("/?sso=provider");
    expect(audit(test!, "auth.oidc_failed").at(-1)!.detail).toBe("the provider refused the sign-in (access_denied: The user is not assigned to this application.)");
    // No audit entry holds a token, a code, or the client secret.
    for (const row of test!.ctx.db.all<{ detail: string }>("SELECT detail FROM audit_log")) {
      expect(row.detail).not.toContain(provider.clientSecret);
      expect(row.detail).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}/);
    }
  });

  it("uses a state once, only in the browser that started it, and refuses a code the provider already traded", async () => {
    await setUp();
    const browser = request.agent(test!.app);
    const start = await browser.get("/api/auth/oidc/start");
    const authorize = await fetch(start.headers.location as string, { redirect: "manual" });
    const back = new URL(authorize.headers.get("location")!);
    const callback = `${back.pathname}${back.search}`;

    // Another browser with the same callback address: no binding cookie, so no sign-in, and the state is spent.
    const other = request.agent(test!.app);
    expect((await other.get(callback)).headers.location).toBe("/?sso=expired");
    expect((await browser.get(callback)).headers.location).toBe("/?sso=expired");
    expect(audit(test!, "auth.oidc_failed").at(-1)!.detail).toBe("unknown, expired, or replayed sign-in (state), or from another browser");

    // A fresh sign-in works once; the same callback a second time is a replay.
    const fresh = request.agent(test!.app);
    const s2 = await fresh.get("/api/auth/oidc/start");
    const a2 = await fetch(s2.headers.location as string, { redirect: "manual" });
    const b2 = new URL(a2.headers.get("location")!);
    expect((await fresh.get(`${b2.pathname}${b2.search}`)).headers.location).toBe("/");
    expect((await fresh.get(`${b2.pathname}${b2.search}`)).headers.location).toBe("/?sso=expired");
  });

  it("maps groups to roles, refuses users in no group unless viewers are the default, and reads groups from userinfo", async () => {
    const { provider, admin } = await setUp();
    provider.user = { sub: "lab-sub-0002", preferred_username: "nobody@example.com", groups: ["staff"] };
    expect(await signInThrough(request.agent(test!.app))).toBe("/?sso=no_access");
    expect(audit(test!, "auth.oidc_failed").at(-1)).toMatchObject({ target: "nobody@example.com", detail: "in no group with access to NerdPoll (1 group in groups)" });

    const body = (await admin.get("/api/settings/oidc")).body.settings;
    const { hasClientSecret: _set, updatedAt: _at, ...rest } = body;
    expect((await admin.put("/api/settings/oidc").send({ ...rest, defaultRole: "user" })).status).toBe(200);
    const browser = request.agent(test!.app);
    expect(await signInThrough(browser)).toBe("/");
    // An email-like name becomes a NerdPoll user name.
    expect((await browser.get("/api/auth/me")).body.user).toMatchObject({ username: "nobody_example.com", role: "user" });

    // Groups the ID token does not carry are read from userinfo, whose sub must match.
    provider.user = { sub: "lab-sub-0003", preferred_username: "ui-admin", groups: ["nerdpoll-admins"] };
    provider.mode = "groups_in_userinfo";
    const viaUserinfo = request.agent(test!.app);
    expect(await signInThrough(viaUserinfo)).toBe("/");
    expect((await viaUserinfo.get("/api/auth/me")).body.user).toMatchObject({ username: "ui-admin", role: "admin" });
    expect(provider.requests.some((item) => item.path === "/userinfo" && item.auth === "bearer")).toBe(true);
  });

  it("signs in with each algorithm NerdPoll accepts", async () => {
    const { provider } = await setUp();
    for (const [index, alg] of (["PS256", "ES256", "EdDSA"] as const).entries()) {
      provider.alg = alg;
      provider.user = { sub: `lab-alg-${index}`, preferred_username: `alg-${alg.toLowerCase()}`, groups: ["nerdpoll-viewers"] };
      const browser = request.agent(test!.app);
      expect(await signInThrough(browser), alg).toBe("/");
      expect((await browser.get("/api/auth/me")).body.user.username).toBe(`alg-${alg.toLowerCase()}`);
    }
  });

  it("refuses a disabled user and a name a local user has, and keeps a single sign-on user away from passwords", async () => {
    const { provider, admin } = await setUp();
    // A local user named like the provider's user is never taken over.
    const local = await userAgent(test!, admin, "oidc-viewer");
    expect(await signInThrough(request.agent(test!.app))).toBe("/?sso=conflict");
    expect(audit(test!, "auth.oidc_failed").at(-1)).toMatchObject({ target: "oidc-viewer", detail: "a NerdPoll user of that name exists and is not linked to the provider" });
    expect((await admin.delete(`/api/users/${local.id}`)).status).toBe(200);

    const browser = request.agent(test!.app);
    expect(await signInThrough(browser)).toBe("/");
    const user = (await browser.get("/api/auth/me")).body.user;
    // No password of their own: they cannot change or be given one, nor set up two-factor sign-in here.
    const change = await browser.post("/api/profile/password").send({ currentPassword: "anything-at-all-1", newPassword: "Another-Pass-Word-9" });
    expect(change.status).toBe(409);
    expect(change.body.error).toBe("You sign in through single sign-on: your password and two-factor sign-in are kept by the identity provider.");
    expect((await browser.post("/api/profile/mfa/setup").send({ password: "anything-at-all-1" })).status).toBe(409);
    const reset = await admin.post(`/api/users/${user.id}/password`).send({});
    expect(reset.status).toBe(409);
    expect(reset.body.error).toBe("oidc-viewer signs in through single sign-on: the identity provider keeps their password.");
    expect((await request(test!.app).post("/api/auth/login").send({ username: "oidc-viewer", password: "sso" })).status).toBe(401);

    // Disabled in NerdPoll: the provider's yes is not enough.
    expect((await admin.put(`/api/users/${user.id}`).send({ disabled: true })).status).toBe(200);
    expect(await signInThrough(request.agent(test!.app))).toBe("/?sso=disabled");
    expect(provider.secretsSeen.every((secret) => secret === provider.clientSecret)).toBe(true);
  });

  it("can keep password sign-in for the built-in admin alone, who keeps its password and two-factor sign-in", async () => {
    const { admin } = await setUp({ localSignIn: "builtin" });
    await admin.post("/api/users").send({ username: "local-user", role: "user", password: "Placeholder-User-Pass-1", mustChangePassword: false });
    expect((await request(test!.app).get("/api/auth/oidc")).body).toEqual({ enabled: true, name: "Lab SSO", localSignIn: "builtin" });
    const refused = await request(test!.app).post("/api/auth/login").send({ username: "local-user", password: "Placeholder-User-Pass-1" });
    expect(refused.status).toBe(401);
    expect(refused.body.error).toBe("Sign in with Lab SSO: password sign-in is only for the built-in admin.");
    // The same for a name no one has, so the answer tells nothing.
    expect((await request(test!.app).post("/api/auth/login").send({ username: "no-such-user", password: "x" })).body.error).toBe(refused.body.error);
    const builtin = await request(test!.app).post("/api/auth/login").send({ username: "admin", password: NEW_ADMIN_PASSWORD });
    expect(builtin.status).toBe(200);
    expect(builtin.body.mfaRequired).toBe(true);
    // Turning single sign-on off lets everyone use their password again.
    const body = (await admin.get("/api/settings/oidc")).body.settings;
    const { hasClientSecret: _set, updatedAt: _at, ...rest } = body;
    expect((await admin.put("/api/settings/oidc").send({ ...rest, enabled: false, localSignIn: "everyone" })).status).toBe(200);
    await signIn(test!.app, "local-user", "Placeholder-User-Pass-1");
  });

  it("keeps the client secret encrypted and never returns it; only administrators read, change, or test the settings", async () => {
    const { provider, admin } = await setUp();
    const read = await admin.get("/api/settings/oidc");
    expect(read.status).toBe(200);
    expect(read.body.settings).toMatchObject({ enabled: true, name: "Lab SSO", clientId: "nerdpoll", hasClientSecret: true, adminGroups: "nerdpoll-admins", operatorGroups: "nerdpoll-operators", allowHttp: true });
    expect(read.body.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api\/auth\/oidc\/callback$/);
    expect(JSON.stringify(read.body)).not.toContain(provider.clientSecret);
    const row = test!.ctx.db.get<{ client_secret_enc: string }>("SELECT client_secret_enc FROM oidc_settings")!;
    expect(row.client_secret_enc).not.toContain(provider.clientSecret);
    expect(test!.ctx.box.decrypt(row.client_secret_enc, "oidc_settings:1:client_secret")).toBe(provider.clientSecret);
    expect(audit(test!, "settings.oidc").at(-1)!.detail).toBe(`on (turned on), issuer ${provider.issuer}, client secret changed, password sign-in for everyone`);
    for (const entry of test!.ctx.db.all<{ detail: string }>("SELECT detail FROM audit_log")) expect(entry.detail).not.toContain(provider.clientSecret);

    // Leaving the secret out keeps it; null removes it (a public client).
    const { hasClientSecret: _set, updatedAt: _at, ...rest } = read.body.settings;
    expect((await admin.put("/api/settings/oidc").send({ ...rest, name: "Lab" })).body.settings.hasClientSecret).toBe(true);
    expect((await admin.put("/api/settings/oidc").send({ ...rest, clientSecret: null })).body.settings.hasClientSecret).toBe(false);

    const tested = await admin.post("/api/settings/oidc/test").send({ issuer: provider.issuer, allowHttp: true });
    expect(tested.status).toBe(200);
    expect(tested.body).toMatchObject({ ok: true, issuer: provider.issuer, keys: 3, pkceS256: true, userinfoEndpoint: `${provider.issuer}/userinfo`, message: `Found ${provider.issuer}: 3 signing keys, a userinfo endpoint.` });
    const plain = await admin.post("/api/settings/oidc/test").send({ issuer: provider.issuer });
    expect(plain.status).toBe(502);
    expect(plain.body.error).toMatch(/is not https:\/\/ \(http:\/\/127\.0\.0\.1:\d+\)\. Use https:\/\/, or allow plain HTTP for single sign-on\.$/);
    provider.discovery = { issuer: "https://idp.example.com/elsewhere", authorization_endpoint: "x" };
    expect((await admin.post("/api/settings/oidc/test").send({ issuer: provider.issuer, allowHttp: true })).body.error).toBe(
      "The discovery document names another issuer (https://idp.example.com/elsewhere). Enter the issuer exactly as the provider names it.",
    );

    const { agent: viewer } = await userAgent(test!, admin);
    expect((await viewer.get("/api/settings/oidc")).status).toBe(403);
    expect((await viewer.put("/api/settings/oidc").send({ enabled: false })).status).toBe(403);
    expect((await viewer.post("/api/settings/oidc/test").send({ issuer: provider.issuer })).status).toBe(403);

    // A form that could lock people out, or send a secret in the clear, is refused.
    const bad = (patch: Record<string, unknown>) => admin.put("/api/settings/oidc").send({ ...rest, ...patch });
    expect((await bad({ adminGroups: "", operatorGroups: "", viewerGroups: "", defaultRole: "none" })).body.error).toBe(
      "adminGroups: Name at least one group, or let users in no group sign in as viewers: otherwise no one could sign in.",
    );
    expect((await bad({ allowHttp: false })).body.error).toBe("issuer: Use an https:// address, or turn on Allow plain HTTP for single sign-on.");
    expect((await bad({ enabled: false, localSignIn: "builtin" })).body.error).toBe("localSignIn: Password sign-in can be limited to the built-in admin only while single sign-on is on.");
    expect((await bad({ scopes: "profile email" })).status).toBe(400);
    expect((await bad({ redirectUri: "https://nerdpoll.example.com/elsewhere" })).body.error).toBe("redirectUri: The address must end in /api/auth/oidc/callback.");
  });

  it("is off until an administrator turns it on", async () => {
    test = await makeTestApp();
    expect((await request(test.app).get("/api/auth/oidc")).body).toEqual({ enabled: false, name: "single sign-on", localSignIn: "everyone" });
    const start = await request(test.app).get("/api/auth/oidc/start");
    expect(start.status).toBe(302);
    expect(start.headers.location).toBe("/?sso=off");
    expect((await request(test.app).get("/api/auth/oidc/callback?state=x&code=y")).headers.location).toBe("/?sso=off");
  });
});

describe("ID token checks (#135)", () => {
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...rsa.publicKey.export({ format: "jwk" }), kid: "k1", use: "sig" } as Jwk;
  const now = 1_900_000_000;
  const token = (claims: Record<string, unknown>, header: Record<string, unknown> = { alg: "RS256", kid: "k1" }) => {
    const enc = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const data = `${enc(header)}.${enc(claims)}`;
    return `${data}.${sign("sha256", Buffer.from(data), rsa.privateKey).toString("base64url")}`;
  };
  const good = { iss: "https://idp.example.com", aud: "nerdpoll", sub: "s1", exp: now + 300, iat: now, nonce: "n1" };
  const check = (value: string) => verifyIdToken(value, { issuer: "https://idp.example.com", clientId: "nerdpoll", nonce: "n1", keys: async () => [jwk], now });
  const reason = async (value: string) => {
    try {
      await check(value);
      return "accepted";
    } catch (error) {
      return (error as OidcError).reason;
    }
  };

  it("accepts a good token and names what is wrong with each bad one", async () => {
    expect((await check(token(good))).sub).toBe("s1");
    expect(await reason(token({ ...good, aud: ["nerdpoll", "other"] }))).toBe("audience");
    expect((await check(token({ ...good, aud: ["nerdpoll", "other"], azp: "nerdpoll" }))).sub).toBe("s1");
    expect(await reason(token({ ...good, azp: "other" }))).toBe("audience");
    expect(await reason(token({ ...good, iat: now + 600 }))).toBe("not_yet_valid");
    expect(await reason(token({ ...good, exp: now - 61 }))).toBe("expired");
    expect((await check(token({ ...good, exp: now - 30 }))).sub).toBe("s1");
    expect(await reason(token({ ...good, sub: "" }))).toBe("subject");
    expect(await reason(token(good, { alg: "HS256", kid: "k1" }))).toBe("algorithm");
    expect(await reason(token(good, { alg: "RS256", kid: "unknown" }))).toBe("key");
    expect(await reason(token(good, { alg: "ES256", kid: "k1" }))).toBe("key");
    expect(await reason("not.a.jwt!")).toBe("malformed");
    expect(await reason("two.parts")).toBe("malformed");
    const [h, p] = token(good).split(".");
    expect(await reason(`${h}.${p}.${Buffer.alloc(256).toString("base64url")}`)).toBe("signature");
  });

  it("fetches the key set again for an unknown key, at most once a minute", async () => {
    let clock = 0;
    let fetches = 0;
    const cache = new JwksCache(async () => (fetches++, [jwk]), () => clock);
    await cache.keys("https://idp.example.com/jwks", "k1");
    await cache.keys("https://idp.example.com/jwks", "k1");
    expect(fetches).toBe(1);
    await cache.keys("https://idp.example.com/jwks", "rotated");
    await cache.keys("https://idp.example.com/jwks", "rotated");
    expect(fetches).toBe(1);
    clock = 61_000;
    await cache.keys("https://idp.example.com/jwks", "rotated");
    expect(fetches).toBe(2);
    clock += 60 * 60 * 1000;
    await cache.keys("https://idp.example.com/jwks", "k1");
    expect(fetches).toBe(3);
  });

  it("ends a sign-in after 10 minutes, and keeps at most 1000 under way", () => {
    let clock = 0;
    const flows = new FlowStore(() => clock, 3);
    const first = flows.start("https://nerdpoll.example.com/api/auth/oidc/callback");
    clock = 10 * 60 * 1000 + 1;
    expect(flows.take(first.state, first.binding)).toBeNull();
    const a = flows.start("x");
    flows.start("x");
    flows.start("x");
    flows.start("x");
    expect(flows.take(a.state, a.binding)).toBeNull();
    const b = flows.start("x");
    expect(flows.take(b.state, "wrong")).toBeNull();
    expect(flows.take(b.state, b.binding)).toBeNull();
    const c = flows.start("x");
    expect(flows.take(c.state, c.binding)).toMatchObject({ redirectUri: "x" });
  });

  it("maps groups, makes user names, and checks the settings", () => {
    const mapping = { adminGroups: "ops-admins\n/nerdpoll/admins", operatorGroups: "ops-mibs", viewerGroups: "ops", defaultRole: "none" as const };
    expect(roleFor(["ops", "/nerdpoll/admins"], mapping)).toBe("admin");
    expect(roleFor(["ops"], mapping)).toBe("user");
    expect(roleFor(["ops", "ops-mibs"], mapping)).toBe("operator");
    expect(roleFor(["ops-mibs", "ops-admins"], mapping)).toBe("admin");
    expect(roleFor(["Ops"], mapping)).toBeNull();
    expect(roleFor([], { ...mapping, defaultRole: "user" })).toBe("user");
    expect(usernameFrom("ana@example.com")).toBe("ana_example.com");
    expect(usernameFrom("Ana Pérez")).toBe("Ana_P_rez");
    expect(usernameFrom("ab")).toBeNull();
    expect(usernameFrom(42)).toBeNull();
    const base = OidcSettingsBody.parse({ enabled: true, issuer: "https://login.example.com/realms/ops", clientId: "nerdpoll", viewerGroups: "ops" });
    expect(settingsProblem(base)).toBeNull();
    expect(settingsProblem({ ...base, viewerGroups: "", operatorGroups: "ops-mibs" })).toBeNull();
    expect(settingsProblem({ ...base, issuer: "https://login.example.com/realms/ops?x=1" })).toBe("issuer: Enter the issuer alone, with no user name, query, or fragment.");
    expect(settingsProblem({ ...base, clientId: "" })).toBe("clientId: Enter the client ID the provider gave NerdPoll.");
  });
});
