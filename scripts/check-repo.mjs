// Repository checks that run in CI on every pull request.
//
// 1. Relative links in project Markdown point at a file or folder that exists,
//    and a #anchor into a Markdown file names a real heading.
// 2. CHANGELOG.md has a "## Unreleased" section.
// 3. The root, server, and client versions agree (scripts/release-notes.mjs,
//    whose self-check runs here too).
// 4. compose.yaml runs the published :latest image and builds nothing;
//    compose.build.yaml builds nerdpoll1337:local.
// 5. No shell script with pipefail pipes into grep -q. grep stops at the first
//    match, the writer then fails on the closed pipe, and a match counts as none.
//
// Node built-ins only, so it runs before any install step.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { selfCheck as releaseSelfCheck, versionProblems } from "./release-notes.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const skipDirs = new Set(["node_modules", ".git", ".venv", "venv", "dist", "build"]);

function markdownFiles(dir, found = []) {
  for (const name of readdirSync(dir)) {
    if (skipDirs.has(name)) continue;
    const full = join(dir, name);
    const info = statSync(full);
    if (info.isDirectory()) markdownFiles(full, found);
    else if (name.endsWith(".md")) found.push(full);
  }
  return found;
}

/** GitHub's heading anchor: lower case, punctuation dropped, spaces to hyphens. */
export function slugify(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[`*_~[\]()]/g, "")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s/g, "-");
}

/** Headings and inline links, skipping fenced code blocks and inline code. */
export function parseMarkdown(text) {
  const headingIds = new Set();
  const seen = new Map();
  const links = [];
  let fence = null;
  for (const rawLine of String(text).split(/\r?\n/)) {
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(rawLine);
    if (fenceMatch) {
      if (fence === null) fence = fenceMatch[1][0];
      else if (fenceMatch[1][0] === fence) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const heading = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(rawLine);
    if (heading) {
      const base = slugify(heading[1]);
      const count = seen.get(base) ?? 0;
      seen.set(base, count + 1);
      headingIds.add(count === 0 ? base : `${base}-${count}`);
    }
    const line = rawLine.replace(/`[^`]*`/g, "");
    for (const match of line.matchAll(/!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
      links.push(match[1]);
    }
  }
  return { headingIds, links };
}

export function linkProblems(repoRoot) {
  const problems = [];
  const cache = new Map();
  const parsed = (file) => {
    if (!cache.has(file)) cache.set(file, parseMarkdown(readFileSync(file, "utf8")));
    return cache.get(file);
  };
  for (const file of markdownFiles(repoRoot)) {
    const where = relative(repoRoot, file);
    for (const target of parsed(file).links) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
      const [pathPart, anchor] = target.split("#", 2);
      let decoded;
      try {
        decoded = decodeURIComponent(pathPart);
      } catch {
        problems.push(`${where}: bad link ${target}`);
        continue;
      }
      const dest = decoded === "" ? file : resolve(dirname(file), decoded);
      if (!existsSync(dest)) {
        problems.push(`${where}: link ${target} points at a missing path`);
        continue;
      }
      if (anchor && dest.endsWith(".md") && !parsed(dest).headingIds.has(anchor.toLowerCase())) {
        problems.push(`${where}: link ${target} names a heading that does not exist`);
      }
    }
  }
  return problems;
}

export function changelogProblems(repoRoot) {
  const file = join(repoRoot, "CHANGELOG.md");
  if (!existsSync(file)) return ["CHANGELOG.md is missing."];
  return changelogTextProblems(readFileSync(file, "utf8"));
}

