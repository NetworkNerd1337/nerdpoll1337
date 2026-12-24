// Checks a CBOM against the published CycloneDX JSON schema of its version (test/schemas/), with a small
// JSON Schema draft-07 validator: only the keywords those schemas use, so no package is needed. It then
// checks what a schema cannot: that every bom-ref is unique, and that every reference points to one.
import { readFileSync } from "node:fs";

type Json = Record<string, unknown>;
type Schema = Json;

const load = (name: string): Schema => JSON.parse(readFileSync(new URL(`./schemas/${name}`, import.meta.url), "utf8")) as Schema;
const FILES: Record<string, Schema> = { "cryptography-defs.schema.json": load("cryptography-defs.schema.json") };
const SCHEMAS: Record<string, Schema> = { "1.6": load("bom-1.6.schema.json"), "1.7": load("bom-1.7.schema.json") };

// JSON Schema's date-time: RFC 3339.
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const HANDLED = new Set(["$ref", "type", "enum", "const", "required", "properties", "additionalProperties", "items", "additionalItems", "anyOf", "oneOf", "allOf", "not", "if", "then", "else", "pattern", "format", "minLength", "maxLength", "minimum", "maximum", "minItems", "maxItems", "uniqueItems", "definitions"]);

function typeOf(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value === "number" ? (Number.isInteger(value) ? "integer" : "number") : typeof value;
}

/** Every way a value breaks a schema, as `path: problem`. */
function check(value: unknown, schema: Schema | boolean, root: Schema, path: string): string[] {
  if (typeof schema === "boolean") return schema ? [] : [`${path}: is not allowed`];
  for (const key of Object.keys(schema)) if (!HANDLED.has(key)) throw new Error(`The validator does not know ${key} (at ${path})`);
  const out: string[] = [];
  if (typeof schema.$ref === "string") {
    const [file, pointer] = schema.$ref.split("#");
    // Licenses (spdx) and signatures (jsf): a NerdPoll CBOM has neither.
    const base = file ? FILES[file] : root;
    if (!base) return [`${path}: ${file} is not in test/schemas`];
    const target = pointer!.split("/").filter(Boolean).reduce<unknown>((node, key) => (node as Json)[key], base) as Schema;
    return check(value, target, base, path);
  }
  const type = typeOf(value);
  if (schema.type !== undefined) {
    const types = [schema.type].flat() as string[];
    if (!types.includes(type) && !(type === "integer" && types.includes("number"))) return [`${path}: is ${type}, not ${types.join(" or ")}`];
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) out.push(`${path}: ${String(value)} is not one of the schema's values`);
  if (schema.const !== undefined && schema.const !== value) out.push(`${path}: is not ${String(schema.const)}`);
  if (typeof value === "string") {
    if (typeof schema.pattern === "string" && !new RegExp(schema.pattern, "u").test(value)) out.push(`${path}: does not match the schema's pattern`);
    if (schema.format === "date-time" && !DATE_TIME.test(value)) out.push(`${path}: ${value} is not a date-time`);
    if (typeof schema.minLength === "number" && value.length < schema.minLength) out.push(`${path}: is too short`);
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) out.push(`${path}: is too long`);
  }
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) out.push(`${path}: ${value} is below ${schema.minimum}`);
    if (typeof schema.maximum === "number" && value > schema.maximum) out.push(`${path}: ${value} is above ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) out.push(`${path}: has too few items`);
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) out.push(`${path}: has too many items`);
    if (schema.uniqueItems === true && new Set(value.map((item) => JSON.stringify(item))).size !== value.length) out.push(`${path}: has an item twice`);
    if (Array.isArray(schema.items)) value.forEach((item, i) => out.push(...check(item, ((schema.items as Schema[])[i] ?? schema.additionalItems ?? true) as Schema, root, `${path}[${i}]`)));
    else if (schema.items !== undefined) value.forEach((item, i) => out.push(...check(item, schema.items as Schema, root, `${path}[${i}]`)));
  }
  if (type === "object") {
    const object = value as Json;
    const known = (schema.properties ?? {}) as Record<string, Schema>;
    for (const key of (schema.required ?? []) as string[]) if (!(key in object)) out.push(`${path}: has no ${key}`);
    for (const [key, item] of Object.entries(object)) {
      if (key in known) out.push(...check(item, known[key]!, root, `${path}.${key}`));
      else if (schema.additionalProperties === false) out.push(`${path}: has ${key}, which the schema does not allow`);
    }
  }
  if (schema.not !== undefined && check(value, schema.not as Schema, root, path).length === 0) out.push(`${path}: is what the schema rules out`);
  if (schema.if !== undefined) {
    const next = (check(value, schema.if as Schema, root, path).length === 0 ? schema.then : schema.else) as Schema | undefined;
    if (next !== undefined) out.push(...check(value, next, root, path));
  }
  for (const item of (schema.allOf ?? []) as Schema[]) out.push(...check(value, item, root, path));
  for (const [key, one] of [["anyOf", false], ["oneOf", true]] as const) {
    const options = schema[key] as Schema[] | undefined;
    if (!options) continue;
    const results = options.map((item) => check(value, item, root, path));
    const fits = results.filter((item) => item.length === 0).length;
    // The nearest option's problems say more than "fits none".
    if (fits === 0) out.push(...results.reduce((a, b) => (b.length < a.length ? b : a)));
    else if (one && fits > 1) out.push(`${path}: fits ${fits} of the schema's choices, not one`);
  }
  return out;
}

