// The parts of the CycloneDX 1.6 JSON schema (bom-1.6.schema.json, from
// https://github.com/CycloneDX/specification, tag 1.6) that a NerdPoll CBOM
// uses, checked by hand: required fields, the properties each object may
// have (the schema sets additionalProperties false on all of them), the
// enums, the formats, and that every bom-ref a CBOM points to exists. The
// names and enums below are copied from the schema.

const TOP = ["$schema", "bomFormat", "specVersion", "serialNumber", "version", "metadata", "components", "services", "externalReferences", "dependencies", "compositions", "vulnerabilities", "annotations", "formulation", "declarations", "definitions", "properties", "signature"];
const METADATA = ["timestamp", "lifecycles", "tools", "manufacturer", "authors", "component", "manufacture", "supplier", "licenses", "properties"];
const COMPONENT = ["type", "mime-type", "bom-ref", "supplier", "manufacturer", "authors", "author", "publisher", "group", "name", "version", "description", "scope", "hashes", "licenses", "copyright", "cpe", "purl", "omniborId", "swhid", "swid", "modified", "pedigree", "externalReferences", "components", "evidence", "releaseNotes", "modelCard", "data", "cryptoProperties", "properties", "tags", "signature"];
const COMPONENT_TYPES = ["application", "framework", "library", "container", "platform", "operating-system", "device", "device-driver", "firmware", "file", "machine-learning-model", "data", "cryptographic-asset"];
const CRYPTO = ["assetType", "algorithmProperties", "certificateProperties", "relatedCryptoMaterialProperties", "protocolProperties", "oid"];
const ASSET_TYPES = ["algorithm", "certificate", "protocol", "related-crypto-material"];
const ALGORITHM = ["primitive", "parameterSetIdentifier", "curve", "executionEnvironment", "implementationPlatform", "certificationLevel", "mode", "padding", "cryptoFunctions", "classicalSecurityLevel", "nistQuantumSecurityLevel"];
const PRIMITIVES = ["drbg", "mac", "block-cipher", "stream-cipher", "signature", "hash", "pke", "xof", "kdf", "key-agree", "kem", "ae", "combiner", "other", "unknown"];
const MODES = ["cbc", "ecb", "ccm", "gcm", "cfb", "ofb", "ctr", "other", "unknown"];
const FUNCTIONS = ["generate", "keygen", "encrypt", "decrypt", "digest", "tag", "keyderive", "sign", "verify", "encapsulate", "decapsulate", "other", "unknown"];
const CERTIFICATE = ["subjectName", "issuerName", "notValidBefore", "notValidAfter", "signatureAlgorithmRef", "subjectPublicKeyRef", "certificateFormat", "certificateExtension"];
const MATERIAL = ["type", "id", "state", "algorithmRef", "creationDate", "activationDate", "updateDate", "expirationDate", "value", "size", "format", "securedBy"];
const MATERIAL_TYPES = ["private-key", "public-key", "secret-key", "key", "ciphertext", "signature", "digest", "initialization-vector", "nonce", "seed", "salt", "shared-secret", "tag", "additional-data", "password", "credential", "token", "other", "unknown"];
const PROTOCOL = ["type", "version", "cipherSuites", "ikev2TransformTypes", "cryptoRefArray"];
const PROTOCOL_TYPES = ["tls", "ssh", "ipsec", "ike", "sstp", "wpa", "other", "unknown"];
const CIPHER_SUITE = ["name", "algorithms", "identifiers"];
// ikev2TransformTypes: each type a cryptoRefArray (an array of bom-refs), esn a boolean.
const IKEV2_TRANSFORMS = ["encr", "prf", "integ", "ke", "esn", "auth"];
const EVIDENCE = ["identity", "occurrences", "callstack", "licenses", "copyright"];
const OCCURRENCE = ["bom-ref", "location", "line", "offset", "symbol", "additionalContext"];
const DEPENDENCY = ["ref", "dependsOn", "provides"];
const PROPERTY = ["name", "value"];
const TOOLS = ["components", "services"];
const SERIAL = /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// JSON Schema's date-time: RFC 3339.
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

type Json = Record<string, unknown>;

