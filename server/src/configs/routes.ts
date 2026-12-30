/** Search configurations, and the rules they are checked against (#275): for everyone, by masked text; administrators make the rules. */
import { Router, type Request } from "express";
import { z } from "zod";
import { withAcceptances, type Acceptance } from "../acceptances/store.js";
import { requireAdmin } from "../auth/middleware.js";
import type { AppContext } from "../context.js";
import { DeviceFieldFilter, SiteFilter } from "../devices/filter.js";
import { configMatchesTable, configRuleResultsTable, EXPORT_MAX, sendCsv } from "../exports.js";
import { httpFail, parseWith, route } from "../http.js";
import type { Problem } from "./lines.js";
import { holdsSecret, RESULT_STATUSES, type RuleInput, type RuleResult } from "./rules.js";
import { LINES_SHOWN, searchConfigs } from "./search.js";

const Page = { page: z.coerce.number().int().min(1).max(100_000).default(1), pageSize: z.coerce.number().int().min(5).max(200).default(25) };
const NetworkId = z.coerce.number().int().positive().optional();
const IdParam = z.coerce.number().int().positive();

const Search = {
  /** Part of a line; * stands for any characters. */
  text: z.string().trim().min(2, "Give at least 2 characters.").max(200),
  /** true: the devices with no such line. */
  without: z.enum(["true", "false"]).default("false"),
  networkId: NetworkId,
  ...DeviceFieldFilter,
};
const letters = (query: { text: string }) => query.text.replace(/[*\s]/g, "").length >= 2;
const LETTERS = { message: "Give at least 2 characters besides *.", path: ["text"] };
export const ConfigSearchQuery = z.object({ ...Page, ...Search }).strict().refine(letters, LETTERS);
export const ConfigSearchExportQuery = z.object(Search).strict().refine(letters, LETTERS);

const Results = { ruleId: NetworkId, deviceId: NetworkId, networkId: NetworkId, ...SiteFilter, status: z.enum(RESULT_STATUSES).default("breaks"), accepted: z.enum(["true", "false", "any"]).default("false") };
export const ConfigResultQuery = z.object({ ...Page, ...Results }).strict();
export const ConfigResultExportQuery = z.object(Results).strict();

const Line = z.string().trim().min(1).max(300).refine((line) => !/[\r\n]/.test(line), "One line each.");
const Lines = z.array(Line).max(50).default([]);
const Scope = (max: number) => z.string().trim().max(max).default("");
export const ConfigRuleBody = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500).default(""),
    must: Lines,
    mustNot: Lines,
    section: z.string().trim().max(300).refine((line) => !/[\r\n]/.test(line), "One line.").default(""),
    networkId: z.number().int().positive().nullable().default(null),
    site: Scope(80),
    vendor: Scope(100),
    platform: Scope(300),
    role: Scope(40),
    enabled: z.boolean().default(true),
  })
  .strict();

/** A save waits this long for its check, so that a small inventory's answer has the counts. */
const CHECK_WAIT_MS = 2_000;

/** The rule as given, once it is one NerdPoll can check. */
function checked(ctx: AppContext, body: RuleInput, except?: number): RuleInput {
  if (body.must.length + body.mustNot.length === 0) httpFail("invalid", "must: Give at least one line a device must have, or must not have.");
  // Only stars would match every line, or none.
  for (const line of [...body.must, ...body.mustNot, ...(body.section ? [body.section] : [])]) if (!line.replace(/[*\s]/g, "")) httpFail("invalid", "must: A line needs more than *.");
  const secret = body.must.some((line) => holdsSecret(line, body.section)) ? "must" : body.mustNot.some((line) => holdsSecret(line, body.section)) ? "mustNot" : holdsSecret(body.section) ? "section" : "";
  if (secret) httpFail("invalid", `${secret}: A line holds a password or key. Everyone can read a rule, and NerdPoll checks configurations with their secrets masked. Put * in its place.`);
  if (body.networkId !== null && ctx.networks.byId(body.networkId)?.kind !== "devices") httpFail("invalid", "networkId: Choose a network of devices.");
  if (ctx.configRules.taken(body.name, except)) httpFail("conflict", "A rule has this name already.");
  return body;
}

