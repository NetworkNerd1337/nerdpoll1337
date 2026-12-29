import express, { Router, type Response } from "express";
import { z } from "zod";
import { requireAdmin } from "../auth/middleware.js";
import type { AppContext } from "../context.js";
import { atSite, SiteFilter } from "../devices/filter.js";
import { EXPORT_MAX } from "../exports.js";
import { httpFail, parseWith, route } from "../http.js";
import { ASSET_KINDS, asRecord, CbomIndex, propertyOf, QUANTUM_STATUSES, type Asset, type AssetKind, type QuantumStatus } from "./assets.js";
import { places, without } from "./assess.js";
import { toCycloneDx16 } from "./cbom16.js";
import { cbomDevices, cbomOf } from "./cbomSource.js";
import { deviceComponent, type Cbom, type CbomComponent } from "./cbom.js";
import { toCsv } from "./csv.js";
import { IMPORT_BYTES, ImportError, readBom } from "./importBom.js";
import { IMPORTS_MAX, withImports } from "./imports.js";
import { buildPlan, isDone, PLAN_STEPS, planCsv, type MigrationPlan, type StepId } from "./plan.js";
import { evaluate, hasRules, OwnPolicySchema, POLICIES, verdicts, type PolicyId, type PolicyReport } from "./policies.js";
import { byName, byNumber } from "./order.js";
import { sendCsv } from "./routes.js";
import { CHANGES, compare, countsOf, TAKEN_MAX, type AssetChange } from "./snapshots.js";

const IdParam = z.coerce.number().int().positive();
const Page = {
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(5).max(200).default(25),
};

/** `networkIds=1,2`: the networks a CBOM covers; none, every network of devices. */
const NetworkIds = z
  .string()
  .trim()
  .regex(/^\d{1,9}(,\d{1,9}){0,99}$/, "networkIds is a comma-separated list of network IDs.")
  .optional();

/** What a CBOM and its views cover: networks, and a site of their devices (#262). */
const CbomScopeFilter = { networkIds: NetworkIds, ...SiteFilter };

/** 1.6 for tools that do not read the current version yet (#182). */
const SpecVersion = z.enum(["1.6", "1.7"]).default("1.7");
/** `imports=true`: with the CBOMs other tools made (#189). */
export const CbomQuery = z.object({ ...CbomScopeFilter, specVersion: SpecVersion, imports: z.enum(["true", "false"]).default("false") }).strict();

const AssetFilter = {
  ...CbomScopeFilter,
  kind: z.enum(ASSET_KINDS).optional(),
  quantum: z.enum(QUANTUM_STATUSES).optional(),
  family: z.string().trim().min(1).max(80).optional(),
  /** true: keys and certificates found where each place should have its own. */
  reused: z.enum(["true", "false"]).optional(),
  /** Seen on the network, in an imported CBOM, or in both. */
  source: z.enum(["network", "imported", "both"]).optional(),
  q: z.string().trim().min(1).max(200).optional(),
};
export const AssetQuery = z.object({ ...Page, ...AssetFilter }).strict();
export const AssetCsvQuery = z.object(AssetFilter).strict();
export const AssetRefQuery = z.object({ ...CbomScopeFilter, ref: z.string().min(1).max(500) }).strict();

const Day = z.iso.date();
export const PoliciesQuery = z.object({ ...CbomScopeFilter }).strict();
export const PolicyQuery = z.object({ ...Page, ...CbomScopeFilter, at: Day.optional(), state: z.enum(["meets", "partly", "fails", "deprecated"]).optional(), q: z.string().trim().min(1).max(200).optional() }).strict();
const PolicyParam = z.enum(["nist", "cnsa", "own"]);

const PlanFilter = {
  ...CbomScopeFilter,
  /** Only endpoints that have this step to take. */
  step: z.enum(PLAN_STEPS.map((each) => each.id) as [StepId, ...StepId[]]).optional(),
  /** A platform's key, from `platforms`; `unknown`, what no polled device runs. */
  platform: z.string().min(1).max(400).optional(),
  only: z.enum(["exposed", "priority", "now", "done"]).optional(),
  q: z.string().trim().min(1).max(200).optional(),
};
export const PlanQuery = z.object({ ...Page, ...PlanFilter }).strict();
export const PlanCsvQuery = z.object(PlanFilter).strict();
const Years = z.number().int().min(0).max(100);
export const NetworkPlanBody = z.object({ priority: z.boolean(), secretYears: Years }).strict();
export const DevicePlanBody = z.object({ priority: z.boolean().nullable(), secretYears: Years.nullable() }).strict();

