// A fake Azure tenant behind the AzureApi seam, for tests and the lab. Rows
// are written the way Resource Graph returns them and pass through the real
// adapter's toAzureResource, so the key scrubbing under test is the real one.
// Every ID, name, and address is a placeholder: documentation ranges only.
import type { AzureApi, AzureCloud, AzureApiFactory, AzureCredential, AzureType } from "../src/cloud/azure/api.js";
import { toAzureResource } from "../src/cloud/azure/sdk.js";

export const LAB_AZURE_TENANT = "aaaaaaaa-0000-4000-8000-000000000001";
export const LAB_AZURE_GOV_TENANT = "aaaaaaaa-0000-4000-8000-000000000002";
export const LAB_AZURE_CLIENT = "bbbbbbbb-0000-4000-8000-000000000001";
export const LAB_AZURE_SECRET = "placeholder-azure-client-secret-0001";
export const LAB_AZURE_SUBSCRIPTION = "00000000-0000-0000-0000-000000000000";
/** A subscription the lab's credential cannot see. */
export const LAB_AZURE_HIDDEN_SUBSCRIPTION = "00000000-0000-0000-0000-000000000001";
/** A partner's subscription, peered with but never read. */
export const LAB_AZURE_PARTNER_SUBSCRIPTION = "22222222-2222-4222-8222-222222222222";
/** Key material in the fixtures that must never be stored, logged, or returned. */
export const LAB_AZURE_PSK = "placeholder-azure-psk-never-stored-0001";
export const LAB_AZURE_ER_KEY = "placeholder-er-md5-key-never-stored";
export const LAB_AZURE_SERVICE_KEY = "placeholder-er-service-key-never-stored";

type Row = Record<string, unknown>;

export type FakeAzureSubscription = { id: string; name: string; rows: Row[] } | { id: string; name: string; error: { code: string; message: string } };

export type FakeAzureTenant = {
  /** The cloud it is in (#330): another cloud does not know it. The worldwide one when it is left out. */
  cloud?: AzureCloud;
  tenantId: string;
  clientId: string;
  clientSecret: string;
  subscriptions: FakeAzureSubscription[];
};

function azureError(code: string, message: string): Error {
  return Object.assign(new Error(message), { name: "RestError", code });
}

export function fakeAzureFactory(tenants: FakeAzureTenant[], calls: string[] = []): AzureApiFactory {
  return (credential: AzureCredential): AzureApi => {
    const signIn = () => {
      const tenant = tenants.find((item) => item.tenantId === credential.tenantId && (item.cloud ?? "public") === credential.cloud);
      if (!tenant) {
        throw Object.assign(new Error(`ClientSecretCredential authentication failed: AADSTS90002: Tenant '${credential.tenantId}' not found. Trace ID: 0000 Correlation ID: 0000 Timestamp: 2026-01-01 00:00:00Z`), {
          name: "AuthenticationError",
        });
      }
      if (tenant.clientId !== credential.clientId || tenant.clientSecret !== credential.clientSecret) {
        throw Object.assign(
          new Error(
            `ClientSecretCredential authentication failed: AADSTS7000215: Invalid client secret provided. Ensure the secret being sent in the request is the client secret value, not the client secret ID. Trace ID: 0000 Correlation ID: 0000 Timestamp: 2026-01-01 00:00:00Z`,
          ),
          { name: "AuthenticationError" },
        );
      }
      return tenant;
    };
    return {
      async subscriptions() {
        calls.push("subscriptions");
        return signIn().subscriptions.map((item) => ({ id: item.id, name: item.name, state: "Enabled" }));
      },
      async resources(subscriptionId: string, types: readonly AzureType[]) {
        calls.push(`${subscriptionId}:${types.length} types`);
        const subscription = signIn().subscriptions.find((item) => item.id === subscriptionId);
        if (!subscription) throw azureError("AuthorizationFailed", `The client does not have authorization over the subscription '${subscriptionId}'.`);
        if ("error" in subscription) throw azureError(subscription.error.code, subscription.error.message);
        const wanted = new Set<string>(types);
        return subscription.rows.map(toAzureResource).filter((resource) => wanted.has(resource.type));
      },
      close() {},
    };
  };
}

