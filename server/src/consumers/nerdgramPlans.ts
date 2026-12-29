/**
 * NerdGram IP and VLAN plans checked against what NerdPoll found in use (#130).
 *
 * A plan (`.ipplan.json` in NerdGram) says which subnets, gateways, VLANs, and host addresses
 * are meant to exist. NerdPoll holds the interface addresses, VRFs, and VLANs it discovered,
 * and with endpoint collection the hosts seen on access ports. This module compares the two in
 * NerdPoll: nothing is sent to NerdGram but the read of the plan. It follows the rules of
 * NerdGram's own configuration check (its ipplans/configCheck.ts): a VRF named `default` or
 * `global` is the global table, an address belongs to the longest plan subnet that holds it,
 * and VLAN 1 and 1002 to 1005 need not be planned.
 */
import { ipv4ToInt, ipv6ToBigInt, isLocalOnly, normalizeMac } from "../discovery/ip.js";
import { portKey } from "./nerdgramCabling.js";

/** The kinds of finding, in the order they are listed. Only `unseen` is not a difference. */
export const PLAN_FINDING_KINDS = ["no-subnet", "vrf", "prefix-length", "gateway", "duplicate", "host", "vlan-missing", "vlan-name", "unseen"] as const;
export type PlanFindingKind = (typeof PLAN_FINDING_KINDS)[number];

/** NerdGram's table and row a finding is about, so a person can find it in the plan. */
export type PlanTable = "subnets" | "vlans" | "hosts";

export type PlanFinding = {
  kind: PlanFindingKind;
  message: string;
  /** What the plan says and what NerdPoll found, each in a few words. Missing from a check kept by an older version. */
  planned?: string;
  found?: string;
  /** The NerdPoll device the finding is about, when there is one. */
  deviceId: number | null;
  device: string;
  interface: string;
  /** The address or prefix the finding is about, as NerdPoll or the plan writes it. */
  address: string;
  vrf: string;
  vlan: number | null;
  table: PlanTable;
  rowId: string | null;
};

/** A plan as NerdGram's GET /api/v1/ipplans/content gives its document: every cell is text. */
export type PlanRow = { id: string } & Record<string, string>;
export type PlanDocument = { name: string; subnets: PlanRow[]; vlans: PlanRow[]; hosts: PlanRow[] };

/** What NerdPoll found in use in the networks a diagram draws. */
export type PlanFacts = {
  devices: { id: number; name: string }[];
  interfaces: { deviceId: number; name: string; vrf: string; addresses: { address: string; prefix: number }[] }[];
  vlans: { deviceId: number; id: number; name: string }[];
  /** Hosts learned on access ports (#34), with the addresses ARP gave them. Empty without endpoint collection. */
  endpoints: { deviceId: number; interface: string; mac: string; ips: string[] }[];
};

export type PlanCounts = { addresses: number; vlans: number; matched: number; differences: number; unseen: number };

export type PlanComparison = PlanCounts & { findings: PlanFinding[]; more: number };

/** The most findings kept per plan; the rest are counted. */
export const PLAN_FINDINGS_KEEP = 500;

/** VLAN 1 and the IOS FDDI and Token Ring defaults exist on every switch, so a plan need not list them. */
const DEFAULT_VLANS = new Set([1, 1002, 1003, 1004, 1005]);

/** A purpose whose subnet is a pool carved into smaller prefixes, so a longer prefix inside it is as planned. */
const POOL_PURPOSES = new Set(["loopbacks", "point-to-point", "transit"]);

type Ip = { family: 4 | 6; value: bigint };
type Prefix = Ip & { length: number; text: string };

/** An IPv4 or IPv6 address, without a zone (fe80::1%eth0 reads as fe80::1); null for anything else. */
export function parseIp(raw: string): Ip | null {
  const text = raw.trim().replace(/%.*$/, "");
  const v4 = ipv4ToInt(text);
  if (v4 !== null) return { family: 4, value: BigInt(v4) };
  const v6 = ipv6ToBigInt(text);
  return v6 === null ? null : { family: 6, value: v6 };
}

