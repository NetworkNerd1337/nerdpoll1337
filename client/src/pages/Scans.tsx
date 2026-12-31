import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ChangeTable } from "../components/ChangeTable";
import { LogView } from "../components/LogView";
import { OpenInNerdGram } from "../components/NerdGramLinks";
import { Banner, ExportLink, ConfirmButton, Empty, MissingPage, PageHead, Pager, ResumedTag, StatusPill, When, useBusy, Dash } from "../components/ui";
import { errorText, get, post, query } from "../lib/api";
import { startedBy } from "../lib/deviceMessages";
import { CONTROLLERS, isController } from "../lib/controllers";
import { useSession } from "../lib/session";
import { useKeepPage, usePageState } from "../lib/paging";
import type { ChangeList, Network, ScanBaseline, ScanRun, Settings } from "../lib/types";
import { timeLeft } from "../lib/format";
import { useLoad } from "../lib/useLoad";

function Progress({ run }: { run: ScanRun }) {
  const percent = run.hostsTotal ? Math.round((run.hostsDone / run.hostsTotal) * 100) : 0;
  const left = run.status === "running" ? timeLeft(run.hostsDone, run.hostsTotal, run.startedAt) : null;
  return (
    <div className="row small progress-row">
      <div className="progress" role="progressbar" aria-label="Scan progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
        <div style={{ width: `${percent}%` }} />
      </div>
      <span className="muted">
        {run.hostsDone.toLocaleString()}/{run.hostsTotal.toLocaleString()}
      </span>
      {left ? <span className="muted time-left">{left}</span> : null}
    </div>
  );
}

/** A run's changes in a few words: its summary, "None", or a dash before it has any. */
function changeText(run: ScanRun) {
  if (run.changeCount === null) return <Dash />;
  return run.changeCount === 0 ? <span className="muted">None</span> : run.changeSummary;
}

/** The most changes the scan page lists; the rest are on the Changes page. */
const RUN_CHANGES_SHOWN = 50;

/** What a finished scan found had changed. */
function RunChanges({ run }: { run: ScanRun }) {
  const { data, error } = useLoad(
    () => (run.changeCount ? get<ChangeList>(`/changes${query({ runId: run.id, pageSize: RUN_CHANGES_SHOWN })}`) : Promise.resolve(undefined)),
    [run.id, run.changeCount],
  );
  if (run.changeCount === null) return null;
  return (
    <section className="card">
      <div className="card-head">
        <h2>Changes ({run.changeCount})</h2>
        {run.changeCount > 0 ? (
          <Link to={`/changes${query({ runId: run.id, range: "all" })}`} className="btn btn-small">
            Open on Changes
          </Link>
        ) : null}
      </div>
      {run.changeCount === 0 ? <Empty>No changes since the last scan.</Empty> : <p className="change-summary">{run.changeSummary}.</p>}
      <Banner>{error}</Banner>
      {data && data.items.length > 0 ? <ChangeTable items={data.items} showNetwork={false} /> : null}
      {data && data.total > data.items.length ? (
        <p className="muted small">
          The first {data.items.length} of {data.total}. <Link to={`/changes${query({ runId: run.id, range: "all" })}`}>See them all</Link>.
        </p>
      ) : null}
    </section>
  );
}

const DIFF_PARTS: { key: keyof NonNullable<ScanBaseline["diff"]>["counts"]; one: string; many: string; tone: string }[] = [
  { key: "nodesAdded", one: "node added", many: "nodes added", tone: "added" },
  { key: "nodesRemoved", one: "node removed", many: "nodes removed", tone: "removed" },
  { key: "nodesChanged", one: "node changed", many: "nodes changed", tone: "changed" },
  { key: "edgesAdded", one: "link added", many: "links added", tone: "added" },
  { key: "edgesRemoved", one: "link removed", many: "links removed", tone: "removed" },
  { key: "edgesChanged", one: "link changed", many: "links changed", tone: "changed" },
];

/**
 * In NerdGram (#126): the baselines the syncs after this scan named in NerdGram's
 * history, each with NerdGram's comparison to the one before. Admins only, as every
 * NerdGram view. A sync runs just after the scan, so it looks again for a minute.
 */
