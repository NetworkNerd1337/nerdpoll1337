import { CloudTunnelsView } from "../components/CloudTunnels";
import { DeviceTunnelsView } from "../components/DeviceTunnels";
import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { FindingsOverview, FindingsPanel, Readiness } from "../components/CryptoFindings";
import { ClearFilters, SharedFilters, SiteLeftOut } from "../components/SharedFilters";
import { CredentialLink } from "../components/CredentialLink";
import { LogView } from "../components/LogView";
import { CertificateCell, CertificateDetail, EndpointDetail, HeldBy, HostKeysCell, IkeCell, IkeVersionChips, NegotiatedCell, SshCell, StartTlsPill, UdpPill, VersionChips, withoutPaging } from "../components/CryptoBits";
import { Banner, ConfirmButton, Dash, DownloadLink, Empty, ExportLink, ExportMenu, Modal, PageHead, Pager, ResumedTag, StatusPill, When } from "../components/ui";
import { errorText, get, post, query } from "../lib/api";
import { expiryText, expiryTone, keyText, keyTone, pillClass, place, sanText, signatureText, signatureTone, tierTitle, v1Text, v1Tone, ALL_VERSIONS, DTLS_VERSIONS, versionLabel } from "../lib/crypto";
import { sharedIn } from "../lib/filters";
import { dateTime, timeLeft } from "../lib/format";
import { useSession } from "../lib/session";
import { useKeepPage, usePageState } from "../lib/paging";
import type { CryptoCertificate, CryptoEndpoint, CryptoScan, CryptoScanChange, CryptoSummary, KnownCrypto, Network, Paged } from "../lib/types";
import { useLoad } from "../lib/useLoad";

type Tab = "findings" | "endpoints" | "ssh" | "ike" | "certificates" | "known" | "scans";
const TABS: { id: Tab; label: string }[] = [
  { id: "findings", label: "Findings" },
  { id: "endpoints", label: "Endpoints" },
  { id: "ssh", label: "SSH" },
  { id: "ike", label: "VPN (IKE)" },
  { id: "certificates", label: "Certificates" },
  { id: "known", label: "From discovery" },
  { id: "scans", label: "Crypto scans" },
];

const HOST_KEY_TYPES: { value: string; label: string }[] = [
  { value: "ssh-ed25519", label: "Ed25519 key" },
  { value: "ecdsa-sha2-nistp256", label: "ECDSA P-256 key" },
  { value: "ecdsa-sha2-nistp384", label: "ECDSA P-384 key" },
  { value: "ecdsa-sha2-nistp521", label: "ECDSA P-521 key" },
  { value: "ssh-rsa", label: "RSA key" },
  { value: "ssh-dss", label: "DSA key" },
];

/** The Protocol filter, as the endpoint list's tls, ssh, starttls, transport, ike, and quic filters. */
const PROTOCOLS: Record<string, { tls?: string; ssh?: string; starttls?: string; transport?: string; ike?: string; quic?: string }> = {
  tls: { tls: "true", transport: "tcp" },
  starttlsAny: { starttls: "any" },
  starttls: { starttls: "upgraded" },
  plain: { starttls: "missing" },
  ssh: { ssh: "true" },
  dtls: { tls: "true", transport: "udp", quic: "false" },
  quic: { quic: "true" },
  ike: { ike: "true" },
  udp: { transport: "udp" },
  other: { tls: "false", ssh: "false", transport: "tcp" },
};
const PROTOCOL_KEYS = { tls: undefined, ssh: undefined, starttls: undefined, transport: undefined, ike: undefined, quic: undefined };
function protocolOf(tls: string, ssh: string, starttls: string, transport: string, ike: string, quic: string): string {
  if (starttls === "any") return "starttlsAny";
  if (starttls === "upgraded") return "starttls";
  if (starttls === "missing") return "plain";
  if (ike === "true") return "ike";
  if (quic === "true") return "quic";
  if (tls === "true" && transport === "udp") return "dtls";
  if (transport === "udp") return "udp";
  if (tls === "true") return "tls";
  if (ssh === "true") return "ssh";
  if (tls === "false" && ssh === "false") return "other";
  return "";
}

const DAY = 86_400_000;
const KEY_TYPES = ["RSA", "EC", "Ed25519", "Ed448", "RSA-PSS", "DSA"];

/** "expired", "30", or "90" (days from now, not yet expired), or "due30" (either: #258) as the API's expiresBefore and expiresAfter. */
function expiry(value: string): { expiresBefore?: string; expiresAfter?: string } {
  if (!value) return {};
  const now = new Date().toISOString();
  if (value === "expired") return { expiresBefore: now };
  if (value.startsWith("due")) return { expiresBefore: new Date(Date.now() + (Number(value.slice(3)) || 0) * DAY).toISOString() };
  return { expiresAfter: now, expiresBefore: new Date(Date.now() + Number(value) * DAY).toISOString() };
}

/** The expiry filter's choices: 30 and 90 days, and any other number in the address (the warning window, when it is set to another). */
function ExpiryOptions({ current }: { current: string }) {
  const days = ["30", "90"];
  if (/^\d+$/.test(current) && !days.includes(current)) days.push(current);
  days.sort((a, b) => Number(a) - Number(b));
  return (
    <>
      {days.map((value) => (
        <option key={value} value={value}>
          Expires within {value} day{value === "1" ? "" : "s"}
        </option>
      ))}
    </>
  );
}

const FLAG_LABEL: Record<string, Record<string, string>> = {
  postQuantum: { true: "take a post-quantum group", false: "take no post-quantum group" },
  trusted: { true: "verify", false: "do not verify" },
};

const SHARED = ["networkId", "site"] as const;

/**
 * The crypto inventory (#88): what crypto scans found. The page's state is in
 * the address, so a stat card, the device page, or a bookmark can open it
 * already filtered.
 */
