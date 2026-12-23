/**
 * A client for NerdGram1337's automation API (`/api/v1`, contract 1).
 * Bearer token auth. Redirects are refused so the token is never sent to
 * another host. Error messages never include the token.
 */

export type NerdGramWhoami = { name: string; scope: "read" | "read-write" };

export class NerdGramError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** NerdGram's own error code, such as not_found or collision, when it sent one. */
    readonly code = "",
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

async function call(baseUrl: string, token: string, method: "GET" | "POST", path: string, body?: unknown): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        "Accept-Version": "1",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    const reason = error instanceof Error ? (error.name === "TimeoutError" ? "the request timed out" : error.message) : String(error);
    throw new NerdGramError(`Could not reach NerdGram at ${baseUrl}: ${reason}.`, 0);
  }
  const json = (await response.json().catch(() => undefined)) as { error?: unknown; code?: unknown } | undefined;
  if (!response.ok) {
    const detail = typeof json?.error === "string" ? json.error : `HTTP ${response.status}`;
    const hint =
      response.status === 401
        ? " Check the API token."
        : response.status === 403 && /host|origin/i.test(detail)
          ? " Add this address to NERDGRAM_ALLOWED_HOSTS on the NerdGram server."
          : response.status === 403
            ? " The token needs the read-write scope."
            : "";
    throw new NerdGramError(`NerdGram answered ${response.status}: ${detail.replace(/\.$/, "")}.${hint}`, response.status, typeof json?.code === "string" ? json.code : "");
  }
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

/** Create or refresh one generated diagram. A later call to the same path replaces the generated block. */
export async function upsertNetworkDiagram(baseUrl: string, token: string, path: string, layout: DiagramLayout, document: unknown): Promise<unknown> {
  return call(baseUrl, token, "POST", "/api/v1/generate/upsert", {
    path,
    format: "network",
    view: layout.view,
    ...(layout.groupBy ? { groupBy: layout.groupBy } : {}),
    direction: layout.direction,
    includeDown: layout.includeDown,
    text: JSON.stringify(document),
  });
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

/** Where NerdGram opens a diagram: its editor, at the diagram's workspace path. */
export function diagramUrl(baseUrl: string, path: string): string {
  return `${baseUrl}/edit/${path.split("/").filter(Boolean).map(encodeURIComponent).join("/")}`;
}

/** A workspace path NerdGram accepts: folder/Network name.mmd, with unsafe characters replaced. */
export function diagramPath(folder: string, networkName: string): string {
  const clean = (part: string) =>
    part
      .replace(/[^A-Za-z0-9 _.-]/g, "-")
      .replace(/\.{2,}/g, ".")
      .replace(/^[.\s-]+|[.\s]+$/g, "")
      .slice(0, 100);
  const folders = folder
    .split("/")
    .map(clean)
    .filter(Boolean);
  return [...folders, `${clean(networkName) || "network"}.mmd`].join("/");
}
