// OpenConfig answers in the shapes four device families send them (#156), for the tests and the lab. Synthetic
// devices only: documentation addresses, example.com names, and made-up serial numbers. A key is a gNMI path as
// the fake device's table takes it; a Get answers every key under the path asked for, one update each.
//
// Arista and Nokia send one update for a whole subtree, its keys prefixed with their YANG module; Cisco and Juniper
// send one update per list entry or container. Juniper offers only the JSON encoding here, the fallback NerdPoll uses.
import type { GnmiModel } from "../src/discovery/gnmi.js";

export type OpenConfigDevice = { models: GnmiModel[]; encodings: string[]; paths: Record<string, unknown> };

const OC = "OpenConfig working group";
const ocModels = (vendor: GnmiModel[]): GnmiModel[] => [
  { name: "openconfig-interfaces", organization: OC, version: "3.7.1" },
  { name: "openconfig-lldp", organization: OC, version: "0.2.1" },
  { name: "openconfig-network-instance", organization: OC, version: "4.4.1" },
  { name: "openconfig-platform", organization: OC, version: "0.24.0" },
  { name: "openconfig-system", organization: OC, version: "2.1.0" },
  ...vendor,
];

/** Boot time 3 days before the test runs, in nanoseconds, as OpenConfig gives it. */
const bootedDaysAgo = (days: number) => String(BigInt(Date.now() - days * 86_400_000) * 1_000_000n);

const ipv4 = (ip: string, prefix: number) => ({
  "openconfig-if-ip:ipv4": { addresses: { address: [{ ip, config: { ip, "prefix-length": prefix }, state: { ip, "prefix-length": prefix } }] } },
});

