/**
 * One NetBox sync (#75): what NerdPoll knows, from a topology document (#72),
 * made into NetBox objects through ./netbox.ts. With dryRun nothing is
 * written: every write is recorded instead, and an object a dry run would
 * create gets a made-up negative id so the rest of the plan can refer to it.
 *
 * Ownership. Every object NerdPoll creates carries the tag `nerdpoll`; a
 * device also carries the custom field `nerdpoll_device_id`. NerdPoll changes
 * only tagged objects, and keeps in step only the fields it maps. An object
 * someone else made is used where it fits (a site, a manufacturer, a VLAN)
 * and never changed; where it is in the way (a device or interface of the
 * same name) it is a conflict, left alone, and reported.
 *
 * Nothing is deleted, with one exception: a NetBox device NerdPoll created
 * whose device a network's Remove after timer removed, when the connection's
 * Delete removed devices is on.
 *
 * Mapping, table by table, is in docs/integrations.md#netbox.
 */
import { isCloudProvider } from "../cloud/model.js";
import type { Topology, TopologyDevice, TopologyInterface } from "./topology.js";
import {
  CUSTOM_FIELD,
  NetboxError,
  TAG,
  type NetboxApi,
  type NbCable,
  type NbDevice,
  type NbInterface,
  type NbInventoryItem,
  type NbIp,
  type NbRef,
  type NbVlan,
} from "./netbox.js";

export type ObjectKind =
  | "tag"
  | "custom field"
  | "site"
  | "manufacturer"
  | "device type"
  | "device role"
  | "platform"
  | "device"
  | "interface"
  | "IP address"
  | "VLAN"
  | "cable"
  | "inventory item";

export type SyncAction = "create" | "change" | "conflict" | "delete" | "leave" | "error";

export type SyncCounts = { created: number; changed: number; unchanged: number; conflicts: number; deleted: number; left: number; errors: number };

/** One thing a sync did, or a dry run would do. Objects left unchanged have no line. */
export type SyncLine = { action: SyncAction; object: ObjectKind; name: string; detail: string };

export type SyncReport = {
  dryRun: boolean;
  /** ok: every write worked. partial: some failed. failed: the sync could not run. */
  status: "ok" | "partial" | "failed";
  message: string;
  /** NetBox's version; '' when it could not be read. */
  version: string;
  counts: SyncCounts;
  lines: SyncLine[];
  /** Lines past the limit, not listed. */
  moreLines: number;
};

export type SyncOptions = {
  dryRun: boolean;
  deleteRemoved: boolean;
  /** A device NerdPoll leaves alone: stale, in a network that leaves stale devices out of outputs. */
  leaveAlone: (device: TopologyDevice) => boolean;
  networkName: (networkId: number | null) => string;
  networkSite: (networkId: number | null) => string;
  /** Whether NerdPoll still has the device. */
  exists: (deviceId: number) => boolean;
  /** Whether a network's Remove after timer removed it. */
  agedOut: (deviceId: number) => boolean;
};

/** Lines a report lists; the rest are counted in moreLines. */
export const LINES_LISTED = 500;

const emptyCounts = (): SyncCounts => ({ created: 0, changed: 0, unchanged: 0, conflicts: 0, deleted: 0, left: 0, errors: 0 });

/** NetBox's slug: letters, digits, hyphens, underscores; at most 100. */
export function slugify(text: string): string {
  const slug = text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9_]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100)
    .replace(/-+$/, "");
  return slug || "unnamed";
}

/** NetBox names are at most 64 characters. */
const clip = (text: string, max = 64) => (text.length > max ? text.slice(0, max) : text);

/** The interface type NetBox gets when NerdPoll creates an interface. */
export function interfaceType(item: TopologyInterface, bundles: Set<string>): string {
  if (bundles.has(item.name) || /^(port-?channel|po\d|bond\d|ae\d|lag)/i.test(item.name)) return "lag";
  if (/^(vlan|vl\d|loopback|lo\d|tunnel|tu\d|null|bvi|irb|svi|nve|vxlan)/i.test(item.name)) return "virtual";
  switch (item.speedMbps) {
    case 10:
      return "10base-t";
    case 100:
      return "100base-tx";
    case 1000:
      return "1000base-t";
    case 2500:
      return "2.5gbase-t";
    case 10000:
      return "10gbase-x-sfpp";
    case 25000:
      return "25gbase-x-sfp28";
    case 40000:
      return "40gbase-x-qsfpp";
    case 100000:
      return "100gbase-x-qsfp28";
    default:
      return "other";
  }
}

