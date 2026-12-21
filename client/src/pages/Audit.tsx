import { useEffect, useState } from "react";
import { Banner, Empty, PageHead, Pager } from "../components/ui";
import { get, query } from "../lib/api";
import { dateTime } from "../lib/format";
import type { AuditEntry } from "../lib/types";
import { useLoad } from "../lib/useLoad";

export function AuditPage() {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebounced(search.trim());
      setPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search]);
  const { data, error } = useLoad(
    () => get<{ items: AuditEntry[]; total: number; page: number; pageSize: number }>(`/audit${query({ page, pageSize, search: debounced })}`),
    [page, pageSize, debounced],
  );
  return (
    <>
      <PageHead title="Audit log" lead="Who signed in and who changed what. Secret values are never recorded." />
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
                  <td>{entry.username || "—"}</td>
                  <td>
                    <span className={`pill${/failed/.test(entry.action) ? " pill-bad" : ""}`}>{entry.action}</span>
                  </td>
                  <td>{entry.target || "—"}</td>
                  <td className="small">{entry.detail || "—"}</td>
                  <td className="mono small">{entry.ip || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!data && !error ? <Empty>Loading entries…</Empty> : null}
          {data && data.items.length === 0 ? <Empty>No entries.</Empty> : null}
        </div>
        {data ? (
          <Pager page={data.page} pages={Math.ceil(data.total / pageSize)} total={data.total} pageSize={pageSize} onPage={setPage} onPageSize={(size) => { setPageSize(size); setPage(1); }} sizes={[25, 50, 100, 200]} />
        ) : null}
      </section>
    </>
  );
}
