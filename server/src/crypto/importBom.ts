/**
 * Reading a CycloneDX CBOM made by another tool (#189): a code scanner, or a
 * vendor's statement about a product. The file is data from outside, so
 * nothing of it is kept as it came: each asset is built again from the fields
 * NerdPoll reads, each checked and shortened, and the rest is dropped. A
 * `value` (a key, a password, a token) is never read. Nothing in the file is
 * fetched or run.
 *
 * It reads 1.6 and 1.7, which have cryptographic assets, and 1.4 and 1.5 files
 * that carry them in the shape 1.6 took over (IBM's `1.4-cbom-1.0`).
 */
import { z } from "zod";
import { algorithmTraits, assetKind } from "./assets.js";
import type { CbomComponent } from "./cbom.js";

export const IMPORT_BYTES = 20 * 1024 * 1024;
const COMPONENTS_MAX = 50_000;
const ASSETS_MAX = 10_000;
const DEPTH_MAX = 20;

/** Why a file is not taken, in words for the person who sent it. */
export class ImportError extends Error {}

/** A bill as NerdPoll keeps it: only cryptographic assets, with refs of its own (`0`, `1`, …) and no link to anything outside. */
export type ImportedBom = {
  specVersion: string;
  /** What made it, as it says: `cbomkit 2.0.0`. */
  tool: string;
  /** What it is of, as it says: `payments-api 1.4.2`. */
  subject: string;
  /** When it was made, as it says, or empty. */
  madeAt: string;
  components: CbomComponent[];
  dependencies: { ref: string; dependsOn: string[] }[];
};

type Raw = Record<string, unknown>;

// Not strict: a CycloneDX file holds far more than this reads, and all of it but these is left behind.
const Document = z.object({
  bomFormat: z.literal("CycloneDX", "This is not a CycloneDX file: bomFormat is not CycloneDX."),
  specVersion: z.string().regex(/^1\.[4-7](-cbom-1\.0)?$/, "NerdPoll reads CycloneDX 1.4 to 1.7."),
  metadata: z.unknown().optional(),
  components: z.array(z.unknown()).max(COMPONENTS_MAX, `A file can hold ${COMPONENTS_MAX} components.`).default([]),
  dependencies: z.array(z.unknown()).default([]),
});