const SUB = LAB_AZURE_SUBSCRIPTION;
const id = (group: string, provider: string, path: string) => `/subscriptions/${SUB}/resourceGroups/${group}/providers/${provider}/${path}`;
const net = (group: string, path: string) => id(group, "Microsoft.Network", path);

export const LAB_AZURE_IDS = {
  hubVnet: net("rg-hub", "virtualNetworks/hub-vnet"),
  spokeVnet: net("rg-app", "virtualNetworks/spoke-app"),
  partnerVnet: `/subscriptions/${LAB_AZURE_PARTNER_SUBSCRIPTION}/resourceGroups/rg-partner/providers/Microsoft.Network/virtualNetworks/partner-vnet`,
  hubManagedVnet: "/subscriptions/cccccccc-0000-4000-8000-000000000001/resourceGroups/RG_core-hub_0001/providers/Microsoft.Network/virtualNetworks/HV_core-hub_0a1b2c3d-0000-4000-8000-000000000001",
  vpnGateway: net("rg-hub", "virtualNetworkGateways/hub-vpngw"),
  erGateway: net("rg-hub", "virtualNetworkGateways/hub-ergw"),
  localGateway: net("rg-hub", "localNetworkGateways/branch-lng"),
  vpnConnection: net("rg-hub", "connections/hub-to-branch"),
  erConnection: net("rg-hub", "connections/hub-to-corp-er"),
  circuit: net("rg-hub", "expressRouteCircuits/corp-er"),
  firewall: net("rg-hub", "azureFirewalls/hub-fw"),
  nat: net("rg-app", "natGateways/app-nat"),
  bastion: net("rg-hub", "bastionHosts/hub-bastion"),
  loadBalancer: net("rg-app", "loadBalancers/app-ilb"),
  appGateway: net("rg-hub", "applicationGateways/app-agw"),
  privateEndpoint: net("rg-app", "privateEndpoints/data-pe"),
  wan: net("rg-wan", "virtualWans/core-wan"),
  hub: net("rg-wan", "virtualHubs/core-hub"),
  routeTable: net("rg-app", "routeTables/app-rt"),
  vm1: id("rg-app", "Microsoft.Compute", "virtualMachines/app-vm-1"),
  vm2: id("rg-app", "Microsoft.Compute", "virtualMachines/app-vm-2"),
} as const;
const ID = LAB_AZURE_IDS;
const subnet = (vnet: string, name: string) => ({ id: `${vnet}/subnets/${name}` });
const pip = (name: string) => ({ id: net("rg-hub", `publicIPAddresses/${name}`) });

function row(resourceId: string, type: string, properties: Row, extra: Row = {}): Row {
  const parts = resourceId.split("/");
  return {
    id: resourceId,
    name: parts[parts.length - 1],
    type,
    location: "eastus",
    resourceGroup: parts[4],
    subscriptionId: SUB,
    tags: {},
    sku: null,
    properties: { provisioningState: "Succeeded", ...properties },
    ...extra,
  };
}

