/**
 * Polling agents on network devices (#204): the file, the commands to install
 * it by hand, and installing it over SSH. Anyone signed in may see the agents.
 * What lets a machine into the cluster or changes a switch takes an
 * administrator in the web interface with a code from their authenticator app.
 */
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { clientIp } from "../audit.js";
import { requireAdmin, requireSession } from "../auth/middleware.js";
import { checkSecondFactor } from "../auth/routes.js";
import { CLUSTER_MFA_NEEDED } from "../cluster/routes.js";
import type { AppContext } from "../context.js";
import { httpFail, parseWith, route } from "../http.js";
import { Throttle } from "../security/throttle.js";
import { LOCAL_ONLY } from "./installer.js";
import { COMMANDS, configLines, runOptions, settingsProblem, type AgentSettings, type Step } from "./iosxe.js";
import { NoPackageError, type PackageInfo } from "./package.js";
import type { InstallRow } from "./store.js";

/** It goes into a command and into the agent's environment, so it has no spaces. */
const NodeName = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/, "Use letters, digits, dots, dashes, and underscores, up to 60.");
const Host = z.string().trim().min(1).max(253).regex(/^[A-Za-z0-9.:_[\]-]+$/, "Enter an IP address or a host name.");
const Settings = z
  .object({
    name: NodeName,
    port: z.enum(["app", "management"]),
    vlan: z.number().int().min(1).max(4094).nullable().default(null),
    address: z.string().trim().max(45),
    prefix: z.number().int().min(8).max(30),
    gateway: z.string().trim().max(45),
    dns: z.string().trim().max(45).default(""),
    allowUnsigned: z.boolean().default(false),
    save: z.boolean().default(true),
  })
  .strict();
const Code = z.string().trim().max(32);
const IdParam = z.coerce.number().int().positive();

export const AgentCommandsBody = z.discriminatedUnion("platform", [
  z.object({ platform: z.literal("iosxe"), settings: Settings, code: Code }).strict(),
  z.object({ platform: z.literal("docker"), name: NodeName, code: Code }).strict(),
]);
export const AgentCheckBody = z.object({ address: Host, credentialId: z.number().int().positive(), settings: Settings }).strict();
export const AgentInstallBody = AgentCheckBody.extend({ plan: z.string().max(60), code: Code }).strict();
const Change = { credentialId: z.number().int().positive(), save: z.boolean().default(true), allowUnsigned: z.boolean().default(false) };
export const AgentChangeCheckBody = z.object({ action: z.enum(["update", "remove"]), ...Change }).strict();
export const AgentChangeBody = AgentChangeCheckBody.extend({ plan: z.string().max(60), code: Code }).strict();

