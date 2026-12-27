import { Fragment, useState } from "react";
import { Link } from "react-router-dom";
import { errorText, post } from "../lib/api";
import { PLAN_KIND_LABEL, PLAN_KINDS, planSummary } from "../lib/nerdgram";
import type { Consumer, PlanCheck, PlanCheckResult, PlanFinding } from "../lib/types";
import { Banner, When } from "./ui";

/** A diagram's IP and VLAN plans, in the Diagrams table (#130): a pill for differences, one for rows not seen, or all as planned. */
export function PlansCell({ checks }: { checks: PlanCheck[] }) {
  if (checks.length === 0) return <span className="muted">No IP plan</span>;
  const done = checks.filter((check) => check.checkedAt !== null);
  const failed = checks.some((check) => check.error);
  if (done.length === 0) return <span className="muted">{failed ? "Could not check" : "Not checked yet"}</span>;
  const differences = done.reduce((total, check) => total + check.differences, 0);
  const unseen = done.reduce((total, check) => total + check.unseen, 0);
  const matched = done.reduce((total, check) => total + check.matched, 0);
  return (
    <div className="cabling-cell" aria-label={`IP plans: ${planSummary(checks)}`}>
      {differences ? <span className="pill pill-bad">{`${differences} difference${differences === 1 ? "" : "s"}`}</span> : null}
      {unseen ? <span className="pill pill-warn">{`${unseen} not seen`}</span> : null}
      {!differences && !unseen ? <span className="pill pill-ok">{`All ${matched} as planned`}</span> : <span className="muted">{`${matched} as planned`}</span>}
      {failed ? <span className="muted">A plan could not be checked</span> : null}
    </div>
  );
}

/** Where in the plan a finding points: its table and row. */
const rowText = (finding: PlanFinding) => `${finding.table === "subnets" ? "Subnets" : finding.table === "vlans" ? "VLANs" : "Hosts"}${finding.rowId ? ` · ${finding.rowId}` : " · no row"}`;

/** What a finding is about: an address, or a VLAN. */
const subjectText = (finding: PlanFinding) => finding.address || (finding.vlan !== null ? `VLAN ${finding.vlan}` : "—");

