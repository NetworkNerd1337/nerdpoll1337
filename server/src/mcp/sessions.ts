import { randomUUID } from "node:crypto";
import type { ToolGroup } from "./define.js";
import type { McpProtocolVersion } from "./protocol.js";

/** Who opened a session: an API token, or a signed-in session of the web interface. */
export type McpCaller = { key: string; userId: number; username: string; label: string };

export type McpSession = {
  id: string;
  caller: McpCaller;
  protocolVersion: McpProtocolVersion;
  client: string;
  openedAt: number;
  lastUsed: number;
  calls: number;
  /** The tool groups the client asked for; undefined for every group. */
  groups?: readonly ToolGroup[];
};

/** Why a session ended: its client closed it, it sat idle, or an administrator turned the MCP server off. */
export type McpEnd = "closed" | "idle" | "off";

export const MCP_IDLE_MS = 30 * 60 * 1000;
export const MCP_MAX_SESSIONS = 32;

/**
 * MCP sessions, in memory: one NerdPoll process serves them, and a restart
 * ends them (a client then opens a new one). A session belongs to the caller
 * that opened it; another caller's requests never reach it.
 */
export class McpSessions {
  readonly #sessions = new Map<string, McpSession>();

  constructor(
    private readonly onClose: (session: McpSession, why: McpEnd) => void,
    private readonly idleMs = MCP_IDLE_MS,
    private readonly max = MCP_MAX_SESSIONS,
  ) {}

  get size(): number {
    return this.#sessions.size;
  }

  /** A new session, or null when the cap is reached once idle sessions have gone. */
  open(caller: McpCaller, protocolVersion: McpProtocolVersion, client: string, now = Date.now(), groups?: readonly ToolGroup[]): McpSession | null {
    this.sweep(now);
    if (this.#sessions.size >= this.max) return null;
    const session: McpSession = { id: randomUUID(), caller, protocolVersion, client, openedAt: now, lastUsed: now, calls: 0, ...(groups ? { groups } : {}) };
    this.#sessions.set(session.id, session);
    return session;
  }

  /** The caller's live session with this id, touched; undefined for an unknown, ended, idle, or other caller's session. */
  use(id: string, caller: McpCaller, now = Date.now()): McpSession | undefined {
    this.sweep(now);
    const session = this.#sessions.get(id);
    if (!session || session.caller.key !== caller.key) return undefined;
    session.lastUsed = now;
    return session;
  }

  close(id: string, caller: McpCaller): McpSession | undefined {
    const session = this.#sessions.get(id);
    if (!session || session.caller.key !== caller.key) return undefined;
    this.#sessions.delete(id);
    this.onClose(session, "closed");
    return session;
  }

  sweep(now = Date.now()): void {
    for (const [id, session] of this.#sessions) {
      if (now - session.lastUsed >= this.idleMs) {
        this.#sessions.delete(id);
        this.onClose(session, "idle");
      }
    }
  }

  /** Ends every session, as turning the MCP server off does. */
  closeAll(): void {
    for (const [id, session] of this.#sessions) {
      this.#sessions.delete(id);
      this.onClose(session, "off");
    }
  }
}

/** The audit log's words for a session that ended. */
export function endedDetail(session: McpSession, why: McpEnd): string {
  const calls = `${session.calls} tool call${session.calls === 1 ? "" : "s"}`;
  if (why === "idle") return `ended after 30 minutes idle: ${calls}`;
  if (why === "off") return `closed: ${calls}, the MCP server was turned off`;
  return `closed: ${calls}`;
}
