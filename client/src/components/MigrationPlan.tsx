import { Fragment, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { HOST_TYPE_LABEL } from "../lib/ai";
import { dayText } from "../lib/format";
import { errorText, get, put, query } from "../lib/api";
import { useKeepPage, usePageState } from "../lib/paging";
import { useSession } from "../lib/session";
import type { MigrationPlan, OwnPolicy, PlanItem, PlanMilestone, PlanPlatform, PlanSettings } from "../lib/types";
import { useLoad } from "../lib/useLoad";
import { EndpointDetail, HeldBy } from "./CryptoBits";
import { SiteLeftOut } from "./SharedFilters";
import { Banner, Empty, ExportLink, Field, Modal, Pager, Dash } from "./ui";

type Update = (changes: Record<string, string | undefined>) => void;

const due = (by: string | null) => (by === null ? "Now" : `By ${dayText(by)}`);
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** What to move to post-quantum cryptography, in what order, by when, and which upgrade moves the most (#187). */
export function MigrationPlanPanel({ params, update, aiOn }: { params: URLSearchParams; update: Update; /** Whether AI identification is on; null while that is not known. */ aiOn: boolean | null }) {
  const { isAdmin } = useSession();
  const paging = usePageState("");
  const { page, pageSize } = paging;
  const filters = {
    networkIds: params.get("networkId") ?? "",
    site: params.get("site") ?? "",
    step: params.get("step") ?? "",
    platform: params.get("platform") ?? "",
    only: params.get("only") ?? "",
    q: params.get("q") ?? "",
  };
  const [text, setText] = useState(filters.q);
  const [settings, setSettings] = useState(false);
  const [device, setDevice] = useState<PlanItem["device"]>(null);
  const { data, error, reload } = useLoad(() => get<MigrationPlan>(`/crypto/plan${query({ ...filters, page, pageSize })}`), [page, pageSize, ...Object.values(filters)]);
  useKeepPage(paging, data?.total);

  if (!data) return error ? <Banner>{error}</Banner> : <Empty>Working out the plan…</Empty>;
  const { summary } = data;
  if (summary.endpoints === 0) {
    return (
      <>
        <SiteLeftOut count={data.withoutDevice} />
        <Empty>Nothing to plan yet: no crypto scan has found TLS, SSH, or IKE here.</Empty>
      </>
    );
  }
  const tile = (only: string) => ({ active: filters.only === only, onClick: () => update({ only: filters.only === only ? undefined : only, step: undefined, platform: undefined }) });
  const filtered = Boolean(filters.step || filters.platform || filters.only || filters.q);
  const chosen = data.platforms.find((item) => item.key === filters.platform);
  return (
    <>
      <Banner>{error}</Banner>
      <SiteLeftOut count={data.withoutDevice} />
      <div className="plan-tiles" role="group" aria-label="The plan at a glance">
        <Tile {...tile("done")} value={summary.done} label="Ready" detail={`of ${plural(summary.endpoints, "endpoint")}: post-quantum already`} tone="ok" />
        <Tile {...tile("now")} value={summary.now} label="To fix now" detail="old versions and small keys, whatever quantum does" tone={summary.now > 0 ? "bad" : ""} />
        <Tile {...tile("exposed")} value={summary.exposed} label="Exposed to later decryption" detail={`recorded today, still secret in ${data.quantumYear}`} tone={summary.exposed > 0 ? "warn" : ""} />
        <Tile {...tile("priority")} value={summary.priority} label="On priority systems" detail="with the earlier dates, 2030 and 2031" tone={summary.priority > 0 ? "pq" : ""} />
      </div>
      {isAdmin || summary.priority > 0 ? (
        <div className="plan-basis">
          <p className="muted small">
            NerdPoll plans for a quantum computer in {data.quantumYear}. A priority system is one you mark, or one whose data must still be secret in 2030.
            {summary.priority === 0 ? " None is marked yet, so every date below is the last one." : ""}
          </p>
          {isAdmin ? (
            <button type="button" className="btn btn-small" onClick={() => setSettings(true)}>
              Priorities and secrecy
            </button>
          ) : null}
        </div>
      ) : null}

      <section className="crypto-section" aria-labelledby="plan-steps">
        <h3 id="plan-steps">The steps, in order</h3>
        <ol className="plan-steps">
          {data.milestones
            .filter((item) => item.total > 0)
            .map((item) => (
              <Milestone key={item.id} item={item} active={filters.step === item.id} onClick={() => update({ step: filters.step === item.id ? undefined : item.id, only: undefined, platform: undefined })} />
            ))}
        </ol>
      </section>

      <Platforms platforms={data.platforms} chosen={filters.platform || undefined} onChoose={(key) => update({ platform: key, step: undefined, only: undefined })} helper={aiOn ? "/cbom?tab=hosts" : aiOn === false ? "/devices?tab=hosts&foundBy=crypto" : null} />

      <section className="crypto-section" aria-labelledby="plan-items">
        <h3 id="plan-items">Endpoints ({data.total})</h3>
        <div className="toolbar filters">
          <input
            className="input grow"
            type="search"
            placeholder="Address, device, service, model, or version"
            aria-label="Search the plan"
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => event.key === "Enter" && update({ q: text.trim() })}
            onBlur={() => text.trim() !== filters.q && update({ q: text.trim() })}
          />
          <select className="input" aria-label="Step" value={filters.step} onChange={(event) => update({ step: event.target.value })}>
            <option value="">Any step</option>
            {data.milestones
              .filter((item) => item.total > 0)
              .map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title}
                </option>
              ))}
          </select>
          {filtered ? (
            <button
              type="button"
              className="btn btn-small btn-ghost"
              onClick={() => {
                setText("");
                update({ step: undefined, platform: undefined, only: undefined, q: undefined });
              }}
            >
              Clear filters
            </button>
          ) : null}
          <ExportLink end href={`/api/crypto/plan.csv${query(filters)}`} title="Every endpoint that matches these filters, with the inventory fields OMB M-23-02 asks for that NerdPoll knows" />
        </div>
        {filters.platform ? (
          <p className="row small">
            <span className="pill">
              Platform: {chosen ? platformName(chosen) : filters.platform}
              <button type="button" className="link-button" aria-label="Show every platform" onClick={() => update({ platform: undefined })}>
                ✕
              </button>
            </span>
          </p>
        ) : null}
        {data.items.length === 0 ? <Empty>No endpoint matches these filters.</Empty> : <Items items={data.items} quantumYear={data.quantumYear} onDevice={isAdmin ? setDevice : undefined} />}
        <Pager state={paging} total={data.total} label="Plan pages" />
      </section>
      {settings ? (
        <SettingsDialog
          onClose={() => setSettings(false)}
          onSaved={() => {
            setSettings(false);
            void reload();
          }}
        />
      ) : null}
      {device ? (
        <DeviceDialog
          device={device}
          onClose={() => setDevice(null)}
          onSaved={() => {
            setDevice(null);
            void reload();
          }}
        />
      ) : null}
    </>
  );
}

