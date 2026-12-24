/**
 * What each algorithm a crypto scan names is, in CycloneDX's terms (#91): its
 * family, primitive, mode, parameter set, curve, and security levels. The CBOM
 * (cbom.ts) lists each algorithm once by these facts, wherever it is used.
 * Families and curves are those of the CycloneDX cryptography registry (#182),
 * so `ecdh-sha2-nistp256` in SSH, `P-256` in TLS, and `ECP-256` in IKE are all
 * family ECDH on `nist/P-256`.
 *
 * Names stay as their registry gives them: a TLS suite's parts as IANA names
 * them, a TLS group by its IANA name, an SSH algorithm by its IANA or OpenSSH
 * name, a certificate's signature by the name OpenSSL gives its OID. Security
 * levels are set only where a standard fixes them: the classical level from
 * NIST SP 800-57 Part 1 Rev. 5 section 5.6.1 (Tables 2 and 3) and, for ML-KEM,
 * ML-DSA, SLH-DSA, and hash functions, NIST IR 8547 (October 2026) section 4.1;
 * the NIST post-quantum category from the same report; and category 0 for
 * public-key algorithms a quantum computer breaks (RSA, finite-field and
 * elliptic-curve Diffie-Hellman, DSA, ECDSA, EdDSA) and for what is below
 * category 1 (MD5, SHA-1, DES, 3DES, RC4). A hash function has the strength of
 * its collision resistance, an HMAC that of its key. AES keeps the categories
 * NIST's post-quantum call defines by it (AES-128 1, AES-192 3, AES-256 5).
 */

export type Primitive = "mac" | "block-cipher" | "stream-cipher" | "signature" | "hash" | "pke" | "key-agree" | "kem" | "ae" | "other" | "unknown";
export type Mode = "cbc" | "ccm" | "gcm" | "ctr" | "other";
export type CryptoFunction = "encrypt" | "decrypt" | "digest" | "tag" | "keygen" | "sign" | "verify" | "encapsulate" | "decapsulate";

export type AlgorithmFacts = {
  /** The name the CBOM lists it by, once wherever it is used. */
  name: string;
  primitive: Primitive;
  /** Its family in the CycloneDX cryptography registry, when it has one: `ECDH`, `ML-KEM`, `RSASSA-PKCS1`. */
  family?: string;
  parameterSetIdentifier?: string;
  curve?: string;
  /** The curve as the registry names it: `nist/P-256`, `other/Curve25519`. */
  registryCurve?: string;
  mode?: Mode;
  cryptoFunctions: CryptoFunction[];
  classicalSecurityLevel?: number;
  nistQuantumSecurityLevel?: number;
  oid?: string;
  /** It resists a quantum computer: ML-KEM, ML-DSA, SLH-DSA, or a hybrid with one, or sntrup761. */
  postQuantum: boolean;
};

const FUNCTIONS: Record<Primitive, CryptoFunction[]> = {
  ae: ["encrypt", "decrypt", "tag"],
  "block-cipher": ["encrypt", "decrypt"],
  "stream-cipher": ["encrypt", "decrypt"],
  mac: ["tag"],
  hash: ["digest"],
  "key-agree": ["keygen"],
  kem: ["keygen", "encapsulate", "decapsulate"],
  signature: ["sign", "verify"],
  pke: ["encrypt", "decrypt"],
  other: [],
  unknown: [],
};

function facts(name: string, primitive: Primitive, extra: Partial<Omit<AlgorithmFacts, "name" | "primitive" | "cryptoFunctions">> = {}): AlgorithmFacts {
  const family = familyOf(name, primitive);
  const registryCurve = extra.curve ? REGISTRY_CURVES[extra.curve] : undefined;
  return { name, primitive, cryptoFunctions: FUNCTIONS[primitive], postQuantum: false, ...extra, ...(family ? { family } : {}), ...(registryCurve ? { registryCurve } : {}) };
}

/** Name patterns to the registry's families, the first that fits: names as this file and the protocols give them. */
const FAMILIES: [RegExp, string][] = [
  [/^HMAC-/, "HMAC"],
  [/^UMAC-/, "UMAC"],
  [/CMAC/, "CMAC"],
  [/ML-?KEM/i, "ML-KEM"],
  [/ML-?DSA/i, "ML-DSA"],
  [/^SLH-DSA/i, "SLH-DSA"],
  [/^AES-/, "AES"],
  [/^Camellia/, "CAMELLIA"],
  [/^ARIA/, "ARIA"],
  [/^SEED/, "SEED"],
  [/^IDEA/, "IDEA"],
  [/^3DES/, "3DES"],
  [/^DES/, "DES"],
  [/^RC2/, "RC2"],
  [/^RC4/, "RC4"],
  [/^Blowfish/, "Blowfish"],
  [/^CAST-128/, "CAST5"],
  [/^ChaCha20/, "ChaCha20"],
  [/^SHA-1$/, "SHA-1"],
  [/^SHA-(224|256|384|512)$/, "SHA-2"],
  [/^MD5$/, "MD5"],
  [/^RIPEMD/, "RIPEMD"],
  [/^RSA-PKCS1-1\.5/, "RSAES-PKCS1"],
  [/^(rsassaPss|RSASSA-PSS|RSA-PSS)/, "RSASSA-PSS"],
  [/WithRSAEncryption$|^(ssh-rsa|rsa-sha2-)/, "RSASSA-PKCS1"],
  [/^ecdsa|^ECDSA|^sk-ecdsa/, "ECDSA"],
  [/ed25519|ed448/i, "EdDSA"],
  [/^(DSA|dsa_with|ssh-dss)/, "DSA"],
];

