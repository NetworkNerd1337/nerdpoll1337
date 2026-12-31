// SSH output for the depth SNMP already has (#301 to #303), for sshDepth.test.ts and the lab: devices that answer only
// SSH. Synthetic: laid out like each platform's documented output, with documentation addresses, example.com names,
// and placeholder serial numbers.
//
//   sd-cat1 (.80)   Catalyst switch: hosts on Gi1/0/5 and Gi1/0/6, an uplink with a CDP neighbor, a trunk,
//                   a BGP session in the VRF CUST-A, and IPsec tunnels, one to sd-fg1
//   sd-wlc1 (.81)   Catalyst 9800 with two access points, one that left
//   sd-ar1 (.82)    Arista switches in the MLAG domain rack1; sd-ar1 is the primary
//   sd-ar2 (.83)
//   sd-hc1 (.84)    Comware switch: VLANs, a VPN instance, an aggregate, a host
//   sd-fg1 (.85)    FortiGate: a VLAN interface in VRF 10, an aggregate, an LLDP neighbor, and an IPsec tunnel to sd-cat1
//   sd-mt1 (.86)    MikroTik router with a bridge that filters by VLAN, a VRF, a bond, a host, and BGP as RouterOS 6 lists it

import { FORTI_IPSEC, IOS_IKEV2, IOS_IPSEC, IOS_ISAKMP } from "./ipsecLab.js";

/** FortiOS's LLDP neighbors, one line for each field. */
export const FORTI_LLDP = [
  "lldprx.neighbor.1.id: 1",
  "lldprx.neighbor.1.port.txt: port3",
  "lldprx.neighbor.1.chassis.type: 4",
  "lldprx.neighbor.1.chassis.data: 02:00:5e:00:85:01",
  "lldprx.neighbor.1.port.id.type: 5",
  "lldprx.neighbor.1.port.id.data: Ethernet1/7",
  "lldprx.neighbor.1.port.desc.data: to sd-fg1",
  "lldprx.neighbor.1.system.name.data: sd-core9.example.com",
  "lldprx.neighbor.1.system.desc.data: Example Networks Switch",
  "Version 9.1",
  "lldprx.neighbor.1.system.caps.enabled.txt: Bridge, Router",
  "lldprx.neighbor.1.address.1.addr: 198.51.100.85",
].join("\n");

/** RouterOS 6's BGP peers: one that is up, and one that is turned off. */
export const ROUTEROS6_BGP = [
  "Flags: X - disabled, E - established ",
  " 0 E name=\"isp\" instance=default remote-address=192.0.2.226 remote-as=64996 tcp-md5-key=\"\" nexthop-choice=default multihop=no route-reflect=no hold-time=3m ttl=255 in-filter=\"\" out-filter=\"\" address-families=ip update-source=cust-a default-originate=never remove-private-as=no as-override=no passive=no use-bfd=no remote-id=198.51.100.226 local-address=192.0.2.225 uptime=3w2d prefix-count=12 updates-sent=9 updates-received=31 withdrawn-sent=0 withdrawn-received=2 remote-hold-time=3m used-hold-time=3m used-keepalive-time=1m refresh-capability=yes as4-capability=yes state=established ",
  "",
  " 1 X name=\"old\" instance=default remote-address=192.0.2.230 remote-as=64995 state=idle ",
].join("\n");

type Device = { hostKey: string; refusal: string; outputs: Record<string, string> };

export const IOS_REFUSAL = "              ^\n% Invalid input detected at '^' marker.\n";

export const IOS_MACS = [
  "          Mac Address Table",
  "-------------------------------------------",
  "",
  "Vlan    Mac Address       Type        Ports",
  "----    -----------       --------    -----",
  " All    0100.0ccc.cccc    STATIC      CPU",
  "  10    0200.5e00.8050    DYNAMIC     Gi1/0/5",
  "  10    0200.5e00.8051    DYNAMIC     Gi1/0/6",
  "  10    0200.5e00.8061    DYNAMIC     Gi1/0/1",
  "  20    0200.5e00.8062    DYNAMIC     Gi1/0/2",
  "  10    0200.5e00.8001    STATIC      Vl10 ",
  "Total Mac Addresses for this criterion: 6",
].join("\n");

