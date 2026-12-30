/**
 * A certificate signing request (#278): what a CA needs to sign a certificate
 * for a key that stays here (PKCS #10, RFC 2986). NerdPoll signs only the
 * request, with the request's own key, which proves that it holds that key.
 */
import { isIP } from "node:net";
import { sign, type KeyObject } from "node:crypto";
import { bits, explicit, integer, oid, pem, seq, set, tlv, utf8 } from "../security/der.js";
import { commonName, newPair, serverExtensions, signatureOf, type KeyChoice } from "./generate.js";

/** Who asks, as a certificate names it. Each is optional, and '' for not given. */
export type RequestSubject = { organization: string; unit: string; city: string; state: string; country: string };

/** The most characters each holds (RFC 5280, appendix A). */
export const SUBJECT_LIMITS = { organization: 64, unit: 64, city: 128, state: 128 } as const;

export type SigningRequest = { csr: string; key: KeyObject; publicKey: KeyObject };

/** Make a key and a request for these names, which readName gave. */
export async function signingRequest(names: string[], kind: KeyChoice, about: RequestSubject): Promise<SigningRequest> {
  const { privateKey, publicKey } = await newPair(kind);
  const { hash, algorithm } = signatureOf(kind);
  const part = (id: string, value: Buffer) => set(seq(oid(id), value));
  const subject = seq(
    // A country is a PrintableString of two letters.
    ...(about.country ? [part("2.5.4.6", tlv(0x13, Buffer.from(about.country, "ascii")))] : []),
    ...(about.state ? [part("2.5.4.8", utf8(about.state))] : []),
    ...(about.city ? [part("2.5.4.7", utf8(about.city))] : []),
    ...(about.organization ? [part("2.5.4.10", utf8(about.organization))] : []),
    ...(about.unit ? [part("2.5.4.11", utf8(about.unit))] : []),
    part("2.5.4.3", utf8(commonName(names))),
  );
  const info = seq(
    integer(Buffer.from([0])),
    subject,
    publicKey.export({ type: "spki", format: "der" }),
    // extensionRequest: what the certificate should say.
    explicit(0, seq(oid("1.2.840.113549.1.9.14"), set(seq(...serverExtensions(names, kind))))),
  );
  return { csr: pem("CERTIFICATE REQUEST", seq(info, algorithm, bits(sign(hash, info, privateKey)))), key: privateKey, publicKey };
}

/** Names that were asked for and that a certificate does not list. */
export const missingNames = (asked: string[], got: string[]): string[] => {
  const plain = (name: string) => (isIP(name) ? name : name.toLowerCase());
  const has = new Set(got.map(plain));
  return asked.filter((name) => !has.has(plain(name)));
};