function familyOf(name: string, primitive: Primitive): string | undefined {
  const known = FAMILIES.find(([pattern]) => pattern.test(name))?.[1];
  if (known) return known;
  if (primitive !== "key-agree") return undefined;
  if (/^(ffdhe|MODP|DHE?$|diffie-hellman-)/.test(name)) return "FFDH";
  return /^(ECDH|X25519|X448|curve25519|curve448|ecdh-)/.test(name) ? "ECDH" : undefined;
}

/** Curves by the names used here, to the registry's. */
const REGISTRY_CURVES: Record<string, string> = {
  secp192r1: "nist/P-192",
  secp224r1: "nist/P-224",
  secp256r1: "nist/P-256",
  secp384r1: "nist/P-384",
  secp521r1: "nist/P-521",
  secp256k1: "secg/secp256k1",
  brainpoolP224r1: "brainpool/brainpoolP224r1",
  brainpoolP256r1: "brainpool/brainpoolP256r1",
  brainpoolP384r1: "brainpool/brainpoolP384r1",
  brainpoolP512r1: "brainpool/brainpoolP512r1",
  curve25519: "other/Curve25519",
  curve448: "other/Curve448",
  edwards25519: "other/Ed25519",
  edwards448: "other/Ed448",
};

/** SP 800-57 Part 1 Rev. 5, Table 2: the classical strength of an RSA or finite-field key of this size. */
export function factoringStrength(bits: number): number | undefined {
  if (bits >= 15360) return 256;
  if (bits >= 7680) return 192;
  if (bits >= 3072) return 128;
  if (bits >= 2048) return 112;
  if (bits >= 1024) return 80;
  return undefined;
}

/** Elliptic curves by the names NerdPoll stores, to their standard names and SP 800-57 strength. */
const CURVES: Record<string, { curve: string; strength: number }> = {
  "P-256": { curve: "secp256r1", strength: 128 },
  prime256v1: { curve: "secp256r1", strength: 128 },
  nistp256: { curve: "secp256r1", strength: 128 },
  "P-384": { curve: "secp384r1", strength: 192 },
  secp384r1: { curve: "secp384r1", strength: 192 },
  nistp384: { curve: "secp384r1", strength: 192 },
  "P-521": { curve: "secp521r1", strength: 256 },
  secp521r1: { curve: "secp521r1", strength: 256 },
  nistp521: { curve: "secp521r1", strength: 256 },
  secp256k1: { curve: "secp256k1", strength: 128 },
  "P-192": { curve: "secp192r1", strength: 80 },
  "P-224": { curve: "secp224r1", strength: 112 },
  brainpoolP224r1: { curve: "brainpoolP224r1", strength: 112 },
  brainpoolP256r1: { curve: "brainpoolP256r1", strength: 128 },
  brainpoolP384r1: { curve: "brainpoolP384r1", strength: 192 },
  brainpoolP512r1: { curve: "brainpoolP512r1", strength: 256 },
};

/** ML-KEM's parameter sets and their NIST categories (FIPS 203, section 8). */
const ML_KEM: Record<string, number> = { "512": 1, "768": 3, "1024": 5 };
/** ML-DSA's (FIPS 204, section 4). */
const ML_DSA: Record<string, number> = { "44": 2, "65": 3, "87": 5 };
/** Their classical strengths (NIST IR 8547, tables 3 and 5). */
const KEM_STRENGTH: Record<string, number> = { "512": 128, "768": 192, "1024": 256 };
const DSA_STRENGTH: Record<string, number> = { "44": 128, "65": 192, "87": 256 };

/** An ML-KEM parameter set's facts: a hybrid with a classical curve is at least as strong as its ML-KEM part. */
function kemLevels(set: string) {
  return { parameterSetIdentifier: set, classicalSecurityLevel: KEM_STRENGTH[set], nistQuantumSecurityLevel: ML_KEM[set], postQuantum: true };
}

