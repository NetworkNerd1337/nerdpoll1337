// HTTPS (#218). An administrator turns it on with a certificate of their own, or one that NerdPoll makes (#223). No route returns the private key.
import { Router, type Request } from "express";
import { z } from "zod";
import { requireAdmin } from "../auth/middleware.js";
import type { AppContext } from "../context.js";
import { parseWith, route } from "../http.js";
import { KEY_CHOICES, MAX_NAMES, suggestedNames } from "./generate.js";
import { nameOf, type Upload } from "./material.js";
import type { HttpsStatus } from "./service.js";

/** No certificate file comes near it, and it keeps a wrong file from being read at all. */
const MAX_FILE = 512 * 1024;
const TOO_LARGE = "This file is too large for a certificate or a key.";
const File = z.string().trim().min(1, "The file is empty.").max(Math.ceil((MAX_FILE * 4) / 3), TOO_LARGE);

export const HttpsUploadBody = z
  .object({
    /** Each file is PEM text, or its bytes in base64. */
    certificate: File,
    key: File.optional(),
    password: z.string().max(1024).optional(),
    authorities: z.array(File).max(20).optional(),
    /** Use it although browsers turn it down. */
    anyway: z.boolean().optional(),
  })
  .strict();
export const HttpsGenerateBody = z
  .object({
    /** The host names and addresses people open NerdPoll at. */
    names: z.array(z.string().trim().min(1).max(260)).min(1, "Give at least one name or address.").max(MAX_NAMES, `Give ${MAX_NAMES} names or fewer.`),
    key: z.enum(KEY_CHOICES).default("rsa-4096"),
    autoRenew: z.boolean().optional(),
  })
  .strict();
export const HttpsRenewalBody = z.object({ autoRenew: z.boolean() }).strict();
export const HttpsAuthoritiesBody = z.object({ authorities: z.array(File).min(1).max(20) }).strict();
const Id = z.string().regex(/^[0-9a-f]{64}$/i, "Give the SHA-256 fingerprint in hex, without colons.");

const bytes = (text: string): Buffer => (text.includes("-----BEGIN ") ? Buffer.from(text, "utf8") : Buffer.from(text, "base64"));

function uploadOf(body: z.infer<typeof HttpsUploadBody>): Upload {
  return {
    certificate: bytes(body.certificate),
    ...(body.key === undefined ? {} : { key: bytes(body.key) }),
    ...(body.password === undefined ? {} : { password: body.password }),
    authorities: (body.authorities ?? []).map(bytes),
  };
}

/** A generated certificate, for the audit log. */
export const madeOf = (certificate: NonNullable<HttpsStatus["certificate"]>): string =>
  `generated certificate ${certificate.fingerprint.slice(0, 23)}…, ${certificate.key}, for ${certificate.names.join(", ").slice(0, 200)}, until ${certificate.notAfter.slice(0, 10)}`;

