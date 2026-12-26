/**
 * The AI providers over HTTPS with fetch (#200), no SDK: each needs one GET
 * for its models and one POST for a question.
 *
 * - Ollama: /api/tags and /api/chat, with the JSON schema in `format`.
 * - An OpenAI-compatible server (LM Studio, llama.cpp, vLLM): /v1/models and /v1/chat/completions.
 * - Anthropic: /v1/models and /v1/messages.
 * - OpenAI and xAI: /v1/models and /v1/responses, with `store: false`.
 *
 * Redirects are refused, so a key is never sent to another host. An answer is
 * read up to MAX_BYTES. No message holds the key: a provider's own error text
 * is shown only when it is not about the key, with anything like a key taken out.
 */
import { AiError, type AiApi, type AiApiFactory, type AiConnection, type AiModel, type AiQuestion, type AiReply } from "./api.js";
import { providerInfo } from "./providers.js";

const MAX_BYTES = 4 * 1024 * 1024;
const LIST_TIMEOUT_MS = 20_000;
/** Room for a model that thinks before it answers; the answer itself is short. */
const MAX_OUTPUT_TOKENS = 16_000;
const LOCAL_CONTEXT_TOKENS = 16_384;
const LOCAL_OUTPUT_TOKENS = 8_192;
/** Waits before a busy provider is asked again, unless it says how long. */
const RETRY_MS = [2_000, 8_000];
const LONGEST_WAIT_MS = 30_000;
const ANTHROPIC_VERSION = "2026-10-21";
/** Anthropic answers with another of its models when the first declines. */
const ANTHROPIC_FALLBACK = "server-side-fallback-2026-07-01";

export const CLOUD_HOSTS = { anthropic: "https://api.anthropic.com", openai: "https://api.openai.com", xai: "https://api.grok.com" } as const;
export type CloudHosts = Record<keyof typeof CLOUD_HOSTS, string>;

type Json = Record<string, unknown>;
const record = (value: unknown): Json => (value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {});
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.map(record) : []);
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0);

type Call = { status: number; retryAfterMs: number | null; body: Json };

export type HttpAiOptions = {
  hosts?: CloudHosts;
  /** NerdPoll runs in a container, where localhost is the container itself. */
  inContainer?: boolean;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
};

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done);
    if (signal?.aborted) done();
  });
}

