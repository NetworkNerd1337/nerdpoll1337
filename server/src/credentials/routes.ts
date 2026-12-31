import { createPrivateKey, X509Certificate } from "node:crypto";
import { Router } from "express";
import ssh2 from "ssh2";
import { z } from "zod";
import { requireAdmin } from "../auth/middleware.js";
import { isControllerCredential } from "../controllers/open.js";
import { NodeLostError } from "../cluster/work.js";
import { CONTROLLERS, isController, REGION_HOSTS } from "../controllers/products.js";
import type { AppContext } from "../context.js";
import { httpFail, parseWith, route } from "../http.js";
import { AZURE_CLOUDS, type AzureCloud } from "../cloud/azure/api.js";
import { parseGcpKey } from "../cloud/gcp/key.js";
import { credentialsTable, sendCsv } from "../exports.js";
import { AUTH_PROTOCOLS, PRIV_PROTOCOLS, type CredentialInput } from "./store.js";

const printable = (max: number, label: string) =>
  z
    .string()
    .max(max)
    .regex(/^[\x20-\x7e]*$/, `${label} must use printable ASCII characters.`);

/** A secret field: omit to keep, null to clear, a string to replace. */
const secret = (max: number, label: string, min = 1) =>
  z.union([z.null(), printable(max, label).min(min, `${label} needs at least ${min} characters.`)]).optional();

const privateKey = z
  .union([
    z.null(),
    z
      .string()
      .max(16384)
      .refine((value) => /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(value), "Paste a PEM or OpenSSH private key."),
  ])
  .optional();

const Base = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().max(500).optional(),
});

const SnmpV2c = Base.extend({
  kind: z.literal("snmp_v2c"),
  secrets: z.object({ secret: secret(128, "The community string") }).strict().default({}),
}).strict();

const SnmpV3 = Base.extend({
  kind: z.literal("snmp_v3"),
  username: printable(64, "The user name").min(1),
  snmpLevel: z.enum(["noAuthNoPriv", "authNoPriv", "authPriv"]),
  authProtocol: z.enum(AUTH_PROTOCOLS).nullable().optional(),
  privProtocol: z.enum(PRIV_PROTOCOLS).nullable().optional(),
  context: printable(64, "The context").optional(),
  secrets: z
    .object({
      authKey: secret(256, "The authentication passphrase", 8),
      privKey: secret(256, "The privacy passphrase", 8),
    })
    .strict()
    .default({}),
}).strict();

const Ssh = Base.extend({
  kind: z.literal("ssh"),
  username: printable(64, "The user name").min(1),
  secrets: z
    .object({
      secret: secret(256, "The password"),
      privateKey,
      passphrase: secret(256, "The passphrase"),
    })
    .strict()
    .default({}),
}).strict();

/** AWS: an access key, and optionally a role to assume with it. */
const Aws = Base.extend({
  kind: z.literal("aws"),
  username: z
    .string()
    .trim()
    .regex(/^[A-Z0-9]{16,128}$/, "The access key ID is 16 to 128 capital letters and digits, such as AKIA followed by 16 more."),
  roleArn: z
    .string()
    .trim()
    .max(2048)
    .regex(/^(arn:aws(-[a-z]+)*:iam::\d{12}:role\/[\w+=,.@/-]+)?$/, "Enter a role ARN such as arn:aws:iam::111122223333:role/NerdPollReadOnly, or leave it empty.")
    .default(""),
  secrets: z
    .object({
      secret: secret(128, "The secret access key", 16),
      externalId: z
        .union([
          z.null(),
          z
            .string()
            .min(2, "The external ID needs at least 2 characters.")
            .max(1224)
            .regex(/^[\w+=,.@:/-]+$/, "The external ID uses letters, digits, and + = , . @ : / - _ only."),
        ])
        .optional(),
    })
    .strict()
    .default({}),
}).strict();

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Azure: a service principal (application) with a client secret, in one directory (tenant) of one of Azure's clouds (#330). */
const Azure = Base.extend({
  kind: z.literal("azure"),
  cloud: z.enum(Object.keys(AZURE_CLOUDS) as AzureCloud[]).optional(),
  tenantId: z.string().trim().toLowerCase().regex(GUID, "The directory (tenant) ID is a GUID, such as 00000000-0000-0000-0000-000000000000."),
  username: z.string().trim().toLowerCase().regex(GUID, "The application (client) ID is a GUID, such as 00000000-0000-0000-0000-000000000000."),
  secrets: z
    .object({ secret: secret(256, "The client secret", 8) })
    .strict()
    .default({}),
}).strict();