export function httpsRoutes(ctx: AppContext): Router {
  const router = Router();
  const encrypted = (req: Request) => (req.socket as { encrypted?: boolean }).encrypted === true;
  const answer = (req: Request) => ({
    https: {
      ...ctx.https.status(),
      /** How this request came: over HTTPS to NerdPoll itself, through a proxy that speaks HTTPS, or in the clear. */
      reached: encrypted(req) ? "https" : req.secure ? "proxy" : "http",
      host: req.hostname ?? "",
      /** What a certificate made here starts with. */
      suggestedNames: suggestedNames(req.hostname ?? "", ctx.config.install === "docker"),
      coversHost: ctx.https.coversHost(req.hostname ?? ""),
      /** How NerdPoll runs, as far as it knows. */
      runs: ctx.config.install === "docker" ? "docker" : ctx.config.service ? "service" : "terminal",
    },
  });

  router.get(
    "/",
    requireAdmin,
    route((req, res) => {
      res.json(answer(req));
    }),
  );

  // What the daily check found. Every page load asks for it, so it looks at nothing itself.
  router.get(
    "/expiry",
    requireAdmin,
    route((_req, res) => {
      res.json({ expiry: ctx.https.expiry() });
    }),
  );

  router.post(
    "/generate",
    requireAdmin,
    route(async (req, res) => {
      const body = parseWith(HttpsGenerateBody, req.body);
      const { replaced } = await ctx.https.generate(body, req.auth!.user.username);
      const { certificate, on } = ctx.https.status();
      ctx.audit.record(req, "https.generate", certificate!.name, `${madeOf(certificate!)}${replaced ? ", in place of the one before" : ""}${on ? "" : "; not in use while NERDPOLL_HTTPS=off"}`);
      res.json(answer(req));
    }),
  );

  router.post(
    "/renew",
    requireAdmin,
    route(async (req, res) => {
      await ctx.https.renew(req.auth!.user.username);
      const { certificate } = ctx.https.status();
      ctx.audit.record(req, "https.renew", certificate!.name, madeOf(certificate!));
      res.json(answer(req));
    }),
  );

  router.patch(
    "/",
    requireAdmin,
    route((req, res) => {
      const { autoRenew } = parseWith(HttpsRenewalBody, req.body);
      ctx.https.setAutoRenew(autoRenew);
      ctx.audit.record(req, "https.auto_renew", ctx.https.status().certificate!.name, autoRenew ? "renews by itself 60 days before it expires" : "no longer renews by itself");
      res.json(answer(req));
    }),
  );

  router.post(
    "/check",
    requireAdmin,
    route(async (req, res) => {
      const body = parseWith(HttpsUploadBody, req.body);
      res.json({ check: await ctx.https.check(uploadOf(body), req.hostname ?? "") });
    }),
  );

  // Upload a certificate and serve with it. A second one takes the place of the first without a pause.
  router.put(
    "/",
    requireAdmin,
    route(async (req, res) => {
      const body = parseWith(HttpsUploadBody, req.body);
      const { replaced, warnings } = await ctx.https.install(uploadOf(body), req.hostname ?? "", req.auth!.user.username, body.anyway);
      const { certificate, on } = ctx.https.status();
      ctx.audit.record(req, replaced ? "https.replace" : "https.on", certificate!.name, `certificate ${certificate!.fingerprint.slice(0, 23)}…, from ${certificate!.selfSigned ? "itself" : certificate!.issuer}, until ${certificate!.notAfter.slice(0, 10)}${on ? "" : "; not in use while NERDPOLL_HTTPS=off"}`);
      res.json({ ...answer(req), warnings });
    }),
  );

  router.post(
    "/on",
    requireAdmin,
    route((req, res) => {
      ctx.https.turnOn();
      ctx.audit.record(req, "https.on", ctx.https.status().certificate!.name, "with the stored certificate");
      res.json(answer(req));
    }),
  );

  router.post(
    "/off",
    requireAdmin,
    route((req, res) => {
      const { certificate } = ctx.https.status();
      ctx.https.turnOff();
      ctx.audit.record(req, "https.off", certificate?.name ?? "", "plain HTTP from now on; the certificate is kept");
      res.json(answer(req));
    }),
  );

  router.delete(
    "/certificate",
    requireAdmin,
    route((req, res) => {
      const { certificate } = ctx.https.status();
      ctx.https.forget();
      ctx.audit.record(req, "https.certificate_delete", certificate!.name, "with its private key");
      res.json(answer(req));
    }),
  );

  router.post(
    "/authorities",
    requireAdmin,
    route((req, res) => {
      const body = parseWith(HttpsAuthoritiesBody, req.body);
      const { added, known } = ctx.https.trust(body.authorities.map(bytes), req.auth!.user.username);
      for (const item of added) ctx.audit.record(req, "https.trust", item.name, `CA certificate ${item.fingerprint.slice(0, 23)}…, until ${item.notAfter.slice(0, 10)}`);
      res.status(added.length > 0 ? 201 : 200).json({ added, known, ...answer(req) });
    }),
  );

  router.delete(
    "/authorities/:id",
    requireAdmin,
    route((req, res) => {
      const item = ctx.https.distrust(parseWith(Id, req.params.id).toLowerCase());
      ctx.audit.record(req, "https.distrust", item.name, `CA certificate ${item.fingerprint.slice(0, 23)}…`);
      res.json(answer(req));
    }),
  );

  // Anyone signed in: their computer must trust it, and every visitor is sent the rest of the chain anyway.
  router.get(
    "/authorities/:id",
    route((req, res) => {
      const certificate = ctx.https.authority(parseWith(Id, req.params.id).toLowerCase());
      const name = nameOf(certificate).replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "ca";
      res.setHeader("Content-Disposition", `attachment; filename="${name}.crt"`);
      // A computer opens it as a certificate and offers to trust it.
      res.type("application/x-x509-ca-cert").send(certificate.toString());
    }),
  );

  return router;
}
