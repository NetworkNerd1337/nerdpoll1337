// Single sign-on routes (#135).
//   GET /api/auth/oidc            anyone: whether single sign-on is on, its button name, and who may use a password
//   GET /api/auth/oidc/start      anyone: begins a sign-in and sends the browser to the provider
//   GET /api/auth/oidc/callback   anyone: the provider sends the browser back here
//   GET, PUT /api/settings/oidc and POST /api/settings/oidc/test   admin
//
// The callback ends with a redirect to /?sso=<code> on a refusal (the sign-in page says what it means) or to
// / once signed in. The audit log says why a sign-in was refused, never with a token or a code.
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { clientIp } from "../audit.js";
import type { AppContext } from "../context.js";
import { httpFail, parseWith, route } from "../http.js";
import { readCookie, SESSION_COOKIE, setCookie } from "../security/sessions.js";
import { Throttle } from "../security/throttle.js";
import type { UserRow } from "../users/store.js";
import { requireAdmin } from "./middleware.js";
import {
  authorizationUrl,
  claimAt,
  discover,
  exchangeCode,
  fetchUserinfo,
  FLOW_TTL_MS,
  FlowStore,
  groupsOf,
  JwksCache,
  OidcError,
  roleFor,
  usernameFrom,
  verifyIdToken,
  type ProviderMetadata,
} from "./oidc.js";
import { OidcSettingsBody, type OidcSettings } from "./oidcStore.js";

export const BINDING_COOKIE = "nerdpoll_oidc";
const BINDING_PATH = "/api/auth/oidc";
const CALLBACK_PATH = "/api/auth/oidc/callback";

/** Codes the sign-in page turns into a sentence. */
export type SsoRefusal = "off" | "expired" | "provider" | "unavailable" | "failed" | "no_access" | "disabled" | "conflict";

/** The provider's discovery document and keys, kept an hour; saving the settings forgets them. */
export class OidcService {
  readonly flows = new FlowStore();
  readonly jwks = new JwksCache();
  private metadataCache: { issuer: string; allowHttp: boolean; value: ProviderMetadata; at: number } | null = null;

  async metadata(settings: Pick<OidcSettings, "issuer" | "allowHttp">): Promise<ProviderMetadata> {
    const cached = this.metadataCache;
    if (cached && cached.issuer === settings.issuer && cached.allowHttp === settings.allowHttp && Date.now() - cached.at < 60 * 60 * 1000) return cached.value;
    const value = await discover(settings.issuer, settings.allowHttp);
    this.metadataCache = { issuer: settings.issuer, allowHttp: settings.allowHttp, value, at: Date.now() };
    return value;
  }

  forget(): void {
    this.metadataCache = null;
    this.jwks.clear();
  }
}

export function redirectUriFor(req: Request, settings: OidcSettings): string {
  return settings.redirectUri || `${req.protocol}://${req.get("host")}${CALLBACK_PATH}`;
}

const text = (value: unknown): string => (typeof value === "string" ? value.trim().slice(0, 100) : "");
const emailOf = (value: unknown): string => {
  const email = text(value);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254 ? email : "";
};

