/**
 * A client for NerdGram1337's automation API (`/api/v1`, contract 1).
 * Bearer token auth. Redirects are refused so the token is never sent to
 * another host. Error messages never include the token.
 */

import { CABLE_FINDING_KINDS, type CableFindingKind, type NeighborCheck } from "./nerdgramCabling.js";
import { readFindAnswer, readImpact, type FactDocumentKind, type FindAnswer, type ImpactFacts } from "./nerdgramFacts.js";
import { readPlanDocument, type PlanDocument } from "./nerdgramPlans.js";

export type NerdGramWhoami = { name: string; scope: "read" | "read-write" };

export class NerdGramError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** NerdGram's own error code, such as not_found or collision, when it sent one. */
    readonly code = "",
    /** Seconds NerdGram asked to wait (Retry-After) when it answered 429. */
    readonly retryAfter = 0,
  ) {
    super(message);
    this.name = "NerdGramError";
  }
}

const TIMEOUT_MS = 20000;

export function normalizeBaseUrl(raw: string): string {
  const url = new URL(raw.trim());
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Use an http:// or https:// address.");
  if (url.username || url.password) throw new Error("Put the token in the token field, not in the address.");
  url.hash = "";
  url.search = "";
  return url.toString().replace(/\/+$/, "");
}

const CONNECTION_WORDS: Record<string, string> = {
  ECONNREFUSED: "nothing listens there",
  EHOSTUNREACH: "there is no route to it",
  ENETUNREACH: "there is no route to it",
  ETIMEDOUT: "nothing answered",
  UND_ERR_CONNECT_TIMEOUT: "nothing answered",
  ECONNRESET: "the connection was closed",
  UND_ERR_SOCKET: "the connection was closed",
  ENOTFOUND: "the name does not resolve",
  EAI_AGAIN: "the name does not resolve",
  CERT_HAS_EXPIRED: "its certificate has expired",
  ERR_TLS_CERT_ALTNAME_INVALID: "its certificate is for another name",
  ERR_SSL_WRONG_VERSION_NUMBER: "it does not speak HTTPS on that port",
  ERR_SSL_PACKET_LENGTH_TOO_LONG: "it does not speak HTTPS on that port",
};

/** Why a request got no answer, in words (#214). fetch itself says only "fetch failed"; the reason is its cause. */
export function connectionProblem(error: unknown): string {
  if (!(error instanceof Error)) return "the request failed";
  if (error.name === "TimeoutError") return "the request timed out";
  // A name with several addresses fails with one error for each.
  const cause = error.cause as { code?: unknown; message?: unknown; errors?: { code?: unknown }[] } | undefined;
  const code = String(cause?.code ?? cause?.errors?.[0]?.code ?? "");
  if (Object.hasOwn(CONNECTION_WORDS, code)) return CONNECTION_WORDS[code]!;
  if (cause?.message === "unexpected redirect") return "it redirects to another address, which NerdPoll does not follow. Use the address it redirects to, such as https:// instead of http://";
  if (cause?.message === "bad port") return "web clients never use that port";
  if (/CERT|SELF_SIGNED|ISSUER|VERIFY/.test(code)) return `its certificate is not trusted (${code})`;
  return code ? `the connection failed (${code})` : "the connection failed";
}

async function send(baseUrl: string, token: string, method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body: unknown, accept: string): Promise<Response> {
  try {
    return await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: accept,
        "Accept-Version": "1",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw new NerdGramError(`Could not reach NerdGram at ${baseUrl}: ${connectionProblem(error)}.`, 0);
  }
}

/** The error for an answer that is not 2xx, from NerdGram's JSON error body when it sent one. */
function refused(response: Response, json: { error?: unknown; code?: unknown } | undefined): NerdGramError {
  const detail = typeof json?.error === "string" ? json.error : `HTTP ${response.status}`;
  const hint =
    response.status === 401
      ? " Check the API token."
      : response.status === 403 && /host|origin/i.test(detail)
        ? " Add this address to NERDGRAM_ALLOWED_HOSTS on the NerdGram server."
        : response.status === 403
          ? " The token needs the read-write scope."
          : "";
  const wait = Number.parseInt(response.headers.get("retry-after") ?? "", 10);
  return new NerdGramError(
    `NerdGram answered ${response.status}: ${detail.replace(/\.$/, "")}.${hint}`,
    response.status,
    typeof json?.code === "string" ? json.code : "",
    Number.isFinite(wait) && wait > 0 ? Math.min(wait, 3600) : 0,
  );
}