export const NXOS_MACS = [
  "Legend: ",
  "        * - primary entry, G - Gateway MAC, (R) - Routed MAC, O - Overlay MAC",
  "   VLAN     MAC Address      Type      age     Secure NTFY Ports",
  "---------+-----------------+--------+---------+------+----+------------------",
  "*   10     0200.5e00.8150   dynamic  0         F      F    Eth1/5",
  "+   20     0200.5e00.8151   dynamic  ~~~       F      F    Po20",
  "G    -     0200.5e00.8101   static   -         F      F    sup-eth1(R)",
].join("\n");

export const EOS_MACS = [
  "          Mac Address Table",
  "------------------------------------------------------------------",
  "",
  "Vlan    Mac Address       Type        Ports      Moves   Last Move",
  "----    -----------       ----        -----      -----   ---------",
  "  10    0200.5e00.8250    DYNAMIC     Et5        1       0:01:02 ago",
  "  10    0200.5e00.8251    DYNAMIC     Vx1        1       0:01:02 ago",
  "  10    0200.5e00.8201    STATIC      Cpu",
  "Total Mac Addresses for this criterion: 3",
  "",
  "          Multicast Mac Address Table",
  "------------------------------------------------------------------",
  "",
  "Vlan    Mac Address       Type        Ports",
  "----    -----------       ----        -----",
  "Total Mac Addresses for this criterion: 0",
].join("\n");

export const JUNOS_MACS = [
  "MAC flags (S - static MAC, D - dynamic MAC, L - locally learned, P - Persistent static",
  "           SE - statistics enabled, NM - non configured MAC, R - remote PE MAC, O - ovsdb MAC)",
  "",
  "Ethernet switching table : 2 entries, 2 learned",
  "Routing instance : default-switch",
  "   Vlan                MAC                 MAC      Age    Logical                NH        RTR",
  "   name                address             flags           interface              Index     ID",
  "   USERS               02:00:5e:00:83:50   D             -   ge-0/0/5.0             0         0",
  "   USERS               02:00:5e:00:83:51   S             -   ge-0/0/6.0             0         0",
].join("\n");

export const JUNOS_OLD_MACS = [
  "Ethernet-switching table: 3 entries, 1 learned",
  "  VLAN              MAC address       Type         Age Interfaces",
  "  USERS             *                 Flood          - All-members",
  "  USERS             02:00:5e:00:83:52 Learn          0 ge-0/0/7.0",
  "  USERS             02:00:5e:00:83:01 Static         - Router",
].join("\n");

export const VRP_MACS = [
  "-------------------------------------------------------------------------------",
  "MAC Address    VLAN/VSI/BD                       Learned-From        Type      ",
  "-------------------------------------------------------------------------------",
  "0200-5e00-8450 10/-/-                            GE0/0/5             dynamic   ",
  "0200-5e00-8451 -/bridge1/-                       Eth-Trunk1          dynamic   ",
  "0200-5e00-8452 10/-/-                            GE0/0/6             static    ",
  "-------------------------------------------------------------------------------",
  "Total items displayed = 3 ",
].join("\n");

export const VRP_ND = [
  "-----------------------------------------------------------------------------",
  "IPv6 Address : 2001:DB8:84::50",
  "Link-layer   : 0200-5e00-8450                    State : REACH ",
  "Interface    : GE0/0/5                           Age   : 0",
  "VLAN         : -                                 CEVLAN: -",
  "VPN name     :                                   Is Router: FALSE",
  "",
  "IPv6 Address : FE80::1",
  "Link-layer   : 0200-5e00-8453                    State : STALE",
  "Interface    : GE0/0/6                           Age   : 4",
].join("\n");

