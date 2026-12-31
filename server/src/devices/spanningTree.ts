/**
 * Spanning tree (#300) from stored data: which device is the root of the tree
 * each switch is in, and which links it blocks. Worked out when it is read.
 */
import type { BlockedPort } from "../discovery/spanningTree.js";
import type { DeviceRow } from "./store.js";

export type SpanningTreeRow = {
  device_id: number;
  bridge_mac: string;
  root_mac: string;
  root_priority: number;
  root_cost: number | null;
  root_port: string;
  /** JSON: BlockedPort[]. */
  blocked: string;
};

/** One switch's place in its tree. */
export type DeviceSpanningTree = {
  bridgeMac: string;
  /** The device itself is the root. */
  isRoot: boolean;
  /** deviceId and name are there when the root is a device NerdPoll holds in the same network. */
  root: { mac: string; priority: number; deviceId: number | null; name: string };
  rootCost: number | null;
  rootPort: string;
  blocked: BlockedPort[];
};

export function blockedPorts(row: SpanningTreeRow): BlockedPort[] {
  try {
    const value = JSON.parse(row.blocked) as unknown;
    return Array.isArray(value) ? (value as BlockedPort[]) : [];
  } catch {
    return [];
  }
}

/** Each switch's tree, by device id. A root is named only when one device of the network has its bridge address. */
export function spanningTrees(devices: Pick<DeviceRow, "id" | "network_id" | "sys_name" | "management_ip">[], rows: SpanningTreeRow[] | undefined): Map<number, DeviceSpanningTree> {
  const known = new Map(devices.map((device) => [device.id, device]));
  const bridges = new Map<string, number[]>();
  for (const row of rows ?? []) {
    const key = `${known.get(row.device_id)?.network_id} ${row.bridge_mac}`;
    if (row.bridge_mac) bridges.set(key, [...(bridges.get(key) ?? []), row.device_id]);
  }
  const out = new Map<number, DeviceSpanningTree>();
  for (const row of rows ?? []) {
    const own = known.get(row.device_id);
    if (!own) continue;
    const holders = bridges.get(`${own.network_id} ${row.root_mac}`) ?? [];
    const isRoot = row.bridge_mac !== "" && row.bridge_mac === row.root_mac;
    const root = isRoot ? own : holders.length === 1 ? known.get(holders[0]!) : undefined;
    out.set(row.device_id, {
      bridgeMac: row.bridge_mac,
      isRoot,
      root: { mac: row.root_mac, priority: row.root_priority, deviceId: root?.id ?? null, name: root ? root.sys_name || root.management_ip : "" },
      rootCost: row.root_cost,
      rootPort: row.root_port,
      blocked: blockedPorts(row),
    });
  }
  return out;
}
