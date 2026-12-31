import { CLOUD_SQL } from "../cloud/model.js";
import type { Database } from "../db/database.js";
import { deviceFieldSql } from "../devices/filter.js";
import { deviceTunnels, suiteText, tunnelName, tunnelsOf } from "../devices/ipsec.js";

/**
 * The crypto NerdPoll already knows from discovery (#89), shown beside what
 * crypto scans see and marked as such. Nothing here sends a packet: it is
 * read from what discovery stored. Never a secret: the SNMPv3 protocols a
 * device answered with, not the passphrases; a host key's fingerprint.
 *
 *  - snmp: the SNMP version and, for SNMPv3, the security level and the
 *    authentication and privacy protocols of the credential a device
 *    answered.
 *  - sshHostKey: the host key discovery pinned when it signed in over SSH,
 *    and whether a crypto scan of the address saw the same key.
 *  - ipsec: the IKE version a cloud provider reports for a VPN tunnel
 *    (GCP Cloud VPN today), and what a router's or firewall's own tunnels run
 *    with (#334).
 */
export type KnownCryptoKind = "snmp" | "sshHostKey" | "ipsec";
export type KnownTone = "ok" | "warn" | "bad" | "";

export type KnownCrypto = {
  kind: KnownCryptoKind;
  device: { id: number; name: string };
  networkId: number;
  networkName: string;
  /** What it is about: SNMPv3, SNMP v2c, SSH host key, or the tunnel's name. */
  subject: string;
  /** What NerdPoll knows: protocols, a fingerprint, an IKE version. */
  detail: string;
  /** ok: current practice; warn: weak or past its time; bad: no protection. */
  tone: KnownTone;
  /** Why it has that tone. Empty when ok. */
  advice: string;
};

export type KnownFilter = { networkId?: number; site?: string; deviceId?: number; kind?: KnownCryptoKind };

const AUTH: Record<string, string> = { md5: "MD5", sha: "SHA-1", sha224: "SHA-224", sha256: "SHA-256", sha384: "SHA-384", sha512: "SHA-512" };
const PRIV: Record<string, string> = { des: "DES", aes: "AES-128", aes256b: "AES-256 (Blumenthal)", aes256r: "AES-256 (Reeder)" };

type DeviceRow = {
  id: number;
  name: string;
  network_id: number;
  network_name: string | null;
  snmp_version: string;
  ssh_host_key: string;
  polled_via: string;
  snmp_level: string | null;
  auth_protocol: string | null;
  priv_protocol: string | null;
};

/** What an SNMP version and SNMPv3 credential protect, and how well. */
export function snmpKnown(version: string, level: string | null, auth: string | null, priv: string | null): { subject: string; detail: string; tone: KnownTone; advice: string } {
  if (version === "v2c" || version === "v1") {
    return {
      subject: `SNMP ${version}`,
      detail: "Community string, sent in clear text; no encryption",
      tone: "bad",
      advice: "Anyone on the path can read the community and the answers. Move the device to SNMPv3 with authPriv.",
    };
  }
  const authText = auth ? (AUTH[auth] ?? auth) : "";
  const privText = priv ? (PRIV[priv] ?? priv) : "";
  if (level === "noAuthNoPriv") {
    return { subject: "SNMPv3", detail: "noAuthNoPriv: no authentication, no encryption", tone: "bad", advice: "Use authPriv: noAuthNoPriv protects nothing." };
  }
  if (level === "authNoPriv") {
    return {
      subject: "SNMPv3",
      detail: `authNoPriv: ${authText} authentication, no encryption`,
      tone: "warn",
      advice: "The answers travel in clear text. Use authPriv with AES.",
    };
  }
  const weak = [auth === "md5" || auth === "sha" ? `${authText} authentication` : "", priv === "des" ? "DES privacy" : ""].filter(Boolean);
  return {
    subject: "SNMPv3",
    detail: `authPriv: ${authText || "unknown"} authentication, ${privText || "unknown"} privacy`,
    tone: weak.length ? "warn" : "ok",
    advice: weak.length ? `${weak.join(" and ")} ${weak.length === 1 ? "is past its" : "are past their"} time. Prefer SHA-256 or stronger and AES.` : "",
  };
}