/**
 * GCP: a service account's JSON key file, pasted whole. NerdPoll keeps its
 * email, its project, and its private key (encrypted), and drops the rest.
 */
const Gcp = Base.extend({
  kind: z.literal("gcp"),
  secrets: z
    .object({ secret: z.union([z.null(), z.string().min(1).max(16384, "The key file is longer than a service account key.")]).optional() })
    .strict()
    .default({}),
}).strict();

const PEM_BEGIN = "-----BEGIN CERTIFICATE-----";
const PEM_END = "-----END CERTIFICATE-----";

/** The PEM certificates in a text, and whatever stands outside them. Each part of the text is read once. */
export function pemCertificates(text: string): { blocks: string[]; rest: string } {
  const blocks: string[] = [];
  let rest = "";
  let at = 0;
  for (;;) {
    const start = text.indexOf(PEM_BEGIN, at);
    const end = start < 0 ? -1 : text.indexOf(PEM_END, start + PEM_BEGIN.length);
    if (end < 0) return { blocks, rest: rest + text.slice(at) };
    rest += text.slice(at, start);
    at = end + PEM_END.length;
    blocks.push(text.slice(start, at));
  }
}

/** One or more PEM certificates that parse, or "". */
function certificatesValid(text: string): boolean {
  if (text.trim() === "") return true;
  const { blocks, rest } = pemCertificates(text);
  if (blocks.length === 0 || rest.trim() !== "") return false;
  try {
    for (const block of blocks) new X509Certificate(block);
    return true;
  } catch {
    return false;
  }
}

const certificates = (label: string) =>
  z
    .string()
    .max(65536)
    .refine(certificatesValid, `${label} must be one or more PEM certificates, each from -----BEGIN CERTIFICATE----- to -----END CERTIFICATE-----.`)
    .transform((value) => value.trim())
    .optional();

