import { describe, expect, it } from "vitest";
import { CABLE_KINDS, GROUPS_FOR_VIEW, TAG_FACT_LABEL, cableMapList, cablingSummary, groupForView, layoutSummary, lintSummary, networksSummary, tagsSummary } from "../src/lib/nerdgram";
import { TAG_FACTS, type Network } from "../src/lib/types";

const net = (id: number, name: string) => ({ id, name }) as Network;

describe("NerdGram layout choices (#117)", () => {
  it("offers what NerdGram groups by in each view", () => {
    expect(GROUPS_FOR_VIEW.l2).toEqual(["", "site", "role", "platform"]);
    expect(GROUPS_FOR_VIEW.l3).toEqual(["", "vrf", "site", "role"]);
    expect(GROUPS_FOR_VIEW.layered).toEqual([""]);
  });

  it("keeps a grouping the new view takes, and drops one it does not", () => {
    expect(groupForView("l3", "site")).toBe("site");
    expect(groupForView("l3", "platform")).toBe("");
    expect(groupForView("l2", "vrf")).toBe("");
    expect(groupForView("layered", "role")).toBe("");
  });

  it("sums up the layout for the connection's row", () => {
    expect(layoutSummary({ view: "l2", groupBy: "", direction: "LR", includeDown: false })).toBe("Layer 2 (links) · left to right");
    expect(layoutSummary({ view: "l3", groupBy: "vrf", direction: "TD", includeDown: true })).toBe("Layer 3 (subnets) · grouped by VRF · top to bottom · down links drawn");
    expect(layoutSummary({ view: "l2", groupBy: "site", direction: "LR", includeDown: false })).toBe("Layer 2 (links) · grouped by site · left to right");
  });

  it("names the networks a connection sends", () => {
    const networks = [net(1, "HQ"), net(2, "Lab")];
    expect(networksSummary({ allNetworks: true, networkIds: [] }, networks)).toBe("Every network");
    expect(networksSummary({ allNetworks: false, networkIds: [2] }, networks)).toBe("Only Lab");
    expect(networksSummary({ allNetworks: false, networkIds: [] }, networks)).toBe("None of its networks exist any more");
    expect(networksSummary({ allNetworks: false, networkIds: [7, 8] }, [])).toBe("Only 2 networks");
  });
});

describe("NerdPoll tags on NerdGram diagrams (#127)", () => {
  it("names the facts a connection tags, in a fixed order, or none", () => {
    expect(tagsSummary({ tagFacts: ["vendor", "role"] })).toBe("nerdpoll: tags: role, vendor");
    expect(tagsSummary({ tagFacts: [...TAG_FACTS] })).toBe("nerdpoll: tags: role, vendor, stale, crypto, changed");
    expect(tagsSummary({ tagFacts: [] })).toBe("No NerdPoll tags");
  });

  it("shows a tag for each fact that NerdGram takes: no whitespace inside one", () => {
    for (const fact of TAG_FACTS) {
      for (const tag of TAG_FACT_LABEL[fact].example.split(" ")) expect(tag).toMatch(/^nerdpoll:[^\s]{1,190}$/);
    }
  });
});

describe("NerdGram's checks of a diagram (#128)", () => {
  it("says what was found in a few words, or that nothing has been checked", () => {
    expect(lintSummary(null)).toBe("Not checked yet");
    expect(lintSummary({ errors: 0, warnings: 0, messages: [] })).toBe("No problems");
    expect(lintSummary({ errors: 1, warnings: 0, messages: [] })).toBe("1 error");
    expect(lintSummary({ errors: 0, warnings: 2, messages: [] })).toBe("2 warnings");
    expect(lintSummary({ errors: 3, warnings: 1, messages: [] })).toBe("3 errors · 1 warning");
  });
});

describe("cabling against NerdGram's cable maps (#129)", () => {
  it("sums a diagram's checks in a few words", () => {
    const check = (checkedAt: string | null, matched: number, differences: number, unseen: number) => ({ checkedAt, matched, differences, unseen });
    expect(cablingSummary([])).toBe("Not checked");
    expect(cablingSummary([check(null, 0, 0, 0)])).toBe("Not checked yet");
    expect(cablingSummary([check("2026-01-01T00:00:00Z", 12, 0, 0)])).toBe("12 matched · no differences");
    expect(cablingSummary([check("2026-01-01T00:00:00Z", 12, 2, 1), check("2026-01-01T00:00:00Z", 3, 1, 0), check(null, 9, 9, 9)])).toBe("15 matched · 3 differences · 1 not seen");
  });

  it("reads the connection's cable maps one per line, each once", () => {
    expect(cableMapList(" Sites/HQ.cablemap.json\n\nSites/HQ.cablemap.json\nSites/Lab.cablemap.json \n")).toEqual(["Sites/HQ.cablemap.json", "Sites/Lab.cablemap.json"]);
    expect(cableMapList("")).toEqual([]);
  });

  it("lists the kinds in NerdGram's order", () => {
    expect(CABLE_KINDS).toEqual(["different", "port", "missing", "no-port", "incomplete", "unnamed", "unseen"]);
  });
});
