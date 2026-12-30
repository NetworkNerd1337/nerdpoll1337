import type { ConfigProblem, ConfigRule, ConfigSearch } from "./types";

// The words of the Configurations page (#275).

const count = (value: number, one: string, many: string) => `${value.toLocaleString("en-US")} ${value === 1 ? one : many}`;

/** Which devices a rule covers: `Every device`, or its limits. */
export function coversText(rule: Pick<ConfigRule, "networkName" | "networkId" | "site" | "vendor" | "platform" | "role">): string {
  const parts = [rule.networkId !== null ? `network ${rule.networkName}` : "", rule.site ? `site ${rule.site}` : "", rule.vendor, rule.platform, rule.role ? `role ${rule.role}` : ""].filter(Boolean);
  return parts.length ? parts.join(", ") : "Every device";
}

/** One way a device breaks a rule, in a sentence. */
export function problemWords(problem: ConfigProblem): { say: string; line: string; where: string } {
  const section = problem.section ? `in ${problem.sectionText || "the section"} (line ${problem.section})` : "";
  if (problem.kind === "missing") return { say: "Missing", line: problem.pattern, where: section };
  return { say: `Line ${problem.line} has`, line: problem.text || problem.pattern, where: section };
}

/** What a search read, and what it could not. */
export function searchedText({ searched, withoutBackup }: Pick<ConfigSearch, "searched" | "withoutBackup">): string {
  const without = withoutBackup ? ` ${count(withoutBackup, "device has", "devices have")} no backup, so nothing is said of ${withoutBackup === 1 ? "it" : "them"}.` : "";
  return `Searched the newest backup of ${count(searched, "device", "devices")}.${without}`;
}

/** A rule's lines as someone typed them: one each, without the empty ones. */
export const typedLines = (text: string): string[] =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

/** A search needs two characters besides the stars, as the server says too. */
export const canSearch = (text: string): boolean => text.replace(/[*\s]/g, "").length >= 2;