export const NXOS_ND = [
  "Flags: # - Adjacencies Throttled for Glean",
  "IPv6 Adjacency Table for all VRFs",
  "Total number of entries: 2",
  "Address         Age       MAC Address     Pref Source     Interface",
  "2001:db8:81:0:200:5eff:fe00:8150",
  "                00:01:02  0200.5e00.8150  50   icmpv6     Vlan10",
  "fe80::1         00:01:02  0200.5e00.8152  50   icmpv6     Vlan10",
].join("\n");

export const COMWARE_ND = [
  "Type: S-Static    D-Dynamic    O-Openflow     R-Rule    IS-Invalid static",
  "IPv6 address                             MAC address    VLAN/VSI   Interface   State T Aging",
  "2001:DB8:84::50                          0200-5e00-8450 10         GE1/0/5     REACH D 10",
].join("\n");

export const AP_SUMMARY = [
  "Number of APs: 2",
  "",
  "CC = Country Code",
  "RD = Regulatory Domain",
  "",
  "AP Name                          Slots AP Model             Ethernet MAC   Radio MAC      Location                         Country    IP Address                                State",
  "-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------",
  "sd-ap-hall                       2     C9120AXI-B           0200.5e00.8171 0200.5e00.8180 First floor                      US         203.0.113.88                              Registered    ",
  "sd ap roof                       3     C9124AXI-B           0200.5e00.8172 0200.5e00.8190 default location                 US         2001:db8:81::172                          Not Registered",
].join("\n");

export const COMWARE_BRIEF = [
  "Brief information on interfaces in route mode:",
  "Link: ADM - administratively down; Stby - standby",
  "Protocol: (s) - spoofing",
  "Interface            Link Protocol Primary IP         Description",
  "Loop0                UP   UP(s)    198.51.100.84      ",
  "NULL0                UP   UP(s)    --                 ",
  "Vlan10               UP   UP       203.0.113.84       users",
  "Vlan30               UP   UP       192.0.2.217        customer A",
  "",
  "Brief information on interfaces in bridge mode:",
  "Link: ADM - administratively down; Stby - standby",
  "Speed: (a) - auto",
  "Duplex: (a)/A - auto; H - half; F - full",
  "Type: A - access; T - trunk; H - hybrid",
  "Interface            Link Speed   Duplex Type PVID Description",
  "BAGG1                UP   20G(a)  F(a)   T    1    to core",
  "GE1/0/5              UP   1G(a)   F(a)   A    10   desk 5",
  "GE1/0/6              ADM  auto    A      A    20   ",
  "GE1/0/7              UP   1G(a)   F(a)   H    10   phone",
  "GE1/0/8              UP   1G(a)   F(a)   T    1    ",
  "XGE1/0/49            UP   10G(a)  F(a)   T    1    ",
  "XGE1/0/50            DOWN auto    A      T    1    ",
].join("\n");

export const COMWARE_IP_BRIEF = [
  "*down: administratively down",
  "(s): spoofing  (l): loopback",
  "Interface           Physical Protocol IP address/Mask    VPN instance  Description",
  "Loop0               up       up(s)    198.51.100.84/32   --            --",
  "Vlan10              up       up       203.0.113.84/28    --            users",
  "Vlan30              up       up       192.0.2.217/30     CUST-A        customer...",
].join("\n");

export const COMWARE_VLANS = [
  "Brief information about all VLANs:",
  "Supported Minimum VLAN ID: 1",
  "Supported Maximum VLAN ID: 4094",
  "Default VLAN ID: 1",
  "VLAN ID   Name                             Port",
  "1         VLAN 0001                        BAGG1  GE1/0/8  XGE1/0/49",
  "                                           XGE1/0/50",
  "10        USERS                            BAGG1  GE1/0/5  GE1/0/7",
  "20        VOICE                            BAGG1  GE1/0/6  GE1/0/7",
  "30        CUST A                           BAGG1",
].join("\n");