/** A problem with the lines it is about, as the masked backup has them. */
type Shown = Problem & { sectionText: string; text: string };
const shown = (ctx: AppContext, { problems, ...result }: RuleResult & { accepted: Acceptance | null }) => {
  const lines = problems.some((problem) => problem.line || problem.section) && result.backupId !== null ? ctx.configTexts.lines(result.device.id, result.backupId) : null;
  const at = (line: number | null) => (line ? (lines?.[line - 1] ?? "").trim().slice(0, 500) : "");
  return { ...result, problems: problems.map((problem): Shown => ({ ...problem, sectionText: at(problem.section), text: at(problem.line) })) };
};

export function configRoutes(ctx: AppContext): Router {
  const router = Router();
  const search = (query: z.infer<typeof ConfigSearchExportQuery>, req: Request, linesPerDevice: number) => {
    // Whoever left does not wait for the rest.
    let gone = false;
    req.res?.once("close", () => (gone = true));
    return searchConfigs(ctx.db, ctx.configTexts, { ...query, without: query.without === "true" }, { linesPerDevice, stopped: () => gone });
  };

  router.get(
    "/search",
    route(async (req, res) => {
      const { page, pageSize, ...query } = parseWith(ConfigSearchQuery, req.query);
      const { matches, ...counts } = await search(query, req, LINES_SHOWN);
      res.json({ items: matches.slice((page - 1) * pageSize, page * pageSize), total: matches.length, page, pageSize, ...counts });
    }),
  );
  router.get(
    "/search/export.csv",
    route(async (req, res) => {
      const query = parseWith(ConfigSearchExportQuery, req.query);
      const { matches, notSearched } = await search(query, req, EXPORT_MAX);
      if (notSearched > 0) httpFail("conflict", "NerdPoll is still reading the configurations. Try again in a moment.");
      const table = configMatchesTable(matches);
      // What was searched for stays out of the log: it may be anything someone typed.
      ctx.audit.record(req, "config.search_export", "", `${table.rows.length} rows`);
      sendCsv(res, "nerdpoll-configuration-search.csv", table);
    }),
  );

  router.get(
    "/rules",
    route((_req, res) => {
      const counts = ctx.configRules.counts();
      res.json({ items: ctx.configRules.list().map((rule) => ({ ...rule, counts: counts.get(rule.id) ?? { follows: 0, breaks: 0, accepted: 0, nothing: 0, unchecked: 0 } })), checking: ctx.configRules.checking });
    }),
  );
  router.get(
    "/rules/results",
    route(async (req, res) => {
      const { page, pageSize, accepted, ...filter } = parseWith(ConfigResultQuery, req.query);
      const items = withAcceptances(ctx.configRules.results(filter), ctx.acceptances.current("config"), filter.status === "breaks" ? accepted : "any");
      res.json({ items: items.slice((page - 1) * pageSize, page * pageSize).map((item) => shown(ctx, item)), total: items.length, page, pageSize, checking: ctx.configRules.checking });
    }),
  );
  router.get(
    "/rules/results/export.csv",
    route((req, res) => {
      const { accepted, ...filter } = parseWith(ConfigResultExportQuery, req.query);
      const items = withAcceptances(ctx.configRules.results(filter), ctx.acceptances.current("config"), filter.status === "breaks" ? accepted : "any").slice(0, EXPORT_MAX);
      ctx.audit.record(req, "config_rule.export", "", `${items.length} rows`);
      sendCsv(res, "nerdpoll-configuration-rules.csv", configRuleResultsTable(items));
    }),
  );
  router.post(
    "/rules",
    requireAdmin,
    route(async (req, res) => {
      const rule = ctx.configRules.create(checked(ctx, parseWith(ConfigRuleBody, req.body)));
      ctx.audit.record(req, "config_rule.create", rule.name);
      await ctx.configRules.settled(CHECK_WAIT_MS);
      res.status(201).json({ rule });
    }),
  );
  router.put(
    "/rules/:id",
    requireAdmin,
    route(async (req, res) => {
      const { id } = ctx.configRules.byId(parseWith(IdParam, req.params.id)) ?? httpFail("not_found", "Rule not found.");
      const rule = ctx.configRules.update(id, checked(ctx, parseWith(ConfigRuleBody, req.body), id));
      ctx.audit.record(req, "config_rule.update", rule.name);
      await ctx.configRules.settled(CHECK_WAIT_MS);
      res.json({ rule });
    }),
  );
  router.delete(
    "/rules/:id",
    requireAdmin,
    route((req, res) => {
      const rule = ctx.configRules.byId(parseWith(IdParam, req.params.id)) ?? httpFail("not_found", "Rule not found.");
      ctx.configRules.delete(rule);
      ctx.audit.record(req, "config_rule.delete", rule.name);
      res.json({ ok: true });
    }),
  );
  return router;
}