async function call(baseUrl: string, token: string, method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<unknown> {
  const response = await send(baseUrl, token, method, path, body, "application/json");
  const json = (await response.json().catch(() => undefined)) as { error?: unknown; code?: unknown } | undefined;
  if (!response.ok) throw refused(response, json);
  return json;
}

export async function whoami(baseUrl: string, token: string): Promise<NerdGramWhoami> {
  const json = (await call(baseUrl, token, "GET", "/api/v1/whoami")) as { name?: unknown; scope?: unknown } | undefined;
  if (json?.scope !== "read" && json?.scope !== "read-write") throw new NerdGramError("NerdGram did not return a token scope.", 502);
  return { name: typeof json.name === "string" ? json.name : "", scope: json.scope };
}

/** How NerdGram lays a diagram out (#117). groupBy '' groups nothing; the layered view takes none. */
export type DiagramLayout = {
  view: "l2" | "l3" | "layered";
  groupBy: GroupBy;
  direction: Direction;
  includeDown: boolean;
};

export type GroupBy = "" | "site" | "role" | "platform" | "vrf";
export type Direction = "LR" | "TD";

/**
 * What NerdGram groups by in each view (its network/generate.ts): Layer 2 by site, role, or platform,
 * Layer 3 by VRF, site, or role. The layered view tags them instead, and refuses groupBy.
 */
export const GROUP_BY_FOR_VIEW: Record<DiagramLayout["view"], readonly GroupBy[]> = {
  l2: ["", "site", "role", "platform"],
  l3: ["", "vrf", "site", "role"],
  layered: [""],
};

/** What upsert answers that NerdPoll uses: the Mermaid text it wrote, when NerdGram sent it. */
export type UpsertResult = { mermaid: string | null };

/**
 * Create or refresh one generated diagram. A later call to the same path replaces the generated block.
 * NerdGram keeps the text it replaced as a revision when the bytes changed, but does not say which (#126).
 */
export async function upsertNetworkDiagram(baseUrl: string, token: string, path: string, layout: DiagramLayout, document: unknown): Promise<UpsertResult> {
  const json = (await call(baseUrl, token, "POST", "/api/v1/generate/upsert", {
    path,
    format: "network",
    view: layout.view,
    ...(layout.groupBy ? { groupBy: layout.groupBy } : {}),
    direction: layout.direction,
    includeDown: layout.includeDown,
    text: JSON.stringify(document),
  })) as { path?: unknown; mermaid?: unknown } | undefined;
  // Every NerdGram names the diagram it wrote. An answer without it is another app's, and nothing was written (#213).
  if (typeof json?.path !== "string") throw new NerdGramError("The answer did not name the diagram, so another app may answer at this address. Check the address.", 502);
  return { mermaid: typeof json?.mermaid === "string" ? json.mermaid : null };
}

/** A named revision in NerdGram's history of one diagram (#126). */
export type NerdGramBaseline = { id: string; name: string; createdAt: string };

/**
 * Name the diagram as NerdGram holds it now: NerdGram copies the current file into a named revision.
 * Names are unique per diagram: 409 baseline_exists, and 409 baseline_limit past NerdGram's cap.
 */
export async function nameBaseline(baseUrl: string, token: string, path: string, name: string, note: string): Promise<NerdGramBaseline> {
  const json = (await call(baseUrl, token, "POST", "/api/v1/history/baseline", { path, name, ...(note ? { note } : {}) })) as Record<string, unknown> | undefined;
  if (typeof json?.id !== "string") throw new NerdGramError("NerdGram did not return the baseline it named.", 502);
  return { id: json.id, name: typeof json.name === "string" ? json.name : name, createdAt: typeof json.createdAt === "string" ? json.createdAt : "" };
}

/** Take the name off a baseline. NerdGram keeps the revision, as one of its unnamed ones. 404 when it is gone. */
export async function removeBaseline(baseUrl: string, token: string, path: string, id: string): Promise<void> {
  await call(baseUrl, token, "DELETE", "/api/v1/history/baseline", { path, id });
}

/** What changed in a diagram between two revisions, as NerdGram's history compares them. */
export type DiagramDiff = {
  counts: { nodesAdded: number; nodesRemoved: number; nodesChanged: number; edgesAdded: number; edgesRemoved: number; edgesChanged: number };
  summary: string[];
};

/** Compare two revisions of a diagram: from and to are revision ids or baseline names, or "current". */
export async function diagramDiff(baseUrl: string, token: string, path: string, from: string, to: string): Promise<DiagramDiff> {
  const query = new URLSearchParams({ path, from, to });
  const json = (await call(baseUrl, token, "GET", `/api/v1/history/diff?${query.toString()}`)) as { counts?: Record<string, unknown>; summary?: unknown } | undefined;
  const count = (key: string) => (typeof json?.counts?.[key] === "number" ? (json.counts[key] as number) : 0);
  return {
    counts: {
      nodesAdded: count("nodesAdded"),
      nodesRemoved: count("nodesRemoved"),
      nodesChanged: count("nodesChanged"),
      edgesAdded: count("edgesAdded"),
      edgesRemoved: count("edgesRemoved"),
      edgesChanged: count("edgesChanged"),
    },
    summary: Array.isArray(json?.summary) ? json.summary.filter((line): line is string => typeof line === "string").slice(0, 50) : [],
  };
}

/** The documents a diagram links in NerdGram that NerdPoll checks against: cable maps (#129) and IP and VLAN plans (#130). */
export type LinkedDocuments = { cableMaps: string[]; ipPlans: string[] };

/**
 * One IP and VLAN plan (GET /api/v1/ipplans/content, NerdGram 3.2.10 and later): its subnets, VLANs,
 * and hosts, every cell text (#130). NerdGram answers a missing plan and a route it does not have
 * both with 404; only its message tells them apart.
 */
export async function readIpPlan(baseUrl: string, token: string, path: string): Promise<PlanDocument> {
  let json: { document?: unknown } | undefined;
  try {
    json = (await call(baseUrl, token, "GET", `/api/v1/ipplans/content?${new URLSearchParams({ path }).toString()}`)) as { document?: unknown } | undefined;
  } catch (error) {
    if (error instanceof NerdGramError && error.status === 404) {
      throw new NerdGramError(
        /plan/i.test(error.message) ? `NerdGram has no IP and VLAN plan ${path}.` : "This NerdGram cannot read IP and VLAN plans. Update it to 3.2.10 or later.",
        404,
        error.code,
      );
    }
    throw error;
  }
  return readPlanDocument(json?.document) ?? (() => {
    throw new NerdGramError("NerdGram answered without an IP and VLAN plan.", 502);
  })();
}

/** Where a person opens an IP and VLAN plan in NerdGram. */
export function ipPlanUrl(baseUrl: string, path: string): string {
  return `${baseUrl}/tools/ipplans/edit/${path.split("/").filter(Boolean).map(encodeURIComponent).join("/")}`;
}

/** One node or link of a diagram, with its tags, as NerdGram reads them from the tag lines. found: the diagram draws it. */
export type TagElement = { ref: string; kind: "node" | "link"; label: string | null; tags: string[]; found: boolean };

/** A diagram's tags (GET /api/v1/diagrams/tags): hash is a SHA-256 of the file as it is now. */
export async function readTags(baseUrl: string, token: string, path: string): Promise<{ hash: string; elements: TagElement[] } & LinkedDocuments> {
  const json = (await call(baseUrl, token, "GET", `/api/v1/diagrams/tags?${new URLSearchParams({ path }).toString()}`)) as
    | { hash?: unknown; elements?: unknown; linked?: { cableMaps?: unknown; ipPlans?: unknown } }
    | undefined;
  const elements = Array.isArray(json?.elements) ? json.elements : [];
  const paths = (list: unknown, ext: string) =>
    (Array.isArray(list) ? list : []).filter((item): item is string => typeof item === "string" && item.endsWith(ext) && item.length <= 300).slice(0, 20);
  return {
    hash: typeof json?.hash === "string" ? json.hash : "",
    // The cable maps (#129) and IP and VLAN plans (#130) the diagram links, from its front matter.
    cableMaps: paths(json?.linked?.cableMaps, ".cablemap.json"),
    ipPlans: paths(json?.linked?.ipPlans, ".ipplan.json"),
    elements: elements
      .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null && typeof (item as { ref?: unknown }).ref === "string")
      .map((item) => ({
        ref: item.ref as string,
        kind: item.kind === "link" ? "link" : "node",
        label: typeof item.label === "string" ? item.label : null,
        tags: Array.isArray(item.tags) ? item.tags.filter((tag): tag is string => typeof tag === "string") : [],
        found: item.found !== false,
      })),
  };
}

