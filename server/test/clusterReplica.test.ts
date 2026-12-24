// The HA master's copy of the database (#165): numbered changes, whole copies,
// and when an HA master may take over by itself.
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { applyChanges, ChangeFeed, CopyDiffersError, loadCopy, LOCAL_TABLES, position } from "../src/cluster/replica.js";
import { takeoverVerdict, type TakeoverFacts } from "../src/cluster/takeover.js";
import { Database } from "../src/db/database.js";

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).reverse().forEach((cleanup) => cleanup()));

function pair() {
  const dir = mkdtempSync(join(tmpdir(), "nerdpoll-replica-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const open = (name: string) => {
    const db = new Database(join(dir, name));
    cleanups.push(() => db.close());
    return db;
  };
  const from = open("master.db");
  const to = open("standby.db");
  const feed = new ChangeFeed(from, 1_000_000);
  cleanups.push(() => feed.close());
  const copy = async () => {
    const file = join(dir, `copy-${randomBytes(4).toString("hex")}.db`);
    const at = await feed.copyTo(file);
    loadCopy(to, file, at);
    return at;
  };
  const follow = async () => {
    feed.cut();
    const answer = await feed.after(position(to)!, new AbortController().signal, 0);
    expect(answer.copyAgain).toBe(false);
    for (const change of answer.changes) applyChanges(to, { stream: feed.stream, seq: change.seq }, Buffer.from(change.data, "base64"));
  };
  return { from, to, feed, copy, follow };
}

const user = (db: Database, name: string, password = "x") =>
  db.run("INSERT INTO users (username, password_hash, role, password_changed_at, created_at, updated_at) VALUES (?, ?, 'admin', 'now', 'now', 'now')", [name, password]).lastInsertRowid;
const network = (db: Database, name: string) => db.run("INSERT INTO networks (name, targets, created_at, updated_at) VALUES (?, '', 'now', 'now')", [name]).lastInsertRowid;
const device = (db: Database, networkId: number, ip: string) =>
  db.run("INSERT INTO devices (network_id, management_ip, first_seen_at, last_seen_at, last_polled_at) VALUES (?, ?, 'now', 'now', 'now')", [networkId, ip]).lastInsertRowid;
const session = (db: Database, userId: number, hash: string) =>
  db.run("INSERT INTO sessions (id_hash, user_id, kind, created_at, last_seen_at, expires_at, ip, user_agent) VALUES (?, ?, 'session', 'now', 'now', '2999', '', '')", [hash, userId]);

/** Every row of every table that is copied. */
function rows(db: Database): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {};
  for (const { name } of db.all<{ name: string }>("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite%' ORDER BY name")) {
    if (!LOCAL_TABLES.has(name)) out[name] = db.all(`SELECT * FROM "${name}"`).map((row) => JSON.stringify(row)).sort();
  }
  return out;
}

