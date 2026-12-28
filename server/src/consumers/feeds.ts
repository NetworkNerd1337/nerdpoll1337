/**
 * HTTP feeds (#73): a general-purpose output. After a scan, NerdPoll posts
 * the network's topology document (#72, ./topology.ts) to each feed an
 * administrator set up for that network. A feed's address and signing secret
 * are SecretBox values; the API shows only the address's origin and whether a
 * secret is set.
 *
 * Sending, signing, and the retry schedule are ../delivery/send.ts, shared
 * with webhooks: one POST per attempt, with a timeout and no redirects, signed
 * when the feed has a secret; a network error, a timeout, 5xx, 408, or 429 is
 * retried after 1, 5, 30, and 120 minutes.
 *
 * A delivery keeps no body. Each attempt builds the network's topology as it
 * is then, so a retry sends the newest inventory, and the database holds no
 * copy of the network per delivery. A newer delivery of the same network
 * replaces one still waiting. A body over `gzipOverBytes` is gzip-compressed;
 * the signature is over the JSON text before compression.
 */
import { gzipSync } from "node:zlib";
import type { IdentifiedHosts } from "../ai/names.js";
import type { Database } from "../db/database.js";
import { nowIso } from "../db/database.js";
import { DeliveryPump, checkDestinationUrl, outcome, postOnce, signature, type DeliveryStatus } from "../delivery/send.js";
import type { DeviceStore } from "../devices/store.js";
import { errorSummary, httpFail } from "../http.js";
import { logger } from "../logger.js";
import type { NetworkStore } from "../networks/store.js";
import type { SecretBox } from "../security/secretBox.js";
import type { NerdgramLink } from "./store.js";
import { buildTopology } from "./topology.js";

export type FeedRow = {
  id: number;
  name: string;
  url_enc: string | null;
  url_origin: string;
  secret_enc: string | null;
  all_networks: number;
  /** JSON: number[]. */
  network_ids: string;
  allow_http: number;
  enabled: number;
  send_after_scans: number;
  omit_stale: number;
  last_delivery_at: string | null;
  last_delivery_status: string;
  last_delivery_message: string;
  created_at: string;
  updated_at: string;
};

export type PublicFeed = {
  id: number;
  name: string;
  /** Scheme, host, and port of the address. The rest of it is a secret. */
  urlOrigin: string;
  hasSecret: boolean;
  /** Every network, including ones added later. */
  allNetworks: boolean;
  /** The chosen networks that still exist, when allNetworks is false. */
  networkIds: number[];
  allowHttp: boolean;
  enabled: boolean;
  sendAfterScans: boolean;
  omitStale: boolean;
  lastDeliveryAt: string | null;
  lastDeliveryStatus: string;
  lastDeliveryMessage: string;
  createdAt: string;
  updatedAt: string;
};

export type FeedInput = {
  name: string;
  /** Required to create. Empty on update keeps the stored address. */
  url: string;
  /** Empty keeps the stored secret, unless clearSecret. */
  secret: string;
  clearSecret: boolean;
  allNetworks: boolean;
  networkIds: number[];
  allowHttp: boolean;
  enabled: boolean;
  sendAfterScans: boolean;
  omitStale: boolean;
};

export type FeedDeliveryKind = "scan" | "manual" | "test";
export type FeedDeliveryStatus = DeliveryStatus | "replaced";

type FeedDeliveryRow = {
  id: number;
  feed_id: number;
  kind: FeedDeliveryKind;
  network_id: number | null;
  network_name: string;
  status: FeedDeliveryStatus;
  attempts: number;
  response_code: number | null;
  error: string;
  devices: number | null;
  bytes: number | null;
  gzipped: number;
  next_attempt_at: string | null;
  created_at: string;
  delivered_at: string | null;
  /** When it was delivered, failed for good, or was replaced. */
  finished_at: string | null;
};

export type PublicFeedDelivery = {
  id: number;
  kind: FeedDeliveryKind;
  networkId: number | null;
  networkName: string;
  status: FeedDeliveryStatus;
  attempts: number;
  responseCode: number | null;
  error: string;
  /** Devices in the last body sent; null for a test or before the first attempt. */
  devices: number | null;
  /** Bytes of the last body sent, after compression. */
  bytes: number | null;
  gzipped: boolean;
  nextAttemptAt: string | null;
  createdAt: string;
  deliveredAt: string | null;
};

/** The body of Send test. A receiver should accept it and change nothing. */
export type FeedTestBody = { type: "nerdpoll.feed.test"; feed: string; createdAt: string; text: string };

