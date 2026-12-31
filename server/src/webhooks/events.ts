/**
 * Webhook events (#42): what NerdPoll tells an endpoint, and how a scan's
 * change events (#36) become them. An event holds text, a device's name and
 * address, and short before and after values: never a credential, a
 * community, or a host key.
 */
import type { NerdgramLink } from "../consumers/store.js";
import { describeChange, statusText, type ChangeEvent, type ChangeKind } from "../devices/changes.js";

export const WEBHOOK_EVENTS = [
  "device.new",
  "device.unreachable",
  "device.back",
  "device.stale",
  "device.removed",
  "device.no_access",
  "link.lost",
  "peer.down",
  "peer.up",
  "redundancy.changed",
  "os.changed",
  "serial.changed",
  "hardware.changed",
  "config.changed",
  "config.rule_broken",
  "host_key.changed",
  "scan.failed",
  "sync.failed",
  "feed.failed",
  "netbox.failed",
  "cloud.failing",
  "crypto.certificate_expiring",
  "crypto.drift",
  "cabling.differs",
  "ipplan.differs",
  "node.offline",
  "node.back",
  "cluster.master_changed",
] as const;

export type WebhookEventName = (typeof WEBHOOK_EVENTS)[number];

/**
 * The events that link to NerdGram (#138): each lists the diagrams NerdGram holds of its network, from each
 * connection, in `nerdgram` (an empty list when none). sync.failed lists the diagram that failed, if NerdGram held it.
 */
export const NERDGRAM_LINKED_EVENTS: ReadonlySet<WebhookEventName | "test"> = new Set([
  "device.new",
  "device.unreachable",
  "device.back",
  "device.stale",
  "device.removed",
  "device.no_access",
  "link.lost",
  "peer.down",
  "peer.up",
  "redundancy.changed",
  "os.changed",
  "serial.changed",
  "hardware.changed",
  "config.changed",
  "config.rule_broken",
  "host_key.changed",
  "scan.failed",
  "sync.failed",
  "test",
]);

/** The most NerdGram links a Slack message or Teams card shows under its events. */
export const NERDGRAM_LINKS_SHOWN = 5;

/** One thing that happened. `text` reads on its own: `core1.example.com: status up → unreachable`. */
export type WebhookEvent = {
  event: WebhookEventName | "test";
  text: string;
  device?: { id: number | null; name: string; address: string };
  subject?: string;
  before?: string;
  after?: string;
  /** The diagrams NerdGram holds that draw it (#138), for the events in NERDGRAM_LINKED_EVENTS. */
  nerdgram?: NerdgramLink[];
  /** Every device it is about, when there are more than `device`: a link's two ends, or all that send a certificate. Tells which sites it is at (#272); never sent. */
  deviceIds?: number[];
};

/** Events from one source at one time: a scan, a NerdGram or NetBox sync, a feed delivery, the cluster, or a test. */
export type WebhookBatch = {
  network: { id: number; name: string } | null;
  run: { id: number; status: string } | null;
  events: WebhookEvent[];
};

/** The most events one delivery lists; the rest are counted. */
export const EVENTS_PER_DELIVERY = 50;

const NOUNS: Record<WebhookEventName | "test", [string, string]> = {
  "device.new": ["new device", "new devices"],
  "device.unreachable": ["device unreachable", "devices unreachable"],
  "device.back": ["device back", "devices back"],
  "device.stale": ["device stale", "devices stale"],
  "device.removed": ["device removed", "devices removed"],
  "device.no_access": ["device without management access", "devices without management access"],
  "link.lost": ["link lost", "links lost"],
  "peer.down": ["routing peer down", "routing peers down"],
  "peer.up": ["routing peer up again", "routing peers up again"],
  "redundancy.changed": ["redundancy role changed", "redundancy roles changed"],
  "os.changed": ["OS version changed", "OS versions changed"],
  "serial.changed": ["serial number changed", "serial numbers changed"],
  "hardware.changed": ["hardware change", "hardware changes"],
  "config.changed": ["configuration changed", "configurations changed"],
  "config.rule_broken": ["configuration rule broken", "configuration rules broken"],
  "host_key.changed": ["SSH host key changed", "SSH host keys changed"],
  "scan.failed": ["scan failed", "scans failed"],
  "sync.failed": ["NerdGram sync failed", "NerdGram syncs failed"],
  "feed.failed": ["feed delivery failed", "feed deliveries failed"],
  "netbox.failed": ["NetBox sync failed", "NetBox syncs failed"],
  "cloud.failing": ["cloud read failing", "cloud reads failing"],
  "crypto.certificate_expiring": ["certificate expiring", "certificates expiring"],
  "crypto.drift": ["cryptography drift", "cryptography drifts"],
  "cabling.differs": ["cabling difference", "cabling differences"],
  "ipplan.differs": ["IP plan difference", "IP plan differences"],
  "node.offline": ["node offline", "nodes offline"],
  "node.back": ["node back", "nodes back"],
  "cluster.master_changed": ["new master", "new masters"],
  test: ["test event", "test events"],
};

