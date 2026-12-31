/** What the Cluster page (#162) says about this node and the others, kept apart from the page so it can be tested. */
import type { ClusterComparison, ClusterNode, ClusterStatus } from "./types";

/** The pages a slave still has, the guides among them: everything else is on the master. */
const SLAVE_PAGES = /^\/(cluster|users|tokens|audit|profile|docs)(\/|$)/;

export const slaveHasPage = (path: string): boolean => SLAVE_PAGES.test(path);

export const NODE_STATE: Record<ClusterNode["state"], { label: string; pill: string; title: string }> = {
  online: { label: "Online", pill: "pill-ok", title: "It answers." },
  offline: { label: "Offline", pill: "pill-bad", title: "Not heard for three heartbeats." },
  version: { label: "Other version", pill: "pill-warn", title: "It answers, but it runs another version than the master, so it gets no work and copies nothing." },
  away: { label: "Other master", pill: "pill-warn", title: "It answers, but it works for the other master, which took over." },
};

/** "2 of 3 nodes online". */
export function onlineText(nodes: ClusterNode[]): string {
  const online = nodes.filter((node) => node.state === "online").length;
  return `${online} of ${nodes.length} node${nodes.length === 1 ? "" : "s"} online`;
}

/** What a node is, in words: of the two masters, only one is in charge. */
export const roleText = (node: ClusterNode): string => (node.agent ? "Slave · polling agent" : node.role === "slave" ? "Slave" : node.active ? "Master" : "HA master");

/** Whether a node can poll networks: the HA master holds a copy and waits (#165). */
export const polls = (node: ClusterNode): boolean => node.role === "slave" || node.active;

/** How the HA master's copy stands, for its pill. */
export function copyText(ha: NonNullable<ClusterStatus["ha"]>): { label: string; pill: string; detail: string } {
  if (ha.copy === "in_step") return { label: "In step", pill: "pill-ok", detail: "It has every change, about a second after the master." };
  if (ha.copy === "copying") return { label: "Copying", pill: "pill-accent", detail: "It is taking a whole copy of the master's database. It cannot take over until that is done." };
  if (ha.copy === "behind") return { label: `${ago(ha.behindSeconds)} behind`, pill: "pill-warn", detail: "It has changes still to take." };
  return { label: "Not connected", pill: "pill-bad", detail: ha.behindSeconds ? `The last change arrived ${ago(ha.behindSeconds)} ago.` : "It takes no changes until it is back." };
}

function ago(seconds: number): string {
  return seconds < 120 ? `${seconds} seconds` : seconds < 7200 ? `${Math.round(seconds / 60)} minutes` : `${Math.round(seconds / 3600)} hours`;
}

/** Whether a pasted join token is for the HA master: the form then asks for this node's address. */
export function tokenIsForMaster(text: string): boolean {
  const value = text.replace(/\s+/g, "");
  if (!value.startsWith("npj_")) return false;
  try {
    return (JSON.parse(atob(value.slice(4).replaceAll("-", "+").replaceAll("_", "/"))) as { r?: string }).r === "m";
  } catch {
    return false;
  }
}

