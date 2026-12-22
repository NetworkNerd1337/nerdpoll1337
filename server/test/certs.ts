// X.509 certificates for tests and the lab, made when they run. AGENTS.md
// forbids committing a private key, even a placeholder, and Node has no API
// that creates a certificate, so this module DER-encodes one by hand
// (RFC 5280) and signs it with node:crypto. It covers what the crypto
// inventory tests need: RSA, EC, and Ed25519 keys, SHA-1 or SHA-256
// signatures, a CA and the leaves it signs, names, addresses, and dates.
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { isIPv4 } from "node:net";

export type KeySpec = { type: "rsa"; bits: number } | { type: "ec"; curve: "P-256" | "P-384" } | { type: "ed25519" };

export type MadeCertificate = {
  /** PEM, for a TLS server's `cert`. */
  cert: string;
  /** PEM (PKCS #8), for a TLS server's `key`. Made in memory; never written to disk. */
  key: string;
  der: Buffer;
  privateKey: KeyObject;
  subject: string;
  /** The subject as DER, so a certificate this one signs names its issuer exactly. */
  subjectName: Buffer;
  /** SHA-256 of the DER, upper-case hex with colons, as X509Certificate.fingerprint256 gives it. */
  fingerprint256: string;
};

export type CertificateOptions = {
  commonName: string;
  organization?: string;
  dnsNames?: string[];
  ipAddresses?: string[];
  key?: KeySpec;
  /** sha256 by default. sha1 is only for testing that weak signatures are reported. */
  hash?: "sha1" | "sha256" | "sha384";
  notBefore?: Date;
  notAfter?: Date;
  /** The CA that signs it; self-signed without one. */
  issuer?: MadeCertificate;
  isCa?: boolean;
  serial?: Buffer;
};

// --- DER ---------------------------------------------------------------------

