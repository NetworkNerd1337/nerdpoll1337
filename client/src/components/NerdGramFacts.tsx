import { useState } from "react";
import { Banner, Empty, When, useBusy, Dash } from "./ui";
import { errorText, get } from "../lib/api";
import type { Device, DeviceFacts, FactDocument, FactDocumentKind, FactRack, FactRow, ImpactFacts } from "../lib/types";

/** NerdGram's document kinds, as the card names them (#131). */
export const FACT_KIND_LABEL: Record<FactDocumentKind, string> = {
  diagram: "Diagram",
  cablemap: "Cable map",
  circuits: "Circuit inventory",
  runbook: "Change runbook",
  racks: "Rack elevation",
  ipplan: "IP and VLAN plan",
};

/** Where a row sits: "Rack R12 · U20 (2U) · front". */
export function placeText(row: Pick<FactRow, "rack" | "position" | "heightU" | "face">): string {
  return [row.rack ? `Rack ${row.rack}` : "No rack", row.position ? `U${row.position}${row.heightU ? ` (${row.heightU}U)` : ""}` : "", row.face].filter(Boolean).join(" · ");
}

/** "PSU 1 on PDU-A outlet 7 · PSU 2 on PDU-B outlet 7", or "" for none recorded. */
export function powerText(row: Pick<FactRow, "power">): string {
  return row.power.map((feed) => `PSU ${feed.psu} on ${feed.pdu || "no PDU"}${feed.outlet ? ` outlet ${feed.outlet}` : ""}`).join(" · ");
}

/** The impact totals worth saying, as pills: none when nothing depends on the device. */
export function impactCounts(totals: ImpactFacts["totals"]): { n: number; label: string }[] {
  const all: [number, string, string][] = [
    [totals.devices, "device loses a connection", "devices lose a connection"],
    [totals.circuits, "circuit", "circuits"],
    [totals.cabling, "cable", "cables"],
    [totals.addresses, "address", "addresses"],
    [totals.documents, "document to check", "documents to check"],
  ];
  return all.filter(([n]) => n > 0).map(([n, one, many]) => ({ n, label: n === 1 ? one : many }));
}

/** Whether NerdGram's record of a value differs from what NerdPoll read: both known, and not the same without case. */
export function differs(recorded: string, read: string): boolean {
  return recorded.trim() !== "" && read.trim() !== "" && recorded.trim().toLowerCase() !== read.trim().toLowerCase();
}

function Outlink({ href, children }: { href: string | null; children: string }) {
  if (!href) return null;
  return (
    <a className="ng-link" href={href} target="_blank" rel="noreferrer noopener">
      {children} <span aria-hidden="true">↗</span>
    </a>
  );
}

function RowFacts({ row, device }: { row: FactRow; device: Device }) {
  const power = powerText(row);
  return (
    <dl className="facts ng-row-facts">
      <dt>Where</dt>
      <dd>{placeText(row)}</dd>
      {row.model || row.manufacturer ? (
        <>
          <dt>Model</dt>
          <dd>
            {[row.manufacturer, row.model].filter(Boolean).join(" ")}
            {differs(row.model, device.model) ? <span className="pill pill-warn ng-differs">NerdPoll read {device.model}</span> : null}
          </dd>
        </>
      ) : null}
      {row.serial ? (
        <>
          <dt>Serial</dt>
          <dd className="mono">
            {row.serial}
            {differs(row.serial, device.serial) ? <span className="pill pill-warn ng-differs">NerdPoll read {device.serial}</span> : null}
          </dd>
        </>
      ) : null}
      {row.status ? (
        <>
          <dt>Status</dt>
          <dd>{row.status}</dd>
        </>
      ) : null}
      <dt>Power</dt>
      <dd>{power || <span className="muted">No feed recorded</span>}</dd>
    </dl>
  );
}

