import type { AzureCloud } from "../cloud/azure/api.js";
import type { Database } from "../db/database.js";
import { nowIso } from "../db/database.js";
import { CONTROLLERS, isController, type ControllerKind } from "../controllers/products.js";
import { credentialProtection } from "../crypto/known.js";
import { httpFail } from "../http.js";
import type { SecretBox } from "../security/secretBox.js";

export type CredentialKind = "snmp_v2c" | "snmp_v3" | "ssh" | "aws" | "azure" | "gcp" | "gnmi" | ControllerKind;
export type SnmpLevel = "noAuthNoPriv" | "authNoPriv" | "authPriv";
export type AuthProtocol = "md5" | "sha" | "sha224" | "sha256" | "sha384" | "sha512";
export type PrivProtocol = "des" | "aes" | "aes256b" | "aes256r";

export const AUTH_PROTOCOLS: AuthProtocol[] = ["md5", "sha", "sha224", "sha256", "sha384", "sha512"];
export const PRIV_PROTOCOLS: PrivProtocol[] = ["des", "aes", "aes256b", "aes256r"];

export type SecretField = "secret" | "authKey" | "privKey" | "privateKey" | "passphrase" | "externalId";

const COLUMN: Record<SecretField, string> = {
  secret: "secret_enc",
  authKey: "auth_key_enc",
  privKey: "priv_key_enc",
  privateKey: "private_key_enc",
  passphrase: "passphrase_enc",
  externalId: "external_id_enc",
};

export type CredentialRow = {
  id: number;
  name: string;
  kind: CredentialKind;
  description: string;
  username: string;
  snmp_level: SnmpLevel | null;
  auth_protocol: AuthProtocol | null;
  priv_protocol: PrivProtocol | null;
  snmp_context: string;
  secret_enc: string | null;
  auth_key_enc: string | null;
  priv_key_enc: string | null;
  private_key_enc: string | null;
  passphrase_enc: string | null;
  cloud_role_arn: string;
  external_id_enc: string | null;
  cloud_tenant: string;
  /** gNMI (#155): the CA that signs the devices' certificates (PEM), or '' for the system's trusted roots. Public. */
  gnmi_ca: string;
  /** gNMI: the client certificate for mutual TLS (PEM), or ''. Public; its key is private_key_enc. */
  gnmi_client_cert: string;
  /** gNMI: the name the devices' certificates must hold, or '' for each device's own address. */
  gnmi_server_name: string;
  /** gNMI: 1 to connect without TLS. Off unless an administrator turns it on. */
  gnmi_plaintext: number;
  /** A controller's address (#305). Its trusted certificate and TLS name are gnmi_ca and gnmi_server_name. */
  controller_url: string;
  /** Azure (#330): the cloud the service principal signs in to. */
  azure_cloud: AzureCloud;
  created_at: string;
  updated_at: string;
};

/** What the API returns. Secret fields are reported only as set or not set. */
/** The words the crypto inventory has for each rating. */
const RATING = { ok: "current", warn: "weak", bad: "unprotected", "": "current" } as const;

export type PublicCredential = {
  id: number;
  name: string;
  kind: CredentialKind;
  description: string;
  username: string;
  snmpLevel: SnmpLevel | null;
  authProtocol: AuthProtocol | null;
  privProtocol: PrivProtocol | null;
  context: string;
  /** AWS: the role NerdPoll assumes, or "" to use the access key's own permissions. */
  roleArn: string;
  /** Azure: the directory (tenant) ID the service principal signs in to. */
  tenantId: string;
  /** Azure: the cloud it signs in to (#330), or null for another kind. */
  cloud: AzureCloud | null;
  /** GCP: the project the service account key belongs to. The service account's email is username. */
  projectId: string;
  /** gNMI: how it connects. The certificates are public; the client key is only reported as set (has.privateKey). */
  gnmi: { caCertificate: string; clientCertificate: string; tlsServerName: string; plaintext: boolean } | null;
  /** A controller (#305): its address, the certificate NerdPoll trusts for it, and the name that must be in it. */
  controller: { url: string; caCertificate: string; tlsServerName: string } | null;
  has: Record<SecretField, boolean>;
  usedBy: { id: number; name: string }[];
  /** For SNMP (#264): how the crypto inventory rates a device that answers to it. Null for any other kind. */
  protection: { rating: "current" | "weak" | "unprotected"; detail: string; advice: string } | null;
  createdAt: string;
  updatedAt: string;
};

