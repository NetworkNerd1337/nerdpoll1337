import { Router, type Request } from "express";
import { LogQuery, logPage, sendLogText } from "./scans/logHttp.js";
import { z } from "zod";
import { acceptedHosts, drawnHosts } from "./ai/names.js";
import { requireAdmin } from "./auth/middleware.js";
import { normalizeBaseUrl } from "./consumers/nerdgram.js";
import { buildTopology, type Topology } from "./consumers/topology.js";
import { changeOverlay, cryptoOverlay, type MapOverlay, type OverlayKind } from "./consumers/mapOverlay.js";
import { CHECK_KINDS, checkRows, countAccepted, filterChecks, planOverlay, type CheckFilter, type CheckKind } from "./consumers/checks.js";
import { TAG_FACTS } from "./consumers/nerdgramTags.js";
import { isControl } from "./consumers/nerdgramCabling.js";
import type { NerdgramLink } from "./consumers/store.js";
import type { AppContext } from "./context.js";
import { CLOUD_PROVIDERS } from "./cloud/model.js";
import { CONTROLLER_KINDS, CONTROLLERS, isController, type ControllerKind } from "./controllers/products.js";
import { regionErrors } from "./cloud/aws/regions.js";
import { subscriptionErrors } from "./cloud/azure/subscriptions.js";
import { projectErrors } from "./cloud/gcp/projects.js";
import { addressListErrors, AddressSet, countAddresses, parseTargets } from "./discovery/targets.js";
import { discoveryEstimate, MAX_CONCURRENCY } from "./discovery/estimate.js";
import { storedSwitchport } from "./discovery/vlans.js";
import { GNMI_DEFAULT_PORT } from "./discovery/gnmi.js";
import { CHANGE_KINDS, type ChangeKind } from "./devices/changes.js";
import { parseCustomPorts, portCount, PORT_TIERS, tierLabel, UDP_DATAGRAMS_PER_ADDRESS, UDP_PORTS, type PortTier } from "./crypto/ports.js";
import { countCryptoAddresses, CryptoScanError, MAX_CRYPTO_HOSTS } from "./crypto/service.js";
import type { ChangeFilter } from "./changes/store.js";
import { tunnelsOf } from "./devices/ipsec.js";
import { DeviceFieldFilter, SiteFilter } from "./devices/filter.js";
import { ENDPOINT_SORTS, INTERFACE_SORTS, type InterfaceRow, type PartDevice, type PublicDevice } from "./devices/store.js";
import {
  auditTable,
  DEVICE_TABLES,
  deviceTable,
  EXPORT_MAX,
  fileStem,
  inventoryEndpointsTable,
  inventoryInterfacesTable,
  networksTable,
  scansTable,
  checksTable,
  sendCsv,
  sendJsonFile,
  type ExportInterface,
} from "./exports.js";
import { httpFail, HttpError, parseWith, route } from "./http.js";
import type { NetworkInput, NetworkRow } from "./networks/store.js";
import { MAX_IMPORT_BYTES, planCsv, planNetbox, publicPlan, summary, type ImportDeps, type PlannedRow } from "./networks/import.js";
import { SettingsSchema } from "./settings/store.js";

const IdParam = z.coerce.number().int().positive();
/** Strict, as every query is: a mistyped filter (networkid for networkId) is refused, not ignored. Routes that extend it stay strict. */
const PageQuery = z
  .object({
    page: z.coerce.number().int().min(1).max(100000).default(1),
    pageSize: z.coerce.number().int().min(5).max(200).default(25),
  })
  .strict();

// --- networks --------------------------------------------------------------

export const NetworkBody = z
  .object({
    name: z.string().trim().min(1).max(80),
    kind: z.enum(["devices", ...CLOUD_PROVIDERS, ...CONTROLLER_KINDS]).default("devices"),
    cloudCredentialId: z.number().int().positive().nullable().default(null),
    cloudScope: z.string().max(2000).default(""),
    includeInstances: z.boolean().default(false),
    description: z.string().max(1000).default(""),
    site: z.string().trim().max(80).default(""),
    targets: z.string().max(20000).default(""),
    exclusions: z.string().max(20000).default(""),
    snmpCredentialIds: z.array(z.number().int().positive()).max(20).default([]),
    sshCredentialIds: z.array(z.number().int().positive()).max(20).default([]),
    sshMode: z.enum(["off", "fallback", "always"]).default("off"),
    sshDiscovery: z.boolean().default(false),
    collectEndpoints: z.boolean().default(false),
    configBackups: z.boolean().default(false),
    staleAfterDays: z.number().int().min(0).max(3650).default(0),
    removeAfterDays: z.number().int().min(0).max(3650).default(0),
    omitStale: z.boolean().default(false),
    snmpPort: z.number().int().min(1).max(65535).default(161),
    snmpTimeoutMs: z.number().int().min(250).max(30000).default(2000),
    snmpRetries: z.number().int().min(0).max(5).default(1),
    concurrency: z.number().int().min(1).max(256).default(32),
    crawlNeighbors: z.boolean().default(false),
    crawlScope: z.string().max(20000).default(""),
    crawlDepth: z.number().int().min(1).max(5).default(2),
    scheduleEnabled: z.boolean().default(false),
    scheduleMinutes: z.number().int().min(15).max(43200).default(1440),
    /** Crypto scans (#88): true confirms an administrator is authorized to scan the network. Left out: unchanged. */
    cryptoAllowed: z.boolean().optional(),
    /**
     * The ports a crypto scan tries (#92), and the custom tier's own ports; a crypto scan on its own schedule, at
     * least hourly, at most every 30 days. Each left out: as it is (a new network: the default), so a script written
     * before #92 does not turn a schedule off.
     */
    cryptoPortTier: z.enum(PORT_TIERS as [PortTier, ...PortTier[]]).optional(),
    cryptoCustomPorts: z.string().trim().max(2000).optional(),
    cryptoScheduleEnabled: z.boolean().optional(),
    cryptoScheduleMinutes: z.number().int().min(60).max(43200).optional(),
    cryptoScheduleScope: z.enum(["devices", "all"]).optional(),
    /** Crypto scans also try UDP: IKE on 500 and 4500, DTLS on 4433, 3391, and 5684 (#93), QUIC on 443 and 853 (#332). Left out: as it is (a new network: off). */
    cryptoUdp: z.boolean().optional(),
    /** gNMI polling (#156): off, fallback when SNMP does not answer, or prefer gNMI. Each left out: as it is (a new network: off, 9339, none). */
    gnmiMode: z.enum(["off", "fallback", "prefer"]).optional(),
    gnmiPort: z.number().int().min(1).max(65535).optional(),
    gnmiCredentialIds: z.array(z.number().int().positive()).max(20).optional(),
    /** The nodes of a cluster that poll it (#163): node ids, `master`, or `all` alone. Left out: as it is (a new network: the master). */
    pollNodes: z.array(z.string().min(1).max(60)).min(1, "Choose at least one node.").max(200).optional(),
    /** Read a device again when it sends a trap or a syslog message about a change (#309). Left out: as it is (a new network: off). */
    rescanOnMessages: z.boolean().optional(),
  })
  .strict();

export const ValidateTargetsBody = z
  .object({
    targets: z.string().max(20000),
    // For the estimate (#108): the form's values as they are, before it is saved.
    exclusions: z.string().max(20000).default(""),
    snmpCredentials: z.number().int().min(0).max(64).default(1),
    snmpTimeoutMs: z.number().int().min(250).max(30000).default(2000),
    snmpRetries: z.number().int().min(0).max(5).default(1),
    concurrency: z.number().int().min(1).max(MAX_CONCURRENCY).default(32),
  })
  .strict();

export const CryptoScanBody = z.object({ scope: z.enum(["all", "devices"]).default("all") }).strict();
/** The estimate on the network form, before the network is saved (#92). */
export const CryptoEstimateBody = z
  .object({
    targets: z.string().max(20000),
    exclusions: z.string().max(20000).default(""),
    portTier: z.enum(PORT_TIERS as [PortTier, ...PortTier[]]),
    customPorts: z.string().trim().max(2000).default(""),
    /** UDP too (#93): the estimate counts its datagrams. */
    udp: z.boolean().default(false),
  })
  .strict();

/** The plan of a crypto scan; a tier and custom ports, to count a choice not yet saved (#92). */
export const CryptoPlanQuery = z
  .object({
    scope: z.enum(["all", "devices"]).default("all"),
    portTier: z.enum(PORT_TIERS as [PortTier, ...PortTier[]]).optional(),
    customPorts: z.string().trim().max(2000).optional(),
    udp: z.enum(["true", "false"]).optional(),
  })
  .strict();

/** Record a change to Allow crypto scans in the audit log. */
function auditCrypto(ctx: AppContext, req: Request, networkId: number, name: string, allowed: boolean | undefined): void {
  if (allowed === undefined) return;
  if (ctx.networks.setCryptoAllowed(networkId, allowed, req.auth!.user.username)) {
    // Stopping crypto scans also stops one under way.
    if (!allowed) ctx.cryptoScans.cancelNetwork(networkId);
    ctx.audit.record(req, allowed ? "network.crypto_authorize" : "network.crypto_revoke", name, allowed ? "crypto scans allowed" : "crypto scans stopped");
  }
}

/** The network's crypto settings (#92): each one the body leaves out, as it is, or the default for a new network. Revoking crypto scans turns the schedule off. */
function cryptoSettings(sent: z.infer<typeof NetworkBody>, existing?: NetworkRow) {
  return {
    ...sent,
    cryptoPortTier: sent.cryptoPortTier ?? existing?.crypto_port_tier ?? "default",
    cryptoCustomPorts: sent.cryptoCustomPorts ?? existing?.crypto_custom_ports ?? "",
    cryptoScheduleEnabled: sent.cryptoScheduleEnabled ?? (sent.cryptoAllowed === false ? false : existing?.crypto_schedule_enabled === 1),
    cryptoScheduleMinutes: sent.cryptoScheduleMinutes ?? existing?.crypto_schedule_minutes ?? 10080,
    cryptoScheduleScope: sent.cryptoScheduleScope ?? existing?.crypto_schedule_scope ?? "devices",
    cryptoUdp: sent.cryptoUdp ?? existing?.crypto_udp === 1,
    gnmiMode: sent.gnmiMode ?? existing?.gnmi_mode ?? "off",
    gnmiPort: sent.gnmiPort ?? existing?.gnmi_port ?? GNMI_DEFAULT_PORT,
    gnmiCredentialIds: sent.gnmiCredentialIds ?? (existing ? (JSON.parse(existing.gnmi_credential_ids) as number[]) : []),
    rescanOnMessages: sent.rescanOnMessages ?? (sent.kind === "devices" && existing?.rescan_on_messages === 1),
    pollNodes: sent.pollNodes ?? (existing ? (JSON.parse(existing.poll_nodes) as string[]) : ["master"]),
  };
}