const bits = (family: 4 | 6) => (family === 4 ? 32 : 128);

/** A prefix such as 192.0.2.0/24, its host bits cleared; null for anything else. */
export function parsePrefix(raw: string): Prefix | null {
  const match = /^([^/]+)\/(\d{1,3})$/.exec(raw.trim());
  if (!match) return null;
  const ip = parseIp(match[1]!);
  const length = Number(match[2]);
  if (!ip || length > bits(ip.family)) return null;
  return { family: ip.family, value: network(ip, length), length, text: raw.trim() };
}

function network(ip: Ip, length: number): bigint {
  const host = BigInt(bits(ip.family) - length);
  return (ip.value >> host) << host;
}

const holds = (prefix: Prefix, ip: Ip) => prefix.family === ip.family && network(ip, prefix.length) === prefix.value;


/** NerdGram's VRF key: `default` and `global` are the global table. */
export function vrfKey(value: string): string {
  const text = value.trim().toLowerCase();
  return text === "default" || text === "global" ? "" : text;
}

const vrfText = (value: string) => (vrfKey(value) ? `in VRF ${value.trim()}` : "in the global table");

/** A MAC address in one form, whatever its separators; '' for anything else. */
export const macKey = (value: string): string => normalizeMac(value);

/** Two device names are one when equal, or when one is the other's short name. */
function sameDevice(a: string, b: string): boolean {
  const left = a.trim().toLowerCase();
  const right = b.trim().toLowerCase();
  if (!left || !right) return false;
  return left === right || left.split(".")[0] === right.split(".")[0];
}

const isActive = (row: PlanRow) => (row.status ?? "").trim().toLowerCase() === "active";

/** An SVI or IRB interface, whose address is the gateway of its subnet. */
const SVI = /^(?:vlan|vlanif|vlan-interface|irb|bvi|ve)[\s.]*\d+$/i;

