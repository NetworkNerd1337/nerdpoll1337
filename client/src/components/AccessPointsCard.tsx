import { useState } from "react";
import { Banner, Dash, Empty, ExportLink, Pager, StatusPill } from "./ui";
import { get } from "../lib/api";
import { usePaged } from "../lib/paging";
import type { AccessPoint } from "../lib/types";
import { useLoad } from "../lib/useLoad";

/** The access points that hold a text in anything the card shows of them. */
export function matchingAccessPoints(items: AccessPoint[], filter: string): AccessPoint[] {
  const text = filter.trim().toLowerCase();
  if (!text) return items;
  return items.filter((item) => [item.name, item.model, item.serial, item.mac, item.ethernetMac, item.ip, item.osVersion, item.location].some((value) => value.toLowerCase().includes(text)));
}

/** The access points a wireless controller manages (#295). NerdPoll does not poll them: the controller says what they are. */
export function AccessPointsCard({ deviceId, count, down }: { deviceId: number; count: number; down: number }) {
  const { data, error } = useLoad(() => get<{ items: AccessPoint[] }>(`/devices/${deviceId}/access-points`), [deviceId, count]);
  const [filter, setFilter] = useState("");
  const items = data ? matchingAccessPoints(data.items, filter) : undefined;
  const pages = usePaged(items, undefined, [filter]);
  return (
    <section className="card" aria-labelledby="device-access-points">
      <div className="card-head">
        <h2 id="device-access-points">Access points ({count})</h2>
        <div className="toolbar">
          <input className="input" type="search" value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Name, model, serial, or address" aria-label="Filter access points" />
          <ExportLink href={`/api/devices/${deviceId}/export.csv?table=accessPoints`} name="Export the access points as CSV" title="Every access point, whatever the filter" small />
        </div>
      </div>
      <p className="muted small">
        {down === 0 ? "" : `${down} of them ${down === 1 ? "is" : "are"} down. `}What this controller said of the access points it manages at its last scan. NerdPoll does not poll them itself.
      </p>
      <Banner>{error}</Banner>
      <div className="table-wrap">
        <table aria-label="Access points">
          <thead>
            <tr>
              <th>Name</th>
              <th>Status</th>
              <th>Model</th>
              <th>Serial</th>
              <th>Address</th>
              <th>MAC address</th>
              <th>Version</th>
              <th>Location</th>
            </tr>
          </thead>
          <tbody>
            {pages.shown.map((item) => (
              <tr key={item.mac}>
                <td>{item.name || <Dash />}</td>
                <td>{item.status ? <StatusPill status={item.status} /> : <Dash />}</td>
                <td>{item.model || <Dash />}</td>
                <td className="mono small">{item.serial || <Dash />}</td>
                <td className="mono">{item.ip || <Dash />}</td>
                <td className="mono small">
                  {item.mac}
                  {item.ethernetMac && item.ethernetMac !== item.mac ? <div className="muted">Ethernet {item.ethernetMac}</div> : null}
                </td>
                <td className="small">{item.osVersion || <Dash />}</td>
                <td className="small">{item.location || <Dash />}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {items?.length === 0 ? <Empty>No access point matches the filter.</Empty> : null}
      </div>
      <Pager state={pages.state} total={pages.total} label="Access point pages" />
    </section>
  );
}
