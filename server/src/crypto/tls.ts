import { X509Certificate } from "node:crypto";
import { getCiphers } from "node:tls";
import { verifyChain } from "./dtls.js";
import { BRIEF_NOTE, BRIEF_PROTOCOLS, type StartTlsProtocol } from "./starttls.js";
import { helloSuite, LEGACY_SUITES, SSL3_CBC_SUITES, type LegacyVersion } from "./hello.js";
import { OFFER_ALL, type CryptoProbe, type HelloAttempt, type HelloOutcome, type TlsAttempt, type TlsGroup, type TlsOutcome, type TlsSuccess, type TlsVersion } from "./probe.js";

/**
 * What a TLS port offers (#88), read with ordinary handshakes:
 *
 * 1. One handshake as a modern client would make it, which also gives the
 *    certificate chain and whether it verifies.
 * 2. One per protocol version the first did not use: TLS 1.3, 1.2, 1.1, 1.0.
 * 3. TLS 1.3: one per suite. TLS 1.2 and earlier: offer every suite, note the
 *    one the server picks, offer the rest again, until the server refuses.
 * 4. Key exchange groups: one handshake per group, at the newest version the
 *    server speaks, post-quantum hybrids (X25519MLKEM768) first.
 * 5. ALPN: h2 and http/1.1.
 * 6. What Node's OpenSSL cannot offer (#91), with hand-built ClientHellos:
 *    SSL 3.0, then RC4, 3DES, DES, export, and NULL suites up to TLS 1.2,
 *    again until the server refuses. Each connection ends at the server's
 *    first answer. When no handshake gave a certificate, one of them waits for
 *    the chain the server sends after it (#328).
 *
 * On a STARTTLS port (#90) every handshake follows the protocol's upgrade
 * dialogue, and ALPN, which mail and directory protocols do not use, is not
 * offered. A server that shuts out who asks too often is asked for steps 1 and
 * 2 alone (BRIEF_PROTOCOLS).
 *
 * About 30 handshakes for a typical server. Every one goes through `take`,
 * the scan's rate limit, and a server that speaks only what OpenSSL cannot
 * offer is found by step 6 alone.
 */

export const TLS_VERSIONS: readonly TlsVersion[] = ["TLSv1.3", "TLSv1.2", "TLSv1.1", "TLSv1"];
/** Every version an endpoint can be found to take, newest first: SSL 3.0 only by a hand-built ClientHello. */
export const ALL_VERSIONS: readonly string[] = [...TLS_VERSIONS, "SSLv3"];

export const TLS13_SUITES = [
  "TLS_AES_256_GCM_SHA384",
  "TLS_AES_128_GCM_SHA256",
  "TLS_CHACHA20_POLY1305_SHA256",
  "TLS_AES_128_CCM_SHA256",
  "TLS_AES_128_CCM_8_SHA256",
] as const;

/** Post-quantum groups: ML-KEM (FIPS 203), alone or in a hybrid with a classical curve. */
export const PQ_GROUPS = ["X25519MLKEM768", "SecP256r1MLKEM768", "SecP384r1MLKEM1024", "MLKEM512", "MLKEM768", "MLKEM1024"] as const;
const CLASSICAL_GROUPS = ["X25519", "X448", "prime256v1", "secp384r1", "secp521r1"] as const;
const FFDHE_GROUPS = ["ffdhe2048", "ffdhe3072", "ffdhe4096", "ffdhe6144", "ffdhe8192"] as const;

/** OpenSSL's TLS 1.2-and-earlier suites this Node can offer, by OpenSSL name. */
export function legacySuiteNames(): string[] {
  return getCiphers()
    .filter((name) => !name.startsWith("tls_") && !/psk|srp/.test(name))
    .map((name) => name.toUpperCase());
}

export const GROUP_LABELS: Record<string, string> = {
  prime256v1: "P-256",
  secp384r1: "P-384",
  secp521r1: "P-521",
};

export function isPostQuantumGroup(name: string): boolean {
  return /MLKEM/i.test(name);
}

