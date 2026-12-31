// Network import (#133): networks from a CSV file, or from NetBox's sites and prefixes, planned first and then
// applied. A plan lists each row as new, update, unchanged, skipped, or error with the reason. Importing plans
// again from the same input and applies only the rows that are new or updates. Nothing is ever deleted.
//
// Every row goes through the same checks as the network form (`validate`, the route's NetworkBody and
// validateNetwork), so an import can make no network the form would refuse. On top of those, a network's
// targets must not overlap another network's: two networks scanning one address poll it twice and move the
// device between them.
import { HttpError } from "../http.js";
import { parseTargets, splitTargetText, type TargetSpec } from "../discovery/targets.js";
import { parseCsv } from "./csv.js";
import type { NetworkInput, PublicNetwork } from "./store.js";

/** The most rows one import reads, and the largest file. */
export const MAX_IMPORT_ROWS = 1000;
export const MAX_IMPORT_BYTES = 1024 * 1024;

export type ImportAction = "new" | "update" | "unchanged" | "skipped" | "error";

/** One row of a plan, as the API answers it. */
export type ImportRow = {
  /** The CSV line the row starts on; for NetBox, its place in NetBox's list of sites. */
  line: number;
  name: string;
  action: ImportAction;
  /** Why the row is an error or skipped. */
  reason: string;
  /** What an update changes, in words; notes on a new network (prefixes left out). */
  changes: string[];
  site: string;
  /** How many addresses the targets cover. */
  hostCount: number;
  /** For an update: the network it changes. */
  networkId: number | null;
  /** From NetBox: the site. */
  netboxSite: { id: number; name: string } | null;
};

export type ImportPlan = {
  rows: ImportRow[];
  counts: Record<ImportAction, number>;
  /** CSV columns the import does not read, such as an export's deviceCount. */
  ignoredColumns: string[];
};

/** A row ready to apply, with what the API does not answer. */
export type PlannedRow = ImportRow & { input: NetworkInput | null };

type Credential = { id: number; name: string; kind: string };

export type ImportDeps = {
  networks: PublicNetwork[];
  credentials: Credential[];
  /** The network form's checks: the body as the form sends it, against the network it changes. Throws HttpError. */
  validate: (body: Record<string, unknown>, existingId: number | null) => NetworkInput;
};

/** What one source says about a network: only the fields it sets. */
type Candidate = {
  line: number;
  name: string;
  /** A reason the row cannot be imported, found while reading it. */
  error: string;
  skipped: string;
  fields: Partial<Record<Field, unknown>>;
  notes: string[];
  netboxSite: { connectionId: number; id: number; name: string } | null;
};

type Field = "description" | "site" | "targets" | "exclusions" | "snmpCredentialIds" | "sshCredentialIds" | "scheduleEnabled" | "scheduleMinutes";

// --- the CSV file -------------------------------------------------------------

/** The columns the import reads, by their name without case, spaces, dashes, or underscores. */
const COLUMNS: Record<string, string> = {
  name: "name",
  kind: "kind",
  site: "site",
  description: "description",
  targets: "targets",
  exclusions: "exclusions",
  snmpcredentials: "snmp",
  sshcredentials: "ssh",
  schedule: "schedule",
  scheduleenabled: "scheduleEnabled",
  scheduleminutes: "scheduleMinutes",
};

/** The template's header, in the order the issue gives it. The networks export's own columns are read too. */
export const CSV_TEMPLATE_HEADER = ["name", "site", "description", "targets", "exclusions", "snmp_credentials", "ssh_credentials", "schedule"];

const columnKey = (header: string) => header.toLowerCase().replace(/[\s_-]+/g, "");

/** Targets in one cell: lines, spaces, semicolons, or commas between them. */
const addressCell = (text: string) => splitTargetText(text.replace(/[\s;|]+/g, "\n")).join("\n");

/** Credential names in one cell, split by `;` or `|` (as the networks export writes them). */
const nameList = (text: string) =>
  text
    .split(/[;|]/)
    .map((name) => name.trim())
    .filter(Boolean);

const TRUE = new Set(["yes", "true", "1", "on", "y"]);
const FALSE = new Set(["no", "false", "0", "off", "n", ""]);

