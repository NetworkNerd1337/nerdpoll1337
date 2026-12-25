import { Router } from "express";
import { z } from "zod";
import { clientIp } from "../audit.js";
import type { AppContext } from "../context.js";
import { requireSession } from "./middleware.js";
import { httpFail, parseWith, route } from "../http.js";
import { dummyPasswordHash, passwordNeedsRehash, verifyPassword } from "../security/passwords.js";
import {
  clearCookie,
  PENDING_COOKIE,
  readCookie,
  SESSION_COOKIE,
  setCookie,
} from "../security/sessions.js";
import { Throttle } from "../security/throttle.js";
import { verifyTotp } from "../security/totp.js";
import { BUILTIN_ADMIN_USERNAME, toPublicUser, type UserRow } from "../users/store.js";

export const LoginBody = z
  .object({
    username: z.string().trim().min(1).max(64),
    password: z.string().min(1).max(256),
  })
  .strict();

export const MfaBody = z.object({ code: z.string().trim().min(1).max(32) }).strict();

/** The one message for every failed sign-in, so it does not reveal which part was wrong. */
const SIGN_IN_FAILED = "Sign-in failed. Check the username and password, or ask an administrator.";

/** Verify a TOTP code, or a recovery code when the input is not six digits. */
export function checkSecondFactor(ctx: AppContext, user: UserRow, code: string): "totp" | "recovery" | null {
  const secret = ctx.users.activeMfaSecret(user);
  if (!secret) return null;
  const digits = code.replace(/\s/g, "");
  if (/^\d{6}$/.test(digits)) {
    const counter = verifyTotp(secret, digits, { lastCounter: user.mfa_last_counter });
    if (counter === null) return null;
    ctx.users.setMfaCounter(user.id, counter);
    return "totp";
  }
  // A recovery code works once, and only the master can spend it for every node (#165).
  if (ctx.cluster.role === "standby") return null;
  return ctx.users.useRecoveryCode(user.id, code) ? "recovery" : null;
}

