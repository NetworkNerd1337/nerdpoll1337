import { createHash, timingSafeEqual } from "node:crypto";
import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Database } from "../db/database.js";
import { nowIso } from "../db/database.js";
import { httpFail } from "../http.js";
import { logger } from "../logger.js";
import { generatePassword, hashPassword, passwordProblem } from "../security/passwords.js";
import type { SecretBox } from "../security/secretBox.js";
import { generateRecoveryCodes, normalizeRecoveryCode } from "../security/totp.js";

/** From most to least: an operator (#285) may do what a viewer may, and manage MIB files. A viewer is stored as "user". */
export const ROLES = ["admin", "operator", "user"] as const;
export type Role = (typeof ROLES)[number];
export const ROLE_WORDS: Record<Role, string> = { admin: "administrator", operator: "operator", user: "viewer" };
/** What an operator may do beyond a viewer, an administrator may too. */
export const mayOperate = (role: Role): boolean => role === "operator" || role === "admin";

export type UserRow = {
  id: number;
  username: string;
  first_name: string;
  last_name: string;
  email: string;
  phone: string;
  notes: string;
  role: Role;
  is_builtin: number;
  disabled: number;
  password_hash: string;
  must_change_password: number;
  password_changed_at: string | null;
  mfa_enabled: number;
  mfa_secret_enc: string | null;
  mfa_pending_secret_enc: string | null;
  mfa_last_counter: number | null;
  failed_logins: number;
  locked_until: string | null;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
  /** Single sign-on (#135): the provider and the ID token's sub this user is linked to; null for a local user. */
  oidc_issuer: string | null;
  oidc_subject: string | null;
};