function Tile({ value, label, detail, tone, active, onClick }: { value: number; label: string; detail: string; tone: string; active: boolean; onClick: () => void }) {
  return (
    <button type="button" className={`crypto-stat${tone ? ` tone-${tone}` : ""}${active ? " active" : ""}`} aria-pressed={active} aria-label={`${label}: ${value}. Show them.`} onClick={onClick}>
      <strong>{value}</strong>
      <span className="crypto-stat-label">{label}</span>
      <span className="crypto-stat-detail">{detail}</span>
    </button>
  );
}

function Milestone({ item, active, onClick }: { item: PlanMilestone; active: boolean; onClick: () => void }) {
  const left = item.total - item.done;
  const earlier = item.priorityTotal > 0 && item.priorityBy !== item.by;
  return (
    <li className={`plan-step${left === 0 ? " done" : ""}`}>
      <button type="button" className={`plan-step-button${active ? " active" : ""}`} aria-pressed={active} aria-label={`${item.title}: ${item.done} of ${item.total} done. Show the ${left} left.`} onClick={onClick}>
        <span className="plan-step-head">
          <strong>{item.title}</strong>
          <span className={item.by === null && left > 0 ? "pill pill-bad" : "pill"}>{left === 0 ? "Done" : due(item.by)}</span>
        </span>
        <span className="meter" aria-hidden="true">
          <span style={{ width: `${Math.round((item.done / item.total) * 100)}%` }} />
        </span>
        <span className="plan-step-foot small">
          <span>
            {item.done} of {item.total} done
            {earlier ? ` · priority systems: ${item.priorityDone} of ${item.priorityTotal}, by ${dayText(item.priorityBy!)}` : ""}
          </span>
          <span className="muted">{item.source}</span>
        </span>
      </button>
    </li>
  );
}