/** Every way a CBOM breaks its version's schema, or points to a bom-ref that no component has; empty when it is valid. */
export function cycloneDxProblems(bom: unknown): string[] {
  const schema = SCHEMAS[String((bom as Json | null)?.specVersion)];
  if (!schema) return [`bom.specVersion: ${String((bom as Json | null)?.specVersion)} is not 1.6 or 1.7`];
  const problems = check(bom, schema, schema, "bom");
  if (problems.length > 0) return problems;

  const { metadata, components, dependencies, compositions, vulnerabilities } = bom as {
    metadata?: { component?: Json };
    components?: Json[];
    dependencies?: { ref: string; dependsOn?: string[] }[];
    compositions?: { assemblies?: string[] }[];
    vulnerabilities?: { "bom-ref"?: string; affects?: { ref: string }[] }[];
  };
  const refs = new Set<string>();
  const define = (ref: unknown, path: string) => {
    if (typeof ref !== "string") problems.push(`${path}: has no bom-ref`);
    else if (refs.has(ref)) problems.push(`${path}.bom-ref: ${ref} is not unique`);
    else refs.add(ref);
  };
  if (metadata?.component) define(metadata.component["bom-ref"], "bom.metadata.component");
  (components ?? []).forEach((component, i) => define(component["bom-ref"], `bom.components[${i}]`));
  const pointer = (ref: unknown, path: string) => {
    if (typeof ref !== "string" || !refs.has(ref)) problems.push(`${path}: points to ${String(ref)}, which no component has as its bom-ref`);
  };
  /** Every reference inside cryptoProperties, by the names both versions give them. */
  const references = (value: unknown, path: string, key = ""): void => {
    if (Array.isArray(value)) value.forEach((item, i) => references(item, `${path}[${i}]`, key));
    else if (value !== null && typeof value === "object") for (const [name, item] of Object.entries(value)) references(item, `${path}.${name}`, name);
    else if (["ref", "algorithm", "algorithms", "algorithmRef", "signatureAlgorithmRef", "subjectPublicKeyRef", "cryptoRefArray", "encr", "prf", "integ", "ke"].includes(key)) pointer(value, path);
  };
  (components ?? []).forEach((component, i) => references(component.cryptoProperties, `bom.components[${i}].cryptoProperties`));
  (dependencies ?? []).forEach((item, i) => {
    pointer(item.ref, `bom.dependencies[${i}].ref`);
    (item.dependsOn ?? []).forEach((ref, j) => pointer(ref, `bom.dependencies[${i}].dependsOn[${j}]`));
  });
  (compositions ?? []).forEach((item, i) => (item.assemblies ?? []).forEach((ref, j) => pointer(ref, `bom.compositions[${i}].assemblies[${j}]`)));
  (vulnerabilities ?? []).forEach((item, i) => (item.affects ?? []).forEach((entry, j) => pointer(entry.ref, `bom.vulnerabilities[${i}].affects[${j}].ref`)));
  return problems;
}
