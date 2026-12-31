// Backups (#21 step 3, #48): `backup` takes a consistent, checked, 0600 copy
// while NerdPoll runs, and `verify-backup` checks a backup (integrity,
// schema, migrations, the key, every secret) without changing it. No key is
// ever printed.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { backupFileName, makeBackup, verifyBackup } from "../src/cli/backup.js";
import { MIGRATIONS } from "../src/db/migrations.js";
import { countSecrets, prepareKeys, startPresence } from "../src/security/keys.js";
import { SecretBox } from "../src/security/secretBox.js";
import { adminAgent, makeTestApp, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
let stopPresence: (() => void) | undefined;
afterEach(async () => {
  stopPresence?.();
  stopPresence = undefined;
  await test?.close();
  test = undefined;
});

/** The key makeTestApp's SecretBox uses. */
const KEY_HEX = Buffer.alloc(32, 7).toString("hex");
const OTHER_HEX = Buffer.alloc(32, 9).toString("hex");
const COMMUNITY = "placeholder-backup-community";
const NERDGRAM_TOKEN = "placeholder-backup-nerdgram-token";
const WEBHOOK_SECRET = "placeholder-backup-signing-secret";
const NOW = new Date("2026-12-19T15:12:00.000Z");
const LATEST = Math.max(...MIGRATIONS.map((migration) => migration.id));

/** A running test app with secrets of several kinds, its key check written, and its presence recorded. */
async function running() {
  test = await makeTestApp();
  const admin = await adminAgent(test);
  test.ctx.credentials.create({ name: "v2c", kind: "snmp_v2c", secrets: { secret: COMMUNITY } });
  expect((await admin.post("/api/nerdgram").send({ name: "Main", baseUrl: "https://nerdgram.example.com", token: NERDGRAM_TOKEN })).status).toBe(201);
  expect(
    (await admin.post("/api/webhooks").send({ name: "Alerts", url: "https://hooks.example.com/placeholderbackuppath", events: ["scan.failed"], secret: WEBHOOK_SECRET })).status,
  ).toBe(201);
  expect(prepareKeys(test.ctx.db, test.ctx.box)).toBe("created");
  stopPresence = startPresence(test.ctx.db);
  return test;
}

function sayer() {
  const lines: string[] = [];
  return { lines, say: (line: string) => lines.push(line), text: () => lines.join("\n") };
}

async function backup(t: TestApp, extra: { destination?: string; secretKey?: string; now?: Date } = {}) {
  const out = sayer();
  const code = await makeBackup({ dataDir: t.dataDir, secretKey: KEY_HEX, say: out.say, now: NOW, ...extra });
  return { code, ...out };
}

async function verify(t: TestApp, file: string, extra: { secretKey?: string; input?: NodeJS.ReadableStream; dataDir?: string } = {}) {
  const out = sayer();
  const code = await verifyBackup({ dataDir: t.dataDir, secretKey: KEY_HEX, say: out.say, file, ...extra });
  return { code, ...out };
}

const sha256 = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

/** A changed copy of a backup, for the failure cases. */
function variant(t: TestApp, source: string, name: string, change: (db: DatabaseSync) => void): string {
  const file = join(t.dataDir, name);
  copyFileSync(source, file);
  const db = new DatabaseSync(file);
  try {
    change(db);
  } finally {
    db.close();
  }
  return file;
}

describe("backup", () => {
  it("copies a running NerdPoll into a standalone 0600 file in backups/, checks it, and records it", async () => {
    const t = await running();
    const secrets = countSecrets(t.ctx.db);
    expect(secrets).toBeGreaterThanOrEqual(4);
    const result = await backup(t);
    expect(result.code, result.text()).toBe(0);

    const name = backupFileName(NOW);
    expect(name).toBe("nerdpoll-2026-12-19T151200Z.db");
    const file = join(t.dataDir, "backups", name);
    expect(result.lines).toEqual([
      `Wrote backups/${name} in the data folder, and checked it:`,
      "Integrity check: ok.",
      `Schema: migration ${LATEST}, the current one.`,
      `Secrets: ${secrets} stored secrets decrypt with the current key.`,
      expect.stringMatching(/^It holds 1 user, 0 networks, 0 devices, and 1 credential set\. Its newest audit entry is from \d{4}-\d\d-\d\d \d\d:\d\d UTC\.$/),
      "It holds every stored secret, encrypted: keep it where only you can read it. Restoring it needs the current key, which is not in it: store the key apart from it.",
    ]);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(join(t.dataDir, "backups")).mode & 0o777).toBe(0o700);
    // One file: no -wal, -shm, journal, or partial copy beside it.
    expect(readdirSync(join(t.dataDir, "backups"))).toEqual([name]);

    const copy = new DatabaseSync(file, { readOnly: true });
    try {
      expect((copy.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode).toBe("delete");
      expect(copy.prepare("SELECT COUNT(*) AS n FROM server_presence").get()).toEqual({ n: 0 });
      expect(copy.prepare("SELECT COUNT(*) AS n FROM credentials").get()).toEqual({ n: 1 });
      // A consistent copy as of the backup: its own audit entry comes after it.
      expect(copy.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'backup.create'").get()).toEqual({ n: 0 });
    } finally {
      copy.close();
    }
    // The running server keeps its presence; the backup is in its audit log.
    expect(t.ctx.db.get("SELECT pid FROM server_presence WHERE id = 1")).toEqual({ pid: process.pid });
    expect(t.ctx.db.all("SELECT username, target, detail FROM audit_log WHERE action = 'backup.create'")).toEqual([
      { username: "", target: name, detail: `${secrets} stored secrets; checked with the current key` },
    ]);

    // The copy restores: its secrets decrypt with the key it was made with.
    const restored = new DatabaseSync(file, { readOnly: true });
    try {
      const row = restored.prepare("SELECT id, secret_enc FROM credentials").get() as { id: number; secret_enc: string };
      expect(new SecretBox(Buffer.from(KEY_HEX, "hex")).decrypt(row.secret_enc, `credentials:${row.id}:secret`)).toBe(COMMUNITY);
    } finally {
      restored.close();
    }
    for (const secret of [KEY_HEX, COMMUNITY, NERDGRAM_TOKEN, WEBHOOK_SECRET]) expect(result.text()).not.toContain(secret);
  });

  it("writes to a folder or a file it is given, and never over an existing file", async () => {
    const t = await running();
    const folder = join(t.dataDir, "elsewhere");
    mkdirSync(folder);
    const inFolder = await backup(t, { destination: folder });
    expect(inFolder.code, inFolder.text()).toBe(0);
    expect(inFolder.lines[0]).toBe(`Wrote ${join(folder, backupFileName(NOW))}, and checked it:`);

    const named = join(folder, "before-upgrade.db");
    expect((await backup(t, { destination: named })).code).toBe(0);
    const before = sha256(named);
    const again = await backup(t, { destination: named });
    expect(again.code).toBe(1);
    expect(again.text()).toBe(`No backup was made: ${named} already exists, so nothing was written. Choose another name.`);
    expect(sha256(named)).toBe(before);

    // Two backups in the same second: the second is refused, not merged.
    expect((await backup(t)).code).toBe(0);
    const twice = await backup(t);
    expect(twice.code).toBe(1);
    expect(twice.text()).toBe(`No backup was made: backups/${backupFileName(NOW)} in the data folder already exists, so nothing was written. Choose another name.`);

    const missing = await backup(t, { destination: join(t.dataDir, "no-such-folder", "x.db") });
    expect(missing.text()).toBe("No backup was made: The folder for the backup does not exist.");
    expect(readdirSync(folder).sort()).toEqual(["before-upgrade.db", backupFileName(NOW)]);
  });

  it("removes its copy when the check fails, and needs a key and a database", async () => {
    const t = await running();
    const wrong = await backup(t, { secretKey: OTHER_HEX });
    expect(wrong.code).toBe(1);
    expect(wrong.text()).toMatch(/^No backup was made: The current key is not the one this backup was saved with/);
    expect(readdirSync(join(t.dataDir, "backups"))).toEqual([]);
    expect(t.ctx.db.all("SELECT 1 FROM audit_log WHERE action = 'backup.create'")).toEqual([]);

    const noKey = await backup(t, { secretKey: undefined });
    expect(noKey.text()).toBe(
      "No backup was made: NERDPOLL_SECRET_KEY is not set and the data folder has no secret.key, so the backup could not be checked. Set NERDPOLL_SECRET_KEY to the key NerdPoll runs with.",
    );
    // A key file is read as the server reads it, and an interrupted rotation stops the backup.
    writeFileSync(join(t.dataDir, "secret.key"), `${KEY_HEX}\n`, { mode: 0o600 });
    expect((await backup(t, { secretKey: undefined })).code).toBe(0);
    writeFileSync(join(t.dataDir, "secret.key.new"), `${OTHER_HEX}\n`, { mode: 0o600 });
    const interrupted = await backup(t, { secretKey: undefined, now: new Date(NOW.getTime() + 1000) });
    expect(interrupted.text()).toBe("No backup was made: A key rotation was interrupted: secret.key.new is in the data folder. Run rotate-key to finish it first.");

    const out = sayer();
    expect(await makeBackup({ dataDir: join(t.dataDir, "backups"), secretKey: KEY_HEX, say: out.say })).toBe(1);
    expect(out.text()).toBe("No backup was made: There is no NerdPoll database in the data folder. Check NERDPOLL_DATA_DIR.");
  });
});

describe("verify-backup", () => {
  async function made() {
    const t = await running();
    expect((await backup(t)).code).toBe(0);
    return { t, file: join(t.dataDir, "backups", backupFileName(NOW)) };
  }

  it("passes a good backup, read from a file or from input, and never changes it", async () => {
    const { t, file } = await made();
    const before = { hash: sha256(file), mtime: statSync(file).mtimeMs };
    const fromFile = await verify(t, file);
    expect(fromFile.code, fromFile.text()).toBe(0);
    expect(fromFile.lines[0]).toBe("The backup is good.");
    expect(fromFile.lines[1]).toBe("Integrity check: ok.");
    expect(fromFile.lines[2]).toBe(`Schema: migration ${LATEST}, the current one.`);
    const fromInput = await verify(t, "-", { input: Readable.from(readFileSync(file)) });
    expect(fromInput.code, fromInput.text()).toBe(0);
    expect(fromInput.lines).toEqual(fromFile.lines);
    expect(sha256(file)).toBe(before.hash);
    expect(statSync(file).mtimeMs).toBe(before.mtime);
    expect(existsSync(`${file}-wal`) || existsSync(`${file}-journal`)).toBe(false);
    for (const secret of [KEY_HEX, COMMUNITY, NERDGRAM_TOKEN, WEBHOOK_SECRET]) expect(fromFile.text()).not.toContain(secret);
  });

  it("applies the migrations an older backup still needs, on its own copy", async () => {
    const { t, file } = await made();
    const older = variant(t, file, "older.db", (db) => {
      // Undo migrations 56 (generated certificates) and 55 (HTTPS), 54 (where links to NerdGram point), 53 (polling agents), 52 (AI identification), 51 (the CBOM's history and imported CBOMs), 50 (the migration plan), 49 (join tokens that replace a node), 48 (nodes that went offline), 47 (the HA master), 46 (which nodes poll a network), 45 (cluster nodes), 44 (gNMI polling), 40 (single sign-on), 39 (configuration backups), 38 (networks imported from NetBox), 37 (hardware inventory), 36 (IP plan checks), 35 (cabling checks), 34 (NerdGram's checks), 33 (NerdGram tags), 32 (NerdGram baselines), 31 (NerdGram diagram records), 30 (NerdGram networks and layout), 29 (scans resume after a restart), 28 (scan logs line by line), 27 (IKE and DTLS over UDP), 26 (crypto port tiers and schedules), 25 (certificate expiry warnings), 24 (STARTTLS), 23 (SSH in the crypto inventory), 22 (the crypto inventory), 21 (NetBox outputs), 20 (HTTP feeds), 19 (the combined diagram's columns), and 18 (the key check), as a backup made before them has it.
      db.exec("DROP TABLE ipsec_tunnels; ALTER TABLE crypto_endpoints DROP COLUMN quic_versions; ALTER TABLE crypto_scans DROP COLUMN quic_endpoints");
      db.exec("DROP TABLE https_identity; DROP TABLE https_authorities");
      db.exec("DROP TABLE oidc_settings; DROP INDEX users_oidc; ALTER TABLE users DROP COLUMN oidc_issuer; ALTER TABLE users DROP COLUMN oidc_subject");
      db.exec("DROP TABLE config_backups; ALTER TABLE networks DROP COLUMN config_backups");
      db.exec("ALTER TABLE networks DROP COLUMN netbox_connection_id; ALTER TABLE networks DROP COLUMN netbox_site_id");
      db.exec("DROP TABLE device_components");
      db.exec("DROP TABLE nerdgram_plan_checks; ALTER TABLE consumers DROP COLUMN plan_check; ALTER TABLE consumers DROP COLUMN ip_plans; ALTER TABLE consumers DROP COLUMN link_url");
      db.exec("DROP TABLE nerdgram_cable_checks; ALTER TABLE consumers DROP COLUMN cable_check; ALTER TABLE consumers DROP COLUMN cable_maps");
      for (const column of ["lint_errors", "lint_warnings", "lint_messages", "linted_at"]) db.exec(`ALTER TABLE nerdgram_diagrams DROP COLUMN ${column}`);
      db.exec("ALTER TABLE consumers DROP COLUMN tag_facts; ALTER TABLE nerdgram_diagrams DROP COLUMN tagged");
      db.exec("DROP TABLE nerdgram_baselines; ALTER TABLE consumers DROP COLUMN baseline_keep");
      db.exec("DROP TABLE nerdgram_diagrams");
      for (const column of ["all_networks", "network_ids", "group_by", "direction", "include_down", "allow_http"]) db.exec(`ALTER TABLE consumers DROP COLUMN ${column}`);
      db.exec("ALTER TABLE scan_runs DROP COLUMN resume_state; ALTER TABLE scan_runs DROP COLUMN checkpoint; ALTER TABLE scan_runs DROP COLUMN resumes");
      db.exec("ALTER TABLE crypto_scans DROP COLUMN checkpoint; ALTER TABLE crypto_scans DROP COLUMN resumes");
      db.exec("ALTER TABLE declared_links DROP COLUMN ike");
      db.exec("ALTER TABLE webhook_deliveries DROP COLUMN nerdgram");
      db.exec("DROP TABLE scan_log_lines; DROP TABLE crypto_scan_log_lines; DROP INDEX devices_serial");
      db.exec("ALTER TABLE scan_runs DROP COLUMN log_lines_dropped; ALTER TABLE crypto_scans DROP COLUMN log_lines_dropped");
      db.exec("ALTER TABLE networks DROP COLUMN crypto_udp");
      db.exec("DROP TABLE crypto_scan_changes");
      for (const column of ["crypto_port_tier", "crypto_custom_ports", "crypto_schedule_enabled", "crypto_schedule_minutes", "crypto_schedule_scope", "crypto_next_run_at", "crypto_last_run_at"]) {
        db.exec(`ALTER TABLE networks DROP COLUMN ${column}`);
      }
      for (const column of ["port_tier", "endpoints_new", "endpoints_gone", "certificates_changed", "compared"]) db.exec(`ALTER TABLE crypto_scans DROP COLUMN ${column}`);
      db.exec("DROP TABLE crypto_certificate_warnings");
      db.exec("ALTER TABLE crypto_endpoints DROP COLUMN starttls; ALTER TABLE crypto_endpoints DROP COLUMN starttls_status; ALTER TABLE crypto_endpoints DROP COLUMN starttls_detail; ALTER TABLE crypto_endpoints DROP COLUMN starttls_sent");
      db.exec("DROP TABLE crypto_endpoint_host_keys; DROP TABLE crypto_host_keys");
      db.exec("DROP TABLE crypto_endpoint_certificates; DROP TABLE crypto_certificates; DROP TABLE crypto_endpoints; DROP TABLE crypto_scans");
      db.exec("ALTER TABLE networks DROP COLUMN crypto_allowed; ALTER TABLE networks DROP COLUMN crypto_authorized_by; ALTER TABLE networks DROP COLUMN crypto_authorized_at");
      db.exec("DROP TRIGGER devices_id_high_water; DROP TABLE id_high_water; DROP TABLE aged_out_devices; DROP TABLE netbox_connections");
      db.exec("DROP TABLE feed_deliveries; DROP TABLE feeds");
      db.exec("ALTER TABLE networks DROP COLUMN gnmi_mode; ALTER TABLE networks DROP COLUMN gnmi_port; ALTER TABLE networks DROP COLUMN gnmi_credential_ids");
      db.exec("ALTER TABLE consumers DROP COLUMN combined_name; ALTER TABLE consumers DROP COLUMN combined_network_ids");
      db.exec(`DROP TABLE key_material; DROP TABLE server_presence; DELETE FROM schema_migrations WHERE id >= 18; ALTER TABLE networks DROP COLUMN poll_nodes; ALTER TABLE devices DROP COLUMN polled_node; DROP TABLE cluster_events; DROP TABLE cluster; DROP TABLE cluster_nodes; DROP TABLE cluster_join_tokens; DROP TABLE cluster_replica`);
      db.exec("DROP TABLE crypto_network_plans; DROP TABLE crypto_device_plans; DROP TABLE crypto_snapshots; DROP TABLE crypto_imports");
      db.exec("DROP TABLE ai_settings; DROP TABLE ai_providers; DROP TABLE ai_runs; DROP TABLE ai_identities");
      db.exec("DROP TABLE agent_installs; DROP TABLE answering_hosts");
      db.exec("DROP TRIGGER interfaces_addresses_insert; DROP TRIGGER interfaces_addresses_update; DROP TRIGGER interfaces_addresses_delete; DROP TABLE device_addresses; DROP INDEX devices_management_address; ALTER TABLE devices DROP COLUMN host_key_changed_at");
      db.exec("DROP INDEX change_events_source; DROP INDEX change_events_key; ALTER TABLE change_events DROP COLUMN source; ALTER TABLE change_events DROP COLUMN crypto_scan_id; ALTER TABLE change_events DROP COLUMN change_key");
      // Migration 66 (operators) needs no undoing: its column went with oidc_settings, and it rebuilds users as they are.
      // Migration 68 also rebuilds routing_peers as it is, with two more protocols allowed.
      // Migration 71 (controllers) rebuilds credentials, networks, devices, and neighbors from the columns it knows, so its own need no undoing either.
      db.exec("DROP TABLE mib_vendors; DROP TABLE host_sightings; DROP TABLE virtual_machine_nics; DROP TABLE virtual_machines; DROP TABLE access_points; DROP TABLE redundancy; DROP TABLE spanning_tree");
      // Migration 73 (device messages): its column of networks goes as migration 71 rebuilds that table, and so does migration 74's (Azure clouds) of credentials.
      db.exec("ALTER TABLE scan_runs DROP COLUMN only_devices");
      // Migrations 65 (the signing request), 64 (configuration rules), 63 (accepted findings), and 62 (webhooks limited to networks and sites).
      db.exec("DROP TABLE config_rule_results; DROP TABLE config_rules; DROP TABLE accepted_findings; DROP TABLE https_request");
      for (const column of ["all_networks", "network_ids", "sites"]) db.exec(`ALTER TABLE webhooks DROP COLUMN ${column}`);
    });
    // A migration after this one that changes a table above must be undone there too.
    expect(LATEST).toBe(76);
    const before = sha256(older);
    const result = await verify(t, older);
    expect(result.code, result.text()).toBe(0);
    expect(result.lines[2]).toBe(`Schema: migration 17, from an older NerdPoll. The ${LATEST - 17} newer migrations NerdPoll applies when it starts on it apply cleanly.`);
    // With no key check, every secret is tried.
    expect(result.lines[3]).toMatch(/^Secrets: \d+ stored secrets decrypt with the current key\.$/);
    expect(sha256(older)).toBe(before);
  });

  it("fails a damaged file, a file that is not a NerdPoll backup, and one from a newer NerdPoll", async () => {
    const { t, file } = await made();
    const damaged = join(t.dataDir, "damaged.db");
    const bytes = readFileSync(file);
    // Overwrite every page after the first with noise: the schema page survives, the tables do not.
    for (let i = 4096; i < bytes.length; i++) bytes[i] = (i * 31) & 0xff;
    writeFileSync(damaged, bytes);
    const broken = await verify(t, damaged);
    expect(broken.code).toBe(1);
    expect(broken.text()).toMatch(/^The backup did not pass: .*It is damaged; use another backup\.$/);

    const text = join(t.dataDir, "notes.txt");
    writeFileSync(text, "not a database\n");
    expect((await verify(t, text)).text()).toBe("The backup did not pass: It is not a SQLite database, so it is not a NerdPoll backup.");
    const other = join(t.dataDir, "other.db");
    const db = new DatabaseSync(other);
    db.exec("CREATE TABLE things (id INTEGER PRIMARY KEY)");
    db.close();
    expect((await verify(t, other)).text()).toBe("The backup did not pass: It is a SQLite database, but not a NerdPoll one.");
    const newer = variant(t, file, "newer.db", (copy) => copy.exec("INSERT INTO schema_migrations (id, name, applied_at) VALUES (999, 'from the future', '2027-01-01T00:00:00.000Z')"));
    expect((await verify(t, newer)).text()).toBe(
      `The backup did not pass: It was made by a newer NerdPoll (migration 999; this one knows up to ${LATEST}). Restore it with that version or a later one, and check it with that version.`,
    );
    expect((await verify(t, join(t.dataDir, "missing.db"))).text()).toBe("The backup did not pass: There is no file at that path.");
  });

  it("fails under another key, says how to check a backup from before a rotation, and lists values it cannot read", async () => {
    const { t, file } = await made();
    const wrong = await verify(t, file, { secretKey: OTHER_HEX });
    expect(wrong.code).toBe(1);
    expect(wrong.text()).toBe(
      "The backup did not pass: The current key is not the one this backup was saved with, so its secrets cannot be read. If it was made before a key rotation, check it with the old key: set NERDPOLL_SECRET_KEY to that key for this command.",
    );
    // No key check (a backup from before migration 18), and one value saved under another key.
    const mixed = variant(t, file, "mixed.db", (db) => {
      db.exec("DELETE FROM key_material");
      const row = db.prepare("SELECT id FROM credentials").get() as { id: number };
      db.prepare("UPDATE credentials SET secret_enc = ? WHERE id = ?").run(new SecretBox(Buffer.from(OTHER_HEX, "hex")).encrypt(COMMUNITY, `credentials:${row.id}:secret`), row.id);
    });
    const id = (t.ctx.db.get<{ id: number }>("SELECT id FROM credentials")!).id;
    expect((await verify(t, mixed)).text()).toBe(
      `The backup did not pass: The current key cannot read 1 stored value: credentials ${id} (secret_enc). If the backup was made with another key, check it with that key: set NERDPOLL_SECRET_KEY to it for this command.`,
    );
    const noKey = await verify(t, file, { secretKey: undefined });
    expect(noKey.text()).toBe(
      "The backup did not pass: There is no key to check its secrets with: NERDPOLL_SECRET_KEY is not set and the data folder has no secret.key. Set NERDPOLL_SECRET_KEY to the key the backup was made with.",
    );
    // With the data folder's key file, as the server reads it.
    writeFileSync(join(t.dataDir, "secret.key"), `${KEY_HEX}\n`, { mode: 0o600 });
    expect((await verify(t, file, { secretKey: undefined })).code).toBe(0);
  });
});