export type TagChange = { ref: string; add?: string[]; remove?: string[] };

/**
 * Change tags (PATCH /api/v1/diagrams/tags), at most 500 changes a call. With expectedHash, NerdGram
 * answers 409 conflict when the file changed since. 400 unknown_ref for a ref the diagram neither draws
 * nor tags, 423 while someone has it open.
 */
export async function patchTags(
  baseUrl: string,
  token: string,
  path: string,
  changes: TagChange[],
  expectedHash: string,
): Promise<{ hash: string; added: number; removed: number }> {
  const json = (await call(baseUrl, token, "PATCH", "/api/v1/diagrams/tags", { path, changes, ...(expectedHash ? { expectedHash } : {}) })) as
    | { hash?: unknown; added?: unknown; removed?: unknown }
    | undefined;
  return {
    hash: typeof json?.hash === "string" ? json.hash : "",
    added: typeof json?.added === "number" ? json.added : 0,
    removed: typeof json?.removed === "number" ? json.removed : 0,
  };
}

/**
 * Move a diagram, with its data file, history, and the click links other
 * diagrams have to it (updateLinks), as NerdGram's own rename does (#118).
 * NerdGram answers 404 not_found when the diagram is gone, 409 collision when
 * the new path is taken, and 423 while someone has the diagram open.
 */
