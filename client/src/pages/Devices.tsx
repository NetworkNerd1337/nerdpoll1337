import { DeviceTable } from "../components/DeviceTable";
import { EndpointsPanel, InterfacesPanel } from "../components/InventoryParts";
import { UnknownHostsPanel } from "../components/UnknownHosts";
import { Banner, Empty, PageHead } from "../components/ui";
import { useAddress } from "../lib/address";
import { get } from "../lib/api";
import type { AiState, Network } from "../lib/types";
import { useLoad } from "../lib/useLoad";

/** The devices NerdPoll polls, every interface and endpoint of them (#261), and the hosts it knows of and does not poll (#238, #259). */
export function DevicesPage() {
  const { params, update, open } = useAddress(["networkId", "site", "size"]);
  const ai = useLoad(() => get<AiState>("/ai"), []);
  const asked = params.get("tab");
  const tab = asked === "hosts" || asked === "interfaces" || asked === "endpoints" ? asked : "polled";
  const networks = useLoad(() => (tab === "interfaces" || tab === "endpoints" ? get<{ items: Network[] }>("/networks") : Promise.resolve(undefined)), [tab]);
  const tabs = [
    { id: "polled", label: "Polled devices" },
    { id: "interfaces", label: "Interfaces" },
    { id: "endpoints", label: "Endpoints" },
    { id: "hosts", label: "Unknown hosts" },
  ];
  return (
    <>
      <PageHead title="Devices" docs="devices" lead="Every device NerdPoll has discovered. Select one for interfaces and neighbors." />
      <section className="card">
        <div className="tabs" role="tablist" aria-label="Devices">
          {tabs.map((item) => (
            <button key={item.id} type="button" role="tab" id={`devices-tab-${item.id}`} aria-selected={item.id === tab} aria-controls={`devices-panel-${item.id}`} className={`tab${item.id === tab ? " active" : ""}`} onClick={() => open(item.id === "polled" ? undefined : item.id)}>
              {item.label}
              {item.id === "hosts" && ai.data?.run ? <span className="tab-count">running</span> : null}
            </button>
          ))}
        </div>
        <div role="tabpanel" id={`devices-panel-${tab}`} aria-labelledby={`devices-tab-${tab}`}>
          {tab === "polled" ? <DeviceTable pageKey="" showExport /> : null}
          {tab === "interfaces" ? <InterfacesPanel params={params} update={update} networks={networks.data?.items} /> : null}
          {tab === "endpoints" ? <EndpointsPanel params={params} update={update} networks={networks.data?.items} /> : null}
          {tab === "hosts" ? ai.data ? <UnknownHostsPanel params={params} update={update} state={ai.data} onState={ai.reload} everywhere /> : ai.error ? <Banner>{ai.error}</Banner> : <Empty>Loading the unknown hosts…</Empty> : null}
          {networks.error ? <Banner>{networks.error}</Banner> : null}
        </div>
      </section>
    </>
  );
}
