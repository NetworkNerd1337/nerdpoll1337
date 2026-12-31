import { createHash } from "node:crypto";
import { NO_SHARED_KEX, type CryptoProbe, type SshHelloOutcome } from "./probe.js";
import { hybridKex } from "./sshHybrid.js";

/**
 * SSH in the crypto inventory (#89). A crypto scan reads what an SSH server
 * offers from the first thing it sends: its identification line ("banner")
 * and its SSH_MSG_KEXINIT, the lists of algorithms it takes (RFC 4253,
 * section 7.1). NerdPoll sends its own identification line, SSH-2.0-NerdPoll_crypto,
 * so a server's log names it, and closes the connection after the KEXINIT:
 * no key exchange, no login. Host keys are read separately (probe.ts, sshHybrid.ts).
 *
 * This module only parses. It never throws on what a server sends: anything
 * malformed comes back as a result that says so, and the scan logs it and
 * moves on.
 */

/** The software name NerdPoll sends: its identification line is `SSH-2.0-NerdPoll_crypto`. */
export const SSH_IDENT = "NerdPoll_crypto";
export const SSH_BANNER = `SSH-2.0-${SSH_IDENT}`;

/** RFC 4253: an identification line is at most 255 characters with its CR LF. Servers may send other lines first. */
const MAX_LINE = 255;
const MAX_LINES_BEFORE = 20;
/** RFC 4253, section 6.1: a packet of 35000 bytes must be accepted; a KEXINIT is far smaller. */
const MAX_PACKET = 35_000;
const MSG_IGNORE = 2;
const MSG_DEBUG = 4;
const MSG_KEXINIT = 20;

export type SshAlgorithms = {
  kex: string[];
  hostKey: string[];
  /** Client to server, then any the server lists only for server to client. */
  ciphers: string[];
  macs: string[];
  compression: string[];
};

export type SshHello =
  | { state: "more" }
  | { state: "notSsh" }
  | { state: "malformed"; banner: string; detail: string }
  | { state: "done"; banner: string; algorithms: SshAlgorithms };

class Reader {
  offset = 0;
  constructor(private readonly buffer: Buffer) {}
  byte(): number {
    if (this.offset + 1 > this.buffer.length) throw new RangeError("ends early");
    return this.buffer[this.offset++]!;
  }
  uint32(): number {
    if (this.offset + 4 > this.buffer.length) throw new RangeError("ends early");
    const value = this.buffer.readUInt32BE(this.offset);
    this.offset += 4;
    return value;
  }
  bytes(length: number): Buffer {
    if (length < 0 || this.offset + length > this.buffer.length) throw new RangeError("ends early");
    const value = this.buffer.subarray(this.offset, this.offset + length);
    this.offset += length;
    return value;
  }
  string(): Buffer {
    return this.bytes(this.uint32());
  }
}

/** A name-list: comma-separated US-ASCII names, none empty (RFC 4251, section 5). */
function nameList(raw: Buffer, what: string): string[] {
  if (raw.length === 0) return [];
  const text = raw.toString("latin1");
  // Printable ASCII only, no spaces: anything else is not a name.
  if (!/^[\x21-\x7e]+$/.test(text)) throw new SyntaxError(`the ${what} list holds characters a name cannot`);
  const names = text.split(",");
  if (names.some((name) => name === "")) throw new SyntaxError(`the ${what} list has an empty name`);
  if (names.length > 256) throw new SyntaxError(`the ${what} list is too long`);
  return names;
}

function union(first: string[], second: string[]): string[] {
  return [...first, ...second.filter((name) => !first.includes(name))];
}

/**
 * The payload of an SSH_MSG_KEXINIT: byte 20, a 16-byte cookie, ten
 * name-lists, a boolean, and a reserved uint32. Throws SyntaxError or
 * RangeError, with a short reason, when it is not one.
 */
