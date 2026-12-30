import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { errorText, post, query } from "../lib/api";
import { dayText, fileSize } from "../lib/format";
import { someOf } from "../lib/mibFiles";
import { usePaged } from "../lib/paging";
import type { Mib, MibImpact } from "../lib/types";
import { Chevron } from "./FoldCard";
import { missingText } from "./MibImport";
import { Dash, DownloadLink, Empty, Modal, Pager, useBusy, When } from "./ui";

type Group = { key: string; vendor: string; mibs: Mib[] };

const files = (count: number) => `${count.toLocaleString("en")} file${count === 1 ? "" : "s"}`;
const devicesOf = (count: number) => `${count.toLocaleString("en")} device${count === 1 ? "" : "s"}`;
const sizeOf = (mibs: Mib[]) => fileSize(mibs.reduce((sum, mib) => sum + mib.size, 0));
const archive = (mibs: Mib[], all: boolean) => `/api/mibs/archive${all ? "" : query({ ids: mibs.map((mib) => mib.id).join(",") })}`;

/** The imported MIBs by vendor, the ones that belong to no vendor last. */
export function groupsOf(mibs: Mib[]): Group[] {
  const groups = new Map<string, Group>();
  for (const mib of mibs) {
    const key = mib.enterprise === null ? "" : mib.vendor || String(mib.enterprise);
    const group = groups.get(key) ?? { key, vendor: key === "" ? "Standard and shared" : mib.vendor || `Enterprise ${mib.enterprise}`, mibs: [] };
    group.mibs.push(mib);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => Number(a.key === "") - Number(b.key === "") || a.vendor.localeCompare(b.vendor));
}

