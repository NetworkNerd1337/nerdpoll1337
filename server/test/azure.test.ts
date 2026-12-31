// Azure networks: the Azure credential, the network form's Azure fields, the
// collector, the scan, and the SDK adapter. Azure is never contacted: scans
// use the fake tenant in fakeAzure.ts, and the SDK adapter answers from an
// HTTP client with canned Microsoft Entra ID and Resource Graph responses.
import { readFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AZURE_CLOUDS, AZURE_NETWORK_TYPES, AZURE_SUBSCRIPTIONS_QUERY, AZURE_TYPES, azureResourcesQuery, scrubKeys } from "../src/cloud/azure/api.js";
import { collectAzure } from "../src/cloud/azure/collect.js";
import { azureSdkFactory, toAzureResource } from "../src/cloud/azure/sdk.js";
import { subscriptionErrors } from "../src/cloud/azure/subscriptions.js";
import { buildNetworkJson } from "../src/consumers/networkJson.js";
import { Database } from "../src/db/database.js";
import { MIGRATIONS } from "../src/db/migrations.js";
import { azureErrorText } from "../src/discovery/service.js";
import { fakeAwsFactory, LAB_AWS_ACCESS_KEY_ID, LAB_AWS_SECRET, labAwsAccount } from "./fakeAws.js";
import {
  fakeAzureFactory,
  LAB_AZURE_CLIENT,
  LAB_AZURE_ER_KEY,
  LAB_AZURE_GOV_TENANT,
  LAB_AZURE_HIDDEN_SUBSCRIPTION,
  LAB_AZURE_IDS,
  LAB_AZURE_PARTNER_SUBSCRIPTION,
  LAB_AZURE_PSK,
  LAB_AZURE_SECRET,
  LAB_AZURE_SERVICE_KEY,
  LAB_AZURE_SUBSCRIPTION,
  LAB_AZURE_TENANT,
  labAzureRows,
  labAzureGovTenant,
  labAzureTenant,
  type FakeAzureTenant,
} from "./fakeAzure.js";
import { adminAgent, makeTestApp, userAgent, type TestApp } from "./helpers.js";

let test: TestApp | undefined;
afterEach(async () => {
  await test?.close();
  test = undefined;
});

const ID = LAB_AZURE_IDS;
const SUB = LAB_AZURE_SUBSCRIPTION;
const LOCKED = "00000000-0000-0000-0000-000000000002";
const KEYS = [LAB_AZURE_PSK, LAB_AZURE_ER_KEY, LAB_AZURE_SERVICE_KEY, LAB_AZURE_SECRET];

async function setup(tenants: FakeAzureTenant[] = [labAzureTenant(), labAzureGovTenant()]) {
  const calls: string[] = [];
  test = await makeTestApp({ azureApi: fakeAzureFactory(tenants, calls), awsApi: fakeAwsFactory([labAwsAccount()]) });
  const admin = await adminAgent(test);
  const created = await admin
    .post("/api/credentials")
    .send({ kind: "azure", name: "Lab Azure", tenantId: LAB_AZURE_TENANT, username: LAB_AZURE_CLIENT, secrets: { secret: LAB_AZURE_SECRET } });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return { admin, calls, azureId: created.body.credential.id as number };
}

type Admin = Awaited<ReturnType<typeof setup>>["admin"];

