/**
 * What HTTPS needs, in the database: NerdPoll's own certificate with its key
 * (one row at most), the signing request that waits for a CA (one at most),
 * and the trust store. The tables belong to this node of a
 * cluster and are not copied to another (cluster/replica.ts): each has its own name.
 */
import type { Database } from "../db/database.js";
import { nowIso } from "../db/database.js";
import { SecretUnreadableError, type SecretBox } from "../security/secretBox.js";
import type { RequestSubject, SigningRequest } from "./csr.js";
import type { KeyChoice } from "./generate.js";
import type { Material } from "./material.js";

export const IDENTITY_KEY_CONTEXT = (id: number | string) => `https_identity:${id}:private_key`;
export const REQUEST_KEY_CONTEXT = (id: number | string) => `https_request:${id}:private_key`;

export type IdentityRow = {
  enabled: number;
  /** PEM, like the next two. */
  certificate: string;
  /** The CAs between the certificate and the top, in the order they are sent; '' for none. */
  intermediates: string;
  /** The CA at the top, or the certificate itself when it is self-signed. */
  root: string;
  public_authority: number;
  private_key_enc: string;
  added_at: string;
  added_by: string;
  /** What was last told of its expiry: '', expiring, or expired. */
  told: string;
  /** NerdPoll made it itself. */
  generated: number;
  auto_renew: number;
  /** When its expiry was last looked at, '' for not yet, and the days left then: below 0 after it. */
  checked_at: string;
  checked_days: number;
};

export type RequestRow = {
  /** JSON, like the subject. */
  names: string;
  subject: string;
  key_kind: KeyChoice;
  /** PEM, like the public key. */
  csr: string;
  public_key: string;
  private_key_enc: string;
  created_at: string;
  created_by: string;
};

export type AuthorityRow = { fingerprint: string; certificate: string; added_at: string; added_by: string };

export class HttpsStore {
  constructor(
    private readonly db: Database,
    private readonly box: SecretBox,
  ) {}

  identity(): IdentityRow | undefined {
    return this.db.get<IdentityRow>("SELECT * FROM https_identity WHERE id = 1");
  }

  /** Throws SecretUnreadableError when the secret key is another one. */
  privateKey(row: IdentityRow): string {
    return this.box.decrypt(row.private_key_enc, IDENTITY_KEY_CONTEXT(1));
  }

  /** Used for HTTPS from now on, unless `enabled` says otherwise. */
  saveIdentity(material: Material, by: string, { generated = false, autoRenew = false, enabled = true } = {}): void {
    this.db.run("DELETE FROM https_identity");
    this.db.run(
      `INSERT INTO https_identity (id, enabled, certificate, intermediates, root, public_authority, private_key_enc, added_at, added_by, generated, auto_renew)
       VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        enabled ? 1 : 0,
        material.certificate.toString(),
        material.intermediates.map(String).join(""),
        material.root.toString(),
        material.publicAuthority ? 1 : 0,
        this.box.encrypt(material.key.export({ type: "pkcs8", format: "pem" }) as string, IDENTITY_KEY_CONTEXT(1)),
        nowIso(),
        by,
        generated ? 1 : 0,
        autoRenew ? 1 : 0,
      ],
    );
  }

  setAutoRenew(on: boolean): void {
    this.db.run("UPDATE https_identity SET auto_renew = ? WHERE id = 1", [on ? 1 : 0]);
  }

  /** What the look at the expiry found; '' asks for a new look. */
  setChecked(at: string, days: number): void {
    this.db.run("UPDATE https_identity SET checked_at = ?, checked_days = ? WHERE id = 1", [at, days]);
  }

  setEnabled(enabled: boolean): void {
    this.db.run("UPDATE https_identity SET enabled = ? WHERE id = 1", [enabled ? 1 : 0]);
  }

  setTold(told: string): void {
    this.db.run("UPDATE https_identity SET told = ? WHERE id = 1", [told]);
  }

  removeIdentity(): void {
    this.db.run("DELETE FROM https_identity");
  }

  request(): RequestRow | undefined {
    return this.db.get<RequestRow>("SELECT * FROM https_request WHERE id = 1");
  }

  /** Throws SecretUnreadableError when the secret key is another one. */
  requestKey(row: RequestRow): string {
    return this.box.decrypt(row.private_key_enc, REQUEST_KEY_CONTEXT(1));
  }

  addRequest(made: SigningRequest, about: { names: string[]; subject: RequestSubject; key: KeyChoice }, by: string): void {
    this.db.run(
      `INSERT INTO https_request (id, names, subject, key_kind, csr, public_key, private_key_enc, created_at, created_by)
       VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        JSON.stringify(about.names),
        JSON.stringify(about.subject),
        about.key,
        made.csr,
        made.publicKey.export({ type: "spki", format: "pem" }) as string,
        this.box.encrypt(made.key.export({ type: "pkcs8", format: "pem" }) as string, REQUEST_KEY_CONTEXT(1)),
        nowIso(),
        by,
      ],
    );
  }

  removeRequest(): void {
    this.db.run("DELETE FROM https_request");
  }

  authorities(): AuthorityRow[] {
    return this.db.all<AuthorityRow>("SELECT * FROM https_authorities ORDER BY added_at, fingerprint");
  }

  /** Whether it was not there before. */
  addAuthority(fingerprint: string, certificate: string, by: string): boolean {
    return Number(this.db.run("INSERT INTO https_authorities (fingerprint, certificate, added_at, added_by) VALUES (?, ?, ?, ?) ON CONFLICT (fingerprint) DO NOTHING", [fingerprint, certificate, nowIso(), by]).changes) > 0;
  }

  removeAuthority(fingerprint: string): void {
    this.db.run("DELETE FROM https_authorities WHERE fingerprint = ?", [fingerprint]);
  }
}

/** An HA master takes the master's secret key over (#165). The keys of its own certificate and signing request stay its own, so they go under the new one. */
export function rekeyIdentity(db: Database, from: SecretBox, to: SecretBox): void {
  for (const [table, context] of [["https_identity", IDENTITY_KEY_CONTEXT(1)], ["https_request", REQUEST_KEY_CONTEXT(1)]] as const) {
    const row = db.get<{ private_key_enc: string }>(`SELECT private_key_enc FROM ${table} WHERE id = 1`);
    if (!row) continue;
    try {
      db.run(`UPDATE ${table} SET private_key_enc = ? WHERE id = 1`, [to.encrypt(from.decrypt(row.private_key_enc, context), context)]);
    } catch (error) {
      // It could not be read before either: the start says so.
      if (!(error instanceof SecretUnreadableError)) throw error;
    }
  }
}
