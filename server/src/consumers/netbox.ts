/**
 * A client for NetBox's REST API (#75), with fetch and no package. NetBox 4.0
 * or later: every field NerdPoll writes (a device's `role`, a custom field's
 * `object_types`, a cable's `a_terminations` and `b_terminations`, interface
 * types, IP assignment) is the same from 4.0 to 4.7, checked against NetBox's
 * own source at those releases. MAC addresses changed in 4.2 and are not sent.
 *
 * The token goes in the Authorization header: `Bearer` for a v2 token (it
 * starts with nbt_, NetBox 4.5 and later), `Token` for a v1 token. Redirects
 * are refused, so the token is never sent to another host. No message holds
 * the token.
 */
import { httpFail } from "../http.js";

/** The tag on every object NerdPoll creates. */
export const TAG = { name: "NerdPoll", slug: "nerdpoll", color: "4b0082", description: "Created and kept up to date by NerdPoll1337." };

/** The custom field on each device NerdPoll creates: NerdPoll's device ID. */
export const CUSTOM_FIELD = { name: "nerdpoll_device_id", label: "NerdPoll device ID", description: "The device's ID in NerdPoll1337, which created it." };

/** The oldest NetBox NerdPoll writes to. */
export const MIN_NETBOX = [4, 0] as const;

export type NbRef = { id: number; name?: string; slug?: string };
export type NbDevice = {
  id: number;
  name: string | null;
  serial?: string;
  site?: NbRef | null;
  role?: NbRef | null;
  device_type?: NbRef | null;
  platform?: NbRef | null;
  primary_ip4?: NbRef | null;
  primary_ip6?: NbRef | null;
  tags?: { slug: string }[];
  custom_fields?: Record<string, unknown>;
};
export type NbInterface = {
  id: number;
  name: string;
  type?: { value?: string } | string;
  enabled?: boolean;
  description?: string;
  lag?: NbRef | null;
  mode?: { value?: string | null } | string | null;
  untagged_vlan?: NbRef | null;
  tagged_vlans?: NbRef[];
  cable?: NbRef | number | null;
  tags?: { slug: string }[];
};
export type NbIp = { id: number; address: string; assigned_object_type?: string | null; assigned_object_id?: number | null; vrf?: NbRef | null; tags?: { slug: string }[] };
export type NbVlan = { id: number; vid: number; name: string; tags?: { slug: string }[] };
export type NbCable = { id: number };
/** A NetBox inventory item (#132): a part inside a device. */
export type NbInventoryItem = { id: number; name: string; part_id?: string; serial?: string; description?: string; manufacturer?: NbRef | null; tags?: { slug: string }[] };

/** What the sync needs from NetBox: reads, and writes to objects by id. */
export interface NetboxApi {
  /** NetBox's version, x.y.z. Fails when NetBox is older than MIN_NETBOX. */
  version(): Promise<string>;
  /** Every object matching the query, page by page. */
  list<T>(path: string, query?: Record<string, string>): Promise<T[]>;
  create<T>(path: string, body: Record<string, unknown>): Promise<T>;
  patch(path: string, id: number, body: Record<string, unknown>): Promise<void>;
  remove(path: string, id: number): Promise<void>;
}

/**
 * fatal: the sync cannot go on (NetBox is out of reach or answers with a
 * server error, the token is refused, the version is too old). Otherwise one
 * object was refused, and the sync goes on with the rest.
 */
export class NetboxError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly fatal: boolean,
  ) {
    super(message);
    this.name = "NetboxError";
  }
}

/** A NetBox address: http(s), https unless plain HTTP is allowed, no user name or password, no query. Without a trailing slash. */
export function checkNetboxUrl(raw: string, allowHttp: boolean): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    httpFail("invalid", "url: Enter NetBox's full address, such as https://netbox.example.com");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") httpFail("invalid", "url: Use an https:// address.");
  if (url.protocol === "http:" && !allowHttp) httpFail("invalid", "url: Use an https:// address, or turn on Allow plain HTTP for this connection.");
  if (url.username || url.password) httpFail("invalid", "url: Put no user name or password in the address. Put the API token in the token field.");
  url.hash = "";
  url.search = "";
  // NetBox's own paths start with /api/; an address ending in /api is NetBox's address with /api added.
  return url.toString().replace(/\/+$/, "").replace(/\/api$/, "");
}

