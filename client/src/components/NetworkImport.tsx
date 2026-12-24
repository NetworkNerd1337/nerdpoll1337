import { useState, type ReactNode } from "react";
import { CredentialPicker } from "./CredentialPicker";
import { Banner, Empty, Field, Modal, useBusy } from "./ui";
import { errorText, get, post } from "../lib/api";
import type { Credential, ImportAction, ImportPlan, ImportRow, NetboxConnection } from "../lib/types";
import { useLoad } from "../lib/useLoad";

/** The template to download: the header and two example rows, documentation addresses only. */
export const CSV_TEMPLATE = [
  "name,site,description,targets,exclusions,snmp_credentials,ssh_credentials,schedule",
  'HQ,HQ,"Main office, all floors",192.0.2.0/24,192.0.2.1,Lab v2c,,daily',
  'Branch,Branch,,"198.51.100.0/28; 198.51.100.20",,Lab v2c;Lab v3,Lab SSH,6h',
  "",
].join("\r\n");

const ACTION: Record<ImportAction, { label: string; pill: string }> = {
  new: { label: "New", pill: "pill-ok" },
  update: { label: "Update", pill: "pill-accent" },
  unchanged: { label: "Unchanged", pill: "" },
  skipped: { label: "Skipped", pill: "pill-warn" },
  error: { label: "Error", pill: "pill-bad" },
};

/** `3 new · 1 update · 2 unchanged · 1 error`, leaving out what is none. */
export function planCounts(counts: Record<ImportAction, number>): string {
  const words: Record<ImportAction, [string, string]> = {
    new: ["new", "new"],
    update: ["update", "updates"],
    unchanged: ["unchanged", "unchanged"],
    skipped: ["skipped", "skipped"],
    error: ["error", "errors"],
  };
  return (Object.keys(words) as ImportAction[])
    .filter((action) => counts[action] > 0)
    .map((action) => `${counts[action]} ${words[action][counts[action] === 1 ? 0 : 1]}`)
    .join(" · ");
}

/** How many rows Import would create or change. */
export const toApply = (plan: ImportPlan | null) => (plan ? plan.counts.new + plan.counts.update : 0);

