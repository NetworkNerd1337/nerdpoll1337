/**
 * The masked text of every device's newest backup (#275), for the search and the rules. Reading one means decrypting
 * and masking it, which takes milliseconds, so what was read is kept in memory, compressed, up to a size. Only masked
 * text is kept, and none of it is written anywhere.
 */
import { gunzipSync, gzipSync } from "node:zlib";
import type { ConfigStore } from "./store.js";
import { linesOf } from "./lines.js";

/** About how much compressed text is kept: thousands of configurations. */
const KEEP_BYTES = 96 * 1024 * 1024;

/** Lets everything else that waits have its turn: between two configurations of a long read. */
export const breathe = () => new Promise<void>((done) => setImmediate(done));

export class ConfigTexts {
  /** By backup, the longest unused first. A backup's text never changes. */
  readonly #kept = new Map<number, Buffer>();
  #bytes = 0;

  constructor(
    private readonly configs: Pick<ConfigStore, "masked">,
    private readonly keepBytes = KEEP_BYTES,
  ) {}

  /** A backup's lines with its secrets masked, or null when it is gone. */
  lines(deviceId: number, backupId: number): string[] | null {
    const kept = this.#kept.get(backupId);
    if (kept) {
      this.#kept.delete(backupId);
      this.#kept.set(backupId, kept);
      return linesOf(gunzipSync(kept).toString("utf8"));
    }
    const backup = this.configs.masked(deviceId, backupId);
    if (!backup) return null;
    const packed = gzipSync(backup.text, { level: 1 });
    this.#kept.set(backupId, packed);
    this.#bytes += packed.length;
    for (const [id, old] of this.#kept) {
      if (this.#bytes <= this.keepBytes || id === backupId) break;
      this.#kept.delete(id);
      this.#bytes -= old.length;
    }
    return linesOf(backup.text);
  }
}
