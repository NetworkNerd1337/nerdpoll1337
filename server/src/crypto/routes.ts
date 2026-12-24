import { Router, type Response } from "express";
import { LogQuery, logPage, sendLogText } from "../scans/logHttp.js";
import { z } from "zod";
import { requireAdmin } from "../auth/middleware.js";
import type { AppContext } from "../context.js";
import { httpFail, parseWith, route } from "../http.js";
import { cbomOf } from "./cbomSource.js";
import { toCycloneDx16 } from "./cbom16.js";
import { certificatesCsv, endpointsCsv, findingsCsv } from "./csv.js";
import { EXPORT_MAX } from "../exports.js";
import { cryptoFindings, FINDING_RULES, SEVERITIES } from "./findings.js";
import { knownCrypto } from "./known.js";
import { cloudTunnels } from "./vpn.js";
import { keName } from "./ike.js";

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
    tlsVersion: z.enum(["TLSv1.3", "TLSv1.2", "TLSv1.1", "TLSv1", "SSLv3", "DTLSv1.3", "DTLSv1.2", "DTLSv1", "legacy"]).optional(),
    keyType: z.string().trim().min(1).max(40).optional(),
    expiresBefore: When.optional(),
    expiresAfter: When.optional(),
    tls: Flag.optional(),
    ssh: Flag.optional(),
    starttls: z.enum(["any", "upgraded", "missing"]).optional(),
    /** UDP (#93): only TCP or only UDP endpoints; only IKE endpoints, or none of them. */
    transport: z.enum(["tcp", "udp"]).optional(),
    ike: Flag.optional(),
    ikeVersion: z.enum(["IKEv2", "IKEv1"]).optional(),
    ikePostQuantum: Flag.optional(),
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
    ...Page,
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

