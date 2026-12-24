// A fake NetBox (#75) for the NetBox output's tests and the acceptance lab:
// the REST endpoints NerdPoll uses, answered from memory as NetBox 4.x
// answers them. It enforces the rules a sync depends on, read from NetBox's
// own source: the token (403 for a bad one or a read-only one on a write, as
// NetBox does, never 401), required fields, a device name unique per site
// without regard to case, an interface name unique per device, one global
// table of IP addresses, an inventory item name unique per device and parent (#132), a primary IP that must sit on one of the device's
// interfaces, a cable end that takes one cable and no LAG or virtual
// interface, a custom field that must exist before a value is written to it,
// and a 400 for a filter on a tag NetBox does not have. Sites and prefixes
// (with a site as a prefix's scope, as NetBox 4.2 and later have it) are read
// for the network import (#133), which can be refused as for a user without View.
//
// Not NetBox: pagination is limit/offset only, and only the filters NerdPoll
// sends are honoured.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

type Obj = Record<string, unknown> & { id: number };

const ENDPOINTS = {
  "extras/tags": "tag",
  "extras/custom-fields": "customfield",
  "dcim/sites": "site",
  "dcim/manufacturers": "manufacturer",
  "dcim/device-types": "devicetype",
  "dcim/device-roles": "devicerole",
  "dcim/platforms": "platform",
  "dcim/devices": "device",
  "dcim/interfaces": "interface",
  "ipam/ip-addresses": "ipaddress",
  "ipam/vlans": "vlan",
  "dcim/cables": "cable",
  "dcim/inventory-items": "inventoryitem",
  "ipam/prefixes": "prefix",
} as const;
type Endpoint = keyof typeof ENDPOINTS;

/** scheme: the Authorization keyword, Token or Bearer; the token itself is not kept. */
export type FakeNetboxRequest = { method: string; path: string; query: Record<string, string>; body: unknown; scheme: string };

export type FakeNetbox = {
  url: string;
  /** Every request, in order. */
  requests: FakeNetboxRequest[];
  /** The objects of one endpoint, e.g. "dcim/devices". */
  objects: (endpoint: Endpoint) => Obj[];
  /** Add an object as someone else would, without NerdPoll's tag. */
  seed: (endpoint: Endpoint, fields: Record<string, unknown>) => Obj;
  /** What the token answers: "write" (the default), "read" (write disabled), or "none" (refused). */
  setToken: (token: string, mode: "write" | "read" | "none") => void;
  /** Refuse reads of one endpoint with 403, as for a user without View on it (#133); null reads everything again. */
  refuseReads: (endpoint: Endpoint | null) => void;
  version: string;
  close: () => Promise<void>;
};

const slugText = (value: unknown) => String(value ?? "");
const choice = (value: string | null | undefined) => (value ? { value, label: value } : null);

