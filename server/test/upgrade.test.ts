// The upgrade path (#52): a database made by the first build that wrote one
// (migration 1 only), with synthetic data in every table, upgraded by starting
// the current NerdPoll on it. docs/upgrading.md says what these tests show.
import { createHash, randomBytes, scryptSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { createContext } from "../src/context.js";
import { Database, LATEST_MIGRATION, NewerDatabaseError, openDataDatabase } from "../src/db/database.js";
import { MIGRATIONS } from "../src/db/migrations.js";
import { tableResolver } from "../src/discovery/resolve.js";
import { tableTcpProbe } from "../src/discovery/tcp.js";
import { prepareKeys, SECRET_COLUMNS, unreadableSecrets } from "../src/security/keys.js";
import { SecretBox } from "../src/security/secretBox.js";
import { hashToken, SESSION_COOKIE } from "../src/security/sessions.js";
import { base32Encode, normalizeRecoveryCode, totp } from "../src/security/totp.js";
import { fakeAwsFactory } from "./fakeAws.js";
import { fakeAzureFactory } from "./fakeAzure.js";
import { fakeGcpFactory } from "./fakeGcp.js";
import { fakeSnmpFactory, noSsh, syntheticDevice } from "./helpers.js";

/** Placeholder passwords and secrets. Tests only. */
const ADMIN_PASSWORD = "Placeholder-Old-Admin-1";
const NORA_PASSWORD = "Placeholder-Old-Nora-12";
const COMMUNITY = "placeholder-old-community";
const LEGACY_CODE = "aaaa-bbbb-cccc-dddd";
const KEYED_CODE = "eeee-ffff-gggg-hhhh";
const USED_CODE = "mmmm-nnnn-oooo-pppp";
const MFA_SECRET = base32Encode(Buffer.alloc(20, 5));
const PENDING_SECRET = base32Encode(Buffer.alloc(20, 6));
const AT = "2026-01-01T00:00:00.000Z";

/** Every value the first build encrypted, by table, column, and row, in plain text. */
const SECRETS: Record<string, Record<string, Record<number, string>>> = {
  credentials: {
    secret_enc: { 1: COMMUNITY, 3: "placeholder-ssh-password" },
    auth_key_enc: { 2: "placeholder-v3-auth-key" },
    priv_key_enc: { 2: "placeholder-v3-priv-key" },
    private_key_enc: { 3: "placeholder-not-a-real-private-key" },
    passphrase_enc: { 3: "placeholder-key-passphrase" },
  },
  users: { mfa_secret_enc: { 1: MFA_SECRET }, mfa_pending_secret_enc: { 2: PENDING_SECRET } },
  consumers: { token_enc: { 1: "placeholder-nerdgram-token" } },
};

/** The first build's password hash: scrypt N=2^15, r=8, p=1. The current build uses p=3. */
function firstBuildPasswordHash(password: string): string {
  const salt = randomBytes(16);
  const key = scryptSync(password.normalize("NFKC"), salt, 64, { N: 2 ** 15, r: 8, p: 1, maxmem: 128 * 2 ** 15 * 8 * 2 });
  return ["scrypt", 2 ** 15, 8, 1, salt.toString("base64url"), key.toString("base64url")].join("$");
}

const MIB = `OLD-TEST-MIB DEFINITIONS ::= BEGIN
IMPORTS
    MODULE-IDENTITY, OBJECT-IDENTITY, enterprises FROM SNMPv2-SMI;

oldTestMib MODULE-IDENTITY
    LAST-UPDATED "202601010000Z"
    ORGANIZATION "Example"
    CONTACT-INFO "noc@example.com"
    DESCRIPTION "A test MIB."
    ::= { enterprises 99998 }

oldProducts OBJECT IDENTIFIER ::= { oldTestMib 1 }

oldRouter OBJECT-IDENTITY
    STATUS current
    DESCRIPTION "The router."
    ::= { oldProducts 1 }

END
`;

/** Build `<dataDir>/nerdpoll.db` at migration 1, as the first build left it, with a row or more in every table. */
function buildFirstBuildDatabase(dataDir: string, box: SecretBox, sessionToken: string): void {
  const old = new DatabaseSync(join(dataDir, "nerdpoll.db"));
  old.exec("PRAGMA foreign_keys = ON");
  old.exec("CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
  old.exec(MIGRATIONS[0]!.sql);
  old.prepare("INSERT INTO schema_migrations VALUES (1, ?, ?)").run(MIGRATIONS[0]!.name, AT);
  const run = (sql: string, ...params: (string | number | null)[]) => old.prepare(sql).run(...params);
  const secret = (table: string, column: string, id: number) => box.encrypt(SECRETS[table]![column]![id]!, SECRET_COLUMNS.find((item) => item.table === table && item.column === column)!.context(id));

  run(
    `INSERT INTO users (id, username, first_name, role, is_builtin, password_hash, password_changed_at, mfa_enabled, mfa_secret_enc, mfa_last_counter, last_login_at, created_at, updated_at)
     VALUES (1, 'admin', 'Ada', 'admin', 1, ?, ?, 1, ?, 1000, ?, ?, ?)`,
    firstBuildPasswordHash(ADMIN_PASSWORD), AT, secret("users", "mfa_secret_enc", 1), AT, AT, AT,
  );
  run(
    `INSERT INTO users (id, username, first_name, last_name, email, phone, notes, role, password_hash, mfa_pending_secret_enc, failed_logins, created_at, updated_at)
     VALUES (2, 'nora', 'Nora', 'Example', 'nora@example.com', '+1 555 0100', 'Night shift', 'user', ?, ?, 1, ?, ?)`,
    firstBuildPasswordHash(NORA_PASSWORD), secret("users", "mfa_pending_secret_enc", 2), AT, AT,
  );
  // Recovery codes: the first build stored an unkeyed SHA-256; builds since store a keyed HMAC with the h1: prefix.
  run("INSERT INTO recovery_codes (id, user_id, code_hash) VALUES (1, 1, ?)", createHash("sha256").update(normalizeRecoveryCode(LEGACY_CODE)).digest("hex"));
  run("INSERT INTO recovery_codes (id, user_id, code_hash) VALUES (2, 1, ?)", `h1:${box.mac(normalizeRecoveryCode(KEYED_CODE), "recovery_codes:user:1")}`);
  run("INSERT INTO recovery_codes (id, user_id, code_hash, used_at) VALUES (3, 1, ?, ?)", `h1:${box.mac(normalizeRecoveryCode(USED_CODE), "recovery_codes:user:1")}`, AT);
  const now = Date.now();
  run(
    "INSERT INTO sessions (id_hash, user_id, kind, created_at, last_seen_at, expires_at, ip, user_agent) VALUES (?, 2, 'session', ?, ?, ?, '127.0.0.1', 'old browser')",
    hashToken(sessionToken), new Date(now - 3_600_000).toISOString(), new Date(now).toISOString(), new Date(now + 3_600_000).toISOString(),
  );
  run("INSERT INTO audit_log (id, at, user_id, username, action, target, detail, ip) VALUES (1, ?, 1, 'admin', 'network.create', 'HQ', 'from the first build', '127.0.0.1')", AT);

  run("INSERT INTO credentials (id, name, kind, description, secret_enc, created_at, updated_at) VALUES (1, 'Lab v2c', 'snmp_v2c', 'Read-only', ?, ?, ?)", secret("credentials", "secret_enc", 1), AT, AT);
  run(
    `INSERT INTO credentials (id, name, kind, username, snmp_level, auth_protocol, priv_protocol, snmp_context, auth_key_enc, priv_key_enc, created_at, updated_at)
     VALUES (2, 'Lab v3', 'snmp_v3', 'poller', 'authPriv', 'sha', 'aes', 'ctx', ?, ?, ?, ?)`,
    secret("credentials", "auth_key_enc", 2), secret("credentials", "priv_key_enc", 2), AT, AT,
  );
  run(
    `INSERT INTO credentials (id, name, kind, username, secret_enc, private_key_enc, passphrase_enc, created_at, updated_at)
     VALUES (3, 'Lab SSH', 'ssh', 'netops', ?, ?, ?, ?, ?)`,
    secret("credentials", "secret_enc", 3), secret("credentials", "private_key_enc", 3), secret("credentials", "passphrase_enc", 3), AT, AT,
  );
  run("INSERT INTO mibs (id, module_name, file_name, source, object_count, imported_by, created_at) VALUES (1, 'OLD-TEST-MIB', 'OLD-TEST-MIB.txt', ?, 3, 'admin', ?)", MIB, AT);

  run(
    `INSERT INTO networks (id, name, description, site, targets, exclusions, snmp_credential_ids, ssh_credential_ids, ssh_mode, snmp_timeout_ms, snmp_retries,
       crawl_neighbors, crawl_scope, crawl_depth, schedule_enabled, schedule_minutes, next_run_at, last_run_at, created_at, updated_at)
     VALUES (1, 'HQ', 'Head office', 'London', '192.0.2.1', '192.0.2.250', '[1, 2]', '[3]', 'fallback', 500, 0, 1, '192.0.2.0/24', 1, 1, 60, ?, ?, ?, ?)`,
    "2099-01-01T00:00:00.000Z", AT, AT, AT,
  );
  run(
    `INSERT INTO scan_runs (id, network_id, trigger, requested_by, status, started_at, finished_at, hosts_total, hosts_done, devices_found, devices_new, log, created_at)
     VALUES (1, 1, 'manual', 'admin', 'completed', ?, ?, 2, 2, 2, 2, 'Found core1 and dist1.', ?)`,
    AT, AT, AT,
  );
  run(
    `INSERT INTO devices (id, network_id, management_ip, hostname, sys_name, sys_descr, sys_object_id, vendor, model, serial, role, site, status,
       snmp_credential_id, snmp_version, uptime_seconds, first_seen_at, last_seen_at, last_polled_at, last_scan_run_id)
     VALUES (10, 1, '192.0.2.1', 'core1.example.com', 'core1', 'Old router OS', '1.3.6.1.4.1.99998.1.1', 'Example', 'R1', 'SN-OLD-1', 'router', 'London', 'up',
       1, 'v2c', 86400, ?, ?, ?, 1)`,
    AT, AT, AT,
  );
  run(
    `INSERT INTO devices (id, network_id, management_ip, sys_name, status, ssh_credential_id, ssh_host_key, first_seen_at, last_seen_at, last_polled_at, last_scan_run_id)
     VALUES (11, 1, '192.0.2.2', 'dist1', 'unreachable', 3, 'ssh-ed25519 placeholder-host-key', ?, ?, ?, 1)`,
    AT, AT, AT,
  );
  run(
    `INSERT INTO interfaces (id, device_id, if_index, name, descr, alias, if_type, mtu, speed_mbps, mac, admin_status, oper_status, ipv4)
     VALUES (100, 10, 1, 'Gi0/1', 'GigabitEthernet0/1', 'to dist1', 6, 1500, 1000, '00:00:5e:00:53:01', 'up', 'up', '[{"address":"192.0.2.1","prefix":24}]')`,
  );
  run("INSERT INTO interfaces (id, device_id, if_index, name, ipv4) VALUES (101, 10, 2, 'Gi0/2', '[]')");
  run("INSERT INTO interfaces (id, device_id, if_index, name, ipv4) VALUES (102, 11, 1, 'Gi1/0/1', '[{\"address\":\"192.0.2.2\",\"prefix\":24}]')");
  run(
    `INSERT INTO neighbors (id, device_id, protocol, source, local_interface, remote_name, remote_interface, remote_platform, remote_ip, remote_chassis_id, remote_capabilities)
     VALUES (200, 10, 'lldp', 'snmp', 'Gi0/1', 'dist1', 'Gi1/0/1', 'Example switch', '192.0.2.2', '00:00:5e:00:53:02', 'bridge')`,
  );
  run("INSERT INTO neighbors (id, device_id, protocol, source, local_interface, remote_name, remote_interface) VALUES (201, 11, 'cdp', 'ssh', 'Gi1/0/1', 'core1', 'Gi0/1')");
  run(
    `INSERT INTO consumers (id, kind, name, base_url, token_enc, auto_sync, folder, view, last_sync_at, last_sync_status, last_sync_message, created_at, updated_at)
     VALUES (1, 'nerdgram', 'Lab NerdGram', 'https://nerdgram.example.com', ?, 1, 'Old folder', 'layered', ?, 'ok', 'Sent 1 network.', ?, ?)`,
    secret("consumers", "token_enc", 1), AT, AT, AT,
  );
  run("INSERT INTO settings (key, value) VALUES ('allowUserScans', 'true'), ('scanHistoryPerNetwork', '20'), ('maxConcurrentScans', '1')");
  old.close();
}

/** Every row of a table, ordered by its primary key (rowid), with only the given columns. */
function rows(db: DatabaseSync, table: string, columns: string[]): unknown[] {
  return db.prepare(`SELECT ${columns.map((name) => `"${name}"`).join(", ")} FROM ${table} ORDER BY rowid`).all();
}

/** The schema as SQLite keeps it: every table, index, and trigger with its SQL. */
function schemaOf(db: DatabaseSync): unknown[] {
  return db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all();
}

const MIGRATION_1_TABLES = ["users", "recovery_codes", "sessions", "audit_log", "credentials", "mibs", "networks", "scan_runs", "devices", "interfaces", "neighbors", "consumers", "settings"];

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "nerdpoll-upgrade-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe("upgrade path", () => {
  it("upgrades a first-build database to the current schema with every row, value, and secret, and the app works on it", async () => {
    const dataDir = tempDir();
    const box = new SecretBox(Buffer.alloc(32, 9));
    const sessionToken = randomBytes(32).toString("base64url");
    buildFirstBuildDatabase(dataDir, box, sessionToken);

    // What the first build left, before the upgrade: every table it made, every column, every row.
    const before = new DatabaseSync(join(dataDir, "nerdpoll.db"));
    const columns = new Map(MIGRATION_1_TABLES.map((table) => [table, (before.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((column) => column.name)]));
    const tables = (before.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name <> 'schema_migrations' ORDER BY name").all() as { name: string }[]).map((row) => row.name);
    expect(tables).toEqual([...MIGRATION_1_TABLES].sort());
    for (const table of MIGRATION_1_TABLES) expect(rows(before, table, columns.get(table)!).length, table).toBeGreaterThan(0);
    const kept = new Map(MIGRATION_1_TABLES.map((table) => [table, rows(before, table, columns.get(table)!)]));
    before.close();

    // Start as index.ts does: open the data folder's database, which migrates it, then prepare the keys.
    const db = openDataDatabase(dataDir);
    cleanup.push(() => db.close());

    // The same schema as a new install, every migration recorded once, and the first build's own record kept.
    const fresh = new Database(":memory:");
    expect(schemaOf(db.raw)).toEqual(schemaOf(fresh.raw));
    fresh.close();
    expect(db.all("SELECT id, name FROM schema_migrations ORDER BY id")).toEqual(MIGRATIONS.map((migration) => ({ id: migration.id, name: migration.name })));
    expect(db.get("SELECT applied_at FROM schema_migrations WHERE id = 1")).toEqual({ applied_at: AT });
    expect(LATEST_MIGRATION).toBe(MIGRATIONS.at(-1)!.id);
    expect(db.all("PRAGMA integrity_check")).toEqual([{ integrity_check: "ok" }]);
    expect(db.all("PRAGMA foreign_key_check")).toEqual([]);
    expect(db.get("PRAGMA foreign_keys")).toEqual({ foreign_keys: 1 });
    expect(db.get("PRAGMA journal_mode")).toEqual({ journal_mode: "wal" });

    // Every row and value the first build stored is still there, under the same id. The
    // devices table was rebuilt twice (migrations 3 and 11) and credentials once (3); their
    // interfaces, neighbors, and references came through.
    for (const table of MIGRATION_1_TABLES) expect(rows(db.raw, table, columns.get(table)!), table).toEqual(kept.get(table));

    // Columns added since hold their defaults.
    expect(db.get("SELECT netbox_connection_id, netbox_site_id FROM networks")).toEqual({ netbox_connection_id: null, netbox_site_id: null });
    expect(db.get("SELECT config_backups FROM networks")).toEqual({ config_backups: 0 });
    expect(db.get("SELECT COUNT(*) AS n FROM config_backups")).toEqual({ n: 0 });
    // Migration 40 (#135): single sign-on is off, and every user stays a local one.
    expect(db.get("SELECT COUNT(*) AS n FROM oidc_settings")).toEqual({ n: 0 });
    expect(db.get("SELECT COUNT(*) AS n FROM users WHERE oidc_subject IS NOT NULL")).toEqual({ n: 0 });
    // Migration 66 (#285) rebuilds users to allow operators: the index that keeps one built-in admin is there, nobody's role changed (above), and no group makes an operator.
    expect(() => db.run("UPDATE users SET is_builtin = 1 WHERE id = 2")).toThrow(/UNIQUE/);
    expect(db.all("SELECT name FROM pragma_table_info('oidc_settings') WHERE name = 'operator_groups'")).toEqual([{ name: "operator_groups" }]);
    // Migration 41 (#136): no cloud tunnel has IKE settings until its network's next cloud scan.
    expect(db.get("SELECT COUNT(*) AS n FROM declared_links WHERE ike <> ''")).toEqual({ n: 0 });
    expect(db.get("SELECT kind, cloud_credential_id, cloud_scope, include_instances, ssh_discovery, collect_endpoints, stale_after_days, remove_after_days, omit_stale FROM networks")).toEqual({
      kind: "devices",
      cloud_credential_id: null,
      cloud_scope: "",
      include_instances: 0,
      ssh_discovery: 0,
      collect_endpoints: 0,
      stale_after_days: 0,
      remove_after_days: 0,
      omit_stale: 0,
    });
    expect(db.all("SELECT id, polled_via, cloud_resource_id, cloud_account, cloud_region, cloud_details, tcp_answer, stale_since FROM devices ORDER BY id")).toEqual([
      { id: 10, polled_via: "snmp", cloud_resource_id: "", cloud_account: "", cloud_region: "", cloud_details: "{}", tcp_answer: "", stale_since: null },
      { id: 11, polled_via: "snmp", cloud_resource_id: "", cloud_account: "", cloud_region: "", cloud_details: "{}", tcp_answer: "", stale_since: null },
    ]);
    expect(db.all("SELECT DISTINCT ipv6, vrf, member_of, switchport_mode, access_vlan, native_vlan, trunk_vlans FROM interfaces")).toEqual([
      { ipv6: "[]", vrf: "", member_of: "", switchport_mode: "", access_vlan: null, native_vlan: null, trunk_vlans: null },
    ]);
    expect(db.all("SELECT DISTINCT remote_ip_source FROM neighbors")).toEqual([{ remote_ip_source: "" }]);
    // Device ids are never used again: the high water starts at the newest old device.
    expect(db.get("SELECT value FROM id_high_water WHERE name = 'devices'")).toEqual({ value: 11 });
    expect(db.all("SELECT DISTINCT cloud_role_arn, external_id_enc, cloud_tenant FROM credentials")).toEqual([{ cloud_role_arn: "", external_id_enc: null, cloud_tenant: "" }]);
    // gNMI (#155): the rebuild in migration 43 keeps every credential and gives each the gNMI columns, empty and TLS on.
    expect(db.all("SELECT DISTINCT gnmi_ca, gnmi_client_cert, gnmi_server_name, gnmi_plaintext FROM credentials")).toEqual([
      { gnmi_ca: "", gnmi_client_cert: "", gnmi_server_name: "", gnmi_plaintext: 0 },
    ]);
    // gNMI polling (#156): migration 44 rebuilds devices, neighbors, and routing peers with 'gnmi' allowed, keeping
    // every row, and turns gNMI off on every network, on the IANA port, with no credential.
    expect(db.all("SELECT DISTINCT gnmi_mode, gnmi_port, gnmi_credential_ids FROM networks")).toEqual([{ gnmi_mode: "off", gnmi_port: 9339, gnmi_credential_ids: "[]" }]);
    expect(db.all("SELECT DISTINCT gnmi_credential_id FROM devices")).toEqual([{ gnmi_credential_id: null }]);
    expect(db.get<{ sql: string }>("SELECT sql FROM sqlite_master WHERE name = 'devices_management_ip'")?.sql).toContain("'gnmi'");
    expect(db.get("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'devices_id_high_water'")).toEqual({ name: "devices_id_high_water" });
    expect(db.get("SELECT change_count, change_summary FROM scan_runs")).toEqual({ change_count: null, change_summary: "" });
    // The first build's NerdGram connection sends every network as before, with NerdGram's default layout (#117);
    // its address is https://, so plain HTTP stays off.
    expect(db.get("SELECT all_networks, network_ids, group_by, direction, include_down, allow_http FROM consumers WHERE id = 1")).toEqual({
      all_networks: 1,
      network_ids: "[]",
      group_by: "",
      direction: "LR",
      include_down: 0,
      allow_http: 0,
    });
    // It checks cabling after a sync, against the cable maps its diagrams link (#129); it names none of its own.
    expect(db.get("SELECT cable_check, cable_maps FROM consumers WHERE id = 1")).toEqual({ cable_check: 1, cable_maps: "[]" });
    // It checks IP and VLAN plans after a sync, against the plans its diagrams link (#130); it names none of its own.
    expect(db.get("SELECT plan_check, ip_plans FROM consumers WHERE id = 1")).toEqual({ plan_check: 1, ip_plans: "[]" });
    for (const table of ["routing_peers", "declared_links", "vlans", "endpoints", "change_events", "webhooks", "webhook_deliveries", "api_tokens", "key_material", "server_presence", "netbox_connections", "aged_out_devices", "nerdgram_diagrams", "nerdgram_cable_checks", "nerdgram_plan_checks"]) {
      expect(db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)?.n, table).toBe(0);
    }

    // The key: every value the first build encrypted decrypts with its own associated data,
    // and the first start writes the key check.
    expect(unreadableSecrets(db, box)).toEqual([]);
    for (const [table, byColumn] of Object.entries(SECRETS)) {
      for (const [column, byId] of Object.entries(byColumn)) {
        const context = SECRET_COLUMNS.find((item) => item.table === table && item.column === column)!.context;
        for (const [id, plain] of Object.entries(byId)) {
          const stored = db.get<{ v: string }>(`SELECT ${column} AS v FROM ${table} WHERE id = ?`, [Number(id)])!.v;
          expect(box.decrypt(stored, context(Number(id))), `${table}.${column} ${id}`).toBe(plain);
        }
      }
    }
    expect(prepareKeys(db, box)).toBe("created");
    expect(prepareKeys(db, box)).toBe("matches");

    const config = loadConfig({ NERDPOLL_DATA_DIR: dataDir, NERDPOLL_SCHEDULER: "off" }, "0.0.0-test");
    config.clientDist = join(dataDir, "no-client");
    const agents = {
      "192.0.2.1": syntheticDevice({
        sysName: "core1",
        sysObjectId: "1.3.6.1.4.1.99998.1.1",
        sysDescr: "Old router OS 2",
        community: COMMUNITY,
        interfaces: [
          { ifIndex: 1, name: "Gi0/1", ip: "192.0.2.1", mask: "255.255.255.0" },
          { ifIndex: 2, name: "Gi0/2" },
          { ifIndex: 3, name: "Gi0/3" },
        ],
      }),
    };
    const ctx = createContext(config, db, box, {
      snmpFactory: fakeSnmpFactory(agents),
      sshRunner: noSsh,
      resolver: tableResolver({}),
      tcpProbe: tableTcpProbe({}),
      awsApi: fakeAwsFactory([]),
      azureApi: fakeAzureFactory([]),
      gcpApi: fakeGcpFactory([]),
    });
    cleanup.push(async () => {
      await ctx.discovery.stop();
      ctx.feeds.stop();
      await ctx.feeds.idle();
      ctx.webhooks.stop();
      await ctx.webhooks.idle();
    });
    await ctx.users.ensureBuiltinAdmin(dataDir, undefined);
    const app = createApp(ctx);

    // Each store reads what the first build wrote.
    expect(ctx.users.list().map((user) => user.username)).toEqual(["admin", "nora"]);
    expect(ctx.users.activeMfaSecret(ctx.users.byId(1)!)).toBe(MFA_SECRET);
    expect(ctx.users.pendingMfaSecret(ctx.users.byId(2)!)).toBe(PENDING_SECRET);
    expect(ctx.credentials.resolve(1)).toMatchObject({ kind: "snmp_v2c", community: COMMUNITY });
    expect(ctx.credentials.resolve(2)).toMatchObject({ kind: "snmp_v3", username: "poller", level: "authPriv", authKey: "placeholder-v3-auth-key", privKey: "placeholder-v3-priv-key", context: "ctx" });
    expect(ctx.credentials.resolve(3)).toMatchObject({ kind: "ssh", username: "netops", password: "placeholder-ssh-password", privateKey: "placeholder-not-a-real-private-key", passphrase: "placeholder-key-passphrase" });
    expect(ctx.settings.get()).toMatchObject({ allowUserScans: true, scanHistoryPerNetwork: 20, maxConcurrentScans: 1, changeRetentionDays: 90, webhookLogDays: 30 });
    expect(ctx.mibs.list().map((mib) => mib.module_name)).toEqual(["OLD-TEST-MIB"]);

    // People stay signed in: a session from before the upgrade still works.
    const me = await request(app).get("/api/auth/me").set("Cookie", `${SESSION_COOKIE}=${sessionToken}`);
    expect(me.status, JSON.stringify(me.body)).toBe(200);
    expect(me.body.user).toMatchObject({ username: "nora", firstName: "Nora", email: "nora@example.com", role: "user" });

    // The admin signs in with the old password and authenticator; the first build's weaker hash is replaced.
    const admin = request.agent(app);
    const login = await admin.post("/api/auth/login").send({ username: "admin", password: ADMIN_PASSWORD });
    expect(login.status, JSON.stringify(login.body)).toBe(200);
    expect(login.body.mfaRequired).toBe(true);
    const mfa = await admin.post("/api/auth/mfa").send({ code: totp(MFA_SECRET) });
    expect(mfa.status, JSON.stringify(mfa.body)).toBe(200);
    expect(mfa.body.recoveryCodesLeft).toBe(2);
    expect(db.get<{ password_hash: string }>("SELECT password_hash FROM users WHERE id = 1")!.password_hash).toMatch(/^scrypt\$32768\$8\$3\$/);

    // Both kinds of recovery code still sign in, once each; a code used before the upgrade does not.
    const withCode = async (code: string) => {
      const agent = request.agent(app);
      expect((await agent.post("/api/auth/login").send({ username: "admin", password: ADMIN_PASSWORD })).status).toBe(200);
      return agent.post("/api/auth/mfa").send({ code });
    };
    expect((await withCode(USED_CODE)).status).toBe(401);
    const legacy = await withCode(LEGACY_CODE);
    expect(legacy.status, JSON.stringify(legacy.body)).toBe(200);
    expect(legacy.body.recoveryCodesLeft).toBe(1);
    const keyed = await withCode(KEYED_CODE);
    expect(keyed.status, JSON.stringify(keyed.body)).toBe(200);
    expect(keyed.body.recoveryCodesLeft).toBe(0);
    expect((await withCode(LEGACY_CODE)).status).toBe(401);

    // The old inventory reads through the API, with its interfaces and neighbors.
    const devices = await admin.get("/api/devices").query({ networkId: 1 });
    expect(devices.status, JSON.stringify(devices.body)).toBe(200);
    expect(devices.body.items.map((device: { id: number; sysName: string; status: string }) => [device.id, device.sysName, device.status])).toEqual([
      [10, "core1", "up"],
      [11, "dist1", "unreachable"],
    ]);
    const core = await admin.get("/api/devices/10");
    expect(core.status, JSON.stringify(core.body)).toBe(200);
    expect(core.body.interfaces.map((item: { name: string }) => item.name)).toEqual(["Gi0/1", "Gi0/2"]);
    expect(core.body.neighbors.map((item: { remoteName: string }) => item.remoteName)).toEqual(["dist1"]);

    // The first build's scan log reads line by line (#109), from its text column.
    const oldLog = await admin.get("/api/scans/1/log");
    expect(oldLog.status, JSON.stringify(oldLog.body)).toBe(200);
    expect(oldLog.body).toMatchObject({ total: 1, lines: 1, dropped: 0, items: [{ n: 1, text: "Found core1 and dist1.", problem: false }] });
    expect((await admin.get("/api/scans/1")).body.log).toContain("Found core1 and dist1.");
    // A run from the first build was never resumed (#110), and holds nothing to resume from.
    expect((await admin.get("/api/scans/1")).body.run).toMatchObject({ status: "completed", resumes: 0 });
    expect(db.get("SELECT resume_state, checkpoint, resumes FROM scan_runs WHERE id = 1")).toEqual({ resume_state: "", checkpoint: "", resumes: 0 });

    // A scan of the old network runs with the old credential, and updates the old device in place.
    const started = await admin.post("/api/networks/1/scan").send();
    expect(started.status, JSON.stringify(started.body)).toBe(202);
    await ctx.discovery.idle();
    const scanned = await admin.get(`/api/scans/${started.body.run.id}`);
    expect(scanned.body.run.status, scanned.body.log).toBe("completed");
    expect(started.body.run.id).toBe(2);
    expect(db.get("SELECT id, sys_descr, last_scan_run_id, snmp_credential_id FROM devices WHERE management_ip = '192.0.2.1'")).toEqual({
      id: 10,
      sys_descr: "Old router OS 2",
      last_scan_run_id: 2,
      snmp_credential_id: 1,
    });
    expect(db.all("SELECT if_index, name FROM interfaces WHERE device_id = 10 ORDER BY if_index")).toEqual([
      { if_index: 1, name: "Gi0/1" },
      { if_index: 2, name: "Gi0/2" },
      { if_index: 3, name: "Gi0/3" },
    ]);
    // The upgraded database records what the scan changed, as a new install's does.
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM change_events WHERE device_id = 10")!.n).toBeGreaterThan(0);
    expect(db.all("PRAGMA foreign_key_check")).toEqual([]);
  });

  it("leaves the database as it was before a migration that fails", () => {
    const dataDir = tempDir();
    const file = join(dataDir, "nerdpoll.db");
    const db = new Database(file);
    const at = new Date().toISOString();
    db.run("INSERT INTO networks (id, name, targets, created_at, updated_at) VALUES (1, 'HQ', '192.0.2.1', ?, ?)", [at, at]);
    db.run("INSERT INTO scan_runs (network_id, trigger, status, created_at) VALUES (1, 'manual', 'completed', ?)", [at]);
    db.run("INSERT INTO devices (network_id, management_ip, first_seen_at, last_seen_at, last_polled_at) VALUES (1, '192.0.2.1', ?, ?, ?)", [at, at, at]);
    const schema = schemaOf(db.raw);
    db.close();

    const failing = [
      // A statement fails partway: the column added before it is rolled back.
      { id: LATEST_MIGRATION + 1, name: "fails partway", sql: "ALTER TABLE devices ADD COLUMN half_done TEXT; INSERT INTO no_such_table VALUES (1);" },
      // A table rebuild that would leave rows pointing at nothing: the foreign key check stops it.
      { id: LATEST_MIGRATION + 1, name: "breaks references", rebuild: true, sql: "DROP TABLE networks; CREATE TABLE networks (id INTEGER PRIMARY KEY, name TEXT);" },
    ];
    for (const migration of failing) {
      MIGRATIONS.push(migration);
      try {
        expect(() => new Database(file), migration.name).toThrow(migration.rebuild ? /would break 2 foreign key reference/ : /no such table/);
      } finally {
        MIGRATIONS.pop();
      }
      const after = new Database(file);
      expect(schemaOf(after.raw), migration.name).toEqual(schema);
      expect(after.get<{ id: number }>("SELECT MAX(id) AS id FROM schema_migrations")!.id).toBe(LATEST_MIGRATION);
      expect(after.get("SELECT name FROM networks")).toEqual({ name: "HQ" });
      expect(after.get<{ n: number }>("SELECT COUNT(*) AS n FROM devices WHERE network_id = 1")!.n).toBe(1);
      expect(after.get("PRAGMA foreign_keys")).toEqual({ foreign_keys: 1 });
      after.close();
    }
  });

  it("refuses to start on a database a newer NerdPoll has changed, and changes nothing", () => {
    const dataDir = tempDir();
    const file = join(dataDir, "nerdpoll.db");
    const db = new Database(file);
    db.run("INSERT INTO schema_migrations (id, name, applied_at) VALUES (?, 'from a newer build', ?)", [LATEST_MIGRATION + 1, new Date().toISOString()]);
    const schema = schemaOf(db.raw);
    db.close();

    expect(() => openDataDatabase(dataDir)).toThrow(NewerDatabaseError);
    expect(() => new Database(file)).toThrow(
      `This database was changed by a newer NerdPoll (migration ${LATEST_MIGRATION + 1}; this version knows up to ${LATEST_MIGRATION}), so this version does not start on it. Start the newer version, or restore the backup made before the upgrade.`,
    );
    const raw = new DatabaseSync(file);
    expect(schemaOf(raw)).toEqual(schema);
    raw.close();
  });
});
