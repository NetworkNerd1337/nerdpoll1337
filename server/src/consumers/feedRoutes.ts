/**
 * HTTP feeds (#73): configuration, so every route is admin-only. The API never
 * returns a feed's address or secret, only the address's origin and whether a
 * secret is set.
 */
import { Router } from "express";
import { z } from "zod";
import { requireAdmin } from "../auth/middleware.js";
import type { AppContext } from "../context.js";
import { httpFail, parseWith, route } from "../http.js";

const IdParam = z.coerce.number().int().positive();

export const FeedBody = z
  .object({
    name: z.string().trim().min(1).max(80),
    /** Required to create. Empty on update keeps the stored address. */
    url: z.string().trim().max(2000).default(""),
    /** Empty keeps the stored secret. */
    secret: z.string().max(200).default(""),
    clearSecret: z.boolean().default(false),
    /** Every network, including ones added later. Otherwise networkIds. */
    allNetworks: z.boolean().default(true),
    networkIds: z.array(z.number().int().positive()).max(200).default([]),
    allowHttp: z.boolean().default(false),
    enabled: z.boolean().default(true),
    sendAfterScans: z.boolean().default(true),
    omitStale: z.boolean().default(false),
  })
  .strict();

export const SendBody = z
  .object({
    /** One network the feed takes. Omitted: every network it takes. */
    networkId: z.number().int().positive().optional(),
  })
  .strict();

export function feedRoutes(ctx: AppContext): Router {
  const router = Router();
  router.use(requireAdmin);

  router.get(
    "/",
    route((_req, res) => {
      res.json({ items: ctx.feeds.list().map((row) => ctx.feeds.toPublic(row)) });
    }),
  );

  router.get(
    "/:id",
    route((req, res) => {
      const row = ctx.feeds.byId(parseWith(IdParam, req.params.id)) ?? httpFail("not_found", "Feed not found.");
      res.json({ feed: ctx.feeds.toPublic(row) });
    }),
  );

  router.post(
    "/",
    route((req, res) => {
      const row = ctx.feeds.create(parseWith(FeedBody, req.body));
      ctx.audit.record(req, "feed.create", row.name, row.url_origin);
      res.status(201).json({ feed: ctx.feeds.toPublic(row) });
    }),
  );

  router.put(
    "/:id",
    route((req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const { row, changed } = ctx.feeds.update(id, parseWith(FeedBody, req.body));
      ctx.audit.record(req, "feed.update", row.name, changed.join(", "));
      res.json({ feed: ctx.feeds.toPublic(row) });
    }),
  );

  router.delete(
    "/:id",
    route((req, res) => {
      const row = ctx.feeds.delete(parseWith(IdParam, req.params.id));
      ctx.audit.record(req, "feed.delete", row.name);
      res.json({ ok: true });
    }),
  );

  router.post(
    "/:id/test",
    route(async (req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const result = await ctx.feeds.test(id);
      ctx.audit.record(req, "feed.test", ctx.feeds.byId(id)?.name ?? String(id), result.ok ? "delivered" : "not delivered");
      res.json({ ...result, feed: ctx.feeds.toPublic(ctx.feeds.byId(id)!) });
    }),
  );

  router.post(
    "/:id/send",
    route(async (req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const body = parseWith(SendBody, req.body ?? {});
      const result = await ctx.feeds.sendNow(id, body.networkId);
      const delivered = result.deliveries.filter((delivery) => delivery.status === "delivered").length;
      ctx.audit.record(req, "feed.send", ctx.feeds.byId(id)?.name ?? String(id), `${delivered}/${result.deliveries.length} networks`);
      res.json({ ...result, feed: ctx.feeds.toPublic(ctx.feeds.byId(id)!) });
    }),
  );

  router.get(
    "/:id/deliveries",
    route((req, res) => {
      res.json({ items: ctx.feeds.deliveries(parseWith(IdParam, req.params.id)) });
    }),
  );

  return router;
}
