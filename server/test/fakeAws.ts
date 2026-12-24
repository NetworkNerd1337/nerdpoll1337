// A fake AWS account behind the AwsApi seam, for the server tests and the lab.
// Nothing here talks to AWS. Every value is a placeholder: account IDs are the
// ones AWS documentation uses, addresses are in the documentation ranges, and
// the keys are not keys.
import type { AwsApi, AwsApiFactory, AwsCredential, AwsRegionApi } from "../src/cloud/aws/api.js";

/** The lab's AWS access key: an ID in AWS's format, and a secret that is not one. */
export const LAB_AWS_ACCESS_KEY_ID = "AKIAPLACEHOLDER00001";
export const LAB_AWS_SECRET = "placeholder-aws-secret-access-key-0001";
export const LAB_AWS_ACCOUNT = "111122223333";
export const LAB_AWS_PEER_ACCOUNT = "444455556666";
/** A role the lab's key may assume, and the external ID the role's trust policy asks for. */
export const LAB_AWS_ROLE = `arn:aws:iam::${LAB_AWS_ACCOUNT}:role/NerdPollReadOnly`;
export const LAB_AWS_EXTERNAL_ID = "placeholder-external-id";
/** A tunnel pre-shared key AWS would return. It must never reach NerdPoll's database, API, or log. */
export const LAB_AWS_PSK = "placeholder-psk-never-stored-0001";

type RegionData = { [K in keyof AwsRegionApi]?: Awaited<ReturnType<AwsRegionApi[K]>> };
type RegionFailure = { error: { name: string; message: string } };

export type FakeAwsAccount = {
  accessKeyId: string;
  secretAccessKey: string;
  account: string;
  /** A role the key may assume, and the external ID it needs (null for none). */
  role?: { arn: string; externalId: string | null };
  regions: Record<string, RegionData | RegionFailure>;
};

function awsError(name: string, message: string): Error {
  return Object.assign(new Error(message), { name });
}

/** An AwsApiFactory over fake accounts. calls records each region read, as "region:method". */
export function fakeAwsFactory(accounts: FakeAwsAccount[], calls: string[] = []): AwsApiFactory {
  return (credential: AwsCredential) => {
    const account = accounts.find((item) => item.accessKeyId === credential.accessKeyId);
    const signIn = () => {
      if (!account || account.secretAccessKey !== credential.secretAccessKey) {
        throw awsError("InvalidClientTokenId", "The security token included in the request is invalid.");
      }
      if (credential.roleArn) {
        const role = account.role;
        if (!role || role.arn !== credential.roleArn || (role.externalId !== null && role.externalId !== credential.externalId)) {
          throw awsError("AccessDenied", `User: arn:aws:iam::${account.account}:user/nerdpoll is not authorized to perform: sts:AssumeRole on resource: ${credential.roleArn}`);
        }
      }
      return account;
    };
    const api: AwsApi = {
      async callerIdentity() {
        const found = signIn();
        const arn = credential.roleArn
          ? `arn:aws:sts::${found.account}:assumed-role/${credential.roleArn.split("/").pop()}/nerdpoll`
          : `arn:aws:iam::${found.account}:user/nerdpoll`;
        return { account: found.account, arn };
      },
      region(region) {
        const handler = {
          get(_target: object, method: string) {
            if (method === "then") return undefined;
            return async () => {
              calls.push(`${region}:${method}`);
              const data = signIn().regions[region];
              if (!data) throw awsError("AuthFailure", `AWS was not able to validate the provided access credentials in ${region}.`);
              if ("error" in data) throw awsError(data.error.name, data.error.message);
              return (data as Record<string, unknown>)[method] ?? [];
            };
          },
        };
        return new Proxy({}, handler) as AwsRegionApi;
      },
      close() {},
    };
    return api;
  };
}

const tags = (name: string) => [{ Key: "Name", Value: name }];

