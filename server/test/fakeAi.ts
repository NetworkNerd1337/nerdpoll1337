// Fake AI providers (#199) for the AI identification tests and the acceptance
// lab: one server that answers as Ollama, an OpenAI-compatible server,
// Anthropic, OpenAI, and xAI answer, by the path it is asked on. Its "model"
// reads the clues it is sent and names a product only when one of a few words
// stands in them, as a careful model would. It checks each provider's key and
// the parts of a request NerdPoll depends on: the answer's schema, and
// `store: false`.
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

type Json = Record<string, unknown>;
export type FakeAiRequest = { provider: "ollama" | "compatible" | "anthropic" | "openai" | "xai"; path: string; headers: IncomingMessage["headers"]; body: Json };
/** What the next questions get in place of an answer: a status with a body, text in place of the model's answer, or no answer. */
export type FakeAiFault = { status?: number; body?: unknown; headers?: Record<string, string>; reply?: string; whole?: Json; hang?: boolean };

const KNOWN: { word: RegExp; answer: Json }[] = [
  { word: /synology/i, answer: { type: "storage", vendor: "Synology", product: "DiskStation", operatingSystem: "DSM", confidence: "high", reason: "The certificate names Synology, which makes network storage." } },
  { word: /fortinet|fortigate/i, answer: { type: "firewall", vendor: "Fortinet", product: "FortiGate", operatingSystem: "FortiOS", confidence: "high", reason: "The certificate is issued by Fortinet, whose firewalls sign their own." } },
  { word: /openssh_[\d.p]+ ubuntu/i, answer: { type: "server", vendor: "Canonical", product: "Ubuntu Linux", operatingSystem: "Ubuntu Linux", confidence: "high", reason: "The SSH banner names Ubuntu." } },
  { word: /openssh_/i, answer: { type: "server", vendor: "", product: "", operatingSystem: "Unix-like, with OpenSSH", confidence: "medium", reason: "The host runs OpenSSH, which many systems do." } },
  { word: /printer/i, answer: { type: "printer", vendor: "", product: "Network printer", operatingSystem: "", confidence: "medium", reason: "The switch port it is on is described as a printer's." } },
];

/** The answer a careful model gives to these clues. */
export function careful(question: string): Json {
  const clues = (JSON.parse(question.slice(question.indexOf("{"))) as { clues: { id: string; text: string }[] }).clues;
  for (const { word, answer } of KNOWN) {
    const clueIds = clues.filter((clue) => word.test(clue.text)).map((clue) => clue.id);
    if (clueIds.length > 0) return { known: true, ...answer, clueIds };
  }
  return { known: false, type: "other", vendor: "", product: "", operatingSystem: "", confidence: "low", clueIds: [], reason: "The clues fit too many products to name one." };
}

const LISTS: Record<FakeAiRequest["provider"], unknown> = {
  ollama: {
    models: [
      { name: "qwen4:35b-a3b", model: "qwen4:35b-a3b", size: 37_000_000_000, details: { parameter_size: "35B" } },
      { name: "qwen3.8:27b", model: "qwen3.8:27b", size: 19_000_000_000, details: { parameter_size: "27B" } },
      { name: "gpt-large:cloud", model: "gpt-large:cloud", size: 380, remote_model: "gpt-large", remote_host: "https://ollama.com:443", details: { parameter_size: "" } },
    ],
  },
  compatible: { object: "list", data: [{ id: "local-model", object: "model" }] },
  anthropic: { data: [{ type: "model", id: "claude-opus-5-6", display_name: "Claude Opus 5.6" }, { type: "model", id: "claude-haiku-5-5", display_name: "Claude Haiku 5.5" }], has_more: false },
  openai: { object: "list", data: [{ id: "gpt-6-luna" }, { id: "gpt-6.3-astra" }, { id: "text-embedding-4" }, { id: "gpt-image-3" }] },
  xai: { object: "list", data: [{ id: "grok-4.7" }, { id: "grok-4.6" }, { id: "grok-imagine-image" }] },
};

export class FakeAi {
  /** Every request, in order; the key only in its header. */
  readonly requests: FakeAiRequest[] = [];
  /** Taken one for each question, before it is answered. */
  faults: FakeAiFault[] = [];
  /** What a request for the models gets in place of the list, once. */
  listFault: { status: number; body?: unknown } | null = null;
  answer: (question: string) => Json | Promise<Json> = careful;

  constructor(readonly keys: { compatible?: string; anthropic?: string; openai?: string; xai?: string } = {}) {}

