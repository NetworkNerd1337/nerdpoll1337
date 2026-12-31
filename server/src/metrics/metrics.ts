// Prometheus metrics (#50), in the text exposition format 0.0.4, written by hand.
//
// Two kinds of numbers:
// - counters this process keeps from the events it sees (scans that finished,
//   NerdGram and NetBox syncs, feed deliveries, cloud collection errors). They start at zero when NerdPoll
//   starts; Prometheus's rate() and increase() allow for that.
// - gauges read from the database at each scrape (devices by status, the last
//   scan of each network, the last sync of each NerdGram or NetBox connection, the last delivery
//   of each feed), so they hold
//   across restarts.
// Counters are kept by network or connection id and creation time, and named at
// each scrape, so a renamed network keeps its counts, a deleted one drops out,
// and a new one that SQLite gives a deleted one's id starts from zero. No label holds
// a credential, an address, or a hostname: only network and connection names,
// which every signed-in user can already see. The crypto series (#91) are the
// exception: they name an endpoint's address and port and a certificate's
// subject and fingerprint, as Crypto inventory shows them to every user.

import type { HttpsStatus } from "../https/service.js";
import type { SnapshotCounts } from "../crypto/snapshots.js";
import type { AppConfig } from "../config.js";
import type { Database } from "../db/database.js";
import { MESSAGE_RESULTS, type MessageStatus } from "../messages/service.js";

export const METRICS_CONTENT_TYPE = "text/plain; version=0.0.4; charset=utf-8";

/** Upper bounds, in seconds, of the scan duration histogram's buckets. */
export const SCAN_DURATION_BUCKETS = [1, 5, 15, 30, 60, 120, 300, 600, 1800, 3600];

/** Findings by severity (#91), worked out by the caller for one network. */
export type CryptoMetricsSource = { findings: (networkId: number) => Record<"critical" | "high" | "medium" | "low", number> };

/** This node in its cluster (#166). `nodes` is what the master knows of each node; the others know only themselves. */
export type ClusterMetrics = {
  name: string;
  node: string;
  role: "master" | "standby" | "slave";
  nodes: { name: string; role: "master" | "standby" | "slave"; online: boolean; reads: number; done: number }[];
  /** On the masters, with an HA master: how its copy stands. */
  copy: { inStep: boolean; behindSeconds: number | null } | null;
  /** On the HA master and a slave. */
  masterReachable: boolean | null;
};
/** The role label, in the words of the Cluster page. */
const ROLE_LABEL = { master: "master", standby: "ha_master", slave: "slave" } as const;

const SEVERITIES = ["critical", "high", "medium", "low"] as const;

export type ScanResult = "completed" | "failed" | "cancelled";
export type SyncResult = "ok" | "partial" | "failed";
export type FeedResult = "delivered" | "failed";
const SCAN_RESULTS: ScanResult[] = ["completed", "failed", "cancelled"];
const SYNC_RESULTS: SyncResult[] = ["ok", "partial", "failed"];
const FEED_RESULTS: FeedResult[] = ["delivered", "failed"];
const DEVICE_STATUSES = ["up", "reachable", "unreachable"] as const;

type ScanCounts = { results: Record<ScanResult, number>; buckets: number[]; sum: number; count: number };

/** What a finished scan tells the metrics. */
export type FinishedScan = {
  networkId: number;
  /** The network's created_at: SQLite reuses the id of the newest row once it is deleted. */
  networkCreatedAt: string;
  status: ScanResult;
  /** How long it ran; null when it never started (cancelled while queued). */
  seconds: number | null;
  /** For a cloud network: whether the scan failed or left a scope unread, and how many scopes it could not read. */
  cloud?: { failed: boolean; unread: number };
};

