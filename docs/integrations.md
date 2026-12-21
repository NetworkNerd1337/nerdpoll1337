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
- [Push the topology after each scan](#push-the-topology-after-each-scan)
  - [Add a feed](#add-a-feed)
  - [What NerdPoll sends](#what-nerdpoll-sends)
  - [Example: a receiver in Node.js](#example-a-receiver-in-nodejs)
  - [Retries and the delivery log](#retries-and-the-delivery-log)
  - [When a delivery fails](#when-a-delivery-fails)
- [Prometheus](#prometheus)
  - [What the list holds](#what-the-list-holds)
  - [Set up Prometheus](#set-up-prometheus)
  - [Check it by hand](#check-it-by-hand)
- [Coming next](#coming-next)
- [See also](#see-also)

## What you can use today

| You want | Use | Page |
| --- | --- | --- |
| A whole network, its devices and the links between them, in one call | The topology export | [Read the topology](#read-the-topology) |
| The same document sent to your app after every scan, without polling | An HTTP feed | [Push the topology after each scan](#push-the-topology-after-each-scan) |
| The device list, with search and filters | `GET /api/devices`, or its CSV export | [HTTP API](api.md#examples) |
| What changed, and when | `GET /api/changes`, or its CSV export | [HTTP API](api.md#examples) |
| To be told when a device or link changes, or a scan fails | Webhooks to Slack, Microsoft Teams, or your own endpoint | [Webhooks](webhooks.md) |
| To start a scan from a script or a scheduler | `POST /api/networks/:id/scan` with a scan token | [HTTP API](api.md#examples) |
| Prometheus and snmp_exporter to poll every device NerdPoll found | Prometheus HTTP service discovery | [Prometheus](#prometheus) |
| To watch NerdPoll itself | Prometheus metrics | [Monitoring](monitoring.md) |

Each way to read takes an [API token](api.md#api-tokens); reading needs only a **Viewer** token. Webhooks and HTTP feeds are set up by an administrator and need no token: NerdPoll sends to them.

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

- Let NerdPoll send it: an [HTTP feed](#push-the-topology-after-each-scan) posts each network's topology to your tool after every scan.
- Or read it after each scan. A [webhook](webhooks.md) for `device.new`, `device.unreachable`, or `link.lost` tells your tool when a scan found something; read the topology then.
- Or read it on a timer no shorter than the network's scan schedule. Reading more often returns the same document.
- Match devices by `id`, not by name: a device keeps its `id` while NerdPoll holds it, and its name can change.
- A device missing from a new document was removed from NerdPoll, or left out as stale with `omitStale=true`.

### Example: list every link

With `jq`, each link as one line, by device name:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" "$NERDPOLL_URL/api/networks/3/topology" | jq -r '(.devices | map({key: (.id|tostring), value: .name}) | from_entries) as $name | .links[] | "\($name[.a.deviceId|tostring]) \(.a.interface) -> \(if .b.deviceId then $name[.b.deviceId|tostring] else .b.external.name end) \(.b.interface) [\(.kind)\(if .inferred then ", inferred" else "" end)]"'
```

A line looks like `core1.example.com TenGigabitEthernet1/1/1 -> dist1.example.com Ethernet1 [lldp]`.

## Push the topology after each scan

An **HTTP feed** sends a network's topology to your app instead of your app asking for it. After each completed scan of a network, NerdPoll posts that network's [topology document](api.md#topology) to every feed that takes the network. The body is the same JSON `GET /api/networks/:id/topology` answers with, so one parser reads both.

Use a feed for a CMDB, an inventory database, or your own service that should always hold the newest inventory. Use a [webhook](webhooks.md) to be told what changed.

### Add a feed

As an administrator, open **Settings & outputs**, then **HTTP feeds**, **Add feed**.

| Field | What to enter |
| --- | --- |
| **Name** | A unique label, such as `Inventory app`. |
| **Address** | The full address your app takes the topology at, such as `https://inventory.example.com/nerdpoll`. It must start with `https://`, unless you tick **Allow plain HTTP for this feed**, and holds no user name or password. NerdPoll encrypts it and shows only its origin (scheme, host, and port) again. On edit, leave it empty to keep the stored address. |
| **Signing secret (optional)** | A secret NerdPoll signs each delivery with, so your app can check that it came from NerdPoll. See [What NerdPoll sends](#what-nerdpoll-sends). On edit, leave it empty to keep it, or tick **Remove the stored secret**. |
| **Networks** | **Every network, including ones added later** (the default), or **Only the networks I choose**, with at least one ticked. |
| **Send after scans** | On by default: each completed scan of a network the feed takes sends that network. Off, the feed sends only with **Send now**. A failed or cancelled scan sends nothing. |
| **Leave out stale devices** | Off by default. On, devices that passed their network's **Stale after** days are left out, as with `omitStale=true`; `leftOutStale` counts them. A network with **Leave stale devices out of outputs** on leaves them out of every feed, whatever this says. |
| **Allow plain HTTP for this feed** | Off by default. Over plain HTTP, every device name, address, and interface in the network crosses the network unencrypted. Use it only on a network you control. |
| **Enabled** | Off keeps the feed without sending it anything. **Send test** still works. |

Then, on the feed's row:

- **Send test** posts a small test body once, at once, and says `Delivered: HTTP 204.`, or why it was not delivered. A test is never retried.
- **Send now** posts each network the feed takes at once, and says `Sent 2 networks.`, or which failed and why. A failure that may pass, such as a server error, goes on to the retry schedule.
- **Deliveries** lists what was sent. See [Retries and the delivery log](#retries-and-the-delivery-log).

The row shows the feed's origin, whether it sends after each scan or only with **Send now**, its networks, and its last delivery. Pills show when it is **Off**, **Signed**, or uses **Plain HTTP**.

![The Add feed form: name, address, signing secret, networks, and the switches.](images/feed-form.png)

### What NerdPoll sends

One `POST` per network, with these headers:

| Header | Value |
| --- | --- |
| `Content-Type` | `application/json` |
| `User-Agent` | `NerdPoll1337-Feed` |
| `X-NerdPoll-Event` | `topology`, or `test` for **Send test**. |
| `X-NerdPoll-Delivery` | The delivery's ID, the same on every retry. Use it to drop a delivery you already handled. |
| `X-NerdPoll-Signature` | Only with a signing secret: `t=<unix seconds>,v1=<hex>`, where `<hex>` is the HMAC-SHA256 of `<t>.<body>` with the secret. |
| `Content-Encoding` | `gzip`, when the body is over 64 KiB. Smaller bodies are sent as they are. |

The body of a `topology` delivery is one network's [topology document](api.md#topology-fields): `format` is `nerdpoll.topology`, `networks` holds that one network, and `devices`, `interfaces`, `links`, `routingPeers`, and `vlans` are as the export gives them, without endpoints. A network with no devices yet is sent with empty lists. Each attempt builds the document as the network is at that moment, so a retry sends the newest inventory.

The body of a `test` delivery is not a topology. Accept it and change nothing:

```json
{
  "type": "nerdpoll.feed.test",
  "feed": "Inventory app",
  "createdAt": "2026-12-21T09:30:00.000Z",
  "text": "Test delivery from NerdPoll1337: this feed is set up."
}
```

The signature is over the JSON text, before compression. A receiver that gets a gzip body decompresses it first, then checks the signature over the text, as the example below does. The check is the same as for [webhooks](webhooks.md#check-the-signature): compare in constant time, and refuse a `t` more than five minutes from your clock.

### Example: a receiver in Node.js

A receiver with no dependencies, for Node.js 20 or later. It checks the signature, accepts the test body, and keeps the newest topology of each network in a file:

```js
// receiver.mjs: run with FEED_SECRET=<the feed's signing secret> node receiver.mjs
import { createHmac, timingSafeEqual } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { gunzipSync } from "node:zlib";

const SECRET = process.env.FEED_SECRET;
const PORT = Number(process.env.PORT ?? 8080);
if (!SECRET) throw new Error("Set FEED_SECRET to the feed's signing secret.");

/** True when the body is from NerdPoll and the signature is at most five minutes old. */
function verified(header, text) {
  const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header ?? "");
  if (!match) return false;
  if (Math.abs(Date.now() / 1000 - Number(match[1])) > 300) return false;
  const expected = createHmac("sha256", SECRET).update(`${match[1]}.${text}`).digest();
  return timingSafeEqual(expected, Buffer.from(match[2], "hex"));
}

createServer((req, res) => {
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    let text;
    try {
      const raw = Buffer.concat(chunks);
      text = (req.headers["content-encoding"] === "gzip" ? gunzipSync(raw) : raw).toString("utf8");
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (!verified(req.headers["x-nerdpoll-signature"], text)) {
      res.writeHead(401).end();
      return;
    }
    if (req.headers["x-nerdpoll-event"] === "topology") {
      const topology = JSON.parse(text);
      const network = topology.networks[0];
      writeFileSync(`network-${network.id}.json`, text);
      console.log(`${network.name}: ${topology.devices.length} devices, ${topology.links.length} links (delivery ${req.headers["x-nerdpoll-delivery"]})`);
    }
    res.writeHead(204).end();
  });
}).listen(PORT, () => console.log(`Listening on port ${PORT}`));
```

Put it behind your TLS reverse proxy, and give the feed the proxy's `https://` address. Answer within 30 seconds: NerdPoll waits no longer. Answer `2xx` once the body is stored, and do slow work after that.

### Retries and the delivery log

- Any `2xx` answer is delivered. A network error, no answer within 30 seconds, `408`, `429`, or `5xx` is tried again after 1, 5, 30, and 120 minutes: five attempts in all. Then the delivery is `failed`. Any other answer fails at once, and NerdPoll does not follow redirects. These are the same rules as for [webhooks](webhooks.md#delivery-and-retries).
- A newer delivery of the same network to the same feed replaces one still waiting: the waiting one becomes `replaced`, since the newer one sends the newer topology.
- A delivery that fails for good raises the [`feed.failed`](webhooks.md#events) webhook event, and counts in the [metrics](monitoring.md#metrics). A test does neither.
- Retries run with the scheduler, every 30 seconds. A delivery waiting when NerdPoll stops is sent after it starts again. Turning a feed off stops its retries; deleting it deletes its deliveries.

**Deliveries** on a feed lists its 50 newest deliveries: when each was queued, its network and whether it came after a scan or from **Send now**, its status (`pending`, `retrying`, `delivered`, `failed`, or `replaced`), its attempts, the answer or the error, and the devices and size of the body it sent, with `gzip` when it was compressed. A retrying delivery shows its next try.

A delivery keeps no copy of the body. Delivered, failed, and replaced deliveries are deleted after **Delivery log (days)** (30 by default, 1 to 365), in **Scanning** on the same page.

### When a delivery fails

| Message | What to do |
| --- | --- |
| `Could not connect (ECONNREFUSED).` or `(ENOTFOUND)` | The NerdPoll machine cannot reach the address. Check the address, DNS, and any proxy or firewall between them. |
| `No answer within 30 seconds.` | Your app is slow, or a firewall drops the traffic. Answer once the body is stored, and work on it after. |
| `HTTP 401. Check the address and the secret.` | Your app refused the delivery. Check that it has the same signing secret as the feed. |
| `HTTP 413.` | Your app or its proxy refuses a body that large. Raise its limit, or tick **Leave out stale devices**. |
| `HTTP 302: the endpoint redirects ...` | Use the address the redirect points to. |
| `The network was deleted.` | The network was deleted after the delivery was queued. Nothing to do. |
| `The feed no longer sends <network>.` | The feed's networks changed after the delivery was queued. |
| `The stored address or secret cannot be read with this encryption key. Enter them again in Edit.` | The [encryption key](data-and-backups.md#the-encryption-key) changed. Enter the address, and the secret if it had one, in **Edit**. |
| `Gave up after 5 attempts.` | Your app failed for over two and a half hours. Fix it, then **Send now**. |

## Prometheus

NerdPoll can give Prometheus its list of devices to monitor, in Prometheus's own [HTTP service discovery](https://prometheus.io/docs/prometheus/latest/http_sd/) format. Prometheus reads the list from NerdPoll, and [snmp_exporter](https://github.com/prometheus/snmp_exporter) polls each device on it. A device a scan finds is monitored from the next refresh, with no target file to keep up to date.

This is about your network's devices. To watch NerdPoll itself, see [Monitoring](monitoring.md).

### What the list holds

`GET /api/integrations/prometheus` answers with one entry per device NerdPoll reads over SNMP and has a management address for, in network and then name order. Devices read over SSH alone and cloud resources are left out: snmp_exporter could not poll them. A device that stopped answering stays on the list, so Prometheus keeps trying it and a failing check shows it; add `?status=up` to leave such devices out.

```json
[
  {
    "targets": ["192.0.2.1"],
    "labels": {
      "nerdpoll_device": "core1.example.com",
      "nerdpoll_device_id": "12",
      "nerdpoll_network": "HQ devices",
      "nerdpoll_site": "HQ",
      "nerdpoll_role": "router",
      "nerdpoll_vendor": "Cisco",
      "nerdpoll_platform": "IOS XE",
      "nerdpoll_status": "up",
      "nerdpoll_stale": "false",
      "nerdpoll_snmp_version": "v2c"
    }
  }
]
```

| Label | What it holds |
| --- | --- |
| `nerdpoll_device` | The device's name, or its address when it has none. |
| `nerdpoll_device_id` | Its ID in NerdPoll: `/devices/<id>` opens its page. |
| `nerdpoll_network` | The network it was found in. |
| `nerdpoll_site`, `nerdpoll_role` | Its site and role, as on its page. Empty when not set. |
| `nerdpoll_vendor`, `nerdpoll_platform` | What NerdPoll identified. |
| `nerdpoll_status` | `up`, `reachable` (answers TCP on a management port but neither SNMP nor SSH: `no management access` on its page), or `unreachable`. |
| `nerdpoll_stale` | `true` when the device is [stale](discovery.md#stale-devices). |
| `nerdpoll_snmp_version` | `v2c` or `v3`: the version NerdPoll read it with. |

Every value is a string. No label holds a credential, its name, or anything secret: snmp_exporter needs its own SNMP settings (see below). When nothing matches, the answer is `[]`, so Prometheus clears the list rather than keep old targets.

Narrow the list with any of these:

| Query | What it does |
| --- | --- |
| `?networkId=3` | One network's devices. An unknown network answers `404`. |
| `?status=up` | Only devices that answered SNMP at the last scan. Also `reachable` or `unreachable`. |
| `?vendor=Cisco` | One vendor's devices. Case is ignored. |
| `?omitStale=true` | Leave [stale devices](discovery.md#stale-devices) out. |

Any other query answers `400`. Each target is an address as NerdPoll stores it; an IPv6 address comes without brackets, such as `2001:db8::10`. How snmp_exporter takes an IPv6 target depends on its version: check its documentation before you rely on IPv6 targets.

### Set up Prometheus

1. As an administrator with two-factor sign-in on, open **API tokens** and create a **Viewer** token named `Prometheus`. A viewer token can read and change nothing else. If Prometheus already reads [NerdPoll's metrics](monitoring.md), the same token works for both.
2. Put the token in a file only Prometheus can read, such as `/etc/prometheus/nerdpoll-token`:

   ```bash
   sudo install -m 0600 -o prometheus -g prometheus /dev/null /etc/prometheus/nerdpoll-token
   ```

   ```bash
   sudoedit /etc/prometheus/nerdpoll-token
   ```

3. In snmp_exporter's `snmp.yml`, give it the SNMP settings of your devices. NerdPoll never hands over a community or a passphrase, so snmp_exporter needs its own. This example names one for each SNMP version:

   ```yaml
   auths:
     nerdpoll_v2c:
       version: 2
       community: your-community
     nerdpoll_v3:
       version: 3
       username: your-user
       security_level: authPriv
       auth_protocol: SHA256
       password: your-auth-passphrase
       priv_protocol: AES
       priv_password: your-priv-passphrase
   ```

   Keep `snmp.yml` readable only by snmp_exporter.

4. Add a scrape job to `prometheus.yml`. Use the address you open NerdPoll at, and snmp_exporter's address:

   ```yaml
   scrape_configs:
     - job_name: network-devices
       scrape_interval: 60s
       scrape_timeout: 50s
       metrics_path: /snmp
       params:
         module: [if_mib]
         auth: [nerdpoll_v2c]
       http_sd_configs:
         - url: https://nerdpoll.example.com/api/integrations/prometheus?status=up
           refresh_interval: 5m
           authorization:
             type: Bearer
             credentials_file: /etc/prometheus/nerdpoll-token
       relabel_configs:
         # Devices NerdPoll reads with SNMPv3 use the v3 settings.
         - source_labels: [nerdpoll_snmp_version]
           regex: v3
           target_label: __param_auth
           replacement: nerdpoll_v3
         # Ask snmp_exporter to poll the device, and name the series after it.
         - source_labels: [__address__]
           target_label: __param_target
         - source_labels: [nerdpoll_device]
           target_label: instance
         # Send the scrape to snmp_exporter itself.
         - target_label: __address__
           replacement: 127.0.0.1:9116
   ```

   Every `nerdpoll_` label is on every series of the device, so a query or an alert can use `nerdpoll_network` or `nerdpoll_site`. To keep fewer, add `- action: labeldrop` with `regex: nerdpoll_(platform|stale)` under `metric_relabel_configs`. For NerdPoll on the same machine without a reverse proxy, use `http://127.0.0.1:8790/api/integrations/prometheus`. Send the token only over HTTPS when it crosses a network.

5. Check the file and reload Prometheus:

   ```bash
   promtool check config /etc/prometheus/prometheus.yml
   ```

   ```bash
   sudo systemctl reload prometheus
   ```

6. Open **Status**, then **Service discovery** in Prometheus: `network-devices` lists NerdPoll's devices with their labels. **Targets** shows each one being scraped through snmp_exporter.

Prometheus reads the whole list at every refresh. NerdPoll builds it from what it has stored, so a read asks no device and is quick; there is no need to refresh more often than your scans run. If a read fails, for example with an expired token (`401`), Prometheus keeps the last list it read and logs the error. The token's row on **API tokens** shows when Prometheus last read the list.

### Check it by hand

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" 'https://nerdpoll.example.com/api/integrations/prometheus?networkId=3'
```

## Coming next

The [roadmap](roadmap.md#next-nerdpoll-on-its-own-and-with-other-tools) has the plan: outputs for NetBox and Ansible (#75), and a map in NerdPoll itself (#76). Each will get its own section here.

## See also

- [HTTP API](api.md)
- [Webhooks](webhooks.md)
- [Monitoring](monitoring.md)
- [Sending diagrams to NerdGram](nerdgram.md)
- [Security](security.md)
