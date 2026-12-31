/**
 * What NerdPoll holds about a host it has not polled (#201), as short lines a
 * model or a person can judge by. Everything here comes from the database: no
 * packet is sent.
 *
 * This is also all a provider is ever sent, so what must not leave is taken
 * out here, and the interface shows the same lines:
 * - IP addresses, and a MAC address but for its maker's part;
 * - a certificate's serial number, and any run of five or more digits, which in a device's name is its serial number;
 * - e-mail addresses;
 * - by choice, the names of hosts and domains;
 * - unless chosen, VLAN names and the descriptions of switch ports.
 */
import { quicVersionText } from "../crypto/quic.js";
import { createHash } from "node:crypto";
import { isIPv4, isIPv6 } from "node:net";
import type { CryptoStore, PublicCryptoEndpoint } from "../crypto/store.js";
import type { Database } from "../db/database.js";

export type ClueKind = "port" | "tls" | "certificate" | "names" | "ssh" | "starttls" | "ike" | "neighbor" | "switchport" | "mac";
export type Clue = { id: string; kind: ClueKind; text: string };
export type ClueOptions = { includeNames: boolean; /** VLAN names and port descriptions: the network's own words. */ includeLabels?: boolean };

/** The most clues, and characters of one, a question holds. */
export const MAX_CLUES = 40;
const MAX_TEXT = 300;
const MAX_NAMES = 8;

const TLS_LABEL: Record<string, string> = { SSLv3: "SSL 3.0", TLSv1: "TLS 1.0", "TLSv1.1": "TLS 1.1", "TLSv1.2": "TLS 1.2", "TLSv1.3": "TLS 1.3", DTLSv1: "DTLS 1.0", "DTLSv1.2": "DTLS 1.2", "DTLSv1.3": "DTLS 1.3" };

/** A host or domain name: labels with dots, the last of letters. A version such as 9.6p1 is not one. */
const DOMAIN = /(?<![\w.-])(?:\*\.)?(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?\.)+[a-z][a-z0-9-]{1,62}(?![\w-])/gi;

export function maskText(raw: string, options: ClueOptions): string {
  let text = raw
    // Control characters, and those that hide or reorder text, are not for a person or a model to read.
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "<email>")
    .replace(/(?<![0-9a-f])(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}(?![0-9a-f])/gi, "<mac>")
    .replace(/(?<![0-9a-f])[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}(?![0-9a-f])/gi, "<mac>")
    .replace(/[0-9a-f:.]*:[0-9a-f:.]*/gi, (part) => {
      const address = part.replace(/^:(?!:)|(?<!:):$|\.$/g, "");
      return isIPv6(address) ? part.replace(address, "<address>") : part;
    })
    .replace(/(?<![\d.])\d{1,3}(?:[.-]\d{1,3}){3}(?![\d.]*\d)/g, (part) => (isIPv4(part.replaceAll("-", ".")) ? "<address>" : part));
  if (!options.includeNames) text = text.replace(DOMAIN, "<name>");
  text = text.replace(/\d{5,}/g, "<number>").replace(/\s+/g, " ").trim();
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text;
}

/** `CN=a, O=b` without the parts that name one unit or person; without names, without its common name too. */
function subjectText(subject: string, options: ClueOptions): string {
  return subject
    .split(/,\s*(?=[A-Za-z0-9.]+=)|\n/)
    .map((part) => part.trim())
    .filter((part) => part && !/^(serialNumber|emailAddress|2\.5\.4\.5|postalCode|street|streetAddress|UID)=/i.test(part))
    .filter((part) => options.includeNames || !/^CN=/i.test(part))
    .join(", ");
}

function years(from: string, to: string): string {
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
  if (!Number.isFinite(days) || days <= 0) return "";
  return days >= 730 ? `valid for ${Math.round(days / 365)} years` : `valid for ${days} days`;
}

