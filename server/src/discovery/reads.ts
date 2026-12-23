import { OID } from "./collect.js";
import { SnmpIncompleteError, SnmpTimeoutError, type SnmpClient } from "./snmp.js";

const NAMES = new Map<string, string>(Object.entries(OID).map(([name, oid]) => [oid, name]));

/** A table's MIB name for the scan log, such as ifDescr; the OID itself when NerdPoll has no name for it. */
export function oidName(oid: string): string {
  return NAMES.get(oid) ?? oid;
}

/**
 * Watches one device's poll for reads that did not finish (#107). A timeout
 * on a table is one of two things: an agent that does not answer for a table
 * it lacks (it still answers sysUpTime), or a device that stopped answering
 * (a busy agent, a lost link). Only the second makes the poll incomplete.
 * Once the device has gone quiet, every later read fails at once, so the
 * poll ends without waiting a timeout per table.
 */
export class ReadTracker {
  /** The tables, or "the device", that were not read in full. */
  readonly incomplete: string[] = [];
  #quiet = false;

  constructor(private readonly main: SnmpClient) {}

  get quiet(): boolean {
    return this.#quiet;
  }

  /** Mark the poll incomplete: what was not read. */
  note(what: string): void {
    if (!this.incomplete.includes(what)) this.incomplete.push(what);
    this.#quiet = true;
  }

  /** Whether the device still answers its system group. */
  private async alive(): Promise<boolean> {
    try {
      await this.main.get([OID.sysUpTime]);
      return true;
    } catch {
      return false;
    }
  }

  /** The client to poll with: `inner` is the device's own session, or a per-VLAN one (whose liveness is the device's). */
  wrap(inner: SnmpClient = this.main): SnmpClient {
    const fail = async (error: unknown, what: string): Promise<never> => {
      if (error instanceof SnmpIncompleteError) this.note(oidName(error.oid));
      else if (error instanceof SnmpTimeoutError && !this.#quiet && !(await this.alive())) this.note(what);
      throw error;
    };
    return {
      get: async (oids) => {
        if (this.#quiet) throw new SnmpTimeoutError();
        try {
          return await inner.get(oids);
        } catch (error) {
          return fail(error, "the device");
        }
      },
      walk: async (oid, maxRows) => {
        if (this.#quiet) throw new SnmpTimeoutError();
        try {
          return await inner.walk(oid, maxRows);
        } catch (error) {
          return fail(error, oidName(oid));
        }
      },
      close: () => inner.close(),
    };
  }
}
