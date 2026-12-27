/**
 * Makes the file a polling agent is installed from (#205): a container image
 * in the layout `docker save` wrote before Docker 25 (manifest.json, and one
 * folder per layer with layer.tar). IOS XE before 17.8 refuses the OCI layout
 * that newer Docker writes, and every Docker reads the older one.
 *
 * The one layer holds Node.js with the libraries it needs, taken from the
 * NerdPoll image, and the part of NerdPoll that main.ts imports. So the agent
 * always has this NerdPoll's version, and making it needs no internet access.
 * The same version always gives the same bytes: every time stamp is fixed.
 */
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";

/** Where main.ts stands in the container, under /app. */
const AGENT_ENTRY = "server/dist/agent/main.js";
/** The one platform for now: Cisco Catalyst 9000 switches, and nearly every other device and server that runs containers. */
export const AGENT_ARCH = "amd64";
/** What the running container needs: Node.js keeps its heap within the memory a switch gives it. */
export const HEAP_MB = 512;

/**
 * Node.js and what it loads, as they stand in the NerdPoll image (Debian).
 * The Dockerfile copies the same list for the image on ARM; agentPackage.test.ts compares them.
 * dash gives `app-hosting connect … session` a shell.
 */
export const RUNTIME_FILES = [
  "/bin/dash",
  "/lib/x86_64-linux-gnu/libc.so.6",
  "/lib/x86_64-linux-gnu/libdl.so.2",
  "/lib/x86_64-linux-gnu/libgcc_s.so.1",
  "/lib/x86_64-linux-gnu/libm.so.6",
  "/lib/x86_64-linux-gnu/libnss_dns.so.2",
  "/lib/x86_64-linux-gnu/libnss_files.so.2",
  "/lib/x86_64-linux-gnu/libpthread.so.0",
  "/lib/x86_64-linux-gnu/libresolv.so.2",
  "/lib64/ld-linux-x86-64.so.2",
  "/usr/lib/x86_64-linux-gnu/libstdc++.so.6",
  "/usr/local/LICENSE",
  "/usr/local/bin/node",
  "/usr/share/doc/libc6/copyright",
  "/usr/share/doc/libstdc++6/copyright",
  "/usr/share/doc/dash/copyright",
] as const;

type Entry = { path: string; mode: number; from: { file: string; size: number } | { data: Buffer } | { made: () => AsyncIterable<Buffer>; size: number } };

export type PackageSource = {
  version: string;
  /** Where RUNTIME_FILES stand: "/" in the image for x86-64, a folder in the image for ARM. Null when there is none. */
  runtime: string | null;
  /** The folder that holds package.json and server/. */
  app: string;
  /** The folder with this version's compiled modules. */
  dist: string;
};

export type PackageInfo = { name: string; image: string; version: string; arch: typeof AGENT_ARCH; size: number; sha256: string };

/** The file cannot be made here. The message says what to do. */
export class NoPackageError extends Error {}

/** Where the runtime is, on this installation. */
export function findRuntime(root: string, install: "docker" | "node", arch: string = process.arch): string | null {
  if (install === "docker" && arch === "x64" && process.platform === "linux") return "/";
  const folder = join(root, "agent-runtime");
  return existsSync(join(folder, "usr/local/bin/node")) ? folder : null;
}

const BLOCK = 512;
/** Read at once. All but Node.js itself and a few libraries are. */
const SMALL = 256 * 1024;
const padding = (size: number) => (BLOCK - (size % BLOCK)) % BLOCK;

