/**
 * AI identification's settings (#200), and what it suggested (#201).
 *
 * Each provider has a row of its own, with its own key, a SecretBox value that
 * is never returned. A local server's key is forgotten when its address moves
 * to another host, so nobody can have it sent somewhere new.
 */
import { isIPv4, isIPv6 } from "node:net";
import type { Database } from "../db/database.js";
import { nowIso } from "../db/database.js";
import { checkDestinationUrl } from "../delivery/send.js";
import { httpFail } from "../http.js";
import type { SecretBox } from "../security/secretBox.js";
import type { AiConnection } from "./api.js";
import type { Clue } from "./clues.js";
import { PROVIDER_KINDS, PROVIDERS, providerInfo, type ProviderInfo, type ProviderKind } from "./providers.js";
import type { Confidence, HostName, HostType, Verdict } from "./question.js";
import { foundHosts, type FoundBy, type FoundHost } from "./unknown.js";

export const HOST_STATUSES = ["new", "suggested", "unknown", "failed", "accepted", "rejected"] as const;
export type HostStatus = (typeof HOST_STATUSES)[number];

type SettingsRow = { enabled: number; provider: string; include_names: number; after_scans: number; after_discovery: number; include_labels: number; draw_accepted: number; max_hosts: number; timeout_seconds: number };
type ProviderRow = {
  id: number;
  kind: ProviderKind;
  url: string;
  allow_http: number;
  model: string;
  key_enc: string | null;
  confirmed_at: string | null;
  confirmed_by: string;
  tested_at: string | null;
  test_ok: number;
  test_message: string;
};

export type AiSettings = {
  enabled: boolean;
  provider: ProviderKind | null;
  /** Host and domain names may be sent. */
  includeNames: boolean;
  /** VLAN names and the descriptions of switch ports may be sent. */
  includeLabels: boolean;
  /** Ask about hosts not looked at yet after each crypto scan. */
  afterScans: boolean;
  /** The same after each discovery scan, about the hosts discovery found. */
  afterDiscovery: boolean;
  /** Accepted hosts are drawn: on the Map, in NerdGram's diagrams, and in the topology export and feeds. */
  drawAccepted: boolean;
  /** The most hosts one run asks about. */
  maxHosts: number;
  timeoutSeconds: number;
};

export type PublicProvider = ProviderInfo & {
  url: string;
  allowHttp: boolean;
  model: string;
  hasKey: boolean;
  /** What is sent to it leaves, or may leave, the network. */
  leaves: boolean;
  confirmed: { at: string; by: string } | null;
  lastTest: { at: string; ok: boolean; message: string } | null;
};

export type AiSettingsInput = Partial<Omit<AiSettings, "provider">> & {
  provider?: ProviderKind | null;
  /** Of the chosen provider. Each left out: as it is. An empty key keeps the stored one. */
  url?: string;
  allowHttp?: boolean;
  model?: string;
  key?: string;
  forgetKey?: boolean;
  confirm?: boolean;
};

export type AiRun = {
  id: number;
  status: "running" | "completed" | "cancelled" | "failed";
  requestedBy: string;
  provider: string;
  model: string;
  hosts: number;
  done: number;
  suggested: number;
  unknown: number;
  failed: number;
  inputTokens: number;
  outputTokens: number;
  error: string;
  startedAt: string;
  finishedAt: string | null;
};

export type Identity = HostName & {
  id: number;
  networkId: number;
  address: string;
  status: Exclude<HostStatus, "new">;
  confidence: Confidence;
  /** The maker or the product stands in the cited clues; false, the model inferred it. */
  named: boolean;
  reason: string;
  cited: { kind: Clue["kind"]; text: string }[];
  cluesHash: string;
  provider: string;
  model: string;
  madeAt: string;
  /** A person changed what the model said. */
  corrected: boolean;
  decidedAt: string | null;
  decidedBy: string;
};

/** What to call a host, from what is known of it: maker and product, else its operating system, else its type. */
export const nameOf = (item: { vendor: string; product: string; operatingSystem: string; type: string }): string => [item.vendor, item.product].filter(Boolean).join(" ") || item.operatingSystem || item.type;

