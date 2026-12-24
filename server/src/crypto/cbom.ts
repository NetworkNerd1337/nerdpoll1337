/**
 * The crypto inventory as a CycloneDX 1.6 CBOM (#91): a JSON bill of the
 * cryptography a network uses, written by hand to the published schema
 * (https://cyclonedx.org/docs/1.6/json/), with no package.
 *
 * Every entry is a `cryptographic-asset` component:
 * - one `protocol` per TLS version and per SSH server at each endpoint, with
 *   its cipher suites and the algorithms, certificates, and keys it uses; DTLS
 *   (#93) as TLS at `address:port/udp`, and IKEv2 and IKEv1 (#93) as `ike`, IKEv2
 *   with each transform it takes by type (`ikev2TransformTypes`); the cloud
 *   side of each IPsec tunnel whose gateway these networks scanned (#136) as
 *   `ike` too, at `<cloud gateway> <tunnel>`, with how it matches the gateway;
 * - one `algorithm` per algorithm, however many endpoints use it;
 * - one `certificate` per certificate, by its SHA-256 fingerprint;
 * - one `related-crypto-material` per public key: a certificate's, or an SSH host key.
 * Each lists where it was seen in `evidence.occurrences` (`192.0.2.10:443`),
 * and `dependencies` ties a protocol to what it uses, and a certificate to its
 * signature, its key, and the certificate that signed it.
 *
 * It holds what Crypto inventory shows every user, and no secret: certificates
 * and keys are public by nature, and no private key is ever seen.
 */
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
  signatureFacts,
  sshHostKeyFacts,
  sshKexFacts,
  suiteIdentifiers,
  suiteParts,
  type AlgorithmFacts,
} from "./algorithms.js";
import type { CryptoStore, PublicCertificate, PublicCryptoEndpoint, PublicHostKey } from "./store.js";
import { helloSuiteByName } from "./tls.js";
import { keName } from "./ike.js";
import type { CloudTunnel } from "./vpn.js";

export const CBOM_SPEC_VERSION = "1.6";

type Property = { name: string; value: string };
type Occurrence = { location: string; additionalContext?: string };

export type CbomComponent = {
  type: "cryptographic-asset";
  "bom-ref": string;
  name: string;
  cryptoProperties: Record<string, unknown>;
  properties?: Property[];
  evidence?: { occurrences: Occurrence[] };
};

