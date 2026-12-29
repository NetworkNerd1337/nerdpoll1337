/**
 * CBOMs from other tools (#189): kept as `importBom.ts` rebuilt them, and
 * joined to the network's own CBOM when it is read. An algorithm of the same
 * name, and a certificate or key with the same SHA-256 fingerprint, are one
 * asset wherever they were seen, so the CBOM says which are both in the code
 * and on the network.
 */
import { gunzipSync, gzipSync } from "node:zlib";
import type { Database } from "../db/database.js";
import { IMPORT_CONTEXT } from "./assets.js";
import type { Cbom, CbomComponent } from "./cbom.js";
import { countAssets, type ImportedBom } from "./importBom.js";

export const IMPORTS_MAX = 200;

type Row = {
  id: number;
  name: string;
  device_id: number | null;
  device_name: string | null;
  device_site: string | null;
  network_id: number | null;
  network_name: string | null;
  spec_version: string;
  tool: string;
  subject: string;
  made_at: string;
  assets: number;
  weak: number;
  vulnerable: number;
  imported_at: string;
  imported_by: string;
};

export type PublicImport = {
  id: number;
  name: string;
  device: { id: number; name: string; site: string; networkId: number; networkName: string } | null;
  specVersion: string;
  tool: string;
  subject: string;
  madeAt: string;
  /** How many assets it holds, and how many of its algorithms are broken or fall to a quantum computer. */
  assets: number;
  weak: number;
  vulnerable: number;
  importedAt: string;
  importedBy: string;
};

export type StoredImport = PublicImport & { bom: ImportedBom };

const COLUMNS = `i.id, i.name, i.device_id, COALESCE(NULLIF(d.sys_name, ''), NULLIF(d.hostname, ''), d.management_ip) AS device_name, d.site AS device_site, d.network_id, n.name AS network_name,
  i.spec_version, i.tool, i.subject, i.made_at, i.assets, i.weak, i.vulnerable, i.imported_at, i.imported_by`;
const FROM = "FROM crypto_imports i LEFT JOIN devices d ON d.id = i.device_id LEFT JOIN networks n ON n.id = d.network_id";

export class ImportStore {
  constructor(private readonly db: Database) {}

  list(): PublicImport[] {
    return this.db.all<Row>(`SELECT ${COLUMNS} ${FROM} ORDER BY i.name COLLATE NOCASE, i.id`).map(toPublic);
  }

  byId(id: number): PublicImport | undefined {
    const row = this.db.get<Row>(`SELECT ${COLUMNS} ${FROM} WHERE i.id = ?`, [id]);
    return row && toPublic(row);
  }

  byName(name: string): PublicImport | undefined {
    const row = this.db.get<Row>(`SELECT ${COLUMNS} ${FROM} WHERE i.name = ? COLLATE NOCASE`, [name]);
    return row && toPublic(row);
  }

  /** The bills that belong with these networks: those of their devices; `null`, every one, a bill of no device too. */
  withBoms(networkIds: ReadonlySet<number> | null): StoredImport[] {
    return this.db
      .all<Row & { bom: Uint8Array }>(`SELECT ${COLUMNS}, i.bom ${FROM} ORDER BY i.id`)
      .filter((row) => networkIds === null || (row.network_id !== null && networkIds.has(row.network_id)))
      .map((row) => ({ ...toPublic(row), bom: JSON.parse(gunzipSync(row.bom).toString("utf8")) as ImportedBom }));
  }

