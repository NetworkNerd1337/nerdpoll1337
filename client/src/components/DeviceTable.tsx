import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { get, query } from "../lib/api";
import { dateTime } from "../lib/format";
import type { DevicePage, Network } from "../lib/types";
import { useLoad } from "../lib/useLoad";
import { Banner, Empty, Pager, StatusPill, When } from "./ui";

type Sort = "name" | "ip" | "vendor" | "platform" | "model" | "status" | "lastSeen" | "network";

const COLUMNS: { key: Sort; label: string }[] = [
  { key: "name", label: "Device" },
  { key: "ip", label: "Management IP" },
  { key: "status", label: "Status" },
  { key: "vendor", label: "Vendor" },
  { key: "platform", label: "Platform" },
  { key: "model", label: "Model" },
  { key: "network", label: "Network" },
  { key: "lastSeen", label: "Last seen" },
];

/**
 * The paginated discovered-devices table: search, status, vendor, and network
 * filters, sortable columns, and page size. The dashboard and the Devices page share it.
 */
export function DeviceTable({ initialPageSize = 25, showExport = false }: { initialPageSize?: number; showExport?: boolean }) {
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [status, setStatus] = useState("");
  const [vendor, setVendor] = useState("");
  const [networkId, setNetworkId] = useState("");
  const [sort, setSort] = useState<Sort>("name");
  const [dir, setDir] = useState<"asc" | "desc">("asc");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(initialPageSize);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);
  useEffect(() => setPage(1), [debounced, status, vendor, networkId, pageSize]);

  // "stale" is a filter of its own on the server, not a status.
  const filters = { search: debounced, status: status === "stale" ? "" : status, stale: status === "stale" ? "true" : "", vendor, networkId, sort, dir };
  const { data, error, loading } = useLoad(
    () => get<DevicePage>(`/devices${query({ ...filters, page, pageSize })}`),
    [debounced, status, vendor, networkId, sort, dir, page, pageSize],
    15000,
  );
  const networks = useLoad(() => get<{ items: Network[] }>("/networks"), []);

  const sortBy = (key: Sort) => {
    if (sort === key) setDir(dir === "asc" ? "desc" : "asc");
    else {
      setSort(key);
      setDir(key === "lastSeen" ? "desc" : "asc");
    }
  };

  return (
    <div>
      <div className="toolbar mb">
        <input
          className="input grow"
          type="search"
          placeholder="Search name, IP, vendor, platform, model, serial…"
          aria-label="Search devices"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <select className="input" aria-label="Status" value={status} onChange={(event) => setStatus(event.target.value)}>
          <option value="">Any status</option>
          <option value="up">Up</option>
          <option value="reachable">No management access</option>
          <option value="unreachable">Unreachable</option>
          <option value="stale">Stale</option>
        </select>
        <select className="input" aria-label="Vendor" value={vendor} onChange={(event) => setVendor(event.target.value)}>
          <option value="">Any vendor</option>
          {(data?.vendors ?? []).map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <select className="input" aria-label="Network" value={networkId} onChange={(event) => setNetworkId(event.target.value)}>
          <option value="">Any network</option>
          {(networks.data?.items ?? []).map((network) => (
            <option key={network.id} value={network.id}>
              {network.name}
            </option>
          ))}
        </select>
        {showExport ? (
          <a className="btn" href={`/api/devices/export.csv${query(filters)}`} download>
            Export CSV
          </a>
        ) : null}
      </div>
      <Banner>{error}</Banner>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              {COLUMNS.map((column) => (
                <th key={column.key} aria-sort={sort === column.key ? (dir === "asc" ? "ascending" : "descending") : "none"}>
                  <button type="button" className="sort" onClick={() => sortBy(column.key)}>
                    {column.label}
                    <span aria-hidden="true">{sort === column.key ? (dir === "asc" ? "▲" : "▼") : ""}</span>
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(data?.items ?? []).map((device) => (
              <tr key={device.id} className={device.staleSince ? "stale" : undefined}>
                <td>
                  <Link to={`/devices/${device.id}`}>{device.name}</Link>
                  {device.role ? <div className="muted small">{device.role}</div> : null}
                </td>
                <td className="mono">{device.managementIp || "—"}</td>
                <td>
                  <StatusPill status={device.status} />
                  {device.staleSince ? (
                    <span className="pill pill-warn stale-pill" title={`Stale since ${dateTime(device.staleSince)}`}>
                      stale
                    </span>
                  ) : null}
                </td>
                <td>{device.vendor || "—"}</td>
                <td className="break-any">
                  {device.platform || "—"}
                  {device.osVersion ? <div className="muted small">{device.osVersion}</div> : null}
                </td>
                <td className="break-any">{device.model || device.sysObjectName || "—"}</td>
                <td>{device.networkName || "—"}</td>
                <td>
                  <When at={device.lastSeenAt} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!loading && data && data.items.length === 0 ? (
          <Empty>
            {debounced || status || vendor || networkId
              ? "No devices match these filters."
              : "No devices discovered yet. Define a network and run a scan to fill this list."}
          </Empty>
        ) : null}
        {loading && !data ? <Empty>Loading devices…</Empty> : null}
      </div>
      {data ? <Pager page={data.page} pages={data.pages} total={data.total} pageSize={pageSize} onPage={setPage} onPageSize={setPageSize} /> : null}
    </div>
  );
}
