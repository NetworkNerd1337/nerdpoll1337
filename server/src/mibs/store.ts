import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { Database } from "../db/database.js";
import { nowIso } from "../db/database.js";
import { httpFail } from "../http.js";
import { logger } from "../logger.js";
import { MibIndex, type Missing } from "./index.js";
import { modelNamed } from "./models.js";
import { enterpriseOf, isGenericAgent } from "./platforms.js";
import { MibReadError, readMib, type MibModule } from "./reader.js";
import { ENTERPRISES, type Identity } from "./vendors.js";

/**
 * The MIB system (#286). NerdPoll reads MIBs itself (reader.ts) and numbers their objects (index.ts): the standard
 * modules net-snmp ships, plus every one a person imported. The text of those lives in the database, so a backup
 * carries it. What was read of each file is kept in memory, so a change reads only the files it brings.
 */

export const MAX_MIB_BYTES = 8 * 1024 * 1024;
/** In this order: of two modules that name the same object, the later one gives its name. */
const BUILT_IN = ["RFC1155-SMI", "RFC1158-MIB", "RFC-1212", "RFC1213-MIB", "RFC-1215", "SNMPv2-SMI", "SNMPv2-CONF", "SNMPv2-TC", "SNMPv2-MIB", "IANAifType-MIB", "IF-MIB"];
const ENTERPRISE_ROOT = "1.3.6.1.4.1";

export type MibRow = {
  id: number;
  module_name: string;
  file_name: string;
  source: string;
  object_count: number;
  imported_by: string;
  created_at: string;
};

export type MibFile = { fileName: string; source: string };

export type PublicMib = {
  id: number;
  moduleName: string;
  fileName: string;
  objectCount: number;
  importedBy: string;
  createdAt: string;
  imports: string[];
  loaded: boolean;
  error: string;
  /** The file's length in bytes. */
  size: number;
  /** The date the file itself gives, or "". */
  lastUpdated: string;
  /** The vendor its objects belong to: its enterprise number, and the name NerdPoll uses. Null for a standard module. */
  enterprise: number | null;
  vendor: string;
  /** The modules some of its names wait for. */
  missing: Missing[];
  /** The devices whose model or vendor it names. */
  devices: number;
};

/** What importing a file would do. */
export type MibVerdict = {
  fileName: string;
  size: number;
  status: "new" | "newer" | "older" | "changed" | "same" | "builtIn" | "unreadable";
  modules: string[];
  objects: number;
  lastUpdated: string;
  /** Why it cannot be read, and the line. */
  error: string;
  line: number | null;
  /** The imported MIBs it takes the place of. */
  replaces: { id: number; moduleName: string; lastUpdated: string; objects: number }[];
  missing: Missing[];
};

export type VendorName = { enterprise: number; name: string; /** What the MIB says, which a person may have corrected. */ given: string; module: string };

/** What the MIBs say of a device: its model's object, as `MODULE::name`, and its vendor when only a MIB knows it. */
export type MibNames = { product: string; vendor: string };

/** A file as it was read. */
type Kept = { id: number; moduleName: string; fileName: string; importedBy: string; createdAt: string; size: number; modules: MibModule[]; error: string };
/** Everything worked out from one set of files. */
type View = { index: MibIndex; kept: Kept[]; enterprises: Map<number, number | null>; vendors: Map<number, VendorName> };

/** A name as its object and its instance: `ifName.3` is `ifName` and `.3`. A name of numbers only keeps its first. */
export function splitInstance(name: string): { base: string; suffix: string } {
  const parts = name.split(".");
  let keep = parts.length;
  while (keep > 1 && /^\d+$/.test(parts[keep - 1]!)) keep -= 1;
  const base = parts.slice(0, keep).join(".");
  return { base, suffix: name.slice(base.length) };
}

