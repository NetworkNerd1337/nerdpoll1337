import { identify } from "../mibs/vendors.js";
import { underAny } from "../mibs/platforms.js";
import { bytesToIpv6, ipFamily } from "./ip.js";
import type { SnmpClient } from "./snmp.js";
import { refused } from "./cliTables.js";
import { addressCell, cell, numberCell, readColumn, readColumns } from "./tables.js";

/**
 * The IPsec tunnels of a router or a firewall (#334): who is at the other end, whether the tunnel is up, and what it
 * runs with. Read from the vendors' MIBs, and over SSH from their show commands. What a device does not say is left
 * empty, never guessed. A key or an SPI is never read into anything: the commands that print keys are not used.
 *
 * Cipher, hash, and group names are the ones crypto scans use (crypto/ike.ts).
 */
export type IpsecSuite = { encryption: string; integrity: string };

export type IpsecTunnelSnapshot = {
  source: "snmp" | "ssh";
  /** The device's own name for it: the VPN, the phase 1, or the tunnel interface. "" when it has none. */
  name: string;
  /** The tunnel interface, or the port the tunnel leaves by, where the device says one. */
  interface: string;
  /** This end's address. "" when the device does not say. */
  localAddress: string;
  /** The other end's address: the VPN gateway there. */
  remoteAddress: string;
  /** 0 when the device does not say. */
  ikeVersion: 0 | 1 | 2;
  /** What the IKE SA runs with. The group is the number IANA gave it. */
  ike: IpsecSuite & { group: number | null };
  /** What protects the traffic. */
  esp: IpsecSuite;
  /** null when the device does not say. */
  up: boolean | null;
};

/** A cipher by the name crypto scans use, from any vendor's spelling: `esp-256-aes`, `aes-256-gcm`, `AES-CBC, keysize: 256`, `3des-cbc`, `G256`. "" for one NerdPoll does not know. */
export function cipherName(text: string): string {
  const name = text.toLowerCase();
  if (/3des|des3/.test(name)) return "3DES";
  if (/\bnull\b|esp-null/.test(name)) return "NULL";
  if (/chacha/.test(name)) return "CHACHA20-POLY1305";
  const size = /(128|192|256)/.exec(name)?.[1];
  if (/gmac/.test(name)) return "NULL";
  if (/gcm|^g\d/.test(name)) return `AES-GCM${size ? `-${size}` : ""}`;
  if (/ccm|^c\d/.test(name)) return `AES-CCM${size ? `-${size}` : ""}`;
  // IOS's plain esp-aes is AES with a 128-bit key.
  if (/aes|^a\d/.test(name)) return `AES-CBC-${size ?? "128"}`;
  if (/\bdes\b|esp-des|^des/.test(name)) return "DES";
  return "";
}

/** A hash by the name crypto scans use: `hmac-sha256-128`, `esp-sha-hmac`, `SHA512`. "" for one NerdPoll does not know, and for none. */
export function hashName(text: string): string {
  const name = text.toLowerCase();
  if (/md5/.test(name)) return "MD5";
  const sha2 = /sha(?:-?2)?-?_?(256|384|512)/.exec(name)?.[1];
  if (sha2) return `SHA2-${sha2}`;
  return /sha/.test(name) ? "SHA1" : "";
}

const NO_SUITE: IpsecSuite = { encryption: "", integrity: "" };
const tunnel = (facts: Partial<IpsecTunnelSnapshot> & Pick<IpsecTunnelSnapshot, "source" | "remoteAddress">): IpsecTunnelSnapshot => ({
  name: "",
  interface: "",
  localAddress: "",
  ikeVersion: 0,
  ike: { ...NO_SUITE, group: null },
  esp: { ...NO_SUITE },
  up: null,
  ...facts,
});

const isAddress = (text: string): boolean => ipFamily(text) !== 0 && text !== "0.0.0.0" && text !== "::";