export type HostAt = { networkId: number; address: string };
/** A host NerdPoll knows of but does not poll (unknown.ts), and how far it is with saying what it is. */
export type UnknownHost = FoundHost & { status: HostStatus };
export type HostFilter = { networkId?: number; status?: HostStatus; q?: string; /** Found this way, whatever else found it too. */ foundBy?: FoundBy };

export const RUNS_KEPT = 100;
const DEFAULTS: AiSettings = { enabled: false, provider: null, includeNames: true, includeLabels: false, afterScans: false, afterDiscovery: false, drawAccepted: true, maxHosts: 50, timeoutSeconds: 180 };

/** Whether an address is on this computer or a private network, as far as the address itself says. */
export function isNearby(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  } catch {
    return false;
  }
  if (isIPv4(host)) return /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(host);
  if (isIPv6(host)) return host === "::1" || /^f[cd]|^fe[89ab]/.test(host);
  return !host.includes(".") || /\.(local|localhost|internal|lan|home|home\.arpa)$/.test(host);
}

const loopback = (url: string) => /^http:\/\/(localhost|127\.\d+\.\d+\.\d+|\[::1\]|host\.docker\.internal)(:\d+)?(\/|$)/i.test(url.trim());

/** A local server's address: as every destination's, but plain HTTP to this computer needs no switch. Without a trailing slash or the API's own path. */
export function checkAiUrl(kind: ProviderKind, raw: string, allowHttp: boolean): string {
  const example = kind === "ollama" ? "http://localhost:11434" : "http://localhost:1234";
  // Its own words: the shared check speaks of a signing secret, which a provider has none of.
  if (/^https?:\/\/[^/?#]*@/i.test(raw.trim())) httpFail("invalid", "url: Put no user name or password in the address. Use the API key instead.");
  const { url } = checkDestinationUrl(raw, allowHttp || loopback(raw), "AI provider", example);
  const clean = new URL(url);
  clean.search = "";
  return clean.toString().replace(/\/+$/, "").replace(kind === "ollama" ? /\/(api|v1)$/ : /\/v1$/, "");
}

/** Whether the address is on an interface of a polled device, or of several: what answers there is no unknown host. */
export const isPolled = (host: FoundHost): boolean => host.device !== null || host.heldBy.length > 0;

/**
 * Whether a run asks about a host: nobody has decided on it, no model looked at it (or `again`), and something about it
 * could name it.
 */
export const asks = (host: UnknownHost, again: boolean): boolean =>
  !isPolled(host) && host.detail > 0 && (host.status === "new" || host.status === "failed" || (again && (host.status === "unknown" || host.status === "suggested")));

export class AiStore {
  constructor(
    private readonly db: Database,
    private readonly box: SecretBox,
  ) {}

  // --- settings ----------------------------------------------------------------

  settings(): AiSettings {
    const row = this.db.get<SettingsRow>("SELECT * FROM ai_settings WHERE id = 1");
    if (!row) return { ...DEFAULTS };
    const provider = (PROVIDER_KINDS as readonly string[]).includes(row.provider) ? (row.provider as ProviderKind) : null;
    return {
      enabled: row.enabled === 1 && provider !== null,
      provider,
      includeNames: row.include_names === 1,
      includeLabels: row.include_labels === 1,
      afterScans: row.after_scans === 1,
      afterDiscovery: row.after_discovery === 1,
      drawAccepted: row.draw_accepted === 1,
      maxHosts: row.max_hosts,
      timeoutSeconds: row.timeout_seconds,
    };
  }

  private row(kind: ProviderKind): ProviderRow | undefined {
    return this.db.get<ProviderRow>("SELECT * FROM ai_providers WHERE kind = ?", [kind]);
  }

  private static leaves(kind: ProviderKind, url: string): boolean {
    return !providerInfo(kind).local || (url !== "" && !isNearby(url));
  }

  provider(kind: ProviderKind): PublicProvider {
    const row = this.row(kind);
    return {
      ...providerInfo(kind),
      url: row?.url ?? "",
      allowHttp: row?.allow_http === 1,
      model: row?.model ?? "",
      hasKey: !!row?.key_enc,
      leaves: AiStore.leaves(kind, row?.url ?? ""),
      confirmed: row?.confirmed_at ? { at: row.confirmed_at, by: row.confirmed_by } : null,
      lastTest: row?.tested_at ? { at: row.tested_at, ok: row.test_ok === 1, message: row.test_message } : null,
    };
  }

  providers(): PublicProvider[] {
    return PROVIDERS.map((item) => this.provider(item.kind));
  }

  private keyOf(row: ProviderRow): string {
    return row.key_enc ? this.box.decrypt(row.key_enc, `ai_providers:${row.id}:key`) : "";
  }

  /**
   * How to reach a provider: as stored, or with what the form holds in its place, before it is saved. A stored key
   * goes only to the host it was given for.
   */
  connection(kind: ProviderKind, form: { url?: string; allowHttp?: boolean; key?: string; model?: string } = {}): AiConnection {
    const { label, local } = providerInfo(kind);
    const row = this.row(kind);
    const url = !local ? "" : form.url ? checkAiUrl(kind, form.url, form.allowHttp ?? row?.allow_http === 1) : (row?.url ?? "");
    if (local && !url) httpFail("invalid", `url: Enter ${label === "Ollama" ? "Ollama's" : "the server's"} address.`);
    const sameHost = !local || (!!row?.url && new URL(row.url).origin === new URL(url).origin);
    const key = form.key || (row && sameHost ? this.keyOf(row) : "");
    if (!local && !key) httpFail("invalid", `key: Enter an API key for ${label}.`);
    return { kind, url, key, model: form.model || row?.model || "", timeoutMs: this.settings().timeoutSeconds * 1000 };
  }

  /** Save, and say what changed, for the audit log. Never the key. */
  save(input: AiSettingsInput, by: string): string[] {
    return this.db.transaction(() => {
      const before = this.settings();
      const { url, allowHttp, model, key, forgetKey, confirm, ...rest } = input;
      const next: AiSettings = { ...before, ...Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined)) };
      const changed: string[] = [];
      if (next.provider === null) {
        if (next.enabled) httpFail("invalid", "provider: Choose a provider to turn AI identification on.");
        if (url !== undefined || model !== undefined || key || confirm) httpFail("invalid", "provider: Choose a provider first.");
      } else {
        const kind = next.provider;
        const { local, label } = providerInfo(kind);
        this.db.run("INSERT INTO ai_providers (kind) VALUES (?) ON CONFLICT (kind) DO NOTHING", [kind]);
        const row = this.row(kind)!;
        const http = allowHttp ?? row.allow_http === 1;
        if (!local && url) httpFail("invalid", `url: ${label}'s address is fixed. Leave it empty.`);
        const address = url ? checkAiUrl(kind, url, http) : row.url;
        // Turning plain HTTP off must not leave a stored address that needs it.
        if (local && address) checkAiUrl(kind, address, http);
        const moved = local && row.url !== "" && new URL(row.url).origin !== new URL(address).origin;
        const keyEnc = key ? this.box.encrypt(key, `ai_providers:${row.id}:key`) : forgetKey || moved ? null : row.key_enc;
        const confirmed = confirm ? { at: nowIso(), by } : moved ? { at: null, by: "" } : { at: row.confirmed_at, by: row.confirmed_by };
        const modelNow = model === undefined ? row.model : model;
        const same = !moved && !key && !forgetKey && modelNow === row.model && address === row.url;
        this.db.run(
          "UPDATE ai_providers SET url = ?, allow_http = ?, model = ?, key_enc = ?, confirmed_at = ?, confirmed_by = ?, tested_at = ?, test_ok = ?, test_message = ? WHERE id = ?",
          [address, http ? 1 : 0, modelNow, keyEnc, confirmed.at, confirmed.by, same ? row.tested_at : null, same ? row.test_ok : 0, same ? row.test_message : "", row.id],
        );
        if (address !== row.url) changed.push(`address ${address}`);
        if (http !== (row.allow_http === 1)) changed.push(http ? "plain HTTP allowed" : "plain HTTP not allowed");
        if (modelNow !== row.model) changed.push(`model ${modelNow || "none"}`);
        if (key) changed.push("a new API key");
        else if (row.key_enc && !keyEnc) changed.push("API key forgotten");
        if (confirm) changed.push(`confirmed that clues may be sent to ${label}`);
        if (next.enabled) {
          if (local && !address) httpFail("invalid", `url: Enter ${kind === "ollama" ? "Ollama's" : "the server's"} address.`);
          if (!local && !keyEnc) httpFail("invalid", `key: Enter an API key for ${label}.`);
          if (!modelNow) httpFail("invalid", "model: Choose a model.");
          if (AiStore.leaves(kind, address) && !confirmed.at) httpFail("invalid", `confirm: Confirm that the clues may be sent to ${local ? address : label}.`);
        }
      }
      this.db.run(
        `INSERT INTO ai_settings (id, enabled, provider, include_names, include_labels, after_scans, after_discovery, draw_accepted, max_hosts, timeout_seconds) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET enabled = excluded.enabled, provider = excluded.provider, include_names = excluded.include_names,
           include_labels = excluded.include_labels, after_scans = excluded.after_scans, after_discovery = excluded.after_discovery, draw_accepted = excluded.draw_accepted, max_hosts = excluded.max_hosts, timeout_seconds = excluded.timeout_seconds`,
        [next.enabled ? 1 : 0, next.provider ?? "", next.includeNames ? 1 : 0, next.includeLabels ? 1 : 0, next.afterScans ? 1 : 0, next.afterDiscovery ? 1 : 0, next.drawAccepted ? 1 : 0, next.maxHosts, next.timeoutSeconds],
      );
      if (next.enabled !== before.enabled) changed.unshift(next.enabled ? "turned on" : "turned off");
      if (next.provider !== before.provider) changed.push(`provider ${next.provider ? providerInfo(next.provider).label : "none"}`);
      if (next.includeNames !== before.includeNames) changed.push(next.includeNames ? "names are sent" : "names are not sent");
      if (next.includeLabels !== before.includeLabels) changed.push(next.includeLabels ? "VLAN names and port descriptions are sent" : "VLAN names and port descriptions are not sent");
      if (next.afterScans !== before.afterScans) changed.push(next.afterScans ? "after each crypto scan" : "not after a crypto scan");
      if (next.afterDiscovery !== before.afterDiscovery) changed.push(next.afterDiscovery ? "after each discovery scan" : "not after a discovery scan");
      if (next.drawAccepted !== before.drawAccepted) changed.push(next.drawAccepted ? "accepted hosts are drawn" : "accepted hosts are not drawn");
      if (next.maxHosts !== before.maxHosts) changed.push(`at most ${next.maxHosts} hosts a run`);
      if (next.timeoutSeconds !== before.timeoutSeconds) changed.push(`${next.timeoutSeconds} seconds for an answer`);
      return changed;
    });
  }

  tested(kind: ProviderKind, ok: boolean, message: string): void {
    this.db.run("UPDATE ai_providers SET tested_at = ?, test_ok = ?, test_message = ? WHERE kind = ?", [nowIso(), ok ? 1 : 0, message, kind]);
  }

  // --- hosts -------------------------------------------------------------------

  /**
   * Hosts that match, by network and address, and how many of each status there are, whatever the search or the status
   * asked for. toAsk: how many a run would ask about, the first time and with those a model looked at already.
   */
  hosts(filter: HostFilter = {}): { items: UnknownHost[]; counts: Record<HostStatus, number>; toAsk: { first: number; again: number } } {
    const words = filter.q?.toLowerCase();
    const { includeNames, includeLabels } = this.settings();
    const identities = new Map(this.db.all<IdentityRow>("SELECT * FROM ai_identities").map((row) => [`${row.network_id} ${row.address}`, row]));
    const all = foundHosts(this.db, { networkId: filter.networkId, includeNames, includeLabels })
      .filter((host) => !filter.foundBy || host.foundBy.includes(filter.foundBy))
      .map((host) => ({ ...host, status: (identities.get(`${host.networkId} ${host.address}`)?.status ?? "new") as HostStatus }));
    const counts = Object.fromEntries(HOST_STATUSES.map((status) => [status, 0])) as Record<HostStatus, number>;
    const toAsk = { first: 0, again: 0 };
    // What a polled device's own interface answers is known already: it waits for no one.
    for (const host of all) {
      if (isPolled(host)) continue;
      counts[host.status] += 1;
      if (asks(host, false)) toAsk.first += 1;
      if (asks(host, true)) toAsk.again += 1;
    }
    const named = (host: UnknownHost) => {
      const row = identities.get(`${host.networkId} ${host.address}`);
      return [host.address, host.networkName, host.device?.name, ...host.heldBy.map((device) => device.name), host.connectedTo?.device, host.connectedTo?.interface, row?.vendor, row?.product, row?.operating_system, row?.type].join(" ").toLowerCase();
    };
    const order = new Intl.Collator("en", { numeric: true });
    const items = all
      .filter((host) => !words || named(host).includes(words))
      .filter((host) => !filter.status || (host.status === filter.status && !isPolled(host)))
      .sort((a, b) => a.networkName.localeCompare(b.networkName) || a.networkId - b.networkId || order.compare(a.address, b.address));
    return { items, counts, toAsk };
  }

  // --- what was suggested ------------------------------------------------------

  identity(at: HostAt): Identity | undefined {
    const row = this.db.get<IdentityRow>("SELECT * FROM ai_identities WHERE network_id = ? AND address = ?", [at.networkId, at.address]);
    return row && toIdentity(row);
  }

  identityById(id: number): Identity | undefined {
    const row = this.db.get<IdentityRow>("SELECT * FROM ai_identities WHERE id = ?", [id]);
    return row && toIdentity(row);
  }

  /** The names a person accepted, by `networkId address`. */
  accepted(): Map<string, Identity> {
    return new Map(this.db.all<IdentityRow>("SELECT * FROM ai_identities WHERE status = 'accepted'").map((row) => [`${row.network_id} ${row.address}`, toIdentity(row)]));
  }

  /** What a model answered, in place of what was there; `verdict` null: it gave no usable answer, and why is the reason. */
  put(at: HostAt, verdict: Verdict | null, facts: { reason?: string; cluesHash: string; provider: string; model: string }): void {
    const status = verdict === null ? "failed" : verdict.known ? "suggested" : "unknown";
    this.db.run(
      `INSERT INTO ai_identities (network_id, address, status, vendor, product, operating_system, type, confidence, named, reason, cited, clues_hash, provider, model, made_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (network_id, address) DO UPDATE SET status = excluded.status, vendor = excluded.vendor, product = excluded.product, operating_system = excluded.operating_system,
         type = excluded.type, confidence = excluded.confidence, named = excluded.named, reason = excluded.reason, cited = excluded.cited, clues_hash = excluded.clues_hash,
         provider = excluded.provider, model = excluded.model, made_at = excluded.made_at, corrected = 0, decided_at = NULL, decided_by = ''`,
      [
        at.networkId, at.address, status, verdict?.vendor ?? "", verdict?.product ?? "", verdict?.operatingSystem ?? "", verdict?.type ?? "other", verdict?.confidence ?? "low", verdict?.named ? 1 : 0,
        verdict?.reason ?? facts.reason ?? "", JSON.stringify(verdict?.cited ?? []), facts.cluesHash, facts.provider, facts.model, nowIso(),
      ],
    );
  }

  /** A person's decision; with `name`, in their words. */
  decide(id: number, status: "accepted" | "rejected", by: string, name?: HostName): void {
    const now = this.identityById(id)!;
    const next = name ?? now;
    const corrected = now.corrected || (["vendor", "product", "operatingSystem", "type"] as const).some((field) => next[field] !== now[field]);
    this.db.run("UPDATE ai_identities SET status = ?, vendor = ?, product = ?, operating_system = ?, type = ?, corrected = ?, decided_at = ?, decided_by = ? WHERE id = ?", [
      status, next.vendor, next.product, next.operatingSystem, next.type, corrected ? 1 : 0, nowIso(), by, id,
    ]);
  }

  forget(id: number): void {
    this.db.run("DELETE FROM ai_identities WHERE id = ?", [id]);
  }

  forgetAll(): number {
    return this.db.run("DELETE FROM ai_identities").changes;
  }

  // --- runs --------------------------------------------------------------------

  startRun(run: { by: string; provider: string; model: string; hosts: number }): number {
    const { lastInsertRowid } = this.db.run("INSERT INTO ai_runs (status, requested_by, provider, model, hosts, started_at) VALUES ('running', ?, ?, ?, ?, ?)", [run.by, run.provider, run.model, run.hosts, nowIso()]);
    this.db.run("DELETE FROM ai_runs WHERE id <= ?", [lastInsertRowid - RUNS_KEPT]);
    return lastInsertRowid;
  }

  countHost(id: number, outcome: "suggested" | "unknown" | "failed" | "skipped", tokens: { inputTokens: number; outputTokens: number }): void {
    this.db.run(`UPDATE ai_runs SET done = done + 1, ${outcome === "skipped" ? "" : `${outcome} = ${outcome} + 1, `}input_tokens = input_tokens + ?, output_tokens = output_tokens + ? WHERE id = ?`, [tokens.inputTokens, tokens.outputTokens, id]);
  }

  finishRun(id: number, status: AiRun["status"], error = ""): void {
    this.db.run("UPDATE ai_runs SET status = ?, error = ?, finished_at = ? WHERE id = ?", [status, error, nowIso(), id]);
  }

  /** Runs the last process, or the last master, left: what they had asked stays, the rest was never asked. */
  closeInterrupted(): number {
    return this.db.run("UPDATE ai_runs SET status = 'failed', error = 'NerdPoll stopped during this run. Run it again for the hosts left.', finished_at = ? WHERE status = 'running'", [nowIso()]).changes;
  }

  run(id: number): AiRun | undefined {
    const row = this.db.get<RunRow>("SELECT * FROM ai_runs WHERE id = ?", [id]);
    return row && toRun(row);
  }

  runs(offset: number, limit: number): { items: AiRun[]; total: number } {
    return {
      total: this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM ai_runs")!.n,
      items: this.db.all<RunRow>("SELECT * FROM ai_runs ORDER BY id DESC LIMIT ? OFFSET ?", [limit, offset]).map(toRun),
    };
  }
}

