// Hardware on a device page (#132): the components as a tree, the counts by kind, and the revisions.
import { describe, expect, it } from "vitest";
import { classCounts, componentTree, labelOf, revisions } from "../src/components/HardwareCard";
import type { Component } from "../src/lib/types";

const part = (fields: Partial<Component> & Pick<Component, "index" | "class">): Component => ({
  parent: 0,
  position: null,
  name: "",
  descr: "",
  model: "",
  serial: "",
  hardwareRev: "",
  firmwareRev: "",
  softwareRev: "",
  manufacturer: "",
  fru: null,
  firstSeenAt: "2026-12-01T00:00:00.000Z",
  lastSeenAt: "2026-12-01T00:00:00.000Z",
  ...fields,
});

const items = [
  part({ index: 1, class: "chassis", model: "C9500-48Y4C" }),
  part({ index: 10001, parent: 1001, class: "port", name: "Te1/1/1", model: "SFP-10G-LR" }),
  part({ index: 2002, parent: 1, class: "powerSupply", name: "PS 2", position: 2 }),
  part({ index: 2001, parent: 1, class: "powerSupply", name: "PS 1", position: 1 }),
  part({ index: 1001, parent: 1, class: "module", name: "Linecard 1" }),
  part({ index: 3001, parent: 999, class: "fan", name: "Fan tray" }),
];

describe("Hardware on a device page (#132)", () => {
  it("lists each part under the one it sits in, in ENTITY-MIB order, and a part whose parent is not listed at the top", () => {
    expect(componentTree(items).map((row) => `${"  ".repeat(row.depth)}${labelOf(row.item)}${row.parentName ? ` < ${row.parentName}` : ""}`)).toEqual([
      "C9500-48Y4C",
      "  Linecard 1 < C9500-48Y4C",
      "    Te1/1/1 < Linecard 1",
      "  PS 1 < C9500-48Y4C",
      "  PS 2 < C9500-48Y4C",
      "Fan tray",
    ]);
    // A part that names itself as its parent is not lost.
    expect(componentTree([part({ index: 5, parent: 5, class: "module", name: "Loop" })]).map((row) => row.item.name)).toEqual(["Loop"]);
  });

  it("counts the kinds, calls a port with a model an optic, and names a part with no name by its description, model, or kind", () => {
    expect(classCounts(items)).toBe("1 chassis · 1 module · 2 power supplies · 1 fan · 1 optic");
    expect(labelOf(part({ index: 7, class: "port", descr: "10G LR" }))).toBe("10G LR");
    expect(labelOf(part({ index: 8, class: "fan" }))).toBe("Fan 8");
    expect(revisions(part({ index: 9, class: "module", hardwareRev: "V02", softwareRev: "17.9" }))).toBe("HW V02 · SW 17.9");
    expect(revisions(part({ index: 9, class: "module" }))).toBe("");
  });
});
