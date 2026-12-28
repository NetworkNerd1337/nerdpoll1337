import { describe, expect, it } from "vitest";
import stylesheet from "../src/index.css?raw";

// One look, one behavior (#232): what a page must not do by itself, because a shared part does it the same way everywhere.

const raw = import.meta.glob<string>("../src/**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true });
const sources = Object.entries(raw).map(([path, text]) => ({ name: path.replace("../src/", ""), text: withoutComments(text) }));

/** The light and the dark theme, at the top of the stylesheet: the one place a color is written. */
const THEMES = /^(?::root|html\[data-theme="dark"\]) \{([^}]*)\}/gm;

function withoutComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " ")).replace(/(^|\s)\/\/.*$/gm, "$1");
}

/** Every place that matches, as `file:line`, outside the files that may. */
function places(pattern: RegExp, allowed: string[] = []): string[] {
  return sources
    .filter(({ name }) => !allowed.includes(name))
    .flatMap(({ name, text }) => [...text.matchAll(new RegExp(pattern.source, `${pattern.flags.replace("g", "")}g`))].map((match) => `${name}:${text.slice(0, match.index).split("\n").length}`));
}

describe("one look on every page", () => {
  it("reads every page", () => {
    expect(sources.length).toBeGreaterThan(80);
    expect(stylesheet.length).toBeGreaterThan(100_000);
  });

  it("asks with the themed dialog, never the browser's", () => {
    expect(places(/\b(?:window\.)(?:confirm|alert|prompt)\(|(?<![\w.])(?:alert|prompt)\(/)).toEqual([]);
  });

  it("copies with CopyButton, which says when it did and when it could not", () => {
    expect(places(/navigator\.clipboard|copyText\(|"Copied"/, ["lib/copy.ts", "components/ui.tsx", "lib/cluster.ts", "pages/Cluster.tsx"])).toEqual([]);
    // Cluster has a copyText of its own: what the HA master's copy stands at.
    const cluster = sources.find(({ name }) => name === "pages/Cluster.tsx")!.text;
    expect(cluster).not.toMatch(/navigator\.clipboard|"Copied"/);
  });

  it("downloads with DownloadLink, ExportLink, or ExportMenu, which carry the icon", () => {
    expect(places(/<a\b[^>]*\sdownload[\s=>]/, ["components/ui.tsx"])).toEqual([]);
    expect(places(/Download (?:CSV|as CSV)/)).toEqual([]);
    // A file made in the page has a button: with the same icon.
    for (const { name, text } of sources) {
      if (/\.download = /.test(text)) expect(text, `${name} saves a file, so its button needs <DownloadIcon />`).toContain("<DownloadIcon />");
    }
  });

  it("writes dates with lib/format", () => {
    expect(places(/toLocaleDateString|toLocaleTimeString|new Date\([^)]*\)\.toLocaleString|Intl\.DateTimeFormat/, ["lib/format.ts"])).toEqual([]);
  });

  it("names a filter's empty choice Any, or All for networks and sites", () => {
    expect(places(/<option value="">(?:Every|Everything)\b/)).toEqual([]);
    expect(places(/<option value="">Any (?:network|site)/)).toEqual([]);
  });

  it("shows no value as the same quiet dash in every table", () => {
    expect(places(/(?:\|\||\?\?)\s*"—"\s*\}\s*<\/(?:td|dd)>/)).toEqual([]);
  });

  it("uses the button sizes there are", () => {
    expect(places(/className="btn[^"]*\ssmall\b/)).toEqual([]);
  });

  it("takes every color from the theme's variables", () => {
    const css = withoutComments(stylesheet);
    const rules = css.replace(THEMES, (block) => block.replace(/[^\n]/g, " "));
    const written = rules.split("\n").flatMap((line, at) => (/#[0-9a-f]{3,8}\b(?![^{]*\{)|\b(?:rgba?|hsla?|oklch)\(|:\s*(?:white|black|gr[ae]y)\b/i.test(line) ? [`index.css:${at + 1} ${line.trim()}`] : []));
    expect(written).toEqual([]);
    expect(css).not.toMatch(/accent-color/);
    // The Map's downloaded file stands alone, so it carries its own; the QR code is black on white for the phone that reads it.
    expect(places(/["'`:\s]#[0-9a-f]{6}\b/i, ["pages/Map.tsx"])).toEqual([]);
  });

  it("sets text as NerdGram does", () => {
    const css = withoutComments(stylesheet);
    // Three families, each by its variable: Fraunces for titles and figures, IBM Plex Sans for text, IBM Plex Mono for code.
    expect([...css.matchAll(/^\s+font-family:\s*([^;]+);/gm)].map((match) => match[1]!).filter((family) => !/^(?:var\(--font-(?:display|sans|mono)\)|inherit)$/.test(family))).toEqual([]);
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => ({ selector: match[1]!.trim(), body: match[2]! }));
    // A size in pixels does not follow the browser's text size. Only text drawn in the Map and on the landing page is in its picture's own units.
    expect(rules.filter(({ selector, body }) => /font-size:\s*[\d.]+px/.test(body) && !/^\.(?:map-|tour-switch)/.test(selector)).map(({ selector }) => selector)).toEqual([]);
    // The weights NerdGram uses.
    expect([...css.matchAll(/^\s+font-weight:\s*([^;]+);/gm)].map((match) => match[1]!).filter((weight) => !["400", "500", "600", "650", "700"].includes(weight))).toEqual([]);
    // A label in capitals is small IBM Plex Sans, spaced out, in the menu and everywhere else.
    const capitals = rules.filter(({ selector, body }) => /text-transform:\s*uppercase/.test(body) && !selector.startsWith(".map-"));
    expect(capitals.length).toBeGreaterThan(4);
    for (const { selector, body } of capitals) expect(body.replace(/\s+/g, " "), selector).toMatch(/(?=.*font-size: 0\.72rem;)(?=.*font-weight: 600;)(?=.*letter-spacing: 0\.08em;)/);
    // No page sets a font of its own, but for the Map's downloaded file, which stands alone.
    expect(places(/fontFamily|font-family|fontSize:/, ["pages/Map.tsx"])).toEqual([]);
  });

  it("gives both themes the same variables", () => {
    const css = stylesheet;
    const blocks = [...css.matchAll(THEMES)];
    const names = (block: string) => new Set([...block.matchAll(/^\s*(--[\w-]+):/gm)].map((match) => match[1]!));
    const light = names(blocks[0]![1]!);
    const dark = names(blocks[1]![1]!);
    const shared = ["--radius", "--font-display", "--font-sans", "--font-mono", "--z-modal", "--paper", "--shape-check", "--shape-chevron"];
    expect([...light].filter((name) => !dark.has(name)).sort()).toEqual(shared.sort());
    expect([...dark].filter((name) => !light.has(name))).toEqual([]);
  });
});