function InNerdGram({ run }: { run: ScanRun }) {
  const finished = run.status === "completed";
  const recent = run.finishedAt !== null && Date.now() - Date.parse(run.finishedAt) < 60_000;
  const { data, error } = useLoad(
    () => (finished ? get<{ items: ScanBaseline[] }>(`/scans/${run.id}/nerdgram`) : Promise.resolve(undefined)),
    [run.id, finished],
    finished && recent ? 4000 : undefined,
  );
  if (!finished || (!error && (!data || data.items.length === 0))) return null;
  return (
    <section className="card in-nerdgram">
      <div className="card-head">
        <h2>In NerdGram</h2>
        <span className="muted small">Baselines named in NerdGram's history after this scan</span>
      </div>
      <Banner>{error}</Banner>
      <ul className="baseline-list">
        {(data?.items ?? []).map((item) => {
          const parts = item.diff ? DIFF_PARTS.filter((part) => item.diff!.counts[part.key] > 0) : [];
          return (
            <li key={`${item.consumerId}:${item.path}`} className="baseline-item" data-connection={item.consumerName}>
              <div className="baseline-head">
                <div>
                  <strong>{item.networkName}</strong>
                  {item.combined ? <span className="pill pill-accent">Combined</span> : null}
                  <span className="muted small"> · {item.consumerName}</span>
                  <div className="mono small">{item.path}</div>
                </div>
                <OpenInNerdGram url={item.url} name={item.networkName} />
              </div>
              <p className="small baseline-names">
                Baseline <span className="baseline-name">{item.baseline.name}</span>
                {item.previous ? (
                  <>
                    {" "}
                    compared with <span className="baseline-name">{item.previous.name}</span>
                  </>
                ) : (
                  " · the first NerdPoll named for this diagram"
                )}
              </p>
              {item.error ? <p className="small muted">{item.error}</p> : null}
              {item.diff ? (
                parts.length === 0 ? (
                  <p className="small muted">No nodes or links differ; only text or layout changed.</p>
                ) : (
                  <div className="diff-counts" aria-label={`What changed in ${item.networkName}`}>
                    {parts.map((part) => (
                      <span key={part.key} className={`diff-count diff-${part.tone}`}>
                        <strong>{item.diff!.counts[part.key]}</strong> {item.diff!.counts[part.key] === 1 ? part.one : part.many}
                      </span>
                    ))}
                  </div>
                )
              ) : null}
              {item.diff && item.diff.summary.length > 0 ? (
                <ul className="diff-summary small">
                  {item.diff.summary.map((line, index) => (
                    <li key={index}>{line}</li>
                  ))}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function ScansPage() {
  const paging = usePageState("");
  const { page, pageSize } = paging;
  // In the address, so the dashboard's Needs attention card opens the networks whose last scan failed (#258).
  const [params, setParams] = useSearchParams();
  const networkId = params.get("networkId") ?? "";
  const status = params.get("status") ?? "";
  const choose = (name: string, value: string) => {
    const next = new URLSearchParams(window.location.search);
    if (value) next.set(name, value);
    else next.delete(name);
    next.delete("page");
    setParams(next, { replace: true });
  };
  const filters = { networkId, status: status === "lastfailed" ? "failed" : status, latest: status === "lastfailed" ? "true" : "" };
  const { isAdmin, nodeRole } = useSession();
  const { data, error } = useLoad(
    () => get<{ items: ScanRun[]; total: number; page: number; pageSize: number }>(`/scans${query({ page, pageSize, ...filters })}`),
    [page, pageSize, networkId, status],
    4000,
  );
  useKeepPage(paging, data?.total, [networkId, status]);
  const networks = useLoad(() => get<{ items: Network[] }>("/networks"), []);
  const settings = useLoad(() => get<{ settings: Settings }>("/settings"), []);
  const canScan = isAdmin || (nodeRole !== "standby" && settings.data?.settings.allowUserScans === true);
  return (
    <>
      <PageHead title="Scans" docs="scans" lead="Every scan, on demand or scheduled. Open one for its progress and log." />
      <Banner>{error || networks.error}</Banner>
      <section className="card">
        <div className="toolbar mb">
          <select className="input" aria-label="Network" value={networkId} onChange={(event) => choose("networkId", event.target.value)}>
            <option value="">All networks</option>
            {(networks.data?.items ?? []).map((network) => (
              <option key={network.id} value={network.id}>
                {network.name}
              </option>
            ))}
          </select>
          <select className="input" aria-label="Status" value={status} onChange={(event) => choose("status", event.target.value)}>
            <option value="">Any status</option>
            <option value="running">Running</option>
            <option value="queued">Queued</option>
            <option value="completed">Completed</option>
            <option value="failed">Failed</option>
            <option value="cancelled">Cancelled</option>
            <option value="lastfailed">Failed last time</option>
          </select>
          <ExportLink href={`/api/scans/export.csv${query(filters)}`} title="Every scan the filters match, not only this page" end />
        </div>
        {!data && !error ? <Empty>Loading scans…</Empty> : null}
        {data && data.items.length === 0 ? (
          <Empty>{status ? "No scan matches these filters." : canScan ? "No scans yet. Start one from the Networks page." : "No scans yet. An administrator starts scans from the Networks page."}</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Network</th>
                  <th>Status</th>
                  <th>Progress</th>
                  <th>Devices</th>
                  <th>Changes</th>
                  <th>Started</th>
                  <th>Trigger</th>
                </tr>
              </thead>
              <tbody>
                {(data?.items ?? []).map((run) => (
                  <tr key={run.id}>
                    <td>
                      <Link to={`/scans/${run.id}`}>{run.networkName}</Link>
                      <div className="muted small">Run {run.id}</div>
                    </td>
                    <td>
                      <div className="status-cell">
                        <StatusPill status={run.status} />
                        <ResumedTag resumes={run.resumes} />
                      </div>
                    </td>
                    <td>{run.status === "queued" ? <span className="muted small">Waiting</span> : <Progress run={run} />}</td>
                    <td>
                      {run.devicesFound}
                      {run.devicesNew ? <span className="muted small"> ({run.devicesNew} new)</span> : null}
                    </td>
                    <td className="small">{changeText(run)}</td>
                    <td>
                      <When at={run.startedAt ?? run.createdAt} />
                    </td>
                    <td className="small">{startedBy(run)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data ? (
          <Pager state={paging} total={data.total} label="Scan pages" />
        ) : null}
      </section>
    </>
  );
}

export function ScanDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { isAdmin, nodeRole } = useSession();
  const settings = useLoad(() => get<{ settings: Settings }>("/settings"), []);
  const { data, error, reload } = useLoad(() => get<{ run: ScanRun }>(`/scans/${id}`), [id], 2000);
  const [actionError, setActionError] = useState("");
  const { busy, run: once } = useBusy();
  const canControl = isAdmin || (nodeRole !== "standby" && settings.data?.settings.allowUserScans === true);
  if (error && !data)
    return (
      <MissingPage title="Scan" docs="scan" error={error}>
        NerdPoll keeps the newest scans of each network and deletes older ones. <Link to="/scans">See all scans</Link>
      </MissingPage>
    );
  if (!data) return <Empty>Loading scan…</Empty>;
  const { run } = data;
  const active = run.status === "running" || run.status === "queued";
  const cloud = run.networkKind !== undefined && run.networkKind !== "devices";
  const controller = isController(run.networkKind) ? CONTROLLERS[run.networkKind] : null;
  const left = run.status === "running" ? timeLeft(run.hostsDone, run.hostsTotal, run.startedAt) : null;

  const cancel = async () => {
    setActionError("");
    try {
      await post(`/scans/${run.id}/cancel`);
      await reload();
    } catch (failure) {
      setActionError(errorText(failure));
    }
  };

  // Starts a new run of the same network and opens it. The answer is the new
  // run, or the one already in progress for that network.
  const again = () =>
    once(async () => {
      setActionError("");
      try {
        const result = await post<{ run: ScanRun; alreadyRunning: boolean }>(`/networks/${run.networkId}/scan`);
        navigate(`/scans/${result.run.id}`);
      } catch (failure) {
        setActionError(errorText(failure));
      }
    });

  return (
    <>
      <PageHead title={`Scan of ${run.networkName}`} docs="scan" lead={`Run ${run.id} · ${run.trigger === "schedule" ? "scheduled" : run.trigger === "message" ? `started by a device message (${run.requestedBy}), for that device alone` : `started by ${run.requestedBy}`}`}>
        <StatusPill status={run.status} />
        <ResumedTag resumes={run.resumes} />
        {canControl && active ? (
          <ConfirmButton label="Cancel scan" cancelLabel="Keep scanning" className="btn btn-danger" question={`Cancel this scan of ${run.networkName}? Devices it already found are kept.`} onConfirm={cancel} />
        ) : null}
        {canControl && !active ? (
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void again()}>
            Scan again
          </button>
        ) : null}
      </PageHead>
      <Banner>{actionError || error}</Banner>
      {run.error && run.status === "failed" ? <Banner>{run.error}</Banner> : null}
      <div className="stats">
        <div className="stat">
          <strong>
            {run.hostsDone.toLocaleString()}/{run.hostsTotal.toLocaleString()}
          </strong>
          <span>{controller ? `${controller.scope[0]!.toUpperCase()}${controller.scope.slice(1)}s read` : run.networkKind === "azure" ? "Subscriptions read" : run.networkKind === "gcp" ? "Projects read" : cloud ? "Regions read" : "Addresses probed"}</span>
          {left ? <span className="time-left">{left}</span> : null}
        </div>
        <div className="stat accent">
          <strong>{run.devicesFound}</strong>
          <span>{controller ? "Devices found" : cloud ? "Resources found" : "Devices answered"}</span>
        </div>
        <div className="stat">
          <strong>{run.devicesNew}</strong>
          <span>{cloud && !controller ? "New resources" : "New devices"}</span>
        </div>
        <div className="stat">
          <strong className="small">
            <When at={run.finishedAt ?? run.startedAt ?? run.createdAt} />
          </strong>
          <span>{run.finishedAt ? "Finished" : run.startedAt ? "Started" : "Queued"}</span>
        </div>
      </div>
      {active ? (
        <section className="card">
          <Progress run={run} />
        </section>
      ) : null}
      <RunChanges run={run} />
      {isAdmin ? <InNerdGram run={run} /> : null}
      <section className="card">
        <div className="card-head">
          <h2>Log</h2>
          {active ? <span className="muted small">Updates every 2 seconds</span> : null}
        </div>
        <LogView kind="discovery" id={run.id} running={active} label="Scan log" filename={`nerdpoll-scan-${run.id}.log`} />
      </section>
      <p className="gap-top">
        {run.networkId ? <Link to={`/devices?networkId=${run.networkId}`}>See the devices of {run.networkName}</Link> : <Link to="/devices">See the device inventory</Link>}
      </p>
    </>
  );
}
