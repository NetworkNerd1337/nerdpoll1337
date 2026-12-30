/**
 * NerdPoll's own MIB reader (#286). It takes what NerdPoll uses from a MIB file: the names, the object identifiers they
 * are built from, the vendor's name, and the file's date. It never evaluates anything, holds no state between files,
 * and takes a time that grows with the file's length only.
 *
 * Data types, macros, and descriptions are passed over. So a file whose IMPORTS name a module nobody has still reads,
 * and only an object numbered under another module's object needs that module (see index.ts).
 */

/** One part of `{ enterprises foo(9) 1 }`: a number, or a name to look up. Only the first part can be a name. */
export type MibNode = { name: string; kind: MibNodeKind; /** What the first part names, or "" when it is a number. */ parent: string; /** The numbers after the parent. */ arcs: number[] };
export type MibNodeKind = "OBJECT IDENTIFIER" | "OBJECT-TYPE" | "MODULE-IDENTITY" | "OBJECT-IDENTITY" | "NOTIFICATION-TYPE" | "OBJECT-GROUP" | "NOTIFICATION-GROUP" | "MODULE-COMPLIANCE" | "AGENT-CAPABILITIES";

export type MibModule = {
  name: string;
  /** Each module its IMPORTS name, with the symbols taken from it. */
  imports: Map<string, string[]>;
  nodes: Map<string, MibNode>;
  /** ORGANIZATION of its MODULE-IDENTITY, as written. */
  organization: string;
  /** LAST-UPDATED as `YYYY-MM-DDTHH:MM`, or "" when it has none that is a date. */
  lastUpdated: string;
};

export class MibReadError extends Error {
  constructor(
    message: string,
    /** The line the reader stopped at, from 1. */
    readonly line: number | null = null,
  ) {
    super(message);
    this.name = "MibReadError";
  }
}

const MACROS = new Set<string>(["OBJECT-TYPE", "MODULE-IDENTITY", "OBJECT-IDENTITY", "NOTIFICATION-TYPE", "OBJECT-GROUP", "NOTIFICATION-GROUP", "MODULE-COMPLIANCE", "AGENT-CAPABILITIES"]);
/** An OBJECT IDENTIFIER has at most 128 numbers (RFC 2578). */
export const MAX_ARCS = 128;
const NAME = /^[A-Za-z][\w-]*$/;

/** A string, a comment to the end of its line, `::=`, a bracket, or a word. A word stops before `--`. */
const TOKEN = /"[^"]*"?|--[^\r\n]*|::=|[{}(),;]|(?:[^\s{}(),;":-]|-(?!-)|:(?!:=))+/g;

type Token = { text: string; at: number };

function tokens(source: string): Token[] {
  const found: Token[] = [];
  for (const match of source.matchAll(TOKEN)) {
    const text = match[0];
    if (text.startsWith("--")) continue;
    if (text[0] === '"' && (text.length === 1 || !text.endsWith('"'))) throw new MibReadError("A quoted text that starts here never ends.", lineOf(source, match.index));
    found.push({ text, at: match.index });
  }
  return found;
}

function lineOf(source: string, at: number): number {
  let line = 1;
  for (let next = source.indexOf("\n"); next >= 0 && next < at; next = source.indexOf("\n", next + 1)) line += 1;
  return line;
}

/** `202601010000Z` or `9601010000Z`, as `2026-01-01T00:00`. */
function dateOf(text: string): string {
  const match = /^(\d{2}|\d{4})(\d{2})(\d{2})(\d{2})(\d{2})Z?$/i.exec(text.trim());
  if (!match) return "";
  const [, year, month, day, hour, minute] = match;
  if (Number(month) < 1 || Number(month) > 12 || Number(day) < 1 || Number(day) > 31) return "";
  return `${year!.length === 2 ? `19${year}` : year}-${month}-${day}T${hour}:${minute}`;
}

const unquoted = (text: string) => text.slice(1, -1).replace(/\s+/g, " ").trim();

