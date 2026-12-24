import type { Request } from "express";
import type { Database } from "./db/database.js";
import { nowIso } from "./db/database.js";

export type AuditEntry = {
  id: number;
  at: string;
  user_id: number | null;
  username: string;
  action: string;
  target: string;
  detail: string;
  ip: string;
};

export type NewAuditEntry = Omit<AuditEntry, "id">;

/**
 * Who changed what. Details describe the change, never a secret value:
 * a credential update records which fields changed, not their contents.
 */
export class AuditLog {
  /** On an HA master in standby (#165): sends the entry to the master, whose log this one is a copy of. False to write it here. */
  relay: ((entry: NewAuditEntry) => boolean) | null = null;

  constructor(private readonly db: Database) {}

  record(req: Request | null, action: string, target = "", detail = "", actor?: { id: number; username: string }): void {
    const user = actor ?? req?.auth?.user;
    const entry: NewAuditEntry = {
      at: nowIso(),
      user_id: user?.id ?? null,
      username: user?.username ?? "",
      action,
      target: target.slice(0, 200),
      detail: detail.slice(0, 1000),
      ip: req ? clientIp(req) : "",
    };
    if (!this.relay?.(entry)) this.add(entry);
  }

  add(entry: NewAuditEntry): void {
    this.db.run("INSERT INTO audit_log (at, user_id, username, action, target, detail, ip) VALUES (?, ?, ?, ?, ?, ?, ?)", [
      entry.at,
      entry.user_id,
      entry.username,
      entry.action,
      entry.target,
      entry.detail,
      entry.ip,
    ]);
  }

  page(offset: number, limit: number, search = ""): { items: AuditEntry[]; total: number } {
    const like = `%${search.replace(/[\\%_]/g, (match) => `\\${match}`)}%`;
    const where = search ? "WHERE username LIKE ? ESCAPE '\\' OR action LIKE ? ESCAPE '\\' OR target LIKE ? ESCAPE '\\'" : "";
    const params = search ? [like, like, like] : [];
    const total = this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM audit_log ${where}`, params)?.n ?? 0;
    const items = this.db.all<AuditEntry>(`SELECT * FROM audit_log ${where} ORDER BY id DESC LIMIT ? OFFSET ?`, [
      ...params,
      limit,
      offset,
    ]);
    return { items, total };
  }
}

export function clientIp(req: Request): string {
  return (req.ip ?? req.socket.remoteAddress ?? "").replace(/^::ffff:/, "").slice(0, 64);
}
