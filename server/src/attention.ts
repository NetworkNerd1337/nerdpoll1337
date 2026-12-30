/**
 * What needs attention (#258): the lines of the dashboard's card, each with the count of the list it opens, and what
 * NerdPoll has not checked, so the card never says all is well about something it did not look at. The MCP tool
 * get_overview answers the same.
 *
 * Findings, plan differences, and names are worked out from everything stored, which takes over a second in a large
 * inventory. So each is kept until something stored changes (Database.revision), and the dashboard's refresh only
 * reads it.
 */
import { checkRows, filterChecks } from "./consumers/checks.js";
import type { AppContext } from "./context.js";
import { cryptoFindings } from "./crypto/findings.js";

const DAY = 86_400_000;
/** While an inventory changes all the time, as in a scan, working a count out may take 1/20 of the time at most. */
const REST = 20;

export type AttentionId = "findings" | "certificates" | "hostKeys" | "plans" | "configRules" | "stale" | "scans" | "outputs" | "names";
export type AttentionLine = { id: AttentionId; count: number };
export type Attention = {
  /** Only what is above zero, in the card's order. */
  lines: AttentionLine[];
  /** discovery: no scan has finished; crypto: no crypto scan has; plans: no cabling or IP plan check has. */
  notChecked: ("discovery" | "crypto" | "plans")[];
  /** The Certificates line's days: the expiry warning. */
  expiringDays: number;
  /** What each network's last scan found had changed: the Changes page as it opens. */
  changes: { total: number; summary: string };
};

type Kept = { value: unknown; revision: number; until: number; at: number; took: number };

export class AttentionService {
  readonly #kept = new Map<string, Kept>();

  constructor(private readonly ctx: Pick<AppContext, "db" | "crypto" | "settings" | "consumers" | "devices" | "scans" | "changes" | "feeds" | "netbox" | "aiStore" | "acceptances" | "configRules">) {}

  /** What a viewer may open, and for an administrator the rest too. */
  overview(admin: boolean, now = Date.now()): Attention {
    const { db, crypto, settings, consumers, devices, scans, changes, feeds, netbox, aiStore, acceptances, configRules } = this.ctx;
    const expiringDays = settings.get().cryptoExpiryWarningDays;
    const device = (filter: { stale?: boolean; hostKeyChanged?: boolean }) => devices.count(filter);
    const failed = (row: { enabled: number }, status: string) => row.enabled === 1 && (status === "failed" || status === "partial");
    const plans = this.#keep("plans", now, () => {
      const { rows, checks } = checkRows(db, consumers);
      return { count: filterChecks(rows, {}, acceptances.current("check", now)).length, checked: checks.some((check) => check.checkedAt !== null) };
    }, () => acceptances.nextEnd(now));
    const counts: Record<AttentionId, number> = {
      findings: this.#keep(`findings ${expiringDays}`, now, () => {
        const { counts: found } = cryptoFindings(db, crypto, {}, { now, expiringDays, acceptances });
        return found.critical + found.high;
      }, () => Math.min(this.#nextExpiry(now, expiringDays), acceptances.nextEnd(now))),
      certificates: crypto.certificates({ expiresBefore: new Date(now + expiringDays * DAY).toISOString() }, 0, 1).total,
      hostKeys: device({ hostKeyChanged: true }),
      plans: plans.count,
      configRules: this.#keep("configRules", now, () => configRules.broken(now), () => acceptances.nextEnd(now)),
      stale: device({ stale: true }),
      scans: scans.page({ status: "failed", latest: true, offset: 0, limit: 1 }).total,
      outputs: admin
        ? consumers.list().filter((row) => failed(row, row.last_sync_status)).length +
          feeds.list().filter((row) => failed(row, row.last_delivery_status)).length +
          netbox.list().filter((row) => failed(row, row.last_sync_status)).length
        : 0,
      // A name waits for a decision only while AI identification is on.
      names: admin && aiStore.settings().enabled ? this.#keep("names", now, () => aiStore.hosts({ status: "suggested" }).items.length) : 0,
    };
    const done = (table: "scan_runs" | "crypto_scans") => db.get(`SELECT 1 FROM ${table} WHERE status = 'completed' LIMIT 1`) !== undefined;
    const last = changes.list({ latest: true }, 0, 1);
    return {
      lines: (Object.entries(counts) as [AttentionId, number][]).filter(([, count]) => count > 0).map(([id, count]) => ({ id, count })),
      notChecked: [...(done("scan_runs") ? [] : (["discovery"] as const)), ...(done("crypto_scans") ? [] : (["crypto"] as const)), ...(plans.checked ? [] : (["plans"] as const))],
      expiringDays,
      changes: { total: last.total, summary: last.summary },
    };
  }

  /** The value as it was last worked out, until something stored changes or its time is over. */
  #keep<T>(key: string, now: number, work: () => T, until: () => number = () => Infinity): T {
    const revision = this.ctx.db.revision();
    const kept = this.#kept.get(key);
    if (kept && now < kept.until && now >= kept.at && (kept.revision === revision || now - kept.at < kept.took * REST)) return kept.value as T;
    const started = performance.now();
    const value = work();
    this.#kept.set(key, { value, revision, until: until(), at: now, took: performance.now() - started });
    return value;
  }

  /** When the next certificate starts, comes within the warning, or expires: a finding then comes or goes with nothing stored. */
  #nextExpiry(now: number, days: number): number {
    const at = new Date(now).toISOString();
    const warned = new Date(now + days * DAY).toISOString();
    const row = this.ctx.db.get<{ expires: string | null; warns: string | null; starts: string | null }>(
      `SELECT (SELECT MIN(not_after) FROM crypto_certificates WHERE not_after > ?) AS expires,
              (SELECT MIN(not_after) FROM crypto_certificates WHERE not_after > ?) AS warns,
              (SELECT MIN(not_before) FROM crypto_certificates WHERE not_before > ?) AS starts`,
      [at, warned, at],
    );
    return Math.min(...[row?.expires, row?.starts].map((time) => (time ? Date.parse(time) : Infinity)), row?.warns ? Date.parse(row.warns) - days * DAY : Infinity);
  }
}
