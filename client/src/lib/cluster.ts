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
