# NerdPoll1337

NerdPoll1337 discovers your network and keeps an inventory of it. It polls devices with SNMP, SSH, and gNMI, reads network controllers, virtualization hosts, and cloud networks through their APIs, and records what changed after each scan.

It then sends that data to your other tools. The first is [NerdGram1337](https://github.com/NetworkNerd1337/NerdGram1337), where NerdPoll draws your network diagrams and updates them after every scan. NerdPoll is also useful on its own, without NerdGram.

NerdPoll1337 is part of [Nerd Fabric](https://getnerdfabric.com). You can find more about it on the [NerdPoll1337 website](https://nerdpoll1337.com).

> **Status:** `v1.8.0` Spyglass is the newest release. Each release has a tested upgrade path and a signed multi-architecture image on GHCR. Work since then is in the [changelog](CHANGELOG.md).

![The NerdPoll dashboard: device counts, then the discovered-devices table with search and filters.](docs/images/dashboard.png)

## What it does

### Discover

- **Networks:** scans CIDR blocks, ranges, single addresses, or host names, on demand or on a schedule. It can follow CDP and LLDP neighbors to new devices. See [Discovering networks](docs/discovery.md).
- **Protocols:** SNMP v2c and v3, SSH for devices without SNMP, and gNMI with OpenConfig. IPv4 and IPv6.
- **Devices:** vendor, platform, model, serial number, interfaces, addresses, VLANs, VRFs, and OSPF and BGP peers. Standard MIBs are built in, and you can import vendor MIBs.
- **Controllers:** the gateways, switches, and access points that UniFi, Meraki, Juniper Mist, Aruba Central, or Cisco Catalyst Center manages, with one read-only sign-in. See [Reading network controllers](docs/controllers.md).
- **Virtualization:** the hosts of VMware vCenter and Proxmox VE with their virtual machines, and the switch ports the hosts are on. See [Reading virtualization hosts](docs/virtualization.md).
- **Clouds:** AWS accounts, Azure subscriptions, and GCP projects, with read-only access. NerdPoll links them to your on-premises devices. See [Reading cloud accounts](docs/cloud.md).
- **Several sites:** a master shares the scans among NerdPolls at other sites, and a second master can take over. See [Distributed nodes](docs/distributed.md).
- **On your switches:** a small polling agent runs inside a Cisco Catalyst 9000, for a site with no server. See [Polling agent](docs/agent.md).

### See

- **Inventory:** search, filter, and export every device, interface, and address.
- **Map:** draws one network or all of them, and downloads as SVG. See [Map](docs/features.md#map).
- **Changes:** what each scan found new, changed, or gone.

### Send

| To | What it gets |
| --- | --- |
| [NerdGram](docs/nerdgram.md) | A diagram of each network, updated after each scan |
| [Scripts and other apps](docs/integrations.md#read-the-topology) | A network's devices, interfaces, and links in one call, through the [HTTP API](docs/api.md) |
| [Any app over HTTP](docs/integrations.md#push-the-topology-after-each-scan) | Each network's topology after every scan, signed |
| [Slack, Teams, or your own systems](docs/webhooks.md) | Webhook events: what changed and what failed |
| [NetBox](docs/integrations.md#netbox) | Devices, interfaces, addresses, VLANs, and cables. NerdPoll changes only what it created |
| [Prometheus](docs/integrations.md#prometheus) | The devices to poll with snmp_exporter |
| [Ansible](docs/integrations.md#ansible) | An inventory grouped by network, site, role, vendor, and platform |
| [AI assistants](docs/mcp.md) | Tools over MCP to read the inventory and, when you allow it, run scans and make changes |

### Secure your cryptography

- **Crypto inventory:** finds the TLS, SSH, IKE, DTLS, and QUIC versions, algorithms, and certificates your network offers, and grades them. An administrator must allow it for each network. See [Crypto inventory](docs/crypto.md).
- **CBOM:** a cryptography bill of materials in CycloneDX. It shows what stops if you turn an algorithm off, checks NIST's transition and CNSA 2.0, and plans the move to post-quantum cryptography. See [CBOM](docs/cbom.md).
- **AI identification:** off by default. A model on your own computer (Ollama), or at Anthropic, OpenAI, or xAI, suggests what the hosts are that NerdPoll does not poll. You accept or reject each suggestion, and accepted names show on the Map and in NerdGram. Without it, you name the hosts yourself, or take their names from NerdGram's IP plans. See [AI identification](docs/ai.md).

### Run it safely

- **Credentials:** every stored secret is encrypted and never shown again. API tokens are kept only as a hash. You can [rotate the encryption key](docs/data-and-backups.md#rotate-the-key) without entering secrets again. See [Security](docs/security.md).
- **HTTPS:** optional. Generate a certificate with one button or upload your own, and the web interface, the API, and MCP take HTTPS only. A guide shows how to make one on macOS, Windows, and Linux. See [HTTPS](docs/https.md).
- **Access:** administrators, operators who manage MIB files, and read-only viewers, two-factor sign-in, and an audit log. See [Users, roles, and sign-in](docs/users.md).
- **Operations:** [Prometheus metrics](docs/monitoring.md), and backups you can [check before you need them](docs/data-and-backups.md#verify-a-backup).

## Support the project

NerdPoll1337 is free and source-available, built and maintained by NetworkNerd1337. If it's useful to you, a donation on [Ko-fi](https://ko-fi.com/networknerd1337) helps support continued development. A star on this repository helps too, and so does reporting anything that breaks.

## Questions and ideas

Ask questions and share ideas in [Discussions](https://github.com/NetworkNerd1337/nerdpoll1337/discussions). Report a bug or request a feature using the forms on the [issue page](https://github.com/NetworkNerd1337/nerdpoll1337/issues/new/choose). Report vulnerabilities in private, as described in the [security policy](SECURITY.md).

## Quick start

With Docker, from a folder with this repository's [compose.yaml](compose.yaml):

```bash
docker compose pull
```

```bash
docker compose up -d
```

```bash
docker compose exec nerdpoll cat /data/initial-admin-password.txt
```

The last command prints the first password. Then:

1. Open http://127.0.0.1:8790 and sign in as `admin`.
2. Choose a new password.
3. Set up two-factor sign-in with an authenticator app on your phone.
4. Follow [Getting started](docs/getting-started.md) to scan your first network.

This runs the newest release, `ghcr.io/networknerd1337/nerdpoll1337:latest`. To build the image from a checkout instead, see [Build the image from a checkout](docs/install.md#build-the-image-from-a-checkout). To run it with Node.js or as a service, see [Install](docs/install.md).

## Documentation

| To | Read |
| --- | --- |
| Start | [Getting started](docs/getting-started.md), [Install](docs/install.md), [FAQ](docs/faq.md) |
| Use it | [Features](docs/features.md), [Discovering networks](docs/discovery.md), [Reading network controllers](docs/controllers.md), [Reading virtualization hosts](docs/virtualization.md), [Reading cloud accounts](docs/cloud.md), [Crypto inventory](docs/crypto.md), [CBOM](docs/cbom.md), [AI identification](docs/ai.md) |
| Connect it | [NerdGram](docs/nerdgram.md), [Other tools](docs/integrations.md), [Webhooks](docs/webhooks.md), [HTTP API](docs/api.md) |
| Run it | [HTTPS](docs/https.md), [Configuration](docs/configuration.md), [Users and sign-in](docs/users.md), [Data and backups](docs/data-and-backups.md), [Distributed nodes](docs/distributed.md), [Polling agent](docs/agent.md), [Monitoring](docs/monitoring.md), [Upgrading](docs/upgrading.md), [Troubleshooting](docs/troubleshooting.md), [Security](docs/security.md) |
| Work on it | [Developing](docs/developing.md), [Roadmap](docs/roadmap.md), [Changelog](CHANGELOG.md) |

The [documentation index](docs/README.md) says what is on every page. To report a vulnerability, see the [security policy](SECURITY.md).

## License

[MIT + No Capture License (MITNC-1.1)](LICENSE). It is a source-available license, not an OSI-approved open source one: it grants no rights to the parties it excludes. Read the license for who they are.
