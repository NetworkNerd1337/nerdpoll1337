// Shapes the NerdPoll API returns. Kept in step with server/src by hand.

export type Role = "admin" | "operator" | "user";

export type User = {
  id: number;
  username: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  notes: string;
  role: Role;
  builtin: boolean;
  disabled: boolean;
  mustChangePassword: boolean;
  /** The built-in admin has not set up its required two-factor sign-in yet. */
  mfaSetupRequired: boolean;
  mfaEnabled: boolean;
  /** Signs in through single sign-on (#135): no NerdPoll password or two-factor sign-in. */
  sso: boolean;
  locked: boolean;
  lastLoginAt: string | null;
  passwordChangedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

/** What this installation is among distributed nodes (#162). */
export type NodeRole = "standalone" | "master" | "standby" | "slave";

export type ClusterNode = {
  id: string;
  name: string;
  role: "master" | "slave";
  /** A polling agent on a network device (#204), not a whole NerdPoll. */
  agent: boolean;
  self: boolean;
  /** Of the masters, the one in charge now. The other is the HA master (#165). */
  active: boolean;
  /** The masters it says it does not reach. */
  misses: string[];
  /** version: it answers, but runs another version, so it gets no work. */
  state: "online" | "offline" | "version" | "away";
  address: string;
  ip: string;
  version: string;
  lastSeenAt: string | null;
  joinedAt: string;
  clockSkewSeconds: number | null;
  /** How many addresses it is reading now (#163). */
  jobs: number;
  /** The networks it polls; `only` when no other node does. */
  networks: { id: number; name: string; only: boolean }[];
};

/** A connection between two nodes (#315): of a slave to its master (work) or to the other one (spare), or the copy from the master to the HA master. */
export type ClusterLink = { from: string; to: string; kind: "work" | "spare" | "copy"; state: "up" | "down" | "unknown"; ms: number | null };

/** The last comparison of the two masters' copies (#313). */
export type ClusterComparison = { running: boolean; at: string | null; tables: number; rows: number; differ: { table: string; here: number; there: number }[]; problem: string };

/** One node with everything known about it (#314). */
export type ClusterNodeDetails = {
  node: ClusterNode;
  facts: {
    host: string;
    container: boolean;
    os: string;
    kernel: string;
    arch: string;
    node: string;
    cpus: number;
    memory: number;
    addresses: { name: string; address: string }[];
    startedAt: string;
  } | null;
  runningSince: string | null;
  reads: { done: number; since: string } | null;
  links: ClusterLink[];
  /** Null for anyone but an administrator. */
  problems: { at: string; level: "warn" | "error"; text: string }[] | null;
  history: { at: string; kind: string; detail: string }[];
  /** The switch NerdPoll installed the agent on. */
  installedOn: { address: string; device: string } | null;
};

/** The polling agents (#204): the file, and the ones NerdPoll installed. */
export type AgentFile = { name: string; image: string; version: string; arch: string; size: number; sha256: string };
export type AgentSettings = {
  name: string;
  port: "app" | "management";
  vlan: number | null;
  address: string;
  prefix: number;
  gateway: string;
  dns: string;
  allowUnsigned: boolean;
  save: boolean;
};
export type AgentInstall = {
  id: number;
  name: string;
  address: string;
  device: string;
  credentialId: number | null;
  settings: Omit<AgentSettings, "name">;
  version: string;
  outdated: boolean;
  status: "working" | "installed" | "failed";
  action: "install" | "update" | "remove";
  error: string;
  node: { id: string; name: string; state: ClusterNode["state"] } | null;
  startedBy: string;
  startedAt: string;
  finishedAt: string | null;
};
export type AgentStep = { title: string; commands: string[] };
export type AgentCheck = {
  ready: boolean;
  facts: { hostname: string; model: string; version: string };
  findings: { level: "ok" | "warning" | "problem"; title: string; detail: string }[];
  hostKey: string;
  hostKeyKnown: boolean;
  steps: AgentStep[];
  plan: string;
  file: AgentFile;
};

export type ClusterStatus = {
  role: NodeRole;
  cluster: { name: string } | null;
  node: { id: string; name: string } | null;
  listener: { address: string; port: number; open: boolean; error: string; localOnly: boolean } | null;
  /** With an HA master (#165): how it stands, seen from either master. */
  ha: {
    autoTakeover: boolean;
    standby: string;
    copy: "in_step" | "copying" | "behind" | "offline";
    behindSeconds: number;
    problem: string;
    takeover: { note: string; inSeconds: number | null } | null;
    /** On the master. */
    comparison: ClusterComparison | null;
  } | null;
  /** On a slave: every master it knows. */
  masters: { id: string; name: string; address: string; active: boolean; state: ClusterLink["state"]; ms: number | null }[];
  master: { name: string; address: string; reachable: boolean; lastContactAt: string | null; error: string; removed: boolean } | null;
  joining: { addresses: string[]; error: string } | null;
  /** On a slave: how many addresses it is reading for the master now (#163). */
  jobs: number;
  nodes: ClusterNode[];
  /** On either master. */
  links: ClusterLink[];
  joinTokens: { id: string; role: "master" | "slave"; createdBy: string; expiresAt: string; replaces: string }[];
  restored: { name: string; slaves: number } | null;
  defaults: { nodeName: string; port: number; address: string };
  /** What the administrator should still do, after leaving a master that did not answer. */
  note?: string;
};

/** What the sign-in page learns about single sign-on (#135). */
export type OidcPublic = { enabled: boolean; name: string; localSignIn: "everyone" | "builtin" };

export type OidcSettings = {
  enabled: boolean;
  name: string;
  issuer: string;
  clientId: string;
  hasClientSecret: boolean;
  scopes: string;
  usernameClaim: string;
  groupsClaim: string;
  adminGroups: string;
  operatorGroups: string;
  viewerGroups: string;
  defaultRole: "none" | "user";
  localSignIn: "everyone" | "builtin";
  redirectUri: string;
  allowHttp: boolean;
  updatedAt: string | null;
};

export type OidcTest = {
  ok: boolean;
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  userinfoEndpoint: string | null;
  signingAlgorithms: string[];
  pkceS256: boolean | null;
  keys: number;
  notes: string[];
  message: string;
};

export type CredentialKind = "snmp_v2c" | "snmp_v3" | "ssh" | "aws" | "azure" | "gcp" | "gnmi" | "unifi" | "meraki" | "mist" | "aruba_central" | "catalyst_center" | "vcenter" | "proxmox";
export type SnmpLevel = "noAuthNoPriv" | "authNoPriv" | "authPriv";
export type SecretField = "secret" | "authKey" | "privKey" | "privateKey" | "passphrase" | "externalId";

export type AzureCloud = "public" | "usgovernment" | "china";

export type Credential = {
  id: number;
  name: string;
  kind: CredentialKind;
  description: string;
  username?: string;
  snmpLevel?: SnmpLevel | null;
  authProtocol?: string | null;
  privProtocol?: string | null;
  context?: string;
  /** AWS: the role NerdPoll assumes, or "" for none. */
  roleArn?: string;
  /** Azure: the directory (tenant) ID. The application (client) ID is username. */
  tenantId?: string;
  /** Azure: the cloud it signs in to (#330). */
  cloud?: AzureCloud | null;
  /** GCP: the project of the service account's key file. The service account's email is username. */
  projectId?: string;
  /** gNMI (#155): how it connects. The client key is only reported as set (has.privateKey). */
  gnmi?: { caCertificate: string; clientCertificate: string; tlsServerName: string; plaintext: boolean } | null;
  /** A controller (#305): its address, and how its certificate is checked. */
  controller?: { url: string; caCertificate: string; tlsServerName: string } | null;
  has?: Record<SecretField, boolean>;
  usedBy?: { id: number; name: string }[];
  /** How many devices last answered to it, or cloud resources it read (#264). */
  deviceCount?: number;
  /** SNMP only: the crypto inventory's rating of a device that answers to it. */
  protection?: { rating: "current" | "weak" | "unprotected"; detail: string; advice: string } | null;
  createdAt?: string;
  updatedAt?: string;
};

export type SshMode = "off" | "fallback" | "always";
/** gNMI polling (#156): off, only for devices that do not answer SNMP, or before SNMP. */
export type GnmiMode = "off" | "fallback" | "prefer";
export type NetworkKind = "devices" | "aws" | "azure" | "gcp" | "unifi" | "meraki" | "mist" | "aruba_central" | "catalyst_center" | "vcenter" | "proxmox";

export type NetworkInput = {
  name: string;
  kind: NetworkKind;
  cloudCredentialId: number | null;
  /** AWS: regions, one per line. Azure: subscription IDs, one per line, or "" for every subscription the credential can read. GCP: project IDs, one per line. A controller: sites, or organizations and what is in them; "" for all. */
  cloudScope: string;
  includeInstances: boolean;
  description: string;
  site: string;
  targets: string;
  exclusions: string;
  snmpCredentialIds: number[];
  sshCredentialIds: number[];
  sshMode: SshMode;
  sshDiscovery: boolean;
  /** Read the switches' forwarding tables for the hosts on their access ports. */
  collectEndpoints: boolean;
  /** Back up each device's configuration over SSH on every scan (#134). */
  configBackups: boolean;
  /** Read a device again when it sends a trap or a syslog message about a change (#309). */
  rescanOnMessages: boolean;
  /** Days without an answer before a device is marked stale. 0: off. */
  staleAfterDays: number;
  /** Days without an answer before a device is removed. 0: off. */
  removeAfterDays: number;
  /** Leave stale devices out of outputs: NerdGram diagrams and HTTP feeds; a NetBox sync leaves them as they are. */
  omitStale: boolean;
  snmpPort: number;
  snmpTimeoutMs: number;
  snmpRetries: number;
  concurrency: number;
  crawlNeighbors: boolean;
  crawlScope: string;
  crawlDepth: number;
  scheduleEnabled: boolean;
  scheduleMinutes: number;
  /** The ports a crypto scan tries (#92), and the custom tier's own ports and ranges. */
  cryptoPortTier: CryptoPortTier;
  cryptoCustomPorts: string;
  /** A crypto scan on its own schedule, apart from discovery; needs crypto scans allowed. */
  cryptoScheduleEnabled: boolean;
  cryptoScheduleMinutes: number;
  cryptoScheduleScope: CryptoScope;
  /** Also try IKE on UDP 500 and 4500 DTLS on 4433, 3391, and 5684 (#93), and QUIC on 443 and 853 (#332); off by default. */
  cryptoUdp: boolean;
  /** gNMI polling (#156): the mode, the port (9339 by default), and the gNMI credentials, tried in order. */
  gnmiMode: GnmiMode;
  gnmiPort: number;
  gnmiCredentialIds: number[];
  /** The nodes of a cluster that poll it (#163): node IDs, "master", or "all". Empty when the only one was removed. */
  pollNodes: string[];
};

export type Network = NetworkInput & {
  id: number;
  nextRunAt: string | null;
  lastRunAt: string | null;
  deviceCount: number;
  lastRun: { id: number; status: string; finishedAt: string | null; devicesFound: number } | null;
  /** Crypto scans (#88): allowed by an administrator, who, and when. */
  cryptoAllowed: boolean;
  cryptoAuthorizedBy: string;
  cryptoAuthorizedAt: string | null;
  cryptoNextRunAt: string | null;
  cryptoLastRunAt: string | null;
  /** Network import (#133): the NetBox connection and site it was imported from. */
  netboxSite: { connectionId: number; siteId: number } | null;
  createdAt: string;
  updatedAt: string;
};

export type ImportAction = "new" | "update" | "unchanged" | "skipped" | "error";

/** One row of a network import's plan (#133). */
export type ImportRow = {
  line: number;
  name: string;
  action: ImportAction;
  reason: string;
  changes: string[];
  site: string;
  hostCount: number;
  networkId: number | null;
  netboxSite: { id: number; name: string } | null;
};

/** POST /api/networks/import/preview and the other import routes. */
export type ImportPlan = { rows: ImportRow[]; counts: Record<ImportAction, number>; ignoredColumns: string[]; message: string };

export type ScanStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

export type ScanRun = {
  id: number;
  networkId: number;
  networkName: string;
  /** For a cloud network, hostsTotal and hostsDone count regions. */
  networkKind: NetworkKind;
  /** message: a device sent a trap or a syslog message, and only it was read (#309). requestedBy then says what about. */
  trigger: "manual" | "schedule" | "message";
  requestedBy: string;
  status: ScanStatus;
  startedAt: string | null;
  finishedAt: string | null;
  hostsTotal: number;
  hostsDone: number;
  devicesFound: number;
  devicesNew: number;
  /** Changes found since the scan before; null while running, or for a run from before change history. */
  changeCount: number | null;
  /** Such as `1 device found, 1 link lost`; empty when there were none. */
  changeSummary: string;
  error: string;
  createdAt: string;
  /** How many times the scan resumed after NerdPoll restarted (#110). */
  resumes: number;
};

export type Device = {
  id: number;
  networkId: number | null;
  networkName: string;
  name: string;
  managementIp: string;
  hostname: string;
  sysName: string;
  sysDescr: string;
  sysObjectId: string;
  sysObjectName: string;
  /** The model's name in an imported MIB, without its module. */
  productName: string;
  sysLocation: string;
  sysContact: string;
  uptimeSeconds: number | null;
  vendor: string;
  platform: string;
  osVersion: string;
  model: string;
  serial: string;
  role: string;
  site: string;
  /** reachable: answers TCP on a management port but neither SNMP nor SSH, shown as "no management access". */
  status: "up" | "reachable" | "unreachable";
  /** With status reachable: what answered, such as "22 open, 443 refused". */
  tcpAnswer: string;
  snmpVersion: string;
  snmpCredentialName: string;
  /** For a device read over gNMI: the gNMI credential that answered (#156). */
  gnmiCredentialName: string;
  polledVia: "snmp" | "ssh" | "gnmi" | "aws" | "azure" | "gcp" | "unifi" | "meraki" | "mist" | "aruba_central" | "catalyst_center" | "vcenter" | "proxmox";
  /** Read through a controller (#305): the site, or the network of an organization, it is in; and the MAC address the controller knows it by. */
  controllerSite: string;
  baseMac: string;
  /** The node of a cluster that last read it (#163), or "". */
  polledNode: string;
  cloudResourceId: string;
  cloudAccount: string;
  cloudRegion: string;
  sshHostKey: string;
  /** When it first presented another SSH host key than the stored one, while that lasts. */
  hostKeyChangedAt: string | null;
  interfaceCount: number;
  neighborCount: number;
  endpointCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
  lastPolledAt: string;
  /** When the device went stale; null when it is not stale. */
  staleSince: string | null;
};

/** What a search found a device by, when no column shows it: the first match, and how many more. */
export type SearchMatch = { text: string; more: number };
export type DevicePage = { items: (Device & { matched: SearchMatch | null })[]; total: number; page: number; pageSize: number; pages: number; vendors: string[]; found: { interfaces: number; endpoints: number } | null };

/** The values in use for one shared filter (#262), and whether any device has none. */
export type FieldChoices = { values: string[]; none: boolean };
export type DeviceFilters = Record<"site" | "vendor" | "platform" | "osVersion" | "role", FieldChoices>;

export type DeviceInterface = {
  ifIndex: number;
  name: string;
  descr: string;
  alias: string;
  type: number | null;
  mtu: number | null;
  speedMbps: number | null;
  mac: string;
  adminStatus: string;
  operStatus: string;
  ipv4: { address: string; prefix: number }[];
  ipv6: { address: string; prefix: number }[];
  vrf: string;
  /** The port-channel (LAG) this interface is a member of, or "". */
  memberOf: string;
  /** An access port's VLAN or a trunk's VLANs (trunkVlans null: every VLAN); null on a routed port. */
  switchport: Switchport | null;
};

/** The device a row of the Interfaces or Endpoints tab (#261) is of. */
export type PartDevice = { id: number; name: string; managementIp: string; networkId: number | null; networkName: string };
export type InventoryInterface = DeviceInterface & { device: PartDevice };

export type Switchport = { mode: "access" | "trunk"; accessVlan: number | null; nativeVlan: number | null; trunkVlans: number[] | null };

export type Vlan = { id: number; name: string };

/** What a cloud provider says about a resource. */
export type CloudDetails = { facts: Record<string, string>; routes: { table: string; destination: string; target: string; state: string }[] };

export type DeviceNeighbor = {
  protocol: "cdp" | "lldp";
  source: "snmp" | "ssh" | "controller";
  localInterface: string;
  remoteName: string;
  remoteInterface: string;
  remotePlatform: string;
  remoteIp: string;
  remoteChassisId: string;
  remoteCapabilities: string;
  /** "" when the neighbor reported its address; "arp" or "dns" when NerdPoll found it. */
  remoteIpSource: "" | "arp" | "dns";
  knownDeviceId: number | null;
  identified: Identified | null;
  /** The access point it is, as its wireless controller says (#295). */
  accessPoint: { name: string; model: string; serial: string; controllerId: number; controllerName: string } | null;
  virtualMachine: NamedVirtualMachine | null;
};

/** The virtual machine a host is, by its MAC address, and the hypervisor's host it is on (#308). */
export type NamedVirtualMachine = { name: string; kind: "vm" | "container"; hostId: number; hostName: string };

/** A virtual machine or container on a hypervisor's host (#308). deviceId is set when NerdPoll polls it as a device too. */
export type VirtualMachine = {
  id: string;
  name: string;
  kind: "vm" | "container";
  status: "up" | "down" | "";
  guestOs: string;
  hostName: string;
  interfaces: { name: string; mac: string; ips: string[]; network: string; vlan: number }[];
  deviceId: number | null;
};

/** An access point a wireless controller manages (#295). NerdPoll does not poll it. */
export type AccessPoint = { mac: string; ethernetMac: string; name: string; model: string; serial: string; ip: string; osVersion: string; location: string; status: "up" | "down" | "" };

export type TunnelEnd = { deviceId: number; deviceName: string; networkId: number | null; networkName: string; name: string; interface: string; address: string; state: "up" | "down" | "unknown" };
/** An IPsec tunnel a device lists (#334), with its far end where one device holds the address. */
export type DeviceTunnel = {
  id: number;
  a: TunnelEnd;
  b: (TunnelEnd & { listed: boolean; cloud: boolean }) | null;
  remoteAddress: string;
  state: "up" | "down" | "unknown";
  ikeVersion: 0 | 1 | 2;
  ike: { encryption: string; integrity: string; group: string };
  esp: { encryption: string; integrity: string };
  weak: string[];
};
export type DeviceTunnels = Paged<DeviceTunnel> & { counts: { all: number; up: number; down: number; weak: number } };

type RedundancyRole = "active" | "standby" | "";
/** A device's place in a gateway group, a firewall pair (#296), or an MLAG pair (#301). others: members NerdPoll does not poll, as far as this one names them. */
export type DeviceRedundancy = {
  kind: "hsrp" | "vrrp" | "ha" | "mlag";
  interface: string;
  group: number | null;
  addresses: string[];
  role: RedundancyRole;
  state: string;
  priority: number | null;
  unit: "" | "primary" | "secondary";
  mode: string;
  members: { deviceId: number; name: string; interface: string; role: RedundancyRole; state: string }[];
  others: { name: string; serial: string; address: string; state: string }[];
  /** The port-channels an MLAG pair shares. */
  ports: string[];
};

/** A switch's place in its spanning tree (#300). root.deviceId is null when no device of the network has the root's bridge address. */
export type DeviceSpanningTree = {
  bridgeMac: string;
  isRoot: boolean;
  root: { mac: string; priority: number; deviceId: number | null; name: string };
  rootCost: number | null;
  rootPort: string;
  blocked: { interface: string; state: "blocking" | "broken" }[];
};

export type RoutingPeer = {
  protocol: "bgp" | "ospf" | "eigrp" | "isis";
  source: "snmp" | "ssh";
  localInterface: string;
  localAddress: string;
  remoteAddress: string;
  remoteId: string;
  /** The device's own BGP identifier, router ID, or IS-IS system ID for the session, or "" when the source does not say. */
  localId: string;
  remoteAs: number | null;
  state: string;
  up: boolean;
  /** The VRF the session is in, or "" for the default table. */
  vrf: string;
  knownDeviceId: number | null;
};

export type DeviceLink = {
  kind: "cloud" | "cdp" | "lldp" | "ipsec" | "ospf" | "bgp" | "eigrp" | "isis" | "mac" | "subnet";
  label: string;
  inferred: boolean;
  localInterface: string;
  remoteDeviceId: number | null;
  remoteName: string;
  remoteInterface: string;
  /** For a port-channel link: the member ports at each end. */
  members: { localInterface: string; remoteInterface: string }[];
  /** The ends where spanning tree does not forward (#300). */
  blocked: ("local" | "remote")[];
};

export type Mib = {
  id: number;
  moduleName: string;
  fileName: string;
  objectCount: number;
  importedBy: string;
  createdAt: string;
  imports: string[];
  loaded: boolean;
  error: string;
  size: number;
  /** The date the file gives itself, or "". */
  lastUpdated: string;
  enterprise: number | null;
  vendor: string;
  missing: MibMissing[];
  /** How many devices it gives a model or vendor name. */
  devices: number;
};

/** A module that is not there, and how many names wait for it. */
export type MibMissing = { module: string; names: number };

/** What importing a file would do (#286). */
export type MibVerdict = {
  fileName: string;
  size: number;
  status: "new" | "newer" | "older" | "changed" | "same" | "builtIn" | "unreadable";
  modules: string[];
  objects: number;
  lastUpdated: string;
  error: string;
  line: number | null;
  replaces: { id: number; moduleName: string; lastUpdated: string; objects: number }[];
  missing: MibMissing[];
};

export type MibImpact = { modules: string[]; devices: { id: number; name: string }[]; dependents: { moduleName: string; missing: MibMissing[] }[] };

/** A vendor NerdPoll can name. `module` and `given` are set when only an imported MIB names it. */
export type MibVendor = { enterprise: number; vendor: string; module: string; given: string; oid: string };

export type ConsumerGroupBy = "" | "site" | "role" | "platform" | "vrf";

export type Consumer = {
  id: number;
  kind: "nerdgram";
  name: string;
  baseUrl: string;
  hasToken: boolean;
  enabled: boolean;
  autoSync: boolean;
  folder: string;
  view: "l2" | "l3" | "layered";
  /** One diagram of several networks, sent besides each network's own. */
  combined: { name: string; networkIds: number[] } | null;
  /** Every network, or only networkIds (#117). */
  allNetworks: boolean;
  networkIds: number[];
  /** NerdGram's layout of each diagram. '' groups nothing. */
  groupBy: ConsumerGroupBy;
  direction: "LR" | "TD";
  includeDown: boolean;
  allowHttp: boolean;
  /** Where links to NerdGram point, "" for baseUrl (#215). */
  linkUrl: string;
  /** NerdGram baselines NerdPoll keeps per diagram, its own only; 0 names none (#126). */
  baselineKeep: number;
  /** The facts NerdPoll sets as nerdpoll: tags on each device of a diagram after a sync; none: no tags (#127). */
  tagFacts: TagFact[];
  /** Check cabling against NerdGram's cable maps after each sync (#129). */
  cableCheck: boolean;
  /** Cable maps for a diagram that links none. */
  cableMaps: string[];
  /** Compare the IP and VLAN plans each diagram links with what is in use after a sync (#130). */
  planCheck: boolean;
  /** IP and VLAN plans for a diagram that links none. */
  ipPlans: string[];
  lastSyncAt: string | null;
  lastSyncStatus: string;
  lastSyncMessage: string;
  createdAt: string;
  updatedAt: string;
};

/** A fact NerdPoll can set as a nerdpoll: tag on a NerdGram diagram (#127). */
export type TagFact = "role" | "vendor" | "stale" | "crypto" | "changed";
export const TAG_FACTS: TagFact[] = ["role", "vendor", "stale", "crypto", "changed"];

/** One diagram a sync sent. The combined diagram has no network of its own: networkId is null and combined is true. */
/** url opens the diagram in NerdGram, when NerdGram holds it (#118). */
/** baseline is the NerdGram baseline the send named, when it changed the diagram (#126). */
export type SyncResult = { networkId: number | null; networkName: string; path: string; ok: boolean; message: string; combined?: boolean; url?: string; baseline?: { id: string; name: string }; tags?: { devices: number; added: number; removed: number }; lint?: DiagramLint; cabling?: CablingCounts; plans?: PlanTotals };

/** A cabling check summed over the maps a diagram was checked against (#129). */
export type CablingCounts = { maps: number; neighbors: number; matched: number; differences: number; unseen: number; leftOut: number };

export type CableFindingKind = "different" | "port" | "missing" | "no-port" | "incomplete" | "unnamed" | "unseen";

/** One thing NerdGram found comparing a cable map with neighbors. */
export type CableFinding = {
  kind: CableFindingKind;
  protocol: "cdp" | "lldp";
  device: string;
  port: string;
  neighbor: string;
  neighborPort: string;
  cable: string;
  message: string;
  deviceId: number | null;
  interface: string;
};

/** What Check cabling now did with one diagram. */
export type CablingResult = { diagramId: number; networkName: string; path: string; ok: boolean; message: string; cabling?: CablingCounts };

export type CheckKind = CableFindingKind | PlanFindingKind;

/** What can be accepted (#273): a crypto finding, or a difference from NerdGram's plans. */
export type AcceptanceSource = "crypto" | "check" | "config";

/** Who let a finding stand, when, why, and its last day (null: until someone stops it). */
export type Acceptance = { id: number; reason: string; until: string | null; by: string; at: string };

/** One difference from NerdGram's cable maps or IP plans (GET /api/checks). */
export type CheckRow = {
  key: string;
  accepted: Acceptance | null;
  check: "cabling" | "ipplan";
  kind: CheckKind;
  deviceId: number | null;
  device: string;
  networkId: number | null;
  networkName: string;
  subject: string;
  planned: string;
  found: string;
  message: string;
  plan: string;
  planName: string;
  planUrl: string | null;
  diagrams: { consumerName: string; networkId: number | null; networkName: string; path: string }[];
  checkedAt: string;
};

/** When one plan or cable map was last checked for one diagram. */
export type CheckStatus = {
  check: "cabling" | "ipplan";
  consumerName: string;
  networkId: number | null;
  networkName: string;
  path: string;
  plan: string;
  planName: string;
  planUrl: string | null;
  checkedAt: string | null;
  attemptedAt: string;
  error: string;
  matched: number;
  differences: number;
  unseen: number;
  more: number;
  /** Of the differences, how many are accepted, so not listed. */
  accepted: number;
};

export type CheckList = { items: CheckRow[]; total: number; page: number; pageSize: number; withoutDevice: number | null; checks: CheckStatus[] };

/** One diagram's last check against one cable map (GET /api/nerdgram/cabling). */
export type CableCheck = {
  id: number;
  diagramId: number;
  consumerId: number;
  consumerName: string;
  networkId: number | null;
  networkName: string;
  combined: boolean;
  diagramPath: string;
  mapPath: string;
  checkedAt: string | null;
  attemptedAt: string;
  neighbors: number;
  matched: number;
  differences: number;
  unseen: number;
  leftOut: number;
  more: number;
  findings: CableFinding[];
  notes: string[];
  error: string;
};

/** A plan check summed over the plans a diagram was checked against (#130). */
export type PlanTotals = { plans: number; addresses: number; vlans: number; matched: number; differences: number; unseen: number };

/** The kinds of IP and VLAN plan finding, in the order they are listed. Only unseen is not a difference. */
export type PlanFindingKind = "no-subnet" | "vrf" | "prefix-length" | "gateway" | "duplicate" | "host" | "vlan-missing" | "vlan-name" | "unseen";

/** One way what is in use differs from an IP and VLAN plan (#130). rowId names the plan row, table its table. */
export type PlanFinding = {
  kind: PlanFindingKind;
  message: string;
  deviceId: number | null;
  device: string;
  interface: string;
  address: string;
  vrf: string;
  vlan: number | null;
  table: "subnets" | "vlans" | "hosts";
  rowId: string | null;
};

/** What Check IP plans now did with one diagram (#130). */
export type PlanCheckResult = { diagramId: number; networkName: string; path: string; ok: boolean; message: string; plans?: PlanTotals };

/** One diagram's last check against one IP and VLAN plan (#130). planUrl is only given to an administrator. */
export type PlanCheck = {
  id: number;
  diagramId: number;
  consumerId: number;
  consumerName: string;
  networkId: number | null;
  networkName: string;
  combined: boolean;
  diagramPath: string;
  planPath: string;
  planName: string;
  planUrl: string | null;
  checkedAt: string | null;
  attemptedAt: string;
  addresses: number;
  vlans: number;
  matched: number;
  differences: number;
  unseen: number;
  more: number;
  findings: PlanFinding[];
  error: string;
};

/** NerdGram's library document kinds, as its find names them (#131). */
export type FactDocumentKind = "diagram" | "cablemap" | "circuits" | "runbook" | "racks" | "ipplan";

/** What NerdGram's impact report says depends on a device (#131): its totals and the first rows of each list. */
export type ImpactFacts = {
  totals: { power: number; powerDown: number; devices: number; circuits: number; cabling: number; addresses: number; documents: number };
  devices: { name: string; rack: string; lost: number }[];
  circuits: { id: string; carrier: string; status: string; a: string; z: string; why: string }[];
  cabling: { where: string; from: string; to: string; status: string; direct: boolean }[];
  notes: string[];
};

/** A rack elevation row that names the device or holds its address (#131). */
export type FactRow = {
  id: string;
  name: string;
  rack: string;
  position: string;
  heightU: string;
  face: string;
  role: string;
  manufacturer: string;
  model: string;
  serial: string;
  assetTag: string;
  status: string;
  mgmtAddress: string;
  power: { psu: number; pdu: string; outlet: string }[];
  impactUrl: string | null;
};

export type FactRack = {
  path: string;
  name: string;
  url: string | null;
  rows: FactRow[];
  ambiguous: boolean;
  impact: ImpactFacts | null;
  impactUrl: string | null;
  error: string;
};

export type FactDocument = {
  kind: FactDocumentKind;
  path: string;
  name: string;
  url: string | null;
  by: ("name" | "address")[];
  matches: { where: string; field: string; value: string; row: string }[];
  more: number;
};

/** What one NerdGram connection knows about a device (#131). Links are null for anyone but an administrator. */
export type DeviceFacts = {
  consumerId: number;
  consumerName: string;
  checkedAt: string;
  cached: boolean;
  error: string;
  racks: FactRack[];
  documents: FactDocument[];
  more: number;
};

/** One problem NerdGram's checks found in a diagram (#128). */
export type LintMessage = { ruleId: string; severity: "error" | "warning"; message: string; line: number };

/** What NerdGram's checks found in a diagram (#128): how many errors and warnings, and the first few. */
export type DiagramLint = { errors: number; warnings: number; messages: LintMessage[] };

/** A diagram a NerdGram connection sent, or tried to (#118). networkId is null for its combined diagram. */
export type NerdGramDiagram = {
  /** For its picture (#128). */
  id: number;
  consumerId: number;
  consumerName: string;
  networkId: number | null;
  networkName: string;
  combined: boolean;
  path: string;
  url: string | null;
  devices: number;
  status: "ok" | "failed" | "skipped";
  message: string;
  sentAt: string | null;
  attemptedAt: string;
  /** The last NerdGram baseline NerdPoll named for it (#126). */
  baseline: { name: string; createdAt: string } | null;
  /** NerdGram's checks after the last send that ran them (#128); null until then. */
  lint: (DiagramLint & { checkedAt: string }) | null;
};

/** NerdGram's comparison of two versions of a diagram (#126). */
export type NerdGramDiff = {
  counts: { nodesAdded: number; nodesRemoved: number; nodesChanged: number; edgesAdded: number; edgesRemoved: number; edgesChanged: number };
  summary: string[];
};

/** A NerdGram baseline a sync after a scan named, with how it differs from the one before (#126). */
export type ScanBaseline = {
  consumerId: number;
  consumerName: string;
  networkName: string;
  combined: boolean;
  path: string;
  url: string;
  baseline: { name: string; createdAt: string };
  previous: { name: string; createdAt: string } | null;
  diff: NerdGramDiff | null;
  error: string;
};

export type Settings = {
  allowUserScans: boolean;
  scanHistoryPerNetwork: number;
  maxConcurrentScans: number;
  endpointsPerDevice: number;
  endpointRetentionDays: number;
  changeRetentionDays: number;
  webhookLogDays: number;
  cryptoConnectionsPerSecond: number;
  cryptoMaxInFlight: number;
  cryptoPerHost: number;
  cryptoTimeoutMs: number;
  cryptoExpiryWarningDays: number;
  configBackupsPerDevice: number;
  /** The MCP server (#139): off until an administrator turns it on. */
  mcpEnabled: boolean;
  /** Tools of the MCP server that change something: off until an administrator allows them. */
  mcpChanges: boolean;
  /** Traps and syslog as a reason to read a device again (#309). A port of 0 is not opened. */
  deviceMessages: boolean;
  trapPort: number;
  syslogPort: number;
  messageRescanMinutes: number;
};

export type MessageCounts = { rescan: number; ignored: number; unknown: number; dropped: number };

/** Whether NerdPoll listens for traps and syslog, and what came of them since it started. */
export type DeviceMessageStatus = {
  listeners: Record<"trap" | "syslog", { state: "off" | "open" | "failed"; port: number; error: string }>;
  counts: Record<"trap" | "syslog", MessageCounts>;
  scans: number;
  lastUnknown: string;
};

/** A tool of the MCP server, as GET /api/mcp/tools gives it. */
export type McpTool = {
  name: string;
  title: string;
  group: "inventory" | "scans" | "crypto" | "outputs" | "configuration";
  who: "user" | "scan" | "operator" | "admin";
  changes: boolean;
  destructive: boolean;
  description: string;
};

export type WebhookEventName =
  | "device.new"
  | "device.unreachable"
  | "device.back"
  | "device.stale"
  | "device.removed"
  | "device.no_access"
  | "link.lost"
  | "peer.down"
  | "peer.up"
  | "redundancy.changed"
  | "os.changed"
  | "serial.changed"
  | "hardware.changed"
  | "config.changed"
  | "config.rule_broken"
  | "host_key.changed"
  | "scan.failed"
  | "sync.failed"
  | "feed.failed"
  | "netbox.failed"
  | "cloud.failing"
  | "crypto.certificate_expiring"
  | "crypto.drift"
  | "cabling.differs"
  | "ipplan.differs"
  | "node.offline"
  | "node.back"
  | "cluster.master_changed";

export type WebhookFormat = "json" | "slack" | "teams";

/** A webhook endpoint. The API shows only the origin of its address, and whether it has a signing secret. */
export type Webhook = {
  id: number;
  name: string;
  urlOrigin: string;
  format: WebhookFormat;
  events: WebhookEventName[];
  hasSecret: boolean;
  allowHttp: boolean;
  /** Whose events it gets (#272): every network, or networkIds; and only at these sites, [] being every site. */
  allNetworks: boolean;
  networkIds: number[];
  sites: string[];
  enabled: boolean;
  lastDeliveryAt: string | null;
  lastDeliveryStatus: "" | "pending" | "retrying" | "delivered" | "failed";
  lastDeliveryMessage: string;
  createdAt: string;
  updatedAt: string;
};

export type WebhookDelivery = {
  id: number;
  events: string[];
  summary: string;
  status: "pending" | "retrying" | "delivered" | "failed";
  attempts: number;
  responseCode: number | null;
  error: string;
  nextAttemptAt: string | null;
  createdAt: string;
  deliveredAt: string | null;
  /** The NerdGram diagrams it links (#138), each once. */
  nerdgram: NerdgramLink[];
};

/** A diagram NerdGram holds that draws a network (#138); url is null for anyone but an administrator. */
export type NerdgramLink = { connection: string; path: string; url: string | null };

/** An HTTP feed (#73). The API shows only the origin of its address, and whether it has a signing secret. */
export type Feed = {
  id: number;
  name: string;
  urlOrigin: string;
  hasSecret: boolean;
  /** Every network, including ones added later. */
  allNetworks: boolean;
  /** The chosen networks, when allNetworks is false. */
  networkIds: number[];
  allowHttp: boolean;
  enabled: boolean;
  sendAfterScans: boolean;
  omitStale: boolean;
  lastDeliveryAt: string | null;
  lastDeliveryStatus: "" | "pending" | "retrying" | "delivered" | "failed";
  lastDeliveryMessage: string;
  createdAt: string;
  updatedAt: string;
};

/** A NetBox output (#75). The API shows NetBox's address but never the token. */
export type NetboxConnection = {
  id: number;
  name: string;
  baseUrl: string;
  hasToken: boolean;
  allowHttp: boolean;
  enabled: boolean;
  syncAfterScans: boolean;
  allNetworks: boolean;
  networkIds: number[];
  /** Delete a device from NetBox when its network's Remove after removes it from NerdPoll. */
  deleteRemoved: boolean;
  netboxVersion: string;
  lastSyncAt: string | null;
  lastSyncStatus: "" | "ok" | "partial" | "failed";
  lastSyncMessage: string;
  lastSyncCounts: NetboxCounts | null;
  createdAt: string;
  updatedAt: string;
};

export type NetboxCounts = { created: number; changed: number; unchanged: number; conflicts: number; deleted: number; left: number; errors: number };

export type NetboxAction = "create" | "change" | "conflict" | "delete" | "leave" | "error";

/** What a NetBox sync did, or a dry run would do. */
export type NetboxReport = {
  dryRun: boolean;
  status: "ok" | "partial" | "failed";
  message: string;
  version: string;
  counts: NetboxCounts;
  lines: { action: NetboxAction; object: string; name: string; detail: string }[];
  moreLines: number;
  connection: NetboxConnection;
};

export type FeedDelivery = {
  id: number;
  kind: "scan" | "manual" | "test";
  networkId: number | null;
  networkName: string;
  status: "pending" | "retrying" | "delivered" | "failed" | "replaced";
  attempts: number;
  responseCode: number | null;
  error: string;
  devices: number | null;
  bytes: number | null;
  gzipped: boolean;
  nextAttemptAt: string | null;
  createdAt: string;
  deliveredAt: string | null;
};

/** A host a switch learned on an access port, with the addresses ARP gives it. vlan 0: the switch did not say. */
export type Endpoint = { interface: string; vlan: number; mac: string; ips: string[]; firstSeenAt: string; lastSeenAt: string; identified: Identified | null; virtualMachine: NamedVirtualMachine | null };

export type InventoryEndpoint = Endpoint & { device: PartDevice };

/** Subnets, VLANs, and duplicate addresses in use (#274). */
export type SubnetDevice = { id: number; name: string; interface: string };
export type Subnet = {
  networkId: number;
  networkName: string;
  vrf: string;
  cidr: string;
  family: 4 | 6;
  used: number;
  devices: number;
  hosts: number;
  /** null for IPv6, as is share. */
  usable: number | null;
  share: number | null;
  gateways: SubnetDevice[];
  vlans: number[];
  inside: string | null;
};
export type SubnetList = Paged<Subnet> & { unplaced: { outside: number; ambiguous: number } };
export type AddressGap = { from: string; to: string; count: number };
export type SubnetAddress = {
  address: string;
  devices: SubnetDevice[];
  host: { mac: string; foundBy: string[]; connectedTo: { deviceId: number; device: string; interface: string; vlan: number | null } | null } | null;
  identified: Identified | null;
};
export type SubnetDetail = Paged<SubnetAddress> & { subnet: Subnet; gaps: AddressGap[]; moreGaps: number; notSeen: number | null };
export type VlanUse = { networkId: number; networkName: string; vlan: number; names: { name: string; switches: number }[]; switches: number; accessPorts: number; trunks: number; hosts: number; subnets: string[] };
export type DuplicateAddress = { networkId: number; networkName: string; vrf: string; address: string; devices: SubnetDevice[] };

/** Search configurations, and the rules they are checked against (#275). */
export type ConfigSearch = Paged<{
  device: { id: number; name: string; managementIp: string; networkId: number | null; networkName: string; site: string };
  backup: { id: number; takenAt: string };
  lines: { line: number; text: string }[];
  count: number;
}> & { lines: number; searched: number; withoutBackup: number; /** Not read in time: the next search goes on from there. */ notSearched: number };
export type ConfigResultStatus = "breaks" | "follows" | "nothing" | "unchecked";
export type ConfigRule = {
  id: number;
  name: string;
  description: string;
  must: string[];
  mustNot: string[];
  section: string;
  networkId: number | null;
  networkName: string;
  site: string;
  vendor: string;
  platform: string;
  role: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  counts: Record<ConfigResultStatus | "accepted", number>;
};
export type ConfigRuleList = { items: ConfigRule[]; checking: boolean };
/** sectionText and text are the masked backup's lines, or "" when it is no longer kept. */
export type ConfigProblem = { kind: "missing" | "present"; pattern: string; section: number | null; line: number | null; sectionText: string; text: string };
export type ConfigResults = Paged<{
  key: string;
  rule: { id: number; name: string };
  device: { id: number; name: string; networkId: number | null; networkName: string; site: string };
  status: ConfigResultStatus;
  problems: ConfigProblem[];
  more: number;
  backupId: number | null;
  checkedAt: string | null;
  accepted: Acceptance | null;
}> & { checking: boolean };

export type AuditEntry = { id: number; at: string; userId: number | null; username: string; action: string; target: string; detail: string; ip: string };

export type Dashboard = {
  devices: {
    total: number;
    up: number;
    reachable: number;
    unreachable: number;
    newLast24h: number;
    vendors: { vendor: string; count: number }[];
    platforms: { platform: string; count: number }[];
  };
  networks: number;
  scheduled: number;
  activeScans: number;
  recentScans: ScanRun[];
  credentials: number;
  consumers: { id: number; name: string; enabled: boolean; lastSyncAt: string | null; lastSyncStatus: string }[];
  feeds: { id: number; name: string; enabled: boolean; lastDeliveryAt: string | null; lastDeliveryStatus: string }[];
  netbox: { id: number; name: string; enabled: boolean; lastSyncAt: string | null; lastSyncStatus: string }[];
  /** What needs attention (#258): only what is above zero and this user may open. */
  attention: {
    lines: { id: "findings" | "certificates" | "hostKeys" | "plans" | "configRules" | "stale" | "scans" | "outputs" | "names"; count: number }[];
    notChecked: ("discovery" | "crypto" | "plans")[];
    expiringDays: number;
    changes: { total: number; summary: string };
  };
};

export type Session = { current: boolean; createdAt: string; lastSeenAt: string; expiresAt: string; ip: string; userAgent: string };

export type ChangeKind =
  | "device_found"
  | "device_moved"
  | "device_removed"
  | "device_status"
  | "device_stale"
  | "device_seen_again"
  | "os_changed"
  | "serial_changed"
  | "host_key_changed"
  | "component_added"
  | "component_removed"
  | "component_replaced"
  | "config_changed"
  | "interface_added"
  | "interface_removed"
  | "interface_status"
  | "interface_addresses"
  | "link_gained"
  | "link_lost"
  | "hybrid_link_gained"
  | "hybrid_link_lost"
  | "peer_up"
  | "peer_down"
  | "redundancy_changed"
  | "spanning_tree_changed"
  | "crypto_endpoint_new"
  | "crypto_endpoint_gone"
  | "crypto_certificate_changed"
  | "cabling_differs"
  | "cabling_cleared"
  | "ipplan_differs"
  | "ipplan_cleared";

/** A configuration backup (#134), as GET /api/devices/:id/configs lists it: never its text. */
export type ConfigBackup = {
  id: number;
  deviceId: number;
  runId: number | null;
  takenAt: string;
  command: string;
  lines: number;
  bytes: number;
  /** How many secrets the masked text hides. */
  masked: number;
  /** Lines added and removed since the backup before; null for the first, or for two too different to count. */
  added: number | null;
  removed: number | null;
};

export type ConfigDiffLine = { kind: "same" | "removed" | "added"; from: number | null; to: number | null; text: string };
export type ConfigDiffHunk = { fromStart: number; toStart: number; lines: ConfigDiffLine[] };
/** GET /api/devices/:id/configs/diff: the changes between two masked backups. */
export type ConfigDiff = { added: number; removed: number; tooDifferent: boolean; hunks: ConfigDiffHunk[]; from: ConfigBackup; to: ConfigBackup };

/** ENTITY-MIB PhysicalClass, as NerdPoll names it (#132). */
export type ComponentClass =
  | "other"
  | "unknown"
  | "chassis"
  | "backplane"
  | "container"
  | "powerSupply"
  | "fan"
  | "sensor"
  | "module"
  | "port"
  | "stack"
  | "cpu"
  | "energyObject"
  | "battery"
  | "storageDrive";

/** One piece of a device's hardware (GET /api/devices/:id/components). parent is the index of the part it sits in, 0 for none. */
export type Component = {
  index: number;
  parent: number;
  class: ComponentClass;
  position: number | null;
  name: string;
  descr: string;
  model: string;
  serial: string;
  hardwareRev: string;
  firmwareRev: string;
  softwareRev: string;
  manufacturer: string;
  fru: boolean | null;
  firstSeenAt: string;
  lastSeenAt: string;
};

/** One difference a scan found (GET /api/changes). */
export type Change = {
  id: number;
  at: string;
  networkId: number | null;
  networkName: string;
  /** null once the run is pruned from scan history. */
  runId: number | null;
  /** What found it: a discovery scan, a crypto scan, or a check against NerdGram's cable maps and IP plans. */
  source: "scan" | "crypto" | "check";
  /** The crypto scan that found it, while it is kept. */
  cryptoScanId: number | null;
  deviceId: number | null;
  deviceName: string;
  otherDeviceId: number | null;
  kind: ChangeKind;
  subject: string;
  before: string;
  after: string;
  description: string;
  /** For a changed configuration: the two backups to compare. */
  configBackups: { from: number; to: number } | null;
};

export type ChangeList = {
  items: Change[];
  total: number;
  page: number;
  pageSize: number;
  counts: Partial<Record<ChangeKind, number>>;
  summary: string;
  /** With a site chosen: changes left out because NerdPoll has no device for them any more. */
  withoutDevice: number | null;
};

export type ApiTokenRole = "viewer" | "scan" | "admin";

/** An API token as the server lists it: never the token itself. */
export type ApiToken = {
  id: number;
  name: string;
  /** The token's first 11 characters, such as np_Ab12Cd34. */
  prefix: string;
  role: ApiTokenRole;
  createdBy: string;
  createdAt: string;
  expiresAt: string;
  expired: boolean;
  lastUsedAt: string | null;
  lastUsedIp: string;
  useCount: number;
};

// --- crypto inventory (#88) ---------------------------------------------------

export type CryptoScope = "all" | "devices";
/** default: the default list; extended: and the extended list; custom: and the network's own ports; all: 1 to 65535 (#92). */
export type CryptoPortTier = "default" | "extended" | "custom" | "all";

/** What changed since the crypto scan before (#92). */
export type CryptoScanChange = { kind: "new" | "gone" | "certificate"; address: string; port: number; transport: Transport; service: string; detail: string; device: AddressHolder | null; heldBy: AddressHolder[] };

/** TCP, or UDP for IKE, DTLS (#93), and QUIC (#332). */
export type Transport = "tcp" | "udp";

export type CryptoScan = {
  id: number;
  networkId: number;
  networkName: string;
  scope: CryptoScope;
  trigger: "manual" | "schedule";
  portTier: CryptoPortTier;
  /** null for a network's first crypto scan, which has nothing to compare with. */
  changes: { endpointsNew: number; endpointsGone: number; certificatesChanged: number } | null;
  requestedBy: string;
  status: ScanStatus;
  hostsTotal: number;
  hostsDone: number;
  portsPerHost: number;
  connections: number;
  openPorts: number;
  tlsEndpoints: number;
  sshEndpoints: number;
  starttlsEndpoints: number;
  certificates: number;
  /** UDP (#93): the UDP ports it tried on each address (0 without UDP), the datagrams it sent, and the IKE, DTLS, and QUIC endpoints it found. */
  udpPorts: number;
  datagrams: number;
  ikeEndpoints: number;
  dtlsEndpoints: number;
  quicEndpoints: number;
  error: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  /** How many times it resumed after NerdPoll restarted (#110). */
  resumes: number;
};

/** An endpoint that sends a certificate (#101): `position` 0 is its own certificate, 1 the CA that signed it. */
export type CertificateEndpoint = {
  id: number;
  networkId: number;
  networkName: string;
  address: string;
  port: number;
  transport: "tcp" | "udp";
  service: string;
  servername: string;
  device: AddressHolder | null;
  /** The devices that all hold the address, when none can be chosen (#253). */
  heldBy: AddressHolder[];
  position: number;
  lastSeenAt: string;
};

export type CryptoCertificate = {
  id: number;
  fingerprint: string;
  subject: string;
  commonName: string;
  sans: string[];
  issuer: string;
  issuerCommonName: string;
  serial: string;
  notBefore: string;
  notAfter: string;
  keyType: string;
  keyBits: number | null;
  keyCurve: string;
  signatureAlgorithm: string;
  selfSigned: boolean;
  isCa: boolean;
  endpointCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
};

export type TlsSuite = { version: string; name: string; standardName: string };
export type TlsGroup = { name: string; postQuantum: boolean; bits: number | null };

/** A device that holds an address. interface is the port that has it, or "" for the management address. */
export type AddressHolder = { id: number; name: string; interface: string };

export type CryptoEndpoint = {
  id: number;
  networkId: number;
  networkName: string;
  address: string;
  port: number;
  /** udp for IKE, DTLS (#93), and QUIC (#332). */
  transport: Transport;
  service: string;
  servername: string;
  device: AddressHolder | null;
  /** The devices that all hold the address, when none can be chosen (#253). */
  heldBy: AddressHolder[];
  tls: boolean;
  note: string;
  tlsVersions: string[];
  suites: TlsSuite[];
  groups: TlsGroup[];
  alpn: string[];
  negotiated: { version: string; suite: string; group: string } | null;
  trusted: boolean;
  trustError: string;
  nameMatches: boolean;
  handshakes: number;
  incomplete: boolean;
  certificate: CryptoCertificate | null;
  /** The port answered as SSH (#89). */
  ssh: boolean;
  sshBanner: string;
  sshSoftware: string;
  /** What its KEXINIT offers; null when it could not be read. */
  sshAlgorithms: SshAlgorithms | null;
  sshLegacy: string[];
  sshPostQuantum: boolean;
  hostKeys: SshHostKey[];
  hostKeyNotes: { family: string; detail: string }[];
  pinnedHostKey: { fingerprint: string; seen: boolean } | null;
  /** On a port where a service upgrades plain text to TLS: the protocol, what the upgrade did and why, and what NerdPoll sends to it. */
  starttls: { protocol: string; label: string; status: "upgraded" | "notOffered" | "refused"; detail: string; sent: string[] } | null;
  /** On an IKE port (#93): what the VPN gateway takes; null elsewhere. */
  ike: IkeFound | null;
  /** On a QUIC port (#332): its versions, such as QUICv1; null elsewhere. */
  quic: string[] | null;
  lastScanId: number | null;
  firstSeenAt: string;
  lastSeenAt: string;
};

/** What IKE_SA_INIT and IKEv1 Main Mode showed of a VPN gateway (#93). */
export type IkeFound = {
  versions: ("IKEv2" | "IKEv1")[];
  /** UDP 4500, after the non-ESP marker. */
  natT: boolean;
  /** What it chose from the first IKE_SA_INIT; null when it chose nothing. */
  chosen: IkeChosen | null;
  /** Each transform it takes, by type, when NerdPoll asked about each. */
  accepted: { encr: string[]; prf: string[]; integ: string[]; ke: string[]; addke: string[] };
  enumerated: boolean;
  /** Some questions got no answer, so the lists may be short. */
  incomplete: boolean;
  v1: { chosen: IkeV1Chosen | null; weak: IkeV1Chosen | null } | null;
  postQuantum: boolean;
  notes: string[];
};
export type IkeChosen = { encr: string; prf: string; integ: string; ke: string; addke: string[] };
export type IkeV1Chosen = { encr: string; hash: string; auth: string; group: string };

export type SshAlgorithms = { kex: string[]; hostKey: string[]; ciphers: string[]; macs: string[]; compression: string[] };

export type SshHostKey = {
  id: number;
  fingerprint: string;
  type: string;
  bits: number | null;
  curve: string;
  algorithm: string;
  pinned: boolean;
  firstSeenAt: string;
  lastSeenAt: string;
};

/** What NerdPoll knows about crypto from discovery, without a crypto scan (#89). */
export type KnownCrypto = {
  kind: "snmp" | "sshHostKey" | "ipsec";
  device: { id: number; name: string };
  networkId: number;
  networkName: string;
  subject: string;
  detail: string;
  tone: "ok" | "warn" | "bad" | "";
  advice: string;
  /** For an administrator, the SNMP credential the device answered to (#264). */
  credential?: { id: number; name: string } | null;
};

export type CryptoSummary = {
  endpoints: number;
  /** With a site chosen: endpoints left out because no one device holds their address. */
  withoutDevice: number | null;
  tlsEndpoints: number;
  certificates: number;
  expired: number;
  /** Certificates that expire within expiringDays, the setting (#91). */
  expiringSoon: number;
  expiringDays: number;
  selfSigned: number;
  untrusted: number;
  legacyTls: number;
  postQuantum: number;
  tls13: number;
  sshEndpoints: number;
  sshPostQuantum: number;
  sshLegacy: number;
  hostKeys: number;
  starttlsEndpoints: number;
  starttlsUpgraded: number;
  starttlsMissing: number;
  /** UDP (#93): IKE endpoints, those that take ML-KEM, those that still take IKEv1, and DTLS and QUIC endpoints. */
  ikeEndpoints: number;
  ikePostQuantum: number;
  ikeV1: number;
  dtlsEndpoints: number;
  quicEndpoints: number;
  findings: FindingCounts;
  readiness: {
    keyExchange: { endpoints: number; postQuantum: number };
    certificateKeys: KeyTypeCount[];
    hostKeys: KeyTypeCount[];
  };
  lastScan: CryptoScan | null;
};

export type KeyTypeCount = { type: string; count: number; postQuantum: boolean };

export type FindingSeverity = "critical" | "high" | "medium" | "low";
export type FindingCounts = Record<FindingSeverity, number>;

export type FindingRule = { id: string; severity: FindingSeverity; title: string; why: string; fix: string; source: string };

export type CryptoFinding = {
  key: string;
  accepted: Acceptance | null;
  rule: string;
  severity: FindingSeverity;
  title: string;
  detail: string;
  label: string;
  target:
    | { kind: "endpoint"; endpointId: number; address: string; port: number; service: string }
    | { kind: "certificate"; certificateId: number; fingerprint: string; commonName: string; endpointCount: number }
    | { kind: "device" }
    | { kind: "tunnel"; deviceId: number; interface: string; peerAddress: string; endpointId: number | null; peerDeviceId: number | null };
  device: { id: number; name: string; interface?: string } | null;
  /** The devices that all hold the address, when none can be chosen (#253). */
  heldBy: AddressHolder[];
  networkId: number | null;
  networkName: string;
  /** For an administrator, the credential an SNMP finding is about (#264). */
  credential?: { id: number; name: string } | null;
};

/** What the cloud side of an IPsec tunnel asks for in IKE (#136); groups named as the IKE inventory names them. */
export type CloudIkePolicy = {
  versions: ("IKEv2" | "IKEv1")[];
  encryption: string[];
  integrity: string[];
  groups: string[];
  addke: string[];
  source: "configured" | "default";
};

/** A cloud IPsec tunnel checked against the gateway at its peer address (#136). */
export type CloudTunnel = {
  device: { id: number; name: string; provider: string };
  networkId: number;
  networkName: string;
  interface: string;
  peerAddress: string;
  peerName: string;
  state: string;
  policy: CloudIkePolicy;
  status: "matched" | "not_scanned" | "silent";
  gateway: {
    endpointId: number;
    address: string;
    port: number;
    networkId: number;
    networkName: string;
    versions: ("IKEv2" | "IKEv1")[];
    complete: boolean;
    lastSeenAt: string;
  } | null;
  peerDevice: { id: number; name: string } | null;
  common: { version: "IKEv2" | "IKEv1"; encryption: string[]; integrity: string[]; groups: string[] } | null;
  postQuantum: { cloud: boolean; gateway: boolean };
  findings: { rule: string; detail: string; severity: FindingSeverity; title: string }[];
};

export type CloudTunnels = Paged<CloudTunnel> & { counts: { all: number; matched: number; notScanned: number; silent: number; findings: number } };

export type CryptoFindings = Paged<CryptoFinding> & { counts: FindingCounts; byRule: Record<string, number>; rules: FindingRule[] };

export type CryptoPlan = {
  scope: CryptoScope;
  portTier: CryptoPortTier;
  addresses: number;
  devices: number;
  ports: number;
  connections: number;
  /** UDP (#93): ports each and datagrams at most, counted in seconds. */
  udpPorts: number;
  datagrams: number;
  perSecond: number;
  seconds: number;
  /** In a cluster, the names of the nodes that read the network (#164); empty for a NerdPoll on its own. */
  nodes: string[];
  error: string;
};

/** What a crypto scan of every target address would send, for a form not yet saved (#92). */
export type CryptoEstimate = { addresses: number; ports: number; connections: number; udpPorts: number; datagrams: number; perSecond: number; seconds: number; tooMany: boolean; error: string };

export type Paged<T> = { items: T[]; total: number; page: number; pageSize: number };

// --- The CBOM (#185 to #187) ---------------------------------------------------------

export type AssetKind = "protocol" | "certificate" | "key" | "algorithm";
/** partly: a protocol whose key exchange is post-quantum and whose signatures are not. weak: broken already, without a quantum computer. */
export type QuantumStatus = "vulnerable" | "partly" | "safe" | "weak" | "unknown";

export type CbomAsset = {
  ref: string;
  name: string;
  kind: AssetKind;
  type: string;
  family: string;
  quantum: QuantumStatus;
  strength: number | null;
  places: number;
  usedBy: number;
  /** A key or certificate at more than one address, or a key in more than one certificate. */
  reused: boolean;
  /** Whether a crypto scan saw it, and the CBOMs from other tools (#189) that hold it. */
  network: boolean;
  imports: { id: number; name: string }[];
};

export type CbomAssets = Paged<CbomAsset> & {
  counts: { kinds: Record<AssetKind, number>; quantum: Record<QuantumStatus, number>; reused: number };
  sources: { imported: number; both: number };
  families: string[];
  withoutDevice: number | null;
};

export type PolicyId = "nist" | "cnsa" | "own";
export type PolicyStatus = "acceptable" | "deprecated" | "disallowed" | "unapproved";
type AssetBrief = { ref: string; name: string; kind: AssetKind | "device" | "import"; type: string; quantum: QuantumStatus | null };

export type CbomAssetDetail = {
  asset: CbomAsset;
  facts: { name: string; value: string }[];
  places: { location: string; context: string }[];
  uses: AssetBrief[];
  usedBy: AssetBrief[];
  devices: { ref: string; id: number | null; name: string; detail: string }[];
  findings: { rule: string; title: string; severity: string; fix: string }[];
  policies: { policy: PolicyId; name: string; status: PolicyStatus; reason: string; next: { status: PolicyStatus; from: string } | null }[];
  /** An algorithm only: what happens where it is used if it is turned off everywhere. */
  without: { works: number; breaks: number; broken: { location: string; device: string; network: string; missing: string[] }[] } | null;
};

export type PolicyCounts = { total: number; meets: number; partly: number; fails: number; deprecated: number };
export type PolicyDay = { label: string; at: string; pass: boolean; counts: PolicyCounts; imports: { total: number; fails: number }; issues: { disallowed: number; unapproved: number; deprecated: number } };
export type PolicyInfo = { id: PolicyId; name: string; description: string; sources: { name: string; url: string }[]; configured: boolean };
export type PolicySummary = PolicyInfo & { days: PolicyDay[] };
/** An imported CBOM against a policy: all it uses has to be allowed. */
export type PolicyImport = { id: number; name: string; device: string; meets: boolean; notAllowed: string[]; deprecated: string[] };
export type PolicyIssue = { ref: string | null; name: string; kind: AssetKind; status: Exclude<PolicyStatus, "acceptable">; from: string | null; reason: string; places: number };
export type PolicyPlace = {
  location: string;
  network: string;
  device: string;
  service: string;
  protocol: string;
  state: "meets" | "partly" | "fails";
  missing: string[];
  turnOff: string[];
  notes: string[];
  deprecated: string[];
};
export type PolicyReport = Paged<PolicyPlace> & { policy: PolicyInfo; at: string; pass: boolean; counts: PolicyCounts; issues: PolicyIssue[]; imports: PolicyImport[] };
export type OwnPolicy = { minTls: "" | "1.2" | "1.3"; minRsaBits: number; banned: string[]; postQuantumKeyExchange: boolean; maxCertificateDays: number; quantumYear: number };

type PolicyTally = { meets: number; partly: number; fails: number };
export type SnapshotCounts = { endpoints: number; postQuantum: number; assets: Record<QuantumStatus, number>; policies: { nist: PolicyTally; cnsa: PolicyTally; own: PolicyTally | null } };
/** A network's CBOM as it was (#188). `whole`: the CBOM is still kept, and not only its counts. */
export type CbomSnapshot = { id: number; networkId: number; networkName: string; takenAt: string; takenBy: string; label: string; whole: boolean; counts: SnapshotCounts };
export type CbomChange = { change: "added" | "gone" | "changed"; ref: string; name: string; kind: AssetKind; type: string; quantum: QuantumStatus; placesAdded: string[]; placesGone: string[]; usesAdded: string[]; usesGone: string[] };
export type CbomComparison = Paged<CbomChange> & { network: { id: number; name: string }; from: CbomSnapshot; to: CbomSnapshot | null; now: SnapshotCounts | null; counts: { added: number; changed: number; gone: number } };
export type CbomImport = {
  id: number;
  name: string;
  device: { id: number; name: string; site: string; networkId: number; networkName: string } | null;
  specVersion: string;
  tool: string;
  subject: string;
  madeAt: string;
  assets: number;
  weak: number;
  vulnerable: number;
  importedAt: string;
  importedBy: string;
};

export type PlanStepId = "legacy-off" | "ikev2" | "key-size" | "tls13" | "pq-key-exchange" | "pq-signature" | "classical-off";
export type PlanItem = {
  endpointId: number;
  networkId: number;
  networkName: string;
  location: string;
  service: string;
  protocol: string;
  device: { id: number; name: string; vendor: string; model: string; platform: string; osVersion: string; role: string } | null;
  /** The port of the device that has the address, or "" for its management address. */
  interface: string;
  /** The devices that all hold the address, when none can be chosen (#253). */
  heldBy: AddressHolder[];
  /** A name a person accepted for a host that is not polled (#199). */
  identified: { vendor: string; product: string; operatingSystem: string; type: AiHostType } | null;
  platform: string;
  priority: boolean;
  priorityReason: "" | "set" | "data";
  secretYears: number;
  /** Traffic recorded today will still have to be secret once a quantum computer can read it. */
  exposed: boolean;
  signed: boolean;
  steps: { id: PlanStepId; title: string; detail: string; by: string | null }[];
};
export type PlanPlatform = {
  key: string;
  /** Accepted names of hosts that are not polled, not a polled platform (#199). */
  identified: boolean;
  type: AiHostType | "";
  vendor: string;
  model: string;
  platform: string;
  osVersion: string;
  devices: number;
  endpoints: number;
  done: number;
  priority: number;
  exposed: number;
  steps: { id: PlanStepId; title: string; endpoints: number; by: string | null }[];
  provenOn: string[];
};
export type PlanMilestone = { id: PlanStepId; title: string; source: string; by: string | null; priorityBy: string | null; total: number; done: number; priorityTotal: number; priorityDone: number };
export type MigrationPlan = Paged<PlanItem> & {
  quantumYear: number;
  summary: { endpoints: number; done: number; now: number; priority: number; exposed: number };
  milestones: PlanMilestone[];
  platforms: PlanPlatform[];
  withoutDevice: number | null;
};
export type PlanSettings = {
  networks: { id: number; name: string; priority: boolean; secretYears: number }[];
  devices: { id: number; name: string; networkId: number; networkName: string; priority: boolean | null; secretYears: number | null }[];
};

// --- AI identification (#199) -------------------------------------------------------

export type AiKind = "ollama" | "compatible" | "anthropic" | "openai" | "xai";
export type AiSettings = { enabled: boolean; provider: AiKind | null; includeNames: boolean; includeLabels: boolean; afterScans: boolean; afterDiscovery: boolean; drawAccepted: boolean; maxHosts: number; timeoutSeconds: number };
export type AiProvider = {
  kind: AiKind;
  label: string;
  /** It runs at an address the administrator gives. */
  local: boolean;
  suggested: { id: string; note: string }[];
  keyUrl: string;
  url: string;
  allowHttp: boolean;
  model: string;
  hasKey: boolean;
  leaves: boolean;
  confirmed: { at: string; by: string } | null;
  lastTest: { at: string; ok: boolean; message: string } | null;
};
export type AiSetup = { settings: AiSettings; providers: AiProvider[] };
/** remote: Ollama passes this model's questions on to its cloud. */
export type AiModel = { id: string; detail: string; remote: boolean };
export type AiHostType =
  | "router"
  | "switch"
  | "firewall"
  | "vpn-gateway"
  | "load-balancer"
  | "wireless"
  | "server"
  | "hypervisor"
  | "storage"
  | "database"
  | "mail-server"
  | "management-controller"
  | "workstation"
  | "printer"
  | "camera"
  | "phone"
  | "power"
  | "building-or-industrial"
  | "appliance"
  | "other";
export type AiClue = { id: string; kind: string; text: string };
type AiHostName = { vendor: string; product: string; operatingSystem: string; type: AiHostType };
export type AiVerdict = AiHostName & { known: boolean; confidence: "high" | "medium" | "low"; named: boolean; reason: string; cited: { kind: string; text: string }[] };
export type AiTestResult = { ok: boolean; message: string; seconds: number; model: string; verdict: AiVerdict | null; clues: AiClue[] };
export type AiHostStatus = "new" | "suggested" | "unknown" | "failed" | "accepted" | "rejected";
export type AiIdentity = AiHostName & {
  id: number;
  status: Exclude<AiHostStatus, "new">;
  confidence: "high" | "medium" | "low";
  /** The maker or the product stands in the clues; false, the model inferred it. */
  named: boolean;
  reason: string;
  cited: { kind: string; text: string }[];
  provider: string;
  model: string;
  madeAt: string;
  corrected: boolean;
  decidedAt: string | null;
  decidedBy: string;
  /** Who or what named it: a model, a person, or an IP plan of NerdGram (#259, #260). */
  source: NameSource;
  /** The same in words, such as `named by admin`. */
  by: string;
  /** What the IP plan calls it, and the plan. */
  plannedName: string;
  planPath: string;
  planName: string;
  name: string;
  outdated: boolean;
};
export type AiFoundBy = "crypto" | "neighbor" | "port" | "tcp";
export type NameSource = "ai" | "person" | "plan";
/** What a checked IP plan of NerdGram calls a host. */
export type PlannedName = { name: string; type: AiHostType; interface: string; mac: string; status: string; planPath: string; planName: string; macDiffers: boolean };
/** What a host nobody polls was identified as (#238). */
export type Identified = { name: string; type: AiHostType; role: string; vendor: string; product: string; operatingSystem: string; source: NameSource; by: string };
export type AiHost = {
  networkId: number;
  networkName: string;
  address: string;
  foundBy: AiFoundBy[];
  mac: string;
  /** Ports where a crypto scan found something. */
  ports: number;
  /** The port of a polled device it is on, when known. */
  connectedTo: { deviceId: number; device: string; interface: string; vlan: number | null } | null;
  /** Nothing about it could name it, so a run for all leaves it out. */
  thin: boolean;
  /** A polled device has this address on one of its interfaces. */
  device: AddressHolder | null;
  /** The devices that all hold the address, when none can be chosen (#253). */
  heldBy: AddressHolder[];
  status: AiHostStatus;
  clues: AiClue[];
  identity: AiIdentity | null;
  planned: PlannedName[];
  /** Whether its planned name can be taken as it is, was seen with another MAC address, or differs between plans. */
  offer: "" | "ready" | "mac" | "conflict";
  /** Its name came from a plan that calls it something else now. */
  planDiffers: boolean;
};
export type AiHosts = Paged<AiHost> & { counts: Record<AiHostStatus, number>; /** How many a run asks about: first, and again with those a model looked at already. */ toAsk: { first: number; again: number }; /** Hosts with a name in an IP plan to take, those that can be taken as they are, and those a run leaves out for it. */ plannedNames: { offered: number; ready: number; spared: number } };
export type AiRun = {
  id: number;
  status: "running" | "completed" | "cancelled" | "failed";
  requestedBy: string;
  provider: string;
  model: string;
  hosts: number;
  done: number;
  suggested: number;
  unknown: number;
  failed: number;
  inputTokens: number;
  outputTokens: number;
  error: string;
  startedAt: string;
  finishedAt: string | null;
};
/** What everyone signed in may know: whether it is on, and which model answers. */
export type AiState = {
  enabled: boolean;
  provider: { kind: AiKind; label: string; local: boolean; leaves: boolean; model: string } | null;
  afterScans: boolean;
  afterDiscovery: boolean;
  /** Identified hosts are on the Map, in NerdGram's diagrams, and in the topology. */
  drawAccepted: boolean;
  maxHosts: number;
  run: AiRun | null;
};

// --- HTTPS (#218) ----------------------------------------------------------------

export type CertificateBrief = { name: string; subject: string; issuer: string; fingerprint: string; notBefore: string; notAfter: string };
export type CertificateFacts = CertificateBrief & { names: string[]; key: string; selfSigned: boolean; chain: CertificateBrief[]; publicAuthority: boolean };
/** Who asks for a certificate; '' for not given. */
export type RequestSubject = { organization: string; unit: string; city: string; state: string; country: string };
export type HttpsStatus = {
  on: boolean;
  heldOff: boolean;
  offByEnvironment: boolean;
  certificate: (CertificateFacts & { addedAt: string; addedBy: string; daysLeft: number; expired: boolean; expiring: boolean; /** NerdPoll made it (#223). */ generated: boolean; autoRenew: boolean }) | null;
  /** The signing request that waits for its certificate (#278). Its key never leaves the server. */
  request: { names: string[]; subject: RequestSubject; key: string; csr: string; createdAt: string; createdBy: string } | null;
  authorities: (CertificateBrief & { addedAt: string; addedBy: string; used: boolean })[];
  reached: "https" | "proxy" | "http";
  /** How NerdPoll runs, as far as it knows: in a container, under systemd, or neither. */
  runs: "docker" | "service" | "terminal";
  host: string;
  /** The names a certificate made by NerdPoll starts with. */
  suggestedNames: string[];
  coversHost: boolean | null;
};
/** What the server's daily look at the certificate found (#224). */
export type HttpsExpiry = { checkedAt: string; notAfter: string; name: string; daysLeft: number; expired: boolean; due: boolean; generated: boolean; autoRenew: boolean };
export type HttpsField = "certificate" | "key" | "password" | "authorities";
export type HttpsCheck = { ok: boolean; problems: { field: HttpsField; text: string }[]; refusals: string[]; warnings: string[]; certificate: CertificateFacts | null; adds: CertificateBrief[] };
