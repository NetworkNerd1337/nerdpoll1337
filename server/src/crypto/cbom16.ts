import type { Cbom, CbomComponent } from "./cbom.js";

/**
 * A CBOM as CycloneDX 1.6 (#182), for tools that do not read 1.7 yet. 1.6 has
 * no algorithm family, curve registry, DTLS or QUIC type, or certificate serial number,
 * fingerprint, state, and extensions: what has a place in 1.6 goes there, and
 * the rest becomes a `nerdpoll:` property, so nothing 1.7 says is lost.
 */

type Json = Record<string, unknown>;
type Asset = { type: string; ref: string };

/** Curves in 1.6 are free text; these are the names NerdPoll's 1.6 CBOMs have always used. */
const CURVES: Record<string, string> = {
  "nist/P-192": "secp192r1",
  "nist/P-224": "secp224r1",
  "nist/P-256": "secp256r1",
  "nist/P-384": "secp384r1",
  "nist/P-521": "secp521r1",
  "other/Curve25519": "curve25519",
  "other/Curve448": "curve448",
  "other/Ed25519": "edwards25519",
  "other/Ed448": "edwards448",
};

export function toCycloneDx16(bom: Cbom): Cbom {
  return { ...bom, $schema: "http://cyclonedx.org/schema/bom-1.6.schema.json", specVersion: "1.6", components: bom.components.map(component16) };
}

function component16(component: CbomComponent): CbomComponent {
  const crypto = component.cryptoProperties;
  if (!crypto) return component;
  const extra: [string, unknown][] = [];
  const out: Json = { ...crypto };
  if (crypto.algorithmProperties) {
    const { algorithmFamily, ellipticCurve, ...rest } = crypto.algorithmProperties as Json;
    if (algorithmFamily) extra.push(["algorithmFamily", algorithmFamily]);
    out.algorithmProperties = { ...rest, ...(ellipticCurve ? { curve: CURVES[ellipticCurve as string] ?? String(ellipticCurve).replace(/^.*\//, "") } : {}) };
  }
  if (crypto.certificateProperties) {
    const { serialNumber, fingerprint, certificateState, certificateExtensions, relatedCryptographicAssets, ...rest } = crypto.certificateProperties as Json;
    const assets = (relatedCryptographicAssets ?? []) as Asset[];
    const names = ((certificateExtensions ?? []) as { commonExtensionName: string; commonExtensionValue: string }[]).find((item) => item.commonExtensionName === "subjectAlternativeName");
    // An imported certificate (#189) has only what its file said.
    const signature = assets.find((item) => item.type === "algorithm");
    const key = assets.find((item) => item.type === "publicKey");
    extra.push(["serialNumber", serialNumber], ["fingerprintSha256", (fingerprint as { content: string } | undefined)?.content]);
    extra.push(["subjectAlternativeNames", names?.commonExtensionValue], ["state", (certificateState as { state: string }[] | undefined)?.[0]?.state]);
    out.certificateProperties = { ...rest, ...(signature ? { signatureAlgorithmRef: signature.ref } : {}), ...(key ? { subjectPublicKeyRef: key.ref } : {}) };
  }
  if (crypto.relatedCryptoMaterialProperties) {
    const { fingerprint, relatedCryptographicAssets, ...rest } = crypto.relatedCryptoMaterialProperties as Json;
    if (fingerprint) extra.push(["fingerprintSha256", (fingerprint as { content: string }).content]);
    const algorithm = ((relatedCryptographicAssets ?? []) as Asset[]).find((item) => item.type === "algorithm");
    out.relatedCryptoMaterialProperties = { ...rest, ...(algorithm ? { algorithmRef: algorithm.ref } : {}) };
  }
  if (crypto.protocolProperties) {
    const { type, cipherSuites, ikev2TransformTypes, relatedCryptographicAssets, ...rest } = crypto.protocolProperties as Json;
    if (type === "dtls" || type === "quic") extra.push(["protocol", type]);
    if (type === "quic") extra.push(["quicVersion", rest.version]);
    out.protocolProperties = {
      type: type === "dtls" || type === "quic" ? "tls" : type,
      ...rest,
      // QUIC is TLS 1.3 here, so the version is TLS's.
      ...(type === "quic" ? { version: "1.3" } : {}),
      ...(cipherSuites ? { cipherSuites: (cipherSuites as Json[]).map(({ tlsGroups: _groups, ...suite }) => suite) } : {}),
      // Two transforms can be one algorithm (AES-GCM with a 12 and a 16-byte tag): 1.6 lists algorithms, each once.
      ...(ikev2TransformTypes
        ? { ikev2TransformTypes: Object.fromEntries(Object.entries(ikev2TransformTypes as Record<string, { algorithm: string }[]>).map(([kind, list]) => [kind, [...new Set(list.map((item) => item.algorithm))]])) }
        : {}),
      cryptoRefArray: ((relatedCryptographicAssets ?? []) as Asset[]).map((item) => item.ref),
    };
  }
  const added = extra.filter(([, value]) => value !== undefined && value !== "").map(([name, value]) => ({ name: `nerdpoll:${name}`, value: String(value) }));
  return { ...component, cryptoProperties: out, ...(added.length > 0 || component.properties ? { properties: [...(component.properties ?? []), ...added] } : {}) };
}