/** Fill what one reading of a tunnel leaves out from another. */
function fill(into: IpsecTunnelSnapshot, from: IpsecTunnelSnapshot): void {
  into.name ||= from.name;
  into.interface ||= from.interface;
  into.localAddress ||= from.localAddress;
  into.ikeVersion ||= from.ikeVersion;
  into.ike.encryption ||= from.ike.encryption;
  into.ike.integrity ||= from.ike.integrity;
  into.ike.group ??= from.ike.group;
  into.esp.encryption ||= from.esp.encryption;
  into.esp.integrity ||= from.esp.integrity;
  into.up = into.up || from.up || (into.up ?? from.up);
}

/** One entry for each tunnel: its phase 2 pairs, which a device lists one by one, are one tunnel, up when one of them is. */
function joined(items: IpsecTunnelSnapshot[]): IpsecTunnelSnapshot[] {
  const out = new Map<string, IpsecTunnelSnapshot>();
  for (const item of items) {
    if (!isAddress(item.remoteAddress)) continue;
    const key = `${item.name}|${item.interface}|${item.localAddress}|${item.remoteAddress}`;
    const known = out.get(key);
    if (known) fill(known, item);
    else out.set(key, { ...item, ike: { ...item.ike }, esp: { ...item.esp } });
  }
  return [...out.values()].slice(0, MAX_TUNNELS);
}

/** Far more than a VPN hub has, so that a device that answers without end cannot fill the database. */
export const MAX_TUNNELS = 5000;

/**
 * What SNMP and SSH say of the same device's tunnels, as one list: a tunnel both name, by its far end and this end's
 * address, is the SSH one with what only SNMP says. undefined when neither read them.
 */
export function mergeTunnels(snmp: IpsecTunnelSnapshot[] | undefined, ssh: IpsecTunnelSnapshot[] | undefined): IpsecTunnelSnapshot[] | undefined {
  if (!snmp || !ssh) return ssh ?? snmp;
  const out = ssh.map((item) => ({ ...item, ike: { ...item.ike }, esp: { ...item.esp } }));
  for (const item of snmp) {
    const same = out.filter((own) => own.remoteAddress === item.remoteAddress && (!own.localAddress || !item.localAddress || own.localAddress === item.localAddress));
    // The names tell two tunnels to one gateway apart, where both readings have them.
    const named = same.filter((own) => own.name !== "" && own.name === item.name);
    const targets = named.length > 0 ? named : same;
    if (targets.length === 0) out.push(item);
    else for (const own of targets) fill(own, item);
  }
  return out;
}

// --- SNMP ---

const E = "1.3.6.1.4.1";
/** CISCO-IPSEC-FLOW-MONITOR-MIB: cikeTunnelTable and cipSecTunnelTable. They list the tunnels that are active. */
const CISCO_IKE = `${E}.9.9.171.1.2.3.1`;
const CISCO_IPSEC = `${E}.9.9.171.1.3.2.1`;
/** DiffHellmanGrp, EncryptAlgo, IkeHashAlgo, and AuthAlgo. A number the MIB does not name, as newer software answers, is not guessed. */
const CISCO_GROUP: Record<number, number> = { 2: 1, 3: 2 };
const CISCO_CIPHER: Record<number, string> = { 2: "DES", 3: "3DES" };
const CISCO_HASH: Record<number, string> = { 2: "MD5", 3: "SHA1" };

