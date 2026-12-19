/**
 * API tokens (#44): bearer tokens that let a script call the API without a
 * browser session. The token is shown once, when it is created; the database
 * keeps only its SHA-256 hash and a short prefix that tells tokens apart.
 */
import { randomBytes } from "node:crypto";
import type { Database } from "../db/database.js";
import { httpFail } from "../http.js";
import { hashToken } from "../security/sessions.js";
import type { UserRow, UserStore } from "../users/store.js";

export const TOKEN_ROLES = ["viewer", "scan", "admin"] as const;
export type TokenRole = (typeof TOKEN_ROLES)[number];

/** Every token starts with this, so a leaked one is easy to recognise in a scan for secrets. */
export const TOKEN_PREFIX = "np_";
/** The characters after np_ that the prefix keeps, to tell tokens apart. */
const PREFIX_CHARS = 8;
/** The most tokens NerdPoll holds at once. */
export const MAX_TOKENS = 100;
export const TOKEN_EXPIRY_DAYS = { min: 1, max: 365, default: 90 } as const;

export type ApiTokenRow = {
  id: number;
  name: string;
  prefix: string;
  token_hash: string;
  role: TokenRole;
  created_by: number;
  created_at: string;
  expires_at: string;
  last_used_at: string | null;
  last_used_ip: string;
  use_count: number;
};

type ListedRow = ApiTokenRow & { creator: string };

export type PublicApiToken = {
  id: number;
  name: string;
  prefix: string;
  role: TokenRole;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  expired: boolean;
  lastUsedAt: string | null;
  lastUsedIp: string;
  useCount: number;
};

/** What the server knows about a request made with a token. */
export type TokenCaller = {
  id: number;
  name: string;
  prefix: string;
  role: TokenRole;
  expiresAt: string;
  creatorId: number;
};

export type TokenCheck = { ok: true; token: TokenCaller; user: UserRow } | { ok: false };

export class ApiTokenStore {
  constructor(
    private readonly db: Database,
    private readonly users: UserStore,
  ) {}

  list(): ListedRow[] {
    return this.db.all<ListedRow>(
      "SELECT t.*, u.username AS creator FROM api_tokens t JOIN users u ON u.id = t.created_by ORDER BY t.created_at DESC, t.id DESC",
    );
  }

  byId(id: number): ListedRow | undefined {
    return this.db.get<ListedRow>("SELECT t.*, u.username AS creator FROM api_tokens t JOIN users u ON u.id = t.created_by WHERE t.id = ?", [id]);
  }

  /** Make a token. Returns the row and the token itself, which is never stored. */
  create(input: { name: string; role: TokenRole; expiresInDays: number }, creator: UserRow, now = Date.now()): { row: ListedRow; secret: string } {
    return this.db.transaction(() => {
      const count = this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM api_tokens")?.n ?? 0;
      if (count >= MAX_TOKENS) httpFail("conflict", `NerdPoll holds at most ${MAX_TOKENS} API tokens. Delete one you no longer use.`);
      if (this.db.get("SELECT 1 FROM api_tokens WHERE name = ? COLLATE NOCASE", [input.name])) {
        httpFail("conflict", "An API token with that name exists. Choose another name.");
      }
      const random = randomBytes(32).toString("base64url");
      const secret = `${TOKEN_PREFIX}${random}`;
      const prefix = `${TOKEN_PREFIX}${random.slice(0, PREFIX_CHARS)}`;
      const createdAt = new Date(now).toISOString();
      const expiresAt = new Date(now + input.expiresInDays * 24 * 60 * 60 * 1000).toISOString();
      const { lastInsertRowid } = this.db.run(
        "INSERT INTO api_tokens (name, prefix, token_hash, role, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [input.name, prefix, hashToken(secret), input.role, creator.id, createdAt, expiresAt],
      );
      return { row: this.byId(lastInsertRowid)!, secret };
    });
  }

  delete(id: number): boolean {
    return this.db.run("DELETE FROM api_tokens WHERE id = ?", [id]).changes > 0;
  }

  /**
   * Check a token from an Authorization header. It works only while it has not
   * expired and the administrator who created it still exists, is enabled, and
   * is still an administrator. A good token records its use.
   */
  authenticate(secret: string, ip: string, now = Date.now()): TokenCheck {
    if (!secret.startsWith(TOKEN_PREFIX) || secret.length > 200) return { ok: false };
    const row = this.db.get<ApiTokenRow>("SELECT * FROM api_tokens WHERE token_hash = ?", [hashToken(secret)]);
    if (!row || Date.parse(row.expires_at) <= now) return { ok: false };
    const user = this.users.byId(row.created_by);
    if (!user || user.disabled || user.role !== "admin") return { ok: false };
    this.db.run("UPDATE api_tokens SET last_used_at = ?, last_used_ip = ?, use_count = use_count + 1 WHERE id = ?", [
      new Date(now).toISOString(),
      ip.slice(0, 64),
      row.id,
    ]);
    return {
      ok: true,
      user,
      token: { id: row.id, name: row.name, prefix: row.prefix, role: row.role, expiresAt: row.expires_at, creatorId: row.created_by },
    };
  }

  toPublic(row: ListedRow, now = Date.now()): PublicApiToken {
    return {
      id: row.id,
      name: row.name,
      prefix: row.prefix,
      role: row.role,
      createdBy: row.creator,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      expired: Date.parse(row.expires_at) <= now,
      lastUsedAt: row.last_used_at,
      lastUsedIp: row.last_used_ip,
      useCount: row.use_count,
    };
  }
}
