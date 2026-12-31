import { useState, type FormEvent } from "react";
import { del, errorText, get, post, put } from "../lib/api";
import { dateTime } from "../lib/format";
import { usePaged } from "../lib/paging";
import type { DeviceFilters, NerdgramLink, Network, Webhook, WebhookDelivery, WebhookEventName, WebhookFormat } from "../lib/types";
import { FoldCard, ListStatus } from "./FoldCard";
import { OpenInNerdGram } from "./NerdGramLinks";
import { useLoad } from "../lib/useLoad";
import { Banner, ConfirmButton, Empty, Field, Modal, Pager, StatusPill, When } from "./ui";

/** Every event, in the order the server lists them, with what it means. */
export const WEBHOOK_EVENT_LABEL: Record<WebhookEventName, string> = {
  "device.new": "A new device is found",
  "device.unreachable": "A device stops answering",
  "device.back": "A device answers again",
  "device.stale": "A device turns stale",
  "device.removed": "A device is removed",
  "device.no_access": "A device that was up answers, but gives no management access",
  "link.lost": "A link is lost",
  "peer.down": "A routing session (OSPF, BGP, EIGRP, or IS-IS) goes down, or is no longer reported",
  "peer.up": "A routing session that was down is up again",
  "redundancy.changed": "A device becomes active or standby: a failover of a firewall pair, of a shared gateway address, or of an MLAG pair",
  "os.changed": "A device's OS version changes",
  "serial.changed": "A device's serial number changes: it may have been replaced",
  "hardware.changed": "A device's hardware changes: a part is added, removed, or replaced",
  "config.changed": "A device's configuration changes (with configuration backups on)",
  "config.rule_broken": "A device's configuration stops following one of your configuration rules",
  "host_key.changed": "A device presents a different SSH host key",
  "scan.failed": "A scan fails",
  "sync.failed": "A NerdGram sync fails",
  "feed.failed": "A feed delivery fails",
  "netbox.failed": "A NetBox sync fails, or NetBox refuses objects",
  "cloud.failing": "A controller, or a cloud region, subscription, or project, cannot be read",
  "crypto.certificate_expiring": "A certificate an endpoint sends comes within the expiry warning, or expires",
  "crypto.drift": "A crypto scan finds weaker cryptography than the scan before: a new algorithm or old version, or an endpoint that no longer meets the policy",
  "cabling.differs": "A cabling check finds a port whose neighbor differs from the NerdGram cable map, and the check before did not",
  "ipplan.differs": "An IP plan check finds an address, gateway, VRF, VLAN, or host that differs from the NerdGram IP and VLAN plan, and the check before did not",
  "node.offline": "A node of the cluster goes offline",
  "node.back": "A node of the cluster is back",
  "cluster.master_changed": "Another node becomes the master: a takeover or a switch",
};

const EVENTS = Object.keys(WEBHOOK_EVENT_LABEL) as WebhookEventName[];
/** A new endpoint starts with the events that need someone's attention. */
const DEFAULT_EVENTS: WebhookEventName[] = ["device.unreachable", "device.back", "device.no_access", "peer.down", "redundancy.changed", "serial.changed", "config.changed", "config.rule_broken", "host_key.changed", "scan.failed", "sync.failed", "feed.failed", "netbox.failed", "cloud.failing", "crypto.certificate_expiring", "crypto.drift", "cabling.differs", "ipplan.differs", "node.offline", "node.back", "cluster.master_changed"];

const FORMAT_LABEL: Record<WebhookFormat, string> = { json: "JSON (NerdPoll)", slack: "Slack", teams: "Microsoft Teams" };

/** Whose events a webhook gets (#272), in words. "" when it gets everything. */
export function webhookLimits(webhook: Pick<Webhook, "allNetworks" | "networkIds" | "sites">, networks: Pick<Network, "id" | "name">[]): string {
  const names = webhook.networkIds.map((id) => networks.find((network) => network.id === id)?.name ?? `#${id}`);
  const parts = [];
  if (!webhook.allNetworks) parts.push(names.length > 0 ? `Only ${names.join(", ")}` : "None of its networks exist any more");
  if (webhook.sites.length > 0) parts.push(`${parts.length > 0 ? "at" : "Only at"} ${webhook.sites.join(", ")}`);
  return parts.join(", ");
}

