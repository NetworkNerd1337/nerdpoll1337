import { CbomAssetsPanel } from "../components/CbomAssets";
import { CbomHistoryPanel } from "../components/CbomHistory";
import { CbomImportsPanel } from "../components/CbomImports";
import { CbomPoliciesPanel } from "../components/CbomPolicies";
import { MigrationPlanPanel } from "../components/MigrationPlan";
import { UnknownHostsPanel } from "../components/UnknownHosts";
import { ClearFilters, SharedFilters } from "../components/SharedFilters";
import { Banner, Empty, ExportMenu, PageHead } from "../components/ui";
import { useAddress } from "../lib/address";
import { get, query } from "../lib/api";
import { inScope, sharedIn } from "../lib/filters";
import type { AiState, CbomImport, Network } from "../lib/types";
import { useLoad } from "../lib/useLoad";

type Tab = "assets" | "policies" | "plan" | "history" | "imported" | "hosts";
const TABS: { id: Tab; label: string }[] = [
  { id: "assets", label: "Assets" },
  { id: "policies", label: "Policies" },
  { id: "plan", label: "Migration plan" },
  { id: "history", label: "History" },
  { id: "imported", label: "Imported" },
  // Only while AI identification is on (#199).
  { id: "hosts", label: "Unknown hosts" },
];

const SHARED = ["networkId", "site"] as const;
/** A snapshot holds a whole network, and an unknown host is at no site. */
const NETWORK = ["networkId"] as const;

/**
 * The cryptography bill of materials (#185): what there is and what depends on it, whether it is allowed (#186),
 * what to change by when (#187), how it changed (#188), what other tools found (#189), and, while AI identification
 * is on, what the hosts are that nobody polls (#199). The page's state is in the address, so any view can be linked to.
 */
export function CbomPage() {
  // Another tab starts without this one's filters; the network and the page size stay.
  const { params, update, open } = useAddress(["networkId", "site", "size"]);
  const ai = useLoad(() => get<AiState>("/ai"), []);
  const aiOn = ai.data?.enabled === true && ai.data.provider !== null;
  const asked = params.get("tab");
  const tabs = TABS.filter((item) => item.id !== "hosts" || aiOn);
  // A link to a tab that may be there: wait for the answer rather than show another one first.
  const deciding = asked === "hosts" && ai.loading;
  const tab = deciding ? "hosts" : (tabs.find((item) => item.id === asked)?.id ?? "assets");
  const shared = sharedIn(params, SHARED);
  const { networkId, site } = shared;
  const networks = useLoad(() => get<{ items: Network[] }>("/networks"), []);
  const imports = useLoad(() => get<{ items: CbomImport[] }>("/crypto/cbom/imports"), []);
  const imported = imports.data?.items.some((item) => inScope(item, networkId, site));

  return (
    <>
      <PageHead title="CBOM" docs="cbom" lead="The cryptography bill of materials: every protocol, certificate, key, and algorithm crypto scans found, what depends on it, whether it is allowed, what to change by when, and how it changes." />
      <Banner>{networks.error}</Banner>
      <section className="card" aria-labelledby="cbom-title">
        <div className="card-head">
          <h2 id="cbom-title">Cryptography in use</h2>
          <div className="toolbar">
            <SharedFilters fields={tab === "history" || tab === "hosts" ? NETWORK : SHARED} values={shared} networks={networks.data?.items.filter((network) => network.kind === "devices")} onChange={update} />
            <ClearFilters when={Boolean(shared.networkId || shared.site)} label="Clear network and site" onClear={() => update({ networkId: undefined, site: undefined })} />
            <ExportMenu
              label="Download CBOM"
              choices={[
                { label: "CycloneDX 1.7", format: "JSON", detail: "The current version, for the network and site chosen here", href: `/api/crypto/cbom${query({ networkIds: networkId, site })}` },
                { label: "CycloneDX 1.6", format: "JSON", detail: "The same, for tools that do not read 1.7 yet", href: `/api/crypto/cbom${query({ networkIds: networkId, site, specVersion: "1.6" })}` },
                ...(imported ? [{ label: "With imported CBOMs", format: "JSON", detail: "CycloneDX 1.7: what NerdPoll saw and what other tools found, in one bill", href: `/api/crypto/cbom${query({ networkIds: networkId, site, imports: "true" })}` }] : []),
              ]}
            />
          </div>
        </div>
        <div className="tabs" role="tablist" aria-label="CBOM">
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              id={`cbom-tab-${item.id}`}
              aria-selected={tab === item.id}
              aria-controls={`cbom-panel-${item.id}`}
              className={`tab${tab === item.id ? " active" : ""}`}
              onClick={() => open(item.id === "assets" ? undefined : item.id)}
            >
              {item.label}
              {item.id === "hosts" && ai.data?.run ? <span className="tab-count">running</span> : null}
            </button>
          ))}
        </div>
        <div role="tabpanel" id={`cbom-panel-${tab}`} aria-labelledby={`cbom-tab-${tab}`}>
          {tab === "assets" ? <CbomAssetsPanel params={params} update={update} /> : null}
          {tab === "policies" ? <CbomPoliciesPanel params={params} update={update} /> : null}
          {tab === "plan" ? <MigrationPlanPanel params={params} update={update} aiOn={ai.data ? aiOn : null} /> : null}
          {tab === "history" ? <CbomHistoryPanel params={params} update={update} /> : null}
          {tab === "imported" ? <CbomImportsPanel networkId={networkId} site={site} update={update} onChange={() => void imports.reload()} /> : null}
          {tab === "hosts" ? ai.data && aiOn ? <UnknownHostsPanel params={params} update={update} state={ai.data} onState={ai.reload} /> : <Empty>Loading the unknown hosts…</Empty> : null}
        </div>
      </section>
    </>
  );
}
