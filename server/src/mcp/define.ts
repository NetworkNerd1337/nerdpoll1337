import { z } from "zod";
import type { AppContext } from "../context.js";
import type { Rest, RestCall } from "./dispatch.js";

/** The most characters one tool answer holds: about 50,000 tokens for an assistant. */
export const MAX_ANSWER_CHARS = 200_000;
/** The most items one list answers with, whatever limit asks. */
export const MAX_ITEMS = 200;

/** What a tool is about. A client may ask for some of them only: `/api/mcp?groups=inventory,scans`. */
export const TOOL_GROUPS = ["inventory", "scans", "crypto", "outputs", "configuration"] as const;
export type ToolGroup = (typeof TOOL_GROUPS)[number];

/** Who may call a tool, as on the routes: anyone signed in, whoever may start scans, whoever may manage MIBs, or an administrator. */
export type ToolWho = "user" | "scan" | "operator" | "admin";

export type ToolCaller = {
  /** An administrator, or an admin token. */
  admin: boolean;
  /** An operator (#285) or an administrator. No token is an operator's, so by token this is an admin token. */
  operator: boolean;
  /** May start and cancel scans. */
  scan: boolean;
  /** An administrator allowed tools that change something (the mcpChanges setting). */
  changes: boolean;
  /** Only these groups, when the client asked for some. */
  groups?: readonly ToolGroup[];
  /** Calls a REST route as this caller. */
  rest: Rest;
};

/** What a tool that is not just a read does; each is one of MCP's annotations, which a client may show or ask by. */
export type ToolEffect = {
  /** It changes something NerdPoll, a device, or another system holds. */
  changes?: true;
  /** What it changes may be lost: it deletes or overwrites. */
  destructive?: true;
  /** Calling it twice does no more than calling it once. */
  repeatable?: true;
  /** It reaches a device or another system, not only what NerdPoll has stored. */
  reachesOut?: true;
};

export type ToolDefinition<S extends z.ZodType = z.ZodType> = {
  name: string;
  title: string;
  group: ToolGroup;
  who: ToolWho;
  effect?: ToolEffect;
  description: string;
  input: S;
  run: (ctx: AppContext, args: z.output<S>, caller: ToolCaller) => Record<string, unknown> | Promise<Record<string, unknown>>;
};

/** A tool's own failure, such as a device that does not exist: an answer with isError, not a protocol error. */
export class ToolError extends Error {}

export const Id = z.number().int().positive();
export const Limit = z.number().int().min(1).max(MAX_ITEMS).default(50).describe(`How many to answer with, at most ${MAX_ITEMS}. Default 50.`);
export const Page = z.number().int().min(1).max(100_000).default(1).describe("Which page of limit items: 1 is the first.");
/** The accepted filter of a list of findings (#273). No tool accepts one: a person decides. */
export const Accepted = z.enum(["false", "true", "any"]).optional().describe("Findings an administrator accepted, with who, why, and until when: false leaves them out (the default), true gives only those, any gives both.");
/** For a list a route pages: its pages hold at least 5. */
export const paging = { limit: Limit.unwrap().min(5).default(50).describe(`How many to answer with, 5 to ${MAX_ITEMS}. Default 50.`), page: Page };

export function tool<S extends z.ZodType>(definition: ToolDefinition<S>): ToolDefinition<S> {
  return definition;
}

/** A page of a list this process holds whole. */
export function slice<T>(items: T[], args: { limit: number; page: number }) {
  const shown = items.slice((args.page - 1) * args.limit, args.page * args.limit);
  return { items: shown, total: items.length, returned: shown.length, page: args.page };
}

/** The answer of a route, or its refusal as the tool's own, each refused field named. */
export async function ask(caller: ToolCaller, call: RestCall): Promise<Record<string, unknown>> {
  const { status, body } = await caller.rest(call);
  const answer = (body ?? {}) as Record<string, unknown>;
  if (status < 400) return answer;
  const fields = (answer.details as { fields?: { field: string; message: string }[] } | undefined)?.fields;
  // The first field is in the message already.
  const more = fields?.slice(1).map((item) => `${item.field}: ${item.message}`) ?? [];
  throw new ToolError([String(answer.error ?? `NerdPoll answered ${status}.`), ...more].join(" "));
}

/** A tool that is one REST route: the same checks, permissions, and answer. */
export function routeTool<S extends z.ZodType>(definition: Omit<ToolDefinition<S>, "run"> & { call: (args: z.output<S>) => RestCall; answer?: (body: Record<string, unknown>, args: z.output<S>) => Record<string, unknown> }): ToolDefinition<S> {
  const { call, answer, ...rest } = definition;
  return {
    ...rest,
    async run(_ctx, args, caller) {
      const body = await ask(caller, call(args));
      return answer ? answer(body, args) : body;
    },
  };
}
