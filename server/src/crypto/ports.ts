/**
 * The TCP ports a crypto scan tries on each address (#88): where TLS is
 * spoken from the first byte, and where a service that may carry or offer
 * cryptography listens (SSH, and protocols that upgrade to TLS with STARTTLS:
 * STARTTLS_PORTS in starttls.ts).
 * A port that answers is recorded; TLS is tried on every one that answers.
 * docs/crypto.md lists the same ports, and crypto.test.ts fails if the two differ.
 */
export type CryptoPort = { port: number; service: string };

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
  { port: 1433, service: "Microsoft SQL Server" },
  { port: 1521, service: "Oracle listener" },
  { port: 2083, service: "cPanel over TLS" },
  { port: 2087, service: "WHM over TLS" },
  { port: 2376, service: "Docker API over TLS" },
  { port: 2379, service: "etcd client" },
  { port: 2380, service: "etcd peer" },
  { port: 2484, service: "Oracle over TLS" },
  { port: 3269, service: "Global Catalog over TLS" },
  { port: 3306, service: "MySQL" },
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

const SERVICES = new Map(CRYPTO_PORTS.map((entry) => [entry.port, entry.service]));

/** The service a port is known for, or "TCP <port>". */
export function portService(port: number): string {
  return SERVICES.get(port) ?? `TCP ${port}`;
}
