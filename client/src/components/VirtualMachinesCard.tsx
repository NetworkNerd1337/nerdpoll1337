import { useState } from "react";
import { Link } from "react-router-dom";
import { Banner, Dash, Empty, ExportLink, Pager, StatusPill } from "./ui";
import { get } from "../lib/api";
import { usePaged } from "../lib/paging";
import type { NamedVirtualMachine, VirtualMachine } from "../lib/types";
import { useLoad } from "../lib/useLoad";

/** The virtual machines that hold a text in anything the card shows of them. A MAC address matches with any separator. */
export function matchingVirtualMachines(items: VirtualMachine[], filter: string): VirtualMachine[] {
  const text = filter.trim().toLowerCase();
  if (!text) return items;
  const mac = /^[0-9a-f]{2}([:.-]?[0-9a-f]{2})+$/.test(text) ? text.replace(/[:.-]/g, "") : "";
  return items.filter((item) =>
    [item.name, item.guestOs, item.hostName, ...item.interfaces.flatMap((nic) => [nic.mac, nic.network, nic.vlan ? `vlan ${nic.vlan}` : "", ...nic.ips])].some((value) => value.toLowerCase().includes(text)) ||
    (mac !== "" && item.interfaces.some((nic) => nic.mac.replaceAll(":", "").includes(mac))),
  );
}

/** Beside a MAC address a switch or a neighbor gave: the virtual machine it belongs to, and its host. */
export function VirtualMachineOn({ machine }: { machine: NamedVirtualMachine }) {
  return (
    <div className="muted small">
      {machine.kind === "container" ? "Container" : "Virtual machine"} {machine.name} on <Link to={`/devices/${machine.hostId}`}>{machine.hostName}</Link>
    </div>
  );
}

/** The virtual machines and containers on a hypervisor's host (#308), as vCenter or Proxmox VE lists them. */
export function VirtualMachinesCard({ deviceId, count, down }: { deviceId: number; count: number; down: number }) {
  const { data, error } = useLoad(() => get<{ items: VirtualMachine[] }>(`/devices/${deviceId}/virtual-machines`), [deviceId, count]);
  const [filter, setFilter] = useState("");
  const items = data ? matchingVirtualMachines(data.items, filter) : undefined;
  const pages = usePaged(items, undefined, [filter]);
  return (
    <section className="card" aria-labelledby="device-virtual-machines">
      <div className="card-head">
        <h2 id="device-virtual-machines">Virtual machines ({count})</h2>
        <div className="toolbar">
          <input className="input" type="search" value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Name, system, network, or address" aria-label="Filter virtual machines" />
          <ExportLink href={`/api/devices/${deviceId}/export.csv?table=virtualMachines`} name="Export the virtual machines as CSV" title="Every virtual machine, whatever the filter" small />
        </div>
      </div>
      <p className="muted small">
        {down === 0 ? "" : `${down} of them ${down === 1 ? "is" : "are"} off. `}The virtual machines and containers on this host at its last scan. Addresses are what each one&apos;s guest tools or settings say.
      </p>
      <Banner>{error}</Banner>
      <div className="table-wrap">
        <table aria-label="Virtual machines">
          <thead>
            <tr>
              <th>Name</th>
              <th>Status</th>
              <th>System</th>
              <th>Address</th>
              <th>MAC address</th>
              <th>Network</th>
            </tr>
          </thead>
          <tbody>
            {pages.shown.map((item) => (
              <tr key={item.id}>
                <td>
                  {item.deviceId === null ? item.name : <Link to={`/devices/${item.deviceId}`}>{item.name}</Link>}
                  {item.kind === "container" ? <div className="muted small">Container</div> : null}
                  {item.hostName && item.hostName !== item.name ? <div className="muted small">{item.hostName}</div> : null}
                </td>
                <td>{item.status ? <StatusPill status={item.status} /> : <Dash />}</td>
                <td className="small">{item.guestOs || <Dash />}</td>
                <td className="mono">{lines(item, (nic) => nic.ips.join(", "))}</td>
                <td className="mono small">{lines(item, (nic) => nic.mac)}</td>
                <td className="small nowrap">{lines(item, (nic) => [nic.network, nic.vlan ? `VLAN ${nic.vlan}` : ""].filter(Boolean).join(" · "))}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {items?.length === 0 ? <Empty>No virtual machine matches the filter.</Empty> : null}
      </div>
      <Pager state={pages.state} total={pages.total} label="Virtual machine pages" />
    </section>
  );
}

/** One line for each network card, so that the columns read across. */
const lines = (item: VirtualMachine, text: (nic: VirtualMachine["interfaces"][number]) => string) =>
  item.interfaces.length === 0 ? <Dash /> : item.interfaces.map((nic) => <div key={nic.name + nic.mac}>{text(nic) || <Dash />}</div>);