// IDs in AWS's formats, made up.
export const LAB_AWS_IDS = {
  prodVpc: "vpc-0a1b2c3d4e5f60001",
  sharedVpc: "vpc-0a1b2c3d4e5f60002",
  peerVpc: "vpc-0f9e8d7c6b5a40001",
  prodSubnetA: "subnet-0a1b2c3d4e5f60011",
  prodSubnetB: "subnet-0a1b2c3d4e5f60012",
  sharedSubnet: "subnet-0a1b2c3d4e5f60021",
  igw: "igw-0a1b2c3d4e5f60001",
  nat: "nat-0a1b2c3d4e5f60001",
  natEni: "eni-0a1b2c3d4e5f60101",
  tgw: "tgw-0a1b2c3d4e5f60001",
  tgwProd: "tgw-attach-0a1b2c3d4e5f60001",
  tgwShared: "tgw-attach-0a1b2c3d4e5f60002",
  tgwVpn: "tgw-attach-0a1b2c3d4e5f60003",
  tgwDx: "tgw-attach-0a1b2c3d4e5f60004",
  endpoint: "vpce-0a1b2c3d4e5f60001",
  loadBalancer: `arn:aws:elasticloadbalancing:us-east-1:${LAB_AWS_ACCOUNT}:loadbalancer/app/prod-web/0a1b2c3d4e5f6001`,
  peering: "pcx-0a1b2c3d4e5f60001",
  customerGateway: "cgw-0a1b2c3d4e5f60001",
  vpn: "vpn-0a1b2c3d4e5f60001",
  dxGateway: "5f1a2b3c-0000-4000-8000-000000000001",
  dxConnection: "dxcon-ffab0001",
  dxVif: "dxvif-ffab0001",
  web1: "i-0a1b2c3d4e5f60001",
  web2: "i-0a1b2c3d4e5f60002",
} as const;

const ID = LAB_AWS_IDS;

/**
 * us-east-1: two VPCs (prod, shared) on a transit gateway, an internet gateway
 * and a NAT gateway for prod, an interface endpoint and an Application Load
 * Balancer in prod, a peering to a VPC in another account, a Site-to-Site VPN
 * on the transit gateway to wan-rtr1's 203.0.113.46 with BGP in each tunnel
 * (tunnel 1 up, inside 169.254.11.0/30; tunnel 2 down, inside 169.254.10.0/30),
 * and a Direct Connect gateway with a transit virtual interface.
 * Two instances appear only when the network includes instances.
 */