const Label = z.string().trim().max(120);
export const SnapshotsQuery = z.object({ networkId: IdParam.optional() }).strict();
export const SnapshotBody = z.object({ networkId: z.number().int().positive(), label: Label.default("") }).strict();
export const SnapshotCbomQuery = z.object({ specVersion: SpecVersion }).strict();
const ChangeFilter = {
  from: IdParam,
  /** A snapshot, or how it is now. */
  to: z.union([z.literal("now"), IdParam]).default("now"),
  change: z.enum(CHANGES).optional(),
  kind: z.enum(ASSET_KINDS).optional(),
  quantum: z.enum(QUANTUM_STATUSES).optional(),
  q: z.string().trim().min(1).max(200).optional(),
};
export const CompareQuery = z.object({ ...Page, ...ChangeFilter }).strict();
export const CompareCsvQuery = z.object(ChangeFilter).strict();

const ImportName = z.string().trim().min(1, "Give it a name.").max(120);
/** `deviceId=none` takes the device away; left out, a bill of the same name keeps its own. */
export const ImportQuery = z.object({ name: ImportName, deviceId: z.union([z.literal("none"), IdParam]).optional() }).strict();
export const ImportBody = z.object({ name: ImportName, deviceId: z.number().int().positive().nullable() }).strict();

/** The days a policy is read for: today, and the first day after each of NIST's two dates. */
export function policyDays(now = new Date()): { at: string; label: string }[] {
  const today = now.toISOString().slice(0, 10);
  return [{ at: today, label: "Today" }, ...[{ at: "2031-01-01", label: "Start of 2031" }, { at: "2036-01-01", label: "Start of 2036" }].filter((day) => day.at > today)];
}

/** The networks a query names, and the site its devices are at. */
export type CbomScope = { networkIds?: string; site?: string };
export type CbomNetworks = { id: number; name: string }[];

/** The networks of devices a query names, or every one. */
export function cbomNetworks(ctx: AppContext, networkIds?: string): CbomNetworks {
  const devices = ctx.networks.list().filter((network) => network.kind === "devices");
  if (!networkIds) return devices;
  const ids = [...new Set(networkIds.split(",").map(Number))];
  return ids.map((id) => devices.find((network) => network.id === id) ?? httpFail("not_found", `Network ${id} not found, or it is not a network of devices.`));
}

export function currentCbom(ctx: AppContext, networks: CbomNetworks, site?: string): Cbom {
  return cbomOf(ctx.db, ctx.crypto, networks, { version: ctx.config.version, site, expiringDays: ctx.settings.get().cryptoExpiryWarningDays });
}

/** The CBOM with those from other tools (#189): of these networks' or this site's devices, or, for everything, all of them. */
export function joinedCbom(ctx: AppContext, { networkIds, site }: CbomScope = {}): Cbom {
  const networks = cbomNetworks(ctx, networkIds);
  const imports = ctx.cryptoImports
    .withBoms(networkIds ? new Set(networks.map((network) => network.id)) : null)
    .filter((item) => !site || (item.device && atSite(item.device.site, site)));
  const bom = currentCbom(ctx, networks, site);
  if (imports.length === 0) return bom;
  const devices = new Map(cbomDevices(ctx.db, new Set(imports.flatMap((item) => item.device?.networkId ?? []))).map((item) => [item.id, item]));
  return withImports(bom, imports, (id) => {
    const device = devices.get(id);
    return device && deviceComponent(device);
  });
}

/** With a site chosen, the endpoints left out because no one device holds their address; null without one. */
export function leftOut(ctx: AppContext, { networkIds, site }: CbomScope): number | null {
  return site ? ctx.crypto.withoutDevice(cbomNetworks(ctx, networkIds).map((network) => network.id)) : null;
}

const KEEP_MS = 60_000;
const kept = new WeakMap<AppContext["db"], { key: string; changes: number; until: number; index: CbomIndex }>();

/**
 * The CBOM as an index to read from. The last one is kept while nothing in the database has changed, for a minute at
 * most (what expires, expires by the clock), so a page turn or a filter does not build thousands of assets again.
 */