function mlDsaFacts(name: string, set: string, oid?: string): AlgorithmFacts {
  return facts(name, "signature", { parameterSetIdentifier: set, classicalSecurityLevel: DSA_STRENGTH[set], nistQuantumSecurityLevel: ML_DSA[set], postQuantum: true, ...(oid ? { oid } : {}) });
}

/** SLH-DSA's parameter sets in the order of their OIDs, 2.16.840.1.101.3.4.3.20 to .31 (FIPS 205; NIST CSOR). */
const SLH_DSA = ["SHA2-128S", "SHA2-128F", "SHA2-192S", "SHA2-192F", "SHA2-256S", "SHA2-256F", "SHAKE-128S", "SHAKE-128F", "SHAKE-192S", "SHAKE-192F", "SHAKE-256S", "SHAKE-256F"];

/** `SLH-DSA-SHA2-128s`, as a certificate's key or signature: categories 1, 3, and 5 for 128, 192, and 256 (NIST IR 8547, table 3). */
function slhDsaFacts(name: string): AlgorithmFacts {
  const set = /^SLH-DSA-((?:SHA2|SHAKE)-(128|192|256)[SF])$/i.exec(name);
  if (!set) return facts(name, "signature", { postQuantum: true });
  const bits = set[2]!;
  return facts(`SLH-DSA-${set[1]!.slice(0, -1).toUpperCase()}${set[1]!.slice(-1).toLowerCase()}`, "signature", {
    parameterSetIdentifier: set[1]!.slice(0, -1).toUpperCase() + set[1]!.slice(-1).toLowerCase(),
    classicalSecurityLevel: Number(bits),
    nistQuantumSecurityLevel: { "128": 1, "192": 3, "256": 5 }[bits],
    postQuantum: true,
    oid: `2.16.840.1.101.3.4.3.${20 + SLH_DSA.indexOf(set[1]!.toUpperCase())}`,
  });
}

/** A symmetric cipher from a TLS suite (`AES_128_GCM`) or an SSH name (`aes128-gcm@openssh.com`). */
export function cipherFacts(raw: string): AlgorithmFacts {
  const text = raw.toUpperCase().replace(/@.*$/, "").replace(/-/g, "_");
  if (text === "NULL" || text === "NONE") return facts("NULL", "other", { classicalSecurityLevel: 0 });
  if (text.startsWith("CHACHA20_POLY1305")) return facts("ChaCha20-Poly1305", "ae", { parameterSetIdentifier: "256", classicalSecurityLevel: 256 });
  const aes = /^AES_?(128|192|256)_(GCM|CBC|CCM_8|CCM|CTR)$/.exec(text);
  if (aes) {
    const [, bits, rawMode] = aes;
    const mode = rawMode!.startsWith("CCM") ? "ccm" : (rawMode!.toLowerCase() as Mode);
    const quantum = { "128": 1, "192": 3, "256": 5 }[bits!];
    return facts(`AES-${bits}-${rawMode!.replace("_", "-")}`, mode === "gcm" || mode === "ccm" ? "ae" : "block-cipher", {
      parameterSetIdentifier: bits,
      mode,
      classicalSecurityLevel: Number(bits),
      nistQuantumSecurityLevel: quantum,
    });
  }
  const other = /^(CAMELLIA|ARIA|SEED|IDEA)_?(128|256)?_?(GCM|CBC)$/.exec(text);
  if (other) {
    const [, family, bits, mode] = other;
    const name = [family === "CAMELLIA" ? "Camellia" : family === "ARIA" ? "ARIA" : family, bits, mode].filter(Boolean).join("-");
    return facts(name, mode === "GCM" ? "ae" : "block-cipher", { ...(bits ? { parameterSetIdentifier: bits } : {}), mode: mode!.toLowerCase() as Mode });
  }
  if (/^(3DES_EDE_CBC|3DES_CBC|DES_EDE3_CBC)$/.test(text)) return facts("3DES-EDE-CBC", "block-cipher", { parameterSetIdentifier: "168", mode: "cbc", classicalSecurityLevel: 112, nistQuantumSecurityLevel: 0 });
  if (text === "DES40_CBC") return facts("DES40-CBC", "block-cipher", { parameterSetIdentifier: "40", mode: "cbc", nistQuantumSecurityLevel: 0 });
  if (text === "DES_CBC") return facts("DES-CBC", "block-cipher", { parameterSetIdentifier: "56", mode: "cbc", nistQuantumSecurityLevel: 0 });
  if (/^RC2_CBC_40$/.test(text)) return facts("RC2-CBC-40", "block-cipher", { parameterSetIdentifier: "40", mode: "cbc", nistQuantumSecurityLevel: 0 });
  const rc4 = /^(?:RC4|ARCFOUR)_?(40|128|256)?$/.exec(text);
  if (rc4) return facts(`RC4${rc4[1] ? `-${rc4[1]}` : ""}`, "stream-cipher", { ...(rc4[1] ? { parameterSetIdentifier: rc4[1] } : {}), nistQuantumSecurityLevel: 0 });
  if (/^BLOWFISH_CBC$/.test(text)) return facts("Blowfish-CBC", "block-cipher", { mode: "cbc" });
  if (/^CAST128_CBC$/.test(text)) return facts("CAST-128-CBC", "block-cipher", { parameterSetIdentifier: "128", mode: "cbc" });
  return facts(raw, "unknown");
}

