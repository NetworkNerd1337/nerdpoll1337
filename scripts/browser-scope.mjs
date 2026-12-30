// Which browser tests a change needs: none, quick, or full. The CI job
// `browser scope` runs it. Node built-ins only, before any install.
//
// - full: every row of docs/acceptance.md.
// - quick: the tests tagged @quick, which work without the others.
// - none: no browser test.
//
// A release tag always gets full, and so does a pull request with the label
// "full browser tests". A push to main gets none: its pull request ran them.
// Otherwise the files a pull request changes decide, and the one that needs
// the most wins. A path no rule below knows gets full, so a new kind of file is
// never tested too little by accident. docs/developing.md has the same rules.
//
//   node scripts/browser-scope.mjs                 in CI, from the event
//   node scripts/browser-scope.mjs <base>          what this checkout would get against <base>, such as origin/main

import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";

export const FULL_LABEL = "full browser tests";
/** A client file that at least this many pages use is shared by many pages. */
export const MANY_PAGES = 5;

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** What needs the full set, and why. */
const FULL = [
  [/^e2e\//, "the browser tests"],
  [/^\.github\/workflows\/(ci|browser-tests)\.yml$|^scripts\/browser-scope\.mjs$/, "how the browser tests run"],
  [/^server\/test\/(?!.*\.test\.ts$)/, "the lab the browser tests use"],
  [/(^|\/)(package(-lock)?\.json|\.npmrc)$/, "packages"],
  [/^server\/src\/(security|auth|users|tokens|credentials|https|cluster|agent)\//, "sign-in and security"],
  [/^server\/src\/db\//, "the database"],
  [/^server\/src\/[^/]+\.ts$/, "server code every page uses"],
  [/^client\/src\/[^/]+$/, "client code every page uses"],
];

/** What needs none: the guides, and GitHub's settings. */
const NONE = [/^docs\//, /^[^/]+\.md$/, /^LICENSE$/, /^\.github\//];

/** Ordinary code, and files the browser tests do not use but that are not docs. */
const QUICK = [/^client\/src\//, /^server\/src\//, /^(client|server)\/test\/.*\.test\.ts$/, /^scripts\//, /^(Dockerfile|\.dockerignore|\.gitignore|compose(\.build)?\.yaml)$/];

/** The relative imports a source file has at run time. A type import is not one. */
export function imports(source) {
  return [...source.matchAll(/^(?:import|export)\s+(?!type\b)(?:[^"';]*?\bfrom\s*)?["'](\.[^"']+)["']/gm)].map((match) => match[1]);
}

/**
 * How many pages use each client file, directly or through another file. The
 * files App.tsx uses around the pages, such as the menu, count for every page.
 * `sources` maps each path to its text.
 */
export function pageCounts(sources) {
  const resolve = (from, target) => {
    const base = posix.join(posix.dirname(from), target);
    return [base, `${base}.ts`, `${base}.tsx`].find((path) => sources.has(path));
  };
  const isPage = (path) => path.startsWith("client/src/pages/");
  const used = (start, enter) => {
    const seen = new Set([start]);
    for (const path of seen) for (const target of imports(sources.get(path))) {
      const file = resolve(path, target);
      if (file && enter(file)) seen.add(file);
    }
    return seen;
  };
  const counts = new Map();
  for (const page of [...sources.keys()].filter(isPage)) {
    for (const file of used(page, () => true)) counts.set(file, (counts.get(file) ?? 0) + 1);
  }
  if (sources.has("client/src/App.tsx")) for (const file of used("client/src/App.tsx", (path) => !isPage(path))) counts.set(file, Infinity);
  return counts;
}

/** The set one path needs, and why. */
export function scopeOf(path, counts) {
  const full = FULL.find(([pattern]) => pattern.test(path));
  if (full) return { set: "full", why: full[1] };
  if (NONE.some((pattern) => pattern.test(path))) return { set: "none", why: "docs or GitHub settings" };
  if (!QUICK.some((pattern) => pattern.test(path))) return { set: "full", why: "no rule knows this path" };
  const pages = counts.get(path) ?? 0;
  if (pages >= MANY_PAGES) return { set: "full", why: pages === Infinity ? "client code every page uses" : `client code ${pages} pages use` };
  return { set: "quick", why: "ordinary code" };
}

const ORDER = ["none", "quick", "full"];

/** The set a list of changed paths needs, and the first path that needs it. */
export function scopeOfAll(paths, counts) {
  if (paths.length === 0) return { set: "full", why: "no changed file was found" };
  let most = { set: "none", why: "only docs or GitHub settings changed" };
  for (const path of paths) {
    const { set, why } = scopeOf(path, counts);
    if (ORDER.indexOf(set) > ORDER.indexOf(most.set)) most = { set, why: `${path}: ${why}` };
  }
  return most;
}

/** The set for an event of GitHub's. `changed` gives a pull request's paths. */
export function scopeOfEvent({ event, refType, labels }, changed, counts) {
  if (event === "pull_request") {
    if (labels.includes(FULL_LABEL)) return { set: "full", why: `the pull request has the label "${FULL_LABEL}"` };
    return scopeOfAll(changed(), counts());
  }
  if (event === "push" && refType === "branch") return { set: "none", why: "the pull request ran them before it merged" };
  if (event === "push" && refType === "tag") return { set: "full", why: "a release" };
  return { set: "full", why: `the event ${event}` };
}

function selfCheck() {
  const expect = (name, got, want) => {
    if (got !== want) throw new Error(`self-check: ${name} gave ${got}, not ${want}`);
  };
  const app = "client/src/App.tsx";
  const page = (name) => `client/src/pages/${name}.tsx`;
  const sources = new Map([
    [app, `import { Menu } from "./components/Menu";\nimport { A } from "./pages/A";\n`],
    ["client/src/components/Menu.tsx", ""],
    ["client/src/components/One.tsx", ""],
    ["client/src/components/Shared.tsx", `import {\n  deep,\n} from "../lib/deep";\n`],
    ["client/src/lib/deep.ts", ""],
    ["client/src/lib/types.ts", ""],
    ...["A", "B", "C", "D", "E"].map((name) => [page(name), `import { Shared } from "../components/Shared";\nimport type { T } from "../lib/types";\n`]),
  ]);
  sources.set(page("A"), `${sources.get(page("A"))}import { One } from "../components/One";\n`);
  const counts = pageCounts(sources);
  for (const [paths, want] of [
    [["docs/crypto.md", "docs/images/map.png", "README.md", ".github/dependabot.yml", ".github/workflows/release.yml"], "none"],
    [["client/src/components/One.tsx", page("A"), "client/src/lib/types.ts", "docs/crypto.md"], "quick"],
    [["server/src/crypto/tls.ts", "server/test/crypto.test.ts", "Dockerfile", "scripts/docker-smoke.sh"], "quick"],
    [["client/src/components/Menu.tsx"], "full"],
    [["client/src/components/Shared.tsx"], "full"],
    [["client/src/lib/deep.ts"], "full"],
    [["client/src/index.css"], "full"],
    [["server/src/app.ts"], "full"],
    [["server/src/auth/routes.ts"], "full"],
    [["server/src/db/migrations.ts"], "full"],
    [["server/test/lab.ts"], "full"],
    [["package.json"], "full"],
    [["client/package-lock.json"], "full"],
    [["e2e/tests/lab.ts"], "full"],
    [[".github/workflows/ci.yml"], "full"],
    [["docs/crypto.md", "something/new.txt"], "full"],
    [[], "full"],
  ]) expect(paths.join(", ") || "no path", scopeOfAll(paths, counts).set, want);
  const event = (event, refType, labels = []) => scopeOfEvent({ event, refType, labels }, () => ["docs/crypto.md"], () => counts).set;
  expect("a docs pull request", event("pull_request", "branch", ["bug"]), "none");
  expect("the label", event("pull_request", "branch", [FULL_LABEL]), "full");
  expect("a push to main", event("push", "branch"), "none");
  expect("a release tag", event("push", "tag"), "full");
  expect("any other event", event("workflow_dispatch", "branch"), "full");
}

const git = (...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

/** The client's source files by path, for pageCounts. */
function clientSources() {
  const folder = join(root, "client", "src");
  const sources = new Map();
  for (const name of readdirSync(folder, { recursive: true })) {
    const file = join(folder, name);
    if (/\.tsx?$/.test(name) && existsSync(file) && statSync(file).isFile()) sources.set(posix.join("client/src", name.split("\\").join("/")), readFileSync(file, "utf8"));
  }
  return sources;
}

/** Paths changed from `base`, a rename as both its names. */
const changedSince = (...range) => git("diff", "-z", "--no-renames", "--name-only", ...range).split("\0").filter(Boolean);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  selfCheck();
  const base = process.argv[2];
  const counts = () => pageCounts(clientSources());
  let result;
  if (base) {
    const untracked = git("ls-files", "-z", "--others", "--exclude-standard").split("\0").filter(Boolean);
    result = scopeOfAll([...changedSince(git("merge-base", base, "HEAD").trim()), ...untracked], counts());
  } else if (process.env.EVENT) {
    // On a pull request the checkout is GitHub's merge commit: its first parent is the base branch.
    result = scopeOfEvent({ event: process.env.EVENT, refType: process.env.REF_TYPE, labels: JSON.parse(process.env.LABELS || "null") ?? [] }, () => changedSince("HEAD^1", "HEAD"), counts);
  } else {
    console.error("Name the branch to compare with, such as: node scripts/browser-scope.mjs origin/main");
    process.exit(1);
  }
  console.log(`Browser tests: ${result.set} (${result.why})`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `set=${result.set}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `Browser tests: **${result.set}** (${result.why})\n`);
}
