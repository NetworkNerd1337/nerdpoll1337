/**
 * Is the cryptography allowed (#186)? Policies over a CBOM: NIST's transition
 * to post-quantum cryptography, NSA's CNSA 2.0, and the rules an
 * administrator sets. Each says of an algorithm from when it is deprecated or
 * disallowed, so the same inventory can be read as of today, 2031, and 2036.
 */
import { byName, byNumber } from "./order.js";
import { z } from "zod";
import type { Database } from "../db/database.js";
import type { CbomComponent } from "./cbom.js";
import { asRecord, asText, propertyOf, protocolName, type AlgorithmTraits, type CbomIndex } from "./assets.js";
import { assessPlace, places, type AssessmentState, type PlaceAssessment, type Rules } from "./assess.js";

/** acceptable, deprecated (may be used, at a risk), disallowed, or unapproved: the policy's source does not name it. */
export type PolicyStatus = "acceptable" | "deprecated" | "disallowed" | "unapproved";

/** A status and the day it starts; `from` empty: always. */
type Term = { status: PolicyStatus; reason: string; from?: string };

export type PolicyId = "nist" | "cnsa" | "own";

export const OwnPolicySchema = z
  .object({
    /** The oldest TLS version allowed; empty, any. */
    minTls: z.enum(["", "1.2", "1.3"]),
    /** The smallest RSA key, in bits; 0, any. */
    minRsaBits: z.number().int().min(0).max(16384),
    /** Algorithms not to use: names or families, with `*` for any letters. */
    banned: z.array(z.string().trim().min(1).max(80)).max(100),
    /** Key exchange must be post-quantum. */
    postQuantumKeyExchange: z.boolean(),
    /** The longest a server's certificate may be valid, in days; 0, any. */
    maxCertificateDays: z.number().int().min(0).max(3650),
    /** The year to plan for a quantum computer that breaks RSA and elliptic curves. */
    quantumYear: z.number().int().min(2028).max(2060),
  })
  .strict();

export type OwnPolicy = z.infer<typeof OwnPolicySchema>;

/** 2035: NIST IR 8547 and NSM-10's target for the end of the migration. */
export const DEFAULT_POLICY: OwnPolicy = { minTls: "", minRsaBits: 0, banned: [], postQuantumKeyExchange: false, maxCertificateDays: 0, quantumYear: 2035 };

const SETTING = "cryptoPolicy";

export class PolicyStore {
  constructor(private readonly db: Database) {}

  get(): OwnPolicy {
    const row = this.db.get<{ value: string }>("SELECT value FROM settings WHERE key = ?", [SETTING]);
    if (!row) return DEFAULT_POLICY;
    try {
      const parsed = OwnPolicySchema.safeParse({ ...DEFAULT_POLICY, ...(JSON.parse(row.value) as object) });
      return parsed.success ? parsed.data : DEFAULT_POLICY;
    } catch {
      return DEFAULT_POLICY;
    }
  }

  update(patch: Partial<OwnPolicy>): OwnPolicy {
    const next = OwnPolicySchema.parse({ ...this.get(), ...patch });
    this.db.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [SETTING, JSON.stringify(next)]);
    return next;
  }
}

/** Whether an administrator set any rule; without one, everything would pass and mean nothing. */
export function hasRules(policy: OwnPolicy): boolean {
  return policy.minTls !== "" || policy.minRsaBits > 0 || policy.banned.length > 0 || policy.postQuantumKeyExchange || policy.maxCertificateDays > 0;
}

const AFTER_2030 = "2031-01-01";
const AFTER_2033 = "2034-01-01";
const AFTER_2035 = "2036-01-01";

const OK: Term = { status: "acceptable", reason: "" };

const QUANTUM_SCHEDULE: Term[] = [
  OK,
  { status: "deprecated", reason: "A quantum computer breaks it: deprecated after 2030 (NIST IR 8547)", from: AFTER_2030 },
  { status: "disallowed", reason: "A quantum computer breaks it: disallowed after 2035 (NIST IR 8547)", from: AFTER_2035 },
];

