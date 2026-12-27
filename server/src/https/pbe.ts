/**
 * Decrypts what is encrypted with a password in certificate files: private keys
 * (PKCS #8) and PKCS #12. OpenSSL 3, and so Node, reads only the newer half of
 * these. Hosts still write the older half: Windows and macOS exports with RC2
 * and 3DES, and files made with OpenSSL 1.
 *
 * - PBES2 (RFC 8018): PBKDF2 or scrypt, with AES, 3DES, DES, or RC2
 * - PBES1 (RFC 8018): MD5 or SHA-1, with DES or RC2
 * - PKCS #12's own (RFC 7292): SHA-1, with 3DES, RC2, or RC4
 *
 * Only to read a file its owner uploads. NerdPoll encrypts nothing with it.
 */
import { createDecipheriv, createHash, createPrivateKey, pbkdf2Sync, scryptSync, type KeyObject } from "node:crypto";
import { child, children, DerError, octetsOf, oidOf, readDer, smallInteger, type DerNode } from "../security/derRead.js";
import { rc2CbcDecrypt } from "./rc2.js";

export class WrongPasswordError extends Error {
  constructor() {
    super("The password is wrong.");
    this.name = "WrongPasswordError";
  }
}
/** The file is whole, and encrypted in a way that is not read here. */
export class UnknownEncryptionError extends Error {
  constructor() {
    super("The encryption is not known.");
    this.name = "UnknownEncryptionError";
  }
}

const PBES2 = "1.2.840.113549.1.5.13";
const PBKDF2 = "1.2.840.113549.1.5.12";
const SCRYPT = "1.3.6.1.4.1.11591.4.11";
const DES = "1.3.14.3.2.7";
const RC2 = "1.2.840.113549.3.2";

const PRFS: Record<string, string> = {
  "1.2.840.113549.2.7": "sha1",
  "1.2.840.113549.2.8": "sha224",
  "1.2.840.113549.2.9": "sha256",
  "1.2.840.113549.2.10": "sha384",
  "1.2.840.113549.2.11": "sha512",
};
const CIPHERS: Record<string, { name: string; key: number }> = {
  "2.16.840.1.101.3.4.1.2": { name: "aes-128-cbc", key: 16 },
  "2.16.840.1.101.3.4.1.22": { name: "aes-192-cbc", key: 24 },
  "2.16.840.1.101.3.4.1.42": { name: "aes-256-cbc", key: 32 },
  "1.2.392.200011.61.1.1.1.2": { name: "camellia-128-cbc", key: 16 },
  "1.2.392.200011.61.1.1.1.3": { name: "camellia-192-cbc", key: 24 },
  "1.2.392.200011.61.1.1.1.4": { name: "camellia-256-cbc", key: 32 },
  "1.2.840.113549.3.7": { name: "des-ede3-cbc", key: 24 },
};
const PBES1: Record<string, { hash: string; cipher: "des" | "rc2" }> = {
  "1.2.840.113549.1.5.3": { hash: "md5", cipher: "des" },
  "1.2.840.113549.1.5.6": { hash: "md5", cipher: "rc2" },
  "1.2.840.113549.1.5.10": { hash: "sha1", cipher: "des" },
  "1.2.840.113549.1.5.11": { hash: "sha1", cipher: "rc2" },
};
const PKCS12_PBE: Record<string, { cipher: "3des" | "rc2" | "rc4"; key: number }> = {
  "1.2.840.113549.1.12.1.1": { cipher: "rc4", key: 16 },
  "1.2.840.113549.1.12.1.2": { cipher: "rc4", key: 5 },
  "1.2.840.113549.1.12.1.3": { cipher: "3des", key: 24 },
  "1.2.840.113549.1.12.1.4": { cipher: "3des", key: 16 },
  "1.2.840.113549.1.12.1.5": { cipher: "rc2", key: 16 },
  "1.2.840.113549.1.12.1.6": { cipher: "rc2", key: 5 },
};
/** More than any program writes: a file must not keep the server busy for minutes. */
const MAX_ITERATIONS = 2_000_000;

export function iterations(node: DerNode): number {
  const count = smallInteger(node);
  if (count < 1 || count > MAX_ITERATIONS) throw new DerError();
  return count;
}

/** The password as PKCS #12 wants it: UTF-16 with a zero at the end. */
export const pkcs12Password = (password: string): Buffer => Buffer.from(`${password}\0`, "utf16le").swap16();

