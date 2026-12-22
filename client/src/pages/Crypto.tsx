import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { CertificateCell, EndpointDetail, NegotiatedCell, VersionChips } from "../components/CryptoBits";
import { Banner, ConfirmButton, Empty, Modal, PageHead, Pager, StatusPill, When } from "../components/ui";
import { errorText, get, post, query } from "../lib/api";
import { expiryText, expiryTone, keyText, keyTone, pillClass, place, sanText, signatureText, signatureTone, TLS_VERSIONS, versionLabel } from "../lib/crypto";
import { dateTime } from "../lib/format";
import { useSession } from "../lib/session";
import type { CryptoCertificate, CryptoEndpoint, CryptoScan, CryptoSummary, Network, Paged } from "../lib/types";
import { useLoad } from "../lib/useLoad";

type Tab = "endpoints" | "certificates" | "scans";
const TABS: { id: Tab; label: string }[] = [
  { id: "endpoints", label: "Endpoints" },
  { id: "certificates", label: "Certificates" },
  { id: "scans", label: "Crypto scans" },
];

const DAY = 86_400_000;
const KEY_TYPES = ["RSA", "EC", "Ed25519", "Ed448", "RSA-PSS", "DSA"];

/** "expired", "30", or "90" (days from now, not yet expired) as the API's expiresBefore and expiresAfter. */
function expiry(value: string): { expiresBefore?: string; expiresAfter?: string } {
  if (!value) return {};
  const now = new Date().toISOString();
  if (value === "expired") return { expiresBefore: now };
  return { expiresAfter: now, expiresBefore: new Date(Date.now() + Number(value) * DAY).toISOString() };
}

const FLAG_LABEL: Record<string, Record<string, string>> = {
  postQuantum: { true: "take a post-quantum group", false: "take no post-quantum group" },
  trusted: { true: "verify", false: "do not verify" },
};

/**
 * The crypto inventory (#88): what crypto scans found. The page's state is in
 * the address, so a stat card, the device page, or a bookmark can open it
 * already filtered.
 */