/** The maker's part of a MAC address, or nothing for one made up by software. */
export function makerPart(mac: string): string {
  const bytes = mac.toLowerCase().match(/[0-9a-f]{2}/g);
  if (!bytes || bytes.length !== 6 || Number.parseInt(bytes[0]!, 16) & 3) return "";
  return bytes.slice(0, 3).join(":");
}

function endpointClues(endpoint: PublicCryptoEndpoint, options: ClueOptions): { kind: ClueKind; text: string; once?: string }[] {
  const out: { kind: ClueKind; text: string; once?: string }[] = [];
  const port = `${endpoint.transport === "udp" ? "UDP" : "TCP"} ${endpoint.port}`;
  const service = endpoint.service ? ` (${endpoint.service})` : "";
  if (endpoint.ssh) {
    out.push({ kind: "ssh", text: `${port} SSH says: ${endpoint.sshBanner || "nothing"}` });
    const keys = [...new Set(endpoint.hostKeys.map((key) => `${key.type}${key.bits ? ` ${key.bits}` : ""}`))];
    if (keys.length > 0) out.push({ kind: "ssh", text: `${port} SSH host keys: ${keys.join(", ")}` });
  } else if (endpoint.ike) {
    out.push({ kind: "ike", text: `${port} answers ${endpoint.ike.versions.join(" and ") || "IKE"}: a VPN gateway` });
  } else if (endpoint.quic) {
    const names = [...endpoint.quic.map(quicVersionText), ...endpoint.tlsVersions.map((version) => TLS_LABEL[version] ?? version)].join(", ");
    out.push({ kind: "tls", text: `${port}${service} takes ${names || "QUIC"}${endpoint.alpn.length > 0 ? `; ALPN ${endpoint.alpn.join(", ")}` : ""}` });
  } else if (endpoint.tls) {
    const versions = endpoint.tlsVersions.map((version) => TLS_LABEL[version] ?? version).join(", ");
    out.push({ kind: "tls", text: `${port}${service} takes ${versions || (endpoint.transport === "udp" ? "DTLS" : "TLS")}${endpoint.alpn.length > 0 ? `; ALPN ${endpoint.alpn.join(", ")}` : ""}` });
  } else {
    out.push({ kind: "port", text: `${port}${service} is open, without TLS or SSH` });
  }
  if (endpoint.starttls) out.push({ kind: "starttls", text: `${port} speaks ${endpoint.starttls.label}${endpoint.starttls.status === "upgraded" ? " and takes STARTTLS" : ", without STARTTLS"}` });
  const cert = endpoint.certificate;
  if (cert) {
    const facts = [
      `subject ${subjectText(cert.subject, options) || "empty"}`,
      cert.selfSigned ? "self-signed" : `issuer ${subjectText(cert.issuer, { includeNames: true }) || "empty"}`,
      `${cert.keyType}${cert.keyBits ? ` ${cert.keyBits}` : ""} key`,
      years(cert.notBefore, cert.notAfter),
    ];
    // The same certificate on another port says nothing new.
    out.push({ kind: "certificate", text: `${port} certificate: ${facts.filter(Boolean).join("; ")}`, once: `cert ${cert.fingerprint}` });
    const names = cert.sans.map((name) => name.replace(/^(DNS|IP Address|URI|email):/i, "")).filter((name) => !isIPv4(name) && !isIPv6(name));
    if (options.includeNames && names.length > 0) {
      out.push({ kind: "names", text: `${port} certificate names: ${names.slice(0, MAX_NAMES).join(", ")}${names.length > MAX_NAMES ? `, and ${names.length - MAX_NAMES} more` : ""}`, once: `names ${cert.fingerprint}` });
    }
  }
  return out;
}

