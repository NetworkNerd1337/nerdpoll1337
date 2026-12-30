import { existsSync } from "node:fs";
import { join } from "node:path";
import express, { type Express, type NextFunction, type Request, type RequestHandler, type Response } from "express";
import { agentRoutes } from "./agent/routes.js";
import { clusterRoutes } from "./cluster/routes.js";
import { cbomRoutes } from "./crypto/cbomRoutes.js";
import { cryptoRoutes } from "./crypto/routes.js";
import { aiRoutes } from "./ai/routes.js";
import { authenticate, mutationGuard, requireAuth, requireSession, requireSessionToChange } from "./auth/middleware.js";
import { oidcAuthRoutes, oidcSettingsRoutes } from "./auth/oidcRoutes.js";
import { authRoutes } from "./auth/routes.js";
import { feedRoutes } from "./consumers/feedRoutes.js";
import { integrationRoutes } from "./consumers/integrationRoutes.js";
import { netboxRoutes } from "./consumers/netboxRoutes.js";
import type { AppContext } from "./context.js";
import { credentialRoutes } from "./credentials/routes.js";
import { errorHandler, HttpError, sendError } from "./http.js";
import { httpsRoutes } from "./https/routes.js";
import { metricsRoutes } from "./metrics/routes.js";
import { mibRoutes } from "./mibs/routes.js";
import { tokenRoutes } from "./tokens/routes.js";
import { acceptanceRoutes } from "./acceptances/routes.js";
import { configRoutes } from "./configs/routes.js";
import { duplicateRoutes, subnetRoutes, vlanRoutes } from "./devices/subnetRoutes.js";
import { webhookRoutes } from "./webhooks/routes.js";
import { auditRoutes, cablingRoutes, changeRoutes, checkRoutes, consumerRoutes, dashboardRoutes, deviceRoutes, endpointRoutes, interfaceRoutes, networkRoutes, planRoutes, scanRoutes, settingsRoutes, topologyRoutes } from "./routes.js";
import { openApiDocument } from "./openapi/document.js";
import { profileRoutes, userAdminRoutes } from "./users/routes.js";
import { mcpRoutes } from "./mcp/routes.js";

