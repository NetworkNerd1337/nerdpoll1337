// A stand-in for what the polling agent runs on: every file package.ts packs,
// each a few bytes. The real ones are checked by scripts/agent-smoke.sh.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AgentPackage, RUNTIME_FILES } from "../src/agent/package.js";
import { REPO_ROOT } from "../src/config.js";

export function fakeRuntime(root = mkdtempSync(join(tmpdir(), "nerdpoll-runtime-"))): string {
  for (const path of RUNTIME_FILES) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), `stand-in for ${path}\n`);
  }
  return root;
}

/** The server's modules as the compiler would leave them, near enough to follow their imports. */
export function strippedDist(): string {
  const src = join(REPO_ROOT, "server", "src");
  const dist = mkdtempSync(join(tmpdir(), "nerdpoll-dist-"));
  for (const path of readdirSync(src, { recursive: true, encoding: "utf8" })) {
    if (!path.endsWith(".ts")) continue;
    mkdirSync(dirname(join(dist, path)), { recursive: true });
    const text = readFileSync(join(src, path), "utf8");
    // Names imported as types alone are gone from what the compiler writes.
    const plain = stripTypeScriptTypes(text, { mode: "transform" });
    writeFileSync(join(dist, path.replace(/\.ts$/, ".js")), plain);
  }
  return dist;
}

let kept: { runtime: string; dist: string } | undefined;
/** Made once per version: it only reads. */
const made = new Map<string, AgentPackage>();
export function testPackage(version = "0.0.0-test"): AgentPackage {
  const have = made.get(version);
  if (have) return have;
  kept ??= { runtime: fakeRuntime(), dist: strippedDist() };
  const file = new AgentPackage({ version, runtime: kept.runtime, app: REPO_ROOT, dist: kept.dist });
  made.set(version, file);
  return file;
}
