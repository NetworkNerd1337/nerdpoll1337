/**
 * The crypto inventory as a CycloneDX CBOM (#91, #182, #183): a JSON bill of
 * the cryptography a network uses, written by hand to the published schema
 * (https://cyclonedx.org/docs/1.7/json/), with no package. It is built as
 * CycloneDX 1.7; `cbom16.ts` writes the same bill as 1.6 for older tools.
 *
 * Its components:
 * - one `protocol` per TLS version and per SSH server at each endpoint, with
 *   its cipher suites and the algorithms, certificates, and keys it uses; DTLS
 *   (#93) and QUIC (#332) at `address:port/udp`, and IKEv2 and IKEv1 (#93) as `ike`, IKEv2
 *   with each transform it takes by type (`ikev2TransformTypes`); the cloud
 *   side of each IPsec tunnel whose gateway these networks scanned (#136) as
 *   `ike` too, at `<cloud gateway> <tunnel>`, with how it matches the gateway;
 * - one `certificate` per certificate, by its SHA-256 fingerprint;
 * - one `related-crypto-material` per public key, by the SHA-256 of the key
 *   itself, so one key in two certificates is one component; or an SSH host key;
 * - one `algorithm` per algorithm, however many endpoints use it;
 * - one `device` per polled device that has an endpoint, a tunnel, or a finding.
 * Each asset lists where it was seen in `evidence.occurrences`
 * (`192.0.2.10:443`), and `dependencies` ties a device to its protocols, a
 * protocol to what it uses, and a certificate to its signature, its key, and
 * the certificate that signed it.
 *
 * `vulnerabilities` holds each finding rule that applies and the components it
 * affects. `metadata` says which networks it covers and when their last crypto
 * scan finished, and `compositions` that it is incomplete: a scan sees what
 * answers on the ports it reads, never all of a network's cryptography.
 *
 * bom-refs come from what a thing is (address and port, fingerprint, name), not
 * from NerdPoll's own endpoint numbers, so two CBOMs can be compared.
 *
 * It holds what Crypto inventory shows every user, and no secret: certificates
 * and keys are public by nature, and no private key is ever seen.
 */
import { byName, byNumber } from "./order.js";
import { randomUUID } from "node:crypto";
import {
  cipherFacts,
  groupFacts,
  hostKeyFacts,
  ikeEncrFacts,
  ikeKeFacts,
  ikeMacFacts,
  isSshPseudoAlgorithm,
  macFacts,
  publicKeyFacts,
  rsaTransportFacts,
  signatureFacts,
  sshHostKeyFacts,
  sshKexFacts,
  suiteIdentifiers,
  suiteKeyExchange,
  suiteNameFacts,
  suiteParts,
  type AlgorithmFacts,
} from "./algorithms.js";
import { FINDING_RULES, type CryptoFinding } from "./findings.js";
import type { CryptoStore, PublicCertificate, PublicCryptoEndpoint, PublicHostKey } from "./store.js";
import { helloSuiteByName } from "./tls.js";
import { keId, keName } from "./ike.js";
import type { CloudTunnel } from "./vpn.js";

export const CBOM_SPEC_VERSION = "1.7";

type Property = { name: string; value: string };
type Occurrence = { location: string; additionalContext?: string };

export type CbomComponent = {
  type: "cryptographic-asset" | "device" | "platform" | "application";
  "bom-ref": string;
  name: string;
  version?: string;
  description?: string;
  manufacturer?: { name: string };
  cryptoProperties?: Record<string, unknown>;
  properties?: Property[];
  evidence?: { occurrences: Occurrence[] };
};

export type CbomVulnerability = {
  "bom-ref": string;
  id: string;
  source: { name: string; url: string };
  references?: { id: string; source: { name: string; url: string } }[];
  ratings: { source: { name: string }; severity: string; method: "other" }[];
  description: string;
  detail: string;
  recommendation: string;
  affects: { ref: string }[];
  properties: Property[];
};

export type Cbom = {
  $schema: string;
  bomFormat: "CycloneDX";
  specVersion: string;
  serialNumber: string;
  version: number;
  metadata: {
    timestamp: string;
    lifecycles: { phase: "discovery" }[];
    tools: { components: { type: "application"; name: string; version: string }[] };
    component: CbomComponent;
    properties: Property[];
  };
  components: CbomComponent[];
  dependencies: { ref: string; dependsOn: string[] }[];
  compositions: { aggregate: "incomplete"; assemblies: string[] }[];
  vulnerabilities?: CbomVulnerability[];
};

/** A device as the CBOM names it (#183): what runs the cryptography, which only a tool that polls the devices knows. */
export type CbomDevice = { id: number; name: string; vendor: string; platform: string; model: string; serial: string; osVersion: string; managementIp: string; networkName: string };

/** A network the CBOM covers, and when its last finished crypto scan ended (null: never scanned). */
export type CbomNetwork = { id: number; name: string; scannedAt: string | null };

/** The bom-ref of the bill's subject: the networks it covers. */
const ROOT = "networks";