  /** The questions, as sent: the whole of what a provider was given to read. */
  questions(): FakeAiRequest[] {
    return this.requests.filter((item) => item.path !== "/api/tags" && !item.path.startsWith("/v1/models"));
  }

  /** Answer one request; `prefix` names the provider, or "local" for Ollama and a compatible server. */
  async handle(req: IncomingMessage, res: ServerResponse, prefix: "local" | "anthropic" | "openai" | "xai", path: string): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = chunks.length > 0 ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as Json) : {};
    const provider = prefix !== "local" ? prefix : path.startsWith("/api/") ? "ollama" : "compatible";
    this.requests.push({ provider, path, headers: req.headers, body });
    if (this.requests.length > 2000) this.requests.splice(0, 1000);
    const send = (status: number, value: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", ...headers });
      res.end(typeof value === "string" ? value : JSON.stringify(value));
    };
    const refuse = (status: number, message: string) => send(status, provider === "xai" ? { code: "error", error: message } : { error: { type: "error", message } });

    const key = provider === "ollama" ? undefined : this.keys[provider];
    const given = provider === "anthropic" ? req.headers["x-api-key"] : req.headers.authorization?.replace(/^Bearer /, "");
    // As OpenAI does, the refusal repeats part of the key.
    if (key !== undefined && given !== key) return refuse(401, `Incorrect API key provided: ${String(given ?? "")}`);
    if (provider === "anthropic" && !req.headers["anthropic-version"]) return refuse(400, "anthropic-version: header is required");
    if (path === "/api/tags" || path.startsWith("/v1/models")) {
      const fault = this.listFault;
      this.listFault = null;
      return fault ? send(fault.status, fault.body ?? {}) : send(200, LISTS[provider]);
    }

    const messages = (body.messages ?? []) as { role: string; content: string }[];
    const question = provider === "openai" || provider === "xai" ? String(body.input) : (messages.at(-1)?.content ?? "");
    const fault = this.faults.shift();
    if (fault?.hang) return;
    if (fault?.whole) return send(200, fault.whole);
    if (fault?.status) return send(fault.status, fault.body ?? {}, fault.headers);
    const model = String(body.model);
    if (/missing/.test(model)) return refuse(404, `model '${model}' not found`);
    const reply = fault?.reply ?? JSON.stringify(await this.answer(question));
    const asked: Record<FakeAiRequest["provider"], [string, unknown]> = {
      ollama: ["/api/chat", body.format],
      compatible: ["/v1/chat/completions", (body.response_format as Json | undefined)?.json_schema],
      anthropic: ["/v1/messages", (body.output_config as Json | undefined)?.format],
      openai: ["/v1/responses", (body.text as Json | undefined)?.format],
      xai: ["/v1/responses", (body.text as Json | undefined)?.format],
    };
    const [route, schema] = asked[provider];
    if (path !== route) return refuse(404, "no such path");
    if (!schema && provider !== "compatible") return refuse(400, "no schema");
    if (provider === "ollama") return send(200, { model, message: { role: "assistant", content: reply, thinking: "Let me see." }, done: true, done_reason: "stop", prompt_eval_count: 900, eval_count: 120 });
    if (provider === "compatible") return send(200, { model, choices: [{ message: { role: "assistant", content: reply }, finish_reason: "stop" }], usage: { prompt_tokens: 900, completion_tokens: 120 } });
    if (provider === "anthropic") {
      return send(200, { type: "message", model, content: [{ type: "thinking", thinking: "", signature: "placeholder" }, { type: "text", text: reply }], stop_reason: "end_turn", usage: { input_tokens: 900, output_tokens: 120 } });
    }
    if (body.store !== false) return refuse(400, "NerdPoll must not let a provider store the question");
    return send(200, { model, status: "completed", output: [{ type: "reasoning", summary: [] }, { type: "message", role: "assistant", content: [{ type: "output_text", text: reply }] }], usage: { input_tokens: 900, output_tokens: 120 } });
  }

  /** On 127.0.0.1: the local servers at `url`, and each cloud provider at `hosts`. */
  async listen(): Promise<{ url: string; hosts: { anthropic: string; openai: string; xai: string }; close: () => Promise<void> }> {
    const server = createServer((req, res) => {
      const cloud = /^\/(anthropic|openai|xai)(\/.*)$/.exec(req.url ?? "");
      void this.handle(req, res, (cloud?.[1] as "anthropic" | undefined) ?? "local", cloud?.[2] ?? req.url ?? "").catch(() => res.destroy());
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return {
      url,
      hosts: { anthropic: `${url}/anthropic`, openai: `${url}/openai`, xai: `${url}/xai` },
      close: () =>
        new Promise((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        }),
    };
  }
}
