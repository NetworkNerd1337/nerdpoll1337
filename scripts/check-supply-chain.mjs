// Supply-chain checks that run in CI on every pull request.
//
// 1. Every `uses:` line in .github/workflows is pinned to a 40-character commit SHA.
// 2. No package.json defines a preinstall, install, or postinstall script.
// 3. Every package.json is listed in scripts/allowed-dependencies.json. Every
//    direct dependency in it is on that list, and every listed package is still
//    in its manifest.
// 4. Every listed manifest with dependencies has a package-lock.json beside it
//    that matches the manifest. Every package in the lockfile comes from the npm
//    registry with a sha512 integrity hash, carries an allowed license, and,
//    when it declares an install script, is acknowledged in the allowlist
//    (install scripts never run: .npmrc sets ignore-scripts).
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

const NPM_REGISTRY = "https://registry.npmjs.org/";

/** True when an SPDX expression is satisfied by the allowed set. Handles OR, AND, and parentheses. */
export function licenseAllowed(expression, allowed) {
  const text = String(expression ?? "").trim();
  if (!text) return false;
  const tokens = text.replace(/\(/g, " ( ").replace(/\)/g, " ) ").split(/\s+/).filter(Boolean);
  let index = 0;
  const parseOr = () => {
    let value = parseAnd();
    while (tokens[index] === "OR") {
      index += 1;
      const right = parseAnd();
      value = value || right;
    }
    return value;
  };
  const parseAnd = () => {
    let value = parseAtom();
    while (tokens[index] === "AND") {
      index += 1;
      const right = parseAtom();
      value = value && right;
    }
    return value;
  };
  const parseAtom = () => {
    const token = tokens[index];
    index += 1;
    if (token === "(") {
      const value = parseOr();
      if (tokens[index] !== ")") throw new Error("unbalanced license expression");
      index += 1;
      return value;
    }
    return typeof token === "string" && allowed.has(token);
  };
  try {
    const result = parseOr();
    return index === tokens.length && result;
  } catch {
    return false;
  }
}

/** The package name for a lockfile key such as node_modules/a/node_modules/@b/c. */
export function lockPackageName(key) {
  const at = key.lastIndexOf("node_modules/");
  return at === -1 ? key : key.slice(at + "node_modules/".length);
}

