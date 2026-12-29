import { useEffect, useState } from "react";
import { Banner, ExportLink, Empty, PageHead, Pager, Dash } from "../components/ui";
import { get, query } from "../lib/api";
import { dateTime } from "../lib/format";
import { useKeepPage, usePageState } from "../lib/paging";
import type { AuditEntry } from "../lib/types";
import { useLoad } from "../lib/useLoad";

export function AuditPage() {
  const paging = usePageState("");
  const { page, pageSize } = paging;
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);
  const { data, error } = useLoad(
    () => get<{ items: AuditEntry[]; total: number; page: number; pageSize: number }>(`/audit${query({ page, pageSize, search: debounced })}`),
    [page, pageSize, debounced],
  );
  useKeepPage(paging, data?.total, [debounced]);
  return (
    <>
      <PageHead title="Audit log" docs="audit" lead="Who signed in and who changed what. Secret values are never recorded." />
      <Banner>{error}</Banner>
      <section className="card">
        <div className="toolbar mb">
          <input
            className="input grow"
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search action, user, target"
            aria-label="Search the audit log"
          />
          <ExportLink href={`/api/audit/export.csv${query({ search: debounced })}`} title="Every entry the search matches, not only this page" />
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>When</th>
                <th>User</th>
                <th>Action</th>
                <th>Target</th>
                <th>Detail</th>
                <th>Address</th>
              </tr>
            </thead>
            <tbody>
              {(data?.items ?? []).map((entry) => (
                <tr key={entry.id}>
                  <td className="small nowrap">{dateTime(entry.at)}</td>
                  <td>{entry.username || <Dash />}</td>
                  <td>
                    <span className={`pill${/failed/.test(entry.action) ? " pill-bad" : ""}`}>{entry.action}</span>
                  </td>
                  <td>{entry.target || <Dash />}</td>
                  <td className="small">{entry.detail || <Dash />}</td>
                  <td className="mono small">{entry.ip || <Dash />}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!data && !error ? <Empty>Loading entries…</Empty> : null}
          {data && data.items.length === 0 ? <Empty>No entries.</Empty> : null}
        </div>
        {data ? (
          <Pager state={paging} total={data.total} label="Audit log pages" />
        ) : null}
      </section>
    </>
  );
}