export function agentRoutes(ctx: AppContext): Router {
  const router = Router();
  const { agents, agentFile, cluster } = ctx;
  const codeThrottle = new Throttle(5, 60 * 1000);

  const file = async (): Promise<{ file: PackageInfo | null; problem: string }> => {
    try {
      return { file: await agentFile.info(), problem: "" };
    } catch (error) {
      if (error instanceof NoPackageError) return { file: null, problem: error.message };
      throw error;
    }
  };
  const needFile = async () => {
    const { file: made, problem } = await file();
    return made ?? httpFail("conflict", problem);
  };

  const shown = (row: InstallRow) => {
    const node = row.node_id ? cluster.nodes().find(({ id }) => id === row.node_id) : undefined;
    const settings = JSON.parse(row.settings) as AgentSettings;
    return {
      id: row.id,
      name: node?.name ?? row.name,
      address: row.address,
      device: row.device,
      credentialId: row.ssh_credential_id,
      settings: { port: settings.port, vlan: settings.vlan, address: settings.address, prefix: settings.prefix, gateway: settings.gateway, dns: settings.dns, save: settings.save, allowUnsigned: settings.allowUnsigned },
      version: row.version,
      outdated: row.version !== "" && row.version !== ctx.config.version,
      status: row.status,
      action: row.action,
      error: row.error,
      node: node ? { id: node.id, name: node.name, state: node.state } : null,
      startedBy: row.started_by,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
    };
  };

  /** The addresses the join token would name, or why there is no cluster to join. */
  const masters = (): string[] => {
    const status = cluster.status();
    if (cluster.role !== "master") httpFail("conflict", "Only a master takes agents. Make this NerdPoll the master on the Cluster page first.");
    return [status.listener!.address];
  };
  const settingsOf = (settings: AgentSettings): AgentSettings => {
    const problem = settingsProblem(settings, masters());
    if (problem) httpFail("invalid", problem);
    return settings.port === "app" ? settings : { ...settings, vlan: null };
  };

  const secondFactor = (req: Request, res: Response, code: string): void => {
    const user = ctx.users.byId(req.auth!.user.id)!;
    if (!user.mfa_enabled) httpFail("forbidden", CLUSTER_MFA_NEEDED);
    const key = `${user.id}:${clientIp(req)}`;
    const wait = codeThrottle.hit(key);
    if (wait > 0) {
      res.setHeader("Retry-After", String(wait));
      httpFail("rate_limited", "Too many attempts. Wait a minute and try again.");
    }
    const digits = code.replace(/\s/g, "");
    if (!/^\d{6}$/.test(digits) || checkSecondFactor(ctx, user, digits) !== "totp") {
      ctx.audit.record(req, "agent.code_failed", "", "wrong two-factor code");
      httpFail("invalid", "That code did not work. Enter the current six-digit code from your authenticator app.");
    }
    codeThrottle.reset(key);
  };

  router.get(
    "/",
    route(async (_req, res) => {
      res.json({ ...(await file()), installs: agents.list().map(shown) });
    }),
  );

  router.use(requireAdmin);

  // It holds no secret: an administrator's script may fetch it too.
  router.get(
    "/package",
    route(async (req, res) => {
      const made = await needFile();
      ctx.audit.record(req, "agent.download", made.name);
      res.setHeader("Content-Type", "application/x-tar");
      res.setHeader("Content-Disposition", `attachment; filename="${made.name}"`);
      res.setHeader("Content-Length", String(made.size));
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      await pipeline(Readable.from(agentFile.stream()), res).catch((error: NodeJS.ErrnoException) => {
        // The browser went away. Anything else is a fault here.
        if (error.code !== "ERR_STREAM_PREMATURE_CLOSE") throw error;
      });
    }),
  );

  router.use(requireSession);

  router.post(
    "/commands",
    route(async (req, res) => {
      const body = parseWith(AgentCommandsBody, req.body);
      const made = await needFile();
      masters();
      const settings = body.platform === "iosxe" ? settingsOf(body.settings) : null;
      secondFactor(req, res, body.code);
      const name = body.platform === "iosxe" ? body.settings.name : body.name;
      const { token, expiresAt, id } = cluster.createJoinToken("slave", req.auth!.user.username);
      ctx.audit.record(req, "cluster.token_create", "slave", `join token ${id}, for a polling agent, good for one node until ${expiresAt}`);
      let steps: Step[];
      if (settings) {
        const path = `usbflash1:${made.name}`;
        steps = [
          { title: "Turn on the container service, if it is off", commands: ["configure terminal", "iox", "end", "show iox-service"] },
          ...(settings.port === "app"
            ? [{ title: "Let the application port carry the VLAN. If it is a trunk already, add the VLAN to those it allows. In a stack, do the same on the port of every switch", commands: ["configure terminal", "interface AppGigabitEthernet1/0/1", " switchport mode trunk", ` switchport trunk allowed vlan ${settings.vlan}`, "end"] }]
            : []),
          { title: "Configure the application", commands: ["configure terminal", ...configLines(settings, { iox: true, appPorts: [] }, token), "end"] },
          ...(settings.allowUnsigned ? [{ title: "Let the switch run applications that are not signed", commands: [COMMANDS.allowUnsigned] }] : []),
          { title: "Install it. Wait until show app-hosting list says DEPLOYED", commands: [COMMANDS.install(path), "show app-hosting list"] },
          { title: "Activate and start it", commands: [COMMANDS.activate, COMMANDS.start, "show app-hosting list"] },
          ...(settings.save ? [{ title: "Save the configuration", commands: [COMMANDS.save] }] : []),
        ];
      } else {
        const [, ...env] = runOptions(name, token);
        steps = [
          { title: "Load the file", commands: [`docker load -i ${made.name}`] },
          { title: "Start the agent", commands: [`docker run -d --name nerdpoll-agent --restart unless-stopped --memory 1g -v nerdpoll-agent:/data ${env.join(" ")} ${made.image}`] },
          { title: "See how it stands", commands: ["docker exec nerdpoll-agent status"] },
        ];
      }
      res.status(201).json({ steps, expiresAt, warning: cluster.status().listener?.localOnly ? LOCAL_ONLY(cluster.status().listener!.address) : "" });
    }),
  );

  router.post(
    "/check",
    route(async (req, res) => {
      const body = parseWith(AgentCheckBody, req.body);
      const settings = settingsOf(body.settings);
      await needFile();
      ctx.audit.record(req, "agent.check", body.address, `for ${settings.name}`);
      res.json(await agents.check({ action: "install", address: body.address, credentialId: body.credentialId, settings }));
    }),
  );

  router.post(
    "/",
    route(async (req, res) => {
      const body = parseWith(AgentInstallBody, req.body);
      const settings = settingsOf(body.settings);
      await needFile();
      secondFactor(req, res, body.code);
      const row = await agents.install({ address: body.address, credentialId: body.credentialId, settings, plan: body.plan }, req.auth!.user);
      ctx.audit.record(req, "agent.install_start", settings.name, `on ${body.address}`);
      res.status(201).json(shown(row));
    }),
  );

  const id = (req: Request) => parseWith(IdParam, req.params.id);
  const found = (req: Request) => ctx.agentInstalls.byId(id(req)) ?? httpFail("not_found", "Polling agent not found.");

  router.get(
    "/:id",
    route((req, res) => {
      const row = found(req);
      res.json({ ...shown(row), log: row.log });
    }),
  );

  router.post(
    "/:id/check",
    route(async (req, res) => {
      const body = parseWith(AgentChangeCheckBody, req.body);
      const row = found(req);
      if (body.action === "update") masters();
      ctx.audit.record(req, "agent.check", row.address, `to ${body.action} ${row.name}`);
      res.json(await agents.check({ action: body.action, address: row.address, credentialId: body.credentialId, settings: agents.settingsOf(row, body), file: row.file }));
    }),
  );

  router.post(
    "/:id/change",
    route(async (req, res) => {
      const body = parseWith(AgentChangeBody, req.body);
      const row = found(req);
      if (body.action === "update") masters();
      secondFactor(req, res, body.code);
      const now = await agents.change(row.id, body.action, body, req.auth!.user);
      ctx.audit.record(req, `agent.${body.action}_start`, row.name, `on ${row.address}`);
      res.json(shown(now));
    }),
  );

  // Only the entry: for a switch that is gone. The node stays until it is removed on its own.
  router.delete(
    "/:id",
    route((req, res) => {
      const row = agents.forget(id(req));
      ctx.audit.record(req, "agent.forget", row.name, `was on ${row.address}; the switch was not changed`);
      res.json({ ok: true });
    }),
  );

  return router;
}
