/**
 * The one-time join token (#162): one string that carries all a new node needs.
 * It names the masters' addresses, pins the cluster's certificate authority by
 * its SHA-256, and holds a secret that the master knows only as a hash. A node
 * checks the pin before it sends the secret, so a machine in the middle, or
 * the wrong server, learns nothing.
 */
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { NodeRole } from "./certificates.js";

export const JOIN_PREFIX = "npj_";

const Payload = z
  .object({
    v: z.literal(1),
    a: z.array(z.string().min(1).max(300)).min(1).max(4),
    f: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    i: z.string().min(1).max(40),
    s: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    /** "m" for the HA master (#165): the node that joins must then say where the others reach it. */
    r: z.literal("m").optional(),
  })
  .strict();

export type JoinToken = {
  addresses: string[];
  /** SHA-256 of the cluster authority's certificate, base64url. */
  authority: string;
  id: string;
  secret: string;
  role: NodeRole;
};

export function newJoinSecret(): { id: string; secret: string } {
  return { id: randomBytes(9).toString("base64url"), secret: randomBytes(32).toString("base64url") };
}

export function writeJoinToken(token: JoinToken): string {
  return JOIN_PREFIX + Buffer.from(JSON.stringify({ v: 1, a: token.addresses, f: token.authority, i: token.id, s: token.secret, ...(token.role === "master" ? { r: "m" } : {}) })).toString("base64url");
}

/** Read a token as pasted: spaces and line breaks a terminal or an email added are dropped. Null when it is not one. */
export function readJoinToken(text: string): JoinToken | null {
  const value = text.replace(/\s+/g, "");
  if (!value.startsWith(JOIN_PREFIX)) return null;
  try {
    const payload = Payload.parse(JSON.parse(Buffer.from(value.slice(JOIN_PREFIX.length), "base64url").toString("utf8")));
    return { addresses: payload.a, authority: payload.f, id: payload.i, secret: payload.s, role: payload.r === "m" ? "master" : "slave" };
  } catch {
    return null;
  }
}
