# Discovering networks

NerdPoll finds devices with SNMP, adds CDP and LLDP neighbors from SNMP or the device CLI over SSH, and keeps what it finds in the device inventory. Administrators set up credentials and networks. Everyone can browse the results.

Hyperscaler sources (AWS, Azure, GCP) are planned and not built yet.

## 1. Add credentials

Open **Credentials** and add the sets your devices accept. NerdPoll encrypts every secret before it is stored and never shows it again; an edit form shows only whether a secret is set. See [Security](security.md#stored-credentials).

| Type | Fields |
| --- | --- |
| SNMPv2c | **Community string**. |
| SNMPv3 | User name, **Security level** (noAuthNoPriv, authNoPriv, authPriv), **Authentication protocol** (SHA, SHA224, SHA256, SHA384, SHA512, MD5) and passphrase, **Privacy protocol** (AES-128, AES-256 Blumenthal, AES-256 Reeder/Cisco, DES) and passphrase, optional **Context**. |
| SSH | User name, then a **Password** or a **Private key** (with its **Key passphrase** if it has one). Used only for CDP and LLDP. |

Prefer SNMPv3 with authPriv, SHA256 or stronger, and AES. DES is turned off in current Node.js builds; a device that only offers DES needs `NODE_OPTIONS=--openssl-legacy-provider` (see [Install](install.md#settings)).

**Test** on a credential tries it against one device address and reports what answered, such as the device's sysName for SNMP or a successful sign-in for SSH. A credential that a network uses cannot be deleted until you remove it from that network.

## 2. Define a network

Open **Networks**, then **Add network**.

**Targets** are one per line (or separated by commas). A line that starts with `#` is a comment.

```
# Core and distribution
192.0.2.0/24
198.51.100.10-198.51.100.40
203.0.113.5-9
2001:db8::1
core-sw1.example.com
```

- A block from `/16` to `/32`. Network and broadcast addresses are skipped below `/31`.
- A range, written in full or with the last octet only (`203.0.113.5-9`).
- A single IPv4 or IPv6 address. IPv6 blocks are too large to sweep, so list IPv6 devices one by one.
- A host name, resolved when the scan runs.

One network covers at most 65,536 addresses. The form shows how many addresses the targets add up to as you type. **Exclusions** take the same forms and are never probed.

**Site** is copied onto every device found here, unless you set a device's site by hand.

**SNMP**: tick the credentials to try, in order. For each address NerdPoll tries them one at a time and polls with the first one that answers. **Port** (161), **Timeout (ms)**, **Retries**, and **Hosts at once** (how many addresses are probed in parallel) tune the sweep.

**SSH neighbor collection** (**When to use SSH**):

- **Never**: SNMP only.
- **When SNMP finds no neighbors**: for a device that answered SNMP but reported no CDP or LLDP neighbors (common when those MIBs are not exposed), sign in over SSH and run `show cdp neighbors detail` and `show lldp neighbors detail`. This works on Cisco IOS, IOS-XE, NX-OS, and Arista EOS output.
- **Always, in addition to SNMP**: run them on every device and merge the results.

SSH adds neighbors to a device that answered SNMP. It does not discover a device on its own. The first SSH connection to a device records its host key. A later connection that presents a different key is refused and logged, until an administrator chooses **Forget host key** on that device.

**Crawl** (**Also poll CDP and LLDP neighbors whose management address is inside the crawl scope**): when a neighbor reports a management address, NerdPoll scans that address too, up to **Hops from the targets** away (1 to 5). **Crawl scope** limits where it may go. Left empty, the scope is the private ranges only (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10`), so a neighbor's public or IPv6 address is not followed unless you add it (IPv6 as single addresses). Exclusions always win.

**Schedule**: turn on **Scan on a schedule** and pick **How often**, from every 15 minutes to every week. NerdPoll checks for due networks every 30 seconds.

## 3. Scan

**Scan now** on a network starts a scan. If one is already running for that network, you are taken to it instead. **Scans** lists every run with its progress, how many devices answered, and how many were new. A scan's page shows its log as it runs, and **Cancel** stops it.

Settings (administrators) controls **Scans at the same time** (1 to 8; more wait in a queue), **Scan history kept per network**, and whether viewers may start and cancel scans.

A scan never stores a secret in its log. An address that does not answer is quiet; a credential that fails for another reason is logged by name.

## What NerdPoll reads

For each device that answers SNMP:

| Data | Source |
| --- | --- |
| Name, description, uptime, contact, location, sysObjectID | SNMPv2-MIB system group |
| Interfaces: name, alias, type, speed, status, MAC | IF-MIB `ifTable` and `ifXTable` |
| IPv4 addresses and prefixes | IP-MIB `ipAddrTable` |
| Neighbors | LLDP-MIB and CISCO-CDP-MIB, plus SSH when the network asks for it |
| Model and serial number | ENTITY-MIB |

Every read is a GET or a walk. NerdPoll never sets an SNMP value and runs only the two `show` commands over SSH.

A device that stops answering is marked **unreachable** on the next scan of its network and keeps its last data.

## Vendor and platform

NerdPoll names the vendor from the IANA enterprise number in sysObjectID, and the platform and OS version from sysDescr. It knows the common network vendors (Cisco, Juniper, Arista, HPE and Aruba, Extreme, Fortinet, Palo Alto Networks, MikroTik, Ubiquiti, and more). **MIBs & vendors** lists them.

## MIBs

Standard MIBs are built in. **Import MIB files** on **MIBs & vendors** adds vendor MIBs:

- Import a MIB after the MIBs it imports. NerdPoll checks each file and names any dependency that is missing.
- A product MIB (for example a vendor's `*-PRODUCTS-MIB`) lets NerdPoll name a device's model from its sysObjectID. The name appears as the device's sysObjectID name.
- **OID lookup** translates in both directions: `1.3.6.1.2.1.31.1.1.1.1` to `IF-MIB::ifName`, or the name back to the OID.

A MIB can be deleted only after the MIBs that import it.

## The inventory

The dashboard shows a page of discovered devices with search and filters. **Devices** is the full inventory: search by name, address, vendor, platform, model, or serial; filter by status, vendor, and network; sort any column; choose the page size; and **Export CSV** for the current filter.

A device's page shows its identity, how it was polled, its neighbors, and its interfaces. Administrators can set its **Role** and **Site** (a later scan keeps them), forget its SSH host key, or delete it. A deleted device returns if a later scan finds it again.
