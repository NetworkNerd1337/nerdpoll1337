/**
 * What HTTPS needs, in the database: NerdPoll's own certificate with its key
 * (one row at most), and the trust store. Both tables belong to this node of a
 * cluster and are not copied to another (cluster/replica.ts): each has its own name.
 */
import type { Database } from "../db/database.js";
import { nowIso } from "../db/database.js";
import { SecretUnreadableError, type SecretBox } from "../security/secretBox.js";
import type { Material } from "./material.js";

export const IDENTITY_KEY_CONTEXT = (id: number | string) => `https_identity:${id}:private_key`;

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

  saveIdentity(material: Material, by: string): void {
    this.db.run("DELETE FROM https_identity");
    this.db.run(
      `INSERT INTO https_identity (id, enabled, certificate, intermediates, root, public_authority, private_key_enc, added_at, added_by)
       VALUES (1, 1, ?, ?, ?, ?, ?, ?, ?)`,
      [
        material.certificate.toString(),
        material.intermediates.map(String).join(""),
        material.root.toString(),
        material.publicAuthority ? 1 : 0,
        this.box.encrypt(material.key.export({ type: "pkcs8", format: "pem" }) as string, IDENTITY_KEY_CONTEXT(1)),
        nowIso(),
        by,
      ],
    );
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

/** An HA master takes the master's secret key over (#165). Its own certificate's key stays its own, so it goes under the new one. */
export function rekeyIdentity(db: Database, from: SecretBox, to: SecretBox): void {
  const row = db.get<{ private_key_enc: string }>("SELECT private_key_enc FROM https_identity WHERE id = 1");
  if (!row) return;
  try {
    db.run("UPDATE https_identity SET private_key_enc = ? WHERE id = 1", [to.encrypt(from.decrypt(row.private_key_enc, IDENTITY_KEY_CONTEXT(1)), IDENTITY_KEY_CONTEXT(1))]);
  } catch (error) {
    // It could not be read before either: the start says so.
    if (!(error instanceof SecretUnreadableError)) throw error;
  }
}
