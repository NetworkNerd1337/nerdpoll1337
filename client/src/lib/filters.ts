import type { DeviceFilters, FieldChoices } from "./types";

// The filters pages share (#262): the same order, labels, and names in the address everywhere.

export type SharedFilter = "networkId" | "site" | "vendor" | "platform" | "osVersion" | "role";
export type SharedValues = Partial<Record<SharedFilter, string>>;

/** In the order every page shows them. */
export const SHARED_FILTERS: { id: SharedFilter; label: string; any: string }[] = [
  { id: "networkId", label: "Network", any: "All networks" },
  { id: "site", label: "Site", any: "All sites" },
  { id: "vendor", label: "Vendor", any: "Any vendor" },
  { id: "platform", label: "Platform", any: "Any platform" },
  { id: "osVersion", label: "OS version", any: "Any version" },
  { id: "role", label: "Role", any: "Any role" },
];

/** The value that finds what is not set. */
export const NOT_SET = "none";

/** The filters of these an address holds. */
export function sharedIn<F extends SharedFilter>(params: URLSearchParams, fields: readonly F[]): Record<F, string> {
  return Object.fromEntries(fields.map((field) => [field, params.get(field)?.trim() ?? ""])) as Record<F, string>;
}

/** What to change for a new choice: another platform has other OS versions, so the one chosen goes. */
export function sharedChange(field: SharedFilter, value: string): Partial<Record<SharedFilter, string | undefined>> {
  return field === "platform" ? { platform: value || undefined, osVersion: undefined } : { [field]: value || undefined };
}

/** A filter's choices: the values in use, None when a device has no value, and the one chosen even when no device has it now. */
export function choicesOf(field: Exclude<SharedFilter, "networkId">, filters: DeviceFilters | undefined, chosen: string): { value: string; label: string }[] {
  const found: FieldChoices = filters?.[field] ?? { values: [], none: false };
  const list = found.values.map((value) => ({ value, label: value }));
  if (chosen && chosen !== NOT_SET && !found.values.includes(chosen)) list.unshift({ value: chosen, label: chosen });
  if (found.none || chosen === NOT_SET) list.push({ value: NOT_SET, label: "None" });
  return list;
}

/** What a chosen site leaves out, in words, or "" when nothing is. */
export function leftOutText(count: number | null | undefined, one: string, many: string, why: string): string {
  return count ? `${count.toLocaleString()} ${count === 1 ? one : many} left out: ${why}` : "";
}

/** Whether an imported CBOM belongs to the network and site chosen: by the device it runs on. */
export function inScope(item: { device: { networkId: number; site: string } | null }, networkId: string, site: string): boolean {
  if (networkId && String(item.device?.networkId) !== networkId) return false;
  return !site || (item.device !== null && (item.device.site || NOT_SET) === site);
}