/** NIST: SP 800-131A Rev. 2, SP 800-56A Rev. 3, FIPS 186-5, SP 800-227, and IR 8547 (October 2026). */
function nistTerms(item: AlgorithmTraits): Term[] {
  const no = (reason: string): Term[] => [{ status: "disallowed", reason }];
  const other = (reason: string): Term[] => [{ status: "unapproved", reason }];
  switch (item.family) {
    case "ML-KEM":
    case "ML-DSA":
    case "SLH-DSA":
    case "LMS":
    case "XMSS":
      return [OK];
    case "Kyber":
    case "Dilithium":
      return other("A draft of what NIST standardized, and not the same algorithm");
    case "NTRU":
    case "FrodoKEM":
    case "HQC":
    case "FN-DSA":
      return other("Post-quantum, but in no NIST standard");
    case "RSAES-PKCS1":
      return no("RSA key transport with PKCS #1 v1.5 padding: disallowed since 2024 (SP 800-131A)");
    case "DSA":
      return no("DSA is withdrawn (FIPS 186-5)");
    default:
  }
  if (item.role === "kex" || item.role === "signature") {
    if (!item.family && item.quantum === "unknown") return other("No NIST standard names it");
    if (item.role === "signature" && (item.hash === "SHA-1" || item.hash === "MD5")) return no(`Signs with ${item.hash}, disallowed for signatures (SP 800-131A)`);
    if (item.strength !== null && item.strength < 112) return no(`${item.strength} bits of strength, less than the 112 NIST requires (SP 800-131A)`);
    if (item.role === "kex" && /^Curve(25519|448)$/.test(item.curve)) return other(`${item.name.startsWith("X") ? item.name : item.curve} is not approved for key exchange by itself (SP 800-56A Rev. 3); together with ML-KEM it may be used`);
    if (item.role === "kex" && item.hash === "SHA-1") return [OK, { status: "disallowed", reason: "Made with SHA-1: disallowed after 2030 (NIST IR 8547)", from: AFTER_2030 }];
    return QUANTUM_SCHEDULE;
  }
  if (item.quantum === "weak" && item.family !== "SHA-1") {
    if (item.family === "3DES") return no("Triple DES: disallowed for encryption since 2024 (SP 800-131A)");
    return no("Broken, or never approved");
  }
  if (item.hash === "SHA-1" || item.family === "SHA-1") return [OK, { status: "disallowed", reason: "SHA-1: disallowed after 2030 (NIST IR 8547)", from: AFTER_2030 }];
  if (item.hash === "MD5") return no("MD5 is not approved for anything");
  if (item.hash === "SHA-224" || item.hash === "SHA3-224") return [OK, { status: "disallowed", reason: "112 bits of strength: disallowed after 2030 (NIST IR 8547)", from: AFTER_2030 }];
  if (["AES", "SHA-2", "SHA-3", "HMAC", "CMAC"].includes(item.family)) return [OK];
  return other(`${item.family || item.name} is in no NIST standard`);
}

/**
 * CNSA 2.0: ML-KEM-1024, ML-DSA-87, AES-256, and SHA-384 or SHA-512, with the
 * CNSA 1.0 algorithms allowed until each kind of equipment must stop using
 * them. NSA's profiles for TLS 1.3, SSH, and IPsec name them as they stand in
 * each protocol; in IPsec, P-384 or a 3072-bit group stays for the first
 * exchange, with ML-KEM-1024 after it.
 */
