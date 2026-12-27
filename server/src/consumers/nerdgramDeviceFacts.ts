/**
 * Look one device up in NerdGram (#131): the library documents that hold its name or management address
 * (GET /api/v1/find), the rack elevation rows that name it (GET /api/v1/racks/content), and what depends on it
 * (GET /api/v1/impact). Only reads, with the connection's token; only the device's name and address are sent.
 * A row name that several rows share is listed, not guessed: its impact is NerdGram's to show by row.
 */
import { errorSummary } from "../http.js";
import { deviceImpact, findValue, impactUrl, libraryUrl, readRackElevation } from "./nerdgram.js";
import {
  FACT_DOCUMENT_KINDS,
  MAX_FACT_DOCUMENTS,
  MAX_FACT_MATCHES,
  MAX_FACT_RACKS,
  namesDevice,
  rackRowsFor,
  shortName,
  type FactDocumentKind,
  type FindAnswer,
  type FindMatch,
  type ImpactFacts,
  type RackRow,
} from "./nerdgramFacts.js";

export type FactRow = RackRow & { impactUrl: string | null };
export type FactRack = {
  path: string;
  /** The rack elevation's own name. */
  name: string;
  url: string | null;
  /** The rows that name the device or hold its address: one, or several when NerdPoll cannot tell which. */
  rows: FactRow[];
  /** Several rows match, so no impact was read. */
  ambiguous: boolean;
  /** What depends on the one row, as NerdGram's impact report says. */
  impact: ImpactFacts | null;
  impactUrl: string | null;
  /** Why the rack elevation or its impact could not be read, or "". */
  error: string;
};
export type FactDocument = {
  kind: FactDocumentKind;
  path: string;
  name: string;
  url: string | null;
  /** What found it: the device's name, its management address, or both. */
  by: ("name" | "address")[];
  matches: Omit<FindMatch, "relation">[];
  /** Matches in it past those listed. */
  more: number;
};
export type DeviceFacts = {
  consumerId: number;
  consumerName: string;
  checkedAt: string;
  /** Answered from the 5-minute cache. */
  cached: boolean;
  /** Why NerdGram could not be asked, or "". */
  error: string;
  racks: FactRack[];
  documents: FactDocument[];
  /** Documents past those listed. */
  more: number;
};

export type FactDevice = { name: string; managementIp: string };

const KIND_ORDER = new Map(FACT_DOCUMENT_KINDS.map((kind, index) => [kind, index]));
const failure = (error: unknown): string => errorSummary(error).replace(/^NerdGramError(?: \([a-z_]*\))?: /, "");

/** The names NerdPoll looks a device up by: its name and its short name, without case. */
export function lookupNames(device: FactDevice): string[] {
  return [...new Set([device.name.trim(), shortName(device.name)].filter((name) => name.length >= 2))];
}