async function readLimited(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += (chunk as Uint8Array).byteLength;
    if (size > MAX_BYTES) throw new AiError("The answer is larger than NerdPoll reads.", false);
    chunks.push(chunk as Uint8Array);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** A provider's own words about what it refused, short, with nothing that looks like a key. */
export function safeDetail(body: Json, key: string): string {
  const error = body.error;
  const raw = typeof error === "string" ? error : text(record(error).message);
  let out = raw.replace(/\p{Cc}+/gu, " ");
  if (key) out = out.replaceAll(key, "<key>");
  out = out.replace(/\b(?:sk|xai|key)-[\w*.-]{4,}/gi, "<key>").replace(/[\w-]{32,}/g, "<hidden>").trim();
  return out.length > 200 ? `${out.slice(0, 199)}…` : out;
}

/** What a model wrote, without the thinking some local servers leave in front of it. */
export function withoutThinking(reply: string): string {
  return reply.replace(/^\s*<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/i, "").trim();
}

class HttpAi implements AiApi {
  /** Which of `variants` this model takes, once one was refused. */
  #variant = 0;
  readonly #base: string;
  readonly #label: string;
  readonly #local: boolean;

  constructor(
    private readonly connection: AiConnection,
    private readonly options: HttpAiOptions,
  ) {
    const info = providerInfo(connection.kind);
    this.#label = info.label;
    this.#local = info.local;
    const hosts = options.hosts ?? CLOUD_HOSTS;
    this.#base = info.local ? connection.url.replace(/\/+$/, "") : hosts[connection.kind as keyof CloudHosts];
  }

  private headers(): Record<string, string> {
    const { kind, key } = this.connection;
    const headers: Record<string, string> = { Accept: "application/json", "User-Agent": "NerdPoll1337" };
    if (kind === "anthropic") return { ...headers, "x-api-key": key, "anthropic-version": ANTHROPIC_VERSION };
    return key ? { ...headers, Authorization: `Bearer ${key}` } : headers;
  }

  private unreachable(error: unknown, timeoutMs: number, signal?: AbortSignal): AiError {
    if (signal?.aborted) return new AiError("Cancelled.", true);
    const name = error instanceof Error ? error.name : "";
    if (name === "TimeoutError" || name === "AbortError") {
      return new AiError(`${this.#label} gave no answer within ${Math.round(timeoutMs / 1000)} seconds.${this.#local ? " A local model is slow the first time, while it loads. Try again, allow more time, or use a smaller model." : ""}`, false);
    }
    const cause = record((error as { cause?: unknown } | undefined)?.cause);
    const code = text(cause.code);
    const where = this.#local ? ` at ${this.#base}` : "";
    const loopback = this.#local && ["localhost", "127.0.0.1", "[::1]"].includes(new URL(this.#base).hostname);
    const hint =
      this.options.inContainer && loopback
        ? ` NerdPoll runs in a container, where ${new URL(this.#base).hostname} is the container itself. Use http://host.docker.internal:${new URL(this.#base).port || "80"} to reach this computer.`
        : code === "ECONNREFUSED"
          ? " Nothing listens there. Check that it is running, and that it accepts connections from other computers if it is on another one."
          : cause.message === "bad port"
            ? " That port belongs to another service, and web clients never use it."
            : "";
    return new AiError(`Could not connect to ${this.#label}${where}${code ? ` (${code})` : ""}.${hint}`, true);
  }

  private async send(method: "GET" | "POST", path: string, timeoutMs: number, body?: Json, extra: Record<string, string> = {}, signal?: AbortSignal): Promise<Call> {
    const limit = AbortSignal.timeout(timeoutMs);
    try {
      const response = await fetch(`${this.#base}${path}`, {
        method,
        redirect: "manual",
        headers: { ...this.headers(), ...extra, ...(body ? { "Content-Type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: signal ? AbortSignal.any([limit, signal]) : limit,
      });
      const raw = await readLimited(response);
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(raw);
      } catch {
        // Not JSON: a success that is not JSON is told apart below.
      }
      if (response.status >= 300 && response.status < 400) {
        throw new AiError(`${this.#label} answered with a redirect, and NerdPoll does not follow one. Use the final address.`, true);
      }
      if (response.ok && (parsed === null || typeof parsed !== "object")) {
        throw new AiError(`What answered at ${this.#local ? this.#base : this.#label} is not ${this.#local ? `the API of ${this.#label === "Ollama" ? "Ollama" : "an OpenAI-compatible server"}` : "its API"}. Check the address.`, true);
      }
      const after = Number(response.headers.get("retry-after"));
      return { status: response.status, retryAfterMs: Number.isFinite(after) && after > 0 ? after * 1000 : null, body: record(parsed) };
    } catch (error) {
      if (error instanceof AiError) throw error;
      throw this.unreachable(error, timeoutMs, signal);
    }
  }

  /** What an answer that is not a success means. */
  private refused(call: Call): AiError {
    const { status, body } = call;
    const said = safeDetail(body, this.connection.key);
    const detail = said ? ` It says: ${said}` : "";
    const at = `(HTTP ${status})`;
    if (status === 401 || status === 403) {
      const problem = this.connection.key ? "refused the API key" : "asks for an API key";
      // Never the provider's words here: some repeat part of the key.
      return new AiError(`${this.#label} ${problem} ${at}.${status === 403 ? " The key may not be allowed to use this model." : ""}`, true);
    }
    if (status === 402) return new AiError(`${this.#label} asks for payment ${at}. Check the account's billing.`, true);
    if (status === 404) return new AiError(`${this.#label} does not have ${this.connection.model ? `the model ${this.connection.model}, or its address is wrong` : "this address"} ${at}.${this.connection.kind === "ollama" && this.connection.model ? ` Get it with: ollama pull ${this.connection.model}` : ""}`, true);
    if (status === 429) return new AiError(`${this.#label} takes no more questions for now: a rate limit, or no credit left ${at}.${detail}`, true);
    if (status >= 500) return new AiError(`${this.#label} has a problem ${at}.${detail}`, false);
    return new AiError(`${this.#label} refused the question ${at}.${detail}`, false);
  }

  /** Asks again, twice at most, while the provider is busy. */
  private async post(path: string, body: Json, extra: Record<string, string>, signal?: AbortSignal): Promise<Call> {
    const sleep = this.options.sleep ?? pause;
    for (let attempt = 0; ; attempt += 1) {
      const call = await this.send("POST", path, this.connection.timeoutMs, body, extra, signal);
      const busy = call.status === 429 || (call.status >= 500 && !this.#local);
      if (!busy || attempt >= RETRY_MS.length || signal?.aborted) return call;
      await sleep(Math.min(call.retryAfterMs ?? RETRY_MS[attempt]!, LONGEST_WAIT_MS), signal);
    }
  }

  async models(signal?: AbortSignal): Promise<AiModel[]> {
    const get = async (path: string) => {
      const call = await this.send("GET", path, LIST_TIMEOUT_MS, undefined, {}, signal);
      if (call.status < 200 || call.status >= 300) throw this.refused(call);
      return call.body;
    };
    if (this.connection.kind === "ollama") {
      return list((await get("/api/tags")).models)
        .map((item) => {
          const details = record(item.details);
          const gigabytes = count(item.size) / 1e9;
          const remote = text(item.remote_host) !== "" || text(item.remote_model) !== "";
          return { id: text(item.model) || text(item.name), detail: [text(details.parameter_size), remote ? "" : gigabytes >= 0.1 ? `${gigabytes.toFixed(1)} GB` : ""].filter(Boolean).join(", "), remote };
        })
        .filter((item) => item.id);
    }
    if (this.connection.kind === "anthropic") {
      return list((await get("/v1/models?limit=1000")).data)
        .map((item) => ({ id: text(item.id), detail: text(item.display_name), remote: false }))
        .filter((item) => item.id);
    }
    const found = list((await get("/v1/models")).data).map((item) => ({ id: text(item.id), detail: "", remote: false }));
    // OpenAI's and xAI's lists also hold models for pictures, speech, and search, which cannot answer in this form.
    const other = /(image|imagine|video|sora|audio|voice|tts|whisper|transcribe|realtime|embedding|moderation|dall-e|babbage|davinci|search|computer-use)/i;
    return found.filter((item) => item.id && (this.#local || !other.test(item.id))).sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }));
  }

  /**
   * The same question, from the fullest form to the plainest. A model that does not take a part refuses it with 400 or 422:
   * how hard to think is not for every model, nor is Anthropic's fallback.
   */
  private variants(question: AiQuestion): { path: string; body: Json; headers?: Record<string, string> }[] {
    const { kind, model } = this.connection;
    const messages = [
      { role: "system", content: question.system },
      { role: "user", content: question.text },
    ];
    if (kind === "ollama") {
      return [
        {
          path: "/api/chat",
          body: { model, messages, stream: false, format: question.schema, keep_alive: "10m", options: { temperature: 0, num_ctx: LOCAL_CONTEXT_TOKENS, num_predict: LOCAL_OUTPUT_TOKENS } },
        },
      ];
    }
    if (kind === "compatible") {
      const body = { model, messages, stream: false, temperature: 0, max_tokens: LOCAL_OUTPUT_TOKENS };
      const path = "/v1/chat/completions";
      return [{ path, body: { ...body, response_format: { type: "json_schema", json_schema: { name: question.schemaName, strict: true, schema: question.schema } } } }, { path, body }];
    }
    if (kind === "anthropic") {
      const path = "/v1/messages";
      const format = { type: "json_schema", schema: question.schema };
      const body = { model, max_tokens: MAX_OUTPUT_TOKENS, system: question.system, messages: messages.slice(1) };
      return [
        { path, body: { ...body, output_config: { effort: "low", format }, fallbacks: "default" }, headers: { "anthropic-beta": ANTHROPIC_FALLBACK } },
        { path, body: { ...body, output_config: { effort: "low", format } } },
        { path, body: { ...body, output_config: { format } } },
      ];
    }
    const body = {
      model,
      instructions: question.system,
      input: question.text,
      store: false,
      max_output_tokens: MAX_OUTPUT_TOKENS,
      text: { format: { type: "json_schema", name: question.schemaName, strict: true, schema: question.schema } },
    };
    return [
      { path: "/v1/responses", body: { ...body, reasoning: { effort: "low" } } },
      { path: "/v1/responses", body },
    ];
  }

  async ask(question: AiQuestion, signal?: AbortSignal): Promise<AiReply> {
    const variants = this.variants(question);
    for (;;) {
      const variant = variants[this.#variant]!;
      const call = await this.post(variant.path, variant.body, variant.headers ?? {}, signal);
      if ((call.status === 400 || call.status === 422) && this.#variant < variants.length - 1) {
        this.#variant += 1;
        continue;
      }
      if (call.status < 200 || call.status >= 300) throw this.refused(call);
      return this.read(call.body);
    }
  }

  private read(body: Json): AiReply {
    const { kind, model } = this.connection;
    const cut = () => new AiError(`${model} ran out of room before it finished its answer.`, false);
    const declined = () => new AiError(`${model} declined to answer.`, false);
    const usage = record(body.usage);
    let answer = "";
    let tokens = { inputTokens: count(usage.input_tokens), outputTokens: count(usage.output_tokens) };
    if (kind === "ollama") {
      if (body.done_reason === "length") throw cut();
      answer = text(record(body.message).content);
      tokens = { inputTokens: count(body.prompt_eval_count), outputTokens: count(body.eval_count) };
    } else if (kind === "compatible") {
      const choice = list(body.choices)[0] ?? {};
      if (choice.finish_reason === "length") throw cut();
      if (text(record(choice.message).refusal)) throw declined();
      answer = text(record(choice.message).content);
      tokens = { inputTokens: count(usage.prompt_tokens), outputTokens: count(usage.completion_tokens) };
    } else if (kind === "anthropic") {
      if (body.stop_reason === "max_tokens") throw cut();
      if (body.stop_reason === "refusal") throw declined();
      if (body.stop_reason !== "end_turn") throw new AiError(`${model} did not finish its answer (${text(body.stop_reason).slice(0, 40) || "no reason given"}).`, false);
      answer = text(list(body.content).filter((item) => item.type === "text").at(-1)?.text);
    } else {
      const parts = list(body.output).filter((item) => item.type === "message").flatMap((item) => list(item.content));
      if (parts.some((item) => item.type === "refusal")) throw declined();
      if (body.status === "incomplete") throw cut();
      answer = parts.filter((item) => item.type === "output_text").map((item) => text(item.text)).join("");
    }
    answer = withoutThinking(answer);
    if (!answer) throw new AiError(`${model} gave an empty answer.`, false);
    return { text: answer, model: text(body.model) || model, ...tokens };
  }
}

export function httpAiFactory(options: HttpAiOptions = {}): AiApiFactory {
  return (connection) => new HttpAi(connection, options);
}
