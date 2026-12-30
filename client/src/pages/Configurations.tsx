import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { AcceptButton, AcceptedFilter, AcceptedNote } from "../components/Acceptance";
import { Problems } from "../components/ConfigCard";
import { ClearFilters, SearchInput, SharedFilters } from "../components/SharedFilters";
import { Banner, ConfirmButton, Dash, Empty, ExportLink, Field, Modal, PageHead, Pager, useBusy, When } from "../components/ui";
import { useAddress, type ParamChanges } from "../lib/address";
import { del, errorText, get, post, put, query } from "../lib/api";
import { canSearch, coversText, searchedText, typedLines } from "../lib/configRules";
import { choicesOf, sharedIn } from "../lib/filters";
import { useKeepPage, usePaged, usePageState } from "../lib/paging";
import { useSession } from "../lib/session";
import type { ConfigResults, ConfigResultStatus, ConfigRule, ConfigRuleList, ConfigSearch, DeviceFilters, Network } from "../lib/types";
import { useLoad } from "../lib/useLoad";

const SEARCH_FILTERS = ["networkId", "site", "vendor", "platform", "role"] as const;
const RESULT_FILTERS = ["networkId", "site"] as const;
type Props = { params: URLSearchParams; update: (changes: ParamChanges) => void; networks: Network[] | undefined };

