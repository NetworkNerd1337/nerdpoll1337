import { describe, expect, it } from "vitest";
import { gapText, unplacedText, usedText } from "../src/lib/subnets";

describe("Subnets & VLANs in words (#274)", () => {
  it("gives a share's two numbers, and one for IPv6", () => {
    expect(usedText({ used: 1200, usable: 65534 })).toBe("1,200 of 65,534");
    expect(usedText({ used: 3, usable: null })).toBe("3");
  });
  it("names a range by its ends, and one address by itself", () => {
    expect(gapText({ from: "192.0.2.2", to: "192.0.2.9", count: 8 })).toBe("192.0.2.2 to 192.0.2.9 (8)");
    expect(gapText({ from: "192.0.2.2", to: "192.0.2.2", count: 1 })).toBe("192.0.2.2");
  });
  it("says what no subnet counts, and nothing when all are counted", () => {
    expect(unplacedText({ outside: 0, ambiguous: 0 })).toBe("");
    expect(unplacedText(undefined)).toBe("");
    expect(unplacedText({ outside: 2, ambiguous: 1 })).toBe("Addresses not counted in any subnet: 2 in no subnet of an interface, and 1 in a subnet that more than one VRF has.");
  });
});
