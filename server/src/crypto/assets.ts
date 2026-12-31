/**
 * A CBOM as something to ask questions of (#185): every asset with its family,
 * whether a quantum computer breaks it, where it is used, and what uses it.
 * Everything here reads the CycloneDX object and nothing else, so a CBOM from
 * another tool is read the same way: what its fields leave out is taken from
 * the asset's name.
 */
import { byNumber } from "./order.js";
import { factoringStrength } from "./algorithms.js";
import type { Cbom, CbomComponent } from "./cbom.js";

export const ASSET_KINDS = ["protocol", "certificate", "key", "algorithm"] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

/**
 * safe: a quantum computer does not break it. partly: a protocol whose key exchange is post-quantum and whose
 * signatures are not. vulnerable: a quantum computer breaks it. weak: broken or too weak already, without one.
 */
export const QUANTUM_STATUSES = ["vulnerable", "partly", "safe", "weak", "unknown"] as const;
export type QuantumStatus = (typeof QUANTUM_STATUSES)[number];

/** What an algorithm does in a protocol. */
export type AlgorithmRole = "kex" | "signature" | "cipher" | "mac" | "hash" | "other";

export type AlgorithmTraits = {
  name: string;
  family: string;
  role: AlgorithmRole;
  postQuantum: boolean;
  /** Its key or parameter size in bits, if it has one: 2048 for RSA-2048, 256 for AES-256, 768 for ML-KEM-768. */
  bits: number | null;
  /** Its strength against an ordinary computer, in bits. */
  strength: number | null;
  /** The curve's plain name (`P-256`, `Curve25519`), or empty. */
  curve: string;
  /** The hash it is made with: `MD5`, `SHA-1`, `SHA-256`, …, or empty. */
  hash: string;
  quantum: QuantumStatus;
};

/** What marks a place as one another tool's file names (#189), and not an address NerdPoll read. */
export const IMPORT_CONTEXT = "Imported CBOM ";
const isImported = (place: { additionalContext?: string }) => place.additionalContext?.startsWith(IMPORT_CONTEXT) ?? false;

export type Asset = {
  ref: string;
  name: string;
  kind: AssetKind;
  /** What it is, for a person: `TLS 1.3`, `X.509 certificate`, `RSA-2048 key`, `Key exchange`. */
  type: string;
  family: string;
  quantum: QuantumStatus;
  strength: number | null;
  /** The addresses and ports (or files) where it was seen. */
  places: number;
  /** Assets and devices that use it directly. */
  usedBy: number;
  /** A key or certificate held at more than one address, or a key in more than one certificate. */
  reused: boolean;
  /** Whether a crypto scan saw it. */
  network: boolean;
  /** The imported CBOMs (#189) it is in. */
  imports: { id: number; name: string }[];
};

