/**
 * The post-quantum migration plan (#187): for each endpoint, what to do next,
 * by when, and whether traffic recorded today would still matter once a
 * quantum computer can read it. The dates are those of OMB M-26-15 and NIST
 * IR 8547; the grouping by platform needs what only a tool that polls the
 * devices knows, as one upgrade moves every device that runs it.
 */
import { byName, byNumber } from "./order.js";
import type { Database } from "../db/database.js";
import type { AddressHolder } from "../devices/addresses.js";
import { toCsv } from "./csv.js";
import type { CryptoStore, PublicCryptoEndpoint } from "./store.js";

export type StepId = "legacy-off" | "ikev2" | "key-size" | "tls13" | "pq-key-exchange" | "pq-signature" | "classical-off";

/** The steps, in the order to take them. `by` is for a priority system, `rest` for every other; null: now. */
export const PLAN_STEPS: readonly { id: StepId; title: string; by: string | null; rest: string | null; source: string }[] = [
  { id: "legacy-off", title: "Turn off SSL 3.0, TLS 1.0, TLS 1.1, and DTLS 1.0", by: null, rest: null, source: "RFC 8996, RFC 7568" },
  { id: "ikev2", title: "Move from IKEv1 to IKEv2", by: null, rest: null, source: "RFC 9395" },
  { id: "key-size", title: "Replace RSA keys under 2048 bits", by: null, rest: null, source: "NIST SP 800-131A" },
  { id: "tls13", title: "Turn on TLS 1.3", by: "2030-01-02", rest: "2030-01-02", source: "OMB M-26-15, EO 14306" },
  { id: "pq-key-exchange", title: "Turn on ML-KEM key exchange", by: "2030-12-31", rest: "2035-12-31", source: "OMB M-26-15, NIST IR 8547" },
  { id: "pq-signature", title: "Replace certificates and host keys with ML-DSA", by: "2031-12-31", rest: "2035-12-31", source: "OMB M-26-15, NIST IR 8547" },
  { id: "classical-off", title: "Turn off key exchange without ML-KEM", by: "2035-12-31", rest: "2035-12-31", source: "NIST IR 8547" },
];
const STEP = new Map(PLAN_STEPS.map((step) => [step.id, step]));

export type PlanStep = { id: StepId; title: string; detail: string; by: string | null };

export type PlanDevice = { id: number; name: string; vendor: string; model: string; platform: string; osVersion: string; role: string };

/** What a person accepted that a host is which NerdPoll does not poll (#201). It names the item; no step or date goes by it. */
export type PlanIdentity = { vendor: string; product: string; operatingSystem: string; type: string };
/** With what an IP plan calls it (#260), which stands in for a product when nothing else is known. */
export type NamedIdentity = PlanIdentity & { plannedName?: string };

export type PlanItem = {
  endpointId: number;
  networkId: number;
  networkName: string;
  location: string;
  service: string;
  protocol: "TLS" | "DTLS" | "QUIC" | "SSH" | "IKE";
  device: PlanDevice | null;
  /** The port of the device that has the address, or "" for its management address (#253). */
  interface: string;
  /** The devices that all hold the address, when none can be chosen. */
  heldBy: AddressHolder[];
  /** What a person accepted that it is, when no polled device has the address. */
  identified: PlanIdentity | null;
  /** The key of its platform in `platforms`. */
  platform: string;
  priority: boolean;
  /** Why it is a priority: set so, or its data must stay secret past 2030. */
  priorityReason: "" | "set" | "data";
  secretYears: number;
  /** Its key exchange can be broken later, and its data must still be secret then. */
  exposed: boolean;
  /** NerdPoll saw the certificate or host key that identifies it; without one, it cannot say how long the key is. */
  signed: boolean;
  steps: PlanStep[];
};

export type PlanPlatform = {
  key: string;
  /** Hosts that are not polled, by what a person accepted that they are. */
  identified: boolean;
  /** The kind of host, when identified. */
  type: string;
  vendor: string;
  model: string;
  platform: string;
  osVersion: string;
  devices: number;
  endpoints: number;
  done: number;
  priority: number;
  exposed: number;
  steps: { id: StepId; title: string; endpoints: number; by: string | null }[];
  /** Software versions of the same vendor and platform on which NerdPoll has seen post-quantum key exchange. */
  provenOn: string[];
};

