import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Banner, ExportLink, Empty, PageHead, Pager, StatusPill } from "../components/ui";
import { get, query } from "../lib/api";
import { KIND_TEXT, MAP_LIMIT, bends, layout, linkText, mapModel, type MapIcon, type MapLink, type MapNode, type MapTopology } from "../lib/mapLayout";
import { usePaged } from "../lib/paging";
import type { Network } from "../lib/types";
import { useLoad } from "../lib/useLoad";

/** The documentation page on NerdGram, which draws and edits diagrams. */
const NERDGRAM_DOCS = "https://github.com/NetworkNerd1337/nerdpoll1337/blob/main/docs/nerdgram.md";
/** The topology export takes at most this many networks at once. */
const MAX_NETWORKS = 200;

type View = { x: number; y: number; w: number; h: number };

const STATUS_TEXT: Record<MapNode["status"], string> = {
  up: "up",
  reachable: "no management access",
  unreachable: "unreachable",
  neighbor: "neighbor NerdPoll did not poll",
};

/** The short note under a device's name: it has to fit between two devices. The full text is in its title. */
const NOTE: Record<MapNode["status"], string> = { up: "", reachable: "no access", unreachable: "unreachable", neighbor: "not polled" };

/** The badge on each device: its status as a shape as well as a colour. */
const BADGE: Record<MapNode["status"], string> = { up: "✓", reachable: "!", unreachable: "✕", neighbor: "" };

