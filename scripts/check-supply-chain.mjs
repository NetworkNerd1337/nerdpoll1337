// Supply-chain checks that run in CI on every pull request.
//
// 1. Every `uses:` line in .github/workflows is pinned to a 40-character commit SHA.
// 2. No package.json defines a preinstall, install, or postinstall script.
// 3. Every direct dependency in a listed manifest is on scripts/allowed-dependencies.json,
//    and every allowlisted package is still in its manifest.
//
// Node built-ins only, so it runs before any install step.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const shaPin = /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/;
const installHooks = ["preinstall", "install", "postinstall"];
const skipDirs = new Set(["node_modules", ".git", ".venv", "venv", "dist", "build"]);
const DOCS_LINK = "docs/developing.md#technology-stack";

function filesNamed(dir, test, found = []) {
  let entries = [];
  try {
    entries = readdirSync(dir);
  } catch {
    return found;
  }
  for (const name of entries) {
    if (skipDirs.has(name)) continue;
    const full = join(dir, name);
    let info;
    try {
      info = statSync(full);
    } catch {
      continue;
    }
    if (info.isDirectory()) filesNamed(full, test, found);
    else if (test(name)) found.push(full);
  }
  return found;
}

export function unpinnedUses(text) {
  const problems = [];
  const lines = String(text).split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^\s*-?\s*uses:\s*([^#\s]+)/.exec(lines[index] ?? "");
    if (!match) continue;
    const uses = match[1].replace(/^["']|["']$/g, "");
    if (uses.startsWith("./") || uses.startsWith("docker://")) continue;
    if (!shaPin.test(uses)) problems.push({ line: index + 1, uses });
  }
  return problems;
}

export function installScriptProblems(pkg) {
  const scripts = pkg && typeof pkg.scripts === "object" && pkg.scripts ? pkg.scripts : {};
  return installHooks.filter((name) => Object.prototype.hasOwnProperty.call(scripts, name));
}

export function dependencyNames(pkg, field) {
  const value = pkg && typeof pkg[field] === "object" && pkg[field] ? pkg[field] : {};
  return Object.keys(value).sort();
}

/**
 * allowlist.packages maps a manifest path (relative to the repo root) to
 * { dependencies: [...], devDependencies: [...] }. A manifest that is not
 * listed is only checked for install hooks.
 */
export function allowlistProblems(repoRoot, allowlist) {
  const problems = [];
  const listed = allowlist && typeof allowlist.packages === "object" && allowlist.packages ? allowlist.packages : {};
  for (const [file, entry] of Object.entries(listed)) {
    const full = join(repoRoot, file);
    if (!existsSync(full)) {
      problems.push(`${file} is on the allowlist but does not exist. See ${DOCS_LINK}.`);
      continue;
    }
    let pkg;
    try {
      pkg = JSON.parse(readFileSync(full, "utf8"));
    } catch {
      problems.push(`${file} is not valid JSON.`);
      continue;
    }
    for (const field of ["dependencies", "devDependencies"]) {
      const allowed = new Set(entry?.[field] ?? []);
      const actual = dependencyNames(pkg, field);
      for (const name of actual) {
        if (!allowed.has(name)) problems.push(`${file} ${field} ${name} is not on the allowlist. See ${DOCS_LINK}.`);
      }
      for (const name of allowed) {
        if (!actual.includes(name)) {
          problems.push(`${file} ${field} ${name} is on the allowlist but not in the manifest. See ${DOCS_LINK}.`);
        }
      }
    }
  }
  return problems;
}

function checkRepo(repoRoot) {
  const problems = [];
  const workflowDir = join(repoRoot, ".github", "workflows");
  const workflows = filesNamed(workflowDir, (name) => name.endsWith(".yml") || name.endsWith(".yaml"));
  for (const file of workflows) {
    for (const item of unpinnedUses(readFileSync(file, "utf8"))) {
      problems.push(`${relative(repoRoot, file)}:${item.line} uses ${item.uses} is not a 40-character SHA pin.`);
    }
  }
  for (const file of filesNamed(repoRoot, (name) => name === "package.json")) {
    let pkg;
    try {
      pkg = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      problems.push(`${relative(repoRoot, file)} is not valid JSON.`);
      continue;
    }
    const hooks = installScriptProblems(pkg);
    if (hooks.length > 0) problems.push(`${relative(repoRoot, file)} must not define ${hooks.join(", ")}.`);
  }
  const allowFile = join(repoRoot, "scripts", "allowed-dependencies.json");
  if (!existsSync(allowFile)) {
    problems.push(`scripts/allowed-dependencies.json is missing. See ${DOCS_LINK}.`);
    return problems;
  }
  let allowlist;
  try {
    allowlist = JSON.parse(readFileSync(allowFile, "utf8"));
  } catch {
    problems.push(`scripts/allowed-dependencies.json is not valid JSON. See ${DOCS_LINK}.`);
    return problems;
  }
  problems.push(...allowlistProblems(repoRoot, allowlist));
  return problems;
}

function selfCheck() {
  if (unpinnedUses("      - uses: actions/checkout@v4\n").length !== 1) throw new Error("self-check missed a tag pin");
  const pinned = "      - uses: actions/checkout@0123456789abcdef0123456789abcdef01234567 # v4.4.0\n";
  if (unpinnedUses(pinned).length !== 0) throw new Error("self-check rejected a SHA pin");
  if (unpinnedUses("      - uses: ./.github/actions/local\n").length !== 0) {
    throw new Error("self-check rejected a local action");
  }
  if (unpinnedUses("    uses: owner/repo/.github/workflows/x.yml@main\n").length !== 1) {
    throw new Error("self-check missed an unpinned reusable workflow");
  }
  if (!installScriptProblems({ scripts: { postinstall: "node x" } }).includes("postinstall")) {
    throw new Error("self-check missed postinstall");
  }
  if (installScriptProblems({ scripts: { test: "node --test" } }).length !== 0) {
    throw new Error("self-check flagged an ordinary script");
  }
}

const invoked = Boolean(process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url));
if (invoked) {
  selfCheck();
  const problems = checkRepo(root);
  if (problems.length > 0) {
    console.error("Supply-chain check failed:");
    for (const problem of problems) console.error(`  ${problem}`);
    process.exit(1);
  }
  console.log("Workflow actions are SHA-pinned, direct dependencies are allowlisted, and no package.json install hook was added.");
}