export function createFakeNetbox(options: { version?: string; tokens?: Record<string, "write" | "read" | "none"> } = {}): {
  handle: (req: IncomingMessage, res: ServerResponse, prefix?: string) => void;
  state: Omit<FakeNetbox, "url" | "close">;
} {
  const tables = new Map<string, Map<number, Obj>>();
  for (const endpoint of Object.keys(ENDPOINTS)) tables.set(endpoint, new Map());
  const tokens = new Map(Object.entries(options.tokens ?? {}));
  let nextId = 1;
  const requests: FakeNetboxRequest[] = [];
  const state = {
    requests,
    version: options.version ?? "4.7.7",
    objects: (endpoint: Endpoint) => [...tables.get(endpoint)!.values()],
    seed: (endpoint: Endpoint, fields: Record<string, unknown>) => {
      const object = { id: nextId++, tags: [], custom_fields: {}, ...fields } as Obj;
      tables.get(endpoint)!.set(object.id, object);
      return object;
    },
    setToken: (token: string, mode: "write" | "read" | "none") => void tokens.set(token, mode),
    refuseReads: (endpoint: Endpoint | null) => void (refused = endpoint),
  };
  let refused: Endpoint | null = null;

  const table = (endpoint: Endpoint) => tables.get(endpoint)!;
  const get = (endpoint: Endpoint, id: unknown) => table(endpoint).get(Number(id));
  const brief = (endpoint: Endpoint, id: unknown) => {
    const object = id === null || id === undefined ? undefined : get(endpoint, id);
    return object ? { id: object.id, name: object.name ?? object.model ?? object.address ?? null, slug: object.slug } : null;
  };
  const cableOf = (interfaceId: number) =>
    [...table("dcim/cables").values()].find((cable) =>
      [...(cable.a_terminations as { object_id: number }[]), ...(cable.b_terminations as { object_id: number }[])].some((end) => end.object_id === interfaceId),
    );

  /** An object as NetBox's API shows it: related objects nested, choices as {value, label}. */
  function show(endpoint: Endpoint, object: Obj): Record<string, unknown> {
    const tags = (object.tags as number[]).map((id) => {
      const tag = get("extras/tags", id)!;
      return { id: tag.id, name: tag.name, slug: tag.slug };
    });
    const base = { ...object, tags };
    switch (endpoint) {
      case "dcim/devices":
        return {
          ...base,
          site: brief("dcim/sites", object.site),
          role: brief("dcim/device-roles", object.role),
          device_type: brief("dcim/device-types", object.device_type),
          platform: brief("dcim/platforms", object.platform),
          primary_ip4: brief("ipam/ip-addresses", object.primary_ip4),
          primary_ip6: brief("ipam/ip-addresses", object.primary_ip6),
          status: choice(object.status as string),
        };
      case "dcim/interfaces": {
        const cable = cableOf(object.id);
        return {
          ...base,
          device: brief("dcim/devices", object.device),
          type: choice(object.type as string),
          mode: choice(object.mode as string),
          lag: brief("dcim/interfaces", object.lag),
          untagged_vlan: brief("ipam/vlans", object.untagged_vlan),
          tagged_vlans: (object.tagged_vlans as number[]).map((id) => brief("ipam/vlans", id)),
          cable: cable ? { id: cable.id } : null,
        };
      }
      case "dcim/device-types":
        return { ...base, manufacturer: brief("dcim/manufacturers", object.manufacturer) };
      case "dcim/platforms":
        return { ...base, manufacturer: brief("dcim/manufacturers", object.manufacturer) };
      case "ipam/vlans":
        return { ...base, site: brief("dcim/sites", object.site), status: choice(object.status as string) };
      case "ipam/ip-addresses":
        return { ...base, vrf: null, status: choice(object.status as string) };
      case "dcim/inventory-items":
        return { ...base, device: brief("dcim/devices", object.device), manufacturer: brief("dcim/manufacturers", object.manufacturer) };
      case "dcim/sites":
        return { ...base, status: choice(object.status as string) };
      case "ipam/prefixes":
        // NetBox 4.2 and later: a prefix's scope, here a site, in place of its site.
        return {
          ...base,
          status: choice(object.status as string),
          site: brief("dcim/sites", object.site),
          scope_type: object.scope_type ?? null,
          scope_id: object.scope_id ?? null,
          scope: object.scope_type === "dcim.site" ? brief("dcim/sites", object.scope_id) : null,
        };
      default:
        return base;
    }
  }

  class Refused extends Error {
    constructor(
      readonly status: number,
      readonly body: unknown,
    ) {
      super("refused");
    }
  }
  const invalid = (body: Record<string, unknown>): never => {
    throw new Refused(400, body);
  };
  const ref = (endpoint: Endpoint, field: string, value: unknown, required: boolean): number | null => {
    if (value === null || value === undefined || value === "") {
      if (required) invalid({ [field]: ["This field is required."] });
      return null;
    }
    if (!get(endpoint, value)) invalid({ [field]: [`Related object not found using the provided numeric ID: ${String(value)}`] });
    return Number(value);
  };
  const resolveTags = (value: unknown): number[] => {
    if (value === undefined) return [];
    return (value as ({ slug?: string; name?: string } | number)[]).map((item) => {
      const tag =
        typeof item === "number"
          ? get("extras/tags", item)
          : [...table("extras/tags").values()].find((entry) => (item.slug !== undefined ? entry.slug === item.slug : entry.name === item.name));
      if (!tag) invalid({ tags: ["Related object not found using the provided attributes."] });
      return tag!.id;
    });
  };
  const requireFields = (body: Record<string, unknown>, fields: string[]) => {
    for (const field of fields) if (body[field] === undefined || body[field] === "") invalid({ [field]: ["This field is required."] });
  };

  /** Check and store a create or a change. `before` is the object a change starts from. */
  function write(endpoint: Endpoint, body: Record<string, unknown>, before?: Obj): Obj {
    const merged: Record<string, unknown> = { ...before, ...body };
    const object: Obj = { ...merged, id: before?.id ?? 0, tags: body.tags !== undefined ? resolveTags(body.tags) : ((before?.tags as number[]) ?? []) } as Obj;
    switch (endpoint) {
      case "extras/tags":
      case "dcim/sites":
      case "dcim/manufacturers":
      case "dcim/device-roles":
      case "dcim/platforms":
        requireFields(merged, ["name", "slug"]);
        if (!/^[-a-zA-Z0-9_]+$/.test(slugText(merged.slug))) invalid({ slug: ["Enter a valid slug."] });
        if ([...table(endpoint).values()].some((other) => other.id !== object.id && (other.slug === merged.slug || other.name === merged.name))) {
          invalid({ slug: [`${ENDPOINTS[endpoint]} with this slug already exists.`] });
        }
        if (endpoint === "dcim/platforms") object.manufacturer = ref("dcim/manufacturers", "manufacturer", merged.manufacturer, false);
        if (endpoint === "dcim/sites") object.status = merged.status ?? "active";
        break;
      case "extras/custom-fields":
        requireFields(merged, ["name", "type", "object_types"]);
        if ("content_types" in body) invalid({ content_types: ["Unknown field: use object_types."] });
        break;
      case "dcim/device-types":
        requireFields(merged, ["manufacturer", "model", "slug"]);
        object.manufacturer = ref("dcim/manufacturers", "manufacturer", merged.manufacturer, true);
        if ([...table(endpoint).values()].some((other) => other.id !== object.id && other.manufacturer === object.manufacturer && other.slug === merged.slug)) {
          invalid({ __all__: ["Device type with this Manufacturer and Slug already exists."] });
        }
        break;
      case "dcim/devices": {
        if ("device_role" in body) invalid({ device_role: ["Unknown field."] });
        object.site = ref("dcim/sites", "site", merged.site, true);
        object.role = ref("dcim/device-roles", "role", merged.role, true);
        object.device_type = ref("dcim/device-types", "device_type", merged.device_type, true);
        object.platform = ref("dcim/platforms", "platform", merged.platform, false);
        object.status = merged.status ?? "active";
        object.serial = merged.serial ?? "";
        const name = typeof merged.name === "string" ? merged.name : null;
        if (name && [...table(endpoint).values()].some((other) => other.id !== object.id && other.site === object.site && String(other.name ?? "").toLowerCase() === name.toLowerCase())) {
          invalid({ __all__: ["Device name must be unique per site and tenant."] });
        }
        const fields = (merged.custom_fields ?? {}) as Record<string, unknown>;
        for (const key of Object.keys((body.custom_fields as Record<string, unknown>) ?? {})) {
          if (![...table("extras/custom-fields").values()].some((field) => field.name === key)) invalid({ custom_fields: [`Custom field '${key}' does not exist for this object type.`] });
        }
        object.custom_fields = fields;
        for (const family of ["primary_ip4", "primary_ip6"] as const) {
          const id = ref("ipam/ip-addresses", family, merged[family], false);
          object[family] = id;
          if (id !== null) {
            const ip = get("ipam/ip-addresses", id)!;
            const onDevice = ip.assigned_object_type === "dcim.interface" && get("dcim/interfaces", ip.assigned_object_id)?.device === object.id;
            if (!onDevice) invalid({ [family]: [`The specified IP address (${String(ip.address)}) is not assigned to this device.`] });
          }
        }
        break;
      }
      case "dcim/interfaces": {
        requireFields(merged, ["device", "name", "type"]);
        object.device = ref("dcim/devices", "device", merged.device, true);
        if ([...table(endpoint).values()].some((other) => other.id !== object.id && other.device === object.device && other.name === merged.name)) {
          invalid({ __all__: ["Interface with this Device and Name already exists."] });
        }
        object.enabled = merged.enabled ?? true;
        object.description = merged.description ?? "";
        object.lag = ref("dcim/interfaces", "lag", merged.lag, false);
        if (object.lag !== null && merged.type === "virtual") invalid({ lag: ["Virtual interfaces cannot have a parent LAG interface."] });
        object.mode = merged.mode || null;
        object.untagged_vlan = ref("ipam/vlans", "untagged_vlan", merged.untagged_vlan, false);
        object.tagged_vlans = ((merged.tagged_vlans as number[] | undefined) ?? []).map((id) => ref("ipam/vlans", "tagged_vlans", id, true)!);
        if (object.untagged_vlan !== null && !object.mode) invalid({ untagged_vlan: ["Interface mode does not support an untagged vlan."] });
        if (object.mode !== "tagged") object.tagged_vlans = [];
        const site = get("dcim/devices", object.device)?.site;
        for (const id of [object.untagged_vlan, ...(object.tagged_vlans as number[])].filter((value) => value !== null)) {
          const vlanSite = get("ipam/vlans", id)?.site ?? null;
          if (vlanSite !== null && vlanSite !== site) invalid({ untagged_vlan: ["The VLAN must belong to the same site as the interface's parent device, or it must be global."] });
        }
        break;
      }
      case "ipam/ip-addresses": {
        requireFields(merged, ["address"]);
        if (!/^[0-9a-fA-F:.]+\/\d+$/.test(String(merged.address))) invalid({ address: ["Enter a valid IPv4 or IPv6 address with optional mask."] });
        if ([...table(endpoint).values()].some((other) => other.id !== object.id && String(other.address).toLowerCase() === String(merged.address).toLowerCase())) {
          invalid({ address: [`Duplicate IP address found in global table: ${String(merged.address)}`] });
        }
        if (merged.assigned_object_id !== undefined && merged.assigned_object_id !== null) ref("dcim/interfaces", "assigned_object_id", merged.assigned_object_id, true);
        object.assigned_object_type = merged.assigned_object_type ?? null;
        object.assigned_object_id = merged.assigned_object_id ?? null;
        object.status = merged.status ?? "active";
        break;
      }
      case "ipam/vlans":
        requireFields(merged, ["vid", "name"]);
        object.site = ref("dcim/sites", "site", merged.site, false);
        object.status = merged.status ?? "active";
        break;
      case "dcim/inventory-items": {
        // NetBox's InventoryItem: name (64) unique per device and parent, part_id and serial up to 50 characters.
        requireFields(merged, ["device", "name"]);
        object.device = ref("dcim/devices", "device", merged.device, true);
        object.manufacturer = ref("dcim/manufacturers", "manufacturer", merged.manufacturer, false);
        object.parent = merged.parent ?? null;
        for (const [field, max] of [["name", 64], ["part_id", 50], ["serial", 50], ["description", 200]] as const) {
          if (String(merged[field] ?? "").length > max) invalid({ [field]: [`Ensure this field has no more than ${max} characters.`] });
        }
        if ([...table(endpoint).values()].some((other) => other.id !== object.id && other.device === object.device && (other.parent ?? null) === object.parent && other.name === merged.name)) {
          invalid({ __all__: ["Inventory item with this Device, Parent, and Name already exists."] });
        }
        object.part_id = merged.part_id ?? "";
        object.serial = merged.serial ?? "";
        object.discovered = merged.discovered ?? false;
        object.description = merged.description ?? "";
        break;
      }
      case "dcim/cables": {
        const ends = [...((merged.a_terminations as { object_type: string; object_id: number }[]) ?? []), ...((merged.b_terminations as { object_type: string; object_id: number }[]) ?? [])];
        if (!merged.a_terminations || !merged.b_terminations) invalid({ non_field_errors: ["Must define A and B terminations when creating a new cable."] });
        for (const end of ends) {
          const nb = get("dcim/interfaces", end.object_id);
          if (end.object_type !== "dcim.interface" || !nb) invalid({ non_field_errors: [`Termination not found: ${end.object_type} ${end.object_id}`] });
          if (["lag", "virtual", "bridge"].includes(String(nb!.type))) invalid({ non_field_errors: [`Cables cannot be terminated to ${String(nb!.type)} interfaces`] });
          const other = cableOf(end.object_id);
          if (other && other.id !== object.id) invalid({ non_field_errors: [`Duplicate termination found for dcim.interface ${end.object_id}: cable ${other.id}`] });
        }
        object.status = merged.status ?? "connected";
        break;
      }
    }
    if (!before) object.id = nextId++;
    table(endpoint).set(object.id, object);
    return object;
  }

  /** The filters NerdPoll sends. A filter on a tag NetBox does not have is a 400, as in NetBox. */
  function matches(endpoint: Endpoint, object: Obj, query: Record<string, string>): boolean {
    for (const [key, value] of Object.entries(query)) {
      if (key === "limit" || key === "offset") continue;
      if (key === "tag") {
        const tag = [...table("extras/tags").values()].find((entry) => entry.slug === value);
        if (!tag) throw new Refused(400, { tag: [`Select a valid choice. ${value} is not one of the available choices.`] });
        if (!(object.tags as number[]).includes(tag.id)) return false;
      } else if (key === "slug" || key === "name") {
        if (String(object[key]) !== value) return false;
      } else if (key === "name__ie") {
        if (String(object.name ?? "").toLowerCase() !== value.toLowerCase()) return false;
      } else if (key === "site_id" || key === "manufacturer_id") {
        if (String(object[key.replace(/_id$/, "")]) !== value) return false;
      } else if (key === "status") {
        if (String(object.status ?? "active") !== value) return false;
      } else if (key === "vid") {
        if (String(object.vid) !== value) return false;
      } else if (key === "device_id") {
        const deviceOf = endpoint === "ipam/ip-addresses" ? (object.assigned_object_type === "dcim.interface" ? get("dcim/interfaces", object.assigned_object_id)?.device : undefined) : object.device;
        if (String(deviceOf) !== value) return false;
      } else if (key === "address") {
        const host = (text: string) => text.split("/")[0]!.toLowerCase();
        if (value.includes("/") ? String(object.address).toLowerCase() !== value.toLowerCase() : host(String(object.address)) !== host(value)) return false;
      } else {
        throw new Refused(400, { [key]: ["Unknown filter."] });
      }
    }
    return true;
  }

  const send = (res: ServerResponse, status: number, body?: unknown) => {
    if (body === undefined) {
      res.writeHead(status).end();
      return;
    }
    res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  };

  function handle(req: IncomingMessage, res: ServerResponse, prefix = ""): void {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://netbox.invalid");
      const path = url.pathname.slice(prefix.length);
      const query = Object.fromEntries(url.searchParams);
      const method = req.method ?? "GET";
      const text = Buffer.concat(chunks).toString("utf8");
      let body: unknown;
      try {
        body = text ? JSON.parse(text) : undefined;
      } catch {
        send(res, 400, { detail: "JSON parse error" });
        return;
      }
      // NetBox reads either keyword; a token starting nbt_ is a v2 token.
      const header = String(req.headers.authorization ?? "");
      const match = /^(Token|Bearer) (.+)$/i.exec(header);
      requests.push({ method, path, query, body, scheme: match?.[1] ?? "" });
      const mode = match ? tokens.get(match[2]!) : undefined;
      if (!mode || mode === "none") {
        send(res, 403, { detail: match ? (match[2]!.startsWith("nbt_") ? "Invalid v2 token" : "Invalid v1 token") : "Authentication credentials were not provided." });
        return;
      }
      if (method !== "GET" && mode === "read") {
        send(res, 403, { detail: "You do not have permission to perform this action." });
        return;
      }

      if (path === "/api/status/" && method === "GET") {
        send(res, 200, { "django-version": "5.2", "netbox-version": state.version, "netbox-full-version": `${state.version}-Docker`, "python-version": "3.12", plugins: {}, "rq-workers-running": 1 });
        return;
      }
      const found = /^\/api\/([a-z-]+\/[a-z-]+)\/(?:(\d+)\/)?$/.exec(path);
      const endpoint = found?.[1] as Endpoint | undefined;
      if (!endpoint || !(endpoint in ENDPOINTS)) {
        send(res, 404, { detail: "Not found." });
        return;
      }
      if (method === "GET" && refused === endpoint) {
        send(res, 403, { detail: "You do not have permission to perform this action." });
        return;
      }
      try {
        const id = found![2] ? Number(found![2]) : null;
        if (method === "GET" && id === null) {
          const limit = Math.min(Number(query.limit ?? 50) || 1000, 1000);
          const offset = Number(query.offset ?? 0);
          const all = [...table(endpoint).values()].filter((object) => matches(endpoint, object, query)).sort((a, b) => a.id - b.id);
          send(res, 200, { count: all.length, next: null, previous: null, results: all.slice(offset, offset + limit).map((object) => show(endpoint, object)) });
        } else if (method === "GET") {
          const object = get(endpoint, id);
          if (!object) send(res, 404, { detail: "No Device matches the given query." });
          else send(res, 200, show(endpoint, object));
        } else if (method === "POST" && id === null) {
          send(res, 201, show(endpoint, write(endpoint, body as Record<string, unknown>)));
        } else if (method === "PATCH" && id !== null) {
          const before = get(endpoint, id);
          if (!before) send(res, 404, { detail: "Not found." });
          else send(res, 200, show(endpoint, write(endpoint, body as Record<string, unknown>, before)));
        } else if (method === "DELETE" && id !== null) {
          if (!get(endpoint, id)) {
            send(res, 404, { detail: "Not found." });
            return;
          }
          table(endpoint).delete(id);
          if (endpoint === "dcim/devices") {
            // NetBox deletes a device's interfaces, with their cables and the addresses assigned to them.
            for (const nb of [...table("dcim/interfaces").values()].filter((item) => item.device === id)) {
              const cable = cableOf(nb.id);
              if (cable) table("dcim/cables").delete(cable.id);
              table("dcim/interfaces").delete(nb.id);
              for (const ip of table("ipam/ip-addresses").values()) if (ip.assigned_object_type === "dcim.interface" && ip.assigned_object_id === nb.id) table("ipam/ip-addresses").delete(ip.id);
            }
            // And its inventory items (#132).
            for (const item of [...table("dcim/inventory-items").values()].filter((entry) => entry.device === id)) table("dcim/inventory-items").delete(item.id);
          }
          send(res, 204);
        } else {
          send(res, 405, { detail: `Method "${method}" not allowed.` });
        }
      } catch (error) {
        if (error instanceof Refused) send(res, error.status, error.body);
        else send(res, 500, { detail: "Server Error" });
      }
    });
  }

  return { handle, state };
}

/** A fake NetBox listening on 127.0.0.1, for one test. */
export async function startFakeNetbox(options: { version?: string; tokens?: Record<string, "write" | "read" | "none"> } = {}): Promise<FakeNetbox> {
  const { handle, state } = createFakeNetbox(options);
  const server: Server = createServer((req, res) => handle(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const fake = state as FakeNetbox;
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fake.close = async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  return fake;
}
