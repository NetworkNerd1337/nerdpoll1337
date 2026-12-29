import type { Database } from "../db/database.js";
import { SINCE_LAST_SCAN } from "../changes/store.js";
import { ownerSql } from "../devices/addresses.js";
import type { ChangeKind } from "../devices/changes.js";
import { cryptoFindings, SEVERITIES, type FindingCounts, type FindingSeverity } from "../crypto/findings.js";
import type { CryptoStore } from "../crypto/store.js";
import type { PlanOverlay } from "./checks.js";
import type { Topology } from "./topology.js";

/**
 * The Map's overlays (#137): what changed, or what crypto scans found, for
 * each device and link of a topology document. Built from stored data only,
 * and only when the Map asks for an overlay, so the plain topology document
 * (and every feed and output built on it) costs nothing more.
 */

export type OverlayKind = "changes" | "crypto" | "plans";

/** `last` is each network's most recent finished scan, as on the Changes page; `24h` and `7d` count back from now; anything else is an ISO 8601 time. */
export type OverlaySince = "last" | "24h" | "7d" | string;

export type ChangeOverlayDevice = {
  deviceId: number;
  /** new: found (or moved in) in the window. changed: anything else about it changed. */
  state: "new" | "changed";
  count: number;
  kinds: Partial<Record<ChangeKind, number>>;
  latestAt: string;
};

export type ChangeOverlayLink = {
  /** The link's first end, as the change recorded it, and its far end, or null for a neighbor NerdPoll did not poll. */
  deviceId: number;
  otherDeviceId: number | null;
  /** The link in words: `Gi1/0/2 to sw9.example.com Gi0/1 (LLDP)`. Its first word is the first end's interface. */
  subject: string;
  state: "gained" | "lost";
  at: string;
};

export type ChangeOverlayRemoved = { name: string; networkId: number | null; at: string; was: string };

export type ChangeOverlay = {
  kind: "changes";
  since: OverlaySince;
  /** The time the window starts, or null for `last`, which is a scan per network, not a time. */
  from: string | null;
  devices: ChangeOverlayDevice[];
  links: ChangeOverlayLink[];
  removed: ChangeOverlayRemoved[];
  /** Every change in the window for the networks drawn. */
  total: number;
  /** True when the window held more than OVERLAY_CHANGE_MAX changes and the oldest were left out. */
  truncated: boolean;
};

export type CryptoOverlayDevice = {
  deviceId: number;
  /** Endpoints at the addresses only this device holds that a crypto scan read. 0: not scanned. */
  endpoints: number;
  /** The worst finding about the device, or null with none. */
  worst: FindingSeverity | null;
  counts: FindingCounts;
  keyExchange: { endpoints: number; postQuantum: number };
  /** Every endpoint that agreed a key exchange agreed a post-quantum (ML-KEM) one. */
  postQuantumReady: boolean;
};

export type CryptoOverlay = { kind: "crypto"; devices: CryptoOverlayDevice[] };

export type MapOverlay = ChangeOverlay | CryptoOverlay | PlanOverlay;

/** The most changes one overlay reads, newest first. */
export const OVERLAY_CHANGE_MAX = 20_000;

const LINK_KINDS = new Set<ChangeKind>(["link_gained", "link_lost", "hybrid_link_gained", "hybrid_link_lost"]);
const NEW_KINDS = new Set<ChangeKind>(["device_found", "device_moved"]);

type Row = { id: number; at: string; network_id: number | null; device_id: number | null; other_device_id: number | null; device_name: string; kind: ChangeKind; subject: string; before: string };

/** When a window starts. `last` has no single time: it is each network's most recent finished scan. */
export function overlayFrom(since: OverlaySince, now = Date.now()): string | null {
  if (since === "last") return null;
  if (since === "24h") return new Date(now - 24 * 3600_000).toISOString();
  if (since === "7d") return new Date(now - 7 * 24 * 3600_000).toISOString();
  return new Date(since).toISOString();
}

