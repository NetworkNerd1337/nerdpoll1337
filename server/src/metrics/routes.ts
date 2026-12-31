import { Router } from "express";
import { z } from "zod";
import type { AppContext } from "../context.js";
import { parseWith, route } from "../http.js";
import { cryptoFindings } from "../crypto/findings.js";
import { METRICS_CONTENT_TYPE } from "./metrics.js";

/** GET /api/metrics (#50): the Prometheus text format, for any signed-in user or API token. */
export function metricsRoutes(ctx: AppContext): Router {
  const router = Router();

  router.get(
    "/",
    route((req, res) => {
      parseWith(z.object({}).strict(), req.query);
      res.setHeader("Content-Type", METRICS_CONTENT_TYPE);
      const expiringDays = ctx.settings.get().cryptoExpiryWarningDays;
      res.send(ctx.metrics.render(ctx.db, ctx.config, { findings: (networkId) => cryptoFindings(ctx.db, ctx.crypto, { networkId }, { expiringDays, acceptances: ctx.acceptances }).counts }, ctx.cluster.active, ctx.cluster.metrics(), ctx.https.status(), ctx.messages.status()));
    }),
  );

  return router;
}
