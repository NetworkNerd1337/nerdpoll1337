import { useState } from "react";
import { Link } from "react-router-dom";
import { get, query } from "../lib/api";
import { dayText } from "../lib/format";
import { useKeepPage, usePageState } from "../lib/paging";
import type { CbomAssetDetail, CbomAssets, FindingSeverity } from "../lib/types";
import { useLoad } from "../lib/useLoad";
import { KINDS, PolicyStatusPill, QUANTUM, QuantumPill, ShareBar } from "./CbomBits";
import { SeverityPill } from "./CryptoFindings";
import { SiteLeftOut } from "./SharedFilters";
import { Banner, Empty, ExportLink, Modal, Pager, Dash } from "./ui";

type Update = (changes: Record<string, string | undefined>) => void;

/** Every asset of the CBOM, searched and filtered, each opening what uses it and what depends on it (#185). */
export function CbomAssetsPanel({ params, update }: { params: URLSearchParams; update: Update }) {
  const paging = usePageState("");
  const { page, pageSize } = paging;
  const networkId = params.get("networkId") ?? "";
  const filters = {
    networkIds: networkId,
    site: params.get("site") ?? "",
    kind: params.get("kind") ?? "",
    quantum: params.get("quantum") ?? "",
    family: params.get("family") ?? "",
    reused: params.get("reused") ?? "",
    source: params.get("source") ?? "",
    q: params.get("q") ?? "",
  };
  const asset = params.get("asset") ?? "";
  const [text, setText] = useState(filters.q);
  const { data, error } = useLoad(() => get<CbomAssets>(`/crypto/cbom/assets${query({ ...filters, page, pageSize })}`), [page, pageSize, ...Object.values(filters)]);
  useKeepPage(paging, data?.total);
  const filtered = Boolean(filters.kind || filters.quantum || filters.family || filters.reused || filters.source || filters.q);
  const all = data ? Object.values(data.counts.quantum).reduce((sum, value) => sum + value, 0) : 0;
  const open = (ref: string) => update({ asset: ref, page: String(page) });

  return (
    <>
      <SiteLeftOut count={data?.withoutDevice} />
      {data && all > 0 ? (
        <ShareBar tall label="Assets by quantum status" parts={QUANTUM.map((item) => ({ id: item.id, label: item.label, value: data.counts.quantum[item.id], className: `quantum-${item.id}` }))} />
      ) : null}
      <div className="severity-filter" role="group" aria-label="Quantum status">
        <button type="button" className={`severity-choice${filters.quantum ? "" : " active"}`} aria-pressed={!filters.quantum} onClick={() => update({ quantum: undefined })}>
          All <span className="tab-count">{data ? all : "…"}</span>
        </button>
        {QUANTUM.filter((item) => item.id !== "unknown" || filters.quantum === "unknown" || (data?.counts.quantum.unknown ?? 0) > 0).map((item) => (
          <button
            key={item.id}
            type="button"
            title={item.detail}
            className={`severity-choice quantum-${item.id}${filters.quantum === item.id ? " active" : ""}`}
            aria-pressed={filters.quantum === item.id}
            onClick={() => update({ quantum: filters.quantum === item.id ? undefined : item.id })}
          >
            <span className="severity-dot" aria-hidden="true" />
            {item.label} <span className="tab-count">{data ? data.counts.quantum[item.id] : "…"}</span>
          </button>
        ))}
      </div>
      <div className="toolbar filters">
        <input
          className="input grow"
          type="search"
          placeholder="Algorithm, certificate, address, or device"
          aria-label="Search assets"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => event.key === "Enter" && update({ q: text.trim() })}
          onBlur={() => text.trim() !== filters.q && update({ q: text.trim() })}
        />
        <select className="input" aria-label="Kind" value={filters.kind} onChange={(event) => update({ kind: event.target.value })}>
          <option value="">Any kind</option>
          {KINDS.map((kind) => (
            <option key={kind.id} value={kind.id}>
              {kind.label} ({data?.counts.kinds[kind.id] ?? 0})
            </option>
          ))}
        </select>
        <select className="input" aria-label="Family" value={filters.family} onChange={(event) => update({ family: event.target.value })}>
          <option value="">Any family</option>
          {[...new Set([...(data?.families ?? []), ...(filters.family ? [filters.family] : [])])].map((family) => (
            <option key={family} value={family}>
              {family}
            </option>
          ))}
        </select>
        <select className="input" aria-label="Reuse" value={filters.reused} onChange={(event) => update({ reused: event.target.value })}>
          <option value="">Any reuse</option>
          <option value="true">Reused ({data?.counts.reused ?? 0})</option>
          <option value="false">Not reused</option>
        </select>
        {filters.source || (data?.sources.imported ?? 0) > 0 ? (
          <select className="input" aria-label="Source" value={filters.source} onChange={(event) => update({ source: event.target.value })}>
            <option value="">Any source</option>
            <option value="network">Seen on the network</option>
            <option value="imported">In an imported CBOM ({data?.sources.imported ?? 0})</option>
            <option value="both">In both ({data?.sources.both ?? 0})</option>
          </select>
        ) : null}
        {filtered ? (
          <button
            type="button"
            className="btn btn-small btn-ghost"
            onClick={() => {
              setText("");
              update({ kind: undefined, quantum: undefined, family: undefined, reused: undefined, source: undefined, q: undefined });
            }}
          >
            Clear filters
          </button>
        ) : null}
        <ExportLink end href={`/api/crypto/cbom/assets.csv${query(filters)}`} title="Every asset that matches these filters, as CSV" />
      </div>
      <Banner>{error}</Banner>
      {!data ? (
        error ? null : <Empty>Loading the CBOM…</Empty>
      ) : data.items.length === 0 ? (
        <Empty>{filtered ? "No asset matches these filters." : "The CBOM is empty. Allow crypto scans of a network on Networks and run one: every protocol, certificate, key, and algorithm it finds is listed here."}</Empty>
      ) : (
        <div className="table-wrap">
          <table className="crypto-table cbom-table">
            <thead>
              <tr>
                <th>Asset</th>
                <th>Type</th>
                <th>Quantum status</th>
                <th>Strength</th>
                <th>Places</th>
                <th>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((item) => (
                <tr key={item.ref}>
                  <td className="cbom-name">
                    <button type="button" className="link-button" onClick={() => open(item.ref)}>
                      {item.name}
                    </button>
                    {item.reused ? (
                      <span className="pill pill-warn cbom-reused" title="Found where each place should have its own">
                        Reused
                      </span>
                    ) : null}
                    {item.imports.length ? (
                      <span className="pill cbom-reused" title={`${item.network ? "Seen on the network too. " : ""}In ${item.imports.map((each) => each.name).join(", ")}`}>
                        {item.network ? "Network and imported" : "Imported"}
                      </span>
                    ) : null}
                  </td>
                  <td>
                    {item.type}
                    {item.family && item.family !== item.name && item.kind !== "protocol" ? <div className="muted small">{item.family}</div> : null}
                  </td>
                  <td>
                    <QuantumPill status={item.quantum} />
                  </td>
                  <td className="nowrap">{item.strength === null ? <Dash /> : `${item.strength} bits`}</td>
                  <td>{item.places}</td>
                  <td className="actions">
                    <button type="button" className="btn btn-small" onClick={() => open(item.ref)} aria-label={`Details of ${item.name}`}>
                      Details
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data ? <Pager state={paging} total={data.total} label="Asset pages" /> : null}
      {asset ? <AssetDetail key={asset} reference={asset} networkId={networkId} site={filters.site} onOpen={open} onClose={() => update({ asset: undefined, page: String(page) })} /> : null}
    </>
  );
}

const SHORT = 12;

/** A list of links or names, the first few until asked for all. */
function Chips({ items }: { items: { key: string; label: string; title?: string; onClick?: () => void; to?: string }[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, SHORT);
  return (
    <div className="cbom-chips">
      {shown.map((item) =>
        item.to ? (
          <Link key={item.key} className="cbom-chip" to={item.to} title={item.title}>
            {item.label}
          </Link>
        ) : item.onClick ? (
          <button key={item.key} type="button" className="cbom-chip" title={item.title} onClick={item.onClick}>
            {item.label}
          </button>
        ) : (
          <span key={item.key} className="cbom-chip plain" title={item.title}>
            {item.label}
          </span>
        ),
      )}
      {items.length > SHORT ? (
        <button type="button" className="btn btn-small btn-ghost" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${items.length}`}
        </button>
      ) : null}
    </div>
  );
}

function AssetDetail({ reference, networkId, site, onOpen, onClose }: { reference: string; networkId: string; site: string; onOpen: (ref: string) => void; onClose: () => void }) {
  const { data, error } = useLoad(() => get<CbomAssetDetail>(`/crypto/cbom/asset${query({ ref: reference, networkIds: networkId, site })}`), [reference, networkId, site]);
  const asset = data?.asset;
  return (
    <Modal title={asset ? asset.name : "CBOM asset"} onClose={onClose} wide>
      <Banner>{error}</Banner>
      {!data || !asset ? (
        error ? null : <Empty>Loading the asset…</Empty>
      ) : (
        <div className="stack crypto-detail">
          <div className="chips tight">
            <span className="pill">{asset.type}</span>
            <QuantumPill status={asset.quantum} />
            {asset.strength !== null ? <span className="pill">{asset.strength} bits of strength</span> : null}
            {asset.reused ? <span className="pill pill-warn">Reused</span> : null}
            {asset.imports.length ? <span className="pill">{asset.network ? "Network and imported" : "Imported"}</span> : null}
          </div>
          {data.without ? <WhatIf name={asset.name} without={data.without} /> : null}
          {data.policies.length ? (
            <section className="crypto-section">
              <h3>What the policies say</h3>
              <ul className="cbom-verdicts">
                {data.policies.map((item) => (
                  <li key={item.policy}>
                    <strong>{item.name}</strong>
                    <PolicyStatusPill status={item.status} />
                    <span className="small">
                      {item.reason}
                      {/* While it is allowed, the reason already says until when. */}
                      {item.next && item.status !== "acceptable" ? (
                        <span className="muted">
                          . {item.next.status === "disallowed" ? "Not allowed" : "Deprecated"} from {dayText(item.next.from)}.
                        </span>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {data.findings.length ? (
            <section className="crypto-section">
              <h3>Findings ({data.findings.length})</h3>
              <ul className="cbom-findings">
                {data.findings.map((item, position) => (
                  <li key={`${item.rule}-${position}`}>
                    <SeverityPill severity={item.severity as FindingSeverity} />
                    <div>
                      <strong>{item.title}</strong>
                      <p className="muted small">{item.fix}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {data.facts.length ? (
            <section className="crypto-section">
              <h3>What it is</h3>
              <dl className="facts">
                {data.facts.map((fact) => (
                  <div key={fact.name + fact.value} className="cbom-fact">
                    <dt>{fact.name}</dt>
                    <dd>{fact.value}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ) : null}
          {data.devices.length ? (
            <section className="crypto-section">
              <h3>Devices that depend on it ({data.devices.length})</h3>
              <Chips items={data.devices.map((item) => ({ key: item.ref, label: item.name, title: item.detail, to: item.id ? `/devices/${item.id}` : undefined }))} />
            </section>
          ) : null}
          {data.usedBy.length ? (
            <section className="crypto-section">
              <h3>Used by ({data.usedBy.length})</h3>
              <Chips items={data.usedBy.map((item) => ({ key: item.ref, label: item.name, title: item.type, onClick: item.kind === "device" || item.kind === "import" ? undefined : () => onOpen(item.ref) }))} />
            </section>
          ) : null}
          {data.uses.length ? (
            <section className="crypto-section">
              <h3>Uses ({data.uses.length})</h3>
              <Chips items={data.uses.map((item) => ({ key: item.ref, label: item.name, title: item.type, onClick: () => onOpen(item.ref) }))} />
            </section>
          ) : null}
          <Places title="Seen at" items={data.places.filter((item) => !item.context.startsWith(IMPORTED))} />
          {asset.imports.map((bom) => (
            <Places
              key={bom.id}
              title={`In ${bom.name}`}
              items={data.places
                .filter((item) => item.context === `${IMPORTED}${bom.name}` || item.context.startsWith(`${IMPORTED}${bom.name}: `))
                .map((item) => ({ location: item.location, context: item.context.slice(IMPORTED.length + bom.name.length + 2) }))}
            />
          ))}
        </div>
      )}
    </Modal>
  );
}

/** What the server puts before the place of an asset another tool's file names (#189). */
const IMPORTED = "Imported CBOM ";

function Places({ title, items }: { title: string; items: { location: string; context: string }[] }) {
  if (items.length === 0) return null;
  return (
    <section className="crypto-section">
      <h3>
        {title} ({items.length})
      </h3>
      <Chips items={items.map((item, position) => ({ key: `${item.location}-${position}`, label: item.location, title: item.context || undefined }))} />
    </section>
  );
}

/** Before an algorithm is turned off: which of the places that offer it have another way, and which stop. */
function WhatIf({ name, without }: { name: string; without: NonNullable<CbomAssetDetail["without"]> }) {
  const [open, setOpen] = useState(false);
  const total = without.works + without.breaks;
  if (total === 0) return null;
  return (
    <section className="crypto-section cbom-whatif" aria-labelledby="cbom-whatif">
      <h3 id="cbom-whatif">If you turn it off</h3>
      <p>
        {without.breaks === 0 ? (
          <>
            <strong>Nothing stops.</strong> {total === 1 ? "The one place that offers" : `All ${total} places that offer`} {name} {total === 1 ? "has" : "have"} something else to use.
          </>
        ) : (
          <>
            <strong>
              {without.breaks} of {total} place{total === 1 ? "" : "s"} would stop
            </strong>
            , with nothing to use instead. {without.works > 0 ? `The other ${without.works} would keep working.` : ""}
          </>
        )}
      </p>
      <ShareBar
        label={`Without ${name}`}
        parts={[
          { id: "breaks", label: "would stop", value: without.breaks, className: "state-fails" },
          { id: "works", label: "keep working", value: without.works, className: "state-meets" },
        ]}
      />
      {without.broken.length ? (
        <>
          <button type="button" className="btn btn-small" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Hide what would stop" : "Show what would stop"}
          </button>
          {open ? (
            <div className="table-wrap">
              <table className="crypto-table">
                <thead>
                  <tr>
                    <th>Place</th>
                    <th>Network</th>
                    <th>Left without</th>
                  </tr>
                </thead>
                <tbody>
                  {without.broken.map((item, position) => (
                    <tr key={`${item.network}-${item.location}-${position}`}>
                      <td>
                        <span className="mono">{item.location}</span>
                        {item.device ? <div className="muted small">{item.device}</div> : null}
                      </td>
                      <td>{item.network}</td>
                      <td>{item.missing.join(", ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </>
      ) : null}
      <p className="muted small">From what each endpoint offers. A client that takes nothing else is not visible to a scan: try it on one first.</p>
    </section>
  );
}
