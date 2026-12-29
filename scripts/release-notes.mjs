// Checks a release and writes its notes. Run by .github/workflows/release.yml.
//
//   node scripts/release-notes.mjs v0.2.0 --out notes.md
//     The tag must be vX.Y.Z. The root, server, and client package.json files
//     (and the server and client lockfiles' own versions) must be X.Y.Z, and
//     CHANGELOG.md must have a `## X.Y.Z "Code name" - YYYY-MM-DD` section
//     with at least one bullet. The code name is the one package.json's
//     "codenames" has for X.Y, or none when it has none. Writes that
//     section's bullets to the --out file, and version, minor (X.Y), tag, and
//     title to $GITHUB_OUTPUT when it is set.
//
//   node scripts/release-notes.mjs v0.2.0 --out notes.md --image ghcr.io/o/r --digest sha256:...
//     Also adds the image, its digest, and how to verify it.
//
//   node scripts/release-notes.mjs --dry-run --out notes.md
//     For a pull request: the current version, and the Unreleased section.
//
// Node built-ins only. check-repo.mjs runs its self-check and the version
// check on every pull request.

import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = "NetworkNerd1337/nerdpoll1337";
const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;

export class ReleaseError extends Error {}

/** vX.Y.Z to X.Y.Z; anything else is refused. */
export function versionOfTag(tag) {
  const match = /^v(\d+\.\d+\.\d+)$/.exec(String(tag));
  if (!match) throw new ReleaseError(`The tag ${tag} is not vX.Y.Z.`);
  return match[1];
}

/** Every place the version is written, with what it says. */
export function versionsIn(repoRoot) {
  const found = [];
  const read = (path) => JSON.parse(readFileSync(join(repoRoot, path), "utf8"));
  for (const folder of ["", "server/", "client/"]) {
    found.push({ where: `${folder}package.json`, version: read(`${folder}package.json`).version });
    const lock = `${folder}package-lock.json`;
    if (existsSync(join(repoRoot, lock))) {
      const data = read(lock);
      found.push({ where: lock, version: data.version });
      found.push({ where: `${lock} (packages[""])`, version: data.packages?.[""]?.version });
    }
  }
  return found;
}

/** Problems when the tree is not entirely at `version` (or does not agree with itself, when version is omitted). */
export function versionProblems(repoRoot, version) {
  const found = versionsIn(repoRoot);
  const want = version ?? found[0].version;
  const problems = [];
  if (!VERSION.test(String(want))) problems.push(`package.json has the version ${want}, which is not X.Y.Z.`);
  for (const item of found) if (item.version !== want) problems.push(`${item.where} has the version ${item.version}, not ${want}.`);
  return problems;
}

/** The code name package.json's `codenames` has for a version's X.Y; undefined when it has none. */
export function codeNameOf(codenames, version) {
  const [, major, minor] = VERSION.exec(version) ?? [];
  const key = `${major}.${minor}`;
  return codenames && Object.hasOwn(codenames, key) ? codenames[key] : undefined;
}

/** What is wrong when the changelog's heading and package.json name a release differently. */
export function codeNameProblem(codenames, version, codeName) {
  const want = codeNameOf(codenames, version);
  if (want === codeName) return null;
  return want
    ? `CHANGELOG.md's heading for ${version} must have the code name "${want}", as package.json has.`
    : `CHANGELOG.md names ${version} "${codeName}", but package.json's codenames has no name for it.`;
}

