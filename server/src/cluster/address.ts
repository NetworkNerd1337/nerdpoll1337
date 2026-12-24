/** Where a master listens for the other nodes: a name or address with a port, `10.0.0.5:8791` or `[2001:db8::5]:8791`. */
import { isIP, isIPv6 } from "node:net";

export const DEFAULT_CLUSTER_PORT = 8791;

export type ClusterAddress = { host: string; port: number };

const HOST_NAME = /^(?=.{1,253}$)[A-Za-z0-9_](?:[A-Za-z0-9_-]{0,62})(?:\.[A-Za-z0-9_](?:[A-Za-z0-9_-]{0,62}))*\.?$/;

/** Read an address, with the default port when it names none. Null when it is not one. */
export function parseAddress(text: string, defaultPort = DEFAULT_CLUSTER_PORT): ClusterAddress | null {
  const value = text.trim();
  let host = value;
  let portText = "";
  const bracket = /^\[([^\]]+)\](?::(\d+))?$/.exec(value);
  if (bracket) {
    host = bracket[1]!;
    portText = bracket[2] ?? "";
    if (!isIPv6(host)) return null;
  } else if (!isIPv6(value)) {
    const colon = value.lastIndexOf(":");
    if (colon !== -1) {
      host = value.slice(0, colon);
      portText = value.slice(colon + 1);
      if (!/^\d+$/.test(portText)) return null;
    }
  }
  const port = portText ? Number(portText) : defaultPort;
  if (port < 1 || port > 65535) return null;
  if (isIP(host) === 0) {
    // Digits and dots alone are a mistyped address, not a name.
    if (!HOST_NAME.test(host) || /^[\d.]+$/.test(host)) return null;
    host = host.toLowerCase();
  }
  return { host, port };
}

export function formatAddress(address: ClusterAddress): string {
  return isIPv6(address.host) ? `[${address.host}]:${address.port}` : `${address.host}:${address.port}`;
}

/** An address no other machine can reach this one by: loopback, or "any address". */
export function onlyLocal(address: ClusterAddress): boolean {
  return /^(localhost\.?|127\.\d+\.\d+\.\d+|::1|::|0\.0\.0\.0)$/.test(address.host);
}
