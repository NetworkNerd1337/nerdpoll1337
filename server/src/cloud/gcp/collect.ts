import { inSubnet, ipFamily } from "../../discovery/ip.js";
import { gcpIkePolicy } from "../ikePolicy.js";
import { ensureLinkedInterfaces, iface, link, parseCidr, routerAddress, upDown } from "../build.js";
import type { CloudAddress, CloudInterface, CloudResource, CloudRoutingPeer } from "../model.js";
import type { GcpItem, GcpList } from "./api.js";

/**
 * Map what the Compute Engine API reports to NerdPoll's neutral model. All the
 * projects a scan read are mapped together, so a peering between two of them
 * joins the two VPC networks.
 *
 * - Each VPC network is a router device ("GCP VPC router"). Each subnet is one
 *   of its interfaces, named <region>/<subnet>, holding the subnet's gateway
 *   address and, for IPv6, the subnet's prefix. The VRF of every interface of
 *   a VPC network is the network's name.
 * - Cloud Routers, HA and Classic VPN gateways, VLAN attachments (Cloud
 *   Interconnect), and forwarding rules are devices. VM instances are devices
 *   only when the network includes instances. A Cloud Router's BGP sessions
 *   are its routing peers, with the state routers.getRouterStatus reports.
 * - Links are what GCP states: a resource in a subnet links to the VPC router
 *   on that subnet's interface; a Cloud Router or VPN gateway links to its VPC
 *   network; an active peering joins two VPC networks; a VPN tunnel joins its
 *   gateway to the peer GCP gateway or to the external VPN gateway; a Cloud
 *   Router interface links to the tunnel or VLAN attachment it uses; a VLAN
 *   attachment links to the customer's router.
 * - A far end NerdPoll does not read (an external VPN gateway, a VPC network
 *   in a project the scan does not read, a customer router) is an external
 *   device.
 *
 * Items reach the collector with key material already removed (scrubKeys):
 * a tunnel's shared secret and an attachment's pairing key never get here.
 */

export const GCP_VENDOR = "Google Cloud";

export type GcpSummary = Record<string, number>;

export type GcpResult = { resources: CloudResource[]; summaries: Map<string, GcpSummary> };

/** What a scan read in one project: each list, and each Cloud Router's status by the router's ID. */
export type GcpProjectData = { project: string; items: Partial<Record<GcpList, GcpItem[]>>; routerStatus: Map<string, GcpItem> };

type Obj = Record<string, unknown>;

const obj = (value: unknown): Obj => (value && typeof value === "object" && !Array.isArray(value) ? (value as Obj) : {});
const arr = (value: unknown): Obj[] => (Array.isArray(value) ? value.map(obj) : []);
const str = (value: unknown): string => (typeof value === "string" ? value : typeof value === "number" || typeof value === "bigint" ? String(value) : "");
const strs = (value: unknown): string[] => (Array.isArray(value) ? value.map(str).filter(Boolean) : []);

/**
 * A resource's ID: its self link from "projects/" on, such as
 * projects/example-project/regions/us-central1/routers/cr-1. Every reference
 * in the API is a full URL; this form is the same whichever host spelled it.
 */
