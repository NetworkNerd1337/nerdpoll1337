/** AI identification (#199): the words for what the API answers, and what the setup form can tell before it asks. */
import type { AiFoundBy, AiHostStatus, AiHostType, AiKind, AiProvider, NameSource } from "./types";

export const HOST_TYPE_LABEL: Record<AiHostType, string> = {
  router: "Router",
  switch: "Switch",
  firewall: "Firewall",
  "vpn-gateway": "VPN gateway",
  "load-balancer": "Load balancer",
  wireless: "Wireless",
  server: "Server",
  hypervisor: "Hypervisor",
  storage: "Storage",
  database: "Database",
  "mail-server": "Mail server",
  "management-controller": "Management controller",
  workstation: "Workstation",
  printer: "Printer",
  camera: "Camera",
  phone: "Phone",
  power: "Power",
  "building-or-industrial": "Building or industrial",
  appliance: "Appliance",
  other: "Other",
};

export const HOST_STATUS: Record<AiHostStatus, { label: string; tone: string }> = {
  new: { label: "Not asked yet", tone: "" },
  suggested: { label: "To decide", tone: "pill-accent" },
  accepted: { label: "Accepted", tone: "pill-ok" },
  unknown: { label: "Could not tell", tone: "pill-warn" },
  failed: { label: "No answer", tone: "pill-bad" },
  rejected: { label: "Rejected", tone: "" },
};

/** What the list can be narrowed to, besides a status. Without AI identification, a host is either named or not. */
export const HOST_FILTER_LABEL = { unnamed: "Not named", planned: "Named in an IP plan", accepted: "Named" };

/** `Identified by AI`, `Identified, named by admin`, or `Identified, from the IP plan HQ`. */
export const identifiedText = (item: { source: NameSource; by: string }): string => (item.source === "ai" ? "Identified by AI" : `Identified, ${item.by}`);

/** How NerdPoll knows of a host: on the host's row, and in the filter. */
export const FOUND_BY: Record<AiFoundBy, { short: string; label: string }> = {
  neighbor: { short: "neighbor", label: "CDP or LLDP neighbor" },
  port: { short: "switch port", label: "Learned on a switch port" },
  tcp: { short: "answers TCP", label: "Answers TCP, not SNMP or SSH" },
  crypto: { short: "crypto scan", label: "Crypto scan" },
};

export const CLUE_LABEL: Record<string, string> = {
  port: "Open port",
  tls: "TLS",
  certificate: "Certificate",
  names: "Names",
  ssh: "SSH",
  starttls: "STARTTLS",
  ike: "IKE",
  neighbor: "Neighbor",
  switchport: "Switch port",
  mac: "MAC address",
};

const hostOf = (url: string): string | null => {
  try {
    return new URL(url.trim()).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  } catch {
    return null;
  }
};

/** Whether an address is on this computer or a private network, as far as the address itself says. As the server decides it. */
export function isNearby(url: string): boolean {
  const host = hostOf(url);
  if (!host) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(host);
  if (host.includes(":")) return host === "::1" || /^f[cd]|^fe[89ab]/.test(host);
  return !host.includes(".") || /\.(local|localhost|internal|lan|home|home\.arpa)$/.test(host);
}

/** Whether what is sent leaves, or may leave, the network. An address still being typed is not judged yet. */
export function leavesNetwork(provider: { local: boolean }, url: string): boolean {
  return !provider.local || (hostOf(url) !== null && !isNearby(url));
}

/** Plain HTTP to another computer needs its switch; to this one it does not. */
export function needsHttpSwitch(url: string): boolean {
  const host = hostOf(url);
  return /^http:/i.test(url.trim()) && host !== null && host !== "localhost" && host !== "host.docker.internal" && host !== "::1" && !host.startsWith("127.");
}

/** Everything a provider needs to be asked is stored. */
export function isReady(provider: AiProvider | undefined): boolean {
  if (!provider || !provider.model) return false;
  if (provider.local ? !provider.url : !provider.hasKey) return false;
  return !provider.leaves || provider.confirmed !== null;
}

/** The addresses a local server usually has, for a NerdPoll on the same computer. */
export const LOCAL_ADDRESSES: Partial<Record<AiKind, { label: string; url: string }[]>> = {
  ollama: [
    { label: "This computer", url: "http://localhost:11434" },
    { label: "This computer, from Docker", url: "http://host.docker.internal:11434" },
  ],
  compatible: [
    { label: "LM Studio here", url: "http://localhost:1234" },
    { label: "LM Studio here, from Docker", url: "http://host.docker.internal:1234" },
  ],
};
