/**
 * What an administrator uploads for HTTPS (#219): files in, a certificate with
 * its key and its chain out, or what is wrong with them in words.
 *
 * It takes what a host makes: PEM, DER, PKCS #7, and PKCS #12, a key with or
 * without a password, and any kind and size of key that TLS can use. Whether
 * one can is not decided by a list here: handshake.ts makes a connection with
 * it. What browsers alone turn down is said, and is the administrator's to accept.
 */
import { createPrivateKey, X509Certificate, type KeyObject } from "node:crypto";
import { isIP } from "node:net";
import { rootCertificates } from "node:tls";
import { child, children, oidOf, readDer } from "../security/derRead.js";
import { readEncryptedKey, readOldPemKey, UnknownEncryptionError, WrongPasswordError } from "./pbe.js";
import { isPkcs12, Pkcs12Error, readPkcs12 } from "./pkcs12.js";
import { startingAuthorities } from "./trust.js";

export type UploadField = "certificate" | "key" | "password" | "authorities";
export type Upload = { certificate: Buffer; key?: Buffer; password?: string; authorities?: Buffer[] };
export type Problem = { field: UploadField; text: string };

export type CertificateBrief = {
  name: string;
  subject: string;
  issuer: string;
  fingerprint: string;
  notBefore: string;
  notAfter: string;
};

export type CertificateFacts = CertificateBrief & {
  /** The host names and addresses it is for. */
  names: string[];
  /** Such as `RSA 2048` or `EC P-256`. */
  key: string;
  selfSigned: boolean;
  /** From the certificate that signed it up to the CA at the top; empty for a self-signed one. */
  chain: CertificateBrief[];
  /** The CA at the top is one browsers have already. */
  publicAuthority: boolean;
};

/** Ready to serve. */
export type Material = {
  certificate: X509Certificate;
  key: KeyObject;
  /** Sent after the certificate: the CAs between it and the top. */
  intermediates: X509Certificate[];
  /** What a browser must trust: the CA at the top, or a self-signed certificate itself. The highest CA there is, when the one at the top is not here. */
  root: X509Certificate;
  publicAuthority: boolean;
  /** CAs for the trust store: those uploaded that sign themselves and are not public. */
  authorities: X509Certificate[];
};

export type Reading = {
  /** Why it cannot be used at all. */
  problems: Problem[];
  /** Why browsers will turn it down, though other programs may not. It can be used, once an administrator says so. */
  refusals: string[];
  warnings: string[];
  material: Material | null;
  facts: CertificateFacts | null;
};

const DAY = 86_400_000;
/** Apple's limit for a certificate under a CA the user added. */
const APPLE_DAYS = 825;
const SERVER_AUTH = "1.3.6.1.5.5.7.3.1";
const ANY_USE = "2.5.29.37.0";
const WEAK_SIGNATURES = new Set(["1.2.840.113549.1.1.4", "1.2.840.113549.1.1.5", "1.3.14.3.2.29", "1.2.840.10045.4.1", "1.2.840.10040.4.3"]);
const SIGNED_DATA = "1.2.840.113549.1.7.2";
const CURVES: Record<string, string> = { prime256v1: "P-256", secp384r1: "P-384", secp521r1: "P-521" };
const KINDS: Record<string, string> = { rsa: "RSA", "rsa-pss": "RSA-PSS", ed25519: "Ed25519", ed448: "Ed448", dsa: "DSA" };
const BROWSER_CURVES = new Set(["prime256v1", "secp384r1", "secp521r1"]);

/** A problem found while reading one file. */
class UploadProblem extends Error {
  constructor(
    readonly field: UploadField,
    message: string,
  ) {
    super(message);
    this.name = "UploadProblem";
  }
}

export function nameOf(certificate: X509Certificate): string {
  const fields = certificate.subject?.split("\n") ?? [];
  const value = (key: string) => fields.find((line) => line.startsWith(`${key}=`))?.slice(key.length + 1);
  return value("CN") ?? value("O") ?? namesOf(certificate)[0] ?? "a certificate without a name";
}

