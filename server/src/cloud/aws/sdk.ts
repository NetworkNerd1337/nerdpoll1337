import {
  DescribeConnectionsCommand,
  DescribeDirectConnectGatewaysCommand,
  DescribeVirtualInterfacesCommand,
  DirectConnectClient,
  type VirtualInterface,
} from "@aws-sdk/client-direct-connect";
import {
  DescribeCustomerGatewaysCommand,
  DescribeEgressOnlyInternetGatewaysCommand,
  DescribeInstancesCommand,
  DescribeInternetGatewaysCommand,
  DescribeNatGatewaysCommand,
  DescribeRouteTablesCommand,
  DescribeSubnetsCommand,
  DescribeTransitGatewayAttachmentsCommand,
  DescribeTransitGatewayPeeringAttachmentsCommand,
  DescribeTransitGatewaysCommand,
  DescribeVpcEndpointsCommand,
  DescribeVpcPeeringConnectionsCommand,
  DescribeVpcsCommand,
  DescribeVpnConnectionsCommand,
  DescribeVpnGatewaysCommand,
  EC2Client,
  type EC2ClientConfig,
  type VpnConnection,
} from "@aws-sdk/client-ec2";
import { DescribeLoadBalancersCommand, ElasticLoadBalancingV2Client } from "@aws-sdk/client-elastic-load-balancing-v2";
import { DescribeFirewallCommand, ListFirewallsCommand, NetworkFirewallClient } from "@aws-sdk/client-network-firewall";
import { AssumeRoleCommand, GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import type { AwsApi, AwsApiFactory, AwsCredential, AwsFirewall, AwsRegionApi, AwsVirtualInterface, AwsVpnConnection } from "./api.js";

/** Stop following NextToken after this many pages: a guard against a loop, far past any real account. */
const MAX_PAGES = 500;
/** How long an assumed role's session lasts. NerdPoll asks again five minutes before it ends. */
const SESSION_SECONDS = 3600;

type Identity = { accessKeyId: string; secretAccessKey: string; sessionToken?: string; expiration?: Date };
type Shared = Pick<EC2ClientConfig, "requestHandler" | "maxAttempts">;

/** Read every page of a paged AWS call. */
export async function allPages<T>(fetch: (token: string | undefined) => Promise<{ items?: T[]; next?: string }>): Promise<T[]> {
  const out: T[] = [];
  let token: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await fetch(token);
    out.push(...(result.items ?? []));
    token = result.next;
    if (!token) return out;
  }
  throw new Error(`AWS returned more than ${MAX_PAGES} pages for one list. NerdPoll stopped reading it.`);
}

/** Copy a VPN connection field by field, leaving out everything that holds a pre-shared key. */
export function safeVpnConnection(vpn: VpnConnection): AwsVpnConnection {
  return {
    VpnConnectionId: vpn.VpnConnectionId,
    State: vpn.State,
    Type: vpn.Type,
    CustomerGatewayId: vpn.CustomerGatewayId,
    VpnGatewayId: vpn.VpnGatewayId,
    TransitGatewayId: vpn.TransitGatewayId,
    Tags: vpn.Tags?.map((tag) => ({ Key: tag.Key, Value: tag.Value })),
    VgwTelemetry: vpn.VgwTelemetry?.map((tunnel) => ({ OutsideIpAddress: tunnel.OutsideIpAddress, Status: tunnel.Status, StatusMessage: tunnel.StatusMessage })),
    Options: vpn.Options
      ? {
          StaticRoutesOnly: vpn.Options.StaticRoutesOnly,
          TunnelOptions: vpn.Options.TunnelOptions?.map((tunnel) => ({
            OutsideIpAddress: tunnel.OutsideIpAddress,
            TunnelInsideCidr: tunnel.TunnelInsideCidr,
            // Phase 1 IKE settings (#136), value by value: the tunnel's PreSharedKey is never copied.
            IkeVersions: tunnel.IkeVersions?.map((item) => ({ Value: item.Value })),
            Phase1EncryptionAlgorithms: tunnel.Phase1EncryptionAlgorithms?.map((item) => ({ Value: item.Value })),
            Phase1IntegrityAlgorithms: tunnel.Phase1IntegrityAlgorithms?.map((item) => ({ Value: item.Value })),
            Phase1DHGroupNumbers: tunnel.Phase1DHGroupNumbers?.map((item) => ({ Value: item.Value })),
            Phase1AdditionalKeyExchanges: tunnel.Phase1AdditionalKeyExchanges?.map((round) => ({ KeyExchangeMethods: round.KeyExchangeMethods?.map((item) => ({ Value: item.Value })) })),
          })),
        }
      : undefined,
  };
}

