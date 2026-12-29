import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "./config.js";

/** What the root package.json says this release is. */
export interface Release {
  version: string;
  /** The code name of its minor version, such as "Lookout" for every 1.6 release. Empty when that has none. */
  codename: string;
}

/** The code name of a version: `codenames` has one for each named minor version, and its patches keep it. */
export function codenameOf(version: string, codenames: unknown): string {
  const minor = /^(\d+\.\d+)\./.exec(version)?.[1];
  if (!minor || typeof codenames !== "object" || codenames === null || !Object.hasOwn(codenames, minor)) return "";
  const name = (codenames as Record<string, unknown>)[minor];
  return typeof name === "string" ? name : "";
}

/** Reads the root package.json. A tree without a readable one is 0.0.0, with no name. */
export function readRelease(root = REPO_ROOT): Release {
  try {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version?: string; codenames?: unknown };
    const version = pkg.version ?? "0.0.0";
    return { version, codename: codenameOf(version, pkg.codenames) };
  } catch {
    return { version: "0.0.0", codename: "" };
  }
}
