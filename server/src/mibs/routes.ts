import express, { Router } from "express";
import { z } from "zod";
import { requireOperator } from "../auth/middleware.js";
import type { AppContext } from "../context.js";
import { httpFail, parseWith, route } from "../http.js";
import { zipOf } from "./archive.js";
import { MAX_MIB_BYTES, MibService } from "./store.js";
import { ENTERPRISES } from "./vendors.js";

/** Room for the JSON around an 8 MB file, whose line ends and quotes take two characters each. */
const BODY_BYTES = "12mb";
/** The routes that read their body themselves, once they know who sent it. */
export const MIB_UPLOAD = /^\/mibs(?:\/(?:check|import))?\/?$/i;

const FileName = z.string().trim().min(1).max(200);
const Source = z.string().min(1).max(MAX_MIB_BYTES);
const Files = z.array(z.object({ fileName: FileName, source: Source }).strict()).min(1).max(500);
const Id = z.number().int().positive();
export const ImportBody = z.object({ fileName: FileName, source: Source, replace: z.boolean().optional() }).strict();
export const CheckBody = z.object({ files: Files }).strict();
export const ImportFilesBody = z.object({ files: Files }).strict();
export const MibIdsBody = z.object({ ids: z.array(Id).min(1).max(10_000) }).strict();
export const VendorBody = z.object({ name: z.string().trim().max(60).regex(/^[^\p{C}]*$/u, "Use letters, digits, and signs only.") }).strict();
export const ArchiveQuery = z.object({ ids: z.string().regex(/^\d{1,15}(?:,\d{1,15})*$/, "Give MIB ids, separated by commas.").max(200_000).optional() }).strict();
const IdParam = z.coerce.number().int().positive();
export const TranslateQuery = z.object({ oid: z.string().trim().min(1).max(512).optional(), name: z.string().trim().min(1).max(256).optional() }).strict();

export function mibRoutes(ctx: AppContext): Router {
  const router = Router();
  const upload = express.json({ limit: BODY_BYTES, strict: true });

  /** Changes the MIBs, then gives the devices their names anew. Returns the devices that got one or another one. */
  const change = <T>(fn: () => T): { result: T; devices: number[] } => {
    const before = new Map(ctx.mibs.vendorNames().map((vendor) => [vendor.enterprise, vendor.name]));
    const result = fn();
    return { result, devices: ctx.devices.nameByMibs((oid) => ctx.mibs.namesOf(oid), before) };
  };

  router.get(
    "/",
    route((_req, res) => {
      res.json({ items: ctx.mibs.list(), modules: ctx.mibs.moduleNames() });
    }),
  );

  router.get(
    "/vendors",
    route((_req, res) => {
      const known = Object.entries(ENTERPRISES).map(([enterprise, vendor]) => ({ enterprise: Number(enterprise), vendor, module: "", given: "" }));
      const named = ctx.mibs.vendorNames().map(({ enterprise, name, module, given }) => ({ enterprise, vendor: name, module, given }));
      res.json({
        items: [...known, ...named].map((item) => ({ ...item, oid: `1.3.6.1.4.1.${item.enterprise}` })).sort((a, b) => a.vendor.localeCompare(b.vendor) || a.enterprise - b.enterprise),
      });
    }),
  );

  router.put(
    "/vendors/:enterprise",
    requireOperator,
    route((req, res) => {
      const enterprise = parseWith(IdParam, req.params.enterprise);
      const { name } = parseWith(VendorBody, req.body);
      const { result, devices } = change(() => ctx.mibs.renameVendor(enterprise, name));
      ctx.audit.record(req, "mib.vendor", `Enterprise ${enterprise}`, `named ${result.name}`);
      res.json({ vendor: result, devices });
    }),
  );

  router.get(
    "/translate",
    route((req, res) => {
      const query = parseWith(TranslateQuery, req.query);
      if (query.oid) {
        res.json(ctx.mibs.translate(query.oid));
        return;
      }
      if (query.name) {
        res.json({ name: query.name, oid: ctx.mibs.resolveName(query.name) });
        return;
      }
      httpFail("invalid", "Give oid or name.");
    }),
  );

  /** The imported files as a .zip, each named after its module. */
  router.get(
    "/archive",
    route(async (req, res) => {
      const { ids } = parseWith(ArchiveQuery, req.query);
      const wanted = ids === undefined ? null : new Set(ids.split(",").map(Number));
      const rows = ctx.mibs.list().filter((mib) => !wanted || wanted.has(mib.id)).map((mib) => ctx.mibs.sourceOf(mib.id));
      if (rows.length === 0) httpFail("not_found", "There is no imported MIB to download.");
      const zip = await zipOf(rows.map((row) => ({ name: `${row.module_name.split(", ")[0]!.replace(/[^\w-]/g, "_")}.mib`, text: row.source })));
      res.type("application/zip").setHeader("Content-Disposition", 'attachment; filename="nerdpoll-mibs.zip"');
      res.send(zip);
    }),
  );

  router.get(
    "/:id/source",
    route((req, res) => {
      res.type("text/plain").send(ctx.mibs.sourceOf(parseWith(IdParam, req.params.id)).source);
    }),
  );

  router.post(
    "/",
    requireOperator,
    upload,
    route((req, res) => {
      const { replace = false, ...file } = parseWith(ImportBody, req.body);
      const { result, devices } = change(() => ctx.mibs.import([file], req.auth!.user.username, replace));
      const mib = ctx.mibs.byId(result.ids[0]!);
      ctx.audit.record(req, "mib.import", mib.moduleName, `${mib.objectCount} objects${result.replaced.length > 0 ? ", replaced the one before" : ""}`);
      res.status(201).json({ mib, devices });
    }),
  );

  router.post(
    "/check",
    requireOperator,
    upload,
    route((req, res) => {
      res.json({ items: ctx.mibs.check(parseWith(CheckBody, req.body).files) });
    }),
  );

  router.post(
    "/import",
    requireOperator,
    upload,
    route((req, res) => {
      const { files } = parseWith(ImportFilesBody, req.body);
      const { result, devices } = change(() => ctx.mibs.import(files, req.auth!.user.username, true));
      const ids = new Set(result.ids);
      const items = ctx.mibs.list().filter((mib) => ids.has(mib.id));
      ctx.audit.record(req, "mib.import", MibService.summary(items.map((mib) => mib.moduleName)), `${items.reduce((sum, mib) => sum + mib.objectCount, 0)} objects${result.replaced.length > 0 ? `, replaced ${MibService.summary(result.replaced)}` : ""}`);
      res.status(201).json({ items, devices });
    }),
  );

  router.post(
    "/impact",
    requireOperator,
    route((req, res) => {
      res.json(ctx.mibs.impact(parseWith(MibIdsBody, req.body).ids));
    }),
  );

  router.post(
    "/delete",
    requireOperator,
    route((req, res) => {
      const { ids } = parseWith(MibIdsBody, req.body);
      const { result } = change(() => ctx.mibs.delete(ids));
      ctx.audit.record(req, "mib.delete", MibService.summary(result));
      res.json({ deleted: result });
    }),
  );

  router.delete(
    "/:id",
    requireOperator,
    route((req, res) => {
      const { result } = change(() => ctx.mibs.delete([parseWith(IdParam, req.params.id)]));
      ctx.audit.record(req, "mib.delete", MibService.summary(result));
      res.json({ ok: true });
    }),
  );

  return router;
}
