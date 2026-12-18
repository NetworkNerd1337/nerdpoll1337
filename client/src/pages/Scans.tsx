import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Banner, Empty, PageHead, Pager, StatusPill } from "../components/ui";
import { errorText, get, post, query } from "../lib/api";
import { dateTime, relativeTime } from "../lib/format";
import { useSession } from "../lib/session";
import type { Network, ScanRun, Settings } from "../lib/types";
import { useLoad } from "../lib/useLoad";

function Progress({ run }: { run: ScanRun }) {
  const percent = run.hostsTotal ? Math.round((run.hostsDone / run.hostsTotal) * 100) : 0;
  return (
    <div className="row small">
      <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
        <div style={{ width: `${percent}%` }} />
      </div>
      <span className="muted">
        {run.hostsDone}/{run.hostsTotal}
      </span>
    </div>
  );
}

export function ScansPage() {
  const [page, setPage] = useState(1);
  const [networkId, setNetworkId] = useState("");
  const pageSize = 25;
  const { data, error } = useLoad(
    () => get<{ items: ScanRun[]; total: number; page: number; pageSize: number }>(`/scans${query({ page, pageSize, networkId })}`),
    [page, networkId],
    4000,
  );
  const networks = useLoad(() => get<{ items: Network[] }>("/networks"), []);
  return (
    <>
      <PageHead title="Scans" lead="Every scan, on demand or scheduled. Open one for its progress and log.">
        <select className="input" aria-label="Network" value={networkId} onChange={(event) => { setNetworkId(event.target.value); setPage(1); }}>
          <option value="">All networks</option>
          {(networks.data?.items ?? []).map((network) => (
            <option key={network.id} value={network.id}>
              {network.name}
            </option>
          ))}
        </select>
      </PageHead>
      <Banner>{error}</Banner>
      <section className="card">
        {data && data.items.length === 0 ? (
          <Empty>No scans yet. Start one from the Networks page.</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Network</th>
                  <th>Status</th>
                  <th>Progress</th>
                  <th>Devices</th>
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
                      <StatusPill status={run.status} />
                    </td>
                    <td>{run.status === "queued" ? <span className="muted small">Waiting</span> : <Progress run={run} />}</td>
                    <td>
                      {run.devicesFound}
                      {run.devicesNew ? <span className="muted small"> ({run.devicesNew} new)</span> : null}
                    </td>
                    <td title={dateTime(run.startedAt ?? run.createdAt)}>{relativeTime(run.startedAt ?? run.createdAt)}</td>
                    <td className="small">{run.trigger === "schedule" ? "Schedule" : run.requestedBy}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data ? <Pager page={data.page} pages={Math.ceil(data.total / pageSize)} total={data.total} pageSize={pageSize} onPage={setPage} /> : null}
      </section>
    </>
  );
}

export function ScanDetailPage() {
  const { id } = useParams();
  const { isAdmin } = useSession();
  const settings = useLoad(() => get<{ settings: Settings }>("/settings"), []);
  const { data, error, reload } = useLoad(() => get<{ run: ScanRun; log: string }>(`/scans/${id}`), [id], 2000);
  const [actionError, setActionError] = useState("");
  const canControl = isAdmin || settings.data?.settings.allowUserScans === true;
  if (error && !data) return <Banner>{error}</Banner>;
  if (!data) return <p className="muted">Loading…</p>;
  const { run, log } = data;
  const active = run.status === "running" || run.status === "queued";

  const act = async (path: string) => {
    setActionError("");
    try {
      await post(path);
      await reload();
    } catch (failure) {
      setActionError(errorText(failure));
    }
  };

  return (
    <>
      <PageHead title={`Scan of ${run.networkName}`} lead={`Run ${run.id} · ${run.trigger === "schedule" ? "scheduled" : `started by ${run.requestedBy}`}`}>
        <StatusPill status={run.status} />
        {canControl && active ? (
          <button type="button" className="btn btn-danger" onClick={() => void act(`/scans/${run.id}/cancel`)}>
            Cancel scan
          </button>
        ) : null}
        {canControl && !active ? (
          <button type="button" className="btn btn-primary" onClick={() => void act(`/networks/${run.networkId}/scan`)}>
            Scan again
          </button>
        ) : null}
      </PageHead>
      <Banner>{actionError}</Banner>
      {run.error && run.status === "failed" ? <Banner>{run.error}</Banner> : null}
      <div className="stats">
        <div className="stat">
          <strong>
            {run.hostsDone}/{run.hostsTotal}
          </strong>
          <span>Addresses probed</span>
        </div>
        <div className="stat accent">
          <strong>{run.devicesFound}</strong>
          <span>Devices answered</span>
        </div>
        <div className="stat">
          <strong>{run.devicesNew}</strong>
          <span>New devices</span>
        </div>
        <div className="stat">
          <strong className="small">{relativeTime(run.finishedAt ?? run.startedAt ?? run.createdAt)}</strong>
          <span>{run.finishedAt ? "Finished" : run.startedAt ? "Started" : "Queued"}</span>
        </div>
      </div>
      {active ? (
        <section className="card">
          <Progress run={run} />
        </section>
      ) : null}
      <section className="card">
        <div className="card-head">
          <h2>Log</h2>
          {active ? <span className="muted small">Updates every 2 seconds</span> : null}
        </div>
        <pre aria-live="polite">{log || "No output yet."}</pre>
      </section>
      <p className="gap-top">
        <Link to="/devices">See the device inventory</Link>
      </p>
    </>
  );
}