export function CryptoPage() {
  const [params, setParams] = useSearchParams();
  const tab = (TABS.some((item) => item.id === params.get("tab")) ? params.get("tab") : "findings") as Tab;
  const networkId = params.get("networkId") ?? "";
  const shared = sharedIn(params, SHARED);
  const networks = useLoad(() => get<{ items: Network[] }>("/networks"), []);
  const summary = useLoad(() => get<{ summary: CryptoSummary }>(`/crypto/summary${query(shared)}`), Object.values(shared), 5000);
  const s = summary.data?.summary;
  const deviceNetworks = (networks.data?.items ?? []).filter((network) => network.kind === "devices");
  const allowed = deviceNetworks.filter((network) => network.cryptoAllowed);

  /** Change some of the page's state; filters reset the page to 1. */
  /**
   * Changes start from the address as it is now, not from `params`: React Router renders a new address as a
   * transition, so a handler can run before it does (Clear filters, then Enter in the search box at once).
   */
  const current = () => new URLSearchParams(window.location.search);
  const update = (changes: Record<string, string | undefined>) => {
    const next = current();
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    if (!("page" in changes)) next.delete("page");
    setParams(next, { replace: true });
  };
  /** Open a tab with exactly these filters (a stat card). The network and the page size stay: they are not filters. */
  const show = (target: Tab, filters: Record<string, string> = {}) => {
    const next = new URLSearchParams();
    for (const key of ["networkId", "site", "size"]) {
      const value = current().get(key);
      if (value) next.set(key, value);
    }
    next.set("tab", target);
    for (const [key, value] of Object.entries(filters)) next.set(key, value);
    setParams(next, { replace: true });
  };

  return (
    <>
      <PageHead
        title="Crypto inventory"
        docs="crypto"
        lead="The cryptography your networks' addresses offer, found by crypto scans: TLS (directly and after STARTTLS), SSH, and, over UDP, IKE, DTLS, and QUIC. Versions, cipher suites, key exchange, certificates, and host keys, rated as findings with post-quantum readiness, beside what discovery already knows. An administrator allows and starts crypto scans on Networks."
      />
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
          <div className="toolbar">
            <SharedFilters fields={SHARED} values={shared} networks={deviceNetworks} onChange={update} />
            <ClearFilters when={Boolean(shared.networkId || shared.site)} label="Clear network and site" onClear={() => update({ networkId: undefined, site: undefined })} />
            <ExportMenu
              label="Download CBOM"
              choices={[
                { label: "CycloneDX 1.7", format: "JSON", detail: "The current version, for the network and site chosen here", href: `/api/crypto/cbom${query({ networkIds: networkId, site: shared.site })}` },
                { label: "CycloneDX 1.6", format: "JSON", detail: "The same, for tools that do not read 1.7 yet", href: `/api/crypto/cbom${query({ networkIds: networkId, site: shared.site, specVersion: "1.6" })}` },
              ]}
            />
          </div>
        </div>
        <SiteLeftOut count={s?.withoutDevice} />
        {!s ? (
          summary.error ? null : <Empty>Loading the overview…</Empty>
        ) : s.endpoints === 0 && !s.lastScan ? (
          <CryptoStart networks={networkId ? deviceNetworks.filter((network) => String(network.id) === networkId) : deviceNetworks} loaded={Boolean(networks.data)} />
        ) : (
          <>
          <FindingsOverview counts={s.findings} onShow={(severity) => show("findings", severity ? { severity } : {})} />
          <h3 className="crypto-stats-head" id="crypto-stats-tls">
            TLS
          </h3>
          <div className="crypto-stats" role="group" aria-labelledby="crypto-stats-tls">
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
            <StatTile value={s.legacyTls} label="Take SSL 3.0, TLS 1.0, or 1.1" detail="deprecated, RFC 8996 and 7568" tone={s.legacyTls > 0 ? "bad" : ""} onClick={() => show("endpoints", { tlsVersion: "legacy" })} />
            <StatTile value={s.expired} label="Expired certificates" detail={`of ${s.certificates}`} tone={s.expired > 0 ? "bad" : ""} onClick={() => show("certificates", { expires: "expired" })} />
            <StatTile
              value={s.expiringSoon}
              label={`Expire within ${s.expiringDays} day${s.expiringDays === 1 ? "" : "s"}`}
              detail="renew soon"
              tone={s.expiringSoon > 0 ? "warn" : ""}
              onClick={() => show("certificates", { expires: String(s.expiringDays) })}
            />
            <StatTile value={s.selfSigned} label="Self-signed" detail="certificates" onClick={() => show("certificates", { selfSigned: "true" })} />
            <StatTile value={s.untrusted} label="Do not verify" detail="TLS endpoints" tone={s.untrusted > 0 ? "warn" : ""} onClick={() => show("endpoints", { trusted: "false" })} />
          </div>
          <h3 className="crypto-stats-head" id="crypto-stats-ssh">
            SSH
          </h3>
          <div className="crypto-stats" role="group" aria-labelledby="crypto-stats-ssh">
            <StatTile value={s.sshEndpoints} label="SSH endpoints" detail={`of ${s.endpoints} open port${s.endpoints === 1 ? "" : "s"}`} onClick={() => show("ssh")} />
            <StatTile
              value={s.sshPostQuantum}
              label="Post-quantum key exchange"
              detail={s.sshEndpoints ? `${Math.round((s.sshPostQuantum / s.sshEndpoints) * 100)}% of SSH endpoints` : "ML-KEM and sntrup761 hybrids"}
              tone={s.sshPostQuantum > 0 ? "pq" : ""}
              meter={s.sshEndpoints ? s.sshPostQuantum / s.sshEndpoints : 0}
              onClick={() => show("ssh", { postQuantum: "true" })}
            />
            <StatTile value={s.sshLegacy} label="Offer legacy algorithms" detail="SHA-1, CBC, 3DES, MD5, DSA" tone={s.sshLegacy > 0 ? "bad" : ""} onClick={() => show("ssh", { legacy: "true" })} />
            <StatTile value={s.hostKeys} label="Host keys" detail="distinct, by fingerprint" onClick={() => show("ssh")} />
          </div>
          <h3 className="crypto-stats-head" id="crypto-stats-starttls">
            STARTTLS
          </h3>
          <div className="crypto-stats" role="group" aria-labelledby="crypto-stats-starttls">
            <StatTile
              value={s.starttlsEndpoints}
              label="STARTTLS ports"
              detail="mail, files, chat, directory, database"
              onClick={() => show("endpoints", { starttls: "any" })}
            />
            <StatTile
              value={s.starttlsUpgraded}
              label="Upgrade to TLS"
              detail={s.starttlsEndpoints ? `${Math.round((s.starttlsUpgraded / s.starttlsEndpoints) * 100)}% of STARTTLS ports` : "take STARTTLS"}
              tone={s.starttlsUpgraded > 0 ? "ok" : ""}
              meter={s.starttlsEndpoints ? s.starttlsUpgraded / s.starttlsEndpoints : 0}
              onClick={() => show("endpoints", { starttls: "upgraded" })}
            />
            <StatTile
              value={s.starttlsMissing}
              label="Plain text only"
              detail="no STARTTLS, or it refused"
              tone={s.starttlsMissing > 0 ? "bad" : ""}
              onClick={() => show("endpoints", { starttls: "missing" })}
            />
          </div>
          {s.ikeEndpoints + s.dtlsEndpoints + s.quicEndpoints > 0 || allowed.some((network) => network.cryptoUdp) ? (
            <>
              <h3 className="crypto-stats-head" id="crypto-stats-udp">
                VPN, DTLS, and QUIC <span className="pill pill-udp">UDP</span>
              </h3>
              <div className="crypto-stats" role="group" aria-labelledby="crypto-stats-udp">
                <StatTile value={s.ikeEndpoints} label="IKE endpoints" detail="VPN gateways on UDP 500 and 4500" onClick={() => show("ike")} />
                <StatTile
                  value={s.ikePostQuantum}
                  label="Post-quantum IKE"
                  detail={s.ikeEndpoints ? `${Math.round((s.ikePostQuantum / s.ikeEndpoints) * 100)}% take ML-KEM (RFC 9370)` : "ML-KEM additional key exchange"}
                  tone={s.ikePostQuantum > 0 ? "pq" : ""}
                  meter={s.ikeEndpoints ? s.ikePostQuantum / s.ikeEndpoints : 0}
                  onClick={() => show("ike", { ikePostQuantum: "true" })}
                />
                <StatTile value={s.ikeV1} label="Still take IKEv1" detail="deprecated, RFC 9395" tone={s.ikeV1 > 0 ? "bad" : ""} onClick={() => show("ike", { ikeVersion: "IKEv1" })} />
                <StatTile value={s.dtlsEndpoints} label="DTLS endpoints" detail="TLS over UDP: VPN, RDP, CoAP" onClick={() => show("endpoints", { tls: "true", transport: "udp", quic: "false" })} />
                <StatTile value={s.quicEndpoints} label="QUIC endpoints" detail="HTTP/3, DNS, and SMB over QUIC" onClick={() => show("endpoints", { quic: "true" })} />
              </div>
            </>
          ) : null}
          <Readiness readiness={s.readiness} gateways={s.ikeEndpoints} onShow={show} />
          </>
        )}
      </section>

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
              {item.id === "findings" && s ? <span className="tab-count">{s.findings.critical + s.findings.high + s.findings.medium + s.findings.low}</span> : null}
              {item.id === "endpoints" && s ? <span className="tab-count">{s.endpoints}</span> : null}
              {item.id === "ssh" && s ? <span className="tab-count">{s.sshEndpoints}</span> : null}
              {item.id === "ike" && s ? <span className="tab-count">{s.ikeEndpoints}</span> : null}
              {item.id === "certificates" && s ? <span className="tab-count">{s.certificates}</span> : null}
            </button>
          ))}
        </div>
        <div role="tabpanel" id={`crypto-panel-${tab}`} aria-labelledby={`crypto-tab-${tab}`}>
          {tab === "findings" ? <FindingsPanel params={params} update={update} show={show} /> : null}
          {tab === "endpoints" ? <EndpointsPanel params={params} update={update} /> : null}
          {tab === "ssh" ? <SshPanel params={params} update={update} /> : null}
          {tab === "ike" ? <IkePanel params={params} update={update} /> : null}
          {tab === "certificates" ? <CertificatesPanel params={params} update={update} /> : null}
          {tab === "known" ? <KnownPanel params={params} update={update} /> : null}
          {tab === "scans" ? <ScansPanel params={params} update={update} onChanged={() => void summary.reload()} /> : null}
        </div>
      </section>
    </>
  );
}