async function cisco(client: SnmpClient): Promise<IpsecTunnelSnapshot[] | null> {
  const [ike, ipsec] = await Promise.all([readColumn(client, `${CISCO_IKE}.8`), readColumn(client, `${CISCO_IPSEC}.5`)]);
  if (!ike || !ipsec) return null;
  if (ike.size === 0 && ipsec.size === 0) return [];
  const [one, two] = await Promise.all([
    readColumns(client, { local: `${CISCO_IKE}.4`, group: `${CISCO_IKE}.11`, cipher: `${CISCO_IKE}.12`, hash: `${CISCO_IKE}.13`, status: `${CISCO_IKE}.35` }),
    readColumns(client, { ike: `${CISCO_IPSEC}.2`, local: `${CISCO_IPSEC}.4`, cipher: `${CISCO_IPSEC}.17`, hash: `${CISCO_IPSEC}.19`, status: `${CISCO_IPSEC}.51` }),
  ]);
  const phase1 = (index: string) => ({
    encryption: CISCO_CIPHER[numberCell(one.cipher.get(index)) ?? 0] ?? "",
    integrity: CISCO_HASH[numberCell(one.hash.get(index)) ?? 0] ?? "",
    group: CISCO_GROUP[numberCell(one.group.get(index)) ?? 0] ?? null,
  });
  const out: IpsecTunnelSnapshot[] = [];
  const used = new Set<string>();
  for (const [index, value] of ipsec) {
    const parent = String(numberCell(two.ike.get(index)) ?? "");
    used.add(parent);
    out.push(
      tunnel({
        source: "snmp",
        localAddress: addressCell(two.local.get(index)),
        remoteAddress: addressCell(value),
        ike: phase1(parent),
        esp: { encryption: CISCO_CIPHER[numberCell(two.cipher.get(index)) ?? 0] ?? "", integrity: CISCO_HASH[numberCell(two.hash.get(index)) ?? 0] ?? "" },
        up: numberCell(two.status.get(index)) === 1,
      }),
    );
  }
  // An IKE SA with no IPsec tunnel under it carries nothing.
  for (const [index, value] of ike) {
    const remoteAddress = addressCell(value);
    if (used.has(index) || out.some((item) => item.remoteAddress === remoteAddress)) continue;
    out.push(tunnel({ source: "snmp", localAddress: addressCell(one.local.get(index)), remoteAddress, ike: phase1(index), up: false }));
  }
  return out;
}

/** FORTINET-FORTIGATE-MIB fgVpnTunTable, one row for each phase 2. It says no algorithm. */
const FORTI = `${E}.12356.101.12.2.2.1`;
async function fortigate(client: SnmpClient): Promise<IpsecTunnelSnapshot[] | null> {
  const remotes = await readColumn(client, `${FORTI}.4`);
  if (!remotes?.size) return remotes && [];
  const read = await readColumns(client, { name: `${FORTI}.2`, local: `${FORTI}.6`, status: `${FORTI}.20` });
  return [...remotes].map(([index, value]) => {
    const name = cell(read.name.get(index));
    const status = numberCell(read.status.get(index));
    // A FortiGate's route-based tunnel is an interface with the name of its phase 1.
    return tunnel({ source: "snmp", name, interface: name, localAddress: addressCell(read.local.get(index)), remoteAddress: addressCell(value), up: status === 2 ? true : status === 1 ? false : null });
  });
}

/** JUNIPER-IPSEC-FLOW-MON-MIB: jnxIkeTunnelMonTable (index address type, address, SA) and jnxIpSecTunnelMonTable (the same). */
const JNX = `${E}.2636.3.52.1`;
const JNX_IKE = `${JNX}.1.2.1`;
const JNX_IPSEC = `${JNX}.2.2.1`;
const JNX_CIPHER: Record<number, string> = { 1: "DES", 2: "3DES", 3: "NULL", 4: "AES-CBC-128", 5: "AES-CBC-192", 6: "AES-CBC-256", 7: "AES-GCM-128", 8: "AES-GCM-192", 9: "AES-GCM-256", 10: "CHACHA20-POLY1305" };
const JNX_HASH: Record<number, string> = { 1: "MD5", 2: "SHA1", 3: "SHA2-256", 4: "SHA2-384", 5: "SHA2-512" };

/** The far gateway's address in a table index: its type, its length, the address, and the SA's own number. */
function gatewayAt(index: string): string {
  const parts = index.split(".").map(Number);
  let bytes = parts.slice(1, -1);
  if (bytes.length === (bytes[0] ?? -1) + 1) bytes = bytes.slice(1);
  if (bytes.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) return "";
  return bytes.length === 4 ? bytes.join(".") : bytes.length === 16 ? bytesToIpv6(bytes) : "";
}

