import { Fragment, useState } from "react";
import { Link } from "react-router-dom";
import { errorText, post } from "../lib/api";
import { CABLE_KIND_LABEL, CABLE_KINDS, cablingSummary } from "../lib/nerdgram";
import type { CableCheck, CableFinding, CablingResult, Consumer } from "../lib/types";
import { Banner, When } from "./ui";

/** A diagram's cabling, in the Diagrams table (#129): a pill for differences, one for cables not seen, or all matched. */
export function CablingCell({ checks }: { checks: CableCheck[] }) {
  if (checks.length === 0) return <span className="muted">No cable map</span>;
  const done = checks.filter((check) => check.checkedAt !== null);
  const failed = checks.some((check) => check.error);
  if (done.length === 0) return <span className="muted">{failed ? "Could not check" : "Not checked yet"}</span>;
  const differences = done.reduce((total, check) => total + check.differences, 0);
  const unseen = done.reduce((total, check) => total + check.unseen, 0);
  const matched = done.reduce((total, check) => total + check.matched, 0);
  return (
    <div className="cabling-cell" aria-label={`Cabling: ${cablingSummary(checks)}`}>
      {differences ? <span className="pill pill-bad">{`${differences} difference${differences === 1 ? "" : "s"}`}</span> : null}
      {unseen ? <span className="pill pill-warn">{`${unseen} not seen`}</span> : null}
      {!differences && !unseen ? <span className="pill pill-ok">{`All ${matched} matched`}</span> : <span className="muted">{`${matched} matched`}</span>}
      {failed ? <span className="muted">A map could not be checked</span> : null}
    </div>
  );
}

/** Where a finding's neighbor is, as one phrase. */
const neighborText = (finding: CableFinding) => (finding.neighbor ? `${finding.neighbor}${finding.neighborPort ? ` ${finding.neighborPort}` : ""}` : "None");

