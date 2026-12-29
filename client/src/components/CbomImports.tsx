import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { del, errorText, get, post, put, query } from "../lib/api";
import { inScope } from "../lib/filters";
import { useKeepPage, usePageState } from "../lib/paging";
import { useSession } from "../lib/session";
import type { CbomImport, Device } from "../lib/types";
import { useLoad } from "../lib/useLoad";
import { Banner, ConfirmButton, Empty, Field, Modal, Pager, useBusy, When } from "./ui";

type Update = (changes: Record<string, string | undefined>) => void;

/** CBOMs other tools made (#189), such as a source code scanner's: what they hold joins the assets and the policies. */
export function CbomImportsPanel({ networkId, site, update, onChange }: { networkId: string; site: string; update: Update; onChange: () => void }) {
  const { isAdmin } = useSession();
  const [editing, setEditing] = useState<CbomImport | "new" | null>(null);
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState("");
  const { data, error, reload } = useLoad(() => get<{ items: CbomImport[] }>("/crypto/cbom/imports"), []);
  const paging = usePageState("");
  const items = (data?.items ?? []).filter((item) => inScope(item, networkId, site));
  useKeepPage(paging, data && items.length);
  const changed = (words: string) => {
    setNotice(words);
    setFailure("");
    void reload();
    onChange();
  };
  const remove = async (item: CbomImport) => {
    try {
      await del(`/crypto/cbom/imports/${item.id}`);
      changed(`Deleted ${item.name}.`);
    } catch (problem) {
      setFailure(errorText(problem));
    }
  };
  if (!data) return error ? <Banner>{error}</Banner> : <Empty>Loading the imported CBOMs…</Empty>;
  const add = isAdmin ? (
    <button type="button" className="btn btn-primary" onClick={() => setEditing("new")}>
      Import a CBOM
    </button>
  ) : null;
  return (
    <>
      <Banner>{error || failure}</Banner>
      <Banner kind="ok">{notice}</Banner>
      {data.items.length === 0 ? (
        <Empty>
          <p>No CBOM from another tool yet. A crypto scan sees what the network shows; a source code or container scanner sees what the software uses inside. Import its CycloneDX file to have both in one bill, held to the same policies.</p>
          {add}
        </Empty>
      ) : items.length === 0 ? (
        <Empty>
          <p>No imported CBOM runs on a device of this network. All networks shows {data.items.length === 1 ? "the one there is" : `all ${data.items.length}`}.</p>
          {add}
        </Empty>
      ) : (
        <>
          <div className="history-head">
            <p className="muted small">What other tools found, in the assets and the policies beside what NerdPoll saw. Importing under the same name replaces the file, so a pipeline can send each build's.</p>
            {add}
          </div>
          <div className="table-wrap">
            <table className="crypto-table imports-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Runs on</th>
                  <th>Assets</th>
                  <th>Made by</th>
                  <th>Imported</th>
                  <th>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.slice((paging.page - 1) * paging.pageSize, paging.page * paging.pageSize).map((item) => (
                  <tr key={item.id}>
                    <td className="cbom-name">
                      <button type="button" className="link-button" title="Show its assets" onClick={() => update({ tab: undefined, networkId: undefined, site: undefined, source: "imported", q: `Imported CBOM ${item.name}` })}>
                        {item.name}
                      </button>
                      {item.subject && item.subject !== item.name ? <div className="muted small">{item.subject}</div> : null}
                    </td>
                    <td>
                      {item.device ? (
                        <>
                          <Link to={`/devices/${item.device.id}`}>{item.device.name}</Link>
                          <div className="muted small">{item.device.networkName}</div>
                        </>
                      ) : (
                        <span className="muted">No device</span>
                      )}
                    </td>
                    <td>
                      {item.assets}
                      <div className="muted small">
                        {item.weak} broken, {item.vulnerable} quantum-vulnerable
                      </div>
                    </td>
                    <td>
                      {item.tool || <span className="muted">Not said</span>}
                      <div className="muted small">CycloneDX {item.specVersion}</div>
                    </td>
                    <td>
                      <When at={item.importedAt} />
                      <div className="muted small">by {item.importedBy}</div>
                    </td>
                    <td className="actions">
                      {isAdmin ? (
                        <>
                          <button type="button" className="btn btn-small" aria-label={`Edit ${item.name}`} onClick={() => setEditing(item)}>
                            Edit
                          </button>
                          <ConfirmButton label="Delete" question={`Delete ${item.name}? Its assets leave the CBOM and the policies. The file it came from is not touched.`} onConfirm={() => remove(item)} />
                        </>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager state={paging} total={items.length} label="Import pages" />
        </>
      )}
      {editing ? (
        <ImportDialog
          item={editing === "new" ? null : editing}
          names={data.items.map((item) => item.name.toLowerCase())}
          onClose={() => setEditing(null)}
          onSaved={(words) => {
            setEditing(null);
            changed(words);
          }}
        />
      ) : null}
    </>
  );
}

const MAX_BYTES = 20 * 1024 * 1024;
type Match = Pick<Device, "id" | "name" | "managementIp">;
const written = (device: Match) => (device.name && device.name !== device.managementIp ? `${device.name} (${device.managementIp})` : device.managementIp);

function ImportDialog({ item, names, onClose, onSaved }: { item: CbomImport | null; names: string[]; onClose: () => void; onSaved: (words: string) => void }) {
  const [name, setName] = useState(item?.name ?? "");
  const [file, setFile] = useState<{ name: string; body: unknown } | null>(null);
  const [device, setDevice] = useState(item?.device?.name ?? "");
  const [matches, setMatches] = useState<Match[]>([]);
  const [error, setError] = useState("");
  const { busy, run } = useBusy();
  const search = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(search.current), []);
  /** Offers the devices that match, once the typing pauses. */
  const type = (value: string) => {
    setDevice(value);
    clearTimeout(search.current);
    const words = value.trim();
    if (!words || matches.some((match) => written(match) === words)) return;
    search.current = setTimeout(() => {
      get<{ items: Match[] }>(`/devices${query({ search: words, pageSize: 20 })}`)
        .then((found) => setMatches(found.items))
        .catch(() => undefined);
    }, 200);
  };

  const read = async (chosen: File | undefined) => {
    setFile(null);
    setError("");
    if (!chosen) return;
    if (chosen.size > MAX_BYTES) return setError("The file is over 20 MB.");
    try {
      const body = JSON.parse(await chosen.text()) as { metadata?: { component?: { name?: unknown } } };
      setFile({ name: chosen.name, body });
      const subject = body?.metadata?.component?.name;
      if (!name) setName((typeof subject === "string" && subject ? subject : chosen.name.replace(/(\.cdx|\.cbom)?\.json$/i, "")).slice(0, 120));
    } catch {
      setError(`${chosen.name} is not a JSON file.`);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const words = device.trim();
    const known = words && words === item?.device?.name ? item.device.id : matches.find((match) => written(match) === words || match.name === words || match.managementIp === words)?.id;
    if (words && known === undefined) return setError(`Choose a device NerdPoll knows from the list, or leave the field empty.`);
    if (!item && !file) return setError("Choose a CycloneDX JSON file.");
    void run(async () => {
      try {
        if (item) {
          await put(`/crypto/cbom/imports/${item.id}`, { name: name.trim(), deviceId: known ?? null });
          onSaved(`Saved ${name.trim()}.`);
        } else {
          const done = await post<{ import: CbomImport; replaced: boolean }>(`/crypto/cbom/imports${query({ name: name.trim(), deviceId: known })}`, file!.body);
          onSaved(`${done.replaced ? "Replaced" : "Imported"} ${done.import.name}: ${done.import.assets} asset${done.import.assets === 1 ? "" : "s"}, ${done.import.weak} broken, ${done.import.vulnerable} quantum-vulnerable.`);
        }
      } catch (failure) {
        setError(errorText(failure));
      }
    });
  };
  const replaces = !item && names.includes(name.trim().toLowerCase());
  return (
    <Modal title={item ? `Edit ${item.name}` : "Import a CBOM"} onClose={onClose}>
      <form onSubmit={submit}>
        <Banner>{error}</Banner>
        <div className="stack">
          {item ? null : (
            <Field label="CycloneDX file" hint={file ? `Read ${file.name}.` : "JSON, version 1.4 to 1.7, up to 20 MB. Key material in it is never kept."}>
              <input type="file" accept=".json,application/json" onChange={(event) => void read(event.target.files?.[0])} />
            </Field>
          )}
          <Field label="Name" hint={replaces ? "A CBOM of this name is imported already: this file replaces it." : "The application or image it describes."}>
            <input value={name} maxLength={120} required onChange={(event) => setName(event.target.value)} />
          </Field>
          <Field label="Runs on" hint="The device that runs it, so it counts in that device's network. Empty: it counts only under All networks.">
            <input value={device} list="import-devices" autoComplete="off" placeholder="Device name or address" onChange={(event) => type(event.target.value)} />
          </Field>
          <datalist id="import-devices">
            {matches.map((match) => (
              <option key={match.id} value={written(match)} />
            ))}
          </datalist>
        </div>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Saving…" : "Save CBOM"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