const FAMILY_BY_NAME: [RegExp, string][] = [
  [/ML-?KEM/, "ML-KEM"],
  [/KYBER/, "Kyber"],
  [/SNTRUP|NTRU/, "NTRU"],
  [/FRODO/, "FrodoKEM"],
  [/\bHQC\b/, "HQC"],
  [/ML-?DSA/, "ML-DSA"],
  [/DILITHIUM/, "Dilithium"],
  [/SLH-?DSA|SPHINCS/, "SLH-DSA"],
  [/FN-?DSA|FALCON/, "FN-DSA"],
  [/\bLMS\b|\bHSS\b/, "LMS"],
  [/XMSS/, "XMSS"],
  [/^HMAC|HMAC-/, "HMAC"],
  [/CMAC|XCBC/, "CMAC"],
  [/UMAC/, "UMAC"],
  [/CHACHA20/, "ChaCha20"],
  [/POLY1305/, "Poly1305"],
  [/3DES|DES-?EDE|TRIPLE-?DES|TDES|TDEA/, "3DES"],
  [/AES|RIJNDAEL/, "AES"],
  [/CAMELLIA/, "CAMELLIA"],
  [/\bARIA/, "ARIA"],
  [/\bSEED\b/, "SEED"],
  [/\bIDEA\b/, "IDEA"],
  [/\bRC2/, "RC2"],
  [/\bRC4|ARCFOUR|ARC4/, "RC4"],
  [/\bRC5/, "RC5"],
  [/BLOWFISH/, "Blowfish"],
  [/CAST-?(5|128)/, "CAST5"],
  [/\bDES/, "DES"],
  [/ECDSA/, "ECDSA"],
  [/ED25519|ED448|EDDSA/, "EdDSA"],
  [/ECDH|X25519|X448|CURVE25519|CURVE448|ECMQV/, "ECDH"],
  [/FFDH|\bDHE?\b|DIFFIE|MODP/, "FFDH"],
  [/(^|[^A-Z])DSA|\bDSS\b/, "DSA"],
  [/RSA-?OAEP|OAEP/, "RSAES-OAEP"],
  [/RSA-PKCS1-1\.5/, "RSAES-PKCS1"],
  [/PSS/, "RSASSA-PSS"],
  [/RSA/, "RSA"],
  [/SHA-?3|SHAKE|KECCAK/, "SHA-3"],
  [/SHA-?1\b|^SHA$/, "SHA-1"],
  [/SHA-?(2|224|256|384|512)/, "SHA-2"],
  [/MD5/, "MD5"],
  [/MD4/, "MD4"],
  [/MD2/, "MD2"],
  [/RIPEMD/, "RIPEMD"],
];

const POST_QUANTUM = new Set(["ML-KEM", "Kyber", "NTRU", "FrodoKEM", "HQC", "ML-DSA", "Dilithium", "SLH-DSA", "FN-DSA", "LMS", "XMSS"]);
const KEX_FAMILIES = new Set(["ECDH", "FFDH", "ML-KEM", "Kyber", "NTRU", "FrodoKEM", "HQC", "RSAES-PKCS1", "RSAES-OAEP"]);
const SIGNATURE_FAMILIES = new Set(["RSA", "RSASSA-PKCS1", "RSASSA-PSS", "ECDSA", "EdDSA", "DSA", "ML-DSA", "Dilithium", "SLH-DSA", "FN-DSA", "LMS", "XMSS"]);
const MAC_FAMILIES = new Set(["HMAC", "CMAC", "UMAC", "Poly1305"]);
const HASH_FAMILIES = new Set(["SHA-1", "SHA-2", "SHA-3", "MD5", "MD4", "MD2", "RIPEMD"]);
/** Broken, or below 112 bits, whatever computer attacks it. */
const BROKEN = new Set(["DES", "RC2", "RC4", "MD5", "MD4", "MD2", "3DES", "Blowfish"]);

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** The curve's plain name, from the registry's (`nist/P-256`), CycloneDX 1.6's free text (`secp256r1`), or the algorithm's own. */
function curveOf(raw: string, name: string): string {
  const from = `${raw} ${name}`;
  const nist = /(?:P-|secp|prime|nistp|ECP-)(192|224|256|384|521)(?!k)/i.exec(from);
  if (nist) return `P-${nist[1]}`;
  if (/x25519|curve25519/i.test(from)) return "Curve25519";
  if (/ed25519/i.test(from)) return "Ed25519";
  if (/x448|curve448/i.test(from)) return "Curve448";
  if (/ed448/i.test(from)) return "Ed448";
  const brainpool = /brainpoolP(\d+)/i.exec(from);
  if (brainpool) return `brainpoolP${brainpool[1]}r1`;
  return raw.split("/").pop() ?? "";
}

const CURVE_STRENGTH: Record<string, number> = { "P-192": 96, "P-224": 112, "P-256": 128, "P-384": 192, "P-521": 256, Curve25519: 128, Ed25519: 128, Curve448: 224, Ed448: 224 };