/** One diagram's check against one plan: what it found, by kind. */
function PlanCheckCard({ check }: { check: PlanCheck }) {
  const byKind = PLAN_KINDS.map((kind) => ({ kind, items: check.findings.filter((finding) => finding.kind === kind) })).filter((group) => group.items.length > 0);
  return (
    <article className="cabling-check" aria-label={`${check.networkName} against ${check.planPath}`}>
      <header className="cabling-check-head">
        <div>
          <h4>
            {check.networkName}
            {check.combined ? <span className="pill pill-accent">Combined</span> : null}
          </h4>
          <div className="mono small muted">
            against {check.planName ? <span className="plan-name">{check.planName} · </span> : null}
            {check.planPath}
          </div>
          {check.planUrl ? (
            <a className="small plan-open" href={check.planUrl} target="_blank" rel="noreferrer">
              Open the plan in NerdGram
            </a>
          ) : null}
        </div>
        <div className="cabling-counts small">
          <span className="cabling-count">
            <strong>{check.addresses}</strong> {check.addresses === 1 ? "address" : "addresses"}
          </span>
          <span className="cabling-count">
            <strong>{check.vlans}</strong> {check.vlans === 1 ? "VLAN" : "VLANs"}
          </span>
          <span className="cabling-count">
            <strong>{check.matched}</strong> as planned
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
      </div>
      {check.error ? <Banner kind="warn">{`The last check failed: ${check.error}${check.checkedAt ? " These are the results of the one before." : ""}`}</Banner> : null}
      {check.checkedAt && byKind.length === 0 ? <p className="small cabling-clean">Every address, VRF, gateway, VLAN, and host NerdPoll found is as the plan says.</p> : null}
      {byKind.length > 0 ? (
        <div className="table-wrap">
          <table className="cabling-table plans-table">
            <thead>
              <tr>
                <th>Device and interface</th>
                <th>Address or VLAN</th>
                <th>Plan row</th>
                <th>What differs</th>
              </tr>
            </thead>
            <tbody>
              {byKind.map((group) => (
                <Fragment key={group.kind}>
                  <tr className="cabling-kind">
                    <th colSpan={4} scope="colgroup">
                      <span className={`pill pill-${PLAN_KIND_LABEL[group.kind].tone}`}>{group.items.length}</span> {PLAN_KIND_LABEL[group.kind].title}
                    </th>
                  </tr>
                  {group.items.map((finding, index) => (
                    <tr key={`${group.kind}-${index}`} className={`cabling-finding cabling-${PLAN_KIND_LABEL[group.kind].tone}`}>
                      <td>
                        {finding.deviceId !== null ? <Link to={`/devices/${finding.deviceId}`}>{finding.device}</Link> : <span className="muted">In the plan</span>}
                        {finding.interface ? <div className="mono small">{finding.interface}</div> : null}
                      </td>
                      <td className="mono small cabling-cable">
                        {subjectText(finding)}
                        {finding.vrf ? <div className="muted">VRF {finding.vrf}</div> : null}
                      </td>
                      <td className="small muted">{rowText(finding)}</td>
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
 * IP and VLAN plans in the Diagrams dialog (#130): each diagram's last check against each plan,
 * with Check IP plans now for an administrator.
 */
export function PlansSection({ consumer, checks, canCheck, onChecked }: { consumer: Consumer; checks: PlanCheck[]; canCheck: boolean; onChecked: (items: PlanCheck[]) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const check = async () => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const answer = await post<{ results: PlanCheckResult[]; items: PlanCheck[] }>(`/nerdgram/${consumer.id}/ipplans/check`, {});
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
    <section className="cabling-section" aria-labelledby="plans-heading">
      <div className="cabling-section-head">
        <div>
          <h3 id="plans-heading">IP and VLAN plans</h3>
          <p className="small muted">
            {consumer.planCheck
              ? "After each sync, NerdPoll reads the IP and VLAN plans each diagram links in NerdGram and compares them with the addresses, VRFs, VLANs, and hosts it found. Nothing is written to NerdGram."
              : "Check IP plans is off for this connection. Edit it to compare NerdGram's IP and VLAN plans with what NerdPoll finds."}
          </p>
        </div>
        {canCheck && consumer.planCheck ? (
          <button type="button" className="btn btn-small" onClick={() => void check()} disabled={busy}>
            {busy ? "Checking…" : "Check IP plans now"}
          </button>
        ) : null}
      </div>
      <Banner>{error}</Banner>
      <Banner kind="ok">{message}</Banner>
      {checks.length === 0 ? (
        <p className="small muted">
          No diagram has been checked. Link an IP and VLAN plan to the diagram in NerdGram, or name one in the connection&rsquo;s <strong>IP plans</strong>.
        </p>
      ) : (
        <div className="cabling-checks">
          {checks.map((item) => (
            <PlanCheckCard key={item.id} check={item} />
          ))}
        </div>
      )}
    </section>
  );
}

/** A device's IP and VLAN plan findings on its page (#130), one line each. */
export function DevicePlanFindings({ checks }: { checks: PlanCheck[] }) {
  const done = checks.filter((check) => check.checkedAt !== null);
  if (done.length === 0) return null;
  const findings = done.flatMap((check) => check.findings.map((finding) => ({ finding, plan: check.planName || check.planPath })));
  const plans = [...new Set(done.map((check) => check.planName || check.planPath))];
  const latest = done.map((check) => check.checkedAt!).sort().at(-1);
  const differences = findings.filter((item) => item.finding.kind !== "unseen").length;
  return (
    <div className="device-plans">
      <p className="small muted plans-note">
        {`Checked against the IP plan${plans.length === 1 ? "" : "s"} ${plans.join(", ")} `}
        <When at={latest} prefix="" />
        {`: ${differences === 0 ? "everything on this device is as planned" : `${differences} difference${differences === 1 ? "" : "s"} from the plan`}.`}
      </p>
      {findings.length > 0 ? (
        <ul className="plan-findings">
          {findings.map(({ finding, plan }, index) => (
            <li key={index} className={`plan-finding cabling-${PLAN_KIND_LABEL[finding.kind].tone}`}>
              <span className={`pill pill-${PLAN_KIND_LABEL[finding.kind].tone}`}>{PLAN_KIND_LABEL[finding.kind].short}</span>
              <span className="small">{finding.message}</span>
              {plans.length > 1 ? <span className="small muted mono">{plan}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