export function parseKexinit(payload: Buffer): SshAlgorithms {
  const read = new Reader(payload);
  const type = read.byte();
  if (type !== MSG_KEXINIT) throw new SyntaxError(`the first message is type ${type}, not KEXINIT`);
  read.bytes(16);
  const [kex, hostKey, cipherCs, cipherSc, macCs, macSc, compressCs, compressSc] = [
    "key exchange",
    "host key",
    "cipher",
    "cipher",
    "MAC",
    "MAC",
    "compression",
    "compression",
  ].map((what) => nameList(read.string(), what)) as [string[], string[], string[], string[], string[], string[], string[], string[]];
  read.string();
  read.string();
  read.byte();
  read.uint32();
  if (kex.length === 0) throw new SyntaxError("the key exchange list is empty");
  if (hostKey.length === 0) throw new SyntaxError("the host key list is empty");
  return {
    kex,
    hostKey,
    ciphers: union(cipherCs, cipherSc),
    macs: union(macCs, macSc),
    compression: union(compressCs, compressSc),
  };
}

function reasonOf(error: unknown): string {
  if (error instanceof RangeError) return "the message ends early";
  if (error instanceof SyntaxError) return error.message;
  return "it cannot be read";
}

/**
 * What the bytes a server has sent so far say: wait for more, not SSH, SSH
 * whose KEXINIT cannot be read (and why), or the banner and algorithms.
 * Lines before the identification line are allowed, as RFC 4253 allows.
 */
export function readHello(data: Buffer): SshHello {
  let offset = 0;
  let banner = "";
  for (let line = 0; ; line += 1) {
    const end = data.indexOf(0x0a, offset);
    if (end < 0) {
      const partial = data.subarray(offset);
      // A TLS record, or another binary protocol, is not SSH; nor is a line too long for one.
      if (partial.length >= 4 && !partial.subarray(0, 4).toString("latin1").startsWith("SSH-") && line === 0 && !printable(partial)) {
        return { state: "notSsh" };
      }
      if (partial.length > MAX_LINE * 4) return { state: "notSsh" };
      return { state: "more" };
    }
    const text = data
      .subarray(offset, end)
      .toString("latin1")
      .replace(/\r$/, "");
    offset = end + 1;
    if (text.startsWith("SSH-")) {
      banner = text.slice(0, MAX_LINE);
      break;
    }
    // An HTTP, SMTP, FTP, or other greeting first is another protocol, not lines an SSH server sends before its own.
    if (line >= MAX_LINES_BEFORE || !printable(Buffer.from(text, "latin1")) || /^(HTTP\/\d|\d{3}[ -]|\* OK|\+OK)/.test(text)) return { state: "notSsh" };
  }
  const version = /^SSH-([^-]+)-/.exec(banner)?.[1] ?? "";
  if (version !== "2.0" && version !== "1.99") {
    return { state: "malformed", banner, detail: version.startsWith("1.") ? "it speaks only SSH protocol 1" : "its identification line is not SSH 2" };
  }
  // Binary packets follow, unencrypted until the key exchange.
  for (let packets = 0; packets < 4; packets += 1) {
    if (data.length < offset + 5) return { state: "more" };
    const length = data.readUInt32BE(offset);
    if (length < 12 || length > MAX_PACKET) return { state: "malformed", banner, detail: `its first packet says it is ${length} bytes long` };
    if (data.length < offset + 4 + length) return { state: "more" };
    const padding = data[offset + 4]!;
    if (padding < 4 || padding > length - 2) return { state: "malformed", banner, detail: "its first packet's padding is out of range" };
    const payload = data.subarray(offset + 5, offset + 4 + length - padding);
    offset += 4 + length;
    // A server may send IGNORE or DEBUG messages first.
    if (payload[0] === MSG_IGNORE || payload[0] === MSG_DEBUG) continue;
    try {
      return { state: "done", banner, algorithms: parseKexinit(payload) };
    } catch (error) {
      return { state: "malformed", banner, detail: `its KEXINIT is malformed: ${reasonOf(error)}` };
    }
  }
  return { state: "malformed", banner, detail: "it sent no KEXINIT" };
}

/** The software in an identification line: SSH-2.0-OpenSSH_9.6 → OpenSSH_9.6, with any comment after a space. */
export function softwareOf(banner: string): string {
  return banner.replace(/^SSH-[^-]+-/, "");
}

