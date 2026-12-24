/**
 * Work for the slaves (#163). The master keeps a board: the jobs each node has
 * not answered yet. A slave asks for work with a call that waits until there is
 * some, runs it, and sends the answers back.
 *
 * Each ask names the jobs the slave holds. One the master handed out that the
 * slave does not hold was lost on the way, or the slave restarted, and is
 * handed out again; one the slave holds that the master no longer wants, as
 * the scan was cancelled or the master restarted, is dropped. So a job is
 * neither lost nor kept for ever, and an answer that comes twice, or late, is
 * ignored: every job only reads.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { AnswerTo, Job, Stop } from "../discovery/poller.js";
import { errorSummary } from "../http.js";
import { logger } from "../logger.js";
import { ChannelCallError } from "./channel.js";

/** How long a call for work waits when there is none. Shorter than any proxy or firewall forgets an idle connection. */
export const WORK_WAIT_MS = 20_000;
/** The most jobs in one answer, so a large scan's jobs do not wait for one huge message. */
const JOBS_PER_CALL = 256;
/** About how much one message of answers holds: a switch's tables are some hundred kilobytes. */
const ANSWERS_BYTES = 8 * 1024 * 1024;

/** The node a job was given to went offline, left, or was removed before it answered. The job goes to another. */
export class NodeLostError extends Error {
  constructor(readonly node: string) {
    super(`${node} went offline before it answered.`);
    this.name = "NodeLostError";
  }
}

/** A node that can run jobs: this one, or a slave that is online. */
export interface WorkNode {
  readonly id: string;
  readonly name: string;
  /** Whether it takes work now. */
  available(): boolean;
  run<J extends Job>(job: J, stop: Stop): Promise<AnswerTo<J>>;
}

export const WorkAsk = z.object({ have: z.array(z.string().max(60)).max(10_000) });
export const AnswersBody = z.object({
  answers: z.array(z.object({ id: z.string().max(60), answer: z.unknown().optional(), error: z.string().max(2000).optional() })).max(10_000),
});
export type WorkAnswer = { jobs: { id: string; job: Job }[]; drop: string[] };

type Waiting = {
  id: string;
  job: Job;
  stop: Stop;
  /** Handed out by the ask with this number; 0 when not handed out yet. */
  ask: number;
  resolve: (answer: never) => void;
  reject: (error: Error) => void;
};
type NodeBoard = { name: string; jobs: Map<string, Waiting>; asks: number; wake: (() => void) | null };

/** The master's side. */
export class WorkBoard {
  readonly #nodes = new Map<string, NodeBoard>();

  #board(nodeId: string): NodeBoard {
    let board = this.#nodes.get(nodeId);
    if (!board) this.#nodes.set(nodeId, (board = { name: "", jobs: new Map(), asks: 0, wake: null }));
    return board;
  }

  /** Give a node a job, and wait for its answer. */
  give<J extends Job>(node: { id: string; name: string }, job: J, stop: Stop): Promise<AnswerTo<J>> {
    const board = this.#board(node.id);
    board.name = node.name;
    return new Promise<AnswerTo<J>>((resolve, reject) => {
      const id = randomUUID();
      board.jobs.set(id, { id, job, stop, ask: 0, resolve: resolve as (answer: never) => void, reject });
      board.wake?.();
    });
  }

  /** A slave asks for work: what it has not got yet, and what to drop. Waits up to `waitMs` for some. */
  async ask(nodeId: string, have: string[], aborted: AbortSignal, waitMs = WORK_WAIT_MS): Promise<WorkAnswer> {
    const board = this.#board(nodeId);
    // One ask at a time: a new one means the last answer was lost, or was read.
    board.wake?.();
    const ask = (board.asks += 1);
    const held = new Set(have);
    // Handed out before, not held now: it never arrived.
    for (const item of board.jobs.values()) if (item.ask > 0 && !held.has(item.id)) item.ask = 0;
    const due = (): WorkAnswer => {
      const jobs: WorkAnswer["jobs"] = [];
      for (const item of board.jobs.values()) {
        if (item.ask > 0) continue;
        item.ask = ask;
        jobs.push({ id: item.id, job: item.job });
        if (jobs.length === JOBS_PER_CALL) break;
      }
      return { jobs, drop: have.filter((id) => !board.jobs.has(id)) };
    };
    const now = due();
    if (now.jobs.length > 0 || now.drop.length > 0 || aborted.aborted) return now;
    await new Promise<void>((done) => {
      const timer = setTimeout(done, waitMs);
      const wake = () => {
        clearTimeout(timer);
        aborted.removeEventListener("abort", wake);
        if (board.wake === wake) board.wake = null;
        // The jobs given in the same moment go together.
        setImmediate(done);
      };
      board.wake = wake;
      aborted.addEventListener("abort", wake, { once: true });
    });
    // Gone, or replaced by a newer ask: hand out nothing it would lose.
    if (aborted.aborted || board.asks !== ask) return { jobs: [], drop: [] };
    return due();
  }

  /** A slave's answers. One the master no longer waits for is ignored. */
  answers(nodeId: string, items: z.infer<typeof AnswersBody>["answers"]): void {
    const board = this.#board(nodeId);
    for (const item of items) {
      const waiting = board.jobs.get(item.id);
      if (!waiting) continue;
      board.jobs.delete(item.id);
      if (item.error !== undefined) waiting.reject(new Error(item.error.replace(/^Error: /, "")));
      else if (typeof item.answer !== "object" || item.answer === null) waiting.reject(new Error(`${board.name} answered without a result.`));
      else waiting.resolve(item.answer as never);
    }
  }

  /** The node is offline or gone: its jobs go back to who gave them. */
  lose(nodeId: string): void {
    const board = this.#nodes.get(nodeId);
    if (!board) return;
    this.#nodes.delete(nodeId);
    board.wake?.();
    for (const item of board.jobs.values()) item.reject(new NodeLostError(board.name));
  }

  /** Take back the jobs whose scan stopped: nobody waits for them now, and the slaves drop them. */
  sweep(): void {
    for (const board of this.#nodes.values()) {
      let swept = false;
      for (const item of board.jobs.values()) {
        if (!item.stop.stopped) continue;
        board.jobs.delete(item.id);
        item.reject(new NodeLostError(board.name));
        swept = true;
      }
      if (swept) board.wake?.();
    }
  }

  /** How many jobs each node has: for the Cluster page. */
  load(nodeId: string): number {
    return this.#nodes.get(nodeId)?.jobs.size ?? 0;
  }

  /** The nodes with jobs that have not been answered. */
  busy(): string[] {
    return [...this.#nodes].filter(([, board]) => board.jobs.size > 0).map(([id]) => id);
  }
}