type IdentityRow = {
  id: number;
  network_id: number;
  address: string;
  status: Identity["status"];
  vendor: string;
  product: string;
  operating_system: string;
  type: HostType;
  confidence: Confidence;
  named: number;
  reason: string;
  cited: string;
  clues_hash: string;
  provider: string;
  model: string;
  made_at: string;
  corrected: number;
  decided_at: string | null;
  decided_by: string;
};

function toIdentity(row: IdentityRow): Identity {
  return {
    id: row.id,
    networkId: row.network_id,
    address: row.address,
    status: row.status,
    vendor: row.vendor,
    product: row.product,
    operatingSystem: row.operating_system,
    type: row.type,
    confidence: row.confidence,
    named: row.named === 1,
    reason: row.reason,
    cited: JSON.parse(row.cited) as Identity["cited"],
    cluesHash: row.clues_hash,
    provider: row.provider,
    model: row.model,
    madeAt: row.made_at,
    corrected: row.corrected === 1,
    decidedAt: row.decided_at,
    decidedBy: row.decided_by,
  };
}

type RunRow = {
  id: number;
  status: AiRun["status"];
  requested_by: string;
  provider: string;
  model: string;
  hosts: number;
  done: number;
  suggested: number;
  unknown: number;
  failed: number;
  input_tokens: number;
  output_tokens: number;
  error: string;
  started_at: string;
  finished_at: string | null;
};

function toRun(row: RunRow): AiRun {
  return {
    id: row.id,
    status: row.status,
    requestedBy: row.requested_by,
    provider: row.provider,
    model: row.model,
    hosts: row.hosts,
    done: row.done,
    suggested: row.suggested,
    unknown: row.unknown,
    failed: row.failed,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    error: row.error,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}