export function cbomIndex(ctx: AppContext, scope: CbomScope = {}): CbomIndex {
  const key = JSON.stringify([scope.networkIds ?? "", scope.site ?? ""]);
  const changes = ctx.db.get<{ n: number }>("SELECT total_changes() AS n")!.n;
  const last = kept.get(ctx.db);
  if (last && last.key === key && last.changes === changes && Date.now() < last.until) return last.index;
  const index = new CbomIndex(joinedCbom(ctx, scope));
  kept.set(ctx.db, { key, changes, until: Date.now() + KEEP_MS, index });
  return index;
}

export type AssetFilterValues = { kind?: AssetKind; quantum?: QuantumStatus; family?: string; reused?: "true" | "false"; source?: "network" | "imported" | "both"; q?: string };

/** The assets that match, and how many of each kind and status there are before the kind and status filters. */
export function findAssets(index: CbomIndex, filter: AssetFilterValues) {
  const words = filter.q?.toLowerCase();
  const placed = (asset: Asset) => (index.component(asset.ref)?.evidence?.occurrences ?? []).some((item) => `${item.location} ${item.additionalContext ?? ""}`.toLowerCase().includes(words!));
  const from = (asset: Asset) => !filter.source || (filter.source !== "imported" ? asset.network : true) && (filter.source !== "network" ? asset.imports.length > 0 : true);
  const base = index
    .assets()
    .filter(from)
    .filter((asset) => (!filter.family || asset.family === filter.family) && (!filter.reused || asset.reused === (filter.reused === "true")))
    .filter((asset) => !words || `${asset.name} ${asset.type} ${asset.family}`.toLowerCase().includes(words) || placed(asset));
  const count = <T extends string>(values: readonly T[], of: (asset: Asset) => T, list: Asset[]) => Object.fromEntries(values.map((value) => [value, list.filter((asset) => of(asset) === value).length])) as Record<T, number>;
  const inKind = base.filter((asset) => !filter.kind || asset.kind === filter.kind);
  const inQuantum = base.filter((asset) => !filter.quantum || asset.quantum === filter.quantum);
  return {
    items: inKind.filter((asset) => !filter.quantum || asset.quantum === filter.quantum),
    counts: { kinds: count(ASSET_KINDS, (asset) => asset.kind, inQuantum), quantum: count(QUANTUM_STATUSES, (asset) => asset.quantum, inKind), reused: inKind.filter((asset) => asset.reused).length },
    /** Of every asset, whatever the filters: how many came from an imported CBOM, and how many of those a crypto scan saw too. */
    sources: { imported: index.assets().filter((asset) => asset.imports.length > 0).length, both: index.assets().filter((asset) => asset.network && asset.imports.length > 0).length },
    families: [...new Set(index.assets().map((asset) => asset.family).filter(Boolean))].sort(byName),
  };
}

const LIST_MAX = 500;

/** One asset: where it is, what it uses, what uses it down to the devices, what is wrong with it, and what stops working without it. */
export function assetDetail(ctx: AppContext, index: CbomIndex, ref: string) {
  const component = index.component(ref);
  const asset = index.asset(ref);
  if (!component || !asset) return null;
  const brief = (item: string) => {
    const found = index.component(item)!;
    const known = index.asset(item);
    return { ref: item, name: found.name, kind: known?.kind ?? "device", type: known?.type ?? (found.type === "application" ? "Imported CBOM" : "Device"), quantum: known?.quantum ?? null };
  };
  const all = places(index);
  const effect = asset.kind === "algorithm" ? without(index, ref, all) : [];
  const findings = (index.bom.vulnerabilities ?? [])
    .filter((item) => item.affects.some((each) => each.ref === ref))
    .map((item) => ({ rule: item.id, title: item.description, severity: item.ratings[0]?.severity ?? "", fix: item.recommendation }));
  return {
    asset,
    facts: facts(component),
    places: (component.evidence?.occurrences ?? []).slice(0, LIST_MAX).map((item) => ({ location: item.location, context: item.additionalContext ?? "" })),
    uses: index.uses(ref).slice(0, LIST_MAX).map(brief),
    usedBy: index.usedBy(ref).filter((item) => index.kind(item)).slice(0, LIST_MAX).map(brief),
    devices: index
      .devices(ref)
      .map((item) => ({ ref: item, id: /^device\/(\d+)$/.exec(item) ? Number(item.slice(7)) : null, name: index.component(item)!.name, detail: index.component(item)!.description ?? "" }))
      .sort((a, b) => byNumber(a.name, b.name))
      .slice(0, LIST_MAX),
    findings,
    policies: verdicts(index, ref, ctx.cryptoPolicy.get(), new Date().toISOString().slice(0, 10)),
    /** An algorithm only: turned off everywhere, which of its places keep working and which have nothing in its place. */
    without:
      asset.kind === "algorithm"
        ? { works: effect.filter((item) => item.works).length, breaks: effect.filter((item) => !item.works).length, broken: effect.filter((item) => !item.works).slice(0, LIST_MAX).map((item) => ({ location: item.place.location, device: item.place.device, network: item.place.network, missing: item.missing })) }
        : null,
  };
}

