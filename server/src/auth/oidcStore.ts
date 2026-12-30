// Single sign-on settings (#135): one row. The client secret goes through SecretBox, bound to
// oidc_settings:1:client_secret, and the API says only whether one is set.
import { z } from "zod";
import type { Database } from "../db/database.js";
import { nowIso } from "../db/database.js";
import { httpFail } from "../http.js";
import type { SecretBox } from "../security/secretBox.js";
import { groupLines, normalizeIssuer } from "./oidc.js";

type Row = {
  id: number;
  enabled: number;
  name: string;
  issuer: string;
  client_id: string;
  client_secret_enc: string | null;
  scopes: string;
  username_claim: string;
  groups_claim: string;
  admin_groups: string;
  operator_groups: string;
  viewer_groups: string;
  default_role: "none" | "user";
  local_sign_in: "everyone" | "builtin";
  redirect_uri: string;
  allow_http: number;
  updated_at: string;
};

export type OidcSettings = {
  enabled: boolean;
  /** Shown on the sign-in button: Sign in with <name>. */
  name: string;
  issuer: string;
  clientId: string;
  hasClientSecret: boolean;
  scopes: string;
  usernameClaim: string;
  groupsClaim: string;
  adminGroups: string;
  operatorGroups: string;
  viewerGroups: string;
  /** What a user in no listed group gets: no access, or viewer. */
  defaultRole: "none" | "user";
  /** builtin: only the built-in admin signs in with a password; everyone else through the provider. */
  localSignIn: "everyone" | "builtin";
  /** Empty: NerdPoll's own address, as the browser reaches it, then /api/auth/oidc/callback. */
  redirectUri: string;
  allowHttp: boolean;
  updatedAt: string | null;
};

const claimName = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9_:./-]+$/, "Use the claim's name: letters, digits, and _ : . / - only.");
const groups = z
  .string()
  .max(10_000)
  .refine((text) => groupLines(text).every((line) => line.length <= 255), "A group is at most 255 characters.");

export const OidcSettingsBody = z
  .object({
    enabled: z.boolean(),
    name: z.string().trim().max(40).default(""),
    issuer: z.string().trim().max(500).default(""),
    clientId: z.string().trim().max(255).default(""),
    /** Omit to keep the stored secret; null removes it (a public client, PKCE only). */
    clientSecret: z.string().min(1).max(1000).nullable().optional(),
    scopes: z
      .string()
      .trim()
      .max(500)
      .regex(/^[\x21-\x7e]+( [\x21-\x7e]+)*$/, "Separate scopes with spaces.")
      .refine((text) => text.split(" ").includes("openid"), "scopes: Include openid.")
      .default("openid profile email"),
    usernameClaim: claimName.default("preferred_username"),
    groupsClaim: claimName.default("groups"),
    adminGroups: groups.default(""),
    operatorGroups: groups.default(""),
    viewerGroups: groups.default(""),
    defaultRole: z.enum(["none", "user"]).default("none"),
    localSignIn: z.enum(["everyone", "builtin"]).default("everyone"),
    redirectUri: z.string().trim().max(500).default(""),
    allowHttp: z.boolean().default(false),
  })
  .strict();

export type OidcSettingsInput = z.infer<typeof OidcSettingsBody>;

const DEFAULTS: Omit<OidcSettings, "updatedAt"> = {
  enabled: false,
  name: "",
  issuer: "",
  clientId: "",
  hasClientSecret: false,
  scopes: "openid profile email",
  usernameClaim: "preferred_username",
  groupsClaim: "groups",
  adminGroups: "",
  operatorGroups: "",
  viewerGroups: "",
  defaultRole: "none",
  localSignIn: "everyone",
  redirectUri: "",
  allowHttp: false,
};

const CONTEXT = "oidc_settings:1:client_secret";

