import { Fragment, useState } from "react";
import { Link } from "react-router-dom";
import { get, query } from "../lib/api";
import { useKeepPage, usePageState } from "../lib/paging";
import type { CloudTunnel, CloudTunnels, FindingSeverity } from "../lib/types";
import { useLoad } from "../lib/useLoad";
import { EndpointDetail, IkeChip } from "./CryptoBits";
import { SeverityPill } from "./CryptoFindings";
import { Banner, Empty, Pager } from "./ui";

/**
 * VPNs checked from both ends (#136): each cloud IPsec tunnel, what its cloud
 * side asks for in IKE, what the gateway at its peer address takes (from a
 * crypto scan with UDP on), what the two share, and the findings.
 */

const PROVIDERS: Record<string, string> = { aws: "AWS", azure: "Azure", gcp: "GCP" };
const ORDER: FindingSeverity[] = ["critical", "high", "medium", "low"];

export const TUNNEL_STATUSES: { value: string; label: string }[] = [
  { value: "", label: "Any tunnel" },
  { value: "findings", label: "With findings" },
  { value: "matched", label: "Gateway scanned" },
  { value: "not_scanned", label: "Gateway not scanned" },
  { value: "silent", label: "Gateway did not answer IKE" },
];

function worst(tunnel: CloudTunnel): FindingSeverity | null {
  return ORDER.find((severity) => tunnel.findings.some((finding) => finding.severity === severity)) ?? null;
}

function place(gateway: NonNullable<CloudTunnel["gateway"]>): string {
  const host = gateway.address.includes(":") ? `[${gateway.address}]` : gateway.address;
  return `${host}:${gateway.port}/udp`;
}

/** A tunnel's match in a word or two: why nothing is compared, a clean match, or its worst finding and the serious ones by name. */
export function tunnelMatch(tunnel: CloudTunnel): { kind: "warn" | "ok" | "finding"; label: string; severity: FindingSeverity | null } {
  if (tunnel.status === "not_scanned") return { kind: "warn", label: "Gateway not scanned", severity: null };
  if (tunnel.status === "silent") return { kind: "warn", label: "No IKE answer", severity: null };
  const severity = worst(tunnel);
  if (!severity) return { kind: "ok", label: "Strong match", severity: null };
  const serious = tunnel.findings.filter((finding) => finding.rule !== "vpn-no-pq").sort((a, b) => ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity));
  const label = serious.length > 0 ? serious.map((finding) => finding.title.replace(/^VPN: /, "")).join(" · ") : "Classical key exchange only";
  return { kind: "finding", label, severity };
}

/** The tunnel's match as a pill, or the worst finding's severity beside the findings' names. */
export function TunnelMatch({ tunnel }: { tunnel: CloudTunnel }) {
  const match = tunnelMatch(tunnel);
  if (match.kind !== "finding") return <span className={`pill pill-${match.kind}`}>{match.label}</span>;
  return (
    <span className="tunnel-match">
      <SeverityPill severity={match.severity!} />
      <span className="small">{match.label}</span>
    </span>
  );
}

function Chips({ names, empty = "none" }: { names: string[]; empty?: string }) {
  if (names.length === 0) return <span className="muted small">{empty}</span>;
  return (
    <span className="chips tight">
      {names.map((name) => (
        <IkeChip key={name} name={name} />
      ))}
    </span>
  );
}

function Versions({ versions }: { versions: string[] }) {
  if (versions.length === 0) return <span className="muted small">none</span>;
  return (
    <span className="chips tight">
      {versions.map((version) => (
        <span key={version} className={`pill crypto-version ${version === "IKEv1" ? "pill-bad" : "pill-ok"}`}>
          {version}
        </span>
      ))}
    </span>
  );
}

