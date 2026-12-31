/**
 * Structured one-line logs. Fields named like a secret are replaced before
 * printing, so a caller that passes a whole object by mistake does not leak it.
 */

type Level = "debug" | "info" | "warn" | "error";

const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const SECRET_KEY = /pass|secret|token|community|key|cookie|authorization|otp|code/i;

let threshold: number = ORDER[(process.env.NERDPOLL_LOG_LEVEL as Level) ?? "info"] ?? ORDER.info;
let silent = process.env.VITEST === "true" && process.env.NERDPOLL_TEST_LOGS !== "1";

export function setLogLevel(level: Level): void {
  threshold = ORDER[level];
}

export function setSilent(value: boolean): void {
  silent = value;
}

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[depth]";
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = SECRET_KEY.test(key) ? "[redacted]" : redact(item, depth + 1);
    }
    return out;
  }
  return value;
}

/** The last warnings and errors, for a node's page in a cluster (#314): what was printed, after the same redaction. */
const KEPT = 20;
const kept: { at: string; level: "warn" | "error"; text: string }[] = [];

export const recentProblems = (): { at: string; level: "warn" | "error"; text: string }[] => [...kept];

function keep(level: "warn" | "error", message: string, fields?: Record<string, unknown>): void {
  const more = Object.entries(fields ? (redact(fields) as Record<string, unknown>) : {}).map(([key, value]) => `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
  kept.push({ at: new Date().toISOString(), level, text: [message, more.join(", ")].filter(Boolean).join(" · ").slice(0, 400) });
  if (kept.length > KEPT) kept.shift();
}

function write(level: Level, message: string, fields?: Record<string, unknown>): void {
  if (level === "warn" || level === "error") keep(level, message, fields);
  if (silent || ORDER[level] < threshold) return;
  const line = JSON.stringify({
    time: new Date().toISOString(),
    level,
    msg: message,
    ...(fields ? (redact(fields) as Record<string, unknown>) : {}),
  });
  if (level === "error" || level === "warn") process.stderr.write(`${line}\n`);
  else process.stdout.write(`${line}\n`);
}

export const logger = {
  debug: (message: string, fields?: Record<string, unknown>) => write("debug", message, fields),
  info: (message: string, fields?: Record<string, unknown>) => write("info", message, fields),
  warn: (message: string, fields?: Record<string, unknown>) => write("warn", message, fields),
  error: (message: string, fields?: Record<string, unknown>) => write("error", message, fields),
};
