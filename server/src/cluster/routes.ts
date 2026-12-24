/**
 * The Cluster page's API (#162). Anyone signed in may read what this node is
 * and see its nodes; only an administrator signed in to the web interface may
 * change it, never an API token: a join token lets a machine into the cluster.
 */
import { Router } from "express";
import { z } from "zod";
import { clientIp } from "../audit.js";
import { requireAdmin, requireSession } from "../auth/middleware.js";
import { checkSecondFactor } from "../auth/routes.js";
import type { AppContext } from "../context.js";
import { httpFail, parseWith, route } from "../http.js";
import { Throttle } from "../security/throttle.js";

/** One line of printable text: a name goes into logs, tables, and other nodes' pages. */
const Name = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u, "Use printable characters only.");

const MasterBody = z.object({ clusterName: Name, nodeName: Name, address: z.string().trim().min(1).max(300) }).strict();
const UpdateBody = z.object({ clusterName: Name, address: z.string().trim().min(1).max(300) }).strict();
const JoinBody = z.object({ token: z.string().trim().min(1).max(4000), nodeName: Name }).strict();
const TokenBody = z
  .object({
    /** A current six-digit code from the administrator's authenticator app. */
    code: z.string().trim().max(32),
  })
  .strict();
const NodeBody = z.object({ name: Name }).strict();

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

  router.use(requireAdmin, requireSession);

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
      await ctx.cluster.join(body.token, body.nodeName);
      const status = ctx.cluster.status();
      ctx.audit.record(req, "cluster.join", status.cluster!.name, `${status.node!.name} is a ${status.role} of ${status.master?.name ?? ""}`);
      res.json(status);
    }),
  );

  router.post(
    "/leave",
    route(async (req, res) => {
      const before = ctx.cluster.status();
      const { note } = await ctx.cluster.leave();
      ctx.audit.record(req, "cluster.leave", before.cluster?.name ?? "", `${before.node?.name ?? ""} was a ${before.role}`);
      res.json({ ...ctx.cluster.status(), note });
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
      const made = ctx.cluster.createJoinToken("slave", user.username);
      ctx.audit.record(req, "cluster.token_create", "slave", `join token ${made.id}, good for one node until ${made.expiresAt}`);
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
      const { name } = parseWith(NodeBody, req.body);
      const before = ctx.cluster.renameNode(String(req.params.id), name);
      ctx.audit.record(req, "cluster.node_rename", name, `was ${before.name}`);
      res.json(ctx.cluster.status());
    }),
  );

  router.delete(
    "/nodes/:id",
    route((req, res) => {
      const node = ctx.cluster.removeNode(String(req.params.id));
      ctx.audit.record(req, "cluster.node_remove", node.name, node.role);
      res.json(ctx.cluster.status());
    }),
  );

  return router;
}
