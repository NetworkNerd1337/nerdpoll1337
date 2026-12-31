import { useEffect, useState, type FormEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import { Banner, ConfirmButton, Empty, ExportLink, Field, Modal, PageHead, Pager, StatusPill, When, useBusy } from "../components/ui";
import { CablingCell, CablingSection } from "../components/Cabling";
import { PlansCell, PlansSection } from "../components/IpPlans";
import { DiagramPicture, LintCell } from "../components/DiagramPicture";
import { AiCard } from "../components/AiCard";
import { FeedsCard } from "../components/FeedsCard";
import { FoldCard, ListStatus } from "../components/FoldCard";
import { HttpsCard } from "../components/HttpsCard";
import { MessagesCard } from "../components/MessagesCard";
import { McpCard } from "../components/McpCard";
import { OpenInNerdGram } from "../components/NerdGramLinks";
import { NetboxCard } from "../components/NetboxCard";
import { WebhooksCard } from "../components/WebhooksCard";
import { del, errorText, get, post, put } from "../lib/api";
import { setOpen } from "../lib/fold";
import { DIRECTION_LABEL, GROUP_LABEL, GROUPS_FOR_VIEW, TAG_FACT_LABEL, VIEW_LABEL, cableMapList, planListFrom, sentText, groupForView, layoutSummary, networksSummary, tagsSummary } from "../lib/nerdgram";
import { usePaged } from "../lib/paging";
import { TAG_FACTS, type CableCheck, type Consumer, type PlanCheck, type NerdGramDiagram, type Network, type Settings, type SyncResult, type TagFact } from "../lib/types";
import { useLoad } from "../lib/useLoad";

export function SettingsPage() {
  return (
    <>
      <PageHead title="Settings & outputs" docs="settings" lead="How browsers and scripts reach NerdPoll (HTTPS), where NerdPoll sends what it discovers (NerdGram diagrams, HTTP feeds, and NetBox), who it tells about changes, what assistants may read over MCP, whether an AI model helps identify hosts, how scans behave, and whether a device's own messages start one." />
      <CardLinks />
      <div className="settings-cards">
        <HttpsCard on="settings" />
        <ConsumersCard />
        <FeedsCard />
        <NetboxCard />
        <WebhooksCard />
        <McpCard />
        <AiCard />
        <AppSettingsCard />
        <MessagesCard />
        <CryptoSettingsCard />
      </div>
    </>
  );
}

/** The cards on this page, by their anchor in the address. */
const CARDS = [
  { id: "https", label: "HTTPS" },
  { id: "nerdgram", label: "NerdGram" },
  { id: "feeds", label: "Feeds" },
  { id: "netbox", label: "NetBox" },
  { id: "webhooks", label: "Webhooks" },
  { id: "mcp", label: "MCP" },
  { id: "ai", label: "AI" },
  { id: "scanning", label: "Scanning" },
  { id: "messages", label: "Device messages" },
  { id: "crypto-scans", label: "Crypto scans" },
];

/** Stays in view over the cards (#231): a link opens its card and goes to it. */
function CardLinks() {
  const { hash } = useLocation();
  const folds = CARDS.map((card) => `settings.${card.id}`);
  return (
    <div className="settings-nav">
      <nav className="settings-nav-links" aria-label="On this page">
        {CARDS.map((card) => (
          <Link key={card.id} to={{ hash: card.id }} aria-current={hash === `#${card.id}` ? "true" : undefined}>
            {card.label}
          </Link>
        ))}
      </nav>
      <div className="row settings-nav-all">
        <button type="button" className="btn btn-small" onClick={() => setOpen(folds, true)}>
          Expand all
        </button>
        <button type="button" className="btn btn-small" onClick={() => setOpen(folds, false)}>
          Collapse all
        </button>
      </div>
    </div>
  );
}

function ConsumersCard() {
  const { data, error, reload } = useLoad(() => get<{ items: Consumer[] }>("/nerdgram"), []);
  const paged = usePaged(data?.items);
  const networks = useLoad(() => get<{ items: Network[] }>("/networks"), []);
  const [editing, setEditing] = useState<Consumer | "new" | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [results, setResults] = useState<SyncResult[]>([]);
  const [busy, setBusy] = useState<number | null>(null);
  const [syncNetwork, setSyncNetwork] = useState("");
  const [showing, setShowing] = useState<Consumer | null>(null);

  const test = async (consumer: Consumer) => {
    setBusy(consumer.id);
    setMessage(null);
    try {
      const res = await post<{ ok: boolean; message: string }>(`/nerdgram/${consumer.id}/test`);
      setMessage({ kind: res.ok ? "ok" : "error", text: res.message });
    } catch (failure) {
      setMessage({ kind: "error", text: errorText(failure) });
    } finally {
      setBusy(null);
    }
  };

  const sync = async (consumer: Consumer) => {
    setBusy(consumer.id);
    setMessage(null);
    setResults([]);
    try {
      const res = await post<{ results: SyncResult[] }>(`/nerdgram/${consumer.id}/sync`, syncNetwork ? { networkId: Number(syncNetwork) } : {});
      setResults(res.results);
      const failed = res.results.filter((item) => !item.ok).length;
      const combined = res.results.some((item) => item.combined);
      setMessage(
        res.results.length === 0
          ? { kind: "error", text: "There are no networks to send yet." }
          : {
              kind: failed ? "error" : "ok",
              text: failed ? `${failed} of ${res.results.length} ${combined ? "diagrams" : "networks"} failed.` : sentText(res.results, consumer.name),
            },
      );
      await reload();
    } catch (failure) {
      setMessage({ kind: "error", text: errorText(failure) });
    } finally {
      setBusy(null);
    }
  };

  const remove = async (consumer: Consumer) => {
    setMessage(null);
    setResults([]);
    try {
      await del(`/nerdgram/${consumer.id}`);
      setMessage({ kind: "ok", text: `Deleted ${consumer.name}.` });
      await reload();
    } catch (failure) {
      setMessage({ kind: "error", text: errorText(failure) });
    }
  };

  return (
    <FoldCard
      id="nerdgram"
      fold="settings.nerdgram"
      title="NerdGram connections"
      summary="Draw each network as a diagram in NerdGram1337."
      status={<ListStatus items={data?.items.map((item) => ({ enabled: item.enabled, failed: item.lastSyncStatus === "failed" }))} />}
      about="Each discovered network becomes a generated network diagram in NerdGram1337. Use a NerdGram automation token with the read-write scope."
      actions={
        <button type="button" className="btn btn-primary" onClick={() => setEditing("new")}>
          Add NerdGram
        </button>
      }
    >
      <Banner>{error}</Banner>
      {message ? <Banner kind={message.kind}>{message.text}</Banner> : null}
      {results.length ? (
        <ul className="small mb">
          {results.map((result) => (
            <li key={result.path}>
              <StatusPill status={result.ok ? "ok" : "failed"} /> {result.networkName} → <span className="mono">{result.path}</span>: {result.message}
              {result.url ? (
                <>
                  {" "}
                  <OpenInNerdGram url={result.url} name={result.networkName} />
                </>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {!data ? (
        error ? null : <Empty>Loading connections…</Empty>
      ) : data.items.length === 0 ? (
        <Empty>No NerdGram connection yet. Add one so NerdPoll knows where to send diagrams.</Empty>
      ) : (
        <>
          <div className="row mb">
            <label className="row small">
              <span className="muted">Sync sends</span>
              <select className="input" value={syncNetwork} onChange={(event) => setSyncNetwork(event.target.value)}>
                <option value="">every network it sends</option>
                {(networks.data?.items ?? []).map((network) => (
                  <option key={network.id} value={network.id}>
                    only {network.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Address</th>
                  <th>Diagrams</th>
                  <th>Last sync</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {paged.shown.map((consumer) => (
                  <tr key={consumer.id}>
                    <td>
                      <strong>{consumer.name}</strong>
                      <div className="chips">
                        {consumer.enabled ? null : <span className="pill pill-warn">Off</span>}
                        {consumer.autoSync ? <span className="pill pill-accent">Auto sync after scans</span> : null}
                        {consumer.hasToken ? null : <span className="pill pill-bad">No token</span>}
                        {consumer.allowHttp ? <span className="pill pill-warn">Plain HTTP</span> : null}
                      </div>
                    </td>
                    <td className="small">
                      <span className="mono">{consumer.baseUrl}</span>
                      {consumer.linkUrl ? (
                        <div className="muted">
                          Links open <span className="mono">{consumer.linkUrl}</span>
                        </div>
                      ) : null}
                    </td>
                    <td className="small">
                      <span className="mono">{consumer.folder || "(top level)"}/</span>
                      <div className="muted">{layoutSummary(consumer)}</div>
                      <div>{networksSummary(consumer, networks.data?.items ?? [])}</div>
                      <div className="muted">{tagsSummary(consumer)}</div>
                      {consumer.combined ? (
                        <div>
                          Combined: <strong>{consumer.combined.name}</strong>{" "}
                          <span className="muted">
                            ({combinedNames(consumer.combined.networkIds, networks.data?.items ?? [])})
                          </span>
                        </div>
                      ) : null}
                    </td>
                    <td className="small">
                      {consumer.lastSyncAt ? (
                        <>
                          <StatusPill status={consumer.lastSyncStatus} /> <When at={consumer.lastSyncAt} />
                          {consumer.lastSyncStatus !== "ok" && consumer.lastSyncMessage ? <div className="muted">{consumer.lastSyncMessage}</div> : null}
                        </>
                      ) : (
                        <span className="muted">Never</span>
                      )}
                    </td>
                    <td className="actions wrap">
                      <button type="button" className="btn btn-small" disabled={busy === consumer.id} onClick={() => void test(consumer)}>
                        Test
                      </button>
                      <button type="button" className="btn btn-small btn-primary" disabled={busy === consumer.id || !consumer.enabled} onClick={() => void sync(consumer)}>
                        {busy === consumer.id ? "Working…" : "Sync now"}
                      </button>
                      <button type="button" className="btn btn-small" onClick={() => setShowing(consumer)}>
                        Diagrams
                      </button>
                      <button type="button" className="btn btn-small" onClick={() => setEditing(consumer)}>
                        Edit
                      </button>
                      <ConfirmButton label="Delete" question={`Delete the connection ${consumer.name}? Diagrams already in NerdGram stay.`} onConfirm={() => remove(consumer)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager state={paged.state} total={paged.total} label="NerdGram connection pages" />
        </>
      )}
      <details className="gap-top small">
        <summary>Connecting to a NerdGram on another machine</summary>
        <p className="gap-top">
          NerdGram checks the Host header of API requests. If NerdPoll reaches NerdGram by a name or address NerdGram does not already allow,
          add that host name, without the port (for example <span className="mono">nerdgram.example.com</span>), to{" "}
          <span className="mono">NERDGRAM_ALLOWED_HOSTS</span> on the NerdGram server. Use HTTPS when the traffic crosses a network you do not control.
        </p>
      </details>
      {showing ? <DiagramsDialog consumer={showing} networks={networks.data?.items ?? []} onClose={() => setShowing(null)} /> : null}
      {editing ? (
        <ConsumerForm
          consumer={editing === "new" ? null : editing}
          networks={networks.data?.items ?? []}
          onClose={() => setEditing(null)}
          onSaved={(name) => {
            setEditing(null);
            setMessage({ kind: "ok", text: `Saved ${name}. Use Test to check the token.` });
            void reload();
          }}
        />
      ) : null}
    </FoldCard>
  );
}

/** The names of a combined diagram's networks, for the table. */
function combinedNames(ids: number[], networks: Network[]): string {
  if (ids.length === 0) return "none of its networks exist any more";
  const names = ids.map((id) => networks.find((network) => network.id === id)?.name).filter((name): name is string => Boolean(name));
  return names.length ? names.join(", ") : `${ids.length} networks`;
}

/**
 * The diagrams a connection has sent, or tried to (#118): where each is in NerdGram, when it
 * was last sent, and how the last send went, with the network JSON a sync would send now.
 */
function DiagramsDialog({ consumer, networks, onClose }: { consumer: Consumer; networks: Network[]; onClose: () => void }) {
  const { data, error } = useLoad(() => get<{ items: NerdGramDiagram[] }>("/nerdgram/diagrams"), []);
  const cabling = useLoad(() => get<{ items: CableCheck[] }>("/nerdgram/cabling"), []);
  const [checked, setChecked] = useState<CableCheck[] | null>(null);
  const checks = (checked ?? cabling.data?.items ?? []).filter((item) => item.consumerId === consumer.id);
  const planned = useLoad(() => get<{ items: PlanCheck[] }>("/nerdgram/ipplans"), []);
  const [planChecked, setPlanChecked] = useState<PlanCheck[] | null>(null);
  const planChecks = (planChecked ?? planned.data?.items ?? []).filter((item) => item.consumerId === consumer.id);
  const items = (data?.items ?? []).filter((item) => item.consumerId === consumer.id);
  const sent = new Set(items.map((item) => item.networkId));
  const notYet = networks.filter((network) => (consumer.allNetworks || consumer.networkIds.includes(network.id)) && !sent.has(network.id));
  const [shown, setShown] = useState<NerdGramDiagram | null>(null);
  return (
    <Modal title={`Diagrams of ${consumer.name}`} onClose={onClose} wide>
      <p className="muted small">
        Where each diagram is in NerdGram, when NerdPoll last sent it, how that went, what NerdGram&rsquo;s checks found in it, how its neighbors compare with its cable maps, and how what is in use compares with its IP and VLAN plans. A network or folder renamed in NerdPoll renames its
        diagram in NerdGram at the next sync. <strong>Show</strong> draws it as NerdGram does; <strong>Download JSON</strong> saves exactly what a sync would send now.
      </p>
      <Banner>{error}</Banner>
      {!data ? (
        error ? null : <Empty>Loading diagrams…</Empty>
      ) : items.length === 0 ? (
        <Empty>Nothing sent yet. Use Sync now, or turn on sync after scans.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="diagrams-table">
            <thead>
              <tr>
                <th>Diagram</th>
                <th>Last sent</th>
                <th>Last sync</th>
                <th>Baseline</th>
                <th>Checks</th>
                <th>Cabling</th>
                <th>IP plans</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={`${item.networkId ?? "combined"}`}>
                  <td>
                    <strong>{item.networkName}</strong>
                    {item.combined ? <span className="pill pill-accent">Combined</span> : null}
                    <div className="mono small">{item.path}</div>
                  </td>
                  <td className="small">
                    {item.sentAt ? (
                      <>
                        <When at={item.sentAt} />
                        <div className="muted">{`${item.devices} device${item.devices === 1 ? "" : "s"}`}</div>
                      </>
                    ) : (
                      <span className="muted">Never</span>
                    )}
                  </td>
                  <td className="small">
                    <StatusPill status={item.status} />
                    {item.status !== "ok" && item.message ? <div className="muted">{item.message}</div> : null}
                  </td>
                  <td className="small">
                    {item.baseline ? (
                      <>
                        <div className="baseline-name">{item.baseline.name}</div>
                        <div className="muted">
                          Named <When at={item.baseline.createdAt} />
                        </div>
                      </>
                    ) : (
                      <span className="muted">None</span>
                    )}
                  </td>
                  <td className="small">
                    <LintCell lint={item.lint} />
                  </td>
                  <td className="small">
                    <CablingCell checks={checks.filter((check) => check.diagramId === item.id)} />
                  </td>
                  <td className="small">
                    <PlansCell checks={planChecks.filter((check) => check.diagramId === item.id)} />
                  </td>
                  <td className="actions wrap">
                    {item.sentAt ? (
                      <button
                        type="button"
                        className="btn btn-small"
                        aria-pressed={shown?.id === item.id}
                        aria-label={`Show ${item.networkName} as NerdGram draws it`}
                        onClick={() => setShown(shown?.id === item.id ? null : item)}
                      >
                        {shown?.id === item.id ? "Hide" : "Show"}
                      </button>
                    ) : null}
                    {item.url ? <OpenInNerdGram url={item.url} name={item.networkName} /> : null}
                    <ExportLink
                      small
                      href={`/api/nerdgram/${consumer.id}/preview${item.combined ? "?combined=true" : `?networkId=${item.networkId}`}`}
                      label="Download JSON"
                      name={`Download the network JSON of ${item.networkName}`}
                      title="Exactly the network JSON a sync would send now"
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {shown ? <DiagramPicture diagram={shown} onClose={() => setShown(null)} /> : null}
      {data && items.some((item) => item.sentAt) ? (
        <>
          <Banner>{cabling.error}</Banner>
          <CablingSection consumer={consumer} checks={checks} canCheck onChecked={setChecked} />
          <Banner>{planned.error}</Banner>
          <PlansSection consumer={consumer} checks={planChecks} canCheck onChecked={setPlanChecked} />
        </>
      ) : null}
      {data && notYet.length > 0 ? (
        <p className="muted small gap-top">
          Not sent yet: {notYet.map((network) => network.name).join(", ")}.
        </p>
      ) : null}
      <div className="form-actions">
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
}

function ConsumerForm({
  consumer,
  networks,
  onClose,
  onSaved,
}: {
  consumer: Consumer | null;
  networks: Network[];
  onClose: () => void;
  onSaved: (name: string) => void;
}) {
  const [name, setName] = useState(consumer?.name ?? "NerdGram");
  const [baseUrl, setBaseUrl] = useState(consumer?.baseUrl ?? "https://nerdgram.example.com");
  const [linkUrl, setLinkUrl] = useState(consumer?.linkUrl ?? "");
  const [token, setToken] = useState("");
  const [enabled, setEnabled] = useState(consumer?.enabled ?? true);
  const [autoSync, setAutoSync] = useState(consumer?.autoSync ?? true);
  const [folder, setFolder] = useState(consumer?.folder ?? "NerdPoll");
  const [view, setView] = useState<Consumer["view"]>(consumer?.view ?? "l2");
  const [groupBy, setGroupBy] = useState<Consumer["groupBy"]>(consumer?.groupBy ?? "");
  const [direction, setDirection] = useState<Consumer["direction"]>(consumer?.direction ?? "LR");
  const [includeDown, setIncludeDown] = useState(consumer?.includeDown ?? false);
  const [allNetworks, setAllNetworks] = useState(consumer?.allNetworks ?? true);
  const [networkIds, setNetworkIds] = useState<number[]>(consumer?.networkIds ?? []);
  const [allowHttp, setAllowHttp] = useState(consumer?.allowHttp ?? false);
  const [baselineKeep, setBaselineKeep] = useState(consumer?.baselineKeep ?? 30);
  const [tagging, setTagging] = useState(consumer ? consumer.tagFacts.length > 0 : true);
  const [tagFacts, setTagFacts] = useState<TagFact[]>(consumer && consumer.tagFacts.length > 0 ? consumer.tagFacts : TAG_FACTS);
  const [cableCheck, setCableCheck] = useState(consumer?.cableCheck ?? true);
  const [cableMaps, setCableMaps] = useState((consumer?.cableMaps ?? []).join("\n"));
  const [planCheck, setPlanCheck] = useState(consumer?.planCheck ?? true);
  const [ipPlans, setIpPlans] = useState((consumer?.ipPlans ?? []).join("\n"));
  const missingNetworks = !allNetworks && networkIds.length === 0;
  const plainHttp = /^http:/i.test(baseUrl.trim());
  const [combine, setCombine] = useState(Boolean(consumer?.combined));
  const [combinedName, setCombinedName] = useState(consumer?.combined?.name ?? "All networks");
  const [combinedIds, setCombinedIds] = useState<number[]>(consumer?.combined?.networkIds ?? []);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    const combined = combine ? { name: combinedName, networkIds: combinedIds } : null;
    const body = {
      name,
      baseUrl,
      linkUrl,
      enabled,
      autoSync,
      folder,
      view,
      groupBy,
      direction,
      includeDown,
      allNetworks,
      networkIds: allNetworks ? [] : networkIds,
      allowHttp,
      baselineKeep,
      tagFacts: tagging ? TAG_FACTS.filter((fact) => tagFacts.includes(fact)) : [],
      cableCheck,
      cableMaps: cableMapList(cableMaps),
      planCheck,
      ipPlans: planListFrom(ipPlans),
      combined,
      ...(token ? { token } : {}),
    };
    try {
      if (consumer) await put(`/nerdgram/${consumer.id}`, body);
      else await post("/nerdgram", body);
      onSaved(name);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={consumer ? `Edit ${consumer.name}` : "Add NerdGram connection"} onClose={onClose}>
      <Banner>{error}</Banner>
      <form onSubmit={submit}>
        <div className="form-grid">
          <Field label="Name">
            <input value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} />
          </Field>
          <Field label="NerdGram address" hint="Where NerdPoll reaches NerdGram, without /api. Use https:// unless NerdGram is on this machine or a network you control.">
            <input type="url" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} required maxLength={500} />
          </Field>
          <div className="wide">
            <Field label="Address for links" hint="Only when your browser opens NerdGram at another address, as with both in Docker: http://127.0.0.1:8787. Leave empty to use the address above. Nothing is sent to it.">
              <input type="url" value={linkUrl} onChange={(event) => setLinkUrl(event.target.value)} maxLength={500} />
            </Field>
          </div>
          <div className="wide">
            <Field
              label="API token"
              hint={
                consumer?.hasToken
                  ? "A token is stored. Leave empty to keep it."
                  : "Create one in NerdGram under Settings → Automation tokens with the read-write scope (in Docker: nerdgram token create --name nerdpoll --scope read-write). It is encrypted here and never shown again."
              }
            >
              <input type="password" value={token} onChange={(event) => setToken(event.target.value)} required={!consumer?.hasToken} maxLength={500} autoComplete="off" />
            </Field>
          </div>
          <Field label="Folder in NerdGram" hint="Each network becomes Folder/Network name.mmd.">
            <input value={folder} onChange={(event) => setFolder(event.target.value)} maxLength={200} pattern="[A-Za-z0-9 _.\/\-]*" />
          </Field>
          <Field label="Diagram view">
            <select
              value={view}
              onChange={(event) => {
                const next = event.target.value as Consumer["view"];
                setView(next);
                setGroupBy((current) => groupForView(next, current));
              }}
            >
              {(Object.keys(VIEW_LABEL) as Consumer["view"][]).map((value) => (
                <option key={value} value={value}>
                  {VIEW_LABEL[value]}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label="Group devices by"
            hint={view === "layered" ? "The layered view tags site, VRF, and VLAN instead, so it groups nothing." : "NerdGram draws a box around each group."}
          >
            <select value={groupBy} onChange={(event) => setGroupBy(event.target.value as Consumer["groupBy"])} disabled={view === "layered"}>
              {GROUPS_FOR_VIEW[view].map((value) => (
                <option key={value} value={value}>
                  {GROUP_LABEL[value]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Direction">
            <select value={direction} onChange={(event) => setDirection(event.target.value as Consumer["direction"])}>
              {(Object.keys(DIRECTION_LABEL) as Consumer["direction"][]).map((value) => (
                <option key={value} value={value}>
                  {DIRECTION_LABEL[value]}
                </option>
              ))}
            </select>
          </Field>
          <label className="check">
            <input type="checkbox" checked={includeDown} onChange={(event) => setIncludeDown(event.target.checked)} />
            <span>Draw links that are down</span>
          </label>
          <Field
            label="Baselines to keep"
            hint="After each sync that changes a diagram, NerdPoll names that version a baseline in NerdGram's history, so you can compare scans there. It keeps this many of its own per diagram and never touches baselines you name. 0 names none."
          >
            <input type="number" min={0} max={100} value={baselineKeep} onChange={(event) => setBaselineKeep(Number(event.target.value))} required />
          </Field>
          <fieldset className="wide tag-facts">
            <legend>Tags in NerdGram</legend>
            <label className="check">
              <input type="checkbox" checked={tagging} onChange={(event) => setTagging(event.target.checked)} />
              <span>Tag diagrams with NerdPoll facts</span>
            </label>
            <p className="small muted">
              After each sync, NerdPoll sets <code>nerdpoll:</code> tags on each device it drew, and takes its own off once they are no longer true. NerdGram shows them in the diagram&rsquo;s tag
              lines and its inspector. Tags you set yourself are never touched.
            </p>
            {tagging ? (
              <>
                <div className="check-grid">
                  {TAG_FACTS.map((fact) => (
                    <label key={fact} className="check tag-fact">
                      <input
                        type="checkbox"
                        checked={tagFacts.includes(fact)}
                        onChange={(event) => setTagFacts((facts) => (event.target.checked ? [...facts, fact] : facts.filter((item) => item !== fact)))}
                      />
                      <span>
                        {TAG_FACT_LABEL[fact].label}
                        <span className="tag-examples">
                          {TAG_FACT_LABEL[fact].example.split(" ").map((tag) => (
                            <code key={tag} className="tag-example">
                              {tag}
                            </code>
                          ))}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
                {tagFacts.length === 0 ? <p className="small muted">With no fact chosen, NerdPoll sets no tags.</p> : null}
              </>
            ) : consumer && consumer.tagFacts.length > 0 ? (
              <p className="small muted">The next sync takes NerdPoll&rsquo;s tags off its diagrams.</p>
            ) : null}
          </fieldset>
          <fieldset className="wide cabling-settings">
            <legend>Cabling in NerdGram</legend>
            <label className="check">
              <input type="checkbox" checked={cableCheck} onChange={(event) => setCableCheck(event.target.checked)} />
              <span>Check cabling against NerdGram&rsquo;s cable maps</span>
            </label>
            <p className="small muted">
              After each sync, NerdGram compares the cable maps a diagram links with the CDP and LLDP neighbors NerdPoll found, and the Diagrams dialog and each device page show
              where they differ. NerdGram reads the neighbor text and saves none of it.
            </p>
            {cableCheck ? (
              <Field label="Cable maps" hint="For a diagram that links no cable map in NerdGram: one NerdGram path per line, such as Sites/HQ.cablemap.json. Up to 20.">
                <textarea value={cableMaps} onChange={(event) => setCableMaps(event.target.value)} rows={3} spellCheck={false} placeholder="Sites/HQ.cablemap.json" />
              </Field>
            ) : null}
          </fieldset>
          <fieldset className="wide plan-settings">
            <legend>IP and VLAN plans in NerdGram</legend>
            <label className="check">
              <input type="checkbox" checked={planCheck} onChange={(event) => setPlanCheck(event.target.checked)} />
              <span>Check what is in use against NerdGram&rsquo;s IP and VLAN plans</span>
            </label>
            <p className="small muted">
              After each sync, NerdPoll reads the IP and VLAN plans a diagram links and compares them with the addresses, VRFs, VLANs, and hosts it found, and the Diagrams dialog and
              each device page show where they differ. NerdPoll only reads the plans: nothing is written to NerdGram.
            </p>
            {planCheck ? (
              <Field label="IP plans" hint="For a diagram that links no IP and VLAN plan in NerdGram: one NerdGram path per line, such as Plans/HQ.ipplan.json. Up to 20.">
                <textarea value={ipPlans} onChange={(event) => setIpPlans(event.target.value)} rows={3} spellCheck={false} placeholder="Plans/HQ.ipplan.json" />
              </Field>
            ) : null}
          </fieldset>
          <fieldset className="wide">
            <legend>Networks to send</legend>
            <label className="check">
              <input type="radio" name="nerdgram-networks" checked={allNetworks} onChange={() => setAllNetworks(true)} />
              <span>Every network, including ones added later</span>
            </label>
            <label className="check">
              <input type="radio" name="nerdgram-networks" checked={!allNetworks} onChange={() => setAllNetworks(false)} />
              <span>Only the networks I choose</span>
            </label>
            {allNetworks ? null : (
              <>
                <div className="check-grid">
                  {networks.map((network) => (
                    <label key={network.id} className="check">
                      <input
                        type="checkbox"
                        checked={networkIds.includes(network.id)}
                        onChange={(event) => setNetworkIds((ids) => (event.target.checked ? [...ids, network.id] : ids.filter((id) => id !== network.id)))}
                      />
                      <span>{network.name}</span>
                    </label>
                  ))}
                </div>
                {missingNetworks ? <p className="small muted">Choose at least one network.</p> : null}
              </>
            )}
          </fieldset>
          <label className="check wide">
            <input type="checkbox" checked={allowHttp} onChange={(event) => setAllowHttp(event.target.checked)} />
            <span>Allow plain HTTP for this connection</span>
          </label>
          {allowHttp || plainHttp ? (
            <div className="wide">
              <Banner kind="warn">
                {allowHttp
                  ? "Over plain HTTP, the read-write token and every device name, address, and interface cross the network unencrypted, and anyone on the path can read them or write diagrams with the token. Use it only when NerdGram is on this machine or a network you control."
                  : "This is a plain HTTP address. Use https://, or tick Allow plain HTTP if NerdGram is on this machine or a network you control."}
              </Banner>
            </div>
          ) : null}
          <label className="check">
            <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
            <span>Enabled</span>
          </label>
          <label className="check">
            <input type="checkbox" checked={autoSync} onChange={(event) => setAutoSync(event.target.checked)} />
            <span>Send a network's diagram after each completed scan</span>
          </label>
          <div className="wide">
            <label className="check">
              <input type="checkbox" checked={combine} onChange={(event) => setCombine(event.target.checked)} />
              <span>Also send a combined diagram of several networks</span>
            </label>
            <p className="muted small">
              One diagram of the networks you choose, with each device drawn once and the links between them, such as a WAN router's VPN
              tunnels to a cloud gateway. Each network's own diagram is still sent.
            </p>
          </div>
          {combine ? (
            <>
              <Field label="Combined diagram name" hint={`Sent as ${folder ? `${folder}/` : ""}${combinedName || "name"}.mmd. It must differ from every network's name.`}>
                <input value={combinedName} onChange={(event) => setCombinedName(event.target.value)} required maxLength={80} />
              </Field>
              <fieldset className="wide">
                <legend>Networks in the combined diagram</legend>
                <div className="check-grid">
                  {networks.map((network) => (
                    <label key={network.id} className="check">
                      <input
                        type="checkbox"
                        checked={combinedIds.includes(network.id)}
                        onChange={(event) => setCombinedIds((ids) => (event.target.checked ? [...ids, network.id] : ids.filter((id) => id !== network.id)))}
                      />
                      <span>{network.name}</span>
                    </label>
                  ))}
                </div>
                {combinedIds.length < 2 ? <p className="small muted">Choose two or more networks.</p> : null}
              </fieldset>
            </>
          ) : null}
        </div>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || missingNetworks || (combine && combinedIds.length < 2)}>
            {busy ? "Saving…" : "Save connection"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function AppSettingsCard() {
  const { data, error } = useLoad(() => get<{ settings: Settings }>("/settings"), []);
  const [form, setForm] = useState<Settings | null>(null);
  const [message, setMessage] = useState("");
  const [saveError, setSaveError] = useState("");
  useEffect(() => {
    if (data) setForm(data.settings);
  }, [data]);
  const { busy, run } = useBusy();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!form) return;
    void run(async () => {
      setMessage("");
      setSaveError("");
      try {
        // Only this card's fields: the Crypto scans, MCP server, and Device messages cards save their own.
        const { cryptoConnectionsPerSecond: _rate, cryptoMaxInFlight: _open, cryptoPerHost: _perHost, cryptoTimeoutMs: _timeout, cryptoExpiryWarningDays: _expiry, mcpEnabled: _mcp, mcpChanges: _changes, deviceMessages: _messages, trapPort: _trap, syslogPort: _syslog, messageRescanMinutes: _again, ...mine } = form;
        const res = await put<{ settings: Settings }>("/settings", mine);
        setForm(res.settings);
        setMessage("Saved settings.");
      } catch (failure) {
        setSaveError(errorText(failure));
      }
    });
  };
  return (
    <FoldCard id="scanning" fold="settings.scanning" title="Scanning" summary="How scans behave, and what NerdPoll keeps." about="How scans behave, and what NerdPoll keeps.">
      <Banner>{error || saveError}</Banner>
      <Banner kind="ok">{message}</Banner>
      {!form ? (
        error ? null : <Empty>Loading settings…</Empty>
      ) : (
        <form onSubmit={submit}>
          <div className="form-grid">
            <Field label="Scans at the same time" hint="Other scans wait in a queue.">
              <input type="number" min={1} max={8} value={form.maxConcurrentScans} onChange={(event) => setForm({ ...form, maxConcurrentScans: Number(event.target.value) })} />
            </Field>
            <Field label="Scan history kept per network">
              <input type="number" min={5} max={1000} value={form.scanHistoryPerNetwork} onChange={(event) => setForm({ ...form, scanHistoryPerNetwork: Number(event.target.value) })} />
            </Field>
            <Field label="Endpoints kept per device" hint="For networks that collect endpoints. A switch with more keeps the first, in port order.">
              <input type="number" min={100} max={50000} value={form.endpointsPerDevice} onChange={(event) => setForm({ ...form, endpointsPerDevice: Number(event.target.value) })} />
            </Field>
            <Field label="Endpoint retention (days)" hint="An endpoint not seen for this long is deleted after the next scan.">
              <input type="number" min={1} max={365} value={form.endpointRetentionDays} onChange={(event) => setForm({ ...form, endpointRetentionDays: Number(event.target.value) })} />
            </Field>
            <Field label="Change history (days)" hint="Changes the scans found are kept this long, then deleted after the next scan.">
              <input type="number" min={1} max={3650} value={form.changeRetentionDays} onChange={(event) => setForm({ ...form, changeRetentionDays: Number(event.target.value) })} />
            </Field>
            <Field label="Delivery log (days)" hint="Delivered and failed webhook and feed deliveries are kept this long.">
              <input type="number" min={1} max={365} value={form.webhookLogDays} onChange={(event) => setForm({ ...form, webhookLogDays: Number(event.target.value) })} />
            </Field>
            <Field label="Configuration backups kept per device" hint="For networks that back up configurations. When a device has more, the oldest go first.">
              <input type="number" min={1} max={1000} value={form.configBackupsPerDevice} onChange={(event) => setForm({ ...form, configBackupsPerDevice: Number(event.target.value) })} />
            </Field>
            <label className="check wide">
              <input type="checkbox" checked={form.allowUserScans} onChange={(event) => setForm({ ...form, allowUserScans: event.target.checked })} />
              <span>Let viewers (non-admin users) start and cancel scans. Only administrators can change networks and credentials either way.</span>
            </label>
          </div>
          <div className="form-actions">
            <button type="submit" className="btn btn-primary" disabled={busy}>
              Save settings
            </button>
          </div>
        </form>
      )}
    </FoldCard>
  );
}

type CryptoLimits = Pick<Settings, "cryptoConnectionsPerSecond" | "cryptoMaxInFlight" | "cryptoPerHost" | "cryptoTimeoutMs" | "cryptoExpiryWarningDays">;

/** How hard a crypto scan (#88) may push: fixed limits a security team can predict. */
function CryptoSettingsCard() {
  const { data, error } = useLoad(() => get<{ settings: Settings }>("/settings"), []);
  const [form, setForm] = useState<CryptoLimits | null>(null);
  const [message, setMessage] = useState("");
  const [saveError, setSaveError] = useState("");
  useEffect(() => {
    if (data) {
      const { cryptoConnectionsPerSecond, cryptoMaxInFlight, cryptoPerHost, cryptoTimeoutMs, cryptoExpiryWarningDays } = data.settings;
      setForm({ cryptoConnectionsPerSecond, cryptoMaxInFlight, cryptoPerHost, cryptoTimeoutMs, cryptoExpiryWarningDays });
    }
  }, [data]);
  const { busy, run } = useBusy();
  const set = (key: keyof CryptoLimits, value: string) => form && setForm({ ...form, [key]: Number(value) });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!form) return;
    void run(async () => {
      setMessage("");
      setSaveError("");
      try {
        const res = await put<{ settings: Settings }>("/settings", form);
        const { cryptoConnectionsPerSecond, cryptoMaxInFlight, cryptoPerHost, cryptoTimeoutMs, cryptoExpiryWarningDays } = res.settings;
        setForm({ cryptoConnectionsPerSecond, cryptoMaxInFlight, cryptoPerHost, cryptoTimeoutMs, cryptoExpiryWarningDays });
        setMessage("Saved the crypto scan limits.");
      } catch (failure) {
        setSaveError(errorText(failure));
      }
    });
  };
  return (
    <FoldCard
      id="crypto-scans"
      fold="settings.crypto-scans"
      title="Crypto scans"
      summary="How hard a crypto scan may push."
      about="Fixed limits for every crypto scan, so the people who watch the network know what to expect. The same rate every time: no bursts and no random timing. A slower rate is gentler on firewalls and takes longer."
    >
      <Banner>{error || saveError}</Banner>
      <Banner kind="ok">{message}</Banner>
      {!form ? (
        error ? null : <Empty>Loading settings…</Empty>
      ) : (
        <form onSubmit={submit}>
          <div className="form-grid">
            <Field label="New connections a second" hint="For the whole scan. 1 to 500.">
              <input type="number" min={1} max={500} value={form.cryptoConnectionsPerSecond} onChange={(event) => set("cryptoConnectionsPerSecond", event.target.value)} />
            </Field>
            <Field label="Connections open at once" hint="For the whole scan. 1 to 128.">
              <input type="number" min={1} max={128} value={form.cryptoMaxInFlight} onChange={(event) => set("cryptoMaxInFlight", event.target.value)} />
            </Field>
            <Field label="Connections to one address at once" hint="1 to 8. Keeps a single device from being flooded.">
              <input type="number" min={1} max={8} value={form.cryptoPerHost} onChange={(event) => set("cryptoPerHost", event.target.value)} />
            </Field>
            <Field label="Time to answer (ms)" hint="For a connection or a handshake. 500 to 15000.">
              <input type="number" min={500} max={15000} step={100} value={form.cryptoTimeoutMs} onChange={(event) => set("cryptoTimeoutMs", event.target.value)} />
            </Field>
            <Field label="Certificate expiry warning (days)" hint="1 to 365. A certificate that expires within this many days is a finding and counts as expiring.">
              <input type="number" min={1} max={365} value={form.cryptoExpiryWarningDays} onChange={(event) => set("cryptoExpiryWarningDays", event.target.value)} />
            </Field>
          </div>
          <div className="form-actions">
            <button type="submit" className="btn btn-primary" disabled={busy}>
              Save crypto limits
            </button>
          </div>
        </form>
      )}
    </FoldCard>
  );
}
