import type { SnmpClient } from "./snmp.js";
import { asMac } from "./snmp.js";
import { numberCell, readColumn, scalars } from "./tables.js";

/**
 * Spanning tree (#300), from BRIDGE-MIB dot1dStp: which bridge is the root,
 * how this one reaches it, and which of its ports do not forward. Read only
 * with GET and one walk. The MIB holds one tree: the common one, or VLAN 1's
 * on a Cisco device that runs a tree for each VLAN.
 */
export const BLOCKED_STATES = ["blocking", "broken"] as const;
export type BlockedPort = { interface: string; state: (typeof BLOCKED_STATES)[number] };

export type SpanningTreeSnapshot = {
  /** The device's own bridge address; "" when it does not say. */
  bridgeMac: string;
  rootMac: string;
  rootPriority: number;
  /** The path cost to the root; null when not said. 0 on the root itself. */
  rootCost: number | null;
  /** The port toward the root; "" on the root itself. */
  rootPort: string;
  /** Ports that are up and do not forward. */
  blocked: BlockedPort[];
};

const DOT1D = "1.3.6.1.2.1.17";
export const STP = {
  bridgeAddress: `${DOT1D}.1.1.0`,
  designatedRoot: `${DOT1D}.2.5.0`,
  rootCost: `${DOT1D}.2.6.0`,
  rootPort: `${DOT1D}.2.7.0`,
  /** dot1dStpPortState by bridge port: disabled(1), blocking(2), listening(3), learning(4), forwarding(5), broken(6). */
  portState: `${DOT1D}.2.15.1.3`,
  basePortIfIndex: `${DOT1D}.1.4.1.2`,
} as const;

/** The tree, null for a device that runs none, or undefined when it did not answer: what is stored stays. */
export async function collectSpanningTree(client: SnmpClient, interfaces: { ifIndex: number; name: string; operStatus: string }[]): Promise<SpanningTreeSnapshot | null | undefined> {
  const own = await scalars(client, { bridge: STP.bridgeAddress, root: STP.designatedRoot, cost: STP.rootCost, port: STP.rootPort });
  if (!own) return undefined;
  // A bridge ID: two bytes of priority, then the bridge's MAC address.
  const root = Buffer.isBuffer(own.root) && own.root.length === 8 ? own.root : null;
  const rootMac = root ? asMac(root.subarray(2)) : "";
  if (!root || !rootMac || rootMac === "00:00:00:00:00:00") return null;
  const [states, basePorts] = await Promise.all([readColumn(client, STP.portState), readColumn(client, STP.basePortIfIndex)]);
  if (!states || !basePorts) return undefined;
  const byIndex = new Map(interfaces.map((item) => [item.ifIndex, item]));
  const portOf = (bridgePort: number | null) => byIndex.get(numberCell(basePorts.get(String(bridgePort))) ?? -1);
  const blocked: BlockedPort[] = [];
  for (const [bridgePort, value] of states) {
    const state = numberCell(value);
    const port = state === 2 || state === 6 ? portOf(Number(bridgePort)) : undefined;
    // Some agents say "blocking" of a port with nothing in it.
    if (port && port.operStatus === "up") blocked.push({ interface: port.name, state: state === 2 ? "blocking" : "broken" });
  }
  return {
    bridgeMac: asMac(own.bridge),
    rootMac,
    rootPriority: root.readUInt16BE(0),
    rootCost: numberCell(own.cost),
    rootPort: portOf(numberCell(own.port))?.name ?? "",
    blocked,
  };
}
