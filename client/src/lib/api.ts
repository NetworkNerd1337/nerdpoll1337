import { jumpToHttps } from "./https";

/** A failed API call. `message` is the server's user-facing text. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type Listener = (error: ApiError) => void;
const listeners = new Set<Listener>();

/** Called when any request comes back 401, 403 password_change_required or mfa_setup_required, or 409 not_master, so the app can react. */
export function onAuthProblem(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export async function api<T>(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      credentials: "same-origin",
      headers: { Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError("NerdPoll did not answer. Check that the server is running.", 0, "network");
  }
  const json = (await response.json().catch(() => ({}))) as { error?: string; code?: string; details?: unknown };
  if (!response.ok) {
    const error = new ApiError(json.error ?? `The request failed (HTTP ${response.status}).`, response.status, json.code ?? "error", json.details);
    // HTTPS was turned on while this page was open (#218).
    if (error.code === "https_required") jumpToHttps();
    // not_master: this node handed the master role over while the page was open (#165).
    if (error.code === "unauthorized" || error.code === "password_change_required" || error.code === "mfa_setup_required" || error.code === "not_master") {
      if (!path.startsWith("/auth/")) for (const listener of listeners) listener(error);
    }
    throw error;
  }
  return json as T;
}

/**
 * A GET whose answer is a file, such as a picture NerdGram drew (#128), as a Blob. A failure is an
 * ApiError with the server's message, as for any other call.
 */
export async function getBlob(path: string): Promise<Blob> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, { method: "GET", credentials: "same-origin" });
  } catch {
    throw new ApiError("NerdPoll did not answer. Check that the server is running.", 0, "network");
  }
  if (!response.ok) {
    const json = (await response.json().catch(() => ({}))) as { error?: string; code?: string; details?: unknown };
    const error = new ApiError(json.error ?? `The request failed (HTTP ${response.status}).`, response.status, json.code ?? "error", json.details);
    if (error.code === "unauthorized" || error.code === "password_change_required" || error.code === "mfa_setup_required") {
      for (const listener of listeners) listener(error);
    }
    throw error;
  }
  return response.blob();
}

export const get = <T>(path: string) => api<T>("GET", path);
export const post = <T>(path: string, body: unknown = {}) => api<T>("POST", path, body);
export const put = <T>(path: string, body: unknown) => api<T>("PUT", path, body);
export const patch = <T>(path: string, body: unknown) => api<T>("PATCH", path, body);
export const del = <T>(path: string) => api<T>("DELETE", path);

/** Build a query string, leaving out empty values. */
export function query(params: Record<string, string | number | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}

/** What a form calls a field, where that is not what the API's name for it reads as. */
const FIELD_LABELS: Record<string, string> = {
  linkUrl: "Address for links",
  url: "Address",
  baseUrl: "Address",
  snmpTimeoutMs: "Timeout (ms)",
  snmpRetries: "Retries",
  snmpPort: "Port",
  concurrency: "Hosts at once",
};

/** A field of the API in words: `secrets.authKey` is Auth key, `pollNodes.0` is Poll nodes. */
function fieldLabel(field: string): string {
  const name = field.split(".").filter((part) => !/^\d+$/.test(part)).at(-1) ?? field;
  const words = name.replace(/([a-z\d])([A-Z])/g, "$1 $2").toLowerCase();
  return FIELD_LABELS[name] ?? words.replace(/\b(snmp|ssh|gnmi|udp|url|ip|id)(s?)\b/g, (_, word: string, s: string) => word.toUpperCase() + s).replace(/^./, (first) => first.toUpperCase());
}

/** A refusal that does not say which field it is about. */
const UNNAMED = /^(Invalid |Too (?:big|small)|Unknown field|Use (?!an? https?:)|Enter a valid |Give it )/;

/**
 * An error in words for a person. The API puts its own name of a field before what is wrong with it
 * (`targets: 10.0.0.0/33 is not …`), which scripts want and no form shows (#340). What is wrong
 * mostly says itself which field it means; where it does not, the field's label goes first.
 */
export function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const named = error instanceof ApiError && error.code === "invalid" ? /^([a-z]\w*(?:\.\w+)*): (.+)$/s.exec(text) : null;
  if (!named) return text;
  const [, field, wrong] = named as unknown as [string, string, string];
  return UNNAMED.test(wrong) ? `${fieldLabel(field)}: ${wrong}` : wrong;
}
