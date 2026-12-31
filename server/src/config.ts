import { hostname } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** server/src or server/dist -> repository root. */
export const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));

export type AppConfig = {
  host: string;
  port: number;
  dataDir: string;
  /** Hex or base64 32-byte key. When unset, `<data>/secret.key` is used, created on first start. */
  secretKey: string | undefined;
  /** First-start password for the built-in admin. When unset, a random one is written to a file. */
  initialAdminPassword: string | undefined;
  /** Mark the session cookie Secure. "auto" sets it when the request arrived over HTTPS. */
  cookieSecure: "auto" | "always" | "never";
  /** Express trust proxy setting, so req.ip and req.secure follow X-Forwarded-*. */
  trustProxy: boolean | number | string;
  /** "off" keeps the port on plain HTTP whatever the app is set to (#218), as a way back in. */
  https: "auto" | "off";
  sessionIdleMinutes: number;
  sessionMaxHours: number;
  /** Start the scan scheduler. Tests turn it off. */
  scheduler: boolean;
  /** Where a master listens for its other nodes (#162). Opened only on a master. */
  clusterPort: number;
  /** The address the cluster listener binds to; every address of the host when unset. */
  clusterHost: string | undefined;
  /** The address the ports for SNMP traps and syslog bind to (#309); every address of the host when unset. */
  messagesHost: string | undefined;
  /** Where the other nodes reach this one, for an HA master that joins by itself (#165). */
  clusterAddress: string | undefined;
  /** A join token, for a node that joins a cluster on its first start without a browser. */
  joinToken: string | undefined;
  /** A folder with what the polling agent runs on (#205), when it is not in this installation. */
  agentRuntime: string | undefined;
  /** This node's name when it joins or starts a cluster; the host's name when unset. */
  nodeName: string;
  clientDist: string;
  version: string;
  /** The release's code name, such as "Lookout"; empty when it has none. */
  codename: string;
  commit: string;
  install: "docker" | "node";
  /** systemd started this process. It decides only what the interface shows first about a restart (#226). */
  service: boolean;
};

function intFrom(value: string | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new Error(`Configuration value ${value} must be a whole number from ${min} to ${max}.`);
  }
  return parsed;
}

function trustProxyFrom(value: string | undefined): boolean | number | string {
  if (value === undefined || value.trim() === "" || value === "false") return false;
  if (value === "true") return true;
  if (/^\d+$/.test(value)) return Number.parseInt(value, 10);
  return value;
}

function cookieSecureFrom(value: string | undefined): AppConfig["cookieSecure"] {
  if (value === "true" || value === "always") return "always";
  if (value === "false" || value === "never") return "never";
  return "auto";
}

/** HTTPS is turned on in the app, with a certificate. A value that asks for it here would look like it did something. */
function httpsFrom(value: string | undefined): AppConfig["https"] {
  const given = value?.trim().toLowerCase() ?? "";
  if (given === "off") return "off";
  if (given === "" || given === "auto") return "auto";
  throw new Error("NERDPOLL_HTTPS is off or auto. Turn HTTPS on in the app, under Settings & outputs.");
}

function blankToUndefined(value: string | undefined): string | undefined {
  return value === undefined || value.trim() === "" ? undefined : value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, version = "0.0.0", codename = ""): AppConfig {
  const rawData = blankToUndefined(env.NERDPOLL_DATA_DIR) ?? join(REPO_ROOT, "data");
  return {
    host: blankToUndefined(env.HOST) ?? "127.0.0.1",
    port: intFrom(env.PORT, 8790, 1, 65535),
    dataDir: isAbsolute(rawData) ? rawData : resolve(process.cwd(), rawData),
    secretKey: blankToUndefined(env.NERDPOLL_SECRET_KEY),
    initialAdminPassword: blankToUndefined(env.NERDPOLL_ADMIN_PASSWORD),
    cookieSecure: cookieSecureFrom(env.NERDPOLL_COOKIE_SECURE),
    trustProxy: trustProxyFrom(env.NERDPOLL_TRUST_PROXY),
    https: httpsFrom(env.NERDPOLL_HTTPS),
    sessionIdleMinutes: intFrom(env.NERDPOLL_SESSION_IDLE_MINUTES, 30, 5, 1440),
    sessionMaxHours: intFrom(env.NERDPOLL_SESSION_MAX_HOURS, 12, 1, 720),
    scheduler: env.NERDPOLL_SCHEDULER !== "off",
    clusterPort: intFrom(env.NERDPOLL_CLUSTER_PORT, 8791, 1, 65535),
    clusterHost: blankToUndefined(env.NERDPOLL_CLUSTER_HOST),
    messagesHost: blankToUndefined(env.NERDPOLL_MESSAGES_HOST),
    clusterAddress: blankToUndefined(env.NERDPOLL_CLUSTER_ADDRESS),
    joinToken: blankToUndefined(env.NERDPOLL_JOIN),
    agentRuntime: blankToUndefined(env.NERDPOLL_AGENT_RUNTIME),
    nodeName: (blankToUndefined(env.NERDPOLL_NODE_NAME) ?? hostname()).trim().slice(0, 60) || "node",
    clientDist: join(REPO_ROOT, "client", "dist"),
    version: blankToUndefined(env.NERDPOLL_VERSION) ?? version,
    codename,
    commit: blankToUndefined(env.NERDPOLL_COMMIT) ?? "",
    install: env.NERDPOLL_INSTALL === "docker" ? "docker" : "node",
    // systemd 248 and later name the process they start. INVOCATION_ID alone is also in every terminal of a desktop under systemd.
    service: env.SYSTEMD_EXEC_PID !== undefined && [process.pid, process.ppid].map(String).includes(env.SYSTEMD_EXEC_PID),
  };
}
