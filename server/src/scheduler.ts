import type { AppContext } from "./context.js";
import { errorSummary } from "./http.js";
import { logger } from "./logger.js";

const TICK_MS = 30 * 1000;

/**
 * Starts scans whose schedule is due, purges expired sessions, tells webhooks of
 * certificates that came within the expiry warning or expired, sends webhook and
 * feed deliveries whose retry is due, and deletes old delivery records.
 * A due network that is already scanning is skipped; its next run moves forward.
 */
export function startScheduler(ctx: AppContext): () => void {
  const tick = () => {
    try {
      for (const network of ctx.networks.due()) {
        const { alreadyRunning, run } = ctx.discovery.request(network.id, "schedule", "scheduler");
        if (alreadyRunning) ctx.networks.markRun(network.id, new Date().toISOString());
        else logger.info("Started a scheduled scan", { network: network.name, runId: run.id });
      }
      ctx.sessions.purgeExpired();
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