/** `off`, a number of minutes, `30m`, `6h`, `1d`, `hourly`, `daily`, or `weekly`. */
export function parseSchedule(text: string): { enabled: boolean; minutes: number | null } | string {
  const value = text.trim().toLowerCase();
  if (["", "off", "no", "none", "never", "manual"].includes(value)) return { enabled: false, minutes: null };
  const named: Record<string, number> = { hourly: 60, daily: 1440, weekly: 10080 };
  if (named[value]) return { enabled: true, minutes: named[value] };
  const match = /^(\d+)\s*(m|min|mins|minutes?|h|hrs?|hours?|d|days?)?$/.exec(value);
  if (!match) return `schedule: "${text.trim().slice(0, 40)}" is not a schedule. Use off, a number of minutes, or 30m, 6h, 1d, hourly, daily, or weekly.`;
  const unit = match[2]?.[0] ?? "m";
  const minutes = Number(match[1]) * (unit === "h" ? 60 : unit === "d" ? 1440 : 1);
  if (minutes < 15 || minutes > 43200) return "schedule: Scan at most every 15 minutes, and at least every 30 days.";
  return { enabled: true, minutes };
}

function credentialIds(names: string[], kinds: string[], what: string, credentials: Credential[]): number[] | string {
  const ids: number[] = [];
  for (const name of names) {
    const found = credentials.filter((credential) => credential.name.toLowerCase() === name.toLowerCase());
    const right = found.find((credential) => kinds.includes(credential.kind));
    if (!right) {
      if (found.length > 0) return `${what}: "${name}" is not ${what === "snmp_credentials" ? "an SNMP" : "an SSH"} credential.`;
      return `${what}: No credential is named "${name}". Add it under Credentials first.`;
    }
    if (!ids.includes(right.id)) ids.push(right.id);
  }
  return ids;
}

/** A CSV file as candidates; an error for the whole file (the header, a quote, the limits) throws. */
function csvCandidates(text: string, credentials: Credential[]): { candidates: Candidate[]; ignoredColumns: string[] } {
  if (Buffer.byteLength(text, "utf8") > MAX_IMPORT_BYTES) throw new HttpError("too_large", "The file is larger than 1 MB. Split it into smaller files.");
  const parsed = parseCsv(text);
  if (parsed.error) throw new HttpError("invalid", `csv: ${parsed.error}`);
  const [header, ...records] = parsed.records;
  if (!header) throw new HttpError("invalid", "csv: The file is empty. Start it with a header line: name, site, description, targets, …");
  if (records.length > MAX_IMPORT_ROWS) throw new HttpError("too_large", `The file has ${records.length} rows. Import at most ${MAX_IMPORT_ROWS} at a time.`);
  const columns: (string | null)[] = [];
  const ignoredColumns: string[] = [];
  for (const name of header.fields) {
    const key = COLUMNS[columnKey(name)] ?? null;
    if (key && columns.includes(key)) throw new HttpError("invalid", `csv: The column ${name} is in the header twice.`);
    if (!key && name) ignoredColumns.push(name);
    columns.push(key);
  }
  if (!columns.includes("name")) throw new HttpError("invalid", "csv: The header has no name column. The first line names the columns: name, site, description, targets, …");

  const candidates = records.map((record): Candidate => {
    const cell = (key: string) => {
      const at = columns.indexOf(key);
      return at < 0 ? undefined : (record.fields[at] ?? "");
    };
    const candidate: Candidate = { line: record.line, name: (cell("name") ?? "").trim(), error: "", skipped: "", fields: {}, notes: [], netboxSite: null };
    const fail = (reason: string) => {
      candidate.error ||= reason;
      return candidate;
    };
    if (record.fields.length > header.fields.length) return fail(`The row has ${record.fields.length} fields; the header has ${header.fields.length}. Put a field with a comma in double quotes.`);
    if (!candidate.name) return fail("name: Enter a name.");
    const kind = cell("kind")?.trim().toLowerCase();
    if (kind && kind !== "devices") return fail(`kind: Only networks of devices are imported. Add a ${kind} network on the Networks page.`);
    for (const key of ["site", "description"] as const) {
      const value = cell(key);
      if (value !== undefined) candidate.fields[key] = value.trim();
    }
    for (const key of ["targets", "exclusions"] as const) {
      const value = cell(key);
      if (value !== undefined) candidate.fields[key] = addressCell(value);
    }
    for (const [key, field, kinds] of [
      ["snmp", "snmpCredentialIds", ["snmp_v2c", "snmp_v3"]],
      ["ssh", "sshCredentialIds", ["ssh"]],
    ] as const) {
      const value = cell(key);
      if (value === undefined) continue;
      const ids = credentialIds(nameList(value), [...kinds], key === "snmp" ? "snmp_credentials" : "ssh_credentials", credentials);
      if (typeof ids === "string") return fail(ids);
      candidate.fields[field] = ids;
    }
    const schedule = cell("schedule");
    if (schedule !== undefined) {
      const parsedSchedule = parseSchedule(schedule);
      if (typeof parsedSchedule === "string") return fail(parsedSchedule);
      candidate.fields.scheduleEnabled = parsedSchedule.enabled;
      if (parsedSchedule.minutes !== null) candidate.fields.scheduleMinutes = parsedSchedule.minutes;
    } else {
      // The networks export's two columns.
      const enabled = cell("scheduleEnabled")?.trim().toLowerCase();
      if (enabled !== undefined) {
        if (!TRUE.has(enabled) && !FALSE.has(enabled)) return fail("scheduleEnabled: Use yes or no.");
        candidate.fields.scheduleEnabled = TRUE.has(enabled);
      }
      const minutes = cell("scheduleMinutes")?.trim();
      if (minutes) {
        if (!/^\d+$/.test(minutes)) return fail("scheduleMinutes: Enter a number of minutes.");
        candidate.fields.scheduleMinutes = Number(minutes);
      }
    }
    return candidate;
  });
  return { candidates, ignoredColumns };
}