export function authRoutes(ctx: AppContext): Router {
  const router = Router();
  // An API token may ask who it is (GET /me) and nothing else here.
  router.use((req, res, next) => {
    if (req.method === "GET" && req.path.replace(/\/+$/, "").toLowerCase() === "/me") next();
    else requireSession(req, res, next);
  });
  const ipThrottle = new Throttle(20, 60 * 1000);
  const userThrottle = new Throttle(10, 60 * 1000);

  function startSession(req: Parameters<Parameters<typeof route>[0]>[0], res: Parameters<Parameters<typeof route>[0]>[1], user: UserRow) {
    const { token, maxAgeMs } = ctx.sessions.create(user.id, "session", clientIp(req), String(req.headers["user-agent"] ?? ""));
    setCookie(res, req, ctx.config, SESSION_COOKIE, token, maxAgeMs);
    ctx.users.recordLogin(user.id);
    ctx.audit.record(req, "auth.login", user.username, "", { id: user.id, username: user.username });
    return toPublicUser(ctx.users.byId(user.id)!);
  }

  router.post(
    "/login",
    route(async (req, res) => {
      const ip = clientIp(req);
      const wait = ipThrottle.hit(ip);
      if (wait > 0) {
        res.setHeader("Retry-After", String(wait));
        httpFail("rate_limited", "Too many sign-in attempts. Wait a minute and try again.");
      }
      const body = parseWith(LoginBody, req.body);
      const userWait = userThrottle.hit(body.username.toLowerCase());
      if (userWait > 0) {
        res.setHeader("Retry-After", String(userWait));
        httpFail("rate_limited", "Too many sign-in attempts. Wait a minute and try again.");
      }
      // With single sign-on for everyone else (#135), only the built-in admin signs in with a password. Said the
      // same way for every other name, so it tells nothing about which users exist.
      const sso = ctx.oidc.get();
      if (sso.enabled && sso.localSignIn === "builtin" && body.username.toLowerCase() !== BUILTIN_ADMIN_USERNAME) {
        ctx.audit.record(req, "auth.login_failed", body.username, "password sign-in is for the built-in admin only");
        httpFail("unauthorized", `Sign in with ${sso.name || "single sign-on"}: password sign-in is only for the built-in admin.`);
      }
      const user = ctx.users.byUsername(body.username);
      if (!user) {
        await verifyPassword(body.password, await dummyPasswordHash());
        ctx.audit.record(req, "auth.login_failed", body.username, "unknown user");
        httpFail("unauthorized", SIGN_IN_FAILED);
      }
      const locked = user.locked_until !== null && Date.parse(user.locked_until) > Date.now();
      const passwordOk = await verifyPassword(body.password, user.password_hash);
      if (locked || user.disabled || !passwordOk) {
        if (!passwordOk && !locked) ctx.users.recordFailedLogin(user.id);
        const reason = locked ? "locked" : user.disabled ? "disabled" : "bad password";
        ctx.audit.record(req, "auth.login_failed", user.username, reason, { id: user.id, username: user.username });
        httpFail("unauthorized", SIGN_IN_FAILED);
      }
      if (ctx.cluster.role !== "standby" && passwordNeedsRehash(user.password_hash)) await ctx.users.rehashPassword(user.id, body.password);
      clearCookie(res, req, ctx.config, PENDING_COOKIE);
      if (user.mfa_enabled) {
        const { token, maxAgeMs } = ctx.sessions.create(user.id, "mfa_pending", ip, String(req.headers["user-agent"] ?? ""));
        setCookie(res, req, ctx.config, PENDING_COOKIE, token, maxAgeMs);
        res.json({ mfaRequired: true });
        return;
      }
      res.json({ mfaRequired: false, user: startSession(req, res, user) });
    }),
  );

  router.post(
    "/mfa",
    route(async (req, res) => {
      const wait = ipThrottle.hit(clientIp(req));
      if (wait > 0) {
        res.setHeader("Retry-After", String(wait));
        httpFail("rate_limited", "Too many attempts. Wait a minute and try again.");
      }
      const body = parseWith(MfaBody, req.body);
      const token = readCookie(req, PENDING_COOKIE);
      const pending = ctx.sessions.lookup(token, "mfa_pending");
      if (!pending || !token) httpFail("unauthorized", "The sign-in expired. Enter your username and password again.");
      const user = ctx.users.byId(pending.user_id);
      if (!user || user.disabled || !user.mfa_enabled) {
        ctx.sessions.revoke(token);
        httpFail("unauthorized", SIGN_IN_FAILED);
      }
      const factor = checkSecondFactor(ctx, user, body.code);
      if (!factor) {
        const stillValid = ctx.sessions.countAttempt(token);
        ctx.audit.record(req, "auth.mfa_failed", user.username, "", { id: user.id, username: user.username });
        if (!stillValid) {
          clearCookie(res, req, ctx.config, PENDING_COOKIE);
          httpFail("unauthorized", "Too many wrong codes. Enter your username and password again.");
        }
        httpFail("mfa_required", "That code did not work. Try the current code from your authenticator app.");
      }
      ctx.sessions.revoke(token);
      clearCookie(res, req, ctx.config, PENDING_COOKIE);
      if (factor === "recovery") {
        ctx.audit.record(req, "auth.recovery_code_used", user.username, "", { id: user.id, username: user.username });
      }
      res.json({ user: startSession(req, res, user), recoveryCodesLeft: ctx.users.recoveryCodesLeft(user.id) });
    }),
  );

  router.post(
    "/logout",
    route((req, res) => {
      const token = readCookie(req, SESSION_COOKIE);
      if (token) ctx.sessions.revoke(token);
      if (req.auth) ctx.audit.record(req, "auth.logout", req.auth.user.username);
      clearCookie(res, req, ctx.config, SESSION_COOKIE);
      clearCookie(res, req, ctx.config, PENDING_COOKIE);
      res.json({ ok: true });
    }),
  );

  router.get(
    "/me",
    route((req, res) => {
      if (!req.auth) httpFail("unauthorized", "Sign in to continue.");
      const apiToken = req.auth.apiToken;
      if (apiToken) {
        const creator = ctx.users.byId(apiToken.creatorId)!;
        res.json({ user: toPublicUser(creator), node: ctx.cluster.place, token: { name: apiToken.name, prefix: apiToken.prefix, role: apiToken.role, expiresAt: apiToken.expiresAt } });
        return;
      }
      res.json({ user: toPublicUser(req.auth.user), node: ctx.cluster.place });
    }),
  );

  return router;
}