async function scanAzure(admin: Admin, credentialId: number, body: Record<string, unknown> = {}) {
  const created = await admin.post("/api/networks").send({ name: "Azure", kind: "azure", cloudCredentialId: credentialId, cloudScope: "", ...body });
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

describe("migration 4", () => {
  it("adds the tenant column and keeps every credential", () => {
    const dir = mkdtempSync(join(tmpdir(), "nerdpoll-migrate-"));
    try {
      const file = join(dir, "nerdpoll.db");
      const old = new DatabaseSync(file);
      old.exec("CREATE TABLE schema_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
      for (const migration of MIGRATIONS.filter((item) => item.id <= 3)) {
        old.exec(migration.sql);
        old.prepare("INSERT INTO schema_migrations VALUES (?, ?, ?)").run(migration.id, migration.name, "2026-01-01T00:00:00.000Z");
      }
      old.prepare("INSERT INTO credentials (name, kind, username, secret_enc, created_at, updated_at) VALUES ('Lab AWS', 'aws', 'AKIAPLACEHOLDER00001', 'v1:x', 'now', 'now')").run();
      old.close();
      const db = new Database(file);
      expect(db.get("SELECT name, kind, username, secret_enc, cloud_tenant FROM credentials")).toEqual({
        name: "Lab AWS",
        kind: "aws",
        username: "AKIAPLACEHOLDER00001",
        secret_enc: "v1:x",
        cloud_tenant: "",
      });
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Azure credentials", () => {
  it("store the client secret encrypted, return the tenant but never the secret, and test by listing subscriptions", async () => {
    const { admin, azureId } = await setup();
    const got = await admin.get(`/api/credentials/${azureId}`);
    expect(got.body.credential).toMatchObject({ kind: "azure", tenantId: LAB_AZURE_TENANT, username: LAB_AZURE_CLIENT, has: { secret: true } });
    expect(JSON.stringify(got.body)).not.toContain(LAB_AZURE_SECRET);
    expect(dumpDatabase()).not.toContain(LAB_AZURE_SECRET);

    const tested = await admin.post(`/api/credentials/${azureId}/test`).send({});
    expect(tested.body).toEqual({
      ok: true,
      message: `Signed in to Azure tenant ${LAB_AZURE_TENANT}. The credential can read 2 subscriptions.`,
      details: { "lab-connectivity": SUB, "lab-locked": LOCKED },
    });

    const wrong = await admin.put(`/api/credentials/${azureId}`).send({ kind: "azure", name: "Lab Azure", tenantId: LAB_AZURE_TENANT, username: LAB_AZURE_CLIENT, secrets: { secret: "placeholder-wrong-secret" } });
    expect(wrong.status).toBe(200);
    const failed = await admin.post(`/api/credentials/${azureId}/test`).send({});
    expect(failed.body.ok).toBe(false);
    expect(failed.body.message).toMatch(/^Azure sign-in failed: ClientSecretCredential authentication failed: AADSTS7000215: Invalid client secret provided\./);
    expect(failed.body.message).not.toMatch(/Trace ID|Correlation ID|Timestamp/);
    expect(failed.body.message).not.toContain("placeholder-wrong-secret");
  });

  it("sign in to the cloud they are for, and ask for the secret again before it goes to another one (#330)", async () => {
    const { admin, azureId } = await setup();
    // One saved without a cloud is for the worldwide Azure.
    expect((await admin.get(`/api/credentials/${azureId}`)).body.credential.cloud).toBe("public");
    const body = { kind: "azure", name: "Gov", cloud: "usgovernment", tenantId: LAB_AZURE_GOV_TENANT, username: LAB_AZURE_CLIENT };
    const created = await admin.post("/api/credentials").send({ ...body, secrets: { secret: LAB_AZURE_SECRET } });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = created.body.credential.id as number;
    expect(created.body.credential).toMatchObject({ cloud: "usgovernment", tenantId: LAB_AZURE_GOV_TENANT });
    expect((await admin.post(`/api/credentials/${id}/test`).send({})).body).toMatchObject({ ok: true, message: `Signed in to Azure Government tenant ${LAB_AZURE_GOV_TENANT}. The credential can read 1 subscription.` });
    const { log } = await scanAzure(admin, id);
    expect(log).toContain(`Signing in to Azure Government tenant ${LAB_AZURE_GOV_TENANT} with Gov.`);

    const moved = await admin.put(`/api/credentials/${id}`).send({ ...body, cloud: "china", secrets: {} });
    expect(moved.status).toBe(400);
    expect(moved.body.error).toBe("secrets.secret: Enter the client secret again. NerdPoll does not send a stored one to another cloud.");
    // A change of anything else keeps the secret, and one that names no cloud keeps the cloud.
    expect((await admin.put(`/api/credentials/${id}`).send({ ...body, cloud: undefined, description: "East", secrets: {} })).body.credential).toMatchObject({ cloud: "usgovernment", description: "East" });
    const china = await admin.put(`/api/credentials/${id}`).send({ ...body, cloud: "china", secrets: { secret: LAB_AZURE_SECRET } });
    expect(china.body.credential.cloud).toBe("china");
    // Azure China does not know a tenant of Azure Government.
    expect((await admin.post(`/api/credentials/${id}/test`).send({})).body).toMatchObject({ ok: false, message: expect.stringContaining("AADSTS90002") });
    expect((await admin.post("/api/credentials").send({ ...body, name: "Other", cloud: "https://login.example.com", secrets: { secret: LAB_AZURE_SECRET } })).status).toBe(400);
  });

  it("reject a tenant or client ID that is not a GUID, and a missing secret", async () => {
    const { admin } = await setup();
    const post = (body: Record<string, unknown>) =>
      admin.post("/api/credentials").send({ kind: "azure", name: "Bad", tenantId: LAB_AZURE_TENANT, username: LAB_AZURE_CLIENT, secrets: { secret: LAB_AZURE_SECRET }, ...body });
    expect((await post({ tenantId: "contoso.example.com" })).body.error).toMatch(/tenantId: The directory \(tenant\) ID is a GUID/);
    expect((await post({ username: "nerdpoll" })).body.error).toMatch(/username: The application \(client\) ID is a GUID/);
    expect((await post({ secrets: {} })).body.error).toBe("secrets.secret: Enter the client secret.");
    const upper = await post({ name: "Upper", tenantId: LAB_AZURE_TENANT.toUpperCase() });
    expect(upper.body.credential.tenantId).toBe(LAB_AZURE_TENANT);
  });
});

describe("Azure networks", () => {
  it("need an Azure credential and subscription IDs, or none for every subscription", async () => {
    const { admin, azureId } = await setup();
    const aws = await admin.post("/api/credentials").send({ kind: "aws", name: "Lab AWS", username: LAB_AWS_ACCESS_KEY_ID, secrets: { secret: LAB_AWS_SECRET } });
    const post = (body: Record<string, unknown>) => admin.post("/api/networks").send({ name: "Azure", kind: "azure", cloudCredentialId: azureId, cloudScope: "", ...body });
    expect((await post({ cloudCredentialId: aws.body.credential.id })).body.error).toBe("cloudCredentialId: Choose an Azure credential.");
    const bad = await post({ cloudScope: `${SUB}\nprod-subscription` });
    expect(bad.body.error).toBe('cloudScope: "prod-subscription" is not a subscription ID, which is a GUID such as 00000000-0000-0000-0000-000000000000.');
    const created = await post({ cloudScope: `${SUB.toUpperCase()}\n${SUB}\n` });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.network).toMatchObject({ kind: "azure", cloudScope: SUB, targets: "", includeInstances: false });
    const awsNetwork = await admin.post("/api/networks").send({ name: "AWS", kind: "aws", cloudCredentialId: azureId, cloudScope: "us-east-1" });
    expect(awsNetwork.body.error).toBe("cloudCredentialId: Choose an AWS credential.");
    expect(subscriptionErrors([SUB])).toEqual([]);
  });
});

describe("Azure scans", () => {
  it("map VNets, subnets, gateways, connections, ExpressRoute, peerings, and the Virtual WAN hub", async () => {
    const { admin, azureId, calls } = await setup();
    const { run, log, networkId } = await scanAzure(admin, azureId);
    expect(run.status, log).toBe("completed");
    expect(log).toContain(`Signing in to Azure tenant ${LAB_AZURE_TENANT} with Lab Azure.`);
    expect(log).toContain("Signed in. The credential can read 2 subscriptions.");
    expect(log).toContain(`lab-connectivity (${SUB}): 12 resources (2 VNets, 6 subnets, 4 gateways, 1 ExpressRoute circuit, 1 VPN connection).`);
    expect(log).toContain(
      `lab-locked (${LOCKED}): could not be read: AuthorizationFailed: The client does not have authorization to perform action 'Microsoft.ResourceGraph/resources/read'. NerdPoll keeps what it found there before.`,
    );
    expect(log).toContain("Done: 1 subscription of 2 read, 12 resources, 12 new.");
    expect(run).toMatchObject({ networkKind: "azure", hostsTotal: 2, hostsDone: 2, devicesFound: 12, devicesNew: 12 });
    expect(calls).toContain(`${SUB}:${AZURE_NETWORK_TYPES.length} types`);

    const list = await admin.get(`/api/devices?networkId=${networkId}&pageSize=200`);
    expect(list.body.items.map((item: { name: string }) => item.name).sort()).toEqual(
      ["app-agw", "app-ilb", "app-nat", "core-hub", "corp-er", "data-pe", "hub-bastion", "hub-ergw", "hub-fw", "hub-vnet", "hub-vpngw", "spoke-app"],
    );

    const hub = await deviceByName(admin, "hub-vnet");
    expect(hub.device).toMatchObject({
      vendor: "Microsoft Azure",
      platform: "Azure VNet router",
      role: "router",
      site: "eastus",
      polledVia: "azure",
      managementIp: "",
      cloudResourceId: ID.hubVnet.toLowerCase(),
      cloudAccount: SUB,
      cloudRegion: "eastus",
    });
    expect(hub.cloud.facts).toMatchObject({ "Address space": "203.0.113.128/26", "Resource group": "rg-hub" });
    expect(hub.interfaces.find((item: { name: string }) => item.name === "shared")).toMatchObject({
      alias: "203.0.113.176/28, NSG nsg-shared",
      ipv4: [{ address: "203.0.113.177", prefix: 28 }],
      vrf: "hub-vnet",
      operStatus: "up",
    });
    expect(linkLines(hub.links)).toEqual(
      expect.arrayContaining([
        "cloud peering spoke-app -> spoke-app peering hub-vnet (VNet peering)",
        `cloud peering partner-vnet -> partner-vnet (${LAB_AZURE_PARTNER_SUBSCRIPTION}) peering hub-vnet (VNet peering)`,
        "cloud GatewaySubnet -> hub-vpngw GatewaySubnet",
        "cloud GatewaySubnet -> hub-ergw GatewaySubnet",
        "cloud AzureFirewallSubnet -> hub-fw AzureFirewallSubnet",
        "cloud AzureBastionSubnet -> hub-bastion AzureBastionSubnet",
        "cloud shared -> app-agw shared",
      ]),
    );
    // A disconnected peering is not a link, and the two sides of a peering are one link.
    expect(linkLines(hub.links).filter((line) => line.includes("old-vnet"))).toEqual([]);
    expect(linkLines(hub.links).filter((line) => line.includes("-> spoke-app peering"))).toHaveLength(1);

    const spoke = await deviceByName(admin, "spoke-app");
    expect(spoke.interfaces.find((item: { name: string }) => item.name === "app")).toMatchObject({
      ipv4: [{ address: "203.0.113.193", prefix: 28 }],
      ipv6: [{ address: "2001:db8:b:1::", prefix: 64 }],
      vrf: "spoke-app",
    });
    expect(spoke.cloud.routes).toEqual([
      { table: "app-rt", destination: "0.0.0.0/0", target: "VirtualAppliance 203.0.113.148", state: "Succeeded" },
      { table: "app-rt", destination: "192.0.2.0/24", target: "VirtualNetworkGateway", state: "Succeeded" },
    ]);
    expect(linkLines(spoke.links)).toEqual(
      expect.arrayContaining([
        "cloud hub core-hub -> core-hub spoke-app (hub connection)",
        "cloud app -> app-nat app",
        "cloud app -> app-ilb app-frontend",
        "cloud data -> data-pe data-pe-nic",
      ]),
    );

    const vpn = await deviceByName(admin, "hub-vpngw");
    expect(vpn.device).toMatchObject({ platform: "Azure VPN gateway", model: "VpnGw2", role: "gateway", managementIp: "203.0.113.142" });
    expect(vpn.cloud.facts).toMatchObject({ Type: "Vpn", "VPN type": "RouteBased", "BGP AS": "65515" });
    expect(vpn.interfaces.find((item: { name: string }) => item.name === "public")).toMatchObject({ ipv4: [{ address: "198.51.100.224", prefix: 32 }] });
    expect(vpn.interfaces.find((item: { name: string }) => item.name === "branch-lng")).toMatchObject({ alias: "hub-to-branch, IPsec, BGP", operStatus: "up" });
    expect(linkLines(vpn.links)).toContain("cloud branch-lng -> branch-lng hub-vpngw (IPsec tunnel)");
    // BGP over the tunnel: the gateway's address to the local network gateway's, as the connection's status.
    expect(vpn.routingPeers).toEqual([
      { protocol: "bgp", source: "azure", localInterface: "branch-lng", localAddress: "203.0.113.142", remoteAddress: "198.51.100.1", remoteId: "", localId: "", remoteAs: 65020, state: "Connected", up: true, vrf: "", knownDeviceId: null },
    ]);

    const er = await deviceByName(admin, "hub-ergw");
    expect(linkLines(er.links)).toContain("cloud corp-er -> corp-er hub-ergw (ExpressRoute)");
    const circuit = await deviceByName(admin, "corp-er");
    expect(circuit.cloud.facts).toMatchObject({ Provider: "Example Carrier", "Peering location": "Example Metro", Bandwidth: "1000 Mbps", SKU: "Standard_MeteredData" });
    expect(circuit.interfaces.find((item: { name: string }) => item.name === "AzurePrivatePeering primary")).toMatchObject({
      alias: "VLAN 200, AS 12076",
      ipv4: [{ address: "198.51.100.246", prefix: 30 }],
      operStatus: "up",
    });
    expect(linkLines(circuit.links)).toEqual(
      expect.arrayContaining([
        "cloud AzurePrivatePeering primary -> 198.51.100.245 VLAN 200 (ExpressRoute VLAN 200)",
        "cloud AzurePrivatePeering secondary -> 198.51.100.249 VLAN 200 (ExpressRoute VLAN 200)",
        "cloud hub-ergw -> hub-ergw corp-er (ExpressRoute)",
      ]),
    );
    // Each peering path is a BGP session from Microsoft's address (AS 12076) to the customer's.
    expect(circuit.routingPeers.map((peer: { localInterface: string; localAddress: string; remoteAddress: string; remoteAs: number; state: string; up: boolean }) => `${peer.localInterface} ${peer.localAddress} -> ${peer.remoteAddress} AS ${peer.remoteAs} ${peer.state} ${peer.up}`)).toEqual([
      "AzurePrivatePeering primary 198.51.100.246 -> 198.51.100.245 AS 65030 Enabled true",
      "AzurePrivatePeering secondary 198.51.100.250 -> 198.51.100.249 AS 65030 Enabled true",
    ]);
    expect(test!.ctx.db.all("SELECT DISTINCT local_as FROM routing_peers ORDER BY local_as")).toEqual([{ local_as: 12076 }, { local_as: 65515 }]);

    const endpoint = await deviceByName(admin, "data-pe");
    expect(endpoint.device).toMatchObject({ role: "endpoint", managementIp: "203.0.113.212" });
    expect(endpoint.cloud.facts).toMatchObject({ "Connects to": "examplestore, blob", Status: "Approved" });
    const hubRouter = await deviceByName(admin, "core-hub");
    expect(hubRouter.cloud.facts).toMatchObject({ "Virtual WAN": "core-wan", "Address prefix": "203.0.113.224/28", "Router ASN": "65515" });
    expect(hubRouter.interfaces.find((item: { name: string }) => item.name === "hub router")).toMatchObject({
      ipv4: [
        { address: "203.0.113.228", prefix: 28 },
        { address: "203.0.113.229", prefix: 28 },
      ],
    });

    const json = buildNetworkJson(test!.ctx.devices.forNetwork(networkId));
    expect(json.devices).toContainEqual({ name: "branch-lng", platform: "Local network gateway, BGP AS 65020", role: "router", managementIp: "198.51.100.1" });
    expect(json.devices.find((device) => device.name === "hub-vnet")).toEqual({ name: "hub-vnet", platform: "Azure VNet router", model: "VNet", role: "router", site: "eastus" });
    expect(json.links).toContainEqual({ a: { device: "hub-vpngw", interface: "branch-lng" }, b: { device: "branch-lng", interface: "hub-vpngw" }, label: "IPsec tunnel" });
  });

  it("add virtual machines only when the network includes them, and remove what is gone", async () => {
    const { admin, azureId, calls } = await setup();
    const { networkId, run } = await scanAzure(admin, azureId, { cloudScope: SUB, includeInstances: true });
    expect(run.devicesFound).toBe(14);
    expect(calls).toContain(`${SUB}:${AZURE_TYPES.length} types`);
    const vm = await deviceByName(admin, "app-vm-1");
    expect(vm.device).toMatchObject({ platform: "Azure virtual machine", model: "Standard_D2s_v5", role: "server", managementIp: "203.0.113.196" });
    expect(vm.cloud.facts).toMatchObject({ Size: "Standard_D2s_v5", OS: "Linux", "Power state": "running" });
    expect(linkLines(vm.links)).toContain("cloud app-vm-1-nic -> spoke-app app");
    const stopped = await deviceByName(admin, "app-vm-2");
    expect(stopped.interfaces[0]).toMatchObject({ name: "app-vm-2-nic", operStatus: "down" });

    const put = await admin.put(`/api/networks/${networkId}`).send({ name: "Azure", kind: "azure", cloudCredentialId: azureId, cloudScope: SUB, includeInstances: false });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const again = await rescan(admin, networkId);
    expect(again.log).toContain("2 resources no longer in Azure were removed.");
    const names = (await admin.get(`/api/devices?networkId=${networkId}&pageSize=200`)).body.items.map((item: { name: string }) => item.name);
    expect(names).not.toContain("app-vm-1");
    expect(names).toHaveLength(12);
  });

  it("keep a subscription's devices when it cannot be read, skip one the credential cannot see, and fail when none can be read", async () => {
    const tenant = labAzureTenant();
    const { admin, azureId } = await setup([tenant]);
    const { networkId, run, log } = await scanAzure(admin, azureId, { cloudScope: `${SUB}\n${LAB_AZURE_HIDDEN_SUBSCRIPTION}` });
    expect(run.status).toBe("completed");
    expect(log).toContain(`${LAB_AZURE_HIDDEN_SUBSCRIPTION}: could not be read: the credential cannot see this subscription. NerdPoll keeps what it found there before.`);
    expect(log).toContain("Done: 1 subscription of 2 read, 12 resources, 12 new.");

    tenant.subscriptions[0] = { id: SUB, name: "lab-connectivity", error: { code: "RateLimiting", message: "Please provide below info when asking for support: timestamp = 2026-01-01T00:00:00Z" } };
    const failed = await rescan(admin, networkId);
    expect(failed.run.status).toBe("failed");
    expect(failed.run.error).toBe("Error: No subscription could be read. See the log for each subscription's error.");
    expect(failed.log).toContain(`lab-connectivity (${SUB}): could not be read: RateLimiting:`);
    expect((await admin.get(`/api/devices?networkId=${networkId}`)).body.total).toBe(12);

    tenant.clientSecret = "placeholder-rotated-secret-0001";
    const denied = await rescan(admin, networkId);
    expect(denied.run.status).toBe("failed");
    expect(denied.run.error).toMatch(/Azure sign-in failed: ClientSecretCredential authentication failed: AADSTS7000215/);
  });

  it("join two subscriptions' VNets with one peering link when both are read", async () => {
    const tenant = labAzureTenant();
    const partner = {
      id: `${LAB_AZURE_IDS.partnerVnet}`,
      name: "partner-vnet",
      type: "microsoft.network/virtualnetworks",
      location: "westeurope",
      resourceGroup: "rg-partner",
      subscriptionId: LAB_AZURE_PARTNER_SUBSCRIPTION,
      tags: {},
      sku: null,
      properties: {
        addressSpace: { addressPrefixes: ["203.0.113.240/28"] },
        subnets: [],
        virtualNetworkPeerings: [{ name: "partner-to-hub", properties: { peeringState: "Connected", remoteVirtualNetwork: { id: ID.hubVnet } } }],
      },
    };
    tenant.subscriptions.push({ id: LAB_AZURE_PARTNER_SUBSCRIPTION, name: "partner", rows: [partner] });
    const { admin, azureId } = await setup([tenant]);
    const { run } = await scanAzure(admin, azureId, { cloudScope: `${SUB}\n${LAB_AZURE_PARTNER_SUBSCRIPTION}` });
    expect(run.devicesFound).toBe(13);
    const hub = await deviceByName(admin, "hub-vnet");
    const peerings = (hub.links as LinkEntry[]).filter((entry) => entry.label === "VNet peering" && entry.remoteName.startsWith("partner-vnet"));
    expect(peerings).toHaveLength(1);
    expect(peerings[0]).toMatchObject({ remoteName: "partner-vnet", remoteInterface: "peering hub-vnet" });
    expect(peerings[0]!.remoteDeviceId).not.toBeNull();
  });

  it("never store, return, or log a shared key, an ExpressRoute key, a password, or the client secret", async () => {
    const { admin, azureId } = await setup();
    const { networkId, log } = await scanAzure(admin, azureId, { includeInstances: true });
    const dump = dumpDatabase();
    for (const key of KEYS) {
      expect(log).not.toContain(key);
      expect(dump).not.toContain(key);
    }
    for (const name of ["hub-vpngw", "hub-ergw", "corp-er", "app-vm-1"]) {
      const body = JSON.stringify(await deviceByName(admin, name));
      for (const key of KEYS) expect(body).not.toContain(key);
    }
    const json = JSON.stringify(buildNetworkJson(test!.ctx.devices.forNetwork(networkId)));
    for (const key of KEYS) expect(json).not.toContain(key);
  });

  it("are readable by viewers and started only by admins unless Settings allows it", async () => {
    const { admin, azureId } = await setup();
    const { networkId } = await scanAzure(admin, azureId);
    const viewer = await userAgent(test!, admin);
    const hub = (await viewer.agent.get(`/api/devices?search=hub-vnet`)).body.items[0];
    expect((await viewer.agent.get(`/api/devices/${hub.id}`)).body.cloud.facts["Address space"]).toBe("203.0.113.128/26");
    expect((await viewer.agent.post(`/api/networks/${networkId}/scan`).send()).status).toBe(403);
    expect((await viewer.agent.get("/api/credentials")).body.items[0]).not.toHaveProperty("tenantId");
  });
});

describe("the Azure collector", () => {
  it("removes key material as rows are read, at any depth", () => {
    const row = toAzureResource({
      id: "/subscriptions/X/resourceGroups/rg/providers/Microsoft.Network/connections/c1",
      name: "c1",
      type: "Microsoft.Network/connections",
      properties: { sharedKey: "k1", ipsecPolicies: [{ saLifeTimeSeconds: 3600 }], nested: { deeper: [{ presharedKey: "k2", authorizationKey: "k3", keep: "yes" }] } },
    });
    expect(row.type).toBe("microsoft.network/connections");
    expect(row.id).toBe("/subscriptions/x/resourcegroups/rg/providers/microsoft.network/connections/c1");
    expect(row.properties).toEqual({ ipsecPolicies: [{ saLifeTimeSeconds: 3600 }], nested: { deeper: [{ keep: "yes" }] } });
    expect(scrubKeys({ radiusServerSecret: "s", adminPassword: "p", serviceKey: "k", name: "n" })).toEqual({ name: "n" });
  });

  it("skips resources being deleted, and VMs unless asked", () => {
    const rows = labAzureRows().map(toAzureResource);
    const deleting = rows.map((row) => (row.name === "app-nat" ? { ...row, properties: { ...row.properties, provisioningState: "Deleting" } } : row));
    const result = collectAzure(deleting, { includeInstances: false });
    const names = result.resources.map((resource) => resource.name);
    expect(names).not.toContain("app-nat");
    expect(names).not.toContain("app-vm-1");
    expect(collectAzure(rows, { includeInstances: true }).resources.map((resource) => resource.name)).toContain("app-vm-1");
  });

  it("peers an APIPA local network gateway with the gateway's custom APIPA addresses, and a connection without BGP not at all", () => {
    const rows = labAzureRows().map(toAzureResource).map((row) => {
      if (row.name === "hub-vpngw") {
        const bgpSettings = { asn: 65515, bgpPeeringAddress: "203.0.113.142", bgpPeeringAddresses: [{ ipconfigurationId: "default", defaultBgpIpAddresses: ["203.0.113.142"], customBgpIpAddresses: ["169.254.21.1"] }] };
        return { ...row, properties: { ...row.properties, bgpSettings } };
      }
      if (row.name === "branch-lng") return { ...row, properties: { ...row.properties, bgpSettings: { asn: 65020, bgpPeeringAddress: "169.254.21.2" } } };
      return row;
    });
    const gateway = collectAzure(rows, { includeInstances: false }).resources.find((resource) => resource.name === "hub-vpngw");
    expect(gateway?.routingPeers).toEqual([{ localInterface: "branch-lng", localAddress: "169.254.21.1", remoteAddress: "169.254.21.2", remoteAs: 65020, localAs: 65515, state: "Connected", up: true }]);
    const withoutBgp = labAzureRows().map(toAzureResource).map((row) => (row.name === "hub-to-branch" ? { ...row, properties: { ...row.properties, enableBgp: false } } : row));
    expect(collectAzure(withoutBgp, { includeInstances: false }).resources.find((resource) => resource.name === "hub-vpngw")?.routingPeers).toBeUndefined();
  });

  it("gives Azure errors as one line, without trace IDs", () => {
    expect(azureErrorText(Object.assign(new Error("The client does not have authorization."), { code: "AuthorizationFailed" }))).toBe("AuthorizationFailed: The client does not have authorization.");
    expect(azureErrorText(new Error("AADSTS700016: Application not found. Trace ID: 1 Correlation ID: 2 Timestamp: 3"))).toBe("AADSTS700016: Application not found.");
  });
});

// --- the SDK adapter, against canned Microsoft responses ------------------------

type Sent = { method: string; host: string; path: string; body: string; authorization: string };

/**
 * An HTTP client that answers like Microsoft Entra ID and Resource Graph. The
 * subscriptions query returns `subscriptions`; a resources query returns the
 * pages in `pages`, one per request, with a $skipToken while more remain.
 */
function cannedAzure(subscriptions: Record<string, unknown>[], pages: Record<string, unknown>[][], options: { throttleFirst?: boolean } = {}) {
  const sent: Sent[] = [];
  let graphCalls = 0;
  const httpClient = {
    async sendRequest(request: { url: string; method: string; body?: unknown; headers: { get(name: string): string | undefined } }) {
      const url = new URL(request.url);
      sent.push({ method: request.method, host: url.host, path: url.pathname, body: String(request.body ?? ""), authorization: request.headers.get("authorization") ?? "" });
      const reply = (status: number, body: unknown, headers: Record<string, string> = {}) => {
        const map = new Map(Object.entries({ "content-type": "application/json", ...headers }));
        return {
          request,
          status,
          bodyAsText: JSON.stringify(body),
          headers: {
            get: (name: string) => map.get(name.toLowerCase()),
            has: (name: string) => map.has(name.toLowerCase()),
            set: (name: string, value: string) => void map.set(name.toLowerCase(), value),
            delete: (name: string) => void map.delete(name.toLowerCase()),
            toJSON: () => Object.fromEntries(map),
            [Symbol.iterator]: () => map[Symbol.iterator](),
          },
        };
      };
      if (url.pathname.endsWith("/oauth2/v2.0/token")) return reply(200, { token_type: "Bearer", expires_in: 3599, ext_expires_in: 3599, access_token: "placeholder-access-token" });
      if (url.pathname === "/providers/Microsoft.ResourceGraph/resources") {
        graphCalls += 1;
        if (options.throttleFirst && graphCalls === 1) return reply(429, { error: { code: "RateLimiting", message: "Too many requests." } }, { "retry-after": "0" });
        const body = JSON.parse(String(request.body)) as { query: string; options?: { $skipToken?: string } };
        if (body.query === AZURE_SUBSCRIPTIONS_QUERY) return reply(200, { totalRecords: subscriptions.length, count: subscriptions.length, resultTruncated: "false", data: subscriptions });
        const index = body.options?.$skipToken ? Number(body.options.$skipToken.replace("page-", "")) - 1 : 0;
        const data = pages[index] ?? [];
        const more = index + 1 < pages.length;
        return reply(200, { totalRecords: data.length, count: data.length, resultTruncated: "false", data, ...(more ? { $skipToken: `page-${index + 2}` } : {}) });
      }
      return reply(404, { error: { code: "NotFound", message: "Not found." } });
    },
  };
  return { httpClient, sent };
}

describe("the Azure SDK adapter", () => {
  it("signs in with the client-credentials flow, retries when throttled, reads every page, and drops key material", async () => {
    const connection = {
      id: ID.vpnConnection,
      name: "hub-to-branch",
      type: "microsoft.network/connections",
      location: "eastus",
      resourceGroup: "rg-hub",
      subscriptionId: SUB,
      properties: { connectionType: "IPsec", sharedKey: LAB_AZURE_PSK },
    };
    const { httpClient, sent } = cannedAzure([{ subscriptionId: SUB, name: "lab-connectivity", state: "Enabled" }], [[connection], [{ ...connection, id: `${ID.vpnConnection}-2`, name: "second" }]], {
      throttleFirst: true,
    });
    const api = azureSdkFactory({ httpClient: httpClient as never })({ cloud: "public", tenantId: LAB_AZURE_TENANT, clientId: LAB_AZURE_CLIENT, clientSecret: LAB_AZURE_SECRET });
    expect(await api.subscriptions()).toEqual([{ id: SUB, name: "lab-connectivity", state: "Enabled" }]);
    const rows = await api.resources(SUB, ["microsoft.network/connections"]);
    expect(rows.map((row) => row.name)).toEqual(["hub-to-branch", "second"]);
    expect(JSON.stringify(rows)).not.toContain(LAB_AZURE_PSK);
    api.close();

    const token = sent.filter((item) => item.path.endsWith("/oauth2/v2.0/token"));
    expect(token).toHaveLength(1);
    expect(token[0]).toMatchObject({ method: "POST", host: "login.microsoftonline.com", path: `/${LAB_AZURE_TENANT}/oauth2/v2.0/token` });
    const form = new URLSearchParams(token[0]!.body);
    expect(form.get("grant_type")).toBe("client_credentials");
    expect(form.get("client_id")).toBe(LAB_AZURE_CLIENT);
    expect(form.get("scope")).toBe("https://management.azure.com/.default");

    const graph = sent.filter((item) => item.host === "management.azure.com");
    expect(graph.map((item) => item.path)).toEqual(Array(4).fill("/providers/Microsoft.ResourceGraph/resources"));
    for (const item of graph) {
      expect(item.method).toBe("POST");
      expect(item.authorization).toBe("Bearer placeholder-access-token");
      expect(item.body).not.toContain(LAB_AZURE_SECRET);
    }
    const bodies = graph.map((item) => JSON.parse(item.body) as { query: string; subscriptions?: string[]; options?: Record<string, unknown> });
    // The throttled request, its retry, then the second page of the resources query.
    expect(bodies[0]).toEqual({ query: AZURE_SUBSCRIPTIONS_QUERY, options: { $top: 1000 } });
    expect(bodies[1]).toEqual(bodies[0]);
    expect(bodies[2]).toEqual({ query: azureResourcesQuery(["microsoft.network/connections"]), subscriptions: [SUB], options: { $top: 1000 } });
    expect(bodies[3]).toEqual({ ...bodies[2], options: { $top: 1000, $skipToken: "page-2" } });
  });

  it("talks only to the hosts of the credential's cloud, with a token for them (#330)", async () => {
    const hosts = { usgovernment: ["login.microsoftonline.us", "management.usgovcloudapi.net"], china: ["login.partner.microsoftonline.cn", "management.chinacloudapi.cn"] } as const;
    for (const cloud of ["usgovernment", "china"] as const) {
      const { httpClient, sent } = cannedAzure([{ subscriptionId: SUB, name: "lab-connectivity", state: "Enabled" }], [[]]);
      const api = azureSdkFactory({ httpClient: httpClient as never })({ cloud, tenantId: LAB_AZURE_TENANT, clientId: LAB_AZURE_CLIENT, clientSecret: LAB_AZURE_SECRET });
      expect(await api.subscriptions()).toHaveLength(1);
      expect(sent.map((item) => item.host)).toEqual(hosts[cloud]);
      expect(sent[0]!.path).toBe(`/${LAB_AZURE_TENANT}/oauth2/v2.0/token`);
      expect(new URLSearchParams(sent[0]!.body).get("scope")).toBe(`https://${hosts[cloud][1]}/.default`);
      expect(sent[1]!.body).not.toContain(LAB_AZURE_SECRET);
    }
    // The guides name every host.
    for (const guide of ["cloud.md", "security.md"]) {
      const doc = readFileSync(new URL(`../../docs/${guide}`, import.meta.url), "utf8");
      for (const { signIn, manager } of Object.values(AZURE_CLOUDS)) for (const host of [signIn, manager]) expect(doc, `docs/${guide} names ${host}`).toContain(`\`${host}\``);
    }
  });

  it("sends only the queries it builds from the types NerdPoll reads", () => {
    expect(azureResourcesQuery(["microsoft.network/virtualnetworks", "microsoft.compute/virtualmachines"])).toBe(
      "Resources | where type in~ ('microsoft.network/virtualnetworks', 'microsoft.compute/virtualmachines') | project id, name, type, location, resourceGroup, subscriptionId, tags, sku, properties | order by id asc",
    );
    expect(() => azureResourcesQuery(["microsoft.keyvault/vaults"])).toThrow("NerdPoll does not read the Azure type microsoft.keyvault/vaults.");
    expect(() => azureResourcesQuery(["microsoft.network/virtualnetworks') | union (Resources"])).toThrow(/does not read/);
    expect(() => azureResourcesQuery([])).toThrow(/does not read/);
    // docs/cloud.md lists every type NerdPoll reads.
    const doc = readFileSync(new URL("../../docs/cloud.md", import.meta.url), "utf8");
    for (const type of AZURE_TYPES) expect(doc, `docs/cloud.md names ${type}`).toContain(`\`${type}\``);
  });
});
