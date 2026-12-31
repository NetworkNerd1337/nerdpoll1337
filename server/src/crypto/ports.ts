/**
 * The TCP ports a crypto scan tries on each address (#88): where TLS is
 * spoken from the first byte, and where a service that may carry or offer
 * cryptography listens (SSH, and protocols that upgrade to TLS with STARTTLS:
 * STARTTLS_PORTS in starttls.ts).
 * A port that answers is recorded; TLS is tried on every one that answers.
 * Each network chooses a tier (#92): the default list, the extended list (the
 * default and EXTENDED_PORTS), custom (the default and the ports an
 * administrator adds), or all 65,535.
 * docs/crypto.md lists the same ports, and crypto.test.ts fails if the two differ.
 */
export type CryptoPort = { port: number; service: string };

/**
 * The UDP ports a crypto scan tries when the network asks for UDP (#93): IKE
 * on VPN gateways, DTLS, and QUIC (#332), which HTTP/3, DNS, and SMB use.
 * docs/crypto.md lists the same, and cryptoUdp.test.ts fails if the two differ.
 */
export type UdpPort = CryptoPort & {
  protocol: "ike" | "dtls" | "quic";
  /**
   * About the most datagrams the port takes when it answers, for the estimate: on 500, the broad
   * IKE_SA_INIT, a cookie and a key exchange retry, one question per transform (questions() in
   * ike.ts), and two IKEv1 Main Modes; on 4500, the broad question; for DTLS, each version and up to
   * 16 more suites at the best one; for QUIC, the version question, a whole handshake, and one question
   * per group and suite. A gateway that asks for a cookie every time takes more.
   */
  datagrams: number;
};

export const UDP_PORTS: readonly UdpPort[] = [
  { port: 443, service: "HTTP/3 and SMB over QUIC", protocol: "quic", datagrams: 25 },
  { port: 500, service: "IKE (IPsec VPN)", protocol: "ike", datagrams: 33 },
  { port: 853, service: "DNS over QUIC", protocol: "quic", datagrams: 25 },
  { port: 3391, service: "Remote Desktop Gateway (DTLS)", protocol: "dtls", datagrams: 23 },
  { port: 4433, service: "DTLS VPN (F5 and others)", protocol: "dtls", datagrams: 23 },
  { port: 4500, service: "IKE NAT traversal (IPsec VPN)", protocol: "ike", datagrams: 3 },
  { port: 5684, service: "CoAP over DTLS", protocol: "dtls", datagrams: 23 },
];

/** About the most datagrams the UDP ports take on one address that answers on all of them. */
export const UDP_DATAGRAMS_PER_ADDRESS = UDP_PORTS.reduce((sum, entry) => sum + entry.datagrams, 0);

