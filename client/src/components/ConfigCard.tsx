import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Banner, ConfirmDialog, DownloadIcon, Empty, When } from "./ui";
import { problemWords } from "../lib/configRules";
import { errorText, get, getBlob, query } from "../lib/api";
import { dateTime } from "../lib/format";
import { useSession } from "../lib/session";
import type { ConfigBackup, ConfigDiff, ConfigDiffLine, ConfigResults } from "../lib/types";
import { useLoad } from "../lib/useLoad";

/** `+3 −1`, or `first backup`. */
export function changeText(backup: Pick<ConfigBackup, "added" | "removed">): string {
  if (backup.added === null || backup.removed === null) return "first backup";
  if (backup.added === 0 && backup.removed === 0) return "secrets only";
  return `+${backup.added} −${backup.removed}`;
}

export type SideRow = { left: ConfigDiffLine | null; right: ConfigDiffLine | null; kind: "same" | "changed" | "removed" | "added" };

/** A hunk's lines side by side: a run of removals beside the additions that follow it. */
export function sideBySide(lines: ConfigDiffLine[]): SideRow[] {
  const rows: SideRow[] = [];
  for (let i = 0; i < lines.length; ) {
    const line = lines[i]!;
    if (line.kind === "same") {
      rows.push({ left: line, right: line, kind: "same" });
      i += 1;
      continue;
    }
    const removed: ConfigDiffLine[] = [];
    const added: ConfigDiffLine[] = [];
    while (i < lines.length && lines[i]!.kind === "removed") removed.push(lines[i++]!);
    while (i < lines.length && lines[i]!.kind === "added") added.push(lines[i++]!);
    for (let j = 0; j < Math.max(removed.length, added.length); j += 1) {
      const left = removed[j] ?? null;
      const right = added[j] ?? null;
      rows.push({ left, right, kind: left && right ? "changed" : left ? "removed" : "added" });
    }
  }
  return rows;
}

