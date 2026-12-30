/**
 * Webhook endpoints (#42): configuration, so every route is admin-only. The
 * API never returns an endpoint's URL or secret, only the URL's origin and
 * whether a secret is set.
 */
import { Router } from "express";
import { z } from "zod";
import { requireAdmin } from "../auth/middleware.js";
import type { AppContext } from "../context.js";
import { httpFail, parseWith, route } from "../http.js";
import { WEBHOOK_EVENTS } from "./events.js";
import { WEBHOOK_FORMATS } from "./payload.js";

const IdParam = z.coerce.number().int().positive();

export const WebhookBody = z
  .object({
    name: z.string().trim().min(1).max(80),
    /** Required to create. Empty on update keeps the stored address. */
    url: z.string().trim().max(2000).default(""),
    format: z.enum(WEBHOOK_FORMATS).default("json"),
    events: z
      .array(z.enum(WEBHOOK_EVENTS))
      .min(1, "Choose at least one event.")
      .max(WEBHOOK_EVENTS.length)
      .transform((events) => [...new Set(events)]),
    /** Empty keeps the stored secret. */
    secret: z.string().max(200).default(""),
    clearSecret: z.boolean().default(false),
    allowHttp: z.boolean().default(false),
    /** Whose events it gets (#272). Each left out: as it is, and for a new endpoint, everything. */
    allNetworks: z.boolean().optional(),
    networkIds: z.array(z.number().int().positive()).max(200).optional(),
    sites: z.array(z.string().trim().min(1).max(80)).max(200).optional(),
    enabled: z.boolean().default(true),
  })
  .strict();

export function webhookRoutes(ctx: AppContext): Router {
  const router = Router();
  router.use(requireAdmin);

  router.get(
    "/",
    route((_req, res) => {
      res.json({ items: ctx.webhooks.list().map((row) => ctx.webhooks.toPublic(row)) });
    }),
  );

  router.get(
    "/:id",
    route((req, res) => {
      const row = ctx.webhooks.byId(parseWith(IdParam, req.params.id)) ?? httpFail("not_found", "Webhook not found.");
      res.json({ webhook: ctx.webhooks.toPublic(row) });
    }),
  );

  router.post(
    "/",
    route((req, res) => {
      const row = ctx.webhooks.create(parseWith(WebhookBody, req.body));
      ctx.audit.record(req, "webhook.create", row.name, row.url_origin);
      res.status(201).json({ webhook: ctx.webhooks.toPublic(row) });
    }),
  );

  router.put(
    "/:id",
    route((req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const { row, changed } = ctx.webhooks.update(id, parseWith(WebhookBody, req.body));
      ctx.audit.record(req, "webhook.update", row.name, changed.join(", "));
      res.json({ webhook: ctx.webhooks.toPublic(row) });
    }),
  );

  router.delete(
    "/:id",
    route((req, res) => {
      const row = ctx.webhooks.delete(parseWith(IdParam, req.params.id));
      ctx.audit.record(req, "webhook.delete", row.name);
      res.json({ ok: true });
    }),
  );

  router.post(
    "/:id/test",
    route(async (req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const result = await ctx.webhooks.test(id);
      ctx.audit.record(req, "webhook.test", ctx.webhooks.byId(id)?.name ?? String(id), result.ok ? "delivered" : "not delivered");
      res.json({ ...result, webhook: ctx.webhooks.toPublic(ctx.webhooks.byId(id)!) });
    }),
  );

  router.get(
    "/:id/deliveries",
    route((req, res) => {
      res.json({ items: ctx.webhooks.deliveries(parseWith(IdParam, req.params.id)) });
    }),
  );

  return router;
}
