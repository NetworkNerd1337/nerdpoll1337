// A fake OpenID Connect provider (#135) for the single sign-on tests and the acceptance lab. It holds to the rules
// a real one does: a code is single-use and bound to its client, redirect URI, and PKCE S256 challenge; the token
// endpoint checks the client's secret (Basic or in the form) and the verifier; userinfo wants the access token.
// Its signing keys are made when it starts and never written anywhere: no key is committed.
//
// A test chooses who signs in next (`user`) and can make the next ID token wrong in one way (`mode`), or sign
// with another algorithm (`alg`). Not a provider: it signs anyone in without asking, and has one client.
import { createHash, generateKeyPairSync, randomBytes, sign, constants, type KeyObject } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export type FakeOidcUser = { sub: string; preferred_username?: string; email?: string; given_name?: string; family_name?: string; groups?: string[] };

export type FakeOidcMode =
  | "ok"
  | "bad_signature"
  | "wrong_audience"
  | "wrong_issuer"
  | "expired"
  | "wrong_nonce"
  | "alg_none"
  | "groups_in_userinfo"
  | "deny";

export type FakeOidcAlg = "RS256" | "PS256" | "ES256" | "EdDSA";

export type FakeOidcRequest = { method: string; path: string; query: Record<string, string>; form: Record<string, string>; auth: "basic" | "post" | "none" | "bearer" };

type Grant = { clientId: string; redirectUri: string; nonce: string; challenge: string; user: FakeOidcUser; mode: FakeOidcMode; alg: FakeOidcAlg; scope: string };

export class FakeOidc {
  clientId = "nerdpoll";
  clientSecret = "placeholder-oidc-client-secret";
  /** Who signs in next. */
  user: FakeOidcUser = { sub: "lab-sub-0001", preferred_username: "oidc-viewer", email: "oidc-viewer@example.com", given_name: "Olive", family_name: "Viewer", groups: ["nerdpoll-viewers"] };
  /** How the next ID token is wrong, if at all. */
  mode: FakeOidcMode = "ok";
  alg: FakeOidcAlg = "RS256";
  /** What the discovery document says; a test can change it. */
  discovery: Record<string, unknown> | null = null;
  /** Every request, without secrets: the code, verifier, and client secret are left out. */
  readonly requests: FakeOidcRequest[] = [];
  /** Every client secret the token endpoint was sent, for the test that checks only it gets it. */
  readonly secretsSeen: string[] = [];

  private readonly grants = new Map<string, Grant>();
  private readonly accessTokens = new Map<string, Grant>();
  private readonly keys: Record<FakeOidcAlg, { kid: string; privateKey: KeyObject; publicKey: KeyObject }>;
  private readonly rogue: KeyObject;

  constructor(private readonly base: () => string) {
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const ed = generateKeyPairSync("ed25519");
    this.keys = {
      RS256: { kid: "lab-rsa-1", ...rsa },
      PS256: { kid: "lab-rsa-1", ...rsa },
      ES256: { kid: "lab-ec-1", ...ec },
      EdDSA: { kid: "lab-ed-1", ...ed },
    };
    this.rogue = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  }

  get issuer(): string {
    return this.base();
  }

  reset(): void {
    this.mode = "ok";
    this.alg = "RS256";
    this.discovery = null;
    this.requests.length = 0;
    this.secretsSeen.length = 0;
  }

  private jwks() {
    const seen = new Set<string>();
    const keys = [];
    for (const [alg, key] of Object.entries(this.keys) as [FakeOidcAlg, (typeof this.keys)[FakeOidcAlg]][]) {
      if (seen.has(key.kid)) continue;
      seen.add(key.kid);
      keys.push({ ...key.publicKey.export({ format: "jwk" }), kid: key.kid, use: "sig", ...(alg === "RS256" ? {} : { alg }) });
    }
    return { keys };
  }

  private metadata(): Record<string, unknown> {
    const issuer = this.issuer;
    return (
      this.discovery ?? {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        userinfo_endpoint: `${issuer}/userinfo`,
        jwks_uri: `${issuer}/jwks`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256", "PS256", "ES256", "EdDSA"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
        scopes_supported: ["openid", "profile", "email", "groups"],
      }
    );
  }

  private idToken(grant: Grant): string {
    const now = Math.floor(Date.now() / 1000);
    const alg = grant.mode === "alg_none" ? "none" : grant.alg;
    const key = this.keys[grant.alg];
    const header = { alg, typ: "JWT", kid: key.kid };
    const { groups, sub: _sub, ...profile } = grant.user;
    const claims: Record<string, unknown> = {
      iss: grant.mode === "wrong_issuer" ? "https://idp.example.com/other" : this.issuer,
      sub: grant.user.sub,
      aud: grant.mode === "wrong_audience" ? "someone-else" : grant.clientId,
      exp: grant.mode === "expired" ? now - 600 : now + 300,
      iat: grant.mode === "expired" ? now - 900 : now,
      nonce: grant.mode === "wrong_nonce" ? "not-the-nonce" : grant.nonce,
      ...profile,
      ...(grant.mode === "groups_in_userinfo" || groups === undefined ? {} : { groups }),
    };
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const data = `${encode(header)}.${encode(claims)}`;
    if (grant.mode === "alg_none") return `${data}.`;
    const signer = grant.mode === "bad_signature" ? this.rogue : key.privateKey;
    let signature: Buffer;
    if (grant.alg === "RS256") signature = sign("sha256", Buffer.from(data), signer);
    else if (grant.alg === "PS256") signature = sign("sha256", Buffer.from(data), { key: signer, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 });
    else if (grant.alg === "ES256") signature = sign("sha256", Buffer.from(data), { key: grant.mode === "bad_signature" ? generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey : signer, dsaEncoding: "ieee-p1363" });
    else signature = sign(null, Buffer.from(data), grant.mode === "bad_signature" ? generateKeyPairSync("ed25519").privateKey : signer);
    return `${data}.${signature.toString("base64url")}`;
  }

