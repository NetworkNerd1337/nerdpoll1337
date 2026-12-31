/**
 * How a platform is recognized from an SNMP agent's system group. Rules are
 * tried in order and the first match wins: first those that go by the
 * sysObjectID, which the maker sets, then those that go by sysDescr alone,
 * which some devices leave empty or let an administrator write (#282).
 */

export type PlatformRule = {
  /** sysObjectID prefixes. GENERIC stands for an agent that does not name the maker. */
  oid?: readonly string[];
  pattern?: RegExp;
  platform: string;
  /** Each captures its value in group 1; the first that matches counts. */
  version?: RegExp | readonly RegExp[];
  model?: RegExp | readonly RegExp[];
  role?: string;
  /** The maker, where the agent is a generic one or has no enterprise number. */
  vendor?: string;
};

const E = "1.3.6.1.4.1";

/**
 * Agents whose enterprise number is not the device's maker: Net-SNMP (8072,
 * 2021), Broadcom's switch software (4413), a Realtek switch agent (27282), and
 * agents that answer with no enterprise at all.
 */
export const GENERIC = "generic";
const GENERIC_ENTERPRISES = new Set([2021, 4413, 8072, 27282]);

export function enterpriseOf(sysObjectId: string): number | null {
  const match = /^\.?1\.3\.6\.1\.4\.1\.(\d+)(?:\.|$)/.exec(sysObjectId.trim());
  return match ? Number(match[1]) : null;
}

export function isGenericAgent(sysObjectId: string): boolean {
  const enterprise = enterpriseOf(sysObjectId);
  return enterprise === null || GENERIC_ENTERPRISES.has(enterprise);
}

/** Whether a sysObjectID is one of the prefixes or under it. */
export function underAny(sysObjectId: string, prefixes: readonly string[]): boolean {
  const oid = sysObjectId.trim().replace(/^\./, "");
  return prefixes.some((prefix) => (prefix === GENERIC ? isGenericAgent(oid) : oid === prefix || oid.startsWith(`${prefix}.`)));
}

const UBIQUITI = [`${E}.41112`, `${E}.10002`, GENERIC];
const DOTTED = /(\d+(?:\.\d+){2,})/;