export type Cbom = {
  $schema: string;
  bomFormat: "CycloneDX";
  specVersion: string;
  serialNumber: string;
  version: number;
  metadata: {
    timestamp: string;
    tools: { components: { type: "application"; name: string; version: string }[] };
    properties: Property[];
  };
  components: CbomComponent[];
  dependencies: { ref: string; dependsOn: string[] }[];
};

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
    if (facts.parameterSetIdentifier) algorithmProperties.parameterSetIdentifier = facts.parameterSetIdentifier;
    if (facts.curve) algorithmProperties.curve = facts.curve;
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

  /** Components in a fixed order: protocols, certificates, keys, then algorithms, each by name. */
  result(): { components: CbomComponent[]; dependencies: Cbom["dependencies"] } {
    const rank = (component: CbomComponent) => ["protocol", "certificate", "related-crypto-material", "algorithm"].indexOf(component.cryptoProperties.assetType as string);
    const components = [...this.#components.values()]
      .map((component) => {
        const occurrences = [...(this.#occurrences.get(component["bom-ref"])?.values() ?? [])].sort((a, b) => a.location.localeCompare(b.location, undefined, { numeric: true }));
        return occurrences.length > 0 ? { ...component, evidence: { occurrences } } : component;
      })
      .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { numeric: true }) || a["bom-ref"].localeCompare(b["bom-ref"]));
    const dependencies = [...this.#depends.entries()]
      .filter(([, set]) => set.size > 0)
      .map(([ref, set]) => ({ ref, dependsOn: [...set].sort() }))
      .sort((a, b) => a.ref.localeCompare(b.ref));
    return { components, dependencies };
  }
}

function properties(entries: [string, string | number | boolean | null | undefined][]): Property[] {
  return entries.filter(([, value]) => value !== undefined && value !== null && value !== "").map(([name, value]) => ({ name: `nerdpoll:${name}`, value: String(value) }));
}

function certificate(builder: Builder, cert: PublicCertificate): string {
  const ref = `crypto/certificate/${hex(cert.fingerprint)}`;
  if (builder.has(ref)) return ref;
  const keyFacts = publicKeyFacts(cert.keyType, cert.keyBits, cert.keyCurve);
  const keyAlgorithm = builder.algorithm(keyFacts);
  const signature = builder.algorithm(signatureFacts(cert.signatureAlgorithm));
  const keyRef = builder.add({
    type: "cryptographic-asset",
    "bom-ref": `crypto/key/${hex(cert.fingerprint)}`,
    name: `${keyFacts.name} public key of ${cert.commonName || cert.subject || "a certificate"}`,
    cryptoProperties: {
      assetType: "related-crypto-material",
      relatedCryptoMaterialProperties: { type: "public-key", algorithmRef: keyAlgorithm, ...(cert.keyBits ? { size: cert.keyBits } : {}) },
    },
  });
  builder.depend(keyRef, keyAlgorithm);
  builder.add({
    type: "cryptographic-asset",
    "bom-ref": ref,
    name: cert.commonName || cert.subject || cert.fingerprint,
    cryptoProperties: {
      assetType: "certificate",
      certificateProperties: {
        subjectName: cert.subject,
        issuerName: cert.issuer,
        notValidBefore: cert.notBefore,
        notValidAfter: cert.notAfter,
        signatureAlgorithmRef: signature,
        subjectPublicKeyRef: keyRef,
        certificateFormat: "X.509",
      },
    },
    properties: properties([
      ["fingerprintSha256", cert.fingerprint],
      ["serialNumber", cert.serial],
      ["subjectAlternativeNames", cert.sans.join(", ")],
      ["selfSigned", cert.selfSigned],
      ["certificateAuthority", cert.isCa],
    ]),
  });
  builder.depend(ref, signature, keyRef);
  return ref;
}

function hostKey(builder: Builder, key: PublicHostKey): string {
  const ref = `crypto/key/ssh/${slug(key.fingerprint)}`;
  if (builder.has(ref)) return ref;
  const facts = hostKeyFacts(key.type, key.bits);
  const algorithm = builder.algorithm(facts);
  builder.add({
    type: "cryptographic-asset",
    "bom-ref": ref,
    name: `${key.type} host key ${key.fingerprint}`,
    cryptoProperties: {
      assetType: "related-crypto-material",
      relatedCryptoMaterialProperties: { type: "public-key", algorithmRef: algorithm, ...(key.bits ? { size: key.bits } : {}) },
    },
    properties: properties([["fingerprintSha256", key.fingerprint]]),
  });
  builder.depend(ref, algorithm);
  return ref;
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
  ]);
}