export type WorkCall = <T>(call: string, body: unknown, timeoutMs: number, signal?: AbortSignal) => Promise<T>;

/** The slave's side: asks for work, runs it, and sends the answers. */
export class Worker {
  readonly #running = new Map<string, { stopped: boolean }>();
  /** Answers not taken by the master yet, by job. */
  readonly #done = new Map<string, { id: string; answer?: unknown; error?: string }>();
  readonly #gone = new AbortController();
  /** The calls under way now: again() gives them up. */
  #calls = new AbortController();
  #sending = false;

  constructor(
    private readonly poller: Pick<WorkNode, "run">,
    private readonly call: WorkCall,
    private readonly retryMs: number,
  ) {
    void this.#ask();
  }

  get jobs(): number {
    return this.#running.size;
  }

  /** Stop for good: drop every job. The credentials in them go with them. */
  stop(): void {
    this.#gone.abort();
    for (const run of this.#running.values()) run.stopped = true;
    this.#done.clear();
  }

  /**
   * The master answers again, or another one does. A call made before that may
   * hang on a connection that is long dead, until its own time is up: ask and
   * send again, now.
   */
  again(): void {
    const old = this.#calls;
    this.#calls = new AbortController();
    old.abort();
  }

  #signal(): AbortSignal {
    return AbortSignal.any([this.#gone.signal, this.#calls.signal]);
  }

  async #pause(): Promise<void> {
    await new Promise<void>((done) => {
      const timer = setTimeout(done, this.retryMs);
      this.#gone.signal.addEventListener("abort", () => (clearTimeout(timer), done()), { once: true });
    });
  }

  async #ask(): Promise<void> {
    while (!this.#gone.signal.aborted) {
      try {
        const have = [...this.#running.keys(), ...this.#done.keys()];
        const answer = await this.call<WorkAnswer>("work", { have }, WORK_WAIT_MS + 10_000, this.#signal());
        if (this.#gone.signal.aborted) return;
        for (const id of answer.drop ?? []) {
          const run = this.#running.get(id);
          if (run) run.stopped = true;
          this.#running.delete(id);
          this.#done.delete(id);
        }
        for (const { id, job } of answer.jobs ?? []) if (!this.#running.has(id) && !this.#done.has(id)) void this.#run(id, job);
      } catch (error) {
        if (this.#gone.signal.aborted) return;
        if (!(error instanceof ChannelCallError)) logger.warn("Asking the master for work failed", { error: errorSummary(error) });
        await this.#pause();
      }
    }
  }

  async #run(id: string, job: Job): Promise<void> {
    const stop = { stopped: false };
    this.#running.set(id, stop);
    let done: { id: string; answer?: unknown; error?: string };
    try {
      done = { id, answer: await this.poller.run(job, stop) };
    } catch (error) {
      done = { id, error: errorSummary(error) };
    }
    if (stop.stopped || !this.#running.delete(id)) return;
    this.#done.set(id, done);
    void this.#send();
  }

  /** Send the answers, many in one message when they come faster than the master takes them. */
  async #send(): Promise<void> {
    if (this.#sending) return;
    this.#sending = true;
    try {
      while (this.#done.size > 0 && !this.#gone.signal.aborted) {
        const answers = [];
        let bytes = 0;
        for (const item of this.#done.values()) {
          answers.push(item);
          bytes += JSON.stringify(item).length;
          if (bytes > ANSWERS_BYTES) break;
        }
        try {
          await this.call("answers", { answers }, 60_000, this.#signal());
          for (const { id } of answers) this.#done.delete(id);
        } catch (error) {
          if (this.#gone.signal.aborted) return;
          if (error instanceof ChannelCallError && error.kind === "refused" && error.code === "invalid") {
            // The master cannot read them, and would not the next time either.
            logger.error("The master refused these answers", { problem: error.message, answers: answers.length });
            for (const { id } of answers) this.#done.set(id, { id, error: "The answer was too large or not valid." });
          }
          await this.#pause();
        }
      }
    } finally {
      this.#sending = false;
    }
  }
}
