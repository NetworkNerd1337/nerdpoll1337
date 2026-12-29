// The Markdown NerdPoll's guides are written in, read into a tree that DocMarkdown draws as React elements (#243).
// It knows what the guides use and nothing else: what it does not know stays as text, HTML included, and
// client/test/docs.test.ts fails when a guide has any.

export type Inline =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | { type: "strong" | "em"; children: Inline[] }
  | { type: "link"; href: string; children: Inline[] }
  | { type: "image"; src: string; alt: string }
  | { type: "break" };

export type Block =
  | { type: "heading"; level: number; id: string; children: Inline[] }
  | { type: "paragraph"; children: Inline[] }
  | { type: "code"; text: string }
  | { type: "quote"; blocks: Block[] }
  /** A tight list has no blank line between its items: their text stands without the space of a paragraph. */
  | { type: "list"; ordered: boolean; start: number; tight: boolean; items: Block[][] }
  | { type: "table"; head: Inline[][]; rows: Inline[][][] };

const FENCE = /^( *)(`{3,})[^`]*$/;
const HEADING = /^(#{1,6}) +(.*?) *#*$/;
const ITEM = /^( *)([-*]|\d{1,9}\.)( +)(.*)$/;
const COMMENT = /^ *<!--(?:(?!-->).)*--> *$/;
const TABLE_ROW = /^ *\|/;
const TABLE_RULE = /^ *\|(?: *:?-+:? *\|)+ *$/;

/** GitHub's heading anchor, as scripts/check-repo.mjs makes it: a link that check accepts works here too. */
export function slugify(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/<[^>]+>/g, "")
    .replace(/[`*_~[\]()]/g, "")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s/g, "-");
}

export function parseMarkdown(markdown: string): Block[] {
  const seen = new Map<string, number>();
  const headingId = (text: string) => {
    const base = slugify(text);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}-${count}`;
  };
  return parseBlocks(markdown.split(/\r?\n/), headingId);
}

const indent = (line: string) => line.length - line.trimStart().length;
const blank = (line: string | undefined) => line !== undefined && line.trim() === "";
const isOrdered = (marker: string) => /\d/.test(marker);

function parseBlocks(lines: string[], headingId: (text: string) => string): Block[] {
  const blocks: Block[] = [];
  let at = 0;
  while (at < lines.length) {
    const line = lines[at]!;
    if (blank(line) || COMMENT.test(line)) {
      at += 1;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const margin = fence[1]!.length;
      const code: string[] = [];
      at += 1;
      while (at < lines.length && !closes(lines[at]!, fence[2]!)) {
        code.push(lines[at]!.slice(Math.min(margin, indent(lines[at]!))));
        at += 1;
      }
      at += 1;
      blocks.push({ type: "code", text: code.join("\n") });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ type: "heading", level: heading[1]!.length, id: headingId(heading[2]!), children: parseInline(heading[2]!) });
      at += 1;
      continue;
    }
    if (line.startsWith(">")) {
      const quoted: string[] = [];
      while (lines[at]?.startsWith(">")) quoted.push(lines[at++]!.replace(/^> ?/, ""));
      blocks.push({ type: "quote", blocks: parseBlocks(quoted, headingId) });
      continue;
    }
    if (startsTable(lines, at)) {
      const head = cells(line);
      const rows: Inline[][][] = [];
      at += 2;
      while (at < lines.length && TABLE_ROW.test(lines[at]!)) {
        const row = cells(lines[at++]!);
        // As on GitHub: a row has as many cells as the head.
        rows.push(head.map((_, column) => row[column] ?? []));
      }
      blocks.push({ type: "table", head, rows });
      continue;
    }
    if (ITEM.test(line)) {
      const list = readList(lines, at);
      blocks.push({ type: "list", ordered: list.ordered, start: list.start, tight: list.tight, items: list.items.map((item) => parseBlocks(item, headingId)) });
      at = list.end;
      continue;
    }
    const text = [line.trim()];
    at += 1;
    while (at < lines.length && !blank(lines[at]) && !interrupts(lines, at)) text.push(lines[at++]!.trim());
    blocks.push({ type: "paragraph", children: parseInline(text.join("\n")) });
  }
  return blocks;
}

const closes = (line: string, fence: string) => new RegExp(`^ *\`{${fence.length},} *$`).test(line);
const startsTable = (lines: string[], at: number) => TABLE_ROW.test(lines[at]!) && TABLE_RULE.test(lines[at + 1] ?? "");

/** Whether a line ends the paragraph above it without a blank line between them. Of ordered lists, only one that starts at 1 does. */
function interrupts(lines: string[], at: number): boolean {
  const line = lines[at]!;
  const item = ITEM.exec(line);
  return FENCE.test(line) || HEADING.test(line) || line.startsWith(">") || startsTable(lines, at) || (item !== null && (!isOrdered(item[2]!) || item[2] === "1."));
}