const refId = (value: NbRef | number | null | undefined): number | null => (value === null || value === undefined ? null : typeof value === "number" ? value : value.id);
const hasTag = (object: { tags?: { slug: string }[] }) => (object.tags ?? []).some((tag) => tag.slug === TAG.slug);
const sameIds = (a: number[], b: number[]) => a.length === b.length && [...a].sort((x, y) => x - y).every((id, index) => id === [...b].sort((x, y) => x - y)[index]);
const hostOf = (address: string) => address.split("/")[0]!.toLowerCase();

type Ref = { id: number; name: string };

class Plan {
  readonly counts = emptyCounts();
  readonly lines: SyncLine[] = [];
  /** VLANs found or made in this sync, by site and VLAN ID, so leaves at one site share one VLAN (in a dry run too). */
  readonly vlans = new Map<string, number>();
  moreLines = 0;
  #fake = -1;
  /** Objects this sync created: a follow-up change to one (a primary IP, a LAG) is part of creating it, not a change. */
  readonly #made = new Set<string>();

  constructor(
    readonly api: NetboxApi,
    readonly dryRun: boolean,
  ) {}

  line(action: SyncAction, object: ObjectKind, name: string, detail = ""): void {
    const key = ({ create: "created", change: "changed", conflict: "conflicts", delete: "deleted", leave: "left", error: "errors" } as const)[action];
    this.counts[key] += 1;
    if (this.lines.length < LINES_LISTED) this.lines.push({ action, object, name, detail });
    else this.moreLines += 1;
  }

  unchanged(): void {
    this.counts.unchanged += 1;
  }