/** Merge what NerdGram found by name and by address: only matches that name the device or hold its exact address. */
export function mergeFound(byName: FindAnswer, byAddress: FindAnswer, names: readonly string[]): { documents: FactDocument[]; more: number } {
  const merged = new Map<string, FactDocument & { all: FactDocument["matches"] }>();
  const add = (doc: FindAnswer["documents"][number], by: "name" | "address", keep: FindMatch[]) => {
    if (keep.length === 0) return;
    const key = `${doc.kind}\n${doc.path}`;
    const entry = merged.get(key) ?? { kind: doc.kind, path: doc.path, name: doc.name, url: null, by: [], matches: [], all: [], more: 0 };
    if (!entry.by.includes(by)) entry.by.push(by);
    for (const match of keep) {
      if (!entry.all.some((seen) => seen.where === match.where && seen.field === match.field && seen.value === match.value)) {
        entry.all.push({ where: match.where, field: match.field, value: match.value, row: match.row });
      }
    }
    merged.set(key, entry);
  };
  for (const doc of byName.documents) add(doc, "name", doc.matches.filter((match) => namesDevice(match.value, names)));
  for (const doc of byAddress.documents) {
    // The address itself; for a plan, also the subnet that holds it.
    add(doc, "address", doc.matches.filter((match) => match.relation === "equal" || (doc.kind === "ipplan" && match.relation === "contains")));
  }
  const documents = [...merged.values()]
    .map(({ all, ...doc }) => ({ ...doc, matches: all.slice(0, MAX_FACT_MATCHES), more: Math.max(0, all.length - MAX_FACT_MATCHES) }))
    .sort((a, b) => (KIND_ORDER.get(a.kind) ?? 0) - (KIND_ORDER.get(b.kind) ?? 0) || a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
  return { documents: documents.slice(0, MAX_FACT_DOCUMENTS), more: Math.max(0, documents.length - MAX_FACT_DOCUMENTS) };
}

const NO_ANSWER: FindAnswer = { documents: [], truncated: false };

/** Ask NerdGram what it knows about one device. Never throws: a failure is the result's error. */
export async function lookUpDevice(baseUrl: string, token: string, device: FactDevice, consumer: { id: number; name: string; linkUrl: string }, now: string): Promise<DeviceFacts> {
  const facts: DeviceFacts = { consumerId: consumer.id, consumerName: consumer.name, checkedAt: now, cached: false, error: "", racks: [], documents: [], more: 0 };
  const names = lookupNames(device);
  const address = device.managementIp.trim();
  try {
    const query = shortName(device.name);
    const byName = query.length >= 2 ? await findValue(baseUrl, token, query, FACT_DOCUMENT_KINDS) : NO_ANSWER;
    const byAddress = address ? await findValue(baseUrl, token, address, FACT_DOCUMENT_KINDS) : NO_ANSWER;
    const found = mergeFound(byName, byAddress, names);
    facts.documents = found.documents.map((doc) => ({ ...doc, url: libraryUrl(consumer.linkUrl, doc.kind, doc.path) }));
    facts.more = found.more;
  } catch (error) {
    facts.error = failure(error);
    return facts;
  }
  for (const doc of facts.documents.filter((item) => item.kind === "racks").slice(0, MAX_FACT_RACKS)) {
    const rack: FactRack = { path: doc.path, name: doc.name, url: doc.url, rows: [], ambiguous: false, impact: null, impactUrl: null, error: "" };
    try {
      const { name, rows } = rackRowsFor(await readRackElevation(baseUrl, token, doc.path), names, address);
      rack.name = name || doc.name;
      // Several rows: the one that also holds the device's address, when exactly one does.
      const exact = rows.length > 1 ? rows.filter((row) => address !== "" && row.mgmtAddress.split(/[\s/]/)[0] === address && names.some((n) => n.toLowerCase() === row.name.toLowerCase())) : rows;
      const chosen = exact.length === 1 ? exact : rows;
      rack.rows = chosen.map((row) => ({ ...row, impactUrl: row.id ? impactUrl(consumer.linkUrl, doc.path, row.id) : null }));
      // A rack elevation that names the device only outside its device rows (a port's description, say) is listed with the documents.
      if (chosen.length === 0) continue;
      if (chosen.length > 1) {
        rack.ambiguous = true;
      } else if (chosen[0]!.id) {
        rack.impactUrl = impactUrl(consumer.linkUrl, doc.path, chosen[0]!.id);
        rack.impact = await deviceImpact(baseUrl, token, doc.path, chosen[0]!.id);
      }
    } catch (error) {
      rack.error = failure(error);
    }
    facts.racks.push(rack);
  }
  return facts;
}

/** The same facts without NerdGram's address, for someone who is not an administrator. */
export function withoutUrls(facts: DeviceFacts): DeviceFacts {
  return {
    ...facts,
    racks: facts.racks.map((rack) => ({ ...rack, url: null, impactUrl: null, rows: rack.rows.map((row) => ({ ...row, impactUrl: null })) })),
    documents: facts.documents.map((doc) => ({ ...doc, url: null })),
  };
}
