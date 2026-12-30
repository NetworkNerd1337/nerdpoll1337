/**
 * Every difference the cabling and IP plan checks found (#257), as one list for the Checks page, its export, the
 * Map's Plans overlay, and the MCP server, so they all count the same. Built from what the last checks kept: it asks
 * NerdGram nothing.
 *
 * - Only checks that are on count, as in the change history (differences.ts).
 * - A difference several diagrams or connections report is one row that names each of them.
 * - Planned but not seen, and a neighbor without a name, are kept apart: neither is a difference.
 */
import { withAcceptances, type Acceptance, type AcceptanceStore, type AcceptedFilter } from "../acceptances/store.js";
import type { Database } from "../db/database.js";
import { atSite } from "../devices/filter.js";
import type { DifferenceCheck } from "./differences.js";
import { CABLE_FINDING_KINDS, findingKey, type CableFinding, type CableFindingKind } from "./nerdgramCabling.js";
import { PLAN_FINDING_KINDS, planFindingKey, type PlanFinding, type PlanFindingKind } from "./nerdgramPlans.js";
import type { ConsumerStore } from "./store.js";

export type CheckKind = CableFindingKind | PlanFindingKind;
export const CHECK_KINDS = [...new Set<CheckKind>([...CABLE_FINDING_KINDS, ...PLAN_FINDING_KINDS])];

/** What a list holds when no kind is asked for: every difference. */
export const DIFFERENCE_KINDS: CheckKind[] = CHECK_KINDS.filter((kind) => kind !== "unseen" && kind !== "unnamed");

export const CHECK_KIND_TEXT: Record<CheckKind, string> = {
  different: "Another device than the map records",
  port: "The right device, another port",
  missing: "No cable recorded",
  "no-port": "A cable recorded without its port",
  incomplete: "A cable that leads nowhere",
  unnamed: "A neighbor without a name",
  "no-subnet": "An address in no planned subnet",
  vrf: "An address in another VRF than planned",
  "prefix-length": "Another prefix length than planned",
  gateway: "A gateway that differs from the plan",
  duplicate: "One address on two devices",
  host: "A planned host somewhere else",
  "vlan-missing": "A VLAN the plan does not have",
  "vlan-name": "A VLAN named otherwise than planned",
  unseen: "Planned, but not seen",
};

/** The diagram a check was made for, by its connection and path. */
export type CheckedDiagram = { consumerName: string; networkId: number | null; networkName: string; path: string };

export type CheckRow = {
  /** The same for every diagram that reports it, and after the next check. An acceptance (#273) is of this. */
  key: string;
  check: DifferenceCheck;
  kind: CheckKind;
  /** The device in NerdPoll, or null when the plan names one it does not have. */
  deviceId: number | null;
  device: string;
  /** The device's site; "" when it has none, or there is no device. */
  site: string;
  networkId: number | null;
  networkName: string;
  /** The port, address, or VLAN it is about. */
  subject: string;
  /** What the plan says, and what NerdPoll found. Either is "" when the check kept only its message. */
  planned: string;
  found: string;
  message: string;
  /** The cable map's or IP plan's path in NerdGram, and its name when it has one. */
  plan: string;
  planName: string;
  /** Opens the plan in NerdGram: for an administrator, as it names NerdGram's address. */
  planUrl: string | null;
  diagrams: CheckedDiagram[];
  checkedAt: string;
};

/** A row as the lists have it: with who accepted it, when, why, and until when. */
export type ListedCheck = CheckRow & { accepted: Acceptance | null };

/** One plan or cable map and when it was last checked for one diagram. */
export type CheckStatus = CheckedDiagram & {
  check: DifferenceCheck;
  plan: string;
  planName: string;
  planUrl: string | null;
  checkedAt: string | null;
  attemptedAt: string;
  error: string;
  matched: number;
  differences: number;
  unseen: number;
  /** Findings past those NerdPoll keeps, so in no list. */
  more: number;
  /** Of the differences, how many are accepted (#273), so not in the list. */
  accepted: number;
};

export type CheckFilter = { networkId?: number; site?: string; deviceId?: number; kinds?: CheckKind[]; plan?: string; check?: DifferenceCheck; accepted?: AcceptedFilter };

/** What the cable map records, from NerdGram's sentence: `C-102 records cb-sw1 Gi1/0/2 to cb-sw2 Gi0/2.` */
export function plannedCable(finding: Pick<CableFinding, "kind" | "cable" | "message">): string {
  if (finding.kind === "missing" || !finding.cable) return "No cable";
  const at = finding.message.indexOf(`${finding.cable} `);
  if (at < 0) return finding.cable;
  const rest = finding.message.slice(at);
  // A name may hold a dot, so a sentence ends at a dot and a space.
  const end = rest.indexOf(". ");
  return (end < 0 ? rest : rest.slice(0, end)).replace(/\.$/, "");
}

