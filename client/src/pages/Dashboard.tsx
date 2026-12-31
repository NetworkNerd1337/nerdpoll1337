import { Link } from "react-router-dom";
import { DeviceTable } from "../components/DeviceTable";
import { FoldCard } from "../components/FoldCard";
import { NeedsAttention } from "../components/NeedsAttention";
import { Banner, Empty, PageHead, StatusPill, When } from "../components/ui";
import { get, query } from "../lib/api";
import { NOT_SET } from "../lib/filters";
import { useSession } from "../lib/session";
import type { Dashboard } from "../lib/types";
import { useLoad } from "../lib/useLoad";

function Bars({ rows }: { rows: { label: string; count: number; to?: string }[] }) {
  const max = Math.max(1, ...rows.map((row) => row.count));
  if (rows.length === 0) return <Empty>Nothing discovered yet.</Empty>;
  return (
    <div className="bars">
      {rows.map((row) => (
        <div className="bar-row" key={row.label}>
          <span>{row.to ? <Link to={row.to}>{row.label}</Link> : row.label}</span>
          <div className="bar-track" role="img" aria-label={`${row.label}: ${row.count}`}>
            <div className="bar-fill" style={{ width: `${(row.count / max) * 100}%` }} />
          </div>
          <span className="mono">{row.count}</span>
        </div>
      ))}
    </div>
  );
}

/** How many, beside a section's title. */
const count = (total: number | undefined) => (total === undefined ? null : <span className="nav-count">{total.toLocaleString()}</span>);

