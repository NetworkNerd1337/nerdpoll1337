import { createHash } from "node:crypto";
import type { AppContext } from "../context.js";
import { logger } from "../logger.js";
import { BUILTIN_ADMIN_USERNAME } from "./store.js";

export const RESET_ACTION = "admin.reset_at_startup";

/**
 * NERDPOLL_RESET_ADMIN recovery. Someone with access to the host sets it to any
 * new value and restarts: the built-in admin gets a one-time password
 * (NERDPOLL_ADMIN_PASSWORD, or a file in the data folder), MFA off, unlocked,
 * and every one of its sessions signed out.
 *
 * Each value works once. The audit log keeps a digest of it, so leaving the
 * variable set does not reset the account on every restart. Use a different
 * value to reset again.
 */
export async function resetAdminIfRequested(ctx: AppContext, request: string | undefined): Promise<"none" | "reset" | "already-used"> {
  const value = request?.trim();
  if (!value) return "none";
  const marker = `request ${createHash("sha256").update(value).digest("hex").slice(0, 16)}`;
  if (ctx.db.get("SELECT id FROM audit_log WHERE action = ? AND detail = ?", [RESET_ACTION, marker])) {
    logger.warn("NERDPOLL_RESET_ADMIN has a value that was already used, so nothing was reset. Remove the variable, or set a new value to reset again.");
    return "already-used";
  }
  const id = await ctx.users.resetBuiltinAdmin(ctx.config.dataDir, ctx.config.initialAdminPassword);
  ctx.sessions.revokeAllForUser(id);
  ctx.audit.record(null, RESET_ACTION, BUILTIN_ADMIN_USERNAME, marker);
  logger.warn("Reset the built-in admin: new one-time password, MFA off, sessions signed out. Remove NERDPOLL_RESET_ADMIN now.");
  return "reset";
}
