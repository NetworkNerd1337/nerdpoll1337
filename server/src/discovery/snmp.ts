import snmp from "net-snmp";
import type { ResolvedCredential } from "../credentials/store.js";
import { bytesToIpv6 } from "./ip.js";

/**
 * The SNMP seam. Discovery talks to SnmpClient, so tests can answer with a
 * synthetic device and production uses net-snmp.
 */

export type SnmpValue = Buffer | string | number | bigint | null;
export type SnmpVarbind = { oid: string; value: SnmpValue };

export interface SnmpClient {
  /** Values for exact OIDs, null where the agent has no such object. */
  get(oids: string[]): Promise<(SnmpValue | null)[]>;
  /** Every varbind under oid, in order, at most maxRows. */
  walk(oid: string, maxRows?: number): Promise<SnmpVarbind[]>;
  close(): void;
}

export type SnmpCredential = Extract<ResolvedCredential, { kind: "snmp_v2c" | "snmp_v3" }>;
export type SnmpOptions = { port: number; timeoutMs: number; retries: number };
export type SnmpClientFactory = (host: string, credential: SnmpCredential, options: SnmpOptions) => SnmpClient;

export class SnmpTimeoutError extends Error {
  constructor(message = "No SNMP response.") {
    super(message);
    this.name = "SnmpTimeoutError";
  }
}

/**
 * A walk that stopped answering partway through a table (#107), after one
 * resume from the last row read. The rows read are not the whole table, so
 * they are not returned as if they were.
 */
export class SnmpIncompleteError extends SnmpTimeoutError {
  constructor(
    readonly oid: string,
    /** The rows read before it stopped: a device seen for the first time is stored from them. */
    readonly read: SnmpVarbind[],
  ) {
    super(`The agent stopped answering after ${read.length} rows of ${oid}.`);
    this.name = "SnmpIncompleteError";
  }
}

const AUTH = {
  md5: snmp.AuthProtocols.md5,
  sha: snmp.AuthProtocols.sha,
  sha224: snmp.AuthProtocols.sha224,
  sha256: snmp.AuthProtocols.sha256,
  sha384: snmp.AuthProtocols.sha384,
  sha512: snmp.AuthProtocols.sha512,
} as const;

const PRIV = {
  des: snmp.PrivProtocols.des,
  aes: snmp.PrivProtocols.aes,
  aes256b: snmp.PrivProtocols.aes256b,
  aes256r: snmp.PrivProtocols.aes256r,
} as const;

type RawVarbind = { oid: string; type: number; value: unknown };

function normalize(varbind: RawVarbind): SnmpValue {
  if (snmp.isVarbindError(varbind)) return null;
  const value = varbind.value;
  if (value === null || value === undefined) return null;
  if (Buffer.isBuffer(value)) {
    // Counter64 arrives as a big-endian buffer.
    if (varbind.type === snmp.ObjectType.Counter64) {
      let total = 0n;
      for (const byte of value) total = (total << 8n) | BigInt(byte);
      return total;
    }
    return value;
  }
  if (typeof value === "number" || typeof value === "string" || typeof value === "bigint") return value;
  return String(value);
}

const WALK_REPETITIONS = 20;

/** Numeric OID components, or an empty array when the text is not an OID. */
function parseOid(text: string): number[] {
  const clean = text.trim().replace(/^\./, "");
  if (!/^\d+(\.\d+)*$/.test(clean)) return [];
  return clean.split(".").map(Number);
}

