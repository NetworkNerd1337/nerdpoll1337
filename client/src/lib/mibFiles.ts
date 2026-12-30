import type { MibVerdict } from "./types";

// MIB files as a person has them (#286): files, a folder, or a .zip from the vendor. They are read here, in the
// browser, so the server gets text only and never opens an archive.

/** The largest MIB file, as the server has it (`MAX_MIB_BYTES`). */
export const MAX_FILE = 8 * 1024 * 1024;
/** What one choice of files may hold: far more than any vendor's whole set. */
export const MAX_FILES = 3_000;
export const MAX_TEXT = 100 * 1024 * 1024;
const MAX_ZIP = 100 * 1024 * 1024;
const MAX_ENTRIES = 20_000;
/** How much text goes in one request. Proxies often stop a request that is much larger. */
export const CHUNK = 2_000_000;
const CHUNK_FILES = 500;

/** A file someone chose or dropped, before it is read. `path` is where it was in its folder. */
export type Found = { path: string; size: number; bytes: () => Promise<Uint8Array> };
export type MibText = { fileName: string; source: string };
export type Skipped = { name: string; reason: string };
export type Read = { files: MibText[]; skipped: Skipped[] };

const baseName = (path: string) => path.split(/[\\/]/).at(-1) ?? path;
/** What an operating system leaves in folders and archives. */
const isLitter = (path: string) => /(?:^|[\\/])(?:__MACOSX[\\/]|\.[^\\/]*$|Thumbs\.db$|desktop\.ini$)/i.test(path);
const isMibName = (name: string) => /\.(?:mib|my|smi|smiv2)$/i.test(name);
const mb = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;

export const foundFile = (file: File): Found => ({ path: file.webkitRelativePath || file.name, size: file.size, bytes: async () => new Uint8Array(await file.arrayBuffer()) });

/** The text of a file, whichever of the two usual encodings it has. Null for a file that is not text. */
export function textOf(bytes: Uint8Array): string | null {
  const wide = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : null;
  if (wide) return new TextDecoder(wide).decode(bytes);
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** Unpacks what a .zip compressed, and stops once it grows past `limit`: the size the archive gives may be a lie. */
async function inflate(data: Uint8Array, limit: number): Promise<Uint8Array | null> {
  const reader = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
  const whole = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.length;
  }
  return whole;
}

