// A fake GCP organization behind the GcpApi seam, for tests and the lab. Items
// are written the way the Compute Engine REST API returns them and pass
// through the real adapter's plainItem, so the key scrubbing under test is the
// real one. Every ID, name, and address is a placeholder: documentation
// ranges and link-local BGP addresses only.
import { createPrivateKey, createPublicKey, generateKeyPairSync } from "node:crypto";
import type { GcpApi, GcpApiFactory, GcpCredential, GcpItem, GcpList } from "../src/cloud/gcp/api.js";
import { plainItem } from "../src/cloud/gcp/sdk.js";

export const LAB_GCP_PROJECT = "lab-network-01";
/** A project the lab's service account may not read. */
export const LAB_GCP_LOCKED_PROJECT = "lab-locked-01";
/** A partner's project, peered with but never read. */
export const LAB_GCP_PARTNER_PROJECT = "partner-shared-01";
export const LAB_GCP_EMAIL = `nerdpoll-reader@${LAB_GCP_PROJECT}.iam.gserviceaccount.com`;
/** Key material in the fixtures that must never be stored, logged, or returned. */
export const LAB_GCP_PSK = "placeholder-gcp-psk-never-stored-0001";
export const LAB_GCP_PSK_HASH = "placeholder-gcp-psk-hash-never-stored";
export const LAB_GCP_PAIRING_KEY = "placeholder-gcp-pairing-key-never-stored/us-central1/1";

type Item = Record<string, unknown>;

export type FakeGcpProject = { id: string; lists: Partial<Record<GcpList, Item[]>>; routerStatus?: Record<string, Item> } | { id: string; error: { code: number; message: string } };

export type FakeGcpAccount = {
  clientEmail: string;
  /** The account's public key, as PEM: a credential whose private key does not match is refused. Omitted, any RSA key signs in (the lab). */
  publicKey?: string;
  projects: FakeGcpProject[];
};

/** A new placeholder service account key pair, made at run time so no key is ever committed. */
export function placeholderKeyPair(): { privateKey: string; publicKey: string } {
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return { privateKey: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(), publicKey: pair.publicKey.export({ type: "spki", format: "pem" }).toString() };
}

/** A service account key file, as the Google Cloud console downloads it. */
export function gcpKeyFile(privateKey: string, overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    type: "service_account",
    project_id: LAB_GCP_PROJECT,
    private_key_id: "0000000000000000000000000000000000000001",
    private_key: privateKey,
    client_email: LAB_GCP_EMAIL,
    client_id: "100000000000000000001",
    auth_uri: "https://accounts.google.com/o/oauth2/auth",
    token_uri: "https://oauth2.googleapis.com/token",
    auth_provider_x509_cert_url: "https://www.googleapis.com/oauth2/v1/certs",
    client_x509_cert_url: `https://www.googleapis.com/robot/v1/metadata/x509/${encodeURIComponent(LAB_GCP_EMAIL)}`,
    universe_domain: "googleapis.com",
    ...overrides,
  });
}

/** How google-auth-library reports a refused token exchange. */
function grantError(message: string): Error {
  return Object.assign(new Error(message), { name: "GaxiosError" });
}

/** How google-gax reports a refused call: a gRPC code, the HTTP status, and Google's message. */
export function googleError(code: number, message: string): Error {
  const status = { 3: 400, 5: 404, 7: 403, 8: 429, 14: 503, 16: 401 }[code] ?? 500;
  return Object.assign(new Error(message), { name: "GoogleError", code, httpStatusCode: status });
}

export function fakeGcpFactory(accounts: FakeGcpAccount[], calls: string[] = []): GcpApiFactory {
  return (credential: GcpCredential): GcpApi => {
    let signedIn: FakeGcpAccount | undefined;
    const signIn = (): FakeGcpAccount => {
      if (signedIn) return signedIn;
      const account = accounts.find((item) => item.clientEmail === credential.clientEmail);
      if (!account) throw grantError("invalid_grant: Invalid grant: account not found");
      if (account.publicKey) {
        const derived = createPublicKey(createPrivateKey(credential.privateKey)).export({ type: "spki", format: "pem" }).toString();
        if (derived !== account.publicKey) throw grantError("invalid_grant: Invalid JWT Signature.");
      }
      signedIn = account;
      return account;
    };
    const project = (id: string) => {
      const found = signIn().projects.find((item) => item.id === id);
      if (!found) throw googleError(7, `Required 'compute.networks.list' permission for 'projects/${id}'`);
      if ("error" in found) throw googleError(found.error.code, found.error.message);
      return found;
    };
    return {
      async signIn() {
        calls.push("signIn");
        signIn();
      },
      async list(projectId: string, list: GcpList): Promise<GcpItem[]> {
        calls.push(`${projectId}:${list}`);
        return (project(projectId).lists[list] ?? []).map(plainItem);
      },
      async routerStatus(projectId: string, region: string, router: string): Promise<GcpItem> {
        calls.push(`${projectId}:routerStatus ${region}/${router}`);
        const status = project(projectId).routerStatus?.[`${region}/${router}`];
        if (!status) throw googleError(5, `The resource 'projects/${projectId}/regions/${region}/routers/${router}' was not found`);
        return plainItem(status);
      },
      close() {},
    };
  };
}