export type HostKeyFacts = {
  /** The key's type as the key says: ssh-ed25519, ecdsa-sha2-nistp256, ssh-rsa, ssh-dss. */
  type: string;
  /** RSA and DSA: the modulus or prime size. Ed25519: 256. ECDSA: the curve's size. */
  bits: number | null;
  /** ECDSA: P-256, P-384, P-521. */
  curve: string;
  /** As OpenSSH prints it: SHA256: and the unpadded base64 of the key's SHA-256. */
  fingerprint: string;
};

/** The same fingerprint discovery stores for a pinned host key, so the two can be compared. */
export function hostKeyFingerprint(blob: Buffer): string {
  return `SHA256:${createHash("sha256").update(blob).digest("base64").replace(/=+$/, "")}`;
}

function bitLength(mpint: Buffer): number {
  let index = 0;
  while (index < mpint.length && mpint[index] === 0) index += 1;
  if (index === mpint.length) return 0;
  return (mpint.length - index - 1) * 8 + (32 - Math.clz32(mpint[index]!));
}

const CURVES: Record<string, { curve: string; bits: number }> = {
  nistp256: { curve: "P-256", bits: 256 },
  nistp384: { curve: "P-384", bits: 384 },
  nistp521: { curve: "P-521", bits: 521 },
};

/** What a host key blob (RFC 4253, section 6.6) is. null when it cannot be read. */
export function describeHostKey(blob: Buffer): HostKeyFacts | null {
  try {
    const read = new Reader(blob);
    const type = read.string().toString("latin1");
    const fingerprint = hostKeyFingerprint(blob);
    if (type === "ssh-rsa") {
      read.string();
      return { type, bits: bitLength(read.string()), curve: "", fingerprint };
    }
    if (type === "ssh-dss") return { type, bits: bitLength(read.string()), curve: "", fingerprint };
    if (type === "ssh-ed25519") return { type, bits: 256, curve: "", fingerprint };
    if (type === "ssh-ed448") return { type, bits: 448, curve: "", fingerprint };
    if (type.startsWith("ecdsa-sha2-")) {
      const curve = CURVES[read.string().toString("latin1")];
      return { type, bits: curve?.bits ?? null, curve: curve?.curve ?? "", fingerprint };
    }
    if (!/^[\x21-\x7e]{1,64}$/.test(type)) return null;
    return { type, bits: null, curve: "", fingerprint };
  } catch {
    return null;
  }
}

/**
 * Which host keys to read, and with which algorithm each. The three RSA
 * signature algorithms use one key, so it is read once. Certificates and
 * key types NerdPoll's SSH client does not know are listed but not read.
 */
export function hostKeyReads(offered: string[]): { family: string; algorithms: string[] }[] {
  const reads: { family: string; algorithms: string[] }[] = [];
  const rsa = ["rsa-sha2-512", "rsa-sha2-256", "ssh-rsa"].filter((name) => offered.includes(name));
  for (const name of offered) {
    if (name === "ssh-ed25519" || name === "ssh-dss" || /^ecdsa-sha2-nistp(256|384|521)$/.test(name)) reads.push({ family: name, algorithms: [name] });
    else if (rsa.includes(name) && !reads.some((read) => read.family === "ssh-rsa")) reads.push({ family: "ssh-rsa", algorithms: rsa });
  }
  return reads;
}

/**
 * Names in the key exchange list that are not key exchanges: OpenSSH's strict
 * key exchange marker (the Terrapin fix) and the extension negotiation marker
 * (RFC 8308). They are kept as the server sent them, and not counted.
 */
export function isKexMarker(name: string): boolean {
  return /^(kex-strict-[cs]-v00@openssh\.com|ext-info-[cs])$/.test(name);
}

/** Whether every byte is printable ASCII or a tab, as an identification line's are (RFC 4253, section 4.2). */
function printable(bytes: Buffer): boolean {
  for (const byte of bytes) if (byte !== 0x09 && (byte < 0x20 || byte > 0x7e)) return false;
  return true;
}