/** Compare one plan with what NerdPoll found in use. */
export function comparePlan(plan: PlanDocument, facts: PlanFacts): PlanComparison {
  const findings: PlanFinding[] = [];
  const names = new Map(facts.devices.map((device) => [device.id, device.name]));
  const nameOf = (id: number) => names.get(id) ?? "";
  const deviceByName = (name: string) => facts.devices.find((device) => sameDevice(device.name, name)) ?? null;

  type Subnet = { row: PlanRow; prefix: Prefix; vrf: string };
  const subnets: Subnet[] = [];
  for (const row of plan.subnets) {
    const prefix = parsePrefix(row.prefix ?? "");
    if (prefix) subnets.push({ row, prefix, vrf: vrfKey(row.vrf ?? "") });
  }
  // The longest subnet holding an address, in one VRF, or in any when vrf is null. The first row wins a tie.
  const find = (vrf: string | null, ip: Ip): Subnet | null => {
    let best: Subnet | null = null;
    for (const item of subnets) {
      if ((vrf === null || item.vrf === vrf) && holds(item.prefix, ip) && (!best || item.prefix.length > best.prefix.length)) best = item;
    }
    return best;
  };

  // Every interface address in use, once per device, interface, and address.
  type Use = { deviceId: number; device: string; iface: string; vrf: string; ip: Ip; address: string; length: number };
  const uses: Use[] = [];
  for (const item of facts.interfaces) {
    for (const entry of item.addresses) {
      const ip = parseIp(entry.address);
      // Link-local, loopback, and unspecified addresses are never in a plan.
      if (!ip || isLocalOnly(entry.address.replace(/%.*$/, ""))) continue;
      uses.push({ deviceId: item.deviceId, device: nameOf(item.deviceId), iface: item.name, vrf: item.vrf, ip, address: entry.address, length: entry.prefix });
    }
  }
  const usedSubnets = new Set<Subnet>();
  const holders = new Map<string, Use[]>();
  let matched = 0;
  for (const use of uses) {
    const at = (fields: Pick<PlanFinding, "kind" | "message" | "planned" | "found" | "table" | "rowId">): PlanFinding => ({
      ...fields,
      deviceId: use.deviceId,
      device: use.device,
      interface: use.iface,
      address: `${use.address}/${use.length}`,
      vrf: use.vrf,
      vlan: null,
    });
    const key = `${vrfKey(use.vrf)}|${use.ip.family}|${use.ip.value}`;
    holders.set(key, [...(holders.get(key) ?? []), use]);
    const cidr = `${use.address}/${use.length}`;
    const match = find(vrfKey(use.vrf), use.ip);
    if (!match) {
      const elsewhere = find(null, use.ip);
      findings.push(
        elsewhere
          ? at({
              kind: "vrf",
              message: `${use.device} ${use.iface}: ${cidr} is ${vrfText(use.vrf)}, but the plan puts ${elsewhere.prefix.text} ${vrfText(elsewhere.row.vrf ?? "")}.`,
              planned: `${elsewhere.prefix.text} ${vrfText(elsewhere.row.vrf ?? "")}`,
              found: `${cidr} ${vrfText(use.vrf)}`,
              table: "subnets",
              rowId: elsewhere.row.id,
            })
          : at({ kind: "no-subnet", message: `${use.device} ${use.iface}: ${cidr} is in no subnet of the plan ${vrfText(use.vrf)}.`, planned: "No subnet", found: `${cidr} ${vrfText(use.vrf)}`, table: "subnets", rowId: null }),
      );
      continue;
    }
    usedSubnets.add(match);
    let right = true;
    const pooled = POOL_PURPOSES.has((match.row.purpose ?? "").trim().toLowerCase()) && use.length > match.prefix.length;
    const hostRoute = use.length === bits(use.ip.family);
    if (use.length !== match.prefix.length && !pooled && !hostRoute) {
      right = false;
      findings.push(
        at({
          kind: "prefix-length",
          message: `${use.device} ${use.iface}: ${cidr} is a /${use.length}, but the plan subnet ${match.prefix.text} is a /${match.prefix.length}.`,
          planned: match.prefix.text,
          found: cidr,
          table: "subnets",
          rowId: match.row.id,
        }),
      );
    }
    const gatewayText = (match.row.gateway ?? "").trim();
    const gateway = gatewayText ? parseIp(gatewayText) : null;
    if (SVI.test(use.iface.trim()) && gateway && (gateway.family !== use.ip.family || gateway.value !== use.ip.value)) {
      right = false;
      findings.push(
        at({
          kind: "gateway",
          message: `${use.device} ${use.iface}: ${use.address} is not the gateway of ${match.prefix.text}. The plan's gateway is ${gatewayText}.`,
          planned: `Gateway ${gatewayText}`,
          found: `Gateway ${use.address}`,
          table: "subnets",
          rowId: match.row.id,
        }),
      );
    }
    if (right) matched += 1;
  }

  // One address on two devices in one VRF.
  for (const list of holders.values()) {
    const devices = [...new Set(list.map((use) => use.deviceId))];
    if (devices.length < 2) continue;
    const first = list[0]!;
    for (const use of list.slice(1).filter((item) => item.deviceId !== first.deviceId)) {
      findings.push({
        kind: "duplicate",
        message: `${use.address} is on both ${first.device} ${first.iface} and ${use.device} ${use.iface} ${vrfText(use.vrf)}.`,
        planned: "One device",
        found: `Also on ${first.device} ${first.iface}`,
        deviceId: use.deviceId,
        device: use.device,
        interface: use.iface,
        address: `${use.address}/${use.length}`,
        vrf: use.vrf,
        vlan: null,
        table: "subnets",
        rowId: find(vrfKey(use.vrf), use.ip)?.row.id ?? null,
      });
    }
  }

  // A plan gateway no interface holds, on a subnet NerdPoll found in use.
  for (const subnet of usedSubnets) {
    const gatewayText = (subnet.row.gateway ?? "").trim();
    const gateway = gatewayText ? parseIp(gatewayText) : null;
    if (!gateway || holders.has(`${subnet.vrf}|${gateway.family}|${gateway.value}`)) continue;
    findings.push({
      kind: "gateway",
      message: `The plan's gateway ${gatewayText} of ${subnet.prefix.text} is on no interface NerdPoll found, though the subnet is in use.`,
      planned: `Gateway ${gatewayText} of ${subnet.prefix.text}`,
      found: "On no interface",
      deviceId: null,
      device: "",
      interface: "",
      address: gatewayText,
      vrf: subnet.row.vrf ?? "",
      vlan: null,
      table: "subnets",
      rowId: subnet.row.id,
    });
  }

  // VLANs: each switch's VLANs against the plan's, once per VLAN.
  const planVlans = new Map<number, PlanRow>();
  for (const row of plan.vlans) {
    const id = /^\d+$/.test((row.vlanId ?? "").trim()) ? Number(row.vlanId!.trim()) : null;
    if (id !== null && !planVlans.has(id)) planVlans.set(id, row);
  }
  const seenVlans = new Set<number>();
  const reported = new Set<string>();
  for (const vlan of facts.vlans) {
    seenVlans.add(vlan.id);
    const device = nameOf(vlan.deviceId);
    const row = planVlans.get(vlan.id);
    if (!row) {
      if (DEFAULT_VLANS.has(vlan.id) || reported.has(`missing ${vlan.id}`)) continue;
      reported.add(`missing ${vlan.id}`);
      findings.push({
        kind: "vlan-missing",
        message: `VLAN ${vlan.id}${vlan.name ? ` (${vlan.name})` : ""} is on ${device} but is not in the plan.`,
        planned: "No such VLAN",
        found: `VLAN ${vlan.id}${vlan.name ? ` (${vlan.name})` : ""}`,
        deviceId: vlan.deviceId,
        device,
        interface: "",
        address: "",
        vrf: "",
        vlan: vlan.id,
        table: "vlans",
        rowId: null,
      });
      continue;
    }
    // A blank name on either side is no difference.
    const planned = (row.name ?? "").trim();
    if (!planned || !vlan.name.trim() || planned.toLowerCase() === vlan.name.trim().toLowerCase()) {
      matched += 1;
      continue;
    }
    if (reported.has(`name ${vlan.id} ${vlan.name}`)) continue;
    reported.add(`name ${vlan.id} ${vlan.name}`);
    findings.push({
      kind: "vlan-name",
      message: `VLAN ${vlan.id} is named ${vlan.name.trim()} on ${device} and ${planned} in the plan.`,
      planned,
      found: vlan.name.trim(),
      deviceId: vlan.deviceId,
      device,
      interface: "",
      address: "",
      vrf: "",
      vlan: vlan.id,
      table: "vlans",
      rowId: row.id,
    });
  }

  // Hosts: where a planned address is seen, and with which MAC.
  const endpointsByIp = new Map<string, PlanFacts["endpoints"][number]>();
  for (const endpoint of facts.endpoints) {
    for (const address of endpoint.ips) {
      const ip = parseIp(address);
      if (ip && !endpointsByIp.has(`${ip.family}|${ip.value}`)) endpointsByIp.set(`${ip.family}|${ip.value}`, endpoint);
    }
  }
  const seenHosts = new Set<PlanRow>();
  for (const row of plan.hosts) {
    const ip = parseIp(row.address ?? "");
    if (!ip) continue;
    // A host with no VRF of its own is in the VRF of the plan subnet that holds it.
    const hostVrf = (row.vrf ?? "").trim() ? vrfKey(row.vrf!) : (find(null, ip)?.vrf ?? "");
    const held = holders.get(`${hostVrf}|${ip.family}|${ip.value}`)?.[0];
    const endpoint = endpointsByIp.get(`${ip.family}|${ip.value}`);
    if (held || endpoint) seenHosts.add(row);
    const host = (fields: Pick<PlanFinding, "message" | "planned" | "found" | "deviceId" | "device" | "interface">): PlanFinding => ({
      kind: "host",
      ...fields,
      address: (row.address ?? "").trim(),
      vrf: row.vrf ?? "",
      vlan: null,
      table: "hosts",
      rowId: row.id,
    });
    const plannedDevice = (row.device ?? "").trim();
    const plannedPort = (row.interface ?? "").trim();
    if (held) {
      if (plannedDevice && !sameDevice(plannedDevice, held.device)) {
        findings.push(host({ message: `${row.address!.trim()} is planned on ${plannedDevice} but is on ${held.device} ${held.iface}.`, planned: plannedDevice, found: `${held.device} ${held.iface}`, deviceId: held.deviceId, device: held.device, interface: held.iface }));
      } else if (plannedPort && portKey(plannedPort) !== portKey(held.iface)) {
        findings.push(
          host({ message: `${row.address!.trim()} is planned on ${plannedDevice || held.device} ${plannedPort} but is on ${held.iface}.`, planned: `${plannedDevice || held.device} ${plannedPort}`, found: `${held.device} ${held.iface}`, deviceId: held.deviceId, device: held.device, interface: held.iface }),
        );
      }
    }
    const plannedMac = macKey(row.mac ?? "");
    if (endpoint && plannedMac && macKey(endpoint.mac) && macKey(endpoint.mac) !== plannedMac) {
      findings.push(
        host({
          message: `${row.address!.trim()} is planned with MAC ${row.mac!.trim()} but was seen with ${endpoint.mac} on ${nameOf(endpoint.deviceId)} ${endpoint.interface}.`,
          planned: `MAC ${row.mac!.trim()}`,
          found: `MAC ${endpoint.mac}`,
          deviceId: endpoint.deviceId,
          device: nameOf(endpoint.deviceId),
          interface: endpoint.interface,
        }),
      );
    }
  }

  // Active rows NerdPoll never saw. Planned, Reserved, and Deprecated ones are not findings. VLANs only where
  // NerdPoll reads VLANs, and hosts only where it could see them: a device's own address, or endpoint collection.
  const unseen = (fields: Pick<PlanFinding, "message" | "planned" | "address" | "vrf" | "vlan" | "table" | "rowId">): PlanFinding => ({
    kind: "unseen",
    found: "Not seen",
    ...fields,
    deviceId: null,
    device: "",
    interface: "",
  });
  for (const subnet of subnets) {
    if (!isActive(subnet.row) || usedSubnets.has(subnet)) continue;
    const anyUse = uses.some((use) => vrfKey(use.vrf) === subnet.vrf && holds(subnet.prefix, use.ip));
    const anyEndpoint = [...endpointsByIp.keys()].some((key) => {
      const [family, value] = key.split("|");
      return holds(subnet.prefix, { family: Number(family) as 4 | 6, value: BigInt(value!) });
    });
    if (anyUse || anyEndpoint) continue;
    findings.push(
      unseen({
        message: `${subnet.prefix.text}${subnet.row.name ? ` (${subnet.row.name.trim()})` : ""} is Active in the plan, but no address NerdPoll found is in it.`,
        planned: `${subnet.prefix.text}${subnet.row.name ? ` (${subnet.row.name.trim()})` : ""}`,
        address: subnet.prefix.text,
        vrf: subnet.row.vrf ?? "",
        vlan: null,
        table: "subnets",
        rowId: subnet.row.id,
      }),
    );
  }
  if (facts.vlans.length > 0) {
    for (const [id, row] of planVlans) {
      if (!isActive(row) || seenVlans.has(id)) continue;
      findings.push(
        unseen({ message: `VLAN ${id}${row.name ? ` (${row.name.trim()})` : ""} is Active in the plan, but no switch NerdPoll read has it.`, planned: `VLAN ${id}${row.name ? ` (${row.name.trim()})` : ""}`, address: "", vrf: row.vrf ?? "", vlan: id, table: "vlans", rowId: row.id }),
      );
    }
  }
  for (const row of plan.hosts) {
    if (!isActive(row) || seenHosts.has(row) || !parseIp(row.address ?? "")) continue;
    if (facts.endpoints.length === 0 && !((row.device ?? "").trim() && deviceByName(row.device!))) continue;
    findings.push(
      unseen({
        message: `${row.address!.trim()}${row.hostname ? ` (${row.hostname.trim()})` : ""} is Active in the plan, but NerdPoll did not see it.`,
        planned: `${row.address!.trim()}${row.hostname ? ` (${row.hostname.trim()})` : ""}`,
        address: row.address!.trim(),
        vrf: row.vrf ?? "",
        vlan: null,
        table: "hosts",
        rowId: row.id,
      }),
    );
  }

  findings.sort((a, b) => PLAN_FINDING_KINDS.indexOf(a.kind) - PLAN_FINDING_KINDS.indexOf(b.kind) || a.device.localeCompare(b.device) || a.interface.localeCompare(b.interface) || a.address.localeCompare(b.address));
  const differences = findings.filter((finding) => finding.kind !== "unseen").length;
  return {
    addresses: uses.length,
    vlans: new Set(facts.vlans.map((vlan) => vlan.id)).size,
    matched,
    differences,
    unseen: findings.length - differences,
    findings: findings.slice(0, PLAN_FINDINGS_KEEP),
    more: Math.max(0, findings.length - PLAN_FINDINGS_KEEP),
  };
}

