import { createHash } from "node:crypto";
import type { IdentifiedHosts } from "../ai/names.js";
import { plannedHosts, type PlannedHost } from "../ai/planned.js";
import type { Database } from "../db/database.js";
import { nowIso } from "../db/database.js";
import { withoutStale, type DeviceStore, type NetworkData } from "../devices/store.js";
import { fileStem } from "../exports.js";
import { errorSummary, httpFail } from "../http.js";
import { logger } from "../logger.js";
import type { NetworkRow, NetworkStore } from "../networks/store.js";
import type { SecretBox } from "../security/secretBox.js";
import { buildNetworkJson, type DiagramLinks, type NetworkJson } from "./networkJson.js";
import { blindPlaces, cableDifferences, planDifferences, settleDifferences, type PlanChange } from "./differences.js";
import { cablingSummary, findingKey, isDifference, mergeChecks, neighborOutputs, type CableFinding, type CableProtocol, type NeighborCheck } from "./nerdgramCabling.js";
import { lookUpDevice, withoutUrls, type DeviceFacts, type FactDevice } from "./nerdgramDeviceFacts.js";
import { withPage } from "./nerdgramPicture.js";
import { comparePlan, planFindingKey, planSummary, type PlanFacts, type PlanFinding } from "./nerdgramPlans.js";
import { DEFAULT_TAG_FACTS, deviceRefs, deviceTags, parseTagFacts, planTagChanges, TAG_BATCH, withoutOwnTags, type CryptoFacts, type TagFact } from "./nerdgramTags.js";
import {
  checkNeighbors,
  diagramDiff,
  diagramPath,
  diagramUrl,
  GROUP_BY_FOR_VIEW,
  ipPlanUrl,
  lintDiagram,
  nameBaseline,
  NerdGramError,
  patchTags,
  readIpPlan,
  readTags,
  removeBaseline,
  renameDiagram,
  renderDiagram,
  upsertNetworkDiagram,
  whoami,
  type DiagramDiff,
  type DiagramLayout,
  type LinkedDocuments,
  type Direction,
  type GroupBy,
  type LintMessage,
  type PictureFormat,
} from "./nerdgram.js";

export type View = "l2" | "l3" | "layered";

export type ConsumerRow = {
  id: number;
  kind: "nerdgram";
  name: string;
  base_url: string;
  token_enc: string | null;
  enabled: number;
  auto_sync: number;
  folder: string;
  view: View;
  last_sync_at: string | null;
  last_sync_status: string;
  last_sync_message: string;
  /** The combined diagram's name (#54), '' for none. */
  combined_name: string;
  /** Its networks' ids, a JSON array. */
  combined_network_ids: string;
  /** 1: every network, including ones added later; 0: those in network_ids, a JSON array (#117). */
  all_networks: number;
  network_ids: string;
  group_by: GroupBy;
  direction: Direction;
  include_down: number;
  allow_http: number;
  /** Where people open NerdGram, for links only (#215); '' uses base_url. */
  link_url: string;
  /** How many of its own NerdGram baselines it keeps per diagram; 0 names none (#126). */
  baseline_keep: number;
  /** The facts it sets as nerdpoll: tags on diagrams, comma separated; empty sets none (#127). */
  tag_facts: string;
  /** 1: compare the cable maps each diagram links with its neighbors after a sync (#129). */
  cable_check: number;
  /** Cable maps to use for a diagram that links none, a JSON array of paths. */
  cable_maps: string;
  /** 1: compare the IP and VLAN plans each diagram links with what is in use after a sync (#130). */
  plan_check: number;
  /** IP and VLAN plans to use for a diagram that links none, a JSON array of paths. */
  ip_plans: string;
  created_at: string;
  updated_at: string;
};

/** One diagram of several networks (#54), sent beside each network's own. */
export type Combined = { name: string; networkIds: number[] };

export type PublicConsumer = {
  id: number;
  kind: "nerdgram";
  name: string;
  baseUrl: string;
  hasToken: boolean;
  enabled: boolean;
  autoSync: boolean;
  folder: string;
  view: View;
  lastSyncAt: string | null;
  lastSyncStatus: string;
  lastSyncMessage: string;
  /** The combined diagram, with only networks that still exist; null for none. */
  combined: Combined | null;
  /** Every network, or only networkIds: the chosen networks that still exist. */
  allNetworks: boolean;
  networkIds: number[];
  groupBy: GroupBy;
  direction: Direction;
  includeDown: boolean;
  allowHttp: boolean;
  /** Where links to NerdGram point, "" for baseUrl (#215). Nothing is ever sent there. */
  linkUrl: string;
  baselineKeep: number;
  tagFacts: TagFact[];
  cableCheck: boolean;
  cableMaps: string[];
  planCheck: boolean;
  ipPlans: string[];
  createdAt: string;
  updatedAt: string;
};

export type ConsumerInput = {
  name: string;
  baseUrl: string;
  token?: string | null;
  enabled: boolean;
  autoSync: boolean;
  folder: string;
  view: View;
  combined?: Combined | null;
  allNetworks: boolean;
  networkIds: number[];
  groupBy: GroupBy;
  direction: Direction;
  includeDown: boolean;
  allowHttp: boolean;
  linkUrl?: string;
  baselineKeep?: number;
  tagFacts?: TagFact[];
  cableCheck?: boolean;
  cableMaps?: string[];
  planCheck?: boolean;
  ipPlans?: string[];
};

/**
 * One diagram sent. For the combined diagram networkId is null, networkName is its name, and combined is true.
 * url opens the diagram in NerdGram, when NerdGram holds it (#118).
 */
export type SyncResult = {
  networkId: number | null;
  networkName: string;
  path: string;
  ok: boolean;
  message: string;
  combined?: boolean;
  url?: string;
  /** The NerdGram baseline this send named (#126). */
  baseline?: { id: string; name: string };
  /** The nerdpoll: tags this send set (#127): on how many devices, and how many tags it added and took off. */
  tags?: { devices: number; added: number; removed: number };
  /** What NerdGram's checks found in the diagram just sent (#128). */
  lint?: DiagramLint;
  /** How the diagram's neighbors compared with the cable maps it was checked against (#129). */
  cabling?: CablingCounts;
  /** How what is in use compared with the IP and VLAN plans the diagram was checked against (#130). */
  plans?: PlanTotals;
};

/** A plan check summed over the plans a diagram was checked against (#130). */
export type PlanTotals = { plans: number; addresses: number; vlans: number; matched: number; differences: number; unseen: number };

/** One diagram's last check against one IP and VLAN plan (#130), as GET /api/nerdgram/ipplans lists it. */
export type PublicPlanCheck = {
  id: number;
  diagramId: number;
  consumerId: number;
  consumerName: string;
  networkId: number | null;
  networkName: string;
  combined: boolean;
  diagramPath: string;
  planPath: string;
  /** The plan's own name, from the last read that worked. */
  planName: string;
  /** Opens the plan in NerdGram; only for an administrator, as it names NerdGram's address. */
  planUrl: string | null;
  checkedAt: string | null;
  attemptedAt: string;
  addresses: number;
  vlans: number;
  matched: number;
  differences: number;
  unseen: number;
  more: number;
  findings: PlanFinding[];
  error: string;
};

/** What Check IP plans now did with one diagram (#130). */
export type PlanCheckResult = { diagramId: number; networkName: string; path: string; ok: boolean; message: string; plans?: PlanTotals };

/** A cabling check summed over the maps a diagram was checked against (#129). */
export type CablingCounts = { maps: number; neighbors: number; matched: number; differences: number; unseen: number; leftOut: number };

/** One diagram's last check against one cable map (#129), as GET /api/nerdgram/cabling lists it. */
export type PublicCableCheck = {
  id: number;
  diagramId: number;
  consumerId: number;
  consumerName: string;
  networkId: number | null;
  networkName: string;
  combined: boolean;
  diagramPath: string;
  mapPath: string;
  /** When the last check that worked ran; null when none has. */
  checkedAt: string | null;
  attemptedAt: string;
  neighbors: number;
  matched: number;
  differences: number;
  unseen: number;
  leftOut: number;
  more: number;
  findings: CableFinding[];
  notes: string[];
  /** Why the last attempt failed, or "". */
  error: string;
};

/** What Check cabling now did with one diagram (#129). */
export type CablingResult = { diagramId: number; networkName: string; path: string; ok: boolean; message: string; cabling?: CablingCounts };

/** NerdGram's checks of a diagram (#128): how many errors and warnings, and the first few. */
export type DiagramLint = { errors: number; warnings: number; messages: LintMessage[] };

/** How many of NerdGram's messages NerdPoll keeps per diagram. */
const LINT_KEEP = 5;

/** How long a picture NerdGram drew is kept, and how many are, so NerdGram's 30 renders a minute are rarely reached. */
const PICTURE_TTL_MS = 10 * 60 * 1000;
const PICTURE_CACHE = 24;

/** What NerdPoll last did with one diagram of a connection (#118). network_id is null for the combined diagram. */
type DiagramRow = {
  id: number;
  consumer_id: number;
  network_id: number | null;
  path: string;
  devices: number;
  status: "ok" | "failed" | "skipped";
  message: string;
  sent_at: string | null;
  attempted_at: string;
  mermaid_hash: string | null;
  tagged: number;
  lint_errors: number | null;
  lint_warnings: number | null;
  lint_messages: string;
  linted_at: string | null;
};

/** A baseline NerdPoll named in NerdGram (#126). */
type BaselineRow = { id: number; diagram_id: number; revision_id: string; name: string; scan_id: number | null; created_at: string };

/** What one scan's syncs named in NerdGram, and how each diagram changed since the baseline before (#126). */
export type ScanBaseline = {
  consumerId: number;
  consumerName: string;
  networkName: string;
  combined: boolean;
  path: string;
  url: string;
  baseline: { name: string; createdAt: string };
  /** The baseline it is compared with; null when this is the first NerdPoll named. */
  previous: { name: string; createdAt: string } | null;
  diff: DiagramDiff | null;
  /** Why NerdGram's comparison could not be read. */
  error: string;
};

/**
 * A diagram NerdGram holds that draws a network (#138): its connection's name, where NerdGram holds it, and the
 * address that opens it there. Webhook events, HTTP feeds, and the topology document carry these so a reader can
 * open the drawing in one click. url is null for anyone but an administrator, as every NerdGram address is.
 */
export type NerdgramLink = { connection: string; path: string; url: string | null };