const BY_OID: PlatformRule[] = [
  // Cisco Identity Services Engine (#294): its appliances, by CISCO-PRODUCTS-MIB. Some releases leave sysDescr empty, or give Linux's.
  { oid: ["1423", "1424", "1425", "1426", "2139", "2266", "2784", "2785"].map((product) => `${E}.9.1.${product}`), platform: "Cisco ISE", version: /Version:?\s+(\d+(?:\.\d+)+)/i, role: "server" },

  // Fortinet. sysDescr is a text the administrator writes, and often empty.
  { oid: [`${E}.12356.101.1`, `${E}.12356.15`], platform: "FortiOS", version: /Forti\S+\s+v(\d+\.\d+\.\d+)/i, role: "firewall" },
  { oid: [`${E}.12356.106`], platform: "FortiSwitchOS", version: /Forti\S+\s+v(\d+\.\d+\.\d+)/i, role: "switch" },
  { oid: [`${E}.12356.120`], platform: "FortiAP", role: "wireless" },
  { oid: [`${E}.12356.103.3`], platform: "FortiAnalyzer", role: "server" },
  { oid: [`${E}.12356.103`], platform: "FortiManager", role: "server" },

  // Check Point: Gaia's sysDescr is that of its Linux kernel.
  { oid: [`${E}.2620`], platform: "Check Point Gaia", role: "firewall" },

  // Ubiquiti. Its switches answer with Broadcom's, Net-SNMP's, or no enterprise number.
  { oid: UBIQUITI, pattern: /^Ubiquiti UniFi /i, platform: "UniFi", vendor: "Ubiquiti", version: /^Ubiquiti UniFi \S+\s+(\d+(?:\.\d+)+)/i, model: /^Ubiquiti UniFi (\S+)/i, role: "router" },
  { oid: UBIQUITI, pattern: /^USP-\S/, platform: "UniFi", vendor: "Ubiquiti", version: DOTTED, model: /^(USP-\S+)/, role: "power" },
  { oid: UBIQUITI, pattern: /^(?:UAP|U6|U7|E7|UK-Ultra|U-LTE)(?:$|[ -])/, platform: "UniFi", vendor: "Ubiquiti", version: DOTTED, model: /^(\S.*?)\s+v?\d+(?:\.\d+){2}/, role: "wireless" },
  {
    oid: UBIQUITI,
    pattern: /^USW[- ]\S|^US-(?:\d|XG|L2)|^UBNT US|^\w+ USW /,
    platform: "UniFi",
    vendor: "Ubiquiti",
    version: /(\d+(?:\.\d+){3})/,
    model: [/^(USW?-[\w-]+)/, /^UBNT (US[\w-]+)/, /^\w+ (USW [\w -]+?)(?: Managed Switch)?,/],
    role: "switch",
  },
  // A UniFi switch that gives only its kernel: https://community.librenms.org/t/29525
  { oid: [GENERIC], pattern: /^Linux UBNT /, platform: "UniFi", vendor: "Ubiquiti", role: "switch" },
  { oid: UBIQUITI, pattern: /^Edge(?:Switch|Point Switch)\b/, platform: "EdgeSwitch", vendor: "Ubiquiti", version: /,\s*(\d+(?:\.\d+){2,})/, model: /^(Edge[^,]+?)\s*(?:,|$)/, role: "switch" },
  { oid: [`${E}.41112.1.5`], pattern: /EdgeOS|^EdgeRouter/, platform: "EdgeOS", version: /\bv(\d+\.\d+\.\d+)/, model: /^(EdgeRouter\b.*)$/, role: "router" },
  { oid: [`${E}.41112`, `${E}.10002`], pattern: /^Linux\b/, platform: "airOS", role: "wireless" },

  // Aruba and HPE. Aruba-branded ArubaOS-Switch models are the former ProCurve line, not ArubaOS controllers.
  { oid: [`${E}.47196.4.1.1.1`], platform: "ArubaOS-CX", version: /([A-Z]{2}\.\d+\.\d+\.\d+)/, model: /^(?:Aruba|HPE ANW) ([A-Z][A-Z\d]{4,5} .+?)(?: Swch| Switch)? [A-Z]{2}\.\d+\./, role: "switch" },
  {
    oid: [`${E}.11.2.3.7.11`, `${E}.11.2.3.7.8.5`],
    platform: "HPE ProCurve",
    version: [/revision\s+([\w.]+)/i, /InstantOn_\d+_([\d.]+)/, /,\s*(P[A-Z]\.[\d.]+)/, /-\s*(P[A-Z]\.[\d.]+)/],
    model: [/^(?:HPE?|Aruba|ProCurve) (J[A-Z\d]{4,5} [^,(]+?)(?: Switch)?\s*(?:,|\()/i, /\b(J[A-Z]?\d{3,4}[A-Z])\b/],
    role: "switch",
  },
  { oid: [`${E}.14823.1.6`], platform: "Aruba ClearPass", role: "server" },
  { oid: [`${E}.14823.1`], platform: "ArubaOS", version: /Version\s+(\d[\w.-]*)/, model: /MODEL:\s*(?:Aruba)?([^),]+)/, role: "wireless" },

  // NETGEAR, some with the enterprise number inside that of the maker of their agent (89).
  {
    oid: [`${E}.4526.100`, `${E}.89.1.1.1.3.6.1.4.1.4526`],
    platform: "NETGEAR switch",
    vendor: "NETGEAR",
    version: /,\s*(\d+(?:\.\d+){2,})/,
    model: /^(?:NETGEAR )?([A-Z]{1,4}\d{3,4}\S*)\s/,
    role: "switch",
  },
  { oid: [`${E}.11863`], pattern: /JetStream|Omada|Switch/i, platform: "TP-Link switch", role: "switch" },
  { oid: [`${E}.16972`], pattern: /Build \d+ Rel/, platform: "TP-Link router", version: /^(\d+(?:\.\d+)+)/, role: "router" },

  // Meraki: everything there is, is in sysDescr. A Catalyst managed by Meraki gives its Catalyst name.
  { pattern: /^=?Meraki M[XG]\d*|^=?Meraki Z\d/, platform: "Meraki", vendor: "Cisco Meraki", model: /Meraki ((?:MX|MG|Z)\d[\w-]*)/, role: "firewall" },
  { pattern: /^=?(?:Meraki|Cisco Wireless) (?:MR|CW)/, platform: "Meraki", vendor: "Cisco Meraki", model: / ((?:MR|CW)\d[\w-]*)/, role: "wireless" },
  { pattern: /^=?Meraki MS/, platform: "Meraki", vendor: "Cisco Meraki", model: /Meraki (MS\d[\w-]*)/, role: "switch" },
  { oid: [`${E}.29671.2`], pattern: /^C9\d{3}/, platform: "Meraki", model: /^(C9\d{3}\w*)/, role: "switch" },

  // Dell: each line has a system of its own.
  { pattern: /^"?SONiC Software Version:/, platform: "SONiC", version: /SONiC\.(\S+)/, model: /HwSku:\s*(\S+)/, role: "switch" },
  { oid: [`${E}.6027.1`], platform: "Dell OS9", version: /Application Software Version:\s*([\w.()-]+)/, model: /Series:\s*(\S+)/, role: "switch" },
  { oid: [`${E}.674.11000.5000.100`], platform: "Dell OS10", version: /OS Version:\s*(\d+(?:\.\d+)*)/, model: /System Type:\s*([\w-]+)/, role: "switch" },
  { oid: [`${E}.674.10895`], pattern: /ArubaOS/, platform: "ArubaOS", version: /Version\s+(\d[\w.-]*)/, model: /MODEL:\s*(?:Dell )?([^),]+)/, role: "wireless" },
  { oid: [`${E}.674.10895`], pattern: /^Dell (?:EMC )?Networking N\d/, platform: "Dell OS6", version: /,\s*(\d+(?:\.\d+){2,})/, model: /\b(N\d{4}[\w-]*)/, role: "switch" },
  { oid: [`${E}.674.10895`], platform: "Dell PowerConnect", version: /,\s*(\d+(?:\.\d+){2,})/, model: /((?:PowerConnect |\bX|\bR1-)[A-Z]?\d{4}[\w-]*)/i, role: "switch" },

  { oid: [`${E}.3375.2.1`], platform: "F5 BIG-IP", version: /BIG-IP software release (\d+(?:\.\d+)+)/, role: "load balancer" },
  { oid: [`${E}.12276`], platform: "F5OS", version: /Appliance services version (\d+(?:\.\d+)+)/, model: /^F5 (\S+)/, role: "load balancer" },

  // Zyxel (#284). sysDescr is the model. The newest firewalls (uOS) answer with Net-SNMP's agent.
  { oid: [`${E}.890`, GENERIC], pattern: /^(?:USG|ZyWALL|ATP\d|VPN\d)[\w -]*$/, platform: "Zyxel firewall", vendor: "Zyxel", model: /^(.+)$/, role: "firewall" },
  { oid: [`${E}.890`], pattern: /^(?:NWA|WAC|WAX|WBE|NXC)[\w-]*/, platform: "Zyxel wireless", model: /^([\w-]+)/, role: "wireless" },
  { oid: [`${E}.890`], pattern: /^(?:GS|XGS|XS|ES|MES|MGS|GES|XMG)-?\d/, platform: "Zyxel switch", model: /^([\w-]+)/, role: "switch" },

  { oid: [`${E}.7367`, GENERIC], pattern: /^DrayTek\b/, platform: "DrayOS", vendor: "DrayTek", version: /Version:\s*([\w.]+)/, model: /Router Model:\s*([\w -]+?)(?: Series)?,/, role: "router" },

  { oid: [`${E}.44194`], platform: "EnGenius switch", model: /^EnGenius (\S+)/, role: "switch" },
  { oid: [`${E}.14125`], platform: "EnGenius wireless", role: "wireless" },

  { oid: [`${E}.42397`], pattern: /^GWN\d/, platform: "Grandstream switch", model: /^(GWN\w+)/, role: "switch" },
  { oid: [GENERIC], pattern: /^Linux Grandstream\b/, platform: "Grandstream wireless", vendor: "Grandstream", role: "wireless" },
  { oid: [GENERIC], pattern: /^Linux UCM\d/, platform: "Grandstream voice", vendor: "Grandstream", model: /^Linux (UCM\w+)/, role: "server" },
  { oid: [GENERIC], pattern: /^Linux (?:HT\d|GXW\d)/, platform: "Grandstream voice", vendor: "Grandstream", model: /^Linux ((?:HT|GXW)\w+)/, role: "phone" },

  { oid: [`${E}.23695`, `${E}.27662`], platform: "Peplink", model: /^((?:Pepwave|Peplink) .+)$/, role: "router" },

  { oid: [`${E}.2604.5`], platform: "Sophos Firewall", role: "firewall" },
  // Sophos UTM: only its kernel's name, which ends as no other maker's does.
  { oid: [GENERIC], pattern: /^Linux \S+ [\w.-]+-smp64 #/, platform: "Sophos UTM", vendor: "Sophos", role: "firewall" },

  { oid: [`${E}.207.1.13`], platform: "Allied Telesis wireless", version: /version (\S+)/, model: /^(AT-\S+)/, role: "wireless" },
  { oid: [`${E}.207`], pattern: /AW\+|AlliedWare Plus/, platform: "AlliedWare Plus", version: /(?:AW\+ v|Version |\(TM\) )(\d[\w.-]*)/, role: "switch" },
  { oid: [`${E}.207`], platform: "Allied Telesis switch", version: /version (\d[\w.-]*)/, model: /^((?:AT-|CentreCOM )[^\s,]+)/, role: "switch" },

  { oid: [`${E}.20992`], platform: "NetCloud OS", version: /Firmware Version (\d+\.\d+\.\d+)/, model: /^Cradlepoint ([^\s,]+)/i, role: "router" },

  // Supermicro's switches answer with other makers' numbers, or with none.
  { oid: [`${E}.10876`, GENERIC], pattern: /^(?:Supermicro Switch|SuperSwitch|SSE-|SBM-|MBM-)/, platform: "Supermicro switch", vendor: "Supermicro", version: /Firmware revision:\s*([\w.-]+)/, model: /\b((?:SSE|SBM|MBM)-\w[\w-]*)/, role: "switch" },

  // NVIDIA: Onyx (formerly MLNX-OS) and Cumulus Linux.
  { oid: [`${E}.33049`], platform: "NVIDIA Onyx", version: /SWv(?:[A-Z]+_)?(\d+(?:\.\d+)+)/, model: /^Mellanox (\w+),/, role: "switch" },
  { oid: [`${E}.40310`, GENERIC], pattern: /^Cumulus[- ]Linux\b/i, platform: "Cumulus Linux", vendor: "NVIDIA (Cumulus)", version: /^Cumulus[- ]Linux (\d[\d.]*)/i, role: "switch" },
  { oid: [`${E}.40310`, GENERIC], pattern: /^Linux .*\bCumulus\b/, platform: "Cumulus Linux", vendor: "NVIDIA (Cumulus)", version: /\+cl(\d+\.\d+\.\d+)/, role: "switch" },
  { oid: [`${E}.40310`], platform: "Cumulus Linux", role: "switch" },
];

const BY_DESCRIPTION: PlatformRule[] = [
  // The Catalyst 9800 runs IOS-XE and is a wireless controller (#295).
  { pattern: /\bC9800/, platform: "Cisco IOS-XE", version: /Version\s+([\w.()-]+)/i, role: "wireless" },
  // Many IOS-XE releases call themselves "Cisco IOS Software" in sysDescr (#291). Their image, their release's name in
  // brackets, or a version from 16 on tells them from classic IOS, which ends at 15.
  {
    pattern: /Cisco IOS[ -]XE|IOS-XE Software|IOSXE|Cisco IOS Software(?: \[[A-Z][a-z]+\]|.*(?:LINUX_IOSD|\(CAT3K_CAA|Version (?:1[6-9]|[2-9]\d)\.\d))/i,
    platform: "Cisco IOS-XE",
    version: /Version\s+([\w.()-]+)/i,
  },
  { pattern: /Cisco IOS XR|IOS-XR/i, platform: "Cisco IOS-XR", version: /Version\s+([\w.()-]+)/i, role: "router" },
  // MDS before NX-OS, up to release 3 (#294).
  { pattern: /SAN-OS/i, platform: "Cisco SAN-OS", version: /Version\s+([\w.()-]+)/i, role: "switch" },
  { pattern: /NX-OS|Cisco Nexus/i, platform: "Cisco NX-OS", version: /Version\s+([\w.()-]+)/i, role: "switch" },
  // Before the ASA: Firepower Threat Defense names the ASA version in it too (#294).
  { pattern: /(?:Firepower|Secure Firewall) Threat Defense/i, platform: "Cisco FTD", version: /Threat Defense[^,]*,\s*Version\s+(\d+(?:\.\d+)+)/i, role: "firewall" },
  { pattern: /Identity Services Engine/i, platform: "Cisco ISE", version: /Version:?\s+(\d+(?:\.\d+)+)/i, role: "server" },
  { pattern: /Adaptive Security Appliance|Cisco ASA/i, platform: "Cisco ASA", version: /Version\s+([\w.()-]+)/i, role: "firewall" },
  { pattern: /Cisco Controller|AireOS/i, platform: "Cisco AireOS", role: "wireless" },
  { pattern: /Cisco IOS Software|Cisco Internetwork Operating System/i, platform: "Cisco IOS", version: /Version\s+([\w.()-]+)/i },
  { pattern: /JUNOS|Juniper Networks/i, platform: "Junos", version: /JUNOS\s+([\w.-]+)/i },
  { pattern: /Arista Networks EOS|\bEOS\b version/i, platform: "Arista EOS", version: /EOS version\s+([\w.-]+)/i, model: /running on an? Arista Networks (\S+)/i, role: "switch" },
  { pattern: /FortiGate|FortiOS/i, platform: "FortiOS", version: /v?(\d+\.\d+\.\d+)/, role: "firewall" },
  { pattern: /Palo Alto Networks|PAN-OS/i, platform: "PAN-OS", version: /(\d+\.\d+\.\d+)/, role: "firewall" },
  { pattern: /RouterOS/i, platform: "MikroTik RouterOS", version: /RouterOS\s+([\w.]+)/i, role: "router" },
  { pattern: /ArubaOS-CX|AOS-CX/i, platform: "ArubaOS-CX", version: /([A-Z]{2}\.\d+\.\d+\.\d+)/, role: "switch" },
  { pattern: /ProCurve|HPE? .*Switch|^Aruba J\w+ .*revision/i, platform: "HPE ProCurve", version: /revision\s+([\w.]+)/i, role: "switch" },
  { pattern: /ArubaOS|Aruba/i, platform: "ArubaOS", role: "wireless" },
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

export const PLATFORM_RULES: readonly PlatformRule[] = [...BY_OID, ...BY_DESCRIPTION];

/** The first rule an agent's system group matches. */
export function ruleFor(sysObjectId: string, descr: string): PlatformRule | undefined {
  return PLATFORM_RULES.find((rule) => (!rule.oid || underAny(sysObjectId, rule.oid)) && (!rule.pattern || rule.pattern.test(descr)));
}

/** Group 1 of the first expression that matches, or empty. */
export function capture(expressions: RegExp | readonly RegExp[] | undefined, text: string): string {
  for (const expression of expressions === undefined ? [] : expressions instanceof RegExp ? [expressions] : expressions) {
    const found = expression.exec(text)?.[1]?.trim();
    if (found) return found;
  }
  return "";
}
