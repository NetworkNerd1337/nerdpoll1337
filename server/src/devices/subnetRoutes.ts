/** Subnets, VLANs, and duplicate addresses (#274): for anyone signed in, from what is stored. */
import { Router } from "express";
import { z } from "zod";
import { acceptedHosts } from "../ai/names.js";
import type { AppContext } from "../context.js";
import { ipFamily, inSubnet } from "../discovery/ip.js";
import { duplicatesTable, EXPORT_MAX, sendCsv, subnetsTable, vlansTable } from "../exports.js";
import { httpFail, parseWith, route } from "../http.js";
import { atSite, SiteFilter } from "./filter.js";
import { gapsOf, sortedAddresses, type DuplicateAddress, type Subnet, type VlanUse } from "./subnets.js";

const Page = { page: z.coerce.number().int().min(1).max(100_000).default(1), pageSize: z.coerce.number().int().min(5).max(200).default(25) };
const Filter = {
  networkId: z.coerce.number().int().positive().optional(),
  ...SiteFilter,
  search: z.string().trim().max(200).optional(),
  dir: z.enum(["asc", "desc"]).optional(),
};
export const SUBNET_SORTS = ["subnet", "network", "vrf", "used", "share", "vlan"] as const;
export const VLAN_SORTS = ["vlan", "network", "name", "switches", "ports", "hosts"] as const;
export const DUPLICATE_SORTS = ["address", "network", "vrf", "devices"] as const;
const SubnetFilter = { ...Filter, sort: z.enum(SUBNET_SORTS).optional() };
const VlanFilter = { ...Filter, sort: z.enum(VLAN_SORTS).optional(), /** true: only VLANs that switches give more than one name. */ severalNames: z.enum(["true", "false"]).optional() };
const DuplicateFilter = { ...Filter, sort: z.enum(DUPLICATE_SORTS).optional() };

export const SubnetQuery = z.object({ ...Page, ...SubnetFilter }).strict();
export const SubnetExportQuery = z.object(SubnetFilter).strict();
export const VlanQuery = z.object({ ...Page, ...VlanFilter }).strict();
export const VlanExportQuery = z.object(VlanFilter).strict();
export const DuplicateQuery = z.object({ ...Page, ...DuplicateFilter }).strict();
export const DuplicateExportQuery = z.object(DuplicateFilter).strict();
/** One subnet, as the list names it. */
export const SubnetAddressQuery = z.object({ ...Page, networkId: z.coerce.number().int().positive(), vrf: z.string().max(200).default(""), cidr: z.string().trim().min(3).max(64) }).strict();

/** The most ranges an answer holds; the rest are counted. */
const GAPS_MAX = 500;

type Where = { networkId?: number; site?: string };
const inScope = <T extends { networkId: number; sites: Set<string> }>(items: T[], { networkId, site }: Where) =>
  items.filter((item) => (networkId === undefined || item.networkId === networkId) && (!site || [...item.sites].some((at) => atSite(at, site))));

/** Sorts by one value; the list's own order decides between equals, and what has no value comes last either way. */
function sorted<T>(items: T[], value: ((item: T) => string | number | null) | undefined, dir: "asc" | "desc" | undefined): T[] {
  if (!value) return dir === "desc" ? items.toReversed() : items;
  const sign = dir === "desc" ? -1 : 1;
  return items.toSorted((a, b) => {
    const [left, right] = [value(a), value(b)];
    if (left === null || right === null) return left === right ? 0 : left === null ? 1 : -1;
    return sign * (typeof left === "number" && typeof right === "number" ? left - right : String(left).localeCompare(String(right), undefined, { numeric: true, sensitivity: "base" }));
  });
}

type SortValue = string | number | null;

/** What a column sorts a subnet by. The list is in the order of `subnet` already. */
function subnetValue(item: Subnet, sort: Exclude<(typeof SUBNET_SORTS)[number], "subnet">): SortValue {
  switch (sort) {
    case "network":
      return item.networkName;
    case "vrf":
      return item.vrf || null;
    case "used":
      return item.used;
    case "share":
      return item.share;
    case "vlan":
      return item.vlans[0] ?? null;
  }
}

function vlanValue(item: VlanUse, sort: Exclude<(typeof VLAN_SORTS)[number], "vlan">): SortValue {
  switch (sort) {
    case "network":
      return item.networkName;
    case "name":
      return item.names[0]?.name ?? null;
    case "switches":
      return item.switches;
    case "ports":
      return item.accessPorts + item.trunks;
    case "hosts":
      return item.hosts;
  }
}

function duplicateValue(item: DuplicateAddress, sort: Exclude<(typeof DUPLICATE_SORTS)[number], "address">): SortValue {
  switch (sort) {
    case "network":
      return item.networkName;
    case "vrf":
      return item.vrf || null;
    case "devices":
      return item.devices.length;
  }
}

function subnetsOf(ctx: AppContext, query: z.infer<typeof SubnetExportQuery>) {
  const text = query.search?.toLowerCase() ?? "";
  const items = inScope(ctx.addressing.read().subnets, query).filter((item) => {
    if (!text) return true;
    // An address finds the subnets that hold it.
    if (ipFamily(text)) return inSubnet(text, item.cidr.split("/")[0]!, Number(item.cidr.split("/")[1]));
    return item.search.includes(text) || item.vlans.some((vlan) => text === String(vlan) || text === `vlan ${vlan}`);
  });
  const { sort = "subnet" } = query;
  return sorted(items, sort === "subnet" ? undefined : (item) => subnetValue(item, sort), query.dir);
}

