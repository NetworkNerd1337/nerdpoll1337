import { Router } from "express";
import { z } from "zod";
import { requireAdmin } from "../auth/middleware.js";
import { checkRows } from "../consumers/checks.js";
import type { AppContext } from "../context.js";
import { cryptoFindings } from "../crypto/findings.js";
import { httpFail, parseWith, route } from "../http.js";
import { ACCEPTANCE_SOURCES, type Acceptable, type AcceptanceSource } from "./store.js";

export const AcceptanceBody = z
  .object({
    source: z.enum(ACCEPTANCE_SOURCES),
    /** The finding's key, as its list gives it. */
    key: z.string().min(1).max(4000),
    reason: z.string().trim().min(1, "Give a reason.").max(500),
    /** The last day it holds, in UTC. Left out or null: until someone stops it. */
    until: z.iso.date().nullable().default(null),
  })
  .strict();

const IdParam = z.coerce.number().int().positive();

/** The finding as it stands now: only what a list holds can be accepted. */
function find(ctx: AppContext, source: AcceptanceSource, key: string): Acceptable | undefined {
  if (source === "crypto") {
    const found = cryptoFindings(ctx.db, ctx.crypto, {}, { expiringDays: ctx.settings.get().cryptoExpiryWarningDays }).items.find((item) => item.key === key);
    // A certificate is of no one network or device: it is accepted wherever it is sent.
    const device = found?.target.kind === "device" || found?.target.kind === "tunnel" ? (found.device?.id ?? null) : null;
    return found && { source, key, label: `${found.title}: ${found.label}`, networkId: found.target.kind === "certificate" ? null : found.networkId, deviceId: device };
  }
  if (source === "config") {
    const found = ctx.configRules.results({ status: "breaks" }).find((item) => item.key === key);
    return found && { source, key, label: `${found.rule.name}: ${found.device.name}`, networkId: null, deviceId: found.device.id };
  }
  // A plan names devices, not NerdPoll's rows of them, so this outlives a device that is found again.
  const found = checkRows(ctx.db, ctx.consumers).rows.find((item) => item.key === key);
  return found && { source, key, label: [found.device, found.subject, found.message].filter(Boolean).join(" "), networkId: null, deviceId: null };
}

/** Accept a finding, or stop accepting it (#273). For administrators; the lists show everyone what is accepted, and why. */
export function acceptanceRoutes(ctx: AppContext): Router {
  const router = Router();

  router.post(
    "/",
    requireAdmin,
    route((req, res) => {
      const { source, key, reason, until } = parseWith(AcceptanceBody, req.body);
      if (until !== null && until < new Date().toISOString().slice(0, 10)) httpFail("invalid", "until: The last day is over. Give today or a later day.");
      const finding = find(ctx, source, key) ?? httpFail("not_found", "This finding is gone. Load the list again.");
      const accepted = ctx.acceptances.accept(finding, { reason, until, by: req.auth!.user.username });
      ctx.audit.record(req, "finding.accept", finding.label, `${reason}${until ? `, until ${until}` : ""}`);
      res.status(201).json({ accepted });
    }),
  );

  router.delete(
    "/:id",
    requireAdmin,
    route((req, res) => {
      const stopped = ctx.acceptances.stop(parseWith(IdParam, req.params.id)) ?? httpFail("not_found", "Nothing is accepted by that number.");
      ctx.audit.record(req, "finding.accept_stop", stopped.label);
      res.json({ ok: true });
    }),
  );

  return router;
}
