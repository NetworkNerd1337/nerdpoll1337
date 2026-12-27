import { TAG_FACTS, type CableCheck, type CableFindingKind, type PlanCheck, type PlanFindingKind, type Consumer, type ConsumerGroupBy, type DiagramLint, type Network, type TagFact } from "./types";

export const VIEW_LABEL: Record<Consumer["view"], string> = { l2: "Layer 2 (links)", l3: "Layer 3 (subnets)", layered: "Layered (both)" };

export const GROUP_LABEL: Record<ConsumerGroupBy, string> = { "": "No grouping", site: "Site", role: "Role", platform: "Platform", vrf: "VRF" };

export const DIRECTION_LABEL: Record<Consumer["direction"], string> = { LR: "Left to right", TD: "Top to bottom" };

/**
 * What NerdGram groups a network diagram by in each view (#117): Layer 2 by site, role, or platform,
 * Layer 3 by VRF, site, or role. The layered view tags them instead, so it takes no grouping.
 * The server keeps the same list (GROUP_BY_FOR_VIEW in server/src/consumers/nerdgram.ts).
 */
export const GROUPS_FOR_VIEW: Record<Consumer["view"], ConsumerGroupBy[]> = {
  l2: ["", "site", "role", "platform"],
  l3: ["", "vrf", "site", "role"],
  layered: [""],
};

/** The grouping to keep when the view changes: the same one if the new view takes it, else none. */
export function groupForView(view: Consumer["view"], groupBy: ConsumerGroupBy): ConsumerGroupBy {
  return GROUPS_FOR_VIEW[view].includes(groupBy) ? groupBy : "";
}

/** What a sync that failed nowhere did (#213): the networks sent, and apart from them those with nothing to draw. */
export function sentText(results: { combined?: boolean; message: string }[], name: string): string {
  const skipped = (result: { message: string }) => result.message.startsWith("Skipped:");
  const networks = (count: number) => `${count} network${count === 1 ? "" : "s"}`;
  const own = results.filter((result) => !result.combined);
  const left = own.filter(skipped).length;
  const combined = results.some((result) => result.combined && !skipped(result));
  return `Sent ${networks(own.length - left)}${combined ? " and the combined diagram" : ""} to ${name}.${left > 0 ? ` Skipped ${networks(left)} with nothing to draw.` : ""}`;
}

/** How a connection's diagrams are drawn, for its row: `Layer 2 (links) · grouped by site · left to right`. */
export function layoutSummary(consumer: Pick<Consumer, "view" | "groupBy" | "direction" | "includeDown">): string {
  const parts = [VIEW_LABEL[consumer.view]];
  if (consumer.groupBy) parts.push(`grouped by ${consumer.groupBy === "vrf" ? "VRF" : GROUP_LABEL[consumer.groupBy].toLowerCase()}`);
  parts.push(DIRECTION_LABEL[consumer.direction].toLowerCase());
  if (consumer.includeDown) parts.push("down links drawn");
  return parts.join(" · ");
}

/** Each fact NerdPoll can tag a diagram's devices with (#127), and a tag it sets. */
export const TAG_FACT_LABEL: Record<TagFact, { label: string; example: string }> = {
  role: { label: "Role", example: "nerdpoll:role=switch" },
  vendor: { label: "Vendor", example: "nerdpoll:vendor=Cisco" },
  stale: { label: "Stale devices", example: "nerdpoll:stale" },
  crypto: { label: "Worst crypto finding and post-quantum key exchange", example: "nerdpoll:crypto=high nerdpoll:pq-ready" },
  changed: { label: "Changed in the last scan", example: "nerdpoll:changed" },
};

/** The tags a connection sets, for its row. */
export function tagsSummary(consumer: Pick<Consumer, "tagFacts">): string {
  if (consumer.tagFacts.length === 0) return "No NerdPoll tags";
  return `nerdpoll: tags: ${TAG_FACTS.filter((fact) => consumer.tagFacts.includes(fact)).join(", ")}`;
}

/** What NerdGram's checks found in a diagram, in a few words (#128). */
export function lintSummary(lint: DiagramLint | null): string {
  if (!lint) return "Not checked yet";
  if (lint.errors === 0 && lint.warnings === 0) return "No problems";
  const parts = [];
  if (lint.errors) parts.push(`${lint.errors} error${lint.errors === 1 ? "" : "s"}`);
  if (lint.warnings) parts.push(`${lint.warnings} warning${lint.warnings === 1 ? "" : "s"}`);
  return parts.join(" · ");
}

