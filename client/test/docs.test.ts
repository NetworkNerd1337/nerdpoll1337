import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, describe, expect, it } from "vitest";
import { DocMarkdown } from "../src/components/DocMarkdown";
import { DocsButton } from "../src/components/DocsButton";
import { GUIDES, loadGuide, resolveTarget } from "../src/lib/docs";
import { guideHref, PAGE_DOCS, type DocsPage } from "../src/lib/docsLinks";
import { parseInline, parseMarkdown, slugify, type Block, type Inline } from "../src/lib/markdown";

const guides = new Map<string, { text: string; blocks: Block[] }>();
let checkRepo: { parseMarkdown: (text: string) => { headingIds: Set<string>; links: string[] } };
beforeAll(async () => {
  for (const path of GUIDES) {
    const text = await loadGuide(path);
    guides.set(path, { text, blocks: parseMarkdown(text) });
  }
  const script = new URL("../../scripts/check-repo.mjs", import.meta.url).href;
  checkRepo = await import(/* @vite-ignore */ script);
});

const draw = (markdown: string, path = "docs/features.md", version = "9.9.9") => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(DocMarkdown, { markdown, path, version })));

/** Every block and every piece of text in a guide, however deep. */
function* everyBlock(blocks: Block[]): Generator<Block> {
  for (const block of blocks) {
    yield block;
    if (block.type === "quote") yield* everyBlock(block.blocks);
    if (block.type === "list") for (const item of block.items) yield* everyBlock(item);
  }
}
function* everyInline(items: Inline[]): Generator<Inline> {
  for (const item of items) {
    yield item;
    if ("children" in item) yield* everyInline(item.children);
  }
}
function* inlinesOf(blocks: Block[]): Generator<Inline> {
  for (const block of everyBlock(blocks)) {
    if ("children" in block) yield* everyInline(block.children);
    if (block.type === "table") for (const row of [block.head, ...block.rows]) for (const cell of row) yield* everyInline(cell);
  }
}
const headingIds = (blocks: Block[]) => [...everyBlock(blocks)].flatMap((block) => (block.type === "heading" ? [block.id] : []));

describe("the guides that ship", () => {
  it("are every page the index lists, and the repository's own pages", () => {
    expect(GUIDES).toEqual(expect.arrayContaining(["README.md", "CHANGELOG.md", "SECURITY.md", "docs/README.md"]));
    const listed = [...guides.get("docs/README.md")!.text.matchAll(/^\| \[[^\]]+\]\(([\w-]+\.md)\)/gm)].map((match) => `docs/${match[1]}`);
    expect(listed.length).toBeGreaterThan(25);
    expect(GUIDES.filter((path) => path.startsWith("docs/") && path !== "docs/README.md").sort()).toEqual([...new Set(listed)].sort());
  });

  it("use only the Markdown the docs tab draws", () => {
    // What the parser does not know stays as text. Any of these in a text is Markdown or HTML it did not take.
    const unknown = /\*\*|`|\]\(|!\[|~~|<\/?[a-z][^>]*>|<!--|\[\^|^\[[ x]\] |^\s*\||^(?:---+|===+|\*\*\*+)$|^\[[^\]]+\]: |^ {4}/m;
    for (const [path, { text, blocks }] of guides) {
      const left = [...inlinesOf(blocks)].flatMap((item) => (item.type === "text" && unknown.test(item.text) ? [item.text.slice(0, 80)] : []));
      expect(left, path).toEqual([]);
      expect(text, `${path}: a link's title is not drawn`).not.toMatch(/\]\([^)\s]+ "/);
    }
  });

  it("have the anchors check-repo.mjs checks links against", () => {
    for (const [path, { text, blocks }] of guides) expect(new Set(headingIds(blocks)), path).toEqual(checkRepo.parseMarkdown(text).headingIds);
  });

  it("have only links and pictures that lead somewhere", () => {
    let links = 0;
    let images = 0;
    for (const [path, { text, blocks }] of guides) {
      const found = [...inlinesOf(blocks)];
      for (const item of found) {
        if (item.type === "image") {
          images += 1;
          expect(resolveTarget(path, item.src).kind, `${path}: ${item.src}`).toBe("image");
          expect(item.alt, `${path}: ${item.src}`).not.toBe("");
        }
        if (item.type !== "link") continue;
        links += 1;
        const target = resolveTarget(path, item.href);
        expect(target.kind, `${path}: ${item.href}`).not.toBe("none");
        if (target.kind === "guide" && target.hash) expect(headingIds(guides.get(target.path)!.blocks), `${path}: ${item.href}`).toContain(target.hash);
      }
      // None is lost on the way: the check finds the same links in the text.
      const written = checkRepo.parseMarkdown(text).links;
      expect(found.filter((item) => item.type === "image" || (item.type === "link" && !(item.children[0]?.type === "text" && item.children[0].text === item.href && /^https?:/.test(item.href)))).length, path).toBe(written.length);
    }
    expect(links).toBeGreaterThan(2_000);
    expect(images).toBeGreaterThan(50);
  });

  it("has a section for the Docs button of every page", () => {
    for (const [page, target] of Object.entries(PAGE_DOCS)) {
      const [path = "", hash] = target.split("#");
      expect(GUIDES, page).toContain(path);
      if (hash) expect(headingIds(guides.get(path)!.blocks), page).toContain(hash);
    }
    expect(Object.entries(PAGE_DOCS).filter(([, target]) => target === "docs/README.md").map(([page]) => page)).toEqual(["dashboard"]);
  });

  it("refuses a page that does not ship", async () => {
    for (const path of ["docs/nothing.md", "AGENTS.md", "../README.md", "constructor", ""]) await expect(loadGuide(path), path).rejects.toThrow("not in the guides");
  });
});