function validateNetwork(ctx: AppContext, sent: z.infer<typeof NetworkBody>, existing?: NetworkRow): NetworkInput {
  const body = cryptoSettings(sent, existing);
  validateAgeing(body);
  if (body.cryptoAllowed && body.kind !== "devices") httpFail("invalid", "cryptoAllowed: A crypto scan reads addresses. Only a network of devices has any.");
  if (body.kind !== "devices") {
    if (body.cryptoScheduleEnabled) httpFail("invalid", "cryptoScheduleEnabled: Only a network of devices has addresses a crypto scan reads.");
    if (body.cryptoUdp) httpFail("invalid", "cryptoUdp: Only a network of devices has addresses a crypto scan reads.");
    if (body.rescanOnMessages) httpFail("invalid", "rescanOnMessages: Only a network of devices has devices that send messages.");
    if (body.gnmiMode !== "off") httpFail("invalid", "gnmiMode: Only a network of devices is polled over gNMI.");
    return {
      ...(isController(body.kind) ? validateControllerNetwork(ctx, body, body.kind) : validateCloudNetwork(ctx, body)),
      cryptoPortTier: "default",
      cryptoCustomPorts: "",
      cryptoScheduleEnabled: false,
      cryptoUdp: false,
      gnmiPort: GNMI_DEFAULT_PORT,
      gnmiCredentialIds: [],
      // The master reads cloud accounts itself.
      pollNodes: ["master"],
    };
  }
  validateCryptoPorts(body);
  const allowed = body.cryptoAllowed ?? existing?.crypto_allowed === 1;
  if (body.cryptoScheduleEnabled && !allowed) {
    httpFail("invalid", "cryptoScheduleEnabled: Allow crypto scans of the network first. A scheduled crypto scan needs the same authorization as one started by hand.");
  }
  if (!body.targets.trim()) httpFail("invalid", "targets: Enter at least one target.");
  if (body.cloudCredentialId !== null) httpFail("invalid", "cloudCredentialId: A network of devices uses SNMP and SSH credentials, not a cloud credential.");
  const targets = parseTargets(body.targets);
  if (targets.errors.length > 0) httpFail("invalid", `targets: ${targets.errors.join(" ")}`, { lines: targets.errors });
  for (const [field, text] of [
    ["exclusions", body.exclusions],
    ["crawlScope", body.crawlScope],
  ] as const) {
    const errors = addressListErrors(text);
    if (errors.length > 0) httpFail("invalid", `${field}: ${errors.join(" ")}`, { lines: errors });
  }
  for (const id of body.snmpCredentialIds) {
    const credential = ctx.credentials.byId(id);
    if (!credential || (credential.kind !== "snmp_v2c" && credential.kind !== "snmp_v3")) httpFail("invalid", "snmpCredentialIds: Choose SNMP credentials only.");
  }
  for (const id of body.sshCredentialIds) {
    if (ctx.credentials.byId(id)?.kind !== "ssh") httpFail("invalid", "sshCredentialIds: Choose SSH credentials only.");
  }
  for (const id of body.gnmiCredentialIds) {
    if (ctx.credentials.byId(id)?.kind !== "gnmi") httpFail("invalid", "gnmiCredentialIds: Choose gNMI credentials only.");
  }
  if (body.gnmiMode !== "off" && body.gnmiCredentialIds.length === 0) httpFail("invalid", "gnmiCredentialIds: Choose a gNMI credential, or turn gNMI off.");
  if (body.snmpCredentialIds.length === 0 && !body.sshDiscovery && body.gnmiMode === "off") {
    httpFail("invalid", "snmpCredentialIds: Choose at least one SNMP credential, or turn on SSH discovery or gNMI for devices without SNMP.");
  }
  if (body.sshMode !== "off" && body.sshCredentialIds.length === 0) httpFail("invalid", "sshCredentialIds: Choose an SSH credential, or turn SSH neighbor collection off.");
  if (body.sshDiscovery && body.sshCredentialIds.length === 0) httpFail("invalid", "sshCredentialIds: Choose an SSH credential, or turn SSH discovery off.");
  if (body.configBackups && body.sshCredentialIds.length === 0) {
    httpFail("invalid", "configBackups: Configurations are read over SSH. Choose an SSH credential, or turn configuration backups off.");
  }
  if (sent.pollNodes) {
    const nodes = [...new Set(sent.pollNodes)];
    if (nodes.includes("all") && nodes.length > 1) httpFail("invalid", "pollNodes: Choose every node, or name some; not both.");
    const known = new Set(["master", "all", ...ctx.cluster.nodes().map((node) => node.id)]);
    if (nodes.some((id) => !known.has(id))) httpFail("invalid", "pollNodes: Choose nodes of this cluster.");
    body.pollNodes = nodes;
  }
  return { ...body, cloudScope: "", includeInstances: false };
}

/** The custom tier needs its ports, each from 1 to 65535, at most MAX_CUSTOM_PORTS of them (#92). Other tiers keep the text unchecked but unused. */
function validateCryptoPorts(body: ReturnType<typeof cryptoSettings>): void {
  if (body.cryptoPortTier !== "custom" && !body.cryptoCustomPorts) return;
  const { ports, errors } = parseCustomPorts(body.cryptoCustomPorts);
  if (errors.length > 0) httpFail("invalid", `cryptoCustomPorts: ${errors.join(" ")}`, { lines: errors });
  if (body.cryptoPortTier === "custom" && ports.length === 0) httpFail("invalid", "cryptoCustomPorts: Add the ports or ranges to scan, such as 8000-8100, 9999.");
}

/**
 * Stale and removal timers (#40), for every kind of network. A device goes
 * stale before it is removed, so a removal timer must be longer.
 */
function validateAgeing(body: z.infer<typeof NetworkBody>): void {
  if (body.staleAfterDays > 0 && body.removeAfterDays > 0 && body.removeAfterDays <= body.staleAfterDays) {
    httpFail("invalid", "removeAfterDays: Remove after more days than Stale after, so a device is stale before it is removed.");
  }
  if (body.omitStale && body.staleAfterDays === 0) httpFail("invalid", "omitStale: Turn on Stale after first.");
}

/**
 * A cloud network: a credential of its provider and what to read (AWS
 * regions; Azure subscriptions, where none means every one the credential
 * can read; GCP projects). The device fields do not apply and are stored empty.
 */
function validateCloudNetwork(ctx: AppContext, body: ReturnType<typeof cryptoSettings>): NetworkInput {
  const credential = body.cloudCredentialId === null ? undefined : ctx.credentials.byId(body.cloudCredentialId);
  const provider = { aws: "an AWS", azure: "an Azure", gcp: "a GCP" }[body.kind as "aws" | "azure" | "gcp"];
  if (credential?.kind !== body.kind) httpFail("invalid", `cloudCredentialId: Choose ${provider} credential.`);
  const scope = body.cloudScope
    .split(/\r?\n/)
    .map((line) => (body.kind === "aws" ? line.trim() : line.trim().toLowerCase()))
    .filter(Boolean);
  if (body.kind === "aws" && scope.length === 0) httpFail("invalid", "cloudScope: Enter at least one region, such as us-east-1.");
  if (body.kind === "gcp" && scope.length === 0) httpFail("invalid", "cloudScope: Enter at least one project ID, such as example-project.");
  const errors = body.kind === "azure" ? subscriptionErrors(scope) : body.kind === "gcp" ? projectErrors(scope) : regionErrors(scope);
  if (errors.length > 0) httpFail("invalid", `cloudScope: ${errors.join(" ")}`, { lines: errors });
  return {
    ...body,
    cloudScope: [...new Set(scope)].join("\n"),
    targets: "",
    exclusions: "",
    snmpCredentialIds: [],
    sshCredentialIds: [],
    sshMode: "off",
    sshDiscovery: false,
    collectEndpoints: false,
    configBackups: false,
    crawlNeighbors: false,
    crawlScope: "",
  };
}

/**
 * A network read through a controller (#305): a credential of its product, and the sites or organizations to read, where
 * none means every one the key can read. The controller is asked whether they exist when the network is scanned.
 */
function validateControllerNetwork(ctx: AppContext, body: ReturnType<typeof cryptoSettings>, kind: ControllerKind): NetworkInput {
  const { name, scope: noun } = CONTROLLERS[kind];
  if (body.cloudCredentialId === null || ctx.credentials.byId(body.cloudCredentialId)?.kind !== kind) httpFail("invalid", `cloudCredentialId: Choose a ${name} credential.`);
  const scope = [...new Set(body.cloudScope.split(/\r?\n/).map((line) => line.trim()).filter(Boolean))];
  if (scope.length > 200) httpFail("invalid", `cloudScope: List at most 200 lines, or none for every ${noun}.`);
  if (body.includeInstances) httpFail("invalid", "includeInstances: Only a cloud network has virtual machines to include.");
  return {
    ...body,
    cloudScope: scope.join("\n"),
    targets: "",
    exclusions: "",
    snmpCredentialIds: [],
    sshCredentialIds: [],
    sshMode: "off",
    sshDiscovery: false,
    configBackups: false,
    crawlNeighbors: false,
    crawlScope: "",
  };
}

/**
 * Admins may always scan. Other users may when Settings allows it. An API token
 * may when its role is admin or scan; a viewer token never may.
 */
export function mayScan(ctx: AppContext, req: Request): boolean {
  const apiToken = req.auth!.apiToken;
  if (apiToken) return apiToken.role === "admin" || apiToken.role === "scan";
  return req.auth!.user.role === "admin" || ctx.settings.get().allowUserScans;
}

/** A query flag: true or false, as text. */
const Flag = z.enum(["true", "false"]).transform((value) => value === "true");

