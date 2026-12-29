import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig, REPO_ROOT } from "../src/config.js";
import { codenameOf, readRelease } from "../src/release.js";

describe("the release and its code name", () => {
  it("a patch keeps the name of its minor version, and a version without one has none", () => {
    const names = { "1.6": "Lookout", "1.10": "Beacon" };
    expect(["1.6.0", "1.6.12", "1.10.0"].map((version) => codenameOf(version, names))).toEqual(["Lookout", "Lookout", "Beacon"]);
    expect(["1.5.0", "1.1.0", "1.7.0", "11.6.0", "0.0.0-test", ""].map((version) => codenameOf(version, names))).toEqual(["", "", "", "", "", ""]);
    expect([undefined, null, "Lookout", { "1.6": 7 }].map((bad) => codenameOf("1.6.0", bad))).toEqual(["", "", "", ""]);
  });

  it("reads them from the root package.json, and starts without one", () => {
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as { version: string; codenames: Record<string, string> };
    expect(readRelease()).toEqual({ version: pkg.version, codename: codenameOf(pkg.version, pkg.codenames) });
    const folder = mkdtempSync(join(tmpdir(), "nerdpoll-release-"));
    try {
      expect(readRelease(folder)).toEqual({ version: "0.0.0", codename: "" });
      writeFileSync(join(folder, "package.json"), JSON.stringify({ version: "1.6.3", codenames: { "1.6": "Lookout" } }));
      const release = readRelease(folder);
      expect(loadConfig({}, release.version, release.codename)).toMatchObject({ version: "1.6.3", codename: "Lookout" });
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