/** The text of the `## ...` section whose heading matches, without the heading. */
function sectionAfter(lines, index) {
  const body = [];
  for (let i = index + 1; i < lines.length && !/^## /.test(lines[i]); i++) body.push(lines[i]);
  return body.join("\n").trim();
}

/** What the GitHub Release and the tag's message are called, as NerdGram's are: `vX.Y.Z Code name`. */
export function releaseTitle(version, codeName) {
  return codeName ? `v${version} ${codeName}` : `v${version}`;
}

/** A release's changelog section: its title, date, and bullets. */
export function releaseSection(changelog, version) {
  const lines = String(changelog).split(/\r?\n/);
  const start = `## ${version}`;
  const rest = /^(?: "([^"]+)")? - (\d{4}-\d{2}-\d{2})\s*$/;
  const read = (line) => (line.startsWith(start) ? rest.exec(line.slice(start.length)) : null);
  const index = lines.findIndex((line) => read(line));
  if (index < 0) {
    const loose = lines.find((line) => line.startsWith(start));
    throw new ReleaseError(
      loose
        ? `CHANGELOG.md's heading "${loose}" is not ## ${version} "Code name" - YYYY-MM-DD.`
        : `CHANGELOG.md has no section for ${version}. Move the Unreleased bullets under ## ${version} "Code name" - YYYY-MM-DD.`,
    );
  }
  const [, codeName, date] = read(lines[index]);
  const body = sectionAfter(lines, index);
  if (!/^- /m.test(body)) throw new ReleaseError(`CHANGELOG.md's section for ${version} has no bullets.`);
  return { codeName, title: releaseTitle(version, codeName), date, body };
}

