/**
 * Cisco IOS XE application hosting (IOx) for the polling agent (#206, #207).
 *
 * Every command NerdPoll sends to a switch is written here and nowhere else,
 * from settings that were checked first: nothing in a request, in the switch's
 * output, or from an assistant becomes a command. This file reads and writes
 * text; session.ts talks to the switch and installer.ts decides the order.
 */
import { isIP } from "node:net";
import { parseAddress } from "../cluster/address.js";
import { parseVersion } from "../discovery/cli.js";
import { intToIpv4, ipv4ToInt } from "../discovery/ip.js";

const maskNumber = (prefix: number) => (0xffffffff << (32 - prefix)) >>> 0;
const isIpv4 = (text: string) => ipv4ToInt(text) !== null;
const inSubnet = (address: string, other: string, prefix: number) => ((ipv4ToInt(address)! ^ ipv4ToInt(other)!) & maskNumber(prefix)) === 0;

/** The application's name on the switch. One agent per switch. */
export const APP_ID = "nerdpoll";
/** What a run option of IOS XE may hold. */
export const RUN_OPTION_MAX = 235;
/** What the agent is given: one core, half the CPU a Catalyst 9300 has for applications, and memory for a large scan. */
export const RESOURCES = { cpu: 3700, memory: 1024, disk: 100, vcpu: 1 };
export const TOKEN_PLACEHOLDER = "<join token>";
/** Applications that Cisco did not sign may run only from an SSD: the USB one at the back of a 9300, or the SATA one of the others. */
const SSD = /^(usbflash1(?:-\d+)?|disk0(?:-\d+-\d+)?|disk0-\d+|harddisk):$/;

export type AgentSettings = {
  /** The name of the node, and of nothing on the switch. */
  name: string;
  /** "app": the AppGigabitEthernet port, in a VLAN. "management": the switch's management port. */
  port: "app" | "management";
  vlan: number | null;
  address: string;
  prefix: number;
  gateway: string;
  dns: string;
  /** Let the switch run applications that are not signed, when it checks for that. */
  allowUnsigned: boolean;
  /** Keep the configuration over a restart: write memory. */
  save: boolean;
};

export type Finding = { level: "ok" | "warning" | "problem"; title: string; detail: string };

/** What the switch said, as far as the commands depend on it. */
export type SwitchFacts = {
  hostname: string;
  model: string;
  version: string;
  serial: string;
  /** Such as usbflash1: */
  storage: string;
  iox: boolean;
  scpServer: boolean;
  /** The application ports and what each does: null for one that is not configured. */
  appPorts: { name: string; mode: "trunk" | "access" | null; allowed: number[] | "all" }[];
  installed: string;
  unsignedAllowed: boolean | null;
};

/** The commands of the check. Each only reads. */
export const CHECK_COMMANDS = {
  privilege: "show privilege",
  version: "show version",
  storage: "show file systems",
  config: "show running-config | include ^iox|^ip scp server enable|^app-hosting appid",
  ports: "show running-config | section ^interface AppGigabitEthernet",
  vlans: "show vlan brief",
  service: "show iox-service",
  infra: "show app-hosting infra",
  resource: "show app-hosting resource",
  apps: "show app-hosting list",
} as const;
export type CheckOutput = Record<keyof typeof CHECK_COMMANDS, string>;

/** `show app-hosting list`: each application and its state. */
export function readApps(text: string): { id: string; state: string }[] {
  return [...text.replace(/\r/g, "").matchAll(/^(\S+)\s+(DEPLOYED|ACTIVATED|RUNNING|STOPPED|INSTALLING|ACTIVATING|STARTING|STOPPING|DEACTIVATING|UNINSTALLING|FAILED|ERROR)\s*$/gim)].map((match) => ({ id: match[1]!, state: match[2]!.toUpperCase() }));
}

export const ioxRuns = (text: string) => /^IOx service \(CAF\)[^:\n]*:\s*Running\b/im.test(text);

/** From `show app-hosting infra`. Null when it does not say. */
export function signaturesChecked(text: string): boolean | null {
  const found = /signature verification\s*:\s*(\w+)/i.exec(text);
  return found ? /^enable/i.test(found[1]!) : null;
}