/** `Example Networks, Inc.` as people say it: `Example Networks`. */
export function companyName(organization: string): string {
  let name = organization.replace(/\s+/g, " ").trim().slice(0, 300);
  for (let again = 0; again < 3; again += 1) {
    const shorter = name.replace(/[\s,.]+$/, "").replace(/[\s,]+(?:inc|incorporated|ltd|limited|llc|gmbh|corp|corporation|co|company|ag|plc|b\.?v|s\.?a|s\.?r\.?l|pty|oy|ab)$/i, "");
    if (!shorter || shorter === name) break;
    name = shorter;
  }
  return name.slice(0, 60).trim();
}

function readBuiltIn(): MibModule[] {
  const folder = join(dirname(createRequire(import.meta.url).resolve("net-snmp")), "lib", "mibs");
  return BUILT_IN.flatMap((name) => readMib(readFileSync(join(folder, `${name}.mib`), "utf8")));
}

const objectsOf = (modules: MibModule[]) => modules.reduce((sum, module) => sum + module.nodes.size, 0);
const updatedOf = (modules: MibModule[]) => modules.reduce((latest, module) => (module.lastUpdated > latest ? module.lastUpdated : latest), "");
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

export class MibService {
  readonly #builtIn = readBuiltIn();
  readonly #builtInNames = new Set(this.#builtIn.map((module) => module.name));
  #view: View;

  constructor(private readonly db: Database) {
    this.#view = this.viewOf([]);
  }

  /** Read every stored file anew: at the start, and when the HA master copied them. */
  reload(): void {
    const kept: Kept[] = [];
    for (const { id } of this.db.all<{ id: number }>("SELECT id FROM mibs ORDER BY module_name")) {
      const row = this.row(id);
      if (!row) continue;
      let modules: MibModule[] = [];
      let error = "";
      try {
        modules = readMib(row.source);
      } catch (problem) {
        error = this.problemOf(problem).error;
      }
      kept.push(this.keep(row, modules, error));
    }
    this.#view = this.viewOf(kept);
  }

  private row(id: number): MibRow | undefined {
    return this.db.get<MibRow>("SELECT * FROM mibs WHERE id = ?", [id]);
  }

  private keep(row: MibRow, modules: MibModule[], error = ""): Kept {
    return { id: row.id, moduleName: row.module_name, fileName: row.file_name, importedBy: row.imported_by, createdAt: row.created_at, size: Buffer.byteLength(row.source), modules, error };
  }

  private problemOf(problem: unknown): { error: string; line: number | null } {
    if (problem instanceof MibReadError) return { error: problem.message, line: problem.line };
    logger.error("A MIB could not be read", { error: problem instanceof Error ? problem.name : "unknown" });
    return { error: "NerdPoll could not read this file.", line: null };
  }