/** Collision resistance (NIST IR 8547, table 8); SHA-1 and MD5 are below category 1. */
const HASH_LEVELS: Record<string, { classicalSecurityLevel?: number; nistQuantumSecurityLevel: number }> = {
  MD5: { nistQuantumSecurityLevel: 0 },
  "SHA-1": { nistQuantumSecurityLevel: 0 },
  "SHA-256": { classicalSecurityLevel: 128, nistQuantumSecurityLevel: 2 },
  "SHA-384": { classicalSecurityLevel: 192, nistQuantumSecurityLevel: 4 },
  "SHA-512": { classicalSecurityLevel: 256, nistQuantumSecurityLevel: 5 },
};

/** A MAC or hash: a TLS suite's last part (`SHA256`, `SHA`, `MD5`), or an SSH MAC. `mac`: an HMAC, not the handshake's hash. */
export function macFacts(raw: string, mac: boolean): AlgorithmFacts {
  const text = raw.toLowerCase().replace(/-etm@openssh\.com$|@openssh\.com$/, "");
  const umac = /^umac-(64|128)$/.exec(text);
  if (umac) return facts(`UMAC-${umac[1]}`, "mac", { parameterSetIdentifier: umac[1] });
  const hash = /^(?:hmac-)?(sha2-256|sha2-512|sha256|sha384|sha512|sha1|sha|md5|ripemd160)(-96)?$/.exec(text);
  if (!hash) return facts(raw, "unknown");
  const name = { "sha2-256": "SHA-256", sha256: "SHA-256", sha384: "SHA-384", "sha2-512": "SHA-512", sha512: "SHA-512", sha1: "SHA-1", sha: "SHA-1", md5: "MD5", ripemd160: "RIPEMD-160" }[hash[1]!]!;
  const bits = /\d+$/.exec(name)?.[0];
  const truncated = hash[2] ? "-96" : "";
  const parameters = bits && /^SHA-\d{3}$/.test(name) ? { parameterSetIdentifier: bits } : {};
  if (!mac) return facts(name, "hash", { ...parameters, ...HASH_LEVELS[name] });
  // SP 800-57 Part 1 Rev. 5, Table 3: an HMAC does not rest on collision resistance.
  const strength = { "SHA-1": 128, "SHA-256": 256, "SHA-384": 256, "SHA-512": 256 }[name];
  return facts(`HMAC-${name}${truncated}`, "mac", { ...parameters, ...level(strength) });
}

/** A TLS key exchange group by the name the inventory stores (`X25519MLKEM768`, `P-256`, `ffdhe2048`). */
export function groupFacts(name: string): AlgorithmFacts {
  const hybrid = /^(X25519|SecP256r1|SecP384r1)?MLKEM(512|768|1024)$/i.exec(name);
  if (hybrid) {
    return facts(name, "kem", kemLevels(hybrid[2]!));
  }
  if (/^x25519$/i.test(name)) return facts("X25519", "key-agree", { curve: "curve25519", classicalSecurityLevel: 128, nistQuantumSecurityLevel: 0 });
  if (/^x448$/i.test(name)) return facts("X448", "key-agree", { curve: "curve448", classicalSecurityLevel: 224, nistQuantumSecurityLevel: 0 });
  const curve = CURVES[name];
  if (curve) return facts(`ECDH-${curve.curve}`, "key-agree", { curve: curve.curve, classicalSecurityLevel: curve.strength, nistQuantumSecurityLevel: 0 });
  const ffdhe = /^ffdhe(\d+)$/i.exec(name);
  if (ffdhe) return facts(`ffdhe${ffdhe[1]}`, "key-agree", { parameterSetIdentifier: ffdhe[1], ...level(factoringStrength(Number(ffdhe[1]))), nistQuantumSecurityLevel: 0 });
  return facts(name, "key-agree", { nistQuantumSecurityLevel: 0 });
}

function level(strength: number | undefined): { classicalSecurityLevel?: number } {
  return strength === undefined ? {} : { classicalSecurityLevel: strength };
}

/** The extension names an SSH server lists among its key exchanges, which are not algorithms. */
export function isSshPseudoAlgorithm(name: string): boolean {
  return /^(ext-info-[cs]|kex-strict-[cs]-v00@openssh\.com)$/.test(name) || name.startsWith("ext-info-");
}

