# HTTP API

The JSON API that the web app uses, for scripts that read the inventory or start scans, and the API tokens they sign in with.

[Back to the documentation index](README.md)

## Contents

- [Before you start](#before-you-start)
- [The OpenAPI document](#the-openapi-document)
- [API tokens](#api-tokens)
  - [Make and use a token](#make-and-use-a-token)
  - [Token roles](#token-roles)
  - [What the audit log records](#what-the-audit-log-records)
  - [What a token cannot do](#what-a-token-cannot-do)
  - [When a token stops working](#when-a-token-stops-working)
- [Sign in from a script](#sign-in-from-a-script)
  - [Two-factor sign-in](#two-factor-sign-in)
  - [A script account](#a-script-account)
- [Examples](#examples)
  - [Find devices](#find-devices)
  - [Read one device](#read-one-device)
  - [Export the inventory](#export-the-inventory)
  - [Start and follow a scan](#start-and-follow-a-scan)
  - [See what changed](#see-what-changed)
  - [Translate an OID](#translate-an-oid)
  - [Send a network to NerdGram](#send-a-network-to-nerdgram)
  - [Read every page from Python](#read-every-page-from-python)
- [Topology](#topology)
  - [Topology options](#topology-options)
  - [Overlay fields](#overlay-fields)
  - [Topology fields](#topology-fields)
  - [Reading a topology](#reading-a-topology)
- [Requests and responses](#requests-and-responses)
  - [Answers](#answers)
  - [Errors](#errors)
  - [Rate limits](#rate-limits)
  - [Pages](#pages)
  - [Changing an item](#changing-an-item)
  - [Secrets](#secrets)
  - [What the API does not do](#what-the-api-does-not-do)
- [Routes](#routes)
  - [Status and dashboard](#status-and-dashboard)
  - [MCP server](#mcp-server)
  - [Sign-in and profile](#sign-in-and-profile)
  - [Users and tokens](#users-and-tokens)
  - [Credentials](#credentials)
  - [MIBs](#mibs)
  - [Networks](#networks)
  - [Scans and changes](#scans-and-changes)
  - [Devices](#devices)
  - [Subnets and VLANs](#subnets-and-vlans)
  - [Configuration search and rules](#configuration-search-and-rules)
  - [Topology and integrations](#topology-and-integrations)
  - [Crypto inventory](#crypto-inventory)
  - [CBOM, policies, and migration plan](#cbom-policies-and-migration-plan)
  - [AI identification](#ai-identification)
  - [NerdGram connections](#nerdgram-connections)
  - [Webhooks](#webhooks)
  - [HTTP feeds](#http-feeds)
  - [NetBox](#netbox)
  - [Settings](#settings)
  - [Cluster](#cluster)
  - [Polling agents](#polling-agents)
  - [Audit log](#audit-log)
- [See also](#see-also)

## Before you start

- The API is at `/api` on the same address as the web app, for example `http://127.0.0.1:8790/api`.
- It is the web app's own API. It is not versioned yet and may change between releases. The [changelog](../CHANGELOG.md) names changes that affect it, so pin a version when you depend on it.
- It uses the same sign-in and the same roles as the web app. A viewer can read. An operator can also import and delete MIBs. Every other change to configuration needs an administrator. See [Roles](users.md#roles).
- A script uses an [API token](#api-tokens), or [signs in](#sign-in-from-a-script) with a user name and password and keeps the session cookie.
- Every call is checked and recorded like a click in the web app. Sign-ins, changes, scans, and CSV exports appear in the [audit log](users.md#audit-log).
- An assistant such as Claude uses the [MCP server](mcp.md) instead. Its tools answer with the same data.

## The OpenAPI document

`GET /api/openapi.json` describes this API as an [OpenAPI 3.1](https://spec.openapis.org/oas/v3.1.0) document, for the version of NerdPoll that answers. Any API token or signed-in user can read it.

```bash
curl -fsS -H "Authorization: Bearer $NERDPOLL_TOKEN" http://127.0.0.1:8790/api/openapi.json -o nerdpoll-openapi.json
```

Open the file in an API client such as Postman or Insomnia, or make a typed client from it with a generator.

- **Complete:** it has every route on this page. A check in CI fails when one is missing.
- **Exact:** parameters and bodies come from the schemas the server itself checks requests with. Defaults, limits, and allowed values are in it.
- **Who:** `x-who` on each operation is this page's **Who** column. An operation whose `security` lists only `session` refuses API tokens.
- **Answers:** it gives an answer's media type, not its fields. This page has the fields.

## API tokens

An API token lets a script call the API without a password, a session cookie, or a two-factor code.

### Make and use a token

Only an administrator who has turned on two-factor sign-in can make a token:

1. Open the **API tokens** page, under **Configuration**.
2. Give the token a name, a [role](#token-roles), and a lifetime of 30, 90, 180, or 365 days (90 by default).
3. Confirm with a current code from your authenticator app. A recovery code does not count.
4. Copy the token into the script's secret store. It is shown once, when it is made.

A token starts with `np_` and is 46 characters long. NerdPoll keeps only a SHA-256 hash of it and its first 11 characters, its *prefix*, such as `np_Ab12Cd34`. It cannot show the token again: if you lose it, delete it and make another.

Send it as a bearer token:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" http://127.0.0.1:8790/api/auth/me
```

The answer names the administrator who made the token and the token itself: `{"user":{...},"token":{"name":"Inventory export","prefix":"np_Ab12Cd34","role":"viewer","expiresAt":"..."}}`.

Read the token from a file or an environment variable. Never put it on the command line of a shared machine, where other users can see it in the process list.

- **Other `Authorization` headers:** only one that starts `Bearer np_` is read as a token. NerdPoll ignores any other, such as one a reverse proxy adds for its own sign-in, and goes on to the session cookie.
- **Bad tokens:** a request with a token is checked as that token only, even when a good session cookie comes with it. An unknown, expired, or deleted token answers `401` with `{"error":"The API token is not valid: it is unknown, expired, or was deleted.","code":"unauthorized"}`.
- **Setup gates:** a token has no password to change and no second factor, so the password-change and two-factor setup gates of a session do not apply to it.
- **Cross-site check:** a token needs no `Origin` header. The cross-site check is for browsers and does not affect it.

### Token roles

| Role | What it may call |
| --- | --- |
| `viewer` | Every *user* route in the [route tables](#routes): it reads. It never starts a scan, even when **Settings & outputs** lets viewers scan. |
| `scan` | What `viewer` may, and the *scan* routes: start and cancel scans. |
| `admin` | Every route a signed-in administrator may call, except those in [What a token cannot do](#what-a-token-cannot-do). |

Give each script the smallest role it needs. Prometheus needs only a `viewer` token to read [`/api/metrics`](monitoring.md).

### What the audit log records

What a token does is recorded under the name `<administrator> via token <prefix>`, such as `admin via token np_Ab12Cd34`. The audit log uses that name, and so does a scan's requester.

| Call | What is written |
| --- | --- |
| Any method but `GET` | A `token.use` entry with the method, path, and status, such as `POST /api/networks/3/scan → 202`, whether it was allowed or not. |
| The MCP server | One `mcp.session` entry when a session opens and one when it ends. One `mcp.call` entry for each tool that changes something. No `token.use` entry. |
| An export (a CSV, JSON, or CBOM file) | An entry with how many rows it held. |
| Any other read | Nothing, so a script that polls does not flood the log. |

The **API tokens** page shows each token's last use, the address it came from, and how many calls it has made.

### What a token cannot do

An API token can never reach these routes. They answer `403` with `{"error":"An API token cannot be used here. Sign in to the web interface for this.","code":"forbidden"}`, whatever the token's role:

- `/api/auth/*` (sign-in, two-factor sign-in, single sign-on, sign-out), except `GET /api/auth/me`.
- `/api/settings/oidc` and everything under it: the single sign-on settings.
- `/api/profile` and everything under it: a token cannot change a password or two-factor settings.
- Any change under `/api/users`: a token cannot create, change, unlock, or delete a user. An `admin` token can read them.
- Any change under `/api/tokens`: a token cannot make or delete tokens. An `admin` token can list them, never with the token itself.
- Any change under `/api/cluster`, except `POST /api/cluster/switchover`. A token can read the cluster, but cannot make one, join one, or let a node in.
- Everything under `/api/agents`, except `GET /api/agents` and `GET /api/agents/package`. A token can list the polling agents, and an `admin` token can fetch their file. It cannot install, update, or remove one.

An `admin` token may call the switchover so that a maintenance script can move the work to the other master.

### When a token stops working

A token stops working, and answers `401`, when:

- It expires.
- An administrator deletes it on the **API tokens** page. It stops at once.
- The administrator who made it is disabled or is no longer an administrator. It works again if they are enabled or made an administrator again before it expires.
- The administrator who made it is deleted. Their tokens are deleted with them.

Changing that administrator's password, or signing them out, does not stop their tokens. Delete a token as soon as it may have leaked: anyone who holds it can use it until it expires.

## Sign in from a script

`curl` keeps the session cookie in a file with `-c`, and sends it back with `-b`. Treat that file like a password while it exists, and sign out at the end.

```bash
curl -s -c nerdpoll.cookies -H 'Content-Type: application/json' -d '{"username":"reporter","password":"Placeholder-Pass-1"}' http://127.0.0.1:8790/api/auth/login
```

The answer is `{"mfaRequired":false,"user":{...}}`, and the cookie file now holds the session (`nerdpoll_session`). Use it for the next calls:

```bash
curl -s -b nerdpoll.cookies http://127.0.0.1:8790/api/auth/me
```

Sign out when the script is done:

```bash
curl -s -b nerdpoll.cookies -X POST http://127.0.0.1:8790/api/auth/logout
```

```bash
rm nerdpoll.cookies
```

A session ends after the idle time and the maximum age (30 minutes and 12 hours by default). A long-running script signs in again when it gets `401`.

**When the account must change its password,** every call except the password change answers `403` with `{"error":"Change your password to continue.","code":"password_change_required"}`. Do one of these:

- Sign in to the web app once and set a new password.
- Call `POST /api/profile/password` with `{"currentPassword":"...","newPassword":"..."}`.

**The built-in `admin` must also use two-factor sign-in.** Until it is set up, `/api/auth/me` has `"mfaSetupRequired": true`, and other calls answer `403` with `"code":"mfa_setup_required"`. Use a separate administrator account for scripts. Only these calls work before setup:

- `GET /api/auth/me` and `POST /api/auth/logout`
- `GET /api/profile`
- `POST /api/profile/mfa/setup` and `POST /api/profile/mfa/enable`

### Two-factor sign-in

When the account has two-factor sign-in, `/api/auth/login` answers `{"mfaRequired":true}` and sets a short-lived cookie. Send the current code with the same cookie file, within 5 minutes:

```bash
curl -s -b nerdpoll.cookies -c nerdpoll.cookies -H 'Content-Type: application/json' -d '{"code":"123456"}' http://127.0.0.1:8790/api/auth/mfa
```

A script cannot read codes from a phone, so this is mainly for tools that ask a person for the code.

### A script account

Prefer an [API token](#api-tokens). To sign in with a password instead:

- Create the script's own user. Give it the viewer role (`"role":"user"` in the API) when it only reads.
- Give it a long random password. The script reads it from a file or a secret store, not from the command line.
- To let it start and cancel scans as a viewer, allow viewers to scan in **Settings & outputs**.
- Use an administrator account only when the script must change configuration.

## Examples

All examples send an [API token](#api-tokens) from `$NERDPOLL_TOKEN`. With a session instead, replace `-H "Authorization: Bearer $NERDPOLL_TOKEN"` with `-b nerdpoll.cookies`.

### Find devices

Find devices (any token role), 50 to a page, sorted by address:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" 'http://127.0.0.1:8790/api/devices?search=core&status=up&sort=ip&pageSize=50'
```

The answer has `items`, `total`, `page`, `pageSize`, `pages`, and `vendors` (every vendor in the inventory, for a filter list). See [Device filters](#device-filters) for the other parameters.

#### Device fields

| Field | What it holds |
| --- | --- |
| `id`, `name`, `hostname`, `managementIp` | Who the device is. `managementIp` is empty for a cloud resource that has none. |
| `sysName`, `sysDescr`, `sysObjectId`, `sysObjectName`, `sysLocation`, `sysContact`, `uptimeSeconds` | What it says about itself. |
| `vendor`, `platform`, `osVersion`, `model`, `serial`, `role`, `site` | What NerdPoll identified, and the role and site. |
| `status` | `up`, `unreachable`, or `reachable`: it answers TCP but neither SNMP nor SSH, shown as **no management access**. |
| `tcpAnswer` | With `reachable`, the ports that answered, such as `22 open, 443 refused`. Empty otherwise. |
| `polledVia` | `snmp`, `ssh` for a device that answers only SSH, or `gnmi`.<br>Through a [controller](controllers.md): `unifi`, `meraki`, `mist`, `aruba_central`, or `catalyst_center`.<br>A [virtualization host](virtualization.md): `vcenter` or `proxmox`.<br>A cloud resource: `aws`, `azure`, or `gcp`. |
| `controllerSite`, `baseMac` | For a device read through a controller: its site there, its Meraki network, its vCenter datacenter, or its Proxmox VE cluster, and the MAC address the controller knows it by. Empty otherwise. |
| `snmpVersion`, `snmpCredentialName` | The SNMP version and credential that answered. |
| `gnmiCredentialName` | The gNMI credential that answered, for a device read over gNMI. Empty otherwise. |
| `sshHostKey` | The pinned SSH host key. |
| `hostKeyChangedAt` | When the device first presented another SSH host key than the pinned one. `null` when it does not. |
| `networkId`, `networkName` | Its network. |
| `interfaceCount`, `neighborCount` | How many interfaces and neighbors it has. |
| `endpointCount` | Endpoints learned on its access ports, when its network collects them. |
| `firstSeenAt`, `lastSeenAt`, `lastPolledAt` | When it was first seen, last seen, and last polled. |
| `staleSince` | When the device went [stale](discovery.md#stale-devices), or `null`. |
| `cloudResourceId`, `cloudAccount`, `cloudRegion` | For a cloud resource. See [Cloud resources](#cloud-resources). |

### Read one device

One device, with its interfaces, neighbors, routing peers, and links:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" http://127.0.0.1:8790/api/devices/12
```

| Field | What it holds |
| --- | --- |
| `device` | The [device fields](#device-fields). |
| `cloud` | The provider's details for a [cloud resource](#cloud-resources). `null` for a polled device. |
| `interfaces` | Its [interfaces](#interface-fields). |
| `vlans` | The switch's [VLANs](discovery.md#vlans) as `{id, name}`, by ID. `name` is empty when the switch gives none. |
| `neighbors` | Its [CDP and LLDP neighbors](#neighbor-fields). |
| `routingPeers` | Its [OSPF, BGP, EIGRP, and IS-IS peers](#routing-peer-fields). |
| `redundancy` | Its [gateway groups, firewall pair, and MLAG pair](#redundancy-fields). |
| `ipsecTunnels` | Its [IPsec tunnels](#device-tunnel-fields), with this device as `a`. |
| `spanningTree` | Its place in the [spanning tree](#spanning-tree-fields), or `null` for none. |
| `accessPointCount`, `accessPointsDown` | For a wireless controller, how many [access points](#access-point-fields) it manages, and how many of them are down. |
| `virtualMachineCount`, `virtualMachinesDown` | For a [virtualization host](virtualization.md), how many [virtual machines](#virtual-machine-fields) it has, and how many of them are off. |
| `links` | The [lines NerdGram draws](#link-fields). |
| `nerdgramConnections` | How many NerdGram connections that are on draw the device's network, as its own diagram or in a combined one. No NerdGram is asked. |
| `componentCount` | How many parts the device's [hardware](discovery.md#hardware) lists. |
| `configCount`, `configBackups` | How many [configuration backups](discovery.md#configuration-backups) the device keeps, and whether its network takes them. |

#### Interface fields

An interface also has its `ifIndex`, `name`, `descr`, `alias`, `type`, `mtu`, `speedMbps`, `mac`, `adminStatus`, and `operStatus`.

| Field | What it holds |
| --- | --- |
| `ipv4`, `ipv6` | Lists of `{address, prefix}`. |
| `vrf` | The VRF, or for a cloud subnet its VPC. Empty for the default table or when there is none. |
| `memberOf` | The port-channel the interface is a member of. Empty when none. |
| `switchport` | `null` on a routed port, or one the device did not place in a VLAN. Otherwise `{mode, accessVlan, nativeVlan, trunkVlans}`. |

In `switchport`, `mode` is one of:

- `access`: `accessVlan` is the port's VLAN.
- `trunk`: `nativeVlan` is the untagged VLAN, or `null` when none is. `trunkVlans` is a list of VLAN IDs, or `null` when the trunk carries every VLAN.

#### Neighbor fields

| Field | What it holds |
| --- | --- |
| `protocol`, `source` | `cdp` or `lldp`, read over `snmp` or `ssh`. |
| `localInterface` | The device's own interface. |
| `remoteName`, `remoteInterface`, `remotePlatform`, `remoteChassisId`, `remoteCapabilities` | What the neighbor reported about itself. |
| `remoteIp`, `remoteIpSource` | Its address and where that came from. The source is empty when the neighbor reported it, and `arp` or `dns` when NerdPoll found it. |
| `knownDeviceId` | Set when NerdPoll polled the neighbor. |
| `accessPoint` | What a wireless controller says of the neighbor, when it is one of its [access points](discovery.md#access-points): `{controllerId, controllerName}` and the [access point fields](#access-point-fields). `null` otherwise. |
| `virtualMachine` | The virtual machine the neighbor is, by its MAC address, and its host: `{name, kind, hostId, hostName}`. `kind` is `vm` or `container`. `null` otherwise. |
| `identified` | What the neighbor was [identified as](features.md#unknown-hosts), when NerdPoll does not poll it: the [identified fields](#identified-fields). `null` otherwise. |

#### Routing peer fields

| Field | What it holds |
| --- | --- |
| `protocol` | `ospf`, `bgp`, `eigrp`, or `isis`. OSPFv2 and OSPFv3 are both `ospf`: a peer whose address is not IPv4 is OSPFv3. |
| `source` | `snmp` or `ssh`. For a cloud gateway's or router's BGP session, `aws`, `azure`, or `gcp`. |
| `localInterface`, `localAddress`, `remoteAddress` | The two ends of the session. |
| `remoteId` | The peer's router ID, or for IS-IS its system ID. |
| `localId` | The device's own BGP identifier or OSPF router ID for the session. Empty when the source does not say. |
| `remoteAs`, `state`, `up` | The peer's AS number (for EIGRP, the AS both share), the session's state, and whether it is up. |
| `vrf` | The VRF the session is in. Empty for the default table and for a cloud session. |
| `knownDeviceId` | The device at the other end, when NerdPoll holds it. |

NerdPoll finds `knownDeviceId` like this:

- **By address:** the device at the peer's address. For a peer in a VRF, it is the one device that holds the address in that VRF or in no VRF.
- **By hybrid link:** for a [hybrid link](cloud.md#hybrid-links), the device at the other end of the session. A link-local IPv4 address names a device only this way.
- **By router ID:** a peer with no address, or with a link-local IPv6 one (an OSPFv3 neighbor), names the device whose own sessions report its router ID. Failing that, it names the device that holds that router ID as an address. See [IPv6 routing peers](discovery.md#ipv6-routing-peers).

#### Redundancy fields

Each group or pair the device is in. See [Redundancy](discovery.md#redundancy).

| Field | What it holds |
| --- | --- |
| `kind` | `hsrp`, `vrrp`, `ha` for a firewall pair, or `mlag` for two switches that act as one. |
| `interface`, `group` | The interface and the group number. Empty and `null` for a firewall pair. For an MLAG pair, the peer link and the domain's number. An Arista domain has a name instead, so `group` is `null` and `mode` is `domain <name>`. |
| `addresses` | The shared addresses. Empty when the device does not list them. |
| `role`, `state` | `active` or `standby`, or empty when it is neither, does not say, or is in an MLAG pair. `state` is the vendor's own word: `Primary`, `Secondary`, or `No peer` in an MLAG pair. |
| `priority` | The device's priority, or `null`. |
| `unit` | `primary` or `secondary` on a Cisco ASA or FTD. Empty otherwise. |
| `mode` | How a firewall pair works, such as `active-passive`, or `vPC`. Empty otherwise. |
| `ports` | The port-channels an MLAG pair shares, by name. |
| `members` | The other members NerdPoll polls: `{deviceId, name, interface, role, state}`. |
| `others` | Members NerdPoll holds no device for, as far as the device names them: `{name, serial, address, state}`. |

#### Spanning tree fields

What a switch says of its [spanning tree](discovery.md#spanning-tree).

| Field | What it holds |
| --- | --- |
| `bridgeMac`, `isRoot` | The switch's own bridge address, and whether it is the root. |
| `root` | `{mac, priority, deviceId, name}`. `deviceId` is `null` and `name` empty when no device in the network has the address, or several do. |
| `rootCost`, `rootPort` | The cost of the way to the root (or `null`), and the port toward it. Empty on the root. |
| `blocked` | The ports that are up and do not forward: `{interface, state}`. `state` is `blocking` or `broken`. |

#### Access point fields

`GET /api/devices/:id/access-points` answers `{items}`, by name. Each has:

| Field | What it holds |
| --- | --- |
| `name`, `model`, `serial`, `osVersion`, `location` | What the controller says of it. Empty when it does not say. |
| `mac`, `ethernetMac` | The address the controller lists it by, and its Ethernet port's when the controller gives it. |
| `ip` | Its IP address. |
| `status` | `up` or `down`, or empty when the controller does not say. |

#### Virtual machine fields

`GET /api/devices/:id/virtual-machines` answers `{items}`: the virtual machines and containers on a [virtualization host](virtualization.md), by name. Each has:

| Field | What it holds |
| --- | --- |
| `id` | The same in every scan, on whichever host it runs. |
| `name`, `kind` | Its name in vCenter or Proxmox VE, and `vm` or `container`. |
| `status` | `up`, `down` when it is off or paused, or empty when the product does not say. |
| `guestOs`, `hostName` | Its operating system, and the name it gives itself. Empty when unknown. |
| `interfaces` | Its network cards: `{name, mac, ips, network, vlan}`. `network` is the port group or bridge. `vlan` is 0 without a VLAN. |
| `deviceId` | The device, when NerdPoll also polls the virtual machine. `null` otherwise. |

#### Link fields

| Field | What it holds |
| --- | --- |
| `kind` | `cloud`, `cdp`, `lldp`, `ipsec`, `ospf`, `bgp`, `eigrp`, `isis`, `mac`, or `subnet`. |
| `inferred`, `label` | Whether the link is inferred, and its label. |
| `localInterface`, `remoteName`, `remoteInterface` | The two ends. |
| `remoteDeviceId` | The far device, or `null` for one NerdPoll did not poll. Set for a device in another network that a [hybrid link](cloud.md#hybrid-links) reaches. |
| `members` | For a port-channel link, the member ports as `localInterface` and `remoteInterface` pairs. Empty otherwise. |

#### Cloud resources

A resource read from a cloud account has these fields on `device`:

| Field | What it holds |
| --- | --- |
| `polledVia` | `aws`, `azure`, or `gcp`. |
| `cloudResourceId` | The provider's ID of the resource. |
| `cloudAccount` | The AWS account, Azure subscription, or GCP project. |
| `cloudRegion` | The AWS region, Azure location, or GCP region or zone. |
| `managementIp` | Empty, unless the resource has one (an instance). |

`cloud` is `{facts, routes}`. `facts` is a map of what the provider reports. Each route has `table`, `destination`, `target`, and `state`.

### Export the inventory

The inventory as CSV, with the same filters as the list:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" -o devices.csv 'http://127.0.0.1:8790/api/devices/export.csv?status=up'
```

### Start and follow a scan

Start a scan of network 3 (a `scan` or `admin` token), then follow it:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" -X POST http://127.0.0.1:8790/api/networks/3/scan
```

The answer is `202` with `{"run":{...},"alreadyRunning":false}`. If that network is already scanning, the answer is `200`, `alreadyRunning` is `true`, and `run` is the scan in progress. Read the run, and its log, by its `id`:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" http://127.0.0.1:8790/api/scans/41
```

Poll every few seconds until `run.status` is `completed`, `failed`, or `cancelled`.

| Field of `run` | What it holds |
| --- | --- |
| `status` | `queued`, `running`, `completed`, `failed`, or `cancelled`. |
| `changeCount` | How many changes the scan found since the scan before. `null` while the scan runs, and for a run from before change history. |
| `changeSummary` | Those changes in words, such as `1 device found, 1 link lost`. Empty when there were none. |
| `networkKind` | `devices`, `unifi`, `meraki`, `mist`, `aruba_central`, `catalyst_center`, `vcenter`, `proxmox`, `aws`, `azure`, or `gcp`. |
| `hostsTotal`, `hostsDone` | Addresses for a network of devices, sites or organizations for a controller, datacenters for vCenter, nodes for Proxmox VE, regions for AWS, subscriptions for Azure, and projects for GCP. |
| `devicesFound` | Devices found. For a cloud network, resources. |
| `resumes` | How many times the run resumed after NerdPoll restarted. |

### See what changed

What changed in network 3 in the last 24 hours, links only:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" "http://127.0.0.1:8790/api/changes?networkId=3&kind=link_gained,link_lost&since=$(date -u -d '24 hours ago' +%Y-%m-%dT%H:%M:%SZ)"
```

The answer has `items`, `total`, `page`, `pageSize`, `counts`, and `summary`. `counts` is how many of each kind match, such as `{"link_lost":1}`. `summary` says the same in words, as the scan log has it.

Items are newest first. The changes of one scan are in the order it found them. See [Change history](discovery.md#change-history).

| Field | What it holds |
| --- | --- |
| `id`, `at` | The change, and when it was found. |
| `networkId`, `networkName` | The network. |
| `source` | What found it: `scan` (a discovery scan), `crypto` (a crypto scan), or `check` (a check against a NerdGram cable map or IP plan). |
| `runId` | The scan run, for `scan`. `null` once the run is pruned from scan history. |
| `cryptoScanId` | The crypto scan, for `crypto`. `null` once it is pruned. |
| `deviceId`, `deviceName` | The device. `deviceId` is `null` once the device is deleted. |
| `otherDeviceId` | The device at a link's far end, when NerdPoll holds it. |
| `kind` | One of the kinds below. |
| `subject` | The interface, link, or routing peer. |
| `before`, `after` | The value before and after. |
| `description` | The change in words. |
| `configBackups` | For `config_changed`: `{from, to}`, the IDs of the two backups to [compare](#routes). Otherwise `null`. |

| Changes to | Kinds |
| --- | --- |
| Devices | `device_found`, `device_moved`, `device_removed`, `device_status`, `device_stale`, `device_seen_again`, `os_changed`, `serial_changed`, `host_key_changed` |
| Interfaces | `interface_added`, `interface_removed`, `interface_status`, `interface_addresses` |
| Links | `link_gained`, `link_lost`, `hybrid_link_gained`, `hybrid_link_lost` |
| Routing peers | `peer_up`, `peer_down` |
| [Redundancy](discovery.md#redundancy) | `redundancy_changed` |
| [Spanning tree](discovery.md#spanning-tree) | `spanning_tree_changed`. `subject` is the port, or empty for another root. |
| Hardware | `component_added`, `component_removed`, `component_replaced` |
| Configuration | `config_changed` |
| Cryptography | `crypto_endpoint_new`, `crypto_endpoint_gone`, `crypto_certificate_changed` |
| Plans | `cabling_differs`, `cabling_cleared`, `ipplan_differs`, `ipplan_cleared` |

- **[Hardware](discovery.md#hardware) changes:** `subject` is the part's name. `before` and `after` are its model and serial number.
- **`host_key_changed`:** the device presented another SSH host key than the one stored. It is recorded once, until the stored key is forgotten or presented again. `before` and `after` are empty: a change names no key.
- **`config_changed`:** a newer [configuration backup](discovery.md#configuration-backups). `subject` is `configuration`. `before` names the backup before, such as `backup 12`. `after` names the new one with the lines added and removed, such as `backup 15 (+3 −1 lines)`. Neither ever holds a line of the configuration.
- **Cryptography:** `subject` is the endpoint, such as `192.0.2.10:443`. `after` says what it is or was.
- **Plans:** `subject` is the port, the address, or the VLAN. The difference in words is in `after` when it was found, and in `before` when it was cleared.

### Translate an OID

Look up an OID name, or the OID of a name:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" 'http://127.0.0.1:8790/api/mibs/translate?oid=1.3.6.1.2.1.1.5.0'
```

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" 'http://127.0.0.1:8790/api/mibs/translate?name=SNMPv2-MIB::sysName'
```

The answers are `{"oid":"1.3.6.1.2.1.1.5.0","name":"SNMPv2-MIB::sysName.0"}` and `{"name":"SNMPv2-MIB::sysName","oid":"1.3.6.1.2.1.1.5"}`.

- A name can leave out its module: `?name=sysName`.
- A name can end in an instance: `?name=sysName.0` gives `1.3.6.1.2.1.1.5.0`.
- When nothing matches, `name` or `oid` is `null`.

### Send a network to NerdGram

Send one network to a NerdGram connection now (an `admin` token):

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" -H 'Content-Type: application/json' -d '{"networkId":3}' http://127.0.0.1:8790/api/nerdgram/1/sync
```

Without `networkId`, every network the connection sends is sent. The answer lists one result per diagram in `results`. See [Sync results](#sync-results).

A NerdGram failure does not fail the call. It shows as `"ok":false` with the reason in `message`, as **Test** does.

### Read every page from Python

This needs only Python 3 and its standard library. It lists every device's name, address, and version.

```python
import json
import os
import urllib.error
import urllib.request

BASE = "http://127.0.0.1:8790/api"


def get(path):
    request = urllib.request.Request(BASE + path, headers={"Authorization": f"Bearer {os.environ['NERDPOLL_TOKEN']}"})
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        raise SystemExit(f"{path}: {error.code} {json.load(error)['error']}")


def every(path, size=200):
    page, seen = 1, 0
    while True:
        answer = get(f"{path}{'&' if '?' in path else '?'}page={page}&pageSize={size}")
        yield from answer["items"]
        seen += len(answer["items"])
        if not answer["items"] or seen >= answer["total"]:
            return
        page += 1


for device in every("/devices?status=up"):
    print(device["name"], device["managementIp"], device["osVersion"], sep="\t")
```

## Topology

A whole network in one call: its devices, every interface, the links NerdPoll draws between them, routing peers, VLANs, hardware, and, when you ask, endpoints. A script, a CMDB, or a monitoring system can read the network without calling each device.

It is the same data the device pages and NerdGram's diagrams come from, with the same link rules. The format is NerdPoll's own and does not change with NerdGram's. See [Using NerdPoll with other tools](integrations.md).

One network (any token role):

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" http://127.0.0.1:8790/api/networks/3/topology
```

Several networks as one document, for example a WAN and the AWS account it connects to:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" 'http://127.0.0.1:8790/api/topology?networkIds=3,4'
```

In a document of several networks:

- A device is listed once.
- A [hybrid link](cloud.md#hybrid-links) or a neighbor link between two of the networks ends on the device itself.
- A link to a device in a network you did not ask for keeps that device at the edge, named in `external` with its `deviceId`.

### Topology options

Both routes take these query parameters:

| Parameter | Values | What it does |
| --- | --- | --- |
| `omitStale` | `true` or `false` (default) | Leaves [stale devices](discovery.md#stale-devices) out, with their interfaces, routing peers, VLANs, and links. `leftOutStale` says how many. |
| `endpoints` | `true` or `false` (default) | Adds `endpoints`: the hosts learned on switches' access ports, for networks that [collect them](discovery.md#endpoints). |
| `overlay` | `none` (default), `changes`, `crypto`, or `plans` | Adds `overlay`, the summary the [Map's overlays](features.md#overlays) draw. `none` adds nothing, so the plain document costs nothing more. |
| `since` | `last` (default), `24h`, `7d`, or an ISO 8601 date or time | With `overlay=changes`, the window. `last` is each network's most recent finished scan. |

- **`omitStale`:** a link to a stale device that is left out becomes a link to a neighbor at the edge, as in a NerdGram diagram. The network's own **Leave stale devices out of outputs** does not apply here: a script asks for it with `omitStale=true`.
- **`endpoints`:** leave it off unless you need it. A large campus can have tens of thousands.

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" 'http://127.0.0.1:8790/api/networks/3/topology?overlay=changes&since=7d' | jq '.overlay.devices'
```

### Overlay fields

With `overlay=changes`, `overlay` is `{ kind, since, from, devices, links, removed, total, truncated }`:

| Field | What it holds |
| --- | --- |
| `from` | When the window starts. `null` for `last`. |
| `devices` | Each device that changed: `{ deviceId, state, count, kinds, latestAt }`. `state` is `new` (found or moved in) or `changed`. `kinds` counts its changes by [kind](#see-what-changed). |
| `links` | Each link gained or lost between two devices NerdPoll knew before: `{ deviceId, otherDeviceId, subject, state, at }`. The latest change to each link wins. |
| `links[].subject` | The link as on the Changes page, the first end's interface first. |
| `links[].otherDeviceId` | The far device. `null` for a neighbor NerdPoll did not poll. |
| `removed` | Each device ageing removed in the window and not back by name: `{ name, networkId, at, was }`. |
| `total`, `truncated` | Every change in the window. The overlay reads at most the newest 20,000; `truncated` is `true` when it left older ones out. |

With `overlay=crypto`, `overlay` is `{ kind, devices }`. A device with no endpoint and no finding is not listed. Each device is `{ deviceId, endpoints, worst, counts, keyExchange, postQuantumReady }`:

| Field | What it holds |
| --- | --- |
| `endpoints` | How many crypto endpoints are at an address [only this device holds](crypto.md#which-device-an-address-belongs-to). `0`: no crypto scan read it. |
| `worst` | Its worst finding's severity, or `null`. |
| `counts` | Its findings by severity: the same as `GET /api/crypto/findings?deviceId=`, what discovery knows included. |
| `keyExchange` | How many endpoints agreed a key exchange, and how many of those were post-quantum. |
| `postQuantumReady` | Whether every one of them was post-quantum. |

With `overlay=plans`, `overlay` is `{ kind, devices, links, checkedNetworkIds, withoutDevice }`. It counts what [`GET /api/checks`](#plan-difference-fields) lists:

| Field | What it holds |
| --- | --- |
| `devices` | Each device with a difference: `{ deviceId, count, kinds }`. `kinds` counts them by kind. |
| `links` | Each port whose cabling differs: `{ deviceId, interface, message }`. |
| `checkedNetworkIds` | The networks drawn that a check covered. |
| `withoutDevice` | How many differences name no device NerdPoll has. |

### Topology fields

The document is JSON. Fields are never removed or renamed within one `schemaVersion`. New fields can be added, so ignore fields you do not know.

| Field | What it holds |
| --- | --- |
| `format` | Always `nerdpoll.topology`. |
| `schemaVersion` | `1`. A change that removes or renames a field raises it. |
| `generatedAt` | When NerdPoll built the document, in ISO 8601. |
| `networks` | The networks asked for, in that order: `{id, name, kind, nerdgram}`. `kind` is `devices`, `unifi`, `meraki`, `mist`, `aruba_central`, `catalyst_center`, `vcenter`, `proxmox`, `aws`, `azure`, or `gcp`. |
| `devices` | One per device, by name. See [Topology devices](#topology-devices). |
| `interfaces` | Every interface of every device, not only those with an address or a link. See [Topology interfaces](#topology-interfaces). |
| `links` | One per link, each listed once. See [Topology links](#topology-links). |
| `routingPeers` | `deviceId`, then the [routing peer fields](#routing-peer-fields) of a device. |
| `redundancyGroups` | Each [gateway group, firewall pair, and MLAG pair](discovery.md#redundancy) once: `{kind, group, addresses, mode, members, others}`. A member is `{deviceId, name, interface, role, state, priority, unit, ports}`. The fields are those of [a device's](#redundancy-fields). Added within schema version 1. |
| `spanningTree` | `deviceId`, then the [spanning tree fields](#spanning-tree-fields). Added within schema version 1. |
| `accessPoints` | `deviceId`, the wireless controller, then the [access point fields](#access-point-fields). Added within schema version 1. |
| `virtualMachines` | `deviceId`, the [virtualization host](virtualization.md), then the [virtual machine fields](#virtual-machine-fields), with `knownDeviceId` for the virtual machine as a device of its own. Added within schema version 1. |
| `vlans` | Each switch's VLANs: `{deviceId, id, name}`. |
| `components` | Each device's [hardware](discovery.md#hardware), in ENTITY-MIB order: `deviceId`, then the [hardware fields](#hardware-fields). |
| `endpoints` | Only with `endpoints=true`: `{deviceId, interface, vlan, mac, ips, firstSeenAt, lastSeenAt}`, by device and then by port. |
| `overlay` | Only with `overlay=changes`, `overlay=crypto`, or `overlay=plans`. See [Overlay fields](#overlay-fields). |
| `leftOutStale` | How many stale devices `omitStale=true` left out. `0` otherwise. |

#### Topology devices

Each device has these fields, as in the [device list](#device-fields):

- **Identity:** `id`, `networkId`, `name`, `managementIp`, `hostname`.
- **What it is:** `vendor`, `platform`, `osVersion`, `model`, `serial`, `role`, `site`.
- **State:** `status` (`up`, `reachable`, or `unreachable`), `firstSeenAt`, `lastSeenAt`, `staleSince` (or `null`).
- **Redundancy:** `redundancy`, in words, such as `HSRP active` or `HA standby`. Empty for none.
- **How it was read:** `polledVia` (`snmp`, `ssh`, `gnmi`, `unifi`, `meraki`, `mist`, `aruba_central`, `catalyst_center`, `vcenter`, `proxmox`, `aws`, `azure`, or `gcp`).
- **Cloud:** `cloudResourceId`, `cloudAccount`, `cloudRegion`. Empty for a polled device.

Networks and devices also have `nerdgram`, so an app can link to the drawing. It has one `{connection, path, url}` for each [diagram NerdGram holds](nerdgram.md#links-back-to-nerdgram) that draws the network, from each connection that is on. It was added within schema version 1.

- The network's own diagram comes first, then each combined diagram it is in, by connection name. `[]` when no diagram draws it.
- `path` is where NerdGram holds the diagram.
- `url` opens it there. It is `null` for anyone but an administrator. An HTTP feed, which an administrator set up, always carries it.

#### Topology interfaces

Each interface has:

- `deviceId`, `name`, `description`, `speedMbps` (or `null`), `mac`, `adminStatus`, `operStatus`.
- `ipv4`, `ipv6`, `vrf`, `memberOf`, and `switchport`, as on a [device's page](#interface-fields).

#### Topology links

| Field | What it holds |
| --- | --- |
| `kind` | `cloud`, `cdp`, `lldp`, `ipsec`, `ospf`, `bgp`, `eigrp`, `isis`, `mac`, `subnet`, or `port`. |
| `inferred` | `true` for routing, MAC address, shared-subnet, and `port` links, which NerdGram draws dashed. |
| `label` | The link's label. |
| `a` | The first end: `{deviceId, interface}`. |
| `b` | The far end: `{deviceId, interface, external}`. |
| `links[].b.external` | `null` when `b.deviceId` is a device in this document. Otherwise `b.deviceId` is `null` and `external` names the far end: `{name, platform, role, address, deviceId}`. |
| `members` | For a port-channel, its member ports as `{a, b}` pairs. Empty otherwise. |
| `blocked` | The ends whose switch blocks the link by [spanning tree](discovery.md#spanning-tree): `a`, `b`, or both. Empty for a link that forwards. Added within schema version 1. |

The `deviceId` in `external` is set for a device NerdPoll holds in a network not in this document. It is `null` for a neighbor NerdPoll did not poll.

**Identified hosts.** While **Draw identified hosts** is on, hosts NerdPoll does not poll and [a person named](features.md#unknown-hosts) are marked:

- `external` has `identified` with what the host is. The field is absent otherwise.
- A link of kind `port` joins an identified host to the switch port it was learned on. Its `external` has only `address` and `identified`.

Both were added within schema version 1.

#### Identified fields

| Field | What it holds |
| --- | --- |
| `name` | Its name in an IP plan, or the maker and product in one line, else the operating system or the type. |
| `type` | `server`, `storage`, `printer`, `camera`, `phone`, and the other types of an [unknown host](#unknown-host-fields). |
| `role` | The role NerdPoll draws that type with. |
| `vendor`, `product`, `operatingSystem` | The parts of the name. Empty when not known. |
| `source` | What named it: `ai` (a model, accepted by a person), `person`, or `plan` (an IP plan of NerdGram). |
| `by` | The same in words, such as `named by admin`. A [feed](#feed-fields) says `named by hand`, without the user. |

A short example, trimmed to one link:

```json
{
  "format": "nerdpoll.topology",
  "schemaVersion": 1,
  "generatedAt": "2026-01-01T12:00:00.000Z",
  "networks": [{ "id": 3, "name": "HQ campus", "kind": "devices" }],
  "devices": [
    { "id": 7, "networkId": 3, "name": "core1.example.com", "managementIp": "192.0.2.1", "vendor": "Cisco", "status": "up", "staleSince": null },
    { "id": 9, "networkId": 3, "name": "dist1.example.com", "managementIp": "192.0.2.11", "vendor": "Arista Networks", "status": "up", "staleSince": null }
  ],
  "interfaces": [{ "deviceId": 7, "name": "TenGigabitEthernet1/1/1", "ipv4": [{ "address": "192.0.2.1", "prefix": 24 }], "memberOf": "" }],
  "links": [
    {
      "kind": "lldp",
      "inferred": false,
      "label": "",
      "a": { "deviceId": 7, "interface": "TenGigabitEthernet1/1/1" },
      "b": { "deviceId": 9, "interface": "Ethernet1", "external": null },
      "members": []
    }
  ],
  "routingPeers": [],
  "vlans": [],
  "leftOutStale": 0
}
```

The example leaves out fields to stay short. Every device, interface, and routing peer has every field listed above.

### Reading a topology

- Join `links[].a.deviceId` and `links[].b.deviceId` to `devices[].id`. A link is listed once, from one end: to list a device's links, take those where it is `a` or `b`.
- The document is built from what NerdPoll has stored, not by asking devices again. It is as current as the last scan. `devices[].lastSeenAt` says when each device last answered.
- It holds no credential, community, or secret, and no SSH host key. A viewer token is enough to read it.
- It can be large: every interface of every device. Fetch it after a scan rather than in a tight loop.
- [Webhooks](webhooks.md) tell you when a scan found changes. An [HTTP feed](integrations.md#push-the-topology-after-each-scan) posts the document to your app after each scan.

## Requests and responses

- Request and response bodies are JSON (UTF-8). A request with a body must send `Content-Type: application/json`; anything else is refused with `415`.
- The largest body is 3 MB, and 20 MB for an [imported CBOM](cbom.md#from-a-pipeline).
- Unknown fields in a body or query are refused with `400`, naming the field, so a typo fails loudly instead of being ignored: `networkid: Unknown field. Check its spelling: fields are case-sensitive.`
- Requests that change something are refused with `403` (`Cross-site requests are not allowed.`) when they come from another site in a browser. A script that sends no `Origin` header, such as `curl`, is not affected. A script that sends one must send NerdPoll's own address.
- Times are ISO 8601 in UTC, such as `2026-12-18T09:30:00.000Z`.
- Responses are never cached (`Cache-Control: no-store`).
- An export of devices, interfaces, endpoints, scans, changes, crypto data, or the audit log holds at most 100,000 rows.

### Answers

Unless its row says otherwise, a route answers like this:

| Call | Answer |
| --- | --- |
| A list | `{items}`, and the [page fields](#pages) when it is paged. |
| Create | `201` with the new item under its name, such as `{"network":{...}}`. |
| Change | `200` with the changed item under its name. |
| Delete | `{"ok":true}`. |

An item's name is what it is: `user`, `credential`, `mib`, `network`, `device`, `webhook`, `feed`, `snapshot`, `import`, `settings`, or `policy`. It is `consumer` for a NerdGram connection and `connection` for a NetBox one.

### Errors

An error answers with a status code and a body like `{"error":"Network not found.","code":"not_found"}`. The `error` text is meant for people and may change. Use `code` in scripts.

Some errors add `details`:

- A validation error lists every field it refused: `{"fields":[{"field":"targets","message":"..."}]}`.
- A target, exclusion, or port list that cannot be read gives the lines: `{"lines":[...]}`.

| Code | Status | Meaning |
| --- | --- | --- |
| `invalid` | 400 | The body or query did not pass validation. The message names the field. |
| `unauthorized` | 401 | Not signed in, the session ended, or the API token is not valid. |
| `mfa_required` | 401 | The two-factor code was wrong. Send another. |
| `forbidden` | 403 | The role does not allow this, the route is one an [API token cannot reach](#what-a-token-cannot-do), or the request came from another site. |
| `password_change_required` | 403 | The account must change its password first. |
| `mfa_setup_required` | 403 | The built-in admin must set up two-factor sign-in first. |
| `not_found` | 404 | No such item, or no such API route. |
| `conflict` | 409 | The change clashes with the current state: a name already in use, the last administrator, a scan that is not running, or a stored secret that the current key cannot read. |
| `not_master` | 409 | This NerdPoll is a slave or the HA master of a [cluster](distributed.md): make the change on its master. |
| `https_required` | 403 | The request came over plain HTTP, and this NerdPoll takes [HTTPS](https.md) only. |
| `too_large` | 413 | The body is over 3 MB (20 MB for an imported CBOM), or an import file is over its own limit. |
| `unsupported_media` | 415 | The body is not `application/json`. |
| `rate_limited` | 429 | Too many attempts, or too many bad API tokens. Wait for `Retry-After` seconds. |
| `upstream` | 502 | NerdGram, NetBox, the identity provider, or a cluster's master could not be reached, or refused. The message says why. |
| `internal` | 500 | Something went wrong on the server. The server log has the details; the answer never does. |

### Rate limits

| What | Limit |
| --- | --- |
| Sign-in | 20 attempts a minute from one address, and 10 for one user name. |
| Wrong passwords | 5 lock the account, as in the web app. A locked account gets the same `401` as a wrong password. |
| Codes for an API token or a join token | 5 attempts a minute for each administrator and address. The sixth answers `429`. |
| Bad API tokens | 30 a minute from one address. More answer `429` for a minute. |

A `429` answer has a `Retry-After` header in seconds, unless it is NerdGram that is [busy](#diagram-pictures).

### Pages

Lists that can grow take `page` (from 1) and `pageSize`, and answer with `items`, `total`, `page`, and `pageSize`. The device list adds `pages`. Ask for the next page until `page * pageSize` reaches `total`.

| List | `pageSize` | Default |
| --- | --- | --- |
| Most lists | 5 to 200 | 25 |
| Crypto findings | 5 to 500 | 50 |
| Scan logs | 10 to 500 | 100 |

### Changing an item

`PUT` replaces the whole item, as the forms do. A field you leave out goes back to its default, not to what was stored. Read the item first, then send your change and every field you want to keep. Send only fields the route takes: others in the answer, such as `id`, are refused as unknown.

These keep the stored value when you leave them out:

| Item | What it keeps |
| --- | --- |
| A network | Its crypto settings (`cryptoAllowed`, `cryptoUdp`, and the crypto port and schedule fields), its gNMI settings, and `pollNodes`. |
| A credential set | Its secrets, `description`, and the user name, certificates, TLS name, and `plaintext` of a `gnmi` set. A controller's set keeps its secret only while its `url` stays the same. |
| A NerdGram connection | Its `token`. |
| A webhook or an HTTP feed | Its `url` and `secret`. An empty value keeps them too. |
| A NetBox connection | Its `url` and `token`. An empty value keeps them too. |
| Single sign-on settings | `clientSecret`. |
| A profile, a user, the scan settings, or your crypto policy | Every field. |

A network's or a credential set's `kind` cannot change.

### Secrets

No answer ever contains a stored secret. It says only whether one is set:

| Item | What the answer has |
| --- | --- |
| A credential set | `has`, such as `{"secret":true}` or `{"authKey":true,"privKey":true}`. |
| A NerdGram or NetBox connection | `hasToken`. |
| A webhook or an HTTP feed | `hasSecret`, and only the origin of its address. |
| Single sign-on settings | `hasClientSecret`. |

When you change a credential, a secret field you leave out keeps its value, `null` clears it, and a string replaces it.

### What the API does not do

| Left out | Do this instead |
| --- | --- |
| Backups, checking a backup, and changing the encryption key | Run the commands in [Data and backups](data-and-backups.md) on NerdPoll's own host. They need its files. |
| Environment variables, such as the port and the data folder | Set them where NerdPoll starts. See [Configuration](configuration.md). |
| Calls from a web page on another site | Call from a server. NerdPoll sends no CORS headers and refuses a cross-site change. |
| Events sent to you | Use [webhooks](webhooks.md) or an [HTTP feed](integrations.md#push-the-topology-after-each-scan). |

## Routes

**Who** is who may call the route:

| Who | With a session | With an API token |
| --- | --- | --- |
| *anyone* | No sign-in needed | No token needed |
| *user* | Any signed-in user | Any token role |
| *scan* | Administrators, and viewers and operators when **Settings & outputs** allows them to scan | A `scan` or `admin` token |
| *operator* | Operators and administrators | An `admin` token |
| *admin* | Administrators | An `admin` token |

A token never reaches the routes in [What a token cannot do](#what-a-token-cannot-do), whatever **Who** says.

The bodies of the create and change routes are the same as the forms in the web app send. The schemas are in these files:

- `server/src/routes.ts` and `server/src/settings/store.ts`
- `server/src/credentials/routes.ts` and `server/src/mibs/routes.ts`
- `server/src/users/routes.ts`, `server/src/tokens/routes.ts`, and `server/src/auth/oidcStore.ts`
- `server/src/crypto/routes.ts` and `server/src/crypto/cbomRoutes.ts`
- `server/src/ai/routes.ts` and `server/src/acceptances/routes.ts`
- `server/src/webhooks/routes.ts`, `server/src/consumers/feedRoutes.ts`, `server/src/consumers/integrationRoutes.ts`, and `server/src/consumers/netboxRoutes.ts`
- `server/src/cluster/routes.ts` and `server/src/agent/routes.ts`
- `server/src/https/routes.ts`

### Status and dashboard

| Method and path | Who | What it does |
| --- | --- | --- |
| `GET /api/health` | anyone | `{"ok":true,"name":"NerdPoll1337","version":...,"install":...,"active":...,"role":...}`. See [Health fields](#health-fields). |
| `GET /api/health/active` | anyone | For a load balancer in front of both masters: `200` with `{"ok":true,"active":true}` on a NerdPoll that is in charge, `503` with `false` on an HA master and on a slave. |
| `GET /api/openapi.json` | user | This API as an [OpenAPI 3.1 document](#the-openapi-document). |
| `GET /api/about` | user | Version, [code name](releases.md#code-names) (empty when the release has none), git commit, and install type. |
| `GET /api/metrics` | user | Prometheus metrics in the text format 0.0.4, not JSON: scans, devices, NerdGram and NetBox syncs, feed deliveries, cloud reads, crypto, and the process. See [Monitoring](monitoring.md). |
| `GET /api/dashboard` | user | Counts, recent scans, each output's last result, and what needs attention. See [Dashboard fields](#dashboard-fields). |

#### Health fields

- `role` is `standalone`, or in a [cluster](distributed.md) `master`, `standby` (the HA master), or `slave`.
- `active` is `false` on the HA master and the slaves of a cluster.

#### Dashboard fields

Each output has its id, name, whether it is on, and the time and status of its last result:

- `consumers`: NerdGram connections, with their last sync.
- `feeds`: HTTP feeds, with their last delivery. Never the address.
- `netbox`: NetBox outputs, with their last sync. Never the address or token.

`attention` is the [Needs attention](features.md#needs-attention) card:

| Field | What it is |
| --- | --- |
| `lines` | `{id, count}` for each thing above zero, as below. |
| `notChecked` | What was never looked at: `discovery`, `crypto`, or `plans`. A missing line says nothing about those. |
| `expiringDays` | The expiry warning that `certificates` counts by. |
| `changes` | `{total, summary}`: what `GET /api/changes?latest=true` lists. |

| Line | The same count as |
| --- | --- |
| `findings` | `GET /api/crypto/findings?severity=critical,high` |
| `certificates` | `GET /api/crypto/certificates?expiresBefore=`, with the time `expiringDays` from now |
| `hostKeys` | `GET /api/devices?hostKeyChanged=true` |
| `plans` | `GET /api/checks` |
| `configRules` | `GET /api/configs/rules/results` |
| `stale` | `GET /api/devices?stale=true` |
| `scans` | `GET /api/scans?status=failed&latest=true` |
| `outputs` | The outputs above that are on, with a last result of `failed` or `partial`. Administrators only. |
| `names` | `GET /api/ai/hosts?status=suggested`, while AI identification is on. Administrators only. |

`findings`, `plans`, `configRules`, and `names` are worked out again only after something stored changed. While a large inventory changes all the time, as in a scan, they can be up to half a minute old.

### MCP server

| Method and path | Who | What it does |
| --- | --- | --- |
| `POST /api/mcp` | user | The [MCP server](mcp.md): one JSON-RPC message over Streamable HTTP. `403` while it is off. `?groups=` at `initialize` [narrows the tools](mcp.md#ask-for-fewer-tools). |
| `DELETE /api/mcp` | user | Ends the MCP session named by the `Mcp-Session-Id` header, which must be one this caller opened. `204`. |
| `GET /api/mcp/tools` | user | Every tool: name, title, group, who may use it, whether it changes something, and description. It answers while the server is off. |
| `GET /api/mcp` | user | `405`: the MCP server opens no event stream. |

A message is `initialize`, `ping`, `tools/list`, `tools/call`, or a notification. [Protocol](mcp.md#protocol) has the details.

### Sign-in and profile

An API token reaches only `GET /api/auth/me` here.

| Method and path | Who | What it does |
| --- | --- | --- |
| `POST /api/auth/login` | anyone | `{username, password}`. Starts a session, or asks for a code. |
| `POST /api/auth/mfa` | anyone | `{code}`: a six-digit code or a recovery code, after `login`. Answers `{user, recoveryCodesLeft}`. |
| `POST /api/auth/logout` | anyone | Ends this session, if there is one, and any half-finished two-factor sign-in. |
| `GET /api/auth/oidc` | anyone | Whether [single sign-on](users.md#single-sign-on) is on: `{enabled, name, localSignIn}`. The sign-in page reads it. |
| `GET /api/auth/oidc/start` | anyone | Begins a [single sign-on](#single-sign-on-routes): a `302` to the identity provider, or to `/?sso=off` when single sign-on is off. |
| `GET /api/auth/oidc/callback` | anyone | Where the provider sends the browser back. Signs the user in and answers `302` to `/`, or to `/?sso=<reason>` on a [refusal](#single-sign-on-routes). |
| `GET /api/auth/me` | user | The signed-in user, and `node`, what this NerdPoll is in a cluster. See [Who am I](#who-am-i). |
| `GET /api/profile` | user | Your profile: `{user, recoveryCodesLeft}`. |
| `PUT /api/profile` | user | Change your name, user name, email, phone, or notes. |
| `POST /api/profile/password` | user | `{currentPassword, newPassword}`. The new password must differ from the current one. Signs out your other sessions. |
| `POST /api/profile/mfa/setup` | user | `{password}`: starts two-factor setup. Answers with the secret and its `otpauth://` URI. |
| `POST /api/profile/mfa/enable` | user | `{code}`: confirms setup. Answers with recovery codes and signs out your other sessions. |
| `POST /api/profile/mfa/disable` | user | `{password, code}`: turns two-factor sign-in off. Refused (`403`) for the built-in admin. |
| `GET /api/profile/sessions` | user | Your sessions. |
| `POST /api/profile/sessions/revoke-others` | user | Signs out your other sessions. |

#### Who am I

`GET /api/auth/me` answers:

- `user`: the signed-in user. With an API token, the administrator who made it.
- `node`: `{role}`, one of `standalone`, `master`, `standby` (the HA master), or `slave`. The last two also have `master`, the master's name. See [Distributed nodes](distributed.md).
- `token`, with an API token only: `{name, prefix, role, expiresAt}`.

#### Single sign-on routes

- **`localSignIn`** is `everyone`, or `builtin` when only the built-in admin may sign in with a password.
- **Start:** the redirect carries the state, nonce, and PKCE challenge of this sign-in. A cookie binds it to this browser.
- **Callback:** NerdPoll checks the state and the ID token before it signs the user in.
- **Refusals:** the reason is `off`, `expired`, `provider`, `unavailable`, `failed`, `no_access`, `disabled`, or `conflict`. A refused callback is in the audit log as `auth.oidc_failed`, unless its reason is `off` or there were too many attempts.

### Users and tokens

An API token reaches none of these routes.

| Method and path | Who | What it does |
| --- | --- | --- |
| `GET /api/users` | admin | All users. |
| `GET /api/users/export.csv` | admin | Users as a [CSV file](features.md#exports): name, contact, role, and state. No password, MFA secret, or recovery code. |
| `GET /api/users/:id` | admin | One user. |
| `POST /api/users` | admin | Create a user from the [user fields](#user-fields). |
| `PUT /api/users/:id` | admin | Change a user's profile, role, or `disabled` state. |
| `POST /api/users/:id/password` | admin | `{password?}`: [set a user's password](#user-fields), sign them out everywhere, and unlock them. |
| `POST /api/users/:id/mfa/reset` | admin | Turn off a user's two-factor sign-in and sign them out everywhere. The built-in admin must set it up again at its next sign-in. |
| `POST /api/users/:id/unlock` | admin | End a lockout. |
| `DELETE /api/users/:id` | admin | Delete a user, and the API tokens they made. Not the built-in admin, not yourself. |
| `GET /api/tokens` | admin | API tokens, newest first, with their [token fields](#token-fields). Never the token itself. |
| `POST /api/tokens` | admin | `{name, role, expiresInDays?, code}`: [make a token](#token-fields). Answers `201` with `{token, secret}`: `secret` is the token, shown this once. |
| `DELETE /api/tokens/:id` | admin | Delete an API token. It stops working at once. |

#### User fields

| Field | Default | What it is |
| --- | --- | --- |
| `username` | Required | 3 to 64 letters, digits, dots, dashes, or underscores. Unique. |
| `role` | Required | `admin`, `operator`, or `user` for a viewer. |
| `firstName`, `lastName` | Empty | At most 100 characters each. |
| `email`, `phone`, `notes` | Empty | `notes` holds at most 4,000 characters. |
| `password` | Made by NerdPoll | Must meet the [password rules](users.md#passwords). |
| `mustChangePassword` | `true` | Whether the user must change `password` at first sign-in. |

Without `password`, NerdPoll makes one and answers it once as `temporaryPassword`. The user must then change it at first sign-in, whatever `mustChangePassword` says.

`POST /api/users/:id/password` works the same way. The user must always change the new password at next sign-in.

#### Token fields

Each token in the list has `id`, `name`, `prefix`, `role`, `createdBy`, `createdAt`, `expiresAt`, `expired`, `lastUsedAt`, `lastUsedIp`, and `useCount`.

To make one, send:

| Field | Default | What it is |
| --- | --- | --- |
| `name` | Required | Unique, at most 80 characters. |
| `role` | Required | `viewer`, `scan`, or `admin`. See [Token roles](#token-roles). |
| `expiresInDays` | 90 | 1 to 365. |
| `code` | Required | A current six-digit code from your authenticator app. A wrong one answers `400`, and the sixth in a minute `429`. |

It needs two-factor sign-in turned on, and answers `403` without it. NerdPoll holds at most 100 tokens.

### Credentials

| Method and path | Who | What it does |
| --- | --- | --- |
| `GET /api/credentials` | user | Credential sets. Viewers get id, name, kind, and description only. |
| `GET /api/credentials/export.csv` | admin | Credential sets as a [CSV file](features.md#exports). See [Credential export](#credential-export). |
| `GET /api/credentials/:id` | admin | One credential set, without secrets. |
| `POST /api/credentials` | admin | Create a set from the [credential fields](#credential-fields). |
| `PUT /api/credentials/:id` | admin | Change a set. Its `kind` cannot change. |
| `DELETE /api/credentials/:id` | admin | Delete a set. `409` while a network uses it. |
| `POST /api/credentials/:id/test` | admin | `{host, port?, node?}`: [try the credential](#test-a-credential) against one device. |

#### Credential fields

Every set has a `name` (at most 80 characters), a `kind`, and an optional `description`. The other fields depend on `kind`:

| `kind` | Fields | Secrets |
| --- | --- | --- |
| `snmp_v2c` | None | `secrets.secret`, the community string |
| `snmp_v3` | `username`, `snmpLevel`, `authProtocol`, `privProtocol`, and an optional `context` | `secrets.authKey`, `secrets.privKey` |
| `ssh` | `username` | `secrets.secret` (the password), `secrets.privateKey`, or both, and `secrets.passphrase` |
| `gnmi` | See [gNMI credentials](#gnmi-credentials) | `secrets.secret`, `secrets.privateKey`, `secrets.passphrase` |
| `unifi` | `url`, and optional `caCertificate` and `tlsServerName`. See [Controller credentials](#controller-credentials) | `secrets.secret`, the API key |
| `meraki` | `url` | `secrets.secret`, the API key |
| `mist` | `url` | `secrets.secret`, the API token |
| `aruba_central` | `url` and `username` (the client ID) | `secrets.secret`, the client secret |
| `catalyst_center` | `url`, `username`, and optional `caCertificate` and `tlsServerName` | `secrets.secret`, the password |
| `vcenter` | `url`, `username`, and optional `caCertificate` and `tlsServerName` | `secrets.secret`, the password |
| `proxmox` | `url`, `username` (the token ID, as `user@realm!name`), and optional `caCertificate` and `tlsServerName` | `secrets.secret`, the token secret |
| `aws` | `username` (the access key ID) and an optional `roleArn` | `secrets.secret` (the secret access key) and an optional `secrets.externalId` |
| `azure` | `tenantId` (the directory ID), `username` (the application ID), and an optional `cloud` | `secrets.secret`, the client secret |
| `gcp` | None | `secrets.secret`, the whole service account key file, as text |

- **SNMPv3:** `snmpLevel` is `noAuthNoPriv`, `authNoPriv`, or `authPriv`.
  - `authProtocol` is `md5`, `sha`, `sha224`, `sha256`, `sha384`, or `sha512`.
  - `privProtocol` is `des`, `aes`, `aes256b`, or `aes256r`.
  - Each key has at least 8 characters.
- **AWS:** an external ID is used only with a role.
- **Azure:** both IDs, the directory (tenant) ID and the application (client) ID, are GUIDs, returned lowercase. `cloud` is `public` (the default), `usgovernment`, or `china`. Changing it needs `secrets.secret` again.
- **GCP:** NerdPoll keeps the file's `client_email` (returned as `username`), its `project_id` (returned as `projectId`), and its private key, and drops the rest. Saving a set without `secrets.secret` keeps the stored key.

#### gNMI credentials

A `gnmi` set needs a user name and password, a client certificate and key, or both.

| Field | What it is |
| --- | --- |
| `username`, `secrets.secret` | The user name and its password. |
| `caCertificate` | Optional PEM: the CA that signed the devices' certificates. Without it, NerdPoll uses the system's trusted roots. |
| `clientCertificate` | Optional PEM: the client certificate for mutual TLS. |
| `secrets.privateKey`, `secrets.passphrase` | The client key for mutual TLS, and its passphrase. NerdPoll checks the key against `clientCertificate`. |
| `tlsServerName` | Optional: the name in the devices' certificates, when they hold a name rather than each device's address. |
| `plaintext` | `false` by default. Refused with a CA or client certificate. |

The set is returned with `gnmi`: `{caCertificate, clientCertificate, tlsServerName, plaintext}`. The certificates are public. The key is only reported in `has.privateKey`.

#### Controller credentials

For the [network controllers](controllers.md) and the [virtualization products](virtualization.md):

| Field | What it is |
| --- | --- |
| `url` | `https://`, a host, and a port when it is not 443. For `meraki`, `mist`, and `aruba_central`, one of the maker's API addresses. By default `https://api.meraki.com`, `https://api.mist.com`, or `https://us1.api.central.arubanetworks.com`. An address that is not one is refused, with the list. |
| `caCertificate` | Only for `unifi`, `catalyst_center`, `vcenter`, and `proxmox`. Optional PEM: the server's certificate, or the CA that signed it. Without it, NerdPoll uses the system's trusted roots. |
| `tlsServerName` | Only for `unifi`, `catalyst_center`, `vcenter`, and `proxmox`. Optional: the name in the certificate, when it is not the host in `url`. |

The set is returned with `controller`: `{url, caCertificate, tlsServerName}`. A `PUT` that changes `url` needs `secrets.secret` again: NerdPoll sends a stored secret to no other address.

#### Test a credential

The answer is `{ok, message, details}`. A device that does not answer shows as `"ok":false`, not as an error.

| Field | What it is |
| --- | --- |
| `host` | The device's address or host name. Not needed for a controller or cloud credential. |
| `port` | Optional: the port to try. A `gnmi` set uses 9339 by default. |
| `node` | Optional: the [cluster](distributed.md) node to do it from, an id from `GET /api/cluster` or `master`. Left out, the NerdPoll that is asked. `400` when that node is not online. |

What each kind does:

- **`gnmi`:** asks the device for its gNMI capabilities and returns the version, encodings, and models in `details`.
- **`unifi`, `meraki`, `mist`, `aruba_central`, `catalyst_center`:** takes `{}`, and lists the sites or organizations the credential can read.
- **`aws`:** takes `{}` and signs in to AWS.
- **`azure`:** takes `{}`, signs in to Azure, and returns the subscriptions it can read in `details`, by name.
- **`gcp`:** takes `{}`, signs in to GCP, and counts the VPC networks in the key's project.

#### Credential use

An administrator's `GET /api/credentials` also has, for each set:

| Field | What it is |
| --- | --- |
| `usedBy` | The networks that list it. |
| `deviceCount` | How many devices last answered to it, or cloud resources or controller devices read with it: the total of `GET /api/devices?credentialId=`. |
| `protection` | For SNMP: `{rating, detail, advice}`, as [what discovery knows](#what-discovery-knows) rates a device that answers to it. `rating` is `current`, `weak`, or `unprotected`. `null` for the other kinds. |

`GET /api/devices/:id` has `credentials`, the sets the device last answered to. In `GET /api/crypto/findings` and `GET /api/crypto/known`, `credential` is the SNMP set a row is about. Each is `{id, name}`, with a `kind` on the device. A viewer gets `[]` and `null`.

#### Credential export

For each set, the file has:

- its name and kind, an SNMPv3 or SSH user name, and the SNMPv3 protocols;
- whether a secret is set (`secretSet`);
- the networks that use it, how many devices last answered to it (`deviceCount`), and its rating (`protection`).

It never has a secret, or a cloud key, account, or tenant.

### MIBs

| Method and path | Who | What it does |
| --- | --- | --- |
| `GET /api/mibs` | user | `{items, modules}`: the imported MIB files, and every loaded module's name. See [MIB fields](#mib-fields). |
| `GET /api/mibs/vendors` | user | The vendor table used for identification. `module` and `given` are set on a vendor named by an imported MIB. |
| `PUT /api/mibs/vendors/:enterprise` | operator | Name a vendor known only from a MIB: `{name}`. An empty name goes back to the MIB's. `409` for a vendor NerdPoll knows itself. |
| `GET /api/mibs/translate` | user | `?oid=` or `?name=`. See [Translate an OID](#translate-an-oid). |
| `GET /api/mibs/archive` | user | The imported files as a `.zip`. `?ids=1,2` gives only those. |
| `GET /api/mibs/:id/source` | user | The text of an imported MIB. |
| `POST /api/mibs` | operator | Import a MIB: `{fileName, source, replace}`, at most 8 MB. `409` when its module is imported already, unless `replace` is `true`. |
| `POST /api/mibs/check` | operator | What importing files would do: `{files: [{fileName, source}]}`. Stores nothing. See [Import MIB files](#import-mib-files). |
| `POST /api/mibs/import` | operator | Import files, all or none, in place of those with the same modules: `{files: [{fileName, source}]}`. |
| `POST /api/mibs/impact` | operator | What deleting MIBs takes away: `{ids}`. Deletes nothing. |
| `POST /api/mibs/delete` | operator | Delete several MIBs, all or none: `{ids}`. |
| `DELETE /api/mibs/:id` | operator | Delete an imported MIB. MIBs that build on it stay, and list what they miss. |

#### MIB fields

| Field | What it is |
| --- | --- |
| `id`, `moduleName`, `fileName` | The MIB. A file with several modules has all their names in `moduleName`. |
| `size`, `lastUpdated`, `objectCount` | The file's bytes, the date it gives itself (or `""`), and how many objects it names |
| `importedBy`, `createdAt` | Who imported it, and when |
| `enterprise`, `vendor` | The vendor its objects belong to. `null` and `""` for a standard module. |
| `imports` | The modules it takes something from, data types included |
| `missing` | `[{module, names}]`: the modules that are not loaded, and how many of its names wait for each. Empty when it is complete. |
| `devices` | How many devices get their model or vendor from it |
| `loaded`, `error` | `false`, with why, when the stored file cannot be read |

#### Import MIB files

`POST /api/mibs/check` answers `{items}`, one for each file, in order:

| Field | What it is |
| --- | --- |
| `status` | `new`, `newer`, `older`, or `changed` (against the imported one, by the dates in the files), `same`, `builtIn`, or `unreadable` |
| `error`, `line` | Why it cannot be read, and the line, or `null` |
| `modules`, `objects`, `lastUpdated`, `size` | What the file holds |
| `replaces` | The imported MIBs it would take the place of |
| `missing` | As in [MIB fields](#mib-fields), with the other files in the request counted as there |

`POST /api/mibs/import` answers `{items, devices}`: the MIBs, and the ids of the devices that got a model or vendor name. `POST /api/mibs` answers `{mib, devices}`. A request holds up to 500 files and 12 MB. The order of files and requests does not matter: names that wait for a module complete when it arrives.

### Networks

| Method and path | Who | What it does |
| --- | --- | --- |
| `GET /api/networks` | user | All networks. |
| `GET /api/networks/export.csv` | user | Every network as a [CSV file](features.md#exports): its kind, site, targets, credentials by name, schedule, last run, device count, and crypto settings. |
| `GET /api/networks/:id` | user | One network: its [network fields](#network-fields) and its [state](#network-state). |
| `GET /api/networks/:id/topology` | user | The network's devices, interfaces, links, routing peers, and VLANs in one [topology document](#topology), with the [topology options](#topology-options). |
| `POST /api/networks/validate-targets` | user | Counts the addresses in `targets`, lists lines it cannot read, and [estimates the scan's time](#estimate-a-scan). |
| `POST /api/networks` | admin | Create a network from the [network fields](#network-fields). |
| `POST /api/networks/import/preview` | admin | `{csv}`: plans an [import](features.md#import-networks) of a CSV file and changes nothing. See [Import networks](#import-networks). |
| `POST /api/networks/import` | admin | `{csv}`: carries out the import. Deletes nothing. |
| `POST /api/networks/import/netbox/preview` | admin | Plans a network for each site of a [NetBox connection](integrations.md#import-networks-from-netbox). Writes nothing. See [Import from NetBox](#import-from-netbox). |
| `POST /api/networks/import/netbox` | admin | The same body: carries out that import. |
| `PUT /api/networks/:id` | admin | Change a network. Its `kind` cannot change. See [What a change does](#what-a-change-does). |
| `DELETE /api/networks/:id` | admin | Delete a network. Its devices stay. Its crypto inventory and its scan runs, with their logs, go. Its change history stays, without the network's name. |
| `POST /api/networks/:id/scan` | scan | Start a scan. Answers `202`, or `200` with `alreadyRunning: true` and the scan in progress. |
| `POST /api/networks/crypto-estimate` | admin | [The estimate](crypto.md#the-estimate) on the network form, before it is saved. See [Estimate a crypto scan](#estimate-a-crypto-scan). |
| `GET /api/networks/:id/crypto-plan` | user | What a [crypto scan](crypto.md#run-a-crypto-scan) would scan, or why it cannot run. See [Estimate a crypto scan](#estimate-a-crypto-scan). |
| `POST /api/networks/:id/crypto-scan` | admin | Start a crypto scan of `{"scope": "all"}` (the default) or `{"scope": "devices"}`. Answers `202`, or `200` with the one already queued or running. Needs **Allow crypto scans** on the network. |

#### Network fields

These fields are the body of `POST` and `PUT`. Every network takes:

| Field | Default | What it sets |
| --- | --- | --- |
| `name` | Required | Unique, at most 80 characters. |
| `kind` | `devices` | `devices`, `unifi`, `meraki`, `mist`, `aruba_central`, `catalyst_center`, `vcenter`, `proxmox`, `aws`, `azure`, or `gcp`. |
| `description`, `site` | Empty | At most 1,000 and 80 characters. |
| `scheduleEnabled`, `scheduleMinutes` | `false`, 1440 | Scan on a schedule, every 15 to 43,200 minutes. |
| `staleAfterDays` | 0 (off) | Days before a device that does not answer is [stale](discovery.md#stale-devices): 1 to 3650. |
| `removeAfterDays` | 0 (off) | Days before it is removed: 1 to 3650. With both on, it must be larger than `staleAfterDays`. |
| `omitStale` | `false` | **Leave stale devices out of outputs**. Needs `staleAfterDays`. |

With `omitStale`, NerdGram diagrams and HTTP feeds leave stale devices out. A NetBox sync leaves them as they are.

#### Fields of a network of devices

A `devices` network needs `targets` and at least one way to read a device:

- At least one id in `snmpCredentialIds`.
- `sshDiscovery: true` with at least one id in `sshCredentialIds`.
- gNMI on, with at least one id in `gnmiCredentialIds`.

| Field | Default | What it sets |
| --- | --- | --- |
| `targets` | Required | The addresses to scan, one per line. See [Targets and exclusions](discovery.md#targets-and-exclusions). |
| `exclusions` | Empty | Addresses never to scan. |
| `snmpCredentialIds` | `[]` | SNMP sets, tried in order. At most 20. |
| `snmpPort`, `snmpTimeoutMs`, `snmpRetries` | 161, 2000, 1 | The port, 250 to 30,000 ms, and 0 to 5 retries. |
| `concurrency` | 32 | Addresses read at once, 1 to 256. |
| `sshCredentialIds` | `[]` | SSH sets, tried in order. At most 20. |
| `sshDiscovery` | `false` | [Discover devices over SSH](discovery.md#ssh-discovery). |
| `sshMode` | `off` | [Collect neighbors over SSH](discovery.md#ssh-neighbor-collection): `off`, `fallback` (when SNMP finds none), or `always`. |
| `collectEndpoints` | `false` | Read the switches' forwarding tables for the hosts on their access ports, over SNMP, SSH, or gNMI. |
| `configBackups` | `false` | [Back up each device's configuration](discovery.md#configuration-backups) over SSH on every scan. Needs an SSH credential. |
| `crawlNeighbors`, `crawlScope`, `crawlDepth` | `false`, empty, 2 | [Also poll neighbors](discovery.md#neighbor-crawl), within which addresses, and 1 to 5 hops away. |

#### gNMI, message, and node fields

A `PUT` that leaves one of these out keeps it as it was. See [gNMI polling](discovery.md#gnmi-polling).

| Field | Default | What it sets |
| --- | --- | --- |
| `gnmiMode` | `off` | `off`, `fallback` (gNMI for devices that do not answer SNMP), or `prefer` (gNMI before SNMP). Any other kind of network refuses all but `off`. |
| `gnmiPort` | 9339 | 1 to 65535. |
| `gnmiCredentialIds` | `[]` | `gnmi` sets, tried in order. At least one unless `gnmiMode` is `off`. |
| `rescanOnMessages` | `false` | Scan a device again when it sends a [trap or a syslog message](discovery.md#device-messages) about a change. |
| `pollNodes` | `["master"]` | Which [nodes of a cluster](distributed.md#choose-which-nodes-poll-a-network) poll the network. |

With gNMI on, a network may have no SNMP credential.

`pollNodes` holds node ids from `GET /api/cluster`, `master` for the master, or `all` on its own. It has no effect on a NerdPoll that is in no cluster. It is `[]` when the only node was removed.

#### Fields of a controller or cloud network

| Field | What it sets |
| --- | --- |
| `cloudCredentialId` | Required: a credential set of the network's own `kind`. |
| `cloudScope` | What to read, one per line. |
| `includeInstances` | Only for a cloud network: also read instances. `false` by default. |
| `collectEndpoints` | Only for a network controller: also store the wired hosts it lists. `false` by default. |

| `kind` | `cloudScope` | `includeInstances` adds |
| --- | --- | --- |
| `unifi` | Site names, or empty for every site. | |
| `meraki` | Organizations, or `Organization / Network`, or empty for all the key can read. | |
| `mist` | Organizations, or `Organization / Site`, or empty for all the token can read. | |
| `aruba_central` | Site names, `No site`, or empty for everything. | |
| `catalyst_center` | Sites as `Area/Building/Floor`, each with everything below it, `No site`, or empty for everything. | |
| `vcenter` | Datacenter names, or empty for every one the user can read. | |
| `proxmox` | Node names, or empty for every node of the cluster. | |
| `aws` | Regions. At least one. | EC2 instances |
| `azure` | Subscription IDs, or empty for every subscription the credential can read. | Virtual machines |
| `gcp` | Project IDs. At least one. Returned lowercase. | VM instances |

#### Crypto scan fields

These are for a network of devices. A controller or cloud network cannot turn on `cryptoAllowed`, `cryptoUdp`, or a crypto schedule. A `PUT` that leaves one out keeps it as it was.

| Field | Default | What it sets |
| --- | --- | --- |
| `cryptoAllowed` | `false` | `true` confirms you are authorized to run [crypto scans](crypto.md) of the network, and records who and when. `false` stops them and their schedule. |
| `cryptoUdp` | `false` | Also [probe UDP](crypto.md#udp-ike-dtls-and-quic). |
| `cryptoPortTier` | `default` | Which [ports](crypto.md#choose-the-ports) to try: `default`, `extended`, `custom`, or `all`. |
| `cryptoCustomPorts` | Empty | With `custom`, the ports and ranges, such as `8000-8100, 9999`. |
| `cryptoScheduleEnabled` | `false` | Run crypto scans on a [schedule](crypto.md#scheduled-crypto-scans). Needs crypto scans allowed. |
| `cryptoScheduleMinutes` | 10080 | 60 to 43,200. The form offers 6 hours to 30 days. |
| `cryptoScheduleScope` | `devices` | `devices` (the discovered devices) or `all` (every target address). |

#### Network state

A network also answers with:

- `deviceCount`, `lastRun`, `lastRunAt`, and `nextRunAt`.
- `cryptoAuthorizedBy`, `cryptoAuthorizedAt`, `cryptoLastRunAt`, and `cryptoNextRunAt`.
- `netboxSite`: `{connectionId, siteId}` for a network [imported from NetBox](features.md#import-networks), else `null`.

#### What a change does

- **`collectEndpoints` turned off** deletes the network's endpoints.
- **`configBackups` turned off** keeps the backups already taken.
- **A longer `staleAfterDays`, or 0,** takes the stale mark off the devices it no longer covers. It never removes a device.
- **`cryptoAllowed: false`** also cancels a crypto scan under way.

#### Estimate a scan

`POST /api/networks/validate-targets` takes `targets`, and the form's other values for the estimate:

| Field | Default | What it is |
| --- | --- | --- |
| `targets` | Required | The targets, as the form has them. |
| `exclusions` | Empty | The exclusions. |
| `snmpCredentials` | 1 | How many SNMP credentials are ticked. |
| `snmpTimeoutMs`, `snmpRetries`, `concurrency` | 2000, 1, 32 | As the [network fields](#fields-of-a-network-of-devices). |

It answers `{hostCount, errors, estimate}`. `estimate` is `null` when a line cannot be read. Otherwise it has:

- `addresses`: the targets less the exclusions.
- `perAddressSeconds`: what an address that answers nothing costs.
- `seconds`: the most a scan should take when nothing answers.
- `secondsAtMax`: the same at 256 at once.

See [How long a scan takes](discovery.md#how-long-a-scan-takes).

#### Estimate a crypto scan

`POST /api/networks/crypto-estimate` takes `{targets, exclusions, portTier, customPorts, udp}`, for a form not yet saved. It counts a crypto scan of every target address.

`GET /api/networks/:id/crypto-plan` counts one of a saved network. Its query can try another choice:

| Parameter | Default | What it counts |
| --- | --- | --- |
| `scope` | `all` | `?scope=all`, every target address, or `devices`, the discovered devices. |
| `portTier`, `customPorts` | As saved | Another [port choice](crypto.md#choose-the-ports). |
| `udp` | As saved | `true` or `false`: with [IKE, DTLS, and QUIC](crypto.md#udp-ike-dtls-and-quic) or without. |

Both answer:

| Field | What it holds |
| --- | --- |
| `addresses`, `ports`, `connections` | The addresses, the TCP ports on each, and the connections the scan starts with. |
| `udpPorts`, `datagrams` | With UDP, the UDP ports and about how many datagrams they take. 0 without. |
| `perSecond`, `seconds` | The rate, and how long the connections and datagrams take at it. |
| `error` | Why it cannot be counted or cannot run, or `""`. |
| `tooMany` | The estimate only: `true` past 65,536 addresses. |
| `scope`, `portTier`, `devices`, `nodes` | The plan only. `nodes` names the [cluster](distributed.md) nodes that would run it, and is empty for a NerdPoll that is in none. |

#### Import networks

`csv` is the text of the file, at most 1 MB and 1,000 rows (`413` past either). A file that cannot be read (no `name` column, a column twice, an unclosed quote) answers `400`.

The preview answers the plan, `{rows, counts, ignoredColumns, message}`:

- `rows`: one per network, with the fields below.
- `counts`: each action's count.
- `ignoredColumns`: the header's columns that are not read.

| Field of a row | What it holds |
| --- | --- |
| `line`, `name`, `site` | The line in the file, the network's name, and its site. |
| `action` | `new`, `update`, `unchanged`, `skipped`, or `error`. |
| `reason` | Why it cannot be imported. |
| `changes` | What an update changes. |
| `hostCount` | How many addresses its targets cover. |
| `networkId` | The network it updates. |
| `netboxSite` | The NetBox site, for an import from NetBox. |

The import creates the `new` rows and changes the `update` rows, and leaves out rows with errors. It answers the plan as it was carried out, with `networkId` set. It is audited as `network.import`.

#### Import from NetBox

Both routes take the same body. The sites' prefixes become the networks' targets.

| Field | Default | What it sets |
| --- | --- | --- |
| `connectionId` | Required | The NetBox connection to read. |
| `tag` | Empty | Only sites with this tag (its slug). Empty for every site. |
| `activeOnly` | `true` | Only active sites. |
| `snmpCredentialIds`, `sshCredentialIds` | `[]` | Credentials for new networks. |
| `scheduleEnabled`, `scheduleMinutes` | `false`, 1440 | The schedule for new networks. |

- The preview answers as the CSV preview does. It reads NetBox and writes nothing.
- The import remembers the connection and site of each network it creates or updates, as `netboxSite` on the network. It is audited as `network.import`.
- `502` when NetBox refuses the read. `400` for a tag NetBox does not have.

### Scans and changes

| Method and path | Who | What it does |
| --- | --- | --- |
| `GET /api/scans` | user | Scan runs, newest first. See [Scan filters](#scan-filters). |
| `GET /api/scans/export.csv` | user | Scan runs as a [CSV file](features.md#exports), newest first, at most 100,000. The same filters. |
| `GET /api/scans/:id` | user | One [run](#start-and-follow-a-scan), and `log`: its newest 500 lines, as text. |
| `GET /api/scans/:id/log` | user | A run's [log](features.md#scan-logs), line by line. See [Scan log fields](#scan-log-fields). |
| `GET /api/scans/:id/log.txt` | user | A run's whole log as a text file, `nerdpoll-scan-<id>.log`, one line each with its UTC time. |
| `GET /api/scans/:id/nerdgram` | admin | The [NerdGram baselines](nerdgram.md#baselines-in-nerdgrams-history) the syncs after this scan named. See [Scan baselines](#scan-baselines). |
| `POST /api/scans/:id/cancel` | scan | Cancel a queued or running scan. |
| `GET /api/changes` | user | Change history, newest first, with the [change filters](#change-filters). See [See what changed](#see-what-changed) for the answer. |
| `GET /api/changes/export.csv` | user | The same filters, as CSV, at most 100,000 rows. |
| `GET /api/checks` | user | Every difference from NerdGram's cable maps and IP plans, newest check first, and when each was last checked. See [Plan difference fields](#plan-difference-fields). |
| `GET /api/checks/export.csv` | user | The same filters, as a [CSV file](features.md#exports). |
| `POST /api/acceptances` | admin | Accept a crypto finding, a plan difference, or a broken configuration rule, with a reason. See [Accepted findings](#accepted-findings). |
| `DELETE /api/acceptances/:id` | admin | Stop accepting it. It counts again at once. |

#### Scan filters

| Parameter | What it matches |
| --- | --- |
| `networkId` | One network. |
| `status` | `queued`, `running`, `completed`, `failed`, or `cancelled`. |
| `latest` | `true`: only each network's last finished scan. With `status=failed`, the networks whose last scan failed. |

#### Plan difference fields

`GET /api/checks` answers `{ items, total, page, pageSize, withoutDevice, checks }`. The filters are:

| Filter | What it keeps |
| --- | --- |
| `networkId`, `site`, `deviceId` | One network, one [site](#site-vendor-and-the-other-shared-filters), or one device. |
| `check` | `cabling` or `ipplan`. |
| `kind` | One or more [cabling](nerdgram.md#what-the-findings-mean) or [plan](nerdgram.md#what-the-plan-findings-mean) kinds, separated by commas. Without it: every difference. `unseen` and `unnamed` are no differences, so they come only when you ask. |
| `plan` | The path of one cable map or plan. |
| `accepted` | `true`: only [accepted](#accepted-findings) differences. `any`: those too. Without it, or `false`: they are left out. |

Each of `items` has:

| Field | What it holds |
| --- | --- |
| `key` | What stays the same while the difference stands. |
| `accepted` | [Who accepted it](#accepted-findings), or `null`. |
| `check`, `kind` | Which check found it, and what it is. |
| `deviceId`, `device`, `site`, `networkId`, `networkName` | The device. `deviceId` is `null` when NerdPoll has no such device. |
| `subject` | The port, address, or VLAN. |
| `planned`, `found`, `message` | What the plan says, what NerdPoll found, and both in a sentence. `planned` and `found` are `""` for a plan last checked by an older NerdPoll. |
| `plan`, `planName`, `planUrl` | The cable map or plan. `planUrl` is for an administrator, and `null` for anyone else. |
| `diagrams` | Each diagram whose check found it: `{ consumerName, networkId, networkName, path }`. |
| `checkedAt` | When it was last found. |

`checks` has one entry per diagram and plan: the diagram, the plan, `checkedAt`, `attemptedAt`, `error`, `matched`, `differences`, `unseen`, `more`, the findings past the 500 that are kept, and `accepted`, how many of its differences are accepted.

#### Accepted findings

A crypto finding, a plan difference, and a broken configuration rule each have a `key`, and `accepted`: `null`, or `{ id, reason, until, by, at }`. `until` is the last day, in UTC, or `null` for no end.

`POST /api/acceptances` takes `{ "source", "key", "reason", "until" }`:

| Field | What it holds |
| --- | --- |
| `source` | `crypto` for a [crypto finding](crypto.md#accept-a-finding), `check` for a [plan difference](nerdgram.md#the-checks-page), or `config` for a device that [breaks a configuration rule](configurations.md#accept-a-device-that-breaks-a-rule). |
| `key` | The finding's `key`, as its list gives it. `404` when the finding is gone. |
| `reason` | Why, up to 500 characters. |
| `until` | A date from today on, or `null`. |

It answers `201` with `{accepted}`. Accepting a finding again gives it the new reason and last day.

#### Scan log fields

Crypto scan logs answer the same way.

| Parameter | What it does |
| --- | --- |
| `q` | Searches the text. |
| `problems=true` | Keeps the problems. |
| `page`, `pageSize` | Pages the lines: 100 by default, 10 to 500. |
| `last=true` | Gives the newest page. |

| Field | What it holds |
| --- | --- |
| `items` | The lines: `n` (the line's number), `at`, `text`, and `problem`. `problem` is `true` for a line that reports a failure, a timeout, or something not read. |
| `total` | Lines that match. |
| `lines`, `dropped` | Lines kept, and lines not kept. |

#### Scan baselines

`items` has one entry per baseline:

| Field | What it holds |
| --- | --- |
| `consumerId`, `consumerName` | The NerdGram connection. |
| `networkName`, `combined`, `path`, `url` | The diagram. |
| `baseline` | The baseline: `name`, `createdAt`. |
| `previous` | The baseline before it, or `null` for the first. |
| `diff` | NerdGram's comparison of the two: `counts` of nodes and links added, removed, and changed, and `summary` lines. `null` for the first. |
| `error` | Why NerdGram's comparison could not be read, or `""`. |

#### Change filters

| Parameter | What it keeps |
| --- | --- |
| `networkId`, `runId` | The changes of one network, or of one scan run. |
| `deviceId` | The changes of a device, or with the device at a link's far end. |
| `kind` | One or more [kinds](#see-what-changed), comma-separated. |
| `since`, `until` | A window in ISO 8601. `since` is inclusive, `until` exclusive. |
| `latest=true` | Only each network's most recent finished scan. |

### Devices

| Method and path | Who | What it does |
| --- | --- | --- |
| `GET /api/devices` | user | The inventory, with the [device filters](#device-filters). See [Device fields](#device-fields) for the answer. |
| `GET /api/devices/export.csv` | user | The same filters, as CSV. The last column is `staleSince`. |
| `GET /api/devices/export.json` | user | The same filters, as a JSON file with every field `GET /api/devices` gives. See [Inventory exports](#inventory-exports). |
| `GET /api/devices/interfaces.csv` | user | Every interface of every device the same filters match, as CSV. See [Inventory exports](#inventory-exports). |
| `GET /api/devices/endpoints.csv` | user | Every [endpoint](discovery.md#endpoints) learned on the access ports of every device the same filters match, as CSV. |
| `GET /api/devices/filters` | user | The values in use for the [filters pages share](#site-vendor-and-the-other-shared-filters). |
| `GET /api/devices/:id` | user | One device, with its interfaces, neighbors, routing peers, redundancy, IPsec tunnels, and links. See [Read one device](#read-one-device). |
| `GET /api/devices/:id/export.csv` | user | One table of the device's page as CSV, named by `?table=`. See [Inventory exports](#inventory-exports). |
| `GET /api/devices/:id/nerdgram` | user | [What NerdGram knows about the device](nerdgram.md#nerdgram-facts-on-a-device-page). `?refresh=true` asks again. See [NerdGram facts](#nerdgram-facts). |
| `GET /api/devices/:id/components` | user | `{items}`: the device's [hardware](discovery.md#hardware) from ENTITY-MIB, in ENTITY-MIB order. See [Hardware fields](#hardware-fields). |
| `GET /api/devices/:id/access-points` | user | `{items}`: the [access points](discovery.md#access-points) a wireless controller manages, by name. See [Access point fields](#access-point-fields). |
| `GET /api/devices/:id/virtual-machines` | user | `{items}`: the [virtual machines and containers](virtualization.md#virtual-machines) on a virtualization host, by name. See [Virtual machine fields](#virtual-machine-fields). |
| `GET /api/devices/:id/configs` | user | `{items}`: the device's [configuration backups](discovery.md#configuration-backups), newest first, without their text. See [Configuration backup fields](#configuration-backup-fields). |
| `GET /api/devices/:id/configs/diff` | user | `?from=<backup id>&to=<backup id>`, both of the device: the [changes between the two](#configuration-diff) masked texts. |
| `GET /api/devices/:id/configs/:configId` | user | `{config}`: one backup, and `text`, the configuration with every secret it recognizes shown as `<masked>`. |
| `GET /api/devices/:id/configs/:configId/download` | admin | The configuration as the device printed it, secrets included. See [Configuration download](#configuration-download). |
| `GET /api/devices/:id/endpoints` | user | `{items}`: the hosts learned on the device's access ports, in port order. See [Endpoint fields](#endpoint-fields). |
| `GET /api/interfaces` | user | Interfaces of every device, each with its `device`. See [Interfaces and endpoints of every device](#interfaces-and-endpoints-of-every-device). |
| `GET /api/interfaces/export.csv` | user | The same filters and order, as CSV. See [Inventory exports](#inventory-exports). |
| `GET /api/endpoints` | user | Hosts learned on the access ports of every device, each with its `device`. See [Interfaces and endpoints of every device](#interfaces-and-endpoints-of-every-device). |
| `GET /api/endpoints/export.csv` | user | The same filters and order, as CSV. See [Inventory exports](#inventory-exports). |
| `PATCH /api/devices/:id` | admin | `{role?, site?}`. |
| `POST /api/devices/:id/clear-host-key` | admin | Forget the pinned SSH host key. |
| `DELETE /api/devices/:id` | admin | Delete a device. |

#### Device filters

| Parameter | Values |
| --- | --- |
| `search` | Text to look for. See [Device search](#device-search). |
| `status` | `up`, `reachable`, or `unreachable`. |
| `stale` | `true` or `false`. |
| `networkId` | One network. |
| `site`, `vendor`, `platform`, `osVersion`, `role` | See [the shared filters](#site-vendor-and-the-other-shared-filters). |
| `hostKeyChanged` | `true`: only devices that presented another SSH host key than the one stored. `false`: only the others. |
| `credentialId` | Only devices that last answered to this credential, or cloud resources read with it. Administrators only: `403` for anyone else. |
| `newWithinHours` | Only devices first found within this many hours: 1 to 8760. `24` lists what the dashboard counts as **New in 24 hours**. |
| `sort` | `name`, `ip`, `vendor`, `platform`, `model`, `status`, `lastSeen`, or `network`. |
| `dir` | `asc` (the default) or `desc`. |

#### Site, vendor, and the other shared filters

- `site`, `vendor`, `platform`, `osVersion`, and `role` each match a device's value exactly. `none` finds the devices with no value set.
- `GET /api/devices/filters` answers `{filters}` with the values in use for each: `{values, none}`. `none` is `true` when a device has no value. `?networkId=` keeps to one network, and `?platform=` to one platform's OS versions.
- Changes, plan differences, interfaces, endpoints, and the crypto routes take `site` alone.
- With a `site`, a list leaves out what belongs to no device. `withoutDevice` in the answer counts it, and is `null` without a `site`.

#### Device search

- `search` matches a device's fields, its interfaces, the hosts on its access ports, and its parts' serial numbers. [Search, filters, and sorting](features.md#search-filters-and-sorting) lists them.
- With no `sort`, the order is by name. A device whose name, address, or serial number is exactly the text comes first.
- In `GET /api/devices`, each item has `matched`: `{text, more}` when none of the fields the Devices page shows has the text, otherwise `null`. `text` is the first match, such as `Loopback0 · 198.51.100.7`, and `more` counts the others.
- With a `search`, `found` is `{interfaces, endpoints}`: how many the same search finds in `GET /api/interfaces` and `GET /api/endpoints`, with the same `networkId` and `site`. Otherwise it is `null`.

#### Inventory exports

- **JSON:** `{format: "nerdpoll-devices", schemaVersion: 1, exportedAt, count, devices}`.
- **Interfaces:** the device, its address and network, then the interface's index, name, description, alias, type, states, speed, MTU, MAC, IPv4 and IPv6 addresses, VRF, port-channel, and switch port. The switch port reads `access 10`, `trunk all`, or `trunk 10 20 native 1`.
- **Endpoints:** the device, then the port, VLAN, MAC, IP addresses, and when it was first and last seen.
- **One device's table:** `?table=interfaces`, `neighbors`, `routingPeers`, `links`, `vlans`, `endpoints`, `components`, `redundancy`, `ipsecTunnels`, `accessPoints`, or `virtualMachines`. The file is named for the device and the table. The hardware is `nerdpoll-<device>-hardware.csv`, the IPsec tunnels are `nerdpoll-<device>-ipsec-tunnels.csv`, the access points are `nerdpoll-<device>-access-points.csv`, and the virtual machines are `nerdpoll-<device>-virtual-machines.csv`.

#### Hardware fields

Each part has:

| Field | What it holds |
| --- | --- |
| `index`, `parent`, `position` | Its number, the `index` of the part it sits in (0 for none), and its position there. |
| `class` | `chassis`, `stack`, `module`, `powerSupply`, `fan`, `port` (an optic), or another ENTITY-MIB class. |
| `name`, `descr`, `manufacturer`, `model`, `serial` | What it is. |
| `hardwareRev`, `firmwareRev`, `softwareRev` | Its revisions. |
| `fru` | Whether it can be replaced in the field. `null` when the device does not say. |
| `firstSeenAt`, `lastSeenAt` | When it was first and last seen. |

#### Endpoint fields

Each host is `{interface, vlan, mac, ips, firstSeenAt, lastSeenAt}`. `vlan` is 0 when the switch does not say.

Each also has `virtualMachine` and `identified`, as a [neighbor](#neighbor-fields) has.

#### Interfaces and endpoints of every device

`GET /api/interfaces` and `GET /api/endpoints` answer in [pages](#pages), by device and then in port order unless you give `sort`. Each item has the [interface fields](#interface-fields) or the [endpoint fields](#endpoint-fields), and `device`: `{id, name, managementIp, networkId, networkName}`.

| Parameter | For | Values |
| --- | --- | --- |
| `networkId`, `deviceId` | Both | One network, or one device. |
| `site` | Both | One [site](#site-vendor-and-the-other-shared-filters) of the devices. |
| `dir` | Both | `asc` (the default) or `desc`. |
| `search` | Interfaces | Part of a name, description, alias, VRF, MAC, or IP address. |
| `status` | Interfaces | `up` or `down`: the operational status. |
| `vlan` | Interfaces | 1 to 4094. Access ports in the VLAN, and trunks that carry it. |
| `sort` | Interfaces | `device`, `name`, `description`, `status`, `speed`, `address`, `vrf`, `vlan`, or `memberOf`. |
| `search` | Endpoints | Part of a MAC address, IP address, or port name. |
| `vlan` | Endpoints | A VLAN ID, or 0 for unknown. |
| `seenSince` | Endpoints | An ISO 8601 time with an offset or `Z`. Only hosts seen at or after it. |
| `sort` | Endpoints | `device`, `interface`, `vlan`, `mac`, `ip`, `firstSeen`, or `lastSeen`. |

This finds every port that is down on network 3:

```bash
curl -fsS -H "Authorization: Bearer $NERDPOLL_TOKEN" 'http://127.0.0.1:8790/api/interfaces?networkId=3&status=down&pageSize=200' \
  | jq -r '.items[] | "\(.device.name)\t\(.name)\t\(.alias)"'
```

#### Configuration backup fields

| Field | What it holds |
| --- | --- |
| `id`, `deviceId`, `runId`, `takenAt` | The backup, its device, the scan run that took it, and when. |
| `command` | The command that printed the configuration. |
| `lines`, `bytes` | Its size. |
| `masked` | How many secrets the masked text hides. |
| `added`, `removed` | Lines changed since the backup before. `null` for the first, or for two too different to count. |

A backup of another device answers `404`.

#### Configuration diff

The answer is `{added, removed, tooDifferent, hunks, from, to}`:

- Each hunk is `{fromStart, toStart, lines}`, with three unchanged lines around the changes.
- Each line is `{kind, from, to, text}`. `kind` is `same`, `removed`, or `added`.
- A line's `from` and `to` are its line numbers on each side, `null` on the side it is not on.
- Past 2,000 changed lines, `tooDifferent` is `true` and `hunks` is empty.

#### Configuration download

The answer is `text/plain`, named `nerdpoll-<device>-config-<id>.txt`, with `Cache-Control: no-store`. It writes `config.download` to the audit log with the device and the backup, never its text.

#### NerdGram facts

`items` has one entry for each NerdGram connection that is on and draws the device's network. It is `[]` when none does.

NerdPoll sends NerdGram only the device's short name and its management address, with `GET /api/v1/find`, `/api/v1/racks/content`, and `/api/v1/impact`. It changes nothing there. Every `url` is NerdGram's, and `null` for anyone but an administrator.

| Field | What it holds |
| --- | --- |
| `consumerId`, `consumerName` | The connection. |
| `checkedAt`, `cached` | When NerdGram was asked, and whether this is an answer NerdPoll kept. |
| `error` | Why NerdGram could not be asked, or `""`. |
| `racks` | The rack elevations that name the device. |
| `documents`, `more` | The first 40 documents that hold its name or address, and how many more there are. |

NerdPoll keeps an answer for 5 minutes. `refresh` asks again once 15 seconds have passed.

Each entry in `racks` has:

| Field | What it holds |
| --- | --- |
| `path`, `name`, `url` | The rack elevation. |
| `rows` | The rows that name the device or hold its management address. |
| `ambiguous` | `true` when several rows match and NerdPoll did not pick one. |
| `impact` | NerdGram's impact report for the one row. `null` when ambiguous. |
| `impactUrl`, `error` | The report in NerdGram, and why it could not be read, or `""`. |

- **A row** has `id`, `name`, `rack`, `position`, `heightU`, `face`, `role`, `manufacturer`, `model`, `serial`, `assetTag`, `status`, `mgmtAddress`, `power`, and `impactUrl`. Each entry in `power` has `psu`, `pdu`, and `outlet`.
- **An impact report** has `totals`, `notes`, and the first 25 `devices`, `circuits`, and `cabling`. `totals` has `power`, `powerDown`, `devices`, `circuits`, `cabling`, `addresses`, and `documents`.

Each entry in `documents` has:

| Field | What it holds |
| --- | --- |
| `kind` | `diagram`, `cablemap`, `circuits`, `runbook`, `racks`, or `ipplan`. |
| `path`, `name`, `url` | The document. |
| `by` | What found it: `name`, `address`, or both. |
| `matches`, `more` | Up to 5 matches (`where`, `field`, `value`, `row`), and how many more there are. |

### Subnets and VLANs

From what is stored: no request asks a device. See [Subnets and VLANs](features.md#subnets-and-vlans).

| Method and path | Who | What it does |
| --- | --- | --- |
| `GET /api/subnets` | user | The subnets on interfaces, by network and VRF. See [Subnet fields](#subnet-fields). |
| `GET /api/subnets/export.csv` | user | The same filters, as a [CSV file](features.md#exports). |
| `GET /api/subnets/addresses` | user | One subnet's addresses seen in use, and the ranges nothing was seen in. |
| `GET /api/vlans` | user | The VLANs of each network. See [VLAN and duplicate address fields](#vlan-and-duplicate-address-fields). |
| `GET /api/vlans/export.csv` | user | The same filters, as a CSV file. |
| `GET /api/duplicate-addresses` | user | Addresses that more than one device has on an interface, in one network and VRF. |
| `GET /api/duplicate-addresses/export.csv` | user | The same filters, as a CSV file. |

The three lists take `networkId`, `site`, `search`, `sort`, `dir`, `page`, and `pageSize` (25 by default, 5 to 200). They answer `{ items, total, page, pageSize }`.

| List | `sort` |
| --- | --- |
| Subnets | `subnet` (the default), `network`, `vrf`, `used`, `share`, or `vlan` |
| VLANs | `vlan` (the default), `network`, `name`, `switches`, `ports`, or `hosts` |
| Duplicate addresses | `address` (the default), `network`, `vrf`, or `devices` |

`GET /api/vlans` also takes `severalNames`: `true` for the VLANs with more than one name, `false` for the others.

#### Subnet fields

| Field | What it holds |
| --- | --- |
| `networkId`, `networkName`, `vrf`, `cidr`, `family` | The subnet. `vrf` is `""` for the global table, and the VPC's name for a cloud network. `family` is 4 or 6. |
| `used`, `devices`, `hosts` | The addresses seen in use, how many are on devices, and how many are hosts NerdPoll does not poll. |
| `usable`, `share` | How many addresses the subnet has for use, and the percentage seen in use. Both are `null` for IPv6. |
| `gateways` | Devices with an address here and in another subnet of the VRF: `{ id, name, interface }`. |
| `vlans` | The VLANs of the interfaces in it. |
| `inside` | The smallest bigger subnet of the network and VRF that holds it, or `null`. |

The answer also has `unplaced`: `{ outside, ambiguous }`, how many addresses are in no subnet of an interface, and how many are in one that more than one VRF has.

`GET /api/subnets/addresses` takes `networkId`, `cidr`, and `vrf` as the list gives them, with `page` and `pageSize`. `404` when no interface has an address in that subnet now. It answers a page of addresses and:

| Field | What it holds |
| --- | --- |
| `subnet` | The subnet, as in the list. |
| `items` | `{ address, devices, host, identified }`. `host` is `null` for a device's address, or `{ mac, foundBy, connectedTo }`. `identified` is the [name](ai.md) someone accepted for the host, or `null`. |
| `gaps`, `moreGaps` | Up to 500 ranges nothing was seen in, `{ from, to, count }`, and how many more there are. Empty for IPv6. |
| `notSeen` | How many addresses those ranges have, or `null` for IPv6. Not seen does not mean free. |

#### VLAN and duplicate address fields

| Field of a VLAN | What it holds |
| --- | --- |
| `networkId`, `networkName`, `vlan` | The VLAN's number, in one network. |
| `names` | `{ name, switches }` for each name, the most used first. |
| `switches`, `accessPorts`, `trunks`, `hosts` | How many of each. |
| `subnets` | The subnets of its interfaces. |

A duplicate address has `networkId`, `networkName`, `vrf`, `address`, and `devices`: `{ id, name, interface }` for each device that has it.

### Configuration search and rules

Both read the masked text of each device's newest [configuration backup](discovery.md#configuration-backups). See [Configurations](configurations.md).

| Method and path | Who | What it does |
| --- | --- | --- |
| `GET /api/configs/search` | user | The devices whose configuration has a line with a text, or has none. See [Configuration search](#configuration-search). |
| `GET /api/configs/search/export.csv` | user | The same filters, as a [CSV file](features.md#exports), one row for each line. `409` when not every configuration was read in time: ask again. |
| `GET /api/configs/rules` | user | Every rule, with its devices counted, and `checking`: whether a check runs now. See [Configuration rule fields](#configuration-rule-fields). |
| `POST /api/configs/rules` | admin | Add a rule. Answers `201` with `{rule}`, once it is checked or after 2 seconds. |
| `PUT /api/configs/rules/:id` | admin | Replace a rule. A field left out goes back to its default. |
| `DELETE /api/configs/rules/:id` | admin | Delete a rule, with what was found and accepted by it. |
| `GET /api/configs/rules/results` | user | How devices stand to the rules that are on. See [Configuration rule results](#configuration-rule-results). |
| `GET /api/configs/rules/results/export.csv` | user | The same filters, as a CSV file. |

#### Configuration search

| Parameter | What it does |
| --- | --- |
| `text` | Required. Part of a line, in any case, 2 to 200 characters. `*` stands for any characters. |
| `without` | `true`: the devices with no such line. |
| `networkId`, `site`, `vendor`, `platform`, `osVersion`, `role` | The [shared filters](#site-vendor-and-the-other-shared-filters). |
| `page`, `pageSize` | 25 a page by default, 5 to 200. |

Each of `items` has `device`, `backup` (`{ id, takenAt }`), `lines` (the first 20 that match, `{ line, text }`), and `count`, how many match. The answer also has:

| Field | What it holds |
| --- | --- |
| `lines` | Lines that match, on every device. |
| `searched` | Devices whose configuration was read. |
| `withoutBackup` | Devices with no backup. They are in no list. |
| `notSearched` | Configurations not read within 15 seconds. The same request again goes on from there. |

#### Configuration rule fields

| Field | Default | What it holds |
| --- | --- | --- |
| `name` | Required | Up to 120 characters. `409` when another rule has it. |
| `description` | Empty | Up to 500 characters. |
| `must`, `mustNot` | `[]` | Lines a device must have, and must not have: up to 50 each. At least one in all. [How lines match](configurations.md#how-lines-match). |
| `section` | Empty | The heading of the sections to look in. |
| `networkId` | `null` | One network of devices, or `null` for all. |
| `site`, `vendor`, `platform`, `role` | Empty | Only devices with exactly this value. |
| `enabled` | `true` | Whether devices are checked by it. |

`400` for a line that holds a password or key: put `*` in its place. A rule also has `id`, `networkName`, `createdAt`, `updatedAt`, and in the list `counts`: `{ follows, breaks, accepted, nothing, unchecked }`. `breaks` leaves out those accepted.

#### Configuration rule results

| Parameter | What it keeps |
| --- | --- |
| `ruleId`, `deviceId`, `networkId`, `site` | One rule, device, network, or site. |
| `status` | `breaks` (the default), `follows`, `nothing` (it has no such section), or `unchecked` (it has no backup, or was not checked yet). |
| `accepted` | With `breaks`: `false` (the default), `true`, or `any`. See [Accepted findings](#accepted-findings). |
| `page`, `pageSize` | 25 a page by default, 5 to 200. |

| Field of a row | What it holds |
| --- | --- |
| `key`, `accepted` | What to accept it by, and [who did](#accepted-findings). |
| `rule`, `device`, `status` | Which rule and device, and how it stands. |
| `problems` | Up to 20 of `{ kind, pattern, section, line, sectionText, text }`. `kind` is `missing` or `present`. `pattern` is the rule's line. `section` and `line` are line numbers in the backup, and the two texts are those lines, masked. |
| `more` | How many more problems there are. |
| `backupId`, `checkedAt` | The backup it was checked by, and when. |

### Topology and integrations

| Method and path | Who | What it does |
| --- | --- | --- |
| `GET /api/topology` | user | Several networks in one [topology document](#topology): `?networkIds=1,2,3` (at most 200), with the same [options](#topology-options) as one network. |
| `GET /api/integrations/prometheus` | user | [Prometheus HTTP service discovery](integrations.md#prometheus): a JSON array of `{targets, labels}`, one per device polled over SNMP with an address. `[]` when none. |
| `GET /api/integrations/ansible` | user | [Ansible dynamic inventory](integrations.md#ansible): the JSON an inventory script prints for `--list`, one host per device polled over SNMP, SSH, or gNMI with an address. |

- **Filters:** `?networkId=`, `?status=` (`up`, `reachable`, or `unreachable`), and `?omitStale=true` narrow both integrations. Prometheus also takes `?vendor=`, with case ignored.
- **Ansible hosts:** `ansible_host` is the device's management address. Hosts are grouped by network, site, role, vendor, and platform, with every host's variables in `_meta.hostvars`.
- **Credentials:** neither ever holds one.

### Crypto inventory

Every list here is [paged](#pages). The [crypto filters](#crypto-filters) narrow it. [Crypto inventory](crypto.md#the-api) lists the fields each one answers with.

| Method and path | Who | What it does |
| --- | --- | --- |
| `GET /api/crypto/summary` | user | The [crypto inventory](crypto.md#read-the-inventory)'s counts, findings by severity, [post-quantum readiness](crypto.md#findings-and-post-quantum-readiness), and the last crypto scan. `?networkId=` and `?site=` filter. |
| `GET /api/crypto/findings` | user | [Crypto findings](crypto.md#findings-and-post-quantum-readiness): each rule an endpoint, certificate, or device breaks, with its severity and source, most severe first. Counts by severity and rule. |
| `GET /api/crypto/endpoints` | user | Open ports crypto scans found, with [what each one offers](#crypto-endpoint-fields). |
| `GET /api/crypto/endpoints/:id` | user | One endpoint, with its certificate chain. |
| `GET /api/crypto/ssh` | user | The [SSH servers](crypto.md#ssh) crypto scans read, with their [algorithms and host keys](#ssh-server-fields). |
| `GET /api/crypto/known` | user | [What NerdPoll already knows](crypto.md#from-discovery) from discovery, with no crypto scan. Never a secret. See [What discovery knows](#what-discovery-knows). |
| `GET /api/crypto/tunnels` | user | [Cloud VPN tunnels checked from both ends](crypto.md#vpns-checked-from-both-ends), with `counts` by match. Never the pre-shared key. See [Tunnel fields](#tunnel-fields). |
| `GET /api/crypto/device-tunnels` | user | The [IPsec tunnels routers and firewalls list](crypto.md#tunnels-between-devices), each once with both of its ends, with `counts`. Never a key. See [Device tunnel fields](#device-tunnel-fields). |
| `GET /api/crypto/certificates` | user | Certificates, once each by fingerprint, soonest expiry first, with how many endpoints send each. |
| `GET /api/crypto/certificates/:id` | user | One certificate, and every endpoint that sends it: its network, device, and `position` in that endpoint's chain (`0` the leaf, `1` the CA that signed it, and so on). |
| `GET /api/crypto/certificates/:id/pem` | user | One certificate as a PEM file. |
| `GET /api/crypto/endpoints.csv` | user | The endpoints as a [CSV file](crypto.md#cbom-and-csv-exports), one row each. The filters of `GET /api/crypto/endpoints`, without paging. |
| `GET /api/crypto/certificates.csv` | user | The certificates as a CSV file, with days left. The filters of `GET /api/crypto/certificates`, without paging. |
| `GET /api/crypto/findings.csv` | user | The findings as a CSV file, with each rule's fix and source. The filters of `GET /api/crypto/findings`, without paging. |
| `GET /api/crypto/scans` | user | Crypto scans, newest first. `?networkId=` filters. |
| `GET /api/crypto/scans/:id` | user | One crypto scan, with `log` (its newest 500 lines) and [what changed](crypto.md#what-changed) since the scan before. Each change has the `device` that holds its address, or `heldBy` when several do. |
| `GET /api/crypto/scans/:id/log` | user | A crypto scan's log, line by line, with the [scan log fields](#scan-log-fields). |
| `GET /api/crypto/scans/:id/log.txt` | user | A crypto scan's whole log as a text file, `nerdpoll-crypto-scan-<id>.log`. |
| `POST /api/crypto/scans/:id/cancel` | admin | Cancel a queued or running crypto scan. What it found so far is kept. |

#### Crypto filters

| Filter | Lists that take it | What it keeps |
| --- | --- | --- |
| `networkId` | All | One network. |
| `site` | All | One [site](#site-vendor-and-the-other-shared-filters) of the devices. The summary's `withoutDevice` counts the endpoints this leaves out. |
| `deviceId` | All but certificates | One device. |
| `q` | All but what discovery knows | Text to look for. |
| `address`, `port` | Endpoints, SSH | One address, or one port. |
| `postQuantum` | Endpoints, SSH | `true` or `false`: offers post-quantum key exchange, or none. |
| `keyType`, `expiresBefore`, `expiresAfter` | Endpoints, certificates | A key type, or a date or time of expiry. |
| `selfSigned` | Certificates | `true` or `false`. |
| `severity`, `rule` | Findings | `critical`, `high`, `medium`, or `low`, or several with commas; or a [rule](crypto.md#finding-rules)'s id. |
| `accepted` | Findings | `true`: only [accepted](#accepted-findings) ones. `any`: those too. Without it, or `false`: they are left out. |
| `legacy` | SSH | `true` or `false`: offers a legacy algorithm, or none. |
| `algorithm`, `hostKeyType` | SSH | An exact name in any list, or a host key type. |
| `kind` | What discovery knows | `snmp`, `sshHostKey`, or `ipsec`. |
| `status` | Tunnels | `matched`, `not_scanned`, `silent`, or `findings`. |

Endpoints also take:

| Filter | Values |
| --- | --- |
| `tls`, `ssh`, `ike`, `quic`, `trusted`, `ikePostQuantum` | `true` or `false`. |
| `tlsVersion` | `TLSv1.3`, `TLSv1.2`, `TLSv1.1`, `TLSv1`, `SSLv3`, `DTLSv1.3`, `DTLSv1.2`, `DTLSv1`, or `legacy`: SSL 3.0, TLS 1.0 or 1.1, or DTLS 1.0. |
| `transport` | `tcp` or `udp`. |
| `ikeVersion` | `IKEv2` or `IKEv1`. |
| `starttls` | `any`, `upgraded`, or `missing`: no STARTTLS, or refused. |

#### Crypto endpoint fields

- **TLS port:** its TLS versions, suites, groups, ALPN, trust, and the server's certificate.
- **SSH port:** its software, algorithms, and host keys.
- **UDP port** (`transport` is `udp`): DTLS or QUIC, with the fields of TLS, or `ike`. `quic` lists the versions of a QUIC port, and is `null` elsewhere. `ike` has the IKE versions, the chosen proposal, each transform taken, and IKEv1.
- **`starttls`:** the protocol, whether it upgraded, why not, and what NerdPoll sent.

#### SSH server fields

Each server has:

- Its identification line.
- Its key exchange, host key, cipher, MAC, and compression lists, and the legacy algorithms among them.
- Whether any key exchange is post-quantum.
- Each host key: type, size, SHA-256 fingerprint, and whether discovery pinned it.

#### What discovery knows

- Each device's SNMP version and SNMPv3 protocols.
- Its pinned SSH host key, and whether a crypto scan saw it.
- Cloud VPN tunnels' IKE versions, and the algorithms of the [IPsec tunnels](discovery.md#ipsec-tunnels) devices list.

`total` counts every row that matches, not only the page.

#### Tunnel fields

Each cloud IPsec tunnel has its IKE policy (configured, or the provider's defaults), the IKE endpoint at its peer address, what they share, and the tunnel findings.

#### Device tunnel fields

`GET /api/crypto/device-tunnels` answers `{items, total, page, pageSize, counts}`. `counts` is `{all, up, down, weak}` before the `state` filter.

| Filter | Values |
| --- | --- |
| `networkId`, `site`, `deviceId` | A tunnel with an end there. |
| `state` | `up`, `down`, `unknown`, or `weak`: with a weak algorithm in use, and not down. |
| `q` | A device, tunnel, interface, address, or algorithm. |

Each tunnel has:

| Field | What it holds |
| --- | --- |
| `a` | The device that lists it: `{deviceId, deviceName, networkId, networkName, name, interface, address, state}`. `name` is the device's own name for the tunnel. |
| `b` | The other end, with the same fields, or `null` when no single device has the far address. `listed` says whether that device lists the tunnel too, and `cloud` whether it is a cloud gateway. |
| `remoteAddress` | The far end's address. |
| `state` | `up`, `down`, or `unknown` when no end says. |
| `ikeVersion` | `1`, `2`, or `0` when no end says. |
| `ike` | `{encryption, integrity, group}` in use. Empty where no end says. |
| `esp` | `{encryption, integrity}` of what protects the traffic. |
| `weak` | What of it is weak, such as `["IKEv1", "ESP 3DES"]`. |

### CBOM, policies, and migration plan

[CBOM](cbom.md#the-api) lists the fields each of these answers with. Where a route takes `networkIds`, it is a comma-separated list of networks of devices, such as `?networkIds=1,2`. Without it, the route covers all of them. Those routes also take `site`, one [site](#site-vendor-and-the-other-shared-filters) of the devices.

| Method and path | Who | What it does |
| --- | --- | --- |
| `GET /api/crypto/cbom` | user | The [CBOM](crypto.md#cbom-and-csv-exports), a CycloneDX 1.7 cryptographic bill of materials, as a `.cdx.json` file. See [CBOM file options](#cbom-file-options). |
| `GET /api/crypto/cbom/assets` | user | The [CBOM](cbom.md)'s assets: each protocol, certificate, key, and algorithm once, the broken ones first. Counts by kind and status. |
| `GET /api/crypto/cbom/assets.csv` | user | The assets as a CSV file. The filters of `GET /api/crypto/cbom/assets`, without paging. |
| `GET /api/crypto/cbom/asset` | user | [One asset](cbom.md#an-assets-details), by `?ref=`: where it was seen, what depends on it, its findings, and which places would stop without it. |
| `GET /api/crypto/cbom/snapshots` | user | The CBOM's [snapshots](cbom.md#snapshots), with their counts: a network's (`?networkId=`), or the latest of each network. |
| `POST /api/crypto/cbom/snapshots` | admin | Keep the CBOM of a network as it is now: `{networkId, label}`. At most 100 taken by hand for each network. |
| `DELETE /api/crypto/cbom/snapshots/:id` | admin | Delete a snapshot. |
| `GET /api/crypto/cbom/snapshots/:id/cbom` | user | The CBOM as it was then, as a `.cdx.json` file. `409` once only its counts are kept. |
| `GET /api/crypto/cbom/compare` | user | [What changed](cbom.md#what-changed) from one snapshot (`from`) to another, or to `now` (`to`, the default): assets new, gone, and changed. |
| `GET /api/crypto/cbom/compare.csv` | user | The changes as a CSV file. The filters of `GET /api/crypto/cbom/compare`, without paging. |
| `GET /api/crypto/cbom/imports` | user | The [CBOMs imported from other tools](cbom.md#cboms-from-other-tools). |
| `POST /api/crypto/cbom/imports` | admin | Import a CycloneDX CBOM: the file is the body. See [Import a CBOM](#import-a-cbom). |
| `PUT /api/crypto/cbom/imports/:id` | admin | Change an imported CBOM's `{name, deviceId}`. |
| `DELETE /api/crypto/cbom/imports/:id` | admin | Delete an imported CBOM. |
| `GET /api/crypto/cbom/policies` | user | How the endpoints stand against [NIST's transition, CNSA 2.0, and your policy](cbom.md#policies), today and at the start of 2031 and 2036. |
| `GET /api/crypto/cbom/policies/:id` | user | One policy (`nist`, `cnsa`, `own`) on the day `at`: `pass`, what it does not accept and why, and each endpoint's result. |
| `GET /api/crypto/policy` | user | Your policy's rules, and whether any is set. |
| `PUT /api/crypto/policy` | admin | Change [your policy](cbom.md#your-policy). A field left out keeps its value. See [Policy fields](#policy-fields). |
| `GET /api/crypto/plan` | user | The post-quantum [migration plan](cbom.md#the-migration-plan): milestones, platforms, and each endpoint's steps with their dates, the most urgent first. |
| `GET /api/crypto/plan.csv` | user | The plan as a CSV file. The filters of `GET /api/crypto/plan`, without paging. |
| `GET /api/crypto/plan/settings` | user | Each network's priority and how long its data stays secret, and the devices that differ. |
| `PUT /api/crypto/plan/networks/:id` | admin | Set a network's `{priority, secretYears}`. `secretYears` is 0 to 100. Answers with every plan setting. |
| `PUT /api/crypto/plan/devices/:id` | admin | Set a device's `{priority, secretYears}` apart from its network. `null` is as its network. Answers with every plan setting. |

#### CBOM file options

The file holds every protocol, certificate, key, and algorithm crypto scans found, the devices that run them, and the findings.

- `?specVersion=1.6` writes CycloneDX 1.6. A snapshot's file takes it too.
- `?networkIds=1,2` limits it to those networks of devices.
- `?imports=true` adds the imported CBOMs.

#### CBOM and plan filters

These lists are [paged](#pages), and all take `q`, text to look for.

| List | Filters |
| --- | --- |
| Assets | `networkIds`, `kind`, `quantum`, `family`, `reused` (`true` or `false`), `source` (`network`, `imported`, or `both`) |
| Compare | `change` (`added`, `gone`, or `changed`), `kind`, `quantum` |
| One policy | `networkIds`, `at` (a date, today by default), `state` (`meets`, `partly`, `fails`, or `deprecated`) |
| Migration plan | `networkIds`, `step` (a [step](cbom.md#the-steps)'s id), `platform` (a platform's key), `only` (`exposed`, `priority`, `now`, or `done`) |

- `kind` is `protocol`, `certificate`, `key`, or `algorithm`.
- `quantum` is the [quantum status](cbom.md#quantum-status): `vulnerable`, `partly`, `safe`, `weak`, or `unknown`.

#### Import a CBOM

The body is the CycloneDX file itself, up to 20 MB. NerdPoll holds at most 200 imported CBOMs.

- `?name=` is required. The same name replaces the CBOM that has it.
- `?deviceId=` ties it to a device. `none` takes the device away. Left out, a CBOM of the same name keeps its own.

The answer is `201`, or `200` when it replaced one.

#### Policy fields

| Field | What it asks |
| --- | --- |
| `minTls` | The oldest TLS version allowed: `1.2`, `1.3`, or `""` for any. |
| `minRsaBits` | The smallest RSA key in bits, up to 16384. 0 for any. |
| `banned` | Algorithms not to use: up to 100 names or families, with `*` for any letters. |
| `postQuantumKeyExchange` | `true` when key exchange must be post-quantum. |
| `maxCertificateDays` | The longest a server's certificate may be valid, up to 3650 days. 0 for any. |
| `quantumYear` | The year to plan for a quantum computer that breaks RSA and elliptic curves: 2028 to 2060. |

### AI identification

[AI identification](ai.md) suggests what the hosts are that NerdPoll does not poll. It is off until an administrator turns it on. While it is off, `GET /api/ai/preview` and `POST /api/ai/identify` answer `409`. The hosts, and naming them by hand or from an IP plan, need no AI.

| Method and path | Who | What it does |
| --- | --- | --- |
| `GET /api/ai` | user | Whether it is on, the provider and model it asks, whether it asks after discovery scans, whether identified hosts are drawn (`drawAccepted`), and the run under way. |
| `GET /api/ai/settings` | admin | The settings, and every provider: its address, model, whether a key is stored, and its last test. |
| `PUT /api/ai/settings` | admin | Change the settings and the chosen provider. A field left out keeps its value. See [AI settings fields](#ai-settings-fields). |
| `POST /api/ai/models` | admin | The provider's models: `{provider, url, allowHttp, key}`. What is left out is taken as stored. |
| `POST /api/ai/test` | admin | Ask a provider about a made-up host: the fields of `POST /api/ai/models`, and `model`. Answers `{ok, message, seconds, verdict}`. |
| `GET /api/ai/hosts` | user | The unknown hosts, [paged](#pages), with their clues and what was suggested. See [Unknown host fields](#unknown-host-fields). |
| `PUT /api/ai/hosts/name` | admin | Name one unknown host: `{networkId, address, vendor, product, operatingSystem, type}`. Leave out what you do not know, but not all of it. Answers `{identity}`. |
| `POST /api/ai/hosts/planned` | admin | Take names from [IP plans](nerdgram.md#names-for-unknown-hosts). `{host: {networkId, address, planPath}}` takes one. `{networkId, foundBy, q}`, each optional, takes every one whose `offer` is `ready`. Answers `{ok, taken}`. |
| `GET /api/ai/preview` | user | Exactly what a provider is sent about one host: `?networkId=` and `?address=`. Sends nothing. |
| `POST /api/ai/identify` | admin | Start a run. See [Start a run](#start-a-run). Answers `202`. |
| `GET /api/ai/runs` | user | The newest 100 runs, [paged](#pages): provider, model, counts, tokens, and why one stopped. |
| `POST /api/ai/runs/:id/cancel` | admin | Stop the run under way. What it found stays. |
| `PUT /api/ai/identities/:id` | admin | Decide on a suggestion: `{decision, vendor, product, operatingSystem, type}`. `decision` is `accept` or `reject`. A name given with `accept` corrects the model's. |
| `POST /api/ai/identities/decide` | admin | Accept or reject several that wait for a decision: `{ids, decision}`, up to 200. |
| `DELETE /api/ai/identities/:id` | admin | Forget what is stored about one host, its name too. It is new again. |
| `DELETE /api/ai/identities` | admin | Forget every suggestion and decision. Names a person gave or took from a plan stay. |

#### AI settings fields

| Field | What it is |
| --- | --- |
| `enabled` | On or off. On needs a provider that is set up. |
| `provider` | `ollama`, `compatible`, `anthropic`, `openai`, `xai`, or `null`. |
| `url`, `allowHttp` | A local server's address, and whether plain HTTP to another computer is allowed. Local providers only. |
| `model` | The chosen provider's model. |
| `key` | The chosen provider's API key. Empty keeps the stored one. Never returned: `hasKey` says whether one is stored. |
| `forgetKey` | `true` deletes the stored key. |
| `confirm` | `true` records that you allow clues to leave your network for this provider. Required for the cloud providers. |
| `includeNames` | Host and domain names may be sent. `true` by default. |
| `includeLabels` | VLAN names and the descriptions of switch ports may be sent. `false` by default. |
| `afterDiscovery` | Ask about new neighbors and hosts on switch ports after each discovery scan. `false` by default. |
| `afterScans` | Ask about new hosts after each crypto scan. `false` by default. |
| `drawAccepted` | Accepted hosts are on the Map, in NerdGram's diagrams, and in the topology. `true` by default. |
| `maxHosts` | The most hosts one run asks about, 1 to 1000. 50 by default. |
| `timeoutSeconds` | How long to wait for one answer, 10 to 290. 180 by default. |

#### Unknown host fields

The filters are `networkId`, `foundBy`, `status`, and `q`. Besides the page, the answer has three sums over the hosts of `networkId` and `foundBy`, whatever `status` and `q` filter:

- `counts`: how many hosts there are of each status.
- `toAsk`: how many a run would ask about, `first` without `again` and `again` with it.
- `plannedNames`: how many hosts have a name to take from an IP plan (`offered`). `ready` is how many of those can be taken as they are, and `spared` how many a run leaves out because of it.

`status` is one of the statuses below, `unnamed` for every status but `accepted`, or `planned` for hosts with an `offer`.

| Field | What it is |
| --- | --- |
| `address`, `networkId`, `networkName` | Where it is. |
| `foundBy` | How NerdPoll knows of it, a list of `crypto`, `neighbor`, `port` (learned on a switch port), and `tcp` (answers TCP on a management port). |
| `ports` | How many ports a crypto scan found something on. |
| `connectedTo` | `{deviceId, device, interface, vlan}`: the switch port it is on, or the port of the neighbor that reported it. `null` when not known. |
| `mac` | Its MAC address on that port, or empty. |
| `planned` | What checked IP plans call it: `name`, `type`, `interface`, `mac`, `status`, `planPath`, `planName`, and `macDiffers`. |
| `offer` | `ready` when its planned name can be taken as it is, `mac` when the host was seen with another MAC address, `conflict` when two plans disagree. Empty when there is nothing to take, or the host has a name. |
| `planDiffers` | `true` when its name came from a plan that calls it something else now. |
| `thin` | `true` when no clue says what it could be. A run leaves it out, unless you name it in `hosts`. |
| `device` | The polled device that has this address on an interface, or `null`. |
| `status` | `new`, `suggested`, `unknown`, `failed`, `accepted`, or `rejected`. |
| `clues` | Each clue's `id`, `kind`, and `text`, as a provider would be sent it. |
| `identity` | `null` while `new`. Otherwise its `vendor`, `product`, `operatingSystem`, `type`, `confidence`, `reason`, and the clues it `cited`. |
| `identity.source`, `identity.by` | What named it, as in the [identified fields](#identified-fields). `plannedName`, `planPath`, and `planName` say what the plan had. |
| `identity.named` | `true` when the maker or product stands in the cited clues. `false` when the model inferred it. |
| `identity.outdated` | `true` when the clues are not what they were when the model answered. |
| `identity.corrected` | `true` when a person changed the name. |

#### Start a run

The body says which hosts: `{hosts: [{networkId, address}]}`, `{networkId}`, `{foundBy}`, both of these, or `{}` for every host. `foundBy` with `hosts` answers `400`. A run covers up to `maxHosts`, and `left` in the answer says how many remain.

- Without `hosts`, it asks about hosts nobody has looked at, and those whose last try failed. Those with the most clues come first, and `thin` ones are left out.
- `again: true` adds those a model looked at and nobody decided on.
- A host named by hand or in an IP plan is never asked about. Naming one in `hosts` answers `409`.
- One run goes on at a time. Another start answers `409`.

### NerdGram connections

| Method and path | Who | What it does |
| --- | --- | --- |
| `GET /api/nerdgram` | admin | NerdGram connections. |
| `GET /api/nerdgram/:id` | admin | One connection, as the list gives it: `{consumer}`. |
| `POST /api/nerdgram` | admin | Create a connection from the [connection fields](#nerdgram-connection-fields). |
| `PUT /api/nerdgram/:id` | admin | Change a connection, with the same fields. Leaving out `token` keeps it. Leaving out `combined` removes the combined diagram. |
| `DELETE /api/nerdgram/:id` | admin | Delete a connection. |
| `GET /api/nerdgram/diagrams` | admin | Every diagram the connections sent, or tried to. See [Diagram fields](#diagram-fields). |
| `GET /api/nerdgram/diagrams/:id/picture` | admin | The diagram as NerdGram draws it now: `?format=svg` (the default) or `png`. See [Diagram pictures](#diagram-pictures). |
| `GET /api/nerdgram/cabling` | user | The last [cabling checks](nerdgram.md#cabling-checked-against-neighbors), one per diagram and cable map. See [Cabling check fields](#cabling-check-fields). |
| `GET /api/nerdgram/ipplans` | user | The last [IP and VLAN plan checks](nerdgram.md#ip-and-vlan-plans-checked-against-what-is-in-use), one per diagram and plan. See [IP plan check fields](#ip-plan-check-fields). |
| `GET /api/nerdgram/:id/preview` | admin | `?networkId=` or `?combined=true`. Exactly the network JSON a sync would send now, as a file. See [Preview a sync](#preview-a-sync). |
| `POST /api/nerdgram/:id/test` | admin | Check the address and token. |
| `POST /api/nerdgram/:id/cabling/check` | admin | **Check cabling now**: each diagram NerdGram holds from this connection, against its cable maps. See [Run a check now](#run-a-check-now). |
| `POST /api/nerdgram/:id/ipplans/check` | admin | **Check IP plans now**: each diagram NerdGram holds from this connection, against its IP and VLAN plans. See [Run a check now](#run-a-check-now). |
| `POST /api/nerdgram/:id/sync` | admin | `{networkId?}`. Send now: every network the connection sends, or the one named. See [Sync results](#sync-results). |

#### NerdGram connection fields

| Field | Default | What it sets |
| --- | --- | --- |
| `name` | Required | Unique, at most 80 characters. |
| `baseUrl` | Required | NerdGram's address. Its query and `#fragment` are dropped. |
| `linkUrl` | `""` | Where links to NerdGram open, when that is not `baseUrl`. Nothing is sent to it. See [Links when the addresses differ](nerdgram.md#links-when-the-addresses-differ). |
| `token` | Required to create | The NerdGram API token. |
| `allowHttp` | `false` | Must be `true` for an `http://` `baseUrl`. |
| `enabled` | `true` | Whether the connection is on. |
| `autoSync` | `false` | Send after each scan. The form ticks it. |
| `folder` | `NerdPoll` | Where diagrams go in NerdGram. Cannot contain `..`. |
| `allNetworks`, `networkIds` | `true`, `[]` | Send every network. With `false`, `networkIds` names at least one. |
| `combined` | `null` | `{name, networkIds}`: a [combined diagram](nerdgram.md#combined-diagrams) of two or more networks. |
| `baselineKeep` | 30 | How many of its own [NerdGram baselines](nerdgram.md#baselines-in-nerdgrams-history) NerdPoll keeps per diagram: 0 to 100. `0` names none. |
| `tagFacts` | All five | The facts to set as [tags](nerdgram.md#nerdpoll-facts-as-tags) on each device after a sync. |

A combined name whose diagram path is a network's answers `409`.

`tagFacts` lists any of `role`, `vendor`, `stale`, `crypto`, and `changed`, each set as a `nerdpoll:` tag. `[]` sets none and takes NerdPoll's tags off at the next sync.

**Layout:**

| Field | Default | What it sets |
| --- | --- | --- |
| `view` | `l2` | `l2`, `l3`, or `layered`. |
| `groupBy` | `""` (none) | For `l2`: `site`, `role`, or `platform`. For `l3`: `vrf`, `site`, or `role`. For `layered`: none. |
| `direction` | `LR` | `LR` or `TD`. |
| `includeDown` | `false` | Draw links that are down. |

**Checks after each sync:**

| Field | Default | What it sets |
| --- | --- | --- |
| `cableCheck` | `true` | [Check cabling](nerdgram.md#cabling-checked-against-neighbors) against the cable maps each diagram links in NerdGram. |
| `cableMaps` | `[]` | The maps for a diagram that links none: up to 20 NerdGram paths ending in `.cablemap.json`. |
| `planCheck` | `true` | [Check IP and VLAN plans](nerdgram.md#ip-and-vlan-plans-checked-against-what-is-in-use) against the plans each diagram links in NerdGram. |
| `ipPlans` | `[]` | The plans for a diagram that links none: up to 20 NerdGram paths ending in `.ipplan.json`. |

A path in `cableMaps` or `ipPlans` cannot contain `..` or control characters.

#### Diagram fields

| Field | What it holds |
| --- | --- |
| `id` | The diagram, for its picture. |
| `consumerId`, `consumerName` | The connection. |
| `networkId`, `networkName`, `combined` | The network, or the combined diagram's name. `networkId` is `null` for a combined diagram. |
| `path`, `url` | Where NerdGram holds it, and the address that opens it. `url` is `null` until NerdGram has taken it once. |
| `devices` | How many devices it draws. |
| `status`, `message` | `ok`, `failed`, or `skipped`, for the last send, and why. |
| `sentAt`, `attemptedAt` | When it was last sent, and last tried. |
| `baseline` | `name` and `createdAt` of the last NerdGram baseline NerdPoll named for it, or `null`. |
| `lint` | What [NerdGram's checks](nerdgram.md#nerdgrams-checks-and-pictures) found after the last send that ran them, or `null` until then. |

`lint` has `errors`, `warnings`, `checkedAt`, and up to 5 `messages`, errors first. Each message has `ruleId`, `severity`, `message`, and `line`.

#### Diagram pictures

NerdPoll fetches the picture with the connection's token. An SVG gets a page color behind NerdGram's drawing, which NerdGram leaves out. It keeps it for 10 minutes per text NerdGram last wrote, so showing it again costs none of NerdGram's 30 renders a minute.

It is served as `image/svg+xml` or `image/png` with these headers, so a script in the SVG never runs:

- `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox`
- `X-Content-Type-Options: nosniff`

| Status | When |
| --- | --- |
| `404` | NerdGram no longer has the diagram. |
| `409` | NerdGram has not taken the diagram yet. |
| `429` | NerdGram is busy: `NerdGram is busy; try again in <n> seconds.`, with the seconds in `details.retryAfter`. |
| `502` | NerdGram failed, or answered with anything but the picture asked for. |

#### Preview a sync

The file is named for the network, such as `HQ.network.json`. Nothing is sent. A network the connection does not send answers `400`. One with nothing to send answers `409`.

#### Check fields

A cabling check and an IP plan check share these fields:

| Field | What it holds |
| --- | --- |
| `id`, `diagramId`, `diagramPath` | The check and its diagram. |
| `consumerId`, `consumerName` | The connection. |
| `networkId`, `networkName`, `combined` | The network. `networkId` is `null` for a combined diagram. |
| `checkedAt`, `attemptedAt` | The last check that worked (or `null`), and the last attempt. |
| `matched`, `differences`, `unseen` | How many matched, differed, or were recorded but not seen. |
| `findings`, `more` | The findings, and how many there are past the 500 kept. |
| `error` | Why the last attempt failed, or `""`. The counts and findings of the last check that worked are kept. |

`?deviceId=` lists the checks of diagrams that draw the device's network, with only the findings about it. It answers `404` for a device that does not exist. No NerdGram token is in either list.

#### Cabling check fields

A cabling check has the [check fields](#check-fields), and:

- `mapPath`: the cable map.
- `neighbors`: how many neighbors were compared.
- `leftOut`: neighbors without a port or a name.
- `notes`: NerdGram's notes.

It holds no NerdGram address. Each finding has:

| Field | What it holds |
| --- | --- |
| `kind` | `different`, `port`, `missing`, `no-port`, `incomplete`, `unnamed`, or `unseen`. |
| `protocol` | `cdp` or `lldp`. |
| `device`, `port`, `neighbor`, `neighborPort` | The two ends. |
| `cable` | The cable's ID in the map, or `""`. |
| `message` | NerdGram's message. |
| `deviceId`, `interface` | The NerdPoll device and interface it is about, or `null` and `""`. |

#### IP plan check fields

An IP plan check has the [check fields](#check-fields), and:

- `planPath`, `planName`: the plan, and its own name from the last read that worked.
- `planUrl`: opens the plan in NerdGram, for an administrator. It is `null` for anyone else, as it names NerdGram's address.
- `addresses`, `vlans`: how many were compared.

`matched` counts what is as planned. `unseen` counts Active plan rows not seen. Each finding has:

| Field | What it holds |
| --- | --- |
| `kind` | `no-subnet`, `vrf`, `prefix-length`, `gateway`, `duplicate`, `host`, `vlan-missing`, `vlan-name`, or `unseen`. |
| `message` | The finding in words. |
| `deviceId`, `device`, `interface` | The NerdPoll device and interface it is about. `deviceId` is `null` and `interface` is `""` when there is none. |
| `address` | The address with its prefix length, or the plan's prefix or address. |
| `vrf`, `vlan` | The VRF, and the VLAN or `null`. |
| `table`, `rowId` | `subnets`, `vlans`, or `hosts`, and the plan row's id or `null`. |

#### Run a check now

Both checks compare what NerdPoll holds now, and write nothing to NerdGram:

- **Cabling:** nothing is sent but the neighbor text, which NerdGram neither saves nor logs.
- **IP plans:** NerdPoll only reads each plan (`GET /api/v1/ipplans/content`).

The answer is `{results, items}`. `items` is every check, as the lists above give an administrator. `results` has one entry per diagram:

| Field | What it holds |
| --- | --- |
| `diagramId`, `networkName`, `path` | The diagram. |
| `ok`, `message` | Whether it worked, and the counts, or why a map or plan could not be checked. |
| `cabling` | When a map was checked: `maps`, `neighbors`, `matched`, `differences`, `unseen`, `leftOut`. |
| `plans` | When a plan was checked: `plans`, `addresses`, `vlans`, `matched`, `differences`, `unseen`. |

Each answers `409` when the connection is off, when **Check cabling** or **Check IP plans** is off, or when NerdGram has no diagram from it yet.

#### Sync results

A sync answers `{results, consumer}`: a result per diagram, and the connection with its last sync. A `networkId` the connection does not send answers `400`.

| Field | What it holds |
| --- | --- |
| `networkId`, `networkName` | The network. For the [combined diagram](nerdgram.md#combined-diagrams), `null` and its own name. |
| `combined` | `true` for the combined diagram. |
| `path`, `url` | Where NerdGram holds the diagram. `url` opens it, when NerdGram holds it. |
| `ok`, `message` | Whether the send worked, and what happened in words. |
| `baseline` | `id` and `name` of the NerdGram baseline this send named, when it changed the diagram. |
| `tags` | `devices`, `added`, and `removed`, when NerdPoll set or took off [`nerdpoll:` tags](nerdgram.md#nerdpoll-facts-as-tags). |
| `lint` | `errors`, `warnings`, and `messages`, when NerdGram's checks ran. |
| `cabling` | The [cabling counts](#run-a-check-now), when at least one map was checked. |
| `plans` | The [plan counts](#run-a-check-now), when a plan was checked. |

- **Combined diagram:** it comes last, when the connection has one and the sync covers one of its networks.
- **Shared path:** when two networks' diagrams share a path, the first by name is sent and the other fails.

`message` says what happened. A sync can say:

| When | Message |
| --- | --- |
| A network, combined name, or folder was renamed since NerdGram took the diagram. The diagram is renamed there first. | `Renamed NerdPoll/HQ.mmd to NerdPoll/HQ campus.mmd in NerdGram. Sent 7 devices.` |
| The network has `omitStale`, so its stale devices are not sent. | `Left out <n> stale.` |
| The send did not change the diagram. | `Unchanged in NerdGram.` |
| Tags were set. | `Tagged <n> devices with NerdPoll facts.` |
| NerdGram's checks found something. | `NerdGram's checks found 1 error and 2 warnings.` |
| Cabling was compared. | `Cabling against Sites/HQ.cablemap.json: 12 matched, 2 differences, 1 recorded cable not seen.` |
| A plan was compared. One message for each plan. | `IP plan Plans/HQ.ipplan.json: 120 addresses and 14 VLANs compared, 3 differences, 2 planned but not seen.` |

These problems leave the send a success. `message` gives the reason after:

- `Could not set NerdPoll tags:`
- `Could not run NerdGram's checks:`
- `Could not check cabling against <map>:`
- `Could not check IP plan <plan>:`

### Webhooks

| Method and path | Who | What it does |
| --- | --- | --- |
| `GET /api/webhooks` | admin | Webhook endpoints. Each answers with `urlOrigin` (scheme, host, and port) and `hasSecret`, never the address or the secret. |
| `GET /api/webhooks/:id` | admin | One endpoint, as the list gives it: `{webhook}`. |
| `POST /api/webhooks` | admin | Create an endpoint from the [webhook fields](#webhook-fields). |
| `PUT /api/webhooks/:id` | admin | Change an endpoint. An empty `url` or `secret` keeps the stored one. |
| `DELETE /api/webhooks/:id` | admin | Delete an endpoint and its delivery log. |
| `POST /api/webhooks/:id/test` | admin | Send a test delivery now, once, even to an endpoint that is turned off. Answers `{ok, message, delivery, webhook}`. |
| `GET /api/webhooks/:id/deliveries` | admin | `{items}`: the endpoint's 50 newest deliveries. See [Webhook delivery fields](#webhook-delivery-fields). |

#### Webhook fields

| Field | Default | What it sets |
| --- | --- | --- |
| `name` | Required | Unique, at most 80 characters. |
| `url` | Required to create | The address. It must be `https://` unless `allowHttp` is true, and holds no user name or password. |
| `format` | `json` | `json`, `slack`, or `teams`. |
| `events` | Required | One or more of the events in [Webhooks](webhooks.md#events). |
| `secret` | Empty | Signs each delivery. At most 200 characters. |
| `clearSecret` | `false` | On a change, `clearSecret: true` removes the secret. |
| `allowHttp` | `false` | Allow an `http://` address. |
| `allNetworks` | `true` | Get the events of every network. |
| `networkIds` | None | With `allNetworks: false`, the networks whose events it gets: at least one. |
| `sites` | Empty | Only events at these sites. Empty is every site. See [Limit a webhook](webhooks.md#limit-a-webhook-to-networks-and-sites). |
| `enabled` | `true` | Whether the endpoint is on. |

On a change, `allNetworks`, `networkIds`, and `sites` stay as they are when left out.

#### Webhook delivery fields

| Field | What it holds |
| --- | --- |
| `id`, `events`, `summary` | The delivery, and what it told. |
| `status` | `pending`, `retrying`, `delivered`, or `failed`. |
| `attempts`, `responseCode`, `error` | How often it was tried, the last HTTP status, and why it failed. |
| `createdAt`, `nextAttemptAt`, `deliveredAt` | When it was made, is tried next, and was delivered. |
| `nerdgram` | The NerdGram diagrams it links, as `{connection, path, url}`. |

### HTTP feeds

| Method and path | Who | What it does |
| --- | --- | --- |
| `GET /api/feeds` | admin | [HTTP feeds](integrations.md#push-the-topology-after-each-scan), with their last delivery. Each answers with `urlOrigin` (scheme, host, and port) and `hasSecret`, never the address or the secret. |
| `GET /api/feeds/:id` | admin | One feed, as the list gives it: `{feed}`. |
| `POST /api/feeds` | admin | Create a feed from the [feed fields](#feed-fields). |
| `PUT /api/feeds/:id` | admin | Change a feed. An empty `url` or `secret` keeps the stored one. |
| `DELETE /api/feeds/:id` | admin | Delete a feed and its delivery log. |
| `POST /api/feeds/:id/test` | admin | Send a test body (`nerdpoll.feed.test`, not a topology) now, once, even to a feed that is turned off. Answers `{ok, message, delivery, feed}`. |
| `POST /api/feeds/:id/send` | admin | `{networkId?}`: send each network the feed takes, or the one named, [at once](#send-a-feed-now). |
| `GET /api/feeds/:id/deliveries` | admin | `{items}`: the feed's 50 newest deliveries. See [Feed delivery fields](#feed-delivery-fields). |

#### Feed fields

| Field | Default | What it sets |
| --- | --- | --- |
| `name` | Required | Unique, at most 80 characters. |
| `url` | Required to create | The address. It must be `https://` unless `allowHttp` is true, and holds no user name or password. |
| `secret` | Empty | Signs each delivery. At most 200 characters. |
| `clearSecret` | `false` | On a change, `clearSecret: true` removes the secret. |
| `allNetworks` | `true` | Send every network, including ones added later. |
| `networkIds` | `[]` | With `allNetworks` off, the networks to send. At least one. |
| `allowHttp` | `false` | Allow an `http://` address. |
| `enabled` | `true` | Whether the feed is on. |
| `sendAfterScans` | `true` | Send a network after each of its scans. |
| `omitStale` | `false` | Leave stale devices out. |

#### Send a feed now

The answer is `{ok, message, deliveries, feed}`. A server error or no answer goes on to the retry schedule. `409` for a feed that is turned off.

#### Feed delivery fields

| Field | What it holds |
| --- | --- |
| `id`, `networkId`, `networkName` | The delivery and its network. |
| `kind` | `scan`, `manual`, or `test`. |
| `status` | `pending`, `retrying`, `delivered`, `failed`, or `replaced`. |
| `attempts`, `responseCode`, `error` | How often it was tried, the last HTTP status, and why it failed. |
| `devices`, `bytes`, `gzipped` | How many devices the last body held, its size as sent, and whether it was compressed. |
| `createdAt`, `nextAttemptAt`, `deliveredAt` | When it was made, is tried next, and was delivered. |

### NetBox

| Method and path | Who | What it does |
| --- | --- | --- |
| `GET /api/netbox` | admin | [NetBox outputs](integrations.md#netbox). Each answers with `baseUrl` and `hasToken`, never the token, and its [last sync](#netbox-connection-fields). |
| `GET /api/netbox/:id` | admin | One connection, as the list gives it: `{connection}`. |
| `POST /api/netbox` | admin | Create a connection from the [NetBox connection fields](#netbox-connection-fields). |
| `PUT /api/netbox/:id` | admin | Change a connection, with the same fields. An empty `url` or `token` keeps the stored one. |
| `DELETE /api/netbox/:id` | admin | Delete a connection. Nothing in NetBox is changed. |
| `POST /api/netbox/:id/test` | admin | Read NetBox's version and one device with the token. Writes nothing. Answers `{ok, version, message, connection}`. |
| `POST /api/netbox/:id/dry-run` | admin | What a sync would do, without writing. Works on a connection that is turned off. See [NetBox sync report](#netbox-sync-report). |
| `POST /api/netbox/:id/sync` | admin | Sync now, with the same answer as the dry run. `409` for a connection that is turned off. |

#### NetBox connection fields

| Field | Default | What it sets |
| --- | --- | --- |
| `name` | Required | Unique, at most 80 characters. |
| `url` | Required to create | NetBox's address, with or without `/api`. It must be `https://` unless `allowHttp` is true, and holds no user name or password. |
| `token` | Required to create | The NetBox API token. |
| `allowHttp` | `false` | Allow an `http://` address. |
| `enabled` | `true` | Whether the connection is on. |
| `syncAfterScans` | `true` | Sync a network after each of its scans. |
| `allNetworks`, `networkIds` | `true`, `[]` | Sync every network. With `false`, `networkIds` names at least one. |
| `deleteRemoved` | `false` | Delete a NetBox device NerdPoll created once a network's **Remove after** removed it. |

The last sync is `lastSyncAt`, `lastSyncStatus` (`ok`, `partial`, or `failed`), `lastSyncMessage`, and `lastSyncCounts`. The answer also has `netboxVersion`.

#### NetBox sync report

The answer is `{dryRun, status, message, version, counts, lines, moreLines, connection}`:

- `counts` is `{created, changed, unchanged, conflicts, deleted, left, errors}`.
- `lines` lists up to 500 objects, each `{action, object, name, detail}`. `moreLines` counts the rest.
- `action` is `create`, `change`, `conflict`, `delete`, `leave`, or `error`.

### Settings

| Method and path | Who | What it does |
| --- | --- | --- |
| `GET /api/settings` | user | The [scan settings](#scan-settings), and the state of [device messages](#device-messages). |
| `PUT /api/settings` | admin | Change scan settings. A field left out keeps its value. |
| `GET /api/settings/oidc` | admin | The [single sign-on](users.md#single-sign-on) settings, `{settings, redirectUri}`. Not with an API token. |
| `PUT /api/settings/oidc` | admin | Change the [single sign-on fields](#single-sign-on-fields). Not with an API token. |
| `POST /api/settings/oidc/test` | admin | `{issuer, allowHttp}`: reads the provider's discovery document and key set and reports what it found. `502` with the reason when it cannot. Not with an API token. |

#### HTTPS

These routes turn [HTTPS](https.md) on and off and keep the trust store. They work on every node of a cluster, each for itself. An `admin` token can use them, so a script can [renew the certificate](https.md#renew-from-a-script). No route returns the private key.

| Method and path | Who | What it does |
| --- | --- | --- |
| `GET /api/https` | admin | Whether HTTPS is on, the certificate, and the trust store. See [HTTPS fields](#https-fields). |
| `GET /api/https/expiry` | admin | `{expiry}`: what the daily look at the expiry found, or `null` while HTTPS is off. It never looks again itself. See [Expiry fields](#https-expiry-fields). |
| `POST /api/https/generate` | admin | `{names, key, autoRenew}`: make a self-signed certificate, and serve HTTPS with it. `names` holds up to 50 host names and addresses. `key` is `rsa-4096` (the default), `rsa-2048`, `rsa-8192`, `ec-256`, or `ec-384`. Turning HTTPS on signs everyone out. Replacing a certificate does not. |
| `POST /api/https/renew` | admin | Make a new certificate in place of a generated one, for the same names with the same kind of key. HTTPS stays on or off as it was. `409` for an uploaded certificate. |
| `PATCH /api/https` | admin | `{autoRenew}`: whether NerdPoll renews its generated certificate by itself, 60 days before the expiry. `409` for an uploaded certificate. |
| `POST /api/https/check` | admin | Read the [files](#https-files) and make a test connection with them. Changes nothing. Answers `{check}`. |
| `PUT /api/https` | admin | Store the [files](#https-files), and serve HTTPS with them from the next connection on. A signing request is gone once its certificate is stored. Turning HTTPS on signs everyone out. Replacing a certificate does not. |
| `POST /api/https/request` | admin | `{names, key, organization, unit, city, state, country}`: make a private key and a [signing request](https.md#get-a-certificate-from-a-ca) for a CA. `names` and `key` are as for `generate`. The rest is optional, and `country` is a code of two letters. Answers `201` with the state, and the request in it. HTTPS stays as it is. `409` while another request waits. |
| `GET /api/https/request` | admin | Download the signing request as a `.csr` file (PEM). `404` when there is none. |
| `DELETE /api/https/request` | admin | Delete the signing request and its private key. A certificate made from it can no longer be used. |
| `POST /api/https/on` | admin | Turn HTTPS on again with the stored certificate. Signs everyone out. |
| `POST /api/https/off` | admin | Go back to plain HTTP. The certificate stays stored. Signs everyone out. |
| `DELETE /api/https/certificate` | admin | Delete the certificate and its key. `409` while HTTPS uses it. |
| `POST /api/https/authorities` | admin | `{authorities}`: add CA certificates to the trust store. Answers `201` with `{added, known}`, or `200` when all were there. |
| `DELETE /api/https/authorities/:id` | admin | Remove a CA from the trust store. `409` for the CA of NerdPoll's own certificate. |
| `GET /api/https/authorities/:id` | user | Download a CA certificate as a `.crt` file. `:id` is its SHA-256 fingerprint in hex, without colons. |

#### HTTPS files

Each file is PEM text, or the file's bytes in base64. See [the files NerdPoll takes](https.md#files-nerdpoll-takes).

| Field | What it holds |
| --- | --- |
| `certificate` | Required. The identity certificate, or a PFX file with the certificate and its key. |
| `key` | The private key, when it is in a file of its own. |
| `password` | The password of the PFX file or the key. |
| `signed` | `true` takes only the certificate a CA made from the signing request. It uses the key NerdPoll made, and no other. `409` when there is no request. Without `signed`, a certificate made from the request needs no `key` either. |
| `authorities` | Up to 20 files with the CA certificates. |
| `anyway` | `true` takes a certificate that browsers turn down. Without it, that is a `400` with the reasons in `details.refusals`. |

A check answers with:

- `ok`: whether the files can be used.
- `problems`: `{field, text}` for each reason they cannot.
- `refusals`: why browsers turn the certificate down, though other programs may take it.
- `warnings`: what else to know, such as a host name it does not cover, or names of the signing request that the CA left out.
- `certificate`: the certificate, with its `chain` up to the CA at the top.
- `adds`: the CAs it would add to the trust store.

#### HTTPS fields

| Field | What it holds |
| --- | --- |
| `on` | `true` while NerdPoll takes HTTPS only. |
| `heldOff`, `offByEnvironment` | `NERDPOLL_HTTPS=off` is set. `heldOff` is `true` when HTTPS would be on without it. |
| `certificate` | `null`, or its `name`, `names`, `issuer`, `key`, `fingerprint`, dates, `chain`, `daysLeft`, `expiring` (60 days or less left), `expired`, `addedAt`, `addedBy`, `generated` (NerdPoll made it), and `autoRenew`. |
| `request` | `null`, or the signing request that waits for a CA: its `names`, `subject`, `key`, `csr` (PEM), `createdAt`, and `createdBy`. |
| `authorities` | The trust store. `used` marks the CA of NerdPoll's own certificate. |
| `reached` | How this request came: `https`, `proxy` (through a proxy that speaks HTTPS), or `http`. |
| `runs` | How NerdPoll runs, as far as it knows: `docker`, `service` (started by systemd), or `terminal`. |
| `host`, `coversHost` | The host name of this request, and whether the certificate is for it. |
| `suggestedNames` | The names and addresses NerdPoll knows for itself, to generate a certificate with. |

#### HTTPS expiry fields

NerdPoll looks once a day, and at once when the certificate changes.

| Field | What it holds |
| --- | --- |
| `checkedAt` | When it last looked. |
| `daysLeft`, `expired` | What was left then. |
| `due` | `true` with 60 days or less left: time to warn. |
| `name`, `notAfter` | The certificate and its expiry. |
| `generated`, `autoRenew` | Whether NerdPoll made it, and renews it by itself. |

#### Scan settings

| Field | Default | Range | What it sets |
| --- | --- | --- | --- |
| `allowUserScans` | `false` | | Whether viewers and operators may start and cancel scans. |
| `scanHistoryPerNetwork` | 50 | 5–1000 | Scan runs kept for each network. |
| `maxConcurrentScans` | 2 | 1–8 | Scans at once. |
| `endpointsPerDevice` | 2000 | 100–50000 | Endpoints kept for each device. |
| `endpointRetentionDays` | 30 | 1–365 | Days an endpoint stays after it was last seen. |
| `changeRetentionDays` | 90 | 1–3650 | Days change history is kept. |
| `webhookLogDays` | 30 | 1–365 | Days the webhook delivery log is kept. |
| `configBackupsPerDevice` | 50 | 1–1000 | The [configuration backups](discovery.md#configuration-backups) each device keeps. |
| `mcpEnabled` | `false` | | Whether the [MCP server](mcp.md) answers. Turning it off ends its open sessions. |
| `mcpChanges` | `false` | | Whether its [tools that change something](mcp.md#tools-that-change-something) work, for a scan or admin token. |

#### Device messages

A device's SNMP trap or syslog message can [start a scan of it](discovery.md#device-messages). The settings:

| Field | Default | Range | What it sets |
| --- | --- | --- | --- |
| `deviceMessages` | `false` | | Whether NerdPoll listens. |
| `trapPort`, `syslogPort` | 1162, 1514 | 0–65535 | The UDP ports. 0 leaves one out. They cannot be the same. |
| `messageRescanMinutes` | 5 | 1–1440 | A device is scanned at most once in this many minutes. |

`GET` and `PUT /api/settings` also answer with `deviceMessages`, beside `settings`. Its counts are since NerdPoll started:

| Field | What it is |
| --- | --- |
| `listeners` | For `trap` and `syslog`: `state` (`off`, `open`, or `failed`), `port`, and `error`. |
| `counts` | For `trap` and `syslog`: `rescan` (about a change), `ignored` (about something else), `unknown` (from no device's address), and `dropped` (more than 1,000 a second). |
| `scans` | The scans messages started. |
| `lastUnknown` | The last address that was no device's. Empty for anyone but an administrator. |

A scan that a message started has the `trigger` `message`, the subjects in `requestedBy`, such as `link`, and the devices it read in `deviceIds`. For every other scan, `deviceIds` is `null`.

#### Crypto scan limits

The [crypto scan limits](crypto.md#limits-and-settings):

| Field | Default | Range | What it sets |
| --- | --- | --- | --- |
| `cryptoConnectionsPerSecond` | 20 | 1–500 | New connections a second, for the whole scan. |
| `cryptoMaxInFlight` | 16 | 1–128 | Connections open at once, for the whole scan. |
| `cryptoPerHost` | 2 | 1–8 | Connections open at once to one address. |
| `cryptoTimeoutMs` | 3000 | 500–15000 | How long to wait for a connection or a handshake. |
| `cryptoExpiryWarningDays` | 30 | 1–365 | How soon a certificate's expiry is a finding. |

#### Single sign-on fields

| Field | Default | What it sets |
| --- | --- | --- |
| `enabled` | Required | Whether single sign-on is on. |
| `name` | Empty | The provider's name on the sign-in button. |
| `issuer`, `clientId` | Empty | The provider's issuer address, and NerdPoll's client ID there. |
| `clientSecret` | | Left out keeps it, `null` removes it. |
| `scopes` | `openid profile email` | Must hold `openid`. |
| `usernameClaim`, `groupsClaim` | `preferred_username`, `groups` | The claims with the user name and the groups. |
| `adminGroups`, `operatorGroups`, `viewerGroups` | Empty | One group a line. A user in several gets the highest role. |
| `defaultRole` | `none` | What a user in no listed group gets: `none` (no access) or `user` (viewer). |
| `localSignIn` | `everyone` | `everyone`, or `builtin`: only the built-in admin signs in with a password. |
| `redirectUri` | Empty | The address the provider sends the browser back to. Empty for NerdPoll's own address. |
| `allowHttp` | `false` | Allow `http://` addresses. |

In the answer, `settings` has `hasClientSecret`, never the secret. `redirectUri` is the address to register at the provider.

The test reports the endpoints, signing algorithms, PKCE, and the number of signing keys.

### Cluster

An API token reaches the two `GET` routes here. An `admin` token also reaches `switchover`. Except for a new join token, each change answers with the cluster as it is afterwards.

| Method and path | Who | What it does |
| --- | --- | --- |
| `GET /api/cluster` | user | What this NerdPoll is among [distributed nodes](distributed.md). See [Cluster fields](#cluster-fields). |
| `GET /api/cluster/nodes/:id` | user | One node on either master. See [Node details](#node-details). |
| `POST /api/cluster/master` | admin | Make this NerdPoll the master of a new cluster, or of the one a restored database holds. Answers `201`. See [Make or join a cluster](#make-or-join-a-cluster). |
| `PUT /api/cluster` | admin | Change the master's cluster name and address: `{clusterName, address}`. |
| `POST /api/cluster/join` | admin | Join a cluster: `{token, nodeName, address?}`. See [Make or join a cluster](#make-or-join-a-cluster). |
| `POST /api/cluster/leave` | admin | Leave the cluster. The master must be its last node. `note` says what is left to do, such as removing this node on a master that did not answer. |
| `PUT /api/cluster/ha` | admin | On the master: `{autoTakeover}`, whether the HA master takes over by itself. |
| `POST /api/cluster/switchover` | admin | On the master: hand the master role to the HA master, with every change. `409` when its copy is not in step. |
| `POST /api/cluster/copy` | admin | On either master: the HA master takes a whole new copy. Answers `202` at once. `409` when the two are not connected, or a copy is under way. |
| `POST /api/cluster/compare` | admin | On the master: compare the HA master's copy with this one. Answers `202` at once, and the result is in `ha.comparison`. `409` when the copy is not in step, or a comparison is under way. |
| `POST /api/cluster/takeover` | admin | On the HA master: take the master's place. `409` while the master answers, and while there is no copy yet. |
| `POST /api/cluster/tokens` | admin | Make a [join token](#join-tokens): `{code, role?, replaces?}`. Answers `201` with `{token, expiresAt}`. |
| `DELETE /api/cluster/tokens/:id` | admin | Withdraw a join token that was not used. |
| `PATCH /api/cluster/nodes/:id` | admin | Rename a node: `{name, address?}`. `address` is for the HA master only: where the other nodes reach it. |
| `DELETE /api/cluster/nodes/:id` | admin | Remove a node. It is shut out at once. |

#### Cluster fields

| Field | What it holds |
| --- | --- |
| `role` | `standalone`, `master`, `standby` (the HA master), or `slave`. |
| `cluster`, `node` | The cluster's name, and this node's id and name. |
| `listener` | On either master, its cluster port: `{address, port, open, error, localOnly}`. |
| `ha` | `null` without an HA master, else `{autoTakeover, standby, copy, behindSeconds, problem, takeover, comparison}`. |
| `master` | On a slave or the HA master: `{name, address, reachable, lastContactAt, error, removed}`. |
| `joining` | A join with `NERDPOLL_JOIN` that has not worked yet. |
| `masters` | On a slave, each master it knows: `{id, name, address, active, state, ms}`. |
| `jobs` | On a slave, how many reads it has under way. |
| `nodes` | On either master, every node, with the [node fields](#node-fields). |
| `links` | On either master, every [connection](#node-details) between two nodes. |
| `joinTokens` | Administrators only: the ones not used yet, never the token. |
| `restored` | The cluster a restored backup holds, which this NerdPoll can take up again. |
| `defaults` | The name, port, and address the forms start with. |

In `ha`:

- `standby` is the HA master's name.
- `copy` is `in_step`, `copying`, `behind`, or `offline`.
- `takeover`, on the HA master while the master is silent, is `{note, inSeconds}`.
- `comparison`, on the master, is `{running, at, tables, rows, differ, problem}`. `at` is `null` before the first one. `differ` lists the tables that are not the same, each `{table, here, there}` with its number of rows on the master and on the HA master. `here` and `there` are equal when only values differ.

#### Node fields

| Field | What it holds |
| --- | --- |
| `role`, `active` | `master` or `slave`. `active` is `true` for the master in charge. |
| `state` | `online`, `offline`, `version`, or `away`. |
| `misses` | The masters a slave says it does not reach. |
| `version`, `address`, `lastSeenAt` | Its version, its address, and its last contact. |
| `networks` | The networks it polls: `{id, name, only}`, `only` when no other node does. |
| `jobs` | How many reads it has under way: an address of a discovery scan, or a port of a crypto scan. |

- **`version`:** the node answers but runs another version, so it gets no work.
- **`away`:** the node answers but works for another master, which took over while this one was cut off from it.

#### Node details

| Field | What it holds |
| --- | --- |
| `node` | The [node fields](#node-fields). |
| `facts` | What the node says of itself: `{host, container, os, kernel, arch, node, cpus, memory, addresses, startedAt}`. `memory` is in bytes, and `node` is the Node.js version. Each address is `{name, address}`, with the name of its interface. `null` until it has said so. |
| `runningSince` | When NerdPoll started on it, by the master's clock. |
| `reads` | The reads it finished: `{done, since}`, or `null`. |
| `links` | Its connections: `{from, to, kind, state, ms}`. |
| `problems` | Its latest warnings and errors since it started, newest first: `{at, level, text}`. At most 20, and `null` unless you are an administrator. |
| `history` | What happened to it in the cluster, newest first: `{at, kind, detail}`. At most 200. |
| `installedOn` | For a [polling agent](agent.md) NerdPoll installed, its switch: `{address, device}`. |

In a connection:

- `from` and `to` are node ids.
- `kind` is `work` (a slave to its master), `spare` (a slave to the HA master), or `copy` (the master to the HA master).
- `state` is `up`, `down`, or `unknown`.
- `ms` is how long the last answer took, or `null`.

#### Make or join a cluster

- **Master:** send `{clusterName, nodeName, address}`. `address` is a name or IP address, with a port if it is not 8791. It opens the cluster port.
- **Join:** the token says whether this NerdPoll joins as a slave or as the HA master. An HA master must give the `address` the other nodes reach it by. Its own data is then replaced.

#### Join tokens

| Field | Default | What it is |
| --- | --- | --- |
| `code` | Required | A current six-digit code from your authenticator app. |
| `role` | `slave` | What the node becomes: `slave`, or `master`, the HA master. `409` when there is one. |
| `replaces` | | The id of a slave whose place the machine takes, with its name and networks. See [Replace a slave](distributed.md#replace-a-slave). |

The token is in this answer only. It works once and expires after an hour. It needs two-factor sign-in turned on, and answers `403` without it. There are 5 code attempts a minute.

### Polling agents

The [polling agent](agent.md) runs on a switch and works as a slave of the cluster. An API token reaches only the first two routes. The others change a switch or let a machine into the cluster, so they take an administrator's own session.

| Method and path | Who | What it does |
| --- | --- | --- |
| `GET /api/agents` | user | The agent's file and the agents NerdPoll installed: `{file, problem, installs}`. See [Agent fields](#agent-fields). |
| `GET /api/agents/package` | admin | The agent's file, as a `docker save` archive. |
| `POST /api/agents/commands` | admin | The commands to install one by hand, with a new join token: `{platform, settings or name, code}`. Answers `201`. See [Commands to type yourself](#commands-to-type-yourself). |
| `POST /api/agents/check` | admin | Read a switch and say what an installation would change: `{address, credentialId, settings}`. Changes nothing. See [Check, then install](#check-then-install). |
| `POST /api/agents` | admin | Install an agent on a switch: the fields of the check, `plan`, and `code`. Answers `201` at once; the work goes on. |
| `GET /api/agents/:id` | admin | One agent, with the log of the last work on its switch. |
| `POST /api/agents/:id/check` | admin | What an update or a removal would change: `{action, credentialId, save?, allowUnsigned?}`. Changes nothing. |
| `POST /api/agents/:id/change` | admin | Update or remove it: the fields of that check, `plan`, and `code`. |
| `DELETE /api/agents/:id` | admin | Forget the entry, for a switch that is gone. It changes neither the switch nor the cluster. |

#### Agent fields

`file` is `{name, image, version, arch, size, sha256}`, or `null` when this installation cannot make the file. `problem` then says why. Each entry of `installs` has:

| Field | What it holds |
| --- | --- |
| `name`, `address`, `device` | The node's name, the switch's address, and its model and version. |
| `credentialId` | The SSH credential used last, or `null` when it was deleted. |
| `settings` | The agent's own address, port, and VLAN, as below. |
| `version`, `outdated` | The version installed, and whether it differs from this NerdPoll's. |
| `status` | `working`, `installed`, or `failed`. `error` says why it failed. |
| `action` | What was done last: `install`, `update`, or `remove`. |
| `node` | Its node in the cluster, `{id, name, state}`, or `null`. |
| `startedBy`, `startedAt`, `finishedAt` | Who started the last work, and when. |

#### Commands to type yourself

`platform` is `iosxe`, with the `settings` below, or `docker`, with the node's `name`. The answer is `{steps, expiresAt, warning}`. Each step has a `title` and its `commands`. The commands hold a join token: it works once and expires after an hour.

#### Check, then install

The `settings` of an agent on a switch:

| Field | Default | What it is |
| --- | --- | --- |
| `name` | Required | The node's name: letters, digits, dots, dashes, and underscores. |
| `port` | Required | `app` for the application port, `management` for the management port. |
| `vlan` | `null` | The VLAN of the agent, on the application port. |
| `address`, `prefix`, `gateway` | Required | The agent's own IPv4 address, its prefix length, and its gateway. |
| `dns` | Empty | A DNS server. Required when the master is known by name. |
| `allowUnsigned` | `false` | Let the switch run applications that are not signed. |
| `save` | `true` | Save the switch's configuration at the end. |

- **`address`:** the switch's address, with a port if SSH is not on 22.
- **`credentialId`:** an SSH credential with privilege 15.
- **The check answers** `{ready, facts, findings, hostKey, hostKeyKnown, file, steps, plan}`. A finding with the level `problem` stops the installation.
- **`plan`** stands for the steps you were shown. The installation answers `409` when the switch would now need other steps.
- **`code`** is a current six-digit code from your authenticator app, with the same limits as for a [join token](#join-tokens).
- Ask `GET /api/agents/:id` until `status` is not `working`. A removed agent answers `404`.

### Audit log

| Method and path | Who | What it does |
| --- | --- | --- |
| `GET /api/audit` | admin | The audit log, newest first. `?search=` filters. |
| `GET /api/audit/export.csv` | admin | The audit log as a [CSV file](features.md#exports), newest first, at most 100,000 entries. `?search=` filters. |

## See also

- [Using NerdPoll with other tools](integrations.md)
- [Users, roles, and sign-in](users.md)
- [Security](security.md)
- [Configuration](configuration.md)
- [Sending diagrams to NerdGram](nerdgram.md)
- [Webhooks](webhooks.md)
- [Monitoring](monitoring.md)