/** One ustar header. Owner root, and a fixed time. */
function header(path: string, size: number, mode: number, type: "0" | "5"): Buffer {
  let name = path;
  let prefix = "";
  if (Buffer.byteLength(name) > 100) {
    const cut = [...name.matchAll(/\//g)].map((match) => match.index).find((at) => Buffer.byteLength(name.slice(at + 1)) <= 100 && at <= 155 && at > 0);
    if (cut === undefined) throw new Error(`The path is too long for the archive: ${path}`);
    prefix = name.slice(0, cut);
    name = name.slice(cut + 1);
  }
  const block = Buffer.alloc(BLOCK);
  const octal = (value: number, length: number) => `${value.toString(8).padStart(length - 1, "0")}\0`;
  block.write(name, 0);
  block.write(octal(mode, 8), 100);
  block.write(octal(0, 8), 108);
  block.write(octal(0, 8), 116);
  block.write(octal(size, 12), 124);
  block.write(octal(0, 12), 136);
  block.write("        ", 148);
  block.write(type, 156);
  block.write("ustar\x0000", 257);
  block.write(prefix, 345);
  block.write(`${block.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0")}\0 `, 148);
  return block;
}

const sizeOf = (entry: Entry) => ("data" in entry.from ? entry.from.data.length : entry.from.size);

/** Every folder above these files, each once, before what is in it. */
function folders(entries: Entry[]): string[] {
  const all = new Set<string>(["data", "etc", "tmp"]);
  for (const { path } of entries) for (let at = posix.dirname(path); at !== "."; at = posix.dirname(at)) all.add(at);
  return [...all].sort();
}

function tarSize(entries: Entry[], withFolders: boolean): number {
  const files = entries.reduce((sum, entry) => sum + BLOCK + sizeOf(entry) + padding(sizeOf(entry)), 0);
  return files + (withFolders ? folders(entries).length * BLOCK : 0) + 2 * BLOCK;
}

async function* tar(entries: Entry[], withFolders: boolean): AsyncGenerator<Buffer> {
  if (withFolders) for (const path of folders(entries)) yield header(`${path}/`, 0, path === "tmp" ? 0o1777 : 0o755, "5");
  for (const entry of entries) {
    const size = sizeOf(entry);
    yield header(entry.path, size, entry.mode, "0");
    if ("data" in entry.from) yield entry.from.data;
    else if ("file" in entry.from && size <= SMALL) {
      const data = readFileSync(entry.from.file);
      if (data.length !== size) throw new Error("A file of the agent changed while it was packed.");
      yield data;
    } else {
      let sent = 0;
      const pieces = "made" in entry.from ? entry.from.made() : (createReadStream(entry.from.file, { highWaterMark: 1 << 20 }) as AsyncIterable<Buffer>);
      for await (const piece of pieces) {
        sent += piece.length;
        yield piece;
      }
      if (sent !== size) throw new Error("A file of the agent changed while it was packed.");
    }
    if (padding(size)) yield Buffer.alloc(padding(size));
  }
  yield Buffer.alloc(2 * BLOCK);
}

const SKIPPED_FILE = /\.(d\.[cm]?ts|map|md|markdown|ts|cts|mts|flow)$/i;
const SKIPPED_FOLDER = new Set(["test", "tests", "__tests__", "docs", "doc", "example", "examples", "benchmark", "bench", ".github", "coverage", "node_modules"]);
const KEPT = /^(licen[cs]e|copying|notice)/i;

function packageFiles(folder: string): string[] {
  const out: string[] = [];
  const walk = (at: string, top: boolean) => {
    for (const item of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, item.name);
      if (item.isDirectory()) {
        if (!SKIPPED_FOLDER.has(item.name) || (item.name === "node_modules" && !top)) walk(path, false);
      } else if (item.isFile() && (KEPT.test(item.name) || !SKIPPED_FILE.test(item.name))) out.push(path);
    }
  };
  walk(folder, true);
  return out;
}

/** What the compiler writes: `import … from "x"`, `import "./x"`, and `import("x")`. A proto file kept as text also says `import "x"`, never with a relative path. */
const IMPORT = /(?:^|[\s;}])(?:import|export)\s*[\w*{}\s,$]+\s*from\s*["']([^"']+)["']|^import\s*["'](\.[^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/gm;

/** The modules `entry` loads, directly or through others: files of NerdPoll, and the packages they name. */
export function importsOf(entry: string): { modules: string[]; packages: string[] } {
  const modules = new Set<string>();
  const packages = new Set<string>();
  const visit = (file: string) => {
    if (modules.has(file)) return;
    modules.add(file);
    for (const match of readFileSync(file, "utf8").matchAll(IMPORT)) {
      const name = (match[1] ?? match[2] ?? match[3])!;
      if (name.startsWith(".")) visit(resolve(dirname(file), name));
      else if (!name.startsWith("node:")) packages.add(name.split("/").slice(0, name.startsWith("@") ? 2 : 1).join("/"));
    }
  };
  visit(entry);
  return { modules: [...modules].sort(), packages: [...packages].sort() };
}

/** The folders of these packages and of everything they depend on, as Node.js finds them. */
function packageFolders(names: string[], modules: string): string[] {
  const found = new Set<string>();
  const visit = (name: string, from: string, optional: boolean) => {
    let folder: string | null = null;
    for (let at = from; ; at = dirname(at)) {
      if (existsSync(join(at, "node_modules", name, "package.json"))) {
        folder = join(at, "node_modules", name);
        break;
      }
      if (at === dirname(modules) || at === dirname(at)) break;
    }
    if (!folder) {
      if (optional) return;
      throw new NoPackageError(`The package ${name} is not installed here, so the agent cannot be made. Install NerdPoll again.`);
    }
    if (found.has(folder)) return;
    found.add(folder);
    const { dependencies = {}, optionalDependencies = {} } = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as Record<"dependencies" | "optionalDependencies", Record<string, string> | undefined>;
    for (const each of Object.keys(dependencies)) visit(each, folder, each in optionalDependencies);
    for (const each of Object.keys(optionalDependencies)) visit(each, folder, true);
  };
  for (const name of names) visit(name, dirname(modules), false);
  return [...found].sort();
}

const NOWHERE =
  "The agent file is made from the NerdPoll Docker image, and this NerdPoll runs without it. Run NerdPoll from the image, or add the runtime once: in the NerdPoll folder, run docker build --target agent-runtime --output agent-runtime . and restart NerdPoll.";

function layerEntries(source: PackageSource): Entry[] {
  const { runtime } = source;
  if (runtime === null) throw new NoPackageError(NOWHERE);
  const entries: Entry[] = [];
  const text = (path: string, data: string, mode = 0o644) => entries.push({ path, mode, from: { data: Buffer.from(data) } });
  const file = (path: string, at: string, mode = 0o644) => entries.push({ path, mode, from: { file: at, size: statSync(at).size } });

  for (const path of RUNTIME_FILES) {
    const at = join(runtime, path);
    if (!existsSync(at)) throw new NoPackageError(`A part of the agent is missing here (${path}). Get the NerdPoll image again.`);
    file(path.slice(1), realpathSync(at), /\/(bin|lib|lib64)\//.test(path) ? 0o755 : 0o644);
  }
  // The same shell under the name everything calls it by.
  file("bin/sh", realpathSync(join(runtime, "/bin/dash")), 0o755);
  text("etc/passwd", "root:x:0:0:root:/data:/bin/sh\nnerdpoll:x:1001:1001:nerdpoll:/data:/bin/sh\n");
  text("etc/group", "root:x:0:\nnerdpoll:x:1001:\n");
  text("etc/nsswitch.conf", "hosts: files dns\n");
  // Typed in `app-hosting connect appid … session`.
  text("usr/local/bin/status", `#!/bin/sh\nexec node --disable-warning=ExperimentalWarning /app/${AGENT_ENTRY} status\n`, 0o755);

  text("app/package.json", `${JSON.stringify({ name: "nerdpoll-agent", version: source.version, private: true })}\n`);
  text("app/server/package.json", `${JSON.stringify({ name: "nerdpoll-agent", version: source.version, private: true, type: "module" })}\n`);
  if (existsSync(join(source.app, "LICENSE"))) file("app/LICENSE", join(source.app, "LICENSE"));
  const entry = join(source.dist, "agent", "main.js");
  if (!existsSync(entry)) throw new NoPackageError("This NerdPoll was not built, so the agent cannot be made. Run npm run build in server/, then restart NerdPoll.");
  const { modules, packages } = importsOf(entry);
  const inDist = (path: string) => path.slice(source.dist.length + 1).split("\\").join("/");
  for (const path of modules) file(`app/server/dist/${inDist(path)}`, path);
  const root = join(source.app, "server", "node_modules");
  for (const folder of packageFolders(packages, root)) for (const path of packageFiles(folder)) file(`app/server/node_modules/${path.slice(root.length + 1).split("\\").join("/")}`, path);
  return entries.sort((a, b) => (a.path < b.path ? -1 : 1));
}

const FIXED_TIME = "1970-01-01T00:00:00Z";
const hex = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

/** The agent's file, made once and then only read again. */
export class AgentPackage {
  #made: Promise<{ info: PackageInfo; entries: Entry[] }> | null = null;

  constructor(private readonly source: PackageSource) {}

  /** What the file is, or a NoPackageError that says why there is none. */
  async info(): Promise<PackageInfo> {
    return (await this.#prepared()).info;
  }

  /** The file, a piece at a time. */
  async *stream(): AsyncGenerator<Buffer> {
    const { entries } = await this.#prepared();
    // Most files are small. A device takes a few large pieces far faster than thousands of small ones.
    let held: Buffer[] = [];
    let size = 0;
    for await (const piece of tar(entries, false)) {
      held.push(piece);
      size += piece.length;
      if (size < 256 * 1024) continue;
      yield Buffer.concat(held);
      held = [];
      size = 0;
    }
    if (size) yield Buffer.concat(held);
  }

  #prepared(): Promise<{ info: PackageInfo; entries: Entry[] }> {
    this.#made ??= this.#prepare().catch((error: unknown) => {
      this.#made = null;
      throw error;
    });
    return this.#made;
  }

  async #prepare(): Promise<{ info: PackageInfo; entries: Entry[] }> {
    const { version } = this.source;
    const files = layerEntries(this.source);
    // Read once for the layer's checksum, which its description names.
    const layerHash = createHash("sha256");
    for await (const piece of tar(files, true)) layerHash.update(piece);
    const config = {
      Env: ["PATH=/usr/local/bin:/usr/bin:/bin", "NODE_ENV=production", "NERDPOLL_DATA_DIR=/data", "NERDPOLL_INSTALL=docker", "HOME=/data", "TMPDIR=/tmp"],
      // Root, until main.ts has taken over the data folder a device mounts.
      User: "",
      WorkingDir: "/app",
      Entrypoint: ["/usr/local/bin/node", "--disable-warning=ExperimentalWarning", `--max-old-space-size=${HEAP_MB}`, `/app/${AGENT_ENTRY}`],
      Cmd: null,
      Volumes: { "/data": {} },
      StopSignal: "SIGTERM",
      Labels: {
        "org.opencontainers.image.title": "NerdPoll1337 polling agent",
        "org.opencontainers.image.licenses": "MIT",
        "org.opencontainers.image.source": "https://github.com/NetworkNerd1337/nerdpoll1337",
        "org.opencontainers.image.version": version,
      },
    };
    const description = JSON.stringify({ architecture: AGENT_ARCH, os: "linux", created: FIXED_TIME, config, rootfs: { type: "layers", diff_ids: [`sha256:${layerHash.digest("hex")}`] }, history: [{ created: FIXED_TIME, created_by: "NerdPoll1337" }] });
    const id = hex(description);
    const layer = hex(`layer ${id}`);
    const tag = version.replace(/[^\w.-]/g, "-");
    const image = `nerdpoll-agent:${tag}`;
    const text = (path: string, data: string): Entry => ({ path, mode: 0o644, from: { data: Buffer.from(data) } });
    const outer: Entry[] = [
      text(`${layer}/VERSION`, "1.0"),
      text(`${layer}/json`, JSON.stringify({ id: layer, created: FIXED_TIME, architecture: AGENT_ARCH, os: "linux", config })),
      { path: `${layer}/layer.tar`, mode: 0o644, from: { made: () => tar(files, true), size: tarSize(files, true) } },
      text(`${id}.json`, description),
      text("manifest.json", JSON.stringify([{ Config: `${id}.json`, RepoTags: [image], Layers: [`${layer}/layer.tar`] }])),
      text("repositories", `${JSON.stringify({ "nerdpoll-agent": { [tag]: layer } })}\n`),
    ];
    const hash = createHash("sha256");
    for await (const piece of tar(outer, false)) hash.update(piece);
    return { entries: outer, info: { name: `nerdpoll-agent-${tag}-${AGENT_ARCH}.tar`, image, version, arch: AGENT_ARCH, size: tarSize(outer, false), sha256: hash.digest("hex") } };
  }
}
