// A fake NerdGram1337 automation API (/api/v1) for server tests and the lab (#126).
// It answers as NerdGram's own code does (read from NetworkNerd1337/nerdgram1337):
// - generate/upsert writes the diagram's Mermaid text between the generated markers, and keeps
//   the text it replaced as a revision when the bytes changed (none for a first write);
// - history/baseline names the current file as a new revision (409 baseline_exists, 409 baseline_limit);
//   DELETE takes the name off (the revision stays, unnamed); history/diff compares nodes and links;
// - diagrams/rename moves a file with its history: 404 not_found, 409 collision, 423 locked;
// - diagrams/tags reads and changes `%% nerdgram:tag <ref> <tags>` lines (#127): PATCH appends to the
//   ref's first line, else after the last tag line, else at the end; upsert regenerates the block, so
//   only tag lines after `%% nerdgram:generated end` survive it, and the layered view writes its own
//   tag line for each node inside the block, as NerdGram does;
// - lint answers {path, diagnostics}: a click link to a diagram it does not hold is broken-click, as
//   NerdGram's own rule says, plus any diagnostics a test sets for the path (#128);
// - render answers the diagram as SVG or PNG; its SVG has no page color and light ink, as NerdGram's default
//   theme draws it (#211), and carries a script, so a test can show it never runs,
//   and renderBusy answers 429 rate_limited with Retry-After, as NerdGram does past 30 renders a minute;
// - cablemaps/check-neighbors compares a cable map with CDP or LLDP detail text (#129): a prompt line
//   names the device, each neighbor is looked up by its port, and the cable's other end is compared:
//   match, port (right device, other port), different (another device), missing (no cable), and unseen
//   (a recorded cable on a device in the output whose port reports nothing), as NerdGram's own check;
//   diagrams/tags lists the cable maps a test links to a diagram;
// - ipplans/content answers an IP and VLAN plan a test sets, as {kind, path, hash, document}, and a
//   missing one with 404 "IP and VLAN plan not found" (#130); diagrams/tags lists the plans a test links;
// - find answers the documents that hold a value (#131), as NerdGram's findValue: an address matches a field
//   that is that address (equal) or a plan subnet that holds it (contains), any other text a field that holds
//   it without case (text), at most 20 matches a document; racks/content answers a rack elevation a test sets,
//   and impact?kind=device a test's report for a row (by row id or name: 404 for none, 400 ambiguous for two).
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
  /** Each ref's tags in a file, from its tag lines. */
  tags: (path: string) => Map<string, string[]>;
  /** How many PATCH /diagrams/tags calls to answer 409 conflict, as if someone saved in between. */
  conflicts: number;
  /** Diagnostics lint adds for a path, as if someone had edited the diagram in NerdGram. */
  lint: Map<string, FakeDiagnostic[]>;
  /** How many render calls to answer 429 rate_limited. */
  renderBusy: number;
  /** The color its pictures' lines are drawn in: light, as in NerdGram's default theme. */
  ink: string;
  /** How many lint calls to answer 500, as a NerdGram whose checks broke. */
  lintFails: number;
  /** How many pictures it drew. */
  renders: number;
  /** Cable maps by path, each a list of cables (#129). */
  cableMaps: Map<string, FakeCable[]>;
  /** The cable maps each diagram links, by the diagram's path. */
  linkedMaps: Map<string, string[]>;
  /** Every neighbor check asked for: the map, the protocol, and the text. */
  neighborChecks: { path: string; protocol: "cdp" | "lldp"; output: string }[];
  /** False for a NerdGram from before POST /api/v1/cablemaps/check-neighbors, which answers it as an unknown route. */
  checksNeighbors: boolean;
  /** False for a NerdGram from before GET /api/v1/diagrams/tags, which answers it as an unknown route. */
  readsTags: boolean;
  /** IP and VLAN plan documents by path (#130), as NerdGram stores them. */
  ipPlans: Map<string, Record<string, unknown>>;
  /** The IP and VLAN plans each diagram links, by the diagram's path. */
  linkedPlans: Map<string, string[]>;
  /** False for a NerdGram from before GET /api/v1/ipplans/content (3.2.10), which answers it as an unknown route. */
  readsPlans: boolean;
  /** Rack elevation documents by path (#131), as NerdGram stores them: {name, racks, devices, ports, pdus}. */
  racks: Map<string, Record<string, unknown>>;
  /** Impact reports a test sets, by `${path}#${device row id}`; any other device gets an empty report. */
  impacts: Map<string, Record<string, unknown>>;
  /** False for a NerdGram from before GET /api/v1/find and /api/v1/impact (3.5.1), which answers them as unknown routes. */
  findsValues: boolean;
};