  private viewOf(files: Kept[]): View {
    const kept = [...files].sort((a, b) => (a.moduleName < b.moduleName ? -1 : a.moduleName > b.moduleName ? 1 : a.id - b.id));
    // A built-in module stays the one NerdPoll came with, also when a file of several modules has its own copy.
    const index = new MibIndex([...this.#builtIn, ...kept.flatMap((file) => file.modules.filter((module) => !this.#builtInNames.has(module.name)))]);
    const enterprises = new Map<number, number | null>();
    for (const file of kept) enterprises.set(file.id, this.enterpriseOfFile(file.modules, index));
    return { index, kept, enterprises, vendors: this.vendorsOf(kept, index, enterprises) };
  }

  /** The vendor most of a file's first objects are under. */
  private enterpriseOfFile(modules: MibModule[], index: MibIndex): number | null {
    const votes = new Map<number, number>();
    let looked = 0;
    for (const module of modules) {
      for (const name of module.nodes.keys()) {
        if (looked >= 200) break;
        looked += 1;
        const enterprise = enterpriseOf(index.oidOf(module.name, name) ?? "");
        if (enterprise !== null) votes.set(enterprise, (votes.get(enterprise) ?? 0) + 1);
      }
    }
    return [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  }

  /** The vendors only an imported MIB knows: by the company its MODULE-IDENTITY names, else by the name of the vendor's own object. */
  private vendorsOf(kept: Kept[], index: MibIndex, enterprises: Map<number, number | null>): Map<number, VendorName> {
    const corrected = new Map(this.db.all<{ enterprise: number; name: string }>("SELECT enterprise, name FROM mib_vendors").map((row) => [row.enterprise, row.name]));
    const vendors = new Map<number, VendorName>();
    for (const enterprise of new Set(enterprises.values())) {
      if (enterprise === null || ENTERPRISES[enterprise]) continue;
      const root = index.at(`${ENTERPRISE_ROOT}.${enterprise}`);
      const files = kept.filter((file) => enterprises.get(file.id) === enterprise);
      const modules = files.flatMap((file) => file.modules);
      const owner = modules.find((module) => module.name === root?.module && companyName(module.organization)) ?? modules.find((module) => companyName(module.organization));
      const given = owner ? companyName(owner.organization) : root ? root.name.charAt(0).toUpperCase() + root.name.slice(1) : "";
      if (given) vendors.set(enterprise, { enterprise, name: corrected.get(enterprise) ?? given, given, module: owner?.name ?? root!.module });
    }
    return vendors;
  }

  /** The imported MIBs, with how many devices each names. */
  list(): PublicMib[] {
    const { index, kept, enterprises, vendors } = this.#view;
    const products = new Map<string, number>();
    const unknown = new Map<number, { all: number; byModule: Map<string, number> }>();
    if (kept.length > 0) {
      for (const row of this.db.all<{ oid: string; name: string; count: number }>("SELECT sys_object_id AS oid, sys_object_name AS name, COUNT(*) AS count FROM devices WHERE sys_object_id <> '' GROUP BY 1, 2")) {
        const module = row.name.split("::")[0]!;
        products.set(module, (products.get(module) ?? 0) + row.count);
        const vendor = vendors.get(enterpriseOf(row.oid) ?? -1);
        if (!vendor) continue;
        const counts = unknown.get(vendor.enterprise) ?? { all: 0, byModule: new Map<string, number>() };
        counts.all += row.count;
        counts.byModule.set(module, (counts.byModule.get(module) ?? 0) + row.count);
        unknown.set(vendor.enterprise, counts);
      }
    }
    return kept.map((file) => {
      const enterprise = enterprises.get(file.id) ?? null;
      const names = new Set(file.modules.map((module) => module.name));
      let devices = 0;
      for (const name of names) devices += products.get(name) ?? 0;
      // The one that names the vendor names every device of it, those it gives a model already counted.
      for (const vendor of vendors.values()) {
        const counts = names.has(vendor.module) ? unknown.get(vendor.enterprise) : undefined;
        if (!counts) continue;
        devices += counts.all;
        for (const name of names) devices -= counts.byModule.get(name) ?? 0;
      }
      return {
        id: file.id,
        moduleName: file.moduleName,
        fileName: file.fileName,
        objectCount: objectsOf(file.modules),
        importedBy: file.importedBy,
        createdAt: file.createdAt,
        imports: this.importsOf(file.modules),
        loaded: !file.error,
        error: file.error,
        size: file.size,
        lastUpdated: updatedOf(file.modules),
        enterprise,
        vendor: enterprise === null ? "" : this.vendorOf(enterprise),
        missing: this.missingOf(file.modules, index),
        devices,
      };
    });
  }

  byId(id: number): PublicMib {
    return this.list().find((mib) => mib.id === id) ?? httpFail("not_found", "MIB not found.");
  }

  sourceOf(id: number): MibRow {
    return this.row(id) ?? httpFail("not_found", "MIB not found.");
  }

  private importsOf(modules: MibModule[]): string[] {
    const own = new Set(modules.map((module) => module.name));
    return [...new Set(modules.flatMap((module) => [...module.imports.keys()]))].filter((name) => !own.has(name));
  }

  private missingOf(modules: MibModule[], index: MibIndex): Missing[] {
    const counts = new Map<string, number>();
    for (const module of modules) for (const { module: name, names } of index.missing(module)) counts.set(name, (counts.get(name) ?? 0) + names);
    return [...counts].map(([module, names]) => ({ module, names })).sort((a, b) => b.names - a.names || a.module.localeCompare(b.module));
  }

  /** Every module the store can translate with, built in included. */
  moduleNames(): string[] {
    return this.#view.index.names();
  }

  /** The vendors only an imported MIB names. */
  vendorNames(): VendorName[] {
    return [...this.#view.vendors.values()];
  }

  private vendorOf(enterprise: number): string {
    return ENTERPRISES[enterprise] ?? this.#view.vendors.get(enterprise)?.name ?? `Enterprise ${enterprise}`;
  }

  /** What importing each file would do, against the imported MIBs and the other files. Stores nothing. */
  check(files: MibFile[]): MibVerdict[] {
    const read = files.map((file) => this.examine(file));
    const brought = read.flatMap((file) => file.modules);
    const names = new Set(brought.map((module) => module.name));
    const index = new MibIndex([...this.#builtIn, ...this.#view.kept.flatMap((file) => file.modules.filter((module) => !names.has(module.name))), ...brought.filter((module) => !this.#builtInNames.has(module.name))]);
    return read.map(({ modules, verdict }) => (verdict.status === "unreadable" || verdict.status === "builtIn" ? verdict : { ...verdict, missing: this.missingOf(modules, index) }));
  }

  private examine(file: MibFile): { modules: MibModule[]; verdict: MibVerdict } {
    const size = Buffer.byteLength(file.source);
    const verdict: MibVerdict = { fileName: file.fileName, size, status: "new", modules: [], objects: 0, lastUpdated: "", error: "", line: null, replaces: [], missing: [] };
    if (size > MAX_MIB_BYTES) return { modules: [], verdict: { ...verdict, status: "unreadable", error: "A MIB file can be at most 8 MB." } };
    let modules: MibModule[];
    try {
      modules = readMib(file.source);
    } catch (problem) {
      return { modules: [], verdict: { ...verdict, status: "unreadable", ...this.problemOf(problem) } };
    }
    const names = modules.map((module) => module.name);
    const lastUpdated = updatedOf(modules);
    const about = { ...verdict, modules: names, objects: objectsOf(modules), lastUpdated };
    if (names.every((name) => this.#builtInNames.has(name))) return { modules, verdict: { ...about, status: "builtIn" } };
    const replaced = this.#view.kept.filter((kept) => kept.modules.some((module) => names.includes(module.name)) || kept.moduleName.split(", ").some((name) => names.includes(name)));
    if (replaced.length === 0) return { modules, verdict: about };
    const replaces = replaced.map((kept) => ({ id: kept.id, moduleName: kept.moduleName, lastUpdated: updatedOf(kept.modules), objects: objectsOf(kept.modules) }));
    const stored = replaces.reduce((latest, item) => (item.lastUpdated > latest ? item.lastUpdated : latest), "");
    const same = replaced.length === 1 && this.row(replaced[0]!.id)?.source === file.source;
    const status = same ? "same" : !lastUpdated || !stored || lastUpdated === stored ? "changed" : lastUpdated > stored ? "newer" : "older";
    return { modules, verdict: { ...about, status, replaces } };
  }

  /**
   * Store files, all or none. One that defines a module imported before takes its place when `replace` says so.
   * A file whose names wait for a module nobody has is stored too: they are numbered once that module arrives.
   */
  import(files: MibFile[], importedBy: string, replace: boolean): { ids: number[]; replaced: string[] } {
    const read = files.map((file) => ({ file, ...this.examine(file) }));
    const taken = new Map<string, string>();
    for (const { file, verdict } of read) {
      const named = files.length > 1 ? `${file.fileName}: ` : "";
      if (verdict.status === "unreadable") httpFail(verdict.size > MAX_MIB_BYTES ? "too_large" : "invalid", `${named}${verdict.error}${verdict.line ? ` (line ${verdict.line})` : ""}`, { line: verdict.line });
      if (verdict.status === "builtIn") httpFail("conflict", `${named}${verdict.modules.join(", ")} is built in, so it does not need to be imported.`);
      if (verdict.replaces.length > 0 && !replace) httpFail("conflict", `${named}${verdict.replaces.map((item) => item.moduleName).join(", ")} is already imported. Send "replace": true to put this file in its place.`);
      for (const name of verdict.modules) {
        const other = taken.get(name);
        if (other !== undefined) httpFail("conflict", `${file.fileName} and ${other} both define ${name}. Import one of them.`);
        taken.set(name, file.fileName);
      }
    }
    const now = nowIso();
    const gone = new Set<number>();
    const added: Kept[] = [];
    const replaced: string[] = [];
    this.db.transaction(() => {
      for (const { file, modules, verdict } of read) {
        for (const item of verdict.replaces) {
          if (gone.has(item.id)) continue;
          gone.add(item.id);
          replaced.push(item.moduleName);
          this.db.run("DELETE FROM mibs WHERE id = ?", [item.id]);
        }
        const fields = [verdict.modules.join(", "), file.fileName.slice(0, 200), file.source, verdict.objects, importedBy, now];
        // The MIB it takes the place of keeps its number, so a link to it goes on working.
        const keptId = verdict.replaces.find((item) => !added.some((other) => other.id === item.id))?.id ?? null;
        const { lastInsertRowid } = this.db.run("INSERT INTO mibs (id, module_name, file_name, source, object_count, imported_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", [keptId, ...fields]);
        added.push(this.keep(this.row(lastInsertRowid)!, modules));
      }
    });
    this.#view = this.viewOf([...this.#view.kept.filter((file) => !gone.has(file.id)), ...added]);
    logger.info("Imported MIBs", { files: added.length, objects: added.reduce((sum, file) => sum + objectsOf(file.modules), 0) });
    return { ids: added.map((file) => file.id), replaced };
  }

  private chosen(ids: number[]): Kept[] {
    const found = this.#view.kept.filter((file) => ids.includes(file.id));
    if (found.length < new Set(ids).size) httpFail("not_found", ids.length === 1 ? "MIB not found." : "One of these MIBs is no longer there.");
    return found;
  }

  /** What deleting MIBs takes away: the devices that lose a name, and the MIBs that lose names. */
  impact(ids: number[]): { modules: string[]; devices: { id: number; name: string }[]; dependents: { moduleName: string; missing: Missing[] }[] } {
    const gone = this.chosen(ids);
    const after = this.viewOf(this.#view.kept.filter((file) => !gone.includes(file)));
    const devices = this.db
      .all<{ id: number; name: string; oid: string }>("SELECT id, COALESCE(NULLIF(sys_name, ''), management_ip) AS name, sys_object_id AS oid FROM devices WHERE sys_object_id <> '' ORDER BY name COLLATE NOCASE")
      .filter((device) => {
        const [now, then] = [this.namesOf(device.oid), this.namesOf(device.oid, after)];
        return (now.product !== "" && then.product === "") || (now.vendor !== "" && then.vendor === "");
      })
      .map(({ id, name }) => ({ id, name }));
    const dependents = after.kept.flatMap((file) => {
      const missing = this.missingOf(file.modules, after.index);
      const before = this.missingOf(file.modules, this.#view.index);
      const total = (list: Missing[]) => list.reduce((sum, item) => sum + item.names, 0);
      return total(missing) > total(before) ? [{ moduleName: file.moduleName, missing }] : [];
    });
    return { modules: gone.map((file) => file.moduleName), devices, dependents };
  }

  /** Delete MIBs, all or none. Those that build on them stay, and say what they miss. */
  delete(ids: number[]): string[] {
    const gone = this.chosen(ids);
    this.db.transaction(() => {
      for (const file of gone) this.db.run("DELETE FROM mibs WHERE id = ?", [file.id]);
    });
    this.#view = this.viewOf(this.#view.kept.filter((file) => !gone.includes(file)));
    return gone.map((file) => file.moduleName);
  }

  /** A person's name for a vendor only a MIB knows. An empty one goes back to what the MIB says. */
  renameVendor(enterprise: number, name: string): VendorName {
    if (ENTERPRISES[enterprise]) httpFail("conflict", `NerdPoll knows enterprise ${enterprise} as ${ENTERPRISES[enterprise]}, so its name cannot be changed.`);
    if (!this.#view.vendors.has(enterprise)) httpFail("not_found", `No imported MIB names enterprise ${enterprise}.`);
    if (name) this.db.run("INSERT INTO mib_vendors (enterprise, name) VALUES (?, ?) ON CONFLICT (enterprise) DO UPDATE SET name = excluded.name", [enterprise, name]);
    else this.db.run("DELETE FROM mib_vendors WHERE enterprise = ?", [enterprise]);
    this.#view = { ...this.#view, vendors: this.vendorsOf(this.#view.kept, this.#view.index, this.#view.enterprises) };
    return this.#view.vendors.get(enterprise)!;
  }

  /**
   * The module-qualified name for an OID, such as `IF-MIB::ifName.3`.
   * Walks up to the longest known prefix and appends the rest as an index.
   */
  translate(oid: string): { oid: string; name: string | null } {
    const clean = oid.trim().replace(/^\./, "");
    if (!/^\d+(\.\d+)*$/.test(clean)) httpFail("invalid", "oid: Enter a numeric OID, such as 1.3.6.1.2.1.1.5.0.");
    const parts = clean.split(".");
    for (let length = parts.length; length > 0; length -= 1) {
      const found = this.#view.index.at(parts.slice(0, length).join("."));
      if (!found) continue;
      const rest = parts.slice(length).join(".");
      return { oid: clean, name: `${found.module}::${found.name}${rest ? `.${rest}` : ""}` };
    }
    return { oid: clean, name: null };
  }

  /**
   * What NerdPoll's own list (#291) and the MIBs say of a device with this sysObjectID. The list comes first, as its
   * vendor names do, and its names have no module: `::N9K-C93180YC-FX3`. From a MIB, a product is an object
   * defined for that exact number below the vendor's own: not a table or a value, and not the number of the software
   * that answers (Net-SNMP).
   */
  namesOf(sysObjectId: string, view: View = this.#view): MibNames {
    const oid = sysObjectId.trim().replace(/^\./, "");
    const enterprise = enterpriseOf(oid);
    if (enterprise === null) return { product: "", vendor: "" };
    const known = modelNamed(oid);
    const found = !known && oid.split(".").length > 7 && !isGenericAgent(oid) ? view.index.at(oid) : undefined;
    return {
      product: known ? `::${known}` : found && (found.kind === "OBJECT IDENTIFIER" || found.kind === "OBJECT-IDENTITY") ? `${found.module}::${found.name}` : "",
      vendor: view.vendors.get(enterprise)?.name ?? "",
    };
  }

  /** What a scan read, with the vendor's name from a MIB where NerdPoll itself knows only the number. */
  withVendor(identity: Identity, sysObjectId: string): Identity {
    const { vendor } = this.namesOf(sysObjectId);
    return vendor && identity.vendor === `Enterprise ${enterpriseOf(sysObjectId)}` ? { ...identity, vendor } : identity;
  }

  /**
   * The numeric OID for a name: `IF-MIB::ifName`, a bare `ifName` (looked up in
   * every loaded module), or either with an instance suffix such as `sysName.0`.
   */
  resolveName(name: string): string | null {
    const { base, suffix } = splitInstance(name.trim());
    if (!base) return null;
    const [module, object, more] = base.split("::");
    if (more !== undefined) return null;
    if (object !== undefined) {
      const oid = this.#view.index.oidOf(module!, object);
      return oid ? oid + suffix : null;
    }
    for (const candidate of this.moduleNames()) {
      const found = this.#view.index.oidOf(candidate, base);
      if (found) return found + suffix;
    }
    return null;
  }

  /** One line for the audit log. */
  static summary(names: string[]): string {
    return names.length <= 5 ? names.join(", ") : `${names.slice(0, 5).join(", ")}, and ${plural(names.length - 5, "more MIB")}`;
  }
}
