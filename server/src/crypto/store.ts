import { createHash, X509Certificate } from "node:crypto";
import type { IkeFound } from "./ike.js";
import { CRYPTO_LOG, ScanLog } from "../scans/logLines.js";
import type { Database } from "../db/database.js";
import { nowIso } from "../db/database.js";
import { nameSql, ownerInterfaceSql, ownerSql, sharedBy, type AddressHolder } from "../devices/addresses.js";
import { deviceFieldSql } from "../devices/filter.js";
import { softwareOf, type SshAlgorithms, type SshHostKeyFound } from "./ssh.js";
import { STARTTLS_LABELS, type StartTlsProtocol } from "./starttls.js";
import type { CertificateFacts, TlsGroupFound, TlsSuiteFound } from "./tls.js";
import type { PortTier } from "./ports.js";

export type CryptoScanStatus = "queued" | "running" | "completed" | "failed" | "cancelled";
export type CryptoScope = "all" | "devices";
/** manual: an administrator started it. schedule: the network's crypto scan schedule did (#92). */
export type CryptoScanTrigger = "manual" | "schedule";
/** An endpoint removed from the inventory, and what it was. */
export type GoneEndpoint = { address: string; port: number; transport: Transport; service: string; what: string };

export type CryptoChangeKind = "new" | "gone" | "certificate";

/** One thing a crypto scan found changed since the scan before it (#92). */
export type CryptoScanChange = { kind: CryptoChangeKind; address: string; port: number; service: string; detail: string; transport: Transport };

/** TCP, or UDP for IKE and DTLS (#93), and QUIC (#332). */
export type Transport = "tcp" | "udp";

export type CryptoScanRow = {
  id: number;
  network_id: number;
  scope: CryptoScope;
  trigger: CryptoScanTrigger;
  requested_by: string;
  status: CryptoScanStatus;
  hosts_total: number;
  hosts_done: number;
  ports_per_host: number;
  connections: number;
  open_ports: number;
  tls_endpoints: number;
  ssh_endpoints: number;
  starttls_endpoints: number;
  certificates: number;
  port_tier: PortTier;
  compared: number;
  endpoints_new: number;
  endpoints_gone: number;
  certificates_changed: number;
  udp_ports: number;
  datagrams: number;
  ike_endpoints: number;
  dtls_endpoints: number;
  quic_endpoints: number;
  error: string;
  log: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  /** How far it has gone (#110): JSON, empty once it finishes. */
  checkpoint: string;
  /** How many times it resumed after NerdPoll restarted. */
  resumes: number;
};

export type PublicCryptoScan = {
  id: number;
  networkId: number;
  networkName: string;
  scope: CryptoScope;
  trigger: CryptoScanTrigger;
  requestedBy: string;
  status: CryptoScanStatus;
  hostsTotal: number;
  hostsDone: number;
  portsPerHost: number;
  connections: number;
  openPorts: number;
  tlsEndpoints: number;
  sshEndpoints: number;
  /** Ports where a service upgrades plain text to TLS, whether it did or not. */
  starttlsEndpoints: number;
  certificates: number;
  /** The port tier it tried (#92). */
  portTier: PortTier;
  /** What changed since the scan before; null for a network's first scan, which has nothing to compare with. */
  changes: { endpointsNew: number; endpointsGone: number; certificatesChanged: number } | null;
  /** UDP (#93): the UDP ports it tried on each address (0 when the network's crypto scans do not use UDP), the datagrams it sent, and the IKE, DTLS, and QUIC endpoints it found. */
  udpPorts: number;
  datagrams: number;
  ikeEndpoints: number;
  dtlsEndpoints: number;
  quicEndpoints: number;
  error: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  /** How many times it resumed after NerdPoll restarted (#110). */
  resumes: number;
};

type EndpointRow = {
  id: number;
  network_id: number;
  address: string;
  port: number;
  service: string;
  servername: string;
  tls: number;
  note: string;
  tls_versions: string;
  suites: string;
  groups: string;
  alpn: string;
  negotiated: string;
  trusted: number;
  trust_error: string;
  name_matches: number;
  handshakes: number;
  incomplete: number;
  /** The versions of QUIC, as JSON. Empty where QUIC was not spoken (#332). */
  quic_versions: string;
  ssh: number;
  ssh_banner: string;
  ssh_algorithms: string;
  ssh_legacy: string;
  ssh_post_quantum: number;
  ssh_host_key_notes: string;
  starttls: string;
  starttls_status: string;
  starttls_detail: string;
  starttls_sent: string;
  transport: Transport;
  ike: string;
  last_scan_id: number | null;
  first_seen_at: string;
  last_seen_at: string;
};

type EndpointJoinRow = EndpointRow & { network_name: string | null; device_id: number | null; device_name: string | null; device_interface: string; device_host_key: string | null };

type HostKeyRow = { id: number; fingerprint: string; type: string; bits: number | null; curve: string; algorithm: string; first_seen_at: string; last_seen_at: string };

export type PublicHostKey = {
  id: number;
  fingerprint: string;
  type: string;
  bits: number | null;
  curve: string;
  /** The host key algorithm NerdPoll asked for to read it. */
  algorithm: string;
  /** The device at this address pinned this key when discovery signed in over SSH. */
  pinned: boolean;
  firstSeenAt: string;
  lastSeenAt: string;
};

type CertificateRow = {
  id: number;
  fingerprint: string;
  subject: string;
  subject_cn: string;
  sans: string;
  issuer: string;
  issuer_cn: string;
  serial: string;
  not_before: string;
  not_after: string;
  key_type: string;
  key_bits: number | null;
  key_curve: string;
  signature_algorithm: string;
  self_signed: number;
  is_ca: number;
  der: string;
  first_seen_at: string;
  last_seen_at: string;
};

/** An endpoint that sends a certificate, and where in its chain: 0 is the leaf, 1 the CA that signed it, and so on. */
export type CertificateEndpoint = {
  id: number;
  networkId: number;
  networkName: string;
  address: string;
  port: number;
  transport: Transport;
  service: string;
  servername: string;
  device: AddressHolder | null;
  /** The devices that all hold the address, when none can be chosen (#253). */
  heldBy: AddressHolder[];
  position: number;
  lastSeenAt: string;
};

export type PublicCertificate = {
  id: number;
  fingerprint: string;
  subject: string;
  commonName: string;
  sans: string[];
  issuer: string;
  issuerCommonName: string;
  serial: string;
  notBefore: string;
  notAfter: string;
  keyType: string;
  keyBits: number | null;
  keyCurve: string;
  signatureAlgorithm: string;
  selfSigned: boolean;
  isCa: boolean;
  /** Endpoints that send it, in any position of their chain. */
  endpointCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
};

