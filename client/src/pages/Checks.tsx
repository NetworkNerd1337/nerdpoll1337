import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { AcceptButton, AcceptedFilter, AcceptedNote } from "../components/Acceptance";
import { ClearFilters, SharedFilters } from "../components/SharedFilters";
import { Banner, Dash, Empty, ExportLink, PageHead, Pager, When } from "../components/ui";
import { get, query } from "../lib/api";
import { CHECK_GROUPS, CHECK_KIND_LABEL, checkFilters, unlistedText } from "../lib/checks";
import { leftOutText, sharedIn } from "../lib/filters";
import { useKeepPage, usePageState } from "../lib/paging";
import { useSession } from "../lib/session";
import type { CheckList, CheckRow, CheckStatus, Network } from "../lib/types";
import { useLoad } from "../lib/useLoad";

const SHARED = ["networkId", "site"] as const;

/** Every way the network differs from NerdGram's cable maps and IP plans (#257), for anyone signed in. */
export function ChecksPage() {
  const { isAdmin } = useSession();
  const [params, setParams] = useSearchParams();
  const shared = sharedIn(params, SHARED);
  const kind = params.get("kind") ?? "";
  const deviceId = params.get("deviceId") ?? "";
  const plan = params.get("plan") ?? "";
  const accepted = params.get("accepted") ?? "";
  const [notDone, setNotDone] = useState("");
  const paging = usePageState("");
  const { page, pageSize } = paging;

  // A new filter starts again at page 1.
  const change = (changes: Record<string, string | undefined>) => {
    const next = new URLSearchParams(window.location.search);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    next.delete("page");
    setParams(next, { replace: true });
  };
  const choose = (key: string, value: string) => change({ [key]: value });

  const filters = { ...checkFilters(kind), ...shared, deviceId, plan, accepted };
  const { data, error, reload } = useLoad(() => get<CheckList>(`/checks${query({ ...filters, page, pageSize })}`), [kind, ...Object.values(shared), deviceId, plan, accepted, page, pageSize]);
  useKeepPage(paging, data?.total);
  const networks = useLoad(() => get<{ items: Network[] }>("/networks"), []);
  const device = useLoad(() => (deviceId ? get<{ device: { name: string } }>(`/devices/${deviceId}`) : Promise.resolve(undefined)), [deviceId]);

  const checks = data?.checks ?? [];
  const unlisted = checks.filter((check) => check.more > 0 && (!plan || check.plan === plan));
  const left = leftOutText(data?.withoutDevice, "difference is", "differences are", "only the plan names it, not a device NerdPoll has, so it is at no site.");
  const failed = checks.filter((check) => check.error);
  const filtered = Boolean(shared.networkId || shared.site || kind || deviceId || plan || accepted);
  const noun = kind === "unseen" ? "planned, but not seen" : kind === "unnamed" ? (data?.total === 1 ? "neighbor without a name" : "neighbors without a name") : data?.total === 1 ? "difference" : "differences";

  return (
    <>
      <PageHead title="Checks" docs="checks" lead="Where the network differs from NerdGram's cable maps and IP plans: what was planned, and what NerdPoll found." />
      <Banner>{error || networks.error || device.error || notDone}</Banner>
      {failed.length > 0 ? (
        <Banner kind="warn">{`${failed.length} of ${checks.length} ${checks.length === 1 ? "check" : "checks"} failed the last time. What is listed for ${failed.length === 1 ? "it" : "them"} is from the check before. The reasons are under Plans and cable maps.`}</Banner>
      ) : null}
      <section className="card">
        <div className="toolbar filters">
          <SharedFilters fields={SHARED} values={shared} networks={networks.data?.items} onChange={change} />
          <select className="input" aria-label="Kind" value={kind} onChange={(event) => choose("kind", event.target.value)}>
            <option value="">Any difference</option>
            {CHECK_GROUPS.map((group) => (
              <optgroup key={group.id} label={group.label}>
                {group.all ? <option value={group.id}>{group.all}</option> : null}
                {group.kinds.map((item) => (
                  <option key={item} value={item}>
                    {CHECK_KIND_LABEL[item].title}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
          <AcceptedFilter value={accepted} onChange={(value) => choose("accepted", value)} />
          <ClearFilters when={filtered} onClear={() => change({ networkId: undefined, site: undefined, kind: undefined, deviceId: undefined, plan: undefined, accepted: undefined })} />
          <ExportLink end href={`/api/checks/export.csv${query(filters)}`} />
        </div>
        {deviceId || plan ? (
          <p className="row small">
            {deviceId ? (
              <span className="pill">
                Device: {device.data?.device.name ?? `#${deviceId}`}
                <button type="button" className="link-button" aria-label="Show every device" onClick={() => choose("deviceId", "")}>
                  ✕
                </button>
              </span>
            ) : null}
            {plan ? (
              <span className="pill">
                Plan: {checks.find((check) => check.plan === plan)?.planName || plan}
                <button type="button" className="link-button" aria-label="Show every plan" onClick={() => choose("plan", "")}>
                  ✕
                </button>
              </span>
            ) : null}
          </p>
        ) : null}
        {!data && !error ? <Empty>Loading checks…</Empty> : null}
        {data && data.total > 0 ? (
          <p className="change-summary">
            <strong>{`${data.total.toLocaleString()} ${noun}`}</strong>
            {filtered ? " with these filters" : ""}.
          </p>
        ) : null}
        {left ? <p className="small muted">{left}</p> : null}
        {unlisted.map((check) => (
          <p key={`${check.check} ${check.consumerName} ${check.path} ${check.plan}`} className="small muted checks-unlisted">
            {unlistedText(check)}
          </p>
        ))}
        {data && data.items.length === 0 ? (
          <Empty>
            {checks.length === 0
              ? "No plan has been checked yet. NerdPoll checks the cable maps and IP plans a diagram links after each sync."
              : filtered
                ? "Nothing matches these filters."
                : "No differences: what NerdPoll found is as planned."}
          </Empty>
        ) : null}
        {data && data.items.length > 0 ? <CheckTable items={data.items} onChanged={reload} onError={setNotDone} /> : null}
        {data ? <Pager state={paging} total={data.total} label="Check pages" /> : null}
      </section>
      {checks.length > 0 ? <Plans checks={checks} isAdmin={isAdmin} onChoose={(path) => choose("plan", path)} /> : null}
    </>
  );
}

function PlanName({ item }: { item: Pick<CheckRow, "plan" | "planName" | "planUrl"> }) {
  return (
    <>
      {item.planUrl ? (
        <a href={item.planUrl} target="_blank" rel="noreferrer" title="Open the plan in NerdGram">
          {item.planName || item.plan}
        </a>
      ) : (
        item.planName || item.plan
      )}
      {item.planName ? <div className="mono small muted">{item.plan}</div> : null}
    </>
  );
}

function CheckTable({ items, onChanged, onError }: { items: CheckRow[]; onChanged: () => void; onError: (message: string) => void }) {
  return (
    <div className="table-wrap">
      <table className="checks-table" aria-label="Differences from the plans">
        <thead>
          <tr>
            <th>Device</th>
            <th>Port or address</th>
            <th>Planned</th>
            <th>Found</th>
            <th>Kind</th>
            <th>Plan</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.key}>
              <td>
                {item.deviceId !== null ? <Link to={`/devices/${item.deviceId}`}>{item.device}</Link> : item.device || <span className="muted">In the plan</span>}
                {item.networkName ? <div className="small muted">{item.networkName}</div> : null}
              </td>
              <td className="mono small">{item.subject || <Dash />}</td>
              <td className="small">{item.planned || <Dash />}</td>
              {/* A check kept by an older NerdPoll holds one sentence for both. */}
              <td className="small">
                {item.found || item.message}
                <AcceptedNote accepted={item.accepted} />
              </td>
              <td>
                <span className={`pill pill-${CHECK_KIND_LABEL[item.kind].tone}`} title={CHECK_KIND_LABEL[item.kind].title}>
                  {CHECK_KIND_LABEL[item.kind].short}
                </span>
                <div className="checks-accept">
                  <AcceptButton source="check" item={item} about={[item.device, item.message].filter(Boolean).join(": ")} onChanged={onChanged} onError={onError} />
                </div>
              </td>
              <td className="small">
                <PlanName item={item} />
                <div className="muted">
                  {item.diagrams.map((diagram) => (
                    <div key={`${diagram.consumerName} ${diagram.path}`}>{`${diagram.consumerName}: ${diagram.path}`}</div>
                  ))}
                  <When at={item.checkedAt} />
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** When each plan was last checked, for each diagram, and why it could not be. */
function Plans({ checks, isAdmin, onChoose }: { checks: CheckStatus[]; isAdmin: boolean; onChoose: (path: string) => void }) {
  return (
    <section className="card" aria-labelledby="checked-plans">
      <h2 id="checked-plans">Plans and cable maps</h2>
      <p className="small muted">
        NerdPoll checks each one after a sync to NerdGram.
        {isAdmin ? (
          <>
            {" "}
            To check now, open <strong>Diagrams</strong> of the connection on <Link to="/settings">Settings &amp; outputs</Link>.
          </>
        ) : null}
      </p>
      <div className="table-wrap">
        <table aria-label="Plans and cable maps">
          <thead>
            <tr>
              <th>Plan</th>
              <th>Diagram</th>
              <th>Last checked</th>
              <th>Result</th>
            </tr>
          </thead>
          <tbody>
            {checks.map((check) => (
              <tr key={`${check.check} ${check.consumerName} ${check.path} ${check.plan}`}>
                <td>
                  <PlanName item={check} />
                  <div className="small muted">{check.check === "cabling" ? "Cable map" : "IP and VLAN plan"}</div>
                </td>
                <td className="small">
                  {check.networkName}
                  <div className="muted">{`${check.consumerName}: ${check.path}`}</div>
                </td>
                <td className="small">
                  {check.checkedAt ? <When at={check.checkedAt} /> : <span className="muted">Never</span>}
                  {check.error ? (
                    <div className="checks-error">
                      <span className="pill pill-warn">could not check</span> <When at={check.attemptedAt} /> {check.error}
                    </div>
                  ) : null}
                </td>
                <td className="small">
                  {check.checkedAt === null ? (
                    <Dash />
                  ) : (
                    <>
                      <button type="button" className="link-button" aria-label={`Show the differences from ${check.planName || check.plan}`} onClick={() => onChoose(check.plan)}>
                        {`${(check.differences - check.accepted).toLocaleString()} ${check.differences - check.accepted === 1 ? "difference" : "differences"}`}
                      </button>
                      <div className="muted">{`${check.accepted ? `${check.accepted.toLocaleString()} accepted, ` : ""}${check.matched.toLocaleString()} as planned, ${check.unseen.toLocaleString()} not seen`}</div>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
