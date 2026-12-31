import type { DeviceMessageStatus, ScanRun } from "./types";

/** SNMP traps and syslog as a reason to read a device again (#309), in words. */
const NAME = { trap: "SNMP traps", syslog: "syslog" } as const;

/** A listener's port, or why there is none. */
export function messageState(listener: DeviceMessageStatus["listeners"]["trap"]): string {
  if (listener.state === "open") return `UDP ${listener.port}`;
  return listener.state === "failed" ? `UDP ${listener.port} did not open` : "Off";
}

/** What keeps NerdPoll from listening, or nothing. */
export function messageProblem(status: DeviceMessageStatus): string {
  return (["trap", "syslog"] as const)
    .filter((id) => status.listeners[id].state === "failed")
    .map((id) => {
      const { port, error } = status.listeners[id];
      const why = error.includes("EACCES")
        ? "NerdPoll may not open a port below 1024. Choose a higher one, and send port " + (id === "trap" ? "162" : "514") + " on to it."
        : error.includes("EADDRINUSE")
          ? "Another program has it. Choose another port, or stop that program."
          : error;
      return `NerdPoll cannot listen for ${NAME[id]} on UDP port ${port}: ${why} It tries again every 30 seconds.`;
    })
    .join(" ");
}

/** Who or what started a scan, for a table. */
export function startedBy(run: Pick<ScanRun, "trigger" | "requestedBy">): string {
  if (run.trigger === "schedule") return "Schedule";
  return run.trigger === "message" ? `Device message: ${run.requestedBy}` : run.requestedBy;
}