export async function renameDiagram(baseUrl: string, token: string, from: string, to: string): Promise<void> {
  await call(baseUrl, token, "POST", "/api/v1/diagrams/rename", { from, to, updateLinks: true });
}

/** One problem NerdGram's diagram checks found (GET /api/v1/lint), as NerdPoll keeps it. */
export type LintMessage = { ruleId: string; severity: "error" | "warning"; message: string; line: number };

/** NerdGram's checks of a saved diagram (#128): its lint, the same as Diagram checks in its editor. */
export async function lintDiagram(baseUrl: string, token: string, path: string): Promise<LintMessage[]> {
  const json = (await call(baseUrl, token, "GET", `/api/v1/lint?${new URLSearchParams({ path }).toString()}`)) as { diagnostics?: unknown } | undefined;
  if (!Array.isArray(json?.diagnostics)) throw new NerdGramError("NerdGram answered without a list of diagnostics.", 502);
  return json.diagnostics.flatMap((item: unknown) => {
    const entry = (item ?? {}) as { ruleId?: unknown; severity?: unknown; message?: unknown; line?: unknown };
    if (typeof entry.message !== "string") return [];
    return [
      {
        ruleId: typeof entry.ruleId === "string" ? entry.ruleId.slice(0, 60) : "",
        severity: entry.severity === "error" ? "error" : "warning",
        message: entry.message.slice(0, 300),
        line: typeof entry.line === "number" && Number.isInteger(entry.line) && entry.line > 0 ? entry.line : 0,
      } satisfies LintMessage,
    ];
  });
}

