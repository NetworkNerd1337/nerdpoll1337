import { Fragment, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { HeldBy } from "./CryptoBits";
import { CLUE_LABEL, FOUND_BY, HOST_FILTER_LABEL, HOST_STATUS, HOST_TYPE_LABEL } from "../lib/ai";
import type { ParamChanges } from "../lib/address";
import { del, errorText, get, post, put, query } from "../lib/api";
import { useKeepPage, usePageState } from "../lib/paging";
import { useSession } from "../lib/session";
import type { AiFoundBy, AiHost, AiHosts, AiHostStatus, AiHostType, AiIdentity, AiRun, AiState, Network, Paged } from "../lib/types";
import { useLoad } from "../lib/useLoad";
import { BasisPill, ConfidencePill, HostStatusPill } from "./AiBits";
import { Banner, ConfirmButton, Empty, Field, Modal, Pager, StatusPill, useBusy, When } from "./ui";

type Update = (changes: ParamChanges) => void;

const keyOf = (host: { networkId: number; address: string }) => `${host.networkId} ${host.address}`;
const hosts = (count: number) => `${count} ${count === 1 ? "host" : "hosts"}`;
const STATUSES = Object.keys(HOST_STATUS) as AiHostStatus[];
const WAYS = Object.keys(FOUND_BY) as AiFoundBy[];

/**
 * Hosts NerdPoll knows of and does not poll (#199, #238, #259): what a person named each, by hand or from an IP plan
 * (#260), and, while AI identification is on, what a model takes it for. Off, nothing here speaks of a model. The
 * Devices page has them all (`everywhere`), with a network and a way found to choose; the CBOM page those of crypto scans.
 */
export function UnknownHostsPanel({ params, update, state, onState, everywhere = false }: { params: URLSearchParams; update: Update; state: AiState; onState: () => Promise<void>; everywhere?: boolean }) {
  const { isAdmin } = useSession();
  const paging = usePageState("");
  const { page, pageSize } = paging;
  const filters = { networkId: params.get("networkId") ?? "", foundBy: everywhere ? (params.get("foundBy") ?? "") : "crypto", status: params.get("status") ?? "", q: params.get("q") ?? "" };
  const networks = useLoad(() => (everywhere ? get<{ items: Network[] }>("/networks") : Promise.resolve(undefined)), [everywhere]);
  const [text, setText] = useState(filters.q);
  const [message, setMessage] = useState<{ kind: "ok" | "error" | "info"; text: string } | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [openRow, setOpenRow] = useState("");
  const [preview, setPreview] = useState<AiHost | null>(null);
  const [naming, setNaming] = useState<AiHost | null>(null);
  const { busy, run } = useBusy();
  const active = state.run;
  const { data, error, reload } = useLoad(() => get<AiHosts>(`/ai/hosts${query({ ...filters, page, pageSize })}`), [page, pageSize, ...Object.values(filters)], active ? 2000 : undefined);
  useKeepPage(paging, data?.total);
  const provider = state.enabled ? state.provider : null;
  const aiOn = provider !== null;

  // The run's progress; when it ends, its result, also of one that ended before its progress was ever shown.
  const [followed, setFollowed] = useState(active?.id ?? 0);
  const [ended, setEnded] = useState<AiRun | null>(null);
  const activeId = active?.id ?? 0;
  useEffect(() => {
    if (!activeId) return undefined;
    setFollowed(activeId);
    const timer = window.setInterval(() => void onState(), 2000);
    return () => window.clearInterval(timer);
  }, [activeId, onState]);
  useEffect(() => {
    if (!followed || followed === activeId) return;
    setFollowed(0);
    void reload();
    void get<Paged<AiRun>>("/ai/runs?pageSize=10").then(
      ({ items }) => setEnded(items.find((item) => item.id === followed) ?? null),
      () => undefined,
    );
  }, [followed, activeId, reload]);
  // A filter or another page takes the ticks away: what is decided on is what is shown.
  useEffect(() => setPicked(new Set()), [page, pageSize, filters.networkId, filters.foundBy, filters.status, filters.q]);

  const act = (work: () => Promise<string>) =>
    run(async () => {
      setMessage(null);
      setEnded(null);
      try {
        setMessage({ kind: "ok", text: await work() });
        await reload();
      } catch (failure) {
        setMessage({ kind: "error", text: errorText(failure) });
      }
    });
  const identify = (body: { networkId?: number; foundBy?: string; hosts?: { networkId: number; address: string }[]; again?: boolean }) =>
    run(async () => {
      setMessage(null);
      setEnded(null);
      try {
        const { run: started, left } = await post<{ run: AiRun; left: number }>("/ai/identify", body);
        if (left > 0) setMessage({ kind: "info", text: `${left} more ${left === 1 ? "host is" : "hosts are"} left for the next run. Setup has the most at a time.` });
        await onState();
        setFollowed(started.id);
      } catch (failure) {
        setMessage({ kind: "error", text: errorText(failure) });
      }
    });
  const decide = (host: AiHost, decision: "accept" | "reject") =>
    act(async () => {
      await put(`/ai/identities/${host.identity!.id}`, { decision });
      return decision === "accept" ? `Accepted: ${host.address} is ${host.identity!.name}. NerdPoll shows it by that name now.` : `Rejected the suggestion for ${host.address}.`;
    });
  const decideAll = (decision: "accept" | "reject") =>
    act(async () => {
      const { decided } = await post<{ decided: number }>("/ai/identities/decide", { ids: [...picked], decision });
      setPicked(new Set());
      return `${decision === "accept" ? "Accepted" : "Rejected"} ${decided} ${decided === 1 ? "suggestion" : "suggestions"}.`;
    });

  const takePlanned = (body: object) =>
    act(async () => {
      const { taken } = await post<{ taken: number }>("/ai/hosts/planned", body);
      return taken === 1 ? "Took 1 planned name. NerdPoll shows the host by it now." : `Took ${taken} planned names. NerdPoll shows the hosts by them now.`;
    });

  if (!data) return error ? <Banner>{error}</Banner> : <Empty>Loading the unknown hosts…</Empty>;
  const { counts, toAsk, plannedNames } = data;
  const all = Object.values(counts).reduce((sum, count) => sum + count, 0);
  const filtered = Boolean(filters.status || filters.q || (everywhere && (filters.foundBy || filters.networkId)));
  if (all === 0 && data.total === 0 && !filtered) {
    return (
      <Empty>
        {everywhere ? (
          <p>
            No unknown host here. Every address NerdPoll knows of belongs to a device it polls, or no scan has run yet. To find the hosts on your switches&apos; ports, turn on <strong>Collect endpoints</strong> in a <Link to="/networks">network</Link>.
          </p>
        ) : (
          <p>
            No unknown host here. Every address where a crypto scan found TLS, SSH, or IKE belongs to a device NerdPoll polls, or no crypto scan has run yet. <Link to="/devices?tab=hosts">Devices</Link> has those that discovery found.
          </p>
        )}
      </Empty>
    );
  }
  const waiting = toAsk.first;
  const undecided = toAsk.again;
  const thin = counts.new + counts.failed - waiting - plannedNames.spared;
  const open = aiOn ? data.items.filter((host) => host.identity?.status === "suggested" && !isPolled(host)) : [];
  const destination = !provider ? "" : provider.leaves ? `Their clues go to ${provider.label} and leave your network` : `${provider.label} runs on your network, so nothing leaves it`;
  const scope = { ...(filters.networkId ? { networkId: Number(filters.networkId) } : {}), ...(filters.foundBy ? { foundBy: filters.foundBy } : {}) };
  const aside = plannedNames.offered - plannedNames.ready;
  const tile = (status: AiHostStatus | "unnamed" | "planned") => ({
    active: filters.status === status,
    onClick: () => {
      // The tiles count the whole network, so a search must not hide some of what they show.
      setText("");
      update({ status: filters.status === status ? undefined : status, q: undefined });
    },
  });

  return (
    <>
      <Banner>{error}</Banner>
      <div className="ai-head">
        <p className="muted small">
          {everywhere ? "NerdPoll knows of these addresses and polls no device there: neighbors, hosts on switch ports, addresses that take no SNMP or SSH, and what crypto scans found." : "Crypto scans found these addresses, and NerdPoll polls no device there."}{" "}
          {provider ? (
            <>
              <strong>{provider.model}</strong> on {provider.label} can suggest what each one is. A suggestion counts only after you accept it.
            </>
          ) : (
            "Name the ones you know, and the Map, device pages, and NerdGram's diagrams show the name."
          )}
          {everywhere ? null : (
            <>
              {" "}
              <Link to={`/devices${query({ tab: "hosts", networkId: filters.networkId })}`}>Devices</Link> has the hosts that discovery found, too.
            </>
          )}
        </p>
        {isAdmin && (aiOn || plannedNames.ready > 0) ? (
          <div className="ai-head-actions">
            {plannedNames.ready > 0 ? (
              <ConfirmButton
                className="btn"
                label="Use every planned name"
                question={`Name ${hosts(plannedNames.ready)} as NerdGram's IP plans do?${aside > 0 ? ` ${aside} more ${aside === 1 ? "is" : "are"} left out, because the MAC address seen is not the planned one or two plans disagree.` : ""}`}
                disabled={busy}
                onConfirm={() => takePlanned({ ...scope, ...(filters.q ? { q: filters.q } : {}) })}
              />
            ) : null}
            {provider ? (
              <>
                {waiting > 0 ? (
                  <ConfirmButton
                    className="btn btn-primary"
                    label={`Identify ${hosts(Math.min(waiting, state.maxHosts))}`}
                    question={`Ask ${provider.model} about ${hosts(Math.min(waiting, state.maxHosts))}? ${destination}. IP addresses are masked.${waiting > state.maxHosts ? ` ${waiting - state.maxHosts} more ${waiting - state.maxHosts === 1 ? "is" : "are"} left for the next run.` : ""}`}
                    disabled={busy || active !== null}
                    onConfirm={() => identify(scope)}
                  />
                ) : undecided > 0 ? (
                  <ConfirmButton
                    className="btn"
                    label="Ask again"
                    question={`Ask ${provider.model} again about ${hosts(Math.min(undecided, state.maxHosts))} that nobody has decided on? New answers replace the old ones. ${destination}.`}
                    disabled={busy || active !== null}
                    onConfirm={() => identify({ ...scope, again: true })}
                  />
                ) : null}
                <Link className="btn" to="/settings#ai">
                  Setup
                </Link>
              </>
            ) : null}
          </div>
        ) : null}
      </div>
      {active ? <Progress run={active} canCancel={isAdmin} onCancel={() => act(async () => (await post(`/ai/runs/${active.id}/cancel`), await onState(), "Stopped the run. What it had learned stays."))} /> : null}
      {message ? <Banner kind={message.kind}>{message.text}</Banner> : null}
      {ended && !active ? <RunResult run={ended} /> : null}

      <div className="plan-tiles ai-counts" role="group" aria-label="Unknown hosts at a glance">
        {aiOn ? null : <Tile {...tile("unnamed")} value={all - counts.accepted} label={HOST_FILTER_LABEL.unnamed} detail="nobody has said what they are" tone="" />}
        {plannedNames.offered > 0 || filters.status === "planned" ? <Tile {...tile("planned")} value={plannedNames.offered} label={HOST_FILTER_LABEL.planned} detail={aside > 0 ? `${aside} to look at first` : "a name waits for you"} tone={plannedNames.offered > 0 ? "pq" : ""} /> : null}
        {aiOn ? (
          <>
            <Tile {...tile("new")} value={counts.new} label="Not asked yet" detail={thin === 0 ? "no model has looked at them" : `${thin === counts.new ? "" : `${thin} with `}too little to go by`} tone="" />
            <Tile {...tile("suggested")} value={counts.suggested} label="To decide" detail="a suggestion waits for you" tone={counts.suggested > 0 ? "pq" : ""} />
          </>
        ) : null}
        <Tile {...tile("accepted")} value={counts.accepted} label={aiOn ? "Accepted" : HOST_FILTER_LABEL.accepted} detail="shown by these names" tone={counts.accepted > 0 ? "ok" : ""} />
        {aiOn ? <Tile {...tile("unknown")} value={counts.unknown} label="Could not tell" detail="the clues say too little" tone={counts.unknown > 0 ? "warn" : ""} /> : null}
      </div>

      <div className="toolbar filters">
        <input
          className="input grow"
          type="search"
          placeholder={everywhere ? "Address, switch, port, maker, product, or type" : "Address, network, maker, product, or type"}
          aria-label="Search the unknown hosts"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => event.key === "Enter" && update({ q: text.trim() })}
          onBlur={() => text.trim() !== filters.q && update({ q: text.trim() })}
        />
        <select className="input" aria-label="Status" value={filters.status} onChange={(event) => update({ status: event.target.value })}>
          <option value="">Any status</option>
          {aiOn ? <option value="planned">{HOST_FILTER_LABEL.planned}</option> : null}
          {(aiOn ? STATUSES.map((status) => [status, HOST_STATUS[status].label] as const) : Object.entries(HOST_FILTER_LABEL)).map(([status, label]) => (
            <option key={status} value={status}>
              {label}
            </option>
          ))}
        </select>
        {everywhere ? (
          <>
            <select className="input" aria-label="Found by" value={filters.foundBy} onChange={(event) => update({ foundBy: event.target.value })}>
              <option value="">Found any way</option>
              {WAYS.map((way) => (
                <option key={way} value={way}>
                  {FOUND_BY[way].label}
                </option>
              ))}
            </select>
            <select className="input" aria-label="Network" value={filters.networkId} onChange={(event) => update({ networkId: event.target.value })}>
              <option value="">All networks</option>
              {(networks.data?.items ?? [])
                .filter((network) => network.kind === "devices")
                .map((network) => (
                  <option key={network.id} value={network.id}>
                    {network.name}
                  </option>
                ))}
            </select>
          </>
        ) : null}
        {filtered ? (
          <button
            type="button"
            className="btn btn-small btn-ghost"
            onClick={() => {
              setText("");
              update({ status: undefined, q: undefined, ...(everywhere ? { foundBy: undefined, networkId: undefined } : {}) });
            }}
          >
            Clear filters
          </button>
        ) : null}
      </div>
      {isAdmin && open.length > 0 ? (
        <div className="ai-bulk">
          <label className="check">
            <input type="checkbox" checked={open.every((host) => picked.has(host.identity!.id))} onChange={(event) => setPicked(event.target.checked ? new Set(open.map((host) => host.identity!.id)) : new Set())} />
            <span>Select the {open.length === 1 ? "suggestion" : `${open.length} suggestions`} on this page</span>
          </label>
          <button type="button" className="btn btn-small" disabled={busy || picked.size === 0} onClick={() => void decideAll("accept")}>
            Accept selected{picked.size > 0 ? ` (${picked.size})` : ""}
          </button>
          <button type="button" className="btn btn-small" disabled={busy || picked.size === 0} onClick={() => void decideAll("reject")}>
            Reject selected
          </button>
        </div>
      ) : null}

      {data.items.length === 0 ? (
        <Empty>No host matches these filters.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="crypto-table ai-table">
            <thead>
              <tr>
                <th>Host</th>
                <th>What it is</th>
                <th>Status</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((host) => {
                const shown = openRow === keyOf(host);
                const { identity } = host;
                const waits = aiOn && identity?.status === "suggested" && !isPolled(host);
                const named = identity?.status === "accepted";
                return (
                  <Fragment key={keyOf(host)}>
                    <tr>
                      <td>
                        <div className="ai-host">
                          {isAdmin && open.length > 0 ? (
                            waits ? (
                              <input
                                type="checkbox"
                                aria-label={`Select the suggestion for ${host.address}`}
                                checked={picked.has(identity.id)}
                                onChange={(event) =>
                                  setPicked((now) => {
                                    const next = new Set(now);
                                    if (event.target.checked) next.add(identity.id);
                                    else next.delete(identity.id);
                                    return next;
                                  })
                                }
                              />
                            ) : (
                              <span className="ai-no-check" aria-hidden="true" />
                            )
                          ) : null}
                          <div>
                            <strong className="mono">{host.address}</strong>
                            <div className="muted small">
                              {host.networkName} · {host.foundBy.map((way) => (way === "crypto" ? `${host.ports} ${host.ports === 1 ? "port" : "ports"} in a crypto scan` : FOUND_BY[way].short)).join(", ")}
                            </div>
                            {host.connectedTo ? (
                              <div className="muted small">
                                On <Link to={`/devices/${host.connectedTo.deviceId}`}>{host.connectedTo.device}</Link>
                                {host.connectedTo.interface ? ` ${host.connectedTo.interface}` : ""}
                                {host.connectedTo.vlan ? `, VLAN ${host.connectedTo.vlan}` : ""}
                              </div>
                            ) : null}
                          </div>
                        </div>
                      </td>
                      <td>
                        <WhatItIs host={host} aiOn={aiOn} busy={busy} onTake={isAdmin ? (planPath) => void takePlanned({ host: { networkId: host.networkId, address: host.address, planPath } }) : undefined} />
                      </td>
                      <td>{isPolled(host) ? <span className="pill">Polled device</span> : <HostStatusPill status={host.status} source={identity?.source ?? "ai"} aiOn={aiOn} />}</td>
                      <td className="actions wrap">
                        {isAdmin && waits ? (
                          <>
                            <button type="button" className="btn btn-small btn-primary" disabled={busy} aria-label={`Accept the suggestion for ${host.address}`} onClick={() => void decide(host, "accept")}>
                              Accept
                            </button>
                            <button type="button" className="btn btn-small" disabled={busy} aria-label={`Correct the suggestion for ${host.address}`} onClick={() => setNaming(host)}>
                              Correct
                            </button>
                            <button type="button" className="btn btn-small" disabled={busy} aria-label={`Reject the suggestion for ${host.address}`} onClick={() => void decide(host, "reject")}>
                              Reject
                            </button>
                          </>
                        ) : null}
                        {isAdmin && !waits && !named && !isPolled(host) ? (
                          <button type="button" className="btn btn-small" disabled={busy} aria-label={`Name ${host.address}`} onClick={() => setNaming(host)}>
                            Name this host
                          </button>
                        ) : null}
                        <button type="button" className="btn btn-small" aria-expanded={shown} aria-label={`${shown ? "Hide" : "Show"} the clues of ${host.address}`} onClick={() => setOpenRow(shown ? "" : keyOf(host))}>
                          {shown ? "Hide" : "Clues"}
                        </button>
                      </td>
                    </tr>
                    {shown ? (
                      <tr className="finding-more">
                        <td colSpan={4}>
                          <HostDetail
                            host={host}
                            aiOn={aiOn}
                            isAdmin={isAdmin}
                            busy={busy || active !== null}
                            onPreview={() => setPreview(host)}
                            onAsk={() => void identify({ hosts: [{ networkId: host.networkId, address: host.address }] })}
                            onCorrect={() => setNaming(host)}
                            onForget={() =>
                              act(async () => {
                                await del(`/ai/identities/${identity!.id}`);
                                return named ? `Forgot the name of ${host.address}.` : `Forgot what was suggested for ${host.address}.`;
                              })
                            }
                          />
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
      <Pager state={paging} total={data.total} label="Unknown host pages" />
      {isAdmin && everywhere ? <DrawSwitch on={state.drawAccepted} onSaved={onState} /> : null}
      {aiOn ? <Runs newest={active?.id ?? ended?.id ?? 0} /> : null}
      {preview && provider ? <PreviewDialog host={preview} provider={provider} onClose={() => setPreview(null)} /> : null}
      {naming ? (
        <NameDialog
          host={naming}
          aiOn={aiOn}
          onClose={() => setNaming(null)}
          onSaved={(identity) => {
            setMessage({ kind: "ok", text: `${identity.source === "ai" || identity.corrected ? "Accepted" : "Named"}: ${naming.address} is ${identity.name}. NerdPoll shows it by that name now.` });
            setNaming(null);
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

/** The names of an IP plan: who to believe is the person's choice, so two that differ are both there. */
function PlannedNames({ host, busy, onTake }: { host: AiHost; busy: boolean; onTake?: (planPath: string) => void }) {
  const taken = host.identity?.status === "accepted" ? host.identity : null;
  // The name it has already says where it came from.
  const others = host.planned.filter((item) => !taken || item.name.toLowerCase() !== taken.name.toLowerCase());
  if (others.length === 0) return null;
  return (
    <div className="ai-planned small">
      {host.planDiffers ? <span className="pill pill-warn">The plan has another name now</span> : null}
      {host.offer === "conflict" ? <span className="pill pill-warn">Two plans disagree</span> : null}
      {others.map((item) => (
        <div key={item.planPath}>
          <span>
            <strong>{item.name}</strong> <span className="muted">from the IP plan {item.planName || item.planPath}</span>
          </span>
          {item.macDiffers ? (
            <span className="ai-line">
              Planned with MAC address <span className="mono">{item.mac}</span>, seen with <span className="mono">{host.mac}</span>. It may be another host.
            </span>
          ) : null}
          {onTake ? (
            <button type="button" className="btn btn-small" disabled={busy} aria-label={`Use the name ${item.name} for ${host.address}`} onClick={() => onTake(item.planPath)}>
              Use this name
            </button>
          ) : null}
        </div>
      ))}
    </div>
  );
}

function WhatItIs({ host, aiOn, busy, onTake }: { host: AiHost; aiOn: boolean; busy: boolean; onTake?: (planPath: string) => void }) {
  const planned = <PlannedNames host={host} busy={busy} onTake={onTake} />;
  const { device } = host;
  // Without a model, only what a person said counts.
  const identity = aiOn || host.identity?.status === "accepted" ? host.identity : null;
  if (host.heldBy.length > 0) {
    return (
      <span>
        <HeldBy device={null} heldBy={host.heldBy} />
        <span className="muted small ai-line">Nobody has to be asked: polled devices share this address.</span>
      </span>
    );
  }
  if (device) {
    return (
      <span>
        An address of <HeldBy device={device} heldBy={[]} />
        <span className="muted small ai-line">Nobody has to be asked: one of its interfaces has it.</span>
      </span>
    );
  }
  if (!identity) {
    return host.planned.length > 0 ? planned : (
      <span className="muted">
        Not known
        {host.thin && aiOn ? <span className="small ai-line">{host.clues.length > 0 ? "Too little to go by, so a run leaves it out. You can still ask about it alone." : "NerdPoll knows only its address."}</span> : null}
      </span>
    );
  }
  if (identity.status === "unknown" || identity.status === "failed") return host.planned.length > 0 ? planned : <span className="muted small">{identity.reason || "The clues do not say."}</span>;
  // A planned name comes before a model's suggestion.
  const first = identity.status === "accepted" ? null : planned;
  return (
    <>
      {first}
      <div className={identity.status === "rejected" ? "ai-rejected" : undefined}>
        <strong>{identity.name === identity.type ? HOST_TYPE_LABEL[identity.type] : identity.name}</strong>
        <div className="muted small">{[identity.plannedName && identity.type === "other" ? "" : HOST_TYPE_LABEL[identity.type], identity.plannedName ? [identity.vendor, identity.product].filter(Boolean).join(" ") : "", identity.operatingSystem !== identity.name ? identity.operatingSystem : ""].filter(Boolean).join(" · ")}</div>
        <div className="chips tight">
          {identity.source === "ai" ? <BasisPill named={identity.named} /> : <span className="pill">{identity.corrected && identity.source === "person" ? "Corrected by hand" : `${identity.by[0]!.toUpperCase()}${identity.by.slice(1)}`}</span>}
          {identity.status === "suggested" ? <ConfidencePill confidence={identity.confidence} /> : null}
          {identity.outdated ? (
            <span className="pill pill-warn" title="A later scan found something else at this address than this answer goes by">
              Clues changed since
            </span>
          ) : null}
        </div>
      </div>
      {first ? null : planned}
    </>
  );
}

/** Whether identified hosts are drawn. It holds for every name, whoever or whatever gave it (#259). */
function DrawSwitch({ on, onSaved }: { on: boolean; onSaved: () => Promise<void> }) {
  const [error, setError] = useState("");
  const { busy, run } = useBusy();
  const save = (drawAccepted: boolean) =>
    run(async () => {
      setError("");
      try {
        await put("/ai/settings", { drawAccepted });
        await onSaved();
      } catch (failure) {
        setError(errorText(failure));
      }
    });
  return (
    <div className="ai-draw">
      <Banner>{error}</Banner>
      <label className="check">
        <input type="checkbox" checked={on} disabled={busy} onChange={(event) => void save(event.target.checked)} />
        <span>
          Draw identified hosts
          <small className="muted ai-check-hint">On the Map, in NerdGram&apos;s diagrams, and in the topology for other apps, marked as identified and not polled.</small>
        </span>
      </label>
    </div>
  );
}

/** The address is on an interface of a polled device, or of several. */
const isPolled = (host: AiHost) => host.device !== null || host.heldBy.length > 0;

function HostDetail({ host, aiOn, isAdmin, busy, onPreview, onAsk, onCorrect, onForget }: { host: AiHost; aiOn: boolean; isAdmin: boolean; busy: boolean; onPreview: () => void; onAsk: () => void; onCorrect: () => void; onForget: () => void }) {
  const identity = aiOn || host.identity?.status === "accepted" ? host.identity : null;
  // Named by hand or in a plan: no model is asked about it.
  const mayAsk = aiOn && !isPolled(host) && host.clues.length > 0 && host.planned.length === 0 && (identity?.source ?? "ai") === "ai";
  const cited = new Set(identity?.cited.map((clue) => clue.text));
  const answered = identity && identity.status !== "failed";
  return (
    <div className="ai-detail">
      {answered && identity.reason ? (
        <div>
          <h4>Why</h4>
          <p className="small">{identity.reason}</p>
        </div>
      ) : null}
      <div>
        <h4>What NerdPoll knows about it</h4>
        <ul className="ai-clues small">
          {host.clues.map((clue) => (
            <li key={clue.id} className={cited.has(clue.text) ? "cited" : undefined}>
              <span className="pill">{CLUE_LABEL[clue.kind] ?? clue.kind}</span>
              <span className="ai-clue-text">{clue.text}</span>
              {cited.has(clue.text) ? <span className="ai-cited">The answer goes by this</span> : null}
            </li>
          ))}
          {host.clues.length === 0 ? <li className="muted">Its address, and nothing that says what it is.</li> : null}
        </ul>
      </div>
      {identity ? (
        <p className="muted small ai-made">
          {identity.model ? (
            <>
              {identity.model} on {identity.provider} answered <When at={identity.madeAt} />.
            </>
          ) : (
            `${identity.by[0]!.toUpperCase()}${identity.by.slice(1)}.`
          )}
          {identity.decidedAt ? (
            <>
              {" "}
              {identity.decidedBy} {identity.status !== "accepted" ? "rejected" : identity.source === "ai" ? "accepted" : identity.source === "plan" ? "took" : "named"} it <When at={identity.decidedAt} />.
            </>
          ) : null}
        </p>
      ) : null}
      <div className="ai-actions">
        {!mayAsk ? null : (
          <button type="button" className="btn btn-small" onClick={onPreview}>
            See what is sent
          </button>
        )}
        {isAdmin && mayAsk ? (
          <button type="button" className="btn btn-small" disabled={busy} onClick={onAsk}>
            {identity ? "Ask again" : "Identify this host"}
          </button>
        ) : null}
        {isAdmin && identity?.status === "accepted" ? (
          <button type="button" className="btn btn-small" disabled={busy} onClick={onCorrect}>
            Correct
          </button>
        ) : null}
        {isAdmin && identity ? <ConfirmButton label="Forget" question={identity.status === "accepted" ? `Forget the name of ${host.address}? The host is not named again.` : `Forget what was suggested for ${host.address}, and any decision on it? The host counts as not asked yet.`} disabled={busy} onConfirm={onForget} /> : null}
      </div>
    </div>
  );
}

function Progress({ run, canCancel, onCancel }: { run: AiRun; canCancel: boolean; onCancel: () => unknown }) {
  return (
    <div className="ai-run" role="status">
      <div className="ai-run-head">
        <strong>
          Asking {run.model}: {run.done} of {hosts(run.hosts)}
        </strong>
        <span className="muted small">
          {run.suggested} suggested, {run.unknown} could not tell{run.failed > 0 ? `, ${run.failed} without an answer` : ""}
        </span>
        {canCancel ? <ConfirmButton className="btn btn-small" label="Stop" question="Stop this run? What it has learned stays, and the other hosts are not asked about." onConfirm={onCancel} /> : null}
      </div>
      <span className="meter" aria-hidden="true">
        <span style={{ width: `${run.hosts === 0 ? 0 : Math.round((run.done / run.hosts) * 100)}%` }} />
      </span>
      <p className="muted small">You can leave this page. The run goes on.</p>
    </div>
  );
}

function RunResult({ run }: { run: AiRun }) {
  const counts = `${run.suggested} suggested, ${run.unknown} could not tell${run.failed > 0 ? `, ${run.failed} without an answer` : ""}.`;
  if (run.status === "failed") return <Banner>{`${run.error} ${run.done > 0 ? `Before that: ${counts}` : ""}`.trim()}</Banner>;
  return <Banner kind={run.status === "completed" ? "ok" : "warn"}>{`${run.status === "completed" ? `Asked about ${hosts(run.done)}` : `Stopped after ${run.done} of ${hosts(run.hosts)}`}: ${counts}`}</Banner>;
}

/** Earlier runs: who asked which model about how many hosts, and the tokens it took, which a cloud provider bills. */
function Runs({ newest }: { newest: number }) {
  const [open, setOpen] = useState(false);
  const paging = usePageState();
  const { data, error } = useLoad(() => (open ? get<Paged<AiRun>>(`/ai/runs${query({ page: paging.page, pageSize: paging.pageSize })}`) : Promise.resolve(undefined)), [open, paging.page, paging.pageSize, newest]);
  useKeepPage(paging, data?.total);
  return (
    <details className="ai-runs" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Earlier runs</summary>
      <Banner>{error}</Banner>
      {!data ? null : data.items.length === 0 ? (
        <Empty>No model has been asked yet.</Empty>
      ) : (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Started</th>
                  <th>Model</th>
                  <th>Hosts</th>
                  <th>Result</th>
                  <th>Tokens</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((run) => (
                  <tr key={run.id}>
                    <td className="small">
                      <When at={run.startedAt} />
                      <div className="muted">{run.requestedBy.endsWith(" scan") ? `after a ${run.requestedBy}` : `by ${run.requestedBy}`}</div>
                    </td>
                    <td className="small">
                      <span className="mono">{run.model}</span>
                      <div className="muted">{run.provider}</div>
                    </td>
                    <td>
                      {run.done} <span className="muted">of {run.hosts}</span>
                    </td>
                    <td className="small">
                      <StatusPill status={run.status} /> {run.suggested} suggested, {run.unknown} could not tell{run.failed > 0 ? `, ${run.failed} without an answer` : ""}
                      {run.error ? <div className="muted">{run.error}</div> : null}
                    </td>
                    <td className="small nowrap">
                      {run.inputTokens.toLocaleString()} in
                      <div>{run.outputTokens.toLocaleString()} out</div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager state={paging} total={data.total} label="Run pages" />
        </>
      )}
    </details>
  );
}

function PreviewDialog({ host, provider, onClose }: { host: AiHost; provider: NonNullable<AiState["provider"]>; onClose: () => void }) {
  const { data, error } = useLoad(() => get<{ system: string; text: string }>(`/ai/preview${query({ networkId: host.networkId, address: host.address })}`), []);
  return (
    <Modal title={`What is sent about ${host.address}`} onClose={onClose} wide>
      <Banner>{error}</Banner>
      <p className="muted small">
        This is the whole question for {provider.model}. {provider.leaves ? `It goes to ${provider.label} and leaves your network.` : "It stays on your network."} NerdPoll adds only the form the answer must have.
      </p>
      {data ? (
        <div className="ai-preview">
          <h3 id="ai-preview-clues">The clues</h3>
          <pre aria-labelledby="ai-preview-clues">{data.text}</pre>
          <h3 id="ai-preview-rules">The instructions, the same for every host</h3>
          <pre aria-labelledby="ai-preview-rules">{data.system}</pre>
        </div>
      ) : error ? null : (
        <Empty>Loading…</Empty>
      )}
      <div className="form-actions">
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
}

/** Says what a host is (#259), or puts right what a model or a plan says of it. */
function NameDialog({ host, aiOn, onClose, onSaved }: { host: AiHost; aiOn: boolean; onClose: () => void; onSaved: (identity: AiIdentity) => void }) {
  // What a model said and nobody accepted is no start while AI identification is off.
  const before = host.identity && (host.identity.status === "accepted" || (aiOn && host.identity.status === "suggested")) ? host.identity : null;
  const [vendor, setVendor] = useState(before?.vendor ?? "");
  const [product, setProduct] = useState(before?.product ?? "");
  const [operatingSystem, setOperatingSystem] = useState(before?.operatingSystem ?? "");
  const [type, setType] = useState<AiHostType>(before?.type ?? "other");
  const [error, setError] = useState("");
  const { busy, submit } = useBusy();
  const save = submit(async (_event: FormEvent) => {
    setError("");
    try {
      const name = { vendor, product, operatingSystem, type };
      const { identity } = await (before
        ? put<{ identity: AiIdentity }>(`/ai/identities/${before.id}`, { decision: "accept", ...name })
        : put<{ identity: AiIdentity }>("/ai/hosts/name", { networkId: host.networkId, address: host.address, ...name }));
      onSaved(identity);
    } catch (failure) {
      setError(errorText(failure));
    }
  });
  return (
    <Modal title={`What ${host.address} is`} onClose={onClose}>
      <Banner>{error}</Banner>
      <form onSubmit={save}>
        <p className="muted small">{before?.plannedName ? `It keeps its planned name, ${before.plannedName}. ` : "Write what it really is. "}Hosts with the same maker, product, and operating system are one platform in the migration plan.</p>
        <div className="form-grid">
          <Field label="Maker">
            <input value={vendor} maxLength={80} placeholder="Synology" onChange={(event) => setVendor(event.target.value)} />
          </Field>
          <Field label="Product">
            <input value={product} maxLength={120} placeholder="DiskStation" onChange={(event) => setProduct(event.target.value)} />
          </Field>
          <Field label="Operating system">
            <input value={operatingSystem} maxLength={120} placeholder="DSM" onChange={(event) => setOperatingSystem(event.target.value)} />
          </Field>
          <Field label="Type">
            <select value={type} onChange={(event) => setType(event.target.value as AiHostType)}>
              {(Object.keys(HOST_TYPE_LABEL) as AiHostType[]).map((id) => (
                <option key={id} value={id}>
                  {HOST_TYPE_LABEL[id]}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {before?.status === "suggested" ? "Save and accept" : "Save"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