/** An SSH key exchange (RFC 9142 and OpenSSH names). */
export function sshKexFacts(name: string): AlgorithmFacts {
  const mlkem = /^mlkem(512|768|1024)/.exec(name);
  if (mlkem) return facts(name, "kem", kemLevels(mlkem[1]!));
  if (name.startsWith("sntrup761")) return facts(name, "kem", { parameterSetIdentifier: "761", postQuantum: true });
  if (name.startsWith("curve25519-sha256")) return facts(name, "key-agree", { curve: "curve25519", classicalSecurityLevel: 128, nistQuantumSecurityLevel: 0 });
  if (name === "curve448-sha512") return facts(name, "key-agree", { curve: "curve448", classicalSecurityLevel: 224, nistQuantumSecurityLevel: 0 });
  const ecdh = /^ecdh-sha2-(nistp256|nistp384|nistp521)$/.exec(name);
  if (ecdh) {
    const curve = CURVES[ecdh[1]!]!;
    return facts(name, "key-agree", { curve: curve.curve, classicalSecurityLevel: curve.strength, nistQuantumSecurityLevel: 0 });
  }
  // RFC 4253 and RFC 8268: group 1 is 1024 bits, 14 is 2048, 15 3072, 16 4096, 17 6144, 18 8192.
  const group = /^diffie-hellman-group(1|14|15|16|17|18)-/.exec(name);
  if (group) {
    const bits = { "1": 1024, "14": 2048, "15": 3072, "16": 4096, "17": 6144, "18": 8192 }[group[1]!]!;
    return facts(name, "key-agree", { parameterSetIdentifier: String(bits), ...level(factoringStrength(bits)), nistQuantumSecurityLevel: 0 });
  }
  if (name.startsWith("diffie-hellman-group-exchange-")) return facts(name, "key-agree", { nistQuantumSecurityLevel: 0 });
  return facts(name, "key-agree");
}

/** An SSH host key algorithm (`ssh-ed25519`, `rsa-sha2-512`, `ecdsa-sha2-nistp256`, certificate and security-key forms too). */
export function sshHostKeyFacts(name: string): AlgorithmFacts {
  const base = name.replace(/-cert-v01@openssh\.com$/, "").replace(/^sk-/, "").replace(/@openssh\.com$/, "");
  if (/ed25519/.test(base)) return facts(name, "signature", { curve: "edwards25519", classicalSecurityLevel: 128, nistQuantumSecurityLevel: 0 });
  if (/ed448/.test(base)) return facts(name, "signature", { curve: "edwards448", classicalSecurityLevel: 224, nistQuantumSecurityLevel: 0 });
  const ecdsa = /^ecdsa-sha2-(nistp256|nistp384|nistp521)$/.exec(base);
  if (ecdsa) {
    const curve = CURVES[ecdsa[1]!]!;
    return facts(name, "signature", { curve: curve.curve, classicalSecurityLevel: curve.strength, nistQuantumSecurityLevel: 0 });
  }
  if (base === "ssh-dss") return facts(name, "signature", { parameterSetIdentifier: "1024", classicalSecurityLevel: 80, nistQuantumSecurityLevel: 0 });
  if (/^(ssh-rsa|rsa-sha2-256|rsa-sha2-512)$/.test(base)) return facts(name, "signature", { nistQuantumSecurityLevel: 0 });
  const mldsa = /ml-?dsa-?(44|65|87)/i.exec(base);
  if (mldsa) return mlDsaFacts(name, mldsa[1]!);
  return facts(name, "signature");
}

/** Signature algorithms by the names OpenSSL gives their OIDs, with the OID. */
const SIGNATURES: Record<string, { oid: string; curve?: string }> = {
  md2WithRSAEncryption: { oid: "1.2.840.113549.1.1.2" },
  md5WithRSAEncryption: { oid: "1.2.840.113549.1.1.4" },
  sha1WithRSAEncryption: { oid: "1.2.840.113549.1.1.5" },
  sha224WithRSAEncryption: { oid: "1.2.840.113549.1.1.14" },
  sha256WithRSAEncryption: { oid: "1.2.840.113549.1.1.11" },
  sha384WithRSAEncryption: { oid: "1.2.840.113549.1.1.12" },
  sha512WithRSAEncryption: { oid: "1.2.840.113549.1.1.13" },
  "RSASSA-PSS": { oid: "1.2.840.113549.1.1.10" },
  rsassaPss: { oid: "1.2.840.113549.1.1.10" },
  "ecdsa-with-SHA1": { oid: "1.2.840.10045.4.1" },
  "ecdsa-with-SHA224": { oid: "1.2.840.10045.4.3.1" },
  "ecdsa-with-SHA256": { oid: "1.2.840.10045.4.3.2" },
  "ecdsa-with-SHA384": { oid: "1.2.840.10045.4.3.3" },
  "ecdsa-with-SHA512": { oid: "1.2.840.10045.4.3.4" },
  "dsa_with_SHA1": { oid: "1.2.840.10040.4.3" },
  "dsa_with_SHA256": { oid: "2.16.840.1.101.3.4.3.2" },
  ED25519: { oid: "1.3.101.112", curve: "edwards25519" },
  ED448: { oid: "1.3.101.113", curve: "edwards448" },
};

