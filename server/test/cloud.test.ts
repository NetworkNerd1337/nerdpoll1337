// Cloud networks: the AWS credential, the network form's cloud fields, the
// collector, the scan, the store, and the SDK adapter. AWS is never contacted:
// scans use the fake account in fakeAws.ts, and the SDK adapter answers from a
// request handler with canned AWS responses.
import { readFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { AWS_ACTIONS } from "../src/cloud/aws/api.js";
import { collectAwsRegion } from "../src/cloud/aws/collect.js";
import { regionErrors } from "../src/cloud/aws/regions.js";
import { awsSdkFactory, safeVirtualInterface, safeVpnConnection } from "../src/cloud/aws/sdk.js";
import { buildNetworkJson } from "../src/consumers/networkJson.js";
import { Database } from "../src/db/database.js";
import { MIGRATIONS } from "../src/db/migrations.js";
import { awsErrorText } from "../src/discovery/service.js";
import {
  fakeAwsFactory,
  LAB_AWS_ACCESS_KEY_ID,
  LAB_AWS_ACCOUNT,
  LAB_AWS_EXTERNAL_ID,
  LAB_AWS_IDS,
  LAB_AWS_PSK,
  LAB_AWS_ROLE,
  LAB_AWS_SECRET,
  labAwsAccount,
  labUsEast1,
  type FakeAwsAccount,
} from "./fakeAws.js";
import { adminAgent, makeTestApp, userAgent, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

const ID = LAB_AWS_IDS;

async function setup(accounts: FakeAwsAccount[] = [labAwsAccount()]) {
  const calls: string[] = [];
  test = await makeTestApp({ awsApi: fakeAwsFactory(accounts, calls) });
  const admin = await adminAgent(test);
  const created = await admin
    .post("/api/credentials")
    .send({ kind: "aws", name: "Lab AWS", username: LAB_AWS_ACCESS_KEY_ID, secrets: { secret: LAB_AWS_SECRET } });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return { admin, calls, awsId: created.body.credential.id as number };
}

type Admin = Awaited<ReturnType<typeof setup>>["admin"];

async function scanAws(admin: Admin, credentialId: number, body: Record<string, unknown> = {}) {
  const created = await admin.post("/api/networks").send({ name: "AWS prod", kind: "aws", cloudCredentialId: credentialId, cloudScope: "us-east-1\neu-west-1", ...body });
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

/** Every table's every value as one string, to look for a secret anywhere in the database. */
function dumpDatabase(): string {
  const db = test!.ctx.db;
  const tables = db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'");
  return tables.map((table) => JSON.stringify(db.all(`SELECT * FROM "${table.name}"`))).join("\n");
}

// --- migration ------------------------------------------------------------------

describe("migration 3", () => {
  it("rebuilds the credentials and devices tables and keeps every row and reference", () => {
    const dir = mkdtempSync(join(tmpdir(), "nerdpoll-migrate-"));
    try {
      const file = join(dir, "nerdpoll.db");
      // A database as NerdPoll left it before cloud networks: migrations 1 and 2 only.
      const old = new DatabaseSync(file);
      old.exec("PRAGMA foreign_keys = ON");
      old.exec("CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
      for (const migration of MIGRATIONS.filter((item) => item.id <= 2)) {
        old.exec(migration.sql);
        old.prepare("INSERT INTO schema_migrations VALUES (?, ?, ?)").run(migration.id, migration.name, "2026-01-01T00:00:00.000Z");
      }
      const at = "2026-01-01T00:00:00.000Z";
      old.prepare("INSERT INTO credentials (id, name, kind, secret_enc, created_at, updated_at) VALUES (1, 'Lab', 'snmp_v2c', 'v1:x', ?, ?)").run(at, at);
      old.prepare("INSERT INTO networks (id, name, targets, snmp_credential_ids, created_at, updated_at) VALUES (1, 'HQ', '192.0.2.0/24', '[1]', ?, ?)").run(at, at);
      old
        .prepare(
          `INSERT INTO devices (id, network_id, management_ip, sys_name, snmp_credential_id, polled_via, first_seen_at, last_seen_at, last_polled_at)
           VALUES (7, 1, '192.0.2.1', 'core1', 1, 'ssh', ?, ?, ?)`,
        )
        .run(at, at, at);
      old.prepare("INSERT INTO interfaces (device_id, if_index, name, ipv4) VALUES (7, 1, 'Vlan10', '[]')").run();
      old.prepare("INSERT INTO neighbors (device_id, protocol, source, remote_name) VALUES (7, 'lldp', 'snmp', 'dist1')").run();
      old.close();

      const db = new Database(file);
      expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM schema_migrations")?.n).toBe(MIGRATIONS.length);
      expect(db.get("SELECT name, kind, secret_enc, cloud_role_arn FROM credentials WHERE id = 1")).toEqual({ name: "Lab", kind: "snmp_v2c", secret_enc: "v1:x", cloud_role_arn: "" });
      expect(db.get("SELECT network_id, management_ip, sys_name, snmp_credential_id, polled_via, cloud_resource_id FROM devices WHERE id = 7")).toEqual({
        network_id: 1,
        management_ip: "192.0.2.1",
        sys_name: "core1",
        snmp_credential_id: 1,
        polled_via: "ssh",
        cloud_resource_id: "",
      });
      expect(db.get("SELECT kind, cloud_scope, include_instances FROM networks WHERE id = 1")).toEqual({ kind: "devices", cloud_scope: "", include_instances: 0 });
      expect(db.get("SELECT vrf FROM interfaces WHERE device_id = 7")).toEqual({ vrf: "" });
      expect(db.get<{ n: number }>("PRAGMA foreign_keys")).toEqual({ foreign_keys: 1 });
      // The new tables still enforce their keys: deleting the device removes its interfaces and neighbors,
      // and deleting the credential clears the device's reference.
      db.run("DELETE FROM credentials WHERE id = 1");
      expect(db.get("SELECT snmp_credential_id FROM devices WHERE id = 7")).toEqual({ snmp_credential_id: null });
      db.run("DELETE FROM devices WHERE id = 7");
      expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM interfaces")?.n).toBe(0);
      expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM neighbors")?.n).toBe(0);
      // A polled device still owns its address; cloud resources may share one.
      const insert = (ip: string, via: string, resource: string) =>
        db.run(
          "INSERT INTO devices (management_ip, polled_via, cloud_resource_id, first_seen_at, last_seen_at, last_polled_at) VALUES (?, ?, ?, ?, ?, ?)",
          [ip, via, resource, at, at, at],
        );
      insert("192.0.2.9", "snmp", "");
      expect(() => insert("192.0.2.9", "ssh", "")).toThrow(/UNIQUE/);
      insert("", "aws", "vpc-1");
      insert("", "aws", "vpc-2");
      expect(() => insert("", "aws", "vpc-1")).toThrow(/UNIQUE/);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// --- credentials ----------------------------------------------------------------

describe("AWS credentials", () => {
  it("stores the key encrypted, returns only whether secrets are set, and tests by signing in", async () => {
    const { admin, awsId } = await setup();
    const got = await admin.get(`/api/credentials/${awsId}`);
    expect(got.body.credential).toMatchObject({ kind: "aws", username: LAB_AWS_ACCESS_KEY_ID, roleArn: "", has: { secret: true, externalId: false } });
    expect(JSON.stringify(got.body)).not.toContain(LAB_AWS_SECRET);
    expect(dumpDatabase()).not.toContain(LAB_AWS_SECRET);

    const tested = await admin.post(`/api/credentials/${awsId}/test`).send({});
    expect(tested.body).toEqual({
      ok: true,
      message: `Signed in to AWS account ${LAB_AWS_ACCOUNT}.`,
      details: { account: LAB_AWS_ACCOUNT, arn: `arn:aws:iam::${LAB_AWS_ACCOUNT}:user/nerdpoll` },
    });

    // A role, and the external ID its trust policy asks for.
    const role = await admin
      .put(`/api/credentials/${awsId}`)
      .send({ kind: "aws", name: "Lab AWS", username: LAB_AWS_ACCESS_KEY_ID, roleArn: LAB_AWS_ROLE, secrets: { externalId: LAB_AWS_EXTERNAL_ID } });
    expect(role.status, JSON.stringify(role.body)).toBe(200);
    expect(role.body.credential).toMatchObject({ roleArn: LAB_AWS_ROLE, has: { secret: true, externalId: true } });
    expect(JSON.stringify(role.body)).not.toContain(LAB_AWS_EXTERNAL_ID);
    expect(dumpDatabase()).not.toContain(LAB_AWS_EXTERNAL_ID);
    const assumed = await admin.post(`/api/credentials/${awsId}/test`).send({});
    expect(assumed.body).toMatchObject({ ok: true, message: `Signed in to AWS account ${LAB_AWS_ACCOUNT} with the role.` });
    expect(assumed.body.details.arn).toBe(`arn:aws:sts::${LAB_AWS_ACCOUNT}:assumed-role/NerdPollReadOnly/nerdpoll`);

    const wrong = await admin.put(`/api/credentials/${awsId}`).send({ kind: "aws", name: "Lab AWS", username: LAB_AWS_ACCESS_KEY_ID, roleArn: LAB_AWS_ROLE, secrets: { externalId: "placeholder-wrong-id" } });
    expect(wrong.status).toBe(200);
    const denied = await admin.post(`/api/credentials/${awsId}/test`).send({});
    expect(denied.body.ok).toBe(false);
    expect(denied.body.message).toMatch(/^AWS sign-in failed: AccessDenied: .*sts:AssumeRole/);

    const badSecret = await admin.put(`/api/credentials/${awsId}`).send({ kind: "aws", name: "Lab AWS", username: LAB_AWS_ACCESS_KEY_ID, roleArn: "", secrets: { secret: "placeholder-wrong-secret", externalId: null } });
    expect(badSecret.status, JSON.stringify(badSecret.body)).toBe(200);
    const invalid = await admin.post(`/api/credentials/${awsId}/test`).send({});
    expect(invalid.body).toEqual({ ok: false, message: "AWS sign-in failed: InvalidClientTokenId: The security token included in the request is invalid." });
    expect(JSON.stringify(invalid.body)).not.toContain("placeholder-wrong-secret");
  });

  it("rejects a malformed key ID, role ARN, or external ID, and an external ID without a role", async () => {
    const { admin } = await setup();
    const post = (body: Record<string, unknown>) => admin.post("/api/credentials").send({ kind: "aws", name: "Bad", username: LAB_AWS_ACCESS_KEY_ID, secrets: { secret: LAB_AWS_SECRET }, ...body });
    expect((await post({ username: "akia-lowercase" })).body.error).toMatch(/username: The access key ID is 16 to 128 capital letters/);
    expect((await post({ roleArn: "NerdPollReadOnly" })).body.error).toMatch(/roleArn: Enter a role ARN/);
    expect((await post({ secrets: { secret: LAB_AWS_SECRET, externalId: "has space" } })).body.error).toMatch(/externalId/);
    expect((await post({ secrets: { secret: "short" } })).body.error).toMatch(/The secret access key needs at least 16 characters/);
    expect((await post({ secrets: {} })).body.error).toBe("secrets.secret: Enter the secret access key.");
    expect((await post({ secrets: { secret: LAB_AWS_SECRET, externalId: LAB_AWS_EXTERNAL_ID } })).body.error).toMatch(/^roleArn: An external ID is used only with a role/);
    expect((await admin.get("/api/credentials")).body.items.map((item: { name: string }) => item.name)).toEqual(["Lab AWS"]);
  });

  it("asks for a host when testing a device credential, and needs none for AWS", async () => {
    const { admin } = await setup();
    const snmp = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: "placeholder-community" } });
    const res = await admin.post(`/api/credentials/${snmp.body.credential.id}/test`).send({});
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("host: Enter the device address or host name to test against.");
  });
});

// --- networks ---------------------------------------------------------------------

describe("AWS networks", () => {
  it("need an AWS credential and valid regions, store no device fields, and keep their kind", async () => {
    const { admin, awsId } = await setup();
    const snmp = await admin.post("/api/credentials").send({ kind: "snmp_v2c", name: "Lab", secrets: { secret: "placeholder-community" } });
    const post = (body: Record<string, unknown>) => admin.post("/api/networks").send({ name: "AWS", kind: "aws", cloudCredentialId: awsId, cloudScope: "us-east-1", ...body });
    expect((await post({ cloudCredentialId: null })).body.error).toBe("cloudCredentialId: Choose an AWS credential.");
    expect((await post({ cloudCredentialId: snmp.body.credential.id })).body.error).toBe("cloudCredentialId: Choose an AWS credential.");
    expect((await post({ cloudScope: "  \n" })).body.error).toBe("cloudScope: Enter at least one region, such as us-east-1.");
    expect((await post({ cloudScope: "us-east-1\nUS East" })).body.error).toBe('cloudScope: "US East" is not an AWS region name such as us-east-1.');

    const created = await post({ cloudScope: "us-east-1\n eu-west-1 \nus-east-1", targets: "192.0.2.0/24", snmpCredentialIds: [snmp.body.credential.id], includeInstances: true });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.network).toMatchObject({ kind: "aws", cloudCredentialId: awsId, cloudScope: "us-east-1\neu-west-1", includeInstances: true, targets: "", snmpCredentialIds: [] });
    const id = created.body.network.id as number;

    const changed = await admin.put(`/api/networks/${id}`).send({ name: "AWS", kind: "devices", targets: "192.0.2.0/24", snmpCredentialIds: [snmp.body.credential.id] });
    expect(changed.body.error).toBe("kind: A network's kind cannot change. Create a new network instead.");

    // A network of devices cannot name a cloud credential, and still needs its targets.
    const devices = await admin.post("/api/networks").send({ name: "HQ", cloudCredentialId: awsId, targets: "192.0.2.0/24", snmpCredentialIds: [snmp.body.credential.id] });
    expect(devices.body.error).toMatch(/^cloudCredentialId: A network of devices/);
    expect((await admin.post("/api/networks").send({ name: "HQ", snmpCredentialIds: [snmp.body.credential.id] })).body.error).toBe("targets: Enter at least one target.");

    // The credential is in use, so it cannot be deleted.
    expect((await admin.get(`/api/credentials/${awsId}`)).body.credential.usedBy).toEqual([{ id, name: "AWS" }]);
    const removed = await admin.delete(`/api/credentials/${awsId}`);
    expect(removed.status).toBe(409);
    expect(removed.body.error).toBe("Remove this credential from AWS first.");
  });

  it("checks region names", () => {
    expect(regionErrors(["us-east-1", "eu-central-2", "us-gov-west-1", "ap-southeast-4", "cn-north-1"])).toEqual([]);
    expect(regionErrors(["us-east", "useast1", "us-east-1a"])).toHaveLength(3);
  });
});

// --- scanning -----------------------------------------------------------------------

describe("AWS scans", () => {
  it("map VPCs, subnets, gateways, the transit gateway, VPN tunnels, peering, and Direct Connect", async () => {
    const { admin, awsId, calls } = await setup();
    const { run, log, networkId } = await scanAws(admin, awsId);
    expect(run.status, log).toBe("completed");
    expect(log).toContain(`Signed in to AWS account ${LAB_AWS_ACCOUNT}.`);
    expect(log).toMatch(/us-east-1: 8 resources \(2 VPCs, 3 subnets, 1 transit gateway, 3 gateways, 2 VPN tunnels\)\./);
    expect(log).toContain("eu-west-1: could not be read: UnauthorizedOperation: You are not authorized to perform this operation. NerdPoll keeps what it found there before.");
    expect(log).toContain("Done: 1 region of 2 read, 8 resources, 8 new.");
    expect(run).toMatchObject({ hostsTotal: 2, hostsDone: 2, devicesFound: 8, devicesNew: 8 });
    expect(calls.filter((call) => call.endsWith(":instances"))).toEqual([]);

    const list = await admin.get(`/api/devices?networkId=${networkId}&pageSize=200`);
    expect(list.body.items.map((item: { name: string }) => item.name).sort()).toEqual(
      ["core-tgw", "corp-dxgw", "prod-igw", "prod-nat", "prod-ssm", "prod-vpc", "prod-web", "shared-vpc"],
    );

    const prod = await deviceByName(admin, "prod-vpc");
    expect(prod.device).toMatchObject({
      vendor: "Amazon Web Services",
      platform: "AWS VPC router",
      role: "router",
      site: "us-east-1",
      polledVia: "aws",
      managementIp: "",
      cloudResourceId: ID.prodVpc,
      cloudAccount: LAB_AWS_ACCOUNT,
      cloudRegion: "us-east-1",
    });
    expect(prod.cloud.facts).toMatchObject({ "VPC ID": ID.prodVpc, "CIDR blocks": "198.51.100.128/26, 2001:db8:a::/56" });
    expect(prod.cloud.routes).toContainEqual({ table: "prod-main (main)", destination: "192.0.2.0/24", target: ID.tgw, state: "active" });
    const subnetA = prod.interfaces.find((item: { name: string }) => item.name === ID.prodSubnetA);
    expect(subnetA).toMatchObject({ alias: "prod-app-a, us-east-1a", ipv4: [{ address: "198.51.100.129", prefix: 27 }], ipv6: [{ address: "2001:db8:a:1::", prefix: 64 }], vrf: "prod-vpc", operStatus: "up" });

    const links = (prod.links as { kind: string; localInterface: string; remoteName: string; remoteInterface: string; label: string }[]).map(
      (entry) => `${entry.kind} ${entry.localInterface} -> ${entry.remoteName} ${entry.remoteInterface}${entry.label ? ` (${entry.label})` : ""}`,
    );
    expect(links).toEqual(
      expect.arrayContaining([
        `cloud ${ID.igw} -> prod-igw ${ID.prodVpc}`,
        `cloud ${ID.tgw} -> core-tgw ${ID.tgwProd}`,
        `cloud ${ID.prodSubnetA} -> prod-nat ${ID.natEni}`,
        `cloud ${ID.prodSubnetA} -> prod-ssm ${ID.prodSubnetA}`,
        `cloud ${ID.prodSubnetB} -> prod-web ${ID.prodSubnetB}`,
        `cloud ${ID.peering} -> ${ID.peerVpc} (444455556666, us-east-1) ${ID.peering} (VPC peering)`,
      ]),
    );

    const tgw = await deviceByName(admin, "core-tgw");
    const tunnels = (tgw.links as { kind: string; localInterface: string; remoteName: string; label: string }[]).filter((entry) => entry.label === "IPsec tunnel");
    expect(tunnels.map((entry) => `${entry.localInterface} -> ${entry.remoteName}`)).toEqual([`${ID.vpn} tunnel 1 -> hq-wan-rtr1`, `${ID.vpn} tunnel 2 -> hq-wan-rtr1`]);
    expect(tgw.interfaces.find((item: { name: string }) => item.name === `${ID.vpn} tunnel 2`)).toMatchObject({
      ipv4: [
        { address: "203.0.113.101", prefix: 32 },
        { address: "169.254.10.1", prefix: 30 },
      ],
      operStatus: "down",
    });
    // BGP inside each tunnel: AWS has the first address of the inside /30, the customer gateway the second.
    expect(tgw.routingPeers).toEqual([
      { protocol: "bgp", source: "aws", localInterface: `${ID.vpn} tunnel 2`, localAddress: "169.254.10.1", remoteAddress: "169.254.10.2", remoteId: "", localId: "", remoteAs: 65010, state: "tunnel down", up: false, vrf: "", knownDeviceId: null },
      { protocol: "bgp", source: "aws", localInterface: `${ID.vpn} tunnel 1`, localAddress: "169.254.11.1", remoteAddress: "169.254.11.2", remoteId: "", localId: "", remoteAs: 65010, state: "tunnel up", up: true, vrf: "", knownDeviceId: null },
    ]);
    // With no polled device at the far end, a tunnel's BGP session is drawn by the tunnel alone.
    expect(tgw.links.filter((entry: { kind: string }) => entry.kind === "bgp")).toEqual([]);
    expect(test!.ctx.db.all("SELECT local_as FROM routing_peers ORDER BY id")).toEqual([{ local_as: 64512 }, { local_as: 64512 }, { local_as: 64513 }]);
    expect(tgw.links.some((entry: { remoteName: string }) => entry.remoteName === "corp-dxgw")).toBe(true);

    const dx = await deviceByName(admin, "corp-dxgw");
    expect(dx.interfaces.find((item: { name: string }) => item.name === ID.dxVif)).toMatchObject({
      alias: "corp-transit-vif, VLAN 101, EqDC2, 1Gbps",
      ipv4: [{ address: "198.51.100.241", prefix: 30 }],
    });
    expect(dx.links).toContainEqual(expect.objectContaining({ kind: "cloud", localInterface: ID.dxVif, remoteName: "198.51.100.242", remoteInterface: "VLAN 101", label: "Direct Connect VLAN 101" }));
    expect(dx.routingPeers).toEqual([
      { protocol: "bgp", source: "aws", localInterface: ID.dxVif, localAddress: "198.51.100.241", remoteAddress: "198.51.100.242", remoteId: "", localId: "", remoteAs: 65010, state: "up", up: true, vrf: "", knownDeviceId: null },
    ]);

    // NerdGram gets VRFs, solid links, and the far ends as devices.
    const json = buildNetworkJson(test!.ctx.devices.forNetwork(networkId));
    const names = new Set(json.devices.map((device) => device.name));
    for (const link of json.links) for (const end of [link.a, link.b]) expect(names.has(end.device)).toBe(true);
    expect(json.devices).toContainEqual({ name: "hq-wan-rtr1", platform: "Customer gateway, BGP AS 65010", role: "router", managementIp: "203.0.113.46" });
    expect(json.devices.find((device) => device.name === "prod-vpc")).toEqual({ name: "prod-vpc", platform: "AWS VPC router", model: "VPC", role: "router", site: "us-east-1" });
    expect(json.interfaces).toContainEqual(expect.objectContaining({ device: "prod-vpc", name: ID.prodSubnetA, vrf: "prod-vpc", ipv4: [{ address: "198.51.100.129", prefix: 27 }] }));
    expect(json.links).toContainEqual({ a: { device: "core-tgw", interface: `${ID.vpn} tunnel 1` }, b: { device: "hq-wan-rtr1", interface: "tunnel 1" }, label: "IPsec tunnel" });
    expect(json.links.every((link) => !link.inferred)).toBe(true);
  });

  it("add instances only when the network includes them, and remove what is gone", async () => {
    const { admin, awsId, calls } = await setup();
    const { networkId, log } = await scanAws(admin, awsId, { includeInstances: true });
    expect(calls).toContain("us-east-1:instances");
    expect(log).toContain("2 instances");
    const web = await deviceByName(admin, "web-1");
    expect(web.device).toMatchObject({ platform: "AWS EC2 instance", model: "t3.medium", role: "server", managementIp: "198.51.100.150" });
    expect(web.links).toContainEqual(expect.objectContaining({ kind: "cloud", remoteName: "prod-vpc", remoteInterface: ID.prodSubnetA }));

    const put = await admin.put(`/api/networks/${networkId}`).send({ name: "AWS prod", kind: "aws", cloudCredentialId: awsId, cloudScope: "us-east-1\neu-west-1", includeInstances: false });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const again = await rescan(admin, networkId);
    expect(again.log).toContain("2 resources no longer in AWS were removed.");
    const names = (await admin.get(`/api/devices?networkId=${networkId}&pageSize=200`)).body.items.map((item: { name: string }) => item.name);
    expect(names).not.toContain("web-1");
    expect(names).toContain("prod-vpc");
  });

  it("keep a region's devices when the region cannot be read, and fail when no region can", async () => {
    const account = labAwsAccount();
    const { admin, awsId } = await setup([account]);
    const { networkId, run } = await scanAws(admin, awsId, { cloudScope: "us-east-1" });
    expect(run.devicesFound).toBe(8);
    account.regions["us-east-1"] = { error: { name: "RequestExpired", message: "Request has expired." } };
    const failed = await rescan(admin, networkId);
    expect(failed.run.status).toBe("failed");
    expect(failed.run.error).toBe("Error: No region could be read. See the log for each region's error.");
    expect(failed.log).toContain("us-east-1: could not be read: RequestExpired: Request has expired.");
    expect((await admin.get(`/api/devices?networkId=${networkId}`)).body.total).toBe(8);

    // A credential that no longer signs in fails the scan before any region.
    account.secretAccessKey = "placeholder-rotated-secret-0001";
    const denied = await rescan(admin, networkId);
    expect(denied.run.status).toBe("failed");
    expect(denied.run.error).toMatch(/AWS sign-in failed: InvalidClientTokenId/);
  });

  it("never store, return, or log a VPN pre-shared key or the secret access key", async () => {
    const { admin, awsId } = await setup();
    const { networkId, log } = await scanAws(admin, awsId);
    expect(log).not.toContain(LAB_AWS_PSK);
    expect(log).not.toContain(LAB_AWS_SECRET);
    const dump = dumpDatabase();
    expect(dump).not.toContain(LAB_AWS_PSK);
    expect(dump).not.toContain(LAB_AWS_SECRET);
    expect(dump).not.toContain("pre_shared_key");
    const tgw = await deviceByName(admin, "core-tgw");
    expect(JSON.stringify(tgw)).not.toContain(LAB_AWS_PSK);
    expect(JSON.stringify(buildNetworkJson(test!.ctx.devices.forNetwork(networkId)))).not.toContain(LAB_AWS_PSK);
  });

  it("are readable by viewers and started only by admins unless Settings allows it", async () => {
    const { admin, awsId } = await setup();
    const { networkId } = await scanAws(admin, awsId, { cloudScope: "us-east-1" });
    const viewer = await userAgent(test!, admin);
    const prod = (await viewer.agent.get(`/api/devices?search=prod-vpc`)).body.items[0];
    expect((await viewer.agent.get(`/api/devices/${prod.id}`)).body.cloud.facts["VPC ID"]).toBe(ID.prodVpc);
    expect((await viewer.agent.post(`/api/networks/${networkId}/scan`).send()).status).toBe(403);
  });
});

describe("the AWS collector", () => {
  it("drops gone resources and links a peering to the side read in this region", async () => {
    const data = labUsEast1();
    data.vpcs!.push({ VpcId: "vpc-0deleted00000001", State: "deleted" as never, Tags: [{ Key: "Name", Value: "old" }] });
    data.natGateways!.push({ NatGatewayId: "nat-0deleted0000001", State: "deleted", VpcId: ID.prodVpc, SubnetId: ID.prodSubnetA });
    const api = fakeAwsFactory([{ ...labAwsAccount(), regions: { "us-east-1": data } }])({ accessKeyId: LAB_AWS_ACCESS_KEY_ID, secretAccessKey: LAB_AWS_SECRET, roleArn: "", externalId: null }, "us-east-1");
    const { resources } = await collectAwsRegion(api.region("us-east-1"), "us-east-1", LAB_AWS_ACCOUNT, { includeInstances: false });
    const ids = resources.map((resource) => resource.resourceId);
    expect(ids).not.toContain("vpc-0deleted00000001");
    expect(ids).not.toContain("nat-0deleted0000001");
    expect(resources.find((resource) => resource.resourceId === ID.prodVpc)!.links.filter((entry) => entry.label === "VPC peering")).toHaveLength(1);
    // The accepter's region stores the same peering on the accepter.
    const accepterData = labUsEast1();
    accepterData.vpcPeeringConnections![0]!.RequesterVpcInfo!.Region = "eu-west-1";
    const accepterApi = fakeAwsFactory([{ ...labAwsAccount(), regions: { "us-east-1": accepterData } }])(
      { accessKeyId: LAB_AWS_ACCESS_KEY_ID, secretAccessKey: LAB_AWS_SECRET, roleArn: "", externalId: null },
      "us-east-1",
    );
    const accepter = await collectAwsRegion(accepterApi.region("us-east-1"), "us-east-1", LAB_AWS_ACCOUNT, { includeInstances: false });
    // prod-vpc is the requester here, but the requester is said to be in eu-west-1, so this region holds no side of it: the peer VPC is not read.
    expect(accepter.resources.flatMap((resource) => resource.links).filter((entry) => entry.label === "VPC peering")).toHaveLength(0);
  });

  it("gives AWS errors as one line with their code", () => {
    expect(awsErrorText(Object.assign(new Error("You are not authorized to perform this operation. Encoded authorization failure message: AbCd"), { name: "UnauthorizedOperation" }))).toBe(
      "UnauthorizedOperation: You are not authorized to perform this operation.",
    );
    expect(awsErrorText(new Error("socket hang up"))).toBe("Error: socket hang up.");
  });
});

// --- the SDK adapter ---------------------------------------------------------------

/** A request handler that answers like AWS from canned XML, and records each request. */
function cannedAws(responses: Record<string, string>) {
  const requests: { host: string; action: string; body: string; headers: Record<string, string> }[] = [];
  const handler = {
    async handle(request: { hostname: string; body?: unknown; headers: Record<string, string> }) {
      const body = String(request.body ?? "");
      const action = new URLSearchParams(body).get("Action") ?? "";
      requests.push({ host: request.hostname, action, body, headers: request.headers });
      const xml = responses[action];
      if (!xml) throw new Error(`no canned response for ${action}`);
      return { response: { statusCode: 200, headers: { "content-type": "text/xml" }, body: Readable.from([Buffer.from(xml)]) } };
    },
  };
  return { handler, requests };
}

const STS_NS = 'xmlns="https://sts.amazonaws.com/doc/2011-06-15/"';
const EC2_NS = 'xmlns="http://ec2.amazonaws.com/doc/2016-11-15/"';

describe("the AWS SDK adapter", () => {
  it("signs every request, reads paged results, and keeps no pre-shared key", async () => {
    const { handler, requests } = cannedAws({
      GetCallerIdentity: `<GetCallerIdentityResponse ${STS_NS}><GetCallerIdentityResult><Arn>arn:aws:iam::${LAB_AWS_ACCOUNT}:user/nerdpoll</Arn><UserId>AIDAPLACEHOLDER0001</UserId><Account>${LAB_AWS_ACCOUNT}</Account></GetCallerIdentityResult></GetCallerIdentityResponse>`,
      DescribeVpcs: `<DescribeVpcsResponse ${EC2_NS}><vpcSet><item><vpcId>${ID.prodVpc}</vpcId><cidrBlock>198.51.100.128/26</cidrBlock><state>available</state></item></vpcSet></DescribeVpcsResponse>`,
      DescribeVpnConnections:
        `<DescribeVpnConnectionsResponse ${EC2_NS}><vpnConnectionSet><item><vpnConnectionId>${ID.vpn}</vpnConnectionId><state>available</state>` +
        `<customerGatewayConfiguration>&lt;pre_shared_key&gt;${LAB_AWS_PSK}&lt;/pre_shared_key&gt;</customerGatewayConfiguration>` +
        `<customerGatewayId>${ID.customerGateway}</customerGatewayId><type>ipsec.1</type><transitGatewayId>${ID.tgw}</transitGatewayId>` +
        `<options><staticRoutesOnly>false</staticRoutesOnly><tunnelOptionSet><item><outsideIpAddress>203.0.113.100</outsideIpAddress><preSharedKey>${LAB_AWS_PSK}</preSharedKey></item></tunnelOptionSet></options>` +
        `<vgwTelemetry><item><outsideIpAddress>203.0.113.100</outsideIpAddress><status>UP</status></item></vgwTelemetry></item></vpnConnectionSet></DescribeVpnConnectionsResponse>`,
    });
    const api = awsSdkFactory({ requestHandler: handler as never })({ accessKeyId: LAB_AWS_ACCESS_KEY_ID, secretAccessKey: LAB_AWS_SECRET, roleArn: "", externalId: null }, "us-east-1");
    try {
      expect(await api.callerIdentity()).toEqual({ account: LAB_AWS_ACCOUNT, arn: `arn:aws:iam::${LAB_AWS_ACCOUNT}:user/nerdpoll` });
      expect((await api.region("us-east-1").vpcs()).map((vpc) => vpc.VpcId)).toEqual([ID.prodVpc]);
      const vpns = await api.region("us-east-1").vpnConnections();
      expect(JSON.stringify(vpns)).not.toContain(LAB_AWS_PSK);
      expect(vpns[0]).toMatchObject({ VpnConnectionId: ID.vpn, TransitGatewayId: ID.tgw, Options: { TunnelOptions: [{ OutsideIpAddress: "203.0.113.100" }] } });
    } finally {
      api.close();
    }
    expect(requests.map((item) => `${item.host} ${item.action}`)).toEqual([
      "sts.us-east-1.amazonaws.com GetCallerIdentity",
      "ec2.us-east-1.amazonaws.com DescribeVpcs",
      "ec2.us-east-1.amazonaws.com DescribeVpnConnections",
    ]);
    for (const item of requests) {
      expect(item.headers.authorization).toMatch(new RegExp(`^AWS4-HMAC-SHA256 Credential=${LAB_AWS_ACCESS_KEY_ID}/`));
      expect(JSON.stringify(item)).not.toContain(LAB_AWS_SECRET);
    }
  });

  it("assumes the role once, with the external ID, and signs with the session", async () => {
    const { handler, requests } = cannedAws({
      AssumeRole:
        `<AssumeRoleResponse ${STS_NS}><AssumeRoleResult><Credentials><AccessKeyId>ASIAPLACEHOLDER00001</AccessKeyId><SecretAccessKey>placeholder-session-secret-0001</SecretAccessKey>` +
        `<SessionToken>placeholder-session-token</SessionToken><Expiration>2099-01-01T00:00:00Z</Expiration></Credentials>` +
        `<AssumedRoleUser><Arn>arn:aws:sts::${LAB_AWS_ACCOUNT}:assumed-role/NerdPollReadOnly/nerdpoll</Arn><AssumedRoleId>AROAPLACEHOLDER:nerdpoll</AssumedRoleId></AssumedRoleUser></AssumeRoleResult></AssumeRoleResponse>`,
      DescribeVpcs: `<DescribeVpcsResponse ${EC2_NS}><vpcSet/></DescribeVpcsResponse>`,
      DescribeSubnets: `<DescribeSubnetsResponse ${EC2_NS}><subnetSet/></DescribeSubnetsResponse>`,
    });
    const api = awsSdkFactory({ requestHandler: handler as never })(
      { accessKeyId: LAB_AWS_ACCESS_KEY_ID, secretAccessKey: LAB_AWS_SECRET, roleArn: LAB_AWS_ROLE, externalId: LAB_AWS_EXTERNAL_ID },
      "us-east-1",
    );
    try {
      const region = api.region("us-east-1");
      await Promise.all([region.vpcs(), region.subnets()]);
    } finally {
      api.close();
    }
    const assume = requests.filter((item) => item.action === "AssumeRole");
    expect(assume).toHaveLength(1);
    const params = new URLSearchParams(assume[0]!.body);
    expect(Object.fromEntries(params)).toMatchObject({ RoleArn: LAB_AWS_ROLE, RoleSessionName: "nerdpoll", ExternalId: LAB_AWS_EXTERNAL_ID, DurationSeconds: "3600" });
    for (const item of requests.filter((entry) => entry.action !== "AssumeRole")) {
      expect(item.headers.authorization).toMatch(/Credential=ASIAPLACEHOLDER00001\//);
      expect(item.headers["x-amz-security-token"]).toBe("placeholder-session-token");
    }
  });

  it("copies a Direct Connect virtual interface without its BGP authentication keys", () => {
    const key = "placeholder-bgp-md5-key-0001";
    const safe = safeVirtualInterface({
      virtualInterfaceId: ID.dxVif,
      vlan: 101,
      asn: 65010,
      amazonSideAsn: 64513,
      authKey: key,
      amazonAddress: "198.51.100.241/30",
      customerAddress: "198.51.100.242/30",
      bgpPeers: [{ bgpPeerId: "dxpeer-placeholder", asn: 65010, authKey: key, amazonAddress: "198.51.100.241/30", customerAddress: "198.51.100.242/30", bgpStatus: "up" }],
      routeFilterPrefixes: [{ cidr: "192.0.2.0/24" }],
    });
    expect(JSON.stringify(safe)).not.toContain(key);
    expect(Object.keys(safe)).not.toContain("authKey");
    expect(safe).toMatchObject({ virtualInterfaceId: ID.dxVif, vlan: 101, amazonSideAsn: 64513, bgpPeers: [{ asn: 65010, amazonAddress: "198.51.100.241/30", customerAddress: "198.51.100.242/30", bgpStatus: "up" }] });
    expect(Object.keys(safe.bgpPeers![0]!).sort()).toEqual(["addressFamily", "amazonAddress", "asn", "bgpPeerState", "bgpStatus", "customerAddress"]);
  });

  it("copies only the safe fields of a VPN connection", () => {
    const safe = safeVpnConnection({
      VpnConnectionId: ID.vpn,
      CustomerGatewayConfiguration: `<pre_shared_key>${LAB_AWS_PSK}</pre_shared_key>`,
      Options: { TunnelOptions: [{ OutsideIpAddress: "203.0.113.100", PreSharedKey: LAB_AWS_PSK }] },
      Category: "VPN",
    });
    expect(safe).toEqual({
      VpnConnectionId: ID.vpn,
      State: undefined,
      Type: undefined,
      CustomerGatewayId: undefined,
      VpnGatewayId: undefined,
      TransitGatewayId: undefined,
      Tags: undefined,
      VgwTelemetry: undefined,
      Options: { StaticRoutesOnly: undefined, TunnelOptions: [{ OutsideIpAddress: "203.0.113.100", TunnelInsideCidr: undefined }] },
    });
  });

  it("calls exactly the read actions the documented IAM policy lists", () => {
    // The commands sdk.ts sends, as IAM actions.
    const source = readFileSync(new URL("../src/cloud/aws/sdk.ts", import.meta.url), "utf8");
    const service: Record<string, string> = { ec2: "ec2", elb: "elasticloadbalancing", nfw: "network-firewall", dx: "directconnect" };
    const used = [...source.matchAll(/(ec2|elb|nfw|dx)\.send\(new (\w+)Command/g)].map((match) => `${service[match[1]!]}:${match[2]}`);
    expect([...new Set(used)].sort()).toEqual([...AWS_ACTIONS].sort());
    expect(AWS_ACTIONS.every((action) => /:(Describe|List)\w+$/.test(action))).toBe(true);
    // The policy in docs/cloud.md.
    const doc = readFileSync(new URL("../../docs/cloud.md", import.meta.url), "utf8");
    const policy = /<!-- policy:start -->\s*```json\n([\s\S]*?)```\s*<!-- policy:end -->/.exec(doc)?.[1];
    expect(policy, "docs/cloud.md has the policy between its markers").toBeTruthy();
    const parsed = JSON.parse(policy!) as { Statement: { Effect: string; Action: string[]; Resource: string }[] };
    expect(parsed.Statement).toHaveLength(1);
    expect(parsed.Statement[0]!.Effect).toBe("Allow");
    expect(parsed.Statement[0]!.Resource).toBe("*");
    expect([...parsed.Statement[0]!.Action].sort()).toEqual([...AWS_ACTIONS].sort());
  });
});
