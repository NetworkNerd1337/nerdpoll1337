import type { Tag } from "@aws-sdk/client-ec2";
import { ipFamily } from "../../discovery/ip.js";
import { awsIkePolicy } from "../ikePolicy.js";
import { addressInSubnet, asNumber, ensureLinkedInterfaces, hostOf, iface, link, parseCidr, routerAddress, upDown } from "../build.js";
import type { CloudResource, CloudRoute, CloudRoutingPeer } from "../model.js";
import type { AwsRegionApi } from "./api.js";

/**
 * Map what AWS reports in one region to NerdPoll's neutral model.
 *
 * - Each VPC is a router device ("VPC router"). Each subnet is one of its
 *   interfaces, holding the subnet's router address (the network address + 1,
 *   which AWS reserves for the VPC router) and, for IPv6, the subnet's prefix.
 *   The interface's VRF is the VPC's name.
 * - Gateways, transit gateways, NAT gateways, VPC endpoints, load balancers,
 *   Network Firewalls, and Direct Connect gateways are devices. EC2 instances
 *   are devices only when the network includes them.
 * - Links are what AWS states: attachments, associations, peerings, tunnels,
 *   and virtual interfaces. A resource in a subnet links to the VPC router on
 *   that subnet's interface. An attachment's interface is named after what it
 *   attaches to: an IGW's interface toward vpc-1 is "vpc-1", and vpc-1's
 *   interface toward the IGW is the IGW's ID.
 * - A far end NerdPoll does not read (a customer gateway, a peer in another
 *   account, a Direct Connect customer router) is an external device.
 *
 * The collector never reads a secret: the VPN connections it gets have their
 * pre-shared keys removed by the SDK adapter (see safeVpnConnection).
 */

export const AWS_VENDOR = "Amazon Web Services";

/** Resource states that mean the resource is gone or going. */
const GONE = new Set(["deleted", "deleting", "failed", "rejected", "expired", "terminated", "shutting-down", "deleted-complete"]);

export type AwsRegionSummary = Record<string, number>;

export type AwsRegionResult = { resources: CloudResource[]; summary: AwsRegionSummary };

function nameTag(tags: Tag[] | undefined): string {
  return tags?.find((tag) => tag.Key === "Name")?.Value?.trim() ?? "";
}

function gone(state: string | undefined): boolean {
  return !!state && GONE.has(state.toLowerCase());
}

/** The first target a route names, as AWS spells it. */
function routeTarget(route: Record<string, unknown>): string {
  for (const key of [
    "GatewayId",
    "NatGatewayId",
    "TransitGatewayId",
    "VpcPeeringConnectionId",
    "EgressOnlyInternetGatewayId",
    "NetworkInterfaceId",
    "InstanceId",
    "LocalGatewayId",
    "CarrierGatewayId",
    "CoreNetworkArn",
  ]) {
    const value = route[key];
    if (typeof value === "string" && value) return value;
  }
  return "";
}

