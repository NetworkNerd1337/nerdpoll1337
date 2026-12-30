// OpenID Connect, the authorization code flow with PKCE (#135), with fetch and node:crypto only.
//
// - Discovery reads <issuer>/.well-known/openid-configuration; the issuer it names must be the one configured.
// - Each sign-in has its own state, nonce, and PKCE S256 verifier, single-use and gone after 10 minutes.
// - The ID token is checked against the provider's JWKS (RS256, PS256, ES256, EdDSA; never none or a shared
//   secret), with its iss, aud, azp, exp, iat, and nonce. The JWKS is cached and fetched again for an unknown key.
// - Every request has a timeout, follows no redirect, and reads at most 1 MB. No token is logged or returned.
import { createHash, createPublicKey, constants, randomBytes, timingSafeEqual, verify, type JsonWebKey, type KeyObject } from "node:crypto";
import type { Role } from "../users/store.js";

/** Why a sign-in was refused. The text is for the audit log: it never holds a token or a code. */
export class OidcError extends Error {
  constructor(
    readonly reason:
      | "discovery"
      | "provider"
      | "token"
      | "malformed"
      | "algorithm"
      | "key"
      | "signature"
      | "issuer"
      | "audience"
      | "expired"
      | "not_yet_valid"
      | "nonce"
      | "subject"
      | "userinfo",
    message: string,
  ) {
    super(message);
  }
}

export type ProviderMetadata = {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  jwksUri: string;
  userinfoEndpoint: string | null;
  /** What the provider says it signs ID tokens with, if it says. */
  signingAlgorithms: string[];
  /** Whether the provider says it takes PKCE S256; null when it does not say. */
  pkceS256: boolean | null;
  /** client_secret_basic unless the provider lists only client_secret_post. */
  tokenAuth: "client_secret_basic" | "client_secret_post";
};

export const SUPPORTED_ALGORITHMS = ["RS256", "PS256", "ES256", "EdDSA"] as const;
export type SupportedAlgorithm = (typeof SUPPORTED_ALGORITHMS)[number];

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 1024 * 1024;
/** Clock skew allowed between NerdPoll and the provider. */
export const SKEW_SECONDS = 60;
/** How long a sign-in may take at the provider. */
export const FLOW_TTL_MS = 10 * 60 * 1000;

/** One trailing slash makes no difference to an issuer as typed; the provider's own value is compared exactly. */
export function normalizeIssuer(issuer: string): string {
  return issuer.trim().replace(/\/$/, "");
}

/** An http:// address only where plain HTTP is allowed; never credentials or a fragment in it. */
export function checkEndpoint(value: unknown, what: string, allowHttp: boolean): string {
  if (typeof value !== "string" || value === "") throw new OidcError("discovery", `The provider's discovery document has no ${what}.`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new OidcError("discovery", `The provider's ${what} is not a valid address.`);
  }
  if (url.protocol !== "https:" && !(allowHttp && url.protocol === "http:")) {
    throw new OidcError("discovery", `The provider's ${what} is not https:// (${url.origin}). Use https://, or allow plain HTTP for single sign-on.`);
  }
  if (url.username || url.password || url.hash) throw new OidcError("discovery", `The provider's ${what} must not hold a user name, password, or fragment.`);
  return value;
}

async function readLimited(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      throw new OidcError("provider", "The provider's answer is larger than 1 MB.");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** fetch with a timeout, no redirect, a size limit, and a JSON body. Errors name the address's origin only. */
async function fetchJson(url: string, init: RequestInit, reason: OidcError["reason"]): Promise<{ status: number; body: unknown }> {
  const origin = new URL(url).origin;
  let response: Response;
  try {
    response = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: "application/json", ...init.headers } });
  } catch (error) {
    const cause = error instanceof Error && error.name === "TimeoutError" ? "no answer in 10 seconds" : ((error as { cause?: { code?: string } }).cause?.code ?? "no connection");
    throw new OidcError(reason, `Could not reach the provider at ${origin}: ${cause}.`);
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    throw new OidcError(reason, `The provider at ${origin} answered with a redirect (HTTP ${response.status}). NerdPoll does not follow one: use the address it points to.`);
  }
  const text = await readLimited(response);
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    throw new OidcError(reason, `The provider at ${origin} answered HTTP ${response.status} with something that is not JSON.`);
  }
  return { status: response.status, body };
}

const asString = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const asStrings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

