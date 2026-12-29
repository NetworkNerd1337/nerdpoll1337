import { describe, expect, it } from "vitest";
import { addressListErrors, AddressSet, expandTargets, parseTargets } from "../src/discovery/targets.js";

describe("parseTargets", () => {
  it("accepts CIDR blocks, ranges, single addresses, IPv6, and host names", () => {
    const parsed = parseTargets("192.0.2.0/30\n198.51.100.10-12, 203.0.113.5\n2001:db8::1\ncore1.example.com # comment");
    expect(parsed.errors).toEqual([]);
    expect(parsed.hostCount).toBe(2 + 3 + 1 + 1 + 1);
    expect([...expandTargets(parsed.specs, new AddressSet([]))]).toEqual([
      "192.0.2.1",
      "192.0.2.2",
      "198.51.100.10",
      "198.51.100.11",
      "198.51.100.12",
      "203.0.113.5",
      "2001:db8::1",
      "core1.example.com",
    ]);
  });

  it("leaves comments out of text with Windows line ends too", () => {
    const parsed = parseTargets("192.0.2.1 # core\r\n# the branch\r\n192.0.2.2\r\n");
    expect(parsed.errors).toEqual([]);
    expect(parsed.hostCount).toBe(2);
  });

  it("keeps /31 and /32 whole", () => {
    expect(parseTargets("192.0.2.0/31").hostCount).toBe(2);
    expect(parseTargets("192.0.2.9/32").hostCount).toBe(1);
  });

  it("rejects blocks that are too large, misaligned, or malformed", () => {
    expect(parseTargets("10.0.0.0/8").errors[0]).toMatch(/too large/);
    expect(parseTargets("192.0.2.5/24").errors[0]).toMatch(/Did you mean 192\.0\.2\.0\/24/);
    expect(parseTargets("192.0.2.10-5").errors[0]).toMatch(/ends before/);
    expect(parseTargets("300.1.1.1").errors[0]).toMatch(/not a valid/);
    expect(parseTargets("bad host!").errors[0]).toMatch(/not a valid/);
  });

  it("caps the size of one network", () => {
    const parsed = parseTargets("198.18.0.0/16\n198.19.0.0/16");
    expect(parsed.errors.at(-1)).toMatch(/at most 65536/);
  });
});

describe("AddressSet", () => {
  it("excludes addresses and matches scopes", () => {
    const exclusions = AddressSet.fromText("192.0.2.2\n192.0.2.4/31");
    const parsed = parseTargets("192.0.2.0/29");
    expect([...expandTargets(parsed.specs, exclusions)]).toEqual(["192.0.2.1", "192.0.2.3", "192.0.2.6"]);
    const scope = AddressSet.fromText("198.51.100.0/24");
    expect(scope.has("198.51.100.255")).toBe(true);
    expect(scope.has("203.0.113.1")).toBe(false);
  });

  it("validates exclusion text", () => {
    expect(addressListErrors("192.0.2.0/24\n0.0.0.0/0")).toEqual([]);
    expect(addressListErrors("192.0.2.0/33")).toHaveLength(1);
  });
});
