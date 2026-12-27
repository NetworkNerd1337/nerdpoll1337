import { useState, type FormEvent } from "react";
import { del, errorText, get, post, put } from "../lib/api";
import { dateTime } from "../lib/format";
import { usePaged } from "../lib/paging";
import type { Feed, FeedDelivery, Network } from "../lib/types";
import { useLoad } from "../lib/useLoad";
import { FoldCard, ListStatus } from "./FoldCard";
import { Banner, ConfirmButton, Empty, Field, Modal, Pager, StatusPill, When } from "./ui";

/** 1234 → 1.2 KB. */
function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Which networks a feed sends, by name. */
function networkNames(feed: Feed, networks: Network[]): string {
  if (feed.allNetworks) return "Every network";
  if (feed.networkIds.length === 0) return "None of its networks exist any more";
  return feed.networkIds.map((id) => networks.find((network) => network.id === id)?.name ?? `#${id}`).join(", ");
}

const KIND_LABEL: Record<FeedDelivery["kind"], string> = { scan: "After a scan", manual: "Send now", test: "Test" };

/** HTTP feeds (#73): post each network's topology to any app after a scan. */
export function FeedsCard() {
  const { data, error, reload } = useLoad(() => get<{ items: Feed[] }>("/feeds"), []);
  const paged = usePaged(data?.items);
  const networks = useLoad(() => get<{ items: Network[] }>("/networks"), []);
  const [editing, setEditing] = useState<Feed | "new" | null>(null);
  const [viewing, setViewing] = useState<Feed | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState<{ id: number; what: "test" | "send" } | null>(null);
  const allNetworks = networks.data?.items ?? [];

  const run = async (feed: Feed, what: "test" | "send") => {
    setBusy({ id: feed.id, what });
    setMessage(null);
    try {
      const res = what === "send" ? await post<{ ok: boolean; message: string }>(`/feeds/${feed.id}/send`, {}) : await post<{ ok: boolean; message: string }>(`/feeds/${feed.id}/test`);
      setMessage({ kind: res.ok ? "ok" : "error", text: `${feed.name}: ${res.message}` });
      await reload();
    } catch (failure) {
      setMessage({ kind: "error", text: errorText(failure) });
    } finally {
      setBusy(null);
    }
  };

  const remove = async (feed: Feed) => {
    setMessage(null);
    try {
      await del(`/feeds/${feed.id}`);
      setMessage({ kind: "ok", text: `Deleted ${feed.name}.` });
      await reload();
    } catch (failure) {
      setMessage({ kind: "error", text: errorText(failure) });
    }
  };

  return (
    <FoldCard
      id="feeds"
      fold="settings.feeds"
      title="HTTP feeds"
      summary="Send each network's topology to another app after every scan."
      status={<ListStatus items={data?.items.map((item) => ({ enabled: item.enabled, failed: item.lastDeliveryStatus === "failed" }))} />}
      about="Send any app the whole network: after each completed scan, NerdPoll posts the network's topology (its devices, interfaces, links, routing peers, and VLANs) as JSON to the address you give, signed if you add a secret."
      actions={
        <button type="button" className="btn btn-primary" onClick={() => setEditing("new")}>
          Add feed
        </button>
      }
    >
      <Banner>{error}</Banner>
      {message ? <Banner kind={message.kind}>{message.text}</Banner> : null}
      {!data ? (
        error ? null : <Empty>Loading feeds…</Empty>
      ) : data.items.length === 0 ? (
        <Empty>No feed yet. Add one to send each network's topology to another app after every scan.</Empty>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>Sends to</th>
                <th>Networks</th>
                <th>Last delivery</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {paged.shown.map((feed) => (
                <tr key={feed.id}>
                  <td>
                    <strong>{feed.name}</strong>
                    <div className="chips">
                      {feed.enabled ? null : <span className="pill pill-warn">Off</span>}
                      {feed.hasSecret ? <span className="pill">Signed</span> : null}
                      {feed.allowHttp && feed.urlOrigin.startsWith("http:") ? <span className="pill pill-warn">Plain HTTP</span> : null}
                    </div>
                  </td>
                  <td className="small">
                    <span className="mono">{feed.urlOrigin}/…</span>
                    <div className="muted">{feed.sendAfterScans ? "After each scan" : "Only with Send now"}</div>
                  </td>
                  <td className="small">
                    {networkNames(feed, allNetworks)}
                    {feed.omitStale ? <div className="muted">Without stale devices</div> : null}
                  </td>
                  <td className="small">
                    {feed.lastDeliveryAt ? (
                      <>
                        <StatusPill status={feed.lastDeliveryStatus} /> <When at={feed.lastDeliveryAt} />
                        {feed.lastDeliveryMessage ? <div className="muted">{feed.lastDeliveryMessage}</div> : null}
                      </>
                    ) : (
                      <span className="muted">Never</span>
                    )}
                  </td>
                  <td className="actions wrap">
                    <button type="button" className="btn btn-small" disabled={busy?.id === feed.id || !feed.enabled} onClick={() => void run(feed, "send")}>
                      {busy?.id === feed.id && busy.what === "send" ? "Sending…" : "Send now"}
                    </button>
                    <button type="button" className="btn btn-small" disabled={busy?.id === feed.id} onClick={() => void run(feed, "test")}>
                      {busy?.id === feed.id && busy.what === "test" ? "Sending…" : "Send test"}
                    </button>
                    <button type="button" className="btn btn-small" onClick={() => setViewing(feed)}>
                      Deliveries
                    </button>
                    <button type="button" className="btn btn-small" onClick={() => setEditing(feed)}>
                      Edit
                    </button>
                    <ConfirmButton label="Delete" question={`Delete the feed ${feed.name} and its delivery log?`} onConfirm={() => remove(feed)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager state={paged.state} total={paged.total} label="Feed pages" />
      {editing ? (
        <FeedForm
          feed={editing === "new" ? null : editing}
          networks={allNetworks}
          onClose={() => setEditing(null)}
          onSaved={(name) => {
            setEditing(null);
            setMessage({ kind: "ok", text: `Saved ${name}. Use Send test to check it.` });
            void reload();
          }}
        />
      ) : null}
      {viewing ? <DeliveriesDialog feed={viewing} onClose={() => setViewing(null)} /> : null}
    </FoldCard>
  );
}

function FeedForm({ feed, networks, onClose, onSaved }: { feed: Feed | null; networks: Network[]; onClose: () => void; onSaved: (name: string) => void }) {
  const [name, setName] = useState(feed?.name ?? "");
  const [url, setUrl] = useState("");
  const [secret, setSecret] = useState("");
  const [clearSecret, setClearSecret] = useState(false);
  const [allNetworks, setAllNetworks] = useState(feed?.allNetworks ?? true);
  const [networkIds, setNetworkIds] = useState<number[]>(feed?.networkIds ?? []);
  const [sendAfterScans, setSendAfterScans] = useState(feed?.sendAfterScans ?? true);
  const [omitStale, setOmitStale] = useState(feed?.omitStale ?? false);
  const [allowHttp, setAllowHttp] = useState(feed?.allowHttp ?? false);
  const [enabled, setEnabled] = useState(feed?.enabled ?? true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const missingNetworks = !allNetworks && networkIds.length === 0;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    const body = { name, url, secret: clearSecret ? "" : secret, clearSecret, allNetworks, networkIds: allNetworks ? [] : networkIds, sendAfterScans, omitStale, allowHttp, enabled };
    try {
      if (feed) await put(`/feeds/${feed.id}`, body);
      else await post("/feeds", body);
      onSaved(name);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={feed ? `Edit ${feed.name}` : "Add feed"} onClose={onClose} wide>
      <Banner>{error}</Banner>
      <form onSubmit={submit}>
        <div className="form-grid">
          <Field label="Name">
            <input value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} placeholder="Inventory app" />
          </Field>
          <div className="wide">
            <Field
              label="Address"
              hint={
                feed
                  ? `It sends to ${feed.urlOrigin}/… now. Leave empty to keep the address; it is never shown again.`
                  : "The full https:// address your app takes the topology at. NerdPoll encrypts it and shows only its host again."
              }
            >
              <input type="url" value={url} onChange={(event) => setUrl(event.target.value)} required={!feed} maxLength={2000} autoComplete="off" placeholder="https://inventory.example.com/nerdpoll" />
            </Field>
          </div>
          <div className="wide">
            <Field
              label="Signing secret (optional)"
              hint={
                feed?.hasSecret
                  ? "A secret is stored. Leave empty to keep it."
                  : "NerdPoll signs each delivery with it (the X-NerdPoll-Signature header), so your app can check that it came from NerdPoll."
              }
            >
              <input type="password" value={secret} onChange={(event) => setSecret(event.target.value)} maxLength={200} autoComplete="off" disabled={clearSecret} />
            </Field>
            {feed?.hasSecret ? (
              <label className="check">
                <input type="checkbox" checked={clearSecret} onChange={(event) => setClearSecret(event.target.checked)} />
                <span>Remove the stored secret</span>
              </label>
            ) : null}
          </div>
          <fieldset className="wide">
            <legend>Networks</legend>
            <label className="check">
              <input type="radio" name="feed-networks" checked={allNetworks} onChange={() => setAllNetworks(true)} />
              <span>Every network, including ones added later</span>
            </label>
            <label className="check">
              <input type="radio" name="feed-networks" checked={!allNetworks} onChange={() => setAllNetworks(false)} />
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
            <input type="checkbox" checked={sendAfterScans} onChange={(event) => setSendAfterScans(event.target.checked)} />
            <span>Send after scans</span>
          </label>
          <label className="check wide">
            <input type="checkbox" checked={omitStale} onChange={(event) => setOmitStale(event.target.checked)} />
            <span>Leave out stale devices</span>
          </label>
          <label className="check wide">
            <input type="checkbox" checked={allowHttp} onChange={(event) => setAllowHttp(event.target.checked)} />
            <span>Allow plain HTTP for this feed</span>
          </label>
          {allowHttp ? (
            <div className="wide">
              <Banner kind="warn">
                Over plain HTTP, every device name, address, and interface in the network crosses the network unencrypted, and anyone on the path can read or change it. Use it only on a
                network you control.
              </Banner>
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
          <button type="submit" className="btn btn-primary" disabled={busy || missingNetworks}>
            {busy ? "Saving…" : "Save feed"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function DeliveriesDialog({ feed, onClose }: { feed: Feed; onClose: () => void }) {
  const { data, error } = useLoad(() => get<{ items: FeedDelivery[] }>(`/feeds/${feed.id}/deliveries`), [feed.id]);
  const paged = usePaged(data?.items);
  return (
    <Modal title={`Deliveries to ${feed.name}`} onClose={onClose} wide>
      <p className="muted small">
        The newest 50. A delivery that fails with a server error or no answer is tried again after 1, 5, 30, and 120 minutes, each time with the network as it is then.
      </p>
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
                <th>Network</th>
                <th>Status</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {paged.shown.map((delivery) => (
                <tr key={delivery.id}>
                  <td className="small nowrap">{dateTime(delivery.createdAt)}</td>
                  <td className="small">
                    {delivery.kind === "test" ? "Test" : delivery.networkName}
                    {delivery.kind === "test" ? null : <div className="muted">{KIND_LABEL[delivery.kind]}</div>}
                  </td>
                  <td className="small nowrap">
                    <StatusPill status={delivery.status} />
                    <div className="muted">{delivery.attempts === 1 ? "1 attempt" : `${delivery.attempts} attempts`}</div>
                  </td>
                  <td className="small">
                    {delivery.status === "delivered" ? `HTTP ${delivery.responseCode ?? ""}` : delivery.error || "Waiting to send."}
                    {delivery.bytes !== null ? (
                      <div className="muted">
                        {delivery.devices === null ? "" : `${delivery.devices} ${delivery.devices === 1 ? "device" : "devices"}, `}
                        {size(delivery.bytes)}
                        {delivery.gzipped ? " gzip" : ""}
                      </div>
                    ) : null}
                    {delivery.status === "retrying" && delivery.nextAttemptAt ? <div className="muted">Next try {dateTime(delivery.nextAttemptAt)}</div> : null}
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
