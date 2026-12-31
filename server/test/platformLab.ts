// Synthetic SSH output for the CLI-parity platforms (#30): Huawei VRP routing
// peers, and a FortiGate, a PAN-OS firewall, and a MikroTik RouterOS router
// that answer only SSH. Laid out like each platform's published sample output,
// with documentation addresses, example.com names, and placeholder serial
// numbers. Shared by platforms.test.ts and the browser lab (lab.ts).
//
//   core-rtr9 (RouterOS)  ether1 198.51.100.161/30 -- OSPF -- port1 198.51.100.162/30  edge-fw9 (FortiOS)
//   core-rtr9             ether2 198.51.100.169/30 -- LLDP -- ethernet1/2 198.51.100.170/30  pa-fw9 (PAN-OS)
//   edge-fw9              port2  198.51.100.165/30 -- BGP  -- ethernet1/1 198.51.100.166/30  pa-fw9
//
// edge-fw9 also has a BGP peer 203.0.113.229 that is down; pa-fw9 has a BGP
// peer 203.0.113.230 in the virtual router dmz-vr, which holds ae1.20.
// agg41 (Huawei VRP, 198.51.100.177) has OSPF and BGP peers NerdPoll does not poll.

export const VRP_OSPF_PEER = [
  "",
  "\t  OSPF Process 1 with Router ID 198.51.100.141",
  "\t\t  Neighbors ",
  "",
  " Area 0.0.0.0 interface 198.51.100.177(Vlanif10)'s neighbors",
  " Router ID: 198.51.100.142        Address: 198.51.100.178        ",
  "   State: Full  Mode:Nbr is  Master  Priority: 1",
  "   DR: 198.51.100.177  BDR: 198.51.100.178  MTU: 0    ",
  "   Dead timer due in 36  sec ",
  "   Neighbor is up for 00:15:20     ",
  "",
  " Area 0.0.0.1 interface 203.0.113.129(GigabitEthernet0/0/2)'s neighbors",
  " Router ID: 203.0.113.140         Address: 203.0.113.130      ",
  "   State: ExStart  Mode:Nbr is  Slave  Priority: 1",
  "   DR: None   BDR: None   MTU: 0    ",
].join("\n");


export const VRP_BGP_PEER = [
  " BGP local router ID        : 198.51.100.141",
  " Local AS number            : 65000.10",
  " Total number of peers      : 2",
  " Peers in established state : 1",
  "",
  "  Peer            V          AS  MsgRcvd  MsgSent  OutQ  Up/Down       State  PrefRcv",
  "  198.51.100.178     4    65000.20      120      118     0 01:02:03 Established        4",
  "  203.0.113.130   4       64512        0        0     0 00:00:07        Idle        0",
].join("\n");


export const FORTI_STATUS = [
  "Version: FortiGate-60F v7.4.3,build2573,240201 (GA.F)",
  "First GA patch build date: 230509",
  "Security Level: 1",
  "Firmware Signature: certified",
  "Virus-DB: 1.00000(2018-04-09 18:07)",
  "Serial-Number: LAB0000H001",
  "BIOS version: 05000009",
  "Log hard disk: Not available",
  "Hostname: edge-fw9",
  "Operation Mode: NAT",
  "Current virtual domain: root",
  "Max number of virtual domains: 10",
  "Virtual domains status: 1 in NAT mode, 0 in TP mode",
  "Virtual domain configuration: disable",
  "Current HA mode: standalone",
  "Branch point: 2573",
  "Release Version Information: GA",
  "System time: Fri Dec 18 10:00:00 2026",
].join("\n");


export const FORTI_INTERFACES = [
  "== [onboard]",
  "    ==[port1]",
  "        mode: static",
  "        ip: 198.51.100.162 255.255.255.252",
  "        ipv6: ::/0",
  "        status: up",
  "        speed: 1000Mbps (Duplex: full)",
  "    ==[port2]",
  "        mode: static",
  "        ip: 198.51.100.165 255.255.255.252",
  "        ipv6: 2001:db8:a1::1/64",
  "        status: up",
  "        speed: 10Gbps (Duplex: full)",
  "        FEC: none",
  "    ==[port3]",
  "        mode: static",
  "        ip: 0.0.0.0 0.0.0.0",
  "        ipv6: ::/0",
  "        status: down",
  "        speed: n/a",
].join("\n");


