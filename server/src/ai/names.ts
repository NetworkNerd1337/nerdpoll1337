/**
 * What a person accepted of AI identification (#238), for the places that
 * show or draw hosts nobody polls. It is always kept apart from what NerdPoll
 * read itself: a reader sees `identified`, never a filled-in platform or role.
 * Link rules (devices/links.ts), change history, NetBox, Prometheus, and
 * Ansible do not know of it.
 */
import type { HostType } from "./question.js";
import { nameOf, type AiStore, type Identity } from "./store.js";

/** What an accepted host is. role is the device role its type comes closest to, "" for none. */
export type Identified = { name: string; type: HostType; role: string; vendor: string; product: string; operatingSystem: string };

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

function toIdentified(identity: Identity): Identified {
  const { vendor, product, operatingSystem, type } = identity;
  // With no maker, product, or system, the type is all there is to call it.
  const words = type.replaceAll("-", " ").replace("vpn", "VPN");
  const name = vendor || product || operatingSystem ? nameOf(identity) : words[0]!.toUpperCase() + words.slice(1);
  return { name, type, role: ROLE[type], vendor, product, operatingSystem };
}

/** Accepted hosts, or undefined while AI identification is off. */
export function acceptedHosts(store: AiStore): IdentifiedHosts | undefined {
  if (!store.settings().enabled) return undefined;
  const accepted = store.accepted();
  return {
    at: (networkId, address) => {
      const identity = networkId === null || !address ? undefined : accepted.get(`${networkId} ${address}`);
      return identity && toIdentified(identity);
    },
    placed: (networkIds) =>
      networkIds.flatMap((networkId) =>
        store.hosts({ networkId, status: "accepted" }).items.flatMap((host) =>
          host.connectedTo?.interface
            ? [{ networkId, address: host.address, deviceId: host.connectedTo.deviceId, interface: host.connectedTo.interface, identified: toIdentified(accepted.get(`${networkId} ${host.address}`)!) }]
            : [],
        ),
      ),
  };
}

/** The same for what is drawn or exported, or undefined when an administrator keeps accepted hosts out of it. */
export function drawnHosts(store: AiStore): IdentifiedHosts | undefined {
  return store.settings().drawAccepted ? acceptedHosts(store) : undefined;
}
