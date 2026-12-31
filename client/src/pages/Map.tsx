import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { dateTime } from "../lib/format";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { GuideLink } from "../components/DocsButton";
import { Banner, Dash, DownloadIcon, Empty, ExportLink, PageHead, Pager, StatusPill } from "../components/ui";
import { get, query } from "../lib/api";
import { KIND_TEXT, MAP_LIMIT, bends, blockedText, layout, linkText, mapModel, type MapIcon, type MapLink, type MapNode, type MapTopology } from "../lib/mapLayout";
import {
  MARK_BADGE,
  OVERLAYS,
  SEVERITY_ORDER,
  SINCE,
  changesHref,
  legend,
  overlay,
  overlayParams,
  withGhosts,
  type MapOverlay,
  type Overlaid,
  type OverlayKind,
} from "../lib/mapOverlay";
import { usePaged } from "../lib/paging";
import { CHECK_KIND_LABEL } from "../lib/checks";
import type { ChangeList, CheckList, CryptoFindings, Device, Network } from "../lib/types";
import { useLoad } from "../lib/useLoad";

/** The topology export takes at most this many networks at once. */
const MAX_NETWORKS = 200;

/** How much of a large map a link to one device shows, in drawing units. */
const FOCUS_WIDTH = 900;

type View = { x: number; y: number; w: number; h: number };

const STATUS_TEXT: Record<MapNode["status"], string> = {
  up: "up",
  reachable: "no management access",
  unreachable: "unreachable",
  neighbor: "neighbor NerdPoll did not poll",
};

/** The short note under a device's name: it has to fit between two devices. The full text is in its title. */
const NOTE: Record<MapNode["status"], string> = { up: "", reachable: "no access", unreachable: "unreachable", neighbor: "not polled" };

/** The badge on each device: its status as a shape as well as a color. */
const BADGE: Record<MapNode["status"], string> = { up: "✓", reachable: "!", unreachable: "✕", neighbor: "" };