export const FORTI_OSPF = [
  "OSPF process 0, VRF 0:",
  "Neighbor ID     Pri   State           Dead Time   Address         Interface",
  "198.51.100.190    1   Full/DR         00:00:35    198.51.100.161     port1",
].join("\n");


export const FORTI_BGP = [
  "VRF 0 BGP router identifier 198.51.100.189, local AS number 65010",
  "BGP table version is 3",
  "1 BGP AS-PATH entries",
  "0 BGP community entries",
  "",
  "Neighbor        V         AS MsgRcvd MsgSent   TblVer  InQ OutQ Up/Down  State/PfxRcd",
  "198.51.100.166  4      65020      25      27        2    0    0 00:20:01        3",
  "203.0.113.229     4      65030       0       0        0    0    0    never Active     ",
  "",
  "Total number of neighbors 2",
].join("\n");


export const PANOS_INFO = [
  "hostname: pa-fw9",
  "ip-address: 198.51.100.186",
  "public-ip-address: unknown",
  "netmask: 255.255.255.0",
  "default-gateway: 192.0.2.1",
  "ipv6-address: unknown",
  "mac-address: 02:00:00:00:0f:10",
  "time: Fri Dec 18 10:00:00 2026",
  "uptime: 12 days, 3:04:05",
  "family: 400",
  "model: PA-440",
  "serial: LAB0000P001",
  "sw-version: 11.1.2",
  "app-version: 8800-8600",
  "multi-vsys: off",
  "operational-mode: normal",
].join("\n");


export const PANOS_INTERFACES = [
  "total configured hardware interfaces: 5",
  "",
  "name                    id    speed/duplex/state/fec        mac address",
  "--------------------------------------------------------------------------------",
  "ethernet1/1             16    1000/full/up/auto             02:00:00:00:0f:11",
  "ethernet1/2             17    1000/full/up/auto             02:00:00:00:0f:12",
  "ethernet1/3             18    10000/full/up/auto            02:00:00:00:0f:13",
  "ethernet1/4             19    ukn/ukn/down((autoneg))/ukn   02:00:00:00:0f:14",
  "ae1                     64    [n/a]/[n/a]/up/[n/a]          02:00:00:00:0f:40",
  "",
  "aggregation groups: 1",
  "ae1 members:",
  "  ethernet1/3 ethernet1/4",
  "",
  "",
  "total configured logical interfaces: 5",
  "",
  "name                id    vsys zone             forwarding               tag    address",
  "------------------- ----- ---- ---------------- ------------------------ ------ ------------------",
  "ethernet1/1         16    1    untrust          vr:default               0      198.51.100.166/30",
  "ethernet1/2         17    1    trust            vr:default               0      198.51.100.170/30",
  "ae1                 64    1                     N/A                      0      N/A",
  "ae1.20              258   1    dmz              vr:dmz-vr                20     203.0.113.225/28",
  "                                                                                203.0.113.241/28",
  "tunnel.1            260   1    vpn              vr:default               0      N/A",
].join("\n");


export const PANOS_LLDP = [
  "Local information:",
  "Index 17",
  "Local interface: ethernet1/2",
  "Local Port ID: 17",
  "Neighbor information:",
  "",
  "Chassis type: MAC address",
  "Chassis ID: 02:00:00:00:0e:01",
  "Port type: Interface name",
  "Port ID: ether2",
  "Port description: to pa-fw9",
  "TTL: 120",
  "System name: core-rtr9",
  "System description: MikroTik RouterOS 7.15.3 (stable) RB5009UG+S+",
  "System capabilities:",
  "Supported: B, R,",
  "Enabled: R,",
  "Management address type: ipv4",
  "Management address: 198.51.100.169",
  "Interface number: 2",
  "Interface type: Ifindex",
  "oid:",
  "",
  "",
  "Local information:",
  "Index 18",
  "Local interface: ethernet1/3",
  "Local Port ID: 18",
  "Neighbor information:",
  "",
].join("\n");