/** One cable of a cable map: its ID and the device and port at each end. */
export type FakeCable = { id: string; a: { device: string; port: string }; b: { device: string; port: string } };

export type FakeDiagnostic = { ruleId: string; severity: "error" | "warning"; message: string; line: number; column?: number };

/** A 1×1 PNG: the fake draws every diagram as this when asked for PNG. */
export const FAKE_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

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
  if (!id) id = "n_node";
  else if (!/^[A-Za-z_]/.test(id) || RESERVED.has(id)) id = `n_${id}`;
  id = id.slice(0, 64);
  let unique = id;
  for (let n = 2; taken.has(unique.toLowerCase()); n++) unique = `${id.slice(0, 56)}_${n}`;
  taken.add(unique.toLowerCase());
  return unique;
}

/** The Mermaid text the fake writes for network JSON: one node per device, one line per link; the layered view tags each node l2 inside the block. */
export function mermaidOf(text: string, direction = "LR", view = "l2"): string {
  const doc = JSON.parse(text) as { devices?: { name: string; diagram?: string }[]; links?: { a: { device: string }; b: { device: string }; inferred?: boolean }[] };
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
  // A device with a diagram gets a click link to it, as NerdGram writes one.
  for (const device of doc.devices ?? []) if (device.diagram) lines.push(`  click ${ids.get(device.name.toLowerCase())} "nerdgram:${device.diagram}" "${device.name.replace(/"/g, "")}"`);
  if (view === "layered") for (const id of ids.values()) lines.push(`%% nerdgram:tag ${id} l2`);
  lines.push(END);
  return `${lines.join("\n")}\n`;
}