  private send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers });
    res.end(JSON.stringify(body));
  }

  /** Answers a request under the issuer's path; false when the path is not the provider's. */
  async handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
    const url = new URL(path, "http://provider.invalid");
    const query = Object.fromEntries(url.searchParams);
    const route = url.pathname;
    if (!["/.well-known/openid-configuration", "/jwks", "/authorize", "/token", "/userinfo"].includes(route)) return false;
    let form: Record<string, string> = {};
    if (req.method === "POST") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      form = Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString("utf8")));
    }
    const authorization = req.headers.authorization ?? "";
    const auth = authorization.startsWith("Basic ") ? "basic" : authorization.startsWith("Bearer ") ? "bearer" : form.client_secret ? "post" : "none";
    const { code: _code, code_verifier: _verifier, client_secret: _secret, ...safeForm } = form;
    const { code: _qcode, state: _state, nonce: _nonce, code_challenge: _challenge, ...safeQuery } = query;
    this.requests.push({ method: req.method ?? "GET", path: route, query: safeQuery, form: safeForm, auth });

    if (route === "/.well-known/openid-configuration") return this.send(res, 200, this.metadata()), true;
    if (route === "/jwks") return this.send(res, 200, this.jwks()), true;

    if (route === "/authorize") {
      const redirect = query.redirect_uri ?? "";
      if (query.client_id !== this.clientId || !redirect) return this.send(res, 400, { error: "invalid_request" }), true;
      const back = new URL(redirect);
      if (query.state) back.searchParams.set("state", query.state);
      if (this.mode === "deny") {
        back.searchParams.set("error", "access_denied");
        back.searchParams.set("error_description", "The user is not assigned to this application.");
      } else if (query.response_type !== "code" || query.code_challenge_method !== "S256" || !query.code_challenge || !query.nonce || !(query.scope ?? "").split(" ").includes("openid")) {
        back.searchParams.set("error", "invalid_request");
      } else {
        const code = randomBytes(16).toString("hex");
        this.grants.set(code, { clientId: query.client_id, redirectUri: redirect, nonce: query.nonce, challenge: query.code_challenge, user: { ...this.user }, mode: this.mode, alg: this.alg, scope: query.scope ?? "" });
        back.searchParams.set("code", code);
      }
      res.writeHead(302, { location: back.toString() });
      res.end();
      return true;
    }

    if (route === "/token") {
      let clientId = form.client_id ?? "";
      let secret = form.client_secret ?? "";
      if (auth === "basic") {
        const [id, pass] = Buffer.from(authorization.slice(6), "base64").toString("utf8").split(":");
        clientId = decodeURIComponent(id ?? "");
        secret = decodeURIComponent(pass ?? "");
      }
      if (secret) this.secretsSeen.push(secret);
      if (clientId !== this.clientId || secret !== this.clientSecret) return this.send(res, 401, { error: "invalid_client" }), true;
      const grant = this.grants.get(form.code ?? "");
      this.grants.delete(form.code ?? "");
      if (!grant || form.grant_type !== "authorization_code" || grant.redirectUri !== form.redirect_uri || grant.clientId !== clientId) {
        return this.send(res, 400, { error: "invalid_grant", error_description: "The code is unknown, used, or for another client." }), true;
      }
      const challenge = createHash("sha256").update(form.code_verifier ?? "").digest("base64url");
      if (challenge !== grant.challenge) return this.send(res, 400, { error: "invalid_grant", error_description: "PKCE verification failed." }), true;
      const accessToken = randomBytes(16).toString("hex");
      this.accessTokens.set(accessToken, grant);
      return this.send(res, 200, { access_token: accessToken, token_type: "Bearer", expires_in: 300, id_token: this.idToken(grant) }), true;
    }

    // userinfo
    const grant = auth === "bearer" ? this.accessTokens.get(authorization.slice(7)) : undefined;
    if (!grant) return this.send(res, 401, { error: "invalid_token" }, { "www-authenticate": 'Bearer error="invalid_token"' }), true;
    return this.send(res, 200, { ...grant.user }), true;
  }
}

/** A provider of its own on 127.0.0.1, for server tests. */
export async function startFakeOidc(): Promise<{ provider: FakeOidc; server: Server; close: () => Promise<void> }> {
  let base = "";
  const provider = new FakeOidc(() => base);
  const server = createServer((req, res) => {
    void provider.handle(req, res, req.url ?? "/").then((handled) => {
      if (!handled) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { provider, server, close: () => new Promise((done) => server.close(() => done())) };
}