function Impact({ impact, url }: { impact: ImpactFacts; url: string | null }) {
  const counts = impactCounts(impact.totals);
  return (
    <div className="ng-impact">
      <div className="ng-subhead">
        <h4>What depends on it</h4>
        <Outlink href={url}>Open impact in NerdGram</Outlink>
      </div>
      {counts.length === 0 ? (
        <p className="small muted">Nothing NerdGram records depends on it.</p>
      ) : (
        <div className="cabling-counts">
          {counts.map((count) => (
            <span key={count.label} className="cabling-count small">
              <strong>{count.n}</strong> {count.label}
            </span>
          ))}
        </div>
      )}
      {impact.circuits.length > 0 ? (
        <div className="table-wrap">
          <table className="ng-table">
            <caption className="small muted">Circuits</caption>
            <thead>
              <tr>
                <th>Circuit</th>
                <th>Carrier</th>
                <th>Status</th>
                <th>Ends</th>
                <th>Why</th>
              </tr>
            </thead>
            <tbody>
              {impact.circuits.map((circuit) => (
                <tr key={circuit.id}>
                  <td className="mono">{circuit.id}</td>
                  <td>{circuit.carrier || <Dash />}</td>
                  <td>{circuit.status || <Dash />}</td>
                  <td className="small">{[circuit.a, circuit.z].filter(Boolean).join(" → ") || <Dash />}</td>
                  <td className="small">{circuit.why}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {impact.cabling.length > 0 ? (
        <ul className="ng-cabling small">
          {impact.cabling.map((cable, index) => (
            <li key={index}>
              <span className="mono">{cable.where}</span>: {cable.from} → {cable.to}
              {cable.direct ? null : <span className="muted"> (through a patch panel or splice)</span>}
            </li>
          ))}
        </ul>
      ) : null}
      {impact.notes.map((note) => (
        <p key={note} className="small muted">
          {note}
        </p>
      ))}
    </div>
  );
}

function RackFacts({ rack, device }: { rack: FactRack; device: Device }) {
  return (
    <div className="ng-rack">
      <div className="ng-subhead">
        <div>
          <h4>{rack.name || rack.path}</h4>
          <span className="small muted mono">{rack.path}</span>
        </div>
        <Outlink href={rack.url}>Open the rack elevation</Outlink>
      </div>
      {rack.error ? <p className="small ng-error">{rack.error}</p> : null}
      {rack.ambiguous ? (
        <>
          <p className="small">
            {`${rack.rows.length} rows of this rack elevation match ${device.name}. NerdPoll does not guess which one it is: open each in NerdGram's Impact view.`}
          </p>
          <ul className="ng-candidates">
            {rack.rows.map((row) => (
              <li key={row.id}>
                <span>
                  <strong>{row.name}</strong> <span className="small muted">{placeText(row)}</span>
                </span>
                <Outlink href={row.impactUrl}>Impact</Outlink>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {!rack.ambiguous && rack.rows[0] ? <RowFacts row={rack.rows[0]} device={device} /> : null}
      {rack.impact ? <Impact impact={rack.impact} url={rack.impactUrl} /> : null}
    </div>
  );
}

function Documents({ documents, more }: { documents: FactDocument[]; more: number }) {
  return (
    <div className="ng-documents">
      <h4>Documents that name it</h4>
      <div className="table-wrap">
        <table className="ng-table">
          <thead>
            <tr>
              <th>Kind</th>
              <th>Document</th>
              <th>Found by</th>
              <th>Where</th>
            </tr>
          </thead>
          <tbody>
            {documents.map((doc) => (
              <tr key={`${doc.kind}/${doc.path}`}>
                <td className="small">{FACT_KIND_LABEL[doc.kind]}</td>
                <td>
                  {doc.url ? (
                    <a href={doc.url} target="_blank" rel="noreferrer noopener">
                      {doc.name}
                    </a>
                  ) : (
                    doc.name
                  )}
                  <div className="small muted mono">{doc.path}</div>
                </td>
                <td className="small">{doc.by.map((by) => (by === "name" ? "Name" : "Address")).join(", ")}</td>
                <td className="small ng-where">
                  {doc.matches.map((match, index) => (
                    <div key={index}>
                      {match.where}
                      {match.field ? <span className="muted"> · {match.field}</span> : null}
                      {match.value && !match.where.includes(match.value) ? <span className="mono">: {match.value}</span> : null}
                    </div>
                  ))}
                  {doc.more > 0 ? <div className="muted">{`and ${doc.more} more`}</div> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {more > 0 ? <p className="small muted">{`${more} more documents name it. Search NerdGram for the rest.`}</p> : null}
    </div>
  );
}

function ConnectionFacts({ facts, device }: { facts: DeviceFacts; device: Device }) {
  const nothing = !facts.error && facts.racks.length === 0 && facts.documents.length === 0;
  return (
    <div className="ng-connection">
      <p className="small muted ng-asked">
        <strong className="ng-connection-name">{facts.consumerName}</strong>
        {" · "}
        <When at={facts.checkedAt} prefix="asked" />
        {facts.cached ? " (kept for 5 minutes; Refresh asks again)" : ""}
      </p>
      {facts.error ? <Banner>{facts.error}</Banner> : null}
      {nothing ? <Empty>{`NerdGram has no rack elevation, map, plan, or diagram that names ${device.name}${device.managementIp ? ` or holds ${device.managementIp}` : ""}.`}</Empty> : null}
      {facts.racks.map((rack) => (
        <RackFacts key={rack.path} rack={rack} device={device} />
      ))}
      {facts.documents.length > 0 ? <Documents documents={facts.documents} more={facts.more} /> : null}
    </div>
  );
}

/**
 * In NerdGram (#131): where the device sits, what depends on it, and the documents that name it, from each NerdGram
 * connection that draws its network. Asked only when someone opens it, then kept 5 minutes on the server.
 */
export function NerdGramFactsCard({ device, connections, isAdmin }: { device: Device; connections: number; isAdmin: boolean }) {
  const [items, setItems] = useState<DeviceFacts[] | null>(null);
  const [error, setError] = useState("");
  const { busy, run } = useBusy();
  if (connections === 0) return null;
  const ask = (refresh: boolean) =>
    void run(async () => {
      setError("");
      try {
        setItems((await get<{ items: DeviceFacts[] }>(`/devices/${device.id}/nerdgram${refresh ? "?refresh=true" : ""}`)).items);
      } catch (failure) {
        setError(errorText(failure));
      }
    });
  return (
    <section className="card ng-facts" aria-labelledby="device-nerdgram">
      <div className="card-head">
        <h2 id="device-nerdgram">In NerdGram</h2>
        {items ? (
          <div className="toolbar">
            <button type="button" className="btn btn-small" onClick={() => ask(true)} disabled={busy}>
              {busy ? "Asking…" : "Refresh"}
            </button>
          </div>
        ) : null}
      </div>
      <p className="muted small">
        {`Where ${device.name} sits in NerdGram's rack elevations, what depends on it, and the documents that name it, from the ${connections === 1 ? "NerdGram connection that draws" : `${connections} NerdGram connections that draw`} its network. NerdPoll sends only the device's name and management address, and changes nothing in NerdGram.`}
        {isAdmin ? "" : " Links into NerdGram are for administrators."}
      </p>
      <Banner>{error}</Banner>
      {items === null ? (
        <div className="ng-ask">
          <button type="button" className="btn btn-primary" onClick={() => ask(false)} disabled={busy}>
            {busy ? "Asking NerdGram…" : "Look up in NerdGram"}
          </button>
        </div>
      ) : (
        items.map((facts) => <ConnectionFacts key={facts.consumerId} facts={facts} device={device} />)
      )}
    </section>
  );
}
