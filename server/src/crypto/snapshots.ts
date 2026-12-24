/**
 * The CBOM over time (#188). Each crypto scan that completes leaves a snapshot
 * of its network's CBOM, and an administrator can take one at any moment. Two
 * can be compared, or one with now; their counts draw the trend and are the
 * metrics; and what is new since the last one is the `crypto.drift` event.
 *
 * The newest whole CBOMs are kept, compressed; an older snapshot keeps its
 * counts, so the trend goes back further than the comparison. One an
 * administrator took stays whole until they delete it.
 */
import { gunzipSync, gzipSync } from "node:zlib";
import type { Database } from "../db/database.js";
import type { WebhookEvent } from "../webhooks/events.js";
import { propertyOf, protocolName, type Asset, type AssetKind, type CbomIndex, type QuantumStatus } from "./assets.js";
import { places } from "./assess.js";
import type { Cbom } from "./cbom.js";
import { byNumber } from "./order.js";
import { evaluate, hasRules, verdicts, type OwnPolicy, type PolicyId } from "./policies.js";

/** Whole CBOMs kept for each network, of those its scans left. */
export const WHOLE_KEPT = 30;
/** Counts kept for each network: at one scan a day, more than two years. */
export const COUNTS_KEPT = 1000;
/** Snapshots an administrator can keep of each network. */
export const TAKEN_MAX = 100;

export type PolicyTally = { meets: number; partly: number; fails: number };

/** A CBOM in numbers. `own` is null where the administrator had set no rule. */
export type SnapshotCounts = {
  endpoints: number;
  /** Endpoints that take post-quantum key exchange. */
  postQuantum: number;
  assets: Record<QuantumStatus, number>;
  policies: { nist: PolicyTally; cnsa: PolicyTally; own: PolicyTally | null };
};

export type PublicSnapshot = {
  id: number;
  networkId: number;
  networkName: string;
  takenAt: string;
  /** Who took it; empty, a crypto scan did. */
  takenBy: string;
  label: string;
  /** Whether the CBOM itself is still kept, to compare and download. */
  whole: boolean;
  counts: SnapshotCounts;
};

type Row = { id: number; network_id: number; network_name: string; taken_at: string; taken_by: string; label: string; whole: number; counts: string };

const SELECT = "SELECT s.id, s.network_id, n.name AS network_name, s.taken_at, s.taken_by, s.label, s.bom IS NOT NULL AS whole, s.counts FROM crypto_snapshots s JOIN networks n ON n.id = s.network_id";

const toPublic = (row: Row): PublicSnapshot => ({
  id: row.id,
  networkId: row.network_id,
  networkName: row.network_name,
  takenAt: row.taken_at,
  takenBy: row.taken_by,
  label: row.label,
  whole: row.whole === 1,
  counts: JSON.parse(row.counts) as SnapshotCounts,
});

export class SnapshotStore {
  constructor(private readonly db: Database) {}

  /** A network's snapshots, the newest first. */
  list(networkId: number): PublicSnapshot[] {
    return this.db.all<Row>(`${SELECT} WHERE s.network_id = ? ORDER BY s.id DESC`, [networkId]).map(toPublic);
  }

  /** Each network's newest. */
  latest(): PublicSnapshot[] {
    return this.db.all<Row>(`${SELECT} WHERE s.id IN (SELECT MAX(id) FROM crypto_snapshots GROUP BY network_id) ORDER BY n.name COLLATE NOCASE`).map(toPublic);
  }

  byId(id: number): PublicSnapshot | undefined {
    const row = this.db.get<Row>(`${SELECT} WHERE s.id = ?`, [id]);
    return row && toPublic(row);
  }

  bom(id: number): Cbom | null {
    const row = this.db.get<{ bom: Uint8Array | null }>("SELECT bom FROM crypto_snapshots WHERE id = ?", [id]);
    return row?.bom ? (JSON.parse(gunzipSync(row.bom).toString("utf8")) as Cbom) : null;
  }

  /** The whole CBOM after the network's last crypto scan, if one is kept. */
  lastScanBom(networkId: number): Cbom | null {
    const row = this.db.get<{ id: number }>("SELECT MAX(id) AS id FROM crypto_snapshots WHERE network_id = ? AND taken_by = '' AND bom IS NOT NULL", [networkId]);
    return row?.id ? this.bom(row.id) : null;
  }