export class Metrics {
  // Keyed by rowKey(id, created_at).
  readonly #scans = new Map<string, ScanCounts>();
  readonly #syncs = new Map<string, Record<SyncResult, number>>();
  readonly #feeds = new Map<string, Record<FeedResult, number>>();
  readonly #netbox = new Map<string, Record<SyncResult, number>>();
  readonly #cloudErrors = new Map<string, number>();
  readonly #scopesUnread = new Map<string, number>();

  scanFinished(scan: FinishedScan): void {
    const key = rowKey(scan.networkId, scan.networkCreatedAt);
    let counts = this.#scans.get(key);
    if (!counts) {
      counts = { results: { completed: 0, failed: 0, cancelled: 0 }, buckets: SCAN_DURATION_BUCKETS.map(() => 0), sum: 0, count: 0 };
      this.#scans.set(key, counts);
    }
    counts.results[scan.status] += 1;
    if (scan.seconds !== null) {
      const ran = Math.max(0, scan.seconds);
      SCAN_DURATION_BUCKETS.forEach((bound, i) => {
        if (ran <= bound) counts.buckets[i]! += 1;
      });
      counts.sum = millis(counts.sum + ran);
      counts.count += 1;
    }
    // A cancelled cloud scan says nothing about the account.
    if (scan.cloud && scan.status !== "cancelled") {
      this.#scopesUnread.set(key, scan.cloud.unread);
      if (scan.cloud.failed || scan.cloud.unread > 0) this.#cloudErrors.set(key, (this.#cloudErrors.get(key) ?? 0) + 1);
    }
  }

  syncFinished(consumerId: number, consumerCreatedAt: string, result: SyncResult): void {
    const key = rowKey(consumerId, consumerCreatedAt);
    const counts = this.#syncs.get(key) ?? { ok: 0, partial: 0, failed: 0 };
    counts[result] += 1;
    this.#syncs.set(key, counts);
  }

  /** A feed delivery (#73) that ended: delivered, or failed for good. Tests are not counted. */
  feedFinished(feedId: number, feedCreatedAt: string, result: FeedResult): void {
    const key = rowKey(feedId, feedCreatedAt);
    const counts = this.#feeds.get(key) ?? { delivered: 0, failed: 0 };
    counts[result] += 1;
    this.#feeds.set(key, counts);
  }

  /** A NetBox sync (#119) that wrote, or tried to: ok, partial (NetBox refused objects), or failed. Dry runs are not counted. */
  netboxFinished(connectionId: number, connectionCreatedAt: string, result: SyncResult): void {
    const key = rowKey(connectionId, connectionCreatedAt);
    const counts = this.#netbox.get(key) ?? { ok: 0, partial: 0, failed: 0 };
    counts[result] += 1;
    this.#netbox.set(key, counts);
  }