/** Whether the switch refused a command. IOS XE says so on a line that starts with a percent sign. */
export function refusal(output: string): string | null {
  const line = output
    .replace(/\r/g, "")
    .split("\n")
    .map((each) => each.trim())
    .find((each) => /^%\s*(error|invalid|incomplete|ambiguous|unknown|unrecognized|command rejected|authorization failed|bad |cannot|failed|not )/i.test(each) || /^(error:|command rejected|command authorization failed)/i.test(each));
  return line ? line.replace(/^%\s*/, "").slice(0, 200) : null;
}

export function readVlans(text: string): number[] {
  return [...text.replace(/\r/g, "").matchAll(/^(\d{1,4})\s+\S+.*\b(?:active|act\/)/gm)].map((match) => Number(match[1]));
}

function readRanges(text: string): number[] {
  const out: number[] = [];
  for (const part of text.split(",")) {
    const [from, to = from] = part.trim().split("-").map(Number);
    if (from && to && to <= 4094) for (let each = from; each <= to; each += 1) out.push(each);
  }
  return out;
}

export function readAppPorts(text: string): SwitchFacts["appPorts"] {
  const ports: SwitchFacts["appPorts"] = [];
  for (const line of text.replace(/\r/g, "").split("\n")) {
    const start = /^interface (AppGigabitEthernet\d+(?:\/\d+){0,2})\s*$/.exec(line.trim());
    if (start) {
      ports.push({ name: start[1]!, mode: null, allowed: "all" });
      continue;
    }
    const port = ports[ports.length - 1];
    if (!port) continue;
    const mode = /^switchport mode (trunk|access)\b/.exec(line.trim());
    if (mode) port.mode = mode[1] as "trunk" | "access";
    else if (/^switchport access vlan \d+/.test(line.trim()) && port.mode === null) port.mode = "access";
    const allowed = /^switchport trunk allowed vlan (add )?([\d,\-\s]+|none|all)$/.exec(line.trim());
    if (allowed) {
      const vlans = allowed[2] === "all" ? "all" : allowed[2] === "none" ? [] : readRanges(allowed[2]!);
      port.allowed = allowed[1] && port.allowed !== "all" && vlans !== "all" ? [...port.allowed, ...vlans] : vlans;
    }
  }
  return ports;
}

/** The first application port of every switch: in a stack, the one of the switch that takes over must be configured too. */
export function portsToUse(ports: SwitchFacts["appPorts"]): SwitchFacts["appPorts"] {
  const first = ports.filter(({ name }) => name.endsWith("/1"));
  return first.length ? first : ports.slice(0, 1);
}

/** The SSD applications may run from, and what is free on it. */
export function readStorage(text: string): { name: string; free: number } | null {
  const found = [...text.replace(/\r/g, "").matchAll(/^\*?\s*(\d+)\s+(\d+)\s+disk\s+rw\s+(.+)$/gm)].flatMap((match) =>
    match[3]!.trim().split(/\s+/).filter((name) => SSD.test(name)).map((name) => ({ name, free: Number(match[2]) })),
  );
  return found.sort((a, b) => a.name.length - b.name.length || (a.name < b.name ? 1 : -1))[0] ?? null;
}

/** What `show app-hosting resource` says is free. Null for what it does not say in a form known here. */
export function readFree(text: string): { cpu: number | null; memory: number | null } {
  const section = (name: RegExp) => {
    const lines = text.replace(/\r/g, "").split("\n");
    const from = lines.findIndex((line) => name.test(line.trim()));
    if (from < 0) return "";
    const rest = lines.slice(from + 1);
    const to = rest.findIndex((line) => /^\S.*:\s*$/.test(line));
    return rest.slice(0, to < 0 ? undefined : to).join("\n");
  };
  const number = (part: string, unit: RegExp) => {
    const match = new RegExp(`Available:\\s*(\\d+)\\s*\\(?(?:${unit.source})`, "i").exec(part);
    return match ? Number(match[1]) : null;
  };
  return { cpu: number(section(/^CPU:/i), /units/), memory: number(section(/^Memory:/i), /MB/) };
}