  /** Create an object, or in a dry run record it. Returns its id, or null when NetBox refused it. */
  async create<T extends { id: number }>(object: ObjectKind, path: string, name: string, body: Record<string, unknown>, detail = ""): Promise<T | null> {
    if (this.dryRun) {
      this.line("create", object, name, detail);
      return { id: this.#fake--, ...body } as unknown as T;
    }
    try {
      const created = await this.api.create<T>(path, { ...body, tags: [{ slug: TAG.slug }] });
      this.#made.add(`${path}${created.id}`);
      this.line("create", object, name, detail);
      return created;
    } catch (error) {
      if (error instanceof NetboxError && error.fatal) throw error;
      this.line("error", object, name, `Not created: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }

  /** Change the fields that differ, or in a dry run record them. */
  async change(object: ObjectKind, path: string, id: number, name: string, patch: Record<string, unknown>, detail: string): Promise<boolean> {
    if (Object.keys(patch).length === 0) {
      this.unchanged();
      return true;
    }
    const made = id < 0 || this.#made.has(`${path}${id}`);
    if (this.dryRun || id < 0) {
      if (!made) this.line("change", object, name, detail);
      return true;
    }
    try {
      await this.api.patch(path, id, patch);
      if (!made) this.line("change", object, name, detail);
      return true;
    } catch (error) {
      if (error instanceof NetboxError && error.fatal) throw error;
      this.line("error", object, name, `Not changed: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }

  async remove(object: ObjectKind, path: string, id: number, name: string, detail: string): Promise<void> {
    if (this.dryRun) {
      this.line("delete", object, name, detail);
      return;
    }
    try {
      await this.api.remove(path, id);
      this.line("delete", object, name, detail);
    } catch (error) {
      if (error instanceof NetboxError && error.fatal) throw error;
      this.line("error", object, name, `Not deleted: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/** Sites, manufacturers, device types, roles, platforms: found by slug, made when missing, never changed. */
class Refs {
  readonly #cache = new Map<string, Ref | null>();

  constructor(private readonly plan: Plan) {}

  /**
   * `query` narrows the lookup (a device type is unique per manufacturer);
   * `accept` picks among matches (a platform of another manufacturer would not fit).
   */
  async get(
    object: ObjectKind,
    path: string,
    name: string,
    slug: string,
    extra: Record<string, unknown> = {},
    query: Record<string, string> = {},
    accept: (found: Record<string, unknown>) => boolean = () => true,
  ): Promise<Ref | null> {
    const key = `${path}|${slug}|${JSON.stringify(query)}`;
    if (this.#cache.has(key)) return this.#cache.get(key)!;
    // A query on an object a dry run has not made yet (a negative id) finds nothing.
    const lookup = Object.values(query).some((value) => value.startsWith("-"))
      ? []
      : await this.plan.api.list<Record<string, unknown> & { id: number; name?: string; model?: string }>(path, { slug, ...query });
    const found = lookup.find((item) => accept(item));
    const ref = found
      ? (this.plan.unchanged(), { id: found.id, name: found.name ?? found.model ?? name })
      : await this.plan.create<{ id: number }>(object, path, name, { name, slug, ...extra }).then((made) => (made ? { id: made.id, name } : null));
    this.#cache.set(key, ref);
    return ref;
  }
}

type Owned = { nb: NbDevice; device: TopologyDevice; site: number };

/**
 * Sync `topology` into NetBox. Never throws: a sync that cannot run (NetBox
 * out of reach, a bad token, a version too old) is a failed report.
 */
export async function syncNetbox(api: NetboxApi, topology: Topology, options: SyncOptions): Promise<SyncReport> {
  const plan = new Plan(api, options.dryRun);
  let version = "";
  try {
    version = await api.version();
    await run(plan, topology, options);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { dryRun: options.dryRun, status: "failed", message, version, counts: plan.counts, lines: plan.lines, moreLines: plan.moreLines };
  }
  const { counts } = plan;
  const status = counts.errors > 0 ? "partial" : "ok";
  return { dryRun: options.dryRun, status, message: summary(counts, options.dryRun), version, counts, lines: plan.lines, moreLines: plan.moreLines };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function summary(counts: SyncCounts, dryRun: boolean): string {
  const parts = dryRun
    ? [`Would create ${counts.created}`, `change ${counts.changed}`, ...(counts.deleted ? [`delete ${counts.deleted}`] : []), `and leave ${counts.unchanged} as they are`]
    : [`Created ${counts.created}`, `changed ${counts.changed}`, ...(counts.deleted ? [`deleted ${counts.deleted}`] : []), `${counts.unchanged} unchanged`];
  const notes = [
    ...(counts.conflicts ? [`${plural(counts.conflicts, "conflict")} left alone`] : []),
    ...(counts.left ? [`${counts.left} left in NetBox`] : []),
    ...(counts.errors ? [`${counts.errors} refused by NetBox`] : []),
  ];
  return `${parts.join(", ")}.${notes.length ? ` ${notes.join("; ")}.` : ""}`;
}

async function run(plan: Plan, topology: Topology, options: SyncOptions): Promise<void> {
  const { api } = plan;
  const tagged = await ensureTagAndField(plan);
  const refs = new Refs(plan);

  // Every device NerdPoll made, by NerdPoll's device id. Before the tag exists there are none (and NetBox refuses a filter on a tag it does not have).
  const ours = new Map<number, NbDevice>();
  for (const nb of tagged ? await api.list<NbDevice>("/api/dcim/devices/", { tag: TAG.slug }) : []) {
    const id = Number(nb.custom_fields?.[CUSTOM_FIELD.name]);
    if (Number.isInteger(id) && id > 0) ours.set(id, nb);
  }

  // Devices: the ones NerdPoll polls or a controller manages (not cloud resources), not left alone.
  const owned = new Map<number, Owned>();
  for (const device of topology.devices) {
    if (isCloudProvider(device.polledVia)) continue;
    if (options.leaveAlone(device)) continue;
    const done = await syncDevice(plan, refs, device, ours.get(device.id), options);
    if (done) owned.set(device.id, done);
  }

  // VLANs, interfaces, and addresses, device by device.
  const interfaces = new Map<number, Map<string, NbInterface>>();
  for (const [deviceId, item] of owned) {
    const vlans = await syncVlans(plan, item, topology);
    const named = await syncInterfaces(plan, item, topology, vlans);
    interfaces.set(deviceId, named);
    await syncAddresses(plan, item, topology, named);
    await syncInventory(plan, refs, item, topology, options);
  }

  await syncCables(plan, topology, owned, interfaces);
  await removedDevices(plan, ours, options);
}

/** Make the tag and the custom field when missing. Returns whether the tag was there already. */
async function ensureTagAndField(plan: Plan): Promise<boolean> {
  const { api } = plan;
  const tag = (await api.list<{ id: number }>("/api/extras/tags/", { slug: TAG.slug }))[0];
  if (tag) plan.unchanged();
  else if (plan.dryRun) plan.line("create", "tag", TAG.name, "Marks every object NerdPoll creates.");
  else {
    await api.create("/api/extras/tags/", { name: TAG.name, slug: TAG.slug, color: TAG.color, description: TAG.description });
    plan.line("create", "tag", TAG.name, "Marks every object NerdPoll creates.");
  }
  const field = (await api.list<{ id: number; type?: { value?: string } | string }>("/api/extras/custom-fields/", { name: CUSTOM_FIELD.name }))[0];
  if (field) {
    plan.unchanged();
  } else if (plan.dryRun) {
    plan.line("create", "custom field", CUSTOM_FIELD.name, "Holds NerdPoll's device ID on each device it creates.");
  } else {
    // No default: in NetBox 4.7 a new field with a default waits for a background job before it can be used.
    await api.create("/api/extras/custom-fields/", {
      name: CUSTOM_FIELD.name,
      label: CUSTOM_FIELD.label,
      description: CUSTOM_FIELD.description,
      type: "integer",
      object_types: ["dcim.device"],
      required: false,
    });
    plan.line("create", "custom field", CUSTOM_FIELD.name, "Holds NerdPoll's device ID on each device it creates.");
  }
  return tag !== undefined;
}

async function syncDevice(plan: Plan, refs: Refs, device: TopologyDevice, existing: NbDevice | undefined, options: SyncOptions): Promise<Owned | null> {
  const { api } = plan;
  const name = clip(device.name);
  const siteName = clip(device.site || options.networkSite(device.networkId) || options.networkName(device.networkId) || "NerdPoll", 100);
  const site = await refs.get("site", "/api/dcim/sites/", siteName, slugify(siteName), { status: "active" });
  const vendor = clip(device.vendor || "Unknown", 100);
  const manufacturer = await refs.get("manufacturer", "/api/dcim/manufacturers/", vendor, slugify(vendor));
  const model = clip(device.model || device.platform || "Unknown", 100);
  // A device type's slug is unique per manufacturer.
  const type = manufacturer
    ? await refs.get("device type", "/api/dcim/device-types/", model, slugify(`${vendor}-${model}`), { manufacturer: manufacturer.id, model }, { manufacturer_id: String(manufacturer.id) })
    : null;
  const roleName = clip(device.role || "Network device", 64);
  const role = await refs.get("device role", "/api/dcim/device-roles/", roleName, slugify(roleName), { color: "9e9e9e" });
  // A platform is made without a manufacturer, so one name serves every vendor; one tied to another manufacturer would not fit the device.
  const platformName = clip(device.platform, 100);
  const platform = platformName
    ? await refs.get("platform", "/api/dcim/platforms/", platformName, slugify(platformName), {}, {}, (found) => {
        const owner = refId(found.manufacturer as NbRef | null | undefined);
        return owner === null || owner === manufacturer?.id;
      })
    : null;
  if (!site || !type || !role || (platformName && !platform)) {
    plan.line("error", "device", name, "Not synced: NetBox refused its site, manufacturer, device type, role, or platform.");
    return null;
  }
  if (existing) {
    // Fields NerdPoll keeps in step. Site and role change only when NerdPoll has its own value.
    const patch: Record<string, unknown> = {};
    const changed: string[] = [];
    const set = (field: string, value: unknown, label: string) => {
      patch[field] = value;
      changed.push(label);
    };
    if (existing.name !== name) set("name", name, "name");
    if ((existing.serial ?? "") !== clip(device.serial, 50)) set("serial", clip(device.serial, 50), "serial");
    if (refId(existing.device_type) !== type.id) set("device_type", type.id, "device type");
    if (platform && refId(existing.platform) !== platform.id) set("platform", platform.id, "platform");
    if ((device.site || options.networkSite(device.networkId)) && refId(existing.site) !== site.id) set("site", site.id, "site");
    if (device.role && refId(existing.role) !== role.id) set("role", role.id, "role");
    await plan.change("device", "/api/dcim/devices/", existing.id, name, patch, changed.join(", "));
    return { nb: { ...existing, ...patch } as NbDevice, device, site: refId(patch.site as number | undefined) ?? refId(existing.site) ?? site.id };
  }

  // A device of the same name at the site that NerdPoll did not make is in the way.
  if (site.id > 0) {
    const clash = (await api.list<NbDevice>("/api/dcim/devices/", { name__ie: name, site_id: String(site.id) }))[0];
    if (clash) {
      plan.line("conflict", "device", name, `NetBox already has a device named ${name} at ${site.name} that NerdPoll did not create. Left alone.`);
      return null;
    }
  }
  const body: Record<string, unknown> = {
    name,
    device_type: type.id,
    role: role.id,
    site: site.id,
    status: "active",
    custom_fields: { [CUSTOM_FIELD.name]: device.id },
    ...(platform ? { platform: platform.id } : {}),
    ...(device.serial ? { serial: clip(device.serial, 50) } : {}),
  };
  const made = await plan.create<NbDevice>("device", "/api/dcim/devices/", name, body, `${vendor} ${model} at ${site.name}`);
  return made ? { nb: { ...made, primary_ip4: null, primary_ip6: null }, device, site: site.id } : null;
}

/** The device's VLANs at its site: found by site and VLAN ID, made when missing. Returns VLAN ID to NetBox id. */
async function syncVlans(plan: Plan, item: Owned, topology: Topology): Promise<Map<number, number>> {
  const result = new Map<number, number>();
  for (const vlan of topology.vlans.filter((row) => row.deviceId === item.device.id)) {
    if (result.has(vlan.id)) continue;
    const name = clip(vlan.name || `VLAN ${vlan.id}`);
    const key = `${item.site}:${vlan.id}`;
    const known = plan.vlans.get(key);
    if (known !== undefined) {
      result.set(vlan.id, known);
      continue;
    }
    const found = item.site > 0 ? (await plan.api.list<NbVlan>("/api/ipam/vlans/", { site_id: String(item.site), vid: String(vlan.id) }))[0] : undefined;
    if (found) {
      result.set(vlan.id, found.id);
      plan.vlans.set(key, found.id);
      if (hasTag(found) && found.name !== name) await plan.change("VLAN", "/api/ipam/vlans/", found.id, `${vlan.id} ${name}`, { name }, "name");
      else plan.unchanged();
      continue;
    }
    const made = await plan.create<NbVlan>("VLAN", "/api/ipam/vlans/", `${vlan.id} ${name}`, { vid: vlan.id, name, site: item.site, status: "active" });
    if (made) {
      result.set(vlan.id, made.id);
      plan.vlans.set(key, made.id);
    }
  }
  return result;
}

/** The device's interfaces, port-channels first. Returns the interfaces NerdPoll owns, by name. */
async function syncInterfaces(plan: Plan, item: Owned, topology: Topology, vlans: Map<number, number>): Promise<Map<string, NbInterface>> {
  const owned = new Map<string, NbInterface>();
  const deviceName = item.nb.name ?? item.device.name;
  const existing = new Map<string, NbInterface>();
  if (item.nb.id > 0) for (const nb of await plan.api.list<NbInterface>("/api/dcim/interfaces/", { device_id: String(item.nb.id) })) existing.set(nb.name, nb);
  const mine = topology.interfaces.filter((row) => row.deviceId === item.device.id);
  const bundles = new Set(mine.map((row) => row.memberOf).filter(Boolean));
  const ordered = [...mine].sort((a, b) => Number(interfaceType(b, bundles) === "lag") - Number(interfaceType(a, bundles) === "lag"));

  for (const row of ordered) {
    const name = clip(row.name);
    const label = `${deviceName} ${name}`;
    const type = interfaceType(row, bundles);
    const lag = row.memberOf ? (owned.get(clip(row.memberOf))?.id ?? null) : null;
    const port = row.switchport;
    const desired: Record<string, unknown> = {
      enabled: row.adminStatus !== "down",
      description: clip(row.description, 200),
      lag,
      mode: port === null ? null : port.mode === "access" ? "access" : port.trunkVlans === null ? "tagged-all" : "tagged",
      untagged_vlan: port === null ? null : ((port.mode === "access" ? vlans.get(port.accessVlan ?? -1) : vlans.get(port.nativeVlan ?? -1)) ?? null),
      tagged_vlans: port?.mode === "trunk" && port.trunkVlans ? port.trunkVlans.map((vid) => vlans.get(vid)).filter((id): id is number => id !== undefined) : [],
    };
    // NetBox takes a mode only on an interface that can carry VLANs.
    if (type === "virtual" && desired.mode === null) delete desired.mode;

    const found = existing.get(name);
    if (found && !hasTag(found)) {
      plan.line("conflict", "interface", label, "This interface was not created by NerdPoll. Left alone, with no addresses or cables from NerdPoll.");
      continue;
    }
    if (found) {
      const patch: Record<string, unknown> = {};
      const changed: string[] = [];
      const set = (field: string, value: unknown, what: string) => {
        patch[field] = value;
        changed.push(what);
      };
      if (found.enabled !== desired.enabled) set("enabled", desired.enabled, desired.enabled ? "enabled" : "disabled");
      if ((found.description ?? "") !== desired.description) set("description", desired.description, "description");
      if (refId(found.lag) !== desired.lag) set("lag", desired.lag, "port-channel");
      const foundMode = (found.mode && typeof found.mode === "object" ? found.mode.value : found.mode) || null;
      if ("mode" in desired && foundMode !== desired.mode) set("mode", desired.mode ?? "", "VLAN mode");
      if (refId(found.untagged_vlan) !== desired.untagged_vlan) set("untagged_vlan", desired.untagged_vlan, "untagged VLAN");
      if (!sameIds((found.tagged_vlans ?? []).map((vlan) => refId(vlan)!), desired.tagged_vlans as number[])) set("tagged_vlans", desired.tagged_vlans, "tagged VLANs");
      await plan.change("interface", "/api/dcim/interfaces/", found.id, label, patch, changed.join(", "));
      owned.set(name, { ...found, ...patch } as NbInterface);
      continue;
    }
    const body: Record<string, unknown> = { device: item.nb.id, name, type, ...desired };
    if (body.mode === null) delete body.mode;
    const made = await plan.create<NbInterface>("interface", "/api/dcim/interfaces/", label, body, type);
    if (made) owned.set(name, { ...made, name, type: { value: type }, cable: null });
  }
  return owned;
}

/** A link-local IPv6 address is on every interface and means nothing outside it: not sent. */
const isLinkLocal = (address: string) => /^fe[89ab][0-9a-f]:/i.test(address);

/**
 * Each address on an interface NerdPoll owns, and the management address as
 * the device's primary IP. NetBox keeps one global table of addresses
 * (ENFORCE_GLOBAL_UNIQUE, on by default), so each address is looked up
 * first: one already on this interface is kept; one somewhere else, or on no
 * interface, is someone else's and left alone.
 */
async function syncAddresses(plan: Plan, item: Owned, topology: Topology, interfaces: Map<string, NbInterface>): Promise<void> {
  const deviceName = item.nb.name ?? item.device.name;
  const candidates: { host: string; ip: NbIp }[] = [];
  for (const row of topology.interfaces.filter((entry) => entry.deviceId === item.device.id)) {
    const nb = interfaces.get(clip(row.name));
    if (!nb) continue;
    for (const entry of [...row.ipv4, ...row.ipv6]) {
      if (isLinkLocal(entry.address)) continue;
      const address = `${entry.address}/${entry.prefix}`;
      const label = `${address} on ${deviceName} ${nb.name}`;
      const found = nb.id > 0 ? (await plan.api.list<NbIp>("/api/ipam/ip-addresses/", { address })).filter((ip) => !ip.vrf) : [];
      const here = found.find((ip) => ip.assigned_object_type === "dcim.interface" && ip.assigned_object_id === nb.id);
      if (here) {
        plan.unchanged();
        candidates.push({ host: hostOf(here.address), ip: here });
        continue;
      }
      if (found.length > 0) {
        plan.line("conflict", "IP address", label, "NetBox already has this address on another interface, or on none. Left alone.");
        continue;
      }
      const made = await plan.create<NbIp>("IP address", "/api/ipam/ip-addresses/", label, {
        address,
        assigned_object_type: "dcim.interface",
        assigned_object_id: nb.id,
        status: "active",
      });
      if (made) candidates.push({ host: entry.address.toLowerCase(), ip: { ...made, address } });
    }
  }
  // The primary IP must be an address on one of the device's own interfaces.
  const management = item.device.managementIp.toLowerCase();
  const primary = management ? candidates.find((candidate) => candidate.host === management) : undefined;
  if (!primary) return;
  const field = management.includes(":") ? "primary_ip6" : "primary_ip4";
  if (refId(item.nb[field]) === primary.ip.id) {
    plan.unchanged();
    return;
  }
  await plan.change("device", "/api/dcim/devices/", item.nb.id, deviceName, { [field]: primary.ip.id }, `primary IP ${item.device.managementIp}`);
}

/** Cables from CDP and LLDP only, never from an inferred link, between two interfaces NerdPoll owns. */
async function syncCables(plan: Plan, topology: Topology, owned: Map<number, Owned>, interfaces: Map<number, Map<string, NbInterface>>): Promise<void> {
  const seen = new Set<string>();
  for (const link of topology.links) {
    if ((link.kind !== "lldp" && link.kind !== "cdp") || link.inferred || link.b.deviceId === null) continue;
    const a = owned.get(link.a.deviceId);
    const b = owned.get(link.b.deviceId);
    if (!a || !b) continue;
    const pairs = link.members.length > 0 ? link.members : [{ a: link.a.interface, b: link.b.interface }];
    for (const pair of pairs) {
      const ia = interfaces.get(link.a.deviceId)?.get(clip(pair.a));
      const ib = interfaces.get(link.b.deviceId)?.get(clip(pair.b));
      if (!ia || !ib) continue;
      const key = [ia.id, ib.id].sort((x, y) => x - y).join("-");
      if (seen.has(key)) continue;
      seen.add(key);
      const label = `${a.nb.name ?? a.device.name} ${ia.name} – ${b.nb.name ?? b.device.name} ${ib.name}`;
      const typeOf = (nb: NbInterface) => (typeof nb.type === "string" ? nb.type : nb.type?.value);
      if (["lag", "virtual"].includes(typeOf(ia) ?? "") || ["lag", "virtual"].includes(typeOf(ib) ?? "")) continue;
      const ca = refId(ia.cable as NbCable | number | null);
      const cb = refId(ib.cable as NbCable | number | null);
      if (ca !== null && ca === cb) {
        plan.unchanged();
        continue;
      }
      if (ca !== null || cb !== null) {
        plan.line("conflict", "cable", label, "One end already has another cable in NetBox. Left alone.");
        continue;
      }
      const made = await plan.create<NbCable>("cable", "/api/dcim/cables/", label, {
        a_terminations: [{ object_type: "dcim.interface", object_id: ia.id }],
        b_terminations: [{ object_type: "dcim.interface", object_id: ib.id }],
        status: "connected",
      }, link.kind.toUpperCase());
      if (made) {
        ia.cable = made.id;
        ib.cable = made.id;
      }
    }
  }
}

/**
 * Each component with a serial number as an inventory item under the device
 * (#132), found again by its serial. An item someone else made with the same
 * serial is left alone; one of NerdPoll's whose part the device no longer
 * lists is deleted only when the connection deletes what was removed.
 */
async function syncInventory(plan: Plan, refs: Refs, item: Owned, topology: Topology, options: SyncOptions): Promise<void> {
  const deviceName = item.nb.name ?? item.device.name;
  // The chassis that carries the device's own serial is the device itself in NetBox, not an item in it.
  const parts = topology.components.filter((row) => row.deviceId === item.device.id && row.serial && !(row.class === "chassis" && row.serial === item.device.serial));
  const existing = item.nb.id > 0 ? await plan.api.list<NbInventoryItem>("/api/dcim/inventory-items/", { device_id: String(item.nb.id) }) : [];
  const bySerial = new Map(existing.filter((nb) => nb.serial).map((nb) => [nb.serial!, nb]));
  const names = new Set<string>();
  const kept = new Set<number>();
  for (const part of parts) {
    const serial = clip(part.serial, 50);
    let name = clip(part.name || part.descr || part.model || `${part.class} ${part.index}`, 64);
    // NetBox wants a name unique per device: a second part of the same name takes its serial number.
    if (names.has(name)) name = clip(`${name} (${serial})`, 64);
    names.add(name);
    const label = `${deviceName} ${name}`;
    const maker = part.manufacturer || item.device.vendor;
    const manufacturer = maker ? await refs.get("manufacturer", "/api/dcim/manufacturers/", maker, slugify(maker)) : null;
    const desired = { name, part_id: clip(part.model, 50), serial, description: clip(part.descr, 200), manufacturer: manufacturer?.id ?? null, discovered: true };
    const found = bySerial.get(serial);
    if (found && !hasTag(found)) {
      plan.line("conflict", "inventory item", label, `NetBox already has serial ${serial} on this device, not made by NerdPoll. Left alone.`);
      continue;
    }
    if (found) {
      kept.add(found.id);
      const patch: Record<string, unknown> = {};
      const changed: string[] = [];
      const set = (field: string, value: unknown, what: string) => {
        patch[field] = value;
        changed.push(what);
      };
      if (found.name !== desired.name) set("name", desired.name, "name");
      if ((found.part_id ?? "") !== desired.part_id) set("part_id", desired.part_id, "part ID");
      if ((found.description ?? "") !== desired.description) set("description", desired.description, "description");
      if (refId(found.manufacturer) !== desired.manufacturer) set("manufacturer", desired.manufacturer, "manufacturer");
      await plan.change("inventory item", "/api/dcim/inventory-items/", found.id, label, patch, changed.join(", "));
      continue;
    }
    await plan.create<NbInventoryItem>("inventory item", "/api/dcim/inventory-items/", label, { device: item.nb.id, ...desired }, [part.model, `serial ${serial}`].filter(Boolean).join(", "));
  }
  for (const nb of existing) {
    if (!hasTag(nb) || kept.has(nb.id)) continue;
    const label = `${deviceName} ${nb.name}`;
    if (!options.deleteRemoved) plan.line("leave", "inventory item", label, "No longer in the device. Left in NetBox: Delete removed devices is off.");
    else await plan.remove("inventory item", "/api/dcim/inventory-items/", nb.id, label, "No longer in the device.");
  }
}

/** NetBox devices NerdPoll made whose device NerdPoll no longer has. */
async function removedDevices(plan: Plan, ours: Map<number, NbDevice>, options: SyncOptions): Promise<void> {
  for (const [deviceId, nb] of ours) {
    if (options.exists(deviceId)) continue;
    const name = nb.name ?? `device ${nb.id}`;
    if (!options.agedOut(deviceId)) {
      plan.line("leave", "device", name, "No longer in NerdPoll, but not removed by a network's Remove after. Left in NetBox.");
    } else if (!options.deleteRemoved) {
      plan.line("leave", "device", name, "Removed by its network's Remove after. Left in NetBox: Delete removed devices is off.");
    } else {
      await plan.remove("device", "/api/dcim/devices/", nb.id, name, "Removed by its network's Remove after.");
    }
  }
}
