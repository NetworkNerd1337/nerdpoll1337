/**
 * Change history for the cabling and IP plan checks (#256): which differences a check found that it did not have
 * before, and which it cleared. The check's own row is the state, so nothing else has to agree with it.
 *
 * - The first check of a diagram against a map or plan is a baseline: it records nothing.
 * - Several diagrams or connections may report one difference. It is recorded when the first one finds it, and as
 *   cleared when the last one no longer does. Checks that are turned off do not count.
 * - A difference the check can no longer see is not cleared: the port has no neighbor now, its device is left out, or
 *   the list was cut short. It is kept as pending until a check sees it right, or its device is removed.
 */
import type { Database } from "../db/database.js";
import type { ChangeEvent } from "../devices/changes.js";
import { clipChange } from "../devices/changes.js";
import { findingKey, isDifference, seenKey, type CableFinding } from "./nerdgramCabling.js";
import { planFindingKey, type PlanFinding } from "./nerdgramPlans.js";

export type DifferenceCheck = "cabling" | "ipplan";

/** One difference: what tells it from another, what its change says, and, for a cable, the places a check has to see to judge it. */
export type Difference = { key: string; deviceId: number | null; device: string; subject: string; message: string; places?: string[] };

export type PlanChange = ChangeEvent & { networkId: number | null; key: string };

const TABLES: Record<DifferenceCheck, { table: string; path: string; on: string }> = {
  cabling: { table: "nerdgram_cable_checks", path: "map_path", on: "cable_check" },
  ipplan: { table: "nerdgram_plan_checks", path: "plan_path", on: "plan_check" },
};

const KINDS = {
  cabling: { found: "cabling_differs", cleared: "cabling_cleared" },
  ipplan: { found: "ipplan_differs", cleared: "ipplan_cleared" },
} as const;

/** Read a check's stored findings, or its pending ones, as differences. */
export type ReadDifferences = (findings: string) => Difference[];

/** Where a cable finding is: its port, and its cable's label. */
const placesOf = (finding: CableFinding) => [seenKey(finding.device, finding.port), ...(finding.cable ? [`cable\n${finding.cable.toLowerCase()}`] : [])];

export const cableDifferences = (findings: CableFinding[]): Difference[] =>
  findings
    .filter((finding) => isDifference(finding.kind))
    .map((finding) => ({ key: findingKey(finding), deviceId: finding.deviceId, device: finding.device, subject: finding.interface || finding.port, message: finding.message, places: placesOf(finding) }));

/** The places a cabling check could not see: a recorded cable with no neighbor on its port, or one it could not name. */
export const blindPlaces = (findings: CableFinding[]): Set<string> => new Set(findings.filter((finding) => !isDifference(finding.kind)).flatMap(placesOf));

export const planDifferences = (findings: PlanFinding[]): Difference[] =>
  findings
    .filter((finding) => finding.kind !== "unseen")
    .map((finding) => ({ key: planFindingKey(finding), deviceId: finding.deviceId, device: finding.device, subject: finding.interface || finding.address || (finding.vlan === null ? "" : `VLAN ${finding.vlan}`), message: finding.message }));

export function settleDifferences(
  db: Database,
  input: {
    check: DifferenceCheck;
    /** The cable map's or the plan's path in NerdGram. */
    path: string;
    /** The check's row before this check; undefined for the first. */
    before: { id: number; checked_at: string | null; findings: string; pending: string; more: number } | undefined;
    now: Difference[];
    /** Findings past those listed, so one that is gone from the list may still be there. */
    more: number;
    /** Whether the check could not see this difference's place, so it says nothing of it. */
    unseen: (difference: Difference) => boolean;
    read: ReadDifferences;
    networkId: number | null;
  },
): { changes: PlanChange[]; pending: Difference[] } {
  const { check, before, now, read } = input;
  if (!before || before.checked_at === null) return { changes: [], pending: [] };
  const { table, path, on } = TABLES[check];
  const held = new Map([...(JSON.parse(before.pending || "[]") as Difference[]), ...read(before.findings)].map((item) => [item.key, item]));
  const present = new Set(now.map((item) => item.key));

  const others = new Set<string>();
  for (const row of db.all<{ findings: string; pending: string }>(
    `SELECT k.findings, k.pending FROM ${table} k JOIN nerdgram_diagrams d ON d.id = k.diagram_id JOIN consumers c ON c.id = d.consumer_id
      WHERE k.${path} = ? AND k.id <> ? AND c.enabled = 1 AND c.${on} = 1`,
    [input.path, before.id],
  )) {
    for (const item of [...read(row.findings), ...(JSON.parse(row.pending || "[]") as Difference[])]) others.add(item.key);
  }
  const device = (id: number) => db.get<{ name: string; network_id: number | null }>("SELECT COALESCE(NULLIF(sys_name, ''), NULLIF(management_ip, ''), cloud_resource_id) AS name, network_id FROM devices WHERE id = ?", [id]);
  const keyOf = (item: Difference) => `${check}\n${input.path}\n${item.key}`;
  const recordedAsFound = (item: Difference) =>
    db.get<{ kind: string }>("SELECT kind FROM change_events WHERE change_key = ? AND change_key <> '' ORDER BY id DESC LIMIT 1", [keyOf(item)])?.kind === KINDS[check].found;

  const changes: PlanChange[] = [];
  const push = (item: Difference, state: "found" | "cleared") => {
    const holder = item.deviceId === null ? undefined : device(item.deviceId);
    changes.push({
      kind: KINDS[check][state],
      deviceId: holder ? item.deviceId : null,
      otherDeviceId: null,
      // The name NerdPoll shows everywhere, not the one sent to NerdGram.
      deviceName: clipChange(holder?.name ?? item.device),
      subject: clipChange(item.subject),
      before: state === "cleared" ? clipChange(item.message) : "",
      after: state === "found" ? clipChange(item.message) : "",
      networkId: holder?.network_id ?? input.networkId,
      key: keyOf(item),
    });
  };

  // A list that was cut short before cannot say what is new now.
  if (before.more === 0) {
    const listed = new Set<string>();
    for (const item of now) {
      if (held.has(item.key) || listed.has(item.key)) continue;
      listed.add(item.key);
      if (!(others.has(item.key) && recordedAsFound(item))) push(item, "found");
    }
  }
  const pending: Difference[] = [];
  for (const item of held.values()) {
    if (present.has(item.key)) continue;
    // Its device is no longer in NerdPoll: device_removed says so.
    if (item.deviceId !== null && !device(item.deviceId)) continue;
    if (input.more > 0 || input.unseen(item)) pending.push(item);
    else if (!others.has(item.key)) push(item, "cleared");
  }
  return { changes, pending };
}
