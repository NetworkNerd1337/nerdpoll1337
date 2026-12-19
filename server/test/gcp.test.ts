// GCP networks: the service account key, the network form's GCP fields, the
// collector, the scan, Cloud Router BGP sessions as routing peers, and the SDK
// adapter. Google Cloud is never contacted: scans use the fake account in
// fakeGcp.ts, and the SDK adapter answers from a canned fetch that plays the
// OAuth token endpoint and the Compute Engine REST API.
import { createVerify, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { GCP_LISTS, GCP_NETWORK_LISTS, GCP_PERMISSIONS, GCP_SCOPE, type GcpList } from "../src/cloud/gcp/api.js";
import { collectGcp, gcpId } from "../src/cloud/gcp/collect.js";
import { parseGcpKey } from "../src/cloud/gcp/key.js";
import { projectErrors } from "../src/cloud/gcp/projects.js";
import { gcpSdkFactory, plainItem, retryable } from "../src/cloud/gcp/sdk.js";
import { buildNetworkJson } from "../src/consumers/networkJson.js";
import { Database } from "../src/db/database.js";
import { MIGRATIONS } from "../src/db/migrations.js";
import { gcpErrorText } from "../src/discovery/service.js";
import { fakeAwsFactory, LAB_AWS_ACCESS_KEY_ID, LAB_AWS_SECRET, labAwsAccount } from "./fakeAws.js";
import {
  fakeGcpFactory,
  gcpKeyFile,
  googleError,
  LAB_GCP_EMAIL,
  LAB_GCP_IDS,
  LAB_GCP_LOCKED_PROJECT,
  LAB_GCP_PAIRING_KEY,
  LAB_GCP_PARTNER_PROJECT,
  LAB_GCP_PROJECT,
  LAB_GCP_PSK,
  LAB_GCP_PSK_HASH,
  labGcpAccount,
  labGcpProject,
  placeholderKeyPair,
  type FakeGcpAccount,
} from "./fakeGcp.js";
import { adminAgent, makeTestApp, userAgent, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

const P = LAB_GCP_PROJECT;
const ID = LAB_GCP_IDS;
const KEY = placeholderKeyPair();
const OTHER_KEY = placeholderKeyPair();
/** The private key's base64 body: it must never appear anywhere NerdPoll writes or returns. */
const keyBody = (pem: string) => pem.split("\n").filter((line) => line && !line.startsWith("-----"))[1] ?? "";
const SECRETS = [LAB_GCP_PSK, LAB_GCP_PSK_HASH, LAB_GCP_PAIRING_KEY, keyBody(KEY.privateKey)];

function account(): FakeGcpAccount {
  return { ...labGcpAccount(), publicKey: KEY.publicKey };
}

async function setup(accounts: FakeGcpAccount[] = [account()]) {
  const calls: string[] = [];
  test = await makeTestApp({ gcpApi: fakeGcpFactory(accounts, calls), awsApi: fakeAwsFactory([labAwsAccount()]) });
  const admin = await adminAgent(test);
  const created = await admin.post("/api/credentials").send({ kind: "gcp", name: "Lab GCP", secrets: { secret: gcpKeyFile(KEY.privateKey) } });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return { admin, calls, gcpId: created.body.credential.id as number };
}

type Admin = Awaited<ReturnType<typeof setup>>["admin"];

async function scanGcp(admin: Admin, credentialId: number, body: Record<string, unknown> = {}) {
  const created = await admin.post("/api/networks").send({ name: "GCP", kind: "gcp", cloudCredentialId: credentialId, cloudScope: `${P}\n${LAB_GCP_LOCKED_PROJECT}`, ...body });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const networkId = created.body.network.id as number;
  return { networkId, ...(await rescan(admin, networkId)) };
}

async function rescan(admin: Admin, networkId: number) {
  const started = await admin.post(`/api/networks/${networkId}/scan`).send();
  expect(started.status).toBe(202);
  await test!.ctx.discovery.idle();
  const run = await admin.get(`/api/scans/${started.body.run.id}`);
  return { run: run.body.run, log: run.body.log as string };
}

async function deviceByName(admin: Admin, name: string) {
  const list = await admin.get(`/api/devices?search=${encodeURIComponent(name)}&pageSize=200`);
  const item = list.body.items.find((device: { name: string }) => device.name === name);
  expect(item, `device ${name}`).toBeTruthy();
  return (await admin.get(`/api/devices/${item.id}`)).body;
}

type LinkEntry = { kind: string; localInterface: string; remoteName: string; remoteInterface: string; label: string; remoteDeviceId: number | null };
const linkLines = (links: LinkEntry[]) => links.map((entry) => `${entry.kind} ${entry.localInterface} -> ${entry.remoteName} ${entry.remoteInterface}${entry.label ? ` (${entry.label})` : ""}`);

function dumpDatabase(): string {
  const db = test!.ctx.db;
  const tables = db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'");
  return tables.map((table) => JSON.stringify(db.all(`SELECT * FROM "${table.name}"`))).join("\n");
}

/** The lab project as the collector receives it: plain items, and each router's status by its ID. */
function labData() {
  const project = labGcpProject();
  if ("error" in project) throw new Error("the lab project has no data");
  const items = Object.fromEntries(Object.entries(project.lists).map(([list, values]) => [list, (values ?? []).map(plainItem)])) as Partial<Record<GcpList, Record<string, unknown>[]>>;
  const routerStatus = new Map(Object.entries(project.routerStatus ?? {}).map(([key, value]) => [`projects/${P}/regions/${key.replace("/", "/routers/")}`, plainItem(value)]));
  return { project: P, items, routerStatus };
}

describe("migration 5", () => {
  it("lets cloud routers keep routing peers and keeps every peer already stored", () => {
    const dir = mkdtempSync(join(tmpdir(), "nerdpoll-migrate-"));
    try {
      const file = join(dir, "nerdpoll.db");
      const old = new DatabaseSync(file);
      old.exec("CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
      for (const migration of MIGRATIONS.filter((item) => item.id <= 4)) {
        old.exec(migration.sql);
        old.prepare("INSERT INTO schema_migrations VALUES (?, ?, ?)").run(migration.id, migration.name, "2026-01-01T00:00:00.000Z");
      }
      old.prepare("INSERT INTO devices (management_ip, first_seen_at, last_seen_at, last_polled_at) VALUES ('192.0.2.1', 'now', 'now', 'now')").run();
      old.prepare("INSERT INTO routing_peers (device_id, protocol, source, remote_address, remote_as, state, up) VALUES (1, 'bgp', 'snmp', '192.0.2.2', 65001, 'established', 1)").run();
      expect(() => old.prepare("INSERT INTO routing_peers (device_id, protocol, source) VALUES (1, 'bgp', 'gcp')").run()).toThrow(/CHECK constraint/);
      old.close();
      const db = new Database(file);
      expect(db.all("SELECT device_id, protocol, source, remote_address, remote_as, state, up FROM routing_peers")).toEqual([
        { device_id: 1, protocol: "bgp", source: "snmp", remote_address: "192.0.2.2", remote_as: 65001, state: "established", up: 1 },
      ]);
      db.run("INSERT INTO routing_peers (device_id, protocol, source) VALUES (1, 'bgp', 'gcp')");
      expect(() => db.run("INSERT INTO routing_peers (device_id, protocol, source) VALUES (1, 'bgp', 'other')")).toThrow(/CHECK constraint/);
      expect(db.all("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'routing_peers_device'")).toHaveLength(1);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("GCP credentials", () => {
  it("keep only the key file's email, project, and private key, return the email and project but never the key, and test by listing networks", async () => {
    const { admin, gcpId: id, calls } = await setup();
    const got = await admin.get(`/api/credentials/${id}`);
    expect(got.body.credential).toMatchObject({ kind: "gcp", username: LAB_GCP_EMAIL, projectId: P, tenantId: "", has: { secret: true } });
    const stored = test!.ctx.db.get<{ username: string; cloud_tenant: string; secret_enc: string }>("SELECT username, cloud_tenant, secret_enc FROM credentials WHERE id = ?", [id]);
    expect(stored).toMatchObject({ username: LAB_GCP_EMAIL, cloud_tenant: P });
    const dump = dumpDatabase();
    for (const value of [keyBody(KEY.privateKey), "private_key_id", "oauth2.googleapis.com", "100000000000000000001"]) expect(dump).not.toContain(value);
    expect(JSON.stringify(got.body)).not.toContain(keyBody(KEY.privateKey));
    expect(test!.ctx.credentials.resolve(id)).toMatchObject({ kind: "gcp", clientEmail: LAB_GCP_EMAIL, projectId: P, privateKey: KEY.privateKey });

    const tested = await admin.post(`/api/credentials/${id}/test`).send({});
    expect(tested.body).toEqual({
      ok: true,
      message: `Signed in to GCP as ${LAB_GCP_EMAIL}. Project ${P} has 2 VPC networks.`,
      details: { project: P, "service account": LAB_GCP_EMAIL },
    });
    expect(calls).toEqual(["signIn", `${P}:networks`]);

    // Saving without a key keeps the stored one; a key for another service account replaces both.
    const renamed = await admin.put(`/api/credentials/${id}`).send({ kind: "gcp", name: "Lab GCP renamed", secrets: {} });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect(renamed.body.credential).toMatchObject({ name: "Lab GCP renamed", username: LAB_GCP_EMAIL, projectId: P });
    const wrong = await admin.put(`/api/credentials/${id}`).send({ kind: "gcp", name: "Lab GCP", secrets: { secret: gcpKeyFile(OTHER_KEY.privateKey) } });
    expect(wrong.status).toBe(200);
    const failed = await admin.post(`/api/credentials/${id}/test`).send({});
    expect(failed.body).toEqual({ ok: false, message: "GCP sign-in failed: invalid_grant: Invalid JWT Signature." });
    const cleared = await admin.put(`/api/credentials/${id}`).send({ kind: "gcp", name: "Lab GCP", secrets: { secret: null } });
    expect(cleared.body.error).toBe("secrets.secret: Paste the service account's JSON key file.");
  });

  it("refuse what is not a service account key", async () => {
    const { admin } = await setup();
    const post = (secret: unknown) => admin.post("/api/credentials").send({ kind: "gcp", name: "Bad", secrets: { secret } });
    expect((await post("not json")).body.error).toBe("secrets.secret: Paste the service account's JSON key file. This is not JSON.");
    expect((await post(gcpKeyFile(KEY.privateKey, { type: "authorized_user" }))).body.error).toBe('secrets.secret: This is not a service account key: its "type" must be "service_account".');
    expect((await post(gcpKeyFile(KEY.privateKey, { type: "external_account" }))).body.error).toMatch(/must be "service_account"/);
    expect((await post(gcpKeyFile(KEY.privateKey, { client_email: "someone@example.com" }))).body.error).toBe(`secrets.secret: The key file's "client_email" is not a service account email.`);
    expect((await post(gcpKeyFile(KEY.privateKey, { project_id: "Bad Project" }))).body.error).toBe(`secrets.secret: The key file's "project_id" is not a project ID.`);
    expect((await post(gcpKeyFile("", { private_key: undefined }))).body.error).toBe(`secrets.secret: The key file has no "private_key".`);
    expect((await post(gcpKeyFile("-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n"))).body.error).toMatch(/^secrets\.secret: The key file's "private_key" cannot be read\.$/);
    expect((await post({})).status).toBe(400);
    expect((await admin.post("/api/credentials").send({ kind: "gcp", name: "Missing" })).body.error).toBe("secrets.secret: Paste the service account's JSON key file.");
    // A key file's own token_uri is never used: NerdPoll signs in only at oauth2.googleapis.com.
    expect(parseGcpKey(gcpKeyFile(KEY.privateKey, { token_uri: "https://token.example.com/token" }))).toEqual({ clientEmail: LAB_GCP_EMAIL, projectId: P, privateKey: KEY.privateKey });
    const ec = parseGcpKey(gcpKeyFile(placeholderEcKey()));
    expect(ec).toEqual({ error: `The key file's "private_key" is not an RSA key.` });
  });
});

/** An EC key, which a service account never has. Made at run time, like every key in these tests. */
function placeholderEcKey(): string {
  return generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
}

describe("GCP networks", () => {
  it("need a GCP credential and at least one project ID", async () => {
    const { admin, gcpId: id } = await setup();
    const aws = await admin.post("/api/credentials").send({ kind: "aws", name: "Lab AWS", username: LAB_AWS_ACCESS_KEY_ID, secrets: { secret: LAB_AWS_SECRET } });
    const post = (body: Record<string, unknown>) => admin.post("/api/networks").send({ name: "GCP", kind: "gcp", cloudCredentialId: id, cloudScope: P, ...body });
    expect((await post({ cloudCredentialId: aws.body.credential.id })).body.error).toBe("cloudCredentialId: Choose a GCP credential.");
    expect((await post({ cloudScope: "" })).body.error).toBe("cloudScope: Enter at least one project ID, such as example-project.");
    expect((await post({ cloudScope: `${P}\nprod` })).body.error).toBe('cloudScope: "prod" is not a project ID, which is 6 to 30 lowercase letters, digits, and hyphens, such as example-project.');
    const created = await post({ cloudScope: `${P.toUpperCase()}\n${P}\n\n${LAB_GCP_LOCKED_PROJECT}` });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.network).toMatchObject({ kind: "gcp", cloudScope: `${P}\n${LAB_GCP_LOCKED_PROJECT}`, targets: "", includeInstances: false });
    expect((await admin.post("/api/networks").send({ name: "AWS", kind: "aws", cloudCredentialId: id, cloudScope: "us-east-1" })).body.error).toBe("cloudCredentialId: Choose an AWS credential.");
    expect(projectErrors(["example-project", "example.com:example-project", "1project", "ab"])).toEqual([
      '"1project" is not a project ID, which is 6 to 30 lowercase letters, digits, and hyphens, such as example-project.',
      '"ab" is not a project ID, which is 6 to 30 lowercase letters, digits, and hyphens, such as example-project.',
    ]);
  });
});

describe("GCP scans", () => {
  it("map VPC networks, subnets, peerings, the Cloud Router and its BGP sessions, VPN tunnels, the VLAN attachment, and forwarding rules", async () => {
    const { admin, gcpId: id, calls } = await setup();
    const { run, log, networkId } = await scanGcp(admin, id);
    expect(run.status, log).toBe("completed");
    expect(log).toContain(`Signing in to GCP as ${LAB_GCP_EMAIL} with Lab GCP.`);
    expect(log).toContain(`${P}: 8 resources (2 VPC networks, 3 subnets, 1 Cloud Router, 2 VPN gateways, 3 VPN tunnels, 1 VLAN attachment, 2 forwarding rules).`);
    expect(log).toContain(`${LAB_GCP_LOCKED_PROJECT}: could not be read: PERMISSION_DENIED: Required 'compute.networks.list' permission for 'projects/${LAB_GCP_LOCKED_PROJECT}'. NerdPoll keeps what it found there before.`);
    expect(log).toContain("Done: 1 project of 2 read, 8 resources, 8 new.");
    expect(run).toMatchObject({ networkKind: "gcp", hostsTotal: 2, hostsDone: 2, devicesFound: 8, devicesNew: 8 });
    expect(calls.filter((call) => call.startsWith(`${P}:`))).toEqual([...GCP_NETWORK_LISTS.map((list) => `${P}:${list}`), `${P}:routerStatus us-central1/cr-central`]);

    const list = await admin.get(`/api/devices?networkId=${networkId}&pageSize=200`);
    expect(list.body.items.map((item: { name: string }) => item.name).sort()).toEqual(["app-int-lb", "classic-vpn-east", "cr-central", "ha-vpn-central", "ic-vlan-100", "prod-network", "shared-network", "web-lb"]);

    const prod = await deviceByName(admin, "prod-network");
    expect(prod.device).toMatchObject({
      vendor: "Google Cloud",
      platform: "GCP VPC router",
      model: "VPC network",
      role: "router",
      site: "global",
      polledVia: "gcp",
      managementIp: "",
      cloudResourceId: ID.prodVpc,
      cloudAccount: P,
      cloudRegion: "global",
    });
    expect(prod.cloud.facts).toMatchObject({ "Routing mode": "Global", MTU: "1460", "Subnet mode": "Custom" });
    expect(prod.interfaces.find((item: { name: string }) => item.name === "us-central1/app")).toMatchObject({
      alias: "198.51.100.32/28, pods 198.51.100.112/28",
      ipv4: [{ address: "198.51.100.33", prefix: 28 }],
      ipv6: [{ address: "2001:db8:c::", prefix: 64 }],
      vrf: "prod-network",
    });
    expect(linkLines(prod.links)).toEqual(
      expect.arrayContaining([
        "cloud peering shared-network -> shared-network peering prod-network (VPC peering)",
        `cloud peering partner-network -> partner-network (${LAB_GCP_PARTNER_PROJECT}) peering prod-network (VPC peering)`,
        "cloud cr-central -> cr-central prod-network (Cloud Router)",
        "cloud ha-vpn-central -> ha-vpn-central prod-network (VPN gateway)",
        "cloud classic-vpn-east -> classic-vpn-east prod-network (VPN gateway)",
        "cloud us-central1/app -> app-int-lb us-central1/app",
      ]),
    );
    // An inactive peering is not a link, and the two sides of a peering are one link.
    expect(linkLines(prod.links).filter((line) => line.includes("old-network"))).toEqual([]);
    expect(linkLines(prod.links).filter((line) => line.includes("-> shared-network peering"))).toHaveLength(1);

    const router = await deviceByName(admin, "cr-central");
    expect(router.device).toMatchObject({ platform: "GCP Cloud Router", role: "router", site: "us-central1" });
    expect(router.cloud.facts).toMatchObject({ "BGP AS": "64512", Network: "prod-network", "Cloud NAT": "central-nat", "BGP sessions": "3" });
    expect(router.cloud.routes).toEqual([
      { table: "Best routes", destination: "192.0.2.0/24", target: "169.254.10.2", state: "ACTIVE" },
      { table: "Best routes", destination: "198.51.100.0/28", target: "169.254.20.2", state: "ACTIVE" },
    ]);
    expect(router.interfaces.find((item: { name: string }) => item.name === "if-tunnel-1")).toMatchObject({ alias: "tunnel tunnel-1", ipv4: [{ address: "169.254.11.1", prefix: 30 }], operStatus: "down" });
    expect(router.routingPeers).toEqual([
      { protocol: "bgp", source: "gcp", localInterface: "if-tunnel-0", localAddress: "169.254.10.1", remoteAddress: "169.254.10.2", remoteId: "", localId: "", remoteAs: 65010, state: "Established", up: true, vrf: "", knownDeviceId: null },
      { protocol: "bgp", source: "gcp", localInterface: "if-tunnel-1", localAddress: "169.254.11.1", remoteAddress: "169.254.11.2", remoteId: "", localId: "", remoteAs: 65010, state: "Active", up: false, vrf: "", knownDeviceId: null },
      { protocol: "bgp", source: "gcp", localInterface: "if-ic-100", localAddress: "169.254.20.1", remoteAddress: "169.254.20.2", remoteId: "", localId: "", remoteAs: 65020, state: "Established", up: true, vrf: "", knownDeviceId: null },
    ]);
    expect(linkLines(router.links)).toEqual(
      expect.arrayContaining(["cloud if-tunnel-0 -> ha-vpn-central tunnel-0 (BGP over IPsec)", "cloud if-ic-100 -> ic-vlan-100 Cloud Router cr-central (VLAN 100)"]),
    );
    // A Cloud Router's BGP peer is drawn by its tunnel or attachment, not as a device of its own.
    expect(linkLines(router.links).filter((line) => line.includes("169.254."))).toEqual([]);

    const vpn = await deviceByName(admin, "ha-vpn-central");
    expect(vpn.device).toMatchObject({ platform: "GCP HA VPN gateway", model: "HA VPN", role: "gateway", managementIp: "203.0.113.20" });
    expect(vpn.interfaces.find((item: { name: string }) => item.name === "interface 1")).toMatchObject({ ipv4: [{ address: "203.0.113.21", prefix: 32 }] });
    expect(vpn.interfaces.find((item: { name: string }) => item.name === "tunnel-0")).toMatchObject({ alias: "IPsec, interface 0, peer 203.0.113.46, IKEv2, Tunnel is up and running.", operStatus: "up" });
    expect(vpn.interfaces.find((item: { name: string }) => item.name === "tunnel-1")).toMatchObject({ operStatus: "down" });
    expect(linkLines(vpn.links)).toEqual(expect.arrayContaining(["cloud tunnel-0 -> branch-peer interface 0 (IPsec tunnel)", "cloud tunnel-1 -> branch-peer interface 1 (IPsec tunnel)"]));

    const classic = await deviceByName(admin, "classic-vpn-east");
    expect(classic.device).toMatchObject({ platform: "GCP Classic VPN gateway", managementIp: "203.0.113.30" });
    expect(linkLines(classic.links)).toContain("cloud classic-tunnel -> 203.0.113.50 IPsec (IPsec tunnel)");

    const attachment = await deviceByName(admin, "ic-vlan-100");
    expect(attachment.device).toMatchObject({ platform: "GCP VLAN attachment", model: "Partner Interconnect", role: "gateway" });
    expect(attachment.cloud.facts).toMatchObject({ Type: "PARTNER", VLAN: "100", Bandwidth: "1G", Partner: "Example Partner", "Operational status": "ACTIVE" });
    expect(linkLines(attachment.links)).toContain("cloud VLAN 100 -> 169.254.20.2 VLAN 100 (Interconnect VLAN 100)");

    const ilb = await deviceByName(admin, "app-int-lb");
    expect(ilb.device).toMatchObject({ platform: "GCP forwarding rule", model: "internal TCP", role: "load balancer", managementIp: "198.51.100.40" });
    expect(ilb.cloud.facts).toMatchObject({ Scheme: "INTERNAL", Protocol: "TCP", Ports: "80,443", Target: "app-backend" });
    expect(ilb.interfaces[0]).toMatchObject({ name: "us-central1/app", ipv4: [{ address: "198.51.100.40", prefix: 28 }], vrf: "prod-network" });
    const web = await deviceByName(admin, "web-lb");
    expect(web.interfaces).toEqual([expect.objectContaining({ name: "public", ipv4: [{ address: "203.0.113.31", prefix: 32 }] })]);

    const json = buildNetworkJson(test!.ctx.devices.forNetwork(networkId));
    // The external VPN gateway is one far end for both tunnels, at the address of the first.
    expect(json.devices.filter((device) => device.name === "branch-peer")).toEqual([{ name: "branch-peer", platform: "External VPN gateway, two ips redundancy", role: "router", managementIp: "203.0.113.46" }]);
    expect(json.devices).toContainEqual({ name: "169.254.20.2", platform: "BGP peer, AS 65020", role: "router", managementIp: "169.254.20.2" });
    expect(json.devices.find((device) => device.name === "prod-network")).toEqual({ name: "prod-network", platform: "GCP VPC router", model: "VPC network", role: "router", site: "global" });
    expect(json.links).toContainEqual({ a: { device: "ha-vpn-central", interface: "tunnel-0" }, b: { device: "branch-peer", interface: "interface 0" }, label: "IPsec tunnel" });
  });

  it("add VM instances only when the network includes them, and remove what is gone", async () => {
    const { admin, gcpId: id, calls } = await setup();
    const { networkId, run } = await scanGcp(admin, id, { cloudScope: P, includeInstances: true });
    expect(run.devicesFound).toBe(10);
    expect(calls).toContain(`${P}:instances`);
    const vm = await deviceByName(admin, "app-gce-1");
    expect(vm.device).toMatchObject({ platform: "GCP VM instance", model: "e2-medium", role: "server", site: "us-central1-a", managementIp: "198.51.100.34" });
    expect(vm.interfaces[0]).toMatchObject({ name: "nic0", ipv4: [{ address: "198.51.100.34", prefix: 28 }, { address: "203.0.113.32", prefix: 32 }], operStatus: "up" });
    expect(linkLines(vm.links)).toContain("cloud nic0 -> prod-network us-central1/app");
    expect((await deviceByName(admin, "app-gce-2")).interfaces[0]).toMatchObject({ operStatus: "down" });

    const put = await admin.put(`/api/networks/${networkId}`).send({ name: "GCP", kind: "gcp", cloudCredentialId: id, cloudScope: P, includeInstances: false });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const again = await rescan(admin, networkId);
    expect(again.log).toContain("2 resources no longer in GCP were removed.");
    expect(calls.filter((call) => call === `${P}:instances`)).toHaveLength(1);
    expect((await admin.get(`/api/devices?networkId=${networkId}&pageSize=200`)).body.total).toBe(8);
  });

  it("keep a project's devices when it cannot be read, and fail when none can be read or the key is refused", async () => {
    const fake = account();
    const { admin, gcpId: id } = await setup([fake]);
    const { networkId, run } = await scanGcp(admin, id);
    expect(run.status).toBe("completed");

    fake.projects[0] = { id: P, error: { code: 8, message: "Quota exceeded for quota metric 'Read requests' and limit 'Read requests per minute' of service 'compute.googleapis.com'" } };
    const failed = await rescan(admin, networkId);
    expect(failed.run.status).toBe("failed");
    expect(failed.run.error).toBe("Error: No project could be read. See the log for each project's error.");
    expect(failed.log).toContain(`${P}: could not be read: RESOURCE_EXHAUSTED: Quota exceeded for quota metric 'Read requests'`);
    expect((await admin.get(`/api/devices?networkId=${networkId}`)).body.total).toBe(8);

    fake.publicKey = OTHER_KEY.publicKey;
    const denied = await rescan(admin, networkId);
    expect(denied.run.status).toBe("failed");
    expect(denied.run.error).toBe("Error: GCP sign-in failed: invalid_grant: Invalid JWT Signature.");
  });

  it("join two projects' VPC networks with one peering link when both are read", async () => {
    const fake = account();
    const partnerVpc = `https://www.googleapis.com/compute/v1/${ID.partnerVpc}`;
    fake.projects.push({
      id: LAB_GCP_PARTNER_PROJECT,
      lists: {
        networks: [
          { name: "partner-network", selfLink: partnerVpc, routingConfig: { routingMode: "REGIONAL" }, peerings: [{ name: "partner-to-prod", network: `https://www.googleapis.com/compute/v1/${ID.prodVpc}`, state: "ACTIVE" }] },
        ],
      },
    });
    const { admin, gcpId: id } = await setup([fake]);
    const { run } = await scanGcp(admin, id, { cloudScope: `${P}\n${LAB_GCP_PARTNER_PROJECT}` });
    expect(run.devicesFound).toBe(9);
    const prod = await deviceByName(admin, "prod-network");
    const peerings = (prod.links as LinkEntry[]).filter((entry) => entry.label === "VPC peering" && entry.remoteName.startsWith("partner-network"));
    expect(peerings).toHaveLength(1);
    expect(peerings[0]!.remoteDeviceId).not.toBeNull();
  });

  it("never store, return, or log a tunnel's shared secret, a pairing key, or the private key", async () => {
    const { admin, gcpId: id } = await setup();
    const { networkId, log } = await scanGcp(admin, id, { includeInstances: true });
    const dump = dumpDatabase();
    for (const secret of SECRETS) {
      expect(log).not.toContain(secret);
      expect(dump).not.toContain(secret);
    }
    for (const name of ["ha-vpn-central", "classic-vpn-east", "ic-vlan-100", "cr-central"]) {
      const body = JSON.stringify(await deviceByName(admin, name));
      for (const secret of SECRETS) expect(body).not.toContain(secret);
    }
    const json = JSON.stringify(buildNetworkJson(test!.ctx.devices.forNetwork(networkId)));
    for (const secret of SECRETS) expect(json).not.toContain(secret);
  });

  it("are readable by viewers and started only by admins unless Settings allows it", async () => {
    const { admin, gcpId: id } = await setup();
    const { networkId } = await scanGcp(admin, id);
    const viewer = await userAgent(test!, admin);
    const router = (await viewer.agent.get(`/api/devices?search=cr-central`)).body.items[0];
    expect((await viewer.agent.get(`/api/devices/${router.id}`)).body.routingPeers).toHaveLength(3);
    expect((await viewer.agent.post(`/api/networks/${networkId}/scan`).send()).status).toBe(403);
    expect((await viewer.agent.get("/api/credentials")).body.items[0]).not.toHaveProperty("projectId");
  });
});

describe("the GCP collector", () => {
  it("names resources by their self link from projects/ on, whichever host spelled it", () => {
    expect(gcpId("https://www.googleapis.com/compute/v1/projects/p-000001/global/networks/n")).toBe("projects/p-000001/global/networks/n");
    expect(gcpId("https://compute.googleapis.com/compute/v1/projects/p-000001/regions/r/routers/x")).toBe("projects/p-000001/regions/r/routers/x");
    expect(gcpId("projects/p-000001/global/networks/n/")).toBe("projects/p-000001/global/networks/n");
    expect(gcpId(undefined)).toBe("");
  });

  it("skips VM instances unless asked, and keeps no key material", () => {
    const data = labData();
    const without = collectGcp([data], { includeInstances: false });
    expect(without.resources.map((resource) => resource.name)).not.toContain("app-gce-1");
    const all = collectGcp([data], { includeInstances: true });
    expect(all.resources.map((resource) => resource.name)).toContain("app-gce-1");
    expect(all.summaries.get(P)).toMatchObject({ "VM instance": 2, "VPN tunnel": 3 });
    const text = JSON.stringify(all);
    for (const secret of [LAB_GCP_PSK, LAB_GCP_PSK_HASH, LAB_GCP_PAIRING_KEY]) expect(text).not.toContain(secret);
  });

  it("reads a Cloud Router whose status is missing as sessions in an unknown state", () => {
    const data = { ...labData(), routerStatus: new Map() };
    const router = collectGcp([data], { includeInstances: false }).resources.find((resource) => resource.name === "cr-central");
    expect(router?.routingPeers?.map((peer) => [peer.state, peer.up])).toEqual([
      ["", false],
      ["", false],
      ["", false],
    ]);
    expect(router?.interfaces.find((port) => port.name === "if-tunnel-0")?.operStatus).toBe("");
  });

  it("gives GCP errors as one line with the status name", () => {
    expect(gcpErrorText(googleError(7, "Required 'compute.routers.get' permission for 'projects/p-000001/regions/r/routers/x'"))).toBe(
      "PERMISSION_DENIED: Required 'compute.routers.get' permission for 'projects/p-000001/regions/r/routers/x'.",
    );
    expect(gcpErrorText(Object.assign(new Error("invalid_grant: Invalid JWT Signature."), { name: "GaxiosError" }))).toBe("invalid_grant: Invalid JWT Signature.");
    expect(retryable(googleError(8, "Rate Limit Exceeded"))).toBe(true);
    expect(retryable(googleError(14, "unavailable"))).toBe(true);
    expect(retryable(googleError(7, "denied"))).toBe(false);
  });
});

// --- the SDK adapter, against a canned token endpoint and Compute Engine API -----

type Sent = { method: string; url: URL; body: string; authorization: string };

/**
 * A fetch that answers like oauth2.googleapis.com and compute.googleapis.com.
 * Lists answer from `lists`: a plain list in two pages, an aggregated list by
 * region with one empty region. The first networks request is throttled.
 */
function cannedGcp(lists: Partial<Record<GcpList, Record<string, unknown>[]>>) {
  const sent: Sent[] = [];
  let throttled = false;
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetchImplementation = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const headers = new Headers(init.headers);
    sent.push({ method: init.method ?? "GET", url, body: typeof init.body === "string" ? init.body : String(init.body ?? ""), authorization: headers.get("authorization") ?? "" });
    if (url.host === "oauth2.googleapis.com") return json(200, { access_token: "placeholder-access-token", expires_in: 3599, token_type: "Bearer" });
    const path = url.pathname.replace(`/compute/v1/projects/${P}/`, "");
    if (path === "regions/us-central1/routers/cr-central/getRouterStatus") return json(200, { kind: "compute#routerStatusResponse", result: { network: "n", bgpPeerStatus: [{ name: "peer-tunnel-0", status: "UP", state: "Established" }] } });
    for (const [list, info] of Object.entries(GCP_LISTS) as [GcpList, (typeof GCP_LISTS)[GcpList]][]) {
      const items = lists[list] ?? [];
      if (info.aggregated && path === `aggregated/${list}`) {
        return json(200, { kind: "compute#aggregatedList", items: { "regions/us-central1": { [list]: items }, "regions/europe-west1": { warning: { code: "NO_RESULTS_ON_PAGE", message: "There are no results for scope 'regions/europe-west1' on this page." } } } });
      }
      if (!info.aggregated && path === `global/${list}`) {
        if (list === "networks" && !throttled) {
          throttled = true;
          return json(429, { error: { code: 429, message: "Rate Limit Exceeded", errors: [{ reason: "rateLimitExceeded" }] } });
        }
        const second = url.searchParams.get("pageToken") === "page-2";
        const half = Math.ceil(items.length / 2);
        return json(200, { items: second ? items.slice(half) : items.slice(0, half), ...(second || items.length < 2 ? {} : { nextPageToken: "page-2" }) });
      }
    }
    return json(404, { error: { code: 404, message: "Not found." } });
  };
  return { fetchImplementation, sent };
}

describe("the GCP SDK adapter", () => {
  it("signs one JWT for compute.readonly, retries when throttled, reads every page and region, and drops key material", async () => {
    const data = labData();
    const { fetchImplementation, sent } = cannedGcp(data.items);
    const api = gcpSdkFactory({ fetchImplementation, retryDelayMs: 1 })({ clientEmail: LAB_GCP_EMAIL, privateKey: KEY.privateKey, projectId: P });
    await api.signIn();
    const networks = await api.list(P, "networks");
    expect(networks.map((item) => item.name)).toEqual(["prod-network", "shared-network"]);
    const tunnels = await api.list(P, "vpnTunnels");
    expect(tunnels.map((item) => item.name)).toEqual(["tunnel-0", "tunnel-1", "classic-tunnel"]);
    expect(JSON.stringify(tunnels)).not.toContain(LAB_GCP_PSK);
    expect(JSON.stringify(tunnels)).not.toMatch(/sharedSecret|"_/);
    expect(tunnels[0]).toMatchObject({ peerIp: "203.0.113.46", status: "ESTABLISHED", vpnGatewayInterface: 0 });
    const attachments = await api.list(P, "interconnectAttachments");
    expect(attachments[0]).not.toHaveProperty("pairingKey");
    expect(await api.routerStatus(P, "us-central1", "cr-central")).toMatchObject({ network: "n", bgpPeerStatus: [{ name: "peer-tunnel-0", status: "UP", state: "Established" }] });
    for (const list of Object.keys(GCP_LISTS) as GcpList[]) await api.list(P, list);
    api.close();

    const token = sent.filter((item) => item.url.host === "oauth2.googleapis.com");
    expect(token).toHaveLength(1);
    expect(token[0]).toMatchObject({ method: "POST" });
    expect(token[0]!.url.pathname).toBe("/token");
    const form = new URLSearchParams(token[0]!.body);
    expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    const [header, payload, signature] = (form.get("assertion") ?? "").split(".");
    expect(JSON.parse(Buffer.from(header!, "base64url").toString())).toMatchObject({ alg: "RS256" });
    expect(JSON.parse(Buffer.from(payload!, "base64url").toString())).toMatchObject({ iss: LAB_GCP_EMAIL, scope: GCP_SCOPE, aud: "https://oauth2.googleapis.com/token" });
    expect(createVerify("RSA-SHA256").update(`${header}.${payload}`).verify(KEY.publicKey, Buffer.from(signature!, "base64url"))).toBe(true);

    const reads = sent.filter((item) => item.url.host !== "oauth2.googleapis.com");
    for (const item of reads) {
      expect(item.url.host).toBe("compute.googleapis.com");
      expect(item.method).toBe("GET");
      expect(item.authorization).toBe("Bearer placeholder-access-token");
    }
    // The throttled request, its retry, then the second page.
    expect(reads.slice(0, 3).map((item) => `${item.url.pathname}?${item.url.searchParams.get("pageToken") ?? ""}`)).toEqual([
      `/compute/v1/projects/${P}/global/networks?`,
      `/compute/v1/projects/${P}/global/networks?`,
      `/compute/v1/projects/${P}/global/networks?page-2`,
    ]);
    // Only the paths GCP_LISTS names, and Cloud Router status.
    const paths = new Set(reads.map((item) => item.url.pathname.replace(`/compute/v1/projects/${P}/`, "")));
    expect([...paths].sort()).toEqual(
      [...(Object.entries(GCP_LISTS) as [GcpList, { aggregated: boolean }][]).map(([list, info]) => (info.aggregated ? `aggregated/${list}` : `global/${list}`)), "regions/us-central1/routers/cr-central/getRouterStatus"].sort(),
    );
  });

  it("gives up after its retries, and fails sign-in when the token endpoint refuses the key", async () => {
    const refused = async (input: string | URL | Request) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.host === "oauth2.googleapis.com") return new Response(JSON.stringify({ error: "invalid_grant", error_description: "Invalid JWT Signature." }), { status: 400, headers: { "content-type": "application/json" } });
      return new Response("{}", { status: 500 });
    };
    const api = gcpSdkFactory({ fetchImplementation: refused, retryDelayMs: 1 })({ clientEmail: LAB_GCP_EMAIL, privateKey: KEY.privateKey, projectId: P });
    const error = await api.signIn().then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(gcpErrorText(error)).toMatch(/invalid_grant/);
    expect(gcpErrorText(error)).not.toContain(keyBody(KEY.privateKey));
    api.close();

    let calls = 0;
    const throttled = async (input: string | URL | Request) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.host === "oauth2.googleapis.com") return new Response(JSON.stringify({ access_token: "placeholder-access-token", expires_in: 3599, token_type: "Bearer" }), { status: 200, headers: { "content-type": "application/json" } });
      calls += 1;
      return new Response(JSON.stringify({ error: { code: 429, message: "Rate Limit Exceeded" } }), { status: 429, headers: { "content-type": "application/json" } });
    };
    const busy = gcpSdkFactory({ fetchImplementation: throttled, retryDelayMs: 1 })({ clientEmail: LAB_GCP_EMAIL, privateKey: KEY.privateKey, projectId: P });
    await expect(busy.list(P, "networks")).rejects.toMatchObject({ code: 8 });
    expect(calls).toBe(4);
    busy.close();
  });

  it("asks only for the permissions docs/cloud.md's custom role lists", () => {
    const doc = readFileSync(new URL("../../docs/cloud.md", import.meta.url), "utf8");
    const block = /<!-- gcp-permissions:start -->([\s\S]*?)<!-- gcp-permissions:end -->/.exec(doc)?.[1] ?? "";
    const listed = [...block.matchAll(/^\s*- (compute\.[a-zA-Z]+\.[a-zA-Z]+)\s*$/gm)].map((match) => match[1]);
    expect(listed).toEqual(GCP_PERMISSIONS);
  });
});
