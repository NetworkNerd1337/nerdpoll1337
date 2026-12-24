// The line diff behind the Configuration card's comparison (#134): it rebuilds both sides, finds the fewest
// changes, groups them in hunks with three lines of context, and stops past MAX_EDITS.
import { describe, expect, it } from "vitest";
import { MAX_EDITS, diffConfigs, diffLines, lineChanges } from "../src/configs/diff.js";

/** The longest common subsequence's length, the slow way: the fewest changes are a.length + b.length - 2 × this. */
function lcs(a: string[], b: string[]): number {
  const row = Array.from({ length: b.length + 1 }, () => 0);
  for (const x of a) {
    let diagonal = 0;
    for (let j = 1; j <= b.length; j += 1) {
      const above = row[j]!;
      row[j] = x === b[j - 1] ? diagonal + 1 : Math.max(row[j]!, row[j - 1]!);
      diagonal = above;
    }
  }
  return row[b.length]!;
}

/** A small seeded generator, so a failure repeats. */
function random(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
}

describe("configuration diff (#134)", () => {
  it("rebuilds both sides and finds the fewest changes", () => {
    const next = random(7);
    for (let round = 0; round < 300; round += 1) {
      const words = ["interface Gi0/1", " shutdown", " description uplink", "!", "router bgp 64500", " neighbor 192.0.2.1 remote-as 64501"];
      const a = Array.from({ length: Math.floor(next() * 30) }, () => words[Math.floor(next() * words.length)]!);
      const b = Array.from({ length: Math.floor(next() * 30) }, () => words[Math.floor(next() * words.length)]!);
      const lines = diffLines(a, b)!;
      expect(lines.filter((line) => line.kind !== "added").map((line) => line.text)).toEqual(a);
      expect(lines.filter((line) => line.kind !== "removed").map((line) => line.text)).toEqual(b);
      const edits = lines.filter((line) => line.kind !== "same").length;
      expect(edits).toBe(a.length + b.length - 2 * lcs(a, b));
      // Line numbers count each side from 1.
      expect(lines.filter((line) => line.from !== null).map((line) => line.from)).toEqual(a.map((_, i) => i + 1));
      expect(lines.filter((line) => line.to !== null).map((line) => line.to)).toEqual(b.map((_, i) => i + 1));
    }
  });

  it("groups changes in hunks with three lines of context, numbered from where each starts", () => {
    const from = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`);
    const to = [...from];
    to[4] = "line 5 changed";
    to.splice(30, 1);
    const diff = diffConfigs(from.join("\n") + "\n", to.join("\n") + "\n");
    expect(diff).toMatchObject({ added: 1, removed: 2, tooDifferent: false });
    expect(diff.hunks).toHaveLength(2);
    expect(diff.hunks[0]).toMatchObject({ fromStart: 2, toStart: 2 });
    expect(diff.hunks[0]!.lines.map((line) => `${line.kind[0]} ${line.text}`)).toEqual([
      "s line 2",
      "s line 3",
      "s line 4",
      "r line 5",
      "a line 5 changed",
      "s line 6",
      "s line 7",
      "s line 8",
    ]);
    expect(diff.hunks[1]).toMatchObject({ fromStart: 28, toStart: 28 });
    expect(diff.hunks[1]!.lines.map((line) => line.kind).join(",")).toBe("same,same,same,removed,same,same,same");
  });

  it("says when two configurations are the same, and when they are too different to compare", () => {
    expect(diffConfigs("hostname a\n", "hostname a\n")).toEqual({ added: 0, removed: 0, hunks: [], tooDifferent: false });
    expect(diffConfigs("", "hostname a\n")).toMatchObject({ added: 1, removed: 0 });
    const many = (prefix: string) => Array.from({ length: MAX_EDITS }, (_, i) => `${prefix} ${i}`).join("\n");
    expect(diffConfigs(many("a"), many("b"))).toEqual({ added: 0, removed: 0, hunks: [], tooDifferent: true });
    expect(lineChanges(many("a"), many("b"))).toBeNull();
    expect(lineChanges("a\nb\nc\n", "a\nc\nd\n")).toEqual({ added: 1, removed: 1 });
  });

  it("compares two long configurations that differ in a few lines quickly", () => {
    const from = Array.from({ length: 50_000 }, (_, i) => `interface Ethernet${i}\n description port ${i}`).join("\n");
    const to = from.replace("description port 100\n", "description port 100 moved\n").replace("interface Ethernet40000\n", "");
    const started = performance.now();
    expect(lineChanges(from, to)).toEqual({ added: 1, removed: 2 });
    expect(performance.now() - started).toBeLessThan(2000);
  });
});
