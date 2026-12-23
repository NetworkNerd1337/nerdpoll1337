# FAQ

Short answers to common questions, with links to the full explanation.

[Back to the documentation index](README.md)

## Contents

- [General](#general)
- [Discovery](#discovery)
- [Credentials and security](#credentials-and-security)
- [NerdGram](#nerdgram)
- [Running it](#running-it)
- [See also](#see-also)

## General

### What is NerdPoll1337?

A polling engine. It finds devices on your networks with SNMP and SSH, keeps an inventory of them, and sends that data to other NetworkNerd1337 apps. The first is NerdGram1337, which turns each network into a diagram. See [Features](features.md).

### Does it need NerdGram?

No. On its own NerdPoll discovers, keeps the inventory, and records what changed, and other tools can use what it finds:

- The web app has the inventory with search and CSV export, a [map](features.md#map) of each network or all of them together, each device's interfaces, neighbors, routing peers, and links, the change history, and the scan logs.
- Scripts and other apps read the same data through the [HTTP API](api.md) with an [API token](api.md#api-tokens): a whole network's devices, interfaces, and links in one call (see [Using NerdPoll with other tools](integrations.md)), devices, endpoints, changes, and scans.
- An [HTTP feed](integrations.md#push-the-topology-after-each-scan) pushes each network's topology to any app after every scan.
- [Webhooks](webhooks.md) tell Slack, Microsoft Teams, or your own systems when a device or link changes, or a scan fails.
- [Prometheus](integrations.md#prometheus) reads the list of devices NerdPoll found, so snmp_exporter polls each one.
- [NetBox](integrations.md#netbox) is kept up to date with the devices, interfaces, addresses, VLANs, and cables NerdPoll found, and NerdPoll changes only what it created there.
- [Ansible](integrations.md#ansible) reads every device NerdPoll found as its inventory, grouped by network, site, role, vendor, and platform.
- [Prometheus metrics](monitoring.md) show how NerdPoll itself is doing.

In the app, NerdGram is one of the outputs on **Settings & outputs**, beside HTTP feeds and NetBox, and the dashboard's **Outputs** card shows how each one last went. Any other app can read a whole network, or take it from an HTTP feed after each scan. See [NerdPoll on its own and with other tools](roadmap.md#next-nerdpoll-on-its-own-and-with-other-tools).

### Do I need NerdGram to see a diagram?

No. **Map** draws any network, or all of them with the hybrid links between them, in NerdPoll itself, and **Download SVG** saves the drawing. It is view only and lays itself out: you cannot move a device or add a note. To edit, arrange, and share diagrams, and to keep your edits when the network changes, send them to NerdGram. See [Map](features.md#map) and [Sending diagrams to NerdGram](nerdgram.md).

### Does it scan cloud accounts (AWS, Azure, GCP)?

AWS, yes: NerdPoll reads VPCs, subnets, gateways, transit gateways, VPN tunnels, peering, Direct Connect, load balancers, firewalls, and optionally EC2 instances, with read-only calls. Azure, yes: VNets, subnets, VPN and ExpressRoute gateways, ExpressRoute circuits, peering, Virtual WAN hubs, firewalls, load balancers, private endpoints, and optionally virtual machines, with the Reader role. GCP, yes: VPC networks, subnets, peering, Cloud Routers and their BGP sessions, HA and Classic VPN, VLAN attachments, forwarding rules, and optionally VM instances, with a service account and a read-only custom role. See [Reading cloud accounts](cloud.md).

### Does it change anything on my devices?

No. SNMP is read only: GET and walk, never SET. Over SSH it runs only read-only `show`, `display`, and `get` commands, and RouterOS `print` commands. See [What NerdPoll reads](discovery.md#what-nerdpoll-reads).

### Does it send data anywhere?

Only to the NerdGram connections, [HTTP feeds](integrations.md#push-the-topology-after-each-scan), [NetBox](integrations.md#netbox) connections, and [webhook endpoints](webhooks.md) an administrator adds. There is no telemetry and no update check. See [Security](security.md#discovery).

### Is it free?

Yes, under the [MIT license](../LICENSE).

## Discovery

### Which devices does it find?

Anything that answers SNMP v2c or v3 with a credential you give it: switches, routers, firewalls, wireless controllers, servers, and so on. NerdPoll names the vendor from sysObjectID and recognises common platforms from sysDescr. See [Vendor and platform](discovery.md#vendor-and-platform).

With **SSH discovery** on, it also polls network devices that answer only SSH: Cisco IOS, IOS-XE, IOS-XR, and NX-OS, Arista EOS, Juniper Junos, Huawei VRP, H3C or HPE Comware, Fortinet FortiOS, Palo Alto PAN-OS, and MikroTik RouterOS. See [SSH discovery](discovery.md#ssh-discovery).

### Does it ping sweep?

No. It sends SNMP requests to each address in the targets, and to neighbors when crawling is on. With SSH discovery on, an address that does not answer SNMP is tried on port 22. An address that answers neither is not recorded, even if it answers ping.

### How large a network can it scan?

Up to 65,536 addresses per network (a /16). Use more networks for more. The time a scan takes depends mostly on how many addresses do not answer, the SNMP timeout and retries, and **Hosts at once**. See [SNMP](discovery.md#snmp).

### Does it support IPv6?

Yes. A target can be an IPv6 address or a block of `/112` or smaller; a host name is tried at each IPv4 and IPv6 address it resolves to; exclusions and the crawl scope take IPv6 blocks of any size; and the crawl follows neighbors that report only an IPv6 management address. NerdPoll reads interfaces' IPv6 addresses from IP-MIB and sends them to NerdGram. Larger IPv6 blocks are too big to sweep: list those devices, or let the crawl find them. See [Targets and exclusions](discovery.md#targets-and-exclusions).

### Why is SSH needed if SNMP works?

It is optional. Some devices do not expose CDP or LLDP neighbors over SNMP, and some do not run SNMP at all. With SSH neighbor collection on, NerdPoll reads neighbors with the platform's own commands (for example `show lldp neighbors` on Junos, `display lldp neighbor` on Huawei). With SSH discovery on, it polls devices that answer only SSH. See [SSH neighbor collection](discovery.md#ssh-neighbor-collection) and [Command sets](discovery.md#command-sets).

### How does it draw links between devices?

From CDP and LLDP first (solid lines), then from OSPF and BGP adjacencies, then from two polled devices sharing a point-to-point subnet. Those last two are drawn dashed, as inferred, on the [Map](features.md#map) and in NerdGram. See [Links](discovery.md#links).

### A device has two addresses and shows up once. Why?

NerdPoll recognises the same device at another address by its serial number, or by its sysName, together with sysObjectID, and keeps one record. See [Some devices are missing](troubleshooting.md#some-devices-are-missing).

### What happens to a device that is gone?

It is marked **unreachable** the next time a scan of its network does not get an answer from it. If it answers TCP on port 22, 443, or 830 but neither SNMP nor SSH, it is marked **no management access** instead: it is up, but NerdPoll cannot read it. It stays in the inventory until an administrator deletes it, or, with **Remove after** set on its network, until it has not answered for that many days. See [Reachability](discovery.md#reachability) and [Stale devices](discovery.md#stale-devices).

### Can I import my vendor's MIBs?

Yes, on **MIBs & vendors**. Imported MIBs name products from sysObjectID and translate OIDs. Import a MIB's dependencies first. See [MIBs](discovery.md#mibs).

## Credentials and security

### How are device credentials stored?

Encrypted with AES-256-GCM before they reach the database, with a key kept apart from the data. They are never shown again, not even to administrators. See [Stored credentials](security.md#stored-credentials).

### What happens if I lose the encryption key?

NerdPoll still works, but every stored secret must be entered again. Back up the key with the database. See [The encryption key](data-and-backups.md#the-encryption-key).

### Can viewers see credentials?

They see the name, kind, and description of each credential set, never the secrets or the details.

### Can I use SNMPv3 with DES?

Only with `NODE_OPTIONS=--openssl-legacy-provider`, because current Node.js turns DES off. Use AES where you can. See [Scan messages](troubleshooting.md#scan-messages).

### Is two-factor sign-in required?

For the built-in `admin`, yes: its first sign-in sets it up, and it cannot be turned off. For every other account it is optional, and each user turns it on in their profile. Turn it on for every administrator. See [Two-factor sign-in](users.md#two-factor-sign-in).

### Can I sign in with LDAP, Active Directory, or SSO?

Not yet. Accounts are local to NerdPoll.

## NerdGram

### What does NerdPoll send to NerdGram?

One network diagram per NerdPoll network: devices, their links from CDP and LLDP, and details such as vendor and model. Never credentials. See [What is sent](nerdgram.md#what-is-sent).

### Will it overwrite diagrams I edited?

Only the part NerdPoll generated. NerdGram keeps notes outside the generated section. NerdPoll does not replace a diagram that you drew yourself at the same path; that sync fails with `409` instead. See [Where diagrams go](nerdgram.md#where-diagrams-go).

### How often are diagrams updated?

After every completed scan, when **Send a network's diagram after each completed scan** is on for the connection, and whenever you choose **Sync now**.

## Running it

### Docker or Node.js?

Either. Docker is simplest and the most locked down. Node.js suits a host without Docker. The data folder is the same, so you can move between them. See [Choose Docker or Node.js](install.md#choose-docker-or-nodejs).

### Can more than one person use it?

Yes. Administrators add users with the administrator or viewer role. See [Users](users.md).

### Can I run more than one NerdPoll on the same data?

No. One NerdPoll owns its data folder. Two copies on the same database would each run the schedule, start the same scans, and get in each other's way. To scan from more than one place, run separate NerdPolls, each with its own data.

### How do I reach it from other machines?

Put it behind a reverse proxy with HTTPS, and keep NerdPoll itself on `127.0.0.1`. See [Remote access](configuration.md#remote-access).

### How do I back it up?

Stop it and copy the data folder, or take an online copy of the database. See [Data and backups](data-and-backups.md).

### Is there an API?

Yes, the JSON API the web app uses. Scripts call it with an [API token](api.md#api-tokens) that has a viewer, scan, or administrator role. See [HTTP API](api.md).

## See also

- [Getting started](getting-started.md)
- [Troubleshooting](troubleshooting.md)
- [Features](features.md)
