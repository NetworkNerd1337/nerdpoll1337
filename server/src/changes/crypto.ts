/**
 * What a crypto scan found changed, as change history (#256): new endpoints, endpoints gone, and changed certificates,
 * each tied to the device that holds the address (#253). A network's first crypto scan compares with nothing, so it
 * lists nothing here either.
 */
import type { CryptoScanChange } from "../crypto/store.js";
import type { Database } from "../db/database.js";
import { holdersOf } from "../devices/addresses.js";
import { clipChange, type ChangeEvent, type ChangeKind } from "../devices/changes.js";

const KINDS: Record<CryptoScanChange["kind"], ChangeKind> = { new: "crypto_endpoint_new", gone: "crypto_endpoint_gone", certificate: "crypto_certificate_changed" };

/** `192.0.2.10:443`, `[2001:db8::1]:443`, or `192.0.2.10:500/udp`. */
const place = (change: CryptoScanChange) => `${change.address.includes(":") ? `[${change.address}]` : change.address}:${change.port}${change.transport === "udp" ? "/udp" : ""}`;

export function cryptoChanges(db: Database, networkId: number, changes: CryptoScanChange[]): ChangeEvent[] {
  const holders = new Map<string, ReturnType<typeof holdersOf>>();
  return changes.map((change) => {
    const held = holders.get(change.address) ?? holdersOf(db, networkId, change.address);
    holders.set(change.address, held);
    return {
      kind: KINDS[change.kind],
      // An address several devices hold belongs to none of them: all are named.
      deviceId: held.length === 1 ? held[0]!.id : null,
      otherDeviceId: null,
      deviceName: clipChange(held.map((holder) => holder.name).join(", ")),
      subject: clipChange(place(change)),
      before: "",
      after: clipChange(change.detail),
    };
  });
}
