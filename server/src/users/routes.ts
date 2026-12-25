import { Router } from "express";
import { z } from "zod";
import { checkSecondFactor } from "../auth/routes.js";
import { requireAdmin } from "../auth/middleware.js";
import type { AppContext } from "../context.js";
import { httpFail, parseWith, route } from "../http.js";
import { generatePassword, PASSWORD_MAX, verifyPassword } from "../security/passwords.js";
import { readCookie, SESSION_COOKIE } from "../security/sessions.js";
import { generateTotpSecret, otpauthUri, verifyTotp } from "../security/totp.js";
import { sendCsv, usersTable } from "../exports.js";
import { removeInitialAdminPasswordFile, toPublicUser } from "./store.js";

const username = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9._-]{3,64}$/, "Use 3 to 64 letters, digits, dots, dashes, or underscores.");
const name = z.string().trim().max(100);
const email = z.union([z.literal(""), z.email("Enter a valid email address.").max(254)]);
const phone = z
  .string()
  .trim()
  .max(40)
  .regex(/^[0-9+().\-\sx]*$/i, "Use digits, spaces, and + ( ) - . x only.");
const notes = z.string().max(4000);
const password = z.string().min(1).max(PASSWORD_MAX);

export const ProfileBody = z
  .object({
    username: username.optional(),
    firstName: name.optional(),
    lastName: name.optional(),
    email: email.optional(),
    phone: phone.optional(),
    notes: notes.optional(),
  })
  .strict();

export const CreateUserBody = z
  .object({
    username,
    firstName: name.default(""),
    lastName: name.default(""),
    email: email.default(""),
    phone: phone.default(""),
    notes: notes.default(""),
    role: z.enum(["admin", "user"]),
    password: password.optional(),
    mustChangePassword: z.boolean().default(true),
  })
  .strict();

export const UpdateUserBody = ProfileBody.extend({
  role: z.enum(["admin", "user"]).optional(),
  disabled: z.boolean().optional(),
}).strict();

export const ChangePasswordBody = z.object({ currentPassword: password, newPassword: password }).strict();
export const ResetPasswordBody = z.object({ password: password.optional() }).strict();
export const PasswordOnly = z.object({ password }).strict();
export const CodeOnly = z.object({ code: z.string().trim().min(6).max(32) }).strict();
export const DisableMfaBody = z.object({ password, code: z.string().trim().min(6).max(32) }).strict();

const IdParam = z.coerce.number().int().positive();

