/**
 * Configuration backups (#134). Each backup's text is a SecretBox value bound to its row
 * (`config_backups:<id>:text`), listed in SECRET_COLUMNS so rotate-key re-encrypts it and verify-backup checks
 * it. Only the SHA-256 of the masked text is kept in clear, to tell whether a configuration changed: a backup is
 * stored only when it did. Everything this store returns is masked, except unmasked(), which only the audited
 * download calls.
 */
import { createHash } from "node:crypto";
import type { Database } from "../db/database.js";
import { nowIso } from "../db/database.js";
import type { SecretBox } from "../security/secretBox.js";
import { diffConfigs, lineChanges, type ConfigDiff } from "./diff.js";
import { maskConfig } from "./mask.js";

/** What a device prints when it refuses a command: Cisco-style `% Invalid input`, a caret, Junos and VRP errors, RouterOS. */
const REFUSED =
  /^\s*(?:%\s*(?:Invalid|Unknown|Incomplete|Ambiguous|Unrecognized|Error|Permission|Authorization|Command authorization)|\^\s*$|Error:|syntax error|unknown command|Unrecognized command|bad command name|Command fail|Invalid input|Permission denied|Access denied|Insufficient privilege|not authorized)/im;

/**
 * Why a command's output is not a configuration to keep, or "" when it is: nothing printed (or not within the
 * timeout), cut off at the SSH output limit, or a refusal in its first lines.
 */
export function configProblem(text: string, limit: number): string {
  if (text.trim() === "") return "the device printed nothing in time.";
  if (Buffer.byteLength(text) >= limit) return `it is ${Math.round(limit / 1024 / 1024)} MB or larger, past what NerdPoll keeps.`;
  const head = text.replace(/\r\n/g, "\n").split("\n").slice(0, 4).join("\n");
  const refused = REFUSED.exec(head);
  if (refused) {
    const line = head.split("\n").find((item) => item.trim() !== "" && item.trim() !== "^") ?? "";
    return `the device refused the command (${line.trim().slice(0, 120)}). The SSH user may need a higher privilege level.`;
  }
  return "";
}

type BackupRow = {
  id: number;
  device_id: number;
  run_id: number | null;
  taken_at: string;
  command: string;
  masked_hash: string;
  line_count: number;
  byte_count: number;
  masked_count: number;
  lines_added: number | null;
  lines_removed: number | null;
  text_enc: string;
};

/** A backup as the API lists it: never its text. */
export type ConfigBackup = {
  id: number;
  deviceId: number;
  runId: number | null;
  takenAt: string;
  command: string;
  lines: number;
  bytes: number;
  /** How many secrets the masked text hides. */
  masked: number;
  /** Lines added and removed since the backup before; null for the first, or past what a diff works out. */
  added: number | null;
  removed: number | null;
};

export type RecordResult = { stored: true; backup: ConfigBackup } | { stored: false; latestId: number };

const toPublic = (row: BackupRow): ConfigBackup => ({
  id: row.id,
  deviceId: row.device_id,
  runId: row.run_id,
  takenAt: row.taken_at,
  command: row.command,
  lines: row.line_count,
  bytes: row.byte_count,
  masked: row.masked_count,
  added: row.lines_added,
  removed: row.lines_removed,
});

const LIST_COLUMNS = "id, device_id, run_id, taken_at, command, masked_hash, line_count, byte_count, masked_count, lines_added, lines_removed, '' AS text_enc";

export const textContext = (id: number) => `config_backups:${id}:text`;

/**
 * Lines a device writes into its configuration output that change without the configuration changing: the time
 * of the read (NX-OS, RouterOS) or of the last save or commit (IOS, VRP, Junos, FortiOS). They are left out of
 * what is kept, so they do not read as a change on every scan; the backup's own time says when it was taken.
 */
const VOLATILE = [
  /^!\s*Time:/,
  /^!\s*Running configuration last done at:/i,
  /^!\s*(?:Last configuration change at|NVRAM config last updated at|No configuration change since last restart)/i,
  /^!\s*Last configuration was (?:updated|saved) at/i,
  /^##\s*Last (?:commit|changed):/i,
  /^#\s*conf_file_ver=/,
  /^#\s*\S+ \S+ by RouterOS\b/,
];