/** The files in a .zip, from the list at its end. Throws with a sentence a person can act on. */
export function readZip(archive: Uint8Array): Found[] {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  let end = archive.length - 22;
  const lowest = Math.max(0, end - 65_535);
  while (end >= lowest && view.getUint32(end, true) !== 0x06054b50) end -= 1;
  if (end < lowest || end < 0) throw new Error("It is not a .zip file, or it is cut short.");
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  if (count === 0xffff || at === 0xffffffff) throw new Error("It is too large. Unpack it, and choose its folder.");
  if (count > MAX_ENTRIES) throw new Error(`It holds more than ${MAX_ENTRIES.toLocaleString("en")} files. Unpack it, and choose the folder with the MIBs.`);
  const found: Found[] = [];
  for (let index = 0; index < count; index += 1) {
    if (at + 46 > archive.length || view.getUint32(at, true) !== 0x02014b50) throw new Error("It is damaged.");
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const packed = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const local = view.getUint32(at + 42, true);
    const path = new TextDecoder().decode(archive.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    if (path.endsWith("/")) continue;
    found.push({
      path,
      size,
      bytes: async () => {
        if (flags & 1) throw new Error("It has a password. Unpack the .zip first.");
        if (local + 30 > archive.length || view.getUint32(local, true) !== 0x04034b50) throw new Error("Damaged in the .zip.");
        const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
        const data = archive.subarray(start, start + packed);
        if (data.length < packed) throw new Error("Damaged in the .zip.");
        if (method === 0) return data;
        if (method !== 8) throw new Error("Packed in a way NerdPoll cannot open. Unpack the .zip first.");
        const whole = await inflate(data, MAX_FILE).catch(() => {
          throw new Error("Damaged in the .zip.");
        });
        if (!whole) throw new Error(`Larger than ${mb(MAX_FILE)}.`);
        return whole;
      },
    });
  }
  return found;
}

/**
 * Reads what was chosen, .zip files included. What is no MIB is left out with the reason, and one bad file never stops
 * the others. A file named as a MIB goes to the server in any case, which says what is wrong with it.
 */
export async function readFound(chosen: Found[]): Promise<Read> {
  const files: MibText[] = [];
  const skipped: Skipped[] = [];
  let total = 0;
  let opened = 0;
  const take = async (item: Found, inZip: boolean) => {
    const name = baseName(item.path);
    const skip = (reason: string) => void skipped.push({ name, reason });
    if (isLitter(item.path)) return;
    if (/\.zip$/i.test(name)) {
      if (inZip) return skip("A .zip inside a .zip. Unpack it first.");
      if (item.size > MAX_ZIP) return skip(`Larger than ${mb(MAX_ZIP)}. Unpack it, and choose its folder.`);
      let inside: Found[];
      try {
        inside = readZip(await item.bytes());
      } catch (problem) {
        return skip(problem instanceof Error ? problem.message : "It cannot be opened.");
      }
      for (const entry of inside) await take(entry, true);
      return;
    }
    if (/\.(?:t?gz|tar|7z|rar|bz2|xz)$/i.test(name)) return skip("NerdPoll opens .zip files only. Unpack it first.");
    if (item.size > MAX_FILE) return skip(`Larger than ${mb(MAX_FILE)}.`);
    if (files.length >= MAX_FILES) return skip(`More than ${MAX_FILES.toLocaleString("en")} files. Import the rest after these.`);
    if (total >= MAX_TEXT || opened >= 5 * MAX_TEXT) return skip(`More than ${mb(MAX_TEXT)} in all. Import the rest after these.`);
    let bytes: Uint8Array;
    try {
      bytes = await item.bytes();
    } catch (problem) {
      return skip(problem instanceof Error ? problem.message : "It cannot be read.");
    }
    opened += bytes.length;
    const source = textOf(bytes);
    if (source === null) return skip("Not a MIB: it is not text.");
    if (source.trim() === "") return skip("Empty.");
    if (!isMibName(name) && !/\bDEFINITIONS\b/.test(source)) return skip("Not a MIB.");
    total += bytes.length;
    files.push({ fileName: name.trim().slice(-200) || "mib.txt", source });
  };
  for (const item of chosen) await take(item, false);
  return { files, skipped };
}

/** What was dropped on the page, with every file of a dropped folder. Call it in the drop event itself: the browser forgets the files after. */
export function droppedFiles(data: DataTransfer): Promise<Found[]> {
  const entries = [...data.items].filter((item) => item.kind === "file").map((item) => ({ entry: item.webkitGetAsEntry?.() ?? null, file: item.getAsFile() }));
  const found: Found[] = [];
  const walk = async (entry: FileSystemEntry): Promise<void> => {
    if (found.length > MAX_ENTRIES) return;
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
      found.push({ ...foundFile(file), path: entry.fullPath });
      return;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    // The browser gives a folder's entries in parts, and an empty one at the end.
    for (;;) {
      const part = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (part.length === 0) return;
      for (const inside of part) await walk(inside);
    }
  };
  return (async () => {
    for (const { entry, file } of entries) {
      if (entry) await walk(entry);
      else if (file) found.push(foundFile(file));
    }
    return found;
  })();
}

/** The files in requests of a size every proxy lets through: a larger file goes alone. */
export function chunksOf<T extends MibText>(files: T[]): T[][] {
  const chunks: T[][] = [];
  let size = Infinity;
  for (const file of files) {
    if (size + file.source.length > CHUNK || chunks.at(-1)!.length >= CHUNK_FILES) {
      chunks.push([]);
      size = 0;
    }
    chunks.at(-1)!.push(file);
    size += file.source.length;
  }
  return chunks;
}

/** A file in the review: what the server said of it, and whether it is to be imported. */
export type Row = { at: number; verdict: MibVerdict; /** The other chosen file that has the same MIB and goes first. */ insteadOf: string };

/** Files with something to import, before a person looks: the new ones and the newer ones. */
const WANTED = new Set<MibVerdict["status"]>(["new", "newer", "changed"]);
export const canImport = (verdict: MibVerdict) => WANTED.has(verdict.status) || verdict.status === "older";

const sameModule = (a: MibVerdict, b: MibVerdict) => a.modules.some((name) => b.modules.includes(name));

/** The review's rows and what is ticked at first. Of two chosen files with the same MIB, the newer one is. */
export function review(verdicts: MibVerdict[]): { rows: Row[]; ticked: Set<number> } {
  const ticked = new Set<number>();
  const holder = new Map<string, number>();
  const order = verdicts.map((_, at) => at).sort((a, b) => verdicts[b]!.lastUpdated.localeCompare(verdicts[a]!.lastUpdated) || a - b);
  const insteadOf = verdicts.map(() => "");
  for (const at of order) {
    const verdict = verdicts[at]!;
    if (!canImport(verdict)) continue;
    const other = verdict.modules.map((name) => holder.get(name)).find((found) => found !== undefined);
    if (other !== undefined) {
      insteadOf[at] = verdicts[other]!.fileName;
      continue;
    }
    for (const name of verdict.modules) holder.set(name, at);
    if (WANTED.has(verdict.status)) ticked.add(at);
  }
  return { rows: verdicts.map((verdict, at) => ({ at, verdict, insteadOf: insteadOf[at]! })), ticked };
}

/** Ticks or unticks a file. Ticking one unticks the others that hold the same MIB: only one of them can be stored. */
export function tick(verdicts: MibVerdict[], ticked: ReadonlySet<number>, at: number, on: boolean): Set<number> {
  const next = new Set(ticked);
  if (!on) next.delete(at);
  else {
    for (const other of ticked) if (sameModule(verdicts[other]!, verdicts[at]!)) next.delete(other);
    next.add(at);
  }
  return next;
}

/** What a file still needs once the ticked files are in: the server checked it with the files of its own request only. */
export function missingAfter(verdicts: MibVerdict[], ticked: ReadonlySet<number>, verdict: MibVerdict): MibVerdict["missing"] {
  const brought = new Set([...ticked].flatMap((at) => verdicts[at]!.modules));
  return verdict.missing.filter(({ module }) => !brought.has(module));
}

/** `3 new · 1 newer · 2 can't be read`, leaving out what is none. */
export function reviewCounts(verdicts: MibVerdict[]): string {
  const words: Record<MibVerdict["status"], string> = { new: "new", newer: "newer", changed: "changed", older: "older", same: "already imported", builtIn: "built in", unreadable: "can't be read" };
  return (Object.keys(words) as MibVerdict["status"][])
    .map((status) => ({ status, count: verdicts.filter((verdict) => verdict.status === status).length }))
    .filter(({ count }) => count > 0)
    .map(({ status, count }) => `${count} ${words[status]}`)
    .join(" · ");
}

/** `A, B, and 4 more`. */
export function someOf(names: string[], most = 3): string {
  if (names.length <= most) return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")}${names.length > 2 ? "," : ""} and ${names.at(-1)}`;
  return `${names.slice(0, most).join(", ")}, and ${names.length - most} more`;
}
