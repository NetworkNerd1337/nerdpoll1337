import { modelNamed } from "./models.js";
import { capture, enterpriseOf, isGenericAgent, PLATFORM_RULES, ruleFor } from "./platforms.js";

/**
 * Vendor identification from SNMP system data.
 *
 * sysObjectID sits under 1.3.6.1.4.1.<enterprise>, where <enterprise> is the
 * IANA Private Enterprise Number of the vendor. sysDescr names the operating
 * system and version on most platforms. Together they give vendor, platform,
 * and version without any vendor MIB loaded (platforms.ts has the rules, and
 * discovery/vendorFacts.ts reads more from the vendor's own MIB). models.ts
 * and imported product MIBs name the model by the exact sysObjectID (see
 * mibs/store.ts).
 */

export const ENTERPRISES: Record<number, string> = {
  9: "Cisco",
  11: "HPE",
  43: "3Com",
  45: "Nortel",
  171: "D-Link",
  207: "Allied Telesis",
  311: "Microsoft",
  318: "APC (Schneider Electric)",
  368: "Axis Communications",
  476: "Vertiv (Liebert)",
  534: "Eaton",
  637: "Nokia",
  674: "Dell",
  890: "Zyxel",
  1588: "Brocade",
  1718: "Server Technology",
  1916: "Extreme Networks",
  1991: "Brocade (Foundry)",
  2011: "Huawei",
  2021: "Net-SNMP (UCD)",
  2272: "Avaya (Nortel)",
  2356: "LANCOM",
  2604: "Sophos",
  2620: "Check Point",
  2636: "Juniper Networks",
  3097: "WatchGuard",
  3224: "Juniper (NetScreen)",
  3375: "F5",
  3808: "CyberPower",
  3902: "ZTE",
  3955: "Linksys",
  4413: "Broadcom",
  4526: "NETGEAR",
  4881: "Ruijie",
  5624: "Extreme (Enterasys)",
  5951: "Citrix",
  6027: "Dell (Force10)",
  6141: "Ciena",
  6486: "Alcatel-Lucent Enterprise",
  6527: "Nokia (SR OS)",
  6574: "Synology",
  6876: "VMware",
  6889: "Avaya",
  7367: "DrayTek",
  7779: "Infoblox",
  8072: "Net-SNMP",
  8691: "Moxa",
  8741: "SonicWall",
  10002: "Ubiquiti",
  10418: "Vertiv (Avocent)",
  10876: "Supermicro",
  11863: "TP-Link",
  12276: "F5",
  12356: "Fortinet",
  13742: "Raritan",
  14125: "EnGenius",
  14179: "Cisco (Airespace)",
  14823: "Aruba",
  14988: "MikroTik",
  16972: "TP-Link",
  17713: "Cambium Networks",
  19046: "Lenovo",
  20992: "Cradlepoint",
  21317: "ATEN",
  23695: "Peplink",
  24681: "QNAP",
  25053: "Ruckus",
  25461: "Palo Alto Networks",
  25506: "H3C",
  26928: "Aerohive",
  27662: "Peplink",
  29671: "Cisco Meraki",
  30065: "Arista Networks",
  33049: "NVIDIA (Mellanox)",
  39165: "Hikvision",
  40310: "NVIDIA (Cumulus)",
  41112: "Ubiquiti",
  42397: "Grandstream",
  44194: "EnGenius",
  47196: "HPE",
};

export type Identity = {
  vendor: string;
  platform: string;
  osVersion: string;
  role: string;
  enterprise: number | null;
  /** The model sysDescr names, for a device that gives it nowhere else. */
  model?: string;
};

/** Map LLDP or CDP capability text to a role. */
export function roleFromCapabilities(capabilities: string): string {
  const caps = capabilities.toLowerCase();
  if (/router|\br\b/.test(caps)) return "router";
  if (/wlan|access point|\bw\b/.test(caps)) return "wireless";
  if (/phone|telephone|\bt\b/.test(caps)) return "phone";
  if (/switch|bridge|\bb\b|\bs\b/.test(caps)) return "switch";
  if (/station|host|\bh\b/.test(caps)) return "host";
  return "";
}

