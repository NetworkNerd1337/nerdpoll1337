import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { get, query } from "../lib/api";
import { dateTime } from "../lib/format";
import { useKeepPage, usePageState } from "../lib/paging";
import type { DevicePage, Network } from "../lib/types";
import { useLoad } from "../lib/useLoad";
import { Banner, Empty, ExportMenu, Pager, StatusPill, When } from "./ui";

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
export function DeviceTable({ pageKey, showExport = false }: { pageKey?: string; showExport?: boolean }) {
  // On a page of its own the address holds the filters too, so a link such as /devices?search=core1 opens them.
  const inAddress = pageKey !== undefined;
  const [, setParams] = useSearchParams();
  const initial = (name: string) => (inAddress ? (new URLSearchParams(window.location.search).get(name) ?? "") : "");
  const [search, setSearch] = useState(() => initial("search"));
  const [debounced, setDebounced] = useState(() => initial("search").trim());
  const [status, setStatus] = useState(() => initial("status"));
  const [vendor, setVendor] = useState(() => initial("vendor"));
  const [networkId, setNetworkId] = useState(() => initial("networkId"));
  const [sort, setSort] = useState<Sort>("name");
  const [dir, setDir] = useState<"asc" | "desc">("asc");
  const paging = usePageState(pageKey);
  const { page, pageSize } = paging;

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);
  useEffect(() => {
    if (!inAddress) return;
    const next = new URLSearchParams(window.location.search);
    for (const [name, value] of Object.entries({ search: debounced, status, vendor, networkId })) {
      if (value) next.set(name, value);
      else next.delete(name);
    }
    if (next.toString() !== new URLSearchParams(window.location.search).toString()) setParams(next, { replace: true });
  }, [inAddress, debounced, status, vendor, networkId, setParams]);

  // "stale" is a filter of its own on the server, not a status.
  const filters = { search: debounced, status: status === "stale" ? "" : status, stale: status === "stale" ? "true" : "", vendor, networkId, sort, dir };
  const { data, error, loading } = useLoad(
    () => get<DevicePage>(`/devices${query({ ...filters, page, pageSize })}`),
    [debounced, status, vendor, networkId, sort, dir, page, pageSize],
    15000,
  );
  useKeepPage(paging, data?.total, [debounced, status, vendor, networkId]);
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
          placeholder="Search name, IP, vendor, platform, model, serial, part serial…"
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
          <ExportMenu
            choices={[
              { label: "Devices", format: "CSV", detail: "One row a device, every page of the list as it is filtered.", href: `/api/devices/export.csv${query(filters)}` },
              { label: "Devices", format: "JSON", detail: "Every field of the same devices, for a script.", href: `/api/devices/export.json${query(filters)}` },
              { label: "Interfaces", format: "CSV", detail: "Every interface of these devices: states, speed, addresses, VRF, and VLANs.", href: `/api/devices/interfaces.csv${query(filters)}` },
              { label: "Endpoints", format: "CSV", detail: "The hosts learned on these devices' access ports, with MAC and IP addresses.", href: `/api/devices/endpoints.csv${query(filters)}` },
            ]}
          />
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
                  {device.osVersion || device.polledVia === "gnmi" ? (
                    <div className="muted small platform-meta">
                      {device.osVersion ? <span>{device.osVersion}</span> : null}
                      {device.polledVia === "gnmi" ? (
                        <span className="pill pill-accent read-by-pill" title="Read by gNMI (OpenConfig)">
                          gNMI
                        </span>
                      ) : null}
                    </div>
                  ) : null}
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
      {data ? <Pager state={paging} total={data.total} label="Device pages" /> : null}
    </div>
  );
}
