/**
 * HTTPS for the whole application (#218): the certificate an administrator
 * uploaded, when it is in use, and the trust store.
 *
 * A change is tried first, with a real TLS handshake, then stored, then put in
 * use without a restart. NERDPOLL_HTTPS=off keeps the port on plain HTTP
 * whatever is stored: the way back in.
 */
import { X509Certificate } from "node:crypto";
import type { AppConfig } from "../config.js";
import type { Database } from "../db/database.js";
import { httpFail } from "../http.js";
import { logger } from "../logger.js";
import type { SessionStore } from "../security/sessions.js";
import type { SettingsStore } from "../settings/store.js";
import type { WebhookEvent } from "../webhooks/events.js";
import type { FrontDoor } from "./door.js";
import { keysOf, tryHandshake } from "./handshake.js";
import { briefOf, covers, factsOf, nameOf, readAuthorities, readUpload, type CertificateBrief, type CertificateFacts, type Problem, type Upload } from "./material.js";
import type { HttpsStore, IdentityRow } from "./store.js";
import { trustAuthorities } from "./trust.js";

const DAY = 86_400_000;

export type HttpsStatus = {
  /** Every request goes over HTTPS now. */
  on: boolean;
  /** It is turned on, but NERDPOLL_HTTPS=off keeps it from being used. */
  heldOff: boolean;
  /** NERDPOLL_HTTPS is off for this process. */
  offByEnvironment: boolean;
  certificate: (CertificateFacts & { addedAt: string; addedBy: string; daysLeft: number; expired: boolean; expiring: boolean }) | null;
  authorities: (CertificateBrief & { addedAt: string; addedBy: string; /** NerdPoll's own certificate leads to it. */ used: boolean })[];
};

export type CheckResult = { ok: boolean; problems: Problem[]; /** Why browsers turn it down. It can be used with `anyway`. */ refusals: string[]; warnings: string[]; certificate: CertificateFacts | null; adds: CertificateBrief[] };

type Deps = { config: AppConfig; db: Database; store: HttpsStore; sessions: SessionStore; settings: SettingsStore };

const pemOf = (text: string): X509Certificate => new X509Certificate(text);

export class HttpsService {
  #door: FrontDoor | null = null;

  constructor(private readonly deps: Deps) {}