function cnsaTerms(item: AlgorithmTraits, protocol: string): Term[] {
  const until = protocol === "ike" || protocol === "ssh" ? AFTER_2030 : AFTER_2033;
  const year = until === AFTER_2030 ? "2030" : "2033";
  const older = (name: string): Term[] => [
    { status: "deprecated", reason: `${name} is from CNSA 1.0, which CNSA 2.0 replaces by ${year}` },
    { status: "disallowed", reason: `${name} is from CNSA 1.0: CNSA 2.0 alone after ${year}`, from: until },
  ];
  const no = (reason: string): Term[] => [{ status: "disallowed", reason }];
  switch (item.role) {
    case "kex":
      if (item.family === "ML-KEM") {
        if (item.bits !== 1024) return no("CNSA 2.0 takes ML-KEM-1024 alone");
        return /^(mlkem1024|ml-kem-1024)(-sha384)?$/i.test(item.name) ? [OK] : older("ML-KEM-1024 together with a classical group");
      }
      if (item.curve === "P-384" && item.hash !== "SHA-1") return older("ECDH on P-384");
      if (item.family === "FFDH" && (item.bits === 3072 || item.bits === 4096)) return older(`${item.bits}-bit Diffie-Hellman`);
      return no("Not a CNSA key exchange");
    case "signature":
      if (item.family === "ML-DSA") return item.bits === 87 ? [OK] : no("CNSA 2.0 takes ML-DSA-87 alone");
      if (item.family === "LMS" || item.family === "XMSS") return [OK];
      if (item.hash === "SHA-1" || item.hash === "MD5") return no(`Signs with ${item.hash}`);
      if (item.hash && item.hash !== "SHA-384" && item.hash !== "SHA-512") return no(`Signs with ${item.hash}: CNSA takes SHA-384 or SHA-512`);
      if (item.family === "ECDSA" && (item.curve === "P-384" || !item.curve)) return older("ECDSA on P-384");
      if (item.family.startsWith("RSA") && (item.bits === null || item.bits >= 3072)) return older("RSA of 3072 bits or more");
      return no("Not a CNSA signature");
    case "cipher":
      return item.family === "AES" && item.bits === 256 ? [OK] : no("CNSA takes AES-256 alone");
    case "mac":
    case "hash":
      return item.hash === "SHA-384" || item.hash === "SHA-512" ? [OK] : no("CNSA takes SHA-384 or SHA-512");
    default:
      return no("Not a CNSA algorithm");
  }
}

/** A banned entry as a test of a name or a family: whole, any case, `*` for any letters. */
export function bannedMatcher(entry: string): (value: string) => boolean {
  // Piece by piece, not as a regular expression: many wildcards would make one very slow.
  const pieces = entry.toLowerCase().split("*");
  return (value) => {
    const text = value.toLowerCase();
    if (pieces.length === 1) return text === pieces[0];
    const first = pieces[0]!;
    const last = pieces[pieces.length - 1]!;
    if (text.length < first.length + last.length || !text.startsWith(first) || !text.endsWith(last)) return false;
    let at = first.length;
    const end = text.length - last.length;
    for (const piece of pieces.slice(1, -1)) {
      const found = text.indexOf(piece, at);
      if (found < 0 || found + piece.length > end) return false;
      at = found + piece.length;
    }
    return true;
  };
}

function ownTerms(policy: OwnPolicy): (item: AlgorithmTraits) => Term[] {
  const banned = policy.banned.map((entry) => ({ entry, matches: bannedMatcher(entry) }));
  return (item) => {
    const hit = banned.find(({ matches }) => matches(item.name) || (item.family !== "" && matches(item.family)));
    if (hit) return [{ status: "disallowed", reason: `Your policy does not allow ${hit.entry}` }];
    if (policy.minRsaBits > 0 && item.family.startsWith("RSA") && item.bits !== null && item.bits < policy.minRsaBits) {
      return [{ status: "disallowed", reason: `${item.bits} bits, under your policy's ${policy.minRsaBits} for RSA` }];
    }
    if (item.name.startsWith("RSA") && item.family === "" && policy.minRsaBits > 0 && item.bits !== null && item.bits < policy.minRsaBits) {
      return [{ status: "disallowed", reason: `${item.bits} bits, under your policy's ${policy.minRsaBits} for RSA` }];
    }
    if (policy.postQuantumKeyExchange && item.role === "kex" && !item.postQuantum) return [{ status: "disallowed", reason: "Your policy requires post-quantum key exchange" }];
    return [OK];
  };
}

function versionNumber(component: CbomComponent): { type: string; version: number } {
  const props = asRecord(component.cryptoProperties?.protocolProperties);
  return { type: asText(props.type), version: Number.parseFloat(asText(props.version)) };
}

