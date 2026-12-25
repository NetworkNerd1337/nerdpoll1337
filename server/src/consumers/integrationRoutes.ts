/**
 * Ready-made outputs other tools read (#75). Each route answers in the
 * tool's own format and is for any signed-in user, so a viewer API token
 * works. The caller reads them: they send nothing anywhere.
 */
import { Router } from "express";
import { z } from "zod";
import type { AppContext } from "../context.js";
import { httpFail, parseWith, route } from "../http.js";
import { ansibleInventory } from "./ansible.js";
import { prometheusTargets } from "./prometheus.js";

export const PrometheusQuery = z
  .object({
    networkId: z.coerce.number().int().positive().optional(),
    status: z.enum(["up", "reachable", "unreachable"]).optional(),
    vendor: z.string().trim().min(1).max(100).optional(),
    omitStale: z
      .enum(["true", "false"])
      .transform((value) => value === "true")
      .default(false),
  })
  .strict();

export const AnsibleQuery = z
  .object({
    networkId: z.coerce.number().int().positive().optional(),
    status: z.enum(["up", "reachable", "unreachable"]).optional(),
    omitStale: z
      .enum(["true", "false"])
      .transform((value) => value === "true")
      .default(false),
  })
  .strict();

export function integrationRoutes(ctx: AppContext): Router {
  const router = Router();

  // Prometheus HTTP service discovery: 200 and application/json always, [] when nothing matches.
  router.get(
    "/prometheus",
    route((req, res) => {
      const query = parseWith(PrometheusQuery, req.query);
      if (query.networkId !== undefined && !ctx.networks.byId(query.networkId)) httpFail("not_found", "Network not found.");
      res.json(prometheusTargets(ctx.db, query));
    }),
  );

  // Ansible dynamic inventory: what an inventory script prints for --list, with _meta.hostvars.
  router.get(
    "/ansible",
    route((req, res) => {
      const query = parseWith(AnsibleQuery, req.query);
      if (query.networkId !== undefined && !ctx.networks.byId(query.networkId)) httpFail("not_found", "Network not found.");
      res.json(ansibleInventory(ctx.db, query));
    }),
  );

  return router;
}
