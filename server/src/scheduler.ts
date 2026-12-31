import type { AppContext } from "./context.js";
import { tierLabel } from "./crypto/ports.js";
import { errorSummary } from "./http.js";
import { madeOf } from "./https/routes.js";
import { logger } from "./logger.js";

/** Looks at the expiry of NerdPoll's own certificate once a day, and renews it when it renews by itself (#223, #224). */
export async function checkOwnCertificate(ctx: AppContext, now = Date.now()): Promise<void> {
  try {
    const renewed = await ctx.https.daily(now);
    if (!renewed) return;
    ctx.audit.record(null, "https.renew", renewed.name, `by itself; ${madeOf(renewed)}`);
    logger.info("Renewed the HTTPS certificate NerdPoll made", { name: renewed.name, until: renewed.notAfter });
  } catch (error) {
    logger.error("The HTTPS certificate could not be renewed. NerdPoll tries again in a day", { error: errorSummary(error) });
  }
}

const TICK_MS = 30 * 1000;

/**
 * Starts the scheduled crypto scans that are due (#92). A crypto scan never runs together with discovery: one
 * whose network is being discovered waits for the next tick; one whose network already has a crypto scan queued
 * or running is not started again, and its next run moves forward. Each is in the audit log, as a manual one is.
 */
export function startDueCryptoScans(ctx: AppContext, now = new Date()): number {
  let started = 0;
  for (const network of ctx.networks.cryptoDue(now.toISOString())) {
    if (ctx.scans.active(network.id)) continue;
    const { scan, alreadyRunning } = ctx.cryptoScans.requestScheduled(network);
    ctx.networks.markCryptoRun(network.id, now.toISOString());
    if (alreadyRunning) continue;
    started += 1;
    const what = network.crypto_schedule_scope === "devices" ? "discovered devices" : "every address";
    const ports = network.crypto_port_tier === "default" ? "" : `, ${tierLabel(network.crypto_port_tier).toLowerCase()}${network.crypto_port_tier === "all" ? "" : " ports"}`;
    ctx.audit.record(null, "crypto.scan_start", network.name, `crypto scan ${scan.id}, scheduled, ${what}${ports}${scan.status === "failed" ? `; it could not start: ${scan.error}` : ""}`);
    logger.info("Started a scheduled crypto scan", { network: network.name, scanId: scan.id, status: scan.status });
  }
  return started;
}

/**
 * Starts scans whose schedule is due, and crypto scans whose own schedule is due, purges expired sessions, looks at this node's own certificate once a day, tells webhooks of
 * certificates that came within the expiry warning or expired, sends webhook and
 * feed deliveries whose retry is due, and deletes old delivery records.
 * A due network that is already scanning is skipped; its next run moves forward.
 */
export function startScheduler(ctx: AppContext): () => void {
  const tick = () => {
    try {
      ctx.sessions.purgeExpired();
      void checkOwnCertificate(ctx);
      // Every node has its own certificate (#218). Only the one in charge sends webhooks; the others say it in their log.
      const expiry = ctx.https.expiryEvent();
      if (expiry && ctx.cluster.active) ctx.webhooks.notify({ network: null, run: null, events: [expiry] });
      // The ports for traps and syslog (#309) follow this node's role, and one that was taken is tried again.
      void ctx.messages.sync();
      // A slave starts nothing on its own and sends nothing out: the master does (#162).
      if (!ctx.cluster.active) return;
      for (const network of ctx.networks.due()) {
        // A discovery scan never runs together with a crypto scan of the same network: it waits for the next tick.
        if (ctx.crypto.activeScan(network.id)) continue;
        const { alreadyRunning, run } = ctx.discovery.request(network.id, "schedule", "scheduler");
        if (alreadyRunning) ctx.networks.markRun(network.id, new Date().toISOString());
        else logger.info("Started a scheduled scan", { network: network.name, runId: run.id });
      }
      startDueCryptoScans(ctx);
      ctx.certificateExpiry.check();
      ctx.webhooks.kick();
      ctx.feeds.kick();
      const days = ctx.settings.get().webhookLogDays;
      ctx.webhooks.prune(days);
      ctx.feeds.prune(days);
    } catch (error) {
      logger.error("Scheduler tick failed", { error: errorSummary(error) });
    }
  };
  const timer = setInterval(tick, TICK_MS);
  timer.unref();
  setTimeout(tick, 2000).unref();
  return () => clearInterval(timer);
}
