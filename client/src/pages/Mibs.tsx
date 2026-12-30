import { useMemo, useRef, useState, type FormEvent } from "react";
import { Banner, ConfirmButton, Empty, PageHead, Pager, StatusPill, Dash } from "../components/ui";
import { del, errorText, get, post, query } from "../lib/api";
import { relativeTime } from "../lib/format";
import { useSession } from "../lib/session";
import { usePaged } from "../lib/paging";
import type { Mib } from "../lib/types";
import { useLoad } from "../lib/useLoad";

const MAX_BYTES = 2 * 1024 * 1024;

export function MibsPage() {
  const { canManageMibs } = useSession();
  const { data, error, reload } = useLoad(() => get<{ items: Mib[]; modules: string[] }>("/mibs"), []);
  const vendors = useLoad(() => get<{ items: { enterprise: number; vendor: string; oid: string }[] }>("/mibs/vendors"), []);
  const [message, setMessage] = useState("");
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);
  const [lookup, setLookup] = useState("");
  const [answer, setAnswer] = useState("");
  const [lookupError, setLookupError] = useState("");
  const [vendorFilter, setVendorFilter] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const upload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setBusy(true);
    setActionError("");
    setMessage("");
    const done: string[] = [];
    try {
      // Import in the order chosen. A MIB that imports another must come after it.
      for (const file of Array.from(files)) {
        if (file.size > MAX_BYTES) throw new Error(`${file.name} is larger than 2 MB.`);
        const source = await file.text();
        const res = await post<{ mib: Mib }>("/mibs", { fileName: file.name, source });
        done.push(`${res.mib.moduleName} (${res.mib.objectCount} objects)`);
      }
    } catch (failure) {
      setActionError(errorText(failure));
    } finally {
      if (done.length) setMessage(`Imported ${done.join(", ")}.`);
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
      await reload();
    }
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

  const remove = async (mib: Mib) => {
    setActionError("");
    setMessage("");
    try {
      await del(`/mibs/${mib.id}`);
      setMessage(`Deleted ${mib.moduleName}.`);
      await reload();
    } catch (failure) {
      setActionError(errorText(failure));
    }
  };

  const shownVendors = useMemo(() => {
    const filter = vendorFilter.trim().toLowerCase();
    return (vendors.data?.items ?? []).filter((item) => !filter || item.vendor.toLowerCase().includes(filter) || String(item.enterprise).includes(filter));
  }, [vendors.data, vendorFilter]);
  const mibPages = usePaged(data?.items, "");
  const vendorPages = usePaged(vendors.data ? shownVendors : undefined, "vendors", [vendorFilter]);

  return (
    <>
      <PageHead title="MIBs & vendors" docs="mibs" lead="Standard MIBs are built in. Import vendor MIBs to name products and translate OIDs.">
        {canManageMibs ? (
          <>
            <input ref={fileRef} type="file" accept=".mib,.my,.txt,text/plain" multiple hidden onChange={(event) => void upload(event.target.files)} />
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => fileRef.current?.click()}>
              {busy ? "Importing…" : "Import MIB files"}
            </button>
          </>
        ) : null}
      </PageHead>
      <Banner>{error || actionError || vendors.error}</Banner>
      <Banner kind="ok">{message}</Banner>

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
          <h2>Imported MIBs</h2>
        </div>
        {canManageMibs ? (
          <p className="muted small">
            Import a MIB after the MIBs it imports. NerdPoll checks each file and tells you which dependency is missing. Product MIBs (for
            example CISCO-PRODUCTS-MIB) let NerdPoll name devices by their sysObjectID.
          </p>
        ) : null}
        {!data ? (
          error ? null : <Empty>Loading MIBs…</Empty>
        ) : data.items.length === 0 ? (
          <Empty>No custom MIBs imported.</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Module</th>
                  <th>File</th>
                  <th>Objects</th>
                  <th>Imports</th>
                  <th>Status</th>
                  <th>Imported</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {mibPages.shown.map((mib) => (
                  <tr key={mib.id}>
                    <td>
                      <strong>{mib.moduleName}</strong>
                    </td>
                    <td className="mono small">{mib.fileName}</td>
                    <td>{mib.objectCount}</td>
                    <td className="small">{mib.imports.join(", ") || <Dash />}</td>
                    <td>
                      <StatusPill status={mib.loaded ? "ok" : "failed"} />
                      {mib.error ? <div className="small muted">{mib.error}</div> : null}
                    </td>
                    <td className="small">
                      {relativeTime(mib.createdAt)} by {mib.importedBy}
                    </td>
                    <td className="actions">
                      <a className="btn btn-small" href={`/api/mibs/${mib.id}/source`} target="_blank" rel="noreferrer">
                        Source
                      </a>
                      {canManageMibs ? <ConfirmButton label="Delete" question={`Delete ${mib.moduleName}?`} onConfirm={() => remove(mib)} /> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pager state={mibPages.state} total={mibPages.total} label="MIB pages" />
      </section>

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
          NerdPoll names the vendor from the IANA enterprise number in sysObjectID, and the platform and OS version from sysDescr.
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
                  <td>{item.vendor}</td>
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
    </>
  );
}