function protocolTerms(id: PolicyId, own: OwnPolicy, component: CbomComponent): Term[] {
  const { type, version } = versionNumber(component);
  const name = protocolName(component);
  const oldTls = (type === "tls" && (version >= 3 || version < 1.2)) || (type === "dtls" && version < 1.2);
  if (id === "own") {
    const banned = own.banned.find((entry) => bannedMatcher(entry)(name));
    if (banned) return [{ status: "disallowed", reason: `Your policy does not allow ${banned}` }];
    if (own.minTls && (type === "tls" || type === "dtls") && (name.startsWith("SSL") || version < Number(own.minTls))) return [{ status: "disallowed", reason: `Your policy starts at ${type.toUpperCase()} ${own.minTls}` }];
    return [OK];
  }
  if (oldTls) return [{ status: "disallowed", reason: id === "nist" ? "Older than TLS 1.2, the least NIST allows (SP 800-52 Rev. 2)" : "Older than TLS 1.2" }];
  if (type === "ike" && version < 2) return [{ status: id === "cnsa" ? "disallowed" : "deprecated", reason: "IKEv1 is deprecated (RFC 9395)" }];
  if (id === "cnsa" && (type === "tls" || type === "dtls") && version < 1.3) {
    return [
      { status: "deprecated", reason: `${name} cannot use ML-KEM; NSA's CNSA 2.0 profile takes 1.3 alone` },
      { status: "disallowed", reason: `${name} cannot use ML-KEM; NSA's CNSA 2.0 profile takes 1.3 alone`, from: AFTER_2033 },
    ];
  }
  return [OK];
}

function certificateTerms(id: PolicyId, own: OwnPolicy, component: CbomComponent): Term[] {
  if (id !== "own" || own.maxCertificateDays === 0 || propertyOf(component, "certificateAuthority") === "true") return [OK];
  const props = asRecord(component.cryptoProperties?.certificateProperties);
  const days = Math.round((Date.parse(asText(props.notValidAfter)) - Date.parse(asText(props.notValidBefore))) / 86_400_000);
  return days > own.maxCertificateDays ? [{ status: "disallowed", reason: `Valid for ${days} days, over your policy's ${own.maxCertificateDays}` }] : [OK];
}

export type PolicyInfo = { id: PolicyId; name: string; description: string; sources: { name: string; url: string }[] };

export const POLICIES: readonly PolicyInfo[] = [
  {
    id: "nist",
    name: "NIST transition",
    description: "What NIST approves, and until when. RSA, elliptic curves, and Diffie-Hellman are deprecated after 2030 and disallowed after 2035.",
    sources: [
      { name: "NIST IR 8547", url: "https://csrc.nist.gov/pubs/ir/8547/final" },
      { name: "SP 800-131A Rev. 2", url: "https://csrc.nist.gov/pubs/sp/800/131/a/r2/final" },
      { name: "SP 800-52 Rev. 2", url: "https://csrc.nist.gov/pubs/sp/800/52/r2/final" },
    ],
  },
  {
    id: "cnsa",
    name: "CNSA 2.0",
    description: "NSA's algorithms for national security systems: ML-KEM-1024, ML-DSA-87, AES-256, and SHA-384 or SHA-512. CNSA 1.0 is allowed until the end of 2030 for VPNs and network equipment (IKE and SSH here), and of 2033 for web servers and cloud services (TLS).",
    sources: [
      { name: "CNSA 2.0 FAQ", url: "https://media.defense.gov/2022/Sep/07/2003071836/-1/-1/0/CSI_CNSA_2.0_FAQ_.PDF" },
      { name: "TLS profile", url: "https://datatracker.ietf.org/doc/draft-becker-cnsa2-tls-profile/" },
      { name: "SSH profile", url: "https://datatracker.ietf.org/doc/draft-becker-cnsa2-ssh-profile/" },
      { name: "IPsec profile", url: "https://datatracker.ietf.org/doc/draft-guthrie-cnsa2-ipsec-profile/" },
    ],
  },
  { id: "own", name: "Your policy", description: "The rules an administrator sets here.", sources: [] },
];