export function MapPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const networkId = params.get("networkId") ?? "";
  const site = params.get("site") ?? "";
  const showStale = params.get("stale") !== "hide";
  const tables = params.get("view") === "tables";
  const showHosts = params.get("hosts") !== "hide";
  // The device a link asked to show (#255): marked, and in the middle.
  const focus = Number(params.get("deviceId")) || null;
  const { kind: overlayKind, since } = overlayParams(params);
  const [selected, setSelected] = useState<number | null>(null);

  /** From the address as it is now, not from `params`: a handler can run before React Router renders the last change. */
  const choose = (key: string, value: string) => {
    const next = new URLSearchParams(window.location.search);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key === "networkId") {
      next.delete("site");
      next.delete("deviceId");
    }
    if (key === "overlay" && value !== "changes") next.delete("since");
    setParams(next, { replace: true });
  };
  useEffect(() => setSelected(null), [overlayKind, since, networkId, site]);

  const networks = useLoad(() => get<{ items: Network[] }>("/networks"), []);
  const ids = useMemo(() => (networks.data?.items ?? []).map((network) => network.id).slice(0, MAX_NETWORKS), [networks.data]);
  const omitStale = showStale ? undefined : "true";
  // The overlay's summaries come with the document only when one is chosen (#137).
  const overlayQuery = overlayKind === "none" ? {} : { overlay: overlayKind, since: overlayKind === "changes" && since !== "last" ? since : undefined };
  const topology = useLoad(
    () =>
      networks.data === undefined
        ? Promise.resolve(undefined)
        : networkId
          ? get<MapTopology & { overlay?: MapOverlay }>(`/networks/${networkId}/topology${query({ omitStale, ...overlayQuery })}`)
          : ids.length
            ? get<MapTopology & { overlay?: MapOverlay }>(`/topology${query({ networkIds: ids.join(","), omitStale, ...overlayQuery })}`)
            : Promise.resolve(null),
    [networks.data, networkId, ids.join(","), omitStale, overlayKind, since],
  );

  const doc = topology.data;
  const sites = useMemo(() => [...new Set((doc?.devices ?? []).map((device) => device.site).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [doc]);
  // Hosts an administrator accepted from AI identification, each on its switch port (#238).
  const hostLinks = useMemo(() => (doc?.links ?? []).filter((link) => link.kind === "port").length, [doc]);
  const hostsFit = (doc?.devices.length ?? 0) + hostLinks <= MAP_LIMIT;
  const withHosts = showHosts && hostsFit;
  const model = useMemo(() => (doc ? mapModel(withHosts ? doc : { ...doc, links: doc.links.filter((link) => link.kind !== "port") }, site) : null), [doc, site, withHosts]);
  const devices = model ? model.nodes.filter((node) => !node.elsewhere && node.deviceId !== null) : [];
  const tooMany = devices.length > MAP_LIMIT;
  const placed = useMemo(() => (model && !tooMany ? layout(model.nodes, model.links) : null), [model, tooMany]);
  const marks = useMemo(() => (model ? overlay(model, overlayKind === "none" ? undefined : doc?.overlay, site) : null), [model, doc, overlayKind, site]);
  const drawn = useMemo(() => (placed && marks ? withGhosts(placed, marks.ghosts) : placed), [placed, marks]);
  const networkName = networkId ? (networks.data?.items.find((network) => String(network.id) === networkId)?.name ?? "") : "";
  const what = `${networkName || (ids.length === 1 ? (networks.data?.items[0]?.name ?? "") : "all networks")}${site ? `, ${site}` : ""}`;
  const focusDrawn = focus !== null && !tooMany && devices.length > 0 && model!.nodes.some((node) => node.deviceId === focus);
  // Not on the map: its name and why, for the message.
  const missing = focus !== null && model !== null && !focusDrawn ? focus : null;
  const absent = useLoad(() => (missing === null ? Promise.resolve(null) : get<{ device: Device }>(`/devices/${missing}`).then((answer) => answer.device)), [missing]);
  const loading = !networks.error && !topology.error && (networks.data === undefined || topology.data === undefined);

  return (
    <>
      <PageHead
        title="Map"
        docs="map"
        lead={
          <>
            Your networks as NerdPoll found them, drawn from the same topology as the device pages and NerdGram. It is view only: drawing and editing diagrams is
            NerdGram&apos;s job, see{" "}
            <GuideLink to="docs/nerdgram.md">
              Sending diagrams to NerdGram
            </GuideLink>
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
          {hostLinks > 0 && hostsFit ? (
            <label className="check">
              <input type="checkbox" checked={showHosts} onChange={(event) => choose("hosts", event.target.checked ? "" : "hide")} />
              <span>Show identified hosts</span>
            </label>
          ) : null}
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
        <div className="toolbar mb map-overlay-bar">
          <div className="segmented" role="group" aria-label="Overlay">
            {/* Plans only when NerdGram holds a diagram of a network drawn (#257). */}
            {OVERLAYS.filter((item) => item.id !== "plans" || overlayKind === "plans" || doc?.networks.some((network) => (network.nerdgram?.length ?? 0) > 0)).map((item) => (
              <button key={item.id} type="button" aria-pressed={overlayKind === item.id} onClick={() => choose("overlay", item.id === "none" ? "" : item.id)}>
                {item.label}
              </button>
            ))}
          </div>
          {overlayKind === "changes" ? <SincePicker since={since} onChange={(value) => choose("since", value === "last" ? "" : value)} /> : null}
          <span className="small muted">{OVERLAY_HINT[overlayKind]}</span>
        </div>
        {loading ? <Empty>Loading the map…</Empty> : null}
        {networks.data && networks.data.items.length === 0 ? <Empty>No networks yet. Add one and run a scan to see it here.</Empty> : null}
        {model && devices.length === 0 ? <Empty>Nothing to draw yet. Run a scan of {networkName || "a network"} to see its devices here.</Empty> : null}
        {missing !== null && (absent.data || absent.error) ? (
          <Banner kind="warn">{absent.data ? `${absent.data.name} is not on this map: ${whyAbsent(absent.data, { networkId, networkName, site, showStale, tooMany })}` : "The device this link shows is not on the map: NerdPoll no longer holds it."}</Banner>
        ) : null}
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
              {hostLinks > 0 && !hostsFit ? ` ${hostLinks} identified ${hostLinks === 1 ? "host is" : "hosts are"} left out, as the map draws at most ${MAP_LIMIT} at once.` : ""}
              {overlayKind !== "none" && doc?.overlay ? ` ${overlaySummary(doc.overlay, marks!)}` : ""}
            </p>
            {tables ? (
              <MapTables model={model} marks={overlayKind === "none" ? null : marks} kind={overlayKind} />
            ) : (
              <Drawing
                model={model}
                placed={drawn!}
                title={overlayKind === "none" ? what : `${what}, ${overlayTitle(overlayKind, since)}`}
                kind={overlayKind}
                marks={marks!}
                selected={selected}
                focus={focus}
                onOpen={(id) => (overlayKind === "none" ? navigate(`/devices/${id}`) : setSelected((current) => (current === id ? null : id)))}
              />
            )}
            {selected !== null && overlayKind !== "none" && !tables ? (
              <OverlayDetail
                kind={overlayKind}
                deviceId={selected}
                name={model.nodes.find((node) => node.deviceId === selected)?.name ?? `device ${selected}`}
                since={since}
                from={doc?.overlay?.kind === "changes" ? doc.overlay.from : null}
                links={doc?.overlay?.kind === "changes" ? doc.overlay.links.filter((link) => link.deviceId === selected || link.otherDeviceId === selected) : []}
                crypto={doc?.overlay?.kind === "crypto" ? doc.overlay.devices.find((device) => device.deviceId === selected) : undefined}
                onClose={() => setSelected(null)}
              />
            ) : null}
          </>
        ) : null}
      </section>
    </>
  );
}

/** Why a device a link asked for is not drawn, and what brings it back. */
function whyAbsent(device: Device, map: { networkId: string; networkName: string; site: string; showStale: boolean; tooMany: boolean }): string {
  if (map.networkId && String(device.networkId) !== map.networkId) return `it is in ${device.networkName || "no network"}, not in ${map.networkName}.`;
  if (device.staleSince && !map.showStale) return "it is stale. Turn on Show stale devices to see it.";
  if (map.tooMany) return `the map draws at most ${MAP_LIMIT} devices at once. Choose its site${device.site ? `, ${device.site},` : ""} to see it.`;
  if (map.site && device.site !== map.site) return `its site is ${device.site || "not set"}, not ${map.site}.`;
  return "the topology leaves it out.";
}

const OVERLAY_HINT: Record<OverlayKind, string> = {
  none: "Color the map by what changed, by what crypto scans found, or by how it differs from NerdGram's plans.",
  changes: "What each scan found had changed. Click a device to list its changes.",
  crypto: "Each device by its worst crypto finding. Click a device to list its findings.",
  plans: "Each device by how many times it differs from NerdGram's cable maps and IP plans. Click a device to list them.",
};

const OVERLAY_NAME: Record<OverlayKind, string> = { none: "", changes: "Changes", crypto: "Crypto", plans: "Plans" };

function overlayTitle(kind: OverlayKind, since: string): string {
  if (kind === "crypto") return "crypto findings";
  if (kind === "plans") return "differences from the plans";
  const window = SINCE.find((item) => item.id === since)?.label.toLowerCase() ?? `since ${since}`;
  return `changes ${window}`;
}