const API = "https://www.googleapis.com/compute/v1/";
const P = LAB_GCP_PROJECT;
const link = (path: string, project = P) => `${API}projects/${project}/${path}`;

export const LAB_GCP_IDS = {
  prodVpc: `projects/${P}/global/networks/prod-network`,
  sharedVpc: `projects/${P}/global/networks/shared-network`,
  partnerVpc: `projects/${LAB_GCP_PARTNER_PROJECT}/global/networks/partner-network`,
  router: `projects/${P}/regions/us-central1/routers/cr-central`,
  haVpn: `projects/${P}/regions/us-central1/vpnGateways/ha-vpn-central`,
  classicVpn: `projects/${P}/regions/us-east1/targetVpnGateways/classic-vpn-east`,
  externalGateway: `projects/${P}/global/externalVpnGateways/branch-peer`,
  attachment: `projects/${P}/regions/us-central1/interconnectAttachments/ic-vlan-100`,
  internalLb: `projects/${P}/regions/us-central1/forwardingRules/app-int-lb`,
  webLb: `projects/${P}/global/forwardingRules/web-lb`,
  vm1: `projects/${P}/zones/us-central1-a/instances/app-gce-1`,
  vm2: `projects/${P}/zones/us-central1-a/instances/app-gce-2`,
} as const;

/**
 * The lab project: two VPC networks peered with each other and with a
 * partner's network; a Cloud Router whose BGP sessions run over two HA VPN
 * tunnels to an external VPN gateway (one up, one down) and over a Partner
 * Interconnect VLAN attachment; a Classic VPN tunnel; an internal and an
 * external forwarding rule; and two VM instances, one running.
 */
