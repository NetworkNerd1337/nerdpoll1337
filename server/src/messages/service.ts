import { createSocket, type Socket } from "node:dgram";
import { isIP } from "node:net";
import type { Database } from "../db/database.js";
import type { DiscoveryService } from "../discovery/service.js";
import { canonicalIp } from "../discovery/ip.js";
import { errorSummary } from "../http.js";
import { logger } from "../logger.js";
import type { SettingsStore } from "../settings/store.js";
import { readSyslog, readTrap, type MessageTopic } from "./read.js";

/**
 * SNMP traps and syslog as a reason to read a device again (#309). A message names a device by the address it came from
 * and, by read.ts, a kind of change. NerdPoll waits a moment, joins what else the device says, and starts a scan of that
 * device alone. Nothing of a message is stored.
 */
export type MessageProtocol = "trap" | "syslog";
const PROTOCOLS: MessageProtocol[] = ["trap", "syslog"];

/** rescan: NerdPoll reads the device again. ignored: it says nothing NerdPoll reads. unknown: no device of a network that asks for this. dropped: too many at once. */
export type MessageResult = "rescan" | "ignored" | "unknown" | "dropped";
export const MESSAGE_RESULTS: MessageResult[] = ["rescan", "ignored", "unknown", "dropped"];

export type MessageStatus = {
  /** off, open, or failed with the reason. A port of 0 is off. */
  listeners: Record<MessageProtocol, { state: "off" | "open" | "failed"; port: number; error: string }>;
  /** Since NerdPoll started. */
  counts: Record<MessageProtocol, Record<MessageResult, number>>;
  /** Scans started because of messages, since NerdPoll started. */
  scans: number;
  /** The last address of no device that is read again, to find out why a device's messages do nothing. For administrators. */
  lastUnknown: string;
};

export type MessageTimings = {
  /** How long NerdPoll waits for more messages before it reads the device. */
  settleMs: number;
  /** How long a minute of the setting is. Tests shorten it. */
  minuteMs: number;
};
const TIMINGS: MessageTimings = { settleMs: 15_000, minuteMs: 60_000 };

/** Messages looked at in one second. More are counted and dropped, so a flood costs next to nothing. */
const PER_SECOND = 1000;

type Pending = { networkId: number; dueAt: number; topics: Set<MessageTopic> };

export type MessageDeps = {
  db: Database;
  settings: Pick<SettingsStore, "get">;
  discovery: Pick<DiscoveryService, "requestDevices">;
  /** Whether this node is the one in charge: only it scans. */
  inCharge: () => boolean;
  /** Whether a scan or a crypto scan of the network is queued or running. */
  busy: (networkId: number) => boolean;
  /** The address the ports are bound to; every address of the machine when unset. */
  host: string | undefined;
  timings?: MessageTimings;
};

export class DeviceMessages {
  readonly #open = new Map<MessageProtocol, { socket: Socket; port: number }>();
  readonly #failed = new Map<MessageProtocol, { port: number; error: string }>();
  readonly #pending = new Map<number, Pending>();
  /** When each device was last read because of a message. */
  readonly #read = new Map<number, number>();
  readonly #counts: MessageStatus["counts"] = { trap: { rescan: 0, ignored: 0, unknown: 0, dropped: 0 }, syslog: { rescan: 0, ignored: 0, unknown: 0, dropped: 0 } };
  readonly #timings: MessageTimings;
  #scans = 0;
  #lastUnknown = "";
  #second = { at: 0, count: 0 };
  #timer: NodeJS.Timeout | undefined;
  #stopped = false;
  #syncing: Promise<void> = Promise.resolve();

  constructor(private readonly deps: MessageDeps) {
    this.#timings = deps.timings ?? TIMINGS;
  }

  /** Open or close the ports as the settings and this node's role ask. A port that could not be opened is tried again. */
  sync(): Promise<void> {
    this.#syncing = this.#syncing.then(() => this.#sync()).catch((error) => logger.warn("Listening for device messages could not be changed", { error: errorSummary(error) }));
    return this.#syncing;
  }

  async #sync(): Promise<void> {
    const settings = this.deps.settings.get();
    const on = settings.deviceMessages && this.deps.inCharge() && !this.#stopped;
    const wanted: Record<MessageProtocol, number> = { trap: on ? settings.trapPort : 0, syslog: on ? settings.syslogPort : 0 };
    if (!on) {
      this.#pending.clear();
      clearTimeout(this.#timer);
      this.#timer = undefined;
    }
    for (const protocol of PROTOCOLS) {
      const open = this.#open.get(protocol);
      if (open && open.port !== wanted[protocol]) {
        this.#open.delete(protocol);
        await new Promise<void>((resolve) => open.socket.close(() => resolve()));
        logger.info("Stopped listening for device messages", { protocol, port: open.port });
      }
    }
    for (const protocol of PROTOCOLS) {
      const port = wanted[protocol];
      const before = this.#failed.get(protocol);
      this.#failed.delete(protocol);
      if (port === 0 || this.#open.has(protocol)) continue;
      try {
        this.#open.set(protocol, { socket: await this.#listen(protocol, port), port });
        logger.info("Listening for device messages", { protocol, port });
      } catch (error) {
        const reason = errorSummary(error);
        this.#failed.set(protocol, { port, error: reason });
        if (before?.port !== port || before.error !== reason) logger.warn("Cannot listen for device messages", { protocol, port, error: reason });
      }
    }
  }

  async #listen(protocol: MessageProtocol, port: number): Promise<Socket> {
    const { host } = this.deps;
    const bind = (type: "udp4" | "udp6") =>
      new Promise<Socket>((resolve, reject) => {
        const socket = createSocket({ type, reuseAddr: false });
        socket.once("error", (error) => {
          socket.close();
          reject(error);
        });
        socket.bind({ port, ...(host ? { address: host } : {}) }, () => {
          socket.removeAllListeners("error");
          // An error of a socket that is open is about one datagram.
          socket.on("error", (error) => logger.warn("A device message could not be received", { protocol, error: errorSummary(error) }));
          socket.on("message", (data, from) => this.receive(protocol, from.address, data));
          resolve(socket);
        });
      });
    if (host) return bind(isIP(host) === 6 ? "udp6" : "udp4");
    try {
      // Takes IPv4 as well.
      return await bind("udp6");
    } catch (error) {
      // A machine with IPv6 turned off.
      if (["EAFNOSUPPORT", "EADDRNOTAVAIL", "EINVAL"].includes((error as NodeJS.ErrnoException).code ?? "")) return bind("udp4");
      throw error;
    }
  }