export function CryptoPage() {
  const [params, setParams] = useSearchParams();
  const tab = (TABS.some((item) => item.id === params.get("tab")) ? params.get("tab") : "endpoints") as Tab;
  const networkId = params.get("networkId") ?? "";
  const networks = useLoad(() => get<{ items: Network[] }>("/networks"), []);
  const summary = useLoad(() => get<{ summary: CryptoSummary }>(`/crypto/summary${query({ networkId })}`), [networkId], 5000);
  const s = summary.data?.summary;
  const deviceNetworks = (networks.data?.items ?? []).filter((network) => network.kind === "devices");
  const allowed = deviceNetworks.filter((network) => network.cryptoAllowed);

  /** Change some of the page's state; filters reset the page to 1. */
  const update = (changes: Record<string, string | undefined>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    if (!("page" in changes)) next.delete("page");
    setParams(next, { replace: true });
  };
  /** Open a tab with exactly these filters (a stat card). */
  const show = (target: Tab, filters: Record<string, string> = {}) => {
    const next = new URLSearchParams();
    if (networkId) next.set("networkId", networkId);
    next.set("tab", target);
    for (const [key, value] of Object.entries(filters)) next.set(key, value);
    setParams(next, { replace: true });
  };

  return (
    <>
      <PageHead
        title="Crypto inventory"
        lead="The TLS versions, cipher suites, key exchange, and certificates your network's addresses offer, found by crypto scans. An administrator allows and starts them on Networks."
      >
        <a className="btn btn-small" href="https://github.com/NetworkNerd1337/nerdpoll1337/blob/main/docs/crypto.md" target="_blank" rel="noreferrer">
          How crypto scans work
        </a>
      </PageHead>
      <Banner>{summary.error || networks.error}</Banner>

      <section className="card crypto-overview" aria-label="Overview">
        <div className="card-head">
          <div>
            <h2>Overview</h2>
            <p className="muted small crypto-last-scan">
              {s?.lastScan ? (
                <>
                  Last crypto scan: <StatusPill status={s.lastScan.status} /> {s.lastScan.networkName}, <When at={s.lastScan.finishedAt ?? s.lastScan.startedAt ?? s.lastScan.createdAt} />.{" "}
                  <button type="button" className="link-button" onClick={() => show("scans", { scan: String(s.lastScan!.id) })}>
                    Open its log
                  </button>
                </>
              ) : (
                "No crypto scan has run yet."
              )}
            </p>
          </div>
          <select className="input" aria-label="Network" value={networkId} onChange={(event) => update({ networkId: event.target.value })}>
            <option value="">All networks</option>
            {deviceNetworks.map((network) => (
              <option key={network.id} value={network.id}>
                {network.name}
              </option>
            ))}
          </select>
        </div>
        {!s ? (
          summary.error ? null : <Empty>Loading the overview…</Empty>
        ) : (
          <div className="crypto-stats">
            <StatTile value={s.tlsEndpoints} label="TLS endpoints" detail={`of ${s.endpoints} open port${s.endpoints === 1 ? "" : "s"}`} onClick={() => show("endpoints", { tls: "true" })} />
            <StatTile
              value={s.postQuantum}
              label="Post-quantum key exchange"
              detail={s.tlsEndpoints ? `${Math.round((s.postQuantum / s.tlsEndpoints) * 100)}% of TLS endpoints` : "ML-KEM hybrids"}
              tone={s.postQuantum > 0 ? "pq" : ""}
              meter={s.tlsEndpoints ? s.postQuantum / s.tlsEndpoints : 0}
              onClick={() => show("endpoints", { postQuantum: "true" })}
            />
            <StatTile value={s.tls13} label="Take TLS 1.3" detail="the current version" tone={s.tls13 > 0 ? "ok" : ""} onClick={() => show("endpoints", { tlsVersion: "TLSv1.3" })} />
            <StatTile value={s.legacyTls} label="Take TLS 1.0 or 1.1" detail="deprecated, RFC 8996" tone={s.legacyTls > 0 ? "bad" : ""} onClick={() => show("endpoints", { tlsVersion: "legacy" })} />
            <StatTile value={s.expired} label="Expired certificates" detail={`of ${s.certificates}`} tone={s.expired > 0 ? "bad" : ""} onClick={() => show("certificates", { expires: "expired" })} />
            <StatTile value={s.expiringIn30Days} label="Expire within 30 days" detail="renew soon" tone={s.expiringIn30Days > 0 ? "warn" : ""} onClick={() => show("certificates", { expires: "30" })} />
            <StatTile value={s.selfSigned} label="Self-signed" detail="certificates" onClick={() => show("certificates", { selfSigned: "true" })} />
            <StatTile value={s.untrusted} label="Do not verify" detail="TLS endpoints" tone={s.untrusted > 0 ? "warn" : ""} onClick={() => show("endpoints", { trusted: "false" })} />
          </div>
        )}
      </section>

      {networks.data && allowed.length === 0 && s && s.endpoints === 0 ? (
        <section className="card crypto-start">
          <h2>Start your crypto inventory</h2>
          <ol className="crypto-steps">
            <li>
              <strong>Allow crypto scans.</strong> On <Link to="/networks">Networks</Link>, edit a network and turn on <em>Allow crypto scans</em>. You confirm that you
              are authorized to scan its addresses.
            </li>
            <li>
              <strong>Tell your security team.</strong> A crypto scan is visible on the network by design. Have them allowlist the NerdPoll host rather than turn
              detection off.
            </li>
            <li>
              <strong>Run it.</strong> <em>Crypto scan</em> on the network's row reads the TLS of its discovered devices, or of every target address.
            </li>
          </ol>
        </section>
      ) : null}

      <section className="card">
        <div className="tabs" role="tablist" aria-label="Crypto inventory">
          {TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              id={`crypto-tab-${item.id}`}
              aria-selected={tab === item.id}
              aria-controls={`crypto-panel-${item.id}`}
              className={`tab${tab === item.id ? " active" : ""}`}
              onClick={() => show(item.id)}
            >
              {item.label}
              {item.id === "endpoints" && s ? <span className="tab-count">{s.endpoints}</span> : null}
              {item.id === "certificates" && s ? <span className="tab-count">{s.certificates}</span> : null}
            </button>
          ))}
        </div>
        <div role="tabpanel" id={`crypto-panel-${tab}`} aria-labelledby={`crypto-tab-${tab}`}>
          {tab === "endpoints" ? <EndpointsPanel params={params} update={update} /> : null}
          {tab === "certificates" ? <CertificatesPanel params={params} update={update} /> : null}
          {tab === "scans" ? <ScansPanel params={params} update={update} onChanged={() => void summary.reload()} /> : null}
        </div>
      </section>
    </>
  );
}