export function oidcAuthRoutes(ctx: AppContext): Router {
  const router = Router();
  const throttle = new Throttle(30, 60 * 1000);

  // An HA master in standby (#165) offers no single sign-on: a first sign-in adds a user, and the users are the master's.
  const offered = () => (ctx.cluster.role === "standby" ? { ...ctx.oidc.get(), enabled: false } : ctx.oidc.get());
  const refuse = (res: Response, code: SsoRefusal) => res.redirect(302, `/?sso=${code}`);
  const clearBinding = (req: Request, res: Response) => setCookie(res, req, ctx.config, BINDING_COOKIE, "", 0, { sameSite: "Lax", path: BINDING_PATH });

  router.get(
    "/",
    route((_req, res) => {
      const settings = offered();
      res.json({ enabled: settings.enabled, name: settings.name || "single sign-on", localSignIn: settings.enabled ? settings.localSignIn : "everyone" });
    }),
  );

  router.get(
    "/start",
    route(async (req, res) => {
      const settings = offered();
      if (!settings.enabled) {
        refuse(res, "off");
        return;
      }
      if (throttle.hit(clientIp(req)) > 0) {
        refuse(res, "failed");
        return;
      }
      let provider: ProviderMetadata;
      try {
        provider = await ctx.oidcService.metadata(settings);
      } catch (error) {
        ctx.audit.record(req, "auth.oidc_failed", "", error instanceof OidcError ? error.message : "discovery failed");
        refuse(res, "unavailable");
        return;
      }
      const redirectUri = redirectUriFor(req, settings);
      const flow = ctx.oidcService.flows.start(redirectUri);
      // Lax, not Strict: the browser must send it when the provider sends it back, a navigation from another site.
      setCookie(res, req, ctx.config, BINDING_COOKIE, flow.binding, FLOW_TTL_MS, { sameSite: "Lax", path: BINDING_PATH });
      res.redirect(
        302,
        authorizationUrl(provider, { clientId: settings.clientId, redirectUri, scopes: settings.scopes, state: flow.state, nonce: flow.nonce, verifier: flow.verifier }),
      );
    }),
  );

  router.get(
    "/callback",
    route(async (req, res) => {
      const query = req.query as Record<string, unknown>;
      const state = typeof query.state === "string" ? query.state : "";
      const binding = readCookie(req, BINDING_COOKIE, BINDING_PATH);
      clearBinding(req, res);
      const settings = offered();
      if (!settings.enabled) {
        refuse(res, "off");
        return;
      }
      if (throttle.hit(clientIp(req)) > 0) {
        refuse(res, "failed");
        return;
      }
      // Taken first, so a state is used once whatever happens next.
      const flow = state ? ctx.oidcService.flows.take(state, binding) : null;
      if (typeof query.error === "string") {
        const description = typeof query.error_description === "string" ? `: ${query.error_description.slice(0, 200)}` : "";
        ctx.audit.record(req, "auth.oidc_failed", "", `the provider refused the sign-in (${query.error.slice(0, 64)}${description})`);
        refuse(res, "provider");
        return;
      }
      if (!flow) {
        ctx.audit.record(req, "auth.oidc_failed", "", "unknown, expired, or replayed sign-in (state), or from another browser");
        refuse(res, "expired");
        return;
      }
      const code = typeof query.code === "string" && query.code.length <= 4096 ? query.code : "";
      if (!code) {
        ctx.audit.record(req, "auth.oidc_failed", "", "the provider sent no code");
        refuse(res, "failed");
        return;
      }
      try {
        const provider = await ctx.oidcService.metadata(settings);
        const tokens = await exchangeCode(provider, { code, redirectUri: flow.redirectUri, verifier: flow.verifier, clientId: settings.clientId, clientSecret: ctx.oidc.clientSecret() });
        const claims = await verifyIdToken(tokens.idToken, {
          issuer: provider.issuer,
          clientId: settings.clientId,
          nonce: flow.nonce,
          keys: (kid) => ctx.oidcService.jwks.keys(provider.jwksUri, kid),
        });
        // Groups, and names, the ID token does not carry come from userinfo, when the provider has one.
        let profile: Record<string, unknown> = claims;
        if (groupsOf(claimAt(claims, settings.groupsClaim)) === null && tokens.accessToken && provider.userinfoEndpoint) {
          profile = { ...(await fetchUserinfo(provider, tokens.accessToken, claims.sub)), ...claims };
        }
        const groups = groupsOf(claimAt(profile, settings.groupsClaim)) ?? [];
        const who = text(claimAt(profile, settings.usernameClaim)) || text(profile.email) || claims.sub;
        const role = roleFor(groups, settings);
        if (!role) {
          ctx.audit.record(req, "auth.oidc_failed", who, `in no group with access to NerdPoll (${groups.length} group${groups.length === 1 ? "" : "s"} in ${settings.groupsClaim})`);
          refuse(res, "no_access");
          return;
        }
        const names = { firstName: text(profile.given_name), lastName: text(profile.family_name), email: emailOf(profile.email) };
        let user: UserRow | undefined = ctx.users.byOidc(provider.issuer, claims.sub);
        if (user) {
          if (user.disabled) {
            ctx.audit.record(req, "auth.oidc_failed", user.username, "disabled in NerdPoll", { id: user.id, username: user.username });
            refuse(res, "disabled");
            return;
          }
          if (user.role !== role) ctx.audit.record(req, "user.role_from_sso", user.username, `${user.role} → ${role}, from the groups`, { id: user.id, username: user.username });
          user = ctx.users.syncFromOidc(user.id, { role, ...names });
        } else {
          const username = usernameFrom(claimAt(profile, settings.usernameClaim)) ?? usernameFrom(profile.email) ?? usernameFrom(claims.sub);
          if (!username) {
            ctx.audit.record(req, "auth.oidc_failed", who, `no usable user name in ${settings.usernameClaim}, email, or sub`);
            refuse(res, "failed");
            return;
          }
          if (ctx.users.byUsername(username)) {
            ctx.audit.record(req, "auth.oidc_failed", username, "a NerdPoll user of that name exists and is not linked to the provider");
            refuse(res, "conflict");
            return;
          }
          user = ctx.users.createFromOidc({ username, issuer: provider.issuer, subject: claims.sub, role, ...names });
          ctx.audit.record(req, "user.create", user.username, `first single sign-on, as ${role === "admin" ? "administrator" : "viewer"}`, { id: user.id, username: user.username });
        }
        const session = ctx.sessions.create(user.id, "session", clientIp(req), String(req.headers["user-agent"] ?? ""));
        setCookie(res, req, ctx.config, SESSION_COOKIE, session.token, session.maxAgeMs);
        ctx.users.recordLogin(user.id);
        ctx.audit.record(req, "auth.login", user.username, `single sign-on (${settings.name || "identity provider"})`, { id: user.id, username: user.username });
        res.redirect(302, "/");
      } catch (error) {
        const message = error instanceof OidcError ? error.message : "the sign-in could not be checked";
        ctx.audit.record(req, "auth.oidc_failed", "", message);
        refuse(res, error instanceof OidcError && (error.reason === "discovery" || error.reason === "provider") ? "unavailable" : "failed");
      }
    }),
  );

  return router;
}