// --- NetBox ---------------------------------------------------------------------

export type NetboxSite = { id: number; name: string; description: string };
export type NetboxPrefix = { prefix: string; siteId: number | null };

/** NetBox's sites and their prefixes as candidates: one network per site, its prefixes the targets. */
function netboxCandidates(
  connectionId: number,
  sites: NetboxSite[],
  prefixes: NetboxPrefix[],
  defaults: { snmpCredentialIds: number[]; sshCredentialIds: number[]; scheduleEnabled: boolean; scheduleMinutes: number },
): Candidate[] {
  return sites.map((site, index): Candidate => {
    const candidate: Candidate = { line: index + 1, name: site.name.trim().slice(0, 80), error: "", skipped: "", fields: {}, notes: [], netboxSite: { connectionId, id: site.id, name: site.name } };
    const kept: string[] = [];
    for (const { prefix } of prefixes.filter((entry) => entry.siteId === site.id)) {
      const one = parseTargets(prefix);
      if (one.errors.length > 0 || one.specs.length === 0) candidate.notes.push(`Left out ${prefix}: ${one.errors[0] ?? "not an address range"}`);
      else kept.push(prefix);
    }
    if (kept.length === 0) {
      candidate.skipped = candidate.notes.length > 0 ? "None of its prefixes is small enough to scan." : "NetBox has no prefixes at this site.";
      return candidate;
    }
    candidate.fields = { site: site.name.trim().slice(0, 80), description: site.description.trim().slice(0, 1000), targets: kept.join("\n"), ...defaults };
    return candidate;
  });
}

// --- planning ---------------------------------------------------------------------

/** The network form's body for an existing network, so an update changes only what the source sets. */
function bodyOf(network: PublicNetwork): Record<string, unknown> {
  return {
    name: network.name,
    kind: network.kind,
    cloudCredentialId: network.cloudCredentialId,
    cloudScope: network.cloudScope,
    includeInstances: network.includeInstances,
    description: network.description,
    site: network.site,
    targets: network.targets,
    exclusions: network.exclusions,
    snmpCredentialIds: network.snmpCredentialIds,
    sshCredentialIds: network.sshCredentialIds,
    sshMode: network.sshMode,
    sshDiscovery: network.sshDiscovery,
    collectEndpoints: network.collectEndpoints,
    configBackups: network.configBackups,
    rescanOnMessages: network.rescanOnMessages,
    staleAfterDays: network.staleAfterDays,
    removeAfterDays: network.removeAfterDays,
    omitStale: network.omitStale,
    snmpPort: network.snmpPort,
    snmpTimeoutMs: network.snmpTimeoutMs,
    snmpRetries: network.snmpRetries,
    concurrency: network.concurrency,
    crawlNeighbors: network.crawlNeighbors,
    crawlScope: network.crawlScope,
    crawlDepth: network.crawlDepth,
    scheduleEnabled: network.scheduleEnabled,
    scheduleMinutes: network.scheduleMinutes,
  };
}

