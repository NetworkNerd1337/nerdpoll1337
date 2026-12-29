import { DeviceTable } from "../components/DeviceTable";
import { UnknownHostsPanel } from "../components/UnknownHosts";
import { Banner, Empty, PageHead } from "../components/ui";
import { useAddress } from "../lib/address";
import { get } from "../lib/api";
import type { AiState } from "../lib/types";
import { useLoad } from "../lib/useLoad";

/** The devices NerdPoll polls, and the hosts it knows of and does not poll (#238, #259). */
export function DevicesPage() {
  const { params, update, open } = useAddress(["networkId", "size"]);
  const ai = useLoad(() => get<AiState>("/ai"), []);
  const hosts = params.get("tab") === "hosts";
  const tabs = [
    { id: "polled", label: "Polled devices", active: !hosts, open: () => open(undefined) },
    { id: "hosts", label: "Unknown hosts", active: hosts, open: () => open("hosts") },
  ];
  return (
    <>
      <PageHead title="Devices" docs="devices" lead="Every device NerdPoll has discovered. Select one for interfaces and neighbors." />
      <section className="card">
        <div className="tabs" role="tablist" aria-label="Devices">
          {tabs.map((tab) => (
            <button key={tab.id} type="button" role="tab" id={`devices-tab-${tab.id}`} aria-selected={tab.active} aria-controls={`devices-panel-${tab.id}`} className={`tab${tab.active ? " active" : ""}`} onClick={tab.open}>
              {tab.label}
              {tab.id === "hosts" && ai.data?.run ? <span className="tab-count">running</span> : null}
            </button>
          ))}
        </div>
        {hosts ? (
          <div role="tabpanel" id="devices-panel-hosts" aria-labelledby="devices-tab-hosts">
            {ai.data ? <UnknownHostsPanel params={params} update={update} state={ai.data} onState={ai.reload} everywhere /> : ai.error ? <Banner>{ai.error}</Banner> : <Empty>Loading the unknown hosts…</Empty>}
          </div>
        ) : (
          <div role="tabpanel" id="devices-panel-polled" aria-labelledby="devices-tab-polled">
            <DeviceTable pageKey="" showExport />
          </div>
        )}
      </section>
    </>
  );
}
