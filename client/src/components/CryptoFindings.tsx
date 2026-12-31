import { Fragment, useState } from "react";
import { Link } from "react-router-dom";
import { get, query } from "../lib/api";
import { useKeepPage, usePageState } from "../lib/paging";
import type { CryptoFindings, CryptoSummary, FindingCounts, FindingSeverity, KeyTypeCount } from "../lib/types";
import { useLoad } from "../lib/useLoad";
import { AcceptButton, AcceptedFilter, AcceptedNote } from "./Acceptance";
import { EndpointDetail, HeldBy, withoutPaging } from "./CryptoBits";
import { CredentialLink } from "./CredentialLink";
import { Banner, Empty, ExportLink, Pager } from "./ui";

/** Crypto findings and post-quantum readiness (#91), for the Crypto inventory page. */

export const SEVERITIES: { id: FindingSeverity; label: string; detail: string }[] = [
  { id: "critical", label: "Critical", detail: "broken: fix now" },
  { id: "high", label: "High", detail: "deprecated or disallowed" },
  { id: "medium", label: "Medium", detail: "weakens trust" },
  { id: "low", label: "Low", detail: "past its best" },
];

type Show = (tab: "findings" | "endpoints" | "ssh" | "ike" | "certificates", filters?: Record<string, string>) => void;

/** The severity pill: a dot and the word, in the severity's color in either theme. */
export function SeverityPill({ severity }: { severity: FindingSeverity }) {
  return <span className={`pill severity severity-${severity}`}>{SEVERITIES.find((item) => item.id === severity)?.label ?? severity}</span>;
}

/** Four tiles, one per severity, each opening the findings of that severity; a bar shows how they split. */
export function FindingsOverview({ counts, onShow }: { counts: FindingCounts; onShow: (severity?: FindingSeverity) => void }) {
  const total = counts.critical + counts.high + counts.medium + counts.low;
  return (
    <>
      <h3 className="crypto-stats-head" id="crypto-stats-findings">
        Findings
        <button type="button" className="link-button small" onClick={() => onShow()}>
          {total === 0 ? "None" : `All ${total}`}
        </button>
      </h3>
      {total > 0 ? (
        <div className="severity-bar" role="img" aria-label={SEVERITIES.map((item) => `${counts[item.id]} ${item.label.toLowerCase()}`).join(", ")}>
          {SEVERITIES.filter((item) => counts[item.id] > 0).map((item) => (
            <span key={item.id} className={`severity-bar-part severity-${item.id}`} style={{ flexGrow: counts[item.id] }} />
          ))}
        </div>
      ) : null}
      <div className="crypto-stats" role="group" aria-labelledby="crypto-stats-findings">
        {SEVERITIES.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`crypto-stat severity-stat${counts[item.id] > 0 ? ` severity-${item.id}` : ""}`}
            onClick={() => onShow(item.id)}
            aria-label={`${item.label} findings: ${counts[item.id]}. Show them.`}
          >
            <strong>{counts[item.id]}</strong>
            <span className="crypto-stat-label">{item.label}</span>
            <span className="crypto-stat-detail">{item.detail}</span>
          </button>
        ))}
      </div>
    </>
  );
}

/** Post-quantum readiness: how much key exchange is post-quantum, and which key types authenticate the endpoints.
 * `gateways`: IKE endpoints found. Key exchange counts them, so where there are any, the ones without ML-KEM have their button too (#184). */
export function Readiness({ readiness, gateways, onShow }: { readiness: CryptoSummary["readiness"]; gateways: number; onShow: Show }) {
  const { keyExchange } = readiness;
  const share = keyExchange.endpoints ? Math.round((keyExchange.postQuantum / keyExchange.endpoints) * 100) : 0;
  return (
    <>
      <h3 className="crypto-stats-head" id="crypto-stats-readiness">
        Post-quantum readiness
      </h3>
      <div className="readiness" role="group" aria-labelledby="crypto-stats-readiness">
        <section className="readiness-card" aria-labelledby="readiness-kex">
          <h4 id="readiness-kex">Key exchange</h4>
          <p className="readiness-figure">
            <strong>{keyExchange.endpoints ? `${share}%` : "—"}</strong>
            <span className="muted small">
              {keyExchange.postQuantum} of {keyExchange.endpoints} endpoint{keyExchange.endpoints === 1 ? "" : "s"} offer ML-KEM or another post-quantum key exchange
            </span>
          </p>
          <span className="meter readiness-meter" aria-hidden="true">
            <span style={{ width: `${share}%` }} />
          </span>
          <p className="muted small">Protects traffic recorded today from being decrypted later: move this first.</p>
          <div className="row readiness-links">
            <button type="button" className="btn btn-small" onClick={() => onShow("endpoints", { postQuantum: "false" })}>
              TLS without it
            </button>
            <button type="button" className="btn btn-small" onClick={() => onShow("ssh", { postQuantum: "false" })}>
              SSH without it
            </button>
            {gateways > 0 ? (
              <button type="button" className="btn btn-small" onClick={() => onShow("ike", { ikePostQuantum: "false" })}>
                VPN without it
              </button>
            ) : null}
          </div>
        </section>
        <KeyTypes
          id="readiness-certificates"
          title="Certificate keys"
          empty="No certificate read yet."
          types={readiness.certificateKeys}
          onType={(type) => onShow("certificates", { keyType: type })}
        />
        <KeyTypes
          id="readiness-host-keys"
          title="SSH host keys"
          empty="No host key read yet."
          types={readiness.hostKeys}
          onType={(type) => onShow("ssh", { hostKeyType: type })}
        />
      </div>
    </>
  );
}