/** What is wrong with these settings, for the form: `field: message`. */
export function settingsProblem(input: OidcSettingsInput): string | null {
  if (input.issuer) {
    let url: URL | null = null;
    try {
      url = new URL(normalizeIssuer(input.issuer));
    } catch {
      return "issuer: Enter the issuer's address, such as https://login.example.com/realms/ops.";
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") return "issuer: Use an https:// address.";
    if (url.protocol === "http:" && !input.allowHttp) return "issuer: Use an https:// address, or turn on Allow plain HTTP for single sign-on.";
    if (url.username || url.password || url.search || url.hash) return "issuer: Enter the issuer alone, with no user name, query, or fragment.";
  }
  if (input.redirectUri) {
    let url: URL;
    try {
      url = new URL(input.redirectUri);
    } catch {
      return "redirectUri: Enter a full address, ending in /api/auth/oidc/callback.";
    }
    if (url.pathname !== "/api/auth/oidc/callback" || url.search || url.hash) return "redirectUri: The address must end in /api/auth/oidc/callback.";
    if (url.protocol !== "https:" && !(url.protocol === "http:" && input.allowHttp)) return "redirectUri: Use an https:// address, or turn on Allow plain HTTP for single sign-on.";
  }
  if (input.enabled) {
    if (!input.issuer) return "issuer: Enter the provider's issuer to turn single sign-on on.";
    if (!input.clientId) return "clientId: Enter the client ID the provider gave NerdPoll.";
    if (![input.adminGroups, input.operatorGroups, input.viewerGroups].some((list) => groupLines(list).length) && input.defaultRole === "none") {
      return "adminGroups: Name at least one group, or let users in no group sign in as viewers: otherwise no one could sign in.";
    }
  }
  if (input.localSignIn === "builtin" && !input.enabled) return "localSignIn: Password sign-in can be limited to the built-in admin only while single sign-on is on.";
  return null;
}

export class OidcStore {
  constructor(
    private readonly db: Database,
    private readonly box: SecretBox,
  ) {}

  private row(): Row | undefined {
    return this.db.get<Row>("SELECT * FROM oidc_settings WHERE id = 1");
  }

  get(): OidcSettings {
    const row = this.row();
    if (!row) return { ...DEFAULTS, updatedAt: null };
    return {
      enabled: row.enabled === 1,
      name: row.name,
      issuer: row.issuer,
      clientId: row.client_id,
      hasClientSecret: row.client_secret_enc !== null,
      scopes: row.scopes,
      usernameClaim: row.username_claim,
      groupsClaim: row.groups_claim,
      adminGroups: row.admin_groups,
      operatorGroups: row.operator_groups,
      viewerGroups: row.viewer_groups,
      defaultRole: row.default_role,
      localSignIn: row.local_sign_in,
      redirectUri: row.redirect_uri,
      allowHttp: row.allow_http === 1,
      updatedAt: row.updated_at,
    };
  }

  /** The client secret, decrypted only for the token request. */
  clientSecret(): string | null {
    return this.box.decryptOptional(this.row()?.client_secret_enc ?? null, CONTEXT);
  }

  save(input: OidcSettingsInput): OidcSettings {
    const problem = settingsProblem(input);
    if (problem) httpFail("invalid", problem);
    const stored = this.row()?.client_secret_enc ?? null;
    const secret = input.clientSecret === undefined ? stored : input.clientSecret === null ? null : this.box.encrypt(input.clientSecret, CONTEXT);
    const values = [
      input.enabled ? 1 : 0,
      input.name,
      normalizeIssuer(input.issuer),
      input.clientId,
      secret,
      input.scopes,
      input.usernameClaim,
      input.groupsClaim,
      groupLines(input.adminGroups).join("\n"),
      groupLines(input.operatorGroups).join("\n"),
      groupLines(input.viewerGroups).join("\n"),
      input.defaultRole,
      input.localSignIn,
      input.redirectUri,
      input.allowHttp ? 1 : 0,
      nowIso(),
    ];
    this.db.run(
      `INSERT INTO oidc_settings (id, enabled, name, issuer, client_id, client_secret_enc, scopes, username_claim, groups_claim, admin_groups,
         operator_groups, viewer_groups, default_role, local_sign_in, redirect_uri, allow_http, updated_at)
       VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET enabled = excluded.enabled, name = excluded.name, issuer = excluded.issuer, client_id = excluded.client_id,
         client_secret_enc = excluded.client_secret_enc, scopes = excluded.scopes, username_claim = excluded.username_claim,
         groups_claim = excluded.groups_claim, admin_groups = excluded.admin_groups,
         operator_groups = excluded.operator_groups, viewer_groups = excluded.viewer_groups,
         default_role = excluded.default_role, local_sign_in = excluded.local_sign_in, redirect_uri = excluded.redirect_uri,
         allow_http = excluded.allow_http, updated_at = excluded.updated_at`,
      values,
    );
    return this.get();
  }
}