/** leaf1: an Arista switch. One update per subtree; a trunk, an access port, a LAG, a routed port, a VRF, BGP, LLDP. */
export const ARISTA_LEAF: OpenConfigDevice = {
  models: ocModels([{ name: "arista-exp-eos", organization: "Arista Networks <http://arista.com/>", version: "1.0.0" }]),
  encodings: ["JSON", "JSON_IETF", "ASCII"],
  paths: {
    "/system/state": {
      "openconfig-system:state": {
        hostname: "leaf1",
        "domain-name": "example.com",
        "software-version": "4.32.1F",
        "boot-time": bootedDaysAgo(3),
      },
    },
    "/interfaces": {
      "openconfig-interfaces:interface": [
        {
          name: "Ethernet1",
          config: { name: "Ethernet1", description: "to spine1", mtu: 9214, type: "iana-if-type:ethernetCsmacd", enabled: true },
          state: { name: "Ethernet1", ifindex: 1, "oper-status": "UP", "admin-status": "UP", mtu: 9214 },
          "openconfig-if-ethernet:ethernet": {
            state: { "mac-address": "00:1c:73:00:00:01", "negotiated-port-speed": "openconfig-if-ethernet:SPEED_100GB" },
          },
          subinterfaces: { subinterface: [{ index: 0, ...ipv4("192.0.2.130", 31) }] },
        },
        {
          name: "Ethernet2",
          config: { name: "Ethernet2", description: "users", type: "iana-if-type:ethernetCsmacd", enabled: true },
          state: { ifindex: 2, "oper-status": "UP" },
          "openconfig-if-ethernet:ethernet": {
            state: { "mac-address": "00:1c:73:00:00:02", "port-speed": "openconfig-if-ethernet:SPEED_1GB" },
            "openconfig-vlan:switched-vlan": { config: { "interface-mode": "ACCESS", "access-vlan": 10 } },
          },
        },
        {
          name: "Ethernet3",
          config: { name: "Ethernet3", type: "iana-if-type:ethernetCsmacd" },
          state: { ifindex: 3, "oper-status": "UP" },
          "openconfig-if-ethernet:ethernet": { config: { "aggregate-id": "Port-Channel10" }, state: { "port-speed": "SPEED_10GB" } },
        },
        {
          name: "Ethernet4",
          config: { name: "Ethernet4", type: "iana-if-type:ethernetCsmacd", enabled: false },
          state: { ifindex: 4, "oper-status": "DOWN", "admin-status": "DOWN" },
          "openconfig-if-ethernet:ethernet": { config: { "aggregate-id": "Port-Channel10" }, state: { "port-speed": "SPEED_10GB" } },
        },
        {
          name: "Port-Channel10",
          config: { name: "Port-Channel10", description: "to server1", type: "iana-if-type:ieee8023adLag" },
          state: { ifindex: 1000010, "oper-status": "UP" },
          "openconfig-if-aggregate:aggregation": {
            "openconfig-vlan:switched-vlan": { config: { "interface-mode": "TRUNK", "native-vlan": 1, "trunk-vlans": [10, 20, "30..32"] } },
          },
        },
        {
          name: "Management1",
          config: { name: "Management1", type: "iana-if-type:ethernetCsmacd" },
          state: { ifindex: 999001, "oper-status": "UP" },
          subinterfaces: { subinterface: [{ index: 0, ...ipv4("198.51.100.31", 24) }] },
        },
        {
          name: "Loopback0",
          config: { name: "Loopback0", type: "iana-if-type:softwareLoopback" },
          state: { ifindex: 5000000, "oper-status": "UP" },
          subinterfaces: {
            subinterface: [
              {
                index: 0,
                ...ipv4("192.0.2.31", 32),
                "openconfig-if-ip:ipv6": { addresses: { address: [{ ip: "2001:DB8::31", config: { "prefix-length": 128 } }] } },
              },
            ],
          },
        },
      ],
    },
    "/lldp": {
      "openconfig-lldp:interfaces": {
        interface: [
          {
            name: "Ethernet1",
            neighbors: {
              neighbor: [
                {
                  id: "1",
                  state: {
                    "system-name": "spine1.example.com",
                    "port-id": "Ethernet1",
                    "chassis-id": "00:1c:73:aa:00:01",
                    "management-address": "192.0.2.1",
                    "system-description": "Arista Networks EOS version 4.32.1F running on an Arista DCS-7280",
                  },
                  capabilities: { capability: [{ name: "openconfig-lldp-types:MAC_BRIDGE", state: { enabled: true } }, { name: "openconfig-lldp-types:ROUTER", state: { enabled: true } }] },
                },
              ],
            },
          },
        ],
      },
    },
    "/network-instances": {
      "openconfig-network-instance:network-instance": [
        {
          name: "default",
          config: { type: "openconfig-network-instance-types:DEFAULT_INSTANCE" },
          vlans: { vlan: [{ "vlan-id": 10, config: { name: "USERS" } }, { "vlan-id": 20, config: { name: "VOICE" } }] },
          protocols: {
            protocol: [
              {
                identifier: "openconfig-policy-types:BGP",
                name: "BGP",
                bgp: {
                  global: { state: { as: 65031, "router-id": "192.0.2.31" } },
                  neighbors: {
                    neighbor: [
                      { "neighbor-address": "192.0.2.131", state: { "peer-as": 65001, "session-state": "ESTABLISHED" }, transport: { state: { "local-address": "192.0.2.130" } } },
                      { "neighbor-address": "2001:db8::1", state: { "peer-as": 65001, "session-state": "ACTIVE" } },
                    ],
                  },
                },
              },
            ],
          },
        },
        {
          name: "MGMT",
          config: { type: "openconfig-network-instance-types:L3VRF" },
          interfaces: { interface: [{ id: "Management1", config: { interface: "Management1", subinterface: 0 } }] },
        },
      ],
    },
    "/components": {
      "openconfig-platform:components": {
        component: [
          {
            name: "Chassis",
            state: { type: "openconfig-platform-types:CHASSIS", "part-no": "DCS-7050SX3-48YC8", "serial-no": "LAB0000A031", "mfg-name": "Arista Networks", description: "48x25G switch" },
          },
          { name: "PowerSupply1", state: { type: "openconfig-platform-types:POWER_SUPPLY", parent: "Chassis", "part-no": "PWR-500AC-F", "serial-no": "LAB0000P031", removable: true } },
          { name: "EOS", state: { type: "openconfig-platform-types:OPERATING_SYSTEM", "software-version": "4.32.1F" } },
        ],
      },
    },
  },
};