/** ML-DSA's OIDs (NIST CSOR, 2.16.840.1.101.3.4.3). */
const ML_DSA_OIDS: Record<string, string> = { "44": "2.16.840.1.101.3.4.3.17", "65": "2.16.840.1.101.3.4.3.18", "87": "2.16.840.1.101.3.4.3.19" };

/** A certificate's signature algorithm, by the name OpenSSL gives it (`sha256WithRSAEncryption`). */
export function signatureFacts(name: string): AlgorithmFacts {
  const mldsa = /^ML-DSA-(44|65|87)$/i.exec(name);
  if (mldsa) return mlDsaFacts(name.toUpperCase(), mldsa[1]!, ML_DSA_OIDS[mldsa[1]!]);
  if (/^SLH-DSA/i.test(name)) return slhDsaFacts(name);
  const known = SIGNATURES[name] ?? SIGNATURES[name.toUpperCase()];
  if (!known) return facts(name || "unknown", "signature");
  return facts(name, "signature", { oid: known.oid, ...(known.curve ? { curve: known.curve } : {}), nistQuantumSecurityLevel: 0 });
}

/** A certificate's public key: its type, size, and curve as the inventory stores them. */
export function publicKeyFacts(keyType: string, bits: number | null, curve: string): AlgorithmFacts {
  if (keyType === "RSA" || keyType === "RSA-PSS") {
    return facts(bits ? `${keyType}-${bits}` : keyType, "pke", { ...(bits ? { parameterSetIdentifier: String(bits), ...level(factoringStrength(bits)) } : {}), nistQuantumSecurityLevel: 0 });
  }
  if (keyType === "EC") {
    const known = CURVES[curve];
    return facts(`ECDSA-${known?.curve ?? curve}`, "signature", { curve: known?.curve ?? curve, ...level(known?.strength), nistQuantumSecurityLevel: 0 });
  }
  if (keyType === "Ed25519") return facts("Ed25519", "signature", { curve: "edwards25519", classicalSecurityLevel: 128, nistQuantumSecurityLevel: 0 });
  if (keyType === "Ed448") return facts("Ed448", "signature", { curve: "edwards448", classicalSecurityLevel: 224, nistQuantumSecurityLevel: 0 });
  if (keyType === "DSA") return facts(bits ? `DSA-${bits}` : "DSA", "signature", { ...(bits ? { parameterSetIdentifier: String(bits), ...level(factoringStrength(bits)) } : {}), nistQuantumSecurityLevel: 0 });
  const mldsa = /^ML-DSA-(44|65|87)$/i.exec(keyType);
  if (mldsa) return mlDsaFacts(keyType.toUpperCase(), mldsa[1]!, ML_DSA_OIDS[mldsa[1]!]);
  if (/^SLH-DSA/i.test(keyType)) return slhDsaFacts(keyType);
  return facts(keyType || "unknown", "unknown");
}

/** An SSH host key by its type as the inventory stores it (`ssh-ed25519`, `ssh-rsa`, `ecdsa-sha2-nistp384`). */
export function hostKeyFacts(type: string, bits: number | null): AlgorithmFacts {
  if (type === "ssh-rsa") return publicKeyFacts("RSA", bits, "");
  if (type === "ssh-dss") return publicKeyFacts("DSA", bits, "");
  return sshHostKeyFacts(type);
}

/** The parts of a TLS suite by its IANA name: its cipher, and its MAC or, for an AEAD suite, the handshake's hash. */
export function suiteParts(standardName: string): { cipher: AlgorithmFacts; mac: AlgorithmFacts } | null {
  const tls13 = /^TLS_((?:AES_(?:128|256)_(?:GCM|CCM_8|CCM))|CHACHA20_POLY1305)_(SHA256|SHA384)$/.exec(standardName);
  if (tls13) return { cipher: cipherFacts(tls13[1]!), mac: macFacts(tls13[2]!, false) };
  const tls12 = /^(?:TLS|SSL)_.+?_WITH_(.+)_(SHA|SHA256|SHA384|MD5)$/.exec(standardName);
  if (!tls12) return null;
  const cipher = cipherFacts(tls12[1]!);
  const aead = cipher.primitive === "ae";
  return { cipher, mac: macFacts(tls12[2]!, !aead) };
}