/** The shape sent to the browser. No hash, no MFA seed, no lockout internals. */
export type PublicUser = {
  id: number;
  username: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  notes: string;
  role: Role;
  builtin: boolean;
  disabled: boolean;
  mustChangePassword: boolean;
  mfaEnabled: boolean;
  /** The built-in admin must set up two-factor sign-in before anything else works. */
  mfaSetupRequired: boolean;
  /** Signs in through single sign-on (#135): no password or two-factor sign-in in NerdPoll. */
  sso: boolean;
  locked: boolean;
  lastLoginAt: string | null;
  passwordChangedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export const BUILTIN_ADMIN_USERNAME = "admin";
/** The password hash of a user who signs in through single sign-on: no password matches it. */
export const SSO_PASSWORD_HASH = "sso";
export const INITIAL_PASSWORD_FILE = "initial-admin-password.txt";
export const MAX_FAILED_LOGINS = 5;
export const LOCKOUT_MINUTES = 15;

/** The built-in admin must use two-factor sign-in. Other accounts may. */
export function mfaSetupRequired(row: Pick<UserRow, "is_builtin" | "mfa_enabled">): boolean {
  return row.is_builtin === 1 && row.mfa_enabled !== 1;
}

/**
 * Delete the first-start password file once the built-in admin's password has
 * changed: the password in it no longer works. Returns true when a file was removed.
 */
export function removeInitialAdminPasswordFile(dataDir: string): boolean {
  try {
    rmSync(join(dataDir, INITIAL_PASSWORD_FILE));
  } catch {
    // Already deleted by hand, never written (NERDPOLL_ADMIN_PASSWORD), or on a read-only mount.
    return false;
  }
  logger.info("Deleted the first-start password file: the built-in admin's password has changed.", { file: INITIAL_PASSWORD_FILE });
  return true;
}

export function toPublicUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    username: row.username,
    firstName: row.first_name,
    lastName: row.last_name,
    email: row.email,
    phone: row.phone,
    notes: row.notes,
    role: row.role,
    builtin: row.is_builtin === 1,
    disabled: row.disabled === 1,
    mustChangePassword: row.must_change_password === 1,
    mfaEnabled: row.mfa_enabled === 1,
    mfaSetupRequired: mfaSetupRequired(row),
    sso: row.oidc_subject !== null,
    locked: row.locked_until !== null && Date.parse(row.locked_until) > Date.now(),
    lastLoginAt: row.last_login_at,
    passwordChangedAt: row.password_changed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export type ProfileFields = {
  username?: string;
  firstName?: string;
  lastName?: string;
  email?: string;
  phone?: string;
  notes?: string;
};

/** Recovery codes saved by earlier builds: an unkeyed SHA-256. Still accepted until they are used or replaced. */
function legacyRecoveryHash(code: string): string {
  return createHash("sha256").update(normalizeRecoveryCode(code)).digest("hex");
}

const RECOVERY_MAC_PREFIX = "h1:";

export class UserStore {
  constructor(
    private readonly db: Database,
    private readonly box: SecretBox,
  ) {}

  byId(id: number): UserRow | undefined {
    return this.db.get<UserRow>("SELECT * FROM users WHERE id = ?", [id]);
  }

  byUsername(username: string): UserRow | undefined {
    return this.db.get<UserRow>("SELECT * FROM users WHERE username = ? COLLATE NOCASE", [username]);
  }

  list(): UserRow[] {
    return this.db.all<UserRow>("SELECT * FROM users ORDER BY is_builtin DESC, username COLLATE NOCASE");
  }

  countAdmins(): number {
    return this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND disabled = 0")?.n ?? 0;
  }

  /**
   * Create the built-in admin on first start. Its password comes from
   * NERDPOLL_ADMIN_PASSWORD, or is generated and written to
   * `<data>/initial-admin-password.txt` (mode 0600). Either way it must be
   * changed at first sign-in.
   */
  async ensureBuiltinAdmin(dataDir: string, initialPassword: string | undefined): Promise<void> {
    if (this.db.get("SELECT id FROM users WHERE is_builtin = 1")) return;
    const password = this.chooseAdminPassword(dataDir, initialPassword, "Created the built-in admin account.");
    const now = nowIso();
    this.db.run(
      `INSERT INTO users (username, first_name, last_name, role, is_builtin, password_hash, must_change_password, created_at, updated_at)
       VALUES (?, 'Built-in', 'Administrator', 'admin', 1, ?, 1, ?, ?)`,
      [BUILTIN_ADMIN_USERNAME, await hashPassword(password), now, now],
    );
  }

  /**
   * Recovery for a lost admin password or authenticator, run at startup by
   * someone with access to the host (NERDPOLL_RESET_ADMIN). Gives the built-in
   * admin a new one-time password, turns its MFA off, unlocks and enables it.
   * The caller signs out its sessions. Returns the built-in admin's id.
   */
  async resetBuiltinAdmin(dataDir: string, newPassword: string | undefined): Promise<number> {
    const admin = this.db.get<UserRow>("SELECT * FROM users WHERE is_builtin = 1");
    if (!admin) throw new Error("There is no built-in admin to reset.");
    const password = this.chooseAdminPassword(dataDir, newPassword, "Reset the built-in admin account.");
    this.disableMfa(admin.id);
    const now = nowIso();
    this.db.run(
      `UPDATE users SET username = ?, role = 'admin', disabled = 0, password_hash = ?, must_change_password = 1,
         password_changed_at = ?, failed_logins = 0, locked_until = NULL, updated_at = ? WHERE id = ?`,
      [BUILTIN_ADMIN_USERNAME, await hashPassword(password), now, now, admin.id],
    );
    return admin.id;
  }

  /** The given password when it passes the policy; otherwise a random one written to the data folder (mode 0600). */
  private chooseAdminPassword(dataDir: string, given: string | undefined, what: string): string {
    if (given) {
      const problem = passwordProblem(given, BUILTIN_ADMIN_USERNAME);
      if (problem) throw new Error(`NERDPOLL_ADMIN_PASSWORD is not allowed: ${problem}`);
      return given;
    }
    const password = generatePassword();
    const file = join(dataDir, INITIAL_PASSWORD_FILE);
    writeFileSync(file, `Username: ${BUILTIN_ADMIN_USERNAME}\nPassword: ${password}\n\nSign in and change the password. NerdPoll deletes this file when you do.\n`, {
      mode: 0o600,
    });
    chmodSync(file, 0o600);
    logger.warn(`${what} Its one-time password is in the data folder.`, { username: BUILTIN_ADMIN_USERNAME, file: INITIAL_PASSWORD_FILE });
    return password;
  }

  async create(input: ProfileFields & { username: string; role: Role; password: string; mustChangePassword: boolean }): Promise<UserRow> {
    const problem = passwordProblem(input.password, input.username);
    if (problem) httpFail("invalid", `password: ${problem}`);
    if (this.byUsername(input.username)) httpFail("conflict", "That username is already taken.");
    const now = nowIso();
    const { lastInsertRowid } = this.db.run(
      `INSERT INTO users (username, first_name, last_name, email, phone, notes, role, password_hash, must_change_password,
         password_changed_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.username,
        input.firstName ?? "",
        input.lastName ?? "",
        input.email ?? "",
        input.phone ?? "",
        input.notes ?? "",
        input.role,
        await hashPassword(input.password),
        input.mustChangePassword ? 1 : 0,
        now,
        now,
        now,
      ],
    );
    return this.byId(lastInsertRowid)!;
  }

  /** The user linked to this provider and subject, if any. */
  byOidc(issuer: string, subject: string): UserRow | undefined {
    return this.db.get<UserRow>("SELECT * FROM users WHERE oidc_issuer = ? AND oidc_subject = ?", [issuer, subject]);
  }

  /** A user for a first single sign-on: no password, no forced change, linked to the provider and subject. */
  createFromOidc(input: { username: string; issuer: string; subject: string; role: Role; firstName: string; lastName: string; email: string }): UserRow {
    const now = nowIso();
    const { lastInsertRowid } = this.db.run(
      `INSERT INTO users (username, first_name, last_name, email, role, password_hash, must_change_password, oidc_issuer, oidc_subject,
         created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
      [input.username, input.firstName, input.lastName, input.email, input.role, SSO_PASSWORD_HASH, input.issuer, input.subject, now, now],
    );
    return this.byId(lastInsertRowid)!;
  }

  /** At each single sign-on: the role the groups give, and the names and email the provider sends, when it sends them. */
  syncFromOidc(id: number, input: { role: Role; firstName: string; lastName: string; email: string }): UserRow {
    const user = this.byId(id) ?? httpFail("not_found", "User not found.");
    this.db.run("UPDATE users SET role = ?, first_name = ?, last_name = ?, email = ?, updated_at = ? WHERE id = ?", [
      input.role,
      input.firstName || user.first_name,
      input.lastName || user.last_name,
      input.email || user.email,
      user.role === input.role && (!input.firstName || input.firstName === user.first_name) && (!input.lastName || input.lastName === user.last_name) && (!input.email || input.email === user.email)
        ? user.updated_at
        : nowIso(),
      id,
    ]);
    return this.byId(id)!;
  }

  updateProfile(id: number, fields: ProfileFields): UserRow {
    const user = this.byId(id) ?? httpFail("not_found", "User not found.");
    if (fields.username !== undefined && fields.username.toLowerCase() !== user.username.toLowerCase()) {
      if (user.is_builtin) httpFail("forbidden", "The built-in admin's username cannot change.");
      if (this.byUsername(fields.username)) httpFail("conflict", "That username is already taken.");
    }
    this.db.run(
      `UPDATE users SET username = ?, first_name = ?, last_name = ?, email = ?, phone = ?, notes = ?, updated_at = ? WHERE id = ?`,
      [
        fields.username ?? user.username,
        fields.firstName ?? user.first_name,
        fields.lastName ?? user.last_name,
        fields.email ?? user.email,
        fields.phone ?? user.phone,
        fields.notes ?? user.notes,
        nowIso(),
        id,
      ],
    );
    return this.byId(id)!;
  }

  setRole(id: number, role: Role): void {
    const user = this.byId(id) ?? httpFail("not_found", "User not found.");
    if (user.is_builtin && role !== "admin") httpFail("forbidden", "The built-in admin must stay an administrator.");
    if (user.role === "admin" && role !== "admin" && this.countAdmins() <= 1) {
      httpFail("conflict", "At least one administrator must remain.");
    }
    this.db.run("UPDATE users SET role = ?, updated_at = ? WHERE id = ?", [role, nowIso(), id]);
  }

  setDisabled(id: number, disabled: boolean): void {
    const user = this.byId(id) ?? httpFail("not_found", "User not found.");
    if (user.is_builtin && disabled) httpFail("forbidden", "The built-in admin cannot be disabled.");
    if (disabled && user.role === "admin" && !user.disabled && this.countAdmins() <= 1) {
      httpFail("conflict", "At least one administrator must remain.");
    }
    this.db.run("UPDATE users SET disabled = ?, updated_at = ? WHERE id = ?", [disabled ? 1 : 0, nowIso(), id]);
  }

  async setPassword(id: number, password: string, mustChange: boolean): Promise<void> {
    const user = this.byId(id) ?? httpFail("not_found", "User not found.");
    if (user.oidc_subject !== null) httpFail("conflict", `${user.username} signs in through single sign-on: the identity provider keeps their password.`);
    const problem = passwordProblem(password, user.username);
    if (problem) httpFail("invalid", `password: ${problem}`);
    const now = nowIso();
    this.db.run(
      `UPDATE users SET password_hash = ?, must_change_password = ?, password_changed_at = ?, failed_logins = 0,
         locked_until = NULL, updated_at = ? WHERE id = ?`,
      [await hashPassword(password), mustChange ? 1 : 0, now, now, id],
    );
  }

  /** Store a fresh hash of a password that just verified, after the hashing parameters were raised. */
  async rehashPassword(id: number, password: string): Promise<void> {
    this.db.run("UPDATE users SET password_hash = ? WHERE id = ?", [await hashPassword(password), id]);
  }

  delete(id: number): void {
    const user = this.byId(id) ?? httpFail("not_found", "User not found.");
    if (user.is_builtin) httpFail("forbidden", "The built-in admin cannot be deleted.");
    if (user.role === "admin" && !user.disabled && this.countAdmins() <= 1) {
      httpFail("conflict", "At least one administrator must remain.");
    }
    this.db.run("DELETE FROM users WHERE id = ?", [id]);
  }

  unlock(id: number): void {
    this.db.run("UPDATE users SET failed_logins = 0, locked_until = NULL, updated_at = ? WHERE id = ?", [nowIso(), id]);
  }

  recordFailedLogin(id: number): void {
    this.db.transaction(() => {
      this.db.run("UPDATE users SET failed_logins = failed_logins + 1 WHERE id = ?", [id]);
      const row = this.byId(id);
      if (row && row.failed_logins >= MAX_FAILED_LOGINS) {
        const until = new Date(Date.now() + LOCKOUT_MINUTES * 60 * 1000).toISOString();
        this.db.run("UPDATE users SET locked_until = ?, failed_logins = 0 WHERE id = ?", [until, id]);
      }
    });
  }

  recordLogin(id: number): void {
    this.db.run("UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = ? WHERE id = ?", [nowIso(), id]);
  }

  // --- MFA -------------------------------------------------------------

  mfaContext(id: number, field: "active" | "pending"): string {
    return `users:${id}:mfa:${field}`;
  }

  setPendingMfaSecret(id: number, secret: string): void {
    this.db.run("UPDATE users SET mfa_pending_secret_enc = ?, updated_at = ? WHERE id = ?", [
      this.box.encrypt(secret, this.mfaContext(id, "pending")),
      nowIso(),
      id,
    ]);
  }

  pendingMfaSecret(user: UserRow): string | null {
    return this.box.decryptOptional(user.mfa_pending_secret_enc, this.mfaContext(user.id, "pending"));
  }

  activeMfaSecret(user: UserRow): string | null {
    return this.box.decryptOptional(user.mfa_secret_enc, this.mfaContext(user.id, "active"));
  }

  /** Turn MFA on with the verified pending secret. Returns the recovery codes to show once. */
  enableMfa(id: number, secret: string, counter: number): string[] {
    const codes = generateRecoveryCodes();
    this.db.transaction(() => {
      this.db.run(
        `UPDATE users SET mfa_enabled = 1, mfa_secret_enc = ?, mfa_pending_secret_enc = NULL, mfa_last_counter = ?, updated_at = ?
         WHERE id = ?`,
        [this.box.encrypt(secret, this.mfaContext(id, "active")), counter, nowIso(), id],
      );
      this.db.run("DELETE FROM recovery_codes WHERE user_id = ?", [id]);
      for (const code of codes) {
        this.db.run("INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)", [id, this.recoveryHash(id, code)]);
      }
    });
    return codes;
  }

  disableMfa(id: number): void {
    this.db.transaction(() => {
      this.db.run(
        `UPDATE users SET mfa_enabled = 0, mfa_secret_enc = NULL, mfa_pending_secret_enc = NULL, mfa_last_counter = NULL,
           updated_at = ? WHERE id = ?`,
        [nowIso(), id],
      );
      this.db.run("DELETE FROM recovery_codes WHERE user_id = ?", [id]);
    });
  }

  setMfaCounter(id: number, counter: number): void {
    this.db.run("UPDATE users SET mfa_last_counter = ? WHERE id = ?", [counter, id]);
  }

  /** Spend one recovery code. True when it matched an unused code. */
  useRecoveryCode(id: number, code: string): boolean {
    const keyed = Buffer.from(this.recoveryHash(id, code));
    const legacy = Buffer.from(legacyRecoveryHash(code));
    const rows = this.db.all<{ id: number; code_hash: string }>(
      "SELECT id, code_hash FROM recovery_codes WHERE user_id = ? AND used_at IS NULL",
      [id],
    );
    for (const row of rows) {
      const stored = Buffer.from(row.code_hash);
      const wanted = row.code_hash.startsWith(RECOVERY_MAC_PREFIX) ? keyed : legacy;
      if (stored.length === wanted.length && timingSafeEqual(stored, wanted)) {
        this.db.run("UPDATE recovery_codes SET used_at = ? WHERE id = ?", [nowIso(), row.id]);
        return true;
      }
    }
    return false;
  }

  /** HMAC-SHA-256 under a key derived from the secret key, bound to the user. */
  private recoveryHash(userId: number, code: string): string {
    return RECOVERY_MAC_PREFIX + this.box.mac(normalizeRecoveryCode(code), `recovery_codes:user:${userId}`);
  }

  recoveryCodesLeft(id: number): number {
    return this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ? AND used_at IS NULL", [id])?.n ?? 0;
  }
}