/** A bullet above the first section belongs to no release, so no release notes would have it. */
export function changelogTextProblems(text) {
  if (!/^## Unreleased\s*$/m.test(text)) return ["CHANGELOG.md has no '## Unreleased' section."];
  const before = text.slice(0, text.search(/^## /m));
  return /^- /m.test(before) ? ["CHANGELOG.md has a bullet above its first section. Move it under '## Unreleased'."] : [];
}

/** The value of a key of the nerdpoll service, or null. Comments do not count. */
function serviceKey(text, key) {
  const match = new RegExp(`^ {4}${key}:[ \\t]*(.*?)[ \\t]*$`, "m").exec(text);
  return match ? match[1] : null;
}

export function composeProblems(shipped, build) {
  const problems = [];
  if (serviceKey(shipped, "image") !== "ghcr.io/networknerd1337/nerdpoll1337:latest") {
    problems.push("compose.yaml: the image must be ghcr.io/networknerd1337/nerdpoll1337:latest");
  }
  if (serviceKey(shipped, "build") !== null) problems.push("compose.yaml: must not build; that is compose.build.yaml");
  if (serviceKey(build, "image") !== "nerdpoll1337:local") problems.push("compose.build.yaml: the image must be nerdpoll1337:local");
  if (serviceKey(build, "build") === null) problems.push("compose.build.yaml: has no build section");
  return problems;
}

/** Lines of a script with pipefail that pipe into a grep that stops early. */
export function pipeProblems(name, text) {
  if (!/^\s*set\s.*\bpipefail\b/m.test(text)) return [];
  return text.split("\n").flatMap((line, index) =>
    !/^\s*#/.test(line) && /(?<!\|)\|&?\s*grep\s+(?:-\S+\s+)*(?:-[a-zA-Z]*q|--quiet|--silent)/.test(line)
      ? [`${name}:${index + 1}: with pipefail, grep -q in a pipe can miss a match; read the output first, then grep -q <<<"$OUT"`]
      : [],
  );
}

function shellProblems(repoRoot) {
  const scripts = readdirSync(join(repoRoot, "scripts")).filter((name) => name.endsWith(".sh"));
  return scripts.flatMap((name) => pipeProblems(`scripts/${name}`, readFileSync(join(repoRoot, "scripts", name), "utf8")));
}

function selfCheck() {
  if (slugify("Technology stack") !== "technology-stack") throw new Error("self-check: slug");
  if (slugify("Ruleset on `main`.") !== "ruleset-on-main") throw new Error("self-check: slug punctuation");
  const sample = "# A\n## A\n[x](b.md#a-1)\n```\n[skip](nope.md)\n```\n`[skip](nope2.md)`\n";
  const { headingIds, links } = parseMarkdown(sample);
  if (!headingIds.has("a") || !headingIds.has("a-1")) throw new Error("self-check: duplicate headings");
  if (links.length !== 1 || links[0] !== "b.md#a-1") throw new Error("self-check: links in code were read");
  const image = "services:\n  nerdpoll:\n    image: ghcr.io/networknerd1337/nerdpoll1337:latest\n";
  const local = "services:\n  nerdpoll:\n    image: nerdpoll1337:local\n    build:\n      context: .\n";
  if (composeProblems(image, local).length !== 0) throw new Error("self-check: compose files");
  if (composeProblems(local, image).length !== 4) throw new Error("self-check: compose files swapped");
  const piped = 'docker logs x 2>&1 | grep -q "y"\ndocker logs x | grep -i -q y\n';
  if (pipeProblems("a.sh", `set -euo pipefail\n${piped}`).length !== 2) throw new Error("self-check: grep -q in a pipe");
  if (pipeProblems("a.sh", piped).length !== 0) throw new Error("self-check: no pipefail");
  if (pipeProblems("a.sh", 'set -o pipefail\n# x | grep -q y\na || grep -q y <<<"$OUT"\na | grep y\n').length !== 0) throw new Error("self-check: a safe grep");
  if (changelogTextProblems("# Changelog\n\nAbout `## Unreleased`.\n\n## Unreleased\n\n- One.\n").length !== 0) throw new Error("self-check: a good changelog");
  if (changelogTextProblems("# Changelog\n\n- Lost.\n\n## Unreleased\n").length !== 1) throw new Error("self-check: a bullet outside a section");
}

const invoked = Boolean(process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url));
if (invoked) {
  selfCheck();
  releaseSelfCheck();
  const read = (name) => readFileSync(join(root, name), "utf8");
  const problems = [...linkProblems(root), ...changelogProblems(root), ...versionProblems(root), ...composeProblems(read("compose.yaml"), read("compose.build.yaml")), ...shellProblems(root)];
  if (problems.length > 0) {
    console.error("Repository check failed:");
    for (const problem of problems) console.error(`  ${problem}`);
    process.exit(1);
  }
  console.log("Markdown links resolve, CHANGELOG.md has an Unreleased section, the versions agree, the Compose files name the right images, and no script loses a match in a pipe.");
}