/** The legend's own "=" and ":" are no neighbor. */
export const PANOS_OSPF = [
  "",
  "Options: 0x80:reserved, O:Opaq-LSA capability, DC:demand circuits, EA:Ext-Attr LSA capability,",
  "         N/P:NSSA option, MC:multicase, E:AS external LSA capability, T:TOS capability",
  "  ==========",
  "  virtual router:                default",
  "  neighbor address:              198.51.100.169",
  "  local address binding:         0.0.0.0",
  "  type:                          dynamic",
  "  status:                        full",
  "  neighbor router ID:            198.51.100.161",
  "  area id:                       0.0.0.0",
  "  neighbor priority:             128",
  "  lifetime remain:               33",
  "  messages pending:              0",
  "  LSA request pending:           0",
  "  options:                       0x02: E",
  "  hello suppressed:              no",
].join("\n");

export const PANOS_BGP = [
  "  ==========",
  "  router id:                     198.51.100.188",
  "  virtual router:                default",
  "  reject default route:          no",
  "  Local AS:                      65020",
  "  rib-out entries:               current 4, peak 4",
  "    peer edge-fw9: AS 65010, Established, IP 198.51.100.165",
  "      bgpAfiIpv4/unicast pfx:    Accepted pfx: 3, Advertised pfx: 2",
  "  ==========",
  "  router id:                     203.0.113.225",
  "  virtual router:                dmz-vr",
  "  Local AS:                      65020",
  "    peer dmz-up: AS 65021, Active, IP 203.0.113.230",
].join("\n");


export const ROUTEROS_RESOURCE = [
  "                   uptime: 3w2d4h10m",
  "                  version: 7.15.3 (stable)",
  "               build-time: 2024-07-24 10:39:00",
  "              free-memory: 820.5MiB",
  "             total-memory: 1024.0MiB",
  "                      cpu: ARM64",
  "                cpu-count: 4",
  "        architecture-name: arm64",
  "               board-name: RB5009UG+S+",
  "                 platform: MikroTik",
].join("\n");


export const ROUTEROS_ROUTERBOARD = [
  "       routerboard: yes",
  "        board-name: RB5009UG+S+",
  "             model: RB5009UG+S+IN",
  "          revision: r2",
  "     serial-number: LAB0000M001",
  "     firmware-type: 70x0",
  "  current-firmware: 7.15.3",
].join("\n");


export const ROUTEROS_ADDRESSES = [
  "Flags: X - DISABLED, I - INVALID, D - DYNAMIC",
  " 0   address=198.51.100.161/30 network=198.51.100.160 interface=ether1 actual-interface=ether1",
  " 1   address=198.51.100.169/30 network=198.51.100.168 interface=ether2 actual-interface=ether2",
  " 2 X address=203.0.113.245/30 network=203.0.113.244 interface=ether5 actual-interface=ether5",
  " 3   address=198.51.100.190/32 network=198.51.100.190 interface=lo0 actual-interface=lo0",
].join("\n");


export const ROUTEROS_NEIGHBORS = [
  " 0 interface=ether2 address=198.51.100.170 address4=198.51.100.170 mac-address=02:00:00:00:0f:12 identity=\"pa-fw9\" platform=\"Palo Alto Networks\" unpack=none age=21s",
  "   interface-name=\"ethernet1/2\" system-description=\"Palo Alto Networks PA-440\" system-caps=bridge,router system-caps-enabled=router discovered-by=lldp",
  "",
  " 1 interface=ether3,bridge1 mac-address=02:00:00:00:0e:03 identity=\"ap9\" platform=\"MikroTik\" version=\"7.15.3 (stable)\" unpack=none age=7s board=\"cAPax\"",
  "   interface-name=\"ether1\" system-caps=bridge,wlan-ap system-caps-enabled=bridge,wlan-ap discovered-by=mndp",
  "",
  " 2 interface=ether4 address6=2001:db8:a4::9 mac-address=02:00:00:00:0e:04 identity=\"sw9.example.com\" platform=\"cisco WS-C2960X\" interface-name=\"Gi1/0/1\" discovered-by=cdp",
].join("\n");