  /** A bill by this name takes the place of the last one, so a pipeline can send each build's. */
  put(name: string, deviceId: number | null | undefined, bom: ImportedBom, by: string): { item: PublicImport; replaced: boolean } {
    const last = this.byName(name);
    const { total, weak, vulnerable } = countAssets(bom);
    const values = [bom.specVersion, bom.tool, bom.subject, bom.madeAt, total, weak, vulnerable, new Date().toISOString(), by, gzipSync(JSON.stringify(bom))];
    if (last) {
      this.db.run("UPDATE crypto_imports SET device_id = ?, spec_version = ?, tool = ?, subject = ?, made_at = ?, assets = ?, weak = ?, vulnerable = ?, imported_at = ?, imported_by = ?, bom = ? WHERE id = ?", [
        // Left out, the device stays what it was.
        deviceId === undefined ? (last.device?.id ?? null) : deviceId,
        ...values,
        last.id,
      ]);
    } else {
      this.db.run("INSERT INTO crypto_imports (name, device_id, spec_version, tool, subject, made_at, assets, weak, vulnerable, imported_at, imported_by, bom) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", [name, deviceId ?? null, ...values]);
    }
    return { item: this.byName(name)!, replaced: !!last };
  }

  update(id: number, value: { name: string; deviceId: number | null }): void {
    this.db.run("UPDATE crypto_imports SET name = ?, device_id = ? WHERE id = ?", [value.name, value.deviceId, id]);
  }

  delete(id: number): void {
    this.db.run("DELETE FROM crypto_imports WHERE id = ?", [id]);
  }

  count(): number {
    return this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM crypto_imports")!.n;
  }
}

function toPublic(row: Row): PublicImport {
  return {
    id: row.id,
    name: row.name,
    device: row.device_id === null ? null : { id: row.device_id, name: row.device_name ?? "", site: row.device_site ?? "", networkId: row.network_id!, networkName: row.network_name ?? "" },
    specVersion: row.spec_version,
    tool: row.tool,
    subject: row.subject,
    madeAt: row.made_at,
    assets: row.assets,
    weak: row.weak,
    vulnerable: row.vulnerable,
    importedAt: row.imported_at,
    importedBy: row.imported_by,
  };
}

/** The bom-ref of an imported bill in the joined one. */
export const importRef = (id: number) => `import/${id}`;

const plain = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "");
const slug = (name: string) => plain(name).slice(0, 80) || "unnamed";

function fingerprintOf(component: CbomComponent): string {
  const crypto = (component.cryptoProperties ?? {}) as Record<string, { fingerprint?: { content?: string } } | undefined>;
  return (crypto.certificateProperties?.fingerprint?.content ?? crypto.relatedCryptoMaterialProperties?.fingerprint?.content ?? "").toLowerCase();
}