/** A credential's rating: what the crypto inventory says of a device that answers to it. Null when it is not for SNMP. */
export function credentialProtection(credential: { kind: string; snmp_level: string | null; auth_protocol: string | null; priv_protocol: string | null }): ReturnType<typeof snmpKnown> | null {
  if (credential.kind !== "snmp_v2c" && credential.kind !== "snmp_v3") return null;
  return snmpKnown(credential.kind === "snmp_v2c" ? "v2c" : "v3", credential.snmp_level, credential.auth_protocol, credential.priv_protocol);
}

/** The SNMP credential each of these devices answered to (#264), for an administrator: the one to replace. */
function snmpCredentials(db: Database, deviceIds: number[]): Map<number, { id: number; name: string }> {
  const ids = [...new Set(deviceIds)];
  if (ids.length === 0) return new Map();
  const rows = db.all<{ device_id: number; id: number; name: string }>(
    `SELECT d.id AS device_id, c.id, c.name FROM devices d JOIN credentials c ON c.id = d.snmp_credential_id WHERE d.id IN (${ids.map(() => "?").join(", ")})`,
    ids,
  );
  return new Map(rows.map((row) => [row.device_id, { id: row.id, name: row.name }]));
}

/** Rows about a device's SNMP, each with its credential for an administrator, and with null for anyone else. */
export function withCredentials<T>(db: Database, rows: T[], deviceOf: (row: T) => number | null, admin: boolean): (T & { credential: { id: number; name: string } | null })[] {
  const found = admin ? snmpCredentials(db, rows.flatMap((row) => deviceOf(row) ?? [])) : new Map<number, never>();
  return rows.map((row) => ({ ...row, credential: found.get(deviceOf(row) ?? 0) ?? null }));
}

