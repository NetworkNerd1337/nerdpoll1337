import type { AwsTunnelIke } from "../ikePolicy.js";
import type { BGPPeer, Connection, DirectConnectGateway, VirtualInterface } from "@aws-sdk/client-direct-connect";
import type {
  CustomerGateway,
  EgressOnlyInternetGateway,
  Instance,
  InternetGateway,
  NatGateway,
  RouteTable,
  Subnet,
  Tag,
  TransitGateway,
  TransitGatewayAttachment,
  TransitGatewayPeeringAttachment,
  VgwTelemetry,
  Vpc,
  VpcEndpoint,
  VpcPeeringConnection,
  VpnGateway,
} from "@aws-sdk/client-ec2";
import type { LoadBalancer } from "@aws-sdk/client-elastic-load-balancing-v2";
import type { Firewall, FirewallStatus } from "@aws-sdk/client-network-firewall";

/**
 * The seam between NerdPoll and AWS. The real implementation (sdk.ts) wraps
 * the AWS SDK; tests and the lab use a fake. Every method is a read: a
 * Describe or List call, or STS GetCallerIdentity. NerdPoll never changes
 * anything in an AWS account.
 */

/**
 * A Site-to-Site VPN connection, without its secrets. AWS returns the tunnel
 * pre-shared keys in CustomerGatewayConfiguration and in
 * Options.TunnelOptions[].PreSharedKey; the SDK adapter copies only the
 * fields below, so a key never reaches the collector, the database, or a log.
 */
export type AwsVpnConnection = {
  VpnConnectionId?: string;
  State?: string;
  Type?: string;
  CustomerGatewayId?: string;
  VpnGatewayId?: string;
  TransitGatewayId?: string;
  Tags?: Tag[];
  VgwTelemetry?: Pick<VgwTelemetry, "OutsideIpAddress" | "Status" | "StatusMessage">[];
  /** Each tunnel's address and inside range, and its phase 1 IKE settings (#136): never PreSharedKey. */
  Options?: { StaticRoutesOnly?: boolean; TunnelOptions?: ({ OutsideIpAddress?: string; TunnelInsideCidr?: string } & AwsTunnelIke)[] };
};

/**
 * A Direct Connect virtual interface, without its BGP authentication keys.
 * AWS returns the MD5 key as authKey on the interface and on each BGP peer;
 * the SDK adapter copies only the fields below.
 */
export type AwsVirtualInterface = Pick<
  VirtualInterface,
  | "virtualInterfaceId"
  | "virtualInterfaceName"
  | "virtualInterfaceType"
  | "virtualInterfaceState"
  | "connectionId"
  | "directConnectGatewayId"
  | "virtualGatewayId"
  | "location"
  | "vlan"
  | "asn"
  | "amazonSideAsn"
  | "addressFamily"
  | "amazonAddress"
  | "customerAddress"
> & { bgpPeers?: Pick<BGPPeer, "asn" | "addressFamily" | "amazonAddress" | "customerAddress" | "bgpPeerState" | "bgpStatus">[] };

export type AwsFirewall = { firewall: Firewall; status?: FirewallStatus };

/** The reads NerdPoll makes in one region. */
export interface AwsRegionApi {
  vpcs(): Promise<Vpc[]>;
  subnets(): Promise<Subnet[]>;
  routeTables(): Promise<RouteTable[]>;
  internetGateways(): Promise<InternetGateway[]>;
  egressOnlyInternetGateways(): Promise<EgressOnlyInternetGateway[]>;
  natGateways(): Promise<NatGateway[]>;
  vpcPeeringConnections(): Promise<VpcPeeringConnection[]>;
  transitGateways(): Promise<TransitGateway[]>;
  transitGatewayAttachments(): Promise<TransitGatewayAttachment[]>;
  transitGatewayPeeringAttachments(): Promise<TransitGatewayPeeringAttachment[]>;
  vpnGateways(): Promise<VpnGateway[]>;
  vpnConnections(): Promise<AwsVpnConnection[]>;
  customerGateways(): Promise<CustomerGateway[]>;
  vpcEndpoints(): Promise<VpcEndpoint[]>;
  instances(): Promise<Instance[]>;
  loadBalancers(): Promise<LoadBalancer[]>;
  firewalls(): Promise<AwsFirewall[]>;
  directConnectConnections(): Promise<Connection[]>;
  directConnectVirtualInterfaces(): Promise<AwsVirtualInterface[]>;
  directConnectGateways(): Promise<DirectConnectGateway[]>;
}

export interface AwsApi {
  /** STS GetCallerIdentity: who the credential signs in as. */
  callerIdentity(): Promise<{ account: string; arn: string }>;
  region(region: string): AwsRegionApi;
  /** Release the SDK clients. */
  close(): void;
}

/** What the scanner needs from a stored AWS credential. */
export type AwsCredential = { accessKeyId: string; secretAccessKey: string; roleArn: string; externalId: string | null };

/** stsRegion is where STS is asked, for GetCallerIdentity and AssumeRole. */
export type AwsApiFactory = (credential: AwsCredential, stsRegion: string) => AwsApi;

/**
 * Every IAM action NerdPoll's AWS calls need. docs/cloud.md prints the same
 * list as a policy, and a test checks the two agree. iam:PassRole and every
 * write action are absent on purpose.
 */
export const AWS_ACTIONS = [
  "directconnect:DescribeConnections",
  "directconnect:DescribeDirectConnectGateways",
  "directconnect:DescribeVirtualInterfaces",
  "ec2:DescribeCustomerGateways",
  "ec2:DescribeEgressOnlyInternetGateways",
  "ec2:DescribeInstances",
  "ec2:DescribeInternetGateways",
  "ec2:DescribeNatGateways",
  "ec2:DescribeRouteTables",
  "ec2:DescribeSubnets",
  "ec2:DescribeTransitGatewayAttachments",
  "ec2:DescribeTransitGatewayPeeringAttachments",
  "ec2:DescribeTransitGateways",
  "ec2:DescribeVpcEndpoints",
  "ec2:DescribeVpcPeeringConnections",
  "ec2:DescribeVpcs",
  "ec2:DescribeVpnConnections",
  "ec2:DescribeVpnGateways",
  "elasticloadbalancing:DescribeLoadBalancers",
  "network-firewall:DescribeFirewall",
  "network-firewall:ListFirewalls",
] as const;