export type PublicCryptoEndpoint = {
  id: number;
  networkId: number;
  networkName: string;
  address: string;
  port: number;
  /** tcp, or udp for IKE and DTLS (#93), and QUIC (#332). */
  transport: Transport;
  service: string;
  servername: string;
  /** The one device that holds this address in the network, as its management address or on an interface (#253). */
  device: AddressHolder | null;
  /** The devices that all hold the address, when none can be chosen. */
  heldBy: AddressHolder[];
  tls: boolean;
  note: string;
  tlsVersions: string[];
  suites: TlsSuiteFound[];
  groups: TlsGroupFound[];
  alpn: string[];
  negotiated: { version: string; suite: string; group: string } | null;
  trusted: boolean;
  trustError: string;
  nameMatches: boolean;
  handshakes: number;
  incomplete: boolean;
  /** The server's own certificate, if it sent one. */
  certificate: PublicCertificate | null;
  /** The port answered as SSH. */
  ssh: boolean;
  /** The server's identification line, and the software in it. */
  sshBanner: string;
  sshSoftware: string;
  /** What its KEXINIT offers; null when it could not be read. */
  sshAlgorithms: SshAlgorithms | null;
  /** The offered algorithms that are past their time. */
  sshLegacy: string[];
  /** It offers a post-quantum key exchange. */
  sshPostQuantum: boolean;
  hostKeys: PublicHostKey[];
  /** Host key types offered whose key could not be read, and why. */
  hostKeyNotes: { family: string; detail: string }[];
  /** The host key discovery pinned for the device at this address, when it signed in over SSH; whether the scan saw it. */
  pinnedHostKey: { fingerprint: string; seen: boolean } | null;
  /**
   * On a port where a service upgrades plain text to TLS (#90): the protocol
   * NerdPoll spoke, and whether the service took STARTTLS (upgraded) or not
   * (notOffered, refused), with its reason. Null on every other port.
   */
  starttls: { protocol: StartTlsProtocol; label: string; status: "upgraded" | "notOffered" | "refused"; detail: string; sent: string[] } | null;
  /** On an IKE port (#93): the versions that answered, what the gateway chose, and each transform it takes. Null elsewhere. */
  ike: IkeFound | null;
  /** On a QUIC port (#332): its versions, such as QUICv1. What TLS 1.3 it carries is in the TLS fields. Null elsewhere. */
  quic: string[] | null;
  lastScanId: number | null;
  firstSeenAt: string;
  lastSeenAt: string;
};

export type EndpointFilter = {
  networkId?: number;
  /** The site of the device that holds the address (#262). Leaves out an address no device holds. */
  site?: string;
  deviceId?: number;
  address?: string;
  port?: number;
  /** A version the endpoint takes, or "legacy": SSL 3.0, TLS 1.0, TLS 1.1, or DTLS 1.0. */
  tlsVersion?: string;
  keyType?: string;
  /** Endpoints whose certificate expires before this time. */
  expiresBefore?: string;
  /** Endpoints whose certificate expires at or after this time. */
  expiresAfter?: string;
  /** Only TLS endpoints (true), or only those that are not (false). */
  tls?: boolean;
  /** Endpoints that take a post-quantum group (true), or TLS endpoints that take none (false). */
  postQuantum?: boolean;
  /** TLS endpoints whose chain verifies (true), or that completed a handshake whose chain does not (false). */
  trusted?: boolean;
  /** Only SSH endpoints (true), or only those that are not (false). */
  ssh?: boolean;
  /** SSH endpoints that offer a post-quantum key exchange (true), or that offer none (false). */
  sshPostQuantum?: boolean;
  /** SSH endpoints that offer an algorithm past its time (true), or none (false). */
  sshLegacy?: boolean;
  /** SSH endpoints that offer this algorithm, in any of their lists. */
  algorithm?: string;
  /** SSH endpoints with a host key of this type. */
  hostKeyType?: string;
  /** STARTTLS ports: any, those that upgraded, or those that speak only plain text (missing: not offered or refused). */
  starttls?: "any" | "upgraded" | "missing";
  /** Only TCP or only UDP endpoints (#93). */
  transport?: Transport;
  /** Only IKE endpoints (true), or only those that are not (false). */
  ike?: boolean;
  /** IKE endpoints that answered in this version (#93). */
  ikeVersion?: "IKEv2" | "IKEv1";
  /** IKE endpoints that take ML-KEM (true), or that do not (false). */
  ikePostQuantum?: boolean;
  /** Only QUIC endpoints (true), or only those that are not (false). */
  quic?: boolean;
  /** Free text: address, service, name, certificate subject, or SSH software. */
  q?: string;
};

export type CertificateFilter = { networkId?: number; site?: string; keyType?: string; expiresBefore?: string; expiresAfter?: string; selfSigned?: boolean; q?: string };

export type CryptoSummary = {
  endpoints: number;
  /** With a site chosen: the endpoints left out because no one device holds their address. null without one. */
  withoutDevice: number | null;
  tlsEndpoints: number;
  certificates: number;
  expired: number;
  /** Certificates that expire within expiringDays: the setting crypto findings use (#91). */
  expiringSoon: number;
  expiringDays: number;
  selfSigned: number;
  untrusted: number;
  /** Endpoints that still accept SSL 3.0, TLS 1.0, TLS 1.1, or DTLS 1.0. */
  legacyTls: number;
  /** Endpoints that accept a post-quantum key exchange group. */
  postQuantum: number;
  tls13: number;
  sshEndpoints: number;
  /** SSH endpoints that offer a post-quantum key exchange. */
  sshPostQuantum: number;
  /** SSH endpoints that offer an algorithm past its time. */
  sshLegacy: number;
  /** Distinct SSH host keys. */
  hostKeys: number;
  /** Ports where a service upgrades plain text to TLS, those that did, and those that speak only plain text. */
  starttlsEndpoints: number;
  starttlsUpgraded: number;
  starttlsMissing: number;
  /** UDP (#93): IKE endpoints, those that offer a post-quantum key exchange (RFC 9370), those that still take IKEv1, and DTLS and QUIC endpoints. */
  ikeEndpoints: number;
  ikePostQuantum: number;
  ikeV1: number;
  dtlsEndpoints: number;
  quicEndpoints: number;
  /**
   * Post-quantum readiness (#91): of the endpoints whose key exchange NerdPoll
   * read (a completed TLS handshake, an SSH KEXINIT, or an IKEv2 proposal chosen), how many offer a
   * post-quantum one; and the key types that authenticate them, certificates
   * and SSH host keys, each post-quantum (ML-DSA, SLH-DSA) or classical.
   */
  readiness: {
    keyExchange: { endpoints: number; postQuantum: number };
    certificateKeys: { type: string; count: number; postQuantum: boolean }[];
    hostKeys: { type: string; count: number; postQuantum: boolean }[];
  };
  lastScan: PublicCryptoScan | null;
};

/** Post-quantum signature key types: ML-DSA (FIPS 204) and SLH-DSA (FIPS 205). */
export function isPostQuantumKeyType(type: string): boolean {
  return /^(ML-DSA|SLH-DSA)/i.test(type);
}

export type EndpointRecord = {
  networkId: number;
  scanId: number;
  address: string;
  port: number;
  /** Left out: tcp. */
  transport?: Transport;
  /** An IKE port's answer (#93). */
  ike?: IkeFound;
  /** The versions of a QUIC port (#332). */
  quic?: string[];
  service: string;
  servername: string;
  tls: boolean;
  note: string;
  versions: string[];
  suites: TlsSuiteFound[];
  groups: TlsGroupFound[];
  alpn: string[];
  negotiated: { version: string; suite: string; group: string } | null;
  trusted: boolean;
  trustError: string;
  nameMatches: boolean;
  handshakes: number;
  incomplete: boolean;
  chain: CertificateFacts[];
  ssh?: {
    banner: string;
    algorithms: SshAlgorithms | null;
    legacy: string[];
    postQuantum: boolean;
    hostKeys: SshHostKeyFound[];
    hostKeyNotes: { family: string; detail: string }[];
  };
  starttls?: { protocol: StartTlsProtocol; status: "upgraded" | "notOffered" | "refused"; detail: string; sent: string[] };
};

const DAY = 86_400_000;

