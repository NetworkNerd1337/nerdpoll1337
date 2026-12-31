/**
 * Whether one place (an address and port) can work with only some algorithms
 * (#185, #186): a policy asks it with the algorithms it allows, and "what if
 * we turn SHA-1 off" asks it with everything but one.
 *
 * A place meets a rule when all it offers is allowed. It meets it partly when
 * each thing it does has an allowed way: turn the rest off. It fails when
 * something it does has none.
 */
import { byName, byNumber } from "./order.js";
import type { CbomComponent } from "./cbom.js";
import { groupFacts } from "./algorithms.js";
import { asList, asRecord, asText, propertyOf, protocolName, type CbomIndex } from "./assets.js";

export type AssessmentState = "meets" | "partly" | "fails";

export type Rules = {
  /** The algorithm may be used in this protocol. */
  algorithm: (ref: string) => boolean;
  /** The protocol version may be used at all; absent, any. */
  protocol?: (component: CbomComponent) => boolean;
  /** The certificate may be used, beside its algorithms (its lifetime); absent, any. */
  certificate?: (component: CbomComponent) => boolean;
  /** An IKE gateway's first exchange stays classical beside ML-KEM (RFC 9370), so its groups are not to be turned off. */
  hybridIke?: boolean;
};

export type Assessment = {
  state: AssessmentState;
  /** What the place does that has no allowed way: `key exchange`, `certificate`, … */
  missing: string[];
  /** What it offers that is not allowed, by name, and can be turned off. */
  turnOff: string[];
  /** What else there is to do, in words. */
  notes: string[];
};

export type Place = { key: string; location: string; network: string; device: string; service: string; protocol: "tls" | "dtls" | "quic" | "ssh" | "ike" | "other"; refs: string[] };

export type PlaceAssessment = Assessment & { place: Place };

/** The places of a CBOM that a crypto scan read: each address and port with the protocol versions it takes. */
export function places(index: CbomIndex): Place[] {
  const found = new Map<string, Place>();
  for (const ref of index.refs("protocol")) {
    // A protocol only another tool's file names (#189) is no address to check.
    if (!index.onNetwork(ref)) continue;
    const component = index.component(ref)!;
    const type = asText(asRecord(component.cryptoProperties?.protocolProperties).type);
    const protocol = type === "tls" || type === "dtls" || type === "quic" || type === "ssh" || type === "ike" ? type : "other";
    const network = propertyOf(component, "network");
    const location = component.evidence?.occurrences[0]?.location ?? component.name;
    const key = `${network}\n${location}\n${protocol}`;
    const place = found.get(key);
    if (place) place.refs.push(ref);
    else found.set(key, { key, location, network, device: propertyOf(component, "device"), service: propertyOf(component, "service"), protocol, refs: [ref] });
  }
  return [...found.values()].sort((a, b) => byName(a.network, b.network) || byNumber(a.location, b.location));
}

function combine(missing: Set<string>, off: Set<string>, notes: string[]): Assessment {
  return { state: missing.size > 0 ? "fails" : off.size > 0 || notes.length > 0 ? "partly" : "meets", missing: [...missing], turnOff: [...off], notes };
}