/** The network's CBOM with the imported ones in it. The network's own components keep their refs and all they say. */
export function withImports(bom: Cbom, imports: StoredImport[], deviceOf: (id: number) => CbomComponent | undefined): Cbom {
  if (imports.length === 0) return bom;
  const components = new Map<string, CbomComponent>(bom.components.map((component) => [component["bom-ref"], component]));
  const depends = new Map<string, Set<string>>(bom.dependencies.map((item) => [item.ref, new Set(item.dependsOn)]));
  const depend = (from: string, to: string) => {
    let set = depends.get(from);
    if (!set) depends.set(from, (set = new Set()));
    if (from !== to) set.add(to);
  };
  const byName = new Map<string, string>();
  const byFingerprint = new Map<string, string>();
  const know = (component: CbomComponent) => {
    const type = component.cryptoProperties?.assetType;
    if (type === "algorithm" && !byName.has(plain(component.name))) byName.set(plain(component.name), component["bom-ref"]);
    const fingerprint = fingerprintOf(component);
    if (fingerprint) byFingerprint.set(`${String(type)} ${fingerprint}`, component["bom-ref"]);
  };
  for (const component of bom.components) know(component);
  /** The assets that only files know. */
  const imported = new Set<string>();

  for (const item of imports) {
    const root = importRef(item.id);
    components.set(root, {
      type: "application",
      "bom-ref": root,
      name: item.name,
      description: [`Imported CBOM${item.subject ? ` of ${item.subject}` : ""}`, item.tool && `made by ${item.tool}`].filter(Boolean).join(", "),
      properties: [
        { name: "nerdpoll:importedAt", value: item.importedAt },
        { name: "nerdpoll:specVersion", value: item.bom.specVersion },
      ],
    });
    if (item.device) {
      const ref = `device/${item.device.id}`;
      const device = components.get(ref) ?? deviceOf(item.device.id);
      if (device) {
        components.set(ref, device);
        depend(ref, root);
      }
    }
    // First what each of its assets is here, then the assets, whose fields name each other.
    const here = new Map<string, string>();
    for (const component of item.bom.components) {
      const own = component["bom-ref"];
      const type = String(component.cryptoProperties?.assetType);
      const fingerprint = fingerprintOf(component);
      const known = type === "algorithm" ? byName.get(plain(component.name)) : fingerprint ? byFingerprint.get(`${type} ${fingerprint}`) : undefined;
      if (known) {
        here.set(own, known);
        continue;
      }
      let ref = type === "algorithm" ? `crypto/algorithm/${slug(component.name)}` : fingerprint ? `crypto/${type === "certificate" ? "certificate" : "key"}/${fingerprint}` : `${root}/${own}`;
      if (components.has(ref)) ref = `${root}/${own}`;
      here.set(own, ref);
      const { evidence: _evidence, ...fresh } = { ...component, "bom-ref": ref };
      components.set(ref, fresh);
      imported.add(ref);
      know(fresh);
    }
    const uses = new Map(item.bom.dependencies.map((each) => [each.ref, each.dependsOn]));
    const context = `${IMPORT_CONTEXT}${item.name}`;
    for (const component of item.bom.components) {
      const ref = here.get(component["bom-ref"])!;
      const target = components.get(ref)!;
      const seen = (component.evidence?.occurrences ?? [{ location: item.subject || item.name }]).map((place) => ({ location: place.location, additionalContext: place.additionalContext ? `${context}: ${place.additionalContext}` : context }));
      components.set(ref, { ...target, ...(imported.has(ref) ? { cryptoProperties: withSuites(target, here) } : {}), evidence: { occurrences: [...(target.evidence?.occurrences ?? []), ...seen] } });
      depend(root, ref);
      // What the network showed of an asset stands: only one that files alone know takes its links from them.
      if (imported.has(ref)) for (const each of uses.get(component["bom-ref"]) ?? []) depend(ref, here.get(each)!);
    }
  }
  for (const ref of imported) components.set(ref, linked(components.get(ref)!, [...(depends.get(ref) ?? [])], (each) => components.get(each)));
  return {
    ...bom,
    components: [...components.values()],
    dependencies: [...depends].filter(([, to]) => to.size > 0).map(([ref, to]) => ({ ref, dependsOn: [...to] })),
  };
}

type Suite = { name: string; algorithms?: string[] };

/** A protocol's cipher suites with the refs their algorithms have here. Those of a file seen before have them already. */
function withSuites(component: CbomComponent, here: Map<string, string>): Record<string, unknown> {
  const crypto = component.cryptoProperties ?? {};
  const protocol = crypto.protocolProperties as { cipherSuites?: Suite[] } | undefined;
  if (!protocol?.cipherSuites) return crypto;
  return { ...crypto, protocolProperties: { ...protocol, cipherSuites: protocol.cipherSuites.map((suite) => (suite.algorithms ? { ...suite, algorithms: [...new Set(suite.algorithms.map((ref) => here.get(ref) ?? ref))] } : suite)) } };
}

/** An imported asset with what it uses in its own fields too, as CycloneDX 1.7 writes them. */
function linked(component: CbomComponent, uses: string[], find: (ref: string) => CbomComponent | undefined): CbomComponent {
  const names: Record<string, string> = { algorithm: "algorithm", certificate: "certificate", "related-crypto-material": "publicKey" };
  const relatedCryptographicAssets = uses.flatMap((ref) => {
    const type = names[String(find(ref)?.cryptoProperties?.assetType)];
    return type ? [{ type, ref }] : [];
  });
  const crypto = component.cryptoProperties ?? {};
  const field = ["certificateProperties", "relatedCryptoMaterialProperties", "protocolProperties"].find((key) => key in crypto);
  if (!field || relatedCryptographicAssets.length === 0) return component;
  return { ...component, cryptoProperties: { ...crypto, [field]: { ...(crypto[field] as object), relatedCryptographicAssets } } };
}