function json<T>(text: string, fallback: T): T {
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

function like(text: string): string {
  return `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

/** The WHERE clause for `crypto_endpoints e` in a network, at a site of its devices, both, or neither. */
function endpointScope(filter: { networkId?: number; site?: string }): { sql: string; params: (string | number)[] } {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (filter.networkId) {
    where.push("e.network_id = ?");
    params.push(filter.networkId);
  }
  if (filter.site) {
    const at = deviceFieldSql({ site: filter.site }, "sd");
    where.push(`${ownerSql("e.address", "e.network_id")} IN (SELECT sd.id FROM devices sd WHERE ${at.sql.join(" AND ")})`);
    params.push(...at.params);
  }
  return { sql: where.length > 0 ? `WHERE ${where.join(" AND ")}` : "", params };
}

/** An endpoint whose certificate the trust check judged: a handshake finished, or a legacy server sent its chain (#328). */
const JUDGED = `(e.negotiated <> '{}' OR EXISTS (SELECT 1 FROM crypto_endpoint_certificates ec WHERE ec.endpoint_id = e.id))`;

export class CryptoStore {
  /** Each crypto scan's log, line by line (#109). */
  readonly log: ScanLog;

  constructor(private readonly db: Database) {
    this.log = new ScanLog(db, CRYPTO_LOG);
  }

  // --- scans -----------------------------------------------------------------

  createScan(networkId: number, scope: CryptoScope, requestedBy: string, trigger: CryptoScanTrigger = "manual", portTier: PortTier = "default"): CryptoScanRow {
    const { lastInsertRowid } = this.db.run(
      "INSERT INTO crypto_scans (network_id, scope, trigger, requested_by, status, port_tier, created_at) VALUES (?, ?, ?, ?, 'queued', ?, ?)",
      [networkId, scope, trigger, requestedBy, portTier, nowIso()],
    );
    return this.scan(lastInsertRowid)!;
  }

  scan(id: number): CryptoScanRow | undefined {
    return this.db.get<CryptoScanRow>("SELECT * FROM crypto_scans WHERE id = ?", [id]);
  }

  /** Whether any crypto scan is queued or running. */
  anyActive(): boolean {
    return this.db.get("SELECT 1 FROM crypto_scans WHERE status IN ('queued', 'running') LIMIT 1") !== undefined;
  }

  activeScan(networkId: number): CryptoScanRow | undefined {
    return this.db.get<CryptoScanRow>("SELECT * FROM crypto_scans WHERE network_id = ? AND status IN ('queued', 'running') ORDER BY id LIMIT 1", [
      networkId,
    ]);
  }

  scanToPublic(row: CryptoScanRow): PublicCryptoScan {
    const network = this.db.get<{ name: string }>("SELECT name FROM networks WHERE id = ?", [row.network_id]);
    return {
      id: row.id,
      networkId: row.network_id,
      networkName: network?.name ?? "",
      scope: row.scope,
      trigger: row.trigger,
      requestedBy: row.requested_by,
      status: row.status,
      hostsTotal: row.hosts_total,
      hostsDone: row.hosts_done,
      portsPerHost: row.ports_per_host,
      connections: row.connections,
      openPorts: row.open_ports,
      tlsEndpoints: row.tls_endpoints,
      sshEndpoints: row.ssh_endpoints,
      starttlsEndpoints: row.starttls_endpoints ?? 0,
      certificates: row.certificates,
      portTier: row.port_tier ?? "default",
      changes: row.compared ? { endpointsNew: row.endpoints_new, endpointsGone: row.endpoints_gone, certificatesChanged: row.certificates_changed } : null,
      udpPorts: row.udp_ports ?? 0,
      datagrams: row.datagrams ?? 0,
      ikeEndpoints: row.ike_endpoints ?? 0,
      dtlsEndpoints: row.dtls_endpoints ?? 0,
      quicEndpoints: row.quic_endpoints ?? 0,
      error: row.error,
      createdAt: row.created_at,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      resumes: row.resumes ?? 0,
    };
  }

  scans(options: { networkId?: number; offset: number; limit: number }): { items: CryptoScanRow[]; total: number } {
    const where = options.networkId ? "WHERE network_id = ?" : "";
    const params = options.networkId ? [options.networkId] : [];
    const total = this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM crypto_scans ${where}`, params)?.n ?? 0;
    const items = this.db.all<CryptoScanRow>(`SELECT * FROM crypto_scans ${where} ORDER BY id DESC LIMIT ? OFFSET ?`, [
      ...params,
      options.limit,
      options.offset,
    ]);
    return { items, total };
  }

  startScan(id: number, hostsTotal: number, portsPerHost: number, udpPorts = 0): void {
    // A scan that starts again from the first address after a restart (#110) keeps when it first started.
    this.db.run("UPDATE crypto_scans SET status = 'running', started_at = COALESCE(started_at, ?), hosts_total = ?, ports_per_host = ?, udp_ports = ? WHERE id = ?", [
      nowIso(),
      hostsTotal,
      portsPerHost,
      udpPorts,
      id,
    ]);
  }

  progress(
    id: number,
    fields: {
      hostsDone: number;
      connections: number;
      openPorts: number;
      tlsEndpoints: number;
      sshEndpoints: number;
      starttlsEndpoints: number;
      certificates: number;
      datagrams?: number;
      ikeEndpoints?: number;
      dtlsEndpoints?: number;
      quicEndpoints?: number;
    },
  ): void {
    this.db.run(
      `UPDATE crypto_scans SET hosts_done = ?, connections = ?, open_ports = ?, tls_endpoints = ?, ssh_endpoints = ?, starttls_endpoints = ?, certificates = ?,
         datagrams = ?, ike_endpoints = ?, dtls_endpoints = ?, quic_endpoints = ? WHERE id = ?`,
      [
        fields.hostsDone,
        fields.connections,
        fields.openPorts,
        fields.tlsEndpoints,
        fields.sshEndpoints,
        fields.starttlsEndpoints,
        fields.certificates,
        fields.datagrams ?? 0,
        fields.ikeEndpoints ?? 0,
        fields.dtlsEndpoints ?? 0,
        fields.quicEndpoints ?? 0,
        id,
      ],
    );
  }

  appendLog(id: number, lines: string[]): void {
    this.log.append(id, lines);
  }

  /** Whether an earlier crypto scan of the network finished, so this one has something to compare with. */
  hasEarlierScan(networkId: number, scanId: number): boolean {
    return !!this.db.get("SELECT 1 AS one FROM crypto_scans WHERE network_id = ? AND id < ? AND status IN ('completed', 'cancelled') LIMIT 1", [networkId, scanId]);
  }

  addChange(scanId: number, change: CryptoScanChange): void {
    this.db.run("INSERT INTO crypto_scan_changes (scan_id, kind, address, port, service, detail, transport) VALUES (?, ?, ?, ?, ?, ?, ?)", [
      scanId,
      change.kind,
      change.address,
      change.port,
      change.service,
      change.detail.slice(0, 300),
      change.transport,
    ]);
  }

  changeCounts(scanId: number, compared: boolean, counts: { endpointsNew: number; endpointsGone: number; certificatesChanged: number }): void {
    this.db.run("UPDATE crypto_scans SET compared = ?, endpoints_new = ?, endpoints_gone = ?, certificates_changed = ? WHERE id = ?", [
      compared ? 1 : 0,
      counts.endpointsNew,
      counts.endpointsGone,
      counts.certificatesChanged,
      scanId,
    ]);
  }

  /** What a crypto scan found changed, in the order it found them: new endpoints, endpoints gone, and certificates changed. */
  scanChanges(scanId: number): CryptoScanChange[] {
    return this.db.all<CryptoScanChange>("SELECT kind, address, port, service, detail, transport FROM crypto_scan_changes WHERE scan_id = ? ORDER BY id", [scanId]);
  }

  finishScan(id: number, status: Exclude<CryptoScanStatus, "queued" | "running">, error = ""): void {
    this.db.run("UPDATE crypto_scans SET status = ?, finished_at = ?, error = ?, checkpoint = '' WHERE id = ?", [status, nowIso(), error.slice(0, 1000), id]);
  }

  /** How far a running crypto scan has gone (#110). */
  saveCheckpoint(id: number, checkpoint: string): void {
    this.db.run("UPDATE crypto_scans SET checkpoint = ? WHERE id = ? AND status = 'running'", [checkpoint, id]);
  }

  /** On start: the crypto scans a stopped process left queued or running, oldest first, to run or resume (#110). */
  interruptedScans(): CryptoScanRow[] {
    return this.db.all<CryptoScanRow>("SELECT * FROM crypto_scans WHERE status IN ('queued', 'running') ORDER BY id");
  }

  /** Count a resume; returns how many there have been. */
  markResumed(id: number): number {
    this.db.run("UPDATE crypto_scans SET resumes = resumes + 1 WHERE id = ?", [id]);
    return this.scan(id)?.resumes ?? 0;
  }

  /** Forget what a scan listed as changed, when it starts again from the first address (#110). */
  clearChanges(scanId: number): void {
    this.db.run("DELETE FROM crypto_scan_changes WHERE scan_id = ?", [scanId]);
  }

  /** Keep the newest `keep` crypto scans per network. */
  pruneScans(networkId: number, keep: number): void {
    this.db.run(
      `DELETE FROM crypto_scans WHERE network_id = ? AND status NOT IN ('queued', 'running') AND id NOT IN (
         SELECT id FROM crypto_scans WHERE network_id = ? ORDER BY id DESC LIMIT ?)`,
      [networkId, networkId, keep],
    );
  }

  // --- endpoints and certificates -----------------------------------------------

  /** Store a certificate once by fingerprint; returns its id. */
  private certificateId(facts: CertificateFacts, seenAt: string): number {
    const existing = this.db.get<{ id: number }>("SELECT id FROM crypto_certificates WHERE fingerprint = ?", [facts.fingerprint]);
    if (existing) {
      this.db.run("UPDATE crypto_certificates SET last_seen_at = ? WHERE id = ?", [seenAt, existing.id]);
      return existing.id;
    }
    return this.db.run(
      `INSERT INTO crypto_certificates (fingerprint, subject, subject_cn, sans, issuer, issuer_cn, serial, not_before, not_after, key_type, key_bits,
         key_curve, signature_algorithm, self_signed, is_ca, der, first_seen_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        facts.fingerprint,
        facts.subject,
        facts.subjectCn,
        JSON.stringify(facts.sans),
        facts.issuer,
        facts.issuerCn,
        facts.serial,
        facts.notBefore,
        facts.notAfter,
        facts.keyType,
        facts.keyBits,
        facts.keyCurve,
        facts.signatureAlgorithm,
        facts.selfSigned ? 1 : 0,
        facts.isCa ? 1 : 0,
        facts.der.toString("base64"),
        seenAt,
        seenAt,
      ],
    ).lastInsertRowid;
  }

  /** Store an SSH host key once by fingerprint; returns its id. */
  private hostKeyId(key: SshHostKeyFound, seenAt: string): number {
    const existing = this.db.get<{ id: number }>("SELECT id FROM crypto_host_keys WHERE fingerprint = ?", [key.fingerprint]);
    if (existing) {
      this.db.run("UPDATE crypto_host_keys SET last_seen_at = ? WHERE id = ?", [seenAt, existing.id]);
      return existing.id;
    }
    return this.db.run("INSERT INTO crypto_host_keys (fingerprint, type, bits, curve, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)", [
      key.fingerprint,
      key.type,
      key.bits,
      key.curve,
      seenAt,
      seenAt,
    ]).lastInsertRowid;
  }

  /** Record what a scan found at one address and port, replacing what an earlier scan found there. */
  recordEndpoint(record: EndpointRecord): number {
    const seenAt = nowIso();
    return this.db.transaction(() => {
      const values = [
        record.service,
        record.servername,
        record.tls ? 1 : 0,
        record.note,
        JSON.stringify(record.versions),
        JSON.stringify(record.suites),
        JSON.stringify(record.groups),
        JSON.stringify(record.alpn),
        JSON.stringify(record.negotiated ?? {}),
        record.trusted ? 1 : 0,
        record.trustError,
        record.nameMatches ? 1 : 0,
        record.handshakes,
        record.incomplete ? 1 : 0,
        record.ssh ? 1 : 0,
        record.ssh?.banner ?? "",
        JSON.stringify(record.ssh?.algorithms ?? {}),
        JSON.stringify(record.ssh?.legacy ?? []),
        record.ssh?.postQuantum ? 1 : 0,
        JSON.stringify(record.ssh?.hostKeyNotes ?? []),
        record.starttls?.protocol ?? "",
        record.starttls?.status ?? "",
        record.starttls?.detail ?? "",
        JSON.stringify(record.starttls?.sent ?? []),
        record.ike ? JSON.stringify(record.ike) : "",
        record.quic ? JSON.stringify(record.quic) : "",
        record.scanId,
        seenAt,
      ];
      const transport = record.transport ?? "tcp";
      const existing = this.db.get<{ id: number }>("SELECT id FROM crypto_endpoints WHERE network_id = ? AND address = ? AND transport = ? AND port = ?", [
        record.networkId,
        record.address,
        transport,
        record.port,
      ]);
      let id: number;
      if (existing) {
        id = existing.id;
        this.db.run(
          `UPDATE crypto_endpoints SET service = ?, servername = ?, tls = ?, note = ?, tls_versions = ?, suites = ?, groups = ?, alpn = ?,
             negotiated = ?, trusted = ?, trust_error = ?, name_matches = ?, handshakes = ?, incomplete = ?, ssh = ?, ssh_banner = ?,
             ssh_algorithms = ?, ssh_legacy = ?, ssh_post_quantum = ?, ssh_host_key_notes = ?, starttls = ?, starttls_status = ?,
             starttls_detail = ?, starttls_sent = ?, ike = ?, quic_versions = ?, last_scan_id = ?, last_seen_at = ?
           WHERE id = ?`,
          [...values, id],
        );
        this.db.run("DELETE FROM crypto_endpoint_certificates WHERE endpoint_id = ?", [id]);
        this.db.run("DELETE FROM crypto_endpoint_host_keys WHERE endpoint_id = ?", [id]);
      } else {
        id = this.db.run(
          `INSERT INTO crypto_endpoints (service, servername, tls, note, tls_versions, suites, groups, alpn, negotiated, trusted, trust_error,
             name_matches, handshakes, incomplete, ssh, ssh_banner, ssh_algorithms, ssh_legacy, ssh_post_quantum, ssh_host_key_notes,
             starttls, starttls_status, starttls_detail, starttls_sent, ike, quic_versions, last_scan_id, last_seen_at, network_id, address, transport, port, first_seen_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [...values, record.networkId, record.address, transport, record.port, seenAt],
        ).lastInsertRowid;
      }
      record.chain.forEach((facts, position) => {
        this.db.run("INSERT INTO crypto_endpoint_certificates (endpoint_id, position, certificate_id) VALUES (?, ?, ?)", [
          id,
          position,
          this.certificateId(facts, seenAt),
        ]);
      });
      for (const key of record.ssh?.hostKeys ?? []) {
        this.db.run("INSERT OR IGNORE INTO crypto_endpoint_host_keys (endpoint_id, host_key_id, algorithm) VALUES (?, ?, ?)", [
          id,
          this.hostKeyId(key, seenAt),
          key.algorithm,
        ]);
      }
      return id;
    });
  }

  /** The endpoint at a place before this scan records it, with the certificate it sent; undefined when there was none. */
  endpointLeaf(networkId: number, address: string, port: number, transport: Transport = "tcp"): { fingerprint: string | null; subjectCn: string; notAfter: string } | undefined {
    const row = this.db.get<{ fingerprint: string | null; subject_cn: string | null; not_after: string | null }>(
      `SELECT c.fingerprint, c.subject_cn, c.not_after FROM crypto_endpoints e
         LEFT JOIN crypto_endpoint_certificates ec ON ec.endpoint_id = e.id AND ec.position = 0
         LEFT JOIN crypto_certificates c ON c.id = ec.certificate_id
       WHERE e.network_id = ? AND e.address = ? AND e.transport = ? AND e.port = ?`,
      [networkId, address, transport, port],
    );
    return row ? { fingerprint: row.fingerprint, subjectCn: row.subject_cn ?? "", notAfter: row.not_after ?? "" } : undefined;
  }

  /**
   * After a host is scanned in full: what an earlier scan found on a port this one tried, and this one did not,
   * is gone. `tried` is the TCP ports it tried (null: all of them) and the UDP ports (#93; none when it tried no UDP).
   * Returns what went, and what it was.
   */
  forgetMissing(
    networkId: number,
    address: string,
    scanId: number,
    tried: number[] | null = null,
    udp: number[] = [],
  ): GoneEndpoint[] {
    const tcp = tried ? "(transport = 'tcp' AND port IN (SELECT value FROM json_each(?)))" : "transport = 'tcp'";
    const where = `network_id = ? AND address = ? AND (last_scan_id IS NULL OR last_scan_id <> ?) AND (${tcp} OR (transport = 'udp' AND port IN (SELECT value FROM json_each(?))))`;
    const params = [networkId, address, scanId, ...(tried ? [JSON.stringify(tried)] : []), JSON.stringify(udp)];
    return this.forget(where, params);
  }

  /**
   * After a scan completes (#192): what earlier scans found at an address the network no longer has is gone. No scan
   * will read that address again. `keep` says which addresses, with the server name stored for each, still belong to it.
   */
  forgetAddresses(networkId: number, keep: (address: string, servername: string) => boolean): GoneEndpoint[] {
    const stored = this.db.all<{ address: string; servername: string }>("SELECT DISTINCT address, servername FROM crypto_endpoints WHERE network_id = ?", [networkId]);
    const kept = new Set(stored.filter((row) => keep(row.address, row.servername)).map((row) => row.address));
    const gone = [...new Set(stored.map((row) => row.address))].filter((address) => !kept.has(address));
    if (gone.length === 0) return [];
    return this.forget("network_id = ? AND address IN (SELECT value FROM json_each(?))", [networkId, JSON.stringify(gone)]);
  }

  private forget(where: string, params: (string | number)[]): GoneEndpoint[] {
    const gone = this.db.all<{ address: string; port: number; transport: Transport; service: string; tls: number; ssh: number; ike: string; quic_versions: string }>(
      `SELECT address, port, transport, service, tls, ssh, ike, quic_versions FROM crypto_endpoints WHERE ${where} ORDER BY address, transport, port`,
      params,
    );
    if (gone.length > 0) this.db.run(`DELETE FROM crypto_endpoints WHERE ${where}`, params);
    return gone.map((row) => ({
      address: row.address,
      port: row.port,
      transport: row.transport,
      service: row.service,
      what: row.ike ? "was IKE" : row.quic_versions ? "was QUIC" : row.ssh ? "was SSH" : row.tls ? (row.transport === "udp" ? "was DTLS" : "was TLS") : "was open",
    }));
  }

  /** Certificates no endpoint sends any more, and host keys no endpoint presents any more. */
  pruneCertificates(): number {
    this.db.run("DELETE FROM crypto_host_keys WHERE id NOT IN (SELECT host_key_id FROM crypto_endpoint_host_keys)");
    return this.db.run("DELETE FROM crypto_certificates WHERE id NOT IN (SELECT certificate_id FROM crypto_endpoint_certificates)").changes;
  }

  certificateCount(scanId: number): number {
    return (
      this.db.get<{ n: number }>(
        `SELECT COUNT(DISTINCT ec.certificate_id) AS n FROM crypto_endpoint_certificates ec
           JOIN crypto_endpoints e ON e.id = ec.endpoint_id WHERE e.last_scan_id = ?`,
        [scanId],
      )?.n ?? 0
    );
  }

  /** `known`: certificates one listing has already made, as many endpoints send the same one. */
  private certificateToPublic(row: CertificateRow, endpointCount?: number, known?: Map<number, PublicCertificate>): PublicCertificate {
    const made = known?.get(row.id);
    if (made) return made;
    const certificate: PublicCertificate = {
      id: row.id,
      fingerprint: row.fingerprint,
      subject: row.subject,
      commonName: row.subject_cn,
      sans: json<string[]>(row.sans, []),
      issuer: row.issuer,
      issuerCommonName: row.issuer_cn,
      serial: row.serial,
      notBefore: row.not_before,
      notAfter: row.not_after,
      keyType: row.key_type,
      keyBits: row.key_bits,
      keyCurve: row.key_curve,
      signatureAlgorithm: row.signature_algorithm,
      selfSigned: row.self_signed === 1,
      isCa: row.is_ca === 1,
      endpointCount:
        endpointCount ??
        this.db.get<{ n: number }>("SELECT COUNT(DISTINCT endpoint_id) AS n FROM crypto_endpoint_certificates WHERE certificate_id = ?", [row.id])?.n ??
        0,
      firstSeenAt: row.first_seen_at,
      lastSeenAt: row.last_seen_at,
    };
    known?.set(row.id, certificate);
    return certificate;
  }

  private endpointToPublic(row: EndpointJoinRow, known?: Map<number, PublicCertificate>): PublicCryptoEndpoint {
    const leaf = this.db.get<CertificateRow>(
      `SELECT c.* FROM crypto_endpoint_certificates ec JOIN crypto_certificates c ON c.id = ec.certificate_id
        WHERE ec.endpoint_id = ? AND ec.position = 0`,
      [row.id],
    );
    const negotiated = json<{ version?: string; suite?: string; group?: string }>(row.negotiated, {});
    const pinned = row.device_host_key ?? "";
    const hostKeys =
      row.ssh === 1
        ? this.db
            .all<HostKeyRow>(
              `SELECT k.*, ek.algorithm FROM crypto_endpoint_host_keys ek JOIN crypto_host_keys k ON k.id = ek.host_key_id
                WHERE ek.endpoint_id = ? ORDER BY k.type, k.fingerprint`,
              [row.id],
            )
            .map((key) => ({
              id: key.id,
              fingerprint: key.fingerprint,
              type: key.type,
              bits: key.bits,
              curve: key.curve,
              algorithm: key.algorithm,
              pinned: pinned !== "" && pinned === key.fingerprint,
              firstSeenAt: key.first_seen_at,
              lastSeenAt: key.last_seen_at,
            }))
        : [];
    const algorithms = json<Partial<SshAlgorithms>>(row.ssh_algorithms, {});
    return {
      id: row.id,
      networkId: row.network_id,
      networkName: row.network_name ?? "",
      address: row.address,
      port: row.port,
      transport: row.transport ?? "tcp",
      service: row.service,
      servername: row.servername,
      device: row.device_id !== null ? { id: row.device_id, name: row.device_name ?? "", interface: row.device_interface } : null,
      heldBy: row.device_id === null ? sharedBy(this.db, row.network_id, row.address) : [],
      tls: row.tls === 1,
      note: row.note,
      tlsVersions: json<string[]>(row.tls_versions, []),
      suites: json<TlsSuiteFound[]>(row.suites, []),
      groups: json<TlsGroupFound[]>(row.groups, []),
      alpn: json<string[]>(row.alpn, []),
      negotiated: negotiated.version ? { version: negotiated.version, suite: negotiated.suite ?? "", group: negotiated.group ?? "" } : null,
      trusted: row.trusted === 1,
      trustError: row.trust_error,
      nameMatches: row.name_matches === 1,
      handshakes: row.handshakes,
      incomplete: row.incomplete === 1,
      certificate: leaf ? this.certificateToPublic(leaf, undefined, known) : null,
      ssh: row.ssh === 1,
      sshBanner: row.ssh_banner,
      sshSoftware: row.ssh_banner ? softwareOf(row.ssh_banner) : "",
      sshAlgorithms: algorithms.kex
        ? { kex: algorithms.kex, hostKey: algorithms.hostKey ?? [], ciphers: algorithms.ciphers ?? [], macs: algorithms.macs ?? [], compression: algorithms.compression ?? [] }
        : null,
      sshLegacy: json<string[]>(row.ssh_legacy, []),
      sshPostQuantum: row.ssh_post_quantum === 1,
      hostKeys,
      hostKeyNotes: json<{ family: string; detail: string }[]>(row.ssh_host_key_notes, []),
      pinnedHostKey: row.ssh === 1 && pinned ? { fingerprint: pinned, seen: hostKeys.some((key) => key.pinned) } : null,
      starttls:
        row.starttls && row.starttls_status
          ? {
              protocol: row.starttls as StartTlsProtocol,
              label: STARTTLS_LABELS[row.starttls as StartTlsProtocol] ?? row.starttls,
              status: row.starttls_status as "upgraded" | "notOffered" | "refused",
              detail: row.starttls_detail,
              sent: json<string[]>(row.starttls_sent ?? "[]", []),
            }
          : null,
      ike: row.ike ? json<IkeFound | null>(row.ike, null) : null,
      quic: row.quic_versions ? json<string[]>(row.quic_versions, []) : null,
      lastScanId: row.last_scan_id,
      firstSeenAt: row.first_seen_at,
      lastSeenAt: row.last_seen_at,
    };
  }

  private static ENDPOINT_SELECT = `SELECT e.*, n.name AS network_name, d.id AS device_id,
      ${nameSql("d")} AS device_name, ${ownerInterfaceSql("d", "e.address")} AS device_interface,
      CASE WHEN d.management_ip = e.address THEN d.ssh_host_key END AS device_host_key
    FROM crypto_endpoints e
    LEFT JOIN networks n ON n.id = e.network_id
    LEFT JOIN devices d ON d.id = ${ownerSql("e.address", "e.network_id")}
    LEFT JOIN crypto_endpoint_certificates leaf ON leaf.endpoint_id = e.id AND leaf.position = 0
    LEFT JOIN crypto_certificates c ON c.id = leaf.certificate_id`;

  endpoints(filter: EndpointFilter, offset: number, limit: number): { items: PublicCryptoEndpoint[]; total: number } {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (filter.networkId) {
      where.push("e.network_id = ?");
      params.push(filter.networkId);
    }
    if (filter.site) {
      const at = deviceFieldSql({ site: filter.site }, "d");
      where.push("d.id IS NOT NULL", ...at.sql);
      params.push(...at.params);
    }
    if (filter.deviceId) {
      // Its addresses first, so the lookup runs for them alone.
      where.push("e.address IN (SELECT management_ip FROM devices WHERE id = ? UNION SELECT address FROM device_addresses WHERE device_id = ?) AND d.id = ?");
      params.push(filter.deviceId, filter.deviceId, filter.deviceId);
    }
    if (filter.address) {
      where.push("e.address = ?");
      params.push(filter.address);
    }
    if (filter.port) {
      where.push("e.port = ?");
      params.push(filter.port);
    }
    if (filter.tls !== undefined) {
      where.push("e.tls = ?");
      params.push(filter.tls ? 1 : 0);
    }
    if (filter.transport) {
      where.push("e.transport = ?");
      params.push(filter.transport);
    }
    if (filter.ike !== undefined) where.push(filter.ike ? "e.ike <> ''" : "e.ike = ''");
    if (filter.quic !== undefined) where.push(filter.quic ? "e.quic_versions <> ''" : "e.quic_versions = ''");
    if (filter.ikeVersion) {
      where.push("e.ike <> '' AND EXISTS (SELECT 1 FROM json_each(e.ike, '$.versions') WHERE value = ?)");
      params.push(filter.ikeVersion);
    }
    if (filter.ikePostQuantum !== undefined) where.push(`e.ike <> '' AND json_extract(e.ike, '$.postQuantum') = ${filter.ikePostQuantum ? 1 : 0}`);
    if (filter.tlsVersion === "legacy") {
      where.push("EXISTS (SELECT 1 FROM json_each(e.tls_versions) WHERE value IN ('SSLv3', 'TLSv1', 'TLSv1.1', 'DTLSv1'))");
    } else if (filter.tlsVersion) {
      where.push("EXISTS (SELECT 1 FROM json_each(e.tls_versions) WHERE value = ?)");
      params.push(filter.tlsVersion);
    }
    if (filter.postQuantum !== undefined) {
      where.push(
        `${filter.postQuantum ? "" : "e.tls = 1 AND NOT "}EXISTS (SELECT 1 FROM json_each(e.groups) WHERE json_extract(value, '$.postQuantum') = 1)`,
      );
    }
    if (filter.trusted !== undefined) {
      where.push(filter.trusted ? "e.tls = 1 AND e.trusted = 1" : `e.tls = 1 AND ${JUDGED} AND e.trusted = 0`);
    }
    if (filter.keyType) {
      where.push("c.key_type = ?");
      params.push(filter.keyType);
    }
    if (filter.expiresBefore) {
      where.push("c.not_after < ?");
      params.push(filter.expiresBefore);
    }
    if (filter.expiresAfter) {
      where.push("c.not_after >= ?");
      params.push(filter.expiresAfter);
    }
    if (filter.ssh !== undefined) {
      where.push("e.ssh = ?");
      params.push(filter.ssh ? 1 : 0);
    }
    if (filter.sshPostQuantum !== undefined) {
      where.push(filter.sshPostQuantum ? "e.ssh = 1 AND e.ssh_post_quantum = 1" : "e.ssh = 1 AND e.ssh_algorithms <> '{}' AND e.ssh_post_quantum = 0");
    }
    if (filter.sshLegacy !== undefined) {
      where.push(filter.sshLegacy ? "e.ssh = 1 AND e.ssh_legacy <> '[]'" : "e.ssh = 1 AND e.ssh_algorithms <> '{}' AND e.ssh_legacy = '[]'");
    }
    if (filter.algorithm) {
      where.push(
        `e.ssh = 1 AND EXISTS (SELECT 1 FROM json_each(e.ssh_algorithms) list, json_each(list.value) name WHERE name.value = ?)`,
      );
      params.push(filter.algorithm);
    }
    if (filter.starttls) {
      where.push(
        filter.starttls === "any"
          ? "e.starttls_status <> ''"
          : filter.starttls === "upgraded"
            ? "e.starttls_status = 'upgraded'"
            : "e.starttls_status IN ('notOffered', 'refused')",
      );
    }
    if (filter.hostKeyType) {
      where.push("EXISTS (SELECT 1 FROM crypto_endpoint_host_keys ek JOIN crypto_host_keys k ON k.id = ek.host_key_id WHERE ek.endpoint_id = e.id AND k.type = ?)");
      params.push(filter.hostKeyType);
    }
    if (filter.q) {
      where.push(
        "(e.address LIKE ? ESCAPE '\\' OR e.service LIKE ? ESCAPE '\\' OR e.servername LIKE ? ESCAPE '\\' OR c.subject LIKE ? ESCAPE '\\' OR d.sys_name LIKE ? ESCAPE '\\' OR e.ssh_banner LIKE ? ESCAPE '\\')",
      );
      const pattern = like(filter.q);
      params.push(pattern, pattern, pattern, pattern, pattern, pattern);
    }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const total =
      this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM (${CryptoStore.ENDPOINT_SELECT} ${clause})`, params)?.n ?? 0;
    const rows = this.db.all<EndpointJoinRow>(
      `${CryptoStore.ENDPOINT_SELECT} ${clause} ORDER BY e.tls DESC, e.ssh DESC, e.address, e.port, e.transport LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );
    const known = new Map<number, PublicCertificate>();
    return { items: rows.map((row) => this.endpointToPublic(row, known)), total };
  }

  endpoint(id: number): (PublicCryptoEndpoint & { chain: PublicCertificate[] }) | undefined {
    const row = this.db.get<EndpointJoinRow>(
      `${CryptoStore.ENDPOINT_SELECT} WHERE e.id = ?`,
      [id],
    );
    if (!row) return undefined;
    return { ...this.endpointToPublic(row), chain: this.chain(id) };
  }

  /** The certificates an endpoint sends, its own first. Pass one map to every call of a listing, so each certificate is read once. */
  chain(endpointId: number, known?: Map<number, PublicCertificate>): PublicCertificate[] {
    return this.db
      .all<CertificateRow>(
        `SELECT c.* FROM crypto_endpoint_certificates ec JOIN crypto_certificates c ON c.id = ec.certificate_id
          WHERE ec.endpoint_id = ? ORDER BY ec.position`,
        [endpointId],
      )
      .map((cert) => this.certificateToPublic(cert, undefined, known));
  }

  certificates(filter: CertificateFilter, offset: number, limit: number): { items: PublicCertificate[]; total: number } {
    const where: string[] = [];
    const params: (string | number)[] = [];
    const scope = endpointScope(filter);
    if (scope.sql) {
      where.push(`c.id IN (SELECT ec.certificate_id FROM crypto_endpoint_certificates ec JOIN crypto_endpoints e ON e.id = ec.endpoint_id ${scope.sql})`);
      params.push(...scope.params);
    }
    if (filter.keyType) {
      where.push("c.key_type = ?");
      params.push(filter.keyType);
    }
    if (filter.expiresBefore) {
      where.push("c.not_after < ?");
      params.push(filter.expiresBefore);
    }
    if (filter.expiresAfter) {
      where.push("c.not_after >= ?");
      params.push(filter.expiresAfter);
    }
    if (filter.selfSigned !== undefined) {
      where.push("c.self_signed = ?");
      params.push(filter.selfSigned ? 1 : 0);
    }
    if (filter.q) {
      where.push("(c.subject LIKE ? ESCAPE '\\' OR c.issuer LIKE ? ESCAPE '\\' OR c.sans LIKE ? ESCAPE '\\' OR c.fingerprint LIKE ? ESCAPE '\\')");
      const pattern = like(filter.q);
      params.push(pattern, pattern, pattern, pattern);
    }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const total = this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM crypto_certificates c ${clause}`, params)?.n ?? 0;
    const rows = this.db.all<CertificateRow & { endpoint_count: number }>(
      `SELECT c.*, (SELECT COUNT(DISTINCT endpoint_id) FROM crypto_endpoint_certificates WHERE certificate_id = c.id) AS endpoint_count
         FROM crypto_certificates c ${clause} ORDER BY c.not_after, c.subject_cn LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );
    return { items: rows.map((row) => this.certificateToPublic(row, row.endpoint_count)), total };
  }

  /**
   * One certificate and every endpoint that sends it (#101): where in each chain it sits (0 is the leaf), with the
   * endpoint's network and device, as the Certificates tab's Details shows them.
   */
  certificate(id: number): { certificate: PublicCertificate; endpoints: CertificateEndpoint[] } | undefined {
    const row = this.db.get<CertificateRow>("SELECT * FROM crypto_certificates WHERE id = ?", [id]);
    if (!row) return undefined;
    const rows = this.db.all<{
      id: number;
      network_id: number;
      network_name: string | null;
      address: string;
      port: number;
      transport: string;
      service: string;
      servername: string;
      device_id: number | null;
      device_name: string | null;
      device_interface: string;
      position: number;
      last_seen_at: string;
    }>(
      `SELECT e.id, e.network_id, n.name AS network_name, e.address, e.port, e.transport, e.service, e.servername, d.id AS device_id,
          ${nameSql("d")} AS device_name, ${ownerInterfaceSql("d", "e.address")} AS device_interface, MIN(ec.position) AS position, e.last_seen_at
         FROM crypto_endpoint_certificates ec
         JOIN crypto_endpoints e ON e.id = ec.endpoint_id
         LEFT JOIN networks n ON n.id = e.network_id
         LEFT JOIN devices d ON d.id = ${ownerSql("e.address", "e.network_id")}
        WHERE ec.certificate_id = ?
        GROUP BY e.id
        ORDER BY MIN(ec.position), n.name, e.address, e.port, e.transport`,
      [id],
    );
    const endpoints = rows.map((item) => ({
      id: item.id,
      networkId: item.network_id,
      networkName: item.network_name ?? "",
      address: item.address,
      port: item.port,
      transport: item.transport as Transport,
      service: item.service,
      servername: item.servername,
      device: item.device_id !== null ? { id: item.device_id, name: item.device_name ?? "", interface: item.device_interface } : null,
      heldBy: item.device_id === null ? sharedBy(this.db, item.network_id, item.address) : [],
      position: item.position,
      lastSeenAt: item.last_seen_at,
    }));
    return { certificate: this.certificateToPublic(row, endpoints.length), endpoints };
  }

  /**
   * The SHA-256 of a certificate's public key (its SubjectPublicKeyInfo), by certificate: the same for every
   * certificate that holds the same key (#183). Undefined where Node cannot read the key. Kept once worked out,
   * by the certificate's fingerprint, which names its bytes for good.
   */
  publicKeyIds(): (certificateId: number) => string | undefined {
    const read = (id: number): string | undefined => {
      const row = this.db.get<{ der: string; fingerprint: string }>("SELECT der, fingerprint FROM crypto_certificates WHERE id = ?", [id]);
      if (!row) return undefined;
      let found = this.#publicKeyIds.get(row.fingerprint);
      if (found === undefined) {
        try {
          found = createHash("sha256").update(new X509Certificate(Buffer.from(row.der, "base64")).publicKey.export({ type: "spki", format: "der" })).digest("hex");
        } catch {
          found = "";
        }
        this.#publicKeyIds.set(row.fingerprint, found);
      }
      return found || undefined;
    };
    const cache = new Map<number, string | undefined>();
    return (id) => {
      if (!cache.has(id)) cache.set(id, read(id));
      return cache.get(id);
    };
  }

  readonly #publicKeyIds = new Map<string, string>();

  /** When each network's last crypto scan that ran to its end finished. */
  lastCompletedScans(): Map<number, string> {
    const rows = this.db.all<{ network_id: number; at: string }>("SELECT network_id, MAX(finished_at) AS at FROM crypto_scans WHERE status = 'completed' GROUP BY network_id");
    return new Map(rows.map((row) => [row.network_id, row.at]));
  }

  /** The certificate's DER as PEM, for download. */
  certificatePem(id: number): { pem: string; commonName: string } | undefined {
    const row = this.db.get<{ der: string; subject_cn: string }>("SELECT der, subject_cn FROM crypto_certificates WHERE id = ?", [id]);
    if (!row || !row.der) return undefined;
    return { pem: `-----BEGIN CERTIFICATE-----\n${row.der.match(/.{1,64}/g)!.join("\n")}\n-----END CERTIFICATE-----\n`, commonName: row.subject_cn };
  }

  /** How many endpoints of these networks (none given: of all) are at an address no device holds, or several do: they are at no site. */
  withoutDevice(networkIds?: readonly number[]): number {
    return this.db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM crypto_endpoints e WHERE ${networkIds ? "e.network_id IN (SELECT value FROM json_each(?)) AND " : ""}${ownerSql("e.address", "e.network_id")} IS NULL`,
      networkIds ? [JSON.stringify(networkIds)] : [],
    )!.n;
  }

  summary(filter: { networkId?: number; site?: string } = {}, now = Date.now(), expiringDays = 30): CryptoSummary {
    const { networkId, site } = filter;
    const { sql: scope, params } = endpointScope(filter);
    const counts =
      this.db.get<{
        endpoints: number;
        tls: number;
        legacy: number;
        pq: number;
        tls13: number;
        untrusted: number;
        ssh: number;
        sshPq: number;
        sshLegacy: number;
        starttls: number;
        starttlsUp: number;
        starttlsMissing: number;
        kex: number;
        kexPq: number;
        ike: number;
        ikePq: number;
        ikeV1: number;
        dtls: number;
        quic: number;
      }>(
        `SELECT COUNT(*) AS endpoints, COALESCE(SUM(e.tls), 0) AS tls,
            COALESCE(SUM(CASE WHEN e.tls = 1 AND EXISTS (SELECT 1 FROM json_each(e.tls_versions) WHERE value IN ('SSLv3', 'TLSv1', 'TLSv1.1', 'DTLSv1')) THEN 1 ELSE 0 END), 0) AS legacy,
            COALESCE(SUM(CASE WHEN EXISTS (SELECT 1 FROM json_each(e.groups) WHERE json_extract(value, '$.postQuantum') = 1) THEN 1 ELSE 0 END), 0) AS pq,
            COALESCE(SUM(CASE WHEN EXISTS (SELECT 1 FROM json_each(e.tls_versions) WHERE value = 'TLSv1.3') THEN 1 ELSE 0 END), 0) AS tls13,
            COALESCE(SUM(CASE WHEN e.tls = 1 AND ${JUDGED} AND e.trusted = 0 THEN 1 ELSE 0 END), 0) AS untrusted,
            COALESCE(SUM(e.ssh), 0) AS ssh,
            COALESCE(SUM(CASE WHEN e.ssh = 1 AND e.ssh_post_quantum = 1 THEN 1 ELSE 0 END), 0) AS sshPq,
            COALESCE(SUM(CASE WHEN e.ssh = 1 AND e.ssh_legacy <> '[]' THEN 1 ELSE 0 END), 0) AS sshLegacy,
            COALESCE(SUM(CASE WHEN e.starttls_status <> '' THEN 1 ELSE 0 END), 0) AS starttls,
            COALESCE(SUM(CASE WHEN e.starttls_status = 'upgraded' THEN 1 ELSE 0 END), 0) AS starttlsUp,
            COALESCE(SUM(CASE WHEN e.starttls_status IN ('notOffered', 'refused') THEN 1 ELSE 0 END), 0) AS starttlsMissing,
            COALESCE(SUM(CASE WHEN (e.tls = 1 AND e.negotiated <> '{}') OR (e.ssh = 1 AND e.ssh_algorithms <> '{}') THEN 1
                              WHEN e.ike <> '' THEN CASE WHEN json_extract(e.ike, '$.chosen') IS NOT NULL THEN 1 ELSE 0 END ELSE 0 END), 0) AS kex,
            COALESCE(SUM(CASE WHEN (e.tls = 1 AND e.negotiated <> '{}' AND EXISTS (SELECT 1 FROM json_each(e.groups) WHERE json_extract(value, '$.postQuantum') = 1))
                                OR (e.ssh = 1 AND e.ssh_post_quantum = 1) THEN 1
                              WHEN e.ike <> '' THEN CASE WHEN json_extract(e.ike, '$.chosen') IS NOT NULL AND json_extract(e.ike, '$.postQuantum') = 1 THEN 1 ELSE 0 END ELSE 0 END), 0) AS kexPq,
            COALESCE(SUM(CASE WHEN e.ike <> '' THEN 1 ELSE 0 END), 0) AS ike,
            COALESCE(SUM(CASE WHEN e.ike <> '' THEN CASE WHEN json_extract(e.ike, '$.postQuantum') = 1 THEN 1 ELSE 0 END ELSE 0 END), 0) AS ikePq,
            COALESCE(SUM(CASE WHEN e.ike <> '' THEN CASE WHEN EXISTS (SELECT 1 FROM json_each(e.ike, '$.versions') WHERE value = 'IKEv1') THEN 1 ELSE 0 END ELSE 0 END), 0) AS ikeV1,
            COALESCE(SUM(CASE WHEN e.transport = 'udp' AND e.tls = 1 AND e.quic_versions = '' THEN 1 ELSE 0 END), 0) AS dtls,
            COALESCE(SUM(CASE WHEN e.quic_versions <> '' THEN 1 ELSE 0 END), 0) AS quic
           FROM crypto_endpoints e ${scope}`,
        params,
      ) ?? { endpoints: 0, tls: 0, legacy: 0, pq: 0, tls13: 0, untrusted: 0, ssh: 0, sshPq: 0, sshLegacy: 0, starttls: 0, starttlsUp: 0, starttlsMissing: 0, kex: 0, kexPq: 0, ike: 0, ikePq: 0, ikeV1: 0, dtls: 0, quic: 0 };
    const hostKeys =
      this.db.get<{ n: number }>(
        `SELECT COUNT(DISTINCT ek.host_key_id) AS n FROM crypto_endpoint_host_keys ek JOIN crypto_endpoints e ON e.id = ek.endpoint_id ${scope}`,
        params,
      )?.n ?? 0;
    const certScope = scope ? `WHERE c.id IN (SELECT ec.certificate_id FROM crypto_endpoint_certificates ec JOIN crypto_endpoints e ON e.id = ec.endpoint_id ${scope})` : "";
    const nowText = new Date(now).toISOString();
    const soon = new Date(now + expiringDays * DAY).toISOString();
    const certs =
      this.db.get<{ total: number; expired: number; soon: number; self: number }>(
        `SELECT COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN c.not_after < ? THEN 1 ELSE 0 END), 0) AS expired,
            COALESCE(SUM(CASE WHEN c.not_after >= ? AND c.not_after < ? THEN 1 ELSE 0 END), 0) AS soon,
            COALESCE(SUM(c.self_signed), 0) AS self
           FROM crypto_certificates c ${certScope}`,
        [nowText, nowText, soon, ...params],
      ) ?? { total: 0, expired: 0, soon: 0, self: 0 };
    const certificateKeys = this.db
      .all<{ type: string; count: number }>(`SELECT c.key_type AS type, COUNT(*) AS count FROM crypto_certificates c ${certScope} GROUP BY c.key_type ORDER BY count DESC, type`, params)
      .map((row) => ({ ...row, postQuantum: isPostQuantumKeyType(row.type) }));
    const hostKeyTypes = this.db
      .all<{ type: string; count: number }>(
        `SELECT k.type AS type, COUNT(DISTINCT k.id) AS count FROM crypto_host_keys k
           JOIN crypto_endpoint_host_keys ek ON ek.host_key_id = k.id JOIN crypto_endpoints e ON e.id = ek.endpoint_id ${scope}
          GROUP BY k.type ORDER BY count DESC, type`,
        params,
      )
      .map((row) => ({ ...row, postQuantum: isPostQuantumKeyType(row.type) }));
    const last = this.db.get<CryptoScanRow>(`SELECT * FROM crypto_scans ${networkId ? "WHERE network_id = ?" : ""} ORDER BY id DESC LIMIT 1`, networkId ? [networkId] : []);
    return {
      endpoints: counts.endpoints,
      withoutDevice: site ? this.withoutDevice(networkId ? [networkId] : undefined) : null,
      tlsEndpoints: counts.tls,
      certificates: certs.total,
      expired: certs.expired,
      expiringSoon: certs.soon,
      expiringDays,
      selfSigned: certs.self,
      untrusted: counts.untrusted,
      legacyTls: counts.legacy,
      postQuantum: counts.pq,
      tls13: counts.tls13,
      sshEndpoints: counts.ssh,
      sshPostQuantum: counts.sshPq,
      sshLegacy: counts.sshLegacy,
      hostKeys,
      starttlsEndpoints: counts.starttls,
      starttlsUpgraded: counts.starttlsUp,
      starttlsMissing: counts.starttlsMissing,
      ikeEndpoints: counts.ike,
      ikePostQuantum: counts.ikePq,
      ikeV1: counts.ikeV1,
      dtlsEndpoints: counts.dtls,
      quicEndpoints: counts.quic,
      readiness: { keyExchange: { endpoints: counts.kex, postQuantum: counts.kexPq }, certificateKeys, hostKeys: hostKeyTypes },
      lastScan: last ? this.scanToPublic(last) : null,
    };
  }
}
