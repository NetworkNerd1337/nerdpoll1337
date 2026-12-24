// The Configuration card (#134): how a backup's change reads in the list, and how a hunk's lines pair up side by side.
import { describe, expect, it } from "vitest";
import { changeText, sideBySide } from "../src/components/ConfigCard";
import type { ConfigDiffLine } from "../src/lib/types";

const same = (n: number, text: string): ConfigDiffLine => ({ kind: "same", from: n, to: n, text });
const removed = (n: number, text: string): ConfigDiffLine => ({ kind: "removed", from: n, to: null, text });
const added = (n: number, text: string): ConfigDiffLine => ({ kind: "added", from: null, to: n, text });

describe("Configuration card (#134)", () => {
  it("says how a backup changed", () => {
    expect(changeText({ added: null, removed: null })).toBe("first backup");
    expect(changeText({ added: 3, removed: 1 })).toBe("+3 −1");
    expect(changeText({ added: 0, removed: 0 })).toBe("secrets only");
  });

  it("puts each removed line beside the line added in its place, and the rest on their own side", () => {
    const rows = sideBySide([
      same(1, "interface Gi0/0/0"),
      removed(2, " description uplink"),
      removed(3, " shutdown"),
      added(2, " description uplink to isp-a.example.net"),
      same(4, "!"),
      added(4, " ip ospf cost 10"),
    ]);
    expect(rows.map((row) => [row.kind, row.left?.text ?? null, row.right?.text ?? null])).toEqual([
      ["same", "interface Gi0/0/0", "interface Gi0/0/0"],
      ["changed", " description uplink", " description uplink to isp-a.example.net"],
      ["removed", " shutdown", null],
      ["same", "!", "!"],
      ["added", null, " ip ospf cost 10"],
    ]);
  });
});
