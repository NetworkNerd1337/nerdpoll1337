import { Link } from "react-router-dom";
import { Dash, ExportLink, Pager } from "./ui";
import { usePaged } from "../lib/paging";
import type { DeviceRedundancy } from "../lib/types";

const KIND: Record<DeviceRedundancy["kind"], string> = { hsrp: "HSRP", vrrp: "VRRP", ha: "Firewall pair", mlag: "MLAG" };

/** What a device does in a group: active or standby, with the protocol's own word when it says something else. */
export function roleText(item: Pick<DeviceRedundancy, "role" | "state">): string {
  const role = item.role ? item.role[0]!.toUpperCase() + item.role.slice(1) : "";
  if (!role) return item.state || "Unknown";
  return item.state && item.state.toLowerCase() !== item.role ? `${role} (${item.state})` : role;
}

/** What to say where a pair's other firewall would be named, when NerdPoll cannot tell which device it is. */
export function unknownMember(item: Pick<DeviceRedundancy, "kind" | "others">): string {
  if (item.kind === "mlag") return "The switch does not say which device its peer is.";
  if (item.kind !== "ha") return "No other member seen";
  const state = item.others.map((other) => other.state).find(Boolean);
  return `The firewall does not say which device its peer is${state ? `, only its state: ${state}` : ""}.`;
}

/** The device's gateway groups, firewall pair (#296), and MLAG pair (#301): what it does in each, and who else is in it. */
export function RedundancyCard({ deviceId, items }: { deviceId: number; items: DeviceRedundancy[] }) {
  const pages = usePaged(items);
  return (
    <section className="card" aria-labelledby="device-redundancy">
      <div className="card-head">
        <h2 id="device-redundancy">Redundancy ({items.length})</h2>
        <ExportLink href={`/api/devices/${deviceId}/export.csv?table=redundancy`} name="Export the redundancy as CSV" small />
      </div>
      <p className="muted small">
        The gateway addresses this device shares with others, the firewall pair it is in, and the switch it acts as one with (MLAG, or vPC), as it said at its last scan.
        The active one carries the traffic; in an MLAG pair both do, and the primary decides when they lose each other. A change of role is a change in the device&apos;s history.
      </p>
      <div className="table-wrap">
        <table aria-label="Redundancy">
          <thead>
            <tr>
              <th>Kind</th>
              <th>Interface</th>
              <th>Shared address</th>
              <th>This device</th>
              <th>Priority</th>
              <th>Other members</th>
            </tr>
          </thead>
          <tbody>
            {pages.shown.map((item) => {
              const named = item.others.filter((other) => other.name || other.serial || other.address);
              return (
                <tr key={`${item.kind} ${item.interface} ${item.group}`}>
                  <td>
                    {KIND[item.kind]}
                    {item.group !== null ? ` ${item.kind === "mlag" ? "domain" : "group"} ${item.group}` : ""}
                    {item.mode ? <div className="muted small">{item.mode}</div> : null}
                  </td>
                  <td>
                    {item.interface || <Dash />}
                    {item.kind === "mlag" && item.interface ? <div className="muted small">peer link</div> : null}
                  </td>
                  <td className="mono">{item.addresses.join(", ") || <Dash />}</td>
                  <td>
                    <span className={`pill ${item.role === "active" ? "pill-ok" : ""}`}>{roleText(item)}</span>
                    {item.ports.length > 0 ? <div className="muted small">shares {item.ports.join(", ")}</div> : null}
                    {item.unit ? <div className="muted small">{item.unit} unit</div> : null}
                  </td>
                  <td>{item.priority ?? <Dash />}</td>
                  <td className="small">
                    {item.members.map((member) => (
                      <div key={member.deviceId}>
                        <Link to={`/devices/${member.deviceId}`}>{member.name}</Link> · {roleText(member)}
                      </div>
                    ))}
                    {named.map((other) => (
                      <div key={`${other.serial} ${other.address} ${other.name}`}>
                        {[other.name, other.serial || other.address].filter(Boolean).join(" · ")}
                        {other.state ? ` · ${other.state}` : ""} <span className="muted">(not polled)</span>
                      </div>
                    ))}
                    {item.members.length === 0 && named.length === 0 ? <span className="muted">{unknownMember(item)}</span> : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <Pager state={pages.state} total={pages.total} label="Redundancy pages" />
    </section>
  );
}