/** What a component's fields say, as names and values a person reads. */
function facts(component: CbomComponent): { name: string; value: string }[] {
  const out: { name: string; value: string }[] = [];
  const add = (name: string, value: unknown) => {
    if (value !== undefined && value !== null && value !== "") out.push({ name, value: String(value) });
  };
  const crypto = component.cryptoProperties ?? {};
  const algorithm = asRecord(crypto.algorithmProperties);
  add("CycloneDX primitive", algorithm.primitive);
  add("Family", algorithm.algorithmFamily);
  add("Parameter set", algorithm.parameterSetIdentifier);
  add("Curve", algorithm.ellipticCurve ?? algorithm.curve);
  add("Mode", algorithm.mode);
  add("Classical security", algorithm.classicalSecurityLevel === undefined ? undefined : `${String(algorithm.classicalSecurityLevel)} bits`);
  add("NIST quantum security category", algorithm.nistQuantumSecurityLevel === undefined ? undefined : algorithm.nistQuantumSecurityLevel === 0 ? "None" : algorithm.nistQuantumSecurityLevel);
  add("OID", crypto.oid);
  const cert = asRecord(crypto.certificateProperties);
  add("Subject", cert.subjectName);
  add("Issuer", cert.issuerName);
  add("Serial number", cert.serialNumber);
  add("Valid from", cert.notValidBefore);
  add("Valid until", cert.notValidAfter);
  add("SHA-256 fingerprint", asRecord(cert.fingerprint).content);
  const material = asRecord(crypto.relatedCryptoMaterialProperties);
  add("Size", material.size === undefined ? undefined : `${String(material.size)} bits`);
  add("SHA-256 fingerprint", asRecord(material.fingerprint).content);
  const names: Record<string, string> = { certificates: "Certificates that hold it", sshFingerprint: "SSH fingerprint", service: "Service", network: "Network", device: "Device", software: "Software", starttls: "STARTTLS", chosen: "Chosen proposal", firstSeen: "First seen", lastSeen: "Last seen", match: "Match with the gateway", commonProposal: "Common proposal" };
  for (const [key, label] of Object.entries(names)) add(label, propertyOf(component, key));
  return out;
}

const assetsCsv = (index: CbomIndex, assets: Asset[]) =>
  toCsv(
    ["Asset", "Kind", "Type", "Family", "Quantum status", "Strength (bits)", "Places", "Used by", "Reused", "On the network", "Imported CBOMs", "Seen at", "Reference"],
    assets.map((asset) => [asset.name, asset.kind, asset.type, asset.family, asset.quantum, asset.strength, asset.places, asset.usedBy, asset.reused, asset.network, asset.imports.map((item) => item.name).join(", "), (index.component(asset.ref)?.evidence?.occurrences ?? []).map((item) => item.location).join(" "), asset.ref]),
  );

function reportSummary(report: PolicyReport) {
  const { places: _places, issues, imports, ...rest } = report;
  return { ...rest, imports: { total: imports.length, fails: imports.filter((item) => !item.meets).length }, issues: { disallowed: issues.filter((item) => item.status === "disallowed").length, unapproved: issues.filter((item) => item.status === "unapproved").length, deprecated: issues.filter((item) => item.status === "deprecated").length } };
}

/** Every policy, over one index, on each day it is asked about. */
export function policySummaries(ctx: AppContext, index: CbomIndex) {
  const own = ctx.cryptoPolicy.get();
  const all = places(index);
  const days = policyDays();
  return POLICIES.map((policy) => {
    const configured = policy.id !== "own" || hasRules(own);
    // An administrator's own rules have no dates: what they ask, they ask today.
    const on = policy.id === "own" ? days.slice(0, 1) : days;
    return {
      ...policy,
      configured,
      days: on.map((day) => {
        const report = reportSummary(evaluate(index, policy.id, own, day.at, all));
        return { label: day.label, ...report, pass: configured && report.pass };
      }),
    };
  });
}