export function knownCrypto(db: Database, filter: KnownFilter): KnownCrypto[] {
  const where: string[] = [];
  const params: (string | number)[] = [];
  const at = deviceFieldSql({ site: filter.site }, "d");
  where.push(...at.sql);
  params.push(...at.params);
  if (filter.networkId) {
    where.push("d.network_id = ?");
    params.push(filter.networkId);
  }
  if (filter.deviceId) {
    where.push("d.id = ?");
    params.push(filter.deviceId);
  }
  const clause = where.length ? `AND ${where.join(" AND ")}` : "";
  const devices = db.all<DeviceRow>(
    `SELECT d.id, COALESCE(NULLIF(d.sys_name, ''), NULLIF(d.hostname, ''), d.management_ip) AS name, d.network_id, n.name AS network_name,
        d.snmp_version, d.ssh_host_key, d.polled_via, c.snmp_level, c.auth_protocol, c.priv_protocol
       FROM devices d
       LEFT JOIN networks n ON n.id = d.network_id
       LEFT JOIN credentials c ON c.id = d.snmp_credential_id
      WHERE 1 = 1 ${clause}
      ORDER BY name COLLATE NOCASE, d.id`,
    params,
  );
  // What crypto scans saw at each pinned device's address, read once for all of them (#108): one query a device
  // took minutes on a network of tens of thousands of devices.
  const scannedKeys = new Map<number, string[]>();
  if (!filter.kind || filter.kind === "sshHostKey") {
    const rows = db.all<{ device_id: number; fingerprint: string }>(
      `SELECT d.id AS device_id, k.fingerprint FROM devices d
         JOIN crypto_endpoints e ON e.address = d.management_ip AND e.network_id = d.network_id
         JOIN crypto_endpoint_host_keys ek ON ek.endpoint_id = e.id
         JOIN crypto_host_keys k ON k.id = ek.host_key_id
        WHERE d.ssh_host_key IS NOT NULL AND d.ssh_host_key <> '' ${clause}`,
      params,
    );
    for (const row of rows) scannedKeys.set(row.device_id, [...(scannedKeys.get(row.device_id) ?? []), row.fingerprint]);
  }
  const items: KnownCrypto[] = [];
  const base = (row: DeviceRow) => ({ device: { id: row.id, name: row.name }, networkId: row.network_id, networkName: row.network_name ?? "" });
  for (const row of devices) {
    if ((!filter.kind || filter.kind === "snmp") && row.snmp_version) {
      items.push({ kind: "snmp", ...base(row), ...snmpKnown(row.snmp_version, row.snmp_level, row.auth_protocol, row.priv_protocol) });
    }
    if ((!filter.kind || filter.kind === "sshHostKey") && row.ssh_host_key) {
      // Did a crypto scan of the device's address see the key discovery pinned?
      const scanned = scannedKeys.get(row.id) ?? [];
      const seen = scanned.includes(row.ssh_host_key);
      items.push({
        kind: "sshHostKey",
        ...base(row),
        subject: "SSH host key",
        detail: row.ssh_host_key,
        tone: scanned.length === 0 || seen ? "" : "warn",
        advice:
          scanned.length === 0
            ? "Pinned when discovery signed in over SSH. No crypto scan has read this address's host keys yet."
            : seen
              ? "Pinned when discovery signed in over SSH, and the last crypto scan saw the same key."
              : "Pinned when discovery signed in over SSH, but the last crypto scan saw other keys. If the key changed on purpose, forget it on the device's page.",
      });
    }
  }
  if (!filter.kind || filter.kind === "ipsec") {
    const tunnels = db.all<{ device_id: number; name: string; alias: string; device_name: string; network_id: number; network_name: string | null }>(
      `SELECT i.device_id, i.name, i.alias, COALESCE(NULLIF(d.sys_name, ''), NULLIF(d.hostname, ''), d.management_ip) AS device_name,
          d.network_id, n.name AS network_name
         FROM interfaces i
         JOIN devices d ON d.id = i.device_id
         LEFT JOIN networks n ON n.id = d.network_id
        WHERE d.polled_via IN ${CLOUD_SQL} AND i.alias LIKE '%IKEv%' ${clause}
        ORDER BY device_name COLLATE NOCASE, i.name`,
      params,
    );
    for (const tunnel of tunnels) {
      const version = /\bIKEv(\d)\b/.exec(tunnel.alias)?.[1];
      if (!version) continue;
      items.push({
        kind: "ipsec",
        device: { id: tunnel.device_id, name: tunnel.device_name },
        networkId: tunnel.network_id,
        networkName: tunnel.network_name ?? "",
        subject: `IPsec tunnel ${tunnel.name}`,
        detail: `IKEv${version}, as the cloud provider reports it`,
        tone: version === "1" ? "warn" : "ok",
        advice: version === "1" ? "IKEv1 is past its time. Move the tunnel to IKEv2." : "",
      });
    }
    // Tunnels between the devices themselves, each once: over both of its ends.
    const between = filter.deviceId ? tunnelsOf(db, filter.deviceId) : deviceTunnels(db, { networkId: filter.networkId, site: filter.site });
    for (const tunnel of between) {
      const suite = suiteText(tunnel);
      const weak = tunnel.weak.length > 0 && tunnel.state !== "down";
      items.push({
        kind: "ipsec",
        device: { id: tunnel.a.deviceId, name: tunnel.a.deviceName },
        networkId: tunnel.a.networkId ?? 0,
        networkName: tunnel.a.networkName,
        subject: `IPsec tunnel ${tunnelName(tunnel.a, tunnel.remoteAddress)} to ${tunnel.b?.deviceName ?? tunnel.remoteAddress}`,
        detail: `${suite || "Algorithms not known"}${tunnel.state === "unknown" ? "" : `, ${tunnel.state}`}, as the device reports it`,
        tone: weak ? "warn" : suite && tunnel.state !== "down" ? "ok" : "",
        advice: weak ? `Weak in use: ${tunnel.weak.join(", ")}. Move both ends to IKEv2 with AES, SHA-2, and group 14 or larger.` : "",
      });
    }
  }
  return items;
}
