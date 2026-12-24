import type { NextFunction, Request, RequestHandler, Response } from "express";
import { ZodError, type ZodType } from "zod";
import { logger } from "./logger.js";
import { SecretUnreadableError } from "./security/secretBox.js";

export type ErrorCode =
  | "invalid"
  | "unauthorized"
  | "mfa_required"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "locked"
  | "rate_limited"
  | "unsupported_media"
  | "too_large"
  | "password_change_required"
  | "mfa_setup_required"
  | "not_master"
  | "upstream"
  | "internal";

const STATUS: Record<ErrorCode, number> = {
  invalid: 400,
  unauthorized: 401,
  mfa_required: 401,
  forbidden: 403,
  password_change_required: 403,
  mfa_setup_required: 403,
  not_found: 404,
  conflict: 409,
  // A change asked of a slave (#162): the master takes it.
  not_master: 409,
  locked: 423,
  unsupported_media: 415,
  too_large: 413,
  rate_limited: 429,
  upstream: 502,
  internal: 500,
};

/** An error whose message is safe to show the user. Never put a secret in it. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly details: unknown;
  constructor(code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.code = code;
    this.status = STATUS[code];
    this.details = details;
  }
}

export function httpFail(code: ErrorCode, message: string, details?: unknown): never {
  throw new HttpError(code, message, details);
}

/** Validate a body or query with a zod schema. Messages name the field, never echo the value. */
export function parseWith<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const fields = result.error.issues.map((issue) =>
    // An unknown field (a typo such as networkid) is named, so the caller sees which one was refused.
    issue.code === "unrecognized_keys"
      ? { field: [...issue.path, issue.keys[0]].join("."), message: `Unknown field. Check its spelling: fields are case-sensitive.` }
      : { field: issue.path.join(".") || "(body)", message: issue.message },
  );
  const first = fields[0];
  throw new HttpError("invalid", first ? `${first.field}: ${first.message}` : "Invalid request.", { fields });
}

/** Express 5 forwards rejected promises, but this keeps handler types tidy. */
export function route(handler: (req: Request, res: Response) => unknown | Promise<unknown>): RequestHandler {
  return async (req, res, next) => {
    try {
      await handler(req, res);
    } catch (error) {
      next(error);
    }
  };
}

export function sendError(res: Response, error: unknown): void {
  if (error instanceof HttpError) {
    res.status(error.status).json({
      error: error.message,
      code: error.code,
      ...(error.details === undefined ? {} : { details: error.details }),
    });
    return;
  }
  if (error instanceof ZodError) {
    res.status(400).json({ error: "Invalid request.", code: "invalid" });
    return;
  }
  if (error instanceof SecretUnreadableError) {
    res.status(409).json({ error: error.message, code: "conflict" });
    return;
  }
  const status = (error as { status?: unknown; type?: unknown })?.status;
  const type = (error as { type?: unknown })?.type;
  if (status === 413 || type === "entity.too.large") {
    res.status(413).json({ error: "The request body is too large.", code: "too_large" });
    return;
  }
  if (status === 400 && type === "entity.parse.failed") {
    res.status(400).json({ error: "The request body is not valid JSON.", code: "invalid" });
    return;
  }
  logger.error("Unhandled request error", { error: errorSummary(error) });
  res.status(500).json({ error: "Something went wrong on the server.", code: "internal" });
}

export function errorHandler(error: unknown, req: Request, res: Response, next: NextFunction): void {
  if (res.headersSent) {
    next(error);
    return;
  }
  // The MCP server (#139) answers in JSON-RPC, a body that does not parse included.
  const type = (error as { type?: unknown })?.type;
  if (type === "entity.parse.failed" && /^\/api\/mcp\/?$/.test(req.originalUrl.split("?")[0] ?? "")) {
    res.status(400).json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "The body is not valid JSON." } });
    return;
  }
  sendError(res, error);
}

/** A one-line description for logs: the class and message, never a stack or a path. */
/** Node's file errors quote the absolute path ('/data/x', 'C:\\x'). Logs never carry one. */
export function redactPaths(text: string): string {
  return text.replace(/'(?:\/|[A-Za-z]:\\)[^']*'/g, "'<path>'");
}

export function errorSummary(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return redactPaths(`${error.name}${typeof code === "string" ? ` (${code})` : ""}: ${error.message}`).slice(0, 500);
  }
  return redactPaths(String(error)).slice(0, 500);
}
