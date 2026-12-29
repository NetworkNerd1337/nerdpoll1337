import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { get, query } from "../lib/api";
import { SHARED_FILTERS, sharedIn } from "../lib/filters";
import { dateTime } from "../lib/format";
import { useKeepPage, usePageState } from "../lib/paging";
import type { DevicePage, Network } from "../lib/types";
import { useLoad } from "../lib/useLoad";
import { ClearFilters, SharedFilters } from "./SharedFilters";
import { Banner, Empty, ExportMenu, Pager, StatusPill, When, Dash } from "./ui";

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

const FIELDS = SHARED_FILTERS.map(({ id }) => id);

/** The filters an address holds, as one text to compare. */
function filtersIn(address: string): string {
  const params = new URLSearchParams(address);
  return JSON.stringify(["search", "status", "credentialId", ...FIELDS].map((name) => (params.get(name) ?? "").trim()));
}

/**
 * The paginated discovered-devices table: search, status, and the shared
 * filters (#262), sortable columns, and page size. The dashboard and the Devices page share it.
 */
export function DeviceTable({ pageKey, showExport = false }: { pageKey?: string; showExport?: boolean }) {
  // On a page of its own the address holds the filters too, so a link such as /devices?search=core1 opens them.
  const inAddress = pageKey !== undefined;
  const [params, setParams] = useSearchParams();
  const initial = (name: string) => (inAddress ? (new URLSearchParams(window.location.search).get(name) ?? "") : "");
  const [search, setSearch] = useState(() => initial("search"));
  const [debounced, setDebounced] = useState(() => initial("search").trim());
  const [status, setStatus] = useState(() => initial("status"));
  // The devices that answered to one credential (#264): opened from Credentials, by an administrator.
  const [credentialId, setCredentialId] = useState(() => initial("credentialId"));
  const [shared, setShared] = useState(() => sharedIn(new URLSearchParams(inAddress ? window.location.search : ""), FIELDS));
  // None until a heading is chosen: a search then lists the device it names exactly first, and everything else goes by name.
  const [chosenSort, setSort] = useState<Sort | null>(null);
  const [dir, setDir] = useState<"asc" | "desc">("asc");
  const paging = usePageState(pageKey);
  const { page, pageSize } = paging;

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);
  // The address and the filters follow each other: a filter chosen here goes into the address, and an address that
  // changes under the page (the menu's Find a device, Back) sets the filters.
  const written = useRef(filtersIn(window.location.search));
  useEffect(() => {
    if (!inAddress) return;
    const next = new URLSearchParams(window.location.search);
    const there = filtersIn(window.location.search);
    if (there !== written.current) {
      written.current = there;
      setSearch(next.get("search") ?? "");
      setDebounced((next.get("search") ?? "").trim());
      setStatus(next.get("status") ?? "");
      setCredentialId(next.get("credentialId") ?? "");
      setShared(sharedIn(next, FIELDS));
      return;
    }
    for (const [name, value] of Object.entries({ search: debounced, status, credentialId, ...shared })) {
      if (value) next.set(name, value);
      else next.delete(name);
    }
    const wanted = filtersIn(next.toString());
    if (wanted === there) return;
    written.current = wanted;
    setParams(next, { replace: true });
  }, [inAddress, debounced, status, credentialId, shared, params, setParams]);

  // "stale", "new", and "hostkey" are filters of their own on the server, not a status.
  const filters = { search: debounced, status: ["stale", "new", "hostkey"].includes(status) ? "" : status, stale: status === "stale" ? "true" : "", newWithinHours: status === "new" ? "24" : "", hostKeyChanged: status === "hostkey" ? "true" : "", credentialId, ...shared, sort: chosenSort ?? "", dir };
  const sort = chosenSort ?? (debounced ? null : "name");
  const { data, error, loading } = useLoad(
    () => get<DevicePage>(`/devices${query({ ...filters, page, pageSize })}`),
    [debounced, status, credentialId, shared, chosenSort, dir, page, pageSize],
    15000,
  );
  useKeepPage(paging, data?.total, [debounced, status, credentialId, shared]);
  const credential = useLoad(() => (credentialId ? get<{ items: { id: number; name: string }[] }>("/credentials") : Promise.resolve(undefined)), [credentialId]);
  const credentialName = credential.data?.items.find((item) => String(item.id) === credentialId)?.name ?? `#${credentialId}`;
  const networks = useLoad(() => get<{ items: Network[] }>("/networks"), []);

  const filtered = Boolean(search || status || credentialId || Object.values(shared).some(Boolean));
  // The Interfaces and Endpoints tabs (#261) filter by network and site, and count with the same.
  const elsewhere = (tab: string) => `/devices${query({ tab, search: debounced, networkId: shared.networkId, site: shared.site })}`;
  const found = debounced ? data?.found : null;

  const sortBy = (key: Sort) => {
    setSort(key);
    if (sort === key) setDir(dir === "asc" ? "desc" : "asc");
    else {
      setDir(key === "lastSeen" ? "desc" : "asc");
    }
  };

  return (
    <div>
      <div className="toolbar filters">
        <input
          className="input grow"
          type="search"
          placeholder="Search name, address, port, description, version, serial…"
          aria-label="Search devices"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <SharedFilters fields={FIELDS} values={shared} networks={networks.data?.items} onChange={(changes) => setShared((now) => ({ ...now, ...Object.fromEntries(Object.entries(changes).map(([key, value]) => [key, value ?? ""])) }))} />
        <select className="input" aria-label="Status" value={status} onChange={(event) => setStatus(event.target.value)}>
          <option value="">Any status</option>
          <option value="up">Up</option>
          <option value="reachable">No management access</option>
          <option value="unreachable">Unreachable</option>
          <option value="stale">Stale</option>
          <option value="new">New in 24 hours</option>
          <option value="hostkey">SSH host key changed</option>
        </select>
        {credentialId ? (
          <span className="pill">
            Credential: {credentialName}
            <button type="button" className="link-button" aria-label="Show the devices of every credential" onClick={() => setCredentialId("")}>
              ✕
            </button>
          </span>
        ) : null}
        <ClearFilters
          when={filtered}
          onClear={() => {
            setSearch("");
            setDebounced("");
            setStatus("");
            setCredentialId("");
            setShared(sharedIn(new URLSearchParams(), FIELDS));
          }}
        />
        {showExport ? (
          <ExportMenu
            end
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
      {found && (found.interfaces > 0 || found.endpoints > 0) ? (
        <p className="small found-elsewhere">
          <span className="muted">Also found: </span>
          {found.interfaces > 0 ? <Link to={elsewhere("interfaces")}>{`${found.interfaces.toLocaleString()} ${found.interfaces === 1 ? "interface" : "interfaces"}`}</Link> : null}
          {found.interfaces > 0 && found.endpoints > 0 ? <span className="muted"> and </span> : null}
          {found.endpoints > 0 ? <Link to={elsewhere("endpoints")}>{`${found.endpoints.toLocaleString()} ${found.endpoints === 1 ? "endpoint" : "endpoints"}`}</Link> : null}
        </p>
      ) : null}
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
                  {device.matched ? (
                    <div className="small device-match">
                      {device.matched.text}
                      {device.matched.more > 0 ? <span className="muted"> and {device.matched.more} more</span> : null}
                    </div>
                  ) : null}
                </td>
                <td className="mono">{device.managementIp || <Dash />}</td>
                <td>
                  <StatusPill status={device.status} />
                  {device.staleSince ? (
                    <span className="pill pill-warn stale-pill" title={`Stale since ${dateTime(device.staleSince)}`}>
                      stale
                    </span>
                  ) : null}
                  {device.hostKeyChangedAt ? (
                    <span className="pill pill-bad stale-pill" title={`It presented another SSH host key since ${dateTime(device.hostKeyChangedAt)}`}>
                      host key changed
                    </span>
                  ) : null}
                </td>
                <td>{device.vendor || <Dash />}</td>
                <td className="break-any">
                  {device.platform || <Dash />}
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
                <td className="break-any">{device.model || device.sysObjectName || <Dash />}</td>
                <td>{device.networkId && device.networkName ? <Link to={`/devices?networkId=${device.networkId}`}>{device.networkName}</Link> : <Dash />}</td>
                <td>
                  <When at={device.lastSeenAt} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!loading && data && data.items.length === 0 ? (
          <Empty>
            {filtered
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
