import { z } from "zod";
import type { Database } from "../db/database.js";

/** Application settings an administrator can change at runtime. */
export const SettingsSchema = z
  .object({
    allowUserScans: z.boolean(),
    scanHistoryPerNetwork: z.number().int().min(5).max(1000),
    maxConcurrentScans: z.number().int().min(1).max(8),
    /** Endpoints (#34) a device keeps; a switch with more keeps the first in port order. */
    endpointsPerDevice: z.number().int().min(100).max(50000),
    /** Days an endpoint stays after it was last seen. */
    endpointRetentionDays: z.number().int().min(1).max(365),
    /** Days change history (#36) is kept. */
    changeRetentionDays: z.number().int().min(1).max(3650),
    /** Days the webhook delivery log (#42) is kept. */
    webhookLogDays: z.number().int().min(1).max(365),
    /** Crypto scans (#88): new connections a second, at most, for the whole scan. */
    cryptoConnectionsPerSecond: z.number().int().min(1).max(500),
    /** Connections open at once, at most, for the whole scan. */
    cryptoMaxInFlight: z.number().int().min(1).max(128),
    /** Connections open at once to one address, at most. */
    cryptoPerHost: z.number().int().min(1).max(8),
    /** How long to wait for a connection or a handshake. */
    cryptoTimeoutMs: z.number().int().min(500).max(15000),
    /** Crypto findings (#91): a certificate that expires within this many days is a finding. */
    cryptoExpiryWarningDays: z.number().int().min(1).max(365),
    /** Configuration backups (#134) a device keeps; the oldest go first. */
    configBackupsPerDevice: z.number().int().min(1).max(1000),
    /** The MCP server (#139) at /api/mcp: off until an administrator turns it on. */
    mcpEnabled: z.boolean(),
    /** MCP tools that change something: only while an administrator allows them, and only for a token whose role may. */
    mcpChanges: z.boolean(),
    /** Traps and syslog as a reason to read a device again (#309): off until an administrator turns it on. A port of 0 is not opened. */
    deviceMessages: z.boolean(),
    trapPort: z.number().int().min(0).max(65535),
    syslogPort: z.number().int().min(0).max(65535),
    /** A device is read again at most once in this many minutes. */
    messageRescanMinutes: z.number().int().min(1).max(1440),
  })
  .strict();

export type Settings = z.infer<typeof SettingsSchema>;

export const DEFAULT_SETTINGS: Settings = {
  allowUserScans: false,
  scanHistoryPerNetwork: 50,
  maxConcurrentScans: 2,
  endpointsPerDevice: 2000,
  endpointRetentionDays: 30,
  changeRetentionDays: 90,
  webhookLogDays: 30,
  cryptoConnectionsPerSecond: 20,
  cryptoMaxInFlight: 16,
  cryptoPerHost: 2,
  cryptoTimeoutMs: 3000,
  cryptoExpiryWarningDays: 30,
  configBackupsPerDevice: 50,
  mcpEnabled: false,
  mcpChanges: false,
  deviceMessages: false,
  trapPort: 1162,
  syslogPort: 1514,
  messageRescanMinutes: 5,
};

export class SettingsStore {
  constructor(private readonly db: Database) {}

  get(): Settings {
    const rows = this.db.all<{ key: string; value: string }>("SELECT key, value FROM settings");
    const stored: Record<string, unknown> = {};
    for (const row of rows) {
      try {
        stored[row.key] = JSON.parse(row.value);
      } catch {
        // A damaged value falls back to its default.
      }
    }
    const merged = { ...DEFAULT_SETTINGS, ...stored };
    const parsed = SettingsSchema.safeParse(Object.fromEntries(Object.keys(DEFAULT_SETTINGS).map((key) => [key, merged[key as keyof Settings]])));
    return parsed.success ? parsed.data : DEFAULT_SETTINGS;
  }

  update(patch: Partial<Settings>): Settings {
    const next = SettingsSchema.parse({ ...this.get(), ...patch });
    this.db.transaction(() => {
      for (const [key, value] of Object.entries(next)) {
        this.db.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [
          key,
          JSON.stringify(value),
        ]);
      }
    });
    return next;
  }
}
