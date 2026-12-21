/**
 * Signed HTTP delivery, shared by webhooks (#42) and HTTP feeds (#73): the
 * address check, the signature, one POST with a timeout and no redirects, the
 * retry schedule, and the pass that sends what is due.
 *
 * One POST: a network error, a timeout, 5xx, 408, or 429 may be retried; any
 * other answer that is not 2xx fails at once. Error texts never hold the
 * address, which can itself be a secret.
 */
import { createHmac } from "node:crypto";
import { httpFail } from "../http.js";
import { logger } from "../logger.js";

/** Minutes to wait before each retry. One first attempt, then these: five in all. */
export const RETRY_MINUTES = [1, 5, 30, 120];

/**
 * An address a destination may use: http(s) only, https unless plain HTTP is
 * allowed, no user name or password. `noun` names the destination in the
 * message about plain HTTP; `example` is shown when the address is not a URL.
 */
export function checkDestinationUrl(raw: string, allowHttp: boolean, noun: string, example: string): { url: string; origin: string } {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    httpFail("invalid", `url: Enter a full address, such as ${example}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") httpFail("invalid", "url: Use an https:// address.");
  if (url.protocol === "http:" && !allowHttp) httpFail("invalid", `url: Use an https:// address, or turn on Allow plain HTTP for this ${noun}.`);
  if (url.username || url.password) httpFail("invalid", "url: Put no user name or password in the address. Use the signing secret instead.");
  url.hash = "";
  return { url: url.toString(), origin: url.origin };
}

/**
 * The signature header: `t=<unix seconds>,v1=<hex>`, where hex is the
 * HMAC-SHA256 of `<t>.<body>` with the destination's secret. A receiver checks
 * it, and that t is recent, to know the delivery is from NerdPoll and fresh.
 */
export function signature(secret: string, body: string, unixSeconds: number): string {
  const mac = createHmac("sha256", secret).update(`${unixSeconds}.${body}`).digest("hex");
  return `t=${unixSeconds},v1=${mac}`;
}

/** How one POST went. `problem` is empty when it was delivered. */
export type PostResult = { delivered: boolean; code: number | null; problem: string; retryable: boolean };

const seconds = (ms: number) => {
  const n = Math.max(1, Math.round(ms / 1000));
  return n === 1 ? "1 second" : `${n} seconds`;
};

/** POST once, without following redirects, and say how it went. Never throws. */
export async function postOnce(url: string, headers: Record<string, string>, body: string | Uint8Array, timeoutMs: number): Promise<PostResult> {
  try {
    const response = await fetch(url, { method: "POST", headers, body, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
    await response.body?.cancel().catch(() => undefined);
    const code = response.status;
    if (code >= 200 && code < 300) return { delivered: true, code, problem: "", retryable: false };
    if (code >= 300 && code < 400) {
      return { delivered: false, code, problem: `HTTP ${code}: the endpoint redirects, and NerdPoll does not follow redirects. Use the final address.`, retryable: false };
    }
    return {
      delivered: false,
      code,
      problem: `HTTP ${code}.${code === 401 || code === 403 ? " Check the address and the secret." : code === 404 ? " Check the address." : ""}`,
      retryable: code >= 500 || code === 408 || code === 429,
    };
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    const cause = error instanceof Error ? (error.cause as { code?: unknown } | undefined) : undefined;
    const problem = timedOut ? `No answer within ${seconds(timeoutMs)}.` : `Could not connect${typeof cause?.code === "string" ? ` (${cause.code})` : ""}.`;
    return { delivered: false, code: null, problem, retryable: true };
  }
}

export type DeliveryStatus = "pending" | "retrying" | "delivered" | "failed";

const minutes = (n: number) => (n === 1 ? "1 minute" : `${n} minutes`);

/**
 * What a delivery becomes after its attempt number `attempts`. With `retry`
 * off (a test, sent once), a failure is final.
 */
export function outcome(result: PostResult, attempts: number, retry: boolean, now: number): { status: DeliveryStatus; error: string; next: string | null } {
  if (result.delivered) return { status: "delivered", error: "", next: null };
  if (retry && result.retryable && attempts <= RETRY_MINUTES.length) {
    const wait = RETRY_MINUTES[attempts - 1]!;
    return { status: "retrying", error: `${result.problem} Trying again in ${minutes(wait)}.`, next: new Date(now + wait * 60_000).toISOString() };
  }
  return { status: "failed", error: retry && result.retryable ? `${result.problem} Gave up after ${attempts} attempts.` : result.problem, next: null };
}

/**
 * Runs `pass` (send what is due) one at a time. A kick while a pass runs makes
 * that pass look again when it ends.
 */
export class DeliveryPump {
  #running: Promise<void> | null = null;
  #again = false;
  #stopped = false;

  constructor(
    private readonly pass: (now?: number) => Promise<void>,
    private readonly what: string,
  ) {}

  get stopped(): boolean {
    return this.#stopped;
  }

  kick(now?: number): void {
    if (this.#stopped) return;
    if (this.#running) {
      this.#again = true;
      return;
    }
    this.#running = (async () => {
      do {
        this.#again = false;
        await this.pass(now);
      } while (this.#again && !this.#stopped);
    })()
      .catch((error: unknown) => logger.error(`${this.what} delivery pass failed`, { error: error instanceof Error ? error.name : "error" }))
      .finally(() => {
        this.#running = null;
      });
  }

  /** Resolves when no pass is running. */
  async idle(): Promise<void> {
    while (this.#running) await this.#running;
  }

  stop(): void {
    this.#stopped = true;
  }
}
