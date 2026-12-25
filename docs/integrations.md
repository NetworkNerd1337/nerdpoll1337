# Using NerdPoll with other tools

How to get what NerdPoll discovers into tools other than NerdGram: scripts, a CMDB, monitoring, or your own apps.

[Back to the documentation index](README.md)

NerdGram is the first app NerdPoll feeds, and [its own page](nerdgram.md) covers it. This page is for everything else.

Every way on this page reads what NerdPoll has stored. None of them asks a device or a cloud again, and none sends data anywhere you did not set up.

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
- [NetBox](#netbox)
  - [Make a token in NetBox](#make-a-token-in-netbox)
  - [Add the connection](#add-the-connection)
  - [What NerdPoll writes](#what-nerdpoll-writes)
  - [What is never touched](#what-is-never-touched)
  - [Dry run](#dry-run)
  - [Conflicts](#conflicts)
  - [Troubleshooting](#troubleshooting)
  - [Import networks from NetBox](#import-networks-from-netbox)
- [Ansible](#ansible)
  - [What the inventory holds](#what-the-inventory-holds)
  - [The inventory script](#the-inventory-script)
  - [Use it](#use-it)
- [Ask an assistant over MCP](#ask-an-assistant-over-mcp)
  - [Turn it on](#turn-it-on)
  - [Connect a client](#connect-a-client)
  - [The tools](#the-tools)
  - [How it talks](#how-it-talks)
- [The map](#the-map)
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
| NetBox kept up to date with devices, interfaces, addresses, VLANs, and cables | A NetBox output | [NetBox](#netbox) |
| Ansible to run playbooks against every device NerdPoll found | The Ansible dynamic inventory | [Ansible](#ansible) |
| The TLS and SSH your network offers, as a CycloneDX 1.7 or 1.6 CBOM, or as CSV for a spreadsheet | **Download CBOM** and **Download CSV** on Crypto inventory, or `GET /api/crypto/cbom` | [Crypto inventory](crypto.md#cbom-and-csv-exports) |
| A pipeline to fail when cryptography your policy does not allow is in use | `GET /api/crypto/cbom/policies/own` | [Check a policy from a script](cbom.md#check-a-policy-from-a-script) |
| The CBOM a source code or container scanner makes, beside what your network offers | `POST /api/crypto/cbom/imports` | [CBOMs from other tools](cbom.md#cboms-from-other-tools) |
| An assistant such as Claude to answer questions from the inventory | The MCP server | [Ask an assistant over MCP](#ask-an-assistant-over-mcp) |
| To see a network drawn, without NerdGram | The Map, and its **Download SVG** | [The map](#the-map) |
| To watch NerdPoll itself | Prometheus metrics | [Monitoring](monitoring.md) |

- **Tools that read from NerdPoll** each take an [API token](api.md#api-tokens). Reading needs only a **Viewer** token.
- **Webhooks, HTTP feeds, and NetBox outputs** need no NerdPoll token, because NerdPoll sends to them. An administrator sets them up.

## Read the topology

`GET /api/networks/:id/topology` answers with one network in one JSON document. It holds:

- the devices, with each one's hardware (`components`);
- every interface, and the VLANs;
- the links between devices, and the routing peers.

It is the same data the device pages and NerdGram's diagrams come from, with the same rules for links:

- **CDP, LLDP, and cloud links**, and the inferred OSPF, BGP, and shared-subnet links, are each listed once.
- **A port-channel** is one link, with its member ports.

The format is NerdPoll's own, `nerdpoll.topology`. [Topology](api.md#topology) describes it field by field.

Each network and device also lists the NerdGram diagrams that draw it (`nerdgram`), so your tool can [link back to the drawing](nerdgram.md#links-back-to-nerdgram). The address that opens each comes only with an administrator's token: `url` is `null` with a viewer's.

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

Read several networks as one document, for example a WAN and the AWS account its VPN tunnels end in. Each device is listed once, and links between the networks end on the devices themselves:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" "$NERDPOLL_URL/api/topology?networkIds=3,4"
```

Two options change what is in it (see [Topology](api.md#topology)):

- `omitStale=true` leaves out devices that have not answered for the network's **Stale after** days.
- `endpoints=true` adds the hosts on switches' access ports.

### Keep a copy current

The topology is as current as the last scan of each network. Keep a copy in another tool in one of these ways:

- **Let NerdPoll send it.** An [HTTP feed](#push-the-topology-after-each-scan) posts each network's topology to your tool after every scan.
- **Read it when something changed.** A [webhook](webhooks.md) for `device.new`, `device.unreachable`, or `link.lost` tells your tool when a scan found something. Read the topology then.
- **Read it on a timer** no shorter than the network's scan schedule. Reading more often returns the same document.

When you update your copy:

- Match devices by `id`, not by name. A device keeps its `id` while NerdPoll holds it, and its name can change.
- A device missing from a new document was removed from NerdPoll, or left out as stale with `omitStale=true`.

### Example: list every link

With `jq`, each link as one line, by device name:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" "$NERDPOLL_URL/api/networks/3/topology" | jq -r '(.devices | map({key: (.id|tostring), value: .name}) | from_entries) as $name | .links[] | "\($name[.a.deviceId|tostring]) \(.a.interface) -> \(if .b.deviceId then $name[.b.deviceId|tostring] else .b.external.name end) \(.b.interface) [\(.kind)\(if .inferred then ", inferred" else "" end)]"'
```

A line looks like `core1.example.com TenGigabitEthernet1/1/1 -> dist1.example.com Ethernet1 [lldp]`.

## Push the topology after each scan

With an **HTTP feed**, NerdPoll sends a network's topology to your app, so your app does not have to ask. After each completed scan, NerdPoll posts the network's [topology document](api.md#topology) to every feed that takes the network. The body is the same JSON `GET /api/networks/:id/topology` answers with, so one parser reads both.

Use a feed for a CMDB, an inventory database, or your own service that should always hold the newest inventory. To be told only what changed, use a [webhook](webhooks.md).

### Add a feed

As an administrator, open **Settings & outputs**, then **HTTP feeds**, **Add feed**.

| Field | What to enter |
| --- | --- |
| **Name** | A unique label, such as `Inventory app`. |
| **Address** | The full address your app takes the topology at, such as `https://inventory.example.com/nerdpoll`, without a user name or password. It must start with `https://`, unless you tick **Allow plain HTTP for this feed**. |
| **Signing secret (optional)** | NerdPoll signs each delivery with it, so your app can check that the delivery came from NerdPoll. See [The signature](#the-signature). |
| **Networks** | **Every network, including ones added later** (the default), or **Only the networks I choose**, with at least one ticked. |
| **Send after scans** | On by default: each completed scan of a network the feed takes sends that network. Off: the feed sends only with **Send now**. A failed or cancelled scan sends nothing. |
| **Leave out stale devices** | Off by default. On: devices that passed their network's **Stale after** days are left out, as with `omitStale=true`. `leftOutStale` counts them. |
| **Allow plain HTTP for this feed** | Off by default. Over plain HTTP, every device name, address, and interface crosses the network unencrypted. Use it only on a network you control. |
| **Enabled** | On by default. Off keeps the feed without sending it anything. **Send test** still works. |

- **The address is a secret.** NerdPoll encrypts it and shows only its origin (scheme, host, and port) again.
- **When you edit a feed**, leave the address or the secret empty to keep the stored one. To remove a secret, tick **Remove the stored secret**.
- **Stale devices:** a network with **Leave stale devices out of outputs** on leaves them out of every feed, whatever the feed says.

Then use the buttons on the feed's row:

- **Send test** posts a small test body once and says `Delivered: HTTP 204.`, or why it was not delivered. A test is never retried.
- **Send now** posts each network the feed takes and says `Sent 2 networks.`, or which failed and why. A failure that may pass, such as a server error, goes on to the retry schedule.
- **Deliveries** lists what was sent. See [Retries and the delivery log](#retries-and-the-delivery-log).

The row shows the feed's origin, when it sends, its networks, and its last delivery. Pills show when it is **Off**, **Signed**, or uses **Plain HTTP**.

![The Add feed form: name, address, signing secret, networks, and the switches.](images/feed-form.png)

### What NerdPoll sends

One `POST` per network, with these headers:

| Header | Value |
| --- | --- |
| `Content-Type` | `application/json` |
| `User-Agent` | `NerdPoll1337-Feed` |
| `X-NerdPoll-Event` | `topology`, or `test` for **Send test**. |
| `X-NerdPoll-Delivery` | The delivery's ID, the same on every retry. Use it to drop a delivery you already handled. |
| `X-NerdPoll-Signature` | Only with a signing secret: `t=<unix seconds>,v1=<hex>`. See [The signature](#the-signature). |
| `Content-Encoding` | `gzip`, when the body is over 64 KiB. Smaller bodies are sent as they are. |

#### The topology body

The body of a `topology` delivery is one network's [topology document](api.md#topology-fields). `format` is `nerdpoll.topology`, and `networks` holds that one network. `devices`, `interfaces`, `links`, `routingPeers`, `vlans`, and `components` are as the export gives them, without endpoints.

- **NerdGram links:** each network and device carries `nerdgram`, the [diagrams NerdGram holds](nerdgram.md#links-back-to-nerdgram) that draw it, with the address that opens each.
- **An empty network** is sent with empty lists.
- **A retry sends the newest inventory.** Each attempt builds the document as the network is at that moment.

#### The test body

The body of a `test` delivery is not a topology. Accept it and change nothing:

```json
{
  "type": "nerdpoll.feed.test",
  "feed": "Inventory app",
  "createdAt": "2026-12-21T09:30:00.000Z",
  "text": "Test delivery from NerdPoll1337: this feed is set up."
}
```

#### The signature

With a signing secret, `<hex>` in `X-NerdPoll-Signature` is the HMAC-SHA256 of `<t>.<body>` with the secret. The check is the same as for [webhooks](webhooks.md#check-the-signature):

1. Decompress a `gzip` body first. The signature is over the JSON text, before compression.
2. Compute the HMAC over the text and compare it in constant time.
3. Refuse a `t` more than five minutes from your clock.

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

- Put the receiver behind your TLS reverse proxy, and give the feed the proxy's `https://` address.
- Answer `2xx` within 30 seconds: NerdPoll waits no longer. Answer once the body is stored, and do slow work after that.

### Retries and the delivery log

The rules are the same as for [webhooks](webhooks.md#delivery-and-retries):

| Your app's answer | What NerdPoll does |
| --- | --- |
| Any `2xx` | The delivery is `delivered`. |
| A network error, no answer within 30 seconds, `408`, `429`, or `5xx` | It tries again after 1, 5, 30, and 120 minutes: five attempts in all. Then the delivery is `failed`. |
| Anything else | The delivery fails at once. NerdPoll does not follow redirects. |

- **A newer delivery replaces one still waiting**, for the same network and feed. The waiting one becomes `replaced`, since the newer one sends the newer topology.
- **A delivery that fails for good** raises the [`feed.failed`](webhooks.md#events) webhook event and counts in the [metrics](monitoring.md#metrics). A test does neither.
- **Restarts:** retries run with the scheduler, every 30 seconds. A delivery waiting when NerdPoll stops is sent after it starts again.
- **Turning a feed off** stops its retries: a waiting delivery fails with `The feed is turned off.` Deleting a feed deletes its deliveries.

**Deliveries** on a feed lists its 50 newest deliveries. Each shows:

- when it was queued, its network, and whether it came after a scan or from **Send now**;
- its status: `pending`, `retrying` (with its next try), `delivered`, `failed`, or `replaced`;
- its attempts, and the answer or the error;
- the devices and size of the body it sent, with `gzip` when it was compressed.

A delivery keeps no copy of the body. Finished deliveries are deleted after **Delivery log (days)**, in **Scanning** on the same page: 30 by default, 1 to 365.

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

NerdPoll can give Prometheus its list of devices to monitor, in Prometheus's own [HTTP service discovery](https://prometheus.io/docs/prometheus/latest/http_sd/) format. Prometheus reads the list from NerdPoll, and [snmp_exporter](https://github.com/prometheus/snmp_exporter) polls each device on it.

A device a scan finds is monitored from the next refresh. There is no target file to keep up to date.

This is about your network's devices. To watch NerdPoll itself, see [Monitoring](monitoring.md).

### What the list holds

`GET /api/integrations/prometheus` answers with one entry per device that NerdPoll reads over SNMP and has a management address for. They are in order of network, then name.

- **Left out:** devices read only over SSH or gNMI, and cloud resources. snmp_exporter could not poll them.
- **Kept on the list:** a device that stopped answering. Prometheus keeps trying it, and a failing check shows it. Add `?status=up` to leave such devices out.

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
| `nerdpoll_status` | `up`, `reachable`, or `unreachable`. `reachable` answers TCP on a management port but neither SNMP nor SSH: `no management access` on its page. |
| `nerdpoll_stale` | `true` when the device is [stale](discovery.md#stale-devices). |
| `nerdpoll_snmp_version` | `v2c` or `v3`: the version NerdPoll read it with. |

- **Every value is a string.**
- **No label holds a credential**, its name, or anything secret. snmp_exporter needs its own SNMP settings (see below).
- **When nothing matches**, the answer is `[]`, so Prometheus clears the list rather than keep old targets.

Narrow the list with any of these:

| Query | What it does |
| --- | --- |
| `?networkId=3` | One network's devices. An unknown network answers `404`. |
| `?status=up` | Only devices that answered SNMP at the last scan. Also `reachable` or `unreachable`. |
| `?vendor=Cisco` | One vendor's devices. Case is ignored. |
| `?omitStale=true` | Leave [stale devices](discovery.md#stale-devices) out. |

Any other query answers `400`.

**IPv6:** each target is an address as NerdPoll stores it, and an IPv6 address comes without brackets, such as `2001:db8::10`. How snmp_exporter takes an IPv6 target depends on its version. Check its documentation before you rely on IPv6 targets.

### Set up Prometheus

1. As an administrator with two-factor sign-in on, open **API tokens** and create a **Viewer** token named `Prometheus`. It can only read. If Prometheus already reads [NerdPoll's metrics](monitoring.md), the same token works for both.
2. Put the token in a file only Prometheus can read, such as `/etc/prometheus/nerdpoll-token`:

   ```bash
   sudo install -m 0600 -o prometheus -g prometheus /dev/null /etc/prometheus/nerdpoll-token
   ```

   ```bash
   sudoedit /etc/prometheus/nerdpoll-token
   ```

3. In snmp_exporter's `snmp.yml`, enter the SNMP settings of your devices. NerdPoll never hands over a community or a passphrase. This example has one entry for each SNMP version:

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

   - **Labels:** every `nerdpoll_` label is on every series of the device, so a query or an alert can use `nerdpoll_network` or `nerdpoll_site`. To keep fewer, add `- action: labeldrop` with `regex: nerdpoll_(platform|stale)` under `metric_relabel_configs`.
   - **NerdPoll on the same machine, without a reverse proxy:** use `http://127.0.0.1:8790/api/integrations/prometheus`. Send the token only over HTTPS when it crosses a network.

5. Check the file and reload Prometheus:

   ```bash
   promtool check config /etc/prometheus/prometheus.yml
   ```

   ```bash
   sudo systemctl reload prometheus
   ```

6. Open **Status**, then **Service discovery** in Prometheus: `network-devices` lists NerdPoll's devices with their labels. **Targets** shows each one being scraped through snmp_exporter.

Good to know:

- **Refresh interval:** Prometheus reads the whole list at every refresh. NerdPoll builds it from stored data, so a read is quick. There is no need to refresh more often than your scans run.
- **If a read fails**, for example with an expired token (`401`), Prometheus keeps the last list it read and logs the error.
- **Last read:** the token's row on **API tokens** shows when Prometheus last read the list.

### Check it by hand

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" 'https://nerdpoll.example.com/api/integrations/prometheus?networkId=3'
```

## NetBox

NerdPoll can keep a [NetBox](https://netboxlabs.com/docs/netbox/) up to date with what it discovers. After each scan, or when you choose **Sync now**, it writes through NetBox's REST API. It creates and updates devices, interfaces, IP addresses, VLANs, inventory items, and cables.

It changes only the objects it created, and deletes nothing unless you turn that on.

You need **NetBox 4.0 or later**. NerdPoll was built against NetBox's REST API from 4.0 to 4.7, where every field it writes has stayed the same. **Test** refuses an older NetBox, which named the device role field differently.

### Make a token in NetBox

Give NerdPoll a NetBox user of its own. You can then see what NerdPoll changed, and take its access away on its own.

1. In NetBox, as an administrator, open **Admin**, then **Authentication**, then **Users**, and add a user named `nerdpoll`.
2. Under **Admin**, then **Authentication**, then **Permissions**, add a permission for that user with these object types and actions:

   | Object types | Actions | Why |
   | --- | --- | --- |
   | DCIM › Site, Manufacturer, Device type, Device role, Platform | View, Add | Found by slug, made when missing, never changed. |
   | Extras › Tag, Custom field | View, Add | The tag `nerdpoll` and the custom field `nerdpoll_device_id`, made on the first sync. |
   | DCIM › Device, Interface | View, Add, Change | NerdPoll's devices and their interfaces. |
   | IPAM › IP address, VLAN | View, Add, Change | Addresses on NerdPoll's interfaces, and the VLANs they carry. |
   | DCIM › Cable | View, Add | Cables from CDP and LLDP. |
   | DCIM › Inventory item | View, Add, Change | Each device's modules, power supplies, and optics. |
   | DCIM › Device, Inventory item | Delete | Only if you turn on **Delete removed devices**. |

3. Under **Admin**, then **Authentication**, then **API tokens**, add a token for `nerdpoll` with **Write enabled** ticked. NetBox 4.5 and later make v2 tokens, which start `nbt_`. NerdPoll sends those as `Bearer`, and older tokens as `Token`.

Notes on permissions:

- NetBox's permissions cannot say "only objects tagged `nerdpoll`" for an add. NerdPoll's [own rules](#what-is-never-touched) keep it to its objects.
- To make the tag and the custom field yourself, leave out the second row. Make a tag with slug `nerdpoll`, and an integer custom field named `nerdpoll_device_id` on **DCIM › Device**.
- A token cannot do more than its user. A token without **Write enabled**, or a user without a permission, gets `403` from NetBox, and NerdPoll says which call was refused.

### Add the connection

1. Open **Settings & outputs** and choose **Add NetBox** in the **NetBox** card.
2. Enter a **Name**, the **NetBox address**, and the **API token**. The address is the one you open NetBox at, such as `https://netbox.example.com`, with or without `/api` at the end.
3. Choose the **Networks** it syncs: every network, including ones added later (the default), or only the ones you tick.
4. Leave **Sync after scans** on to sync after each completed scan of one of those networks. Turn it off to sync only with **Sync now**.
5. Leave **Delete removed devices** off unless you want NerdPoll to delete devices from NetBox. See [What is deleted](#what-is-deleted).
6. Tick **Allow plain HTTP for this connection** only for a NetBox on a network you control. Over `http://` the token crosses the network unencrypted.
7. Choose **Save connection**, then **Test**, then **Dry run**.

NerdPoll encrypts the token and never shows it again. **Edit** keeps it unless you enter a new one.

**Test** reads NetBox's version and one device with the token, and writes nothing. It says, for example, `Connected to NetBox 4.7.7. The token can read devices. Run a dry run to see what a sync would write.` A read-only token passes **Test**, but a sync with it is refused at its first write.

### What NerdPoll writes

Each sync looks at every device NerdPoll read over SNMP, SSH, or gNMI in the connection's networks, as one inventory. A cable between two networks is found too. Cloud resources are not synced.

NerdPoll marks what is its own:

- Every object it creates carries the tag `nerdpoll`.
- Each device carries its NerdPoll device ID in the custom field `nerdpoll_device_id`. NerdPoll finds the device again by it after a rename.
- NerdPoll never uses a device ID twice, even after the device is deleted. An ID in NetBox always means the same device.

| NetBox object | From NerdPoll | Found by | Kept in step |
| --- | --- | --- | --- |
| Site | The device's site, else its network's **Site**, else its network's name | Slug | Never changed. |
| Manufacturer | The device's vendor, or `Unknown` | Slug | Never changed. |
| Device type | The device's model (or platform), under its manufacturer | Slug, within the manufacturer | Never changed. |
| Device role | The device's role, or `Network device` | Slug | Never changed. |
| Platform | The device's platform, when known | Slug | Never changed. |
| [Device](#devices-in-netbox) | Name, site, role, device type, platform, and serial number | `nerdpoll_device_id` | Name, serial number, device type, and platform. Site and role with a condition. |
| [Interface](#interfaces-in-netbox) | Every interface, with its port-channel and VLANs | Name, on the device | All but the type, which you can refine in NetBox. |
| [IP address](#ip-addresses-in-netbox) | Each interface address, with its prefix length | The address, with its mask, in the global table | Its interface stays as NerdPoll found it. |
| VLAN | Each VLAN a switch reports: ID and name, at the device's site | Site and VLAN ID | Name. |
| [Inventory item](#inventory-items-in-netbox) | Each part of the device's [hardware](discovery.md#hardware) that has a serial number | Serial number, on the device | Name, part ID, description, and manufacturer. |
| [Cable](#cables-in-netbox) | One per CDP or LLDP neighbor between two of NerdPoll's devices | Its two ends | Never changed. |

#### Devices in NetBox

- A new device gets the status `active`. NerdPoll does not change the status later.
- Site and role change only when NerdPoll has its own value for them. A site or role you set in NetBox otherwise stays.

#### Interfaces in NetBox

- NerdPoll writes the name, enabled or disabled, the description, the port-channel, and the VLAN mode with its untagged and tagged VLANs.
- The type comes from the name: `lag` for a port-channel, and `virtual` for a VLAN, loopback, or tunnel interface.
- Any other interface gets its type by speed, or `other`.

#### IP addresses in NetBox

- Link-local IPv6 addresses are left out.
- The management address becomes the device's primary IPv4 or IPv6 address, when it is on one of the device's interfaces.

#### Inventory items in NetBox

- NerdPoll writes the name, part ID (the model), serial number, description, and manufacturer, with `discovered` ticked.
- The manufacturer is the part's maker, else the device's vendor.
- When two parts share a name, the second has its serial added to the name.
- The chassis whose serial is the device's own is left out: it is the device itself.
- A part no longer in the device is left in NetBox, or deleted when **Delete removed devices** is on.

#### Cables in NetBox

- Each cable gets the status `connected`.
- A port-channel gets one cable per member port, never one on the port-channel itself.

- A link that NerdPoll only infers (from subnets, routing peers, or the cloud) never becomes a cable. Neither does a neighbor NerdPoll has not polled.

### What is never touched

- **Objects NerdPoll did not create.** It reads a device, interface, address, or VLAN without the tag `nerdpoll` and leaves it as it is. It uses an existing site, manufacturer, device type, role, or platform, and never changes one.
- **Device fields NerdPoll does not map**, on its own devices too: rack, position, tenant, comments, asset tag, config context, and custom fields other than `nerdpoll_device_id`.
- **Interface fields NerdPoll does not map:** the type once created, the MTU, and the MAC address.
- **Other parts of NetBox:** prefixes, aggregates, circuits, power, virtualization, and so on.
- **Stale devices**, in a network that has **Leave stale devices out of outputs** on. A sync leaves them as NetBox has them.

#### What is deleted

Nothing, unless **Delete removed devices** is on. NerdPoll then deletes only two kinds of its own objects:

- **Inventory items** whose part is no longer in the device.
- **Devices** that a network's [**Remove after**](discovery.md#stale-devices) removed from NerdPoll. The next sync deletes the device from NetBox. NetBox deletes its interfaces, their IP addresses, and its cables with it.

A device an administrator deleted from NerdPoll, or one whose network was deleted, is always left in NetBox. The dry run lists each device or part left behind as **Leave**, with the reason.

### Dry run

**Dry run** shows what a sync would do, and writes nothing. Run one after adding a connection, after changing its networks, and before turning on **Delete removed devices**.

It opens a report:

- totals for create, change, unchanged, conflicts, delete, leave, and refused;
- up to 500 lines, each with its action, the kind of object, its name, and what would change. Unchanged objects are counted, not listed.

A sync opens the same report for what it did, and the connection's row keeps the last result:

| Result | Meaning |
| --- | --- |
| **ok** | Everything was written. |
| **partial** | NetBox refused some writes. The rest were made. |
| **failed** | NetBox could not be reached, or refused the token. |

### Conflicts

NerdPoll stops rather than take over an object it did not create. Each conflict is a line in the report, and the sync goes on with everything else:

| Line | What it means | What to do |
| --- | --- | --- |
| `NetBox already has a device named <name> at <site> that NerdPoll did not create. Left alone.` | A device of that name, in any case, is at that site. NetBox allows one name per site. | Delete or rename the other device, or [hand it to NerdPoll](#hand-a-device-to-nerdpoll). |
| `This interface was not created by NerdPoll. Left alone, with no addresses or cables from NerdPoll.` | NerdPoll's device has an interface of that name without the tag. NetBox often makes these from the device type's interface templates. | Use a device type without interface templates for NerdPoll's devices, so NerdPoll makes its own interfaces. Or tag the interfaces `nerdpoll`. |
| `NetBox already has this address on another interface, or on none. Left alone.` | NetBox keeps one copy of each address in the global table, and someone already has it. | Delete the other copy, or assign it to NerdPoll's interface. |
| `One end already has another cable in NetBox. Left alone.` | One of the two ports already has a cable. | If the cable is wrong, delete it in NetBox. |
| `NetBox already has serial <serial> on this device, not made by NerdPoll. Left alone.` | The device has an inventory item with that serial, without the tag. | Delete the item, or tag it `nerdpoll`. |

#### Hand a device to NerdPoll

1. In NetBox, add the tag `nerdpoll` to the device.
2. Set its `nerdpoll_device_id` to the NerdPoll device ID, which is in the address of the device's page in NerdPoll.

### Troubleshooting

| What you see | Why | What to do |
| --- | --- | --- |
| `NetBox answered 403 to GET /api/status/: Invalid v1 token. …` | NetBox does not know the token, or it expired. | Enter the token again in **Edit**. |
| `NetBox answered 403 to POST /api/…: You do not have permission to perform this action. …` | The token is not write enabled, or its user lacks a permission. | Tick **Write enabled** on the token, and check the permission table above. |
| `NetBox <version> is older than NerdPoll supports. Use NetBox 4.0 or later.` | NetBox 3.x. | Upgrade NetBox. |
| `Could not reach NetBox at <address>: …` | Wrong address, NetBox down, a firewall, or a certificate NerdPoll does not trust. | Open the address from the machine NerdPoll runs on. For a private CA, see [below](#a-netbox-with-a-private-ca). |
| `NetBox answered 404 to /api/…. Check the address: it should be NetBox's own, without /api.` | The address is not NetBox's, or points at a path NetBox does not serve. | Use the address NetBox's web interface opens at. |
| `url: Use an https:// address, or turn on Allow plain HTTP for this connection.` | An `http://` address. | Use `https://`, or allow plain HTTP for a NetBox on a network you control. |
| `The stored token cannot be read with this encryption key. Enter it again in Edit.` | NerdPoll runs with another encryption key than the one the token was saved with. | Enter the token again, or start NerdPoll with its old key. |
| `This NetBox connection is turned off.` | **Sync now** on a connection that is off. | Tick **Enabled** in **Edit**. **Dry run** works either way. |

#### A NetBox with a private CA

Start NerdPoll with `NODE_EXTRA_CA_CERTS` set to the CA certificate's path. In Docker, mount the file into the container too.

#### Where syncs are recorded

- **Audit log:** each **Sync now** and each change to a connection. A new connection is recorded with its address. The token is never in the log.
- **Scan log:** each sync after a scan.
- **Webhooks:** a [webhook](webhooks.md) with the event `netbox.failed` tells you when a sync cannot run, or when NetBox refuses objects.
- **[Metrics](monitoring.md#metrics):** each sync is counted (`nerdpoll_netbox_syncs_total`, `nerdpoll_netbox_last_sync_success`).

A dry run raises no webhook event and is not counted.

### Import networks from NetBox

A NetBox connection also works the other way. **Import** on **Networks**, then **NetBox**, makes a network for each NetBox site, with the site's prefixes as its targets. See [Import networks](features.md#import-networks) for the preview and what an import changes.

NerdPoll only reads for this, and writes nothing to NetBox:

- `/api/dcim/sites/`, with `status=active` and the tag you name;
- `/api/ipam/prefixes/`. A prefix belongs to a site by its scope (NetBox 4.2 and later) or its site field (earlier).

The NetBox user needs **View** on **DCIM › Site** and **IPAM › Prefix**. A user with only the sync's permissions above already has View on Site, so add IPAM › Prefix.

- Without the permission, the preview says `NetBox refused to list its sites or prefixes (403). Give the token's NetBox user View on DCIM › Site and IPAM › Prefix, then try again.`
- A tag NetBox does not have gives `tag: NetBox has no tag with the slug <slug>.`

## Ansible

NerdPoll can be Ansible's inventory. Every device NerdPoll found becomes a host, grouped by network, site, role, vendor, and platform. A device a scan finds is in the next playbook run, with no hosts file to keep up to date.

`GET /api/integrations/ansible` answers with the JSON an Ansible [inventory script](https://docs.ansible.com/ansible/latest/dev_guide/developing_inventory.html#inventory-script-conventions) prints for `--list`. A short script reads it for Ansible.

### What the inventory holds

There is one host per device that NerdPoll reads over SNMP, SSH, or gNMI and has a management address for.

- **Left out:** cloud resources, because Ansible would have no way in.
- **Host name:** the device's name, or its address when it has none.
- **Shared names:** when two devices share a name, in any case, each host gets its device ID after the name (`core1.example.com_12`). No host stands for two devices.

```json
{
  "_meta": {
    "hostvars": {
      "core1.example.com": {
        "ansible_host": "192.0.2.1",
        "nerdpoll_device_id": 12,
        "nerdpoll_network": "HQ devices",
        "nerdpoll_site": "HQ",
        "nerdpoll_role": "router",
        "nerdpoll_vendor": "Cisco",
        "nerdpoll_platform": "Cisco IOS-XE",
        "nerdpoll_model": "C9300-48P",
        "nerdpoll_os_version": "17.09.04a",
        "nerdpoll_status": "up",
        "nerdpoll_stale": false,
        "nerdpoll_polled_via": "snmp"
      }
    }
  },
  "network_hq_devices": { "hosts": ["core1.example.com"] },
  "platform_cisco_ios_xe": { "hosts": ["core1.example.com"] },
  "role_router": { "hosts": ["core1.example.com"] },
  "site_hq": { "hosts": ["core1.example.com"] },
  "vendor_cisco": { "hosts": ["core1.example.com"] }
}
```

| Variable | What it holds |
| --- | --- |
| `ansible_host` | The management address: where Ansible connects. |
| `nerdpoll_device_id` | Its ID in NerdPoll: `/devices/<id>` opens its page. |
| `nerdpoll_network`, `nerdpoll_site`, `nerdpoll_role` | Its network, site, and role, as on its page. Site and role are empty when not set. The network is empty when it was deleted. |
| `nerdpoll_vendor`, `nerdpoll_platform`, `nerdpoll_model`, `nerdpoll_os_version` | What NerdPoll identified. |
| `nerdpoll_status` | `up`, `reachable`, or `unreachable`. `reachable` answers TCP on a management port but neither SNMP nor SSH. |
| `nerdpoll_stale` | `true` when the device is [stale](discovery.md#stale-devices). |
| `nerdpoll_polled_via` | `snmp`, `ssh`, or `gnmi`: how NerdPoll read it. |

No variable holds a credential or its name. Give Ansible its own credentials, for example `ansible_user` and `ansible_network_os` in `group_vars/vendor_cisco.yml`.

#### Group names

Each group name is a prefix (`network_`, `site_`, `role_`, `vendor_`, or `platform_`) and the value in lower case. Each run of other characters becomes one underscore, so Ansible takes the name without a warning:

- `HQ campus` is `network_hq_campus`.
- `Arista Networks` is `vendor_arista_networks`.

An empty site or role makes no group. A deleted network makes none either, but its devices stay in the inventory. Every host is also in Ansible's own `all`.

#### Narrow the inventory

| Query | What it does |
| --- | --- |
| `?networkId=3` | One network's devices. An unknown network answers `404`. |
| `?status=up` | Only devices that answered at the last scan. Also `reachable` or `unreachable`. |
| `?omitStale=true` | Leave [stale devices](discovery.md#stale-devices) out. |

Any other query answers `400`. With no device, the answer is `{"_meta": {"hostvars": {}}}`.

### The inventory script

1. Make a **Viewer** [API token](api.md#api-tokens) for Ansible.
2. Save the script below as `nerdpoll.sh` next to your playbooks.
3. Make it executable: `chmod +x nerdpoll.sh`.

It needs only a POSIX shell and `curl`. It reads the token from the `NERDPOLL_TOKEN` environment variable, so the token is never in the file.

```sh
#!/bin/sh
# Ansible inventory from NerdPoll. Needs NERDPOLL_TOKEN (a Viewer API token).
# NERDPOLL_URL defaults to http://127.0.0.1:8790; NERDPOLL_QUERY narrows it (status=up).
set -eu
: "${NERDPOLL_TOKEN:?set NERDPOLL_TOKEN to a NerdPoll Viewer API token}"
url="${NERDPOLL_URL:-http://127.0.0.1:8790}/api/integrations/ansible"
[ -n "${NERDPOLL_QUERY:-}" ] && url="$url?$NERDPOLL_QUERY"
case "${1:-}" in
  --list)
    # The token goes to curl on standard input, never on its command line.
    printf 'header = "Authorization: Bearer %s"\n' "$NERDPOLL_TOKEN" |
      curl --fail --silent --show-error --max-time 30 --config - "$url"
    ;;
  --host)
    # Every host's variables are in --list's _meta, so Ansible does not ask.
    echo '{}'
    ;;
  *)
    echo "usage: $0 --list | --host <name>" >&2
    exit 2
    ;;
esac
```

`curl --fail` makes a refused read (`401` for a missing or expired token) end the script with an error. By default, Ansible then only warns `Failed to parse inventory with 'script' plugin` and goes on with no hosts.

To make Ansible stop instead, set this in `ansible.cfg` (or `ANSIBLE_INVENTORY_UNPARSED_FAILED=true`):

```ini
[inventory]
unparsed_is_failed = True
```

Use `https://` in `NERDPOLL_URL` when the token crosses a network.

### Use it

```bash
export NERDPOLL_TOKEN='np_...'
export NERDPOLL_URL='https://nerdpoll.example.com'
ansible-inventory -i nerdpoll.sh --graph
```

```text
@all:
  |--@ungrouped:
  |--@network_hq_devices:
  |  |--core1.example.com
  |  |--edge1.example.com
  |--@platform_arista_eos:
  |  |--edge1.example.com
  |--@platform_cisco_ios_xe:
  |  |--core1.example.com
  |--@role_router:
  |  |--core1.example.com
  ...
```

Then use the groups as you would any others:

```bash
ansible-playbook -i nerdpoll.sh backup-configs.yml --limit 'network_hq_devices:&vendor_cisco'
NERDPOLL_QUERY='status=up&omitStale=true' ansible -i nerdpoll.sh role_router -m ansible.netcommon.cli_command -a 'command="show version"'
```

Ansible reads the inventory at the start of every run, from what NerdPoll has stored. It asks no device and is quick. The token's row on **API tokens** shows when Ansible last read it.

## Ask an assistant over MCP

NerdPoll has an [MCP](https://modelcontextprotocol.io) server, so an assistant such as Claude can answer questions from the inventory:

- "Which switch port is 203.0.113.42 on?"
- "What changed on core1 this week?"
- "Which VPN gateways lack post-quantum key exchange?"

The assistant can then hand what it found to NerdGram's own MCP tools, which draw and change diagrams. NerdPoll's tools only read: none changes anything, starts a scan, or reaches a device.

### Turn it on

The MCP server is off until an administrator turns it on: **Settings & outputs** › **MCP server** › **Turn on**. The card shows the address to connect to, `https://<your NerdPoll>/api/mcp`, and ready-made client configurations to copy. **Turn off** ends every open session at once.

A client signs in with an [API token](api.md#api-tokens) in `Authorization: Bearer`, as a script does. Use a **Viewer** token: no tool needs more. An administrator's token adds only each NerdGram diagram's address (`url`), which is otherwise `null`, as on the API.

### Connect a client

Keep the token in an environment variable, not in a file you commit or on a command line. In the shell that starts the client:

```bash
export NERDPOLL_TOKEN='<the token>'
```

**Claude Code**, in your project:

```bash
claude mcp add --transport http --scope project nerdpoll https://nerdpoll.example.com/api/mcp --header 'Authorization: Bearer ${NERDPOLL_TOKEN}'
```

This writes `.mcp.json` in the project. Claude Code reads it when it starts, and puts in the variable's value then. The file holds the variable's name, not the token, so it can be committed. `/mcp` in Claude Code shows the server and its tools.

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

A client that only runs local commands needs a bridge from stdio to HTTP. NerdPoll does not ship one.

### The tools

**Networks and devices**

| Tool | What it answers | Its arguments |
| --- | --- | --- |
| `list_networks` | Every network: ID (for the other tools), kind, site, device count, its last and next scan, and whether crypto scans are allowed. | None |
| `search_devices` | A summary of each device: name, address, network, status, vendor, platform, model, version, serial number, role, site, last seen, and stale since. | `query`, `networkId`, `status`, `vendor`, `stale`, `limit` |
| `get_device` | One device with its interfaces and their addresses, VLANs, CDP and LLDP neighbors, routing peers, links, and hardware, as [`GET /api/devices/:id`](api.md) gives it. Counts its configuration backups, but never gives configuration text. | `id`, or `name` (its exact name, host name, or management address) |
| `find_address` | Which device holds an IP or MAC address, as its management address or on an interface. For an endpoint, the switch port and VLAN it was last seen on. | `address`: IPv4, IPv6, or a MAC in any common form |
| `get_topology` | The [topology document](#read-the-topology) of one network, or of several as one, with hybrid links and each network's NerdGram diagrams. | `networkIds`, `omitStale`, `omit` (any of `interfaces`, `routingPeers`, `vlans`, `components`) |
| `nerdgram_diagrams` | Where NerdGram draws each network: the connection, and the diagram's path, which NerdGram's own tools open. An administrator's token also gets its address. | `networkId` |

`query` in `search_devices` matches part of a name, address, vendor, platform, model, location, or site. It also matches the serial number of the device or a hardware part, and an endpoint's MAC or IP address.

**Scans and changes**

| Tool | What it answers | Its arguments |
| --- | --- | --- |
| `list_changes` | What scans found had changed, newest first, as [Changes](features.md#changes) lists it. | `since` (`24h`, `7d`, `30d`, or an ISO 8601 time), `networkId`, `deviceId`, `kinds`, `limit` |
| `list_scans` | Scans, newest first: status, devices found and new, and what changed. | `networkId`, `limit` |

**Cryptography**

| Tool | What it answers | Its arguments |
| --- | --- | --- |
| `crypto_findings` | What [crypto scans](crypto.md#findings-and-post-quantum-readiness) found wrong, worst first. Adds counts by severity and rule, and post-quantum readiness. | `networkId`, `deviceId`, `severity`, `rule`, `q`, `limit` |
| `search_crypto_assets` | The [CBOM](cbom.md)'s algorithms, keys, certificates, and protocol versions, the broken ones first. Each has its quantum status, strength, places, and the `ref` the next tool takes. | `kind`, `quantum`, `family`, `reused`, `source` (`network`, `imported`, `both`), `q`, `networkId`, `limit` |
| `get_crypto_asset` | One asset: where it was seen, the devices that depend on it, what it uses and what uses it, its findings, and what each policy says. For an algorithm, also which endpoints would stop if it were turned off. | `ref`, `networkId` |
| `check_crypto_policy` | Whether the cryptography in use is allowed by the [NIST transition, CNSA 2.0, or your own policy](cbom.md#policies). | `policy` (`nist`, `cnsa`, `own`), `at` (a day), `state`, `q`, `networkId`, `limit` |
| `migration_plan` | The [migration plan](cbom.md#the-migration-plan): what each endpoint has to do, in order and by when, the milestones, and the work by model and software version. | `step`, `only` (`exposed`, `priority`, `now`, `done`), `q`, `networkId`, `limit` |

- `search_crypto_assets` covers what crypto scans saw and what an [imported CBOM](cbom.md#cboms-from-other-tools) lists. `source` picks one or both.
- `check_crypto_policy` without `policy` gives each policy's counts today, in 2031, and in 2036. With `policy`, it gives what the policy does not accept, and each endpoint.

#### Limits on an answer

- **Items:** `limit` is 50 by default and at most 200.
- **Size:** an answer is at most 200 KB (about 50,000 tokens). A bigger one is refused, with what to ask for instead: a smaller `limit`, one network, a filter, or, for `get_topology`, parts left out.
- **Arguments:** each tool's arguments come with a JSON Schema in `tools/list`. An argument the schema does not have, or a value out of its range, is refused.

### How it talks

- **Protocol:** MCP over Streamable HTTP at `/api/mcp`, protocol version `2025-11-25`. It also speaks `2025-06-18` and `2025-03-26` to a client that asks for one of them. These are the versions with Streamable HTTP that NerdGram's MCP server speaks.
- **Methods:** `initialize`, `notifications/initialized`, `ping`, `tools/list`, and `tools/call`. Any other method is error `-32601`. An unknown tool, or arguments its schema refuses, is error `-32602`. A body that is not JSON is `-32700`.
- **Answers:** each `POST` carries one JSON-RPC message and gets plain JSON back. A notification gets `202` with no body. `GET` answers `405`: there is no event stream, as no tool needs one.
- **Sessions:** `initialize` answers with an `Mcp-Session-Id`, which the client sends with every request after it. A request without one is `400`. An unknown or ended session is `404`, and the client initializes again. `DELETE /api/mcp` with the header ends a session.
  - A session belongs to the token, or the signed-in session, that opened it.
  - It ends after 30 minutes without a request, when NerdPoll restarts, or when the server is turned off.
  - At most 32 sessions are open at once. One more is refused with `429`.
- **Limits:** 600 requests a minute for each token. Past that, `429` with `Retry-After`. A bad token counts against the API's own limit for bad tokens.
- **When it is off:** each `POST` gets `403` and `The MCP server is off. An administrator turns it on in Settings & outputs.`
- **Audit log:** an `mcp.session` entry when a session opens, naming the token, the protocol version, and the client's name. Another entry when it ends, with how many tools it called. MCP requests are not each logged as `token.use`.

## The map

The [Map](features.md#map) in NerdPoll draws the same topology export this page describes. It calls `GET /api/networks/:id/topology`, or `GET /api/topology` for every network together, like any other reader. An app that draws its own diagram can start from the same document.

## See also

- [HTTP API](api.md)
- [Webhooks](webhooks.md)
- [Monitoring](monitoring.md)
- [Sending diagrams to NerdGram](nerdgram.md)
- [Security](security.md)
