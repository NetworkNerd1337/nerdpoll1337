import { describe, expect, it } from "vitest";
import { chunksOf, MAX_FILE, missingAfter, readFound, readZip, review, reviewCounts, someOf, textOf, tick, type Found } from "../src/lib/mibFiles";
import type { MibVerdict } from "../src/lib/types";

const MIB = "A-MIB DEFINITIONS ::= BEGIN\nEND\n";
const bytes = (text: string) => new TextEncoder().encode(text);
const found = (path: string, content: Uint8Array | string): Found => {
  const data = typeof content === "string" ? bytes(content) : content;
  return { path, size: data.length, bytes: async () => data };
};

const deflated = async (data: Uint8Array) => new Uint8Array(await new Response(new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer());
const joined = (parts: Uint8Array[]) => new Uint8Array(parts.flatMap((part) => [...part]));

/** A header of a .zip: its numbers by where they stand, two or four bytes each. */
function header(length: number, numbers: [at: number, bytes: 2 | 4, value: number][]): Uint8Array {
  const view = new DataView(new ArrayBuffer(length));
  for (const [at, size, value] of numbers) if (size === 2) view.setUint16(at, value, true);
    else view.setUint32(at, value, true);
  return new Uint8Array(view.buffer);
}

/** A .zip, made by hand, so that the test can also break it. */
async function zip(entries: { name: string; data: Uint8Array; stored?: boolean; flags?: number; method?: number; size?: number }[]): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  const list: Uint8Array[] = [];
  let at = 0;
  for (const { name, data, stored = false, flags = 0, method = stored ? 0 : 8, size = data.length } of entries) {
    const packed = stored ? data : await deflated(data);
    parts.push(header(30, [[0, 4, 0x04034b50], [6, 2, flags], [8, 2, method], [18, 4, packed.length], [22, 4, size], [26, 2, name.length]]), bytes(name), packed);
    list.push(header(46, [[0, 4, 0x02014b50], [8, 2, flags], [10, 2, method], [20, 4, packed.length], [24, 4, size], [28, 2, name.length], [42, 4, at]]), bytes(name));
    at += 30 + name.length + packed.length;
  }
  return joined([...parts, ...list, header(22, [[0, 4, 0x06054b50], [10, 2, entries.length], [16, 4, at]])]);
}

const verdict = (over: Partial<MibVerdict>): MibVerdict => ({ fileName: "a.mib", size: 10, status: "new", modules: ["A-MIB"], objects: 1, lastUpdated: "", error: "", line: null, replaces: [], missing: [], ...over });

