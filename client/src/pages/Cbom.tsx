import { useSearchParams } from "react-router-dom";
import { CbomAssetsPanel } from "../components/CbomAssets";
import { CbomHistoryPanel } from "../components/CbomHistory";
import { CbomImportsPanel } from "../components/CbomImports";
import { CbomPoliciesPanel } from "../components/CbomPolicies";
import { MigrationPlanPanel } from "../components/MigrationPlan";
import { Banner, ExportMenu, PageHead } from "../components/ui";
import { get, query } from "../lib/api";
import type { CbomImport, Network } from "../lib/types";
import { useLoad } from "../lib/useLoad";

type Tab = "assets" | "policies" | "plan" | "history" | "imported";
const TABS: { id: Tab; label: string }[] = [
  { id: "assets", label: "Assets" },
  { id: "policies", label: "Policies" },
  { id: "plan", label: "Migration plan" },
  { id: "history", label: "History" },
  { id: "imported", label: "Imported" },
];

/**
 * The cryptography bill of materials (#185): what there is and what depends on it, whether it is allowed (#186),
 * what to change by when (#187), how it changed (#188), and what other tools found (#189). The page's state is in the address, so any view can be linked to.
 */
export function CbomPage() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.find((item) => item.id === params.get("tab"))?.id ?? "assets";
  const networkId = params.get("networkId") ?? "";
  const networks = useLoad(() => get<{ items: Network[] }>("/networks"), []);
  const imports = useLoad(() => get<{ items: CbomImport[] }>("/crypto/cbom/imports"), []);
  const imported = imports.data?.items.some((item) => !networkId || String(item.device?.networkId) === networkId);

  /** From the address as it is now: a handler can run before React Router renders the last change. */
  const update = (changes: Record<string, string | undefined>) => {
    const next = new URLSearchParams(window.location.search);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    if (!("page" in changes)) next.delete("page");
    setParams(next, { replace: true });
  };
  /** Another tab starts without this one's filters; the network and the page size stay. */
  const open = (target: Tab) => {
    const next = new URLSearchParams();
    for (const key of ["networkId", "size"]) {
      const value = params.get(key);
      if (value) next.set(key, value);
    }
    if (target !== "assets") next.set("tab", target);
    setParams(next, { replace: true });
  };

  return (
    <>
      <PageHead title="CBOM" lead="The cryptography bill of materials: every protocol, certificate, key, and algorithm crypto scans found, what depends on it, whether it is allowed, what to change by when, and how it changes." />
      <Banner>{networks.error}</Banner>
      <section className="card" aria-labelledby="cbom-title">
        <div className="card-head">
          <h2 id="cbom-title">Cryptography in use</h2>
          <div className="toolbar">
            <select className="input" aria-label="Network" value={networkId} onChange={(event) => update({ networkId: event.target.value })}>
              <option value="">All networks</option>
              {(networks.data?.items ?? [])
                .filter((network) => network.kind === "devices")
                .map((network) => (
                  <option key={network.id} value={network.id}>
                    {network.name}
                  </option>
                ))}
            </select>
            <ExportMenu
              label="Download CBOM"
              choices={[
                { label: "CycloneDX 1.7", format: "JSON", detail: "The current version, for the network chosen here", href: `/api/crypto/cbom${query({ networkIds: networkId })}` },
                { label: "CycloneDX 1.6", format: "JSON", detail: "The same, for tools that do not read 1.7 yet", href: `/api/crypto/cbom${query({ networkIds: networkId, specVersion: "1.6" })}` },
                ...(imported ? [{ label: "With imported CBOMs", format: "JSON", detail: "CycloneDX 1.7: what NerdPoll saw and what other tools found, in one bill", href: `/api/crypto/cbom${query({ networkIds: networkId, imports: "true" })}` }] : []),
              ]}
            />
          </div>
        </div>
        <div className="tabs" role="tablist" aria-label="CBOM">
          {TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              id={`cbom-tab-${item.id}`}
              aria-selected={tab === item.id}
              aria-controls={`cbom-panel-${item.id}`}
              className={`tab${tab === item.id ? " active" : ""}`}
              onClick={() => open(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div role="tabpanel" id={`cbom-panel-${tab}`} aria-labelledby={`cbom-tab-${tab}`}>
          {tab === "assets" ? <CbomAssetsPanel params={params} update={update} /> : null}
          {tab === "policies" ? <CbomPoliciesPanel params={params} update={update} /> : null}
          {tab === "plan" ? <MigrationPlanPanel params={params} update={update} /> : null}
          {tab === "history" ? <CbomHistoryPanel params={params} update={update} /> : null}
          {tab === "imported" ? <CbomImportsPanel networkId={networkId} update={update} onChange={() => void imports.reload()} /> : null}
        </div>
      </section>
    </>
  );
}
