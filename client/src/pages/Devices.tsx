import { DeviceTable } from "../components/DeviceTable";
import { UnknownHostsPanel } from "../components/UnknownHosts";
import { Empty, PageHead } from "../components/ui";
import { useAddress } from "../lib/address";
import { get } from "../lib/api";
import type { AiState } from "../lib/types";
import { useLoad } from "../lib/useLoad";

/** The devices NerdPoll polls and, while AI identification is on, the hosts it knows of and does not poll (#238). */
export function DevicesPage() {
  const { params, update, open } = useAddress(["networkId", "size"]);
  const ai = useLoad(() => get<AiState>("/ai"), []);
  const aiOn = ai.data?.enabled === true && ai.data.provider !== null;
  // A link to the hosts: wait for the answer rather than show the devices first.
  const hosts = params.get("tab") === "hosts" && (aiOn || ai.loading);
  const tabs = [
    { id: "polled", label: "Polled devices", active: !hosts, open: () => open(undefined) },
    { id: "hosts", label: "Unknown hosts", active: hosts, open: () => open("hosts") },
  ];
  return (
    <>
      <PageHead title="Devices" docs="devices" lead="Every device NerdPoll has discovered. Select one for interfaces and neighbors." />
      <section className="card">
        {aiOn || hosts ? (
          <div className="tabs" role="tablist" aria-label="Devices">
            {tabs.map((tab) => (
              <button key={tab.id} type="button" role="tab" id={`devices-tab-${tab.id}`} aria-selected={tab.active} aria-controls={`devices-panel-${tab.id}`} className={`tab${tab.active ? " active" : ""}`} onClick={tab.open}>
                {tab.label}
                {tab.id === "hosts" && ai.data?.run ? <span className="tab-count">running</span> : null}
              </button>
            ))}
          </div>
        ) : null}
        {hosts ? (
          <div role="tabpanel" id="devices-panel-hosts" aria-labelledby="devices-tab-hosts">
            {ai.data && aiOn ? <UnknownHostsPanel params={params} update={update} state={ai.data} onState={ai.reload} everywhere /> : <Empty>Loading the unknown hosts…</Empty>}
          </div>
        ) : (
          <div {...(aiOn ? { role: "tabpanel", id: "devices-panel-polled", "aria-labelledby": "devices-tab-polled" } : {})}>
            <DeviceTable pageKey="" showExport />
          </div>
        )}
      </section>
    </>
  );
}
