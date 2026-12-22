import { Router } from "express";
import { z } from "zod";
import { requireAdmin } from "../auth/middleware.js";
import type { AppContext } from "../context.js";
import { httpFail, parseWith, route } from "../http.js";
import { cryptoFindings, FINDING_RULES, SEVERITIES } from "./findings.js";
import { knownCrypto } from "./known.js";

const IdParam = z.coerce.number().int().positive();
const Page = {
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(5).max(200).default(25),
};
const Flag = z.enum(["true", "false"]).transform((value) => value === "true");
const When = z.iso.datetime({ offset: true }).or(z.iso.date());

const EndpointQuery = z
  .object({
    ...Page,
    networkId: z.coerce.number().int().positive().optional(),
    deviceId: z.coerce.number().int().positive().optional(),
    address: z.string().trim().min(1).max(100).optional(),
    port: z.coerce.number().int().min(1).max(65535).optional(),
    tlsVersion: z.enum(["TLSv1.3", "TLSv1.2", "TLSv1.1", "TLSv1", "SSLv3", "legacy"]).optional(),
    keyType: z.string().trim().min(1).max(40).optional(),
    expiresBefore: When.optional(),
    expiresAfter: When.optional(),
    tls: Flag.optional(),
    ssh: Flag.optional(),
    starttls: z.enum(["any", "upgraded", "missing"]).optional(),
    postQuantum: Flag.optional(),
    trusted: Flag.optional(),
    q: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

const CertificateQuery = z
  .object({
    ...Page,
    networkId: z.coerce.number().int().positive().optional(),
    keyType: z.string().trim().min(1).max(40).optional(),
    expiresBefore: When.optional(),
    expiresAfter: When.optional(),
    selfSigned: Flag.optional(),
    q: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

const SshQuery = z
  .object({
    ...Page,
    networkId: z.coerce.number().int().positive().optional(),
    deviceId: z.coerce.number().int().positive().optional(),
    address: z.string().trim().min(1).max(100).optional(),
    port: z.coerce.number().int().min(1).max(65535).optional(),
    postQuantum: Flag.optional(),
    legacy: Flag.optional(),
    algorithm: z
      .string()
      .trim()
      .regex(/^[\x21-\x7e]{1,100}$/, "An algorithm name is printable ASCII without spaces.")
      .optional(),
    hostKeyType: z.string().trim().min(1).max(64).optional(),
    q: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

const KnownQuery = z
  .object({
    networkId: z.coerce.number().int().positive().optional(),
    deviceId: z.coerce.number().int().positive().optional(),
    kind: z.enum(["snmp", "sshHostKey", "ipsec"]).optional(),
  })
  .strict();

const FindingQuery = z
  .object({
    ...Page,
    pageSize: z.coerce.number().int().min(5).max(500).default(50),
    networkId: z.coerce.number().int().positive().optional(),
    deviceId: z.coerce.number().int().positive().optional(),
    severity: z.enum(SEVERITIES as [string, ...string[]]).optional(),
    rule: z.enum(FINDING_RULES.map((rule) => rule.id) as [string, ...string[]]).optional(),
    q: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

const ScanQuery = z.object({ ...Page, networkId: z.coerce.number().int().positive().optional() }).strict();
const SummaryQuery = z.object({ networkId: z.coerce.number().int().positive().optional() }).strict();

/** A date alone means the start of that day, UTC. */
function instant(text: string | undefined): string | undefined {
  if (!text) return undefined;
  return new Date(text.length === 10 ? `${text}T00:00:00Z` : text).toISOString();
}

/** /api/crypto: what crypto scans found (#88, #89). Reading is for every user; cancelling a scan is for administrators. */
export function cryptoRoutes(ctx: AppContext): Router {
  const router = Router();

  router.get(
    "/summary",
    route((req, res) => {
      const query = parseWith(SummaryQuery, req.query);
      const expiringDays = ctx.settings.get().cryptoExpiryWarningDays;
      const { counts } = cryptoFindings(ctx.db, ctx.crypto, { networkId: query.networkId }, { expiringDays });
      res.json({ summary: { ...ctx.crypto.summary(query.networkId, Date.now(), expiringDays), findings: counts } });
    }),
  );

  router.get(
    "/endpoints",
    route((req, res) => {
      const query = parseWith(EndpointQuery, req.query);
      const { page, pageSize, ...filter } = query;
      const { items, total } = ctx.crypto.endpoints({ ...filter, expiresBefore: instant(filter.expiresBefore), expiresAfter: instant(filter.expiresAfter) }, (page - 1) * pageSize, pageSize);
      res.json({ items, total, page, pageSize });
    }),
  );

  router.get(
    "/endpoints/:id",
    route((req, res) => {
      const endpoint = ctx.crypto.endpoint(parseWith(IdParam, req.params.id)) ?? httpFail("not_found", "Endpoint not found.");
      res.json({ endpoint });
    }),
  );

  router.get(
    "/ssh",
    route((req, res) => {
      const { page, pageSize, postQuantum, legacy, ...filter } = parseWith(SshQuery, req.query);
      const { items, total } = ctx.crypto.endpoints({ ...filter, ssh: true, sshPostQuantum: postQuantum, sshLegacy: legacy }, (page - 1) * pageSize, pageSize);
      res.json({ items, total, page, pageSize });
    }),
  );

  router.get(
    "/known",
    route((req, res) => {
      const items = knownCrypto(ctx.db, parseWith(KnownQuery, req.query));
      res.json({ items, total: items.length });
    }),
  );

  router.get(
    "/findings",
    route((req, res) => {
      const { page, pageSize, ...filter } = parseWith(FindingQuery, req.query);
      const { items, counts, byRule } = cryptoFindings(ctx.db, ctx.crypto, filter as Parameters<typeof cryptoFindings>[2], { expiringDays: ctx.settings.get().cryptoExpiryWarningDays });
      res.json({ items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length, page, pageSize, counts, byRule, rules: FINDING_RULES });
    }),
  );

  router.get(
    "/certificates",
    route((req, res) => {
      const query = parseWith(CertificateQuery, req.query);
      const { page, pageSize, ...filter } = query;
      const { items, total } = ctx.crypto.certificates({ ...filter, expiresBefore: instant(filter.expiresBefore), expiresAfter: instant(filter.expiresAfter) }, (page - 1) * pageSize, pageSize);
      res.json({ items, total, page, pageSize });
    }),
  );

  router.get(
    "/certificates/:id/pem",
    route((req, res) => {
      const found = ctx.crypto.certificatePem(parseWith(IdParam, req.params.id)) ?? httpFail("not_found", "Certificate not found.");
      const name = (found.commonName || "certificate").replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 80);
      res.setHeader("Content-Type", "application/x-pem-file");
      res.setHeader("Content-Disposition", `attachment; filename="${name}.pem"`);
      res.send(found.pem);
    }),
  );

  router.get(
    "/scans",
    route((req, res) => {
      const query = parseWith(ScanQuery, req.query);
      const { items, total } = ctx.crypto.scans({ networkId: query.networkId, offset: (query.page - 1) * query.pageSize, limit: query.pageSize });
      res.json({ items: items.map((row) => ctx.crypto.scanToPublic(row)), total, page: query.page, pageSize: query.pageSize });
    }),
  );

  router.get(
    "/scans/:id",
    route((req, res) => {
      const row = ctx.crypto.scan(parseWith(IdParam, req.params.id)) ?? httpFail("not_found", "Crypto scan not found.");
      res.json({ scan: ctx.crypto.scanToPublic(row), log: row.log });
    }),
  );

  router.post(
    "/scans/:id/cancel",
    requireAdmin,
    route((req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const row = ctx.crypto.scan(id) ?? httpFail("not_found", "Crypto scan not found.");
      if (!ctx.cryptoScans.cancel(id)) httpFail("conflict", "That crypto scan is not running.");
      ctx.audit.record(req, "crypto.scan_cancel", ctx.networks.byId(row.network_id)?.name ?? String(row.network_id), `crypto scan ${id}`);
      res.json({ ok: true });
    }),
  );

  return router;
}