const DEFAULT_TIMEOUT_MS = 30_000;
/** Bodies over this many bytes are gzip-compressed. */
export const GZIP_OVER_BYTES = 64 * 1024;
const DELIVERIES_LISTED = 50;
const TEST_TEXT = "Test delivery from NerdPoll1337: this feed is set up.";

/** A feed address: http(s) only, https unless plain HTTP is allowed, no user name or password. */
export function checkFeedUrl(raw: string, allowHttp: boolean): { url: string; origin: string } {
  return checkDestinationUrl(raw, allowHttp, "feed", "https://inventory.example.com/nerdpoll");
}

export class FeedStore {
  /** The diagrams NerdGram holds that draw a network (#138): each device of a delivery lists them. */
  nerdgramLinks?: (networkId: number) => NerdgramLink[];
  /** What hosts nobody polls were accepted as (#238). Set once AI identification exists. */
  identified?: () => IdentifiedHosts | undefined;
  /** How long one request may take. */
  timeoutMs = DEFAULT_TIMEOUT_MS;
  /** Bodies over this many bytes are gzip-compressed. */
  gzipOverBytes = GZIP_OVER_BYTES;
  /** Told of each delivery that ended, for the metrics (#50). Tests are not counted. */
  onFinished?: (feed: { id: number; created_at: string }, status: "delivered" | "failed") => void;
  /** Told of each delivery that failed for good, for webhooks (#42). */
  onFailed?: (feed: string, network: { id: number | null; name: string }, message: string) => void;
  readonly #pump = new DeliveryPump((now) => this.deliverDue(now), "Feed");

  constructor(
    private readonly db: Database,
    private readonly box: SecretBox,
    private readonly networks: NetworkStore,
    private readonly devices: DeviceStore,
  ) {}

  private urlContext = (id: number) => `feeds:${id}:url`;
  private secretContext = (id: number) => `feeds:${id}:secret`;

  byId(id: number): FeedRow | undefined {
    return this.db.get<FeedRow>("SELECT * FROM feeds WHERE id = ?", [id]);
  }

  list(): FeedRow[] {
    return this.db.all<FeedRow>("SELECT * FROM feeds ORDER BY name COLLATE NOCASE");
  }

  /** The chosen networks that still exist. */
  private chosen(row: FeedRow): number[] {
    return (JSON.parse(row.network_ids) as number[]).filter((id) => this.networks.byId(id) !== undefined);
  }

  /** Whether the feed takes a network. */
  covers(row: FeedRow, networkId: number): boolean {
    return row.all_networks === 1 || (JSON.parse(row.network_ids) as number[]).includes(networkId);
  }

