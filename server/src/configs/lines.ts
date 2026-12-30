/**
 * Matching lines of a configuration (#275), for the search and the rules. A pattern is plain text in which * stands for
 * any characters, in any case. There are no regular expressions: a pattern is a few indexOf calls on each line, so none
 * can run away. Only masked text (mask.ts) is ever given to these.
 */

/** Runs of spaces and tabs count as one, and none at the ends: devices pad their columns. */
const tidy = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();

export type LineMatcher = (line: string) => boolean;

/** Whether a line holds the pattern (`search`), or is the pattern from its first word to its last (`rule`). */
export function lineMatcher(pattern: string, how: "search" | "rule"): LineMatcher {
  const parts = tidy(pattern).split("*");
  const first = parts[0]!;
  const last = parts.at(-1)!;
  if (how === "search") {
    const wanted = parts.filter((part) => part !== "");
    return (raw) => {
      const line = tidy(raw);
      let at = 0;
      for (const part of wanted) {
        const found = line.indexOf(part, at);
        if (found < 0) return false;
        at = found + part.length;
      }
      return line !== "";
    };
  }
  if (parts.length === 1) return (raw) => tidy(raw) === first;
  const middle = parts.slice(1, -1).filter((part) => part !== "");
  return (raw) => {
    const line = tidy(raw);
    if (line.length < first.length + last.length || !line.startsWith(first) || !line.endsWith(last)) return false;
    const end = line.length - last.length;
    let at = first.length;
    for (const part of middle) {
      const found = line.indexOf(part, at);
      if (found < 0 || found + part.length > end) return false;
      at = found + part.length;
    }
    return true;
  };
}

/** A configuration's lines, without the empty one after the last. */
export const linesOf = (text: string): string[] => text.replace(/\n$/, "").split("\n");

const indentOf = (line: string) => line.length - line.trimStart().length;

/** A part of a configuration: the line numbers (from 1) it holds, and its heading's, or null for the whole. */
export type Part = { heading: number | null; from: number; to: number };

/** Each section whose heading matches: the lines under it that are indented further than it is. */
export function sectionsOf(lines: string[], heading: LineMatcher): Part[] {
  const out: Part[] = [];
  lines.forEach((line, index) => {
    if (!heading(line)) return;
    const indent = indentOf(line);
    let end = index + 1;
    while (end < lines.length && (lines[end]!.trim() === "" || indentOf(lines[end]!) > indent)) end += 1;
    out.push({ heading: index + 1, from: index + 2, to: end });
  });
  return out;
}

export type RuleLines = { must: string[]; mustNot: string[]; section: string };

/** One way a configuration breaks a rule. The numbers are of lines in the backup; its text is not repeated here. */
export type Problem = { kind: "missing" | "present"; pattern: string; section: number | null; line: number | null };
/** nothing: the rule is about sections, and the configuration has none of them. */
export type Verdict = { status: "follows" | "breaks" | "nothing"; problems: Problem[]; more: number };

/** The most ways one configuration keeps of breaking one rule; the rest are counted. */
export const PROBLEMS_MAX = 20;

/** How a configuration stands to a rule. Each section must have, and must not have, the lines by itself. */
export function judge(lines: string[], rule: RuleLines): Verdict {
  const parts = rule.section ? sectionsOf(lines, lineMatcher(rule.section, "rule")) : [{ heading: null, from: 1, to: lines.length }];
  if (parts.length === 0) return { status: "nothing", problems: [], more: 0 };
  const problems: Problem[] = [];
  let count = 0;
  const add = (problem: Problem) => {
    count += 1;
    if (problems.length < PROBLEMS_MAX) problems.push(problem);
  };
  const must = rule.must.map((pattern) => ({ pattern, matches: lineMatcher(pattern, "rule") }));
  const mustNot = rule.mustNot.map((pattern) => ({ pattern, matches: lineMatcher(pattern, "rule") }));
  for (const part of parts) {
    const own = lines.slice(part.from - 1, part.to);
    for (const { pattern, matches } of must) if (!own.some(matches)) add({ kind: "missing", pattern, section: part.heading, line: null });
    for (const { pattern, matches } of mustNot) {
      own.forEach((line, index) => {
        if (matches(line)) add({ kind: "present", pattern, section: part.heading, line: part.from + index });
      });
    }
  }
  return { status: count > 0 ? "breaks" : "follows", problems, more: count - problems.length };
}
