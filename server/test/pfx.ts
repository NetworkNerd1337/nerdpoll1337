// Writes PKCS #12 files (.pfx) for the tests, when they run: no private key is committed. It covers what the reader in
// src/https/pkcs12.ts reads: AES with PBES2 as today's Windows, OpenSSL, and macOS write it, and 3DES as older ones do.
import { createCipheriv, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { explicit, integer, nul, octets, oid, seq, set, tlv } from "../src/security/der.js";
import { pkcs12Kdf, pkcs12Password as bmp } from "../src/https/pbe.js";
import type { MadeCertificate } from "./certs.js";

const number = (value: number) => integer(Buffer.from(value.toString(16).padStart(value > 0xffff ? 6 : 4, "0"), "hex"));
const ROUNDS = 2048;

type Encryption = "aes" | "3des";

function encrypt(plain: Buffer, password: string, how: Encryption): { algorithm: Buffer; data: Buffer } {
  const salt = randomBytes(8);
  if (how === "3des") {
    const cipher = createCipheriv("des-ede3-cbc", pkcs12Kdf("sha1", bmp(password), salt, 1, ROUNDS, 24), pkcs12Kdf("sha1", bmp(password), salt, 2, ROUNDS, 8));
    return { algorithm: seq(oid("1.2.840.113549.1.12.1.3"), seq(octets(salt), number(ROUNDS))), data: Buffer.concat([cipher.update(plain), cipher.final()]) };
  }
  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-256-cbc", pbkdf2Sync(password, salt, ROUNDS, 32, "sha256"), iv);
  const kdf = seq(oid("1.2.840.113549.1.5.12"), seq(octets(salt), number(ROUNDS), seq(oid("1.2.840.113549.2.9"), nul())));
  return { algorithm: seq(oid("1.2.840.113549.1.5.13"), seq(kdf, seq(oid("2.16.840.1.101.3.4.1.42"), octets(iv)))), data: Buffer.concat([cipher.update(plain), cipher.final()]) };
}

export function makePfx(options: { identity: MadeCertificate; also?: MadeCertificate[]; password: string; how?: Encryption }): Buffer {
  const how = options.how ?? "aes";
  const certificates = [options.identity, ...(options.also ?? [])].map((item) => seq(oid("1.2.840.113549.1.12.10.1.3"), explicit(0, seq(oid("1.2.840.113549.1.9.22.1"), explicit(0, octets(item.der))))));
  const sealed = encrypt(seq(...certificates), options.password, how);
  const certificateSafe = seq(oid("1.2.840.113549.1.7.6"), explicit(0, seq(integer(Buffer.from([0])), seq(oid("1.2.840.113549.1.7.1"), sealed.algorithm, tlv(0x80, sealed.data)))));
  const key = encrypt(options.identity.privateKey.export({ type: "pkcs8", format: "der" }), options.password, how);
  const keySafe = seq(oid("1.2.840.113549.1.7.1"), explicit(0, octets(seq(seq(oid("1.2.840.113549.1.12.10.1.2"), explicit(0, seq(key.algorithm, octets(key.data))), set())))));
  const content = seq(certificateSafe, keySafe);
  const salt = randomBytes(8);
  const digest = createHmac("sha256", pkcs12Kdf("sha256", bmp(options.password), salt, 3, ROUNDS, 32)).update(content).digest();
  const mac = seq(seq(seq(oid("2.16.840.1.101.3.4.2.1"), nul()), octets(digest)), octets(salt), number(ROUNDS));
  return seq(integer(Buffer.from([3])), seq(oid("1.2.840.113549.1.7.1"), explicit(0, octets(content))), mac);
}