export type PolicyIssue = { ref: string | null; name: string; kind: "algorithm" | "key" | "certificate" | "protocol"; status: Exclude<PolicyStatus, "acceptable">; from: string | null; reason: string; places: number };

export type PolicyCounts = Record<AssessmentState, number> & { total: number; /** Meet it, or can, but only with what is deprecated by then. */ deprecated: number };

export type PolicyReport = {
  at: string;
  /** Every place and every imported CBOM meets it, and there is one: an inventory with nothing in it proves nothing. */
  pass: boolean;
  counts: PolicyCounts;
  places: (PlaceAssessment & { deprecated: string[] })[];
  /** The imported CBOMs (#189): software does not offer a choice, so all it uses has to be allowed. */
  imports: { id: number; name: string; device: string; meets: boolean; notAllowed: string[]; deprecated: string[] }[];
  issues: PolicyIssue[];
};

function termAt(terms: Term[], at: string): Term {
  let found = terms[0]!;
  for (const term of terms) if (!term.from || term.from <= at) found = term;
  return found;
}

/** A policy, asked about one CBOM on one day (`YYYY-MM-DD`). */
export function evaluate(index: CbomIndex, id: PolicyId, own: OwnPolicy, at: string, all = places(index)): PolicyReport {
  const ownRules = ownTerms(own);
  const cache = new Map<string, Term>();
  const algorithm = (ref: string, protocol: string): Term => {
    const key = `${protocol}\n${ref}`;
    let term = cache.get(key);
    if (!term) {
      const traits = index.traits(ref)!;
      cache.set(key, (term = termAt(id === "nist" ? nistTerms(traits) : id === "cnsa" ? cnsaTerms(traits, protocol) : ownRules(traits), at)));
    }
    return term;
  };
  const usable = (status: PolicyStatus) => status === "acceptable" || status === "deprecated";
  const rulesFor = (protocol: string, allowed: (status: PolicyStatus) => boolean): Rules => ({
    algorithm: (ref) => allowed(algorithm(ref, protocol).status),
    protocol: (component) => allowed(termAt(protocolTerms(id, own, component), at).status),
    certificate: (component) => allowed(termAt(certificateTerms(id, own, component), at).status),
    hybridIke: true,
  });

  const counts: PolicyCounts = { total: all.length, meets: 0, partly: 0, fails: 0, deprecated: 0 };
  const results = all.map((place) => {
    const result = assessPlace(index, place, rulesFor(place.protocol, usable));
    counts[result.state] += 1;
    // What it can do only with something deprecated.
    const strict = result.state === "fails" ? null : assessPlace(index, place, rulesFor(place.protocol, (status) => status === "acceptable"));
    const deprecated = strict?.state === "fails" ? strict.missing : [];
    if (deprecated.length > 0) counts.deprecated += 1;
    return { ...result, deprecated };
  });

  const software = index.imports().map((item) => {
    const terms = new Map<string, PolicyStatus>();
    for (const ref of index.uses(item.ref)) {
      const kind = index.kind(ref);
      const component = index.component(ref)!;
      const status = kind === "algorithm" ? algorithm(ref, "tls").status : kind === "protocol" ? termAt(protocolTerms(id, own, component), at).status : kind === "certificate" ? termAt(certificateTerms(id, own, component), at).status : "acceptable";
      if (status !== "acceptable") terms.set(kind === "protocol" ? protocolName(component) : component.name, status);
    }
    const named = (wanted: (status: PolicyStatus) => boolean) => [...terms].filter(([, status]) => wanted(status)).map(([name]) => name).sort(byNumber);
    const notAllowed = named((status) => !usable(status));
    const device = index.devices(item.ref)[0];
    return { id: item.id, name: item.name, device: device ? index.component(device)!.name : "", meets: notAllowed.length === 0, notAllowed, deprecated: named((status) => status === "deprecated") };
  });

  const checked = counts.total + software.length;
  return { at, pass: checked > 0 && counts.meets === counts.total && software.every((item) => item.meets), counts, imports: software, places: results, issues: issues(index, id, own, at, algorithm) };
}