/** Cisco's switches by their models' names: Catalyst but for its 8000 routers and its wireless (5700, 9100, 9800), Catalyst 1000 to 1300, IE, and Business. */
const CISCO_SWITCH = /^(?:Catalyst (?!8\d{3}|57|9[18]\d\d)|WS-?C(?!6\d+-?(?:SVC|FWM))|C9[2-6]\d\d|C1[023]00-|C29\d\d|C3[568]\d\d|C4[59]\d\d|C6[58]\d\d|IE-?\d|CBS\d)/i;

/** The role of a model NerdPoll knows by sysObjectID, for a platform that runs on routers, switches, and firewalls alike; "" when the model does not say. */
export function roleOfModel(sysObjectId: string): string {
  const model = modelNamed(sysObjectId);
  const enterprise = enterpriseOf(sysObjectId);
  if (enterprise === 9 && CISCO_SWITCH.test(model)) return "switch";
  if (enterprise === 2636 && /^(?:EX|QFX)\d/i.test(model)) return "switch";
  if (enterprise === 2636 && /^SRX\d/i.test(model)) return "firewall";
  return "";
}

export function identify(sysObjectId: string, sysDescr: string, sysServices?: number | null): Identity {
  const enterprise = enterpriseOf(sysObjectId);
  const descr = sysDescr.replace(/\s+/g, " ").trim();
  const rule = ruleFor(sysObjectId, descr);
  const platform = rule?.platform ?? "";
  const osVersion = capture(rule?.version, descr).replace(/,$/, "");
  const model = capture(rule?.model, descr).slice(0, 100);
  let vendor = enterprise !== null ? (ENTERPRISES[enterprise] ?? `Enterprise ${enterprise}`) : "";
  // The agent's number is its software's, not the maker's, or one NerdPoll does not know.
  if (rule?.vendor && (isGenericAgent(sysObjectId) || !ENTERPRISES[enterprise ?? 0])) vendor = rule.vendor;
  let role = rule?.role ?? "";
  if (!role && sysServices !== null && sysServices !== undefined) {
    // sysServices bit 2 (value 4) is the internet layer, bit 1 (value 2) is datalink.
    // IOS and Junos say that a switch routes, whether it does or not: a model NerdPoll knows says what it is (#348).
    if (sysServices & 4) role = roleOfModel(sysObjectId) || "router";
    else if (sysServices & 2) role = "switch";
  }
  return { vendor: vendor || (platform ? platform.split(" ")[0]! : ""), platform, osVersion, role, enterprise, ...(model ? { model } : {}) };
}

/**
 * The role to store for a device NerdPoll knows. A stored role stays, because
 * an administrator may have set it. The exception (#282): this scan identifies
 * the device as something else than before, and the stored role is the one the
 * former identification gave. Then that role was as wrong as the platform.
 * Once the new platform is stored, a role is never changed this way again.
 */
export function roleToStore(stored: { platform: string; role: string }, identity: Pick<Identity, "platform" | "role">): string {
  if (!stored.role) return identity.role;
  if (!identity.role || !identity.platform || stored.platform === identity.platform) return stored.role;
  const former = new Set(PLATFORM_RULES.filter((rule) => rule.platform === stored.platform && rule.role).map((rule) => rule.role!));
  // Without a role from its platform, a device had one from sysServices. A platform that does not give this one either
  // knows no better: Cisco IOS that turns out to be IOS-XE keeps the role it has (#291).
  if (former.size === 0 && !PLATFORM_RULES.some((rule) => rule.platform === identity.platform && rule.role === identity.role)) return stored.role;
  const given = former.size > 0 ? former : new Set(["router", "switch"]);
  return given.has(stored.role) ? identity.role : stored.role;
}
