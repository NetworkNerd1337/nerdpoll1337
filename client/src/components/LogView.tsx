import { useEffect, useState } from "react";
import { get, query } from "../lib/api";
import { DEFAULT_PAGE_SIZE, type PageState, pageSizeOf } from "../lib/paging";
import { useLoad } from "../lib/useLoad";
import { Banner, ExportLink, Pager } from "./ui";

export type LogLine = { n: number; at: string; text: string; problem: boolean };
export type LogPage = { items: LogLine[]; total: number; lines: number; dropped: number; page: number; pageSize: number };

/** A log reads best a hundred lines at a time; the pager still offers 10 to 100. */
const LOG_PAGE_SIZE = 100;

/**
 * A scan's log, line by line (#109): paged with the shared pager, searched, narrowed to the lines that report a
 * problem, and downloaded whole. While the scan runs it follows the newest lines, until the reader pages back.
 * `kind` and `id` name the scan: a discovery scan's run, or a crypto scan.
 */
export function LogView({ kind, id, running, label, filename }: { kind: "discovery" | "crypto"; id: number; running: boolean; label: string; filename: string }) {
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const [problems, setProblems] = useState(false);
  const [page, setPageNumber] = useState(1);
  const [pageSize, setSize] = useState(LOG_PAGE_SIZE);
  const [follow, setFollow] = useState(running);
  // A scan that starts while it is open follows; one that ends stays where the reader is.
  useEffect(() => {
    if (running) setFollow(true);
  }, [running]);
  const { data, error } = useLoad(
    () => {
      const ask = { page: follow ? undefined : page, pageSize, q: q || undefined, problems: problems ? "true" : undefined, last: follow ? "true" : undefined };
      return kind === "crypto" ? get<LogPage>(`/crypto/scans/${id}/log${query(ask)}`) : get<LogPage>(`/scans/${id}/log${query(ask)}`);
    },
    [kind, id, page, pageSize, q, problems, follow],
    running ? 2000 : undefined,
  );
  const shown = follow && data ? data.page : page;
  const state: PageState = {
    page: shown,
    pageSize,
    setPage: (next) => {
      setFollow(false);
      setPageNumber(next);
    },
    setPageSize: (size) => {
      setFollow(false);
      setSize(pageSizeOf(size) || DEFAULT_PAGE_SIZE);
      setPageNumber(1);
    },
  };
  const search = (next: string) => {
    setQ(next.trim());
    setPageNumber(1);
    if (next.trim()) setFollow(false);
  };
  const filtered = Boolean(q || problems);
  const items = data?.items ?? [];
  const firstKept = items[0]?.n ?? 0;
  return (
    <div className="log-view">
      <div className="toolbar filters log-tools">
        <input
          className="input grow"
          type="search"
          placeholder="Search the log"
          aria-label="Search log lines"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => event.key === "Enter" && search(text)}
          onBlur={() => text.trim() !== q && search(text)}
        />
        <label className="check small log-check">
          <input
            type="checkbox"
            checked={problems}
            onChange={(event) => {
              setProblems(event.target.checked);
              setPageNumber(1);
              if (event.target.checked) setFollow(false);
            }}
          />
          <span>Problems only</span>
        </label>
        {running ? (
          <label className="check small log-check">
            <input type="checkbox" checked={follow} onChange={(event) => setFollow(event.target.checked)} />
            <span>Follow newest lines</span>
          </label>
        ) : null}
        {kind === "crypto" ? (
          <ExportLink href={`/api/crypto/scans/${id}/log.txt`} label="Download log" filename={filename} small end />
        ) : (
          <ExportLink href={`/api/scans/${id}/log.txt`} label="Download log" filename={filename} small end />
        )}
      </div>
      <Banner>{error}</Banner>
      {data ? (
        <p className="muted small log-count" aria-live="polite">
          {filtered
            ? `${data.total.toLocaleString()} of ${data.lines.toLocaleString()} lines match.`
            : `${data.lines.toLocaleString()} line${data.lines === 1 ? "" : "s"}${running ? " so far" : ""}.`}
          {data.dropped > 0 ? ` ${data.dropped.toLocaleString()} lines from the middle were not kept: a scan keeps its first 45,000 and its newest 5,000.` : ""}
        </p>
      ) : null}
      <pre className={`log scan-log${items.length === 0 ? " log-none" : ""}`} aria-label={label}>
        {!data
          ? "Loading the log…"
          : items.length === 0
            ? filtered
              ? "No line matches."
              : "No output yet."
            : items.map((line, index) => (
                <span key={line.n} className={line.problem ? "log-line log-problem" : "log-line"} data-n={line.n}>
                  {data.dropped > 0 && !filtered && index > 0 && line.n - items[index - 1]!.n > 1 ? (
                    <span className="log-gap">{`[${(line.n - items[index - 1]!.n - 1).toLocaleString()} lines not kept]\n`}</span>
                  ) : null}
                  <span className="log-time">{line.at.slice(11, 19)} </span>
                  {line.text}
                  {"\n"}
                </span>
              ))}
      </pre>
      {data && firstKept > 0 ? <Pager state={state} total={data.total} label="Log pages" /> : null}
    </div>
  );
}