  takenCount(networkId: number): number {
    return this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM crypto_snapshots WHERE network_id = ? AND taken_by <> ''", [networkId])!.n;
  }

  add(networkId: number, index: CbomIndex, own: OwnPolicy, by: { user: string; label: string } = { user: "", label: "" }): PublicSnapshot {
    const { bom } = index;
    const id = this.db.transaction(() => {
      const added = this.db.run("INSERT INTO crypto_snapshots (network_id, taken_at, taken_by, label, counts, bom) VALUES (?, ?, ?, ?, ?, ?)", [
        networkId,
        bom.metadata.timestamp,
        by.user,
        by.label,
        JSON.stringify(countsOf(index, own, bom.metadata.timestamp.slice(0, 10))),
        gzipSync(JSON.stringify(bom)),
      ]);
      this.db.run("UPDATE crypto_snapshots SET bom = NULL WHERE network_id = ? AND taken_by = '' AND bom IS NOT NULL AND id NOT IN (SELECT id FROM crypto_snapshots WHERE network_id = ? AND taken_by = '' ORDER BY id DESC LIMIT ?)", [networkId, networkId, WHOLE_KEPT]);
      this.db.run("DELETE FROM crypto_snapshots WHERE network_id = ? AND taken_by = '' AND id NOT IN (SELECT id FROM crypto_snapshots WHERE network_id = ? AND taken_by = '' ORDER BY id DESC LIMIT ?)", [networkId, networkId, COUNTS_KEPT]);
      return added.lastInsertRowid;
    });
    return this.byId(id)!;
  }

  delete(id: number): void {
    this.db.run("DELETE FROM crypto_snapshots WHERE id = ?", [id]);
  }
}

export function countsOf(index: CbomIndex, own: OwnPolicy, at: string): SnapshotCounts {
  const all = places(index);
  const tally = (id: PolicyId): PolicyTally => {
    const { meets, partly, fails } = evaluate(index, id, own, at, all).counts;
    return { meets, partly, fails };
  };
  const assets: Record<QuantumStatus, number> = { weak: 0, vulnerable: 0, partly: 0, safe: 0, unknown: 0 };
  for (const asset of index.assets()) assets[asset.quantum] += 1;
  const postQuantum = all.filter((place) => place.refs.some((ref) => index.uses(ref).some((item) => index.traits(item)?.role === "kex" && index.traits(item)!.postQuantum))).length;
  return { endpoints: all.length, postQuantum, assets, policies: { nist: tally("nist"), cnsa: tally("cnsa"), own: hasRules(own) ? tally("own") : null } };
}

export const CHANGES = ["added", "gone", "changed"] as const;
export type AssetChange = {
  change: (typeof CHANGES)[number];
  ref: string;
  name: string;
  kind: AssetKind;
  type: string;
  quantum: QuantumStatus;
  /** The addresses where it was not before, and where it is no longer. */
  placesAdded: string[];
  placesGone: string[];
  /** For a protocol: the algorithms, certificates, and keys it uses now and did not, and the other way round. */
  usesAdded: string[];
  usesGone: string[];
};

/** What differs between two CBOMs, asset by asset: what is new first, the worst of it first, then what changed, then what is gone. */
export function compare(before: CbomIndex, after: CbomIndex): AssetChange[] {
  const found: AssetChange[] = [];
  const spots = (index: CbomIndex, ref: string) => new Set((index.component(ref)?.evidence?.occurrences ?? []).map((item) => item.location));
  const uses = (index: CbomIndex, ref: string) => new Map(index.uses(ref).map((item) => [item, index.component(item)?.name ?? item]));
  const only = (a: Set<string>, b: Set<string>) => [...a].filter((item) => !b.has(item)).sort(byNumber);
  const describe = ({ ref, name, kind, type, quantum }: Asset) => ({ ref, name, kind, type, quantum });
  for (const asset of after.assets()) {
    const now = spots(after, asset.ref);
    if (!before.asset(asset.ref)) {
      found.push({ change: "added", ...describe(asset), placesAdded: [...now].sort(byNumber), placesGone: [], usesAdded: [], usesGone: [] });
      continue;
    }
    const then = spots(before, asset.ref);
    const placesAdded = only(now, then);
    const placesGone = only(then, now);
    let usesAdded: string[] = [];
    let usesGone: string[] = [];
    if (asset.kind === "protocol") {
      const [a, b] = [uses(before, asset.ref), uses(after, asset.ref)];
      usesAdded = [...b].filter(([ref]) => !a.has(ref)).map(([, name]) => name).sort(byNumber);
      usesGone = [...a].filter(([ref]) => !b.has(ref)).map(([, name]) => name).sort(byNumber);
    }
    if (placesAdded.length + placesGone.length + usesAdded.length + usesGone.length > 0) found.push({ change: "changed", ...describe(asset), placesAdded, placesGone, usesAdded, usesGone });
  }
  for (const asset of before.assets()) if (!after.asset(asset.ref)) found.push({ change: "gone", ...describe(asset), placesAdded: [], placesGone: [...spots(before, asset.ref)].sort(byNumber), usesAdded: [], usesGone: [] });
  const order = { added: 0, changed: 1, gone: 2 };
  return found.sort((a, b) => order[a.change] - order[b.change]);
}

