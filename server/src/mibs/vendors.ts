/**
 * Vendor identification from SNMP system data.
 *
 * sysObjectID sits under 1.3.6.1.4.1.<enterprise>, where <enterprise> is the
 * IANA Private Enterprise Number of the vendor. sysDescr names the operating
 * system and version on most platforms. Together they give vendor, platform,
 * and version without any vendor MIB loaded. Imported product MIBs add a
 * model name for the exact sysObjectID (see mibs/store.ts).
 */

export const ENTERPRISES: Record<number, string> = {
  9: "Cisco",
  11: "HPE",
  43: "3Com",
  45: "Nortel",
  171: "D-Link",
  311: "Microsoft",
  318: "APC (Schneider Electric)",
  368: "Axis Communications",
  476: "Vertiv (Liebert)",
  534: "Eaton",
  637: "Nokia",
  674: "Dell",
  1588: "Brocade",
  1718: "Server Technology",
  1916: "Extreme Networks",
  1991: "Brocade (Foundry)",
  2011: "Huawei",
  2021: "Net-SNMP (UCD)",
  2272: "Avaya (Nortel)",
  2356: "LANCOM",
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
  7779: "Infoblox",
  8072: "Net-SNMP",
  8691: "Moxa",
  8741: "SonicWall",
  10002: "Ubiquiti",
  10418: "Vertiv (Avocent)",
  11863: "TP-Link",
  12356: "Fortinet",
  13742: "Raritan",
  14179: "Cisco (Airespace)",
  14823: "Aruba",
  14988: "MikroTik",
  17713: "Cambium Networks",
  19046: "Lenovo",
  24681: "QNAP",
  25053: "Ruckus",
  25461: "Palo Alto Networks",
  25506: "H3C",
  26928: "Aerohive",
  29671: "Cisco Meraki",
  30065: "Arista Networks",
  39165: "Hikvision",
  41112: "Ubiquiti",
};

type PlatformRule = { pattern: RegExp; platform: string; version?: RegExp; role?: string };