/**
 * Before a network's first crypto scan (#101): what to do, in order, and how far along it is, in place of a grid of
 * zeros. `networks` are the networks of devices the overview is for: the one chosen, or every one.
 */
function CryptoStart({ networks, loaded }: { networks: Network[]; loaded: boolean }) {
  const allowed = networks.filter((network) => network.cryptoAllowed);
  const udp = allowed.filter((network) => network.cryptoUdp);
  const names = (list: Network[]) => list.map((network) => network.name).join(", ");
  return (
    <div className="crypto-start" aria-label="Start your crypto inventory" role="group">
      <h3>Start your crypto inventory</h3>
      <p className="muted">No crypto scan has found anything here yet. Findings, certificates, and post-quantum readiness fill in once one runs.</p>
      <ol className="crypto-steps">
        <li className={allowed.length ? "done" : undefined}>
          <strong>Allow crypto scans.</strong>{" "}
          {allowed.length ? (
            <>
              <span className="pill pill-ok">Done</span> Allowed on {names(allowed)}
              {udp.length ? `, with UDP on ${names(udp)}` : ""}.
            </>
          ) : loaded ? (
            <>
              On <Link to="/networks">Networks</Link>, edit a network and turn on <em>Allow crypto scans</em>. You confirm that you are authorized to scan its
              addresses. Turn on UDP too to read VPN gateways (IKE), DTLS, and QUIC.
            </>
          ) : (
            "…"
          )}
        </li>
        <li>
          <strong>Tell your security team.</strong> A crypto scan is visible on the network by design. Have them allowlist the NerdPoll host rather than turn
          detection off.
        </li>
        <li>
          <strong>Run it.</strong> <em>Crypto scan</em> on the network's row on <Link to="/networks">Networks</Link> reads its discovered devices, or every target
          address: TLS directly and after STARTTLS on mail, file, chat, directory, and database ports, and SSH; with UDP allowed, IKE on VPN gateways, DTLS,
          and QUIC too. Or schedule it in the network's settings. Meanwhile, <em>From discovery</em> below shows the SNMP, SSH, and VPN crypto NerdPoll already knows.
        </li>
      </ol>
    </div>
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
  const paging = usePageState("");
  const { page, pageSize } = paging;
  const filters = {
    networkId: params.get("networkId") ?? "",
    site: params.get("site") ?? "",
    tlsVersion: params.get("tlsVersion") ?? "",
    keyType: params.get("keyType") ?? "",
    expires: params.get("expires") ?? "",
    tls: params.get("tls") ?? "",
    ssh: params.get("ssh") ?? "",
    starttls: params.get("starttls") ?? "",
    transport: params.get("transport") ?? "",
    ike: params.get("ike") ?? "",
    quic: params.get("quic") ?? "",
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
    site: filters.site,
    tlsVersion: filters.tlsVersion,
    keyType: filters.keyType,
    ...expiry(filters.expires),
    tls: filters.tls,
    ssh: filters.ssh,
    starttls: filters.starttls,
    transport: filters.transport,
    ike: filters.ike,
    quic: filters.quic,
    postQuantum: filters.postQuantum,
    trusted: filters.trusted,
    address: filters.address,
    deviceId: filters.deviceId,
    q: filters.q,
  };
  const { data, error } = useLoad(() => get<Paged<CryptoEndpoint>>(`/crypto/endpoints${query(search)}`), [page, pageSize, ...Object.values(filters)], 10000);
  useKeepPage(paging, data?.total);
  const filtered = Object.entries(filters).some(([key, value]) => key !== "networkId" && key !== "site" && value);
  return (
    <>
      <div className="toolbar filters">
        <input
          className="input grow"
          type="search"
          placeholder="Address, service, name, certificate, or SSH software"
          aria-label="Search endpoints"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => event.key === "Enter" && update({ q: text.trim() })}
          onBlur={() => text.trim() !== filters.q && update({ q: text.trim() })}
        />
        <select className="input" aria-label="TLS version" value={filters.tlsVersion} onChange={(event) => update({ tlsVersion: event.target.value })}>
          <option value="">Any TLS version</option>
          {ALL_VERSIONS.map((version) => (
            <option key={version} value={version}>
              Takes {versionLabel(version)}
            </option>
          ))}
          {DTLS_VERSIONS.map((version) => (
            <option key={version} value={version}>
              Takes {versionLabel(version)}
            </option>
          ))}
          <option value="legacy">Takes SSL 3.0, TLS 1.0 or 1.1, or DTLS 1.0</option>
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
          <ExpiryOptions current={filters.expires} />
        </select>
        <select
          className="input"
          aria-label="Protocol"
          value={protocolOf(filters.tls, filters.ssh, filters.starttls, filters.transport, filters.ike, filters.quic)}
          onChange={(event) => update({ ...PROTOCOL_KEYS, ...PROTOCOLS[event.target.value] })}
        >
          <option value="">Any protocol</option>
          <option value="tls">TLS</option>
          <option value="starttlsAny">Any STARTTLS port</option>
          <option value="starttls">TLS after STARTTLS</option>
          <option value="plain">Plain text, no STARTTLS</option>
          <option value="ssh">SSH</option>
          <option value="udp">Any UDP port</option>
          <option value="ike">IKE (VPN, UDP)</option>
          <option value="dtls">DTLS (UDP)</option>
          <option value="quic">QUIC (UDP)</option>
          <option value="other">Neither</option>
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
                ssh: undefined,
                starttls: undefined,
                transport: undefined,
                ike: undefined,
                quic: undefined,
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
        <ExportLink end href={`/api/crypto/endpoints.csv${query(withoutPaging(search))}`} title="Every endpoint the filters match, not only this page" />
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
                <th>Versions</th>
                <th>A modern client gets</th>
                <th>Certificate or host keys</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.items.map((endpoint) => (
                <tr key={endpoint.id} className={endpoint.tls || endpoint.ssh || endpoint.starttls || endpoint.ike || endpoint.quic ? undefined : "crypto-row-plain"}>
                  <td>
                    <span className="mono">{place(endpoint.address, endpoint.port, endpoint.transport)}</span>
                    {endpoint.starttls ? (
                      <div className="crypto-endpoint-tag">
                        <StartTlsPill endpoint={endpoint} />
                      </div>
                    ) : null}
                    {endpoint.transport === "udp" ? (
                      <div className="crypto-endpoint-tag">
                        <UdpPill endpoint={endpoint} />
                      </div>
                    ) : null}
                    <EndpointWhere endpoint={endpoint} allNetworks={!filters.networkId} />
                  </td>
                  <td>
                    {endpoint.ike ? <IkeVersionChips ike={endpoint.ike} /> : endpoint.tls ? <VersionChips versions={endpoint.tlsVersions} /> : <Dash />}
                  </td>
                  <td>
                    <NegotiatedCell endpoint={endpoint} />
                  </td>
                  <td>
                    {endpoint.ike ? (
                      <span className="muted small">None before IKE_AUTH, which NerdPoll never sends</span>
                    ) : endpoint.ssh ? (
                      <HostKeysCell endpoint={endpoint} />
                    ) : (
                      <CertificateCell cert={endpoint.certificate} endpoint={endpoint} />
                    )}
                  </td>
                  <td className="actions">
                    <button type="button" className="btn btn-small" onClick={() => setOpen(endpoint.id)} aria-label={`Details of ${place(endpoint.address, endpoint.port, endpoint.transport)}`}>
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
        <Pager state={paging} total={data.total} label="Endpoint pages" />
      ) : null}
      {open !== null ? <EndpointDetail endpointId={open} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

/**
 * What an endpoint is and whose: its service, its device, and, when the page shows every network, the network
 * whose crypto scan found it, so an address two networks scan does not look listed twice (#101).
 */
function EndpointWhere({ endpoint, allNetworks }: { endpoint: CryptoEndpoint; allNetworks: boolean }) {
  return (
    <div className="small">
      <span className="muted">{endpoint.service}</span>
      {endpoint.device || endpoint.heldBy.length > 0 ? (
        <>
          <span className="muted"> · </span>
          <HeldBy device={endpoint.device} heldBy={endpoint.heldBy} />
        </>
      ) : null}
      {allNetworks && endpoint.networkName ? <div className="muted crypto-row-network">{endpoint.networkName}</div> : null}
    </div>
  );
}

/** SSH servers a crypto scan read (#89): software, key exchange, legacy algorithms, and host keys. */
function SshPanel({ params, update }: PanelProps) {
  const paging = usePageState("");
  const { page, pageSize } = paging;
  const filters = {
    networkId: params.get("networkId") ?? "",
    site: params.get("site") ?? "",
    postQuantum: params.get("postQuantum") ?? "",
    legacy: params.get("legacy") ?? "",
    hostKeyType: params.get("hostKeyType") ?? "",
    algorithm: params.get("algorithm") ?? "",
    deviceId: params.get("deviceId") ?? "",
    q: params.get("q") ?? "",
  };
  const [text, setText] = useState(filters.q);
  const [open, setOpen] = useState<number | null>(null);
  const search = { page, pageSize, ...filters };
  const { data, error } = useLoad(() => get<Paged<CryptoEndpoint>>(`/crypto/ssh${query(search)}`), [page, pageSize, ...Object.values(filters)], 10000);
  useKeepPage(paging, data?.total);
  const filtered = Object.entries(filters).some(([key, value]) => key !== "networkId" && key !== "site" && value);
  return (
    <>
      <div className="toolbar filters">
        <input
          className="input grow"
          type="search"
          placeholder="Address, name, or SSH software"
          aria-label="Search SSH endpoints"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => event.key === "Enter" && update({ q: text.trim() })}
          onBlur={() => text.trim() !== filters.q && update({ q: text.trim() })}
        />
        <select className="input" aria-label="Key exchange" value={filters.postQuantum} onChange={(event) => update({ postQuantum: event.target.value })}>
          <option value="">Any key exchange</option>
          <option value="true">Offers post-quantum</option>
          <option value="false">Classical only</option>
        </select>
        <select className="input" aria-label="Legacy algorithms" value={filters.legacy} onChange={(event) => update({ legacy: event.target.value })}>
          <option value="">Legacy or not</option>
          <option value="true">Offers legacy algorithms</option>
          <option value="false">No legacy algorithms</option>
        </select>
        <select className="input" aria-label="Host key type" value={filters.hostKeyType} onChange={(event) => update({ hostKeyType: event.target.value })}>
          <option value="">Any host key</option>
          {HOST_KEY_TYPES.map((type) => (
            <option key={type.value} value={type.value}>
              {type.label}
            </option>
          ))}
        </select>
        {filtered ? (
          <button
            type="button"
            className="btn btn-small btn-ghost"
            onClick={() => {
              setText("");
              update({ postQuantum: undefined, legacy: undefined, hostKeyType: undefined, algorithm: undefined, deviceId: undefined, q: undefined });
            }}
          >
            Clear filters
          </button>
        ) : null}
      </div>
      {filters.algorithm || filters.deviceId ? (
        <p className="muted small crypto-filter-note">
          Showing only SSH endpoints{filters.deviceId ? " of one device" : ""}
          {filters.algorithm ? (
            <>
              {" "}
              that offer <span className="mono">{filters.algorithm}</span>
            </>
          ) : null}
          .
        </p>
      ) : null}
      <Banner>{error}</Banner>
      {!data ? (
        error ? null : <Empty>Loading SSH endpoints…</Empty>
      ) : data.items.length === 0 ? (
        <Empty>{filtered ? "No SSH endpoint matches the filters." : "No SSH endpoints yet. A crypto scan reads every port that answers as SSH."}</Empty>
      ) : (
        <div className="table-wrap">
          <table className="crypto-table">
            <thead>
              <tr>
                <th>Endpoint</th>
                <th>Software and key exchange</th>
                <th>Host keys</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.items.map((endpoint) => (
                <tr key={endpoint.id}>
                  <td>
                    <span className="mono">{place(endpoint.address, endpoint.port)}</span>
                    <EndpointWhere endpoint={endpoint} allNetworks={!filters.networkId} />
                  </td>
                  <td>
                    <SshCell endpoint={endpoint} />
                  </td>
                  <td>
                    <HostKeysCell endpoint={endpoint} />
                  </td>
                  <td className="actions">
                    <button type="button" className="btn btn-small" onClick={() => setOpen(endpoint.id)} aria-label={`Details of ${place(endpoint.address, endpoint.port, endpoint.transport)}`}>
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
        <Pager state={paging} total={data.total} label="SSH server pages" />
      ) : null}
      {open !== null ? <EndpointDetail endpointId={open} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

/**
 * VPN gateways a crypto scan read over UDP (#93): the IKE versions each answered, the proposal it chose, each
 * transform it takes, and what IKEv1 still gets from it.
 */
/** The VPN (IKE) tab: the gateways crypto scans read, the cloud tunnels checked against them (#136), or the tunnels between devices (#334). */
function IkePanel({ params, update }: PanelProps) {
  const view = params.get("view") ?? "";
  const tunnels = view === "tunnels";
  const devices = view === "device-tunnels";
  const show = (next?: string) => update({ view: next, ikeVersion: undefined, ikePostQuantum: undefined, status: undefined, state: undefined, q: undefined });
  return (
    <>
      <div className="ike-view-switch">
        <div className="segmented" role="group" aria-label="VPN view">
          <button type="button" aria-pressed={!tunnels && !devices} onClick={() => show()}>
            Gateways
          </button>
          <button type="button" aria-pressed={tunnels} onClick={() => show("tunnels")}>
            Cloud tunnels
          </button>
          <button type="button" aria-pressed={devices} onClick={() => show("device-tunnels")}>
            Device tunnels
          </button>
        </div>
        <span className="muted small">{tunnels ? "Each cloud IPsec tunnel against the gateway at its peer address" : devices ? "Each tunnel your routers and firewalls list, with both of its ends" : "What each VPN gateway takes in IKE"}</span>
      </div>
      {tunnels ? (
        <CloudTunnelsView networkId={params.get("networkId") ?? ""} site={params.get("site") ?? ""} deviceId={params.get("deviceId") ?? ""} status={params.get("status") ?? ""} q={params.get("q") ?? ""} update={update} />
      ) : devices ? (
        <DeviceTunnelsView params={params} update={update} />
      ) : (
        <IkeGatewaysPanel params={params} update={update} />
      )}
    </>
  );
}

function IkeGatewaysPanel({ params, update }: PanelProps) {
  const paging = usePageState("");
  const { page, pageSize } = paging;
  const filters = {
    networkId: params.get("networkId") ?? "",
    site: params.get("site") ?? "",
    ikeVersion: params.get("ikeVersion") ?? "",
    ikePostQuantum: params.get("ikePostQuantum") ?? "",
    deviceId: params.get("deviceId") ?? "",
    q: params.get("q") ?? "",
  };
  const [text, setText] = useState(filters.q);
  const [open, setOpen] = useState<number | null>(null);
  const search = { page, pageSize, ike: "true", ...filters };
  const { data, error } = useLoad(() => get<Paged<CryptoEndpoint>>(`/crypto/endpoints${query(search)}`), [page, pageSize, ...Object.values(filters)], 10000);
  useKeepPage(paging, data?.total);
  const filtered = Object.entries(filters).some(([key, value]) => key !== "networkId" && key !== "site" && value);
  return (
    <>
      <div className="toolbar filters">
        <input
          className="input grow"
          type="search"
          placeholder="Address or device name"
          aria-label="Search IKE endpoints"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => event.key === "Enter" && update({ q: text.trim() })}
          onBlur={() => text.trim() !== filters.q && update({ q: text.trim() })}
        />
        <select className="input" aria-label="IKE version" value={filters.ikeVersion} onChange={(event) => update({ ikeVersion: event.target.value })}>
          <option value="">Any IKE version</option>
          <option value="IKEv2">Answers IKEv2</option>
          <option value="IKEv1">Still answers IKEv1</option>
        </select>
        <select className="input" aria-label="IKE key exchange" value={filters.ikePostQuantum} onChange={(event) => update({ ikePostQuantum: event.target.value })}>
          <option value="">Any key exchange</option>
          <option value="true">Takes ML-KEM</option>
          <option value="false">Classical only</option>
        </select>
        {filtered ? (
          <button
            type="button"
            className="btn btn-small btn-ghost"
            onClick={() => {
              setText("");
              update({ ikeVersion: undefined, ikePostQuantum: undefined, deviceId: undefined, q: undefined });
            }}
          >
            Clear filters
          </button>
        ) : null}
        <ExportLink end href={`/api/crypto/endpoints.csv${query(withoutPaging(search))}`} title="Every IKE endpoint the filters match, not only this page" />
      </div>
      <p className="muted small crypto-filter-note">
        Read only when a network&apos;s crypto scans also probe UDP. NerdPoll sends the first message of IKE and stops at the gateway&apos;s answer: never IKE_AUTH,
        so no tunnel is made. Gateways log these as failed negotiations.
      </p>
      <Banner>{error}</Banner>
      {!data ? (
        error ? null : <Empty>Loading IKE endpoints…</Empty>
      ) : data.items.length === 0 ? (
        <Empty>{filtered ? "No IKE endpoint matches the filters." : "No IKE endpoints yet. Tick Also probe UDP on a network's crypto settings, then run a crypto scan."}</Empty>
      ) : (
        <div className="table-wrap">
          <table className="crypto-table">
            <thead>
              <tr>
                <th>Endpoint</th>
                <th>Versions</th>
                <th>Chosen proposal</th>
                <th>IKEv1</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.items.map((endpoint) => {
                const ike = endpoint.ike!;
                return (
                  <tr key={endpoint.id}>
                    <td>
                      <span className="mono">{place(endpoint.address, endpoint.port, endpoint.transport)}</span>
                      <div className="crypto-endpoint-tag">
                        <UdpPill endpoint={endpoint} />
                      </div>
                      <EndpointWhere endpoint={endpoint} allNetworks={!filters.networkId} />
                    </td>
                    <td>
                      <IkeVersionChips ike={ike} />
                    </td>
                    <td>
                      <IkeCell ike={{ ...ike, v1: null }} />
                      {ike.enumerated ? (
                        <div className="muted small gap-top-small">
                          Takes {ike.accepted.encr.length} cipher{ike.accepted.encr.length === 1 ? "" : "s"}, {ike.accepted.ke.length} group
                          {ike.accepted.ke.length === 1 ? "" : "s"}
                          {ike.accepted.addke.length ? `, ${ike.accepted.addke.length} additional` : ""}
                          {ike.incomplete ? " (some questions got no answer)" : ""}
                        </div>
                      ) : null}
                    </td>
                    <td>
                      {ike.v1?.chosen ? (
                        <div className="crypto-cert-cell">
                          <span className={`small mono${v1Tone(ike.v1.chosen) ? " text-bad" : ""}`}>{v1Text(ike.v1.chosen)}</span>
                          {ike.v1.weak ? <span className="small text-bad">Weakest: {v1Text(ike.v1.weak)}</span> : <span className="small text-ok">Refuses the broken transforms</span>}
                        </div>
                      ) : (
                        <span className="muted small">{ike.v1 ? "Answers IKEv1, chose nothing offered" : ike.natT ? "Not asked on 4500" : "Does not answer IKEv1"}</span>
                      )}
                    </td>
                    <td className="actions">
                      <button type="button" className="btn btn-small" onClick={() => setOpen(endpoint.id)} aria-label={`Details of ${place(endpoint.address, endpoint.port, endpoint.transport)}`}>
                        Details
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {data && data.total > 0 ? (
        <Pager state={paging} total={data.total} label="IKE endpoint pages" />
      ) : null}
      {open !== null ? <EndpointDetail endpointId={open} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

const KNOWN_TONE: Record<KnownCrypto["tone"], string> = { ok: "Current", warn: "Weak", bad: "Unprotected", "": "Noted" };
const KNOWN_KINDS: { value: KnownCrypto["kind"]; label: string }[] = [
  { value: "snmp", label: "SNMP" },
  { value: "sshHostKey", label: "Pinned SSH host keys" },
  { value: "ipsec", label: "IPsec tunnels" },
];

/** What NerdPoll already knows from discovery, with no crypto scan: SNMP protection, pinned SSH host keys, and cloud VPN IKE versions. */
function KnownPanel({ params, update }: PanelProps) {
  const filters = { networkId: params.get("networkId") ?? "", site: params.get("site") ?? "", deviceId: params.get("deviceId") ?? "", kind: params.get("kind") ?? "" };
  // The server pages it (#108), like every other tab: a large network knows tens of thousands of these.
  const paging = usePageState("");
  const { page, pageSize } = paging;
  const { data, error } = useLoad(() => get<Paged<KnownCrypto>>(`/crypto/known${query({ page, pageSize, ...filters })}`), [page, pageSize, ...Object.values(filters)], 15000);
  useKeepPage(paging, data?.total);
  return (
    <>
      <div className="toolbar filters">
        <p className="muted small grow crypto-known-lead">
          Read from what discovery stored: no crypto scan, and never a secret. A community string or passphrase is not shown, only how it protects.
        </p>
        <select className="input" aria-label="Kind" value={filters.kind} onChange={(event) => update({ kind: event.target.value })}>
          <option value="">Any kind</option>
          {KNOWN_KINDS.map((kind) => (
            <option key={kind.value} value={kind.value}>
              {kind.label}
            </option>
          ))}
        </select>
        {filters.deviceId ? (
          <button type="button" className="btn btn-small btn-ghost" onClick={() => update({ deviceId: undefined })}>
            All devices
          </button>
        ) : null}
      </div>
      <Banner>{error}</Banner>
      {!data ? (
        error ? null : <Empty>Loading what discovery knows…</Empty>
      ) : data.items.length === 0 ? (
        <Empty>Nothing yet. Scan a network on Networks: discovery records the SNMP each device answers, the SSH host keys it signs in to, and IPsec tunnels.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="crypto-table">
            <thead>
              <tr>
                <th>Device</th>
                <th>What</th>
                <th>What NerdPoll knows</th>
                <th>Rating</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((item, index) => (
                <tr key={`${item.kind}-${item.device.id}-${item.subject}-${index}`}>
                  <td>
                    <Link to={`/devices/${item.device.id}`}>{item.device.name}</Link>
                    <div className="muted small">{item.networkName}</div>
                  </td>
                  <td>{item.subject}</td>
                  <td>
                    <span className={item.kind === "sshHostKey" ? "mono small crypto-fingerprint" : undefined}>{item.detail}</span>
                    {item.credential ? <CredentialLink credential={item.credential} /> : null}
                    {item.advice ? <span className="muted small crypto-known-advice">{item.advice}</span> : null}
                  </td>
                  <td>
                    <span className={pillClass(item.tone)}>{KNOWN_TONE[item.tone]}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager state={paging} total={data?.total ?? 0} label="Pages of what discovery knows" />
    </>
  );
}

function CertificatesPanel({ params, update }: PanelProps) {
  const paging = usePageState("");
  const { page, pageSize } = paging;
  const filters = {
    networkId: params.get("networkId") ?? "",
    site: params.get("site") ?? "",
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
    site: filters.site,
    keyType: filters.keyType,
    ...expiry(filters.expires),
    selfSigned: filters.selfSigned,
    q: filters.q,
  };
  const due = /^due\d+$/.test(filters.expires) ? filters.expires : "due30";
  const [open, setOpen] = useState<number | null>(null);
  const [endpoint, setEndpoint] = useState<number | null>(null);
  const { data, error } = useLoad(() => get<Paged<CryptoCertificate>>(`/crypto/certificates${query(search)}`), [page, pageSize, ...Object.values(filters)], 10000);
  useKeepPage(paging, data?.total);
  const filtered = Object.entries(filters).some(([key, value]) => key !== "networkId" && key !== "site" && value);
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
          <ExpiryOptions current={filters.expires} />
          <option value={due}>Expired, or within {due.slice(3)} days</option>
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
        <ExportLink end href={`/api/crypto/certificates.csv${query(withoutPaging(search))}`} title="Every certificate the filters match, not only this page" />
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
                      <div className="muted small mono crypto-sans">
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
                  <td className="actions stacked">
                    <button type="button" className="btn btn-small" onClick={() => setOpen(cert.id)} aria-label={`Details of ${cert.commonName || "certificate"}`}>
                      Details
                    </button>
                    <DownloadLink small href={`/api/crypto/certificates/${cert.id}/pem`} name={`Download ${cert.commonName || "certificate"} as PEM`} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && data.total > 0 ? (
        <Pager state={paging} total={data.total} label="Certificate pages" />
      ) : null}
      {open !== null && endpoint === null ? <CertificateDetail certificateId={open} onClose={() => setOpen(null)} onEndpoint={setEndpoint} /> : null}
      {endpoint !== null ? <EndpointDetail endpointId={endpoint} onClose={() => setEndpoint(null)} /> : null}
    </>
  );
}

function ScanProgress({ scan }: { scan: CryptoScan }) {
  if (scan.status === "queued") return <span className="muted small">Waiting</span>;
  const percent = scan.hostsTotal ? Math.round((scan.hostsDone / scan.hostsTotal) * 100) : 0;
  const left = scan.status === "running" ? timeLeft(scan.hostsDone, scan.hostsTotal, scan.startedAt) : null;
  return (
    <div className="row small progress-row">
      <div className="progress" role="progressbar" aria-label="Crypto scan progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
        <div style={{ width: `${percent}%` }} />
      </div>
      <span className="muted">
        {scan.hostsDone.toLocaleString()}/{scan.hostsTotal.toLocaleString()}
      </span>
      {left ? <span className="muted time-left">{left}</span> : null}
    </div>
  );
}

function ScansPanel({ params, update, onChanged }: PanelProps & { onChanged: () => void }) {
  const { isAdmin } = useSession();
  const paging = usePageState("");
  const { page, pageSize } = paging;
  const networkId = params.get("networkId") ?? "";
  const open = Number(params.get("scan") ?? 0) || null;
  const [actionError, setActionError] = useState("");
  const { data, error, reload } = useLoad(() => get<Paged<CryptoScan>>(`/crypto/scans${query({ page, pageSize, networkId })}`), [page, pageSize, networkId], 3000);
  useKeepPage(paging, data?.total);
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
                <th>SSH</th>
                <th>UDP</th>
                <th>Certificates</th>
                <th>Changes</th>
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
                      Crypto scan {scan.id} · {scan.scope === "devices" ? "discovered devices" : "every target address"} · {tierTitle(scan.portTier).toLowerCase()}
                      {scan.portTier === "all" ? "" : " ports"}
                    </div>
                  </td>
                  <td>
                    <div className="status-cell">
                      <StatusPill status={scan.status} />
                      <ResumedTag resumes={scan.resumes} />
                    </div>
                    {scan.error && scan.status === "failed" ? <div className="small text-bad">{scan.error}</div> : null}
                  </td>
                  <td>
                    <ScanProgress scan={scan} />
                  </td>
                  <td>{scan.openPorts}</td>
                  <td>{scan.tlsEndpoints}</td>
                  <td>{scan.sshEndpoints}</td>
                  <td>
                    {scan.udpPorts > 0 ? (
                      <span className="small" title={`${scan.datagrams.toLocaleString()} datagrams sent`}>
                        {scan.ikeEndpoints} IKE · {scan.dtlsEndpoints} DTLS · {scan.quicEndpoints} QUIC
                      </span>
                    ) : (
                      <span className="muted">Off</span>
                    )}
                  </td>
                  <td>{scan.certificates}</td>
                  <td>
                    <ChangeSummary scan={scan} />
                  </td>
                  <td className="small">
                    <When at={scan.startedAt ?? scan.createdAt} />
                    <div className="muted">{scan.trigger === "schedule" ? <span className="pill pill-accent">Scheduled</span> : scan.requestedBy}</div>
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
      {data ? <Pager state={paging} total={data.total} label="Crypto scan pages" /> : null}
      {open ? <ScanLog scanId={open} onClose={() => update({ scan: undefined, page: String(page) })} /> : null}
    </>
  );
}

/** What changed since the scan before (#92): new endpoints, endpoints gone, and certificates changed; or that a first scan has nothing to compare with. */
function ChangeSummary({ scan }: { scan: CryptoScan }) {
  const changes = scan.changes;
  if (!changes) return <span className="muted small">{scan.status === "completed" || scan.status === "cancelled" ? "First scan" : "—"}</span>;
  const parts = [
    changes.endpointsNew ? <span key="new" className="change-new">{changes.endpointsNew} new</span> : null,
    changes.endpointsGone ? <span key="gone" className="change-gone">{changes.endpointsGone} gone</span> : null,
    changes.certificatesChanged ? (
      <span key="certificate" className="change-certificate">
        {changes.certificatesChanged} certificate{changes.certificatesChanged === 1 ? "" : "s"}
      </span>
    ) : null,
  ].filter(Boolean);
  if (parts.length === 0) return <span className="muted small">No change</span>;
  return <span className="crypto-change-summary small">{parts}</span>;
}

const CHANGE_LABEL: Record<CryptoScanChange["kind"], string> = { new: "New", gone: "Gone", certificate: "Certificate changed" };

function ScanLog({ scanId, onClose }: { scanId: number; onClose: () => void }) {
  const [poll, setPoll] = useState(true);
  const { data, error } = useLoad(
    async () => {
      const result = await get<{ scan: CryptoScan; changes: CryptoScanChange[] }>(`/crypto/scans/${scanId}`);
      if (result.scan.status !== "running" && result.scan.status !== "queued") setPoll(false);
      return result;
    },
    [scanId],
    poll ? 2000 : undefined,
  );
  const scan = data?.scan;
  return (
    <Modal title={scan ? `Crypto scan ${scan.id} · ${scan.networkName}` : "Crypto scan"} onClose={onClose} wide>
      <Banner>{error}</Banner>
      {scan ? (
        <div className="stack">
          <div className="crypto-scan-facts">
            <StatusPill status={scan.status} />
            <ResumedTag resumes={scan.resumes} />
            <ScanProgress scan={scan} />
            <span className="small">
              <strong>{scan.openPorts}</strong> open ports · <strong>{scan.tlsEndpoints}</strong> TLS · <strong>{scan.sshEndpoints}</strong> SSH · <strong>{scan.starttlsEndpoints}</strong> STARTTLS ·{" "}
              {scan.udpPorts > 0 ? (
                <>
                  <strong>{scan.ikeEndpoints}</strong> IKE · <strong>{scan.dtlsEndpoints}</strong> DTLS · <strong>{scan.quicEndpoints}</strong> QUIC ·{" "}
                </>
              ) : null}
              <strong>{scan.certificates}</strong> certificates · <strong>{scan.connections}</strong> connections
              {scan.udpPorts > 0 ? (
                <>
                  {" "}
                  · <strong>{scan.datagrams}</strong> UDP datagrams
                </>
              ) : null}
            </span>
          </div>
          {scan.error ? <Banner kind={scan.status === "cancelled" ? "warn" : "error"}>{scan.error}</Banner> : null}
          <p className="muted small">
            {scan.scope === "devices" ? "Discovered devices" : "Every target address"} · {tierTitle(scan.portTier)}
            {scan.portTier === "all" ? "" : " ports"}, {scan.portsPerHost.toLocaleString()} each
            {scan.udpPorts > 0 ? `, and ${scan.udpPorts} UDP ports` : ""} · {scan.trigger === "schedule" ? "started on its schedule" : `started by ${scan.requestedBy}`}{" "}
            {scan.startedAt ? <>on {dateTime(scan.startedAt)}</> : null}
          </p>
          <section className="crypto-changes" aria-label="What changed">
            <h3>What changed since the scan before</h3>
            {!scan.changes ? (
              <p className="muted small">The network&apos;s first crypto scan: nothing to compare with yet.</p>
            ) : (data?.changes ?? []).length === 0 ? (
              <p className="muted small">{scan.status === "running" || scan.status === "queued" ? "Nothing yet." : "Nothing changed."}</p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Change</th>
                      <th>Endpoint</th>
                      <th>Service</th>
                      <th>What</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(data?.changes ?? []).map((change, index) => (
                      <tr key={`${change.kind}-${change.address}-${change.port}-${index}`}>
                        <td>
                          <span className={`pill change-pill change-pill-${change.kind}`}>{CHANGE_LABEL[change.kind]}</span>
                        </td>
                        <td className="small">
                          <span className="mono">{place(change.address, change.port, change.transport)}</span>
                          {change.device || change.heldBy.length > 0 ? (
                            <div>
                              <HeldBy device={change.device} heldBy={change.heldBy} />
                            </div>
                          ) : null}
                        </td>
                        <td className="small">{change.service}</td>
                        <td className="small">{change.detail}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {scan.changes && (data?.changes ?? []).length < scan.changes.endpointsNew + scan.changes.endpointsGone + scan.changes.certificatesChanged ? (
              <p className="muted small">The first 500 are listed; the counts above take in every change.</p>
            ) : null}
          </section>
          <LogView
            kind="crypto"
            id={scan.id}
            running={scan.status === "running" || scan.status === "queued"}
            label="Crypto scan log"
            filename={`nerdpoll-crypto-scan-${scan.id}.log`}
          />
        </div>
      ) : error ? null : (
        <Empty>Loading the crypto scan…</Empty>
      )}
    </Modal>
  );
}

