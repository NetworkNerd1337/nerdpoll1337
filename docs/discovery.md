# Discovering networks

How NerdPoll finds devices with SNMP and SSH, what you set up for it, and what each scan reads.

[Back to the documentation index](README.md)

Administrators set up credentials and networks. Everyone can browse the results. Hyperscaler sources (AWS, Azure, GCP) are planned and not built yet. See [Roadmap](roadmap.md).

## Contents

- [Prepare your devices](#prepare-your-devices)
- [1. Add credentials](#1-add-credentials)
  - [Test a credential](#test-a-credential)
- [2. Define a network](#2-define-a-network)
  - [Targets and exclusions](#targets-and-exclusions)
  - [SNMP](#snmp)
  - [SSH neighbor collection](#ssh-neighbor-collection)
  - [Neighbor crawl](#neighbor-crawl)
  - [Schedule](#schedule)
- [3. Scan](#3-scan)
- [How a scan works](#how-a-scan-works)
- [What NerdPoll reads](#what-nerdpoll-reads)
- [Vendor and platform](#vendor-and-platform)
- [MIBs](#mibs)
- [The inventory](#the-inventory)

## Prepare your devices

NerdPoll only reads. Give it accounts that can only read.

- **SNMPv3 (preferred)**: a user with the authPriv security level, SHA-256 or stronger authentication, AES privacy, and a read-only view that includes at least the system group, IF-MIB, IP-MIB, LLDP-MIB, CISCO-CDP-MIB (on Cisco), and ENTITY-MIB. Allow it only from NerdPoll's address with the device's SNMP access list.
- **SNMPv2c**: a read-only community, also limited by an access list. SNMPv2c sends the community in clear text, so use it only where SNMPv3 is not available.
- **LLDP or CDP** turned on, if you want links between devices. Many devices expose neighbors over SNMP (LLDP-MIB, CISCO-CDP-MIB). If yours do not, NerdPoll can read them over SSH.
- **SSH (optional)**: an account that can run `show cdp neighbors detail` and `show lldp neighbors detail`, and nothing else if the platform allows it.
- **Firewalls**: allow UDP 161 from NerdPoll to the devices, and TCP 22 if you use SSH.

## 1. Add credentials

Open **Credentials** and add the sets your devices accept: **Add SNMP v2c**, **Add SNMP v3**, or **Add SSH**. NerdPoll encrypts every secret before it is stored and never shows it again. An edit form shows only whether a secret is set. See [Stored credentials](security.md#stored-credentials).

| Kind | Fields |
| --- | --- |
| SNMPv2c | **Name**, **Description**, **Community string**. |
| SNMPv3 | **Name**, **Description**, **SNMPv3 user name**, **Security level** (authPriv, authNoPriv, noAuthNoPriv), **Authentication protocol** (SHA (SHA-1), SHA256, SHA384, SHA512, SHA224, MD5 (legacy)) and **Authentication passphrase**, **Privacy protocol** (AES-128, AES-256 (Blumenthal), AES-256 (Reeder / Cisco), DES (legacy)) and **Privacy passphrase**, and **Context** (usually empty). Passphrases need at least 8 characters. |
| SSH | **Name**, **Description**, **SSH user name**, then a **Password**, a **Private key** (PEM or OpenSSH format), or both, and the **Key passphrase** if the key has one. Used only for CDP and LLDP. |

Secrets must use printable ASCII characters. A private key is checked when you save it: one that cannot be read with the passphrase given is refused.

Prefer SNMPv3 with authPriv, SHA256 or stronger, and AES. Two AES-256 variants exist because vendors derive the AES-256 key differently: Cisco uses the Reeder variant, and most others use Blumenthal. If one does not answer, try the other. DES is turned off in current Node.js builds. A device that only offers DES needs `NODE_OPTIONS=--openssl-legacy-provider`. See [Configuration](configuration.md#environment-variables).

Credential names are unique. A credential that a network uses cannot be deleted until you remove it from that network. A credential's kind cannot change: create a new one instead.

### Test a credential

**Test** on a credential contacts one device you name, now. The test is recorded in the audit log.

- SNMP: reads the system group on port 161 and reports `SNMP answered: <sysName>.` If nothing answers, it says `No SNMP answer. Check the address, the credential, the device's SNMP access list, and any firewall on UDP 161.`
- SSH: signs in on port 22, runs `show cdp neighbors detail`, and reports how many CDP neighbors are in the output. If NerdPoll already knows the device, the presented host key must match the stored one. The test does not store a key.

## 2. Define a network

Open **Networks**, then **Add network**. A network is a set of targets, the credentials to try on them, and how and when to scan.

![The network form: name, site, description, targets, exclusions, and the SNMP credentials to try.](images/network-form.png)

| Field | What it does |
| --- | --- |
| **Name** | A unique label. NerdGram uses it for the diagram's file name. |
| **Site** | Copied onto every device found here, unless you set a device's site by hand. Shown in NerdGram. |
| **Description** | Free text for people. |

### Targets and exclusions

**Targets** are one per line, or separated by commas. A line that starts with `#` is a comment.

```text
# Core and distribution
192.0.2.0/24
198.51.100.10-198.51.100.40
203.0.113.5-9
2001:db8::1
core-sw1.example.com
```

- A block from `/16` to `/32`. It must be written from its network address: `192.0.2.0/24`, not `192.0.2.7/24`. The network and broadcast addresses are skipped for blocks larger than `/31`.
- A range, written in full (`198.51.100.10-198.51.100.40`) or with the last octet only (`203.0.113.5-9`).
- A single IPv4 or IPv6 address. IPv6 blocks are too large to sweep, so list IPv6 devices one by one.
- A host name, resolved to its first IPv4 address when the scan runs.

One network covers at most 65,536 addresses. The form shows how many addresses the targets add up to as you type, and names any line it cannot read.

**Exclusions** take the same forms and are never probed, not even by the [neighbor crawl](#neighbor-crawl).

### SNMP

Tick the credentials to try, in order. For each address NerdPoll tries them one at a time and polls with the first that answers. Put the credential most of your devices use first: every wrong one costs a timeout on each address that does not accept it.

| Field | Default | Range | What it does |
| --- | --- | --- | --- |
| **Port** | 161 | 1 to 65535 | The SNMP port on the devices. |
| **Timeout (ms)** | 2000 | 250 to 30000 | How long to wait for each answer. |
| **Retries** | 1 | 0 to 5 | How many times to resend a request that got no answer. |
| **Hosts at once** | 32 | 1 to 256 | How many addresses are probed in parallel. |

An address that does not answer costs about **Timeout** × (**Retries** + 1) for each credential tried. With the defaults and one credential, that is 4 seconds, so a /24 with 32 hosts at once takes about half a minute even when nothing answers. Raise **Hosts at once** for large, sparse ranges. Lower it for slow links, or for devices that rate-limit SNMP.

### SSH neighbor collection

**When to use SSH**:

- **Never**: SNMP only.
- **When SNMP finds no neighbors**: for a device that answered SNMP but reported no CDP or LLDP neighbors (common when those MIBs are not exposed), sign in over SSH and run `show cdp neighbors detail` and `show lldp neighbors detail`.
- **Always, in addition to SNMP**: run them on every device that answered SNMP, and merge the results.

Tick the SSH credentials to try. They are tried in order, on port 22, until one signs in. Each command has 20 seconds to finish. The output is read in the Cisco IOS, IOS-XE, NX-OS, and Arista EOS formats.

SSH adds neighbors to a device that answered SNMP. It does not discover a device on its own.

The first SSH connection to a device records its host key (`SHA256:...`), shown on the device's page. A later connection that presents a different key is refused and logged: `The device presented a different SSH host key than the one stored.` If the change is expected, for example after a replacement or a reinstall, an administrator chooses **Forget host key** on the device, and the next scan records the new key.

### Neighbor crawl

**Also poll CDP and LLDP neighbors whose management address is inside the crawl scope**: when a polled device reports a neighbor's management address, NerdPoll adds that address to the scan.

- **Hops from the targets** (1 to 5, default 2): how far from the original targets the crawl may go.
- **Crawl scope**: the blocks a neighbor's address must be in. Left empty, the scope is the private ranges only (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10`), so a neighbor's public or IPv6 address is not followed unless you add it (IPv6 as single addresses).
- Exclusions always win, and an address is never probed twice in one scan.
- The scan log says which neighbors were followed, and names those that were not because they are outside the crawl scope or excluded.

The log says which neighbor led to each new address, for example `following LLDP neighbor dist1.example.com at 192.0.2.11.`

### Schedule

Turn on **Scan on a schedule** and pick **How often**: every 15 minutes, 30 minutes, hour, 4 hours, 12 hours, day, or week.

![The rest of the network form: SNMP timing, SSH neighbor collection, neighbor crawl, and the schedule.](images/network-form-options.png)

NerdPoll checks for due networks every 30 seconds. A due network that is already scanning is skipped until its next interval. Scheduled scans show **Schedule** as their trigger. `NERDPOLL_SCHEDULER=off` stops all scheduled scans; on-demand scans still run.

## 3. Scan

**Scan now** on a network starts a scan. If one is already queued or running for that network, you are taken to it instead. **Scans** lists every run. A scan's page shows its log as it runs, and **Cancel scan** stops it. See [Scans](features.md#scans).

**Settings & NerdGram** (administrators) controls **Scans at the same time** (1 to 8; more wait in a queue), **Scan history kept per network**, and whether viewers may start and cancel scans.

## How a scan works

1. NerdPoll expands the targets into addresses, removes the exclusions, and logs how many addresses it will probe.
2. Up to **Hosts at once** addresses are probed in parallel. For each, the SNMP credentials are tried in order. An address where none answers is quiet in the log. A credential that fails for another reason, such as an authentication error, is logged by name.
3. With the first credential that answers, NerdPoll reads the system group, the interface, address, and ENTITY tables, and the LLDP and CDP neighbor tables. A table that times out is skipped, and the rest is kept.
4. If the network asks for it, SSH adds CDP and LLDP neighbors.
5. NerdPoll matches the answer to a device it already knows: by address, else by serial number and sysObjectID, else by sysName and sysObjectID (unless the name is a factory default such as `switch` or `router`). A device that answers on two addresses in one scan is stored once, and the log says `same device as`.
6. With the crawl on, neighbors inside the crawl scope join the queue. Neighbors outside it, or excluded, are named in the log and skipped.
7. When every address is done, each known device of this network whose address was probed and that did not answer is marked **unreachable**. It keeps its last data. A device whose address is no longer in the targets is left as it was.
8. If a NerdGram connection sends after each scan, the network's diagram is sent. See [Sending diagrams to NerdGram](nerdgram.md).

If NerdPoll stops during a scan, that scan is marked failed at the next start. Start it again.

## What NerdPoll reads

For each device that answers SNMP:

| Data | Source |
| --- | --- |
| Name, description, uptime, contact, location, sysObjectID, services | SNMPv2-MIB system group |
| Interfaces: name, alias, type, MTU, speed, admin and operational status, MAC | IF-MIB `ifTable` and `ifXTable` |
| IPv4 addresses and prefixes | IP-MIB `ipAddrTable` |
| Neighbors | LLDP-MIB and CISCO-CDP-MIB, plus SSH when the network asks for it |
| Model and serial number | ENTITY-MIB |

Every read is a GET or a walk. NerdPoll never sets an SNMP value, and over SSH it runs only the two `show` commands.

## Vendor and platform

NerdPoll names the vendor from the IANA enterprise number in sysObjectID (`1.3.6.1.4.1.<number>`), and the platform and OS version from sysDescr. It knows the common network vendors: Cisco, Juniper, Arista, HPE and Aruba, Extreme, Fortinet, Palo Alto Networks, Check Point, F5, Huawei, MikroTik, Ubiquiti, Dell, Nokia, and more. **MIBs & vendors** lists every enterprise number it knows.

Platforms recognized from sysDescr include Cisco IOS, IOS-XE, IOS-XR, NX-OS, ASA, and AireOS, Junos, Arista EOS, FortiOS, PAN-OS, MikroTik RouterOS, ArubaOS and ArubaOS-CX, HPE ProCurve, Huawei VRP, ExtremeXOS, SonicOS, pfSense, OPNsense, VMware ESXi, Windows, FreeBSD, and Linux.

The role (router, switch, firewall, wireless, server) comes from the platform when it implies one, and otherwise from the SNMP sysServices value. An administrator can change it on the device's page.

## MIBs

Standard MIBs are built in. **Import MIB files** on **MIBs & vendors** adds vendor MIBs. Files can be `.mib`, `.my`, or `.txt`, and several can be imported at once.

- Import a MIB after the MIBs it imports. NerdPoll checks each file and names any dependency that is missing.
- A product MIB (for example a vendor's `*-PRODUCTS-MIB`) lets NerdPoll name a device's model from its sysObjectID. The name appears under the device's sysObjectID, and in the **Model** column when the device does not report a model. Importing or deleting a MIB updates these names at once, without a rescan.
- **OID lookup** translates both ways: `1.3.6.1.2.1.31.1.1.1.1` to `IF-MIB::ifName`, or the name back to the OID.

A MIB can be deleted only after the MIBs that import it.

## The inventory

The dashboard shows the first page of discovered devices. **Devices** is the full inventory: search by name, address, vendor, platform, model, or serial; filter by status, vendor, and network; sort any column; choose the page size; and **Export CSV** for the current filter. See [Devices](features.md#devices).

A device's page shows its identity, how it was polled, its neighbors, and its interfaces. Administrators can set its **Role** and **Site** (a later scan keeps them), forget its SSH host key, or delete it. A deleted device returns if a later scan finds it again. Deleting a network keeps its devices, without a network.

## See also

- [Getting started](getting-started.md)
- [Features](features.md)
- [Sending diagrams to NerdGram](nerdgram.md)
- [Troubleshooting](troubleshooting.md#scans)
