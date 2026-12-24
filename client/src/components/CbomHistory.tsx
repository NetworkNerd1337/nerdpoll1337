import { useState, type FormEvent, type PointerEvent } from "react";
import { errorText, get, post, del, query } from "../lib/api";
import { dateTime } from "../lib/format";
import { useKeepPage, usePageState } from "../lib/paging";
import { useSession } from "../lib/session";
import type { AssetKind, CbomChange, CbomComparison, CbomSnapshot, SnapshotCounts } from "../lib/types";
import { useLoad } from "../lib/useLoad";
import { ChipRow, KINDS, QUANTUM, QuantumPill } from "./CbomBits";
import { Banner, ConfirmButton, Empty, ExportLink, Field, Modal, Pager, useBusy, When } from "./ui";

type Update = (changes: Record<string, string | undefined>) => void;

const share = (part: number, whole: number) => (whole === 0 ? 0 : Math.round((part / whole) * 100));
const able = (counts: SnapshotCounts) => counts.endpoints - counts.policies.nist.fails;
const PlainShare = ({ part, whole }: { part: number; whole: number }) => (whole === 0 ? <span className="muted">—</span> : <span title={`${part} of ${whole} endpoints`}>{share(part, whole)}%</span>);

/** The CBOM over time (#188): the trend, what changed between two snapshots, and the snapshots. */
export function CbomHistoryPanel({ params, update }: { params: URLSearchParams; update: Update }) {
  const networkId = params.get("networkId") ?? "";
  return networkId ? <NetworkHistory key={networkId} networkId={networkId} params={params} update={update} /> : <EveryNetwork update={update} />;
}