/** Read and check the provider's discovery document. */
export async function discover(issuer: string, allowHttp: boolean): Promise<ProviderMetadata> {
  const configured = normalizeIssuer(issuer);
  checkEndpoint(configured, "issuer", allowHttp);
  const { status, body } = await fetchJson(`${configured}/.well-known/openid-configuration`, { method: "GET" }, "discovery");
  if (status !== 200 || !body || typeof body !== "object") {
    throw new OidcError("discovery", `The provider's discovery document answered HTTP ${status}. Check the issuer: it is the address before /.well-known/openid-configuration.`);
  }
  const doc = body as Record<string, unknown>;
  const named = asString(doc.issuer);
  if (!named || normalizeIssuer(named) !== configured) {
    throw new OidcError("discovery", `The discovery document names another issuer (${named ?? "none"}). Enter the issuer exactly as the provider names it.`);
  }
  const methods = asStrings(doc.token_endpoint_auth_methods_supported);
  const challenges = doc.code_challenge_methods_supported === undefined ? null : asStrings(doc.code_challenge_methods_supported);
  return {
    issuer: named,
    authorizationEndpoint: checkEndpoint(doc.authorization_endpoint, "authorization endpoint", allowHttp),
    tokenEndpoint: checkEndpoint(doc.token_endpoint, "token endpoint", allowHttp),
    jwksUri: checkEndpoint(doc.jwks_uri, "key set (jwks_uri)", allowHttp),
    userinfoEndpoint: doc.userinfo_endpoint === undefined ? null : checkEndpoint(doc.userinfo_endpoint, "userinfo endpoint", allowHttp),
    signingAlgorithms: asStrings(doc.id_token_signing_alg_values_supported),
    pkceS256: challenges === null ? null : challenges.includes("S256"),
    tokenAuth: methods.length > 0 && !methods.includes("client_secret_basic") && methods.includes("client_secret_post") ? "client_secret_post" : "client_secret_basic",
  };
}

export type Jwk = JsonWebKey & { kid?: string; use?: string; alg?: string; kty?: string; crv?: string };

export async function fetchJwks(jwksUri: string): Promise<Jwk[]> {
  const { status, body } = await fetchJson(jwksUri, { method: "GET" }, "key");
  const keys = body && typeof body === "object" ? (body as { keys?: unknown }).keys : undefined;
  if (status !== 200 || !Array.isArray(keys)) throw new OidcError("key", `The provider's key set answered HTTP ${status} without a list of keys.`);
  return keys.filter((key): key is Jwk => !!key && typeof key === "object" && typeof (key as Jwk).kty === "string");
}

/**
 * The provider's keys, by key set address. Kept an hour; fetched again when a token names a key that is not
 * there, at most once a minute, so a forged key ID cannot make NerdPoll hammer the provider.
 */
export class JwksCache {
  private readonly entries = new Map<string, { keys: Jwk[]; fetchedAt: number }>();
  constructor(
    private readonly fetchKeys: (uri: string) => Promise<Jwk[]> = fetchJwks,
    private readonly now: () => number = Date.now,
  ) {}

  async keys(uri: string, kid: string | undefined): Promise<Jwk[]> {
    const entry = this.entries.get(uri);
    const age = entry ? this.now() - entry.fetchedAt : Infinity;
    const known = entry && (kid === undefined || entry.keys.some((key) => key.kid === kid));
    if (entry && known && age < 60 * 60 * 1000) return entry.keys;
    if (entry && !known && age < 60 * 1000) return entry.keys;
    const keys = await this.fetchKeys(uri);
    this.entries.set(uri, { keys, fetchedAt: this.now() });
    return keys;
  }

  clear(): void {
    this.entries.clear();
  }
}

const b64url = (part: string): Buffer => {
  if (!/^[A-Za-z0-9_-]*$/.test(part)) throw new OidcError("malformed", "The ID token is not a valid JWT.");
  return Buffer.from(part, "base64url");
};

function parseJson(part: string, what: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(b64url(part).toString("utf8"));
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch (error) {
    if (error instanceof OidcError) throw error;
  }
  throw new OidcError("malformed", `The ID token's ${what} is not a JSON object.`);
}

/** Whether a key can check a signature made with this algorithm. */
function keyFits(key: Jwk, alg: SupportedAlgorithm): boolean {
  if (key.use !== undefined && key.use !== "sig") return false;
  if (key.alg !== undefined && key.alg !== alg) return false;
  if (alg === "RS256" || alg === "PS256") return key.kty === "RSA";
  if (alg === "ES256") return key.kty === "EC" && key.crv === "P-256";
  return key.kty === "OKP" && (key.crv === "Ed25519" || key.crv === "Ed448");
}

function verifySignature(alg: SupportedAlgorithm, key: KeyObject, data: Buffer, signature: Buffer): boolean {
  switch (alg) {
    case "RS256":
      return verify("sha256", data, key, signature);
    case "PS256":
      return verify("sha256", data, { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }, signature);
    case "ES256":
      return signature.length === 64 && verify("sha256", data, { key, dsaEncoding: "ieee-p1363" }, signature);
    case "EdDSA":
      return verify(null, data, key, signature);
  }
}