/** sd-gn1: an Arista switch with what #304 reads: hosts, ARP and IPv6 neighbors, a VRRP group, and IS-IS adjacencies. */
export const ARISTA_DEPTH: OpenConfigDevice = {
  models: ocModels([{ name: "arista-exp-eos", organization: "Arista Networks <http://arista.com/>", version: "1.0.0" }]),
  encodings: ["JSON_IETF"],
  paths: {
    "/system/state": { "openconfig-system:state": { hostname: "sd-gn1", "domain-name": "example.com", "software-version": "4.32.1F" } },
    "/interfaces": {
      "openconfig-interfaces:interface": [
        {
          name: "Ethernet1",
          state: { name: "Ethernet1", ifindex: 1, "oper-status": "UP" },
          subinterfaces: {
            subinterface: [
              {
                index: 0,
                "openconfig-if-ip:ipv4": {
                  addresses: { address: [{ ip: "192.0.2.228", config: { "prefix-length": 31 } }] },
                  neighbors: { neighbor: [{ ip: "192.0.2.229", state: { ip: "192.0.2.229", "link-layer-address": "02:00:5e:00:87:e5", origin: "DYNAMIC" } }] },
                },
              },
            ],
          },
        },
        ...[5, 6].map((port) => ({
          name: `Ethernet${port}`,
          state: { name: `Ethernet${port}`, ifindex: port, "oper-status": "UP" },
          "openconfig-if-ethernet:ethernet": { state: { "mac-address": `02:00:5e:00:87:0${port}` }, "openconfig-vlan:switched-vlan": { state: { "interface-mode": "ACCESS", "access-vlan": 10 } } },
        })),
        {
          name: "Vlan10",
          state: { name: "Vlan10", ifindex: 5000010, "oper-status": "UP" },
          "openconfig-vlan:routed-vlan": {
            state: { vlan: 10 },
            "openconfig-if-ip:ipv4": {
              addresses: {
                address: [
                  {
                    ip: "203.0.113.87",
                    config: { ip: "203.0.113.87", "prefix-length": 28 },
                    vrrp: { "vrrp-group": [{ "virtual-router-id": 10, config: { "virtual-router-id": 10, "virtual-address": ["203.0.113.92"], priority: 110 }, state: { "current-priority": 120 } }] },
                  },
                ],
              },
              neighbors: { neighbor: [{ ip: "203.0.113.89", state: { "link-layer-address": "02:00:5E:00:87:50" } }] },
            },
            "openconfig-if-ip:ipv6": {
              neighbors: {
                neighbor: [
                  { ip: "2001:DB8:87::51", state: { "link-layer-address": "02:00:5e:00:87:51" } },
                  { ip: "fe80::51", state: { "link-layer-address": "02:00:5e:00:87:51" } },
                ],
              },
            },
          },
        },
      ],
    },
    "/lldp": {
      "openconfig-lldp:interfaces": { interface: [{ name: "Ethernet1", neighbors: { neighbor: [{ id: "1", state: { "system-name": "sd-core1.example.com", "port-id": "Ethernet9", "management-address": "192.0.2.229" } }] } }] },
    },
    "/network-instances": {
      "openconfig-network-instance:network-instance": [
        {
          name: "default",
          config: { type: "openconfig-network-instance-types:DEFAULT_INSTANCE" },
          vlans: { vlan: [{ "vlan-id": 10, config: { name: "USERS" } }] },
          fdb: {
            "mac-table": {
              entries: {
                entry: [
                  { "mac-address": "02:00:5e:00:87:50", vlan: 10, state: { "mac-address": "02:00:5e:00:87:50", vlan: 10, "entry-type": "DYNAMIC" }, interface: { "interface-ref": { state: { interface: "Ethernet5", subinterface: 0 } } } },
                  { "mac-address": "02:00:5e:00:87:51", vlan: 10, state: { "entry-type": "DYNAMIC" }, interface: { "interface-ref": { config: { interface: "Ethernet6" } } } },
                  { "mac-address": "02:00:5e:00:87:01", vlan: 10, state: { "entry-type": "STATIC" }, interface: { "interface-ref": { state: { interface: "Ethernet5" } } } },
                  { "mac-address": "02:00:5e:00:87:e5", vlan: 10, state: { "entry-type": "DYNAMIC" }, interface: { "interface-ref": { state: { interface: "Ethernet1" } } } },
                  { "mac-address": "02:00:5e:00:87:e6", vlan: 10, state: { "entry-type": "DYNAMIC" }, interface: { "interface-ref": { state: { interface: "Vxlan1" } } } },
                ],
              },
            },
          },
          protocols: {
            protocol: [
              {
                identifier: "openconfig-policy-types:ISIS",
                name: "UNDERLAY",
                isis: {
                  global: { state: { net: ["49.0001.1980.5110.0087.00"] } },
                  interfaces: {
                    interface: [
                      {
                        "interface-id": "Ethernet1",
                        levels: {
                          level: [
                            { "level-number": 1, adjacencies: { adjacency: [{ "system-id": "1980.5110.0229", state: { "adjacency-state": "INIT" } }] } },
                            { "level-number": 2, adjacencies: { adjacency: [{ "system-id": "1980.5110.0229", state: { "system-id": "1980.5110.0229", "neighbor-ipv4-address": "192.0.2.229", "adjacency-state": "UP" } }] } },
                          ],
                        },
                      },
                    ],
                  },
                },
              },
            ],
          },
        },
      ],
    },
    "/components": { "openconfig-platform:components": { component: [{ name: "Chassis", state: { type: "openconfig-platform-types:CHASSIS", "part-no": "DCS-7050SX3-48YC8", "serial-no": "LAB0000S087", "mfg-name": "Arista Networks" } }] } },
  },
};

