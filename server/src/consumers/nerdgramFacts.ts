/**
 * What NerdGram knows about one device (#131): the rack elevation rows that name it, what depends on it (NerdGram's
 * impact report), and the library documents that hold its name or its management address. NerdPoll only reads:
 * GET /api/v1/find, /api/v1/racks/content, and /api/v1/impact, all with the read scope, from NerdGram 3.5.1.
 * Pure helpers here; the calls are in nerdgram.ts and the cache in store.ts.
 */

/** NerdGram's document kinds, as /api/v1/find names them. */
export const FACT_DOCUMENT_KINDS = ["diagram", "cablemap", "circuits", "runbook", "racks", "ipplan"] as const;
export type FactDocumentKind = (typeof FACT_DOCUMENT_KINDS)[number];

/** Most rack elevations read for one device, and most documents listed. */
export const MAX_FACT_RACKS = 3;
export const MAX_FACT_DOCUMENTS = 40;
export const MAX_FACT_MATCHES = 5;
/** Most rows kept in each list of an impact report. NerdGram's totals hold the full numbers. */
export const MAX_IMPACT_LIST = 25;

export type FindMatch = { where: string; field: string; value: string; relation: string; row: string };
export type FindDocument = { kind: FactDocumentKind; path: string; name: string; matches: FindMatch[]; more: number };
export type FindAnswer = { documents: FindDocument[]; truncated: boolean };

export type RackRow = {
  id: string;
  name: string;
  rack: string;
  position: string;
  heightU: string;
  face: string;
  role: string;
  manufacturer: string;
  model: string;
  serial: string;
  assetTag: string;
  status: string;
  mgmtAddress: string;
  power: { psu: number; pdu: string; outlet: string }[];
};

export type ImpactTotals = { power: number; powerDown: number; devices: number; circuits: number; cabling: number; addresses: number; documents: number };
export type ImpactFacts = {
  totals: ImpactTotals;
  devices: { name: string; rack: string; lost: number }[];
  circuits: { id: string; carrier: string; status: string; a: string; z: string; why: string }[];
  cabling: { where: string; from: string; to: string; status: string; direct: boolean }[];
  notes: string[];
};

function text(value: unknown, max = 300): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

/** The short name of a device: up to its first dot, unless the name is an address. */
export function shortName(name: string): string {
  const trimmed = name.trim();
  if (/^[\d.]+$/.test(trimmed) || trimmed.includes(":")) return trimmed;
  return trimmed.split(".")[0] ?? trimmed;
}

/** Whether a value names the device: its full or short name, without case, as a whole word. */
export function namesDevice(value: string, names: readonly string[]): boolean {
  const lower = value.toLowerCase();
  return names.some((name) => {
    const needle = name.toLowerCase();
    if (!needle) return false;
    if (lower.trim() === needle) return true;
    // A word: not inside a longer name (core1 is not core10 or edge-core1a), but core1 in "core1 Gi0/1" or "[core1]".
    const at = new RegExp(`(^|[^a-z0-9_.-])${needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^a-z0-9_-]|\\.(?![a-z0-9]))`);
    return at.test(lower);
  });
}

/** Read GET /api/v1/find's answer, keeping only what the card shows. */
export function readFindAnswer(json: unknown): FindAnswer {
  const body = record(json);
  const documents: FindDocument[] = [];
  for (const item of list(body.documents).slice(0, 200)) {
    const doc = record(item);
    const kind = FACT_DOCUMENT_KINDS.find((k) => k === doc.kind);
    const path = text(doc.path, 500);
    if (!kind || !path) continue;
    documents.push({
      kind,
      path,
      name: text(doc.name) || path.split("/").pop() || path,
      matches: list(doc.matches)
        .slice(0, 20)
        .map((entry) => {
          const match = record(entry);
          return { where: text(match.where, 200), field: text(match.field, 100), value: text(match.value, 160), relation: text(match.relation, 20), row: text(record(match.target).row, 100) };
        }),
      more: count(doc.more),
    });
  }
  return { documents, truncated: body.truncated === true };
}

/** The device rows of a rack elevation (GET /api/v1/racks/content's document) that name the device or hold its address. */
export function rackRowsFor(document: unknown, names: readonly string[], address: string): { name: string; rows: RackRow[] } {
  const doc = record(document);
  const rows: RackRow[] = [];
  const wanted = names.map((name) => name.toLowerCase()).filter(Boolean);
  for (const item of list(doc.devices).slice(0, 20_000)) {
    const row = record(item);
    const name = text(row.name, 200);
    const mgmt = text(row.mgmtAddress, 100);
    const byName = name !== "" && wanted.includes(name.toLowerCase());
    const byAddress = address !== "" && mgmt.split(/[\s/]/)[0] === address;
    if (!byName && !byAddress) continue;
    const power: RackRow["power"] = [];
    for (const psu of [1, 2]) {
      const pdu = text(row[`psu${psu}Pdu`], 200);
      const outlet = text(row[`psu${psu}Outlet`], 100);
      if (pdu || outlet) power.push({ psu, pdu, outlet });
    }
    rows.push({
      id: text(row.id, 100),
      name,
      rack: text(row.rack, 200),
      position: text(row.position, 20),
      heightU: text(row.heightU, 20),
      face: text(row.face, 20),
      role: text(row.role, 200),
      manufacturer: text(row.manufacturer, 200),
      model: text(row.model, 200),
      serial: text(row.serial, 200),
      assetTag: text(row.assetTag, 200),
      status: text(row.status, 50),
      mgmtAddress: mgmt,
      power,
    });
    if (rows.length >= 20) break;
  }
  return { name: text(doc.name), rows };
}

/** Read GET /api/v1/impact's report, keeping the totals and short lists. */
export function readImpact(json: unknown): ImpactFacts {
  const body = record(json);
  const totals = record(body.totals);
  return {
    totals: {
      power: count(totals.power),
      powerDown: count(totals.powerDown),
      devices: count(totals.devices),
      circuits: count(totals.circuits),
      cabling: count(totals.cabling),
      addresses: count(totals.addresses),
      documents: count(totals.documents),
    },
    devices: list(body.devices)
      .slice(0, MAX_IMPACT_LIST)
      .map((item) => {
        const device = record(item);
        return { name: text(device.name, 200), rack: text(device.rack, 200), lost: count(device.lostCount) };
      }),
    circuits: list(body.circuits)
      .slice(0, MAX_IMPACT_LIST)
      .map((item) => {
        const circuit = record(item);
        return { id: text(circuit.id, 200), carrier: text(circuit.carrier, 200), status: text(circuit.status, 50), a: text(circuit.a, 200), z: text(circuit.z, 200), why: text(circuit.why, 300) };
      }),
    cabling: list(body.cabling)
      .slice(0, MAX_IMPACT_LIST)
      .map((item) => {
        const cable = record(item);
        return { where: text(cable.where, 200), from: text(cable.from, 200), to: text(cable.to, 200), status: text(cable.status, 50), direct: cable.direct !== false };
      }),
    notes: list(body.notes)
      .slice(0, 10)
      .map((note) => text(note, 500))
      .filter(Boolean),
  };
}
