# Roadmap

What is built, what comes next, and what NerdPoll will not do. This is a plan, not a commitment: scope and order can change.

[Back to the documentation index](README.md)

## Contents

- [Where we are](#where-we-are)
- [Next: the plans after the cloud collectors](#next-the-plans-after-the-cloud-collectors)
- [Next: hyperscaler collectors](#next-hyperscaler-collectors)
- [Next: NerdPoll on its own and with other tools](#next-nerdpoll-on-its-own-and-with-other-tools)
- [Next: the crypto inventory](#next-the-crypto-inventory)
- [Next: NerdGram depth, deeper discovery, and joined-up features](#next-nerdgram-depth-deeper-discovery-and-joined-up-features)
- [Next: gNMI polling](#next-gnmi-polling)
- [Future ideas (not committed)](#future-ideas-not-committed)
- [What NerdPoll will not do](#what-nerdpoll-will-not-do)
- [Suggest something](#suggest-something)
- [See also](#see-also)

## Where we are

NerdPoll's first release is `1.0.5`. See [Releases](releases.md).

Built and documented:

- Terrestrial discovery: SNMP v2c and v3, [gNMI with OpenConfig](discovery.md#gnmi-polling) beside SNMP or instead of it, devices that answer only SSH (Cisco, Arista, Juniper, Huawei, H3C), CDP and LLDP over SNMP or SSH, OSPF and BGP neighbors (OSPFv3 and IPv6 BGP included), IPv6, neighbor crawling with ARP and DNS lookups for neighbors without an address, inferred routed and subnet links, port-channels drawn as one link, VRFs on interfaces and routing peers, VLANs on switches and switch ports, optional endpoints (the hosts on access ports, with their MAC and IP addresses), scans on demand or on a schedule, and a change history of what each scan found had changed, on a Changes page, each device's History, and each scan. See [Discovering networks](discovery.md).
- The inventory of devices, interfaces, addresses, and neighbors, with search, filters, and CSV export, and each device's hardware: chassis, modules, power supplies, fans, and optics, with serial numbers.
- Networks imported from a CSV file, or from NetBox's sites and prefixes, with a preview first. See [Import networks](features.md#import-networks).
- Configuration backups over SSH, encrypted, shown with their secrets masked, with a side-by-side diff of any two and each change in the device's history. See [Configuration backups](discovery.md#configuration-backups).
- Vendor and platform identification, built-in standard MIBs, and custom MIB import.
- Users with administrator and viewer roles, a built-in admin, optional two-factor sign-in, single sign-on with OpenID Connect (roles from the identity provider's groups), and an audit log. See [Users](users.md).
- API tokens for scripts, each with a viewer, scan, or administrator role, shown once and stored as a hash. See [API tokens](api.md#api-tokens).
- Encrypted credential storage. See [Security](security.md).
- The first consumer, NerdGram1337. See [Sending diagrams to NerdGram](nerdgram.md).
- Webhook notifications to Slack, Microsoft Teams, or your own systems when devices, links, scans, syncs, or cloud reads change or fail, signed and retried. See [Webhooks](webhooks.md).
- AWS accounts: VPCs, subnets, route tables, gateways, transit gateways, VPN tunnels, peering, Direct Connect, load balancers, firewalls, and EC2 instances, read with the AWS SDK and a read-only IAM policy. See [Reading cloud accounts](cloud.md).
- Azure subscriptions: VNets, subnets, route tables, VPN and ExpressRoute gateways and connections, ExpressRoute circuits, peering, Virtual WAN hubs, firewalls, load balancers, application gateways, Bastion, NAT gateways, private endpoints, and virtual machines, read with Azure Resource Graph and the Reader role.
- GCP projects: VPC networks, subnets, peering, Cloud Routers and their BGP sessions, HA and Classic VPN, VLAN attachments, forwarding rules, and VM instances, read with the Compute Engine API and a read-only custom role.
- A crypto inventory of the TLS each address offers: versions, cipher suites, key exchange groups with post-quantum ones marked, ALPN, and certificate chains, from crypto scans an administrator allows per network. See [Crypto inventory](crypto.md).
- SSH in the crypto inventory: each SSH server's key exchange (post-quantum marked), host key, cipher, and MAC algorithms, the legacy ones among them, and its host keys checked against the key discovery pinned; and the crypto discovery already knows: SNMP protection, pinned SSH keys, and cloud VPN IKE versions. See [SSH](crypto.md#ssh).
- Crypto scans of the ports you choose (the default list, an extended list, your own ports and ranges, or all of them, with an estimate first) and on a schedule of their own, each listing what changed since the one before.
- STARTTLS, graded findings with post-quantum readiness, a CycloneDX CBOM, CSV exports, and certificate expiry alerts and metrics. See [Findings and post-quantum readiness](crypto.md#findings-and-post-quantum-readiness).
- An MCP server, so an assistant such as Claude can answer questions from the inventory with thirteen read-only tools, and links back to NerdGram's diagrams in webhooks, feeds, and the topology document. See [Ask an assistant over MCP](integrations.md#ask-an-assistant-over-mcp).
- IKE and DTLS over UDP, on networks that ask for it: what each VPN gateway takes in IKEv2 and IKEv1, ML-KEM included, never past the first message, and DTLS on VPN, Remote Desktop, and CoAP ports. See [UDP: IKE and DTLS](crypto.md#udp-ike-and-dtls).

## Next: the plans after the cloud collectors

Three plans follow the cloud collectors, in this order. Each step is its own issue and pull request, with its own acceptance rows and tests.

1. **Discovery depth** (issue #19): port-channels drawn as one link (built, #22), VRFs (built, #24), VLANs (built, #26), IPv6 BGP and OSPF peers (built, #28), more platforms over SSH (FortiOS, PAN-OS, MikroTik RouterOS, and OSPF and BGP on Huawei and H3C; built, #30), telling a device that is down from one that refuses SNMP and SSH (built, #32), and, optional per network, the hosts on switches' access ports (built, #34).
2. **Change over time** (issue #20): a record of what changed at each scan (built, #36), a Changes page and device history (built, #38), ageing out devices that are gone (built, #40), and webhook notifications (built, #42).
3. **Ready for a first release** (issue #21): API tokens for scripts (built, #44), encryption key rotation (built, #46), a built-in backup check (built, #48), metrics (built, #50), an upgrade test (built, #52), and a release workflow that publishes a signed image (built, #56). Done: the first release is `1.0.5`.

## Next: hyperscaler collectors

What is built is now shown to work automatically, including in the browser: every row of the [acceptance checklist](acceptance.md) is a browser test in CI. The maintainer has lifted the hold on the collectors (issue #6), so they can be built, each with its own acceptance rows and tests; see [Functional gates](developing.md#functional-gates).

Read network resources from cloud provider APIs, the same way devices are read today: into the inventory, and from there to every consumer. AWS (issues #10 and #11), Azure (#12), GCP (#13), links between cloud and terrestrial networks (#14), and combined NerdGram diagrams of several networks (#54) are built; see [Hybrid links](cloud.md#hybrid-links) and [Combined diagrams](nerdgram.md#combined-diagrams).

- **Sources**: AWS, Azure, and GCP first; others after.
- **What they read**: virtual networks (VPCs and VNets) and their subnets, route tables, gateways (internet, NAT, VPN, transit), peerings, load balancers, firewalls and security groups, and the interfaces of instances. Read only, like device discovery.
- **Credentials**: cloud keys and service-account files are stored like device credentials, encrypted, never returned, and only ever sent to the provider they belong to. NerdPoll will ask for the narrowest read-only role each provider offers, and the docs will list it.
- **Diagrams**: cloud networks become NerdGram diagrams, alongside or joined to the terrestrial ones where a VPN or direct connection links them.

Decided in issue #9: each collector uses its provider's SDK, behind a read-only seam so tests use a fake account.

## Next: NerdPoll on its own and with other tools

NerdGram is the first app that reads NerdPoll's inventory, and it stays first. But NerdPoll should be useful without it, and its data should reach the other tools a network team already runs.

Today, without NerdGram, NerdPoll has the inventory, device pages, change history, the [HTTP API](api.md) with [API tokens](api.md#api-tokens), a [topology export](integrations.md#read-the-topology) of whole networks, [HTTP feeds](integrations.md#push-the-topology-after-each-scan) that post it to any app after each scan, [Prometheus targets](integrations.md#prometheus) for snmp_exporter, a [NetBox output](integrations.md#netbox), an [Ansible inventory](integrations.md#ansible), a [map](features.md#map), CSV export, [webhooks](webhooks.md) for changes, and [metrics](monitoring.md). What it lacked, before this plan:

- a way to read a whole network's topology in one call (now built);
- a way to push the network itself, not only change events, to an app other than NerdGram (now built);
- outputs for common tools (Prometheus, NetBox, and Ansible built);
- a drawing of the network without NerdGram (now built).

Discovery and output are separate in NerdPoll, so none of the steps below changes how devices are found. In order, each its own issue and pull request with its own acceptance rows and tests:

1. **Topology export** (built, #72): `GET /api/networks/:id/topology`, and several networks in one document with the hybrid links between them. The format is NerdPoll's own, versioned and documented. See [Using NerdPoll with other tools](integrations.md).
2. **HTTP feed** (built, #73): after each scan, NerdPoll posts the topology to any address an administrator sets up. Deliveries are signed and retried like webhooks, and the address and secret are stored encrypted. See [Push the topology after each scan](integrations.md#push-the-topology-after-each-scan).
3. **Settings & outputs** (built, #74): the menu, the settings page, the dashboard's **Outputs** card, and the stale-device option are named for every output, not only NerdGram, and a network's **Leave stale devices out of outputs** applies to HTTP feeds too. NerdGram stays first on the page. See [Settings and outputs](features.md#settings-and-outputs).
4. **Ready-made outputs** (built, #75), each its own pull request:
   - Prometheus HTTP service discovery (built), so `snmp_exporter` polls what NerdPoll found. See [Prometheus](integrations.md#prometheus);
   - NetBox (built): devices, interfaces, addresses, cables, and VLANs. NerdPoll changes only the objects it created, and nothing is deleted unless you ask. See [NetBox](integrations.md#netbox);
   - Ansible dynamic inventory (built): every device as a host, grouped by network, site, role, vendor, and platform. See [Ansible](integrations.md#ansible).
5. **Map** (built, #76): a view-only drawing of one network, or all of them with the hybrid links between them, in NerdPoll itself. Devices sit in layers by role, inferred links are dashed, a click opens a device, the drawing downloads as SVG, and **Tables** gives the same as text. Editing diagrams stays NerdGram's job. See [Map](features.md#map).

Every output sends data only where an administrator set it up, and needs no new package. Other NetworkNerd1337 apps can follow, each set up like a NerdGram connection.

## Next: the crypto inventory

Plan [#87](https://github.com/NetworkNerd1337/nerdpoll1337/issues/87): find the cryptography a network uses, so a team can retire what is weak and plan the move to post-quantum key exchange. Crypto scans are separate from discovery: an administrator allows them per network, confirming they are authorized to, and they are visible on the network by design, never evasive. They read only, store no secret, and need no new package. In order, each its own issue and pull request:

1. **Crypto scans and the TLS inventory** (built, #88): 60 TCP ports per address (61 since #90), every TLS version, suite, key exchange group (post-quantum included), ALPN, and certificate chain, at a fixed rate an administrator sets, with the **Crypto inventory** page, a device's **Cryptography** card, and the API. See [Crypto inventory](crypto.md).
2. **SSH algorithms and known crypto** (built, #89): each SSH server's key exchange, host key, cipher, and MAC algorithms, and its host keys, and the crypto NerdPoll already knows from discovery.
3. **STARTTLS** (built, #90): TLS after STARTTLS on SMTP, IMAP, POP3, FTP, XMPP, LDAP, and PostgreSQL, and Remote Desktop's TLS, and which of those services are left in plain text.
4. **Findings and exports** (built, #91): graded findings and post-quantum readiness, a hand-written ClientHello for SSL 3.0 and legacy suites, a CycloneDX 1.6 CBOM, CSV exports, a webhook for expiring certificates, and crypto metrics.
5. **Port tiers and schedules** (built, #92): the default, extended, and custom port lists and all ports, an estimate before a wide scan is saved or started, scheduled crypto scans apart from discovery, and what changed since the scan before. See [Choose the ports](crypto.md#choose-the-ports).
6. **IKEv2 and DTLS** (built, #93): on networks that ask for UDP, what each VPN gateway takes in IKEv2 and IKEv1 (every transform, the weak ones, and ML-KEM as an additional key exchange, RFC 9370), never past the first message, and DTLS 1.0 to 1.3 on VPN, Remote Desktop, and CoAP ports, with findings, the CBOM, and the CSV. See [UDP: IKE and DTLS](crypto.md#udp-ike-and-dtls).

The plan is built.

## Next: NerdGram depth, deeper discovery, and joined-up features

Plan [#125](https://github.com/NetworkNerd1337/nerdpoll1337/issues/125): more of what NerdGram knows, used by NerdPoll, more read from each device, and the parts of NerdPoll joined up. In order, each its own issue and pull request:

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
14. **An MCP server** (built, #139): read-only tools for an assistant such as Claude. See [Ask an assistant over MCP](integrations.md#ask-an-assistant-over-mcp).

The plan is built.

## Next: gNMI polling

Plan [#146](https://github.com/NetworkNerd1337/nerdpoll1337/issues/146): read devices over gNMI as well as SNMP, with OpenConfig models: Capabilities and Get only, never Set, over TLS with the certificate checked, with a credential kept encrypted like the others and a per-network choice of whether gNMI is off, a fallback, or preferred. In order, each its own issue and pull request:

1. **The transport and the credential** (built, #155): a gNMI client that holds only `Capabilities` and `Get`, TLS with the device's certificate checked, and the `gnmi` credential with **Test**.
2. **The OpenConfig collector** (built, #156): the system, interfaces, LLDP, network instances (VRFs, VLANs, BGP, OSPF), and hardware, read into the same inventory as SNMP, and the per-network **Use gNMI** setting. See [gNMI polling](discovery.md#gnmi-polling).
3. **The lab and the docs** (built, #157): lab switches that answer only gNMI and both gNMI and SNMP, their browser tests, and what to turn on on each platform. See [Turn on gNMI](discovery.md#turn-on-gnmi).

The plan is built.

## Distributed nodes

Plan [#161](https://github.com/NetworkNerd1337/nerdpoll1337/issues/161): several NerdPolls working as one, for networks too large or too spread out for a single poller. A master holds the inventory, an optional second master stands by, and slaves poll for them, over IP on any subnet. In order, each its own issue and pull request:

1. **Nodes, roles, and joining** (built, #162): the **Cluster** page, join tokens, and mutual TLS between nodes. See [Distributed nodes](distributed.md).
2. **Discovery scans shared among nodes** (built, #163): each network says which nodes poll it. See [Choose which nodes poll a network](distributed.md#choose-which-nodes-poll-a-network).
3. **Crypto scans and credential tests from a node** (built, #164): the nodes that poll a network run its crypto scans, within the same total rate, and **Test** runs from the node you choose.
4. **An HA master** (built, #165): it holds a live copy and takes over when the master is lost, by itself or by hand. See [Add an HA master](distributed.md#add-an-ha-master).
5. **Operations** (built, #166): webhooks when a node goes offline or the master changes, metrics for the nodes and the copy, a health check for a load balancer, and backups, key rotation, and upgrades of a cluster. See [Run a cluster](distributed.md#run-a-cluster).

The plan is built.

## The CBOM

From a walk through the CBOM as a user, against what NIST, CNSA 2.0, and OMB M-26-15 ask of a cryptographic inventory. In order:

1. **An accurate CycloneDX file** (built, #181 to #184): CycloneDX 1.7, each TLS version's own key exchange, the devices, the findings, and what was scanned. See [CBOM](crypto.md#cbom).
2. **The CBOM page** (built, #185 to #187): assets and what depends on them, policies, and the migration plan. See [CBOM](cbom.md).
3. **History and other tools' CBOMs** (built, #188, #189, #192): snapshots, what changed between two of them, a trend, an alert when something newly breaks a policy, and import of CBOMs made from source code. See [History](cbom.md#history) and [CBOMs from other tools](cbom.md#cboms-from-other-tools).

## Future ideas (not committed)

Ideas that may or may not be built, in no order:

- An in-app documentation viewer, as in NerdGram.
- Sign-in through LDAP (single sign-on with OpenID Connect is built).
- Scan results by email when a device goes unreachable (webhooks are planned in issue #20).
- Per-network choice of which NerdGram connections receive it.

## What NerdPoll will not do

- **Change devices or cloud resources.** NerdPoll reads. It never sets an SNMP value, runs a configuration command, or writes to a cloud API.
- **Send data you did not ask it to.** No telemetry, no update check, no third-party services. Data goes only to consumers an administrator configured.
- **Replace a monitoring system.** NerdPoll polls to discover and inventory, not to collect performance counters or raise alerts on thresholds.

## Suggest something

Open an issue or a discussion in the repository. Say what you want to do and why; leave out real addresses, host names, and credentials.

## See also

- [Releases](releases.md)
- [FAQ](faq.md)
- [Developing](developing.md)