/** Without a network: each one's newest snapshot, to choose from. */
function EveryNetwork({ update }: { update: Update }) {
  const { data, error } = useLoad(() => get<{ items: CbomSnapshot[] }>("/crypto/cbom/snapshots"), []);
  const paging = usePageState("");
  useKeepPage(paging, data?.items.length);
  if (!data) return error ? <Banner>{error}</Banner> : <Empty>Loading the history…</Empty>;
  if (data.items.length === 0) return <Empty>No snapshot yet. Every crypto scan that completes keeps one, so the history of a network starts with its next scan.</Empty>;
  return (
    <>
      <Banner>{error}</Banner>
      <p className="muted small history-note">How each network stood after its newest snapshot. Open one to see its trend and what changed.</p>
      <div className="table-wrap">
        <table className="crypto-table history-table">
          <thead>
            <tr>
              <th>Network</th>
              <th>Newest snapshot</th>
              <th>Endpoints</th>
              <th>Post-quantum</th>
              <th>Can meet NIST today</th>
              <th>Broken assets</th>
            </tr>
          </thead>
          <tbody>
            {data.items.slice((paging.page - 1) * paging.pageSize, paging.page * paging.pageSize).map((item) => (
              <tr key={item.id}>
                <td>
                  <button type="button" className="link-button" onClick={() => update({ networkId: String(item.networkId) })}>
                    {item.networkName}
                  </button>
                </td>
                <td>
                  <When at={item.takenAt} />
                </td>
                <Figures counts={item.counts} />
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager state={paging} total={data.items.length} label="Network pages" />
    </>
  );
}

function Figures({ counts }: { counts: SnapshotCounts }) {
  return (
    <>
      <td>{counts.endpoints}</td>
      <td>
        <PlainShare part={counts.postQuantum} whole={counts.endpoints} />
      </td>
      <td>
        <PlainShare part={able(counts)} whole={counts.endpoints} />
      </td>
      <td>{counts.assets.weak}</td>
    </>
  );
}

function NetworkHistory({ networkId, params, update }: { networkId: string; params: URLSearchParams; update: Update }) {
  const { isAdmin } = useSession();
  const [taking, setTaking] = useState(false);
  const [failure, setFailure] = useState("");
  const { data, error, reload } = useLoad(() => get<{ items: CbomSnapshot[] }>(`/crypto/cbom/snapshots${query({ networkId })}`), [networkId]);
  const paging = usePageState("snapshot");
  const items = data?.items ?? [];
  useKeepPage(paging, data?.items.length);
  const whole = items.filter((item) => item.whole);
  const chosen = (key: "from" | "to") => whole.find((item) => String(item.id) === params.get(key));
  // Until two are chosen: what the newest snapshot changed, or, with one alone, what changed since.
  const from = chosen("from") ?? whole[1] ?? whole[0];
  const to = params.get("to") === "now" ? null : (chosen("to") ?? (params.get("from") || whole.length < 2 ? null : whole[0]!));
  const remove = async (item: CbomSnapshot) => {
    try {
      await del(`/crypto/cbom/snapshots/${item.id}`);
      update({ from: undefined, to: undefined });
      setFailure("");
    } catch (problem) {
      setFailure(errorText(problem));
    }
    await reload();
  };

  if (!data) return error ? <Banner>{error}</Banner> : <Empty>Loading the history…</Empty>;
  return (
    <>
      <Banner>{error || failure}</Banner>
      {items.length === 0 ? (
        <Empty>
          <p>No snapshot of this network yet. Every crypto scan that completes keeps one.</p>
          {isAdmin ? (
            <button type="button" className="btn" onClick={() => setTaking(true)}>
              Take a snapshot now
            </button>
          ) : null}
        </Empty>
      ) : (
        <div className="history-body">
          <Trends items={items} />
          {from ? <Changes key={`${from.id}-${to?.id ?? "now"}`} from={from} to={to} whole={whole} params={params} update={update} /> : null}
          <section className="crypto-section" aria-labelledby="history-snapshots">
            <div className="history-head">
              <h3 id="history-snapshots">Snapshots ({items.length})</h3>
              {isAdmin ? (
                <button type="button" className="btn btn-small" onClick={() => setTaking(true)}>
                  Take a snapshot
                </button>
              ) : null}
            </div>
            <div className="table-wrap">
              <table className="crypto-table history-table">
                <thead>
                  <tr>
                    <th>Snapshot</th>
                    <th>Endpoints</th>
                    <th>Post-quantum</th>
                    <th>Can meet NIST today</th>
                    <th>Broken assets</th>
                    <th>
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {items.slice((paging.page - 1) * paging.pageSize, paging.page * paging.pageSize).map((item) => (
                    <tr key={item.id}>
                      <td>
                        {item.takenBy ? `Kept by ${item.takenBy}${item.label ? `: ${item.label}` : ""}` : "After a crypto scan"}
                        <div className="muted small nowrap-text">{dateTime(item.takenAt)}</div>
                      </td>
                      <Figures counts={item.counts} />
                      <td className="actions">
                        {item.whole ? (
                          <>
                            <button type="button" className="btn btn-small" aria-label={`Compare the snapshot of ${dateTime(item.takenAt)} with now`} onClick={() => update({ from: String(item.id), to: "now", change: undefined })}>
                              Compare
                            </button>
                            <a className="btn btn-small" href={`/api/crypto/cbom/snapshots/${item.id}/cbom`} download aria-label={`Download the CBOM of ${dateTime(item.takenAt)}`}>
                              Download
                            </a>
                          </>
                        ) : (
                          <span className="muted small" title="The newest 30 scans of a network are kept whole">
                            Counts only
                          </span>
                        )}
                        {isAdmin ? <ConfirmButton label="Delete" question={`Delete the snapshot of ${dateTime(item.takenAt)}? The trend loses its point, and it can no longer be compared.`} onConfirm={() => remove(item)} /> : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager state={paging} total={items.length} label="Snapshot pages" />
          </section>
        </div>
      )}
      {taking ? (
        <TakeDialog
          networkId={Number(networkId)}
          onClose={() => setTaking(false)}
          onTaken={() => {
            setTaking(false);
            void reload();
          }}
        />
      ) : null}
    </>
  );
}

function TakeDialog({ networkId, onClose, onTaken }: { networkId: number; onClose: () => void; onTaken: () => void }) {
  const [label, setLabel] = useState("");
  const [error, setError] = useState("");
  const { busy, run } = useBusy();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      try {
        await post("/crypto/cbom/snapshots", { networkId, label: label.trim() });
        onTaken();
      } catch (failure) {
        setError(errorText(failure));
      }
    });
  };
  return (
    <Modal title="Take a snapshot" onClose={onClose} narrow>
      <form onSubmit={submit}>
        <Banner>{error}</Banner>
        <p className="muted small">Keeps the CBOM as the last crypto scans left it, until you delete it. Take one before a change or for an audit.</p>
        <Field label="Label" hint="What it is for, such as Before the TLS change.">
          <input value={label} maxLength={120} onChange={(event) => setLabel(event.target.value)} />
        </Field>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            Save snapshot
          </button>
        </div>
      </form>
    </Modal>
  );
}

// --- the trend --------------------------------------------------------------------

function Trends({ items }: { items: CbomSnapshot[] }) {
  const points = [...items].reverse();
  if (points.length < 2) return <p className="muted small history-note">One snapshot so far. The trend starts with the next crypto scan.</p>;
  return (
    <div className="trends">
      <Trend title="Take post-quantum key exchange" points={points} percent value={(counts) => share(counts.postQuantum, counts.endpoints)} detail={(counts) => `${counts.postQuantum} of ${counts.endpoints} endpoints`} better="up" />
      <Trend title="Can meet NIST's transition today" points={points} percent value={(counts) => share(able(counts), counts.endpoints)} detail={(counts) => `${able(counts)} of ${counts.endpoints} endpoints`} better="up" />
      <Trend title="Broken assets" points={points} value={(counts) => counts.assets.weak} detail={() => "Broken or too weak today"} better="down" />
    </div>
  );
}

/** A round top for a count's axis, at least 4 so its middle line is whole. */
function roundTop(max: number): number {
  if (max <= 4) return 4;
  const unit = 10 ** Math.floor(Math.log10(max));
  return [1, 2, 4, 6, 8, 10].map((step) => step * unit).find((step) => step >= max && step % 2 === 0) ?? 10 * unit;
}

/** One measure over time: a line, its newest value, and each point's on hover. The snapshots' table holds the same numbers. */
function Trend({ title, points, value, detail, percent, better }: { title: string; points: CbomSnapshot[]; value: (counts: SnapshotCounts) => number; detail: (counts: SnapshotCounts) => string; percent?: boolean; better: "up" | "down" }) {
  const [at, setAt] = useState<number | null>(null);
  const values = points.map((point) => value(point.counts));
  const top = percent ? 100 : roundTop(Math.max(...values));
  const times = points.map((point) => Date.parse(point.takenAt));
  const [start, end] = [times[0]!, times.at(-1)!];
  // Snapshots of one moment stand side by side.
  const x = (index: number) => (end > start ? ((times[index]! - start) / (end - start)) * 100 : (index / (points.length - 1)) * 100);
  const y = (index: number) => 100 - (values[index]! / top) * 100;
  const unit = percent ? "%" : "";
  const last = values.length - 1;
  const change = values[last]! - values[0]!;
  const shown = at ?? last;
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const wanted = ((event.clientX - box.left) / box.width) * 100;
    let nearest = 0;
    for (let index = 1; index < points.length; index++) if (Math.abs(x(index) - wanted) < Math.abs(x(nearest) - wanted)) nearest = index;
    setAt(nearest);
  };
  const day = (index: number) => new Date(times[index]!).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  return (
    <figure className="trend">
      <figcaption>
        <span className="trend-title">{title}</span>
        <span className="trend-figure">
          <strong>
            {values[last]}
            {unit}
          </strong>
          <span className={change === 0 ? "muted" : (change > 0) === (better === "up") ? "trend-better" : "trend-worse"}>
            {change === 0 ? "No change" : `${change > 0 ? "Up" : "Down"} ${Math.abs(change)}${percent ? " points" : ""}`} since {day(0)}
          </span>
        </span>
      </figcaption>
      <div className="trend-chart">
        <div className="trend-scale" aria-hidden="true">
          {[top, top / 2, 0].map((mark) => (
            <span key={mark}>
              {mark}
              {unit}
            </span>
          ))}
        </div>
        <div className="trend-plot" onPointerMove={move} onPointerDown={move} onPointerLeave={() => setAt(null)}>
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label={`${title}: from ${values[0]}${unit} on ${day(0)} to ${values[last]}${unit} on ${day(last)}, over ${points.length} snapshots`}>
            {[0, 50, 100].map((line) => (
              <line key={line} className="trend-grid" x1="0" x2="100" y1={line} y2={line} vectorEffect="non-scaling-stroke" />
            ))}
            {at === null ? null : <line className="trend-cross" x1={x(at)} x2={x(at)} y1="0" y2="100" vectorEffect="non-scaling-stroke" />}
            <polyline className="trend-line" points={points.map((_, index) => `${x(index)},${y(index)}`).join(" ")} vectorEffect="non-scaling-stroke" />
          </svg>
          <span className="trend-dot" style={{ left: `${x(shown)}%`, top: `${y(shown)}%` }} aria-hidden="true" />
          {at === null ? null : (
            <div className={`trend-tip${x(at) > 50 ? " left" : ""}`} style={{ left: `${x(at)}%` }}>
              <strong>
                {values[at]}
                {unit}
              </strong>
              <span>{detail(points[at]!.counts)}</span>
              <span className="muted">{dateTime(points[at]!.takenAt)}</span>
            </div>
          )}
        </div>
        <div className="trend-days" aria-hidden="true">
          <span>{day(0)}</span>
          <span>{day(last)}</span>
        </div>
      </div>
    </figure>
  );
}

// --- what changed -----------------------------------------------------------------

const CHANGE: { id: CbomChange["change"]; label: string; tone: string }[] = [
  { id: "added", label: "New", tone: "pill-accent" },
  { id: "changed", label: "Changed", tone: "" },
  { id: "gone", label: "Gone", tone: "" },
];

function Changes({ from, to, whole, params, update }: { from: CbomSnapshot; to: CbomSnapshot | null; whole: CbomSnapshot[]; params: URLSearchParams; update: Update }) {
  const paging = usePageState("");
  const { page, pageSize } = paging;
  const filters = { change: params.get("change") ?? "", kind: params.get("kind") ?? "", quantum: params.get("quantum") ?? "", q: params.get("q") ?? "" };
  const [text, setText] = useState(filters.q);
  const pair = { from: from.id, to: to ? to.id : "now" };
  const { data, error } = useLoad(() => get<CbomComparison>(`/crypto/cbom/compare${query({ ...pair, ...filters, page, pageSize })}`), [from.id, pair.to, page, pageSize, ...Object.values(filters)]);
  useKeepPage(paging, data?.total);
  const filtered = Boolean(filters.kind || filters.quantum || filters.q);
  const all = data ? data.counts.added + data.counts.changed + data.counts.gone : 0;
  const pick = (key: "from" | "to", value: string) => update({ from: String(from.id), to: to ? String(to.id) : "now", [key]: value, change: undefined });
  return (
    <section className="crypto-section" aria-labelledby="history-changes">
      <h3 id="history-changes">What changed</h3>
      <div className="toolbar filters">
        <label className="inline-field">
          <span>From</span>
          <select className="input" aria-label="Compare from" value={from.id} onChange={(event) => pick("from", event.target.value)}>
            {whole.map((item) => (
              <SnapshotOption key={item.id} item={item} />
            ))}
          </select>
        </label>
        <label className="inline-field">
          <span>to</span>
          <select className="input" aria-label="Compare to" value={to ? to.id : "now"} onChange={(event) => pick("to", event.target.value)}>
            <option value="now">Now</option>
            {whole.map((item) => (
              <SnapshotOption key={item.id} item={item} />
            ))}
          </select>
        </label>
        <ExportLink end href={`/api/crypto/cbom/compare.csv${query({ ...pair, ...filters })}`} title="Every change that matches these filters, as CSV" />
      </div>
      <div className="severity-filter" role="group" aria-label="Change">
        <button type="button" className={`severity-choice${filters.change ? "" : " active"}`} aria-pressed={!filters.change} onClick={() => update({ change: undefined })}>
          All <span className="tab-count">{data ? all : "…"}</span>
        </button>
        {CHANGE.map((item) => (
          <button key={item.id} type="button" className={`severity-choice${filters.change === item.id ? " active" : ""}`} aria-pressed={filters.change === item.id} onClick={() => update({ change: filters.change === item.id ? undefined : item.id })}>
            {item.label} <span className="tab-count">{data ? data.counts[item.id] : "…"}</span>
          </button>
        ))}
      </div>
      <div className="toolbar filters">
        <input
          className="input grow"
          type="search"
          placeholder="Algorithm, certificate, or address"
          aria-label="Search changes"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => event.key === "Enter" && update({ q: text.trim() })}
          onBlur={() => text.trim() !== filters.q && update({ q: text.trim() })}
        />
        <select className="input" aria-label="Kind" value={filters.kind} onChange={(event) => update({ kind: event.target.value })}>
          <option value="">Every kind</option>
          {KINDS.map((kind) => (
            <option key={kind.id} value={kind.id}>
              {kind.label}
            </option>
          ))}
        </select>
        <select className="input" aria-label="Quantum status" value={filters.quantum} onChange={(event) => update({ quantum: event.target.value })}>
          <option value="">Any quantum status</option>
          {QUANTUM.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
        {filtered ? (
          <button
            type="button"
            className="btn btn-small btn-ghost"
            onClick={() => {
              setText("");
              update({ kind: undefined, quantum: undefined, q: undefined });
            }}
          >
            Clear filters
          </button>
        ) : null}
      </div>
      <Banner>{error}</Banner>
      {!data ? (
        error ? null : <Empty>Comparing…</Empty>
      ) : data.items.length === 0 ? (
        <Empty>{filtered || filters.change ? "No change matches these filters." : "Nothing changed: the same cryptography at the same places."}</Empty>
      ) : (
        <div className="table-wrap">
          <table className="crypto-table history-changes">
            <thead>
              <tr>
                <th>Asset</th>
                <th>Change</th>
                <th>Quantum status</th>
                <th>What</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((item) => (
                <tr key={item.ref}>
                  <td className="cbom-name">
                    {item.change === "gone" ? (
                      item.name
                    ) : (
                      <button type="button" className="link-button" onClick={() => update({ tab: undefined, asset: item.ref, from: undefined, to: undefined, change: undefined, kind: undefined, quantum: undefined, q: undefined })}>
                        {item.name}
                      </button>
                    )}
                    <div className="muted small">{KIND_NAME[item.kind]}</div>
                  </td>
                  <td>
                    <span className={`pill ${CHANGE.find((each) => each.id === item.change)!.tone}`}>{CHANGE.find((each) => each.id === item.change)!.label}</span>
                  </td>
                  <td>
                    <QuantumPill status={item.quantum} />
                  </td>
                  <td className="policy-todo">
                    <ChipRow label="Now uses" names={item.usesAdded} />
                    <ChipRow label="No longer uses" names={item.usesGone} />
                    <ChipRow label={item.change === "added" ? "Seen at" : "Now also at"} names={item.placesAdded} />
                    <ChipRow label={item.change === "gone" ? "Was at" : "No longer at"} names={item.placesGone} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data ? <Pager state={paging} total={data.total} label="Change pages" /> : null}
    </section>
  );
}

const KIND_NAME = Object.fromEntries(KINDS.map((kind) => [kind.id, kind.one])) as Record<AssetKind, string>;

const SnapshotOption = ({ item }: { item: CbomSnapshot }) => (
  <option value={item.id}>
    {dateTime(item.takenAt)}
    {item.label ? ` · ${item.label}` : ""}
  </option>
);
