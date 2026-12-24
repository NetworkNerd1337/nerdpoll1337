/**
 * Webhook events (#42): what NerdPoll tells an endpoint, and how a scan's
 * change events (#36) become them. An event holds text, a device's name and
 * address, and short before and after values: never a credential, a
 * community, or a host key.
 */
import type { NerdgramLink } from "../consumers/store.js";
import { describeChange, type ChangeEvent } from "../devices/changes.js";

export const WEBHOOK_EVENTS = [
  "device.new",
  "device.unreachable",
  "device.back",
  "device.stale",
  "device.removed",
  "link.lost",
  "config.changed",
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
  "link.lost",
  "config.changed",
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
  "link.lost": ["link lost", "links lost"],
  "config.changed": ["configuration changed", "configurations changed"],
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

/** The webhook event a change is, if any. */
function eventFor(change: ChangeEvent): WebhookEventName | null {
  switch (change.kind) {
    case "device_found":
      return "device.new";
    case "device_status":
      if (change.after === "unreachable") return "device.unreachable";
      if (change.before === "unreachable") return "device.back";
      return null;
    case "device_stale":
      return "device.stale";
    case "device_removed":
      return "device.removed";
    case "link_lost":
    case "hybrid_link_lost":
      return "link.lost";
    case "config_changed":
      return "config.changed";
    default:
      return null;
  }
}

/** The webhook events among a scan's changes. `address` gives a device's management address. */
export function eventsFromChanges(changes: ChangeEvent[], address: (deviceId: number) => string): WebhookEvent[] {
  const out: WebhookEvent[] = [];
  for (const change of changes) {
    const event = eventFor(change);
    if (!event) continue;
    out.push({
      event,
      text: `${change.deviceName ? `${change.deviceName}: ` : ""}${describeChange(change)}`,
      device: { id: change.deviceId, name: change.deviceName, address: change.deviceId === null ? "" : address(change.deviceId) },
      ...(change.subject ? { subject: change.subject } : {}),
      before: change.before,
      after: change.after,
    });
  }
  return out;
}
