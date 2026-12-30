/**
 * Webhook endpoints and their deliveries (#42). An endpoint is a consumer an
 * administrator configured: NerdPoll sends it event summaries with device
 * names and addresses, never a credential. Its URL and signing secret are
 * SecretBox values (a chat service's webhook URL is itself a credential); the
 * API shows only the URL's origin and whether a secret is set.
 *
 * Delivery: one POST per delivery, signed when the endpoint has a secret,
 * with a timeout and without following redirects. A network error, a
 * timeout, 5xx, 408, or 429 is retried after 1, 5, 30, and 120 minutes; any
 * other answer that is not 2xx fails at once. Error texts never hold the URL.
 * The sending and the retry schedule are ../delivery/send.ts, which HTTP
 * feeds (#73) share.
 */
import type { Database } from "../db/database.js";
import { nowIso } from "../db/database.js";
import { DeliveryPump, checkDestinationUrl, outcome, postOnce, signature, type DeliveryStatus } from "../delivery/send.js";
import { httpFail } from "../http.js";
import { logger } from "../logger.js";
import type { SecretBox } from "../security/secretBox.js";
import type { NerdgramLink } from "../consumers/store.js";
import { NERDGRAM_LINKED_EVENTS, WEBHOOK_EVENTS, type WebhookBatch, type WebhookEvent, type WebhookEventName } from "./events.js";
import { buildPayload, type WebhookFormat } from "./payload.js";

export type WebhookRow = {
  id: number;
  name: string;
  url_enc: string | null;
  url_origin: string;
  format: WebhookFormat;
  /** JSON: WebhookEventName[]. */
  events: string;
  secret_enc: string | null;
  allow_http: number;
  /** 1: every network. 0: those of network_ids, JSON (#272). */
  all_networks: number;
  network_ids: string;
  /** JSON: site names. [] is every site. */
  sites: string;
  enabled: number;
  last_delivery_at: string | null;
  last_delivery_status: string;
  last_delivery_message: string;
  created_at: string;
  updated_at: string;
};

export type PublicWebhook = {
  id: number;
  name: string;
  /** Scheme, host, and port of the URL. The rest of it is a secret. */
  urlOrigin: string;
  format: WebhookFormat;
  events: WebhookEventName[];
  hasSecret: boolean;
  allowHttp: boolean;
  allNetworks: boolean;
  /** The chosen networks that still exist, when allNetworks is false. */
  networkIds: number[];
  /** Only events at these sites; [] is every site. */
  sites: string[];
  enabled: boolean;
  lastDeliveryAt: string | null;
  lastDeliveryStatus: string;
  lastDeliveryMessage: string;
  createdAt: string;
  updatedAt: string;
};

export type WebhookInput = {
  name: string;
  /** Required to create. Empty on update keeps the stored URL. */
  url: string;
  format: WebhookFormat;
  events: WebhookEventName[];
  /** Empty keeps the stored secret, unless clearSecret. */
  secret: string;
  clearSecret: boolean;
  allowHttp: boolean;
  /** Whose events it gets (#272). Each left out: as it is (a new webhook: everything), so an older script does not widen one. */
  allNetworks?: boolean;
  networkIds?: number[];
  sites?: string[];
  enabled: boolean;
};

type DeliveryRow = {
  id: number;
  webhook_id: number;
  events: string;
  summary: string;
  payload: string;
  status: DeliveryStatus;
  attempts: number;
  response_code: number | null;
  error: string;
  next_attempt_at: string | null;
  created_at: string;
  delivered_at: string | null;
  nerdgram: string;
};

export type PublicDelivery = {
  id: number;
  events: string[];
  summary: string;
  status: DeliveryStatus;
  attempts: number;
  responseCode: number | null;
  error: string;
  nextAttemptAt: string | null;
  createdAt: string;
  deliveredAt: string | null;
  /** The NerdGram diagrams it links (#138), each once. */
  nerdgram: NerdgramLink[];
};