function hashOf(name: string, family: string): string {
  const upper = name.toUpperCase();
  if (/MD5/.test(upper)) return "MD5";
  // ssh-rsa signs with SHA-1, though its name does not say so.
  if (/SHA-?1(?!\d)|^SHA$|-SHA$/.test(upper) || upper === "SSH-RSA" || upper === "SSH-DSS") return "SHA-1";
  const sha3 = /SHA-?3-?(224|256|384|512)/.exec(upper);
  if (sha3) return `SHA3-${sha3[1]}`;
  const sha2 = /SHA-?2?-?(224|256|384|512)/.exec(upper);
  if (sha2) return `SHA-${sha2[1]}`;
  return family === "ECDSA" ? ({ "ECDSA-SHA2-NISTP256": "SHA-256", "ECDSA-SHA2-NISTP384": "SHA-384", "ECDSA-SHA2-NISTP521": "SHA-512" }[upper] ?? "") : "";
}

/** What can be said of an algorithm component, from its fields and then its name. */
export function algorithmTraits(component: CbomComponent): AlgorithmTraits {
  const props = record(component.cryptoProperties?.algorithmProperties);
  const name = component.name;
  const upper = name.toUpperCase();
  const family = text(props.algorithmFamily) || (FAMILY_BY_NAME.find(([pattern]) => pattern.test(upper))?.[1] ?? "");
  const primitive = text(props.primitive);
  const role: AlgorithmRole =
    primitive === "key-agree" || primitive === "kem"
      ? "kex"
      : primitive === "signature"
        ? "signature"
        : primitive === "ae" || primitive === "block-cipher" || primitive === "stream-cipher"
          ? "cipher"
          : primitive === "mac"
            ? "mac"
            : primitive === "hash" || primitive === "xof"
              ? "hash"
              : KEX_FAMILIES.has(family)
                ? "kex"
                : SIGNATURE_FAMILIES.has(family)
                  ? "signature"
                  : MAC_FAMILIES.has(family)
                    ? "mac"
                    : HASH_FAMILIES.has(family)
                      ? "hash"
                      : /^(NULL|NONE)$/.test(upper) || family
                        ? "cipher"
                        : "other";
  const curve = role === "kex" || role === "signature" ? curveOf(text(props.ellipticCurve) || text(props.curve), name) : "";
  const postQuantum = POST_QUANTUM.has(family);
  const parameter = /^\d+$/.exec(text(props.parameterSetIdentifier))?.[0];
  const sized = /(?:^|[^\d])(\d{2,5})(?!\d)/.exec(name.replace(/SHA-?\d-?\d*|P-?\d+|PKCS1-1\.5|X25519|25519/gi, ""))?.[1];
  const factoring = (role === "kex" || role === "signature") && !curve && !postQuantum;
  const bits = parameter ? Number(parameter) : sized && (factoring ? Number(sized) >= 512 : true) ? Number(sized) : null;
  const level = props.classicalSecurityLevel;
  let strength = typeof level === "number" ? level : null;
  if (strength === null) {
    if (curve) strength = CURVE_STRENGTH[curve] ?? null;
    else if (factoring && bits) strength = factoringStrength(bits) ?? (bits < 1024 ? 40 : null);
    else if (role === "cipher" && family === "AES") strength = bits;
  }
  return { name, family, role, postQuantum, bits, strength, curve, hash: hashOf(name, family), quantum: algorithmQuantum(role, family, postQuantum, strength, props.nistQuantumSecurityLevel, upper) };
}

function algorithmQuantum(role: AlgorithmRole, family: string, postQuantum: boolean, strength: number | null, level: unknown, upper: string): QuantumStatus {
  if (postQuantum) return "safe";
  if (/^(NULL|NONE|ANONYMOUS)$/.test(upper) || BROKEN.has(family)) return "weak";
  if ((role === "kex" || role === "signature") && strength !== null && strength < 112) return "weak";
  if (role === "signature" && /^(SHA-1|MD5)$/.test(hashOf(upper, family))) return "weak";
  if (role === "kex" || role === "signature") return KEX_FAMILIES.has(family) || SIGNATURE_FAMILIES.has(family) || level === 0 ? "vulnerable" : "unknown";
  if (family === "SHA-1") return "weak";
  if (typeof level === "number") return level > 0 ? "safe" : "weak";
  if (role === "mac" && /MD5/.test(upper)) return "weak";
  if (role === "other") return "unknown";
  // A symmetric algorithm of 128 bits or more: Grover's search does not reach it (NIST IR 8547, section 4.1.3).
  if (strength !== null) return strength >= 112 ? "safe" : "weak";
  return family === "SHA-2" || family === "SHA-3" || family === "AES" || role === "mac" ? "safe" : "unknown";
}