async function juniper(client: SnmpClient): Promise<IpsecTunnelSnapshot[] | null> {
  const [ike, ipsec] = await Promise.all([readColumn(client, `${JNX_IKE}.6`), readColumn(client, `${JNX_IPSEC}.5`)]);
  if (!ike || !ipsec) return null;
  if (ike.size === 0 && ipsec.size === 0) return [];
  const [one, two] = await Promise.all([
    readColumns(client, { local: `${JNX_IKE}.5`, mode: `${JNX_IKE}.15`, cipher: `${JNX_IKE}.17`, hash: `${JNX_IKE}.18` }),
    readColumns(client, { name: `${JNX_IPSEC}.25` }),
  ]);
  const phase1 = [...ike].map(([index, state]) => {
    const mode = numberCell(one.mode.get(index));
    return tunnel({
      source: "snmp",
      localAddress: addressCell(one.local.get(index)),
      remoteAddress: gatewayAt(index),
      ikeVersion: mode === 3 ? 2 : mode === 1 || mode === 2 ? 1 : 0,
      ike: { encryption: JNX_CIPHER[numberCell(one.cipher.get(index)) ?? 0] ?? "", integrity: JNX_HASH[numberCell(one.hash.get(index)) ?? 0] ?? "", group: null },
      up: numberCell(state) === 1 ? null : false,
    });
  });
  // The IPsec table holds the tunnels that are up. A pair of SAs is in it for each traffic selector.
  const up = [...ipsec].map(([index, local]) => tunnel({ source: "snmp", name: cell(two.name.get(index)), localAddress: addressCell(local), remoteAddress: gatewayAt(index), up: true }));
  for (const item of up) for (const sa of phase1) if (sa.remoteAddress === item.remoteAddress && sa.localAddress === item.localAddress) fill(item, { ...sa, up: null });
  return [...up, ...phase1.filter((sa) => !up.some((item) => item.remoteAddress === sa.remoteAddress)).map((sa) => ({ ...sa, up: false }))];
}

/** A device's IPsec tunnels over SNMP, or undefined when it has no MIB for them NerdPoll knows, or did not answer for it. */
export async function collectIpsec(client: SnmpClient, system: { sysObjectId: string; sysDescr: string }): Promise<IpsecTunnelSnapshot[] | undefined> {
  const { platform } = identify(system.sysObjectId, system.sysDescr);
  const read = underAny(system.sysObjectId, [`${E}.9`])
    ? /IOS|ASA|FTD/.test(platform)
      ? await cisco(client)
      : null
    : underAny(system.sysObjectId, [`${E}.12356.101.1`, `${E}.12356.15`])
      ? await fortigate(client)
      : underAny(system.sysObjectId, [`${E}.2636`])
        ? await juniper(client)
        : null;
  return read ? joined(read) : undefined;
}

// --- SSH ---

const lines = (text: string | undefined): string[] => (text ?? "").replace(/\r/g, "").split("\n");
const answered = (text: string | undefined): boolean => text !== undefined && text.trim() !== "" && !refused(text);

const HASH_WORD = /sha|md5/;