/** Every module a file defines. Throws a MibReadError that says what is wrong, and where. */
export function readMib(source: string): MibModule[] {
  if (source.includes("\0")) throw new MibReadError("This is not a text file.");
  const list = tokens(source);
  const text = (at: number) => list[at]?.text;
  const lineAt = (at: number) => lineOf(source, list[Math.min(at, list.length - 1)]?.at ?? 0);
  const modules: MibModule[] = [];
  let module: MibModule | null = null;
  let startedAt = 0;

  for (let at = 0; at < list.length; at += 1) {
    const word = text(at)!;

    if (!module) {
      if (word !== "DEFINITIONS") continue;
      // NAME DEFINITIONS ::= BEGIN, or with the module's own number: NAME { iso … } DEFINITIONS IMPLICIT TAGS ::= BEGIN.
      let name = at - 1;
      if (text(name) === "}") {
        while (name > at - 64 && name > 0 && text(name) !== "{") name -= 1;
        name -= 1;
      }
      let begin = at + 1;
      while (begin < at + 6 && text(begin) !== "BEGIN") begin += 1;
      if (text(begin) !== "BEGIN" || !NAME.test(text(name) ?? "")) continue;
      module = { name: text(name)!, imports: new Map(), nodes: new Map(), organization: "", lastUpdated: "" };
      startedAt = name;
      at = begin;
      continue;
    }

    if (word === "END") {
      if (modules.some((other) => other.name === module!.name)) throw new MibReadError(`The file defines ${module.name} twice.`, lineAt(startedAt));
      modules.push(module);
      module = null;
      continue;
    }
    if (word === "DEFINITIONS" && text(at + 1) === "::=" && text(at + 2) === "BEGIN") throw new MibReadError(`${module.name} has no END before the next module starts.`, lineAt(at));

    if (word === "IMPORTS") {
      at = readImports(module, at + 1, text);
      continue;
    }
    // NAME MACRO ::= BEGIN … END: how the macros themselves are written, in the SMI's own modules.
    if (text(at + 1) === "MACRO") {
      while (at < list.length && text(at) !== "END") at += 1;
      continue;
    }

    const plain = text(at + 1) === "OBJECT" && text(at + 2) === "IDENTIFIER" && text(at + 3) === "::=";
    const macro = text(at + 1);
    if (!NAME.test(word) || (!plain && !MACROS.has(macro ?? ""))) continue;
    // Forward to what it is set to. Another macro first means this one is broken off: leave it out, and go on after it.
    let equals = plain ? at + 3 : at + 2;
    while (equals < list.length && text(equals) !== "::=" && text(equals) !== "END" && !MACROS.has(text(equals)!)) {
      if (macro === "MODULE-IDENTITY" && !plain) {
        const value = text(equals + 1);
        if (value?.startsWith('"')) {
          if (text(equals) === "LAST-UPDATED") module.lastUpdated ||= dateOf(value.slice(1, -1));
          else if (text(equals) === "ORGANIZATION") module.organization ||= unquoted(value).slice(0, 300);
        }
      }
      equals += 1;
    }
    if (text(equals) !== "::=" || text(equals + 1) !== "{") {
      at = Math.max(at, equals - 2);
      continue;
    }
    const read = readIdentifier(equals + 2, text);
    if (read.value) module.nodes.set(word, { name: word, kind: plain ? "OBJECT IDENTIFIER" : (macro as MibNodeKind), ...read.value });
    at = read.end;
  }

  if (module) throw new MibReadError(`${module.name} has no END, so the file may be cut off.`, lineAt(list.length - 1));
  if (modules.length === 0) throw new MibReadError("No MIB module found. A MIB starts with NAME DEFINITIONS ::= BEGIN.");
  return modules;
}

/** `a, b FROM X c FROM Y;` Returns where it ends. Some files leave out the `;`: then it ends where no other import can start. */
function readImports(module: MibModule, start: number, text: (at: number) => string | undefined): number {
  let names: string[] = [];
  let at = start;
  for (; text(at) !== undefined; at += 1) {
    const word = text(at)!;
    if (word === ";") return at;
    if (word === ",") continue;
    if (word === "FROM") {
      const from = text(at + 1);
      if (!from || !NAME.test(from)) return at;
      const known = module.imports.get(from);
      if (known) known.push(...names);
      else module.imports.set(from, names);
      names = [];
      at += 1;
      // The module's own number may follow its name: FROM X { iso … }.
      if (text(at + 1) === "{") while (text(at + 1) !== undefined && text(at) !== "}") at += 1;
      continue;
    }
    if (word === "END" || (text(at + 1) !== "," && text(at + 1) !== "FROM")) {
      // A name with neither a comma nor FROM after it: another import with its comma left out, or the first definition.
      if (word === "END" || text(at + 1) === "OBJECT" || text(at + 1) === "::=" || text(at + 2) === "::=" || text(at + 1) === "MODULE-IDENTITY" || text(at + 1) === "OBJECT-TYPE") return at - 1;
    }
    names.push(word);
  }
  return at;
}

/** `enterprises 9 }`, `iso org(3) dod(6) }`, `1 3 6 }`. No value when a part after the first has no number. */
function readIdentifier(start: number, text: (at: number) => string | undefined): { value: Pick<MibNode, "parent" | "arcs"> | null; end: number } {
  let parent = "";
  const arcs: number[] = [];
  let good = true;
  let at = start;
  for (; text(at) !== undefined && text(at) !== "}"; at += 1) {
    let part = text(at)!;
    if (part === "::=" || part === "END") return { value: null, end: at - 1 };
    if (part === ",") continue;
    // name(9)
    if (text(at + 1) === "(") {
      const first = at === start;
      const number = text(at + 2);
      if (text(at + 3) !== ")") good = false;
      at += 3;
      // The first name counts when it has one that can be looked up: iso(1), but also { enterprises(1) 9 }.
      if (first && !/^(?:iso|ccitt|itu-t)$/.test(part) && NAME.test(part)) {
        parent = part;
        continue;
      }
      part = number ?? "";
    }
    if (/^\d{1,10}$/.test(part) && Number(part) <= 4_294_967_295) arcs.push(Number(part));
    else if (arcs.length === 0 && !parent && NAME.test(part)) parent = part;
    else good = false;
    if (arcs.length > MAX_ARCS) good = false;
  }
  if (text(at) === undefined || (!parent && arcs.length === 0)) good = false;
  return { value: good ? { parent, arcs } : null, end: at };
}
