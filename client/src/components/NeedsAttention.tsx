import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ATTENTION, notCheckedText } from "../lib/attention";
import type { Dashboard } from "../lib/types";
import { FoldCard } from "./FoldCard";
import { Empty } from "./ui";

/**
 * What needs attention (#258), above the dashboard's device table: a line for each thing above zero, which opens the
 * list it counts. What NerdPoll never looked at is named, so an empty card does not say more than it knows.
 */
export function NeedsAttention({ attention }: { attention: Dashboard["attention"] | undefined }) {
  const lines = attention?.lines ?? [];
  const unscanned = attention?.notChecked.includes("discovery");
  let body: ReactNode = <Empty>Loading what needs attention…</Empty>;
  if (attention) {
    body =
      lines.length > 0 ? (
        <ul className="attention">
          {lines.map(({ id, count }) => {
            const line = ATTENTION[id];
            return (
              <li key={id}>
                <Link to={line.to(attention)} className={`attention-line attention-${line.tone}`}>
                  <strong>{count.toLocaleString()}</strong>
                  <span>{line.text(count, attention)}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="attention-none">{unscanned ? "Nothing has been checked yet. Run a scan first." : "Nothing needs attention."}</p>
      );
  }
  return (
    <>
      <FoldCard
        id="dashboard-attention"
        fold="dashboard.attention"
        defaultOpen
        title="Needs attention"
        status={lines.length > 0 ? <span className="nav-count">{lines.length}</span> : null}
      >
        {body}
        {attention && attention.notChecked.length > 0 ? <p className="muted small attention-unchecked">{notCheckedText(attention.notChecked)}</p> : null}
      </FoldCard>
      {attention && !unscanned ? (
        <p className="small attention-changes">
          <Link to="/changes">Changes since the last scan</Link>: {attention.changes.total > 0 ? attention.changes.summary : "none"}
        </p>
      ) : null}
    </>
  );
}