export const TopologyQuery = z
  .object({
    omitStale: Flag.default(false),
    endpoints: Flag.default(false),
    // The Map's overlays (#137): only when asked for, so the plain document costs nothing more.
    overlay: z.enum(["none", "changes", "crypto", "plans"]).default("none"),
    since: z
      .string()
      .max(40)
      .refine((value) => value === "last" || value === "24h" || value === "7d" || (/^\d{4}-\d{2}-\d{2}/.test(value) && !Number.isNaN(Date.parse(value))), "Give since as last, 24h, 7d, or an ISO 8601 date or time.")
      .default("last"),
  })
  .strict();

export const CombinedTopologyQuery = TopologyQuery.extend({
  networkIds: z
    .string()
    .regex(/^\d+(,\d+)*$/, "Give network ids separated by commas, such as 1,2,3.")
    .transform((value) => [...new Set(value.split(",").map(Number))])
    .refine((ids) => ids.length <= 200, "At most 200 networks."),
}).strict();

/** Network import from a CSV file (#133): the file's text in a JSON body. */
// Characters, not bytes: the planner refuses a file over 1 MB with 413, as the docs say.
export const CsvImportBody = z.object({ csv: z.string().max(MAX_IMPORT_BYTES * 2) }).strict();

/** Network import from NetBox (#133): the connection, which sites, and the credentials and schedule for new networks. */
export const NetboxImportBody = z
  .object({
    connectionId: z.number().int().positive(),
    tag: z
      .string()
      .trim()
      .max(100)
      .regex(/^[-a-zA-Z0-9_]*$/, "Enter a tag's slug: letters, digits, dashes, and underscores.")
      .default(""),
    activeOnly: z.boolean().default(true),
    snmpCredentialIds: z.array(z.number().int().positive()).max(20).default([]),
    sshCredentialIds: z.array(z.number().int().positive()).max(20).default([]),
    scheduleEnabled: z.boolean().default(false),
    scheduleMinutes: z.number().int().min(15).max(43200).default(1440),
  })
  .strict();

/** What the import planner reads: the networks, the credentials, and the network form's own checks. */
function importDeps(ctx: AppContext): ImportDeps {
  return {
    networks: ctx.networks.list().map((row) => ctx.networks.toPublic(row)),
    credentials: ctx.credentials.list().map((row) => ({ id: row.id, name: row.name, kind: row.kind })),
    validate: (body, existingId) => validateNetwork(ctx, parseWith(NetworkBody, body), existingId === null ? undefined : ctx.networks.byId(existingId)),
  };
}

/** Create and update the rows a plan made ready; a row that fails now (a name taken meanwhile) becomes an error. */
function applyImport(ctx: AppContext, rows: PlannedRow[], connectionId: number | null): PlannedRow[] {
  return rows.map((row) => {
    if (!row.input || (row.action !== "new" && row.action !== "update")) return row;
    try {
      const id = row.action === "new" ? ctx.networks.create(row.input).id : (ctx.networks.update(row.networkId!, row.input), row.networkId!);
      if (connectionId !== null && row.netboxSite) ctx.networks.setNetboxSite(id, connectionId, row.netboxSite.id);
      return { ...row, networkId: id };
    } catch (error) {
      if (error instanceof HttpError) return { ...row, action: "error" as const, reason: error.message, input: null };
      throw error;
    }
  });
}

/** A NetBox connection's sites as a plan. */
async function netboxPlan(ctx: AppContext, body: z.infer<typeof NetboxImportBody>) {
  const read = await ctx.netbox.readSites(body.connectionId, { tag: body.tag, activeOnly: body.activeOnly });
  const defaults = { snmpCredentialIds: body.snmpCredentialIds, sshCredentialIds: body.sshCredentialIds, scheduleEnabled: body.scheduleEnabled, scheduleMinutes: body.scheduleMinutes };
  return { connection: read.connection, rows: planNetbox(read.connection.id, read.sites, read.prefixes, defaults, importDeps(ctx)) };
}

export function networkRoutes(ctx: AppContext): Router {
  const router = Router();

  // --- import (#133): preview, then import; nothing is deleted ---
  router.post(
    "/import/preview",
    requireAdmin,
    route((req, res) => {
      const { csv } = parseWith(CsvImportBody, req.body);
      const { rows, ignoredColumns } = planCsv(csv, importDeps(ctx));
      res.json({ ...publicPlan(rows, ignoredColumns), message: summary(rows) });
    }),
  );

  router.post(
    "/import",
    requireAdmin,
    route((req, res) => {
      const { csv } = parseWith(CsvImportBody, req.body);
      const planned = planCsv(csv, importDeps(ctx));
      const rows = applyImport(ctx, planned.rows, null);
      const message = summary(rows);
      ctx.audit.record(req, "network.import", "CSV file", message);
      res.json({ ...publicPlan(rows, planned.ignoredColumns), message });
    }),
  );

  router.post(
    "/import/netbox/preview",
    requireAdmin,
    route(async (req, res) => {
      const body = parseWith(NetboxImportBody, req.body);
      const { rows } = await netboxPlan(ctx, body);
      res.json({ ...publicPlan(rows), message: summary(rows) });
    }),
  );

  router.post(
    "/import/netbox",
    requireAdmin,
    route(async (req, res) => {
      const body = parseWith(NetboxImportBody, req.body);
      const { connection, rows: planned } = await netboxPlan(ctx, body);
      const rows = applyImport(ctx, planned, connection.id);
      const message = summary(rows);
      ctx.audit.record(req, "network.import", `NetBox ${connection.name}`, message);
      res.json({ ...publicPlan(rows), message });
    }),
  );

  router.get(
    "/",
    route((_req, res) => {
      res.json({ items: ctx.networks.list().map((row) => ctx.networks.toPublic(row)) });
    }),
  );

  /** Every network's settings, as CSV (#104): credentials by name, never a credential. */
  router.get(
    "/export.csv",
    route((req, res) => {
      parseWith(z.object({}).strict(), req.query);
      const items = ctx.networks.list().map((row) => ctx.networks.toPublic(row));
      const names = new Map(ctx.credentials.list().map((row) => [row.id, row.name]));
      ctx.audit.record(req, "network.export", "", `${items.length} rows`);
      sendCsv(res, "nerdpoll-networks.csv", networksTable(items, (id) => names.get(id) ?? `#${id}`));
    }),
  );

  router.get(
    "/:id",
    route((req, res) => {
      const row = ctx.networks.byId(parseWith(IdParam, req.params.id)) ?? httpFail("not_found", "Network not found.");
      res.json({ network: ctx.networks.toPublic(row) });
    }),
  );

  router.get(
    "/:id/topology",
    route((req, res) => {
      const network = ctx.networks.byId(parseWith(IdParam, req.params.id)) ?? httpFail("not_found", "Network not found.");
      const query = parseWith(TopologyQuery, req.query);
      res.json(withOverlay(ctx, buildTopology(ctx.devices, [network], { ...query, nerdgram: nerdgramLinksFor(ctx, req), identified: drawnHosts(ctx.aiStore) }), query));
    }),
  );

  router.post(
    "/validate-targets",
    route((req, res) => {
      const body = parseWith(ValidateTargetsBody, req.body);
      const parsed = parseTargets(body.targets);
      if (parsed.errors.length > 0) {
        res.json({ hostCount: parsed.hostCount, errors: parsed.errors, estimate: null });
        return;
      }
      const addresses = countAddresses(parsed.specs, AddressSet.fromText(body.exclusions));
      const estimate = discoveryEstimate({ addresses, snmpCredentials: body.snmpCredentials, timeoutMs: body.snmpTimeoutMs, retries: body.snmpRetries, concurrency: body.concurrency });
      res.json({ hostCount: parsed.hostCount, errors: parsed.errors, estimate });
    }),
  );

  router.post(
    "/",
    requireAdmin,
    route((req, res) => {
      const body = parseWith(NetworkBody, req.body);
      const created = ctx.networks.create(validateNetwork(ctx, body));
      ctx.audit.record(req, "network.create", created.name);
      auditCrypto(ctx, req, created.id, created.name, body.cryptoAllowed);
      res.status(201).json({ network: ctx.networks.toPublic(ctx.networks.byId(created.id)!) });
    }),
  );

  router.put(
    "/:id",
    requireAdmin,
    route((req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const body = parseWith(NetworkBody, req.body);
      const input = validateNetwork(ctx, body, ctx.networks.byId(id));
      ctx.networks.update(id, input);
      // Turning endpoint collection off deletes what it collected: the MAC and IP addresses of hosts.
      const purged = input.collectEndpoints ? 0 : ctx.devices.purgeEndpoints(id);
      // A longer Stale after, or none, takes the mark off devices it no longer covers. Nothing is removed here: only a scan removes.
      const unstaled = ctx.devices.unstale(id, input.staleAfterDays);
      const notes = [purged > 0 ? `${purged} endpoint(s) deleted` : "", unstaled > 0 ? `${unstaled} device(s) no longer stale` : ""].filter(Boolean);
      const updated = ctx.networks.byId(id)!;
      ctx.audit.record(req, "network.update", updated.name, notes.join(", "));
      auditCrypto(ctx, req, id, updated.name, body.cryptoAllowed);
      res.json({ network: ctx.networks.toPublic(ctx.networks.byId(id)!) });
    }),
  );

  router.delete(
    "/:id",
    requireAdmin,
    route((req, res) => {
      const id = parseWith(IdParam, req.params.id);
      // The ones that wait first, so that none starts when the running one stops.
      for (const run of ctx.scans.allActive(id).reverse()) ctx.discovery.cancel(run.id);
      ctx.cryptoScans.cancelNetwork(id);
      const row = ctx.networks.delete(id);
      // Its crypto endpoints went with it; certificates no other network's endpoints send go too.
      ctx.crypto.pruneCertificates();
      ctx.audit.record(req, "network.delete", row.name, "devices kept without a network");
      res.json({ ok: true });
    }),
  );

  router.post(
    "/:id/scan",
    route((req, res) => {
      if (!mayScan(ctx, req)) httpFail("forbidden", "Starting a scan needs an administrator.");
      const id = parseWith(IdParam, req.params.id);
      const network = ctx.networks.byId(id) ?? httpFail("not_found", "Network not found.");
      const { run, alreadyRunning } = ctx.discovery.request(id, "manual", req.auth!.user.username);
      if (!alreadyRunning) ctx.audit.record(req, "scan.start", network.name, `run ${run.id}`);
      res.status(alreadyRunning ? 200 : 202).json({ run: ctx.scans.toPublic(run), alreadyRunning });
    }),
  );

  /**
   * What a crypto scan of every target address would send, for targets and a port tier not yet saved (#92): the
   * network form shows it before All ports or a large custom range is saved.
   */
  router.post(
    "/crypto-estimate",
    requireAdmin,
    route((req, res) => {
      const body = parseWith(CryptoEstimateBody, req.body);
      const perSecond = ctx.settings.get().cryptoConnectionsPerSecond;
      const empty = { addresses: 0, ports: 0, connections: 0, udpPorts: 0, datagrams: 0, perSecond, seconds: 0, tooMany: false };
      const exclusionErrors = addressListErrors(body.exclusions);
      const custom = body.portTier === "custom" ? parseCustomPorts(body.customPorts) : { ports: [0], errors: [] };
      const counted = exclusionErrors.length > 0 ? { addresses: 0, errors: exclusionErrors } : countCryptoAddresses(body.targets, body.exclusions);
      const error = [...counted.errors, ...custom.errors].join(" ") || (custom.ports.length === 0 ? "Add the ports or ranges to scan." : "");
      if (error) {
        res.json({ ...empty, error });
        return;
      }
      const ports = portCount(body.portTier, body.customPorts);
      const addresses = Math.min(counted.addresses, MAX_CRYPTO_HOSTS);
      const connections = addresses * ports;
      // UDP has no connection: its limits count datagrams, so they take the same seconds a connection does.
      const udpPorts = body.udp ? UDP_PORTS.length : 0;
      const datagrams = body.udp ? addresses * UDP_DATAGRAMS_PER_ADDRESS : 0;
      res.json({
        addresses,
        ports,
        connections,
        udpPorts,
        datagrams,
        perSecond,
        seconds: Math.ceil((connections + datagrams) / perSecond),
        tooMany: counted.addresses > MAX_CRYPTO_HOSTS,
        error: "",
      });
    }),
  );

  /** What a crypto scan of the network would scan, or why it cannot run (#88). */
  router.get(
    "/:id/crypto-plan",
    route((req, res) => {
      const network = ctx.networks.byId(parseWith(IdParam, req.params.id)) ?? httpFail("not_found", "Network not found.");
      const query = parseWith(CryptoPlanQuery, req.query);
      const { scope } = query;
      const portTier = query.portTier ?? network.crypto_port_tier;
      const customPorts = query.customPorts ?? network.crypto_custom_ports;
      const perSecond = ctx.settings.get().cryptoConnectionsPerSecond;
      if (portTier === "custom") {
        const { ports, errors } = parseCustomPorts(customPorts);
        if (errors.length > 0 || ports.length === 0) {
          res.json({ scope, portTier, addresses: 0, devices: 0, ports: 0, connections: 0, udpPorts: 0, datagrams: 0, perSecond, seconds: 0, nodes: [], error: errors.join(" ") || "Add the ports or ranges to scan." });
          return;
        }
      }
      try {
        const plan = ctx.cryptoScans.plan(network, scope, { tier: portTier, custom: customPorts, udp: query.udp === undefined ? undefined : query.udp === "true" });
        const connections = plan.addresses * plan.ports;
        const datagrams = plan.udpPorts ? plan.addresses * UDP_DATAGRAMS_PER_ADDRESS : 0;
        res.json({ scope, portTier, ...plan, connections, datagrams, perSecond, seconds: Math.ceil((connections + datagrams) / perSecond), error: "" });
      } catch (error) {
        if (!(error instanceof CryptoScanError)) throw error;
        res.json({ scope, portTier, addresses: 0, devices: 0, ports: 0, connections: 0, udpPorts: 0, datagrams: 0, perSecond, seconds: 0, nodes: [], error: error.message });
      }
    }),
  );

  router.post(
    "/:id/crypto-scan",
    requireAdmin,
    route((req, res) => {
      const network = ctx.networks.byId(parseWith(IdParam, req.params.id)) ?? httpFail("not_found", "Network not found.");
      const { scope } = parseWith(CryptoScanBody, req.body ?? {});
      let result;
      try {
        result = ctx.cryptoScans.request(network, scope, req.auth!.user.username);
      } catch (error) {
        if (error instanceof CryptoScanError) httpFail("invalid", error.message);
        throw error;
      }
      const tier = network.crypto_port_tier;
      const ports = tier === "default" ? "" : `, ${tierLabel(tier).toLowerCase()}${tier === "all" ? "" : " ports"}`;
      if (!result.alreadyRunning) ctx.audit.record(req, "crypto.scan_start", network.name, `crypto scan ${result.scan.id}, ${scope === "devices" ? "discovered devices" : "every address"}${ports}`);
      res.status(result.alreadyRunning ? 200 : 202).json({ scan: ctx.crypto.scanToPublic(result.scan), alreadyRunning: result.alreadyRunning });
    }),
  );

  return router;
}