export function MapPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const networkId = params.get("networkId") ?? "";
  const site = params.get("site") ?? "";
  const showStale = params.get("stale") !== "hide";
  const tables = params.get("view") === "tables";

  const choose = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key === "networkId") next.delete("site");
    setParams(next, { replace: true });
  };

  const networks = useLoad(() => get<{ items: Network[] }>("/networks"), []);
  const ids = useMemo(() => (networks.data?.items ?? []).map((network) => network.id).slice(0, MAX_NETWORKS), [networks.data]);
  const omitStale = showStale ? undefined : "true";
  const topology = useLoad(
    () =>
      networks.data === undefined
        ? Promise.resolve(undefined)
        : networkId
          ? get<MapTopology>(`/networks/${networkId}/topology${query({ omitStale })}`)
          : ids.length
            ? get<MapTopology>(`/topology${query({ networkIds: ids.join(","), omitStale })}`)
            : Promise.resolve(null),
    [networks.data, networkId, ids.join(","), omitStale],
  );

  const doc = topology.data;
  const sites = useMemo(() => [...new Set((doc?.devices ?? []).map((device) => device.site).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [doc]);
  const model = useMemo(() => (doc ? mapModel(doc, site) : null), [doc, site]);
  const devices = model ? model.nodes.filter((node) => !node.elsewhere && node.deviceId !== null) : [];
  const tooMany = devices.length > MAP_LIMIT;
  const placed = useMemo(() => (model && !tooMany ? layout(model.nodes, model.links) : null), [model, tooMany]);
  const networkName = networkId ? (networks.data?.items.find((network) => String(network.id) === networkId)?.name ?? "") : "";
  const what = `${networkName || (ids.length === 1 ? (networks.data?.items[0]?.name ?? "") : "all networks")}${site ? `, ${site}` : ""}`;
  const loading = !networks.error && !topology.error && (networks.data === undefined || topology.data === undefined);

  return (
    <>
      <PageHead
        title="Map"
        lead={
          <>
            Your networks as NerdPoll found them, drawn from the same topology as the device pages and NerdGram. It is view only: drawing and editing diagrams is
            NerdGram&apos;s job, see{" "}
            <a href={NERDGRAM_DOCS} target="_blank" rel="noreferrer">
              Sending diagrams to NerdGram
            </a>
            .
          </>
        }
      />
      <Banner>{networks.error || topology.error}</Banner>
      <section className="card">
        <div className="toolbar mb">
          <select className="input" aria-label="Network" value={networkId} onChange={(event) => choose("networkId", event.target.value)}>
            <option value="">All networks</option>
            {(networks.data?.items ?? []).map((network) => (
              <option key={network.id} value={network.id}>
                {network.name}
              </option>
            ))}
          </select>
          <select className="input" aria-label="Site" value={site} onChange={(event) => choose("site", event.target.value)} disabled={sites.length === 0}>
            <option value="">All sites</option>
            {sites.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          <label className="check">
            <input type="checkbox" checked={showStale} onChange={(event) => choose("stale", event.target.checked ? "" : "hide")} />
            <span>Show stale devices</span>
          </label>
          <div className="segmented" role="group" aria-label="Show as">
            <button type="button" aria-pressed={!tables} onClick={() => choose("view", "")}>
              Map
            </button>
            <button type="button" aria-pressed={tables} onClick={() => choose("view", "tables")}>
              Tables
            </button>
          </div>
          {doc && devices.length > 0 ? (
            <ExportLink
              href={networkId ? `/api/networks/${networkId}/topology${query({ omitStale })}` : `/api/topology${query({ networkIds: ids.join(","), omitStale })}`}
              label="Download JSON"
              filename={`nerdpoll-topology-${slug(networkName || "all-networks")}.json`}
              title="The topology document the map is drawn from: devices, interfaces, and links of the whole network, every site"
              end
            />
          ) : null}
        </div>
        {loading ? <Empty>Loading the map…</Empty> : null}
        {networks.data && networks.data.items.length === 0 ? <Empty>No networks yet. Add one and run a scan to see it here.</Empty> : null}
        {model && devices.length === 0 ? <Empty>Nothing to draw yet. Run a scan of {networkName || "a network"} to see its devices here.</Empty> : null}
        {model && tooMany ? (
          <Empty>
            {`That is ${devices.length} devices, more than the ${MAP_LIMIT} the map draws at once. Choose one network or a site to see it here, or see every device on `}
            <Link to="/devices">Devices</Link>.
          </Empty>
        ) : null}
        {model && placed && devices.length > 0 ? (
          <>
            <p className="small muted map-summary">
              {summary(model, what)}
              {model.leftOutStale ? ` ${model.leftOutStale} stale ${model.leftOutStale === 1 ? "device is" : "devices are"} left out.` : ""}
            </p>
            {tables ? <MapTables model={model} /> : <Drawing model={model} placed={placed} title={what} onOpen={(id) => navigate(`/devices/${id}`)} />}
          </>
        ) : null}
      </section>
    </>
  );
}

function summary(model: { nodes: MapNode[]; links: MapLink[] }, what: string): string {
  const devices = model.nodes.filter((node) => node.deviceId !== null && !node.elsewhere).length;
  const neighbors = model.nodes.length - devices;
  const inferred = model.links.filter((link) => link.inferred).length;
  const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  return `${what[0]!.toUpperCase()}${what.slice(1)}: ${plural(devices, "device", "devices")}${neighbors ? ` and ${plural(neighbors, "neighbor", "neighbors")} at the edge` : ""}, ${plural(model.links.length, "link", "links")}${inferred ? ` (${inferred} inferred, dashed)` : ""}.`;
}

function Drawing({ model, placed, title, onOpen }: { model: { nodes: MapNode[]; links: MapLink[] }; placed: NonNullable<ReturnType<typeof layout>>; title: string; onOpen: (deviceId: number) => void }) {
  const svg = useRef<SVGSVGElement>(null);
  // The whole drawing. A reload that lays out the same size keeps where you
  // had moved and zoomed to; a different drawing is fitted afresh.
  const full = useMemo<View>(() => ({ x: 0, y: 0, w: placed.width, h: placed.height }), [placed.width, placed.height]);
  const [view, setView] = useState<View>(full);
  useEffect(() => setView(full), [full]);
  const names = useMemo(() => new Map(model.nodes.map((node) => [node.id, node.name])), [model]);
  const bent = useMemo(() => bends(model.links), [model]);

  /** How many drawing units one screen pixel is, as the SVG fits the view into its box. */
  const unitsPerPixel = useCallback(() => {
    const box = svg.current?.getBoundingClientRect();
    if (!box || box.width === 0 || box.height === 0) return 1;
    return Math.max(view.w / box.width, view.h / box.height);
  }, [view]);

  const zoom = useCallback((factor: number, at?: { x: number; y: number }) => {
    setView((current) => {
      const w = clamp(current.w / factor, 120, full.w * 4 + 400);
      const h = (current.h * w) / current.w;
      const cx = at?.x ?? current.x + current.w / 2;
      const cy = at?.y ?? current.y + current.h / 2;
      return { x: cx - ((cx - current.x) * w) / current.w, y: cy - ((cy - current.y) * h) / current.h, w, h };
    });
  }, [full]);
  const pan = (dx: number, dy: number) => setView((current) => ({ ...current, x: current.x + dx, y: current.y + dy }));

  // The wheel zooms at the pointer. React's wheel handler is passive, so this one is added by hand.
  useEffect(() => {
    const element = svg.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const point = toDrawing(element, event.clientX, event.clientY);
      zoom(event.deltaY < 0 ? 1.2 : 1 / 1.2, point ?? undefined);
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [zoom]);

  // Drag to pan with a mouse, a pen, or one finger; pinch with two fingers to zoom.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef(0);
  const onPointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if ((event.target as Element).closest(".map-node")) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size === 2) pinch.current = spread(pointers.current);
  };
  const onPointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const last = pointers.current.get(event.pointerId);
    if (!last) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.current.size === 2) {
      const now = spread(pointers.current);
      if (pinch.current > 0 && now > 0) zoom(now / pinch.current);
      pinch.current = now;
      return;
    }
    const scale = unitsPerPixel();
    pan((last.x - event.clientX) * scale, (last.y - event.clientY) * scale);
  };
  const onPointerUp = (event: ReactPointerEvent<SVGSVGElement>) => {
    pointers.current.delete(event.pointerId);
    pinch.current = 0;
  };

  const onKeyDown = (event: ReactKeyboardEvent<SVGSVGElement>) => {
    if (event.target !== event.currentTarget) return;
    const step = Math.max(view.w, view.h) * 0.1;
    const keys: Record<string, () => void> = {
      ArrowLeft: () => pan(-step, 0),
      ArrowRight: () => pan(step, 0),
      ArrowUp: () => pan(0, -step),
      ArrowDown: () => pan(0, step),
      "+": () => zoom(1.25),
      "=": () => zoom(1.25),
      "-": () => zoom(1 / 1.25),
      "0": () => setView(full),
    };
    const run = keys[event.key];
    if (!run) return;
    event.preventDefault();
    run();
  };

  const download = () => {
    if (!svg.current) return;
    const text = standalone(svg.current, full, title);
    const url = URL.createObjectURL(new Blob([text], { type: "image/svg+xml" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `nerdpoll-map-${slug(title)}.svg`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <>
      <div className="toolbar mb map-controls">
        <button type="button" className="btn btn-small" onClick={() => zoom(1.25)}>
          Zoom in
        </button>
        <button type="button" className="btn btn-small" onClick={() => zoom(1 / 1.25)}>
          Zoom out
        </button>
        <button type="button" className="btn btn-small" onClick={() => setView(full)}>
          Fit to screen
        </button>
        <button type="button" className="btn btn-small" onClick={download}>
          Download SVG
        </button>
        <span className="small muted">Drag or use the arrow keys to move, the wheel, a pinch, or + and − to zoom, 0 to fit.</span>
      </div>
      <div className="map-frame">
        <svg
          ref={svg}
          className="map"
          viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
          preserveAspectRatio="xMidYMid meet"
          tabIndex={0}
          role="group"
          aria-label={`Map of ${title}. Use the arrow keys to move, + and − to zoom, and 0 to fit. Tab to a device and press Enter to open it. The Tables view lists the same devices and links as text.`}
          onKeyDown={onKeyDown}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          <g className="map-bands">
            {placed.layers.map((band) => (
              <text key={band.name} className="map-band" x={12} y={band.y - 44}>
                {band.name}
              </text>
            ))}
          </g>
          <g className="map-links">
            {model.links.map((link) => {
              const a = placed.positions.get(link.a);
              const b = placed.positions.get(link.b);
              if (!a || !b) return null;
              const d = path(a, b, bent.get(link.id) ?? 0);
              return (
                <g key={link.id} className={`map-link${link.inferred ? " map-link-inferred" : ""}${link.members ? " map-link-bundle" : ""}`} data-kind={link.kind}>
                  <title>{linkText(link, names)}</title>
                  <path className="map-link-hit" d={d} />
                  <path className="map-link-line" d={d} />
                </g>
              );
            })}
          </g>
          <g className="map-nodes">
            {model.nodes.map((node) => {
              const at = placed.positions.get(node.id);
              if (!at) return null;
              const opens = node.deviceId !== null;
              const open = () => (node.deviceId !== null ? onOpen(node.deviceId) : undefined);
              return (
                <g
                  key={node.id}
                  className={`map-node map-${node.status}${node.stale ? " map-stale" : ""}${node.elsewhere ? " map-elsewhere" : ""}${opens ? " map-opens" : ""}`}
                  data-device-id={node.deviceId ?? undefined}
                  transform={`translate(${at.x} ${at.y})`}
                  tabIndex={opens ? 0 : undefined}
                  role={opens ? "link" : undefined}
                  aria-label={opens ? `${node.name}, ${nodeText(node)}. Open its page.` : undefined}
                  onClick={open}
                  onKeyDown={(event) => {
                    if (opens && (event.key === "Enter" || event.key === " ")) {
                      event.preventDefault();
                      open();
                    }
                  }}
                >
                  <title>{`${node.name}: ${nodeText(node)}`}</title>
                  <Icon icon={node.icon} />
                  {BADGE[node.status] ? (
                    <g className="map-badge" transform="translate(20 -20)">
                      <circle r={9} />
                      <text y={4}>{BADGE[node.status]}</text>
                    </g>
                  ) : null}
                  <text className="map-name" y={40}>
                    {short(node.name)}
                  </text>
                  {node.stale || node.elsewhere || node.status !== "up" ? (
                    <text className="map-note" y={54}>
                      {node.stale ? "stale" : node.elsewhere ? "other network" : NOTE[node.status]}
                    </text>
                  ) : null}
                </g>
              );
            })}
          </g>
        </svg>
      </div>
      <Legend />
    </>
  );
}

function Legend() {
  return (
    <ul className="map-legend small" aria-label="Legend">
      <li>
        <span className="map-key map-key-up" aria-hidden="true">✓</span> Up
      </li>
      <li>
        <span className="map-key map-key-reachable" aria-hidden="true">!</span> No management access
      </li>
      <li>
        <span className="map-key map-key-unreachable" aria-hidden="true">✕</span> Unreachable
      </li>
      <li>
        <span className="map-key map-key-stale" aria-hidden="true" /> Stale: dashed outline
      </li>
      <li>
        <span className="map-key map-key-neighbor" aria-hidden="true" /> A neighbor NerdPoll did not poll
      </li>
      <li>
        <span className="map-line" aria-hidden="true" /> CDP, LLDP, or cloud link
      </li>
      <li>
        <span className="map-line map-line-inferred" aria-hidden="true" /> Inferred: OSPF, BGP, or shared subnet
      </li>
      <li>
        <span className="map-line map-line-bundle" aria-hidden="true" /> Port-channel
      </li>
    </ul>
  );
}

/** The text alternative: the same devices and links, as tables. */
function MapTables({ model }: { model: { nodes: MapNode[]; links: MapLink[] } }) {
  const names = new Map(model.nodes.map((node) => [node.id, node]));
  const nodes = useMemo(() => [...model.nodes].sort((a, b) => a.name.localeCompare(b.name)), [model.nodes]);
  const nodePages = usePaged(nodes);
  const linkPages = usePaged(model.links);
  const name = (id: string) => {
    const node = names.get(id);
    if (!node) return id;
    return node.deviceId !== null ? <Link to={`/devices/${node.deviceId}`}>{node.name}</Link> : node.name;
  };
  return (
    <>
      <h2 className="map-table-head">Devices</h2>
      <div className="table-wrap">
        <table aria-label="Devices on the map">
          <thead>
            <tr>
              <th>Name</th>
              <th>Role</th>
              <th>Site</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {nodePages.shown.map((node) => (
              <tr key={node.id} className={node.stale ? "stale" : undefined}>
                <td>{name(node.id)}</td>
                <td>{node.role || <span className="muted">—</span>}</td>
                <td>{node.site || <span className="muted">—</span>}</td>
                <td>
                  {node.status === "neighbor" ? <span className="muted">{node.elsewhere ? "in a network not drawn" : "neighbor, not polled"}</span> : <StatusPill status={node.status} />}
                  {node.stale ? <span className="pill pill-warn">stale</span> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager state={nodePages.state} total={nodePages.total} label="Device pages" />
      <h2 className="map-table-head">Links</h2>
      {model.links.length === 0 ? (
        <Empty>No links between these devices.</Empty>
      ) : (
        <div className="table-wrap">
          <table aria-label="Links on the map">
            <thead>
              <tr>
                <th>From</th>
                <th>To</th>
                <th>How</th>
                <th>Line</th>
              </tr>
            </thead>
            <tbody>
              {linkPages.shown.map((link) => (
                <tr key={link.id}>
                  <td>
                    {name(link.a)} <span className="mono small">{link.aInterface}</span>
                  </td>
                  <td>
                    {name(link.b)} <span className="mono small">{link.bInterface}</span>
                  </td>
                  <td>
                    {KIND_TEXT[link.kind] ?? link.kind}
                    {link.members ? `, port-channel of ${link.members}` : ""}
                    {link.label ? <span className="muted">{`: ${link.label}`}</span> : null}
                  </td>
                  <td>{link.inferred ? "Dashed (inferred)" : "Solid"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager state={linkPages.state} total={linkPages.total} label="Link pages" />
    </>
  );
}

function Icon({ icon }: { icon: MapIcon }) {
  switch (icon) {
    case "router":
      return (
        <g className="map-icon">
          <circle r={20} />
          <path d="M-11 0h22M-11 0l5-5M-11 0l5 5M11 0l-5-5M11 0l-5 5M0-11v22" />
        </g>
      );
    case "switch":
      return (
        <g className="map-icon">
          <rect x={-22} y={-15} width={44} height={30} rx={5} />
          <path d="M-12-5h22l-5-4M12 5h-22l5 4" />
        </g>
      );
    case "firewall":
      return (
        <g className="map-icon">
          <rect x={-20} y={-18} width={40} height={36} rx={3} />
          <path d="M-20-6h40M-20 6h40M-6-18v12M8-6v12M-6 6v12" />
        </g>
      );
    case "wireless":
      return (
        <g className="map-icon">
          <circle r={20} />
          <path d="M-10-2a14 14 0 0 1 20 0M-6 3a8 8 0 0 1 12 0" />
          <circle className="map-dot" cy={9} r={2.5} />
        </g>
      );
    case "server":
      return (
        <g className="map-icon">
          <rect x={-15} y={-20} width={30} height={40} rx={3} />
          <path d="M-9-10h18M-9-2h18M-9 6h18" />
        </g>
      );
    case "power":
      return (
        <g className="map-icon">
          <rect x={-15} y={-20} width={30} height={40} rx={3} />
          <path className="map-bolt" d="M3-13l-9 14h7l-4 12 10-15h-7z" />
        </g>
      );
    case "cloud":
      return (
        <g className="map-icon">
          <path d="M-14 12h28a10 10 0 0 0 0-20 14 14 0 0 0-26-4 10 10 0 0 0-2 24z" />
        </g>
      );
    default:
      return (
        <g className="map-icon">
          <path d="M0-20l20 20-20 20-20-20z" />
          <text className="map-unknown" y={5}>
            ?
          </text>
        </g>
      );
  }
}

function nodeText(node: MapNode): string {
  const parts = [node.role || "no role", node.elsewhere ? "in a network not drawn" : STATUS_TEXT[node.status]];
  if (node.stale) parts.push("stale");
  return parts.join(", ");
}

/** A straight line, or a curve bent to one side when two devices have several links. */
function path(a: { x: number; y: number }, b: { x: number; y: number }, bend: number): string {
  if (bend === 0) return `M${a.x} ${a.y}L${b.x} ${b.y}`;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = Math.hypot(dx, dy) || 1;
  const cx = (a.x + b.x) / 2 - (dy / length) * bend * 2;
  const cy = (a.y + b.y) / 2 + (dx / length) * bend * 2;
  return `M${a.x} ${a.y}Q${round(cx)} ${round(cy)} ${b.x} ${b.y}`;
}

function toDrawing(element: SVGSVGElement, clientX: number, clientY: number): { x: number; y: number } | null {
  const matrix = element.getScreenCTM();
  if (!matrix) return null;
  const point = new DOMPoint(clientX, clientY).matrixTransform(matrix.inverse());
  return { x: point.x, y: point.y };
}

function spread(points: Map<number, { x: number; y: number }>): number {
  const [first, second] = [...points.values()];
  return first && second ? Math.hypot(first.x - second.x, first.y - second.y) : 0;
}

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const round = (value: number) => Math.round(value * 10) / 10;
const short = (name: string) => (name.length > 24 ? `${name.slice(0, 23)}…` : name);
const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "map";

/**
 * The drawing as a file that stands alone: the whole map, not the part in
 * view, on a white background, with its colours written in, since the page's
 * theme does not travel with it. Nothing is fetched from anywhere.
 */
function standalone(element: SVGSVGElement, full: View, title: string): string {
  const copy = element.cloneNode(true) as SVGSVGElement;
  copy.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  copy.setAttribute("viewBox", `${full.x} ${full.y} ${full.w} ${full.h}`);
  copy.setAttribute("width", String(Math.ceil(full.w)));
  copy.setAttribute("height", String(Math.ceil(full.h)));
  for (const attribute of ["tabindex", "role", "aria-label", "class"]) copy.removeAttribute(attribute);
  for (const node of copy.querySelectorAll("[tabindex], [role], [aria-label]")) {
    node.removeAttribute("tabindex");
    node.removeAttribute("role");
    node.removeAttribute("aria-label");
  }
  const heading = document.createElementNS("http://www.w3.org/2000/svg", "title");
  heading.textContent = `NerdPoll map: ${title}`;
  const style = document.createElementNS("http://www.w3.org/2000/svg", "style");
  style.textContent = STANDALONE_STYLE;
  const background = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  for (const [name, value] of Object.entries({ x: full.x, y: full.y, width: full.w, height: full.h, fill: "#ffffff" })) background.setAttribute(name, String(value));
  copy.prepend(heading, style, background);
  return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(copy)}\n`;
}

/** The light theme's colours, for the downloaded file. Keep in step with the .map rules in index.css. */
const STANDALONE_STYLE = `
text { font-family: "IBM Plex Sans", "Segoe UI", sans-serif; }
.map-band { fill: #5a675f; font-size: 13px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em; }
.map-link-hit { fill: none; stroke: transparent; }
.map-link-line { fill: none; stroke: #7a877f; stroke-width: 2; }
.map-link-inferred .map-link-line { stroke-dasharray: 7 5; }
.map-link-bundle .map-link-line { stroke-width: 5; }
.map-icon circle, .map-icon rect, .map-icon > path:first-child { fill: #ffffff; stroke: #2f6b4f; stroke-width: 2.5; }
.map-icon path { fill: none; stroke: #1c2420; stroke-width: 1.6; }
.map-icon .map-dot { fill: #1c2420; stroke: none; }
.map-icon .map-bolt { fill: #b7791f; stroke: #1c2420; stroke-width: 1; stroke-linejoin: round; }
.map-unknown { fill: #1c2420; font-size: 14px; text-anchor: middle; font-weight: 700; }
.map-reachable .map-icon circle, .map-reachable .map-icon rect, .map-reachable .map-icon > path:first-child { stroke: #6b5316; }
.map-unreachable .map-icon circle, .map-unreachable .map-icon rect, .map-unreachable .map-icon > path:first-child { stroke: #b43838; }
.map-neighbor .map-icon circle, .map-neighbor .map-icon rect, .map-neighbor .map-icon > path:first-child { stroke: #7a877f; fill: #e8eeea; }
.map-stale .map-icon circle, .map-stale .map-icon rect, .map-stale .map-icon > path:first-child { stroke-dasharray: 5 4; }
.map-badge circle { fill: #2f6b4f; }
.map-reachable .map-badge circle { fill: #6b5316; }
.map-unreachable .map-badge circle { fill: #b43838; }
.map-badge text { fill: #ffffff; font-size: 11px; font-weight: 700; text-anchor: middle; }
.map-name { fill: #1c2420; font-size: 12px; text-anchor: middle; }
.map-note { fill: #5a675f; font-size: 11px; text-anchor: middle; }
`;
