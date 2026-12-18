# NerdPoll1337

NerdPoll1337 is a polling engine for network discovery. It finds devices on your networks with SNMP and SSH, keeps an inventory of what it finds, and sends that data to other apps in the NetworkNerd1337 ecosystem, so their views stay current without hand entry.

The first consumer is [NerdGram1337](https://github.com/NetworkNerd1337/NerdGram1337). NerdPoll feeds NerdGram's automation API, so network diagrams are created and kept up to date after every scan.

> **Status:** pre-release. Terrestrial discovery (SNMP v2c and v3, CDP and LLDP over SNMP or SSH), the inventory, users with two-factor sign-in, and the NerdGram integration work. Hyperscaler sources (AWS, Azure, GCP) are planned.

## What it does

- **Discovers devices** in the networks you define: CIDR blocks, ranges, single addresses, or host names, scanned on demand or on a schedule, optionally following CDP and LLDP neighbors.
- **Identifies vendors and platforms** from sysObjectID and sysDescr, with built-in standard MIBs and import for vendor MIBs.
- **Collects** interfaces, addresses, neighbors, model, and serial number into a searchable, paginated inventory with CSV export.
- **Draws diagrams in NerdGram**: each network becomes a NerdGram network diagram, refreshed after each scan.
- **Keeps credentials safe**: SNMP communities, SNMPv3 passphrases, SSH passwords and keys, and API tokens are encrypted at rest and never shown again.
- **Controls access**: administrators and read-only viewers, a built-in admin that cannot be deleted, optional authenticator-app two-factor sign-in, and an audit log.
- Light and dark themes, in the same style as NerdGram.

## Quick start

With Docker:

```bash
docker compose up -d --build
```

```bash
docker compose exec nerdpoll cat /data/initial-admin-password.txt
```

Open http://127.0.0.1:8790 and sign in as `admin`. See [Install](docs/install.md) for Node.js, settings, remote access, and backups.

## Documentation

- [Documentation index](docs/README.md)
- [Security policy](SECURITY.md)
- [Changelog](CHANGELOG.md)

## License

[MIT](LICENSE)
