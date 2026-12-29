import { CABLE_KIND_LABEL, PLAN_KIND_LABEL } from "./nerdgram";
import type { CheckKind, CheckStatus } from "./types";

// The Checks page (#257): the kinds of difference, and what its filters ask the API for.

export const CHECK_KIND_LABEL: Record<CheckKind, { title: string; short: string; tone: "bad" | "warn" }> = {
  different: { ...CABLE_KIND_LABEL.different, short: "Other device" },
  port: { ...CABLE_KIND_LABEL.port, short: "Other port" },
  missing: { ...CABLE_KIND_LABEL.missing, short: "Not in map" },
  "no-port": { ...CABLE_KIND_LABEL["no-port"], short: "No port in map" },
  incomplete: { ...CABLE_KIND_LABEL.incomplete, short: "Leads nowhere" },
  unnamed: { ...CABLE_KIND_LABEL.unnamed, short: "No name" },
  ...PLAN_KIND_LABEL,
  unseen: { title: "Planned, but not seen", short: "Not seen", tone: "warn" },
};

/** The kinds the page offers, by check. The last group holds what is no difference. */
export const CHECK_GROUPS: { id: string; label: string; all?: string; kinds: CheckKind[] }[] = [
  { id: "cabling", label: "Cabling", all: "Any cabling difference", kinds: ["different", "port", "missing", "no-port", "incomplete"] },
  { id: "ipplan", label: "IP and VLAN plans", all: "Any IP or VLAN difference", kinds: ["no-subnet", "vrf", "prefix-length", "gateway", "duplicate", "host", "vlan-missing", "vlan-name"] },
  { id: "other", label: "Not a difference", kinds: ["unseen", "unnamed"] },
];

/** The API's filters for the page's Kind: a group's name asks for that check, anything else for one kind. */
export function checkFilters(kind: string): { check?: string; kind?: string } {
  if (kind === "cabling" || kind === "ipplan") return { check: kind };
  return kind in CHECK_KIND_LABEL ? { kind } : {};
}

/** `12 more findings of Plan site are not listed. NerdPoll keeps the first 500 of each check.` */
export function unlistedText(check: Pick<CheckStatus, "more" | "plan" | "planName" | "networkName">): string {
  return `${check.more.toLocaleString()} more ${check.more === 1 ? "finding" : "findings"} of ${check.planName || check.plan} for ${check.networkName} ${check.more === 1 ? "is" : "are"} not listed. NerdPoll keeps the first 500 of each check.`;
}
