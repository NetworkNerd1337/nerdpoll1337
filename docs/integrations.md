# Using NerdPoll with other tools

How to get what NerdPoll discovers into tools other than NerdGram: scripts, a CMDB, monitoring, or your own apps.

[Back to the documentation index](README.md)

NerdGram is the first app NerdPoll feeds, and [its own page](nerdgram.md) covers it. This page is for everything else. Every way in this page reads what NerdPoll has stored; none of them asks a device or a cloud again, and none sends data anywhere you did not set up.

## Contents

- [What you can use today](#what-you-can-use-today)
- [Read the topology](#read-the-topology)
  - [A token for the tool](#a-token-for-the-tool)
  - [One network, or several](#one-network-or-several)
  - [Keep a copy current](#keep-a-copy-current)
  - [Example: list every link](#example-list-every-link)
- [Coming next](#coming-next)
- [See also](#see-also)

## What you can use today

| You want | Use | Page |
| --- | --- | --- |
| A whole network, its devices and the links between them, in one call | The topology export | [Read the topology](#read-the-topology) |
| The device list, with search and filters | `GET /api/devices`, or its CSV export | [HTTP API](api.md#examples) |
| What changed, and when | `GET /api/changes`, or its CSV export | [HTTP API](api.md#examples) |
| To be told when a device or link changes, or a scan fails | Webhooks to Slack, Microsoft Teams, or your own endpoint | [Webhooks](webhooks.md) |
| To start a scan from a script or a scheduler | `POST /api/networks/:id/scan` with a scan token | [HTTP API](api.md#examples) |
| To watch NerdPoll itself | Prometheus metrics | [Monitoring](monitoring.md) |

Each of these takes an [API token](api.md#api-tokens). Reading needs only a **Viewer** token.

## Read the topology

`GET /api/networks/:id/topology` answers with one network's devices, every interface, the links between them, routing peers, and VLANs, in one JSON document. It is the same data the device pages and NerdGram's diagrams come from, with the same rules for what a link is: CDP, LLDP, and cloud links, and the inferred OSPF, BGP, and shared-subnet links, each listed once, a port-channel as one link with its member ports. The format is NerdPoll's own, `nerdpoll.topology`, and is described field by field in [Topology](api.md#topology).

### A token for the tool

1. As an administrator with two-factor sign-in on, open **API tokens** and choose **Create token**.
2. Name it after the tool, give it the **Viewer** role, and pick how long it lasts. A viewer token can read and change nothing.
3. Copy the token once, into the tool's secret store or a file only the tool can read. NerdPoll does not show it again.

See [API tokens](api.md#api-tokens). The examples below read the token from `$NERDPOLL_TOKEN` and the address from `$NERDPOLL_URL`, such as `https://nerdpoll.example.com`.

### One network, or several

Find the network's ID:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" "$NERDPOLL_URL/api/networks"
```

Read its topology:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" "$NERDPOLL_URL/api/networks/3/topology"
```

Read several networks as one document, for example a WAN and the AWS account its VPN tunnels end in. Each device is listed once, and the links between the networks end on the devices themselves:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" "$NERDPOLL_URL/api/topology?networkIds=3,4"
```

Add `omitStale=true` to leave out devices that have not answered for the network's **Stale after** days, and `endpoints=true` to add the hosts on switches' access ports. See [Topology](api.md#topology).

### Keep a copy current

The topology is as current as the last scan of each network. To keep a copy in another tool:

- Read it after each scan. A [webhook](webhooks.md) for `device.new`, `device.unreachable`, or `link.lost` tells your tool when a scan found something; read the topology then.
- Or read it on a timer no shorter than the network's scan schedule. Reading more often returns the same document.
- Match devices by `id`, not by name: a device keeps its `id` while NerdPoll holds it, and its name can change.
- A device missing from a new document was removed from NerdPoll, or left out as stale with `omitStale=true`.

### Example: list every link

With `jq`, each link as one line, by device name:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" "$NERDPOLL_URL/api/networks/3/topology" | jq -r '(.devices | map({key: (.id|tostring), value: .name}) | from_entries) as $name | .links[] | "\($name[.a.deviceId|tostring]) \(.a.interface) -> \(if .b.deviceId then $name[.b.deviceId|tostring] else .b.external.name end) \(.b.interface) [\(.kind)\(if .inferred then ", inferred" else "" end)]"'
```

A line looks like `core1.example.com TenGigabitEthernet1/1/1 -> dist1.example.com Ethernet1 [lldp]`.

## Coming next

The [roadmap](roadmap.md#next-nerdpoll-on-its-own-and-with-other-tools) has the plan: NerdPoll sending the topology to any address after each scan (issue #73), outputs for Prometheus, NetBox, and Ansible (#75), and a map in NerdPoll itself (#76). Each will get its own section here.

## See also

- [HTTP API](api.md)
- [Webhooks](webhooks.md)
- [Monitoring](monitoring.md)
- [Sending diagrams to NerdGram](nerdgram.md)
- [Security](security.md)
