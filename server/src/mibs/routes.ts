import { Router } from "express";
import { z } from "zod";
import { requireOperator } from "../auth/middleware.js";
import type { AppContext } from "../context.js";
import { httpFail, parseWith, route } from "../http.js";
import { ENTERPRISES } from "./vendors.js";

export const ImportBody = z
  .object({
    fileName: z.string().trim().min(1).max(200),
    source: z.string().min(1).max(2 * 1024 * 1024),
  })
  .strict();
const IdParam = z.coerce.number().int().positive();
export const TranslateQuery = z.object({ oid: z.string().trim().min(1).max(512).optional(), name: z.string().trim().min(1).max(256).optional() }).strict();

export function mibRoutes(ctx: AppContext): Router {
  const router = Router();

  router.get(
    "/",
    route((_req, res) => {
      res.json({
        items: ctx.mibs.list().map((row) => ctx.mibs.toPublic(row)),
        modules: ctx.mibs.moduleNames(),
      });
    }),
  );

  router.get(
    "/vendors",
    route((_req, res) => {
      res.json({
        items: Object.entries(ENTERPRISES)
          .map(([enterprise, vendor]) => ({ enterprise: Number(enterprise), vendor, oid: `1.3.6.1.4.1.${enterprise}` }))
          .sort((a, b) => a.vendor.localeCompare(b.vendor)),
      });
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

  router.get(
    "/:id/source",
    route((req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const row = ctx.mibs.list().find((mib) => mib.id === id) ?? httpFail("not_found", "MIB not found.");
      res.type("text/plain").send(row.source);
    }),
  );

  router.post(
    "/",
    requireOperator,
    route((req, res) => {
      const body = parseWith(ImportBody, req.body);
      const row = ctx.mibs.import(body.fileName, body.source, req.auth!.user.username);
      ctx.audit.record(req, "mib.import", row.module_name, `${row.object_count} objects`);
      ctx.devices.refreshProductNames((oid) => ctx.mibs.productName(oid));
      res.status(201).json({ mib: ctx.mibs.toPublic(row) });
    }),
  );

  router.delete(
    "/:id",
    requireOperator,
    route((req, res) => {
      const row = ctx.mibs.delete(parseWith(IdParam, req.params.id));
      ctx.audit.record(req, "mib.delete", row.module_name);
      ctx.devices.refreshProductNames((oid) => ctx.mibs.productName(oid));
      res.json({ ok: true });
    }),
  );

  return router;
}
