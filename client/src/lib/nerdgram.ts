import type { Consumer, ConsumerGroupBy, Network } from "./types";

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

/** Which networks a connection sends, for its row. */
export function networksSummary(consumer: Pick<Consumer, "allNetworks" | "networkIds">, networks: Network[]): string {
  if (consumer.allNetworks) return "Every network";
  if (consumer.networkIds.length === 0) return "None of its networks exist any more";
  const names = consumer.networkIds.map((id) => networks.find((network) => network.id === id)?.name).filter((name): name is string => Boolean(name));
  return names.length ? `Only ${names.join(", ")}` : `Only ${consumer.networkIds.length} network${consumer.networkIds.length === 1 ? "" : "s"}`;
}