/** The signed-in user's own profile, password, MFA, and sessions. */
export function profileRoutes(ctx: AppContext): Router {
  const router = Router();

  router.get(
    "/",
    route((req, res) => {
      const user = req.auth!.user;
      res.json({ user: toPublicUser(user), recoveryCodesLeft: ctx.users.recoveryCodesLeft(user.id) });
    }),
  );

  router.put(
    "/",
    route((req, res) => {
      const body = parseWith(ProfileBody, req.body);
      const updated = ctx.users.updateProfile(req.auth!.user.id, body);
      ctx.audit.record(req, "profile.update", updated.username, `fields: ${Object.keys(body).join(", ")}`);
      res.json({ user: toPublicUser(updated) });
    }),
  );

  router.post(
    "/password",
    route(async (req, res) => {
      const body = parseWith(ChangePasswordBody, req.body);
      const user = req.auth!.user;
      if (user.oidc_subject !== null) httpFail("conflict", "You sign in through single sign-on: your password and two-factor sign-in are kept by the identity provider.");
      if (!(await verifyPassword(body.currentPassword, user.password_hash))) {
        httpFail("invalid", "currentPassword: The current password is not correct.");
      }
      if (body.currentPassword === body.newPassword) httpFail("invalid", "newPassword: Choose a different password.");
      await ctx.users.setPassword(user.id, body.newPassword, false);
      if (user.is_builtin) removeInitialAdminPasswordFile(ctx.config.dataDir);
      ctx.sessions.revokeAllForUser(user.id, req.auth!.token);
      ctx.audit.record(req, "profile.password_changed", user.username, "other sessions signed out");
      res.json({ user: toPublicUser(ctx.users.byId(user.id)!) });
    }),
  );

  router.post(
    "/mfa/setup",
    route(async (req, res) => {
      const body = parseWith(PasswordOnly, req.body);
      const user = req.auth!.user;
      if (user.mfa_enabled) httpFail("conflict", "Two-factor sign-in is already on. Turn it off first to set it up again.");
      if (user.oidc_subject !== null) httpFail("conflict", "You sign in through single sign-on: your password and two-factor sign-in are kept by the identity provider.");
      if (!(await verifyPassword(body.password, user.password_hash))) httpFail("invalid", "password: The password is not correct.");
      const secret = generateTotpSecret();
      ctx.users.setPendingMfaSecret(user.id, secret);
      res.json({ secret, uri: otpauthUri(secret, user.username, "NerdPoll1337") });
    }),
  );

  router.post(
    "/mfa/enable",
    route((req, res) => {
      const body = parseWith(CodeOnly, req.body);
      const user = ctx.users.byId(req.auth!.user.id)!;
      const secret = ctx.users.pendingMfaSecret(user);
      if (!secret) httpFail("conflict", "Start two-factor setup first.");
      const counter = verifyTotp(secret, body.code);
      if (counter === null) httpFail("invalid", "code: That code did not match. Check the time on your phone and try the current code.");
      const recoveryCodes = ctx.users.enableMfa(user.id, secret, counter);
      ctx.sessions.revokeAllForUser(user.id, req.auth!.token);
      ctx.audit.record(req, "profile.mfa_enabled", user.username);
      res.json({ user: toPublicUser(ctx.users.byId(user.id)!), recoveryCodes });
    }),
  );

  router.post(
    "/mfa/disable",
    route(async (req, res) => {
      const body = parseWith(DisableMfaBody, req.body);
      const user = ctx.users.byId(req.auth!.user.id)!;
      if (!user.mfa_enabled) httpFail("conflict", "Two-factor sign-in is not on.");
      if (user.is_builtin) {
        httpFail(
          "forbidden",
          "The built-in admin must keep two-factor sign-in. To move it to a new authenticator, another administrator can choose Reset 2FA; you then set it up again.",
        );
      }
      if (!(await verifyPassword(body.password, user.password_hash))) httpFail("invalid", "password: The password is not correct.");
      if (!checkSecondFactor(ctx, user, body.code)) httpFail("invalid", "code: That code did not work.");
      ctx.users.disableMfa(user.id);
      ctx.audit.record(req, "profile.mfa_disabled", user.username);
      res.json({ user: toPublicUser(ctx.users.byId(user.id)!) });
    }),
  );

  router.get(
    "/sessions",
    route((req, res) => {
      const current = req.auth!.sessionHash;
      res.json({
        items: ctx.sessions.listForUser(req.auth!.user.id).map((session) => ({
          current: session.id_hash === current,
          createdAt: session.created_at,
          lastSeenAt: session.last_seen_at,
          expiresAt: session.expires_at,
          ip: session.ip,
          userAgent: session.user_agent,
        })),
      });
    }),
  );

  router.post(
    "/sessions/revoke-others",
    route((req, res) => {
      ctx.sessions.revokeAllForUser(req.auth!.user.id, readCookie(req, SESSION_COOKIE));
      ctx.audit.record(req, "profile.sessions_revoked", req.auth!.user.username);
      res.json({ ok: true });
    }),
  );

  return router;
}

