/**
 * The part of a crypto scan that touches the network (#164): it reads one port
 * of one address for a job and answers with what it found. The master decides
 * what is scanned, and stores, compares, and logs; a job runs on the master
 * itself or on a slave that polls the network, so jobs and answers are plain
 * JSON, with certificates in base64.
 *
 * The scan's rate is a total for the network, so each job carries its node's
 * share of it, and one pacer on the node holds every job of the scan to that.
 */
import type { Stop } from "../discovery/poller.js";
import { inventoryDtls, type DtlsInventory } from "./dtls.js";
import { inventoryIke, type IkeInventory } from "./ike.js";
import { ConnectionPacer } from "./limiter.js";
import type { CryptoPort, UdpPort } from "./ports.js";
import type { CryptoProbe } from "./probe.js";
import { inventoryQuic, type QuicInventory } from "./quic.js";
import { inventorySsh, type SshFound } from "./ssh.js";
import { STARTTLS_PORTS } from "./starttls.js";
import { inventoryTls, type TlsInventory } from "./tls.js";

/** Ports where SSH is expected: NerdPoll reads SSH there first, and tries TLS only when the port is not SSH. */
const SSH_FIRST = new Set([22, 830, 2222]);

export type CryptoEntry = (CryptoPort & { transport: "tcp" }) | (UdpPort & { transport: "udp" });

export type CryptoJob = {
  kind: "crypto";
  /** The scan it is for: its jobs on one node share one pacer. */
  scanId: number;
  address: string;
  servername?: string;
  entry: CryptoEntry;
  timeoutMs: number;
  /** This node's share of the network's new connections a second. */
  perSecond: number;
};

/** An inventory as JSON carries it. */
type Wire<T extends { chain: Buffer[] }> = Omit<T, "chain"> & { chain: string[] };

type WireFound =
  /** An open TCP port: what TLS and SSH said. `extra` counts the connections that showed it is neither. */
  | { kind: "tcp"; tls: Wire<TlsInventory> | null; ssh: SshFound | null; extra: number }
  | ({ kind: "ike" } & IkeInventory)
  | ({ kind: "dtls" } & Omit<DtlsInventory, "found"> & { found: Wire<TlsInventory> | null })
  | ({ kind: "quic" } & Omit<QuicInventory, "found"> & { found: Wire<TlsInventory> | null });

export type CryptoAnswer = {
  /** New TCP connections, and UDP datagrams, that took a slot of the rate. */
  connections: number;
  datagrams: number;
  /** Null for a TCP port that is not open, or when the scan was stopped before the port was read. */
  found: WireFound | null;
};

export type CryptoFound =
  | { kind: "tcp"; tls: TlsInventory | null; ssh: SshFound | null; extra: number }
  | ({ kind: "ike" } & IkeInventory)
  | ({ kind: "dtls" } & DtlsInventory)
  | ({ kind: "quic" } & QuicInventory);

const pack = (found: TlsInventory): Wire<TlsInventory> => ({ ...found, chain: found.chain.map((der) => der.toString("base64")) });
const unpack = (found: Wire<TlsInventory>): TlsInventory => ({ ...found, chain: found.chain.map((der) => Buffer.from(der, "base64")) });

/** What a job found, as the collector made it. */
export function cryptoFound(answer: CryptoAnswer): CryptoFound | null {
  const { found } = answer;
  if (found?.kind === "tcp") return { ...found, tls: found.tls ? unpack(found.tls) : null };
  if (found?.kind === "dtls" || found?.kind === "quic") return { ...found, found: found.found ? unpack(found.found) : null };
  return found;
}

export class CryptoReader {
  #scanId = 0;
  #pacer = new ConnectionPacer(1);

  constructor(private readonly probe: CryptoProbe) {}

  async run(job: CryptoJob, stop: Stop): Promise<CryptoAnswer> {
    // One crypto scan runs at a time: a new one starts with a pacer of its own.
    if (job.scanId !== this.#scanId) {
      this.#scanId = job.scanId;
      this.#pacer = new ConnectionPacer(job.perSecond);
    }
    const pacer = this.#pacer;
    // The share changes when a node comes or goes.
    pacer.perSecond = job.perSecond;
    let taken = 0;
    const take = async () => {
      const ok = await pacer.take(() => stop.stopped);
      if (ok) taken += 1;
      return ok;
    };
    if (job.entry.transport === "udp") {
      // A datagram takes the pacer as a connection does: UDP has no connection, so the limits count packets.
      const found = await this.#udp(job, job.entry, take);
      return { connections: 0, datagrams: taken, found };
    }
    const found = await this.#tcp(job, take, stop);
    return { connections: taken, datagrams: 0, found };
  }

  async #tcp(job: CryptoJob, take: () => Promise<boolean>, stop: Stop): Promise<WireFound | null> {
    const { probe } = this;
    const { address, servername, timeoutMs } = job;
    const { port } = job.entry;
    if (!(await take())) return null;
    const answer = await probe.tcp(address, port, timeoutMs);
    if (answer !== "open" || stop.stopped) return null;
    // A STARTTLS port: upgrade as its protocol does. What answers there in another protocol is read as on any port.
    let tls: TlsInventory | null = null;
    let extra = 0;
    const protocol = STARTTLS_PORTS[port];
    if (protocol) {
      const upgraded = await inventoryTls(probe, address, port, { servername, starttls: protocol, timeoutMs, take });
      if (upgraded.starttls?.status === "notService" || (!upgraded.starttls && !upgraded.tls)) extra += upgraded.handshakes;
      else tls = upgraded;
      if (stop.stopped && !tls) return null;
    }
    // SSH speaks first: on its own ports read it first; elsewhere, only when the port turns out not to be TLS.
    let ssh: SshFound | null = null;
    if (!tls && SSH_FIRST.has(port)) {
      if (!(await take())) return null;
      ssh = await inventorySsh(probe, address, port, { timeoutMs, take });
    }
    if (!tls && !ssh?.ssh) tls = await inventoryTls(probe, address, port, { servername, timeoutMs, take });
    if (tls && !tls.tls && !tls.starttls && tls.note === "Not TLS" && !ssh && !stop.stopped && (await take())) {
      ssh = await inventorySsh(probe, address, port, { timeoutMs, take });
    }
    if (stop.stopped && !tls?.tls && !ssh?.ssh) return null;
    return { kind: "tcp", tls: tls ? pack(tls) : null, ssh, extra };
  }

  /** One UDP port (#93): IKE on 500 and 4500, QUIC on 443 and 853 (#332), DTLS on the others. */
  async #udp(job: CryptoJob, entry: UdpPort, take: () => Promise<boolean>): Promise<WireFound> {
    const { probe } = this;
    const { address, servername, timeoutMs } = job;
    const { port } = entry;
    if (entry.protocol === "ike") {
      const session = await probe.udp(address, port);
      try {
        // On 4500 one broad question: the transforms are the same as on 500, which NerdPoll lists one by one.
        return { kind: "ike", ...(await inventoryIke(session, port, { timeoutMs, take, enumerate: port === 500 })) };
      } finally {
        session.close();
      }
    }
    if (entry.protocol === "quic") {
      const result = await inventoryQuic(() => probe.udp(address, port), { servername, timeoutMs, take, extraCa: probe.extraCa });
      return { kind: "quic", ...result, found: result.found ? pack(result.found) : null };
    }
    const result = await inventoryDtls(() => probe.udp(address, port), { servername, timeoutMs, take, extraCa: probe.extraCa });
    return { kind: "dtls", ...result, found: result.found ? pack(result.found) : null };
  }
}
