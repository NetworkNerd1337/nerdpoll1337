import { Link } from "react-router-dom";
import { get, query } from "../lib/api";
import { speed, switchportText } from "../lib/format";
import { sharedIn } from "../lib/filters";
import { useKeepPage, usePageState } from "../lib/paging";
import { useSession } from "../lib/session";
import { VirtualMachineOn } from "./VirtualMachinesCard";
import type { InventoryEndpoint, InventoryInterface, Network, Paged } from "../lib/types";
import { useLoad } from "../lib/useLoad";
import { IdentifiedAs } from "./AiBits";
import { ClearFilters, DeviceFilter, SearchInput, SharedFilters } from "./SharedFilters";
import { Banner, Dash, Empty, ExportLink, Pager, StatusPill, When } from "./ui";

// The Interfaces and Endpoints tabs of Devices (#261): every port, and every host on a port, across the inventory.

export type Update = (changes: Record<string, string | undefined>) => void;
type Props = { params: URLSearchParams; update: Update; networks: Network[] | undefined };

const SHARED = ["networkId", "site"] as const;

/** Column headings that sort, the order kept in the address as `sort` and `dir`. */
export function SortHead<S extends string>({ columns, params, update, newestFirst = [], first = "device" as S }: { /** The column the list is in order of when nothing is chosen. */ first?: S; columns: { key?: S; label: string }[]; params: URLSearchParams; update: Update; newestFirst?: S[] }) {
  const sort = params.get("sort") ?? first;
  const dir = params.get("dir") === "desc" ? "desc" : "asc";
  const sortBy = (key: S) => {
    const next = sort === key ? (dir === "asc" ? "desc" : "asc") : newestFirst.includes(key) ? "desc" : "asc";
    update({ sort: key === first ? undefined : key, dir: next === "desc" ? "desc" : undefined });
  };
  return (
    <thead>
      <tr>
        {columns.map(({ key, label }) =>
          key ? (
            <th key={label} aria-sort={sort === key ? (dir === "asc" ? "ascending" : "descending") : "none"}>
              <button type="button" className="sort" onClick={() => sortBy(key)}>
                {label}
                <span aria-hidden="true">{sort === key ? (dir === "asc" ? "▲" : "▼") : ""}</span>
              </button>
            </th>
          ) : (
            <th key={label}>{label}</th>
          ),
        )}
      </tr>
    </thead>
  );
}

/** A VLAN's number: goes into the address once it is one a switch can have. */
function VlanInput({ value, onChange }: { value: string; onChange: (vlan: string | undefined) => void }) {
  return (
    <input
      key={value}
      className="input vlan-filter"
      type="number"
      min={1}
      max={4094}
      aria-label="VLAN"
      placeholder="Any VLAN"
      defaultValue={value}
      onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
      onBlur={(event) => event.target.value !== value && event.target.validity.valid && onChange(event.target.value || undefined)}
    />
  );
}