export type PlanSettings = {
  networks: { id: number; name: string; priority: boolean; secretYears: number }[];
  devices: { id: number; name: string; networkId: number; networkName: string; priority: boolean | null; secretYears: number | null }[];
};

export type MigrationPlan = {
  quantumYear: number;
  summary: { endpoints: number; done: number; now: number; priority: number; exposed: number };
  milestones: { id: StepId; title: string; source: string; by: string | null; total: number; done: number; priorityTotal: number; priorityDone: number; priorityBy: string | null }[];
  platforms: PlanPlatform[];
  items: PlanItem[];
};

export class PlanStore {
  constructor(private readonly db: Database) {}

  /** A network's setting; one never set is an ordinary system whose data has no set life. */
  setNetwork(id: number, value: { priority: boolean; secretYears: number }): void {
    this.db.run("INSERT INTO crypto_network_plans (network_id, priority, secret_years) VALUES (?, ?, ?) ON CONFLICT (network_id) DO UPDATE SET priority = excluded.priority, secret_years = excluded.secret_years", [
      id,
      value.priority ? 1 : 0,
      value.secretYears,
    ]);
  }

  /** Where a device differs from its network; both null, it does not. */
  setDevice(id: number, value: { priority: boolean | null; secretYears: number | null }): void {
    if (value.priority === null && value.secretYears === null) {
      this.db.run("DELETE FROM crypto_device_plans WHERE device_id = ?", [id]);
      return;
    }
    this.db.run("INSERT INTO crypto_device_plans (device_id, priority, secret_years) VALUES (?, ?, ?) ON CONFLICT (device_id) DO UPDATE SET priority = excluded.priority, secret_years = excluded.secret_years", [
      id,
      value.priority === null ? null : value.priority ? 1 : 0,
      value.secretYears,
    ]);
  }

  settings(networkIds?: ReadonlySet<number>): PlanSettings {
    const networks = this.db
      .all<{ id: number; name: string; priority: number | null; secret_years: number | null }>(
        "SELECT n.id, n.name, p.priority, p.secret_years FROM networks n LEFT JOIN crypto_network_plans p ON p.network_id = n.id WHERE n.kind = 'devices' ORDER BY n.name COLLATE NOCASE",
      )
      .map((row) => ({ id: row.id, name: row.name, priority: row.priority === 1, secretYears: row.secret_years ?? 0 }));
    const devices = this.db
      .all<{ id: number; name: string; network_id: number; network_name: string; priority: number | null; secret_years: number | null }>(
        `SELECT d.id, COALESCE(NULLIF(d.sys_name, ''), NULLIF(d.hostname, ''), d.management_ip) AS name, d.network_id, n.name AS network_name, p.priority, p.secret_years
           FROM crypto_device_plans p JOIN devices d ON d.id = p.device_id JOIN networks n ON n.id = d.network_id ORDER BY name COLLATE NOCASE`,
      )
      .map((row) => ({ id: row.id, name: row.name, networkId: row.network_id, networkName: row.network_name, priority: row.priority === null ? null : row.priority === 1, secretYears: row.secret_years }));
    const wanted = <T>(items: T[], id: (item: T) => number) => (networkIds ? items.filter((item) => networkIds.has(id(item))) : items);
    return { networks: wanted(networks, (item) => item.id), devices: wanted(devices, (item) => item.networkId) };
  }
}

const LEGACY = new Set(["SSLv3", "TLSv1", "TLSv1.1", "DTLSv1"]);
const LABELS: Record<string, string> = { SSLv3: "SSL 3.0", TLSv1: "TLS 1.0", "TLSv1.1": "TLS 1.1", DTLSv1: "DTLS 1.0" };

function step(id: StepId, detail: string, priority: boolean): PlanStep {
  const known = STEP.get(id)!;
  return { id, title: known.title, detail, by: priority ? known.by : known.rest };
}

