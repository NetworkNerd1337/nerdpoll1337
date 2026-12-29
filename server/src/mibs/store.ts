import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import snmp from "net-snmp";
import type { Database } from "../db/database.js";
import { nowIso } from "../db/database.js";
import { httpFail } from "../http.js";
import { logger } from "../logger.js";

/**
 * The MIB system. net-snmp's ModuleStore parses MIB files. NerdPoll loads
 * the base modules net-snmp ships, plus IANAifType-MIB and IF-MIB, plus every
 * custom MIB an administrator imported. Custom MIB text lives in the database,
 * so a backup of the database carries it.
 */

type ModuleStore = ReturnType<typeof snmp.createModuleStore>;

const MAX_MIB_BYTES = 2 * 1024 * 1024;
const BUNDLED = ["IANAifType-MIB.mib", "IF-MIB.mib"];

export type MibRow = {
  id: number;
  module_name: string;
  file_name: string;
  source: string;
  object_count: number;
  imported_by: string;
  created_at: string;
};

export type MibStatus = { loaded: boolean; error: string };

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
};

export type MibHeader = { modules: string[]; imports: string[] };

/** MIB text without its comments. `.` stops at the end of a line. */
const withoutComments = (source: string) => source.replace(/--.*/g, "");

/** Module names a file defines, and the modules its IMPORTS clauses name. */
export function readMibHeader(source: string): MibHeader {
  const text = withoutComments(source);
  const modules = [...text.matchAll(/^[^\S\r\n]*([A-Za-z][\w-]*)\s+DEFINITIONS(?:\s+[A-Z]+\s+TAGS)?\s*::=\s*BEGIN\b/gm)].map((match) => match[1]!);
  const imports = new Set<string>();
  const clause = /\bIMPORTS\b/g;
  while (clause.exec(text)) {
    const end = text.indexOf(";", clause.lastIndex);
    if (end < 0) break;
    for (const from of text.slice(clause.lastIndex, end).matchAll(/\bFROM\s+([A-Za-z][\w-]*)/g)) imports.add(from[1]!);
    clause.lastIndex = end + 1;
  }
  return { modules, imports: [...imports].filter((name) => !modules.includes(name)) };
}

/** A name as its object and its instance: `ifName.3` is `ifName` and `.3`. A name of numbers only keeps its first. */
export function splitInstance(name: string): { base: string; suffix: string } {
  const parts = name.split(".");
  let keep = parts.length;
  while (keep > 1 && /^\d+$/.test(parts[keep - 1]!)) keep -= 1;
  const base = parts.slice(0, keep).join(".");
  return { base, suffix: name.slice(base.length) };
}

/** net-snmp reports import problems on the console instead of throwing. Collect them. */
function captureConsole<T>(fn: () => T): { result: T; messages: string[] } {
  const messages: string[] = [];
  const original = { log: console.log, error: console.error, warn: console.warn };
  const collect = (...args: unknown[]) => messages.push(args.map(String).join(" "));
  console.log = collect;
  console.error = collect;
  console.warn = collect;
  try {
    return { result: fn(), messages };
  } finally {
    Object.assign(console, original);
  }
}

function countObjects(module: Record<string, unknown> | undefined): number {
  if (!module) return 0;
  return Object.values(module).filter((entry) => entry && typeof entry === "object" && "OID" in (entry as object)).length;
}

export class MibService {
  #store: ModuleStore = snmp.createModuleStore();
  #status = new Map<number, MibStatus>();
  readonly #bundledDir: string;

  constructor(private readonly db: Database) {
    const require = createRequire(import.meta.url);
    this.#bundledDir = join(dirname(require.resolve("net-snmp")), "lib", "mibs");
  }