describe("the Docs button", () => {
  it("opens the page's guide in a new tab", () => {
    const button = (page: DocsPage) => renderToStaticMarkup(createElement(MemoryRouter, null, createElement(DocsButton, { page })));
    expect(button("map")).toMatch(/^<a (?=[^>]*href="\/docs\/docs\/features\.md#map")(?=[^>]*target="_blank")(?=[^>]*rel="noopener")(?=[^>]*aria-label="Docs")/);
    expect(button("dashboard")).toContain(`href="${guideHref("docs/README.md")}"`);
  });

  it("is what the interface links to: no page sends a reader to the guides on GitHub", () => {
    const sources = import.meta.glob<string>("../src/**/*.tsx", { query: "?raw", import: "default", eager: true });
    expect(Object.entries(sources).flatMap(([name, text]) => (/github\.com\/[^"'`]*\/docs\//.test(text) ? [name] : []))).toEqual([]);
  });
});

describe("where a link leads", () => {
  it("stays in the docs tab for a guide, from the folder of the page it is on", () => {
    expect(resolveTarget("docs/crypto.md", "#ssh")).toEqual({ kind: "guide", path: "docs/crypto.md", hash: "ssh" });
    expect(resolveTarget("docs/crypto.md", "cbom.md#policies")).toEqual({ kind: "guide", path: "docs/cbom.md", hash: "policies" });
    expect(resolveTarget("docs/crypto.md", "../CHANGELOG.md")).toEqual({ kind: "guide", path: "CHANGELOG.md", hash: "" });
    expect(resolveTarget("README.md", "docs/map.md/../users.md")).toEqual({ kind: "guide", path: "docs/users.md", hash: "" });
  });

  it("opens a file that does not ship at the installed version", () => {
    expect(resolveTarget("docs/README.md", "../LICENSE", "1.4.0")).toEqual({ kind: "outside", href: "https://github.com/NetworkNerd1337/nerdpoll1337/blob/v1.4.0/LICENSE" });
    expect(resolveTarget("docs/README.md", "../compose.yaml")).toMatchObject({ href: expect.stringContaining("/blob/main/compose.yaml") });
  });

  it("goes nowhere for anything but the web", () => {
    for (const href of ["javascript:alert(1)", "JavaScript:alert(1)", "data:text/html,x", "vbscript:x", "file:///etc/passwd", "//evil.example/x", "/\\evil.example", "\\\\evil.example", "/api/auth/logout", "../../outside.md", "https:///x"]) expect(resolveTarget("docs/README.md", href), href).toEqual({ kind: "none" });
  });
});

describe("the Markdown", () => {
  it("shows HTML and unsafe links as text", () => {
    const html = draw('<script>alert(1)</script> <img src=x onerror=alert(1)> [here](javascript:alert) ![pic](https://evil.example/x.png)\n\n<div onclick="x">\n\n| a |\n| --- |\n| <b>b</b><br>c |\n');
    expect(html).not.toMatch(/<(?:script|img|div on|b)\b|href=/);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("here pic");
    expect(html).toContain("<td>&lt;b&gt;b&lt;/b&gt;<br/>c</td>");
  });

  it("marks a link that leaves NerdPoll, and keeps a guide's link in the tab", () => {
    expect(draw("[a](https://example.com/)")).toMatch(/<a href="https:\/\/example\.com\/" target="_blank" rel="noopener noreferrer".*opens outside NerdPoll/);
    expect(draw("[a](users.md#roles)")).toMatch(/<a href="\/docs\/docs\/users\.md#roles"(?![^>]*target)[^>]*>a<\/a>/);
  });

  it("reads lists, their code blocks, and lists inside them", () => {
    const list = parseMarkdown("3. One\n   more\n\n   ```bash\n   a\n\n     b\n   ```\n\n4. Two\n   - x\n   - y\n\nAfter");
    expect(list).toMatchObject([
      {
        type: "list",
        ordered: true,
        start: 3,
        tight: false,
        items: [
          [{ type: "paragraph", children: [{ text: "One\nmore" }] }, { type: "code", text: "a\n\n  b" }],
          [{ type: "paragraph" }, { type: "list", ordered: false, tight: true, items: [[{ type: "paragraph" }], [{ type: "paragraph" }]] }],
        ],
      },
      { type: "paragraph", children: [{ text: "After" }] },
    ]);
    expect(draw("- a\n- b")).toBe("<ul><li>a</li><li>b</li></ul>");
    expect(draw("- a\n\n- b")).toBe("<ul><li><p>a</p></li><li><p>b</p></li></ul>");
  });

  it("reads tables with pipes in their text, short rows, and long ones", () => {
    expect(parseMarkdown("| a | b |\n| --- | :-: |\n| `x \\| y` |\n| 1 | 2 | 3 |")).toEqual([
      {
        type: "table",
        head: [[{ type: "text", text: "a" }], [{ type: "text", text: "b" }]],
        rows: [
          [[{ type: "code", text: "x | y" }], []],
          [[{ type: "text", text: "1" }], [{ type: "text", text: "2" }]],
        ],
      },
    ]);
  });

  it("reads marks, codes with marks in them, and bare addresses", () => {
    expect(parseInline("**a `**` b** *c* _d_ e_f_g 2 * 3 \\*")).toEqual([
      { type: "strong", children: [{ type: "text", text: "a " }, { type: "code", text: "**" }, { type: "text", text: " b" }] },
      { type: "text", text: " " },
      { type: "em", children: [{ type: "text", text: "c" }] },
      { type: "text", text: " " },
      { type: "em", children: [{ type: "text", text: "d" }] },
      { type: "text", text: " e_f_g 2 * 3 *" },
    ]);
    expect(parseInline("Open http://127.0.0.1:8790.")).toMatchObject([{ text: "Open " }, { type: "link", href: "http://127.0.0.1:8790" }, { text: "." }]);
  });

  it("numbers headings of the same name, as GitHub does", () => {
    expect(headingIds(parseMarkdown("# A `b` & C\n## A b & c\n## A b & c"))).toEqual(["a-b--c", "a-b--c-1", "a-b--c-2"]);
    expect(slugify("Ruleset on `main`.")).toBe("ruleset-on-main");
  });

  it("reads a long line of marks quickly", () => {
    const started = performance.now();
    for (const mark of ["*", "**a", "[", "`", "_a", "![", "<", "| "]) parseMarkdown(mark.repeat(5_000));
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