/** Decrypted material for the scanner only. Never serialized to a response or a log. */
export type ResolvedCredential =
  | { id: number; name: string; kind: "snmp_v2c"; community: string }
  | {
      id: number;
      name: string;
      kind: "snmp_v3";
      username: string;
      level: SnmpLevel;
      authProtocol: AuthProtocol | null;
      authKey: string | null;
      privProtocol: PrivProtocol | null;
      privKey: string | null;
      context: string;
    }
  | { id: number; name: string; kind: "ssh"; username: string; password: string | null; privateKey: string | null; passphrase: string | null }
  | { id: number; name: string; kind: "aws"; accessKeyId: string; secretAccessKey: string; roleArn: string; externalId: string | null }
  | { id: number; name: string; kind: "azure"; cloud: AzureCloud; tenantId: string; clientId: string; clientSecret: string }
  | { id: number; name: string; kind: "gcp"; clientEmail: string; projectId: string; privateKey: string }
  | {
      id: number;
      name: string;
      kind: "gnmi";
      username: string;
      password: string | null;
      caCertificate: string;
      clientCertificate: string;
      clientKey: string | null;
      passphrase: string | null;
      tlsServerName: string;
      plaintext: boolean;
    }
  | { id: number; name: string; kind: ControllerKind; url: string; /** The client ID or user name, for a product that has one (#307). */ username: string; /** The key, the token, the client secret, or the password. */ secret: string; caCertificate: string; tlsServerName: string };

/** undefined keeps the stored value, null clears it, a string replaces it. */
export type SecretPatch = Partial<Record<SecretField, string | null>>;

export type CredentialInput = {
  name: string;
  kind: CredentialKind;
  description?: string;
  username?: string;
  snmpLevel?: SnmpLevel | null;
  authProtocol?: AuthProtocol | null;
  privProtocol?: PrivProtocol | null;
  context?: string;
  roleArn?: string;
  /** Azure: the tenant ID. GCP: the key file's project. Stored in cloud_tenant. */
  tenantId?: string;
  /** Azure: its cloud. */
  cloud?: AzureCloud;
  /** gNMI: how it connects. */
  gnmi?: Partial<{ caCertificate: string; clientCertificate: string; tlsServerName: string; plaintext: boolean }>;
  /** A controller (#305): its address, a certificate to trust, and the name that must be in it. */
  controller?: { url: string; caCertificate?: string; tlsServerName?: string };
  secrets: SecretPatch;
};

export class CredentialStore {
  constructor(
    private readonly db: Database,
    private readonly box: SecretBox,
  ) {}

  private context(id: number, field: SecretField): string {
    return `credentials:${id}:${field}`;
  }

  byId(id: number): CredentialRow | undefined {
    return this.db.get<CredentialRow>("SELECT * FROM credentials WHERE id = ?", [id]);
  }

  list(): CredentialRow[] {
    return this.db.all<CredentialRow>("SELECT * FROM credentials ORDER BY kind, name COLLATE NOCASE");
  }

  /** Networks that list this credential. */
  usedBy(id: number): { id: number; name: string }[] {
    return this.db
      .all<{ id: number; name: string; snmp_credential_ids: string; ssh_credential_ids: string; gnmi_credential_ids: string; cloud_credential_id: number | null }>(
        "SELECT id, name, snmp_credential_ids, ssh_credential_ids, gnmi_credential_ids, cloud_credential_id FROM networks ORDER BY name COLLATE NOCASE",
      )
      .filter((row) => {
        const ids = [row.snmp_credential_ids, row.ssh_credential_ids, row.gnmi_credential_ids].flatMap((list) => JSON.parse(list) as number[]);
        return ids.includes(id) || row.cloud_credential_id === id;
      })
      .map(({ id: networkId, name }) => ({ id: networkId, name }));
  }