export const COMWARE_TRUNK = [
  "Interface            PVID  VLAN Passing",
  "BAGG1                1     1, 10, 20,",
  "                           30",
  "XGE1/0/49            1     1, 10, 20, 30",
  "XGE1/0/50            1     1, 10, 20, 30",
].join("\n");

export const COMWARE_HYBRID = [
  "Interface            PVID  VLAN Passing",
  "GE1/0/7              10    Tagged:   20",
  "                           Untagged: 10",
].join("\n");

export const COMWARE_AGGREGATION = [
  "Loadsharing Type: Shar -- Loadsharing, NonS -- Non-Loadsharing",
  "Port Status: S -- Selected, U -- Unselected, I -- Individual",
  "Port: A -- Auto port, M -- Management port, R -- Reference port",
  "",
  "Aggregate Interface: Bridge-Aggregation1",
  "Creation Mode: Manual",
  "Aggregation Mode: Dynamic",
  "Loadsharing Type: Shar",
  "System ID: 0x8000, 0200-5e00-8400",
  "Local:",
  "  Port                Status   Priority Index    Oper-Key               Flag",
  "  XGE1/0/49(R)        S        32768    49       1                      {ACDEF}",
  "  XGE1/0/50           U        32768    50       1                      {AC}",
  "Remote:",
  "  Actor               Priority Index    Oper-Key SystemID               Flag",
  "  XGE1/0/49           32768    7        1        0x8000, 0200-5e00-8500 {ACDEF}",
].join("\n");

export const COMWARE_MACS = [
  "MAC Address      VLAN ID    State            Port/Nickname            Aging",
  "0200-5e00-8450   10         Learned          GE1/0/5                  Y",
  "0200-5e00-8460   10         Learned          BAGG1                    Y",
  "0200-5e00-8461   20         Security         GE1/0/6                  N",
].join("\n");

export const FORTI_SETTINGS = [
  "config system interface",
  '    edit "port1"',
  '        set vdom "root"',
  "        set ip 203.0.113.85 255.255.255.240",
  "        set allowaccess ping ssh",
  "        set type physical",
  '        set alias "uplink"',
  "        set snmp-index 1",
  "    next",
  '    edit "wan2"',
  '        set vdom "root"',
  "        set mode pppoe",
  '        set username "lab-user"',
  "        set password ENC PLACEHOLDERnotasecret==",
  "        set type physical",
  "        set status down",
  "    next",
  '    edit "agg1"',
  '        set vdom "root"',
  "        set type aggregate",
  '        set member "port3" "port4"',
  "    next",
  '    edit "red1"',
  '        set vdom "root"',
  "        set type redundant",
  '        set member "port5" "port6"',
  "    next",
  '    edit "cust-a"',
  '        set vdom "root"',
  "        set vrf 10",
  "        set ip 192.0.2.221 255.255.255.252",
  "        config ipv6",
  "            set ip6-address 2001:db8:85::1/64",
  "            config ip6-extra-addr",
  "                edit 2001:db8:85::2/64",
  "                next",
  "            end",
  "        end",
  '        set interface "agg1"',
  "        set vlanid 110",
  "    next",
  '    edit "voice"',
  '        set vdom "root"',
  '        set interface "agg1"',
  "        set vlanid 120",
  "    next",
  "end",
].join("\n");