/** Every way the CBOM breaks the schema, as `path: problem`; empty when it is valid. */
export function cycloneDxProblems(bom: unknown): string[] {
  const problems: string[] = [];
  const fail = (path: string, problem: string) => problems.push(`${path}: ${problem}`);
  const object = (value: unknown, path: string, allowed: string[], required: string[] = []): value is Json => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      fail(path, "is not an object");
      return false;
    }
    for (const key of Object.keys(value)) if (!allowed.includes(key)) fail(path, `has ${key}, which the schema does not allow`);
    for (const key of required) if (!(key in value)) fail(path, `has no ${key}`);
    return true;
  };
  const array = (value: unknown, path: string): value is unknown[] => {
    if (!Array.isArray(value)) fail(path, "is not an array");
    return Array.isArray(value);
  };
  const string = (value: unknown, path: string, choices?: string[]) => {
    if (typeof value !== "string") fail(path, "is not a string");
    else if (choices && !choices.includes(value)) fail(path, `${value} is not one of the schema's values`);
  };
  const integer = (value: unknown, path: string, min: number, max = Infinity) => {
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) fail(path, `${String(value)} is not an integer from ${min} to ${max}`);
  };
  const dateTime = (value: unknown, path: string) => {
    if (typeof value !== "string" || !DATE_TIME.test(value)) fail(path, `${String(value)} is not a date-time`);
  };
  const properties = (value: unknown, path: string) => {
    if (value === undefined || !array(value, path)) return;
    value.forEach((item, i) => {
      if (object(item, `${path}[${i}]`, PROPERTY, ["name"])) {
        string(item.name, `${path}[${i}].name`);
        if ("value" in item) string(item.value, `${path}[${i}].value`);
      }
    });
  };

  if (!object(bom, "bom", TOP, ["bomFormat", "specVersion"])) return problems;
  string(bom.bomFormat, "bom.bomFormat", ["CycloneDX"]);
  string(bom.specVersion, "bom.specVersion", ["1.6"]);
  if (typeof bom.serialNumber !== "string" || !SERIAL.test(bom.serialNumber)) fail("bom.serialNumber", "does not match the schema's pattern");
  integer(bom.version, "bom.version", 1);
  if (object(bom.metadata, "bom.metadata", METADATA)) {
    dateTime(bom.metadata.timestamp, "bom.metadata.timestamp");
    if (object(bom.metadata.tools, "bom.metadata.tools", TOOLS) && array(bom.metadata.tools.components, "bom.metadata.tools.components")) {
      bom.metadata.tools.components.forEach((tool, i) => {
        if (object(tool, `bom.metadata.tools.components[${i}]`, COMPONENT, ["type", "name"])) string(tool.type, `bom.metadata.tools.components[${i}].type`, COMPONENT_TYPES);
      });
    }
    properties(bom.metadata.properties, "bom.metadata.properties");
  }

  const refs = new Set<string>();
  const pointers: [string, unknown][] = [];
  const components = array(bom.components, "bom.components") ? bom.components : [];
  components.forEach((component, i) => {
    const path = `bom.components[${i}]`;
    if (!object(component, path, COMPONENT, ["type", "name"])) return;
    string(component.type, `${path}.type`, COMPONENT_TYPES);
    string(component.name, `${path}.name`);
    const ref = component["bom-ref"];
    if (typeof ref !== "string" || ref.length === 0) fail(`${path}.bom-ref`, "is missing");
    else if (refs.has(ref)) fail(`${path}.bom-ref`, `${ref} is not unique`);
    else refs.add(ref);
    properties(component.properties, `${path}.properties`);
    if (component.evidence !== undefined && object(component.evidence, `${path}.evidence`, EVIDENCE) && array(component.evidence.occurrences, `${path}.evidence.occurrences`)) {
      component.evidence.occurrences.forEach((item, j) => {
        if (object(item, `${path}.evidence.occurrences[${j}]`, OCCURRENCE, ["location"])) string(item.location, `${path}.evidence.occurrences[${j}].location`);
      });
    }
    if (component.cryptoProperties === undefined) return;
    const crypto = component.cryptoProperties;
    if (!object(crypto, `${path}.cryptoProperties`, CRYPTO, ["assetType"])) return;
    string(crypto.assetType, `${path}.cryptoProperties.assetType`, ASSET_TYPES);
    if (crypto.oid !== undefined) string(crypto.oid, `${path}.cryptoProperties.oid`);
    const p = `${path}.cryptoProperties`;
    if (crypto.algorithmProperties !== undefined && object(crypto.algorithmProperties, `${p}.algorithmProperties`, ALGORITHM)) {
      const a = crypto.algorithmProperties;
      if (a.primitive !== undefined) string(a.primitive, `${p}.algorithmProperties.primitive`, PRIMITIVES);
      if (a.mode !== undefined) string(a.mode, `${p}.algorithmProperties.mode`, MODES);
      for (const key of ["parameterSetIdentifier", "curve"]) if (a[key] !== undefined) string(a[key], `${p}.algorithmProperties.${key}`);
      if (a.cryptoFunctions !== undefined && array(a.cryptoFunctions, `${p}.algorithmProperties.cryptoFunctions`)) a.cryptoFunctions.forEach((item, j) => string(item, `${p}.algorithmProperties.cryptoFunctions[${j}]`, FUNCTIONS));
      if (a.classicalSecurityLevel !== undefined) integer(a.classicalSecurityLevel, `${p}.algorithmProperties.classicalSecurityLevel`, 0);
      if (a.nistQuantumSecurityLevel !== undefined) integer(a.nistQuantumSecurityLevel, `${p}.algorithmProperties.nistQuantumSecurityLevel`, 0, 6);
    }
    if (crypto.certificateProperties !== undefined && object(crypto.certificateProperties, `${p}.certificateProperties`, CERTIFICATE)) {
      const c = crypto.certificateProperties;
      for (const key of ["subjectName", "issuerName", "certificateFormat", "certificateExtension"]) if (c[key] !== undefined) string(c[key], `${p}.certificateProperties.${key}`);
      for (const key of ["notValidBefore", "notValidAfter"]) if (c[key] !== undefined) dateTime(c[key], `${p}.certificateProperties.${key}`);
      for (const key of ["signatureAlgorithmRef", "subjectPublicKeyRef"]) if (c[key] !== undefined) pointers.push([`${p}.certificateProperties.${key}`, c[key]]);
    }
    if (crypto.relatedCryptoMaterialProperties !== undefined && object(crypto.relatedCryptoMaterialProperties, `${p}.relatedCryptoMaterialProperties`, MATERIAL)) {
      const m = crypto.relatedCryptoMaterialProperties;
      if (m.type !== undefined) string(m.type, `${p}.relatedCryptoMaterialProperties.type`, MATERIAL_TYPES);
      if (m.size !== undefined) integer(m.size, `${p}.relatedCryptoMaterialProperties.size`, -Infinity);
      if (m.algorithmRef !== undefined) pointers.push([`${p}.relatedCryptoMaterialProperties.algorithmRef`, m.algorithmRef]);
    }
    if (crypto.protocolProperties !== undefined && object(crypto.protocolProperties, `${p}.protocolProperties`, PROTOCOL)) {
      const pr = crypto.protocolProperties;
      if (pr.type !== undefined) string(pr.type, `${p}.protocolProperties.type`, PROTOCOL_TYPES);
      if (pr.version !== undefined) string(pr.version, `${p}.protocolProperties.version`);
      if (pr.cipherSuites !== undefined && array(pr.cipherSuites, `${p}.protocolProperties.cipherSuites`)) {
        pr.cipherSuites.forEach((suite, j) => {
          const sp = `${p}.protocolProperties.cipherSuites[${j}]`;
          if (!object(suite, sp, CIPHER_SUITE)) return;
          if (suite.name !== undefined) string(suite.name, `${sp}.name`);
          if (suite.algorithms !== undefined && array(suite.algorithms, `${sp}.algorithms`)) suite.algorithms.forEach((ref, k) => pointers.push([`${sp}.algorithms[${k}]`, ref]));
          if (suite.identifiers !== undefined && array(suite.identifiers, `${sp}.identifiers`)) suite.identifiers.forEach((id, k) => string(id, `${sp}.identifiers[${k}]`));
        });
      }
      if (pr.ikev2TransformTypes !== undefined && object(pr.ikev2TransformTypes, `${p}.protocolProperties.ikev2TransformTypes`, IKEV2_TRANSFORMS)) {
        const t = pr.ikev2TransformTypes;
        for (const key of ["encr", "prf", "integ", "ke", "auth"]) {
          const tp = `${p}.protocolProperties.ikev2TransformTypes.${key}`;
          if (t[key] !== undefined && array(t[key], tp)) (t[key] as unknown[]).forEach((ref, k) => pointers.push([`${tp}[${k}]`, ref]));
        }
        if (t.esn !== undefined && typeof t.esn !== "boolean") fail(`${p}.protocolProperties.ikev2TransformTypes.esn`, "is not a boolean");
      }
      if (pr.cryptoRefArray !== undefined && array(pr.cryptoRefArray, `${p}.protocolProperties.cryptoRefArray`)) pr.cryptoRefArray.forEach((ref, k) => pointers.push([`${p}.protocolProperties.cryptoRefArray[${k}]`, ref]));
    }
  });

  if (bom.dependencies !== undefined && array(bom.dependencies, "bom.dependencies")) {
    bom.dependencies.forEach((item, i) => {
      if (!object(item, `bom.dependencies[${i}]`, DEPENDENCY, ["ref"])) return;
      pointers.push([`bom.dependencies[${i}].ref`, item.ref]);
      for (const key of ["dependsOn", "provides"]) if (item[key] !== undefined && array(item[key], `bom.dependencies[${i}].${key}`)) (item[key] as unknown[]).forEach((ref, j) => pointers.push([`bom.dependencies[${i}].${key}[${j}]`, ref]));
    });
  }
  for (const [path, ref] of pointers) if (typeof ref !== "string" || !refs.has(ref)) fail(path, `points to ${String(ref)}, which no component has as its bom-ref`);
  return problems;
}
