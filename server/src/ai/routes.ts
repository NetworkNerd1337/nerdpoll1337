/**
 * AI identification (#199). Its settings, asking, and deciding are for
 * administrators; what was suggested is for anyone signed in. The API never
 * returns a key, only whether one is stored.
 */
import { Router } from "express";
import { z } from "zod";
import { requireAdmin } from "../auth/middleware.js";
import type { AppContext } from "../context.js";
import { httpFail, parseWith, route } from "../http.js";
import { cluesHash, type Clue } from "./clues.js";
import { PROVIDER_KINDS, providerInfo } from "./providers.js";
import { HOST_TYPES, plain, questionFor } from "./question.js";
import { HOST_STATUSES, isPolled, nameOf, type Identity, type UnknownHost } from "./store.js";
import { FOUND_BY } from "./unknown.js";

const IdParam = z.coerce.number().int().positive();
const Page = {
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(5).max(200).default(25),
};

const Url = z.string().trim().max(2000);
/** An API key as a header takes it. */
const Key = z
  .string()
  .trim()
  .max(1000)
  .regex(/^[\x21-\x7e]*$/, "An API key has no spaces or special characters.");
const Model = z
  .string()
  .trim()
  .max(200)
  .regex(/^[\x21-\x7e]*$/, "A model's name has no spaces.");

/** Every field left out keeps its value. `url`, `allowHttp`, `model`, `key`, and `confirm` are the chosen provider's. */
export const AiSettingsBody = z
  .object({
    enabled: z.boolean().optional(),
    provider: z.enum(PROVIDER_KINDS).nullable().optional(),
    url: Url.optional(),
    allowHttp: z.boolean().optional(),
    model: Model.optional(),
    /** Empty keeps the stored one. */
    key: Key.optional(),
    forgetKey: z.boolean().optional(),
    /** An administrator confirms that clues may leave the network for this provider. */
    confirm: z.literal(true).optional(),
    includeNames: z.boolean().optional(),
    includeLabels: z.boolean().optional(),
    afterScans: z.boolean().optional(),
    afterDiscovery: z.boolean().optional(),
    drawAccepted: z.boolean().optional(),
    maxHosts: z.number().int().min(1).max(1000).optional(),
    /** Under five minutes: past that, Node gives up on an answer that has not begun. */
    timeoutSeconds: z.number().int().min(10).max(290).optional(),
  })
  .strict();

const Form = { provider: z.enum(PROVIDER_KINDS), url: Url.optional(), allowHttp: z.boolean().optional(), key: Key.optional() };
export const AiModelsBody = z.object(Form).strict();
export const AiTestBody = z.object({ ...Form, model: Model.optional() }).strict();

export const AiHostsQuery = z
  .object({ ...Page, networkId: IdParam.optional(), status: z.enum(HOST_STATUSES).optional(), foundBy: z.enum(FOUND_BY).optional(), q: z.string().trim().min(1).max(200).optional() })
  .strict();
export const AiPreviewQuery = z.object({ networkId: IdParam, address: z.string().trim().min(1).max(64) }).strict();
export const AiRunsQuery = z.object(Page).strict();

/** Which hosts: these, or every one in a network, or everywhere, that nobody has looked at and there is something to go by. */
export const AiIdentifyBody = z
  .object({
    networkId: z.number().int().positive().optional(),
    hosts: z.array(z.object({ networkId: z.number().int().positive(), address: z.string().trim().min(1).max(64) }).strict()).min(1).max(200).optional(),
    /** Of a network or everywhere: only those found this way. */
    foundBy: z.enum(FOUND_BY).optional(),
    /** Also those a model already looked at and nobody decided on. */
    again: z.boolean().default(false),
  })
  .strict();

const Name = (max: number) => z.string().max(max).transform((value) => plain(value, max));
export const AiDecisionBody = z
  .object({
    decision: z.enum(["accept", "reject"]),
    vendor: Name(80).optional(),
    product: Name(120).optional(),
    operatingSystem: Name(120).optional(),
    type: z.enum(HOST_TYPES).optional(),
  })
  .strict();
