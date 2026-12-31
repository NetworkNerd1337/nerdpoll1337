import { isIP } from "node:net";
import { z } from "zod";
import { drawnHosts } from "../ai/names.js";
import type { AppContext } from "../context.js";
import { buildTopology } from "../consumers/topology.js";
import type { NerdgramLink } from "../consumers/store.js";
import { ASSET_KINDS, QUANTUM_STATUSES } from "../crypto/assets.js";
import { assetDetail, cbomIndex, cbomNetworks, findAssets, findPlan, leftOut, policyDetail, policySummaries, type CbomScope } from "../crypto/cbomRoutes.js";
import { PLAN_STEPS, type StepId } from "../crypto/plan.js";
import { cryptoFindings, findingsWithCredentials, FINDING_RULES, SEVERITIES } from "../crypto/findings.js";
import { CHANGE_KINDS, type ChangeKind } from "../devices/changes.js";
import { SITE_TEXT } from "../devices/filter.js";
import { macSearch, type PublicDevice } from "../devices/store.js";
import { HttpError } from "../http.js";
import { deviceBody } from "../routes.js";
import { Accepted, Id, Limit, MAX_ANSWER_CHARS, MAX_ITEMS, Page, slice, tool, ToolError, type ToolCaller, type ToolDefinition } from "./define.js";
import { ROUTE_TOOLS } from "./routeTools.js";

/**
 * The MCP server's tools (#139). The first ones, here, read through the same store calls the REST routes make. The rest,
 * in routeTools.ts, are REST routes called for the same caller. Either way a tool answers what the matching route
 * answers and no more, to those the route would answer, and no tool takes or gives a secret. A NerdGram address is null
 * for anyone but an administrator, as on the routes.
 */

const Since = z
  .string()
  .trim()
  .max(40)
  .refine((value) => value === "24h" || value === "7d" || value === "30d" || (/^\d{4}-\d{2}-\d{2}/.test(value) && !Number.isNaN(Date.parse(value))), "Give since as 24h, 7d, 30d, or an ISO 8601 date or time.");

function sinceIso(value: string, now = Date.now()): string {
  const hours = { "24h": 24, "7d": 168, "30d": 720 }[value];
  return new Date(hours ? now - hours * 3_600_000 : Date.parse(value)).toISOString();
}

/** What an assistant needs of a device in a list; get_device has the rest. */
function deviceSummary(device: PublicDevice) {
  return {
    id: device.id,
    name: device.name,
    managementIp: device.managementIp,
    networkId: device.networkId,
    networkName: device.networkName,
    status: device.status,
    vendor: device.vendor,
    platform: device.platform,
    model: device.model,
    osVersion: device.osVersion,
    serial: device.serial,
    role: device.role,
    site: device.site,
    polledVia: device.polledVia,
    lastSeenAt: device.lastSeenAt,
    staleSince: device.staleSince,
  };
}

function linksFor(ctx: AppContext, caller: ToolCaller): (networkId: number) => NerdgramLink[] {
  return (networkId) => ctx.consumers.diagramLinks(networkId).map((link) => (caller.admin ? link : { ...link, url: null }));
}

function networkOrFail(ctx: AppContext, id: number) {
  const network = ctx.networks.byId(id);
  if (!network) throw new ToolError(`There is no network ${id}. list_networks lists them.`);
  return network;
}

/** The device a name or an address names: its name, host name, or management address, exactly, in any case. */
function deviceIdByName(ctx: AppContext, name: string): number {
  const rows = ctx.db.all<{ id: number }>(
    "SELECT id FROM devices WHERE sys_name = ? COLLATE NOCASE OR hostname = ? COLLATE NOCASE OR management_ip = ? ORDER BY id LIMIT 2",
    [name, name, name],
  );
  if (rows.length === 0) throw new ToolError(`No device is named ${JSON.stringify(name)}. search_devices finds one by part of its name.`);
  if (rows.length > 1) throw new ToolError(`More than one device is named ${JSON.stringify(name)}. Give its id; search_devices lists them.`);
  return rows[0]!.id;
}

/** The networks of devices a CBOM tool covers: one, or every one. */
/** With a site asked for: how many endpoints no one device holds, so no site has them. */
const without = (ctx: AppContext, networkId: number | undefined, site: string | undefined) => (site ? { endpointsWithoutDevice: leftOut(ctx, cbomScope(ctx, networkId, site)) } : {});