/** The leading x.y.z of NetBox's version, as numbers. */
export function parseVersion(text: string): [number, number, number] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(text.trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

const PAGE = 1000;

/** NetBox's error body as one sentence: {"detail": ...}, {"field": ["..."]}, or a list of those. */
function describe(body: unknown): string {
  if (typeof body === "string") return body.slice(0, 300);
  if (Array.isArray(body)) return body.map(describe).filter(Boolean).join(" ");
  if (body && typeof body === "object") {
    const record = body as Record<string, unknown>;
    if (typeof record.detail === "string") return record.detail;
    return Object.entries(record)
      .map(([field, value]) => {
        const text = Array.isArray(value) ? value.map((item) => (typeof item === "string" ? item : describe(item))).join(" ") : describe(value);
        return field === "non_field_errors" || field === "__all__" ? text : `${field}: ${text}`;
      })
      .join(" ")
      .slice(0, 500);
  }
  return "";
}

export class NetboxClient implements NetboxApi {
  constructor(
    readonly baseUrl: string,
    private readonly token: string,
    private readonly timeoutMs = 30_000,
  ) {}

  private authorization(): string {
    return this.token.startsWith("nbt_") ? `Bearer ${this.token}` : `Token ${this.token}`;
  }

  private async request(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: this.authorization(),
          Accept: "application/json",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      const cause = error instanceof Error ? (error.cause as { code?: unknown } | undefined) : undefined;
      const reason = timedOut ? "no answer in time" : typeof cause?.code === "string" ? cause.code : "it could not connect or redirected";
      throw new NetboxError(`Could not reach NetBox at ${this.baseUrl}: ${reason}.`, 0, true);
    }
    if (response.status === 204) return undefined;
    const text = await response.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    if (response.ok) {
      if (json === undefined && method !== "DELETE") throw new NetboxError(`NetBox answered ${response.status} without JSON. Check the address: it should be NetBox's own.`, response.status, true);
      return json;
    }
    const detail = describe(json) || `HTTP ${response.status}`;
    if (response.status === 401 || response.status === 403) {
      // NetBox answers 403 both to a token it does not accept and to one whose user lacks a permission.
      throw new NetboxError(
        `NetBox answered ${response.status} to ${method} ${path.split("?")[0]}: ${detail}. Check the API token, that it is write enabled, and that its user has the permissions in the NetBox section of the docs.`,
        response.status,
        method === "GET",
      );
    }
    if (response.status === 404 && method === "GET") throw new NetboxError(`NetBox answered 404 to ${path.split("?")[0]}. Check the address: it should be NetBox's own, without /api.`, 404, true);
    throw new NetboxError(`NetBox answered ${response.status}: ${detail}`, response.status, response.status >= 500);
  }

  async version(): Promise<string> {
    const status = (await this.request("GET", "/api/status/")) as Record<string, unknown> | undefined;
    const text = typeof status?.["netbox-version"] === "string" ? status["netbox-version"] : "";
    const parsed = parseVersion(text);
    if (!parsed) throw new NetboxError("NetBox did not say its version at /api/status/. Check the address: it should be NetBox's own.", 502, true);
    const [major, minor] = parsed;
    if (major < MIN_NETBOX[0] || (major === MIN_NETBOX[0] && minor < MIN_NETBOX[1])) {
      throw new NetboxError(`NetBox ${parsed.join(".")} is older than NerdPoll supports. Use NetBox ${MIN_NETBOX.join(".")} or later.`, 400, true);
    }
    return parsed.join(".");
  }

  async list<T>(path: string, query: Record<string, string> = {}): Promise<T[]> {
    const items: T[] = [];
    for (let offset = 0; ; offset += PAGE) {
      const params = new URLSearchParams({ ...query, limit: String(PAGE), offset: String(offset) });
      const page = (await this.request("GET", `${path}?${params.toString()}`)) as { count?: number; results?: T[] } | undefined;
      const results = Array.isArray(page?.results) ? page.results : [];
      items.push(...results);
      if (results.length < PAGE || items.length >= (page?.count ?? 0)) return items;
    }
  }

  async create<T>(path: string, body: Record<string, unknown>): Promise<T> {
    return (await this.request("POST", path, body)) as T;
  }

  async patch(path: string, id: number, body: Record<string, unknown>): Promise<void> {
    await this.request("PATCH", `${path}${id}/`, body);
  }

  async remove(path: string, id: number): Promise<void> {
    await this.request("DELETE", `${path}${id}/`);
  }

  /** Test: the version, and that the token can read devices. Writes nothing. */
  async check(): Promise<{ version: string; message: string }> {
    const version = await this.version();
    await this.request("GET", "/api/dcim/devices/?limit=1");
    return { version, message: `Connected to NetBox ${version}. The token can read devices. Run a dry run to see what a sync would write.` };
  }
}