/** Which nodes poll a network, in words: "every node", names, or "" when none is left. */
export function pollersText(pollNodes: string[], nodes: ClusterNode[]): string {
  if (pollNodes.includes("all")) return "every node";
  return pollNodes
    .map((id) => (id === "master" ? (nodes.find((node) => node.active)?.name ?? "the master") : nodes.find((node) => node.id === id)?.name))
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
export const jobsText = (jobs: number): string => (jobs === 0 ? "Idle" : `${jobs.toLocaleString()} read${jobs === 1 ? "" : "s"} under way`);

/** What a node does now, for its tile. Nobody knows what one that does not answer does. */
export function nowText(node: ClusterNode): string {
  if (node.state === "away") return "Works for the other master";
  if (node.state === "offline") return "—";
  if (node.role === "slave" || node.active) return jobsText(node.jobs);
  return node.state === "version" ? "Waits for the same version" : "Copies the master";
}

/** How a slave or an HA master stands with its master. No answer and no failure yet: the first call is under way. */
export function contactText(master: NonNullable<ClusterStatus["master"]>): { label: string; pill: string } {
  if (master.removed) return { label: "Removed", pill: "pill-bad" };
  if (master.reachable) return { label: "Connected", pill: "pill-ok" };
  return master.lastContactAt === null && master.error === "" ? { label: "Connecting", pill: "pill-accent" } : { label: "Not connected", pill: "pill-bad" };
}

/** The networks only the master polls move with its role: say so while there is time to choose a slave for them. */
export function haNote(nodes: ClusterNode[], standby: string): string {
  const alone = (nodes.find((node) => node.active)?.networks ?? []).filter((network) => network.only).map((network) => network.name);
  if (alone.length === 0) return "";
  const names = alone.length > 3 ? `${alone.slice(0, 3).join(", ")}, and ${alone.length - 3} more` : alone.join(", ");
  return `After a takeover, ${standby} polls ${names}. If it cannot reach ${alone.length === 1 ? "that network" : "those networks"} from where it is, let a slave that can reach ${alone.length === 1 ? "it poll it" : "them poll them"}.`;
}

/** Whose accounts work on this node, for its sign-in page. */
export function accountsText(role: string | undefined): string {
  if (role === "slave") return "This is a slave of a cluster. It has accounts of its own: the master's do not work here.";
  if (role === "standby") return "This is the HA master of a cluster. Sign in with your account on the master to look; changes are made there.";
  return "";
}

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

/** What to run for the HA master in Docker. Its cluster port is open: the other nodes connect to it once it takes over. */
export function dockerMaster(token: string, version: string, address: string): string {
  const typed = address.trim();
  const port = /:(\d{1,5})$/.exec(typed.replace(/^[^[]*:[^[]*:[^[]*$/, ""))?.[1] ?? "8791";
  return [
    "docker run -d --name nerdpoll-ha --restart unless-stopped \\",
    "  -v nerdpoll-ha-data:/data \\",
    "  -p 127.0.0.1:8790:8790 \\",
    `  -p ${port}:8791 \\`,
    `  -e NERDPOLL_NODE_NAME="$(hostname)" \\`,
    `  -e NERDPOLL_CLUSTER_ADDRESS=${typed || "ADDRESS-OF-THAT-MACHINE"} \\`,
    `  -e NERDPOLL_JOIN=${token} \\`,
    `  ghcr.io/networknerd1337/nerdpoll1337:${version}`,
  ].join("\n");
}

/** The question before a whole new copy (#312). */
export const copyQuestion = (standby: string, master: string): string =>
  `Copy everything from ${master} to ${standby} again? The copy on ${standby} is replaced. Scans go on, but ${standby} cannot take over until it is done.`;

/** What a comparison of the two copies says, in one line (#313). */
export function comparisonText(found: ClusterComparison, standby: string): { kind: "busy" | "ok" | "warn"; text: string } {
  if (found.running) return { kind: "busy", text: `Comparing with the copy on ${standby}…` };
  if (found.problem) return { kind: "warn", text: found.problem };
  if (found.differ.length === 0) return { kind: "ok", text: `The copies are the same: ${found.rows.toLocaleString()} rows in ${found.tables.toLocaleString()} tables.` };
  return { kind: "warn", text: `The copies differ in ${found.differ.length.toLocaleString()} of ${found.tables.toLocaleString()} tables.` };
}

const EVENTS: Record<string, { label: string; tone: "ok" | "bad" | "warn" | "info" }> = {
  joined: { label: "Joined the cluster", tone: "ok" },
  replaced: { label: "Replaced by another machine", tone: "info" },
  started: { label: "Started", tone: "info" },
  offline: { label: "Stopped answering", tone: "bad" },
  back: { label: "Answers again", tone: "ok" },
  updated: { label: "Changed its version", tone: "info" },
  renamed: { label: "Renamed", tone: "info" },
  master: { label: "Became the master", tone: "ok" },
  standby: { label: "Became the HA master", tone: "info" },
  copied: { label: "Copied the master", tone: "info" },
  compared: { label: "Compared with the master", tone: "info" },
};

/** What happened to a node, in words. A comparison that found differences stands out. */
export function eventText(event: { kind: string; detail: string }): { label: string; tone: "ok" | "bad" | "warn" | "info" } {
  const known = EVENTS[event.kind] ?? { label: event.kind, tone: "info" as const };
  return event.kind === "compared" && event.detail.startsWith("Different") ? { ...known, tone: "warn" } : known;
}