  /** One datagram, from the address it came from. */
  receive(protocol: MessageProtocol, from: string, data: Buffer): MessageResult {
    const result = this.#take(protocol, from, data);
    this.#counts[protocol][result] += 1;
    return result;
  }

  #take(protocol: MessageProtocol, from: string, data: Buffer): MessageResult {
    const now = Date.now();
    if (now - this.#second.at >= 1000 || now < this.#second.at) this.#second = { at: now, count: 0 };
    this.#second.count += 1;
    if (this.#second.count > PER_SECOND) return "dropped";
    const address = canonicalIp(from.replace(/^::ffff:(?=\d+\.)/i, "").replace(/%.*$/, ""));
    const device = this.#deviceAt(address);
    if (!device) {
      this.#lastUnknown = address;
      return "unknown";
    }
    const topic = protocol === "trap" ? readTrap(data) : readSyslog(data);
    if (!topic) return "ignored";
    const pending = this.#pending.get(device.id);
    if (pending) pending.topics.add(topic);
    else {
      const every = this.deps.settings.get().messageRescanMinutes * this.#timings.minuteMs;
      const again = (this.#read.get(device.id) ?? -Infinity) + every;
      this.#pending.set(device.id, { networkId: device.network_id, dueAt: Math.max(now + this.#timings.settleMs, again), topics: new Set([topic]) });
      this.#plan();
    }
    return "rescan";
  }

  /**
   * The one device with an address, in the networks that ask for this: by its management address, else by an interface's,
   * since a device often sends from another one. None when several have it.
   */
  #deviceAt(address: string): { id: number; network_id: number } | null {
    const WANTED = "JOIN networks n ON n.id = d.network_id AND n.rescan_on_messages = 1 AND n.kind = 'devices'";
    const managed = this.deps.db.all<{ id: number; network_id: number }>(`SELECT d.id, d.network_id FROM devices d ${WANTED} WHERE d.management_ip = ? LIMIT 2`, [address]);
    if (managed.length > 0) return managed.length === 1 ? managed[0]! : null;
    const held = this.deps.db.all<{ id: number; network_id: number }>(
      `SELECT DISTINCT d.id, d.network_id FROM device_addresses a JOIN devices d ON d.id = a.device_id ${WANTED} WHERE a.address = ? AND a.local = 0 LIMIT 2`,
      [address],
    );
    return held.length === 1 ? held[0]! : null;
  }

  #plan(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.#pending.size === 0 || this.#stopped) return;
    const next = Math.min(...[...this.#pending.values()].map((item) => item.dueAt));
    this.#timer = setTimeout(() => this.#start(), Math.max(20, next - Date.now()));
    this.#timer.unref();
  }

  /** Start the scans that are due, one for each network with all its devices that wait. */
  #start(): void {
    try {
      const now = Date.now();
      const due = new Map<number, [number, Pending][]>();
      for (const [id, item] of this.#pending) if (item.dueAt <= now) due.set(item.networkId, [...(due.get(item.networkId) ?? []), [id, item]]);
      for (const [networkId, items] of due) {
        // The scan under way may have read the device before it changed: its turn comes after.
        if (this.deps.busy(networkId)) {
          for (const [, item] of items) item.dueAt = now + this.#timings.settleMs;
          continue;
        }
        for (const [id] of items) {
          this.#pending.delete(id);
          this.#read.set(id, now);
        }
        // Turned off for the network while they waited.
        if (this.deps.db.get<{ rescan_on_messages: number }>("SELECT rescan_on_messages FROM networks WHERE id = ?", [networkId])?.rescan_on_messages !== 1) continue;
        const topics = [...new Set(items.flatMap(([, item]) => [...item.topics]))].sort();
        const run = this.deps.discovery.requestDevices(networkId, items.map(([id]) => id), topics.join(", "));
        if (!run) continue;
        this.#scans += 1;
        logger.info("Reading devices again after a message", { runId: run.id, devices: items.length });
      }
    } catch (error) {
      logger.error("Device messages could not start a scan", { error: errorSummary(error) });
      this.#pending.clear();
    }
    this.#plan();
  }

  status(): MessageStatus {
    const { deviceMessages, trapPort, syslogPort } = this.deps.settings.get();
    const of = (protocol: MessageProtocol, port: number) => {
      const failed = this.#failed.get(protocol);
      return { state: this.#open.has(protocol) ? ("open" as const) : failed && deviceMessages ? ("failed" as const) : ("off" as const), port, error: failed && deviceMessages ? failed.error : "" };
    };
    return { listeners: { trap: of("trap", trapPort), syslog: of("syslog", syslogPort) }, counts: structuredClone(this.#counts), scans: this.#scans, lastUnknown: this.#lastUnknown };
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    await this.sync();
  }
}
