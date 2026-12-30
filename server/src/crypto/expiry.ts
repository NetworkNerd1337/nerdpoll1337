/**
 * The `crypto.certificate_expiring` webhook event (#91): tells each network
 * once when a certificate its endpoints send comes within the expiry warning
 * (Settings & outputs, Crypto scans, 30 days by default), and once more when it
 * has expired. What was told is kept in crypto_certificate_warnings, so a
 * restart or the next crypto scan does not tell it again; a renewed
 * certificate has a new fingerprint, so it starts afresh.
 *
 * It runs after each crypto scan, on every scheduler tick, and when the
 * warning's days change, from stored data only: it reads nothing from a device.
 */
import type { Database } from "../db/database.js";
import { ownerSql } from "../devices/addresses.js";
import type { SettingsStore } from "../settings/store.js";
import type { WebhookBatch, WebhookEvent } from "../webhooks/events.js";

const DAY = 86_400_000;
/** The endpoints an event names before it says how many more. */
const PLACES_NAMED = 3;

type Row = {
  id: number;
  subject_cn: string;
  subject: string;
  fingerprint: string;
  not_after: string;
  network_id: number;
  network_name: string;
};

type Place = { address: string; port: number; transport: string; device_id: number | null; device_name: string | null };

export type ExpiryDeps = { db: Database; settings: SettingsStore; notify: (batch: WebhookBatch) => void };

export class CertificateExpiry {
  constructor(private readonly deps: ExpiryDeps) {}

  /** Tell what came within the warning or expired since it was last told. Returns how many events it queued. */
  check(now = Date.now()): number {
    const { db, settings } = this.deps;
    const nowIso = new Date(now).toISOString();
    const limit = new Date(now + settings.get().cryptoExpiryWarningDays * DAY).toISOString();
    const rows = db.all<Row>(
      `SELECT c.id, c.subject_cn, c.subject, c.fingerprint, c.not_after, e.network_id, n.name AS network_name
       FROM crypto_certificates c
       JOIN crypto_endpoint_certificates ec ON ec.certificate_id = c.id
       JOIN crypto_endpoints e ON e.id = ec.endpoint_id
       JOIN networks n ON n.id = e.network_id
       LEFT JOIN crypto_certificate_warnings w ON w.certificate_id = c.id AND w.network_id = e.network_id
       WHERE c.not_after < ? AND (w.stage IS NULL OR (w.stage = 'expiring' AND c.not_after < ?))
       GROUP BY c.id, e.network_id
       ORDER BY e.network_id, c.not_after, c.id`,
      [limit, nowIso],
    );
    if (rows.length === 0) return 0;
    const batches = new Map<number, WebhookBatch>();
    db.transaction(() => {
      for (const row of rows) {
        const expired = row.not_after < nowIso;
        const places = db.all<Place>(
          `SELECT e.address, e.port, e.transport, d.id AS device_id, COALESCE(NULLIF(d.sys_name, ''), NULLIF(d.hostname, ''), d.management_ip) AS device_name
           FROM crypto_endpoint_certificates ec JOIN crypto_endpoints e ON e.id = ec.endpoint_id
           LEFT JOIN devices d ON d.id = ${ownerSql("e.address", "e.network_id")}
           WHERE ec.certificate_id = ? AND e.network_id = ?
           GROUP BY e.id ORDER BY e.address, e.port, e.transport`,
          [row.id, row.network_id],
        );
        let batch = batches.get(row.network_id);
        if (!batch) batches.set(row.network_id, (batch = { network: { id: row.network_id, name: row.network_name }, run: null, events: [] }));
        batch.events.push(this.#event(row, places, expired, now));
        db.run(
          `INSERT INTO crypto_certificate_warnings (certificate_id, network_id, stage, not_after, warned_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (certificate_id, network_id) DO UPDATE SET stage = excluded.stage, not_after = excluded.not_after, warned_at = excluded.warned_at`,
          [row.id, row.network_id, expired ? "expired" : "expiring", row.not_after, nowIso],
        );
      }
    });
    for (const batch of batches.values()) this.deps.notify(batch);
    return rows.length;
  }

  #event(row: Row, places: Place[], expired: boolean, now: number): WebhookEvent {
    const name = row.subject_cn || row.subject || row.fingerprint;
    const date = row.not_after.slice(0, 10);
    const days = Math.max(0, Math.ceil((Date.parse(row.not_after) - now) / DAY));
    const when = expired ? `expired ${date}` : `expires ${date}, in ${days} day${days === 1 ? "" : "s"}`;
    const shown = places.slice(0, PLACES_NAMED).map((place) => `${place.address.includes(":") ? `[${place.address}]` : place.address}:${place.port}${place.transport === "udp" ? "/udp" : ""}${place.device_name ? ` (${place.device_name})` : ""}`);
    const more = places.length - shown.length;
    const sent = shown.length === 0 ? "" : ` Sent by ${shown.join(", ")}${more > 0 ? ` and ${more} more` : ""}.`;
    const device = places.find((place) => place.device_id !== null);
    return {
      event: "crypto.certificate_expiring",
      text: `Certificate ${name}: ${when}.${sent}`,
      subject: name,
      after: date,
      ...(device ? { device: { id: device.device_id, name: device.device_name ?? "", address: device.address } } : {}),
      deviceIds: places.flatMap((place) => (place.device_id === null ? [] : [place.device_id])),
    };
  }
}
