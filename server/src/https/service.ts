/**
 * HTTPS for the whole application (#218): the certificate an administrator
 * uploaded, when it is in use, and the trust store.
 *
 * A change is tried first, with a real TLS handshake, then stored, then put in
 * use without a restart. NERDPOLL_HTTPS=off keeps the port on plain HTTP
 * whatever is stored: the way back in.
 */
import { createPrivateKey, createPublicKey, X509Certificate } from "node:crypto";
import type { AppConfig } from "../config.js";
import type { Database } from "../db/database.js";
import { httpFail } from "../http.js";
import { logger } from "../logger.js";
import { SecretUnreadableError } from "../security/secretBox.js";
import type { SessionStore } from "../security/sessions.js";
import type { SettingsStore } from "../settings/store.js";
import type { WebhookEvent } from "../webhooks/events.js";
import { signingRequest, type RequestSubject } from "./csr.js";
import type { FrontDoor } from "./door.js";
import { choiceOf, readName, selfSignedCertificate, type KeyChoice } from "./generate.js";
import { keysOf, tryHandshake } from "./handshake.js";
import { briefOf, covers, factsOf, keyName, nameOf, namesOf, readAuthorities, readUpload, type CertificateBrief, type CertificateFacts, type Material, type Problem, type ReadOptions, type Upload } from "./material.js";
import type { HttpsStore, IdentityRow } from "./store.js";
import { trustAuthorities } from "./trust.js";

const DAY = 86_400_000;
/** From this many days on, the dashboard warns, and a certificate that renews by itself does (#223, #224). */
export const NOTICE_DAYS = 60;

export type HttpsStatus = {
  /** Every request goes over HTTPS now. */
  on: boolean;
  /** It is turned on, but NERDPOLL_HTTPS=off keeps it from being used. */
  heldOff: boolean;
  /** NERDPOLL_HTTPS is off for this process. */
  offByEnvironment: boolean;
  certificate: (CertificateFacts & { addedAt: string; addedBy: string; daysLeft: number; expired: boolean; expiring: boolean; /** NerdPoll made it. */ generated: boolean; autoRenew: boolean }) | null;
  /** The signing request that waits for a CA (#278). */
  request: { names: string[]; subject: RequestSubject; key: string; /** PEM. It is public. */ csr: string; createdAt: string; createdBy: string } | null;
  authorities: (CertificateBrief & { addedAt: string; addedBy: string; /** NerdPoll's own certificate leads to it. */ used: boolean })[];
};

/** What the last look at the expiry found, for the warning on the dashboard. */
export type ExpiryResult = { checkedAt: string; notAfter: string; name: string; daysLeft: number; expired: boolean; /** Time to warn. */ due: boolean; generated: boolean; autoRenew: boolean };

export type CheckResult = { ok: boolean; problems: Problem[]; /** Why browsers turn it down. It can be used with `anyway`. */ refusals: string[]; warnings: string[]; certificate: CertificateFacts | null; adds: CertificateBrief[] };

/** The names as a certificate holds them, each once. */
function readNames(typed: string[]): string[] {
  const bad = typed.find((name) => readName(name) === null);
  if (bad !== undefined) httpFail("invalid", `${bad.slice(0, 100)} is not a host name or an address.`);
  return [...new Set(typed.map((name) => readName(name)!))];
}

type Deps = { config: AppConfig; db: Database; store: HttpsStore; sessions: SessionStore; settings: SettingsStore };

const pemOf = (text: string): X509Certificate => new X509Certificate(text);