/** What the policy does not simply accept: algorithms, certificates over their lifetime, and protocol versions. */
function issues(index: CbomIndex, id: PolicyId, own: OwnPolicy, at: string, algorithm: (ref: string, protocol: string) => Term): PolicyIssue[] {
  const rank = { disallowed: 0, unapproved: 1, deprecated: 2, acceptable: 3 } as const;
  const found: PolicyIssue[] = [];
  const add = (ref: string | null, name: string, kind: PolicyIssue["kind"], term: Term, count: number) => {
    if (term.status !== "acceptable") found.push({ ref, name, kind, status: term.status, from: term.from ?? null, reason: term.reason, places: count });
  };
  for (const ref of index.refs("algorithm")) {
    // CNSA's dates differ by protocol: the strictest of those that use it.
    const protocols = id === "cnsa" ? [...new Set(["tls", "ssh", "ike"].filter((type) => index.usedBy(ref).some((user) => versionNumber(index.component(user)!).type.includes(type))))] : [];
    const terms = (protocols.length > 0 ? protocols : ["tls"]).map((type) => algorithm(ref, type));
    const component = index.component(ref)!;
    add(ref, component.name, "algorithm", terms.sort((a, b) => rank[a.status] - rank[b.status])[0]!, component.evidence?.occurrences.length ?? 0);
  }
  for (const ref of index.refs("certificate")) {
    const component = index.component(ref)!;
    add(ref, component.name, "certificate", termAt(certificateTerms(id, own, component), at), component.evidence?.occurrences.length ?? 0);
  }
  const versions = new Map<string, { term: Term; count: number }>();
  for (const ref of index.refs("protocol")) {
    const component = index.component(ref)!;
    const name = protocolName(component);
    const known = versions.get(name);
    if (known) known.count += 1;
    else versions.set(name, { term: termAt(protocolTerms(id, own, component), at), count: 1 });
  }
  for (const [name, { term, count }] of versions) add(null, name, "protocol", term, count);
  return found.sort((a, b) => rank[a.status] - rank[b.status] || b.places - a.places || byNumber(a.name, b.name));
}

/** One asset against each policy on one day, for its detail. */
export function verdicts(index: CbomIndex, ref: string, own: OwnPolicy, at: string): { policy: PolicyId; name: string; status: PolicyStatus; reason: string; next: { status: PolicyStatus; from: string } | null }[] {
  const component = index.component(ref)!;
  const kind = index.kind(ref);
  const protocols = [...new Set(index.usedBy(ref).map((user) => versionNumber(index.component(user)!).type))];
  const protocol = protocols.includes("ike") ? "ike" : protocols.includes("ssh") ? "ssh" : "tls";
  const ownRules = ownTerms(own);
  return POLICIES.filter((policy) => policy.id !== "own" || hasRules(own)).map((policy) => {
    const ofAlgorithm = (item: string | undefined): Term[] => {
      const traits = item ? index.traits(item) : undefined;
      if (!traits) return [OK];
      return policy.id === "nist" ? nistTerms(traits) : policy.id === "cnsa" ? cnsaTerms(traits, protocol) : ownRules(traits);
    };
    const parts = kind === "certificate" ? index.certificateParts(ref) : {};
    const candidates: Term[][] =
      kind === "algorithm"
        ? [ofAlgorithm(ref)]
        : kind === "key"
          ? [ofAlgorithm(index.keyAlgorithm(ref))]
          : kind === "certificate"
            ? [certificateTerms(policy.id, own, component), ofAlgorithm(parts.keyAlgorithm), ofAlgorithm(parts.signature)]
            : [protocolTerms(policy.id, own, component)];
    const rank = { disallowed: 0, unapproved: 1, deprecated: 2, acceptable: 3 } as const;
    const worst = candidates.map((terms) => ({ terms, now: termAt(terms, at) })).sort((a, b) => rank[a.now.status] - rank[b.now.status])[0]!;
    const next = candidates.flat().filter((term) => term.from && term.from > at).sort((a, b) => byName(a.from!, b.from!))[0];
    return { policy: policy.id, name: policy.name, status: worst.now.status, reason: worst.now.reason || next?.reason || "", next: next ? { status: next.status, from: next.from! } : null };
  });
}