/**
 * How a suite before TLS 1.3 agrees its keys and proves who the server is, by its IANA name (#181):
 * `TLS_ECDHE_RSA_WITH_…` is ECDHE and RSA, `TLS_RSA_WITH_…` is RSA for both. Null for a TLS 1.3 suite,
 * which leaves both to the handshake.
 */
export function suiteKeyExchange(standardName: string): { kex: string; auth: string } | null {
  const found = /^(?:TLS|SSL)_([A-Za-z0-9_]+?)_WITH_/.exec(standardName);
  if (!found) return null;
  const [kex, auth] = found[1]!.replace(/_EXPORT\d*/, "").split("_");
  return { kex: kex!, auth: auth ?? kex! };
}

/** RSA key transport: the client encrypts the session's secret to the server's RSA key of this size, so it has no forward secrecy. */
export function rsaTransportFacts(bits: number | null): AlgorithmFacts {
  return facts(`RSA-PKCS1-1.5${bits ? `-${bits}` : ""}`, "pke", { ...(bits ? { parameterSetIdentifier: String(bits), ...level(factoringStrength(bits)) } : {}), nistQuantumSecurityLevel: 0 });
}

/** A key exchange or a signature a suite names whose curve, group, or key a crypto scan did not see: `ECDHE`, `DHE`, `RSA`, `PSK`. */
export function suiteNameFacts(name: string, primitive: "key-agree" | "signature"): AlgorithmFacts {
  if (name === "anon" || name === "NULL") return facts("anonymous", "other", { classicalSecurityLevel: 0 });
  if (name === "PSK") return facts("PSK", "other");
  if (name === "DSS") return facts("DSA", "signature", { nistQuantumSecurityLevel: 0 });
  if (primitive === "signature") return facts(name === "RSA" ? "RSA signature" : name, "signature", { nistQuantumSecurityLevel: 0 });
  return facts(name, "key-agree", { nistQuantumSecurityLevel: 0 });
}

/** IANA's code for a suite, as CycloneDX lists it (`["0x13", "0x01"]`): the common modern suites and the legacy ones a hand-built ClientHello offers. */
const SUITE_CODES: Record<string, number> = {
  TLS_AES_128_GCM_SHA256: 0x1301,
  TLS_AES_256_GCM_SHA384: 0x1302,
  TLS_CHACHA20_POLY1305_SHA256: 0x1303,
  TLS_AES_128_CCM_SHA256: 0x1304,
  TLS_AES_128_CCM_8_SHA256: 0x1305,
  TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256: 0xc02b,
  TLS_ECDHE_ECDSA_WITH_AES_256_GCM_SHA384: 0xc02c,
  TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256: 0xc02f,
  TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384: 0xc030,
  TLS_ECDHE_RSA_WITH_CHACHA20_POLY1305_SHA256: 0xcca8,
  TLS_ECDHE_ECDSA_WITH_CHACHA20_POLY1305_SHA256: 0xcca9,
  TLS_DHE_RSA_WITH_CHACHA20_POLY1305_SHA256: 0xccaa,
  TLS_ECDHE_ECDSA_WITH_AES_128_CBC_SHA: 0xc009,
  TLS_ECDHE_ECDSA_WITH_AES_256_CBC_SHA: 0xc00a,
  TLS_ECDHE_RSA_WITH_AES_128_CBC_SHA: 0xc013,
  TLS_ECDHE_RSA_WITH_AES_256_CBC_SHA: 0xc014,
  TLS_ECDHE_ECDSA_WITH_AES_128_CBC_SHA256: 0xc023,
  TLS_ECDHE_ECDSA_WITH_AES_256_CBC_SHA384: 0xc024,
  TLS_ECDHE_RSA_WITH_AES_128_CBC_SHA256: 0xc027,
  TLS_ECDHE_RSA_WITH_AES_256_CBC_SHA384: 0xc028,
  TLS_RSA_WITH_AES_128_GCM_SHA256: 0x009c,
  TLS_RSA_WITH_AES_256_GCM_SHA384: 0x009d,
  TLS_RSA_WITH_AES_128_CBC_SHA: 0x002f,
  TLS_RSA_WITH_AES_256_CBC_SHA: 0x0035,
  TLS_RSA_WITH_AES_128_CBC_SHA256: 0x003c,
  TLS_RSA_WITH_AES_256_CBC_SHA256: 0x003d,
  TLS_DHE_RSA_WITH_AES_128_GCM_SHA256: 0x009e,
  TLS_DHE_RSA_WITH_AES_256_GCM_SHA384: 0x009f,
  TLS_DHE_RSA_WITH_AES_128_CBC_SHA: 0x0033,
  TLS_DHE_RSA_WITH_AES_256_CBC_SHA: 0x0039,
  TLS_DHE_RSA_WITH_AES_128_CBC_SHA256: 0x0067,
  TLS_DHE_RSA_WITH_AES_256_CBC_SHA256: 0x006b,
};

