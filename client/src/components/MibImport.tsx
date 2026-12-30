import { useEffect, useMemo, useRef, useState } from "react";
import { errorText, post } from "../lib/api";
import { dayText, fileSize } from "../lib/format";
import { canImport, chunksOf, missingAfter, readFound, review, reviewCounts, someOf, tick, type Found, type Read } from "../lib/mibFiles";
import { usePaged } from "../lib/paging";
import type { Mib, MibVerdict } from "../lib/types";
import { Banner, Dash, Empty, Modal, Pager, useBusy } from "./ui";

/** What was imported, for the page to say. */
export type Imported = { items: Mib[]; devices: number[]; failed: string };

const STATUS: Record<MibVerdict["status"], { label: string; pill: string }> = {
  new: { label: "New", pill: "pill-ok" },
  newer: { label: "Newer version", pill: "pill-accent" },
  changed: { label: "Different file", pill: "pill-accent" },
  older: { label: "Older version", pill: "pill-warn" },
  same: { label: "Already imported", pill: "" },
  builtIn: { label: "Built in", pill: "" },
  unreadable: { label: "Can't be read", pill: "pill-bad" },
};

const names = (count: number) => `${count.toLocaleString("en")} name${count === 1 ? "" : "s"}`;
const nameOf = (verdict: MibVerdict) => verdict.modules.join(", ") || verdict.fileName;
const dated = (lastUpdated: string) => (lastUpdated ? `of ${dayText(lastUpdated.slice(0, 10))}` : "without a date");

/** The review in one sentence for each file: what it does to what is stored. */
function about(verdict: MibVerdict): string {
  const stored = verdict.replaces.map((mib) => `${mib.moduleName} ${dated(mib.lastUpdated)}`).join(" and ");
  switch (verdict.status) {
    case "newer":
      return `Takes the place of ${stored}.`;
    case "changed":
      return `Takes the place of ${stored}. The dates do not say which is newer.`;
    case "older":
      return `You have ${stored}. Tick it to go back to this one.`;
    case "same":
      return "Nothing to do: the same file is stored.";
    case "builtIn":
      return "Nothing to do: NerdPoll comes with this MIB.";
    default:
      return "";
  }
}

/**
 * Reads the chosen files, asks the server what each would do, and shows it before anything is stored (#286). Files that
 * can't be read never stop the others.
 */
