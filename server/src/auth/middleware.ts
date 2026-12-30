import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { AppContext } from "../context.js";
import { clientIp } from "../audit.js";
import { HttpError, sendError } from "../http.js";
import { hashToken, readCookie, SESSION_COOKIE } from "../security/sessions.js";
import { Throttle } from "../security/throttle.js";
import type { TokenCaller } from "../tokens/store.js";
import { mayOperate, mfaSetupRequired, type UserRow } from "../users/store.js";

export type AuthInfo = {
  /**
   * The caller. For an API token this is the administrator who created it,
   * named "<username> via token <prefix>" so the audit log shows the token,
   * with the role the token grants: admin, or user for a viewer or scan token.
   */
  user: UserRow;
  /** The session token; empty for an API token. */
  token: string;
  sessionHash: string;
  /** Set when the request came with an API token instead of a session. */
  apiToken?: TokenCaller;
};

declare module "express-serve-static-core" {
  // oxlint-disable-next-line no-shadow -- module augmentation must reuse the name
  interface Request {
    auth?: AuthInfo;
  }
}

export const BAD_API_TOKEN = "The API token is not valid: it is unknown, expired, or was deleted.";

/**
 * In front of what an API token can never do: signing in and out, the caller's own
 * profile and two-factor settings, the single sign-on settings,
 * and anything that changes people or API tokens.
 */
export function requireSession(req: Request, res: Response, next: NextFunction): void {
  if (req.auth?.apiToken) {
    sendError(res, new HttpError("forbidden", "An API token cannot be used here. Sign in to the web interface for this."));
    return;
  }
  next();
}

/**
 * Mounted in front of the routes an API token may read but never change: people, API tokens, and most of the cluster.
 * A token that could make an administrator, another token, or a node would outlive its own deletion.
 */
export function requireSessionToChange(req: Request, res: Response, next: NextFunction): void {
  if (req.method === "GET" || req.method === "HEAD") {
    next();
    return;
  }
  requireSession(req, res, next);
}

/**
 * Requests the MCP server makes for a caller it already knows (mcp/dispatch.ts), each with who that is. Keyed by the
 * request object, which only code in this process can hold: nothing a client sends reaches it.
 */
const known = new WeakMap<Request, AuthInfo>();
export function actAs(req: Request, auth: AuthInfo): void {
  known.set(req, auth);
}

function requestPath(req: Request): string {
  return (req.originalUrl.split("?")[0] ?? "").replace(/\/+$/, "");
}

/**
 * Attach req.auth. A request whose Authorization header carries a NerdPoll API
 * token ("Bearer np_...") is checked as that token and only as one: a bad token
 * is refused, even beside a session cookie. Any other Authorization header,
 * such as one a reverse proxy adds for its own sign-in, is ignored. Otherwise
 * req.auth is set when the session cookie names a live session of an enabled user.
 */
export function authenticate(ctx: AppContext): RequestHandler {
  // A token is 256 random bits, so guessing is hopeless; this only stops a
  // misconfigured script from hammering the database.
  const badTokens = new Throttle(30, 60 * 1000);
  return (req, res, next) => {
    const caller = known.get(req);
    if (caller) {
      req.auth = caller;
      next();
      return;
    }
    const match = /^Bearer\s+(np_\S*)\s*$/i.exec(req.headers.authorization ?? "");
    if (match) {
      const ip = clientIp(req);
      const check = ctx.tokens.authenticate(match[1]!, ip);
      if (!check.ok) {
        const wait = badTokens.hit(ip);
        if (wait > 0) {
          res.setHeader("Retry-After", String(wait));
          sendError(res, new HttpError("rate_limited", "Too many requests with a bad API token. Wait a minute and try again."));
          return;
        }
        res.setHeader("WWW-Authenticate", 'Bearer realm="NerdPoll1337"');
        sendError(res, new HttpError("unauthorized", BAD_API_TOKEN));
        return;
      }
      const { token, user } = check;
      req.auth = {
        user: { ...user, username: `${user.username} via token ${token.prefix}`, role: token.role === "admin" ? "admin" : "user" },
        token: "",
        sessionHash: "",
        apiToken: token,
      };
      // The MCP server (#139) records its sessions by token instead: one entry per session, not per request.
      if (req.method !== "GET" && req.method !== "HEAD" && requestPath(req) !== "/api/mcp") {
        const started = `${req.method} ${requestPath(req)}`;
        res.on("finish", () => {
          ctx.audit.record(req, "token.use", `${token.name} (${token.prefix})`, `${started} → ${res.statusCode}`, { id: user.id, username: req.auth!.user.username });
        });
      }
      next();
      return;
    }
    const token = readCookie(req, SESSION_COOKIE);
    const session = ctx.sessions.lookup(token, "session");
    if (session && token) {
      const user = ctx.users.byId(session.user_id);
      if (user && !user.disabled) {
        req.auth = { user, token, sessionHash: session.id_hash };
      } else {
        ctx.sessions.revoke(token);
      }
    }
    next();
  };
}