const foundNeighbor = (finding: CableFinding): string =>
  finding.kind === "unseen" ? "No neighbor" : [finding.neighbor || "A neighbor without a name", finding.neighborPort].filter(Boolean).join(" ") + ` (${finding.protocol.toUpperCase()})`;

const planSubject = (finding: PlanFinding): string => [finding.interface, finding.address || (finding.vlan === null ? "" : `VLAN ${finding.vlan}`)].filter(Boolean).join(" ");

export function checkRows(db: Database, consumers: ConsumerStore, withUrls = false): { rows: CheckRow[]; checks: CheckStatus[] } {
  const on = new Map(
    db.all<{ id: number; cable_check: number; plan_check: number }>("SELECT id, cable_check, plan_check FROM consumers WHERE kind = 'nerdgram' AND enabled = 1").map((row) => [row.id, row]),
  );
  const devices = new Map(
    db
      .all<{ id: number; name: string; site: string; network_id: number | null; network_name: string | null }>("SELECT d.id, COALESCE(NULLIF(d.sys_name, ''), NULLIF(d.management_ip, ''), d.cloud_resource_id) AS name, d.site, d.network_id, n.name AS network_name FROM devices d LEFT JOIN networks n ON n.id = d.network_id")
      .map((row) => [row.id, row]),
  );
  const rows = new Map<string, CheckRow>();
  const checks: CheckStatus[] = [];

  type Kept = { diagram: CheckedDiagram; networkId: number | null; plan: string; planName: string; planUrl: string | null; checkedAt: string | null };
  const add = (check: DifferenceCheck, kept: Kept, key: string, deviceId: number | null, item: Pick<CheckRow, "kind" | "device" | "subject" | "planned" | "found" | "message">) => {
    if (kept.checkedAt === null) return;
    const id = `${check}\n${kept.plan}\n${key}`;
    const known = rows.get(id);
    if (known) {
      if (!known.diagrams.some((diagram) => diagram.consumerName === kept.diagram.consumerName && diagram.path === kept.diagram.path)) known.diagrams.push(kept.diagram);
      if (kept.checkedAt > known.checkedAt) known.checkedAt = kept.checkedAt;
      known.planUrl ??= kept.planUrl;
      return;
    }
    // A device removed since the check has no page to open.
    const device = deviceId === null ? undefined : devices.get(deviceId);
    rows.set(id, {
      key: id,
      check,
      ...item,
      deviceId: device?.id ?? null,
      device: device?.name ?? item.device,
      site: device?.site ?? "",
      networkId: device ? device.network_id : kept.networkId,
      networkName: device ? (device.network_name ?? "") : kept.diagram.networkName,
      plan: kept.plan,
      planName: kept.planName,
      planUrl: kept.planUrl,
      diagrams: [kept.diagram],
      checkedAt: kept.checkedAt,
    });
  };

  for (const item of consumers.cablingChecks()) {
    if (on.get(item.consumerId)?.cable_check !== 1) continue;
    const diagram = { consumerName: item.consumerName, networkId: item.networkId, networkName: item.networkName, path: item.diagramPath };
    const kept: Kept = { diagram, networkId: item.networkId, plan: item.mapPath, planName: "", planUrl: null, checkedAt: item.checkedAt };
    checks.push({ check: "cabling", ...diagram, plan: item.mapPath, planName: "", planUrl: null, checkedAt: item.checkedAt, attemptedAt: item.attemptedAt, error: item.error, matched: item.matched, differences: item.differences, unseen: item.unseen, more: item.more, accepted: 0 });
    for (const finding of item.findings) {
      add("cabling", kept, findingKey(finding), finding.deviceId, {
        kind: finding.kind,
        device: finding.device,
        subject: finding.interface || finding.port,
        planned: plannedCable(finding),
        found: foundNeighbor(finding),
        message: finding.message,
      });
    }
  }
  for (const item of consumers.planChecks(undefined, withUrls)) {
    if (on.get(item.consumerId)?.plan_check !== 1) continue;
    const diagram = { consumerName: item.consumerName, networkId: item.networkId, networkName: item.networkName, path: item.diagramPath };
    const kept: Kept = { diagram, networkId: item.networkId, plan: item.planPath, planName: item.planName, planUrl: item.planUrl, checkedAt: item.checkedAt };
    checks.push({ check: "ipplan", ...diagram, plan: item.planPath, planName: item.planName, planUrl: item.planUrl, checkedAt: item.checkedAt, attemptedAt: item.attemptedAt, error: item.error, matched: item.matched, differences: item.differences, unseen: item.unseen, more: item.more, accepted: 0 });
    for (const finding of item.findings) {
      add("ipplan", kept, planFindingKey(finding), finding.deviceId, {
        kind: finding.kind,
        device: finding.device,
        subject: planSubject(finding),
        planned: finding.planned ?? "",
        found: finding.found ?? "",
        message: finding.message,
      });
    }
  }
  const order = (kind: CheckKind) => CHECK_KINDS.indexOf(kind);
  return {
    // The newest check first, as the Changes page lists the newest change first.
    rows: [...rows.values()].sort(
      (a, b) =>
        b.checkedAt.localeCompare(a.checkedAt) ||
        a.plan.localeCompare(b.plan) ||
        order(a.kind) - order(b.kind) ||
        a.device.localeCompare(b.device) ||
        a.subject.localeCompare(b.subject, undefined, { numeric: true }),
    ),
    checks,
  };
}