/** core1: a Cisco IOS XR router. One update per list entry, under its keyed path; a subinterface, OSPF in a VRF. */
export const CISCO_XR: OpenConfigDevice = {
  models: ocModels([{ name: "Cisco-IOS-XR-ifmgr-oper", organization: "Cisco Systems, Inc.", version: "2023-09-01" }]),
  encodings: ["JSON_IETF", "ASCII", "PROTO"],
  paths: {
    "/system/state": { hostname: "core1.example.com", "software-version": "7.11.2" },
    "/interfaces/interface[name=GigabitEthernet0/0/0/0]": {
      name: "GigabitEthernet0/0/0/0",
      config: { name: "GigabitEthernet0/0/0/0", description: "to dist1", mtu: 1514, type: "iana-if-type:ethernetCsmacd" },
      state: { "oper-status": "UP", "admin-status": "UP", mtu: 1514 },
      ethernet: { state: { "mac-address": "02:00:5e:10:00:01", "port-speed": "SPEED_10GB" } },
      subinterfaces: {
        subinterface: [
          { index: 0, ipv4: { addresses: { address: [{ ip: "198.51.100.1", config: { "prefix-length": 30 } }] } } },
          { index: 100, config: { description: "customer A" }, state: { name: "GigabitEthernet0/0/0/0.100", "oper-status": "UP" }, ipv4: { addresses: { address: [{ ip: "203.0.113.1", config: { "prefix-length": 30 } }] } } },
        ],
      },
    },
    "/interfaces/interface[name=MgmtEth0/RP0/CPU0/0]": {
      name: "MgmtEth0/RP0/CPU0/0",
      config: { type: "iana-if-type:ethernetCsmacd" },
      state: { "oper-status": "UP" },
      subinterfaces: { subinterface: [{ index: 0, ipv4: { addresses: { address: [{ ip: "198.51.100.32", config: { "prefix-length": 24 } }] } } }] },
    },
    "/lldp/interfaces/interface[name=GigabitEthernet0/0/0/0]": {
      name: "GigabitEthernet0/0/0/0",
      neighbors: { neighbor: [{ id: "a", state: { "system-name": "dist1", "port-description": "Ethernet49", "chassis-id": "00:00:5e:00:53:10" } }] },
    },
    "/network-instances/network-instance[name=default]": {
      name: "default",
      config: { type: "DEFAULT_INSTANCE" },
      protocols: {
        protocol: [
          {
            identifier: "OSPF",
            name: "100",
            ospfv2: {
              global: { config: { "router-id": "198.51.100.32" } },
              areas: {
                area: [{ identifier: "0.0.0.0", interfaces: { interface: [{ id: "GigabitEthernet0/0/0/0", neighbors: { neighbor: [{ "router-id": "192.0.2.10", state: { "neighbor-address": "198.51.100.2", "adjacency-state": "openconfig-ospf-types:FULL" } }] } }] } }],
              },
            },
          },
        ],
      },
    },
    "/network-instances/network-instance[name=CUST-A]": {
      name: "CUST-A",
      config: { type: "L3VRF" },
      interfaces: { interface: [{ id: "GigabitEthernet0/0/0/0.100", config: { interface: "GigabitEthernet0/0/0/0", subinterface: 100 } }] },
      protocols: {
        protocol: [{ identifier: "BGP", name: "default", bgp: { neighbors: { neighbor: [{ "neighbor-address": "203.0.113.2", state: { "peer-as": 64512, "session-state": "IDLE" } }] } } }],
      },
    },
    "/components/component[name=Rack 0]": { name: "Rack 0", state: { type: "CHASSIS", "part-no": "NCS-5501-SE", "serial-no": "LAB0000C032", "mfg-name": "Cisco Systems, Inc." } },
  },
};

