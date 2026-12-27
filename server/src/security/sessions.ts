import { createHash, randomBytes } from "node:crypto";
import type { Request, Response } from "express";
import type { Database } from "../db/database.js";
import { nowIso } from "../db/database.js";
import type { AppConfig } from "../config.js";

/**
 * Server-side sessions. The browser holds a random 256-bit token in an
 * HttpOnly, SameSite=Strict cookie. The database stores only its SHA-256,
 * so a copy of the database does not hand out live sessions.
 */

export const SESSION_COOKIE = "nerdpoll_session";
export const PENDING_COOKIE = "nerdpoll_mfa";
export const PENDING_TTL_MS = 5 * 60 * 1000;
export const PENDING_MAX_ATTEMPTS = 5;
const TOUCH_INTERVAL_MS = 60 * 1000;

export type SessionKind = "session" | "mfa_pending";

export type SessionRow = {
  id_hash: string;
  user_id: number;
  kind: SessionKind;
  attempts: number;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
  ip: string;
  user_agent: string;
};

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!name || name in out) continue;
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      out[name] = value;
    }
  }
  return out;
}

/**
 * The cookie's name. Over NerdPoll's own HTTPS (#218) it has a prefix, which the browser ties to HTTPS and this host.
 * Cookies are shared between http:// and https:// of a host, and a browser refuses to replace a Secure one from a page
 * over HTTP: with one name for both, nobody could sign in once HTTPS is turned off again.
 */
export function cookieName(req: Request, name: string, path = "/"): string {
  if ((req.socket as { encrypted?: boolean }).encrypted !== true) return name;
  return `${path === "/" ? "__Host-" : "__Secure-"}${name}`;
}

export function readCookie(req: Request, name: string, path = "/"): string | undefined {
  return parseCookies(req.headers.cookie)[cookieName(req, name, path)];
}

function secureFor(req: Request, config: AppConfig): boolean {
  // The prefixed names above exist only with it.
  if ((req.socket as { encrypted?: boolean }).encrypted === true) return true;
  if (config.cookieSecure === "always") return true;
  if (config.cookieSecure === "never") return false;
  return req.secure;
}

/**
 * Strict and on every path unless told otherwise: the single sign-on flow's cookie (#135) is Lax, so the browser
 * sends it when the identity provider sends it back, and only to /api/auth/oidc.
 */
export function setCookie(
  res: Response,
  req: Request,
  config: AppConfig,
  name: string,
  value: string,
  maxAgeMs: number,
  options: { sameSite?: "Strict" | "Lax"; path?: string } = {},
) {
  const parts = [
    `${cookieName(req, name, options.path)}=${encodeURIComponent(value)}`,
    `Path=${options.path ?? "/"}`,
    "HttpOnly",
    `SameSite=${options.sameSite ?? "Strict"}`,
    `Max-Age=${Math.floor(maxAgeMs / 1000)}`,
  ];
  if (secureFor(req, config)) parts.push("Secure");
  res.append("Set-Cookie", parts.join("; "));
}

export function clearCookie(res: Response, req: Request, config: AppConfig, name: string) {
  setCookie(res, req, config, name, "", 0);
}

export class SessionStore {
  constructor(
    private readonly db: Database,
    private readonly config: AppConfig,
  ) {}

  create(userId: number, kind: SessionKind, ip: string, userAgent: string): { token: string; maxAgeMs: number } {
    const token = randomBytes(32).toString("base64url");
    const now = Date.now();
    const maxAgeMs = kind === "session" ? this.config.sessionMaxHours * 3600 * 1000 : PENDING_TTL_MS;
    this.db.run(
      `INSERT INTO sessions (id_hash, user_id, kind, created_at, last_seen_at, expires_at, ip, user_agent)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        hashToken(token),
        userId,
        kind,
        new Date(now).toISOString(),
        new Date(now).toISOString(),
        new Date(now + maxAgeMs).toISOString(),
        ip.slice(0, 64),
        userAgent.slice(0, 256),
      ],
    );
    return { token, maxAgeMs };
  }

  /** The live session for a token, or undefined. Expired and idle sessions are deleted. */
  lookup(token: string | undefined, kind: SessionKind): SessionRow | undefined {
    if (!token || token.length > 128) return undefined;
    const idHash = hashToken(token);
    const row = this.db.get<SessionRow>("SELECT * FROM sessions WHERE id_hash = ? AND kind = ?", [idHash, kind]);
    if (!row) return undefined;
    const now = Date.now();
    const idleMs = this.config.sessionIdleMinutes * 60 * 1000;
    const expired = Date.parse(row.expires_at) <= now;
    const idle = kind === "session" && Date.parse(row.last_seen_at) + idleMs <= now;
    if (expired || idle) {
      this.db.run("DELETE FROM sessions WHERE id_hash = ?", [idHash]);
      return undefined;
    }
    if (kind === "session" && now - Date.parse(row.last_seen_at) > TOUCH_INTERVAL_MS) {
      this.db.run("UPDATE sessions SET last_seen_at = ? WHERE id_hash = ?", [nowIso(), idHash]);
    }
    return row;
  }

  /** Count a failed MFA attempt. Returns false once the pending login is used up. */
  countAttempt(token: string): boolean {
    const idHash = hashToken(token);
    this.db.run("UPDATE sessions SET attempts = attempts + 1 WHERE id_hash = ?", [idHash]);
    const row = this.db.get<{ attempts: number }>("SELECT attempts FROM sessions WHERE id_hash = ?", [idHash]);
    if (!row || row.attempts >= PENDING_MAX_ATTEMPTS) {
      this.db.run("DELETE FROM sessions WHERE id_hash = ?", [idHash]);
      return false;
    }
    return true;
  }

  revoke(token: string): void {
    this.db.run("DELETE FROM sessions WHERE id_hash = ?", [hashToken(token)]);
  }

  /** Everyone, sign-ins under way too: when HTTPS is turned on or off (#218), what crossed the network before counts no more. */
  revokeEverySession(): void {
    this.db.run("DELETE FROM sessions");
  }

  revokeHash(idHash: string): void {
    this.db.run("DELETE FROM sessions WHERE id_hash = ?", [idHash]);
  }

  revokeAllForUser(userId: number, keepToken?: string): void {
    if (keepToken) {
      this.db.run("DELETE FROM sessions WHERE user_id = ? AND id_hash <> ?", [userId, hashToken(keepToken)]);
    } else {
      this.db.run("DELETE FROM sessions WHERE user_id = ?", [userId]);
    }
  }

  listForUser(userId: number): SessionRow[] {
    return this.db.all<SessionRow>(
      "SELECT * FROM sessions WHERE user_id = ? AND kind = 'session' ORDER BY last_seen_at DESC",
      [userId],
    );
  }

  purgeExpired(): void {
    const idleCutoff = new Date(Date.now() - this.config.sessionIdleMinutes * 60 * 1000).toISOString();
    this.db.run("DELETE FROM sessions WHERE expires_at <= ? OR (kind = 'session' AND last_seen_at <= ?)", [
      nowIso(),
      idleCutoff,
    ]);
  }
}
