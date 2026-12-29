// `npm stop` (cli/stop.ts): it ends the NerdPoll on this data folder, and nothing else.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { elapsedSeconds, type ProcessFacts, stopServer, type StopOptions } from "../src/cli/stop.js";
import { openDataDatabase } from "../src/db/database.js";
import { startPresence } from "../src/security/keys.js";

const PID = 4242;
const COMMAND = "node --disable-warning=ExperimentalWarning dist/index.js";
let dataDir: string;
let child: ChildProcess | undefined;

beforeEach(() => void (dataDir = mkdtempSync(join(tmpdir(), "nerdpoll-stop-"))));
afterEach(() => {
  child?.kill("SIGKILL");
  child = undefined;
  rmSync(dataDir, { recursive: true, force: true });
});

/** A server's entry, last seen and started this long ago. */
function entry(pid: number, { seen = 0, started = seen, host = hostname() }: { seen?: number; started?: number; host?: string } = {}) {
  const db = openDataDatabase(dataDir);
  startPresence(db, pid);
  db.run("UPDATE server_presence SET host = ?, seen_at = ?, started_at = ?", [host, new Date(Date.now() - seen).toISOString(), new Date(Date.now() - started).toISOString()]);
  db.close();
}

/** Runs the command against a made-up process, and says what it did to it. */
async function stop(facts: Partial<ProcessFacts> | null, more: Partial<StopOptions> & { ends?: boolean; refuse?: string } = {}) {
  const said: string[] = [];
  const ended: number[] = [];
  const { ends = true, refuse, ...options } = more;
  const code = await stopServer({
    dataDir,
    install: "node",
    say: (line) => said.push(line),
    waitMs: 300,
    processes: {
      alive: () => !(ends && ended.length > 0),
      facts: () => facts && { command: COMMAND, startedAt: Date.now() - 60_000, zombie: false, ...facts },
      end: (pid) => {
        if (refuse) throw Object.assign(new Error(refuse), { code: refuse });
        ended.push(pid);
      },
    },
    ...options,
  });
  return { code, said: said.join(" "), ended };
}

describe("npm stop", () => {
  it("asks the server on this data folder to end, and waits until it has", async () => {
    entry(PID, { started: 50_000 });
    expect(await stop({})).toEqual({ code: 0, said: "Stopping NerdPoll. NerdPoll has stopped.", ended: [PID] });
  });

  it("has nothing to do when none runs, so that npm restart goes on to start", async () => {
    const idle = { code: 0, said: "NerdPoll is not running on this data folder.", ended: [] };
    expect(await stop({})).toEqual(idle);
    openDataDatabase(dataDir).close();
    expect(await stop({})).toEqual(idle);
  });

  it("leaves a program alone that was given the process ID after a crash", async () => {
    const idle = { code: 0, said: "NerdPoll is not running on this data folder.", ended: [] };
    entry(PID, { seen: 10 * 60_000, started: 60 * 60_000 });
    // Even another NerdPoll: it began after this one wrote its entry.
    expect(await stop({ startedAt: Date.now() - 5 * 60_000 })).toEqual(idle);
    expect(await stop(null)).toEqual(idle);
    entry(PID);
    expect(await stop({ command: "/usr/bin/vim notes.txt" })).toEqual(idle);
    expect(await stop({ zombie: true })).toEqual(idle);
  });

  it("finds a server that has not been seen for a while, as after the computer slept, under a new host name", async () => {
    entry(PID, { seen: 10 * 60_000, started: 60 * 60_000, host: "other.example.com" });
    expect((await stop({ startedAt: Date.now() - 60 * 60_000 - 1000 })).ended).toEqual([PID]);
  });

  it("trusts a fresh entry of this computer where the system cannot say what a process is", async () => {
    entry(PID);
    expect((await stop(null)).ended).toEqual([PID]);
  });

  it("says where to stop one it must not end from here", async () => {
    entry(PID);
    expect(await stop({ command: "node --import tsx src/index.ts" })).toMatchObject({ code: 1, ended: [], said: expect.stringContaining("npm run dev") });
    expect(await stop({}, { install: "docker" })).toMatchObject({ code: 1, ended: [], said: expect.stringContaining("docker compose stop") });
    expect(await stop({}, { refuse: "EPERM" })).toMatchObject({ code: 1, said: expect.stringContaining("another user") });
    entry(1, { host: "container.example.com" });
    expect(await stop({ command: "/sbin/init" })).toMatchObject({ code: 1, ended: [], said: expect.stringContaining("another computer or a container") });
  });

  it("does not claim a server has stopped that has not", async () => {
    entry(PID);
    expect(await stop({}, { ends: false })).toMatchObject({ code: 1, ended: [PID], said: expect.stringContaining("has not finished yet") });
  });

  it("changes nothing in a database it cannot read", async () => {
    writeFileSync(join(dataDir, "nerdpoll.db"), "not a database");
    expect(await stop({})).toMatchObject({ code: 1, ended: [] });
    expect(readFileSync(join(dataDir, "nerdpoll.db"), "utf8")).toBe("not a database");
  });

  it("reads how long a process has run as ps writes it", () => {
    expect(["00:07", "03:20", "02:00:01", "1-01:00:00", "soon"].map(elapsedSeconds)).toEqual([7, 200, 7201, 90_000, null]);
  });

  it.skipIf(process.platform === "win32")("ends a real process with SIGTERM, so that it can finish its work", async () => {
    mkdirSync(join(dataDir, "dist"));
    const script = join(dataDir, "dist", "index.js");
    const note = join(dataDir, "finished");
    writeFileSync(script, 'process.on("SIGTERM", () => { require("node:fs").writeFileSync(require("node:path").join(__dirname, "..", "finished"), "yes"); process.exit(0); }); setInterval(() => {}, 1000); console.log("up");');
    const running = spawn(process.execPath, [script], { stdio: ["ignore", "pipe", "inherit"] });
    child = running;
    await new Promise((done) => running.stdout.once("data", done));
    entry(running.pid!);
    const said: string[] = [];
    expect(await stopServer({ dataDir, install: "node", say: (line) => said.push(line) })).toBe(0);
    expect(said).toEqual(["Stopping NerdPoll.", "NerdPoll has stopped."]);
    expect(readFileSync(note, "utf8")).toBe("yes");
  });
});