function StatTile({
  value,
  label,
  detail,
  tone = "",
  meter,
  onClick,
}: {
  value: number;
  label: string;
  detail: string;
  tone?: "ok" | "warn" | "bad" | "pq" | "";
  meter?: number;
  onClick: () => void;
}) {
  return (
    <button type="button" className={`crypto-stat${tone ? ` tone-${tone}` : ""}`} onClick={onClick} aria-label={`${label}: ${value}. Show them.`}>
      <strong>{value}</strong>
      <span className="crypto-stat-label">{label}</span>
      <span className="crypto-stat-detail">{detail}</span>
      {meter !== undefined ? (
        <span className="meter" aria-hidden="true">
          <span style={{ width: `${Math.round(Math.min(1, Math.max(0, meter)) * 100)}%` }} />
        </span>
      ) : null}
    </button>
  );
}

type PanelProps = { params: URLSearchParams; update: (changes: Record<string, string | undefined>) => void };

function EndpointsPanel({ params, update }: PanelProps) {
  const page = Number(params.get("page") ?? 1) || 1;
  const pageSize = Number(params.get("size") ?? 25) || 25;
  const filters = {
    networkId: params.get("networkId") ?? "",
    tlsVersion: params.get("tlsVersion") ?? "",
    keyType: params.get("keyType") ?? "",
    expires: params.get("expires") ?? "",
    tls: params.get("tls") ?? "",
    postQuantum: params.get("postQuantum") ?? "",
    trusted: params.get("trusted") ?? "",
    address: params.get("address") ?? "",
    deviceId: params.get("deviceId") ?? "",
    q: params.get("q") ?? "",
  };
  const [text, setText] = useState(filters.q);
  const [open, setOpen] = useState<number | null>(null);
  const search = {
    page,
    pageSize,
    networkId: filters.networkId,
    tlsVersion: filters.tlsVersion,
    keyType: filters.keyType,
    ...expiry(filters.expires),
    tls: filters.tls,
    postQuantum: filters.postQuantum,
    trusted: filters.trusted,
    address: filters.address,
    deviceId: filters.deviceId,
    q: filters.q,
  };
  const { data, error } = useLoad(() => get<Paged<CryptoEndpoint>>(`/crypto/endpoints${query(search)}`), [page, pageSize, ...Object.values(filters)], 10000);
  const filtered = Object.entries(filters).some(([key, value]) => key !== "networkId" && value);
  return (
    <>
      <div className="toolbar filters">
        <input
          className="input grow"
          type="search"
          placeholder="Address, service, name, or certificate"
          aria-label="Search endpoints"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => event.key === "Enter" && update({ q: text.trim() })}
          onBlur={() => text.trim() !== filters.q && update({ q: text.trim() })}
        />
        <select className="input" aria-label="TLS version" value={filters.tlsVersion} onChange={(event) => update({ tlsVersion: event.target.value })}>
          <option value="">Any TLS version</option>
          {TLS_VERSIONS.map((version) => (
            <option key={version} value={version}>
              Takes {versionLabel(version)}
            </option>
          ))}
          <option value="legacy">Takes TLS 1.0 or 1.1</option>
        </select>
        <select className="input" aria-label="Key type" value={filters.keyType} onChange={(event) => update({ keyType: event.target.value })}>
          <option value="">Any key</option>
          {KEY_TYPES.map((type) => (
            <option key={type} value={type}>
              {type} key
            </option>
          ))}
        </select>
        <select className="input" aria-label="Certificate expiry" value={filters.expires} onChange={(event) => update({ expires: event.target.value })}>
          <option value="">Any expiry</option>
          <option value="expired">Expired</option>
          <option value="30">Expires within 30 days</option>
          <option value="90">Expires within 90 days</option>
        </select>
        <select className="input" aria-label="TLS or not" value={filters.tls} onChange={(event) => update({ tls: event.target.value })}>
          <option value="">TLS and not</option>
          <option value="true">TLS only</option>
          <option value="false">Not TLS</option>
        </select>
        {filtered ? (
          <button
            type="button"
            className="btn btn-small btn-ghost"
            onClick={() => {
              setText("");
              update({
                tlsVersion: undefined,
                keyType: undefined,
                expires: undefined,
                tls: undefined,
                postQuantum: undefined,
                trusted: undefined,
                address: undefined,
                deviceId: undefined,
                q: undefined,
              });
            }}
          >
            Clear filters
          </button>
        ) : null}
      </div>
      {filters.address || filters.deviceId || filters.postQuantum || filters.trusted ? (
        <p className="muted small crypto-filter-note">
          Showing only endpoints
          {filters.address ? (
            <>
              {" "}
              of <span className="mono">{filters.address}</span>
            </>
          ) : filters.deviceId ? (
            " of one device"
          ) : null}
          {filters.postQuantum ? ` that ${FLAG_LABEL.postQuantum![filters.postQuantum]}` : ""}
          {filters.trusted ? `${filters.postQuantum ? " and" : " that"} ${FLAG_LABEL.trusted![filters.trusted]}` : ""}.
        </p>
      ) : null}
      <Banner>{error}</Banner>
      {!data ? (
        error ? null : <Empty>Loading endpoints…</Empty>
      ) : data.items.length === 0 ? (
        <Empty>{filtered ? "No endpoint matches the filters." : "No endpoints yet. Run a crypto scan from Networks."}</Empty>
      ) : (
        <div className="table-wrap">
          <table className="crypto-table">
            <thead>
              <tr>
                <th>Endpoint</th>
                <th>TLS versions</th>
                <th>A modern client gets</th>
                <th>Certificate and trust</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.items.map((endpoint) => (
                <tr key={endpoint.id} className={endpoint.tls ? undefined : "crypto-row-plain"}>
                  <td>
                    <span className="mono">{place(endpoint.address, endpoint.port)}</span>
                    <div className="small">
                      <span className="muted">{endpoint.service}</span>
                      {endpoint.device ? (
                        <>
                          <span className="muted"> · </span>
                          <Link to={`/devices/${endpoint.device.id}`}>{endpoint.device.name}</Link>
                        </>
                      ) : null}
                    </div>
                  </td>
                  <td>{endpoint.tls ? <VersionChips versions={endpoint.tlsVersions} /> : <span className="muted">—</span>}</td>
                  <td>
                    <NegotiatedCell endpoint={endpoint} />
                  </td>
                  <td>
                    <CertificateCell cert={endpoint.certificate} endpoint={endpoint} />
                  </td>
                  <td className="actions">
                    <button type="button" className="btn btn-small" onClick={() => setOpen(endpoint.id)} aria-label={`Details of ${place(endpoint.address, endpoint.port)}`}>
                      Details
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && data.total > 0 ? (
        <Pager
          page={data.page}
          pages={Math.ceil(data.total / pageSize)}
          total={data.total}
          pageSize={pageSize}
          onPage={(next) => update({ page: String(next) })}
          onPageSize={(size) => update({ size: String(size) })}
        />
      ) : null}
      {open !== null ? <EndpointDetail endpointId={open} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

function CertificatesPanel({ params, update }: PanelProps) {
  const page = Number(params.get("page") ?? 1) || 1;
  const pageSize = Number(params.get("size") ?? 25) || 25;
  const filters = {
    networkId: params.get("networkId") ?? "",
    keyType: params.get("keyType") ?? "",
    expires: params.get("expires") ?? "",
    selfSigned: params.get("selfSigned") ?? "",
    q: params.get("q") ?? "",
  };
  const [text, setText] = useState(filters.q);
  const search = {
    page,
    pageSize,
    networkId: filters.networkId,
    keyType: filters.keyType,
    ...expiry(filters.expires),
    selfSigned: filters.selfSigned,
    q: filters.q,
  };
  const { data, error } = useLoad(() => get<Paged<CryptoCertificate>>(`/crypto/certificates${query(search)}`), [page, pageSize, ...Object.values(filters)], 10000);
  const filtered = Object.entries(filters).some(([key, value]) => key !== "networkId" && value);
  return (
    <>
      <div className="toolbar filters">
        <input
          className="input grow"
          type="search"
          placeholder="Name, issuer, or fingerprint"
          aria-label="Search certificates"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => event.key === "Enter" && update({ q: text.trim() })}
          onBlur={() => text.trim() !== filters.q && update({ q: text.trim() })}
        />
        <select className="input" aria-label="Key type" value={filters.keyType} onChange={(event) => update({ keyType: event.target.value })}>
          <option value="">Any key</option>
          {KEY_TYPES.map((type) => (
            <option key={type} value={type}>
              {type} key
            </option>
          ))}
        </select>
        <select className="input" aria-label="Certificate expiry" value={filters.expires} onChange={(event) => update({ expires: event.target.value })}>
          <option value="">Any expiry</option>
          <option value="expired">Expired</option>
          <option value="30">Expires within 30 days</option>
          <option value="90">Expires within 90 days</option>
        </select>
        <select className="input" aria-label="Self-signed" value={filters.selfSigned} onChange={(event) => update({ selfSigned: event.target.value })}>
          <option value="">Self-signed or not</option>
          <option value="true">Self-signed only</option>
          <option value="false">Signed by a CA</option>
        </select>
        {filtered ? (
          <button
            type="button"
            className="btn btn-small btn-ghost"
            onClick={() => {
              setText("");
              update({ keyType: undefined, expires: undefined, selfSigned: undefined, q: undefined });
            }}
          >
            Clear filters
          </button>
        ) : null}
      </div>
      <Banner>{error}</Banner>
      {!data ? (
        error ? null : <Empty>Loading certificates…</Empty>
      ) : data.items.length === 0 ? (
        <Empty>{filtered ? "No certificate matches the filters." : "No certificates yet. Run a crypto scan from Networks."}</Empty>
      ) : (
        <div className="table-wrap">
          <table className="crypto-table">
            <thead>
              <tr>
                <th>Certificate</th>
                <th>Issuer</th>
                <th>Key and signature</th>
                <th>Expires</th>
                <th>Endpoints</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.items.map((cert) => (
                <tr key={cert.id}>
                  <td>
                    <strong className="crypto-cert-name">{cert.commonName || cert.subject || "(no name)"}</strong>
                    {cert.sans.length ? (
                      <div className="muted small mono">
                        {cert.sans.slice(0, 3).map(sanText).join(", ")}
                        {cert.sans.length > 3 ? ` +${cert.sans.length - 3}` : ""}
                      </div>
                    ) : null}
                    <div className="chips tight">
                      {cert.isCa ? <span className="pill">CA</span> : null}
                      {cert.selfSigned ? <span className="pill">Self-signed</span> : null}
                    </div>
                  </td>
                  <td className="small">{cert.selfSigned ? <span className="muted">Itself</span> : cert.issuerCommonName || cert.issuer}</td>
                  <td>
                    <div className={keyTone(cert) ? "text-bad nowrap" : "nowrap"}>{keyText(cert)}</div>
                    <div className={`small ${signatureTone(cert.signatureAlgorithm) ? "text-bad" : "muted"}`}>{signatureText(cert.signatureAlgorithm)}</div>
                  </td>
                  <td className="nowrap">
                    <span className={pillClass(expiryTone(cert.notAfter))} title={dateTime(cert.notAfter)}>
                      {expiryText(cert.notAfter)}
                    </span>
                  </td>
                  <td>{cert.endpointCount}</td>
                  <td className="actions">
                    <a className="btn btn-small" href={`/api/crypto/certificates/${cert.id}/pem`} download aria-label={`Download ${cert.commonName || "certificate"} as PEM`}>
                      Download
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && data.total > 0 ? (
        <Pager
          page={data.page}
          pages={Math.ceil(data.total / pageSize)}
          total={data.total}
          pageSize={pageSize}
          onPage={(next) => update({ page: String(next) })}
          onPageSize={(size) => update({ size: String(size) })}
        />
      ) : null}
    </>
  );
}

function ScanProgress({ scan }: { scan: CryptoScan }) {
  if (scan.status === "queued") return <span className="muted small">Waiting</span>;
  const percent = scan.hostsTotal ? Math.round((scan.hostsDone / scan.hostsTotal) * 100) : 0;
  return (
    <div className="row small">
      <div className="progress" role="progressbar" aria-label="Crypto scan progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
        <div style={{ width: `${percent}%` }} />
      </div>
      <span className="muted">
        {scan.hostsDone}/{scan.hostsTotal}
      </span>
    </div>
  );
}

function ScansPanel({ params, update, onChanged }: PanelProps & { onChanged: () => void }) {
  const { isAdmin } = useSession();
  const page = Number(params.get("page") ?? 1) || 1;
  const networkId = params.get("networkId") ?? "";
  const open = Number(params.get("scan") ?? 0) || null;
  const [actionError, setActionError] = useState("");
  const { data, error, reload } = useLoad(() => get<Paged<CryptoScan>>(`/crypto/scans${query({ page, pageSize: 25, networkId })}`), [page, networkId], 3000);
  const cancel = async (scan: CryptoScan) => {
    setActionError("");
    try {
      await post(`/crypto/scans/${scan.id}/cancel`);
      await reload();
      onChanged();
    } catch (failure) {
      setActionError(errorText(failure));
    }
  };
  return (
    <>
      <Banner>{error || actionError}</Banner>
      {!data ? (
        error ? null : <Empty>Loading crypto scans…</Empty>
      ) : data.items.length === 0 ? (
        <Empty>No crypto scans yet. {isAdmin ? "Start one with Crypto scan on Networks." : "An administrator starts them from Networks."}</Empty>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Network</th>
                <th>Status</th>
                <th>Progress</th>
                <th>Open ports</th>
                <th>TLS</th>
                <th>Certificates</th>
                <th>Started</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.items.map((scan) => (
                <tr key={scan.id}>
                  <td>
                    <strong>{scan.networkName}</strong>
                    <div className="muted small">
                      Crypto scan {scan.id} · {scan.scope === "devices" ? "discovered devices" : "every target address"}
                    </div>
                  </td>
                  <td>
                    <StatusPill status={scan.status} />
                    {scan.error && scan.status === "failed" ? <div className="small text-bad">{scan.error}</div> : null}
                  </td>
                  <td>
                    <ScanProgress scan={scan} />
                  </td>
                  <td>{scan.openPorts}</td>
                  <td>{scan.tlsEndpoints}</td>
                  <td>{scan.certificates}</td>
                  <td className="small">
                    <When at={scan.startedAt ?? scan.createdAt} />
                    <div className="muted">{scan.requestedBy}</div>
                  </td>
                  <td className="actions">
                    <button type="button" className="btn btn-small" onClick={() => update({ scan: String(scan.id), page: String(page) })}>
                      Log
                    </button>
                    {isAdmin && (scan.status === "running" || scan.status === "queued") ? (
                      <ConfirmButton
                        label="Cancel scan"
                        cancelLabel="Keep scanning"
                        question={`Cancel the crypto scan of ${scan.networkName}? What it found so far is kept.`}
                        onConfirm={() => cancel(scan)}
                      />
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && data.total > 25 ? <Pager page={data.page} pages={Math.ceil(data.total / 25)} total={data.total} pageSize={25} onPage={(next) => update({ page: String(next) })} /> : null}
      {open ? <ScanLog scanId={open} onClose={() => update({ scan: undefined, page: String(page) })} /> : null}
    </>
  );
}

function ScanLog({ scanId, onClose }: { scanId: number; onClose: () => void }) {
  const [poll, setPoll] = useState(true);
  const { data, error } = useLoad(
    async () => {
      const result = await get<{ scan: CryptoScan; log: string }>(`/crypto/scans/${scanId}`);
      if (result.scan.status !== "running" && result.scan.status !== "queued") setPoll(false);
      return result;
    },
    [scanId],
    poll ? 2000 : undefined,
  );
  const scan = data?.scan;
  const lines = useMemo(() => (data?.log ?? "").split("\n").filter(Boolean), [data?.log]);
  return (
    <Modal title={scan ? `Crypto scan ${scan.id} · ${scan.networkName}` : "Crypto scan"} onClose={onClose} wide>
      <Banner>{error}</Banner>
      {scan ? (
        <div className="stack">
          <div className="crypto-scan-facts">
            <StatusPill status={scan.status} />
            <ScanProgress scan={scan} />
            <span className="small">
              <strong>{scan.openPorts}</strong> open ports · <strong>{scan.tlsEndpoints}</strong> TLS · <strong>{scan.certificates}</strong> certificates ·{" "}
              <strong>{scan.connections}</strong> connections
            </span>
          </div>
          {scan.error ? <Banner kind={scan.status === "cancelled" ? "warn" : "error"}>{scan.error}</Banner> : null}
          <p className="muted small">
            {scan.scope === "devices" ? "Discovered devices" : "Every target address"} · {scan.portsPerHost} ports each · started by {scan.requestedBy}{" "}
            {scan.startedAt ? <>on {dateTime(scan.startedAt)}</> : null}
          </p>
          <pre className="log crypto-log" aria-label="Crypto scan log">
            {lines.length ? lines.join("\n") : "No lines yet."}
          </pre>
        </div>
      ) : error ? null : (
        <Empty>Loading the overview…</Empty>
      )}
    </Modal>
  );
}