/** A configuration as NerdPoll keeps it: \n line endings, no volatile lines, no trailing blank lines. */
export function normalizeConfig(text: string): string {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .filter((line) => !VOLATILE.some((pattern) => pattern.test(line)));
  return `${lines.join("\n").replace(/\s+$/, "")}\n`;
}

export class ConfigStore {
  constructor(
    private readonly db: Database,
    private readonly box: SecretBox,
  ) {}

  /** Keep a device's configuration if its masked text changed since the last backup, and keep at most `keep`. */
  record(deviceId: number, runId: number | null, command: string, text: string, keep: number): RecordResult {
    const normalized = normalizeConfig(text);
    const masked = maskConfig(normalized);
    const hash = createHash("sha256").update(masked.text).digest("hex");
    return this.db.transaction(() => {
      const latest = this.db.get<BackupRow>("SELECT * FROM config_backups WHERE device_id = ? ORDER BY id DESC LIMIT 1", [deviceId]);
      if (latest && latest.masked_hash === hash) return { stored: false, latestId: latest.id } as const;
      const changes = latest ? lineChanges(this.maskedText(latest), masked.text) : null;
      const lines = normalized === "" ? 0 : normalized.replace(/\n$/, "").split("\n").length;
      const { lastInsertRowid: id } = this.db.run(
        `INSERT INTO config_backups (device_id, run_id, taken_at, command, masked_hash, line_count, byte_count, masked_count, lines_added, lines_removed, text_enc)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '')`,
        [deviceId, runId, nowIso(), command, hash, lines, Buffer.byteLength(normalized), masked.masked, changes?.added ?? null, changes?.removed ?? null],
      );
      this.db.run("UPDATE config_backups SET text_enc = ? WHERE id = ?", [this.box.encrypt(normalized, textContext(id)), id]);
      this.prune(deviceId, keep);
      return { stored: true, backup: toPublic(this.db.get<BackupRow>(`SELECT ${LIST_COLUMNS} FROM config_backups WHERE id = ?`, [id])!) } as const;
    });
  }

  /** Keep the newest `keep` backups of a device. */
  prune(deviceId: number, keep: number): number {
    return this.db.run("DELETE FROM config_backups WHERE device_id = ? AND id NOT IN (SELECT id FROM config_backups WHERE device_id = ? ORDER BY id DESC LIMIT ?)", [
      deviceId,
      deviceId,
      Math.max(1, keep),
    ]).changes;
  }

  /** A device's backups, newest first. */
  list(deviceId: number): ConfigBackup[] {
    return this.db.all<BackupRow>(`SELECT ${LIST_COLUMNS} FROM config_backups WHERE device_id = ? ORDER BY id DESC`, [deviceId]).map(toPublic);
  }

  count(deviceId: number): number {
    return this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM config_backups WHERE device_id = ?", [deviceId])?.n ?? 0;
  }

  private row(deviceId: number, id: number): BackupRow | undefined {
    return this.db.get<BackupRow>("SELECT * FROM config_backups WHERE id = ? AND device_id = ?", [id, deviceId]);
  }

  private maskedText(row: BackupRow): string {
    return maskConfig(this.box.decrypt(row.text_enc, textContext(row.id))).text;
  }

  /** One backup with its masked text. */
  masked(deviceId: number, id: number): (ConfigBackup & { text: string }) | null {
    const row = this.row(deviceId, id);
    return row ? { ...toPublic(row), text: this.maskedText(row) } : null;
  }

  /** The changes from one backup to another, both masked. */
  diff(deviceId: number, fromId: number, toId: number): (ConfigDiff & { from: ConfigBackup; to: ConfigBackup }) | null {
    const from = this.row(deviceId, fromId);
    const to = this.row(deviceId, toId);
    if (!from || !to) return null;
    return { ...diffConfigs(this.maskedText(from), this.maskedText(to)), from: toPublic(from), to: toPublic(to) };
  }

  /** The text as the device printed it, secrets included: for the audited download only. */
  unmasked(deviceId: number, id: number): (ConfigBackup & { text: string }) | null {
    const row = this.row(deviceId, id);
    return row ? { ...toPublic(row), text: this.box.decrypt(row.text_enc, textContext(row.id)) } : null;
  }
}