/** Administrator CRUD for user accounts. */
export function userAdminRoutes(ctx: AppContext): Router {
  const router = Router();
  router.use(requireAdmin);

  router.get(
    "/",
    route((_req, res) => {
      res.json({ items: ctx.users.list().map(toPublicUser) });
    }),
  );

  /** Users, their roles, and their state, as CSV (#104). No password, MFA secret, or recovery code. */
  router.get(
    "/export.csv",
    route((req, res) => {
      parseWith(z.object({}).strict(), req.query);
      const items = ctx.users.list().map(toPublicUser);
      ctx.audit.record(req, "user.export", "", `${items.length} rows`);
      sendCsv(res, "nerdpoll-users.csv", usersTable(items));
    }),
  );

  router.get(
    "/:id",
    route((req, res) => {
      const user = ctx.users.byId(parseWith(IdParam, req.params.id)) ?? httpFail("not_found", "User not found.");
      res.json({ user: toPublicUser(user) });
    }),
  );

  router.post(
    "/",
    route(async (req, res) => {
      const body = parseWith(CreateUserBody, req.body);
      const temporaryPassword = body.password ? undefined : generatePassword();
      const user = await ctx.users.create({
        ...body,
        password: body.password ?? temporaryPassword!,
        mustChangePassword: temporaryPassword ? true : body.mustChangePassword,
      });
      ctx.audit.record(req, "user.create", user.username, `role ${user.role}`);
      res.status(201).json({ user: toPublicUser(user), ...(temporaryPassword ? { temporaryPassword } : {}) });
    }),
  );

  router.put(
    "/:id",
    route((req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const body = parseWith(UpdateUserBody, req.body);
      const self = req.auth!.user.id === id;
      if (self && body.role !== undefined && body.role !== "admin") httpFail("forbidden", "You cannot remove your own administrator role.");
      if (self && body.disabled) httpFail("forbidden", "You cannot disable your own account.");
      const { role, disabled, ...profile } = body;
      ctx.db.transaction(() => {
        ctx.users.updateProfile(id, profile);
        if (role !== undefined) ctx.users.setRole(id, role);
        if (disabled !== undefined) ctx.users.setDisabled(id, disabled);
      });
      if (disabled) ctx.sessions.revokeAllForUser(id);
      const user = ctx.users.byId(id)!;
      ctx.audit.record(req, "user.update", user.username, `fields: ${Object.keys(body).join(", ")}`);
      res.json({ user: toPublicUser(user) });
    }),
  );

  router.post(
    "/:id/password",
    route(async (req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const body = parseWith(ResetPasswordBody, req.body);
      const temporaryPassword = body.password ? undefined : generatePassword();
      await ctx.users.setPassword(id, body.password ?? temporaryPassword!, true);
      ctx.sessions.revokeAllForUser(id);
      const user = ctx.users.byId(id)!;
      if (user.is_builtin) removeInitialAdminPasswordFile(ctx.config.dataDir);
      ctx.audit.record(req, "user.password_reset", user.username);
      res.json({ user: toPublicUser(user), ...(temporaryPassword ? { temporaryPassword } : {}) });
    }),
  );

  router.post(
    "/:id/mfa/reset",
    route((req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const user = ctx.users.byId(id) ?? httpFail("not_found", "User not found.");
      ctx.users.disableMfa(id);
      ctx.sessions.revokeAllForUser(id);
      ctx.audit.record(req, "user.mfa_reset", user.username);
      res.json({ user: toPublicUser(ctx.users.byId(id)!) });
    }),
  );

  router.post(
    "/:id/unlock",
    route((req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const user = ctx.users.byId(id) ?? httpFail("not_found", "User not found.");
      ctx.users.unlock(id);
      ctx.audit.record(req, "user.unlock", user.username);
      res.json({ user: toPublicUser(ctx.users.byId(id)!) });
    }),
  );

  router.delete(
    "/:id",
    route((req, res) => {
      const id = parseWith(IdParam, req.params.id);
      if (req.auth!.user.id === id) httpFail("forbidden", "You cannot delete your own account.");
      const user = ctx.users.byId(id) ?? httpFail("not_found", "User not found.");
      ctx.users.delete(id);
      ctx.audit.record(req, "user.delete", user.username);
      res.json({ ok: true });
    }),
  );

  return router;
}
