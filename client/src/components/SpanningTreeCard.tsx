import { Link } from "react-router-dom";
import type { DeviceSpanningTree } from "../lib/types";

/** A switch's place in its spanning tree (#300): the root, the way to it, and the ports that do not forward. */
export function SpanningTreeCard({ deviceId, tree }: { deviceId: number; tree: DeviceSpanningTree }) {
  const root = tree.root.deviceId !== null && tree.root.deviceId !== deviceId ? <Link to={`/devices/${tree.root.deviceId}`}>{tree.root.name}</Link> : null;
  return (
    <section className="card" aria-labelledby="device-spanning-tree">
      <div className="card-head">
        <h2 id="device-spanning-tree">Spanning tree</h2>
      </div>
      <p className="muted small">
        Which switch is the root of the tree that keeps loops out, and which of this one&apos;s ports are up but pass no traffic because of it, as it said at its last scan. A Cisco
        switch with a tree for each VLAN says it for VLAN 1.
      </p>
      <dl className="facts">
        <dt>Root</dt>
        <dd>
          {tree.isRoot ? "This device" : (root ?? "Not a device in this network")} <span className="mono small">{tree.root.mac}</span> <span className="muted small">priority {tree.root.priority}</span>
        </dd>
        {tree.rootPort ? (
          <>
            <dt>Port toward it</dt>
            <dd>
              {tree.rootPort}
              {tree.rootCost !== null ? <span className="muted small"> cost {tree.rootCost}</span> : null}
            </dd>
          </>
        ) : null}
        <dt>Blocked ports</dt>
        <dd>{tree.blocked.length === 0 ? "None" : tree.blocked.map((port) => (port.state === "blocking" ? port.interface : `${port.interface} (${port.state})`)).join(", ")}</dd>
      </dl>
    </section>
  );
}
