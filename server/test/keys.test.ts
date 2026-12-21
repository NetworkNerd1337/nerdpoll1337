// Encryption key rotation (#21 step 2, #46): every stored secret is
// re-encrypted under a new key in one transaction, recovery codes and TOTP
// keep working, nothing changes on any failure, and no key is ever printed.
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { rotateKey } from "../src/cli/rotateKey.js";
import { createContext } from "../src/context.js";
import { Database } from "../src/db/database.js";
import { MIGRATIONS } from "../src/db/migrations.js";
import { prepareKeys, rotateSecrets, RotationError, SECRET_COLUMNS, serverSeenSeconds, startPresence, unreadableSecrets } from "../src/security/keys.js";
import { loadMasterKey, SecretBox, SecretUnreadableError } from "../src/security/secretBox.js";
import { totp } from "../src/security/totp.js";
import { fakeGcpFactory } from "./fakeGcp.js";
import { fakeAwsFactory } from "./fakeAws.js";
import { fakeAzureFactory } from "./fakeAzure.js";
import { adminAgent, fakeSnmpFactory, makeTestApp, NEW_ADMIN_PASSWORD, noSsh, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

/** The key makeTestApp's SecretBox uses. */
const OLD_KEY = Buffer.alloc(32, 7);
const NEW_KEY = Buffer.alloc(32, 9);
const OLD_HEX = OLD_KEY.toString("hex");
const NEW_HEX = NEW_KEY.toString("hex");

const COMMUNITY = "placeholder-rotate-community";
const NERDGRAM_TOKEN = "placeholder-rotate-nerdgram-token";
const WEBHOOK_URL = "https://hooks.example.com/services/T0000/B0000/placeholderrotatepath";
const WEBHOOK_SECRET = "placeholder-rotate-signing-secret";
const FEED_URL = "https://inventory.example.com/nerdpoll/placeholderrotatefeed";
const FEED_SECRET = "placeholder-rotate-feed-secret";
const NETBOX_TOKEN = "placeholder-rotate-netbox-token";
const PENDING_TOTP = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";

/** A test app with a secret in every SecretBox column, each saved through its own store. */
async function seeded() {
  test = await makeTestApp();
  const admin = await adminAgent(test);
  const { ctx } = test;
  const v2c = ctx.credentials.create({ name: "v2c", kind: "snmp_v2c", secrets: { secret: COMMUNITY } });
  const v3 = ctx.credentials.create({
    name: "v3",
    kind: "snmp_v3",
    username: "netops",
    snmpLevel: "authPriv",
    authProtocol: "sha256",
    privProtocol: "aes",
    secrets: { authKey: "placeholder-auth-key", privKey: "placeholder-priv-key" },
  });
  const ssh = ctx.credentials.create({ name: "ssh", kind: "ssh", username: "netops", secrets: { secret: "placeholder-ssh-pass", passphrase: "placeholder-passphrase" } });
  const aws = ctx.credentials.create({ name: "aws", kind: "aws", username: "AKIAIOSFODNN7EXAMPLE", roleArn: "arn:aws:iam::111122223333:role/NerdPollReadOnly", secrets: { secret: "placeholder-aws-secret", externalId: "placeholder-external-id" } });
  expect((await admin.post("/api/nerdgram").send({ name: "Main", baseUrl: "https://nerdgram.example.com", token: NERDGRAM_TOKEN })).status).toBe(201);
  const hook = await admin.post("/api/webhooks").send({ name: "Alerts", url: WEBHOOK_URL, format: "slack", events: ["scan.failed"], secret: WEBHOOK_SECRET });
  expect(hook.status).toBe(201);
  expect((await admin.post("/api/feeds").send({ name: "Inventory", url: FEED_URL, secret: FEED_SECRET })).status).toBe(201);
  expect((await admin.post("/api/netbox").send({ name: "NetBox", url: "https://netbox.example.com", token: NETBOX_TOKEN })).status).toBe(201);
  // A user part way through two-factor setup has a pending secret.
  expect((await admin.post("/api/users").send({ username: "pat", role: "user", password: "Placeholder-User-Pass-1", mustChangePassword: false })).status).toBe(201);
  const pat = ctx.users.byUsername("pat")!;
  ctx.users.setPendingMfaSecret(pat.id, PENDING_TOTP);
  // The private key is checked by the route, not the store: any text stands for it here.
  ctx.db.run("UPDATE credentials SET private_key_enc = ? WHERE id = ?", [ctx.box.encrypt("placeholder private key text", `credentials:${ssh.id}:privateKey`), ssh.id]);
  return { admin, ids: { v2c: v2c.id, v3: v3.id, ssh: ssh.id, aws: aws.id, pat: pat.id } };
}

/** A second app on the same database with another key, as the server after a restart. */
function restarted(t: TestApp, key: Buffer) {
  const box = new SecretBox(key);
  const status = prepareKeys(t.ctx.db, box);
  const ctx = createContext(t.ctx.config, t.ctx.db, box, {
    snmpFactory: fakeSnmpFactory({}),
    sshRunner: noSsh,
    awsApi: fakeAwsFactory([]),
    azureApi: fakeAzureFactory([]),
    gcpApi: fakeGcpFactory([]),
  });
  return { status, ctx, app: createApp(ctx) };
}

describe("the list of encrypted columns", () => {
  it("names every _enc column in the schema, and nothing else", () => {
    const db = new Database(":memory:");
    const tables = db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map((row) => row.name);
    const inSchema = tables.flatMap((table) => db.all<{ name: string }>(`PRAGMA table_info(${table})`).filter((column) => column.name.endsWith("_enc")).map((column) => `${table}.${column.name}`));
    expect(SECRET_COLUMNS.map((column) => `${column.table}.${column.column}`).sort()).toEqual(inSchema.sort());
    db.close();
  });

  it("migration 18 adds the key check and server presence tables", () => {
    expect(MIGRATIONS.find((item) => item.id === 18)?.name).toBe("Key check and server presence");
    const db = new Database(":memory:");
    expect(db.all<{ name: string }>("PRAGMA table_info(key_material)").map((row) => row.name)).toEqual(["name", "value_enc", "updated_at"]);
    expect(db.all<{ name: string }>("PRAGMA table_info(server_presence)").map((row) => row.name)).toEqual(["id", "pid", "host", "started_at", "seen_at"]);
    db.close();
  });
});

describe("the key check", () => {
  it("is written at the first start, and tells the right key from a wrong one", () => {
    const db = new Database(":memory:");
    expect(prepareKeys(db, new SecretBox(OLD_KEY))).toBe("created");
    expect(prepareKeys(db, new SecretBox(OLD_KEY))).toBe("matches");
    expect(prepareKeys(db, new SecretBox(NEW_KEY))).toBe("mismatch");
    db.close();
  });

  it("is not written under a key that cannot read the secrets already stored", async () => {
    await seeded();
    const db = test!.ctx.db;
    db.run("DELETE FROM key_material");
    expect(prepareKeys(db, new SecretBox(NEW_KEY))).toBe("unknown");
    expect(db.get("SELECT 1 FROM key_material")).toBeUndefined();
    expect(prepareKeys(db, new SecretBox(OLD_KEY))).toBe("created");
  });
});

describe("rotateSecrets", () => {
  it("re-encrypts every secret, each still readable through its own store, and recovery codes and TOTP keep working", async () => {
    const { ids } = await seeded();
    const t = test!;
    const db = t.ctx.db;
    const oldBox = new SecretBox(OLD_KEY);
    expect(prepareKeys(db, oldBox)).toBe("created");
    const before = db.all<Record<string, string>>("SELECT * FROM credentials ORDER BY id");

    const count = rotateSecrets(db, oldBox, new SecretBox(NEW_KEY));
    // v2c 1, v3 2, ssh 3, aws 2, the admin's TOTP 1, pat's pending TOTP 1, NerdGram 1, webhook 2, feed 2.
    expect(count).toBe(16);
    const after = db.all<Record<string, string>>("SELECT * FROM credentials ORDER BY id");
    expect(after.map((row) => row.secret_enc)).not.toEqual(before.map((row) => row.secret_enc));
    expect(unreadableSecrets(db, new SecretBox(NEW_KEY))).toEqual([]);
    expect(unreadableSecrets(db, new SecretBox(OLD_KEY))).toHaveLength(18);

    const next = restarted(t, NEW_KEY);
    expect(next.status).toBe("matches");
    expect(next.ctx.credentials.resolve(ids.v2c)).toMatchObject({ community: COMMUNITY });
    expect(next.ctx.credentials.resolve(ids.v3)).toMatchObject({ authKey: "placeholder-auth-key", privKey: "placeholder-priv-key" });
    expect(next.ctx.credentials.resolve(ids.ssh)).toMatchObject({ password: "placeholder-ssh-pass", privateKey: "placeholder private key text", passphrase: "placeholder-passphrase" });
    expect(next.ctx.credentials.resolve(ids.aws)).toMatchObject({ secretAccessKey: "placeholder-aws-secret", externalId: "placeholder-external-id" });
    expect(next.ctx.users.pendingMfaSecret(next.ctx.users.byId(ids.pat)!)).toBe(PENDING_TOTP);
    expect(db.get<{ token_enc: string }>("SELECT token_enc FROM consumers")).toBeTruthy();
    expect(next.ctx.box.decrypt(db.get<{ token_enc: string; id: number }>("SELECT id, token_enc FROM consumers")!.token_enc, "consumers:1:token")).toBe(NERDGRAM_TOKEN);
    const hook = db.get<{ id: number; url_enc: string; secret_enc: string }>("SELECT id, url_enc, secret_enc FROM webhooks")!;
    expect(next.ctx.box.decrypt(hook.url_enc, `webhooks:${hook.id}:url`)).toBe(WEBHOOK_URL);
    expect(next.ctx.box.decrypt(hook.secret_enc, `webhooks:${hook.id}:secret`)).toBe(WEBHOOK_SECRET);
    const feed = db.get<{ id: number; url_enc: string; secret_enc: string }>("SELECT id, url_enc, secret_enc FROM feeds")!;
    expect(next.ctx.box.decrypt(feed.url_enc, `feeds:${feed.id}:url`)).toBe(FEED_URL);
    expect(next.ctx.box.decrypt(feed.secret_enc, `feeds:${feed.id}:secret`)).toBe(FEED_SECRET);
    const netbox = db.get<{ id: number; token_enc: string }>("SELECT id, token_enc FROM netbox_connections")!;
    expect(next.ctx.box.decrypt(netbox.token_enc, `netbox_connections:${netbox.id}:token`)).toBe(NETBOX_TOKEN);

    // Signing in after the rotation: the password, then a recovery code made under the old key.
    const agent = request.agent(next.app);
    expect((await agent.post("/api/auth/login").send({ username: "admin", password: NEW_ADMIN_PASSWORD })).body.mfaRequired).toBe(true);
    expect((await agent.post("/api/auth/mfa").send({ code: t.adminRecoveryCodes[0] })).status).toBe(200);
    // And with a TOTP code from the secret stored under the old key.
    t.ctx.db.run("UPDATE users SET mfa_last_counter = NULL WHERE username = 'admin'");
    const second = request.agent(next.app);
    await second.post("/api/auth/login").send({ username: "admin", password: NEW_ADMIN_PASSWORD });
    expect((await second.post("/api/auth/mfa").send({ code: totp(t.adminTotpSecret) })).status).toBe(200);

    // A second rotation keeps the recovery codes too: the MAC key moves with the secrets.
    const third = new SecretBox(Buffer.alloc(32, 11));
    expect(rotateSecrets(db, next.ctx.box, third)).toBe(16);
    const later = restarted(t, Buffer.alloc(32, 11));
    expect(later.status).toBe("matches");
    const agent3 = request.agent(later.app);
    await agent3.post("/api/auth/login").send({ username: "admin", password: NEW_ADMIN_PASSWORD });
    expect((await agent3.post("/api/auth/mfa").send({ code: t.adminRecoveryCodes[1] })).status).toBe(200);

    const audit = t.ctx.audit.page(0, 50).items.filter((item) => item.action === "key.rotate");
    expect(audit).toHaveLength(2);
    expect(audit[0]).toMatchObject({ username: "", target: "secret key", detail: "16 stored secrets re-encrypted under a new key" });
  });

  it("changes nothing with a wrong current key, the same key, or a value the current key cannot read", async () => {
    await seeded();
    const db = test!.ctx.db;
    const oldBox = new SecretBox(OLD_KEY);
    prepareKeys(db, oldBox);
    const snapshot = () => JSON.stringify(SECRET_COLUMNS.map((column) => db.all(`SELECT ${column.column} FROM ${column.table} ORDER BY ${column.key}`)));
    const start = snapshot();

    expect(() => rotateSecrets(db, new SecretBox(Buffer.alloc(32, 3)), new SecretBox(NEW_KEY))).toThrow(/not the one this database was saved with/);
    expect(() => rotateSecrets(db, oldBox, new SecretBox(OLD_KEY))).toThrow(RotationError);
    expect(snapshot()).toBe(start);

    // A value saved under some other key, as after an earlier key was lost.
    const v2c = test!.ctx.credentials.list().find((row) => row.name === "v2c")!;
    db.run("UPDATE credentials SET secret_enc = ? WHERE id = ?", [new SecretBox(Buffer.alloc(32, 5)).encrypt("x", `credentials:${v2c.id}:secret`), v2c.id]);
    const broken = snapshot();
    expect(() => rotateSecrets(db, oldBox, new SecretBox(NEW_KEY))).toThrow(`cannot read 1 stored value, so nothing was changed: credentials ${v2c.id} (secret_enc)`);
    expect(snapshot()).toBe(broken);
    expect(test!.ctx.audit.page(0, 50).items.filter((item) => item.action === "key.rotate")).toEqual([]);
  });
});

describe("the rotate-key command", () => {
  function run(options: { secretKey?: string; newSecretKey?: string }) {
    const lines: string[] = [];
    const code = rotateKey({ dataDir: test!.dataDir, ...options, say: (line) => lines.push(line) });
    return { code, text: lines.join("\n") };
  }

  it("with a key file: makes the new key, puts it in secret.key, and never prints a key", async () => {
    await seeded();
    const keyFile = join(test!.dataDir, "secret.key");
    writeFileSync(keyFile, `${OLD_HEX}\n`, { mode: 0o600 });
    const { code, text } = run({});
    expect(code).toBe(0);
    expect(text).toContain("Re-encrypted 16 stored secrets under the new key and checked that each decrypts. Recovery codes keep working.");
    expect(text).toContain("secret.key now holds the new key. Start NerdPoll.");
    expect(text).toContain("Backups made before now still need the old key.");
    const newHex = readFileSync(keyFile, "utf8").trim();
    expect(newHex).toMatch(/^[0-9a-f]{64}$/);
    expect(newHex).not.toBe(OLD_HEX);
    expect(statSync(keyFile).mode & 0o777).toBe(0o600);
    expect(existsSync(join(test!.dataDir, "secret.key.new"))).toBe(false);
    expect(text).not.toContain(newHex);
    expect(text).not.toContain(OLD_HEX);
    // The server's own key loading reads the new key, and every secret decrypts with it.
    const loaded = new SecretBox(loadMasterKey(test!.dataDir, undefined));
    expect(prepareKeys(test!.ctx.db, loaded)).toBe("matches");
    expect(unreadableSecrets(test!.ctx.db, loaded)).toEqual([]);
  });

  it("with NERDPOLL_SECRET_KEY: needs NERDPOLL_NEW_SECRET_KEY, refuses the same key, and writes no key file", async () => {
    await seeded();
    const missing = run({ secretKey: OLD_HEX });
    expect(missing.code).toBe(1);
    expect(missing.text).toMatch(/^NERDPOLL_SECRET_KEY is set, so NerdPoll cannot store the new key for you\. Make one with openssl rand -hex 32/);
    expect(run({ secretKey: OLD_HEX, newSecretKey: OLD_HEX }).text).toBe("The new key is the same as the current key, so nothing was changed. Use a new key.");
    expect(run({ secretKey: OLD_HEX, newSecretKey: "too short" }).text).toBe("NERDPOLL_NEW_SECRET_KEY must be 32 bytes, written as 64 hex characters or base64. Make one with: openssl rand -hex 32");
    const wrong = run({ secretKey: Buffer.alloc(32, 3).toString("hex"), newSecretKey: NEW_HEX });
    expect(wrong.code).toBe(1);
    expect(wrong.text).toMatch(/not the one this database was saved with/);

    const done = run({ secretKey: OLD_HEX, newSecretKey: NEW_KEY.toString("base64") });
    expect(done.code).toBe(0);
    expect(done.text).toContain("Now put the new key in NERDPOLL_SECRET_KEY, remove NERDPOLL_NEW_SECRET_KEY, and start NerdPoll.");
    expect(done.text).not.toContain(NEW_HEX);
    expect(done.text).not.toContain(NEW_KEY.toString("base64"));
    expect(existsSync(join(test!.dataDir, "secret.key"))).toBe(false);
    expect(existsSync(join(test!.dataDir, "secret.key.new"))).toBe(false);
    expect(prepareKeys(test!.ctx.db, new SecretBox(NEW_KEY))).toBe("matches");

    // Run again before NERDPOLL_SECRET_KEY was updated: already done, nothing changes.
    const again = run({ secretKey: OLD_HEX, newSecretKey: NEW_HEX });
    expect(again.code).toBe(0);
    expect(again.text).toBe(
      "The database is already under the key in NERDPOLL_NEW_SECRET_KEY, so nothing was changed. Put that key in NERDPOLL_SECRET_KEY, remove NERDPOLL_NEW_SECRET_KEY, and start NerdPoll.",
    );
    expect(test!.ctx.db.all("SELECT 1 FROM audit_log WHERE action = 'key.rotate'")).toHaveLength(1);
    expect(prepareKeys(test!.ctx.db, new SecretBox(NEW_KEY))).toBe("matches");
  });

  it("refuses while a server runs on the data folder", async () => {
    await seeded();
    const stop = startPresence(test!.ctx.db);
    expect(serverSeenSeconds(test!.ctx.db)).toBe(0);
    const refused = run({ secretKey: OLD_HEX, newSecretKey: NEW_HEX });
    expect(refused.code).toBe(1);
    expect(refused.text).toMatch(/^NerdPoll is running on this data folder \(it was last seen 0 seconds ago\), so nothing was changed\. Stop it/);
    // A server that crashed 2 minutes ago is not running.
    test!.ctx.db.run("UPDATE server_presence SET seen_at = ?", [new Date(Date.now() - 120_000).toISOString()]);
    expect(serverSeenSeconds(test!.ctx.db)).toBeNull();
    stop();
    expect(test!.ctx.db.get("SELECT 1 FROM server_presence")).toBeUndefined();
    expect(run({ secretKey: OLD_HEX, newSecretKey: NEW_HEX }).code).toBe(0);
  });

  it("finishes a rotation interrupted after the commit, and undoes one interrupted before it", async () => {
    await seeded();
    const dir = test!.dataDir;
    const keyFile = join(dir, "secret.key");
    const newKeyFile = join(dir, "secret.key.new");
    writeFileSync(keyFile, `${OLD_HEX}\n`, { mode: 0o600 });

    // Stopped before the commit: the database is still under the old key.
    writeFileSync(newKeyFile, `${NEW_HEX}\n`, { mode: 0o600 });
    expect(() => loadMasterKey(dir, undefined)).toThrow("A key rotation was interrupted: secret.key.new is in the data folder. Run the rotate-key command again to finish it, then start NerdPoll.");
    const undone = run({});
    expect(undone.code).toBe(0);
    expect(undone.text).toContain("Removed secret.key.new, left by a key rotation that did not finish.");
    const firstNew = readFileSync(keyFile, "utf8").trim();
    expect(firstNew).not.toBe(NEW_HEX);
    expect(prepareKeys(test!.ctx.db, new SecretBox(Buffer.from(firstNew, "hex")))).toBe("matches");

    // Stopped after the commit: the database is under the key in secret.key.new.
    const box = new SecretBox(Buffer.from(firstNew, "hex"));
    prepareKeys(test!.ctx.db, box);
    rotateSecrets(test!.ctx.db, box, new SecretBox(NEW_KEY));
    writeFileSync(newKeyFile, `${NEW_HEX}\n`, { mode: 0o600 });
    const finished = run({});
    expect(finished.code).toBe(0);
    expect(finished.text).toBe("Finished a key rotation that was interrupted: the database was already under the new key, and secret.key now holds it. Start NerdPoll.");
    expect(readFileSync(keyFile, "utf8").trim()).toBe(NEW_HEX);
    expect(existsSync(newKeyFile)).toBe(false);
  });

  it("removes its new key file when the rotation fails, and says what to fix", async () => {
    await seeded();
    writeFileSync(join(test!.dataDir, "secret.key"), `${OLD_HEX}\n`, { mode: 0o600 });
    const v3 = test!.ctx.credentials.list().find((row) => row.name === "v3")!;
    test!.ctx.db.run("UPDATE credentials SET auth_key_enc = 'v1:AAAA:AAAA:AAAA' WHERE id = ?", [v3.id]);
    const failed = run({});
    expect(failed.code).toBe(1);
    expect(failed.text).toContain(`credentials ${v3.id} (auth_key_enc)`);
    expect(failed.text).toContain("Enter those secrets again in the web app, or delete what holds them, then rotate again.");
    expect(existsSync(join(test!.dataDir, "secret.key.new"))).toBe(false);
    expect(readFileSync(join(test!.dataDir, "secret.key"), "utf8").trim()).toBe(OLD_HEX);
  });

  it("says when there is no database or no key", async () => {
    test = await makeTestApp();
    const noKey = run({});
    expect(noKey.text).toMatch(/^NERDPOLL_SECRET_KEY is not set and the data folder has no secret\.key/);
    const lines: string[] = [];
    expect(rotateKey({ dataDir: join(test.dataDir, "nowhere"), secretKey: OLD_HEX, say: (line) => lines.push(line) })).toBe(1);
    expect(lines).toEqual(["There is no NerdPoll database in the data folder. Check NERDPOLL_DATA_DIR."]);
  });
});

describe("SecretBox MAC key", () => {
  it("can be carried over to a box with another key", () => {
    const old = new SecretBox(OLD_KEY);
    const fresh = new SecretBox(NEW_KEY);
    expect(fresh.mac("abc", "ctx")).not.toBe(old.mac("abc", "ctx"));
    fresh.useMacKey(old.macKey());
    expect(fresh.mac("abc", "ctx")).toBe(old.mac("abc", "ctx"));
    expect(() => fresh.decrypt(old.encrypt("x", "c"), "c")).toThrow(SecretUnreadableError);
  });
});
