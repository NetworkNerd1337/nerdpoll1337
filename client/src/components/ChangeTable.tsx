import { Link } from "react-router-dom";
import { When, Dash } from "./ui";
import type { Change, ChangeKind } from "../lib/types";

/** The kinds of change in groups, for the Changes page's Kind filter. */
export const CHANGE_GROUPS: { id: string; label: string; kinds: ChangeKind[] }[] = [
  { id: "devices", label: "Devices", kinds: ["device_found", "device_moved", "device_removed", "device_status", "device_stale", "device_seen_again", "os_changed", "serial_changed", "host_key_changed"] },
  { id: "hardware", label: "Hardware", kinds: ["component_added", "component_removed", "component_replaced"] },
  { id: "configuration", label: "Configuration", kinds: ["config_changed"] },
  { id: "interfaces", label: "Interfaces", kinds: ["interface_added", "interface_removed", "interface_status", "interface_addresses"] },
  { id: "links", label: "Links", kinds: ["link_gained", "link_lost", "hybrid_link_gained", "hybrid_link_lost"] },
  { id: "peers", label: "Routing peers", kinds: ["peer_up", "peer_down"] },
];

/** Changes that are losses: shown in the bad color. */
const LOSSES = new Set<ChangeKind>(["device_removed", "device_stale", "host_key_changed", "component_removed", "interface_removed", "link_lost", "hybrid_link_lost", "peer_down"]);

/** Changes, newest first. The device links to its page while NerdPoll still holds it. */
export function ChangeTable({ items, showNetwork = true, showDevice = true }: { items: Change[]; showNetwork?: boolean; showDevice?: boolean }) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>When</th>
            {showNetwork ? <th>Network</th> : null}
            {showDevice ? <th>Device</th> : null}
            <th>Change</th>
          </tr>
        </thead>
        <tbody>
          {items.map((change) => (
            <tr key={change.id}>
              <td className="small">
                {change.runId !== null ? (
                  <Link to={`/scans/${change.runId}`}>
                    <When at={change.at} />
                  </Link>
                ) : (
                  <When at={change.at} />
                )}
              </td>
              {showNetwork ? <td className="small">{change.networkName || <Dash />}</td> : null}
              {showDevice ? (
                <td>{change.deviceId !== null ? <Link to={`/devices/${change.deviceId}`}>{change.deviceName}</Link> : change.deviceName || <Dash />}</td>
              ) : null}
              <td className={LOSSES.has(change.kind) ? "change-loss" : undefined}>
                {change.configBackups && change.deviceId !== null ? (
                  <Link to={`/devices/${change.deviceId}?compare=${change.configBackups.from},${change.configBackups.to}`} title="Compare the two backups">
                    {change.description}
                  </Link>
                ) : (
                  change.description
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
