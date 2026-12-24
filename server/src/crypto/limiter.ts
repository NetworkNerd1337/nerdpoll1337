/**
 * The crypto scan's connection rate (#88): at most `perSecond` new
 * connections a second, spaced evenly, never in bursts. take() waits for the
 * next slot; it answers false once the scan is cancelled, and opens nothing.
 * A wait is cut into steps of at most WAKE_MS, so a cancel is seen within one
 * step even by a connection whose slot is a minute away.
 */
export const WAKE_MS = 100;

export class ConnectionPacer {
  #next = 0;
  #count = 0;

  constructor(
    /** The rate from the next slot on. */
    public perSecond: number,
    private readonly cancelled: () => boolean = () => false,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** Connections handed out so far. */
  get count(): number {
    return this.#count;
  }

  async take(cancelled = this.cancelled): Promise<boolean> {
    if (cancelled()) return false;
    const gap = 1000 / this.perSecond;
    const now = this.now();
    const slot = Math.max(now, this.#next);
    this.#next = slot + gap;
    for (let left = slot - now; left > 0; left = slot - this.now()) {
      await this.sleep(Math.min(left, WAKE_MS));
      if (cancelled()) return false;
    }
    if (cancelled()) return false;
    this.#count += 1;
    return true;
  }
}

/** Run `work` on each item with at most `limit` running at once, in order of the items. */
export async function eachLimited<T>(items: readonly T[], limit: number, work: (item: T) => Promise<void>, stop: () => boolean = () => false): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length && !stop()) {
      const item = items[next]!;
      next += 1;
      await work(item);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
}