function readList(lines: string[], from: number) {
  const first = ITEM.exec(lines[from]!)!;
  const margin = first[1]!.length;
  const ordered = isOrdered(first[2]!);
  const items: string[][] = [];
  let tight = true;
  let at = from;
  /** The next line that is not blank. */
  const next = (index: number) => {
    let found = index;
    while (blank(lines[found])) found += 1;
    return found;
  };
  const sibling = (index: number) => {
    const item = index < lines.length ? ITEM.exec(lines[index]!) : null;
    return item && item[1]!.length < margin + 2 && isOrdered(item[2]!) === ordered ? item : null;
  };
  for (let item = sibling(at); item; item = sibling(at)) {
    const width = item[1]!.length + item[2]!.length + item[3]!.length;
    const body = [item[4]!];
    let fenced = FENCE.test(item[4]!);
    at += 1;
    while (at < lines.length) {
      const line = lines[at]!;
      if (blank(line)) {
        const after = next(at);
        const belongs = after < lines.length && indent(lines[after]!) >= width;
        if (!belongs) {
          if (sibling(after)) {
            tight = false;
            at = after;
          }
          break;
        }
        // A blank line inside a code block says nothing about the list, nor does one inside a list of its own.
        if (!fenced && indent(lines[after]!) < width + 2) tight = false;
        while (at < after) body.push(lines[at++]!.trim());
        continue;
      }
      if (indent(line) >= width) {
        const inner = line.slice(width);
        if (FENCE.test(inner)) fenced = !fenced;
        body.push(inner);
      } else if (ITEM.test(line) || interrupts(lines, at)) break;
      else body.push(line.trim());
      at += 1;
    }
    items.push(body);
  }
  return { ordered, start: ordered ? Number.parseInt(first[2]!, 10) : 1, tight, items, end: at };
}

/** A row's cells. `\|` is a pipe in the text, in code too. */
function cells(line: string): Inline[][] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((cell) => parseInline(cell.trim().replaceAll("\\|", "|")));
}

const CODE_IN = "`[^`]*`";
const INLINE: { pattern: RegExp; make: (match: RegExpExecArray) => Inline }[] = [
  { pattern: /^(`+)(?!`)([\s\S]*?[^`])\1(?!`)/, make: (match) => ({ type: "code", text: match[2]!.replaceAll("\n", " ").replace(/^ (.*[^ ].*) $/, "$1") }) },
  { pattern: /^\\([!-/:-@[-`{-~])/, make: (match) => ({ type: "text", text: match[1]! }) },
  { pattern: /^<br *\/?>/, make: () => ({ type: "break" }) },
  { pattern: /^!\[([^\]]*)\]\(([^()\s]+)\)/, make: (match) => ({ type: "image", src: match[2]!, alt: match[1]! }) },
  { pattern: new RegExp(`^\\[((?:${CODE_IN}|[^\\]\`])*)\\]\\(([^()\\s]+)\\)`), make: (match) => ({ type: "link", href: match[2]!, children: parseInline(match[1]!) }) },
  { pattern: new RegExp(`^\\*\\*(?!\\s)((?:${CODE_IN}|(?!\\*\\*)[^\`])+?)\\*\\*`), make: (match) => ({ type: "strong", children: parseInline(match[1]!) }) },
  { pattern: new RegExp(`^\\*(?![\\s*])((?:${CODE_IN}|[^*\`])+?)\\*`), make: (match) => ({ type: "em", children: parseInline(match[1]!) }) },
  { pattern: /^_(?=\S)([^_`]+)_(?!\w)/, make: (match) => ({ type: "em", children: parseInline(match[1]!) }) },
  { pattern: /^https?:\/\/[^\s<>()`*]*[^\s<>()`*.,:;?!"']/, make: (match) => ({ type: "link", href: match[0], children: [{ type: "text", text: match[0] }] }) },
];

export function parseInline(text: string): Inline[] {
  const found: Inline[] = [];
  const add = (item: Inline) => {
    const last = found.at(-1);
    if (item.type === "text" && last?.type === "text") last.text += item.text;
    else found.push(item);
  };
  let rest = text;
  // A mark or an address starts after a letter only when it is a pair of stars or a code: `snake_case` has no emphasis.
  let inWord = false;
  while (rest) {
    let taken = 0;
    for (const { pattern, make } of INLINE) {
      if (inWord && /^[_h]/.test(rest)) break;
      const match = pattern.exec(rest);
      if (!match) continue;
      add(make(match));
      taken = match[0].length;
      break;
    }
    if (!taken) {
      taken = /^(?:[^\\`<![*_h]+|[\s\S])/.exec(rest)![0].length;
      add({ type: "text", text: rest.slice(0, taken) });
    }
    inWord = /[\p{L}\p{N}]/u.test(rest[taken - 1]!);
    rest = rest.slice(taken);
  }
  return found;
}
