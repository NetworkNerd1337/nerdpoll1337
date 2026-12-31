import { useState } from "react";
import { Link } from "react-router-dom";
import { get, query } from "../lib/api";
import { useKeepPage, usePaged, usePageState } from "../lib/paging";
import type { DeviceTunnel, DeviceTunnels, TunnelEnd } from "../lib/types";
import { useLoad } from "../lib/useLoad";
import { Banner, Dash, Empty, ExportLink, Pager } from "./ui";

/**
 * The IPsec tunnels routers and firewalls list (#334): each once, with both of
 * its ends where NerdPoll knows the far one, and what it runs with. On the VPN
 * (IKE) tab, and on a device's page for its own.
 */

const STATE: Record<DeviceTunnel["state"], { label: string; pill: string }> = {
  up: { label: "Up", pill: "pill-ok" },
  down: { label: "Down", pill: "pill-bad" },
  unknown: { label: "Not said", pill: "" },
};

const STATES: { value: string; label: string }[] = [
  { value: "", label: "Any state" },
  { value: "up", label: "Up" },
  { value: "down", label: "Down" },
  { value: "weak", label: "Weak algorithm in use" },
];

function End({ end, address, link = true }: { end: TunnelEnd; address: string; link?: boolean }) {
  const place = [...new Set([end.name, end.interface].filter(Boolean))].join(" · ");
  return (
    <>
      {link ? <Link to={`/devices/${end.deviceId}`}>{end.deviceName}</Link> : null}
      {place ? <div className="mono small">{place}</div> : null}
      <div className="muted small">
        {end.address || address ? <span className="mono">{end.address || address}</span> : link ? null : <Dash />}
        {link && end.networkName ? `${end.address || address ? " · " : ""}${end.networkName}` : ""}
      </div>
    </>
  );
}

/** The algorithms of the IKE SA, and of what protects the traffic. */
function Suite({ tunnel }: { tunnel: DeviceTunnel }) {
  const ike = [tunnel.ike.encryption, tunnel.ike.integrity, tunnel.ike.group].filter(Boolean).join(", ");
  const esp = [tunnel.esp.encryption, tunnel.esp.integrity].filter(Boolean).join(", ");
  if (!ike && !esp && !tunnel.ikeVersion) return <span className="muted small">The device does not say</span>;
  return (
    <div className="small">
      {ike || tunnel.ikeVersion ? <div>{[tunnel.ikeVersion ? `IKEv${tunnel.ikeVersion}` : "IKE", ike].filter(Boolean).join(" ")}</div> : null}
      {esp ? <div>ESP {esp}</div> : null}
      {tunnel.weak.length > 0 && tunnel.state !== "down" ? <span className="pill pill-warn">Weak: {tunnel.weak.join(", ")}</span> : null}
    </div>
  );
}

function TunnelRows({ items, own }: { items: DeviceTunnel[]; own: boolean }) {
  return (
    <div className="table-wrap">
      <table className="crypto-table tunnel-table" aria-label="IPsec tunnels">
        <thead>
          <tr>
            <th>{own ? "Tunnel" : "One end"}</th>
            <th>Other end</th>
            <th>State</th>
            <th>In use</th>
          </tr>
        </thead>
        <tbody>
          {items.map((tunnel) => (
            <tr key={`${tunnel.id} ${tunnel.a.deviceId}`}>
              <td>
                <End end={tunnel.a} address="" link={!own} />
              </td>
              <td>
                {tunnel.b ? (
                  <End end={tunnel.b} address={tunnel.remoteAddress} />
                ) : (
                  <>
                    <span className="mono">{tunnel.remoteAddress}</span>
                    <div className="muted small">Not a device here</div>
                  </>
                )}
              </td>
              <td>
                <span className={`pill ${STATE[tunnel.state].pill}`}>{STATE[tunnel.state].label}</span>
              </td>
              <td>
                <Suite tunnel={tunnel} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A device's own tunnels, on its page. */
export function IpsecTunnelsCard({ deviceId, items }: { deviceId: number; items: DeviceTunnel[] }) {
  const pages = usePaged(items);
  return (
    <section className="card" aria-labelledby="device-ipsec">
      <div className="card-head">
        <h2 id="device-ipsec">IPsec tunnels ({items.length})</h2>
        <ExportLink href={`/api/devices/${deviceId}/export.csv?table=ipsecTunnels`} name="Export the IPsec tunnels as CSV" small />
      </div>
      <p className="muted small">The VPN tunnels this device had at its last scan, and what each runs with, as far as the device says. NerdPoll never reads a key.</p>
      <TunnelRows items={pages.shown} own />
      <Pager state={pages.state} total={pages.total} label="IPsec tunnel pages" />
    </section>
  );
}

/** Every tunnel between devices, on the VPN (IKE) tab. */
export function DeviceTunnelsView({ params, update }: { params: URLSearchParams; update: (changes: Record<string, string | undefined>) => void }) {
  const paging = usePageState("");
  const { page, pageSize } = paging;
  const filters = { networkId: params.get("networkId") ?? "", site: params.get("site") ?? "", deviceId: params.get("deviceId") ?? "", state: params.get("state") ?? "", q: params.get("q") ?? "" };
  const [text, setText] = useState(filters.q);
  const { data, error } = useLoad(() => get<DeviceTunnels>(`/crypto/device-tunnels${query({ page, pageSize, ...filters })}`), [page, pageSize, ...Object.values(filters)], 15000);
  useKeepPage(paging, data?.total);
  return (
    <>
      <div className="toolbar filters">
        <input
          className="input grow"
          type="search"
          placeholder="Device, tunnel, address, or algorithm"
          aria-label="Search device tunnels"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => event.key === "Enter" && update({ q: text.trim() || undefined })}
          onBlur={() => text.trim() !== filters.q && update({ q: text.trim() || undefined })}
        />
        <select className="input" aria-label="Tunnel state" value={filters.state} onChange={(event) => update({ state: event.target.value || undefined })}>
          {STATES.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
              {data && item.value === "weak" ? ` (${data.counts.weak})` : ""}
              {data && item.value === "down" ? ` (${data.counts.down})` : ""}
            </option>
          ))}
        </select>
      </div>
      <p className="muted small crypto-filter-note">
        Each IPsec tunnel a router or a firewall listed at its last scan, once for both of its ends. The far end is the one device, in any network, that has the tunnel&apos;s far
        address. The algorithms are those in use, where a device says them.
      </p>
      <Banner>{error}</Banner>
      {!data ? (
        error ? null : <Empty>Loading the tunnels…</Empty>
      ) : data.items.length === 0 ? (
        <Empty>{filters.state || filters.q || filters.deviceId ? "No tunnel matches the filters." : "No IPsec tunnels yet. Scan a network with routers or firewalls that have site-to-site VPNs."}</Empty>
      ) : (
        <TunnelRows items={data.items} own={false} />
      )}
      {data && data.total > 0 ? <Pager state={paging} total={data.total} label="Device tunnel pages" /> : null}
    </>
  );
}
