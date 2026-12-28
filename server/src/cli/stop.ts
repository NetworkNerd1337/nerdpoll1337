/**
 * `stop`: end the NerdPoll that runs on this data folder, from another terminal.
 *
 *   npm stop
 *   npm restart      (npm runs stop, then start)
 *
 * The running server writes its process ID into the database (`server_presence`).
 * An ID alone is not enough: after a crash the system may have given it to another
 * program. So nothing is ended until the process looks like NerdPoll and is not
 * younger than the entry. It is asked to end (SIGTERM), as Ctrl+C asks, and never killed.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PRESENCE_FRESH_MS } from "../security/keys.js";

/** What the system says about a process. */
export type ProcessFacts = { command: string; startedAt: number; zombie: boolean };

export type Processes = {
  alive: (pid: number) => boolean;
  /** Null when this system has no way to ask, as on Windows. */
  facts: (pid: number) => ProcessFacts | null;
  end: (pid: number) => void;
};

export type StopOptions = {
  dataDir: string;
  install: "docker" | "node";
  say: (line: string) => void;
  processes?: Processes;
  host?: string;
  /** The server gives itself 15 seconds to finish. */
  waitMs?: number;
};

type Presence = { pid: number; host: string; started_at: string; seen_at: string };

/** ps says how long a process has run as [[days-]hours:]minutes:seconds. */
export function elapsedSeconds(text: string): number | null {
  const match = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(text.trim());
  if (!match) return null;
  const [days, hours, minutes, seconds] = match.slice(1).map((part) => Number(part ?? 0)) as [number, number, number, number];
  return ((days * 24 + hours) * 60 + minutes) * 60 + seconds;
}

const system: Processes = {
  alive: (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      // It is there, and belongs to someone else.
      return (error as NodeJS.ErrnoException).code === "EPERM";
    }
  },
  facts: (pid) => {
    if (process.platform === "win32") return null;
    const run = spawnSync("ps", ["-ww", "-o", "etime=,stat=,command=", "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } });
    const match = /^\s*(\S+)\s+(\S+)\s+(.*)$/m.exec(run.stdout ?? "");
    const elapsed = match ? elapsedSeconds(match[1]!) : null;
    return match && elapsed !== null ? { command: match[3]!, startedAt: Date.now() - elapsed * 1000, zombie: match[2]!.startsWith("Z") } : null;
  },
  end: (pid) => void process.kill(pid, "SIGTERM"),
};

/** The entry of the last server on this database. Read only: an old database must not be upgraded to be stopped. */
function presence(dataDir: string): Presence | null {
  const file = join(dataDir, "nerdpoll.db");
  if (!existsSync(file)) return null;
  const db = new DatabaseSync(file, { readOnly: true, timeout: 5000 });
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'server_presence'").get()) return null;
    return (db.prepare("SELECT pid, host, started_at, seen_at FROM server_presence WHERE id = 1").get() as Presence | undefined) ?? null;
  } finally {
    db.close();
  }
}

const BUILT = /\bdist[\\/]index\.js\b/;
const DEVELOPMENT = /\bsrc[\\/]index\.ts\b/;
/** ps counts whole seconds, and a server takes a moment to write its entry. */
const SLACK_MS = 3000;

/** Ends the server and waits until it has gone. 0 when none runs any more, 1 when one still does or may. */
export async function stopServer(options: StopOptions): Promise<number> {
  const { say, processes = system, waitMs = 20_000 } = options;
  if (options.install === "docker") {
    say("This is a container. Stop it from outside, with docker compose stop or docker stop.");
    return 1;
  }
  const notRunning = () => {
    say("NerdPoll is not running on this data folder.");
    return 0;
  };
  let row: Presence | null;
  try {
    row = presence(options.dataDir);
  } catch {
    say("The database could not be read. Run this as the user that runs NerdPoll.");
    return 1;
  }
  if (!row) return notRunning();
  const fresh = Date.now() - Date.parse(row.seen_at) < PRESENCE_FRESH_MS;
  const here = row.host === (options.host ?? hostname()).slice(0, 200);
  const facts = processes.alive(row.pid) ? processes.facts(row.pid) : null;
  const known = facts !== null && !facts.zombie && (fresh || facts.startedAt <= Date.parse(row.started_at) + SLACK_MS);

  if (known && DEVELOPMENT.test(facts.command)) {
    say("NerdPoll runs in development here (npm run dev). Press Ctrl+C in that terminal.");
    return 1;
  }
  // Without facts, only a server that was seen just now, on this computer, is sure enough.
  const ours = facts === null ? fresh && here && processes.alive(row.pid) : known && BUILT.test(facts.command);
  if (!ours) {
    if (!fresh || here) return notRunning();
    say("NerdPoll runs on this data folder from another computer or a container. Stop it there.");
    return 1;
  }

  say("Stopping NerdPoll.");
  try {
    processes.end(row.pid);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return notRunning();
    say("NerdPoll runs as another user. Run this as that user, or, for a service, use sudo systemctl stop nerdpoll.");
    return 1;
  }
  const until = Date.now() + waitMs;
  const gone = () => !processes.alive(row.pid) || processes.facts(row.pid)?.zombie === true;
  while (!gone()) {
    if (Date.now() > until) {
      say("NerdPoll has been asked to stop, and has not finished yet. Look at its log, and try again in a moment.");
      return 1;
    }
    await new Promise((done) => setTimeout(done, 200));
  }
  say("NerdPoll has stopped.");
  return 0;
}