/** The two ends side by side, what they share, and each finding with what was seen. */
function Compare({ tunnel, onEndpoint }: { tunnel: CloudTunnel; onEndpoint: (id: number) => void }) {
  const policy = tunnel.policy;
  return (
    <div className="tunnel-compare">
      <section className="tunnel-side" aria-label={`Cloud side of ${tunnel.interface}`}>
        <h4>
          Cloud side asks for
          {policy.source === "default" ? (
            <span className="pill tunnel-source" title="The tunnel sets nothing, so the provider's documented defaults stand in.">
              {PROVIDERS[tunnel.device.provider] ?? tunnel.device.provider} defaults
            </span>
          ) : (
            <span className="pill pill-accent tunnel-source">Configured</span>
          )}
        </h4>
        <dl className="tunnel-facts">
          <dt>Versions</dt>
          <dd>
            <Versions versions={policy.versions} />
          </dd>
          <dt>Encryption</dt>
          <dd>
            <Chips names={policy.encryption} />
          </dd>
          <dt>Integrity and PRF</dt>
          <dd>
            <Chips names={policy.integrity} empty="any (AEAD)" />
          </dd>
          <dt>Groups</dt>
          <dd>
            <Chips names={[...policy.groups, ...policy.addke]} />
          </dd>
        </dl>
      </section>
      <section className="tunnel-side" aria-label={`Gateway of ${tunnel.interface}`}>
        <h4>Gateway at {tunnel.peerAddress}</h4>
        {tunnel.gateway ? (
          <dl className="tunnel-facts">
            <dt>Endpoint</dt>
            <dd>
              <button type="button" className="link-button mono" onClick={() => onEndpoint(tunnel.gateway!.endpointId)}>
                {place(tunnel.gateway)}
              </button>
              <span className="muted small"> in {tunnel.gateway.networkName}</span>
            </dd>
            <dt>Versions</dt>
            <dd>
              <Versions versions={tunnel.gateway.versions} />
            </dd>
            <dt>Lists</dt>
            <dd className="small">{tunnel.gateway.complete ? "Whole: NerdPoll asked about each transform." : "Partial: only what it chose. Ask about each transform for its whole list."}</dd>
          </dl>
        ) : (
          <p className="muted small">
            No crypto scan has read IKE at this address. Add {tunnel.peerAddress} to a network&apos;s targets, tick <strong>Also probe UDP</strong> in its crypto settings, and run a
            crypto scan of every target address.
          </p>
        )}
        {tunnel.peerDevice ? (
          <p className="small">
            Polled device: <Link to={`/devices/${tunnel.peerDevice.id}`}>{tunnel.peerDevice.name}</Link>
          </p>
        ) : null}
      </section>
      <section className="tunnel-common" aria-label={`In common on ${tunnel.interface}`}>
        <h4>In common</h4>
        {tunnel.common ? (
          <div className="chips tight">
            <span className={`pill crypto-version ${tunnel.common.version === "IKEv1" ? "pill-bad" : "pill-ok"}`}>{tunnel.common.version}</span>
            {[...tunnel.common.encryption, ...tunnel.common.integrity, ...tunnel.common.groups].map((name) => (
              <IkeChip key={name} name={name} />
            ))}
          </div>
        ) : (
          <p className="muted small">{tunnel.status === "matched" ? "No proposal both ends take." : "Nothing to compare until the gateway answers IKE."}</p>
        )}
        <p className="small tunnel-pq">
          Post-quantum (ML-KEM): cloud {tunnel.postQuantum.cloud ? "offers it" : "does not"}, gateway {tunnel.postQuantum.gateway ? "takes it" : "does not"}.
        </p>
        {tunnel.findings.length > 0 ? (
          <ul className="tunnel-findings">
            {tunnel.findings.map((finding) => (
              <li key={finding.rule}>
                <SeverityPill severity={finding.severity} />
                <span>
                  <strong>{finding.title}</strong>
                  <span className="muted small mono"> {finding.rule}</span>
                  <span className="tunnel-finding-detail">{finding.detail}</span>
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </div>
  );
}

/** The Cloud tunnels view: on the VPN (IKE) tab with its filters, or on a device page for one device. */
export function CloudTunnelsView({
  networkId,
  site,
  deviceId,
  status = "",
  q = "",
  update,
  compact = false,
}: {
  networkId?: string;
  site?: string;
  deviceId?: string | number;
  status?: string;
  q?: string;
  update?: (changes: Record<string, string | undefined>) => void;
  compact?: boolean;
}) {
  const paging = usePageState(compact ? "tunnel" : "");
  const { page, pageSize } = paging;
  const [text, setText] = useState(q);
  const [open, setOpen] = useState<string | null>(null);
  const [endpoint, setEndpoint] = useState<number | null>(null);
  const search = { page, pageSize, networkId: networkId || undefined, site: site || undefined, deviceId: deviceId || undefined, status: status || undefined, q: q || undefined };
  const { data, error } = useLoad(() => get<CloudTunnels>(`/crypto/tunnels${query(search)}`), [page, pageSize, networkId, site, deviceId, status, q], 15000);
  useKeepPage(paging, data?.total);
  if (compact && data && data.counts.all === 0) return null;
  const key = (tunnel: CloudTunnel) => `${tunnel.device.id}:${tunnel.interface}`;
  const body = (
    <>
      {!compact && update ? (
        <>
          <div className="toolbar filters">
            <input
              className="input grow"
              type="search"
              placeholder="Cloud gateway, tunnel, or peer address"
              aria-label="Search cloud tunnels"
              value={text}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => event.key === "Enter" && update({ q: text.trim() || undefined })}
              onBlur={() => text.trim() !== q && update({ q: text.trim() || undefined })}
            />
            <select className="input" aria-label="Tunnel match" value={status} onChange={(event) => update({ status: event.target.value || undefined })}>
              {TUNNEL_STATUSES.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                  {data && item.value === "findings" ? ` (${data.counts.findings})` : ""}
                  {data && item.value === "not_scanned" ? ` (${data.counts.notScanned})` : ""}
                </option>
              ))}
            </select>
          </div>
          <p className="muted small crypto-filter-note">
            Each IPsec tunnel a cloud scan read, matched by its peer&apos;s exact address to an IKE endpoint a crypto scan with UDP read, in any network. The cloud side is read
            from the provider, never its key; where a tunnel sets nothing, the provider&apos;s documented defaults stand in.
          </p>
        </>
      ) : null}
      <Banner>{error}</Banner>
      {!data ? (
        error ? null : <Empty>Loading cloud tunnels…</Empty>
      ) : data.items.length === 0 ? (
        <Empty>{status || q ? "No cloud tunnel matches the filters." : "No cloud VPN tunnels yet. Scan an AWS, Azure, or GCP network that has site-to-site VPNs."}</Empty>
      ) : (
        <div className="table-wrap">
          <table className="crypto-table tunnel-table">
            <thead>
              <tr>
                <th>Cloud tunnel</th>
                <th>Peer</th>
                <th>Match</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.items.map((tunnel) => {
                const shown = open === key(tunnel);
                return (
                  <Fragment key={key(tunnel)}>
                    <tr className={shown ? "open" : undefined}>
                      <td>
                        <Link to={`/devices/${tunnel.device.id}`}>{tunnel.device.name}</Link>
                        <div className="mono small">{tunnel.interface}</div>
                        <div className="muted small">
                          {PROVIDERS[tunnel.device.provider] ?? tunnel.device.provider} · {tunnel.networkName}
                          {tunnel.state ? ` · ${tunnel.state}` : ""}
                        </div>
                      </td>
                      <td>
                        <span className="mono">{tunnel.peerAddress}</span>
                        {tunnel.peerDevice ? (
                          <div className="small">
                            <Link to={`/devices/${tunnel.peerDevice.id}`}>{tunnel.peerDevice.name}</Link>
                          </div>
                        ) : tunnel.peerName && tunnel.peerName !== tunnel.peerAddress ? (
                          <div className="muted small">{tunnel.peerName}</div>
                        ) : null}
                      </td>
                      <td>
                        <TunnelMatch tunnel={tunnel} />
                      </td>
                      <td className="actions">
                        <button
                          type="button"
                          className="btn btn-small"
                          aria-expanded={shown}
                          aria-label={`Compare both ends of ${tunnel.interface}`}
                          onClick={() => setOpen(shown ? null : key(tunnel))}
                        >
                          {shown ? "Hide" : "Compare"}
                        </button>
                      </td>
                    </tr>
                    {shown ? (
                      <tr className="tunnel-detail-row">
                        <td colSpan={4}>
                          <Compare tunnel={tunnel} onEndpoint={setEndpoint} />
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {data && data.total > 0 && (!compact || data.total > data.pageSize) ? <Pager state={paging} total={data.total} label="Cloud tunnel pages" /> : null}
      {endpoint !== null ? <EndpointDetail endpointId={endpoint} onClose={() => setEndpoint(null)} /> : null}
    </>
  );
  if (!compact) return body;
  return (
    <section className="card">
      <h2>VPN tunnels, checked from both ends</h2>
      <p className="muted small">What the cloud side of each tunnel asks for in IKE, against what the gateway takes.</p>
      {body}
    </section>
  );
}