function PlanTable({ plan, source }: { plan: ImportPlan; source: "csv" | "netbox" }) {
  return (
    <div className="stack import-plan">
      <p className="import-counts" aria-live="polite">
        <strong>{planCounts(plan.counts) || "Nothing to import."}</strong>
      </p>
      {plan.ignoredColumns.length > 0 ? <p className="muted small">Not read: {plan.ignoredColumns.join(", ")}.</p> : null}
      <div className="table-wrap">
        <table className="import-table">
          <thead>
            <tr>
              <th>{source === "csv" ? "Line" : "#"}</th>
              <th>Network</th>
              <th>Site</th>
              <th>Addresses</th>
              <th>What happens</th>
            </tr>
          </thead>
          <tbody>
            {plan.rows.map((row: ImportRow) => (
              <tr key={`${row.line}-${row.name}`} className={`import-${row.action}`}>
                <td className="mono small">{row.line}</td>
                <td>
                  <strong>{row.name || <span className="muted">no name</span>}</strong>
                  {row.netboxSite && row.netboxSite.name !== row.name ? <div className="muted small">NetBox site {row.netboxSite.name}</div> : null}
                </td>
                <td>{row.site || <span className="muted">—</span>}</td>
                <td className="mono small">{row.hostCount || <span className="muted">—</span>}</td>
                <td>
                  <span className={`pill ${ACTION[row.action].pill}`}>{ACTION[row.action].label}</span>
                  {row.reason ? <div className={`small import-reason ${row.action === "error" ? "change-loss" : "muted"}`}>{row.reason}</div> : null}
                  {row.changes.length > 0 ? (
                    <ul className="small import-changes">
                      {row.changes.map((change) => (
                        <li key={change}>{change}</li>
                      ))}
                    </ul>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {plan.rows.length === 0 ? <Empty>The file has no rows under its header.</Empty> : null}
      </div>
    </div>
  );
}

function Actions({ children }: { children: ReactNode }) {
  return <div className="form-actions">{children}</div>;
}

/** Import networks from a CSV file or from NetBox (#133): a preview first, then Import, which deletes nothing. */
export function NetworkImport({ onClose, onDone }: { onClose: () => void; onDone: (message: string) => void }) {
  const [source, setSource] = useState<"csv" | "netbox">("csv");
  const [csv, setCsv] = useState("");
  const [fileName, setFileName] = useState("");
  const connections = useLoad(() => get<{ items: NetboxConnection[] }>("/netbox"), []);
  const credentials = useLoad(() => get<{ items: Credential[] }>("/credentials"), []);
  const [connectionId, setConnectionId] = useState<number | null>(null);
  const [tag, setTag] = useState("");
  const [activeOnly, setActiveOnly] = useState(true);
  const [snmp, setSnmp] = useState<number[]>([]);
  const [ssh, setSsh] = useState<number[]>([]);
  const [scheduleEnabled, setScheduleEnabled] = useState(false);
  const [scheduleMinutes, setScheduleMinutes] = useState(1440);
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [error, setError] = useState("");
  const { busy, run } = useBusy();

  const items = credentials.data?.items ?? [];
  const nbConnections = connections.data?.items ?? [];
  const chosen = connectionId ?? nbConnections[0]?.id ?? null;
  const netboxBody = () => ({ connectionId: chosen, tag: tag.trim(), activeOnly, snmpCredentialIds: snmp, sshCredentialIds: ssh, scheduleEnabled, scheduleMinutes });
  // A change to what is asked makes the preview stale: preview again before Import.
  const changed = <T,>(set: (value: T) => void) => (value: T) => {
    set(value);
    setPlan(null);
  };

  const ask = (final: boolean) =>
    run(async () => {
      setError("");
      try {
        const path = source === "csv" ? (final ? "/networks/import" : "/networks/import/preview") : final ? "/networks/import/netbox" : "/networks/import/netbox/preview";
        const answer = await post<ImportPlan>(path, source === "csv" ? { csv } : netboxBody());
        setPlan(answer);
        // Imported: the page lists the networks and says what was done.
        if (final) onDone(`Imported networks: ${answer.message}.`);
      } catch (failure) {
        setError(errorText(failure));
      }
    });

  const readFile = async (file: File | undefined) => {
    if (!file) return;
    setFileName(file.name);
    setPlan(null);
    if (file.size > 1024 * 1024) {
      setError("The file is larger than 1 MB. Split it into smaller files.");
      return;
    }
    setError("");
    setCsv(await file.text());
  };

  const template = `data:text/csv;charset=utf-8,${encodeURIComponent(CSV_TEMPLATE)}`;
  const canPreview = source === "csv" ? csv.trim() !== "" : chosen !== null;

  return (
    <Modal title="Import networks" onClose={onClose} wide>
      <div className="stack">
        <div className="segmented import-source" role="group" aria-label="Import from">
          {(
            [
              ["csv", "CSV file"],
              ["netbox", "NetBox"],
            ] as const
          ).map(([value, label]) => (
            <button key={value} type="button" aria-pressed={source === value} onClick={changed(setSource).bind(null, value)}>
              {label}
            </button>
          ))}
        </div>
        <Banner>{error}</Banner>
        {source === "csv" ? (
          <>
            <p className="muted small">
              One network a row. Columns: <code>name</code>, <code>site</code>, <code>description</code>, <code>targets</code>, <code>exclusions</code>,{" "}
              <code>snmp_credentials</code>, <code>ssh_credentials</code>, and <code>schedule</code>; the networks export&apos;s own file works too. Name credentials as
              they are named under Credentials, with <code>;</code> between two. Targets go one after another with spaces or <code>;</code>. A schedule is{" "}
              <code>off</code>, minutes, or <code>30m</code>, <code>6h</code>, <code>1d</code>, <code>daily</code>. A network of the same name is updated: only the
              columns the file has change. At most 1,000 rows and 1 MB.
            </p>
            <div className="form-grid">
              <Field label="CSV file" hint={fileName ? `Read ${fileName}.` : "Or paste it below."}>
                <input type="file" accept=".csv,text/csv,text/plain" onChange={(event) => void readFile(event.target.files?.[0])} />
              </Field>
              <div className="field import-template">
                <span>Template</span>
                <a className="btn btn-small" href={template} download="nerdpoll-networks-template.csv">
                  Download template
                </a>
              </div>
              <div className="wide">
                <Field label="CSV text">
                  <textarea
                    className="mono"
                    rows={8}
                    value={csv}
                    onChange={(event) => changed(setCsv)(event.target.value)}
                    placeholder={CSV_TEMPLATE.split("\r\n").slice(0, 2).join("\n")}
                    spellCheck={false}
                  />
                </Field>
              </div>
            </div>
          </>
        ) : nbConnections.length === 0 && connections.data ? (
          <p className="muted">Add a NetBox connection under Settings &amp; outputs first: the import reads NetBox with its address and token.</p>
        ) : (
          <>
            <p className="muted small">
              One network a NetBox site, its prefixes the targets. NerdPoll only reads NetBox&apos;s sites and prefixes. A prefix too large to scan is left out. A
              network made from a site keeps track of it: a later import changes only its targets, as NetBox&apos;s prefixes change.
            </p>
            <div className="form-grid">
              <Field label="NetBox connection">
                <select value={chosen ?? ""} onChange={(event) => changed(setConnectionId)(Number(event.target.value))}>
                  {nbConnections.map((connection) => (
                    <option key={connection.id} value={connection.id}>
                      {connection.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Only sites with the tag" hint="A tag's slug, such as scan. Empty: every site.">
                <input value={tag} onChange={(event) => changed(setTag)(event.target.value)} maxLength={100} placeholder="scan" />
              </Field>
              <div className="wide">
                <label className="check">
                  <input type="checkbox" checked={activeOnly} onChange={(event) => changed(setActiveOnly)(event.target.checked)} />
                  Active sites and prefixes only
                </label>
              </div>
            </div>
            <fieldset>
              <legend>For new networks</legend>
              <p className="muted small">The credentials and schedule a new network gets. A network that already exists keeps its own.</p>
              <span className="field-label">SNMP credentials</span>
              <CredentialPicker items={items.filter((item) => item.kind === "snmp_v2c" || item.kind === "snmp_v3")} selected={snmp} onChange={changed(setSnmp)} />
              <span className="field-label gap-top">SSH credentials</span>
              <CredentialPicker items={items.filter((item) => item.kind === "ssh")} selected={ssh} onChange={changed(setSsh)} />
              <div className="form-grid gap-top import-schedule">
                <label className="check">
                  <input type="checkbox" checked={scheduleEnabled} onChange={(event) => changed(setScheduleEnabled)(event.target.checked)} />
                  Scan on a schedule
                </label>
                <Field label="Every (minutes)">
                  <input
                    type="number"
                    min={15}
                    max={43200}
                    value={scheduleMinutes}
                    disabled={!scheduleEnabled}
                    onChange={(event) => changed(setScheduleMinutes)(Number(event.target.value))}
                  />
                </Field>
              </div>
            </fieldset>
          </>
        )}
        {plan ? <PlanTable plan={plan} source={source} /> : null}
        <Actions>
          <button type="button" className="btn" onClick={onClose}>
            {plan && toApply(plan) === 0 ? "Close" : "Cancel"}
          </button>
          <button type="button" className={plan ? "btn" : "btn btn-primary"} disabled={busy || !canPreview} onClick={() => void ask(false)}>
            {plan ? "Preview again" : "Preview"}
          </button>
          {plan ? (
            <button type="button" className="btn btn-primary" disabled={busy || toApply(plan) === 0} onClick={() => void ask(true)}>
              {toApply(plan) === 0 ? "Nothing to import" : `Import ${toApply(plan)} network${toApply(plan) === 1 ? "" : "s"}`}
            </button>
          ) : null}
        </Actions>
      </div>
    </Modal>
  );
}
