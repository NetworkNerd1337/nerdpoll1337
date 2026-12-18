import { describe, expect, it } from "vitest";
import { query } from "../src/lib/api";
import { resolveTheme } from "../src/lib/appearance";
import { every, initials, relativeTime, speed } from "../src/lib/format";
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
