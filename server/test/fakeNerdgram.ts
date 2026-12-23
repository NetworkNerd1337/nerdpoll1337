// A fake NerdGram1337 automation API (/api/v1) for server tests and the lab (#126).
// It answers as NerdGram's own code does (read from NetworkNerd1337/nerdgram1337):
// - generate/upsert writes the diagram's Mermaid text between the generated markers, and keeps
//   the text it replaced as a revision when the bytes changed (none for a first write);
// - history/baseline names the current file as a new revision (409 baseline_exists, 409 baseline_limit);
//   DELETE takes the name off (the revision stays, unnamed); history/diff compares nodes and links;
// - diagrams/rename moves a file with its history: 404 not_found, 409 collision, 423 locked.
// Nothing here talks to a real NerdGram. Node ids follow NerdGram's rule for network JSON:
// the device name lowercased, characters outside [A-Za-z0-9_-] turned into _, n_ before one that
// does not start with a letter or _, and _2, _3 for collisions.
import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export type NerdGramScope = "read-write" | "read";

type Revision = { id: string; createdAt: string; text: string; name: string | null; note: string | null };
type FakeFile = { text: string; revisions: Revision[] };
export type FakeUpload = { path: string; view: string; groupBy?: string; direction?: string; includeDown?: boolean; text: string };
export type FakeCall = { method: string; url: string; body: Record<string, unknown> };

export type FakeNerdgramState = {
  files: Map<string, FakeFile>;
  uploads: FakeUpload[];
  renamed: { from: string; to: string; updateLinks: boolean }[];
  calls: FakeCall[];
  /** Paths someone "has open": rename answers 423. */
  locked: Set<string>;
  /** Named baselines allowed per file, as NERDGRAM_BASELINE_CAP sets it (100 by default). */
  baselineCap: number;
  /** The names of a file's baselines, oldest first. */
  baselines: (path: string) => string[];
};

const BEGIN = "%% nerdgram:generated";
const END = "%% nerdgram:generated end";
const RESERVED = new Set(["end", "subgraph", "graph", "flowchart", "class", "classdef", "click", "style", "linkstyle", "direction", "default"]);

/** A node id as NerdGram's graphNodeId makes it from a device name. */
export function nerdgramNodeId(name: string, taken: Set<string>): string {
  let id = name
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[^A-Za-z0-9_-]/g, "_")
    .replace(/_{2,}/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 72);
  if (!id || !/^[A-Za-z_]/.test(id) || RESERVED.has(id)) id = `n_${id}`;
  id = id.slice(0, 64);
  let unique = id;
  for (let n = 2; taken.has(unique.toLowerCase()); n++) unique = `${id.slice(0, 56)}_${n}`;
  taken.add(unique.toLowerCase());
  return unique;
}

/** The Mermaid text the fake writes for network JSON: one node per device, one line per link. */
export function mermaidOf(text: string, direction = "LR"): string {
  const doc = JSON.parse(text) as { devices?: { name: string }[]; links?: { a: { device: string }; b: { device: string }; inferred?: boolean }[] };
  const taken = new Set<string>();
  const ids = new Map<string, string>();
  const lines = [`flowchart ${direction}`, BEGIN];
  for (const device of [...(doc.devices ?? [])].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))) {
    const id = nerdgramNodeId(device.name, taken);
    ids.set(device.name.toLowerCase(), id);
    lines.push(`  ${id}["${device.name.replace(/"/g, "#quot;")}"]`);
  }
  for (const link of doc.links ?? []) {
    const a = ids.get(link.a.device.toLowerCase());
    const b = ids.get(link.b.device.toLowerCase());
    if (a && b) lines.push(`  ${a} ${link.inferred ? "-.-" : "---"} ${b}`);
  }
  lines.push(END);
  return `${lines.join("\n")}\n`;
}

