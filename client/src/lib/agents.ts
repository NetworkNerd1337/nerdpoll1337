/** What the Polling agents card (#208) says, kept apart from the page so it can be tested. */
import type { AgentInstall, AgentSettings } from "./types";

export type AgentForm = { name: string; port: "app" | "management"; vlan: string; address: string; gateway: string; dns: string; allowUnsigned: boolean; save: boolean };
export const EMPTY_AGENT: AgentForm = { name: "", port: "app", vlan: "", address: "", gateway: "", dns: "", allowUnsigned: false, save: true };

/** The form as the server takes it. The address is typed with its prefix, 192.0.2.50/24. */
export function agentSettings(form: AgentForm): AgentSettings {
  const [address = "", prefix] = form.address.trim().split("/");
  return {
    name: form.name.trim(),
    port: form.port,
    vlan: form.port === "app" && form.vlan.trim() ? Number(form.vlan) : null,
    address,
    prefix: prefix === undefined || prefix === "" ? 24 : Number(prefix),
    gateway: form.gateway.trim(),
    dns: form.dns.trim(),
    allowUnsigned: form.allowUnsigned,
    save: form.save,
  };
}

/** Whether the agents reach the master by name, so each needs a DNS server. */
export const masterByName = (address: string): boolean => /[a-z]/i.test(address.replace(/:\d+$/, "").replace(/^\[.*\]$/, ""));

const WORK = { install: "Installing", update: "Updating", remove: "Removing" } as const;
const DONE = { install: "Not installed", update: "Not updated", remove: "Not removed" } as const;

/** How an agent stands, for its pill: the work on the switch first, then its node. */
export function agentState(agent: Pick<AgentInstall, "status" | "action" | "node" | "outdated">): { label: string; pill: string } {
  if (agent.status === "working") return { label: WORK[agent.action], pill: "pill-accent" };
  if (agent.status === "failed") return { label: DONE[agent.action], pill: "pill-bad" };
  if (!agent.node) return { label: "Not in the cluster", pill: "pill-bad" };
  if (agent.outdated) return { label: "Update it", pill: "pill-warn" };
  if (agent.node.state === "online") return { label: "Online", pill: "pill-ok" };
  return agent.node.state === "away" ? { label: "Other master", pill: "pill-warn" } : { label: "Offline", pill: "pill-bad" };
}

/** "144.5 MB", as file managers count. */
export const megabytes = (bytes: number): string => `${(bytes / 1_000_000).toFixed(1)} MB`;

/** Every command of the steps, ready to paste. */
export const allCommands = (steps: { commands: string[] }[]): string => steps.map((step) => step.commands.join("\n")).join("\n");

/** What an option of IOS XE's `run-opts` holds. */
const RUN_OPTION_MAX = 235;

/** The agent's environment, with a long join token in as many parts as the switch needs. */
function agentEnv(name: string, token: string): string[] {
  const lead = (part: number) => `-e NERDPOLL_JOIN_${part}=`;
  const room = RUN_OPTION_MAX - lead(1).length;
  const options = [`-e NERDPOLL_NODE_NAME=${name}`];
  for (let part = 1, at = 0; at < token.length; part += 1, at += room) options.push(`${lead(part)}${token.slice(at, at + room)}`);
  return options;
}

/** For an agent someone installed by hand: a new version, or a new start, in the place it has in the cluster. */
export function replaceOnSwitch(name: string, token: string, file: string): string {
  return [
    "app-hosting stop appid nerdpoll",
    "app-hosting deactivate appid nerdpoll",
    "app-hosting uninstall appid nerdpoll",
    "configure terminal",
    "app-hosting appid nerdpoll",
    " no app-resource docker",
    " app-resource docker",
    ...["-v $(APP_DATA):/data", ...agentEnv(name, token)].map((option, i) => `  run-opts ${i + 1} "${option}"`),
    "end",
    `app-hosting install appid nerdpoll package usbflash1:${file}`,
    "app-hosting activate appid nerdpoll",
    "app-hosting start appid nerdpoll",
    "write memory",
  ].join("\n");
}

/** The volume stays: with it, the agent keeps its place even without the token. */
export function replaceInDocker(name: string, token: string, file: string, image: string): string {
  return [
    `docker load -i ${file}`,
    "docker rm -f nerdpoll-agent",
    `docker run -d --name nerdpoll-agent --restart unless-stopped --memory 1g -v nerdpoll-agent:/data ${agentEnv(name, token).join(" ")} ${image}`,
  ].join("\n");
}
