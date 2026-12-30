// X.509 certificates for tests and the lab, made when they run. AGENTS.md
// forbids committing a private key, even a placeholder, and Node has no API
// that creates a certificate, so this module DER-encodes one by hand
// (RFC 5280, with src/security/der.ts) and signs it with node:crypto. It covers what the crypto
// inventory tests need: RSA, EC, and Ed25519 keys, SHA-1 or SHA-256
// signatures, a CA and the leaves it signs, names, addresses, and dates.
import { createHash, createPublicKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { isIPv4 } from "node:net";
import { bits, bool, explicit, integer, nul, octets, oid, pem, seq, set, time, tlv, utf8 } from "../src/security/der.js";
import { child, readDer } from "../src/security/derRead.js";

export type KeySpec = { type: "rsa"; bits: number } | { type: "ec"; curve: "P-256" | "P-384" | "P-521" | "secp256k1" | "brainpoolP384r1" } | { type: "ed25519" | "ed448" | "ml-dsa-65" };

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
  hash?: "sha1" | "sha256" | "sha384" | "sha512";
  notBefore?: Date;
  notAfter?: Date;
  /** The CA that signs it; self-signed without one. */
  issuer?: MadeCertificate;
  isCa?: boolean;
  serial?: Buffer;
  /** Extended key usage; none without it. */
  usage?: "server" | "client";
  /** A key made before, as when a CA is renewed. */
  privateKey?: KeyObject;
  /** For a key that stays with its owner, as a CA signs a request: only this half is here, so `key` holds the CA's. */
  publicKey?: KeyObject;
  /** Its key may sign, but no certificates: as Windows makes a self-signed one. */
  signsOnly?: boolean;
};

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
  if (spec.type === "ec") return generateKeyPairSync("ec", { namedCurve: { "P-256": "prime256v1", "P-384": "secp384r1", "P-521": "secp521r1" }[spec.curve as string] ?? spec.curve });
  return generateKeyPairSync(spec.type as "ed25519");
}

/** The signature algorithm for a signer's key and hash, as an AlgorithmIdentifier, and the hash node:crypto signs with. */
function algorithm(key: KeyObject, hash: "sha1" | "sha256" | "sha384" | "sha512"): { id: Buffer; digest: string | null } {
  const type = key.asymmetricKeyType;
  const bare = { ed25519: "1.3.101.112", ed448: "1.3.101.113", "ml-dsa-65": "2.16.840.1.101.3.4.3.18" }[type as string];
  if (bare) return { id: seq(oid(bare)), digest: null };
  if (type === "ec") {
    const ids = { sha1: "1.2.840.10045.4.1", sha256: "1.2.840.10045.4.3.2", sha384: "1.2.840.10045.4.3.3", sha512: "1.2.840.10045.4.3.4" };
    return { id: seq(oid(ids[hash])), digest: hash };
  }
  const ids = { sha1: "1.2.840.113549.1.1.5", sha256: "1.2.840.113549.1.1.11", sha384: "1.2.840.113549.1.1.12", sha512: "1.2.840.113549.1.1.13" };
  return { id: seq(oid(ids[hash]), nul()), digest: hash };
}

export function makeCertificate(options: CertificateOptions): MadeCertificate {
  const { publicKey, privateKey } = options.publicKey && options.issuer ? { publicKey: options.publicKey, privateKey: options.issuer.privateKey } : options.privateKey ? { privateKey: options.privateKey, publicKey: createPublicKey(options.privateKey) } : keyPair(options.key ?? { type: "ec", curve: "P-256" });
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
    ...(options.signsOnly ? [seq(oid("2.5.29.15"), bool(true), octets(bits(Buffer.from([0xa0]))))] : []),
    ...(options.usage ? [seq(oid("2.5.29.37"), octets(seq(oid(options.usage === "server" ? "1.3.6.1.5.5.7.3.1" : "1.3.6.1.5.5.7.3.2"))))] : []),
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
  const fingerprint256 = createHash("sha256").update(der).digest("hex").toUpperCase().match(/../g)!.join(":");
  return {
    cert: pem("CERTIFICATE", der),
    key: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
    der,
    privateKey,
    subject: options.commonName,
    subjectName,
    fingerprint256,
  };
}

/** What a CA does with a signing request (PEM): a certificate for the key in it. */
export function signRequest(csr: string, issuer: MadeCertificate, options: Omit<CertificateOptions, "issuer" | "publicKey" | "privateKey" | "key">): MadeCertificate {
  const der = Buffer.from(csr.replace(/-----[A-Z ]+-----|\s/g, ""), "base64");
  const publicKey = createPublicKey({ key: child(child(readDer(der), 0), 2).raw, format: "der", type: "spki" });
  return makeCertificate({ usage: "server", ...options, issuer, publicKey });
}
