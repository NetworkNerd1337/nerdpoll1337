import { useState } from "react";
import { Banner, Empty, ExportLink, When } from "./ui";
import { get } from "../lib/api";
import { dateTime } from "../lib/format";
import type { Component, ComponentClass } from "../lib/types";
import { useLoad } from "../lib/useLoad";

/** What each ENTITY-MIB class is called on the page. A port NerdPoll keeps has a model: it is an optic. */
export const CLASS_LABEL: Record<ComponentClass, [string, string]> = {
  chassis: ["Chassis", "chassis"],
  module: ["Module", "modules"],
  powerSupply: ["Power supply", "power supplies"],
  fan: ["Fan", "fans"],
  port: ["Optic", "optics"],
  stack: ["Stack", "stacks"],
  container: ["Slot", "slots"],
  backplane: ["Backplane", "backplanes"],
  cpu: ["CPU", "CPUs"],
  battery: ["Battery", "batteries"],
  storageDrive: ["Storage", "storage drives"],
  energyObject: ["Power", "power objects"],
  sensor: ["Sensor", "sensors"],
  other: ["Other", "others"],
  unknown: ["Other", "others"],
};

/** The order the filter offers the classes in. */
const CLASS_ORDER: ComponentClass[] = ["chassis", "stack", "module", "powerSupply", "fan", "port", "container", "backplane", "cpu", "battery", "storageDrive", "energyObject", "other", "unknown"];

export type TreeRow = { item: Component; depth: number; parentName: string };

/** The components as a tree: each under the one it sits in, siblings in ENTITY-MIB index order. A part whose parent is not listed is a root. */
export function componentTree(items: Component[]): TreeRow[] {
  const byIndex = new Map(items.map((item) => [item.index, item]));
  const children = new Map<number, Component[]>();
  for (const item of items) {
    const parent = item.parent && byIndex.has(item.parent) && item.parent !== item.index ? item.parent : 0;
    const list = children.get(parent) ?? [];
    list.push(item);
    children.set(parent, list);
  }
  const out: TreeRow[] = [];
  const seen = new Set<number>();
  const walk = (parent: number, depth: number) => {
    for (const item of (children.get(parent) ?? []).sort((a, b) => a.index - b.index)) {
      if (seen.has(item.index)) continue;
      seen.add(item.index);
      out.push({ item, depth, parentName: parent ? labelOf(byIndex.get(parent)!) : "" });
      walk(item.index, depth + 1);
    }
  };
  walk(0, 0);
  return out;
}

/** A component's name, else its description or model. */
export function labelOf(item: Pick<Component, "name" | "descr" | "model" | "class" | "index">): string {
  return item.name || item.descr || item.model || `${CLASS_LABEL[item.class][0]} ${item.index}`;
}

/** `1 chassis · 2 modules · 2 power supplies`, in the filter's order. */
export function classCounts(items: Component[]): string {
  const counts = new Map<ComponentClass, number>();
  for (const item of items) counts.set(item.class, (counts.get(item.class) ?? 0) + 1);
  return CLASS_ORDER.filter((kind) => counts.has(kind))
    .map((kind) => {
      const n = counts.get(kind)!;
      const [one, many] = CLASS_LABEL[kind];
      return `${n} ${n === 1 ? one.toLowerCase().replace(/^cpu$/, "CPU") : many}`;
    })
    .join(" · ");
}

/** The revisions a part reports: `HW V02 · FW 1.2`. */
export function revisions(item: Pick<Component, "hardwareRev" | "firmwareRev" | "softwareRev">): string {
  return [
    ["HW", item.hardwareRev],
    ["FW", item.firmwareRev],
    ["SW", item.softwareRev],
  ]
    .filter(([, value]) => value)
    .map(([what, value]) => `${what} ${value}`)
    .join(" · ");
}

