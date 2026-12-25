/**
 * NetBox outputs (#75): configuration, so every route is admin-only. The API
 * never returns a connection's token, only whether one is set.
 */
import { Router } from "express";
import { z } from "zod";
import { requireAdmin } from "../auth/middleware.js";
import type { AppContext } from "../context.js";
import { httpFail, parseWith, route } from "../http.js";

const IdParam = z.coerce.number().int().positive();

export const NetboxBody = z
  .object({
    name: z.string().trim().min(1).max(80),
    /** Required to create. Empty on update keeps the stored address. */
    url: z.string().trim().max(2000).default(""),
    /** Required to create. Empty on update keeps the stored token. */
    token: z.string().trim().max(400).default(""),
    allowHttp: z.boolean().default(false),
    enabled: z.boolean().default(true),
    syncAfterScans: z.boolean().default(true),
    /** Every network, including ones added later. Otherwise networkIds. */
    allNetworks: z.boolean().default(true),
    networkIds: z.array(z.number().int().positive()).max(200).default([]),
    /** Delete a NetBox device NerdPoll created once a network's Remove after removed it. */
    deleteRemoved: z.boolean().default(false),
  })
  .strict();

export const NoBody = z.object({}).strict();

export function netboxRoutes(ctx: AppContext): Router {
  const router = Router();
  router.use(requireAdmin);

  router.get(
    "/",
    route((_req, res) => {
      res.json({ items: ctx.netbox.list().map((row) => ctx.netbox.toPublic(row)) });
    }),
  );

  router.get(
    "/:id",
    route((req, res) => {
      const row = ctx.netbox.byId(parseWith(IdParam, req.params.id)) ?? httpFail("not_found", "NetBox connection not found.");
      res.json({ connection: ctx.netbox.toPublic(row) });
    }),
  );

  router.post(
    "/",
    route((req, res) => {
      const row = ctx.netbox.create(parseWith(NetboxBody, req.body));
      ctx.audit.record(req, "netbox.create", row.name, row.base_url);
      res.status(201).json({ connection: ctx.netbox.toPublic(row) });
    }),
  );

  router.put(
    "/:id",
    route((req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const { row, changed } = ctx.netbox.update(id, parseWith(NetboxBody, req.body));
      ctx.audit.record(req, "netbox.update", row.name, changed.join(", "));
      res.json({ connection: ctx.netbox.toPublic(row) });
    }),
  );

  router.delete(
    "/:id",
    route((req, res) => {
      const row = ctx.netbox.delete(parseWith(IdParam, req.params.id));
      ctx.audit.record(req, "netbox.delete", row.name);
      res.json({ ok: true });
    }),
  );

  router.post(
    "/:id/test",
    route(async (req, res) => {
      const id = parseWith(IdParam, req.params.id);
      parseWith(NoBody, req.body ?? {});
      const result = await ctx.netbox.test(id);
      res.json({ ...result, connection: ctx.netbox.toPublic(ctx.netbox.byId(id)!) });
    }),
  );

  router.post(
    "/:id/dry-run",
    route(async (req, res) => {
      const id = parseWith(IdParam, req.params.id);
      parseWith(NoBody, req.body ?? {});
      const report = await ctx.netbox.run(id, true);
      res.json({ ...report, connection: ctx.netbox.toPublic(ctx.netbox.byId(id)!) });
    }),
  );

  router.post(
    "/:id/sync",
    route(async (req, res) => {
      const id = parseWith(IdParam, req.params.id);
      parseWith(NoBody, req.body ?? {});
      const report = await ctx.netbox.run(id, false);
      ctx.audit.record(req, "netbox.sync", ctx.netbox.byId(id)?.name ?? String(id), report.message.slice(0, 200));
      res.json({ ...report, connection: ctx.netbox.toPublic(ctx.netbox.byId(id)!) });
    }),
  );

  return router;
}
