import { describe, expect, it } from "vitest";
import { query } from "../src/lib/api";
import { resolveTheme } from "../src/lib/appearance";
import { carriesVlan, every, initials, isLinkLocal, peerProtocol, relativeTime, speed, switchportText, vlanList } from "../src/lib/format";
import { qrDataUrl } from "../src/lib/qr";

describe("format helpers", () => {
  const now = Date.parse("2026-01-01T12:00:00Z");
  it("describes relative time", () => {
    expect(relativeTime(null)).toBe("—");
    expect(relativeTime("2026-01-01T11:59:50Z", now)).toBe("just now");
    expect(relativeTime("2026-01-01T11:50:00Z", now)).toBe("10 min ago");
    expect(relativeTime("2026-01-01T15:00:00Z", now)).toBe("in 3 h");
    expect(relativeTime("2025-12-30T12:00:00Z", now)).toBe("2 days ago");
  });

  it("formats schedules, speeds, and initials", () => {
    expect(every(1440)).toBe("every day");
    expect(every(240)).toBe("every 4 h");
    expect(every(15)).toBe("every 15 min");
    expect(speed(10000)).toBe("10 Gb/s");
    expect(speed(100)).toBe("100 Mb/s");
    expect(speed(null)).toBe("—");
    expect(initials("Jane", "Doe", "jdoe")).toBe("JD");
    expect(initials("", "", "admin")).toBe("AD");
  });
});

describe("VLAN text", () => {
  const names = new Map([
    [10, "USERS"],
    [99, "NATIVE"],
  ]);
  it("writes VLAN lists and switch ports the way a switch prints them", () => {
    expect(vlanList([40, 10, 20, 31, 30, 32, 10])).toBe("10,20,30-32,40");
    expect(switchportText(null)).toBe("—");
    expect(switchportText({ mode: "access", accessVlan: 10, nativeVlan: null, trunkVlans: null }, names)).toBe("Access 10 (USERS)");
    expect(switchportText({ mode: "access", accessVlan: 20, nativeVlan: null, trunkVlans: null }, names)).toBe("Access 20");
    expect(switchportText({ mode: "trunk", accessVlan: null, nativeVlan: 99, trunkVlans: [10, 20, 21, 22] }, names)).toBe("Trunk 10,20-22 · native 99 (NATIVE)");
    expect(switchportText({ mode: "trunk", accessVlan: null, nativeVlan: null, trunkVlans: null })).toBe("Trunk all VLANs");
    expect(switchportText({ mode: "trunk", accessVlan: null, nativeVlan: 1, trunkVlans: [] })).toBe("Trunk no VLANs · native 1");
  });

  it("knows which VLANs a port carries", () => {
    expect(carriesVlan({ mode: "access", accessVlan: 10, nativeVlan: null, trunkVlans: null }, 10)).toBe(true);
    expect(carriesVlan({ mode: "access", accessVlan: 10, nativeVlan: null, trunkVlans: null }, 20)).toBe(false);
    expect(carriesVlan({ mode: "trunk", accessVlan: null, nativeVlan: 1, trunkVlans: [10] }, 1)).toBe(true);
    expect(carriesVlan({ mode: "trunk", accessVlan: null, nativeVlan: 1, trunkVlans: [10] }, 20)).toBe(false);
    expect(carriesVlan({ mode: "trunk", accessVlan: null, nativeVlan: null, trunkVlans: null }, 4094)).toBe(true);
    expect(carriesVlan(null, 1)).toBe(false);
  });
});

describe("routing peer text", () => {
  it("names OSPF over IPv4 OSPF, and OSPF over IPv6 or by router ID alone OSPFv3", () => {
    expect(peerProtocol({ protocol: "ospf", remoteAddress: "198.51.100.70" })).toBe("OSPF");
    expect(peerProtocol({ protocol: "ospf", remoteAddress: "fe80::67" })).toBe("OSPFv3");
    expect(peerProtocol({ protocol: "ospf", remoteAddress: "" })).toBe("OSPFv3");
    expect(peerProtocol({ protocol: "bgp", remoteAddress: "2001:db8::1" })).toBe("BGP");
  });

  it("tells a link-local address from a global one", () => {
    expect([isLinkLocal("fe80::67"), isLinkLocal("FEBF::1"), isLinkLocal("fec0::1"), isLinkLocal("2001:db8::1"), isLinkLocal("")]).toEqual([true, true, false, false, false]);
  });
});

describe("api query strings", () => {
  it("leaves out empty values", () => {
    expect(query({ page: 2, search: "", vendor: undefined, status: "up" })).toBe("?page=2&status=up");
    expect(query({})).toBe("");
  });
});

describe("appearance", () => {
  it("follows the system only in auto mode", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
    expect(resolveTheme("light", true)).toBe("light");
  });
});

describe("QR codes", () => {
  it("draws an otpauth URI as an inline GIF", () => {
    expect(qrDataUrl("otpauth://totp/NerdPoll1337:admin?secret=JBSWY3DPEHPK3PXP")).toMatch(/^data:image\/gif;base64,/);
  });
});
