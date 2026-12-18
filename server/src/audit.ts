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

/**
 * Who changed what. Details describe the change, never a secret value:
 * a credential update records which fields changed, not their contents.
 */
export class AuditLog {
  constructor(private readonly db: Database) {}

  record(req: Request | null, action: string, target = "", detail = "", actor?: { id: number; username: string }): void {
    const user = actor ?? req?.auth?.user;
    this.db.run(
      "INSERT INTO audit_log (at, user_id, username, action, target, detail, ip) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [nowIso(), user?.id ?? null, user?.username ?? "", action, target.slice(0, 200), detail.slice(0, 1000), req ? clientIp(req) : ""],
    );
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
