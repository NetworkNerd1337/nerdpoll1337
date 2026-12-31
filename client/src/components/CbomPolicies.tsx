import { useState, type FormEvent } from "react";
import { errorText, get, put, query } from "../lib/api";
import { dayText } from "../lib/format";
import { useKeepPage, usePageState } from "../lib/paging";
import { useSession } from "../lib/session";
import type { OwnPolicy, PolicyDay, PolicyId, PolicyPlace, PolicyReport, PolicySummary } from "../lib/types";
import { useLoad } from "../lib/useLoad";
import { ChipRow, PolicyStatusPill, ShareBar } from "./CbomBits";
import { SiteLeftOut } from "./SharedFilters";
import { Banner, Empty, Field, Modal, Pager } from "./ui";

type Update = (changes: Record<string, string | undefined>) => void;

const STATES = [
  { id: "fails", label: "Cannot meet it", detail: "It has nothing the policy allows for part of what it does" },
  { id: "partly", label: "Can, once something is off", detail: "It offers what the policy allows, and what it does not" },
  { id: "meets", label: "Meet it", detail: "Everything it offers is allowed" },
] as const;
const PROTOCOL: Record<string, string> = { tls: "TLS", dtls: "DTLS", quic: "QUIC", ssh: "SSH", ike: "IKE", other: "Other" };

const dayParts = (day: PolicyDay) => STATES.map((state) => ({ id: state.id, label: state.label.toLowerCase(), value: day.counts[state.id], className: `state-${state.id}` }));

