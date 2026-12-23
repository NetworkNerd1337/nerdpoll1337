import type { Response } from "express";
import { z } from "zod";
import type { LogPage, ScanLog } from "./logLines.js";

/**
 * What a scan's log route takes (#109): a page of lines, a search, problems only, and `last` for the newest
 * page, which a log that follows a running scan asks for.
 */
export const LogQuery = z
  .object({
    page: z.coerce.number().int().min(1).max(100000).default(1),
    pageSize: z.coerce.number().int().min(10).max(500).default(100),
    q: z.string().trim().min(1).max(200).optional(),
    problems: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
    last: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
  })
  .strict();

export function logPage(log: ScanLog, id: number, query: z.infer<typeof LogQuery>): LogPage & { page: number; pageSize: number } {
  const filter = { q: query.q, problems: query.problems };
  let page = query.page;
  if (query.last) {
    const { total } = log.page(id, filter, 0, 0);
    page = Math.max(1, Math.ceil(total / query.pageSize));
  }
  return { ...log.page(id, filter, (page - 1) * query.pageSize, query.pageSize), page, pageSize: query.pageSize };
}

/** The whole log as a text file, written a chunk at a time. */
export function sendLogText(res: Response, filename: string, chunks: Iterable<string>): void {
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.setHeader("Cache-Control", "no-store");
  for (const chunk of chunks) res.write(chunk);
  res.end();
}