/** TLS versions as the inventory names them, to CycloneDX's version and a name a person reads. */
const VERSIONS: Record<string, { version: string; label: string }> = {
  "TLSv1.3": { version: "1.3", label: "TLS 1.3" },
  "TLSv1.2": { version: "1.2", label: "TLS 1.2" },
  "TLSv1.1": { version: "1.1", label: "TLS 1.1" },
  TLSv1: { version: "1.0", label: "TLS 1.0" },
  SSLv3: { version: "3.0", label: "SSL 3.0" },
  // DTLS (#93): TLS over UDP; its own version numbers.
  "DTLSv1.3": { version: "1.3", label: "DTLS 1.3" },
  "DTLSv1.2": { version: "1.2", label: "DTLS 1.2" },
  DTLSv1: { version: "1.0", label: "DTLS 1.0" },
};

/** A bom-ref from free text: lower case, with anything but letters, digits, and `.@+-` as `-`. */
function slug(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9.@+-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "unnamed"
  );
}

function hex(fingerprint: string): string {
  return fingerprint.replace(/[^0-9A-Fa-f]/g, "").toLowerCase();
}

class Builder {
  readonly #components = new Map<string, CbomComponent>();
  readonly #occurrences = new Map<string, Map<string, Occurrence>>();
  readonly #depends = new Map<string, Set<string>>();
  readonly #algorithmRefs = new Map<string, string>();