const classicalKey = (type: string) => !/^(ML-DSA|SLH-DSA)/i.test(type);

/** What one endpoint still has to do, in order. */
function stepsOf(endpoint: PublicCryptoEndpoint, priority: boolean): PlanStep[] {
  const steps: PlanStep[] = [];
  if (endpoint.ike) {
    const v2 = endpoint.ike.versions.includes("IKEv2");
    if (endpoint.ike.versions.includes("IKEv1")) steps.push(step("ikev2", v2 ? "It takes IKEv2 already: turn IKEv1 off" : "It answers IKEv1 alone", priority));
    if (!endpoint.ike.postQuantum) steps.push(step("pq-key-exchange", "Add ML-KEM-768 or ML-KEM-1024 as an additional key exchange (RFC 9370), on both ends of each tunnel", priority));
    return steps;
  }
  if (endpoint.ssh) {
    const small = endpoint.hostKeys.find((key) => key.type === "ssh-rsa" && key.bits !== null && key.bits < 2048);
    if (small) steps.push(step("key-size", `Make a new host key: this RSA key has ${small.bits} bits`, priority));
    if (!endpoint.sshPostQuantum) steps.push(step("pq-key-exchange", "Turn on mlkem768x25519-sha256 (OpenSSH 9.9 or later has it)", priority));
    // The keys it showed, or, when none was read, the kinds it offers.
    const keys = [...new Set(endpoint.hostKeys.length > 0 ? endpoint.hostKeys.map((key) => key.type) : (endpoint.sshAlgorithms?.hostKey ?? []))];
    if (keys.every((type) => !/ml-?dsa|slh/i.test(type))) steps.push(step("pq-signature", `Its host keys are ${keys.join(", ") || "not known: the scan read none"}`, priority));
    const kex = endpoint.sshAlgorithms?.kex.filter((name) => !/^(ext-info|kex-strict)/.test(name)) ?? [];
    if (endpoint.sshPostQuantum && kex.some((name) => !/^(mlkem|sntrup)/.test(name))) steps.push(step("classical-off", "Once every client takes ML-KEM", priority));
    return steps;
  }
  const dtls = endpoint.transport === "udp" && !endpoint.quic;
  const legacy = endpoint.tlsVersions.filter((version) => LEGACY.has(version));
  if (legacy.length > 0) steps.push(step("legacy-off", `It takes ${legacy.map((version) => LABELS[version] ?? version).join(", ")}`, priority));
  const leaf = endpoint.certificate;
  if (leaf?.keyType.startsWith("RSA") && leaf.keyBits !== null && leaf.keyBits < 2048) steps.push(step("key-size", `Its certificate's key has ${leaf.keyBits} bits`, priority));
  const modern = endpoint.tlsVersions.some((version) => version === "TLSv1.3" || version === "DTLSv1.3");
  if (!modern) steps.push(step("tls13", dtls ? "DTLS 1.3 here. ML-KEM works only in 1.3" : "ML-KEM works only in TLS 1.3", priority));
  const postQuantum = endpoint.groups.some((group) => group.postQuantum);
  if (!postQuantum) steps.push(step("pq-key-exchange", "Turn on the group X25519MLKEM768, which browsers and OpenSSL 3.5 use", priority));
  if (!leaf) steps.push(step("pq-signature", "The scan did not see its certificate: check what key it has", priority));
  else if (classicalKey(leaf.keyType)) steps.push(step("pq-signature", `Its certificate's key is ${leaf.keyType}${leaf.keyBits ? ` ${leaf.keyBits}` : ""}`, priority));
  if (postQuantum && (endpoint.groups.some((group) => !group.postQuantum) || endpoint.tlsVersions.length > 1)) steps.push(step("classical-off", "Once every client takes ML-KEM", priority));
  return steps;
}

/** Nothing left but what waits for every client. */
export function isDone(item: PlanItem): boolean {
  return item.steps.every((each) => each.id === "classical-off");
}