const platformTitle = (item: PlanPlatform) => [item.vendor, item.model].filter(Boolean).join(" ") || (item.identified ? item.platform || (item.type ? HOST_TYPE_LABEL[item.type] : "") : "") || "Not a known device";
const platformName = (item: PlanPlatform) => [platformTitle(item), item.osVersion].filter(Boolean).join(" ");
/** Under a platform's name: its software, or how NerdPoll knows it. */
const platformDetail = (item: PlanPlatform) =>
  item.identified ? [item.type ? HOST_TYPE_LABEL[item.type] : "", platformTitle(item) === item.platform ? "" : item.platform].filter(Boolean).join(" · ") : [item.platform, item.osVersion].filter(Boolean).join(" ") || "Discovery has not polled it";

/** One row per vendor, model, and software version: an upgrade or a template change moves all of its endpoints at once. */
function Platforms({ platforms, chosen, onChoose, helper }: { platforms: PlanPlatform[]; chosen: string | undefined; onChoose: (key: string | undefined) => void; /** Where to find out what the unknown hosts are. */ helper: string | null }) {
  const [all, setAll] = useState(false);
  const open = platforms.filter((item) => item.done < item.endpoints);
  if (open.length === 0) return null;
  const shown = all ? open : open.slice(0, 6);
  return (
    <section className="crypto-section" aria-labelledby="plan-platforms">
      <h3 id="plan-platforms">Move many at once</h3>
      <p className="muted small">Devices with the same model and software change together. The ones that move the most come first.</p>
      <div className="table-wrap">
        <table className="crypto-table plan-platforms">
          <thead>
            <tr>
              <th>Platform</th>
              <th>Devices</th>
              <th>Endpoints left</th>
              <th>What is left</th>
              <th>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((item) => (
              <tr key={item.key} className={chosen === item.key ? "chosen" : undefined}>
                <td>
                  <strong>{platformTitle(item)}</strong>
                  <div className="muted small">{platformDetail(item)}</div>
                  {item.identified ? (
                    <span className="pill" title="A model suggested what these hosts are, and a person accepted it. NerdPoll does not poll them">
                      Identified, not polled
                    </span>
                  ) : null}
                  {helper && item.key === "unknown" ? (
                    <Link className="small" to={helper}>
                      Find out what they are
                    </Link>
                  ) : null}
                  {item.provenOn.length ? (
                    <div className="plan-proven small" title="NerdPoll saw another of these devices, on this software, take ML-KEM for the same protocol">
                      ML-KEM seen on {item.provenOn.join(", ")}
                    </div>
                  ) : null}
                </td>
                <td>{item.devices}</td>
                <td>
                  {item.endpoints - item.done} <span className="muted">of {item.endpoints}</span>
                </td>
                <td>
                  <ul className="plan-left small">
                    {item.steps.map((step) => (
                      <li key={step.id}>
                        <span className={step.by === null ? "plan-now" : "muted"}>{step.by === null ? "Now" : step.by.slice(0, 4)}</span>
                        <span>
                          {step.title} ({step.endpoints})
                        </span>
                      </li>
                    ))}
                  </ul>
                </td>
                <td className="actions">
                  <button type="button" className="btn btn-small" aria-label={`Show the endpoints of ${platformName(item)}`} onClick={() => onChoose(chosen === item.key ? undefined : item.key)}>
                    {chosen === item.key ? "Show all" : "Endpoints"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {open.length > 6 ? (
        <button type="button" className="btn btn-small plan-more" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${open.length} platforms`}
        </button>
      ) : null}
    </section>
  );
}

function Items({ items, quantumYear, onDevice }: { items: PlanItem[]; quantumYear: number; onDevice?: (device: PlanItem["device"]) => void }) {
  const [openRow, setOpenRow] = useState<number | null>(null);
  const [endpoint, setEndpoint] = useState<number | null>(null);
  return (
    <>
      <div className="table-wrap">
        <table className="crypto-table plan-items">
          <thead>
            <tr>
              <th>Endpoint</th>
              <th>Device</th>
              <th>Next step</th>
              <th>Due</th>
              <th>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => {
              const open = openRow === item.endpointId;
              const next = item.steps[0];
              return (
                <Fragment key={item.endpointId}>
                  <tr>
                    <td>
                      <button type="button" className="link-button mono" onClick={() => setEndpoint(item.endpointId)}>
                        {item.location}
                      </button>
                      <div className="muted small">{[item.service, item.networkName].filter(Boolean).join(" · ")}</div>
                    </td>
                    <td>
                      {item.device || item.heldBy.length > 0 ? <HeldBy device={item.device && { id: item.device.id, name: item.device.name, interface: item.interface }} heldBy={item.heldBy} /> : item.identified ? (
                        <span title="A model suggested it, and a person accepted it. NerdPoll does not poll this host">
                          {[item.identified.vendor, item.identified.product].filter(Boolean).join(" ") || item.identified.operatingSystem || HOST_TYPE_LABEL[item.identified.type]}
                          <span className="muted small ai-line">Identified, not polled</span>
                        </span>
                      ) : (
                        <Dash />
                      )}
                      <div className="chips tight plan-tags">
                        {item.exposed ? (
                          <span className="pill pill-warn" title={`Its data must stay secret for ${plural(item.secretYears, "year")}, past ${quantumYear}, and its key exchange can be broken then`}>
                            Exposed
                          </span>
                        ) : null}
                        {item.priority ? (
                          <span className="pill" title={item.priorityReason === "data" ? `Its data must stay secret for ${plural(item.secretYears, "year")}` : "Marked as a priority system"}>
                            Priority
                          </span>
                        ) : null}
                      </div>
                    </td>
                    <td>
                      {next ? (
                        <>
                          {next.title}
                          {item.steps.length > 1 ? <div className="muted small">then {plural(item.steps.length - 1, "more step")}</div> : null}
                        </>
                      ) : (
                        <span className="pill pill-ok">Ready</span>
                      )}
                    </td>
                    <td className="nowrap">{next ? next.by === null ? <span className="pill pill-bad">Now</span> : dayText(next.by) : <Dash />}</td>
                    <td className="actions">
                      {next || (item.device && onDevice) ? (
                        <button type="button" className="btn btn-small" aria-expanded={open} aria-label={`${open ? "Hide" : "Show"} the steps of ${item.location}`} onClick={() => setOpenRow(open ? null : item.endpointId)}>
                          {open ? "Hide" : "Steps"}
                        </button>
                      ) : null}
                    </td>
                  </tr>
                  {open ? (
                    <tr className="finding-more">
                      <td colSpan={5}>
                        <div className="plan-item-more">
                          <ol className="plan-item-steps">
                            {item.steps.map((step) => (
                              <li key={step.id}>
                                <strong>{step.title}</strong> <span className="muted small">{due(step.by)}</span>
                                <p className="small">{step.detail}</p>
                              </li>
                            ))}
                          </ol>
                          {item.device && onDevice ? (
                            <button type="button" className="btn btn-small" onClick={() => onDevice(item.device)}>
                              Priority of {item.device.name}
                            </button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {endpoint !== null ? <EndpointDetail endpointId={endpoint} onClose={() => setEndpoint(null)} /> : null}
    </>
  );
}

function SettingsDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const { data, error } = useLoad(async () => {
    const [settings, policy] = await Promise.all([get<PlanSettings>("/crypto/plan/settings"), get<{ policy: OwnPolicy }>("/crypto/policy")]);
    return { settings, quantumYear: policy.policy.quantumYear };
  }, []);
  return (
    <Modal title="Priorities and secrecy" onClose={onClose}>
      <Banner>{error}</Banner>
      {data ? <SettingsForm settings={data.settings} quantumYear={data.quantumYear} onClose={onClose} onSaved={onSaved} /> : error ? null : <Empty>Loading the priorities…</Empty>}
    </Modal>
  );
}

function SettingsForm({ settings, quantumYear, onClose, onSaved }: { settings: PlanSettings; quantumYear: number; onClose: () => void; onSaved: () => void }) {
  const [year, setYear] = useState(String(quantumYear));
  const [networks, setNetworks] = useState(settings.networks.map((network) => ({ ...network, years: network.secretYears ? String(network.secretYears) : "" })));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const change = (id: number, patch: { priority?: boolean; years?: string }) => setNetworks((current) => current.map((network) => (network.id === id ? { ...network, ...patch } : network)));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (Number(year) !== quantumYear) await put("/crypto/policy", { quantumYear: Number(year) });
      for (const network of networks) {
        const secretYears = Number(network.years || 0);
        const before = settings.networks.find((item) => item.id === network.id)!;
        if (before.priority !== network.priority || before.secretYears !== secretYears) await put(`/crypto/plan/networks/${network.id}`, { priority: network.priority, secretYears });
      }
      onSaved();
    } catch (failure) {
      setError(errorText(failure));
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(event) => void submit(event)}>
      <Banner>{error}</Banner>
      <p className="muted small">
        Someone who records encrypted traffic today can read it once a quantum computer exists. Say how long each network's data must stay secret, and NerdPoll shows which endpoints that reaches. Mark high value assets and high impact systems as
        priority: OMB M-26-15 gives them until the end of 2030 for key exchange and of 2031 for signatures.
      </p>
      <Field label="Plan for a quantum computer in" hint="2035 is the year NIST and NSM-10 plan for. An earlier year is more careful.">
        <input type="number" required min={2028} max={2060} value={year} onChange={(event) => setYear(event.target.value)} />
      </Field>
      <div className="table-wrap plan-settings">
        <table>
          <thead>
            <tr>
              <th>Network</th>
              <th>Priority system</th>
              <th>Secret for (years)</th>
            </tr>
          </thead>
          <tbody>
            {networks.map((network) => (
              <tr key={network.id}>
                <td>{network.name}</td>
                <td>
                  <input type="checkbox" aria-label={`${network.name} is a priority system`} checked={network.priority} onChange={(event) => change(network.id, { priority: event.target.checked })} />
                </td>
                <td>
                  <input className="input plan-years" type="number" min={0} max={100} placeholder="0" aria-label={`Years ${network.name}'s data stays secret`} value={network.years} onChange={(event) => change(network.id, { years: event.target.value })} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {settings.devices.length ? (
        <p className="muted small">
          Set apart from {settings.devices.length === 1 ? "its network" : "their networks"}: {settings.devices.map((device) => device.name).join(", ")}. Change a device in its row's <strong>Steps</strong>.
        </p>
      ) : (
        <p className="muted small">
          One device can differ from its network: open its <strong>Steps</strong> below.
        </p>
      )}
      <div className="form-actions">
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          Save priorities
        </button>
      </div>
    </form>
  );
}

function DeviceDialog({ device, onClose, onSaved }: { device: NonNullable<PlanItem["device"]>; onClose: () => void; onSaved: () => void }) {
  const { data, error } = useLoad(() => get<PlanSettings>("/crypto/plan/settings"), []);
  return (
    <Modal title={`Priority of ${device.name}`} onClose={onClose}>
      <Banner>{error}</Banner>
      {data ? <DeviceForm device={device} now={data.devices.find((item) => item.id === device.id)} onClose={onClose} onSaved={onSaved} /> : error ? null : <Empty>Loading the priorities…</Empty>}
    </Modal>
  );
}

function DeviceForm({ device, now, onClose, onSaved }: { device: NonNullable<PlanItem["device"]>; now: PlanSettings["devices"][number] | undefined; onClose: () => void; onSaved: () => void }) {
  const [priority, setPriority] = useState(now?.priority === null || now === undefined ? "" : String(now.priority));
  const [years, setYears] = useState(now?.secretYears === null || now === undefined ? "" : String(now.secretYears));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await put(`/crypto/plan/devices/${device.id}`, { priority: priority === "" ? null : priority === "true", secretYears: years === "" ? null : Number(years) });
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
        <Field label="Priority system">
          <select value={priority} onChange={(event) => setPriority(event.target.value)}>
            <option value="">As its network</option>
            <option value="true">Yes</option>
            <option value="false">No</option>
          </select>
        </Field>
        <Field label="Data stays secret for, in years" hint="Empty: as its network.">
          <input type="number" min={0} max={100} value={years} placeholder="As its network" onChange={(event) => setYears(event.target.value)} />
        </Field>
      </div>
      <div className="form-actions">
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          Save priority
        </button>
      </div>
    </form>
  );
}
