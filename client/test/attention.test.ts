import { describe, expect, it } from "vitest";
import { ATTENTION, notCheckedText } from "../src/lib/attention";

const attention = { lines: [], notChecked: [], expiringDays: 45, changes: { total: 0, summary: "" } };

describe("the lines of Needs attention (#258)", () => {
  it("say one and many, and open the list they count with its filter", () => {
    expect(ATTENTION.stale.text(1, attention)).toBe("stale device");
    expect(ATTENTION.stale.text(2, attention)).toBe("stale devices");
    expect(ATTENTION.certificates.text(1, { ...attention, expiringDays: 1 })).toBe("certificate expired, or within 1 day of it");
    expect(ATTENTION.certificates.to(attention)).toBe("/crypto?tab=certificates&expires=due45");
    expect(ATTENTION.names.to(attention)).toBe("/devices?tab=hosts&status=suggested");
  });

  it("name what was not checked", () => {
    expect(notCheckedText(["crypto", "plans"])).toBe("Not checked: crypto, plans");
  });
});