/** A delivery's stored links; anything unreadable reads as none. */
function parseLinks(raw: string): NerdgramLink[] {
  try {
    const value = JSON.parse(raw) as unknown;
    if (!Array.isArray(value)) return [];
    return value
      .filter((item): item is NerdgramLink => typeof item === "object" && item !== null && typeof item.connection === "string" && typeof item.path === "string")
      .map((item) => ({ connection: item.connection, path: item.path, url: typeof item.url === "string" ? item.url : null }));
  } catch {
    return [];
  }
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DELIVERIES_LISTED = 50;

/** A URL an endpoint may use: http(s) only, https unless plain HTTP is allowed, no user name or password. */
export function checkWebhookUrl(raw: string, allowHttp: boolean): { url: string; origin: string } {
  return checkDestinationUrl(raw, allowHttp, "endpoint", "https://hooks.example.com/services/...");
}

export class WebhookStore {
  /** How long one request may take. */
  timeoutMs = DEFAULT_TIMEOUT_MS;
  readonly #pump = new DeliveryPump((now) => this.deliverDue(now), "Webhook");

  /** The diagrams NerdGram holds that draw a network (#138), for the events that link to NerdGram. */
  nerdgramLinks?: (networkId: number) => NerdgramLink[];
  /** One diagram NerdGram holds, for a test delivery to link (#138). */
  sampleNerdgramLink?: () => NerdgramLink | null;

  constructor(
    private readonly db: Database,
    private readonly box: SecretBox,
  ) {}

  /**
   * Each event that links to NerdGram, with the diagrams of the batch's network (#138), unless it names its own
   * (sync.failed names the diagram that failed). An event without a network links none.
   */
  private withLinks(batch: WebhookBatch): WebhookBatch {
    let links: NerdgramLink[] | undefined;
    const ofNetwork = () => (links ??= batch.network && this.nerdgramLinks ? this.nerdgramLinks(batch.network.id) : []);
    return {
      ...batch,
      events: batch.events.map((item) => (NERDGRAM_LINKED_EVENTS.has(item.event) && item.nerdgram === undefined ? { ...item, nerdgram: ofNetwork() } : item)),
    };
  }

  private urlContext = (id: number) => `webhooks:${id}:url`;
  private secretContext = (id: number) => `webhooks:${id}:secret`;

  byId(id: number): WebhookRow | undefined {
    return this.db.get<WebhookRow>("SELECT * FROM webhooks WHERE id = ?", [id]);
  }

  list(): WebhookRow[] {
    return this.db.all<WebhookRow>("SELECT * FROM webhooks ORDER BY name COLLATE NOCASE");
  }

  toPublic(row: WebhookRow): PublicWebhook {
    const events = (JSON.parse(row.events) as string[]).filter((name): name is WebhookEventName => (WEBHOOK_EVENTS as readonly string[]).includes(name));
    return {
      id: row.id,
      name: row.name,
      urlOrigin: row.url_origin,
      format: row.format,
      events,
      hasSecret: row.secret_enc !== null,
      allowHttp: row.allow_http === 1,
      allNetworks: row.all_networks === 1,
      networkIds: row.all_networks === 1 ? [] : (JSON.parse(row.network_ids) as number[]).filter((id) => this.networkSite(id) !== undefined),
      sites: JSON.parse(row.sites) as string[],
      enabled: row.enabled === 1,
      lastDeliveryAt: row.last_delivery_at,
      lastDeliveryStatus: row.last_delivery_status,
      lastDeliveryMessage: row.last_delivery_message,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private nameTaken(name: string, id = 0): void {
    if (this.db.get("SELECT id FROM webhooks WHERE name = ? COLLATE NOCASE AND id <> ?", [name, id])) httpFail("conflict", "A webhook with that name already exists.");
  }

  /** A network's site, "" when it has none, or undefined when there is no such network. */
  private networkSite(id: number): string | undefined {
    return this.db.get<{ site: string }>("SELECT site FROM networks WHERE id = ?", [id])?.site;
  }

  /** The columns that say whose events it gets. */
  private limits(input: WebhookInput, now?: WebhookRow): [number, string, string] {
    const all = input.allNetworks ?? (input.networkIds ? false : now ? now.all_networks === 1 : true);
    const sites = input.sites ? JSON.stringify([...new Set(input.sites)]) : (now?.sites ?? "[]");
    if (all) return [1, "[]", sites];
    // Left out, they stay as they are: of deleted networks too, so that it never widens.
    if (!input.networkIds && now?.all_networks === 0) return [0, now.network_ids, sites];
    const ids = [...new Set(input.networkIds ?? [])];
    if (ids.length === 0) httpFail("invalid", "networkIds: Choose at least one network, or every network.");
    for (const id of ids) if (this.networkSite(id) === undefined) httpFail("invalid", `networkIds: Network ${id} does not exist.`);
    return [0, JSON.stringify(ids), sites];
  }

  create(input: WebhookInput): WebhookRow {
    this.nameTaken(input.name);
    const limits = this.limits(input);
    if (!input.url.trim()) httpFail("invalid", "url: Enter the endpoint's address.");
    const { url, origin } = checkWebhookUrl(input.url, input.allowHttp);
    return this.db.transaction(() => {
      const now = nowIso();
      const { lastInsertRowid: id } = this.db.run(
        `INSERT INTO webhooks (name, url_origin, format, events, allow_http, all_networks, network_ids, sites, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [input.name, origin, input.format, JSON.stringify(input.events), input.allowHttp ? 1 : 0, ...limits, input.enabled ? 1 : 0, now, now],
      );
      this.db.run("UPDATE webhooks SET url_enc = ?, secret_enc = ? WHERE id = ?", [
        this.box.encrypt(url, this.urlContext(id)),
        input.secret ? this.box.encrypt(input.secret, this.secretContext(id)) : null,
        id,
      ]);
      return this.byId(id)!;
    });
  }

  /** Change an endpoint. Returns what changed about its secrets, for the audit log. */
  update(id: number, input: WebhookInput): { row: WebhookRow; changed: string[] } {
    const existing = this.byId(id) ?? httpFail("not_found", "Webhook not found.");
    this.nameTaken(input.name, id);
    const limits = this.limits(input, existing);
    // The stored URL is checked again: turning plain HTTP off must not leave an http:// endpoint.
    const raw = input.url.trim() || (this.box.decryptOptional(existing.url_enc, this.urlContext(id)) ?? "");
    if (!raw) httpFail("invalid", "url: Enter the endpoint's address.");
    const { url, origin } = checkWebhookUrl(raw, input.allowHttp);
    const changed: string[] = [];
    this.db.transaction(() => {
      this.db.run("UPDATE webhooks SET name = ?, url_origin = ?, format = ?, events = ?, allow_http = ?, all_networks = ?, network_ids = ?, sites = ?, enabled = ?, updated_at = ? WHERE id = ?", [
        input.name,
        origin,
        input.format,
        JSON.stringify(input.events),
        input.allowHttp ? 1 : 0,
        ...limits,
        input.enabled ? 1 : 0,
        nowIso(),
        id,
      ]);
      if (input.url.trim()) {
        this.db.run("UPDATE webhooks SET url_enc = ? WHERE id = ?", [this.box.encrypt(url, this.urlContext(id)), id]);
        changed.push("address replaced");
      }
      if (input.secret) {
        this.db.run("UPDATE webhooks SET secret_enc = ? WHERE id = ?", [this.box.encrypt(input.secret, this.secretContext(id)), id]);
        changed.push("secret replaced");
      } else if (input.clearSecret && existing.secret_enc !== null) {
        this.db.run("UPDATE webhooks SET secret_enc = NULL WHERE id = ?", [id]);
        changed.push("secret removed");
      }
    });
    return { row: this.byId(id)!, changed };
  }

  delete(id: number): WebhookRow {
    const row = this.byId(id) ?? httpFail("not_found", "Webhook not found.");
    this.db.run("DELETE FROM webhooks WHERE id = ?", [id]);
    return row;
  }

  // --- deliveries -------------------------------------------------------------

  private toPublicDelivery(row: DeliveryRow): PublicDelivery {
    return {
      id: row.id,
      events: row.events ? row.events.split(",") : [],
      summary: row.summary,
      status: row.status,
      attempts: row.attempts,
      responseCode: row.response_code,
      error: row.error,
      nextAttemptAt: row.next_attempt_at,
      createdAt: row.created_at,
      deliveredAt: row.delivered_at,
      nerdgram: parseLinks(row.nerdgram),
    };
  }

  /** An endpoint's newest deliveries, newest first. */
  deliveries(webhookId: number): PublicDelivery[] {
    if (!this.byId(webhookId)) httpFail("not_found", "Webhook not found.");
    return this.db
      .all<DeliveryRow>("SELECT * FROM webhook_deliveries WHERE webhook_id = ? ORDER BY id DESC LIMIT ?", [webhookId, DELIVERIES_LISTED])
      .map((row) => this.toPublicDelivery(row));
  }

  /** Store one delivery for one endpoint, due now. */
  private enqueue(row: WebhookRow, batch: WebhookBatch): number {
    const now = nowIso();
    return this.db.transaction(() => {
      const { lastInsertRowid: id } = this.db.run(
        "INSERT INTO webhook_deliveries (webhook_id, payload, status, next_attempt_at, created_at) VALUES (?, '', 'pending', ?, ?)",
        [row.id, now, now],
      );
      const built = buildPayload(row.format, batch, id, now);
      this.db.run("UPDATE webhook_deliveries SET payload = ?, summary = ?, events = ?, nerdgram = ? WHERE id = ?", [
        built.body,
        built.summary.slice(0, 500),
        built.events,
        JSON.stringify(built.links),
        id,
      ]);
      return id;
    });
  }

  /**
   * Whether an event is one a limited webhook gets (#272). Its networks: the batch's, else those of the devices it is
   * about. Its sites: those of its devices, or the network's when it is about no device NerdPoll has. An event of no
   * network, such as a cluster node that goes offline, is the whole installation's: every webhook that chose it gets it.
   */
  private within(row: WebhookRow, batch: WebhookBatch, event: WebhookEvent): boolean {
    const sites = JSON.parse(row.sites) as string[];
    if (row.all_networks === 1 && sites.length === 0) return true;
    const about = event.deviceIds?.length ? event.deviceIds : event.device?.id ? [event.device.id] : [];
    const devices = about.flatMap((id) => this.db.get<{ network_id: number | null; site: string }>("SELECT network_id, site FROM devices WHERE id = ?", [id]) ?? []);
    const networks = batch.network ? [batch.network.id] : devices.flatMap((device) => device.network_id ?? []);
    if (networks.length === 0) return true;
    if (row.all_networks !== 1 && !networks.some((id) => (JSON.parse(row.network_ids) as number[]).includes(id))) return false;
    if (sites.length === 0) return true;
    const at = devices.length > 0 ? devices.map((device) => device.site) : networks.map((id) => this.networkSite(id) ?? "");
    return at.some((site) => sites.includes(site));
  }

  /**
   * Queue a batch for every enabled endpoint that asked for one of its events,
   * with only the events it asked for of its networks and sites, and start sending.
   */
  notify(batch: WebhookBatch): number {
    if (batch.events.length === 0) return 0;
    batch = this.withLinks(batch);
    let queued = 0;
    for (const row of this.list()) {
      if (row.enabled !== 1) continue;
      const wanted = new Set(JSON.parse(row.events) as string[]);
      const events = batch.events.filter((item) => wanted.has(item.event) && this.within(row, batch, item)).map(({ deviceIds: _deviceIds, ...item }) => item);
      if (events.length === 0) continue;
      this.enqueue(row, { ...batch, events });
      queued += 1;
    }
    if (queued > 0) this.kick();
    return queued;
  }

  /** Send what is due, unless a pass is already running; then that pass looks again. */
  kick(now?: number): void {
    this.#pump.kick(now);
  }

  /** Resolves when no delivery pass is running. */
  async idle(): Promise<void> {
    await this.#pump.idle();
  }

  stop(): void {
    this.#pump.stop();
  }

  /** Send every delivery whose time has come, oldest first. */
  private async deliverDue(now = Date.now()): Promise<void> {
    for (;;) {
      const due = this.db.all<DeliveryRow>(
        "SELECT * FROM webhook_deliveries WHERE status IN ('pending', 'retrying') AND next_attempt_at <= ? ORDER BY id LIMIT 20",
        [new Date(now).toISOString()],
      );
      if (due.length === 0 || this.#pump.stopped) return;
      for (const delivery of due) {
        if (this.#pump.stopped) return;
        await this.attempt(delivery, true, now);
      }
    }
  }

  /** One attempt at one delivery. Records the outcome on the delivery and its endpoint. */
  private async attempt(delivery: DeliveryRow, retry: boolean, now = Date.now()): Promise<PublicDelivery> {
    const webhook = this.byId(delivery.webhook_id);
    const attempts = delivery.attempts + 1;
    const finish = (status: DeliveryStatus, code: number | null, error: string, next: string | null) => {
      const at = nowIso();
      this.db.run("UPDATE webhook_deliveries SET status = ?, attempts = ?, response_code = ?, error = ?, next_attempt_at = ?, delivered_at = ? WHERE id = ?", [
        status,
        attempts,
        code,
        error.slice(0, 500),
        next,
        status === "delivered" ? at : null,
        delivery.id,
      ]);
      const message = status === "delivered" ? `Delivered${code ? `: HTTP ${code}` : ""}.` : error;
      this.db.run("UPDATE webhooks SET last_delivery_at = ?, last_delivery_status = ?, last_delivery_message = ? WHERE id = ?", [at, status, message.slice(0, 500), delivery.webhook_id]);
      if (status !== "delivered") logger.warn("Webhook delivery not delivered", { webhook: webhook?.name ?? "", status, attempts, httpStatus: code });
      return this.toPublicDelivery(this.db.get<DeliveryRow>("SELECT * FROM webhook_deliveries WHERE id = ?", [delivery.id])!);
    };
    if (!webhook) return finish("failed", null, "The endpoint was deleted.", null);
    if (retry && webhook.enabled !== 1) return finish("failed", null, "The endpoint is turned off.", null);
    let url: string | null;
    let secret: string | null;
    try {
      url = this.box.decryptOptional(webhook.url_enc, this.urlContext(webhook.id));
      secret = this.box.decryptOptional(webhook.secret_enc, this.secretContext(webhook.id));
    } catch {
      // The encryption key changed: a retry cannot help.
      return finish("failed", null, "The stored address or secret cannot be read with this encryption key. Enter them again in Edit.", null);
    }
    if (!url) return finish("failed", null, "The endpoint has no address.", null);

    const unix = Math.floor(Date.now() / 1000);
    const event = delivery.events.includes(",") ? "nerdpoll.events" : delivery.events || "nerdpoll.events";
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "User-Agent": "NerdPoll1337-Webhook",
      "X-NerdPoll-Event": event,
      "X-NerdPoll-Delivery": String(delivery.id),
      ...(secret ? { "X-NerdPoll-Signature": signature(secret, delivery.payload, unix) } : {}),
    };

    const result = await postOnce(url, headers, delivery.payload, this.timeoutMs);
    const next = outcome(result, attempts, retry, now);
    return finish(next.status, result.code, next.error, next.next);
  }

  /** Send a test delivery now, once, and say how it went. It is in the delivery log like any other. */
  async test(id: number): Promise<{ ok: boolean; message: string; delivery: PublicDelivery }> {
    const row = this.byId(id) ?? httpFail("not_found", "Webhook not found.");
    const deliveryId = this.enqueue(row, {
      network: null,
      run: null,
      // It links one diagram NerdGram holds, if there is one, so the endpoint shows how a link looks (#138).
      events: [{ event: "test", text: "Test delivery from NerdPoll1337: this endpoint is set up.", nerdgram: [this.sampleNerdgramLink?.() ?? null].filter((link) => link !== null) }],
    });
    // Out of the queue: a test is sent once, now.
    this.db.run("UPDATE webhook_deliveries SET next_attempt_at = NULL WHERE id = ?", [deliveryId]);
    const delivery = await this.attempt(this.db.get<DeliveryRow>("SELECT * FROM webhook_deliveries WHERE id = ?", [deliveryId])!, false);
    const ok = delivery.status === "delivered";
    return { ok, message: ok ? `Delivered: HTTP ${delivery.responseCode}.` : `Not delivered: ${delivery.error}`, delivery };
  }

  /** Delete finished deliveries older than `days`. */
  prune(days: number): number {
    const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
    return Number(this.db.run("DELETE FROM webhook_deliveries WHERE created_at < ? AND status IN ('delivered', 'failed')", [cutoff]).changes);
  }
}
