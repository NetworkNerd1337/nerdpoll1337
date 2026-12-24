import { inSubnet, ipFamily, isLocalOnly } from "../../discovery/ip.js";
import { azureIkePolicy } from "../ikePolicy.js";
import { addressInSubnet, asNumber, ensureLinkedInterfaces, iface, link, parseCidr, routerAddress, upDown } from "../build.js";
import type { CloudAddress, CloudInterface, CloudResource, CloudRoutingPeer } from "../model.js";
import type { AzureResource } from "./api.js";

/**
 * Map what Azure Resource Graph reports to NerdPoll's neutral model. All the
 * subscriptions a scan read are mapped together, so a peering between two of
 * them joins the two VNets.
 *
 * - Each VNet is a router device ("VNet router"). Each subnet is one of its
 *   interfaces, holding the address Azure gives the subnet's default gateway
 *   (the network address + 1) and, for IPv6, the subnet's prefix. The VRF of
 *   every interface of a VNet is the VNet's name.
 * - VPN and ExpressRoute gateways, ExpressRoute circuits, Azure Firewalls,
 *   load balancers, application gateways, Bastion hosts, NAT gateways, private
 *   endpoints, and Virtual WAN hubs are devices. Virtual machines are devices
 *   only when the network includes instances.
 * - Links are what Azure states: a resource in a subnet links to the VNet
 *   router on that subnet's interface; a peering joins two VNets; a VNet whose
 *   peering goes to a Virtual WAN hub's managed VNet (HV_<hub>_...) links to
 *   the hub; a connection joins a gateway to a local network gateway (IPsec),
 *   an ExpressRoute circuit, or another gateway (VNet-to-VNet); a circuit's
 *   peering links to the customer's router.
 * - A far end NerdPoll does not read (a local network gateway, a VNet in a
 *   subscription the scan does not read, a customer router) is an external
 *   device.
 *
 * Rows reach the collector with key material already removed (scrubKeys).
 */

export const AZURE_VENDOR = "Microsoft Azure";

export type AzureSummary = Record<string, number>;

export type AzureResult = { resources: CloudResource[]; summaries: Map<string, AzureSummary> };

type Obj = Record<string, unknown>;

const obj = (value: unknown): Obj => (value && typeof value === "object" && !Array.isArray(value) ? (value as Obj) : {});
const arr = (value: unknown): Obj[] => (Array.isArray(value) ? value.map(obj) : []);
const str = (value: unknown): string => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");
/** The resource ID a reference such as { id: "/subscriptions/..." } names, lowercase. */
const ref = (value: unknown): string => str(obj(value).id).toLowerCase();
/** The last segment of a resource ID: the resource's name. */
const lastSegment = (id: string): string => id.split("/").filter(Boolean).pop() ?? id;
/** The subscription a resource ID is in. */
const subscriptionOf = (id: string): string => /\/subscriptions\/([^/]+)/i.exec(id)?.[1]?.toLowerCase() ?? "";
/** A subnet's ID is its VNet's ID followed by /subnets/<name>. */
const vnetOfSubnet = (subnetId: string): string => subnetId.split("/subnets/")[0] ?? "";
/** The last segment of a subnet's ID, lowercase like the ID. collectAzure uses the name the VNet gives. */
const subnetIdName = (subnetId: string): string => subnetId.split("/subnets/")[1] ?? "";

function gone(properties: Obj): boolean {
  return str(properties.provisioningState).toLowerCase() === "deleting";
}

/** Azure's connection status as an interface status. */
function connectionStatus(status: string): "up" | "down" | "" {
  const value = status.toLowerCase();
  if (value === "connected") return "up";
  if (value === "notconnected" || value === "connecting") return "down";
  return "";
}

function joinFacts(values: string[]): string {
  return values.filter(Boolean).join(", ");
}

