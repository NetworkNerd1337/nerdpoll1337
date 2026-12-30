/**
 * The certificate NerdPoll makes for itself (#223): signed with its own key, so
 * there is no CA. Browsers warn about it until someone accepts it.
 *
 * It says that it is no CA. A computer that trusts it trusts this one server,
 * and nothing its key could sign.
 */
import { createHash, generateKeyPair, randomBytes, sign, X509Certificate, type KeyObject } from "node:crypto";
import { isIP } from "node:net";
import { hostname, networkInterfaces } from "node:os";
import { domainToASCII } from "node:url";
import { promisify } from "node:util";
import { bits, bool, explicit, integer, nul, octets, oid, pem, seq, set, time, tlv, utf8 } from "../security/der.js";
import type { Material } from "./material.js";

const DAY = 86_400_000;
/** With the day before now, 825: Apple's software takes no more. */
export const GENERATED_DAYS = 824;
export const MAX_NAMES = 50;

export const KEY_CHOICES = ["rsa-4096", "rsa-2048", "rsa-8192", "ec-256", "ec-384"] as const;
export type KeyChoice = (typeof KEY_CHOICES)[number];

const makePair = promisify(generateKeyPair) as (type: string, options: object) => Promise<{ privateKey: KeyObject; publicKey: KeyObject }>;
const CURVES = { "ec-256": "prime256v1", "ec-384": "secp384r1" } as const;

/** Beside the event loop: 8192 bits take many seconds. */
export const newPair = (kind: KeyChoice) => (kind === "ec-256" || kind === "ec-384" ? makePair("ec", { namedCurve: CURVES[kind] }) : makePair("rsa", { modulusLength: Number(kind.slice(4)) }));

/** The choice that makes a key like this one, for a renewal. */
export function choiceOf(key: KeyObject): KeyChoice {
  const { modulusLength, namedCurve } = key.asymmetricKeyDetails ?? {};
  return KEY_CHOICES.find((kind) => (kind.startsWith("ec") ? CURVES[kind as "ec-256"] === namedCurve : Number(kind.slice(4)) === modulusLength)) ?? "rsa-4096";
}

const LABEL = "[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?";
const HOST = new RegExp(`^(?:\\*\\.)?${LABEL}(?:\\.${LABEL})*$`);

/** A host name or an address as a certificate holds it, or null when it is neither. */
export function readName(text: string): string | null {
  const plain = text.trim().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  const kind = isIP(plain);
  if (kind === 4) return plain;
  if (kind === 6) return plain.includes("%") ? null : new URL(`http://[${plain}]`).hostname.slice(1, -1);
  const name = domainToASCII(plain.toLowerCase());
  return name.length <= 253 && HOST.test(name) && !/(^|\.)\d+$/.test(name) ? name : null;
}

/** Networks of this computer's own, which nobody opens NerdPoll at. */
const INNER = /^(docker|br-|veth|virbr|cni|flannel|cali|podman)/;

/**
 * The names a new certificate starts with: the one the browser uses now, this computer's name and addresses, and
 * loopback. In a container, its name and addresses mean nothing outside. A container on its host's network has the host's name.
 */
export function suggestedNames(host: string, inContainer: boolean, self = { name: hostname(), interfaces: networkInterfaces() }): string[] {
  const hidden = inContainer && /^[0-9a-f]{12}$/.test(self.name);
  const addresses = Object.entries(self.interfaces)
    .filter(([name]) => !INNER.test(name))
    .flatMap(([, list]) => list ?? [])
    .filter((item) => !item.internal && !/^(169\.254\.|fe[89ab])/i.test(item.address))
    .map((item) => item.address);
  const all = [host, ...(hidden ? [] : [self.name, ...addresses.slice(0, 12)]), "localhost", "127.0.0.1"];
  return [...new Set(all.map(readName).filter((name) => name !== null))];
}

function addressBytes(address: string): Buffer {
  if (isIP(address) === 4) return Buffer.from(address.split(".").map(Number));
  const [head = "", tail] = address.split("::");
  const groups = (part: string) => (part ? part.split(":").map((group) => parseInt(group, 16)) : []);
  const front = groups(head);
  const back = tail === undefined ? [] : groups(tail);
  const all = [...front, ...Array<number>(8 - front.length - back.length).fill(0), ...back];
  return Buffer.from(all.flatMap((group) => [group >> 8, group & 0xff]));
}

/** A common name holds 64 characters. What counts are the names listed beside it. */
export const commonName = (names: string[]): string => names.find((name) => name.length <= 64) ?? "NerdPoll1337";

/** How a key of this kind signs. */
export function signatureOf(kind: KeyChoice): { hash: string; algorithm: Buffer } {
  if (kind === "ec-384") return { hash: "sha384", algorithm: seq(oid("1.2.840.10045.4.3.3")) };
  if (kind === "ec-256") return { hash: "sha256", algorithm: seq(oid("1.2.840.10045.4.3.2")) };
  return { hash: "sha256", algorithm: seq(oid("1.2.840.113549.1.1.11"), nul()) };
}

const extension = (id: string, critical: boolean, value: Buffer) => seq(oid(id), ...(critical ? [bool(true)] : []), octets(value));

/** What a certificate for a server says: how its key is used, that it is for servers, and the names it is for. */
export const serverExtensions = (names: string[], kind: KeyChoice): Buffer[] => [
  // digitalSignature, and keyEncipherment for the RSA suites of TLS 1.2.
  extension("2.5.29.15", true, kind.startsWith("ec") ? bits(Buffer.from([0x80]), 7) : bits(Buffer.from([0xa0]), 5)),
  extension("2.5.29.37", false, seq(oid("1.3.6.1.5.5.7.3.1"))),
  extension("2.5.29.17", false, seq(...names.map((name) => (isIP(name) ? tlv(0x87, addressBytes(name)) : tlv(0x82, Buffer.from(name, "ascii")))))),
];

/** Make a certificate for these names, which readName gave. */
export async function selfSignedCertificate(names: string[], kind: KeyChoice, now = Date.now()): Promise<Material> {
  const { privateKey, publicKey } = await newPair(kind);
  const { hash, algorithm } = signatureOf(kind);
  const spki = publicKey.export({ type: "spki", format: "der" });
  const subject = seq(set(seq(oid("2.5.4.3"), utf8(commonName(names)))));
  const tbs = seq(
    explicit(0, integer(Buffer.from([2]))),
    integer(Buffer.concat([Buffer.from([0x01]), randomBytes(15)])),
    algorithm,
    subject,
    // A day early, for a computer whose clock runs a little behind.
    seq(time(new Date(now - DAY)), time(new Date(now + GENERATED_DAYS * DAY))),
    subject,
    spki,
    explicit(
      3,
      seq(
        extension("2.5.29.19", true, seq()),
        ...serverExtensions(names, kind),
        extension("2.5.29.14", false, octets(createHash("sha1").update(spki).digest())),
      ),
    ),
  );
  const certificate = new X509Certificate(pem("CERTIFICATE", seq(tbs, algorithm, bits(sign(hash, tbs, privateKey)))));
  return { certificate, key: privateKey, intermediates: [], root: certificate, publicAuthority: false, authorities: [] };
}
