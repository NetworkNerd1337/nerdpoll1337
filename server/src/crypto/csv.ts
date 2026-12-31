/**
 * The crypto inventory as CSV (#91): endpoints, certificates, and findings,
 * one row each, for a spreadsheet or a script. RFC 4180: comma-separated,
 * CRLF line ends, a field in double quotes when it holds a comma, a quote,
 * or a line break, with quotes doubled. What a device sent (a banner, a
 * certificate's subject) is never read as a formula: a field that starts with
 * `=`, `+`, `-`, `@`, a tab, or a carriage return gets a leading `'`, as
 * OWASP's advice on CSV injection says. A number is written as it is: a
 * negative number of days left is not a formula.
 */
import { acceptedCells } from "../acceptances/store.js";
import { FINDING_RULES, type CryptoFinding } from "./findings.js";
import type { PublicCertificate, PublicCryptoEndpoint } from "./store.js";
import { versionText } from "./tls.js";

type Cell = string | number | boolean | null | undefined;

const RULES = new Map(FINDING_RULES.map((rule) => [rule.id, rule]));
const DAY = 86_400_000;

export function csvField(value: Cell): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return String(value);
  let text = typeof value === "boolean" ? (value ? "yes" : "no") : value;
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(header: string[], rows: Cell[][]): string {
  return [header, ...rows].map((row) => row.map(csvField).join(",")).join("\r\n") + "\r\n";
}

const version = (name: string) => versionText(name);

function protocolOf(endpoint: PublicCryptoEndpoint): string {
  if (endpoint.ike) return "IKE";
  if (endpoint.ssh) return "SSH";
  if (endpoint.quic) return "QUIC";
  if (endpoint.transport === "udp") return endpoint.tls ? "DTLS" : "other";
  if (endpoint.starttls && endpoint.starttls.status !== "upgraded") return "plain text";
  if (endpoint.tls) return endpoint.starttls ? "STARTTLS" : "TLS";
  return "other";
}

export function endpointsCsv(endpoints: PublicCryptoEndpoint[]): string {
  const header = [
    "network",
    "device",
    "address",
    "port",
    "transport",
    "service",
    "protocol",
    "starttls",
    "tls_versions",
    "negotiated_version",
    "negotiated_suite",
    "negotiated_group",
    "post_quantum",
    "groups",
    "suites",
    "trusted",
    "trust_error",
    "name_matches",
    "certificate_subject",
    "certificate_fingerprint_sha256",
    "certificate_not_after",
    "certificate_key",
    "ssh_software",
    "ssh_kex",
    "ssh_host_key_algorithms",
    "ssh_ciphers",
    "ssh_macs",
    "ssh_legacy",
    "ssh_host_keys",
    "ike_versions",
    "ike_chosen",
    "ike_encryption",
    "ike_prf",
    "ike_integrity",
    "ike_key_exchange",
    "ike_v1_chosen",
    "ike_v1_weakest",
    "note",
    "last_seen",
    "device_interface",
    "held_by",
  ];
  const rows = endpoints.map((e) => {
    const cert = e.certificate;
    const postQuantum = e.ike ? e.ike.postQuantum : e.ssh ? e.sshPostQuantum : e.groups.some((group) => group.postQuantum);
    const ike = e.ike;
    const v1 = (item: { encr: string; hash: string; group: string; auth: string } | null | undefined) => (item ? `${item.encr} ${item.hash} ${item.group} ${item.auth}` : "");
    return [
      e.networkName,
      e.device?.name,
      e.address,
      e.port,
      e.transport,
      e.service,
      protocolOf(e),
      e.starttls ? `${e.starttls.label}: ${e.starttls.status}` : "",
      e.tlsVersions.map(version).join(" "),
      e.negotiated ? version(e.negotiated.version) : "",
      e.negotiated?.suite,
      e.negotiated?.group,
      e.tls || e.ssh || ike?.chosen ? postQuantum : "",
      e.groups.map((group) => group.name).join(" "),
      e.suites.map((suite) => `${version(suite.version)} ${suite.standardName}`).join("; "),
      e.negotiated || cert ? e.trusted : "",
      e.trustError,
      (e.negotiated || cert) && e.servername ? e.nameMatches : "",
      cert?.subject,
      cert?.fingerprint,
      cert?.notAfter,
      cert ? [cert.keyType, cert.keyBits ?? "", cert.keyCurve].filter((part) => part !== "").join(" ") : "",
      e.sshSoftware,
      e.sshAlgorithms?.kex.join(" "),
      e.sshAlgorithms?.hostKey.join(" "),
      e.sshAlgorithms?.ciphers.join(" "),
      e.sshAlgorithms?.macs.join(" "),
      e.sshLegacy.join(" "),
      e.hostKeys.map((key) => `${key.type} ${key.fingerprint}`).join("; "),
      ike?.versions.join(" "),
      ike?.chosen ? [ike.chosen.encr, ike.chosen.prf, ike.chosen.integ, ike.chosen.ke, ...ike.chosen.addke].filter(Boolean).join(" ") : "",
      ike?.accepted.encr.join(" "),
      ike?.accepted.prf.join(" "),
      ike?.accepted.integ.join(" "),
      ike ? [...ike.accepted.ke, ...ike.accepted.addke].join("; ") : "",
      v1(ike?.v1?.chosen),
      v1(ike?.v1?.weak),
      e.note,
      e.lastSeenAt,
      e.device?.interface,
      e.heldBy.map((device) => device.name).join(" | "),
    ];
  });
  return toCsv(header, rows);
}

export function certificatesCsv(certificates: PublicCertificate[], now: number): string {
  const header = [
    "common_name",
    "subject",
    "subject_alternative_names",
    "issuer",
    "serial",
    "fingerprint_sha256",
    "not_before",
    "not_after",
    "days_left",
    "key_type",
    "key_bits",
    "key_curve",
    "signature_algorithm",
    "self_signed",
    "certificate_authority",
    "endpoints",
    "first_seen",
    "last_seen",
  ];
  const rows = certificates.map((cert) => [
    cert.commonName,
    cert.subject,
    cert.sans.join(" "),
    cert.issuer,
    cert.serial,
    cert.fingerprint,
    cert.notBefore,
    cert.notAfter,
    Math.floor((Date.parse(cert.notAfter) - now) / DAY),
    cert.keyType,
    cert.keyBits,
    cert.keyCurve,
    cert.signatureAlgorithm,
    cert.selfSigned,
    cert.isCa,
    cert.endpointCount,
    cert.firstSeenAt,
    cert.lastSeenAt,
  ]);
  return toCsv(header, rows);
}

export function findingsCsv(findings: CryptoFinding[]): string {
  const header = ["severity", "rule", "title", "about", "detail", "network", "device", "certificate_fingerprint_sha256", "fix", "source", "device_interface", "held_by", "accepted_by", "accepted_at", "accepted_reason", "accepted_until"];
  const rows = findings.map((finding) => {
    const rule = RULES.get(finding.rule);
    return [
      finding.severity,
      finding.rule,
      finding.title,
      finding.label,
      finding.detail,
      finding.networkName,
      finding.device?.name,
      finding.target.kind === "certificate" ? finding.target.fingerprint : "",
      rule?.fix,
      rule?.source,
      finding.device?.interface,
      finding.heldBy.map((device) => device.name).join(" | "),
      ...acceptedCells(finding.accepted),
    ];
  });
  return toCsv(header, rows);
}
