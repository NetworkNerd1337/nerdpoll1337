import { useMemo, useRef, useState, type DragEvent, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { MibImport, type Imported } from "../components/MibImport";
import { MibDelete, MibList } from "../components/MibList";
import { Banner, Empty, Field, Modal, PageHead, Pager, useBusy } from "../components/ui";
import { errorText, get, put, query } from "../lib/api";
import { droppedFiles, foundFile, someOf, type Found } from "../lib/mibFiles";
import { usePaged } from "../lib/paging";
import { useSession } from "../lib/session";
import type { Mib, MibVendor } from "../lib/types";
import { useLoad } from "../lib/useLoad";

type Choice = { found: Promise<Found[]>; replacing: Mib | null };
type Done = { text: string; devices: number; to: string };

/** Lets one input choose a folder: every browser has it, and React has no name for it. */
const FOLDER = { webkitdirectory: "" } as Record<string, string>;

/** `12 devices now have a model or vendor name.`, with the page that lists them. */
function doneOf({ items, devices }: Imported): Done {
  const vendors = new Set(items.filter((mib) => mib.devices > 0 && mib.vendor).map((mib) => mib.vendor));
  return { text: `Imported ${someOf(items.map((mib) => mib.moduleName), 5)}.`, devices: devices.length, to: `/devices${query({ vendor: vendors.size === 1 ? [...vendors][0] : "" })}` };
}

export function MibsPage() {
  const { canManageMibs } = useSession();
  const { data, error, reload } = useLoad(() => get<{ items: Mib[]; modules: string[] }>("/mibs"), []);
  const vendors = useLoad(() => get<{ items: MibVendor[] }>("/mibs/vendors"), []);
  const [done, setDone] = useState<Done | null>(null);
  const [actionError, setActionError] = useState("");
  const [choice, setChoice] = useState<Choice | null>(null);
  const [deleting, setDeleting] = useState<{ mibs: Mib[]; title: string } | null>(null);
  const [naming, setNaming] = useState<MibVendor | null>(null);
  const [over, setOver] = useState(false);
  const [lookup, setLookup] = useState("");
  const [answer, setAnswer] = useState("");
  const [lookupError, setLookupError] = useState("");
  const [vendorFilter, setVendorFilter] = useState("");
  const filesRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const replaceRef = useRef<HTMLInputElement>(null);
  const replacing = useRef<Mib | null>(null);

  const begin = (found: Promise<Found[]>, instead: Mib | null = null) => {
    setActionError("");
    setDone(null);
    setChoice({ found, replacing: instead });
  };
  const take = (input: HTMLInputElement, instead: Mib | null = null) => {
    const files = [...(input.files ?? [])];
    // The same file can be chosen again, after it was corrected.
    input.value = "";
    if (files.length > 0) begin(Promise.resolve(files.map(foundFile)), instead);
  };
  const drop = (event: DragEvent) => {
    event.preventDefault();
    setOver(false);
    if (event.dataTransfer.types.includes("Files")) begin(droppedFiles(event.dataTransfer));
  };
  const refresh = () => Promise.all([reload(), vendors.reload()]);
  const say = (next: Done | null, problem = "") => {
    setDone(next);
    setActionError(problem);
    void refresh();
  };
  const imported = (result: Imported) => {
    setChoice(null);
    say(doneOf(result), result.failed ? `The rest was not imported: ${result.failed}` : "");
  };
  const deleted = (names: string[], problem: string) => {
    setDeleting(null);
    say(names.length > 0 ? { text: `Deleted ${someOf(names, 5)}.`, devices: 0, to: "" } : null, problem);
  };

  const translate = async (event: FormEvent) => {
    event.preventDefault();
    setAnswer("");
    setLookupError("");
    const text = lookup.trim();
    try {
      if (/^\.?\d+(\.\d+)*$/.test(text)) {
        const res = await get<{ oid: string; name: string | null }>(`/mibs/translate${query({ oid: text })}`);
        setAnswer(res.name ? `${res.oid} = ${res.name}` : `No loaded MIB names ${res.oid}.`);
      } else {
        const res = await get<{ name: string; oid: string | null }>(`/mibs/translate${query({ name: text })}`);
        setAnswer(res.oid ? `${res.name} = ${res.oid}` : `No loaded MIB defines ${res.name}.`);
      }
    } catch (failure) {
      setLookupError(errorText(failure));
    }
  };

  const shownVendors = useMemo(() => {
    const filter = vendorFilter.trim().toLowerCase();
    return (vendors.data?.items ?? []).filter((item) => !filter || item.vendor.toLowerCase().includes(filter) || String(item.enterprise).includes(filter));
  }, [vendors.data, vendorFilter]);
  const vendorPages = usePaged(vendors.data ? shownVendors : undefined, "vendors", [vendorFilter]);

  return (
    <>
      <PageHead title="MIBs & vendors" docs="mibs" lead="NerdPoll knows the standard MIBs and most vendors. Add a vendor's own MIBs to name its models, and the vendor itself." />
      <Banner>{error || actionError || vendors.error}</Banner>
      <Banner kind="ok">
        {done ? (
          <>
            {done.text}
            {done.devices > 0 ? (
              <>
                {` ${done.devices} device${done.devices === 1 ? " has" : "s have"} a new model or vendor name. `}
                <Link to={done.to}>Show devices</Link>
              </>
            ) : null}
          </>
        ) : null}
      </Banner>

      <section className="card">
        <div className="card-head">
          <h2>Imported MIBs</h2>
        </div>
        {canManageMibs ? (
          <div
            className={`mib-drop${over ? " over" : ""}`}
            role="group"
            aria-label="Import MIB files"
            onDragOver={(event) => {
              event.preventDefault();
              setOver(true);
            }}
            onDragLeave={(event) => !event.currentTarget.contains(event.relatedTarget as Node | null) && setOver(false)}
            onDrop={drop}
          >
            <span>
              <strong>Drop MIB files, a folder, or a .zip here</strong>
              <span className="muted small">Any order, everything the vendor gave you. NerdPoll picks out the MIBs and shows what it found before it stores anything.</span>
            </span>
            <span className="row">
              <button type="button" className="btn btn-primary" onClick={() => filesRef.current?.click()}>
                Import MIB files
              </button>
              <button type="button" className="btn" onClick={() => folderRef.current?.click()}>
                Choose a folder
              </button>
            </span>
            <input ref={filesRef} type="file" multiple hidden aria-label="MIB files" onChange={(event) => take(event.target)} />
            <input ref={folderRef} type="file" multiple hidden aria-label="Folder of MIB files" {...FOLDER} onChange={(event) => take(event.target)} />
            <input ref={replaceRef} type="file" hidden aria-label="Replacement file" onChange={(event) => take(event.target, replacing.current)} />
          </div>
        ) : null}
        {!data ? (
          error ? null : <Empty>Loading MIBs…</Empty>
        ) : data.items.length === 0 ? (
          <Empty>No custom MIBs imported.</Empty>
        ) : (
          <MibList
            mibs={data.items}
            canManage={canManageMibs}
            onReplace={(mib) => {
              replacing.current = mib;
              replaceRef.current?.click();
            }}
            onDelete={(mibs, title) => {
              setDone(null);
              setActionError("");
              setDeleting({ mibs, title });
            }}
          />
        )}
      </section>

      <div className="grid-2">
        <section className="card">
          <h2>OID lookup</h2>
          <form className="row" onSubmit={translate}>
            <input className="input grow" value={lookup} onChange={(event) => setLookup(event.target.value)} placeholder="1.3.6.1.2.1.31.1.1.1.1 or IF-MIB::ifName" aria-label="OID or name" required />
            <button type="submit" className="btn">
              Translate
            </button>
          </form>
          <Banner>{lookupError}</Banner>
          {answer ? <p className="mono gap-top">{answer}</p> : null}
        </section>
        <section className="card">
          <h2>Loaded modules</h2>
          <p className="muted small">{data?.modules.length ?? 0} modules, built in and imported.</p>
          <div className="chips">
            {(data?.modules ?? []).map((name) => (
              <span className="pill" key={name}>
                {name}
              </span>
            ))}
          </div>
        </section>
      </div>

      <section className="card">
        <div className="card-head">
          <h2>Vendor identification</h2>
          <input
            className="input"
            type="search"
            value={vendorFilter}
            onChange={(event) => setVendorFilter(event.target.value)}
            placeholder="Vendor or enterprise number"
            aria-label="Filter vendors"
          />
        </div>
        <p className="muted small">
          NerdPoll names the vendor from the IANA enterprise number in sysObjectID, and the platform and OS version from sysDescr. A vendor NerdPoll does not know gets its
          name from an imported MIB.
        </p>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Vendor</th>
                <th>Enterprise</th>
                <th>OID prefix</th>
              </tr>
            </thead>
            <tbody>
              {vendorPages.shown.map((item) => (
                <tr key={item.enterprise}>
                  <td>
                    {item.vendor}
                    {item.module ? (
                      <span className="mib-vendor small">
                        <span className="pill pill-accent" title={`Named by the imported MIB ${item.module}`}>
                          {item.vendor === item.given ? `from ${item.module}` : `${item.module} says ${item.given}`}
                        </span>
                        {canManageMibs ? (
                          <button type="button" className="text-link" aria-label={`Rename ${item.vendor}`} onClick={() => setNaming(item)}>
                            Rename
                          </button>
                        ) : null}
                      </span>
                    ) : null}
                  </td>
                  <td>{item.enterprise}</td>
                  <td className="mono small">{item.oid}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!vendors.data && !vendors.error ? <Empty>Loading vendors…</Empty> : null}
          {vendors.data && shownVendors.length === 0 ? <Empty>No vendor matches this filter.</Empty> : null}
        </div>
        <Pager state={vendorPages.state} total={vendorPages.total} label="Vendor pages" />
      </section>

      {choice ? <MibImport found={choice.found} replacing={choice.replacing} onClose={() => setChoice(null)} onDone={imported} /> : null}
      {deleting ? <MibDelete {...deleting} onClose={() => setDeleting(null)} onDone={deleted} /> : null}
      {naming ? (
        <VendorNaming
          vendor={naming}
          onClose={() => setNaming(null)}
          onDone={(name, devices) => {
            setNaming(null);
            say({ text: `Enterprise ${naming.enterprise} is now ${name}.`, devices, to: `/devices${query({ vendor: name })}` });
          }}
        />
      ) : null}
    </>
  );
}

/** Corrects the name a MIB gives its vendor, such as "Example Networks, a division of Example Corporation". */
function VendorNaming({ vendor, onClose, onDone }: { vendor: MibVendor; onClose: () => void; onDone: (name: string, devices: number) => void }) {
  const [name, setName] = useState(vendor.vendor);
  const [error, setError] = useState("");
  const { busy, run, submit } = useBusy();
  const save = async (value: string) => {
    setError("");
    try {
      const answer = await put<{ vendor: { name: string }; devices: number[] }>(`/mibs/vendors/${vendor.enterprise}`, { name: value });
      onDone(answer.vendor.name, answer.devices.length);
    } catch (failure) {
      setError(errorText(failure));
    }
  };
  return (
    <Modal title="Rename vendor" onClose={onClose} narrow>
      <form className="stack" onSubmit={submit(() => save(name.trim()))}>
        <Banner>{error}</Banner>
        <Field label="Vendor name" hint={`${vendor.module} says ${vendor.given}. Its devices show the new name at once.`}>
          <input value={name} onChange={(event) => setName(event.target.value)} maxLength={60} required />
        </Field>
        <div className="form-actions">
          {vendor.vendor === vendor.given ? null : (
            <button type="button" className="btn" disabled={busy} onClick={() => void run(() => save(""))}>
              Use the MIB&apos;s name
            </button>
          )}
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || name.trim() === ""}>
            Save
          </button>
        </div>
      </form>
    </Modal>
  );
}