/** The Unreleased section, for a dry run. */
export function unreleasedSection(changelog) {
  const lines = String(changelog).split(/\r?\n/);
  const index = lines.findIndex((line) => /^## Unreleased\s*$/.test(line));
  if (index < 0) throw new ReleaseError("CHANGELOG.md has no ## Unreleased section.");
  return sectionAfter(lines, index);
}

/** The notes' closing section: the image, its digest, and how to check it. */
export function imageSection(image, version, digest) {
  if (!/^sha256:[0-9a-f]{64}$/.test(digest)) throw new ReleaseError(`The digest ${digest} is not sha256:<64 hex digits>.`);
  return [
    "## Image",
    "",
    `\`${image}:${version}\` for linux/amd64 and linux/arm64, digest \`${digest}\`.`,
    "",
    "```bash",
    `docker pull ${image}:${version}`,
    "```",
    "",
    "Check its signature and build provenance (see [Install](https://github.com/" + REPO + "/blob/main/docs/install.md#verify-the-image)):",
    "",
    "```bash",
    `cosign verify ${image}@${digest} \\`,
    `  --certificate-identity "https://github.com/${REPO}/.github/workflows/release.yml@refs/tags/v${version}" \\`,
    "  --certificate-oidc-issuer https://token.actions.githubusercontent.com",
    `gh attestation verify oci://${image}@${digest} --repo ${REPO}`,
    "```",
  ].join("\n");
}

/** Everything the workflow needs for one release. */
export function prepareRelease({ repoRoot, tag, dryRun = false, image, digest }) {
  const changelog = readFileSync(join(repoRoot, "CHANGELOG.md"), "utf8");
  const version = dryRun ? versionsIn(repoRoot)[0].version : versionOfTag(tag);
  const problems = versionProblems(repoRoot, version);
  if (problems.length > 0) throw new ReleaseError(problems.join(" "));
  const section = dryRun ? { title: `${releaseTitle(version)} (dry run)`, body: unreleasedSection(changelog) } : releaseSection(changelog, version);
  if (!dryRun) {
    const { codenames } = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
    const problem = codeNameProblem(codenames, version, section.codeName);
    if (problem) throw new ReleaseError(problem);
  }
  let notes = section.body;
  if (image && digest) notes += `\n\n${imageSection(image, version, digest)}`;
  const [, major, minor] = VERSION.exec(version);
  return { version, minor: `${major}.${minor}`, tag: `v${version}`, title: section.title, notes: `${notes}\n` };
}

export function selfCheck() {
  const expectThrow = (fn, text) => {
    try {
      fn();
    } catch (error) {
      if (error instanceof ReleaseError && String(error.message).includes(text)) return;
      throw new Error(`self-check: wrong error ${error.message}`);
    }
    throw new Error(`self-check: no error for ${text}`);
  };
  if (versionOfTag("v1.2.3") !== "1.2.3") throw new Error("self-check: tag");
  for (const bad of ["1.2.3", "v1.2", "v1.2.3-rc.1", "v1.2.3.4"]) expectThrow(() => versionOfTag(bad), "is not vX.Y.Z");
  const log = [
    "# Changelog",
    "",
    "## Unreleased",
    "",
    "_No unreleased items._",
    "",
    '## 0.2.0 "Lighthouse" - 2027-01-04',
    "",
    "- **Added:** One.",
    "- **Fixed:** Two.",
    "",
    "## 0.1.1 - 2026-12-30",
    "",
    "- **Fixed:** Three.",
    "",
    "## 0.1.0 Bad heading",
    "",
    "- x",
  ].join("\n");
  const named = releaseSection(log, "0.2.0");
  if (named.title !== "v0.2.0 Lighthouse" || named.date !== "2027-01-04" || named.body !== "- **Added:** One.\n- **Fixed:** Two.") throw new Error("self-check: named section");
  const plain = releaseSection(log, "0.1.1");
  if (plain.title !== "v0.1.1" || plain.body !== "- **Fixed:** Three.") throw new Error("self-check: plain section");
  expectThrow(() => releaseSection(log, "0.1.0"), 'heading "## 0.1.0 Bad heading"');
  expectThrow(() => releaseSection(log, "0.3.0"), "has no section for 0.3.0");
  expectThrow(() => releaseSection("## 0.4.0 - 2027-02-01\n\nNothing yet.\n", "0.4.0"), "has no bullets");
  const names = { 0.2: "Lighthouse" };
  if (codeNameProblem(names, "0.2.0", named.codeName) || codeNameProblem(names, "0.1.1", plain.codeName)) throw new Error("self-check: code names agree");
  if (!codeNameProblem(names, "0.2.1", undefined)?.includes('must have the code name "Lighthouse"')) throw new Error("self-check: a missing code name");
  if (!codeNameProblem(names, "0.3.0", "Buoy")?.includes("has no name for it")) throw new Error("self-check: an unknown code name");
  if (unreleasedSection(log) !== "_No unreleased items._") throw new Error("self-check: unreleased");
  const digest = `sha256:${"a".repeat(64)}`;
  const image = imageSection("ghcr.io/example/app", "0.2.0", digest);
  if (!image.includes(`ghcr.io/example/app@${digest}`) || !image.includes("release.yml@refs/tags/v0.2.0")) throw new Error("self-check: image section");
  expectThrow(() => imageSection("ghcr.io/example/app", "0.2.0", "sha256:abc"), "is not sha256:");
}

function parseArgs(argv) {
  const options = { dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--self-check") options.selfCheck = true;
    else if (arg === "--out" || arg === "--image" || arg === "--digest") options[arg.slice(2)] = argv[++i];
    else if (!arg.startsWith("--") && options.tag === undefined) options.tag = arg;
    else throw new ReleaseError(`Unknown argument ${arg}.`);
  }
  return options;
}

const invoked = Boolean(process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url));
if (invoked) {
  try {
    const options = parseArgs(process.argv.slice(2));
    selfCheck();
    if (options.selfCheck) {
      console.log("release-notes self-check passed.");
      process.exit(0);
    }
    if (!options.dryRun && !options.tag) throw new ReleaseError("Give the tag (vX.Y.Z), or --dry-run.");
    const release = prepareRelease({ repoRoot: root, tag: options.tag, dryRun: options.dryRun, image: options.image, digest: options.digest });
    if (options.out) writeFileSync(options.out, release.notes);
    else process.stdout.write(release.notes);
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, `version=${release.version}\nminor=${release.minor}\ntag=${release.tag}\ntitle=${release.title}\n`);
    }
    console.error(`Release ${release.title}: versions agree, notes ${options.out ? `written to ${options.out}` : "above"}.`);
  } catch (error) {
    if (!(error instanceof ReleaseError)) throw error;
    console.error(`Release check failed: ${error.message}`);
    process.exit(1);
  }
}