/** Cloud tunnels checked against their gateways (#136); status narrows to one kind of match. */
const TunnelQuery = z
  .object({
    ...Page,
    networkId: z.coerce.number().int().positive().optional(),
    deviceId: z.coerce.number().int().positive().optional(),
    status: z.enum(["matched", "not_scanned", "silent", "findings"]).optional(),
    q: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

/** A CSV takes a list's filters, without paging: every row that matches. */
const EndpointCsvQuery = EndpointQuery.omit({ page: true, pageSize: true });
const CertificateCsvQuery = CertificateQuery.omit({ page: true, pageSize: true });
const FindingCsvQuery = FindingQuery.omit({ page: true, pageSize: true });

/** `networkIds=1,2`: the networks a CBOM covers; none, every network of devices. */
const CbomQuery = z
  .object({
    networkIds: z
      .string()
      .trim()
      .regex(/^\d{1,9}(,\d{1,9}){0,99}$/, "networkIds is a comma-separated list of network IDs.")
      .optional(),
    /** 1.6 for tools that do not read the current version yet (#182). */
    specVersion: z.enum(["1.6", "1.7"]).default("1.7"),
  })
  .strict();

const ScanQuery = z.object({ ...Page, networkId: z.coerce.number().int().positive().optional() }).strict();
const SummaryQuery = z.object({ networkId: z.coerce.number().int().positive().optional() }).strict();

function sendCsv(res: Response, filename: string, body: string): void {
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.send(body);
}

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
    "/tunnels",
    route((req, res) => {
      const { page, pageSize, status, ...filter } = parseWith(TunnelQuery, req.query);
      const all = cloudTunnels(ctx.db, ctx.crypto, filter);
      const counts = {
        all: all.length,
        matched: all.filter((tunnel) => tunnel.status === "matched").length,
        notScanned: all.filter((tunnel) => tunnel.status === "not_scanned").length,
        silent: all.filter((tunnel) => tunnel.status === "silent").length,
        findings: all.filter((tunnel) => tunnel.findings.some((finding) => finding.rule !== "vpn-no-pq")).length,
      };
      const items = all.filter((tunnel) =>
        !status ? true : status === "findings" ? tunnel.findings.some((finding) => finding.rule !== "vpn-no-pq") : tunnel.status === status,
      );
      // Groups in the names the IKE inventory uses (`ECP-384 (20)`), and each finding with its rule's severity and title.
      const rules = new Map(FINDING_RULES.map((rule) => [rule.id, rule]));
      const view = items.slice((page - 1) * pageSize, page * pageSize).map((tunnel) => ({
        ...tunnel,
        policy: { ...tunnel.policy, groups: tunnel.policy.groups.map(keName), addke: tunnel.policy.addke.map(keName) },
        common: tunnel.common ? { ...tunnel.common, groups: tunnel.common.groups.map(keName) } : null,
        findings: tunnel.findings.map((finding) => ({ ...finding, severity: rules.get(finding.rule)?.severity ?? "low", title: rules.get(finding.rule)?.title ?? finding.rule })),
      }));
      res.json({ items: view, total: items.length, page, pageSize, counts });
    }),
  );

  router.get(
    "/known",
    route((req, res) => {
      // Paged here (#108): the whole list of a large network is tens of thousands of rows, and the tab polls it.
      const { page, pageSize, ...filter } = parseWith(KnownQuery, req.query);
      const items = knownCrypto(ctx.db, filter);
      res.json({ items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length, page, pageSize });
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
    "/cbom",
    route((req, res) => {
      const query = parseWith(CbomQuery, req.query);
      const devices = ctx.networks.list().filter((network) => network.kind === "devices");
      let networks = devices;
      if (query.networkIds) {
        const ids = [...new Set(query.networkIds.split(",").map(Number))];
        networks = ids.map((id) => devices.find((network) => network.id === id) ?? httpFail("not_found", `Network ${id} not found, or it is not a network of devices.`));
      }
      const cbom = cbomOf(ctx.db, ctx.crypto, networks, { version: ctx.config.version, expiringDays: ctx.settings.get().cryptoExpiryWarningDays });
      ctx.audit.record(req, "crypto.export", networks.length === 1 ? String(networks[0]!.id) : "", `CBOM ${query.specVersion}, ${networks.length} network${networks.length === 1 ? "" : "s"}`);
      const name = networks.length === 1 ? networks[0]!.name.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 60) : "networks";
      res.setHeader("Content-Type", `application/vnd.cyclonedx+json; version=${query.specVersion}`);
      res.setHeader("Content-Disposition", `attachment; filename="nerdpoll-cbom-${name}.cdx.json"`);
      res.send(`${JSON.stringify(query.specVersion === "1.6" ? toCycloneDx16(cbom) : cbom, null, 2)}\n`);
    }),
  );

  router.get(
    "/endpoints.csv",
    route((req, res) => {
      const filter = parseWith(EndpointCsvQuery, req.query);
      const { items } = ctx.crypto.endpoints({ ...filter, expiresBefore: instant(filter.expiresBefore), expiresAfter: instant(filter.expiresAfter) }, 0, EXPORT_MAX);
      ctx.audit.record(req, "crypto.export", "", `endpoints, ${items.length} rows`);
      sendCsv(res, "nerdpoll-crypto-endpoints.csv", endpointsCsv(items));
    }),
  );

  router.get(
    "/certificates.csv",
    route((req, res) => {
      const filter = parseWith(CertificateCsvQuery, req.query);
      const { items } = ctx.crypto.certificates({ ...filter, expiresBefore: instant(filter.expiresBefore), expiresAfter: instant(filter.expiresAfter) }, 0, EXPORT_MAX);
      ctx.audit.record(req, "crypto.export", "", `certificates, ${items.length} rows`);
      sendCsv(res, "nerdpoll-crypto-certificates.csv", certificatesCsv(items, Date.now()));
    }),
  );

  router.get(
    "/findings.csv",
    route((req, res) => {
      const filter = parseWith(FindingCsvQuery, req.query);
      const items = cryptoFindings(ctx.db, ctx.crypto, filter as Parameters<typeof cryptoFindings>[2], { expiringDays: ctx.settings.get().cryptoExpiryWarningDays }).items.slice(0, EXPORT_MAX);
      ctx.audit.record(req, "crypto.export", "", `findings, ${items.length} rows`);
      sendCsv(res, "nerdpoll-crypto-findings.csv", findingsCsv(items));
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
    "/certificates/:id",
    route((req, res) => {
      res.json(ctx.crypto.certificate(parseWith(IdParam, req.params.id)) ?? httpFail("not_found", "Certificate not found."));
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
      // log: the newest lines, as before (#109); the whole log is paged at /scans/:id/log.
      res.json({ scan: ctx.crypto.scanToPublic(row), log: ctx.crypto.log.tail(row.id), changes: ctx.crypto.scanChanges(row.id) });
    }),
  );

  /** A crypto scan's log, line by line (#109): paged, searchable, problems only, or the newest page. */
  router.get(
    "/scans/:id/log",
    route((req, res) => {
      const row = ctx.crypto.scan(parseWith(IdParam, req.params.id)) ?? httpFail("not_found", "Crypto scan not found.");
      res.json(logPage(ctx.crypto.log, row.id, parseWith(LogQuery, req.query)));
    }),
  );

  router.get(
    "/scans/:id/log.txt",
    route((req, res) => {
      const row = ctx.crypto.scan(parseWith(IdParam, req.params.id)) ?? httpFail("not_found", "Crypto scan not found.");
      sendLogText(res, `nerdpoll-crypto-scan-${row.id}.log`, ctx.crypto.log.text(row.id));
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