const ROLE_NAMES: Record<AlgorithmRole, string> = { kex: "Key exchange", signature: "Signature", cipher: "Encryption", mac: "Message authentication", hash: "Hash", other: "Algorithm" };

const PROTOCOL_NAMES: Record<string, string> = { tls: "TLS", dtls: "DTLS", quic: "QUIC", ssh: "SSH", ike: "IKE", ipsec: "IPsec", sstp: "SSTP", wpa: "WPA" };

/** `TLS 1.3`, `SSL 3.0`, `IKEv2`, `SSH 2.0`. */
export function protocolName(component: CbomComponent): string {
  const props = record(component.cryptoProperties?.protocolProperties);
  const type = text(props.type);
  const version = text(props.version);
  if (type === "ike") return `IKEv${version || "?"}`;
  if (type === "tls" && version.startsWith("3")) return `SSL ${version}`;
  const known = PROTOCOL_NAMES[type];
  if (!known) return component.name.split(" at ")[0] ?? component.name;
  return `${known}${version ? ` ${version}` : ""}`;
}

export function assetKind(component: CbomComponent): AssetKind | null {
  const type = component.cryptoProperties?.assetType;
  if (type === "protocol" || type === "certificate" || type === "algorithm") return type;
  return type === "related-crypto-material" ? "key" : null;
}

export function propertyOf(component: CbomComponent, name: string): string {
  return component.properties?.find((item) => item.name === `nerdpoll:${name}`)?.value ?? "";
}

/** The address of a place (`192.0.2.1:443/udp` is `192.0.2.1`), or all of it where it is no address and port. */
function hostOf(location: string): string {
  return /^(\[[^\]]+\]|[^:]+):\d+(?:\/udp)?$/.exec(location)?.[1] ?? location;
}

export class CbomIndex {
  readonly #components = new Map<string, CbomComponent>();
  readonly #uses = new Map<string, string[]>();
  readonly #ofKey = new Map<string, boolean>();
  readonly #usedBy = new Map<string, string[]>();
  readonly #traits = new Map<string, AlgorithmTraits>();
  readonly #algorithmByName = new Map<string, string>();
  readonly #kinds = new Map<string, AssetKind>();
  readonly #importIds = new Map<string, number>();
  readonly #imports: string[] = [];
  #assets: Asset[] | null = null;