function cbomScope(ctx: AppContext, id: number | undefined, site?: string): CbomScope {
  if (id !== undefined && networkOrFail(ctx, id).kind !== "devices") throw new ToolError(`Network ${id} is not a network of devices. A CBOM covers only those.`);
  return { networkIds: id === undefined ? undefined : String(id), site };
}

const Site = z.string().trim().min(1).max(80).optional().describe(SITE_TEXT);

const READ_TOOLS = [
  tool({
    name: "list_networks",
    title: "List networks",
    group: "inventory",
    who: "user",
    description: "Every network NerdPoll polls: terrestrial networks of devices, networks that a controller such as UniFi or Catalyst Center manages, and cloud accounts. Each with its id (for the other tools), kind, site, device count, and its last and next scan.",
    input: z.object({}).strict(),
    run(ctx) {
      const items = ctx.networks.list().map((row) => {
        const network = ctx.networks.toPublic(row);
        return {
          id: network.id,
          name: network.name,
          kind: network.kind,
          site: network.site,
          deviceCount: network.deviceCount,
          lastRun: network.lastRun,
          nextRunAt: network.nextRunAt,
          cryptoScansAllowed: network.cryptoAllowed,
          cryptoLastRunAt: network.cryptoLastRunAt,
        };
      });
      return { items, total: items.length };
    },
  }),
  tool({
    name: "search_devices",
    title: "Search devices",
    group: "inventory",
    who: "user",
    description:
      "Find devices in the inventory. query matches part of a name, address, vendor, platform, OS version, model, role, serial number (of the device or of a hardware part), location, or site; the name, description, MAC, or IP address of one of its interfaces; and an endpoint's MAC or IP address on its access ports. matched says what a device was found by when its summary does not show it. Filters narrow by network, site, status, vendor, platform, OS version, role, staleness, and how new a device is. Answers a summary of each; get_device has the rest.",
    input: z
      .object({
        query: z.string().trim().max(200).optional().describe("Part of a name, address, serial number, and so on."),
        networkId: Id.optional(),
        status: z.enum(["up", "reachable", "unreachable"]).optional().describe("up: SNMP or SSH answered; reachable: only TCP answered; unreachable: nothing did."),
        site: Site,
        vendor: z.string().trim().max(100).optional().describe("The vendor, exactly, such as Cisco. none: not known. The same for platform, osVersion, and role; list_device_filters has the values in use."),
        platform: z.string().trim().max(300).optional(),
        osVersion: z.string().trim().max(300).optional(),
        role: z.string().trim().max(40).optional(),
        stale: z.boolean().optional().describe("true: only devices gone quiet for their network's Stale after days; false: only the others."),
        hostKeyChanged: z.boolean().optional().describe("true: only devices that presented another SSH host key than the one stored, so NerdPoll no longer signs in."),
        newWithinHours: z.number().int().min(1).max(8760).optional().describe("Only devices first found within this many hours, such as 24."),
        limit: Limit,
        page: Page,
      })
      .strict(),
    run(ctx, args) {
      const page = ctx.devices.page({ search: args.query, networkId: args.networkId, status: args.status, site: args.site, vendor: args.vendor, platform: args.platform, osVersion: args.osVersion, role: args.role, stale: args.stale, hostKeyChanged: args.hostKeyChanged, newWithinHours: args.newWithinHours, page: args.page, pageSize: args.limit });
      const matches = ctx.devices.searchMatches(page.items, args.query);
      return { items: page.items.map((item) => ({ ...deviceSummary(item), ...(matches.has(item.id) ? { matched: matches.get(item.id) } : {}) })), total: page.total, returned: page.items.length, page: page.page };
    },
  }),
  tool({
    name: "get_device",
    title: "Get a device",
    group: "inventory",
    who: "user",
    description:
      "One device, everything NerdPoll knows: identity, status, its interfaces with addresses, VLANs, CDP and LLDP neighbors, routing peers, links as diagrams draw them, gateway groups, firewall pairs, and MLAG pairs (redundancy) with who is active, a router's or firewall's IPsec tunnels with their far ends and algorithms, a switch's spanning tree with its root and blocked ports, hardware components, a wireless controller's access points and a hypervisor host's virtual machines (at most 500 of each), and how many endpoints and configuration backups it has. Give its id, or its exact name or management address. get_config_backup has configuration text, masked.",
    input: z
      .object({
        id: Id.optional().describe("The device's id, from search_devices or find_address."),
        name: z.string().trim().min(1).max(200).optional().describe("The device's exact name, host name, or management address."),
      })
      .strict()
      .refine((value) => (value.id === undefined) !== (value.name === undefined), "Give id or name, one of them."),
    run(ctx, args, caller) {
      const id = args.id ?? deviceIdByName(ctx, args.name!);
      if (!ctx.devices.byId(id)) throw new ToolError(`There is no device ${id}.`);
      const body = deviceBody(ctx, id, caller.admin);
      return { ...body, components: body.componentCount > 0 ? ctx.devices.components(id) : [], accessPoints: body.accessPointCount > 0 ? ctx.devices.accessPoints(id).slice(0, 500) : [], virtualMachines: body.virtualMachineCount > 0 ? ctx.devices.virtualMachines(id).slice(0, 500) : [] };
    },
  }),
  tool({
    name: "find_address",
    title: "Find an address",
    group: "inventory",
    who: "user",
    description:
      "Which device, interface, or switch port holds an IP address or a MAC address: a device's management address, an address or MAC on one of its interfaces, an endpoint (a host) learned on an access port, with its VLAN and when it was last seen, or a virtual machine, with the hypervisor host it is on.",
    input: z.object({ address: z.string().trim().min(1).max(64).describe("An IPv4 or IPv6 address, or a MAC in any common form (aa:bb:cc:dd:ee:ff, aa-bb-..., aabb.ccdd.eeff).") }).strict(),
    run(ctx, args) {
      const ip = isIP(args.address) ? args.address.toLowerCase() : "";
      const mac = ip ? "" : macSearch(args.address);
      if (!ip && !mac) throw new ToolError(`${JSON.stringify(args.address)} is not an IP address or a MAC address.`);
      const device = (id: number) => {
        const row = ctx.db.get<{ id: number; sys_name: string; hostname: string; management_ip: string; network_id: number | null; network_name: string | null }>(
          "SELECT d.id, d.sys_name, d.hostname, d.management_ip, d.network_id, n.name AS network_name FROM devices d LEFT JOIN networks n ON n.id = d.network_id WHERE d.id = ?",
          [id],
        );
        return row ? { id: row.id, name: row.sys_name || row.hostname || row.management_ip, managementIp: row.management_ip, networkId: row.network_id, networkName: row.network_name ?? "" } : null;
      };
      const matches: Record<string, unknown>[] = [];
      if (ip) {
        for (const row of ctx.db.all<{ id: number }>("SELECT id FROM devices WHERE management_ip = ? COLLATE NOCASE ORDER BY id", [ip])) {
          matches.push({ kind: "management", device: device(row.id) });
        }
        const needle = `"address":${JSON.stringify(ip)}`;
        const interfaces = ctx.db.all<{ device_id: number; name: string; ipv4: string; ipv6: string }>(
          "SELECT device_id, name, ipv4, ipv6 FROM interfaces WHERE instr(lower(ipv4), ?) > 0 OR instr(lower(ipv6), ?) > 0 ORDER BY device_id, if_index",
          [needle, needle],
        );
        for (const row of interfaces) matches.push({ kind: "interface", device: device(row.device_id), interface: row.name });
        const hosts = ctx.db.all<{ device_id: number; interface: string; vlan: number | null; mac: string; ips: string; last_seen_at: string }>(
          "SELECT device_id, interface, vlan, mac, ips, last_seen_at FROM endpoints WHERE instr(',' || lower(ips) || ',', ?) > 0 ORDER BY last_seen_at DESC",
          [`,${ip},`],
        );
        for (const row of hosts) matches.push({ kind: "endpoint", device: device(row.device_id), interface: row.interface, vlan: row.vlan, mac: row.mac, ips: row.ips ? row.ips.split(",") : [], lastSeenAt: row.last_seen_at });
      } else {
        const interfaces = ctx.db.all<{ device_id: number; name: string }>("SELECT device_id, name FROM interfaces WHERE lower(mac) = ? ORDER BY device_id, if_index", [mac]);
        for (const row of interfaces) matches.push({ kind: "interface", device: device(row.device_id), interface: row.name, mac });
        const hosts = ctx.db.all<{ device_id: number; interface: string; vlan: number | null; mac: string; ips: string; last_seen_at: string }>(
          "SELECT device_id, interface, vlan, mac, ips, last_seen_at FROM endpoints WHERE lower(mac) = ? ORDER BY last_seen_at DESC",
          [mac],
        );
        for (const row of hosts) matches.push({ kind: "endpoint", device: device(row.device_id), interface: row.interface, vlan: row.vlan, mac: row.mac, ips: row.ips ? row.ips.split(",") : [], lastSeenAt: row.last_seen_at });
      }
      const machines = ctx.db.all<{ device_id: number; name: string; vm: string; mac: string; ips: string; network: string; vlan: number }>(
        `SELECT vm.device_id, vm.name AS vm, n.name, n.mac, n.ips, n.network, n.vlan FROM virtual_machine_nics n JOIN virtual_machines vm ON vm.id = n.virtual_machine_id
         WHERE ${ip ? "instr(',' || lower(n.ips) || ',', ?) > 0" : "n.mac = ?"} ORDER BY n.id`,
        [ip ? `,${ip},` : mac],
      );
      for (const row of machines) matches.push({ kind: "virtualMachine", device: device(row.device_id), virtualMachine: row.vm, interface: row.name, network: row.network, vlan: row.vlan, mac: row.mac, ips: row.ips ? row.ips.split(",") : [] });
      return { address: ip || mac, matches: matches.slice(0, MAX_ITEMS), total: matches.length };
    },
  }),
  tool({
    name: "list_changes",
    title: "List changes",
    group: "inventory",
    who: "user",
    description:
      "What scans and checks found had changed, newest first: devices found, gone, unreachable, back, or stale; links gained and lost; interface, address, version, hardware, and configuration changes; crypto endpoints new or gone and certificates changed; and differences from NerdGram's cable maps and IP plans, found and cleared. Narrow by time, network, device (also the device at a link's far end), and kind.",
    input: z
      .object({
        since: Since.optional().describe("24h, 7d, 30d, or an ISO 8601 date or time. Default: everything kept."),
        networkId: Id.optional(),
        site: Site,
        deviceId: Id.optional(),
        kinds: z
          .array(z.enum(CHANGE_KINDS as [ChangeKind, ...ChangeKind[]]))
          .min(1)
          .max(CHANGE_KINDS.length)
          .optional()
          .describe("Only these kinds."),
        limit: Limit,
        page: Page,
      })
      .strict(),
    run(ctx, args) {
      const result = ctx.changes.list({ networkId: args.networkId, site: args.site, deviceId: args.deviceId, kinds: args.kinds, since: args.since ? sinceIso(args.since) : undefined }, (args.page - 1) * args.limit, args.limit);
      return { items: result.items, total: result.total, returned: result.items.length, page: args.page, counts: result.counts, summary: result.summary, ...(result.withoutDevice === null ? {} : { withoutDevice: result.withoutDevice }) };
    },
  }),
  tool({
    name: "get_topology",
    title: "Get the topology",
    group: "inventory",
    who: "user",
    description:
      "The topology document of one network, or of several as one (with the hybrid links between cloud and polled devices): devices, interfaces, links, routing peers, VLANs, hardware, redundancy groups (gateways, firewall and MLAG pairs), spanning tree, access points, and the NerdGram diagrams that draw each network. A link's far end with identified is a host NerdPoll does not poll, named by a person, from an IP plan, or by AI and accepted by a person: by says which. Leave out the parts you do not need to keep the answer small.",
    input: z
      .object({
        networkIds: z.array(Id).min(1).max(20).describe("One network's id, or several."),
        omitStale: z.boolean().default(false).describe("Leave out stale devices."),
        omit: z
          .array(z.enum(["interfaces", "routingPeers", "vlans", "components", "redundancyGroups", "spanningTree", "accessPoints", "virtualMachines"]))
          .max(7)
          .default([])
          .describe("Parts of the document to leave out."),
      })
      .strict(),
    run(ctx, args, caller) {
      const networks = [...new Set(args.networkIds)].map((id) => networkOrFail(ctx, id));
      const topology: Record<string, unknown> = { ...buildTopology(ctx.devices, networks, { omitStale: args.omitStale, nerdgram: linksFor(ctx, caller), identified: drawnHosts(ctx.aiStore) }) };
      for (const part of args.omit) delete topology[part];
      return topology;
    },
  }),
  tool({
    name: "crypto_findings",
    title: "Crypto findings",
    group: "crypto",
    who: "user",
    description:
      "What crypto scans found wrong, worst first: each rule an endpoint, certificate, SSH server, VPN gateway, or device breaks, such as an old TLS version, a weak cipher, an expiring certificate, or no post-quantum key exchange. Narrow by network, device, severity, rule, or text. Also answers the post-quantum readiness counts.",
    input: z
      .object({
        networkId: Id.optional(),
        site: Site,
        deviceId: Id.optional(),
        severity: z.enum(SEVERITIES as [string, ...string[]]).optional(),
        rule: z
          .enum(FINDING_RULES.map((rule) => rule.id) as [string, ...string[]])
          .optional()
          .describe("One rule's id, such as tls-old-version or no-pq-kex."),
        q: z.string().trim().min(1).max(200).optional().describe("Text in the finding, its place, or its device."),
        accepted: Accepted,
        limit: Limit,
        page: Page,
      })
      .strict(),
    run(ctx, args, caller) {
      const { limit, page, ...filter } = args;
      const expiringDays = ctx.settings.get().cryptoExpiryWarningDays;
      const { items, counts, byRule } = cryptoFindings(ctx.db, ctx.crypto, filter as Parameters<typeof cryptoFindings>[2], { expiringDays, acceptances: ctx.acceptances });
      const summary = ctx.crypto.summary(args, Date.now(), expiringDays);
      const shown = slice(items, { limit, page });
      return {
        ...shown,
        items: findingsWithCredentials(ctx.db, shown.items, caller.admin),
        counts,
        byRule,
        ...(summary.withoutDevice === null ? {} : { endpointsWithoutDevice: summary.withoutDevice }),
        postQuantum: { tls: summary.postQuantum, ssh: summary.sshPostQuantum, ike: summary.ikePostQuantum },
        rules: FINDING_RULES.filter((rule) => byRule[rule.id]),
      };
    },
  }),
  tool({
    name: "search_crypto_assets",
    title: "Search crypto assets",
    group: "crypto",
    who: "user",
    description:
      "The cryptographic bill of materials (CBOM): every algorithm, key, certificate, and protocol version crypto scans saw, the broken ones first, each with whether a quantum computer breaks it, its strength, how many places use it, and its ref for get_crypto_asset. Quantum status: weak is broken or too weak today, vulnerable falls to a quantum computer, partly has post-quantum key exchange and classical signatures, safe does not fall to one.",
    input: z
      .object({
        networkId: Id.optional(),
        site: Site,
        kind: z.enum(ASSET_KINDS).optional(),
        quantum: z.enum(QUANTUM_STATUSES).optional(),
        family: z.string().trim().min(1).max(80).optional().describe("An algorithm family from families, such as ECDH or SHA-1."),
        reused: z.boolean().optional().describe("true: only keys and certificates held at more than one address."),
        source: z.enum(["network", "imported", "both"]).optional().describe("network: a crypto scan saw it. imported: a CBOM from another tool, such as a source code scanner, lists it. both: both did."),
        q: z.string().trim().min(1).max(200).optional().describe("Text in the asset's name, type, or family, or in a place it was seen."),
        limit: Limit,
        page: Page,
      })
      .strict(),
    run(ctx, args) {
      const { networkId, site, limit, page, reused, ...filter } = args;
      const { items, ...found } = findAssets(cbomIndex(ctx, cbomScope(ctx, networkId, site)), { ...filter, ...(reused === undefined ? {} : { reused: reused ? "true" : "false" }) });
      return { ...found, ...without(ctx, networkId, site), ...slice(items, { limit, page }) };
    },
  }),
  tool({
    name: "get_crypto_asset",
    title: "Get a crypto asset",
    group: "crypto",
    who: "user",
    description:
      "One CBOM asset by its ref: where it was seen, the devices that depend on it, what it uses and what uses it, its findings, what each policy says of it, and for an algorithm which endpoints would stop working if it were turned off everywhere.",
    input: z.object({ ref: z.string().min(1).max(500).describe("The ref from search_crypto_assets."), networkId: Id.optional(), site: Site }).strict(),
    run(ctx, args) {
      const detail = assetDetail(ctx, cbomIndex(ctx, cbomScope(ctx, args.networkId, args.site)), args.ref);
      if (!detail) throw new ToolError(`No asset has the ref ${JSON.stringify(args.ref)}. search_crypto_assets lists them.`);
      return detail;
    },
  }),
  tool({
    name: "check_crypto_policy",
    title: "Check a crypto policy",
    group: "crypto",
    who: "user",
    description:
      "Whether the cryptography in use is allowed. Without policy: each policy's counts today, in 2031, and in 2036. With policy (nist: NIST's post-quantum transition, cnsa: NSA's CNSA 2.0, own: the administrator's rules): what it does not accept and why, and each endpoint, worst first: fails has nothing the policy allows for something it does, partly passes once turnOff is turned off.",
    input: z
      .object({
        policy: z.enum(["nist", "cnsa", "own"]).optional(),
        at: z.iso.date().optional().describe("The day to judge by, such as 2031-01-01. Default today."),
        state: z.enum(["meets", "partly", "fails", "deprecated"]).optional(),
        networkId: Id.optional(),
        site: Site,
        q: z.string().trim().min(1).max(200).optional().describe("Text in the endpoint's address, device, network, or service, or in what it lacks or must turn off."),
        limit: Limit,
        page: Page,
      })
      .strict()
      .refine((args) => args.policy || (!args.at && !args.state && !args.q), "Give policy with at, state, or q."),
    run(ctx, args) {
      const index = cbomIndex(ctx, cbomScope(ctx, args.networkId, args.site));
      if (!args.policy) return { policies: policySummaries(ctx, index), ...without(ctx, args.networkId, args.site) };
      const { items, ...report } = policyDetail(ctx, index, args.policy, { at: args.at, state: args.state, q: args.q });
      return { ...report, ...slice(items, args) };
    },
  }),
  tool({
    name: "migration_plan",
    title: "Post-quantum migration plan",
    group: "crypto",
    who: "user",
    description:
      "What each endpoint has to do to become quantum-safe, in order and by when (by null: now), from NIST IR 8547 and OMB M-26-15, the most urgent first. exposed: traffic recorded today can be read later while its data must still be secret. platforms groups the work by model and software version, with provenOn, the versions where post-quantum key exchange was seen working.",
    input: z
      .object({
        networkId: Id.optional(),
        site: Site,
        step: z.enum(PLAN_STEPS.map((step) => step.id) as [StepId, ...StepId[]]).optional().describe("Only endpoints with this step to take."),
        only: z.enum(["exposed", "priority", "now", "done"]).optional(),
        q: z.string().trim().min(1).max(200).optional().describe("Text in the address, service, network, or device."),
        limit: Limit,
        page: Page,
      })
      .strict(),
    run(ctx, args) {
      const { networkId, limit, page, ...filter } = args;
      const { items, platforms, ...plan } = findPlan(ctx, cbomNetworks(ctx, cbomScope(ctx, networkId).networkIds), filter);
      return { ...plan, ...without(ctx, networkId, filter.site), platforms: platforms.slice(0, limit), ...slice(items, { limit, page }) };
    },
  }),
  tool({
    name: "list_scans",
    title: "List scans",
    group: "scans",
    who: "user",
    description: "Discovery, controller, and cloud scans, newest first: when each ran, who or what started it, its status, how many devices it found and how many were new, and what changed.",
    input: z
      .object({
        networkId: Id.optional(),
        status: z.enum(["queued", "running", "completed", "failed", "cancelled"]).optional(),
        latest: z.boolean().optional().describe("true: only each network's last finished scan. With status failed: the networks whose last scan failed."),
        limit: Limit,
        page: Page,
      })
      .strict(),
    run(ctx, args) {
      const { items, total } = ctx.scans.page({ networkId: args.networkId, status: args.status, latest: args.latest, offset: (args.page - 1) * args.limit, limit: args.limit });
      return { items: items.map((row) => ctx.scans.toPublic(row)), total, returned: items.length, page: args.page };
    },
  }),
  tool({
    name: "nerdgram_diagrams",
    title: "NerdGram diagrams",
    group: "outputs",
    who: "user",
    description:
      "Where NerdGram draws each network: each diagram's connection, its path in NerdGram (for NerdGram's own tools), and, for an administrator's token, the address that opens it. A network's own diagram comes first, then each combined diagram it is in.",
    input: z.object({ networkId: Id.optional() }).strict(),
    run(ctx, args, caller) {
      const networks = args.networkId ? [networkOrFail(ctx, args.networkId)] : ctx.networks.list();
      const links = linksFor(ctx, caller);
      const items = networks.map((network) => ({ networkId: network.id, networkName: network.name, diagrams: links(network.id) }));
      return { items, total: items.length };
    },
  }),
];