/** `2 devices unreachable, 1 link lost`, in the order of WEBHOOK_EVENTS. */
export function summarizeEvents(events: { event: WebhookEventName | "test" }[]): string {
  const counts = new Map<string, number>();
  for (const item of events) counts.set(item.event, (counts.get(item.event) ?? 0) + 1);
  return (["test", ...WEBHOOK_EVENTS] as const)
    .filter((name) => (counts.get(name) ?? 0) > 0)
    .map((name) => {
      const n = counts.get(name)!;
      return `${n} ${NOUNS[name][n === 1 ? 0 : 1]}`;
    })
    .join(", ");
}

/**
 * The webhook events each kind of change can be (#263), or null for none on purpose. Every kind is here: a new one does
 * not compile without its line, and docs/webhooks.md lists the ones with none.
 */
export const CHANGE_WEBHOOKS: Record<ChangeKind, readonly WebhookEventName[] | null> = {
  device_found: ["device.new"],
  device_moved: null,
  device_removed: ["device.removed"],
  device_status: ["device.unreachable", "device.back", "device.no_access"],
  device_stale: ["device.stale"],
  device_seen_again: null,
  os_changed: ["os.changed"],
  serial_changed: ["serial.changed"],
  // The scan sends host_key.changed itself, at every scan that meets the other key.
  host_key_changed: null,
  component_added: ["hardware.changed"],
  component_removed: ["hardware.changed"],
  component_replaced: ["hardware.changed"],
  config_changed: ["config.changed"],
  // On an access switch, these would be a message for every laptop.
  interface_added: null,
  interface_removed: null,
  interface_status: null,
  interface_addresses: null,
  link_gained: null,
  link_lost: ["link.lost"],
  hybrid_link_gained: null,
  hybrid_link_lost: ["link.lost"],
  peer_up: ["peer.up"],
  peer_down: ["peer.down"],
  redundancy_changed: ["redundancy.changed"],
  spanning_tree_changed: null,
  // A crypto scan sends crypto.drift for what got worse.
  crypto_endpoint_new: null,
  crypto_endpoint_gone: null,
  crypto_certificate_changed: null,
  // The check sends cabling.differs and ipplan.differs itself.
  cabling_differs: null,
  cabling_cleared: null,
  ipplan_differs: null,
  ipplan_cleared: null,
};

/** What a scan's changes say of each other: devices that did not answer it as before, and peers that were down before. */
type ScanFacts = { lost: Set<number>; peerWasDown: (change: ChangeEvent) => boolean };

/** The webhook event a change is, if any. */
function eventFor(change: ChangeEvent, facts: ScanFacts): WebhookEventName | null {
  switch (change.kind) {
    case "device_status":
      if (change.after === "unreachable") return "device.unreachable";
      if (change.before === "unreachable") return "device.back";
      return change.before === "up" && change.after === statusText("reachable") ? "device.no_access" : null;
    case "peer_down":
      // The device's own event says it: each of its sessions would only repeat it.
      return change.deviceId !== null && facts.lost.has(change.deviceId) ? null : "peer.down";
    case "peer_up":
      // A session NerdPoll sees for the first time is no return.
      return change.before === "down" || facts.peerWasDown(change) ? "peer.up" : null;
    default:
      return CHANGE_WEBHOOKS[change.kind]?.[0] ?? null;
  }
}

/** The webhook events among a scan's changes. `address` gives a device's management address; `peerWasDown` whether a session last went down before this scan. */
export function eventsFromChanges(changes: ChangeEvent[], address: (deviceId: number) => string, peerWasDown: ScanFacts["peerWasDown"] = () => false): WebhookEvent[] {
  const lost = new Set(changes.flatMap((change) => (change.kind === "device_status" && change.after !== "up" && change.deviceId !== null ? [change.deviceId] : [])));
  const out: WebhookEvent[] = [];
  for (const change of changes) {
    const event = eventFor(change, { lost, peerWasDown });
    if (!event) continue;
    out.push({
      event,
      text: `${change.deviceName ? `${change.deviceName}: ` : ""}${describeChange(change)}`,
      device: { id: change.deviceId, name: change.deviceName, address: change.deviceId === null ? "" : address(change.deviceId) },
      ...(change.subject ? { subject: change.subject } : {}),
      before: change.before,
      after: change.after,
      ...(change.otherDeviceId !== null && change.deviceId !== null ? { deviceIds: [change.deviceId, change.otherDeviceId] } : {}),
    });
  }
  return out;
}