const versionParts = (version: string) => version.split(/[.(]/).map((part) => Number.parseInt(part, 10) || 0);
export function atLeast(version: string, wanted: string): boolean {
  const have = versionParts(version);
  const need = versionParts(wanted);
  for (let i = 0; i < 3; i += 1) if ((have[i] ?? 0) !== (need[i] ?? 0)) return (have[i] ?? 0) > (need[i] ?? 0);
  return true;
}

type Family = { name: string; pattern: RegExp; since: string | null; appPort: boolean };
/** From Cisco's application hosting guides. `since: null` cannot run containers. */
const FAMILIES: Family[] = [
  { name: "Catalyst 9200", pattern: /^C9200/i, since: null, appPort: false },
  { name: "Catalyst 9300X", pattern: /^C9300X/i, since: "17.6.1", appPort: true },
  { name: "Catalyst 9300LM", pattern: /^C9300LM/i, since: "17.9.1", appPort: true },
  { name: "Catalyst 9300", pattern: /^C9300/i, since: "16.12.1", appPort: true },
  { name: "Catalyst 9410", pattern: /^C9410/i, since: "17.5.1", appPort: true },
  { name: "Catalyst 9400", pattern: /^C94\d\d/i, since: "17.1.1", appPort: true },
  { name: "Catalyst 9500X", pattern: /^C9500X/i, since: "17.8.1", appPort: true },
  { name: "Catalyst 9500 High Performance", pattern: /^C9500-(32C|32QC|48Y4C|24Y4C)/i, since: "17.5.1", appPort: false },
  { name: "Catalyst 9500", pattern: /^C9500/i, since: null, appPort: false },
  { name: "Catalyst 9600", pattern: /^C96\d\d/i, since: "17.5.1", appPort: false },
];
export const familyOf = (model: string) => FAMILIES.find((family) => family.pattern.test(model));

const mb = (bytes: number) => `${Math.floor(bytes / 1_000_000).toLocaleString("en-US")} MB`;

/**
 * Read the switch's answers. `installing` is false for an update or a removal,
 * where the application is expected to be there.
 */
export function readCheck(out: CheckOutput, settings: AgentSettings, need: { fileSize: number; installing: boolean }): { facts: SwitchFacts; findings: Finding[] } {
  const findings: Finding[] = [];
  const add = (level: Finding["level"], title: string, detail: string) => findings.push({ level, title, detail });
  const seen = parseVersion(out.version);
  const xe = /IOS[ -]XE/i.test(out.version);
  const model = seen.model;
  const version = /Cisco IOS XE Software, Version (\d+\.\d+\.\d+\w*)/.exec(out.version)?.[1] ?? seen.osVersion;
  const family = familyOf(model);
  const app = readApps(out.apps).find((each) => each.id === APP_ID);
  const configured = new RegExp(`^app-hosting appid ${APP_ID}\\s*$`, "m").test(out.config.replace(/\r/g, ""));
  const storage = readStorage(out.storage);
  const signed = signaturesChecked(out.infra);
  const facts: SwitchFacts = {
    hostname: seen.hostname,
    model,
    version,
    serial: seen.serial,
    storage: storage?.name ?? "",
    iox: /^iox\s*$/m.test(out.config.replace(/\r/g, "")),
    scpServer: /^ip scp server enable\s*$/m.test(out.config.replace(/\r/g, "")),
    appPorts: readAppPorts(out.ports),
    installed: app?.state ?? (configured ? "CONFIGURED" : ""),
    unsignedAllowed: signed === null ? null : !signed,
  };

  const privilege = /privilege level is (\d+)/i.exec(out.privilege)?.[1];
  if (privilege === "15") add("ok", "Privilege level 15", "The credential may configure the switch.");
  else add("problem", "The credential may not configure the switch", `It signs in at privilege level ${privilege ?? "unknown"}. Use a credential that signs in at level 15, without a separate enable password.`);

  if (!xe) add("problem", "Not Cisco IOS XE", `This device runs ${seen.platform || "something else"}. NerdPoll can install the agent on Cisco IOS XE only.`);
  else if (family?.since === null) add("problem", `${model} does not run containers`, "The Catalyst 9200 and the Catalyst 9500 models without High Performance have no application hosting.");
  else if (family && !atLeast(version, family.since!)) add("problem", `IOS XE ${version} is too old`, `${family.name} runs containers from IOS XE ${family.since}.`);
  else if (!family) add("warning", `${model || "This model"} is not one NerdPoll knows`, `Check in Cisco's documentation that it runs x86-64 Docker applications. It runs IOS XE ${version}.`);
  else add("ok", `${model}, IOS XE ${version}`, `${family.name} runs containers from IOS XE ${family.since}.`);

  if (!storage) add("problem", "No SSD", "IOS XE runs applications that Cisco did not sign only from an SSD: the USB 3.0 SSD at the back of a Catalyst 9300 (usbflash1:), or the M.2 SATA SSD of the others (disk0:). None was found.");
  else if (storage.free < need.fileSize * 4) add("problem", `Too little space on ${storage.name}`, `${mb(storage.free)} are free. The agent needs ${mb(need.fileSize * 4)} for the file and its installation.`);
  else add("ok", `SSD ${storage.name}`, `${mb(storage.free)} are free.`);

  if (facts.iox && ioxRuns(out.service)) add("ok", "IOx is running", "The switch's container service is on.");
  else if (facts.iox) add("warning", "IOx is on but not running yet", "NerdPoll waits for it, up to ten minutes.");
  else add("warning", "IOx is off", "NerdPoll turns on the switch's container service, which takes a few minutes.");

  if (facts.unsignedAllowed === false && settings.allowUnsigned) add("warning", "The switch stops checking signatures", "This applies to every application on this switch, not only to the agent.");
  else if (facts.unsignedAllowed === false) add("problem", "The switch runs signed applications only", "NerdPoll's agent is not signed by Cisco. Go back and tick Let the switch run applications that are not signed to have NerdPoll change that.");
  else if (facts.unsignedAllowed) add("ok", "Unsigned applications may run", "The switch does not check signatures.");
  else if (facts.iox) add("warning", "Signature checking is not known", "If the installation fails because of a signature, the switch runs signed applications only.");

  if (need.installing) {
    const free = readFree(out.resource);
    if ((free.cpu !== null && free.cpu < RESOURCES.cpu) || (free.memory !== null && free.memory < RESOURCES.memory)) {
      add("problem", "Another application uses the resources", `The agent needs ${RESOURCES.cpu} CPU units and ${RESOURCES.memory} MB of memory. Free: ${free.cpu ?? "unknown"} units and ${free.memory ?? "unknown"} MB.`);
    } else if (free.cpu !== null && free.memory !== null) add("ok", "Enough CPU and memory", `${free.cpu} units and ${free.memory} MB are free for applications. The agent takes ${RESOURCES.cpu} units and ${RESOURCES.memory} MB.`);
    if (facts.installed) add("problem", `An application named ${APP_ID} is already there`, "Remove it first, or update it from the list of polling agents.");
  } else if (!facts.installed) add("warning", `No application named ${APP_ID} is on the switch`, "Someone removed it there.");

  if (settings.port === "app") {
    const ports = portsToUse(facts.appPorts);
    if (!ports.length) add("problem", "No application port", family && !family.appPort ? `${family.name} has no AppGigabitEthernet port. Use the management port.` : "The switch shows no AppGigabitEthernet port. Use the management port.");
    for (const port of ports) {
      if (port.mode === "access") add("problem", `${port.name} is an access port`, "Another application may depend on that, so NerdPoll does not change it. Make it a trunk, or use the management port.");
      else if (port.mode === null) add("warning", `${port.name} becomes a trunk`, `It is not configured. It will carry VLAN ${settings.vlan} only.`);
      else if (port.allowed !== "all" && !port.allowed.includes(settings.vlan!)) add("warning", `${port.name} gets VLAN ${settings.vlan}`, "It is added to the VLANs the trunk allows.");
      else add("ok", `${port.name} is a trunk`, `It carries VLAN ${settings.vlan}.`);
    }
    if (ports.length > 1) add("warning", "A stack", "The agent runs on the active switch. Every switch gets the same application port, as Cisco asks. The agent's file and data are on one SSD only, so after another switch takes over it may need to be installed again.");
    if (/^C9410/i.test(model)) add("warning", "Catalyst 9410", "With a Supervisor 1, 1XL, or 1XL-Y, the application port works only after the command enable on it, and port 4/0/48 then does not. NerdPoll does not type that command.");
    const vlans = readVlans(out.vlans);
    if (vlans.length && !vlans.includes(settings.vlan!)) add("problem", `VLAN ${settings.vlan} is not on this switch`, "Choose a VLAN the switch has, or make it first. NerdPoll does not make VLANs.");
  } else add("ok", "Management port", "The agent shares the switch's management port and has an address of its own there.");

  if (!facts.scpServer) add("warning", "SCP is off", "NerdPoll turns on the switch's SCP server to copy the file, and turns it off again.");
  return { facts, findings };
}

/** What is wrong with the addresses, as a sentence for the person who typed them, or null. */
export function settingsProblem(settings: AgentSettings, masters: string[]): string | null {
  const { address, prefix, gateway, dns } = settings;
  if (settings.port === "app" && settings.vlan === null) return "vlan: Enter the VLAN the agent is in.";
  if (!isIpv4(address)) return "address: Enter an IPv4 address for the agent, such as 192.0.2.50.";
  if (!isIpv4(gateway)) return "gateway: Enter the IPv4 address of the default gateway.";
  if (dns && !isIpv4(dns)) return "dns: Enter the IPv4 address of a DNS server, or leave it empty.";
  if (address === gateway) return "address: The agent needs an address of its own, not the gateway's.";
  if (!inSubnet(gateway, address, prefix)) return `gateway: The gateway is not in the agent's subnet, ${address}/${prefix}.`;
  const hosts = masters.map((each) => parseAddress(each)?.host ?? "");
  if (hosts.length && hosts.every((host) => isIP(host) === 6)) return `address: The other nodes reach the master at ${hosts[0]}, an IPv6 address. The agent has IPv4 only. Give the master an IPv4 address on the Cluster page.`;
  if (!dns && !hosts.some((host) => isIP(host) === 4)) return `dns: The master is known by name (${hosts[0] ?? ""}), so the agent needs a DNS server.`;
  return null;
}

/** The agent's environment as run options, each within what IOS XE takes. */
export function runOptions(name: string, token: string): string[] {
  const lead = (part: number) => `-e NERDPOLL_JOIN_${part}=`;
  const room = RUN_OPTION_MAX - lead(1).length;
  const options = ["-v $(APP_DATA):/data", `-e NERDPOLL_NODE_NAME=${name}`];
  if (token === TOKEN_PLACEHOLDER) return [...options, `${lead(1)}${TOKEN_PLACEHOLDER}`];
  for (let part = 1, at = 0; at < token.length; part += 1, at += room) options.push(`${lead(part)}${token.slice(at, at + room)}`);
  return options;
}

export const packagePath = (storage: string, file: string) => `${storage}${file}`;

/** The configuration, as typed after `configure terminal`. */
export function configLines(settings: AgentSettings, facts: Pick<SwitchFacts, "iox" | "appPorts">, token: string): string[] {
  const lines: string[] = [];
  if (!facts.iox) lines.push("iox");
  for (const port of settings.port === "app" ? portsToUse(facts.appPorts) : []) {
    const missing = port.mode === null ? `switchport trunk allowed vlan ${settings.vlan}` : port.allowed !== "all" && !port.allowed.includes(settings.vlan!) ? `switchport trunk allowed vlan add ${settings.vlan}` : null;
    if (missing) lines.push(`interface ${port.name}`, ...(port.mode === null ? [" switchport mode trunk"] : []), ` ${missing}`, " exit");
  }
  lines.push(`app-hosting appid ${APP_ID}`);
  const guest = `guest-ipaddress ${settings.address} netmask ${intToIpv4(maskNumber(settings.prefix))}`;
  if (settings.port === "app") lines.push(" app-vnic AppGigabitEthernet trunk", `  vlan ${settings.vlan} guest-interface 0`, `   ${guest}`, "   exit", "  exit");
  else lines.push(" app-vnic management guest-interface 0", `  ${guest}`, "  exit");
  lines.push(` app-default-gateway ${settings.gateway} guest-interface 0`);
  if (settings.dns) lines.push(` name-server0 ${settings.dns}`);
  lines.push(" app-resource docker", ...runOptions(settings.name, token).map((option, i) => `  run-opts ${i + 1} "${option}"`), "  exit");
  lines.push(" app-resource profile custom", `  cpu ${RESOURCES.cpu}`, `  memory ${RESOURCES.memory}`, `  persist-disk ${RESOURCES.disk}`, `  vcpu ${RESOURCES.vcpu}`, "  exit", " exit");
  return lines;
}

/** Only the run options, for an update: the ones before are taken out first, as there may be fewer now. */
export function rejoinLines(name: string, token: string): string[] {
  return [`app-hosting appid ${APP_ID}`, " no app-resource docker", " app-resource docker", ...runOptions(name, token).map((option, i) => `  run-opts ${i + 1} "${option}"`), "  exit", " exit"];
}

export const COMMANDS = {
  install: (path: string) => `app-hosting install appid ${APP_ID} package ${path}`,
  activate: `app-hosting activate appid ${APP_ID}`,
  start: `app-hosting start appid ${APP_ID}`,
  stop: `app-hosting stop appid ${APP_ID}`,
  deactivate: `app-hosting deactivate appid ${APP_ID}`,
  uninstall: `app-hosting uninstall appid ${APP_ID}`,
  unconfigure: `no app-hosting appid ${APP_ID}`,
  allowUnsigned: "app-hosting verification disable",
  scpOn: "ip scp server enable",
  scpOff: "no ip scp server enable",
  save: "write memory",
  deleteFile: (path: string) => `delete /force ${path}`,
};

/** Steps a person reads before saying yes: a sentence, and the commands of it. */
export type Step = { title: string; commands: string[] };

const configure = (lines: string[]) => ["configure terminal", ...lines, "end"];

function copySteps(scpServer: boolean, path: string, size: number): Step[] {
  return [
    ...(scpServer ? [] : [{ title: "Turn on the SCP server", commands: configure([COMMANDS.scpOn]) }]),
    { title: `Copy the agent's file (${mb(size)}) to ${path}`, commands: [] },
    ...(scpServer ? [] : [{ title: "Turn the SCP server off again", commands: configure([COMMANDS.scpOff]) }]),
  ];
}

/** What an installation does, in order. installer.ts follows it, and the interface shows it. */
export function installSteps(settings: AgentSettings, facts: SwitchFacts, file: { name: string; size: number }, token: string): Step[] {
  const path = packagePath(facts.storage, file.name);
  return [
    ...copySteps(facts.scpServer, path, file.size),
    { title: "Configure the application", commands: configure(configLines(settings, facts, token)) },
    ...(facts.unsignedAllowed === false && settings.allowUnsigned ? [{ title: "Let the switch run applications that are not signed", commands: [COMMANDS.allowUnsigned] }] : []),
    { title: "Install, activate, and start it", commands: [COMMANDS.install(path), COMMANDS.activate, COMMANDS.start] },
    ...(settings.save ? [{ title: "Save the configuration", commands: [COMMANDS.save] }] : []),
  ];
}

/** Take the application down as far as it is up. */
export function takeDown(state: string): string[] {
  if (state === "" || state === "CONFIGURED") return [];
  const commands = [COMMANDS.uninstall];
  if (state !== "DEPLOYED") commands.unshift(COMMANDS.deactivate);
  if (state === "RUNNING") commands.unshift(COMMANDS.stop);
  return commands;
}

export function updateSteps(settings: AgentSettings, facts: SwitchFacts, file: { name: string; size: number }, oldFile: string, token: string): Step[] {
  const path = packagePath(facts.storage, file.name);
  const down = takeDown(facts.installed);
  return [
    ...copySteps(facts.scpServer, path, file.size),
    ...(down.length ? [{ title: "Stop and uninstall the old version", commands: down }] : []),
    { title: "Give it a new join token", commands: configure(rejoinLines(settings.name, token)) },
    { title: "Install, activate, and start the new version", commands: [COMMANDS.install(path), COMMANDS.activate, COMMANDS.start] },
    ...(oldFile && oldFile !== path ? [{ title: "Delete the old file", commands: [COMMANDS.deleteFile(oldFile)] }] : []),
    ...(settings.save ? [{ title: "Save the configuration", commands: [COMMANDS.save] }] : []),
  ];
}

export function removeSteps(settings: AgentSettings, facts: SwitchFacts, file: string): Step[] {
  const down = takeDown(facts.installed);
  return [
    ...(down.length ? [{ title: "Stop and uninstall it", commands: down }] : []),
    ...(facts.installed ? [{ title: "Remove its configuration", commands: configure([COMMANDS.unconfigure]) }] : []),
    ...(file ? [{ title: "Delete its file", commands: [COMMANDS.deleteFile(file)] }] : []),
    ...(settings.save ? [{ title: "Save the configuration", commands: [COMMANDS.save] }] : []),
  ];
}
