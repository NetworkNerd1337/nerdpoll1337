/**
 * What hosts nobody polls were identified as (#238), for the places that show
 * or draw them: a model's suggestion a person accepted, a name given by hand
 * (#259), or one taken from an IP plan (#260). Each says which. It is always kept apart from what NerdPoll
 * read itself: a reader sees `identified`, never a filled-in platform or role.
 * Link rules (devices/links.ts), change history, NetBox, Prometheus, and
 * Ansible do not know of it.
 */
import type { HostType } from "./question.js";
import { nameOf, type AiStore, type Identity, type NameSource } from "./store.js";

/** What a host was identified as. role is the device role its type comes closest to, "" for none; by, who or what named it, in words. */
export type Identified = { name: string; type: HostType; role: string; vendor: string; product: string; operatingSystem: string; source: NameSource; by: string };

/** An accepted host on a known port of a polled device. */
export type PlacedHost = { networkId: number; address: string; deviceId: number; interface: string; identified: Identified };

export type IdentifiedHosts = {
  at: (networkId: number | null, address: string) => Identified | undefined;
  placed: (networkIds: readonly number[]) => PlacedHost[];
};

const ROLE: Record<HostType, string> = {
  router: "router",
  switch: "switch",
  firewall: "firewall",
  "vpn-gateway": "firewall",
  "load-balancer": "load balancer",
  wireless: "wireless",
  server: "server",
  hypervisor: "server",
  storage: "server",
  database: "server",
  "mail-server": "server",
  "management-controller": "server",
  workstation: "endpoint",
  printer: "endpoint",
  camera: "endpoint",
  phone: "endpoint",
  power: "power",
  "building-or-industrial": "endpoint",
  appliance: "endpoint",
  other: "",
};

/** `identified by AI`, `named by admin`, or `from the IP plan HQ`. Outside NerdPoll no user is named. */
export function namedBy(identity: Pick<Identity, "source" | "decidedBy" | "planName" | "planPath">, outside = false): string {
  if (identity.source === "ai") return "identified by AI";
  if (identity.source === "plan") return `from the IP plan ${identity.planName || identity.planPath}`;
  return outside || !identity.decidedBy ? "named by hand" : `named by ${identity.decidedBy}`;
}

function toIdentified(identity: Identity, outside: boolean): Identified {
  const { vendor, product, operatingSystem, type, source } = identity;
  // With no maker, product, or system, the type is all there is to call it.
  const words = type.replaceAll("-", " ").replace("vpn", "VPN");
  const name = identity.plannedName || vendor || product || operatingSystem ? nameOf(identity) : words[0]!.toUpperCase() + words.slice(1);
  return { name, type, role: ROLE[type], vendor, product, operatingSystem, source, by: namedBy(identity, outside) };
}

/** Every identified host, whether AI identification is on or off. outside: for what leaves NerdPoll. */
export function acceptedHosts(store: AiStore, outside = false): IdentifiedHosts {
  const accepted = store.accepted();
  return {
    at: (networkId, address) => {
      const identity = networkId === null || !address ? undefined : accepted.get(`${networkId} ${address}`);
      return identity && toIdentified(identity, outside);
    },
    placed: (networkIds) =>
      networkIds.flatMap((networkId) =>
        store.hosts({ networkId, status: "accepted" }).items.flatMap((host) =>
          host.connectedTo?.interface
            ? [{ networkId, address: host.address, deviceId: host.connectedTo.deviceId, interface: host.connectedTo.interface, identified: toIdentified(accepted.get(`${networkId} ${host.address}`)!, outside) }]
            : [],
        ),
      ),
  };
}

/** The same for what is drawn or exported, or undefined when an administrator keeps identified hosts out of it. */
export function drawnHosts(store: AiStore, outside = false): IdentifiedHosts | undefined {
  return store.settings().drawAccepted ? acceptedHosts(store, outside) : undefined;
}
