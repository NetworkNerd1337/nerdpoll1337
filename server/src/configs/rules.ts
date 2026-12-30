/**
 * Configuration rules (#275): lines each device must have, or must not have. NerdPoll checks the masked text of each
 * device's newest backup after a scan and when a rule changes, and keeps how each stands to each rule. A device with no
 * backup is not checked, and never counts as following a rule. NerdPoll only reads: nothing here changes a device.
 */
import type { AcceptanceStore } from "../acceptances/store.js";
import type { Database } from "../db/database.js";
import { nowIso } from "../db/database.js";
import { nameSql } from "../devices/addresses.js";
import { NOT_SET } from "../devices/filter.js";
import type { WebhookBatch, WebhookEvent } from "../webhooks/events.js";
import { judge, type Problem, type Verdict } from "./lines.js";
import { MASK, maskConfig } from "./mask.js";
import { breathe, type ConfigTexts } from "./texts.js";

export type RuleInput = {
  name: string;
  description: string;
  must: string[];
  mustNot: string[];
  /** The heading of the sections to look in, or "" for the whole configuration. */
  section: string;
  networkId: number | null;
  site: string;
  vendor: string;
  platform: string;
  role: string;
  enabled: boolean;
};
export type ConfigRule = RuleInput & { id: number; networkName: string; createdAt: string; updatedAt: string };
/** Devices in a rule's scope, by how they stand to it. accepted: of those that break it, how many an administrator let stand; breaks leaves them out. */
export type RuleCounts = { follows: number; breaks: number; accepted: number; nothing: number; unchecked: number };

export const RESULT_STATUSES = ["breaks", "follows", "nothing", "unchecked"] as const;
export type ResultStatus = (typeof RESULT_STATUSES)[number];
export type ResultFilter = { ruleId?: number; deviceId?: number; networkId?: number; site?: string; status?: ResultStatus };

export type RuleResult = {
  /** What an acceptance goes by. */
  key: string;
  rule: { id: number; name: string };
  device: { id: number; name: string; networkId: number | null; networkName: string; site: string };
  status: ResultStatus;
  problems: Problem[];
  /** Ways it breaks the rule past those kept. */
  more: number;
  backupId: number | null;
  checkedAt: string | null;
};

type RuleRow = {
  id: number;
  name: string;
  description: string;
  must_have: string;
  must_not_have: string;
  section: string;
  network_id: number | null;
  network_name: string | null;
  site: string;
  vendor: string;
  platform: string;
  role: string;
  enabled: number;
  version: number;
  created_at: string;
  updated_at: string;
};

