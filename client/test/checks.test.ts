import { describe, expect, it } from "vitest";
import { CHECK_GROUPS, CHECK_KIND_LABEL, checkFilters, unlistedText } from "../src/lib/checks";

describe("the Checks page's filters (#257)", () => {
  it("offers every kind once, and keeps what is not a difference apart", () => {
    expect(CHECK_GROUPS.flatMap((group) => group.kinds).sort()).toEqual(Object.keys(CHECK_KIND_LABEL).sort());
    expect(CHECK_GROUPS.at(-1)!.kinds).toEqual(["unseen", "unnamed"]);
    for (const label of Object.values(CHECK_KIND_LABEL)) expect(label.short && label.title).toBeTruthy();
  });

  it("asks the API for one check or one kind, and for every difference otherwise", () => {
    expect(checkFilters("")).toEqual({});
    expect(checkFilters("cabling")).toEqual({ check: "cabling" });
    expect(checkFilters("gateway")).toEqual({ kind: "gateway" });
    expect(checkFilters("made-up")).toEqual({});
  });

  it("says how many findings are not listed", () => {
    expect(unlistedText({ more: 1200, plan: "Plans/HQ.ipplan.json", planName: "HQ addressing", networkName: "HQ" })).toBe("1,200 more findings of HQ addressing for HQ are not listed. NerdPoll keeps the first 500 of each check.");
    expect(unlistedText({ more: 1, plan: "HQ.cablemap.json", planName: "", networkName: "HQ" })).toContain("1 more finding of HQ.cablemap.json for HQ is not listed.");
  });
});