/** The places an event names before it says how many more. */
const PLACES_NAMED = 3;
const some = (items: string[]) => `${items.slice(0, PLACES_NAMED).join(", ")}${items.length > PLACES_NAMED ? `, and ${items.length - PLACES_NAMED} more` : ""}`;
const WHY: Partial<Record<QuantumStatus, string>> = { weak: "broken or too weak today", vulnerable: "a quantum computer breaks it" };

/**
 * What a scan found that is worse than the one before (#188):
 * - an algorithm or a protocol version the network did not use, that is weak, falls to a quantum computer, or is not
 *   allowed by the policy: your own where you set one, else NIST's transition as of the day;
 * - an endpoint that cannot meet that policy, and could before or was not there.
 */
export function drift(before: CbomIndex, after: CbomIndex, own: OwnPolicy, at: string): WebhookEvent[] {
  const events: WebhookEvent[] = [];
  const policy: PolicyId = hasRules(own) ? "own" : "nist";
  const policyName = policy === "own" ? "your policy" : "NIST's transition";
  for (const asset of after.assets()) {
    if (asset.kind !== "algorithm" || before.asset(asset.ref)) continue;
    const verdict = verdicts(after, asset.ref, own, at).find((item) => item.policy === policy);
    const refused = verdict && (verdict.status === "disallowed" || verdict.status === "unapproved");
    const why = [WHY[asset.quantum], refused ? `${policyName} does not allow it` : ""].filter(Boolean).join("; ");
    if (!why) continue;
    const spots = (after.component(asset.ref)?.evidence?.occurrences ?? []).map((item) => item.location);
    events.push({ event: "crypto.drift", text: `${asset.name} is new on this network (${why}): at ${some(spots)}`, subject: asset.name, before: "", after: some(spots) });
  }
  const versions = (index: CbomIndex) => {
    const seen = new Map<string, string[]>();
    for (const ref of index.refs("protocol")) {
      const component = index.component(ref)!;
      const name = protocolName(component);
      seen.set(name, [...(seen.get(name) ?? []), component.evidence?.occurrences[0]?.location ?? component.name]);
    }
    return seen;
  };
  const old = versions(before);
  for (const [name, spots] of versions(after)) {
    if (old.has(name) || !/^(SSL|D?TLS 1\.[01]$|IKEv1$)/.test(name)) continue;
    events.push({ event: "crypto.drift", text: `${name} is new on this network (an old version): at ${some(spots)}`, subject: name, before: "", after: some(spots) });
  }
  const states = new Map(evaluate(before, policy, own, at).places.map((item) => [item.place.key, item.state]));
  for (const { place, state, missing } of evaluate(after, policy, own, at).places) {
    const was = states.get(place.key);
    if (state !== "fails" || was === "fails") continue;
    const ref = after.devices(place.refs[0]!)[0];
    const component = ref ? after.component(ref) : undefined;
    const device = component && { id: Number(ref!.replace("device/", "")), name: component.name, address: propertyOf(component, "address") };
    events.push({
      event: "crypto.drift",
      text: `${place.location}${place.device ? ` (${place.device})` : ""} ${was ? "can no longer meet" : "is new and cannot meet"} ${policyName}: no allowed ${missing.join(", ")}`,
      ...(device ? { device } : {}),
      subject: place.location,
      before: was ? (was === "meets" ? "met it" : "could meet it") : "",
      after: "cannot meet it",
    });
  }
  return events;
}