/** identified: accepted names of hosts that are not polled, by `networkId address`. */
export type PlanOptions = { quantumYear: number; site?: string; now?: Date; identified?: ReadonlyMap<string, NamedIdentity> };

export function planItems(db: Database, crypto: CryptoStore, settings: PlanSettings, networkIds: ReadonlySet<number>, options: PlanOptions): PlanItem[] {
  const now = options.now ?? new Date();
  const networks = new Map(settings.networks.map((network) => [network.id, network]));
  const own = new Map(settings.devices.map((device) => [device.id, device]));
  const devices = new Map(
    db
      .all<{ id: number; name: string; vendor: string; model: string; platform: string; os_version: string; role: string }>(
        "SELECT id, COALESCE(NULLIF(sys_name, ''), NULLIF(hostname, ''), management_ip) AS name, vendor, model, platform, os_version, role FROM devices",
      )
      .map((row) => [row.id, { id: row.id, name: row.name, vendor: row.vendor, model: row.model, platform: row.platform, osVersion: row.os_version, role: row.role }]),
  );
  const items: PlanItem[] = [];
  for (const endpoint of crypto.endpoints({ site: options.site }, 0, Number.MAX_SAFE_INTEGER).items) {
    if (!networkIds.has(endpoint.networkId) || !(endpoint.tls || endpoint.ssh || endpoint.ike)) continue;
    if (endpoint.ssh && !endpoint.sshAlgorithms) continue;
    const device = endpoint.device ? (devices.get(endpoint.device.id) ?? null) : null;
    const accepted = device ? undefined : options.identified?.get(`${endpoint.networkId} ${endpoint.address}`);
    const identified = accepted ? { vendor: accepted.vendor, product: accepted.product || (accepted.vendor || accepted.operatingSystem ? "" : (accepted.plannedName ?? "")), operatingSystem: accepted.operatingSystem, type: accepted.type } : null;
    const network = networks.get(endpoint.networkId);
    const mine = device ? own.get(device.id) : undefined;
    const set = mine?.priority ?? network?.priority ?? false;
    const secretYears = mine?.secretYears ?? network?.secretYears ?? 0;
    const secretUntil = now.getUTCFullYear() + secretYears;
    // OMB M-26-15 counts data that is still mission-sensitive in 2030 as highly sensitive.
    const byData = secretYears > 0 && secretUntil >= 2030;
    const priority = set || byData;
    const postQuantum = endpoint.ike ? endpoint.ike.postQuantum : endpoint.ssh ? endpoint.sshPostQuantum : endpoint.groups.some((group) => group.postQuantum);
    const host = endpoint.address.includes(":") ? `[${endpoint.address}]` : endpoint.address;
    items.push({
      endpointId: endpoint.id,
      networkId: endpoint.networkId,
      networkName: endpoint.networkName,
      location: `${host}:${endpoint.port}${endpoint.transport === "udp" ? "/udp" : ""}`,
      service: endpoint.service,
      protocol: endpoint.ike ? "IKE" : endpoint.ssh ? "SSH" : endpoint.quic ? "QUIC" : endpoint.transport === "udp" ? "DTLS" : "TLS",
      device,
      interface: endpoint.device?.interface ?? "",
      heldBy: endpoint.heldBy,
      identified,
      platform: platformKey(device, identified),
      priority,
      priorityReason: set ? "set" : byData ? "data" : "",
      secretYears,
      exposed: !postQuantum && secretYears > 0 && secretUntil >= options.quantumYear,
      signed: endpoint.certificate !== null || endpoint.hostKeys.length > 0,
      steps: stepsOf(endpoint, priority),
    });
  }
  return items.sort(order);
}

/** Exposed first, then priority systems, then what is due first. */
function order(a: PlanItem, b: PlanItem): number {
  const due = (item: PlanItem) => (isDone(item) ? "9999" : (item.steps[0]?.by ?? "0000"));
  return (
    Number(isDone(a)) - Number(isDone(b)) ||
    Number(b.exposed) - Number(a.exposed) ||
    Number(b.priority) - Number(a.priority) ||
    byName(due(a), due(b)) ||
    b.steps.length - a.steps.length ||
    byName(a.networkName, b.networkName) ||
    byNumber(a.location, b.location)
  );
}