  toPublic(row: CredentialRow): PublicCredential {
    const protection = credentialProtection(row);
    return {
      id: row.id,
      name: row.name,
      kind: row.kind,
      description: row.description,
      username: row.username,
      snmpLevel: row.snmp_level,
      authProtocol: row.auth_protocol,
      privProtocol: row.priv_protocol,
      context: row.snmp_context,
      roleArn: row.cloud_role_arn,
      tenantId: row.kind === "azure" ? row.cloud_tenant : "",
      cloud: row.kind === "azure" ? row.azure_cloud : null,
      projectId: row.kind === "gcp" ? row.cloud_tenant : "",
      gnmi:
        row.kind === "gnmi"
          ? { caCertificate: row.gnmi_ca, clientCertificate: row.gnmi_client_cert, tlsServerName: row.gnmi_server_name, plaintext: row.gnmi_plaintext === 1 }
          : null,
      controller: isController(row.kind) ? { url: row.controller_url, caCertificate: row.gnmi_ca, tlsServerName: row.gnmi_server_name } : null,
      has: {
        secret: row.secret_enc !== null,
        authKey: row.auth_key_enc !== null,
        privKey: row.priv_key_enc !== null,
        privateKey: row.private_key_enc !== null,
        passphrase: row.passphrase_enc !== null,
        externalId: row.external_id_enc !== null,
      },
      usedBy: this.usedBy(row.id),
      protection: protection && { rating: RATING[protection.tone], detail: protection.detail, advice: protection.advice },
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  create(input: CredentialInput): CredentialRow {
    if (this.db.get("SELECT id FROM credentials WHERE name = ? COLLATE NOCASE", [input.name])) {
      httpFail("conflict", "A credential with that name already exists.");
    }
    return this.db.transaction(() => {
      const now = nowIso();
      const { lastInsertRowid: id } = this.db.run(
        `INSERT INTO credentials (name, kind, description, username, snmp_level, auth_protocol, priv_protocol, snmp_context, cloud_role_arn,
           cloud_tenant, gnmi_ca, gnmi_client_cert, gnmi_server_name, gnmi_plaintext, controller_url, azure_cloud, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          input.name,
          input.kind,
          input.description ?? "",
          input.username ?? "",
          input.snmpLevel ?? null,
          input.authProtocol ?? null,
          input.privProtocol ?? null,
          input.context ?? "",
          input.roleArn ?? "",
          input.tenantId ?? "",
          input.gnmi?.caCertificate ?? input.controller?.caCertificate ?? "",
          input.gnmi?.clientCertificate ?? "",
          input.gnmi?.tlsServerName ?? input.controller?.tlsServerName ?? "",
          input.gnmi?.plaintext ? 1 : 0,
          input.controller?.url ?? "",
          input.cloud ?? "public",
          now,
          now,
        ],
      );
      this.applySecrets(id, input.secrets);
      const row = this.byId(id)!;
      validateComplete(row);
      return row;
    });
  }

  update(id: number, input: Omit<CredentialInput, "kind">): CredentialRow {
    const existing = this.byId(id) ?? httpFail("not_found", "Credential not found.");
    if (this.db.get("SELECT id FROM credentials WHERE name = ? COLLATE NOCASE AND id <> ?", [input.name, id])) {
      httpFail("conflict", "A credential with that name already exists.");
    }
    return this.db.transaction(() => {
      this.db.run(
        `UPDATE credentials SET name = ?, description = ?, username = ?, snmp_level = ?, auth_protocol = ?, priv_protocol = ?,
           snmp_context = ?, cloud_role_arn = ?, cloud_tenant = ?, gnmi_ca = ?, gnmi_client_cert = ?, gnmi_server_name = ?, gnmi_plaintext = ?, controller_url = ?, azure_cloud = ?,
           updated_at = ? WHERE id = ?`,
        [
          input.name,
          input.description ?? existing.description,
          input.username ?? existing.username,
          input.snmpLevel === undefined ? existing.snmp_level : input.snmpLevel,
          input.authProtocol === undefined ? existing.auth_protocol : input.authProtocol,
          input.privProtocol === undefined ? existing.priv_protocol : input.privProtocol,
          input.context ?? existing.snmp_context,
          input.roleArn ?? existing.cloud_role_arn,
          input.tenantId ?? existing.cloud_tenant,
          input.gnmi?.caCertificate ?? input.controller?.caCertificate ?? existing.gnmi_ca,
          input.gnmi?.clientCertificate ?? existing.gnmi_client_cert,
          input.gnmi?.tlsServerName ?? input.controller?.tlsServerName ?? existing.gnmi_server_name,
          input.gnmi?.plaintext === undefined ? existing.gnmi_plaintext : input.gnmi.plaintext ? 1 : 0,
          input.controller?.url ?? existing.controller_url,
          input.cloud ?? existing.azure_cloud,
          nowIso(),
          id,
        ],
      );
      this.applySecrets(id, input.secrets);
      const row = this.byId(id)!;
      validateComplete(row);
      return row;
    });
  }

  private applySecrets(id: number, secrets: SecretPatch): void {
    for (const [field, value] of Object.entries(secrets) as [SecretField, string | null | undefined][]) {
      if (value === undefined) continue;
      const column = COLUMN[field];
      const stored = value === null || value === "" ? null : this.box.encrypt(value, this.context(id, field));
      this.db.run(`UPDATE credentials SET ${column} = ? WHERE id = ?`, [stored, id]);
    }
  }

  delete(id: number): void {
    if (!this.byId(id)) httpFail("not_found", "Credential not found.");
    const users = this.usedBy(id);
    if (users.length > 0) {
      httpFail("conflict", `Remove this credential from ${users.map((network) => network.name).join(", ")} first.`, { usedBy: users });
    }
    this.db.run("DELETE FROM credentials WHERE id = ?", [id]);
  }

  /** Decrypt for use by the scanner. */
  resolve(id: number): ResolvedCredential | undefined {
    const row = this.byId(id);
    if (!row) return undefined;
    const read = (field: SecretField) => this.box.decryptOptional(row[COLUMN[field] as keyof CredentialRow] as string | null, this.context(id, field));
    switch (row.kind) {
      case "snmp_v2c":
        return { id, name: row.name, kind: "snmp_v2c", community: read("secret") ?? "" };
      case "snmp_v3":
        return {
          id,
          name: row.name,
          kind: "snmp_v3",
          username: row.username,
          level: row.snmp_level ?? "noAuthNoPriv",
          authProtocol: row.auth_protocol,
          authKey: read("authKey"),
          privProtocol: row.priv_protocol,
          privKey: read("privKey"),
          context: row.snmp_context,
        };
      case "ssh":
        return {
          id,
          name: row.name,
          kind: "ssh",
          username: row.username,
          password: read("secret"),
          privateKey: read("privateKey"),
          passphrase: read("passphrase"),
        };
      case "aws":
        return {
          id,
          name: row.name,
          kind: "aws",
          accessKeyId: row.username,
          secretAccessKey: read("secret") ?? "",
          roleArn: row.cloud_role_arn,
          externalId: read("externalId"),
        };
      case "azure":
        return { id, name: row.name, kind: "azure", cloud: row.azure_cloud, tenantId: row.cloud_tenant, clientId: row.username, clientSecret: read("secret") ?? "" };
      case "gcp":
        return { id, name: row.name, kind: "gcp", clientEmail: row.username, projectId: row.cloud_tenant, privateKey: read("secret") ?? "" };
      case "gnmi":
        return {
          id,
          name: row.name,
          kind: "gnmi",
          username: row.username,
          password: read("secret"),
          caCertificate: row.gnmi_ca,
          clientCertificate: row.gnmi_client_cert,
          clientKey: read("privateKey"),
          passphrase: read("passphrase"),
          tlsServerName: row.gnmi_server_name,
          plaintext: row.gnmi_plaintext === 1,
        };
      case "unifi":
      case "meraki":
      case "mist":
      case "aruba_central":
      case "catalyst_center":
      case "vcenter":
      case "proxmox":
        return { id, name: row.name, kind: row.kind, url: row.controller_url, username: row.username, secret: read("secret") ?? "", caCertificate: row.gnmi_ca, tlsServerName: row.gnmi_server_name };
    }
  }
}

/** The fields each kind needs, checked after a create or update is applied. */
function validateComplete(row: CredentialRow): void {
  if (row.kind === "snmp_v2c") {
    if (!row.secret_enc) httpFail("invalid", "secrets.secret: Enter the community string.");
    return;
  }
  if (row.kind === "snmp_v3") {
    if (!row.username) httpFail("invalid", "username: Enter the SNMPv3 user name.");
    const level = row.snmp_level;
    if (!level) httpFail("invalid", "snmpLevel: Choose a security level.");
    if (level === "authNoPriv" || level === "authPriv") {
      if (!row.auth_protocol) httpFail("invalid", "authProtocol: Choose an authentication protocol.");
      if (!row.auth_key_enc) httpFail("invalid", "secrets.authKey: Enter the authentication passphrase.");
    }
    if (level === "authPriv") {
      if (!row.priv_protocol) httpFail("invalid", "privProtocol: Choose a privacy protocol.");
      if (!row.priv_key_enc) httpFail("invalid", "secrets.privKey: Enter the privacy passphrase.");
    }
    return;
  }
  if (row.kind === "aws") {
    if (!row.username) httpFail("invalid", "username: Enter the access key ID.");
    if (!row.secret_enc) httpFail("invalid", "secrets.secret: Enter the secret access key.");
    if (row.external_id_enc && !row.cloud_role_arn) httpFail("invalid", "roleArn: An external ID is used only with a role. Enter the role ARN, or remove the external ID.");
    return;
  }
  if (row.kind === "azure") {
    if (!row.cloud_tenant) httpFail("invalid", "tenantId: Enter the directory (tenant) ID.");
    if (!row.username) httpFail("invalid", "username: Enter the application (client) ID.");
    if (!row.secret_enc) httpFail("invalid", "secrets.secret: Enter the client secret.");
    return;
  }
  if (row.kind === "gcp") {
    if (!row.secret_enc || !row.username || !row.cloud_tenant) httpFail("invalid", "secrets.secret: Paste the service account's JSON key file.");
    return;
  }
  if (isController(row.kind)) {
    if (!row.controller_url) httpFail("invalid", "url: Enter the controller's address.");
    if (!row.secret_enc) httpFail("invalid", `secrets.secret: Enter the ${CONTROLLERS[row.kind].secret}.`);
    return;
  }
  if (row.kind === "gnmi") {
    const mutual = row.gnmi_client_cert !== "" || row.private_key_enc !== null;
    if (!row.username && !mutual) httpFail("invalid", "username: Enter the gNMI user name, or a client certificate and key for mutual TLS.");
    if (row.username && !row.secret_enc) httpFail("invalid", "secrets.secret: Enter the password for the user name.");
    if (mutual && (row.gnmi_client_cert === "" || row.private_key_enc === null)) {
      httpFail("invalid", "gnmi.clientCertificate: Mutual TLS needs both the client certificate and its key.");
    }
    if (row.gnmi_plaintext === 1 && (row.gnmi_ca !== "" || mutual)) {
      httpFail("invalid", "gnmi.plaintext: A credential without TLS has no CA or client certificate. Turn plain text off, or remove them.");
    }
    if (row.passphrase_enc !== null && row.private_key_enc === null) httpFail("invalid", "secrets.passphrase: A passphrase is used only with a client key.");
    return;
  }
  if (!row.username) httpFail("invalid", "username: Enter the SSH user name.");
  if (!row.secret_enc && !row.private_key_enc) httpFail("invalid", "secrets: Enter a password, a private key, or both.");
}