const nodesOf = (text: string) => new Set([...text.matchAll(/^ {2}([A-Za-z_][\w-]*)\["/gm)].map((match) => match[1]!));
const edgesOf = (text: string) => new Set([...text.matchAll(/^ {2}([A-Za-z_][\w-]*) (?:---|-\.-) ([A-Za-z_][\w-]*)$/gm)].map((match) => `${match[1]}>${match[2]}`));

const TAG_LINE = /^%% nerdgram:tag (\S+)((?: \S+)*)\s*$/;
const tagLines = (text: string) => text.split("\n").map((line) => TAG_LINE.exec(line)).map((match) => (match ? { ref: match[1]!, tags: match[2]!.trim().split(" ").filter(Boolean) } : null));
const tagsIn = (text: string) => {
  const out = new Map<string, string[]>();
  for (const line of tagLines(text)) if (line) out.set(line.ref, [...new Set([...(out.get(line.ref) ?? []), ...line.tags])]);
  return out;
};
const labelsOf = (text: string) => new Map([...text.matchAll(/^ {2}([A-Za-z_][\w-]*)\["([^"]*)"\]/gm)].map((match) => [match[1]!, match[2]!.replace(/#quot;/g, '"')]));
/** Links in source order as NerdGram refs them: from>to#n, n counting links of that pair from 0. */
const linkRefsOf = (text: string) => {
  const seen = new Map<string, number>();
  return [...text.matchAll(/^ {2}([A-Za-z_][\w-]*) (?:---|-\.-) ([A-Za-z_][\w-]*)$/gm)].map((match) => {
    const pair = `${match[1]}>${match[2]}`;
    const n = seen.get(pair) ?? 0;
    seen.set(pair, n + 1);
    return `${pair}#${n}`;
  });
};
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** NerdGram's tag edit: remove before add, an emptied line goes, a new tag joins the ref's first line, else a new line after the last tag line, else at the end. */
function editTags(text: string, changes: { ref: string; add: string[]; remove: string[] }[]): { text: string; added: number; removed: number } {
  let lines = text.replace(/\n$/, "").split("\n");
  let added = 0;
  let removed = 0;
  for (const change of changes) {
    const drop = new Set(change.remove);
    lines = lines.flatMap((line) => {
      const match = TAG_LINE.exec(line);
      if (!match || match[1] !== change.ref) return [line];
      const tags = match[2]!.trim().split(" ").filter(Boolean);
      const kept = tags.filter((item) => !drop.has(item));
      removed += tags.length - kept.length;
      return kept.length ? [`%% nerdgram:tag ${change.ref} ${kept.join(" ")}`] : [];
    });
    const have = new Set(tagsIn(lines.join("\n")).get(change.ref) ?? []);
    const fresh = [...new Set(change.add)].filter((item) => !have.has(item));
    if (fresh.length === 0) continue;
    added += fresh.length;
    const first = lines.findIndex((line) => TAG_LINE.exec(line)?.[1] === change.ref);
    if (first >= 0) lines[first] = `${lines[first]} ${fresh.join(" ")}`;
    else {
      const last = lines.reduce((at, line, index) => (TAG_LINE.test(line) ? index : at), -1);
      const line = `%% nerdgram:tag ${change.ref} ${fresh.join(" ")}`;
      if (last >= 0) lines.splice(last + 1, 0, line);
      else lines.push(line);
    }
  }
  return { text: `${lines.join("\n")}\n`, added, removed };
}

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
    tags: (path) => tagsIn(files.get(path)?.text ?? ""),
    conflicts: 0,
    lint: new Map(),
    renderBusy: 0,
    ink: "#d3d3d3",
    lintFails: 0,
    renders: 0,
    cableMaps: new Map(),
    linkedMaps: new Map(),
    neighborChecks: [],
    checksNeighbors: true,
    readsTags: true,
    ipPlans: new Map(),
    linkedPlans: new Map(),
    readsPlans: true,
    racks: new Map(),
    impacts: new Map(),
    findsValues: true,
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
      // The generated block is written anew; what follows its end marker stays.
      const tail = file ? (file.text.split(`${END}\n`)[1] ?? "") : "";
      const mermaid = mermaidOf(text, String(body.direction ?? "LR"), String(body.view ?? "l2")) + tail;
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
    } else if (method === "POST" && route === "/cablemaps/check-neighbors" && !state.checksNeighbors) {
      fail(res, 404, "Not found", "not_found");
    } else if (method === "POST" && route === "/cablemaps/check-neighbors") {
      const output = typeof body.output === "string" ? body.output : "";
      const map = state.cableMaps.get(path);
      if (!path.endsWith(".cablemap.json")) fail(res, 400, "path must be a cable map.", "invalid");
      else if (!output.trim()) fail(res, 400, "output is required: CDP or LLDP neighbor detail as text.", "invalid");
      else if (Buffer.byteLength(output) > 5 * 1024 * 1024) fail(res, 413, "That output is larger than 5 MB.", "too_large");
      else if (!map) fail(res, 404, "Cable map not found", "not_found");
      else {
        const protocol = /port id \(outgoing port\)/i.test(output) ? "cdp" : /local intf\s*:/i.test(output) ? "lldp" : null;
        if (!protocol) fail(res, 400, "That text is not CDP or LLDP detail. Use show cdp neighbors detail or show lldp neighbors detail.", "unsupported");
        else {
          state.neighborChecks.push({ path, protocol, output });
          send(res, 200, { path, protocol, ...checkNeighborText(map, protocol, output) });
        }
      }
    } else if (method === "GET" && route === "/ipplans/content" && !state.readsPlans) {
      fail(res, 404, "Not found", "not_found");
    } else if (method === "GET" && route === "/ipplans/content") {
      const plan = state.ipPlans.get(path);
      if (!plan) fail(res, 404, "IP and VLAN plan not found", "not_found");
      else {
        const document = { kind: "nerdgram.ipplan", version: 1, fields: [], hiddenColumns: [], rackElevations: [], overlapApprovals: [], ...plan };
        send(res, 200, { kind: "ipplans", path, hash: sha256(JSON.stringify(document)), document });
      }
    } else if (method === "GET" && (route === "/find" || route === "/impact" || route === "/racks/content") && !state.findsValues) {
      fail(res, 404, "Not found", "not_found");
    } else if (method === "GET" && route === "/find") {
      const q = (url.searchParams.get("q") ?? "").trim();
      const kinds = (url.searchParams.get("kinds") ?? "")
        .split(",")
        .map((kind) => kind.trim())
        .filter(Boolean);
      if (!q) fail(res, 400, "q is required", "invalid");
      else if (q.length > 200) fail(res, 400, "q is at most 200 characters.", "invalid");
      else if (q.length < 2) fail(res, 400, "q needs at least two characters.", "invalid");
      else if (kinds.some((kind) => !FIND_KINDS.includes(kind))) fail(res, 400, "kinds must list diagram, cablemap, circuits, runbook, racks, or ipplan.", "invalid");
      else send(res, 200, findIn(state, files, q, kinds.length ? kinds : FIND_KINDS));
    } else if (method === "GET" && route === "/racks/content") {
      const doc = state.racks.get(path);
      if (!path.endsWith(".racks.json")) fail(res, 400, "path must be a rack elevation.", "invalid");
      else if (!doc) fail(res, 404, "Rack elevation not found", "not_found");
      else {
        const document = rackDocument(doc);
        send(res, 200, { kind: "racks", path, hash: sha256(JSON.stringify(document)), document });
      }
    } else if (method === "GET" && route === "/impact") {
      const id = (url.searchParams.get("id") ?? "").trim();
      const doc = state.racks.get(path);
      if (url.searchParams.get("kind") !== "device") fail(res, 400, "kind must be one of device, cable, fiber, circuit, pdu.", "invalid");
      else if (!path.endsWith(".racks.json")) fail(res, 400, "path must be a rack elevation.", "invalid");
      else if (!doc) fail(res, 404, "Rack elevation not found", "not_found");
      else if (!id) fail(res, 400, "id is required: a row id or a name.", "invalid");
      else {
        const rows = rackDocument(doc).devices.filter((row) => row.id === id || row.name.trim().toLowerCase() === id.toLowerCase());
        if (rows.length === 0) fail(res, 404, `${path} has no device named ${id}.`, "not_found");
        else if (rows.length > 1) fail(res, 400, `${path} has more than one device named ${id}. Send its row id.`, "ambiguous");
        else send(res, 200, impactReport(state, path, String(doc.name ?? ""), rows[0]!));
      }
    } else if (!path) {
      fail(res, 400, "path is required", "invalid");
    } else if (!file) {
      fail(res, 404, "Not found", "not_found");
    } else if (method === "GET" && route === "/lint" && state.lintFails > 0) {
      state.lintFails -= 1;
      fail(res, 500, "Lint failed.", "internal");
    } else if (method === "GET" && route === "/lint") {
      const lines = file.text.split("\n");
      const broken = lines.flatMap((line, index) => {
        const match = /^\s*click (\S+) "(?:nerdgram:)?([^"]+\.mmd)"/.exec(line);
        if (!match || files.has(match[2]!)) return [];
        const name = match[2]!.split("/").pop();
        const message = `${name} isn't in this library. Use Link to diagram to pick a diagram in this library, or Repair links if the file was renamed.`;
        return [{ ruleId: "broken-click", severity: "warning", message, line: index + 1, column: 3 }];
      });
      const diagnostics = [...broken, ...(state.lint.get(path) ?? [])].map((item) => ({ from: 0, to: 0, column: 1, fixes: [], ...item }));
      send(res, 200, { path, diagnostics });
    } else if (method === "GET" && route === "/render") {
      const format = url.searchParams.get("format") ?? "svg";
      if (format !== "svg" && format !== "png") fail(res, 400, "format must be svg or png", "invalid");
      else if (state.renderBusy > 0) {
        state.renderBusy -= 1;
        res.setHeader("Retry-After", "12");
        fail(res, 429, "Too many render requests.", "rate_limited");
      } else {
        state.renders += 1;
        res.statusCode = 200;
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Cache-Control", "no-store");
        if (format === "png") {
          res.setHeader("Content-Type", "image/png");
          res.end(FAKE_PNG);
        } else {
          const labels = [...labelsOf(file.text).values()];
          const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
          const height = 40 + labels.length * 30;
          res.setHeader("Content-Type", "image/svg+xml");
          res.end(
            `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="${height}" viewBox="0 0 320 ${height}">` +
              `<title>${escape(path)}</title><script>try{parent.__nerdgramPictureScript=1;window.__nerdgramPictureScript=1}catch(e){}</script>` +
              `<g class="edgePaths" fill="none" stroke="${state.ink}"><path d="M10,10L10,${height - 10}"/></g><g fill="#cccccc"><text x="30" y="14" font-size="11">${escape(path)}</text></g>` +
              labels.map((label, index) => `<rect x="20" y="${20 + index * 30}" width="280" height="24" rx="6" fill="#e8f0fe" stroke="#3367d6"/><text x="30" y="${37 + index * 30}" font-family="sans-serif" font-size="13">${escape(label)}</text>`).join("") +
              `</svg>`,
          );
        }
      }
    } else if (method === "GET" && route === "/diagrams/tags" && !state.readsTags) {
      fail(res, 404, "Not found", "not_found");
    } else if (method === "GET" && route === "/diagrams/tags") {
      const tags = tagsIn(file.text);
      const labels = labelsOf(file.text);
      const nodes = [...nodesOf(file.text)];
      const links = linkRefsOf(file.text);
      const drawn = new Set([...nodes, ...links]);
      send(res, 200, {
        path,
        hash: sha256(file.text),
        mtimeMs: Date.now(),
        layers: false,
        linked: { ipPlans: state.linkedPlans.get(path) ?? [], cableMaps: state.linkedMaps.get(path) ?? [], circuitInventories: [], rackElevations: [] },
        elements: [
          ...nodes.map((ref) => ({ ref, kind: "node", label: labels.get(ref) ?? null, tags: tags.get(ref) ?? [], found: true })),
          ...links.map((ref) => ({ ref, kind: "link", label: null, tags: tags.get(ref) ?? tags.get(ref.replace(/#0$/, "")) ?? [], found: true })),
          ...[...tags.keys()].filter((ref) => !drawn.has(ref) && !drawn.has(`${ref}#0`)).map((ref) => ({ ref, kind: ref.includes(">") ? "link" : "node", label: null, tags: tags.get(ref)!, found: false })),
        ],
      });
    } else if (method === "PATCH" && route === "/diagrams/tags") {
      const changes = Array.isArray(body.changes) ? (body.changes as { ref?: unknown; add?: unknown; remove?: unknown }[]) : [];
      const list = (value: unknown) => (Array.isArray(value) ? value.map(String) : []);
      const bad = changes.find((change) => [...list(change.add), ...list(change.remove)].some((item) => !item || item.length > 200 || /\s/.test(item)));
      const tags = tagsIn(file.text);
      const drawn = new Set([...nodesOf(file.text), ...linkRefsOf(file.text)]);
      const unknown = changes.find((change) => !drawn.has(String(change.ref)) && !tags.has(String(change.ref)));
      if (changes.length === 0 || changes.length > 500) fail(res, 400, "changes can hold at most 500 entries", "invalid");
      else if (bad) fail(res, 400, "changes[0].add holds a tag that is empty, has a space, or is longer than 200 characters", "invalid");
      else if (unknown) fail(res, 400, `The diagram has no element ${String(unknown.ref)}.`, "unknown_ref", { ref: String(unknown.ref) });
      else if (state.locked.has(path)) fail(res, 423, "Alex is editing this diagram.", "locked");
      else if (state.conflicts > 0 || (typeof body.expectedHash === "string" && body.expectedHash !== sha256(file.text))) {
        if (state.conflicts > 0) state.conflicts -= 1;
        fail(res, 409, "The diagram changed since it was read.", "conflict", { current: { hash: sha256(file.text) } });
      } else {
        const edited = editTags(file.text, changes.map((change) => ({ ref: String(change.ref), add: list(change.add), remove: list(change.remove) })));
        const unchanged = edited.text === file.text;
        let revision: string | undefined;
        if (!unchanged) {
          revision = revisionId();
          file.revisions.push({ id: revision, createdAt: new Date().toISOString(), text: file.text, name: null, note: null });
          file.text = edited.text;
        }
        const after = tagsIn(file.text);
        send(res, 200, {
          path,
          hash: sha256(file.text),
          mtimeMs: Date.now(),
          ...(unchanged ? { unchanged: true } : { revisionId: revision }),
          added: edited.added,
          removed: edited.removed,
          elements: changes.map((change) => ({ ref: String(change.ref), tags: after.get(String(change.ref)) ?? [] })),
        });
      }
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

// --- cable maps checked against neighbors (#129) ------------------------------------------------

/** The part two spellings of a host share, as NerdGram compares names. */
function sameHost(left: string, right: string): boolean {
  const a = left.trim().toLowerCase();
  const b = right.trim().toLowerCase();
  if (a === b) return a !== "";
  if (a.includes(".") && b.includes(".")) return false;
  return a.split(".")[0] === b.split(".")[0];
}

/** A port as NerdGram compares it: long and short names alike. */
function fakePort(name: string): string {
  const compact = name.toLowerCase().replace(/\s+/g, "");
  for (const [pattern, key] of [
    [/^(?:tengigabitethernet|te)(?=\d)/, "te"],
    [/^(?:gigabitethernet|gi)(?=\d)/, "gi"],
    [/^(?:fastethernet|fa)(?=\d)/, "fa"],
    [/^(?:ethernet|eth|et)(?=\d)/, "et"],
  ] as const) {
    if (pattern.test(compact)) return compact.replace(pattern, key);
  }
  return compact;
}

type FakeNeighbor = { line: number; local: string; localPort: string; remote: string; remotePort: string };

/** The neighbors in CDP or LLDP detail text, each under the device its prompt line names. */
export function readNeighbors(protocol: "cdp" | "lldp", output: string): { links: FakeNeighbor[]; reporters: string[] } {
  const links: FakeNeighbor[] = [];
  const reporters: string[] = [];
  let device = "";
  let bag: { line: number; remote: string; localPort: string; remotePort: string } | null = null;
  const flush = () => {
    if (bag && device && bag.remote && bag.localPort && bag.remotePort) {
      links.push({ line: bag.line, local: device, localPort: bag.localPort, remote: bag.remote, remotePort: bag.remotePort });
      if (!reporters.includes(device)) reporters.push(device);
    }
    bag = null;
  };
  output.split("\n").forEach((raw, index) => {
    const line = raw.trim();
    const prompt = /^([A-Za-z][\w.-]{0,63})\s*[>#]\s*show\b/i.exec(line);
    if (prompt) {
      flush();
      device = prompt[1]!;
      return;
    }
    if (/^-{5,}$/.test(line)) {
      flush();
      return;
    }
    bag ??= { line: index + 1, remote: "", localPort: "", remotePort: "" };
    if (protocol === "cdp") {
      const id = /^Device ID:\s*(.+)$/i.exec(line);
      const ports = /^Interface:\s*(.*?)\s*,\s*Port ID \(outgoing port\):\s*(.+)$/i.exec(line);
      if (id) bag.remote = id[1]!.trim();
      if (ports) {
        bag.localPort = ports[1]!.trim();
        bag.remotePort = ports[2]!.trim();
      }
    } else {
      const local = /^Local Intf:\s*(.+)$/i.exec(line);
      const name = /^System Name:\s*(.+)$/i.exec(line);
      const port = /^Port id:\s*(.+)$/i.exec(line);
      if (local) bag.localPort = local[1]!.trim();
      if (name) bag.remote = name[1]!.trim();
      if (port) bag.remotePort = port[1]!.trim();
    }
  });
  flush();
  return { links, reporters };
}

const KINDS = ["different", "port", "missing", "no-port", "incomplete", "unnamed", "unseen"];

/** NerdGram's comparison of one cable map with the neighbors in the text (cableMap/neighborCheck.ts). */
function checkNeighborText(map: FakeCable[], protocol: "cdp" | "lldp", output: string) {
  const { links, reporters } = readNeighbors(protocol, output);
  const at = (device: string, port: string) =>
    map.flatMap((cable) =>
      [
        { near: cable.a, far: cable.b },
        { near: cable.b, far: cable.a },
      ]
        .filter((end) => sameHost(end.near.device, device) && fakePort(end.near.port) === fakePort(port))
        .map((end) => ({ cable, ...end })),
    );
  const place = (device: string, port: string) => `${device} ${port}`;
  const findings: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  const compared = new Set<string>();
  let matched = 0;
  for (const link of links) {
    seen.add(`${link.local.toLowerCase().split(".")[0]}\n${fakePort(link.localPort)}`);
    seen.add(`${link.remote.toLowerCase().split(".")[0]}\n${fakePort(link.remotePort)}`);
    const sees = `${place(link.local, link.localPort)} sees ${place(link.remote, link.remotePort)}.`;
    const base = { line: link.line, device: link.local, port: link.localPort, neighbor: link.remote, neighborPort: link.remotePort };
    const local = at(link.local, link.localPort)[0];
    const remote = local ? undefined : at(link.remote, link.remotePort)[0];
    const hit = local ?? remote;
    if (!hit) {
      findings.push({ ...base, kind: "missing", cable: "", path: "", message: `${sees} No cable in use is recorded on either port.` });
      continue;
    }
    compared.add(hit.cable.id);
    const other = local ? { device: link.remote, port: link.remotePort } : { device: link.local, port: link.localPort };
    const kind = !sameHost(hit.far.device, other.device) ? "different" : fakePort(hit.far.port) === fakePort(other.port) ? "match" : "port";
    if (kind === "match") {
      matched += 1;
      continue;
    }
    findings.push({ ...base, kind, cable: hit.cable.id, path: "", message: `${sees} ${hit.cable.id} records ${place(hit.near.device, hit.near.port)} to ${place(hit.far.device, hit.far.port)}.` });
  }
  const notes: string[] = [];
  for (const device of reporters) {
    const cables = map.flatMap((cable) => [{ cable, near: cable.a, far: cable.b }, { cable, near: cable.b, far: cable.a }].filter((end) => sameHost(end.near.device, device)));
    if (cables.length === 0) notes.push(`This map has no cable in use on ${device}. Check that the name is spelled the same in the map.`);
    for (const { cable, near, far } of cables) {
      if (compared.has(cable.id) || seen.has(`${device.toLowerCase().split(".")[0]}\n${fakePort(near.port)}`)) continue;
      compared.add(cable.id);
      findings.push({
        kind: "unseen",
        line: 0,
        device,
        port: near.port,
        neighbor: "",
        neighborPort: "",
        cable: cable.id,
        path: "",
        message: `${cable.id} records ${place(near.device, near.port)} to ${place(far.device, far.port)}. ${device} reports no neighbor on that port.`,
      });
    }
  }
  findings.sort((a, b) => KINDS.indexOf(String(a.kind)) - KINDS.indexOf(String(b.kind)) || Number(a.line) - Number(b.line));
  const differences = findings.filter((item) => item.kind !== "unseen" && item.kind !== "unnamed").length;
  const unseen = findings.filter((item) => item.kind === "unseen").length;
  return {
    devices: reporters,
    neighbors: links.length,
    matched,
    differences,
    unseen,
    findings: findings.slice(0, 500),
    more: Math.max(0, findings.length - 500),
    notes,
    summary: `Read ${links.length} neighbors. ${matched} match the map. ${differences === 0 ? "No differences." : `${differences} differences.`}`,
  };
}

const FIND_KINDS = ["diagram", "cablemap", "circuits", "runbook", "racks", "ipplan"];
const DEVICE_FIELDS: [string, string][] = [
  ["rack", "Rack"],
  ["position", "Position (U)"],
  ["name", "Name"],
  ["model", "Model"],
  ["serial", "Serial"],
  ["mgmtAddress", "Management address"],
  ["notes", "Notes"],
];
type RackDeviceRow = Record<string, string> & { id: string; name: string };

/** A rack elevation document as NerdGram normalizes it: every table there, every device field a string. */
function rackDocument(doc: Record<string, unknown>): { kind: string; version: 1; name: string; fields: Record<string, string>; racks: unknown[]; devices: RackDeviceRow[]; ports: unknown[]; pdus: unknown[] } {
  const devices = ((doc.devices as Record<string, unknown>[] | undefined) ?? []).map((row) => {
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(row)) out[key] = String(value ?? "");
    return { ...out, id: out.id ?? "", name: out.name ?? "" };
  });
  return { kind: "nerdgram.racks", version: 1, name: String(doc.name ?? ""), fields: {}, racks: (doc.racks as unknown[]) ?? [], devices, ports: [], pdus: [] };
}

/** An IPv4 address as a number, or null. Enough for the fake's address matches. */
function v4(text: string): number | null {
  const parts = text.trim().split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part) || Number(part) > 255)) return null;
  return parts.reduce((sum, part) => sum * 256 + Number(part), 0);
}

function holds(prefix: string, address: number): boolean {
  const [net, bits] = prefix.trim().split("/");
  const base = v4(net ?? "");
  const length = Number(bits);
  if (base === null || !Number.isInteger(length) || length < 0 || length > 32) return false;
  const size = 2 ** (32 - length);
  return Math.floor(base / size) === Math.floor(address / size);
}

/** GET /api/v1/find, as NerdGram's findValue answers it, over what the fake holds. */
function findIn(state: FakeNerdgramState, files: Map<string, { text: string }>, q: string, kinds: string[]) {
  const address = v4(q);
  const needle = q.toLowerCase();
  type Field = { where: string; field: string; value: string; target?: Record<string, unknown>; prefix?: boolean };
  const documents: { kind: string; path: string; name: string; matches: unknown[]; more: number }[] = [];
  const look = (kind: string, path: string, name: string, fields: Field[]) => {
    const matches: unknown[] = [];
    for (const field of fields) {
      const value = field.value.trim();
      if (!value) continue;
      let relation = "";
      if (address !== null) {
        if (v4(value.split("/")[0] ?? "") === address && !value.includes("/")) relation = "equal";
        else if (field.prefix && holds(value, address)) relation = "contains";
      } else if (value.toLowerCase().includes(needle)) relation = "text";
      if (relation) matches.push({ where: field.where, field: field.field, value: value.slice(0, 160), relation, ...(field.target ? { target: field.target } : {}) });
    }
    if (matches.length > 0) documents.push({ kind, path, name, matches: matches.slice(0, 20), more: Math.max(0, matches.length - 20) });
  };
  if (kinds.includes("diagram")) {
    for (const [path, file] of files) {
      look(
        "diagram",
        path,
        path.split("/").pop()!.replace(/\.mmd$/, ""),
        file.text.split("\n").map((value, index) => ({ where: `Line ${index + 1}`, field: "", value, target: { line: index + 1 } })),
      );
    }
  }
  if (kinds.includes("cablemap")) {
    for (const [path, cables] of state.cableMaps) {
      look(
        "cablemap",
        path,
        path.split("/").pop()!.replace(/\.cablemap\.json$/, ""),
        cables.flatMap((cable) => [
          { where: `Cable ${cable.id}`, field: "A device", value: cable.a.device, target: { cable: cable.id } },
          { where: `Cable ${cable.id}`, field: "B device", value: cable.b.device, target: { cable: cable.id } },
        ]),
      );
    }
  }
  if (kinds.includes("racks")) {
    for (const [path, doc] of state.racks) {
      const document = rackDocument(doc);
      look(
        "racks",
        path,
        document.name,
        document.devices.flatMap((row) =>
          DEVICE_FIELDS.map(([id, label]) => ({ where: `Device ${row.name || row.id}`, field: label, value: row[id] ?? "", target: { view: "devices", row: row.id, field: id } })),
        ),
      );
    }
  }
  if (kinds.includes("ipplan")) {
    for (const [path, plan] of state.ipPlans) {
      const subnets = (plan.subnets as Record<string, string>[] | undefined) ?? [];
      const hosts = (plan.hosts as Record<string, string>[] | undefined) ?? [];
      look("ipplan", path, String(plan.name ?? path), [
        ...subnets.map((row) => ({ where: `Subnet ${row.prefix}`, field: "Prefix", value: row.prefix ?? "", prefix: true, target: { view: "subnets", row: row.id, field: "prefix" } })),
        ...subnets.map((row) => ({ where: `Subnet ${row.prefix}`, field: "Gateway", value: row.gateway ?? "", target: { view: "subnets", row: row.id, field: "gateway" } })),
        ...hosts.map((row) => ({ where: `Host ${row.address}`, field: "Address", value: row.address ?? "", target: { view: "hosts", row: row.id, field: "address" } })),
        ...hosts.map((row) => ({ where: `Host ${row.address}`, field: "Device", value: row.device ?? "", target: { view: "hosts", row: row.id, field: "device" } })),
      ]);
    }
  }
  return { query: q, as: address !== null ? "address" : "text", documents: documents.slice(0, 200), truncated: documents.length > 200 };
}

/** GET /api/v1/impact?kind=device: the report a test set for the row, or an empty one. */
function impactReport(state: FakeNerdgramState, path: string, documentName: string, row: RackDeviceRow) {
  const set = state.impacts.get(`${path}#${row.id}`) ?? {};
  const empty = { power: 0, powerDown: 0, devices: 0, circuits: 0, cabling: 0, addresses: 0, documents: 0 };
  return {
    subject: { kind: "device", path, document: documentName, id: row.id, name: row.name, detail: row.rack ? `Rack ${row.rack}` : "" },
    power: [],
    devices: [],
    circuits: [],
    cabling: [],
    addresses: [],
    documents: [],
    notes: [],
    ...set,
    totals: { ...empty, ...(set.totals as Record<string, number> | undefined) },
  };
}