/** GET /api/topology: several networks in one topology document (#72). */
export function topologyRoutes(ctx: AppContext): Router {
  const router = Router();

  router.get(
    "/",
    route((req, res) => {
      const query = parseWith(CombinedTopologyQuery, req.query);
      const networks = query.networkIds.map((id) => ctx.networks.byId(id) ?? httpFail("not_found", `Network ${id} not found.`));
      res.json(withOverlay(ctx, buildTopology(ctx.devices, networks, { ...query, nerdgram: nerdgramLinksFor(ctx, req), identified: drawnHosts(ctx.aiStore) }), query));
    }),
  );

  return router;
}

/**
 * The diagrams NerdGram holds that draw a network (#138), for the topology document. As every NerdGram address,
 * url is null for anyone but an administrator; the connection and path are for everyone.
 */
function nerdgramLinksFor(ctx: AppContext, req: Request): (networkId: number) => NerdgramLink[] {
  const admin = req.auth!.user.role === "admin";
  return (networkId) => ctx.consumers.diagramLinks(networkId).map((link) => (admin ? link : { ...link, url: null }));
}

/** The topology document with the Map's overlay (#137), when the query asks for one. */
function withOverlay(ctx: AppContext, topology: Topology, query: { overlay: "none" | OverlayKind; since: string }): Topology & { overlay?: MapOverlay } {
  if (query.overlay === "changes") return { ...topology, overlay: changeOverlay(ctx.db, topology, query.since) };
  if (query.overlay === "crypto") return { ...topology, overlay: cryptoOverlay(ctx.db, ctx.crypto, topology, { expiringDays: ctx.settings.get().cryptoExpiryWarningDays, acceptances: ctx.acceptances }) };
  if (query.overlay === "plans") return { ...topology, overlay: planOverlay(ctx.db, ctx.consumers, topology.networks.map((network) => network.id), new Set(topology.devices.map((device) => device.id)), ctx.acceptances) };
  return topology;
}

// --- scans ------------------------------------------------------------------

const ScanFilter = {
  networkId: z.coerce.number().int().positive().optional(),
  status: z.enum(["queued", "running", "completed", "failed", "cancelled"]).optional(),
  /** true: only each network's last finished scan. */
  latest: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),
};
export const ScanListQuery = PageQuery.extend(ScanFilter);
export const ScanExportQuery = z.object(ScanFilter).strict();

export function scanRoutes(ctx: AppContext): Router {
  const router = Router();

  router.get(
    "/",
    route((req, res) => {
      const query = parseWith(ScanListQuery, req.query);
      const { items, total } = ctx.scans.page({ networkId: query.networkId, status: query.status, latest: query.latest, offset: (query.page - 1) * query.pageSize, limit: query.pageSize });
      res.json({ items: items.map((row) => ctx.scans.toPublic(row)), total, page: query.page, pageSize: query.pageSize });
    }),
  );

  /** Scan runs, newest first, as CSV (#104). `?networkId=` filters, as on the list. */
  router.get(
    "/export.csv",
    route((req, res) => {
      const query = parseWith(ScanExportQuery, req.query);
      const { items } = ctx.scans.page({ networkId: query.networkId, status: query.status, latest: query.latest, offset: 0, limit: EXPORT_MAX });
      ctx.audit.record(req, "scan.export", query.networkId ? String(query.networkId) : "", `${items.length} rows`);
      sendCsv(res, "nerdpoll-scans.csv", scansTable(items.map((row) => ctx.scans.toPublic(row))));
    }),
  );

  router.get(
    "/:id",
    route((req, res) => {
      const row = ctx.scans.byId(parseWith(IdParam, req.params.id)) ?? httpFail("not_found", "Scan not found.");
      // log: the newest lines, as before (#109); the whole log is paged at /:id/log.
      res.json({ run: ctx.scans.toPublic(row), log: ctx.scans.log.tail(row.id) });
    }),
  );

  /** A run's log, line by line (#109): paged, searchable, problems only, or the newest page. */
  router.get(
    "/:id/log",
    route((req, res) => {
      const row = ctx.scans.byId(parseWith(IdParam, req.params.id)) ?? httpFail("not_found", "Scan not found.");
      res.json(logPage(ctx.scans.log, row.id, parseWith(LogQuery, req.query)));
    }),
  );

  router.get(
    "/:id/log.txt",
    route((req, res) => {
      const row = ctx.scans.byId(parseWith(IdParam, req.params.id)) ?? httpFail("not_found", "Scan not found.");
      sendLogText(res, `nerdpoll-scan-${row.id}.log`, ctx.scans.log.text(row.id));
    }),
  );

  /** The NerdGram baselines the syncs after this scan named, each with NerdGram's comparison to the one before (#126). */
  router.get(
    "/:id/nerdgram",
    // Admin only, as every NerdGram route: it calls NerdGram with the connection's token and names its address.
    requireAdmin,
    route(async (req, res) => {
      const row = ctx.scans.byId(parseWith(IdParam, req.params.id)) ?? httpFail("not_found", "Scan not found.");
      res.json({ items: await ctx.consumers.scanBaselines(row.id) });
    }),
  );

  router.post(
    "/:id/cancel",
    route((req, res) => {
      if (!mayScan(ctx, req)) httpFail("forbidden", "Cancelling a scan needs an administrator.");
      const id = parseWith(IdParam, req.params.id);
      const row = ctx.scans.byId(id) ?? httpFail("not_found", "Scan not found.");
      if (!ctx.discovery.cancel(id)) httpFail("conflict", "That scan is not running.");
      ctx.audit.record(req, "scan.cancel", String(row.network_id), `run ${id}`);
      res.json({ ok: true });
    }),
  );

  return router;
}

// --- devices ------------------------------------------------------------------