export const AiDecisionsBody = z.object({ ids: z.array(z.number().int().positive()).min(1).max(200), decision: z.enum(["accept", "reject"]) }).strict();
export const NoBody = z.object({}).strict();

function publicIdentity(identity: Identity | undefined, clues: readonly Clue[]) {
  if (!identity) return null;
  const { cluesHash: hash, networkId: _network, address: _address, ...rest } = identity;
  return { ...rest, name: nameOf(identity), /** What is known about the host is not what it was then. */ outdated: hash !== cluesHash(clues) };
}

export function aiRoutes(ctx: AppContext): Router {
  const router = Router();
  const { ai, aiStore } = ctx;
  const settings = () => ({ settings: aiStore.settings(), providers: aiStore.providers() });
  const hostWithClues = (host: UnknownHost) => {
    const clues = ai.clues(host);
    const { detail, ...rest } = host;
    return { ...rest, /** Nothing could name it: a run for all leaves it out. */ thin: detail === 0, clues, identity: publicIdentity(aiStore.identity(host), clues) };
  };
  const identityAt = (id: number) => aiStore.identityById(id) ?? httpFail("not_found", "Suggestion not found.");

  router.get(
    "/",
    route((_req, res) => {
      const { enabled, provider, afterScans, afterDiscovery, maxHosts } = aiStore.settings();
      const chosen = enabled && provider ? aiStore.provider(provider) : null;
      res.json({
        enabled,
        provider: chosen && { kind: chosen.kind, label: chosen.label, local: chosen.local, leaves: chosen.leaves || chosen.confirmed !== null, model: chosen.model },
        afterScans,
        afterDiscovery,
        maxHosts,
        run: ai.activeRun,
      });
    }),
  );

  router.get(
    "/settings",
    requireAdmin,
    route((_req, res) => {
      res.json(settings());
    }),
  );

  router.put(
    "/settings",
    requireAdmin,
    route((req, res) => {
      const changed = aiStore.save(parseWith(AiSettingsBody, req.body), req.auth!.user.username);
      if (!aiStore.settings().enabled && ai.activeRun) ai.cancel(ai.activeRun.id);
      if (changed.length > 0) ctx.audit.record(req, "ai.settings", "AI identification", changed.join(", "));
      res.json(settings());
    }),
  );

  router.post(
    "/models",
    requireAdmin,
    route(async (req, res) => {
      const { provider, ...form } = parseWith(AiModelsBody, req.body);
      res.json({ items: await ai.models(provider, form) });
    }),
  );

  router.post(
    "/test",
    requireAdmin,
    route(async (req, res) => {
      const { provider, ...form } = parseWith(AiTestBody, req.body);
      const result = await ai.test(provider, form);
      ctx.audit.record(req, "ai.test", providerInfo(provider).label, result.message.slice(0, 200));
      res.json(result);
    }),
  );

  router.get(
    "/hosts",
    route((req, res) => {
      const { page, pageSize, ...filter } = parseWith(AiHostsQuery, req.query);
      ai.requireOn();
      const { items, counts, toAsk } = aiStore.hosts(filter);
      res.json({ items: items.slice((page - 1) * pageSize, page * pageSize).map(hostWithClues), total: items.length, page, pageSize, counts, toAsk });
    }),
  );

  // Exactly what a provider is sent about one host.
  router.get(
    "/preview",
    route((req, res) => {
      const at = parseWith(AiPreviewQuery, req.query);
      ai.requireOn();
      const clues = ai.clues(at);
      if (clues.length === 0) httpFail("not_found", "NerdPoll knows nothing about this address that says what it is.");
      const { system, text } = questionFor(clues);
      res.json({ system, text });
    }),
  );

  router.post(
    "/identify",
    requireAdmin,
    route((req, res) => {
      const body = parseWith(AiIdentifyBody, req.body);
      ai.requireOn();
      if (body.hosts && (body.networkId || body.foundBy)) httpFail("invalid", "Give hosts, or networkId and foundBy, not both.");
      const known = body.hosts ? aiStore.hosts().items : [];
      const hosts = body.hosts
        ? body.hosts.map((at) => {
            const host = known.find((item) => item.networkId === at.networkId && item.address === at.address) ?? httpFail("not_found", `${at.address} is not an unknown host of that network.`);
            if (isPolled(host)) httpFail("conflict", `${at.address} is an address of ${host.device?.name ?? host.heldBy.map((device) => device.name).join(" and ")}, which NerdPoll polls. There is nothing to ask.`);
            return host;
          })
        : ai.undecided({ networkId: body.networkId, foundBy: body.foundBy }, body.again);
      if (body.hosts && hosts.every((host) => ai.clues(host).length === 0)) httpFail("conflict", "NerdPoll knows nothing about it that a model could go by.");
      const run = ai.start(hosts, req.auth!.user.username);
      ctx.audit.record(req, "ai.identify", `${run.hosts} ${run.hosts === 1 ? "host" : "hosts"}`, `clues sent to ${run.provider}, model ${run.model}`);
      res.status(202).json({ run, left: hosts.length - run.hosts });
    }),
  );

  router.get(
    "/runs",
    route((req, res) => {
      const { page, pageSize } = parseWith(AiRunsQuery, req.query);
      res.json({ ...aiStore.runs((page - 1) * pageSize, pageSize), page, pageSize });
    }),
  );

  router.post(
    "/runs/:id/cancel",
    requireAdmin,
    route(async (req, res) => {
      const id = parseWith(IdParam, req.params.id);
      parseWith(NoBody, req.body ?? {});
      const run = aiStore.run(id) ?? httpFail("not_found", "Run not found.");
      if (!ai.cancel(id)) httpFail("conflict", "This run has ended already.");
      ctx.audit.record(req, "ai.cancel", `run ${run.id}`);
      await ai.idle();
      res.json({ run: aiStore.run(id) });
    }),
  );

  router.put(
    "/identities/:id",
    requireAdmin,
    route((req, res) => {
      const { decision, ...given } = parseWith(AiDecisionBody, req.body);
      const before = identityAt(parseWith(IdParam, req.params.id));
      const name = { vendor: given.vendor ?? before.vendor, product: given.product ?? before.product, operatingSystem: given.operatingSystem ?? before.operatingSystem, type: given.type ?? before.type };
      if (decision === "accept" && !name.vendor && !name.product && !name.operatingSystem && name.type === "other") httpFail("invalid", "Say what the host is: a maker, a product, an operating system, or a type.");
      aiStore.decide(before.id, decision === "accept" ? "accepted" : "rejected", req.auth!.user.username, decision === "accept" ? name : undefined);
      const after = identityAt(before.id);
      ctx.audit.record(req, decision === "accept" ? "ai.accept" : "ai.reject", before.address, `${nameOf(after)}${after.corrected ? ", corrected by hand" : ""}`);
      res.json({ identity: publicIdentity(after, ai.clues(after)) });
    }),
  );

  router.post(
    "/identities/decide",
    requireAdmin,
    route((req, res) => {
      const { ids, decision } = parseWith(AiDecisionsBody, req.body);
      const items = [...new Set(ids)].map(identityAt);
      const open = items.filter((item) => item.status === "suggested");
      if (open.length < items.length) httpFail("conflict", "Only suggestions that wait for a decision can be decided together.");
      const status = decision === "accept" ? "accepted" : "rejected";
      ctx.db.transaction(() => open.forEach((item) => aiStore.decide(item.id, status, req.auth!.user.username)));
      ctx.audit.record(req, decision === "accept" ? "ai.accept" : "ai.reject", `${open.length} ${open.length === 1 ? "host" : "hosts"}`, open.map((item) => `${item.address}: ${nameOf(item)}`).join("; "));
      res.json({ ok: true, decided: open.length });
    }),
  );

  router.delete(
    "/identities/:id",
    requireAdmin,
    route((req, res) => {
      const item = identityAt(parseWith(IdParam, req.params.id));
      aiStore.forget(item.id);
      ctx.audit.record(req, "ai.forget", item.address, nameOf(item));
      res.json({ ok: true });
    }),
  );

  router.delete(
    "/identities",
    requireAdmin,
    route((req, res) => {
      const forgotten = aiStore.forgetAll();
      ctx.audit.record(req, "ai.forget", "every host", `${forgotten} forgotten`);
      res.json({ ok: true, forgotten });
    }),
  );

  return router;
}