const lines = (text: string) => splitTargetText(text);

/** How a list of addresses changed: `+192.0.2.128/25, −192.0.2.0/25`. */
function listChange(before: string, after: string): string {
  const was = new Set(lines(before));
  const now = new Set(lines(after));
  const added = [...now].filter((item) => !was.has(item));
  const removed = [...was].filter((item) => !now.has(item));
  const shown = [...added.map((item) => `+${item}`), ...removed.map((item) => `−${item}`)];
  return shown.length > 6 ? `${shown.slice(0, 6).join(", ")}, and ${shown.length - 6} more` : shown.join(", ");
}

const scheduleText = (enabled: boolean, minutes: number) =>
  !enabled ? "off" : minutes % 1440 === 0 ? `every ${minutes / 1440} d` : minutes % 60 === 0 ? `every ${minutes / 60} h` : `every ${minutes} min`;

function describeChanges(before: NetworkInput, after: NetworkInput, credentialName: (id: number) => string): string[] {
  const out: string[] = [];
  const text = (value: string) => (value ? `"${value}"` : "none");
  if (before.site !== after.site) out.push(`site: ${text(before.site)} → ${text(after.site)}`);
  if (before.description !== after.description) out.push("description changed");
  for (const [label, key] of [
    ["targets", "targets"],
    ["exclusions", "exclusions"],
  ] as const) {
    const change = listChange(before[key], after[key]);
    if (change) out.push(`${label}: ${change}`);
  }
  for (const [label, key] of [
    ["SNMP credentials", "snmpCredentialIds"],
    ["SSH credentials", "sshCredentialIds"],
  ] as const) {
    const names = (ids: number[]) => ids.map(credentialName).join(", ") || "none";
    if (names(before[key]) !== names(after[key])) out.push(`${label}: ${names(before[key])} → ${names(after[key])}`);
  }
  const was = scheduleText(before.scheduleEnabled, before.scheduleMinutes);
  const now = scheduleText(after.scheduleEnabled, after.scheduleMinutes);
  if (was !== now) out.push(`schedule: ${was} → ${now}`);
  return out;
}

/** The first address range of `a` that meets one of `b`, as `192.0.2.0/24` and `192.0.2.0/25`. */
export function overlap(a: TargetSpec[], b: TargetSpec[]): [string, string] | null {
  for (const x of a) {
    for (const y of b) {
      if (x.kind === "v4range" && y.kind === "v4range" && x.first <= y.last && y.first <= x.last) return [x.text, y.text];
      if (x.kind === "v6range" && y.kind === "v6range" && x.first <= y.last && y.first <= x.last) return [x.text, y.text];
      if (x.kind === "host" && y.kind === "host" && x.host === y.host) return [x.text, y.text];
    }
  }
  return null;
}