describe("the copy of the master's database", () => {
  it("can follow every table: each has a primary key, which changesets need", () => {
    const { from } = pair();
    for (const { name } of from.all<{ name: string }>("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite%'")) {
      const key = from.all<{ pk: number; type: string; notnull: number }>("SELECT pk, type, \"notnull\" FROM pragma_table_info(?)", [name]).filter((column) => column.pk > 0);
      expect(key.length, name).toBeGreaterThan(0);
    }
  });

  it("starts from a whole copy and follows inserts, updates, and deletes, with what cascades from them", async () => {
    const { from, to, copy, follow } = pair();
    // What this node held before goes, and the triggers stay.
    network(to, "Old");
    const branch = network(from, "Branch");
    const gone = device(from, branch, "192.0.2.1");
    device(from, branch, "192.0.2.2");
    from.run("INSERT INTO interfaces (device_id, if_index, name) VALUES (?, 1, 'Gi0/1')", [gone]);
    await copy();
    expect(rows(to)).toEqual(rows(from));

    from.run("DELETE FROM devices WHERE id = ?", [gone]);
    from.run("UPDATE devices SET sys_name = 'r2.example.com' WHERE network_id = ?", [branch]);
    await follow();
    const other = network(from, "Other");
    device(from, other, "192.0.2.9");
    from.run("DELETE FROM networks WHERE id = ?", [branch]);
    await follow();
    expect(rows(to)).toEqual(rows(from));
    expect(to.all("SELECT name FROM sqlite_schema WHERE type = 'trigger'")).toEqual(from.all("SELECT name FROM sqlite_schema WHERE type = 'trigger'"));
    expect(to.all("PRAGMA foreign_key_check")).toEqual([]);
    expect(to.get("PRAGMA foreign_keys")).toEqual({ foreign_keys: 1 });
  });

  it("is exact while the master goes on writing during the copy", async () => {
    const { from, to, copy, follow } = pair();
    const id = network(from, "Large");
    from.transaction(() => {
      for (let n = 0; n < 20_000; n += 1) from.run("INSERT INTO audit_log (at, username, action, target, detail, ip) VALUES ('now', '', 'x', ?, ?, '')", [String(n), "x".repeat(200)]);
    });
    let writes = 0;
    const writing = setInterval(() => device(from, id, `192.0.2.${(writes += 1)}`), 1);
    await copy();
    clearInterval(writing);
    expect(writes).toBeGreaterThan(0);
    // Every write came after the cut, so none is in the copy, and all of them follow.
    expect(to.all("SELECT id FROM devices")).toEqual([]);
    await follow();
    expect(rows(to)).toEqual(rows(from));
  });

  it("lets the master's value win over what this node wrote itself", async () => {
    const { from, to, copy, follow } = pair();
    const id = user(from, "admin");
    await copy();
    to.run("UPDATE users SET last_login_at = 'here' WHERE id = ?", [id]);
    to.run("INSERT INTO audit_log (at, username, action, target, detail, ip) VALUES ('now', '', 'here', '', '', '')");
    from.run("UPDATE users SET last_login_at = 'there' WHERE id = ?", [id]);
    from.run("INSERT INTO audit_log (at, username, action, target, detail, ip) VALUES ('now', '', 'there', '', '', '')");
    await follow();
    expect(rows(to)).toEqual(rows(from));
  });

  it("takes a whole copy again when the changes do not fit, and says so before it changes anything", async () => {
    const { from, to, feed, copy, follow } = pair();
    await copy();
    // A name this node should not have: the master's insert cannot be applied.
    to.run("INSERT INTO networks (id, name, targets, created_at, updated_at) VALUES (99, 'Branch', '', 'now', 'now')");
    network(from, "Branch");
    await expect(follow()).rejects.toThrow(CopyDiffersError);
    expect(position(to)!.seq).toBe(feed.seq - 1);
    await copy();
    expect(rows(to)).toEqual(rows(from));
  });

  it("asks for a whole copy after a restart of the master, or when the changes are no longer kept", async () => {
    const { from, feed, copy } = pair();
    const at = await copy();
    const none = new AbortController().signal;
    expect(await feed.after({ stream: "another", seq: at.seq }, none, 0)).toMatchObject({ copyAgain: true });
    expect(await feed.after({ stream: feed.stream, seq: at.seq + 5 }, none, 0)).toMatchObject({ copyAgain: true });
    // A change too large to keep.
    from.run("INSERT INTO audit_log (at, username, action, target, detail, ip) VALUES ('now', '', 'x', '', ?, '')", ["x".repeat(41 * 1024 * 1024)]);
    feed.cut();
    expect(await feed.after(at, none, 0)).toMatchObject({ copyAgain: true });
  });

  it("answers as soon as something changes, and says how far behind a place is", async () => {
    const { from, feed, copy } = pair();
    const at = await copy();
    const waiting = feed.after(at, new AbortController().signal, 10_000);
    network(from, "Branch");
    feed.cut();
    expect((await waiting).changes.map((change) => change.seq)).toEqual([at.seq + 1]);
    expect(feed.behind(at.seq + 1)).toBe(0);
    expect(feed.behind(at.seq, Date.now() + 9_000)).toBeGreaterThanOrEqual(9_000);
  });

  it("ends a user's sessions here when the master changes the password, two-factor sign-in, or access", async () => {
    const { from, to, copy, follow } = pair();
    const [admin, viewer, third] = [user(from, "admin"), user(from, "viewer"), user(from, "third")];
    session(from, admin, "on-the-master");
    // Sessions from before the first copy belong to other people.
    session(to, user(to, "someone"), "old");
    await copy();
    expect(to.all("SELECT id_hash FROM sessions")).toEqual([]);
    for (const [id, hash] of [[admin, "a"], [viewer, "b"], [third, "c"]] as const) session(to, id, hash);
    from.run("UPDATE users SET password_hash = 'new' WHERE id = ?", [admin]);
    from.run("UPDATE users SET last_login_at = 'now' WHERE id = ?", [third]);
    await follow();
    expect(to.all<{ id_hash: string }>("SELECT id_hash FROM sessions ORDER BY id_hash").map((row) => row.id_hash)).toEqual(["b", "c"]);
    from.run("UPDATE users SET disabled = 1 WHERE id = ?", [viewer]);
    await follow();
    expect(to.all<{ id_hash: string }>("SELECT id_hash FROM sessions").map((row) => row.id_hash)).toEqual(["c"]);
    // A whole copy later, someone whose sign-in did not change stays signed in.
    await copy();
    expect(to.all<{ id_hash: string }>("SELECT id_hash FROM sessions").map((row) => row.id_hash)).toEqual(["c"]);
  });

  it("refuses a copy from another version's database, and keeps its own", async () => {
    const { from, to, copy } = pair();
    network(to, "Kept");
    from.run("INSERT INTO schema_migrations (id, name, applied_at) VALUES (9999, 'newer', 'now')");
    await expect(copy()).rejects.toThrow("Run the same version on both");
    expect(to.all("SELECT name FROM networks")).toEqual([{ name: "Kept" }]);
    expect(to.get("PRAGMA foreign_keys")).toEqual({ foreign_keys: 1 });
  });
});