function vlansOf(ctx: AppContext, query: z.infer<typeof VlanExportQuery>) {
  const text = query.search?.toLowerCase() ?? "";
  const items = inScope(ctx.addressing.read().vlans, query).filter(
    (item) => (query.severalNames === undefined || (item.names.length > 1) === (query.severalNames === "true")) && (!text || text === String(item.vlan) || text === `vlan ${item.vlan}` || item.names.some(({ name }) => name.toLowerCase().includes(text)) || item.subnets.some((cidr) => cidr.includes(text))),
  );
  const { sort = "vlan" } = query;
  return sorted(items, sort === "vlan" ? undefined : (item) => vlanValue(item, sort), query.dir);
}

function duplicatesOf(ctx: AppContext, query: z.infer<typeof DuplicateExportQuery>) {
  const text = query.search?.toLowerCase() ?? "";
  const items = inScope(ctx.addressing.read().duplicates, query).filter((item) => !text || [item.address, item.vrf, ...item.devices.flatMap((device) => [device.name, device.interface])].some((value) => value.toLowerCase().includes(text)));
  const { sort = "address" } = query;
  return sorted(items, sort === "address" ? undefined : (item) => duplicateValue(item, sort), query.dir);
}

/** Without what is kept only to filter by. */
const publicSubnet = ({ networkId, networkName, vrf, cidr, family, used, devices, hosts, usable, share, gateways, vlans, inside }: Subnet): Subnet => ({ networkId, networkName, vrf, cidr, family, used, devices, hosts, usable, share, gateways, vlans, inside });
const withoutSites = <T extends { sites: Set<string> }>({ sites: _sites, ...item }: T) => item;
const paged = <T, U>(items: T[], { page, pageSize }: { page: number; pageSize: number }, show: (item: T) => U) => ({ items: items.slice((page - 1) * pageSize, page * pageSize).map(show), total: items.length, page, pageSize });

export function subnetRoutes(ctx: AppContext): Router {
  const router = Router();
  router.get(
    "/",
    route((req, res) => {
      const query = parseWith(SubnetQuery, req.query);
      // What no subnet here can count: of the network chosen, or of all.
      const left = ctx.addressing.read().unplaced.filter((item) => query.networkId === undefined || item.networkId === query.networkId);
      const sum = (field: "outside" | "ambiguous") => left.reduce((total, item) => total + item[field], 0);
      res.json({ ...paged(subnetsOf(ctx, query), query, publicSubnet), unplaced: { outside: sum("outside"), ambiguous: sum("ambiguous") } });
    }),
  );
  router.get(
    "/export.csv",
    route((req, res) => {
      const items = subnetsOf(ctx, parseWith(SubnetExportQuery, req.query)).slice(0, EXPORT_MAX);
      ctx.audit.record(req, "subnet.export", "", `${items.length} rows`);
      sendCsv(res, "nerdpoll-subnets.csv", subnetsTable(items));
    }),
  );
  /** One subnet: each address seen in use and what has it, and the ranges nothing was seen in. */
  router.get(
    "/addresses",
    route((req, res) => {
      const query = parseWith(SubnetAddressQuery, req.query);
      const vrf = query.vrf.toLowerCase();
      const subnet = ctx.addressing.read().subnets.find((item) => item.networkId === query.networkId && item.vrf.toLowerCase() === vrf && item.cidr === query.cidr) ?? httpFail("not_found", "No interface has an address in this subnet now.");
      const hosts = acceptedHosts(ctx.aiStore);
      const gaps = gapsOf(subnet.cidr, subnet.addresses.keys());
      res.json({
        subnet: publicSubnet(subnet),
        ...paged(sortedAddresses(subnet), query, (item) => ({ ...item, identified: item.host ? (hosts?.at(subnet.networkId, item.address) ?? null) : null })),
        gaps: gaps.slice(0, GAPS_MAX),
        moreGaps: Math.max(0, gaps.length - GAPS_MAX),
        notSeen: subnet.family === 4 ? gaps.reduce((total, gap) => total + gap.count, 0) : null,
      });
    }),
  );
  return router;
}

export function vlanRoutes(ctx: AppContext): Router {
  const router = Router();
  router.get(
    "/",
    route((req, res) => {
      const query = parseWith(VlanQuery, req.query);
      res.json(paged(vlansOf(ctx, query), query, withoutSites));
    }),
  );
  router.get(
    "/export.csv",
    route((req, res) => {
      const items = vlansOf(ctx, parseWith(VlanExportQuery, req.query)).slice(0, EXPORT_MAX);
      ctx.audit.record(req, "vlan.export", "", `${items.length} rows`);
      sendCsv(res, "nerdpoll-vlans.csv", vlansTable(items));
    }),
  );
  return router;
}

export function duplicateRoutes(ctx: AppContext): Router {
  const router = Router();
  router.get(
    "/",
    route((req, res) => {
      const query = parseWith(DuplicateQuery, req.query);
      res.json(paged(duplicatesOf(ctx, query), query, withoutSites));
    }),
  );
  router.get(
    "/export.csv",
    route((req, res) => {
      const items = duplicatesOf(ctx, parseWith(DuplicateExportQuery, req.query)).slice(0, EXPORT_MAX);
      ctx.audit.record(req, "duplicate.export", "", `${items.length} rows`);
      sendCsv(res, "nerdpoll-duplicate-addresses.csv", duplicatesTable(items));
    }),
  );
  return router;
}