function tls(builder: Builder, endpoint: PublicCryptoEndpoint & { chain: PublicCertificate[] }): void {
  const { location, context } = where(endpoint);
  const chain = endpoint.chain.map((cert) => certificate(builder, cert));
  endpoint.chain.forEach((_, i) => {
    if (i + 1 < chain.length) builder.depend(chain[i]!, chain[i + 1]!);
  });
  for (const ref of chain) builder.occur(ref, location, context);
  for (const cert of endpoint.chain) builder.occur(`crypto/key/${hex(cert.fingerprint)}`, location, context);
  const groups = endpoint.groups.map((group) => builder.algorithm(groupFacts(group.name)));
  for (const version of endpoint.tlsVersions) {
    const known = VERSIONS[version] ?? { version, label: version };
    const ref = `crypto/protocol/${endpoint.id}/${slug(version)}`;
    const used = new Set<string>(chain);
    const cipherSuites = endpoint.suites
      .filter((suite) => suite.version === version)
      .map((suite) => {
        const parts = suiteParts(suite.standardName);
        const algorithms = parts ? [builder.algorithm(parts.cipher), builder.algorithm(parts.mac)] : [];
        for (const algorithm of algorithms) used.add(algorithm);
        const identifiers = suiteIdentifiers(suite.standardName, helloSuiteByName(suite.name)?.code);
        return { name: suite.standardName, ...(algorithms.length > 0 ? { algorithms } : {}), ...(identifiers.length > 0 ? { identifiers } : {}) };
      });
    // Key exchange groups are offered in TLS 1.3 and in TLS 1.2's ECDHE and DHE, and in the DTLS versions built on them.
    const versionGroups = ["TLSv1.3", "TLSv1.2", "DTLSv1.3", "DTLSv1.2"].includes(version) ? groups : [];
    for (const group of versionGroups) used.add(group);
    for (const algorithm of used) builder.occur(algorithm, location, context);
    builder.add({
      type: "cryptographic-asset",
      "bom-ref": ref,
      name: `${known.label} at ${location}`,
      cryptoProperties: {
        assetType: "protocol",
        protocolProperties: { type: "tls", version: known.version, ...(cipherSuites.length > 0 ? { cipherSuites } : {}), cryptoRefArray: [...versionGroups, ...chain] },
      },
      properties: [
        ...endpointProperties(endpoint),
        ...properties([
          ["starttls", endpoint.starttls?.protocol],
          ["negotiated", endpoint.negotiated?.version === version ? "true" : undefined],
          ["trusted", endpoint.negotiated ? endpoint.trusted : undefined],
        ]),
      ],
    });
    builder.occur(ref, location, context);
    builder.depend(ref, ...used);
  }
}

function ssh(builder: Builder, endpoint: PublicCryptoEndpoint): void {
  const algorithms = endpoint.sshAlgorithms;
  if (!algorithms) return;
  const { location, context } = where(endpoint);
  const refs = [
    ...algorithms.kex.filter((name) => !isSshPseudoAlgorithm(name)).map((name) => builder.algorithm(sshKexFacts(name))),
    ...algorithms.hostKey.map((name) => builder.algorithm(sshHostKeyFacts(name))),
    ...algorithms.ciphers.map((name) => builder.algorithm(cipherFacts(name))),
    ...algorithms.macs.map((name) => builder.algorithm(macFacts(name, true))),
  ];
  const keys = endpoint.hostKeys.map((key) => hostKey(builder, key));
  const used = [...new Set([...refs, ...keys])];
  for (const ref of used) builder.occur(ref, location, context);
  const ref = `crypto/protocol/${endpoint.id}/ssh`;
  builder.add({
    type: "cryptographic-asset",
    "bom-ref": ref,
    name: `SSH 2.0 at ${location}`,
    cryptoProperties: { assetType: "protocol", protocolProperties: { type: "ssh", version: "2.0", cryptoRefArray: used } },
    properties: [...endpointProperties(endpoint), ...properties([["software", endpoint.sshSoftware], ["legacyAlgorithms", endpoint.sshLegacy.join(", ")]])],
  });
  builder.occur(ref, location, context);
  builder.depend(ref, ...used);
}