/** Copy a Direct Connect virtual interface field by field, leaving out its BGP authentication keys. */
export function safeVirtualInterface(vif: VirtualInterface): AwsVirtualInterface {
  return {
    virtualInterfaceId: vif.virtualInterfaceId,
    virtualInterfaceName: vif.virtualInterfaceName,
    virtualInterfaceType: vif.virtualInterfaceType,
    virtualInterfaceState: vif.virtualInterfaceState,
    connectionId: vif.connectionId,
    directConnectGatewayId: vif.directConnectGatewayId,
    virtualGatewayId: vif.virtualGatewayId,
    location: vif.location,
    vlan: vif.vlan,
    asn: vif.asn,
    amazonSideAsn: vif.amazonSideAsn,
    addressFamily: vif.addressFamily,
    amazonAddress: vif.amazonAddress,
    customerAddress: vif.customerAddress,
    bgpPeers: vif.bgpPeers?.map((peer) => ({
      asn: peer.asn,
      addressFamily: peer.addressFamily,
      amazonAddress: peer.amazonAddress,
      customerAddress: peer.customerAddress,
      bgpPeerState: peer.bgpPeerState,
      bgpStatus: peer.bgpStatus,
    })),
  };
}

/**
 * The access key's own identity, or a role assumed with it. The assumed
 * role's session is kept until five minutes before it ends.
 */
function identityProvider(credential: AwsCredential, stsRegion: string, shared: Shared): () => Promise<Identity> {
  const base: Identity = { accessKeyId: credential.accessKeyId, secretAccessKey: credential.secretAccessKey };
  if (!credential.roleArn) return async () => base;
  let cached: Identity | undefined;
  let pending: Promise<Identity> | undefined;
  const assume = async (): Promise<Identity> => {
    const sts = new STSClient({ region: stsRegion, credentials: base, ...shared });
    try {
      const result = await sts.send(
        new AssumeRoleCommand({
          RoleArn: credential.roleArn,
          RoleSessionName: "nerdpoll",
          ExternalId: credential.externalId ?? undefined,
          DurationSeconds: SESSION_SECONDS,
        }),
      );
      const issued = result.Credentials;
      if (!issued?.AccessKeyId || !issued.SecretAccessKey) throw new Error("AWS STS returned no credentials for the role.");
      return { accessKeyId: issued.AccessKeyId, secretAccessKey: issued.SecretAccessKey, sessionToken: issued.SessionToken, expiration: issued.Expiration };
    } finally {
      sts.destroy();
    }
  };
  return async () => {
    if (cached && (cached.expiration?.getTime() ?? 0) - Date.now() > 5 * 60_000) return cached;
    pending ??= assume().finally(() => (pending = undefined));
    cached = await pending;
    return cached;
  };
}

/**
 * The real AwsApi, over the AWS SDK for JavaScript v3. It sets no endpoint:
 * the SDK picks the public endpoint of each region. `requestHandler` replaces
 * the HTTP layer; the tests use it to answer with canned AWS responses.
 */