const record = (value: unknown): Raw => (value && typeof value === "object" && !Array.isArray(value) ? (value as Raw) : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
/** One line of text, without control characters or the marks that turn text around. */
const line = (value: unknown, max = 300): string => (typeof value === "string" ? value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").trim().slice(0, max) : "");
const whole = (value: unknown, max: number): number | undefined => (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max ? value : undefined);
const refOf = (value: unknown): string => (typeof value === "string" ? value.slice(0, 1000) : "");

const PRIMITIVES = new Set(["drbg", "mac", "block-cipher", "stream-cipher", "signature", "hash", "pke", "xof", "kdf", "key-agree", "kem", "ae", "combiner", "other", "unknown"]);
const PRIMITIVE_NAMES: Record<string, string> = { blockcipher: "block-cipher", streamcipher: "stream-cipher", keyagree: "key-agree", keyagreement: "key-agree" };
const FUNCTIONS = new Set(["generate", "keygen", "encrypt", "decrypt", "digest", "tag", "keyderive", "sign", "verify", "encapsulate", "decapsulate", "other", "unknown"]);
const MODES = new Set(["cbc", "ecb", "ccm", "gcm", "cfb", "ofb", "ctr", "other", "unknown"]);
const PADDINGS = new Set(["pkcs5", "pkcs7", "pkcs1v15", "oaep", "raw", "other", "unknown"]);
const MATERIALS = new Set(["private-key", "public-key", "secret-key", "key", "ciphertext", "signature", "digest", "initialization-vector", "nonce", "seed", "salt", "shared-secret", "tag", "additional-data", "password", "credential", "token", "other", "unknown"]);
const STATES = new Set(["pre-activation", "active", "suspended", "deactivated", "compromised", "destroyed"]);
const PROTOCOLS = new Set(["tls", "ssh", "ipsec", "ike", "sstp", "wpa", "other", "unknown"]);
const ASSET_TYPES = new Set(["algorithm", "certificate", "protocol", "related-crypto-material"]);

/** `relatedCryptoMaterial` as `related-crypto-material`: the 1.4 files write names together. */
const dashed = (value: unknown) => line(value, 60).replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase();

const isAsset = (component: Raw) => component.type === "cryptographic-asset" || component.type === "crypto-asset";

/** A moment as ISO 8601 text, or nothing where it is not one. */
function moment(value: unknown): string {
  const at = Date.parse(line(value, 60));
  return Number.isFinite(at) && Math.abs(at) < 8.64e15 ? new Date(at).toISOString() : "";
}

function sha256(value: unknown): string {
  const fingerprint = record(value);
  const content = line(fingerprint.content, 200).replace(/[^0-9a-f]/gi, "").toLowerCase();
  return /^sha-?256$/i.test(line(fingerprint.alg, 20)) && content.length === 64 ? content : "";
}

/** What a bill calls a component: its name and version. */
const titled = (component: Raw) => [line(component.group, 100), line(component.name)].filter(Boolean).join("/") + (line(component.version, 60) ? ` ${line(component.version, 60)}` : "");

function toolOf(metadata: Raw): string {
  const tools = metadata.tools;
  const first = record(Array.isArray(tools) ? tools[0] : (list(record(tools).components)[0] ?? list(record(tools).services)[0]));
  return [line(first.vendor, 100), titled(first)].filter(Boolean).join(" ").slice(0, 200);
}

function algorithm(component: Raw, props: Raw): { name: string; cryptoProperties: Raw } {
  const raw = record(props.algorithmProperties);
  const primitive = dashed(raw.primitive);
  const kind = PRIMITIVE_NAMES[primitive] ?? primitive;
  const parameter = line(raw.parameterSetIdentifier, 60);
  const mode = dashed(raw.mode);
  const curve = line(raw.ellipticCurve, 80) || line(raw.curve, 80);
  let name = line(raw.variant) || line(component.name) || "Unnamed algorithm";
  // `AES` with 256 and gcm beside it is AES-256-GCM: the name alone says neither.
  if (!/\d/.test(name) && /^\d{2,5}$/.test(parameter)) name = [name, parameter, MODES.has(mode) && !/^(other|unknown)$/.test(mode) ? mode.toUpperCase() : ""].filter(Boolean).join("-");
  const functions = [...new Set(list(raw.cryptoFunctions).map(dashed).filter((item) => FUNCTIONS.has(item)))];
  const classical = whole(raw.classicalSecurityLevel, 100_000);
  const quantum = whole(raw.nistQuantumSecurityLevel, 6);
  const oid = line(props.oid, 100);
  return {
    name,
    cryptoProperties: {
      assetType: "algorithm",
      algorithmProperties: {
        primitive: PRIMITIVES.has(kind) ? kind : "unknown",
        ...(parameter ? { parameterSetIdentifier: parameter } : {}),
        ...(curve ? { curve: curve.replace(/^.*\//, "") } : {}),
        ...(MODES.has(mode) ? { mode } : {}),
        ...(PADDINGS.has(dashed(raw.padding)) ? { padding: dashed(raw.padding) } : {}),
        ...(functions.length > 0 ? { cryptoFunctions: functions } : {}),
        ...(classical !== undefined ? { classicalSecurityLevel: classical } : {}),
        ...(quantum !== undefined ? { nistQuantumSecurityLevel: quantum } : {}),
      },
      ...(/^\d+(\.\d+)+$/.test(oid) ? { oid } : {}),
    },
  };
}

/** Where a file says an asset is: `src/Pay.java:42`. */
function occurrences(component: Raw): { location: string; additionalContext?: string }[] {
  const found = new Map<string, { location: string; additionalContext?: string }>();
  for (const item of list(record(component.evidence).occurrences).map(record)) {
    const path = line(item.location, 500);
    if (!path) continue;
    const at = whole(item.line, 100_000_000);
    const location = at === undefined ? path : `${path}:${at}`;
    const context = line(item.additionalContext, 300);
    if (!found.has(location)) found.set(location, { location, ...(context ? { additionalContext: context } : {}) });
  }
  return [...found.values()];
}

/** Read a file's JSON. Throws an ImportError that says why it is not taken. */
export function readBom(value: unknown): ImportedBom {
  const parsed = Document.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new ImportError(["bomFormat", "specVersion", "components"].includes(String(issue.path[0])) && !issue.message.startsWith("Invalid input") ? issue.message : "This is not a CycloneDX JSON file.");
  }
  const { specVersion, metadata, components, dependencies } = parsed.data;
  const meta = record(metadata);

  // Every component, nested ones too, and what holds each: an application or a library says where an asset is used.
  const all: { raw: Raw; ref: string; holder: string }[] = [];
  const queue = components.map((raw) => ({ raw: record(raw), holder: "", depth: 0 }));
  for (let at = 0; at < queue.length; at++) {
    const { raw, holder, depth } = queue[at]!;
    if (at >= COMPONENTS_MAX) throw new ImportError(`A file can hold ${COMPONENTS_MAX} components.`);
    all.push({ raw, ref: refOf(raw["bom-ref"]), holder });
    const nested = list(raw.components);
    if (nested.length > 0 && depth >= DEPTH_MAX) throw new ImportError(`Its components are nested deeper than ${DEPTH_MAX} levels.`);
    const inside = isAsset(raw) ? holder : titled(raw);
    for (const item of nested) queue.push({ raw: record(item), holder: inside, depth: depth + 1 });
  }
  const assets = all.filter((item) => isAsset(item.raw) && ASSET_TYPES.has(assetTypeOf(item.raw)));
  if (assets.length === 0) throw new ImportError("It holds no cryptographic asset: it is a bill of software, not of cryptography. A CBOM has components of the type cryptographic-asset.");
  if (assets.length > ASSETS_MAX) throw new ImportError(`It holds ${assets.length} cryptographic assets; NerdPoll takes ${ASSETS_MAX} in one file.`);

  const own = new Map<string, string>();
  assets.forEach((item, position) => {
    if (item.ref && !own.has(item.ref)) own.set(item.ref, String(position));
  });
  const holders = new Map<string, string>(all.filter((item) => item.ref && !own.has(item.ref)).map((item) => [item.ref, titled(item.raw)]));
  const known = (values: unknown[]) => [...new Set(values.map((item) => own.get(refOf(item))).filter((item): item is string => item !== undefined))];

  const uses = new Map<string, string[]>();
  const use = (from: string, to: string[]) => uses.set(from, [...new Set([...(uses.get(from) ?? []), ...to.filter((item) => item !== from)])]);
  const heldBy = new Map<string, Set<string>>();
  const hold = (ref: string, by: string) => {
    if (by) heldBy.set(ref, (heldBy.get(ref) ?? new Set()).add(by));
  };

  const built: CbomComponent[] = [];
  const kinds = assets.map((item) => assetTypeOf(item.raw));
  assets.forEach(({ raw, holder }, position) => {
    const ref = String(position);
    const props = record(raw.cryptoProperties);
    const seen = occurrences(raw);
    const evidence = seen.length > 0 ? { evidence: { occurrences: seen } } : {};
    const put = (name: string, cryptoProperties: Raw, properties: CbomComponent["properties"] = []) =>
      built.push({ type: "cryptographic-asset", "bom-ref": ref, name, cryptoProperties, ...(properties.length > 0 ? { properties } : {}), ...evidence });
    hold(ref, holder);
    const kind = kinds[position]!;
    if (kind === "algorithm") {
      const { name, cryptoProperties } = algorithm(raw, props);
      put(name, cryptoProperties);
    } else if (kind === "certificate") {
      const cert = record(props.certificateProperties);
      const related = list(cert.relatedCryptographicAssets).map(record);
      const signature = known([cert.signatureAlgorithmRef, cert.signatureAlgorithm, ...related.filter((item) => item.type === "algorithm").map((item) => item.ref)]);
      const keys = known([cert.subjectPublicKeyRef, cert.subjectPublicKeyAlgorithm, ...related.filter((item) => item.type === "publicKey").map((item) => item.ref)]);
      const subject = line(cert.subjectName, 500);
      const issuer = line(cert.issuerName, 500);
      const fingerprint = sha256(cert.fingerprint) || (list(raw.hashes).map(sha256).find(Boolean) ?? "");
      const extensions = list(cert.certificateExtensions).map(record);
      const authority = extensions.some((item) => item.commonExtensionName === "basicConstraints" && /CA:\s*TRUE/i.test(line(item.commonExtensionValue)));
      const serial = line(cert.serialNumber, 100);
      put(
        line(raw.name) || subject || "Unnamed certificate",
        {
          assetType: "certificate",
          certificateProperties: {
            ...(serial ? { serialNumber: serial } : {}),
            ...(subject ? { subjectName: subject } : {}),
            ...(issuer ? { issuerName: issuer } : {}),
            ...(moment(cert.notValidBefore) ? { notValidBefore: moment(cert.notValidBefore) } : {}),
            ...(moment(cert.notValidAfter) ? { notValidAfter: moment(cert.notValidAfter) } : {}),
            ...(line(cert.certificateFormat, 60) ? { certificateFormat: line(cert.certificateFormat, 60) } : {}),
            ...(fingerprint ? { fingerprint: { alg: "SHA-256", content: fingerprint } } : {}),
          },
        },
        [
          ...(subject && subject === issuer ? [{ name: "nerdpoll:selfSigned", value: "true" }] : []),
          ...(authority ? [{ name: "nerdpoll:certificateAuthority", value: "true" }] : []),
        ],
      );
      // The signature before the key: that order is how the two are told apart where a file names the key's algorithm and no key.
      use(ref, signature);
      use(ref, keys);
      const bare = keys.find((item) => kinds[Number(item)] === "algorithm");
      if (bare !== undefined && !keys.some((item) => kinds[Number(item)] === "related-crypto-material")) {
        const key = `${ref}-key`;
        built.push({ type: "cryptographic-asset", "bom-ref": key, name: `Public key of ${line(raw.name) || subject || "a certificate"}`, cryptoProperties: { assetType: "related-crypto-material", relatedCryptoMaterialProperties: { type: "public-key" } }, ...evidence });
        use(key, [bare]);
        uses.set(ref, [...signature.filter((item) => item !== ref), key]);
      }
    } else if (kind === "related-crypto-material") {
      const material = record(props.relatedCryptoMaterialProperties);
      const type = dashed(material.type) || dashed(material.relatedCryptoMaterialType);
      const size = whole(material.size, 10_000_000);
      const state = dashed(material.state);
      const fingerprint = sha256(material.fingerprint);
      put(line(raw.name) || "Unnamed key", {
        assetType: "related-crypto-material",
        relatedCryptoMaterialProperties: {
          type: MATERIALS.has(type) ? type : "unknown",
          ...(STATES.has(state) ? { state } : {}),
          ...(size !== undefined ? { size } : {}),
          ...(fingerprint ? { fingerprint: { alg: "SHA-256", content: fingerprint } } : {}),
        },
      });
      use(ref, known([material.algorithmRef, ...list(material.relatedCryptographicAssets).map((item) => record(item).ref)]));
    } else {
      const protocol = record(props.protocolProperties);
      const type = dashed(protocol.type);
      const suites = list(protocol.cipherSuites).slice(0, 500).map(record);
      const suiteRefs = suites.map((suite) => known(list(suite.algorithms)));
      put(line(raw.name) || type.toUpperCase() || "Unnamed protocol", {
        assetType: "protocol",
        protocolProperties: {
          type: PROTOCOLS.has(type) ? type : "other",
          ...(line(protocol.version, 40) ? { version: line(protocol.version, 40) } : {}),
          ...(suites.length > 0 ? { cipherSuites: suites.map((suite, i) => ({ name: line(suite.name, 200) || "Unnamed suite", ...(suiteRefs[i]!.length > 0 ? { algorithms: suiteRefs[i] } : {}) })) } : {}),
        },
      });
      use(ref, known([...list(protocol.cryptoRefArray), ...list(protocol.relatedCryptographicAssets).map((item) => record(item).ref)]));
      use(ref, suiteRefs.flat());
    }
  });

  // What else depends on what: between assets as it is, and from the software that uses an asset as where it is.
  for (const item of dependencies.map(record)) {
    const from = refOf(item.ref);
    const to = known([...list(item.dependsOn), ...list(item.provides)]);
    const self = own.get(from);
    if (self !== undefined) use(self, to);
    else for (const ref of to) hold(ref, holders.get(from) ?? "");
  }
  for (const component of built) {
    const by = heldBy.get(component["bom-ref"]);
    if (!component.evidence && by) component.evidence = { occurrences: [...by].slice(0, 1000).map((location) => ({ location })) };
  }

  return {
    specVersion,
    tool: toolOf(meta),
    subject: titled(record(meta.component)),
    madeAt: moment(meta.timestamp),
    components: built,
    dependencies: [...uses].filter(([, to]) => to.length > 0).map(([ref, dependsOn]) => ({ ref, dependsOn })),
  };
}

function assetTypeOf(raw: Raw): string {
  return dashed(record(raw.cryptoProperties).assetType);
}

/** How a file's assets are counted when it is listed. */
export function countAssets(bom: ImportedBom): { total: number; weak: number; vulnerable: number } {
  let weak = 0;
  let vulnerable = 0;
  for (const component of bom.components) {
    if (assetKind(component) !== "algorithm") continue;
    const { quantum } = algorithmTraits(component);
    if (quantum === "weak") weak += 1;
    if (quantum === "vulnerable") vulnerable += 1;
  }
  return { total: bom.components.length, weak, vulnerable };
}
