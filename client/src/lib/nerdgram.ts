import { TAG_FACTS, type Consumer, type ConsumerGroupBy, type DiagramLint, type Network, type TagFact } from "./types";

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

/** Which networks a connection sends, for its row. */
export function networksSummary(consumer: Pick<Consumer, "allNetworks" | "networkIds">, networks: Network[]): string {
  if (consumer.allNetworks) return "Every network";
  if (consumer.networkIds.length === 0) return "None of its networks exist any more";
  const names = consumer.networkIds.map((id) => networks.find((network) => network.id === id)?.name).filter((name): name is string => Boolean(name));
  return names.length ? `Only ${names.join(", ")}` : `Only ${consumer.networkIds.length} network${consumer.networkIds.length === 1 ? "" : "s"}`;
}
