# Roadmap

What is built, what comes next, and what NerdPoll will not do. This is a plan, not a commitment: scope and order can change.

[Back to the documentation index](README.md)

## Contents

- [Where we are](#where-we-are)
- [Milestones](#milestones)
- [The plans after the cloud collectors](#the-plans-after-the-cloud-collectors)
- [Hyperscaler collectors](#hyperscaler-collectors)
- [NerdPoll on its own and with other tools](#nerdpoll-on-its-own-and-with-other-tools)
- [The crypto inventory](#the-crypto-inventory)
- [NerdGram depth, deeper discovery, and joined-up features](#nerdgram-depth-deeper-discovery-and-joined-up-features)
- [gNMI polling](#gnmi-polling)
- [Distributed nodes](#distributed-nodes)
- [Polling agent for network devices](#polling-agent-for-network-devices)
- [The CBOM](#the-cbom)
- [AI identification](#ai-identification)
- [HTTPS in NerdPoll](#https-in-nerdpoll)
- [More depth over SNMP](#more-depth-over-snmp)
- [New ways to discover](#new-ways-to-discover)
- [The larger gaps](#the-larger-gaps)
- [Future ideas (not committed)](#future-ideas-not-committed)
- [What NerdPoll will not do](#what-nerdpoll-will-not-do)
- [Suggest something](#suggest-something)
- [See also](#see-also)

## Where we are

NerdPoll's newest release is `1.8.0` Spyglass. See [Releases](releases.md). Every plan on this page is built. The plans keep their issue numbers, so you can read why each step was made.

What is built and documented:

### Discovery and inventory

See [Discovering networks](discovery.md).

- **Polling:** SNMP v2c and v3, and [gNMI with OpenConfig](discovery.md#gnmi-polling) beside SNMP or instead of it. Devices that answer only SSH work too (Cisco, Arista, Juniper, Huawei, H3C, Fortinet, Palo Alto Networks, MikroTik).
- **Neighbors:** CDP and LLDP over SNMP or SSH, and OSPF, BGP, EIGRP, and IS-IS neighbors, OSPFv3 and IPv6 BGP included.
- **Wireless:** the [access points](discovery.md#access-points) of Cisco and Aruba wireless controllers.
- **Redundancy:** which gateway of an HSRP or VRRP group, and which firewall of a pair, is active, and vPC and Arista MLAG pairs. See [Redundancy](discovery.md#redundancy).
- **Crawling:** NerdPoll follows neighbors, over IPv6 too, with ARP, IPv6 neighbor, and DNS lookups for neighbors without an address.
- **Links:** IPsec tunnels, inferred routed and subnet links, and port-channels drawn as one link.
- **IPsec tunnels:** what routers and firewalls run, and with which algorithms. See [IPsec tunnels](discovery.md#ipsec-tunnels).
- **Layer 2 and VRFs:** VRFs on interfaces and routing peers, and VLANs on switches and switch ports, and the spanning tree with the links it blocks.
- **Endpoints:** optionally, the hosts on access ports, with their MAC and IP addresses.
- **Scans:** on demand, on a schedule, or of one device when its [SNMP trap or syslog message](discovery.md#device-messages) says that something changed.
- **Change history:** what each scan found had changed, on a Changes page, each device's History, and each scan.
- **Inventory:** devices, interfaces, addresses, and neighbors, with search, filters, and CSV export.
- **Hardware:** each device's chassis, modules, power supplies, fans, and optics, with serial numbers.
- **Importing networks:** from a CSV file, or from NetBox's sites and prefixes, with a preview first. See [Import networks](features.md#import-networks).
- **Configuration backups:** over SSH, encrypted, and shown with their secrets masked. You can compare any two side by side, and each change is in the device's history. See [Configuration backups](discovery.md#configuration-backups).
- **Configuration search and rules:** find a line in every device's configuration, and check them against your own rules. See [Configurations](configurations.md).
- **Subnets and VLANs:** what is in use in each subnet, VLAN names that differ, and duplicate addresses. See [Subnets and VLANs](features.md#subnets-and-vlans).
- **Identification:** vendor and platform, built-in standard MIBs, and vendor MIB import and file management.

### Network controllers

- **UniFi, Meraki, Juniper Mist, Aruba Central, and Catalyst Center:** gateways, switches, and access points with their ports, VLANs, neighbors, and hosts, through the controller's API. See [Reading network controllers](controllers.md).

### Virtualization hosts

- **VMware vCenter and Proxmox VE:** hosts with their interfaces and virtual machines, and the switch port each host is on. See [Reading virtualization hosts](virtualization.md).

### Cloud accounts

NerdPoll reads each provider with a read-only role. See [Reading cloud accounts](cloud.md).

| Provider | What it reads | How |
| --- | --- | --- |
| AWS | VPCs, subnets, route tables, gateways, transit gateways, VPN tunnels, peering, Direct Connect, load balancers, firewalls, and EC2 instances. | The AWS SDK and a read-only IAM policy. |
| Azure | VNets, subnets, route tables, peering, VPN and ExpressRoute gateways, connections, and circuits, and Virtual WAN hubs.<br>Firewalls, load balancers, application gateways, Bastion, NAT gateways, private endpoints, and virtual machines. | Azure Resource Graph and the Reader role. |
| GCP | VPC networks, subnets, peering, Cloud Routers and their BGP sessions, HA and Classic VPN, VLAN attachments, forwarding rules, and VM instances. | The Compute Engine API and a read-only custom role. |

### Crypto inventory

An administrator allows crypto scans per network. See [Crypto inventory](crypto.md).

- **TLS:** the versions, cipher suites, key exchange groups (post-quantum ones marked), ALPN, and certificate chains each address offers.
- **SSH:** each server's key exchange (post-quantum marked), host key, cipher, and MAC algorithms, with the legacy ones marked. Host keys are checked against the key discovery pinned. See [SSH](crypto.md#ssh).
- **Known from discovery:** SNMP protection, pinned SSH keys, and cloud VPN IKE versions.
- **Ports and schedules:** the default list, an extended list, your own ports and ranges, or all of them, with an estimate first. Scans can have a schedule of their own, and each lists what changed since the one before.
- **STARTTLS and findings:** graded findings with post-quantum readiness, a CycloneDX CBOM, CSV exports, and certificate expiry alerts and metrics. See [Findings and post-quantum readiness](crypto.md#findings-and-post-quantum-readiness).
- **AI identification:** a local or cloud model suggests what hosts are that NerdPoll does not poll, off by default. See [AI identification](ai.md).
- **IKE, DTLS, and QUIC over UDP:** only on networks that ask for it, and never past the first message. NerdPoll reads what each VPN gateway takes in IKEv2 and IKEv1, ML-KEM included, DTLS on VPN, Remote Desktop, and CoAP ports, and QUIC on 443 and 853. See [UDP: IKE, DTLS, and QUIC](crypto.md#udp-ike-dtls-and-quic).

### Outputs

- **NerdGram1337:** the first consumer. See [Sending diagrams to NerdGram](nerdgram.md).
- **Other tools:** a topology export, HTTP feeds, Prometheus, NetBox, and Ansible. See [Using NerdPoll with other tools](integrations.md).
- **Map:** NerdPoll's own drawing of the network. See [Map](features.md#map).
- **Webhooks:** signed, retried notifications to Slack, Microsoft Teams, or your own systems. They tell when devices, links, scans, syncs, or cloud reads change or fail. See [Webhooks](webhooks.md).
- **An MCP server:** an assistant such as Claude can answer questions from the inventory and, when an administrator allows it, run scans and change networks. See [MCP server](mcp.md).
- **Links back to NerdGram:** webhooks, feeds, and the topology document link to NerdGram's diagrams.

### Users, security, and operation

- **Guides:** the **Docs** button on every page opens the guide to it, from the copy that ships with NerdPoll. See [The Docs button](features.md#the-docs-button).
- **Users:** administrator, operator, and viewer roles, a built-in admin, optional two-factor sign-in, and an audit log. Single sign-on uses OpenID Connect, with roles from the identity provider's groups. See [Users](users.md).
- **API tokens:** for scripts, each with a viewer, scan, or administrator role, shown once and stored as a hash. See [API tokens](api.md#api-tokens).
- **HTTPS:** optional, with a certificate you upload, for the whole application. See [HTTPS](https.md).
- **Credentials:** stored encrypted. See [Security](security.md).
- **Several nodes:** a master, slaves that poll for it, and an HA master. See [Distributed nodes](distributed.md).
- **A polling agent:** a slave in a container on a Cisco Catalyst switch, or any x86-64 Docker host. See [Polling agent](agent.md).

## Milestones

Each minor version is a milestone with a [code name](releases.md#code-names) from `1.6` on. What each one changed is in the [changelog](../CHANGELOG.md).

| Version | Code name | What it is for |
| --- | --- | --- |
| `1.6.0` | Lookout | Released. See what needs attention, and find anything on the network: the [Needs attention](features.md#needs-attention) card, the [Checks page](nerdgram.md#the-checks-page), [interfaces and endpoints](features.md#interfaces-and-endpoints) across the inventory, the same [filters](features.md#filters-pages-share) on every page, and [names for unknown hosts](features.md#unknown-hosts). |
| `1.7.0` | Sounding | Released. Know what is in use, and hear only of what is new: [subnets and VLANs](features.md#subnets-and-vlans), [configuration search and rules](configurations.md), [accepted findings](crypto.md#accept-a-finding), and [webhooks for some networks and sites](webhooks.md#limit-a-webhook-to-networks-and-sites). |
| `1.8.0` | Spyglass | Released. Know what each device is: more [vendors and platforms](discovery.md#vendor-and-platform), [model names](discovery.md#models) with no MIB to import, and [MIB import](discovery.md#import-mibs) in one step, with an [Operator role](users.md#roles) for whoever looks after the MIBs. Also [a signing request](https.md#get-a-certificate-from-a-ca) for a certificate from a CA. |
| Next | Not chosen | More of what a network is made of: [new ways to discover](#new-ways-to-discover). More may come from the [ideas](#future-ideas-not-committed) below, or from what people [ask for](#suggest-something). |

## The plans after the cloud collectors

Three plans followed the cloud collectors, in this order. Each step was its own issue and pull request, with its own acceptance rows and tests. All three are built.

### Discovery depth (issue #19)

- Port-channels drawn as one link (built, #22).
- VRFs (built, #24).
- VLANs (built, #26).
- IPv6 BGP and OSPF peers (built, #28).
- More platforms over SSH (built, #30): FortiOS, PAN-OS, MikroTik RouterOS, and OSPF and BGP on Huawei and H3C.
- Telling a device that is down from one that refuses SNMP and SSH (built, #32).
- The hosts on switches' access ports, optional per network (built, #34).

### Change over time (issue #20)

- A record of what changed at each scan (built, #36).
- A Changes page and device history (built, #38).
- Ageing out devices that are gone (built, #40).
- Webhook notifications (built, #42).

### Ready for a first release (issue #21)

- API tokens for scripts (built, #44).
- Encryption key rotation (built, #46).
- A built-in backup check (built, #48).
- Metrics (built, #50).
- An upgrade test (built, #52).
- A release workflow that publishes a signed image (built, #56).

The first release is `1.0.5`.

## Hyperscaler collectors

NerdPoll reads network resources from cloud provider APIs the same way it reads devices: into the inventory, and from there to every consumer. The plan is built:

- AWS (issues #10 and #11), Azure (#12), and GCP (#13).
- Links between cloud and terrestrial networks (#14). See [Hybrid links](cloud.md#hybrid-links).
- Combined NerdGram diagrams of several networks (#54). See [Combined diagrams](nerdgram.md#combined-diagrams).

What the collectors were planned to do:

- **Sources**: AWS, Azure, and GCP first; others after.
- **What they read**: virtual networks (VPCs and VNets) and their subnets, route tables, gateways (internet, NAT, VPN, transit), and peerings. Also load balancers, firewalls and security groups, and the interfaces of instances. Read only, like device discovery.
- **Credentials**: cloud keys and service-account files are stored like device credentials: encrypted, never returned, and only ever sent to the provider they belong to. The docs list the narrowest read-only role each provider offers.
- **Diagrams**: cloud networks become NerdGram diagrams, alongside the terrestrial ones, or joined to them where a VPN or direct connection links them.

Two decisions shaped the work:

- **Issue #6:** the collectors waited until every row of the [acceptance checklist](acceptance.md) was a browser test in CI. The maintainer then lifted the hold. See [Functional gates](developing.md#functional-gates).
- **Issue #9:** each collector uses its provider's SDK, behind a read-only seam so tests use a fake account.

## NerdPoll on its own and with other tools

NerdGram is the first app that reads NerdPoll's inventory, and it stays first. But NerdPoll should be useful without it, and its data should reach the other tools a network team already runs.

Without NerdGram, NerdPoll has:

- the inventory, device pages, change history, and CSV export
- the [HTTP API](api.md) with [API tokens](api.md#api-tokens), and a [topology export](integrations.md#read-the-topology) of whole networks
- [HTTP feeds](integrations.md#push-the-topology-after-each-scan) that post the topology to any app after each scan
- [Prometheus targets](integrations.md#prometheus) for snmp_exporter, a [NetBox output](integrations.md#netbox), and an [Ansible inventory](integrations.md#ansible)
- a [map](features.md#map), [webhooks](webhooks.md) for changes, and [metrics](monitoring.md)

Discovery and output are separate in NerdPoll, so none of the steps below changed how devices are found. Each was its own issue and pull request, with its own acceptance rows and tests:

1. **Topology export** (built, #72): `GET /api/networks/:id/topology`, and several networks in one document with the hybrid links between them. The format is NerdPoll's own, versioned and documented. See [Using NerdPoll with other tools](integrations.md).
2. **HTTP feed** (built, #73): after each scan, NerdPoll posts the topology to any address an administrator sets up. Deliveries are signed and retried like webhooks, and the address and secret are stored encrypted. See [Push the topology after each scan](integrations.md#push-the-topology-after-each-scan).
3. **Settings & outputs** (built, #74): the menu, the settings page, and the dashboard's **Outputs** card are named for every output, with NerdGram first. A network's **Leave stale devices out of outputs** applies to HTTP feeds too. See [Settings and outputs](features.md#settings-and-outputs).
4. **Ready-made outputs** (built, #75), each its own pull request:
   - Prometheus HTTP service discovery (built), so `snmp_exporter` polls what NerdPoll found. See [Prometheus](integrations.md#prometheus).
   - NetBox (built): devices, interfaces, addresses, cables, and VLANs. NerdPoll changes only the objects it created, and nothing is deleted unless you ask. See [NetBox](integrations.md#netbox).
   - Ansible dynamic inventory (built): every device as a host, grouped by network, site, role, vendor, and platform. See [Ansible](integrations.md#ansible).
5. **Map** (built, #76): a view-only drawing in NerdPoll itself, of one network or of all of them with the hybrid links between them. See [Map](features.md#map).
   - Devices sit in layers by role, and inferred links are dashed.
   - A click opens a device, and the drawing downloads as SVG.
   - **Tables** gives the same as text.
   - Editing diagrams stays NerdGram's job.

Every output sends data only where an administrator set it up, and needs no new package. Other NetworkNerd1337 apps can follow, each set up like a NerdGram connection.

## The crypto inventory

Plan [#87](https://github.com/NetworkNerd1337/nerdpoll1337/issues/87): find the cryptography a network uses, so a team can retire what is weak and plan the move to post-quantum key exchange.

Crypto scans are separate from discovery:

- An administrator allows them per network, confirming they are authorized to.
- They are visible on the network by design, never evasive.
- They read only, store no secret, and need no new package.

In order, each its own issue and pull request:

1. **Crypto scans and the TLS inventory** (built, #88): 60 TCP ports per address (61 since #90), at a fixed rate an administrator sets. It added the **Crypto inventory** page, a device's **Cryptography** card, and the API. See [Crypto inventory](crypto.md).
2. **SSH algorithms and known crypto** (built, #89): each SSH server's algorithms and host keys, and the crypto NerdPoll already knows from discovery.
3. **STARTTLS** (built, #90): TLS after STARTTLS on SMTP, IMAP, POP3, FTP, XMPP, LDAP, and PostgreSQL, and Remote Desktop's TLS. It also shows which of those services are left in plain text.
4. **Findings and exports** (built, #91): graded findings, post-quantum readiness, a CycloneDX 1.6 CBOM, and CSV exports. A hand-written ClientHello finds SSL 3.0 and legacy suites, and a webhook and metrics cover expiring certificates.
5. **Port tiers and schedules** (built, #92): the default, extended, and custom port lists and all ports, with an estimate before a wide scan is saved or started. Crypto scans have schedules apart from discovery, and list what changed since the scan before. See [Choose the ports](crypto.md#choose-the-ports).
6. **IKEv2 and DTLS** (built, #93): only on networks that ask for UDP, with findings, the CBOM, and the CSV. See [UDP: IKE, DTLS, and QUIC](crypto.md#udp-ike-dtls-and-quic).
   - **IKE:** what each VPN gateway takes in IKEv2 and IKEv1, never past the first message. That is every transform, the weak ones, and ML-KEM as an additional key exchange (RFC 9370).
   - **DTLS:** 1.0 to 1.3 on VPN, Remote Desktop, and CoAP ports.

The plan is built.

## NerdGram depth, deeper discovery, and joined-up features

Plan [#125](https://github.com/NetworkNerd1337/nerdpoll1337/issues/125): use more of what NerdGram knows, read more from each device, and join up the parts of NerdPoll. In order, each its own issue and pull request:

1. **NerdGram baselines and diffs** (built, #126): a baseline in NerdGram's history after each sync that changes a diagram, and NerdGram's diff on a scan's page.
2. **NerdPoll facts as tags** (built, #127): `nerdpoll:` tags on each device NerdGram draws.
3. **NerdGram's checks and pictures** (built, #128): what NerdGram's checks find after each sync, and each diagram as NerdGram draws it.
4. **Cable maps against neighbors** (built, #129).
5. **IP and VLAN plans against what is in use** (built, #130).
6. **NerdGram facts on device pages** (built, #131): rack, impact, cable map, and documents.
7. **Hardware inventory** (built, #132): the whole ENTITY-MIB tree, with serial numbers.
8. **Import networks** (built, #133): from a CSV file or from NetBox.
9. **Configuration backups** (built, #134): over SSH, encrypted, masked, with diffs.
10. **Single sign-on** (built, #135): OpenID Connect, roles from groups.
11. **VPNs from both ends** (built, #136): each cloud tunnel checked against the gateway at its other end.
12. **Changes and findings on the Map** (built, #137).
13. **Links back to NerdGram** (built, #138): in webhooks, feeds, and the topology document. See [Links back to NerdGram](nerdgram.md#links-back-to-nerdgram).
14. **An MCP server** (built, #139): tools for an assistant such as Claude. See [MCP server](mcp.md).

The plan is built.

## gNMI polling

Plan [#146](https://github.com/NetworkNerd1337/nerdpoll1337/issues/146): read devices over gNMI as well as SNMP, with OpenConfig models.

- It uses Capabilities and Get only, never Set.
- It runs over TLS with the certificate checked, and its credential is kept encrypted like the others.
- Each network chooses whether gNMI is off, a fallback, or preferred.

In order, each its own issue and pull request:

1. **The transport and the credential** (built, #155): a gNMI client that holds only `Capabilities` and `Get`, and the `gnmi` credential with **Test**.
2. **The OpenConfig collector** (built, #156): the system, interfaces, LLDP, network instances (VRFs, VLANs, BGP, OSPF), and hardware, read into the same inventory as SNMP. It added the per-network **Use gNMI** setting. See [gNMI polling](discovery.md#gnmi-polling).
3. **The lab and the docs** (built, #157): lab switches that answer only gNMI, and both gNMI and SNMP, with their browser tests. The docs say what to turn on on each platform. See [Turn on gNMI](discovery.md#turn-on-gnmi).

The plan is built.

## Distributed nodes

Plan [#161](https://github.com/NetworkNerd1337/nerdpoll1337/issues/161): several NerdPolls working as one, for networks too large or too spread out for a single poller. A master holds the inventory, an optional second master stands by, and slaves poll for them, over IP on any subnet.

In order, each its own issue and pull request:

1. **Nodes, roles, and joining** (built, #162): the **Cluster** page, join tokens, and mutual TLS between nodes. See [Distributed nodes](distributed.md).
2. **Discovery scans shared among nodes** (built, #163): each network says which nodes poll it. See [Choose which nodes poll a network](distributed.md#choose-which-nodes-poll-a-network).
3. **Crypto scans and credential tests from a node** (built, #164): the nodes that poll a network run its crypto scans, within the same total rate. **Test** runs from the node you choose.
4. **An HA master** (built, #165): it holds a live copy and takes over when the master is lost, by itself or by hand. See [Add an HA master](distributed.md#add-an-ha-master).
5. **Operations** (built, #166): webhooks when a node goes offline or the master changes, metrics for the nodes and the copy, and a health check for a load balancer. The docs cover backups, key rotation, and upgrades of a cluster. See [Run a cluster](distributed.md#run-a-cluster).

The plan is built.

## Polling agent for network devices

Plan [#204](https://github.com/NetworkNerd1337/nerdpoll1337/issues/204): a small slave that runs inside a network device, for a site with no server. In order:

1. **The agent, its file, and the image** (built, #205): the part of NerdPoll that polls, in a Docker archive that NerdPoll makes itself.
2. **Download and commands** (built, #206): the file on **Cluster**, and the commands to install it by hand.
3. **Installation over SSH** (built, #207): NerdPoll checks a Cisco Catalyst 9000, shows every command, then installs, updates, and removes the agent.
4. **The interface and guide** (built, #208). See [Polling agent](agent.md).

What may follow is under [Future ideas](#future-ideas-not-committed).

## The CBOM

This plan came from a walk through the CBOM as a user, against what NIST, CNSA 2.0, and OMB M-26-15 ask of a cryptographic inventory. In order:

1. **An accurate CycloneDX file** (built, #181 to #184): CycloneDX 1.7, each TLS version's own key exchange, the devices, the findings, and what was scanned. See [CBOM](crypto.md#cbom).
2. **The CBOM page** (built, #185 to #187): assets and what depends on them, policies, and the migration plan. See [CBOM](cbom.md).
3. **History and other tools' CBOMs** (built, #188, #189, #192): snapshots, what changed between two of them, a trend, and an alert when something newly breaks a policy. CBOMs made from source code can be imported. See [History](cbom.md#history) and [CBOMs from other tools](cbom.md#cboms-from-other-tools).

The plan is built.

## AI identification

Scans find hosts that NerdPoll does not poll, and nothing could name them. This plan (built, #199) lets an AI model suggest what they are. In order:

1. **Providers** (#200): Ollama, other local servers, Anthropic, OpenAI, and xAI, with a test. Off by default.
2. **Suggestions** (#201): the clues NerdPoll already holds, one question for each host, and a person who accepts the answer.
3. **The interface, MCP tools, and guide** (#202). See [AI identification](ai.md).
4. **Hosts that discovery finds, and names in more places** (#238): neighbors, hosts on switch ports, and addresses that answer TCP. Accepted names on the Map, on device pages, and in NerdGram.

A model never says what cryptography a host uses. That comes from the scan alone.

## HTTPS in NerdPoll

NerdPoll needed a reverse proxy for HTTPS. This plan (built, #218) puts it in NerdPoll itself, for the web interface, the API, and MCP together. In order:

1. **Certificates, keys, and the trust store** (#219): the files macOS, Windows, and Linux make, with keys of every common kind and size.
2. **Serving HTTPS** (#220): on the same port, at once, and with no way around it over plain HTTP.
3. **The interface** (#221): the **HTTPS** card, and a guide with the commands for each system.
4. **Operation and the docs** (#222): expiry warnings, metrics, the health check, and an MCP tool. See [HTTPS](https.md).

5. **Generated certificates** (#223): one button makes the certificate, and NerdPoll can renew it by itself.
6. **A warning on the dashboard** (#224) from 60 days before the expiry.
7. **A signing request for a CA** (#278): NerdPoll makes the key and the request, and takes the certificate that comes back. See [Get a certificate from a CA](https.md#get-a-certificate-from-a-ca).

It stays optional. Without a certificate, NerdPoll works over plain HTTP as before.

## More depth over SNMP

What devices say over SNMP that NerdPoll did not read yet (built):

1. **Platforms** (#294): Cisco Firepower Threat Defense, SAN-OS, and ISE by name.
2. **Access points** (#295) behind Cisco and Aruba wireless controllers.
3. **Redundancy** (#296): HSRP, VRRP, and firewall pairs, with who is active.
4. **Routing** (#297): EIGRP and IS-IS neighbors, and the VRFs older Cisco devices and BGP sessions are in.

## New ways to discover

More from the ways NerdPoll reads devices now, then sources it does not use yet (#310, built). The steps come in this order:

1. **More over SNMP** (built): IPv6 neighbors (#299), spanning tree (#300), and vPC pairs (#301).
2. **More over SSH and gNMI** (built): Arista MLAG pairs (#301), endpoints and access points over SSH (#302), VLANs and VRFs on Fortinet and MikroTik, and more from Comware (#303), and endpoints, IS-IS, and VRRP over gNMI (#304).
3. **Network controllers** (built): [UniFi and Meraki](controllers.md) (#305, #306).
4. **More controllers** (built): [Juniper Mist, Aruba Central, and Cisco Catalyst Center](controllers.md) (#307).
5. **Virtualization hosts** (built): [VMware vCenter and Proxmox VE](virtualization.md) (#308).
6. **A scan when a device says so** (built): an SNMP trap or a syslog message starts a [scan of that device alone](discovery.md#device-messages) (#309). NerdPoll keeps no messages and raises no alerts from them.

Left out on purpose: NETCONF and RESTCONF, live gNMI streams, ping sweeps, mDNS, and signing in to Windows hosts.

## The larger gaps

What the guides said NerdPoll could not see yet (#337, built):

1. **QUIC** (built, #332): crypto scans read HTTP/3, SMB over QUIC, and DNS over QUIC. See [QUIC](crypto.md#quic-on-udp-443-and-853).
2. **SSH host keys behind post-quantum key exchange** (built, #333): a server that takes no classical key exchange shows its keys too.
3. **IPsec tunnels between devices** (built, #334): what routers and firewalls say of their own tunnels, joined at both ends. See [IPsec tunnels](discovery.md#ipsec-tunnels).
4. **OSPF inside a VRF** (built, #335): on Cisco, through SNMPv3 contexts. See [OSPF inside a VRF](discovery.md#ospf-inside-a-vrf).
5. **What three platforms left out over SSH** (built, #336): OSPF on PAN-OS, LLDP on FortiOS, and BGP on RouterOS 6.

Left out on purpose: every cipher suite a MySQL server takes, because MySQL blocks a host after many connections without a login, and a VPN gateway's authentication, because NerdPoll never goes past the first message of IKE.

## Future ideas (not committed)

Ideas that may or may not be built, in no order:

- Sign-in through LDAP. Single sign-on with OpenID Connect is built.
- The polling agent for ARM, and installing it on other vendors' devices. It runs on x86-64, and NerdPoll installs it on Cisco Catalyst.
- Scan results by email when a device goes unreachable. [Webhooks](webhooks.md) are built.

## What NerdPoll will not do

- **Change devices or cloud resources.** NerdPoll reads. It never sets an SNMP value, runs a configuration command, or writes to a cloud API.
- **Send data you did not ask it to.** No telemetry, no update check, no third-party services. Data goes only to consumers, and the AI provider if any, that an administrator configured.
- **Replace a monitoring system.** NerdPoll polls to discover and inventory, not to collect performance counters or raise alerts on thresholds.

## Suggest something

Open an issue or a discussion in the repository. Say what you want to do and why. Leave out real addresses, host names, and credentials.

## See also

- [Releases](releases.md)
- [FAQ](faq.md)
- [Developing](developing.md)