export type PublicDiagram = {
  /** For its picture (GET /api/nerdgram/diagrams/:id/picture). */
  id: number;
  consumerId: number;
  consumerName: string;
  networkId: number | null;
  /** The network's name, or the combined diagram's. */
  networkName: string;
  combined: boolean;
  path: string;
  /** Opens it in NerdGram; null until NerdGram has taken it once. */
  url: string | null;
  devices: number;
  status: DiagramRow["status"];
  message: string;
  sentAt: string | null;
  attemptedAt: string;
  /** The last baseline NerdPoll named for it in NerdGram (#126). */
  baseline: { name: string; createdAt: string } | null;
  /** NerdGram's checks after the last send that ran them (#128); null until then. */
  lint: (DiagramLint & { checkedAt: string }) | null;
};

/** A document ready to send, with the data it was built from, or why there is none. */
/** One diagram's send, and the checks to run once the sync has sent every diagram. */
type Sent = { result: SyncResult; check?: () => Promise<SyncResult> };
type Prepared = { document: NetworkJson; devices: number; left: number; facts: FactsInput; data: NetworkData } | { skip: string };

type CableCheckRow = {
  id: number;
  diagram_id: number;
  map_path: string;
  checked_at: string | null;
  attempted_at: string;
  neighbors: number;
  matched: number;
  differences: number;
  unseen: number;
  left_out: number;
  more: number;
  findings: string;
  notes: string;
  error: string;
  /** JSON: differences this check could not judge (#256). */
  pending: string;
};

type PlanCheckRow = {
  id: number;
  diagram_id: number;
  plan_path: string;
  plan_name: string;
  checked_at: string | null;
  attempted_at: string;
  addresses: number;
  vlans: number;
  matched: number;
  differences: number;
  unseen: number;
  more: number;
  findings: string;
  error: string;
  /** JSON: differences this check could not judge (#256). */
  pending: string;
  /** JSON: what the plan calls hosts NerdPoll does not poll (#260). */
  hosts: string;
};

/** The documents a diagram links in NerdGram, or why they could not be read. */
type Linked = LinkedDocuments | { error: string };

