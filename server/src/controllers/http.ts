import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { checkServerIdentity } from "node:tls";
import { startingAuthorities } from "../https/trust.js";

/**
 * How NerdPoll talks to a controller (#305). The seam is one GET: there is no
 * way to send anything else through it, so nothing here can change a
 * controller. Tests answer it from memory.
 */
export type ControllerRequest = {
  url: URL;
  /** Holds the key. Never logged. */
  headers: Record<string, string>;
  /** A certificate (PEM) to trust besides the usual authorities, or "". */
  caCertificate: string;
  /** The name the certificate must hold, or "" for the host in the address. */
  tlsServerName: string;
};

export type ControllerResponse = { status: number; headers: Record<string, string>; body: string };

export type ControllerGet = (request: ControllerRequest) => Promise<ControllerResponse>;

/** Why a controller could not be read. The message names the host and what it said, never the key. */
export class ControllerError extends Error {
  constructor(
    message: string,
    readonly status = 0,
  ) {
    super(message);
    this.name = "ControllerError";
  }
}

const TIMEOUT_MS = 60_000;
/** The largest answer read. A site with 500 devices answers with a few megabytes. */
const MAX_BYTES = 64 * 1024 * 1024;

/** One GET over TLS, with verification on. Redirects are not followed: the key goes to the host it was entered for. */
export const httpsGet: ControllerGet = (request) =>
  new Promise((resolve, reject) => {
    const host = request.url.hostname.replace(/^\[|\]$/g, "");
    const name = request.tlsServerName || host;
    const outgoing = httpsRequest(
      request.url,
      {
        method: "GET",
        headers: { accept: "application/json", "user-agent": "NerdPoll1337", ...request.headers },
        ...(request.caCertificate ? { ca: [...startingAuthorities(), request.caCertificate] } : {}),
        // SNI takes a name, not an address. The certificate is checked against the name, or else the address.
        servername: isIP(name) ? "" : name,
        ...(request.tlsServerName ? { checkServerIdentity: (_host, certificate) => checkServerIdentity(request.tlsServerName, certificate) } : {}),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
      (incoming) => {
        const chunks: Buffer[] = [];
        let size = 0;
        incoming.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BYTES) outgoing.destroy(new ControllerError(`${request.url.host} sent more than ${MAX_BYTES / 1024 / 1024} MB.`));
          else chunks.push(chunk);
        });
        incoming.on("error", reject);
        incoming.on("end", () =>
          resolve({
            status: incoming.statusCode ?? 0,
            headers: Object.fromEntries(Object.entries(incoming.headers).map(([key, value]) => [key, Array.isArray(value) ? value.join(", ") : (value ?? "")])),
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    outgoing.on("error", reject);
    outgoing.end();
  });

/** The longest NerdPoll waits when a controller says to slow down, and how often it asks again. */
const MAX_WAIT_SECONDS = 60;
const MAX_TRIES = 6;

export type JsonAnswer = { data: unknown; headers: Record<string, string> };

export type ControllerReader = {
  /** Read a path of the controller's own address. Throws a ControllerError for anything but an answer in JSON. */
  get(path: string, query?: Record<string, string | number>): Promise<JsonAnswer>;
  /** Read an address the controller gave for the next page. Refused when it is on another host. */
  follow(url: string): Promise<JsonAnswer>;
};

export type ReaderOptions = {
  base: string;
  headers: Record<string, string>;
  caCertificate?: string;
  tlsServerName?: string;
  transport: ControllerGet;
  /** Waits when told to slow down. Tests pass their own. */
  sleep?: (ms: number) => Promise<void>;
  /** The scan was cancelled: ask for nothing more. */
  stopped?: () => boolean;
};

export function controllerReader(options: ReaderOptions): ControllerReader {
  const base = new URL(options.base);
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const read = async (url: URL): Promise<JsonAnswer> => {
    if (url.origin !== base.origin) throw new ControllerError(`${base.host} pointed to another host, ${url.host}. NerdPoll sends the key to ${base.host} only.`);
    for (let attempt = 1; ; attempt++) {
      if (options.stopped?.()) throw new ControllerError("The scan was stopped.");
      let answer: ControllerResponse;
      try {
        answer = await options.transport({ url, headers: options.headers, caCertificate: options.caCertificate ?? "", tlsServerName: options.tlsServerName ?? "" });
      } catch (error) {
        throw new ControllerError(connectProblem(base.host, error));
      }
      // Slow down (#306): wait as long as it says, then ask again.
      if ((answer.status === 429 || answer.status === 503) && attempt < MAX_TRIES) {
        const asked = Number(answer.headers["retry-after"]);
        await sleep(Math.min(Number.isFinite(asked) && asked > 0 ? asked : 2 ** (attempt - 1), MAX_WAIT_SECONDS) * 1000);
        continue;
      }
      if (answer.status !== 200) throw new ControllerError(statusProblem(base.host, answer.status), answer.status);
      try {
        return { data: JSON.parse(answer.body) as unknown, headers: answer.headers };
      } catch {
        throw new ControllerError(`${base.host} did not answer in JSON. Check the address.`, answer.status);
      }
    }
  };

  return {
    get: (path, query = {}) => {
      const url = new URL(path, base);
      for (const [key, value] of Object.entries(query)) url.searchParams.set(key, String(value));
      return read(url);
    },
    follow: (url) => read(new URL(url, base)),
  };
}

function statusProblem(host: string, status: number): string {
  if (status === 401) return `${host} refused the API key (HTTP 401).`;
  if (status === 403) return `${host} does not let the API key read this (HTTP 403).`;
  if (status === 404) return `${host} does not have this (HTTP 404).`;
  if (status === 429) return `${host} still says to slow down (HTTP 429).`;
  if (status >= 300 && status < 400) return `${host} redirects (HTTP ${status}), and NerdPoll does not follow redirects. Use the final address.`;
  return `${host} answered HTTP ${status}.`;
}

/** What went wrong with the connection, by Node's error code. */
function connectProblem(host: string, error: unknown): string {
  if (error instanceof ControllerError) return error.message;
  const { code = "", name = "" } = (error ?? {}) as { code?: string; name?: string };
  if (name === "TimeoutError" || name === "AbortError" || code === "ETIMEDOUT") return `${host} did not answer in time.`;
  if (code === "ECONNREFUSED") return `${host} refused the connection.`;
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return `${host}: the name was not found.`;
  if (code === "ERR_TLS_CERT_ALTNAME_INVALID") return `${host}: its certificate is for another name. Enter that name under TLS name.`;
  if (/CERT|SELF_SIGNED|ISSUER|UNABLE_TO/.test(code)) return `${host}: its certificate is not trusted (${code}). Paste it, or the CA that signed it, into the credential.`;
  return `${host} could not be reached${code ? ` (${code})` : ""}.`;
}
