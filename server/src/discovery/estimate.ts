import { TCP_PROBE_TIMEOUT_MS } from "./tcp.js";

/** The most addresses a discovery scan probes at once. */
export const MAX_CONCURRENCY = 256;

export type DiscoveryEstimate = {
  /** Addresses the scan probes: the targets less the exclusions, each once. */
  addresses: number;
  /** What an address that answers nothing costs: every SNMP credential's timeouts, then the TCP probe. */
  perAddressSeconds: number;
  /** The most the scan should take when nothing answers, at the network's concurrency. */
  seconds: number;
  /** The same at the highest concurrency, to show what raising it would save. */
  secondsAtMax: number;
};

/**
 * How long a discovery scan takes at most (#108). An address that answers
 * nothing costs each SNMP credential's timeout times its tries, then one TCP
 * probe of the management ports (SSH discovery waits only where port 22
 * answers). Addresses that answer are usually quicker. Crawled neighbors
 * add to it.
 */
export function discoveryEstimate(input: { addresses: number; snmpCredentials: number; timeoutMs: number; retries: number; concurrency: number }): DiscoveryEstimate {
  const perAddressMs = input.snmpCredentials * input.timeoutMs * (input.retries + 1) + TCP_PROBE_TIMEOUT_MS;
  const at = (concurrency: number) => Math.ceil(input.addresses / Math.max(1, Math.min(concurrency, MAX_CONCURRENCY))) * (perAddressMs / 1000);
  return {
    addresses: input.addresses,
    perAddressSeconds: perAddressMs / 1000,
    seconds: Math.round(at(input.concurrency)),
    secondsAtMax: Math.round(at(MAX_CONCURRENCY)),
  };
}