/** What no polled device runs, as one platform. */
export const UNKNOWN_PLATFORM = "unknown";

/** Hosts identified as the same thing are one platform of their own, never mixed with polled devices. */
function platformKey(device: PlanDevice | null, identified: PlanIdentity | null): string {
  if (identified) return ["identified", identified.vendor, identified.product, identified.operatingSystem, identified.type].join("|").toLowerCase();
  return device ? [device.vendor, device.model, device.osVersion].map((part) => part.trim()).join("|") : UNKNOWN_PLATFORM;
}

export function buildPlan(db: Database, crypto: CryptoStore, plans: PlanStore, networkIds: ReadonlySet<number>, options: PlanOptions): MigrationPlan {
  const items = planItems(db, crypto, plans.settings(), networkIds, options);
  const applies: Record<StepId, (item: PlanItem) => boolean> = {
    "legacy-off": (item) => item.protocol === "TLS" || item.protocol === "DTLS",
    ikev2: (item) => item.protocol === "IKE",
    "key-size": (item) => item.signed,
    tls13: (item) => item.protocol === "TLS" || item.protocol === "DTLS",
    "pq-key-exchange": () => true,
    "pq-signature": (item) => item.protocol !== "IKE",
    "classical-off": () => true,
  };
  const has = (item: PlanItem, id: StepId) => item.steps.some((each) => each.id === id);
  const milestones = PLAN_STEPS.map((each) => {
    const mine = items.filter(applies[each.id]);
    // Turning the classical groups off comes after ML-KEM: an endpoint without it has that to do too.
    const open = (item: PlanItem) => has(item, each.id) || (each.id === "classical-off" && has(item, "pq-key-exchange"));
    const first = mine.filter((item) => item.priority);
    return {
      id: each.id,
      title: each.title,
      source: each.source,
      by: each.rest,
      priorityBy: each.by,
      total: mine.length,
      done: mine.filter((item) => !open(item)).length,
      priorityTotal: first.length,
      priorityDone: first.filter((item) => !open(item)).length,
    };
  });
  return {
    quantumYear: options.quantumYear,
    summary: {
      endpoints: items.length,
      done: items.filter(isDone).length,
      now: items.filter((item) => item.steps.some((each) => each.by === null)).length,
      priority: items.filter((item) => item.priority).length,
      exposed: items.filter((item) => item.exposed).length,
    },
    milestones,
    platforms: platformsOf(items),
    items,
  };
}

function platformsOf(items: PlanItem[]): PlanPlatform[] {
  // The same maker, platform, and protocol: SSH that takes ML-KEM says nothing of the web server beside it.
  const family = (device: PlanDevice, protocol: string) => `${device.vendor}|${device.platform}|${protocol}`;
  const proven = new Map<string, Set<string>>();
  for (const item of items) {
    if (!item.device?.osVersion || item.steps.some((each) => each.id === "pq-key-exchange")) continue;
    const key = family(item.device, item.protocol);
    proven.set(key, (proven.get(key) ?? new Set()).add(item.device.osVersion));
  }
  const groups = new Map<string, PlanItem[]>();
  for (const item of items) {
    const group = groups.get(item.platform);
    if (group) group.push(item);
    else groups.set(item.platform, [item]);
  }
  return [...groups.entries()]
    .map(([key, mine]) => {
      const { device, identified } = mine[0]!;
      return {
        key,
        identified: identified !== null,
        type: identified?.type ?? "",
        vendor: device?.vendor ?? identified?.vendor ?? "",
        model: device?.model ?? identified?.product ?? "",
        platform: device?.platform ?? identified?.operatingSystem ?? "",
        osVersion: device?.osVersion ?? "",
        devices: new Set(mine.map((item) => item.device?.id ?? item.location.replace(/:\d+(\/udp)?$/, ""))).size,
        endpoints: mine.length,
        done: mine.filter(isDone).length,
        priority: mine.filter((item) => item.priority).length,
        exposed: mine.filter((item) => item.exposed).length,
        steps: PLAN_STEPS.flatMap((each) => {
          const open = mine.flatMap((item) => item.steps.filter((one) => one.id === each.id));
          const dates = open.map((one) => one.by ?? "");
          return open.length > 0 ? [{ id: each.id, title: each.title, endpoints: open.length, by: dates.sort()[0] || null }] : [];
        }),
        provenOn: device
          ? [...new Set(mine.filter((item) => item.steps.some((each) => each.id === "pq-key-exchange")).flatMap((item) => [...(proven.get(family(device, item.protocol)) ?? [])]))].filter((version) => version !== device.osVersion).sort((a, b) => byNumber(a, b))
          : [],
      };
    })
    .sort((a, b) => b.exposed - a.exposed || b.priority - a.priority || b.endpoints - b.done - (a.endpoints - a.done) || byName(a.key, b.key));
}