/** The clues about the host at this address, the most telling kinds first. */
export function cluesOf(db: Database, crypto: CryptoStore, networkId: number, address: string, options: ClueOptions): Clue[] {
  const found: { kind: ClueKind; text: string; once?: string }[] = [];
  const neighbors = db.all<{ protocol: string; remote_name: string; remote_platform: string; remote_capabilities: string }>(
    `SELECT DISTINCT n.protocol, n.remote_name, n.remote_platform, n.remote_capabilities FROM neighbors n JOIN devices d ON d.id = n.device_id
      WHERE n.remote_ip = ? AND d.network_id = ? ORDER BY n.id LIMIT 4`,
    [address, networkId],
  );
  for (const item of neighbors) {
    const facts = [item.remote_platform && `platform ${item.remote_platform}`, options.includeNames && item.remote_name && `name ${item.remote_name}`, item.remote_capabilities && `capabilities ${item.remote_capabilities}`].filter(Boolean);
    if (facts.length > 0) found.push({ kind: "neighbor", text: `A polled device next to it learned by ${item.protocol.toUpperCase()}: ${facts.join("; ")}` });
  }
  const learned = db.all<{ mac: string; alias: string; vlan: string }>(
    `SELECT DISTINCT e.mac, COALESCE(i.alias, '') AS alias, COALESCE(v.name, '') AS vlan FROM endpoints e JOIN devices d ON d.id = e.device_id
       LEFT JOIN interfaces i ON i.device_id = e.device_id AND i.name = e.interface LEFT JOIN vlans v ON v.device_id = e.device_id AND v.vlan_id = e.vlan
      WHERE d.network_id = ? AND instr(',' || e.ips || ',', ?) > 0 ORDER BY e.mac LIMIT 4`,
    [networkId, `,${address},`],
  );
  for (const part of new Set(learned.map((item) => makerPart(item.mac)).filter(Boolean))) found.push({ kind: "mac", text: `Its MAC address starts with ${part}, the part that names the maker` });
  if (options.includeLabels) {
    const described = db.all<{ alias: string }>(
      `SELECT DISTINCT i.alias FROM neighbors n JOIN devices d ON d.id = n.device_id JOIN interfaces i ON i.device_id = n.device_id AND i.name = n.local_interface
        WHERE n.remote_ip = ? AND d.network_id = ? ORDER BY n.id LIMIT 4`,
      [address, networkId],
    );
    for (const alias of new Set([...described, ...learned].map((item) => item.alias).filter(Boolean))) found.push({ kind: "switchport", text: `The switch port it is on is described as: ${alias}` });
    for (const vlan of new Set(learned.map((item) => item.vlan).filter(Boolean))) found.push({ kind: "switchport", text: `Its VLAN is named: ${vlan}` });
  }
  const endpoints = crypto.endpoints({ networkId, address }, 0, 200).items;
  for (const endpoint of endpoints) found.push(...endpointClues(endpoint, options));
  if (endpoints.length === 0) {
    // Little enough on its own, so it is said only of a host no crypto scan has looked at.
    const answer = db.get<{ answer: string }>("SELECT answer FROM answering_hosts WHERE network_id = ? AND address = ?", [networkId, address])?.answer;
    if (answer) found.push({ kind: "port", text: `Of its management ports, TCP ${answer.replaceAll(", ", ", TCP ")}. It takes no SNMP or SSH sign-in NerdPoll has` });
    if (learned.length > 0 && learned.every((item) => !makerPart(item.mac))) found.push({ kind: "mac", text: "Its MAC address was made up by software, as phones and virtual machines do" });
  }

  const order: ClueKind[] = ["neighbor", "certificate", "names", "ssh", "starttls", "ike", "switchport", "mac", "tls", "port"];
  const seen = new Set<string>();
  return found
    .filter((item) => {
      const key = item.once ?? item.text;
      return !seen.has(key) && seen.add(key);
    })
    .map((item, index) => ({ ...item, index }))
    .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.index - b.index)
    .slice(0, MAX_CLUES)
    .map((item, index) => ({ id: `c${index + 1}`, kind: item.kind, text: maskText(item.text, options) }));
}

/** Changes when what is known about a host changes, so an older suggestion can say so. */
export function cluesHash(clues: readonly Clue[]): string {
  return createHash("sha256").update(JSON.stringify(clues.map((clue) => clue.text).sort())).digest("hex").slice(0, 32);
}