export const ROUTEROS_OSPF = [
  "Flags: V - virtual; D - dynamic ",
  " 0  D instance=default-v2 area=backbone address=198.51.100.162 router-id=198.51.100.189 state=\"Full\" state-changes=6 adjacency=1h2m timeout=36s",
].join("\n");


export const ROUTEROS_BGP = [
  "Flags: E - established ",
  " 0 E name=\"to-transit-1\" ",
  "     remote.address=203.0.113.233 .as=65050 .id=203.0.113.233 .capabilities=mp,rr,as4 .afi=ip ",
  "     .messages=40 .bytes=900 .eor=\"\" ",
  "     local.role=ebgp .address=198.51.100.161 .as=65040 .id=198.51.100.190 .capabilities=mp,rr,gr,as4 ",
  "     .messages=41 .bytes=950 .eor=\"\" ",
  "     output.procid=20 ",
  "     input.procid=20 ebgp ",
  "     hold-time=3m keepalive-time=1m uptime=1h2m ",
  "",
  " 1   name=\"to-ix-1\" ",
  "     remote.address=fe80::1%ether7 .as=65000.10 .id=203.0.113.250 ",
  "     local.role=ebgp .address=fe80::2%ether7 .as=65040 .id=198.51.100.190 ",
].join("\n");


/** Each device's address, the platform's refusal of a command it does not know, and its outputs. */
export const PLATFORM_DEVICES: Record<string, { hostKey: string; refusal: string; outputs: Record<string, string> }> = {
  "198.51.100.177": {
    hostKey: "SHA256:LabAgg41HostKeyPlaceholder0000000000000000000",
    refusal: "Error: Unrecognized command found at '^' position.",
    outputs: {
      "display version": "Huawei Versatile Routing Platform Software\nVRP (R) software, Version 5.170 (S5720 V200R011C10SPC600)\nHUAWEI S5720-28X-SI-AC Routing Switch uptime is 1 week",
      "display current-configuration | include sysname": " sysname agg41",
      "display ip interface brief": "Interface                         IP Address/Mask      Physical   Protocol\nGigabitEthernet0/0/2              203.0.113.129/30     up         up\nVlanif10                          198.51.100.177/29    up         up",
      "display lldp neighbor": "",
      "display ospf peer": VRP_OSPF_PEER,
      "display bgp peer": VRP_BGP_PEER,
      "display eth-trunk": "",
      "display ip vpn-instance verbose": "",
      "display vlan": "",
    },
  },
  "198.51.100.162": {
    hostKey: "SHA256:LabEdgeFw9HostKeyPlaceholder00000000000000000",
    refusal: "Unknown action 0\nCommand fail. Return code -1",
    outputs: {
      "get system status": FORTI_STATUS,
      "get system interface physical": FORTI_INTERFACES,
      "get router info ospf neighbor": FORTI_OSPF,
      "get router info bgp summary": FORTI_BGP,
    },
  },
  "198.51.100.166": {
    hostKey: "SHA256:LabPaFw9HostKeyPlaceholder0000000000000000000",
    refusal: "Unknown command: version\nInvalid syntax.",
    outputs: {
      "show system info": PANOS_INFO,
      "show interface all": PANOS_INTERFACES,
      "show lldp neighbors all": PANOS_LLDP,
      "show routing protocol bgp summary": PANOS_BGP,
      "show routing protocol ospf neighbor": PANOS_OSPF,
    },
  },
  "198.51.100.161": {
    hostKey: "SHA256:LabCoreRtr9HostKeyPlaceholder0000000000000000",
    refusal: "bad command name show (line 1 column 1)",
    outputs: {
      "/system resource print": ROUTEROS_RESOURCE,
      "/system identity print": "  name: core-rtr9",
      "/system routerboard print": ROUTEROS_ROUTERBOARD,
      "/ip address print terse": ROUTEROS_ADDRESSES,
      "/ip neighbor print detail": ROUTEROS_NEIGHBORS,
      "/routing ospf neighbor print": ROUTEROS_OSPF,
      "/routing bgp session print": ROUTEROS_BGP,
    },
  },
};
