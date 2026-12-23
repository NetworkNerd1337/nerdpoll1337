import { connect } from "node:net";

/**
 * The TCP reachability seam. When an address answers neither SNMP nor SSH,
 * discovery asks a TcpProbe whether anything there answers TCP on the
 * management ports, to tell a device that is down from one that is up with
 * SNMP and SSH blocked. Tests and the lab answer from a table; production
 * opens a connection with node:net. ICMP is not used: it needs raw sockets,
 * which the container's dropped privileges rule out.
 *
 * A probe sends nothing over the connection: it closes it as soon as it opens.
 */
export type TcpAnswer = "open" | "refused" | "silent";
export type TcpProbe = (address: string, port: number, timeoutMs: number) => Promise<TcpAnswer>;

/** SSH, HTTPS, and NETCONF: the ports a network device's management plane most often listens on. */
export const TCP_PROBE_PORTS = [22, 443, 830] as const;
export const TCP_PROBE_TIMEOUT_MS = 1500;

/**
 * How a failed connection counts. A reset (ECONNREFUSED) comes from something
 * that is up at the address, the device itself or a firewall that rejects on
 * its behalf. A timeout, or an ICMP error such as EHOSTUNREACH, is no answer.
 */
export function classifyTcpError(error: unknown): TcpAnswer {
  return (error as { code?: string } | null)?.code === "ECONNREFUSED" ? "refused" : "silent";
}

export const netTcpProbe: TcpProbe = (address, port, timeoutMs) =>
  new Promise((resolve) => {
    const socket = connect({ host: address, port });
    let settled = false;
    const finish = (answer: TcpAnswer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(answer);
    };
    const timer = setTimeout(() => finish("silent"), timeoutMs);
    socket.once("connect", () => finish("open"));
    // on, not once: a late error after destroy must not go unhandled.
    socket.on("error", (error) => finish(classifyTcpError(error)));
  });

/**
 * Probe every port at once. Returns what answered, as text such as
 * "22 open, 443 refused", or "" when nothing did.
 */
export async function probeManagementPorts(probe: TcpProbe, address: string, timeoutMs = TCP_PROBE_TIMEOUT_MS): Promise<string> {
  const answers = await Promise.all(
    TCP_PROBE_PORTS.map(async (port) => ({ port, answer: await probe(address, port, timeoutMs).catch((): TcpAnswer => "silent") })),
  );
  return answers
    .filter((item) => item.answer !== "silent")
    .map((item) => `${item.port} ${item.answer}`)
    .join(", ");
}

/** Whether a probe's answer ("22 open, 443 refused") shows SSH listening on port 22. */
export function sshListens(answer: string): boolean {
  return answer.split(", ").includes("22 open");
}

/** A probe over a fixed table (address → port → answer), for tests and the lab. Anything else is silent, at once. */
export function tableTcpProbe(table: Record<string, Partial<Record<number, TcpAnswer>>>): TcpProbe {
  return async (address, port) => table[address]?.[port] ?? "silent";
}