const FINDING_KINDS = new Set<string>(CABLE_FINDING_KINDS);
const text = (value: unknown, max: number) => (typeof value === "string" ? value.slice(0, max) : "");
const whole = (value: unknown) => (typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0);

/**
 * Compare a cable map with CDP or LLDP detail text (POST /api/v1/cablemaps/check-neighbors, #129),
 * one protocol a call. Needs only a read token; NerdGram neither saves nor logs the text.
 */
export async function checkNeighbors(baseUrl: string, token: string, path: string, output: string): Promise<NeighborCheck> {
  let json: Record<string, unknown> | undefined;
  try {
    json = (await call(baseUrl, token, "POST", "/api/v1/cablemaps/check-neighbors", { path, output })) as Record<string, unknown> | undefined;
  } catch (error) {
    // NerdGram answers a missing map and a route it does not have both with 404: only its message tells them apart.
    if (error instanceof NerdGramError && error.status === 404) {
      throw new NerdGramError(
        /cable map/i.test(error.message) ? `NerdGram has no cable map ${path}.` : "This NerdGram cannot check cable maps against neighbors. Update it to 3.5.3 or later.",
        404,
        error.code,
      );
    }
    throw error;
  }
  if (!json || !Array.isArray(json.findings)) throw new NerdGramError("NerdGram answered without a list of findings.", 502);
  return {
    neighbors: whole(json.neighbors),
    matched: whole(json.matched),
    differences: whole(json.differences),
    unseen: whole(json.unseen),
    more: whole(json.more),
    findings: json.findings.flatMap((item: unknown) => {
      const entry = (item ?? {}) as Record<string, unknown>;
      if (typeof entry.kind !== "string" || !FINDING_KINDS.has(entry.kind)) return [];
      return [
        {
          kind: entry.kind as CableFindingKind,
          device: text(entry.device, 255),
          port: text(entry.port, 200),
          neighbor: text(entry.neighbor, 255),
          neighborPort: text(entry.neighborPort, 200),
          cable: text(entry.cable, 200),
          message: text(entry.message, 500),
        },
      ];
    }),
    notes: Array.isArray(json.notes) ? json.notes.filter((note): note is string => typeof note === "string").map((note) => note.slice(0, 300)).slice(0, 10) : [],
  };
}

export type PictureFormat = "svg" | "png";

/** The most NerdPoll takes of a picture: NerdGram refuses an SVG over 8,000,000 characters. */
export const MAX_PICTURE_BYTES = 16 * 1024 * 1024;

/**
 * A saved diagram as NerdGram draws it (GET /api/v1/render), as SVG or PNG (#128). NerdGram allows
 * 30 renders a minute per token and answers 429 with Retry-After past that. The picture is not
 * trusted: whoever shows it must never put it into a page as markup.
 */
export async function renderDiagram(baseUrl: string, token: string, path: string, format: PictureFormat): Promise<{ contentType: string; body: Buffer }> {
  const response = await send(baseUrl, token, "GET", `/api/v1/render?${new URLSearchParams({ path, format }).toString()}`, undefined, format === "svg" ? "image/svg+xml" : "image/png");
  if (!response.ok) throw refused(response, (await response.json().catch(() => undefined)) as { error?: unknown; code?: unknown } | undefined);
  const contentType = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  const expected = format === "svg" ? "image/svg+xml" : "image/png";
  if (contentType !== expected) throw new NerdGramError(`NerdGram answered with ${contentType || "no content type"}, not ${expected}.`, 502);
  const length = Number(response.headers.get("content-length") ?? 0);
  if (length > MAX_PICTURE_BYTES) throw new NerdGramError("NerdGram's picture of this diagram is too large to show here; open it in NerdGram.", 502, "too_large");
  const body = Buffer.from(await response.arrayBuffer());
  if (body.length > MAX_PICTURE_BYTES) throw new NerdGramError("NerdGram's picture of this diagram is too large to show here; open it in NerdGram.", 502, "too_large");
  return { contentType, body };
}

