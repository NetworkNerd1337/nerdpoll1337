import { createHash } from "node:crypto";
import type { NetworkState } from "../devices/changes.js";

/** How often a running scan saves how far it has gone (#110), at most. */
export const CHECKPOINT_INTERVAL_MS = 10_000;

/**
 * Items of a list worked on out of order, several at once: `done` is the
 * first item not yet finished, so every item before it is. A scan resumes
 * from `done`; the few items after it that had finished are done again.
 */
export class LowWater {
  #done: number;
  readonly #above = new Set<number>();

  constructor(start = 0) {
    this.#done = start;
  }

  get done(): number {
    return this.#done;
  }

  finish(index: number): void {
    if (index < this.#done) return;
    this.#above.add(index);
    while (this.#above.delete(this.#done)) this.#done += 1;
  }
}

/** A short hash of what decides a scan's work, so a checkpoint is used only for the same work. */
export function fingerprint(parts: unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
}

/** A checkpoint or resume state as stored: JSON, or null when it is empty or not this version. */
export function readStored<T extends { v: number }>(text: string, version: number): T | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as T;
    return value && typeof value === "object" && value.v === version ? value : null;
  } catch {
    return null;
  }
}

type StoredState = {
  devices: [number, NetworkState["devices"] extends Map<number, infer V> ? V : never][];
  interfaces: [string, NetworkState["interfaces"] extends Map<string, infer V> ? V : never][];
  links: [string, NetworkState["links"] extends Map<string, infer V> ? V : never][];
  peers: [string, NetworkState["peers"] extends Map<string, infer V> ? V : never][];
  /** Hardware, redundancy, and configuration backups. A state an older version stored may lack them. */
  components?: [string, NonNullable<NetworkState["components"]> extends Map<string, infer V> ? V : never][];
  redundancy?: [string, NonNullable<NetworkState["redundancy"]> extends Map<string, infer V> ? V : never][];
  spanningTree?: [number, NonNullable<NetworkState["spanningTree"]> extends Map<number, infer V> ? V : never][];
  configs?: [number, NonNullable<NetworkState["configs"]> extends Map<number, infer V> ? V : never][];
};

/** A network's state (change history's "before") as JSON, and back. */
export function stateToJson(state: NetworkState): StoredState {
  return { devices: [...state.devices], interfaces: [...state.interfaces], links: [...state.links], peers: [...state.peers], components: [...(state.components ?? [])], redundancy: [...(state.redundancy ?? [])], spanningTree: [...(state.spanningTree ?? [])], configs: [...(state.configs ?? [])] };
}

export function stateFromJson(stored: StoredState): NetworkState {
  return { devices: new Map(stored.devices), interfaces: new Map(stored.interfaces), links: new Map(stored.links), peers: new Map(stored.peers), components: new Map(stored.components ?? []), redundancy: new Map(stored.redundancy ?? []), ...(stored.spanningTree ? { spanningTree: new Map(stored.spanningTree) } : {}), configs: new Map(stored.configs ?? []) };
}

/** What a discovery scan began from (#110), stored once when it starts. */
export type DiscoveryResumeState = {
  v: 1;
  /** When the scan began: change history's "since". */
  since: string;
  before: StoredState;
};

/** How far a discovery scan of a devices network has gone (#110). */
export type DiscoveryCheckpoint = {
  v: 1;
  fingerprint: string;
  /** Queue items before this one are done. */
  done: number;
  /** How many queue items the targets gave; those after are neighbors the crawl added, in `crawled`. */
  initial: number;
  crawled: { host: string; depth: number }[];
  /** Devices that answered. */
  answered: number[];
  /** Addresses that answered TCP only, with what answered. */
  tcp: [string, string][];
  devicesFound: number;
  devicesNew: number;
  /** Switches whose endpoints were stored, and the ARP tables read so far (MAC, addresses). */
  endpointDevices: number[];
  arp: [string, string[]][];
  /** Addresses whose SSH host key changed, for the webhooks. */
  hostKeys: string[];
};

/** How far a crypto scan has gone (#110). */
export type CryptoCheckpoint = {
  v: 1;
  fingerprint: string;
  done: number;
  counts: Record<string, number>;
  changes: { endpointsNew: number; endpointsGone: number; certificatesChanged: number; listed: number };
  connections: number;
};