export type IdTokenClaims = Record<string, unknown> & { iss: string; sub: string; aud: string | string[]; exp: number; iat: number };

export type VerifyOptions = {
  issuer: string;
  clientId: string;
  nonce: string;
  keys: (kid: string | undefined) => Promise<Jwk[]>;
  /** Seconds since 1970. */
  now?: number;
};

/** Check an ID token's signature and claims. Returns its claims, or throws an OidcError that says what is wrong. */
export async function verifyIdToken(token: string, options: VerifyOptions): Promise<IdTokenClaims> {
  const parts = token.split(".");
  if (parts.length !== 3) throw new OidcError("malformed", "The ID token is not a signed JWT (it has no three parts).");
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  const header = parseJson(headerPart, "header");
  const alg = header.alg;
  if (typeof alg !== "string" || !(SUPPORTED_ALGORITHMS as readonly string[]).includes(alg)) {
    throw new OidcError("algorithm", `The ID token is signed with ${typeof alg === "string" ? alg : "no algorithm"}. NerdPoll accepts ${SUPPORTED_ALGORITHMS.join(", ")}.`);
  }
  const algorithm = alg as SupportedAlgorithm;
  const kid = typeof header.kid === "string" ? header.kid : undefined;
  const candidates = (await options.keys(kid)).filter((key) => (kid === undefined || key.kid === kid) && keyFits(key, algorithm));
  if (candidates.length === 0) throw new OidcError("key", `The provider's key set has no ${algorithm} key${kid ? ` with the ID ${kid.slice(0, 64)}` : ""}.`);
  const data = Buffer.from(`${headerPart}.${payloadPart}`, "ascii");
  const signature = b64url(signaturePart);
  const valid = candidates.some((jwk) => {
    try {
      const { kid: _kid, use: _use, alg: _alg, key_ops: _ops, ...material } = jwk as Jwk & { key_ops?: unknown };
      return verifySignature(algorithm, createPublicKey({ key: material as JsonWebKey, format: "jwk" }), data, signature);
    } catch {
      return false;
    }
  });
  if (!valid) throw new OidcError("signature", "The ID token's signature does not match the provider's keys.");

  const claims = parseJson(payloadPart, "claims");
  const now = options.now ?? Math.floor(Date.now() / 1000);
  if (claims.iss !== options.issuer) throw new OidcError("issuer", `The ID token was issued by ${String(claims.iss).slice(0, 200)}, not ${options.issuer}.`);
  const audiences = typeof claims.aud === "string" ? [claims.aud] : asStrings(claims.aud);
  if (!audiences.includes(options.clientId)) throw new OidcError("audience", "The ID token is for another client: its audience is not this client ID.");
  if (claims.azp !== undefined && claims.azp !== options.clientId) throw new OidcError("audience", "The ID token was issued to another client (azp).");
  if (audiences.length > 1 && claims.azp === undefined) throw new OidcError("audience", "The ID token has several audiences and no azp naming this client.");
  if (typeof claims.exp !== "number" || claims.exp <= now - SKEW_SECONDS) throw new OidcError("expired", "The ID token has expired.");
  if (typeof claims.iat !== "number" || claims.iat > now + SKEW_SECONDS) throw new OidcError("not_yet_valid", "The ID token was issued in the future: check the clocks.");
  if (typeof claims.nbf === "number" && claims.nbf > now + SKEW_SECONDS) throw new OidcError("not_yet_valid", "The ID token is not valid yet: check the clocks.");
  if (typeof claims.nonce !== "string" || !safeEqual(claims.nonce, options.nonce)) throw new OidcError("nonce", "The ID token's nonce is not the one this sign-in sent: it may be replayed.");
  if (typeof claims.sub !== "string" || claims.sub === "" || claims.sub.length > 255) throw new OidcError("subject", "The ID token has no subject (sub).");
  return claims as IdTokenClaims;
}

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export const randomToken = (): string => randomBytes(32).toString("base64url");
export const s256 = (verifier: string): string => createHash("sha256").update(verifier).digest("base64url");
export const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");

export type Flow = { nonce: string; verifier: string; redirectUri: string; binding: string; createdAt: number };

/**
 * Sign-ins under way, by state, in memory: a restart ends them, which only means signing in again. Each is
 * taken once; the browser that started it must bring back the cookie it was given (stored here as a hash).
 */
export class FlowStore {
  private readonly flows = new Map<string, Flow>();
  constructor(
    private readonly now: () => number = Date.now,
    private readonly max = 1000,
  ) {}

  start(redirectUri: string): { state: string; nonce: string; verifier: string; binding: string } {
    this.sweep();
    while (this.flows.size >= this.max) this.flows.delete(this.flows.keys().next().value!);
    const state = randomToken();
    const flow = { nonce: randomToken(), verifier: randomToken(), redirectUri, binding: randomToken(), createdAt: this.now() };
    this.flows.set(state, { ...flow, binding: sha256(flow.binding) });
    return { state, ...flow };
  }