const issuerName = (certificate: X509Certificate): string => {
  const fields = certificate.issuer.split("\n");
  return fields.find((line) => line.startsWith("CN="))?.slice(3) ?? fields[0] ?? "an unnamed CA";
};

/** OpenSSL writes 2001:DB8:0:0:0:0:0:10. */
const shortAddress = (name: string): string => (isIP(name) === 6 ? new URL(`http://[${name}]`).hostname.slice(1, -1) : name);

export function namesOf(certificate: X509Certificate): string[] {
  return [...(certificate.subjectAltName ?? "").matchAll(/(?:^|, )(?:DNS|IP Address):("(?:[^"\\]|\\.)*"|[^,]*)/g)].map((match) => shortAddress(match[1]!.replace(/^"|"$/g, "")));
}

const oneLine = (name: string) => name.split("\n").join(", ");
const iso = (date: string) => new Date(date).toISOString();

export function briefOf(certificate: X509Certificate): CertificateBrief {
  return {
    name: nameOf(certificate),
    subject: oneLine(certificate.subject ?? ""),
    issuer: oneLine(certificate.issuer),
    fingerprint: certificate.fingerprint256,
    notBefore: iso(certificate.validFrom),
    notAfter: iso(certificate.validTo),
  };
}

export function keyName(key: KeyObject): string {
  const { asymmetricKeyType: type, asymmetricKeyDetails: details } = key;
  if (type === "ec") return `EC ${CURVES[details?.namedCurve ?? ""] ?? details?.namedCurve ?? ""}`.trim();
  return `${KINDS[type ?? ""] ?? type?.toUpperCase() ?? "unknown"} ${details?.modulusLength ?? ""}`.trim();
}

const verifies = (certificate: X509Certificate, authority: X509Certificate): boolean => {
  try {
    return certificate.verify(authority.publicKey);
  } catch {
    // A key of a kind that cannot have signed it.
    return false;
  }
};

/** By its signature alone. checkIssued says no to the ones Windows makes, whose key usage does not list signing certificates. */
export function selfSigned(certificate: X509Certificate): boolean {
  return certificate.subject === certificate.issuer && verifies(certificate, certificate);
}

/** Certificates from before version 3 do not say that they are a CA. One that signs itself can still be one. */
const isAuthority = (certificate: X509Certificate): boolean => certificate.ca || selfSigned(certificate);

export function factsOf(material: Pick<Material, "certificate" | "intermediates" | "root" | "publicAuthority">): CertificateFacts {
  const { certificate, intermediates, root } = material;
  const own = root.fingerprint256 === certificate.fingerprint256;
  return {
    ...briefOf(certificate),
    names: namesOf(certificate),
    key: keyName(certificate.publicKey),
    selfSigned: own,
    chain: own ? [] : unique([...intermediates, root]).map(briefOf),
    publicAuthority: material.publicAuthority,
  };
}

/** The text of a file, also as Windows PowerShell writes it (UTF-16). */
function textOf(data: Buffer): string {
  if (data[0] === 0xff && data[1] === 0xfe) return data.toString("utf16le");
  if (data[0] === 0xfe && data[1] === 0xff && data.length % 2 === 0) return Buffer.from(data).swap16().toString("utf16le");
  return data.toString("latin1");
}

type PemBlock = { label: string; text: string };
const pemBlocks = (text: string): PemBlock[] => [...text.matchAll(/-----BEGIN ([A-Z0-9 ]+)-----[\s\S]+?-----END \1-----/g)].map((match) => ({ label: match[1]!, text: match[0] }));

/** The certificates in a PKCS #7 file (.p7b), as Windows and many CAs hand out a chain; null when it is something else. */
function signedDataCertificates(data: Buffer): Buffer[] | null {
  try {
    const file = readDer(data);
    if (oidOf(child(file, 0)) !== SIGNED_DATA) return null;
    const held = children(child(child(file, 1, 0xa0), 0)).find((node) => node.tag === 0xa0);
    return held ? children(held).filter((node) => node.tag === 0x30).map((node) => node.raw) : [];
  } catch {
    return null;
  }
}

/** Java's own keystores, before Java 9 made PKCS #12 the usual one. */
const isJavaStore = (data: Buffer): boolean => data.length > 4 && [0xfeedfeed, 0xcececece].includes(data.readUInt32BE(0));

function certificateFrom(field: UploadField, data: string | Buffer): X509Certificate {
  try {
    return new X509Certificate(data);
  } catch {
    throw new UploadProblem(field, "The certificate in this file is damaged. Choose the original file again.");
  }
}

type Contents = { certificates: X509Certificate[]; keys: KeyObject[] };

const NEEDS_PASSWORD = "The private key has a password. Enter it.";

/** Opens an encrypted key by hand, when Node does not. */
function unlock(open: () => KeyObject | "locked" | null): KeyObject | null {
  try {
    const key = open();
    if (key === "locked") throw new UploadProblem("password", NEEDS_PASSWORD);
    return key;
  } catch (error) {
    if (error instanceof UploadProblem) throw error;
    if (error instanceof WrongPasswordError) throw new UploadProblem("password", "The password does not open the private key.");
    if (error instanceof UnknownEncryptionError) throw new UploadProblem("key", "The private key is encrypted in a way NerdPoll does not read. Save it without a password, or with AES-256.");
    return null;
  }
}

function keyFromPem(field: UploadField, block: PemBlock, password: string | undefined): KeyObject {
  if (block.label === "OPENSSH PRIVATE KEY") throw new UploadProblem(field, "This is an SSH key in OpenSSH's own format, not the key of a certificate. If the certificate was made with it, convert it with ssh-keygen -p -m PEM -f and its file name.");
  const locked = block.label.startsWith("ENCRYPTED") || /Proc-Type: 4,ENCRYPTED/.test(block.text);
  if (locked && password === undefined) throw new UploadProblem("password", NEEDS_PASSWORD);
  try {
    return createPrivateKey({ key: block.text, ...(locked ? { passphrase: password } : {}) });
  } catch {
    // Damaged, a wrong password, or an encryption OpenSSL 3 no longer reads.
  }
  const own = locked ? unlock(() => (block.label.startsWith("ENCRYPTED") ? readEncryptedKey(bodyOf(block.text), password) : readOldPemKey(block.text, password!))) : null;
  if (own) return own;
  throw new UploadProblem(field, "The private key in this file is damaged. Choose the original file again.");
}

const bodyOf = (block: string): Buffer => Buffer.from(block.split("\n").filter((line) => !line.startsWith("-----")).join(""), "base64");

/** Everything in one file, by what is in it and not by its name. */
function readFile(field: UploadField, data: Buffer, password: string | undefined): Contents {
  const out: Contents = { certificates: [], keys: [] };
  if (data.length === 0) throw new UploadProblem(field, "This file is empty.");
  const text = textOf(data);
  // Copied out of a mail or a web page, the lines can be indented.
  const blocks = pemBlocks(text.replaceAll("\r", "").replace(/^[ \t]+|[ \t]+$/gm, ""));
  if (blocks.length > 0) {
    for (const block of blocks) {
      if (block.label.endsWith("CERTIFICATE")) out.certificates.push(certificateFrom(field, block.text));
      else if (block.label.endsWith("PRIVATE KEY")) out.keys.push(keyFromPem(field, block, password));
      else if (block.label === "PKCS7" || block.label === "CMS" || block.label === "CERTIFICATE CHAIN") out.certificates.push(...(signedDataCertificates(bodyOf(block.text)) ?? []).map((item) => certificateFrom(field, item)));
      else if (block.label.endsWith("CERTIFICATE REQUEST")) throw new UploadProblem(field, "This is a certificate request (CSR), not a certificate. Send it to your CA, and upload the certificate you get back.");
    }
    return out;
  }
  // Base64 without its first and last line.
  if (/^[\w+/=\s-]+$/.test(text) && text.trim().startsWith("MI")) {
    const inside = Buffer.from(text, "base64");
    if (inside[0] === 0x30) return readBytes(field, inside, password);
  }
  return readBytes(field, data, password);
}

function readPfx(field: UploadField, data: Buffer, password: string | undefined): Contents {
  try {
    const { keys, certificates } = readPkcs12(data, password ?? "");
    return { keys, certificates: certificates.map((item) => certificateFrom(field, item)) };
  } catch (error) {
    if (!(error instanceof Pkcs12Error)) throw error;
    if (error.reason !== "password") throw new UploadProblem(field, error.message);
    if (field === "authorities") throw new UploadProblem(field, "This PFX file has a password. For the CA, upload its certificate by itself (.crt, .cer, .pem).");
    throw new UploadProblem("password", password === undefined ? "This file has a password. Enter the one it was exported with." : error.message);
  }
}

function readBytes(field: UploadField, data: Buffer, password: string | undefined): Contents {
  if (isJavaStore(data)) throw new UploadProblem(field, "This is a Java keystore (JKS). Convert it to a PFX file with keytool -importkeystore and -deststoretype pkcs12, and upload that.");
  if (isPkcs12(data)) return readPfx(field, data, password);
  const chain = signedDataCertificates(data);
  if (chain) return { certificates: chain.map((item) => certificateFrom(field, item)), keys: [] };
  try {
    return { certificates: [new X509Certificate(data)], keys: [] };
  } catch {
    // Not a certificate: perhaps a key.
  }
  for (const type of ["pkcs8", "pkcs1", "sec1"] as const) {
    try {
      return { certificates: [], keys: [createPrivateKey({ key: data, format: "der", type })] };
    } catch {
      // The next form.
    }
  }
  const key = unlock(() => readEncryptedKey(data, password));
  if (key) return { certificates: [], keys: [key] };
  throw new UploadProblem(field, "This file holds no certificate and no key that NerdPoll can read. It takes PEM and DER (.crt, .cer, .pem, .der, .key), PKCS #7 (.p7b), and PFX (.pfx, .p12) files.");
}

let publicRoots: X509Certificate[] | null = null;
let otherRoots: X509Certificate[] | null = null;
const signs = (authority: X509Certificate, certificate: X509Certificate): boolean => certificate.issuer === authority.subject && verifies(certificate, authority);
const latestFirst = (a: X509Certificate, b: X509Certificate) => Date.parse(b.validTo) - Date.parse(a.validTo);

/** The CA that signed it: among those given, then the public ones, then NODE_EXTRA_CA_CERTS. */
function signerOf(certificate: X509Certificate, pool: X509Certificate[]): { authority: X509Certificate; isPublic: boolean } | null {
  publicRoots ??= rootCertificates.map((item) => new X509Certificate(item));
  const known = publicRoots.find((item) => signs(item, certificate));
  if (known) return { authority: known, isPublic: true };
  // A CA that was renewed has two certificates with one key.
  const mine = pool.filter((item) => isAuthority(item) && signs(item, certificate)).sort(latestFirst)[0];
  if (mine) return { authority: mine, isPublic: false };
  otherRoots ??= startingAuthorities().filter((item) => !rootCertificates.includes(item)).flatMap((item) => pemBlocks(item).map((block) => new X509Certificate(block.text)));
  const extra = otherRoots.find((item) => signs(item, certificate));
  return extra ? { authority: extra, isPublic: false } : null;
}

const MAX_CHAIN = 8;

type Chain = Pick<Material, "intermediates" | "root" | "publicAuthority"> & { /** The CA at the top is not here: this is who it is. */ missing?: string };

function buildChain(certificate: X509Certificate, pool: X509Certificate[]): Chain | Problem {
  if (selfSigned(certificate)) return { intermediates: [], root: certificate, publicAuthority: false };
  const intermediates: X509Certificate[] = [];
  let at = certificate;
  while (intermediates.length < MAX_CHAIN) {
    const signer = signerOf(at, pool);
    if (!signer) {
      const wanted = issuerName(at);
      const what = "The certificate";
      const sameName = pool.some((item) => item.subject === at.issuer);
      // Computers can trust a CA in the middle, or have the one at the top already. All there is gets sent.
      if (at !== certificate) return { intermediates, root: at, publicAuthority: false, missing: wanted };
      return {
        field: "authorities",
        text: sameName
          ? `${what} was signed by another CA of the name ${wanted} than the one here. If you made the CA more than once, upload the one that signed this certificate.`
          : `${what} was signed by ${wanted}, which is not here. Upload the certificate of that CA.`,
      };
    }
    if (selfSigned(signer.authority) || signer.isPublic) return { intermediates, root: signer.authority, publicAuthority: signer.isPublic };
    if (intermediates.some((item) => item.fingerprint256 === signer.authority.fingerprint256)) break;
    intermediates.push(signer.authority);
    at = signer.authority;
  }
  return { field: "authorities", text: "The CA certificates do not lead to one at the top." };
}

const weakSignature = (certificate: X509Certificate): boolean => {
  try {
    return WEAK_SIGNATURES.has(oidOf(child(child(readDer(certificate.raw), 1), 0)));
  } catch {
    return false;
  }
};

const day = (date: string) => new Date(date).toISOString().slice(0, 10);

/** Whether the certificate is for the name or address people open NerdPoll at. */
export function covers(certificate: X509Certificate, host: string): boolean {
  const plain = host.replace(/^\[|\]$/g, "");
  if (isIP(plain)) return certificate.checkIP(plain) !== undefined;
  // Only the names it lists: browsers no longer look at the common name.
  return certificate.checkHost(plain, { subject: "never" }) !== undefined;
}

/** Names that were asked for and that the certificate is not for. A wildcard covers the names under it. */
function missingNames(certificate: X509Certificate, asked: string[]): string[] {
  const listed = new Set(namesOf(certificate).map((name) => name.toLowerCase()));
  return asked.filter((name) => !listed.has(name) && (name.startsWith("*.") || !covers(certificate, name)));
}

/** What stops every program from using it. */
function problemsOf(certificate: X509Certificate, now: number): Problem[] {
  const out: string[] = [];
  const name = nameOf(certificate);
  if (Date.parse(certificate.validTo) <= now) out.push(`The certificate ${name} expired on ${day(certificate.validTo)}. Upload a new one.`);
  // A certificate made a minute ago on a computer whose clock is ahead is fine.
  if (Date.parse(certificate.validFrom) > now + DAY) out.push(`The certificate ${name} is valid only from ${day(certificate.validFrom)}. Check the clock of this server, or wait until then.`);
  const uses = certificate.keyUsage as string[] | undefined;
  if (uses && !uses.includes(SERVER_AUTH) && !uses.includes(ANY_USE)) out.push(`The certificate ${name} is not for servers. Its extended key usage needs Server Authentication.`);
  return out.map((text) => ({ field: "certificate", text }));
}

/** What browsers alone turn down. Other programs may take it. */
function refusalsOf(certificate: X509Certificate, chain: Chain): string[] {
  const out: string[] = [];
  if (namesOf(certificate).length === 0) out.push("The certificate has no Subject Alternative Name, the list of host names and addresses it is for. Browsers warn that it is for another site.");
  const { asymmetricKeyType: type, asymmetricKeyDetails: details } = certificate.publicKey;
  if (type === "rsa" ? false : type !== "ec" || !BROWSER_CURVES.has(details?.namedCurve ?? "")) out.push(`Browsers cannot connect to a certificate with this kind of key (${keyName(certificate.publicKey)}). They take RSA, and EC with P-256, P-384, or P-521.`);
  if (type === "rsa" && (details?.modulusLength ?? 0) < 2048) out.push(`The RSA key has ${details?.modulusLength} bits. Browsers want 2048 or more, and a key this short can be broken.`);
  if ((chain.root !== certificate && weakSignature(certificate)) || chain.intermediates.some(weakSignature)) out.push("The certificate, or a CA below the top, is signed with SHA-1 or MD5. Browsers turn those down.");
  return out;
}

function warningsOf(certificate: X509Certificate, chain: Chain, host: string, now: number, warnDays: number): string[] {
  const out: string[] = [];
  if (host && namesOf(certificate).length > 0 && !covers(certificate, host)) {
    out.push(`You opened NerdPoll at ${host}, and the certificate is not for that name. It is for ${namesOf(certificate).slice(0, 5).join(", ")}. Browsers will warn at ${host}.`);
  }
  if (Date.parse(certificate.validFrom) > now) out.push(`The certificate is valid from ${iso(certificate.validFrom).slice(0, 16).replace("T", " ")} UTC. Browsers turn it down until then.`);
  if (chain.missing) out.push(`${nameOf(chain.root)} was signed by ${chain.missing}, which is not here. Computers that do not trust ${chain.missing} already must trust ${nameOf(chain.root)}.`);
  const left = Math.floor((Date.parse(certificate.validTo) - now) / DAY);
  if (left <= warnDays) out.push(`The certificate expires on ${day(certificate.validTo)}, in ${left} ${left === 1 ? "day" : "days"}.`);
  const lifetime = Math.round((Date.parse(certificate.validTo) - Date.parse(certificate.validFrom)) / DAY);
  if (!chain.publicAuthority && lifetime > APPLE_DAYS) out.push(`The certificate is valid for ${lifetime} days. Safari and other Apple software take ${APPLE_DAYS} at most.`);
  return out;
}

export type ReadOptions = {
  /** The CAs already in the trust store. */
  stored?: X509Certificate[];
  /** The host name or address the administrator's browser uses, without its port. */
  host?: string;
  now?: number;
  /** An expiry within this many days is worth a warning. */
  warnDays?: number;
  /** The signing request that waits for its certificate (#278). Its key is read only when it is needed. */
  request?: { publicKey: KeyObject; names: string[]; key: () => KeyObject | null };
  /** The certificate must be the one made from that request. A key in the files does not count. */
  signed?: boolean;
};

export function readUpload(upload: Upload, { stored = [], host = "", now = Date.now(), warnDays = 30, request, signed = false }: ReadOptions = {}): Reading {
  const problems: Problem[] = [];
  const warnings: string[] = [];
  const refusals: string[] = [];
  const attempt = <T>(read: () => T): T | null => {
    try {
      return read();
    } catch (error) {
      if (!(error instanceof UploadProblem)) throw error;
      problems.push({ field: error.field, text: error.message });
      return null;
    }
  };

  const main = attempt(() => readFile("certificate", upload.certificate, upload.password));
  const keyFile = upload.key ? attempt(() => readFile("key", upload.key!, upload.password)) : null;
  const uploaded: X509Certificate[] = [];
  for (const data of upload.authorities ?? []) {
    const contents = attempt(() => readFile("authorities", data, upload.password));
    if (!contents) continue;
    if (contents.certificates.length === 0) problems.push({ field: "authorities", text: "This file holds a private key, not a CA certificate. Keep the CA's key to yourself, and upload its certificate." });
    else if (contents.keys.length > 0) warnings.push("The CA file has a private key in it as well. NerdPoll does not need it and does not keep it. Keep it to yourself.");
    uploaded.push(...contents.certificates);
  }
  const done = (): Reading => ({ problems, refusals, warnings, material: null, facts: null });
  if (!main || (upload.key && !keyFile)) return done();
  if (main.certificates.length === 0) {
    problems.push({ field: "certificate", text: "This file holds a private key, not a certificate. Upload the certificate here, and the key as the private key." });
    return done();
  }
  if (keyFile && keyFile.keys.length === 0) {
    problems.push({ field: "key", text: "This file holds a certificate, not a private key. Upload the key that was made with the certificate." });
    return done();
  }

  // The certificate and its key: found by each other, in whichever file and order they are.
  const keys = [...(keyFile?.keys ?? []), ...main.keys];
  const asked = (item: X509Certificate) => request?.publicKey.equals(item.publicKey) === true;
  if (request && (signed || (keys.length === 0 && main.certificates.some(asked)))) {
    if (!main.certificates.some(asked)) {
      const swapped = uploaded.find(asked);
      problems.push({
        field: "certificate",
        text: swapped
          ? `The certificate of your signing request, ${nameOf(swapped)}, is among the CA certificates. The two files are the wrong way round.`
          : `The certificate ${nameOf(main.certificates[0]!)} belongs to another key, not to the one of your signing request. Upload the certificate your CA made from this request. The request keeps waiting.`,
      });
      return done();
    }
    const key = request.key();
    if (!key) {
      problems.push({ field: "certificate", text: "NerdPoll cannot read the private key of the signing request: it was saved with another secret key. Discard the request and create a new one." });
      return done();
    }
    keys.splice(0, keys.length, key);
  }
  if (keys.length === 0) {
    problems.push({ field: "key", text: "Upload the private key that was made with this certificate too. Without it, NerdPoll cannot prove that the certificate is its own." });
    return done();
  }
  const pair = (from: X509Certificate[]) => {
    for (const certificate of from) for (const key of keys) if (certificate.checkPrivateKey(key)) return { certificate, key };
    return null;
  };
  const found = pair(main.certificates);
  if (!found) {
    const swapped = pair(uploaded);
    problems.push(
      swapped
        ? { field: "certificate", text: `The key belongs to ${nameOf(swapped.certificate)}, which is among the CA certificates. The two files are the wrong way round.` }
        : { field: "key", text: `The private key does not belong to the certificate ${nameOf(main.certificates[0]!)}. Upload the key that was made with it.` },
    );
    return done();
  }

  const { certificate, key } = found;
  problems.push(...problemsOf(certificate, now));
  const pool = [...main.certificates.filter((item) => item !== certificate), ...uploaded, ...stored];
  const chain = buildChain(certificate, pool);
  if ("field" in chain) {
    problems.push(chain);
    return done();
  }
  for (const authority of unique(chain.publicAuthority || chain.root === certificate ? chain.intermediates : [...chain.intermediates, chain.root])) {
    if (Date.parse(authority.validTo) <= now) problems.push({ field: "authorities", text: `The CA certificate ${nameOf(authority)} expired on ${day(authority.validTo)}.` });
  }
  refusals.push(...refusalsOf(certificate, chain));
  warnings.push(...warningsOf(certificate, chain, host, now, warnDays));
  const left = request && asked(certificate) ? missingNames(certificate, request.names) : [];
  if (left.length > 0) warnings.push(`Your CA left out names that the request asked for: ${left.slice(0, 5).join(", ")}${left.length > 5 ? `, and ${left.length - 5} more` : ""}. Browsers will warn there.`);

  const { missing: _, ...served } = chain;
  // The trust store gets what computers must trust: a CA in the middle only when nothing above it is here.
  const authorities = [...main.certificates, ...uploaded].filter((item) => item.fingerprint256 !== certificate.fingerprint256 && (selfSigned(item) || item === chain.root) && !publicRoots?.some((known) => known.fingerprint256 === item.fingerprint256));
  const material: Material = { certificate, key, ...served, authorities: unique(authorities) };
  return { problems, refusals, warnings, material: problems.length === 0 ? material : null, facts: factsOf(material) };
}

const unique = (items: X509Certificate[]) => [...new Map(items.map((item) => [item.fingerprint256, item])).values()];

/** Certificates for the trust store by themselves. */
export function readAuthorities(files: Buffer[]): { problems: Problem[]; authorities: X509Certificate[] } {
  const problems: Problem[] = [];
  const authorities: X509Certificate[] = [];
  for (const data of files) {
    try {
      const { certificates } = readFile("authorities", data, undefined);
      if (certificates.length === 0) problems.push({ field: "authorities", text: "This file holds a private key, not a CA certificate. Keep the CA's key to yourself, and upload its certificate." });
      for (const item of certificates) {
        // A self-signed server certificate can be trusted by itself, as in a browser.
        if (!isAuthority(item)) problems.push({ field: "authorities", text: `${nameOf(item)} is not a CA certificate. Upload the certificate of the CA that signed it: ${issuerName(item)}.` });
        else authorities.push(item);
      }
    } catch (error) {
      if (!(error instanceof UploadProblem)) throw error;
      problems.push({ field: error.field, text: error.message });
    }
  }
  return { problems, authorities: unique(authorities) };
}