describe("reading MIB files in the browser", () => {
  it("takes files, folders, and a .zip, and says why it leaves a file out", async () => {
    const archive = await zip([
      { name: "mibs/B-MIB.my", data: bytes(MIB.replace("A-MIB", "B-MIB")) },
      { name: "mibs/C-MIB", data: bytes(MIB.replace("A-MIB", "C-MIB")), stored: true },
      { name: "mibs/", data: bytes(""), stored: true },
      { name: "__MACOSX/mibs/._B-MIB.my", data: bytes("litter") },
      { name: "inner.zip", data: bytes("PK") },
    ]);
    const read = await readFound([found("vendor/A-MIB.txt", MIB), found("vendor/.DS_Store", "x"), found("vendor/README.txt", "Read me first."), found("vendor/guide.pdf", new Uint8Array([37, 80, 0, 1])), found("vendor/empty.mib", " \n"), found("vendor/broken.mib", "nothing"), found("vendor/all.tar.gz", "x"), found("mibs.zip", archive)]);
    expect(read.files.map((file) => file.fileName)).toEqual(["A-MIB.txt", "broken.mib", "B-MIB.my", "C-MIB"]);
    expect(read.files[2]!.source).toBe(MIB.replace("A-MIB", "B-MIB"));
    expect(read.skipped).toEqual([
      { name: "README.txt", reason: "Not a MIB." },
      { name: "guide.pdf", reason: "Not a MIB: it is not text." },
      { name: "empty.mib", reason: "Empty." },
      { name: "all.tar.gz", reason: "NerdPoll opens .zip files only. Unpack it first." },
      { name: "inner.zip", reason: "A .zip inside a .zip. Unpack it first." },
    ]);
  });

  it("never unpacks a file past the limit, whatever size the .zip claims, and goes on with the others", async () => {
    const huge = await zip([
      { name: "huge.mib", data: new Uint8Array(MAX_FILE + 1).fill(65), size: 10 },
      { name: "locked.mib", data: bytes(MIB), flags: 1 },
      { name: "odd.mib", data: bytes(MIB), method: 93 },
      { name: "fine.mib", data: bytes(MIB) },
    ]);
    const read = await readFound([found("a.zip", huge)]);
    expect(read.files.map((file) => file.fileName)).toEqual(["fine.mib"]);
    expect(read.skipped.map((file) => file.reason)).toEqual(["Larger than 8 MB.", "It has a password. Unpack the .zip first.", "Packed in a way NerdPoll cannot open. Unpack the .zip first."]);
    expect((await readFound([{ path: "big.mib", size: MAX_FILE + 1, bytes: () => Promise.reject(new Error("read")) }])).skipped).toEqual([{ name: "big.mib", reason: "Larger than 8 MB." }]);
  });

  it("says that a .zip is damaged, wherever it is cut or changed", async () => {
    const good = await zip([{ name: "a.mib", data: bytes(MIB) }]);
    expect(() => readZip(bytes("hello"))).toThrow("It is not a .zip file, or it is cut short.");
    for (let cut = 0; cut < good.length; cut += 1) {
      const read = await readFound([found("a.zip", good.slice(0, cut))]);
      expect(read.files, `cut at ${cut}`).toEqual([]);
    }
    for (let at = 0; at < good.length; at += 1) {
      const changed = good.slice();
      changed[at] = changed[at]! ^ 0xff;
      // It never throws and never hangs: the file is read, or left out with a reason.
      const read = await readFound([found("a.zip", changed)]);
      expect(read.files.length + read.skipped.length, `changed at ${at}`).toBeLessThanOrEqual(1);
    }
  });

  it("reads the encodings vendors use", () => {
    expect(textOf(bytes("é"))).toBe("é");
    expect(textOf(new Uint8Array([0xe9]))).toBe("é");
    expect(textOf(new Uint8Array([0xff, 0xfe, 0x41, 0]))).toBe("A");
    expect(textOf(new Uint8Array([0x41, 0]))).toBeNull();
  });

  it("sends requests of about 2 MB, and a larger file alone", () => {
    const file = (size: number) => ({ fileName: "a", source: "x".repeat(size) });
    expect(chunksOf([])).toEqual([]);
    expect(chunksOf([file(1_500_000), file(400_000), file(400_000), file(5_000_000), file(1)]).map((chunk) => chunk.map((item) => item.source.length))).toEqual([[1_500_000, 400_000], [400_000], [5_000_000], [1]]);
    expect(chunksOf(Array.from({ length: 1001 }, () => file(1))).map((chunk) => chunk.length)).toEqual([500, 500, 1]);
  });
});

describe("the review before an import", () => {
  it("ticks what is new, and of two files with the same MIB the newer one", () => {
    const verdicts = [
      verdict({ lastUpdated: "2020-01-01T00:00" }),
      verdict({ fileName: "newer.mib", lastUpdated: "2024-01-01T00:00" }),
      verdict({ status: "older", modules: ["B-MIB"] }),
      verdict({ status: "same", modules: ["C-MIB"] }),
      verdict({ status: "unreadable", modules: [] }),
      verdict({ status: "newer", modules: ["D-MIB"] }),
    ];
    const { rows, ticked } = review(verdicts);
    expect([...ticked].sort()).toEqual([1, 5]);
    expect(rows[0]!.insteadOf).toBe("newer.mib");
    expect([...tick(verdicts, ticked, 0, true)].sort()).toEqual([0, 5]);
    expect([...tick(verdicts, ticked, 5, false)]).toEqual([1]);
    expect(reviewCounts(verdicts)).toBe("2 new · 1 newer · 1 older · 1 already imported · 1 can't be read");
  });

  it("asks only for the modules that no ticked file brings", () => {
    const verdicts = [verdict({ missing: [{ module: "B-MIB", names: 4 }, { module: "C-MIB", names: 1 }] }), verdict({ modules: ["B-MIB"] })];
    expect(missingAfter(verdicts, new Set([0, 1]), verdicts[0]!)).toEqual([{ module: "C-MIB", names: 1 }]);
    expect(missingAfter(verdicts, new Set([0]), verdicts[0]!)).toHaveLength(2);
  });

  it("names a few and counts the rest", () => {
    expect([someOf([]), someOf(["A"]), someOf(["A", "B"]), someOf(["A", "B", "C"]), someOf(["A", "B", "C", "D", "E"])]).toEqual(["", "A", "A and B", "A, B, and C", "A, B, C, and 2 more"]);
  });
});