  /** The flow for this state, removed so it cannot be used again; null when unknown, expired, or from another browser. */
  take(state: string, binding: string | undefined): Flow | null {
    const flow = this.flows.get(state);
    if (!flow) return null;
    this.flows.delete(state);
    if (this.now() - flow.createdAt > FLOW_TTL_MS) return null;
    if (!binding || !safeEqual(sha256(binding), flow.binding)) return null;
    return flow;
  }

  private sweep(): void {
    const cutoff = this.now() - FLOW_TTL_MS;
    for (const [state, flow] of this.flows) if (flow.createdAt < cutoff) this.flows.delete(state);
  }
}

export function authorizationUrl(provider: ProviderMetadata, input: { clientId: string; redirectUri: string; scopes: string; state: string; nonce: string; verifier: string }): string {
  const url = new URL(provider.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("scope", input.scopes);
  url.searchParams.set("state", input.state);
  url.searchParams.set("nonce", input.nonce);
  url.searchParams.set("code_challenge", s256(input.verifier));
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

/** Trade the code for tokens. Returns the ID token and the access token (for userinfo), never logged. */
export async function exchangeCode(
  provider: ProviderMetadata,
  input: { code: string; redirectUri: string; verifier: string; clientId: string; clientSecret: string | null },
): Promise<{ idToken: string; accessToken: string | null }> {
  const form = new URLSearchParams({ grant_type: "authorization_code", code: input.code, redirect_uri: input.redirectUri, code_verifier: input.verifier });
  const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded" };
  if (input.clientSecret && provider.tokenAuth === "client_secret_basic") {
    headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(input.clientId)}:${encodeURIComponent(input.clientSecret)}`).toString("base64")}`;
  } else {
    form.set("client_id", input.clientId);
    if (input.clientSecret) form.set("client_secret", input.clientSecret);
  }
  const { status, body } = await fetchJson(provider.tokenEndpoint, { method: "POST", headers, body: form.toString() }, "token");
  const answer = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (status !== 200) {
    // The provider's error code and description are safe to show; they never hold the code or a token.
    const code = typeof answer.error === "string" ? answer.error.slice(0, 64) : `HTTP ${status}`;
    const description = typeof answer.error_description === "string" ? `: ${answer.error_description.slice(0, 200)}` : "";
    throw new OidcError("token", `The provider refused the sign-in code (${code}${description}).`);
  }
  const idToken = asString(answer.id_token);
  if (!idToken) throw new OidcError("token", "The provider's token answer has no ID token. Include the openid scope.");
  return { idToken, accessToken: asString(answer.access_token) };
}

/** The userinfo claims, for groups the ID token does not carry. Its sub must be the ID token's. */
export async function fetchUserinfo(provider: ProviderMetadata, accessToken: string, sub: string): Promise<Record<string, unknown>> {
  if (!provider.userinfoEndpoint) return {};
  const { status, body } = await fetchJson(provider.userinfoEndpoint, { method: "GET", headers: { authorization: `Bearer ${accessToken}` } }, "userinfo");
  if (status !== 200 || !body || typeof body !== "object") throw new OidcError("userinfo", `The provider's userinfo endpoint answered HTTP ${status}.`);
  const claims = body as Record<string, unknown>;
  if (claims.sub !== sub) throw new OidcError("userinfo", "The userinfo answer is for another user (sub).");
  return claims;
}

/** A claim by name, or by a dotted path into nested objects (Keycloak's realm_access.roles). */
export function claimAt(claims: Record<string, unknown>, path: string): unknown {
  if (path in claims) return claims[path];
  let value: unknown = claims;
  for (const part of path.split(".")) {
    if (!value || typeof value !== "object") return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

/** A groups claim as a list: an array of strings, or one string. */
export function groupsOf(value: unknown): string[] | null {
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  if (typeof value === "string") return [value];
  return null;
}

export const groupLines = (text: string): string[] =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

/** The role groups give: administrator first, then operator, then viewer, then the default for everyone else. */
export function roleFor(groups: string[], mapping: { adminGroups: string; operatorGroups: string; viewerGroups: string; defaultRole: "none" | "user" }): Role | null {
  const held = new Set(groups);
  if (groupLines(mapping.adminGroups).some((group) => held.has(group))) return "admin";
  if (groupLines(mapping.operatorGroups).some((group) => held.has(group))) return "operator";
  if (groupLines(mapping.viewerGroups).some((group) => held.has(group))) return "user";
  return mapping.defaultRole === "user" ? "user" : null;
}

/** A NerdPoll user name from a claim: 3 to 64 letters, digits, dots, dashes, or underscores, others as `_`. */
export function usernameFrom(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim().replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 64);
  return name.length >= 3 ? name : null;
}