export const ROUTEROS_INTERFACES = [
  "Flags: D - DYNAMIC; X - DISABLED, R - RUNNING; S - SLAVE",
  " 0 RS name=ether1 default-name=ether1 type=ether mtu=1500 actual-mtu=1500 l2mtu=1514 mac-address=02:00:5E:00:86:01 comment=\"to core\"",
  " 1 RS name=ether2 default-name=ether2 type=ether mtu=1500 actual-mtu=1500 mac-address=02:00:5E:00:86:02",
  " 2 RS name=ether5 default-name=ether5 type=ether mtu=1500 actual-mtu=1500 mac-address=02:00:5E:00:86:05",
  " 3 X  name=ether6 default-name=ether6 type=ether mtu=1500 mac-address=02:00:5E:00:86:06",
  " 4 R  name=bond1 type=bond mtu=1500 actual-mtu=1500 mac-address=02:00:5E:00:86:01",
  " 5 R  name=bridge1 type=bridge mtu=auto actual-mtu=1500 mac-address=02:00:5E:00:86:01",
  " 6 R  name=users type=vlan mtu=1500 actual-mtu=1500 mac-address=02:00:5E:00:86:01",
  " 7 R  name=cust-a type=vlan mtu=1500 actual-mtu=1500 mac-address=02:00:5E:00:86:01",
].join("\n");
export const ROUTEROS_BRIDGES = [
  "Flags: X - disabled, R - running",
  " 0 R name=bridge1 mtu=auto protocol-mode=rstp vlan-filtering=yes pvid=1 frame-types=admit-all",
  " 1 R name=bridge2 mtu=auto protocol-mode=rstp vlan-filtering=no pvid=1",
].join("\n");
export const ROUTEROS_VLAN_TABLE = [
  "Flags: X - DISABLED, D - DYNAMIC",
  " 0   bridge=bridge1 vlan-ids=10 tagged=bridge1,bond1 untagged=\"\" mvrp-forbidden=\"\" current-tagged=bridge1,bond1 current-untagged=ether5",
  " 1   comment=VOICE bridge=bridge1 vlan-ids=20-21 tagged=bond1 untagged=\"\" current-tagged=bond1 current-untagged=\"\"",
  " 2   bridge=bridge1 vlan-ids=30 tagged=bridge1,bond1 untagged=\"\" current-tagged=bridge1,bond1 current-untagged=\"\"",
  " 3 D bridge=bridge1 vlan-ids=1 tagged=\"\" untagged=\"\" current-tagged=\"\" current-untagged=bridge1",
  " 4   bridge=bridge2 vlan-ids=99 tagged=ether7 untagged=\"\" current-tagged=\"\" current-untagged=\"\"",
].join("\n");
export const ROUTEROS_PORTS = [
  "Flags: X - DISABLED, I - INACTIVE; H - HW-OFFLOAD",
  " 0  H interface=bond1 bridge=bridge1 priority=0x80 pvid=1 frame-types=admit-only-vlan-tagged ingress-filtering=yes",
  " 1  H interface=ether5 bridge=bridge1 priority=0x80 pvid=10 frame-types=admit-only-untagged-and-priority-tagged",
  " 2    interface=ether7 bridge=bridge2 priority=0x80 pvid=1 frame-types=admit-all",
].join("\n");
export const ROUTEROS_VLAN_INTERFACES = [
  "Flags: X - DISABLED, R - RUNNING",
  " 0 R name=users mtu=1500 l2mtu=1510 mac-address=02:00:5E:00:86:01 arp=enabled vlan-id=10 interface=bridge1",
  " 1 R name=cust-a mtu=1500 l2mtu=1510 mac-address=02:00:5E:00:86:01 arp=enabled vlan-id=30 interface=bridge1",
].join("\n");
export const ROUTEROS_HOSTS = [
  "Flags: D - DYNAMIC; L - LOCAL",
  " 0 D  mac-address=02:00:5E:00:86:50 vid=10 on-interface=ether5 bridge=bridge1",
  " 1 DL mac-address=02:00:5E:00:86:01 vid=10 on-interface=bridge1 bridge=bridge1",
  " 2 D  mac-address=02:00:5E:00:86:60 vid=10 on-interface=bond1 bridge=bridge1",
].join("\n");