export function collectAzure(rows: AzureResource[], options: { includeInstances: boolean }): AzureResult {
  const byType = new Map<string, AzureResource[]>();
  for (const row of rows) byType.set(row.type, [...(byType.get(row.type) ?? []), row]);
  const of = (type: string) => byType.get(type) ?? [];

  const resources = new Map<string, CloudResource>();
  const subnetCount = new Map<string, number>();
  const add = (row: AzureResource, fields: Pick<CloudResource, "platform" | "model" | "role"> & Partial<CloudResource>): CloudResource => {
    const resource: CloudResource = {
      resourceId: row.id,
      name: row.name,
      vendor: AZURE_VENDOR,
      description: "",
      account: row.subscriptionId,
      region: row.location,
      managementIp: "",
      interfaces: [],
      links: [],
      details: { facts: {}, routes: [] },
      ...fields,
    };
    resources.set(resource.resourceId, resource);
    return resource;
  };

  const publicIp = new Map<string, string>();
  for (const row of of("microsoft.network/publicipaddresses")) {
    const address = str(row.properties.ipAddress);
    if (address) publicIp.set(row.id, address);
  }
  /** The public addresses some IP configurations name, as /32 or /128 addresses. */
  const publics = (configurations: Obj[]): { ipv4: CloudAddress[]; ipv6: CloudAddress[] } => {
    const found = configurations.map((item) => publicIp.get(ref(obj(item.properties).publicIPAddress)) ?? "").filter(Boolean);
    return {
      ipv4: found.filter((address) => ipFamily(address) === 4).map((address) => ({ address, prefix: 32 })),
      ipv6: found.filter((address) => ipFamily(address) === 6).map((address) => ({ address, prefix: 128 })),
    };
  };

  // Subnets: their prefixes and VNet names, for the addresses of what is in them.
  // Resource IDs are lowercase (toAzureResource), so a subnet's name comes from its VNet, as Azure spells it.
  const subnets = new Map<string, { prefixes: string[]; vnetName: string; name: string }>();
  for (const vnet of of("microsoft.network/virtualnetworks")) {
    for (const subnet of arr(vnet.properties.subnets)) {
      const id = ref(subnet);
      const properties = obj(subnet.properties);
      const list = Array.isArray(properties.addressPrefixes) ? properties.addressPrefixes.map(str) : [];
      const prefixes = [...new Set([str(properties.addressPrefix), ...list].filter(Boolean))];
      if (id) subnets.set(id, { prefixes, vnetName: vnet.name, name: str(subnet.name) || subnetIdName(id) });
    }
  }
  const subnetName = (subnetId: string): string => subnets.get(subnetId)?.name ?? subnetIdName(subnetId);
  /** An address in a subnet, with the subnet's prefix (or a host prefix when the subnet is unknown). */
  const inItsSubnet = (address: string, subnetId: string): CloudAddress => {
    const family = ipFamily(address);
    for (const prefix of subnets.get(subnetId)?.prefixes ?? []) {
      const parsed = parseCidr(prefix);
      if (parsed && ipFamily(parsed.network) === family && inSubnet(address, parsed.network, parsed.prefix)) return { address, prefix: parsed.prefix };
    }
    return { address, prefix: family === 6 ? 128 : 32 };
  };
  const split = (addresses: CloudAddress[]) => ({
    ipv4: addresses.filter((item) => ipFamily(item.address) === 4),
    ipv6: addresses.filter((item) => ipFamily(item.address) === 6),
  });

  /** A link from a resource in a subnet to the VNet router, on the subnet's interface. */
  const toSubnet = (resource: CloudResource, localInterface: string, subnetId: string) => {
    const vnetId = vnetOfSubnet(subnetId);
    if (!subnetId || !resources.has(vnetId)) return;
    resource.links.push(link({ localInterface, remoteResourceId: vnetId, remoteInterface: subnetName(subnetId) }));
  };
  /** An interface on a subnet: its name, the private addresses the configurations give, and the public ones. */
  const subnetInterface = (resource: CloudResource, name: string, subnetId: string, configurations: Obj[], extra: Partial<CloudInterface> = {}) => {
    const privateAddresses = configurations.map((item) => str(obj(item.properties).privateIPAddress)).filter(Boolean);
    const found = publics(configurations);
    const addresses = split([...privateAddresses.map((address) => inItsSubnet(address, subnetId)), ...found.ipv4, ...found.ipv6]);
    const vnetName = subnets.get(subnetId)?.vnetName ?? "";
    resource.interfaces.push(iface(name, { description: joinFacts([subnetName(subnetId), vnetName]), vrf: vnetName, ...addresses, ...extra }));
    if (subnetId) toSubnet(resource, name, subnetId);
    if (!resource.managementIp && privateAddresses[0]) resource.managementIp = privateAddresses[0];
  };
  /** Public addresses that sit on no subnet, on an interface named "public". */
  const publicInterface = (resource: CloudResource, configurations: Obj[]) => {
    const found = publics(configurations);
    if (found.ipv4.length + found.ipv6.length > 0) resource.interfaces.push(iface("public", { description: "Public IP addresses", ...found }));
  };

  // VNet routers, with one interface per subnet.
  for (const vnet of of("microsoft.network/virtualnetworks")) {
    if (gone(vnet.properties)) continue;
    const space = (Array.isArray(obj(vnet.properties.addressSpace).addressPrefixes) ? (obj(vnet.properties.addressSpace).addressPrefixes as unknown[]) : []).map(str).filter(Boolean);
    const dns = Array.isArray(obj(vnet.properties.dhcpOptions).dnsServers) ? (obj(vnet.properties.dhcpOptions).dnsServers as unknown[]).map(str) : [];
    const router = add(vnet, {
      platform: "Azure VNet router",
      model: "VNet",
      role: "router",
      description: `VNet in ${vnet.resourceGroup}${space.length ? `, ${space.join(", ")}` : ""}`,
      details: {
        facts: {
          "Address space": space.join(", "),
          "Resource group": vnet.resourceGroup,
          "DNS servers": dns.length ? dns.join(", ") : "Azure-provided",
        },
        routes: [],
      },
    });
    let count = 0;
    for (const subnet of arr(vnet.properties.subnets)) {
      const id = ref(subnet);
      const properties = obj(subnet.properties);
      const prefixes = subnets.get(id)?.prefixes ?? [];
      const v4 = prefixes.map((prefix) => routerAddress(prefix)).filter((item): item is CloudAddress => item !== null);
      const v6 = prefixes
        .map((prefix) => parseCidr(prefix))
        .filter((item): item is { network: string; prefix: number } => item !== null && ipFamily(item.network) === 6)
        .map((item) => ({ address: item.network, prefix: item.prefix }));
      const nsg = ref(properties.networkSecurityGroup);
      const state = str(properties.provisioningState).toLowerCase();
      router.interfaces.push(
        iface(subnetName(id), {
          description: joinFacts([prefixes.join(", "), nsg ? `NSG ${lastSegment(nsg)}` : ""]),
          ipv4: v4,
          ipv6: v6,
          vrf: vnet.name,
          operStatus: state ? upDown(state === "succeeded") : "",
        }),
      );
      count += 1;
    }
    subnetCount.set(vnet.subscriptionId, (subnetCount.get(vnet.subscriptionId) ?? 0) + count);
  }

  // Virtual WAN hubs.
  const wanName = new Map(of("microsoft.network/virtualwans").map((row) => [row.id, row.name]));
  const hubs: CloudResource[] = [];
  for (const hub of of("microsoft.network/virtualhubs")) {
    if (gone(hub.properties)) continue;
    const prefix = str(hub.properties.addressPrefix);
    const parsed = parseCidr(prefix);
    const routerIps = (Array.isArray(hub.properties.virtualRouterIps) ? hub.properties.virtualRouterIps : []).map(str).filter(Boolean);
    const wanId = ref(hub.properties.virtualWan);
    const resource = add(hub, {
      platform: "Azure Virtual WAN hub",
      model: str(hub.properties.sku) || "Virtual hub",
      role: "router",
      description: `Virtual WAN hub${prefix ? `, ${prefix}` : ""}`,
      details: {
        facts: {
          "Virtual WAN": wanName.get(wanId) ?? (wanId ? lastSegment(wanId) : ""),
          "Address prefix": prefix,
          "Router ASN": str(hub.properties.virtualRouterAsn),
          "Routing state": str(hub.properties.routingState),
          "VPN gateway": ref(hub.properties.vpnGateway) ? lastSegment(ref(hub.properties.vpnGateway)) : "",
          "ExpressRoute gateway": ref(hub.properties.expressRouteGateway) ? lastSegment(ref(hub.properties.expressRouteGateway)) : "",
        },
        routes: [],
      },
    });
    resource.interfaces.push(
      iface("hub router", {
        description: prefix,
        ipv4: routerIps.filter((address) => ipFamily(address) === 4).map((address) => ({ address, prefix: parsed?.prefix ?? 32 })),
        vrf: hub.name,
      }),
    );
    hubs.push(resource);
  }

  // VNet peerings, and connections to Virtual WAN hubs.
  for (const vnet of of("microsoft.network/virtualnetworks")) {
    const router = resources.get(vnet.id);
    if (!router) continue;
    for (const peering of arr(vnet.properties.virtualNetworkPeerings)) {
      const properties = obj(peering.properties);
      const state = str(properties.peeringState);
      if (state.toLowerCase() !== "connected") continue;
      const remoteId = ref(properties.remoteVirtualNetwork);
      if (!remoteId) continue;
      const remoteName = lastSegment(remoteId);
      const hub = hubs.find((item) => remoteName.toLowerCase().startsWith(`hv_${item.name.toLowerCase()}_`));
      if (hub) {
        router.links.push(link({ localInterface: `hub ${hub.name}`, remoteResourceId: hub.resourceId, remoteInterface: vnet.name, label: "hub connection", state }));
        continue;
      }
      const remoteSubscription = subscriptionOf(remoteId);
      router.links.push(
        link({
          localInterface: `peering ${remoteName}`,
          remoteResourceId: remoteId,
          remoteInterface: `peering ${vnet.name}`,
          remoteName: remoteSubscription && remoteSubscription !== vnet.subscriptionId ? `${remoteName} (${remoteSubscription})` : remoteName,
          remotePlatform: "Azure VNet",
          remoteRole: "router",
          label: "VNet peering",
          state,
        }),
      );
    }
  }

  // Route tables: their routes on the routers of the VNets whose subnets use them.
  for (const table of of("microsoft.network/routetables")) {
    const vnetIds = new Set(arr(table.properties.subnets).map((subnet) => vnetOfSubnet(ref(subnet))));
    for (const vnetId of vnetIds) {
      const router = resources.get(vnetId);
      if (!router) continue;
      for (const route of arr(table.properties.routes)) {
        const properties = obj(route.properties);
        const hop = str(properties.nextHopType);
        const address = str(properties.nextHopIpAddress);
        router.details.routes.push({
          table: table.name,
          destination: str(properties.addressPrefix),
          target: address ? `${hop} ${address}` : hop,
          state: str(properties.provisioningState),
        });
      }
    }
  }

  // Network interfaces: given to the virtual machine or private endpoint they belong to.
  const nicsOf = new Map<string, AzureResource[]>();
  for (const nic of of("microsoft.network/networkinterfaces")) {
    const owner = ref(nic.properties.virtualMachine) || ref(nic.properties.privateEndpoint);
    if (owner) nicsOf.set(owner, [...(nicsOf.get(owner) ?? []), nic]);
  }
  const addNics = (resource: CloudResource) => {
    for (const nic of nicsOf.get(resource.resourceId) ?? []) {
      const configurations = arr(nic.properties.ipConfigurations);
      const subnetId = configurations.map((item) => ref(obj(item.properties).subnet)).find(Boolean) ?? "";
      subnetInterface(resource, nic.name, subnetId, configurations, { operStatus: "" });
    }
  };

  // NAT gateways.
  for (const nat of of("microsoft.network/natgateways")) {
    if (gone(nat.properties)) continue;
    const resource = add(nat, {
      platform: "Azure NAT gateway",
      model: str(nat.sku.name) || "NAT gateway",
      role: "gateway",
      description: `NAT gateway in ${nat.resourceGroup}`,
    });
    for (const subnet of arr(nat.properties.subnets)) subnetInterface(resource, subnetName(ref(subnet)), ref(subnet), []);
    const addresses = arr(nat.properties.publicIpAddresses)
      .map((item) => publicIp.get(ref(item)) ?? "")
      .filter(Boolean);
    if (addresses.length) resource.interfaces.push(iface("public", { description: "Public IP addresses", ...split(addresses.map((address) => ({ address, prefix: ipFamily(address) === 6 ? 128 : 32 }))) }));
    resource.details.facts = { "Public IPs": addresses.join(", "), "Idle timeout": nat.properties.idleTimeoutInMinutes ? `${str(nat.properties.idleTimeoutInMinutes)} min` : "" };
  }

  /** A VPN gateway's BGP settings: its AS, its default BGP addresses, and its custom APIPA (169.254.x) addresses. */
  const gatewayBgp = new Map<string, { asn: number | null; addresses: string[]; apipa: string[] }>();
  const bgpPeer = (resource: CloudResource, peer: CloudRoutingPeer) => (resource.routingPeers ??= []).push(peer);

  // VPN and ExpressRoute gateways.
  for (const gateway of of("microsoft.network/virtualnetworkgateways")) {
    if (gone(gateway.properties)) continue;
    const kind = str(gateway.properties.gatewayType);
    const bgp = obj(gateway.properties.bgpSettings);
    const sku = obj(gateway.properties.sku);
    const express = kind.toLowerCase() === "expressroute";
    const resource = add(gateway, {
      platform: express ? "Azure ExpressRoute gateway" : "Azure VPN gateway",
      model: str(sku.name) || kind,
      role: "gateway",
      description: `${express ? "ExpressRoute" : "VPN"} gateway in ${gateway.resourceGroup}`,
      details: {
        facts: {
          Type: kind,
          "VPN type": express ? "" : str(gateway.properties.vpnType),
          SKU: str(sku.name),
          "BGP AS": str(bgp.asn),
          "BGP peering address": str(bgp.bgpPeeringAddress),
          "Active-active": gateway.properties.activeActive === true ? "yes" : "no",
        },
        routes: [],
      },
    });
    const configurations = arr(gateway.properties.ipConfigurations);
    const subnetId = configurations.map((item) => ref(obj(item.properties).subnet)).find(Boolean) ?? "";
    const bgpAddresses = str(bgp.bgpPeeringAddress)
      .split(",")
      .map((item) => item.trim())
      .filter((item) => ipFamily(item) !== 0);
    gatewayBgp.set(resource.resourceId, {
      asn: asNumber(bgp.asn),
      addresses: bgpAddresses,
      apipa: arr(bgp.bgpPeeringAddresses)
        .flatMap((entry) => (Array.isArray(entry.customBgpIpAddresses) ? entry.customBgpIpAddresses.map(str) : []))
        .filter((address) => ipFamily(address) !== 0),
    });
    if (subnetId) {
      resource.interfaces.push(
        iface(subnetName(subnetId), {
          description: joinFacts([subnetName(subnetId), subnets.get(subnetId)?.vnetName ?? ""]),
          vrf: subnets.get(subnetId)?.vnetName ?? "",
          ...split(bgpAddresses.map((address) => inItsSubnet(address, subnetId))),
        }),
      );
      toSubnet(resource, subnetName(subnetId), subnetId);
      if (bgpAddresses[0]) resource.managementIp = bgpAddresses[0];
    }
    publicInterface(resource, configurations);
  }

  // ExpressRoute circuits, with one interface per peering and path.
  for (const circuit of of("microsoft.network/expressroutecircuits")) {
    if (gone(circuit.properties)) continue;
    const provider = obj(circuit.properties.serviceProviderProperties);
    const resource = add(circuit, {
      platform: "Azure ExpressRoute circuit",
      model: str(circuit.sku.name) || "ExpressRoute",
      role: "gateway",
      description: joinFacts([`ExpressRoute circuit in ${circuit.resourceGroup}`, str(provider.serviceProviderName), str(provider.peeringLocation)]),
      details: {
        facts: {
          Provider: str(provider.serviceProviderName),
          "Peering location": str(provider.peeringLocation),
          Bandwidth: provider.bandwidthInMbps ? `${str(provider.bandwidthInMbps)} Mbps` : "",
          "Circuit state": str(circuit.properties.circuitProvisioningState),
          "Provider state": str(circuit.properties.serviceProviderProvisioningState),
          SKU: str(circuit.sku.name),
        },
        routes: [],
      },
    });
    for (const peering of arr(circuit.properties.peerings)) {
      const properties = obj(peering.properties);
      const type = str(properties.peeringType) || str(peering.name);
      const vlan = str(properties.vlanId) || "?";
      const enabled = str(properties.state).toLowerCase() === "enabled";
      for (const [path, prefixKey] of [
        ["primary", "primaryPeerAddressPrefix"],
        ["secondary", "secondaryPeerAddressPrefix"],
      ] as const) {
        const prefix = str(properties[prefixKey]);
        // In each /30, the customer's router has the first address and Microsoft's the second.
        const customer = addressInSubnet(prefix, 1);
        const microsoft = addressInSubnet(prefix, 2);
        if (!customer || !microsoft) continue;
        const name = `${type} ${path}`;
        resource.interfaces.push(iface(name, { description: joinFacts([`VLAN ${vlan}`, properties.azureASN ? `AS ${str(properties.azureASN)}` : ""]), ipv4: [microsoft], operStatus: upDown(enabled) }));
        resource.links.push(
          link({
            localInterface: name,
            remoteInterface: `VLAN ${vlan}`,
            remoteName: customer.address,
            remotePlatform: `BGP peer${properties.peerASN ? `, AS ${str(properties.peerASN)}` : ""}`,
            remoteRole: "router",
            remoteIp: customer.address,
            label: `ExpressRoute VLAN ${vlan}`,
            state: str(properties.state),
          }),
        );
        // Azure reports whether the peering is enabled, not whether its BGP session is established.
        bgpPeer(resource, {
          localInterface: name,
          localAddress: microsoft.address,
          remoteAddress: customer.address,
          remoteAs: asNumber(properties.peerASN),
          localAs: asNumber(properties.azureASN),
          state: str(properties.state),
          up: enabled,
        });
      }
    }
  }

  // Connections: IPsec to a local network gateway, ExpressRoute to a circuit, VNet-to-VNet to another gateway.
  const localGateways = new Map(of("microsoft.network/localnetworkgateways").map((row) => [row.id, row]));
  for (const connection of of("microsoft.network/connections")) {
    const properties = connection.properties;
    const owner = resources.get(ref(properties.virtualNetworkGateway1));
    if (!owner || gone(properties)) continue;
    const type = str(properties.connectionType).toLowerCase();
    const status = str(properties.connectionStatus);
    const operStatus = connectionStatus(status);
    if (type === "ipsec") {
      const lngId = ref(properties.localNetworkGateway2);
      if (!lngId) continue;
      const lng = localGateways.get(lngId);
      const name = lng?.name ?? lastSegment(lngId);
      const lngProperties = lng?.properties ?? {};
      const asn = str(obj(lngProperties.bgpSettings).asn);
      owner.interfaces.push(iface(name, { description: joinFacts([connection.name, "IPsec", properties.enableBgp === true ? "BGP" : ""]), operStatus }));
      owner.links.push(
        link({
          localInterface: name,
          remoteResourceId: lngId,
          remoteInterface: owner.name,
          remoteName: name,
          remotePlatform: `Local network gateway${asn ? `, BGP AS ${asn}` : ""}`,
          remoteRole: "router",
          remoteIp: str(lngProperties.gatewayIpAddress),
          label: "IPsec tunnel",
          state: status,
          ike: azureIkePolicy(properties.connectionProtocol, properties.ipsecPolicies),
        }),
      );
      // BGP over the tunnel: the gateway's addresses to the local network gateway's. A peer on an APIPA
      // address (169.254.x) talks to the gateway's custom APIPA addresses. Azure reports the connection's
      // status, not the session's.
      const settings = gatewayBgp.get(owner.resourceId);
      const peerAddress = str(obj(lngProperties.bgpSettings).bgpPeeringAddress).trim();
      if (properties.enableBgp === true && settings && ipFamily(peerAddress) !== 0) {
        const locals = (isLocalOnly(peerAddress) ? settings.apipa : settings.addresses).filter((address) => ipFamily(address) === ipFamily(peerAddress));
        for (const localAddress of locals) {
          bgpPeer(owner, { localInterface: name, localAddress, remoteAddress: peerAddress, remoteAs: asNumber(asn), localAs: settings.asn, state: status, up: operStatus === "up" });
        }
      }
    } else if (type === "expressroute") {
      const circuitId = ref(properties.peer);
      if (!circuitId) continue;
      const name = resources.get(circuitId)?.name ?? lastSegment(circuitId);
      owner.interfaces.push(iface(name, { description: joinFacts([connection.name, "ExpressRoute"]), operStatus }));
      owner.links.push(
        link({
          localInterface: name,
          remoteResourceId: circuitId,
          remoteInterface: owner.name,
          remoteName: name,
          remotePlatform: "Azure ExpressRoute circuit",
          remoteRole: "gateway",
          label: "ExpressRoute",
          state: status,
        }),
      );
    } else if (type === "vnet2vnet") {
      const otherId = ref(properties.virtualNetworkGateway2);
      if (!otherId) continue;
      const name = resources.get(otherId)?.name ?? lastSegment(otherId);
      owner.interfaces.push(iface(name, { description: joinFacts([connection.name, "VNet-to-VNet"]), operStatus }));
      owner.links.push(
        link({ localInterface: name, remoteResourceId: otherId, remoteInterface: owner.name, remoteName: name, remotePlatform: "Azure VPN gateway", remoteRole: "gateway", label: "VNet-to-VNet", state: status }),
      );
    }
  }

  // Azure Firewalls.
  for (const firewall of of("microsoft.network/azurefirewalls")) {
    if (gone(firewall.properties)) continue;
    const sku = obj(firewall.properties.sku);
    const policy = ref(firewall.properties.firewallPolicy);
    const resource = add(firewall, {
      platform: "Azure Firewall",
      model: str(sku.tier) || "Azure Firewall",
      role: "firewall",
      description: `Azure Firewall in ${firewall.resourceGroup}`,
      details: {
        facts: { Tier: str(sku.tier), "Threat intelligence": str(firewall.properties.threatIntelMode), Policy: policy ? lastSegment(policy) : "" },
        routes: [],
      },
    });
    const configurations = arr(firewall.properties.ipConfigurations);
    for (const configuration of configurations) {
      const subnetId = ref(obj(configuration.properties).subnet);
      if (subnetId) subnetInterface(resource, subnetName(subnetId), subnetId, [{ properties: { privateIPAddress: obj(configuration.properties).privateIPAddress } }]);
    }
    publicInterface(resource, configurations);
  }

  // Load balancers: one interface per frontend.
  for (const balancer of of("microsoft.network/loadbalancers")) {
    if (gone(balancer.properties)) continue;
    const frontends = arr(balancer.properties.frontendIPConfigurations);
    const resource = add(balancer, {
      platform: "Azure Load Balancer",
      model: str(balancer.sku.name) || "Load Balancer",
      role: "load balancer",
      description: `Load balancer in ${balancer.resourceGroup}`,
      details: {
        facts: {
          SKU: str(balancer.sku.name),
          Frontends: String(frontends.length),
          "Backend pools": String(arr(balancer.properties.backendAddressPools).length),
          Rules: String(arr(balancer.properties.loadBalancingRules).length),
        },
        routes: [],
      },
    });
    for (const frontend of frontends) {
      const subnetId = ref(obj(frontend.properties).subnet);
      const name = str(frontend.name) || "frontend";
      if (subnetId) subnetInterface(resource, name, subnetId, [frontend]);
      else {
        const found = publics([frontend]);
        resource.interfaces.push(iface(name, { description: "Public frontend", ...found }));
      }
    }
  }

  // Application gateways.
  for (const gateway of of("microsoft.network/applicationgateways")) {
    if (gone(gateway.properties)) continue;
    const sku = obj(gateway.properties.sku);
    const resource = add(gateway, {
      platform: "Azure Application Gateway",
      model: str(sku.name) || "Application Gateway",
      role: "load balancer",
      description: `Application gateway in ${gateway.resourceGroup}`,
      details: {
        facts: { SKU: str(sku.name), Tier: str(sku.tier), Capacity: str(sku.capacity), State: str(gateway.properties.operationalState) },
        routes: [],
      },
    });
    const frontends = arr(gateway.properties.frontendIPConfigurations);
    const subnetId = arr(gateway.properties.gatewayIPConfigurations)
      .map((item) => ref(obj(item.properties).subnet))
      .find(Boolean);
    if (subnetId) {
      subnetInterface(
        resource,
        subnetName(subnetId),
        subnetId,
        frontends.filter((item) => str(obj(item.properties).privateIPAddress)).map((item) => ({ properties: { privateIPAddress: obj(item.properties).privateIPAddress } })),
        { operStatus: str(gateway.properties.operationalState) ? upDown(str(gateway.properties.operationalState).toLowerCase() === "running") : "" },
      );
    }
    publicInterface(resource, frontends);
  }

  // Bastion hosts.
  for (const bastion of of("microsoft.network/bastionhosts")) {
    if (gone(bastion.properties)) continue;
    const resource = add(bastion, {
      platform: "Azure Bastion",
      model: str(bastion.sku.name) || "Bastion",
      role: "gateway",
      description: `Bastion host in ${bastion.resourceGroup}`,
      details: { facts: { SKU: str(bastion.sku.name), "DNS name": str(bastion.properties.dnsName) }, routes: [] },
    });
    const configurations = arr(bastion.properties.ipConfigurations);
    const subnetId = configurations.map((item) => ref(obj(item.properties).subnet)).find(Boolean);
    if (subnetId) subnetInterface(resource, subnetName(subnetId), subnetId, []);
    publicInterface(resource, configurations);
  }

  // Private endpoints: their address comes from their network interface.
  for (const endpoint of of("microsoft.network/privateendpoints")) {
    if (gone(endpoint.properties)) continue;
    const connections = [...arr(endpoint.properties.privateLinkServiceConnections), ...arr(endpoint.properties.manualPrivateLinkServiceConnections)];
    const target = connections.map((item) => obj(item.properties)).find((item) => str(item.privateLinkServiceId));
    const targetId = target ? str(target.privateLinkServiceId).toLowerCase() : "";
    const groups = target && Array.isArray(target.groupIds) ? target.groupIds.map(str).join(", ") : "";
    const resource = add(endpoint, {
      platform: "Azure private endpoint",
      model: "Private endpoint",
      role: "endpoint",
      description: `Private endpoint in ${endpoint.resourceGroup}${targetId ? ` to ${lastSegment(targetId)}` : ""}`,
      details: {
        facts: {
          "Connects to": joinFacts([targetId ? lastSegment(targetId) : "", groups]),
          Status: target ? str(obj(target.privateLinkServiceConnectionState).status) : "",
        },
        routes: [],
      },
    });
    addNics(resource);
    const subnetId = ref(endpoint.properties.subnet);
    if (resource.interfaces.length === 0 && subnetId) subnetInterface(resource, subnetName(subnetId), subnetId, []);
  }

  // Virtual machines, when the network includes instances.
  const vmCount = new Map<string, number>();
  if (options.includeInstances) {
    for (const vm of of("microsoft.compute/virtualmachines")) {
      if (gone(vm.properties)) continue;
      const size = str(obj(vm.properties.hardwareProfile).vmSize);
      const os = str(obj(obj(vm.properties.storageProfile).osDisk).osType);
      const power = str(obj(obj(obj(vm.properties.extended).instanceView).powerState).code).replace(/^PowerState\//i, "");
      const resource = add(vm, {
        platform: "Azure virtual machine",
        model: size || "Virtual machine",
        role: "server",
        description: joinFacts([`${os || "Virtual machine"} in ${vm.resourceGroup}`, size]),
        details: {
          facts: { Size: size, OS: os, "Power state": power, "Computer name": str(obj(vm.properties.osProfile).computerName) },
          routes: [],
        },
      });
      addNics(resource);
      const running = power ? power.toLowerCase() === "running" : undefined;
      if (running !== undefined) for (const port of resource.interfaces) port.operStatus = upDown(running);
      vmCount.set(vm.subscriptionId, (vmCount.get(vm.subscriptionId) ?? 0) + 1);
    }
  }

  ensureLinkedInterfaces(resources);
  for (const resource of resources.values()) {
    if (resource.platform !== "Azure VNet router") continue;
    for (const port of resource.interfaces) port.vrf ||= resource.name;
  }

  const list = [...resources.values()];
  const summaries = new Map<string, AzureSummary>();
  for (const subscription of new Set(list.map((resource) => resource.account))) {
    const mine = list.filter((resource) => resource.account === subscription);
    const count = (platform: string) => mine.filter((resource) => resource.platform === platform).length;
    summaries.set(subscription, {
      VNet: count("Azure VNet router"),
      subnet: subnetCount.get(subscription) ?? 0,
      gateway: mine.filter((resource) => resource.role === "gateway" && resource.platform !== "Azure ExpressRoute circuit").length,
      "ExpressRoute circuit": count("Azure ExpressRoute circuit"),
      "VPN connection": mine.reduce((total, resource) => total + resource.links.filter((entry) => entry.label === "IPsec tunnel").length, 0),
      "virtual machine": vmCount.get(subscription) ?? 0,
    });
  }
  return { resources: list, summaries };
}