/** Routes a user who must change their password can still reach. */
const PASSWORD_CHANGE_ALLOWED = new Set([
  "GET /api/auth/me",
  "POST /api/auth/logout",
  "POST /api/profile/password",
  "GET /api/profile",
]);

/** Routes the built-in admin can reach before it has set up two-factor sign-in. */
const MFA_SETUP_ALLOWED = new Set([
  "GET /api/auth/me",
  "POST /api/auth/logout",
  "GET /api/profile",
  "POST /api/profile/mfa/setup",
  "POST /api/profile/mfa/enable",
]);

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!req.auth) {
    sendError(res, new HttpError("unauthorized", "Sign in to continue."));
    return;
  }
  // A token has no password or second factor of its own: its creator set both up to make it.
  if (req.auth.apiToken) {
    next();
    return;
  }
  const path = requestPath(req);
  if (req.auth.user.must_change_password && !PASSWORD_CHANGE_ALLOWED.has(`${req.method} ${path}`)) {
    sendError(res, new HttpError("password_change_required", "Change your password to continue."));
    return;
  }
  // Checked after the password change, so the first sign-in goes: new password, then two-factor setup.
  if (!req.auth.user.must_change_password && mfaSetupRequired(req.auth.user) && !MFA_SETUP_ALLOWED.has(`${req.method} ${path}`)) {
    sendError(res, new HttpError("mfa_setup_required", "Set up two-factor sign-in to continue. The built-in admin must use it."));
    return;
  }
  next();
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (!req.auth) {
    sendError(res, new HttpError("unauthorized", "Sign in to continue."));
    return;
  }
  if (req.auth.user.role !== "admin") {
    sendError(res, new HttpError("forbidden", "This needs an administrator."));
    return;
  }
  next();
}

/** For what an operator (#285) may do beyond a viewer: managing MIB files. An administrator may too. */
export function requireOperator(req: Request, res: Response, next: NextFunction): void {
  if (!req.auth) {
    sendError(res, new HttpError("unauthorized", "Sign in to continue."));
    return;
  }
  if (!mayOperate(req.auth.user.role)) {
    sendError(res, new HttpError("forbidden", "This needs an operator or an administrator."));
    return;
  }
  next();
}

/**
 * Cross-site request guard for every state-changing /api call:
 * - a body must be application/json, which a plain HTML form cannot send
 *   cross-site without a CORS preflight (and NerdPoll answers no preflight);
 * - an Origin header, when the browser sends one, must be this server;
 * - Sec-Fetch-Site, when sent, must be same-origin or none.
 * The SameSite=Strict session cookie is the third layer.
 */
export function mutationGuard(req: Request, res: Response, next: NextFunction): void {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") {
    next();
    return;
  }
  const length = Number(req.headers["content-length"] ?? 0);
  const hasBody = length > 0 || req.headers["transfer-encoding"] !== undefined;
  if (hasBody && !req.is("application/json")) {
    sendError(res, new HttpError("unsupported_media", "Content-Type must be application/json."));
    return;
  }
  const fetchSite = req.headers["sec-fetch-site"];
  if (typeof fetchSite === "string" && fetchSite !== "same-origin" && fetchSite !== "none") {
    sendError(res, new HttpError("forbidden", "Cross-site requests are not allowed."));
    return;
  }
  const origin = req.headers.origin;
  if (typeof origin === "string" && origin !== "null") {
    let originHost: string;
    try {
      originHost = new URL(origin).host;
    } catch {
      sendError(res, new HttpError("forbidden", "Cross-site requests are not allowed."));
      return;
    }
    const host = req.headers["x-forwarded-host"] && req.app.get("trust proxy") ? String(req.headers["x-forwarded-host"]) : req.headers.host;
    if (!host || originHost.toLowerCase() !== host.toLowerCase()) {
      sendError(res, new HttpError("forbidden", "Cross-site requests are not allowed."));
      return;
    }
  } else if (origin === "null") {
    sendError(res, new HttpError("forbidden", "Cross-site requests are not allowed."));
    return;
  }
  next();
}

export function sessionHashOf(token: string): string {
  return hashToken(token);
}