const tlsName = z
  .string()
  .trim()
  .max(253)
  .regex(/^([A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*|[0-9A-Fa-f:.]+)?$/, "The TLS name is a host name such as core1.example.com, an IP address, or empty.")
  .optional();

/** An API key sent in a header: printable, without a space. */
const apiKey = z
  .object({
    secret: z.union([z.null(), z.string().trim().min(16, "The API key is longer than that.").max(512).regex(/^[\x21-\x7e]+$/, "The API key has no spaces.")]).optional(),
  })
  .strict()
  .default({});

/** The address of a controller: HTTPS, a host, and a port when it is not 443. A path or a user name in it is refused. */
const controllerUrl = z
  .string()
  .trim()
  .max(300)
  .transform((value, context) => {
    let url: URL | null;
    try {
      url = new URL(/^[a-z]+:\/\//i.test(value) ? value : `https://${value}`);
    } catch {
      url = null;
    }
    if (!url || url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      context.addIssue({ code: "custom", message: "Enter the address alone, such as https://unifi.example.com or https://192.0.2.10:8443. It must use HTTPS." });
      return z.NEVER;
    }
    return url.origin;
  });

/** UniFi (#305): a console's address and an API key made on it. */
const Unifi = Base.extend({ kind: z.literal("unifi"), url: controllerUrl, caCertificate: certificates("The certificate"), tlsServerName: tlsName, secrets: apiKey }).strict();

/** The host of a product's region: one of a fixed list, the first when none is given. */
const regionUrl = (kind: keyof typeof REGION_HOSTS) =>
  controllerUrl.refine((url) => REGION_HOSTS[kind].some((host) => url === `https://${host}`), `Choose one of ${REGION_HOSTS[kind].join(", ")}.`).default(`https://${REGION_HOSTS[kind][0]}`);

/** Meraki (#306): a dashboard API key, and the region's host it is for. */
const Meraki = Base.extend({ kind: z.literal("meraki"), url: regionUrl("meraki"), secrets: apiKey }).strict();

/** Juniper Mist (#307): an API token, and the cloud it is for. */
const Mist = Base.extend({ kind: z.literal("mist"), url: regionUrl("mist"), secrets: apiKey }).strict();

/** Aruba Central (#307): the ID and secret of an API client, and the cluster the account is on. */
const ArubaCentral = Base.extend({
  kind: z.literal("aruba_central"),
  url: regionUrl("aruba_central"),
  username: z.string().trim().min(8, "The client ID is longer than that.").max(200).regex(/^[\w.-]+$/, "The client ID uses letters, digits, and . _ - only."),
  secrets: z
    .object({ secret: secret(512, "The client secret", 8) })
    .strict()
    .default({}),
}).strict();

/** Catalyst Center (#307): its address, and a user with the observer role. A user name in Basic authentication has no colon. */
const CatalystCenter = Base.extend({
  kind: z.literal("catalyst_center"),
  url: controllerUrl,
  username: printable(64, "The user name").min(1).regex(/^[^:]*$/, "The user name has no colon."),
  caCertificate: certificates("The certificate"),
  tlsServerName: tlsName,
  secrets: z
    .object({ secret: secret(256, "The password") })
    .strict()
    .default({}),
}).strict();

/** vCenter (#308): its address, and a user with the read-only role, such as nerdpoll@vsphere.local. */
const Vcenter = Base.extend({
  kind: z.literal("vcenter"),
  url: controllerUrl,
  username: printable(256, "The user name").min(1),
  caCertificate: certificates("The certificate"),
  tlsServerName: tlsName,
  secrets: z
    .object({ secret: secret(256, "The password") })
    .strict()
    .default({}),
}).strict();

/** Proxmox VE (#308): a node's address, and an API token's ID and secret. */
const Proxmox = Base.extend({
  kind: z.literal("proxmox"),
  url: controllerUrl,
  username: z.string().trim().max(200).regex(/^[^\s:/!=@]+@[\w.-]+![\w.-]+$/, "Enter the whole token ID, such as nerdpoll@pve!discovery."),
  caCertificate: certificates("The certificate"),
  tlsServerName: tlsName,
  secrets: z
    .object({ secret: secret(256, "The token secret", 8) })
    .strict()
    .default({}),
}).strict();

/**
 * gNMI (#155): a user name and password sent as gRPC metadata, mutual TLS with a client certificate and key, or both.
 * TLS is on and checks the device's certificate unless plaintext is true; nothing turns that check off.
 */
const Gnmi = Base.extend({
  kind: z.literal("gnmi"),
  username: printable(64, "The user name").optional(),
  caCertificate: certificates("The CA certificate"),
  clientCertificate: certificates("The client certificate"),
  tlsServerName: tlsName,
  plaintext: z.boolean().optional(),
  secrets: z
    .object({
      secret: secret(256, "The password"),
      privateKey,
      passphrase: secret(256, "The passphrase"),
    })
    .strict()
    .default({}),
}).strict();

export const CredentialBody = z.discriminatedUnion("kind", [SnmpV2c, SnmpV3, Ssh, Aws, Azure, Gcp, Gnmi, Unifi, Meraki, Mist, ArubaCentral, CatalystCenter, Vcenter, Proxmox]);
const IdParam = z.coerce.number().int().positive();
/** host is the device to try; a cloud credential needs none. */
/** How long a test on another node may take: longer than any one protocol's own limit. */
const TEST_LIMIT_MS = 60_000;
export const TestBody = z.object({ host: z.string().trim().min(1).max(253).optional(), port: z.number().int().min(1).max(65535).optional(), node: z.string().trim().min(1).max(60).optional() }).strict();

function toInput(body: z.infer<typeof CredentialBody>): CredentialInput {
  const base = { name: body.name, kind: body.kind, description: body.description };
  if (body.kind === "snmp_v2c") return { ...base, secrets: body.secrets };
  if (body.kind === "aws") return { ...base, username: body.username, roleArn: body.roleArn, secrets: body.secrets };
  if (body.kind === "azure") return { ...base, username: body.username, tenantId: body.tenantId, cloud: body.cloud, secrets: body.secrets };
  if (body.kind === "unifi") return { ...base, controller: { url: body.url, caCertificate: body.caCertificate, tlsServerName: body.tlsServerName }, secrets: body.secrets };
  if (body.kind === "meraki" || body.kind === "mist") return { ...base, controller: { url: body.url }, secrets: body.secrets };
  if (body.kind === "aruba_central") return { ...base, username: body.username, controller: { url: body.url }, secrets: body.secrets };
  if (body.kind === "catalyst_center" || body.kind === "vcenter" || body.kind === "proxmox") return { ...base, username: body.username, controller: { url: body.url, caCertificate: body.caCertificate, tlsServerName: body.tlsServerName }, secrets: body.secrets };
  if (body.kind === "gcp") {
    const file = body.secrets.secret;
    if (typeof file !== "string") return { ...base, secrets: { secret: file } };
    const key = parseGcpKey(file);
    if ("error" in key) httpFail("invalid", `secrets.secret: ${key.error}`);
    return { ...base, username: key.clientEmail, tenantId: key.projectId, secrets: { secret: key.privateKey } };
  }
  if (body.kind === "gnmi") {
    const { privateKey: key, passphrase } = body.secrets;
    if (typeof key === "string") {
      let parsed;
      try {
        parsed = createPrivateKey({ key, format: "pem", ...(passphrase ? { passphrase } : {}) });
      } catch {
        httpFail("invalid", "secrets.privateKey: The client key could not be read. Check the key and its passphrase.");
      }
      if (body.clientCertificate && !new X509Certificate(pemCertificates(body.clientCertificate).blocks[0]!).checkPrivateKey(parsed)) {
        httpFail("invalid", "secrets.privateKey: The client key does not belong to the client certificate.");
      }
    }
    return {
      ...base,
      username: body.username,
      gnmi: { caCertificate: body.caCertificate, clientCertificate: body.clientCertificate, tlsServerName: body.tlsServerName, plaintext: body.plaintext },
      secrets: body.secrets,
    };
  }
  if (body.kind === "ssh") {
    if (typeof body.secrets.privateKey === "string") {
      const parsed = ssh2.utils.parseKey(body.secrets.privateKey, body.secrets.passphrase ?? undefined);
      if (parsed instanceof Error) httpFail("invalid", "secrets.privateKey: The private key could not be read. Check the key and its passphrase.");
    }
    return { ...base, username: body.username, secrets: body.secrets };
  }
  const level = body.snmpLevel;
  return {
    ...base,
    username: body.username,
    snmpLevel: level,
    authProtocol: level === "noAuthNoPriv" ? null : (body.authProtocol ?? null),
    privProtocol: level === "authPriv" ? (body.privProtocol ?? null) : null,
    context: body.context ?? "",
    secrets: {
      authKey: level === "noAuthNoPriv" ? null : body.secrets.authKey,
      privKey: level === "authPriv" ? body.secrets.privKey : null,
    },
  };
}

export function credentialRoutes(ctx: AppContext): Router {
  const router = Router();

  // Everyone signed in may see which credentials exist (names and kinds), never their secrets.
  router.get(
    "/",
    route((req, res) => {
      const admin = req.auth!.user.role === "admin";
      const counts = ctx.devices.credentialCounts();
      res.json({
        items: ctx.credentials.list().map((row) => {
          const item = ctx.credentials.toPublic(row);
          return admin ? { ...item, deviceCount: counts.get(row.id) ?? 0 } : { id: item.id, name: item.name, kind: item.kind, description: item.description };
        }),
      });
    }),
  );

  /** Names, kinds, and where each is used, as CSV (#104). Whether a secret is set, never the secret. */
  router.get(
    "/export.csv",
    requireAdmin,
    route((req, res) => {
      parseWith(z.object({}).strict(), req.query);
      const counts = ctx.devices.credentialCounts();
      const items = ctx.credentials.list().map((row) => ({ ...ctx.credentials.toPublic(row), deviceCount: counts.get(row.id) ?? 0 }));
      ctx.audit.record(req, "credential.export", "", `${items.length} rows`);
      sendCsv(res, "nerdpoll-credentials.csv", credentialsTable(items));
    }),
  );

  router.get(
    "/:id",
    requireAdmin,
    route((req, res) => {
      const row = ctx.credentials.byId(parseWith(IdParam, req.params.id)) ?? httpFail("not_found", "Credential not found.");
      res.json({ credential: ctx.credentials.toPublic(row) });
    }),
  );

  router.post(
    "/",
    requireAdmin,
    route((req, res) => {
      const body = parseWith(CredentialBody, req.body);
      const row = ctx.credentials.create(toInput(body));
      ctx.audit.record(req, "credential.create", row.name, `kind ${row.kind}`);
      res.status(201).json({ credential: ctx.credentials.toPublic(row) });
    }),
  );

  router.put(
    "/:id",
    requireAdmin,
    route((req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const existing = ctx.credentials.byId(id) ?? httpFail("not_found", "Credential not found.");
      const body = parseWith(CredentialBody, req.body);
      if (body.kind !== existing.kind) httpFail("invalid", "kind: A credential's kind cannot change. Create a new one instead.");
      const input = toInput(body);
      // A stored key goes only to the controller it was entered for: another address needs the key again.
      if (input.controller && input.controller.url !== existing.controller_url && typeof input.secrets.secret !== "string") {
        httpFail("invalid", `secrets.secret: Enter the ${isController(body.kind) ? CONTROLLERS[body.kind].secret : "secret"} again. NerdPoll does not send a stored one to another address.`);
      }
      if (input.cloud && input.cloud !== existing.azure_cloud && typeof input.secrets.secret !== "string") {
        httpFail("invalid", "secrets.secret: Enter the client secret again. NerdPoll does not send a stored one to another cloud.");
      }
      const row = ctx.credentials.update(id, input);
      const changedSecrets = Object.entries(input.secrets)
        .filter(([, value]) => value !== undefined)
        .map(([field]) => field);
      ctx.audit.record(req, "credential.update", row.name, changedSecrets.length ? `secrets changed: ${changedSecrets.join(", ")}` : "");
      res.json({ credential: ctx.credentials.toPublic(row) });
    }),
  );

  router.delete(
    "/:id",
    requireAdmin,
    route((req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const row = ctx.credentials.byId(id) ?? httpFail("not_found", "Credential not found.");
      ctx.credentials.delete(id);
      ctx.audit.record(req, "credential.delete", row.name);
      res.json({ ok: true });
    }),
  );

  router.post(
    "/:id/test",
    requireAdmin,
    route(async (req, res) => {
      const id = parseWith(IdParam, req.params.id);
      const body = parseWith(TestBody, req.body);
      const credential = ctx.credentials.resolve(id) ?? httpFail("not_found", "Credential not found.");
      if (credential.kind === "aws" || credential.kind === "azure" || credential.kind === "gcp") {
        ctx.audit.record(req, "credential.test", credential.name, { aws: "AWS", azure: "Azure", gcp: "GCP" }[credential.kind]);
        res.json(await ctx.discovery.testCloudCredential(credential));
        return;
      }
      if (isControllerCredential(credential)) {
        ctx.audit.record(req, "credential.test", credential.name, new URL(credential.url).host);
        res.json(await ctx.discovery.testController(credential));
        return;
      }
      if (!body.host) httpFail("invalid", "host: Enter the device address or host name to test against.");
      const node = body.node === undefined ? undefined : (ctx.cluster.nodeForJob(body.node) ?? null);
      if (node === null) httpFail("invalid", "node: That node is not online, or is not in this cluster. Choose another.");
      ctx.audit.record(req, "credential.test", credential.name, `host ${body.host}${node ? `, from ${node.name}` : ""}`);
      if (!node) {
        res.json(await ctx.discovery.testCredential(credential, body.host, body.port));
        return;
      }
      const stop = { stopped: false };
      const giveUp = setTimeout(() => {
        stop.stopped = true;
        ctx.cluster.scanStopped();
      }, TEST_LIMIT_MS);
      try {
        res.json(await ctx.discovery.testCredential(credential, body.host, body.port, node, stop));
      } catch (error) {
        if (!(error instanceof NodeLostError)) throw error;
        res.json({ ok: false, message: stop.stopped ? `${node.name} did not answer within a minute.` : error.message });
      } finally {
        clearTimeout(giveUp);
      }
    }),
  );

  return router;
}
