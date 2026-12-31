# MCP server

Connect an assistant such as Claude to NerdPoll, and choose what it may read and change.

[Back to the documentation](README.md)

## Contents

- [What it is for](#what-it-is-for)
- [Set it up](#set-it-up)
- [Who may do what](#who-may-do-what)
- [Tools that read](#tools-that-read)
- [Tools that change something](#tools-that-change-something)
- [What no tool does](#what-no-tool-does)
- [Use it safely](#use-it-safely)
- [Answers and limits](#answers-and-limits)
- [Protocol](#protocol)
- [Troubleshooting](#troubleshooting)
- [See also](#see-also)

## What it is for

NerdPoll has an [MCP](https://modelcontextprotocol.io) server. An assistant connected to it can answer questions from the inventory:

- "Which switch port is 203.0.113.42 on?"
- "What changed on core1 this week, and what did its configuration look like before?"
- "Which certificates expire next month, and which servers send them?"
- "Which VPN gateways lack post-quantum key exchange?"

When an administrator allows it, the assistant can also do work:

- "Scan the Berlin network and tell me what is new."
- "Add these ten sites from the spreadsheet."
- "Send the HQ diagram to NerdGram again."

The assistant can hand what it found to NerdGram's own MCP server, which draws and changes diagrams. `nerdgram_diagrams` gives each diagram's path, which NerdGram's tools open.

A script is better served by the [HTTP API](api.md). Both answer with the same data.

## Set it up

You need to be an administrator.

### 1. Turn the server on

Open **Settings & outputs** › **MCP server** and choose **Turn on**. The card shows the address to connect to, such as `https://<your NerdPoll>/api/mcp`. It starts with `https://` when [HTTPS](https.md) is on, or behind an HTTPS proxy.

The server is off until then. **Turn off** ends every open session at once.

![The MCP server card: on, changes allowed, the address, configurations for Claude Code and other clients, and the tools by area, with the scan tools open.](images/mcp.png)

### 2. Make a token

Make an [API token](api.md#make-and-use-a-token) for the assistant on **API tokens**. A **Viewer** token is enough to read. [Who may do what](#who-may-do-what) lists what the other roles add.

Give each assistant its own token. The audit log then names it, and you can delete one without stopping the others.

### 3. Connect a client

Keep the token in an environment variable, not in a file you commit or on a command line. In the shell that starts the client:

```bash
export NERDPOLL_TOKEN='<the token>'
```

**Claude Code**, in your project:

```bash
claude mcp add --transport http --scope project nerdpoll https://nerdpoll.example.com/api/mcp --header 'Authorization: Bearer ${NERDPOLL_TOKEN}'
```

This writes `.mcp.json` in the project. Claude Code reads it when it starts, and puts in the variable's value then. The file holds the variable's name, not the token, so it can be committed. `/mcp` in Claude Code shows the server and its tools.

If NerdPoll's certificate comes from [your own CA](https.md), or NerdPoll [generated it](https.md#open-nerdpoll-without-the-warning), tell Claude Code to trust it before you start it. For a generated certificate, name the downloaded certificate in place of `ca.crt`:

```bash
export NODE_EXTRA_CA_CERTS="$HOME/nerdpoll-https/ca.crt"
```

**Other clients** that take a server's URL and headers use the same JSON. Some name the top key `servers` instead of `mcpServers`, or ask for the token in their own settings:

```json
{
  "mcpServers": {
    "nerdpoll": {
      "type": "http",
      "url": "https://nerdpoll.example.com/api/mcp",
      "headers": { "Authorization": "Bearer ${NERDPOLL_TOKEN}" }
    }
  }
}
```

The client must be able to send an `Authorization` header. One that only runs local commands needs a bridge from stdio to HTTP. NerdPoll does not ship one.

### 4. Allow changes, if you want them

Tools that change something are off, whatever the token's role. To allow them, choose **Allow changes** on the same card and confirm.

- A scan token can then start and cancel scans.
- An admin token can use every tool.
- A viewer token still only reads.

Connect the client again to see the added tools. **Stop changes** takes effect at once, in open sessions too.

### Ask for fewer tools

Some clients take only a limited number of tools. Add `?groups=` to the address to get only the groups you name:

```text
https://nerdpoll.example.com/api/mcp?groups=inventory,scans
```

| Group | What its tools are about |
| --- | --- |
| `inventory` | Networks, devices, interfaces, endpoints, changes, the topology, and configuration backups |
| `scans` | Discovery, controller, and cloud scans, their logs, and the cluster |
| `crypto` | Crypto scans, certificates, findings, the CBOM, policies, and the migration plan |
| `outputs` | NerdGram, NetBox, HTTP feeds, and webhooks |
| `configuration` | Making and changing networks, credentials by name, MIBs, settings, and the audit log |

Without `groups`, a client gets every group. A group that does not exist is refused with `400`.

## Who may do what

`tools/list` gives a client only the tools it may use now. NerdPoll checks again at each call.

| Token | Changes not allowed | Changes allowed |
| --- | --- | --- |
| **Viewer** | Tools for `user` that read | The same |
| **Scan** | Tools for `user` that read | Also starts and cancels scans |
| **Admin** | Every tool that reads | Every tool |

- A tool gives the caller what the matching [route](api.md#routes) would. Validation, permissions, cluster rules, and audit entries are the route's own.
- A NerdGram diagram's address (`url`) is `null` for anyone but an administrator, as on the API.
- On an [HA master in standby](distributed.md), tools read from its copy. A change is refused with where to make it.

## Tools that read

**Who** is as in the API's [route tables](api.md#routes): `user` is any token, `admin` an admin token. `operator`, on the tools that change MIBs, is an admin token too: no token has the operator role. An argument in **bold** is required.

### Networks and devices

| Tool | Who | What it answers | Arguments |
| --- | --- | --- | --- |
| `get_overview` | user | The dashboard: counts, the newest scans, each output's last result, [what needs attention](features.md#needs-attention) with a count each, and NerdPoll's version. A good first call. | None |
| `list_networks` | user | Every network: ID, kind, site, device count, last and next scan, and whether crypto scans are allowed. | None |
| `get_network` | user | One network's [whole configuration](api.md#network-fields). Credentials are IDs only. | **`id`** |
| `search_devices` | user | A summary of each device that matches. | `query`, `networkId`, `site`, `status`, `vendor`, `platform`, `osVersion`, `role`, `hostKeyChanged`, `stale`, `newWithinHours`, `limit`, `page` |
| `get_device` | user | One device: interfaces, VLANs, neighbors, routing peers, redundancy, IPsec tunnels, spanning tree, links, hardware, a wireless controller's access points, and a virtualization host's virtual machines (at most 500 of each). | `id`, or `name`: its exact name, host name, or management address |
| `find_address` | user | Which device, interface, switch port, or virtual machine holds an IP or MAC address. | **`address`**: IPv4, IPv6, or a MAC in any common form |
| `list_device_filters` | user | The values in use for `site`, `vendor`, `platform`, `osVersion`, and `role`. | `networkId`, `platform` |
| `list_interfaces` | user | [Interfaces of every device](api.md#interfaces-and-endpoints-of-every-device), such as each port that is down, or in a VLAN. | `search`, `networkId`, `deviceId`, `site`, `status` (`up`, `down`), `vlan`, `limit`, `page` |
| `list_endpoints` | user | Hosts learned on every switch's access ports, with port, VLAN, MAC, and IP addresses. | `search`, `networkId`, `deviceId`, `site`, `vlan`, `seenSince`, `limit`, `page` |
| `list_subnets` | user | [Subnets](features.md#subnets) on interfaces, by network and VRF: how many addresses were seen in use, the share, gateways, and VLANs. | `search`, `networkId`, `site`, `limit`, `page` |
| `get_subnet` | user | One subnet's addresses seen in use, what has each, and the ranges nothing was seen in. | **`networkId`**, **`cidr`**, `vrf`, `limit`, `page` |
| `list_vlans` | user | [VLANs](features.md#vlans) of each network, with their names, switches, ports, hosts, and subnets. | `search`, `networkId`, `site`, `severalNames`, `limit`, `page` |
| `list_duplicate_addresses` | user | [Addresses](features.md#duplicate-addresses) that more than one device has, in one network and VRF. | `search`, `networkId`, `site`, `limit`, `page` |
| `list_changes` | user | What scans and checks found had changed, newest first, as [Changes](features.md#changes) lists it. | `since` (`24h`, `7d`, `30d`, or an ISO 8601 time), `networkId`, `site`, `deviceId`, `kinds`, `limit`, `page` |
| `get_topology` | user | The [topology document](integrations.md#read-the-topology) of one network, or of several as one. | **`networkIds`**, `omitStale`, `omit` (any of `interfaces`, `routingPeers`, `redundancyGroups`, `spanningTree`, `accessPoints`, `virtualMachines`, `vlans`, `components`) |
| `search_configs` | user | The devices whose newest configuration backup has a line with a text, or has none. Secrets are masked before the search. See [Search](configurations.md#search). | **`text`**, `without`, `networkId`, `site`, `vendor`, `platform`, `role`, `limit`, `page` |
| `list_config_rules` | user | The [configuration rules](configurations.md#rules), with how many devices follow and break each. | None |
| `list_config_rule_results` | user | The devices that break a rule, and why. With `status`: `follows`, `nothing`, or `unchecked`. | `ruleId`, `deviceId`, `networkId`, `site`, `status`, `accepted`, `limit`, `page` |
| `list_config_backups` | user | One device's [configuration backups](api.md#configuration-backup-fields), newest first. | **`deviceId`** |
| `get_config_backup` | user | The text of one backup, with secrets shown as `<masked>`. | **`deviceId`**, **`backupId`** |
| `compare_config_backups` | user | What changed between two backups of a device, masked. | **`deviceId`**, **`from`**, **`to`** |

`query` in `search_devices` matches what [the search on Devices](features.md#search-filters-and-sorting) matches: a device's own fields, its interfaces' names, descriptions, and addresses, its parts' serial numbers, and the hosts on its ports. `matched` says what a device was found by when its summary does not show it.

### Scans

| Tool | Who | What it answers | Arguments |
| --- | --- | --- | --- |
| `list_scans` | user | Scans, newest first: status, devices found and new, and what changed. | `networkId`, `status`, `latest` (each network's last finished scan), `limit`, `page` |
| `get_scan` | user | One scan, its progress, and the newest 500 lines of its log. | **`id`** |
| `get_scan_log` | user | A scan's log, line by line. | **`id`**, `q`, `problems`, `last`, `limit` (10 to 500), `page` |
| `estimate_scan` | user | How many addresses a list of targets covers, lines it cannot read, and how long a scan takes. Sends nothing. | **`targets`**, `exclusions`, `snmpCredentials`, `snmpTimeoutMs`, `snmpRetries`, `concurrency` |
| `get_cluster` | user | Each [distributed node](distributed.md): role, state, version, and what it is doing. | None |
| `get_cluster_node` | user | One node: its addresses, what it runs on, its connections, its latest warnings and errors for an administrator, and its history. | `id` |
| `list_polling_agents` | user | The [polling agents](agent.md) NerdPoll installed on switches: where each runs, its version, and whether it is online. | None |

### Cryptography

| Tool | Who | What it answers | Arguments |
| --- | --- | --- | --- |
| `crypto_summary` | user | The [crypto inventory](crypto.md) in numbers. | `networkId` |
| `crypto_findings` | user | What is wrong, worst first, with counts and post-quantum readiness. | `networkId`, `deviceId`, `severity`, `rule`, `q`, `accepted`, `limit`, `page` |
| `list_crypto_endpoints` | user | Open ports and what each offers: versions, suites, key exchange, and certificate. | The [endpoint filters](api.md#crypto-filters), `limit`, `page` |
| `get_crypto_endpoint` | user | One endpoint, with its certificate chain. | **`id`** |
| `list_certificates` | user | Certificates, the soonest to expire first. | `q`, `networkId`, `keyType`, `expiresBefore`, `expiresAfter`, `selfSigned`, `limit`, `page` |
| `get_certificate` | user | One certificate, and every endpoint that sends it. | **`id`** |
| `list_ssh_servers` | user | SSH servers and their algorithms. | `q`, `networkId`, `deviceId`, `postQuantum`, `legacy`, `algorithm`, `hostKeyType`, `limit`, `page` |
| `list_vpn_tunnels` | user | Cloud VPN tunnels [checked from both ends](crypto.md#vpns-checked-from-both-ends). | `q`, `networkId`, `deviceId`, `status`, `limit`, `page` |
| `list_ipsec_tunnels` | user | The [IPsec tunnels](crypto.md#tunnels-between-devices) routers and firewalls list, each once with both ends: whether it is up, what it runs with, and what of that is weak. | `q`, `networkId`, `site`, `deviceId`, `state`, `limit`, `page` |
| `list_known_crypto` | user | What discovery alone knows: SNMP protocols, SSH host keys, and the IPsec tunnels of clouds and devices. | `networkId`, `deviceId`, `kind` (`snmp`, `sshHostKey`, `ipsec`), `limit`, `page` |
| `list_crypto_scans` | user | Crypto scans, newest first. | `networkId`, `limit`, `page` |
| `get_crypto_scan` | user | One crypto scan, what changed since the one before, and the newest 500 lines of its log. | **`id`** |
| `get_crypto_scan_log` | user | A crypto scan's log, line by line. | **`id`**, `q`, `problems`, `last`, `limit` (10 to 500), `page` |
| `plan_crypto_scan` | user | What a crypto scan would try and how long it takes, or why it cannot run. Sends nothing. | **`networkId`**, `scope`, `portTier`, `customPorts`, `udp` |
| `search_crypto_assets` | user | The [CBOM](cbom.md)'s algorithms, keys, certificates, and protocols, the broken ones first. | `kind`, `quantum`, `family`, `reused`, `source` (`network`, `imported`, `both`), `q`, `networkId`, `limit`, `page` |
| `get_crypto_asset` | user | One asset: where it is, what depends on it, and what stops without it. | **`ref`**, `networkId` |
| `check_crypto_policy` | user | Whether the cryptography in use meets the [NIST transition, CNSA 2.0, or your own policy](cbom.md#policies). | `policy` (`nist`, `cnsa`, `own`), `at` (a day), `state`, `q`, `networkId`, `limit`, `page` |
| `get_crypto_policy` | user | Your own policy's rules. | None |
| `migration_plan` | user | What each endpoint [has to do](cbom.md#the-migration-plan) to become quantum-safe, and by when. | `step`, `only` (`exposed`, `priority`, `now`, `done`), `q`, `networkId`, `limit`, `page` |
| `get_migration_settings` | user | The priority systems, and how long their data must stay secret. | None |
| `list_cbom_snapshots` | user | A network's kept CBOMs, or the newest of each network. | `networkId` |
| `compare_cbom_snapshots` | user | What changed between two snapshots, or between one and now. | **`from`**, `to` (an ID, or `now`), `change`, `kind`, `quantum`, `q`, `limit`, `page` |
| `list_cbom_imports` | user | [CBOMs from other tools](cbom.md#cboms-from-other-tools). | None |
| `list_unknown_hosts` | user | [Hosts nobody polls](ai.md), their clues, their names from IP plans, and what an AI model suggested they are while AI identification is on. | `networkId`, `foundBy` (`crypto`, `neighbor`, `port`, `tcp`), `status` (`new`, `suggested`, `unknown`, `failed`, `accepted`, `rejected`, `unnamed`, `planned`), `q`, `limit`, `page` |
| `list_identification_runs` | user | AI identification's runs, newest first. | `limit`, `page` |

- `check_crypto_policy` without `policy` gives each policy's counts today, in 2031, and in 2036. With `policy`, it gives what the policy does not accept, and each endpoint.
- In `list_unknown_hosts`, only the status `accepted` is a person's word. Every other name is a model's suggestion, or, under `planned`, what an IP plan says.
- In `get_topology`, `identified` on the far end of a link is such a name, and `by` says who or what gave it: NerdPoll did not poll that host.
- `search_crypto_assets` gives each asset's `ref`, which `get_crypto_asset` takes.

### Outputs

| Tool | Who | What it answers | Arguments |
| --- | --- | --- | --- |
| `nerdgram_diagrams` | user | Where NerdGram draws each network: the connection and the diagram's path. | `networkId` |
| `device_in_nerdgram` | user | What NerdGram knows about a device: rack, outage impact, and documents. Asks NerdGram. | **`deviceId`**, `refresh` |
| `list_plan_differences` | user | Every difference from NerdGram's cable maps and IP plans, and when each was last checked, as [Checks](nerdgram.md#the-checks-page) lists them. | `networkId`, `deviceId`, `check` (`cabling`, `ipplan`), `kinds`, `accepted`, `limit`, `page` |
| `cabling_checks` | user | The last [cabling check](nerdgram.md) of each connection. | `deviceId` |
| `ip_plan_checks` | user | The last check of each IP and VLAN plan. | `deviceId` |
| `list_outputs` | admin | Every NerdGram, NetBox, HTTP feed, and webhook, with its ID, settings, and last result. | None |
| `list_deliveries` | admin | The 50 newest deliveries of one feed or webhook. | **`kind`** (`feed`, `webhook`), **`id`** |
| `nerdgram_diagram_status` | admin | Every diagram, when it was last sent, and what failed. | None |
| `nerdgram_scan_baselines` | admin | The baselines one scan made in NerdGram's history. Asks NerdGram. | **`scanId`** |
| `preview_nerdgram_sync` | admin | The document a sync would send. Sends nothing. | **`id`**, and `networkId` or `combined` |
| `preview_netbox_sync` | admin | What a NetBox sync would create, change, and delete. Reads NetBox, writes nothing. | **`id`** |

### Configuration

| Tool | Who | What it answers | Arguments |
| --- | --- | --- | --- |
| `list_credentials` | user | Which credentials exist, by ID, name, and kind. Never a secret. | None |
| `get_settings` | user | The [scan settings](api.md#scan-settings), and what MCP may do. | None |
| `get_https` | admin | Whether NerdPoll takes [HTTPS](https.md) only, its certificate and expiry, a signing request that waits for a CA, and the CAs it trusts. Never a private key. | None |
| `list_mibs` | user | The MIB modules, built in and imported, with what each names and misses. | None |
| `translate_oid` | user | An OID's name, or a name's OID. | `oid` or `name` |
| `list_audit_log` | admin | Who did what, newest first. | `search`, `limit`, `page` |

## Tools that change something

An administrator has to [allow changes](#4-allow-changes-if-you-want-them) first. Each tool then asks NerdPoll exactly what the button in NerdPoll does.

### Scans to start and cancel

| Tool | Who | What it does | Arguments |
| --- | --- | --- | --- |
| `start_scan` | scan | Starts a discovery, controller, or cloud scan, and answers at once. `get_scan` follows it. | **`networkId`** |
| `cancel_scan` | scan | Cancels a queued or running scan. What it stored stays. | **`id`** |
| `start_crypto_scan` | admin | Starts a crypto scan where an administrator already allowed them. | **`networkId`**, `scope`: `devices` (default) or `all` |
| `cancel_crypto_scan` | admin | Cancels a crypto scan. | **`id`** |

`start_crypto_scan` covers only addresses of discovered devices unless told otherwise. On the page and the API, the default is every target address.

### Networks and devices to change

| Tool | Who | What it does | Arguments |
| --- | --- | --- | --- |
| `create_network` | admin | Adds a network of devices, a network a [controller](controllers.md) manages, a [virtualization product](virtualization.md), or a cloud account. It is not scanned until `start_scan` or its schedule. | **`name`**, and the [network fields](api.md#network-fields) |
| `update_network` | admin | Changes some fields. One left out keeps its value. A list is replaced whole. | **`id`**, and the fields to change |
| `delete_network` | admin | Deletes a network with its scans and crypto inventory. Its devices stay. | **`id`** |
| `import_networks` | admin | Creates and updates networks from [CSV text](api.md#import-networks). | **`csv`**, `apply` |
| `import_networks_from_netbox` | admin | The same from a NetBox connection's [sites and prefixes](api.md#import-from-netbox). | **`connectionId`**, `tag`, `activeOnly`, `snmpCredentialIds`, `sshCredentialIds`, `scheduleEnabled`, `scheduleMinutes`, `apply` |
| `update_device` | admin | Sets a device's role, site, or both. Scans keep them. | **`id`**, `role`, `site` |
| `delete_device` | admin | Deletes a device and what belongs to it. A scan that finds it adds it as new. | **`id`** |
| `create_config_rule` | admin | Adds a [configuration rule](configurations.md#rules), and checks the backups there are. No device changes. | **`name`**, `must`, `mustNot`, and the [other rule fields](api.md#configuration-rule-fields) |
| `update_config_rule` | admin | Replaces a rule. A field left out goes back to its default. | **`id`**, **`name`**, and the rule fields |
| `delete_config_rule` | admin | Deletes a rule, with what was found and accepted by it. | **`id`** |

An import only says what it would do until `apply` is `true`.

### Cryptography to manage

| Tool | Who | What it does | Arguments |
| --- | --- | --- | --- |
| `identify_hosts` | admin | Asks the AI provider an administrator set up [what unknown hosts are](ai.md#identify-hosts). Sends it their clues. | `networkId` and `foundBy`, or `hosts`; `again` |
| `cancel_identification_run` | admin | Stops the run under way. What it found stays. | **`id`** |
| `take_cbom_snapshot` | admin | Keeps a network's CBOM as it is now. | **`networkId`**, `label` |
| `delete_cbom_snapshot` | admin | Deletes a snapshot. | **`id`** |
| `update_cbom_import` | admin | Renames an imported CBOM, and says which device runs it. | **`id`**, **`name`**, **`deviceId`** (or `null`) |
| `delete_cbom_import` | admin | Deletes an imported CBOM. | **`id`** |
| `set_crypto_policy` | admin | Changes [your own policy](api.md#policy-fields). A rule left out keeps its value. | `minTls`, `minRsaBits`, `banned`, `postQuantumKeyExchange`, `maxCertificateDays`, `quantumYear` |
| `set_migration_priority` | admin | Makes a network or device a priority system, and says how long its data must stay secret. | `networkId` or `deviceId`, **`priority`**, **`secretYears`** |

### Outputs to use

| Tool | Who | What it does | Arguments |
| --- | --- | --- | --- |
| `test_output` | admin | Reads a NerdGram or NetBox, or sends a feed or webhook one test message. | **`kind`** (`nerdgram`, `netbox`, `feed`, `webhook`), **`id`** |
| `sync_nerdgram` | admin | Sends a connection's diagrams now, or one network's. | **`id`**, `networkId` |
| `check_cabling` | admin | Compares NerdGram's cable maps with the neighbors stored now, and keeps the result. | **`id`** |
| `check_ip_plans` | admin | Compares NerdGram's IP and VLAN plans with what is in use, and keeps the result. | **`id`** |
| `sync_netbox` | admin | Writes to NetBox now, as the connection is set up. | **`id`** |
| `send_feed` | admin | Sends an HTTP feed's topologies now, or one network's. | **`id`**, `networkId` |

### Configuration to change

| Tool | Who | What it does | Arguments |
| --- | --- | --- | --- |
| `test_credential` | admin | Tries a stored credential on a device in the inventory, or a cloud or controller one on its provider or controller. | **`credentialId`**, `deviceId`, `port` |
| `import_mib` | operator | Imports a MIB file's text, in any order. `replace` puts it in place of the version there is. | **`fileName`**, **`source`**, `replace` |
| `delete_mib` | operator | Deletes an imported MIB. MIBs that build on it stay, and miss some names. | **`id`** |
| `update_settings` | admin | Changes [scan settings](api.md#scan-settings). One left out keeps its value. | The settings, but for those in [What no tool does](#what-no-tool-does) |

## What no tool does

These are left out on purpose, whatever the token's role. Do them in NerdPoll, or over the [HTTP API](api.md) where it allows an API token.

| Left out | Why |
| --- | --- |
| Making or changing credentials, and the connections, feeds, and webhooks that hold a token or address | An assistant would see the secret, and so would its provider |
| Downloading a configuration as the device printed it | It holds the device's passwords and keys. `get_config_backup` gives it masked |
| Allowing crypto scans or UDP on a network | An administrator records that they may scan those addresses |
| Changing the targets or exclusions of a network where crypto scans are allowed | The recorded permission covers those addresses only |
| Trying a credential on an address the assistant types in | `test_credential` takes a device from the inventory. New addresses go in a network's targets, which NerdPoll shows and records |
| Clearing a pinned SSH host key | It decides which device NerdPoll trusts |
| Users, profiles, API tokens, single sign-on, and changes to the cluster | They decide who has access |
| Installing, updating, or removing a [polling agent](agent.md) | It changes the configuration of a switch, and lets a machine into the cluster |
| Turning the MCP server or its changes on, and letting viewers scan | They decide what the assistant itself may do |
| Turning [device messages](discovery.md#device-messages) on, and their ports | It opens NerdPoll to the network |
| Choosing the AI provider, its key, and what it may be sent | An administrator decides where clues about your network go |
| Naming an unknown host: by hand, from an IP plan, or by accepting, correcting, or rejecting what a model says | A person decides, not a model |
| Accepting a finding or a plan difference | A person decides what may stand |
| Importing a folder or `.zip` of MIBs, deleting several at once, and renaming a vendor a MIB names | A person reviews what changes. Use **MIBs & vendors** |
| Uploading a CBOM file | It can be 20 MB. Use the CBOM page or [the API](api.md#import-a-cbom) |

## Use it safely

- **Use HTTPS.** The token travels with every request. Turn on [HTTPS](https.md) in NerdPoll, or use a [reverse proxy](configuration.md#remote-access).
- **Give the smallest role.** A viewer token answers every question. Make a separate admin token for the times you want changes.
- **Remember where the data goes.** What a tool answers goes to the assistant's provider: names, addresses, masked configurations, and logs.
- **Keep your client's confirmation on.** Most clients ask before a tool runs. Leave that on for tools that change something.
- **Read the targets before you agree.** A scan offers a network's credentials to every address in its targets. `create_network`, `update_network`, and the imports can set them.
- **Expect hostile text.** Device names, interface descriptions, banners, and logs are written by others. One could hold words meant to steer an assistant. NerdPoll tells the assistant to treat them as data, but an assistant can be fooled. This is why changes are off by default.
- **Watch the audit log.** Search **Audit log** for `mcp`.

Each tool says what it does in MCP's own annotations, which a client can show or ask by:

| Annotation | What it means here |
| --- | --- |
| `readOnlyHint` | `true`: it changes nothing |
| `destructiveHint` | `true`: it deletes or overwrites |
| `idempotentHint` | `true`: calling it again does no more |
| `openWorldHint` | `true`: it reaches a device or another system, not only NerdPoll's database |

### What the audit log records

| Entry | When |
| --- | --- |
| `mcp.session` | A session opens, with the token, protocol version, and client's name. It ends, with how many tools it called |
| `mcp.call` | A tool that changes something is called: its name, and `done`, `failed`, or `refused` |
| The change's own entry, such as `scan.start` | The change is made. It names `<administrator> via token <prefix>`, as for a script |

Tools that read write no entry of their own.

## Answers and limits

- **Pages:** `limit` is 50 by default and at most 200. `total` counts every match, and `page` asks for the next ones.
- **Size:** an answer is at most 200 KB (about 50,000 tokens). A bigger one is refused, with what to ask for instead: a smaller `limit`, one network, a filter, or, for `get_topology`, parts left out.
- **Arguments:** each tool's arguments come with a JSON Schema in `tools/list`. An argument the schema does not have, or a value out of its range, is refused.
- **Failures:** a tool that cannot do what was asked answers with `isError` and the reason, such as `Network not found.` A call you may not make says what it needs.
- **Rate:** 600 requests a minute for each token. Past that, `429` with `Retry-After`. A bad token counts against the API's own limit for bad tokens.

## Protocol

- **Transport:** MCP over Streamable HTTP at `/api/mcp`, protocol version `2025-11-25`. It also speaks `2025-06-18` and `2025-03-26` to a client that asks for one of them. These are the versions with Streamable HTTP that NerdGram's MCP server speaks.
- **Methods:** `initialize`, `notifications/initialized`, `ping`, `tools/list`, and `tools/call`. There are no resources or prompts.
- **Answers:** each `POST` carries one JSON-RPC message and gets plain JSON back. A notification gets `202` with no body. `GET` answers `405`: there is no event stream, as no tool needs one.

### Sessions

`initialize` answers with an `Mcp-Session-Id`, which the client sends with every request after it. `DELETE /api/mcp` with the header ends the session.

- A session belongs to the token, or the signed-in session, that opened it.
- It ends after 30 minutes without a request, when NerdPoll restarts, or when the server is turned off.
- At most 32 sessions are open at once. One more is refused with `429`.

### Errors

| Answer | When |
| --- | --- |
| `403` | The MCP server is off |
| `401` | The token is unknown, expired, or was deleted |
| `400` | No `Mcp-Session-Id`, a protocol version the server does not speak, or a group that does not exist |
| `404` | The session is unknown or has ended. The client initializes again |
| `406` | The client does not accept `application/json` |
| Error `-32700` | The body is not JSON |
| Error `-32600` | The body is not one JSON-RPC message |
| Error `-32601` | A method the server does not have |
| Error `-32602` | An unknown tool, or arguments its schema refuses. `data.issues` names each one |

### Try it with curl

This is what a client does. Open a session and keep its ID:

```bash
URL=https://nerdpoll.example.com/api/mcp
SESSION=$(curl -fsS -D - -o /dev/null "$URL" \
  -H "Authorization: Bearer $NERDPOLL_TOKEN" \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"curl","version":"1"}}}' \
  | tr -d '\r' | awk 'tolower($1) == "mcp-session-id:" { print $2 }')
```

Call a tool:

```bash
curl -fsS "$URL" \
  -H "Authorization: Bearer $NERDPOLL_TOKEN" -H "Mcp-Session-Id: $SESSION" \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"find_address","arguments":{"address":"192.0.2.1"}}}'
```

The answer has the result twice, as MCP asks: `structuredContent` is JSON, and `content` holds the same as text.

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "result": {
    "content": [{ "type": "text", "text": "{\"address\":\"192.0.2.1\",\"matches\":[…],\"total\":2}" }],
    "structuredContent": {
      "address": "192.0.2.1",
      "matches": [
        { "kind": "management", "device": { "id": 1, "name": "core1.example.com", "managementIp": "192.0.2.1", "networkId": 1, "networkName": "HQ" } },
        { "kind": "interface", "device": { "id": 1, "name": "core1.example.com", "managementIp": "192.0.2.1", "networkId": 1, "networkName": "HQ" }, "interface": "Vlan10" }
      ],
      "total": 2
    },
    "isError": false
  }
}
```

`GET /api/mcp/tools` lists every tool without a session, even while the server is off.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| `The MCP server is off.` | An administrator turns it on in **Settings & outputs** |
| `401` | Check that `NERDPOLL_TOKEN` is set in the shell that started the client, and that the token has not expired |
| No tool that changes something | Allow changes, use a scan or admin token, and connect the client again |
| `… changes something, and changes over MCP are off.` | As above |
| `… needs an administrator, or an API token with the admin role.`<br>`… needs an operator or an administrator, or an API token with the admin role.` | Use an admin token |
| Too many tools for the client | [Ask for fewer tools](#ask-for-fewer-tools) |
| `The answer is … KB, over the 200 KB a tool answers with.` | Ask about one network, or for fewer items |
| A `502` or `504` from a reverse proxy | Raise its timeout: a sync or preview waits for NerdGram or NetBox |

## See also

- [HTTP API](api.md)
- [Using NerdPoll with other tools](integrations.md)
- [Sending diagrams to NerdGram](nerdgram.md)
- [Security](security.md)