/** Is the cryptography allowed, today and once each deadline has passed (#186)? */
export function CbomPoliciesPanel({ params, update }: { params: URLSearchParams; update: Update }) {
  const { isAdmin } = useSession();
  const networkIds = params.get("networkId") ?? "";
  const site = params.get("site") ?? "";
  const [editing, setEditing] = useState(false);
  const { data, error, reload } = useLoad(() => get<{ policies: PolicySummary[]; withoutDevice: number | null }>(`/crypto/cbom/policies${query({ networkIds, site })}`), [networkIds, site]);
  const policies = data?.policies ?? [];
  const chosen = policies.find((item) => item.id === params.get("policy") && item.configured) ?? policies.find((item) => item.configured);
  const day = chosen?.days.find((item) => item.at === params.get("at")) ?? chosen?.days[0];
  const empty = policies.length > 0 && (policies[0]!.days[0]?.counts.total ?? 0) === 0 && (policies[0]!.days[0]?.imports.total ?? 0) === 0;

  if (!data) return error ? <Banner>{error}</Banner> : <Empty>Checking the policies…</Empty>;
  if (empty) {
    return (
      <>
        <SiteLeftOut count={data.withoutDevice} />
        <Empty>Nothing to check yet: no crypto scan has found TLS, SSH, or IKE here.</Empty>
      </>
    );
  }
  return (
    <>
      <Banner>{error}</Banner>
      <SiteLeftOut count={data.withoutDevice} />
      <ul className="share-legend" aria-label="What the bars show">
        {STATES.map((state) => (
          <li key={state.id} title={state.detail}>
            <span className={`share-key state-${state.id}`} aria-hidden="true" />
            {state.label}
          </li>
        ))}
      </ul>
      <div className="policy-cards">
        {policies.map((policy) => (
          <section key={policy.id} className={`policy-card${chosen?.id === policy.id ? " active" : ""}`} aria-labelledby={`policy-${policy.id}`}>
            <div className="policy-card-head">
              <h3 id={`policy-${policy.id}`}>{policy.name}</h3>
              {policy.id === "own" && isAdmin ? (
                <button type="button" className="btn btn-small" onClick={() => setEditing(true)}>
                  {policy.configured ? "Edit rules" : "Set rules"}
                </button>
              ) : null}
            </div>
            <p className="muted small">{policy.description}</p>
            {policy.configured ? (
              <ul className="policy-days">
                {policy.days.map((item) => {
                  const active = chosen?.id === policy.id && day?.at === item.at;
                  const able = item.counts.total - item.counts.fails;
                  return (
                    <li key={item.at}>
                      <button
                        type="button"
                        className={`policy-day${active ? " active" : ""}`}
                        aria-pressed={active}
                        aria-label={`${policy.name}, ${item.label}: ${item.counts.fails} cannot meet it, ${item.counts.partly} can once something is off, ${item.counts.meets} meet it. Show them.`}
                        onClick={() => update({ policy: policy.id, at: item.label === "Today" ? undefined : item.at, state: undefined })}
                      >
                        <span className="policy-day-label">{item.label}</span>
                        <span className="policy-day-figure">
                          {able} of {item.counts.total} can
                        </span>
                        <ShareBar label={item.label} parts={dayParts(item)} />
                        {item.counts.deprecated > 0 ? <span className="policy-day-note">{item.counts.deprecated} with what is deprecated</span> : null}
                        {item.imports.total > 0 ? (
                          <span className="policy-day-note">{item.imports.fails === 0 ? `Imported CBOMs: all ${item.imports.total} meet it` : `Imported CBOMs: ${item.imports.fails} of ${item.imports.total} do not`}</span>
                        ) : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="policy-none">
                No rules yet. {isAdmin ? "Set the oldest TLS version, the smallest RSA key, or algorithms to ban, and NerdPoll checks every endpoint." : "An administrator sets them."}
              </p>
            )}
            {policy.sources.length ? (
              <p className="policy-sources small">
                {policy.sources.map((source) => (
                  <a key={source.url} href={source.url} target="_blank" rel="noreferrer">
                    {source.name}
                  </a>
                ))}
              </p>
            ) : null}
          </section>
        ))}
      </div>
      {chosen && day ? <PolicyDetail key={`${chosen.id}-${day.at}`} policy={chosen.id} name={chosen.name} day={day} networkIds={networkIds} site={site} params={params} update={update} /> : null}
      {editing ? (
        <OwnPolicyDialog
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            void reload();
            update({ policy: "own", at: undefined, state: undefined });
          }}
        />
      ) : null}
    </>
  );
}

function PolicyDetail({ policy, name, day, networkIds, site, params, update }: { policy: PolicyId; name: string; day: PolicyDay; networkIds: string; site: string; params: URLSearchParams; update: Update }) {
  const paging = usePageState("");
  const { page, pageSize } = paging;
  const state = params.get("state") ?? "";
  const q = params.get("q") ?? "";
  const [text, setText] = useState(q);
  const [every, setEvery] = useState(false);
  const { data, error } = useLoad(() => get<PolicyReport>(`/crypto/cbom/policies/${policy}${query({ networkIds, site, at: day.at, state, q, page, pageSize })}`), [policy, networkIds, site, day.at, state, q, page, pageSize]);
  useKeepPage(paging, data?.total);
  if (!data) return error ? <Banner>{error}</Banner> : <Empty>Checking {name}…</Empty>;
  const { counts, issues, imports } = data;
  const failing = imports.filter((item) => !item.meets).length;
  const when = day.label === "Today" ? "today" : `at the ${day.label.toLowerCase()}`;
  const shown = every ? issues : issues.slice(0, 8);
  return (
    <div className="policy-detail">
      <div className={`policy-verdict ${data.pass ? "pass" : counts.fails > 0 || failing > 0 ? "fail" : "part"}`} role="status">
        <strong>
          {name} {when}:{" "}
          {counts.total === 0
            ? "no endpoint to check"
            : counts.meets === counts.total
              ? `all ${counts.total} endpoints meet it`
              : counts.fails > 0
                ? `${counts.fails} of ${counts.total} endpoint${counts.total === 1 ? "" : "s"} cannot meet it`
                : "every endpoint can meet it, once something is turned off"}
        </strong>
        <span>
          {counts.meets === counts.total ? "" : `${counts.partly} can once something is turned off, and ${counts.meets} meet${counts.meets === 1 ? "s" : ""} it.`}
          {counts.deprecated > 0 ? ` ${counts.deprecated} rel${counts.deprecated === 1 ? "ies" : "y"} on what is deprecated.` : ""}
          {failing > 0 ? ` ${failing} of ${imports.length} imported CBOM${imports.length === 1 ? "" : "s"} use${failing === 1 ? "s" : ""} what it does not allow.` : ""}
        </span>
      </div>
      {issues.length ? (
        <section className="crypto-section">
          <h3>What it does not accept ({issues.length})</h3>
          <div className="table-wrap">
            <table className="crypto-table policy-issues">
              <thead>
                <tr>
                  <th>What</th>
                  <th>Status</th>
                  <th>Why</th>
                  <th>Places</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((issue) => (
                  <tr key={`${issue.kind}-${issue.ref ?? issue.name}`}>
                    <td>
                      {issue.ref ? (
                        <button type="button" className="link-button" onClick={() => update({ tab: undefined, asset: issue.ref!, state: undefined, q: undefined, policy: undefined, at: undefined })}>
                          {issue.name}
                        </button>
                      ) : (
                        issue.name
                      )}
                    </td>
                    <td>
                      <PolicyStatusPill status={issue.status} />
                      {issue.from ? <div className="muted small">from {dayText(issue.from)}</div> : null}
                    </td>
                    <td className="small">{issue.reason}</td>
                    <td>{issue.places}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {issues.length > 8 ? (
            <button type="button" className="btn btn-small plan-more" onClick={() => setEvery(!every)}>
              {every ? "Show fewer" : `Show all ${issues.length}`}
            </button>
          ) : null}
        </section>
      ) : null}
      {imports.length ? (
        <section className="crypto-section">
          <h3>Imported CBOMs ({imports.length})</h3>
          <div className="table-wrap">
            <table className="crypto-table policy-places">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Result</th>
                  <th>What to do</th>
                </tr>
              </thead>
              <tbody>
                {imports.map((item) => (
                  <tr key={item.id}>
                    <td>
                      {item.name}
                      {item.device ? <div className="muted small">{item.device}</div> : null}
                    </td>
                    <td>
                      <span className={`pill state-pill state-${item.meets ? "meets" : "fails"}`}>{item.meets ? "Meets it" : "Does not meet it"}</span>
                    </td>
                    <td className="policy-todo">
                      {item.notAllowed.length ? <ChipRow label="Replace" names={item.notAllowed} /> : null}
                      {item.deprecated.length ? <ChipRow label="Deprecated" names={item.deprecated} /> : null}
                      {item.notAllowed.length + item.deprecated.length === 0 ? <span className="muted">Nothing</span> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
      <section className="crypto-section">
        <h3>Endpoints ({data.total})</h3>
        <div className="toolbar filters">
          <input
            className="input grow"
            type="search"
            placeholder="Address, device, service, or algorithm"
            aria-label="Search endpoints"
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => event.key === "Enter" && update({ q: text.trim() })}
            onBlur={() => text.trim() !== q && update({ q: text.trim() })}
          />
          <select className="input" aria-label="Result" value={state} onChange={(event) => update({ state: event.target.value })}>
            <option value="">Any result</option>
            {STATES.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label} ({counts[item.id]})
              </option>
            ))}
            <option value="deprecated">Rely on what is deprecated ({counts.deprecated})</option>
          </select>
        </div>
        <Banner>{error}</Banner>
        {data.items.length === 0 ? (
          <Empty>No endpoint matches these filters.</Empty>
        ) : (
          <div className="table-wrap">
            <table className="crypto-table policy-places">
              <thead>
                <tr>
                  <th>Endpoint</th>
                  <th>Result</th>
                  <th>What to do</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((item) => (
                  <tr key={`${item.network}-${item.location}-${item.protocol}`}>
                    <td>
                      <span className="mono">{item.location}</span>
                      <div className="muted small">{[PROTOCOL[item.protocol], item.device, item.network].filter(Boolean).join(" · ")}</div>
                    </td>
                    <td>
                      <span className={`pill state-pill state-${item.state}`}>{STATES.find((each) => each.id === item.state)!.label}</span>
                    </td>
                    <td className="policy-todo">
                      <Todo place={item} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pager state={paging} total={data.total} label="Endpoint pages" />
      </section>
    </div>
  );
}

function Todo({ place }: { place: PolicyPlace }) {
  if (!place.missing.length && !place.turnOff.length && !place.notes.length && !place.deprecated.length) return <span className="muted">Nothing</span>;
  return (
    <>
      {place.missing.length ? (
        <p>
          <strong>Has no allowed</strong> {place.missing.join(", ")}.
        </p>
      ) : null}
      {place.deprecated.length ? (
        <p>
          <strong>Relies on a deprecated</strong> {place.deprecated.join(", ")}.
        </p>
      ) : null}
      {place.turnOff.length ? <ChipRow label="Turn off" names={place.turnOff} /> : null}
      {place.notes.map((note) => (
        <p key={note}>{note}</p>
      ))}
    </>
  );
}

function OwnPolicyDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const { data, error } = useLoad(() => get<{ policy: OwnPolicy }>("/crypto/policy"), []);
  return (
    <Modal title="Your policy" onClose={onClose}>
      <Banner>{error}</Banner>
      {data ? <OwnPolicyForm policy={data.policy} onClose={onClose} onSaved={onSaved} /> : error ? null : <Empty>Loading your rules…</Empty>}
    </Modal>
  );
}

function OwnPolicyForm({ policy, onClose, onSaved }: { policy: OwnPolicy; onClose: () => void; onSaved: () => void }) {
  const [minTls, setMinTls] = useState(policy.minTls);
  const [minRsaBits, setMinRsaBits] = useState(String(policy.minRsaBits));
  const [banned, setBanned] = useState(policy.banned.join("\n"));
  const [postQuantum, setPostQuantum] = useState(policy.postQuantumKeyExchange);
  const [days, setDays] = useState(policy.maxCertificateDays ? String(policy.maxCertificateDays) : "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await put("/crypto/policy", {
        minTls,
        minRsaBits: Number(minRsaBits),
        banned: banned.split(/[\n,]/).map((item) => item.trim()).filter(Boolean),
        postQuantumKeyExchange: postQuantum,
        maxCertificateDays: Number(days || 0),
      });
      onSaved();
    } catch (failure) {
      setError(errorText(failure));
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(event) => void submit(event)}>
      <Banner>{error}</Banner>
      <div className="form-grid">
        <Field label="Oldest TLS version">
          <select value={minTls} onChange={(event) => setMinTls(event.target.value as OwnPolicy["minTls"])}>
            <option value="">Any</option>
            <option value="1.2">TLS 1.2</option>
            <option value="1.3">TLS 1.3</option>
          </select>
        </Field>
        <Field label="Smallest RSA key">
          <select value={minRsaBits} onChange={(event) => setMinRsaBits(event.target.value)}>
            <option value="0">Any</option>
            {[...new Set([2048, 3072, 4096, ...(policy.minRsaBits ? [policy.minRsaBits] : [])])]
              .sort((a, b) => a - b)
              .map((bits) => (
                <option key={bits} value={bits}>
                  {bits} bits
                </option>
              ))}
          </select>
        </Field>
        <Field label="Longest certificate, in days" hint="Of a server's own certificate, not a CA's. Empty: any.">
          <input type="number" min={1} max={3650} value={days} placeholder="Any" onChange={(event) => setDays(event.target.value)} />
        </Field>
        <label className="check wide">
          <input type="checkbox" checked={postQuantum} onChange={(event) => setPostQuantum(event.target.checked)} />
          <span>Key exchange must be post-quantum</span>
        </label>
        <div className="wide">
          <Field label="Banned algorithms" hint="One a line: a name or a family, with * for any letters. *-CBC, HMAC-SHA-1, RSA, 3DES*.">
            <textarea rows={5} value={banned} placeholder={"3DES*\n*-CBC\nHMAC-MD5"} onChange={(event) => setBanned(event.target.value)} />
          </Field>
        </div>
      </div>
      <div className="form-actions">
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          Save rules
        </button>
      </div>
    </form>
  );
}