/** A plan comparison in a few words, for the result of a sync. */
export function planSummary(counts: Pick<PlanCounts, "addresses" | "vlans" | "differences" | "unseen">): string {
  const read = `${counts.addresses} address${counts.addresses === 1 ? "" : "es"} and ${counts.vlans} VLAN${counts.vlans === 1 ? "" : "s"} compared`;
  const found = counts.differences === 0 ? "no differences" : `${counts.differences} difference${counts.differences === 1 ? "" : "s"}`;
  return `${read}, ${found}${counts.unseen ? `, ${counts.unseen} planned but not seen` : ""}`;
}

/** A finding's identity, to tell the new ones from those the check before had. */
export const planFindingKey = (finding: PlanFinding) => [finding.kind, finding.device.toLowerCase(), finding.interface.toLowerCase(), finding.address, finding.vlan ?? "", finding.rowId ?? ""].join("\n");

/** A NerdGram plan document as NerdPoll keeps it: only text cells, a row id, and at most 20,000 rows a table. */
export function readPlanDocument(value: unknown): PlanDocument | null {
  if (!value || typeof value !== "object") return null;
  const document = value as Record<string, unknown>;
  const rows = (table: unknown): PlanRow[] =>
    Array.isArray(table)
      ? table.slice(0, 20_000).flatMap((row: unknown) => {
          if (!row || typeof row !== "object") return [];
          const cells: Record<string, string> = {};
          for (const [key, cell] of Object.entries(row as Record<string, unknown>)) if (typeof cell === "string") cells[key] = cell.slice(0, 1000);
          return [{ ...cells, id: cells.id ?? "" } as PlanRow];
        })
      : [];
  if (!Array.isArray(document.subnets) && !Array.isArray(document.vlans) && !Array.isArray(document.hosts)) return null;
  return { name: typeof document.name === "string" ? document.name.slice(0, 200) : "", subnets: rows(document.subnets), vlans: rows(document.vlans), hosts: rows(document.hosts) };
}