/** `show mlag detail` of one of the pair. */
export const eosMlag = (role: "primary" | "secondary", peer: string) =>
  [
    "MLAG Configuration:",
    "domain-id                          :               rack1",
    "local-interface                    :            Vlan4094",
    `peer-address                       :        ${peer}`,
    "peer-link                          :     Port-Channel999",
    "peer-config                        :          consistent",
    "",
    "MLAG Status:",
    "state                              :              Active",
    "negotiation status                 :           Connected",
    "peer-link status                   :                  Up",
    "local-int status                   :                  Up",
    "system-id                          :   02:00:5e:00:82:82",
    "dual-primary detection             :            Disabled",
    "",
    "MLAG Ports:",
    "Disabled                           :                   0",
    "Active-full                        :                   1",
    "",
    "MLAG Detailed Status:",
    `State                           :             ${role}`,
    `Peer State                      :           ${role === "primary" ? "secondary" : "primary"}`,
    "State changes                   :                   2",
    "Heartbeat interval              :             2000 ms",
  ].join("\n");
export const EOS_MLAG_INTERFACES = [
  "                                                                 local/remote",
  "   mlag       desc                  state       local       remote          status",
  "---------- --------------- ----------------- ----------- ------------ ------------",
  "     20       to server 1    active-full        Po20         Po20           up/up",
].join("\n");

const eos = (name: string, own: string, other: { name: string; ip: string }, role: "primary" | "secondary", peer: string): Record<string, string> => ({
  "show version": `Arista DCS-7050SX3-48YC8\nHardware version: 11.00\nSerial number: LAB0000S0${own.at(-1)}\nHardware MAC address: 0200.5e00.8${own.at(-1)}01\n\nSoftware image version: 4.32.1F`,
  "show hostname": `Hostname: ${name}\nFQDN:     ${name}`,
  "show interfaces": [
    ...["Ethernet5", "Ethernet47", "Ethernet48"].flatMap((port) => [`${port} is up, line protocol is up (connected)`, "  Hardware is Ethernet, address is 0200.5e00.82ff (bia 0200.5e00.82ff)", "  Ethernet MTU 9214 bytes, BW 10000000 kbit"]),
    "Port-Channel20 is up, line protocol is up (connected)",
    "Port-Channel999 is up, line protocol is up (connected)",
    "Vlan4094 is up, line protocol is up (connected)",
    `  Internet address is ${own}/31`,
  ].join("\n"),
  "show lldp neighbors detail": [
    "Interface Ethernet47 detected 1 LLDP neighbors:",
    "",
    "  Neighbor 0200.5e00.82aa/Ethernet47, age 12 seconds",
    "  - Chassis ID type: MAC address (4)",
    "    Chassis ID     : 0200.5e00.82aa",
    "  - Port ID type: Interface name(5)",
    '    Port ID     : "Ethernet47"',
    `  - System Name: "${other.name}"`,
    '  - System Description: "Arista Networks EOS version 4.32.1F running on an Arista Networks DCS-7050SX3-48YC8"',
    "  - Management Address Subtype: IPv4",
    `    Management Address        : ${other.ip}`,
  ].join("\n"),
  "show port-channel": "Port Channel Port-Channel20:\n  Active Ports: Ethernet5\nPort Channel Port-Channel999:\n  Active Ports: Ethernet47 Ethernet48",
  "show mlag detail": eosMlag(role, peer),
  "show mlag interfaces": EOS_MLAG_INTERFACES,
});

