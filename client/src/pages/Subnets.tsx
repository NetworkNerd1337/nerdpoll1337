import { useState } from "react";
import { Link } from "react-router-dom";
import { IdentifiedAs } from "../components/AiBits";
import { SortHead, type Update } from "../components/InventoryParts";
import { ClearFilters, SearchInput, SharedFilters } from "../components/SharedFilters";
import { Banner, Dash, Empty, ExportLink, Modal, PageHead, Pager } from "../components/ui";
import { useAddress } from "../lib/address";
import { get, query } from "../lib/api";
import { sharedIn } from "../lib/filters";
import { useKeepPage, usePageState } from "../lib/paging";
import { gapText, unplacedText, usedText } from "../lib/subnets";
import type { DuplicateAddress, Network, Paged, Subnet, SubnetDetail, SubnetDevice, SubnetList, VlanUse } from "../lib/types";
import { useLoad } from "../lib/useLoad";

const SHARED = ["networkId", "site"] as const;
const TABS = [
  { id: "subnets", label: "Subnets" },
  { id: "vlans", label: "VLANs" },
  { id: "duplicates", label: "Duplicate addresses" },
] as const;

type Props = { params: URLSearchParams; update: Update; networks: Network[] | undefined };

/** Subnets, VLANs, and duplicate addresses in use, without a plan (#274), for anyone signed in. */
export function SubnetsPage() {
  const { params, update, open } = useAddress(["networkId", "site", "size"]);
  const asked = params.get("tab");
  const tab = asked === "vlans" || asked === "duplicates" ? asked : "subnets";
  const networks = useLoad(() => get<{ items: Network[] }>("/networks"), []);
  const props = { params, update, networks: networks.data?.items };
  return (
    <>
      <PageHead title="Subnets & VLANs" docs="subnets" lead="What is in use, from what devices report. It needs no plan, and asks no device." />
      <section className="card">
        <div className="tabs" role="tablist" aria-label="Subnets & VLANs">
          {TABS.map((item) => (
            <button key={item.id} type="button" role="tab" id={`subnets-tab-${item.id}`} aria-selected={item.id === tab} aria-controls={`subnets-panel-${item.id}`} className={`tab${item.id === tab ? " active" : ""}`} onClick={() => open(item.id === "subnets" ? undefined : item.id)}>
              {item.label}
            </button>
          ))}
        </div>
        <div role="tabpanel" id={`subnets-panel-${tab}`} aria-labelledby={`subnets-tab-${tab}`}>
          <Banner>{networks.error}</Banner>
          {tab === "subnets" ? <SubnetsPanel {...props} /> : tab === "vlans" ? <VlansPanel {...props} /> : <DuplicatesPanel {...props} />}
        </div>
      </section>
    </>
  );
}

/** A list's filters, page, and answer: the same for each tab. */
function useList<T extends Paged<unknown>>(path: string, params: URLSearchParams, more: Record<string, string> = {}) {
  const paging = usePageState("");
  const shared = sharedIn(params, SHARED);
  const filters: Record<string, string> = { ...shared, search: params.get("search") ?? "", ...more, sort: params.get("sort") ?? "", dir: params.get("dir") ?? "" };
  const { data, error } = useLoad(() => get<T>(`${path}${query({ ...filters, page: paging.page, pageSize: paging.pageSize })}`), [path, paging.page, paging.pageSize, ...Object.values(filters)], 15000);
  useKeepPage(paging, data?.total);
  const filtered = Boolean(filters.networkId || filters.site || filters.search || Object.values(more).some(Boolean));
  return { paging, shared, filters, data, error, filtered };
}

const CLEARED = { networkId: undefined, site: undefined, search: undefined, names: undefined };

function Devices({ devices, most = 3 }: { devices: SubnetDevice[]; most?: number }) {
  if (devices.length === 0) return <Dash />;
  return (
    <ul className="plain-list">
      {devices.slice(0, most).map((device) => (
        <li key={device.id}>
          <Link to={`/devices/${device.id}`}>{device.name}</Link>
          {device.interface ? <span className="small muted"> {device.interface}</span> : null}
        </li>
      ))}
      {devices.length > most ? <li className="small muted">and {devices.length - most} more</li> : null}
    </ul>
  );
}