const toPublic = (row: RuleRow): ConfigRule => ({
  id: row.id,
  name: row.name,
  description: row.description,
  must: JSON.parse(row.must_have) as string[],
  mustNot: JSON.parse(row.must_not_have) as string[],
  section: row.section,
  networkId: row.network_id,
  networkName: row.network_name ?? "",
  site: row.site,
  vendor: row.vendor,
  platform: row.platform,
  role: row.role,
  enabled: row.enabled === 1,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

/** The devices a rule covers: `d` in the scope of `r`, in a network of devices. */
const IN_SCOPE = `COALESCE(dn.kind, 'devices') = 'devices' AND (r.network_id IS NULL OR r.network_id = d.network_id)
  AND (r.site = '' OR r.site = d.site) AND (r.vendor = '' OR r.vendor = d.vendor) AND (r.platform = '' OR r.platform = d.platform) AND (r.role = '' OR r.role = d.role)`;
const FROM = `config_rules r JOIN devices d LEFT JOIN networks dn ON dn.id = d.network_id
  LEFT JOIN config_rule_results x ON x.rule_id = r.id AND x.device_id = d.id`;
const STATUS = "COALESCE(x.status, 'unchecked')";
/** The rule by when it was made too: SQLite may give a deleted rule's number to the next one. */
const KEY = "('rule:' || r.id || ':' || r.created_at || ':device:' || d.id)";

export const ruleKey = (rule: Pick<ConfigRule, "id" | "createdAt">, deviceId: number) => `rule:${rule.id}:${rule.createdAt}:device:${deviceId}`;

/**
 * Whether a line someone typed holds a secret itself. Rules are kept in clear and shown to everyone, and a device's own
 * secret is masked, so such a line could never match either: * stands in its place.
 */
export function holdsSecret(line: string, section = ""): boolean {
  const standIn = (text: string) => text.replace(/(^|\s)["']?\*["']?(?=;?(?:\s|$))/g, `$1${MASK}`);
  return maskConfig(section ? `${standIn(section)}\n ${standIn(line)}` : standIn(line)).masked > 0;
}

/** `missing "ntp server 192.0.2.1"`: the rule's own words, and never a line of the configuration. */
export function problemText({ kind, pattern, line, section }: Problem): string {
  return `${kind === "missing" ? "missing" : "has"} "${pattern}"${line ? ` on line ${line}` : ""}${section && !line ? ` under line ${section}` : ""}`;
}

export class ConfigRules {
  /** What waits to be checked runs one after the other. */
  #running: Promise<void> = Promise.resolve();
  #waiting = 0;

  constructor(
    private readonly deps: {
      db: Database;
      texts: ConfigTexts;
      acceptances: AcceptanceStore;
      notify: (batch: WebhookBatch) => void;
      onError?: (error: unknown) => void;
    },
  ) {}

  /** Whether a check runs or waits now. */
  get checking(): boolean {
    return this.#waiting > 0;
  }

  /** When every check asked for so far is done, or after `ms`. */
  async settled(ms = Infinity): Promise<void> {
    if (ms === Infinity) return this.#running;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([this.#running, new Promise<void>((done) => (timer = setTimeout(done, ms)))]);
    clearTimeout(timer);
  }

  list(): ConfigRule[] {
    return this.#rows("1 = 1", []).map(toPublic);
  }

  byId(id: number): ConfigRule | undefined {
    const row = this.#rows("r.id = ?", [id])[0];
    return row && toPublic(row);
  }

  #rows(where: string, params: number[]): RuleRow[] {
    return this.deps.db.all<RuleRow>(`SELECT r.*, n.name AS network_name FROM config_rules r LEFT JOIN networks n ON n.id = r.network_id WHERE ${where} ORDER BY r.name COLLATE NOCASE, r.id`, params);
  }

  taken(name: string, except?: number): boolean {
    return this.deps.db.get("SELECT 1 FROM config_rules WHERE name = ? COLLATE NOCASE AND id <> ?", [name, except ?? 0]) !== undefined;
  }

  create(input: RuleInput): ConfigRule {
    const now = nowIso();
    const { lastInsertRowid: id } = this.deps.db.run(
      `INSERT INTO config_rules (name, description, must_have, must_not_have, section, network_id, site, vendor, platform, role, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [...this.#values(input), now, now],
    );
    this.#check({ ruleId: id });
    return this.byId(id)!;
  }

  /** Saves a rule. What was found by its old lines is dropped, so nothing stands under the new ones until they are checked. */
  update(id: number, input: RuleInput): ConfigRule {
    const { db } = this.deps;
    const before = this.byId(id)!;
    db.transaction(() => {
      db.run(
        `UPDATE config_rules SET name = ?, description = ?, must_have = ?, must_not_have = ?, section = ?, network_id = ?, site = ?, vendor = ?, platform = ?, role = ?, enabled = ?,
           updated_at = ?, version = version + 1 WHERE id = ?`,
        [...this.#values(input), nowIso(), id],
      );
      const same = JSON.stringify([before.must, before.mustNot, before.section]) === JSON.stringify([input.must, input.mustNot, input.section]);
      if (!same || !input.enabled) db.run("DELETE FROM config_rule_results WHERE rule_id = ?", [id]);
    });
    this.#check({ ruleId: id });
    return this.byId(id)!;
  }

  /** Deletes a rule, with what was found and accepted by it. */
  delete(rule: ConfigRule): void {
    this.deps.db.transaction(() => {
      this.deps.acceptances.forget("config", ruleKey(rule, 0).slice(0, -1));
      this.deps.db.run("DELETE FROM config_rules WHERE id = ?", [rule.id]);
    });
  }

  #values(input: RuleInput) {
    return [input.name, input.description, JSON.stringify(input.must), JSON.stringify(input.mustNot), input.section, input.networkId, input.site, input.vendor, input.platform, input.role, input.enabled ? 1 : 0];
  }

  /** After a scan: the devices of its network whose newest backup was not checked yet. Those that stopped following a rule are told of. */
  afterScan(run: { id: number; network_id: number; status: string }): void {
    this.#check({ networkId: run.network_id, run });
  }

  #check(what: { ruleId?: number; networkId?: number; run?: { id: number; status: string } }): void {
    this.#waiting += 1;
    this.#running = this.#running
      .then(() => this.#work(what))
      .catch((error: unknown) => this.deps.onError?.(error))
      .finally(() => {
        this.#waiting -= 1;
      });
  }

  async #work({ ruleId, networkId, run }: { ruleId?: number; networkId?: number; run?: { id: number; status: string } }): Promise<void> {
    const { db, texts, acceptances } = this.deps;
    const rules = new Map(this.#rows(ruleId === undefined ? "r.enabled = 1" : "r.enabled = 1 AND r.id = ?", ruleId === undefined ? [] : [ruleId]).map((row) => [row.id, { row, rule: toPublic(row) }]));
    if (rules.size === 0) return;
    const due = db.all<{ rule_id: number; device_id: number; device_name: string; management_ip: string; backup_id: number; was: string | null }>(
      `SELECT r.id AS rule_id, d.id AS device_id, ${nameSql("d")} AS device_name, d.management_ip, b.id AS backup_id, x.status AS was
         FROM ${FROM} JOIN config_backups b ON b.id = (SELECT MAX(id) FROM config_backups WHERE device_id = d.id)
        WHERE r.enabled = 1 AND ${IN_SCOPE} AND x.backup_id IS NOT b.id ${ruleId === undefined ? "" : "AND r.id = ?"} ${networkId === undefined ? "" : "AND d.network_id = ?"}
        ORDER BY d.id, r.name COLLATE NOCASE`,
      [ruleId, networkId].filter((value) => value !== undefined),
    );
    const events: WebhookEvent[] = [];
    const accepted = acceptances.current("config");
    let read: { backup: number; lines: string[] | null } | undefined;
    for (const item of due) {
      if (read?.backup !== item.backup_id) {
        await breathe();
        read = { backup: item.backup_id, lines: texts.lines(item.device_id, item.backup_id) };
      }
      const known = rules.get(item.rule_id);
      if (!read.lines || !known) continue;
      const verdict = judge(read.lines, known.rule);
      if (!this.#keep(item, known.row.version, verdict) || verdict.status !== "breaks" || item.was !== "follows" || accepted.has(ruleKey(known.rule, item.device_id))) continue;
      const count = verdict.problems.length + verdict.more;
      events.push({
        event: "config.rule_broken",
        text: `${item.device_name}: no longer follows the rule ${known.rule.name}: ${problemText(verdict.problems[0]!)}${count > 1 ? `, and ${count - 1} more` : ""}`,
        device: { id: item.device_id, name: item.device_name, address: item.management_ip },
        subject: known.rule.name,
        before: "follows",
        after: "breaks",
      });
    }
    if (run && events.length > 0) {
      const network = db.get<{ id: number; name: string }>("SELECT id, name FROM networks WHERE id = ?", [networkId!]) ?? null;
      this.deps.notify({ network, run: { id: run.id, status: run.status }, events });
    }
  }

  /** Keeps a verdict, unless the rule was changed or deleted, or the device deleted, while it was worked out. */
  #keep(item: { rule_id: number; device_id: number; backup_id: number }, version: number, verdict: Verdict): boolean {
    return (
      this.deps.db.run(
        `INSERT INTO config_rule_results (rule_id, device_id, backup_id, status, problems, more, checked_at)
         SELECT r.id, d.id, ?, ?, ?, ?, ? FROM config_rules r JOIN devices d WHERE r.id = ? AND r.version = ? AND d.id = ?
         ON CONFLICT (rule_id, device_id) DO UPDATE SET backup_id = excluded.backup_id, status = excluded.status, problems = excluded.problems, more = excluded.more, checked_at = excluded.checked_at`,
        [item.backup_id, verdict.status, JSON.stringify(verdict.problems), verdict.more, nowIso(), item.rule_id, version, item.device_id],
      ).changes > 0
    );
  }

  /** Every rule that is on, with its devices counted. */
  counts(now = Date.now()): Map<number, RuleCounts> {
    const out = new Map<number, RuleCounts>();
    const accepted = this.deps.acceptances.current("config", now);
    const of = (id: number) => {
      const counts = out.get(id) ?? { follows: 0, breaks: 0, accepted: 0, nothing: 0, unchecked: 0 };
      out.set(id, counts);
      return counts;
    };
    for (const row of this.deps.db.all<{ id: number; status: ResultStatus; n: number }>(`SELECT r.id, ${STATUS} AS status, COUNT(*) AS n FROM ${FROM} WHERE r.enabled = 1 AND ${IN_SCOPE} GROUP BY r.id, 2`)) of(row.id)[row.status] = row.n;
    if (accepted.size > 0) {
      for (const { key, id } of this.deps.db.all<{ key: string; id: number }>(`SELECT ${KEY} AS key, r.id FROM ${FROM} WHERE r.enabled = 1 AND x.status = 'breaks' AND ${IN_SCOPE}`)) {
        if (!accepted.has(key)) continue;
        of(id).accepted += 1;
        of(id).breaks -= 1;
      }
    }
    return out;
  }

  /** How many times a device breaks a rule, without those accepted: what Needs attention counts. */
  broken(now = Date.now()): number {
    return [...this.counts(now).values()].reduce((total, counts) => total + counts.breaks, 0);
  }

  /** How devices stand to the rules that are on, by device and rule. */
  results(filter: ResultFilter): RuleResult[] {
    const where = ["r.enabled = 1", IN_SCOPE];
    const params: (string | number)[] = [];
    const add = (sql: string, value: string | number | undefined) => {
      if (value === undefined || value === "") return;
      where.push(sql);
      params.push(value);
    };
    add("r.id = ?", filter.ruleId);
    add("d.id = ?", filter.deviceId);
    add("d.network_id = ?", filter.networkId);
    add(filter.site === NOT_SET ? "d.site IN ('', ?)" : "d.site = ?", filter.site);
    add(`${STATUS} = ?`, filter.status ?? "breaks");
    return this.deps.db
      .all<{ key: string; rule_id: number; rule_name: string; id: number; name: string; network_id: number | null; network_name: string | null; site: string; status: ResultStatus; problems: string | null; more: number | null; backup_id: number | null; checked_at: string | null }>(
        `SELECT ${KEY} AS key, r.id AS rule_id, r.name AS rule_name, d.id, ${nameSql("d")} AS name, d.network_id, dn.name AS network_name, d.site, ${STATUS} AS status, x.problems, x.more, x.backup_id, x.checked_at
           FROM ${FROM} WHERE ${where.join(" AND ")} ORDER BY name COLLATE NOCASE, d.id, r.name COLLATE NOCASE, r.id`,
        params,
      )
      .map((row) => ({
        key: row.key,
        rule: { id: row.rule_id, name: row.rule_name },
        device: { id: row.id, name: row.name, networkId: row.network_id, networkName: row.network_name ?? "", site: row.site },
        status: row.status,
        problems: JSON.parse(row.problems ?? "[]") as Problem[],
        more: row.more ?? 0,
        backupId: row.backup_id,
        checkedAt: row.checked_at,
      }));
  }
}