export const CRYPTO_PORTS: readonly CryptoPort[] = [
  { port: 21, service: "FTP (STARTTLS)" },
  { port: 22, service: "SSH" },
  { port: 25, service: "SMTP (STARTTLS)" },
  { port: 110, service: "POP3 (STARTTLS)" },
  { port: 143, service: "IMAP (STARTTLS)" },
  { port: 389, service: "LDAP (StartTLS)" },
  { port: 443, service: "HTTPS" },
  { port: 444, service: "HTTPS (alternate)" },
  { port: 465, service: "SMTP over TLS" },
  { port: 563, service: "NNTP over TLS" },
  { port: 587, service: "SMTP submission (STARTTLS)" },
  { port: 636, service: "LDAP over TLS" },
  { port: 830, service: "NETCONF over SSH" },
  { port: 853, service: "DNS over TLS" },
  { port: 989, service: "FTPS data" },
  { port: 990, service: "FTPS" },
  { port: 992, service: "Telnet over TLS" },
  { port: 993, service: "IMAP over TLS" },
  { port: 994, service: "IRC over TLS" },
  { port: 995, service: "POP3 over TLS" },
  { port: 1433, service: "Microsoft SQL Server (PRELOGIN)" },
  { port: 1521, service: "Oracle listener" },
  { port: 2083, service: "cPanel over TLS" },
  { port: 2087, service: "WHM over TLS" },
  { port: 2376, service: "Docker API over TLS" },
  { port: 2379, service: "etcd client" },
  { port: 2380, service: "etcd peer" },
  { port: 2484, service: "Oracle over TLS" },
  { port: 3269, service: "Global Catalog over TLS" },
  { port: 3306, service: "MySQL (SSLRequest)" },
  { port: 3389, service: "Remote Desktop (X.224, then TLS)" },
  { port: 4343, service: "HTTPS (Aruba)" },
  { port: 4443, service: "HTTPS (alternate)" },
  { port: 5061, service: "SIP over TLS" },
  { port: 5222, service: "XMPP (STARTTLS)" },
  { port: 5223, service: "XMPP over TLS" },
  { port: 5432, service: "PostgreSQL (SSLRequest)" },
  { port: 5443, service: "HTTPS (alternate)" },
  { port: 5671, service: "AMQP over TLS" },
  { port: 5986, service: "WinRM over HTTPS" },
  { port: 5989, service: "CIM over HTTPS" },
  { port: 6443, service: "Kubernetes API" },
  { port: 6514, service: "Syslog over TLS" },
  { port: 6697, service: "IRC over TLS" },
  { port: 7443, service: "HTTPS (alternate)" },
  { port: 8006, service: "HTTPS (Proxmox)" },
  { port: 8140, service: "Puppet over TLS" },
  { port: 8443, service: "HTTPS (alternate)" },
  { port: 8531, service: "WSUS over TLS" },
  { port: 8834, service: "HTTPS (Nessus)" },
  { port: 8883, service: "MQTT over TLS" },
  { port: 9090, service: "HTTPS (Cockpit)" },
  { port: 9093, service: "Kafka over TLS" },
  { port: 9200, service: "Elasticsearch" },
  { port: 9443, service: "HTTPS (alternate)" },
  { port: 10250, service: "Kubernetes kubelet" },
  { port: 10443, service: "HTTPS (SSL VPN)" },
  { port: 16443, service: "Kubernetes API (alternate)" },
  { port: 17990, service: "iLO remote console" },
  { port: 27017, service: "MongoDB" },
  { port: 50000, service: "SAP over TLS" },
];

/**
 * Less common ports where TLS is often found (#92): alternate HTTPS, management consoles, message queues,
 * databases, and cluster APIs. A scan of the extended tier tries them after CRYPTO_PORTS.
 */
export const EXTENDED_PORTS: readonly CryptoPort[] = [
  { port: 631, service: "IPP (printing)" },
  { port: 902, service: "VMware ESXi (TLS)" },
  { port: 1443, service: "HTTPS (alternate)" },
  { port: 2222, service: "SSH (alternate)" },
  { port: 2377, service: "Docker Swarm (TLS)" },
  { port: 2443, service: "HTTPS (alternate)" },
  { port: 3443, service: "HTTPS (alternate)" },
  { port: 4222, service: "NATS (TLS)" },
  { port: 4433, service: "HTTPS (alternate)" },
  { port: 4646, service: "Nomad API" },
  { port: 4848, service: "GlassFish admin over TLS" },
  { port: 5000, service: "Container registry" },
  { port: 5001, service: "HTTPS (Synology)" },
  { port: 5349, service: "TURN over TLS" },
  { port: 5480, service: "VMware appliance (VAMI)" },
  { port: 6379, service: "Redis" },
  { port: 6380, service: "Redis over TLS" },
  { port: 7002, service: "WebLogic over TLS" },
  { port: 7071, service: "Zimbra admin over TLS" },
  { port: 7473, service: "Neo4j over HTTPS" },
  { port: 7687, service: "Neo4j Bolt" },
  { port: 8007, service: "HTTPS (Proxmox Backup)" },
  { port: 8089, service: "Splunk management" },
  { port: 8172, service: "IIS Web Deploy over TLS" },
  { port: 8181, service: "HTTPS (alternate)" },
  { port: 8200, service: "HashiCorp Vault" },
  { port: 8243, service: "HTTPS (WSO2)" },
  { port: 8444, service: "HTTPS (alternate)" },
  { port: 8501, service: "Consul over HTTPS" },
  { port: 8843, service: "HTTPS (UniFi)" },
  { port: 9042, service: "Cassandra CQL" },
  { port: 9043, service: "WebSphere admin over TLS" },
  { port: 9094, service: "Kafka over TLS (alternate)" },
  { port: 9142, service: "Cassandra CQL over TLS" },
  { port: 9243, service: "HTTPS (Elastic)" },
  { port: 9300, service: "Elasticsearch transport" },
  { port: 9392, service: "HTTPS (Greenbone)" },
  { port: 9440, service: "HTTPS (Nutanix Prism)" },
  { port: 9444, service: "HTTPS (alternate)" },
  { port: 10000, service: "HTTPS (Webmin)" },
  { port: 10257, service: "Kubernetes controller manager" },
  { port: 10259, service: "Kubernetes scheduler" },
  { port: 11207, service: "Couchbase over TLS" },
  { port: 12443, service: "HTTPS (alternate)" },
  { port: 15671, service: "RabbitMQ management over TLS" },
  { port: 18091, service: "Couchbase admin over TLS" },
  { port: 26257, service: "CockroachDB" },
  { port: 27018, service: "MongoDB shard" },
  { port: 27019, service: "MongoDB config server" },
  { port: 61614, service: "ActiveMQ STOMP over TLS" },
  { port: 61617, service: "ActiveMQ over TLS" },
];