  toPublic(row: FeedRow): PublicFeed {
    return {
      id: row.id,
      name: row.name,
      urlOrigin: row.url_origin,
      hasSecret: row.secret_enc !== null,
      allNetworks: row.all_networks === 1,
      networkIds: row.all_networks === 1 ? [] : this.chosen(row),
      allowHttp: row.allow_http === 1,
      enabled: row.enabled === 1,
      sendAfterScans: row.send_after_scans === 1,
      omitStale: row.omit_stale === 1,
      lastDeliveryAt: row.last_delivery_at,
      lastDeliveryStatus: row.last_delivery_status,
      lastDeliveryMessage: row.last_delivery_message,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private nameTaken(name: string, id = 0): void {
    if (this.db.get("SELECT id FROM feeds WHERE name = ? COLLATE NOCASE AND id <> ?", [name, id])) httpFail("conflict", "A feed with that name already exists.");
  }

  /** The networks to store: none for every network, otherwise at least one, each of which exists. */
  private networkColumn(input: FeedInput): string {
    if (input.allNetworks) return "[]";
    const ids = [...new Set(input.networkIds)];
    if (ids.length === 0) httpFail("invalid", "networkIds: Choose at least one network, or send every network.");
    for (const id of ids) if (!this.networks.byId(id)) httpFail("invalid", `networkIds: Network ${id} does not exist.`);
    return JSON.stringify(ids);
  }

  create(input: FeedInput): FeedRow {
    this.nameTaken(input.name);
    if (!input.url.trim()) httpFail("invalid", "url: Enter the address to send to.");
    const { url, origin } = checkFeedUrl(input.url, input.allowHttp);
    const networkIds = this.networkColumn(input);
    return this.db.transaction(() => {
      const now = nowIso();
      const { lastInsertRowid: id } = this.db.run(
        `INSERT INTO feeds (name, url_origin, all_networks, network_ids, allow_http, enabled, send_after_scans, omit_stale, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [input.name, origin, input.allNetworks ? 1 : 0, networkIds, input.allowHttp ? 1 : 0, input.enabled ? 1 : 0, input.sendAfterScans ? 1 : 0, input.omitStale ? 1 : 0, now, now],
      );
      this.db.run("UPDATE feeds SET url_enc = ?, secret_enc = ? WHERE id = ?", [
        this.box.encrypt(url, this.urlContext(id)),
        input.secret ? this.box.encrypt(input.secret, this.secretContext(id)) : null,
        id,
      ]);
      return this.byId(id)!;
    });
  }

  /** Change a feed. Returns what changed about its secrets, for the audit log. */
  update(id: number, input: FeedInput): { row: FeedRow; changed: string[] } {
    const existing = this.byId(id) ?? httpFail("not_found", "Feed not found.");
    this.nameTaken(input.name, id);
    // The stored address is checked again: turning plain HTTP off must not leave an http:// feed.
    const raw = input.url.trim() || (this.box.decryptOptional(existing.url_enc, this.urlContext(id)) ?? "");
    if (!raw) httpFail("invalid", "url: Enter the address to send to.");
    const { url, origin } = checkFeedUrl(raw, input.allowHttp);
    const networkIds = this.networkColumn(input);
    const changed: string[] = [];
    this.db.transaction(() => {
      this.db.run(
        "UPDATE feeds SET name = ?, url_origin = ?, all_networks = ?, network_ids = ?, allow_http = ?, enabled = ?, send_after_scans = ?, omit_stale = ?, updated_at = ? WHERE id = ?",
        [input.name, origin, input.allNetworks ? 1 : 0, networkIds, input.allowHttp ? 1 : 0, input.enabled ? 1 : 0, input.sendAfterScans ? 1 : 0, input.omitStale ? 1 : 0, nowIso(), id],
      );
      if (input.url.trim()) {
        this.db.run("UPDATE feeds SET url_enc = ? WHERE id = ?", [this.box.encrypt(url, this.urlContext(id)), id]);
        changed.push("address replaced");
      }
      if (input.secret) {
        this.db.run("UPDATE feeds SET secret_enc = ? WHERE id = ?", [this.box.encrypt(input.secret, this.secretContext(id)), id]);
        changed.push("secret replaced");
      } else if (input.clearSecret && existing.secret_enc !== null) {
        this.db.run("UPDATE feeds SET secret_enc = NULL WHERE id = ?", [id]);
        changed.push("secret removed");
      }
    });
    return { row: this.byId(id)!, changed };
  }

  delete(id: number): FeedRow {
    const row = this.byId(id) ?? httpFail("not_found", "Feed not found.");
    this.db.run("DELETE FROM feeds WHERE id = ?", [id]);
    return row;
  }

  // --- deliveries -------------------------------------------------------------

  private toPublicDelivery(row: FeedDeliveryRow): PublicFeedDelivery {
    return {
      id: row.id,
      kind: row.kind,
      networkId: row.network_id,
      networkName: row.network_name,
      status: row.status,
      attempts: row.attempts,
      responseCode: row.response_code,
      error: row.error,
      devices: row.devices,
      bytes: row.bytes,
      gzipped: row.gzipped === 1,
      nextAttemptAt: row.next_attempt_at,
      createdAt: row.created_at,
      deliveredAt: row.delivered_at,
    };
  }

  private delivery(id: number): FeedDeliveryRow {
    return this.db.get<FeedDeliveryRow>("SELECT * FROM feed_deliveries WHERE id = ?", [id])!;
  }

  /** A feed's newest deliveries, newest first. */
  deliveries(feedId: number): PublicFeedDelivery[] {
    if (!this.byId(feedId)) httpFail("not_found", "Feed not found.");
    return this.db
      .all<FeedDeliveryRow>("SELECT * FROM feed_deliveries WHERE feed_id = ? ORDER BY id DESC LIMIT ?", [feedId, DELIVERIES_LISTED])
      .map((row) => this.toPublicDelivery(row));
  }

  /**
   * Store one delivery of one network to one feed. A delivery of the same
   * network still waiting is replaced: this one sends the newer topology.
   * `due` null keeps it out of the queue, for a caller that sends it now.
   */
  private enqueue(feed: FeedRow, kind: FeedDeliveryKind, network: { id: number; name: string } | null, due: string | null): number {
    const now = nowIso();
    return this.db.transaction(() => {
      const { lastInsertRowid: id } = this.db.run(
        "INSERT INTO feed_deliveries (feed_id, kind, network_id, network_name, status, next_attempt_at, created_at) VALUES (?, ?, ?, ?, 'pending', ?, ?)",
        [feed.id, kind, network?.id ?? null, network?.name ?? "", due, now],
      );
      if (network) {
        this.db.run(
          `UPDATE feed_deliveries SET status = 'replaced', next_attempt_at = NULL, finished_at = ?, error = ?
           WHERE feed_id = ? AND network_id = ? AND id <> ? AND status IN ('pending', 'retrying')`,
          [now, `Replaced by delivery ${id}, which sends the newer topology.`, feed.id, network.id, id],
        );
      }
      return id;
    });
  }

  /** After a scan: queue the network for every enabled feed that sends after scans and takes it, and start sending. */
  afterScan(networkId: number): number {
    const network = this.networks.byId(networkId);
    if (!network) return 0;
    let queued = 0;
    for (const row of this.list()) {
      if (row.enabled !== 1 || row.send_after_scans !== 1 || !this.covers(row, networkId)) continue;
      this.enqueue(row, "scan", { id: network.id, name: network.name }, nowIso());
      queued += 1;
    }
    if (queued > 0) this.kick();
    return queued;
  }

  /**
   * Send now: every network the feed takes, or one of them, at once. A
   * delivery that fails with a server error or no answer goes on to the retry
   * schedule.
   */
  async sendNow(id: number, networkId?: number): Promise<{ ok: boolean; message: string; deliveries: PublicFeedDelivery[] }> {
    const row = this.byId(id) ?? httpFail("not_found", "Feed not found.");
    if (row.enabled !== 1) httpFail("conflict", "This feed is turned off.");
    let networks = this.networks.list().filter((network) => this.covers(row, network.id));
    if (networkId !== undefined) {
      const network = this.networks.byId(networkId) ?? httpFail("not_found", "Network not found.");
      if (!this.covers(row, network.id)) httpFail("invalid", `networkId: This feed does not send ${network.name}.`);
      networks = [network];
    }
    if (networks.length === 0) httpFail("invalid", "This feed has no network to send. Edit it and choose one.");
    const deliveries: PublicFeedDelivery[] = [];
    for (const network of networks) {
      const deliveryId = this.enqueue(row, "manual", { id: network.id, name: network.name }, null);
      deliveries.push(await this.attempt(this.delivery(deliveryId), true));
    }
    const failed = deliveries.filter((delivery) => delivery.status !== "delivered");
    const sent = deliveries.length - failed.length;
    const message =
      failed.length === 0
        ? `Sent ${sent} network${sent === 1 ? "" : "s"}.`
        : `Sent ${sent} of ${deliveries.length} networks. ${failed.map((delivery) => `${delivery.networkName}: ${delivery.error}`).join(" ")}`;
    return { ok: failed.length === 0, message, deliveries };
  }

  /** Send a test body now, once, and say how it went. It is in the delivery log like any other. */
  async test(id: number): Promise<{ ok: boolean; message: string; delivery: PublicFeedDelivery }> {
    const row = this.byId(id) ?? httpFail("not_found", "Feed not found.");
    const deliveryId = this.enqueue(row, "test", null, null);
    const delivery = await this.attempt(this.delivery(deliveryId), false);
    const ok = delivery.status === "delivered";
    return { ok, message: ok ? `Delivered: HTTP ${delivery.responseCode}.` : `Not delivered: ${delivery.error}`, delivery };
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
      const due = this.db.all<FeedDeliveryRow>(
        "SELECT * FROM feed_deliveries WHERE status IN ('pending', 'retrying') AND next_attempt_at <= ? ORDER BY id LIMIT 20",
        [new Date(now).toISOString()],
      );
      if (due.length === 0 || this.#pump.stopped) return;
      for (const delivery of due) {
        if (this.#pump.stopped) return;
        await this.attempt(delivery, true, now);
      }
    }
  }

  /** The body of a delivery: a test, or the network's topology as it is now. */
  private body(feed: FeedRow, delivery: FeedDeliveryRow): { json: string; devices: number | null } | { problem: string } {
    if (delivery.kind === "test") {
      const body: FeedTestBody = { type: "nerdpoll.feed.test", feed: feed.name, createdAt: nowIso(), text: TEST_TEXT };
      return { json: JSON.stringify(body), devices: null };
    }
    const network = delivery.network_id === null ? undefined : this.networks.byId(delivery.network_id);
    if (!network) return { problem: "The network was deleted." };
    if (!this.covers(feed, network.id)) return { problem: `The feed no longer sends ${network.name}.` };
    // The network's own "Leave stale devices out of outputs" applies to every feed as well.
    const topology = buildTopology(this.devices, [network], { omitStale: feed.omit_stale === 1 || network.omit_stale === 1, nerdgram: this.nerdgramLinks ?? (() => []), identified: this.identified?.() });
    return { json: JSON.stringify(topology), devices: topology.devices.length };
  }

  /** One attempt at one delivery. Records the outcome on the delivery and its feed. */
  private async attempt(delivery: FeedDeliveryRow, retry: boolean, now = Date.now()): Promise<PublicFeedDelivery> {
    const feed = this.byId(delivery.feed_id);
    const attempts = delivery.attempts + 1;
    let sent: { devices: number | null; bytes: number; gzipped: boolean } | null = null;
    const finish = (status: DeliveryStatus, code: number | null, error: string, next: string | null) => {
      const at = nowIso();
      this.db.run(
        `UPDATE feed_deliveries SET status = ?, attempts = ?, response_code = ?, error = ?, next_attempt_at = ?, delivered_at = ?, finished_at = ?,
         devices = COALESCE(?, devices), bytes = COALESCE(?, bytes), gzipped = COALESCE(?, gzipped) WHERE id = ?`,
        [
          status,
          attempts,
          code,
          error.slice(0, 500),
          next,
          status === "delivered" ? at : null,
          status === "retrying" ? null : at,
          sent?.devices ?? null,
          sent?.bytes ?? null,
          sent ? (sent.gzipped ? 1 : 0) : null,
          delivery.id,
        ],
      );
      const subject = delivery.kind === "test" ? "Test" : delivery.network_name;
      const message = status === "delivered" ? `${subject}: delivered${code ? `: HTTP ${code}` : ""}.` : `${subject}: ${error}`;
      this.db.run("UPDATE feeds SET last_delivery_at = ?, last_delivery_status = ?, last_delivery_message = ? WHERE id = ?", [at, status, message.slice(0, 500), delivery.feed_id]);
      if (status !== "delivered") logger.warn("Feed delivery not delivered", { feed: feed?.name ?? "", status, attempts, httpStatus: code });
      if (feed && delivery.kind !== "test" && (status === "delivered" || status === "failed")) {
        try {
          this.onFinished?.(feed, status);
          if (status === "failed") this.onFailed?.(feed.name, { id: delivery.network_id, name: delivery.network_name }, error);
        } catch (failure) {
          logger.warn("feed delivery not counted", { error: errorSummary(failure) });
        }
      }
      return this.toPublicDelivery(this.delivery(delivery.id));
    };
    if (!feed) return finish("failed", null, "The feed was deleted.", null);
    if (retry && feed.enabled !== 1) return finish("failed", null, "The feed is turned off.", null);
    let url: string | null;
    let secret: string | null;
    try {
      url = this.box.decryptOptional(feed.url_enc, this.urlContext(feed.id));
      secret = this.box.decryptOptional(feed.secret_enc, this.secretContext(feed.id));
    } catch {
      // The encryption key changed: a retry cannot help.
      return finish("failed", null, "The stored address or secret cannot be read with this encryption key. Enter them again in Edit.", null);
    }
    if (!url) return finish("failed", null, "The feed has no address.", null);

    let built: ReturnType<FeedStore["body"]>;
    try {
      built = this.body(feed, delivery);
    } catch (error) {
      logger.error("Feed body not built", { feed: feed.name, error: errorSummary(error) });
      return finish("failed", null, "NerdPoll could not build the topology. See the server log.", null);
    }
    if ("problem" in built) return finish("failed", null, built.problem, null);

    const text = Buffer.from(built.json, "utf8");
    const gzipped = text.length > this.gzipOverBytes;
    const payload = gzipped ? gzipSync(text) : text;
    sent = { devices: built.devices, bytes: payload.length, gzipped };
    const unix = Math.floor(Date.now() / 1000);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "User-Agent": "NerdPoll1337-Feed",
      "X-NerdPoll-Event": delivery.kind === "test" ? "test" : "topology",
      "X-NerdPoll-Delivery": String(delivery.id),
      ...(gzipped ? { "Content-Encoding": "gzip" } : {}),
      ...(secret ? { "X-NerdPoll-Signature": signature(secret, built.json, unix) } : {}),
    };
    const result = await postOnce(url, headers, payload, this.timeoutMs);
    const next = outcome(result, attempts, retry, now);
    return finish(next.status, result.code, next.error, next.next);
  }

  /** Delete finished deliveries older than `days`. */
  prune(days: number): number {
    const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
    return Number(this.db.run("DELETE FROM feed_deliveries WHERE created_at < ? AND status IN ('delivered', 'failed', 'replaced')", [cutoff]).changes);
  }
}
