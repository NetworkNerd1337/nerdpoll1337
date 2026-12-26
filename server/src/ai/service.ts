/**
 * AI identification at work (#201): a provider's models, the connection test,
 * and runs that ask about unknown hosts, one run at a time. Nothing is sent
 * unless an administrator turned it on and asked, or chose to ask after each
 * crypto scan.
 *
 * A run stops when the provider cannot be asked at all, or when three hosts in
 * a row got no answer. What it already learned stays.
 */
import { eachLimited } from "../crypto/limiter.js";
import type { CryptoStore } from "../crypto/store.js";
import type { Database } from "../db/database.js";
import { errorSummary, httpFail } from "../http.js";
import { logger } from "../logger.js";
import { AiError, type AiApi, type AiApiFactory, type AiModel } from "./api.js";
import { cluesHash, cluesOf, type Clue } from "./clues.js";
import { providerInfo, type ProviderKind } from "./providers.js";
import { questionFor, readAnswer, SAMPLE_CLUES, type Verdict } from "./question.js";
import type { AiRun, AiStore, HostAt, UnknownHost } from "./store.js";

/** Questions asked at once: a local model answers one at a time, a cloud provider several. */
const CLOUD_AT_ONCE = 4;
const FAILURES_IN_A_ROW = 3;

export type AiForm = { url?: string; allowHttp?: boolean; key?: string; model?: string };
export type AiTest = { ok: boolean; message: string; seconds: number; model: string; verdict: Verdict | null; clues: Clue[] };
type Active = { id: number; stop: AbortController; why: "cancelled" | "stopped" };

export class AiService {
  #active: Active | null = null;
  #running: Promise<void> = Promise.resolve();
  /** Networks whose crypto scan ended while a run was under way. */
  readonly #waiting = new Set<number>();

  constructor(
    private readonly deps: {
      db: Database;
      store: AiStore;
      crypto: CryptoStore;
      api: AiApiFactory;
      /** Only the master in charge asks (#162). */
      inCharge: () => boolean;
    },
  ) {}

  /** Refuses, with where to turn it on, while AI identification is off. */
  requireOn(): void {
    if (!this.deps.store.settings().enabled) httpFail("conflict", "AI identification is off. An administrator turns it on in Settings & outputs.");
  }

  clues(at: HostAt, includeNames = this.deps.store.settings().includeNames): Clue[] {
    return cluesOf(this.deps.db, this.deps.crypto, at.networkId, at.address, { includeNames });
  }

  async models(kind: ProviderKind, form: AiForm): Promise<AiModel[]> {
    return this.outward(() => this.deps.api({ ...this.deps.store.connection(kind, form), model: "" }).models());
  }

  /** Asks about a made-up host, so nothing of the network is sent. */
  async test(kind: ProviderKind, form: AiForm): Promise<AiTest> {
    const connection = this.deps.store.connection(kind, form);
    if (!connection.model) httpFail("invalid", "model: Choose a model.");
    const started = Date.now();
    const seconds = () => Math.round((Date.now() - started) / 100) / 10;
    // Tested as it is stored, the result is kept with it.
    const stored = !form.url && !form.key && (!form.model || form.model === this.deps.store.provider(kind).model);
    const done = (result: AiTest) => {
      if (stored) this.deps.store.tested(kind, result.ok, result.message);
      return result;
    };
    try {
      const reply = await this.deps.api(connection).ask(questionFor(SAMPLE_CLUES));
      const verdict = readAnswer(reply.text, SAMPLE_CLUES);
      const took = seconds();
      const answered = { seconds: took, model: reply.model, verdict, clues: SAMPLE_CLUES };
      if (!verdict) return done({ ok: false, message: `${connection.model} answered in ${took} seconds, but not in the form NerdPoll needs. Choose another model.`, ...answered });
      const right = verdict.known && /synology/i.test(`${verdict.vendor} ${verdict.product}`);
      return done({
        ok: true,
        message: right ? `${connection.model} named the sample host correctly in ${took} seconds.` : `${connection.model} answered in ${took} seconds, but did not recognize the sample host. A larger model may do better.`,
        ...answered,
      });
    } catch (error) {
      if (!(error instanceof AiError)) throw error;
      return done({ ok: false, message: error.message, seconds: seconds(), model: connection.model, verdict: null, clues: SAMPLE_CLUES });
    }
  }

  get activeRun(): AiRun | null {
    return this.#active ? (this.deps.store.run(this.#active.id) ?? null) : null;
  }

  /** The hosts nobody has decided on: those never asked about, and, with `again`, those a model already looked at. */
  undecided(networkId: number | undefined, again: boolean): UnknownHost[] {
    const wanted = again ? ["new", "failed", "unknown", "suggested"] : ["new", "failed"];
    return this.deps.store.hosts(networkId ? { networkId } : {}).items.filter((host) => host.device === null && wanted.includes(host.status));
  }