export function WebhooksCard() {
  const networks = useLoad(() => get<{ items: Network[] }>("/networks"), []);
  const { data, error, reload } = useLoad(() => get<{ items: Webhook[] }>("/webhooks"), []);
  const paged = usePaged(data?.items);
  const [editing, setEditing] = useState<Webhook | "new" | null>(null);
  const [viewing, setViewing] = useState<Webhook | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  const test = async (webhook: Webhook) => {
    setBusy(webhook.id);
    setMessage(null);
    try {
      const res = await post<{ ok: boolean; message: string; delivery: WebhookDelivery }>(`/webhooks/${webhook.id}/test`);
      // A test links one diagram NerdGram holds, if there is one, to show how links look (#138).
      const linked = res.ok ? res.delivery.nerdgram[0] : undefined;
      setMessage({ kind: res.ok ? "ok" : "error", text: `${webhook.name}: ${res.message}${linked ? ` It links ${linked.path} in NerdGram, as events about a device or a link do.` : ""}` });
      await reload();
    } catch (failure) {
      setMessage({ kind: "error", text: errorText(failure) });
    } finally {
      setBusy(null);
    }
  };

  const remove = async (webhook: Webhook) => {
    setMessage(null);
    try {
      await del(`/webhooks/${webhook.id}`);
      setMessage({ kind: "ok", text: `Deleted ${webhook.name}.` });
      await reload();
    } catch (failure) {
      setMessage({ kind: "error", text: errorText(failure) });
    }
  };

  return (
    <FoldCard
      id="webhooks"
      fold="settings.webhooks"
      title="Webhooks"
      summary="Tell a chat channel or another system when something changes."
      status={<ListStatus items={data?.items.map((item) => ({ enabled: item.enabled, failed: item.lastDeliveryStatus === "failed" }))} />}
      about="Tell a chat channel or another system when something changes: a device stops answering, a link is lost, a certificate is about to expire, or a scan, a NerdGram sync, or a feed delivery fails. NerdPoll sends one message per scan with every event the endpoint chose."
      actions={
        <button type="button" className="btn btn-primary" onClick={() => setEditing("new")}>
          Add webhook
        </button>
      }
    >
      <Banner>{error}</Banner>
      {message ? <Banner kind={message.kind}>{message.text}</Banner> : null}
      {!data ? (
        error ? null : <Empty>Loading webhooks…</Empty>
      ) : data.items.length === 0 ? (
        <Empty>No webhook yet. Add one to hear about changes without opening NerdPoll.</Empty>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Sends to</th>
                <th>Events</th>
                <th>Last delivery</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {paged.shown.map((webhook) => (
                <tr key={webhook.id}>
                  <td>
                    <strong>{webhook.name}</strong>
                    <div className="chips">
                      {webhook.enabled ? null : <span className="pill pill-warn">Off</span>}
                      {webhook.hasSecret ? <span className="pill">Signed</span> : null}
                      {webhook.allowHttp && webhook.urlOrigin.startsWith("http:") ? <span className="pill pill-warn">Plain HTTP</span> : null}
                    </div>
                  </td>
                  <td className="small">
                    <span className="mono">{webhook.urlOrigin}/…</span>
                    <div className="muted">{FORMAT_LABEL[webhook.format]}</div>
                  </td>
                  <td className="small">{webhook.events.length === EVENTS.length ? "All events" : webhook.events.map((name) => <div key={name} className="mono">{name}</div>)}
                    {webhookLimits(webhook, networks.data?.items ?? []) ? <div className="muted">{webhookLimits(webhook, networks.data?.items ?? [])}</div> : null}
                  </td>
                  <td className="small">
                    {webhook.lastDeliveryAt ? (
                      <>
                        <StatusPill status={webhook.lastDeliveryStatus} /> <When at={webhook.lastDeliveryAt} />
                        {webhook.lastDeliveryStatus !== "delivered" && webhook.lastDeliveryMessage ? <div className="muted">{webhook.lastDeliveryMessage}</div> : null}
                      </>
                    ) : (
                      <span className="muted">Never</span>
                    )}
                  </td>
                  <td className="actions">
                    <button type="button" className="btn btn-small" disabled={busy === webhook.id} onClick={() => void test(webhook)}>
                      {busy === webhook.id ? "Sending…" : "Send test"}
                    </button>
                    <button type="button" className="btn btn-small" onClick={() => setViewing(webhook)}>
                      Deliveries
                    </button>
                    <button type="button" className="btn btn-small" onClick={() => setEditing(webhook)}>
                      Edit
                    </button>
                    <ConfirmButton label="Delete" question={`Delete the webhook ${webhook.name} and its delivery log?`} onConfirm={() => remove(webhook)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager state={paged.state} total={paged.total} label="Webhook pages" />
      {editing ? (
        <WebhookForm
          webhook={editing === "new" ? null : editing}
          networks={networks.data?.items ?? []}
          onClose={() => setEditing(null)}
          onSaved={(name) => {
            setEditing(null);
            setMessage({ kind: "ok", text: `Saved ${name}. Use Send test to check it.` });
            void reload();
          }}
        />
      ) : null}
      {viewing ? <DeliveriesDialog webhook={viewing} onClose={() => setViewing(null)} /> : null}
    </FoldCard>
  );
}

function WebhookForm({ webhook, networks, onClose, onSaved }: { webhook: Webhook | null; networks: Network[]; onClose: () => void; onSaved: (name: string) => void }) {
  const [name, setName] = useState(webhook?.name ?? "");
  const [url, setUrl] = useState("");
  const [format, setFormat] = useState<WebhookFormat>(webhook?.format ?? "json");
  const [events, setEvents] = useState<Set<WebhookEventName>>(new Set(webhook?.events ?? DEFAULT_EVENTS));
  const [secret, setSecret] = useState("");
  const [clearSecret, setClearSecret] = useState(false);
  const [allowHttp, setAllowHttp] = useState(webhook?.allowHttp ?? false);
  const [allNetworks, setAllNetworks] = useState(webhook?.allNetworks ?? true);
  const [networkIds, setNetworkIds] = useState<number[]>(webhook?.networkIds ?? []);
  const [allSites, setAllSites] = useState(!webhook?.sites.length);
  const [sites, setSites] = useState<string[]>(webhook?.sites ?? []);
  const inUse = useLoad(() => get<{ filters: DeviceFilters }>("/devices/filters"), []);
  // A network's site counts too: an event about no device, such as a failed scan, is at it.
  const siteNames = [...new Set([...(inUse.data?.filters.site.values ?? []), ...networks.map((network) => network.site), ...(webhook?.sites ?? [])])].filter(Boolean).sort((a, b) => a.localeCompare(b));
  const missing = (!allNetworks && networkIds.length === 0) || (!allSites && sites.length === 0);
  const [enabled, setEnabled] = useState(webhook?.enabled ?? true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const toggle = (event: WebhookEventName, on: boolean) => {
    const next = new Set(events);
    if (on) next.add(event);
    else next.delete(event);
    setEvents(next);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    const body = { name, url, format, events: EVENTS.filter((item) => events.has(item)), secret: clearSecret ? "" : secret, clearSecret, allowHttp, allNetworks, networkIds: allNetworks ? [] : networkIds, sites: allSites ? [] : sites, enabled };
    try {
      if (webhook) await put(`/webhooks/${webhook.id}`, body);
      else await post("/webhooks", body);
      onSaved(name);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={webhook ? `Edit ${webhook.name}` : "Add webhook"} onClose={onClose} wide>
      <Banner>{error}</Banner>
      <form onSubmit={submit}>
        <div className="form-grid">
          <Field label="Name">
            <input value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} placeholder="Network team channel" />
          </Field>
          <Field label="Format" hint="Slack and Microsoft Teams get a message for the channel; JSON is for your own systems.">
            <select value={format} onChange={(event) => setFormat(event.target.value as WebhookFormat)}>
              {(Object.keys(FORMAT_LABEL) as WebhookFormat[]).map((value) => (
                <option key={value} value={value}>
                  {FORMAT_LABEL[value]}
                </option>
              ))}
            </select>
          </Field>
          <div className="wide">
            <Field
              label="Endpoint address"
              hint={
                webhook
                  ? `It sends to ${webhook.urlOrigin}/… now. Leave empty to keep the address; it is never shown again.`
                  : "The full https:// address the service gave you. A chat webhook address is itself a secret: NerdPoll encrypts it and shows only its host again."
              }
            >
              <input type="url" value={url} onChange={(event) => setUrl(event.target.value)} required={!webhook} maxLength={2000} autoComplete="off" placeholder="https://hooks.example.com/services/…" />
            </Field>
          </div>
          <div className="wide">
            <Field
              label="Signing secret (optional)"
              hint={
                webhook?.hasSecret
                  ? "A secret is stored. Leave empty to keep it."
                  : "NerdPoll signs each delivery with it (the X-NerdPoll-Signature header), so your endpoint can check where it came from. Slack and Teams do not use one."
              }
            >
              <input type="password" value={secret} onChange={(event) => setSecret(event.target.value)} maxLength={200} autoComplete="off" disabled={clearSecret} />
            </Field>
            {webhook?.hasSecret ? (
              <label className="check">
                <input type="checkbox" checked={clearSecret} onChange={(event) => setClearSecret(event.target.checked)} />
                <span>Remove the stored secret</span>
              </label>
            ) : null}
          </div>
          <fieldset className="wide">
            <legend>Send when</legend>
            <div className="check-grid">
              {EVENTS.map((item) => (
                <label key={item} className="check">
                  <input type="checkbox" checked={events.has(item)} onChange={(event) => toggle(item, event.target.checked)} />
                  <span>
                    {WEBHOOK_EVENT_LABEL[item]} <span className="muted mono small">{item}</span>
                  </span>
                </label>
              ))}
            </div>
            {events.size === 0 ? <p className="small muted">Choose at least one event.</p> : null}
          </fieldset>
          <fieldset className="wide">
            <legend>Networks</legend>
            <label className="check">
              <input type="radio" name="webhook-networks" checked={allNetworks} onChange={() => setAllNetworks(true)} />
              <span>Every network, including ones added later</span>
            </label>
            <label className="check">
              <input type="radio" name="webhook-networks" checked={!allNetworks} onChange={() => setAllNetworks(false)} />
              <span>Only the networks I choose</span>
            </label>
            {allNetworks ? null : (
              <>
                <Choices items={networks.map((network) => ({ value: network.id, label: network.name }))} chosen={networkIds} onChange={setNetworkIds} />
                {networkIds.length === 0 ? <p className="small muted">Choose at least one network.</p> : null}
              </>
            )}
          </fieldset>
          <fieldset className="wide">
            <legend>Sites</legend>
            <label className="check">
              <input type="radio" name="webhook-sites" checked={allSites} onChange={() => setAllSites(true)} />
              <span>Every site</span>
            </label>
            <label className="check">
              <input type="radio" name="webhook-sites" checked={!allSites} onChange={() => setAllSites(false)} disabled={siteNames.length === 0} />
              <span>Only the sites I choose</span>
            </label>
            {allSites ? null : (
              <>
                <Choices items={siteNames.map((site) => ({ value: site, label: site }))} chosen={sites} onChange={setSites} />
                {sites.length === 0 ? <p className="small muted">Choose at least one site.</p> : null}
              </>
            )}
            {allNetworks && allSites ? null : <p className="small muted">Events of the whole installation, such as a cluster node that goes offline, belong to no network. This webhook still gets those ticked above.</p>}
          </fieldset>
          <label className="check wide">
            <input type="checkbox" checked={allowHttp} onChange={(event) => setAllowHttp(event.target.checked)} />
            <span>Allow plain HTTP for this endpoint</span>
          </label>
          {allowHttp ? (
            <div className="wide">
              <Banner kind="warn">Over plain HTTP, device names and addresses cross the network unencrypted, and anyone on the path can read or change them. Use it only on a network you control.</Banner>
            </div>
          ) : null}
          <label className="check wide">
            <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
            <span>Enabled</span>
          </label>
        </div>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || events.size === 0 || missing}>
            {busy ? "Saving…" : "Save webhook"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** Boxes to tick, for one or more of a list. */
function Choices<T extends string | number>({ items, chosen, onChange }: { items: { value: T; label: string }[]; chosen: T[]; onChange: (chosen: T[]) => void }) {
  return (
    <div className="check-grid">
      {items.map((item) => (
        <label key={item.value} className="check">
          <input type="checkbox" checked={chosen.includes(item.value)} onChange={(event) => onChange(event.target.checked ? [...chosen, item.value] : chosen.filter((value) => value !== item.value))} />
          <span>{item.label}</span>
        </label>
      ))}
    </div>
  );
}

/** The NerdGram diagrams a delivery linked (#138), each opening in a new tab; the connection when there are several. */
function DeliveryLinks({ links }: { links: NerdgramLink[] }) {
  const shown = links.filter((link): link is NerdgramLink & { url: string } => link.url !== null);
  if (shown.length === 0) return <span className="muted">None</span>;
  const several = new Set(shown.map((link) => link.connection)).size > 1;
  return (
    <ul className="delivery-links">
      {shown.map((link) => (
        <li key={link.url}>
          <OpenInNerdGram url={link.url} name={link.path}>
            {link.path}
          </OpenInNerdGram>
          {several ? <span className="muted"> {link.connection}</span> : null}
        </li>
      ))}
    </ul>
  );
}

function DeliveriesDialog({ webhook, onClose }: { webhook: Webhook; onClose: () => void }) {
  const { data, error } = useLoad(() => get<{ items: WebhookDelivery[] }>(`/webhooks/${webhook.id}/deliveries`), [webhook.id]);
  const paged = usePaged(data?.items);
  return (
    <Modal title={`Deliveries to ${webhook.name}`} onClose={onClose} wide>
      <p className="muted small">The newest 50. A delivery that fails with a server error or no answer is tried again after 1, 5, 30, and 120 minutes.</p>
      <Banner>{error}</Banner>
      {!data ? (
        error ? null : <Empty>Loading deliveries…</Empty>
      ) : data.items.length === 0 ? (
        <Empty>Nothing sent yet.</Empty>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Queued</th>
                <th>Events</th>
                <th>Status</th>
                <th>Result</th>
                <th>NerdGram</th>
              </tr>
            </thead>
            <tbody>
              {paged.shown.map((delivery) => (
                <tr key={delivery.id}>
                  <td className="small nowrap">{dateTime(delivery.createdAt)}</td>
                  <td className="small">{delivery.summary}</td>
                  <td className="small nowrap">
                    <StatusPill status={delivery.status} />
                    <div className="muted">{delivery.attempts === 1 ? "1 attempt" : `${delivery.attempts} attempts`}</div>
                  </td>
                  <td className="small">
                    {delivery.status === "delivered" ? `HTTP ${delivery.responseCode ?? ""}` : delivery.error || "Waiting to send."}
                    {delivery.status === "retrying" && delivery.nextAttemptAt ? <div className="muted">Next try {dateTime(delivery.nextAttemptAt)}</div> : null}
                  </td>
                  <td className="small">
                    <DeliveryLinks links={delivery.nerdgram} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager state={paged.state} total={paged.total} label="Delivery pages" />
      <div className="form-actions">
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
}
