import { useState, type FormEvent } from "react";
import { del, errorText, get, post, put } from "../lib/api";
import { usePaged } from "../lib/paging";
import type { NetboxAction, NetboxConnection, NetboxReport, Network } from "../lib/types";
import { useLoad } from "../lib/useLoad";
import { FoldCard, ListStatus } from "./FoldCard";
import { Banner, ConfirmButton, Empty, Field, Modal, Pager, StatusPill, When } from "./ui";

/** Which networks a connection syncs, by name. */
function networkNames(connection: NetboxConnection, networks: Network[]): string {
  if (connection.allNetworks) return "Every network";
  if (connection.networkIds.length === 0) return "None of its networks exist any more";
  return connection.networkIds.map((id) => networks.find((network) => network.id === id)?.name ?? `#${id}`).join(", ");
}

const ACTION_LABEL: Record<NetboxAction, string> = {
  create: "Create",
  change: "Change",
  conflict: "Conflict",
  delete: "Delete",
  leave: "Leave",
  error: "Error",
};

const ACTION_CLASS: Record<NetboxAction, string> = {
  create: "pill-ok",
  change: "pill-accent",
  conflict: "pill-warn",
  delete: "pill-bad",
  leave: "",
  error: "pill-bad",
};

/** NetBox outputs (#75): create and update devices, interfaces, addresses, cables, and VLANs in NetBox. */
export function NetboxCard() {
  const { data, error, reload } = useLoad(() => get<{ items: NetboxConnection[] }>("/netbox"), []);
  const paged = usePaged(data?.items);
  const networks = useLoad(() => get<{ items: Network[] }>("/networks"), []);
  const [editing, setEditing] = useState<NetboxConnection | "new" | null>(null);
  const [report, setReport] = useState<{ name: string; report: NetboxReport } | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState<{ id: number; what: "test" | "dry-run" | "sync" } | null>(null);
  const allNetworks = networks.data?.items ?? [];

  const test = async (connection: NetboxConnection) => {
    setBusy({ id: connection.id, what: "test" });
    setMessage(null);
    try {
      const res = await post<{ ok: boolean; message: string }>(`/netbox/${connection.id}/test`);
      setMessage({ kind: res.ok ? "ok" : "error", text: `${connection.name}: ${res.message}` });
      await reload();
    } catch (failure) {
      setMessage({ kind: "error", text: errorText(failure) });
    } finally {
      setBusy(null);
    }
  };

  const run = async (connection: NetboxConnection, what: "dry-run" | "sync") => {
    setBusy({ id: connection.id, what });
    setMessage(null);
    try {
      const res = what === "sync" ? await post<NetboxReport>(`/netbox/${connection.id}/sync`) : await post<NetboxReport>(`/netbox/${connection.id}/dry-run`);
      setReport({ name: connection.name, report: res });
      await reload();
    } catch (failure) {
      setMessage({ kind: "error", text: errorText(failure) });
    } finally {
      setBusy(null);
    }
  };

  const remove = async (connection: NetboxConnection) => {
    setMessage(null);
    try {
      await del(`/netbox/${connection.id}`);
      setMessage({ kind: "ok", text: `Deleted ${connection.name}. Nothing in NetBox was changed.` });
      await reload();
    } catch (failure) {
      setMessage({ kind: "error", text: errorText(failure) });
    }
  };

  return (
    <FoldCard
      id="netbox"
      fold="settings.netbox"
      title="NetBox"
      summary="Keep a NetBox in step with what NerdPoll discovers."
      status={<ListStatus items={data?.items.map((item) => ({ enabled: item.enabled, failed: item.lastSyncStatus === "failed" }))} />}
      about="Keep NetBox in step with what NerdPoll discovers: devices, interfaces, IP addresses, VLANs, and cables from CDP and LLDP. NerdPoll changes only what it created, and marks each with the tag nerdpoll. Run a dry run first to see what a sync would write."
      actions={
        <button type="button" className="btn btn-primary" onClick={() => setEditing("new")}>
          Add NetBox
        </button>
      }
    >
      <Banner>{error}</Banner>
      {message ? <Banner kind={message.kind}>{message.text}</Banner> : null}
      {!data ? (
        error ? null : <Empty>Loading NetBox connections…</Empty>
      ) : data.items.length === 0 ? (
        <Empty>No NetBox connection yet. Add one to keep a NetBox up to date with what NerdPoll discovers.</Empty>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Name</th>
                <th>NetBox</th>
                <th>Networks</th>
                <th>Last sync</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {paged.shown.map((connection) => (
                <tr key={connection.id}>
                  <td>
                    <strong>{connection.name}</strong>
                    <div className="chips">
                      {connection.enabled ? null : <span className="pill pill-warn">Off</span>}
                      {connection.deleteRemoved ? <span className="pill">Deletes removed devices</span> : null}
                      {connection.allowHttp && connection.baseUrl.startsWith("http:") ? <span className="pill pill-warn">Plain HTTP</span> : null}
                    </div>
                  </td>
                  <td className="small">
                    <span className="mono">{connection.baseUrl}</span>
                    <div className="muted">
                      {connection.netboxVersion ? `NetBox ${connection.netboxVersion} · ` : ""}
                      {connection.syncAfterScans ? "After each scan" : "Only with Sync now"}
                    </div>
                  </td>
                  <td className="small">{networkNames(connection, allNetworks)}</td>
                  <td className="small">
                    {connection.lastSyncAt ? (
                      <>
                        <StatusPill status={connection.lastSyncStatus} /> <When at={connection.lastSyncAt} />
                        {connection.lastSyncMessage ? <div className="muted">{connection.lastSyncMessage}</div> : null}
                      </>
                    ) : (
                      <span className="muted">Never</span>
                    )}
                  </td>
                  <td className="actions wrap">
                    <button type="button" className="btn btn-small" disabled={busy?.id === connection.id || !connection.enabled} onClick={() => void run(connection, "sync")}>
                      {busy?.id === connection.id && busy.what === "sync" ? "Syncing…" : "Sync now"}
                    </button>
                    <button type="button" className="btn btn-small" disabled={busy?.id === connection.id} onClick={() => void run(connection, "dry-run")}>
                      {busy?.id === connection.id && busy.what === "dry-run" ? "Checking…" : "Dry run"}
                    </button>
                    <button type="button" className="btn btn-small" disabled={busy?.id === connection.id} onClick={() => void test(connection)}>
                      {busy?.id === connection.id && busy.what === "test" ? "Testing…" : "Test"}
                    </button>
                    <button type="button" className="btn btn-small" onClick={() => setEditing(connection)}>
                      Edit
                    </button>
                    <ConfirmButton label="Delete" question={`Delete the NetBox connection ${connection.name}? Nothing in NetBox is changed.`} onConfirm={() => remove(connection)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager state={paged.state} total={paged.total} label="NetBox connection pages" />
      {editing ? (
        <NetboxForm
          connection={editing === "new" ? null : editing}
          networks={allNetworks}
          onClose={() => setEditing(null)}
          onSaved={(name) => {
            setEditing(null);
            setMessage({ kind: "ok", text: `Saved ${name}. Use Test, then Dry run, to check it.` });
            void reload();
          }}
        />
      ) : null}
      {report ? <ReportDialog name={report.name} report={report.report} onClose={() => setReport(null)} /> : null}
    </FoldCard>
  );
}

function NetboxForm({
  connection,
  networks,
  onClose,
  onSaved,
}: {
  connection: NetboxConnection | null;
  networks: Network[];
  onClose: () => void;
  onSaved: (name: string) => void;
}) {
  const [name, setName] = useState(connection?.name ?? "");
  const [url, setUrl] = useState(connection?.baseUrl ?? "");
  const [token, setToken] = useState("");
  const [allNetworks, setAllNetworks] = useState(connection?.allNetworks ?? true);
  const [networkIds, setNetworkIds] = useState<number[]>(connection?.networkIds ?? []);
  const [syncAfterScans, setSyncAfterScans] = useState(connection?.syncAfterScans ?? true);
  const [deleteRemoved, setDeleteRemoved] = useState(connection?.deleteRemoved ?? false);
  const [allowHttp, setAllowHttp] = useState(connection?.allowHttp ?? false);
  const [enabled, setEnabled] = useState(connection?.enabled ?? true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const missingNetworks = !allNetworks && networkIds.length === 0;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    const body = { name, url, token, allNetworks, networkIds: allNetworks ? [] : networkIds, syncAfterScans, deleteRemoved, allowHttp, enabled };
    try {
      if (connection) await put(`/netbox/${connection.id}`, body);
      else await post("/netbox", body);
      onSaved(name);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={connection ? `Edit ${connection.name}` : "Add NetBox"} onClose={onClose} wide>
      <Banner>{error}</Banner>
      <form onSubmit={submit}>
        <div className="form-grid">
          <Field label="Name">
            <input value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} placeholder="NetBox" />
          </Field>
          <div className="wide">
            <Field label="NetBox address" hint="The address you open NetBox at, such as https://netbox.example.com. NetBox 4.0 or later.">
              <input type="url" value={url} onChange={(event) => setUrl(event.target.value)} required maxLength={2000} autoComplete="off" placeholder="https://netbox.example.com" />
            </Field>
          </div>
          <div className="wide">
            <Field
              label="API token"
              hint={
                connection?.hasToken
                  ? "A token is stored. Leave empty to keep it."
                  : "A write-enabled token whose user has the permissions in the NetBox section of the docs. NerdPoll encrypts it and never shows it again."
              }
            >
              <input type="password" value={token} onChange={(event) => setToken(event.target.value)} required={!connection} maxLength={400} autoComplete="off" />
            </Field>
          </div>
          <fieldset className="wide">
            <legend>Networks</legend>
            <label className="check">
              <input type="radio" name="netbox-networks" checked={allNetworks} onChange={() => setAllNetworks(true)} />
              <span>Every network, including ones added later</span>
            </label>
            <label className="check">
              <input type="radio" name="netbox-networks" checked={!allNetworks} onChange={() => setAllNetworks(false)} />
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
            <input type="checkbox" checked={syncAfterScans} onChange={(event) => setSyncAfterScans(event.target.checked)} />
            <span>Sync after scans</span>
          </label>
          <label className="check wide">
            <input type="checkbox" checked={deleteRemoved} onChange={(event) => setDeleteRemoved(event.target.checked)} />
            <span>Delete removed devices</span>
          </label>
          {deleteRemoved ? (
            <div className="wide">
              <Banner kind="warn">
                When a network&apos;s Remove after takes a device out of NerdPoll, the next sync deletes it from NetBox, with its interfaces, their addresses, and its cables. Only devices NerdPoll created
                are deleted. Run a dry run to see which.
              </Banner>
            </div>
          ) : null}
          <label className="check wide">
            <input type="checkbox" checked={allowHttp} onChange={(event) => setAllowHttp(event.target.checked)} />
            <span>Allow plain HTTP for this connection</span>
          </label>
          {allowHttp ? (
            <div className="wide">
              <Banner kind="warn">
                Over plain HTTP, the API token and every device, address, and interface cross the network unencrypted, and anyone on the path can read or change them. Use it only on
                a network you control.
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
            {busy ? "Saving…" : "Save connection"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function ReportDialog({ name, report, onClose }: { name: string; report: NetboxReport; onClose: () => void }) {
  const { counts } = report;
  const lines = usePaged(report.lines);
  const tally: [string, number][] = [
    [report.dryRun ? "Would create" : "Created", counts.created],
    [report.dryRun ? "Would change" : "Changed", counts.changed],
    ["Unchanged", counts.unchanged],
    ["Conflicts", counts.conflicts],
    [report.dryRun ? "Would delete" : "Deleted", counts.deleted],
    ["Left in NetBox", counts.left],
    ["Refused", counts.errors],
  ];
  return (
    <Modal title={report.dryRun ? `Dry run: ${name}` : `Sync: ${name}`} onClose={onClose} wide>
      <Banner kind={report.status === "ok" ? "ok" : report.status === "partial" ? "warn" : "error"}>{report.message}</Banner>
      {report.dryRun ? <p className="muted small">Nothing was written to NetBox. Unchanged objects are counted, not listed.</p> : null}
      <div className="stats compact" aria-label="Totals">
        {tally.map(([label, count]) => (
          <div key={label} className="stat">
            <strong>{count}</strong>
            <span>{label}</span>
          </div>
        ))}
      </div>
      {report.lines.length === 0 ? (
        report.status === "failed" ? null : <Empty>{report.dryRun ? "NetBox already matches. A sync would write nothing." : "NetBox already matched. Nothing was written."}</Empty>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Action</th>
                <th>Object</th>
                <th>Name</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {lines.shown.map((line, index) => (
                <tr key={index}>
                  <td className="small nowrap">
                    <span className={`pill ${ACTION_CLASS[line.action]}`}>{ACTION_LABEL[line.action]}</span>
                  </td>
                  <td className="small nowrap">{line.object}</td>
                  <td className="small">{line.name}</td>
                  <td className="small muted">{line.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager state={lines.state} total={lines.total} label="Report pages" />
      {report.moreLines > 0 ? <p className="muted small">And {report.moreLines} more, not listed.</p> : null}
      <div className="form-actions">
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
}