export function DashboardPage() {
  const { user, isAdmin } = useSession();
  const { data, error } = useLoad(() => get<Dashboard>("/dashboard"), [], 10000);
  const firstRun = data && data.networks === 0;
  // The built-in admin starts as "Built-in Administrator": greet it by user name instead.
  const greetName = user?.builtin && user.firstName === "Built-in" ? user.username : user?.firstName;

  return (
    <>
      <PageHead title="Dashboard" docs="dashboard" lead={`${greetName ? `Hello, ${greetName}. ` : ""}What NerdPoll has discovered, and what it is doing now.`}>
        <Link className="btn" to="/networks">
          Networks
        </Link>
        <Link className="btn btn-primary" to="/scans">
          Scans
        </Link>
      </PageHead>
      <Banner>{error}</Banner>
      {firstRun ? (
        <Banner kind="info">
          {isAdmin ? (
            <>
              Get started: add an SNMP credential on <Link to="/credentials">Credentials</Link>, define a network on{" "}
              <Link to="/networks">Networks</Link>, then run a scan. Choose where NerdPoll sends what it finds under <Link to="/settings">Settings &amp; outputs</Link>.
            </>
          ) : (
            "No networks are defined yet. An administrator sets them up."
          )}
        </Banner>
      ) : null}
      <div className="stats">
        <Link className="stat accent" to="/devices">
          <strong>{data?.devices.total ?? "—"}</strong>
          <span>Devices discovered</span>
        </Link>
        <Link className="stat" to="/devices?status=up">
          <strong>{data?.devices.up ?? "—"}</strong>
          <span>Answering</span>
        </Link>
        <Link className={`stat${data?.devices.reachable ? " warn" : ""}`} to="/devices?status=reachable">
          <strong>{data?.devices.reachable ?? "—"}</strong>
          <span>No management access</span>
        </Link>
        <Link className={`stat${data?.devices.unreachable ? " bad" : ""}`} to="/devices?status=unreachable">
          <strong>{data?.devices.unreachable ?? "—"}</strong>
          <span>Unreachable</span>
        </Link>
        <Link className="stat" to="/devices?status=new">
          <strong>{data?.devices.newLast24h ?? "—"}</strong>
          <span>New in 24 hours</span>
        </Link>
        <Link className="stat" to="/networks">
          <strong>{data ? `${data.networks}` : "—"}</strong>
          <span>Networks ({data?.scheduled ?? 0} scheduled)</span>
        </Link>
        <Link className="stat" to="/scans">
          <strong>{data?.activeScans ?? "—"}</strong>
          <span>Scans running</span>
        </Link>
      </div>

      <NeedsAttention attention={data?.attention} />

      <FoldCard
        id="dashboard-devices"
        fold="dashboard.devices"
        defaultOpen
        title="Discovered devices"
        status={count(data?.devices.total)}
        actions={
          <Link to="/devices" className="btn btn-small">
            Open device inventory
          </Link>
        }
      >
        <DeviceTable />
      </FoldCard>

      <div className="grid-2 gap-top">
        <FoldCard
          id="dashboard-scans"
          fold="dashboard.scans"
          defaultOpen
          title="Recent scans"
          status={data?.activeScans ? <span className="pill pill-accent">{data.activeScans} running</span> : null}
          actions={
            <Link to="/scans" className="btn btn-small">
              All scans
            </Link>
          }
        >
          {!data && !error ? <Empty>Loading scans…</Empty> : null}
          {data && data.recentScans.length === 0 ? <Empty>No scans yet.</Empty> : null}
          <div className="table-wrap" hidden={!data || data.recentScans.length === 0}>
            <table>
              <tbody>
                {(data?.recentScans ?? []).map((run) => (
                  <tr key={run.id}>
                    <td>
                      <Link to={`/scans/${run.id}`}>{run.networkName}</Link>
                      <div className="muted small">{run.trigger === "schedule" ? "Scheduled" : run.trigger === "message" ? `Device message: ${run.requestedBy}` : `By ${run.requestedBy}`}</div>
                    </td>
                    <td>
                      <StatusPill status={run.status} />
                    </td>
                    <td className="small">
                      {run.devicesFound} device{run.devicesFound === 1 ? "" : "s"}
                    </td>
                    <td className="small muted">
                      <When at={run.finishedAt ?? run.startedAt ?? run.createdAt} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </FoldCard>
        <FoldCard id="dashboard-vendors" fold="dashboard.vendors" defaultOpen title="Vendors and platforms">
          <h3>Vendors</h3>
          <Bars rows={(data?.devices.vendors ?? []).map((row) => ({ label: row.vendor, count: row.count, to: `/devices${query({ vendor: row.vendor === "Unknown" ? NOT_SET : row.vendor })}` }))} />
          <h3 className="gap-top">Platforms</h3>
          <Bars rows={(data?.devices.platforms ?? []).map((row) => ({ label: row.platform, count: row.count, to: `/devices${query({ platform: row.platform === "Unknown" ? NOT_SET : row.platform })}` }))} />
        </FoldCard>
      </div>

      <FoldCard
        id="dashboard-outputs"
        fold="dashboard.outputs"
        defaultOpen
        title="Outputs"
        status={count(data ? data.consumers.length + data.feeds.length + data.netbox.length : undefined)}
        actions={
          isAdmin ? (
            <Link to="/settings" className="btn btn-small">
              Manage outputs
            </Link>
          ) : null
        }
      >
        {data && data.consumers.length === 0 && data.feeds.length === 0 && data.netbox.length === 0 ? (
          <p className="muted">
            No output yet.{" "}
            {isAdmin ? (
              <>
                Add a NerdGram connection to draw each network as a diagram, an HTTP feed to send each network&apos;s topology to another app, or a NetBox to keep its inventory, under{" "}
                <Link to="/settings">Settings &amp; outputs</Link>.
              </>
            ) : (
              "An administrator adds NerdGram connections, HTTP feeds, and NetBox connections."
            )}
          </p>
        ) : (
          <ul className="outputs">
            {(data?.consumers ?? []).map((consumer) => (
              <li key={`nerdgram-${consumer.id}`} className="row small">
                <strong>{consumer.name}</strong>
                <span className="pill">NerdGram</span>
                <span className="muted">
                  {consumer.enabled ? "" : "off · "}
                  {consumer.lastSyncAt ? <When at={consumer.lastSyncAt} prefix="synced" /> : "never synced"}
                </span>
                {consumer.lastSyncStatus ? <StatusPill status={consumer.lastSyncStatus} /> : null}
              </li>
            ))}
            {(data?.feeds ?? []).map((feed) => (
              <li key={`feed-${feed.id}`} className="row small">
                <strong>{feed.name}</strong>
                <span className="pill">HTTP feed</span>
                <span className="muted">
                  {feed.enabled ? "" : "off · "}
                  {feed.lastDeliveryAt ? <When at={feed.lastDeliveryAt} prefix="sent" /> : "never sent"}
                </span>
                {feed.lastDeliveryStatus ? <StatusPill status={feed.lastDeliveryStatus} /> : null}
              </li>
            ))}
            {(data?.netbox ?? []).map((connection) => (
              <li key={`netbox-${connection.id}`} className="row small">
                <strong>{connection.name}</strong>
                <span className="pill">NetBox</span>
                <span className="muted">
                  {connection.enabled ? "" : "off · "}
                  {connection.lastSyncAt ? <When at={connection.lastSyncAt} prefix="synced" /> : "never synced"}
                </span>
                {connection.lastSyncStatus ? <StatusPill status={connection.lastSyncStatus} /> : null}
              </li>
            ))}
          </ul>
        )}
      </FoldCard>
    </>
  );
}