/** IOS: `show crypto ipsec sa` has the tunnels, `show crypto ikev2 sa` and `show crypto isakmp sa` who runs which IKE. */
export function parseIosIpsec([ipsec, ikev2, isakmp]: (string | undefined)[]): IpsecTunnelSnapshot[] | undefined {
  if (!answered(ipsec) && !answered(ikev2) && !answered(isakmp)) return undefined;
  const out: IpsecTunnelSnapshot[] = [];
  let port = "";
  let local = "";
  let now: IpsecTunnelSnapshot | null = null;
  for (const line of lines(answered(ipsec) ? ipsec : "")) {
    const own = /^interface: (\S+)/.exec(line);
    if (own) [port, local, now] = [own[1]!, "", null];
    local = /local addr:? (\S+)/.exec(line)?.[1] ?? local;
    const peer = /current_peer:? ([0-9a-fA-F.:]+?)(?:\s|:\d+$|$)/.exec(line)?.[1];
    if (peer) out.push((now = tunnel({ source: "ssh", interface: port, name: port, localAddress: isAddress(local) ? local : "", remoteAddress: peer, up: false })));
    const suite = /^\s*transform: (.+?),?\s*$/.exec(line)?.[1];
    if (!suite || !now) continue;
    now.up = true;
    // `esp-256-aes esp-sha256-hmac`: the cipher first, then the hash. An AEAD cipher has none.
    const words = suite.split(/[\s,]+/).filter(Boolean);
    now.esp = { encryption: now.esp.encryption || cipherName(words.filter((word) => !HASH_WORD.test(word)).join(" ")), integrity: now.esp.integrity || hashName(words.find((word) => HASH_WORD.test(word)) ?? "") };
  }
  const phase1: IpsecTunnelSnapshot[] = [];
  now = null;
  for (const line of lines(answered(ikev2) ? ikev2 : "")) {
    const sa = /^\s*\d+\s+([0-9a-fA-F.:]+)\/\d+\s+([0-9a-fA-F.:]+)\/\d+\s+\S+\s+(\S+)/.exec(line);
    if (sa) phase1.push((now = tunnel({ source: "ssh", localAddress: sa[1]!, remoteAddress: sa[2]!, ikeVersion: 2, up: false })));
    const suite = /Encr: ([^,]+(?:, keysize: \d+)?),.*?Hash: ([^,]+), DH Grp:\s*(\d+)/.exec(line);
    if (suite && now) now.ike = { encryption: cipherName(suite[1]!), integrity: hashName(suite[2]!), group: Number(suite[3]) };
  }
  for (const line of lines(answered(isakmp) ? isakmp : "")) {
    // `dst src state conn-id status`: which of the two is this device, the state does not say.
    const sa = /^\s*([0-9.]+)\s+([0-9.]+)\s+([A-Z]+_[A-Z_]+)\s+\d+\s+(ACTIVE|\S+)/.exec(line);
    if (!sa || /deleted/i.test(line)) continue;
    const mine = new Set(out.map((item) => item.localAddress));
    const [localAddress, remoteAddress] = mine.has(sa[1]!) ? [sa[1]!, sa[2]!] : mine.has(sa[2]!) ? [sa[2]!, sa[1]!] : ["", ""];
    if (remoteAddress) phase1.push(tunnel({ source: "ssh", localAddress, remoteAddress, ikeVersion: 1, up: false }));
  }
  return joined([...out.map((item) => withPhase1(item, phase1)), ...phase1.filter((sa) => !out.some((item) => item.remoteAddress === sa.remoteAddress))]);
}

/** A tunnel with what the IKE SA between the same two gateways says. */
function withPhase1(item: IpsecTunnelSnapshot, phase1: IpsecTunnelSnapshot[]): IpsecTunnelSnapshot {
  for (const sa of phase1) {
    if (sa.remoteAddress === item.remoteAddress && (!sa.localAddress || !item.localAddress || sa.localAddress === item.localAddress)) fill(item, { ...sa, up: null });
  }
  return item;
}

/** Junos: `show security ipsec security-associations detail`, and the same of `ike`. */
export function parseJunosIpsec([ipsec, ike]: (string | undefined)[]): IpsecTunnelSnapshot[] | undefined {
  if (!answered(ipsec) && !answered(ike)) return undefined;
  const out: IpsecTunnelSnapshot[] = [];
  let now: IpsecTunnelSnapshot | null = null;
  for (const line of lines(answered(ipsec) ? ipsec : "")) {
    const head = /^\s*ID: \d+.*?(?:VPN Name: (\S+))?\s*$/.exec(line);
    if (head) out.push((now = tunnel({ source: "ssh", name: (head[1] ?? "").replace(/,$/, ""), remoteAddress: "" })));
    if (!now) continue;
    const ends = /Local Gateway: ([0-9a-fA-F.:]+), Remote Gateway: ([0-9a-fA-F.:]+)/.exec(line);
    if (ends) [now.localAddress, now.remoteAddress] = [ends[1]!, ends[2]!];
    const version = /Version: IKEv([12])/.exec(line)?.[1];
    if (version) now.ikeVersion = Number(version) as 1 | 2;
    now.interface ||= /Bind-interface: (\S+?),?(?:\s|$)/.exec(line)?.[1] ?? "";
    // Only an SA that is installed has these lines.
    const suite = /Protocol: ESP, Authentication: ([^,]+), Encryption: ([^,]+)/.exec(line);
    if (suite) {
      now.esp = { encryption: cipherName(suite[2]!), integrity: hashName(suite[1]!) };
      now.up = true;
    }
  }
  for (const item of out) item.up ??= false;
  const phase1: IpsecTunnelSnapshot[] = [];
  now = null;
  for (const line of lines(answered(ike) ? ike : "")) {
    const head = /^\s*IKE peer ([0-9a-fA-F.:]+),/.exec(line);
    if (head) phase1.push((now = tunnel({ source: "ssh", remoteAddress: head[1]!, up: false })));
    if (!now) continue;
    const mode = /Exchange type: (\S+?),?(?:\s|$)/.exec(line)?.[1];
    if (mode) now.ikeVersion = /IKEv2/i.test(mode) ? 2 : 1;
    now.localAddress ||= /Local: ([0-9a-fA-F.:]+?):\d+, Remote:/.exec(line)?.[1] ?? "";
    // The flow's own SAs repeat these words further down: the first is the IKE SA's.
    now.ike.integrity ||= hashName(/^\s*Authentication\s*: (\S+)/.exec(line)?.[1] ?? "");
    now.ike.encryption ||= cipherName(/^\s*Encryption\s*: (\S+)/.exec(line)?.[1] ?? "");
    const group = /Diffie-Hellman group\s*: DH-group-(\d+)/i.exec(line)?.[1];
    if (group) now.ike.group ??= Number(group);
  }
  return joined([...out.map((item) => withPhase1(item, phase1)), ...phase1.filter((sa) => !out.some((item) => item.remoteAddress === sa.remoteAddress))]);
}