/** The cable maps a connection uses for a diagram that links none; anything unreadable reads as none. */
export function parseCableMaps(text: string): string[] {
  try {
    const parsed = JSON.parse(text) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function parseJsonList<T>(text: string): T[] {
  try {
    const parsed = JSON.parse(text) as unknown;
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

/** What tags need of the devices sent: each one's stored row, and its name in the network JSON. */
type FactsInput = { rows: Parameters<typeof deviceTags>[1]; names: Map<number, string> };

/** The messages kept for a diagram; anything unreadable reads as none. */
function parseLintMessages(text: string): LintMessage[] {
  try {
    const parsed = JSON.parse(text) as unknown;
    return Array.isArray(parsed) ? (parsed as LintMessage[]).slice(0, LINT_KEEP) : [];
  } catch {
    return [];
  }
}

const sameDiagram = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The address links to NerdGram start with: the connection's own for links (#215), else the one NerdPoll sends to. */
const linkBase = (row: { base_url: string; link_url: string }) => row.link_url || row.base_url;

/** A connection's last sync when nothing failed: what was sent, and how many networks had nothing to send (#213). */
function sentSummary(results: readonly SyncResult[]): string {
  const skipped = (result: SyncResult) => result.message.startsWith("Skipped:");
  const networks = (count: number) => `${count} network${count === 1 ? "" : "s"}`;
  const own = results.filter((result) => !result.combined);
  const sent = own.filter((result) => !skipped(result)).length;
  const combined = results.find((result) => result.combined && !skipped(result));
  const parts = [...(sent > 0 || !combined ? [networks(sent)] : []), ...(combined ? [`the combined diagram ${combined.networkName}`] : [])];
  const left = own.length - sent;
  return `Sent ${parts.join(" and ")}.${left > 0 ? ` Skipped ${networks(left)} with nothing to draw.` : ""}`;
}

/** What went wrong, for a result: summed up without a stack or a path, and NerdGram's message without the error's name and code. */
/** How long a device's NerdGram facts are kept, how soon Refresh may ask again, and how many devices are kept (#131). */
const FACTS_KEEP_MS = 5 * 60_000;
const FACTS_REFRESH_MS = 15_000;
const FACTS_CACHE_MAX = 500;

const failure = (error: unknown): string => errorSummary(error).replace(/^NerdGramError(?: \([a-z_]*\))?: /, "");

/**
 * Apps NerdPoll feeds. NerdGram1337 is the first kind. Each consumer has its
 * own address and token, so one NerdPoll can feed more than one NerdGram.
 */
export class ConsumerStore {
  /** Told of each network a sync could not send, for webhooks (#42). */
  onSyncFailed?: (consumer: string, failed: SyncResult[], consumerId: number) => void;
  /** Each device's crypto, for the crypto and pq-ready tags (#127); set once the crypto store exists. */
  cryptoFacts?: CryptoFacts;
  /** What hosts nobody polls were accepted as (#238). Set once AI identification exists. */
  identified?: () => IdentifiedHosts | undefined;
  /** Told what a cabling or IP plan check changed (#256), for the change history. */
  onDifferences?: (changes: PlanChange[]) => void;
  /** Told of differences a cabling check found that the check before did not have (#129). */
  onCablingDiffers?: (consumer: string, network: { id: number; name: string } | null, map: string, found: CableFinding[]) => void;
  /** Told of differences a plan check found that the check before did not have (#130). */
  onPlanDiffers?: (consumer: string, network: { id: number; name: string } | null, plan: { path: string; name: string; url: string }, found: PlanFinding[]) => void;
  /** Told how each sync went, for the metrics (#50). */
  onSyncFinished?: (consumer: { id: number; created_at: string }, status: "ok" | "partial" | "failed") => void;

  constructor(
    private readonly db: Database,
    private readonly box: SecretBox,
    private readonly networks: NetworkStore,
    private readonly devices: DeviceStore,
  ) {}

  /** What NerdGram knew about a device, by connection and device (#131): kept 5 minutes. */
  private readonly facts = new Map<string, { at: number; stamp: string; facts: DeviceFacts }>();

  /** Pictures NerdGram drew, by diagram, format, and the text they were drawn from (#128). */
  private readonly pictures = new Map<string, { at: number; contentType: string; body: Buffer }>();

  private tokenContext(id: number): string {
    return `consumers:${id}:token`;
  }

  byId(id: number): ConsumerRow | undefined {
    return this.db.get<ConsumerRow>("SELECT * FROM consumers WHERE id = ?", [id]);
  }

  list(): ConsumerRow[] {
    return this.db.all<ConsumerRow>("SELECT * FROM consumers ORDER BY name COLLATE NOCASE");
  }

  toPublic(row: ConsumerRow): PublicConsumer {
    return {
      id: row.id,
      kind: row.kind,
      name: row.name,
      baseUrl: row.base_url,
      hasToken: row.token_enc !== null,
      enabled: row.enabled === 1,
      autoSync: row.auto_sync === 1,
      folder: row.folder,
      view: row.view,
      lastSyncAt: row.last_sync_at,
      lastSyncStatus: row.last_sync_status,
      lastSyncMessage: row.last_sync_message,
      combined: this.combinedOf(row),
      allNetworks: row.all_networks === 1,
      networkIds: row.all_networks === 1 ? [] : this.chosen(row),
      groupBy: row.group_by,
      direction: row.direction,
      includeDown: row.include_down === 1,
      allowHttp: row.allow_http === 1,
      linkUrl: row.link_url,
      baselineKeep: row.baseline_keep,
      tagFacts: parseTagFacts(row.tag_facts),
      cableCheck: row.cable_check === 1,
      cableMaps: parseCableMaps(row.cable_maps),
      planCheck: row.plan_check === 1,
      ipPlans: parseCableMaps(row.ip_plans),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  /** The chosen networks that still exist. */
  private chosen(row: ConsumerRow): number[] {
    return (JSON.parse(row.network_ids) as number[]).filter((id) => this.networks.byId(id) !== undefined);
  }

  /** Whether the connection sends a network's own diagram. */
  covers(row: ConsumerRow, networkId: number): boolean {
    return row.all_networks === 1 || (JSON.parse(row.network_ids) as number[]).includes(networkId);
  }

  /** How the connection's diagrams are laid out. */
  layout(row: ConsumerRow): DiagramLayout {
    return { view: row.view, groupBy: row.group_by, direction: row.direction, includeDown: row.include_down === 1 };
  }

  /** Check the networks and layout before they are saved. Returns the network_ids column. */
  private checked(input: ConsumerInput): string {
    if (!GROUP_BY_FOR_VIEW[input.view].includes(input.groupBy)) {
      httpFail(
        "invalid",
        input.view === "layered"
          ? "groupBy: The layered view tags site, VRF, and VLAN instead of grouping. Choose no grouping, or another view."
          : `groupBy: The ${input.view === "l2" ? "Layer 2" : "Layer 3"} view groups by ${GROUP_BY_FOR_VIEW[input.view].filter(Boolean).join(", ")}.`,
      );
    }
    if (input.allNetworks) return "[]";
    const ids = [...new Set(input.networkIds)];
    if (ids.length === 0) httpFail("invalid", "networkIds: Choose at least one network, or send every network.");
    for (const id of ids) if (!this.networks.byId(id)) httpFail("invalid", `networkIds: Network ${id} does not exist.`);
    return JSON.stringify(ids);
  }

  /** The combined diagram as stored, without networks deleted since; null for none. */
  combinedOf(row: ConsumerRow): Combined | null {
    if (!row.combined_name) return null;
    const ids = (JSON.parse(row.combined_network_ids) as number[]).filter((id) => this.networks.byId(id) !== undefined);
    return { name: row.combined_name, networkIds: ids };
  }

  /** Check a combined diagram before it is saved. Returns the columns to store. */
  private combinedColumns(input: ConsumerInput): [string, string] {
    if (!input.combined) return ["", "[]"];
    const ids = [...new Set(input.combined.networkIds)];
    if (ids.length < 2) httpFail("invalid", "combined: Choose at least two networks for a combined diagram.");
    for (const id of ids) if (!this.networks.byId(id)) httpFail("invalid", `combined: Network ${id} does not exist.`);
    const path = diagramPath(input.folder, input.combined.name);
    const clash = this.networks.list().find((network) => sameDiagram(diagramPath(input.folder, network.name), path));
    if (clash) httpFail("conflict", `combined: The network ${clash.name} has the same diagram, ${path}. Give the combined diagram another name.`);
    return [input.combined.name, JSON.stringify(ids)];
  }

  create(input: ConsumerInput): ConsumerRow {
    if (this.db.get("SELECT id FROM consumers WHERE name = ? COLLATE NOCASE", [input.name])) httpFail("conflict", "A NerdGram connection with that name already exists.");
    if (!input.token) httpFail("invalid", "token: Enter the NerdGram API token.");
    const networkIds = this.checked(input);
    const [combinedName, combinedIds] = this.combinedColumns(input);
    return this.db.transaction(() => {
      const now = nowIso();
      const { lastInsertRowid: id } = this.db.run(
        `INSERT INTO consumers (kind, name, base_url, enabled, auto_sync, folder, view, combined_name, combined_network_ids,
           all_networks, network_ids, group_by, direction, include_down, allow_http, baseline_keep, tag_facts, cable_check, cable_maps, plan_check, ip_plans, link_url, created_at, updated_at)
         VALUES ('nerdgram', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          input.name,
          input.baseUrl,
          input.enabled ? 1 : 0,
          input.autoSync ? 1 : 0,
          input.folder,
          input.view,
          combinedName,
          combinedIds,
          input.allNetworks ? 1 : 0,
          networkIds,
          input.groupBy,
          input.direction,
          input.includeDown ? 1 : 0,
          input.allowHttp ? 1 : 0,
          input.baselineKeep ?? 30,
          (input.tagFacts ?? DEFAULT_TAG_FACTS).join(","),
          input.cableCheck === false ? 0 : 1,
          JSON.stringify(input.cableMaps ?? []),
          input.planCheck === false ? 0 : 1,
          JSON.stringify(input.ipPlans ?? []),
          input.linkUrl ?? "",
          now,
          now,
        ],
      );
      this.db.run("UPDATE consumers SET token_enc = ? WHERE id = ?", [this.box.encrypt(input.token!, this.tokenContext(id)), id]);
      return this.byId(id)!;
    });
  }

  update(id: number, input: ConsumerInput): ConsumerRow {
    if (!this.byId(id)) httpFail("not_found", "NerdGram connection not found.");
    if (this.db.get("SELECT id FROM consumers WHERE name = ? COLLATE NOCASE AND id <> ?", [input.name, id])) {
      httpFail("conflict", "A NerdGram connection with that name already exists.");
    }
    const networkIds = this.checked(input);
    const [combinedName, combinedIds] = this.combinedColumns(input);
    this.db.run(
      `UPDATE consumers SET name = ?, base_url = ?, enabled = ?, auto_sync = ?, folder = ?, view = ?, combined_name = ?, combined_network_ids = ?,
         all_networks = ?, network_ids = ?, group_by = ?, direction = ?, include_down = ?, allow_http = ?, baseline_keep = ?, tag_facts = ?, cable_check = ?, cable_maps = ?, plan_check = ?, ip_plans = ?, link_url = ?, updated_at = ? WHERE id = ?`,
      [
        input.name,
        input.baseUrl,
        input.enabled ? 1 : 0,
        input.autoSync ? 1 : 0,
        input.folder,
        input.view,
        combinedName,
        combinedIds,
        input.allNetworks ? 1 : 0,
        networkIds,
        input.groupBy,
        input.direction,
        input.includeDown ? 1 : 0,
        input.allowHttp ? 1 : 0,
        input.baselineKeep ?? 30,
        (input.tagFacts ?? DEFAULT_TAG_FACTS).join(","),
        input.cableCheck === false ? 0 : 1,
        JSON.stringify(input.cableMaps ?? []),
        input.planCheck === false ? 0 : 1,
        JSON.stringify(input.ipPlans ?? []),
        input.linkUrl ?? "",
        nowIso(),
        id,
      ],
    );
    if (input.token) this.db.run("UPDATE consumers SET token_enc = ? WHERE id = ?", [this.box.encrypt(input.token, this.tokenContext(id)), id]);
    return this.byId(id)!;
  }

  delete(id: number): ConsumerRow {
    const row = this.byId(id) ?? httpFail("not_found", "NerdGram connection not found.");
    this.db.run("DELETE FROM consumers WHERE id = ?", [id]);
    return row;
  }

  private token(row: ConsumerRow): string {
    const token = this.box.decryptOptional(row.token_enc, this.tokenContext(row.id));
    if (!token) httpFail("invalid", "This connection has no API token.");
    return token;
  }

  async test(id: number): Promise<{ ok: boolean; message: string; scope?: string }> {
    const row = this.byId(id) ?? httpFail("not_found", "NerdGram connection not found.");
    try {
      const who = await whoami(row.base_url, this.token(row));
      const writable = who.scope === "read-write";
      return {
        ok: writable,
        scope: who.scope,
        message: writable
          ? `Connected as token "${who.name}" with read-write scope.`
          : `Connected as token "${who.name}", but its scope is read. NerdPoll needs a read-write token to write diagrams.`,
      };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  private diagramRow(consumerId: number, networkId: number | null): DiagramRow | undefined {
    return this.db.get<DiagramRow>("SELECT * FROM nerdgram_diagrams WHERE consumer_id = ? AND IFNULL(network_id, 0) = ?", [consumerId, networkId ?? 0]);
  }

  /**
   * Where NerdGram holds a diagram before this send: the recorded path once NerdGram
   * has taken it, else the path it would be sent to now.
   */
  private heldAt(record: DiagramRow | undefined, path: string): string {
    return record?.sent_at ? record.path : path;
  }

  /** Remember what happened to one diagram. path is where NerdGram holds it now. */
  private remember(consumerId: number, networkId: number | null, path: string, status: DiagramRow["status"], message: string, devices: number | null) {
    const now = nowIso();
    const record = this.diagramRow(consumerId, networkId);
    const sent = status === "ok" && devices !== null;
    if (record) {
      this.db.run("UPDATE nerdgram_diagrams SET path = ?, status = ?, message = ?, devices = ?, sent_at = ?, attempted_at = ? WHERE id = ?", [
        path,
        status,
        message.slice(0, 1000),
        devices ?? record.devices,
        sent ? now : record.sent_at,
        now,
        record.id,
      ]);
    } else {
      this.db.run(
        "INSERT INTO nerdgram_diagrams (consumer_id, network_id, path, devices, status, message, sent_at, attempted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        [consumerId, networkId, path, devices ?? 0, status, message.slice(0, 1000), sent ? now : null, now],
      );
    }
  }

  /**
   * Before a diagram is sent to a new path (its network, its combined name, or the
   * folder was renamed), move the one NerdGram holds, so the notes kept outside its
   * generated block, its history, and the links to it come along (#118).
   * Returns a note for the result, or an error that stops this send.
   */
  private async follow(row: ConsumerRow, token: string, record: DiagramRow | undefined, path: string): Promise<{ note: string } | { error: string }> {
    if (!record?.sent_at || record.path === path) return { note: "" };
    try {
      await renameDiagram(row.base_url, token, record.path, path);
      return { note: `Renamed ${record.path} to ${path} in NerdGram. ` };
    } catch (error) {
      if (error instanceof NerdGramError && error.status === 404) return { note: `${record.path} was no longer in NerdGram. ` };
      if (error instanceof NerdGramError && error.status === 409 && error.code === "collision") {
        return { note: `${path} was already in NerdGram, so ${record.path} was left as it was. ` };
      }
      return { error: `Could not rename ${record.path} to ${path} in NerdGram: ${failure(error)}` };
    }
  }

  /**
   * Click-through between diagrams (#118): a device that belongs to a network
   * this connection sends, other than the one being drawn, opens that network's
   * diagram. own: a combined diagram links its own devices too.
   * Only a diagram there is to open is linked (#212): one that goes in the same sync (going), at the path it
   * goes to, or one NerdGram holds, where it holds it. Any other link would be broken in NerdGram.
   */
  private links(row: ConsumerRow, drawing: number | null, going: ReadonlySet<number>): DiagramLinks {
    const owner = this.owners(row);
    const networkOf = new Map<number, number | null>();
    return {
      own: drawing === null,
      of: (deviceId) => {
        if (!networkOf.has(deviceId)) {
          networkOf.set(deviceId, this.db.get<{ network_id: number | null }>("SELECT network_id FROM devices WHERE id = ?", [deviceId])?.network_id ?? null);
        }
        const networkId = networkOf.get(deviceId);
        if (networkId === null || networkId === undefined || networkId === drawing || !this.covers(row, networkId)) return undefined;
        const network = this.networks.byId(networkId);
        if (!network) return undefined;
        const path = diagramPath(row.folder, network.name);
        if (owner.get(path.toLowerCase()) !== network.name) return undefined;
        if (going.has(networkId)) return path;
        const record = this.diagramRow(row.id, networkId);
        return record?.sent_at ? record.path : undefined;
      },
    };
  }

  /** Two networks whose names clean to one path would overwrite each other's diagram: the first by name owns it (#117). */
  private owners(row: ConsumerRow): Map<string, string> {
    const owner = new Map<string, string>();
    for (const network of this.networks.list()) {
      if (!this.covers(row, network.id)) continue;
      const key = diagramPath(row.folder, network.name).toLowerCase();
      if (!owner.has(key)) owner.set(key, network.name);
    }
    return owner;
  }

  /** Whether a network has a device to draw: a sync skips one that has none, or only stale ones it leaves out. */
  private draws(network: NetworkRow): boolean {
    return this.db.get("SELECT 1 FROM devices WHERE network_id = ? AND (? = 0 OR stale_since IS NULL) LIMIT 1", [network.id, network.omit_stale]) !== undefined;
  }

  /** The network JSON for one network's own diagram, as a sync sends it. going: the networks that sync sends. */
  private prepareNetwork(row: ConsumerRow, network: NetworkRow, going: ReadonlySet<number> = new Set()): Prepared {
    const all = this.devices.forNetwork(network.id);
    if (all.devices.length === 0) return { skip: "Skipped: no devices discovered yet." };
    // The network may leave its stale devices out of diagrams (#40).
    const { data, left } = network.omit_stale === 1 ? withoutStale(all) : { data: all, left: 0 };
    if (data.devices.length === 0) return { skip: "Skipped: every device is stale." };
    const names = new Map<number, string>();
    return { document: buildNetworkJson(data, this.links(row, network.id, going), names, this.identified?.()), devices: data.devices.length, left, facts: { rows: data.devices, names }, data };
  }

  /** The network JSON for the combined diagram. A stale device is left out when its own network leaves stale devices out. */
  private prepareCombined(row: ConsumerRow, combined: Combined, going: ReadonlySet<number> = new Set()): Prepared & { from?: number } {
    if (combined.networkIds.length === 0) return { skip: "Skipped: none of its networks exist any more." };
    const all = this.devices.forNetworks(combined.networkIds);
    if (all.devices.length === 0) return { skip: "Skipped: no devices discovered yet." };
    const omitting = new Set(this.networks.list().filter((network) => network.omit_stale === 1).map((network) => network.id));
    const { data, left } = withoutStale(all, (device) => device.stale_since !== null && device.network_id !== null && omitting.has(device.network_id));
    if (data.devices.length === 0) return { skip: "Skipped: every device is stale." };
    const from = new Set(data.devices.map((device) => device.network_id)).size;
    const names = new Map<number, string>();
    return { document: buildNetworkJson(data, this.links(row, null, going), names, this.identified?.()), devices: data.devices.length, left, from, facts: { rows: data.devices, names }, data };
  }

  /** The networks whose diagrams go in one sync. */
  private going(networks: readonly NetworkRow[]): Set<number> {
    return new Set(networks.filter((network) => this.draws(network)).map((network) => network.id));
  }

  /**
   * Exactly the network JSON a sync would send for one network, or for the
   * combined diagram, with its file name (#118). Nothing is sent.
   */
  preview(id: number, target: { networkId: number } | { combined: true }): { filename: string; document: NetworkJson } {
    const row = this.byId(id) ?? httpFail("not_found", "NerdGram connection not found.");
    let path: string;
    let prepared: Prepared;
    // As Sync now sends it: with every network of the connection.
    const going = this.going(this.networks.list().filter((network) => this.covers(row, network.id)));
    if ("combined" in target) {
      const combined = this.combinedOf(row) ?? httpFail("not_found", "This connection has no combined diagram.");
      path = diagramPath(row.folder, combined.name);
      prepared = this.prepareCombined(row, combined, going);
    } else {
      const network = this.networks.byId(target.networkId) ?? httpFail("not_found", "Network not found.");
      if (!this.covers(row, network.id)) httpFail("invalid", `networkId: This connection does not send ${network.name}. Edit it to add the network.`);
      path = diagramPath(row.folder, network.name);
      prepared = this.prepareNetwork(row, network, going);
    }
    if ("skip" in prepared) httpFail("conflict", `Nothing to send: ${prepared.skip.replace(/^Skipped: /, "")}`);
    return { filename: `${fileStem(path.split("/").pop()!.replace(/\.mmd$/, ""), "network")}.network.json`, document: prepared.document };
  }

  /** Every diagram NerdPoll has sent, or tried to, by connection, then network name; a combined diagram after its connection's networks. */
  diagrams(): PublicDiagram[] {
    const rows = this.db.all<DiagramRow & { consumer_name: string; base_url: string; link_url: string; network_name: string | null; combined_name: string }>(
      `SELECT d.*, c.name AS consumer_name, c.base_url, c.link_url, c.combined_name, n.name AS network_name
         FROM nerdgram_diagrams d JOIN consumers c ON c.id = d.consumer_id LEFT JOIN networks n ON n.id = d.network_id
        ORDER BY c.name COLLATE NOCASE, d.network_id IS NULL, n.name COLLATE NOCASE`,
    );
    return rows.map((row) => ({
      id: row.id,
      consumerId: row.consumer_id,
      consumerName: row.consumer_name,
      networkId: row.network_id,
      networkName: row.network_name ?? (row.combined_name || "Combined diagram"),
      combined: row.network_id === null,
      path: row.path,
      url: row.sent_at ? diagramUrl(linkBase(row), row.path) : null,
      devices: row.devices,
      status: row.status,
      message: row.message,
      sentAt: row.sent_at,
      attemptedAt: row.attempted_at,
      baseline: (() => {
        const last = this.db.get<BaselineRow>("SELECT * FROM nerdgram_baselines WHERE diagram_id = ? ORDER BY id DESC LIMIT 1", [row.id]);
        return last ? { name: last.name, createdAt: last.created_at } : null;
      })(),
      lint:
        row.linted_at === null
          ? null
          : { errors: row.lint_errors ?? 0, warnings: row.lint_warnings ?? 0, messages: parseLintMessages(row.lint_messages), checkedAt: row.linted_at },
    }));
  }

  /**
   * A diagram as NerdGram draws it now, as SVG or PNG (#128), fetched with its connection's token.
   * Kept for 10 minutes per text NerdGram last wrote, so showing it again costs no render. The
   * picture is not trusted: the route serves it sandboxed, and the page shows it only as an image.
   */
  async picture(diagramId: number, format: PictureFormat): Promise<{ contentType: string; body: Buffer; filename: string }> {
    const record = this.db.get<DiagramRow>("SELECT * FROM nerdgram_diagrams WHERE id = ?", [diagramId]) ?? httpFail("not_found", "Diagram not found.");
    const row = this.byId(record.consumer_id) ?? httpFail("not_found", "NerdGram connection not found.");
    if (!record.sent_at) httpFail("conflict", "NerdGram does not have this diagram yet. Sync it first.");
    const filename = `${fileStem(record.path.split("/").pop()!.replace(/\.mmd$/, ""), "diagram")}.${format}`;
    const key = `${record.id}:${format}:${record.path}:${record.mermaid_hash ?? record.sent_at}`;
    const now = Date.now();
    for (const [stored, entry] of this.pictures) if (now - entry.at > PICTURE_TTL_MS) this.pictures.delete(stored);
    const kept = this.pictures.get(key);
    if (kept) return { contentType: kept.contentType, body: kept.body, filename };
    const token = this.token(row);
    let drawn: { contentType: string; body: Buffer };
    try {
      drawn = await renderDiagram(row.base_url, token, record.path, format);
    } catch (error) {
      if (error instanceof NerdGramError && error.status === 429) {
        const wait = error.retryAfter || 60;
        httpFail("rate_limited", `NerdGram is busy; try again in ${wait} second${wait === 1 ? "" : "s"}.`, { retryAfter: wait });
      }
      if (error instanceof NerdGramError && error.status === 404) httpFail("not_found", `NerdGram no longer has ${record.path}. Sync it again, or look for it in NerdGram.`);
      httpFail("upstream", failure(error));
    }
    // NerdGram leaves the page out of an SVG, and its light lines cannot be read without it (#211).
    if (format === "svg") drawn = { ...drawn, body: Buffer.from(withPage(drawn.body.toString("utf8")), "utf8") };
    for (const stored of this.pictures.keys()) if (stored.startsWith(`${record.id}:${format}:`)) this.pictures.delete(stored);
    if (this.pictures.size >= PICTURE_CACHE) this.pictures.delete(this.pictures.keys().next().value!);
    if (drawn.body.length <= 4 * 1024 * 1024) this.pictures.set(key, { at: now, ...drawn });
    return { ...drawn, filename };
  }

  /**
   * Send one network, or every network the connection sends, then its combined
   * diagram when it has one that includes the network (or every network was sent).
   * After a scan (fromScan), a network the connection does not send is skipped
   * quietly, and only the combined diagram goes; sent by hand, it is refused.
   */
  async sync(id: number, networkId?: number, fromScan = false, scanId: number | null = null): Promise<SyncResult[]> {
    const row = this.byId(id) ?? httpFail("not_found", "NerdGram connection not found.");
    if (!row.enabled) httpFail("conflict", "This NerdGram connection is turned off.");
    const token = this.token(row);
    const covered = this.networks.list().filter((network) => this.covers(row, network.id));
    let networks = covered;
    if (networkId !== undefined) {
      const network = this.networks.byId(networkId) ?? httpFail("not_found", "Network not found.");
      if (this.covers(row, network.id)) networks = [network];
      else if (fromScan) networks = [];
      else httpFail("invalid", `networkId: This connection does not send ${network.name}. Edit it to add the network.`);
    }
    const combined = this.combinedOf(row);
    const withCombined = combined !== null && (networkId === undefined || combined.networkIds.includes(networkId));
    if (networks.length === 0 && !withCombined && !fromScan) httpFail("invalid", "This connection has no network to send. Edit it and choose one.");
    const owner = this.owners(row);
    const going = this.going(networks);
    // Every diagram is sent before any is checked, so a link between two of them is there to be found (#212).
    const sends: Sent[] = [];
    for (const network of networks) {
      const path = diagramPath(row.folder, network.name);
      const first = owner.get(path.toLowerCase());
      const sent = await this.send(row, token, network.id, network.name, path, scanId, () =>
        first !== undefined && first !== network.name ? { error: `The network ${first} has the same diagram, ${path}. Rename one of them.` } : this.prepareNetwork(row, network, going),
      );
      sends.push(sent);
    }
    if (withCombined) sends.push(await this.sendCombined(row, token, combined, scanId, going));
    const results: SyncResult[] = [];
    for (const sent of sends) results.push(sent.check ? await sent.check() : sent.result);
    if (results.length === 0) return results;
    const failed = results.filter((result) => !result.ok);
    const status = failed.length === 0 ? "ok" : failed.length === results.length ? "failed" : "partial";
    const message =
      failed.length === 0
        ? sentSummary(results)
        : failed.map((result) => `${result.networkName}: ${result.message}`).join(" ");
    this.db.run("UPDATE consumers SET last_sync_at = ?, last_sync_status = ?, last_sync_message = ? WHERE id = ?", [
      nowIso(),
      status,
      message.slice(0, 1000),
      id,
    ]);
    try {
      this.onSyncFinished?.(row, status);
    } catch (error) {
      logger.warn("sync not counted", { error: errorSummary(error) });
    }
    if (failed.length > 0) {
      try {
        this.onSyncFailed?.(row.name, failed, row.id);
      } catch (error) {
        logger.warn("webhook events not queued", { error: errorSummary(error) });
      }
    }
    return results;
  }

  /**
   * The combined diagram: the chosen networks' devices as one network, so a
   * device is drawn once and links between the networks end on real devices.
   */
  private async sendCombined(row: ConsumerRow, token: string, combined: Combined, scanId: number | null, going: ReadonlySet<number>): Promise<Sent> {
    const path = diagramPath(row.folder, combined.name);
    const clash = this.networks.list().find((network) => sameDiagram(diagramPath(row.folder, network.name), path));
    let from = 0;
    const sent = await this.send(row, token, null, combined.name, path, scanId, () => {
      if (clash) return { error: `The network ${clash.name} has the same diagram, so the combined diagram was not sent. Give it another name.` };
      const prepared = this.prepareCombined(row, combined, going);
      from = prepared.from ?? 0;
      return prepared;
    }, () => ` from ${from} network${from === 1 ? "" : "s"}`);
    const { check } = sent;
    return { result: { ...sent.result, combined: true }, ...(check ? { check: async () => ({ ...(await check()), combined: true }) } : {}) };
  }

  /**
   * Send one diagram: prepare it, move the one NerdGram holds when its path
   * changed, send it, tag it, name its baseline, and remember what happened. What it
   * returns to check compares it in NerdGram, once the sync has sent every diagram.
   */
  private async send(
    row: ConsumerRow,
    token: string,
    networkId: number | null,
    name: string,
    path: string,
    scanId: number | null,
    prepare: () => Prepared | { error: string },
    from: () => string = () => "",
  ): Promise<Sent> {
    const record = this.diagramRow(row.id, networkId);
    const outcome = (ok: boolean, message: string, url?: string): SyncResult => ({ networkId, networkName: name, path, ok, message, ...(url ? { url } : {}) });
    const result = (ok: boolean, message: string, url?: string): Sent => ({ result: outcome(ok, message, url) });
    /** The diagram NerdGram already holds, when nothing new was sent. */
    const held = () => (record?.sent_at ? diagramUrl(linkBase(row), record.path) : undefined);
    const prepared = prepare();
    if ("error" in prepared) {
      this.remember(row.id, networkId, this.heldAt(record, path), "failed", prepared.error, null);
      return result(false, prepared.error);
    }
    if ("skip" in prepared) {
      this.remember(row.id, networkId, this.heldAt(record, path), "skipped", prepared.skip, null);
      return result(true, prepared.skip, held());
    }
    const moved = await this.follow(row, token, record, path);
    if ("error" in moved) {
      this.remember(row.id, networkId, this.heldAt(record, path), "failed", moved.error, null);
      return result(false, moved.error);
    }
    let written: { mermaid: string | null };
    try {
      written = await upsertNetworkDiagram(row.base_url, token, path, this.layout(row), prepared.document);
    } catch (error) {
      const message = `${moved.note}${failure(error)}`;
      // A rename that went through moved the diagram, even when the send then failed.
      this.remember(row.id, networkId, moved.note.startsWith("Renamed") ? path : this.heldAt(record, path), "failed", message, null);
      return result(false, message);
    }
    const count = `${prepared.devices} device${prepared.devices === 1 ? "" : "s"}`;
    const sent = `${moved.note}Sent ${count}${from()}.${prepared.left > 0 ? ` Left out ${prepared.left} stale.` : ""}`;
    this.remember(row.id, networkId, path, "ok", sent, prepared.devices);
    const diagram = this.diagramRow(row.id, networkId)!;
    const tagged = await this.tag(row, token, diagram, path, prepared.facts);
    // NerdPoll's own tags are left out: they alone never make a diagram changed (#127).
    const hash = written.mermaid === null ? null : createHash("sha256").update(withoutOwnTags(written.mermaid)).digest("hex");
    const named = await this.baseline(row, token, diagram, path, hash, scanId, count);
    const keep = (message: string) => this.db.run("UPDATE nerdgram_diagrams SET message = ? WHERE id = ?", [message.slice(0, 1000), diagram.id]);
    const done = `${sent}${tagged.note}${named.note}`;
    keep(done);
    const so = {
      ...outcome(true, done, diagramUrl(linkBase(row), path)),
      ...(named.baseline ? { baseline: named.baseline } : {}),
      ...(tagged.tags ? { tags: tagged.tags } : {}),
    };
    return { result: so, check: () => this.check(row, token, diagram, networkId === null ? null : { id: networkId, name }, prepared, tagged.linked, so, keep) };
  }

  /** The three checks of a diagram just sent: NerdGram's own, its cabling, and its IP plans. Adds what they found to the result. */
  private async check(
    row: ConsumerRow,
    token: string,
    diagram: DiagramRow,
    where: { id: number; name: string } | null,
    prepared: { data: NetworkData; facts: FactsInput },
    known: LinkedDocuments | undefined,
    so: SyncResult,
    keep: (message: string) => void,
  ): Promise<SyncResult> {
    const { path } = so;
    const checked = await this.lint(row, token, diagram, path);
    // Both checks use the documents the diagram links: read once, from the tags just read when there were.
    const linked = known ?? (row.cable_check === 1 || row.plan_check === 1 ? await this.linkedDocuments(row, token, path) : undefined);
    const cabled = await this.cabling(row, token, diagram, path, prepared, where, linked);
    const planned = await this.planCheck(row, token, diagram, path, prepared, where, linked);
    const message = `${so.message}${checked.note}${cabled.note}${planned.note}`;
    keep(message);
    return {
      ...so,
      message,
      ...(checked.lint ? { lint: checked.lint } : {}),
      ...(cabled.cabling ? { cabling: cabled.cabling } : {}),
      ...(planned.plans ? { plans: planned.plans } : {}),
    };
  }

  /** The cable maps and IP and VLAN plans a diagram links in NerdGram. A NerdGram without the tags route links none. */
  private async linkedDocuments(row: ConsumerRow, token: string, path: string): Promise<Linked> {
    try {
      const { cableMaps, ipPlans } = await readTags(row.base_url, token, path);
      return { cableMaps, ipPlans };
    } catch (error) {
      if (error instanceof NerdGramError && error.status === 404) return { cableMaps: [], ipPlans: [] };
      return { error: failure(error) };
    }
  }

  /**
   * Compare the cable maps a diagram links in NerdGram, or the connection's own maps when it links
   * none, with the CDP and LLDP neighbors of the diagram's devices (#129). NerdGram reads the text
   * NerdPoll writes and saves none of it. Keeps the last check per map; a failure keeps the one
   * before and leaves the send a success. Differences the check before did not have are told.
   */
  private async cabling(
    row: ConsumerRow,
    token: string,
    diagram: DiagramRow,
    path: string,
    prepared: { data: NetworkData; facts: FactsInput },
    network: { id: number; name: string } | null,
    linked?: Linked,
  ): Promise<{ note: string; cabling?: CablingCounts }> {
    if (row.cable_check !== 1) return { note: "" };
    // A NerdGram without the tags route links no map: the connection's own maps are still checked.
    const docs = linked ?? (await this.linkedDocuments(row, token, path));
    if ("error" in docs) return { note: ` Could not check cabling: ${docs.error}` };
    let maps = docs.cableMaps;
    if (maps.length === 0) maps = parseCableMaps(row.cable_maps);
    // A map the diagram no longer uses keeps no result.
    const kept = this.db.all<{ id: number; map_path: string }>("SELECT id, map_path FROM nerdgram_cable_checks WHERE diagram_id = ?", [diagram.id]);
    for (const old of kept) if (!maps.includes(old.map_path)) this.db.run("DELETE FROM nerdgram_cable_checks WHERE id = ?", [old.id]);
    if (maps.length === 0) return { note: "" };

    const devices = prepared.data.devices.map((device) => ({ id: device.id, name: prepared.facts.names.get(device.id) ?? (device.sys_name || device.hostname) }));
    const outputs = neighborOutputs(devices, prepared.data.neighbors);
    const totals: CablingCounts = { maps: 0, neighbors: 0, matched: 0, differences: 0, unseen: 0, leftOut: outputs.leftOut };
    const failures: string[] = [];
    const checked: string[] = [];
    const now = nowIso();
    const record = (map: string, fields: Partial<Omit<CableCheckRow, "id" | "diagram_id" | "map_path">>) => {
      const existing = this.db.get<CableCheckRow>("SELECT * FROM nerdgram_cable_checks WHERE diagram_id = ? AND map_path = ?", [diagram.id, map]);
      const merged = { ...existing, attempted_at: now, ...fields };
      const columns = ["checked_at", "attempted_at", "neighbors", "matched", "differences", "unseen", "left_out", "more", "findings", "notes", "error", "pending"] as const;
      const values = columns.map((column) => (merged as Record<string, unknown>)[column] ?? (column === "findings" || column === "notes" || column === "pending" ? "[]" : column === "error" ? "" : column === "checked_at" ? null : 0));
      if (existing) this.db.run(`UPDATE nerdgram_cable_checks SET ${columns.map((column) => `${column} = ?`).join(", ")} WHERE id = ?`, [...(values as (string | number | null)[]), existing.id]);
      else this.db.run(`INSERT INTO nerdgram_cable_checks (diagram_id, map_path, ${columns.join(", ")}) VALUES (?, ?, ${columns.map(() => "?").join(", ")})`, [diagram.id, map, ...(values as (string | number | null)[])]);
      return existing;
    };
    if (outputs.sent === 0) {
      const why = "No device in this diagram has a CDP or LLDP neighbor with both ports named.";
      for (const map of maps) record(map, { error: why, left_out: outputs.leftOut });
      return { note: ` Could not check cabling: ${why}` };
    }
    for (const map of maps) {
      const answers: { protocol: CableProtocol; check: NeighborCheck }[] = [];
      try {
        for (const protocol of ["cdp", "lldp"] as const) {
          for (const chunk of outputs[protocol]) answers.push({ protocol, check: await checkNeighbors(row.base_url, token, map, chunk.text) });
        }
      } catch (error) {
        const why = failure(error);
        record(map, { error: why });
        failures.push(` Could not check cabling against ${map}: ${why}`);
        continue;
      }
      const merged = mergeChecks(answers, outputs.seen, devices, prepared.data.interfaces);
      const before = this.db.get<CableCheckRow>("SELECT * FROM nerdgram_cable_checks WHERE diagram_id = ? AND map_path = ?", [diagram.id, map]);
      const known = new Set(parseJsonList<CableFinding>(before?.findings ?? "[]").map(findingKey));
      const fresh = merged.findings.filter((finding) => isDifference(finding.kind) && !known.has(findingKey(finding)));
      const drawn = new Set(devices.map((device) => device.id));
      const blind = blindPlaces(merged.findings);
      const settled = settleDifferences(this.db, {
        check: "cabling",
        path: map,
        before,
        now: cableDifferences(merged.findings),
        more: merged.more,
        // No neighbor is seen on its port now, or its device is left out of the diagram: that says nothing of the cable.
        unseen: (item) => (item.deviceId !== null && !drawn.has(item.deviceId)) || (item.places ?? []).some((place) => blind.has(place)),
        read: (findings) => cableDifferences(parseJsonList<CableFinding>(findings)),
        networkId: network?.id ?? null,
      });
      record(map, {
        checked_at: now,
        neighbors: merged.neighbors,
        matched: merged.matched,
        differences: merged.differences,
        unseen: merged.unseen,
        left_out: outputs.leftOut,
        more: merged.more,
        findings: JSON.stringify(merged.findings),
        notes: JSON.stringify(merged.notes),
        error: "",
        pending: JSON.stringify(settled.pending),
      });
      this.tellHistory(settled.changes);
      totals.maps += 1;
      checked.push(map);
      totals.neighbors += merged.neighbors;
      totals.matched += merged.matched;
      totals.differences += merged.differences;
      totals.unseen += merged.unseen;
      if (fresh.length > 0) {
        try {
          this.onCablingDiffers?.(row.name, network, map, fresh);
        } catch (error) {
          logger.warn("webhook events not queued", { error: errorSummary(error) });
        }
      }
    }
    let note = "";
    if (totals.maps > 0) {
      const against = checked.length === 1 ? checked[0]! : `${checked.length} cable maps`;
      note = ` Cabling against ${against}: ${cablingSummary(totals)}.`;
      if (outputs.leftOut > 0) note += ` Left out ${outputs.leftOut} neighbor${outputs.leftOut === 1 ? "" : "s"} without a port or a name.`;
    }
    return { note: `${note}${failures.join("")}`, ...(totals.maps > 0 ? { cabling: totals } : {}) };
  }

  /**
   * Check cabling now (#129): every diagram of a connection that NerdGram holds, against its cable maps,
   * from the neighbors stored now. Nothing is sent but the neighbor text.
   */
  async checkCabling(id: number): Promise<CablingResult[]> {
    const row = this.byId(id) ?? httpFail("not_found", "NerdGram connection not found.");
    if (!row.enabled) httpFail("conflict", "This NerdGram connection is turned off.");
    if (row.cable_check !== 1) httpFail("conflict", "Check cabling is turned off for this connection. Edit it to turn it on.");
    const token = this.token(row);
    const diagrams = this.db.all<DiagramRow>("SELECT * FROM nerdgram_diagrams WHERE consumer_id = ? AND sent_at IS NOT NULL ORDER BY network_id IS NULL, id", [row.id]);
    if (diagrams.length === 0) httpFail("conflict", "NerdGram has no diagram from this connection yet. Sync it first.");
    const results: CablingResult[] = [];
    for (const diagram of diagrams) {
      const network = diagram.network_id === null ? null : this.networks.byId(diagram.network_id);
      const combined = diagram.network_id === null ? this.combinedOf(row) : null;
      const name = network?.name ?? combined?.name ?? (row.combined_name || "Combined diagram");
      const base = { diagramId: diagram.id, networkName: name, path: diagram.path };
      const prepared = network ? this.prepareNetwork(row, network) : combined ? this.prepareCombined(row, combined) : { skip: "Skipped: the combined diagram is no longer sent." };
      if ("skip" in prepared) {
        results.push({ ...base, ok: true, message: prepared.skip });
        continue;
      }
      const cabled = await this.cabling(row, token, diagram, diagram.path, prepared, network ? { id: network.id, name: network.name } : null);
      const message = cabled.note.trim() || "No cable map: the diagram links none in NerdGram, and the connection names none.";
      results.push({ ...base, ok: !/Could not check cabling/.test(cabled.note), message, ...(cabled.cabling ? { cabling: cabled.cabling } : {}) });
    }
    return results;
  }

  /**
   * The last cabling checks (#129): every one, or, with deviceId, those of diagrams that draw the
   * device's network, with only the findings about that device. Names no address or token.
   */
  cablingChecks(deviceId?: number): PublicCableCheck[] {
    let networkId: number | null | undefined;
    if (deviceId !== undefined) {
      const device = this.db.get<{ network_id: number | null }>("SELECT network_id FROM devices WHERE id = ?", [deviceId]) ?? httpFail("not_found", "Device not found.");
      networkId = device.network_id;
    }
    const rows = this.db.all<CableCheckRow & { consumer_id: number; network_id: number | null; path: string; consumer_name: string; combined_name: string; combined_network_ids: string; network_name: string | null }>(
      `SELECT k.*, d.consumer_id, d.network_id, d.path, c.name AS consumer_name, c.combined_name, c.combined_network_ids, n.name AS network_name
         FROM nerdgram_cable_checks k JOIN nerdgram_diagrams d ON d.id = k.diagram_id JOIN consumers c ON c.id = d.consumer_id
         LEFT JOIN networks n ON n.id = d.network_id
        ORDER BY c.name COLLATE NOCASE, d.network_id IS NULL, n.name COLLATE NOCASE, k.map_path`,
    );
    const out: PublicCableCheck[] = [];
    for (const item of rows) {
      if (deviceId !== undefined) {
        if (networkId === null || networkId === undefined) continue;
        const draws = item.network_id === null ? parseJsonList<number>(item.combined_network_ids).includes(networkId) : item.network_id === networkId;
        if (!draws) continue;
      }
      const findings = parseJsonList<CableFinding>(item.findings);
      out.push({
        id: item.id,
        diagramId: item.diagram_id,
        consumerId: item.consumer_id,
        consumerName: item.consumer_name,
        networkId: item.network_id,
        networkName: item.network_name ?? (item.combined_name || "Combined diagram"),
        combined: item.network_id === null,
        diagramPath: item.path,
        mapPath: item.map_path,
        checkedAt: item.checked_at,
        attemptedAt: item.attempted_at,
        neighbors: item.neighbors,
        matched: item.matched,
        differences: item.differences,
        unseen: item.unseen,
        leftOut: item.left_out,
        more: item.more,
        findings: deviceId === undefined ? findings : findings.filter((finding) => finding.deviceId === deviceId),
        notes: parseJsonList<string>(item.notes),
        error: item.error,
      });
    }
    return out;
  }

  /**
   * Compare the IP and VLAN plans a diagram links in NerdGram, or the connection's own plans when it
   * links none, with the addresses, VRFs, VLANs, and hosts NerdPoll found in the diagram's devices
   * (#130). NerdPoll only reads each plan; the comparison is its own and nothing is written to
   * NerdGram. Keeps the last check per plan; a failure keeps the one before and leaves the send a
   * success. Differences the check before did not have are told.
   */
  private async planCheck(
    row: ConsumerRow,
    token: string,
    diagram: DiagramRow,
    path: string,
    prepared: { data: NetworkData; facts: FactsInput },
    network: { id: number; name: string } | null,
    linked?: Linked,
  ): Promise<{ note: string; plans?: PlanTotals }> {
    if (row.plan_check !== 1) return { note: "" };
    const docs = linked ?? (await this.linkedDocuments(row, token, path));
    if ("error" in docs) return { note: ` Could not check IP plans: ${docs.error}` };
    let plans = docs.ipPlans;
    if (plans.length === 0) plans = parseCableMaps(row.ip_plans);
    // A plan the diagram no longer uses keeps no result.
    const kept = this.db.all<{ id: number; plan_path: string }>("SELECT id, plan_path FROM nerdgram_plan_checks WHERE diagram_id = ?", [diagram.id]);
    for (const old of kept) if (!plans.includes(old.plan_path)) this.db.run("DELETE FROM nerdgram_plan_checks WHERE id = ?", [old.id]);
    if (plans.length === 0) return { note: "" };

    const facts = this.planFacts(prepared);
    const totals: PlanTotals = { plans: 0, addresses: 0, vlans: 0, matched: 0, differences: 0, unseen: 0 };
    const failures: string[] = [];
    const notes: string[] = [];
    const now = nowIso();
    const record = (plan: string, fields: Partial<Omit<PlanCheckRow, "id" | "diagram_id" | "plan_path">>) => {
      const existing = this.db.get<PlanCheckRow>("SELECT * FROM nerdgram_plan_checks WHERE diagram_id = ? AND plan_path = ?", [diagram.id, plan]);
      const merged = { ...existing, attempted_at: now, ...fields };
      const columns = ["plan_name", "checked_at", "attempted_at", "addresses", "vlans", "matched", "differences", "unseen", "more", "findings", "error", "pending", "hosts"] as const;
      const values = columns.map(
        (column) => (merged as Record<string, unknown>)[column] ?? (column === "findings" || column === "pending" || column === "hosts" ? "[]" : column === "error" || column === "plan_name" ? "" : column === "checked_at" ? null : 0),
      ) as (string | number | null)[];
      if (existing) this.db.run(`UPDATE nerdgram_plan_checks SET ${columns.map((column) => `${column} = ?`).join(", ")} WHERE id = ?`, [...values, existing.id]);
      else this.db.run(`INSERT INTO nerdgram_plan_checks (diagram_id, plan_path, ${columns.join(", ")}) VALUES (?, ?, ${columns.map(() => "?").join(", ")})`, [diagram.id, plan, ...values]);
      return existing;
    };
    for (const plan of plans) {
      let compared: ReturnType<typeof comparePlan>;
      let name: string;
      let hosts: PlannedHost[];
      try {
        const document = await readIpPlan(row.base_url, token, plan);
        name = document.name;
        hosts = plannedHosts(this.db, document, network ? [network.id] : parseJsonList<number>(row.combined_network_ids));
        compared = comparePlan(document, facts);
      } catch (error) {
        const why = failure(error);
        record(plan, { error: why });
        failures.push(` Could not check IP plan ${plan}: ${why}`);
        continue;
      }
      const before = this.db.get<PlanCheckRow>("SELECT * FROM nerdgram_plan_checks WHERE diagram_id = ? AND plan_path = ?", [diagram.id, plan]);
      const known = new Set(parseJsonList<PlanFinding>(before?.findings ?? "[]").map(planFindingKey));
      const fresh = compared.findings.filter((finding) => finding.kind !== "unseen" && !known.has(planFindingKey(finding)));
      const drawn = new Set(facts.devices.map((device) => device.id));
      const settled = settleDifferences(this.db, {
        check: "ipplan",
        path: plan,
        before,
        now: planDifferences(compared.findings),
        more: compared.more,
        unseen: (item) => item.deviceId !== null && !drawn.has(item.deviceId),
        read: (findings) => planDifferences(parseJsonList<PlanFinding>(findings)),
        networkId: network?.id ?? null,
      });
      record(plan, {
        plan_name: name,
        checked_at: now,
        addresses: compared.addresses,
        vlans: compared.vlans,
        matched: compared.matched,
        differences: compared.differences,
        unseen: compared.unseen,
        more: compared.more,
        findings: JSON.stringify(compared.findings),
        error: "",
        pending: JSON.stringify(settled.pending),
        hosts: JSON.stringify(hosts),
      });
      this.tellHistory(settled.changes);
      totals.plans += 1;
      notes.push(` IP plan ${plan}: ${planSummary(compared)}.`);
      totals.addresses = compared.addresses;
      totals.vlans = compared.vlans;
      totals.matched += compared.matched;
      totals.differences += compared.differences;
      totals.unseen += compared.unseen;
      if (fresh.length > 0) {
        try {
          this.onPlanDiffers?.(row.name, network, { path: plan, name, url: ipPlanUrl(linkBase(row), plan) }, fresh);
        } catch (error) {
          logger.warn("webhook events not queued", { error: errorSummary(error) });
        }
      }
    }
    return { note: `${notes.join("")}${failures.join("")}`, ...(totals.plans > 0 ? { plans: totals } : {}) };
  }

  /** A problem with the history never fails a check. */
  private tellHistory(changes: PlanChange[]): void {
    if (changes.length === 0) return;
    try {
      this.onDifferences?.(changes);
    } catch (error) {
      logger.warn("change history not recorded", { error: errorSummary(error) });
    }
  }

  /** What a plan is compared with: the diagram's devices, their interface addresses and VLANs, and the hosts seen at their edge. */
  private planFacts(prepared: { data: NetworkData; facts: FactsInput }): PlanFacts {
    const { data } = prepared;
    const addresses = (text: string): { address: string; prefix: number }[] => {
      const list = parseJsonList<{ address?: unknown; prefix?: unknown }>(text || "[]");
      return list.flatMap((item) => (typeof item.address === "string" && typeof item.prefix === "number" ? [{ address: item.address, prefix: item.prefix }] : []));
    };
    return {
      devices: data.devices.map((device) => ({ id: device.id, name: prepared.facts.names.get(device.id) ?? (device.sys_name || device.hostname || device.management_ip) })),
      interfaces: data.interfaces.map((item) => ({ deviceId: item.device_id, name: item.name, vrf: item.vrf ?? "", addresses: [...addresses(item.ipv4), ...addresses(item.ipv6)] })),
      vlans: (data.vlans ?? []).map((vlan) => ({ deviceId: vlan.device_id, id: vlan.vlan_id, name: vlan.name ?? "" })),
      endpoints: this.devices.endpointsOf(data.devices.map((device) => device.id)).map((item) => ({ deviceId: item.deviceId, interface: item.interface, mac: item.mac, ips: item.ips })),
    };
  }

  /**
   * Check IP plans now (#130): every diagram of a connection that NerdGram holds, against its plans,
   * from what NerdPoll holds now. Nothing is sent to NerdGram; each plan is only read.
   */
  async checkPlans(id: number): Promise<PlanCheckResult[]> {
    const row = this.byId(id) ?? httpFail("not_found", "NerdGram connection not found.");
    if (!row.enabled) httpFail("conflict", "This NerdGram connection is turned off.");
    if (row.plan_check !== 1) httpFail("conflict", "Check IP plans is turned off for this connection. Edit it to turn it on.");
    const token = this.token(row);
    const diagrams = this.db.all<DiagramRow>("SELECT * FROM nerdgram_diagrams WHERE consumer_id = ? AND sent_at IS NOT NULL ORDER BY network_id IS NULL, id", [row.id]);
    if (diagrams.length === 0) httpFail("conflict", "NerdGram has no diagram from this connection yet. Sync it first.");
    const results: PlanCheckResult[] = [];
    for (const diagram of diagrams) {
      const network = diagram.network_id === null ? null : this.networks.byId(diagram.network_id);
      const combined = diagram.network_id === null ? this.combinedOf(row) : null;
      const name = network?.name ?? combined?.name ?? (row.combined_name || "Combined diagram");
      const base = { diagramId: diagram.id, networkName: name, path: diagram.path };
      const prepared = network ? this.prepareNetwork(row, network) : combined ? this.prepareCombined(row, combined) : { skip: "Skipped: the combined diagram is no longer sent." };
      if ("skip" in prepared) {
        results.push({ ...base, ok: true, message: prepared.skip });
        continue;
      }
      const planned = await this.planCheck(row, token, diagram, diagram.path, prepared, network ? { id: network.id, name: network.name } : null);
      const message = planned.note.trim() || "No IP plan: the diagram links none in NerdGram, and the connection names none.";
      results.push({ ...base, ok: !/Could not check IP plan/.test(planned.note), message, ...(planned.plans ? { plans: planned.plans } : {}) });
    }
    return results;
  }

  /**
   * The last plan checks (#130): every one, or, with deviceId, those of diagrams that draw the
   * device's network, with only the findings about that device. Names no token, and NerdGram's
   * address only with withUrls, for an administrator.
   */
  planChecks(deviceId?: number, withUrls = false): PublicPlanCheck[] {
    let networkId: number | null | undefined;
    if (deviceId !== undefined) {
      const device = this.db.get<{ network_id: number | null }>("SELECT network_id FROM devices WHERE id = ?", [deviceId]) ?? httpFail("not_found", "Device not found.");
      networkId = device.network_id;
    }
    const rows = this.db.all<PlanCheckRow & { consumer_id: number; network_id: number | null; path: string; base_url: string; link_url: string; consumer_name: string; combined_name: string; combined_network_ids: string; network_name: string | null }>(
      `SELECT k.*, d.consumer_id, d.network_id, d.path, c.base_url, c.link_url, c.name AS consumer_name, c.combined_name, c.combined_network_ids, n.name AS network_name
         FROM nerdgram_plan_checks k JOIN nerdgram_diagrams d ON d.id = k.diagram_id JOIN consumers c ON c.id = d.consumer_id
         LEFT JOIN networks n ON n.id = d.network_id
        ORDER BY c.name COLLATE NOCASE, d.network_id IS NULL, n.name COLLATE NOCASE, k.plan_path`,
    );
    const out: PublicPlanCheck[] = [];
    for (const item of rows) {
      if (deviceId !== undefined) {
        if (networkId === null || networkId === undefined) continue;
        const draws = item.network_id === null ? parseJsonList<number>(item.combined_network_ids).includes(networkId) : item.network_id === networkId;
        if (!draws) continue;
      }
      const findings = parseJsonList<PlanFinding>(item.findings);
      out.push({
        id: item.id,
        diagramId: item.diagram_id,
        consumerId: item.consumer_id,
        consumerName: item.consumer_name,
        networkId: item.network_id,
        networkName: item.network_name ?? (item.combined_name || "Combined diagram"),
        combined: item.network_id === null,
        diagramPath: item.path,
        planPath: item.plan_path,
        planName: item.plan_name,
        planUrl: withUrls ? ipPlanUrl(linkBase(item), item.plan_path) : null,
        checkedAt: item.checked_at,
        attemptedAt: item.attempted_at,
        addresses: item.addresses,
        vlans: item.vlans,
        matched: item.matched,
        differences: item.differences,
        unseen: item.unseen,
        more: item.more,
        findings: deviceId === undefined ? findings : findings.filter((finding) => finding.deviceId === deviceId),
        error: item.error,
      });
    }
    return out;
  }

  /**
   * Ask NerdGram to check the diagram just sent (#128), the same checks as its editor's, and keep
   * how many errors and warnings it found with the first few. A failure leaves the send a success.
   */
  private async lint(row: ConsumerRow, token: string, diagram: DiagramRow, path: string): Promise<{ note: string; lint?: DiagramLint }> {
    let found: LintMessage[];
    try {
      found = await lintDiagram(row.base_url, token, path);
    } catch (error) {
      return { note: ` Could not run NerdGram's checks: ${failure(error)}` };
    }
    const errors = found.filter((item) => item.severity === "error").length;
    const warnings = found.length - errors;
    // Errors first, then warnings, each in the order NerdGram gave.
    const messages = [...found.filter((item) => item.severity === "error"), ...found.filter((item) => item.severity === "warning")].slice(0, LINT_KEEP);
    this.db.run("UPDATE nerdgram_diagrams SET lint_errors = ?, lint_warnings = ?, lint_messages = ?, linted_at = ? WHERE id = ?", [
      errors,
      warnings,
      JSON.stringify(messages),
      nowIso(),
      diagram.id,
    ]);
    const lint = { errors, warnings, messages };
    if (found.length === 0) return { note: "", lint };
    const parts = [...(errors ? [`${errors} error${errors === 1 ? "" : "s"}`] : []), ...(warnings ? [`${warnings} warning${warnings === 1 ? "" : "s"}`] : [])];
    return { note: ` NerdGram's checks found ${parts.join(" and ")}.`, lint };
  }

  /**
   * Set the nerdpoll: tags the connection's facts call for on the devices of a diagram just sent,
   * and take off NerdPoll's own tags that are no longer true (#127). Tags anyone else set are left.
   * Each change carries the hash NerdGram last gave, so an edit made in between is never overwritten. A failure here leaves the send a success.
   */
  private async tag(
    row: ConsumerRow,
    token: string,
    diagram: DiagramRow,
    path: string,
    facts: FactsInput,
  ): Promise<{ note: string; tags?: { devices: number; added: number; removed: number }; linked?: LinkedDocuments }> {
    const on = parseTagFacts(row.tag_facts);
    if (on.length === 0 && diagram.tagged === 0) return { note: "" };
    const tags = on.length === 0 ? new Map<number, string[]>() : deviceTags(this.db, facts.rows, on, this.cryptoFacts);
    let added = 0;
    let removed = 0;
    let devices = 0;
    let expected: string;
    let linked: LinkedDocuments | undefined;
    // Marked before any change, so a change that went through before a failure is still taken off later.
    if (on.length > 0) this.db.run("UPDATE nerdgram_diagrams SET tagged = 1 WHERE id = ?", [diagram.id]);
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          added = 0;
          removed = 0;
          const current = await readTags(row.base_url, token, path);
          linked = { cableMaps: current.cableMaps, ipPlans: current.ipPlans };
          const refs = deviceRefs(facts.names, current.elements);
          const wanted = new Map<string, string[]>();
          devices = 0;
          for (const [id, ref] of refs) {
            const list = tags.get(id) ?? [];
            if (list.length === 0) continue;
            wanted.set(ref, list);
            devices += 1;
          }
          const changes = planTagChanges(current.elements, wanted);
          expected = current.hash;
          for (let start = 0; start < changes.length; start += TAG_BATCH) {
            const batch = changes.slice(start, start + TAG_BATCH);
            const patched = await patchTags(row.base_url, token, path, batch, expected);
            expected = patched.hash || expected;
            added += patched.added;
            removed += patched.removed;
          }
          break;
        } catch (error) {
          // Someone saved the diagram between the read and the change: read it again, once.
          if (attempt === 0 && error instanceof NerdGramError && error.status === 409 && error.code === "conflict") continue;
          throw error;
        }
      }
    } catch (error) {
      // The diagram was just sent, so what is missing is the route: a NerdGram before 3.5.0, which took no tag (#213).
      if (error instanceof NerdGramError && error.status === 404) {
        this.db.run("UPDATE nerdgram_diagrams SET tagged = 0 WHERE id = ?", [diagram.id]);
        return { note: on.length === 0 ? "" : " Could not set NerdPoll tags: This NerdGram cannot tag devices. Update it to 3.5.0 or later, or untick Tag diagrams with NerdPoll facts." };
      }
      return { note: ` Could not set NerdPoll tags: ${failure(error)}` };
    }
    if (on.length === 0) this.db.run("UPDATE nerdgram_diagrams SET tagged = 0 WHERE id = ?", [diagram.id]);
    const counts = { devices, added, removed };
    if (on.length === 0) return { note: removed > 0 ? ` Took ${removed} NerdPoll tag${removed === 1 ? "" : "s"} off.` : "", tags: counts, linked };
    if (devices === 0 && removed === 0) return { note: "", tags: counts, linked };
    return { note: ` Tagged ${devices} device${devices === 1 ? "" : "s"} with NerdPoll facts.`, tags: counts, linked };
  }

  /**
   * After a send that changed the diagram, name what NerdGram holds now as a baseline,
   * then take the name off NerdPoll's oldest ones past the connection's limit (#126).
   * Never touches a baseline NerdPoll did not name. A failure here leaves the send a success.
   */
  private async baseline(
    row: ConsumerRow,
    token: string,
    diagram: DiagramRow,
    path: string,
    hash: string | null,
    scanId: number | null,
    what: string,
  ): Promise<{ note: string; baseline?: { id: string; name: string } }> {
    const unchanged = hash !== null && hash === diagram.mermaid_hash;
    this.db.run("UPDATE nerdgram_diagrams SET mermaid_hash = ? WHERE id = ?", [hash, diagram.id]);
    if (unchanged) return { note: " Unchanged in NerdGram." };
    if (row.baseline_keep <= 0) return { note: "" };
    const stamp = new Date().toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");
    const name = scanId === null ? `NerdPoll sync · ${stamp}` : `NerdPoll scan ${scanId} · ${stamp}`;
    let named: { id: string; name: string; createdAt: string };
    try {
      for (let copy = 1; ; copy++) {
        try {
          named = await nameBaseline(row.base_url, token, path, copy === 1 ? name : `${name} (${copy})`, `Sent by NerdPoll: ${what}.`);
          break;
        } catch (error) {
          // Another change in the same second has the name.
          if (!(copy < 5 && error instanceof NerdGramError && error.code === "baseline_exists")) throw error;
        }
      }
    } catch (error) {
      if (error instanceof NerdGramError && error.code === "baseline_limit") {
        return { note: " NerdGram holds as many baselines of this diagram as it allows, so none was named. Remove some in NerdGram, or lower Baselines to keep." };
      }
      return { note: ` Could not name a NerdGram baseline: ${failure(error)}` };
    }
    this.db.run("INSERT INTO nerdgram_baselines (diagram_id, revision_id, name, scan_id, created_at) VALUES (?, ?, ?, ?, ?)", [
      diagram.id,
      named.id,
      named.name,
      scanId,
      named.createdAt || nowIso(),
    ]);
    const extra = this.db.all<BaselineRow>("SELECT * FROM nerdgram_baselines WHERE diagram_id = ? ORDER BY id DESC LIMIT -1 OFFSET ?", [diagram.id, row.baseline_keep]);
    let pruned = "";
    for (const old of extra.reverse()) {
      try {
        await removeBaseline(row.base_url, token, path, old.revision_id);
      } catch (error) {
        if (!(error instanceof NerdGramError && error.status === 404)) {
          pruned = ` Could not take the name off an older baseline: ${failure(error)}`;
          break;
        }
      }
      this.db.run("DELETE FROM nerdgram_baselines WHERE id = ?", [old.id]);
    }
    return { note: ` Named NerdGram baseline "${named.name}".${pruned}`, baseline: { id: named.id, name: named.name } };
  }

  /** The connections that are on and draw a network, as its own diagram or in a combined one. */
  /**
   * The diagrams NerdGram holds that draw a network (#138): the network's own, then each combined diagram it is in,
   * from each connection that is on, sends it, and has had it taken by NerdGram at least once. A device found by a
   * scan is drawn there at the connection's next sync; with Sync after each scan on, that is right after the scan.
   * Only addresses an administrator set up as connections: NerdPoll adds no destination.
   */
  diagramLinks(networkId: number): NerdgramLink[] {
    const rows = this.db.all<{ consumer_id: number; network_id: number | null; path: string; name: string; base_url: string; link_url: string }>(
      `SELECT d.consumer_id, d.network_id, d.path, c.name, c.base_url, c.link_url
         FROM nerdgram_diagrams d JOIN consumers c ON c.id = d.consumer_id
        WHERE c.enabled = 1 AND d.sent_at IS NOT NULL AND (d.network_id = ? OR d.network_id IS NULL)
        ORDER BY c.name COLLATE NOCASE, c.id, d.network_id IS NULL, d.id`,
      [networkId],
    );
    const out: NerdgramLink[] = [];
    for (const item of rows) {
      const row = this.byId(item.consumer_id);
      if (!row) continue;
      const draws = item.network_id === null ? (this.combinedOf(row)?.networkIds.includes(networkId) ?? false) : this.covers(row, networkId);
      if (draws) out.push({ connection: item.name, path: item.path, url: diagramUrl(linkBase(item), item.path) });
    }
    return out;
  }

  /** The diagram a connection sent NerdGram for a network (null: its combined diagram), if NerdGram has taken it once (#138). */
  heldDiagramLink(consumerId: number, networkId: number | null): NerdgramLink | null {
    const row = this.byId(consumerId);
    const record = row ? this.diagramRow(consumerId, networkId) : undefined;
    return row && record?.sent_at ? { connection: row.name, path: record.path, url: diagramUrl(linkBase(row), record.path) } : null;
  }

  /** One diagram NerdGram holds, for a webhook test delivery to link (#138): the first network's by name, its own diagram first. */
  sampleDiagramLink(): NerdgramLink | null {
    for (const network of this.networks.list().sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }))) {
      const own = this.diagramLinks(network.id)[0];
      if (own) return own;
    }
    return null;
  }

  drawing(networkId: number | null): ConsumerRow[] {
    if (networkId === null) return [];
    return this.list().filter((row) => row.enabled === 1 && (this.covers(row, networkId) || (this.combinedOf(row)?.networkIds.includes(networkId) ?? false)));
  }

  /**
   * What each NerdGram that draws the device's network knows about it (#131): the rack rows that name it, what
   * depends on it, and the documents that hold its name or address. Kept 5 minutes per connection and device;
   * refresh asks again, but not more than once in 15 seconds. NerdGram's links are for an administrator only.
   */
  async deviceFacts(device: FactDevice & { id: number; networkId: number | null }, refresh: boolean, withUrls: boolean): Promise<DeviceFacts[]> {
    const out: DeviceFacts[] = [];
    for (const row of this.drawing(device.networkId)) {
      const key = `${row.id}:${device.id}`;
      const kept = this.facts.get(key);
      const age = kept && kept.stamp === `${row.updated_at}\n${row.base_url}` ? Date.now() - kept.at : Number.POSITIVE_INFINITY;
      let facts: DeviceFacts;
      if (age < FACTS_KEEP_MS && !(refresh && age >= FACTS_REFRESH_MS)) {
        facts = { ...kept!.facts, cached: true };
      } else {
        let token = "";
        try {
          token = this.token(row);
        } catch (error) {
          out.push({ consumerId: row.id, consumerName: row.name, checkedAt: nowIso(), cached: false, error: failure(error), racks: [], documents: [], more: 0 });
          continue;
        }
        facts = await lookUpDevice(row.base_url, token, device, { id: row.id, name: row.name, linkUrl: linkBase(row) }, nowIso());
        this.facts.set(key, { at: Date.now(), stamp: `${row.updated_at}\n${row.base_url}`, facts });
        if (this.facts.size > FACTS_CACHE_MAX) this.facts.delete(this.facts.keys().next().value!);
      }
      out.push(withUrls ? facts : withoutUrls(facts));
    }
    return out;
  }

  /**
   * What the syncs after one scan named in NerdGram, each compared by NerdGram with the
   * baseline NerdPoll named before it for the same diagram (#126). Read when asked, not stored.
   */
  async scanBaselines(scanId: number): Promise<ScanBaseline[]> {
    const rows = this.db.all<BaselineRow & { consumer_id: number; network_id: number | null; path: string }>(
      `SELECT b.*, d.consumer_id, d.network_id, d.path FROM nerdgram_baselines b JOIN nerdgram_diagrams d ON d.id = b.diagram_id
        WHERE b.scan_id = ? ORDER BY b.id`,
      [scanId],
    );
    const out: ScanBaseline[] = [];
    for (const item of rows) {
      const row = this.byId(item.consumer_id);
      if (!row) continue;
      const previous = this.db.get<BaselineRow>("SELECT * FROM nerdgram_baselines WHERE diagram_id = ? AND id < ? ORDER BY id DESC LIMIT 1", [item.diagram_id, item.id]);
      let diff: DiagramDiff | null = null;
      let error = "";
      if (previous) {
        try {
          diff = await diagramDiff(row.base_url, this.token(row), item.path, previous.revision_id, item.revision_id);
        } catch (failed) {
          error = failure(failed);
        }
      }
      out.push({
        consumerId: row.id,
        consumerName: row.name,
        networkName: item.network_id === null ? row.combined_name || "Combined diagram" : (this.networks.byId(item.network_id)?.name ?? ""),
        combined: item.network_id === null,
        path: item.path,
        url: diagramUrl(linkBase(row), item.path),
        baseline: { name: item.name, createdAt: item.created_at },
        previous: previous ? { name: previous.name, createdAt: previous.created_at } : null,
        diff,
        error,
      });
    }
    return out;
  }

  /**
   * After a scan: send that network to every enabled consumer with auto sync on that sends it,
   * and each combined diagram that includes it.
   */
  async afterScan(networkId: number, scanId: number | null = null): Promise<void> {
    for (const row of this.list().filter((consumer) => consumer.enabled && consumer.auto_sync)) {
      const results = await this.sync(row.id, networkId, true, scanId);
      for (const result of results) {
        if (!result.ok) logger.warn("Auto sync to NerdGram failed", { consumer: row.name, network: result.networkName, message: result.message });
      }
    }
  }
}
