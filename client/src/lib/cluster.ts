/** What the Cluster page (#162) says about this node and the others, kept apart from the page so it can be tested. */
import type { ClusterNode } from "./types";

/** The pages a slave still has: everything else is on the master. */
const SLAVE_PAGES = /^\/(cluster|users|tokens|audit|profile)(\/|$)/;

export const slaveHasPage = (path: string): boolean => SLAVE_PAGES.test(path);

export const NODE_STATE: Record<ClusterNode["state"], { label: string; pill: string; title: string }> = {
  online: { label: "Online", pill: "pill-ok", title: "It answers." },
  offline: { label: "Offline", pill: "pill-bad", title: "Not heard for three heartbeats." },
  version: { label: "Other version", pill: "pill-warn", title: "It answers, but it runs another version than the master, so it is given no work." },
};

/** "2 of 3 nodes online". */
export function onlineText(nodes: ClusterNode[]): string {
  const online = nodes.filter((node) => node.state === "online").length;
  return `${online} of ${nodes.length} node${nodes.length === 1 ? "" : "s"} online`;
}

/** Which nodes poll a network, in words: "every node", names, or "" when none is left. */
export function pollersText(pollNodes: string[], nodes: ClusterNode[]): string {
  if (pollNodes.includes("all")) return "every node";
  return pollNodes
    .map((id) => (id === "master" ? (nodes.find((node) => node.self)?.name ?? "the master") : nodes.find((node) => node.id === id)?.name))
    .filter(Boolean)
    .join(", ");
}

/** The question before a node is removed: what it does, and the networks nobody polls then. */
export function removeQuestion(node: ClusterNode): string {
  const alone = node.networks.filter((network) => network.only).map((network) => network.name);
  const first = `Remove ${node.name} from the cluster? It is shut out at once and takes no more work. To bring it back, it must join again with a new token.`;
  if (alone.length === 0) return first;
  const names = alone.length > 3 ? `${alone.slice(0, 3).join(", ")}, and ${alone.length - 3} more` : alone.join(", ");
  return `${first} Only ${node.name} polls ${names}: ${alone.length === 1 ? "that network is" : "those networks are"} not scanned until you choose another node on ${alone.length === 1 ? "its" : "their"} form.`;
}

/** "12 reads under way", or "Idle". A read is one address of a discovery scan, or one port of a crypto scan. */
export const jobsText = (jobs: number): string => (jobs === 0 ? "Idle" : `${jobs.toLocaleString("en-US")} read${jobs === 1 ? "" : "s"} under way`);

/** Where a crypto scan comes from, in words: security tools see these machines. */
export function cryptoFrom(nodes: string[]): string {
  if (nodes.length === 0) return "from this NerdPoll host, at a fixed rate";
  if (nodes.length === 1) return `from ${nodes[0]}, at a fixed rate`;
  return `from ${nodes.slice(0, -1).join(", ")} and ${nodes.at(-1)}, which share one fixed rate`;
}

/** How far a node's clock is off, in words. */
export function skewText(seconds: number): string {
  const off = Math.abs(seconds);
  const amount = off < 120 ? `${off} seconds` : off < 7200 ? `${Math.round(off / 60)} minutes` : `${Math.round(off / 3600)} hours`;
  return `Its clock is ${amount} ${seconds > 0 ? "ahead" : "behind"}`;
}

/** What to run for a slave in Docker: the master's own version, with the token in place. The volume keeps its place in the cluster. */
export function dockerSlave(token: string, version: string): string {
  return [
    "docker run -d --name nerdpoll-slave --restart unless-stopped \\",
    "  -v nerdpoll-slave-data:/data \\",
    "  -p 127.0.0.1:8790:8790 \\",
    `  -e NERDPOLL_NODE_NAME="$(hostname)" \\`,
    `  -e NERDPOLL_JOIN=${token} \\`,
    `  ghcr.io/networknerd1337/nerdpoll1337:${version}`,
  ].join("\n");
}