/** What each kind of cabling finding means, in the order NerdGram lists them (#129). */
export const CABLE_KIND_LABEL: Record<CableFindingKind, { title: string; tone: "bad" | "warn" }> = {
  different: { title: "Another device than the map records", tone: "bad" },
  port: { title: "The right device, another port", tone: "bad" },
  missing: { title: "No cable recorded", tone: "bad" },
  "no-port": { title: "A cable recorded without its port", tone: "bad" },
  incomplete: { title: "A cable that leads nowhere", tone: "bad" },
  unnamed: { title: "A neighbor without a name", tone: "warn" },
  unseen: { title: "Recorded, but no neighbor seen", tone: "warn" },
};

export const CABLE_KINDS = Object.keys(CABLE_KIND_LABEL) as CableFindingKind[];

/** How a diagram's neighbors compared with its cable maps, summed over the maps, in a few words (#129). */
export function cablingSummary(checks: Pick<CableCheck, "checkedAt" | "matched" | "differences" | "unseen">[]): string {
  const done = checks.filter((check) => check.checkedAt !== null);
  if (done.length === 0) return checks.length === 0 ? "Not checked" : "Not checked yet";
  const sum = (key: "matched" | "differences" | "unseen") => done.reduce((total, check) => total + check[key], 0);
  const parts = [`${sum("matched")} matched`];
  parts.push(sum("differences") === 0 ? "no differences" : `${sum("differences")} difference${sum("differences") === 1 ? "" : "s"}`);
  if (sum("unseen") > 0) parts.push(`${sum("unseen")} not seen`);
  return parts.join(" · ");
}

/** What each kind of IP and VLAN plan finding means, in the order they are listed (#130). */
export const PLAN_KIND_LABEL: Record<PlanFindingKind, { title: string; short: string; tone: "bad" | "warn" }> = {
  "no-subnet": { title: "An address in no planned subnet", short: "Not planned", tone: "bad" },
  vrf: { title: "An address in another VRF than planned", short: "Other VRF", tone: "bad" },
  "prefix-length": { title: "Another prefix length than planned", short: "Prefix length", tone: "bad" },
  gateway: { title: "A gateway that differs from the plan", short: "Gateway", tone: "bad" },
  duplicate: { title: "One address on two devices", short: "Duplicate", tone: "bad" },
  host: { title: "A planned host somewhere else", short: "Host moved", tone: "bad" },
  "vlan-missing": { title: "A VLAN the plan does not have", short: "VLAN not planned", tone: "bad" },
  "vlan-name": { title: "A VLAN named otherwise than planned", short: "VLAN name", tone: "bad" },
  unseen: { title: "Active in the plan, but not seen", short: "Not seen", tone: "warn" },
};

export const PLAN_KINDS = Object.keys(PLAN_KIND_LABEL) as PlanFindingKind[];

/** How what is in use compared with a diagram's IP and VLAN plans, summed over the plans, in a few words (#130). */
export function planSummary(checks: Pick<PlanCheck, "checkedAt" | "matched" | "differences" | "unseen">[]): string {
  const done = checks.filter((check) => check.checkedAt !== null);
  if (done.length === 0) return checks.length === 0 ? "Not checked" : "Not checked yet";
  const sum = (key: "matched" | "differences" | "unseen") => done.reduce((total, check) => total + check[key], 0);
  const parts = [`${sum("matched")} as planned`];
  parts.push(sum("differences") === 0 ? "no differences" : `${sum("differences")} difference${sum("differences") === 1 ? "" : "s"}`);
  if (sum("unseen") > 0) parts.push(`${sum("unseen")} not seen`);
  return parts.join(" · ");
}

/** The cable maps a connection names, one per line in the form, as the API takes them. */
export function cableMapList(text: string): string[] {
  return [...new Set(text.split("\n").map((line) => line.trim()).filter(Boolean))];
}

/** The IP and VLAN plans a connection names, one per line in the form, as the API takes them. */
export const planListFrom = cableMapList;

/** Which networks a connection sends, for its row. */
export function networksSummary(consumer: Pick<Consumer, "allNetworks" | "networkIds">, networks: Network[]): string {
  if (consumer.allNetworks) return "Every network";
  if (consumer.networkIds.length === 0) return "None of its networks exist any more";
  const names = consumer.networkIds.map((id) => networks.find((network) => network.id === id)?.name).filter((name): name is string => Boolean(name));
  return names.length ? `Only ${names.join(", ")}` : `Only ${consumer.networkIds.length} network${consumer.networkIds.length === 1 ? "" : "s"}`;
}