const CSP = [
  "default-src 'self'",
  // blob: is for pictures NerdGram drew (#128), shown only as images: an SVG in an <img> runs no script.
  "img-src 'self' data: blob:",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join("; ");

function securityHeaders(req: Request, res: Response, next: NextFunction): void {
  res.setHeader("Content-Security-Policy", CSP);
  // Only through a trusted proxy that speaks HTTPS: tell the browser to keep using it. Not over NerdPoll's own HTTPS (#218),
  // because the header holds for every port of the host name: it would shut out an app on HTTP beside this one, and NerdPoll itself once HTTPS is off again.
  if (req.secure && req.headers["x-forwarded-proto"] !== undefined && req.app.get("trust proxy") !== false) res.setHeader("Strict-Transport-Security", "max-age=31536000");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
  next();
}

function noStore(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader("Cache-Control", "no-store");
  next();
}

/** What a slave still changes for itself: its own sign-ins and accounts, its HTTPS certificate, and its place in the cluster. */
const OWN_CHANGES = /^\/(auth|profile|users|tokens|cluster|https)(\/|$)/;
/** What works on an HA master in standby (#165), whose accounts and settings are the master's: signing in, its own HTTPS certificate, its place in the cluster, and the MCP server, whose tools that change something are refused here like the routes they call. */
const STANDBY_CHANGES = /^\/(auth|cluster|https|mcp)(\/|$)/;

/**
 * A slave (#162) stores nothing and starts nothing of its own: the master does. An HA master (#165) only copies.
 * A change asked of it is refused with where to make it. Anonymous callers go on
 * to the route's own refusal, so they learn nothing about the cluster.
 */
function slaveGuard(ctx: AppContext): RequestHandler {
  return (req, res, next) => {
    const own = ctx.cluster.role === "slave" ? OWN_CHANGES : STANDBY_CHANGES;
    if (ctx.cluster.active || !req.auth || req.method === "GET" || req.method === "HEAD" || own.test(req.path)) {
      next();
      return;
    }
    sendError(res, new HttpError("not_master", ctx.cluster.elsewhere));
  };
}

const CBOM_IMPORT = /^\/crypto\/cbom\/imports\/?$/i;

export function createApp(ctx: AppContext): Express {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", ctx.config.trustProxy);
  app.set("etag", false);
  app.use(securityHeaders);

  const api = express.Router();
  api.use(noStore);
  // MIB files can be large; 3 MB leaves room for JSON escaping of a 2 MB MIB.
  // An imported CBOM (#189) can be larger still: its route reads the body itself, once it knows an administrator sent it.
  const json = express.json({ limit: "3mb", strict: true });
  api.use((req, res, next) => (req.method === "POST" && CBOM_IMPORT.test(req.path) ? next() : json(req, res, next)));
  api.use(mutationGuard);
  api.use(authenticate(ctx));
  api.use(slaveGuard(ctx));

  api.get("/health", (_req, res) => {
    res.json({ ok: true, name: "NerdPoll1337", version: ctx.config.version, install: ctx.config.install, active: ctx.cluster.active, role: ctx.cluster.role });
  });
  // For a load balancer in front of both masters (#166): only the one in charge answers 200.
  api.get("/health/active", (_req, res) => {
    const { active } = ctx.cluster;
    res.status(active ? 200 : 503).json({ ok: active, active });
  });

  // Before /auth: single sign-on is for anyone, and never for an API token (#135).
  api.use("/auth/oidc", requireSession, oidcAuthRoutes(ctx));
  api.use("/auth", authRoutes(ctx));
  api.use("/profile", requireSession, requireAuth, profileRoutes(ctx));
  api.use("/users", requireSessionToChange, requireAuth, userAdminRoutes(ctx));
  api.use("/tokens", requireSessionToChange, requireAuth, tokenRoutes(ctx));
  api.use("/cluster", requireAuth, clusterRoutes(ctx));
  api.use("/agents", requireAuth, agentRoutes(ctx));
  api.use("/credentials", requireAuth, credentialRoutes(ctx));
  api.use("/mibs", requireAuth, mibRoutes(ctx));
  api.use("/networks", requireAuth, networkRoutes(ctx));
  api.use("/scans", requireAuth, scanRoutes(ctx));
  api.use("/devices", requireAuth, deviceRoutes(ctx));
  api.use("/interfaces", requireAuth, interfaceRoutes(ctx));
  api.use("/endpoints", requireAuth, endpointRoutes(ctx));
  api.use("/subnets", requireAuth, subnetRoutes(ctx));
  api.use("/vlans", requireAuth, vlanRoutes(ctx));
  api.use("/duplicate-addresses", requireAuth, duplicateRoutes(ctx));
  api.use("/configs", requireAuth, configRoutes(ctx));
  api.use("/changes", requireAuth, changeRoutes(ctx));
  api.use("/checks", requireAuth, checkRoutes(ctx));
  api.use("/acceptances", requireAuth, acceptanceRoutes(ctx));
  api.use("/topology", requireAuth, topologyRoutes(ctx));
  api.use("/crypto", requireAuth, cbomRoutes(ctx));
  api.use("/crypto", requireAuth, cryptoRoutes(ctx));
  api.use("/ai", requireAuth, aiRoutes(ctx));
  // Before /nerdgram: its routes are for administrators, the cabling checks for anyone signed in (#129).
  api.use("/nerdgram/cabling", requireAuth, cablingRoutes(ctx));
  // The plan checks too (#130).
  api.use("/nerdgram/ipplans", requireAuth, planRoutes(ctx));
  api.use("/nerdgram", requireAuth, consumerRoutes(ctx));
  api.use("/webhooks", requireAuth, webhookRoutes(ctx));
  api.use("/feeds", requireAuth, feedRoutes(ctx));
  api.use("/netbox", requireAuth, netboxRoutes(ctx));
  api.use("/integrations", requireAuth, integrationRoutes(ctx));
  api.use("/settings/oidc", requireSession, requireAuth, oidcSettingsRoutes(ctx));
  api.use("/https", requireAuth, httpsRoutes(ctx));
  api.use("/settings", requireAuth, settingsRoutes(ctx));
  api.use("/dashboard", requireAuth, dashboardRoutes(ctx));
  api.use("/audit", requireAuth, auditRoutes(ctx));
  api.use("/metrics", requireAuth, metricsRoutes(ctx));
  api.use("/mcp", requireAuth, mcpRoutes(ctx));
  api.get("/about", requireAuth, (_req, res) => {
    res.json({ version: ctx.config.version, codename: ctx.config.codename, commit: ctx.config.commit, install: ctx.config.install });
  });
  api.get("/openapi.json", requireAuth, (_req, res) => {
    res.json(openApiDocument(ctx.config.version));
  });

  api.use((_req, res) => sendError(res, new HttpError("not_found", "No such API route.")));
  api.use(errorHandler);
  app.use("/api", api);

  const dist = ctx.config.clientDist;
  const indexHtml = join(dist, "index.html");
  if (existsSync(indexHtml)) {
    app.use(
      express.static(dist, {
        index: false,
        setHeaders(res, path) {
          // Vite fingerprints everything under /assets, so it can be cached for good.
          if (path.includes(`${join(dist, "assets")}`)) res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
          else res.setHeader("Cache-Control", "no-cache");
        },
      }),
    );
    app.get(/.*/, (req, res, next) => {
      if ((req.method !== "GET" && req.method !== "HEAD") || !req.accepts("html")) {
        next();
        return;
      }
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(indexHtml);
    });
  } else {
    app.get("/", (_req, res) => {
      res.type("text/plain").send("NerdPoll1337 API is running. Build the client (npm run build) to serve the web interface.");
    });
  }
  app.use((_req, res) => {
    res.status(404).type("text/plain").send("Not found.");
  });
  app.use(errorHandler);
  return app;
}
