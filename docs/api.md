# HTTP API

The JSON API that the web app uses, for scripts that read the inventory or start scans, and the API tokens they sign in with.

[Back to the documentation index](README.md)

## Contents

- [Before you start](#before-you-start)
- [API tokens](#api-tokens)
  - [Token roles](#token-roles)
  - [What a token cannot do](#what-a-token-cannot-do)
  - [When a token stops working](#when-a-token-stops-working)
- [Sign in from a script](#sign-in-from-a-script)
  - [Two-factor sign-in](#two-factor-sign-in)
  - [A script account](#a-script-account)
- [Examples](#examples)
- [Topology](#topology)
  - [Topology fields](#topology-fields)
  - [Reading a topology](#reading-a-topology)
- [Requests and responses](#requests-and-responses)
  - [Errors](#errors)
  - [Pages](#pages)
  - [Secrets](#secrets)
- [Routes](#routes)
- [See also](#see-also)

## Before you start

- The API is at `/api` on the same address as the web app, for example `http://127.0.0.1:8790/api`.
- It is the web app's own API. It is not versioned yet and may change between releases; the [changelog](../CHANGELOG.md) names changes that affect it. Pin a version when you depend on it.
- It uses the same sign-in and the same roles as the web app. A viewer can read; changes to configuration need an administrator. See [Roles](users.md#roles).
- A script uses an [API token](#api-tokens): an administrator makes one on the **API tokens** page and the script sends it in an `Authorization` header. A script can also [sign in](#sign-in-from-a-script) with a user name and password and keep the session cookie.
- Every call is checked and recorded like a click in the web app. Sign-ins, changes, scans, and CSV exports appear in the [audit log](users.md#audit-log).

## API tokens

An API token lets a script call the API without a password, a session cookie, or a two-factor code. An administrator makes one on the **API tokens** page (under **Configuration**), gives it a name, a [role](#token-roles), and a lifetime (30, 90, 180, or 365 days; 90 by default), and confirms with a current code from their authenticator app. A token can be made only by an administrator who has turned on two-factor sign-in, and a recovery code does not count.

The token is shown once, when it is made. It starts with `np_` and is 46 characters long. Copy it into the script's secret store; NerdPoll keeps only a SHA-256 hash of it and its first 11 characters (its *prefix*, such as `np_Ab12Cd34`), so it cannot show the token again. If it is lost, delete it and make another.

Send it as a bearer token:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" http://127.0.0.1:8790/api/auth/me
```

The answer names the administrator who made the token and the token itself: `{"user":{...},"token":{"name":"Inventory export","prefix":"np_Ab12Cd34","role":"viewer","expiresAt":"..."}}`. Read the token from a file or an environment variable, never from the command line of a shared machine, where other users can see it in the process list.

- Only an `Authorization` header that starts `Bearer np_` is read as a token. NerdPoll ignores any other `Authorization` header, such as one a reverse proxy adds for its own sign-in, and goes on to the session cookie.
- A request with a token is checked as that token only. A token that is unknown, expired, or deleted answers `401` with `{"error":"The API token is not valid: it is unknown, expired, or was deleted.","code":"unauthorized"}`, even when a good session cookie comes with it. More than 30 bad tokens a minute from one address answer `429`.
- A token has no password to change and no second factor, so the password-change and two-factor setup gates of a session do not apply to it.
- A token needs no `Origin` header and is not affected by the cross-site check, which is for browsers.

### Token roles

| Role | What it may call |
| --- | --- |
| `viewer` | Every *user* route in the [table](#routes): it reads. It never starts a scan, even when **Settings & outputs** lets viewers scan. |
| `scan` | What `viewer` may, and the *scan* routes: start and cancel scans. |
| `admin` | Every route a signed-in administrator may call, except those in [What a token cannot do](#what-a-token-cannot-do). |

Give each script the smallest role it needs. Prometheus needs only a `viewer` token to read [`/api/metrics`](monitoring.md).

What a token does is recorded under the name `<administrator> via token <prefix>`, such as `admin via token np_Ab12Cd34`: in the audit log, and as the scan's requester. Each call that changes something (any method but `GET`) also writes a `token.use` entry, except a call to the MCP server, which writes one `mcp.session` entry when a session opens and one when it ends. The `token.use` entry has the method, path, and status, such as `POST /api/networks/3/scan → 202`, whether it was allowed or not. Reads are not written to the audit log, so a script that polls does not flood it, except exports (a CSV, JSON, or CBOM file), which are recorded with how many rows they held; the **API tokens** page shows each token's last use, the address it came from, and how many calls it has made.

### What a token cannot do

An API token can never reach these routes. They answer `403` with `{"error":"An API token cannot be used here. Sign in to the web interface for this.","code":"forbidden"}`, whatever the token's role:

- `/api/auth/*` (sign-in, two-factor sign-in, single sign-on, sign-out), except `GET /api/auth/me`;
- the single sign-on settings, `/api/settings/oidc`;
- `/api/profile` and everything under it: a token cannot change a password or two-factor settings;
- `/api/users` and everything under it: a token cannot create, change, or delete a user;
- `/api/tokens` and everything under it: a token cannot list, make, or delete tokens;
- any change under `/api/cluster`: a token can read the cluster, but cannot make one, join one, or let a node in.

### When a token stops working

A token stops working, and answers `401`, when:

- it expires;
- an administrator deletes it on the **API tokens** page (it stops at once);
- the administrator who made it is disabled or is no longer an administrator (it works again if they are enabled or made an administrator again before it expires);
- the administrator who made it is deleted (their tokens are deleted with them).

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

If the account must change its password, every call except the password change answers `403` with `{"error":"Change your password to continue.","code":"password_change_required"}`. Sign in to the web app once and set a new password, or call `POST /api/profile/password` with `{"currentPassword":"...","newPassword":"..."}`.

The built-in `admin` must also use two-factor sign-in. Until it is set up (`"mfaSetupRequired": true` in `/api/auth/me`), every call except `GET /api/auth/me`, `POST /api/auth/logout`, `GET /api/profile`, `POST /api/profile/mfa/setup`, and `POST /api/profile/mfa/enable` answers `403` with `"code":"mfa_setup_required"`. Use a separate administrator account for scripts.

### Two-factor sign-in

When the account has two-factor sign-in, `/api/auth/login` answers `{"mfaRequired":true}` and sets a short-lived cookie. Send the current code with the same cookie file, within 5 minutes:

```bash
curl -s -b nerdpoll.cookies -c nerdpoll.cookies -H 'Content-Type: application/json' -d '{"code":"123456"}' http://127.0.0.1:8790/api/auth/mfa
```

A script cannot read codes from a phone, so this is mainly for tools that ask a person for the code.

### A script account

Prefer an [API token](#api-tokens). To sign in with a password instead, create the script's own user with the viewer role (`"role":"user"` in the API) when it only reads, and give it a long random password that it reads from a file or a secret store, not from the command line. Viewers can also start and cancel scans when **Settings & outputs** allows it. Use an administrator account only when the script must change configuration.

## Examples

All examples send an [API token](#api-tokens) from `$NERDPOLL_TOKEN`. With a session instead, replace `-H "Authorization: Bearer $NERDPOLL_TOKEN"` with `-b nerdpoll.cookies`.

Find devices (any token role), 50 to a page, sorted by address:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" 'http://127.0.0.1:8790/api/devices?search=core&status=up&sort=ip&pageSize=50'
```

The answer has `items`, `total`, `page`, `pageSize`, `pages`, and `vendors` (every vendor in the inventory, for a filter list). Each item has the device's `id`, `name`, `managementIp`, `hostname`, `sysName`, `sysDescr`, `sysObjectId`, `sysObjectName`, `sysLocation`, `sysContact`, `uptimeSeconds`, `vendor`, `platform`, `osVersion`, `model`, `serial`, `role`, `site`, `status` (`up`, `reachable` for a device that answers TCP but neither SNMP nor SSH, shown as **no management access**, or `unreachable`), `tcpAnswer` (with `reachable`, the ports that answered, such as `22 open, 443 refused`; else empty), `polledVia` (`snmp`, `ssh` for a device that answers only SSH, `gnmi` for a device read over gNMI, or `aws`, `azure`, `gcp`), `snmpVersion`, `snmpCredentialName`, `gnmiCredentialName` (the gNMI credential that answered, for a device read over gNMI; else empty), `sshHostKey`, `networkId`, `networkName`, `interfaceCount`, `neighborCount`, `endpointCount` (endpoints learned on its access ports, when its network collects them), `firstSeenAt`, `lastSeenAt`, `lastPolledAt`, and `staleSince` (when the device went [stale](discovery.md#stale-devices), or `null`).

One device, with its interfaces, neighbors, routing peers, and links:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" http://127.0.0.1:8790/api/devices/12
```

- Each interface has `ipv4` and `ipv6`, lists of `{address, prefix}`, `vrf`: the VRF, or for a cloud subnet its VPC, empty for the default table or when there is none, `memberOf`: the port-channel the interface is a member of, empty when none, and `switchport`: `null` on a routed port or one the device did not place in a VLAN, otherwise `{mode, accessVlan, nativeVlan, trunkVlans}`, where `mode` is `access` (with `accessVlan`) or `trunk` (with `nativeVlan`, or `null` when none is untagged, and `trunkVlans`, a list of VLAN IDs, or `null` when the trunk carries every VLAN).
- `vlans` lists the switch's VLANs as `{id, name}`, by ID; `name` is empty when the switch gives none. See [VLANs](discovery.md#vlans).
- Each neighbor has `protocol` (`cdp` or `lldp`), `source` (`snmp` or `ssh`), the remote name, interface, platform, and `remoteIp`, with `remoteIpSource`: empty when the neighbor reported the address, `arp` or `dns` when NerdPoll found it. `knownDeviceId` is set when NerdPoll polled the neighbor.
- Each entry in `routingPeers` has `protocol` (`ospf` or `bgp`), `source` (`snmp` or `ssh`, or `aws`, `azure`, or `gcp` for a cloud gateway's or router's BGP session), `localInterface`, `localAddress`, `remoteAddress`, `remoteId` (the router ID), `localId` (the device's own BGP identifier or OSPF router ID for the session, empty when the source does not say), `remoteAs`, `state`, `up`, `vrf`: the VRF the session is in, empty for the default table (and for a cloud session), and `knownDeviceId`: the device at the peer's address (for a peer in a VRF, the one device that holds it in that VRF or in no VRF), or, for a [hybrid link](cloud.md#hybrid-links), the device at the other end of the session. A link-local IPv4 address names a device only through a hybrid link. A peer with no address, or a link-local IPv6 one (an OSPFv3 neighbor), names the device whose own sessions report its router ID, or else the device that holds that router ID as an address; see [IPv6 routing peers](discovery.md#ipv6-routing-peers). `protocol` is `ospf` for OSPFv2 and OSPFv3 alike: an OSPF peer whose address is not IPv4 is OSPFv3.
- A resource read from a cloud account has `polledVia` `aws`, `azure`, or `gcp`, `cloudResourceId`, `cloudAccount` (the AWS account, Azure subscription, or GCP project), and `cloudRegion` (the AWS region, Azure location, or GCP region or zone) on `device`, an empty `managementIp` unless it has one (an instance), and `cloud`: `{facts, routes}`, where `facts` is a map of what the provider reports and each route has `table`, `destination`, `target`, and `state`. `cloud` is `null` for a polled device.
- Each entry in `links` is a line NerdGram draws: `kind` (`cloud`, `cdp`, `lldp`, `ospf`, `bgp`, or `subnet`), `inferred`, `label`, `localInterface`, `remoteDeviceId` (or `null` for a device NerdPoll did not poll; set for a device in another network that a [hybrid link](cloud.md#hybrid-links) reaches), `remoteName`, `remoteInterface`, and `members`: for a port-channel link, the member ports as `localInterface` and `remoteInterface` pairs, and otherwise empty.

The inventory as CSV, with the same filters as the list:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" -o devices.csv 'http://127.0.0.1:8790/api/devices/export.csv?status=up'
```

Start a scan of network 3 (a `scan` or `admin` token), then follow it:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" -X POST http://127.0.0.1:8790/api/networks/3/scan
```

The answer is `202` with `{"run":{...},"alreadyRunning":false}`. If that network is already scanning, the answer is `200`, `alreadyRunning` is `true`, and `run` is the scan in progress. Read the run, and its log, by its `id`:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" http://127.0.0.1:8790/api/scans/41
```

`run.status` is `queued`, `running`, `completed`, `failed`, or `cancelled`. Poll every few seconds until it is one of the last three. Once it is, `run.changeCount` is how many changes the scan found since the scan before and `run.changeSummary` sums them up, such as `1 device found, 1 link lost` (empty when there were none). `changeCount` is `null` while the scan runs, and for a run from before change history. `run.networkKind` is `devices`, `aws`, `azure`, or `gcp`; for an AWS network, `hostsTotal` and `hostsDone` count regions, for an Azure network subscriptions, for a GCP network projects, and `devicesFound` counts resources.

What changed in network 3 in the last 24 hours, links only:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" "http://127.0.0.1:8790/api/changes?networkId=3&kind=link_gained,link_lost&since=$(date -u -d '24 hours ago' +%Y-%m-%dT%H:%M:%SZ)"
```

The answer has `items`, `total`, `page`, `pageSize`, `counts` (how many of each kind match, such as `{"link_lost":1}`), and `summary` (the same in words, as the scan log has it). Items are newest first, and the changes of one scan in the order it found them. Each has `id`, `at`, `networkId`, `networkName`, `runId` (`null` once the run is pruned from scan history), `deviceId` (`null` once the device is deleted), `deviceName`, `otherDeviceId` (the device at a link's far end, when NerdPoll holds it), `kind`, `subject` (the interface, link, or routing peer), `before`, `after`, and `description` (the change in words). The kinds are `device_found`, `device_moved`, `device_removed`, `device_status`, `os_changed`, `serial_changed`, `interface_added`, `interface_removed`, `interface_status`, `interface_addresses`, `link_gained`, `link_lost`, `hybrid_link_gained`, `hybrid_link_lost`, `peer_up`, `peer_down`, `component_added`, `component_removed`, and `component_replaced` (a part of the device's [hardware](discovery.md#hardware); `subject` is its name, and `before` and `after` its model and serial number), and `config_changed` (a newer [configuration backup](discovery.md#configuration-backups); `subject` is `configuration`, `before` names the backup before, such as `backup 12`, and `after` the new one with the lines added and removed, such as `backup 15 (+3 −1 lines)`; never a line of either). See [Change history](discovery.md#change-history).

Look up an OID name, or the OID of a name:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" 'http://127.0.0.1:8790/api/mibs/translate?oid=1.3.6.1.2.1.1.5.0'
```

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" 'http://127.0.0.1:8790/api/mibs/translate?name=SNMPv2-MIB::sysName'
```

The answers are `{"oid":"1.3.6.1.2.1.1.5.0","name":"SNMPv2-MIB::sysName.0"}` and `{"name":"SNMPv2-MIB::sysName","oid":"1.3.6.1.2.1.1.5"}`. A name can leave out its module (`?name=sysName`) and can end in an instance (`?name=sysName.0` gives `1.3.6.1.2.1.1.5.0`). When nothing matches, `name` or `oid` is `null`.

Send one network to a NerdGram connection now (an `admin` token):

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" -H 'Content-Type: application/json' -d '{"networkId":3}' http://127.0.0.1:8790/api/nerdgram/1/sync
```

Without `networkId`, every network the connection sends is sent. Each entry in `results` has `networkId`, `networkName`, `path`, `ok`, and `message`, and `url`, which opens the diagram in NerdGram, when NerdGram holds it. A diagram whose network, combined name, or folder was renamed since NerdGram took it is renamed there first, and `message` says so: `Renamed NerdPoll/HQ.mmd to NerdPoll/HQ campus.mmd in NerdGram. Sent 7 devices.` The connection's [combined diagram](nerdgram.md#combined-diagrams), when it has one and the sync covers one of its networks, comes last, with `networkId` `null`, its name as `networkName`, and `combined: true`. A NerdGram failure does not fail the call: it shows as `"ok":false` with the reason in `message`, as **Test** does.

## Topology

A whole network in one call: its devices, every interface, the links NerdPoll draws between them, routing peers, VLANs, and, when you ask, endpoints. It is the same data the device pages and NerdGram's diagrams come from, with the same link rules, so a script, a CMDB, or a monitoring system can read the network without calling each device. The format is NerdPoll's own and does not change with NerdGram's. See [Using NerdPoll with other tools](integrations.md).

One network (any token role):

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" http://127.0.0.1:8790/api/networks/3/topology
```

Several networks as one document, for example a WAN and the AWS account it connects to:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" 'http://127.0.0.1:8790/api/topology?networkIds=3,4'
```

Both take two options, each `true` or `false` (`false` by default), and the Map's overlay:

- `omitStale=true` leaves [stale devices](discovery.md#stale-devices) out, with their interfaces, routing peers, VLANs, and links. A link to a stale device that is left out becomes a link to a neighbor at the edge, as in a NerdGram diagram. `leftOutStale` says how many were left out. The network's own **Leave stale devices out of outputs** does not apply here: a script asks for it with `omitStale=true`.
- `endpoints=true` adds `endpoints`: the hosts learned on switches' access ports, for networks that [collect them](discovery.md#endpoints). Leave it off unless you need it: a large campus can have tens of thousands.
- `overlay=changes` or `overlay=crypto` adds `overlay`, the summary the [Map's overlays](features.md#overlays) draw; `none`, the default, adds nothing, so the plain document costs nothing more. With `changes`, `since` is the window: `last` (the default: each network's most recent finished scan), `24h`, `7d`, or an ISO 8601 date or time.
  - `overlay=changes`: `{ kind, since, from, devices, links, removed, total, truncated }`. `from` is when the window starts, `null` for `last`. Each of `devices` is `{ deviceId, state, count, kinds, latestAt }`: `state` is `new` (found or moved in) or `changed`, `kinds` counts its changes by kind (the kinds of `GET /api/changes`). Each of `links` is a link gained or lost between two devices NerdPoll knew before, `{ deviceId, otherDeviceId, subject, state, at }`: the latest change to each link wins, and `subject` reads as on the Changes page, the first end's interface first; `otherDeviceId` is `null` for a neighbor NerdPoll did not poll. `removed` is each device ageing removed in the window and not back by name, `{ name, networkId, at, was }`. `total` counts every change in the window; it reads at most the newest 20,000, and `truncated` is `true` when it left older ones out.
  - `overlay=crypto`: `{ kind, devices }`, each `{ deviceId, endpoints, worst, counts, keyExchange, postQuantumReady }`: `endpoints` is how many crypto endpoints are at the device's management address in its network (`0`: no crypto scan read it), `worst` its worst finding's severity or `null`, `counts` its findings by severity (the same findings as `GET /api/crypto/findings?deviceId=`, what discovery knows included), `keyExchange` how many endpoints agreed a key exchange and how many of those were post-quantum, and `postQuantumReady` that every one was. A device with no endpoint and no finding is not listed.

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" 'http://127.0.0.1:8790/api/networks/3/topology?overlay=changes&since=7d' | jq '.overlay.devices'
```

In a document of several networks, a device is listed once, and a [hybrid link](cloud.md#hybrid-links) or a neighbor link between two of the networks ends on the device itself. A link to a device in a network you did not ask for keeps that device at the edge, named in `external` with its `deviceId`.

### Topology fields

The document is JSON. Fields are never removed or renamed within one `schemaVersion`; new fields can be added, so ignore fields you do not know.

| Field | What it holds |
| --- | --- |
| `format` | Always `nerdpoll.topology`. |
| `schemaVersion` | `1`. A change that removes or renames a field raises it. |
| `generatedAt` | When NerdPoll built the document, in ISO 8601. |
| `networks` | The networks asked for, in that order: `{id, name, kind, nerdgram}`, where `kind` is `devices`, `aws`, `azure`, or `gcp`, and `nerdgram` lists the [diagrams NerdGram holds](nerdgram.md#links-back-to-nerdgram) that draw the network. |
| `devices` | One per device, by name: `id`, `networkId`, `name`, `managementIp`, `hostname`, `vendor`, `platform`, `osVersion`, `model`, `serial`, `role`, `site`, `status` (`up`, `reachable`, or `unreachable`), `polledVia` (`snmp`, `ssh`, `gnmi`, `aws`, `azure`, or `gcp`), `cloudResourceId`, `cloudAccount`, `cloudRegion` (empty for a polled device), `firstSeenAt`, `lastSeenAt`, `staleSince` (or `null`), and `nerdgram`: each diagram NerdGram holds that draws the device's network, so an app can link to the drawing. |
| `nerdgram` | On each network and device: one `{connection, path, url}` for each diagram a [NerdGram connection](nerdgram.md#links-back-to-nerdgram) that is on has sent NerdGram and NerdGram has taken, the network's own diagram first, then each combined diagram it is in, by connection name. `path` is where NerdGram holds it; `url` opens it there, and is `null` for anyone but an administrator (an HTTP feed, which an administrator set up, always carries it). `[]` when no diagram draws it. Added within schema version 1. |
| `interfaces` | Every interface of every device, not only those with an address or a link: `deviceId`, `name`, `description`, `speedMbps` (or `null`), `mac`, `adminStatus`, `operStatus`, `ipv4` and `ipv6` (lists of `{address, prefix}`), `vrf`, `memberOf` (the port-channel it belongs to, or empty), and `switchport` (as on a [device's page](#examples), or `null`). |
| `links` | One per link, each listed once: `kind` (`cloud`, `cdp`, `lldp`, `ospf`, `bgp`, or `subnet`), `inferred` (`true` for OSPF, BGP, and shared-subnet links, which NerdGram draws dashed), `label`, `a` (`{deviceId, interface}`), `b` (`{deviceId, interface, external}`), and `members` (for a port-channel, its member ports as `{a, b}` pairs, else empty). |
| `links[].b.external` | `null` when `b.deviceId` is a device in this document. Otherwise `b.deviceId` is `null` and `external` names the far end: `{name, platform, role, address, deviceId}`, where `deviceId` is set for a device NerdPoll holds in a network not in this document, and is `null` for a neighbor it did not poll. |
| `routingPeers` | `deviceId`, then the same fields as on a [device's page](#examples): `protocol`, `source`, `localInterface`, `localAddress`, `remoteAddress`, `remoteId`, `localId`, `remoteAs` (or `null`), `state`, `up`, `vrf`, and `knownDeviceId`. |
| `vlans` | Each switch's VLANs: `{deviceId, id, name}`. |
| `components` | Each device's [hardware](discovery.md#hardware), in ENTITY-MIB order: `deviceId`, then the fields of `GET /api/devices/:id/components`. |
| `endpoints` | Only with `endpoints=true`: `{deviceId, interface, vlan, mac, ips, firstSeenAt, lastSeenAt}`, by device and then by port. |
| `leftOutStale` | How many stale devices `omitStale=true` left out; `0` otherwise. |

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

The example leaves out fields to stay short; every device, interface, and routing peer has every field in the table.

### Reading a topology

- Join `links[].a.deviceId` and `links[].b.deviceId` to `devices[].id`. A link is listed once, from one end: to list a device's links, take those where it is `a` or `b`.
- The document is built from what NerdPoll has stored, not by asking devices again, so it is as current as the last scan. `devices[].lastSeenAt` says when each device last answered.
- It holds no credential, community, or secret, and no SSH host key. A viewer token is enough to read it.
- It can be large: every interface of every device. Fetch it after a scan rather than in a tight loop; [webhooks](webhooks.md) tell you when a scan found changes, and an [HTTP feed](integrations.md#push-the-topology-after-each-scan) posts it to your app after each scan.

## Requests and responses

- Request and response bodies are JSON (UTF-8). A request with a body must send `Content-Type: application/json`; anything else is refused with `415`. The largest body is 3 MB, and 20 MB for an [imported CBOM](cbom.md#from-a-pipeline).
- Unknown fields in a body or query are refused with `400`, naming the field (`networkid: Unknown field. Check its spelling: fields are case-sensitive.`), so a typo fails loudly instead of being ignored.
- Requests that change something are refused with `403` (`Cross-site requests are not allowed.`) when they come from another site in a browser. A script that sends no `Origin` header, such as `curl`, is not affected. A script that sends one must send NerdPoll's own address.
- Times are ISO 8601 in UTC, such as `2026-12-18T09:30:00.000Z`.
- Responses are never cached (`Cache-Control: no-store`).
- Sign-in is rate limited, and accounts lock after 5 failed passwords, as in the web app. A locked account gets the same `401` as a wrong password. A `429` answer has a `Retry-After` header in seconds. Creating an API token allows 5 code attempts a minute for each administrator and address, and an address that sends 30 bad API tokens in a minute is refused for a minute.

### Errors

An error answers with a status code and a body like `{"error":"Network not found.","code":"not_found"}`. The `error` text is meant for people and may change. Use `code` in scripts. Some errors add `details`: a validation error lists every field it refused, `{"fields":[{"field":"targets","message":"..."}]}`, and a target, exclusion, or port list that cannot be read gives the lines, `{"lines":[...]}`.

| Code | Status | Meaning |
| --- | --- | --- |
| `invalid` | 400 | The body or query did not pass validation. The message names the field. |
| `unauthorized` | 401 | Not signed in, the session ended, or the API token is not valid. |
| `mfa_required` | 401 | The two-factor code was wrong. Send another. |
| `forbidden` | 403 | Signed in, but the role does not allow this, the route is one an [API token cannot reach](#what-a-token-cannot-do), or the request came from another site. |
| `password_change_required` | 403 | The account must change its password first. |
| `mfa_setup_required` | 403 | The built-in admin must set up two-factor sign-in first. |
| `not_found` | 404 | No such item, or no such API route. |
| `conflict` | 409 | The change clashes with the current state: a name already in use, the last administrator, a scan that is not running, or a stored secret that the current key cannot read. |
| `not_master` | 409 | This NerdPoll is a slave or the HA master of a [cluster](distributed.md): make the change on its master. |
| `too_large` | 413 | The body is over 3 MB (20 MB for an imported CBOM). |
| `unsupported_media` | 415 | The body is not `application/json`. |
| `rate_limited` | 429 | Too many attempts, or too many bad API tokens. Wait for `Retry-After` seconds. |
| `internal` | 500 | Something went wrong on the server. The server log has the details; the answer never does. |

### Pages

Lists that can grow take `page` (from 1) and `pageSize` (5 to 200, 25 by default; crypto findings 5 to 500, 50 by default; scan logs 10 to 500, 100 by default), and answer with `items`, `total`, `page`, and `pageSize`. The device list adds `pages`. Ask for the next page until `page * pageSize` reaches `total`.

### Changing an item

`PUT` replaces the whole item, as the forms do: a field you leave out goes back to its default, not to what was stored. Send every field you want to keep; read the item first and send it back with your change. The exceptions are the secrets (a token, a webhook or feed address or secret, a NetBox address or token: empty or left out keeps the stored one), and a network's crypto settings (`cryptoAllowed`, `cryptoUdp`, the crypto port and schedule fields: left out, each stays as it is).

### Secrets

No answer ever contains a stored secret. A credential set answers with `has`, such as `{"secret":true}` or `{"authKey":true,"privKey":true}`, a NerdGram connection with `hasToken`, and a webhook with `hasSecret` and only the origin of its address. When you change a credential, a secret field you leave out keeps its value, `null` clears it, and a string replaces it.

## Routes

**Who** is who may call the route: *anyone* (no sign-in), *user* (any signed-in user), *admin*, or *scan* (administrators, and viewers when **Settings & outputs** allows them to scan). With an API token, *user* routes need any token role, *scan* routes a `scan` or `admin` token, and *admin* routes an `admin` token; a token never reaches the routes under `/api/auth` (but `GET /api/auth/me`), `/api/profile`, `/api/users`, `/api/tokens`, or `/api/settings/oidc`. See [Token roles](#token-roles).

| Method and path | Who | What it does |
| --- | --- | --- |
| `GET /api/health` | anyone | `{"ok":true,"name":"NerdPoll1337","version":...,"install":...,"active":...,"role":...}`. `role` is `standalone`, or in a [cluster](distributed.md) `master`, `standby` (the HA master), or `slave`. `active` is `false` on the HA master and the slaves of a cluster. |
| `GET /api/health/active` | anyone | For a load balancer in front of both masters: `200` with `{"ok":true,"active":true}` on a NerdPoll that is in charge, `503` with `false` on an HA master and on a slave. |
| `GET /api/about` | user | Version, git commit, and install type. |
| `POST /api/mcp` | user | The [MCP server](integrations.md#ask-an-assistant-over-mcp): one JSON-RPC message (`initialize`, `ping`, `tools/list`, `tools/call`, or a notification) over Streamable HTTP. `403` while it is off. Its thirteen tools only read. |
| `DELETE /api/mcp` | user | Ends the MCP session named by the `Mcp-Session-Id` header, which must be one this caller opened. `204`. |
| `GET /api/mcp` | user | `405`: the MCP server opens no event stream. |
| `GET /api/metrics` | user | Prometheus metrics in the text format 0.0.4, not JSON: scans, devices, NerdGram and NetBox syncs, feed deliveries, cloud reads, crypto, and the process. See [Monitoring](monitoring.md). |
| `POST /api/auth/login` | anyone | `{username, password}`. Starts a session, or asks for a code. |
| `POST /api/auth/mfa` | anyone | `{code}`: a six-digit code or a recovery code, after `login`. Answers `{user, recoveryCodesLeft}`. |
| `POST /api/auth/logout` | anyone | Ends this session, if there is one, and any half-finished two-factor sign-in. |
| `GET /api/auth/oidc` | anyone | Whether [single sign-on](users.md#single-sign-on) is on: `{enabled, name, localSignIn}`, where `localSignIn` is `everyone` or `builtin` (only the built-in admin may sign in with a password). The sign-in page reads it. |
| `GET /api/auth/oidc/start` | anyone | Begins a single sign-on: a `302` to the identity provider, with the state, nonce, and PKCE challenge of this sign-in and a cookie that binds it to this browser. A `302` to `/?sso=off` when single sign-on is off. |
| `GET /api/auth/oidc/callback` | anyone | Where the provider sends the browser back: checks the state and the ID token, signs the user in, and answers `302` to `/`. A refusal answers `302` to `/?sso=<reason>` (`off`, `expired`, `provider`, `unavailable`, `failed`, `no_access`, `disabled`, or `conflict`) and is in the audit log as `auth.oidc_failed`. |
| `GET /api/auth/me` | user | The signed-in user, and `node`: `{role}`, `standalone`, `master`, `standby` (the HA master), or `slave`, with `master`, the master's name, on the last two (see [Distributed nodes](distributed.md)). With an API token, the administrator who made it, and `token`: `{name, prefix, role, expiresAt}`. |
| `GET /api/profile` | user | Your profile: `{user, recoveryCodesLeft}`. |
| `PUT /api/profile` | user | Change your name, user name, email, phone, or notes. |
| `POST /api/profile/password` | user | `{currentPassword, newPassword}`. The new password must differ from the current one. Signs out your other sessions. |
| `POST /api/profile/mfa/setup` | user | `{password}`: starts two-factor setup; answers with the secret and its `otpauth://` URI. |
| `POST /api/profile/mfa/enable` | user | `{code}`: confirms setup; answers with recovery codes and signs out your other sessions. |
| `POST /api/profile/mfa/disable` | user | Turns two-factor sign-in off; needs the password and a code. Refused (`403`) for the built-in admin. |
| `GET /api/profile/sessions` | user | Your sessions. |
| `POST /api/profile/sessions/revoke-others` | user | Signs out your other sessions. |
| `GET /api/users` | admin | All users. |
| `GET /api/users/export.csv` | admin | Users as a [CSV file](features.md#exports): name, contact, role, and state. No password, MFA secret, or recovery code. |
| `GET /api/users/:id` | admin | One user. |
| `POST /api/users` | admin | Create a user. Without `password`, NerdPoll makes one, answers it once as `temporaryPassword`, and the user must change it at first sign-in. |
| `PUT /api/users/:id` | admin | Change a user's profile, role, or disabled state. |
| `POST /api/users/:id/password` | admin | `{password?}`: set a user's password; without one, NerdPoll makes one and answers it once as `temporaryPassword`. The user must change it at next sign-in, is signed out everywhere, and is unlocked. |
| `POST /api/users/:id/mfa/reset` | admin | Turn off a user's two-factor sign-in and sign them out everywhere. The built-in admin must set it up again at its next sign-in. |
| `POST /api/users/:id/unlock` | admin | End a lockout. |
| `DELETE /api/users/:id` | admin | Delete a user, and the API tokens they made. Not the built-in admin, not yourself. |
| `GET /api/tokens` | admin | `{items}`: API tokens, newest first, each `{id, name, prefix, role, createdBy, createdAt, expiresAt, expired, lastUsedAt, lastUsedIp, useCount}`. Never the token itself. |
| `POST /api/tokens` | admin | `{name, role, expiresInDays?, code}`. `role` is `viewer`, `scan`, or `admin`; `expiresInDays` is 1 to 365 (90 by default); `code` is a current six-digit code from your authenticator app. Answers `201` with `{token, secret}`: `secret` is the token, shown this once. Needs two-factor sign-in turned on (`403` without it); a wrong code answers `400`, and the sixth code in a minute `429`; names are unique; at most 100 tokens. |
| `DELETE /api/tokens/:id` | admin | Delete an API token. It stops working at once. |
| `GET /api/credentials` | user | Credential sets. Viewers get name, kind, and description only. |
| `GET /api/credentials/export.csv` | admin | Credential sets as a [CSV file](features.md#exports): name, kind, an SNMPv3 or SSH user name and SNMPv3 protocols, whether a secret is set (`secretSet`), and the networks that use each. Never a secret, a cloud key, account, or tenant. |
| `GET /api/credentials/:id` | admin | One credential set, without secrets. |
| `POST /api/credentials` | admin | Create a set: `kind` is `snmp_v2c`, `snmp_v3`, `ssh`, `gnmi`, `aws`, `azure`, or `gcp`. A `gnmi` set takes an optional `username` with its password in `secrets.secret`, optional `caCertificate`, `clientCertificate` (PEM), and `tlsServerName`, `plaintext` (`false` by default; refused with a CA or client certificate), and for mutual TLS the client key in `secrets.privateKey` (checked against `clientCertificate`) with `secrets.passphrase`. It needs a user name and password, a client certificate and key, or both. It is returned with `gnmi`: `{caCertificate, clientCertificate, tlsServerName, plaintext}`; the certificates are public, the key is only reported in `has.privateKey`. An `aws` set has the access key ID in `username`, the secret access key in `secrets.secret`, and optional `roleArn` and `secrets.externalId`. An `azure` set has the directory (tenant) ID in `tenantId`, the application (client) ID in `username` (both GUIDs, returned lowercase), and the client secret in `secrets.secret`. A `gcp` set has the whole service account key file, as text, in `secrets.secret`: NerdPoll keeps its `client_email` (returned as `username`), its `project_id` (returned as `projectId`), and its private key, and drops the rest. Saving a `gcp` set without `secrets.secret` keeps the stored key. |
| `PUT /api/credentials/:id` | admin | Change a set. |
| `DELETE /api/credentials/:id` | admin | Delete a set. |
| `POST /api/credentials/:id/test` | admin | `{host, port?, node?}`. Tries the credential against one device. `node` is the [cluster](distributed.md) node to do it from: an id from `GET /api/cluster`, or `master`; left out, the NerdPoll that is asked. `400` when that node is not online. A `gnmi` set asks the device for its gNMI capabilities on `port` (9339 by default) and returns the version, encodings, and models in `details`. An `aws` set takes `{}` and signs in to AWS. An `azure` set takes `{}`, signs in to Azure, and returns the subscriptions it can read in `details`, by name. A `gcp` set takes `{}`, signs in to GCP, and counts the VPC networks in the key's project. |
| `GET /api/mibs` | user | Imported and built-in MIB modules. |
| `GET /api/mibs/vendors` | user | The vendor table used for identification. |
| `GET /api/mibs/translate` | user | `?oid=` or `?name=`. |
| `GET /api/mibs/:id/source` | user | The text of an imported MIB. |
| `POST /api/mibs` | admin | Import a MIB. |
| `DELETE /api/mibs/:id` | admin | Remove an imported MIB. |
| `GET /api/networks` | user | All networks. |
| `GET /api/networks/export.csv` | user | Every network as a [CSV file](features.md#exports): its kind, site, targets, credentials by name, schedule, last run, device count, and crypto settings. |
| `GET /api/networks/:id` | user | One network. `netboxSite` is `{connectionId, siteId}` for a network [imported from NetBox](features.md#import-networks), else `null`. |
| `GET /api/networks/:id/topology` | user | The network's devices, interfaces, links, routing peers, and VLANs in one [topology document](#topology). `?omitStale=true` leaves stale devices out; `?endpoints=true` adds endpoints; `?overlay=changes` (with `since`) or `?overlay=crypto` adds the Map's overlay summary. |
| `POST /api/networks/validate-targets` | user | `{targets}`, and for the estimate the form's `exclusions`, `snmpCredentials` (how many are ticked), `snmpTimeoutMs`, `snmpRetries`, and `concurrency`. Counts the addresses and lists lines it cannot read. `estimate` (null when a line cannot be read): `addresses` (less the exclusions), `perAddressSeconds` (what an address that answers nothing costs), `seconds` (the most a scan should take when nothing answers), and `secondsAtMax` (the same at 256 at once). See [How long a scan takes](discovery.md#how-long-a-scan-takes). |
| `POST /api/networks` | admin | Create a network. `kind` is `devices` (the default), `aws`, `azure`, or `gcp`. A `devices` network needs `targets` and at least one id in `snmpCredentialIds`, or `sshDiscovery: true` with at least one id in `sshCredentialIds`, or gNMI on with at least one id in `gnmiCredentialIds`. `collectEndpoints: true` reads the switches' forwarding tables for the hosts on their access ports and needs an SNMP credential; a `PUT` that turns it off deletes the network's endpoints. `gnmiMode` is `off` (the default), `fallback` (gNMI for devices that do not answer SNMP), or `prefer` (gNMI before SNMP), with `gnmiPort` (1 to 65535, 9339 by default) and `gnmiCredentialIds` (`gnmi` sets, tried in order; at least one unless `gnmiMode` is `off`); with gNMI on, a network may have no SNMP credential. A cloud network refuses any `gnmiMode` but `off`. A `PUT` that leaves the three out keeps them as they were. `pollNodes` says which [nodes of a cluster](distributed.md#choose-which-nodes-poll-a-network) poll a network of devices: node ids from `GET /api/cluster`, `master` for the master, or `all` on its own; `["master"]` by default, as it was when left out of a `PUT`, and without effect on a NerdPoll that is in no cluster. It is `[]` when the only node was removed. See [gNMI polling](discovery.md#gnmi-polling). `configBackups: true` [backs up each device's configuration](discovery.md#configuration-backups) over SSH on every scan and needs an SSH credential; turning it off keeps the backups already taken. Any network takes `staleAfterDays` and `removeAfterDays` (0, the default, is off, else 1 to 3650; with both on, `removeAfterDays` must be larger) and `omitStale` (**Leave stale devices out of outputs**: NerdGram diagrams and HTTP feeds leave them out, a NetBox sync leaves them as they are; needs `staleAfterDays`); see [Stale devices](discovery.md#stale-devices). An `aws` network needs `cloudCredentialId` (an `aws` set) and `cloudScope` (regions, one per line), and takes `includeInstances`. An `azure` network needs `cloudCredentialId` (an `azure` set); its `cloudScope` is subscription IDs, one per line, or empty for every subscription the credential can read; `includeInstances` adds virtual machines. A `gcp` network needs `cloudCredentialId` (a `gcp` set) and `cloudScope` (project IDs, one per line, returned lowercase); `includeInstances` adds VM instances. |
| `POST /api/networks/import/preview` | admin | `{csv}`: the text of a CSV file of networks, at most 1 MB and 1,000 rows (`413` past either). Plans an [import](features.md#import-networks) and changes nothing: `{rows, counts, ignoredColumns, message}`. Each row has `line`, `name`, `action` (`new`, `update`, `unchanged`, `skipped`, or `error`), `reason` (why it cannot be imported), `changes` (what an update changes), `site`, `hostCount`, `networkId` (the network it updates), and `netboxSite`. `counts` has each action's count; `ignoredColumns` lists the header's columns that are not read. A file that cannot be read (no `name` column, a column twice, an unclosed quote) answers `400`. |
| `POST /api/networks/import` | admin | The same `{csv}`: creates the `new` rows and changes the `update` rows, leaving out rows with errors, and answers the plan as it was carried out, with `networkId` set. Deletes nothing. Audited as `network.import`. |
| `POST /api/networks/import/netbox/preview` | admin | `{connectionId, tag, activeOnly, snmpCredentialIds, sshCredentialIds, scheduleEnabled, scheduleMinutes}`: plans a network for each site of that [NetBox connection](integrations.md#import-networks-from-netbox), with its prefixes as targets, and answers as the CSV preview does. `tag` (a slug, empty for every site) and `activeOnly` (default `true`) choose the sites; the credentials and schedule are for new networks. Reads NetBox and writes nothing. `502` when NetBox refuses the read, `400` for a tag NetBox does not have. |
| `POST /api/networks/import/netbox` | admin | The same body: imports the plan, and remembers the connection and site of each network it creates or updates (`netboxSite` on the network). Audited as `network.import`. |
| `PUT /api/networks/:id` | admin | Change a network. Its `kind` cannot change. A longer `staleAfterDays`, or 0, takes the stale mark off the devices it no longer covers; it never removes a device. `cryptoAllowed: true` (on `POST` too) confirms you are authorized to run [crypto scans](crypto.md) of a `devices` network and records who and when; `false` stops them and their schedule; left out, it stays as it is. `cryptoUdp` (also [probe UDP](crypto.md#udp-ike-and-dtls); refused for a cloud network), `cryptoPortTier`, `cryptoCustomPorts`, `cryptoScheduleEnabled`, `cryptoScheduleMinutes` (60 to 43,200; the form offers 6 hours to 30 days), and `cryptoScheduleScope` choose the [ports](crypto.md#choose-the-ports) and [schedule](crypto.md#scheduled-crypto-scans) of its crypto scans; each left out stays as it is. |
| `DELETE /api/networks/:id` | admin | Delete a network. Its devices stay; its crypto inventory and its scan runs, with their logs, go. Its change history stays, without the network's name. |
| `POST /api/networks/:id/scan` | scan | Start a scan. Answers `202`, or `200` with `alreadyRunning: true` and the scan in progress. |
| `POST /api/networks/crypto-estimate` | admin | [The estimate](crypto.md#the-estimate) on the network form, before it is saved: `{targets, exclusions, portTier, customPorts, udp}` gives the addresses, ports each, connections, UDP ports and datagrams (with `udp`, [IKE and DTLS](crypto.md#udp-ike-and-dtls)), rate, and seconds of a crypto scan of every target address, `tooMany` past 65,536 addresses, or `error`. |
| `GET /api/networks/:id/crypto-plan` | user | What a [crypto scan](crypto.md#run-a-crypto-scan) would scan: `{scope, portTier, addresses, devices, ports, connections, udpPorts, datagrams, perSecond, seconds, nodes}`, or `error` saying why it cannot run. `nodes` names the [cluster](distributed.md) nodes that would run it, and is empty for a NerdPoll that is in none. `?scope=all` (default) or `devices`; `portTier` and `customPorts` count a [port choice](crypto.md#choose-the-ports) other than the saved one, and `udp` (`true` or `false`) UDP other than the network's setting. |
| `POST /api/networks/:id/crypto-scan` | admin | Start a crypto scan: `{"scope": "all"}` or `{"scope": "devices"}`. Answers `202`, or `200` with the crypto scan already queued or running. Needs **Allow crypto scans** on the network. |
| `GET /api/scans` | user | Scan runs, newest first. `?networkId=` filters. |
| `GET /api/scans/export.csv` | user | Scan runs as a [CSV file](features.md#exports), newest first, at most 100,000. `?networkId=` filters. |
| `GET /api/scans/:id` | user | One run, with `changeCount` and `changeSummary`, `resumes` (how many times it resumed after NerdPoll restarted), and `log`: its newest 500 lines, as text. |
| `GET /api/scans/:id/log` | user | A run's [log](features.md#scan-logs), line by line: `items` (`n`, the line's number; `at`; `text`; `problem`, true for a line that reports a failure, a timeout, or something not read), `total` (lines that match), `lines` (lines kept), and `dropped` (lines not kept). `q` searches the text, `problems=true` keeps the problems, `page` and `pageSize` (100 by default, 10 to 500) page it, and `last=true` gives the newest page. |
| `GET /api/scans/:id/log.txt` | user | A run's whole log as a text file, `nerdpoll-scan-<id>.log`, one line each with its UTC time. |
| `GET /api/scans/:id/nerdgram` | admin | The [NerdGram baselines](nerdgram.md#baselines-in-nerdgrams-history) the syncs after this scan named: `items`, each with `consumerId`, `consumerName`, `networkName`, `combined`, `path`, `url`, `baseline` (`name`, `createdAt`), `previous` (the baseline before it, or `null` for the first), `diff` (NerdGram's comparison of the two: `counts` of nodes and links added, removed, and changed, and `summary` lines; `null` for the first), and `error` (why NerdGram's comparison could not be read, or `""`). |
| `POST /api/scans/:id/cancel` | scan | Cancel a queued or running scan. |
| `GET /api/crypto/summary` | user | The [crypto inventory](crypto.md#read-the-inventory)'s counts, findings by severity, [post-quantum readiness](crypto.md#findings-and-post-quantum-readiness), and the last crypto scan. `?networkId=` filters. |
| `GET /api/crypto/findings` | user | [Crypto findings](crypto.md#findings-and-post-quantum-readiness): each rule an endpoint, certificate, or device breaks, with its severity and source, most severe first, and counts by severity and rule. Filters: `networkId`, `deviceId`, `severity`, `rule`, `q`; paged. |
| `GET /api/crypto/endpoints` | user | Open ports crypto scans found, with TLS versions, suites, groups, ALPN, trust, and the server's certificate; for an SSH port, its software, algorithms, and host keys; for a UDP port (`transport` `udp`), DTLS as TLS, or `ike`: the IKE versions, the chosen proposal, each transform taken, and IKEv1. Filters: `networkId`, `deviceId`, `address`, `port`, `tlsVersion` (`SSLv3` and `DTLSv1.3`, `DTLSv1.2`, `DTLSv1` too, or `legacy`: SSL 3.0, TLS 1.0 or 1.1, or DTLS 1.0), `transport` (`tcp` or `udp`), `ike`, `ikeVersion` (`IKEv2` or `IKEv1`), `ikePostQuantum`, `keyType`, `expiresBefore`, `expiresAfter`, `tls`, `ssh`, `starttls` (`any`, `upgraded`, or `missing`: no STARTTLS or refused), `postQuantum`, `trusted`, `q`; paged. Each has `starttls`: the protocol, whether it upgraded, why not, and what NerdPoll sent. |
| `GET /api/crypto/endpoints/:id` | user | One endpoint, with its certificate chain. |
| `GET /api/crypto/ssh` | user | The [SSH servers](crypto.md#ssh) crypto scans read: identification line, key exchange, host key, cipher, MAC, and compression lists, the legacy algorithms among them, whether any key exchange is post-quantum, and each host key (type, size, SHA-256 fingerprint, and whether discovery pinned it). Filters: `networkId`, `deviceId`, `address`, `port`, `postQuantum`, `legacy`, `algorithm` (an exact name in any list), `hostKeyType`, `q`; paged. |
| `GET /api/crypto/known` | user | [What NerdPoll already knows](crypto.md#from-discovery) from discovery, with no crypto scan: each device's SNMP version and SNMPv3 protocols, its pinned SSH host key and whether a crypto scan saw it, and cloud VPN tunnels' IKE versions. Never a secret. Filters: `networkId`, `deviceId`, `kind` (`snmp`, `sshHostKey`, `ipsec`). Paged: `page`, `pageSize` (25 by default, at most 200); `total` counts every row. |
| `GET /api/crypto/tunnels` | user | [Cloud VPN tunnels checked from both ends](crypto.md#vpns-checked-from-both-ends): each cloud IPsec tunnel's IKE policy (configured, or the provider's defaults), the IKE endpoint at its peer address, what they share, and the tunnel findings. Never the pre-shared key. Filters: `networkId`, `deviceId`, `status` (`matched`, `not_scanned`, `silent`, `findings`), `q`. Paged: `page`, `pageSize` (25 by default, at most 200); `counts` by match. |
| `GET /api/crypto/certificates` | user | Certificates, once each by fingerprint, soonest expiry first, with how many endpoints send each. Filters: `networkId`, `keyType`, `expiresBefore`, `expiresAfter`, `selfSigned`, `q`; paged. |
| `GET /api/crypto/certificates/:id` | user | One certificate, and every endpoint that sends it: its network, device, and `position` in that endpoint's chain (`0` the leaf, `1` the CA that signed it, and so on). |
| `GET /api/crypto/certificates/:id/pem` | user | One certificate as a PEM file. |
| `GET /api/crypto/cbom` | user | The [CBOM](crypto.md#cbom-and-csv-exports): a CycloneDX 1.7 cryptographic bill of materials of every protocol, certificate, key, and algorithm crypto scans found, the devices that run them, and the findings, as a `.cdx.json` file; `?specVersion=1.6` writes CycloneDX 1.6. `?networkIds=1,2` limits it to those networks of devices; none, all of them. `?imports=true` adds the imported CBOMs. |
| `GET /api/crypto/cbom/assets` | user | The [CBOM](cbom.md)'s assets: each protocol, certificate, key, and algorithm once, the broken ones first, with its quantum status, strength, and places, and counts by kind and status. Filters: `networkIds`, `kind`, `quantum`, `family`, `reused`, `source`, `q`; paged. |
| `GET /api/crypto/cbom/assets.csv` | user | The assets as a CSV file. The filters of `GET /api/crypto/cbom/assets`, without paging. |
| `GET /api/crypto/cbom/asset` | user | One asset, by `?ref=`: where it was seen, the devices that depend on it, what it uses and what uses it, its findings, what each policy says, and which places would stop without it. |
| `GET /api/crypto/cbom/snapshots` | user | The CBOM's [snapshots](cbom.md#snapshots): a network's (`?networkId=`), or the latest of each network, with their counts. |
| `POST /api/crypto/cbom/snapshots` | admin | Keep the CBOM of a network as it is now: `{networkId, label}`. |
| `DELETE /api/crypto/cbom/snapshots/:id` | admin | Delete a snapshot. |
| `GET /api/crypto/cbom/snapshots/:id/cbom` | user | The CBOM as it was then, as a `.cdx.json` file; `?specVersion=1.6` writes CycloneDX 1.6. |
| `GET /api/crypto/cbom/compare` | user | [What changed](cbom.md#what-changed) from one snapshot (`from`) to another, or to `now` (`to`): assets new, gone, and changed. Filters: `change`, `kind`, `quantum`, `q`; paged. |
| `GET /api/crypto/cbom/compare.csv` | user | The changes as a CSV file. The filters of `GET /api/crypto/cbom/compare`, without paging. |
| `GET /api/crypto/cbom/imports` | user | The [CBOMs imported from other tools](cbom.md#cboms-from-other-tools). |
| `POST /api/crypto/cbom/imports` | admin | Import a CycloneDX CBOM: the file is the body, up to 20 MB, with `?name=` and `?deviceId=`. The same name replaces it. |
| `PUT /api/crypto/cbom/imports/:id` | admin | Change an imported CBOM's `{name, deviceId}`. |
| `DELETE /api/crypto/cbom/imports/:id` | admin | Delete an imported CBOM. |
| `GET /api/crypto/cbom/policies` | user | How the endpoints stand against [NIST's transition, CNSA 2.0, and your policy](cbom.md#policies), today and at the start of 2031 and 2036. |
| `GET /api/crypto/cbom/policies/:id` | user | One policy (`nist`, `cnsa`, `own`) as of `at`: `pass`, what it does not accept and why, and each endpoint's result. Filters: `networkIds`, `state`, `q`; paged. |
| `GET /api/crypto/policy` | user | Your policy's rules, and whether any is set. |
| `PUT /api/crypto/policy` | admin | Change [your policy](cbom.md#your-policy): `minTls`, `minRsaBits`, `banned`, `postQuantumKeyExchange`, `maxCertificateDays`, `quantumYear`. A field left out keeps its value. |
| `GET /api/crypto/plan` | user | The post-quantum [migration plan](cbom.md#the-migration-plan): milestones, platforms, and each endpoint's steps with their dates, the most urgent first. Filters: `networkIds`, `step`, `platform`, `only`, `q`; paged. |
| `GET /api/crypto/plan.csv` | user | The plan as a CSV file. The filters of `GET /api/crypto/plan`, without paging. |
| `GET /api/crypto/plan/settings` | user | Each network's priority and how long its data stays secret, and the devices that differ. |
| `PUT /api/crypto/plan/networks/:id` | admin | Set a network's `{priority, secretYears}`. |
| `PUT /api/crypto/plan/devices/:id` | admin | Set a device's `{priority, secretYears}` apart from its network; `null` is as its network. |
| `GET /api/crypto/endpoints.csv` | user | The endpoints as a [CSV file](crypto.md#cbom-and-csv-exports), one row each. The filters of `GET /api/crypto/endpoints`, without paging. |
| `GET /api/crypto/certificates.csv` | user | The certificates as a CSV file, with days left. The filters of `GET /api/crypto/certificates`, without paging. |
| `GET /api/crypto/findings.csv` | user | The findings as a CSV file, with each rule's fix and source. The filters of `GET /api/crypto/findings`, without paging. |
| `GET /api/crypto/scans` | user | Crypto scans, newest first. `?networkId=` filters. |
| `GET /api/crypto/scans/:id` | user | One crypto scan, with `log` (its newest 500 lines) and [what changed](crypto.md#what-changed) since the scan before. |
| `GET /api/crypto/scans/:id/log` | user | A crypto scan's log, line by line, as `GET /api/scans/:id/log` gives a run's. |
| `GET /api/crypto/scans/:id/log.txt` | user | A crypto scan's whole log as a text file, `nerdpoll-crypto-scan-<id>.log`. |
| `POST /api/crypto/scans/:id/cancel` | admin | Cancel a queued or running crypto scan. What it found so far is kept. |
| `GET /api/devices` | user | The inventory. `?search=` (also matches an endpoint's MAC, in any common form, or IP address), `status=up\|reachable\|unreachable`, `stale=true\|false`, `networkId=`, `vendor=`, `sort=name\|ip\|vendor\|platform\|model\|status\|lastSeen\|network`, `dir=asc\|desc`. |
| `GET /api/devices/export.csv` | user | The same filters, as CSV. The last column is `staleSince`. |
| `GET /api/devices/export.json` | user | The same filters, as a JSON file: `{format: "nerdpoll-devices", schemaVersion: 1, exportedAt, count, devices}`, each device with every field `GET /api/devices` gives. |
| `GET /api/devices/interfaces.csv` | user | Every interface of every device the same filters match, as CSV: the device, its address and network, then the interface's index, name, description, alias, type, states, speed, MTU, MAC, IPv4 and IPv6 addresses, VRF, port-channel, and switch port (`access 10`, `trunk all`, `trunk 10 20 native 1`). |
| `GET /api/devices/endpoints.csv` | user | Every [endpoint](discovery.md#endpoints) learned on the access ports of every device the same filters match, as CSV: the device, then the port, VLAN, MAC, IP addresses, and when it was first and last seen. |
| `GET /api/devices/:id` | user | `{device, cloud, interfaces, vlans, neighbors, routingPeers, links, nerdgramConnections, componentCount, configCount, configBackups}`: `cloud` is the provider's details for a cloud resource (null otherwise); each neighbor has `remoteChassisId` and `remoteCapabilities` too; `nerdgramConnections` is how many NerdGram connections that are on draw the device's network, as its own diagram or in a combined one. No NerdGram is asked. `componentCount` is how many parts the device's [hardware](discovery.md#hardware) lists. `configCount` is how many [configuration backups](discovery.md#configuration-backups) the device keeps, and `configBackups` whether its network takes them. |
| `GET /api/devices/:id/export.csv` | user | One table of the device's page as CSV: `?table=interfaces`, `neighbors`, `routingPeers`, `links`, `vlans`, `endpoints`, or `components` (the hardware, as `nerdpoll-<device>-hardware.csv`). The file is named for the device and the table. |
| `GET /api/changes` | user | Change history, newest first. `?networkId=`, `deviceId=` (the device, or the device at a link's far end), `runId=`, `kind=` (one or more kinds, comma-separated), `since=` and `until=` (ISO 8601; since inclusive, until exclusive), `latest=true` (only each network's most recent finished scan). |
| `GET /api/topology` | user | Several networks in one [topology document](#topology): `?networkIds=1,2,3` (at most 200), with the same `omitStale`, `endpoints`, `overlay`, and `since`. A device in two of them is listed once, and links between them end on real devices. |
| `GET /api/integrations/prometheus` | user | [Prometheus HTTP service discovery](integrations.md#prometheus): a JSON array of `{targets, labels}`, one per device polled over SNMP with an address, `[]` when none. `?networkId=`, `?status=` (`up`, `reachable`, or `unreachable`), `?vendor=` (case ignored), and `?omitStale=true` narrow it. Labels never hold a credential. |
| `GET /api/integrations/ansible` | user | [Ansible dynamic inventory](integrations.md#ansible): the JSON an inventory script prints for `--list`, one host per device polled over SNMP, SSH, or gNMI with an address, `ansible_host` its management address, grouped by network, site, role, vendor, and platform, with every host's variables in `_meta.hostvars`. `?networkId=`, `?status=`, and `?omitStale=true` narrow it. Never holds a credential. |
| `GET /api/changes/export.csv` | user | The same filters, as CSV, at most 100,000 rows. |
| `GET /api/devices/:id/nerdgram` | user | `?refresh=true` asks again. [What NerdGram knows about the device](nerdgram.md#nerdgram-facts-on-a-device-page), from each NerdGram connection that is on and draws its network: `{items}`, each with `consumerId`, `consumerName`, `checkedAt`, `cached` (from the 5 minutes NerdPoll keeps an answer; `refresh` asks again once 15 seconds have passed), `error` (why NerdGram could not be asked, or `""`), `racks`, `documents`, and `more` (documents past the first 40). Each rack is a rack elevation that names the device: `path`, `name`, `url`, `rows` (the rows that name it or hold its management address, each with `id`, `name`, `rack`, `position`, `heightU`, `face`, `role`, `manufacturer`, `model`, `serial`, `assetTag`, `status`, `mgmtAddress`, `power` (`psu`, `pdu`, `outlet`), and `impactUrl`), `ambiguous` (several rows match and NerdPoll did not pick one), `impact` (NerdGram's impact report for the one row: `totals` with `power`, `powerDown`, `devices`, `circuits`, `cabling`, `addresses`, and `documents`, and the first 25 `devices`, `circuits`, and `cabling`, and `notes`; `null` when ambiguous), `impactUrl`, and `error`. Each document has `kind` (`diagram`, `cablemap`, `circuits`, `runbook`, `racks`, or `ipplan`), `path`, `name`, `url`, `by` (`name`, `address`, or both), up to 5 `matches` (`where`, `field`, `value`, `row`), and `more`. NerdPoll sends NerdGram only the device's short name and its management address, with `GET /api/v1/find`, `/api/v1/racks/content`, and `/api/v1/impact`, and changes nothing there. Every `url` is NerdGram's, and `null` for anyone but an administrator. `[]` when no connection draws the device's network. |
| `GET /api/devices/:id/components` | user | `{items}`: the device's [hardware](discovery.md#hardware) from ENTITY-MIB, in ENTITY-MIB order, each `{index, parent, class, position, name, descr, model, serial, hardwareRev, firmwareRev, softwareRev, manufacturer, fru, firstSeenAt, lastSeenAt}`. `parent` is the `index` of the part it sits in (0 for none); `class` is `chassis`, `stack`, `module`, `powerSupply`, `fan`, `port` (an optic), or another ENTITY-MIB class; `fru` is `null` when the device does not say. |
| `GET /api/devices/:id/configs` | user | `{items}`: the device's [configuration backups](discovery.md#configuration-backups), newest first, each `{id, deviceId, runId, takenAt, command, lines, bytes, masked, added, removed}`. `masked` is how many secrets the masked text hides; `added` and `removed` count the lines changed since the backup before (`null` for the first, or for two too different to count). No text. |
| `GET /api/devices/:id/configs/diff` | user | `?from=<backup id>&to=<backup id>`, both of the device: `{added, removed, tooDifferent, hunks, from, to}`, the changes between the two masked texts. Each hunk is `{fromStart, toStart, lines}` with three unchanged lines around the changes; each line `{kind, from, to, text}`, where `kind` is `same`, `removed`, or `added` and `from` and `to` are its line numbers on each side (`null` on the side it is not on). Past 2,000 changed lines `tooDifferent` is `true` and `hunks` is empty. 404 for a backup of another device. |
| `GET /api/devices/:id/configs/:configId` | user | `{config}`: one backup with its fields from the list and `text`, the configuration with every secret it recognizes shown as `<masked>`. 404 for a backup of another device. |
| `GET /api/devices/:id/configs/:configId/download` | admin | The configuration as the device printed it, secrets included, as `text/plain` named `nerdpoll-<device>-config-<id>.txt`, with `Cache-Control: no-store`. Writes `config.download` to the audit log with the device and the backup, never its text. |
| `GET /api/devices/:id/endpoints` | user | `{items}`: the hosts learned on the device's access ports, each `{interface, vlan, mac, ips, firstSeenAt, lastSeenAt}`, in port order. `vlan` is 0 when the switch does not say. |
| `PATCH /api/devices/:id` | admin | `{role?, site?}`. |
| `POST /api/devices/:id/clear-host-key` | admin | Forget the pinned SSH host key. |
| `DELETE /api/devices/:id` | admin | Delete a device. |
| `GET /api/nerdgram` | admin | NerdGram connections. |
| `POST /api/nerdgram` | admin | Create a connection. `{name, baseUrl, token, enabled?, autoSync?, folder?, view?, groupBy?, direction?, includeDown?, allNetworks?, networkIds?, allowHttp?, baselineKeep?, tagFacts?, cableCheck?, cableMaps?, planCheck?, ipPlans?, combined?}`: `token` is required; `enabled` defaults to on, `autoSync` to off (the form ticks it), `folder` to `NerdPoll`, `view` to `l2`; `folder` cannot contain `..`, and the address's query and `#fragment` are dropped. `groupBy` is `""` (none, the default) or what the view groups by: `l2` `site`, `role`, or `platform`; `l3` `vrf`, `site`, or `role`; `layered` none. `direction` is `LR` (the default) or `TD`; `includeDown` draws links that are down. `allNetworks` (the default) sends every network; otherwise `networkIds` names at least one. An `http://` `baseUrl` needs `allowHttp: true`. `baselineKeep` (0 to 100, 30 by default) is how many of its own [NerdGram baselines](nerdgram.md#baselines-in-nerdgrams-history) NerdPoll keeps per diagram; `0` names none. `tagFacts` lists the facts NerdPoll sets as [`nerdpoll:` tags](nerdgram.md#nerdpoll-facts-as-tags) on each device after a sync, from `role`, `vendor`, `stale`, `crypto`, and `changed` (every one by default); `[]` sets none and takes NerdPoll's tags off at the next sync. `cableCheck` (on by default) [checks cabling](nerdgram.md#cabling-checked-against-neighbors) after each sync, against the cable maps each diagram links in NerdGram; `cableMaps` (up to 20 NerdGram paths ending in `.cablemap.json`, without `..`) are the maps used for a diagram that links none. `planCheck` (on by default) [checks IP and VLAN plans](nerdgram.md#ip-and-vlan-plans-checked-against-what-is-in-use) after each sync, against the plans each diagram links in NerdGram; `ipPlans` (up to 20 NerdGram paths ending in `.ipplan.json`, without `..` or control characters) are the plans used for a diagram that links none. Like every other field, one left out of a `PUT` goes back to its default. `combined` is `{name, networkIds}` with two or more networks, or `null`. A combined name whose diagram path is a network's answers `409`. |
| `PUT /api/nerdgram/:id` | admin | Change a connection, with the same fields. Leaving out `token` keeps it; leaving out `combined` removes the combined diagram. |
| `DELETE /api/nerdgram/:id` | admin | Delete a connection. |
| `GET /api/nerdgram/diagrams` | admin | Every diagram the connections sent, or tried to: `id` (for its picture), `consumerId`, `consumerName`, `networkId` (`null` for a combined diagram), `networkName`, `combined`, `path` (where NerdGram holds it), `url` (opens it in NerdGram; `null` until NerdGram has taken it once), `devices`, `status` (`ok`, `failed`, or `skipped`, for the last send), `message`, `sentAt`, `attemptedAt`, `baseline` (`name` and `createdAt` of the last NerdGram baseline NerdPoll named for it, or `null`), and `lint`: what [NerdGram's checks](nerdgram.md#nerdgrams-checks-and-pictures) found after the last send that ran them (`errors`, `warnings`, up to 5 `messages` with `ruleId`, `severity`, `message`, and `line`, errors first, and `checkedAt`), or `null` until then. |
| `GET /api/nerdgram/diagrams/:id/picture` | admin | `?format=svg` (the default) or `png`. The diagram as NerdGram draws it now, fetched with its connection's token and kept for 10 minutes per text NerdGram last wrote, so showing it again costs none of NerdGram's 30 renders a minute. Served as `image/svg+xml` or `image/png` with `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox` and `X-Content-Type-Options: nosniff`, so a script in the SVG never runs. `409` for a diagram NerdGram has not taken yet; `404` for one NerdGram no longer has; `429` when NerdGram is busy, with `NerdGram is busy; try again in <n> seconds.` and `details.retryAfter`; `502` when NerdGram fails, or answers with anything but the picture asked for. |
| `GET /api/nerdgram/cabling` | user | The last [cabling checks](nerdgram.md#cabling-checked-against-neighbors), one per diagram and cable map: `items`, each with `id`, `diagramId`, `consumerId`, `consumerName`, `networkId` (`null` for a combined diagram), `networkName`, `combined`, `diagramPath`, `mapPath`, `checkedAt` (the last check that worked, or `null`), `attemptedAt`, `neighbors`, `matched`, `differences`, `unseen`, `leftOut` (neighbors without a port or a name), `more` (findings past the 500 kept), `findings`, `notes` (NerdGram's), and `error` (why the last attempt failed, or `""`; the counts and findings of the last check that worked are kept). Each finding has `kind` (`different`, `port`, `missing`, `no-port`, `incomplete`, `unnamed`, or `unseen`), `protocol` (`cdp` or `lldp`), `device`, `port`, `neighbor`, `neighborPort`, `cable` (the cable's ID in the map, or `""`), `message` (NerdGram's), and `deviceId` and `interface` (the NerdPoll device and interface it is about, or `null` and `""`). `?deviceId=` lists the checks of diagrams that draw the device's network, with only the findings about it; `404` for a device that does not exist. No NerdGram address or token is in it. |
| `GET /api/nerdgram/ipplans` | user | The last [IP and VLAN plan checks](nerdgram.md#ip-and-vlan-plans-checked-against-what-is-in-use), one per diagram and plan: `items`, each with `id`, `diagramId`, `consumerId`, `consumerName`, `networkId` (`null` for a combined diagram), `networkName`, `combined`, `diagramPath`, `planPath`, `planName` (the plan's own name, from the last read that worked), `planUrl` (opens the plan in NerdGram, for an administrator; `null` for anyone else, as it names NerdGram's address), `checkedAt` (the last check that worked, or `null`), `attemptedAt`, `addresses` and `vlans` (how many were compared), `matched` (as planned), `differences`, `unseen` (Active plan rows not seen), `more` (findings past the 500 kept), `findings`, and `error` (why the last attempt failed, or `""`; the counts and findings of the last check that worked are kept). Each finding has `kind` (`no-subnet`, `vrf`, `prefix-length`, `gateway`, `duplicate`, `host`, `vlan-missing`, `vlan-name`, or `unseen`), `message`, `deviceId`, `device`, and `interface` (the NerdPoll device and interface it is about, or `null` and `""`), `address` (the address with its prefix length, or the plan's prefix or address), `vrf`, `vlan` (or `null`), `table` (`subnets`, `vlans`, or `hosts`), and `rowId` (the plan row's id, or `null`). `?deviceId=` lists the checks of diagrams that draw the device's network, with only the findings about it; `404` for a device that does not exist. No token is in it. |
| `GET /api/nerdgram/:id/preview` | admin | `?networkId=` or `?combined=true`. Exactly the network JSON a sync would send now, as a file (`HQ.network.json`). Nothing is sent. A network the connection does not send answers `400`; one with nothing to send `409`. |
| `POST /api/nerdgram/:id/test` | admin | Check the address and token. |
| `POST /api/nerdgram/:id/cabling/check` | admin | **Check cabling now**: each diagram NerdGram holds from this connection, against its cable maps, from the neighbors stored now. Nothing is sent but the neighbor text, which NerdGram neither saves nor logs. Answers `{results, items}`: per diagram `diagramId`, `networkName`, `path`, `ok`, `message` (the counts, or why a map could not be checked), and `cabling` (`maps`, `neighbors`, `matched`, `differences`, `unseen`, `leftOut`) when a map was checked; and every check, as `GET /api/nerdgram/cabling` lists them. `409` when the connection is off, **Check cabling** is off, or NerdGram has no diagram from it yet. |
| `POST /api/nerdgram/:id/ipplans/check` | admin | **Check IP plans now**: each diagram NerdGram holds from this connection, against its IP and VLAN plans, from what NerdPoll holds now. NerdPoll only reads each plan (`GET /api/v1/ipplans/content`); nothing is written to NerdGram. Answers `{results, items}`: per diagram `diagramId`, `networkName`, `path`, `ok`, `message` (the counts, or why a plan could not be checked), and `plans` (`plans`, `addresses`, `vlans`, `matched`, `differences`, `unseen`) when a plan was checked; and every check, as `GET /api/nerdgram/ipplans` lists them for an administrator. `409` when the connection is off, **Check IP plans** is off, or NerdGram has no diagram from it yet. |
| `POST /api/nerdgram/:id/sync` | admin | `{networkId?}`. Send now: every network the connection sends, or the one named (`400` if the connection does not send it). Answers `{results, consumer}`: a result per diagram, and the connection with its last sync. Two networks whose diagrams share a path: the first by name is sent, the other fails. A network with `omitStale` is sent without its stale devices, and its result says `Left out <n> stale.` A result whose send changed the diagram has `baseline` (`id` and `name`), the NerdGram baseline it named; one that did not change it says `Unchanged in NerdGram.` A result has `tags` (`devices`, `added`, `removed`) when NerdPoll set or took off [`nerdpoll:` tags](nerdgram.md#nerdpoll-facts-as-tags), and says `Tagged <n> devices with NerdPoll facts.`; a tag change NerdGram refused leaves the send a success and says `Could not set NerdPoll tags:` and why. It has `lint` (`errors`, `warnings`, `messages`) when NerdGram's checks ran, and says `NerdGram's checks found 1 error and 2 warnings.` when they found anything; checks that failed leave the send a success and say `Could not run NerdGram's checks:` and why. It has `cabling` (`maps`, `neighbors`, `matched`, `differences`, `unseen`, `leftOut`) when [cabling was checked](nerdgram.md#cabling-checked-against-neighbors) against at least one map, and says `Cabling against Sites/HQ.cablemap.json: 12 matched, 2 differences, 1 recorded cable not seen.`; a map that could not be checked says `Could not check cabling against <map>:` and why, and leaves the send a success. It has `plans` (`plans`, `addresses`, `vlans`, `matched`, `differences`, `unseen`) when [IP and VLAN plans were checked](nerdgram.md#ip-and-vlan-plans-checked-against-what-is-in-use), and says `IP plan Plans/HQ.ipplan.json: 120 addresses and 14 VLANs compared, 3 differences, 2 planned but not seen.` for each plan; a plan that could not be read says `Could not check IP plan <plan>:` and why, and leaves the send a success. |
| `GET /api/webhooks` | admin | Webhook endpoints. Each answers with `urlOrigin` (scheme, host, and port) and `hasSecret`, never the address or the secret. |
| `POST /api/webhooks` | admin | Create an endpoint: `{name, url, format, events, secret?, allowHttp?, enabled?}`. `format` is `json` (the default), `slack`, or `teams`; `events` names one or more of the events in [Webhooks](webhooks.md#events). `url` must be `https://` unless `allowHttp` is true, and holds no user name or password. |
| `PUT /api/webhooks/:id` | admin | Change an endpoint. An empty `url` or `secret` keeps the stored one; `clearSecret: true` removes the secret. |
| `DELETE /api/webhooks/:id` | admin | Delete an endpoint and its delivery log. |
| `POST /api/webhooks/:id/test` | admin | Send a test delivery now, once, even to an endpoint that is turned off. Answers `{ok, message, delivery, webhook}`. |
| `GET /api/webhooks/:id/deliveries` | admin | `{items}`: the endpoint's 50 newest deliveries, each `{id, events, summary, status, attempts, responseCode, error, nextAttemptAt, createdAt, deliveredAt}`. `status` is `pending`, `retrying`, `delivered`, or `failed`. |
| `GET /api/feeds` | admin | [HTTP feeds](integrations.md#push-the-topology-after-each-scan). Each answers with `urlOrigin` (scheme, host, and port) and `hasSecret`, never the address or the secret, and `allNetworks`, `networkIds`, `allowHttp`, `enabled`, `sendAfterScans`, `omitStale`, and its last delivery. |
| `POST /api/feeds` | admin | Create a feed: `{name, url, secret?, allNetworks?, networkIds?, allowHttp?, enabled?, sendAfterScans?, omitStale?}`. `allNetworks` (the default) sends every network, including ones added later; otherwise `networkIds` names at least one. `url` must be `https://` unless `allowHttp` is true, and holds no user name or password. |
| `PUT /api/feeds/:id` | admin | Change a feed. An empty `url` or `secret` keeps the stored one; `clearSecret: true` removes the secret. |
| `DELETE /api/feeds/:id` | admin | Delete a feed and its delivery log. |
| `POST /api/feeds/:id/test` | admin | Send a test body (`nerdpoll.feed.test`, not a topology) now, once, even to a feed that is turned off. Answers `{ok, message, delivery, feed}`. |
| `POST /api/feeds/:id/send` | admin | Send now: `{networkId?}`. Sends each network the feed takes, or the one named, at once; a server error or no answer goes on to the retry schedule. Answers `{ok, message, deliveries, feed}`. `409` for a feed that is turned off. |
| `GET /api/feeds/:id/deliveries` | admin | `{items}`: the feed's 50 newest deliveries, each `{id, kind, networkId, networkName, status, attempts, responseCode, error, devices, bytes, gzipped, nextAttemptAt, createdAt, deliveredAt}`. `kind` is `scan`, `manual`, or `test`; `status` is `pending`, `retrying`, `delivered`, `failed`, or `replaced`. |
| `GET /api/netbox` | admin | [NetBox outputs](integrations.md#netbox). Each answers with `baseUrl` and `hasToken`, never the token, and `allowHttp`, `enabled`, `syncAfterScans`, `allNetworks`, `networkIds`, `deleteRemoved`, `netboxVersion`, and its last sync: `lastSyncAt`, `lastSyncStatus` (`ok`, `partial`, or `failed`), `lastSyncMessage`, `lastSyncCounts`. |
| `POST /api/netbox` | admin | Create a NetBox connection: `{name, url, token, allowHttp?, enabled?, syncAfterScans?, allNetworks?, networkIds?, deleteRemoved?}`. `url` is NetBox's address, with or without `/api`; it must be `https://` unless `allowHttp` is true, and holds no user name or password. `deleteRemoved` is off unless set. |
| `PUT /api/netbox/:id` | admin | Change a connection, with the same fields. An empty `url` or `token` keeps the stored one. |
| `DELETE /api/netbox/:id` | admin | Delete a connection. Nothing in NetBox is changed. |
| `POST /api/netbox/:id/test` | admin | Read NetBox's version and one device with the token; writes nothing. Answers `{ok, version, message, connection}`. |
| `POST /api/netbox/:id/dry-run` | admin | What a sync would do, without writing: `{dryRun, status, message, version, counts, lines, moreLines, connection}`. `counts` is `{created, changed, unchanged, conflicts, deleted, left, errors}`; `lines` lists up to 500 objects, each `{action, object, name, detail}`, `action` being `create`, `change`, `conflict`, `delete`, `leave`, or `error`. Works on a connection that is turned off. |
| `POST /api/netbox/:id/sync` | admin | Sync now, with the same answer as the dry run. `409` for a connection that is turned off. |
| `GET /api/settings/oidc` | admin | The [single sign-on](users.md#single-sign-on) settings, `{settings, redirectUri}`: `settings` has `hasClientSecret`, never the secret; `redirectUri` is the address to register at the provider. Not with an API token. |
| `PUT /api/settings/oidc` | admin | Change them: `enabled`, `name`, `issuer`, `clientId`, `clientSecret` (left out keeps it, `null` removes it), `scopes` (must hold `openid`), `usernameClaim`, `groupsClaim`, `adminGroups` and `viewerGroups` (one group a line), `defaultRole` (`none` or `user`), `localSignIn` (`everyone` or `builtin`), `redirectUri` (empty for NerdPoll's own address), and `allowHttp`. Not with an API token. |
| `POST /api/settings/oidc/test` | admin | `{issuer, allowHttp}`: reads the provider's discovery document and key set and reports what it found: endpoints, signing algorithms, PKCE, and the number of signing keys. `502` with the reason when it cannot. Not with an API token. |
| `GET /api/settings` | user | Scan settings. |
| `PUT /api/settings` | admin | Change scan settings: `allowUserScans`, `scanHistoryPerNetwork` (5–1000), `maxConcurrentScans` (1–8), `endpointsPerDevice` (100–50000), `endpointRetentionDays` (1–365), `changeRetentionDays` (1–3650), `webhookLogDays` (1–365), and the [crypto scan limits](crypto.md#limits-and-settings): `cryptoConnectionsPerSecond` (1–500), `cryptoMaxInFlight` (1–128), `cryptoPerHost` (1–8), `cryptoTimeoutMs` (500–15000), and `cryptoExpiryWarningDays` (1–365), and `configBackupsPerDevice` (1–1000, default 50): the [configuration backups](discovery.md#configuration-backups) each device keeps, and `mcpEnabled` (default `false`): whether the [MCP server](integrations.md#ask-an-assistant-over-mcp) answers; turning it off ends its open sessions. A field left out keeps its value. |
| `GET /api/dashboard` | user | Counts, recent scans, and each output's last result for the dashboard: `consumers` (NerdGram connections) `feeds` (HTTP feeds: id, name, on or off, and the last delivery's time and status, never the address), and `netbox` (NetBox outputs: id, name, on or off, and the last sync's time and status, never the address or token). |
| `GET /api/cluster` | user | What this NerdPoll is among [distributed nodes](distributed.md): `{role, cluster, node, listener, ha, master, joining, jobs, nodes, joinTokens, restored, defaults}`. `role` is `standalone`, `master`, `standby` (the HA master), or `slave`. On either master, `listener` is its cluster port (`{address, port, open, error, localOnly}`), and `nodes` lists every node with its `role` (`master` or `slave`), `active` (`true` for the master in charge), `misses` (the masters a slave says it does not reach), its `state` (`online`, `offline`, or `version`), version, address, last contact, `networks` it polls (`{id, name, only}`, `only` when no other node does), and `jobs`, how many reads it has under way (an address of a discovery scan, or a port of a crypto scan); on a slave, `jobs` is its own, and on a slave or the HA master, `master` is `{name, address, reachable, lastContactAt, error, removed}`. `ha` is `null` without an HA master, else `{autoTakeover, standby, copy, behindSeconds, problem, takeover}`: `standby` is its name, `copy` is `in_step`, `copying`, `behind`, or `offline`, and `takeover`, on the HA master while the master is silent, is `{note, inSeconds}`. `joinTokens` (administrators only) lists the ones not used yet, never the token. |
| `POST /api/cluster/master` | admin | Make this NerdPoll the master of a new cluster, or of the one a restored database holds: `{clusterName, nodeName, address}`. `address` is a name or IP address, with a port if it is not 8791. Opens the cluster port. Answers `201` with the cluster. |
| `PUT /api/cluster` | admin | Change the master's cluster name and address: `{clusterName, address}`. |
| `POST /api/cluster/join` | admin | Join a cluster: `{token, nodeName, address?}`. The token says whether as a slave or as the HA master, which must give the `address` the other nodes reach it by, and whose own data is then replaced. |
| `POST /api/cluster/leave` | admin | Leave the cluster. The master must be its last node. `note` says what is left to do, such as removing this node on a master that did not answer. |
| `PUT /api/cluster/ha` | admin | On the master: `{autoTakeover}`, whether the HA master takes over by itself. |
| `POST /api/cluster/switchover` | admin | On the master: hand the master role to the HA master, with every change. `409` when its copy is not in step. |
| `POST /api/cluster/takeover` | admin | On the HA master: take the master's place. `409` while the master answers, and while there is no copy yet. |
| `POST /api/cluster/tokens` | admin | Make a join token: `{code, role?, replaces?}`, a current six-digit code from your authenticator app, and what the node becomes: `slave` (the default) or `master`, the HA master. `409` when there is one. `replaces` is the id of a slave whose place the machine takes, with its name and networks: see [Replace a slave](distributed.md#replace-a-slave). Answers `201` with `{token, expiresAt}`; the token is in this answer only, works once, and expires after an hour. 5 code attempts a minute. |
| `DELETE /api/cluster/tokens/:id` | admin | Withdraw a join token that was not used. |
| `PATCH /api/cluster/nodes/:id` | admin | Rename a node: `{name, address?}`. `address` is for the HA master only: where the other nodes reach it. |
| `DELETE /api/cluster/nodes/:id` | admin | Remove a node. It is shut out at once. |
| `GET /api/audit` | admin | The audit log, newest first. `?search=` filters. |
| `GET /api/audit/export.csv` | admin | The audit log as a [CSV file](features.md#exports), newest first, at most 100,000 entries. `?search=` filters. |

The bodies of the create and change routes are the same as the forms in the web app send. The schemas are in `server/src/routes.ts`, `server/src/credentials/routes.ts`, `server/src/users/routes.ts`, `server/src/webhooks/routes.ts`, `server/src/consumers/feedRoutes.ts`, `server/src/consumers/integrationRoutes.ts`, `server/src/consumers/netboxRoutes.ts`, and `server/src/tokens/routes.ts`.

## See also

- [Using NerdPoll with other tools](integrations.md)

- [Users, roles, and sign-in](users.md)
- [Security](security.md)
- [Configuration](configuration.md)
- [Sending diagrams to NerdGram](nerdgram.md)
- [Webhooks](webhooks.md)
- [Monitoring](monitoring.md)