function overlaySummary(data: MapOverlay, marks: Overlaid): string {
  const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  const count = (mark: string) => [...marks.nodes.values()].filter((item) => item.mark === mark).length;
  if (data.kind === "crypto") {
    const worst = SEVERITY_ORDER.map((severity) => [severity, count(severity)] as const).filter(([, n]) => n > 0);
    const pq = [...marks.nodes.values()].filter((item) => item.postQuantum).length;
    const worstText = worst.length ? `worst finding ${worst.map(([severity, n]) => `${severity} on ${n}`).join(", ")}` : "no findings";
    return `Crypto: ${worstText}; ${count("clean")} clean, ${count("unscanned")} not scanned, ${pq} post-quantum ready.`;
  }
  if (data.kind === "plans") {
    const total = data.devices.reduce((sum, device) => sum + device.count, 0);
    const links = [...marks.links.values()].filter((mark) => mark === "differs").length;
    const loose = data.withoutDevice ? ` ${plural(data.withoutDevice, "difference is", "differences are")} about no device here.` : "";
    return `Plans: ${plural(total, "difference", "differences")} on ${plural(count("differs"), "device", "devices")}, ${plural(links, "link", "links")} cabled otherwise; ${count("planned")} as planned, ${count("unchecked")} not checked.${loose}`;
  }
  const lost = [...marks.links.values()].filter((mark) => mark === "lost").length;
  const gained = [...marks.links.values()].filter((mark) => mark === "gained").length;
  const parts = [`${count("new")} new`, `${count("changed")} changed`, `${marks.ghosts.length} removed`, `${plural(gained, "link", "links")} gained`, `${lost} lost`];
  return `Changes: ${parts.join(", ")}${data.truncated ? ` (from the newest 20,000 of ${data.total} changes; the oldest are left out)` : ""}.`;
}

/** The Changes overlay's window: the last scan, 24 hours, 7 days, or since a date. */
function SincePicker({ since, onChange }: { since: string; onChange: (value: string) => void }) {
  const isDate = /^\d{4}-\d{2}-\d{2}$/.test(since);
  const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
  return (
    <>
      <select className="input" aria-label="Changes since" value={isDate ? "date" : since} onChange={(event) => onChange(event.target.value === "date" ? weekAgo : event.target.value)}>
        {SINCE.map((item) => (
          <option key={item.id} value={item.id}>
            {item.label}
          </option>
        ))}
        <option value="date">Since a date…</option>
      </select>
      {isDate ? (
        <input
          className="input map-since-date"
          type="date"
          aria-label="Since date"
          value={since}
          max={new Date().toISOString().slice(0, 10)}
          onChange={(event) => event.target.value && onChange(event.target.value)}
        />
      ) : null}
    </>
  );
}