/** FortiOS `get vpn ipsec tunnel summary`: name, far end, and how many of its phase 2 pairs are up. */
export function parseFortiIpsec([summary]: (string | undefined)[]): IpsecTunnelSnapshot[] | undefined {
  if (summary === undefined || refused(summary) || /command parse error|command fail/i.test(summary)) return undefined;
  return joined(
    lines(summary).flatMap((line) => {
      const row = /^\s*'([^']+)'\s+(\S+):\d+\s+selectors\(total,up\):\s*(\d+)\/(\d+)/.exec(line);
      return row ? [tunnel({ source: "ssh", name: row[1]!, interface: row[1]!, remoteAddress: row[2]!, up: Number(row[4]) > 0 })] : [];
    }),
  );
}

/** PAN-OS `show vpn ipsec-sa`, whose tunnels are up, and `show vpn ike-sa`. */
export function parsePanosIpsec([ipsec, ike]: (string | undefined)[]): IpsecTunnelSnapshot[] | undefined {
  if (!answered(ipsec) && !answered(ike)) return undefined;
  const out: IpsecTunnelSnapshot[] = [];
  for (const line of lines(answered(ipsec) ? ipsec : "")) {
    // The algorithms can have spaces in them, so the row is read up to the two SPIs, which are left where they are.
    const row = /^\s*\S+\s+\d+\s+([0-9a-fA-F.:]+)\s+(\S+?)\((\S+?)\)\s+ESP\/(.+?)\s+[0-9A-Fa-f]{8}\s+[0-9A-Fa-f]{8}\s/.exec(line);
    if (!row) continue;
    const [encryption = "", integrity = ""] = row[4]!.split("/").map((part) => part.trim());
    out.push(tunnel({ source: "ssh", name: row[2]!, remoteAddress: row[1]!, esp: { encryption: cipherName(encryption), integrity: hashName(integrity) }, up: true }));
  }
  const phase1: IpsecTunnelSnapshot[] = [];
  let version: 0 | 1 | 2 = 0;
  for (const line of lines(answered(ike) ? ike : "")) {
    const section = /IKEv([12])\b.*SAs?\b/i.exec(line)?.[1];
    if (section) version = Number(section) as 1 | 2;
    const row = /^\s*\S+\s+([0-9a-fA-F.:]+)\s+(\S+)\s+(?:Init|Resp)\s+\S+\s+\w+\/\s*DH\s*(\d+)\/\s*(\w+)\/\s*(\w*)/.exec(line);
    if (row) phase1.push(tunnel({ source: "ssh", name: row[2]!, remoteAddress: row[1]!, ikeVersion: version, ike: { encryption: cipherName(row[4]!), integrity: hashName(row[5]!), group: Number(row[3]) }, up: false }));
  }
  return joined([...out.map((item) => withPhase1(item, phase1)), ...phase1.filter((sa) => !out.some((item) => item.remoteAddress === sa.remoteAddress))]);
}
