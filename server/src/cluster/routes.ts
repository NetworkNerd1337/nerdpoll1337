/**
 * The Cluster page's API (#162). Anyone signed in may read what this node is
 * and see its nodes; only an administrator signed in to the web interface may
 * change it, never an API token: a join token lets a machine into the cluster.
 * One change is open to an administrator's token: the switchover, which a maintenance script does.
 */
import { Router } from "express";
import { z } from "zod";
import { clientIp } from "../audit.js";
import { requireAdmin, requireSession } from "../auth/middleware.js";
import { checkSecondFactor } from "../auth/routes.js";
import type { AppContext } from "../context.js";
import { httpFail, parseWith, route } from "../http.js";
import { logger } from "../logger.js";
import { Throttle } from "../security/throttle.js";
import { ROLE_WORDS } from "./service.js";

/** One line of printable text: a name goes into logs, tables, and other nodes' pages. */
const Name = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u, "Use printable characters only.");

export const MasterBody = z.object({ clusterName: Name, nodeName: Name, address: z.string().trim().min(1).max(300) }).strict();
export const UpdateBody = z.object({ clusterName: Name, address: z.string().trim().min(1).max(300) }).strict();
export const JoinBody = z
  .object({
    token: z.string().trim().min(1).max(4000),
    nodeName: Name,
    /** Where the other nodes reach this one: for the token of an HA master (#165). */
    address: z.string().trim().max(300).optional(),
  })
  .strict();
export const HaBody = z.object({ autoTakeover: z.boolean() }).strict();
export const NoBody = z.object({}).strict();
export const TokenBody = z
  .object({
    /** A current six-digit code from the administrator's authenticator app. */
    code: z.string().trim().max(32),
    /** What the node becomes: a slave, or the HA master. */
    role: z.enum(["slave", "master"]).default("slave"),
    /** The id of the slave whose place the machine takes (#173). */
    replaces: z.string().min(1).max(40).optional(),
  })
  .strict();
export const NodeBody = z.object({ name: Name, address: z.string().trim().min(1).max(300).optional() }).strict();

export const CLUSTER_MFA_NEEDED = "Turn on two-factor sign-in on your Profile to add a node.";

