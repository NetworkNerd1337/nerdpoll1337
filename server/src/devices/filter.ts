/**
 * The filters every page shares (#262): by site, vendor, platform, OS version, and role. One place turns them into
 * SQL, so a page, its export, the API, and the MCP server all find the same devices.
 */
import { z } from "zod";

/** The filter value that finds what is not set. */
export const NOT_SET = "none";

export const DEVICE_FIELDS = ["site", "vendor", "platform", "osVersion", "role"] as const;
export type DeviceField = (typeof DEVICE_FIELDS)[number];
export type DeviceFields = Partial<Record<DeviceField, string>>;

const COLUMN: Record<DeviceField, string> = { site: "site", vendor: "vendor", platform: "platform", osVersion: "os_version", role: "role" };

const value = (max: number) => z.string().trim().max(max).optional();
export const SiteFilter = { site: value(80) };
export const DeviceFieldFilter = { ...SiteFilter, vendor: value(100), platform: value(300), osVersion: value(300), role: value(40) };

export const SITE_TEXT = "Only devices at this site, exactly; none: devices with no site set.";

type Where = { sql: string[]; params: string[] };

/** The conditions on a row of `devices`, by its alias in the query. An empty value is no filter. */
export function deviceFieldSql(filter: DeviceFields, alias: string): Where {
  const out: Where = { sql: [], params: [] };
  for (const field of DEVICE_FIELDS) {
    const wanted = filter[field];
    if (!wanted) continue;
    const column = `COALESCE(${alias}.${COLUMN[field]}, '')`;
    out.sql.push(wanted === NOT_SET ? `${column} IN ('', ?)` : `${column} = ?`);
    out.params.push(wanted);
  }
  return out;
}

/** Whether a site is the one a filter asks for: the same rule as deviceFieldSql. */
export function atSite(site: string | null | undefined, wanted: string | undefined): boolean {
  if (!wanted) return true;
  return wanted === NOT_SET ? !site || site === NOT_SET : site === wanted;
}

/** The values in use for one filter, and whether any device has none. */
export type FieldChoices = { values: string[]; none: boolean };

export const FIELD_COLUMN = COLUMN;
