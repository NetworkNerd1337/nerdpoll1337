import type { MibModule, MibNode, MibNodeKind } from "./reader.js";
import { MAX_ARCS } from "./reader.js";

/**
 * Every loaded module's names with their numbers, both ways (#286). The order modules are added in does not matter: an
 * object is numbered once every module is there, and one whose parent is in a module nobody has says which.
 */

/** The top of the tree, which files take from modules they do not always name (RFC 1155, RFC 2578). */
const ROOTS = new Map<string, string>([
  ["ccitt", "0"],
  ["zeroDotZero", "0.0"],
  ["iso", "1"],
  ["org", "1.3"],
  ["dod", "1.3.6"],
  ["internet", "1.3.6.1"],
  ["directory", "1.3.6.1.1"],
  ["mgmt", "1.3.6.1.2"],
  ["mib-2", "1.3.6.1.2.1"],
  ["transmission", "1.3.6.1.2.1.10"],
  ["experimental", "1.3.6.1.3"],
  ["private", "1.3.6.1.4"],
  ["enterprises", "1.3.6.1.4.1"],
  ["security", "1.3.6.1.5"],
  ["snmpV2", "1.3.6.1.6"],
  ["snmpDomains", "1.3.6.1.6.1"],
  ["snmpProxys", "1.3.6.1.6.2"],
  ["snmpModules", "1.3.6.1.6.3"],
]);

/** An object's number, or the module that has to be there first ("" when no module would help: the file itself is wrong). */
type Resolved = { oid: string } | { missing: string };

export type NamedObject = { module: string; name: string; kind: MibNodeKind };
export type Missing = { module: string; names: number };

export class MibIndex {
  readonly #modules = new Map<string, MibModule>();
  readonly #resolved = new Map<string, Map<string, Resolved>>();
  readonly #imported = new Map<string, Map<string, string>>();
  readonly #byOid = new Map<string, NamedObject>();

  /** Of two modules with the same object, the later in `modules` names it. */
  constructor(modules: Iterable<MibModule>) {
    for (const module of modules) this.#modules.set(module.name, module);
    for (const module of this.#modules.values()) {
      for (const node of module.nodes.values()) {
        const found = this.#resolve(module, node.name);
        if ("oid" in found) this.#byOid.set(found.oid, { module: module.name, name: node.name, kind: node.kind });
      }
    }
  }

  names(): string[] {
    return [...this.#modules.keys()].sort();
  }

  has(module: string): boolean {
    return this.#modules.has(module);
  }

  at(oid: string): NamedObject | undefined {
    return this.#byOid.get(oid);
  }

  oidOf(module: string, name: string): string | null {
    const found = this.#modules.get(module)?.nodes.has(name) ? this.#resolve(this.#modules.get(module)!, name) : undefined;
    return found && "oid" in found ? found.oid : null;
  }

  /** The modules this one's names wait for, most names first. */
  missing(module: MibModule): Missing[] {
    const counts = new Map<string, number>();
    for (const name of module.nodes.keys()) {
      const found = this.#resolve(module, name);
      if ("missing" in found && found.missing) counts.set(found.missing, (counts.get(found.missing) ?? 0) + 1);
    }
    return [...counts].map(([name, names]) => ({ module: name, names })).sort((a, b) => b.names - a.names || a.module.localeCompare(b.module));
  }

  /** Which module each name a module imports comes from. */
  #origins(module: MibModule): Map<string, string> {
    let origins = this.#imported.get(module.name);
    if (!origins) {
      origins = new Map();
      for (const [from, names] of module.imports) for (const name of names) if (!origins.has(name)) origins.set(name, from);
      this.#imported.set(module.name, origins);
    }
    return origins;
  }

  /** Walks from an object up to one whose number is known, then back down. A loop, not a call per level: a file may nest as deep as it likes. */
  #resolve(module: MibModule, name: string): Resolved {
    const path: { module: MibModule; node: MibNode }[] = [];
    const walked = new Set<MibNode>();
    let at: MibModule = module;
    let wanted = name;
    let found: Resolved | undefined;
    while (!found) {
      found = this.#resolved.get(at.name)?.get(wanted);
      if (found) break;
      const node = at.nodes.get(wanted);
      if (node) {
        if (walked.has(node) || path.length > 4 * MAX_ARCS) {
          found = { missing: "" };
          break;
        }
        walked.add(node);
        path.push({ module: at, node });
        if (node.parent) wanted = node.parent;
        else found = { oid: "" };
        continue;
      }
      const root = ROOTS.get(wanted);
      const from = this.#origins(at).get(wanted);
      const next = from === undefined ? undefined : this.#modules.get(from);
      if (next && (next.nodes.has(wanted) || !root) && next !== at) {
        // A module that has not the name itself passes on one it imports, as some vendors' files count on.
        if (!next.nodes.has(wanted) && !this.#origins(next).has(wanted)) found = { missing: "" };
        else if (path.length > 4 * MAX_ARCS) found = { missing: "" };
        else {
          path.push({ module: next, node: { name: wanted, kind: "OBJECT IDENTIFIER", parent: "", arcs: [] } });
          at = next;
        }
      } else found = root ? { oid: root } : { missing: from ?? "" };
    }
    for (const { module: owner, node } of path.reverse()) {
      if ("oid" in found && node.arcs.length > 0) {
        const oid: string = found.oid ? `${found.oid}.${node.arcs.join(".")}` : node.arcs.join(".");
        found = oid.split(".").length > MAX_ARCS ? { missing: "" } : { oid };
      }
      if (owner.nodes.get(node.name) !== node) continue;
      let kept = this.#resolved.get(owner.name);
      if (!kept) this.#resolved.set(owner.name, (kept = new Map()));
      kept.set(node.name, found);
    }
    return found;
  }
}