/** Post-quantum hybrid key exchange: ML-KEM (FIPS 203) or Streamlined NTRU Prime, each with X25519. */
export function isPostQuantumKex(name: string): boolean {
  return /mlkem|sntrup/i.test(name);
}

/**
 * Algorithms past their time: SHA-1 key exchange and host key signatures,
 * DSA, CBC and RC4 ciphers, 3DES, Blowfish, CAST, MD5 and SHA-1 MACs, and
 * 64-bit UMAC. A server that offers one takes a client that asks for it.
 */
export function legacySshAlgorithms(algorithms: SshAlgorithms): string[] {
  const kex = algorithms.kex.filter((name) => /-sha1(@|$)|group1-|group-exchange-sha1|^rsa1024-/.test(name));
  const hostKey = algorithms.hostKey.filter((name) => name === "ssh-rsa" || name === "ssh-dss" || /^ssh-(rsa|dss)-cert/.test(name));
  const ciphers = algorithms.ciphers.filter((name) => /-cbc(@|$)|^3des|^arcfour|^blowfish|^cast128|^des|^rijndael-cbc|^none$/.test(name));
  const macs = algorithms.macs.filter((name) => /^hmac-md5|^hmac-sha1|^umac-64|^hmac-ripemd|^none$/.test(name));
  return [...kex, ...hostKey, ...ciphers, ...macs];
}

export type SshHostKeyFound = HostKeyFacts & { algorithm: string };

export type SshFound = {
  /** The port answered as SSH: an identification line, whether or not what followed could be read. */
  ssh: boolean;
  banner: string;
  algorithms: SshAlgorithms | null;
  /** Why the algorithms or a host key could not be read. Empty when all went well. */
  note: string;
  hostKeys: SshHostKeyFound[];
  /** The host key types offered whose key could not be read, and why. */
  hostKeyNotes: { family: string; detail: string }[];
  connections: number;
  /** The hello outcome, for a caller that falls back to TLS when the port is not SSH. */
  hello: SshHelloOutcome;
};

/**
 * Read an SSH server: its opening, then each host key type it offers that
 * NerdPoll's client can use, one connection each. take() waits for the
 * scan's pacer before each connection and is false once the scan is cancelled.
 */
export async function inventorySsh(
  probe: CryptoProbe,
  address: string,
  port: number,
  options: { timeoutMs: number; take: () => Promise<boolean> },
): Promise<SshFound> {
  const hello = await probe.sshHello(address, port, options.timeoutMs);
  const found: SshFound = { ssh: false, banner: "", algorithms: null, note: "", hostKeys: [], hostKeyNotes: [], connections: 1, hello };
  if (!hello.ok) {
    if (hello.reason !== "malformed") return found;
    return { ...found, ssh: true, banner: hello.banner, note: `SSH, but ${hello.detail}.` };
  }
  found.ssh = true;
  found.banner = hello.banner;
  found.algorithms = hello.algorithms;
  // The key exchange to open by hand, once NerdPoll's client turns out to have none of the server's (#333).
  let byHand: string | null = null;
  for (const read of hostKeyReads(hello.algorithms.hostKey)) {
    if (!(await options.take())) {
      found.note = "Cancelled before every host key was read.";
      break;
    }
    found.connections += 1;
    const open = (kex: string) => probe.sshHybridHostKey(address, port, kex, read.algorithms, hello.algorithms, options.timeoutMs);
    let outcome = byHand ? await open(byHand) : await probe.sshHostKey(address, port, read.algorithms, options.timeoutMs);
    if (!byHand && !outcome.ok && outcome.detail === NO_SHARED_KEX) {
      byHand = hybridKex(hello.algorithms.kex);
      if (byHand && (await options.take())) {
        found.connections += 1;
        outcome = await open(byHand);
      }
    }
    const facts = outcome.ok ? describeHostKey(outcome.key) : null;
    if (facts) found.hostKeys.push({ ...facts, algorithm: read.algorithms[0]! });
    else found.hostKeyNotes.push({ family: read.family, detail: outcome.ok ? "The key could not be read" : outcome.detail });
  }
  return found;
}