describe("whether the HA master takes over by itself", () => {
  const now = 1_000_000;
  const facts = (changes: Partial<TakeoverFacts> = {}): TakeoverFacts => ({ master: "poller1", auto: true, heardAt: now - 31_000, inStepAt: now - 31_500, reach: [], agree: 1, voters: 1, takeoverMs: 30_000, now, ...changes });
  it("takes over once the master was silent for long enough and a slave agrees", () => {
    expect(takeoverVerdict(facts())).toEqual({ take: true, note: "", inSeconds: null });
    expect(takeoverVerdict(facts({ heardAt: now - 18_000, inStepAt: now - 18_000 }))).toEqual({ take: false, note: "poller1 does not answer.", inSeconds: 12 });
  });
  it("waits while a slave still reaches the master", () => {
    expect(takeoverVerdict(facts({ reach: ["branch-east"], agree: 3 }))).toMatchObject({ take: false, inSeconds: null, note: expect.stringContaining("branch-east still reaches poller1") });
  });
  it("waits when no slave answers it either: the fault may be its own", () => {
    expect(takeoverVerdict(facts({ agree: 0, voters: 2 })).note).toContain("the fault may be on this node's side");
  });
  it("has only the silence to go by when there is no slave to ask", () => {
    expect(takeoverVerdict(facts({ agree: 0, voters: 0 })).take).toBe(true);
  });
  it("leaves it to an administrator when it is off, when the copy was not up to date, and when it never reached the master", () => {
    expect(takeoverVerdict(facts({ auto: false })).note).toBe("Automatic takeover is off.");
    expect(takeoverVerdict(facts({ inStepAt: null })).take).toBe(false);
    expect(takeoverVerdict(facts({ inStepAt: now - 200_000 })).take).toBe(false);
    expect(takeoverVerdict(facts({ heardAt: null })).take).toBe(false);
  });
});
