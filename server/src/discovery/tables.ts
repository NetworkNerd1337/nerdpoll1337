import { asIp, asNumber, asText, indexOf, SnmpIncompleteError, SnmpTimeoutError, type SnmpClient, type SnmpValue } from "./snmp.js";

/** A column of an SNMP table: each row's index, and its value. */
export type Column = Map<string, SnmpValue>;

/**
 * Read one column, or null when the device did not answer for it. A table that
 * is answered and empty says that there is none; one that is not says nothing,
 * so what is stored stays.
 */
export async function readColumn(client: SnmpClient, oid: string, maxRows = 5000): Promise<Column | null> {
  try {
    const out: Column = new Map();
    for (const row of await client.walk(oid, maxRows)) {
      const index = indexOf(row.oid, oid);
      if (index) out.set(index, row.value);
    }
    return out;
  } catch (error) {
    if (error instanceof SnmpIncompleteError || error instanceof SnmpTimeoutError) return null;
    throw error;
  }
}

/** The other columns of a table whose rows are known. One that is not answered is empty. */
export async function readColumns<K extends string>(client: SnmpClient, oids: Record<K, string>, maxRows = 5000): Promise<Record<K, Column>> {
  const names = Object.keys(oids) as K[];
  const read = await Promise.all(names.map((name) => readColumn(client, oids[name], maxRows)));
  return Object.fromEntries(names.map((name, i) => [name, read[i] ?? new Map()])) as Record<K, Column>;
}

/** A text cell on one line, cut to what is stored. */
export const cell = (value: SnmpValue | undefined, max = 100): string => asText(value ?? null).replace(/\s+/g, " ").trim().slice(0, max);

/** An address cell, with "no address" as "". */
export function addressCell(value: SnmpValue | undefined): string {
  const address = asIp(value ?? null);
  return address === "0.0.0.0" || address === "::" ? "" : address;
}

export const numberCell = (value: SnmpValue | undefined): number | null => asNumber(value ?? null);

/** Scalars by name, or null when the device did not answer, or refused. */
export async function scalars<K extends string>(client: SnmpClient, oids: Record<K, string>): Promise<Record<K, SnmpValue> | null> {
  const names = Object.keys(oids) as K[];
  try {
    const values = await client.get(names.map((name) => oids[name]));
    return Object.fromEntries(names.map((name, i) => [name, values[i] ?? null])) as Record<K, SnmpValue>;
  } catch {
    // The device was read: it only does not say this. A device that went quiet is noted by the ReadTracker.
    return null;
  }
}