export const TOOLS: ToolDefinition[] = [...(READ_TOOLS as unknown as ToolDefinition[]), ...ROUTE_TOOLS];

/** Why a caller may not use a tool, or null when they may. */
function refusal(item: ToolDefinition, caller: ToolCaller): string | null {
  if (caller.groups && !caller.groups.includes(item.group)) return `${item.name} is in the group ${item.group}, which this session did not ask for.`;
  if (item.effect?.changes && !caller.changes) return `${item.name} changes something, and changes over MCP are off. An administrator allows them in Settings & outputs.`;
  if (item.who === "admin" && !caller.admin) return `${item.name} needs an administrator, or an API token with the admin role.`;
  if (item.who === "operator" && !caller.operator) return `${item.name} needs an operator or an administrator, or an API token with the admin role.`;
  if (item.who === "scan" && !caller.scan) return `${item.name} needs an administrator, or an API token with the scan or admin role.`;
  return null;
}

/** Every tool, whoever may use it: what Settings & outputs and docs/mcp.md show. */
export function allTools() {
  return TOOLS.map((item) => ({ name: item.name, title: item.title, group: item.group, who: item.who, changes: item.effect?.changes === true, destructive: item.effect?.destructive === true, description: item.description }));
}

/** tools/list: the tools this caller may use, each with a JSON Schema for its arguments and what it does. */
export function toolList(caller: ToolCaller) {
  return TOOLS.filter((item) => refusal(item, caller) === null).map((item) => {
    const schema = z.toJSONSchema(item.input, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
    delete schema.$schema;
    const effect = item.effect ?? {};
    return {
      name: item.name,
      title: item.title,
      description: item.description,
      inputSchema: { type: "object", ...schema },
      annotations: {
        title: item.title,
        readOnlyHint: !effect.changes,
        destructiveHint: effect.destructive === true,
        idempotentHint: !effect.changes || effect.repeatable === true,
        openWorldHint: effect.reachesOut === true,
      },
    };
  });
}

export type ToolOutcome =
  | { kind: "unknown" }
  | { kind: "invalid"; issues: { path: string; message: string }[] }
  /** ran: the tool did its work, or tried; false when the caller may not use it. */
  | { kind: "result"; tool: ToolDefinition; ran: boolean; result: { content: { type: "text"; text: string }[]; structuredContent?: Record<string, unknown>; isError: boolean } };

/** tools/call. An unknown tool and bad arguments are protocol errors; a refusal or a tool's own failure is a result with isError. */
export async function callTool(ctx: AppContext, name: unknown, args: unknown, caller: ToolCaller): Promise<ToolOutcome> {
  const found = TOOLS.find((item) => item.name === name);
  if (!found) return { kind: "unknown" };
  const refused = refusal(found, caller);
  if (refused) return { kind: "result", tool: found, ran: false, result: failure(refused) };
  const parsed = found.input.safeParse(args ?? {});
  if (!parsed.success) {
    return { kind: "invalid", issues: parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })) };
  }
  let data: Record<string, unknown>;
  try {
    data = await found.run(ctx, parsed.data, caller);
  } catch (error) {
    if (error instanceof ToolError || error instanceof HttpError) return { kind: "result", tool: found, ran: true, result: failure(error.message) };
    throw error;
  }
  const text = JSON.stringify(data);
  if (text.length > MAX_ANSWER_CHARS) {
    // A change was made all the same: say so, or an assistant would make it again.
    const done = found.effect?.changes ? "It was done, but the answer" : "The answer";
    const less = found.effect?.changes ? "Read the result with another tool." : "Ask for less: a smaller limit, one network, a filter, or, for get_topology, omit parts.";
    return { kind: "result", tool: found, ran: true, result: { ...failure(`${done} is ${Math.ceil(text.length / 1000)} KB, over the ${MAX_ANSWER_CHARS / 1000} KB a tool answers with. ${less}`), isError: !found.effect?.changes } };
  }
  return { kind: "result", tool: found, ran: true, result: { content: [{ type: "text", text }], structuredContent: data, isError: false } };
}

function failure(message: string): { content: { type: "text"; text: string }[]; isError: boolean } {
  return { content: [{ type: "text", text: message }], isError: true };
}