function DiffView({ diff }: { diff: ConfigDiff }) {
  if (diff.tooDifferent) return <p className="muted">These two backups are too different to compare line by line. Open each to read it.</p>;
  if (diff.hunks.length === 0) return <p className="muted">The two backups read the same once masked: only secrets changed, or nothing did.</p>;
  return (
    <div className="table-wrap config-diff-wrap">
      <table className="config-diff" aria-label="Differences between the two backups">
        <colgroup>
          <col className="config-ln-col" />
          <col />
          <col className="config-ln-col" />
          <col />
        </colgroup>
        <thead>
          <tr>
            <th colSpan={2}>Backup {diff.from.id}</th>
            <th colSpan={2}>Backup {diff.to.id}</th>
          </tr>
        </thead>
        {diff.hunks.map((hunk) => (
          <tbody key={`${hunk.fromStart}-${hunk.toStart}`}>
            <tr className="config-hunk">
              <td colSpan={4} className="mono small">
                Line {hunk.fromStart} → line {hunk.toStart}
              </td>
            </tr>
            {sideBySide(hunk.lines).map((row, i) => (
              <tr key={i} className={`config-${row.kind}`}>
                <td className="config-ln mono">{row.left?.from ?? ""}</td>
                <td className={`config-text mono${row.left && row.kind !== "same" ? " config-old" : ""}`}>{row.left?.text ?? ""}</td>
                <td className="config-ln mono">{row.right?.to ?? ""}</td>
                <td className={`config-text mono${row.right && row.kind !== "same" ? " config-new" : ""}`}>{row.right?.text ?? ""}</td>
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}

/** Why a device breaks a rule: here, and on Configurations. */
export function Problems({ item }: { item: Pick<ConfigResults["items"][number], "problems" | "more"> }) {
  return (
    <ul className="plain-list config-problems">
      {item.problems.map((problem, at) => {
        const { say, line, where } = problemWords(problem);
        return (
          <li key={at}>
            {say} <code>{line}</code> {where}
          </li>
        );
      })}
      {item.more > 0 ? <li className="muted">{`and ${item.more.toLocaleString()} more`}</li> : null}
    </ul>
  );
}

/** A device's configuration backups (#134): the latest, masked; the list; a side-by-side diff; and, for administrators, the audited download. */
export function ConfigCard({ deviceId, deviceName }: { deviceId: number; deviceName: string }) {
  const { isAdmin } = useSession();
  const list = useLoad(() => get<{ items: ConfigBackup[] }>(`/devices/${deviceId}/configs`), [deviceId]);
  const items = list.data?.items ?? [];
  const [viewing, setViewing] = useState<number | null>(null);
  // The comparison is in the address, ?compare=<from>,<to>, so a link to it (from a change, #255) opens it again.
  const [params, setParams] = useSearchParams();
  const compared = /^(\d+),(\d+)$/.exec(params.get("compare") ?? "");
  const mode = compared ? "compare" : "text";
  const from = compared ? Number(compared[1]) : null;
  const to = compared ? Number(compared[2]) : null;
  const compare = (pair: [number, number] | null) => {
    const next = new URLSearchParams(window.location.search);
    if (pair) next.set("compare", pair.join(","));
    else next.delete("compare");
    // As it reads in a link: a comma needs no escape.
    setParams(next.toString().replaceAll("%2C", ","), { replace: true });
  };
  const gone = compared && list.data ? [from!, to!].filter((id) => !items.some((item) => item.id === id)) : [];
  const card = useRef<HTMLElement>(null);
  const arrived = useRef(mode === "compare");
  const listed = list.data !== undefined;
  useEffect(() => {
    if (!listed || !arrived.current) return;
    arrived.current = false;
    card.current?.scrollIntoView({ block: "start" });
  }, [listed]);
  const [downloading, setDownloading] = useState<ConfigBackup | null>(null);
  const [error, setError] = useState("");

  const shown = viewing ?? items[0]?.id ?? null;

  const text = useLoad(
    () => (shown === null ? Promise.resolve(null) : get<{ config: ConfigBackup & { text: string } }>(`/devices/${deviceId}/configs/${shown}`).then((answer) => answer.config)),
    [deviceId, shown],
  );
  const diff = useLoad(
    () => (from === null || to === null || from === to || !listed || gone.length > 0 ? Promise.resolve(null) : get<ConfigDiff>(`/devices/${deviceId}/configs/diff?from=${from}&to=${to}`)),
    [deviceId, from, to, listed, gone.length],
  );
  // The text ends with a newline: no empty last line.
  const lines = useMemo(() => (text.data?.text ?? "").replace(/\n$/, "").split("\n"), [text.data]);

  const download = async (backup: ConfigBackup) => {
    setError("");
    try {
      const blob = await getBlob(`/devices/${deviceId}/configs/${backup.id}/download`);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      // The server's name for it (Content-Disposition): nerdpoll-<device>-config-<id>.txt.
      const stem = deviceName.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-.]+|[-.]+$/g, "").slice(0, 60) || `device-${deviceId}`;
      link.download = `nerdpoll-${stem}-config-${backup.id}.txt`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (failure) {
      setError(errorText(failure));
    }
  };

  const latest = items[0];
  const broken = useLoad(() => get<ConfigResults>(`/configs/rules/results${query({ deviceId, pageSize: 100 })}`), [deviceId]);
  return (
    <section ref={card} className="card config-card" aria-labelledby="device-config">
      <div className="card-head">
        <div>
          <h2 id="device-config">Configuration{items.length ? ` (${items.length})` : ""}</h2>
          <p className="muted small">
            {latest ? (
              <>
                Read over SSH with <code>{latest.command}</code>. {items.length} backup{items.length === 1 ? "" : "s"}, kept when the configuration changes. Secrets
                are shown as <code>&lt;masked&gt;</code>.
              </>
            ) : (
              "No backup yet: the next scan reads the configuration over SSH."
            )}
          </p>
        </div>
        {items.length >= 2 || (items.length > 0 && mode === "compare") ? (
          <div className="segmented" role="group" aria-label="Configuration view">
            <button type="button" aria-pressed={mode === "text"} onClick={() => compare(null)}>
              Backup
            </button>
            <button type="button" aria-pressed={mode === "compare"} onClick={() => mode === "text" && compare([items[1]!.id, items[0]!.id])}>
              Compare
            </button>
          </div>
        ) : null}
      </div>
      <Banner>{error || list.error || text.error || diff.error || broken.error}</Banner>
      {broken.data && broken.data.total > 0 ? (
        <div className="config-broken" role="group" aria-label="Broken rules">
          <p>
            <span className="pill pill-warn">{`${broken.data.total} ${broken.data.total === 1 ? "rule" : "rules"} broken`}</span> <Link to={`/configurations?tab=rules&deviceId=${deviceId}`}>Open on Configurations</Link>
          </p>
          <ul>
            {broken.data.items.map((item) => (
              <li key={item.key} className="small">
                <strong>{item.rule.name}</strong>
                <Problems item={item} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {items.length === 0 ? null : mode === "text" ? (
        <div className="config-layout">
          <div className="table-wrap config-list">
            <table>
              <thead>
                <tr>
                  <th>Backup</th>
                  <th>Taken</th>
                  <th>Lines</th>
                  <th>Change</th>
                  {isAdmin ? <th aria-label="Download" /> : null}
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.id} className={item.id === shown ? "selected" : ""}>
                    <td>
                      <button type="button" className="link-button" aria-pressed={item.id === shown} onClick={() => setViewing(item.id)}>
                        Backup {item.id}
                      </button>
                    </td>
                    <td className="small">
                      <When at={item.takenAt} />
                    </td>
                    <td className="mono small">{item.lines}</td>
                    <td className="mono small">{changeText(item)}</td>
                    {isAdmin ? (
                      <td>
                        <button type="button" className="btn btn-small btn-icon" onClick={() => setDownloading(item)} aria-label={`Download backup ${item.id} unmasked`}>
                          <DownloadIcon />
                          Download
                        </button>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="config-text-wrap">
            {text.data ? (
              <>
                <p className="muted small config-meta">
                  Backup {text.data.id} · {text.data.lines} lines · {text.data.masked} secret{text.data.masked === 1 ? "" : "s"} masked
                </p>
                <pre className="config-pre" aria-label={`Backup ${text.data.id}, masked`}>
                  {lines.map((line, i) => (
                    <span key={i} className="config-row">
                      <span className="config-ln">{i + 1}</span>
                      {line}
                      {"\n"}
                    </span>
                  ))}
                </pre>
              </>
            ) : (
              <Empty>Loading the backup…</Empty>
            )}
          </div>
        </div>
      ) : (
        <div className="stack">
          <div className="toolbar config-compare">
            <label className="config-pick">
              <span>From</span>
              <select className="input" value={from!} onChange={(event) => compare([Number(event.target.value), to!])} aria-label="Compare from">
                {gone.includes(from!) ? <option value={from!}>Backup {from} · no longer kept</option> : null}
                {items.map((item) => (
                  <option key={item.id} value={item.id}>
                    Backup {item.id} · {dateTime(item.takenAt)}
                  </option>
                ))}
              </select>
            </label>
            <label className="config-pick">
              <span>To</span>
              <select className="input" value={to!} onChange={(event) => compare([from!, Number(event.target.value)])} aria-label="Compare to">
                {gone.includes(to!) ? <option value={to!}>Backup {to} · no longer kept</option> : null}
                {items.map((item) => (
                  <option key={item.id} value={item.id}>
                    Backup {item.id} · {dateTime(item.takenAt)}
                  </option>
                ))}
              </select>
            </label>
            {diff.data && !diff.data.tooDifferent ? (
              <span className="muted small">
                <span className="config-added-count">+{diff.data.added}</span> <span className="config-removed-count">−{diff.data.removed}</span> lines
              </span>
            ) : null}
          </div>
          {gone.length > 0 ? (
            <Banner kind="warn">
              {gone.length === 1 ? `Backup ${gone[0]} is` : `Backups ${gone.join(" and ")} are`} no longer kept, so NerdPoll cannot compare {gone.length === 1 ? "it" : "them"}. Choose two that are still here.
            </Banner>
          ) : from === to ? <p className="muted">Choose two different backups.</p> : diff.data ? <DiffView diff={diff.data} /> : <Empty>Comparing…</Empty>}
        </div>
      )}
      {downloading ? (
        <ConfirmDialog
          title="Download the configuration unmasked"
          question={`Backup ${downloading.id} of ${deviceName} holds its secrets as the device printed them: passwords, SNMP communities, and keys. Download it? The download is recorded in the audit log.`}
          confirmLabel="Download unmasked"
          danger
          onConfirm={() => {
            const backup = downloading;
            setDownloading(null);
            void download(backup);
          }}
          onCancel={() => setDownloading(null)}
        />
      ) : null}
    </section>
  );
}
