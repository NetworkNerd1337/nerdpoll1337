# Discovering networks

How NerdPoll finds devices with SNMP and SSH, what you set up for it, and what each scan reads.

[Back to the documentation index](README.md)

Administrators set up credentials and networks. Everyone can browse the results. Controllers, virtualization hosts, and cloud accounts are read through their API instead: see [Reading network controllers](controllers.md), [Reading virtualization hosts](virtualization.md), and [Reading cloud accounts](cloud.md) for AWS, Azure, and GCP.

## Contents

- [Prepare your devices](#prepare-your-devices)
  - [MIBs to allow in the read view](#mibs-to-allow-in-the-read-view)
  - [A read-only SSH account](#a-read-only-ssh-account)
- [1. Add credentials](#1-add-credentials)
  - [SNMPv3 fields](#snmpv3-fields)
  - [gNMI fields](#gnmi-fields)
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
  - [Device messages](#device-messages)
    - [Turn on device messages](#turn-on-device-messages)
    - [What starts a scan](#what-starts-a-scan)
    - [What such a scan does](#what-such-a-scan-does)
    - [The usual ports](#the-usual-ports)
- [3. Scan](#3-scan)
- [How a scan works](#how-a-scan-works)
  - [A device that stops answering partway](#a-device-that-stops-answering-partway)
  - [How a device is recognized](#how-a-device-is-recognized)
  - [When NerdPoll restarts during a scan](#when-nerdpoll-restarts-during-a-scan)
- [How long a scan takes](#how-long-a-scan-takes)
- [Reachability](#reachability)
  - [The TCP probe](#the-tcp-probe)
  - [A known device that answers only TCP](#a-known-device-that-answers-only-tcp)
  - [A new address that answers only TCP](#a-new-address-that-answers-only-tcp)
- [Endpoints](#endpoints)
  - [How endpoints are read](#how-endpoints-are-read)
  - [Where to see endpoints](#where-to-see-endpoints)
  - [How many endpoints are kept, and for how long](#how-many-endpoints-are-kept-and-for-how-long)
- [Configuration backups](#configuration-backups)
  - [How a configuration is read](#how-a-configuration-is-read)
  - [What a backup keeps](#what-a-backup-keeps)
  - [How secrets in a backup are protected](#how-secrets-in-a-backup-are-protected)
  - [Where to see configuration changes](#where-to-see-configuration-changes)
- [Change history](#change-history)
  - [What is compared](#what-is-compared)
  - [What counts as a change](#what-counts-as-a-change)
  - [Crypto scans and plan checks](#crypto-scans-and-plan-checks)
  - [Limits and retention](#limits-and-retention)
  - [Where to see changes](#where-to-see-changes)
- [Stale devices](#stale-devices)
  - [When devices age](#when-devices-age)
  - [Stale devices in outputs](#stale-devices-in-outputs)
  - [Where to see stale devices](#where-to-see-stale-devices)
- [What NerdPoll reads](#what-nerdpoll-reads)
  - [Hardware](#hardware)
  - [Access points](#access-points)
  - [Redundancy](#redundancy)
  - [Spanning tree](#spanning-tree)
  - [IPsec tunnels](#ipsec-tunnels)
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

- **SNMPv3 (preferred)**: a user with the authPriv security level, SHA-256 or stronger authentication, and AES privacy. Give it a read-only view with [the MIBs below](#mibs-to-allow-in-the-read-view). Allow it only from NerdPoll's address with the device's SNMP access list.
- **SNMPv2c**: a read-only community, also limited by an access list. SNMPv2c sends the community in clear text, so use it only where SNMPv3 is not available.
- **LLDP or CDP** turned on, if you want links between devices. Many devices expose neighbors over SNMP (LLDP-MIB, CISCO-CDP-MIB). If yours do not, NerdPoll can read them over SSH.
- **SSH (optional)**: an account that can run only [read-only commands](#a-read-only-ssh-account).
- **gNMI (optional)**: the device's gNMI server turned on, and a read-only user. See [Turn on gNMI](#turn-on-gnmi).
- **Firewalls**: allow UDP 161 from NerdPoll to the devices, and TCP 22 if you use SSH. If you use gNMI, allow its TCP port too.

### MIBs to allow in the read view

| To read | Include |
| --- | --- |
| The device, its interfaces, addresses, neighbors, and hardware (the minimum) | The system group, IF-MIB, IP-MIB, LLDP-MIB, CISCO-CDP-MIB (on Cisco), and ENTITY-MIB |
| Port-channel members | IEEE8023-LAG-MIB |
| VRFs | MPLS-L3VPN-STD-MIB. On Cisco, also CISCO-VRF-MIB, or the older MPLS-VPN-MIB (`1.3.6.1.3.118`). |
| VLANs | BRIDGE-MIB and Q-BRIDGE-MIB. On Cisco Catalyst, also CISCO-VTP-MIB and CISCO-VLAN-MEMBERSHIP-MIB. |
| Model, version, and serial number of devices that keep them elsewhere: see [Facts from the vendor's MIB](#facts-from-the-vendors-mib) | Your vendor's MIB, listed there |
| **ARP and IPv6 neighbors** (optional), to find a neighbor that reports no management address by its MAC, and the addresses of [endpoints](#endpoints) | IP-MIB `ipNetToMediaTable` and `ipNetToPhysicalTable`. On older Cisco IOS, also CISCO-IETF-IP-MIB. |
| [Spanning tree](#spanning-tree) | BRIDGE-MIB |
| Access points, on a wireless controller: see [Access points](#access-points) | Your controller's MIB, listed there |
| Gateways that share an address, firewall pairs, and vPC pairs: see [Redundancy](#redundancy) | CISCO-HSRP-MIB (on Cisco), VRRP-MIB, and VRRPV3-MIB. On a firewall, your vendor's MIB, listed there. For vPC pairs, CISCO-VPC-MIB. |
| IPsec tunnels: see [IPsec tunnels](#ipsec-tunnels) | Your vendor's MIB, listed there |
| **OSPF and BGP** (optional), for routing neighbors and routed links | OSPF-MIB and BGP4-MIB |
| OSPF neighbors inside a VRF, on Cisco | CISCO-CONTEXT-MAPPING-MIB, and OSPF-MIB in each VRF's SNMPv3 context: see [OSPF inside a VRF](#ospf-inside-a-vrf) |
| **EIGRP and IS-IS** (optional), for the same | CISCO-EIGRP-MIB and ISIS-MIB. On Cisco, also CISCO-IETF-ISIS-MIB. |
| OSPFv3 and IPv6 BGP sessions: see [IPv6 routing peers](#ipv6-routing-peers) | OSPFV3-MIB and your vendor's BGP MIB: CISCO-BGP4-MIB, BGP4-V2-MIB-JUNIPER, or ARISTA-BGP4V2-MIB |

A device need not have every MIB. NerdPoll reads what is there.

### A read-only SSH account

The account needs read-only commands, and nothing else if the platform allows it:

- `show` on most platforms, and `display` on Huawei and H3C.
- `get` and `show` on FortiOS. Use a read-only administrator profile. Its LLDP neighbors also need `diagnose lldprx neighbor details`, or `diagnose lldp rx neighbor details` from 7.6.3. An account that may not run `diagnose` gives everything else.
- `show` on PAN-OS. Use the **Device administrator (read-only)** role.
- `print` on MikroTik RouterOS. Use a user in the `read` group.

[Command sets](#command-sets) lists the commands each platform gets. [Configuration backups](#configuration-backups) need more privilege on some platforms.

## 1. Add credentials

Open **Credentials** and use **Add credential** for the sets your devices accept: **Add SNMP v2c**, **Add SNMP v3**, **Add SSH**, or **Add gNMI**.

NerdPoll encrypts every secret before it is stored and never shows it again. An edit form shows only whether a secret is set. See [Stored credentials](security.md#stored-credentials).

Every kind has a **Name** and a **Description**. The other fields are:

| Kind | Fields |
| --- | --- |
| SNMPv2c | **Community string**. |
| SNMPv3 | **SNMPv3 user name**, **Security level**, the authentication and privacy protocols with their passphrases, and **Context**. See [SNMPv3 fields](#snmpv3-fields). |
| SSH | **SSH user name**, then a **Password**, a **Private key** (PEM or OpenSSH format), or both. **Key passphrase** if the key has one. |
| gNMI | **gNMI user name** and **Password**, a client certificate, or both, and how it connects. See [gNMI fields](#gnmi-fields). |

An SSH credential reads neighbors from the CLI. It also polls devices that do not answer SNMP, when the network turns on [SSH discovery](#ssh-discovery), and reads [configuration backups](#configuration-backups).

These rules hold for every credential:

- Secrets must use printable ASCII characters.
- Credential names are unique.
- A private key is checked when you save it. One that cannot be read with the passphrase given is refused.
- A credential that a network uses cannot be deleted until you remove it from that network.
- A credential's kind cannot change: create a new one instead.

### SNMPv3 fields

| Field | Choices |
| --- | --- |
| **Security level** | authPriv, authNoPriv, noAuthNoPriv |
| **Authentication protocol** | SHA (SHA-1), SHA256, SHA384, SHA512, SHA224, MD5 (legacy) |
| **Authentication passphrase** | At least 8 characters |
| **Privacy protocol** | AES-128, AES-256 (Blumenthal), AES-256 (Reeder / Cisco), DES (legacy) |
| **Privacy passphrase** | At least 8 characters |
| **Context** | Usually empty |

Prefer authPriv, SHA256 or stronger, and AES.

- **AES-256** has two variants, because vendors derive the key differently. Cisco uses the Reeder variant, and most others use Blumenthal. If one does not answer, try the other.
- **DES** is turned off in current Node.js builds. A device that only offers DES needs `NODE_OPTIONS=--openssl-legacy-provider`. See [Configuration](configuration.md#environment-variables).

### gNMI fields

| Field | What it is |
| --- | --- |
| **gNMI user name** and **Password** | Sent with each call as gRPC metadata. |
| **CA certificate** (PEM, optional) | Signs the devices' certificates. Empty uses the system's trusted roots. |
| **TLS name** (optional) | For devices whose certificates hold a name rather than each device's address. |
| **Client certificate**, **Client key**, and **Key passphrase** (optional) | For mutual TLS. |
| **Connect without TLS (plain text)** | For a lab only, and the form says so. The password and everything the device sends then cross the network unencrypted. |

NerdPoll connects with TLS by default and always checks the device's certificate. Nothing turns that check off. A certificate that is not PEM is refused, and so is a client key that does not belong to its client certificate.

### Test a credential

**Test** on a credential contacts one device you name, now. The test is recorded in the audit log.

| Kind | What the test does | Port |
| --- | --- | --- |
| SNMP | Reads the system group and reports `SNMP answered: <sysName>.` | 161 |
| SSH | Signs in, runs `show cdp neighbors detail`, and reports how many CDP neighbors are in the output. | 22 |
| gNMI | Asks for the device's capabilities (the gNMI `Capabilities` call, and nothing else) and reports `gNMI answered: version <v>, <n> models (<m> OpenConfig).` | The one you give: 9339, the IANA port, unless you change it. 57400 and 6030 are common too. |

- **SNMP:** if nothing answers, the test says `No SNMP answer. Check the address, the credential, the device's SNMP access list, and any firewall on UDP 161.`
- **SSH:** if NerdPoll already knows the device, the presented host key must match the stored one. The test does not store a key.
- **gNMI:** the result also gives the transport, the encodings, and the models the device supports. A failure says what to check:
  - For a failed handshake, the CA certificate and TLS name.
  - For a refused connection, the port.
  - For a refused sign-in, the user's gNMI access.

## 2. Define a network

Open **Networks**, then **Add network**. A network is a set of targets, the credentials to try on them, and how and when to scan.

![The network form: name, site, description, targets, exclusions, and the SNMP credentials to try.](images/network-form.png)

| Field | What it does |
| --- | --- |
| **Name** | A unique label, up to 80 characters. NerdGram uses it for the diagram's file name. |
| **Kind** | **Devices (SNMP and SSH)**, a [controller](controllers.md), a [virtualization product](virtualization.md), or a [cloud account](cloud.md). Fixed once the network is saved. |
| **Site** | Given to devices found here, up to 80 characters. Shown in NerdGram. |
| **Description** | Free text for people, up to 1,000 characters. |

**Site** is copied onto a device when it is found here, and onto a device whose site is empty. A device keeps the site it has. Changing a network's Site later does not change the devices already found: set theirs on each device's page.

In a cluster, **Polled by** chooses the nodes that read the network. See [Choose which nodes poll a network](distributed.md#choose-which-nodes-poll-a-network). To add many networks at once, see [Import networks](features.md#import-networks).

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

| Target | How to write it |
| --- | --- |
| IPv4 block | From `/16` to `/32`, from its network address: `192.0.2.0/24`, not `192.0.2.7/24`. |
| IPv4 range | In full (`198.51.100.10-198.51.100.40`), or with the last octet only (`203.0.113.5-9`). |
| Single address | IPv4, or IPv6 in any valid form. IPv6 is shown in its short form (`2001:db8::1`). |
| IPv6 block | From `/112` to `/128`, from its network address (`2001:db8:20::/120`). |
| Host name | Resolved when the scan runs, to every IPv4 and IPv6 address it has. |

- **Addresses skipped in a block:** the network and broadcast addresses of an IPv4 block larger than `/31`. In an IPv6 block larger than `/127`, the all-zeros address, which is the subnet-router anycast address.
- **Larger IPv6 blocks** are too big to sweep. List those devices one by one, or let the [neighbor crawl](#neighbor-crawl) find them.
- **Host names:** each address is tried in turn, IPv4 first, until one answers. Addresses in the exclusions are skipped.

**Exclusions** are never probed, not even by the [neighbor crawl](#neighbor-crawl). They take the same forms as targets, plus IPv4 and IPv6 blocks of any size. Write a block from any address in it: `10.0.0.0/8`, or `192.0.2.7/24` for all of `192.0.2.0/24`. Its network and broadcast addresses are excluded too.

One network has these limits:

| Limit | Value |
| --- | --- |
| Addresses the targets cover | 65,536 |
| Text in each of Targets, Exclusions, and Crawl scope | 20,000 characters |
| Credentials to try | 20 SNMP, 20 SSH, and 20 gNMI |

As you type, the form shows how many addresses the targets add up to. It names any line it cannot read.

### SNMP

Tick the credentials to try, in order. For each address NerdPoll tries them one at a time and polls with the first that answers.

- Put the credential most of your devices use first. Every wrong one costs a timeout on each new address that does not accept it.
- A device NerdPoll already knows is asked first with the credential that answered it last time. A later scan of it costs no wrong-credential timeouts.
- A network needs at least one SNMP credential unless [SSH discovery](#ssh-discovery) or [gNMI](#gnmi-polling) is on.

| Field | Default | Range | What it does |
| --- | --- | --- | --- |
| **Port** | 161 | 1 to 65535 | The SNMP port on the devices. |
| **Timeout (ms)** | 2000 | 250 to 30000 | How long to wait for each answer. |
| **Retries** | 1 | 0 to 5 | How many times to resend a request that got no answer. |
| **Hosts at once** | 32 | 1 to 256 | How many addresses are probed in parallel. In a cluster, how many by each node. |

An address that does not answer costs about **Timeout** × (**Retries** + 1) for each credential tried, then 1.5 seconds of [TCP probe](#reachability). With the defaults and one credential, that is 5.5 seconds. A /24 with 32 hosts at once then takes under a minute even when nothing answers.

The form shows the estimate for its targets as you type: see [How long a scan takes](#how-long-a-scan-takes). Raise **Hosts at once** for large, sparse ranges. Lower it for slow links, or for devices that rate-limit SNMP.

### SSH neighbor collection

**SSH neighbors for SNMP devices** chooses when NerdPoll also signs in over SSH to read neighbors:

| Choice | What a scan does |
| --- | --- |
| **Never** | SNMP only. |
| **When SNMP finds no neighbors** | Runs the platform's neighbor commands on a device that answered SNMP but reported no CDP or LLDP neighbors. This is common when those MIBs are not exposed. |
| **Always, in addition to SNMP** | Runs them on every device that answered SNMP, and merges the results. |

Tick the SSH credentials to try. They are tried in order, on port 22, until one signs in. Each command has 20 seconds to finish. The commands come from the platform SNMP identified: see [Command sets](#command-sets).

#### SSH host keys

The first SSH connection to a device records its host key (`SHA256:...`), shown on the device's page. This holds for neighbors, SSH discovery, and configuration backups alike.

A later connection that presents a different key is refused and logged: `The device presented a different SSH host key than the one stored.` NerdPoll does not sign in.

- The device's page says so in a banner, with the time it was first seen.
- [Change history](#change-history) records it once, not at every scan.
- It ends when the device presents the stored key again, or when an administrator forgets the stored key.

The change may be expected, for example after a replacement or a reinstall. If so, an administrator chooses **Forget host key** on the device, and the next scan records the new key.

### SSH discovery

**Poll devices that do not answer SNMP over SSH** reads a device over SSH alone. It works like this:

1. An address that no SNMP credential answers gets the [TCP probe](#reachability).
2. If its port 22 answers, NerdPoll tries the SSH credentials in order, each with 8 seconds to sign in.
3. It asks for the version, trying these read-only commands in turn until one output names an operating system it knows. A device answers the others with an error.
   - `show version` (Cisco, Arista, Juniper)
   - `display version` (Huawei, H3C)
   - `show system info` (PAN-OS)
   - `get system status` (FortiOS)
   - `/system resource print` (MikroTik RouterOS)
4. It runs that platform's [command set](#command-sets).

The command set reads the host name, model, serial number, interfaces and their addresses, port-channel members, VRFs, and VLANs. It also reads neighbors, and OSPF and BGP neighbors. With the crawl or endpoint collection on, it reads the ARP and IPv6 neighbor tables, and with endpoint collection the MAC address table. Not every platform has every command.

An address with nothing on port 22 is not kept waiting for SSH, so SSH discovery costs a large, sparse range almost nothing.

- **On the device's page:** **Read by** says `SSH only (no SNMP answer)`. The device has no sysObjectID, so its vendor and platform come from the version output.
- **No answer on port 22:** the address is skipped quietly, the same as one that does not answer SNMP.
- **Slow links:** the TCP probe waits 1.5 seconds. A device whose port 22 takes longer to answer is not tried over SSH, and no network setting changes that limit. [Test a credential](#test-a-credential) waits up to 10 seconds, so it can show whether SSH works there.
- **Role:** FortiOS and PAN-OS devices found this way get the role `firewall`, and RouterOS devices `router`. A controller that lists its access points gets `wireless`. Other platforms get `router` when they list routing peers.
- **No SNMP at all:** with SSH discovery on, a network may have no SNMP credentials, to be polled over SSH alone.
- **Unknown system:** a device whose version output names no operating system NerdPoll knows is logged and skipped, as below.

`<address>: signed in over SSH with <credential>, but no version command (show version, display version, show system info, get system status, /system resource print) names a network operating system NerdPoll knows. Skipped.`

> **Warning:** SSH discovery sends the credential to every address in the targets that answers on port 22 and not on SNMP. Use it only with targets you trust, prefer SSH keys over passwords, and keep the account read-only. See [Security](security.md#discovery).

### gNMI polling

NerdPoll can read a device over [gNMI](https://github.com/openconfig/reference/blob/master/rpc/gnmi/gnmi-specification.md), in OpenConfig models, as well as over SNMP. **Use gNMI** chooses when:

| Choice | What a scan does |
| --- | --- |
| **Never** (the default) | SNMP and SSH only. Nothing dials the gNMI port. |
| **For devices that do not answer SNMP** | SNMP first. An address that no SNMP credential answers is tried over gNMI before SSH discovery. |
| **First, then SNMP for devices that do not answer gNMI** | gNMI first. An address that no gNMI credential answers is tried over SNMP, then SSH, as before. |

- **gNMI port** is 9339, the port IANA assigned to gNMI, unless you change it. Devices often listen on 6030 (Arista), 57400 (Cisco IOS XR, Nokia), 32767 (Juniper), or 50051.
- **Credentials:** tick the gNMI credentials to try. They are tried in order. A device that refuses the connection, does not answer, or times out is not tried with the rest.
- **Timeout:** each call has three times the network's SNMP timeout, at least 5 and at most 60 seconds.

[Test a credential](#test-a-credential) asks a device for its capabilities before you scan.

#### What NerdPoll reads over gNMI

For each device, NerdPoll sends one `Capabilities` request and then one `Get` per path. Answers are encoded as `JSON_IETF`, or `JSON` when a device offers only that. It reads each path once per scan, when the scan reaches the device.

| Path | What NerdPoll reads from it |
| --- | --- |
| `/system/state` | Host name and domain, software version, boot time (the uptime) |
| `/interfaces` | Each interface's name, description, type, MTU, speed, admin and operational status, MAC, and IPv4 and IPv6 addresses. Port-channel membership (`aggregate-id`), and switch-port mode and VLANs. VRRP groups, and the ARP and IPv6 neighbor tables when the crawl or endpoint collection is on. |
| `/lldp` | LLDP neighbors: system name, port, management address, and capabilities |
| `/network-instances` | VRFs (each `L3VRF` instance and its interfaces), VLANs, BGP neighbors and their state (with the local AS and router ID), and OSPFv2 and IS-IS neighbors. The MAC address table (`fdb`), when endpoint collection is on. |
| `/components` | Hardware: the chassis' model and serial number, and its modules, cards, power supplies, fans, and transceivers, as in [Hardware](#hardware) |

A subinterface other than 0 becomes an interface of its own, named as the device names it, else `<interface>.<index>`.

NerdPoll never sends `Set` or `Subscribe`: its gRPC client has neither call (see [Security](security.md#discovery)).

#### Devices read over gNMI

- **Vendor and platform** come from the device's models and its hardware's manufacturer. NerdPoll knows Arista EOS, Cisco IOS XR, IOS XE, and NX-OS, Junos, Nokia SR Linux, and Nokia SR OS.
- **In NerdPoll:** the device's page shows **Read by** `gNMI (OpenConfig)`, and **Devices** a `gNMI` tag.
- **Matching:** the device has no sysObjectID, so it matches a known device by address, then serial number, then name.
- **Links and outputs:** gNMI devices join the same network as the rest. Their LLDP neighbors make links to devices read over SNMP or SSH. They go to NerdGram, the topology export, feeds, NetBox, and the Map the same way.
- **VRRP:** OpenConfig gives a group's addresses and priority, and does not say which router is the master. The role is **Unknown**.
- **Prometheus:** [Prometheus targets](integrations.md#prometheus) list only devices read over SNMP, since those are what an SNMP exporter can scrape.

#### When gNMI answers only in part

- **A path with no answer** is read as empty and logged once per device: `<address>: over gNMI, no answer for /components; read the rest.` A device that answers none of the paths is logged and not stored.
- **No JSON encoding:** some devices offer only `PROTO`. They are logged and not stored: `gNMI answered with <credential>, but offers neither JSON_IETF nor JSON (PROTO), so NerdPoll cannot read it.`
- **A refused credential** is logged by name, `gNMI with <credential> failed: ...`, and the next one is tried.
- **No answer on the gNMI port** is quiet in the log, unless gNMI comes first or the device was read over gNMI before.

#### Turn on gNMI

Each platform needs its gNMI server turned on, a certificate for it, and an account NerdPoll can sign in with. Give that account read-only rights: NerdPoll needs nothing else.

These are the usual commands on recent releases. The exact syntax changes between releases, so check your platform's gNMI guide before you rely on them.

| Platform | What to turn on | Usual port |
| --- | --- | --- |
| Arista EOS | `management api gnmi`, then `transport grpc default`, with `ssl profile <profile>` for TLS. The OpenConfig models are on by default. | 6030 |
| Cisco IOS XR | `grpc`, with `port 57400`. TLS is on unless you add `no-tls`. The OpenConfig models ship with the release. | 57400 |
| Cisco IOS XE | `gnmi-yang`, then `gnmi-yang secure-server` with `gnmi-yang secure-trustpoint <trustpoint>`. It needs `aaa new-model`. | 9339 |
| Cisco NX-OS | `feature grpc`, with `grpc certificate <trustpoint>`. On older releases, install the OpenConfig package (`mtx-openconfig-all`) as well. | 50051 |
| Junos | `set system services extension-service request-response grpc ssl port 32767 local-certificate <certificate>`. | 32767 |
| Nokia SR Linux | A `system grpc-server` instance with `admin-state enable` and `gnmi` among its services. Many images have one on the management network already. | 57400 |
| Nokia SR OS | `configure system grpc admin-state enable` and `gnmi admin-state enable`, with a TLS server profile, in model-driven mode. Turn on the OpenConfig models too. | 57400 |

Then add a [gNMI credential](#1-add-credentials) and use **Test** on one device. It lists the models the device offers. NerdPoll needs these:

- `openconfig-system`
- `openconfig-interfaces`
- `openconfig-lldp`
- `openconfig-network-instance`
- `openconfig-platform`

If some are missing, NerdPoll reads the rest, and the scan log names the paths it could not read.

### Command sets

Every command is read-only: `show`, `display`, `get`, or a RouterOS `print`. NerdPoll picks the set from the platform name. The parsers were written against particular releases, and a later release that changes its output may be read only in part: see [More platforms](#more-platforms).

| Platform | Identity | Interfaces | Port-channels | VRFs | VLANs | Neighbors | ARP | OSPF | BGP |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Cisco IOS and IOS-XE | `show version` | `show interfaces` | `show etherchannel summary` | `show ip vrf interfaces` | `show vlan brief`, `show interfaces trunk` | `show cdp neighbors detail`, `show lldp neighbors detail` | `show ip arp` | `show ip ospf neighbor`, `show ipv6 ospf neighbor` | `show ip bgp summary`, `show bgp ipv6 unicast summary`; `show ip bgp vpnv4 all neighbors` and `show bgp vpnv6 unicast all neighbors`, cut to four lines a session with `\| include` |
| Cisco NX-OS | `show version` | `show interface` | `show port-channel summary` | `show vrf interface` | `show vlan brief`, `show interface trunk` | `show cdp neighbors detail`, `show lldp neighbors detail` | `show ip arp` | `show ip ospf neighbors`, `show ospfv3 neighbors vrf all` | `show ip bgp summary vrf all`, `show bgp ipv6 unicast summary vrf all` |
| Arista EOS | `show version`, `show hostname` | `show interfaces` | `show port-channel` | `show vrf` | `show vlan brief`, `show interfaces trunk` | `show lldp neighbors detail` | `show ip arp` | `show ip ospf neighbor`, `show ipv6 ospf neighbor` | `show ip bgp summary vrf all`, `show ipv6 bgp summary vrf all` |
| Juniper Junos | `show version`, `show chassis hardware` | `show interfaces terse` | `show lacp interfaces` (and `aenet` units in `show interfaces terse`) | `show route instance detail` | `show vlans extensive` | `show lldp neighbors` | `show arp no-resolve` | `show ospf neighbor`, `show ospf3 neighbor` | `show bgp summary` (IPv4 and IPv6) |
| Huawei VRP | `display version`, `display current-configuration \| include sysname` | `display ip interface brief` | `display eth-trunk` | `display ip vpn-instance verbose` | `display vlan` | `display lldp neighbor` | `display arp` | `display ospf peer` | `display bgp peer` |
| H3C and HPE Comware | `display version`, `display current-configuration \| include sysname` | `display ip interface brief`, `display interface brief` | `display link-aggregation verbose` | `display ip interface brief` | `display vlan brief`, `display interface brief`, `display port trunk`, `display port hybrid` | `display lldp neighbor-information verbose` | `display arp` | `display ospf peer` | `display bgp peer ipv4` |
| Fortinet FortiOS | `get system status` | `get system interface physical`, `show system interface` | `show system interface` | `show system interface` | `show system interface` | `diagnose lldprx neighbor details`, `diagnose lldp rx neighbor details` | `get system arp` | `get router info ospf neighbor` | `get router info bgp summary` |
| Palo Alto Networks PAN-OS | `show system info` | `show interface all` | `show interface all` (aggregate groups) | `show interface all` (virtual routers) | — | `show lldp neighbors all` | `show arp all` | `show routing protocol ospf neighbor` | `show routing protocol bgp summary` |
| MikroTik RouterOS | `/system resource print`, `/system identity print`, `/system routerboard print` | `/ip address print terse`, `/interface print terse` | `/interface bonding print terse` | `/ip vrf print terse` | `/interface bridge print terse`, `/interface bridge vlan print terse`, `/interface bridge port print terse`, `/interface vlan print terse` | `/ip neighbor print detail` | `/ip arp print terse` | `/routing ospf neighbor print` | `/routing bgp session print`, `/routing bgp peer print status` |
| Any other platform | `show version` | — | — | — | — | `show cdp neighbors detail`, `show lldp neighbors detail` | — | — | — |

These commands read the rest:

| Platform | MAC address table | IPv6 neighbors | Others |
| --- | --- | --- | --- |
| Cisco IOS and IOS-XE | `show mac address-table` | `show ipv6 neighbors` | On IOS-XE, `show ap summary`: [access points](#access-points). `show crypto ipsec sa`, `show crypto ikev2 sa`, `show crypto isakmp sa`: [IPsec tunnels](#ipsec-tunnels) |
| Cisco NX-OS | `show mac address-table` | `show ipv6 neighbor vrf all` | — |
| Arista EOS | `show mac address-table` | `show ipv6 neighbors` | `show mlag detail`, `show mlag interfaces`: [MLAG](#redundancy) |
| Juniper Junos | `show ethernet-switching table` | `show ipv6 neighbors` | `show security ipsec security-associations detail`, `show security ike security-associations detail`: [IPsec tunnels](#ipsec-tunnels) |
| Fortinet FortiOS | — | — | `get vpn ipsec tunnel summary`: [IPsec tunnels](#ipsec-tunnels) |
| Palo Alto Networks PAN-OS | — | — | `show vpn ipsec-sa`, `show vpn ike-sa`: [IPsec tunnels](#ipsec-tunnels) |
| Huawei VRP | `display mac-address` | `display ipv6 neighbors` | — |
| H3C and HPE Comware | `display mac-address` | `display ipv6 neighbors all` | — |
| MikroTik RouterOS | `/interface bridge host print terse` | `/ipv6 neighbor print terse` | — |

- **The MAC address, ARP, and IPv6 neighbor tables** are read when the network [collects endpoints](#endpoints), and the last two also when the crawl is on.
- **A device that answered SNMP** gets only the neighbor commands, with the IPsec commands where the table has them, and the MLAG commands on an Arista switch. Its interfaces, port-channel members, VRFs, VLANs, ARP table, and OSPF and BGP neighbors come from SNMP.
- **The other commands** run only on devices polled over SSH alone.
- **A shared command**, such as PAN-OS `show interface all`, runs once for all the readings that need it.
- **Cisco IOS-XR** uses the IOS and IOS-XE set.

[Configuration backups](#configuration-backups) run one more command, listed there.

![The rest of the network form: SNMP timing, SSH neighbor collection and SSH discovery, and the neighbor crawl with its scope.](images/network-form-options.png)

### Neighbor crawl

**Also poll CDP, LLDP, and routing (OSPF, BGP, EIGRP, IS-IS) neighbors whose address is inside the crawl scope** adds addresses to the scan as polled devices report them. NerdPoll follows:

- A CDP or LLDP neighbor's management address.
- An OSPF neighbor in the Full or 2-Way state.
- An established BGP peer.
- An EIGRP neighbor, and an IS-IS neighbor that is up and gives its address.

Two fields limit how far it goes:

- **Hops from the targets** (1 to 5, default 2): how far from the original targets the crawl may go.
- **Crawl scope**: the blocks a neighbor's address must be in, IPv4 or IPv6 of any size. Left empty, the scope is private addresses only:
  - `10.0.0.0/8`, `172.16.0.0/12`, and `192.168.0.0/16`
  - `100.64.0.0/10`
  - `fc00::/7`, the IPv6 unique local block

A neighbor's public address is therefore not followed unless you add its block. Exclusions always win, and an address is never probed twice in one scan.

The log says which neighbor led to each new address, for example:

- `following LLDP neighbor dist1.example.com at 192.0.2.11.`
- `following OSPF neighbor 198.51.100.70.`

It also names the neighbors it did not follow because they are outside the crawl scope or excluded.

#### Neighbors without a management address

Some devices advertise a neighbor's name and MAC address over CDP or LLDP but no management address, so there is nothing to crawl to. With the crawl on, NerdPoll looks the neighbor up:

1. In the polling device's ARP table, where the neighbor's chassis MAC (from LLDP) gives an address. Over SNMP the tables are IP-MIB `ipNetToMediaTable` and, for IPv6 neighbors, `ipNetToPhysicalTable`. An IPv4 address is preferred. Over SSH alone, it is the output of the platform's ARP and IPv6 neighbor commands, and over gNMI, OpenConfig's neighbor lists.
2. Otherwise in DNS, by the name the neighbor advertised. Lookups use the NerdPoll machine's resolver (in Docker, the container's).

The log says which worked, or that neither did. For example: `198.51.100.65: LLDP neighbor wan-sw1.example.com reports no management address; its MAC 02:00:00:00:51:01 is 198.51.100.81 in the ARP table.`

The address found is shown on the device's page with `found by ARP` or `found by DNS`. It must still be inside the crawl scope to be followed.

### Schedule

Turn on **Scan on a schedule** and pick **How often**: every 15 minutes, 30 minutes, hour, 4 hours, 12 hours, day, or week.

- NerdPoll checks for due networks every 30 seconds.
- A due network that is already scanning is skipped until its next interval.
- Scheduled scans show **Schedule** as their trigger.
- `NERDPOLL_SCHEDULER=off` stops all scheduled scans, and the other work of that check too (see [Environment variables](configuration.md#environment-variables)). On-demand scans still run.

### Device messages

A device can tell NerdPoll that something changed, with an SNMP trap or a syslog message. NerdPoll then scans that device again, and no other. A change shows within about a minute, instead of at the next scheduled scan.

The message only says which device to read. NerdPoll does not store, show, or alert on messages, so it does not take the place of your syslog server. Keep a schedule too: a message over UDP can get lost.

It is off by default, as a whole and for each network.

#### Turn on device messages

1. On **Settings & outputs** › **Device messages**, choose **Turn on**. NerdPoll opens UDP port 1162 for SNMP traps and 1514 for syslog. You can change either, or set it to 0 to leave it out.
2. On **Networks**, edit each network that should use it, and tick **Read a device again when it says that something changed**.
3. Let UDP from your devices reach those ports. In Docker, publish them: see [The usual ports](#the-usual-ports).
4. On the devices, add NerdPoll as a trap receiver, a syslog server, or both. One of them is enough. In a [cluster](distributed.md), send to the master, and to the HA master if you have one.

On Cisco IOS XE, for example, with NerdPoll at 192.0.2.50:

```text
snmp-server enable traps snmp linkdown linkup
snmp-server host 192.0.2.50 version 2c <community> udp-port 1162
logging host 192.0.2.50 transport udp port 1514
```

The card counts what arrives: messages about a change, about something else, from an address that is no device's, and too many at once. It names the last address that is no device's.

#### What starts a scan

| A message about | Examples |
| --- | --- |
| A link | `linkDown` and `linkUp`; `%LINK-3-UPDOWN`, `%ETHPORT-5-IF_DOWN`, Junos `SNMP_TRAP_LINK_DOWN` |
| A neighbor | LLDP, OSPF, and BGP traps; `%OSPF-5-ADJCHG`, `%BGP-5-ADJCHANGE`, `%DUAL-5-NBRCHANGE` |
| The configuration | The configuration traps of Cisco, Juniper, Huawei, H3C, and Fortinet; `%SYS-5-CONFIG_I`, Junos `UI_COMMIT` |
| Redundancy | HSRP, VRRP, and FortiGate high-availability traps; `%HSRP-5-STATECHANGE` |
| Spanning tree | A new root |
| Hardware | A module or power supply put in or taken out |
| A restart | `coldStart` and `warmStart`; `%SYS-5-RESTART` |

- **Traps** can be SNMPv1, SNMPv2c, or SNMPv3 without encryption. NerdPoll does not check the community. It ignores encrypted traps, since it has no key for them, and informs, which wait for an answer.
- **Syslog** is over UDP. NerdPoll knows the usual messages of Cisco, Arista, Juniper, Fortinet, H3C, Huawei, ArubaOS-CX, and MikroTik.
- **The device** is the one that has the address the message came from: its management address, or one of its interfaces'. If two devices have that address, NerdPoll chooses neither. If a NAT is on the way, the address is not the device's, and nothing is scanned.

#### What such a scan does

- NerdPoll waits 15 seconds, so that several messages make one scan.
- It scans a device at most once in 5 minutes. A device that keeps sending gets its next scan when the time is over. Change it with **Minutes between two scans of a device**.
- It waits while a scan or a crypto scan of the network runs.
- It reads everything the network's settings say, configuration backups too, of that device alone. It does not follow neighbors. No other device becomes unreachable or stale, and the schedule stays as it is.
- **Scans** lists it with **Device message** and what the message was about. If nothing changed, NerdPoll sends nothing to your outputs.

#### The usual ports

Devices send traps to UDP 162 and syslog to UDP 514. Many let you choose another port, as in the example above. For one that does not, send the usual ports on to NerdPoll's. NerdPoll then needs no root, which ports below 1024 usually ask for.

**Docker:** publish them in a `compose.override.yaml` next to `compose.yaml`, then run `docker compose up -d`:

```yaml
services:
  nerdpoll:
    ports:
      - "162:1162/udp"
      - "514:1514/udp"
```

Docker Desktop, on macOS and Windows, hides the address a message came from. NerdPoll then finds no device for it. Run NerdPoll on Linux, or with Node.js.

**Node.js on Linux:** redirect them on the machine:

```bash
sudo iptables -t nat -A PREROUTING -p udp --dport 162 -j REDIRECT --to-ports 1162
sudo iptables -t nat -A PREROUTING -p udp --dport 514 -j REDIRECT --to-ports 1514
```

These rules are gone after a restart of the machine. Save them the way your distribution does.

To listen on one address of the machine only, set [`NERDPOLL_MESSAGES_HOST`](configuration.md#environment-variables).

## 3. Scan

**Scan now** on a network starts a scan. If one is already queued or running for that network, you are taken to it instead.

**Scans** lists every run. A scan's page shows its log as it runs, and **Cancel scan** stops it. See [Scans](features.md#scans).

**Settings & outputs** (administrators) controls:

- **Scans at the same time**, 1 to 8. More wait in a queue.
- **Scan history kept per network**.
- Whether viewers may start and cancel scans.

## How a scan works

1. **Targets.** NerdPoll expands the targets into addresses, removes the exclusions, and logs how many addresses it will probe.
2. **Probing.** Up to **Hosts at once** addresses are probed in parallel. The SNMP credentials are tried in order, after the gNMI credentials when [gNMI](#gnmi-polling) comes first.
3. **No SNMP answer.** NerdPoll tries [gNMI](#gnmi-polling) if the network uses it as the fallback. Then the address gets a [TCP probe](#reachability). With [SSH discovery](#ssh-discovery) on, an address whose port 22 answers it is then tried over SSH.
4. **Reading.** With the first SNMP credential that answers, NerdPoll reads the system group and [the device's tables](#what-nerdpoll-reads). A table the agent does not answer for, while it still answers the rest, is read as empty.
5. **SSH neighbors.** If the network asks for it, SSH adds CDP and LLDP neighbors.
6. **Matching.** NerdPoll matches the answer to a device it already knows. See [How a device is recognized](#how-a-device-is-recognized).
7. **Crawl.** With the crawl on, neighbors that report no management address are looked up in the ARP table and in DNS. Neighbors and routing peers inside the crawl scope join the queue, never at a link-local IPv6 address. See [Neighbor crawl](#neighbor-crawl).
8. **Silent devices.** When every address is done, NerdPoll marks this network's known devices whose address was probed and that did not answer. Each is **no management access** if it answered the TCP probe, else **unreachable**. It keeps its last data.
9. **Outputs.** If a NerdGram connection sends after each scan, the network's diagram is sent. See [Sending diagrams to NerdGram](nerdgram.md).

A device whose address is no longer in the targets is left as it was.

What the log says about addresses that do not answer:

- An address where no credential answers is quiet in the log.
- A credential that fails for another reason, such as an authentication error, is logged by name.
- An address that answered only TCP is named in the log, up to a limit: see [Reachability](#reachability).

### A device that stops answering partway

A busy agent or a lost reply can silence a device partway through its tables. NerdPoll does not store it as if the missing rows were gone.

It first asks once more from the last row it read, since one lost reply is common. If the device still does not answer, the poll is incomplete, and the log names the table it stopped on (`stopped answering while NerdPoll read ifDescr`).

- **A device NerdPoll already knows** keeps everything stored before, is not marked unreachable, and records no change.
- **A device seen for the first time** is stored from what was read. The next scan reads it in full.

### How a device is recognized

NerdPoll looks for a device it already knows in this order:

| Read over | Matched by |
| --- | --- |
| SNMP | Address, then serial number and sysObjectID, then sysName and sysObjectID |
| SSH alone, or gNMI (no sysObjectID) | Address, then serial number, then name |

A factory default name such as `switch` or `router` is never used to match. A device that answers on two addresses in one scan is stored once, and the log says `same device as`.

### When NerdPoll restarts during a scan

A scan of a large range can run for hours. A restart (an upgrade, a host reboot, `docker compose up` with a new image) does not lose it. While it runs, a scan saves a checkpoint every 10 seconds. The checkpoint holds:

- How far through its addresses it has gone. Every address before that point is done.
- The neighbors the crawl added.
- The devices that answered, and the addresses that answered TCP only.
- The ARP tables read so far.

The scan also keeps the network as it was when it began, for change history.

- **On stop.** NerdPoll stops on `SIGTERM`, which `docker compose down` and `docker stop` send. A running scan saves its checkpoint and stops. A queued scan stays queued. The log says `NerdPoll is stopping: this scan stops here, and resumes where it left off when NerdPoll starts again.`
- **On start.** The scan resumes from its checkpoint, and queued scans run in order. The log says `NerdPoll stopped while this scan ran, and started again: the scan resumes.` It then says how many addresses were done and the address it carries on from.
- **Addresses in flight** at the stop are probed again. No address before the checkpoint is.
- **After a crash.** A scan that stopped without saving (a killed process, a power cut) resumes from its last checkpoint, at most 10 seconds old. One that had saved none starts again from the first address.
- **Targets changed.** The checkpoint no longer fits if the network's targets, exclusions, crawl scope, or crawl settings changed while NerdPoll was stopped. The scan starts again from the first address and says so.
- **When it completes.** A resumed scan marks silent devices, ages devices, and records changes as any scan does. It compares against the network as it was when the scan first began.

A cloud scan reads its account again from the start. It is short, and its regions, subscriptions, or projects are read whole. A crypto scan resumes from its checkpoint: see [Run a crypto scan](crypto.md#run-a-crypto-scan).

A resumed scan is marked **Resumed** beside its status on **Scans** and on its page (`Resumed ×2` for a second resume). The API gives `resumes`.

## How long a scan takes

The addresses that answer nothing set what a scan costs. NerdPoll waits out every SNMP credential's timeouts on each, then the TCP probe. A device that answers is read in a second or two.

Under **Hosts at once**, the network form shows what a scan of its targets takes when nothing answers:

- The addresses to probe: the targets less the exclusions.
- The seconds each silent one costs, with the ticked SNMP credentials, **Timeout**, and **Retries**.
- The scan's time at this many hosts at once. When that is more than half an hour, also its time at 256 at once.

Neighbors the crawl follows add to it. So does gNMI, which the estimate does not count.

| Targets | Silent addresses | One credential, defaults, 32 at once | Same, 256 at once |
| --- | --- | --- | --- |
| /24 | 254 | under a minute | under a minute |
| /20 | 4,094 | about 12 minutes | about 1.5 minutes |
| /16 | 65,534 | about 3.1 hours | about 23 minutes |

While a scan runs, its row on **Scans** and its page show the time left, from its rate so far (`about 12 min left`). Crypto scans show the same on their tab.

To scan a large range faster:

- Tick the credential most devices use first.
- Raise **Hosts at once** as far as the network and the devices' SNMP agents allow.
- Leave **Timeout** at 2 seconds or less.
- Split a very large estate into several networks, to scan them on different schedules. **Scans at the same time** on **Settings & outputs** runs that many at once.

## Reachability

A device that answers neither SNMP nor SSH may be down. Or it may be up with SNMP and SSH blocked: its community changed, an access list was tightened, or SNMP was turned off. To tell these apart, NerdPoll probes each such address over TCP.

### The TCP probe

- NerdPoll opens a TCP connection to ports 22 (SSH), 443 (HTTPS), and 830 (NETCONF), all three at once, each with a 1.5-second limit.
- It closes each connection as soon as it opens and sends nothing over it. The device's own log may show a connection that closed before it said anything.
- ICMP ping is not used: it needs raw sockets, which NerdPoll's container does not have.
- An address that gets no SNMP or SSH answer takes up to 1.5 seconds longer, within the same **Hosts at once**.
- Cloud networks are read from the providers' APIs and are never probed.

**What counts as an answer.** A port that accepts the connection (`open`) or resets it (`refused`) shows that something at the address is up. A timeout, or an ICMP error such as host unreachable, is no answer.

A firewall in the path that rejects connections for the hosts behind it also sends resets. Then a device that is down can show as **no management access**. **TCP** on the device page says which ports answered.

### A known device that answers only TCP

The device is marked **no management access** (`reachable` in the API).

- Its page says which ports answered, such as `22 open, 830 open`.
- The dashboard counts it in its own tile, and the device table's status filter has it.
- It keeps its last data. The next scan that reads it marks it **up** again.

A known device that does not answer TCP either is **unreachable**.

### A new address that answers only TCP

The address is not added to the inventory: it could be any server. The scan log names up to 20 such addresses with what answered, then counts the rest: `3 addresses answer TCP but neither SNMP nor SSH, so NerdPoll cannot read them: ...`. If one of them is a network device, check its SNMP credentials and access list.

## Endpoints

**Collect endpoints** on a network's form records the hosts on each switch's access ports. For each it keeps the MAC address, the port, the VLAN, and the IP addresses the network's ARP tables give it. It answers "where is this laptop plugged in?" from the device search.

It is off by default.

> **Personal data:** A MAC address and an IP address can identify a person's computer or phone. Where data protection law applies, collect endpoints only where you have a reason to, and keep the retention short. See [Security](security.md#discovery).

### How endpoints are read

NerdPoll reads the forwarding table of every device in the scan, the way it polls that device.

**Over SNMP**, it tries these in order, and takes the first that has entries:

1. Q-BRIDGE-MIB `dot1qTpFdbTable`. Its filtering database ID is taken as the VLAN.
2. On a Cisco switch, BRIDGE-MIB `dot1dTpFdbTable`, which it keeps once per VLAN. NerdPoll reads the table of each VLAN that has an access port, with the same credential.
   - Over SNMPv2c it uses the community `<community>@<vlan>`, over SNMPv3 the context `vlan-<vlan>`.
   - The SNMP view on the switch must allow it. A VLAN that does not answer is skipped.
3. On any other switch, the one BRIDGE-MIB `dot1dTpFdbTable`, with no VLAN (shown as `—`).

**On a device polled over SSH alone**, it runs the platform's MAC address table command: see [Command sets](#command-sets). Entries the switch learned are taken, and static ones are not. FortiOS has no read-only command for it, and NerdPoll runs none on PAN-OS, so firewalls polled over SSH have no endpoints.

**Over gNMI**, it reads the `fdb` of each network instance in OpenConfig. A device that does not serve it has no endpoints.

When a device refuses the command, or does not answer for the table, the endpoints it had stay as they were.

**What is an endpoint.** A learned MAC address (status `learned`) on a port where a host can be. These are left out:

- Static, self, and other entries.
- Ports that see every MAC behind them: a port with a CDP or LLDP neighbor, a trunk, a port-channel, and a member of a port-channel.
- The switch's own interface MACs.

**IP addresses.** The scan reads the ARP table and the IPv6 neighbor table of every device it polls. Each endpoint gets the addresses those tables have for its MAC: at most 4, IPv4 first, each in numeric order. Link-local IPv6 addresses are left out. A MAC with many addresses is usually a router or a proxy. An endpoint with no ARP entry in this scan keeps the addresses it had.

### Where to see endpoints

- The switch's page has **Endpoints**, with port, VLAN, MAC, IP address, and last seen, and a filter.
- **Search devices** also matches an endpoint's IP address or MAC, and lists the switch it is on. The MAC can be in any common form: `02:00:00:a1:00:01`, `02-00-00-a1-00-01`, or `0200.00a1.0001`.
- The scan log says how many endpoints each switch has, then `Endpoints: <n> endpoints on <n> devices, <n> with an IP address from the ARP tables.`
- NerdGram does not draw endpoints: they stay in NerdPoll. The exception is one that [a person named](features.md#unknown-hosts).

### How many endpoints are kept, and for how long

**Settings › Scanning** has two limits:

| Setting | Range | Default | What it does |
| --- | --- | --- | --- |
| **Endpoints kept per device** | 100 to 50,000 | 2,000 | A switch with more keeps the first, in port order. The scan log says how many it had. |
| **Endpoint retention (days)** | 1 to 365 | 30 | An endpoint, or an address that answered TCP only, not seen for that long is deleted after the next completed scan of any network of devices. One seen again keeps its first-seen time. |

**Turning it off** on a network, and saving, deletes the endpoints of that network's devices. The audit log records how many.

## Configuration backups

**Back up each device's configuration over SSH at every scan** on a network's form keeps each device's configuration in NerdPoll. You see what is in it now, what it was, and what changed between two scans, without another tool.

It is off by default, and needs an SSH credential ticked.

### How a configuration is read

1. After a device is polled, NerdPoll signs in over SSH. It uses the credential that worked for the device before, then the network's other SSH credentials in order.
2. It checks the host key against the one pinned, and pins it if there was none.
3. It runs one read-only command for the device's platform, and waits up to 60 seconds for the output.

| Platform | Command |
| --- | --- |
| Cisco IOS and IOS-XE, NX-OS, Arista EOS | `show running-config` |
| Juniper Junos | `show configuration \| display set` |
| Huawei VRP, HPE Comware | `display current-configuration` |
| Fortinet FortiOS | `show` |
| Palo Alto Networks PAN-OS | `show config running` |
| MikroTik RouterOS | `/export terse` |

A device of another platform has no command, and the scan log says so. The SSH user needs the privilege to read the configuration. On IOS, that is privilege 15, or a view that allows `show running-config`.

### What a backup keeps

A backup is the configuration as the device printed it, with line endings made Unix. Lines that change on every read are left out:

- **IOS, NX-OS, EOS, and VRP:** lines that give the time of the read or of the last change, save, or restart, such as `!Time:`, `! Last configuration change at`, and `! NVRAM config last updated at`.
- **Junos:** `## Last commit:` and `## Last changed:`.
- **FortiOS:** `#conf_file_ver=`.
- **RouterOS:** the export's date line.

**When one is kept.** Only when its masked text differs from the device's newest backup. A scan that finds nothing new keeps nothing, and a changed secret alone is no change.

**What is refused.** Output of 2 MB or more, an empty answer, or an answer that is the device refusing the command is not kept. The log says why.

**How many.** **Configuration backups kept per device** (**Settings › Scanning**) is 1 to 1,000, default 50. When a device has more, the oldest go first. Deleting a device deletes its backups. Turning backups off on a network keeps those already taken.

### How secrets in a backup are protected

- **Encrypted.** Each backup is encrypted with AES-256-GCM like every stored secret, bound to its row, and re-encrypted by [`rotate-key`](data-and-backups.md#rotate-the-key). See [Security](security.md#configuration-backups).
- **Masked.** Pages, diffs, and the API show each backup with its secrets as `<masked>`. The backup says how many it masked.
- **Unmasked** only for an administrator, from **Download** after a confirmation. Each download is in the audit log as `config.download`, with the device and the backup, never its text.

These are masked, on IOS-style platforms and on Junos, VRP and Comware, FortiOS, PAN-OS, and RouterOS:

- Enable, user, and line passwords and secrets.
- SNMP communities and SNMPv3 keys.
- TACACS+, RADIUS, BGP, OSPF, NTP, and IKE keys.
- Wi-Fi passphrases, private keys, and certificates' key blocks.

### Where to see configuration changes

- **The device page's Configuration card** lists the backups, newest first, with how many lines each changed. It shows the selected one with numbered lines. **Compare** puts two backups side by side, each removed line beside the one added in its place. The address keeps the two, so a link opens the same comparison.
- **History.** A new backup after the first is a change in the device's [history](#change-history): `configuration changed: backup 12 → backup 15 (+3 −1 lines)`. Select it to compare the two backups. It is under **Configuration** on [Changes](features.md#changes), and is the [webhook event](webhooks.md#events) `config.changed`. The first backup is the baseline and records nothing. A change never holds a line of the configuration.
- **[Configurations](configurations.md)** searches every device's newest backup, and checks them against your rules.
- **The scan log** says what happened for each device: `configuration backed up as backup 15 (53 lines, 10 secrets masked, +3 −1 lines since the last)`, `configuration unchanged since backup 12.`, or why it was not backed up.
- **The [API](api.md#routes)** has the list, a backup, the diff, and the download.

## Change history

Every scan, of a network of devices or of a cloud account, compares the network as it was when the scan started with the network when it ends. It records each difference as a change. The scan log lists them under `Changes since the last scan:`, or says `No changes since the last scan.`

### What is compared

| Kind | Changes recorded |
| --- | --- |
| Devices | Found, moved here from another network, removed, gone stale, or seen again after being stale. Status (`up`, `no management access`, `unreachable`), OS version, and serial number. A [different SSH host key](#ssh-host-keys) than the one stored. |
| Hardware | A module, power supply, fan, or optic added, removed, or replaced by one with another serial number. See [Hardware](#hardware). |
| Interfaces | Added, removed, up or down (operational status), and their IPv4 and IPv6 addresses. |
| Links | Gained and lost, as NerdGram would draw them: CDP, LLDP, IPsec tunnel, routing, subnet, port-channel, and cloud links. Hybrid links to a device in another network are counted apart. |
| Routing peers | OSPF, BGP, EIGRP, and IS-IS, in any VRF: up, down, and no longer reported. |
| Redundancy | A device that became active or standby in a gateway group or a firewall pair, or primary or secondary in an MLAG pair. See [Redundancy](#redundancy). |
| Spanning tree | Another root, and a port that started or stopped blocking. See [Spanning tree](#spanning-tree). |
| Configuration | A new [configuration backup](#configuration-backups), with how many lines were added and removed. |
| Cryptography | From [crypto scans](crypto.md#what-changed): an endpoint new or gone, and a certificate changed. |
| Plans | From the checks against NerdGram's [cable maps](nerdgram.md#cabling-checked-against-neighbors) and [IP and VLAN plans](nerdgram.md#ip-and-vlan-plans-checked-against-what-is-in-use): a difference found, and a difference cleared. |

A change holds names, interface names, addresses, versions, and serial numbers, as the inventory shows them. It never holds a credential, a community, or a host key: a changed host key is recorded without either key.

### What counts as a change

- **A new device is its own baseline.** A device the network did not have before gets one change: **found** (new to NerdPoll) or **moved** (it was in another network). Nothing is recorded for its interfaces, links, or peers.
- **New links** count only when the devices at both polled ends were in the network before the scan.
- **A value the scan could not read** this time (an empty OS version, serial number, or interface status) is not a change. A serial number read for the first time is not a replacement.
- **A device that stops answering** keeps what was found before, so its interfaces and links do not change. Its status does.
- **Removed** means the scan no longer reports the device and NerdPoll no longer holds it. It is a cloud resource that is gone, or a device its network's **Remove after** timer removed (see [Stale devices](#stale-devices)).
- **Moved** is recorded in the network the device moved to. The network it left does not record it as removed.
- **A failed scan** records what it stored before it failed, so the history matches the inventory.

### Crypto scans and plan checks

Each change says what found it: a discovery scan, a crypto scan, or a check.

- **The first one is a baseline.** A network's first crypto scan, and a diagram's first check against a cable map or plan, record nothing.
- **A crypto change** belongs to the [device that holds the address](crypto.md#which-device-an-address-belongs-to). When several hold it, the change names them all and opens none.
- **One difference is recorded once**, however many diagrams or NerdGram connections report it. It is cleared when the last of them no longer does. A connection that is turned off does not count.
- **Only a check that sees the difference put right clears it.** Nothing is cleared when a check fails, when NerdGram does not answer, or when the port has no neighbor for now.
- **Since the last scan** means each network's most recent finished discovery scan, and what crypto scans and checks recorded since it started.

Each change keeps the device's name, so history stays readable after the device is deleted.

### Limits and retention

- One scan records at most 10,000 changes. A crypto scan records at most 500.
- The log lists the first 20, then `and <n> more.`
- A value longer than 200 characters is cut short.
- **Change history (days)** (**Settings › Scanning**) is 1 to 3,650, default 90. Older changes are deleted after each scan and check. A discovery scan's log says how many.

### Where to see changes

- The scan's log, and its page (**Changes**).
- **Scans**, with a summary per run.
- The [Changes](features.md#changes) page.
- A device's **History**.
- [`GET /api/changes`](api.md#routes).

## Stale devices

A device that stops answering stays in the inventory with what was found before, marked `unreachable`. Each network can also age such devices: mark them **stale** after some days, and remove them after more.

Both timers are off for a new network, and for networks made before this setting existed. Set them in the network's **Stale devices** section. Any kind of network has it, devices or cloud.

| Setting | Turn it on with | Days |
| --- | --- | --- |
| **Stale after (days)** | **Mark a device stale when it stops answering** | 1 to 3,650, 30 to start |
| **Remove after (days)** | **Remove a device when it has not answered for longer** | 1 to 3,650, 90 to start, or one more than Stale after if that is higher. It must be more days than Stale after when both are on. |
| **Leave stale devices out of outputs** | Its own checkbox. It needs Stale after. | — |

- **Stale after** marks a device that has not answered SNMP, SSH, or gNMI for this many days. For a cloud resource, it is one that has not been read. The scan log says `<name>: stale: not seen in the last <n> days.`, and the change history records it.
- **Remove after** deletes a device that has not answered for this many days, with its interfaces, neighbors, routing peers, VLANs, and endpoints. The log says `<name>: removed: not seen in the last <n> days.` Its change history keeps its name. A later scan that finds it again adds it as a new device.

### When devices age

- **Only after a completed scan** of their network. A failed or cancelled scan marks and removes nothing, so a broken credential or an outage during a scan does not empty the inventory.
- **From the last answer.** Days count from the last time the device answered (the device page's **Last answered**), not from the scan.
- **Not while it answers TCP.** A device with [`no management access`](#reachability) is there: it is never marked stale or removed. Answering TCP again takes the stale mark off.
- **Seen again.** A scan that reaches a stale device again takes the mark off. The change history records `seen again after being stale`.
- **Changing the timers.** When you save a longer Stale after, or none, the mark comes off the devices it no longer covers. Saving never removes a device. The next completed scan applies the new timers.
- **Cloud networks.** A cloud scan removes a resource at once when it is gone from a region, subscription, or project it read whole. The timers age what the scan no longer reads, such as resources in a region taken out of the network's scope.

### Stale devices in outputs

With **Leave stale devices out of outputs** on, NerdGram diagrams and [HTTP feeds](integrations.md#push-the-topology-after-each-scan) leave out three things:

- The network's stale devices.
- Their links.
- The hybrid links that end on one.

What each output does:

- **NerdGram:** a sync says `Sent <n> devices. Left out <k> stale.` It skips a network whose every device is stale: `Skipped: every device is stale.`
- **HTTP feeds:** a feed's body counts the devices left out in `leftOutStale`.
- **NetBox:** a sync leaves stale devices as NetBox has them.
- **Topology export:** the [export](integrations.md#read-the-topology) leaves stale devices out only when a script asks for it with `omitStale=true`.

A device that is not stale may still report a stale one as its CDP or LLDP neighbor. It keeps that neighbor, drawn as a device NerdPoll does not poll.

### Where to see stale devices

- **Devices** dims a stale device and shows a `stale` pill next to its status.
- **Status** › **Stale** lists only stale devices, and `GET /api/devices?stale=true` does the same.
- The device's page says since when it is stale.

## What NerdPoll reads

Every read is a GET or a walk. NerdPoll never sets an SNMP value, and over SSH it runs only the read-only commands in [Command sets](#command-sets) and [Configuration backups](#configuration-backups). For a device read over gNMI, see [gNMI polling](#gnmi-polling).

For each device that answers SNMP:

| Data | Source |
| --- | --- |
| Name, description, uptime, contact, location, sysObjectID, services | SNMPv2-MIB system group |
| Interfaces: name, alias, type, MTU, speed, admin and operational status, MAC | IF-MIB `ifTable` and `ifXTable` |
| Port-channel (LAG) members | IEEE8023-LAG-MIB `dot3adAggPortAttachedAggID`, then IF-MIB `ifStackTable` for ports stacked under a port-channel |
| The VRF of each interface | MPLS-L3VPN-STD-MIB `mplsL3VpnIfConfTable`, else Cisco's own MIBs. See [Where VRFs come from](#where-vrfs-come-from). |
| VLANs and each switch port's VLANs | Q-BRIDGE-MIB, else Cisco's VLAN MIBs. See [the VLAN tables](#vlan-tables-read-over-snmp). |
| IPv4 addresses and prefixes | IP-MIB `ipAddrTable` |
| IPv6 addresses and prefixes | IP-MIB `ipAddressTable` (loopback and link-local addresses are left out) |
| Neighbors | LLDP-MIB and CISCO-CDP-MIB, with IPv4 or IPv6 management addresses, plus SSH when the network asks for it |
| ARP table and IPv6 neighbors, when the crawl or endpoint collection is on | IP-MIB `ipNetToMediaTable`, and `ipNetToPhysicalTable` or on Cisco `cInetNetToMediaTable` |
| Forwarding table, when endpoint collection is on | Q-BRIDGE-MIB `dot1qTpFdbTable`, else BRIDGE-MIB `dot1dTpFdbTable`, through `dot1dBasePortIfIndex`. See [Endpoints](#endpoints). |
| OSPF neighbors | OSPF-MIB `ospfNbrTable`, and OSPFV3-MIB (RFC 5643) `ospfv3NbrTable` for OSPFv3 (the default routing table only) |
| BGP peers and the local AS | BGP4-MIB `bgpPeerTable` and `bgpLocalAs`, and the vendor's table for IPv6 sessions: see [IPv6 routing peers](#ipv6-routing-peers) (the default routing table only). On Cisco, also CISCO-BGP4-MIB `cbgpPeer3Table`, for sessions in every VRF |
| EIGRP neighbors, on Cisco | CISCO-EIGRP-MIB `cEigrpPeerTable`, with the VRF of each |
| IS-IS neighbors | ISIS-MIB (RFC 4444) `isisISAdjTable`, else CISCO-IETF-ISIS-MIB on Cisco |
| The access points of a wireless controller | The controller's own MIB: see [Access points](#access-points) |
| Gateway groups, firewall pairs, and vPC pairs | See [Redundancy](#redundancy) |
| The root of the spanning tree, and blocked ports | BRIDGE-MIB `dot1dStp`: see [Spanning tree](#spanning-tree) |
| The device's own router IDs | OSPF-MIB `ospfRouterId`, OSPFV3-MIB `ospfv3RouterId`, BGP4-MIB `bgpIdentifier`, and the local identifier in the Cisco and Arista BGP tables |
| Model and serial number | ENTITY-MIB: the chassis' `entPhysicalModelName` and `entPhysicalSerialNum`. When they are empty, the vendor's own MIB: see [Facts from the vendor's MIB](#facts-from-the-vendors-mib) |
| Hardware | ENTITY-MIB `entPhysicalTable`: see [Hardware](#hardware) |

### Hardware

Each scan walks the whole ENTITY-MIB `entPhysicalTable` (RFC 6933) of a device that answers SNMP and keeps its hardware.

**What is kept:**

- Always: chassis, stacks and their members, modules and line cards, power supplies, and fans.
- Any other part, only with a model or serial number. A port with one is an optic: an SFP, QSFP, or similar.
- Not kept: sensors, empty slots, and ports with no optic. A part that sat in a slot is listed under the part that holds the slot.

**What is read for each part:**

- Its class, name, and description.
- Its model (`entPhysicalModelName`), serial number, and maker (`entPhysicalMfgName`).
- Its hardware, firmware, and software revisions.
- Whether it is field-replaceable (`entPhysicalIsFRU`).
- The part it sits in (`entPhysicalContainedIn`), and its position there.

**How much.** At most 2,000 parts a device. Names and descriptions are cut at 255 characters, serial numbers and revisions at 64.

**When ENTITY-MIB does not answer.** A poll that lists no hardware keeps what was read before, as for [a device that stops answering partway](#a-device-that-stops-answering-partway).

**Changes.** Once a device has hardware on record, a later scan records a part added, removed, or replaced in the device's [history](#change-history). Replaced means the same part, by kind and name, with another serial number: `hardware replaced: TenGigabitEthernet1/1/2, SFP-10G-SR, serial LAB0000O002 → SFP-10G-SR, serial LAB0000O009`. A device's first inventory, as after an upgrade, records nothing.

**Where it goes:**

- The device page's **Hardware** card.
- The Devices search, by a part's serial number.
- The [topology document](api.md#topology)'s `components`.
- [NetBox inventory items](integrations.md#what-nerdpoll-writes).

### Access points

An access point behind a wireless controller usually answers no SNMP itself. The controller knows it, so NerdPoll asks the controller.

| Controller | What is read |
| --- | --- |
| Cisco AireOS, Catalyst 9800, and Catalyst switches with a controller in them | AIRESPACE-WIRELESS-MIB `bsnAPTable` (`1.3.6.1.4.1.14179.2.2.1`) |
| Aruba mobility controllers | WLSX-WLAN-MIB `wlsxWlanAPTable` (`1.3.6.1.4.1.14823.2.2.1.5.2.1.4`) |
| Aruba Instant | AI-AP-MIB `aiAccessPointTable` (`1.3.6.1.4.1.14823.2.3.3.1.2.1`) |
| Catalyst 9800 polled over SSH alone | `show ap summary` |

**What is kept for each:** its name, model, serial number, MAC addresses, IP address, OS version, location, and whether it is up. Aruba Instant gives no OS version and no location, and only Cisco gives the Ethernet port's MAC address. `show ap summary` gives no serial number and no OS version, so poll a Catalyst 9800 over SNMP to have them. AireOS is read over SNMP only. At most 10,000 for each controller.

**An access point is part of its controller**, not a device of its own. It is not counted as a device, and its status is what the controller says.

- The controller's page has an **Access points** card.
- The Devices search finds the controller by an access point's name, serial number, MAC address, or IP address.
- A switch that sees an access point over CDP or LLDP names it as its controller does, with its model and serial number, even when the switch saw only a MAC address. So do the Map and NerdGram diagrams.
- An access point is not listed under [Unknown hosts](features.md#unknown-hosts).
- The [topology document](api.md#topology)'s `accessPoints` lists them.

When an access point leaves the controller, the next scan takes it off the list. When the controller does not answer for its access points, the list stays as it was.

Access points without a controller, such as UniFi, are polled like any device.

### Redundancy

NerdPoll reads which device of a group carries the traffic: the active one, or the one that stands by.

**Gateways that share an address:**

| Protocol | What is read |
| --- | --- |
| HSRP | CISCO-HSRP-MIB `cHsrpGrpTable` (`1.3.6.1.4.1.9.9.106`), on Cisco |
| VRRP version 2 | VRRP-MIB `vrrpOperTable` (`1.3.6.1.2.1.68`) |
| VRRP version 3, over IPv4 and IPv6 | VRRPV3-MIB `vrrpv3OperationsTable` (`1.3.6.1.2.1.207`) |

**Firewall pairs:**

| Firewall | What is read | Does it name its peer? |
| --- | --- | --- |
| Fortinet FortiGate | FORTINET-FORTIGATE-MIB `fgHighAvailability` (`1.3.6.1.4.1.12356.101.13`) | Yes, by serial number |
| Palo Alto Networks | PAN-COMMON-MIB `panSysHAState` and the objects beside it (`1.3.6.1.4.1.25461.2.1.2.1`) | No, only its state |
| Cisco ASA and Firepower Threat Defense | CISCO-FIREWALL-MIB `cfwHardwareStatusTable` (`1.3.6.1.4.1.9.9.147`) | No, only its state |
| Check Point ClusterXL | CHECKPOINT-MIB `ha` (`1.3.6.1.4.1.2620.1.5`) | No, but it lists the shared addresses |
| Sophos Firewall | SFOS-FIREWALL-MIB (`1.3.6.1.4.1.2604.5.1.4`) | Yes, by serial number |

**Switches that act as one** (MLAG), so that a port-channel can end on both:

| Switch | What is read |
| --- | --- |
| Cisco Nexus (vPC) | CISCO-VPC-MIB (`1.3.6.1.4.1.9.9.807`): the domain, the role, the peer link, and the port-channels both switches share |
| Arista EOS (MLAG) | `show mlag detail` and `show mlag interfaces` over SSH: the same. The domain has a name, not a number |

Arista has no MIB for MLAG. A switch polled over SNMP is asked over SSH when its network signs in for neighbors: set **SSH neighbors for SNMP devices** to **Always** to have it at every scan.

Both switches of such a pair forward, so neither is active or standby. NerdPoll keeps which is the *primary* now: the one that keeps its ports up when the two lose each other. The peer is the switch CDP or LLDP sees on the peer link, or the device that has the address the pair keeps alive to. The same domain number alone makes no pair.

**Who is in a group.** Gateways are in one group when they have the same protocol, group number, and shared address. Firewalls are a pair when one names the other by serial number, or when the shared addresses or the units and host name say so. When none of that tells NerdPoll which device the peer is, the page says so instead of guessing.

**Active and standby.** HSRP's *Active*, VRRP's *Master*, and a FortiGate's *Primary* are all `active`. The page also has the vendor's own word where it differs. In an active-active cluster, every member is active.

**A failover** is one [change](#change-history) for each device, such as `HSRP group 10 on Vlan10 (192.0.2.1): standby → active`, and the [webhook event](webhooks.md#events) `redundancy.changed`. In an MLAG pair it is `MLAG domain 10: secondary → primary`. NerdPoll sees it at the next scan, not when it happens.

**Where it goes:**

- The **Redundancy** card on the device page.
- Under the device's name on the [Map](features.md#map), and in its platform line in NerdGram.
- The topology document's `redundancyGroups`.
- An address that a group shares is not listed as a [duplicate address](features.md#duplicate-addresses).

When a device does not answer for a protocol, what was read before stays.

### Spanning tree

Spanning tree blocks links between switches so that no loop forms. NerdPoll reads BRIDGE-MIB `dot1dStp` (`1.3.6.1.2.1.17.2`) and keeps, for each switch:

- the root of the tree, with its bridge address and priority. It has a name when one device in the network has that address;
- the port toward the root, and the cost of the way there;
- the ports that are up and do not forward.

**One tree.** BRIDGE-MIB has a single tree. On a Cisco switch that runs a tree for each VLAN, it is the tree of VLAN 1, and a port that does not carry VLAN 1 is not in it. With MST it is the common tree.

**Where it goes:**

- The **Spanning tree** card on the device page, and its **Links**.
- The [Map](features.md#map), with a cross at the end that blocks a link.
- The topology document's `spanningTree`, and `blocked` on its links.

A switch that runs no spanning tree says nothing about it.

### IPsec tunnels

A router or a firewall knows its own site-to-site tunnels: who is at the far end, whether each is up, and which algorithms it runs with. NerdPoll reads that, and joins the two ends when it polls both. No packet goes to the tunnel, and no key is read.

| Device | Over SNMP | Over SSH |
| --- | --- | --- |
| Cisco IOS, IOS-XE, ASA, and FTD | CISCO-IPSEC-FLOW-MONITOR-MIB (`1.3.6.1.4.1.9.9.171`). It lists active tunnels only, and names no algorithm newer than 3DES, SHA-1, and group 2. | IOS and IOS-XE: the IKE version, every algorithm, and tunnels that are down |
| Fortinet FortiGate | FORTINET-FORTIGATE-MIB `fgVpnTunTable` (`1.3.6.1.4.1.12356.101.12.2.2`): name, addresses, and state. It has no algorithms. | Name, far address, and state |
| Juniper | JUNIPER-IPSEC-FLOW-MON-MIB (`1.3.6.1.4.1.2636.3.52.1`), with the IKE version and algorithms | The same, with the group |
| Palo Alto Networks | — | Name, far address, and algorithms |

**For a Cisco router polled over SNMP**, set **SSH neighbors for SNMP devices** to **Always** to see more than the oldest algorithms. A read-only account that is limited to certain commands needs those in [Command sets](#command-sets).

**What a device does not say** is shown as not said. NerdPoll does not guess an algorithm, or call a tunnel weak without one.

**The far end** is the one device, in any network, that has exactly the tunnel's far address. NerdPoll names none when two devices have it. A gateway behind NAT has another address on its own port, so it is not found by that.

**A link** is drawn between two polled devices of the same network whose tunnel is not known to be down, unless a cable or a cloud link already joins them. A far end that is not polled is listed and not drawn.

**Where it goes:**

- The **IPsec tunnels** card on the device page, and its CSV file.
- **Device tunnels** on the crypto inventory's **VPN (IKE)** tab, with every network's tunnels: see [Tunnels between devices](crypto.md#tunnels-between-devices).
- The [Map](features.md#map), NerdGram diagrams, and the topology document, as a link of the kind `ipsec`.
- A tunnel that runs with a weak algorithm is a [finding](crypto.md#finding-rules), `ipsec-weak`.

When a device does not answer for its tunnels, what was read before stays.

### Links

A device's page lists its **Links**: the lines the [Map](features.md#map) and NerdGram draw for it. They come from the sources below, most trusted first. A pair of devices already joined by a stronger source gets no weaker link.

| Kind | Where it comes from | Drawn |
| --- | --- | --- |
| Cloud | What a cloud provider's API says is attached, such as a subnet to its gateway or a VPN tunnel to the customer gateway. See [Links](cloud.md#links). | Solid. |
| CDP and LLDP | A neighbor the device reported. Neighbors on the member ports of a port-channel make one link: see [Port-channels](#port-channels). | Solid. |
| IPsec tunnel | A tunnel one device lists to an address that the other has: see [IPsec tunnels](#ipsec-tunnels). | Solid. |
| Routing | An OSPF neighbor in the Full or 2-Way state, an established BGP peer, an EIGRP neighbor, or an IS-IS neighbor that is up: see [Routing links](#routing-links). | Dashed (inferred). |
| MAC address | The one switch port that learned the address of a [virtualization host](virtualization.md#links-to-switch-ports), or of a virtual machine on it. | Dashed (inferred). |
| Shared subnet | Two polled devices with addresses in the same point-to-point subnet, and no one else in it: see [Subnet links](#subnet-links). | Dashed (inferred). |

**Drawn** is how the Map and NerdGram draw each kind. The map's **Tables** view says it in words for each link.

A link can reach a device in another network, where a cloud network meets a polled router: see [Hybrid links](cloud.md#hybrid-links).

![A router's routing peers (three BGP, one OSPF, and one OSPFv3 neighbor) and the start of its links: two cloud IPsec tunnels to a transit gateway, then LLDP links.](images/device-links.png)

Inferred links are a best guess: a device NerdPoll cannot see, such as a provider's switch, may sit between the two ends.

#### Routing links

- **Labels:** `OSPF`, `OSPFv3` (OSPF over IPv6), `BGP AS <number>`, `EIGRP AS <number>`, or `IS-IS`.
- **An IS-IS neighbor with no address** ends on the router with its system ID.
- **A neighbor with no address to go by**, such as an OSPFv3 neighbor at a link-local address, ends on the router with its router ID. See [IPv6 routing peers](#ipv6-routing-peers).
- **A neighbor NerdPoll did not poll** is added as a device named by its address, or by its router ID when it has no usable address.
- **A cloud gateway's or router's BGP peer** is the exception. It is drawn through its VPN tunnel or circuit instead.
- **A BGP session between a polled router and a cloud gateway** is drawn between them: see [Hybrid links](cloud.md#hybrid-links).

#### Subnet links

- A point-to-point subnet is IPv4 `/29` to `/31`, or IPv6 `/112` to `/127`. LANs and loopbacks never make a subnet link.
- The label is `subnet <block>`, or `subnet <block>, VRF <name>` when both ends are in that VRF.
- Two different VRFs never make a link: see [VRFs](#vrfs).
- Two interfaces with the same address never make one either. That is a duplicate address, not the two ends of a link.

### Port-channels

A port-channel (LAG, EtherChannel, aggregated Ethernet, Eth-Trunk) joins several ports into one link. NerdPoll draws it as one link, not one line per port.

**How members are found over SNMP:**

1. From IEEE8023-LAG-MIB's attached aggregator for each port.
2. Then from IF-MIB `ifStackTable`. There a port counts as a member only when it is stacked under an interface that is a port-channel. Sub-interfaces and VLAN interfaces are stacked too and are not members.

An interface is a port-channel when its type is `ieee8023adLag` (161), or its name starts like one: `Port-channel`, `Po`, `ae`, `bond`, `Eth-Trunk`, `Bridge-Aggregation`, `lag`, or `Trk`.

**Over SSH**, members come from each platform's port-channel command in [Command sets](#command-sets).

**On the device page**, **Interfaces** gets a **Port-channel** column. A member says `Member of <port-channel>`, and a port-channel says how many members it has.

**Links:**

- CDP or LLDP neighbors on member ports become one link between the two port-channels, labeled `LAG, <n> members`. The device page lists the member ports under each end.
- When only one end reports its port-channel, that end uses it.
- When the far end is a device NerdPoll did not poll, the link goes to that device and names its ports, for example `port5, port6`.

**In NerdGram**, there is one edge per port-channel, between the port-channel interfaces, with the same label.

### VRFs

A VRF (a routing instance, VPN instance, or virtual router) keeps its own routing table, so the same subnet can be in use in two VRFs at once. NerdPoll reads which VRF each interface and each routing peer is in. A reused subnet then does not draw a false link.

#### Where VRFs come from

- **Interfaces**: over SNMP, from MPLS-L3VPN-STD-MIB `mplsL3VpnIfConfTable`. A Cisco device without it is asked for CISCO-VRF-MIB, and then for the older MPLS-VPN-MIB. Over SSH, from each platform's VRF command in [Command sets](#command-sets).
- **The default table**, which vendors call `default`, `global`, or `master`, is stored as no VRF.
- **A device without the MIB or the command** shows no VRFs, and its links are drawn as if it had none.
- **OSPF and IS-IS neighbors** are in the VRF of the interface the device names for them. Over SNMP, Cisco's OSPF neighbors in a VRF need [SNMPv3](#ospf-inside-a-vrf). PAN-OS names each OSPF neighbor's virtual router.
- **EIGRP neighbors** are in the VRF CISCO-EIGRP-MIB names.
- **BGP peers** are in the VRF their output names. Over SNMP, Cisco's `cbgpPeer3Table` names it, on releases that have that table. NX-OS and EOS read `show ip bgp summary vrf all`. IOS names it in `show ip bgp vpnv4 all neighbors` and `show bgp vpnv6 unicast all neighbors`. Junos lists each peer's routing instance under it in `show bgp summary`.
- **The default table only:** BGP4-MIB reads no other, and neither does OSPF-MIB outside an SNMPv3 context, so their peers are in no VRF.

On the device page, **Interfaces** gets a **VRF** column when any interface is in one, and so does **Routing peers**. In NerdGram, each interface carries its VRF, and a subnet link within one VRF names it in its label.

#### How VRFs decide links

Two interfaces are *compatible* unless both are in VRFs and the names differ. An interface in no VRF is compatible with any, because a VRF name means something only on its own device. A provider edge's VRF interface facing a customer router's default table is the most common VRF link there is.

- **Subnet links.** A point-to-point subnet joins two interfaces only when each is compatible with the other and with no other interface in that subnet. With no VRFs this is the "exactly two" rule.
- **A reused subnet.** A subnet in VRFs `RED` and `BLUE` on four devices draws a `RED` link and a `BLUE` link instead of nothing. Two devices whose only shared subnet is in `RED` on one and `BLUE` on the other get no link.
- **Routing neighbors.** A routing neighbor ends on the device that holds its address in a compatible VRF. When several devices do, only one in the neighbor's own VRF counts. Otherwise none is drawn.
- **Neighbors NerdPoll did not poll** are a separate device per VRF. Two customers' routers at the same address are two devices, each with `VRF <name>` in its platform.
- **Cloud subnets.** A cloud subnet's VRF is its VPC or VNet, so the same rules apply there.

Two VRF-lite routers that call the same VRF by different names get no subnet link between those interfaces. Their CDP, LLDP, and routing links are unaffected.

#### OSPF inside a VRF

OSPF-MIB shows one OSPF process. Cisco IOS, IOS-XE, and NX-OS show a VRF's process in an SNMPv3 *context*. NerdPoll asks CISCO-CONTEXT-MAPPING-MIB (`1.3.6.1.4.1.9.9.468`) which context is which VRF, and reads the OSPF neighbors in each.

- **It needs an SNMPv3 credential.** SNMP v2c has no contexts.
- **It needs a context for each VRF** on the device, mapped to the VRF, and an SNMP group that may read it.
- **A context the user may not read** is skipped, and the rest is read. After three that do not answer at all, NerdPoll stops asking that device for more until the next scan.
- **At most 256 contexts** are read on one device.

On IOS and IOS-XE, for a VRF `GUEST` and an SNMPv3 group `NERDPOLL`:

```text
snmp-server context guest-ctx
vrf definition GUEST
 context guest-ctx
snmp-server group NERDPOLL v3 priv context guest-ctx read <your view>
```

Without this, the neighbors are read over SSH, from a device polled over SSH alone.

#### VRFs not yet read

- IOS BGP sessions inside a VRF over SNMP, on a release without `cbgpPeer3Table`. Over SSH they are read.
- OSPF inside a VRF over SNMP v2c, or on a device that maps no context to the VRF.
- BGP inside a VRF on other vendors' devices over SNMP.
- Comware VRFs over SSH, on a release whose `display ip interface brief` has no **VPN instance** column.

### VLANs

NerdPoll reads each switch's VLANs, with their names, and each switch port's VLANs. An **access** port is in one VLAN. A **trunk** carries a list of VLANs and sends one of them untagged, its **native** VLAN.

#### VLAN tables read over SNMP

| MIB | Used for | Tables |
| --- | --- | --- |
| Q-BRIDGE-MIB, first | Names and port VLANs | `dot1qVlanStaticName`, `dot1qVlanCurrentEgressPorts`, `dot1qVlanCurrentUntaggedPorts`, and `dot1qPvid` |
| BRIDGE-MIB | Mapping the bridge ports Q-BRIDGE-MIB counts to interfaces | `dot1dBasePortIfIndex` |
| CISCO-VTP-MIB, on a Cisco switch with no Q-BRIDGE-MIB VLANs | VLAN names, and the allowed and native VLANs of ports that are trunking | `vtpVlanName` and `vlanTrunkPortTable` |
| CISCO-VLAN-MEMBERSHIP-MIB, on the same switches | Each access port's VLAN | `vmVlan` |

In Q-BRIDGE-MIB, a port that sends any VLAN tagged is a trunk that carries every VLAN it sends. Its native VLAN is its untagged one (its PVID). A port that sends only untagged frames is an access port in its PVID.

#### VLANs read over SSH

These are read on devices polled over SSH alone:

- **IOS, NX-OS, and EOS:** names and access ports from `show vlan brief`, and each trunk's native and allowed VLANs from `show interfaces trunk` (`show interface trunk` on NX-OS). The other sections of that output, such as the VLANs active or forwarding, are not read.
- **A port in more than one VLAN** of `show vlan brief`, which the trunk command does not list, is a trunk carrying those VLANs.
- **Junos:** `show vlans extensive`, whose member lines say tagged or untagged and access or trunk.
- **VRP:** `display vlan`. A port tagged (TG) in any VLAN is a trunk whose untagged (UT) VLAN is native. A port untagged in one VLAN only is an access port.
- **Comware:** names from `display vlan brief`, access ports and native VLANs (PVIDs) from `display interface brief`, and the VLANs of trunk and hybrid ports from `display port trunk` and `display port hybrid`. A hybrid port that sends any VLAN tagged counts as a trunk.
- **FortiOS:** each VLAN interface in `show system interface`, by its VLAN ID and name. A FortiGate's ports are routed, so none is an access port or a trunk.
- **RouterOS:** bridges with `vlan-filtering=yes`. Access ports and trunks come from the bridge's VLAN table and each port's PVID, and a VLAN's name from the VLAN interface on the bridge. A bridge that does not filter has no VLANs of its own.

#### What NerdPoll keeps and shows

- **Kept:** VLAN IDs 1 to 4094. A trunk that allows all of them is stored as *all VLANs*. A port the device does not place in a VLAN, such as a routed port, has none.
- **Left out:** Cisco's FDDI and Token Ring VLANs, 1002 to 1005, named `fddi-default`, `token-ring-default`, `fddinet-default`, and `trnet-default`.
- **On the device page:** a **VLANs** card lists each VLAN with its name, its access ports, and the trunks that carry it (a port-channel, not its members). **Interfaces** gets a **VLANs** column: `Access 10 (USERS)`, `Trunk 10,20,30-32 · native 1 (default)`, or `Trunk all VLANs`.
- **Port-channels:** a port-channel's VLANs are its own. On a switch that reports them only on the members, each member has them.

NerdPoll does not group devices by VLAN: that is a later step.

#### VLANs in NerdGram

- Each interface NerdPoll sends carries `switchportMode`, `accessVlan`, `trunkVlans` (left out for all VLANs), and `nativeVlan`.
- The document carries one `vlans` list of IDs and names. Where two switches give one VLAN ID different names, the name from the device that sorts first by name is sent.
- NerdGram writes the VLAN line of a link's label from these, so NerdPoll does not put VLANs in its own labels.

### IPv6 routing peers

BGP4-MIB describes only IPv4 sessions, and OSPF-MIB only OSPFv2. NerdPoll also reads IPv6 BGP sessions and OSPFv3 neighbors, so routers that peer over IPv6 are linked too.

#### IPv6 BGP over SNMP

The vendor's own BGP peer table lists IPv4 and IPv6 sessions:

| Vendor | Table | What is read |
| --- | --- | --- |
| Cisco | CISCO-BGP4-MIB `cbgpPeer2Table`, and `cbgpPeer3Table` | The default table. The second table adds the sessions of every VRF. |
| Juniper | BGP4-V2-MIB-JUNIPER `jnxBgpM2PeerTable` | The lowest-numbered routing instance, the default (master) one. |
| Arista | ARISTA-BGP4V2-MIB `aristaBgp4V2PeerTable` | The lowest-numbered routing instance, the default one. |

The Juniper and Arista tables number each routing instance without naming it, so sessions in other instances are read only over SSH. A session that BGP4-MIB lists too is taken once, from the vendor table.

#### OSPFv3 over SNMP

NerdPoll reads OSPFV3-MIB (RFC 5643) `ospfv3NbrTable`, the standard MIB. Its index names the interface and the neighbor's router ID. Its address is the neighbor's link-local one. Older Cisco IOS releases that implement only the pre-standard CISCO-OSPFv3-MIB draft are not read.

#### IPv6 peers over SSH

These commands run on devices polled over SSH alone:

| Platform | OSPFv3 | IPv6 BGP |
| --- | --- | --- |
| IOS | `show ipv6 ospf neighbor` | `show bgp ipv6 unicast summary`, `show bgp vpnv6 unicast all neighbors` for those in a VRF |
| NX-OS | `show ospfv3 neighbors vrf all` | `show bgp ipv6 unicast summary vrf all` |
| EOS | `show ipv6 ospf neighbor` | `show ipv6 bgp summary vrf all` |
| Junos | `show ospf3 neighbor` | `show bgp summary`, which already lists IPv6 sessions |

- IOS prints a long IPv6 address on a line of its own. NerdPoll joins it to the line under it.
- IOS and EOS print no OSPFv3 neighbor address, so those neighbors are known by router ID alone.

#### Router IDs

Each session stores the device's own BGP identifier or OSPF router ID for it (**Own router ID** on the device page; `localId` in the API). Where the device does not say, it is left empty.

Over SSH, it comes from the `router identifier` line of a BGP summary, and the process line of IOS and EOS OSPFv3 output.

#### How IPv6 peers are linked

An IPv6 BGP session at a global address ends on the device that holds it, as an IPv4 one does. A session with no address to go by (an OSPFv3 neighbor, or BGP over link-local addresses) is matched by router ID:

- **The far router** is the one device whose own sessions report that router ID, or that holds it as an address, such as a loopback.
- **The far interface** is that of the far router's one session of the same kind, also with no address, back to one of this device's router IDs.
- **No link is drawn** when two devices claim one router ID, when the same two routers have two parallel adjacencies, or when the far router's side was not read.
- **A router NerdPoll did not poll** is added as a device named by its router ID. Its platform is `OSPFv3 neighbor, router ID <id>` or `BGP peer, AS <n>`.

The link is labeled `OSPFv3` for OSPF over IPv6 and `BGP AS <number>` for BGP.

On the device page, **Routing peers** names OSPF over IPv6 `OSPFv3` and marks a link-local address `link-local`. The **Router ID** column links a neighbor known only by router ID to its router.

**The crawl** follows an IPv6 BGP peer at a global address inside the crawl scope like any other. It never follows a link-local address (`fe80::/10`), which names an interface on one link, not a place to poll a device.

### More platforms

FortiOS, PAN-OS, and MikroTik RouterOS have command sets of their own, and Huawei VRP and H3C Comware give their OSPF and BGP peers over SSH. Each platform's output changes between releases. The parsers follow the layouts in these releases. A line they do not recognize is skipped, never guessed.

| Platform | Written for | What is read, and what is not |
| --- | --- | --- |
| Huawei VRP | V200R0xx (VRP 5.x and 8.x `display` output) | OSPF and BGP. See [Huawei VRP](#huawei-vrp). |
| H3C and HPE Comware | Comware 7 | Identity, interfaces, VLANs, VPN instances, port-channels, OSPF, and BGP. See [H3C and HPE Comware](#h3c-and-hpe-comware). |
| Fortinet FortiOS | 7.0 to 7.4 | Identity, interfaces, VLANs, VRFs, port-channels, LLDP, OSPF, BGP, and IPsec tunnels. No endpoints. See [Fortinet FortiOS](#fortinet-fortios). |
| Palo Alto Networks PAN-OS | 10.x and 11.x, legacy routing engine | Identity, interfaces, virtual routers, LLDP, OSPF, BGP, and IPsec tunnels. See [Palo Alto Networks PAN-OS](#palo-alto-networks-pan-os). |
| MikroTik RouterOS | 7, and the BGP peers of 6 | Identity, interfaces, VLANs, VRFs, port-channels, neighbors, OSPF, and BGP. See [MikroTik RouterOS](#mikrotik-routeros). |

#### Huawei VRP

- **OSPF:** `display ospf peer` gives each neighbor's router ID, address, state, and the interface from its area line, plus the device's own router ID. `display ospf peer brief` is not used: it has no neighbor address.
- **BGP:** `display bgp peer` gives the IPv4 unicast peers of the public instance. An AS number in asdot form (`65000.20`) is stored as a plain number (`4259840020`).

#### H3C and HPE Comware

- **Interfaces:** `display interface brief` gives every port with its state, speed, and description, and `display ip interface brief` the addresses.
- **VPN instances:** the **VPN instance** column of `display ip interface brief`. Releases without that column show no VRFs.
- **OSPF:** `display ospf peer`, a table with each neighbor's router ID, address, state, and interface.
- **BGP:** `display bgp peer ipv4`. Comware 7 refuses `display bgp peer` without an address family. A peer marked `*` (created dynamically) is read like any other.

#### Fortinet FortiOS

- **Identity:** `get system status` gives the model, version and build (`7.4.3 build 2573`), host name, and serial number.
- **Interfaces:** `get system interface physical` lists physical ports only, with their IPv4 and IPv6 addresses, link status, and speed. VLAN interfaces, aggregates, loopbacks, and tunnels come from `show system interface`, with their addresses, VLAN IDs, VRFs, and members. A VRF on a FortiGate is a number.
- **Settings:** `show system interface` prints an interface's whole configuration, and with PPPoE that includes an encrypted password. NerdPoll takes only the settings named here. It stores nothing else and logs none of it.
- **Routing:** OSPF and BGP come from `get router info ospf neighbor` and `get router info bgp summary`.
- **Neighbors:** LLDP comes from `diagnose lldprx neighbor details`, which FortiOS 7.6.3 renamed to `diagnose lldp rx neighbor details`. NerdPoll sends both, and each release refuses the other one. They are the only two `diagnose` commands NerdPoll sends. A FortiGate lists neighbors only on interfaces that receive LLDP.
- **IPsec tunnels:** `get vpn ipsec tunnel summary`.
- **VDOMs:** a FortiGate with several VDOMs answers router commands only inside a VDOM, which a single command cannot enter. Its routing peers may be missing.

#### Palo Alto Networks PAN-OS

- **Identity:** `show system info` gives the model, version, host name, and serial number. A VM that reports `unknown` gets none.
- **Interfaces:** `show interface all` gives hardware ports with state, speed, and MAC. It also gives logical interfaces (subinterfaces, loopbacks, tunnels) with every address, and aggregate groups (port-channels).
- **Virtual routers:** the same command gives each interface's virtual router, stored as its VRF. `default` is the default table.
- **Neighbors:** `show lldp neighbors all`.
- **BGP:** `show routing protocol bgp summary` gives each virtual router's BGP peers and its router ID. The virtual router is the peer's VRF.
- **OSPF:** `show routing protocol ospf neighbor` gives each neighbor with its router ID, state, and virtual router.
- **IPsec tunnels:** `show vpn ipsec-sa` and `show vpn ike-sa`.
- **Not read:** the OSPF and BGP peers of a firewall on the Advanced Routing Engine, which answers other commands.
- **SSH exec channels:** NerdPoll sends each command on its own channel. If a PAN-OS release does not answer commands there, the version probe finds nothing. The device is then skipped with the log line in [SSH discovery](#ssh-discovery).

#### MikroTik RouterOS

- **Identity:** `/system resource print` gives the version and board, `/system identity print` the name, and `/system routerboard print` the model and serial number. A CHR has no routerboard: its board name stands in for the model.
- **Interfaces:** `/interface print terse` lists every interface with its type, state, and MAC address, and `/ip address print terse` the addresses.
- **VRFs and bonds:** `/ip vrf print terse` and `/interface bonding print terse`. RouterOS 6 has no `/ip vrf`, so it shows no VRFs.
- **Neighbors:** `/ip neighbor print detail` lists neighbors found by MNDP, CDP, and LLDP in one table. The local interface is the port, not the bridge it belongs to.
- **Neighbor protocol:** a neighbor that only CDP found is stored as CDP, any other as LLDP, because NerdPoll's model has no MNDP kind.
- **Routing:** `/routing ospf neighbor print` and `/routing bgp session print`. A BGP session appears once the peer has answered, and the `E` flag marks it established. RouterOS 6 has no `/routing bgp session`: its peers come from `/routing bgp peer print status`, with those that are down.

## Vendor and platform

NerdPoll names the vendor from the IANA enterprise number in sysObjectID (`1.3.6.1.4.1.<number>`), and the platform and OS version from sysObjectID and sysDescr. **MIBs & vendors** lists every enterprise number it knows. A vendor that is not in the list gets its name from [an imported MIB](#mibs).

- **Network vendors:** Cisco, Juniper, Arista, HPE and Aruba, Extreme, Fortinet, Palo Alto Networks, Check Point, Sophos, F5, Huawei, Dell, Nokia, NVIDIA, Allied Telesis, and more.
- **Small office and home:** Ubiquiti, NETGEAR, TP-Link, MikroTik, Cisco Meraki, Zyxel, DrayTek, EnGenius, Grandstream, Peplink, and Cradlepoint.
- **Power gear:** APC, Eaton, Vertiv, CyberPower, Raritan, and Server Technology.
- **Edge gear and servers:** Synology, QNAP, Axis, Hikvision, and Supermicro.

Platforms recognized include:

- **Cisco:** Cisco IOS, IOS-XE, IOS-XR, NX-OS, SAN-OS (older MDS switches), ASA, Firepower Threat Defense (Cisco FTD), ISE, AireOS, and Meraki. A Catalyst 9800 is IOS-XE with the role wireless. Many IOS-XE releases call themselves `Cisco IOS Software`. NerdPoll tells them from classic IOS by the image, the release name, or a version from 16 on.
- **Other routers and switches:** Junos, Arista EOS, MikroTik RouterOS, ArubaOS-CX, HPE ProCurve (which includes Aruba 2530, 2930, and the other ArubaOS-Switch models), Huawei VRP, ExtremeXOS, Dell OS6, OS9, and OS10, SONiC, NVIDIA Onyx, Cumulus Linux, AlliedWare Plus, UniFi, EdgeSwitch, EdgeOS, DrayOS, Peplink, and NetCloud OS.
- **Wireless:** ArubaOS controllers, UniFi, airOS, and the access points of Zyxel, EnGenius, Grandstream, and Allied Telesis.
- **Firewalls:** FortiOS, PAN-OS, Check Point Gaia, Sophos Firewall, Zyxel, SonicOS, pfSense, and OPNsense.
- **Servers and load balancers:** VMware ESXi, Windows, FreeBSD, Linux, Supermicro BMC, F5 BIG-IP, and F5OS.

The role is router, switch, firewall, wireless, server, load balancer, phone, or power. It comes from the platform when the platform implies one. Cisco IOS and Junos run on routers, switches, and firewalls alike, so for a Catalyst, EX, QFX, or SRX that NerdPoll knows, it comes from the model. Otherwise it comes from the SNMP sysServices value. An administrator can change it on the device's page.

A UPS or PDU management card from one of the power vendors above is `power`: its sysServices would otherwise call it a router.

When a later version of NerdPoll identifies a device better, the next scan corrects the vendor and platform. It corrects the role too, if the role is still the one the former identification gave. A role you set to that same value by hand is corrected once with it: set it again, and it stays.

### Models

Most devices report their model. For those that do not, NerdPoll knows about 6,000 models by the exact sysObjectID, so you do not have to import a MIB for them:

- **Cisco:** Catalyst, Nexus, MDS, ISR, ASR, ASA, Firepower, and more. Nexus switches have numbers of their own, apart from the Catalyst line, and NerdPoll knows both.
- **Juniper:** EX, QFX, MX, SRX, PTX, ACX, and NFX.
- **HPE and Aruba:** ArubaOS-Switch and ProCurve switches, CX switches, controllers, and access points.
- **Fortinet** FortiGate and FortiWiFi, **Palo Alto Networks**, and **Extreme Networks**.

The model a device reports always comes first, then this list, then [an imported MIB](#mibs). Import the vendor's MIB for a model newer than your NerdPoll.

Some numbers stand for a stack and not for one model, such as `Catalyst 9300 stack`. The names are the vendor's own, so a few are short forms. **Export**, the search, and every output have the same name.

### Generic agents

Some makers build on an agent that names no maker, such as Net-SNMP. Their devices look like a Linux server. NerdPoll tells them apart by sysDescr, or by asking for a few objects only that maker's devices have: Check Point, Ubiquiti, Grandstream, and Supermicro. A plain Linux server does not answer those, and stays one.

### Facts from the vendor's MIB

Many devices leave the model, the OS version, or the serial number out of ENTITY-MIB and sysDescr, and keep it in their vendor's own MIB. NerdPoll knows where, so you do not have to import these MIBs. It reads them after the standard ones, and only on the devices of that vendor.

| Vendor | Allow in the read view | Under `1.3.6.1.4.1` |
| --- | --- | --- |
| Fortinet | FORTINET-CORE-MIB, and the MIB of FortiGate, FortiSwitch, FortiAP, FortiManager, or FortiAnalyzer | `.12356` |
| Check Point | CHECKPOINT-MIB | `.2620.1.6` |
| Ubiquiti | UBNT-UniFi-MIB, UBNT-EdgeMAX-MIB, UI-AF60-MIB, UBNT-AFLTU-MIB, and IEEE802dot11-MIB (`1.2.840.10036.3`). On EdgeSwitch, EdgeSwitch-SWITCHING-MIB (`.4413.1.1.1`) | `.41112` |
| NETGEAR | NETGEAR-SWITCHING-MIB | `.4526.10` and `.4526.11` |
| TP-Link | TPLINK-SYSINFO-MIB, or RMON2-MIB `probeConfig` (`1.3.6.1.2.1.16.19`) on older switches | `.11863.6.1` |
| HPE and Aruba | SEMI-MIB and NETSWITCH-MIB on ArubaOS-Switch | `.11.2.14.11.5` and `.11.2.36` |
| HPE and Aruba | WLSX-SWITCH-MIB on controllers | `.14823.2.2.1.1` |
| Dell | Dell-Vendor-MIB, DELL-NETWORKING-CHASSIS-MIB, or DELLEMC-OS10-CHASSIS-MIB | `.674` and `.6027.3.26` |
| F5 | F5-BIGIP-SYSTEM-MIB | `.3375.2.1` |
| Zyxel | ZYXEL-ES-COMMON | `.890.1.15.3.1` |
| Grandstream | GRANDSTREAM-GWN-PRODUCTS-AP-MIB, and GS-UCM63XX-SNMP-MIB | `.42397.1.1.2` and `.12581.2.2` |
| Peplink | DEVICE | `.23695.200.1.1.1.1` |
| Sophos | SFOS-FIREWALL-MIB | `.2604.5.1.1` |
| Allied Telesis | AT-RESOURCE-MIB and AT-SETUP-MIB | `.207.8.4.4` |
| Cradlepoint | WIPIPE-MIB | `.20992.1.1.1` |
| Supermicro | ATEN-IPMI-MIB | `.21317.1` |

- ENTITY-MIB comes first. The vendor's MIB fills in what it leaves empty, and gives the OS version where the vendor keeps a better one than sysDescr.
- A placeholder serial number, such as `N/A` or `To be filled by O.E.M.`, is left out, because NerdPoll recognizes a device by its serial number.
- A device that refuses these objects loses nothing else.
- Meraki devices have no such object. NerdPoll takes the model from sysDescr.

## MIBs

Standard MIBs are built in, and NerdPoll knows most vendors without a MIB. It also knows [many models](#models). Import a vendor's MIBs to name other models, to name a vendor NerdPoll does not know, and to translate its OIDs. Operators and administrators can import them on **MIBs & vendors**.

### Import MIBs

Drop everything the vendor gave you on **Imported MIBs**: files, a folder, or a `.zip`. Or use **Import MIB files** and **Choose a folder**.

- **Any order.** NerdPoll sorts out which file needs which.
- **Any name.** It tells a MIB by its content, and leaves the rest out: guides, pictures, and other archives. It lists what it left out, with the reason.
- **One bad file** never stops the others.

Before it stores anything, NerdPoll says what each file would do:

| Result | What it means |
| --- | --- |
| **New** | NerdPoll does not have this MIB. |
| **Newer version** | It takes the place of the one you have, by the date in the file. |
| **Different file** | It takes the place of the one you have. The dates are the same or missing, so NerdPoll cannot say which is newer. |
| **Older version** | You have a newer one. Tick it to go back to this one. |
| **Already imported**, **Built in** | There is nothing to do. |
| **Works, some names missing** | It can be imported now. Some of its names wait for another MIB, which NerdPoll names. |
| **Can't be read** | The reason, and the line in the file. |

Untick what you do not want, and choose **Import**. When two of the files hold the same MIB, the newer one is ticked.

**Names missing.** Most MIBs refer to others. NerdPoll asks for another file only when names depend on it, and says how many. Import that file at any time: the names complete by themselves.

**Limits:** 8 MB a file, and 3,000 files or 100 MB of text at a time. NerdPoll does not download MIBs. Get them from the vendor's support site.

### What imported MIBs change

- **Models.** Where NerdPoll does not [know the model](#models) itself, a product MIB (for example a vendor's `*-PRODUCTS-MIB`) names it from the sysObjectID. The name is in the **Model** column when the device does not report a model itself, and in the search, exports, NerdGram diagrams, and other outputs.
- **Vendors.** A MIB names the vendor of an enterprise number NerdPoll does not know, from the organization in the file. If that reads badly, choose **Rename** beside it under **Vendor identification**. The names NerdPoll knows itself come first and do not change.
- **At once.** Devices get and lose these names as you import and delete, without a scan. The page says how many devices did, and **Show devices** lists them.

### Manage MIB files

**Imported MIBs** lists the files by vendor, with the version date, the size, who imported each and when, and how many devices it names.

- **Replace** puts another file in place of one in a single step, for example when the vendor corrected an error. NerdPoll shows what changes first. If it can't read the new file, the old one stays.
- **Delete** takes away one MIB. Tick several, or a vendor, and choose **Delete selected**. NerdPoll first says which devices lose a name, and which other MIBs would miss names.
- **Source** shows a file, and **Download** gives a vendor's files, the selected ones, or all of them as a `.zip`.

### OID lookup

**OID lookup** translates both ways: `1.3.6.1.2.1.31.1.1.1.1` to `IF-MIB::ifName`, or the name back to the OID.

## The inventory

The dashboard shows the first page of discovered devices. **Devices** is the full inventory, where you can:

- Search by name, address, vendor, platform, model, or serial.
- Filter by status (or stale), vendor, and network.
- Sort any column, and choose the page size.
- **Export** the current filter: the devices as CSV or JSON, their interfaces, or their endpoints.

See [Devices](features.md#devices).

A device's page shows its identity, how it was polled (SNMP, gNMI, or SSH alone), its neighbors, routing peers, links, and its interfaces. Administrators can:

- Set its **Role** (up to 40 characters) and **Site** (up to 80). A later scan keeps a value that is set. One cleared to empty is filled again from what the scan finds.
- Forget its SSH host key.
- Delete it. A deleted device returns if a later scan finds it again.

Deleting a network keeps its devices, without a network, and deletes its scan runs and their logs. Its change history stays, without the network's name.

## See also

- [Getting started](getting-started.md)
- [Features](features.md)
- [Sending diagrams to NerdGram](nerdgram.md)
- [Troubleshooting](troubleshooting.md#scans)
