/** "3 min ago", "in 2 h", or a date for anything older than a week. */
export function relativeTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "—";
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "—";
  const seconds = Math.round((then - now) / 1000);
  const abs = Math.abs(seconds);
  const future = seconds > 0;
  const say = (value: number, unit: string) => (future ? `in ${value} ${unit}` : `${value} ${unit} ago`);
  if (abs < 45) return future ? "in a moment" : "just now";
  if (abs < 3600) return say(Math.round(abs / 60), "min");
  if (abs < 86400) return say(Math.round(abs / 3600), "h");
  if (abs < 7 * 86400) return say(Math.round(abs / 86400), abs < 1.5 * 86400 ? "day" : "days");
  return new Date(then).toLocaleDateString();
}

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const value = new Date(iso);
  return Number.isNaN(value.getTime()) ? "—" : value.toLocaleString();
}

export function duration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "—";
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

export function speed(mbps: number | null | undefined): string {
  if (!mbps) return "—";
  if (mbps >= 1000) return `${+(mbps / 1000).toFixed(1)} Gb/s`;
  return `${mbps} Mb/s`;
}

/** Minutes as "every 6 h", "every day", "every 30 min". */
export function every(minutes: number): string {
  if (minutes % 1440 === 0) return minutes === 1440 ? "every day" : `every ${minutes / 1440} days`;
  if (minutes % 60 === 0) return minutes === 60 ? "every hour" : `every ${minutes / 60} h`;
  return `every ${minutes} min`;
}

export function initials(first: string, last: string, username: string): string {
  const text = `${first.trim()[0] ?? ""}${last.trim()[0] ?? ""}`;
  return (text || username.slice(0, 2)).toUpperCase();
}

export const KIND_LABEL: Record<string, string> = { snmp_v2c: "SNMP v2c", snmp_v3: "SNMP v3", ssh: "SSH", aws: "AWS", azure: "Azure", gcp: "GCP" };