/** What agrees the keys and what proves the server, with their sizes, as OMB M-23-02 asks for each system. */
function cryptography(endpoint: PublicCryptoEndpoint): { exchange: string; signature: string; keyLength: string } {
  if (endpoint.ike) return { exchange: [...new Set([...endpoint.ike.accepted.ke, ...endpoint.ike.accepted.addke, ...(endpoint.ike.v1?.chosen ? [endpoint.ike.v1.chosen.group] : [])])].join(" "), signature: "", keyLength: "" };
  if (endpoint.ssh) {
    return {
      exchange: (endpoint.sshAlgorithms?.kex ?? []).filter((name) => !/^(ext-info|kex-strict)/.test(name)).join(" "),
      signature: endpoint.hostKeys.map((key) => key.type).join(" "),
      keyLength: endpoint.hostKeys.map((key) => (key.bits ? String(key.bits) : "")).filter(Boolean).join(" "),
    };
  }
  const rsaTransport = endpoint.suites.some((suite) => suite.standardName.startsWith("TLS_RSA_"));
  const leaf = endpoint.certificate;
  return {
    exchange: [...endpoint.groups.map((group) => group.name), ...(rsaTransport ? ["RSA key transport"] : [])].join(" "),
    signature: leaf ? [leaf.keyType, leaf.keyCurve].filter(Boolean).join(" ") : "",
    keyLength: leaf?.keyBits ? String(leaf.keyBits) : "",
  };
}

const CSV_HEADER = [
  "Network", "Address", "Service", "Protocol", "Device", "Vendor", "Model", "Operating system", "Operating system version",
  "Key exchange", "Authentication", "Key length", "Priority system", "Data secret for (years)", "Exposed to later decryption", "Next step", "Due", "All steps", "Services provided", "Identified as (not polled)", "Device interface", "Held by",
];

/** The plan as CSV, with the fields of OMB M-23-02's inventory that NerdPoll knows. */
export function planCsv(items: PlanItem[], endpoint: (id: number) => PublicCryptoEndpoint | undefined): string {
  return toCsv(
    CSV_HEADER,
    items.map((item) => {
      const found = endpoint(item.endpointId);
      const crypto = found ? cryptography(found) : { exchange: "", signature: "", keyLength: "" };
      const next = item.steps[0];
      return [
        item.networkName, item.location, item.service, item.protocol, item.device?.name ?? "", item.device?.vendor ?? "", item.device?.model ?? "", item.device?.platform ?? "", item.device?.osVersion ?? "",
        crypto.exchange, crypto.signature, crypto.keyLength, item.priority ? "yes" : "no", item.secretYears || "", item.exposed ? "yes" : "no",
        next?.title ?? "", next ? (next.by ?? "now") : "", item.steps.map((each) => `${each.title} (${each.by ?? "now"})`).join("; "),
        crypto.signature ? "key exchange, encrypted connection, digital signature" : "key exchange, encrypted connection",
        item.identified ? [item.identified.vendor, item.identified.product, item.identified.operatingSystem].filter(Boolean).join(" ") || item.identified.type : "",
        item.interface, item.heldBy.map((device) => device.name).join(" | "),
      ];
    }),
  );
}