/** PKCS #12's own key derivation (RFC 7292, appendix B). `id` is 1 for a key, 2 for an IV, 3 for a MAC key. */
export function pkcs12Kdf(hash: string, password: Buffer, salt: Buffer, id: 1 | 2 | 3, count: number, length: number): Buffer {
  const v = hash === "sha384" || hash === "sha512" ? 128 : 64;
  const fill = (source: Buffer) => (source.length === 0 ? Buffer.alloc(0) : Buffer.alloc(v * Math.ceil(source.length / v), source));
  const block = Buffer.concat([fill(salt), fill(password)]);
  const out: Buffer[] = [];
  let have = 0;
  while (have < length) {
    let a = createHash(hash).update(Buffer.alloc(v, id)).update(block).digest();
    for (let i = 1; i < count; i += 1) a = createHash(hash).update(a).digest();
    out.push(a);
    have += a.length;
    const b = Buffer.alloc(v, a);
    for (let at = 0; at < block.length; at += v) {
      let carry = 1;
      for (let i = v - 1; i >= 0; i -= 1) {
        carry += block[at + i]! + b[i]!;
        block[at + i] = carry & 0xff;
        carry >>= 8;
      }
    }
  }
  return Buffer.concat(out).subarray(0, length);
}

function unpad(data: Buffer): Buffer {
  const n = data.at(-1) ?? 0;
  if (n < 1 || n > 16 || n > data.length || !data.subarray(-n).every((byte) => byte === n)) throw new WrongPasswordError();
  return data.subarray(0, -n);
}

function withCipher(name: string, key: Buffer, iv: Buffer, data: Buffer): Buffer {
  try {
    const decipher = createDecipheriv(name, key, iv);
    return Buffer.concat([decipher.update(data), decipher.final()]);
  } catch {
    throw new WrongPasswordError();
  }
}

/** DES is 3DES with the same key three times, and OpenSSL 3 still has 3DES. */
const des = (key: Buffer, iv: Buffer, data: Buffer): Buffer => withCipher("des-ede3-cbc", Buffer.concat([key, key, key]), iv, data);

function rc2(key: Buffer, iv: Buffer, data: Buffer, effectiveBits: number): Buffer {
  const plain = rc2CbcDecrypt(data, key, iv, effectiveBits);
  if (!plain) throw new DerError();
  return unpad(plain);
}

/** A stream cipher has no padding to tell a wrong password by: what comes out is then no DER, and the caller says so. */
export function rc4(key: Buffer, data: Buffer): Buffer {
  const s = Uint8Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i += 1) {
    j = (j + s[i]! + key[i % key.length]!) & 0xff;
    [s[i], s[j]] = [s[j]!, s[i]!];
  }
  let i = 0;
  let j = 0;
  return Buffer.from(data.map((byte) => {
    i = (i + 1) & 0xff;
    j = (j + s[i]!) & 0xff;
    [s[i], s[j]] = [s[j]!, s[i]!];
    return byte ^ s[(s[i]! + s[j]!) & 0xff]!;
  }));
}

/** RC2's effective key bits, as RFC 8018 writes them. */
const RC2_BITS: Record<number, number> = { 160: 40, 120: 64, 58: 128 };

function pbes2(parameters: DerNode, data: Buffer, password: string): Buffer {
  const [kdf, scheme] = children(parameters);
  if (!kdf || !scheme) throw new DerError();
  const id = oidOf(child(scheme, 0));
  const how = CIPHERS[id];
  const secret = Buffer.from(password, "utf8");
  const derive = (length: number): Buffer => {
    const given = children(child(kdf, 1, 0x30));
    const kind = oidOf(child(kdf, 0));
    if (kind === SCRYPT) {
      const [salt, n, r, p] = given;
      if (!salt || !n || !r || !p) throw new DerError();
      return scryptSync(secret, octetsOf(salt), length, { N: smallInteger(n), r: smallInteger(r), p: smallInteger(p), maxmem: 256 * 1024 * 1024 });
    }
    if (kind !== PBKDF2) throw new UnknownEncryptionError();
    const prf = given.slice(2).find((node) => node.tag === 0x30);
    const digest = prf ? PRFS[oidOf(child(prf, 0))] : "sha1";
    if (!digest) throw new UnknownEncryptionError();
    return pbkdf2Sync(secret, octetsOf(given[0]!), iterations(given[1]!), length, digest);
  };
  if (how) return withCipher(how.name, derive(how.key), octetsOf(child(scheme, 1)), data);
  if (id === DES) return des(derive(8), octetsOf(child(scheme, 1)), data);
  if (id === RC2) {
    const given = children(child(scheme, 1, 0x30));
    const iv = given.at(-1);
    if (!iv) throw new DerError();
    const bits = given.length > 1 ? RC2_BITS[smallInteger(given[0]!)] : 32;
    if (!bits) throw new UnknownEncryptionError();
    // The key is as long as its effective bits, unless the derivation says otherwise.
    const length = children(child(kdf, 1, 0x30)).slice(2).find((node) => node.tag === 0x02);
    return rc2(derive(length ? smallInteger(length) : bits / 8), octetsOf(iv), data, bits);
  }
  throw new UnknownEncryptionError();
}