export function labUsEast1(): RegionData {
  return {
    vpcs: [
      {
        VpcId: ID.prodVpc,
        OwnerId: LAB_AWS_ACCOUNT,
        State: "available",
        CidrBlock: "198.51.100.128/26",
        Ipv6CidrBlockAssociationSet: [{ Ipv6CidrBlock: "2001:db8:a::/56", Ipv6CidrBlockState: { State: "associated" } }],
        IsDefault: false,
        Tags: tags("prod-vpc"),
      },
      { VpcId: ID.sharedVpc, OwnerId: LAB_AWS_ACCOUNT, State: "available", CidrBlock: "198.51.100.192/27", IsDefault: false, Tags: tags("shared-vpc") },
    ],
    subnets: [
      {
        SubnetId: ID.prodSubnetA,
        VpcId: ID.prodVpc,
        State: "available",
        CidrBlock: "198.51.100.128/27",
        AvailabilityZone: "us-east-1a",
        Ipv6CidrBlockAssociationSet: [{ Ipv6CidrBlock: "2001:db8:a:1::/64", Ipv6CidrBlockState: { State: "associated" } }],
        Tags: tags("prod-app-a"),
      },
      { SubnetId: ID.prodSubnetB, VpcId: ID.prodVpc, State: "available", CidrBlock: "198.51.100.160/27", AvailabilityZone: "us-east-1b", Tags: tags("prod-app-b") },
      { SubnetId: ID.sharedSubnet, VpcId: ID.sharedVpc, State: "available", CidrBlock: "198.51.100.192/28", AvailabilityZone: "us-east-1a", Tags: tags("shared-a") },
    ],
    routeTables: [
      {
        RouteTableId: "rtb-0a1b2c3d4e5f60001",
        VpcId: ID.prodVpc,
        Associations: [{ Main: true }],
        Tags: tags("prod-main"),
        Routes: [
          { DestinationCidrBlock: "198.51.100.128/26", GatewayId: "local", State: "active" },
          { DestinationCidrBlock: "0.0.0.0/0", GatewayId: ID.igw, State: "active" },
          { DestinationCidrBlock: "192.0.2.0/24", TransitGatewayId: ID.tgw, State: "active" },
          { DestinationCidrBlock: "198.51.100.0/25", TransitGatewayId: ID.tgw, State: "active" },
          { DestinationCidrBlock: "10.99.0.0/16", VpcPeeringConnectionId: ID.peering, State: "active" },
        ],
      },
      {
        RouteTableId: "rtb-0a1b2c3d4e5f60002",
        VpcId: ID.sharedVpc,
        Associations: [{ Main: true }],
        Routes: [
          { DestinationCidrBlock: "198.51.100.192/27", GatewayId: "local", State: "active" },
          { DestinationCidrBlock: "0.0.0.0/0", TransitGatewayId: ID.tgw, State: "active" },
        ],
      },
    ],
    internetGateways: [
      // AWS reports an attached internet gateway as "available".
      { InternetGatewayId: ID.igw, OwnerId: LAB_AWS_ACCOUNT, Attachments: [{ VpcId: ID.prodVpc, State: "available" as never }], Tags: tags("prod-igw") },
    ],
    natGateways: [
      {
        NatGatewayId: ID.nat,
        VpcId: ID.prodVpc,
        SubnetId: ID.prodSubnetA,
        State: "available",
        ConnectivityType: "public",
        NatGatewayAddresses: [{ NetworkInterfaceId: ID.natEni, PrivateIp: "198.51.100.140", PublicIp: "203.0.113.102", IsPrimary: true }],
        Tags: tags("prod-nat"),
      },
    ],
    vpcPeeringConnections: [
      {
        VpcPeeringConnectionId: ID.peering,
        Status: { Code: "active" },
        RequesterVpcInfo: { VpcId: ID.prodVpc, OwnerId: LAB_AWS_ACCOUNT, Region: "us-east-1", CidrBlock: "198.51.100.128/26" },
        AccepterVpcInfo: { VpcId: ID.peerVpc, OwnerId: LAB_AWS_PEER_ACCOUNT, Region: "us-east-1", CidrBlock: "10.99.0.0/16" },
      },
    ],
    transitGateways: [
      { TransitGatewayId: ID.tgw, OwnerId: LAB_AWS_ACCOUNT, State: "available", Options: { AmazonSideAsn: 64512 }, Tags: tags("core-tgw") },
    ],
    transitGatewayAttachments: [
      { TransitGatewayAttachmentId: ID.tgwProd, TransitGatewayId: ID.tgw, ResourceType: "vpc", ResourceId: ID.prodVpc, State: "available" },
      { TransitGatewayAttachmentId: ID.tgwShared, TransitGatewayId: ID.tgw, ResourceType: "vpc", ResourceId: ID.sharedVpc, State: "available" },
      { TransitGatewayAttachmentId: ID.tgwVpn, TransitGatewayId: ID.tgw, ResourceType: "vpn", ResourceId: ID.vpn, State: "available" },
      { TransitGatewayAttachmentId: ID.tgwDx, TransitGatewayId: ID.tgw, ResourceType: "direct-connect-gateway", ResourceId: ID.dxGateway, State: "available" },
    ],
    customerGateways: [{ CustomerGatewayId: ID.customerGateway, IpAddress: "203.0.113.46", BgpAsn: "65010", State: "available", Type: "ipsec.1", Tags: tags("hq-wan-rtr1") }],
    // AWS returns the tunnels' pre-shared keys here. The real adapter drops them; the
    // fake leaves them in, so the tests show the collector would not store them either.
    vpnConnections: [
      {
        VpnConnectionId: ID.vpn,
        State: "available",
        Type: "ipsec.1",
        CustomerGatewayId: ID.customerGateway,
        TransitGatewayId: ID.tgw,
        Tags: tags("hq-vpn"),
        VgwTelemetry: [
          { OutsideIpAddress: "203.0.113.100", Status: "UP" },
          { OutsideIpAddress: "203.0.113.101", Status: "DOWN", StatusMessage: "IPSEC IS DOWN" },
        ],
        Options: {
          StaticRoutesOnly: false,
          TunnelOptions: [
            // Tunnel 1 is set to IKEv2 with AES-GCM and group 20 (#136); tunnel 2 sets nothing, so AWS's defaults stand.
            {
              OutsideIpAddress: "203.0.113.100",
              TunnelInsideCidr: "169.254.11.0/30",
              PreSharedKey: LAB_AWS_PSK,
              IkeVersions: [{ Value: "ikev2" }],
              Phase1EncryptionAlgorithms: [{ Value: "AES256-GCM-16" }],
              Phase1IntegrityAlgorithms: [{ Value: "SHA2-384" }],
              Phase1DHGroupNumbers: [{ Value: 20 }],
            },
            { OutsideIpAddress: "203.0.113.101", TunnelInsideCidr: "169.254.10.0/30", PreSharedKey: LAB_AWS_PSK },
          ],
        },
        CustomerGatewayConfiguration: `<vpn_connection><ipsec_tunnel><ike><pre_shared_key>${LAB_AWS_PSK}</pre_shared_key></ike></ipsec_tunnel></vpn_connection>`,
      } as never,
    ],
    vpcEndpoints: [
      {
        VpcEndpointId: ID.endpoint,
        VpcEndpointType: "Interface",
        VpcId: ID.prodVpc,
        ServiceName: "com.amazonaws.us-east-1.ssm",
        // The SDK's type capitalizes endpoint states; the collector reads them in any case.
        State: "Available",
        SubnetIds: [ID.prodSubnetA],
        Tags: tags("prod-ssm"),
      },
    ],
    loadBalancers: [
      {
        LoadBalancerArn: ID.loadBalancer,
        LoadBalancerName: "prod-web",
        Type: "application",
        Scheme: "internet-facing",
        VpcId: ID.prodVpc,
        DNSName: "prod-web-0001.us-east-1.elb.example.com",
        State: { Code: "active" },
        AvailabilityZones: [
          { ZoneName: "us-east-1a", SubnetId: ID.prodSubnetA },
          { ZoneName: "us-east-1b", SubnetId: ID.prodSubnetB },
        ],
      },
    ],
    directConnectConnections: [{ connectionId: ID.dxConnection, connectionName: "corp-dx-1", location: "EqDC2", bandwidth: "1Gbps", connectionState: "available" }],
    directConnectGateways: [{ directConnectGatewayId: ID.dxGateway, directConnectGatewayName: "corp-dxgw", amazonSideAsn: 64513, ownerAccount: LAB_AWS_ACCOUNT, directConnectGatewayState: "available" }],
    directConnectVirtualInterfaces: [
      {
        virtualInterfaceId: ID.dxVif,
        virtualInterfaceName: "corp-transit-vif",
        virtualInterfaceType: "transit",
        virtualInterfaceState: "available",
        connectionId: ID.dxConnection,
        directConnectGatewayId: ID.dxGateway,
        vlan: 101,
        asn: 65010,
        amazonAddress: "198.51.100.241/30",
        customerAddress: "198.51.100.242/30",
        amazonSideAsn: 64513,
        bgpPeers: [{ bgpStatus: "up", bgpPeerState: "available", asn: 65010, addressFamily: "ipv4", amazonAddress: "198.51.100.241/30", customerAddress: "198.51.100.242/30" }],
      },
    ],
    instances: [
      {
        InstanceId: ID.web1,
        InstanceType: "t3.medium",
        PrivateIpAddress: "198.51.100.150",
        State: { Name: "running" },
        Placement: { AvailabilityZone: "us-east-1a" },
        Tags: tags("web-1"),
        NetworkInterfaces: [
          { NetworkInterfaceId: "eni-0a1b2c3d4e5f60201", SubnetId: ID.prodSubnetA, VpcId: ID.prodVpc, Status: "in-use", PrivateIpAddresses: [{ PrivateIpAddress: "198.51.100.150" }] },
        ],
      },
      {
        InstanceId: ID.web2,
        InstanceType: "t3.medium",
        PrivateIpAddress: "198.51.100.170",
        State: { Name: "running" },
        Placement: { AvailabilityZone: "us-east-1b" },
        Tags: tags("web-2"),
        NetworkInterfaces: [
          { NetworkInterfaceId: "eni-0a1b2c3d4e5f60202", SubnetId: ID.prodSubnetB, VpcId: ID.prodVpc, Status: "in-use", PrivateIpAddresses: [{ PrivateIpAddress: "198.51.100.170" }] },
        ],
      },
    ],
  };
}

/** The lab's account: us-east-1 reads, eu-west-1 refuses (the key has no permission there). */
export function labAwsAccount(): FakeAwsAccount {
  return {
    accessKeyId: LAB_AWS_ACCESS_KEY_ID,
    secretAccessKey: LAB_AWS_SECRET,
    account: LAB_AWS_ACCOUNT,
    role: { arn: LAB_AWS_ROLE, externalId: LAB_AWS_EXTERNAL_ID },
    regions: {
      "us-east-1": labUsEast1(),
      "eu-west-1": { error: { name: "UnauthorizedOperation", message: "You are not authorized to perform this operation." } },
    },
  };
}