/** default: CRYPTO_PORTS. extended: and EXTENDED_PORTS. custom: CRYPTO_PORTS and the network's own ports. all: 1 to 65535. */
export type PortTier = "default" | "extended" | "custom" | "all";
export const PORT_TIERS: readonly PortTier[] = ["default", "extended", "custom", "all"];

/** The most ports a custom list adds. More takes All ports, which says what it costs. */
export const MAX_CUSTOM_PORTS = 4096;
export const ALL_PORTS = 65535;

const SERVICES = new Map([...CRYPTO_PORTS, ...EXTENDED_PORTS].map((entry) => [entry.port, entry.service]));

/** The service a port is known for, or "TCP <port>". */
export function portService(port: number): string {
  return SERVICES.get(port) ?? `TCP ${port}`;
}

/**
 * Read a custom port list: ports and ranges, split by commas, spaces, or lines, such as `8000-8100, 9999`.
 * Returns the ports in order, each once, or why the text is wrong. Ports already in the default list count once.
 */
export function parseCustomPorts(text: string): { ports: number[]; errors: string[] } {
  const errors: string[] = [];
  const ports = new Set<number>();
  for (const item of text.split(/[\s,;]+/).filter(Boolean)) {
    const match = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(item);
    if (!match) {
      errors.push(`"${item.slice(0, 40)}" is not a port or a range such as 8000-8100.`);
      continue;
    }
    const first = Number(match[1]);
    const last = match[2] === undefined ? first : Number(match[2]);
    if (first < 1 || last < 1 || first > ALL_PORTS || last > ALL_PORTS) {
      errors.push(`${item}: a port is from 1 to ${ALL_PORTS}.`);
      continue;
    }
    if (last < first) {
      errors.push(`${item}: a range runs from the lower port to the higher.`);
      continue;
    }
    if (last - first + 1 > MAX_CUSTOM_PORTS) {
      errors.push(`${item}: that is ${last - first + 1} ports, more than the ${MAX_CUSTOM_PORTS} a custom list takes. Choose All ports instead.`);
      continue;
    }
    for (let port = first; port <= last; port += 1) ports.add(port);
    if (ports.size > MAX_CUSTOM_PORTS) break;
  }
  if (ports.size > MAX_CUSTOM_PORTS && errors.length === 0) {
    errors.push(`That is more than ${MAX_CUSTOM_PORTS} ports, the most a custom list takes. Choose All ports instead.`);
  }
  return { ports: [...ports].sort((a, b) => a - b), errors };
}

/** The ports a scan of a tier tries, in order: the default list first, then what the tier adds, in port order. */
export function portsFor(tier: PortTier, custom: string): CryptoPort[] {
  if (tier === "all") {
    const list: CryptoPort[] = [];
    for (let port = 1; port <= ALL_PORTS; port += 1) list.push({ port, service: portService(port) });
    return list;
  }
  const base = new Set(CRYPTO_PORTS.map((entry) => entry.port));
  const added =
    tier === "extended"
      ? EXTENDED_PORTS.map((entry) => entry.port)
      : tier === "custom"
        ? parseCustomPorts(custom).ports.slice(0, MAX_CUSTOM_PORTS)
        : [];
  return [...CRYPTO_PORTS, ...added.filter((port) => !base.has(port)).map((port) => ({ port, service: portService(port) }))];
}

/** How many ports a tier tries, without building the list. */
export function portCount(tier: PortTier, custom: string): number {
  return tier === "all" ? ALL_PORTS : portsFor(tier, custom).length;
}

/** The name of a tier, as the page shows it. */
export function tierLabel(tier: PortTier): string {
  return { default: "Default", extended: "Extended", custom: "Custom", all: "All ports" }[tier];
}
