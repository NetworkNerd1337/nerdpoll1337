# Discovering networks

How NerdPoll finds devices with SNMP and SSH, what you set up for it, and what each scan reads.

[Back to the documentation index](README.md)

Administrators set up credentials and networks. Everyone can browse the results. Cloud accounts are read through the provider's API instead: see [Reading cloud accounts](cloud.md) for AWS, Azure, and GCP.

## Contents

- [Prepare your devices](#prepare-your-devices)
- [1. Add credentials](#1-add-credentials)
  - [Test a credential](#test-a-credential)
- [2. Define a network](#2-define-a-network)
  - [Targets and exclusions](#targets-and-exclusions)
  - [SNMP](#snmp)
  - [SSH neighbor collection](#ssh-neighbor-collection)
  - [SSH discovery](#ssh-discovery)
  - [gNMI polling](#gnmi-polling)
    - [Turn on gNMI](#turn-on-gnmi)
  - [Command sets](#command-sets)
  - [Neighbor crawl](#neighbor-crawl)
  - [Schedule](#schedule)
- [3. Scan](#3-scan)
- [How a scan works](#how-a-scan-works)
  - [When NerdPoll restarts during a scan](#when-nerdpoll-restarts-during-a-scan)
- [How long a scan takes](#how-long-a-scan-takes)
- [Reachability](#reachability)
- [Endpoints](#endpoints)
- [Configuration backups](#configuration-backups)
- [Change history](#change-history)
- [Stale devices](#stale-devices)
- [What NerdPoll reads](#what-nerdpoll-reads)
  - [Links](#links)
  - [Port-channels](#port-channels)
  - [VRFs](#vrfs)
  - [VLANs](#vlans)
  - [IPv6 routing peers](#ipv6-routing-peers)
  - [More platforms](#more-platforms)
- [Vendor and platform](#vendor-and-platform)
- [MIBs](#mibs)
- [The inventory](#the-inventory)

## Prepare your devices

NerdPoll only reads. Give it accounts that can only read.

- **SNMPv3 (preferred)**: a user with the authPriv security level, SHA-256 or stronger authentication, AES privacy, and a read-only view that includes at least the system group, IF-MIB, IP-MIB, LLDP-MIB, CISCO-CDP-MIB (on Cisco), and ENTITY-MIB, plus IEEE8023-LAG-MIB for port-channel members, MPLS-L3VPN-STD-MIB for VRFs, and BRIDGE-MIB and Q-BRIDGE-MIB (on Cisco Catalyst, CISCO-VTP-MIB and CISCO-VLAN-MEMBERSHIP-MIB) for VLANs where the device has them. Allow it only from NerdPoll's address with the device's SNMP access list.
- **SNMPv2c**: a read-only community, also limited by an access list. SNMPv2c sends the community in clear text, so use it only where SNMPv3 is not available.
- **LLDP or CDP** turned on, if you want links between devices. Many devices expose neighbors over SNMP (LLDP-MIB, CISCO-CDP-MIB). If yours do not, NerdPoll can read them over SSH.
- **SSH (optional)**: an account that can run read-only `show` commands (on Huawei and H3C, `display`; on FortiOS, `get`; on MikroTik RouterOS, `print`), and nothing else if the platform allows it: a FortiOS read-only administrator profile, a PAN-OS **Device administrator (read-only)** role, or a RouterOS user in the `read` group. See [Command sets](#command-sets) for the commands each platform gets.
- **ARP** (optional): for a neighbor that reports no management address, NerdPoll looks up its MAC in the polling device's ARP table (IP-MIB `ipNetToMediaTable` over SNMP). Include IP-MIB in the read view.
- **OSPF and BGP** (optional): to see routing neighbors and draw routed links, include OSPF-MIB and BGP4-MIB in the read view. For OSPFv3 and IPv6 BGP sessions, include OSPFV3-MIB and your vendor's BGP MIB too: CISCO-BGP4-MIB, BGP4-V2-MIB-JUNIPER, or ARISTA-BGP4V2-MIB. See [IPv6 routing peers](#ipv6-routing-peers).
- **Firewalls**: allow UDP 161 from NerdPoll to the devices, and TCP 22 if you use SSH.

## 1. Add credentials

Open **Credentials** and add the sets your devices accept: **Add SNMP v2c**, **Add SNMP v3**, **Add SSH**, or **Add gNMI**. NerdPoll encrypts every secret before it is stored and never shows it again. An edit form shows only whether a secret is set. See [Stored credentials](security.md#stored-credentials).

| Kind | Fields |
| --- | --- |
| SNMPv2c | **Name**, **Description**, **Community string**. |
| SNMPv3 | **Name**, **Description**, **SNMPv3 user name**, **Security level** (authPriv, authNoPriv, noAuthNoPriv), **Authentication protocol** (SHA (SHA-1), SHA256, SHA384, SHA512, SHA224, MD5 (legacy)) and **Authentication passphrase**, **Privacy protocol** (AES-128, AES-256 (Blumenthal), AES-256 (Reeder / Cisco), DES (legacy)) and **Privacy passphrase**, and **Context** (usually empty). Passphrases need at least 8 characters. |
| SSH | **Name**, **Description**, **SSH user name**, then a **Password**, a **Private key** (PEM or OpenSSH format), or both, and the **Key passphrase** if the key has one. Used to read neighbors from the CLI, and to poll devices that do not answer SNMP when the network turns on SSH discovery. |
| gNMI | **Name**, **Description**, **gNMI user name** and **Password** (sent with each call as gRPC metadata), and how it connects: TLS by default, with an optional **CA certificate** (PEM) that signs the devices' certificates (empty uses the system's trusted roots), an optional **TLS name** when the devices' certificates hold a name rather than each device's address, and an optional **Client certificate** with its **Client key** and **Key passphrase** for mutual TLS. Use a user name and password, a client certificate, or both. **Connect without TLS (plain text)** is for a lab only, and says so: the password and everything the device sends then cross the network unencrypted. NerdPoll always checks a device's certificate; nothing turns that check off. |

Secrets must use printable ASCII characters. A private key is checked when you save it: one that cannot be read with the passphrase given is refused, and a gNMI client key that does not belong to its client certificate is refused too. A gNMI certificate that is not PEM is refused.

Prefer SNMPv3 with authPriv, SHA256 or stronger, and AES. Two AES-256 variants exist because vendors derive the AES-256 key differently: Cisco uses the Reeder variant, and most others use Blumenthal. If one does not answer, try the other. DES is turned off in current Node.js builds. A device that only offers DES needs `NODE_OPTIONS=--openssl-legacy-provider`. See [Configuration](configuration.md#environment-variables).

Credential names are unique. A credential that a network uses cannot be deleted until you remove it from that network. A credential's kind cannot change: create a new one instead.

### Test a credential

**Test** on a credential contacts one device you name, now. The test is recorded in the audit log.

- SNMP: reads the system group on port 161 and reports `SNMP answered: <sysName>.` If nothing answers, it says `No SNMP answer. Check the address, the credential, the device's SNMP access list, and any firewall on UDP 161.`
- SSH: signs in on port 22, runs `show cdp neighbors detail`, and reports how many CDP neighbors are in the output. If NerdPoll already knows the device, the presented host key must match the stored one. The test does not store a key.
- gNMI: asks the device for its capabilities on the port you give (9339, the IANA port, unless you change it; 57400 and 6030 are common too) and reports `gNMI answered: version <v>, <n> models (<m> OpenConfig).`, with the transport, the encodings, and the models it supports. It is the gNMI `Capabilities` call and nothing else. A failure says what to check: the CA certificate and TLS name for a failed handshake, the port for a refused connection, and the user's gNMI access for a refused sign-in.

## 2. Define a network

Open **Networks**, then **Add network**. A network is a set of targets, the credentials to try on them, and how and when to scan.

![The network form: name, site, description, targets, exclusions, and the SNMP credentials to try.](images/network-form.png)

| Field | What it does |
| --- | --- |
| **Name** | A unique label, up to 80 characters. NerdGram uses it for the diagram's file name. |
| **Site** | Copied onto a device when it is found here, and onto a device whose site is empty. A device keeps the site it has: changing a network's Site later does not change the devices already found (set theirs on each device's page). Shown in NerdGram. Up to 80 characters. |
| **Description** | Free text for people, up to 1,000 characters. |

### Targets and exclusions

**Targets** are one per line, or separated by commas. A line that starts with `#` is a comment.

```text
# Core and distribution
192.0.2.0/24
198.51.100.10-198.51.100.40
203.0.113.5-9
2001:db8::1
2001:db8:20::/120
core-sw1.example.com
```

- A block from `/16` to `/32`. It must be written from its network address: `192.0.2.0/24`, not `192.0.2.7/24`. The network and broadcast addresses are skipped for blocks larger than `/31`.
- A range, written in full (`198.51.100.10-198.51.100.40`) or with the last octet only (`203.0.113.5-9`).
- A single IPv4 or IPv6 address. IPv6 is written in any valid form and shown in its short form (`2001:db8::1`).
- An IPv6 block from `/112` to `/128`, written from its network address (`2001:db8:20::/120`). The all-zeros address, the subnet-router anycast address, is skipped for blocks larger than `/127`. Larger IPv6 blocks are too big to sweep: list those devices one by one, or let the [neighbor crawl](#neighbor-crawl) find them.
- A host name, resolved when the scan runs to every IPv4 and IPv6 address it has, IPv4 first. Each address is tried in turn until one answers. Addresses in the exclusions are skipped.

One network covers at most 65,536 addresses, and each of Targets, Exclusions, and Crawl scope holds up to 20,000 characters. A network tries up to 20 SNMP and 20 SSH credentials. The form shows how many addresses the targets add up to as you type, and names any line it cannot read.

**Exclusions** take the same forms, plus IPv4 and IPv6 blocks of any size, written from any address in them (`10.0.0.0/8`, or `192.0.2.7/24` for all of `192.0.2.0/24`), network and broadcast addresses included. They are never probed, not even by the [neighbor crawl](#neighbor-crawl).

### SNMP

Tick the credentials to try, in order. For each address NerdPoll tries them one at a time and polls with the first that answers. A device NerdPoll already knows is asked first with the credential that answered it last time, so a later scan of it costs no wrong-credential timeouts. A network needs at least one SNMP credential unless [SSH discovery](#ssh-discovery) is on. Put the credential most of your devices use first: every wrong one costs a timeout on each new address that does not accept it.

| Field | Default | Range | What it does |
| --- | --- | --- | --- |
| **Port** | 161 | 1 to 65535 | The SNMP port on the devices. |
| **Timeout (ms)** | 2000 | 250 to 30000 | How long to wait for each answer. |
| **Retries** | 1 | 0 to 5 | How many times to resend a request that got no answer. |
| **Hosts at once** | 32 | 1 to 256 | How many addresses are probed in parallel. |

An address that does not answer costs about **Timeout** × (**Retries** + 1) for each credential tried, then 1.5 seconds of [TCP probe](#reachability). With the defaults and one credential, that is 5.5 seconds, so a /24 with 32 hosts at once takes under a minute even when nothing answers. The form shows the estimate for its targets as you type: see [How long a scan takes](#how-long-a-scan-takes). Raise **Hosts at once** for large, sparse ranges. Lower it for slow links, or for devices that rate-limit SNMP.

### SSH neighbor collection

**SSH neighbors for SNMP devices**:

- **Never**: SNMP only.
- **When SNMP finds no neighbors**: for a device that answered SNMP but reported no CDP or LLDP neighbors (common when those MIBs are not exposed), sign in over SSH and run the platform's neighbor commands.
- **Always, in addition to SNMP**: run them on every device that answered SNMP, and merge the results.

Tick the SSH credentials to try. They are tried in order, on port 22, until one signs in. Each command has 20 seconds to finish. The commands come from the platform SNMP identified: see [Command sets](#command-sets).

The first SSH connection to a device, for neighbors or for SSH discovery, records its host key (`SHA256:...`), shown on the device's page. A later connection that presents a different key is refused and logged: `The device presented a different SSH host key than the one stored.` If the change is expected, for example after a replacement or a reinstall, an administrator chooses **Forget host key** on the device, and the next scan records the new key.

### SSH discovery

**Poll devices that do not answer SNMP over SSH**: an address that no SNMP credential answers, and whose port 22 answers the [TCP probe](#reachability), gets the SSH credentials instead, in order, each with 8 seconds to sign in. An address with nothing on port 22 is not kept waiting for SSH, so SSH discovery costs a large, sparse range almost nothing. NerdPoll signs in and asks for the version, trying these commands in turn until one output names an operating system it knows: `show version` (Cisco, Arista, Juniper), `display version` (Huawei, H3C), `show system info` (PAN-OS), `get system status` (FortiOS), and `/system resource print` (MikroTik RouterOS). Each is a read-only command, and a device answers the others with an error. NerdPoll then runs that platform's [command set](#command-sets) to read the host name, model, serial number, interfaces and their addresses, port-channel members, VRFs, neighbors, the ARP table (when the crawl is on), and OSPF and BGP neighbors.

- A device found this way shows **Read by** `SSH only (no SNMP answer)` on its page. It has no sysObjectID, so its vendor and platform come from the version output.
- An address that refuses or does not answer on port 22 is skipped quietly, the same as an address that does not answer SNMP. The TCP probe waits 1.5 seconds: a device whose port 22 takes longer to answer, over a slow or lossy link, is not tried. Add its address to another network's targets with a direct scan, or check it with [Test a credential](#test-a-credential).
- A device whose version output names no operating system NerdPoll knows is logged and skipped: `<address>: signed in over SSH with <credential>, but no version command (show version, display version, show system info, get system status, /system resource print) names a network operating system NerdPoll knows. Skipped.`
- FortiOS and PAN-OS devices found this way get the role `firewall`, and RouterOS devices `router`. Other platforms get `router` when they list routing peers.
- With SSH discovery on, a network may have no SNMP credentials at all, for a network polled over SSH alone.

> **Warning:** SSH discovery sends the credential to every address in the targets that answers on port 22 and not on SNMP. Use it only with targets you trust, prefer SSH keys over passwords, and keep the account read-only. See [Security](security.md#discovery).

### gNMI polling

NerdPoll can read a device over [gNMI](https://github.com/openconfig/reference/blob/master/rpc/gnmi/gnmi-specification.md), in OpenConfig models, as well as over SNMP. **Use gNMI** chooses when:

| Choice | What a scan does |
| --- | --- |
| **Never** (the default) | SNMP and SSH only. Nothing dials the gNMI port. |
| **For devices that do not answer SNMP** | SNMP first. An address that no SNMP credential answers is tried over gNMI before SSH discovery. |
| **First, then SNMP for devices that do not answer gNMI** | gNMI first. An address that no gNMI credential answers is tried over SNMP, then SSH, as before. |

**gNMI port** is 9339, the port IANA assigned to gNMI, unless you change it; devices often listen on 6030 (Arista), 57400 (Cisco IOS XR, Nokia), 32767 (Juniper), or 50051. Tick the gNMI credentials to try: they are tried in order, and a device that refuses the connection, does not answer, or times out is not tried with the rest. Each call has three times the network's SNMP timeout, at least 5 and at most 60 seconds. [Test a credential](#test-a-credential) asks a device for its capabilities before you scan.

For each device, NerdPoll sends one `Capabilities` request and then one `Get` per path, encoded as `JSON_IETF`, or `JSON` when a device offers only that:

| Path | What NerdPoll reads from it |
| --- | --- |
| `/system/state` | Host name and domain, software version, boot time (the uptime) |
| `/interfaces` | Each interface's name, description, type, MTU, speed, admin and operational status, MAC, IPv4 and IPv6 addresses, port-channel membership (`aggregate-id`), and switch-port mode and VLANs. A subinterface other than 0 becomes an interface of its own, named as the device names it, else `<interface>.<index>`. |
| `/lldp` | LLDP neighbors: system name, port, management address, and capabilities |
| `/network-instances` | VRFs (each `L3VRF` instance and its interfaces), VLANs, BGP neighbors and their state (with the local AS and router ID), and OSPFv2 neighbors |
| `/components` | Hardware: the chassis' model and serial number, and its modules, cards, power supplies, fans, and transceivers, as in [Hardware](#hardware) |

- A path the device does not answer for is read as empty and logged once per device: `<address>: over gNMI, no answer for /components; read the rest.` A device that answers none of them is logged and not stored.
- A device that offers neither `JSON_IETF` nor `JSON` (some offer only `PROTO`) is logged and not stored: `gNMI answered with <credential>, but offers neither JSON_IETF nor JSON (PROTO), so NerdPoll cannot read it.`
- A credential the device refuses is logged by name, `gNMI with <credential> failed: ...`, and the next one is tried. A device that does not answer the gNMI port is quiet in the log unless gNMI comes first, or the device was read over gNMI before.
- The vendor and platform come from the device's models and its hardware's manufacturer: Arista EOS, Cisco IOS XR, IOS XE, and NX-OS, Junos, Nokia SR Linux, and Nokia SR OS. A device read this way shows **Read by** `gNMI (OpenConfig)` on its page, and a `gNMI` tag in **Devices**. It has no sysObjectID, so it matches a device already known by address, then serial number, then name.
- Devices read over gNMI join the same network as the rest: their LLDP neighbors make links to devices read over SNMP or SSH, and they go to NerdGram, the topology export, feeds, NetBox, and the Map the same way. [Prometheus targets](integrations.md#prometheus) list only devices read over SNMP, since those are what an SNMP exporter can scrape.
- NerdPoll never sends `Set` or `Subscribe`: its gRPC client has neither call (see [Security](security.md#discovery)). It reads each path once per scan, when the scan reaches the device.

#### Turn on gNMI

Each platform needs its gNMI server turned on, a certificate for it, and an account NerdPoll can sign in with. Give that account read-only rights: NerdPoll needs nothing else. These are the usual commands on recent releases. The exact syntax changes between releases, so check your platform's gNMI guide before you rely on them.

| Platform | What to turn on | Usual port |
| --- | --- | --- |
| Arista EOS | `management api gnmi`, then `transport grpc default`, with `ssl profile <profile>` for TLS. The OpenConfig models are on by default. | 6030 |
| Cisco IOS XR | `grpc`, with `port 57400`. TLS is on unless you add `no-tls`. The OpenConfig models ship with the release. | 57400 |
| Cisco IOS XE | `gnmi-yang`, then `gnmi-yang secure-server` with `gnmi-yang secure-trustpoint <trustpoint>`. It needs `aaa new-model`. | 9339 |
| Cisco NX-OS | `feature grpc`, with `grpc certificate <trustpoint>`. On older releases, install the OpenConfig package (`mtx-openconfig-all`) as well. | 50051 |
| Junos | `set system services extension-service request-response grpc ssl port 32767 local-certificate <certificate>`. | 32767 |
| Nokia SR Linux | A `system grpc-server` instance with `admin-state enable` and `gnmi` among its services. Many images have one on the management network already. | 57400 |
| Nokia SR OS | `configure system grpc admin-state enable` and `gnmi admin-state enable`, with a TLS server profile, in model-driven mode. Turn on the OpenConfig models too. | 57400 |

Then add a [gNMI credential](#1-add-credentials) and use **Test** on one device. It lists the models the device offers: NerdPoll needs the `openconfig-system`, `openconfig-interfaces`, `openconfig-lldp`, `openconfig-network-instance`, and `openconfig-platform` models. If some are missing, NerdPoll reads the rest, and the scan log names the paths it could not read.

### Command sets

Every command is read-only: `show`, `display`, `get`, or a RouterOS `print`. NerdPoll picks the set from the platform name. The parsers were written against these releases, and a later release that changes its output may be read only in part: see [More platforms](#more-platforms).

| Platform | Identity | Interfaces | Port-channels | VRFs | VLANs | Neighbors | ARP | OSPF | BGP |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Cisco IOS and IOS-XE | `show version` | `show interfaces` | `show etherchannel summary` | `show ip vrf interfaces` | `show vlan brief`, `show interfaces trunk` | `show cdp neighbors detail`, `show lldp neighbors detail` | `show ip arp` | `show ip ospf neighbor`, `show ipv6 ospf neighbor` | `show ip bgp summary`, `show bgp ipv6 unicast summary` |
| Cisco NX-OS | `show version` | `show interface` | `show port-channel summary` | `show vrf interface` | `show vlan brief`, `show interface trunk` | `show cdp neighbors detail`, `show lldp neighbors detail` | `show ip arp` | `show ip ospf neighbors`, `show ospfv3 neighbors vrf all` | `show ip bgp summary vrf all`, `show bgp ipv6 unicast summary vrf all` |
| Arista EOS | `show version`, `show hostname` | `show interfaces` | `show port-channel` | `show vrf` | `show vlan brief`, `show interfaces trunk` | `show lldp neighbors detail` | `show ip arp` | `show ip ospf neighbor`, `show ipv6 ospf neighbor` | `show ip bgp summary vrf all`, `show ipv6 bgp summary vrf all` |
| Juniper Junos | `show version`, `show chassis hardware` | `show interfaces terse` | `show lacp interfaces` (and `aenet` units in `show interfaces terse`) | `show route instance detail` | `show vlans extensive` | `show lldp neighbors` | `show arp no-resolve` | `show ospf neighbor`, `show ospf3 neighbor` | `show bgp summary` (IPv4 and IPv6) |
| Huawei VRP | `display version`, `display current-configuration \| include sysname` | `display ip interface brief` | `display eth-trunk` | `display ip vpn-instance verbose` | `display vlan` | `display lldp neighbor` | `display arp` | `display ospf peer` | `display bgp peer` |
| H3C and HPE Comware | `display version`, `display current-configuration \| include sysname` | `display ip interface brief` | — | — | — | `display lldp neighbor-information verbose` | `display arp` | `display ospf peer` | `display bgp peer ipv4` |
| Fortinet FortiOS | `get system status` | `get system interface physical` | — | — | — | — | `get system arp` | `get router info ospf neighbor` | `get router info bgp summary` |
| Palo Alto Networks PAN-OS | `show system info` | `show interface all` | `show interface all` (aggregate groups) | `show interface all` (virtual routers) | — | `show lldp neighbors all` | `show arp all` | — | `show routing protocol bgp summary` |
| MikroTik RouterOS | `/system resource print`, `/system identity print`, `/system routerboard print` | `/ip address print terse` | — | — | — | `/ip neighbor print detail` | `/ip arp print terse` | `/routing ospf neighbor print` | `/routing bgp session print` |
| Any other platform | `show version` | — | — | — | — | `show cdp neighbors detail`, `show lldp neighbors detail` | — | — | — |

A device that answered SNMP gets only the neighbor commands: its interfaces, port-channel members, VRFs, VLANs, ARP table, and OSPF and BGP neighbors come from SNMP. A FortiGate has no neighbor command in its set, so SSH adds nothing to one that answered SNMP. The other commands run only on devices polled over SSH alone, and the ARP command only when the crawl is on. A command several readings share, such as PAN-OS `show interface all`, runs once. Cisco IOS-XR uses the IOS and IOS-XE set.

![The rest of the network form: SNMP timing, SSH neighbor collection and SSH discovery, and the neighbor crawl with its scope.](images/network-form-options.png)

### Neighbor crawl

**Also poll CDP, LLDP, OSPF, and BGP neighbors whose address is inside the crawl scope**: when a polled device reports a neighbor's management address, or an OSPF neighbor in the Full or 2-Way state, or an established BGP peer, NerdPoll adds that address to the scan.

- **Hops from the targets** (1 to 5, default 2): how far from the original targets the crawl may go.
- **Crawl scope**: the blocks a neighbor's address must be in, IPv4 or IPv6 of any size. Left empty, the scope is the private ranges only (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10`, and the IPv6 unique local block `fc00::/7`), so a neighbor's public address is not followed unless you add its block.
- Exclusions always win, and an address is never probed twice in one scan.
- The scan log says which neighbors were followed, and names those that were not because they are outside the crawl scope or excluded.

The log says which neighbor led to each new address, for example `following LLDP neighbor dist1.example.com at 192.0.2.11.` or `following OSPF neighbor 198.51.100.70.`

#### Neighbors without a management address

Some devices advertise a neighbor's name and MAC address over CDP or LLDP but no management address, so there is nothing to crawl to. With the crawl on, NerdPoll looks the neighbor up:

1. In the polling device's ARP table: the neighbor's chassis MAC (from LLDP) gives an address. For a device read over SNMP the table is IP-MIB `ipNetToMediaTable`; for one read over SSH alone, the platform's ARP command.
2. Otherwise in DNS, by the name the neighbor advertised.

The log says which worked, for example `198.51.100.65: LLDP neighbor wan-sw1.example.com reports no management address; its MAC 02:00:00:00:51:01 is 198.51.100.81 in the ARP table.`, or that neither did. The address found is shown on the device's page with `found by ARP` or `found by DNS`, and it must still be inside the crawl scope to be followed. DNS lookups use the NerdPoll machine's resolver (in Docker, the container's).

### Schedule

Turn on **Scan on a schedule** and pick **How often**: every 15 minutes, 30 minutes, hour, 4 hours, 12 hours, day, or week.

NerdPoll checks for due networks every 30 seconds. A due network that is already scanning is skipped until its next interval. Scheduled scans show **Schedule** as their trigger. `NERDPOLL_SCHEDULER=off` stops all scheduled scans, and the other work of that check too (see [Environment variables](configuration.md#environment-variables)); on-demand scans still run.

## 3. Scan

**Scan now** on a network starts a scan. If one is already queued or running for that network, you are taken to it instead. **Scans** lists every run. A scan's page shows its log as it runs, and **Cancel scan** stops it. See [Scans](features.md#scans).

**Settings & outputs** (administrators) controls **Scans at the same time** (1 to 8; more wait in a queue), **Scan history kept per network**, and whether viewers may start and cancel scans.

## How a scan works

1. NerdPoll expands the targets into addresses, removes the exclusions, and logs how many addresses it will probe.
2. Up to **Hosts at once** addresses are probed in parallel. For each, the SNMP credentials are tried in order (after the gNMI credentials, when [gNMI](#gnmi-polling) comes first). An address where none answers is quiet in the log. A credential that fails for another reason, such as an authentication error, is logged by name. An address where none answers gets a [TCP probe](#reachability); with [SSH discovery](#ssh-discovery) on, an address whose port 22 answers it is then tried over SSH.
3. With the first credential that answers, NerdPoll reads the system group, the interface, address, and ENTITY tables, the LLDP and CDP neighbor tables, and the OSPF and BGP neighbor tables (and the ARP table when the crawl is on). A table the agent does not answer for, while it still answers the rest, is read as empty. When no SNMP credential answers, NerdPoll tries [gNMI](#gnmi-polling) if the network uses it, then SSH if [SSH discovery](#ssh-discovery) is on.
   A device that answers, then stops answering partway through its tables (a busy agent, a lost reply), is not stored as if those rows were gone. NerdPoll first asks once more from the last row it read, since one lost reply is common. If the device still does not answer, the poll is incomplete: a device NerdPoll already knows keeps everything stored before, is not marked unreachable, and records no change, and the log names the table it stopped on (`stopped answering while NerdPoll read ifDescr`). A device seen for the first time is stored from what was read, and the next scan reads it in full.
4. If the network asks for it, SSH adds CDP and LLDP neighbors.
5. NerdPoll matches the answer to a device it already knows: by address, else by serial number and sysObjectID, else by sysName and sysObjectID (unless the name is a factory default such as `switch` or `router`). A device read over SSH alone has no sysObjectID, so it matches by address, then serial number, then name. A device that answers on two addresses in one scan is stored once, and the log says `same device as`.
6. With the crawl on, neighbors that report no management address are looked up in the ARP table and in DNS, and neighbors and routing peers inside the crawl scope join the queue (never a link-local IPv6 address). Neighbors outside it, or excluded, are named in the log and skipped.
7. When every address is done, each known device of this network whose address was probed and that did not answer is marked **no management access** if it answered the TCP probe, else **unreachable**. It keeps its last data. A device whose address is no longer in the targets is left as it was. The log names each address that answered only TCP.
8. If a NerdGram connection sends after each scan, the network's diagram is sent. See [Sending diagrams to NerdGram](nerdgram.md).

### When NerdPoll restarts during a scan

A scan of a large range can run for hours, so a restart (an upgrade, a host reboot, `docker compose up` with a new image) does not lose it. While it runs, a scan saves a checkpoint every 10 seconds: how far through its addresses it has gone (every address before that point is done), the neighbors the crawl added, the devices that answered, the addresses that answered TCP only, and the ARP tables read so far. It also keeps the network as it was when the scan began, for change history.

- **On stop.** When NerdPoll stops (`SIGTERM`, as `docker compose down` and `docker stop` send), a running scan saves its checkpoint and stops; a queued scan stays queued. The log says `NerdPoll is stopping: this scan stops here, and resumes where it left off when NerdPoll starts again.`
- **On start.** The scan resumes from its checkpoint, and queued scans run in order. The log says `NerdPoll stopped while this scan ran, and started again: the scan resumes.`, then how many addresses were done and the address it carries on from. Addresses that were in flight at the stop are probed again; no address before the checkpoint is.
- **After a crash.** A scan that stopped without saving (a killed process, a power cut) resumes from its last checkpoint, at most 10 seconds old. One that had saved none starts again from the first address.
- **Targets changed.** If the network's targets, exclusions, crawl scope, or crawl settings changed while NerdPoll was stopped, the checkpoint no longer fits: the scan starts again from the first address and says so.
- **When it completes.** A resumed scan marks silent devices, ages devices, and records changes as any scan does, against the network as it was when the scan first began.

A cloud scan reads its account again from the start: it is short, and its regions, subscriptions, or projects are read whole. A resumed scan is marked **Resumed** beside its status on **Scans** and on its page (`Resumed ×2` for a second resume), and the API gives `resumes`. A crypto scan resumes the same way: see [Run a crypto scan](crypto.md#run-a-crypto-scan).

## How long a scan takes

What a scan costs is set by the addresses that answer nothing: NerdPoll waits out every SNMP credential's timeouts on each, then the TCP probe. A device that answers is read in a second or two. So the network form shows, under **Hosts at once**, what a scan of its targets takes when nothing answers: the addresses to probe (the targets less the exclusions), the seconds each silent one costs with the ticked credentials, **Timeout**, and **Retries**, and the scan at this many hosts at once. When that is more than half an hour, it also says how long it would take at 256 at once. Neighbors the crawl follows add to it.

| Targets | Silent addresses | One credential, defaults, 32 at once | Same, 256 at once |
| --- | --- | --- | --- |
| /24 | 254 | under a minute | under a minute |
| /20 | 4,094 | about 12 minutes | about 1.5 minutes |
| /16 | 65,534 | about 3.1 hours | about 23 minutes |

While a scan runs, its row on **Scans** and its page show the time left, from its rate so far (`about 12 min left`). Crypto scans show the same on their tab.

A large range scans best with the credential most devices use ticked first, **Hosts at once** raised as far as the network and the devices' SNMP agents allow, and **Timeout** left at 2 seconds or less. Split a very large estate into several networks to scan them on different schedules; **Scans at the same time** on **Settings & outputs** runs that many at once.

## Reachability

A device that answers neither SNMP nor SSH may be down, or it may be up with SNMP and SSH blocked: its community changed, an access list was tightened, or SNMP was turned off. To tell these apart, NerdPoll probes each such address over TCP.

- **The probe.**
  - NerdPoll opens a TCP connection to ports 22 (SSH), 443 (HTTPS), and 830 (NETCONF), all three at once, each with a 1.5-second limit.
  - It closes each connection as soon as it opens and sends nothing over it. The device's own log may show a connection that closed before it said anything.
  - ICMP ping is not used: it needs raw sockets, which NerdPoll's container does not have.
- **What counts as an answer.** A port that accepts the connection (`open`) or resets it (`refused`) shows that something at the address is up. A timeout, or an ICMP error such as host unreachable, is no answer.
  - A firewall in the path that rejects connections for the hosts behind it also sends resets. Then a device that is down can show as **no management access**. **TCP** on the device page says which ports answered.
- **A known device** that answers TCP is marked **no management access** (`reachable` in the API).
  - Its page says which ports answered, such as `22 open, 830 open`.
  - The dashboard counts it in its own tile, and the device table's status filter has it.
  - It keeps its last data. The next scan that gets an SNMP or SSH answer marks it **up** again.
  - A known device that does not answer TCP either is **unreachable**, as before.
- **A new address that answers only TCP** is not added to the inventory: it could be any server. The scan log names up to 20 such addresses with what answered, then counts the rest: `3 addresses answer TCP but neither SNMP nor SSH, so NerdPoll cannot read them: ...`. If one of them is a network device, check its SNMP credentials and access list.
- **Cost.** An address that gets no SNMP or SSH answer takes up to 1.5 seconds longer, within the same **Hosts at once**.
- **Cloud networks** are read from the providers' APIs and are never probed.

## Endpoints

**Collect endpoints** on a network's form (off by default, and only with an SNMP credential ticked, since endpoints are read over SNMP) records the hosts on each switch's access ports: which MAC address is on which port, in which VLAN, and the IP addresses the network's ARP tables give it. It answers "where is this laptop plugged in?" from the device search.

- **The forwarding table**, read over SNMP from every device that answers SNMP in the scan:
  - Q-BRIDGE-MIB `dot1qTpFdbTable`, whose filtering database ID is taken as the VLAN.
  - Without it, BRIDGE-MIB `dot1dTpFdbTable`, with no VLAN (shown as `—`).
  - A Cisco switch with no Q-BRIDGE-MIB table keeps one BRIDGE-MIB table per VLAN. NerdPoll reads the table of each VLAN that has an access port, with the same credential: over SNMPv2c the community `<community>@<vlan>`, over SNMPv3 the context `vlan-<vlan>`. The SNMP view on the switch must allow it. A VLAN that does not answer is skipped.
  - Only learned entries count (status `learned`); static, self, and other entries are left out.
  - Devices read over SSH alone have no endpoints: NerdPoll does not run MAC-table commands.
- **What is an endpoint.** A MAC address on a port where a host can be. These ports are left out, because they see every MAC behind them: a port with a CDP or LLDP neighbor, a trunk, a port-channel, and a member of a port-channel. The switch's own interface MACs are left out too.
- **IP addresses.** The scan reads the ARP table of every device that answers SNMP, and gives each endpoint the addresses those tables have for its MAC: at most 4, in numeric order. A MAC with many addresses is usually a router or a proxy. An endpoint with no ARP entry in this scan keeps the addresses it had.
- **Where to see them.**
  - The switch's page has **Endpoints**, with port, VLAN, MAC, IP address, and last seen, and a filter.
  - **Search devices** also matches an endpoint's MAC, in any common form (`02:00:00:a1:00:01`, `02-00-00-a1-00-01`, `0200.00a1.0001`), or its IP address, and lists the switch it is on.
- **How many, and for how long** (**Settings › Scanning**):
  - **Endpoints kept per device** (100 to 50,000, default 2,000). A switch with more keeps the first, in port order, and the scan log says how many it had.
  - **Endpoint retention (days)** (1 to 365, default 30). An endpoint seen again keeps its first-seen time. One not seen for that long is deleted after the next completed scan of any network of devices.
- **Turning it off** on a network, and saving, deletes the endpoints of that network's devices. The audit log records how many.
- **The scan log** says how many endpoints each switch has, then `Endpoints: <n> endpoints on <n> devices, <n> with an IP address from the ARP tables.`
- **Personal data.** A MAC address and an IP address can identify a person's computer or phone. Where data protection law applies, collect endpoints only where you have a reason to, keep the retention short, and see [Security](security.md#discovery).
- **NerdGram** does not draw endpoints: they stay in NerdPoll.

## Configuration backups

**Back up each device's configuration over SSH at every scan** on a network's form (off by default, and only with an SSH credential ticked) keeps each device's configuration in NerdPoll: what is in it now, what it was, and what changed between two scans, without another tool.

- **How it is read.** After a device is polled, NerdPoll signs in over SSH with the credential that worked for it before (its SSH neighbors, or SSH discovery), then the network's other SSH credentials in order, checks the host key against the one pinned (pinning it if there was none), and runs one read-only command for the device's platform. It waits up to 60 seconds for the output.

  | Platform | Command |
  | --- | --- |
  | Cisco IOS and IOS-XE, NX-OS, Arista EOS | `show running-config` |
  | Juniper Junos | `show configuration \| display set` |
  | Huawei VRP, HPE Comware | `display current-configuration` |
  | Fortinet FortiOS | `show` |
  | Palo Alto Networks PAN-OS | `show config running` |
  | MikroTik RouterOS | `/export terse` |

  A device of another platform has no command, and the scan log says so. The SSH user needs the privilege to read the configuration: on IOS, privilege 15, or a view that allows `show running-config`.
- **What is kept.** The configuration as the device printed it, with line endings made Unix and the lines that change on every read left out: `!Time:`, `! Last configuration change at`, `! NVRAM config last updated at`, Junos `## Last commit:`, FortiOS `#conf_file_ver=`, and the RouterOS export's date line. It is kept only when its masked text (below) differs from the device's newest backup, so a scan that finds nothing new keeps nothing, and a changed secret alone is no change. Output of 2 MB or more, an empty answer, or an answer that is the device refusing the command is not kept, and the log says why.
- **Encrypted.** Each backup is encrypted with AES-256-GCM like every stored secret, bound to its row, and re-encrypted by [`rotate-key`](data-and-backups.md#rotate-the-key). See [Security](security.md#configuration-backups).
- **Masked.** Pages, diffs, and the API show each backup with its secrets as `<masked>`: enable, user, and line passwords and secrets, SNMP communities and SNMPv3 keys, TACACS+, RADIUS, BGP, OSPF, NTP, and IKE keys, Wi-Fi passphrases, private keys and certificates' key blocks, and the same on Junos, VRP and Comware, FortiOS, PAN-OS, and RouterOS. The backup says how many it masked.
- **Unmasked**, as the device printed it, only for an administrator, from **Download** after a confirmation; each download is in the audit log as `config.download`, with the device and the backup, never its text.
- **How many.** **Configuration backups kept per device** (**Settings › Scanning**, 1 to 1,000, default 50). When a device has more, the oldest go first. Deleting a device deletes its backups; turning backups off on a network keeps those already taken.
- **Changes.** A new backup after the first is a change in the device's [history](#change-history): `configuration changed: backup 12 → backup 15 (+3 −1 lines)`, under **Configuration** on [Changes](features.md#changes), and the [webhook event](webhooks.md#events) `config.changed`. The first backup is the baseline and records nothing. A change never holds a line of the configuration.
- **The scan log** says, for each device, `configuration backed up as backup 15 (53 lines, 10 secrets masked, +3 −1 lines since the last)`, `configuration unchanged since backup 12.`, or why it was not backed up.
- **Where to see them.** The device page's **Configuration** card: the backups, newest first, with how many lines each changed; the selected one with numbered lines; and **Compare**, two backups side by side, each removed line beside the one added in its place. The [API](api.md#routes) has the list, a backup, the diff, and the download.

## Change history

Every scan, of a network of devices or of a cloud account, compares the network as it was when the scan started with the network when it ends, and records each difference as a change. The scan log lists them under `Changes since the last scan:`, or says `No changes since the last scan.`

- **What is compared.**
  - Devices: found, moved here from another network, removed, gone stale, seen again after being stale, and their status (`up`, `no management access`, `unreachable`), OS version, and serial number.
  - Hardware: a module, power supply, fan, or optic added, removed, or replaced by one with another serial number. See [Hardware](#hardware).
  - Interfaces: added, removed, up or down (operational status), and their IPv4 and IPv6 addresses.
  - Links, as NerdGram would draw them (CDP, LLDP, routing, subnet, port-channel, and cloud links): gained and lost. Hybrid links to a device in another network are counted apart.
  - Routing peers (OSPF and BGP, in any VRF): up, down, and no longer reported.
  - Configuration: a new [configuration backup](#configuration-backups), with how many lines were added and removed.
- **A new device is its own baseline.** A device the network did not have before gets one change, **found** (new to NerdPoll) or **moved** (it was in another network), and nothing for its interfaces, links, or peers. A link counts only when the devices at both its polled ends were in the network before the scan.
- **What does not count as a change.** A value the scan could not read this time (an empty OS version, serial number, or interface status) is not a change, and a serial number read for the first time is not a replacement. A device that stops answering keeps what was found before, so its interfaces and links do not change: its status does.
- **Removed and moved.** A device is **removed** when the scan no longer reports it and NerdPoll no longer holds it: a cloud resource that is gone, or a device its network's **Remove after** timer removed (see [Stale devices](#stale-devices)). A device that moved to another network is recorded there, as moved, not here as removed. Each change keeps the device's name, so history stays readable after the device is deleted.
- **Limits.** One scan records at most 10,000 changes, and the log lists the first 20, then `and <n> more.` A value longer than 200 characters is cut short.
- **How long** (**Settings › Scanning**): **Change history (days)** (1 to 3,650, default 90). Older changes are deleted after each scan, and the log says how many.
- **A failed scan** records what it stored before it failed, so the history matches the inventory.
- **Where to see them.** The scan's log and its page (**Changes**), **Scans** (a summary per run), the [Changes](features.md#changes) page, a device's **History**, and [`GET /api/changes`](api.md#routes).
- **What changes hold.** Names, interface names, addresses, versions, and serial numbers, as the inventory shows them. Never a credential, a community, or a host key.

## Stale devices

A device that stops answering stays in the inventory with what was found before, marked `unreachable`. Each network can also age such devices: mark them **stale** after some days, and remove them after more. Both are off for a new network and for networks made before this setting existed. Set them in the network's **Stale devices** section (any kind of network, devices or cloud).

- **Stale after (days)**, 1 to 3,650, set by ticking **Mark a device stale when it stops answering** (30 days to start): a device that has not answered SNMP or SSH (or, for a cloud resource, has not been read) for this many days is marked stale. The scan log says `<name>: stale: not seen in the last <n> days.`, and the change history records it.
- **Remove after (days)**, 1 to 3,650, and more days than Stale after when both are on, set by ticking **Remove a device when it has not answered for longer** (90 days to start, or one more than Stale after): a device that has not answered for this many days is deleted, with its interfaces, neighbors, routing peers, VLANs, and endpoints. The log says `<name>: removed: not seen in the last <n> days.` Its change history keeps its name. A later scan that finds it again adds it as a new device.
- **Leave stale devices out of outputs** (needs Stale after): NerdGram diagrams and [HTTP feeds](integrations.md#push-the-topology-after-each-scan) leave out the network's stale devices, their links, and the hybrid links that end on one. A NerdGram sync says `Sent <n> devices. Left out <k> stale.`, and a feed's body counts them in `leftOutStale`. The [topology export](integrations.md#read-the-topology) leaves them out only when a script asks for it with `omitStale=true`. A NerdGram sync skips a network whose every device is stale: `Skipped: every device is stale.` A device that is not stale and still reports a stale one as its CDP or LLDP neighbor keeps that neighbor, drawn as a device NerdPoll does not poll.
- **When devices age.** Only after a **completed** scan of their network: a failed or cancelled scan marks and removes nothing, so a broken credential or a network outage during a scan does not empty the inventory. Days count from the last time the device answered (the device page's **Last answered**), not from the scan.
- **Still there.** A device that answers TCP on a management port but neither SNMP nor SSH (`no management access`, see [Reachability](#reachability)) is there: it is never marked stale or removed, and answering TCP again takes the stale mark off.
- **Seen again.** A scan that reaches a stale device again takes the mark off, and the change history records `seen again after being stale`.
- **Changing the timers.** A longer Stale after, or none, takes the mark off the devices it no longer covers when you save; saving never removes a device. The next completed scan applies the new timers.
- **Cloud networks.** A cloud scan removes a resource that is gone from a region, subscription, or project it read whole, at once. The timers age what the scan no longer reads: resources in a region taken out of the network's scope, for example.
- **Where to see it.** **Devices** dims a stale device and shows a `stale` pill next to its status; **Status** › **Stale** lists only stale devices, and `GET /api/devices?stale=true` does the same. The device's page says since when it is stale.

## What NerdPoll reads

For each device that answers SNMP:

| Data | Source |
| --- | --- |
| Name, description, uptime, contact, location, sysObjectID, services | SNMPv2-MIB system group |
| Interfaces: name, alias, type, MTU, speed, admin and operational status, MAC | IF-MIB `ifTable` and `ifXTable` |
| Port-channel (LAG) members | IEEE8023-LAG-MIB `dot3adAggPortAttachedAggID`, then IF-MIB `ifStackTable` for ports stacked under a port-channel |
| The VRF of each interface | MPLS-L3VPN-STD-MIB `mplsL3VpnIfConfTable` |
| VLANs and each switch port's VLANs | Q-BRIDGE-MIB `dot1qVlanStaticName`, `dot1qVlanCurrentEgressPorts`, `dot1qVlanCurrentUntaggedPorts`, and `dot1qPvid`, through BRIDGE-MIB `dot1dBasePortIfIndex`; on a Cisco switch with no Q-BRIDGE-MIB VLANs, CISCO-VTP-MIB `vtpVlanName` and `vlanTrunkPortTable` and CISCO-VLAN-MEMBERSHIP-MIB `vmVlan` |
| IPv4 addresses and prefixes | IP-MIB `ipAddrTable` |
| IPv6 addresses and prefixes | IP-MIB `ipAddressTable` (loopback and link-local addresses are left out) |
| Neighbors | LLDP-MIB and CISCO-CDP-MIB, with IPv4 or IPv6 management addresses, plus SSH when the network asks for it |
| ARP table, when the crawl or endpoint collection is on | IP-MIB `ipNetToMediaTable` |
| Forwarding table, when endpoint collection is on | Q-BRIDGE-MIB `dot1qTpFdbTable`, else BRIDGE-MIB `dot1dTpFdbTable`, through `dot1dBasePortIfIndex`; on a Cisco switch with no Q-BRIDGE-MIB table, `dot1dTpFdbTable` in each access VLAN's view. See [Endpoints](#endpoints). |
| OSPF neighbors | OSPF-MIB `ospfNbrTable`, and OSPFV3-MIB (RFC 5643) `ospfv3NbrTable` for OSPFv3 (the default routing table only) |
| BGP peers and the local AS | BGP4-MIB `bgpPeerTable` and `bgpLocalAs`, and for IPv6 sessions CISCO-BGP4-MIB `cbgpPeer2Table`, BGP4-V2-MIB-JUNIPER `jnxBgpM2PeerTable`, or ARISTA-BGP4V2-MIB `aristaBgp4V2PeerTable` (the default routing table only) |
| The device's own router IDs | OSPF-MIB `ospfRouterId`, OSPFV3-MIB `ospfv3RouterId`, BGP4-MIB `bgpIdentifier`, and the local identifier in the Cisco and Arista BGP tables |
| Model and serial number | ENTITY-MIB: the chassis' `entPhysicalModelName` and `entPhysicalSerialNum` |
| Hardware | ENTITY-MIB `entPhysicalTable`: see [Hardware](#hardware) |

Every read is a GET or a walk. NerdPoll never sets an SNMP value, and over SSH it runs only the read-only commands in [Command sets](#command-sets). For a device read over gNMI, see [gNMI polling](#gnmi-polling).

### Hardware

Each scan walks the whole ENTITY-MIB `entPhysicalTable` (RFC 6933) of a device that answers SNMP and keeps its hardware: the chassis, stack members, modules and line cards, power supplies, fans, and optics (a port with a model or serial number: an SFP, QSFP, or similar). For each it reads the class, the name, the description, the model (`entPhysicalModelName`), the serial number, the hardware, firmware, and software revisions, the maker (`entPhysicalMfgName`), whether it is field-replaceable (`entPhysicalIsFRU`), its position in what holds it, and the part it sits in (`entPhysicalContainedIn`).

- **What is kept.** Chassis, stacks, modules, power supplies, and fans always; any other part only with a model or serial number. Sensors are left out, and so are empty slots and ports with no optic: a part that sat in a slot is listed under the part that holds the slot.
- **How much.** At most 2,000 parts a device. Names and descriptions are cut at 255 characters, serial numbers and revisions at 64.
- **When ENTITY-MIB does not answer.** A poll that lists no hardware keeps what was read before, as for [a table that times out](#how-a-scan-works).
- **Changes.** Once a device has hardware on record, a later scan records a part added, removed, or replaced (the same part, by kind and name, with another serial number) in the device's [history](#change-history): `hardware replaced: TenGigabitEthernet1/1/2, SFP-10G-SR, serial LAB0000O002 → SFP-10G-SR, serial LAB0000O009`. A device's first inventory, as after an upgrade, records nothing.
- **Where it goes.** The device page's **Hardware** card, the Devices search (by a part's serial number), the [topology document](api.md#topology)'s `components`, and [NetBox inventory items](integrations.md#what-nerdpoll-writes).

### Links

A device's page lists its **Links**: the lines the [Map](features.md#map) and NerdGram draw for it. They come from these sources, most trusted first, and a pair of devices already joined by a stronger source gets no weaker link. A link can reach a device in another network, where a cloud network meets a polled router: see [Hybrid links](cloud.md#hybrid-links).

| Kind | Where it comes from | Drawn |
| --- | --- | --- |
| Cloud | What a cloud provider's API says is attached: a subnet to its gateway or endpoint, a VPC to its transit gateway, a VPN tunnel to the customer gateway, a peering, a Direct Connect interface. See [Links](cloud.md#links). | Solid. |
| CDP and LLDP | A neighbor the device reported. Neighbors on the member ports of a port-channel make one link between the two port-channels, labeled `LAG, <n> members`; see [Port-channels](#port-channels). | Solid. |
| OSPF and BGP | An OSPF neighbor in the Full or 2-Way state, or an established BGP peer, labeled `OSPF`, `OSPFv3` (OSPF over IPv6), or `BGP AS <number>`. A neighbor with no address to go by, such as an OSPFv3 neighbor at a link-local address, ends on the router with its router ID: see [IPv6 routing peers](#ipv6-routing-peers). A neighbor NerdPoll did not poll is added as a device named by its address (or its router ID, for one with no usable address), except a cloud gateway's or router's BGP peer, which is drawn through its VPN tunnel or circuit instead. A BGP session between a polled router and a cloud gateway is drawn between them: see [Hybrid links](cloud.md#hybrid-links). | Dashed (inferred). |
| Shared subnet | Two polled devices with addresses in the same point-to-point subnet (IPv4 `/29` to `/31`, IPv6 `/112` to `/127`) and no one else in it, labeled `subnet <block>`, or `subnet <block>, VRF <name>` when both ends are in that VRF. Two different VRFs never make a link: see [VRFs](#vrfs). | Dashed (inferred). |

**Drawn** is how the [Map](features.md#map) and NerdGram draw each kind; the map's **Tables** view says it in words for each link.

![A router's routing peers (three BGP, one OSPF, and one OSPFv3 neighbor) and the start of its links: two cloud IPsec tunnels to a transit gateway, then LLDP links.](images/device-links.png)

Inferred links are a best guess: a device NerdPoll cannot see, such as a provider's switch, may sit between the two ends. LANs and loopbacks never make a subnet link, and neither do two interfaces with the same address: that is a duplicate address, not the two ends of a link.

### Port-channels

A port-channel (LAG, EtherChannel, aggregated Ethernet, Eth-Trunk) joins several ports into one link. NerdPoll draws it as one link, not one line per port:

- **Membership**: over SNMP, from IEEE8023-LAG-MIB's attached aggregator for each port, then from IF-MIB `ifStackTable`. In `ifStackTable` a port counts as a member only when it is stacked under an interface that is a port-channel. An interface is a port-channel when its type is `ieee8023adLag` (161) or its name starts like one: `Port-channel`, `Po`, `ae`, `bond`, `Eth-Trunk`, `Bridge-Aggregation`, `lag`, or `Trk`. Sub-interfaces and VLAN interfaces are stacked too and are not members. Over SSH, from each platform's port-channel command in [Command sets](#command-sets).
- **On the device page**: **Interfaces** gets a **Port-channel** column. A member says `Member of <port-channel>`, and a port-channel says how many members it has.
- **Links**: CDP or LLDP neighbors on member ports become one link between the two port-channels, labeled `LAG, <n> members`. The device page lists the member ports under each end. When only one end reports its port-channel, that end uses it. When the far end is a device NerdPoll did not poll, the link goes to that device and names its ports, for example `port5, port6`.
- **In NerdGram**: one edge per port-channel, between the port-channel interfaces, with the same label.

H3C and HPE Comware port-channels are not yet read over SSH; over SNMP they are.

### VRFs

A VRF (a routing instance, VPN instance, or virtual router) keeps its own routing table, so the same subnet can be in use in two VRFs at once. NerdPoll reads which VRF each interface and each routing peer is in, and uses it so that a reused subnet does not draw a false link.

- **Interfaces**: over SNMP, from MPLS-L3VPN-STD-MIB `mplsL3VpnIfConfTable`; over SSH, from each platform's VRF command in [Command sets](#command-sets). The default table, which vendors call `default`, `global`, or `master`, is stored as no VRF. A device without the MIB or the command shows no VRFs, and its links are drawn as before.
- **Routing peers**: an OSPF neighbor is in the VRF of the interface the device names for it. A BGP peer is in the VRF its output names: NX-OS and EOS read `show ip bgp summary vrf all`, and Junos lists each peer's routing instance under it in `show bgp summary`. BGP4-MIB, OSPF-MIB, and IOS `show ip bgp summary` read only the default table, so their peers are in no VRF.
- **On the device page**: **Interfaces** gets a **VRF** column when any interface is in one, and so does **Routing peers**.
- **Links**: two interfaces are *compatible* unless both are in VRFs and the names differ. An interface in no VRF is compatible with any, because a VRF name means something only on its own device: a provider edge's VRF interface facing a customer router's default table is the most common VRF link there is.
  - A point-to-point subnet joins two interfaces only when each is compatible with the other and with no other interface in that subnet. With no VRFs this is the "exactly two" rule. A subnet reused in VRFs `RED` and `BLUE` on four devices draws a `RED` link and a `BLUE` link instead of nothing. Two devices whose only shared subnet is in `RED` on one and `BLUE` on the other get no link.
  - An OSPF or BGP neighbor ends on the device that holds its address in a compatible VRF. When several devices do, only one in the neighbor's own VRF counts; otherwise none is drawn. A neighbor NerdPoll did not poll is a separate device per VRF, so two customers' routers at the same address are two devices, each with `VRF <name>` in its platform.
  - A cloud subnet's VRF is its VPC or VNet, so the same rules apply there.
- **In NerdGram**: each interface carries its VRF, and a subnet link within one VRF names it in its label.

Two VRF-lite routers that call the same VRF by different names get no subnet link between those interfaces; their CDP, LLDP, OSPF, and BGP links are unaffected. Not yet read: IOS BGP sessions inside a VRF, per-VRF OSPF and BGP over SNMP (which needs SNMPv3 contexts), Comware VRFs, and Cisco's pre-standard MPLS-VPN-MIB.

### VLANs

NerdPoll reads each switch's VLANs, with their names, and each switch port's VLANs: an **access** port is in one VLAN, and a **trunk** carries a list of VLANs and sends one of them untagged, its **native** VLAN.

- **Over SNMP**: Q-BRIDGE-MIB first. A port that sends any VLAN tagged is a trunk that carries every VLAN it sends, and its native VLAN is its untagged one (its PVID); a port that sends only untagged frames is an access port in its PVID. Q-BRIDGE-MIB counts bridge ports, which BRIDGE-MIB maps to interfaces. A Cisco Catalyst that reports no VLANs there is read from CISCO-VTP-MIB (the VLAN names, and each trunk's allowed VLANs and native VLAN, for ports that are trunking) and CISCO-VLAN-MEMBERSHIP-MIB (each access port's VLAN).
- **Over SSH**, on devices polled over SSH alone: IOS, NX-OS, and EOS read the names and access ports from `show vlan brief`, and each trunk's native and allowed VLANs from `show interfaces trunk` (`show interface trunk` on NX-OS); the other sections of that output, such as the VLANs active or forwarding, are not read. A port that `show vlan brief` lists in more than one VLAN and the trunk command does not list is a trunk carrying those VLANs. Junos reads `show vlans extensive`, whose member lines say tagged or untagged and access or trunk. VRP reads `display vlan`: a port tagged (TG) in any VLAN is a trunk whose untagged (UT) VLAN is native, and a port untagged in one VLAN only is an access port. Comware is not read yet.
- **What is kept**: VLAN IDs 1 to 4094. Cisco's FDDI and Token Ring VLANs (1002 to 1005, named `fddi-default`, `token-ring-default`, `fddinet-default`, and `trnet-default`) are left out. A trunk that allows every VLAN, 1 to 4094, is stored as *all VLANs*. A port the device does not place in a VLAN, such as a routed port, has none.
- **On the device page**: a **VLANs** card lists each VLAN with its name, its access ports, and the trunks that carry it (a port-channel, not its members). **Interfaces** gets a **VLANs** column: `Access 10 (USERS)`, `Trunk 10,20,30-32 · native 1 (default)`, or `Trunk all VLANs`.
- **In NerdGram**: each interface NerdPoll sends carries `switchportMode`, `accessVlan`, `trunkVlans` (left out for all VLANs), and `nativeVlan`, and the document carries one `vlans` list of IDs and names. NerdGram writes the VLAN line of a link's label from these, so NerdPoll does not put VLANs in its own labels. Where two switches give one VLAN ID different names, the name from the device that sorts first by name is sent.

A port-channel's VLANs are the port-channel's own; on a switch that reports them only on the members, each member has them. NerdPoll does not group devices by VLAN: that is a later step.

### IPv6 routing peers

BGP4-MIB describes only IPv4 sessions, and OSPF-MIB only OSPFv2. NerdPoll also reads IPv6 BGP sessions and OSPFv3 neighbors, and the device's own router ID for each session, so routers that peer over IPv6 are linked too.

- **BGP over SNMP**: from the vendor's own BGP peer table, which lists IPv4 and IPv6 sessions: Cisco CISCO-BGP4-MIB `cbgpPeer2Table`, Juniper BGP4-V2-MIB-JUNIPER `jnxBgpM2PeerTable`, and Arista ARISTA-BGP4V2-MIB `aristaBgp4V2PeerTable`. A session that BGP4-MIB lists too is taken once, from the vendor table. The Juniper and Arista tables number each routing instance without naming it: NerdPoll reads the lowest-numbered one, the default (master) instance, and sessions in other instances only over SSH. CISCO-BGP4-MIB is read for the default table only.
- **OSPFv3 over SNMP**: OSPFV3-MIB (RFC 5643) `ospfv3NbrTable`, the standard MIB. Its index names the interface and the neighbor's router ID; its address is the neighbor's link-local one. Older Cisco IOS releases that implement only the pre-standard CISCO-OSPFv3-MIB draft are not read.
- **Over SSH**, on devices polled over SSH alone: IOS reads `show ipv6 ospf neighbor` and `show bgp ipv6 unicast summary`, NX-OS `show ospfv3 neighbors vrf all` and `show bgp ipv6 unicast summary vrf all`, EOS `show ipv6 ospf neighbor` and `show ipv6 bgp summary vrf all`, and Junos `show ospf3 neighbor` (its `show bgp summary` already lists IPv6 sessions). IOS prints a long IPv6 address on a line of its own; NerdPoll joins it to the line under it. IOS and EOS print no OSPFv3 neighbor address, so those neighbors are known by router ID alone. The device's own router ID comes from the `router identifier` line of a BGP summary and the process line of IOS and EOS OSPFv3 output.
- **The router ID**: each session stores the device's own BGP identifier or OSPF router ID for it (**Own router ID** on the device page; `localId` in the API). Where the device does not say, it is left empty.
- **Links**: an IPv6 BGP session at a global address ends on the device that holds it, as an IPv4 one does. A session with no address to go by (an OSPFv3 neighbor, or BGP over link-local addresses) is matched by router ID: the far router is the one device whose own sessions report that router ID, or that holds it as an address, such as a loopback; the far interface is that of its one session of the same kind, also with no address, back to one of this device's router IDs. Two devices that claim one router ID, two parallel adjacencies between the same routers, or a far router whose side was not read draw no link. A router NerdPoll did not poll is added as a device named by its router ID, with `OSPFv3 neighbor, router ID <id>` or `BGP peer, AS <n>` as its platform. The link is labeled `OSPFv3` for OSPF over IPv6 and `BGP AS <number>` for BGP.
- **On the device page**: **Routing peers** names OSPF over IPv6 `OSPFv3`, marks a link-local address `link-local`, and links a neighbor known only by router ID to its router from the **Router ID** column.
- **The crawl**: an IPv6 BGP peer at a global address inside the crawl scope joins the queue like any other. A link-local address (`fe80::/10`) is never followed: it names an interface on one link, not a place to poll a device.

### More platforms

FortiOS, PAN-OS, and MikroTik RouterOS have command sets of their own, and Huawei VRP and H3C Comware give their OSPF and BGP peers over SSH. Each platform's output changes between releases. The parsers follow the layouts in these releases; a line they do not recognize is skipped, never guessed.

| Platform | Written for | What is read, and what is not |
| --- | --- | --- |
| Huawei VRP | V200R0xx (VRP 5.x and 8.x `display` output) | OSPF: `display ospf peer` gives each neighbor's router ID, address, state, and the interface from its area line, plus the device's own router ID. `display ospf peer brief` is not used: it has no neighbor address. BGP: `display bgp peer`, the IPv4 unicast peers of the public instance. An AS number in asdot form (`65000.20`) is stored as a plain number (`4259840020`). |
| H3C and HPE Comware | Comware 7 | OSPF: `display ospf peer`, a table with each neighbor's router ID, address, state, and interface. BGP: `display bgp peer ipv4`; Comware 7 refuses `display bgp peer` without an address family. A peer marked `*` (created dynamically) is read like any other. |
| Fortinet FortiOS | 7.0 to 7.4 | `get system status` gives the model, version and build (`7.4.3 build 2573`), host name, and serial number. `get system interface physical` lists physical ports only, with their IPv4 and IPv6 addresses, link status, and speed: VLAN interfaces, loopbacks, aggregates, and tunnels are not in it. OSPF and BGP come from `get router info ospf neighbor` and `get router info bgp summary`. NerdPoll reads no LLDP neighbors from a FortiGate. A FortiGate with several VDOMs answers router commands only inside a VDOM, which a single command cannot enter, so its routing peers may be missing. |
| Palo Alto Networks PAN-OS | 10.x and 11.x, legacy routing engine | `show system info` gives the model, version, host name, and serial number (a VM that reports `unknown` gets none). `show interface all` gives hardware ports with state, speed, and MAC; logical interfaces (subinterfaces, loopbacks, tunnels) with every address; aggregate groups (port-channels); and each interface's virtual router, stored as its VRF (`default` is the default table). `show lldp neighbors all` gives neighbors. `show routing protocol bgp summary` gives each virtual router's BGP peers, its router ID, and the virtual router as the peer's VRF. A firewall on the Advanced Routing Engine answers other commands, so its BGP peers are not read. OSPF is not read. NerdPoll sends each command on its own SSH exec channel: if a PAN-OS release does not answer commands there, the version probe finds nothing and the device is skipped with the log line above. |
| MikroTik RouterOS | 7 | `/system resource print` gives the version and board, `/system identity print` the name, and `/system routerboard print` the model and serial number (a CHR has no routerboard: its board name stands in for the model). `/ip address print terse` lists interfaces that have an address, skipping disabled and invalid ones. `/ip neighbor print detail` lists neighbors found by MNDP, CDP, and LLDP in one table; the local interface is the port, not the bridge it belongs to. RouterOS 7 says which protocols found each neighbor: one that only CDP found is stored as CDP, any other as LLDP, because NerdPoll's model has no MNDP kind. `/routing ospf neighbor print` and `/routing bgp session print` give OSPF neighbors and BGP sessions (a session appears once the peer has answered; the `E` flag marks it established). RouterOS 6 has no `/routing bgp session`, so its BGP peers are not read. |

## Vendor and platform

NerdPoll names the vendor from the IANA enterprise number in sysObjectID (`1.3.6.1.4.1.<number>`), and the platform and OS version from sysDescr. It knows the common network vendors: Cisco, Juniper, Arista, HPE and Aruba, Extreme, Fortinet, Palo Alto Networks, Check Point, F5, Huawei, MikroTik, Ubiquiti, Dell, Nokia, and more, and the power and edge gear found beside them: APC, Eaton, Vertiv, CyberPower, Raritan, Server Technology, Synology, QNAP, Cisco Meraki, TP-Link, Axis, and Hikvision. **MIBs & vendors** lists every enterprise number it knows.

Platforms recognized from sysDescr include Cisco IOS, IOS-XE, IOS-XR, NX-OS, ASA, and AireOS, Junos, Arista EOS, FortiOS, PAN-OS, MikroTik RouterOS, ArubaOS and ArubaOS-CX, HPE ProCurve, Huawei VRP, ExtremeXOS, SonicOS, pfSense, OPNsense, VMware ESXi, Windows, FreeBSD, and Linux.

The role (router, switch, firewall, wireless, server, power) comes from the platform when it implies one, and otherwise from the SNMP sysServices value. A UPS or PDU management card from APC, Eaton, Vertiv, CyberPower, Raritan, or Server Technology is `power`: its sysServices would otherwise call it a router. An administrator can change it on the device's page.

## MIBs

Standard MIBs are built in. **Import MIB files** on **MIBs & vendors** adds vendor MIBs. Files can be `.mib`, `.my`, or `.txt`, and several can be imported at once.

- Import a MIB after the MIBs it imports. NerdPoll checks each file and names any dependency that is missing.
- A product MIB (for example a vendor's `*-PRODUCTS-MIB`) lets NerdPoll name a device's model from its sysObjectID. The name appears under the device's sysObjectID, and in the **Model** column when the device does not report a model. Importing or deleting a MIB updates these names at once, without a rescan.
- **OID lookup** translates both ways: `1.3.6.1.2.1.31.1.1.1.1` to `IF-MIB::ifName`, or the name back to the OID.

A MIB can be deleted only after the MIBs that import it.

## The inventory

The dashboard shows the first page of discovered devices. **Devices** is the full inventory: search by name, address, vendor, platform, model, or serial; filter by status (or stale), vendor, and network; sort any column; choose the page size; and **Export** the current filter: the devices as CSV or JSON, their interfaces, or their endpoints. See [Devices](features.md#devices).

A device's page shows its identity, how it was polled (SNMP, or SSH alone), its neighbors, routing peers, links, and its interfaces. Administrators can set its **Role** (up to 40 characters) and **Site** (up to 80), forget its SSH host key, or delete it. A later scan keeps a role or site that is set; one cleared to empty is filled again from what the scan finds. A deleted device returns if a later scan finds it again. Deleting a network keeps its devices, without a network, and deletes its scan runs and their logs; its change history stays, without the network's name.

## See also

- [Getting started](getting-started.md)
- [Features](features.md)
- [Sending diagrams to NerdGram](nerdgram.md)
- [Troubleshooting](troubleshooting.md#scans)