  /** Forget the counts of networks, connections, and feeds that no longer exist. */
  #prune(networks: Set<string>, consumers: Set<string>, feeds: Set<string>, netbox: Set<string>): void {
    for (const map of [this.#scans, this.#cloudErrors, this.#scopesUnread]) for (const key of map.keys()) if (!networks.has(key)) map.delete(key);
    for (const key of this.#syncs.keys()) if (!consumers.has(key)) this.#syncs.delete(key);
    for (const key of this.#feeds.keys()) if (!feeds.has(key)) this.#feeds.delete(key);
    for (const key of this.#netbox.keys()) if (!netbox.has(key)) this.#netbox.delete(key);
  }

  /** The whole exposition, for one scrape. */
  render(db: Database, config: Pick<AppConfig, "version" | "commit" | "install">, crypto?: CryptoMetricsSource, inCharge = true, cluster: ClusterMetrics | null = null, https: Pick<HttpsStatus, "on" | "certificate"> | null = null, messages: Pick<MessageStatus, "listeners" | "counts" | "scans"> | null = null): string {
    const out = new Exposition();
    const networks = db
      .all<{ id: number; name: string; kind: string; created_at: string }>("SELECT id, name, kind, created_at FROM networks ORDER BY name COLLATE NOCASE, id")
      .map((network) => ({ ...network, key: rowKey(network.id, network.created_at) }));
    const cloud = networks.filter((network) => network.kind !== "devices");

    out.family("nerdpoll_build_info", "gauge", "The running NerdPoll's version, git commit, and install type.");
    out.sample("nerdpoll_build_info", { version: config.version, commit: config.commit, install: config.install }, 1);

    // Distributed nodes (#166).
    out.family("nerdpoll_active", "gauge", "1 if this NerdPoll is in charge: one on its own, or the master of a cluster. 0 on an HA master and on a slave.");
    out.sample("nerdpoll_active", {}, inCharge ? 1 : 0);
    if (cluster) {
      out.family("nerdpoll_cluster_info", "gauge", "The cluster this NerdPoll is in, its name there, and its role: master, ha_master, or slave.");
      out.sample("nerdpoll_cluster_info", { cluster: cluster.name, node: cluster.node, role: ROLE_LABEL[cluster.role] }, 1);
      if (cluster.masterReachable !== null) {
        out.family("nerdpoll_cluster_master_reachable", "gauge", "On an HA master and a slave: 1 if the master answers this node, 0 if not.");
        out.sample("nerdpoll_cluster_master_reachable", {}, cluster.masterReachable ? 1 : 0);
      }
      if (cluster.nodes.length > 0) {
        out.family("nerdpoll_cluster_node_online", "gauge", "On the master: 1 for each node that answers and runs the master's version, 0 for one that does not.");
        out.family("nerdpoll_cluster_node_reads", "gauge", "On the master: the reads each node has under way.");
        out.family("nerdpoll_cluster_node_reads_total", "counter", "On the master: the reads each node finished since the master started.");
        for (const node of cluster.nodes) {
          out.sample("nerdpoll_cluster_node_online", { node: node.name, role: ROLE_LABEL[node.role] }, node.online ? 1 : 0);
          out.sample("nerdpoll_cluster_node_reads", { node: node.name }, node.reads);
          out.sample("nerdpoll_cluster_node_reads_total", { node: node.name }, node.done);
        }
      }
      if (cluster.copy) {
        out.family("nerdpoll_cluster_copy_in_step", "gauge", "On both masters: 1 if the HA master's copy is up to date, 0 if not.");
        out.sample("nerdpoll_cluster_copy_in_step", {}, cluster.copy.inStep ? 1 : 0);
        if (cluster.copy.behindSeconds !== null) {
          out.family("nerdpoll_cluster_copy_behind_seconds", "gauge", "On both masters: how old the oldest change is that the HA master's copy does not have.");
          out.sample("nerdpoll_cluster_copy_behind_seconds", {}, millis(cluster.copy.behindSeconds));
        }
      }
    }

    out.family("nerdpoll_network_info", "gauge", "Each network and its kind: devices, unifi, meraki, mist, aruba_central, catalyst_center, vcenter, proxmox, aws, azure, or gcp.");
    for (const network of networks) out.sample("nerdpoll_network_info", { network: network.name, kind: network.kind }, 1);

    // Devices, from the inventory. A device whose network was deleted has an empty network label.
    const names = new Map(networks.map((network) => [network.id, network.name]));
    const nameOf = (id: number | null) => (id === null ? "" : (names.get(id) ?? ""));
    const devices = new Map<string, Record<string, number>>();
    for (const network of networks) devices.set(network.name, { up: 0, reachable: 0, unreachable: 0 });
    const stale = new Map<string, number>(networks.map((network) => [network.name, 0]));
    for (const row of db.all<{ network_id: number | null; status: string; total: number; stale: number }>(
      "SELECT network_id, status, COUNT(*) AS total, COUNT(stale_since) AS stale FROM devices GROUP BY network_id, status",
    )) {
      const name = nameOf(row.network_id);
      const counts = devices.get(name) ?? { up: 0, reachable: 0, unreachable: 0 };
      counts[row.status] = (counts[row.status] ?? 0) + row.total;
      devices.set(name, counts);
      stale.set(name, (stale.get(name) ?? 0) + row.stale);
    }
    out.family("nerdpoll_devices", "gauge", "Devices in the inventory, by network and status: up, reachable (answers TCP only), or unreachable.");
    for (const [name, counts] of devices) for (const status of DEVICE_STATUSES) out.sample("nerdpoll_devices", { network: name, status }, counts[status] ?? 0);
    out.family("nerdpoll_devices_stale", "gauge", "Devices marked stale: no answer for longer than their network's Stale after.");
    for (const [name, count] of stale) out.sample("nerdpoll_devices_stale", { network: name }, count);

    // Scans.
    const active = new Map(db.all<{ status: string; total: number }>("SELECT status, COUNT(*) AS total FROM scan_runs WHERE status IN ('queued', 'running') GROUP BY status").map((row) => [row.status, row.total]));
    out.family("nerdpoll_scans", "gauge", "Scans queued or running now.");
    for (const status of ["queued", "running"]) out.sample("nerdpoll_scans", { status }, active.get(status) ?? 0);

    out.family("nerdpoll_scans_total", "counter", "Scans that finished since NerdPoll started, by network and result.");
    for (const network of networks) {
      const counts = this.#scans.get(network.key);
      for (const status of SCAN_RESULTS) out.sample("nerdpoll_scans_total", { network: network.name, status }, counts?.results[status] ?? 0);
    }
    out.family("nerdpoll_scan_duration_seconds", "histogram", "How long scans ran, since NerdPoll started. A scan cancelled before it started is not counted.");
    for (const network of networks) {
      const counts = this.#scans.get(network.key);
      SCAN_DURATION_BUCKETS.forEach((bound, i) => out.sample("nerdpoll_scan_duration_seconds_bucket", { network: network.name, le: String(bound) }, counts?.buckets[i] ?? 0));
      out.sample("nerdpoll_scan_duration_seconds_bucket", { network: network.name, le: "+Inf" }, counts?.count ?? 0);
      out.sample("nerdpoll_scan_duration_seconds_sum", { network: network.name }, counts?.sum ?? 0);
      out.sample("nerdpoll_scan_duration_seconds_count", { network: network.name }, counts?.count ?? 0);
    }

    // Traps and syslog as a reason to read a device again (#309).
    if (messages) {
      out.family("nerdpoll_device_messages_listening", "gauge", "1 if NerdPoll listens for SNMP traps or syslog, 0 if its port could not be opened. Absent while it is off.");
      out.family("nerdpoll_device_messages_total", "counter", "SNMP traps and syslog messages received since NerdPoll started, by what came of them: rescan, ignored, unknown, or dropped.");
      out.family("nerdpoll_device_message_scans_total", "counter", "Scans of single devices that messages started, since NerdPoll started.");
      for (const protocol of ["trap", "syslog"] as const) {
        const { state } = messages.listeners[protocol];
        if (state !== "off") out.sample("nerdpoll_device_messages_listening", { protocol }, state === "open" ? 1 : 0);
        for (const result of MESSAGE_RESULTS) out.sample("nerdpoll_device_messages_total", { protocol, result }, messages.counts[protocol][result]);
      }
      out.sample("nerdpoll_device_message_scans_total", {}, messages.scans);
    }

    // The last scan of each network, from scan history, so it holds across restarts.
    const last = new Map(
      db
        .all<{ network_id: number; status: string }>(
          `SELECT network_id, status FROM scan_runs WHERE id IN (
             SELECT MAX(id) FROM scan_runs WHERE only_devices = '' AND status IN ('completed', 'failed') GROUP BY network_id)`,
        )
        .map((row) => [row.network_id, row.status]),
    );
    const good = new Map(
      db
        .all<{ network_id: number; started_at: string | null; finished_at: string | null }>(
          `SELECT network_id, started_at, finished_at FROM scan_runs WHERE id IN (
             SELECT MAX(id) FROM scan_runs WHERE only_devices = '' AND status = 'completed' GROUP BY network_id)`,
        )
        .map((row) => [row.network_id, { started: epochSeconds(row.started_at), finished: epochSeconds(row.finished_at) }]),
    );
    out.family("nerdpoll_last_scan_success", "gauge", "1 if the network's last scan that completed or failed completed, 0 if it failed. Absent before its first scan.");
    out.family("nerdpoll_last_successful_scan_timestamp_seconds", "gauge", "When the network's last completed scan finished, in seconds since the Unix epoch.");
    out.family("nerdpoll_last_scan_duration_seconds", "gauge", "How long the network's last completed scan ran.");
    for (const network of networks) {
      const status = last.get(network.id);
      if (status) out.sample("nerdpoll_last_scan_success", { network: network.name }, status === "completed" ? 1 : 0);
      const run = good.get(network.id);
      if (!run || run.finished === null) continue;
      out.sample("nerdpoll_last_successful_scan_timestamp_seconds", { network: network.name }, run.finished);
      if (run.started !== null) out.sample("nerdpoll_last_scan_duration_seconds", { network: network.name }, millis(Math.max(0, run.finished - run.started)));
    }

    // Cloud collection.
    out.family("nerdpoll_cloud_collection_errors_total", "counter", "Cloud scans since NerdPoll started that failed or could not read a region, subscription, or project.");
    for (const network of cloud) out.sample("nerdpoll_cloud_collection_errors_total", { network: network.name, provider: network.kind }, this.#cloudErrors.get(network.key) ?? 0);
    out.family("nerdpoll_cloud_scopes_unread", "gauge", "Regions, subscriptions, projects, sites, or organizations the network's last cloud or controller scan since NerdPoll started could not read.");
    for (const network of cloud) {
      const unread = this.#scopesUnread.get(network.key);
      if (unread !== undefined) out.sample("nerdpoll_cloud_scopes_unread", { network: network.name, provider: network.kind }, unread);
    }

    // NerdGram connections.
    const consumers = db
      .all<{ id: number; name: string; created_at: string; last_sync_at: string | null; last_sync_status: string }>(
        "SELECT id, name, created_at, last_sync_at, last_sync_status FROM consumers ORDER BY name COLLATE NOCASE, id",
      )
      .map((consumer) => ({ ...consumer, key: rowKey(consumer.id, consumer.created_at) }));
    const feeds = db
      .all<{ id: number; name: string; created_at: string }>("SELECT id, name, created_at FROM feeds ORDER BY name COLLATE NOCASE, id")
      .map((feed) => ({ ...feed, key: rowKey(feed.id, feed.created_at) }));
    const netbox = db
      .all<{ id: number; name: string; created_at: string; last_sync_at: string | null; last_sync_status: string }>(
        "SELECT id, name, created_at, last_sync_at, last_sync_status FROM netbox_connections ORDER BY name COLLATE NOCASE, id",
      )
      .map((connection) => ({ ...connection, key: rowKey(connection.id, connection.created_at) }));
    this.#prune(
      new Set(networks.map((network) => network.key)),
      new Set(consumers.map((consumer) => consumer.key)),
      new Set(feeds.map((feed) => feed.key)),
      new Set(netbox.map((connection) => connection.key)),
    );
    out.family("nerdpoll_consumer_syncs_total", "counter", "Syncs to each NerdGram connection since NerdPoll started, by result: ok, partial (some networks failed), or failed (every network failed). A network skipped for having no devices counts as sent.");
    for (const consumer of consumers) {
      const counts = this.#syncs.get(consumer.key);
      for (const result of SYNC_RESULTS) out.sample("nerdpoll_consumer_syncs_total", { consumer: consumer.name, result }, counts?.[result] ?? 0);
    }
    out.family("nerdpoll_consumer_last_sync_success", "gauge", "1 if the connection's last sync sent every network, 0 if any failed. Absent before its first sync.");
    out.family("nerdpoll_consumer_last_sync_timestamp_seconds", "gauge", "When the connection last synced, in seconds since the Unix epoch.");
    for (const consumer of consumers) {
      const at = epochSeconds(consumer.last_sync_at);
      if (at === null || !consumer.last_sync_status) continue;
      out.sample("nerdpoll_consumer_last_sync_success", { consumer: consumer.name }, consumer.last_sync_status === "ok" ? 1 : 0);
      out.sample("nerdpoll_consumer_last_sync_timestamp_seconds", { consumer: consumer.name }, at);
    }

    // HTTP feeds (#73). The last delivery is the newest one that ended, not counting tests.
    out.family("nerdpoll_feed_deliveries_total", "counter", "Deliveries to each HTTP feed since NerdPoll started that ended, by result: delivered, or failed after its last retry. Tests are not counted.");
    for (const feed of feeds) {
      const counts = this.#feeds.get(feed.key);
      for (const result of FEED_RESULTS) out.sample("nerdpoll_feed_deliveries_total", { feed: feed.name, result }, counts?.[result] ?? 0);
    }
    const lastFeed = new Map(
      db
        .all<{ feed_id: number; status: string; at: string }>(
          `SELECT feed_id, status, finished_at AS at FROM feed_deliveries
           WHERE id IN (SELECT MAX(id) FROM feed_deliveries WHERE kind <> 'test' AND status IN ('delivered', 'failed') GROUP BY feed_id)`,
        )
        .map((row) => [row.feed_id, row]),
    );
    out.family("nerdpoll_feed_last_delivery_success", "gauge", "1 if the feed's last delivery that ended was delivered, 0 if it failed. Absent before its first.");
    out.family("nerdpoll_feed_last_delivery_timestamp_seconds", "gauge", "When the feed's last delivery that ended was delivered or gave up, in seconds since the Unix epoch.");
    for (const feed of feeds) {
      const row = lastFeed.get(feed.id);
      const at = epochSeconds(row?.at ?? null);
      if (!row || at === null) continue;
      out.sample("nerdpoll_feed_last_delivery_success", { feed: feed.name }, row.status === "delivered" ? 1 : 0);
      out.sample("nerdpoll_feed_last_delivery_timestamp_seconds", { feed: feed.name }, at);
    }

    // NetBox connections (#119). Dry runs are neither counted nor the last sync.
    out.family("nerdpoll_netbox_syncs_total", "counter", "Syncs to each NetBox connection since NerdPoll started, by result: ok, partial (NetBox refused some objects), or failed (the sync could not run). Dry runs are not counted.");
    for (const connection of netbox) {
      const counts = this.#netbox.get(connection.key);
      for (const result of SYNC_RESULTS) out.sample("nerdpoll_netbox_syncs_total", { connection: connection.name, result }, counts?.[result] ?? 0);
    }
    out.family("nerdpoll_netbox_last_sync_success", "gauge", "1 if the connection's last sync wrote everything, 0 if NetBox refused objects or the sync could not run. Absent before its first sync.");
    out.family("nerdpoll_netbox_last_sync_timestamp_seconds", "gauge", "When the connection last synced, in seconds since the Unix epoch.");
    for (const connection of netbox) {
      const at = epochSeconds(connection.last_sync_at);
      if (at === null || !connection.last_sync_status) continue;
      out.sample("nerdpoll_netbox_last_sync_success", { connection: connection.name }, connection.last_sync_status === "ok" ? 1 : 0);
      out.sample("nerdpoll_netbox_last_sync_timestamp_seconds", { connection: connection.name }, at);
    }

    // HTTPS (#218): this NerdPoll's own certificate.
    out.family("nerdpoll_https_enabled", "gauge", "1 while this NerdPoll takes HTTPS only, 0 while it takes plain HTTP.");
    out.sample("nerdpoll_https_enabled", {}, https?.on ? 1 : 0);
    out.family("nerdpoll_https_certificate_expiry_timestamp_seconds", "gauge", "When the HTTPS certificate of this NerdPoll expires, in seconds since the Unix epoch, by SHA-256 fingerprint and subject. No sample without a certificate.");
    if (https?.certificate) {
      const { fingerprint, name, notAfter } = https.certificate;
      out.sample("nerdpoll_https_certificate_expiry_timestamp_seconds", { fingerprint, subject: name }, Date.parse(notAfter) / 1000);
    }

    // The crypto inventory (#91): every certificate each endpoint sends, and findings by severity.
    out.family(
      "nerdpoll_crypto_certificate_expiry_timestamp_seconds",
      "gauge",
      "When a certificate an endpoint sends expires, in seconds since the Unix epoch, by network, endpoint (address:port, with /udp for DTLS and QUIC), its place in the chain (0 is the server's own), SHA-256 fingerprint, and subject.",
    );
    for (const row of db.all<{ network: string; address: string; port: number; transport: string; position: number; fingerprint: string; subject_cn: string; subject: string; not_after: string }>(
      `SELECT n.name AS network, e.address, e.port, e.transport, ec.position, c.fingerprint, c.subject_cn, c.subject, c.not_after
       FROM crypto_endpoint_certificates ec
       JOIN crypto_endpoints e ON e.id = ec.endpoint_id
       JOIN networks n ON n.id = e.network_id
       JOIN crypto_certificates c ON c.id = ec.certificate_id
       ORDER BY n.name COLLATE NOCASE, e.address, e.port, e.transport, ec.position`,
    )) {
      const at = epochSeconds(row.not_after);
      if (at === null) continue;
      // A DTLS (#93) or QUIC (#332) endpoint is marked /udp, so it never shares its labels with TLS on the same port.
      const endpoint = `${row.address.includes(":") ? `[${row.address}]` : row.address}:${row.port}${row.transport === "udp" ? "/udp" : ""}`;
      out.sample(
        "nerdpoll_crypto_certificate_expiry_timestamp_seconds",
        { network: row.network, endpoint, chain_position: String(row.position), fingerprint: row.fingerprint, subject: row.subject_cn || row.subject },
        at,
      );
    }
    if (crypto) {
      out.family("nerdpoll_crypto_findings", "gauge", "Crypto findings now, by network and severity: critical, high, medium, or low. The same as the Findings tab of Crypto inventory.");
      for (const network of networks.filter((item) => item.kind === "devices")) {
        const counts = crypto.findings(network.id);
        for (const severity of SEVERITIES) out.sample("nerdpoll_crypto_findings", { network: network.name, severity }, counts[severity]);
      }
    }

    // The CBOM after each network's last crypto scan (#188): the counts its newest snapshot holds.
    const snapshots = db.all<{ network: string; taken_at: string; counts: string }>(
      "SELECT n.name AS network, s.taken_at, s.counts FROM crypto_snapshots s JOIN networks n ON n.id = s.network_id WHERE s.id IN (SELECT MAX(id) FROM crypto_snapshots GROUP BY network_id) ORDER BY n.name COLLATE NOCASE",
    ).map((row) => ({ network: row.network, at: epochSeconds(row.taken_at), counts: JSON.parse(row.counts) as SnapshotCounts }));
    out.family("nerdpoll_cbom_assets", "gauge", "Assets in the CBOM at its last snapshot, by network and quantum status: weak (broken today), vulnerable, partly (post-quantum key exchange alone), safe, or unknown.");
    for (const { network, counts } of snapshots) for (const [quantum, value] of Object.entries(counts.assets)) out.sample("nerdpoll_cbom_assets", { network, quantum }, value);
    out.family("nerdpoll_cbom_endpoints", "gauge", "Endpoints with TLS, SSH, or IKE at the last CBOM snapshot, by network.");
    for (const { network, counts } of snapshots) out.sample("nerdpoll_cbom_endpoints", { network }, counts.endpoints);
    out.family("nerdpoll_cbom_post_quantum_endpoints", "gauge", "Endpoints that take post-quantum key exchange at the last CBOM snapshot, by network.");
    for (const { network, counts } of snapshots) out.sample("nerdpoll_cbom_post_quantum_endpoints", { network }, counts.postQuantum);
    out.family("nerdpoll_cbom_policy_endpoints", "gauge", "Endpoints by how they stood against each policy (nist, cnsa, own) at the last CBOM snapshot: meets, partly (once something is off), or fails.");
    for (const { network, counts } of snapshots) {
      for (const [policy, tally] of Object.entries(counts.policies)) {
        if (tally) for (const [state, value] of Object.entries(tally)) out.sample("nerdpoll_cbom_policy_endpoints", { network, policy, state }, value);
      }
    }
    out.family("nerdpoll_cbom_snapshot_timestamp_seconds", "gauge", "When the last CBOM snapshot was taken, in seconds since the Unix epoch, by network.");
    for (const { network, at } of snapshots) if (at !== null) out.sample("nerdpoll_cbom_snapshot_timestamp_seconds", { network }, at);

    // The process.
    const cpu = process.cpuUsage();
    out.family("process_start_time_seconds", "gauge", "When the process started, in seconds since the Unix epoch.");
    out.sample("process_start_time_seconds", {}, Math.floor(performance.timeOrigin / 1000));
    out.family("process_resident_memory_bytes", "gauge", "Resident memory size in bytes.");
    out.sample("process_resident_memory_bytes", {}, process.memoryUsage.rss());
    out.family("process_cpu_seconds_total", "counter", "User and system CPU time spent, in seconds.");
    out.sample("process_cpu_seconds_total", {}, (cpu.user + cpu.system) / 1e6);
    return out.text();
  }
}

/** Seconds since the epoch of an ISO time, or null. */
function epochSeconds(iso: string | null): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms / 1000;
}

/** Network and connection ids are unique only among rows that exist: key the counts by creation time too. */
function rowKey(id: number, createdAt: string): string {
  return `${id}@${createdAt}`;
}

/** Seconds, rounded to the millisecond the stored times have. */
function millis(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** A label value, escaped as the text format requires: backslash, double quote, and line feed. */
export function escapeLabel(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

function formatValue(value: number): string {
  if (Number.isNaN(value)) return "NaN";
  if (value === Infinity) return "+Inf";
  if (value === -Infinity) return "-Inf";
  return String(value);
}

/**
 * Builds the text. Families are written in the order they are declared, each
 * once, with every sample of a family after its HELP and TYPE lines.
 */
class Exposition {
  readonly #families = new Map<string, string[]>();
  readonly #owner = new Map<string, string>();

  family(name: string, type: "counter" | "gauge" | "histogram", help: string): void {
    this.#families.set(name, [`# HELP ${name} ${help.replace(/\\/g, "\\\\").replace(/\n/g, "\\n")}`, `# TYPE ${name} ${type}`]);
    if (type === "histogram") for (const suffix of ["_bucket", "_sum", "_count"]) this.#owner.set(`${name}${suffix}`, name);
  }

  sample(name: string, labels: Record<string, string>, value: number): void {
    const lines = this.#families.get(this.#owner.get(name) ?? name);
    if (!lines) throw new Error(`metric ${name} has no family`);
    const pairs = Object.entries(labels).map(([key, labelValue]) => `${key}="${escapeLabel(labelValue)}"`);
    lines.push(`${name}${pairs.length > 0 ? `{${pairs.join(",")}}` : ""} ${formatValue(value)}`);
  }

  text(): string {
    return `${[...this.#families.values()].flat().join("\n")}\n`;
  }
}