/** Read one region. Throws if any call fails, so a region is either read whole or not at all. */
export async function collectAwsRegion(api: AwsRegionApi, region: string, account: string, options: { includeInstances: boolean }): Promise<AwsRegionResult> {
  const [
    vpcs,
    subnets,
    routeTables,
    internetGateways,
    egressOnly,
    natGateways,
    peerings,
    transitGateways,
    tgwAttachments,
    tgwPeerings,
    vpnGateways,
    vpnConnections,
    customerGateways,
    endpoints,
    loadBalancers,
    firewalls,
    dxConnections,
    dxInterfaces,
    dxGateways,
  ] = await Promise.all([
    api.vpcs(),
    api.subnets(),
    api.routeTables(),
    api.internetGateways(),
    api.egressOnlyInternetGateways(),
    api.natGateways(),
    api.vpcPeeringConnections(),
    api.transitGateways(),
    api.transitGatewayAttachments(),
    api.transitGatewayPeeringAttachments(),
    api.vpnGateways(),
    api.vpnConnections(),
    api.customerGateways(),
    api.vpcEndpoints(),
    api.loadBalancers(),
    api.firewalls(),
    api.directConnectConnections(),
    api.directConnectVirtualInterfaces(),
    api.directConnectGateways(),
  ]);
  const instances = options.includeInstances ? await api.instances() : [];

  const resources = new Map<string, CloudResource>();
  const add = (resource: Omit<CloudResource, "vendor" | "region" | "account" | "details" | "interfaces" | "links" | "managementIp" | "description"> & Partial<CloudResource>) => {
    const full: CloudResource = {
      vendor: AWS_VENDOR,
      region,
      account,
      description: "",
      managementIp: "",
      interfaces: [],
      links: [],
      details: { facts: {}, routes: [] },
      ...resource,
    };
    resources.set(full.resourceId, full);
    return full;
  };

  // VPC routers, with one interface per subnet.
  const vpcName = new Map<string, string>();
  const subnetPrefix = new Map<string, number>();
  for (const vpc of vpcs) {
    if (!vpc.VpcId || gone(vpc.State)) continue;
    const name = nameTag(vpc.Tags) || vpc.VpcId;
    vpcName.set(vpc.VpcId, name);
    const v4 = (vpc.CidrBlockAssociationSet ?? []).filter((item) => !gone(item.CidrBlockState?.State)).map((item) => item.CidrBlock ?? "");
    const v6 = (vpc.Ipv6CidrBlockAssociationSet ?? []).filter((item) => !gone(item.Ipv6CidrBlockState?.State)).map((item) => item.Ipv6CidrBlock ?? "");
    const cidrs = [...new Set([vpc.CidrBlock ?? "", ...v4, ...v6].filter(Boolean))];
    add({
      resourceId: vpc.VpcId,
      name,
      platform: "AWS VPC router",
      model: "VPC",
      role: "router",
      description: `VPC ${vpc.VpcId}${cidrs.length ? `, ${cidrs.join(", ")}` : ""}`,
      account: vpc.OwnerId || account,
      details: {
        facts: {
          "VPC ID": vpc.VpcId,
          "CIDR blocks": cidrs.join(", "),
          "Default VPC": vpc.IsDefault ? "yes" : "no",
          State: vpc.State ?? "",
        },
        routes: [],
      },
    });
  }
  for (const subnet of subnets) {
    if (!subnet.SubnetId || !subnet.VpcId || gone(subnet.State)) continue;
    const router = resources.get(subnet.VpcId);
    if (!router) continue;
    const v4 = routerAddress(subnet.CidrBlock);
    const v6 = (subnet.Ipv6CidrBlockAssociationSet ?? [])
      .filter((item) => !gone(item.Ipv6CidrBlockState?.State))
      .map((item) => parseCidr(item.Ipv6CidrBlock))
      .filter((item): item is { network: string; prefix: number } => item !== null)
      .map((item) => ({ address: item.network, prefix: item.prefix }));
    const parsed = parseCidr(subnet.CidrBlock);
    if (parsed) subnetPrefix.set(subnet.SubnetId, parsed.prefix);
    const label = nameTag(subnet.Tags);
    router.interfaces.push(
      iface(subnet.SubnetId, {
        description: [label, subnet.AvailabilityZone].filter(Boolean).join(", "),
        ipv4: v4 ? [v4] : [],
        ipv6: v6,
        vrf: vpcName.get(subnet.VpcId) ?? "",
        operStatus: upDown(subnet.State === "available"),
      }),
    );
  }
  for (const table of routeTables) {
    const router = table.VpcId ? resources.get(table.VpcId) : undefined;
    if (!router) continue;
    const main = table.Associations?.some((association) => association.Main) ?? false;
    const label = `${nameTag(table.Tags) || table.RouteTableId || "route table"}${main ? " (main)" : ""}`;
    for (const route of table.Routes ?? []) {
      const entry: CloudRoute = {
        table: label,
        destination: route.DestinationCidrBlock || route.DestinationIpv6CidrBlock || route.DestinationPrefixListId || "",
        target: routeTarget(route as Record<string, unknown>),
        state: route.State ?? "",
      };
      router.details.routes.push(entry);
    }
  }

  /** A link from a resource in a subnet to the VPC router, on the subnet's interface. */
  const toSubnet = (resource: CloudResource, localInterface: string, subnetId: string | undefined, vpcId: string | undefined) => {
    if (!subnetId || !vpcId || !resources.has(vpcId)) return;
    resource.links.push(link({ localInterface, remoteResourceId: vpcId, remoteInterface: subnetId }));
  };
  /** A link from a gateway to a VPC it is attached to. */
  const toVpc = (resource: CloudResource, vpcId: string | undefined, state = "") => {
    if (!vpcId || !resources.has(vpcId)) return;
    resource.links.push(link({ localInterface: vpcId, remoteResourceId: vpcId, remoteInterface: resource.resourceId, state }));
  };

  for (const gateway of internetGateways) {
    if (!gateway.InternetGatewayId) continue;
    const resource = add({
      resourceId: gateway.InternetGatewayId,
      name: nameTag(gateway.Tags) || gateway.InternetGatewayId,
      platform: "AWS internet gateway",
      model: "Internet gateway",
      role: "gateway",
      account: gateway.OwnerId || account,
    });
    // An attached internet gateway reports "available", although the SDK's type lists only "attached" and the like.
    for (const attachment of gateway.Attachments ?? []) if (["available", "attached"].includes(String(attachment.State))) toVpc(resource, attachment.VpcId);
  }
  for (const gateway of egressOnly) {
    if (!gateway.EgressOnlyInternetGatewayId) continue;
    const resource = add({
      resourceId: gateway.EgressOnlyInternetGatewayId,
      name: nameTag(gateway.Tags) || gateway.EgressOnlyInternetGatewayId,
      platform: "AWS egress-only internet gateway",
      model: "Egress-only internet gateway",
      role: "gateway",
    });
    for (const attachment of gateway.Attachments ?? []) if (attachment.State === "attached") toVpc(resource, attachment.VpcId);
  }

  for (const nat of natGateways) {
    if (!nat.NatGatewayId || gone(nat.State)) continue;
    const primary = nat.NatGatewayAddresses?.find((address) => address.IsPrimary) ?? nat.NatGatewayAddresses?.[0];
    const prefix = nat.SubnetId ? subnetPrefix.get(nat.SubnetId) : undefined;
    const port = primary?.NetworkInterfaceId || nat.SubnetId || "eni";
    const resource = add({
      resourceId: nat.NatGatewayId,
      name: nameTag(nat.Tags) || nat.NatGatewayId,
      platform: "AWS NAT gateway",
      model: `NAT gateway (${nat.ConnectivityType ?? "public"})`,
      role: "gateway",
      managementIp: primary?.PrivateIp ?? "",
      details: {
        facts: {
          Connectivity: nat.ConnectivityType ?? "public",
          "Public IP": primary?.PublicIp ?? "",
          "Private IP": primary?.PrivateIp ?? "",
          Subnet: nat.SubnetId ?? "",
          State: nat.State ?? "",
        },
        routes: [],
      },
    });
    resource.interfaces.push(
      iface(port, {
        description: primary?.PublicIp ? `public ${primary.PublicIp}` : "",
        ipv4: primary?.PrivateIp && prefix !== undefined ? [{ address: primary.PrivateIp, prefix }] : [],
        vrf: vpcName.get(nat.VpcId ?? "") ?? "",
        operStatus: upDown(nat.State === "available"),
      }),
    );
    toSubnet(resource, port, nat.SubnetId, nat.VpcId);
  }

  for (const endpoint of endpoints) {
    if (!endpoint.VpcEndpointId || gone(endpoint.State)) continue;
    const kind = endpoint.VpcEndpointType ?? "Interface";
    const resource = add({
      resourceId: endpoint.VpcEndpointId,
      name: nameTag(endpoint.Tags) || endpoint.VpcEndpointId,
      platform: "AWS VPC endpoint",
      model: `${kind} endpoint`,
      role: "endpoint",
      description: endpoint.ServiceName ?? "",
      details: { facts: { Service: endpoint.ServiceName ?? "", Type: kind, State: endpoint.State ?? "" }, routes: [] },
    });
    if ((endpoint.SubnetIds ?? []).length === 0) toVpc(resource, endpoint.VpcId, endpoint.State ?? "");
    for (const subnetId of endpoint.SubnetIds ?? []) toSubnet(resource, subnetId, subnetId, endpoint.VpcId);
  }

  for (const balancer of loadBalancers) {
    const id = balancer.LoadBalancerArn;
    if (!id || gone(balancer.State?.Code)) continue;
    const type = balancer.Type ?? "application";
    const resource = add({
      resourceId: id,
      name: balancer.LoadBalancerName || id,
      platform: `AWS ${type === "network" ? "Network" : type === "gateway" ? "Gateway" : "Application"} Load Balancer`,
      model: `${type} load balancer, ${balancer.Scheme ?? "internet-facing"}`,
      role: "load balancer",
      description: balancer.DNSName ?? "",
      details: { facts: { "DNS name": balancer.DNSName ?? "", Scheme: balancer.Scheme ?? "", State: balancer.State?.Code ?? "" }, routes: [] },
    });
    for (const zone of balancer.AvailabilityZones ?? []) toSubnet(resource, zone.SubnetId ?? "", zone.SubnetId, balancer.VpcId);
  }

  for (const { firewall, status } of firewalls) {
    const id = firewall.FirewallArn;
    if (!id) continue;
    const resource = add({
      resourceId: id,
      name: firewall.FirewallName || id,
      platform: "AWS Network Firewall",
      model: "Network Firewall",
      role: "firewall",
      description: firewall.Description ?? "",
      details: { facts: { Status: status?.Status ?? "", Policy: (firewall.FirewallPolicyArn ?? "").split("/").pop() ?? "" }, routes: [] },
    });
    const endpointsBySubnet = new Map(Object.values(status?.SyncStates ?? {}).map((state) => [state.Attachment?.SubnetId ?? "", state.Attachment?.EndpointId ?? ""]));
    for (const mapping of firewall.SubnetMappings ?? []) {
      const port = endpointsBySubnet.get(mapping.SubnetId ?? "") || mapping.SubnetId || "";
      toSubnet(resource, port, mapping.SubnetId, firewall.VpcId);
    }
  }

  for (const instance of instances) {
    if (!instance.InstanceId || gone(instance.State?.Name)) continue;
    const resource = add({
      resourceId: instance.InstanceId,
      name: nameTag(instance.Tags) || instance.InstanceId,
      platform: "AWS EC2 instance",
      model: instance.InstanceType ?? "",
      role: "server",
      managementIp: instance.PrivateIpAddress ?? "",
      details: {
        facts: { "Instance type": instance.InstanceType ?? "", State: instance.State?.Name ?? "", "Availability zone": instance.Placement?.AvailabilityZone ?? "" },
        routes: [],
      },
    });
    for (const eni of instance.NetworkInterfaces ?? []) {
      const port = eni.NetworkInterfaceId ?? "";
      if (!port) continue;
      const prefix = eni.SubnetId ? subnetPrefix.get(eni.SubnetId) : undefined;
      resource.interfaces.push(
        iface(port, {
          description: eni.Description ?? "",
          ipv4: prefix === undefined ? [] : (eni.PrivateIpAddresses ?? []).filter((item) => item.PrivateIpAddress).map((item) => ({ address: item.PrivateIpAddress!, prefix })),
          ipv6: (eni.Ipv6Addresses ?? []).filter((item) => item.Ipv6Address).map((item) => ({ address: item.Ipv6Address!, prefix: 128 })),
          vrf: vpcName.get(eni.VpcId ?? "") ?? "",
          operStatus: upDown(eni.Status === "in-use"),
        }),
      );
      toSubnet(resource, port, eni.SubnetId, eni.VpcId);
    }
  }

  /** Each gateway's Amazon side ASN: the AS of the AWS end of its BGP sessions. */
  const amazonAsn = new Map<string, number | null>();
  const bgpPeer = (resource: CloudResource, peer: CloudRoutingPeer) => (resource.routingPeers ??= []).push(peer);

  // Transit gateways and their attachments.
  for (const tgw of transitGateways) {
    if (!tgw.TransitGatewayId || gone(tgw.State)) continue;
    add({
      resourceId: tgw.TransitGatewayId,
      name: nameTag(tgw.Tags) || tgw.TransitGatewayId,
      platform: "AWS Transit Gateway",
      model: "Transit Gateway",
      role: "router",
      account: tgw.OwnerId || account,
      details: { facts: { "Amazon side ASN": String(tgw.Options?.AmazonSideAsn ?? ""), State: tgw.State ?? "" }, routes: [] },
    });
    amazonAsn.set(tgw.TransitGatewayId, asNumber(tgw.Options?.AmazonSideAsn));
  }
  for (const attachment of tgwAttachments) {
    const tgw = attachment.TransitGatewayId ? resources.get(attachment.TransitGatewayId) : undefined;
    const id = attachment.TransitGatewayAttachmentId;
    if (!tgw || !id || gone(attachment.State)) continue;
    if (attachment.ResourceType === "vpc" && attachment.ResourceId && resources.has(attachment.ResourceId)) {
      tgw.links.push(link({ localInterface: id, remoteResourceId: attachment.ResourceId, remoteInterface: tgw.resourceId, state: attachment.State ?? "" }));
    } else if (attachment.ResourceType === "direct-connect-gateway" && attachment.ResourceId) {
      tgw.links.push(
        link({
          localInterface: id,
          remoteResourceId: attachment.ResourceId,
          remoteInterface: tgw.resourceId,
          remoteName: attachment.ResourceId,
          remotePlatform: "AWS Direct Connect gateway",
          remoteRole: "gateway",
          state: attachment.State ?? "",
        }),
      );
    }
    // VPN attachments are drawn from the VPN connection, with one link per tunnel. Peerings below.
  }
  for (const peering of tgwPeerings) {
    const id = peering.TransitGatewayAttachmentId;
    const requester = peering.RequesterTgwInfo;
    const accepter = peering.AccepterTgwInfo;
    if (!id || gone(peering.State) || !requester?.TransitGatewayId || !accepter?.TransitGatewayId) continue;
    const local = requester.Region === region && resources.has(requester.TransitGatewayId) ? requester : accepter;
    const remote = local === requester ? accepter : requester;
    const tgw = resources.get(local.TransitGatewayId ?? "");
    if (!tgw) continue;
    const ownSide = local === requester ? id : peering.AccepterTransitGatewayAttachmentId || id;
    const otherSide = local === requester ? peering.AccepterTransitGatewayAttachmentId || id : id;
    tgw.links.push(
      link({
        localInterface: ownSide,
        remoteResourceId: remote.TransitGatewayId ?? "",
        remoteInterface: otherSide,
        remoteName: `${remote.TransitGatewayId} (${remote.OwnerId ?? "?"}, ${remote.Region ?? "?"})`,
        remotePlatform: "AWS Transit Gateway",
        remoteRole: "router",
        label: "TGW peering",
        state: peering.State ?? "",
      }),
    );
  }

  // Virtual private gateways, customer gateways, and Site-to-Site VPN tunnels.
  for (const gateway of vpnGateways) {
    if (!gateway.VpnGatewayId || gone(gateway.State)) continue;
    const resource = add({
      resourceId: gateway.VpnGatewayId,
      name: nameTag(gateway.Tags) || gateway.VpnGatewayId,
      platform: "AWS virtual private gateway",
      model: "Virtual private gateway",
      role: "gateway",
      details: { facts: { "Amazon side ASN": String(gateway.AmazonSideAsn ?? ""), State: gateway.State ?? "" }, routes: [] },
    });
    amazonAsn.set(gateway.VpnGatewayId, asNumber(gateway.AmazonSideAsn));
    for (const attachment of gateway.VpcAttachments ?? []) if (attachment.State === "attached") toVpc(resource, attachment.VpcId);
  }
  const customers = new Map(customerGateways.filter((gateway) => !gone(gateway.State)).map((gateway) => [gateway.CustomerGatewayId ?? "", gateway]));
  for (const vpn of vpnConnections) {
    if (!vpn.VpnConnectionId || gone(vpn.State)) continue;
    const gateway = resources.get(vpn.TransitGatewayId || vpn.VpnGatewayId || "");
    const customer = customers.get(vpn.CustomerGatewayId ?? "");
    if (!gateway || !customer) continue;
    const vpnName = nameTag(vpn.Tags) || vpn.VpnConnectionId;
    const tunnels = (vpn.VgwTelemetry ?? []).length > 0 ? vpn.VgwTelemetry! : (vpn.Options?.TunnelOptions ?? []).map((tunnel) => ({ OutsideIpAddress: tunnel.OutsideIpAddress, Status: undefined }));
    const tunnelOptions = vpn.Options?.TunnelOptions ?? [];
    const dynamic = vpn.Options?.StaticRoutesOnly !== true;
    tunnels.forEach((tunnel, index) => {
      const port = `${vpn.VpnConnectionId} tunnel ${index + 1}`;
      const state = (tunnel.Status ?? "").toLowerCase();
      // The tunnel's inside /30: AWS has the first address, the customer gateway the second.
      const option = tunnelOptions.find((item) => item.OutsideIpAddress && item.OutsideIpAddress === tunnel.OutsideIpAddress) ?? tunnelOptions[index];
      const inside = option?.TunnelInsideCidr;
      const awsInside = addressInSubnet(inside, 1);
      const customerInside = addressInSubnet(inside, 2);
      gateway.interfaces.push(
        iface(port, {
          description: `VPN ${vpnName}`,
          ipv4: [...(tunnel.OutsideIpAddress ? [{ address: tunnel.OutsideIpAddress, prefix: 32 }] : []), ...(awsInside ? [awsInside] : [])],
          operStatus: state === "up" ? "up" : state === "down" ? "down" : "",
        }),
      );
      // A VPN with dynamic routing runs BGP inside each tunnel. AWS reports the tunnel's state, not the session's.
      if (dynamic && awsInside && customerInside) {
        bgpPeer(gateway, {
          localInterface: port,
          localAddress: awsInside.address,
          remoteAddress: customerInside.address,
          remoteAs: asNumber(customer.BgpAsn),
          localAs: amazonAsn.get(gateway.resourceId) ?? null,
          state: tunnel.Status ? `tunnel ${state}` : "",
          up: state === "up",
        });
      }
      gateway.links.push(
        link({
          localInterface: port,
          remoteInterface: `tunnel ${index + 1}`,
          remoteName: nameTag(customer.Tags) || customer.IpAddress || customer.CustomerGatewayId || "",
          remotePlatform: `Customer gateway${customer.BgpAsn ? `, BGP AS ${customer.BgpAsn}` : ""}`,
          remoteRole: "router",
          remoteIp: customer.IpAddress ?? "",
          label: "IPsec tunnel",
          state,
          ike: awsIkePolicy(option),
        }),
      );
    });
  }

  // VPC peering, stored on the side NerdPoll reads in this region.
  for (const peering of peerings) {
    const id = peering.VpcPeeringConnectionId;
    const requester = peering.RequesterVpcInfo;
    const accepter = peering.AccepterVpcInfo;
    if (!id || peering.Status?.Code !== "active" || !requester?.VpcId || !accepter?.VpcId) continue;
    const local = resources.has(requester.VpcId) && (requester.Region ?? region) === region ? requester : accepter;
    const remote = local === requester ? accepter : requester;
    const router = resources.get(local.VpcId ?? "");
    if (!router) continue;
    router.links.push(
      link({
        localInterface: id,
        remoteResourceId: remote.VpcId ?? "",
        remoteInterface: id,
        remoteName: `${remote.VpcId} (${remote.OwnerId ?? "?"}, ${remote.Region ?? region})`,
        remotePlatform: "AWS VPC router",
        remoteRole: "router",
        label: "VPC peering",
        state: "active",
      }),
    );
  }

  // Direct Connect: gateways, and each virtual interface as a link to the customer router.
  const connections = new Map(dxConnections.map((connection) => [connection.connectionId ?? "", connection]));
  for (const gateway of dxGateways) {
    if (!gateway.directConnectGatewayId || gone(gateway.directConnectGatewayState)) continue;
    add({
      resourceId: gateway.directConnectGatewayId,
      name: gateway.directConnectGatewayName || gateway.directConnectGatewayId,
      platform: "AWS Direct Connect gateway",
      model: "Direct Connect gateway",
      role: "gateway",
      account: gateway.ownerAccount || account,
      details: { facts: { "Amazon side ASN": String(gateway.amazonSideAsn ?? ""), State: gateway.directConnectGatewayState ?? "" }, routes: [] },
    });
    amazonAsn.set(gateway.directConnectGatewayId, asNumber(gateway.amazonSideAsn));
  }
  for (const vif of dxInterfaces) {
    const id = vif.virtualInterfaceId;
    if (!id || gone(vif.virtualInterfaceState)) continue;
    const owner = resources.get(vif.directConnectGatewayId || vif.virtualGatewayId || "");
    if (!owner) continue;
    const amazon = parseCidr(vif.amazonAddress);
    const customer = parseCidr(vif.customerAddress);
    const connection = connections.get(vif.connectionId ?? "");
    const where = [connection?.location ?? vif.location, connection?.bandwidth].filter(Boolean).join(", ");
    owner.interfaces.push(
      iface(id, {
        description: `${vif.virtualInterfaceName || id}, VLAN ${vif.vlan ?? "?"}${where ? `, ${where}` : ""}`,
        ipv4: amazon && ipFamily(amazon.network) === 4 ? [{ address: amazon.network, prefix: amazon.prefix }] : [],
        ipv6: amazon && ipFamily(amazon.network) === 6 ? [{ address: amazon.network, prefix: amazon.prefix }] : [],
        operStatus: upDown(vif.virtualInterfaceState === "available"),
      }),
    );
    const peerUp = (vif.bgpPeers ?? []).some((peer) => peer.bgpStatus === "up");
    for (const peer of vif.bgpPeers ?? []) {
      const amazonSide = hostOf(peer.amazonAddress) || hostOf(vif.amazonAddress);
      const customerSide = hostOf(peer.customerAddress) || hostOf(vif.customerAddress);
      if (!amazonSide || !customerSide || ipFamily(amazonSide) !== ipFamily(customerSide)) continue;
      bgpPeer(owner, {
        localInterface: id,
        localAddress: amazonSide,
        remoteAddress: customerSide,
        remoteAs: asNumber(peer.asn) ?? asNumber(vif.asn),
        localAs: asNumber(vif.amazonSideAsn) ?? amazonAsn.get(owner.resourceId) ?? null,
        state: peer.bgpStatus ?? "",
        up: peer.bgpStatus === "up",
      });
    }
    owner.links.push(
      link({
        localInterface: id,
        remoteInterface: `VLAN ${vif.vlan ?? "?"}`,
        remoteName: customer?.network ?? `${id} customer router`,
        remotePlatform: `BGP peer${vif.asn ? `, AS ${vif.asn}` : ""}`,
        remoteRole: "router",
        remoteIp: customer?.network ?? "",
        label: `Direct Connect VLAN ${vif.vlan ?? "?"}`,
        state: peerUp ? "up" : (vif.virtualInterfaceState ?? ""),
      }),
    );
  }

  ensureLinkedInterfaces(resources);
  for (const resource of resources.values()) {
    if (resource.platform !== "AWS VPC router") continue;
    for (const port of resource.interfaces) port.vrf ||= resource.name;
  }

  const list = [...resources.values()];
  const count = (platform: string) => list.filter((resource) => resource.platform === platform).length;
  const summary: AwsRegionSummary = {
    VPC: count("AWS VPC router"),
    subnet: list.filter((resource) => resource.platform === "AWS VPC router").reduce((total, resource) => total + resource.interfaces.filter((port) => port.name.startsWith("subnet-")).length, 0),
    "transit gateway": count("AWS Transit Gateway"),
    gateway: list.filter((resource) => resource.role === "gateway").length,
    "VPN tunnel": list.reduce((total, resource) => total + resource.links.filter((entry) => entry.label === "IPsec tunnel").length, 0),
    instance: count("AWS EC2 instance"),
  };
  return { resources: list, summary };
}