/** Problems in one lockfile, given the allowlist. `where` names it in messages. */
export function lockfileProblems(lock, pkg, allowlist, where) {
  const problems = [];
  if (!lock || lock.lockfileVersion !== 3 || typeof lock.packages !== "object" || !lock.packages) {
    return [`${where} is not an npm lockfileVersion 3 file. Run npm install with npm 10 or later.`];
  }
  const rootEntry = lock.packages[""] ?? {};
  for (const field of ["dependencies", "devDependencies"]) {
    const inManifest = dependencyNames(pkg, field).join(",");
    const inLock = dependencyNames(rootEntry, field).join(",");
    if (inManifest !== inLock) problems.push(`${where} ${field} do not match package.json. Run npm install and commit the lockfile.`);
  }
  const licenses = new Set(allowlist.licenses ?? []);
  const devLicenses = new Set([...(allowlist.licenses ?? []), ...(allowlist.devOnlyLicenses ?? [])]);
  const overrides = allowlist.licenseOverrides ?? {};
  const scripts = allowlist.installScripts ?? {};
  for (const [key, entry] of Object.entries(lock.packages)) {
    if (key === "" || !entry || typeof entry !== "object") continue;
    const name = lockPackageName(key);
    if (entry.link) {
      problems.push(`${where} ${name} is a linked package. Only registry packages are allowed.`);
      continue;
    }
    if (typeof entry.resolved !== "string" || !entry.resolved.startsWith(NPM_REGISTRY)) {
      problems.push(`${where} ${name} does not resolve from ${NPM_REGISTRY}. See ${DOCS_LINK}.`);
    }
    if (typeof entry.integrity !== "string" || !entry.integrity.startsWith("sha512-")) {
      problems.push(`${where} ${name} has no sha512 integrity hash.`);
    }
    const license = entry.license ?? overrides[name];
    const allowed = entry.dev ? devLicenses : licenses;
    if (!licenseAllowed(license, allowed)) {
      problems.push(`${where} ${name} has license ${license ?? "(none)"}, which is not allowed${entry.dev ? "" : " for a runtime package"}. See ${DOCS_LINK}.`);
    }
    if (entry.hasInstallScript && !Object.prototype.hasOwnProperty.call(scripts, name)) {
      problems.push(`${where} ${name} declares an install script and is not in installScripts. See ${DOCS_LINK}.`);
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
  const listed = allowlist && typeof allowlist.packages === "object" && allowlist.packages ? allowlist.packages : {};
  for (const file of filesNamed(repoRoot, (name) => name === "package.json")) {
    const where = relative(repoRoot, file).split("\\").join("/");
    if (!Object.prototype.hasOwnProperty.call(listed, where)) {
      problems.push(`${where} is not listed in scripts/allowed-dependencies.json. See ${DOCS_LINK}.`);
    }
  }
  for (const file of Object.keys(listed)) {
    const full = join(repoRoot, file);
    if (!existsSync(full)) continue;
    let pkg;
    try {
      pkg = JSON.parse(readFileSync(full, "utf8"));
    } catch {
      continue;
    }
    const hasDependencies = dependencyNames(pkg, "dependencies").length + dependencyNames(pkg, "devDependencies").length > 0;
    const lockFile = join(dirname(full), "package-lock.json");
    const lockWhere = relative(repoRoot, lockFile).split("\\").join("/");
    if (!existsSync(lockFile)) {
      if (hasDependencies) problems.push(`${file} has dependencies but no package-lock.json. Commit the lockfile.`);
      continue;
    }
    let lock;
    try {
      lock = JSON.parse(readFileSync(lockFile, "utf8"));
    } catch {
      problems.push(`${lockWhere} is not valid JSON.`);
      continue;
    }
    problems.push(...lockfileProblems(lock, pkg, allowlist, lockWhere));
  }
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
  const ok = new Set(["MIT", "ISC"]);
  if (!licenseAllowed("(MIT OR GPL-3.0)", ok) || licenseAllowed("MIT AND GPL-3.0", ok) || licenseAllowed("GPL-3.0", ok) || licenseAllowed("", ok)) {
    throw new Error("self-check license expressions");
  }
  if (lockPackageName("node_modules/a/node_modules/@b/c") !== "@b/c") throw new Error("self-check lock package name");
  const lock = (entry) => ({ lockfileVersion: 3, packages: { "": {}, "node_modules/x": entry } });
  const good = { resolved: `${NPM_REGISTRY}x/-/x-1.0.0.tgz`, integrity: "sha512-AAAA", license: "MIT" };
  if (lockfileProblems(lock(good), {}, { licenses: ["MIT"] }, "t").length !== 0) throw new Error("self-check rejected a good lockfile");
  const bad = [
    { ...good, resolved: "git+https://example.com/x.git" },
    { ...good, integrity: "sha1-AAAA" },
    { ...good, license: "GPL-3.0" },
    { ...good, hasInstallScript: true },
  ];
  for (const entry of bad) {
    if (lockfileProblems(lock(entry), {}, { licenses: ["MIT"] }, "t").length !== 1) throw new Error("self-check missed a bad lockfile entry");
  }
  if (lockfileProblems(lock({ ...good, license: "MPL-2.0", dev: true }), {}, { licenses: ["MIT"], devOnlyLicenses: ["MPL-2.0"] }, "t").length !== 0) {
    throw new Error("self-check rejected a dev-only license on a dev package");
  }
  if (lockfileProblems(lock({ ...good, license: "MPL-2.0" }), {}, { licenses: ["MIT"], devOnlyLicenses: ["MPL-2.0"] }, "t").length !== 1) {
    throw new Error("self-check allowed a dev-only license at runtime");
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
  console.log("Workflow actions are SHA-pinned, every manifest and direct dependency is allowlisted, lockfiles match and resolve from the npm registry with allowed licenses, and no install hook was added.");
}