/** An IKE endpoint (#93): IKEv2 with each transform it takes by type, and IKEv1 with what it chose. */
function ike(builder: Builder, endpoint: PublicCryptoEndpoint): void {
  const found = endpoint.ike;
  if (!found) return;
  const { location, context } = where(endpoint);
  const refs = (names: string[], read: (name: string) => AlgorithmFacts) => [...new Set(names.filter(Boolean).map((name) => builder.algorithm(read(name))))];
  if (found.versions.includes("IKEv2") && found.chosen) {
    const types = {
      encr: refs(found.accepted.encr, ikeEncrFacts),
      prf: refs(found.accepted.prf, ikeMacFacts),
      integ: refs(found.accepted.integ, ikeMacFacts),
      // Additional key exchanges (RFC 9370) are key exchange methods too.
      ke: refs([...found.accepted.ke, ...found.accepted.addke], ikeKeFacts),
    };
    const used = [...new Set([...types.encr, ...types.prf, ...types.integ, ...types.ke])];
    for (const ref of used) builder.occur(ref, location, context);
    const ref = `crypto/protocol/${endpoint.id}/ikev2`;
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
          cryptoRefArray: used,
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
    const ref = `crypto/protocol/${endpoint.id}/ikev1`;
    const text = (item: { encr: string; hash: string; auth: string; group: string }) => `${item.encr}, ${item.hash}, ${item.group}, ${item.auth}`;
    builder.add({
      type: "cryptographic-asset",
      "bom-ref": ref,
      name: `IKEv1 at ${location}`,
      cryptoProperties: { assetType: "protocol", protocolProperties: { type: "ike", version: "1", cryptoRefArray: used } },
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
  }
}

/** The cloud side of an IPsec tunnel (#136): what it asks for in IKE, and how that matches the gateway's endpoint. */
function cloudTunnel(builder: Builder, tunnel: CloudTunnel): void {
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
  const ref = `crypto/tunnel/${tunnel.device.id}/${encodeURIComponent(tunnel.interface)}`;
  const common = tunnel.common
    ? `${tunnel.common.version}: ${[...tunnel.common.encryption, ...tunnel.common.integrity, ...tunnel.common.groups.map(keName)].join(", ")}`
    : undefined;
  builder.add({
    type: "cryptographic-asset",
    "bom-ref": ref,
    name: `IKE at ${location} (cloud side)`,
    cryptoProperties: { assetType: "protocol", protocolProperties: { type: "ike", version: tunnel.policy.versions.includes("IKEv2") ? "2" : "1", cryptoRefArray: used } },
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
}

/** The CBOM of these networks: every TLS, DTLS, SSH, and IKE endpoint their crypto scans found, and the cloud tunnels to their gateways. */
export function buildCbom(store: CryptoStore, networks: { id: number; name: string }[], options: { version: string; now?: Date; tunnels?: CloudTunnel[] }): Cbom {
  const builder = new Builder();
  let endpoints = 0;
  for (const network of networks) {
    for (const item of store.endpoints({ networkId: network.id }, 0, 1_000_000).items) {
      if (item.tls && item.tlsVersions.length > 0) {
        const full = store.endpoint(item.id);
        if (full) tls(builder, full);
      }
      if (item.ssh) ssh(builder, item);
      if (item.ike) ike(builder, item);
      if ((item.tls && item.tlsVersions.length > 0) || (item.ssh && item.sshAlgorithms) || item.ike?.chosen || item.ike?.v1?.chosen) endpoints += 1;
    }
  }
  const ids = new Set(networks.map((network) => network.id));
  for (const tunnel of options.tunnels ?? []) if (tunnel.gateway && ids.has(tunnel.gateway.networkId)) cloudTunnel(builder, tunnel);
  const { components, dependencies } = builder.result();
  return {
    $schema: "http://cyclonedx.org/schema/bom-1.6.schema.json",
    bomFormat: "CycloneDX",
    specVersion: CBOM_SPEC_VERSION,
    serialNumber: `urn:uuid:${randomUUID()}`,
    version: 1,
    metadata: {
      timestamp: (options.now ?? new Date()).toISOString(),
      tools: { components: [{ type: "application", name: "NerdPoll1337", version: options.version }] },
      properties: properties([
        ["networks", networks.map((network) => network.name).join("; ")],
        ["endpoints", endpoints],
      ]),
    },
    components,
    dependencies,
  };
}