  constructor(readonly bom: Cbom) {
    for (const component of bom.components) {
      const ref = component["bom-ref"];
      this.#components.set(ref, component);
      const imported = component.type === "application" ? /^import\/(\d+)$/.exec(ref) : null;
      if (imported) {
        this.#importIds.set(ref, Number(imported[1]));
        this.#imports.push(ref);
      }
      const kind = assetKind(component);
      if (kind) this.#kinds.set(ref, kind);
      if (kind === "algorithm") {
        this.#traits.set(ref, algorithmTraits(component));
        this.#algorithmByName.set(component.name.toLowerCase(), ref);
      }
    }
    const edge = (from: string, to: string) => {
      if (!this.#components.has(from) || !this.#components.has(to) || from === to) return;
      const uses = this.#uses.get(from);
      if (uses?.includes(to)) return;
      if (uses) uses.push(to);
      else this.#uses.set(from, [to]);
      const usedBy = this.#usedBy.get(to);
      if (usedBy) usedBy.push(from);
      else this.#usedBy.set(to, [from]);
    };
    for (const item of bom.dependencies) for (const to of item.dependsOn) edge(item.ref, to);
  }

  component(ref: string): CbomComponent | undefined {
    return this.#components.get(ref);
  }

  kind(ref: string): AssetKind | undefined {
    return this.#kinds.get(ref);
  }

  traits(ref: string): AlgorithmTraits | undefined {
    return this.#traits.get(ref);
  }

  algorithmNamed(name: string): string | undefined {
    return this.#algorithmByName.get(name.toLowerCase());
  }

  uses(ref: string): string[] {
    return this.#uses.get(ref) ?? [];
  }

  /** Whether a key is made with this algorithm (`RSA-2048`), as a TLS 1.2 suite lists its certificate's. */
  ofKey(ref: string): boolean {
    let known = this.#ofKey.get(ref);
    if (known === undefined) this.#ofKey.set(ref, (known = this.usedBy(ref).some((item) => this.#kinds.get(item) === "key")));
    return known;
  }

  usedBy(ref: string): string[] {
    return this.#usedBy.get(ref) ?? [];
  }

  refs(kind: AssetKind): string[] {
    return [...this.#kinds.entries()].filter(([, value]) => value === kind).map(([ref]) => ref);
  }

  /** The algorithm of a public key. */
  keyAlgorithm(ref: string): string | undefined {
    return this.uses(ref).find((item) => this.#traits.has(item));
  }

  /** A certificate's own key and signature algorithm. */
  certificateParts(ref: string): { key?: string; keyAlgorithm?: string; signature?: string } {
    const uses = this.uses(ref);
    const key = uses.find((item) => this.#kinds.get(item) === "key");
    const signature = uses.find((item) => this.#traits.has(item));
    const keyAlgorithm = key ? this.keyAlgorithm(key) : undefined;
    return { ...(key ? { key } : {}), ...(keyAlgorithm ? { keyAlgorithm } : {}), ...(signature ? { signature } : {}) };
  }

  /** Every device that uses it, straight or through what it uses. */
  devices(ref: string): string[] {
    const seen = new Set<string>();
    const found = new Set<string>();
    const queue = [ref];
    while (queue.length > 0) {
      for (const user of this.usedBy(queue.pop()!)) {
        if (seen.has(user)) continue;
        seen.add(user);
        if (this.#components.get(user)?.type === "device") found.add(user);
        else queue.push(user);
      }
    }
    return [...found];
  }

  quantum(ref: string): QuantumStatus {
    const traits = this.#traits.get(ref);
    if (traits) return traits.quantum;
    const of = (item: string | undefined) => (item ? (this.#traits.get(item)?.quantum ?? "unknown") : "unknown");
    const kind = this.#kinds.get(ref);
    if (kind === "key") return of(this.keyAlgorithm(ref));
    if (kind === "certificate") {
      const { keyAlgorithm, signature } = this.certificateParts(ref);
      // Nothing checks a root's signature on itself.
      const root = propertyOf(this.#components.get(ref)!, "selfSigned") === "true" && propertyOf(this.#components.get(ref)!, "certificateAuthority") === "true";
      const both = [of(keyAlgorithm), ...(root ? [] : [of(signature)])];
      if (both.includes("weak")) return "weak";
      return both.includes("vulnerable") ? "vulnerable" : both.every((item) => item === "safe") ? "safe" : "unknown";
    }
    if (kind === "protocol") {
      if (/^(SSL|D?TLS 1\.[01]$)/.test(protocolName(this.#components.get(ref)!))) return "weak";
      const algorithms = this.uses(ref).flatMap((item) => this.#traits.get(item) ?? []);
      const kex = algorithms.filter((item) => item.role === "kex");
      if (kex.length === 0 && algorithms.length === 0) return "unknown";
      if (!kex.some((item) => item.postQuantum)) return kex.length > 0 ? "vulnerable" : "unknown";
      const proofs = [
        ...algorithms.filter((item) => item.role === "signature" && kindOfProof(this, ref) === "ssh").map((item) => item.quantum),
        ...this.uses(ref).filter((item) => this.#kinds.get(item) === "certificate").map((item) => this.quantum(item)),
      ];
      return proofs.length > 0 && proofs.every((item) => item === "safe") ? "safe" : "partly";
    }
    return "unknown";
  }

  /** Every cryptographic asset: broken ones first, then those a quantum computer breaks, and in each the most used first. */
  assets(): Asset[] {
    const rank: Record<QuantumStatus, number> = { weak: 0, vulnerable: 1, unknown: 2, partly: 3, safe: 4 };
    const kinds = { algorithm: 0, key: 1, certificate: 2, protocol: 3 };
    return (this.#assets ??= [...this.#kinds.entries()]
      .map(([ref, kind]) => this.#asset(ref, kind))
      .sort((a, b) => rank[a.quantum] - rank[b.quantum] || b.places - a.places || kinds[a.kind] - kinds[b.kind] || byNumber(a.name, b.name)));
  }

  asset(ref: string): Asset | undefined {
    const kind = this.#kinds.get(ref);
    return kind ? this.#asset(ref, kind) : undefined;
  }

  #asset(ref: string, kind: AssetKind): Asset {
    const component = this.#components.get(ref)!;
    const algorithm = kind === "algorithm" ? ref : kind === "key" ? this.keyAlgorithm(ref) : kind === "certificate" ? this.certificateParts(ref).keyAlgorithm : undefined;
    const traits = algorithm ? this.#traits.get(algorithm) : undefined;
    const material = text(record(component.cryptoProperties?.relatedCryptoMaterialProperties).type).replace(/-/g, " ");
    return {
      ref,
      name: component.name,
      kind,
      type:
        kind === "protocol"
          ? protocolName(component)
          : kind === "certificate"
            ? propertyOf(component, "certificateAuthority") === "true"
              ? "CA certificate"
              : "Certificate"
            : kind === "key"
              ? material === "public key" || !material
                ? "Public key"
                : `${material[0]!.toUpperCase()}${material.slice(1)}`
              : ROLE_NAMES[traits!.role],
      family: kind === "protocol" ? (PROTOCOL_NAMES[text(record(component.cryptoProperties?.protocolProperties).type)] ?? "") : (traits?.family ?? ""),
      quantum: this.quantum(ref),
      strength: traits?.strength ?? null,
      places: component.evidence?.occurrences.length ?? 0,
      usedBy: this.usedBy(ref).length,
      reused: this.#reused(ref, kind, component),
      network: this.onNetwork(ref),
      imports: this.imports(ref),
    };
  }

  /** Whether a crypto scan saw it, and not only another tool. */
  onNetwork(ref: string): boolean {
    const seen = this.#components.get(ref)?.evidence?.occurrences ?? [];
    return seen.length === 0 || seen.some((item) => !isImported(item));
  }

  /** The imported CBOMs that hold it, or, without a ref, every one. */
  imports(ref?: string): { ref: string; id: number; name: string }[] {
    return (ref === undefined ? this.#imports : this.usedBy(ref).filter((item) => this.#importIds.has(item))).map((item) => ({ ref: item, id: this.#importIds.get(item)!, name: this.#components.get(item)!.name }));
  }

  /** The same key or certificate where each should have its own. A CA's certificate and key are meant to be sent by many servers. */
  #reused(ref: string, kind: AssetKind, component: CbomComponent): boolean {
    if (kind !== "certificate" && kind !== "key") return false;
    const authority = (item: string) => propertyOf(this.#components.get(item)!, "certificateAuthority") === "true";
    if (kind === "certificate" && authority(ref)) return false;
    const certificates = kind === "key" ? this.usedBy(ref).filter((item) => this.#kinds.get(item) === "certificate") : [];
    if (certificates.some(authority)) return false;
    if (certificates.length > 1) return true;
    return new Set((component.evidence?.occurrences ?? []).filter((item) => !isImported(item)).map((item) => hostOf(item.location))).size > 1;
  }
}

function kindOfProof(index: CbomIndex, ref: string): string {
  return text(record(index.component(ref)?.cryptoProperties?.protocolProperties).type);
}

export { list as asList, record as asRecord, text as asText };