/** One policy on one day: what it does not accept, and each place that matches, the worst first. */
export function policyDetail(ctx: AppContext, index: CbomIndex, id: PolicyId, filter: { at?: string; state?: "meets" | "partly" | "fails" | "deprecated"; q?: string }) {
  const own = ctx.cryptoPolicy.get();
  const configured = id !== "own" || hasRules(own);
  const at = filter.at ?? new Date().toISOString().slice(0, 10);
  const report = evaluate(index, id, own, at);
  const words = filter.q?.toLowerCase();
  const order = ["fails", "partly", "meets"];
  const items = report.places
    .filter((item) => !filter.state || (filter.state === "deprecated" ? item.deprecated.length > 0 : item.state === filter.state))
    .filter((item) => !words || [item.place.location, item.place.device, item.place.network, item.place.service, ...item.missing, ...item.turnOff].join(" ").toLowerCase().includes(words))
    .sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state))
    .map(({ place, ...rest }) => ({ location: place.location, network: place.network, device: place.device, service: place.service, protocol: place.protocol, ...rest }));
  return { policy: { ...POLICIES.find((policy) => policy.id === id)!, configured }, at, pass: configured && report.pass, counts: report.counts, issues: report.issues, imports: report.imports, items };
}

export type PlanFilterValues = { site?: string; step?: StepId; platform?: string; only?: "exposed" | "priority" | "now" | "done"; q?: string };

/** The migration plan of these networks, with the endpoints that match; its counts are of them all. */
export function findPlan(ctx: AppContext, networks: CbomNetworks, filter: PlanFilterValues = {}): MigrationPlan {
  const plan = buildPlan(ctx.db, ctx.crypto, ctx.cryptoPlan, new Set(networks.map((network) => network.id)), {
    quantumYear: ctx.cryptoPolicy.get().quantumYear,
    site: filter.site,
    identified: ctx.aiStore.accepted(),
  });
  const { step, platform, only } = filter;
  const words = filter.q?.toLowerCase();
  const items = plan.items
    .filter((item) => !step || item.steps.some((each) => each.id === step))
    .filter((item) => platform === undefined || item.platform === platform)
    .filter((item) => !only || (only === "exposed" ? item.exposed : only === "priority" ? item.priority : only === "now" ? item.steps.some((each) => each.by === null) : isDone(item)))
    .filter((item) => !words || [item.location, item.service, item.networkName, item.device?.name, item.device?.vendor, item.device?.model, item.device?.osVersion, item.identified?.vendor, item.identified?.product, item.identified?.operatingSystem].join(" ").toLowerCase().includes(words));
  return { ...plan, items };
}

function sendCbom(res: Response, cbom: Cbom, specVersion: "1.6" | "1.7", name: string): void {
  res.setHeader("Content-Type", `application/vnd.cyclonedx+json; version=${specVersion}`);
  res.setHeader("Content-Disposition", `attachment; filename="nerdpoll-cbom-${name.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 80)}.cdx.json"`);
  res.send(`${JSON.stringify(specVersion === "1.6" ? toCycloneDx16(cbom) : cbom, null, 2)}\n`);
}

type CompareFilter = { from: number; to: number | "now"; change?: AssetChange["change"]; kind?: AssetKind; quantum?: QuantumStatus; q?: string };

/** Two snapshots of one network, or one and now: what differs, and each in numbers. */
export function compareSnapshots(ctx: AppContext, filter: CompareFilter) {
  const whole = (id: number) => {
    const snapshot = ctx.cryptoSnapshots.byId(id) ?? httpFail("not_found", `Snapshot ${id} not found.`);
    const bom = ctx.cryptoSnapshots.bom(id) ?? httpFail("conflict", `Only the counts of the snapshot of ${snapshot.takenAt.slice(0, 10)} are kept: it is too old to compare.`);
    return { snapshot, index: new CbomIndex(bom) };
  };
  const before = whole(filter.from);
  const { networkId, networkName } = before.snapshot;
  const after = filter.to === "now" ? null : whole(filter.to);
  if (after && after.snapshot.networkId !== networkId) httpFail("invalid", "Both snapshots must be of the same network.");
  const now = after ? null : new CbomIndex(currentCbom(ctx, [{ id: networkId, name: networkName }]));
  const all = compare(before.index, after ? after.index : now!);
  const words = filter.q?.toLowerCase();
  const items = all
    .filter((item) => (!filter.kind || item.kind === filter.kind) && (!filter.quantum || item.quantum === filter.quantum))
    .filter((item) => !words || [item.name, item.type, ...item.placesAdded, ...item.placesGone, ...item.usesAdded, ...item.usesGone].join(" ").toLowerCase().includes(words));
  const count = (change: AssetChange["change"]) => items.filter((item) => item.change === change).length;
  return {
    network: { id: networkId, name: networkName },
    from: before.snapshot,
    to: after?.snapshot ?? null,
    /** Now in numbers, where it is now that `from` is compared with. */
    now: now ? countsOf(now, ctx.cryptoPolicy.get(), new Date().toISOString().slice(0, 10)) : null,
    counts: { added: count("added"), changed: count("changed"), gone: count("gone") },
    items: items.filter((item) => !filter.change || item.change === filter.change),
  };
}

