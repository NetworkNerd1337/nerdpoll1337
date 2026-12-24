# NerdPoll1337

NerdPoll1337 is a polling engine for network discovery. It finds devices on your networks with SNMP and SSH, keeps an inventory of what it finds, and sends that data to other apps in the NetworkNerd1337 ecosystem, so their views stay current without hand entry.

The first consumer is [NerdGram1337](https://github.com/NetworkNerd1337/NerdGram1337). NerdPoll feeds NerdGram's automation API, so network diagrams are created and kept up to date after every scan.

> **Status:** `1.0.5`, the first release. Terrestrial discovery (SNMP v2c and v3, SSH-only devices, CDP, LLDP, OSPF, and BGP neighbors, IPv6), AWS accounts, Azure subscriptions, GCP projects, links between cloud and terrestrial networks, change history and webhooks, the inventory, users with two-factor sign-in, API tokens, backups, metrics, and the NerdGram integration work. Each release has a tested upgrade path and a signed multi-architecture image on GHCR.

![The NerdPoll dashboard: device counts, then the discovered-devices table with search and filters.](docs/images/dashboard.png)

## What it does

- **Discovers devices** in the networks you define: CIDR blocks, ranges, single addresses, or host names, scanned on demand or on a schedule, optionally following CDP and LLDP neighbors.
- **Reads AWS accounts**: VPCs, subnets, route tables, internet, NAT, and transit gateways, VPN tunnels, peering, Direct Connect, load balancers, firewalls, and optionally EC2 instances, with read-only API calls. See [Reading cloud accounts](docs/cloud.md).
- **Reads Azure subscriptions**: VNets, subnets, route tables, VPN and ExpressRoute gateways, ExpressRoute circuits, peering, Virtual WAN hubs, firewalls, load balancers, private endpoints, and optionally virtual machines, through Azure Resource Graph with the Reader role.
- **Reads GCP projects**: VPC networks, subnets, peering, Cloud Routers and their BGP sessions, HA and Classic VPN, VLAN attachments, forwarding rules, and optionally VM instances, through the Compute Engine API with a read-only custom role.
- **Identifies vendors and platforms** from sysObjectID and sysDescr, with built-in standard MIBs and import for vendor MIBs.
- **Collects** interfaces, addresses, neighbors, model, and serial number into a searchable, paginated inventory with CSV export.
- **Draws diagrams in NerdGram**: each network becomes a NerdGram network diagram, refreshed after each scan.
- **Works without NerdGram**: scripts and other apps read a whole network's devices, interfaces, and links in one call with the [topology export](docs/integrations.md#read-the-topology), and the inventory and change history through the [HTTP API](docs/api.md), with an API token. An [HTTP feed](docs/integrations.md#push-the-topology-after-each-scan) pushes each network's topology to any app after every scan, signed like a webhook. [Webhooks](docs/webhooks.md) tell Slack, Microsoft Teams, or your own systems what changed. [Prometheus](docs/integrations.md#prometheus) reads the list of devices to poll with snmp_exporter. [NetBox](docs/integrations.md#netbox) is kept up to date with devices, interfaces, addresses, VLANs, and cables, and NerdPoll changes only what it created. [Ansible](docs/integrations.md#ansible) reads every device as a host, grouped by network, site, role, vendor, and platform. The [Map](docs/features.md#map) draws any network, or all of them together, in NerdPoll itself, and downloads it as SVG.
- **Takes a crypto inventory**: on networks an administrator allows, crypto scans read the TLS versions, cipher suites, key exchange groups (post-quantum ones marked), and certificate chains of each address, the algorithms and host keys of its SSH servers, which mail, file, and directory services switch to TLS, and, if you ask, what its VPN gateways take in IKE and what its DTLS services offer, graded as findings and exported as a CycloneDX CBOM, so you can retire weak cryptography and plan for post-quantum key exchange. They are visible by design, at a fixed rate. See [Crypto inventory](docs/crypto.md).
- **Plans the move to post-quantum cryptography**: the CBOM page shows every algorithm, key, and certificate and what stops if you turn it off, checks it against NIST's transition, CNSA 2.0, and your own policy, and says what each endpoint has to do, by when, and which upgrade moves the most. It keeps a history, tells you when a scan finds something weaker, and takes in the CBOMs of source code scanners. See [CBOM](docs/cbom.md).
- **Keeps credentials safe**: SNMP communities, SNMPv3 passphrases, SSH passwords and keys, AWS secret access keys, Azure client secrets, GCP service account keys, NerdGram and NetBox tokens, and webhook and feed secrets are encrypted at rest and never shown again. API tokens are kept only as a hash. The encryption key can be [rotated](docs/data-and-backups.md#rotate-the-key) without entering any of them again, and a [backup can be checked](docs/data-and-backups.md#verify-a-backup) before it is needed.
- **Controls access**: administrators and read-only viewers, a built-in admin that cannot be deleted, authenticator-app two-factor sign-in (required for the built-in admin, optional for others), and an audit log.
- **Can be monitored**: Prometheus metrics for scans, devices, NerdGram syncs, and cloud reads, read with a viewer API token. See [Monitoring](docs/monitoring.md).
- Light and dark themes, in the same style as NerdGram.

## Quick start

With Docker:

```bash
docker compose up -d --build
```

```bash
docker compose exec nerdpoll cat /data/initial-admin-password.txt
```

Compose builds the image from this checkout, which needs the `docker buildx` plugin. To run the newest published release, `ghcr.io/networknerd1337/nerdpoll1337:latest`, instead, see [The published image](docs/install.md#the-published-image).

Open http://127.0.0.1:8790 and sign in as `admin`. The first sign-in asks for a new password, then two-factor setup with an authenticator app on your phone. Then follow [Getting started](docs/getting-started.md). See [Install](docs/install.md) for Node.js and running it as a service.

## Documentation

- [Getting started](docs/getting-started.md): from a fresh install to a scanned network and a NerdGram diagram.
- [Install](docs/install.md), [Configuration](docs/configuration.md), [Data and backups](docs/data-and-backups.md), [Monitoring](docs/monitoring.md), and [Upgrading](docs/upgrading.md).
- [Features](docs/features.md), [Discovering networks](docs/discovery.md), [Sending diagrams to NerdGram](docs/nerdgram.md), [Using NerdPoll with other tools](docs/integrations.md), and [Users, roles, and sign-in](docs/users.md).
- [Troubleshooting](docs/troubleshooting.md) and the [FAQ](docs/faq.md).
- [Security](docs/security.md), the [HTTP API](docs/api.md), and [Developing](docs/developing.md).
- [Documentation index](docs/README.md) for every page.
- [Security policy](SECURITY.md) and [Changelog](CHANGELOG.md).

## License

[MIT](LICENSE)