/** The message for a 404 from the lookups NerdGram 3.5.1 added: an unknown route means an older NerdGram. */
function lookupMissing(error: unknown, found: (message: string) => string | null): never {
  if (error instanceof NerdGramError && error.status === 404) {
    const known = found(error.message);
    throw new NerdGramError(known ?? "This NerdGram cannot look up devices. Update it to 3.5.1 or later.", 404, error.code);
  }
  throw error;
}

/** GET /api/v1/find: the library documents that hold a value, with the fields that match (#131). */
export async function findValue(baseUrl: string, token: string, query: string, kinds: readonly FactDocumentKind[]): Promise<FindAnswer> {
  try {
    return readFindAnswer(await call(baseUrl, token, "GET", `/api/v1/find?${new URLSearchParams({ q: query, kinds: kinds.join(",") }).toString()}`));
  } catch (error) {
    return lookupMissing(error, () => null);
  }
}

/** GET /api/v1/racks/content: a rack elevation's document. */
export async function readRackElevation(baseUrl: string, token: string, path: string): Promise<unknown> {
  try {
    const json = (await call(baseUrl, token, "GET", `/api/v1/racks/content?${new URLSearchParams({ path }).toString()}`)) as { document?: unknown } | undefined;
    if (!json?.document || typeof json.document !== "object") throw new NerdGramError("NerdGram answered without a rack elevation.", 502);
    return json.document;
  } catch (error) {
    return lookupMissing(error, (message) => (/elevation/i.test(message) ? `NerdGram has no rack elevation ${path}.` : null));
  }
}

/** GET /api/v1/impact?kind=device: what depends on one device of a rack elevation, by its row id. */
export async function deviceImpact(baseUrl: string, token: string, path: string, id: string): Promise<ImpactFacts> {
  try {
    return readImpact(await call(baseUrl, token, "GET", `/api/v1/impact?${new URLSearchParams({ kind: "device", path, id }).toString()}`));
  } catch (error) {
    return lookupMissing(error, (message) => (/has no device|elevation/i.test(message) ? message.replace(/^NerdGram answered 404: /, "") : null));
  }
}

const EDITORS: Record<FactDocumentKind, string> = {
  diagram: "edit",
  cablemap: "tools/cables/edit",
  circuits: "tools/circuits/edit",
  runbook: "tools/runbooks/edit",
  racks: "tools/racks/edit",
  ipplan: "tools/ipplans/edit",
};

/** Where NerdGram opens a library document of any kind: its editor, at its workspace path. */
export function libraryUrl(baseUrl: string, kind: FactDocumentKind, path: string): string {
  return `${baseUrl}/${EDITORS[kind]}/${path.split("/").filter(Boolean).map(encodeURIComponent).join("/")}`;
}

/** NerdGram's Impact view of one device of a rack elevation. */
export function impactUrl(baseUrl: string, path: string, id: string): string {
  return `${baseUrl}/impact?${new URLSearchParams({ kind: "device", path, id }).toString()}`;
}

/** Where NerdGram opens a diagram: its editor, at the diagram's workspace path. */
export function diagramUrl(baseUrl: string, path: string): string {
  return `${baseUrl}/edit/${path.split("/").filter(Boolean).map(encodeURIComponent).join("/")}`;
}

/** Text without the characters of `start` before it and those of `end` after it. */
function trimOf(text: string, start: string, end: string): string {
  let from = 0;
  let to = text.length;
  while (from < to && start.includes(text[from]!)) from += 1;
  while (to > from && end.includes(text[to - 1]!)) to -= 1;
  return text.slice(from, to);
}

/** A workspace path NerdGram accepts: folder/Network name.mmd, with unsafe characters replaced. */
export function diagramPath(folder: string, networkName: string): string {
  const clean = (part: string) =>
    trimOf(part.replace(/[^A-Za-z0-9 _.-]/g, "-").replace(/\.{2,}/g, "."), ". -", ". ").slice(0, 100);
  const folders = folder
    .split("/")
    .map(clean)
    .filter(Boolean);
  return [...folders, `${clean(networkName) || "network"}.mmd`].join("/");
}