/**
 * `algorithm` is the AlgorithmIdentifier beside the data. `secret` is the password in PKCS #12's form, when the file
 * has shown which form it uses.
 */
export function decryptWithPassword(algorithm: DerNode, data: Buffer, password: string, secret = pkcs12Password(password)): Buffer {
  const id = oidOf(child(algorithm, 0));
  if (id === PBES2) return pbes2(child(algorithm, 1, 0x30), data, password);
  const own = PKCS12_PBE[id];
  const old = PBES1[id];
  if (!own && !old) throw new UnknownEncryptionError();
  const parameters = child(algorithm, 1, 0x30);
  const salt = octetsOf(child(parameters, 0));
  const count = iterations(child(parameters, 1));
  if (own) {
    const key = pkcs12Kdf("sha1", secret, salt, 1, count, own.key);
    if (own.cipher === "rc4") return rc4(key, data);
    const iv = pkcs12Kdf("sha1", secret, salt, 2, count, 8);
    if (own.cipher === "rc2") return rc2(key, iv, data, own.key * 8);
    // Two keys: the first is used twice.
    return withCipher("des-ede3-cbc", own.key === 24 ? key : Buffer.concat([key, key.subarray(0, 8)]), iv, data);
  }
  let derived = createHash(old!.hash).update(password, "utf8").update(salt).digest();
  for (let i = 1; i < count; i += 1) derived = createHash(old!.hash).update(derived).digest();
  const [key, iv] = [derived.subarray(0, 8), derived.subarray(8, 16)];
  return old!.cipher === "des" ? des(key, iv, data) : rc2(key, iv, data, 64);
}

/**
 * An encrypted private key by itself (PKCS #8), in any of the encryptions above. Null when the data is something else.
 * Throws WrongPasswordError and UnknownEncryptionError.
 */
export function readEncryptedKey(data: Buffer, password: string | undefined): KeyObject | "locked" | null {
  let parts: DerNode[];
  try {
    parts = children(readDer(data));
    if (parts.length !== 2 || parts[0]!.tag !== 0x30 || parts[1]!.tag !== 0x04) return null;
    oidOf(child(parts[0]!, 0));
  } catch {
    return null;
  }
  if (password === undefined) return "locked";
  const plain = decryptWithPassword(parts[0]!, octetsOf(parts[1]!), password);
  try {
    return createPrivateKey({ key: plain, format: "der", type: "pkcs8" });
  } catch {
    // A password that happens to end in valid padding.
    throw new WrongPasswordError();
  }
}

/**
 * A key as OpenSSL 1 wrote it with a password: PEM with a DEK-Info line, and a key made with MD5. Node reads those with
 * AES and 3DES itself; this adds DES and RC2. Null for another cipher or a damaged file.
 */
export function readOldPemKey(block: string, password: string): KeyObject | null {
  const info = /^DEK-Info: (DES|RC2|RC2-40|RC2-64)-CBC,([0-9A-F]{16})$/im.exec(block);
  if (!info) {
    // Whole, in a cipher Node reads: then it was the password.
    if (/^DEK-Info: (AES-\d+|DES-EDE3)-CBC,[0-9A-F]+$/im.test(block)) throw new WrongPasswordError();
    throw new UnknownEncryptionError();
  }
  const iv = Buffer.from(info[2]!, "hex");
  const cipher = info[1]!.toUpperCase();
  const length = { DES: 8, RC2: 16, "RC2-40": 5, "RC2-64": 8 }[cipher]!;
  const key = createHash("md5").update(password, "utf8").update(iv).digest().subarray(0, length);
  const data = Buffer.from(block.split("\n").filter((line) => line && !line.startsWith("-----") && !line.includes(":")).join(""), "base64");
  const plain = cipher === "DES" ? des(key, iv, data) : rc2(key, iv, data, length * 8);
  for (const type of ["pkcs1", "sec1"] as const) {
    try {
      return createPrivateKey({ key: plain, format: "der", type });
    } catch {
      // The other form.
    }
  }
  throw new WrongPasswordError();
}
