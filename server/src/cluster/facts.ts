/**
 * What a node says about itself (#314): where it runs, since when, and the last
 * problems of its own log. A slave and the HA master send it with a heartbeat,
 * only when it changed; the master keeps the facts, so they are there when the
 * node is not.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { arch, cpus, hostname, networkInterfaces, release, totalmem, type } from "node:os";
import { z } from "zod";
import { recentProblems } from "../logger.js";

const Text = (length: number) => z.string().transform((text) => text.slice(0, length));

export const NodeFacts = z.object({
  host: Text(253),
  /** Whether it runs in a container, or on the machine itself. */
  container: z.boolean(),
  /** The operating system in words, and its kernel. In a container, the system is the image's. */
  os: Text(120),
  kernel: Text(120),
  arch: Text(20),
  /** The version of Node.js. */
  node: Text(40),
  cpus: z.number().int().min(0).max(100_000),
  /** In bytes. */
  memory: z.number().min(0),
  addresses: z.array(z.object({ name: Text(60), address: Text(64) })).max(64),
  /** When its process started, by its own clock. */
  startedAt: Text(40),
});
export type NodeFacts = z.infer<typeof NodeFacts>;

export const Problem = z.object({ at: Text(40), level: z.enum(["warn", "error"]), text: Text(400) });
export type Problem = z.infer<typeof Problem>;

export const About = z.object({ facts: NodeFacts, problems: z.array(Problem).max(50) });
export type About = z.infer<typeof About>;

const STARTED_AT = new Date(Date.now() - Math.round(process.uptime() * 1000)).toISOString();
const MAX_ADDRESSES = 32;

function osName(): string {
  try {
    const pretty = /^PRETTY_NAME="?([^"\n]+)"?$/m.exec(readFileSync("/etc/os-release", "utf8"))?.[1];
    if (pretty) return pretty;
  } catch {
    // Not Linux, or an image as small as the polling agent's.
  }
  const name = type();
  return name === "Darwin" ? "macOS" : name === "Windows_NT" ? "Windows" : name;
}

const isLocal = (address: string) => /^(fe[89ab][0-9a-f]:|169\.254\.)/i.test(address);

/** Every address other machines could use: not loopback, and not one good on its own link only. */
export function ownAddresses(all = networkInterfaces()): NodeFacts["addresses"] {
  return Object.entries(all)
    .flatMap(([name, list]) => (list ?? []).filter((each) => !each.internal && !isLocal(each.address)).map(({ address, family }) => ({ name, address, family })))
    .sort((a, b) => a.name.localeCompare(b.name) || a.family.localeCompare(b.family) || a.address.localeCompare(b.address))
    .slice(0, MAX_ADDRESSES)
    .map(({ name, address }) => ({ name, address }));
}

let fixed: Omit<NodeFacts, "addresses" | "host"> | null = null;

export function ownFacts(install: "docker" | "node"): NodeFacts {
  fixed ??= {
    container: install === "docker" || existsSync("/.dockerenv") || existsSync("/run/.containerenv"),
    os: osName(),
    kernel: `${type()} ${release()}`,
    arch: arch(),
    node: process.versions.node,
    cpus: cpus().length,
    memory: totalmem(),
    startedAt: STARTED_AT,
  };
  return { ...fixed, host: hostname(), addresses: ownAddresses() };
}

/** All a node says about itself, and a key that changes with it. */
export function ownAbout(install: "docker" | "node"): { key: string; about: About } {
  const about = { facts: ownFacts(install), problems: recentProblems() };
  return { key: createHash("sha256").update(JSON.stringify(about)).digest("base64url").slice(0, 22), about };
}

/** The facts as the master stored them. Null when there are none, or another version wrote them in a way this one does not know. */
export function readFacts(text: string): NodeFacts | null {
  if (!text) return null;
  try {
    return NodeFacts.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
}