/** A difference about no device is in the network of each diagram that reports it. */
const inNetwork = (row: CheckRow, networkId: number) => (row.deviceId === null ? row.diagrams.some((diagram) => diagram.networkId === networkId) : row.networkId === networkId);

/** The rows a list holds. An accepted one is left out, unless the filter asks for it. */
export function filterChecks(rows: CheckRow[], filter: CheckFilter, accepted: ReadonlyMap<string, Acceptance>): ListedCheck[] {
  const kinds = new Set(filter.kinds?.length ? filter.kinds : DIFFERENCE_KINDS);
  const shown = rows.filter(
    (row) =>
      kinds.has(row.kind) &&
      (filter.networkId === undefined || inNetwork(row, filter.networkId)) &&
      (!filter.site || (row.deviceId !== null && atSite(row.site, filter.site))) &&
      (filter.deviceId === undefined || row.deviceId === filter.deviceId) &&
      (filter.plan === undefined || row.plan === filter.plan) &&
      (filter.check === undefined || row.check === filter.check),
  );
  return withAcceptances(shown, accepted, filter.accepted);
}

/** Each check with how many of its differences are accepted, so that it can say how many its list holds. */
export function countAccepted(checks: CheckStatus[], rows: CheckRow[], accepted: ReadonlyMap<string, Acceptance>): CheckStatus[] {
  if (accepted.size === 0) return checks;
  const known = filterChecks(rows, { accepted: "true" }, accepted);
  return checks.map((check) => ({
    ...check,
    accepted: known.filter((row) => row.check === check.check && row.plan === check.plan && row.diagrams.some((diagram) => diagram.consumerName === check.consumerName && diagram.path === check.path)).length,
  }));
}

export type PlanOverlay = {
  kind: "plans";
  /** Each drawn device with a difference: as many as the Checks page lists for it. */
  devices: { deviceId: number; count: number; kinds: Partial<Record<CheckKind, number>> }[];
  /** The ports whose cabling differs, by device and interface, so the Map can mark the link each is on. */
  links: { deviceId: number; interface: string; message: string }[];
  /** Devices of these networks were compared with a plan or a cable map; any other has not been. */
  checkedNetworkIds: number[];
  /** Differences of the networks drawn that name no device NerdPoll has, such as a gateway no interface holds. */
  withoutDevice: number;
};

/** The Map's Plans overlay (#257): the same rows as the page, counted by device. */
export function planOverlay(db: Database, consumers: ConsumerStore, networkIds: number[], drawn: Set<number>, acceptances: AcceptanceStore): PlanOverlay {
  const devices = new Map<number, PlanOverlay["devices"][number]>();
  const links: PlanOverlay["links"] = [];
  let withoutDevice = 0;
  for (const row of filterChecks(checkRows(db, consumers).rows, {}, acceptances.current("check"))) {
    if (row.deviceId === null) {
      if (networkIds.some((id) => inNetwork(row, id))) withoutDevice += 1;
      continue;
    }
    if (!drawn.has(row.deviceId)) continue;
    const found = devices.get(row.deviceId) ?? { deviceId: row.deviceId, count: 0, kinds: {} };
    found.count += 1;
    found.kinds[row.kind] = (found.kinds[row.kind] ?? 0) + 1;
    devices.set(row.deviceId, found);
    if (row.check === "cabling") links.push({ deviceId: row.deviceId, interface: row.subject, message: row.message });
  }
  const checked = db.all<{ network_id: number | null; combined_network_ids: string }>(
    `SELECT d.network_id, c.combined_network_ids FROM nerdgram_diagrams d JOIN consumers c ON c.id = d.consumer_id
      WHERE c.enabled = 1
        AND ((c.cable_check = 1 AND EXISTS (SELECT 1 FROM nerdgram_cable_checks k WHERE k.diagram_id = d.id AND k.checked_at IS NOT NULL))
          OR (c.plan_check = 1 AND EXISTS (SELECT 1 FROM nerdgram_plan_checks k WHERE k.diagram_id = d.id AND k.checked_at IS NOT NULL)))`,
  );
  const ids = new Set(checked.flatMap((row) => (row.network_id === null ? (JSON.parse(row.combined_network_ids || "[]") as number[]) : [row.network_id])));
  return { kind: "plans", devices: [...devices.values()].sort((a, b) => a.deviceId - b.deviceId), links, checkedNetworkIds: networkIds.filter((id) => ids.has(id)), withoutDevice };
}
