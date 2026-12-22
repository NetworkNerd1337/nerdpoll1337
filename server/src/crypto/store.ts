import type { Database } from "../db/database.js";
import { nowIso } from "../db/database.js";
import type { CertificateFacts, TlsGroupFound, TlsSuiteFound } from "./tls.js";

export type CryptoScanStatus = "queued" | "running" | "completed" | "failed" | "cancelled";
export type CryptoScope = "all" | "devices";

export type CryptoScanRow = {
  id: number;
  network_id: number;
  scope: CryptoScope;
  trigger: "manual";
  requested_by: string;
  status: CryptoScanStatus;
  hosts_total: number;
  hosts_done: number;
  ports_per_host: number;
  connections: number;
  open_ports: number;
  tls_endpoints: number;
  certificates: number;
  error: string;
  log: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
};

export type PublicCryptoScan = {
  id: number;
  networkId: number;
  networkName: string;
  scope: CryptoScope;
  trigger: "manual";
  requestedBy: string;
  status: CryptoScanStatus;
  hostsTotal: number;
  hostsDone: number;
  portsPerHost: number;
  connections: number;
  openPorts: number;
  tlsEndpoints: number;
  certificates: number;
  error: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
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
  last_scan_id: number | null;
  first_seen_at: string;
  last_seen_at: string;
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
  service: string;
  servername: string;
  /** The device whose management address this is, if NerdPoll knows one. */
  device: { id: number; name: string } | null;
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
  lastScanId: number | null;
  firstSeenAt: string;
  lastSeenAt: string;
};

export type EndpointFilter = {
  networkId?: number;
  deviceId?: number;
  address?: string;
  port?: number;
  /** A version the endpoint takes, or "legacy": TLS 1.0 or 1.1. */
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
  /** Free text: address, service, name, or certificate subject. */
  q?: string;
};

export type CertificateFilter = { networkId?: number; keyType?: string; expiresBefore?: string; expiresAfter?: string; selfSigned?: boolean; q?: string };

export type CryptoSummary = {
  endpoints: number;
  tlsEndpoints: number;
  certificates: number;
  expired: number;
  expiringIn30Days: number;
  selfSigned: number;
  untrusted: number;
  /** Endpoints that still accept TLS 1.0 or 1.1. */
  legacyTls: number;
  /** Endpoints that accept a post-quantum key exchange group. */
  postQuantum: number;
  tls13: number;
  lastScan: PublicCryptoScan | null;
};

export type EndpointRecord = {
  networkId: number;
  scanId: number;
  address: string;
  port: number;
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
};

const MAX_LOG = 64 * 1024;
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

export class CryptoStore {
  constructor(private readonly db: Database) {}

  // --- scans -----------------------------------------------------------------

  createScan(networkId: number, scope: CryptoScope, requestedBy: string): CryptoScanRow {
    const { lastInsertRowid } = this.db.run(
      "INSERT INTO crypto_scans (network_id, scope, trigger, requested_by, status, created_at) VALUES (?, ?, 'manual', ?, 'queued', ?)",
      [networkId, scope, requestedBy, nowIso()],
    );
    return this.scan(lastInsertRowid)!;
  }

