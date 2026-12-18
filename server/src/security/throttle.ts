/**
 * A small in-memory sliding-window limiter. One process serves NerdPoll, so
 * memory is enough; it resets on restart, which the per-account lockout in
 * the database does not.
 */
export class Throttle {
  readonly #hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  /** Record a hit. Returns the seconds to wait when over the limit, or 0. */
  hit(key: string, now = Date.now()): number {
    const since = now - this.windowMs;
    const list = (this.#hits.get(key) ?? []).filter((time) => time > since);
    list.push(now);
    this.#hits.set(key, list);
    if (this.#hits.size > 10000) this.sweep(now);
    if (list.length > this.limit) {
      const oldest = list[list.length - this.limit - 1] ?? now;
      return Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
    }
    return 0;
  }

  reset(key: string): void {
    this.#hits.delete(key);
  }

  private sweep(now: number): void {
    const since = now - this.windowMs;
    for (const [key, list] of this.#hits) {
      if (!list.some((time) => time > since)) this.#hits.delete(key);
    }
  }
}