export const DeviceQuery = PageQuery.extend({
  search: z.string().trim().max(200).optional(),
  status: z.enum(["up", "reachable", "unreachable"]).optional(),
  networkId: z.coerce.number().int().positive().optional(),
  ...DeviceFieldFilter,
  stale: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),
  hostKeyChanged: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),
  /** Administrators only: which devices a credential opens. */
  credentialId: z.coerce.number().int().positive().optional(),
  newWithinHours: z.coerce.number().int().min(1).max(8760).optional(),
  sort: z.enum(["name", "ip", "vendor", "platform", "model", "status", "lastSeen", "network"]).optional(),
  dir: z.enum(["asc", "desc"]).optional(),
});

export const DeviceExportQuery = DeviceQuery.omit({ page: true, pageSize: true }).strict();

/** The devices an export holds: those the Devices list's filter and sort match, at most EXPORT_MAX. */
function exportedDevices(ctx: AppContext, query: z.infer<typeof DeviceExportQuery>): PublicDevice[] {
  return ctx.devices.page({ ...query, page: 1, pageSize: EXPORT_MAX }).items;
}

export const DeviceFiltersQuery = z.object({ networkId: z.coerce.number().int().positive().optional(), platform: DeviceFieldFilter.platform }).strict();

export const DeviceFactsQuery = z.object({ refresh: z.enum(["true", "false"]).optional() }).strict();
export const ConfigDiffQuery = z.object({ from: IdParam, to: IdParam }).strict();
export const DeviceUpdate = z.object({ role: z.string().trim().max(40).optional(), site: z.string().trim().max(80).optional() }).strict();

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value);
  // A cell that starts with = + - @ is a formula in a spreadsheet. Neutralize it.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

// --- changes ------------------------------------------------------------------

const ChangeKindList = z
  .string()
  .max(1000)
  .transform((text) => text.split(",").map((item) => item.trim()).filter(Boolean))
  .pipe(z.array(z.enum(CHANGE_KINDS as [ChangeKind, ...ChangeKind[]])).max(CHANGE_KINDS.length));

/** A time in ISO 8601, stored the way change rows store theirs. */
const IsoTime = z.iso.datetime({ offset: true }).transform((text) => new Date(text).toISOString());

const ChangeFilterQuery = z.object({
  networkId: z.coerce.number().int().positive().optional(),
  ...SiteFilter,
  deviceId: z.coerce.number().int().positive().optional(),
  runId: z.coerce.number().int().positive().optional(),
  kind: ChangeKindList.optional(),
  since: IsoTime.optional(),
  until: IsoTime.optional(),
  latest: z.enum(["true", "false"]).optional(),
});

export const ChangeExportQuery = ChangeFilterQuery.strict();
export const ChangeQuery = ChangeFilterQuery.extend(PageQuery.shape).strict();

function changeFilter(query: z.infer<typeof ChangeFilterQuery>): ChangeFilter {
  const { kind, latest, ...rest } = query;
  return { ...rest, kinds: kind, latest: latest === "true" };
}

/** Change history (#38): what the scans found had changed. Any signed-in user may read it. */
export function changeRoutes(ctx: AppContext): Router {
  const router = Router();

  router.get(
    "/",
    route((req, res) => {
      const query = parseWith(ChangeQuery, req.query);
      const result = ctx.changes.list(changeFilter(query), (query.page - 1) * query.pageSize, query.pageSize);
      res.json({ ...result, page: query.page, pageSize: query.pageSize });
    }),
  );

  router.get(
    "/export.csv",
    route((req, res) => {
      const query = parseWith(ChangeExportQuery, req.query);
      const { items } = ctx.changes.list(changeFilter(query), 0, CHANGE_EXPORT_MAX);
      const columns = ["at", "networkName", "deviceName", "kind", "description", "subject", "before", "after", "runId", "source", "cryptoScanId"] as const;
      const lines = [columns.join(","), ...items.map((item) => columns.map((column) => csvCell(item[column])).join(","))];
      ctx.audit.record(req, "change.export", "", `${items.length} rows`);
      res.setHeader("Content-Disposition", 'attachment; filename="nerdpoll-changes.csv"');
      res.type("text/csv").send(`${lines.join("\r\n")}\r\n`);
    }),
  );

  return router;
}

/** The most rows one CSV export holds. */
const CHANGE_EXPORT_MAX = 100000;

/** The filters of a device list or export as given. Which devices a credential opens is for administrators, as the rest of a credential is. */
function allowed<T extends { credentialId?: number }>(req: Request, query: T): T {
  if (query.credentialId !== undefined && req.auth!.user.role !== "admin") httpFail("forbidden", "Only an administrator can list the devices of a credential.");
  return query;
}