export class HttpsService {
  #door: FrontDoor | null = null;
  /** A certificate or a signing request is being made. Two at once would undo each other. */
  #making = false;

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
      throw new Error("The private key of the HTTPS certificate cannot be used: it was saved with another secret key, or is damaged. Restore the secret key, or start with NERDPOLL_HTTPS=off and generate or upload a certificate again.", { cause: error });
    }
  }

  status(now = Date.now()): HttpsStatus {
    const row = this.deps.store.identity();
    const root = row ? pemOf(row.root).fingerprint256 : "";
    let certificate: HttpsStatus["certificate"] = null;
    if (row) {
      const facts = this.#facts(row);
      const daysLeft = Math.floor((Date.parse(facts.notAfter) - now) / DAY);
      const expired = Date.parse(facts.notAfter) <= now;
      certificate = { ...facts, addedAt: row.added_at, addedBy: row.added_by, daysLeft: Math.max(daysLeft, 0), expired, expiring: !expired && daysLeft <= NOTICE_DAYS, generated: row.generated === 1, autoRenew: row.auto_renew === 1 };
    }
    return {
      on: this.#wanted(row),
      heldOff: row?.enabled === 1 && this.deps.config.https === "off",
      offByEnvironment: this.deps.config.https === "off",
      certificate,
      request: this.#request(),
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

  #request(): HttpsStatus["request"] {
    const row = this.deps.store.request();
    return row ? { names: JSON.parse(row.names) as string[], subject: JSON.parse(row.subject) as RequestSubject, key: keyName(createPublicKey(row.public_key)), csr: row.csr, createdAt: row.created_at, createdBy: row.created_by } : null;
  }

  #read(upload: Upload, host: string, signed: boolean) {
    const stored = this.deps.store.authorities().map((row) => pemOf(row.certificate));
    const row = this.deps.store.request();
    if (signed && !row) httpFail("conflict", "There is no signing request. Create one first, or upload the certificate with its private key.");
    const key = () => {
      try {
        return createPrivateKey(this.deps.store.requestKey(row!));
      } catch (error) {
        if (error instanceof SecretUnreadableError) return null;
        throw error;
      }
    };
    const request: ReadOptions["request"] = row && { publicKey: createPublicKey(row.public_key), names: JSON.parse(row.names) as string[], key };
    return readUpload(upload, { stored, host, warnDays: this.deps.settings.get().cryptoExpiryWarningDays, ...(request ? { request } : {}), signed });
  }

  /** Make a key and the request a CA signs. HTTPS and the certificate in use stay as they are. */
  async createRequest(about: { names: string[]; key: KeyChoice; subject: RequestSubject }, by: string): Promise<void> {
    const names = readNames(about.names);
    // Its key would be lost, and the certificate a CA may be making already with it.
    const taken = () => this.deps.store.request() && httpFail("conflict", "A signing request is waiting already. Discard it first. A certificate made from it no longer fits then.");
    taken();
    await this.#once(async () => {
      const made = await signingRequest(names, about.key, about.subject);
      taken();
      this.deps.store.addRequest(made, { ...about, names }, by);
    });
  }

  /** Forget the request and its key. What it was for, for the audit log. */
  deleteRequest(): NonNullable<HttpsStatus["request"]> {
    const request = this.#request() ?? httpFail("not_found", "There is no signing request.");
    this.deps.store.removeRequest();
    return request;
  }

  /** What is right and wrong with files, before anything is stored. */
  async check(upload: Upload, host: string, signed = false): Promise<CheckResult> {
    const { problems, refusals, warnings, facts, material } = this.#read(upload, host, signed);
    const failed = material ? await tryHandshake(material) : null;
    if (failed) problems.push({ field: "certificate", text: failed });
    const known = new Set(this.deps.store.authorities().map((row) => row.fingerprint));
    return { ok: material !== null && !failed, problems, refusals, warnings, certificate: facts, adds: (material?.authorities ?? []).filter((item) => !known.has(item.fingerprint256)).map(briefOf) };
  }

  /** Store the certificate and serve with it. `anyway` takes one that browsers turn down, `signed` only the one made from the signing request. */
  async install(upload: Upload, host: string, by: string, { anyway = false, signed = false } = {}): Promise<{ replaced: boolean; warnings: string[]; /** It was made from the request, which is gone now. */ fromRequest: boolean }> {
    const { problems, refusals, warnings, material } = this.#read(upload, host, signed);
    if (!material) httpFail("invalid", problems[0]!.text, { problems });
    const failed = await tryHandshake(material);
    if (failed) httpFail("invalid", failed, { problems: [{ field: "certificate", text: failed }] });
    if (this.#making) httpFail("conflict", "NerdPoll is making a key. Try again in a moment.");
    if (refusals.length > 0 && !anyway) httpFail("invalid", `${refusals[0]} To use it all the same, confirm it.`, { refusals });
    const row = this.deps.store.request();
    const fromRequest = row !== undefined && createPublicKey(row.public_key).equals(material.certificate.publicKey);
    return { replaced: this.#use(material, by, { fromRequest }), warnings: [...refusals, ...warnings], fromRequest };
  }

  /** Store a certificate that passed the test connection, and serve with it. Whether HTTPS was on before. */
  #use(material: Material, by: string, { fromRequest = false, ...options }: { generated?: boolean; autoRenew?: boolean; enabled?: boolean; fromRequest?: boolean } = {}): boolean {
    const before = this.on;
    this.deps.db.transaction(() => {
      this.deps.store.saveIdentity(material, by, options);
      // Its key is the certificate's now.
      if (fromRequest) this.deps.store.removeRequest();
      for (const authority of material.authorities) this.deps.store.addAuthority(authority.fingerprint256, authority.toString(), by);
      if (!before && this.on) this.deps.sessions.revokeEverySession();
      this.checkExpiry();
    });
    this.loadTrust();
    if (this.on) this.#door?.setKeys(keysOf(material));
    return before;
  }

  async #make(names: string[], key: KeyChoice): Promise<Material> {
    const material = await selfSignedCertificate(names, key);
    const failed = await tryHandshake(material);
    if (failed) httpFail("invalid", failed);
    return material;
  }

  async #once<T>(work: () => Promise<T>): Promise<T> {
    if (this.#making) httpFail("conflict", "NerdPoll is making a key already. Wait until it is done.");
    this.#making = true;
    try {
      return await work();
    } finally {
      this.#making = false;
    }
  }

  /** Make a certificate signed by itself, and serve with it (#223). */
  async generate(request: { names: string[]; key: KeyChoice; autoRenew?: boolean }, by: string): Promise<{ replaced: boolean }> {
    const names = readNames(request.names);
    return this.#once(async () => {
      const material = await this.#make(names, request.key);
      return { replaced: this.#use(material, by, { generated: true, autoRenew: request.autoRenew ?? this.deps.store.identity()?.auto_renew === 1 }) };
    });
  }

  /** A new certificate for the same names with the same kind of key, for one NerdPoll made. HTTPS stays on or off as it is. */
  async renew(by: string): Promise<void> {
    const row = this.#generated();
    const old = pemOf(row.certificate);
    await this.#once(async () => {
      const material = await this.#make(namesOf(old), choiceOf(old.publicKey));
      // Turned on or off, or deleted, while the key was made.
      const now = this.deps.store.identity();
      if (now?.certificate !== row.certificate) httpFail("conflict", "The certificate changed in the meantime.");
      this.#use(material, by, { generated: true, autoRenew: now.auto_renew === 1, enabled: now.enabled === 1 });
    });
  }

  #generated(): IdentityRow {
    const row = this.deps.store.identity() ?? httpFail("conflict", "There is no certificate to renew. Generate or upload one first.");
    if (row.generated !== 1) httpFail("conflict", "This certificate was uploaded, so NerdPoll cannot renew it. Upload a new one, or generate one.");
    return row;
  }

  setAutoRenew(on: boolean): void {
    const row = this.#generated();
    this.deps.store.setAutoRenew(on);
    // Late already: the scheduler looks again at once, and renews it.
    if (on && row.checked_days <= NOTICE_DAYS) this.deps.store.setChecked("", 0);
  }

  /** Look at the expiry and keep what was found. Pages read what is kept (#224). */
  checkExpiry(now = Date.now()): void {
    const row = this.deps.store.identity();
    if (row) this.deps.store.setChecked(new Date(now).toISOString(), Math.floor((Date.parse(pemOf(row.certificate).validTo) - now) / DAY));
  }

  /** What the last look found; null while HTTPS is off, or before the first. */
  expiry(): ExpiryResult | null {
    const row = this.deps.store.identity();
    if (!row || !this.#wanted(row) || row.checked_at === "") return null;
    const certificate = pemOf(row.certificate);
    return {
      checkedAt: row.checked_at,
      notAfter: new Date(certificate.validTo).toISOString(),
      name: nameOf(certificate),
      daysLeft: Math.max(row.checked_days, 0),
      expired: row.checked_days < 0,
      due: row.checked_days <= NOTICE_DAYS,
      generated: row.generated === 1,
      autoRenew: row.auto_renew === 1,
    };
  }

  /**
   * Once a day: look at the expiry, and renew a certificate that renews by itself. The scheduler asks more often, and
   * most times there is nothing to do. The certificate it made, or null.
   */
  async daily(now = Date.now()): Promise<HttpsStatus["certificate"]> {
    const row = this.deps.store.identity();
    // A clock that was set back must not put the next look off.
    const age = row ? now - Date.parse(row.checked_at) : 0;
    if (!row) return null;
    // The hour it expires is worth a look of its own.
    const over = row.checked_days >= 0 && Date.parse(pemOf(row.certificate).validTo) <= now;
    if (age >= 0 && age < DAY && !over) return null;
    this.checkExpiry(now);
    const { checked_days: left, generated, auto_renew: auto, enabled } = this.deps.store.identity()!;
    if (this.#making || !generated || !auto || !enabled || left > NOTICE_DAYS) return null;
    await this.renew("NerdPoll");
    return this.status().certificate;
  }

  /** Turn HTTPS on with the certificate that is stored. */
  turnOn(): void {
    const row = this.deps.store.identity() ?? httpFail("conflict", "Generate or upload a certificate first.");
    if (row.enabled === 1) return;
    if (Date.parse(pemOf(row.certificate).validTo) <= Date.now()) httpFail("conflict", row.generated === 1 ? "The stored certificate has expired. Renew it first." : "The stored certificate has expired. Upload a new one.");
    const key = this.deps.store.privateKey(row);
    this.deps.db.transaction(() => {
      this.deps.store.setEnabled(true);
      if (this.on) this.deps.sessions.revokeEverySession();
    });
    this.checkExpiry();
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
    const warnDays = this.deps.settings.get().cryptoExpiryWarningDays;
    // One that renews by itself is worth telling of only when that did not work for two days.
    const near = row.auto_renew === 1 ? Math.min(warnDays, NOTICE_DAYS - 2) : warnDays;
    const stage = end <= now ? "expired" : end - now < near * DAY ? "expiring" : "";
    if (stage === row.told) return null;
    this.deps.store.setTold(stage);
    if (stage === "") return null;
    const date = new Date(end).toISOString().slice(0, 10);
    const days = Math.max(0, Math.ceil((end - now) / DAY));
    const when = stage === "expired" ? `expired ${date}` : `expires ${date}, in ${days} day${days === 1 ? "" : "s"}`;
    const what = row.generated === 1 ? "Renew" : "Replace";
    logger.warn(`NerdPoll's own HTTPS certificate ${when}. ${what} it under Settings & outputs, HTTPS.`);
    return { event: "crypto.certificate_expiring", text: `NerdPoll's own HTTPS certificate ${nameOf(certificate)}: ${when}. ${what} it under Settings & outputs, HTTPS.`, subject: nameOf(certificate), after: date };
  }
}

/** A fingerprint as it stands in an address: hex without colons. */
export const idOf = (fingerprint: string): string => fingerprint.replaceAll(":", "").toLowerCase();