function compareOid(a: number[], b: number[]): number {
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const diff = (a[index] ?? 0) - (b[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return a.length - b.length;
}

function isUnder(oid: number[], root: number[]): boolean {
  return oid.length > root.length && root.every((part, index) => oid[index] === part);
}

export const DES_UNAVAILABLE = "DES privacy is turned off in this Node.js build. Prefer AES, or start NerdPoll with NODE_OPTIONS=--openssl-legacy-provider.";

function wrapError(error: unknown): Error {
  if (error instanceof Error && /timed? ?out/i.test(error.name + error.message)) return new SnmpTimeoutError();
  // OpenSSL 3 moved DES to its legacy provider, which Node does not load by default.
  if ((error as { code?: unknown } | null)?.code === "ERR_OSSL_EVP_UNSUPPORTED") return new Error(DES_UNAVAILABLE);
  return error instanceof Error ? error : new Error(String(error));
}

export const netSnmpFactory: SnmpClientFactory = (host, credential, options) => {
  const sessionOptions = {
    port: options.port,
    retries: options.retries,
    timeout: options.timeoutMs,
    transport: host.includes(":") ? ("udp6" as const) : ("udp4" as const),
    idBitsSize: 32 as const,
    backoff: 1,
  };
  const session =
    credential.kind === "snmp_v2c"
      ? snmp.createSession(host, credential.community, { ...sessionOptions, version: snmp.Version2c })
      : snmp.createV3Session(
          host,
          {
            name: credential.username,
            level: snmp.SecurityLevel[credential.level],
            ...(credential.level !== "noAuthNoPriv" && credential.authProtocol
              ? { authProtocol: AUTH[credential.authProtocol], authKey: credential.authKey ?? "" }
              : {}),
            ...(credential.level === "authPriv" && credential.privProtocol
              ? { privProtocol: PRIV[credential.privProtocol], privKey: credential.privKey ?? "" }
              : {}),
          },
          { ...sessionOptions, version: snmp.Version3, context: credential.context },
        );
  // An unreachable host can emit socket errors after a request settles. They are reported through the request.
  session.on("error", () => undefined);

  // net-snmp has its own request timeout, but a malformed reply can leave a
  // callback that never fires. This deadline is the backstop, so one bad
  // agent can never stall a scan.
  const deadlineMs = options.timeoutMs * (options.retries + 1) + 2000;
  function call<T>(start: (done: (error: unknown, value?: T) => void) => void): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => finish(new SnmpTimeoutError()), deadlineMs);
      function finish(error: unknown, value?: T) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(wrapError(error));
        else resolve(value as T);
      }
      try {
        start(finish);
      } catch (error) {
        finish(error);
      }
    });
  }

  return {
    async get(oids) {
      try {
        const varbinds = await call<RawVarbind[]>((done) => session.get(oids, done));
        return oids.map((_, index) => {
          const varbind = varbinds?.[index];
          return varbind && typeof varbind.oid === "string" ? normalize(varbind) : null;
        });
      } catch (error) {
        // A v1-style noSuchName error for one OID should not fail the others.
        if ((error as { name?: string }).name === "RequestFailedError") return oids.map(() => null);
        throw error;
      }
    },
    async walk(oid, maxRows = 5000) {
      const root = parseOid(oid);
      const rows: SnmpVarbind[] = [];
      let cursor = root;
      while (rows.length < maxRows) {
        let varbinds: RawVarbind[] | null = null;
        // With no non-repeaters, the one repeated OID's rows arrive nested in the first entry.
        const page = async () => (await call<(RawVarbind | RawVarbind[])[]>((done) => session.getBulk([cursor.join(".")], 0, WALK_REPETITIONS, done))) ?? [];
        try {
          varbinds = (await page()).flat();
        } catch (error) {
          // A timeout before any row means the host did not answer.
          if (rows.length === 0 && error instanceof SnmpTimeoutError) throw error;
          // Partway through (#107): one lost reply is common on a busy device, so ask once more from the last row read.
          if (!(error instanceof SnmpTimeoutError)) break;
          try {
            varbinds = (await page()).flat();
          } catch (again) {
            if (again instanceof SnmpTimeoutError) throw new SnmpIncompleteError(oid, rows);
            break;
          }
        }
        let ended = !varbinds?.length;
        for (const varbind of varbinds ?? []) {
          // End of the subtree, end of the MIB, a malformed varbind, or an OID that
          // does not increase (a broken agent that would otherwise loop forever).
          const next = varbind && typeof varbind.oid === "string" && !snmp.isVarbindError(varbind) ? parseOid(varbind.oid) : [];
          if (next.length === 0 || !isUnder(next, root) || compareOid(next, cursor) <= 0) {
            ended = true;
            break;
          }
          rows.push({ oid: varbind.oid, value: normalize(varbind) });
          cursor = next;
          if (rows.length >= maxRows) break;
        }
        if (ended) break;
      }
      return rows;
    },
    close() {
      try {
        session.close();
      } catch {
        // Already closed.
      }
    },
  };
};

// --- value helpers -------------------------------------------------------

/** Tab, newline, carriage return, and visible characters only; no U+FFFD from bad UTF-8. */
function isPrintable(text: string): boolean {
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    const ok = code === 9 || code === 10 || code === 13 || (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code !== 0xfffd);
    if (!ok) return false;
  }
  return true;
}

/** Text from an OCTET STRING: UTF-8 when printable, hex otherwise. */
export function asText(value: SnmpValue | undefined): string {
  if (value === null || value === undefined) return "";
  if (Buffer.isBuffer(value)) {
    const text = value.toString("utf8").replace(/\0+$/, "");
    if (isPrintable(text)) return text.trim();
    return value.toString("hex");
  }
  return String(value).trim();
}

export function asNumber(value: SnmpValue | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  const parsed = Number(Buffer.isBuffer(value) ? value.toString("utf8") : value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function asMac(value: SnmpValue | undefined): string {
  if (!Buffer.isBuffer(value) || value.length !== 6) return Buffer.isBuffer(value) ? "" : asText(value);
  return [...value].map((byte) => byte.toString(16).padStart(2, "0")).join(":");
}

/** An IpAddress or InetAddress value: 4 bytes as IPv4, 16 bytes as IPv6 in canonical form. */
export function asIp(value: SnmpValue | undefined): string {
  if (Buffer.isBuffer(value) && value.length === 4) return [...value].join(".");
  if (Buffer.isBuffer(value) && value.length === 16) return bytesToIpv6(value);
  return typeof value === "string" ? value : "";
}

/** The index after a column OID: walkIndex("1.2.3.4.5", "1.2.3") is "4.5". */
export function indexOf(oid: string, column: string): string {
  return oid.startsWith(`${column}.`) ? oid.slice(column.length + 1) : "";
}
