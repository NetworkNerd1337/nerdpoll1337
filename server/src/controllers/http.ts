import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { checkServerIdentity } from "node:tls";
import { startingAuthorities } from "../https/trust.js";

/**
 * How NerdPoll talks to a controller (#305). There are two seams. ControllerGet
 * is one GET, and everything is read through it. ControllerSignIn is one POST,
 * which signIn.ts alone uses, for the products that give a token for a name
 * and a secret (#307, #308): it only ever goes to the addresses listed there.
 * So nothing here can change a controller. Tests answer both from memory.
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
/** The name and the secret are in the Authorization header, or for vCenter (#308) in the body. Neither is ever logged. */
export type ControllerSignIn = (request: ControllerRequest & { body: string }) => Promise<ControllerResponse>;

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
export const httpsGet: ControllerGet = (request) => send("GET", request, "");
/** One POST the same way, to sign in. */
export const httpsSignIn: ControllerSignIn = (request) => send("POST", request, request.body);

const send = (method: "GET" | "POST", request: ControllerRequest, body: string): Promise<ControllerResponse> =>
  new Promise((resolve, reject) => {
    const host = request.url.hostname.replace(/^\[|\]$/g, "");
    const name = request.tlsServerName || host;
    const outgoing = httpsRequest(
      request.url,
      {
        method,
        headers: { accept: "application/json", "user-agent": "NerdPoll1337", ...(method === "POST" ? { "content-length": String(Buffer.byteLength(body)) } : {}), ...request.headers },
        // The controller's own certificate can be given in place of its CA's.
        ...(request.caCertificate ? { ca: [...startingAuthorities(), request.caCertificate], allowPartialTrustChain: true } : {}),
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
    outgoing.end(body);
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

type Pace = {
  /** Waits when told to slow down. Tests pass their own. */
  sleep?: (ms: number) => Promise<void>;
  /** The scan was cancelled: ask for nothing more. */
  stopped?: () => boolean;
};

/** Ask once, and again after a wait when the controller says to slow down (#306): as long as it says. */
export async function paced(host: string, pace: Pace, ask: () => Promise<ControllerResponse>): Promise<ControllerResponse> {
  const sleep = pace.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 1; ; attempt++) {
    if (pace.stopped?.()) throw new ControllerError("The scan was stopped.");
    let answer: ControllerResponse;
    try {
      answer = await ask();
    } catch (error) {
      throw new ControllerError(connectProblem(host, error));
    }
    if ((answer.status !== 429 && answer.status !== 503) || attempt >= MAX_TRIES) return answer;
    const asked = Number(answer.headers["retry-after"]);
    await sleep(Math.min(Number.isFinite(asked) && asked > 0 ? asked : 2 ** (attempt - 1), MAX_WAIT_SECONDS) * 1000);
  }
}

export type ReaderOptions = Pace & {
  base: string;
  /** What signs each call in: the key's header, or a function that signs in and gives a token's. */
  headers: Record<string, string> | (() => Promise<Record<string, string>>);
  /** What the errors call whoever signs in. */
  who?: string;
  caCertificate?: string;
  tlsServerName?: string;
  /** What an answer's status means, for a product that says more in the answer itself. */
  statusOf?: (answer: ControllerResponse) => number;
  transport: ControllerGet;
};

export function controllerReader(options: ReaderOptions): ControllerReader {
  const base = new URL(options.base);
  const who = options.who ?? "the API key";
  const { headers } = options;
  // One sign-in serves every call, also those under way at the same time.
  let signedIn: Promise<Record<string, string>> | undefined;
  const authorized = () => (typeof headers === "function" ? (signedIn ??= headers()) : Promise.resolve(headers));

  const read = async (url: URL): Promise<JsonAnswer> => {
    if (url.origin !== base.origin) throw new ControllerError(`${base.host} pointed to another host, ${url.host}. NerdPoll sends the key to ${base.host} only.`);
    const ask = async () => {
      const mine = await authorized();
      const answer = await paced(base.host, options, () => options.transport({ url, headers: mine, caCertificate: options.caCertificate ?? "", tlsServerName: options.tlsServerName ?? "" }));
      return { answer, mine };
    };
    const statusOf = options.statusOf ?? ((given: ControllerResponse) => given.status);
    let { answer, mine } = await ask();
    // A token lasts an hour or two, and a long scan outlives it: sign in again, once.
    // Of several calls refused at the same time, the first signs in and the others use its token.
    const held = signedIn;
    if (statusOf(answer) === 401 && held) {
      if ((await held) === mine && signedIn === held) signedIn = undefined;
      ({ answer, mine } = await ask());
    }
    const status = statusOf(answer);
    if (status === 204) return { data: null, headers: answer.headers };
    if (status !== 200) throw new ControllerError(statusProblem(base.host, status, who), status);
    return { data: jsonOf(base.host, answer), headers: answer.headers };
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

export function jsonOf(host: string, answer: ControllerResponse): unknown {
  try {
    return JSON.parse(answer.body) as unknown;
  } catch {
    throw new ControllerError(`${host} did not answer in JSON. Check the address.`, answer.status);
  }
}

export function statusProblem(host: string, status: number, who: string): string {
  if (status === 401) return `${host} refused ${who} (HTTP 401).`;
  if (status === 403) return `${host} does not let ${who} read this (HTTP 403).`;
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