export const TestBody = z.object({ issuer: z.string().trim().min(1).max(500), allowHttp: z.boolean().default(false) }).strict();

export function oidcSettingsRoutes(ctx: AppContext): Router {
  const router = Router();

  router.get(
    "/",
    requireAdmin,
    route((req, res) => {
      const settings = ctx.oidc.get();
      res.json({ settings, redirectUri: redirectUriFor(req, settings) });
    }),
  );

  router.put(
    "/",
    requireAdmin,
    route((req, res) => {
      const body = parseWith(OidcSettingsBody, req.body);
      const before = ctx.oidc.get();
      const settings = ctx.oidc.save(body);
      ctx.oidcService.forget();
      const secret = body.clientSecret === undefined ? "client secret kept" : body.clientSecret === null ? "client secret removed" : "client secret changed";
      let origin = "";
      try {
        origin = settings.issuer ? new URL(settings.issuer).origin : "";
      } catch {
        origin = "";
      }
      ctx.audit.record(
        req,
        "settings.oidc",
        settings.name || "single sign-on",
        `${settings.enabled ? "on" : "off"}${before.enabled !== settings.enabled ? (settings.enabled ? " (turned on)" : " (turned off)") : ""}, issuer ${origin || "none"}, ${secret}, password sign-in for ${settings.localSignIn === "builtin" ? "the built-in admin only" : "everyone"}`,
      );
      res.json({ settings, redirectUri: redirectUriFor(req, settings) });
    }),
  );

  router.post(
    "/test",
    requireAdmin,
    route(async (req, res) => {
      const body = parseWith(TestBody, req.body);
      try {
        const provider = await discover(body.issuer, body.allowHttp);
        const keys = await new JwksCache().keys(provider.jwksUri, undefined);
        const usable = keys.filter((key) => (key.use === undefined || key.use === "sig") && ["RSA", "EC", "OKP"].includes(key.kty ?? ""));
        const notes: string[] = [];
        if (usable.length === 0) notes.push("The key set has no signing key NerdPoll can use.");
        if (provider.pkceS256 === false) notes.push("The provider does not list PKCE S256: NerdPoll sends it anyway, and a provider that ignores it still works.");
        if (provider.signingAlgorithms.length && !provider.signingAlgorithms.some((alg) => ["RS256", "PS256", "ES256", "EdDSA"].includes(alg))) {
          notes.push(`The provider signs ID tokens with ${provider.signingAlgorithms.join(", ")}, none of which NerdPoll accepts.`);
        }
        res.json({
          ok: usable.length > 0,
          issuer: provider.issuer,
          authorizationEndpoint: provider.authorizationEndpoint,
          tokenEndpoint: provider.tokenEndpoint,
          userinfoEndpoint: provider.userinfoEndpoint,
          signingAlgorithms: provider.signingAlgorithms,
          pkceS256: provider.pkceS256,
          keys: usable.length,
          notes,
          message: `Found ${provider.issuer}: ${usable.length} signing key${usable.length === 1 ? "" : "s"}${provider.userinfoEndpoint ? ", a userinfo endpoint" : ""}.`,
        });
      } catch (error) {
        if (error instanceof OidcError) httpFail("upstream", error.message);
        throw error;
      }
    }),
  );

  return router;
}
