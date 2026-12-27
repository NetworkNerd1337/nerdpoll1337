/**
 * Reads a PKCS #12 file (.pfx, .p12; RFC 7292): the way Windows and macOS hand
 * out a certificate with its private key. Node can serve TLS from one, but
 * tells nothing about what is in it, and refuses the encryption older exports
 * have. This gives the key and the certificates themselves.
 */
import { createHash, createHmac, createPrivateKey, timingSafeEqual, type KeyObject } from "node:crypto";
import { child, children, DerError, octetsOf, oidOf, readDer, smallInteger, type DerNode } from "../security/derRead.js";
import { decryptWithPassword, iterations, pkcs12Kdf, pkcs12Password, UnknownEncryptionError, WrongPasswordError } from "./pbe.js";

export type Pkcs12Contents = { keys: KeyObject[]; certificates: Buffer[] };

/** What is wrong with the file, for the person who chose it. */
export class Pkcs12Error extends Error {
  constructor(
    message: string,
    readonly reason: "password" | "file",
  ) {
    super(message);
    this.name = "Pkcs12Error";
  }
}

const wrongPassword = () => new Pkcs12Error("The password does not open this file.", "password");
const unsupported = (what: string) => new Pkcs12Error(`This file ${what}, which NerdPoll does not read. Export it again with AES-256, or upload the certificate and its key as PEM files.`, "file");

const DATA = "1.2.840.113549.1.7.1";
const ENCRYPTED_DATA = "1.2.840.113549.1.7.6";
const KEY_BAG = "1.2.840.113549.1.12.10.1.1";
const SHROUDED_KEY_BAG = "1.2.840.113549.1.12.10.1.2";
const CERT_BAG = "1.2.840.113549.1.12.10.1.3";
const SAFE_CONTENTS_BAG = "1.2.840.113549.1.12.10.1.6";
const X509_CERTIFICATE = "1.2.840.113549.1.9.22.1";
const PBMAC1 = "1.2.840.113549.1.5.14";

const HASHES: Record<string, string> = {
  "1.2.840.113549.2.5": "md5",
  "1.3.14.3.2.26": "sha1",
  "2.16.840.1.101.3.4.2.4": "sha224",
  "2.16.840.1.101.3.4.2.1": "sha256",
  "2.16.840.1.101.3.4.2.2": "sha384",
  "2.16.840.1.101.3.4.2.3": "sha512",
};

/** The file's own seal says whether the password is right, before anything is decrypted. Gives the password in the form the file uses. */
function openMac(mac: DerNode, content: Buffer, password: string): Buffer {
  const [digestInfo, salt, count] = children(mac);
  if (!digestInfo || !salt) throw new DerError();
  const algorithm = oidOf(child(child(digestInfo, 0), 0));
  // The newer seal (RFC 9579). The encryption inside tells a wrong password too.
  if (algorithm === PBMAC1) return pkcs12Password(password);
  const hash = HASHES[algorithm];
  if (!hash) throw unsupported("is sealed with a hash");
  const expected = octetsOf(child(digestInfo, 1));
  const size = createHash(hash).digest().length;
  const rounds = count ? iterations(count) : 1;
  const matches = (secret: Buffer) => {
    const actual = createHmac(hash, pkcs12Kdf(hash, secret, octetsOf(salt), 3, rounds, size)).update(content).digest();
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  };
  // No password is written in two ways: as an empty text, and as nothing.
  const written = pkcs12Password(password);
  if (matches(written)) return written;
  if (password === "" && matches(Buffer.alloc(0))) return Buffer.alloc(0);
  throw wrongPassword();
}

/** Whether the data looks like PKCS #12: a sequence that starts with version 3. */
export function isPkcs12(data: Buffer): boolean {
  try {
    const file = readDer(data);
    return file.tag === 0x30 && smallInteger(child(file, 0)) === 3 && oidOf(child(child(file, 1, 0x30), 0)).startsWith("1.2.840.113549.1.7.");
  } catch {
    return false;
  }
}

export function readPkcs12(data: Buffer, password: string): Pkcs12Contents {
  const found: Pkcs12Contents = { keys: [], certificates: [] };

  let secret = pkcs12Password(password);

  const readBags = (contents: Buffer, depth: number): void => {
    if (depth > 4) throw new DerError();
    for (const bag of children(readDer(contents))) {
      const kind = oidOf(child(bag, 0));
      const value = child(child(bag, 1, 0xa0), 0);
      if (kind === KEY_BAG) found.keys.push(createPrivateKey({ key: value.raw, format: "der", type: "pkcs8" }));
      else if (kind === SHROUDED_KEY_BAG) {
        const plain = decryptWithPassword(child(value, 0), octetsOf(child(value, 1)), password, secret);
        found.keys.push(createPrivateKey({ key: plain, format: "der", type: "pkcs8" }));
      } else if (kind === CERT_BAG && oidOf(child(value, 0)) === X509_CERTIFICATE) found.certificates.push(Buffer.from(octetsOf(child(child(value, 1, 0xa0), 0))));
      else if (kind === SAFE_CONTENTS_BAG) readBags(value.raw, depth + 1);
    }
  };

  try {
    const file = readDer(data);
    const parts = children(file);
    const authSafe = parts[1];
    if (!authSafe) throw new DerError();
    if (oidOf(child(authSafe, 0)) !== DATA) throw unsupported("is sealed with a certificate");
    const content = octetsOf(child(child(authSafe, 1, 0xa0), 0));
    if (parts[2]) secret = openMac(parts[2], content, password);
    for (const safe of children(readDer(content))) {
      const kind = oidOf(child(safe, 0));
      const inner = child(child(safe, 1, 0xa0), 0);
      if (kind === DATA) readBags(octetsOf(inner), 0);
      else if (kind === ENCRYPTED_DATA) {
        const encrypted = child(inner, 1, 0x30);
        const bytes = children(encrypted)[2];
        if (!bytes) continue;
        readBags(decryptWithPassword(child(encrypted, 1), octetsOf(bytes), password, secret), 0);
      } else throw unsupported("is encrypted to a certificate");
    }
  } catch (error) {
    if (error instanceof Pkcs12Error) throw error;
    if (error instanceof WrongPasswordError) throw wrongPassword();
    if (error instanceof UnknownEncryptionError) throw unsupported("has an encryption");
    throw new Pkcs12Error("This PKCS #12 file is damaged, or is not one.", "file");
  }
  return found;
}