/** edge1: a Juniper router. JSON only, one update per container; no /components answer. */
export const JUNIPER_MX: OpenConfigDevice = {
  models: ocModels([{ name: "junos-conf-root", organization: "Juniper Networks, Inc.", version: "23.4R1" }]),
  encodings: ["JSON", "PROTO"],
  paths: {
    "/system/state": { hostname: "edge1", "software-version": "23.4R1.10" },
    "/interfaces/interface[name=ge-0/0/0]/config": { name: "ge-0/0/0", description: "to core1", mtu: 1514, type: "ethernetCsmacd" },
    "/interfaces/interface[name=ge-0/0/0]/state": { name: "ge-0/0/0", ifindex: 513, "oper-status": "UP" },
    "/interfaces/interface[name=ge-0/0/0]/subinterfaces/subinterface[index=0]/ipv4/addresses/address[ip=198.51.100.5]/config": { ip: "198.51.100.5", "prefix-length": 30 },
    "/interfaces/interface[name=fxp0]/state": { name: "fxp0", ifindex: 1, "oper-status": "UP" },
    "/interfaces/interface[name=fxp0]/subinterfaces/subinterface[index=0]/ipv4/addresses/address[ip=198.51.100.33]/config": { ip: "198.51.100.33", "prefix-length": 24 },
    "/lldp/interfaces/interface[name=ge-0/0/0]/neighbors/neighbor[id=1]/state": { "system-name": "core1.example.com", "port-id": "GigabitEthernet0/0/0/0", "management-address": "198.51.100.32" },
    "/network-instances/network-instance[name=default]/protocols/protocol[identifier=BGP][name=bgp]/bgp/neighbors/neighbor[neighbor-address=198.51.100.6]/state": {
      "neighbor-address": "198.51.100.6",
      "peer-as": 64500,
      "session-state": "ESTABLISHED",
    },
  },
};

/** leaf2: a Nokia SR Linux switch. One update per subtree, with Nokia's own models beside OpenConfig's. */
export const NOKIA_SRL: OpenConfigDevice = {
  models: ocModels([{ name: "srl_nokia-interfaces", organization: "Nokia", version: "2024-10-31" }]),
  encodings: ["JSON_IETF", "PROTO", "ASCII"],
  paths: {
    "/system/state": { "openconfig-system:hostname": "leaf2", "openconfig-system:software-version": "v24.10.1" },
    "/interfaces": {
      "openconfig-interfaces:interface": [
        {
          name: "ethernet-1/1",
          config: { description: "to spine1" },
          state: { ifindex: 16382, "oper-status": "UP" },
          "openconfig-if-ethernet:ethernet": { state: { "hw-mac-address": "1A:2B:3C:00:00:01", "port-speed": "SPEED_25GB" } },
        },
        { name: "mgmt0", state: { ifindex: 1, "oper-status": "UP" }, subinterfaces: { subinterface: [{ index: 0, ...ipv4("198.51.100.34", 24) }] } },
      ],
    },
    "/lldp": {
      "openconfig-lldp:interfaces": {
        interface: [{ name: "ethernet-1/1", neighbors: { neighbor: [{ id: "x", state: { "system-name": "spine1.example.com", "port-id": "Ethernet2", "management-address": "192.0.2.1" } }] } }],
      },
    },
    "/components": {
      "openconfig-platform:components": {
        component: [{ name: "Chassis", state: { type: "openconfig-platform-types:CHASSIS", "part-no": "7220 IXR-D2L", "serial-no": "LAB0000N034", "mfg-name": "Nokia" } }],
      },
    },
  },
};