const SUITES_BY_NAME = new Map([...LEGACY_SUITES, ...SSL3_CBC_SUITES].map((suite) => [suite.name, suite]));

/** A suite only a hand-built ClientHello offers, by its OpenSSL name. */
export function helloSuiteByName(name: string) {
  return SUITES_BY_NAME.get(name);
}

/** `SSL 3.0`, `TLS 1.0`, `TLS 1.3`. */
export function versionText(version: string): string {
  if (version === "SSLv3") return "SSL 3.0";
  if (version === "TLSv1") return "TLS 1.0";
  // DTLS (#93): DTLS 1.0 is TLS 1.1 over UDP, DTLS 1.2 is TLS 1.2.
  if (version === "DTLSv1") return "DTLS 1.0";
  return version.replace(/^TLSv/, "TLS ").replace(/^DTLSv/, "DTLS ");
}

function listText(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

export type TlsSuiteFound = { version: string; name: string; standardName: string };
export type TlsGroupFound = { name: string; postQuantum: boolean; bits: number | null };

export type TlsInventory = {
  /** false: something answered on the port that is not TLS, or refused every handshake. */
  tls: boolean;
  /** Why the port is not recorded as TLS; empty when it is. */
  note: string;
  versions: string[];
  suites: TlsSuiteFound[];
  groups: TlsGroupFound[];
  alpn: string[];
  /** What a modern client gets: the first handshake. */
  negotiated: { version: string; suite: string; group: string } | null;
  chain: Buffer[];
  trusted: boolean;
  trustError: string;
  handshakes: number;
  /** Some handshakes got no answer, so what is listed may be short. */
  incomplete: boolean;
  /**
   * On a STARTTLS port: upgraded, the service took STARTTLS; notOffered or
   * refused, it did not, so it speaks only plain text; notService, what
   * answered is not that protocol. Null elsewhere.
   */
  starttls: { protocol: StartTlsProtocol; status: StartTlsStatus; detail: string; sent: string[] } | null;
  /** Over QUIC (#332): the QUIC versions the server has. */
  quic?: string[];
};

export type StartTlsStatus = "upgraded" | "notOffered" | "refused" | "notService";

const MAX_ELIMINATION = 48;
/** Rounds of a hand-built ClientHello per question: the suites an old server takes are few. */
const MAX_LEGACY_ROUNDS = 8;

function groupFound(group: TlsGroup | null): TlsGroupFound | null {
  if (!group) return null;
  const name = group.type === "DH" ? `ffdhe${group.size ?? ""}` : group.name;
  return { name: GROUP_LABELS[name] ?? name, postQuantum: isPostQuantumGroup(name), bits: group.size };
}

export async function inventoryTls(
  probe: CryptoProbe,
  address: string,
  port: number,
  options: { servername?: string; starttls?: StartTlsProtocol; timeoutMs: number; take: () => Promise<boolean> },
): Promise<TlsInventory> {
  const result: TlsInventory = {
    tls: false,
    note: "",
    versions: [],
    suites: [],
    groups: [],
    alpn: [],
    negotiated: null,
    chain: [],
    trusted: false,
    trustError: "",
    handshakes: 0,
    incomplete: false,
    starttls: null,
  };
  const starttls = options.starttls;
  let silent = 0;
  let stopped = false;
  const attempt = async (spec: Omit<TlsAttempt, "servername">): Promise<TlsOutcome | null> => {
    if (stopped || silent >= 3) return null;
    if (!(await options.take())) {
      stopped = true;
      result.incomplete = true;
      return null;
    }
    result.handshakes += 1;
    const outcome = await probe.tls(address, port, { ...spec, servername: options.servername, ...(starttls ? { starttls, alpn: undefined } : {}) }, options.timeoutMs);
    if (!outcome.ok && (outcome.reason === "timeout" || outcome.reason === "refused")) {
      silent += 1;
      if (silent >= 3) result.incomplete = true;
    }
    return outcome;
  };
  const hello = async (spec: Pick<HelloAttempt, "version" | "suites" | "certificate">): Promise<HelloOutcome | null> => {
    if (stopped || silent >= 3) return null;
    if (!(await options.take())) {
      stopped = true;
      result.incomplete = true;
      return null;
    }
    result.handshakes += 1;
    const outcome = await probe.hello(address, port, { ...spec, servername: options.servername, ...(starttls ? { starttls } : {}) }, options.timeoutMs);
    if (!outcome.ok && (outcome.reason === "timeout" || outcome.reason === "refused")) {
      silent += 1;
      if (silent >= 3) result.incomplete = true;
    }
    return outcome;
  };
  const suites = new Map<string, TlsSuiteFound>();
  const groups = new Map<string, TlsGroupFound>();
  const versions = new Set<string>();
  // 6. What OpenSSL cannot offer: ask, note what the server picks, ask again without it.
  const legacy = async () => {
    const ask = async (version: LegacyVersion, offer: number[]) => {
      for (let round = 0; round < MAX_LEGACY_ROUNDS && offer.length > 0; round += 1) {
        const outcome = await hello({ version, suites: offer, certificate: result.chain.length === 0 });
        if (!outcome?.ok) return;
        const suite = helloSuite(outcome.suite);
        // A server that picks a suite it was not offered is not one to ask further.
        if (!suite || !offer.includes(outcome.suite)) return;
        if (version === "SSLv3" && outcome.version !== "SSLv3") return;
        if (result.chain.length === 0 && outcome.chain?.length) {
          result.chain = outcome.chain;
          Object.assign(result, verifyChain(outcome.chain, probe.extraCa));
        }
        versions.add(outcome.version);
        const key = `${outcome.version} ${suite.standardName}`;
        if (!suites.has(key)) suites.set(key, { version: outcome.version, name: suite.name, standardName: suite.standardName });
        offer = offer.filter((code) => code !== outcome.suite);
      }
    };
    await ask("SSLv3", [...LEGACY_SUITES, ...SSL3_CBC_SUITES].map((suite) => suite.code));
    await ask("TLSv1.2", LEGACY_SUITES.map((suite) => suite.code));
  };
  const order = (version: string) => ALL_VERSIONS.indexOf(version);
  const finishVersions = () => {
    result.versions = ALL_VERSIONS.filter((version) => versions.has(version));
    result.suites = [...suites.values()].sort((a, b) => order(a.version) - order(b.version) || a.standardName.localeCompare(b.standardName));
  };
  const addSuite = (success: TlsSuccess) => {
    const key = `${success.version} ${success.suite.standardName}`;
    if (!suites.has(key)) suites.set(key, { version: success.version, name: success.suite.name, standardName: success.suite.standardName });
  };
  const addGroup = (success: TlsSuccess) => {
    const found = groupFound(success.group);
    if (found && !groups.has(found.name)) groups.set(found.name, found);
  };

  // 1. As a modern client: every version Node can offer, every suite, its default groups.
  const first = await attempt({ minVersion: "TLSv1", maxVersion: "TLSv1.3", ciphers: OFFER_ALL, alpn: ["h2", "http/1.1"] });
  if (starttls && first) {
    const status: StartTlsStatus | null = first.ok
      ? "upgraded"
      : first.reason === "noStarttls"
        ? "notOffered"
        : first.reason === "starttlsRefused"
          ? "refused"
          : first.reason === "notService"
            ? "notService"
            : // The upgrade went through and the TLS handshake failed: the dialogue ended in a handshake.
              first.reason === "alert" || first.reason === "notTls"
              ? "upgraded"
              : null;
    if (status) result.starttls = { protocol: starttls, status, detail: first.ok || status === "upgraded" ? "" : first.detail, sent: first.sent ?? [] };
    if (!first.ok && (status === "notOffered" || status === "refused" || status === "notService")) {
      result.note = status === "notOffered" ? `No STARTTLS: ${first.detail}` : status === "refused" ? `STARTTLS refused: ${first.detail}` : first.detail;
      return result;
    }
  }
  if (!first || !first.ok) {
    result.note = !first ? "No answer" : first.reason === "notTls" ? "Not TLS" : first.reason === "alert" ? `TLS handshake refused (${first.detail.replace(/^Alert: /, "")})` : first.detail;
    if (first && !first.ok && first.reason === "alert") {
      result.tls = true;
      if (starttls && BRIEF_PROTOCOLS.has(starttls)) return result;
      // A server that refuses every modern handshake may still take what OpenSSL cannot offer.
      await legacy();
      finishVersions();
      if (result.versions.length > 0) {
        const kinds = [...new Set(result.suites.map((suite) => helloSuiteByName(suite.name)?.kind ?? "CBC"))].filter((kind) => kind !== "CBC");
        result.note = `A modern client is refused: it takes only ${listText(result.versions.map(versionText))}${kinds.length ? `, with ${listText(kinds)}` : ""}`;
      }
    }
    return result;
  }
  result.tls = true;
  result.chain = first.chain;
  result.trusted = first.trusted;
  result.trustError = first.trustError;
  result.negotiated = { version: first.version, suite: first.suite.standardName, group: groupFound(first.group)?.name ?? "" };
  addSuite(first);
  addGroup(first);
  versions.add(first.version);
  const alpn = new Set<string>(first.alpn ? [first.alpn] : []);

  // 2. Versions.
  for (const version of TLS_VERSIONS) {
    if (versions.has(version)) continue;
    const outcome = await attempt({ minVersion: version, maxVersion: version, ciphers: OFFER_ALL });
    if (outcome?.ok) {
      versions.add(outcome.version);
      addSuite(outcome);
      addGroup(outcome);
    }
  }

  if (starttls && BRIEF_PROTOCOLS.has(starttls)) {
    result.starttls!.detail = BRIEF_NOTE;
    finishVersions();
    result.groups = [...groups.values()];
    return result;
  }

  // 3. Suites.
  if (versions.has("TLSv1.3")) {
    for (const suite of TLS13_SUITES) {
      if (suites.has(`TLSv1.3 ${suite}`)) continue;
      const outcome = await attempt({ minVersion: "TLSv1.3", maxVersion: "TLSv1.3", ciphers: suite });
      if (outcome?.ok) addSuite(outcome);
    }
  }
  for (const version of ["TLSv1.2", "TLSv1.1", "TLSv1"] as const) {
    if (!versions.has(version)) continue;
    let offer = legacySuiteNames();
    for (let round = 0; round < MAX_ELIMINATION && offer.length > 0; round += 1) {
      const outcome = await attempt({ minVersion: version, maxVersion: version, ciphers: `${offer.join(":")}:@SECLEVEL=0` });
      if (!outcome?.ok) break;
      addSuite(outcome);
      addGroup(outcome);
      const before = offer.length;
      offer = offer.filter((name) => name !== outcome.suite.name);
      if (offer.length === before) break;
    }
  }

  // 4. Groups, at the newest version.
  const top = TLS_VERSIONS.find((version) => versions.has(version));
  if (top) {
    const candidates = top === "TLSv1.3" ? [...PQ_GROUPS, ...CLASSICAL_GROUPS, ...FFDHE_GROUPS] : [...CLASSICAL_GROUPS];
    for (const group of candidates) {
      const label = GROUP_LABELS[group] ?? group;
      if (groups.has(label)) continue;
      const outcome = await attempt({ minVersion: top, maxVersion: top, ciphers: OFFER_ALL, groups: group });
      if (outcome?.ok) addGroup(outcome);
    }
  }

  // 5. ALPN: the protocol the first handshake did not get.
  // A server that picked neither when offered both does not speak ALPN.
  for (const protocol of alpn.size > 0 ? ["h2", "http/1.1"] : []) {
    if (alpn.has(protocol)) continue;
    const outcome = await attempt({ minVersion: "TLSv1", maxVersion: "TLSv1.3", ciphers: OFFER_ALL, alpn: [protocol] });
    if (outcome?.ok && outcome.alpn) alpn.add(outcome.alpn);
  }

  await legacy();
  finishVersions();
  result.groups = [...groups.values()].sort((a, b) => Number(b.postQuantum) - Number(a.postQuantum) || a.name.localeCompare(b.name));
  result.alpn = [...alpn];
  return result;
}

// --- certificates ------------------------------------------------------------

export type CertificateFacts = {
  fingerprint: string;
  subject: string;
  subjectCn: string;
  sans: string[];
  issuer: string;
  issuerCn: string;
  serial: string;
  notBefore: string;
  notAfter: string;
  keyType: string;
  keyBits: number | null;
  keyCurve: string;
  signatureAlgorithm: string;
  selfSigned: boolean;
  isCa: boolean;
  der: Buffer;
};

const CURVES: Record<string, { label: string; bits: number }> = {
  prime256v1: { label: "P-256", bits: 256 },
  secp384r1: { label: "P-384", bits: 384 },
  secp521r1: { label: "P-521", bits: 521 },
  secp256k1: { label: "secp256k1", bits: 256 },
  brainpoolP256r1: { label: "brainpoolP256r1", bits: 256 },
  brainpoolP384r1: { label: "brainpoolP384r1", bits: 384 },
  brainpoolP512r1: { label: "brainpoolP512r1", bits: 512 },
};

const KEY_TYPES: Record<string, string> = { rsa: "RSA", "rsa-pss": "RSA-PSS", ec: "EC", ed25519: "Ed25519", ed448: "Ed448", dsa: "DSA", dh: "DH" };

function nameText(text: string): string {
  return text.split("\n").filter(Boolean).join(", ");
}

function commonName(text: string): string {
  return /(?:^|\n)CN=([^\n]*)/.exec(text)?.[1] ?? "";
}

/** subjectAltName as Node gives it: `DNS:a.example.com, IP Address:192.0.2.1`. */
export function parseSans(text: string | undefined): string[] {
  if (!text) return [];
  return text
    .split(/,\s*/)
    .map((entry) => entry.replace(/^IP Address:/, "IP:"))
    .filter(Boolean);
}

export function describeCertificate(der: Buffer): CertificateFacts | null {
  let cert: X509Certificate;
  try {
    cert = new X509Certificate(der);
  } catch {
    return null;
  }
  let keyType = "unknown";
  let keyBits: number | null = null;
  let keyCurve = "";
  try {
    const key = cert.publicKey;
    const type = key.asymmetricKeyType ?? "";
    keyType = KEY_TYPES[type] ?? (type.startsWith("ml-dsa") ? type.toUpperCase() : type || "unknown");
    const details = key.asymmetricKeyDetails ?? {};
    if (typeof details.modulusLength === "number") keyBits = details.modulusLength;
    if (typeof details.namedCurve === "string") {
      const curve = CURVES[details.namedCurve];
      keyCurve = curve?.label ?? details.namedCurve;
      keyBits = curve?.bits ?? null;
    }
    if (type === "ed25519") keyBits = 256;
    if (type === "ed448") keyBits = 456;
  } catch {
    // A key type this OpenSSL cannot load: recorded as unknown.
  }
  let selfSigned = false;
  if (cert.subject === cert.issuer) {
    try {
      selfSigned = cert.verify(cert.publicKey);
    } catch {
      selfSigned = false;
    }
  }
  return {
    fingerprint: cert.fingerprint256,
    subject: nameText(cert.subject),
    subjectCn: commonName(cert.subject),
    sans: parseSans(cert.subjectAltName),
    issuer: nameText(cert.issuer),
    issuerCn: commonName(cert.issuer),
    serial: cert.serialNumber,
    notBefore: cert.validFromDate.toISOString(),
    notAfter: cert.validToDate.toISOString(),
    keyType,
    keyBits,
    keyCurve,
    signatureAlgorithm: cert.signatureAlgorithm ?? "",
    selfSigned,
    isCa: cert.ca,
    der,
  };
}

/** Whether the server's certificate names the host it was reached by: the SNI name, else the address. */
export function certificateNames(der: Buffer, servername: string | undefined, address: string): boolean {
  try {
    const cert = new X509Certificate(der);
    if (servername && cert.checkHost(servername)) return true;
    return cert.checkIP(address) !== undefined;
  } catch {
    return false;
  }
}
