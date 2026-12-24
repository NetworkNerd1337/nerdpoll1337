/**
 * Keeps the CBOM's history (#188): after each crypto scan that completes, a
 * snapshot of the network's CBOM, and the `crypto.drift` webhook event with
 * what is worse than after the scan before. It reads stored data only.
 */
import type { Database } from "../db/database.js";
import type { SettingsStore } from "../settings/store.js";
import type { WebhookBatch } from "../webhooks/events.js";
import { CbomIndex } from "./assets.js";
import { cbomOf } from "./cbomSource.js";
import type { PolicyStore } from "./policies.js";
import { drift, type PublicSnapshot, type SnapshotStore } from "./snapshots.js";
import type { CryptoStore } from "./store.js";

export type HistoryDeps = {
  db: Database;
  version: string;
  crypto: CryptoStore;
  settings: SettingsStore;
  policy: PolicyStore;
  snapshots: SnapshotStore;
  notify: (batch: WebhookBatch) => void;
};

export class CryptoHistory {
  constructor(private readonly deps: HistoryDeps) {}

  #index(network: { id: number; name: string }): CbomIndex {
    const { db, crypto, settings, version } = this.deps;
    return new CbomIndex(cbomOf(db, crypto, [network], { version, expiringDays: settings.get().cryptoExpiryWarningDays }));
  }

  /** A crypto scan of the network completed. The first snapshot has nothing to be compared with, so it tells of nothing. */
  afterScan(network: { id: number; name: string }): PublicSnapshot {
    const { snapshots, policy, notify } = this.deps;
    const last = snapshots.lastScanBom(network.id);
    const index = this.#index(network);
    const own = policy.get();
    const taken = snapshots.add(network.id, index, own);
    if (last) {
      const events = drift(new CbomIndex(last), index, own, taken.takenAt.slice(0, 10));
      if (events.length > 0) notify({ network, run: null, events });
    }
    return taken;
  }

  /** An administrator keeps the CBOM as it is now. */
  take(network: { id: number; name: string }, user: string, label: string): PublicSnapshot {
    return this.deps.snapshots.add(network.id, this.#index(network), this.deps.policy.get(), { user, label });
  }
}
