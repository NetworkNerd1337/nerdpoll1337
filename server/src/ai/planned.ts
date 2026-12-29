/**
 * What NerdGram's IP plans call the hosts NerdPoll knows of and does not poll
 * (#260). A plan check keeps those rows of the plan with its result, so they
 * follow the plan at each check and go when the plan is no longer checked.
 * They are offers: a host has a name only once a person takes it, and no AI
 * provider is ever sent one.
 */
import { macKey, parseIp, type PlanDocument } from "../consumers/nerdgramPlans.js";
import type { Database } from "../db/database.js";
import type { HostType } from "./question.js";
import { foundHosts } from "./unknown.js";

/** One row of a plan, as kept with the check. */
export type PlannedHost = { networkId: number; address: string; name: string; type: HostType; interface: string; mac: string; status: string };
/** The same, offered for a host: which plan says it, and whether the host was seen with another MAC address. */
export type PlannedName = { name: string; type: HostType; interface: string; mac: string; status: string; planPath: string; planName: string };

/** A row that says what may be there one day, or no longer is, names nothing. */
const NOT_IN_USE = new Set(["planned", "reserved", "deprecated"]);

/** The kind of host each role of NerdGram's host table is. The rest say what an address is for, not what has it. */
const TYPE_OF_ROLE: Record<string, HostType> = {
  server: "server",
  switch: "switch",
  router: "router",
  firewall: "firewall",
  "access point": "wireless",
  printer: "printer",
  camera: "camera",
  "load balancer": "load-balancer",
};

const keyOf = (address: string): string => {
  const ip = parseIp(address);
  return ip ? `${ip.family}|${ip.value}` : "";
};

/** The plan's rows for the unknown hosts of these networks. An address that two of them have could be either, so it is left out. */
export function plannedHosts(db: Database, plan: PlanDocument, networkIds: readonly number[]): PlannedHost[] {
  const at = new Map<string, { networkId: number; address: string } | null>();
  for (const networkId of new Set(networkIds)) {
    for (const host of foundHosts(db, { networkId, includeNames: true, includeLabels: true })) {
      if (host.device || host.heldBy.length > 0) continue;
      const key = keyOf(host.address);
      if (key) at.set(key, at.has(key) ? null : { networkId, address: host.address });
    }
  }
  const out = new Map<string, PlannedHost>();
  for (const row of plan.hosts) {
    const host = at.get(keyOf(row.address ?? ""));
    const name = (row.hostname ?? "").trim() || (row.device ?? "").trim();
    const status = (row.status ?? "").trim();
    if (!host || !name || NOT_IN_USE.has(status.toLowerCase())) continue;
    const key = `${host.networkId} ${host.address}`;
    // The plan's first row for an address counts, as in the comparison.
    if (!out.has(key)) out.set(key, { ...host, name: name.slice(0, 200), type: TYPE_OF_ROLE[(row.role ?? "").trim().toLowerCase()] ?? "other", interface: (row.interface ?? "").trim().slice(0, 200), mac: (row.mac ?? "").trim().slice(0, 64), status: status.slice(0, 40) });
  }
  return [...out.values()];
}

/** What the checked plans call each host, by `networkId address`. A plan that several diagrams link counts once, by its newest check. */
export function plannedNames(db: Database): Map<string, PlannedName[]> {
  const out = new Map<string, PlannedName[]>();
  const rows = db.all<{ plan_path: string; plan_name: string; hosts: string }>(
    `SELECT k.plan_path, k.plan_name, k.hosts FROM nerdgram_plan_checks k JOIN nerdgram_diagrams d ON d.id = k.diagram_id JOIN consumers c ON c.id = d.consumer_id
      WHERE c.enabled = 1 AND c.plan_check = 1 AND k.hosts <> '[]' ORDER BY k.checked_at DESC, k.id`,
  );
  for (const row of rows) {
    for (const { networkId, address, ...host } of JSON.parse(row.hosts) as PlannedHost[]) {
      const key = `${networkId} ${address}`;
      const names = out.get(key) ?? [];
      if (!names.some((item) => item.planPath === row.plan_path)) names.push({ ...host, planPath: row.plan_path, planName: row.plan_name });
      out.set(key, names);
    }
  }
  return out;
}

export const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();
/** The host was seen with another MAC address than the plan has. Without one of the two, nothing says so. */
export const macDiffers = (planned: Pick<PlannedName, "mac">, seen: string): boolean => {
  const mac = macKey(planned.mac);
  return mac !== "" && macKey(seen) !== "" && macKey(seen) !== mac;
};

/** Whether the names can be taken without a closer look. */
export function plannedOffer(names: readonly PlannedName[], mac: string): "" | "ready" | "mac" | "conflict" {
  if (names.length === 0) return "";
  if (names.some((item) => !sameName(item.name, names[0]!.name))) return "conflict";
  return names.some((item) => macDiffers(item, mac)) ? "mac" : "ready";
}