/** Everything someone imported, with what it is for, and the ways to change it (#286). */
export function MibList({ mibs, canManage, onReplace, onDelete }: { mibs: Mib[]; canManage: boolean; onReplace: (mib: Mib) => void; onDelete: (mibs: Mib[], title: string) => void }) {
  const [filter, setFilter] = useState("");
  const [chosen, setChosen] = useState<ReadonlySet<number>>(new Set());
  const shown = useMemo(() => {
    const text = filter.trim().toLowerCase();
    return text ? mibs.filter((mib) => [mib.moduleName, mib.fileName, mib.vendor].some((value) => value.toLowerCase().includes(text))) : mibs;
  }, [mibs, filter]);
  const groups = useMemo(() => groupsOf(shown), [shown]);
  // A MIB that is gone, or that the filter hides, is not part of what a button below would delete.
  const selected = shown.filter((mib) => chosen.has(mib.id));
  const choose = (some: Mib[], on: boolean) =>
    setChosen((now) => {
      const next = new Set(now);
      for (const mib of some) if (on) next.add(mib.id);
        else next.delete(mib.id);
      return next;
    });
  const waiting = mibs.filter((mib) => mib.missing.length > 0).length;

  return (
    <div className="stack">
      <div className="toolbar">
        {mibs.length > 5 ? <input className="input grow" type="search" value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Module, file, or vendor" aria-label="Filter imported MIBs" /> : null}
        <span className="muted small">
          {files(mibs.length)}, {sizeOf(mibs)}
          {waiting > 0 ? ` · ${waiting} with names missing` : ""}
        </span>
        <span className="toolbar-end row">
          {selected.length > 0 ? (
            <>
              <strong className="small">{selected.length} selected</strong>
              <DownloadLink small href={archive(selected, false)} name="Download the selected MIBs">
                Download
              </DownloadLink>
              <button type="button" className="btn btn-small btn-danger" onClick={() => onDelete(selected, selected.length === 1 ? `Delete ${selected[0]!.moduleName}?` : `Delete ${selected.length} MIBs?`)}>
                Delete selected
              </button>
            </>
          ) : (
            <DownloadLink small href={archive(mibs, true)} title="Every imported file, in one .zip">
              Download all
            </DownloadLink>
          )}
        </span>
      </div>
      {groups.length === 0 ? <Empty>No imported MIB matches this filter.</Empty> : null}
      {groups.map((group) => (
        <VendorGroup key={group.key} group={group} open={groups.length <= 3 || filter.trim() !== ""} chosen={chosen} canManage={canManage} onChoose={choose} onReplace={onReplace} onDelete={onDelete} />
      ))}
    </div>
  );
}

function VendorGroup({ group, open: startsOpen, chosen, canManage, onChoose, onReplace, onDelete }: { group: Group; open: boolean; chosen: ReadonlySet<number>; canManage: boolean; onChoose: (mibs: Mib[], on: boolean) => void; onReplace: (mib: Mib) => void; onDelete: (mibs: Mib[], title: string) => void }) {
  const { vendor, mibs } = group;
  // As the page has it until someone folds or opens this one.
  const [own, setOwn] = useState<boolean | null>(null);
  const open = own ?? startsOpen;
  const pages = usePaged(mibs);
  const ticked = mibs.filter((mib) => chosen.has(mib.id)).length;
  const devices = Math.max(0, ...mibs.map((mib) => mib.devices));
  return (
    <div className="mib-group" role="group" aria-label={vendor}>
      <div className="mib-group-head">
        {canManage ? <input type="checkbox" aria-label={`Select all of ${vendor}`} checked={ticked === mibs.length} ref={(box) => void (box && (box.indeterminate = ticked > 0 && ticked < mibs.length))} onChange={(event) => onChoose(mibs, event.target.checked)} /> : null}
        <button type="button" className="fold-toggle" aria-expanded={open} onClick={() => setOwn(!open)}>
          <Chevron />
          <strong>{vendor}</strong>
        </button>
        <span className="muted small">
          {files(mibs.length)}, {sizeOf(mibs)}
          {devices > 0 && group.key ? (
            <>
              {" · "}
              <Link to={`/devices${query({ vendor })}`}>devices</Link>
            </>
          ) : null}
        </span>
        <span className="toolbar-end row">
          <DownloadLink small href={archive(mibs, false)} name={`Download the MIBs of ${vendor}`}>
            Download
          </DownloadLink>
          {canManage && mibs.length > 1 ? (
            <button type="button" className="btn btn-small btn-danger" aria-label={`Delete all of ${vendor}`} onClick={() => onDelete(mibs, `Delete all ${mibs.length} MIBs of ${vendor}?`)}>
              Delete all
            </button>
          ) : null}
        </span>
      </div>
      {open ? (
        <>
          <div className="table-wrap">
            <table className="mib-table">
              <thead>
                <tr>
                  {canManage ? <th aria-label="Select" /> : null}
                  <th>MIB</th>
                  <th>Version</th>
                  <th>Names</th>
                  <th>Imported</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {pages.shown.map((mib) => (
                  <tr key={mib.id}>
                    {canManage ? (
                      <td>
                        <input type="checkbox" aria-label={`Select ${mib.moduleName}`} checked={chosen.has(mib.id)} onChange={(event) => onChoose([mib], event.target.checked)} />
                      </td>
                    ) : null}
                    <td className="break-any">
                      <strong>{mib.moduleName}</strong>
                      <div className="muted small">
                        {mib.fileName} · {fileSize(mib.size)}
                      </div>
                      {mib.error ? <div className="small change-loss">{`Can't be read: ${mib.error} Replace the file to fix it.`}</div> : null}
                      {mib.missing.length > 0 ? (
                        <div className="small mib-missing">
                          <span className="pill pill-warn">Some names missing</span> <span className="muted">{missingText(mib.missing)}</span>
                        </div>
                      ) : null}
                    </td>
                    <td className="small when">{mib.lastUpdated ? dayText(mib.lastUpdated.slice(0, 10)) : <Dash />}</td>
                    <td className="small">
                      {mib.objectCount.toLocaleString("en")}
                      {mib.devices > 0 ? <div className="muted">{`names ${devicesOf(mib.devices)}`}</div> : null}
                    </td>
                    <td className="small">
                      <When at={mib.createdAt} /> by {mib.importedBy}
                    </td>
                    <td className="actions">
                      <a className="btn btn-small" href={`/api/mibs/${mib.id}/source`} target="_blank" rel="noreferrer">
                        Source
                      </a>
                      {canManage ? (
                        <>
                          <button type="button" className="btn btn-small" onClick={() => onReplace(mib)}>
                            Replace
                          </button>
                          <button type="button" className="btn btn-small btn-danger" onClick={() => onDelete([mib], `Delete ${mib.moduleName}?`)}>
                            Delete
                          </button>
                        </>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager state={pages.state} total={pages.total} label={`${vendor} pages`} />
        </>
      ) : null}
    </div>
  );
}

/** The question before MIBs are deleted, with what would lose its name. */
export function MibDelete({ mibs, title, onClose, onDone }: { mibs: Mib[]; title: string; onClose: () => void; onDone: (deleted: string[], error: string) => void }) {
  const [impact, setImpact] = useState<MibImpact | null>(null);
  const { busy, run } = useBusy();
  const ids = useMemo(() => mibs.map((mib) => mib.id), [mibs]);
  useEffect(() => {
    let current = true;
    post<MibImpact>("/mibs/impact", { ids }).then(
      (answer) => current && setImpact(answer),
      (failure) => current && onDone([], errorText(failure)),
    );
    return () => {
      current = false;
    };
    // onDone is new on every render of the page.
  }, [ids]);
  const remove = () =>
    run(async () => {
      try {
        onDone((await post<{ deleted: string[] }>("/mibs/delete", { ids })).deleted, "");
      } catch (failure) {
        onDone([], errorText(failure));
      }
    });
  return createPortal(
    <Modal title="Delete" onClose={() => !busy && onClose()} narrow alert describedBy="mib-delete-question">
      <p id="mib-delete-question" className="confirm-question">
        {title}
      </p>
      <div className="small muted mib-impact" aria-live="polite">
        {!impact ? <p>Looking at what uses {mibs.length === 1 ? "it" : "them"}…</p> : null}
        {impact && impact.devices.length > 0 ? <p>{`${devicesOf(impact.devices.length)} will lose a model or vendor name: ${someOf(impact.devices.map((device) => device.name), 5)}.`}</p> : null}
        {impact && impact.dependents.length > 0 ? <p>{`Some names will be missing in ${someOf(impact.dependents.map((mib) => mib.moduleName), 5)}, until you import ${mibs.length === 1 ? "it" : "them"} again.`}</p> : null}
        {impact && impact.devices.length === 0 && impact.dependents.length === 0 ? <p>No device and no other MIB uses {mibs.length === 1 ? "it" : "them"}.</p> : null}
      </div>
      <div className="form-actions">
        <button type="button" className="btn" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="button" className="btn btn-danger" onClick={() => void remove()} disabled={busy || !impact}>
          Delete
        </button>
      </div>
    </Modal>,
    document.body,
  );
}