export function deviceRoutes(ctx: AppContext): Router {
  const router = Router();

  router.get(
    "/",
    route((req, res) => {
      const query = allowed(req, parseWith(DeviceQuery, req.query));
      const page = ctx.devices.page(query);
      const matches = ctx.devices.searchMatches(page.items, query.search);
      // What the same search finds on the Interfaces and Endpoints tabs (#261), which filter by network and site.
      const part = { search: query.search, networkId: query.networkId, site: query.site, page: 1, pageSize: 1 };
      const found = query.search ? { interfaces: ctx.devices.interfacePage(part).total, endpoints: ctx.devices.endpointPage(part).total } : null;
      res.json({ ...page, items: page.items.map((item) => ({ ...item, matched: matches.get(item.id) ?? null })), vendors: ctx.devices.vendors(), found });
    }),
  );

  /** The values in use for the filters every page shares (#262). */
  router.get(
    "/filters",
    route((req, res) => {
      res.json({ filters: ctx.devices.filterChoices(parseWith(DeviceFiltersQuery, req.query)) });
    }),
  );

  router.get(
    "/export.csv",
    route((req, res) => {
      const query = allowed(req, parseWith(DeviceExportQuery, req.query));
      const all = ctx.devices.page({ ...query, page: 1, pageSize: EXPORT_MAX });
      const columns = ["name", "managementIp", "status", "vendor", "platform", "osVersion", "model", "serial", "role", "site", "networkName", "sysLocation", "lastSeenAt", "staleSince"] as const;
      const lines = [columns.join(","), ...all.items.map((item) => columns.map((column) => csvCell(item[column])).join(","))];
      ctx.audit.record(req, "device.export", "", `${all.items.length} rows`);
      res.setHeader("Content-Disposition", 'attachment; filename="nerdpoll-devices.csv"');
      res.type("text/csv").send(`${lines.join("\r\n")}\r\n`);
    }),
  );

  /** Every device a filter matches, every field, as JSON (#104). */
  router.get(
    "/export.json",
    route((req, res) => {
      const query = allowed(req, parseWith(DeviceExportQuery, req.query));
      const devices = exportedDevices(ctx, query);
      ctx.audit.record(req, "device.export", "", `${devices.length} rows, JSON`);
      sendJsonFile(res, "nerdpoll-devices.json", { format: "nerdpoll-devices", schemaVersion: 1, exportedAt: new Date().toISOString(), count: devices.length, devices });
    }),
  );

  /** Every interface of every device a filter matches (#104). */
  router.get(
    "/interfaces.csv",
    route((req, res) => {
      const devices = exportedDevices(ctx, allowed(req, parseWith(DeviceExportQuery, req.query)));
      const byId = new Map(devices.map((device) => [device.id, device]));
      const rows = ctx.devices
        .interfacesOf(devices.map((device) => device.id))
        .slice(0, EXPORT_MAX)
        .map((row) => ({ device: byId.get(row.device_id)!, interface: publicInterface(row) }));
      // Devices in the order the list shows them, each device's ports by ifIndex.
      const order = new Map(devices.map((device, index) => [device.id, index]));
      rows.sort((a, b) => order.get(a.device.id)! - order.get(b.device.id)!);
      ctx.audit.record(req, "interface.export", "", `${rows.length} rows`);
      sendCsv(res, "nerdpoll-interfaces.csv", inventoryInterfacesTable(rows));
    }),
  );

  /** Every endpoint learned at the edge of every device a filter matches (#104). */
  router.get(
    "/endpoints.csv",
    route((req, res) => {
      const devices = exportedDevices(ctx, allowed(req, parseWith(DeviceExportQuery, req.query)));
      const byId = new Map(devices.map((device) => [device.id, device]));
      const ids = devices.map((device) => device.id);
      const found: ReturnType<AppContext["devices"]["endpointsOf"]> = [];
      for (let at = 0; at < ids.length && found.length < EXPORT_MAX; at += 10_000) found.push(...ctx.devices.endpointsOf(ids.slice(at, at + 10_000)));
      const order = new Map(devices.map((device, index) => [device.id, index]));
      const rows = found
        .slice(0, EXPORT_MAX)
        .sort((a, b) => order.get(a.deviceId)! - order.get(b.deviceId)!)
        .map(({ deviceId, ...endpoint }) => ({ device: byId.get(deviceId)!, endpoint }));
      ctx.audit.record(req, "endpoint.export", "", `${rows.length} rows`);
      sendCsv(res, "nerdpoll-endpoints.csv", inventoryEndpointsTable(rows));
    }),
  );

  router.get(
    "/:id",
    route((req, res) => {
      res.json(deviceBody(ctx, parseWith(IdParam, req.params.id), req.auth!.user.role === "admin"));
    }),
  );

  router.get(
    "/:id/export.csv",
    route((req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const { table } = parseWith(DeviceTableQuery, req.query);
      const detail = ctx.devices.detail(id);
      const rows = deviceTable(table, {
        ...deviceTables(ctx, id, detail),
        endpoints: table === "endpoints" ? ctx.devices.endpoints(id) : [],
        components: table === "components" ? ctx.devices.components(id) : [],
        accessPoints: table === "accessPoints" ? ctx.devices.accessPoints(id) : [],
        virtualMachines: table === "virtualMachines" ? ctx.devices.virtualMachines(id) : [],
      });
      ctx.audit.record(req, "device.table_export", detail.device.name, `${table}: ${rows.rows.length} rows`);
      sendCsv(res, `nerdpoll-${fileStem(detail.device.name, `device-${id}`)}-${TABLE_FILE[table]}.csv`, rows);
    }),
  );

  /** What each NerdGram that draws the device's network knows about it (#131): rack, impact, documents. */
  router.get(
    "/:id/nerdgram",
    route(async (req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const { refresh } = parseWith(DeviceFactsQuery, req.query);
      const { device } = ctx.devices.detail(id);
      const items = await ctx.consumers.deviceFacts(
        { id: device.id, networkId: device.networkId, name: device.name, managementIp: device.managementIp },
        refresh === "true",
        req.auth!.user.role === "admin",
      );
      res.json({ items });
    }),
  );

  /** The device's hardware from ENTITY-MIB (#132), in ENTITY-MIB order: chassis, modules, power supplies, fans, optics. */
  router.get(
    "/:id/components",
    route((req, res) => {
      res.json({ items: ctx.devices.components(parseWith(IdParam, req.params.id)) });
    }),
  );

  /** The access points a wireless controller manages (#295), by name. */
  router.get(
    "/:id/access-points",
    route((req, res) => {
      res.json({ items: ctx.devices.accessPoints(parseWith(IdParam, req.params.id)) });
    }),
  );

  /** The virtual machines and containers on a hypervisor's host (#308), by name. */
  router.get(
    "/:id/virtual-machines",
    route((req, res) => {
      res.json({ items: ctx.devices.virtualMachines(parseWith(IdParam, req.params.id)) });
    }),
  );

  // Configuration backups (#134). Everything but the download is masked; the download is the text as the device
  // printed it, for administrators, and is audited.
  const configDevice = (raw: string) => ctx.devices.byId(parseWith(IdParam, raw)) ?? httpFail("not_found", "Device not found.");

  router.get(
    "/:id/configs",
    route((req, res) => {
      res.json({ items: ctx.configs.list(configDevice(req.params.id as string).id) });
    }),
  );

  router.get(
    "/:id/configs/diff",
    route((req, res) => {
      const device = configDevice(req.params.id as string);
      const { from, to } = parseWith(ConfigDiffQuery, req.query);
      res.json(ctx.configs.diff(device.id, from, to) ?? httpFail("not_found", "Backup not found."));
    }),
  );

  router.get(
    "/:id/configs/:configId",
    route((req, res) => {
      const device = configDevice(req.params.id as string);
      res.json({ config: ctx.configs.masked(device.id, parseWith(IdParam, req.params.configId)) ?? httpFail("not_found", "Backup not found.") });
    }),
  );

  router.get(
    "/:id/configs/:configId/download",
    requireAdmin,
    route((req, res) => {
      const device = configDevice(req.params.id as string);
      const backup = ctx.configs.unmasked(device.id, parseWith(IdParam, req.params.configId)) ?? httpFail("not_found", "Backup not found.");
      const name = device.sys_name || device.management_ip || `device ${device.id}`;
      ctx.audit.record(req, "config.download", name, `backup ${backup.id}, unmasked`);
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="nerdpoll-${fileStem(name, `device-${device.id}`)}-config-${backup.id}.txt"`);
      res.setHeader("Cache-Control", "no-store");
      res.send(backup.text);
    }),
  );

  router.get(
    "/:id/endpoints",
    route((req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const items = ctx.devices.endpoints(id);
      const hosts = acceptedHosts(ctx.aiStore);
      const networkId = ctx.devices.byId(id)?.network_id ?? null;
      const machines = ctx.devices.virtualMachinesByMac(items.map((item) => item.mac));
      res.json({ items: items.map((item) => ({ ...item, virtualMachine: machines.get(item.mac) ?? null, identified: item.ips.map((ip) => hosts?.at(networkId, ip)).find(Boolean) ?? null })) });
    }),
  );

  router.patch(
    "/:id",
    requireAdmin,
    route((req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const row = ctx.devices.update(id, parseWith(DeviceUpdate, req.body));
      ctx.audit.record(req, "device.update", row.sys_name || row.management_ip);
      res.json({ device: ctx.devices.detail(id).device });
    }),
  );

  router.post(
    "/:id/clear-host-key",
    requireAdmin,
    route((req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const row = ctx.devices.byId(id) ?? httpFail("not_found", "Device not found.");
      ctx.devices.setHostKey(id, "");
      ctx.audit.record(req, "device.clear_host_key", row.sys_name || row.management_ip);
      res.json({ ok: true });
    }),
  );

  router.delete(
    "/:id",
    requireAdmin,
    route((req, res) => {
      const row = ctx.devices.delete(parseWith(IdParam, req.params.id));
      ctx.audit.record(req, "device.delete", row.sys_name || row.management_ip);
      res.json({ ok: true });
    }),
  );

  return router;
}

const PartFilter = {
  search: z.string().trim().max(200).optional(),
  networkId: z.coerce.number().int().positive().optional(),
  deviceId: z.coerce.number().int().positive().optional(),
  ...SiteFilter,
  dir: z.enum(["asc", "desc"]).optional(),
};
const InterfaceFilter = {
  ...PartFilter,
  status: z.enum(["up", "down"]).optional(),
  /** Access ports in this VLAN, and trunks that carry it. */
  vlan: z.coerce.number().int().min(1).max(4094).optional(),
  sort: z.enum(INTERFACE_SORTS).optional(),
};
const EndpointFilter = {
  ...PartFilter,
  /** 0: the switch did not say which. */
  vlan: z.coerce.number().int().min(0).max(4095).optional(),
  seenSince: IsoTime.optional(),
  sort: z.enum(ENDPOINT_SORTS).optional(),
};
export const InterfaceQuery = PageQuery.extend(InterfaceFilter).strict();
export const EndpointQuery = PageQuery.extend(EndpointFilter).strict();
export const InterfaceExportQuery = z.object(InterfaceFilter).strict();
export const EndpointExportQuery = z.object(EndpointFilter).strict();

const exportDevice = (row: PartDevice) => ({ name: row.device_name, managementIp: row.device_ip, networkName: row.network_name });
const partDevice = (row: PartDevice) => ({ id: row.device_id, name: row.device_name, managementIp: row.device_ip, networkId: row.network_id, networkName: row.network_name });

/** GET /api/interfaces: interfaces across the inventory, each with its device. */
export function interfaceRoutes(ctx: AppContext): Router {
  const router = Router();
  router.get(
    "/",
    route((req, res) => {
      const query = parseWith(InterfaceQuery, req.query);
      const { items, total } = ctx.devices.interfacePage(query);
      res.json({ items: items.map((row) => ({ device: partDevice(row), ...publicInterface(row) })), total, page: query.page, pageSize: query.pageSize });
    }),
  );

  /** Every interface the list's filters match (#261), in its order. */
  router.get(
    "/export.csv",
    route((req, res) => {
      const { items } = ctx.devices.interfacePage({ ...parseWith(InterfaceExportQuery, req.query), page: 1, pageSize: EXPORT_MAX });
      ctx.audit.record(req, "interface.export", "", `${items.length} rows`);
      sendCsv(res, "nerdpoll-interfaces.csv", inventoryInterfacesTable(items.map((row) => ({ device: exportDevice(row), interface: publicInterface(row) }))));
    }),
  );
  return router;
}

/** GET /api/endpoints: the hosts learned on access ports across the inventory, each with its device. */
export function endpointRoutes(ctx: AppContext): Router {
  const router = Router();
  router.get(
    "/",
    route((req, res) => {
      const query = parseWith(EndpointQuery, req.query);
      const { items, total } = ctx.devices.endpointPage(query);
      const hosts = acceptedHosts(ctx.aiStore);
      const machines = ctx.devices.virtualMachinesByMac(items.map((row) => row.mac));
      res.json({
        items: items.map((row) => ({
          device: partDevice(row),
          interface: row.interface,
          vlan: row.vlan,
          mac: row.mac,
          ips: row.ips,
          identified: row.ips.map((ip) => hosts?.at(row.network_id, ip)).find(Boolean) ?? null,
          virtualMachine: machines.get(row.mac) ?? null,
          firstSeenAt: row.firstSeenAt,
          lastSeenAt: row.lastSeenAt,
        })),
        total,
        page: query.page,
        pageSize: query.pageSize,
      });
    }),
  );
  /** Every endpoint the list's filters match (#261), in its order. */
  router.get(
    "/export.csv",
    route((req, res) => {
      const { items } = ctx.devices.endpointPage({ ...parseWith(EndpointExportQuery, req.query), page: 1, pageSize: EXPORT_MAX });
      ctx.audit.record(req, "endpoint.export", "", `${items.length} rows`);
      sendCsv(res, "nerdpoll-endpoints.csv", inventoryEndpointsTable(items.map((row) => ({ device: exportDevice(row), endpoint: row }))));
    }),
  );
  return router;
}

/** A device's interfaces, as the device page and the exports show them. */
function publicInterface(item: InterfaceRow): ExportInterface {
  return {
    ifIndex: item.if_index,
    name: item.name,
    descr: item.descr,
    alias: item.alias,
    type: item.if_type,
    mtu: item.mtu,
    speedMbps: item.speed_mbps,
    mac: item.mac,
    adminStatus: item.admin_status,
    operStatus: item.oper_status,
    ipv4: JSON.parse(item.ipv4) as { address: string; prefix: number }[],
    ipv6: JSON.parse(item.ipv6 || "[]") as { address: string; prefix: number }[],
    vrf: item.vrf ?? "",
    memberOf: item.member_of ?? "",
    switchport: storedSwitchport(item),
  };
}

export const DeviceTableQuery = z.object({ table: z.enum(DEVICE_TABLES) }).strict();
const TABLE_FILE: Record<(typeof DEVICE_TABLES)[number], string> = {
  interfaces: "interfaces",
  neighbors: "neighbors",
  routingPeers: "routing-peers",
  links: "links",
  vlans: "vlans",
  endpoints: "endpoints",
  components: "hardware",
  redundancy: "redundancy",
  ipsecTunnels: "ipsec-tunnels",
  accessPoints: "access-points",
  virtualMachines: "virtual-machines",
};

/** GET /api/devices/:id's answer, which the MCP server's get_device (#139) gives too. */
export function deviceBody(ctx: AppContext, id: number, admin: boolean) {
  const detail = ctx.devices.detail(id);
  return {
    device: detail.device,
    cloud: detail.cloud,
    // How many NerdGram connections draw the device's network: the page offers to look it up in them (#131).
    nerdgramConnections: ctx.consumers.drawing(detail.device.networkId).length,
    // How many hardware components ENTITY-MIB listed (#132): the page has a Hardware card when any.
    componentCount: ctx.devices.componentCount(id),
    // How many access points it manages (#295), and how many are down: the page has a card when any.
    accessPointCount: ctx.devices.accessPointCounts(id).total,
    accessPointsDown: ctx.devices.accessPointCounts(id).down,
    // How many virtual machines and containers it runs (#308), and how many are off: the page has a card when any.
    virtualMachineCount: ctx.devices.virtualMachineCounts(id).total,
    virtualMachinesDown: ctx.devices.virtualMachineCounts(id).down,
    // Configuration backups (#134): the page has a Configuration card when the network backs them up or any are kept.
    configCount: ctx.configs.count(id),
    configBackups: detail.device.networkId !== null && ctx.networks.byId(detail.device.networkId)?.config_backups === 1,
    // The credentials it last answered to (#264), for an administrator: each opens on Credentials.
    credentials: admin ? ctx.devices.credentialsOf(id) : [],
    ...deviceTables(ctx, id, detail),
    // What a neighbor nobody polls was accepted as (#238).
    neighbors: neighborsWithNames(ctx, detail),
  };
}

function neighborsOf(detail: ReturnType<AppContext["devices"]["detail"]>) {
  return detail.neighbors.map((item) => ({
    protocol: item.protocol,
    source: item.source,
    localInterface: item.local_interface,
    remoteName: item.remote_name,
    remoteInterface: item.remote_interface,
    remotePlatform: item.remote_platform,
    remoteIp: item.remote_ip,
    remoteChassisId: item.remote_chassis_id,
    remoteCapabilities: item.remote_capabilities,
    remoteIpSource: item.remote_ip_source,
    knownDeviceId: item.known_device_id,
    // The access point it is, by its wireless controller (#295).
    accessPoint: item.access_point,
    // The virtual machine it is, and its host (#308).
    virtualMachine: item.virtual_machine,
  }));
}

function neighborsWithNames(ctx: AppContext, detail: ReturnType<AppContext["devices"]["detail"]>) {
  const hosts = acceptedHosts(ctx.aiStore);
  return neighborsOf(detail).map((item) => ({ ...item, identified: (item.knownDeviceId === null && hosts?.at(detail.device.networkId, item.remoteIp)) || null }));
}

/** The tables of a device's page: interfaces, VLANs, neighbors, routing peers, redundancy, IPsec tunnels, spanning tree, and links. */
function deviceTables(ctx: AppContext, id: number, detail: ReturnType<AppContext["devices"]["detail"]>) {
  return {
    interfaces: detail.interfaces.map(publicInterface),
    vlans: detail.vlans.map((item) => ({ id: item.vlan_id, name: item.name })),
    neighbors: neighborsOf(detail),
    routingPeers: detail.routingPeers.map((item) => ({
      protocol: item.protocol,
      source: item.source,
      localInterface: item.local_interface,
      localAddress: item.local_address,
      remoteAddress: item.remote_address,
      remoteId: item.remote_id,
      localId: item.local_id,
      remoteAs: item.remote_as,
      state: item.state,
      up: item.up === 1,
      vrf: item.vrf,
      knownDeviceId: item.known_device_id,
    })),
    redundancy: ctx.devices.redundancy(id),
    ipsecTunnels: tunnelsOf(ctx.db, id),
    spanningTree: ctx.devices.spanningTree(id),
    links: ctx.devices.linksOf(id),
  };
}

// --- NerdGram connections ----------------------------------------------------

export const ConsumerBody = z
  .object({
    name: z.string().trim().min(1).max(80),
    baseUrl: z.string().trim().min(1).max(500),
    token: z.string().trim().min(1).max(500).optional(),
    enabled: z.boolean().default(true),
    autoSync: z.boolean().default(false),
    folder: z
      .string()
      .trim()
      .max(200)
      .regex(/^[A-Za-z0-9 _./-]*$/, "Use letters, digits, spaces, and _ . - / only.")
      .refine((value) => !value.split("/").includes(".."), "The folder cannot contain ..")
      .default("NerdPoll"),
    view: z.enum(["l2", "l3", "layered"]).default("l2"),
    /** One diagram of several networks (#54), sent beside each network's own; null for none. */
    combined: z
      .object({
        name: z.string().trim().min(1).max(80),
        networkIds: z.array(z.number().int().positive()).min(2).max(200),
      })
      .strict()
      .nullable()
      .default(null),
    /** Every network, including ones added later; otherwise networkIds (#117). */
    allNetworks: z.boolean().default(true),
    networkIds: z.array(z.number().int().positive()).max(200).default([]),
    /** NerdGram's layout of each diagram; which groupBy a view takes is checked by the store. */
    groupBy: z.enum(["", "site", "role", "platform", "vrf"]).default(""),
    direction: z.enum(["LR", "TD"]).default("LR"),
    includeDown: z.boolean().default(false),
    /** An http:// address sends the token in clear text, so it must be chosen. */
    allowHttp: z.boolean().default(false),
    /** Where people open NerdGram, when it is not baseUrl (#215). Links only: no token or data is sent there. */
    linkUrl: z.string().trim().max(500).default(""),
    /** NerdGram baselines NerdPoll keeps per diagram, its own only; 0 names none (#126). */
    baselineKeep: z.number().int().min(0).max(100).default(30),
    tagFacts: z.array(z.enum(TAG_FACTS)).max(TAG_FACTS.length).default([...TAG_FACTS]),
    /** Compare the cable maps each diagram links with its neighbors after a sync (#129). */
    cableCheck: z.boolean().default(true),
    /** Cable maps for a diagram that links none: NerdGram workspace paths. */
    cableMaps: z
      .array(
        z
          .string()
          .trim()
          .min(1)
          .max(300)
          .regex(/\.cablemap\.json$/, "Give the path of a cable map, ending in .cablemap.json.")
          .refine((value) => ![...value].some(isControl), "A cable map path cannot contain control characters.")
          .refine((value) => !value.split("/").includes(".."), "A cable map path cannot contain .."),
      )
      .max(20)
      .default([])
      .transform((list) => [...new Set(list)]),

    /** Compare the IP and VLAN plans each diagram links with what is in use after a sync (#130). */
    planCheck: z.boolean().default(true),
    /** IP and VLAN plans for a diagram that links none: NerdGram workspace paths. */
    ipPlans: z
      .array(
        z
          .string()
          .trim()
          .min(1)
          .max(300)
          .regex(/\.ipplan\.json$/, "Give the path of an IP and VLAN plan, ending in .ipplan.json.")
          .refine((value) => ![...value].some(isControl), "An IP plan path cannot contain control characters.")
          .refine((value) => !value.split("/").includes(".."), "An IP plan path cannot contain .."),
      )
      .max(20)
      .default([])
      .transform((list) => [...new Set(list)]),
  })
  .strict();

/** The cabling checks of one device's diagrams, or every one (#129). */
export const CablingQuery = z.object({ deviceId: z.coerce.number().int().positive().optional() }).strict();

export const SyncBody = z.object({ networkId: z.number().int().positive().optional() }).strict();
/** One network's diagram, or the combined one (#118). */
export const PictureQuery = z.object({ format: z.enum(["svg", "png"]).default("svg") }).strict();

/**
 * A picture NerdGram drew is not trusted: opened on its own, it runs in a sandbox with nothing
 * allowed but its own inline styles and data: images, so a script in an SVG never runs.
 */
const PICTURE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox";

export const PreviewQuery = z
  .object({ networkId: z.coerce.number().int().positive().optional(), combined: z.literal("true").optional() })
  .strict()
  .refine((query) => (query.networkId === undefined) !== (query.combined === undefined), { message: "Give networkId or combined=true." });

export function consumerRoutes(ctx: AppContext): Router {
  const router = Router();
  router.use(requireAdmin);

  const input = (body: z.infer<typeof ConsumerBody>) => {
    let baseUrl: string;
    try {
      baseUrl = normalizeBaseUrl(body.baseUrl);
    } catch (error) {
      httpFail("invalid", `baseUrl: ${error instanceof Error ? error.message : "Enter a valid address."}`);
    }
    if (baseUrl.startsWith("http:") && !body.allowHttp) {
      httpFail("invalid", "baseUrl: Use an https:// address, or turn on Allow plain HTTP for this connection.");
    }
    let linkUrl = "";
    try {
      if (body.linkUrl) linkUrl = normalizeBaseUrl(body.linkUrl);
    } catch (error) {
      httpFail("invalid", `linkUrl: ${error instanceof Error && !(error instanceof TypeError) ? error.message : "Enter a valid address."}`);
    }
    return { ...body, baseUrl, linkUrl };
  };

  router.get(
    "/",
    route((_req, res) => {
      res.json({ items: ctx.consumers.list().map((row) => ctx.consumers.toPublic(row)) });
    }),
  );

  // Every diagram the connections have sent, or tried to (#118).
  router.get(
    "/diagrams",
    route((_req, res) => {
      res.json({ items: ctx.consumers.diagrams() });
    }),
  );

  // A diagram as NerdGram draws it, SVG or PNG, fetched with its connection's token (#128).
  router.get(
    "/diagrams/:id/picture",
    route(async (req, res) => {
      const diagramId = parseWith(IdParam, req.params.id);
      const query = parseWith(PictureQuery, req.query);
      const picture = await ctx.consumers.picture(diagramId, query.format);
      res.setHeader("Content-Type", picture.contentType);
      res.setHeader("Content-Security-Policy", PICTURE_CSP);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("Content-Disposition", `inline; filename="${picture.filename.replace(/[^A-Za-z0-9 ._-]/g, "_")}"`);
      res.send(picture.body);
    }),
  );

  router.get(
    "/:id",
    route((req, res) => {
      const row = ctx.consumers.byId(parseWith(IdParam, req.params.id)) ?? httpFail("not_found", "NerdGram connection not found.");
      res.json({ consumer: ctx.consumers.toPublic(row) });
    }),
  );

  // Exactly the network JSON a sync would send, as a file. Nothing is sent (#118).
  router.get(
    "/:id/preview",
    route((req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const query = parseWith(PreviewQuery, req.query);
      const { filename, document } = ctx.consumers.preview(id, query.combined ? { combined: true } : { networkId: query.networkId! });
      sendJsonFile(res, filename, document);
    }),
  );

  router.post(
    "/",
    route((req, res) => {
      const row = ctx.consumers.create(input(parseWith(ConsumerBody, req.body)));
      ctx.audit.record(req, "nerdgram.create", row.name, row.base_url);
      res.status(201).json({ consumer: ctx.consumers.toPublic(row) });
    }),
  );

  router.put(
    "/:id",
    route((req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const body = parseWith(ConsumerBody, req.body);
      const row = ctx.consumers.update(id, input(body));
      ctx.audit.record(req, "nerdgram.update", row.name, body.token ? "token replaced" : "");
      res.json({ consumer: ctx.consumers.toPublic(row) });
    }),
  );

  router.delete(
    "/:id",
    route((req, res) => {
      const row = ctx.consumers.delete(parseWith(IdParam, req.params.id));
      ctx.audit.record(req, "nerdgram.delete", row.name);
      res.json({ ok: true });
    }),
  );

  router.post(
    "/:id/test",
    route(async (req, res) => {
      const id = parseWith(IdParam, req.params.id);
      res.json(await ctx.consumers.test(id));
    }),
  );

  // Check cabling now: each diagram NerdGram holds against its cable maps, from the neighbors stored now (#129).
  router.post(
    "/:id/cabling/check",
    route(async (req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const results = await ctx.consumers.checkCabling(id);
      ctx.audit.record(req, "nerdgram.cabling", ctx.consumers.byId(id)?.name ?? String(id), `${results.filter((r) => r.cabling).length}/${results.length} diagrams checked`);
      res.json({ results, items: ctx.consumers.cablingChecks() });
    }),
  );

  // Check IP plans now: each diagram NerdGram holds against its IP and VLAN plans, from what is stored now (#130).
  router.post(
    "/:id/ipplans/check",
    route(async (req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const results = await ctx.consumers.checkPlans(id);
      ctx.audit.record(req, "nerdgram.ipplans", ctx.consumers.byId(id)?.name ?? String(id), `${results.filter((r) => r.plans).length}/${results.length} diagrams checked`);
      res.json({ results, items: ctx.consumers.planChecks(undefined, true) });
    }),
  );

  router.post(
    "/:id/sync",
    route(async (req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const body = parseWith(SyncBody, req.body ?? {});
      const results = await ctx.consumers.sync(id, body.networkId);
      ctx.audit.record(req, "nerdgram.sync", ctx.consumers.byId(id)?.name ?? String(id), `${results.filter((r) => r.ok).length}/${results.length} diagrams`);
      res.json({ results, consumer: ctx.consumers.toPublic(ctx.consumers.byId(id)!) });
    }),
  );

  return router;
}

/**
 * The last cabling checks (#129), for anyone signed in: counts and findings, with no NerdGram
 * address or token. Mounted ahead of the NerdGram routes, which are for administrators.
 */
export function cablingRoutes(ctx: AppContext): Router {
  const router = Router();
  router.get(
    "/",
    route((req, res) => {
      const query = parseWith(CablingQuery, req.query);
      res.json({ items: ctx.consumers.cablingChecks(query.deviceId) });
    }),
  );
  return router;
}

/**
 * The last IP and VLAN plan checks (#130), for anyone signed in: counts and findings. Only an
 * administrator gets the link to each plan, as it names NerdGram's address. Mounted ahead of the
 * NerdGram routes, which are for administrators.
 */
export function planRoutes(ctx: AppContext): Router {
  const router = Router();
  router.get(
    "/",
    route((req, res) => {
      const query = parseWith(CablingQuery, req.query);
      res.json({ items: ctx.consumers.planChecks(query.deviceId, req.auth!.user.role === "admin") });
    }),
  );
  return router;
}

const CheckKindList = z
  .string()
  .max(400)
  .transform((text) => text.split(",").map((item) => item.trim()).filter(Boolean))
  .pipe(z.array(z.enum(CHECK_KINDS as [CheckKind, ...CheckKind[]])).max(CHECK_KINDS.length));

const CheckFilterQuery = z.object({
  networkId: z.coerce.number().int().positive().optional(),
  ...SiteFilter,
  deviceId: z.coerce.number().int().positive().optional(),
  check: z.enum(["cabling", "ipplan"]).optional(),
  kind: CheckKindList.optional(),
  plan: z.string().max(500).optional(),
  /** Accepted ones (#273): left out (false, as it is without this), only those (true), or both (any). */
  accepted: z.enum(["false", "true", "any"]).optional(),
});
export const CheckExportQuery = CheckFilterQuery.strict();
export const CheckQuery = CheckFilterQuery.extend(PageQuery.shape).strict();

function checkFilter({ kind, ...rest }: z.infer<typeof CheckFilterQuery>): CheckFilter {
  return { ...rest, kinds: kind };
}

/**
 * Every difference from NerdGram's cable maps and IP plans (#257), for anyone signed in. As every NerdGram address,
 * the link to a plan is for administrators.
 */
export function checkRoutes(ctx: AppContext): Router {
  const router = Router();
  router.get(
    "/",
    route((req, res) => {
      const query = parseWith(CheckQuery, req.query);
      const { rows, checks } = checkRows(ctx.db, ctx.consumers, req.auth!.user.role === "admin");
      const accepted = ctx.acceptances.current("check");
      const items = filterChecks(rows, checkFilter(query), accepted);
      // A difference only the plan names is of no device, so of no site.
      const withoutDevice = query.site ? filterChecks(rows, checkFilter({ ...query, site: undefined }), accepted).filter((row) => row.deviceId === null).length : null;
      const start = (query.page - 1) * query.pageSize;
      res.json({ items: items.slice(start, start + query.pageSize), total: items.length, page: query.page, pageSize: query.pageSize, withoutDevice, checks: countAccepted(checks, rows, accepted) });
    }),
  );
  router.get(
    "/export.csv",
    route((req, res) => {
      const items = filterChecks(checkRows(ctx.db, ctx.consumers).rows, checkFilter(parseWith(CheckExportQuery, req.query)), ctx.acceptances.current("check"));
      ctx.audit.record(req, "check.export", "", `${items.length} rows`);
      sendCsv(res, "nerdpoll-checks.csv", checksTable(items));
    }),
  );
  return router;
}

// --- settings, dashboard, audit --------------------------------------------------

export const AuditQuery = PageQuery.extend({ search: z.string().trim().max(100).optional() });
export const AuditExportQuery = z.object({ search: z.string().trim().max(100).optional() }).strict();

export function settingsRoutes(ctx: AppContext): Router {
  const router = Router();
  /** Whether NerdPoll listens for traps and syslog (#309), and what came of them. An address that is no device's is an administrator's to see. */
  const messageStatus = (req: Request) => {
    const status = ctx.messages.status();
    return req.auth!.user.role === "admin" ? status : { ...status, lastUnknown: "" };
  };
  router.get(
    "/",
    route((req, res) => {
      res.json({ settings: ctx.settings.get(), deviceMessages: messageStatus(req) });
    }),
  );
  router.put(
    "/",
    requireAdmin,
    route(async (req, res) => {
      const patch = parseWith(SettingsSchema.partial().strict(), req.body);
      const next = { ...ctx.settings.get(), ...patch };
      if (next.trapPort !== 0 && next.trapPort === next.syslogPort) httpFail("invalid", "syslogPort: Traps and syslog need a port each.");
      if (next.deviceMessages && next.trapPort === 0 && next.syslogPort === 0) httpFail("invalid", "trapPort: Give a port for SNMP traps, for syslog, or for both.");
      const settings = ctx.settings.update(patch);
      ctx.audit.record(req, "settings.update", "", `fields: ${Object.keys(patch).join(", ")}`);
      // A longer warning takes in certificates now, not at the next tick.
      if (patch.cryptoExpiryWarningDays !== undefined) ctx.certificateExpiry.check();
      // Turning the MCP server off (#139) ends its open sessions at once.
      if (patch.mcpEnabled === false) ctx.mcp.closeAll();
      await ctx.messages.sync();
      res.json({ settings, deviceMessages: messageStatus(req) });
    }),
  );
  return router;
}

export function dashboardRoutes(ctx: AppContext): Router {
  const router = Router();
  router.get(
    "/",
    route((req, res) => {
      const recent = ctx.scans.page({ offset: 0, limit: 8 });
      res.json({
        devices: ctx.devices.summary(),
        networks: ctx.networks.list().length,
        scheduled: ctx.networks.list().filter((network) => network.schedule_enabled).length,
        activeScans: ctx.scans.runningCount(),
        recentScans: recent.items.map((row) => ctx.scans.toPublic(row)),
        credentials: ctx.credentials.list().length,
        consumers: ctx.consumers.list().map((row) => ({
          id: row.id,
          name: row.name,
          enabled: row.enabled === 1,
          lastSyncAt: row.last_sync_at,
          lastSyncStatus: row.last_sync_status,
        })),
        // Only what the dashboard shows: never a feed's address.
        feeds: ctx.feeds.list().map((row) => ({
          id: row.id,
          name: row.name,
          enabled: row.enabled === 1,
          lastDeliveryAt: row.last_delivery_at,
          lastDeliveryStatus: row.last_delivery_status,
        })),
        // Only what the dashboard shows: never NetBox's address or token.
        netbox: ctx.netbox.list().map((row) => ({
          id: row.id,
          name: row.name,
          enabled: row.enabled === 1,
          lastSyncAt: row.last_sync_at,
          lastSyncStatus: row.last_sync_status,
        })),
        attention: ctx.attention.overview(req.auth!.user.role === "admin"),
      });
    }),
  );
  return router;
}

export function auditRoutes(ctx: AppContext): Router {
  const router = Router();
  router.use(requireAdmin);
  router.get(
    "/",
    route((req, res) => {
      const query = parseWith(AuditQuery, req.query);
      const { items, total } = ctx.audit.page((query.page - 1) * query.pageSize, query.pageSize, query.search ?? "");
      res.json({
        items: items.map((item) => ({
          id: item.id,
          at: item.at,
          userId: item.user_id,
          username: item.username,
          action: item.action,
          target: item.target,
          detail: item.detail,
          ip: item.ip,
        })),
        total,
        page: query.page,
        pageSize: query.pageSize,
      });
    }),
  );

  /** The audit log, newest first, as CSV (#104). `?search=` filters, as on the page. */
  router.get(
    "/export.csv",
    route((req, res) => {
      const query = parseWith(AuditExportQuery, req.query);
      const { items } = ctx.audit.page(0, EXPORT_MAX, query.search ?? "");
      // Recorded after it is read, so the export does not list itself.
      ctx.audit.record(req, "audit.export", "", `${items.length} rows`);
      sendCsv(res, "nerdpoll-audit.csv", auditTable(items));
    }),
  );
  return router;
}