  /** Start a run. The answer comes at once; the run goes on. */
  start(hosts: readonly HostAt[], by: string): AiRun {
    this.requireOn();
    if (this.#active) httpFail("conflict", "A run is under way. Wait for it, or cancel it first.");
    const { store } = this.deps;
    const settings = store.settings();
    const kind = settings.provider!;
    const connection = store.connection(kind);
    const chosen = hosts.slice(0, settings.maxHosts);
    if (chosen.length === 0) httpFail("conflict", "There is no host left to ask about.");
    const id = store.startRun({ by, provider: providerInfo(kind).label, model: connection.model, hosts: chosen.length });
    const active: Active = { id, stop: new AbortController(), why: "cancelled" };
    this.#active = active;
    this.#running = this.work(active, this.deps.api(connection), chosen, kind)
      .catch((error: unknown) => {
        logger.error("AI identification failed", { error: errorSummary(error) });
        store.finishRun(id, "failed", "Something went wrong in NerdPoll. The server's log has more.");
      })
      .finally(() => {
        this.#active = null;
        this.next();
      });
    return store.run(id)!;
  }

  private async work(active: Active, api: AiApi, hosts: readonly HostAt[], kind: ProviderKind): Promise<void> {
    const { store } = this.deps;
    const { local, label } = providerInfo(kind);
    const { signal } = active.stop;
    let failures = 0;
    let problem = "";
    const end = (why: string) => {
      problem ||= why;
      active.stop.abort();
    };
    // Which hosts, never what they are: the log is not the place for discovered data.
    logger.info("AI identification started", { runId: active.id, provider: label, hosts: hosts.length });
    // A model Ollama passes on to its cloud is not local, whatever the address says.
    if (kind === "ollama" && !store.provider(kind).confirmed) {
      try {
        const model = store.provider(kind).model;
        const listed = (await api.models(signal)).find((item) => item.id === model || item.id === `${model}:latest`);
        if (!listed) end(`${label} does not have the model ${model}. Choose another in Settings & outputs, or download it with: ollama pull ${model}`);
        else if (listed.remote) end(`${model} runs in Ollama's cloud, so the clues would leave your network. Confirm that in Settings & outputs, or choose a model that runs on your own computer.`);
      } catch (error) {
        if (!(error instanceof AiError)) throw error;
        // Without an answer there is no telling where the clues would go.
        end(error.message);
      }
    }
    await eachLimited(
      hosts,
      local ? 1 : CLOUD_AT_ONCE,
      async (host) => {
        const clues = this.clues(host);
        // Gone from the inventory since the run began.
        if (clues.length === 0) return store.countHost(active.id, "skipped", { inputTokens: 0, outputTokens: 0 });
        const facts = { cluesHash: cluesHash(clues), provider: label, model: store.provider(kind).model };
        try {
          const reply = await api.ask(questionFor(clues), signal);
          const verdict = readAnswer(reply.text, clues);
          store.put(host, verdict, { ...facts, model: reply.model, reason: "The model did not answer in the form NerdPoll needs." });
          store.countHost(active.id, verdict === null ? "failed" : verdict.known ? "suggested" : "unknown", reply);
          failures = verdict === null ? failures + 1 : 0;
        } catch (error) {
          if (!(error instanceof AiError)) throw error;
          if (signal.aborted) return;
          if (error.fatal) return end(error.message);
          // One accepted already keeps its name: only the asking failed.
          if (store.identity(host)?.status !== "accepted") store.put(host, null, { ...facts, reason: error.message });
          store.countHost(active.id, "failed", { inputTokens: 0, outputTokens: 0 });
          failures += 1;
          if (failures >= FAILURES_IN_A_ROW) end(`Stopped after ${FAILURES_IN_A_ROW} hosts in a row without an answer. ${error.message}`);
        }
        if (failures >= FAILURES_IN_A_ROW) end(`Stopped after ${FAILURES_IN_A_ROW} hosts in a row without a usable answer. Try another model.`);
      },
      () => signal.aborted,
    );
    // Halted for a restart or a new master: closeInterrupted says so when NerdPoll goes on.
    if (active.why === "stopped" && !problem) store.finishRun(active.id, "failed", "NerdPoll stopped during this run. Run it again for the hosts left.");
    else store.finishRun(active.id, problem ? "failed" : signal.aborted ? "cancelled" : "completed", problem);
    const run = store.run(active.id);
    logger.info("AI identification ended", { runId: active.id, status: run?.status, done: run?.done, suggested: run?.suggested });
  }

  cancel(id: number): boolean {
    if (this.#active?.id !== id) return false;
    this.#active.stop.abort();
    return true;
  }

  /** After a crypto scan, when an administrator chose so: ask about the network's hosts nobody has looked at. */
  afterScan(networkId: number): void {
    const settings = this.deps.store.settings();
    if (!settings.enabled || !settings.afterScans) return;
    this.#waiting.add(networkId);
    this.next();
  }

  private next(): void {
    while (!this.#active && this.#waiting.size > 0 && this.deps.inCharge()) {
      const [networkId] = this.#waiting as Set<number>;
      this.#waiting.delete(networkId!);
      const settings = this.deps.store.settings();
      if (!settings.enabled || !settings.afterScans) continue;
      const hosts = this.undecided(networkId, false);
      if (hosts.length === 0) continue;
      try {
        this.start(hosts, "crypto scan");
      } catch (error) {
        logger.warn("AI identification could not start after a crypto scan", { error: errorSummary(error) });
      }
    }
  }

  /** Everything asked for is done. */
  async idle(): Promise<void> {
    while (this.#active) await this.#running;
  }

  async stop(): Promise<void> {
    this.#waiting.clear();
    if (this.#active) {
      this.#active.why = "stopped";
      this.#active.stop.abort();
    }
    await this.#running;
  }

  /** A provider's failure as this route's own. */
  private async outward<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof AiError) httpFail("upstream", error.message);
      throw error;
    }
  }
}