const nodesOf = (text: string) => new Set([...text.matchAll(/^ {2}([A-Za-z_][\w-]*)\["/gm)].map((match) => match[1]!));
const edgesOf = (text: string) => new Set([...text.matchAll(/^ {2}([A-Za-z_][\w-]*) (?:---|-\.-) ([A-Za-z_][\w-]*)$/gm)].map((match) => `${match[1]}>${match[2]}`));

const revisionId = () => `${Date.now().toString(36)}-${randomBytes(6).toString("hex")}`;
const publicRevision = (revision: Revision) => ({
  id: revision.id,
  createdAt: revision.createdAt,
  mtimeMs: Date.parse(revision.createdAt),
  size: revision.text.length,
  hash: createHash("sha256").update(revision.text).digest("hex"),
  name: revision.name,
  note: revision.note,
  namedAt: revision.name ? revision.createdAt : null,
  instanceName: null,
});

export function createFakeNerdgram(options: { tokens: Record<string, NerdGramScope> }): {
  handle: (req: IncomingMessage, res: ServerResponse, raw: Buffer) => boolean;
  state: FakeNerdgramState;
} {
  const tokens = new Map(Object.entries(options.tokens));
  const files = new Map<string, FakeFile>();
  const state: FakeNerdgramState = {
    files,
    uploads: [],
    renamed: [],
    calls: [],
    locked: new Set(),
    baselineCap: 100,
    baselines: (path) => (files.get(path)?.revisions ?? []).filter((revision) => revision.name !== null).map((revision) => revision.name!),
  };

  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json");
    res.setHeader("X-API-Version", "1");
    res.end(JSON.stringify(body));
  };
  const fail = (res: ServerResponse, status: number, error: string, code: string, extra: Record<string, unknown> = {}) => send(res, status, { error, code, ...extra });

  /** A revision by id, then by baseline name; "current" is the file as it is. */
  const resolve = (file: FakeFile, ref: string): string | undefined => {
    if (ref.toLowerCase() === "current") return file.text;
    return (file.revisions.find((revision) => revision.id === ref) ?? file.revisions.find((revision) => revision.name === ref))?.text;
  };

  /** Answers a request under /api/v1; returns false for any other path. */
  const handle = (req: IncomingMessage, res: ServerResponse, raw: Buffer): boolean => {
    const url = new URL(req.url ?? "/", "http://nerdgram.invalid");
    if (!url.pathname.startsWith("/api/v1/")) return false;
    const route = url.pathname.slice("/api/v1".length);
    let body: Record<string, unknown> = {};
    if (raw.length > 0) {
      try {
        body = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
      } catch {
        fail(res, 400, "Invalid JSON", "invalid");
        return true;
      }
    }
    const auth = String(req.headers.authorization ?? "");
    const scope = auth.startsWith("Bearer ") ? tokens.get(auth.slice(7)) : undefined;
    if (!scope) {
      fail(res, 401, "Invalid token", "unauthorized");
      return true;
    }
    state.calls.push({ method: req.method ?? "GET", url: req.url ?? "", body });
    if (state.calls.length > 2000) state.calls.splice(0, 1000);
    const method = req.method ?? "GET";
    const writes = method !== "GET" && route !== "/cablemaps/check-neighbors";
    if (writes && scope !== "read-write") {
      fail(res, 403, "This token cannot write.", "forbidden");
      return true;
    }
    const path = String(body.path ?? url.searchParams.get("path") ?? "");
    const file = files.get(path);

    if (method === "GET" && route === "/whoami") {
      send(res, 200, { name: scope === "read" ? "lab-readonly" : "lab", scope });
    } else if (method === "POST" && route === "/generate/upsert") {
      const text = String(body.text ?? "");
      state.uploads.push({
        path,
        view: String(body.view),
        groupBy: body.groupBy as string | undefined,
        direction: body.direction as string | undefined,
        includeDown: body.includeDown as boolean | undefined,
        text,
      });
      if (state.uploads.length > 500) state.uploads.shift();
      const mermaid = mermaidOf(text, String(body.direction ?? "LR"));
      const created = !file;
      if (file && file.text !== mermaid) file.revisions.push({ id: revisionId(), createdAt: new Date().toISOString(), text: file.text, name: null, note: null });
      if (file) file.text = mermaid;
      else files.set(path, { text: mermaid, revisions: [] });
      send(res, created ? 201 : 200, { path, dataPath: path.replace(/\.mmd$/, ".network.json"), mermaid, counts: { nodes: nodesOf(mermaid).size, edges: edgesOf(mermaid).size, groups: 0 }, warnings: [], created });
    } else if (method === "POST" && route === "/diagrams/rename") {
      const from = String(body.from);
      const to = String(body.to);
      const moving = files.get(from);
      if (!moving) fail(res, 404, "Not found", "not_found");
      else if (files.has(to)) fail(res, 409, "Something already exists at that path.", "collision", { path: to });
      else if (state.locked.has(from)) fail(res, 423, "Alex is editing this diagram.", "locked");
      else {
        files.delete(from);
        files.set(to, moving);
        state.renamed.push({ from, to, updateLinks: body.updateLinks === true });
        send(res, 200, { path: to, updated: [], skippedLocked: [], dataFiles: [] });
      }
    } else if (!path) {
      fail(res, 400, "path is required", "invalid");
    } else if (!file) {
      fail(res, 404, "Not found", "not_found");
    } else if (method === "GET" && route === "/history") {
      send(res, 200, { path, retention: 100, baselineCap: state.baselineCap, baselineCount: state.baselines(path).length, revisions: [...file.revisions].reverse().map(publicRevision) });
    } else if (method === "POST" && route === "/history/baseline") {
      const name = String(body.name ?? "").trim();
      if (!name || name.length > 120 || name.toLowerCase() === "current") fail(res, 400, "Give the baseline a name of 1 to 120 characters.", "invalid");
      else if (file.revisions.some((revision) => revision.name === name)) {
        fail(res, 409, "A baseline already has that name.", "baseline_exists", { id: file.revisions.find((revision) => revision.name === name)!.id });
      } else if (state.baselines(path).length >= state.baselineCap) {
        fail(res, 409, "This file has as many baselines as allowed.", "baseline_limit", { baselineCap: state.baselineCap, baselineCount: state.baselines(path).length });
      } else {
        const revision: Revision = { id: revisionId(), createdAt: new Date().toISOString(), text: file.text, name, note: typeof body.note === "string" && body.note.trim() ? body.note.trim().slice(0, 500) : null };
        file.revisions.push(revision);
        send(res, 201, publicRevision(revision));
      }
    } else if (method === "DELETE" && route === "/history/baseline") {
      const revision = file.revisions.find((item) => item.id === body.id);
      if (!revision) fail(res, 404, "Revision not found", "not_found");
      else if (revision.name === null) fail(res, 404, "That revision is not a baseline", "not_found");
      else {
        revision.name = null;
        revision.note = null;
        send(res, 200, { path, id: revision.id, pruned: false, revision: publicRevision(revision) });
      }
    } else if (method === "GET" && route === "/history/diff") {
      const fromRef = url.searchParams.get("from") ?? "";
      const toRef = url.searchParams.get("to") ?? "current";
      const before = resolve(file, fromRef);
      const after = resolve(file, toRef);
      if (before === undefined || after === undefined) fail(res, 404, "Revision not found", "not_found");
      else {
        const [nodesBefore, nodesAfter, edgesBefore, edgesAfter] = [nodesOf(before), nodesOf(after), edgesOf(before), edgesOf(after)];
        const nodesAdded = [...nodesAfter].filter((node) => !nodesBefore.has(node));
        const nodesRemoved = [...nodesBefore].filter((node) => !nodesAfter.has(node));
        const edgesAdded = [...edgesAfter].filter((edge) => !edgesBefore.has(edge));
        const edgesRemoved = [...edgesBefore].filter((edge) => !edgesAfter.has(edge));
        const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
        const summary = [
          ...(nodesAdded.length ? [`${plural(nodesAdded.length, "node")} added: ${nodesAdded.join(", ")}`] : []),
          ...(nodesRemoved.length ? [`${plural(nodesRemoved.length, "node")} removed: ${nodesRemoved.join(", ")}`] : []),
          ...(edgesAdded.length ? [`${plural(edgesAdded.length, "link")} added`] : []),
          ...(edgesRemoved.length ? [`${plural(edgesRemoved.length, "link")} removed`] : []),
        ];
        send(res, 200, {
          path,
          semantic: true,
          diagramType: "flowchart",
          summary,
          counts: {
            nodesAdded: nodesAdded.length,
            nodesRemoved: nodesRemoved.length,
            nodesChanged: 0,
            edgesAdded: edgesAdded.length,
            edgesRemoved: edgesRemoved.length,
            edgesChanged: 0,
            clicksAdded: 0,
            clicksRemoved: 0,
            clicksChanged: 0,
            frontMatter: 0,
          },
        });
      }
    } else {
      fail(res, 404, "Not found", "not_found");
    }
    return true;
  };
  return { handle, state };
}

/** The fake on its own loopback server, for a server test. */
export async function listenFakeNerdgram(tokens: Record<string, NerdGramScope>): Promise<{ url: string; state: FakeNerdgramState; close: () => Promise<void> }> {
  const fake = createFakeNerdgram({ tokens });
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      if (!fake.handle(req, res, Buffer.concat(chunks))) {
        res.statusCode = 404;
        res.end("{}");
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    state: fake.state,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