/** Search every device's configuration, and the rules they are checked against (#275), for anyone signed in. */
export function ConfigurationsPage() {
  const { params, update, open } = useAddress(["networkId", "site"]);
  const tab = params.get("tab") === "rules" ? "rules" : "search";
  const networks = useLoad(() => get<{ items: Network[] }>("/networks"), []);
  const props = { params, update, networks: networks.data?.items.filter((network) => network.kind === "devices") };
  return (
    <>
      <PageHead title="Configurations" docs="configurations" lead="Find a line in every device's newest backup, and check them against your rules. Secrets are masked first, and no device is changed." />
      <div className="tabs" role="tablist" aria-label="Configurations">
        {(["search", "rules"] as const).map((id) => (
          <button key={id} type="button" role="tab" id={`configs-tab-${id}`} aria-selected={id === tab} aria-controls={`configs-panel-${id}`} className={`tab${id === tab ? " active" : ""}`} onClick={() => open(id === "search" ? undefined : id)}>
            {id === "search" ? "Search" : "Rules"}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`configs-panel-${tab}`} aria-labelledby={`configs-tab-${tab}`} className="stack">
        <Banner>{networks.error}</Banner>
        {tab === "search" ? <SearchPanel {...props} /> : <RulesPanel {...props} />}
      </div>
    </>
  );
}

function SearchPanel({ params, update, networks }: Props) {
  const text = params.get("text") ?? "";
  const without = params.get("without") === "true" ? "true" : "";
  const shared = sharedIn(params, SEARCH_FILTERS);
  const paging = usePageState("");
  const ready = canSearch(text);
  const filters = { text, without, ...shared };
  const { data, error, loading, reload } = useLoad(
    () => (ready ? get<ConfigSearch>(`/configs/search${query({ ...filters, page: paging.page, pageSize: paging.pageSize })}`) : Promise.resolve(undefined)),
    [...Object.values(filters), paging.page, paging.pageSize],
  );
  useKeepPage(paging, data?.total);
  const filtered = Object.values(shared).some(Boolean);
  return (
    <section className="card">
      <div className="toolbar filters">
        <SearchInput value={text} label="Search configurations" placeholder="Part of a line, such as ntp server * for any" onSearch={(next) => update({ text: next })} />
        <select className="input" aria-label="Show" value={without} onChange={(event) => update({ without: event.target.value })}>
          <option value="">Devices with it</option>
          <option value="true">Devices without it</option>
        </select>
        <SharedFilters fields={SEARCH_FILTERS} values={shared} networks={networks} onChange={update} />
        <ClearFilters when={filtered} onClear={() => update(Object.fromEntries(SEARCH_FILTERS.map((field) => [field, undefined])))} />
        {ready ? <ExportLink end href={`/api/configs/search/export.csv${query(filters)}`} title="Every line that matches, on every device" /> : null}
      </div>
      <Banner>{error}</Banner>
      {!ready ? <Empty>{text ? "Type at least 2 characters besides *." : "Type part of a line. * stands for any characters."}</Empty> : null}
      {ready && !data && !error ? <Empty>Loading what matches…</Empty> : null}
      {ready && data ? (
        <div aria-busy={loading}>
          <p className="change-summary">
            <strong>{`${data.total.toLocaleString()} ${data.total === 1 ? "device" : "devices"} ${without ? "without it" : "with it"}`}</strong>
            {without || data.total === 0 ? "" : `, on ${data.lines.toLocaleString()} ${data.lines === 1 ? "line" : "lines"}`}. <span className="muted small">{searchedText(data)}</span>
          </p>
          {data.notSearched > 0 ? (
            <Banner kind="warn">
              {`NerdPoll has not read ${data.notSearched.toLocaleString()} ${data.notSearched === 1 ? "configuration" : "configurations"} yet. It keeps what it read, so the next search goes on from there. `}
              <button type="button" className="btn btn-small" onClick={() => void reload()}>
                Search again
              </button>
            </Banner>
          ) : null}
          {data.items.length === 0 ? <Empty>{data.searched + data.notSearched === 0 ? "No configuration backup to search. Turn on Back up configurations in a network, and scan it." : without ? "Every configuration searched has it." : "No configuration searched has it."}</Empty> : null}
          {data.items.length > 0 ? (
            <div className="table-wrap">
              <table className="config-matches" aria-label="Devices found">
                <thead>
                  <tr>
                    <th>Device</th>
                    {without ? null : <th>Lines</th>}
                    <th>Backup</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((item) => (
                    <tr key={item.device.id}>
                      <td>
                        <Link to={`/devices/${item.device.id}`}>{item.device.name}</Link>
                        <div className="small muted">{[item.device.networkName, item.device.site].filter(Boolean).join(", ")}</div>
                      </td>
                      {without ? null : (
                        <td className="config-found">
                          {item.lines.map((line) => (
                            <div key={line.line} className="config-row mono small">
                              <span className="config-ln">{line.line}</span>
                              {line.text}
                            </div>
                          ))}
                          {item.count > item.lines.length ? <div className="small muted">{`and ${(item.count - item.lines.length).toLocaleString()} more ${item.count - item.lines.length === 1 ? "line" : "lines"}`}</div> : null}
                        </td>
                      )}
                      <td className="small">
                        <When at={item.backup.takenAt} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          <Pager state={paging} total={data.total} label="Pages of devices found" />
        </div>
      ) : null}
    </section>
  );
}

const STATUS_LABEL: Record<ConfigResultStatus, string> = { breaks: "Breaks it", follows: "Follows it", nothing: "Nothing to check", unchecked: "Not checked" };
const STATUS_TONE: Record<ConfigResultStatus, string> = { breaks: "pill-bad", follows: "pill-ok", nothing: "", unchecked: "" };

function RulesPanel({ params, update, networks }: Props) {
  const { isAdmin } = useSession();
  // While NerdPoll checks after a change, the counts follow it.
  const [checking, setChecking] = useState(false);
  const rules = useLoad(
    async () => {
      const answer = await get<ConfigRuleList>("/configs/rules");
      setChecking(answer.checking);
      return answer;
    },
    [],
    checking ? 2_000 : 15_000,
  );
  const [saved, setSaved] = useState(0);
  const [editing, setEditing] = useState<ConfigRule | "new" | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const paged = usePaged(rules.data?.items, "");
  const changed = () => {
    setSaved((value) => value + 1);
    void rules.reload();
  };
  const remove = async (rule: ConfigRule) => {
    try {
      await del(`/configs/rules/${rule.id}`);
      setMessage({ kind: "ok", text: `Deleted ${rule.name}.` });
      if (params.get("ruleId") === String(rule.id)) update({ ruleId: undefined });
      changed();
    } catch (failure) {
      setMessage({ kind: "error", text: errorText(failure) });
    }
  };
  const show = (rule: ConfigRule, status: ConfigResultStatus) => update({ ruleId: String(rule.id), status: status === "breaks" ? undefined : status, accepted: undefined });
  const items = rules.data?.items;
  return (
    <>
      {message ? <Banner kind={message.kind}>{message.text}</Banner> : null}
      <section className="card" aria-labelledby="config-rules">
        <div className="card-head">
          <div>
            <h2 id="config-rules">Rules</h2>
            <p className="muted small">{checking ? "Checking the newest backups now…" : "NerdPoll checks each device's newest backup after a scan, and when a rule changes."}</p>
          </div>
          {isAdmin ? (
            <button type="button" className="btn btn-primary" onClick={() => setEditing("new")}>
              Add rule
            </button>
          ) : null}
        </div>
        <Banner>{rules.error}</Banner>
        {!items && !rules.error ? <Empty>Loading rules…</Empty> : null}
        {items?.length === 0 ? <Empty>{isAdmin ? "No rule yet. Add one for a line that every device must have, or must not have." : "No rule yet. An administrator adds them."}</Empty> : null}
        {items && items.length > 0 ? (
          <div className="table-wrap">
            <table className="config-rules" aria-label="Rules">
              <thead>
                <tr>
                  <th>Rule</th>
                  <th>Lines</th>
                  <th>Covers</th>
                  <th>Devices</th>
                  {isAdmin ? <th aria-label="Actions" /> : null}
                </tr>
              </thead>
              <tbody>
                {paged.shown.map((rule) => (
                  <tr key={rule.id}>
                    <td>
                      <strong>{rule.name}</strong> {rule.enabled ? null : <span className="pill">Off</span>}
                      {rule.description ? <div className="small muted">{rule.description}</div> : null}
                    </td>
                    <td className="small">
                      <RuleLines label="Must have" lines={rule.must} />
                      <RuleLines label="Must not have" lines={rule.mustNot} />
                      {rule.section ? (
                        <div>
                          In each <code>{rule.section}</code>
                        </div>
                      ) : null}
                    </td>
                    <td className="small">{coversText(rule)}</td>
                    <td className="small">
                      {rule.enabled ? (
                        <ul className="plain-list config-counts">
                          {(["breaks", "follows", "nothing", "unchecked"] as const).map((status) =>
                            rule.counts[status] > 0 || status === "breaks" ? (
                              <li key={status}>
                                <button type="button" className="link-button" onClick={() => show(rule, status)}>
                                  {rule.counts[status].toLocaleString()} {{ breaks: rule.counts.breaks === 1 ? "breaks it" : "break it", follows: rule.counts.follows === 1 ? "follows it" : "follow it", nothing: "with nothing to check", unchecked: "not checked" }[status]}
                                </button>
                              </li>
                            ) : null,
                          )}
                          {rule.counts.accepted > 0 ? <li className="muted">{rule.counts.accepted.toLocaleString()} accepted</li> : null}
                        </ul>
                      ) : (
                        <Dash />
                      )}
                    </td>
                    {isAdmin ? (
                      <td className="actions">
                        <button type="button" className="btn btn-small" onClick={() => setEditing(rule)}>
                          Edit
                        </button>
                        <ConfirmButton label="Delete" question={`Delete the rule ${rule.name}, with what was accepted by it? No device changes.`} onConfirm={() => remove(rule)} />
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        {items && items.length > 0 ? <Pager state={paged.state} total={paged.total} label="Rule pages" /> : null}
      </section>
      <ResultsCard key={saved} params={params} update={update} networks={networks} rules={items} checking={checking} onChanged={() => void rules.reload()} />
      {editing ? (
        <RuleDialog
          rule={editing === "new" ? null : editing}
          networks={networks}
          onClose={() => setEditing(null)}
          onSaved={(name) => {
            setEditing(null);
            setMessage({ kind: "ok", text: `Saved ${name}.` });
            changed();
          }}
        />
      ) : null}
    </>
  );
}

function RuleLines({ label, lines }: { label: string; lines: string[] }) {
  if (lines.length === 0) return null;
  return (
    <div>
      {label}
      <ul className="plain-list">
        {lines.map((line, at) => (
          <li key={at}>
            <code>{line}</code>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** How devices stand to the rules: those that break one, unless asked for others. */
function ResultsCard({ params, update, networks, rules, checking, onChanged }: Props & { rules: ConfigRule[] | undefined; checking: boolean; onChanged: () => void }) {
  const shared = sharedIn(params, RESULT_FILTERS);
  const asked = params.get("status") ?? "";
  const status = (asked in STATUS_LABEL ? asked : "breaks") as ConfigResultStatus;
  const [ruleId, deviceId, accepted] = ["ruleId", "deviceId", "accepted"].map((key) => params.get(key) ?? "") as [string, string, string];
  const paging = usePageState("");
  const [notDone, setNotDone] = useState("");
  const filters = { ruleId, deviceId, ...shared, status, accepted: status === "breaks" ? accepted : "" };
  const { data, error, reload } = useLoad(() => get<ConfigResults>(`/configs/rules/results${query({ ...filters, page: paging.page, pageSize: paging.pageSize })}`), [...Object.values(filters), paging.page, paging.pageSize], checking ? 2_000 : 15_000);
  useKeepPage(paging, data?.total);
  const device = useLoad(() => (deviceId ? get<{ device: { name: string } }>(`/devices/${deviceId}`) : Promise.resolve(undefined)), [deviceId]);
  const filtered = Boolean(shared.networkId || shared.site || ruleId || deviceId || asked || accepted);
  return (
    <section className="card" aria-labelledby="config-results">
      <h2 id="config-results">Devices</h2>
      <div className="toolbar filters">
        <select className="input" aria-label="Rule" value={ruleId} onChange={(event) => update({ ruleId: event.target.value })}>
          <option value="">Any rule</option>
          {(rules ?? []).map((rule) => (
            <option key={rule.id} value={rule.id}>
              {rule.name}
            </option>
          ))}
        </select>
        <select className="input" aria-label="Status" value={status} onChange={(event) => update({ status: event.target.value === "breaks" ? undefined : event.target.value })}>
          {(Object.keys(STATUS_LABEL) as ConfigResultStatus[]).map((value) => (
            <option key={value} value={value}>
              {STATUS_LABEL[value]}
            </option>
          ))}
        </select>
        <SharedFilters fields={RESULT_FILTERS} values={shared} networks={networks} onChange={update} />
        {status === "breaks" ? <AcceptedFilter value={accepted} onChange={(value) => update({ accepted: value })} /> : null}
        <ClearFilters when={filtered} onClear={() => update({ ruleId: undefined, deviceId: undefined, status: undefined, accepted: undefined, networkId: undefined, site: undefined })} />
        <ExportLink end href={`/api/configs/rules/results/export.csv${query(filters)}`} title="Every row the filters match, not only this page" />
      </div>
      {deviceId ? (
        <p className="row small">
          <span className="pill">
            Device: {device.data?.device.name ?? `#${deviceId}`}
            <button type="button" className="link-button" aria-label="Show every device" onClick={() => update({ deviceId: undefined })}>
              ✕
            </button>
          </span>
        </p>
      ) : null}
      {status === "unchecked" ? <p className="muted small">These have no configuration backup, or a new one that the next check reads. NerdPoll says nothing of whether they follow the rule.</p> : null}
      <Banner>{error || device.error || notDone}</Banner>
      {!data && !error ? <Empty>Loading devices…</Empty> : null}
      {data && data.items.length === 0 ? <Empty>{filtered ? "Nothing matches these filters." : rules?.some((rule) => rule.enabled) ? "No device that was checked breaks a rule." : "No rule is on, so nothing was checked."}</Empty> : null}
      {data && data.items.length > 0 ? (
        <div className="table-wrap">
          <table className="config-results" aria-label="Devices by rule">
            <thead>
              <tr>
                <th>Device</th>
                <th>Rule</th>
                <th>{status === "breaks" ? "Why" : "Status"}</th>
                <th>Checked</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((item) => (
                <tr key={item.key}>
                  <td>
                    <Link to={`/devices/${item.device.id}`}>{item.device.name}</Link>
                    <div className="small muted">{[item.device.networkName, item.device.site].filter(Boolean).join(", ")}</div>
                  </td>
                  <td>
                    {item.rule.name}
                    {item.status === "breaks" ? (
                      <div className="checks-accept">
                        <AcceptButton
                          source="config"
                          item={item}
                          about={`${item.device.name} breaks the rule ${item.rule.name}.`}
                          onChanged={() => {
                            void reload();
                            onChanged();
                          }}
                          onError={setNotDone}
                        />
                      </div>
                    ) : null}
                  </td>
                  <td className="small">
                    {item.status === "breaks" ? <Problems item={item} /> : <span className={`pill ${STATUS_TONE[item.status]}`}>{STATUS_LABEL[item.status]}</span>}
                    <AcceptedNote accepted={item.accepted} />
                  </td>
                  <td className="small">{item.checkedAt ? <When at={item.checkedAt} /> : <Dash />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {data ? <Pager state={paging} total={data.total} label="Pages of devices by rule" /> : null}
    </section>
  );
}

function RuleDialog({ rule, networks, onClose, onSaved }: { rule: ConfigRule | null; networks: Network[] | undefined; onClose: () => void; onSaved: (name: string) => void }) {
  const [form, setForm] = useState({
    name: rule?.name ?? "",
    description: rule?.description ?? "",
    must: rule?.must.join("\n") ?? "",
    mustNot: rule?.mustNot.join("\n") ?? "",
    section: rule?.section ?? "",
    networkId: rule?.networkId ? String(rule.networkId) : "",
    site: rule?.site ?? "",
    vendor: rule?.vendor ?? "",
    platform: rule?.platform ?? "",
    role: rule?.role ?? "",
    enabled: rule?.enabled ?? true,
  });
  const [error, setError] = useState("");
  const { busy, run } = useBusy();
  const values = useLoad(() => get<{ filters: DeviceFilters }>(`/devices/filters${query({ networkId: form.networkId })}`), [form.networkId]);
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm((now) => ({ ...now, [key]: value }));
  const [must, mustNot] = [typedLines(form.must), typedLines(form.mustNot)];
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const body = { ...form, must, mustNot, networkId: form.networkId ? Number(form.networkId) : null };
      try {
        await (rule ? put(`/configs/rules/${rule.id}`, body) : post("/configs/rules", body));
        onSaved(form.name.trim());
      } catch (failure) {
        setError(errorText(failure));
      }
    });
  };
  return (
    <Modal title={rule ? `Edit ${rule.name}` : "Add rule"} onClose={onClose}>
      <form onSubmit={submit} className="stack">
        <Field label="Name">
          <input value={form.name} onChange={(event) => set("name", event.target.value)} required maxLength={120} placeholder="Our NTP servers" />
        </Field>
        <Field label="Description (optional)" hint="Why the rule is there. Everyone can read it.">
          <input value={form.description} onChange={(event) => set("description", event.target.value)} maxLength={500} />
        </Field>
        <p className="muted small">
          One line each. A line must match from its first word to its last, in any case. <code>*</code> stands for any characters. Put <code>*</code> where a password or key would be.
        </p>
        <Field label="Must have">
          <textarea className="mono" rows={3} value={form.must} onChange={(event) => set("must", event.target.value)} spellCheck={false} placeholder={"ntp server 192.0.2.1*"} />
        </Field>
        <Field label="Must not have">
          <textarea className="mono" rows={3} value={form.mustNot} onChange={(event) => set("mustNot", event.target.value)} spellCheck={false} placeholder={"ip http server\nsnmp-server community *"} />
        </Field>
        <Field label="In each section (optional)" hint="The heading of a section, such as line vty *. Each one must follow the rule by the lines indented under it. A device without such a section has nothing to check.">
          <input className="mono" value={form.section} onChange={(event) => set("section", event.target.value)} maxLength={300} spellCheck={false} placeholder="line vty *" />
        </Field>
        <fieldset className="config-rule-scope">
          <legend>Devices it covers</legend>
          <Field label="Network">
            <select value={form.networkId} onChange={(event) => set("networkId", event.target.value)}>
              <option value="">All networks</option>
              {(networks ?? []).map((network) => (
                <option key={network.id} value={network.id}>
                  {network.name}
                </option>
              ))}
            </select>
          </Field>
          {(["site", "vendor", "platform", "role"] as const).map((field) => (
            <Field key={field} label={{ site: "Site", vendor: "Vendor", platform: "Platform", role: "Role" }[field]}>
              <select value={form[field]} onChange={(event) => set(field, event.target.value)}>
                <option value="">Any</option>
                {choicesOf(field, values.data?.filters, form[field])
                  .filter((choice) => choice.value !== "none")
                  .map((choice) => (
                    <option key={choice.value} value={choice.value}>
                      {choice.label}
                    </option>
                  ))}
              </select>
            </Field>
          ))}
        </fieldset>
        <label className="check">
          <input type="checkbox" checked={form.enabled} onChange={(event) => set("enabled", event.target.checked)} />
          <span>Check devices by this rule</span>
        </label>
        <Banner>{error}</Banner>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || !form.name.trim() || must.length + mustNot.length === 0}>
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