/** The device's hardware from ENTITY-MIB (#132): chassis, modules, power supplies, fans, and optics, as a tree. */
export function HardwareCard({ deviceId, count, gnmi = false }: { deviceId: number; count: number; gnmi?: boolean }) {
  const { data, error } = useLoad(() => get<{ items: Component[] }>(`/devices/${deviceId}/components`), [deviceId, count]);
  const [kind, setKind] = useState<ComponentClass | "">("");
  const [filter, setFilter] = useState("");
  const items = data?.items ?? [];
  const tree = componentTree(items);
  const needle = filter.trim().toLowerCase();
  const filtered = kind !== "" || needle !== "";
  const shown = tree.filter(
    ({ item }) =>
      (kind === "" || item.class === kind) &&
      (!needle || [item.name, item.descr, item.model, item.serial, item.manufacturer].some((value) => value.toLowerCase().includes(needle))),
  );
  const present = CLASS_ORDER.filter((value) => items.some((item) => item.class === value));
  return (
    <section className="card hardware" aria-labelledby="device-hardware">
      <div className="card-head">
        <h2 id="device-hardware">Hardware ({count})</h2>
        <div className="toolbar">
          <select className="input" value={kind} onChange={(event) => setKind(event.target.value as ComponentClass | "")} aria-label="Show one kind of hardware">
            <option value="">Every kind</option>
            {present.map((value) => (
              <option key={value} value={value}>
                {CLASS_LABEL[value][0]}
              </option>
            ))}
          </select>
          <input className="input" type="search" value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Name, model, or serial" aria-label="Filter hardware" />
          <ExportLink href={`/api/devices/${deviceId}/export.csv?table=components`} name="Export the hardware as CSV" title="Every component, whatever the filter" small />
        </div>
      </div>
      <p className="muted small">
        {items.length ? `${classCounts(items)}. ` : ""}{gnmi ? "From OpenConfig /components over gNMI" : "From ENTITY-MIB"} at each scan. A part with a serial number that is swapped, pulled, or added is a change in the
        device&apos;s history.
      </p>
      <Banner>{error}</Banner>
      <div className="table-wrap">
        <table className="hardware-table">
          <thead>
            <tr>
              <th>Component</th>
              <th>Model</th>
              <th>Serial</th>
              <th>Revisions</th>
              <th>Replaceable</th>
              <th>First seen</th>
            </tr>
          </thead>
          <tbody>
            {shown.map(({ item, depth, parentName }) => (
              <tr key={item.index} className={`hw-row hw-${item.class}`}>
                <td>
                  <div className="hw-name" style={{ paddingLeft: `${(filtered ? 0 : depth) * 1.25}rem` }}>
                    <span className="pill hw-kind">{CLASS_LABEL[item.class][0]}</span>
                    <span>{labelOf(item)}</span>
                  </div>
                  {item.descr && item.descr !== labelOf(item) ? <div className="muted small hw-descr" style={{ paddingLeft: `${(filtered ? 0 : depth) * 1.25}rem` }}>{item.descr}</div> : null}
                  {filtered && parentName ? <div className="muted small hw-descr">in {parentName}</div> : null}
                </td>
                <td>
                  {item.model || <span className="muted">—</span>}
                  {item.manufacturer ? <div className="muted small">{item.manufacturer}</div> : null}
                </td>
                <td className="mono small">{item.serial || <span className="muted">—</span>}</td>
                <td className="small">{revisions(item) || <span className="muted">—</span>}</td>
                <td className="small">{item.fru === null ? <span className="muted">—</span> : item.fru ? "Yes" : "No"}</td>
                <td className="small" aria-label={`First seen ${dateTime(item.firstSeenAt)}, last seen ${dateTime(item.lastSeenAt)}`}>
                  <When at={item.firstSeenAt} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {data && shown.length === 0 ? <Empty>{filtered ? "No hardware matches the filter." : "No hardware."}</Empty> : null}
      </div>
    </section>
  );
}