function SubnetsPanel({ params, update, networks }: Props) {
  const { paging, shared, filters, data, error, filtered } = useList<SubnetList>("/subnets", params);
  const [chosen, setChosen] = useState<Subnet | null>(null);
  const inView = networks?.filter((network) => network.kind === "devices" && (!shared.networkId || String(network.id) === shared.networkId)) ?? [];
  const quiet = inView.filter((network) => !network.collectEndpoints).length;
  const left = unplacedText(data?.unplaced);
  return (
    <>
      <div className="toolbar filters">
        <SearchInput value={filters.search!} label="Search subnets" placeholder="Subnet, address, VRF, device, or VLAN number" onSearch={(search) => update({ search })} />
        <SharedFilters fields={SHARED} values={shared} networks={networks} onChange={update} />
        <ClearFilters when={filtered} onClear={() => update(CLEARED)} />
        <ExportLink end href={`/api/subnets/export.csv${query(filters)}`} title="Every subnet the filters match, not only this page" />
      </div>
      <p className="muted small">
        An address not counted was not seen in use. It can still be taken: a host that was off is not seen.
        {quiet > 0 ? ` ${quiet === inView.length ? (quiet === 1 ? "This network does" : "These networks do") : `${quiet} of these ${inView.length} networks ${quiet === 1 ? "does" : "do"}`} not collect endpoints, so most hosts on switch ports there are not counted.` : ""}
      </p>
      {left ? <p className="muted small">{left}</p> : null}
      <Banner>{error}</Banner>
      <div className="table-wrap">
        <table className="parts-table subnets-table" aria-label="Subnets">
          <SortHead
            params={params}
            update={update}
            first="subnet"
            newestFirst={["used", "share"]}
            columns={[
              { key: "subnet", label: "Subnet" },
              { key: "network", label: "Network" },
              { key: "vrf", label: "VRF" },
              { key: "used", label: "Seen in use" },
              { key: "share", label: "Share" },
              { label: "Gateways" },
              { key: "vlan", label: "VLAN" },
            ]}
          />
          <tbody>
            {(data?.items ?? []).map((item) => (
              <tr key={`${item.networkId} ${item.vrf} ${item.cidr}`}>
                <td>
                  <button type="button" className="link-button mono" aria-haspopup="dialog" onClick={() => setChosen(item)}>
                    {item.cidr}
                  </button>
                  {item.inside ? <div className="small muted">Inside {item.inside}</div> : null}
                </td>
                <td>{item.networkName}</td>
                <td className="small">{item.vrf || <Dash />}</td>
                <td className="nowrap-text">
                  {usedText(item)}
                  <div className="small muted">{`${item.devices.toLocaleString()} ${item.devices === 1 ? "device" : "devices"}, ${item.hosts.toLocaleString()} ${item.hosts === 1 ? "host" : "hosts"}`}</div>
                </td>
                <td className="subnet-share">
                  {item.share === null ? (
                    <Dash />
                  ) : (
                    <>
                      {item.share}%
                      <span className="meter" aria-hidden="true">
                        <span style={{ width: `${item.share}%` }} />
                      </span>
                    </>
                  )}
                </td>
                <td>
                  <Devices devices={item.gateways} />
                </td>
                <td className="mono">{item.vlans.join(", ") || <Dash />}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!data && !error ? <Empty>Loading subnets…</Empty> : null}
        {data && data.items.length === 0 ? <Empty>{filtered ? "No subnets match these filters." : "No subnets yet. A scan that reads interface addresses fills this list."}</Empty> : null}
      </div>
      {data ? <Pager state={paging} total={data.total} label="Subnet pages" /> : null}
      {chosen ? <SubnetDialog subnet={chosen} onClose={() => setChosen(null)} /> : null}
    </>
  );
}

/** Each address of a subnet and what has it, and the ranges nothing was seen in. */
function SubnetDialog({ subnet, onClose }: { subnet: Subnet; onClose: () => void }) {
  const paging = usePageState();
  const { data, error } = useLoad(() => get<SubnetDetail>(`/subnets/addresses${query({ networkId: subnet.networkId, vrf: subnet.vrf, cidr: subnet.cidr, page: paging.page, pageSize: paging.pageSize })}`), [subnet.networkId, subnet.vrf, subnet.cidr, paging.page, paging.pageSize]);
  useKeepPage(paging, data?.total);
  return (
    <Modal title={`Subnet ${subnet.cidr}`} onClose={onClose} wide>
      <p className="muted">
        {subnet.networkName}
        {subnet.vrf ? `, VRF ${subnet.vrf}` : ""}
        {`: ${usedText(subnet)} seen in use.`}
      </p>
      <Banner>{error}</Banner>
      {!data ? (
        error ? null : <Empty>Loading the addresses…</Empty>
      ) : (
        <>
          <div className="table-wrap">
            <table aria-label="Addresses">
              <thead>
                <tr>
                  <th>Address</th>
                  <th>What has it</th>
                  <th>Where</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((item) => (
                  <tr key={item.address}>
                    <td className="mono">{item.address}</td>
                    <td>
                      {item.host ? item.identified ? <IdentifiedAs identified={item.identified} address={item.address} /> : <Link to={`/devices?tab=hosts&q=${encodeURIComponent(item.address)}`}>A host NerdPoll does not poll</Link> : <Devices devices={item.devices} most={10} />}
                      {item.host?.mac ? <div className="mono small muted">{item.host.mac}</div> : null}
                    </td>
                    <td className="small">
                      {item.host?.connectedTo ? (
                        <>
                          <Link to={`/devices/${item.host.connectedTo.deviceId}`}>{item.host.connectedTo.device}</Link> {item.host.connectedTo.interface}
                          {item.host.connectedTo.vlan ? `, VLAN ${item.host.connectedTo.vlan}` : ""}
                        </>
                      ) : (
                        <Dash />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager state={paging} total={data.total} label="Address pages" />
          {data.notSeen !== null ? (
            <section aria-labelledby="subnet-gaps">
              <h3 id="subnet-gaps" className="subnet-gaps-head">Not seen in use</h3>
              {data.notSeen === 0 ? (
                <p className="small">Every address was seen in use.</p>
              ) : (
                <>
                  <p className="small muted">{`${data.notSeen.toLocaleString()} ${data.notSeen === 1 ? "address" : "addresses"}. Check before you give one out: a host that was off is not seen.`}</p>
                  <ul className="subnet-gaps mono small">
                    {data.gaps.map((gap) => (
                      <li key={gap.from}>{gapText(gap)}</li>
                    ))}
                  </ul>
                  {data.moreGaps > 0 ? <p className="small muted">{`And ${data.moreGaps.toLocaleString()} more ${data.moreGaps === 1 ? "range" : "ranges"}.`}</p> : null}
                </>
              )}
            </section>
          ) : null}
        </>
      )}
    </Modal>
  );
}

function VlansPanel({ params, update, networks }: Props) {
  const names = params.get("names") === "several" ? "true" : "";
  const { paging, shared, filters, data, error, filtered } = useList<Paged<VlanUse>>("/vlans", params, { severalNames: names });
  return (
    <>
      <div className="toolbar filters">
        <SearchInput value={filters.search!} label="Search VLANs" placeholder="VLAN number, name, or subnet" onSearch={(search) => update({ search })} />
        <SharedFilters fields={SHARED} values={shared} networks={networks} onChange={update} />
        <select className="input" aria-label="Names" value={names ? "several" : ""} onChange={(event) => update({ names: event.target.value })}>
          <option value="">Any names</option>
          <option value="several">More than one name</option>
        </select>
        <ClearFilters when={filtered} onClear={() => update(CLEARED)} />
        <ExportLink end href={`/api/vlans/export.csv${query(filters)}`} title="Every VLAN the filters match, not only this page" />
      </div>
      <Banner>{error}</Banner>
      <div className="table-wrap">
        <table className="parts-table" aria-label="VLANs">
          <SortHead
            params={params}
            update={update}
            first="vlan"
            newestFirst={["switches", "ports", "hosts"]}
            columns={[
              { key: "vlan", label: "VLAN" },
              { key: "network", label: "Network" },
              { key: "name", label: "Name" },
              { key: "switches", label: "Switches" },
              { key: "ports", label: "Ports" },
              { key: "hosts", label: "Hosts" },
              { label: "Subnets" },
            ]}
          />
          <tbody>
            {(data?.items ?? []).map((item) => {
              const at = query({ networkId: item.networkId, vlan: item.vlan }).slice(1);
              const ports = item.accessPorts + item.trunks;
              return (
                <tr key={`${item.networkId} ${item.vlan}`}>
                  <td className="mono">{item.vlan}</td>
                  <td>{item.networkName}</td>
                  <td>
                    {item.names.length === 0 ? <Dash /> : null}
                    {item.names.length === 1 ? item.names[0]!.name : null}
                    {item.names.length > 1 ? (
                      <>
                        <span className="pill pill-warn">{item.names.length} names</span>
                        <ul className="plain-list small">
                          {item.names.map((entry) => (
                            <li key={entry.name}>
                              {entry.name} <span className="muted">{`on ${entry.switches} ${entry.switches === 1 ? "switch" : "switches"}`}</span>
                            </li>
                          ))}
                        </ul>
                      </>
                    ) : null}
                  </td>
                  <td>{item.switches}</td>
                  <td>
                    {ports > 0 ? <Link to={`/devices?tab=interfaces&${at}`}>{ports}</Link> : 0}
                    <div className="small muted">{`${item.accessPorts} access, ${item.trunks} ${item.trunks === 1 ? "trunk" : "trunks"}`}</div>
                  </td>
                  <td>{item.hosts > 0 ? <Link to={`/devices?tab=endpoints&${at}`}>{item.hosts}</Link> : 0}</td>
                  <td className="mono small">
                    {item.subnets.length === 0 ? <Dash /> : null}
                    {item.subnets.map((cidr) => (
                      <div key={cidr}>
                        <Link to={`/subnets${query({ networkId: item.networkId, search: cidr })}`}>{cidr}</Link>
                      </div>
                    ))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!data && !error ? <Empty>Loading VLANs…</Empty> : null}
        {data && data.items.length === 0 ? <Empty>{filtered ? "No VLANs match these filters." : "No VLANs yet. A scan of a switch fills this list."}</Empty> : null}
      </div>
      {data ? <Pager state={paging} total={data.total} label="VLAN pages" /> : null}
    </>
  );
}

function DuplicatesPanel({ params, update, networks }: Props) {
  const { paging, shared, filters, data, error, filtered } = useList<Paged<DuplicateAddress>>("/duplicate-addresses", params);
  return (
    <>
      <div className="toolbar filters">
        <SearchInput value={filters.search!} label="Search duplicate addresses" placeholder="Address, VRF, device, or interface" onSearch={(search) => update({ search })} />
        <SharedFilters fields={SHARED} values={shared} networks={networks} onChange={update} />
        <ClearFilters when={filtered} onClear={() => update(CLEARED)} />
        <ExportLink end href={`/api/duplicate-addresses/export.csv${query(filters)}`} title="Every address the filters match, not only this page" />
      </div>
      <p className="muted small">An address on an interface of more than one device, in one network and VRF. An anycast address or a shared gateway is one on purpose.</p>
      <Banner>{error}</Banner>
      <div className="table-wrap">
        <table className="parts-table" aria-label="Duplicate addresses">
          <SortHead
            params={params}
            update={update}
            first="address"
            newestFirst={["devices"]}
            columns={[
              { key: "address", label: "Address" },
              { key: "network", label: "Network" },
              { key: "vrf", label: "VRF" },
              { key: "devices", label: "Devices" },
            ]}
          />
          <tbody>
            {(data?.items ?? []).map((item) => (
              <tr key={`${item.networkId} ${item.vrf} ${item.address}`}>
                <td className="mono">{item.address}</td>
                <td>{item.networkName}</td>
                <td className="small">{item.vrf || <Dash />}</td>
                <td>
                  <Devices devices={item.devices} most={10} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!data && !error ? <Empty>Loading duplicate addresses…</Empty> : null}
        {data && data.items.length === 0 ? <Empty>{filtered ? "No duplicate addresses match these filters." : "No duplicate addresses: no two devices of a network and VRF have the same one."}</Empty> : null}
      </div>
      {data ? <Pager state={paging} total={data.total} label="Duplicate address pages" /> : null}
    </>
  );
}