function KeyTypes({ id, title, empty, types, onType }: { id: string; title: string; empty: string; types: KeyTypeCount[]; onType: (type: string) => void }) {
  const total = types.reduce((sum, item) => sum + item.count, 0);
  const pq = types.filter((item) => item.postQuantum).reduce((sum, item) => sum + item.count, 0);
  return (
    <section className="readiness-card" aria-labelledby={id}>
      <h4 id={id}>{title}</h4>
      <p className="readiness-figure">
        <strong>
          {pq} of {total}
        </strong>
        <span className="muted small">post-quantum (ML-DSA, SLH-DSA)</span>
      </p>
      {types.length === 0 ? (
        <p className="muted small">{empty}</p>
      ) : (
        <ul className="readiness-types">
          {types.map((item) => (
            <li key={item.type}>
              <button type="button" className="link-button mono small" onClick={() => onType(item.type)}>
                {item.type}
              </button>
              <span className="readiness-count">{item.count}</span>
              <span className={`pill ${item.postQuantum ? "pill-pq" : ""}`}>{item.postQuantum ? "Post-quantum" : "Classical"}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

type PanelProps = { params: URLSearchParams; update: (changes: Record<string, string | undefined>) => void; show: Show };

/** Every finding in scope, most severe first, with why it matters and what to do. */
export function FindingsPanel({ params, update, show }: PanelProps) {
  const paging = usePageState("");
  const { page, pageSize } = paging;
  const filters = {
    networkId: params.get("networkId") ?? "",
    site: params.get("site") ?? "",
    deviceId: params.get("deviceId") ?? "",
    severity: params.get("severity") ?? "",
    rule: params.get("rule") ?? "",
    q: params.get("q") ?? "",
    accepted: params.get("accepted") ?? "",
  };
  // The dashboard opens critical and high together (#258); a choice here is of one.
  const chosen = filters.severity.split(",");
  const [text, setText] = useState(filters.q);
  const [openRows, setOpenRows] = useState<Set<string>>(new Set());
  const [endpoint, setEndpoint] = useState<number | null>(null);
  const search = { page, pageSize, ...filters };
  const [failed, setFailed] = useState("");
  const { data, error, reload } = useLoad(() => get<CryptoFindings>(`/crypto/findings${query(search)}`), [page, pageSize, ...Object.values(filters)], 15000);
  useKeepPage(paging, data?.total);
  const rules = data?.rules ?? [];
  const filtered = Boolean(filters.severity || filters.rule || filters.q || filters.deviceId || filters.accepted);
  const toggle = (key: string) =>
    setOpenRows((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const all = data ? data.counts.critical + data.counts.high + data.counts.medium + data.counts.low : 0;

  return (
    <>
      <div className="severity-filter" role="group" aria-label="Severity">
        <button type="button" className={`severity-choice${filters.severity ? "" : " active"}`} aria-pressed={!filters.severity} onClick={() => update({ severity: undefined })}>
          All <span className="tab-count">{all}</span>
        </button>
        {SEVERITIES.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`severity-choice severity-${item.id}${chosen.includes(item.id) ? " active" : ""}`}
            aria-pressed={chosen.includes(item.id)}
            onClick={() => update({ severity: filters.severity === item.id ? undefined : item.id })}
          >
            <span className="severity-dot" aria-hidden="true" />
            {item.label} <span className="tab-count">{data ? data.counts[item.id] : "…"}</span>
          </button>
        ))}
      </div>
      <div className="toolbar filters">
        <input
          className="input grow"
          type="search"
          placeholder="Address, service, device, certificate, or what was seen"
          aria-label="Search findings"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => event.key === "Enter" && update({ q: text.trim() })}
          onBlur={() => text.trim() !== filters.q && update({ q: text.trim() })}
        />
        <select className="input" aria-label="Rule" value={filters.rule} onChange={(event) => update({ rule: event.target.value })}>
          <option value="">Any rule</option>
          {rules.map((rule) => (
            <option key={rule.id} value={rule.id}>
              {rule.title} ({data?.byRule[rule.id] ?? 0})
            </option>
          ))}
        </select>
        <AcceptedFilter value={filters.accepted} onChange={(accepted) => update({ accepted })} />
        {filtered ? (
          <button
            type="button"
            className="btn btn-small btn-ghost"
            onClick={() => {
              setText("");
              update({ severity: undefined, rule: undefined, q: undefined, deviceId: undefined, accepted: undefined });
            }}
          >
            Clear filters
          </button>
        ) : null}
        <ExportLink end href={`/api/crypto/findings.csv${query(withoutPaging(search))}`} title="Every finding the filters match, not only this page" />
      </div>
      <Banner>{error || failed}</Banner>
      {!data ? (
        error ? null : <Empty>Working out findings…</Empty>
      ) : data.items.length === 0 ? (
        <Empty>
          {filtered
            ? "No finding matches these filters."
            : "No findings. Run a crypto scan on Networks to read TLS and SSH; SNMP findings come from discovery, and a network without them has none to show."}
        </Empty>
      ) : (
        <div className="table-wrap">
          <table className="crypto-table findings-table">
            <thead>
              <tr>
                <th>Severity</th>
                <th>Finding</th>
                <th>Where</th>
                <th>What NerdPoll saw</th>
                <th>
                  <span className="sr-only">More</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((item) => {
                const rule = rules.find((entry) => entry.id === item.rule);
                const open = openRows.has(item.key);
                return (
                  <Fragment key={item.key}>
                    <tr className={`finding-row severity-row-${item.severity}${open ? " open" : ""}`}>
                      <td>
                        <SeverityPill severity={item.severity} />
                      </td>
                      <td>
                        <strong className="finding-title">{item.title}</strong>
                        <div className="mono small muted">{item.rule}</div>
                      </td>
                      <td>
                        {item.target.kind === "endpoint" ? (
                          <button type="button" className="link-button" onClick={() => setEndpoint((item.target as { endpointId: number }).endpointId)}>
                            {item.label}
                          </button>
                        ) : item.target.kind === "tunnel" ? (
                          <button type="button" className="link-button" onClick={() => show("ike", { view: item.rule === "ipsec-weak" ? "device-tunnels" : "tunnels", q: (item.target as { interface: string }).interface })}>
                            {item.label}
                          </button>
                        ) : item.target.kind === "certificate" ? (
                          <button type="button" className="link-button" onClick={() => show("certificates", { q: (item.target as { fingerprint: string }).fingerprint })}>
                            {item.label}
                          </button>
                        ) : item.device ? (
                          <Link to={`/devices/${item.device.id}`}>{item.label}</Link>
                        ) : (
                          item.label
                        )}
                        <div className="muted small">
                          {item.target.kind === "certificate"
                            ? `Sent by ${item.target.endpointCount} endpoint${item.target.endpointCount === 1 ? "" : "s"}`
                            : item.target.kind === "tunnel"
                              ? `${item.rule === "ipsec-weak" ? "IPsec tunnel" : "Cloud VPN tunnel"} · ${item.networkName}`
                              : item.target.kind === "endpoint" && (item.device || item.heldBy.length > 0) ? (
                                <>
                                  <HeldBy device={item.device} heldBy={item.heldBy} /> · {item.networkName}
                                </>
                              ) : (
                                item.networkName
                              )}
                        </div>
                      </td>
                      <td className="finding-detail">
                        {item.detail}
                        {item.credential ? <CredentialLink credential={item.credential} /> : null}
                        <AcceptedNote accepted={item.accepted} />
                      </td>
                      <td className="actions stacked">
                        <button type="button" className="btn btn-small" aria-expanded={open} aria-controls={`finding-${item.key}`} onClick={() => toggle(item.key)}>
                          {open ? "Hide" : "Why and what to do"}
                        </button>
                        <AcceptButton source="crypto" item={item} about={`${item.title}: ${item.label}.`} onChanged={reload} onError={setFailed} />
                      </td>
                    </tr>
                    {open && rule ? (
                      <tr className="finding-more" id={`finding-${item.key}`}>
                        <td colSpan={5}>
                          <dl className="finding-facts">
                            <dt>Why it matters</dt>
                            <dd>{rule.why}</dd>
                            <dt>What to do</dt>
                            <dd>{rule.fix}</dd>
                            <dt>Source</dt>
                            <dd className="finding-source">{rule.source}</dd>
                          </dl>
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
      {data && data.total > 0 ? (
        <Pager state={paging} total={data.total} label="Finding pages" />
      ) : null}
      {endpoint !== null ? <EndpointDetail endpointId={endpoint} onClose={() => setEndpoint(null)} /> : null}
    </>
  );
}