/** One diagram's check against one map: what it found, by kind. */
function CheckCard({ check }: { check: CableCheck }) {
  const byKind = CABLE_KINDS.map((kind) => ({ kind, items: check.findings.filter((finding) => finding.kind === kind) })).filter((group) => group.items.length > 0);
  return (
    <article className="cabling-check" aria-label={`${check.networkName} against ${check.mapPath}`}>
      <header className="cabling-check-head">
        <div>
          <h4>
            {check.networkName}
            {check.combined ? <span className="pill pill-accent">Combined</span> : null}
          </h4>
          <div className="mono small muted">against {check.mapPath}</div>
        </div>
        <div className="cabling-counts small">
          <span className="cabling-count">
            <strong>{check.neighbors}</strong> neighbors
          </span>
          <span className="cabling-count">
            <strong>{check.matched}</strong> matched
          </span>
          <span className={`cabling-count${check.differences ? " bad" : ""}`}>
            <strong>{check.differences}</strong> {check.differences === 1 ? "difference" : "differences"}
          </span>
          <span className={`cabling-count${check.unseen ? " warn" : ""}`}>
            <strong>{check.unseen}</strong> not seen
          </span>
        </div>
      </header>
      <div className="small muted">
        {check.checkedAt ? (
          <>
            Checked <When at={check.checkedAt} />
          </>
        ) : (
          "Not checked yet"
        )}
        {check.leftOut > 0 ? ` · ${check.leftOut} neighbor${check.leftOut === 1 ? "" : "s"} without a port or a name left out` : ""}
      </div>
      {check.error ? <Banner kind="warn">{`The last check failed: ${check.error}${check.checkedAt ? " These are the results of the one before." : ""}`}</Banner> : null}
      {check.notes.length > 0 ? (
        <ul className="cabling-notes small">
          {check.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      ) : null}
      {check.checkedAt && byKind.length === 0 ? <p className="small cabling-clean">Every neighbor matches the map, and every recorded cable was seen.</p> : null}
      {byKind.length > 0 ? (
        <div className="table-wrap">
          <table className="cabling-table">
            <thead>
              <tr>
                <th>Device and port</th>
                <th>Neighbor seen</th>
                <th>Cable</th>
                <th>NerdGram says</th>
              </tr>
            </thead>
            <tbody>
              {byKind.map((group) => (
                <Fragment key={group.kind}>
                  <tr className="cabling-kind">
                    <th colSpan={4} scope="colgroup">
                      <span className={`pill pill-${CABLE_KIND_LABEL[group.kind].tone}`}>{group.items.length}</span> {CABLE_KIND_LABEL[group.kind].title}
                    </th>
                  </tr>
                  {group.items.map((finding, index) => (
                    <tr key={`${group.kind}-${index}`} className={`cabling-finding cabling-${CABLE_KIND_LABEL[group.kind].tone}`}>
                      <td>
                        {finding.deviceId !== null ? <Link to={`/devices/${finding.deviceId}`}>{finding.device}</Link> : finding.device}
                        <div className="mono small">{finding.interface || finding.port}</div>
                      </td>
                      <td className="small">
                        {neighborText(finding)}
                        <div className="muted">{finding.protocol.toUpperCase()}</div>
                      </td>
                      <td className="mono small cabling-cable">{finding.cable || "—"}</td>
                      <td className="small cabling-message">{finding.message}</td>
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {check.more > 0 ? <p className="small muted">{`and ${check.more} more findings not kept here`}</p> : null}
    </article>
  );
}

/**
 * Cabling in the Diagrams dialog (#129): each diagram's last check against each cable map, with
 * Check cabling now for an administrator.
 */
export function CablingSection({ consumer, checks, canCheck, onChecked }: { consumer: Consumer; checks: CableCheck[]; canCheck: boolean; onChecked: (items: CableCheck[]) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const check = async () => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const answer = await post<{ results: CablingResult[]; items: CableCheck[] }>(`/nerdgram/${consumer.id}/cabling/check`, {});
      onChecked(answer.items);
      const failed = answer.results.filter((result) => !result.ok);
      if (failed.length > 0) setError(failed.map((result) => `${result.networkName}: ${result.message}`).join(" "));
      else setMessage(answer.results.map((result) => `${result.networkName}: ${result.message}`).join(" "));
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="cabling-section" aria-labelledby="cabling-heading">
      <div className="cabling-section-head">
        <div>
          <h3 id="cabling-heading">Cabling</h3>
          <p className="small muted">
            {consumer.cableCheck
              ? "After each sync, NerdGram compares the cable maps each diagram links with the CDP and LLDP neighbors NerdPoll found."
              : "Check cabling is off for this connection. Edit it to compare NerdGram's cable maps with the neighbors NerdPoll finds."}
          </p>
        </div>
        {canCheck && consumer.cableCheck ? (
          <button type="button" className="btn small" onClick={() => void check()} disabled={busy}>
            {busy ? "Checking…" : "Check cabling now"}
          </button>
        ) : null}
      </div>
      <Banner>{error}</Banner>
      <Banner kind="ok">{message}</Banner>
      {checks.length === 0 ? (
        <p className="small muted">
          No diagram has been checked. Link a cable map to the diagram in NerdGram, or name one in the connection&rsquo;s <strong>Cable maps</strong>.
        </p>
      ) : (
        <div className="cabling-checks">
          {checks.map((item) => (
            <CheckCard key={item.id} check={item} />
          ))}
        </div>
      )}
    </section>
  );
}

/** A port on a device page (#129): how its neighbor compared with the cable maps. */
export function PortCabling({ findings }: { findings: CableFinding[] }) {
  if (findings.length === 0) return <span className="muted">—</span>;
  return (
    <div className="port-cabling">
      {findings.map((finding, index) => (
        <span key={index} className={`pill pill-${CABLE_KIND_LABEL[finding.kind].tone}`} title={finding.message}>
          {finding.kind === "unseen" ? "Not seen" : finding.kind === "port" ? "Other port" : finding.kind === "different" ? "Other device" : finding.kind === "missing" ? "Not in map" : CABLE_KIND_LABEL[finding.kind].title}
        </span>
      ))}
    </div>
  );
}
