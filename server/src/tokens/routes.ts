/**
 * API tokens (#44). Only an administrator signed in to the web interface can
 * list, create, or delete tokens: app.ts mounts these routes behind
 * requireSession, so a token cannot make another token. Creating one needs a
 * current code from the administrator's authenticator app, and the token
 * itself is returned once, in the response that creates it.
 */
import { Router } from "express";
import { z } from "zod";
import { clientIp } from "../audit.js";
import { checkSecondFactor } from "../auth/routes.js";
import { requireAdmin } from "../auth/middleware.js";
import type { AppContext } from "../context.js";
import { httpFail, parseWith, route } from "../http.js";
import { Throttle } from "../security/throttle.js";
import { TOKEN_EXPIRY_DAYS, TOKEN_ROLES } from "./store.js";

const IdParam = z.coerce.number().int().positive();

export const TokenBody = z
  .object({
    name: z.string().trim().min(1).max(80),
    role: z.enum(TOKEN_ROLES),
    expiresInDays: z.number().int().min(TOKEN_EXPIRY_DAYS.min).max(TOKEN_EXPIRY_DAYS.max).default(TOKEN_EXPIRY_DAYS.default),
    /** A current six-digit code from the administrator's authenticator app. */
    code: z.string().trim().max(32),
  })
  .strict();

export const MFA_NEEDED = "Turn on two-factor sign-in on your Profile to create API tokens.";

export function tokenRoutes(ctx: AppContext): Router {
  const router = Router();
  router.use(requireAdmin);
  const codeThrottle = new Throttle(5, 60 * 1000);

  router.get(
    "/",
    route((_req, res) => {
      res.json({ items: ctx.tokens.list().map((row) => ctx.tokens.toPublic(row)) });
    }),
  );

  router.post(
    "/",
    route((req, res) => {
      const body = parseWith(TokenBody, req.body);
      const user = ctx.users.byId(req.auth!.user.id)!;
      if (!user.mfa_enabled) httpFail("forbidden", MFA_NEEDED);
      const key = `${user.id}:${clientIp(req)}`;
      const wait = codeThrottle.hit(key);
      if (wait > 0) {
        res.setHeader("Retry-After", String(wait));
        httpFail("rate_limited", "Too many attempts. Wait a minute and try again.");
      }
      // A recovery code is for getting back in, not for making tokens: only a current code will do.
      const digits = body.code.replace(/\s/g, "");
      if (!/^\d{6}$/.test(digits) || checkSecondFactor(ctx, user, digits) !== "totp") {
        ctx.audit.record(req, "token.create_failed", body.name, "wrong two-factor code");
        httpFail("invalid", "That code did not work. Enter the current six-digit code from your authenticator app.");
      }
      codeThrottle.reset(key);
      const { row, secret } = ctx.tokens.create(body, user);
      ctx.audit.record(req, "token.create", `${row.name} (${row.prefix})`, `role ${row.role}, expires ${row.expires_at.slice(0, 10)}`);
      res.status(201).json({ token: ctx.tokens.toPublic(row), secret });
    }),
  );

  router.delete(
    "/:id",
    route((req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const row = ctx.tokens.byId(id) ?? httpFail("not_found", "API token not found.");
      ctx.tokens.delete(id);
      ctx.audit.record(req, "token.delete", `${row.name} (${row.prefix})`, `role ${row.role}`);
      res.json({ ok: true });
    }),
  );

  return router;
}