const changesCsv = (items: AssetChange[]) =>
  toCsv(
    ["Change", "Asset", "Kind", "Type", "Quantum status", "Places added", "Places gone", "Now uses", "No longer uses", "Reference"],
    items.map((item) => [item.change, item.name, item.kind, item.type, item.quantum, item.placesAdded.join(" "), item.placesGone.join(" "), item.usesAdded.join(", "), item.usesGone.join(", "), item.ref]),
  );

/** /api/crypto/cbom, /policy, and /plan: the bill of materials and what it is read for (#185 to #187). */
export function cbomRoutes(ctx: AppContext): Router {
  const router = Router();
  
  router.get(
    "/cbom",
    route((req, res) => {
      const query = parseWith(CbomQuery, req.query);
      const networks = cbomNetworks(ctx, query.networkIds);
      const imports = query.imports === "true";
      const cbom = imports ? joinedCbom(ctx, query) : currentCbom(ctx, networks, query.site);
      ctx.audit.record(req, "crypto.export", networks.length === 1 ? String(networks[0]!.id) : "", `CBOM ${query.specVersion}, ${networks.length} network${networks.length === 1 ? "" : "s"}${imports ? ", with imported CBOMs" : ""}`);
      sendCbom(res, cbom, query.specVersion, networks.length === 1 ? networks[0]!.name : "networks");
    }),
  );

  router.get(
    "/cbom/assets",
    route((req, res) => {
      const { page, pageSize, networkIds, site, ...filter } = parseWith(AssetQuery, req.query);
      const { items, ...found } = findAssets(cbomIndex(ctx, { networkIds, site }), filter);
      res.json({ items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length, page, pageSize, ...found, withoutDevice: leftOut(ctx, { networkIds, site }) });
    }),
  );

  router.get(
    "/cbom/assets.csv",
    route((req, res) => {
      const { networkIds, site, ...filter } = parseWith(AssetCsvQuery, req.query);
      const index = cbomIndex(ctx, { networkIds, site });
      const items = findAssets(index, filter).items.slice(0, EXPORT_MAX);
      ctx.audit.record(req, "crypto.export", "", `CBOM assets, ${items.length} rows`);
      sendCsv(res, "nerdpoll-cbom-assets.csv", assetsCsv(index, items));
    }),
  );

  /** `ref` is a bom-ref, which has slashes, so it is a query and not part of the path. */
  router.get(
    "/cbom/asset",
    route((req, res) => {
      const { ref, ...scope } = parseWith(AssetRefQuery, req.query);
      res.json(assetDetail(ctx, cbomIndex(ctx, scope), ref) ?? httpFail("not_found", "No asset has this reference. It may have gone since the last crypto scan."));
    }),
  );

  /** Of one network, its snapshots; without one, each network's newest. */
  router.get(
    "/cbom/snapshots",
    route((req, res) => {
      const { networkId } = parseWith(SnapshotsQuery, req.query);
      if (networkId !== undefined) cbomNetworks(ctx, String(networkId));
      res.json({ items: networkId === undefined ? ctx.cryptoSnapshots.latest() : ctx.cryptoSnapshots.list(networkId) });
    }),
  );

  router.post(
    "/cbom/snapshots",
    requireAdmin,
    route((req, res) => {
      const { networkId, label } = parseWith(SnapshotBody, req.body);
      const network = cbomNetworks(ctx, String(networkId))[0]!;
      if (ctx.cryptoSnapshots.takenCount(networkId) >= TAKEN_MAX) httpFail("conflict", `${network.name} has ${TAKEN_MAX} snapshots that people took. Delete one first.`);
      const snapshot = ctx.cryptoHistory.take({ id: network.id, name: network.name }, req.auth!.user.username, label);
      ctx.audit.record(req, "crypto.snapshot", network.name, label);
      res.status(201).json({ snapshot });
    }),
  );

  router.delete(
    "/cbom/snapshots/:id",
    requireAdmin,
    route((req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const snapshot = ctx.cryptoSnapshots.byId(id) ?? httpFail("not_found", `Snapshot ${id} not found.`);
      ctx.cryptoSnapshots.delete(id);
      ctx.audit.record(req, "crypto.snapshot_delete", snapshot.networkName, `${snapshot.takenAt}${snapshot.label ? `, ${snapshot.label}` : ""}`);
      res.json({ ok: true });
    }),
  );

  router.get(
    "/cbom/snapshots/:id/cbom",
    route((req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const { specVersion } = parseWith(SnapshotCbomQuery, req.query);
      const snapshot = ctx.cryptoSnapshots.byId(id) ?? httpFail("not_found", `Snapshot ${id} not found.`);
      const bom = ctx.cryptoSnapshots.bom(id) ?? httpFail("conflict", "Only this snapshot's counts are kept: it is too old to download.");
      ctx.audit.record(req, "crypto.export", String(snapshot.networkId), `CBOM ${specVersion} of ${snapshot.takenAt}`);
      sendCbom(res, bom, specVersion, `${snapshot.networkName}-${snapshot.takenAt.slice(0, 10)}`);
    }),
  );

  router.get(
    "/cbom/compare",
    route((req, res) => {
      const { page, pageSize, ...filter } = parseWith(CompareQuery, req.query);
      const { items, ...found } = compareSnapshots(ctx, filter);
      res.json({ ...found, items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length, page, pageSize });
    }),
  );

  router.get(
    "/cbom/compare.csv",
    route((req, res) => {
      const items = compareSnapshots(ctx, parseWith(CompareCsvQuery, req.query)).items.slice(0, EXPORT_MAX);
      ctx.audit.record(req, "crypto.export", "", `CBOM changes, ${items.length} rows`);
      sendCsv(res, "nerdpoll-cbom-changes.csv", changesCsv(items));
    }),
  );

  router.get(
    "/cbom/imports",
    route((_req, res) => {
      res.json({ items: ctx.cryptoImports.list() });
    }),
  );

  /** The body is the CycloneDX file itself, so a pipeline can send what its scanner wrote. */
  router.post(
    "/cbom/imports",
    requireAdmin,
    express.json({ limit: IMPORT_BYTES, strict: true }),
    route((req, res) => {
      const { name, deviceId } = parseWith(ImportQuery, req.query);
      if (typeof deviceId === "number" && !ctx.db.get("SELECT 1 FROM devices WHERE id = ?", [deviceId])) httpFail("not_found", "Device not found.");
      if (!ctx.cryptoImports.byName(name) && ctx.cryptoImports.count() >= IMPORTS_MAX) httpFail("conflict", `${IMPORTS_MAX} CBOMs are imported, which is the most. Delete one first.`);
      let bom;
      try {
        bom = readBom(req.body);
      } catch (error) {
        if (error instanceof ImportError) httpFail("invalid", error.message);
        throw error;
      }
      const { item, replaced } = ctx.cryptoImports.put(name, deviceId === "none" ? null : deviceId, bom, req.auth!.user.username);
      ctx.audit.record(req, "crypto.import", item.name, `${replaced ? "replaced" : "added"}, ${item.assets} assets, CycloneDX ${item.specVersion}${item.device ? `, for ${item.device.name}` : ""}`);
      res.status(replaced ? 200 : 201).json({ import: item, replaced });
    }),
  );

  router.put(
    "/cbom/imports/:id",
    requireAdmin,
    route((req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const { name, deviceId } = parseWith(ImportBody, req.body);
      if (!ctx.cryptoImports.byId(id)) httpFail("not_found", "Imported CBOM not found.");
      const other = ctx.cryptoImports.byName(name);
      if (other && other.id !== id) httpFail("conflict", `Another imported CBOM is named ${other.name}.`);
      if (deviceId !== null && !ctx.db.get("SELECT 1 FROM devices WHERE id = ?", [deviceId])) httpFail("not_found", "Device not found.");
      ctx.cryptoImports.update(id, { name, deviceId });
      const item = ctx.cryptoImports.byId(id)!;
      ctx.audit.record(req, "crypto.import_update", item.name, item.device ? `for ${item.device.name}` : "for no device");
      res.json({ import: item });
    }),
  );

  router.delete(
    "/cbom/imports/:id",
    requireAdmin,
    route((req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const item = ctx.cryptoImports.byId(id) ?? httpFail("not_found", "Imported CBOM not found.");
      ctx.cryptoImports.delete(id);
      ctx.audit.record(req, "crypto.import_delete", item.name, `${item.assets} assets`);
      res.json({ ok: true });
    }),
  );

  router.get(
    "/policy",
    route((_req, res) => {
      const policy = ctx.cryptoPolicy.get();
      res.json({ policy, configured: hasRules(policy) });
    }),
  );

  router.put(
    "/policy",
    requireAdmin,
    route((req, res) => {
      const policy = ctx.cryptoPolicy.update(parseWith(OwnPolicySchema.partial(), req.body));
      ctx.audit.record(req, "crypto.policy", "", JSON.stringify(policy).slice(0, 500));
      res.json({ policy, configured: hasRules(policy) });
    }),
  );

  router.get(
    "/cbom/policies",
    route((req, res) => {
      const scope = parseWith(PoliciesQuery, req.query);
      res.json({ policies: policySummaries(ctx, cbomIndex(ctx, scope)), withoutDevice: leftOut(ctx, scope) });
    }),
  );

  router.get(
    "/cbom/policies/:id",
    route((req, res) => {
      const id: PolicyId = parseWith(PolicyParam, req.params.id);
      const { networkIds, site, at, state, q, page, pageSize } = parseWith(PolicyQuery, req.query);
      const { items, ...report } = policyDetail(ctx, cbomIndex(ctx, { networkIds, site }), id, { at, state, q });
      res.json({ ...report, items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length, page, pageSize });
    }),
  );

  router.get(
    "/plan",
    route((req, res) => {
      const { page, pageSize, networkIds, ...filter } = parseWith(PlanQuery, req.query);
      const { items, ...plan } = findPlan(ctx, cbomNetworks(ctx, networkIds), filter);
      res.json({ ...plan, items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length, page, pageSize, withoutDevice: leftOut(ctx, { networkIds, site: filter.site }) });
    }),
  );

  router.get(
    "/plan.csv",
    route((req, res) => {
      const { networkIds, ...filter } = parseWith(PlanCsvQuery, req.query);
      const items = findPlan(ctx, cbomNetworks(ctx, networkIds), filter).items.slice(0, EXPORT_MAX);
      const endpoints = new Map(ctx.crypto.endpoints({}, 0, Number.MAX_SAFE_INTEGER).items.map((endpoint) => [endpoint.id, endpoint]));
      ctx.audit.record(req, "crypto.export", "", `migration plan, ${items.length} rows`);
      sendCsv(res, "nerdpoll-migration-plan.csv", planCsv(items, (id) => endpoints.get(id)));
    }),
  );

  router.get(
    "/plan/settings",
    route((_req, res) => {
      res.json(ctx.cryptoPlan.settings());
    }),
  );

  router.put(
    "/plan/networks/:id",
    requireAdmin,
    route((req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const network = ctx.networks.byId(id);
      if (!network || network.kind !== "devices") httpFail("not_found", "Network not found, or it is not a network of devices.");
      const value = parseWith(NetworkPlanBody, req.body);
      ctx.cryptoPlan.setNetwork(id, value);
      ctx.audit.record(req, "crypto.plan", network!.name, `${value.priority ? "priority system" : "not a priority system"}, data secret for ${value.secretYears} years`);
      res.json(ctx.cryptoPlan.settings());
    }),
  );

  router.put(
    "/plan/devices/:id",
    requireAdmin,
    route((req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const name = ctx.db.get<{ name: string }>("SELECT COALESCE(NULLIF(sys_name, ''), NULLIF(hostname, ''), management_ip) AS name FROM devices WHERE id = ?", [id])?.name ?? httpFail("not_found", "Device not found.");
      const value = parseWith(DevicePlanBody, req.body);
      ctx.cryptoPlan.setDevice(id, value);
      ctx.audit.record(req, "crypto.plan", name, value.priority === null && value.secretYears === null ? "as its network" : `${value.priority === null ? "priority as its network" : value.priority ? "priority system" : "not a priority system"}, data ${value.secretYears === null ? "as its network" : `secret for ${value.secretYears} years`}`);
      res.json(ctx.cryptoPlan.settings());
    }),
  );

  return router;
}
