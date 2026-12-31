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

A polling engine. It finds devices on your networks with SNMP, SSH, and gNMI, reads network controllers such as UniFi, Meraki, and Catalyst Center, reads the hosts of VMware vCenter and Proxmox VE, and reads your cloud accounts. It keeps an inventory of them, and sends that data to other NetworkNerd1337 apps. The first is NerdGram1337, which turns each network into a diagram. See [Features](features.md).

### Does it need NerdGram?

No. On its own NerdPoll discovers, keeps the inventory, and records what changed. The web app shows it all:

- the inventory, with search and CSV export, and each device's interfaces, neighbors, routing peers, and links;
- a [map](features.md#map) of each network, or all of them together;
- the change history and the scan logs.

Other tools can use what it finds:

| Tool | What it gets |
| --- | --- |
| Scripts and other apps | The same data through the [HTTP API](api.md) with an [API token](api.md#api-tokens). One call reads a whole network's devices, interfaces, and links. See [Using NerdPoll with other tools](integrations.md). |
| [HTTP feed](integrations.md#push-the-topology-after-each-scan) | Each network's topology, pushed to any app after every scan. |
| [Webhooks](webhooks.md) | A message to Slack, Microsoft Teams, or your own systems when a device or link changes, or a scan fails. |
| [Prometheus](integrations.md#prometheus) | The list of devices NerdPoll found, so snmp_exporter polls each one. |
| [NetBox](integrations.md#netbox) | The devices, interfaces, addresses, VLANs, and cables NerdPoll found, kept up to date. NerdPoll changes only what it created there. |
| [Ansible](integrations.md#ansible) | Every device as its inventory, grouped by network, site, role, vendor, and platform. |
| [An assistant over MCP](mcp.md) | Answers from the inventory, and changes when you allow them. |
| [Prometheus metrics](monitoring.md) | How NerdPoll itself is doing. |

In the app, NerdGram is one of the outputs on **Settings & outputs**, beside HTTP feeds and NetBox. The dashboard's **Outputs** card shows how each one last went. See [NerdPoll on its own and with other tools](roadmap.md#nerdpoll-on-its-own-and-with-other-tools).

### Do I need NerdGram to see a diagram?

No. **Map** draws any network in NerdPoll itself, or all of them with the hybrid links between them. **Download SVG** saves the drawing. It is view only and lays itself out: you cannot move a device or add a note.

To edit, arrange, and share diagrams, and to keep your edits when the network changes, send them to NerdGram. See [Map](features.md#map) and [Sending diagrams to NerdGram](nerdgram.md).

### Does it read UniFi, Meraki, Mist, Aruba Central, and Catalyst Center?

Yes, with an API key, an API client, or a user that can only view. NerdPoll asks the controller for its gateways, switches, and access points, and their ports and neighbors. The devices themselves need no SNMP. See [Reading network controllers](controllers.md).

### Does it read VMware and Proxmox VE?

Yes. NerdPoll reads the hosts of vCenter 8.0 Update 1 or later, and of Proxmox VE, with their virtual machines, and finds the switch port each host is on. See [Reading virtualization hosts](virtualization.md).

### Does it scan cloud accounts (AWS, Azure, GCP)?

Yes, all three, with read-only calls:

| Provider | What NerdPoll reads | Access it needs |
| --- | --- | --- |
| AWS | VPCs, subnets, gateways, transit gateways, VPN tunnels, peering, Direct Connect, load balancers, firewalls, and optionally EC2 instances | A read-only policy |
| Azure | VNets, subnets, VPN and ExpressRoute gateways, ExpressRoute circuits, peering, Virtual WAN hubs, firewalls, load balancers, private endpoints, and optionally virtual machines | The Reader role |
| GCP | VPC networks, subnets, peering, Cloud Routers and their BGP sessions, HA and Classic VPN, VLAN attachments, forwarding rules, and optionally VM instances | A service account and a read-only custom role |

See [Reading cloud accounts](cloud.md).

### Does it change anything on my devices?

No. Every way it reads a device is read only:

- **SNMP:** GET and walk, never SET.
- **SSH:** only read-only `show`, `display`, and `get` commands, and RouterOS `print` commands. With [configuration backups](discovery.md#configuration-backups) on, RouterOS also gets `/export terse`, which prints its configuration.
- **gNMI:** only `Capabilities` and `Get`, never `Set`.

See [What NerdPoll reads](discovery.md#what-nerdpoll-reads).

### Does it send data anywhere?

Only where an administrator sets it up:

- NerdGram connections, [HTTP feeds](integrations.md#push-the-topology-after-each-scan), [NetBox](integrations.md#netbox) connections, and [webhook endpoints](webhooks.md);
- the provider of [AI identification](ai.md), if you turn it on. With a model on your own computer, nothing leaves your network;
- the other nodes of your own [cluster](distributed.md), if you make one.

There is no telemetry and no update check. **About**, at the top of every page, has the version you run and a link to the releases. See [Security](security.md#discovery).

### Does it use AI?

Only if you turn it on. [AI identification](ai.md) asks a model what the hosts are that scans found and NerdPoll does not poll. The model runs on your own computer with Ollama, or at Anthropic, OpenAI, or xAI with your key. You decide on every suggestion.

An assistant such as Claude can also read the inventory over [MCP](mcp.md). That is separate, and off by default too.

### Is it free?

Yes, under the [MIT + No Capture License (MITNC-1.1)](../LICENSE), for everyone except the parties it excludes. It is a source-available license, not an OSI-approved open source one. Read the license for who is excluded.

### Can I read these guides without internet access?

Yes. They ship with NerdPoll, and the **Docs** button on every page opens the guide to that page. See [The Docs button](features.md#the-docs-button).

## Discovery

### Which devices does it find?

Anything that answers SNMP v2c or v3 with a credential you give it: switches, routers, firewalls, wireless controllers, servers, and so on. NerdPoll names the vendor from sysObjectID and recognises common platforms from sysDescr. See [Vendor and platform](discovery.md#vendor-and-platform).

With [SSH discovery](discovery.md#ssh-discovery) on, it also polls network devices that answer only SSH:

- Cisco IOS, IOS-XE, IOS-XR, and NX-OS;
- Arista EOS and Juniper Junos;
- Huawei VRP, and H3C or HPE Comware;
- Fortinet FortiOS, Palo Alto PAN-OS, and MikroTik RouterOS.

It can also read devices over [gNMI](discovery.md#gnmi-polling), for those that do not answer SNMP or before SNMP.

### Does it ping sweep?

No. It sends SNMP requests to each address in the targets, and to neighbors when crawling is on. With SSH discovery on, an address that does not answer SNMP is tried on port 22.

An address that answers neither gets a short [TCP probe](discovery.md#reachability) of ports 22, 443, and 830. A new address that answers only that is named in the scan log and not added to the inventory. An address that answers nothing is not recorded, even if it answers ping.

### How large a network can it scan?

Up to 65,536 addresses per network (a /16). Use more networks for more. The time a scan takes depends mostly on how many addresses do not answer, the SNMP timeout and retries, and **Hosts at once**. See [How long a scan takes](discovery.md#how-long-a-scan-takes) and [SNMP](discovery.md#snmp).

### Does it support IPv6?

Yes.

- **Targets:** an IPv6 address, or a block of `/112` or smaller. A host name is tried at each IPv4 and IPv6 address it resolves to.
- **Exclusions and the crawl scope** take IPv6 blocks of any size.
- **The crawl** follows neighbors that report only an IPv6 management address.
- **Interfaces:** NerdPoll reads their IPv6 addresses from IP-MIB and sends them to NerdGram.

Larger IPv6 blocks are too big to sweep: list those devices, or let the crawl find them. See [Targets and exclusions](discovery.md#targets-and-exclusions).

### Why is SSH needed if SNMP works?

It is optional. It helps with two kinds of device:

- **Devices that do not expose CDP or LLDP neighbors over SNMP.** With SSH neighbor collection on, NerdPoll reads neighbors with the platform's own commands. Examples are `show lldp neighbors` on Junos and `display lldp neighbor` on Huawei.
- **Devices that do not run SNMP at all.** With SSH discovery on, NerdPoll polls devices that answer only SSH.

See [SSH neighbor collection](discovery.md#ssh-neighbor-collection) and [Command sets](discovery.md#command-sets).

### How does it draw links between devices?

In this order:

1. CDP and LLDP, drawn as solid lines.
2. OSPF and BGP adjacencies.
3. Two polled devices sharing a point-to-point subnet.

The last two are drawn dashed, as inferred, on the [Map](features.md#map) and in NerdGram. Links read from a cloud account are solid. See [Links](discovery.md#links).

### A device has two addresses and shows up once. Why?

NerdPoll recognises the same device at another address by its serial number, or by its sysName, together with sysObjectID, and keeps one record. See [Some devices are missing](troubleshooting.md#some-devices-are-missing).

### What happens to a device that is gone?

The next scan of its network that gets no answer from it marks it:

- **unreachable**, when nothing answers;
- **no management access**, when it answers TCP on port 22, 443, or 830 but neither SNMP nor SSH. It is up, but NerdPoll cannot read it.

It stays in the inventory until an administrator deletes it. With **Remove after** set on its network, it goes once it has not answered for that many days. See [Reachability](discovery.md#reachability) and [Stale devices](discovery.md#stale-devices).

### Can I import my vendor's MIBs?

Yes, on **MIBs & vendors**. You often do not have to: NerdPoll knows [many models](discovery.md#models), Cisco Catalyst and Nexus included. Imported MIBs name the other products from sysObjectID, and translate OIDs. They also name a vendor NerdPoll does not know. Drop the vendor's files, folder, or `.zip` on the page, in any order. See [MIBs](discovery.md#mibs).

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

- **For the built-in `admin`**, yes. Its first sign-in sets it up, and it cannot be turned off.
- **For every other account**, it is optional, and each user turns it on in their profile. Turn it on for every administrator.

See [Two-factor sign-in](users.md#two-factor-sign-in).

### Can I sign in with LDAP, Active Directory, or SSO?

With SSO, yes: NerdPoll signs people in through any OpenID Connect provider, such as Microsoft Entra ID, Okta, Keycloak, Authentik, or Google. Groups at the provider decide who is an administrator, an operator, or a viewer. See [Single sign-on](users.md#single-sign-on).

NerdPoll does not talk to LDAP or Active Directory itself. Use an OpenID Connect provider that reads your directory.

## NerdGram

### What does NerdPoll send to NerdGram?

One network diagram per NerdPoll network: devices, their interfaces, VLANs, and links, and details such as vendor and model. A connection can also send one combined diagram of several networks. Never credentials. See [What is sent](nerdgram.md#what-is-sent).

### Will it overwrite diagrams I edited?

Only the part NerdPoll generated. NerdGram keeps notes outside the generated section. NerdPoll does not replace a diagram that you drew yourself at the same path; that sync fails with `409` instead. See [Where diagrams go](nerdgram.md#where-diagrams-go).

### How often are diagrams updated?

After every completed scan, when **Send a network's diagram after each completed scan** is on for the connection, and whenever you choose **Sync now**.

## Running it

### Docker or Node.js?

Either. Docker is simplest and the most locked down. Node.js suits a host without Docker. The data folder is the same, so you can move between them. See [Choose Docker or Node.js](install.md#choose-docker-or-nodejs).

### Can more than one person use it?

Yes. Administrators add users with the administrator, operator, or viewer role. See [Users](users.md).

### Can I run more than one NerdPoll on the same data?

No. One NerdPoll owns its data folder. Two copies on the same database would each run the schedule, start the same scans, and get in each other's way.

To scan from more than one place, or to keep going when a machine is lost, join several NerdPolls into a cluster. Each has its own data folder. See [Distributed nodes](distributed.md).

### Can it run on a switch?

A part of it can. The [polling agent](agent.md) runs in a container on a Cisco Catalyst 9000 and polls for a master elsewhere. The full NerdPoll needs a server.

### How do I reach it from other machines?

Turn on [HTTPS](https.md), then [open the port](https.md#open-nerdpoll-to-other-machines). Or put NerdPoll behind a reverse proxy and keep it on `127.0.0.1`. See [Remote access](configuration.md#remote-access).

### Does it use HTTPS?

When you want it to. NerdPoll starts on plain HTTP. Turn it on under **Settings & outputs**, and the web interface, the API, and MCP take HTTPS only. There are two ways to a certificate:

- **Generate my own certificate:** NerdPoll makes it with one button. Browsers warn until you accept it once.
- **Upload a certificate** from your own CA, your company's, or a public one. **How to make a certificate** shows the commands for macOS, Windows, and Linux.

See [Generate or upload](https.md#generate-or-upload).

### Why does the browser warn about NerdPoll's certificate?

NerdPoll generated it, so no certificate authority vouches for it. The connection is encrypted all the same. Accept the warning, or [trust the certificate](https.md#open-nerdpoll-without-the-warning) on your computer.

### What happens when the certificate expires?

NerdPoll warns administrators on the dashboard from 60 days before. After the expiry it goes on over HTTPS, and browsers warn. It can renew a certificate it generated by itself. See [Before the certificate expires](https.md#before-the-certificate-expires).

### How do I back it up?

Stop it and copy the data folder, or take an online copy of the database with the `backup` command. The online copy does not hold the encryption key, so keep that too. See [Data and backups](data-and-backups.md).

### Is there an API?

Yes, the JSON API the web app uses. Scripts call it with an [API token](api.md#api-tokens) that has a viewer, scan, or administrator role. See [HTTP API](api.md).

## See also

- [Getting started](getting-started.md)
- [Troubleshooting](troubleshooting.md)
- [Features](features.md)
