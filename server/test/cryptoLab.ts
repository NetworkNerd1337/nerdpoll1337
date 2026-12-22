// TLS servers on 127.0.0.1 for the crypto inventory (#88): the tests' and the
// lab's "devices" for crypto scans. Each stands in for a port of a synthetic
// device at a documentation address; redirectCryptoProbe sends the scan's
// connections to them. Their certificates and keys are made when this runs
// (certs.ts) and live only in memory.
import { createServer as createTcpServer, type Server } from "node:net";
import { createServer as createTlsServer, type TlsOptions } from "node:tls";
import { redirectCryptoProbe, type CryptoProbe } from "../src/crypto/probe.js";
import { makeCertificate, type MadeCertificate } from "./certs.js";

const DAY = 86_400_000;

export type CryptoLab = {
  probe: CryptoProbe;
  /** Documentation address → port → the 127.0.0.1 port that answers for it. */
  table: Record<string, Record<number, number>>;
  certs: Record<"ca" | "core" | "dist" | "access" | "edge" | "ups", MadeCertificate>;
  close: () => Promise<void>;
};

type Spec = { address: string; port: number } & ({ tls: TlsOptions } | { banner: string });

/**
 * The lab's crypto endpoints:
 * The probe trusts the lab CA, as a company trusts its own private CA, so core1 and fw1 verify.
 *  - core1 (192.0.2.1): HTTPS with TLS 1.3 and 1.2, an EC P-256 certificate from the lab CA that names it,
 *    h2 and http/1.1, post-quantum key exchange; and SSH on 22, which is not TLS.
 *  - dist1 (192.0.2.11): HTTPS with TLS 1.2 only, a self-signed RSA 2048 certificate, three suites, no ALPN.
 *  - access1 (192.0.2.21): HTTPS on 8443 with TLS 1.0 to 1.2 and an expired RSA 1024 certificate signed with SHA-1.
 *  - fw1 (192.0.2.254): HTTPS on 443 and an SSL VPN on 10443, TLS 1.3 only, the same EC P-384 certificate on
 *    both, from the lab CA, expiring in 20 days.
 *  - ups1 (192.0.2.250): HTTPS with TLS 1.0 and 1.1 only.
 */
export async function startCryptoLab(): Promise<CryptoLab> {
  const ca = makeCertificate({ commonName: "NerdPoll Lab CA", organization: "Example Lab", isCa: true, key: { type: "rsa", bits: 2048 } });
  const core = makeCertificate({ commonName: "core1.example.com", dnsNames: ["core1.example.com"], ipAddresses: ["192.0.2.1"], issuer: ca });
  const dist = makeCertificate({ commonName: "dist1.example.com", dnsNames: ["dist1.example.com"], key: { type: "rsa", bits: 2048 } });
  const access = makeCertificate({
    commonName: "access1.example.com",
    key: { type: "rsa", bits: 1024 },
    hash: "sha1",
    notBefore: new Date(Date.now() - 800 * DAY),
    notAfter: new Date(Date.now() - 30 * DAY),
  });
  const edge = makeCertificate({
    commonName: "fw1.example.com",
    dnsNames: ["fw1.example.com", "vpn.example.com"],
    key: { type: "ec", curve: "P-384" },
    issuer: ca,
    hash: "sha384",
    notAfter: new Date(Date.now() + 20 * DAY),
  });
  const ups = makeCertificate({ commonName: "ups1.example.com", key: { type: "rsa", bits: 2048 } });
  const chain = (leaf: MadeCertificate) => `${leaf.cert}${ca.cert}`;
  const legacy = "@SECLEVEL=0";

  const specs: Spec[] = [
    { address: "192.0.2.1", port: 443, tls: { key: core.key, cert: chain(core), ALPNProtocols: ["h2", "http/1.1"] } },
    { address: "192.0.2.1", port: 22, banner: "SSH-2.0-OpenSSH_9.6\r\n" },
    {
      address: "192.0.2.11",
      port: 443,
      tls: { key: dist.key, cert: dist.cert, minVersion: "TLSv1.2", maxVersion: "TLSv1.2", ciphers: "ECDHE-RSA-AES128-GCM-SHA256:ECDHE-RSA-AES256-GCM-SHA384:AES128-SHA" },
    },
    { address: "192.0.2.21", port: 8443, tls: { key: access.key, cert: access.cert, minVersion: "TLSv1", maxVersion: "TLSv1.2", ciphers: `ECDHE-RSA-AES128-SHA:AES256-SHA:ECDHE-RSA-AES128-GCM-SHA256:${legacy}` } },
    ...[443, 10443].map((port) => ({
      address: "192.0.2.254",
      port,
      tls: { key: edge.key, cert: chain(edge), minVersion: "TLSv1.3" as const, ecdhCurve: "X25519MLKEM768:SecP256r1MLKEM768:X25519", ALPNProtocols: ["http/1.1"] },
    })),
    { address: "192.0.2.250", port: 443, tls: { key: ups.key, cert: ups.cert, minVersion: "TLSv1", maxVersion: "TLSv1.1", ciphers: `AES128-SHA:ECDHE-RSA-AES256-SHA:${legacy}` } },
  ];

  const servers: Server[] = [];
  const sockets = new Set<{ destroy: () => void }>();
  const table: Record<string, Record<number, number>> = {};
  for (const spec of specs) {
    const server =
      "tls" in spec
        ? createTlsServer(spec.tls, (socket) => socket.end())
        : createTcpServer((socket) => {
            socket.on("error", () => undefined);
            socket.end(spec.banner);
          });
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });
    server.on("tlsClientError", () => undefined);
    server.on("error", () => undefined);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const local = (server.address() as { port: number }).port;
    (table[spec.address] ??= {})[spec.port] = local;
    servers.push(server);
  }
  return {
    probe: redirectCryptoProbe(table, [ca.cert]),
    table,
    certs: { ca, core, dist, access, edge, ups },
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
    },
  };
}
