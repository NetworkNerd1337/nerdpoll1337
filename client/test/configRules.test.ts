import { describe, expect, it } from "vitest";
import { canSearch, coversText, problemWords, searchedText, typedLines } from "../src/lib/configRules";

describe("the Configurations page in words (#275)", () => {
  it("says which devices a rule covers", () => {
    const any = { networkId: null, networkName: "", site: "", vendor: "", platform: "", role: "" };
    expect(coversText(any)).toBe("Every device");
    expect(coversText({ ...any, networkId: 3, networkName: "HQ", vendor: "Cisco", role: "switch" })).toBe("network HQ, Cisco, role switch");
  });
  it("says why a device breaks one, with the line as the backup has it", () => {
    expect(problemWords({ kind: "missing", pattern: "access-class * in", section: 8, line: null, sectionText: "line vty 0 4", text: "" })).toEqual({ say: "Missing", line: "access-class * in", where: "in line vty 0 4 (line 8)" });
    expect(problemWords({ kind: "present", pattern: "ip http*", section: null, line: 12, sectionText: "", text: "ip http server" })).toEqual({ say: "Line 12 has", line: "ip http server", where: "" });
    // The backup is gone: the rule's own words stand in.
    expect(problemWords({ kind: "present", pattern: "ip http*", section: null, line: 12, sectionText: "", text: "" }).line).toBe("ip http*");
  });
  it("never says that a device without a backup was searched", () => {
    expect(searchedText({ searched: 1, withoutBackup: 0 })).toBe("Searched the newest backup of 1 device.");
    expect(searchedText({ searched: 1200, withoutBackup: 2 })).toBe("Searched the newest backup of 1,200 devices. 2 devices have no backup, so nothing is said of them.");
  });
  it("takes one line each, and a search of two characters or more", () => {
    expect(typedLines(" a b \n\n\tc\n")).toEqual(["a b", "c"]);
    expect([canSearch("ab"), canSearch("*a *"), canSearch(""), canSearch("a*b")]).toEqual([true, false, false, true]);
  });
});