export function labGcpProject(): FakeGcpProject {
  const central = link("regions/us-central1");
  const east = link("regions/us-east1");
  const prodVpc = link("global/networks/prod-network");
  const sharedVpc = link("global/networks/shared-network");
  const appSubnet = link("regions/us-central1/subnetworks/app");
  const dataSubnet = link("regions/us-east1/subnetworks/data");
  const sharedSubnet = link("regions/us-central1/subnetworks/shared");
  const haVpn = link("regions/us-central1/vpnGateways/ha-vpn-central");
  const classicVpn = link("regions/us-east1/targetVpnGateways/classic-vpn-east");
  const router = link("regions/us-central1/routers/cr-central");
  const external = link("global/externalVpnGateways/branch-peer");
  const tunnel = (name: string) => link(`regions/us-central1/vpnTunnels/${name}`);
  const attachment = link("regions/us-central1/interconnectAttachments/ic-vlan-100");
  return {
    id: P,
    lists: {
      networks: [
        {
          kind: "compute#network",
          id: "1000000000000000001",
          name: "prod-network",
          selfLink: prodVpc,
          autoCreateSubnetworks: false,
          mtu: 1460,
          routingConfig: { routingMode: "GLOBAL" },
          subnetworks: [appSubnet, dataSubnet],
          peerings: [
            { name: "prod-to-shared", network: sharedVpc, state: "ACTIVE", stateDetails: "[2026-01-01T00:00:00.000-08:00]: Connected.", exchangeSubnetRoutes: true },
            { name: "prod-to-partner", network: link("global/networks/partner-network", LAB_GCP_PARTNER_PROJECT), state: "ACTIVE", exchangeSubnetRoutes: true },
            { name: "prod-to-old", network: link("global/networks/old-network"), state: "INACTIVE", stateDetails: "[2026-01-01T00:00:00.000-08:00]: Waiting for peer network to connect." },
          ],
        },
        {
          kind: "compute#network",
          id: "1000000000000000002",
          name: "shared-network",
          selfLink: sharedVpc,
          autoCreateSubnetworks: false,
          mtu: 1500,
          routingConfig: { routingMode: "REGIONAL" },
          subnetworks: [sharedSubnet],
          peerings: [{ name: "shared-to-prod", network: prodVpc, state: "ACTIVE", exchangeSubnetRoutes: true }],
        },
      ],
      subnetworks: [
        {
          name: "app",
          selfLink: appSubnet,
          network: prodVpc,
          region: central,
          ipCidrRange: "198.51.100.32/28",
          gatewayAddress: "198.51.100.33",
          secondaryIpRanges: [{ rangeName: "pods", ipCidrRange: "198.51.100.112/28" }],
          stackType: "IPV4_IPV6",
          ipv6CidrRange: "2001:db8:c::/64",
          purpose: "PRIVATE",
          privateIpGoogleAccess: true,
        },
        { name: "data", selfLink: dataSubnet, network: prodVpc, region: east, ipCidrRange: "198.51.100.48/28", gatewayAddress: "198.51.100.49", purpose: "PRIVATE" },
        { name: "shared", selfLink: sharedSubnet, network: sharedVpc, region: central, ipCidrRange: "198.51.100.96/28", gatewayAddress: "198.51.100.97", purpose: "PRIVATE" },
      ],
      routers: [
        {
          name: "cr-central",
          selfLink: router,
          region: central,
          network: prodVpc,
          bgp: { asn: 64514, advertiseMode: "DEFAULT", keepaliveInterval: 20 },
          interfaces: [
            { name: "if-tunnel-0", ipRange: "169.254.10.1/30", linkedVpnTunnel: tunnel("tunnel-0") },
            { name: "if-tunnel-1", ipRange: "169.254.11.1/30", linkedVpnTunnel: tunnel("tunnel-1") },
            { name: "if-ic-100", ipRange: "169.254.20.1/29", linkedInterconnectAttachment: attachment, managementType: "MANAGED_BY_ATTACHMENT" },
          ],
          bgpPeers: [
            { name: "peer-tunnel-0", interfaceName: "if-tunnel-0", ipAddress: "169.254.10.1", peerIpAddress: "169.254.10.2", peerAsn: 65010, enable: "TRUE", md5AuthenticationKeyName: "" },
            { name: "peer-tunnel-1", interfaceName: "if-tunnel-1", ipAddress: "169.254.11.1", peerIpAddress: "169.254.11.2", peerAsn: 65010, enable: "TRUE" },
            { name: "peer-ic-100", interfaceName: "if-ic-100", ipAddress: "169.254.20.1", peerIpAddress: "169.254.20.2", peerAsn: 65020, enable: "TRUE", managementType: "MANAGED_BY_ATTACHMENT" },
          ],
          md5AuthenticationKeys: [{ name: "bgp-md5", key: LAB_GCP_PSK }],
          nats: [{ name: "central-nat", natIpAllocateOption: "AUTO_ONLY", sourceSubnetworkIpRangesToNat: "ALL_SUBNETWORKS_ALL_IP_RANGES" }],
        },
      ],
      vpnGateways: [
        {
          name: "ha-vpn-central",
          selfLink: haVpn,
          region: central,
          network: prodVpc,
          stackType: "IPV4_ONLY",
          vpnInterfaces: [
            { id: 0, ipAddress: "203.0.113.20" },
            { id: 1, ipAddress: "203.0.113.21" },
          ],
        },
      ],
      targetVpnGateways: [{ name: "classic-vpn-east", selfLink: classicVpn, region: east, network: prodVpc, status: "READY", forwardingRules: [link("regions/us-east1/forwardingRules/classic-vpn-esp")], tunnels: [link("regions/us-east1/vpnTunnels/classic-tunnel")] }],
      vpnTunnels: [
        {
          name: "tunnel-0",
          selfLink: tunnel("tunnel-0"),
          region: central,
          vpnGateway: haVpn,
          vpnGatewayInterface: 0,
          peerExternalGateway: external,
          peerExternalGatewayInterface: 0,
          peerIp: "203.0.113.46",
          router,
          ikeVersion: 2,
          status: "ESTABLISHED",
          detailedStatus: "Tunnel is up and running.",
          sharedSecret: LAB_GCP_PSK,
          sharedSecretHash: LAB_GCP_PSK_HASH,
        },
        {
          name: "tunnel-1",
          selfLink: tunnel("tunnel-1"),
          region: central,
          vpnGateway: haVpn,
          vpnGatewayInterface: 1,
          peerExternalGateway: external,
          peerExternalGatewayInterface: 1,
          peerIp: "203.0.113.45",
          router,
          ikeVersion: 2,
          status: "NO_INCOMING_PACKETS",
          detailedStatus: "No incoming packets from peer.",
          sharedSecret: LAB_GCP_PSK,
          sharedSecretHash: LAB_GCP_PSK_HASH,
        },
        {
          name: "classic-tunnel",
          selfLink: link("regions/us-east1/vpnTunnels/classic-tunnel"),
          region: east,
          targetVpnGateway: classicVpn,
          peerIp: "203.0.113.50",
          ikeVersion: 1,
          status: "ESTABLISHED",
          sharedSecret: LAB_GCP_PSK,
          sharedSecretHash: LAB_GCP_PSK_HASH,
        },
      ],
      externalVpnGateways: [
        {
          name: "branch-peer",
          selfLink: external,
          redundancyType: "TWO_IPS_REDUNDANCY",
          interfaces: [
            { id: 0, ipAddress: "203.0.113.46" },
            { id: 1, ipAddress: "203.0.113.45" },
          ],
        },
      ],
      interconnectAttachments: [
        {
          name: "ic-vlan-100",
          selfLink: attachment,
          region: central,
          router,
          type: "PARTNER",
          vlanTag8021q: 100,
          bandwidth: "BPS_1G",
          edgeAvailabilityDomain: "AVAILABILITY_DOMAIN_1",
          cloudRouterIpAddress: "169.254.20.1/29",
          customerRouterIpAddress: "169.254.20.2/29",
          operationalStatus: "OS_ACTIVE",
          state: "ACTIVE",
          pairingKey: LAB_GCP_PAIRING_KEY,
          partnerMetadata: { partnerName: "Example Partner", interconnectName: "example-ix", portalUrl: "https://partner.example.com" },
        },
      ],
      forwardingRules: [
        { name: "classic-vpn-esp", selfLink: link("regions/us-east1/forwardingRules/classic-vpn-esp"), region: east, IPAddress: "203.0.113.30", IPProtocol: "ESP", target: classicVpn },
        {
          name: "app-int-lb",
          selfLink: link("regions/us-central1/forwardingRules/app-int-lb"),
          region: central,
          IPAddress: "198.51.100.40",
          IPProtocol: "TCP",
          ports: ["80", "443"],
          loadBalancingScheme: "INTERNAL",
          network: prodVpc,
          subnetwork: appSubnet,
          backendService: link("regions/us-central1/backendServices/app-backend"),
          networkTier: "PREMIUM",
        },
        {
          name: "web-lb",
          selfLink: link("global/forwardingRules/web-lb"),
          IPAddress: "203.0.113.31",
          IPProtocol: "TCP",
          portRange: "443-443",
          loadBalancingScheme: "EXTERNAL_MANAGED",
          target: link("global/targetHttpsProxies/web-proxy"),
          networkTier: "PREMIUM",
        },
      ],
      instances: [
        {
          name: "app-gce-1",
          selfLink: link("zones/us-central1-a/instances/app-gce-1"),
          zone: link("zones/us-central1-a"),
          machineType: link("zones/us-central1-a/machineTypes/e2-medium"),
          status: "RUNNING",
          canIpForward: false,
          networkInterfaces: [{ name: "nic0", network: prodVpc, subnetwork: appSubnet, networkIP: "198.51.100.34", accessConfigs: [{ name: "External NAT", natIP: "203.0.113.32" }] }],
        },
        {
          name: "app-gce-2",
          selfLink: link("zones/us-central1-a/instances/app-gce-2"),
          zone: link("zones/us-central1-a"),
          machineType: link("zones/us-central1-a/machineTypes/e2-small"),
          status: "TERMINATED",
          networkInterfaces: [{ name: "nic0", network: prodVpc, subnetwork: appSubnet, networkIP: "198.51.100.35" }],
        },
      ],
    },
    routerStatus: {
      "us-central1/cr-central": {
        network: prodVpc,
        bgpPeerStatus: [
          { name: "peer-tunnel-0", ipAddress: "169.254.10.1", peerIpAddress: "169.254.10.2", linkedVpnTunnel: tunnel("tunnel-0"), status: "UP", state: "Established", numLearnedRoutes: 2, uptime: "3 days" },
          { name: "peer-tunnel-1", ipAddress: "169.254.11.1", peerIpAddress: "169.254.11.2", linkedVpnTunnel: tunnel("tunnel-1"), status: "DOWN", state: "Active", numLearnedRoutes: 0 },
          { name: "peer-ic-100", ipAddress: "169.254.20.1", peerIpAddress: "169.254.20.2", status: "UP", state: "Established", numLearnedRoutes: 1 },
        ],
        bestRoutes: [
          { destRange: "192.0.2.0/24", nextHopIp: "169.254.10.2", priority: 100, routeStatus: "ACTIVE" },
          { destRange: "198.51.100.0/28", nextHopIp: "169.254.20.2", priority: 100, routeStatus: "ACTIVE" },
        ],
      },
    },
  };
}

export function labGcpAccount(): FakeGcpAccount {
  return {
    clientEmail: LAB_GCP_EMAIL,
    projects: [labGcpProject(), { id: LAB_GCP_LOCKED_PROJECT, error: { code: 7, message: `Required 'compute.networks.list' permission for 'projects/${LAB_GCP_LOCKED_PROJECT}'` } }],
  };
}
