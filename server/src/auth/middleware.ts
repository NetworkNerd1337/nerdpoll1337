import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { AppContext } from "../context.js";
import { HttpError, sendError } from "../http.js";
import { hashToken, readCookie, SESSION_COOKIE } from "../security/sessions.js";
import { mfaSetupRequired, type UserRow } from "../users/store.js";

export type AuthInfo = {
  user: UserRow;
  token: string;
  sessionHash: string;
};

declare module "express-serve-static-core" {
  // oxlint-disable-next-line no-shadow -- module augmentation must reuse the name
  interface Request {
    auth?: AuthInfo;
  }
}

/** Attach req.auth when the session cookie names a live session of an enabled user. */
export function authenticate(ctx: AppContext): RequestHandler {
  return (req, _res, next) => {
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
  const path = (req.originalUrl.split("?")[0] ?? "").replace(/\/+$/, "");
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