export function changeOverlay(db: Database, topology: Topology, since: OverlaySince, now = Date.now()): ChangeOverlay {
  const from = overlayFrom(since, now);
  const networkIds = topology.networks.map((network) => network.id);
  const drawn = new Set(topology.devices.map((device) => device.id));
  const empty: ChangeOverlay = { kind: "changes", since, from, devices: [], links: [], removed: [], total: 0, truncated: false };
  if (networkIds.length === 0) return empty;

  const clauses = [`c.network_id IN (${networkIds.map(() => "?").join(", ")})`];
  const params: (string | number)[] = [...networkIds];
  if (from === null) clauses.push(SINCE_LAST_SCAN);
  else {
    clauses.push("c.at >= ?");
    params.push(from);
  }
  const where = clauses.join(" AND ");
  const total = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM change_events c WHERE ${where}`, params)?.n ?? 0;
  // Newest first, so a later change to the same link wins.
  const rows = db.all<Row>(
    `SELECT c.id, c.at, c.network_id, c.device_id, c.other_device_id, c.device_name, c.kind, c.subject, c.before
     FROM change_events c WHERE ${where} ORDER BY c.at DESC, c.id DESC LIMIT ?`,
    [...params, OVERLAY_CHANGE_MAX],
  );

  const devices = new Map<number, ChangeOverlayDevice>();
  const touch = (deviceId: number | null, row: Row) => {
    if (deviceId === null || !drawn.has(deviceId)) return;
    const entry = devices.get(deviceId) ?? { deviceId, state: "changed", count: 0, kinds: {}, latestAt: row.at };
    entry.count += 1;
    entry.kinds[row.kind] = (entry.kinds[row.kind] ?? 0) + 1;
    if (row.at > entry.latestAt) entry.latestAt = row.at;
    if (deviceId === row.device_id && NEW_KINDS.has(row.kind)) entry.state = "new";
    devices.set(deviceId, entry);
  };

  const links = new Map<string, ChangeOverlayLink>();
  const removed = new Map<string, ChangeOverlayRemoved>();
  const names = new Set(topology.devices.map((device) => device.name.toLowerCase()));
  for (const row of rows) {
    if (row.kind === "device_removed") {
      // Drawn as a ghost unless a device of that name is back on the map.
      const key = `${row.network_id ?? ""}|${row.device_name.toLowerCase()}`;
      if (!names.has(row.device_name.toLowerCase()) && !removed.has(key)) removed.set(key, { name: row.device_name, networkId: row.network_id, at: row.at, was: row.before });
      continue;
    }
    touch(row.device_id, row);
    if (row.other_device_id !== row.device_id) touch(row.other_device_id, row);
    if (LINK_KINDS.has(row.kind) && row.device_id !== null) {
      const key = `${row.device_id}|${row.other_device_id ?? ""}|${row.subject}`;
      if (!links.has(key)) {
        links.set(key, {
          deviceId: row.device_id,
          otherDeviceId: row.other_device_id,
          subject: row.subject,
          state: row.kind.endsWith("_gained") ? "gained" : "lost",
          at: row.at,
        });
      }
    }
  }
  return {
    ...empty,
    devices: [...devices.values()].sort((a, b) => a.deviceId - b.deviceId),
    links: [...links.values()].filter((link) => drawn.has(link.deviceId)),
    removed: [...removed.values()],
    total,
    truncated: total > rows.length,
  };
}

export function cryptoOverlay(db: Database, crypto: CryptoStore, topology: Topology, expiringDays: number, now = Date.now()): CryptoOverlay {
  const drawn = new Set(topology.devices.map((device) => device.id));
  const devices = new Map<number, CryptoOverlayDevice>();
  const entry = (deviceId: number) => {
    let found = devices.get(deviceId);
    if (!found) {
      found = { deviceId, endpoints: 0, worst: null, counts: { critical: 0, high: 0, medium: 0, low: 0 }, keyExchange: { endpoints: 0, postQuantum: 0 }, postQuantumReady: false };
      devices.set(deviceId, found);
    }
    return found;
  };

  const networkIds = topology.networks.map((network) => network.id);
  if (networkIds.length === 0) return { kind: "crypto", devices: [] };
  // The same tests as the crypto summary's key exchange readiness (CryptoStore.summary).
  const rows = db.all<{ device_id: number; endpoints: number; kex: number; kexPq: number }>(
    `SELECT d.id AS device_id, COUNT(*) AS endpoints,
        COALESCE(SUM(CASE WHEN (e.tls = 1 AND e.negotiated <> '{}') OR (e.ssh = 1 AND e.ssh_algorithms <> '{}') THEN 1
                          WHEN e.ike <> '' THEN CASE WHEN json_extract(e.ike, '$.chosen') IS NOT NULL THEN 1 ELSE 0 END ELSE 0 END), 0) AS kex,
        COALESCE(SUM(CASE WHEN (e.tls = 1 AND e.negotiated <> '{}' AND EXISTS (SELECT 1 FROM json_each(e.groups) WHERE json_extract(value, '$.postQuantum') = 1))
                            OR (e.ssh = 1 AND e.ssh_post_quantum = 1) THEN 1
                          WHEN e.ike <> '' THEN CASE WHEN json_extract(e.ike, '$.chosen') IS NOT NULL AND json_extract(e.ike, '$.postQuantum') = 1 THEN 1 ELSE 0 END ELSE 0 END), 0) AS kexPq
     FROM crypto_endpoints e
     JOIN devices d ON d.id = ${ownerSql("e.address", "e.network_id")}
     WHERE e.network_id IN (${networkIds.map(() => "?").join(", ")})
     GROUP BY d.id`,
    networkIds,
  );
  for (const row of rows) {
    if (!drawn.has(row.device_id)) continue;
    const found = entry(row.device_id);
    found.endpoints = row.endpoints;
    found.keyExchange = { endpoints: row.kex, postQuantum: row.kexPq };
    found.postQuantumReady = row.kex > 0 && row.kexPq === row.kex;
  }

  for (const networkId of networkIds) {
    for (const finding of cryptoFindings(db, crypto, { networkId }, { now, expiringDays }).items) {
      const deviceId = finding.device?.id;
      if (deviceId === undefined || !drawn.has(deviceId)) continue;
      const found = entry(deviceId);
      found.counts[finding.severity] += 1;
      if (found.worst === null || SEVERITIES.indexOf(finding.severity) < SEVERITIES.indexOf(found.worst)) found.worst = finding.severity;
    }
  }
  return { kind: "crypto", devices: [...devices.values()].sort((a, b) => a.deviceId - b.deviceId) };
}