export function MibImport({ found, replacing, onClose, onDone }: { found: Promise<Found[]>; /** The one MIB a file was chosen for. */ replacing: Mib | null; onClose: () => void; onDone: (imported: Imported) => void }) {
  const [read, setRead] = useState<Read | null>(null);
  const [verdicts, setVerdicts] = useState<MibVerdict[] | null>(null);
  const [ticked, setTicked] = useState<ReadonlySet<number>>(new Set());
  const [progress, setProgress] = useState("Reading the files…");
  const [error, setError] = useState("");
  const { busy, run } = useBusy();
  const open = useRef(true);

  useEffect(() => {
    open.current = true;
    void (async () => {
      try {
        const texts = await readFound(await found);
        if (!open.current) return;
        setRead(texts);
        const answers: MibVerdict[] = [];
        for (const files of chunksOf(texts.files)) {
          setProgress(`Checking ${answers.length + 1} to ${answers.length + files.length} of ${texts.files.length}…`);
          answers.push(...(await post<{ items: MibVerdict[] }>("/mibs/check", { files })).items);
          if (!open.current) return;
        }
        setTicked(review(answers).ticked);
        setVerdicts(answers);
      } catch (failure) {
        if (open.current) setError(errorText(failure));
      } finally {
        if (open.current) setProgress("");
      }
    })();
    return () => {
      open.current = false;
    };
  }, [found]);

  // What needs a look comes first: with a vendor's whole folder it would be on page 20.
  const rows = useMemo(() => {
    if (!verdicts) return undefined;
    const rank = (verdict: MibVerdict) => (verdict.status === "unreadable" ? 0 : verdict.missing.length > 0 ? 1 : verdict.status === "older" || verdict.status === "changed" ? 2 : verdict.status === "same" || verdict.status === "builtIn" ? 4 : 3);
    return review(verdicts).rows.sort((a, b) => rank(a.verdict) - rank(b.verdict) || nameOf(a.verdict).localeCompare(nameOf(b.verdict)));
  }, [verdicts]);
  const pages = usePaged(rows);
  const count = ticked.size;
  const other = replacing && verdicts?.length ? !verdicts.some((verdict) => verdict.status === "same" || verdict.replaces.some((mib) => mib.id === replacing.id)) : false;

  const start = () =>
    run(async () => {
      setError("");
      const items: Mib[] = [];
      const devices = new Set<number>();
      const files = read!.files.filter((_, at) => ticked.has(at));
      let failed = "";
      try {
        for (const part of chunksOf(files)) {
          setProgress(`Importing ${items.length + 1} to ${items.length + part.length} of ${files.length}…`);
          const answer = await post<{ items: Mib[]; devices: number[] }>("/mibs/import", { files: part });
          items.push(...answer.items);
          for (const id of answer.devices) devices.add(id);
        }
      } catch (failure) {
        failed = errorText(failure);
      }
      setProgress("");
      if (items.length === 0) setError(failed);
      else onDone({ items, devices: [...devices], failed });
    });

  const all = (on: boolean) => setTicked(on && verdicts ? review(verdicts).ticked : new Set());
  const usual = verdicts ? review(verdicts).ticked.size : 0;

  return (
    <Modal title={replacing ? `Replace ${replacing.moduleName}` : "Import MIB files"} onClose={() => !busy && onClose()} wide>
      <div className="stack mib-review">
        <Banner>{error}</Banner>
        {other ? <Banner kind="warn">{`This file does not hold ${replacing!.moduleName}. Importing it adds what it holds, and ${replacing!.moduleName} stays as it is.`}</Banner> : null}
        {verdicts && verdicts.length > 0 ? (
          <>
            <div className="mib-review-head">
              <strong aria-live="polite">{reviewCounts(verdicts)}</strong>
              {usual > 1 ? (
                <label className="check small">
                  <input type="checkbox" checked={count > 0} disabled={busy} ref={(box) => void (box && (box.indeterminate = count > 0 && count < usual))} onChange={(event) => all(event.target.checked)} />
                  All that are new
                </label>
              ) : null}
            </div>
            <div className="table-wrap">
              <table className="mib-table">
                <thead>
                  <tr>
                    <th aria-label="Import" />
                    <th>MIB</th>
                    <th>Date</th>
                    <th>What happens</th>
                  </tr>
                </thead>
                <tbody>
                  {pages.shown.map(({ at, verdict, insteadOf }) => {
                    const name = nameOf(verdict);
                    const missing = missingAfter(verdicts, ticked, verdict);
                    return (
                      <tr key={at} className={verdict.status === "unreadable" ? "import-error" : undefined}>
                        <td>{canImport(verdict) ? <input type="checkbox" aria-label={`Import ${name}`} checked={ticked.has(at)} disabled={busy} onChange={(event) => setTicked(tick(verdicts, ticked, at, event.target.checked))} /> : null}</td>
                        <td className="break-any">
                          <strong>{name}</strong>
                          {verdict.modules.length > 0 ? (
                            <div className="muted small">
                              {verdict.fileName} · {fileSize(verdict.size)} · {names(verdict.objects)}
                            </div>
                          ) : (
                            <div className="muted small">{fileSize(verdict.size)}</div>
                          )}
                        </td>
                        <td className="small when">{verdict.lastUpdated ? dayText(verdict.lastUpdated.slice(0, 10)) : <Dash />}</td>
                        <td>
                          <span className={`pill ${STATUS[verdict.status].pill}`}>{STATUS[verdict.status].label}</span>
                          {missing.length > 0 ? <span className="pill pill-warn mib-missing-pill">Works, some names missing</span> : null}
                          {verdict.status === "unreadable" ? (
                            <div className="small import-reason change-loss">
                              {verdict.line ? `Line ${verdict.line}: ` : ""}
                              {verdict.error}
                            </div>
                          ) : null}
                          {insteadOf ? <div className="small import-reason muted">{`${insteadOf} holds the same MIB, and only one of them can be stored.`}</div> : about(verdict) ? <div className="small import-reason muted">{about(verdict)}</div> : null}
                          {missing.length > 0 ? <div className="small import-reason muted">{missingText(missing)}</div> : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pager state={pages.state} total={pages.total} label="File pages" />
          </>
        ) : null}
        {read && read.files.length === 0 && !error ? <Empty>There is no MIB in what you chose.</Empty> : null}
        {read && read.skipped.length > 0 ? <SkippedFiles skipped={read.skipped} open={read.files.length === 0} /> : null}
        {progress ? (
          <p className="muted" role="status">
            {progress}
          </p>
        ) : null}
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {verdicts && usual === 0 && count === 0 ? "Close" : "Cancel"}
          </button>
          <button type="button" className="btn btn-primary" disabled={busy || count === 0} onClick={() => void start()}>
            {count === 0 ? "Nothing to import" : replacing && !other ? "Replace" : `Import ${count} MIB${count === 1 ? "" : "s"}`}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** Which file to look for, and what waits for it. */
export function missingText(missing: Mib["missing"]): string {
  const total = missing.reduce((sum, item) => sum + item.names, 0);
  return `${names(total)} wait${total === 1 ? "s" : ""} for ${someOf(missing.map((item) => item.module))}. Import ${missing.length === 1 ? "it" : "them"} at any time.`;
}

function SkippedFiles({ skipped, open }: { skipped: Read["skipped"]; open: boolean }) {
  const shown = skipped.slice(0, 100);
  return (
    <details className="small" open={open}>
      <summary>{skipped.length === 1 ? "1 file left out" : `${skipped.length} files left out`}</summary>
      <ul className="import-changes break-any">
        {shown.map((file, at) => (
          <li key={at}>
            <strong>{file.name}</strong>: {file.reason}
          </li>
        ))}
        {skipped.length > shown.length ? <li>{`And ${skipped.length - shown.length} more.`}</li> : null}
      </ul>
    </details>
  );
}
