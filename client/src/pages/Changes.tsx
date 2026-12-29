import { Link, useSearchParams } from "react-router-dom";
import { CHANGE_GROUPS, ChangeTable } from "../components/ChangeTable";
import { Banner, ExportLink, Empty, PageHead, Pager } from "../components/ui";
import { get, query } from "../lib/api";
import { useKeepPage, usePageState } from "../lib/paging";
import type { ChangeList, Network } from "../lib/types";
import { useLoad } from "../lib/useLoad";

/** The time ranges the page offers. "all" is every change still kept: the device and scan links use it. */
const RANGES = [
  { id: "last", label: "Since the last scan", empty: "No changes since the last scan." },
  { id: "24h", label: "24 hours", empty: "No changes in the last 24 hours." },
  { id: "7d", label: "7 days", empty: "No changes in the last 7 days." },
  { id: "all", label: "All", empty: "No changes in the change history." },
] as const;
type RangeId = (typeof RANGES)[number]["id"];

const HOURS: Partial<Record<RangeId, number>> = { "24h": 24, "7d": 24 * 7 };

/** The API filters for the page's choices. `since` is worked out when the request is made. */
function filters(range: RangeId, networkId: string, group: string, deviceId: string, runId: string) {
  const hours = HOURS[range];
  return {
    latest: range === "last" ? "true" : undefined,
    since: hours ? new Date(Date.now() - hours * 3600_000).toISOString() : undefined,
    networkId,
    deviceId,
    runId,
    kind: CHANGE_GROUPS.find((item) => item.id === group)?.kinds.join(","),
  };
}

export function ChangesPage() {
  const [params, setParams] = useSearchParams();
  const range = (RANGES.find((item) => item.id === params.get("range"))?.id ?? "last") as RangeId;
  const networkId = params.get("networkId") ?? "";
  const group = params.get("kind") ?? "";
  const deviceId = params.get("deviceId") ?? "";
  const runId = params.get("runId") ?? "";
  const paging = usePageState("");
  const { page, pageSize } = paging;

  // A new filter starts again at page 1.
  const choose = (key: string, value: string) => {
    const next = new URLSearchParams(window.location.search);
    if (value) next.set(key, value);
    else next.delete(key);
    next.delete("page");
    setParams(next, { replace: true });
  };

  const { data, error } = useLoad(
    () => get<ChangeList>(`/changes${query({ ...filters(range, networkId, group, deviceId, runId), page, pageSize })}`),
    [range, networkId, group, deviceId, runId, page, pageSize],
  );
  useKeepPage(paging, data?.total);
  const networks = useLoad(() => get<{ items: Network[] }>("/networks"), []);
  const device = useLoad(() => (deviceId ? get<{ device: { name: string } }>(`/devices/${deviceId}`) : Promise.resolve(undefined)), [deviceId]);
  const empty = RANGES.find((item) => item.id === range)!.empty;

  return (
    <>
      <PageHead title="Changes" docs="changes" lead="What scans and checks found had changed: devices, interfaces, links, routing peers, cryptography, and differences from NerdGram's plans." />
      <Banner>{error || networks.error || device.error}</Banner>
      <section className="card">
        <div className="toolbar mb">
          <div className="segmented" role="group" aria-label="Time range">
            {RANGES.map((item) => (
              <button key={item.id} type="button" aria-pressed={range === item.id} onClick={() => choose("range", item.id === "last" ? "" : item.id)}>
                {item.label}
              </button>
            ))}
          </div>
          <select className="input" aria-label="Network" value={networkId} onChange={(event) => choose("networkId", event.target.value)}>
            <option value="">All networks</option>
            {(networks.data?.items ?? []).map((network) => (
              <option key={network.id} value={network.id}>
                {network.name}
              </option>
            ))}
          </select>
          <select className="input" aria-label="Kind" value={group} onChange={(event) => choose("kind", event.target.value)}>
            <option value="">Any kind</option>
            {CHANGE_GROUPS.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
          <ExportLink end href={`/api/changes/export.csv${query(filters(range, networkId, group, deviceId, runId))}`} />
        </div>
        {deviceId || runId ? (
          <p className="row small">
            {deviceId ? (
              <span className="pill">
                Device: {device.data?.device.name ?? `#${deviceId}`}
                <button type="button" className="link-button" aria-label="Show every device" onClick={() => choose("deviceId", "")}>
                  ✕
                </button>
              </span>
            ) : null}
            {runId ? (
              <span className="pill">
                <Link to={`/scans/${runId}`}>Scan run {runId}</Link>
                <button type="button" className="link-button" aria-label="Show every scan" onClick={() => choose("runId", "")}>
                  ✕
                </button>
              </span>
            ) : null}
          </p>
        ) : null}
        {!data && !error ? <Empty>Loading changes…</Empty> : null}
        {data && data.total > 0 ? (
          <p className="change-summary">
            <strong>
              {data.total} {data.total === 1 ? "change" : "changes"}:
            </strong>{" "}
            {data.summary}.
          </p>
        ) : null}
        {data && data.items.length === 0 ? <Empty>{empty}</Empty> : null}
        {data && data.items.length > 0 ? <ChangeTable items={data.items} showDevice={true} /> : null}
        {data ? (
          <Pager state={paging} total={data.total} label="Change pages" />
        ) : null}
      </section>
    </>
  );
}
