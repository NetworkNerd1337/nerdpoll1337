/**
 * NerdPoll facts as tags on NerdGram diagrams (#127). Every tag NerdPoll writes
 * starts with `nerdpoll:`, so it never touches a tag anyone else set. NerdGram
 * keeps tags as `%% nerdgram:tag <ref> <tag> ...` lines in the diagram; a tag is
 * 1 to 200 characters with no whitespace, so values encode whitespace and `%`
 * as `%XX`, as NerdGram's own tags with free text do.
 */
import type { Database } from "../db/database.js";
import type { TagChange, TagElement } from "./nerdgram.js";

export const TAG_PREFIX = "nerdpoll:";
export const TAG_FACTS = ["role", "vendor", "stale", "crypto", "changed"] as const;
export type TagFact = (typeof TAG_FACTS)[number];
export const DEFAULT_TAG_FACTS: TagFact[] = [...TAG_FACTS];
/** NerdGram takes at most this many changes in one PATCH. */
export const TAG_BATCH = 500;

/** A device's crypto, from its endpoints' findings: the worst severity (or ok), and whether every key exchange NerdPoll read is post-quantum. */
export type DeviceCrypto = { worst: "critical" | "high" | "medium" | "low" | "ok"; pqReady: boolean };
export type CryptoFacts = (networkIds: number[]) => Map<number, DeviceCrypto>;

/** The facts a connection tags, from its stored list. Unknown names are dropped. */
export function parseTagFacts(stored: string): TagFact[] {
  const wanted = new Set(stored.split(",").map((item) => item.trim()));
  return TAG_FACTS.filter((fact) => wanted.has(fact));
}

/** A tag value with whitespace and % as %XX, as NerdGram's encodeTagValue does, cut so the whole tag stays within 200 characters. */
export function encodeTagValue(value: string, room = 200): string {
  const encoded = value.trim().replace(/[\s%]/gu, (char) => [...Buffer.from(char, "utf8")].map((byte) => `%${byte.toString(16).toUpperCase().padStart(2, "0")}`).join(""));
  let cut = encoded.slice(0, room);
  // Never leave half of a %XX at the end.
  cut = cut.replace(/%[0-9A-F]?$/u, "");
  return cut;
}

const tag = (name: string, value?: string) => {
  const head = `${TAG_PREFIX}${name}`;
  return value === undefined ? head : `${head}=${encodeTagValue(value, 200 - head.length - 1)}`;
};

type FactDevice = { id: number; network_id: number | null; role: string; vendor: string; stale_since: string | null };

/**
 * The nerdpoll: tags of each device, by device id. changed: the device has a change event from its
 * network's last completed scan, so the tag goes at the next scan that does not change it.
 */
export function deviceTags(db: Database, devices: FactDevice[], facts: TagFact[], crypto: CryptoFacts | undefined): Map<number, string[]> {
  const on = new Set(facts);
  const networkIds = [...new Set(devices.map((device) => device.network_id).filter((id): id is number => id !== null))];
  const changed = new Set<number>();
  if (on.has("changed") && networkIds.length > 0) {
    const rows = db.all<{ device_id: number | null; other_device_id: number | null }>(
      `SELECT c.device_id, c.other_device_id FROM change_events c
        WHERE c.run_id IN (SELECT s.id FROM scan_runs s WHERE s.status = 'completed' AND s.network_id IN (${networkIds.map(() => "?").join(", ")})
          AND s.id >= COALESCE((SELECT MAX(r.id) FROM scan_runs r WHERE r.network_id = s.network_id AND r.only_devices = '' AND r.status = 'completed'), 0))`,
      networkIds,
    );
    for (const row of rows) {
      if (row.device_id !== null) changed.add(row.device_id);
      if (row.other_device_id !== null) changed.add(row.other_device_id);
    }
  }
  const cryptoByDevice = on.has("crypto") && crypto && networkIds.length > 0 ? crypto(networkIds) : new Map<number, DeviceCrypto>();
  const out = new Map<number, string[]>();
  for (const device of devices) {
    const tags: string[] = [];
    if (on.has("role") && device.role.trim()) tags.push(tag("role", device.role));
    if (on.has("vendor") && device.vendor.trim()) tags.push(tag("vendor", device.vendor));
    if (on.has("stale") && device.stale_since !== null) tags.push(tag("stale"));
    const found = cryptoByDevice.get(device.id);
    if (found) {
      tags.push(tag("crypto", found.worst));
      if (found.pqReady) tags.push(tag("pq-ready"));
    }
    if (changed.has(device.id)) tags.push(tag("changed"));
    out.set(device.id, tags);
  }
  return out;
}