export function awsSdkFactory(options: { requestHandler?: Shared["requestHandler"] } = {}): AwsApiFactory {
  return (credential, stsRegion) => {
    const shared: Shared = { maxAttempts: 3, requestHandler: options.requestHandler ?? { connectionTimeout: 10_000, requestTimeout: 30_000 } };
    const credentials = identityProvider(credential, stsRegion, shared);
    const clients: { destroy(): void }[] = [];
    const make = <T extends { destroy(): void }>(client: T): T => {
      clients.push(client);
      return client;
    };
    const regions = new Map<string, AwsRegionApi>();

    const regionApi = (region: string): AwsRegionApi => {
      const config = { region, credentials, ...shared };
      const ec2 = make(new EC2Client(config));
      const elb = make(new ElasticLoadBalancingV2Client(config));
      const nfw = make(new NetworkFirewallClient(config));
      const dx = make(new DirectConnectClient(config));
      return {
        vpcs: () =>
          allPages(async (NextToken) => {
            const r = await ec2.send(new DescribeVpcsCommand({ NextToken }));
            return { items: r.Vpcs, next: r.NextToken };
          }),
        subnets: () =>
          allPages(async (NextToken) => {
            const r = await ec2.send(new DescribeSubnetsCommand({ NextToken }));
            return { items: r.Subnets, next: r.NextToken };
          }),
        routeTables: () =>
          allPages(async (NextToken) => {
            const r = await ec2.send(new DescribeRouteTablesCommand({ NextToken }));
            return { items: r.RouteTables, next: r.NextToken };
          }),
        internetGateways: () =>
          allPages(async (NextToken) => {
            const r = await ec2.send(new DescribeInternetGatewaysCommand({ NextToken }));
            return { items: r.InternetGateways, next: r.NextToken };
          }),
        egressOnlyInternetGateways: () =>
          allPages(async (NextToken) => {
            const r = await ec2.send(new DescribeEgressOnlyInternetGatewaysCommand({ NextToken }));
            return { items: r.EgressOnlyInternetGateways, next: r.NextToken };
          }),
        natGateways: () =>
          allPages(async (NextToken) => {
            const r = await ec2.send(new DescribeNatGatewaysCommand({ NextToken }));
            return { items: r.NatGateways, next: r.NextToken };
          }),
        vpcPeeringConnections: () =>
          allPages(async (NextToken) => {
            const r = await ec2.send(new DescribeVpcPeeringConnectionsCommand({ NextToken }));
            return { items: r.VpcPeeringConnections, next: r.NextToken };
          }),
        transitGateways: () =>
          allPages(async (NextToken) => {
            const r = await ec2.send(new DescribeTransitGatewaysCommand({ NextToken }));
            return { items: r.TransitGateways, next: r.NextToken };
          }),
        transitGatewayAttachments: () =>
          allPages(async (NextToken) => {
            const r = await ec2.send(new DescribeTransitGatewayAttachmentsCommand({ NextToken }));
            return { items: r.TransitGatewayAttachments, next: r.NextToken };
          }),
        transitGatewayPeeringAttachments: () =>
          allPages(async (NextToken) => {
            const r = await ec2.send(new DescribeTransitGatewayPeeringAttachmentsCommand({ NextToken }));
            return { items: r.TransitGatewayPeeringAttachments, next: r.NextToken };
          }),
        vpnGateways: async () => (await ec2.send(new DescribeVpnGatewaysCommand({}))).VpnGateways ?? [],
        vpnConnections: async () => ((await ec2.send(new DescribeVpnConnectionsCommand({}))).VpnConnections ?? []).map(safeVpnConnection),
        customerGateways: async () => (await ec2.send(new DescribeCustomerGatewaysCommand({}))).CustomerGateways ?? [],
        vpcEndpoints: () =>
          allPages(async (NextToken) => {
            const r = await ec2.send(new DescribeVpcEndpointsCommand({ NextToken }));
            return { items: r.VpcEndpoints, next: r.NextToken };
          }),
        instances: async () => {
          const reservations = await allPages(async (NextToken) => {
            const r = await ec2.send(new DescribeInstancesCommand({ NextToken }));
            return { items: r.Reservations, next: r.NextToken };
          });
          return reservations.flatMap((reservation) => reservation.Instances ?? []);
        },
        loadBalancers: () =>
          allPages(async (Marker) => {
            const r = await elb.send(new DescribeLoadBalancersCommand({ Marker }));
            return { items: r.LoadBalancers, next: r.NextMarker };
          }),
        firewalls: async () => {
          const listed = await allPages(async (NextToken) => {
            const r = await nfw.send(new ListFirewallsCommand({ NextToken }));
            return { items: r.Firewalls, next: r.NextToken };
          });
          const out: AwsFirewall[] = [];
          for (const item of listed) {
            const described = await nfw.send(new DescribeFirewallCommand({ FirewallArn: item.FirewallArn }));
            if (described.Firewall) out.push({ firewall: described.Firewall, status: described.FirewallStatus });
          }
          return out;
        },
        directConnectConnections: async () => (await dx.send(new DescribeConnectionsCommand({}))).connections ?? [],
        directConnectVirtualInterfaces: async () => ((await dx.send(new DescribeVirtualInterfacesCommand({}))).virtualInterfaces ?? []).map(safeVirtualInterface),
        directConnectGateways: () =>
          allPages(async (nextToken) => {
            const r = await dx.send(new DescribeDirectConnectGatewaysCommand({ nextToken }));
            return { items: r.directConnectGateways, next: r.nextToken };
          }),
      };
    };

    const api: AwsApi = {
      async callerIdentity() {
        const sts = make(new STSClient({ region: stsRegion, credentials, ...shared }));
        const result = await sts.send(new GetCallerIdentityCommand({}));
        return { account: result.Account ?? "", arn: result.Arn ?? "" };
      },
      region(region) {
        if (!regions.has(region)) regions.set(region, regionApi(region));
        return regions.get(region)!;
      },
      close() {
        for (const client of clients.splice(0)) client.destroy();
        regions.clear();
      },
    };
    return api;
  };
}