export function clusterRoutes(ctx: AppContext): Router {
  const router = Router();
  const codeThrottle = new Throttle(5, 60 * 1000);

  router.get(
    "/",
    route((req, res) => {
      const status = ctx.cluster.status();
      res.json(req.auth!.user.role === "admin" ? status : { ...status, joinTokens: [] });
    }),
  );

  // One node, with everything known about it (#314). Its log's problems are for administrators, like the audit log.
  router.get(
    "/nodes/:id",
    route((req, res) => {
      const id = String(req.params.id);
      const details = ctx.cluster.details(id) ?? httpFail("not_found", "Node not found.");
      const install = ctx.agentInstalls.list().find((each) => each.node_id === id);
      res.json({ ...details, problems: req.auth!.user.role === "admin" ? details.problems : null, installedOn: install ? { address: install.address, device: install.device } : null });
    }),
  );

  router.use(requireAdmin);

  // Before the routes for a signed-in administrator only: planned maintenance is a script's work (#166), and it lets no machine in.
  router.post(
    "/switchover",
    route(async (req, res) => {
      parseWith(NoBody, req.body ?? {});
      const from = ctx.cluster.status().node?.name ?? "";
      const { to } = await ctx.cluster.switchOver(req.auth!.user.username);
      logger.info("The master role was switched over", { from, to });
      res.json(ctx.cluster.status());
    }),
  );

  router.use(requireSession);

  router.post(
    "/copy",
    route((req, res) => {
      parseWith(NoBody, req.body ?? {});
      const { standby } = ctx.cluster.copyAgain();
      ctx.audit.record(req, "cluster.copy", standby, "a whole copy of the master's database");
      res.status(202).json(ctx.cluster.status());
    }),
  );

  router.post(
    "/compare",
    route((req, res) => {
      parseWith(NoBody, req.body ?? {});
      const { standby } = ctx.cluster.compare();
      ctx.audit.record(req, "cluster.compare", standby);
      res.status(202).json(ctx.cluster.status());
    }),
  );

  router.post(
    "/master",
    route(async (req, res) => {
      const body = parseWith(MasterBody, req.body);
      await ctx.cluster.makeMaster(body);
      const status = ctx.cluster.status();
      ctx.audit.record(req, "cluster.create", body.clusterName, `${status.node!.name} is the master, at ${status.listener!.address}`);
      res.status(201).json(status);
    }),
  );

  router.put(
    "/",
    route((req, res) => {
      const body = parseWith(UpdateBody, req.body);
      ctx.cluster.update(body);
      const status = ctx.cluster.status();
      ctx.audit.record(req, "cluster.update", body.clusterName, `master at ${status.listener!.address}`);
      res.json(status);
    }),
  );

  router.post(
    "/join",
    route(async (req, res) => {
      const body = parseWith(JoinBody, req.body);
      await ctx.cluster.join(body.token, body.nodeName, body.address);
      const status = ctx.cluster.status();
      ctx.audit.record(req, "cluster.join", status.cluster!.name, `${status.node!.name} is ${ROLE_WORDS[status.role]} of ${status.master?.name ?? ""}`);
      res.json(status);
    }),
  );

  router.post(
    "/leave",
    route(async (req, res) => {
      const before = ctx.cluster.status();
      const { note } = await ctx.cluster.leave();
      ctx.audit.record(req, "cluster.leave", before.cluster?.name ?? "", `${before.node?.name ?? ""} was ${ROLE_WORDS[before.role]}`);
      res.json({ ...ctx.cluster.status(), note });
    }),
  );

  // The HA master (#165).
  router.put(
    "/ha",
    route((req, res) => {
      const { autoTakeover } = parseWith(HaBody, req.body);
      ctx.cluster.setAutoTakeover(autoTakeover);
      ctx.audit.record(req, "cluster.auto_takeover", "", autoTakeover ? "on" : "off");
      res.json(ctx.cluster.status());
    }),
  );

  router.post(
    "/takeover",
    route(async (req, res) => {
      parseWith(NoBody, req.body ?? {});
      await ctx.cluster.takeOver(req.auth!.user.username);
      res.json(ctx.cluster.status());
    }),
  );

  router.post(
    "/tokens",
    route((req, res) => {
      const body = parseWith(TokenBody, req.body);
      const user = ctx.users.byId(req.auth!.user.id)!;
      if (!user.mfa_enabled) httpFail("forbidden", CLUSTER_MFA_NEEDED);
      const key = `${user.id}:${clientIp(req)}`;
      const wait = codeThrottle.hit(key);
      if (wait > 0) {
        res.setHeader("Retry-After", String(wait));
        httpFail("rate_limited", "Too many attempts. Wait a minute and try again.");
      }
      const digits = body.code.replace(/\s/g, "");
      if (!/^\d{6}$/.test(digits) || checkSecondFactor(ctx, user, digits) !== "totp") {
        ctx.audit.record(req, "cluster.token_failed", "", "wrong two-factor code");
        httpFail("invalid", "That code did not work. Enter the current six-digit code from your authenticator app.");
      }
      codeThrottle.reset(key);
      const made = ctx.cluster.createJoinToken(body.role, user.username, body.replaces);
      ctx.audit.record(req, "cluster.token_create", body.role === "master" ? "HA master" : "slave", `join token ${made.id}, ${made.replaces ? `to replace ${made.replaces}` : "good for one node"} until ${made.expiresAt}`);
      res.status(201).json({ token: made.token, expiresAt: made.expiresAt });
    }),
  );

  router.delete(
    "/tokens/:id",
    route((req, res) => {
      ctx.cluster.withdrawJoinToken(String(req.params.id));
      ctx.audit.record(req, "cluster.token_delete", String(req.params.id).slice(0, 40));
      res.json(ctx.cluster.status());
    }),
  );

  router.patch(
    "/nodes/:id",
    route((req, res) => {
      const { name, address } = parseWith(NodeBody, req.body);
      const before = ctx.cluster.renameNode(String(req.params.id), name, address);
      if (before.name !== name) ctx.audit.record(req, "cluster.node_rename", name, `was ${before.name}`);
      const now = ctx.cluster.store.node(before.id)!.address;
      if (before.address !== now) ctx.audit.record(req, "cluster.node_address", name, `${now}, was ${before.address}`);
      res.json(ctx.cluster.status());
    }),
  );

  router.delete(
    "/nodes/:id",
    route((req, res) => {
      const node = ctx.cluster.removeNode(String(req.params.id));
      ctx.audit.record(req, "cluster.node_remove", node.name, node.role === "master" ? "HA master" : "slave");
      res.json(ctx.cluster.status());
    }),
  );

  return router;
}
