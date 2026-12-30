// Acceptance gate. Runs in CI on every pull request. Node built-ins only.
//
// Every row of docs/acceptance.md is a browser test in e2e/tests/ whose title
// starts with the row's ID (`test("D3 the device table ...")`), and every
// browser test is a row:
//
// 1. A row without a test fails, so a feature cannot be listed and not checked.
// 2. A test without a row fails, so the checklist says what the suite checks.
// 3. An ID used twice, in the list or in the tests, fails.
// 4. A skipped, focused, or "fixme" test fails: a gate that can be switched off
//    is not a gate. Fix the test or the app instead.
// 5. A row outside a table of rows (| ID | Check | Server test |) fails: it
//    would break the table it landed in, and nobody would find it.
// 6. A group of the full set (e2e/groups.json) that CI does not run fails: its
//    tests would be left out of a green run.
//
// The suite itself runs in the CI job `e2e` against the lab (server/test/lab.ts).

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const problems = [];

/** Row IDs of the checklist, in order. */
export function rowIds(markdown) {
  return [...markdown.matchAll(/^\| ([A-Z]\d+) \|/gm)].map((match) => match[1]);
}

/** Row IDs that are not in a table of rows, which starts with the heads ID, Check, and Server test. */
export function strayRows(markdown) {
  const stray = [];
  let table = "";
  for (const line of markdown.split("\n")) {
    if (!line.startsWith("|")) table = "";
    else table ||= line;
    const id = /^\| ([A-Z]\d+) \|/.exec(line)?.[1];
    if (id && table !== "| ID | Check | Server test |") stray.push(id);
  }
  return stray;
}

function selfCheck() {
  const rows = "| ID | Check | Server test |\n| --- | --- | --- |\n| A1 | x | \u2014 |\n";
  if (strayRows(`${rows}\n| What | Value |\n| --- | --- |\n| Key | k |\n`).length) throw new Error("self-check: a row in its table");
  if (strayRows(`| What | Value |\n| --- | --- |\n| Key | k\n| A2 | x | \u2014 |\n\n${rows}`).join() !== "A2") throw new Error("self-check: a row in another table");
}

/** The ID at the start of each test title in a spec file, and any test switched off. */
export function testIds(source) {
  const ids = [];
  const titles = [...source.matchAll(/\btest\(\s*(["'`])(.*?)\1/g)].map((match) => match[2]);
  for (const title of titles) {
    const id = /^([A-Z]\d+) /.exec(title)?.[1];
    ids.push(id ?? `(no ID) ${title}`);
  }
  const off = [...source.matchAll(/\btest(?:\.describe)?\.(skip|only|fixme)\b/g)].map((match) => match[1]);
  return { ids, off };
}

selfCheck();
const checklist = readFileSync(join(root, "docs", "acceptance.md"), "utf8");
const rows = rowIds(checklist);
if (rows.length === 0) problems.push("docs/acceptance.md has no rows (| ID | ... |).");

for (const id of strayRows(checklist)) problems.push(`${id} is not in a table with the columns ID, Check, and Server test in docs/acceptance.md.`);

const testsDir = join(root, "e2e", "tests");
const tests = new Map();
for (const file of readdirSync(testsDir).filter((name) => name.endsWith(".spec.ts")).sort()) {
  const { ids, off } = testIds(readFileSync(join(testsDir, file), "utf8"));
  for (const word of off) problems.push(`e2e/tests/${file}: test.${word} is not allowed. Fix the test or the app.`);
  for (const id of ids) {
    if (id.startsWith("(no ID)")) {
      problems.push(`e2e/tests/${file}: the test "${id.slice(8)}" does not start with a checklist ID like "D3 ".`);
      continue;
    }
    if (tests.has(id)) problems.push(`${id} has two tests: e2e/tests/${tests.get(id)} and e2e/tests/${file}.`);
    else tests.set(id, file);
  }
}

const seen = new Set();
for (const id of rows) {
  if (seen.has(id)) problems.push(`${id} is listed twice in docs/acceptance.md.`);
  seen.add(id);
  if (!tests.has(id)) problems.push(`${id} is in docs/acceptance.md but no browser test in e2e/tests/ starts with "${id} ".`);
}
for (const [id, file] of tests) {
  if (!seen.has(id)) problems.push(`e2e/tests/${file}: ${id} is not a row of docs/acceptance.md. Add the row or rename the test.`);
}

// The groups of the full set, and the ones .github/workflows/browser-tests.yml runs.
const { starts } = JSON.parse(readFileSync(join(root, "e2e", "groups.json"), "utf8"));
const files = readdirSync(testsDir);
for (const start of starts) if (!files.includes(start)) problems.push(`e2e/groups.json: there is no e2e/tests/${start}.`);
if (starts.length === 0 || starts.some((start, index) => index > 0 && start <= starts[index - 1])) problems.push("e2e/groups.json: name each group's first file once, in the order the files run.");
const run = /'(\[[\d, ]+\])'/.exec(readFileSync(join(root, ".github", "workflows", "browser-tests.yml"), "utf8"))?.[1];
const groups = JSON.stringify(starts.map((_, index) => index + 1));
if (!run || JSON.stringify(JSON.parse(run)) !== groups) problems.push(`.github/workflows/browser-tests.yml runs the groups ${run ?? "(none found)"}, but e2e/groups.json has ${groups}.`);

if (problems.length) {
  console.error(`Acceptance gate failed:\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
console.log(`Acceptance gate passed: ${rows.length} checklist rows, each a browser test in e2e/tests/.`);
