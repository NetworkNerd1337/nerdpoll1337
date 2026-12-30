import type { Dashboard } from "./types";

// The lines of the dashboard's Needs attention card (#258): what each says, and the list with the same count it opens.

type Attention = Dashboard["attention"];
type Line = { tone: "bad" | "warn" | "info"; text: (count: number, attention: Attention) => string; to: (attention: Attention) => string };

const say = (one: string, many: string) => (count: number) => (count === 1 ? one : many);
const days = (count: number) => `${count} day${count === 1 ? "" : "s"}`;

export const ATTENTION: Record<Attention["lines"][number]["id"], Line> = {
  findings: { tone: "bad", text: say("critical or high crypto finding", "critical and high crypto findings"), to: () => "/crypto?tab=findings&severity=critical,high" },
  certificates: {
    tone: "bad",
    text: (count, { expiringDays }) => `${count === 1 ? "certificate" : "certificates"} expired, or within ${days(expiringDays)} of it`,
    to: ({ expiringDays }) => `/crypto?tab=certificates&expires=due${expiringDays}`,
  },
  hostKeys: { tone: "bad", text: say("device presented another SSH host key", "devices presented another SSH host key"), to: () => "/devices?status=hostkey" },
  plans: { tone: "warn", text: say("difference from the cabling and IP plans", "differences from the cabling and IP plans"), to: () => "/checks" },
  configRules: { tone: "warn", text: say("time a device breaks a configuration rule", "times devices break a configuration rule"), to: () => "/configurations?tab=rules" },
  stale: { tone: "warn", text: say("stale device", "stale devices"), to: () => "/devices?status=stale" },
  scans: { tone: "bad", text: say("network whose last scan failed", "networks whose last scan failed"), to: () => "/scans?status=lastfailed" },
  outputs: { tone: "bad", text: say("output that failed last time", "outputs that failed last time"), to: () => "/settings" },
  names: { tone: "info", text: say("suggested name waiting for a decision", "suggested names waiting for a decision"), to: () => "/devices?tab=hosts&status=suggested" },
};

const UNCHECKED: Record<Attention["notChecked"][number], string> = { discovery: "devices", crypto: "crypto", plans: "plans" };

export function notCheckedText(parts: Attention["notChecked"]): string {
  return `Not checked: ${parts.map((part) => UNCHECKED[part]).join(", ")}`;
}