export function suiteIdentifiers(standardName: string, legacyCode?: number): string[] {
  const code = SUITE_CODES[standardName] ?? legacyCode;
  if (code === undefined) return [];
  return [code >> 8, code & 0xff].map((byte) => `0x${byte.toString(16).toUpperCase().padStart(2, "0")}`);
}

/**
 * An IKE encryption transform by the name ike.ts gives it (`AES-GCM-16-256`, `3DES`, `ChaCha20-Poly1305`),
 * as the same algorithm a TLS suite names: AES-256-GCM in IKE and in TLS is one entry. The ICV length of
 * an AES-GCM or AES-CCM transform (8, 12, or 16 bytes) is a parameter of its use, not another algorithm.
 */
export function ikeEncrFacts(name: string): AlgorithmFacts {
  const aes = /^AES-(CBC|CTR|GCM|CCM)(?:-(?:8|12|16))?-(128|192|256)$/.exec(name);
  if (aes) return cipherFacts(`AES_${aes[2]}_${aes[1]}`);
  const camellia = /^CAMELLIA-CBC-(128|192|256)$/.exec(name);
  if (camellia) return cipherFacts(`CAMELLIA_${camellia[1]}_CBC`);
  if (name === "ChaCha20-Poly1305") return cipherFacts("CHACHA20_POLY1305");
  if (name === "3DES") return cipherFacts("3DES_EDE_CBC");
  if (name === "DES" || name === "DES-IV64") return cipherFacts("DES_CBC");
  if (name === "NULL") return cipherFacts("NULL");
  return facts(name, "unknown");
}

/**
 * An IKE PRF or integrity transform (`HMAC-SHA2-256`, `HMAC-SHA2-256-128`, `HMAC-SHA1-96`), or an IKEv1
 * hash (`SHA1`, `SHA2-256`, `MD5`), as an HMAC.
 */
export function ikeMacFacts(name: string): AlgorithmFacts {
  const hmac = /^(?:HMAC-)?(MD5|SHA1|SHA2-(256|384|512))(?:-(96|128|192|256))?$/.exec(name);
  if (!hmac) return facts(name, /CMAC|XCBC/.test(name) ? "mac" : "unknown");
  const base = hmac[2] ? `sha${hmac[2]}` : hmac[1]!.toLowerCase();
  return macFacts(`hmac-${base}${hmac[3] === "96" ? "-96" : ""}`, true);
}

/** An IKE key exchange method by the name ike.ts gives it (`MODP-2048 (14)`, `ECP-256 (19)`, `ML-KEM-768 (36)`). */
export function ikeKeFacts(name: string): AlgorithmFacts {
  const bare = name.replace(/ \(\d+\)$/, "");
  const kem = /^ML-KEM-(512|768|1024)$/.exec(bare);
  if (kem) return facts(bare, "kem", { ...kemLevels(kem[1]!), oid: ML_KEM_OIDS[kem[1]!] });
  if (bare === "Curve25519") return groupFacts("x25519");
  if (bare === "Curve448") return groupFacts("x448");
  const ecp = /^ECP-(192|224|256|384|521)$/.exec(bare);
  if (ecp) return groupFacts(`P-${ecp[1]}`);
  if (/^brainpoolP(224|256|384|512)r1$/.test(bare)) return groupFacts(bare);
  // MODP groups with a small subgroup (RFC 5114): the weaker of the modulus and half the subgroup sets the strength.
  const subgroup = /^MODP-(\d+)-(\d+)$/.exec(bare);
  if (subgroup) {
    const strength = Math.min(factoringStrength(Number(subgroup[1])) ?? 0, Number(subgroup[2]) / 2);
    return facts(bare, "key-agree", { parameterSetIdentifier: subgroup[1], ...level(strength || undefined), nistQuantumSecurityLevel: 0 });
  }
  const modp = /^MODP-(\d+)$/.exec(bare);
  if (modp) return facts(`MODP-${modp[1]}`, "key-agree", { parameterSetIdentifier: modp[1], ...level(factoringStrength(Number(modp[1]))), nistQuantumSecurityLevel: 0 });
  return facts(bare, "key-agree", { nistQuantumSecurityLevel: 0 });
}

/** ML-KEM's OIDs (NIST CSOR, 2.16.840.1.101.3.4.4). */
const ML_KEM_OIDS: Record<string, string> = { "512": "2.16.840.1.101.3.4.4.1", "768": "2.16.840.1.101.3.4.4.2", "1024": "2.16.840.1.101.3.4.4.3" };