  /** The algorithm's bom-ref, adding it the first time. */
  algorithm(facts: AlgorithmFacts): string {
    const known = this.#algorithmRefs.get(facts.name);
    if (known) return known;
    let ref = `crypto/algorithm/${slug(facts.name)}`;
    for (let n = 2; this.#components.has(ref); n++) ref = `crypto/algorithm/${slug(facts.name)}-${n}`;
    this.#algorithmRefs.set(facts.name, ref);
    const algorithmProperties: Record<string, unknown> = { primitive: facts.primitive };
    if (facts.family) algorithmProperties.algorithmFamily = facts.family;
    if (facts.parameterSetIdentifier) algorithmProperties.parameterSetIdentifier = facts.parameterSetIdentifier;
    if (facts.registryCurve) algorithmProperties.ellipticCurve = facts.registryCurve;
    if (facts.mode) algorithmProperties.mode = facts.mode;
    if (facts.cryptoFunctions.length > 0) algorithmProperties.cryptoFunctions = facts.cryptoFunctions;
    if (facts.classicalSecurityLevel !== undefined) algorithmProperties.classicalSecurityLevel = facts.classicalSecurityLevel;
    if (facts.nistQuantumSecurityLevel !== undefined) algorithmProperties.nistQuantumSecurityLevel = facts.nistQuantumSecurityLevel;
    this.#components.set(ref, {
      type: "cryptographic-asset",
      "bom-ref": ref,
      name: facts.name,
      cryptoProperties: { assetType: "algorithm", algorithmProperties, ...(facts.oid ? { oid: facts.oid } : {}) },
      ...(facts.postQuantum ? { properties: [{ name: "nerdpoll:postQuantum", value: "true" }] } : {}),
    });
    return ref;
  }

  has(ref: string): boolean {
    return this.#components.has(ref);
  }

  add(component: CbomComponent): string {
    this.#components.set(component["bom-ref"], component);
    return component["bom-ref"];
  }

  /** The names of the certificates that hold each public key, to name the key by when all are known. */
  readonly #keyNames = new Map<string, { algorithm: string; names: Set<string>; certificates: number }>();

  /** A certificate's public key, once however many certificates hold it (#183). */
  publicKey(ref: string, algorithm: AlgorithmFacts, holder: string, component: () => CbomComponent): void {
    let key = this.#keyNames.get(ref);
    if (!key) {
      this.#keyNames.set(ref, (key = { algorithm: algorithm.name, names: new Set(), certificates: 0 }));
      this.add(component());
    }
    key.certificates += 1;
    key.names.add(holder);
  }

  #named(component: CbomComponent): CbomComponent {
    const key = this.#keyNames.get(component["bom-ref"]);
    if (!key) return component;
    const [first, ...more] = [...key.names].sort((a, b) => byName(a, b));
    const name = `${key.algorithm} public key of ${first}${more.length ? ` and ${more.length} more` : ""}`;
    return { ...component, name, ...(key.certificates > 1 ? { properties: [...(component.properties ?? []), ...properties([["certificates", key.certificates]])] } : {}) };
  }

  occur(ref: string, location: string, context: string): void {
    let seen = this.#occurrences.get(ref);
    if (!seen) this.#occurrences.set(ref, (seen = new Map()));
    if (!seen.has(location)) seen.set(location, { location, ...(context ? { additionalContext: context } : {}) });
  }

  depend(from: string, ...to: string[]): void {
    let set = this.#depends.get(from);
    if (!set) this.#depends.set(from, (set = new Set()));
    for (const ref of to) if (ref !== from) set.add(ref);
  }

  /** Components in a fixed order: protocols, certificates, keys, algorithms, then devices, each by name. */
  result(): { components: CbomComponent[]; dependencies: Cbom["dependencies"] } {
    const rank = (component: CbomComponent) => ["protocol", "certificate", "related-crypto-material", "algorithm", undefined].indexOf(component.cryptoProperties?.assetType as string | undefined);
    const components = [...this.#components.values()]
      .map((component) => {
        const occurrences = [...(this.#occurrences.get(component["bom-ref"])?.values() ?? [])].sort((a, b) => byNumber(a.location, b.location));
        const named = this.#named(component);
        return occurrences.length > 0 ? { ...named, evidence: { occurrences } } : named;
      })
      .sort((a, b) => rank(a) - rank(b) || byNumber(a.name, b.name) || byName(a["bom-ref"], b["bom-ref"]));
    const dependencies = [...this.#depends.entries()]
      .filter(([, set]) => set.size > 0)
      .map(([ref, set]) => ({ ref, dependsOn: [...set].sort() }))
      .sort((a, b) => byName(a.ref, b.ref));
    return { components, dependencies };
  }
}

function properties(entries: [string, string | number | boolean | null | undefined][]): Property[] {
  return entries.filter(([, value]) => value !== undefined && value !== null && value !== "").map(([name, value]) => ({ name: `nerdpoll:${name}`, value: String(value) }));
}

/** Assets another one is made with or holds, as CycloneDX 1.7 lists them. */
function related(entries: [string, string][]): { type: string; ref: string }[] {
  return entries.map(([type, ref]) => ({ type, ref }));
}

type CertificateRefs = { ref: string; key: string; algorithms: string[] };

function certificate(builder: Builder, cert: PublicCertificate, keyId: string, now: number): CertificateRefs {
  const ref = `crypto/certificate/${hex(cert.fingerprint)}`;
  const keyRef = `crypto/key/${keyId}`;
  const keyFacts = publicKeyFacts(cert.keyType, cert.keyBits, cert.keyCurve);
  const keyAlgorithm = builder.algorithm(keyFacts);
  const signature = builder.algorithm(signatureFacts(cert.signatureAlgorithm));
  const found = { ref, key: keyRef, algorithms: [keyAlgorithm, signature] };
  if (builder.has(ref)) return found;
  builder.publicKey(keyRef, keyFacts, cert.commonName || cert.subject || "a certificate", () => ({
    type: "cryptographic-asset",
    "bom-ref": keyRef,
    name: keyFacts.name,
    cryptoProperties: {
      assetType: "related-crypto-material",
      relatedCryptoMaterialProperties: {
        type: "public-key",
        ...(cert.keyBits ? { size: cert.keyBits } : {}),
        fingerprint: { alg: "SHA-256", content: keyId },
        relatedCryptographicAssets: related([["algorithm", keyAlgorithm]]),
      },
    },
  }));
  builder.depend(keyRef, keyAlgorithm);
  const state = Date.parse(cert.notAfter) < now ? { state: "deactivated", reason: "Expired" } : Date.parse(cert.notBefore) > now ? { state: "pre-activation", reason: "Not valid yet" } : { state: "active" };
  builder.add({
    type: "cryptographic-asset",
    "bom-ref": ref,
    name: cert.commonName || cert.subject || cert.fingerprint,
    cryptoProperties: {
      assetType: "certificate",
      certificateProperties: {
        ...(cert.serial ? { serialNumber: cert.serial } : {}),
        subjectName: cert.subject,
        issuerName: cert.issuer,
        notValidBefore: cert.notBefore,
        notValidAfter: cert.notAfter,
        certificateFormat: "X.509",
        fingerprint: { alg: "SHA-256", content: hex(cert.fingerprint) },
        certificateState: [state],
        certificateExtensions: [
          { commonExtensionName: "basicConstraints", commonExtensionValue: cert.isCa ? "CA:TRUE" : "CA:FALSE" },
          ...(cert.sans.length > 0 ? [{ commonExtensionName: "subjectAlternativeName", commonExtensionValue: cert.sans.join(", ") }] : []),
        ],
        relatedCryptographicAssets: related([["algorithm", signature], ["publicKey", keyRef]]),
      },
    },
    properties: properties([
      ["selfSigned", cert.selfSigned],
      ["certificateAuthority", cert.isCa],
    ]),
  });
  builder.depend(ref, signature, keyRef);
  return found;
}

function hostKey(builder: Builder, key: PublicHostKey): { ref: string; algorithm: string } {
  const ref = `crypto/key/ssh/${slug(key.fingerprint)}`;
  const algorithm = builder.algorithm(hostKeyFacts(key.type, key.bits));
  if (builder.has(ref)) return { ref, algorithm };
  const sha256 = /^SHA256:([A-Za-z0-9+/]{43})=?$/.exec(key.fingerprint);
  builder.add({
    type: "cryptographic-asset",
    "bom-ref": ref,
    name: `${key.type} host key ${key.fingerprint}`,
    cryptoProperties: {
      assetType: "related-crypto-material",
      relatedCryptoMaterialProperties: {
        type: "public-key",
        ...(key.bits ? { size: key.bits } : {}),
        ...(sha256 ? { fingerprint: { alg: "SHA-256", content: Buffer.from(sha256[1]!, "base64").toString("hex") } } : {}),
        relatedCryptographicAssets: related([["algorithm", algorithm]]),
      },
    },
    properties: properties([["sshFingerprint", key.fingerprint]]),
  });
  builder.depend(ref, algorithm);
  return { ref, algorithm };
}

function where(endpoint: PublicCryptoEndpoint): { location: string; context: string } {
  const host = endpoint.address.includes(":") ? `[${endpoint.address}]` : endpoint.address;
  return {
    location: `${host}:${endpoint.port}${endpoint.transport === "udp" ? "/udp" : ""}`,
    context: [endpoint.service, endpoint.networkName, endpoint.device?.name].filter(Boolean).join(", "),
  };
}

function endpointProperties(endpoint: PublicCryptoEndpoint): Property[] {
  return properties([
    ["network", endpoint.networkName],
    ["address", endpoint.address],
    ["port", endpoint.port],
    ["transport", endpoint.transport === "udp" ? "udp" : undefined],
    ["service", endpoint.service],
    ["device", endpoint.device?.name],
    ["firstSeen", endpoint.firstSeenAt],
    ["lastSeen", endpoint.lastSeenAt],
  ]);
}

/** A protocol's bom-ref: the network, the address and port, and the version, which stay when the endpoint is found again. */
function protocolRef(endpoint: PublicCryptoEndpoint, version: string): string {
  return `crypto/protocol/${endpoint.networkId}/${where(endpoint).location}/${version}`;
}

/** A protocol component built from an endpoint, and its version as the inventory names it, for the findings about it. */
type Built = { ref: string; version: string; suites: string[] };

const TLS13 = new Set(["TLSv1.3", "DTLSv1.3"]);

function tls(builder: Builder, endpoint: PublicCryptoEndpoint & { chain: PublicCertificate[] }, keyId: (cert: PublicCertificate) => string, now: number): Built[] {
  const { location, context } = where(endpoint);
  const chain = endpoint.chain.map((cert) => certificate(builder, cert, keyId(cert), now));
  chain.forEach((item, i) => {
    if (i + 1 < chain.length) builder.depend(item.ref, chain[i + 1]!.ref);
    for (const ref of [item.ref, item.key, ...item.algorithms]) builder.occur(ref, location, context);
  });
  const leaf = endpoint.chain[0];
  const chainRefs = [...new Set(chain.map((item) => item.ref))];
  const newest13 = endpoint.tlsVersions.some((version) => TLS13.has(version));
  const isFfdhe = (name: string) => /^ffdhe/i.test(name);
  return endpoint.tlsVersions.map((version) => {
    const known = VERSIONS[version] ?? { version, label: version };
    const is13 = TLS13.has(version);
    const found = endpoint.suites.filter((suite) => suite.version === version);
    const exchanges = found.map((suite) => suiteKeyExchange(suite.standardName));
    // Before TLS 1.3 the suite says how keys are agreed. ML-KEM is only for TLS 1.3, so an older version never has
    // it, whatever else the server takes. A server uses one list of curves for every version; its finite-field
    // groups in TLS 1.3 say nothing of the ones its DHE suites use, so those stay plain DHE.
    const uses = (kex: string) => exchanges.some((item) => item?.kex === kex);
    const curves = endpoint.groups.filter((group) => !group.postQuantum && !isFfdhe(group.name));
    const fields = newest13 ? [] : endpoint.groups.filter((group) => isFfdhe(group.name));
    const groups = is13 ? endpoint.groups : [...(uses("ECDHE") || found.length === 0 ? curves : []), ...(uses("DHE") ? fields : [])];
    const groupRefs = new Map(groups.map((group) => [group.name, builder.algorithm(groupFacts(group.name))]));
    const used = new Set<string>([...chainRefs, ...groupRefs.values()]);
    const suiteExchange = (standardName: string): { algorithms: string[]; groups: string[] } => {
      const item = suiteKeyExchange(standardName);
      if (!item) return { algorithms: [], groups: [...groupRefs.keys()] };
      const algorithms: string[] = [];
      let names: string[] = [];
      if (item.kex === "RSA") algorithms.push(builder.algorithm(rsaTransportFacts(leaf?.keyType === "RSA" ? leaf.keyBits : null)));
      else {
        names = item.kex === "ECDHE" ? curves.map((group) => group.name) : item.kex === "DHE" ? fields.map((group) => group.name) : [];
        if (names.length === 0) algorithms.push(builder.algorithm(suiteNameFacts(item.kex, "key-agree")));
      }
      // Who the server is: by its certificate's key where the suite takes that kind, else by the kind alone.
      const byLeaf = leaf && ((item.auth === "RSA" && leaf.keyType.startsWith("RSA")) || (item.auth === "ECDSA" && leaf.keyType === "EC"));
      if (item.kex !== "RSA" || item.auth !== "RSA") algorithms.push(byLeaf ? chain[0]!.algorithms[0]! : builder.algorithm(suiteNameFacts(item.auth, "signature")));
      return { algorithms, groups: names };
    };
    const cipherSuites = found.map((suite) => {
      const parts = suiteParts(suite.standardName);
      const exchange = suiteExchange(suite.standardName);
      const algorithms = [...new Set([...(parts ? [builder.algorithm(parts.cipher), builder.algorithm(parts.mac)] : []), ...exchange.algorithms])];
      for (const algorithm of algorithms) used.add(algorithm);
      const identifiers = suiteIdentifiers(suite.standardName, helloSuiteByName(suite.name)?.code);
      return {
        name: suite.standardName,
        ...(algorithms.length > 0 ? { algorithms } : {}),
        ...(identifiers.length > 0 ? { identifiers } : {}),
        ...(exchange.groups.length > 0 ? { tlsGroups: exchange.groups } : {}),
      };
    });
    // QUIC carries TLS 1.3 (#332): one component, named by the versions of QUIC.
    const quic = endpoint.quic ? endpoint.quic.filter((name) => name.startsWith("QUICv")).map((name) => name.slice(5)).join(", ") : null;
    const ref = protocolRef(endpoint, quic === null ? slug(version) : "quic");
    for (const algorithm of used) builder.occur(algorithm, location, context);
    builder.add({
      type: "cryptographic-asset",
      "bom-ref": ref,
      name: `${quic === null ? known.label : `QUIC ${quic}`} at ${location}`,
      cryptoProperties: {
        assetType: "protocol",
        protocolProperties: {
          type: quic !== null ? "quic" : version.startsWith("DTLS") ? "dtls" : "tls",
          version: quic ?? known.version,
          ...(cipherSuites.length > 0 ? { cipherSuites } : {}),
          relatedCryptographicAssets: related([
            ...[...groupRefs.values()].map((item): [string, string] => ["algorithm", item]),
            ...chainRefs.map((item): [string, string] => ["certificate", item]),
          ]),
        },
      },
      properties: [
        ...endpointProperties(endpoint),
        ...properties([
          ["starttls", endpoint.starttls?.protocol],
          ["tlsVersion", quic === null ? undefined : known.label],
          ["negotiated", endpoint.negotiated?.version === version ? "true" : undefined],
          ["trusted", endpoint.negotiated || leaf ? endpoint.trusted : undefined],
        ]),
      ],
    });
    builder.occur(ref, location, context);
    builder.depend(ref, ...used);
    return { ref, version, suites: found.map((suite) => suite.standardName) };
  });
}

function ssh(builder: Builder, endpoint: PublicCryptoEndpoint): Built[] {
  const algorithms = endpoint.sshAlgorithms;
  if (!algorithms) return [];
  const { location, context } = where(endpoint);
  const refs = [
    ...algorithms.kex.filter((name) => !isSshPseudoAlgorithm(name)).map((name) => builder.algorithm(sshKexFacts(name))),
    ...algorithms.hostKey.map((name) => builder.algorithm(sshHostKeyFacts(name))),
    ...algorithms.ciphers.map((name) => builder.algorithm(cipherFacts(name))),
    ...algorithms.macs.map((name) => builder.algorithm(macFacts(name, true))),
  ];
  const keys = endpoint.hostKeys.map((key) => hostKey(builder, key));
  const used = [...new Set([...refs, ...keys.map((key) => key.ref)])];
  for (const ref of [...used, ...keys.map((key) => key.algorithm)]) builder.occur(ref, location, context);
  const ref = protocolRef(endpoint, "ssh");
  builder.add({
    type: "cryptographic-asset",
    "bom-ref": ref,
    name: `SSH 2.0 at ${location}`,
    cryptoProperties: {
      assetType: "protocol",
      protocolProperties: { type: "ssh", version: "2.0", relatedCryptographicAssets: [...algorithmAssets([...new Set(refs)]), ...related(keys.map((key): [string, string] => ["publicKey", key.ref]))] },
    },
    properties: [...endpointProperties(endpoint), ...properties([["software", endpoint.sshSoftware], ["legacyAlgorithms", endpoint.sshLegacy.join(", ")]])],
  });
  builder.occur(ref, location, context);
  builder.depend(ref, ...used);
  return [{ ref, version: "ssh", suites: [] }];
}

/** An IKE endpoint (#93): IKEv2 with each transform it takes by type, and IKEv1 with what it chose. */
function ike(builder: Builder, endpoint: PublicCryptoEndpoint): Built[] {
  const found = endpoint.ike;
  if (!found) return [];
  const built: Built[] = [];
  const { location, context } = where(endpoint);
  const refs = (names: string[], read: (name: string) => AlgorithmFacts) => [...new Set(names.filter(Boolean).map((name) => builder.algorithm(read(name))))];
  if (found.versions.includes("IKEv2") && found.chosen) {
    const names = (list: string[]) => [...new Set(list.filter(Boolean))];
    const types = {
      encr: names(found.accepted.encr).map((name) => {
        const bits = /-(128|192|256)$/.exec(name)?.[1];
        return { name, ...(bits ? { keyLength: Number(bits) } : {}), algorithm: builder.algorithm(ikeEncrFacts(name)) };
      }),
      prf: names(found.accepted.prf).map((name) => ({ name, algorithm: builder.algorithm(ikeMacFacts(name)) })),
      integ: names(found.accepted.integ).map((name) => ({ name, algorithm: builder.algorithm(ikeMacFacts(name)) })),
      // Additional key exchanges (RFC 9370) are key exchange methods too.
      ke: names([...found.accepted.ke, ...found.accepted.addke]).map((name) => {
        const group = keId(name);
        return { ...(group !== null ? { group } : {}), algorithm: builder.algorithm(ikeKeFacts(name)) };
      }),
    };
    const used = [...new Set(Object.values(types).flatMap((list) => list.map((item) => item.algorithm)))];
    for (const ref of used) builder.occur(ref, location, context);
    const ref = protocolRef(endpoint, "ikev2");
    const chosen = [found.chosen.encr, found.chosen.prf, found.chosen.integ, found.chosen.ke, ...found.chosen.addke].filter(Boolean).join(", ");
    builder.add({
      type: "cryptographic-asset",
      "bom-ref": ref,
      name: `IKEv2 at ${location}`,
      cryptoProperties: {
        assetType: "protocol",
        protocolProperties: {
          type: "ike",
          version: "2",
          ikev2TransformTypes: Object.fromEntries(Object.entries(types).filter(([, list]) => list.length > 0)),
          relatedCryptographicAssets: algorithmAssets(used),
        },
      },
      properties: [
        ...endpointProperties(endpoint),
        ...properties([
          ["chosen", chosen],
          ["natTraversal", found.natT],
          ["eachTransformAsked", found.enumerated],
          ["postQuantum", found.postQuantum],
        ]),
      ],
    });
    builder.occur(ref, location, context);
    builder.depend(ref, ...used);
    built.push({ ref, version: "ikev2", suites: [] });
  }
  const v1 = [found.v1?.chosen, found.v1?.weak].filter((item) => !!item);
  if (found.versions.includes("IKEv1") && v1.length > 0) {
    const used = [
      ...new Set([
        ...refs(v1.map((item) => item.encr), ikeEncrFacts),
        ...refs(v1.map((item) => item.hash), ikeMacFacts),
        ...refs(v1.map((item) => item.group), ikeKeFacts),
      ]),
    ];
    for (const ref of used) builder.occur(ref, location, context);
    const ref = protocolRef(endpoint, "ikev1");
    const text = (item: { encr: string; hash: string; auth: string; group: string }) => `${item.encr}, ${item.hash}, ${item.group}, ${item.auth}`;
    builder.add({
      type: "cryptographic-asset",
      "bom-ref": ref,
      name: `IKEv1 at ${location}`,
      cryptoProperties: { assetType: "protocol", protocolProperties: { type: "ike", version: "1", relatedCryptographicAssets: algorithmAssets(used) } },
      properties: [
        ...endpointProperties(endpoint),
        ...properties([
          ["chosen", found.v1?.chosen ? text(found.v1.chosen) : undefined],
          ["weakestTaken", found.v1?.weak ? text(found.v1.weak) : undefined],
        ]),
      ],
    });
    builder.occur(ref, location, context);
    builder.depend(ref, ...used);
    built.push({ ref, version: "ikev1", suites: [] });
  }
  return built;
}

function algorithmAssets(refs: string[]): { type: string; ref: string }[] {
  return related(refs.map((ref): [string, string] => ["algorithm", ref]));
}

/** The cloud side of an IPsec tunnel (#136): what it asks for in IKE, and how that matches the gateway's endpoint. */
function cloudTunnel(builder: Builder, tunnel: CloudTunnel): string {
  const location = `${tunnel.device.name} ${tunnel.interface}`;
  const context = [`${tunnel.device.provider.toUpperCase()} tunnel to ${tunnel.peerAddress}`, tunnel.networkName].join(", ");
  const used = [
    ...new Set([
      ...tunnel.policy.encryption.map((name) => builder.algorithm(ikeEncrFacts(name))),
      ...tunnel.policy.integrity.map((name) => builder.algorithm(ikeMacFacts(name))),
      ...[...tunnel.policy.groups, ...tunnel.policy.addke].map((id) => builder.algorithm(ikeKeFacts(keName(id)))),
    ]),
  ];
  for (const ref of used) builder.occur(ref, location, context);
  const ref = tunnelRef(tunnel.device.id, tunnel.interface);
  const common = tunnel.common
    ? `${tunnel.common.version}: ${[...tunnel.common.encryption, ...tunnel.common.integrity, ...tunnel.common.groups.map(keName)].join(", ")}`
    : undefined;
  builder.add({
    type: "cryptographic-asset",
    "bom-ref": ref,
    name: `IKE at ${location} (cloud side)`,
    cryptoProperties: { assetType: "protocol", protocolProperties: { type: "ike", version: tunnel.policy.versions.includes("IKEv2") ? "2" : "1", relatedCryptographicAssets: algorithmAssets(used) } },
    properties: properties([
      ["provider", tunnel.device.provider],
      ["network", tunnel.networkName],
      ["tunnel", tunnel.interface],
      ["peerAddress", tunnel.peerAddress],
      ["ikeVersions", tunnel.policy.versions.join(", ")],
      ["policy", tunnel.policy.source === "default" ? "provider defaults" : "configured"],
      ["gatewayEndpoint", tunnel.gateway ? `${tunnel.gateway.address}:${tunnel.gateway.port}/udp` : undefined],
      ["match", tunnel.status === "matched" ? (tunnel.common ? "common proposal" : "no common proposal") : tunnel.status === "silent" ? "gateway did not answer IKE" : "gateway not scanned"],
      ["commonProposal", common],
      ["findings", tunnel.findings.map((finding) => `${finding.rule}: ${finding.detail}`).join("; ")],
    ]),
  });
  builder.occur(ref, location, context);
  builder.depend(ref, ...used);
  return ref;
}

function tunnelRef(deviceId: number, name: string): string {
  return `crypto/tunnel/${deviceId}/${encodeURIComponent(name)}`;
}

function deviceRef(id: number): string {
  return `device/${id}`;
}

function device(builder: Builder, item: CbomDevice): string {
  const ref = deviceRef(item.id);
  return builder.has(ref) ? ref : builder.add(deviceComponent(item));
}

export function deviceComponent(item: CbomDevice): CbomComponent {
  return {
    type: "device",
    "bom-ref": deviceRef(item.id),
    ...(item.vendor ? { manufacturer: { name: item.vendor } } : {}),
    name: item.name,
    ...(item.osVersion ? { version: item.osVersion } : {}),
    ...(item.vendor || item.model || item.platform ? { description: [[item.vendor, item.model].filter(Boolean).join(" "), [item.platform, item.osVersion].filter(Boolean).join(" ")].filter(Boolean).join(", ") } : {}),
    properties: properties([
      ["network", item.networkName],
      ["address", item.managementIp],
      ["model", item.model],
      ["serialNumber", item.serial],
      ["platform", item.platform],
    ]),
  };
}

/** Rules about versions, to the versions they are about; every other rule about an endpoint is told apart by suite or protocol. */
const RULE_VERSIONS: Record<string, string[]> = {
  "tls-ssl3": ["SSLv3"],
  "tls-legacy-version": ["TLSv1", "TLSv1.1", "DTLSv1"],
  "ike-v1": ["ikev1"],
  "ike-v1-only": ["ikev1"],
};
const RULE_SUITES: Record<string, RegExp> = {
  "tls-null": /_WITH_NULL_/,
  "tls-export": /_EXPORT/,
  "tls-des": /_WITH_DES_|_DES40_/,
  "tls-rc4": /_RC4_/,
  "tls-3des": /_3DES_/,
};

/** The protocol components a finding about an endpoint is about. */
function affectedProtocols(rule: string, built: Built[]): string[] {
  const versions = RULE_VERSIONS[rule];
  const suite = RULE_SUITES[rule];
  const family = rule.startsWith("ssh-") ? /^ssh$/ : rule.startsWith("ike-") ? /^ikev/ : /TLS|SSL/;
  return built
    .filter((item) => (versions ? versions.includes(item.version) : family.test(item.version) && (!suite || item.suites.some((name) => suite.test(name)))))
    .map((item) => item.ref);
}

/** The findings as CycloneDX vulnerabilities (#183): each rule that applies once, with the components it affects and what was seen at each. */
function vulnerabilities(builder: Builder, findings: CryptoFinding[], byEndpoint: Map<number, Built[]>): CbomVulnerability[] {
  const out: CbomVulnerability[] = [];
  for (const rule of FINDING_RULES) {
    const mine = findings.filter((finding) => finding.rule === rule.id);
    const affects = new Set<string>();
    const seen: string[] = [];
    for (const finding of mine) {
      const target = finding.target;
      const refs =
        target.kind === "certificate"
          ? [`crypto/certificate/${hex(target.fingerprint)}`]
          : target.kind === "tunnel"
            ? [tunnelRef(target.deviceId, target.interface)]
            : target.kind === "endpoint"
              ? affectedProtocols(rule.id, byEndpoint.get(target.endpointId) ?? [])
              : [];
      // A port that answers only in plain text, and SNMP, are no protocol here: the device is what is affected.
      const present = refs.filter((ref) => builder.has(ref));
      if (present.length === 0 && finding.device && builder.has(deviceRef(finding.device.id))) present.push(deviceRef(finding.device.id));
      for (const ref of present) affects.add(ref);
      if (present.length > 0 || target.kind === "endpoint") seen.push(`${finding.label}: ${finding.detail}`);
    }
    if (seen.length === 0) continue;
    const cves = [...rule.source.matchAll(/CVE-\d{4}-\d+/g)].map(([id]) => ({ id, source: { name: "NVD", url: `https://nvd.nist.gov/vuln/detail/${id}` } }));
    out.push({
      "bom-ref": `finding/${rule.id}`,
      id: rule.id,
      source: { name: "NerdPoll1337", url: "https://github.com/NetworkNerd1337/nerdpoll1337/blob/main/docs/crypto.md#finding-rules" },
      ...(cves.length > 0 ? { references: cves } : {}),
      ratings: [{ source: { name: "NerdPoll1337" }, severity: rule.severity, method: "other" }],
      description: rule.title,
      detail: rule.why,
      recommendation: rule.fix,
      affects: [...affects].sort().map((ref) => ({ ref })),
      properties: [{ name: "nerdpoll:basis", value: rule.source }, ...seen.map((value) => ({ name: "nerdpoll:seen", value }))],
    });
  }
  return out;
}

export type CbomOptions = {
  /** Only what the devices of this site have (#262). */
  site?: string;
  version: string;
  now?: Date;
  tunnels?: CloudTunnel[];
  /** The networks' polled devices; only those with an endpoint, a tunnel, or a finding are listed. */
  devices?: CbomDevice[];
  findings?: CryptoFinding[];
};

/** The CBOM of these networks: every TLS, DTLS, QUIC, SSH, and IKE endpoint their crypto scans found, the cloud tunnels to their gateways, the devices that run them, and what is wrong. */
export function buildCbom(store: CryptoStore, networks: CbomNetwork[], options: CbomOptions): Cbom {
  const builder = new Builder();
  const now = options.now ?? new Date();
  const devices = new Map((options.devices ?? []).map((item) => [item.id, item]));
  const findings = options.findings ?? [];
  const keyIds = store.publicKeyIds();
  const byEndpoint = new Map<number, Built[]>();
  const certificates = new Map<number, PublicCertificate>();
  let endpoints = 0;
  const run = (deviceId: number | undefined, refs: string[]) => {
    const known = deviceId === undefined ? undefined : devices.get(deviceId);
    const owner = known ? device(builder, known) : ROOT;
    if (known) builder.depend(ROOT, owner);
    builder.depend(owner, ...refs);
  };
  for (const network of networks) {
    for (const item of store.endpoints({ networkId: network.id, site: options.site }, 0, 1_000_000).items) {
      const built: Built[] = [];
      if (item.tls && item.tlsVersions.length > 0) {
        built.push(...tls(builder, { ...item, chain: store.chain(item.id, certificates) }, (cert) => keyIds(cert.id) ?? hex(cert.fingerprint), now.getTime()));
      }
      if (item.ssh) built.push(...ssh(builder, item));
      if (item.ike) built.push(...ike(builder, item));
      if (built.length === 0) continue;
      endpoints += 1;
      byEndpoint.set(item.id, built);
      run(item.device?.id, built.map((entry) => entry.ref));
    }
  }
  const ids = new Set(networks.map((network) => network.id));
  for (const tunnel of options.tunnels ?? []) if (tunnel.gateway && ids.has(tunnel.gateway.networkId)) run(tunnel.device.id, [cloudTunnel(builder, tunnel)]);
  // A device whose only entry is a finding: SNMP without encryption, or a service that answers in plain text.
  for (const finding of findings) if (finding.device && devices.has(finding.device.id) && (finding.target.kind === "device" || finding.target.kind === "endpoint")) run(finding.device.id, []);
  const found = vulnerabilities(builder, findings, byEndpoint);
  const { components, dependencies } = builder.result();
  const scanned = networks.filter((network) => network.scannedAt);
  return {
    $schema: "http://cyclonedx.org/schema/bom-1.7.schema.json",
    bomFormat: "CycloneDX",
    specVersion: CBOM_SPEC_VERSION,
    serialNumber: `urn:uuid:${randomUUID()}`,
    version: 1,
    metadata: {
      timestamp: now.toISOString(),
      lifecycles: [{ phase: "discovery" }],
      tools: { components: [{ type: "application", name: "NerdPoll1337", version: options.version }] },
      component: {
        type: "platform",
        "bom-ref": ROOT,
        name: networks.length === 1 ? networks[0]!.name : `${networks.length} networks`,
        description: "The cryptography NerdPoll1337 saw on the network",
      },
      properties: [
        ...properties([
          ["networks", scanned.map((network) => network.name).join("; ")],
          ["networksNotScanned", networks.filter((network) => !network.scannedAt).map((network) => network.name).join("; ")],
          ["site", options.site ?? ""],
          ["endpoints", endpoints],
        ]),
        ...scanned.flatMap((network) => properties([["lastCryptoScan", `${network.name}: ${network.scannedAt}`]])),
      ],
    },
    components,
    dependencies,
    compositions: [{ aggregate: "incomplete", assemblies: [ROOT] }],
    ...(found.length > 0 ? { vulnerabilities: found } : {}),
  };
}