/** The lab's one readable subscription: a hub and spoke with VPN, ExpressRoute, and a Virtual WAN hub. */
export function labAzureRows(): Row[] {
  const publicIps: [string, string][] = [
    ["pip-vpngw", "198.51.100.224"],
    ["pip-fw", "198.51.100.225"],
    ["pip-nat", "198.51.100.226"],
    ["pip-bastion", "198.51.100.227"],
    ["pip-agw", "198.51.100.228"],
  ];
  const nic = (name: string, address: string, at: { id: string }, owner: Row) =>
    row(net("rg-app", `networkInterfaces/${name}`), "microsoft.network/networkinterfaces", {
      ipConfigurations: [{ name: "ipconfig1", properties: { privateIPAddress: address, privateIPAddressVersion: "IPv4", primary: true, subnet: at } }],
      ...owner,
    });
  return [
    row(ID.hubVnet, "microsoft.network/virtualnetworks", {
      addressSpace: { addressPrefixes: ["203.0.113.128/26"] },
      subnets: [
        { ...subnet(ID.hubVnet, "GatewaySubnet"), name: "GatewaySubnet", properties: { addressPrefix: "203.0.113.128/28", provisioningState: "Succeeded" } },
        { ...subnet(ID.hubVnet, "AzureFirewallSubnet"), name: "AzureFirewallSubnet", properties: { addressPrefix: "203.0.113.144/28", provisioningState: "Succeeded" } },
        { ...subnet(ID.hubVnet, "AzureBastionSubnet"), name: "AzureBastionSubnet", properties: { addressPrefix: "203.0.113.160/28", provisioningState: "Succeeded" } },
        {
          ...subnet(ID.hubVnet, "shared"),
          name: "shared",
          properties: { addressPrefix: "203.0.113.176/28", provisioningState: "Succeeded", networkSecurityGroup: { id: net("rg-hub", "networkSecurityGroups/nsg-shared") } },
        },
      ],
      virtualNetworkPeerings: [
        { name: "hub-to-spoke", properties: { peeringState: "Connected", remoteVirtualNetwork: { id: ID.spokeVnet }, allowGatewayTransit: true } },
        { name: "hub-to-partner", properties: { peeringState: "Connected", remoteVirtualNetwork: { id: ID.partnerVnet } } },
        { name: "hub-to-old", properties: { peeringState: "Disconnected", remoteVirtualNetwork: { id: net("rg-old", "virtualNetworks/old-vnet") } } },
      ],
    }),
    row(ID.spokeVnet, "microsoft.network/virtualnetworks", {
      addressSpace: { addressPrefixes: ["203.0.113.192/27", "2001:db8:b::/56"] },
      dhcpOptions: { dnsServers: ["203.0.113.148"] },
      subnets: [
        {
          ...subnet(ID.spokeVnet, "app"),
          name: "app",
          properties: { addressPrefixes: ["203.0.113.192/28", "2001:db8:b:1::/64"], provisioningState: "Succeeded", routeTable: { id: ID.routeTable }, natGateway: { id: ID.nat } },
        },
        { ...subnet(ID.spokeVnet, "data"), name: "data", properties: { addressPrefix: "203.0.113.208/28", provisioningState: "Succeeded" } },
      ],
      virtualNetworkPeerings: [
        { name: "spoke-to-hub", properties: { peeringState: "Connected", remoteVirtualNetwork: { id: ID.hubVnet }, useRemoteGateways: true } },
        { name: "RemoteVnetToHubPeering_0001", properties: { peeringState: "Connected", remoteVirtualNetwork: { id: ID.hubManagedVnet } } },
      ],
    }),
    row(ID.routeTable, "microsoft.network/routetables", {
      subnets: [subnet(ID.spokeVnet, "app")],
      routes: [
        { name: "default-to-fw", properties: { addressPrefix: "0.0.0.0/0", nextHopType: "VirtualAppliance", nextHopIpAddress: "203.0.113.148", provisioningState: "Succeeded" } },
        { name: "hq", properties: { addressPrefix: "192.0.2.0/24", nextHopType: "VirtualNetworkGateway", provisioningState: "Succeeded" } },
      ],
    }),
    ...publicIps.map(([name, address]) => row(pip(name).id, "microsoft.network/publicipaddresses", { ipAddress: address, publicIPAllocationMethod: "Static" })),
    row(ID.vpnGateway, "microsoft.network/virtualnetworkgateways", {
      gatewayType: "Vpn",
      vpnType: "RouteBased",
      sku: { name: "VpnGw2", tier: "VpnGw2" },
      enableBgp: true,
      activeActive: false,
      bgpSettings: { asn: 65515, bgpPeeringAddress: "203.0.113.142" },
      ipConfigurations: [{ name: "default", properties: { subnet: subnet(ID.hubVnet, "GatewaySubnet"), publicIPAddress: pip("pip-vpngw") } }],
      vpnClientConfiguration: { radiusServerSecret: LAB_AZURE_PSK },
    }),
    row(ID.erGateway, "microsoft.network/virtualnetworkgateways", {
      gatewayType: "ExpressRoute",
      sku: { name: "ErGw1AZ", tier: "ErGw1AZ" },
      ipConfigurations: [{ name: "default", properties: { subnet: subnet(ID.hubVnet, "GatewaySubnet") } }],
    }),
    row(ID.localGateway, "microsoft.network/localnetworkgateways", {
      gatewayIpAddress: "198.51.100.1",
      localNetworkAddressSpace: { addressPrefixes: ["198.51.100.0/28"] },
      bgpSettings: { asn: 65020, bgpPeeringAddress: "198.51.100.1" },
    }),
    row(ID.vpnConnection, "microsoft.network/connections", {
      connectionType: "IPsec",
      connectionStatus: "Connected",
      enableBgp: true,
      sharedKey: LAB_AZURE_PSK,
      virtualNetworkGateway1: { id: ID.vpnGateway },
      localNetworkGateway2: { id: ID.localGateway },
    }),
    row(ID.erConnection, "microsoft.network/connections", {
      connectionType: "ExpressRoute",
      connectionStatus: "Connected",
      authorizationKey: LAB_AZURE_ER_KEY,
      virtualNetworkGateway1: { id: ID.erGateway },
      peer: { id: ID.circuit },
    }),
    row(
      ID.circuit,
      "microsoft.network/expressroutecircuits",
      {
        circuitProvisioningState: "Enabled",
        serviceProviderProvisioningState: "Provisioned",
        serviceKey: LAB_AZURE_SERVICE_KEY,
        serviceProviderProperties: { serviceProviderName: "Example Carrier", peeringLocation: "Example Metro", bandwidthInMbps: 1000 },
        peerings: [
          {
            name: "AzurePrivatePeering",
            properties: {
              peeringType: "AzurePrivatePeering",
              azureASN: 12076,
              peerASN: 65030,
              primaryPeerAddressPrefix: "198.51.100.244/30",
              secondaryPeerAddressPrefix: "198.51.100.248/30",
              vlanId: 200,
              state: "Enabled",
              sharedKey: LAB_AZURE_ER_KEY,
            },
          },
        ],
      },
      { sku: { name: "Standard_MeteredData", tier: "Standard", family: "MeteredData" } },
    ),
    row(ID.firewall, "microsoft.network/azurefirewalls", {
      sku: { name: "AZFW_VNet", tier: "Standard" },
      threatIntelMode: "Alert",
      firewallPolicy: { id: net("rg-hub", "firewallPolicies/fw-policy") },
      ipConfigurations: [{ name: "fw-ipconfig", properties: { privateIPAddress: "203.0.113.148", subnet: subnet(ID.hubVnet, "AzureFirewallSubnet"), publicIPAddress: pip("pip-fw") } }],
    }),
    row(ID.nat, "microsoft.network/natgateways", { subnets: [subnet(ID.spokeVnet, "app")], publicIpAddresses: [pip("pip-nat")], idleTimeoutInMinutes: 4 }, { sku: { name: "Standard" } }),
    row(
      ID.bastion,
      "microsoft.network/bastionhosts",
      { dnsName: "bst-0001.bastion.example.com", ipConfigurations: [{ name: "bastion-ipconfig", properties: { subnet: subnet(ID.hubVnet, "AzureBastionSubnet"), publicIPAddress: pip("pip-bastion") } }] },
      { sku: { name: "Basic" } },
    ),
    row(
      ID.loadBalancer,
      "microsoft.network/loadbalancers",
      {
        frontendIPConfigurations: [{ name: "app-frontend", properties: { privateIPAddress: "203.0.113.200", subnet: subnet(ID.spokeVnet, "app") } }],
        backendAddressPools: [{ name: "app-pool" }],
        loadBalancingRules: [{ name: "https" }],
      },
      { sku: { name: "Standard" } },
    ),
    row(ID.appGateway, "microsoft.network/applicationgateways", {
      sku: { name: "Standard_v2", tier: "Standard_v2", capacity: 2 },
      operationalState: "Running",
      gatewayIPConfigurations: [{ name: "agw-ipconfig", properties: { subnet: subnet(ID.hubVnet, "shared") } }],
      frontendIPConfigurations: [
        { name: "public", properties: { publicIPAddress: pip("pip-agw") } },
        { name: "private", properties: { privateIPAddress: "203.0.113.180" } },
      ],
    }),
    row(ID.privateEndpoint, "microsoft.network/privateendpoints", {
      subnet: subnet(ID.spokeVnet, "data"),
      networkInterfaces: [{ id: net("rg-app", "networkInterfaces/data-pe-nic") }],
      privateLinkServiceConnections: [
        {
          name: "data-pe-conn",
          properties: {
            privateLinkServiceId: id("rg-data", "Microsoft.Storage", "storageAccounts/examplestore"),
            groupIds: ["blob"],
            privateLinkServiceConnectionState: { status: "Approved" },
          },
        },
      ],
    }),
    nic("data-pe-nic", "203.0.113.212", subnet(ID.spokeVnet, "data"), { privateEndpoint: { id: ID.privateEndpoint } }),
    nic("app-vm-1-nic", "203.0.113.196", subnet(ID.spokeVnet, "app"), { virtualMachine: { id: ID.vm1 } }),
    nic("app-vm-2-nic", "203.0.113.197", subnet(ID.spokeVnet, "app"), { virtualMachine: { id: ID.vm2 } }),
    row(ID.wan, "microsoft.network/virtualwans", { type: "Standard" }),
    row(ID.hub, "microsoft.network/virtualhubs", {
      addressPrefix: "203.0.113.224/28",
      virtualWan: { id: ID.wan },
      virtualRouterAsn: 65515,
      virtualRouterIps: ["203.0.113.228", "203.0.113.229"],
      routingState: "Provisioned",
      sku: "Standard",
    }),
    row(ID.vm1, "microsoft.compute/virtualmachines", {
      hardwareProfile: { vmSize: "Standard_D2s_v5" },
      storageProfile: { osDisk: { osType: "Linux" } },
      osProfile: { computerName: "app-vm-1", adminPassword: LAB_AZURE_PSK },
      networkProfile: { networkInterfaces: [{ id: net("rg-app", "networkInterfaces/app-vm-1-nic") }] },
      extended: { instanceView: { powerState: { code: "PowerState/running" } } },
    }),
    row(ID.vm2, "microsoft.compute/virtualmachines", {
      hardwareProfile: { vmSize: "Standard_B2s" },
      storageProfile: { osDisk: { osType: "Windows" } },
      osProfile: { computerName: "app-vm-2" },
      networkProfile: { networkInterfaces: [{ id: net("rg-app", "networkInterfaces/app-vm-2-nic") }] },
      extended: { instanceView: { powerState: { code: "PowerState/deallocated" } } },
    }),
  ];
}

/** A tenant in Azure Government (#330), with one subscription. No other cloud knows it. */
export function labAzureGovTenant(): FakeAzureTenant {
  return { cloud: "usgovernment", tenantId: LAB_AZURE_GOV_TENANT, clientId: LAB_AZURE_CLIENT, clientSecret: LAB_AZURE_SECRET, subscriptions: [{ id: "00000000-0000-0000-0000-000000000003", name: "gov-connectivity", rows: [] }] };
}

/** The lab's tenant: one subscription that reads, and one whose reads are refused. */
export function labAzureTenant(): FakeAzureTenant {
  return {
    tenantId: LAB_AZURE_TENANT,
    clientId: LAB_AZURE_CLIENT,
    clientSecret: LAB_AZURE_SECRET,
    subscriptions: [
      { id: SUB, name: "lab-connectivity", rows: labAzureRows() },
      { id: "00000000-0000-0000-0000-000000000002", name: "lab-locked", error: { code: "AuthorizationFailed", message: "The client does not have authorization to perform action 'Microsoft.ResourceGraph/resources/read'." } },
    ],
  };
}