/** Ordered: the first match wins. Versions are captured from sysDescr when the pattern is known. */
const PLATFORM_RULES: PlatformRule[] = [
  { pattern: /Cisco IOS[ -]XE|IOS-XE Software|IOSXE/i, platform: "Cisco IOS-XE", version: /Version\s+([\w.()-]+)/i },
  { pattern: /Cisco IOS XR|IOS-XR/i, platform: "Cisco IOS-XR", version: /Version\s+([\w.()-]+)/i, role: "router" },
  { pattern: /NX-OS|Cisco Nexus/i, platform: "Cisco NX-OS", version: /Version\s+([\w.()-]+)/i, role: "switch" },
  { pattern: /Adaptive Security Appliance|Cisco ASA/i, platform: "Cisco ASA", version: /Version\s+([\w.()-]+)/i, role: "firewall" },
  { pattern: /Cisco Controller|AireOS/i, platform: "Cisco AireOS", role: "wireless" },
  { pattern: /Cisco IOS Software|Cisco Internetwork Operating System/i, platform: "Cisco IOS", version: /Version\s+([\w.()-]+)/i },
  { pattern: /JUNOS|Juniper Networks/i, platform: "Junos", version: /JUNOS\s+([\w.-]+)/i },
  { pattern: /Arista Networks EOS|\bEOS\b version/i, platform: "Arista EOS", version: /EOS version\s+([\w.-]+)/i, role: "switch" },
  { pattern: /FortiGate|FortiOS/i, platform: "FortiOS", version: /v?(\d+\.\d+\.\d+)/, role: "firewall" },
  { pattern: /Palo Alto Networks|PAN-OS/i, platform: "PAN-OS", version: /(\d+\.\d+\.\d+)/, role: "firewall" },
  { pattern: /RouterOS/i, platform: "MikroTik RouterOS", version: /RouterOS\s+([\w.]+)/i, role: "router" },
  { pattern: /ArubaOS-CX|AOS-CX/i, platform: "ArubaOS-CX", version: /([A-Z]{2}\.\d+\.\d+\.\d+)/, role: "switch" },
  { pattern: /ArubaOS|Aruba/i, platform: "ArubaOS", role: "wireless" },
  { pattern: /ProCurve|HPE? .*Switch/i, platform: "HPE ProCurve", version: /revision\s+([\w.]+)/i, role: "switch" },
  { pattern: /Huawei Versatile Routing Platform|VRP/i, platform: "Huawei VRP", version: /Version\s+([\w.()]+)/i },
  { pattern: /ExtremeXOS/i, platform: "ExtremeXOS", version: /version\s+([\w.-]+)/i, role: "switch" },
  { pattern: /SonicOS/i, platform: "SonicOS", role: "firewall" },
  { pattern: /pfSense/i, platform: "pfSense", role: "firewall" },
  { pattern: /OPNsense/i, platform: "OPNsense", role: "firewall" },
  { pattern: /VMware ESXi/i, platform: "VMware ESXi", version: /ESXi\s+([\d.]+)/i, role: "server" },
  { pattern: /Windows/i, platform: "Windows", role: "server" },
  { pattern: /FreeBSD/i, platform: "FreeBSD", version: /FreeBSD\s+\S+\s+([\w.-]+)/i, role: "server" },
  // UPS and PDU management cards: role power, so they are not taken for routers from sysServices.
  { pattern: /APC Web\/SNMP Management Card|APC Embedded PowerNet|PowerNet SNMP Agent/i, platform: "APC NMC", version: /\bPF:v([\w.]+)/, role: "power" },
  { pattern: /Eaton .*(?:UPS|ePDU|Network Card|Network Management Card)|Powerware/i, platform: "Eaton", role: "power" },
  { pattern: /Liebert|Vertiv .*(?:UPS|PDU)|Geist .*PDU/i, platform: "Vertiv", role: "power" },
  { pattern: /CyberPower|Cyber Power Systems/i, platform: "CyberPower", role: "power" },
  { pattern: /Raritan .*PX|Raritan PDU/i, platform: "Raritan PX", role: "power" },
  { pattern: /Sentry (?:Switched|Smart|PRO)|Server Technology/i, platform: "ServerTech Sentry", role: "power" },
  { pattern: /^Linux\b/i, platform: "Linux", version: /^Linux\s+\S+\s+([\w.-]+)/i, role: "server" },
];

export type Identity = {
  vendor: string;
  platform: string;
  osVersion: string;
  role: string;
  enterprise: number | null;
};

export function enterpriseOf(sysObjectId: string): number | null {
  const match = /^\.?1\.3\.6\.1\.4\.1\.(\d+)(?:\.|$)/.exec(sysObjectId.trim());
  return match ? Number(match[1]) : null;
}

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

export function identify(sysObjectId: string, sysDescr: string, sysServices?: number | null): Identity {
  const enterprise = enterpriseOf(sysObjectId);
  const vendor = enterprise !== null ? (ENTERPRISES[enterprise] ?? `Enterprise ${enterprise}`) : "";
  const descr = sysDescr.replace(/\s+/g, " ").trim();
  let platform = "";
  let osVersion = "";
  let role = "";
  for (const rule of PLATFORM_RULES) {
    if (!rule.pattern.test(descr)) continue;
    platform = rule.platform;
    osVersion = rule.version?.exec(descr)?.[1]?.replace(/,$/, "") ?? "";
    role = rule.role ?? "";
    break;
  }
  if (!role && sysServices !== null && sysServices !== undefined) {
    // sysServices bit 2 (value 4) is the internet layer, bit 1 (value 2) is datalink.
    if (sysServices & 4) role = "router";
    else if (sysServices & 2) role = "switch";
  }
  return { vendor: vendor || (platform ? platform.split(" ")[0]! : ""), platform, osVersion, role, enterprise };
}