export function gcpId(url: unknown): string {
  return /(?:^|\/)(projects\/[^?#]+)/.exec(str(url))?.[1]?.replace(/\/+$/, "") ?? "";
}
/** The last segment of an ID or URL: the resource's name. */
const lastSegment = (value: unknown): string => str(value).split("/").filter(Boolean).pop() ?? "";
/** The project an ID is in. */
const projectOf = (id: string): string => /^projects\/([^/]+)/.exec(id)?.[1] ?? "";

function joinFacts(values: string[]): string {
  return values.filter(Boolean).join(", ");
}

/** An address with a prefix, such as 169.254.0.1/30, as an interface address. */
function hostWithPrefix(value: string): CloudAddress | null {
  const parsed = parseCidr(value);
  return parsed ? { address: parsed.network, prefix: parsed.prefix } : null;
}

/** A plain address, with a host prefix. */
function host(address: string): CloudAddress[] {
  const family = ipFamily(address);
  return family ? [{ address, prefix: family === 6 ? 128 : 32 }] : [];
}

function split(addresses: CloudAddress[]): Pick<CloudInterface, "ipv4" | "ipv6"> {
  return { ipv4: addresses.filter((item) => ipFamily(item.address) === 4), ipv6: addresses.filter((item) => ipFamily(item.address) === 6) };
}

export function collectGcp(projects: GcpProjectData[], options: { includeInstances: boolean }): GcpResult {
  const resources = new Map<string, CloudResource>();
  const counts = new Map<string, GcpSummary>();
  const bump = (project: string, noun: string) => {
    const summary = counts.get(project) ?? {};
    summary[noun] = (summary[noun] ?? 0) + 1;
    counts.set(project, summary);
  };
  /** Every item of a list across the projects, each with the project that listed it. */
  const all = (list: GcpList): { project: string; item: Obj }[] => projects.flatMap((data) => (data.items[list] ?? []).map((item) => ({ project: data.project, item: obj(item) })));
  const statusOf = new Map(projects.flatMap((data) => [...data.routerStatus.entries()]));

  const add = (item: Obj, project: string, fields: Pick<CloudResource, "platform" | "model" | "role"> & Partial<CloudResource>): CloudResource | null => {
    const resourceId = gcpId(item.selfLink);
    if (!resourceId) return null;
    const resource: CloudResource = {
      resourceId,
      name: str(item.name) || lastSegment(resourceId),
      vendor: GCP_VENDOR,
      description: "",
      account: project,
      region: lastSegment(item.region) || lastSegment(item.zone) || "global",
      managementIp: "",
      interfaces: [],
      links: [],
      details: { facts: {}, routes: [] },
      ...fields,
    };
    resources.set(resourceId, resource);
    return resource;
  };

  // Subnets: their ranges, regions, and networks, for the addresses of what is in them.
  type Subnet = { networkId: string; networkName: string; interfaceName: string; ranges: string[] };
  const subnets = new Map<string, Subnet>();
  for (const { item } of all("subnetworks")) {
    const id = gcpId(item.selfLink);
    if (!id) continue;
    const ranges = [str(item.ipCidrRange), ...arr(item.secondaryIpRanges).map((range) => str(range.ipCidrRange)), str(item.ipv6CidrRange), str(item.internalIpv6Prefix), str(item.externalIpv6Prefix)].filter(Boolean);
    subnets.set(id, { networkId: gcpId(item.network), networkName: lastSegment(item.network), interfaceName: `${lastSegment(item.region)}/${str(item.name)}`, ranges });
  }
  /** An address in a subnet, with the subnet's prefix (or a host prefix when the subnet is unknown). */
  const inItsSubnet = (address: string, subnetId: string): CloudAddress => {
    const family = ipFamily(address);
    for (const range of subnets.get(subnetId)?.ranges ?? []) {
      const parsed = parseCidr(range);
      if (parsed && ipFamily(parsed.network) === family && inSubnet(address, parsed.network, parsed.prefix)) return { address, prefix: parsed.prefix };
    }
    return { address, prefix: family === 6 ? 128 : 32 };
  };
  /** A link from a resource in a subnet to the VPC router, on the subnet's interface. */
  const toSubnet = (resource: CloudResource, localInterface: string, subnetId: string) => {
    const subnet = subnets.get(subnetId);
    if (!subnet || !resources.has(subnet.networkId)) return;
    resource.links.push(link({ localInterface, remoteResourceId: subnet.networkId, remoteInterface: subnet.interfaceName }));
  };
  /** A link from a regional resource to its VPC network, on an interface of the VPC router named after the resource. */
  const toNetwork = (resource: CloudResource, networkUrl: unknown, label: string) => {
    const networkId = gcpId(networkUrl);
    if (!networkId || !resources.has(networkId)) return;
    resource.links.push(link({ localInterface: lastSegment(networkId), remoteResourceId: networkId, remoteInterface: resource.name, label }));
  };

  // VPC routers, with one interface per subnet.
  for (const { project, item } of all("networks")) {
    const routing = str(obj(item.routingConfig).routingMode);
    const legacy = str(item.IPv4Range);
    const router = add(item, project, {
      platform: "GCP VPC router",
      model: "VPC network",
      role: "router",
      region: "global",
      description: `VPC network in ${project}${legacy ? `, ${legacy}` : ""}`,
      details: {
        facts: {
          "Routing mode": routing ? routing.charAt(0) + routing.slice(1).toLowerCase() : "",
          MTU: str(item.mtu),
          "Subnet mode": legacy ? "Legacy" : item.autoCreateSubnetworks === true ? "Auto" : "Custom",
          Description: str(item.description),
        },
        routes: [],
      },
    });
    if (!router) continue;
    bump(project, "VPC network");
  }
  for (const { project, item } of all("subnetworks")) {
    const subnet = subnets.get(gcpId(item.selfLink));
    const router = subnet ? resources.get(subnet.networkId) : undefined;
    if (!subnet || !router) continue;
    const cidr = str(item.ipCidrRange);
    const parsed = parseCidr(cidr);
    const gateway = str(item.gatewayAddress);
    const v4 = gateway && parsed ? [{ address: gateway, prefix: parsed.prefix }] : [routerAddress(cidr)].filter((entry): entry is CloudAddress => entry !== null);
    const v6 = [str(item.ipv6CidrRange) || str(item.internalIpv6Prefix) || str(item.externalIpv6Prefix)]
      .map((range) => parseCidr(range))
      .filter((entry): entry is { network: string; prefix: number } => entry !== null && ipFamily(entry.network) === 6)
      .map((entry) => ({ address: entry.network, prefix: entry.prefix }));
    const purpose = str(item.purpose);
    const secondary = arr(item.secondaryIpRanges).map((range) => `${str(range.rangeName)} ${str(range.ipCidrRange)}`.trim());
    router.interfaces.push(
      iface(subnet.interfaceName, {
        description: joinFacts([cidr, ...secondary, purpose && purpose !== "PRIVATE" ? purpose.toLowerCase().replaceAll("_", " ") : ""]),
        ipv4: v4,
        ipv6: v6,
        vrf: router.name,
        operStatus: str(item.state) ? upDown(str(item.state) === "READY") : "",
      }),
    );
    bump(project, "subnet");
  }

  // VPC peerings: GCP states one on each side; NerdPoll keeps one link for the pair.
  for (const { item } of all("networks")) {
    const router = resources.get(gcpId(item.selfLink));
    if (!router) continue;
    for (const peering of arr(item.peerings)) {
      const state = str(peering.state);
      if (state !== "ACTIVE") continue;
      const remoteId = gcpId(peering.network);
      if (!remoteId) continue;
      const remoteName = lastSegment(remoteId);
      const remoteProject = projectOf(remoteId);
      router.links.push(
        link({
          localInterface: `peering ${remoteName}`,
          remoteResourceId: remoteId,
          remoteInterface: `peering ${router.name}`,
          remoteName: remoteProject && remoteProject !== router.account ? `${remoteName} (${remoteProject})` : remoteName,
          remotePlatform: "GCP VPC network",
          remoteRole: "router",
          label: "VPC peering",
          state,
        }),
      );
    }
  }

  // HA VPN gateways: one interface per gateway interface, with its public address.
  for (const { project, item } of all("vpnGateways")) {
    const resource = add(item, project, {
      platform: "GCP HA VPN gateway",
      model: "HA VPN",
      role: "gateway",
      description: `HA VPN gateway in ${lastSegment(item.region)}`,
      details: { facts: { Network: lastSegment(item.network), "Stack type": str(item.stackType) }, routes: [] },
    });
    if (!resource) continue;
    for (const entry of arr(item.vpnInterfaces)) {
      const addresses = [...host(str(entry.ipAddress)), ...host(str(entry.ipv6Address))];
      resource.interfaces.push(iface(`interface ${str(entry.id) || "0"}`, { description: "Public IP address", ...split(addresses) }));
      if (!resource.managementIp && str(entry.ipAddress)) resource.managementIp = str(entry.ipAddress);
    }
    toNetwork(resource, item.network, "VPN gateway");
    bump(project, "VPN gateway");
  }

  // Classic VPN gateways: their public address is on the forwarding rules that point at them.
  const ruleAddresses = new Map<string, string[]>();
  for (const { item } of all("forwardingRules")) {
    const target = gcpId(item.target);
    if (target.includes("/targetVpnGateways/") && str(item.IPAddress)) ruleAddresses.set(target, [...(ruleAddresses.get(target) ?? []), str(item.IPAddress)]);
  }
  for (const { project, item } of all("targetVpnGateways")) {
    const resource = add(item, project, {
      platform: "GCP Classic VPN gateway",
      model: "Classic VPN",
      role: "gateway",
      description: `Classic VPN gateway in ${lastSegment(item.region)}`,
      details: { facts: { Network: lastSegment(item.network), Status: str(item.status) }, routes: [] },
    });
    if (!resource) continue;
    const addresses = [...new Set(ruleAddresses.get(resource.resourceId) ?? [])];
    if (addresses.length) resource.interfaces.push(iface("public", { description: "Public IP address", ...split(addresses.flatMap(host)) }));
    resource.managementIp = addresses[0] ?? "";
    toNetwork(resource, item.network, "VPN gateway");
    bump(project, "VPN gateway");
  }

  // VPN tunnels: an interface on the gateway, named after the tunnel, and a link to the far end.
  const tunnels = all("vpnTunnels").map(({ project, item }) => ({ project, item, id: gcpId(item.selfLink), gatewayId: gcpId(item.vpnGateway) || gcpId(item.targetVpnGateway) }));
  const tunnelGateway = new Map(tunnels.map((tunnel) => [tunnel.id, tunnel.gatewayId]));
  const externalGateways = new Map(
    all("externalVpnGateways")
      .map(({ item }) => [gcpId(item.selfLink), item] as const)
      .filter(([id]) => id),
  );
  for (const tunnel of tunnels) {
    const { item } = tunnel;
    const gateway = resources.get(tunnel.gatewayId);
    if (!gateway || !tunnel.id) continue;
    const name = str(item.name);
    const status = str(item.status);
    const peerIp = str(item.peerIp);
    gateway.interfaces.push(
      iface(name, {
        description: joinFacts([
          "IPsec",
          item.vpnGatewayInterface !== undefined && str(item.vpnGateway) ? `interface ${str(item.vpnGatewayInterface)}` : "",
          peerIp ? `peer ${peerIp}` : "",
          str(item.ikeVersion) ? `IKEv${str(item.ikeVersion)}` : "",
          str(item.detailedStatus),
        ]),
        operStatus: status ? upDown(status === "ESTABLISHED") : "",
      }),
    );
    const peerGcp = gcpId(item.peerGcpGateway);
    const peerExternal = gcpId(item.peerExternalGateway);
    if (peerGcp) {
      // The peer's tunnel back to this gateway, when the scan read it. HA VPN pairs interface 0 with 0 and 1 with 1.
      const back = tunnels.find((other) => other.gatewayId === peerGcp && gcpId(other.item.peerGcpGateway) === tunnel.gatewayId && str(other.item.vpnGatewayInterface) === str(item.vpnGatewayInterface));
      const remoteProject = projectOf(peerGcp);
      gateway.links.push(
        link({
          localInterface: name,
          remoteResourceId: peerGcp,
          remoteInterface: back ? str(back.item.name) : gateway.name,
          remoteName: remoteProject && remoteProject !== gateway.account ? `${lastSegment(peerGcp)} (${remoteProject})` : lastSegment(peerGcp),
          remotePlatform: "GCP HA VPN gateway",
          remoteRole: "gateway",
          remoteIp: peerIp,
          label: "IPsec tunnel",
          state: status,
          ike: gcpIkePolicy(item.ikeVersion),
        }),
      );
    } else {
      const external = peerExternal ? obj(externalGateways.get(peerExternal)) : {};
      const externalName = peerExternal ? str(external.name) || lastSegment(peerExternal) : "";
      const interfaceId = str(item.peerExternalGatewayInterface);
      const redundancy = str(external.redundancyType);
      gateway.links.push(
        link({
          localInterface: name,
          remoteResourceId: peerExternal,
          remoteInterface: peerExternal ? `interface ${interfaceId || "0"}` : "IPsec",
          remoteName: externalName || peerIp,
          remotePlatform: peerExternal ? `External VPN gateway${redundancy ? `, ${redundancy.toLowerCase().replaceAll("_", " ")}` : ""}` : "VPN peer",
          remoteRole: "router",
          remoteIp: peerIp,
          label: "IPsec tunnel",
          state: status,
          ike: gcpIkePolicy(item.ikeVersion),
        }),
      );
    }
    bump(tunnel.project, "VPN tunnel");
  }

  // VLAN attachments (Cloud Interconnect): the customer's router is an external device.
  const attachmentPeer = new Map<string, { asn: string; routerInterface: string }>();
  for (const { item } of all("routers")) {
    const byInterface = new Map(arr(item.bgpPeers).map((peer) => [str(peer.interfaceName), str(peer.peerAsn)]));
    for (const entry of arr(item.interfaces)) {
      const attachment = gcpId(entry.linkedInterconnectAttachment);
      if (attachment) attachmentPeer.set(attachment, { asn: byInterface.get(str(entry.name)) ?? "", routerInterface: str(entry.name) });
    }
  }
  for (const { project, item } of all("interconnectAttachments")) {
    const vlan = str(item.vlanTag8021q) || "?";
    const partner = obj(item.partnerMetadata);
    const type = str(item.type);
    const resource = add(item, project, {
      platform: "GCP VLAN attachment",
      model: type ? `${type.charAt(0)}${type.slice(1).toLowerCase().replaceAll("_", " ")} Interconnect` : "VLAN attachment",
      role: "gateway",
      description: joinFacts([`VLAN attachment in ${lastSegment(item.region)}`, str(partner.partnerName), lastSegment(item.interconnect)]),
      details: {
        facts: {
          Type: type,
          VLAN: vlan,
          Bandwidth: str(item.bandwidth).replace(/^BPS_/, ""),
          Interconnect: lastSegment(item.interconnect) || str(partner.interconnectName),
          Partner: str(partner.partnerName),
          "Availability domain": str(item.edgeAvailabilityDomain).replace(/^AVAILABILITY_DOMAIN_/, ""),
          "Operational status": str(item.operationalStatus).replace(/^OS_/, ""),
          "Cloud Router address": str(item.cloudRouterIpAddress),
          "Customer router address": str(item.customerRouterIpAddress),
        },
        routes: [],
      },
    });
    if (!resource) continue;
    const active = str(item.operationalStatus) ? str(item.operationalStatus) === "OS_ACTIVE" : undefined;
    const customer = hostWithPrefix(str(item.customerRouterIpAddress));
    const name = `VLAN ${vlan}`;
    resource.interfaces.push(
      iface(name, {
        description: joinFacts([str(item.cloudRouterIpAddress) ? `Cloud Router ${str(item.cloudRouterIpAddress)}` : "", customer ? `customer ${customer.address}` : ""]),
        operStatus: active === undefined ? "" : upDown(active),
      }),
    );
    const peer = attachmentPeer.get(resource.resourceId);
    if (customer) {
      resource.links.push(
        link({
          localInterface: name,
          // The customer's router has a link-local address; keyed by the attachment, two attachments never share it.
          remoteResourceId: `${resource.resourceId}/customer-router`,
          remoteInterface: name,
          remoteName: customer.address,
          remotePlatform: `BGP peer${peer?.asn ? `, AS ${peer.asn}` : ""}`,
          remoteRole: "router",
          remoteIp: customer.address,
          label: `Interconnect VLAN ${vlan}`,
          state: str(item.state),
        }),
      );
    }
    bump(project, "VLAN attachment");
  }

  // Cloud Routers, their BGP sessions, and what their interfaces use.
  for (const { project, item } of all("routers")) {
    const bgp = obj(item.bgp);
    const status = obj(statusOf.get(gcpId(item.selfLink)));
    const sessions = new Map(arr(status.bgpPeerStatus).map((entry) => [str(entry.name), entry]));
    const nats = arr(item.nats).map((nat) => str(nat.name));
    const resource = add(item, project, {
      platform: "GCP Cloud Router",
      model: "Cloud Router",
      role: "router",
      description: joinFacts([`Cloud Router in ${lastSegment(item.region)}`, str(bgp.asn) ? `AS ${str(bgp.asn)}` : ""]),
      details: {
        facts: {
          "BGP AS": str(bgp.asn),
          Network: lastSegment(item.network),
          "Advertise mode": str(bgp.advertiseMode),
          "Cloud NAT": nats.join(", "),
          "BGP sessions": String(arr(item.bgpPeers).length),
        },
        routes: arr(status.bestRoutes)
          .slice(0, 500)
          .map((route) => ({
            table: "Best routes",
            destination: str(route.destRange),
            target: str(route.nextHopIp) || lastSegment(route.nextHopVpnTunnel) || lastSegment(route.nextHopInterconnectAttachment) || str(route.nextHopGateway),
            state: str(route.routeStatus),
          })),
      },
    });
    if (!resource) continue;
    const peersByInterface = new Map(arr(item.bgpPeers).map((peer) => [str(peer.interfaceName), peer]));
    for (const entry of arr(item.interfaces)) {
      const name = str(entry.name);
      const address = hostWithPrefix(str(entry.ipRange));
      const tunnel = gcpId(entry.linkedVpnTunnel);
      const attachment = gcpId(entry.linkedInterconnectAttachment);
      const session = sessions.get(str(peersByInterface.get(name)?.name));
      resource.interfaces.push(
        iface(name, {
          description: joinFacts([tunnel ? `tunnel ${lastSegment(tunnel)}` : "", attachment ? `VLAN attachment ${lastSegment(attachment)}` : "", str(entry.subnetwork) ? `subnet ${lastSegment(entry.subnetwork)}` : ""]),
          ...split(address ? [address] : []),
          vrf: lastSegment(item.network),
          operStatus: session ? upDown(str(session.status) === "UP") : "",
        }),
      );
      const gatewayId = tunnel ? tunnelGateway.get(tunnel) : undefined;
      if (gatewayId && resources.has(gatewayId)) {
        resource.links.push(link({ localInterface: name, remoteResourceId: gatewayId, remoteInterface: lastSegment(tunnel), label: "BGP over IPsec" }));
      }
      if (attachment && resources.has(attachment)) {
        const vlan = str(resources.get(attachment)?.details.facts.VLAN) || "?";
        resource.links.push(link({ localInterface: name, remoteResourceId: attachment, remoteInterface: `Cloud Router ${resource.name}`, label: `VLAN ${vlan}` }));
      }
    }
    const peers: CloudRoutingPeer[] = [];
    const routerAsn = Number(str(bgp.asn));
    for (const peer of arr(item.bgpPeers)) {
      const session = sessions.get(str(peer.name));
      const remoteAddress = str(peer.peerIpAddress) || str(session?.peerIpAddress);
      if (!ipFamily(remoteAddress)) continue;
      const asn = Number(str(peer.peerAsn));
      peers.push({
        localInterface: str(peer.interfaceName),
        localAddress: str(peer.ipAddress) || str(session?.ipAddress),
        remoteAddress,
        remoteAs: Number.isInteger(asn) && asn > 0 ? asn : null,
        localAs: Number.isInteger(routerAsn) && routerAsn > 0 ? routerAsn : null,
        state: str(session?.state) || (str(peer.enable) === "FALSE" ? "Disabled" : ""),
        up: str(session?.status) === "UP",
      });
    }
    resource.routingPeers = peers;
    toNetwork(resource, item.network, "Cloud Router");
    bump(project, "Cloud Router");
  }

  // Forwarding rules: load balancer frontends and Private Service Connect endpoints. Classic VPN's rules are the gateway's address.
  for (const { project, item } of all("forwardingRules")) {
    const target = gcpId(item.target) || str(item.target);
    if (target.includes("/targetVpnGateways/")) continue;
    const scheme = str(item.loadBalancingScheme);
    const address = str(item.IPAddress);
    const subnetId = gcpId(item.subnetwork);
    const psc = !scheme && (target.includes("/serviceAttachments/") || target === "all-apis" || target === "vpc-sc");
    const ports = str(item.portRange) || strs(item.ports).join(",") || (item.allPorts === true ? "all" : "");
    const resource = add(item, project, {
      platform: psc ? "GCP Private Service Connect endpoint" : "GCP forwarding rule",
      model: psc ? "Private Service Connect" : [scheme.toLowerCase().replaceAll("_", " "), str(item.IPProtocol)].filter(Boolean).join(" ") || "Forwarding rule",
      role: psc ? "endpoint" : "load balancer",
      description: joinFacts([`${psc ? "Endpoint" : "Forwarding rule"} in ${lastSegment(item.region) || "global"}`, address]),
      details: {
        facts: {
          Scheme: scheme,
          Protocol: str(item.IPProtocol),
          Ports: ports,
          Target: lastSegment(target) || lastSegment(item.backendService),
          "Network tier": str(item.networkTier),
        },
        routes: [],
      },
    });
    if (!resource) continue;
    resource.managementIp = address;
    if (subnetId && subnets.has(subnetId)) {
      const name = subnets.get(subnetId)?.interfaceName ?? lastSegment(subnetId);
      resource.interfaces.push(iface(name, { description: joinFacts([lastSegment(subnetId), subnets.get(subnetId)?.networkName ?? ""]), vrf: subnets.get(subnetId)?.networkName ?? "", ...split(address ? [inItsSubnet(address, subnetId)] : []) }));
      toSubnet(resource, name, subnetId);
    } else if (address) {
      const internal = scheme.startsWith("INTERNAL") || psc;
      resource.interfaces.push(iface(internal ? "frontend" : "public", { description: internal ? "Frontend address" : "Public IP address", ...split(host(address)) }));
      if (psc) toNetwork(resource, item.network, "Private Service Connect");
    }
    bump(project, "forwarding rule");
  }

  // VM instances, when the network includes instances.
  if (options.includeInstances) {
    for (const { project, item } of all("instances")) {
      const machine = lastSegment(item.machineType);
      const status = str(item.status);
      const resource = add(item, project, {
        platform: "GCP VM instance",
        model: machine || "VM instance",
        role: "server",
        description: joinFacts([`VM instance in ${lastSegment(item.zone)}`, machine]),
        details: {
          facts: { "Machine type": machine, Status: status, Zone: lastSegment(item.zone), "IP forwarding": item.canIpForward === true ? "yes" : "no" },
          routes: [],
        },
      });
      if (!resource) continue;
      for (const nic of arr(item.networkInterfaces)) {
        const subnetId = gcpId(nic.subnetwork);
        const name = str(nic.name) || "nic0";
        const privateAddresses = [str(nic.networkIP), str(nic.ipv6Address)].filter((address) => ipFamily(address));
        const publicAddresses = [...arr(nic.accessConfigs).map((entry) => str(entry.natIP)), ...arr(nic.ipv6AccessConfigs).map((entry) => str(entry.externalIpv6))].filter((address) => ipFamily(address));
        resource.interfaces.push(
          iface(name, {
            description: joinFacts([subnets.get(subnetId)?.interfaceName ?? lastSegment(subnetId), lastSegment(nic.network)]),
            vrf: lastSegment(nic.network),
            ...split([...privateAddresses.map((address) => inItsSubnet(address, subnetId)), ...publicAddresses.flatMap(host)]),
            operStatus: status ? upDown(status === "RUNNING") : "",
          }),
        );
        toSubnet(resource, name, subnetId);
        if (!resource.managementIp && privateAddresses[0]) resource.managementIp = privateAddresses[0];
      }
      bump(project, "VM instance");
    }
  }

  ensureLinkedInterfaces(resources);
  for (const resource of resources.values()) {
    if (resource.platform !== "GCP VPC router") continue;
    for (const port of resource.interfaces) port.vrf ||= resource.name;
  }

  const list = [...resources.values()];
  const summaries = new Map<string, GcpSummary>();
  for (const data of projects) {
    const summary = counts.get(data.project) ?? {};
    summaries.set(data.project, {
      "VPC network": summary["VPC network"] ?? 0,
      subnet: summary.subnet ?? 0,
      "Cloud Router": summary["Cloud Router"] ?? 0,
      "VPN gateway": summary["VPN gateway"] ?? 0,
      "VPN tunnel": summary["VPN tunnel"] ?? 0,
      "VLAN attachment": summary["VLAN attachment"] ?? 0,
      "forwarding rule": summary["forwarding rule"] ?? 0,
      "VM instance": summary["VM instance"] ?? 0,
    });
  }
  return { resources: list, summaries };
}