  scan(id: number): CryptoScanRow | undefined {
    return this.db.get<CryptoScanRow>("SELECT * FROM crypto_scans WHERE id = ?", [id]);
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
      certificates: row.certificates,
      error: row.error,
      createdAt: row.created_at,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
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

  startScan(id: number, hostsTotal: number, portsPerHost: number): void {
    this.db.run("UPDATE crypto_scans SET status = 'running', started_at = ?, hosts_total = ?, ports_per_host = ? WHERE id = ?", [
      nowIso(),
      hostsTotal,
      portsPerHost,
      id,
    ]);
  }

  progress(id: number, fields: { hostsDone: number; connections: number; openPorts: number; tlsEndpoints: number; certificates: number }): void {
    this.db.run(
      "UPDATE crypto_scans SET hosts_done = ?, connections = ?, open_ports = ?, tls_endpoints = ?, certificates = ? WHERE id = ?",
      [fields.hostsDone, fields.connections, fields.openPorts, fields.tlsEndpoints, fields.certificates, id],
    );
  }

  appendLog(id: number, lines: string[]): void {
    if (lines.length === 0) return;
    const row = this.db.get<{ log: string }>("SELECT log FROM crypto_scans WHERE id = ?", [id]);
    if (!row) return;
    let log = row.log + lines.map((line) => `${new Date().toISOString().slice(11, 19)} ${line}\n`).join("");
    if (log.length > MAX_LOG) log = `[earlier lines trimmed]\n${log.slice(log.length - MAX_LOG)}`;
    this.db.run("UPDATE crypto_scans SET log = ? WHERE id = ?", [log, id]);
  }

  finishScan(id: number, status: Exclude<CryptoScanStatus, "queued" | "running">, error = ""): void {
    this.db.run("UPDATE crypto_scans SET status = ?, finished_at = ?, error = ? WHERE id = ?", [status, nowIso(), error.slice(0, 1000), id]);
  }

  /** On start: a crypto scan left queued or running by a stopped process is marked failed. */
  failInterrupted(): number {
    return this.db.run(
      "UPDATE crypto_scans SET status = 'failed', finished_at = ?, error = 'NerdPoll stopped while this scan was running.' WHERE status IN ('queued', 'running')",
      [nowIso()],
    ).changes;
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
        record.scanId,
        seenAt,
      ];
      const existing = this.db.get<{ id: number }>("SELECT id FROM crypto_endpoints WHERE network_id = ? AND address = ? AND port = ?", [
        record.networkId,
        record.address,
        record.port,
      ]);
      let id: number;
      if (existing) {
        id = existing.id;
        this.db.run(
          `UPDATE crypto_endpoints SET service = ?, servername = ?, tls = ?, note = ?, tls_versions = ?, suites = ?, groups = ?, alpn = ?,
             negotiated = ?, trusted = ?, trust_error = ?, name_matches = ?, handshakes = ?, incomplete = ?, last_scan_id = ?, last_seen_at = ?
           WHERE id = ?`,
          [...values, id],
        );
        this.db.run("DELETE FROM crypto_endpoint_certificates WHERE endpoint_id = ?", [id]);
      } else {
        id = this.db.run(
          `INSERT INTO crypto_endpoints (service, servername, tls, note, tls_versions, suites, groups, alpn, negotiated, trusted, trust_error,
             name_matches, handshakes, incomplete, last_scan_id, last_seen_at, network_id, address, port, first_seen_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [...values, record.networkId, record.address, record.port, seenAt],
        ).lastInsertRowid;
      }
      record.chain.forEach((facts, position) => {
        this.db.run("INSERT INTO crypto_endpoint_certificates (endpoint_id, position, certificate_id) VALUES (?, ?, ?)", [
          id,
          position,
          this.certificateId(facts, seenAt),
        ]);
      });
      return id;
    });
  }

  /** After a host is scanned in full: what an earlier scan found there and this one did not is gone. */
  forgetMissing(networkId: number, address: string, scanId: number): number {
    return this.db.run("DELETE FROM crypto_endpoints WHERE network_id = ? AND address = ? AND (last_scan_id IS NULL OR last_scan_id <> ?)", [
      networkId,
      address,
      scanId,
    ]).changes;
  }

  /** Certificates no endpoint sends any more. */
  pruneCertificates(): number {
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

  private certificateToPublic(row: CertificateRow, endpointCount?: number): PublicCertificate {
    return {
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
  }

  private endpointToPublic(row: EndpointRow & { network_name: string | null; device_id: number | null; device_name: string | null }): PublicCryptoEndpoint {
    const leaf = this.db.get<CertificateRow>(
      `SELECT c.* FROM crypto_endpoint_certificates ec JOIN crypto_certificates c ON c.id = ec.certificate_id
        WHERE ec.endpoint_id = ? AND ec.position = 0`,
      [row.id],
    );
    const negotiated = json<{ version?: string; suite?: string; group?: string }>(row.negotiated, {});
    return {
      id: row.id,
      networkId: row.network_id,
      networkName: row.network_name ?? "",
      address: row.address,
      port: row.port,
      service: row.service,
      servername: row.servername,
      device: row.device_id !== null ? { id: row.device_id, name: row.device_name ?? "" } : null,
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
      certificate: leaf ? this.certificateToPublic(leaf) : null,
      lastScanId: row.last_scan_id,
      firstSeenAt: row.first_seen_at,
      lastSeenAt: row.last_seen_at,
    };
  }

  private static ENDPOINT_SELECT = `SELECT e.*, n.name AS network_name, d.id AS device_id,
      COALESCE(NULLIF(d.sys_name, ''), NULLIF(d.hostname, ''), d.management_ip) AS device_name
    FROM crypto_endpoints e
    LEFT JOIN networks n ON n.id = e.network_id
    LEFT JOIN devices d ON d.management_ip = e.address
    LEFT JOIN crypto_endpoint_certificates leaf ON leaf.endpoint_id = e.id AND leaf.position = 0
    LEFT JOIN crypto_certificates c ON c.id = leaf.certificate_id`;

  endpoints(filter: EndpointFilter, offset: number, limit: number): { items: PublicCryptoEndpoint[]; total: number } {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (filter.networkId) {
      where.push("e.network_id = ?");
      params.push(filter.networkId);
    }
    if (filter.deviceId) {
      where.push("d.id = ?");
      params.push(filter.deviceId);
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
    if (filter.tlsVersion === "legacy") {
      where.push("EXISTS (SELECT 1 FROM json_each(e.tls_versions) WHERE value IN ('TLSv1', 'TLSv1.1'))");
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
      where.push(filter.trusted ? "e.tls = 1 AND e.trusted = 1" : "e.tls = 1 AND e.negotiated <> '{}' AND e.trusted = 0");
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
    if (filter.q) {
      where.push("(e.address LIKE ? ESCAPE '\\' OR e.service LIKE ? ESCAPE '\\' OR e.servername LIKE ? ESCAPE '\\' OR c.subject LIKE ? ESCAPE '\\' OR d.sys_name LIKE ? ESCAPE '\\')");
      const pattern = like(filter.q);
      params.push(pattern, pattern, pattern, pattern, pattern);
    }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const total =
      this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM (${CryptoStore.ENDPOINT_SELECT} ${clause})`, params)?.n ?? 0;
    const rows = this.db.all<EndpointRow & { network_name: string | null; device_id: number | null; device_name: string | null }>(
      `${CryptoStore.ENDPOINT_SELECT} ${clause} ORDER BY e.tls DESC, e.address, e.port LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );
    return { items: rows.map((row) => this.endpointToPublic(row)), total };
  }

  endpoint(id: number): (PublicCryptoEndpoint & { chain: PublicCertificate[] }) | undefined {
    const row = this.db.get<EndpointRow & { network_name: string | null; device_id: number | null; device_name: string | null }>(
      `${CryptoStore.ENDPOINT_SELECT} WHERE e.id = ?`,
      [id],
    );
    if (!row) return undefined;
    const chain = this.db
      .all<CertificateRow>(
        `SELECT c.* FROM crypto_endpoint_certificates ec JOIN crypto_certificates c ON c.id = ec.certificate_id
          WHERE ec.endpoint_id = ? ORDER BY ec.position`,
        [id],
      )
      .map((cert) => this.certificateToPublic(cert));
    return { ...this.endpointToPublic(row), chain };
  }

  certificates(filter: CertificateFilter, offset: number, limit: number): { items: PublicCertificate[]; total: number } {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (filter.networkId) {
      where.push("c.id IN (SELECT ec.certificate_id FROM crypto_endpoint_certificates ec JOIN crypto_endpoints e ON e.id = ec.endpoint_id WHERE e.network_id = ?)");
      params.push(filter.networkId);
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

  /** The certificate's DER as PEM, for download. */
  certificatePem(id: number): { pem: string; commonName: string } | undefined {
    const row = this.db.get<{ der: string; subject_cn: string }>("SELECT der, subject_cn FROM crypto_certificates WHERE id = ?", [id]);
    if (!row || !row.der) return undefined;
    return { pem: `-----BEGIN CERTIFICATE-----\n${row.der.match(/.{1,64}/g)!.join("\n")}\n-----END CERTIFICATE-----\n`, commonName: row.subject_cn };
  }

  summary(networkId: number | undefined, now = Date.now()): CryptoSummary {
    const scope = networkId ? "WHERE e.network_id = ?" : "";
    const params = networkId ? [networkId] : [];
    const counts =
      this.db.get<{ endpoints: number; tls: number; legacy: number; pq: number; tls13: number; untrusted: number }>(
        `SELECT COUNT(*) AS endpoints, COALESCE(SUM(e.tls), 0) AS tls,
            COALESCE(SUM(CASE WHEN e.tls = 1 AND EXISTS (SELECT 1 FROM json_each(e.tls_versions) WHERE value IN ('TLSv1', 'TLSv1.1')) THEN 1 ELSE 0 END), 0) AS legacy,
            COALESCE(SUM(CASE WHEN EXISTS (SELECT 1 FROM json_each(e.groups) WHERE json_extract(value, '$.postQuantum') = 1) THEN 1 ELSE 0 END), 0) AS pq,
            COALESCE(SUM(CASE WHEN EXISTS (SELECT 1 FROM json_each(e.tls_versions) WHERE value = 'TLSv1.3') THEN 1 ELSE 0 END), 0) AS tls13,
            COALESCE(SUM(CASE WHEN e.tls = 1 AND e.negotiated <> '{}' AND e.trusted = 0 THEN 1 ELSE 0 END), 0) AS untrusted
           FROM crypto_endpoints e ${scope}`,
        params,
      ) ?? { endpoints: 0, tls: 0, legacy: 0, pq: 0, tls13: 0, untrusted: 0 };
    const certScope = networkId
      ? "WHERE c.id IN (SELECT ec.certificate_id FROM crypto_endpoint_certificates ec JOIN crypto_endpoints e ON e.id = ec.endpoint_id WHERE e.network_id = ?)"
      : "";
    const nowText = new Date(now).toISOString();
    const soon = new Date(now + 30 * DAY).toISOString();
    const certs =
      this.db.get<{ total: number; expired: number; soon: number; self: number }>(
        `SELECT COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN c.not_after < ? THEN 1 ELSE 0 END), 0) AS expired,
            COALESCE(SUM(CASE WHEN c.not_after >= ? AND c.not_after < ? THEN 1 ELSE 0 END), 0) AS soon,
            COALESCE(SUM(c.self_signed), 0) AS self
           FROM crypto_certificates c ${certScope}`,
        [nowText, nowText, soon, ...params],
      ) ?? { total: 0, expired: 0, soon: 0, self: 0 };
    const last = this.db.get<CryptoScanRow>(`SELECT * FROM crypto_scans ${networkId ? "WHERE network_id = ?" : ""} ORDER BY id DESC LIMIT 1`, params);
    return {
      endpoints: counts.endpoints,
      tlsEndpoints: counts.tls,
      certificates: certs.total,
      expired: certs.expired,
      expiringIn30Days: certs.soon,
      selfSigned: certs.self,
      untrusted: counts.untrusted,
      legacyTls: counts.legacy,
      postQuantum: counts.pq,
      tls13: counts.tls13,
      lastScan: last ? this.scanToPublic(last) : null,
    };
  }
}