export function InterfacesPanel({ params, update, networks }: Props) {
  const paging = usePageState("");
  const { page, pageSize } = paging;
  const shared = sharedIn(params, SHARED);
  const filters = { ...shared, search: params.get("search") ?? "", deviceId: params.get("deviceId") ?? "", status: params.get("status") ?? "", vlan: params.get("vlan") ?? "", sort: params.get("sort") ?? "", dir: params.get("dir") ?? "" };
  const { data, error } = useLoad(() => get<Paged<InventoryInterface>>(`/interfaces${query({ ...filters, page, pageSize })}`), [page, pageSize, ...Object.values(filters)], 15000);
  useKeepPage(paging, data?.total);
  const filtered = Boolean(filters.networkId || filters.site || filters.search || filters.deviceId || filters.status || filters.vlan);
  return (
    <>
      <div className="toolbar filters">
        <SearchInput value={filters.search} label="Search interfaces" placeholder="Name, description, address, MAC, or VRF" onSearch={(search) => update({ search })} />
        <SharedFilters fields={SHARED} values={shared} networks={networks} onChange={update} />
        <DeviceFilter deviceId={filters.deviceId} onChange={(deviceId) => update({ deviceId })} />
        <select className="input" aria-label="State" value={filters.status} onChange={(event) => update({ status: event.target.value })}>
          <option value="">Any state</option>
          <option value="up">Up</option>
          <option value="down">Down</option>
        </select>
        <VlanInput value={filters.vlan} onChange={(vlan) => update({ vlan })} />
        <ClearFilters when={filtered} onClear={() => update({ networkId: undefined, site: undefined, search: undefined, deviceId: undefined, status: undefined, vlan: undefined })} />
        <ExportLink end href={`/api/interfaces/export.csv${query(filters)}`} title="Every interface the filters match, not only this page" />
      </div>
      {filters.vlan ? <p className="muted small">Access ports in VLAN {filters.vlan}, and every trunk that carries it.</p> : null}
      <Banner>{error}</Banner>
      <div className="table-wrap">
        <table className="parts-table" aria-label="Interfaces">
          <SortHead
            params={params}
            update={update}
            columns={[
              { key: "device", label: "Device" },
              { key: "name", label: "Name" },
              { key: "description", label: "Description" },
              { key: "status", label: "State" },
              { key: "speed", label: "Speed" },
              { key: "address", label: "Addresses" },
              { key: "vrf", label: "VRF" },
              { key: "vlan", label: "VLANs" },
              { key: "memberOf", label: "Port-channel" },
            ]}
          />
          <tbody>
            {(data?.items ?? []).map((item) => (
              <tr key={`${item.device.id}/${item.ifIndex}`}>
                <td>
                  <Link to={`/devices/${item.device.id}`}>{item.device.name}</Link>
                </td>
                <td>{item.name}</td>
                <td className="small break-any">{item.alias || (item.descr !== item.name ? item.descr : "") || <Dash />}</td>
                <td>
                  <StatusPill status={item.adminStatus === "down" ? "disabled" : item.operStatus} />
                </td>
                <td className="nowrap-text">{speed(item.speedMbps)}</td>
                <td className="mono small">{[...item.ipv4, ...item.ipv6].map((address) => `${address.address}/${address.prefix}`).join(", ") || <Dash />}</td>
                <td className="small">{item.vrf || <Dash />}</td>
                <td className="small">{item.switchport ? switchportText(item.switchport) : <Dash />}</td>
                <td className="small">{item.memberOf || <Dash />}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!data && !error ? <Empty>Loading interfaces…</Empty> : null}
        {data && data.items.length === 0 ? <Empty>{filtered ? "No interfaces match these filters." : "No interfaces yet. A scan fills this list."}</Empty> : null}
      </div>
      {data ? <Pager state={paging} total={data.total} label="Interface pages" /> : null}
    </>
  );
}

const SEEN: { id: string; label: string; hours: number }[] = [
  { id: "24h", label: "Seen in 24 hours", hours: 24 },
  { id: "7d", label: "Seen in 7 days", hours: 24 * 7 },
  { id: "30d", label: "Seen in 30 days", hours: 24 * 30 },
];

export function EndpointsPanel({ params, update, networks }: Props) {
  const { isAdmin } = useSession();
  const paging = usePageState("");
  const { page, pageSize } = paging;
  const shared = sharedIn(params, SHARED);
  const seen = SEEN.find((item) => item.id === params.get("seen"));
  const kept = { ...shared, search: params.get("search") ?? "", deviceId: params.get("deviceId") ?? "", vlan: params.get("vlan") ?? "", sort: params.get("sort") ?? "", dir: params.get("dir") ?? "" };
  const filters = () => ({ ...kept, seenSince: seen ? new Date(Date.now() - seen.hours * 3600_000).toISOString() : undefined });
  const { data, error } = useLoad(() => get<Paged<InventoryEndpoint>>(`/endpoints${query({ ...filters(), page, pageSize })}`), [page, pageSize, seen?.id, ...Object.values(kept)], 15000);
  useKeepPage(paging, data?.total);
  const filtered = Boolean(kept.networkId || kept.site || kept.search || kept.deviceId || kept.vlan || seen);
  const collected = !networks || networks.some((network) => network.collectEndpoints);
  return (
    <>
      <div className="toolbar filters">
        <SearchInput value={kept.search} label="Search endpoints" placeholder="MAC address, IP address, or port" onSearch={(search) => update({ search })} />
        <SharedFilters fields={SHARED} values={shared} networks={networks} onChange={update} />
        <DeviceFilter deviceId={kept.deviceId} onChange={(deviceId) => update({ deviceId })} />
        <VlanInput value={kept.vlan} onChange={(vlan) => update({ vlan })} />
        <select className="input" aria-label="Last seen" value={seen?.id ?? ""} onChange={(event) => update({ seen: event.target.value })}>
          <option value="">Any time</option>
          {SEEN.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
        <ClearFilters when={filtered} onClear={() => update({ networkId: undefined, site: undefined, search: undefined, deviceId: undefined, vlan: undefined, seen: undefined })} />
        <ExportLink end href={`/api/endpoints/export.csv${query(filters())}`} title="Every endpoint the filters match, not only this page" />
      </div>
      {!collected ? (
        <p className="muted">
          No network collects endpoints, so {data && data.total > 0 ? "these are as they were when one last did" : "there are none here"}.{" "}
          {isAdmin ? (
            <>
              Turn on <strong>Collect endpoints</strong> for a network on <Link to="/networks">Networks</Link>.
            </>
          ) : (
            "An administrator turns it on for a network."
          )}
        </p>
      ) : null}
      <Banner>{error}</Banner>
      {collected || (data && data.total > 0) || filtered ? (
        <div className="table-wrap">
          <table className="parts-table" aria-label="Endpoints">
            <SortHead
              params={params}
              update={update}
              newestFirst={["firstSeen", "lastSeen"]}
              columns={[
                { key: "device", label: "Device" },
                { key: "interface", label: "Port" },
                { key: "vlan", label: "VLAN" },
                { key: "mac", label: "MAC" },
                { key: "ip", label: "IP addresses" },
                { label: "Identified as" },
                { key: "firstSeen", label: "First seen" },
                { key: "lastSeen", label: "Last seen" },
              ]}
            />
            <tbody>
              {(data?.items ?? []).map((item) => (
                <tr key={`${item.device.id}/${item.mac}/${item.vlan}`}>
                  <td>
                    <Link to={`/devices/${item.device.id}`}>{item.device.name}</Link>
                  </td>
                  <td>{item.interface}</td>
                  <td className="mono">{item.vlan || <Dash />}</td>
                  <td className="mono small nowrap-text">{item.mac}</td>
                  <td className="mono small">{item.ips.join(", ") || <Dash />}</td>
                  <td className="small">
                    {item.virtualMachine ? <VirtualMachineOn machine={item.virtualMachine} /> : null}
                    {item.identified ? <IdentifiedAs identified={item.identified} address={item.ips[0]!} /> : item.virtualMachine ? null : <Dash />}
                  </td>
                  <td className="small">
                    <When at={item.firstSeenAt} />
                  </td>
                  <td className="small">
                    <When at={item.lastSeenAt} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!data && !error ? <Empty>Loading endpoints…</Empty> : null}
          {data && data.items.length === 0 ? <Empty>{filtered ? "No endpoints match these filters." : "No endpoints yet. A scan of a network that collects them fills this list."}</Empty> : null}
        </div>
      ) : null}
      {data ? <Pager state={paging} total={data.total} label="Endpoint pages" /> : null}
    </>
  );
}