function plan(candidates: Candidate[], deps: ImportDeps, matchNetbox: boolean): PlannedRow[] {
  const credentialName = (id: number) => deps.credentials.find((credential) => credential.id === id)?.name ?? `#${id}`;
  const byName = new Map(deps.networks.map((network) => [network.name.toLowerCase(), network]));
  // What each network will scan once the rows before this one are applied, to find overlaps in the file too.
  const scopes = new Map<string, { name: string; specs: TargetSpec[] }>(
    deps.networks.filter((network) => network.kind === "devices").map((network) => [`id:${network.id}`, { name: network.name, specs: parseTargets(network.targets).specs }]),
  );
  const seen = new Set<string>();
  return candidates.map((candidate): PlannedRow => {
    const row: PlannedRow = {
      line: candidate.line,
      name: candidate.name,
      action: "error",
      reason: "",
      changes: [...candidate.notes],
      site: typeof candidate.fields.site === "string" ? candidate.fields.site : "",
      hostCount: 0,
      networkId: null,
      netboxSite: candidate.netboxSite ? { id: candidate.netboxSite.id, name: candidate.netboxSite.name } : null,
      input: null,
    };
    const fail = (reason: string) => ({ ...row, action: "error" as const, reason });
    if (candidate.skipped) return { ...row, action: "skipped", reason: candidate.skipped };
    if (candidate.error) return fail(candidate.error);
    const key = candidate.name.toLowerCase();
    if (seen.has(key)) return fail(`name: An earlier row is also named ${candidate.name}.`);
    seen.add(key);

    // NetBox: the network that came from this site first, else one of the same name.
    const site = candidate.netboxSite;
    const linked = matchNetbox && site ? deps.networks.find((network) => network.netboxSite?.connectionId === site.connectionId && network.netboxSite.siteId === site.id) : undefined;
    const existing = linked ?? byName.get(key);
    if (existing && existing.kind !== "devices") return fail(`${existing.name} is not a network of devices. The import changes only those.`);
    // A network that already exists keeps its name, site, description, credentials, and schedule: only its targets
    // follow NetBox. The credentials and schedule chosen for the import are for new networks.
    const fields = existing && site ? { targets: candidate.fields.targets } : candidate.fields;
    const body = { ...(existing ? bodyOf(existing) : { name: candidate.name }), ...fields };
    let input: NetworkInput;
    try {
      input = deps.validate(body, existing?.id ?? null);
    } catch (error) {
      if (error instanceof HttpError) return fail(error.message);
      throw error;
    }
    const specs = parseTargets(input.targets).specs;
    for (const [scopeKey, scope] of scopes) {
      if (existing && scopeKey === `id:${existing.id}`) continue;
      const met = overlap(specs, scope.specs);
      if (met) return fail(`targets: ${met[0]} overlaps ${met[1]} of the network ${scope.name}.`);
    }
    scopes.set(existing ? `id:${existing.id}` : `new:${key}`, { name: input.name, specs });
    row.hostCount = parseTargets(input.targets).hostCount;
    row.site = input.site;
    row.input = input;
    if (!existing) return { ...row, action: "new" };
    row.networkId = existing.id;
    const changes = describeChanges(existing, input, credentialName);
    if (site && existing.netboxSite?.siteId !== site.id) changes.push(`remembers NetBox site ${site.name}`);
    row.changes = [...changes, ...row.changes];
    return { ...row, action: changes.length > 0 ? "update" : "unchanged" };
  });
}

export function counts(rows: ImportRow[]): Record<ImportAction, number> {
  const out: Record<ImportAction, number> = { new: 0, update: 0, unchanged: 0, skipped: 0, error: 0 };
  for (const row of rows) out[row.action] += 1;
  return out;
}

export function planCsv(text: string, deps: ImportDeps): { rows: PlannedRow[]; ignoredColumns: string[] } {
  const { candidates, ignoredColumns } = csvCandidates(text, deps.credentials);
  return { rows: plan(candidates, deps, false), ignoredColumns };
}

export function planNetbox(
  connectionId: number,
  sites: NetboxSite[],
  prefixes: NetboxPrefix[],
  defaults: Parameters<typeof netboxCandidates>[3],
  deps: ImportDeps,
): PlannedRow[] {
  if (sites.length > MAX_IMPORT_ROWS) throw new HttpError("too_large", `NetBox lists ${sites.length} sites. Import at most ${MAX_IMPORT_ROWS} at a time: choose a tag.`);
  return plan(netboxCandidates(connectionId, sites, prefixes, defaults), deps, true);
}

/** A plan as the API answers it: without the inputs. */
export function publicPlan(rows: PlannedRow[], ignoredColumns: string[] = []): ImportPlan {
  return { rows: rows.map(({ input: _input, ...row }) => row), counts: counts(rows), ignoredColumns };
}

/** `2 created, 1 updated, 3 unchanged, 1 with errors`: the audit log's and the answer's summary. */
export function summary(rows: ImportRow[]): string {
  const c = counts(rows);
  const parts = [`${c.new} created`, `${c.update} updated`, `${c.unchanged} unchanged`];
  if (c.skipped) parts.push(`${c.skipped} skipped`);
  if (c.error) parts.push(`${c.error} with errors`);
  return parts.join(", ");
}
