import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import lockfile from "../package-lock.json?raw";
import { AboutBody } from "../src/components/About";
import { bundledThree, type About } from "../src/lib/about";

const draw = (about: About | undefined, three: ReturnType<typeof bundledThree>) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(AboutBody, { about, three })));

describe("the About pop-up (#325)", () => {
  it("lists what is running", () => {
    const html = draw({ version: "9.9.9", codename: "Example", commit: "0123abc", install: "docker" }, bundledThree("0.180.0"));
    expect(html).toContain("<dt>Version</dt><dd>v9.9.9</dd><dt>Code name</dt><dd>Example</dd>");
    expect(html).toContain('href="https://github.com/mrdoob/three.js/releases/tag/r180"');
    expect(html).toContain("Three.js 0.180.0");
    expect(html).toContain("<dd>Docker</dd><dt>Commit</dt><dd><code>0123abc</code></dd>");
  });

  it("leaves out what there is not", () => {
    const html = draw({ version: "9.9.9", codename: "", commit: "", install: "node" }, null);
    expect(html).toContain("<dd>Node.js</dd>");
    expect(html).not.toMatch(/Code name|Three\.js|Commit/);
    // Before the answer, and when there is none, the links still work.
    expect(draw(undefined, null)).toContain("NerdPoll1337 on GitHub");
  });

  it("names three.js exactly when the client depends on it, by the installed version", () => {
    const { packages } = JSON.parse(lockfile) as { packages: Record<string, { version?: string; dependencies?: Record<string, string> }> };
    expect(bundledThree()?.version).toBe(packages[""]!.dependencies!.three && packages["node_modules/three"]!.version);
    expect(bundledThree("")).toBeNull();
    expect(bundledThree("not a version")).toBeNull();
  });
});