export const SSH_DEPTH_TARGETS = "203.0.113.80-86";
export const SSH_DEPTH_DEVICES: Record<string, Device> = {
  "203.0.113.80": {
    hostKey: "SHA256:LabSdCat1HostKeyPlaceholder000000000000000000",
    refusal: IOS_REFUSAL,
    outputs: {
      "show version": "Cisco IOS XE Software, Version 17.09.04a\nCisco IOS Software [Cupertino], Catalyst L3 Switch Software\nsd-cat1 uptime is 3 weeks\ncisco C9300-24T (X86) processor with 1300000K bytes\nProcessor board ID LAB0000S080",
      "show interfaces": [
        ...[1, 2, 5, 6].flatMap((port) => [`GigabitEthernet1/0/${port} is up, line protocol is up (connected)`, `  Hardware is Gigabit Ethernet, address is 0200.5e00.80a${port} (bia 0200.5e00.80a${port})`]),
        "Vlan10 is up, line protocol is up",
        "  Internet address is 203.0.113.80/28",
        "Vlan30 is up, line protocol is up",
        "  Internet address is 192.0.2.233/30",
      ].join("\n"),
      "show ip vrf interfaces": "Interface              IP-Address      VRF                              Protocol\nVl30                   192.0.2.233     CUST-A                           up",
      "show ip bgp vpnv4 all neighbors | include BGP neighbor is|remote router ID|BGP state|Local host:":
        "BGP neighbor is 192.0.2.234,  vrf CUST-A,  remote AS 64999, external link\n  BGP version 4, remote router ID 192.0.2.234\n  BGP state = Established, up for 2w3d\nLocal host: 192.0.2.233, Local port: 179",
      "show cdp neighbors detail": "Device ID: sd-up1.example.com\nEntry address(es):\n  IP address: 203.0.113.94\nPlatform: cisco C9500-24Y4C,  Capabilities: Router Switch\nInterface: GigabitEthernet1/0/1,  Port ID (outgoing port): TwentyFiveGigE1/0/1\n",
      "show vlan brief": "VLAN Name                             Status    Ports\n---- -------------------------------- --------- -------------------------------\n1    default                          active    \n10   USERS                            active    Gi1/0/5, Gi1/0/6",
      "show interfaces trunk": "Port        Mode             Encapsulation  Status        Native vlan\nGi1/0/2     on               802.1q         trunking      1\n\nPort        Vlans allowed on trunk\nGi1/0/2     10,20",
      "show ip arp": "Protocol  Address          Age (min)  Hardware Addr   Type   Interface\nInternet  203.0.113.93            4   0200.5e00.8050  ARPA   Vlan10",
      "show ipv6 neighbors": "IPv6 Address                              Age Link-layer Addr State Interface\n2001:DB8:80::51                             0 0200.5e00.8051  REACH Vl10\nFE80::51                                    0 0200.5e00.8051  REACH Vl10",
      "show mac address-table": IOS_MACS,
      "show crypto ipsec sa": IOS_IPSEC,
      "show crypto ikev2 sa": IOS_IKEV2,
      "show crypto isakmp sa": IOS_ISAKMP,
    },
  },
  "203.0.113.81": {
    hostKey: "SHA256:LabSdWlc1HostKeyPlaceholder000000000000000000",
    refusal: IOS_REFUSAL,
    outputs: {
      "show version": "Cisco IOS XE Software, Version 17.12.03\nCisco IOS Software [Dublin], C9800-CL Software\nsd-wlc1 uptime is 5 weeks\ncisco C9800-CL (VXE) processor with 1300000K bytes\nProcessor board ID LAB0000S081",
      "show interfaces": "GigabitEthernet2 is up, line protocol is up\n  Hardware is vNIC, address is 0200.5e00.8102\n  Internet address is 203.0.113.81/28",
      "show ap summary": AP_SUMMARY,
    },
  },
  "203.0.113.82": { hostKey: "SHA256:LabSdAr1HostKeyPlaceholder0000000000000000000", refusal: "% Invalid input", outputs: eos("sd-ar1.example.com", "192.0.2.212", { name: "sd-ar2.example.com", ip: "203.0.113.83" }, "primary", "192.0.2.213") },
  "203.0.113.83": { hostKey: "SHA256:LabSdAr2HostKeyPlaceholder0000000000000000000", refusal: "% Invalid input", outputs: eos("sd-ar2.example.com", "192.0.2.213", { name: "sd-ar1.example.com", ip: "203.0.113.82" }, "secondary", "192.0.2.212") },
  "203.0.113.84": {
    hostKey: "SHA256:LabSdHc1HostKeyPlaceholder0000000000000000000",
    refusal: " ^\n % Unrecognized command found at '^' position.",
    outputs: {
      "display version": "H3C Comware Software, Version 7.1.070, Release 6616\nCopyright (c) 2004-2022 New H3C Technologies Co., Ltd.\nH3C S5560X-30C-EI uptime is 4 weeks",
      "display current-configuration | include sysname": " sysname sd-hc1",
      "display ip interface brief": COMWARE_IP_BRIEF,
      "display interface brief": COMWARE_BRIEF,
      "display vlan brief": COMWARE_VLANS,
      "display port trunk": COMWARE_TRUNK,
      "display port hybrid": COMWARE_HYBRID,
      "display link-aggregation verbose": COMWARE_AGGREGATION,
      "display mac-address": COMWARE_MACS,
      "display arp": "  Type: S-Static   D-Dynamic   O-Openflow   R-Rule\nIP address      MAC address    VLAN/VSI   Interface                Aging Type\n203.0.113.87    0200-5e00-8450 10         GE1/0/5                  18    D",
      "display ipv6 neighbors all": COMWARE_ND,
    },
  },
  "203.0.113.85": {
    hostKey: "SHA256:LabSdFg1HostKeyPlaceholder0000000000000000000",
    refusal: "Unknown action 0\nCommand fail. Return code -1",
    outputs: {
      "get system status": "Version: FortiGate-100F v7.4.3,build2573,240201 (GA.F)\nSerial-Number: LAB0000S085\nHostname: sd-fg1",
      "get system interface physical": "== [onboard]\n    ==[port1]\n        mode: static\n        ip: 203.0.113.85 255.255.255.240\n        ipv6: ::/0\n        status: up\n        speed: 1000Mbps (Duplex: full)\n    ==[port3]\n        mode: static\n        ip: 0.0.0.0 0.0.0.0\n        ipv6: ::/0\n        status: up\n        speed: 10000Mbps (Duplex: full)\n    ==[port4]\n        mode: static\n        ip: 0.0.0.0 0.0.0.0\n        ipv6: ::/0\n        status: down\n        speed: n/a",
      "show system interface": FORTI_SETTINGS,
      "get vpn ipsec tunnel summary": FORTI_IPSEC,
      "diagnose lldprx neighbor details": FORTI_LLDP,
    },
  },
  "203.0.113.86": {
    hostKey: "SHA256:LabSdMt1HostKeyPlaceholder0000000000000000000",
    refusal: "bad command name show (line 1 column 1)",
    outputs: {
      "/system resource print": "                  version: 7.16.2 (stable)\n               board-name: CCR2004-16G-2S+\n                 platform: MikroTik",
      "/system identity print": "  name: sd-mt1",
      "/ip address print terse": " 0   address=203.0.113.86/28 network=203.0.113.80 interface=users actual-interface=users\n 1   address=192.0.2.225/30 network=192.0.2.224 interface=cust-a actual-interface=cust-a",
      "/interface print terse": ROUTEROS_INTERFACES,
      "/interface bridge print terse": ROUTEROS_BRIDGES,
      "/interface bridge vlan print terse": ROUTEROS_VLAN_TABLE,
      "/interface bridge port print terse": ROUTEROS_PORTS,
      "/interface vlan print terse": ROUTEROS_VLAN_INTERFACES,
      "/interface bridge host print terse": ROUTEROS_HOSTS,
      "/interface bonding print terse": " 0 R name=bond1 mtu=1500 slaves=ether1,ether2 mode=802.3ad",
      "/ip vrf print terse": "Flags: X - DISABLED; * - BUILTIN\n 0   name=CUST-A interfaces=cust-a\n 1 * name=main interfaces=all",
      "/routing bgp peer print status": ROUTEROS6_BGP,
      "/ip arp print terse": " 0 DC address=203.0.113.95 mac-address=02:00:5E:00:86:50 interface=users published=no status=reachable",
      "/ipv6 neighbor print terse": " 0 address=2001:db8:86::50 interface=users mac-address=02:00:5E:00:86:50 status=reachable",
    },
  },
};