  /** Whether the port speaks HTTPS with what is stored. */
  #wanted(row: IdentityRow | undefined): boolean {
    return row?.enabled === 1 && this.deps.config.https !== "off";
  }

  get on(): boolean {
    return this.#wanted(this.deps.store.identity());
  }

  /** The trust store counts from the start, for whatever connects out first. */
  loadTrust(): void {
    trustAuthorities(this.deps.store.authorities().map((row) => row.certificate));
  }

  /** Put the stored certificate in use on the port. Throws when its key cannot be read: plain HTTP in its place would give away what HTTPS was turned on for. */
  open(door: FrontDoor): void {
    this.#door = door;
    const row = this.deps.store.identity();
    if (!row) return;
    if (!this.#wanted(row)) {
      if (row.enabled === 1) logger.warn("HTTPS is turned on, but NERDPOLL_HTTPS=off keeps NerdPoll on plain HTTP. Remove the variable once HTTPS works again.");
      return;
    }
    try {
      door.setKeys({ cert: row.certificate + row.intermediates, key: this.deps.store.privateKey(row) });
    } catch (error) {
      throw new Error("The private key of the HTTPS certificate cannot be used: it was saved with another secret key, or is damaged. Restore the secret key, or start with NERDPOLL_HTTPS=off and upload the certificate again.", { cause: error });
    }
  }

  status(now = Date.now()): HttpsStatus {
    const row = this.deps.store.identity();
    const root = row ? pemOf(row.root).fingerprint256 : "";
    const warnDays = this.deps.settings.get().cryptoExpiryWarningDays;
    let certificate: HttpsStatus["certificate"] = null;
    if (row) {
      const facts = this.#facts(row);
      const daysLeft = Math.floor((Date.parse(facts.notAfter) - now) / DAY);
      const expired = Date.parse(facts.notAfter) <= now;
      certificate = { ...facts, addedAt: row.added_at, addedBy: row.added_by, daysLeft: Math.max(daysLeft, 0), expired, expiring: !expired && daysLeft <= warnDays };
    }
    return {
      on: this.#wanted(row),
      heldOff: row?.enabled === 1 && this.deps.config.https === "off",
      offByEnvironment: this.deps.config.https === "off",
      certificate,
      authorities: this.deps.store.authorities().map((item) => ({ ...briefOf(pemOf(item.certificate)), addedAt: item.added_at, addedBy: item.added_by, used: item.fingerprint === root })),
    };
  }

  #facts(row: IdentityRow): CertificateFacts {
    const intermediates = row.intermediates.split(/(?<=-----END CERTIFICATE-----\n)/).filter(Boolean).map(pemOf);
    return factsOf({ certificate: pemOf(row.certificate), intermediates, root: pemOf(row.root), publicAuthority: row.public_authority === 1 });
  }

  /** Whether the certificate in use is for the name people open NerdPoll at; null without one. */
  coversHost(host: string): boolean | null {
    const row = this.deps.store.identity();
    return row ? covers(pemOf(row.certificate), host) : null;
  }

  #read(upload: Upload, host: string) {
    const stored = this.deps.store.authorities().map((row) => pemOf(row.certificate));
    return readUpload(upload, { stored, host, warnDays: this.deps.settings.get().cryptoExpiryWarningDays });
  }

  /** What is right and wrong with files, before anything is stored. */
  async check(upload: Upload, host: string): Promise<CheckResult> {
    const { problems, refusals, warnings, facts, material } = this.#read(upload, host);
    const failed = material ? await tryHandshake(material) : null;
    if (failed) problems.push({ field: "certificate", text: failed });
    const known = new Set(this.deps.store.authorities().map((row) => row.fingerprint));
    return { ok: material !== null && !failed, problems, refusals, warnings, certificate: facts, adds: (material?.authorities ?? []).filter((item) => !known.has(item.fingerprint256)).map(briefOf) };
  }

  /** Store the certificate and serve with it. `anyway` takes one that browsers turn down. */
  async install(upload: Upload, host: string, by: string, anyway = false): Promise<{ replaced: boolean; warnings: string[] }> {
    const { problems, refusals, warnings, material } = this.#read(upload, host);
    if (!material) httpFail("invalid", problems[0]!.text, { problems });
    const failed = await tryHandshake(material);
    if (failed) httpFail("invalid", failed, { problems: [{ field: "certificate", text: failed }] });
    if (refusals.length > 0 && !anyway) httpFail("invalid", `${refusals[0]} To use it all the same, confirm it.`, { refusals });
    const before = this.on;
    this.deps.db.transaction(() => {
      this.deps.store.saveIdentity(material, by);
      for (const authority of material.authorities) this.deps.store.addAuthority(authority.fingerprint256, authority.toString(), by);
      if (!before && this.on) this.deps.sessions.revokeEverySession();
    });
    this.loadTrust();
    if (this.on) this.#door?.setKeys(keysOf(material));
    return { replaced: before, warnings: [...refusals, ...warnings] };
  }

  /** Turn HTTPS on with the certificate that is stored. */
  turnOn(): void {
    const row = this.deps.store.identity() ?? httpFail("conflict", "Upload a certificate first.");
    if (row.enabled === 1) return;
    if (Date.parse(pemOf(row.certificate).validTo) <= Date.now()) httpFail("conflict", "The stored certificate has expired. Upload a new one.");
    const key = this.deps.store.privateKey(row);
    this.deps.db.transaction(() => {
      this.deps.store.setEnabled(true);
      if (this.on) this.deps.sessions.revokeEverySession();
    });
    if (this.on) this.#door?.setKeys({ cert: row.certificate + row.intermediates, key });
  }

  turnOff(): void {
    const before = this.on;
    this.deps.db.transaction(() => {
      this.deps.store.setEnabled(false);
      if (before) this.deps.sessions.revokeEverySession();
    });
    this.#door?.setKeys(null);
  }

  /** Forget the certificate and its key. Only while HTTPS is off. */
  forget(): void {
    const row = this.deps.store.identity() ?? httpFail("not_found", "There is no certificate.");
    if (row.enabled === 1) httpFail("conflict", "HTTPS uses this certificate. Turn HTTPS off first, or replace the certificate.");
    this.deps.store.removeIdentity();
  }

  trust(files: Buffer[], by: string): { added: CertificateBrief[]; known: CertificateBrief[] } {
    const { problems, authorities } = readAuthorities(files);
    if (problems.length > 0) httpFail("invalid", problems[0]!.text, { problems });
    const now = Date.now();
    const expired = authorities.find((item) => Date.parse(item.validTo) <= now);
    if (expired) httpFail("invalid", `${nameOf(expired)} expired on ${briefOf(expired).notAfter.slice(0, 10)}.`);
    const added: CertificateBrief[] = [];
    const known: CertificateBrief[] = [];
    this.deps.db.transaction(() => {
      for (const item of authorities) (this.deps.store.addAuthority(item.fingerprint256, item.toString(), by) ? added : known).push(briefOf(item));
    });
    this.loadTrust();
    return { added, known };
  }

  distrust(id: string): CertificateBrief {
    const item = this.status().authorities.find((row) => idOf(row.fingerprint) === id) ?? httpFail("not_found", "The trust store has no such certificate.");
    if (item.used) httpFail("conflict", "NerdPoll's own certificate was signed by this CA. Remove or replace that certificate first.");
    this.deps.store.removeAuthority(item.fingerprint);
    this.loadTrust();
    return item;
  }

  /** A CA of the trust store, or what NerdPoll's own certificate leads to, for a computer that must trust it. */
  authority(id: string): X509Certificate {
    const row = this.deps.store.identity();
    const found = [...this.deps.store.authorities().map((item) => item.certificate), ...(row ? [row.root] : [])].map(pemOf).find((item) => idOf(item.fingerprint256) === id);
    return found ?? httpFail("not_found", "The trust store has no such certificate.");
  }

  /** What to tell of the certificate's expiry, once as it comes near and once when it is over. */
  expiryEvent(now = Date.now()): WebhookEvent | null {
    const row = this.deps.store.identity();
    if (!row || !this.#wanted(row)) return null;
    const certificate = pemOf(row.certificate);
    const end = Date.parse(certificate.validTo);
    const stage = end <= now ? "expired" : end - now < this.deps.settings.get().cryptoExpiryWarningDays * DAY ? "expiring" : "";
    if (stage === row.told) return null;
    this.deps.store.setTold(stage);
    if (stage === "") return null;
    const date = new Date(end).toISOString().slice(0, 10);
    const days = Math.max(0, Math.ceil((end - now) / DAY));
    const when = stage === "expired" ? `expired ${date}` : `expires ${date}, in ${days} day${days === 1 ? "" : "s"}`;
    logger.warn(`NerdPoll's own HTTPS certificate ${when}. Replace it under Settings & outputs, HTTPS.`);
    return { event: "crypto.certificate_expiring", text: `NerdPoll's own HTTPS certificate ${nameOf(certificate)}: ${when}. Replace it under Settings & outputs, HTTPS.`, subject: nameOf(certificate), after: date };
  }
}

/** A fingerprint as it stands in an address: hex without colons. */
export const idOf = (fingerprint: string): string => fingerprint.replaceAll(":", "").toLowerCase();