/** One protocol version at one place. */
export function assessProtocol(index: CbomIndex, ref: string, rules: Rules): Assessment {
  const component = index.component(ref)!;
  const props = asRecord(component.cryptoProperties?.protocolProperties);
  const type = asText(props.type);
  const missing = new Set<string>();
  const off = new Set<string>();
  const notes: string[] = [];
  const name = (item: string) => index.component(item)?.name ?? item;
  const algorithms = index.uses(ref).filter((item) => index.traits(item));
  const role = (item: string) => index.traits(item)?.role ?? "other";
  /** One of these must be allowed; the others go. */
  const choice = (refs: string[], what: string) => {
    if (refs.length === 0) return;
    if (!refs.some(rules.algorithm)) missing.add(what);
    else for (const item of refs) if (!rules.algorithm(item)) off.add(name(item));
  };
  if (rules.protocol && !rules.protocol(component)) missing.add("protocol version");

  if (type === "tls" || type === "dtls" || type === "quic") {
    const suites = asList(props.cipherSuites).map((raw) => {
      const suite = asRecord(raw);
      const refs = asList(suite.algorithms).filter((item): item is string => typeof item === "string" && !!index.traits(item));
      const groups = asList(suite.tlsGroups)
        .filter((item): item is string => typeof item === "string")
        .flatMap((item) => index.algorithmNamed(groupFacts(item).name) ?? index.algorithmNamed(item) ?? []);
      return { name: asText(suite.name), refs, groups };
    });
    if (suites.length === 0) {
      choice(algorithms.filter((item) => role(item) === "kex"), "key exchange");
      choice(algorithms.filter((item) => role(item) === "cipher"), "encryption");
    } else {
      // The certificate's key stands in a TLS 1.2 suite too: what proves the server is judged on its own, below.
      const kexOk = (suite: (typeof suites)[number]) => suite.refs.filter((item) => role(item) === "kex").every(rules.algorithm) && (suite.groups.length === 0 || suite.groups.some(rules.algorithm));
      const cipherOk = (suite: (typeof suites)[number]) => suite.refs.filter((item) => role(item) !== "kex" && role(item) !== "signature" && !index.ofKey(item)).every(rules.algorithm);
      const good = suites.filter((suite) => kexOk(suite) && cipherOk(suite));
      if (good.length === 0) {
        if (!suites.some(kexOk)) missing.add("key exchange");
        if (!suites.some(cipherOk)) missing.add("encryption");
        if (missing.size === 0) missing.add("a cipher suite that has both");
      } else {
        for (const suite of suites) if (!good.includes(suite)) off.add(suite.name);
        for (const suite of good) for (const group of suite.groups) if (!rules.algorithm(group)) off.add(name(group));
      }
    }
    const certificates = index.uses(ref).filter((item) => index.kind(item) === "certificate");
    if (!certificates.every((item) => certificateAllowed(index, item, rules))) missing.add("certificate");
  } else if (type === "ssh") {
    choice(algorithms.filter((item) => role(item) === "kex"), "key exchange");
    const keys = index.uses(ref).filter((item) => index.kind(item) === "key");
    const signatures = algorithms.filter((item) => role(item) === "signature");
    const goodKeys = keys.filter((item) => {
      const algorithm = index.keyAlgorithm(item);
      return !algorithm || rules.algorithm(algorithm);
    });
    if ((keys.length > 0 && goodKeys.length === 0) || (signatures.length > 0 && !signatures.some(rules.algorithm))) missing.add("host key");
    else {
      for (const item of signatures) if (!rules.algorithm(item)) off.add(name(item));
      for (const item of keys) if (!goodKeys.includes(item)) off.add(`${name(index.keyAlgorithm(item)!)} host key`);
    }
    const ciphers = algorithms.filter((item) => role(item) === "cipher");
    choice(ciphers, "encryption");
    const macs = algorithms.filter((item) => role(item) === "mac");
    // An authenticated cipher (AES-GCM) needs no MAC beside it.
    const authenticated = ciphers.some((item) => rules.algorithm(item) && asRecord(index.component(item)?.cryptoProperties?.algorithmProperties).primitive === "ae");
    if (macs.length > 0 && !macs.some(rules.algorithm) && authenticated) for (const item of macs) off.add(name(item));
    else choice(macs, "integrity");
  } else if (type === "ike") {
    const kex = algorithms.filter((item) => role(item) === "kex");
    const postQuantum = kex.filter((item) => index.traits(item)!.postQuantum && rules.algorithm(item));
    const classical = kex.filter((item) => !index.traits(item)!.postQuantum);
    if (rules.hybridIke && postQuantum.length > 0) {
      for (const item of kex) if (index.traits(item)!.postQuantum && !rules.algorithm(item)) off.add(name(item));
      if (!classical.some(rules.algorithm)) notes.push(`Require ${name(postQuantum[0]!)}, so no tunnel is agreed without it`);
      else for (const item of classical) if (!rules.algorithm(item)) off.add(name(item));
    } else choice(classical.length > 0 && !rules.hybridIke ? classical : kex, "key exchange");
    choice(algorithms.filter((item) => role(item) === "cipher"), "encryption");
    choice(algorithms.filter((item) => role(item) === "mac" || role(item) === "hash"), "integrity");
  } else {
    // A protocol this has no shape for (another tool's CBOM): all that it uses counts.
    for (const item of algorithms) if (!rules.algorithm(item)) missing.add(name(item));
  }
  return combine(missing, off, notes);
}

export function certificateAllowed(index: CbomIndex, ref: string, rules: Rules): boolean {
  const component = index.component(ref)!;
  const { keyAlgorithm, signature } = index.certificateParts(ref);
  if (keyAlgorithm && !rules.algorithm(keyAlgorithm)) return false;
  // Nothing checks a root's signature on itself: a client trusts the root it has.
  const root = propertyOf(component, "selfSigned") === "true" && propertyOf(component, "certificateAuthority") === "true";
  if (signature && !root && !rules.algorithm(signature)) return false;
  return rules.certificate ? rules.certificate(component) : true;
}

const NEWEST_FIRST = (index: CbomIndex) => (a: string, b: string) => byNumber(protocolName(index.component(b)!), protocolName(index.component(a)!));

/** A place, over all the versions it takes: one version that works is enough, and the ones that do not are turned off. */
export function assessPlace(index: CbomIndex, place: Place, rules: Rules): PlaceAssessment {
  // SSL sorts before TLS by name, as it should: `TLS 1.3` first, `SSL 3.0` last.
  const versions = [...place.refs].sort(NEWEST_FIRST(index)).map((ref) => ({ ref, result: assessProtocol(index, ref, rules) }));
  const working = versions.filter((item) => item.result.state !== "fails");
  if (working.length === 0) {
    const best = [...versions].sort((a, b) => a.result.missing.length - b.result.missing.length)[0];
    return { place, ...(best?.result ?? { state: "fails", missing: [], turnOff: [], notes: [] }) };
  }
  const turnOff = new Set<string>();
  const notes = new Set<string>();
  for (const { ref, result } of versions) {
    if (result.state === "fails") turnOff.add(protocolName(index.component(ref)!));
    else {
      for (const item of result.turnOff) turnOff.add(item);
      for (const item of result.notes) notes.add(item);
    }
  }
  return { place, state: turnOff.size > 0 || notes.size > 0 ? "partly" : "meets", missing: [], turnOff: [...turnOff], notes: [...notes] };
}

/** What still works without an asset (#185): the places that use it, and which have nothing in its place. */
export function without(index: CbomIndex, ref: string, all: Place[] = places(index)): { place: Place; works: boolean; missing: string[] }[] {
  const kind = index.kind(ref);
  if (kind !== "algorithm") return [];
  const rules: Rules = { algorithm: (item) => item !== ref };
  return all.filter((place) => place.refs.some((item) => reaches(index, item, ref))).map((place) => {
    const result = assessPlace(index, place, rules);
    return { place, works: result.state !== "fails", missing: result.missing };
  });
}

function reaches(index: CbomIndex, from: string, to: string): boolean {
  const seen = new Set<string>();
  const queue = [from];
  while (queue.length > 0) {
    for (const item of index.uses(queue.pop()!)) {
      if (item === to) return true;
      if (seen.has(item)) continue;
      seen.add(item);
      queue.push(item);
    }
  }
  return false;
}