function length(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  for (let value = n; value > 0; value = Math.floor(value / 256)) bytes.unshift(value & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
const tlv = (tag: number, content: Buffer) => Buffer.concat([Buffer.from([tag]), length(content.length), content]);
const seq = (...items: Buffer[]) => tlv(0x30, Buffer.concat(items));
const set = (...items: Buffer[]) => tlv(0x31, Buffer.concat(items));
const explicit = (n: number, content: Buffer) => tlv(0xa0 + n, content);
const octets = (content: Buffer) => tlv(0x04, content);
const bits = (content: Buffer) => tlv(0x03, Buffer.concat([Buffer.from([0]), content]));
const bool = (value: boolean) => tlv(0x01, Buffer.from([value ? 0xff : 0]));
const nul = () => Buffer.from([0x05, 0x00]);
const utf8 = (text: string) => tlv(0x0c, Buffer.from(text, "utf8"));

function integer(bytes: Buffer): Buffer {
  let content = bytes;
  while (content.length > 1 && content[0] === 0 && (content[1]! & 0x80) === 0) content = content.subarray(1);
  if (content[0]! & 0x80) content = Buffer.concat([Buffer.from([0]), content]);
  return tlv(0x02, content);
}

function oid(text: string): Buffer {
  const parts = text.split(".").map(Number);
  const out = [parts[0]! * 40 + parts[1]!];
  for (const part of parts.slice(2)) {
    const chunk = [part & 0x7f];
    for (let value = Math.floor(part / 128); value > 0; value = Math.floor(value / 128)) chunk.unshift((value & 0x7f) | 0x80);
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
}

function time(date: Date): Buffer {
  const iso = date.toISOString().replace(/[-:T]/g, "").slice(0, 14);
  // UTCTime up to 2049, GeneralizedTime after (RFC 5280 4.1.2.5).
  return date.getUTCFullYear() < 2050 ? tlv(0x17, Buffer.from(`${iso.slice(2)}Z`)) : tlv(0x18, Buffer.from(`${iso}Z`));
}

function name(commonName: string, organization?: string): Buffer {
  return seq(
    ...(organization ? [set(seq(oid("2.5.4.10"), utf8(organization)))] : []),
    set(seq(oid("2.5.4.3"), utf8(commonName))),
  );
}

function ipBytes(address: string): Buffer {
  if (isIPv4(address)) return Buffer.from(address.split(".").map(Number));
  const [head, tail] = address.split("::") as [string, string | undefined];
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right];
  return Buffer.concat(groups.map((group) => Buffer.from(group.padStart(4, "0"), "hex")));
}

// --- certificates ------------------------------------------------------------

function keyPair(spec: KeySpec): { publicKey: KeyObject; privateKey: KeyObject } {
  if (spec.type === "rsa") return generateKeyPairSync("rsa", { modulusLength: spec.bits });
  if (spec.type === "ec") return generateKeyPairSync("ec", { namedCurve: spec.curve === "P-256" ? "prime256v1" : "secp384r1" });
  return generateKeyPairSync("ed25519");
}

/** The signature algorithm for a signer's key and hash, as an AlgorithmIdentifier, and the hash node:crypto signs with. */
function algorithm(key: KeyObject, hash: "sha1" | "sha256" | "sha384"): { id: Buffer; digest: string | null } {
  const type = key.asymmetricKeyType;
  if (type === "ed25519") return { id: seq(oid("1.3.101.112")), digest: null };
  if (type === "ec") {
    const ids = { sha1: "1.2.840.10045.4.1", sha256: "1.2.840.10045.4.3.2", sha384: "1.2.840.10045.4.3.3" };
    return { id: seq(oid(ids[hash])), digest: hash };
  }
  const ids = { sha1: "1.2.840.113549.1.1.5", sha256: "1.2.840.113549.1.1.11", sha384: "1.2.840.113549.1.1.12" };
  return { id: seq(oid(ids[hash]), nul()), digest: hash };
}

export function makeCertificate(options: CertificateOptions): MadeCertificate {
  const { publicKey, privateKey } = keyPair(options.key ?? { type: "ec", curve: "P-256" });
  const signer = options.issuer?.privateKey ?? privateKey;
  const hash = options.hash ?? "sha256";
  const alg = algorithm(signer, hash);
  const notBefore = options.notBefore ?? new Date(Date.now() - 86_400_000);
  const notAfter = options.notAfter ?? new Date(Date.now() + 365 * 86_400_000);
  const subjectName = name(options.commonName, options.organization);
  const issuerName = options.issuer ? options.issuer.subjectName : subjectName;

  const sans = [
    ...(options.dnsNames ?? []).map((dns) => tlv(0x82, Buffer.from(dns, "ascii"))),
    ...(options.ipAddresses ?? []).map((ip) => tlv(0x87, ipBytes(ip))),
  ];
  const extensions = [
    seq(oid("2.5.29.19"), bool(true), octets(options.isCa ? seq(bool(true)) : seq())),
    ...(options.isCa ? [seq(oid("2.5.29.15"), bool(true), octets(bits(Buffer.from([0x06]))))] : []),
    ...(sans.length ? [seq(oid("2.5.29.17"), octets(seq(...sans)))] : []),
  ];
  const serial = options.serial ?? Buffer.concat([Buffer.from([0x01]), randomBytes(15)]);
  const spki = publicKey.export({ type: "spki", format: "der" });
  const tbs = seq(
    explicit(0, integer(Buffer.from([2]))),
    integer(serial),
    alg.id,
    issuerName,
    seq(time(notBefore), time(notAfter)),
    subjectName,
    spki,
    explicit(3, seq(...extensions)),
  );
  const signature = sign(alg.digest, tbs, signer);
  const der = seq(tbs, alg.id, bits(signature));
  const pem = `-----BEGIN CERTIFICATE-----\n${der.toString("base64").match(/.{1,64}/g)!.join("\n")}\n-----END CERTIFICATE-----\n`;
  const fingerprint256 = createHash("sha256").update(der).digest("hex").toUpperCase().match(/../g)!.join(":");
  return {
    cert: pem,
    key: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    der,
    privateKey,
    subject: options.commonName,
    subjectName,
    fingerprint256,
  };
}