  /** Rebuild the store: base modules, bundled IF-MIB, then custom MIBs in dependency order. */
  reload(): void {
    const store = snmp.createModuleStore();
    for (const file of BUNDLED) {
      captureConsole(() => store.loadFromFile(join(this.#bundledDir, file)));
    }
    const status = new Map<number, MibStatus>();
    let pending = this.list();
    let progress = true;
    while (pending.length > 0 && progress) {
      progress = false;
      const next: MibRow[] = [];
      for (const row of pending) {
        const missing = readMibHeader(row.source).imports.filter((name) => !store.getModuleNames(true).includes(name));
        if (missing.length > 0) {
          next.push(row);
          continue;
        }
        const problem = this.loadInto(store, row.source);
        status.set(row.id, { loaded: !problem, error: problem ?? "" });
        progress = true;
      }
      pending = next;
    }
    for (const row of pending) {
      const loaded = store.getModuleNames(true);
      const missing = readMibHeader(row.source).imports.filter((name) => !loaded.includes(name));
      status.set(row.id, { loaded: false, error: `Needs ${missing.join(", ")}. Import ${missing.length === 1 ? "it" : "them"} first.` });
    }
    this.#store = store;
    this.#status = status;
  }

  /** Load source into store. Returns a problem description, or null. */
  private loadInto(store: ModuleStore, source: string): string | null {
    const dir = mkdtempSync(join(tmpdir(), "nerdpoll-mib-"));
    try {
      // Never the uploaded file's own name. net-snmp keeps what it read by file name, so each file needs one of its own:
      // under a name it has seen, a shorter file would end with what is left of the longer one before it.
      const file = join(dir, `mib-${randomUUID()}.mib`);
      writeFileSync(file, source, { mode: 0o600 });
      const { messages } = captureConsole(() => store.loadFromFile(file));
      const problems = messages.filter((line) => /can ?not|incorrect|error|unexpected/i.test(line));
      return problems.length > 0 ? problems.join(" ").replace(/!+/g, ".").slice(0, 500) : null;
    } catch (error) {
      return error instanceof Error ? error.message.slice(0, 500) : "The MIB could not be parsed.";
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  list(): MibRow[] {
    return this.db.all<MibRow>("SELECT * FROM mibs ORDER BY module_name");
  }

  toPublic(row: MibRow): PublicMib {
    const status = this.#status.get(row.id) ?? { loaded: false, error: "Not loaded yet." };
    return {
      id: row.id,
      moduleName: row.module_name,
      fileName: row.file_name,
      objectCount: row.object_count,
      importedBy: row.imported_by,
      createdAt: row.created_at,
      imports: readMibHeader(row.source).imports,
      loaded: status.loaded,
      error: status.error,
    };
  }

  /** Every module the store can translate with, base and bundled included. */
  moduleNames(): string[] {
    return this.#store.getModuleNames(true).filter((name) => name && name !== "undefined").sort();
  }

  /** Validate and store a MIB file. Throws an invalid error the UI can show. */
  import(fileName: string, source: string, importedBy: string): MibRow {
    if (Buffer.byteLength(source, "utf8") > MAX_MIB_BYTES) httpFail("too_large", "A MIB file can be at most 2 MB.");
    if (source.includes("\0")) httpFail("invalid", "That file is not a text MIB.");
    const header = readMibHeader(source);
    if (header.modules.length === 0) httpFail("invalid", "No MIB module found. A MIB starts with NAME DEFINITIONS ::= BEGIN.");
    if (!/\bEND\s*$/.test(withoutComments(source).trimEnd())) httpFail("invalid", "The MIB has no END statement.");
    const known = this.moduleNames();
    const duplicates = header.modules.filter((name) => known.includes(name));
    if (duplicates.length > 0) httpFail("conflict", `${duplicates.join(", ")} is already loaded. Delete it first to replace it.`);
    const missing = header.imports.filter((name) => !known.includes(name));
    if (missing.length > 0) {
      httpFail("invalid", `This MIB imports ${missing.join(", ")}, which ${missing.length === 1 ? "is" : "are"} not loaded. Import ${missing.length === 1 ? "it" : "them"} first.`, {
        missing,
      });
    }
    const before = new Set(this.#store.getModuleNames(true));
    const problem = this.loadInto(this.#store, source);
    const added = this.#store.getModuleNames(true).filter((name) => !before.has(name));
    if (problem || added.length === 0 || added.includes("undefined")) {
      this.reload();
      httpFail("invalid", `The MIB could not be parsed. ${problem ?? ""}`.trim());
    }
    const objects = added.reduce((sum, name) => sum + countObjects(this.#store.getModule(name) as Record<string, unknown>), 0);
    const { lastInsertRowid } = this.db.run(
      "INSERT INTO mibs (module_name, file_name, source, object_count, imported_by, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      [added.join(", "), fileName.slice(0, 200), source, objects, importedBy, nowIso()],
    );
    this.#status.set(lastInsertRowid, { loaded: true, error: "" });
    logger.info("Imported a MIB", { module: added.join(", "), objects });
    return this.db.get<MibRow>("SELECT * FROM mibs WHERE id = ?", [lastInsertRowid])!;
  }

  delete(id: number): MibRow {
    const row = this.db.get<MibRow>("SELECT * FROM mibs WHERE id = ?", [id]) ?? httpFail("not_found", "MIB not found.");
    const names = row.module_name.split(", ");
    const dependents = this.list().filter((other) => other.id !== id && readMibHeader(other.source).imports.some((name) => names.includes(name)));
    if (dependents.length > 0) {
      httpFail("conflict", `${dependents.map((other) => other.module_name).join(", ")} imports this MIB. Delete ${dependents.length === 1 ? "it" : "them"} first.`);
    }
    this.db.run("DELETE FROM mibs WHERE id = ?", [id]);
    this.reload();
    return row;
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
      const prefix = parts.slice(0, length).join(".");
      try {
        const name = this.#store.translate(prefix, snmp.OidFormat.module) as string | undefined;
        if (name) {
          const rest = parts.slice(length).join(".");
          return { oid: clean, name: rest ? `${name}.${rest}` : name };
        }
      } catch {
        // No translation at this length. Try a shorter prefix.
      }
    }
    return { oid: clean, name: null };
  }

  /** The object name for an exact sysObjectID, when an imported product MIB defines it. */
  productName(sysObjectId: string): string {
    const clean = sysObjectId.trim().replace(/^\./, "");
    if (!clean) return "";
    try {
      const name = this.#store.translate(clean, snmp.OidFormat.module) as string | undefined;
      return name ?? "";
    } catch {
      return "";
    }
  }

  /**
   * The numeric OID for a name: `IF-MIB::ifName`, a bare `ifName` (looked up in
   * every loaded module), or either with an instance suffix such as `sysName.0`.
   */
  resolveName(name: string): string | null {
    const { base, suffix } = splitInstance(name.trim());
    if (!base) return null;
    const exact = this.lookupName(base);
    if (exact) return exact + suffix;
    if (base.includes("::")) return null;
    for (const module of this.moduleNames()) {
      const found = this.lookupName(`${module}::${base}`);
      if (found) return found + suffix;
    }
    return null;
  }

  private lookupName(name: string): string | null {
    try {
      const value = this.#store.translate(name, snmp.OidFormat.oid) as string | undefined;
      return value || null;
    } catch {
      return null;
    }
  }
}
