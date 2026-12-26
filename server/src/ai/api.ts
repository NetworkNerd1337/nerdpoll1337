/**
 * The seam to an AI model (#199). It has two calls: list the provider's
 * models, and ask one question that is answered in a given JSON form. A model
 * gets no tools, no history, and no way to call NerdPoll. Tests put a fake
 * provider on 127.0.0.1 behind it; none calls a real one.
 */
import type { ProviderKind } from "./providers.js";

export type AiConnection = {
  kind: ProviderKind;
  /** A local server's address; empty for a cloud provider, whose address is fixed. */
  url: string;
  /** Empty for a local server that asks for none. */
  key: string;
  model: string;
  timeoutMs: number;
};

export type AiModel = {
  id: string;
  /** What the provider calls it, or its size, for the list to choose from. */
  detail: string;
  /** An Ollama model that runs on another host (Ollama's cloud), so what it is asked leaves the network. */
  remote: boolean;
};

export type AiQuestion = { system: string; text: string; schema: Record<string, unknown>; schemaName: string };

export type AiReply = {
  /** The model's text: JSON in the form asked for, if the model kept to it. */
  text: string;
  /** The model that answered, as the provider names it. */
  model: string;
  inputTokens: number;
  outputTokens: number;
};

export interface AiApi {
  models(signal?: AbortSignal): Promise<AiModel[]>;
  ask(question: AiQuestion, signal?: AbortSignal): Promise<AiReply>;
}

export type AiApiFactory = (connection: AiConnection) => AiApi;

/**
 * A call that failed, in words for the user, never with the key.
 * fatal: asking about another host would fail the same way (no connection, a
 * refused key, a model that does not exist).
 */
export class AiError extends Error {
  constructor(
    message: string,
    readonly fatal: boolean,
  ) {
    super(message);
    this.name = "AiError";
  }
}