const RESERVED = new Set(["end", "subgraph", "graph", "flowchart", "class", "classdef", "click", "style", "linkstyle", "direction", "default"]);

/**
 * The node id NerdGram gives a device of network JSON, before telling collisions apart:
 * the name lowercased, NFKC, characters outside [A-Za-z0-9_-] as _, runs of _ as one, no _ at
 * either end, n_ in front of an id that does not start with a letter or _, or that is a Mermaid word.
 */
export function baseNodeId(name: string): string {
  let id = name
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[^A-Za-z0-9_-]/gu, "_")
    .replace(/_{2,}/gu, "_")
    .replace(/^_+|_+$/gu, "")
    .slice(0, 72);
  if (!id) id = "n_node";
  else if (!/^[A-Za-z_]/u.test(id) || RESERVED.has(id)) id = `n_${id}`;
  return id.slice(0, 64);
}

/**
 * Each device's ref in the diagram, by device id. A device whose id would collide with another
 * name's is left out: NerdGram numbers those (_2, _3) in an order NerdPoll does not see. Only refs
 * the diagram draws as nodes are kept.
 */
export function deviceRefs(names: Map<number, string>, elements: TagElement[]): Map<number, string> {
  const drawn = new Set(elements.filter((element) => element.kind === "node" && element.found).map((element) => element.ref.toLowerCase()));
  const byBase = new Map<string, number[]>();
  for (const [id, name] of names) {
    const base = baseNodeId(name).toLowerCase();
    byBase.set(base, [...(byBase.get(base) ?? []), id]);
  }
  const refOf = new Map(elements.filter((element) => element.kind === "node").map((element) => [element.ref.toLowerCase(), element.ref]));
  const out = new Map<number, string>();
  for (const [base, ids] of byBase) {
    if (ids.length !== 1 || !drawn.has(base)) continue;
    out.set(ids[0]!, refOf.get(base)!);
  }
  return out;
}

/**
 * The changes that make the diagram's nerdpoll: tags what they should be: for each ref, the tags to
 * take off (NerdPoll's that are no longer true, on any ref, drawn or not) and those to add. Other tags are left.
 */
export function planTagChanges(elements: TagElement[], wanted: Map<string, string[]>): TagChange[] {
  const current = new Map<string, Set<string>>();
  for (const element of elements) {
    const ours = element.tags.filter((item) => item.startsWith(TAG_PREFIX));
    if (ours.length > 0) current.set(element.ref, new Set([...(current.get(element.ref) ?? []), ...ours]));
  }
  const changes: TagChange[] = [];
  for (const ref of new Set([...current.keys(), ...wanted.keys()])) {
    const have = current.get(ref) ?? new Set<string>();
    const want = new Set(wanted.get(ref) ?? []);
    const remove = [...have].filter((item) => !want.has(item)).sort();
    const add = [...want].filter((item) => !have.has(item));
    if (remove.length === 0 && add.length === 0) continue;
    changes.push({ ref, ...(add.length ? { add } : {}), ...(remove.length ? { remove } : {}) });
  }
  return changes;
}

/**
 * A diagram's text without NerdPoll's own tags: each tag line loses its nerdpoll: tags, and a line
 * left with none goes, as NerdGram removes it. Whether a sync changed a diagram is read from this, so
 * the tags NerdPoll sets, which come and go with each scan, never name a baseline on their own.
 */
export function withoutOwnTags(text: string): string {
  return text
    .split("\n")
    .flatMap((line) => {
      const match = /^(%% nerdgram:tag \S+)((?:\s+\S+)*)\s*$/u.exec(line);
      if (!match) return [line];
      const kept = match[2]!.trim().split(/\s+/u).filter((item) => item && !item.startsWith(TAG_PREFIX));
      return kept.length > 0 ? [`${match[1]} ${kept.join(" ")}`] : [];
    })
    .join("\n");
}
