import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dayOf, dayText, relativeTime } from "../src/lib/format";
import { FOLD_KEY, forgetFolds, isOpen, setOpen } from "../src/lib/fold";
import { inSettings, menuSections, settingsLink, settingsPages } from "../src/lib/menu";
import { clampSidebarWidth, readSidebarWidth, SIDEBAR_KEY, sidebarBounds, widthForKey, writeSidebarWidth } from "../src/lib/sidebarWidth";

const kept = new Map<string, string>();
beforeEach(() => {
  kept.clear();
  forgetFolds();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  });
});
afterEach(() => vi.unstubAllGlobals());

const labels = (sections: ReturnType<typeof menuSections>) => sections.map((section) => `${section.title}: ${section.items.map((item) => item.label).join(", ")}`);

describe("the menu", () => {
  it("has three sections, and the settings pages behind one link", () => {
    expect(labels(menuSections("standalone", true, false))).toEqual([
      "Workspace: Dashboard, Devices, Map, Subnets & VLANs, Configurations, Changes",
      "Discovery: Networks, Scans, Credentials, MIBs & vendors",
      "Cryptography: Crypto inventory, CBOM",
    ]);
    // Checks compares with NerdGram's plans, so it shows once there is a connection.
    expect(labels(menuSections("standalone", false, true))[0]).toBe("Workspace: Dashboard, Devices, Map, Subnets & VLANs, Configurations, Changes, Checks");
    expect(settingsPages(true).map((item) => item.label)).toEqual(["Settings & outputs", "Cluster", "Users", "API tokens", "Audit log"]);
    expect(settingsLink("master", true)).toMatchObject({ to: "/settings", label: "Settings" });
    expect(inSettings("/tokens")).toBe(true);
    expect(inSettings("/devices")).toBe(false);
  });

  it("gives a viewer the one settings page they may open, by its name", () => {
    expect(labels(menuSections("standalone", false, false))).toEqual(labels(menuSections("standalone", true, false)));
    expect(settingsLink("standalone", false)).toMatchObject({ to: "/cluster", label: "Cluster" });
  });

  it("holds only what a slave has, in the menu itself", () => {
    expect(labels(menuSections("slave", true, true))).toEqual(["This slave: Cluster, Users, API tokens, Audit log"]);
    expect(settingsLink("slave", true)).toBeNull();
  });
});

describe("the sidebar's width", () => {
  it("stays between 200 pixels and half the window, 560 at most", () => {
    expect(sidebarBounds(1440)).toEqual({ min: 200, max: 560 });
    expect(sidebarBounds(1000)).toEqual({ min: 200, max: 500 });
    expect(sidebarBounds(300)).toEqual({ min: 200, max: 200 });
    expect(clampSidebarWidth(90, 1440)).toBe(200);
    expect(clampSidebarWidth(900, 1000)).toBe(500);
    expect(clampSidebarWidth(Number.NaN, 1440)).toBe(264);
  });

  it("follows the keys", () => {
    expect(widthForKey("ArrowRight", false, 264, 1440)).toBe(280);
    expect(widthForKey("ArrowLeft", true, 300, 1440)).toBe(220);
    expect(widthForKey("Home", false, 400, 1440)).toBe(264);
    expect(widthForKey("Enter", false, 400, 1440)).toBe(264);
    expect(widthForKey("End", false, 264, 1440)).toBe(560);
    expect(widthForKey("Tab", false, 264, 1440)).toBeNull();
  });

  it("is kept in the browser, and a value that makes no sense is the default", () => {
    writeSidebarWidth(320);
    expect(readSidebarWidth()).toBe(320);
    writeSidebarWidth(264);
    expect(kept.has(SIDEBAR_KEY)).toBe(false);
    for (const wrong of ["12", "wide", "9000"]) {
      kept.set(SIDEBAR_KEY, wrong);
      expect(readSidebarWidth()).toBe(264);
    }
  });
});

describe("what is folded", () => {
  it("keeps each card as it was left, and the rest at its default", () => {
    expect(isOpen("settings.feeds", false)).toBe(false);
    expect(isOpen("dashboard.devices", true)).toBe(true);
    setOpen("settings.feeds", true);
    setOpen(["settings.mcp", "dashboard.devices"], false);
    forgetFolds();
    expect(isOpen("settings.feeds", false)).toBe(true);
    expect(isOpen("dashboard.devices", true)).toBe(false);
  });

  it("starts at the defaults when what is stored is not its own", () => {
    for (const wrong of ["{", "[1]", "null", '{"settings.feeds":"yes"}']) {
      kept.set(FOLD_KEY, wrong);
      forgetFolds();
      expect(isOpen("settings.feeds", false)).toBe(false);
    }
  });

  it("works where the browser keeps nothing", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    setOpen("settings.feeds", true);
    expect(isOpen("settings.feeds", false)).toBe(true);
    expect(readSidebarWidth()).toBe(264);
    expect(() => writeSidebarWidth(300)).not.toThrow();
  });
});

describe("dates", () => {
  it("are written one way, and a calendar day never moves", () => {
    expect(dayText("2035-12-31")).toBe(dayOf("2035-12-31T12:00:00Z", "UTC"));
    expect(dayText("2035-12-31")).toMatch(/2035/);
    expect(relativeTime("2026-01-05T12:00:00Z", Date.parse("2026-03-01T12:00:00Z"))).toBe(dayOf("2026-01-05T12:00:00Z"));
  });
});
