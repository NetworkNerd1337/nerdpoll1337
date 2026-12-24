/**
 * The cluster's own certificate authority (#162). A master makes one when the
 * cluster starts; it signs one certificate for each node, over a key pair the
 * node made itself, so a private key never leaves the node it belongs to.
 *
 * EC P-256 keys, SHA-256 signatures. A node's certificate names the cluster
 * (O), the node's role (OU), and the node's ID (CN); no address, since a node
 * may be reached by any. What makes a certificate good is the authority that
 * signed it and the registry of nodes, not its name on a host.
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, X509Certificate, type KeyObject } from "node:crypto";
import { bits, bool, explicit, integer, octets, oid, pem, seq, set, time, tlv, utf8 } from "../security/der.js";

export type NodeRole = "master" | "slave";

const DAY_MS = 86_400_000;
export const CA_DAYS = 20 * 365;
export const NODE_DAYS = 2 * 365;
/** A node asks for a new certificate when its own has less than this left. */
export const RENEW_BELOW_DAYS = 365;

const ECDSA_SHA256 = seq(oid("1.2.840.10045.4.3.2"));

function name(cluster: string, unit: string, common: string): Buffer {
  return seq(set(seq(oid("2.5.4.10"), utf8(cluster))), set(seq(oid("2.5.4.11"), utf8(unit))), set(seq(oid("2.5.4.3"), utf8(common))));
}

const spkiOf = (key: KeyObject): Buffer => key.export({ type: "spki", format: "der" });
const keyId = (spki: Buffer): Buffer => createHash("sha1").update(spki).digest();

export type KeyPair = { privateKeyPem: string; publicKeyDer: string };

/** A new P-256 key pair: the private key as PEM, the public one as base64 DER (SPKI). */
export function newKeyPair(): KeyPair {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return { privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }) as string, publicKeyDer: spkiOf(publicKey).toString("base64") };
}

/** SHA-256 of a public key, the name the registry knows a node's key by. */
export function publicKeyHash(publicKeyDer: string): string {
  return createHash("sha256").update(Buffer.from(publicKeyDer, "base64")).digest("hex");
}

/** A P-256 public key from a node that asks to join, or null for anything else. */
export function readPublicKey(publicKeyDer: string): KeyObject | null {
  try {
    const key = createPublicKey({ key: Buffer.from(publicKeyDer, "base64"), format: "der", type: "spki" });
    return key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails?.namedCurve === "prime256v1" ? key : null;
  } catch {
    return null;
  }
}

function certificate(options: { subject: Buffer; issuer: Buffer; publicKey: KeyObject; signer: KeyObject; ca: boolean; days: number }): string {
  const spki = spkiOf(options.publicKey);
  const signerSpki = spkiOf(createPublicKey(options.signer));
  const now = Date.now();
  const tbs = seq(
    explicit(0, integer(Buffer.from([2]))),
    integer(Buffer.concat([Buffer.from([0x01]), randomBytes(15)])),
    ECDSA_SHA256,
    options.issuer,
    // A day early, so a node whose clock runs a little behind takes it.
    seq(time(new Date(now - DAY_MS)), time(new Date(now + options.days * DAY_MS))),
    options.subject,
    spki,
    explicit(
      3,
      seq(
        seq(oid("2.5.29.19"), bool(true), octets(options.ca ? seq(bool(true), integer(Buffer.from([0]))) : seq())),
        // keyCertSign and cRLSign for the authority, digitalSignature for a node.
        seq(oid("2.5.29.15"), bool(true), octets(options.ca ? bits(Buffer.from([0x06]), 1) : bits(Buffer.from([0x80]), 7))),
        ...(options.ca ? [] : [seq(oid("2.5.29.37"), octets(seq(oid("1.3.6.1.5.5.7.3.1"), oid("1.3.6.1.5.5.7.3.2"))))]),
        seq(oid("2.5.29.14"), octets(octets(keyId(spki)))),
        seq(oid("2.5.29.35"), octets(seq(tlv(0x80, keyId(signerSpki))))),
      ),
    ),
  );
  return pem("CERTIFICATE", seq(tbs, ECDSA_SHA256, bits(sign("sha256", tbs, options.signer))));
}

export type Authority = { certificate: string; privateKeyPem: string };

const AUTHORITY_UNIT = "authority";
const authorityName = (clusterId: string) => name(clusterId, AUTHORITY_UNIT, "NerdPoll1337 cluster");

export function newAuthority(clusterId: string): Authority {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const subject = authorityName(clusterId);
  return {
    certificate: certificate({ subject, issuer: subject, publicKey, signer: privateKey, ca: true, days: CA_DAYS }),
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
  };
}

/** Sign a node's certificate. */
export function signNode(authority: Authority, clusterId: string, node: { id: string; role: NodeRole; publicKeyDer: string }): string {
  const publicKey = readPublicKey(node.publicKeyDer);
  if (!publicKey) throw new Error("The node's public key is not a P-256 key.");
  return certificate({
    subject: name(clusterId, node.role, node.id),
    issuer: authorityName(clusterId),
    publicKey,
    signer: createPrivateKey(authority.privateKeyPem),
    ca: false,
    days: NODE_DAYS,
  });
}

/** SHA-256 of a certificate, base64url: what a join token pins the cluster's authority by. */
export function fingerprint(cert: Buffer): string {
  return createHash("sha256").update(cert).digest("base64url");
}

export type PeerName = { clusterId: string; role: NodeRole; nodeId: string };

/** Who a certificate the cluster signed belongs to, or null for one that is not a node's. */
export function readNodeCertificate(cert: X509Certificate): PeerName | null {
  const fields = new Map(cert.subject.split("\n").map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)] as const));
  const role = fields.get("OU");
  const nodeId = fields.get("CN");
  const clusterId = fields.get("O");
  if ((role !== "master" && role !== "slave") || !nodeId || !clusterId) return null;
  return { clusterId, role, nodeId };
}

export function daysLeft(certificatePem: string, now = Date.now()): number {
  return Math.floor((Date.parse(new X509Certificate(certificatePem).validTo) - now) / DAY_MS);
}