/** What a click on a device lists: its changes in the window, or its crypto findings, with the page that has them all. */
function OverlayDetail({
  kind,
  deviceId,
  name,
  since,
  from,
  links,
  crypto,
  onClose,
}: {
  kind: OverlayKind;
  deviceId: number;
  name: string;
  since: string;
  from: string | null;
  links: Extract<MapOverlay, { kind: "changes" }>["links"];
  crypto: Extract<MapOverlay, { kind: "crypto" }>["devices"][number] | undefined;
  onClose: () => void;
}) {
  const changes = useLoad(
    () => (kind === "changes" ? get<ChangeList>(`/changes${query({ deviceId, latest: since === "last" ? "true" : undefined, since: from ?? undefined, pageSize: 20 })}`) : Promise.resolve(null)),
    [kind, deviceId, since, from],
  );
  const findings = useLoad(() => (kind === "crypto" ? get<CryptoFindings>(`/crypto/findings${query({ deviceId, pageSize: 20 })}`) : Promise.resolve(null)), [kind, deviceId]);
  const checks = useLoad(() => (kind === "plans" ? get<CheckList>(`/checks${query({ deviceId, pageSize: 20 })}`) : Promise.resolve(null)), [kind, deviceId]);
  const heading = kind === "changes" ? `Changes to ${name}` : kind === "plans" ? `Differences of ${name} from the plans` : `Crypto findings of ${name}`;
  return (
    <section className="map-detail" aria-label={heading}>
      <div className="map-detail-head">
        <h2>{heading}</h2>
        <button type="button" className="btn btn-small" onClick={onClose}>
          Close
        </button>
      </div>
      <Banner>{changes.error || findings.error || checks.error}</Banner>
      {kind === "changes" ? (
        changes.data === undefined ? (
          <p className="small muted">Loading…</p>
        ) : changes.data && changes.data.items.length > 0 ? (
          <>
            <ul className="map-detail-list map-detail-changes">
              {changes.data.items.map((item) => (
                <li key={item.id}>
                  <span>{item.description}</span>
                  <time className="small muted" dateTime={item.at}>
                    {dateTime(item.at)}
                  </time>
                </li>
              ))}
            </ul>
            {changes.data.total > changes.data.items.length ? <p className="small muted">{`The newest ${changes.data.items.length} of ${changes.data.total}.`}</p> : null}
          </>
        ) : (
          <p className="small muted">No changes to it in this window.</p>
        )
      ) : null}
      {kind === "changes" && links.some((link) => link.state === "lost") ? (
        <p className="small muted">{`Links lost: ${links.filter((link) => link.state === "lost").map((link) => link.subject).join("; ")}.`}</p>
      ) : null}
      {kind === "crypto" ? (
        <>
          <p className="small muted">
            {crypto && crypto.endpoints > 0
              ? `${crypto.endpoints} ${crypto.endpoints === 1 ? "endpoint" : "endpoints"} a crypto scan read; ${crypto.keyExchange.postQuantum} of ${crypto.keyExchange.endpoints} key exchanges post-quantum (ML-KEM)${crypto.postQuantumReady ? ": post-quantum ready" : ""}.`
              : "No crypto scan has read it. What discovery knows about it, such as SNMP without encryption, still counts."}
          </p>
          {findings.data === undefined ? (
            <p className="small muted">Loading…</p>
          ) : findings.data && findings.data.items.length > 0 ? (
            <ul className="map-detail-list">
              {findings.data.items.map((item) => (
                <li key={item.key}>
                  <span className={`pill severity severity-${item.severity}`}>{item.severity[0]!.toUpperCase() + item.severity.slice(1)}</span>
                  <span>
                    <strong>{item.title}</strong> <span className="small muted">{`${item.label}: ${item.detail}`}</span>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="small muted">No findings.</p>
          )}
        </>
      ) : null}
      {kind === "plans" ? (
        checks.data === undefined ? (
          <p className="small muted">Loading…</p>
        ) : checks.data && checks.data.items.length > 0 ? (
          <>
            <ul className="map-detail-list">
              {checks.data.items.map((item) => (
                <li key={`${item.plan} ${item.kind} ${item.message}`}>
                  <span className={`pill pill-${CHECK_KIND_LABEL[item.kind].tone}`}>{CHECK_KIND_LABEL[item.kind].short}</span>
                  <span>
                    {item.message} <span className="small muted">{item.planName || item.plan}</span>
                  </span>
                </li>
              ))}
            </ul>
            {checks.data.total > checks.data.items.length ? <p className="small muted">{`The first ${checks.data.items.length} of ${checks.data.total}.`}</p> : null}
          </>
        ) : (
          <p className="small muted">No differences from the plans.</p>
        )
      ) : null}
      <p className="map-detail-links">
        {kind === "changes" ? <Link to={changesHref(deviceId, since)}>Open in Changes</Link> : null}
        {kind === "crypto" ? <Link to={`/crypto?tab=findings&deviceId=${deviceId}`}>Open in the crypto inventory</Link> : null}
        {kind === "plans" ? <Link to={`/checks?deviceId=${deviceId}`}>Open in Checks</Link> : null}
        <Link to={`/devices/${deviceId}`}>Open the device page</Link>
      </p>
    </section>
  );
}

function summary(model: { nodes: MapNode[]; links: MapLink[] }, what: string): string {
  const devices = model.nodes.filter((node) => node.deviceId !== null && !node.elsewhere).length;
  const neighbors = model.nodes.length - devices;
  const inferred = model.links.filter((link) => link.inferred).length;
  const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
  return `${what[0]!.toUpperCase()}${what.slice(1)}: ${plural(devices, "device", "devices")}${neighbors ? ` and ${plural(neighbors, "neighbor", "neighbors")} at the edge` : ""}, ${plural(model.links.length, "link", "links")}${inferred ? ` (${inferred} inferred, dashed)` : ""}.`;
}

function Drawing({
  model,
  placed,
  title,
  kind,
  marks,
  selected,
  focus,
  onOpen,
}: {
  model: { nodes: MapNode[]; links: MapLink[] };
  placed: NonNullable<ReturnType<typeof layout>>;
  title: string;
  kind: OverlayKind;
  marks: Overlaid;
  selected: number | null;
  /** The device to mark and keep in the middle at first, or null. */
  focus: number | null;
  onOpen: (deviceId: number) => void;
}) {
  const svg = useRef<SVGSVGElement>(null);
  // The whole drawing. A reload that lays out the same size keeps where you
  // had moved and zoomed to; a different drawing is fitted afresh.
  const full = useMemo<View>(() => ({ x: 0, y: 0, w: placed.width, h: placed.height }), [placed.width, placed.height]);
  const at = focus === null ? undefined : placed.positions.get(model.nodes.find((node) => node.deviceId === focus)?.id ?? "");
  const [atX, atY] = [at?.x, at?.y];
  // With a device to show, the drawing opens around it, close enough to read its name.
  const opening = useMemo<View>(() => {
    if (atX === undefined || atY === undefined) return full;
    const w = Math.min(full.w, FOCUS_WIDTH);
    const h = (full.h * w) / full.w;
    return { x: atX - w / 2, y: atY - h / 2, w, h };
  }, [full, atX, atY]);
  const [view, setView] = useState<View>(opening);
  useEffect(() => setView(opening), [opening]);
  const on = kind !== "none";
  // A lost link is drawn where it was, and a removed device on a row of its own: the rest stays where it is.
  const nodes = useMemo(() => (on ? [...model.nodes, ...marks.ghosts] : model.nodes), [model, marks, on]);
  const links = useMemo(() => (on ? [...model.links, ...marks.lostLinks] : model.links), [model, marks, on]);
  const names = useMemo(() => new Map(nodes.map((node) => [node.id, node.name])), [nodes]);
  const bent = useMemo(() => bends(links), [links]);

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
    const text = standalone(svg.current, full, title, kind);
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
        <button type="button" className="btn btn-small btn-icon" onClick={download}>
          <DownloadIcon />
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
          aria-label={`Map of ${title}. Use the arrow keys to move, + and − to zoom, and 0 to fit. Tab to a device and press Enter to ${on ? "list what the overlay found for it" : "open it"}. The Tables view lists the same devices and links as text.`}
          onKeyDown={onKeyDown}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          <g className="map-bands">
            {placed.layers.map((band) => (
              // A layer has its name once for each row of groups, so its place is part of the key (#339).
              <text key={`${band.name} ${band.y}`} className="map-band" x={12} y={band.y - 44}>
                {band.name}
              </text>
            ))}
          </g>
          <g className="map-links">
            {links.map((link) => {
              const a = placed.positions.get(link.a);
              const b = placed.positions.get(link.b);
              if (!a || !b) return null;
              const d = path(a, b, bent.get(link.id) ?? 0);
              const mark = on ? marks.links.get(link.id) : undefined;
              return (
                <g
                  key={link.id}
                  className={`map-link${link.inferred ? " map-link-inferred" : ""}${link.members ? " map-link-bundle" : ""}${link.blocked.length ? " map-link-blocked" : ""}${mark ? ` ov-link-${mark}` : ""}`}
                  data-kind={link.kind}
                  data-overlay={mark}
                >
                  <title>{mark === "lost" ? `Lost: ${link.label}` : `${linkText(link, names)}${mark === "gained" ? " (gained)" : mark === "differs" ? `. Cabling differs: ${marks.linkNotes.get(link.id) ?? ""}` : ""}`}</title>
                  <path className="map-link-hit" d={d} />
                  <path className="map-link-line" d={d} />
                  {link.blocked.map((end) => (
                    <path key={end} className="map-link-cross" d={cross(end === "a" ? a : b, end === "a" ? b : a, end === "a" ? (bent.get(link.id) ?? 0) : -(bent.get(link.id) ?? 0))} />
                  ))}
                </g>
              );
            })}
          </g>
          <g className="map-nodes">
            {nodes.map((node) => {
              const at = placed.positions.get(node.id);
              if (!at) return null;
              const opens = node.deviceId !== null;
              const open = () => (node.deviceId !== null ? onOpen(node.deviceId) : undefined);
              const mark = on ? marks.nodes.get(node.id) : undefined;
              const note = mark ? `, ${mark.note}` : "";
              return (
                <g
                  key={node.id}
                  className={`map-node map-${node.status}${node.stale ? " map-stale" : ""}${node.elsewhere ? " map-elsewhere" : ""}${opens ? " map-opens" : ""}${mark ? ` ov-${mark.mark}` : ""}${on && node.deviceId !== null && node.deviceId === selected ? " map-selected" : ""}${focus !== null && node.deviceId === focus ? " map-focus" : ""}`}
                  data-device-id={node.deviceId ?? undefined}
                  data-overlay={mark?.mark}
                  transform={`translate(${at.x} ${at.y})`}
                  tabIndex={opens ? 0 : undefined}
                  role={opens ? (on ? "button" : "link") : undefined}
                  aria-pressed={opens && on ? node.deviceId === selected : undefined}
                  aria-label={opens ? `${node.name}, ${nodeText(node)}${note}${focus === node.deviceId ? ", the device this link shows" : ""}. ${on ? (kind === "changes" ? "List its changes." : kind === "plans" ? "List its differences." : "List its findings.") : "Open its page."}` : undefined}
                  onClick={open}
                  onKeyDown={(event) => {
                    if (opens && (event.key === "Enter" || event.key === " ")) {
                      event.preventDefault();
                      open();
                    }
                  }}
                >
                  <title>{mark?.mark === "removed" ? `${node.name}: ${mark.note}` : `${node.name}: ${nodeText(node)}${note}`}</title>
                  {focus !== null && node.deviceId === focus ? <circle className="map-focus-ring" r={36} /> : null}
                  {mark && mark.mark !== "unchanged" ? <circle className="map-halo" r={31} /> : null}
                  <Icon icon={node.icon} />
                  {mark && (mark.badge ?? MARK_BADGE[mark.mark]) ? (
                    <g className="map-ov-badge" transform="translate(-20 -20)">
                      <circle r={9} />
                      <text y={4}>{mark.badge ?? MARK_BADGE[mark.mark]}</text>
                    </g>
                  ) : null}
                  {mark?.postQuantum ? (
                    <g className="map-pq" transform="translate(-21 16)">
                      <rect x={-12} y={-7} width={24} height={14} rx={4} />
                      <text y={4}>PQ</text>
                    </g>
                  ) : null}
                  {BADGE[node.status] && mark?.mark !== "removed" ? (
                    <g className="map-badge" transform="translate(20 -20)">
                      <circle r={9} />
                      <text y={4}>{BADGE[node.status]}</text>
                    </g>
                  ) : null}
                  {node.identified ? (
                    <g className="map-ai" transform="translate(21 16)">
                      <rect x={-11} y={-7} width={22} height={14} rx={4} />
                      <text y={4}>{namedByAi(node) ? "AI" : "ID"}</text>
                    </g>
                  ) : null}
                  <text className="map-name" y={40}>
                    {short(node.name)}
                  </text>
                  {mark?.mark === "removed" ? (
                    <text className="map-note" y={54}>
                      removed
                    </text>
                  ) : node.stale || node.elsewhere || node.status !== "up" ? (
                    <text className="map-note" y={54}>
                      {node.stale ? "stale" : node.elsewhere ? "other network" : node.identified ? short(node.identified === node.name ? node.address : node.identified) : NOTE[node.status]}
                    </text>
                  ) : node.redundancy ? (
                    <text className="map-note" y={54}>
                      {short(node.redundancy)}
                    </text>
                  ) : null}
                </g>
              );
            })}
          </g>
        </svg>
      </div>
      {on ? <OverlayLegend kind={kind} /> : null}
      <Legend ai={model.nodes.some(namedByAi)} named={model.nodes.some((node) => node.identified && !namedByAi(node))} blocked={model.links.some((link) => link.blocked.length > 0)} />
    </>
  );
}

/** The overlay's legend: each key drawn with the badge and outline the map uses, so color is never the only cue. */
function OverlayLegend({ kind }: { kind: OverlayKind }) {
  return (
    <ul className="map-legend map-legend-overlay small" aria-label={`${OVERLAY_NAME[kind]} legend`}>
      {legend(kind).map((item) => (
        <li key={item.mark}>
          {item.line ? (
            <span className={`map-line ov-key-${item.mark}`} aria-hidden="true" />
          ) : item.mark === "pq" ? (
            <span className="map-key-pq" aria-hidden="true">
              PQ
            </span>
          ) : (
            <span className={`map-key ov-key-${item.mark}`} aria-hidden="true">
              {MARK_BADGE[item.mark as keyof typeof MARK_BADGE]}
            </span>
          )}{" "}
          {item.label}
        </li>
      ))}
    </ul>
  );
}

/** An identified host whose name a model suggested, not one a person gave or took from an IP plan. */
const namedByAi = (node: MapNode) => node.identifiedBy === "identified by AI";

/** The marks and the line of identified hosts, and the cross of a blocked link, are there when the map draws one. */
function Legend({ ai, named, blocked }: { ai: boolean; named: boolean; blocked: boolean }) {
  const identified = ai || named;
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
      {ai ? (
        <li>
          <span className="map-key-ai" aria-hidden="true">
            AI
          </span>{" "}
          Identified by AI and accepted, not polled
        </li>
      ) : null}
      {named ? (
        <li>
          <span className="map-key-ai" aria-hidden="true">
            ID
          </span>{" "}
          Identified by hand or from an IP plan, not polled
        </li>
      ) : null}
      <li>
        <span className="map-line" aria-hidden="true" /> CDP, LLDP, or cloud link
      </li>
      <li>
        <span className="map-line map-line-inferred" aria-hidden="true" /> Inferred: routing neighbors, {identified ? "shared subnet, or a host on its switch port" : "or shared subnet"}
      </li>
      <li>
        <span className="map-line map-line-bundle" aria-hidden="true" /> Port-channel
      </li>
      {blocked ? (
        <li>
          <span className="map-key-cross" aria-hidden="true">
            ×
          </span>{" "}
          Blocked by spanning tree, at the end with the cross
        </li>
      ) : null}
    </ul>
  );
}

/** An identified host in the tables: what it is, and what else is known of it. It opens the host. */
function IdentifiedHost({ node }: { node: MapNode }) {
  const other = [node.identified === node.name ? "" : node.identified, node.address].filter(Boolean).join(" · ");
  return (
    <>
      <Link to={`/devices?tab=hosts&q=${encodeURIComponent(node.address)}`}>{node.name}</Link>
      {other ? <span className="muted small">{` ${other}`}</span> : null}
    </>
  );
}

/** The text alternative: the same devices and links, as tables. */
function MapTables({ model, marks, kind }: { model: { nodes: MapNode[]; links: MapLink[] }; marks: Overlaid | null; kind: OverlayKind }) {
  const all = useMemo(() => [...model.nodes, ...(marks?.ghosts ?? [])], [model.nodes, marks]);
  const names = new Map(all.map((node) => [node.id, node]));
  const texts = new Map(all.map((node) => [node.id, node.name]));
  const nodes = useMemo(() => [...all].sort((a, b) => a.name.localeCompare(b.name)), [all]);
  const links = useMemo(() => [...model.links, ...(marks?.lostLinks ?? [])], [model.links, marks]);
  const nodePages = usePaged(nodes);
  const linkPages = usePaged(links);
  const column = kind === "changes" ? "Change" : OVERLAY_NAME[kind];
  const markText = (id: string) => {
    const mark = marks?.nodes.get(id);
    return mark ? <span className={`map-table-mark ov-key-${mark.mark}`}>{mark.note}</span> : <Dash />;
  };
  const name = (id: string) => {
    const node = names.get(id);
    if (!node) return id;
    return node.deviceId !== null ? <Link to={`/devices/${node.deviceId}`}>{node.name}</Link> : node.identified ? <IdentifiedHost node={node} /> : node.name;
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
              {marks ? <th>{column}</th> : null}
            </tr>
          </thead>
          <tbody>
            {nodePages.shown.map((node) => (
              <tr key={node.id} className={node.stale ? "stale" : undefined}>
                <td>{name(node.id)}</td>
                <td>{node.role || <Dash />}</td>
                <td>{node.site || <Dash />}</td>
                <td>
                  {node.status === "neighbor" ? <span className="muted">{node.elsewhere ? "in a network not drawn" : node.identified ? `${node.identifiedBy}, not polled` : "neighbor, not polled"}</span> : <StatusPill status={node.status} />}
                  {node.stale ? <span className="pill pill-warn">stale</span> : null}
                  {node.redundancy ? <span className="muted small">{` ${node.redundancy}`}</span> : null}
                </td>
                {marks ? <td>{markText(node.id)}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager state={nodePages.state} total={nodePages.total} label="Device pages" />
      <h2 className="map-table-head">Links</h2>
      {links.length === 0 ? (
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
                {kind === "changes" && marks ? <th>Change</th> : null}
                {kind === "plans" && marks ? <th>Cabling</th> : null}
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
                    {link.kind === "lost" ? "Lost since the window began" : (KIND_TEXT[link.kind] ?? link.kind)}
                    {link.members ? `, port-channel of ${link.members}` : ""}
                    {link.label ? <span className="muted">{`: ${link.label}`}</span> : null}
                    {link.blocked.length ? <span className="muted">{blockedText(link, texts)}</span> : null}
                  </td>
                  <td>{marks?.links.get(link.id) === "lost" ? "Dotted (lost)" : link.inferred ? "Dashed (inferred)" : "Solid"}</td>
                  {kind === "changes" && marks ? <td>{LINK_MARK_TEXT[marks.links.get(link.id) ?? "unchanged"]}</td> : null}
                  {kind === "plans" && marks ? <td>{marks.linkNotes.get(link.id) ?? <Dash />}</td> : null}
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

const LINK_MARK_TEXT = { gained: "Gained", lost: "Lost", differs: "Differs", unchanged: "No change" } as const;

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
  if (node.redundancy) parts.push(node.redundancy);
  if (node.stale) parts.push("stale");
  if (node.identified) parts.push(node.identified === node.name ? node.identifiedBy : namedByAi(node) ? `identified by AI as ${node.identified}` : `identified as ${node.identified}, ${node.identifiedBy}`);
  if (node.address) parts.push(node.address);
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

/** How far from a device, along its link, the cross of a blocked end is drawn. */
const CROSS_AT = 44;
/** A device's name and note are drawn over its lines: this far below it, and this far to each side. */
const NAME_BELOW = 64;
const NAME_BESIDE = 66;

/** A cross on a link (path's line), near the end `from`. */
function cross(from: { x: number; y: number }, to: { x: number; y: number }, bend: number): string {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy) || 1;
  let t = Math.min(0.4, CROSS_AT / length);
  // A line that leaves downwards runs under the name. The cross goes where it comes out, and stays in this end's half.
  if (dy * t > 20 && Math.abs(dx * t) < NAME_BESIDE) t = Math.max(t, Math.min(0.48, NAME_BELOW / dy, NAME_BESIDE / Math.abs(dx)));
  // The curve leaves its chord by 2t(1-t) of its control point's distance, which is twice the bend.
  const off = 2 * t * (1 - t) * bend * 2;
  const x = from.x + dx * t - (dy / length) * off;
  const y = from.y + dy * t + (dx / length) * off;
  return `M${round(x - 6)} ${round(y - 6)}L${round(x + 6)} ${round(y + 6)}M${round(x - 6)} ${round(y + 6)}L${round(x + 6)} ${round(y - 6)}`;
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
 * view, on a white background, with its colors written in, since the page's
 * theme does not travel with it. Nothing is fetched from anywhere.
 */
function standalone(element: SVGSVGElement, full: View, title: string, kind: OverlayKind = "none"): string {
  const copy = element.cloneNode(true) as SVGSVGElement;
  // The ring around the device a link asked for is the page's, not the drawing's.
  for (const ring of copy.querySelectorAll(".map-focus-ring")) ring.remove();
  // The legend goes under the map, in the file itself, so it travels with it.
  const key = svgLegend(kind, full, element.querySelector(".map-link-cross") !== null);
  const box = { ...full, h: full.h + key.height };
  copy.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  copy.setAttribute("viewBox", `${box.x} ${box.y} ${box.w} ${box.h}`);
  copy.setAttribute("width", String(Math.ceil(box.w)));
  copy.setAttribute("height", String(Math.ceil(box.h)));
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
  for (const [name, value] of Object.entries({ x: box.x, y: box.y, width: box.w, height: box.h, fill: "#ffffff" })) background.setAttribute(name, String(value));
  copy.prepend(heading, style, background);
  copy.append(key.group);
  return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(copy)}\n`;
}

const SVG = "http://www.w3.org/2000/svg";

/** Every key the page's legends show, the overlay's first, drawn in SVG for the downloaded file. */
function svgLegend(kind: OverlayKind, full: View, blocked: boolean): { group: SVGGElement; height: number } {
  type Key = { label: string; badge?: string; cls: string; line?: boolean };
  const keys: Key[] = [
    ...legend(kind).map((item): Key => ({ label: item.label, cls: `ov-key-${item.mark}`, line: item.line, badge: item.mark === "pq" ? "PQ" : MARK_BADGE[item.mark as keyof typeof MARK_BADGE] })),
    { label: "Up", badge: "✓", cls: "key-up" },
    { label: "No management access", badge: "!", cls: "key-reachable" },
    { label: "Unreachable", badge: "✕", cls: "key-unreachable" },
    { label: "Stale: dashed outline", cls: "key-stale" },
    { label: "Neighbor NerdPoll did not poll", cls: "key-neighbor" },
    { label: "CDP, LLDP, or cloud link", cls: "key-link", line: true },
    { label: "Inferred: routing, shared subnet, or a host on a switch port", cls: "key-inferred", line: true },
    { label: "Port-channel", cls: "key-bundle", line: true },
    ...(blocked ? [{ label: "Blocked by spanning tree at this end", cls: "key-blocked", badge: "×" }] : []),
  ];
  const width = 250;
  const perRow = Math.max(1, Math.floor((full.w - 24) / width));
  const top = full.y + full.h + 16;
  const group = document.createElementNS(SVG, "g");
  group.setAttribute("class", "legend");
  const make = (name: string, attributes: Record<string, string | number>, text?: string) => {
    const node = document.createElementNS(SVG, name);
    for (const [attribute, value] of Object.entries(attributes)) node.setAttribute(attribute, String(value));
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const heading = make("text", { x: full.x + 12, y: top + 12, class: "legend-head" }, kind === "none" ? "Legend" : `Legend: ${OVERLAY_NAME[kind].toLowerCase()} overlay first`);
  group.append(heading);
  keys.forEach((item, index) => {
    const x = full.x + 12 + (index % perRow) * width;
    const y = top + 36 + Math.floor(index / perRow) * 24;
    const row = make("g", { class: `legend-key ${item.cls}`, transform: `translate(${x} ${y})` });
    if (item.line) row.append(make("line", { x1: 0, y1: 0, x2: 28, y2: 0 }));
    else if (item.badge === "PQ") {
      row.append(make("rect", { x: 0, y: -7, width: 24, height: 14, rx: 4 }), make("text", { x: 12, y: 4, class: "legend-badge" }, "PQ"));
    } else {
      row.append(make("circle", { cx: 12, cy: 0, r: 9 }));
      if (item.badge) row.append(make("text", { x: 12, y: 4, class: "legend-badge" }, item.badge));
    }
    row.append(make("text", { x: 36, y: 4, class: "legend-label" }, item.label));
    group.append(row);
  });
  return { group, height: 52 + Math.ceil(keys.length / perRow) * 24 };
}

/** The light theme's colors, for the downloaded file. Keep in step with the .map rules in index.css. */
const STANDALONE_STYLE = `
text { font-family: "IBM Plex Sans", "Segoe UI", sans-serif; }
.map-band { fill: #5a675f; font-size: 13px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em; }
.map-link-hit { fill: none; stroke: transparent; }
.map-link-line { fill: none; stroke: #7a877f; stroke-width: 2; }
.map-link-inferred .map-link-line { stroke-dasharray: 7 5; }
.map-link-bundle .map-link-line { stroke-width: 5; }
.map-link-cross { fill: none; stroke: #b43838; stroke-width: 3; stroke-linecap: round; }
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
.map-name, .map-note, .map-band { paint-order: stroke; stroke: #ffffff; stroke-width: 4px; stroke-linejoin: round; }
.map-halo { fill: none; stroke-width: 4; }
.ov-new .map-halo { stroke: #2f6b4f; }
.ov-changed .map-halo { stroke: #94440c; }
.ov-removed .map-halo { stroke: #b43838; stroke-dasharray: 4 4; }
.ov-critical .map-halo { stroke: #9b1c24; }
.ov-high .map-halo, .ov-differs .map-halo { stroke: #94440c; }
.ov-medium .map-halo { stroke: #6b5316; }
.ov-low .map-halo { stroke: #2f6f8f; }
.ov-clean .map-halo, .ov-planned .map-halo { stroke: #2f6b4f; }
.ov-unscanned .map-halo, .ov-unchecked .map-halo { stroke: #7a877f; stroke-dasharray: 2 4; }
.ov-unchanged { opacity: 0.4; }
.ov-removed .map-icon circle, .ov-removed .map-icon rect, .ov-removed .map-icon > path:first-child { stroke: #b43838; stroke-dasharray: 5 4; fill: #fdecec; }
.map-ov-badge text, .map-pq text, .map-ai text { fill: #ffffff; font-size: 10px; font-weight: 700; text-anchor: middle; }
.ov-new .map-ov-badge circle, .ov-planned .map-ov-badge circle, .ov-clean .map-ov-badge circle { fill: #2f6b4f; }
.ov-changed .map-ov-badge circle, .ov-differs .map-ov-badge circle, .ov-high .map-ov-badge circle { fill: #94440c; }
.ov-removed .map-ov-badge circle { fill: #b43838; }
.ov-critical .map-ov-badge circle { fill: #9b1c24; }
.ov-medium .map-ov-badge circle { fill: #6b5316; }
.ov-low .map-ov-badge circle { fill: #2f6f8f; }
.ov-unscanned .map-ov-badge circle, .ov-unchecked .map-ov-badge circle { fill: #7a877f; }
.map-pq rect { fill: #2f5f9e; }
.map-ai rect { fill: #5a675f; }
.ov-link-gained .map-link-line { stroke: #2f6b4f; stroke-width: 4.5; }
.ov-link-lost .map-link-line { stroke: #b43838; stroke-width: 3; stroke-dasharray: 1 6; stroke-linecap: round; }
.ov-link-differs .map-link-line { stroke: #94440c; stroke-width: 4.5; stroke-dasharray: 12 5 2 5; }
.ov-link-unchanged { opacity: 0.35; }
.legend-head { fill: #1c2420; font-size: 13px; font-weight: 600; }
.legend-label { fill: #1c2420; font-size: 12px; }
.legend-badge { fill: #ffffff; font-size: 10px; font-weight: 700; text-anchor: middle; }
.legend-key circle { fill: #ffffff; stroke: #7a877f; stroke-width: 2; }
.legend-key line { stroke: #7a877f; stroke-width: 2; }
.legend-key rect { fill: #2f5f9e; }
.key-up circle, .ov-key-new circle, .ov-key-clean circle { fill: #2f6b4f; stroke: none; }
.key-reachable circle, .ov-key-medium circle { fill: #6b5316; stroke: none; }
.key-unreachable circle, .ov-key-removed circle { fill: #b43838; stroke: none; }
.ov-key-changed circle, .ov-key-high circle { fill: #94440c; stroke: none; }
.ov-key-critical circle { fill: #9b1c24; stroke: none; }
.ov-key-low circle { fill: #2f6f8f; stroke: none; }
.ov-key-unscanned circle { fill: #7a877f; stroke: none; }
.ov-key-unchanged circle { opacity: 0.4; }
.key-stale circle { stroke: #2f6b4f; stroke-dasharray: 4 3; }
.key-neighbor circle { fill: #e8eeea; }
.key-inferred line { stroke-dasharray: 7 5; }
.key-bundle line { stroke-width: 5; }
.key-blocked circle { fill: #b43838; stroke: none; }
.ov-key-cabling line { stroke: #94440c; stroke-width: 4.5; stroke-dasharray: 12 4 2 4; }
.ov-key-gained line { stroke: #2f6b4f; stroke-width: 4.5; }
.ov-key-lost line { stroke: #b43838; stroke-width: 3; stroke-dasharray: 1 6; stroke-linecap: round; }
`;
