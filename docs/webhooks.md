# Webhooks

Tell a chat channel or another system when a device stops answering, a link is lost, a certificate is about to expire, or a scan, a sync, or a feed delivery fails.

[Back to the documentation index](README.md)

A webhook endpoint is an address NerdPoll sends an HTTP `POST` to. It can get Slack or Microsoft Teams messages, or NerdPoll's own JSON for your scripts and monitoring.

- **After each scan**, NerdPoll sends each endpoint one message, with every event of that scan the endpoint chose.
- **At other times**, an event is a message of its own when it happens, one for each network. A failed NerdGram sync or feed delivery, or a certificate coming within its expiry warning, works this way.

## Contents

- [Add an endpoint](#add-an-endpoint)
  - [The events a new endpoint has](#the-events-a-new-endpoint-has)
  - [Slack](#slack)
  - [Microsoft Teams](#microsoft-teams)
  - [Limit a webhook to networks and sites](#limit-a-webhook-to-networks-and-sites)
- [Events](#events)
  - [Changes that send nothing](#changes-that-send-nothing)
  - [What counts as crypto drift](#what-counts-as-crypto-drift)
- [Formats](#formats)
  - [JSON](#json)
  - [Slack and Microsoft Teams](#slack-and-microsoft-teams)
- [Check the signature](#check-the-signature)
- [Delivery and retries](#delivery-and-retries)
- [The delivery log](#the-delivery-log)
- [Security](#security)
- [When a delivery fails](#when-a-delivery-fails)

## Add an endpoint

As an administrator, open **Settings & outputs** › **Webhooks** and choose **Add webhook**.

| Field | What to enter |
| --- | --- |
| **Name** | A unique label, such as `Network team channel`. |
| **Format** | **Slack**, **Microsoft Teams**, or **JSON (NerdPoll)**. See [Formats](#formats). |
| **Endpoint address** | The full address the service gave you, such as `https://hooks.slack.com/services/...`. It must start with `https://`, unless you tick **Allow plain HTTP for this endpoint**, and holds no user name or password. On edit, leave it empty to keep the stored address. |
| **Signing secret (optional)** | A secret NerdPoll signs each delivery with, for your own endpoint to [check](#check-the-signature). Slack and Teams do not use one. On edit, leave it empty to keep it, or tick **Remove the stored secret**. |
| **Send when** | The [events](#events) this endpoint gets. A new endpoint starts with [the ones that need attention](#the-events-a-new-endpoint-has). |
| **Networks**, **Sites** | Everything, or [only the networks and sites you choose](#limit-a-webhook-to-networks-and-sites). |
| **Allow plain HTTP for this endpoint** | Off by default. Over plain HTTP, device names and addresses cross the network unencrypted. Use it only on a network you control. |
| **Enabled** | Off keeps the endpoint without sending it anything. **Send test** still works. |

A chat service's webhook address is itself a secret. NerdPoll encrypts it and shows only its origin (scheme, host, and port) again.

Then choose **Send test**. NerdPoll sends one test event at once and says `Delivered: HTTP 204.`, or why it was not delivered. A test is sent once and never retried.

The row shows the endpoint's origin, its format, its events, and its last delivery. Pills show when it is **Off**, **Signed**, or uses **Plain HTTP**.

### The events a new endpoint has

A new endpoint has these events ticked:

- **Devices:** `device.unreachable`, `device.back`, `device.no_access`, `serial.changed`, `config.changed`, `config.rule_broken`, `host_key.changed`
- **Routing and redundancy:** `peer.down`, `redundancy.changed`
- **Failures:** `scan.failed`, `sync.failed`, `feed.failed`, `netbox.failed`, `cloud.failing`
- **Cryptography:** `crypto.certificate_expiring`, `crypto.drift`
- **Differences from NerdGram plans:** `cabling.differs`, `ipplan.differs`
- **The [cluster](distributed.md):** `node.offline`, `node.back`, `cluster.master_changed`

An endpoint saved before an event existed does not get it until you tick it in **Edit**.

### Slack

In Slack, create an app with **Incoming Webhooks**, add a webhook to a channel, and copy its address. Choose the **Slack** format.

### Microsoft Teams

1. In the Teams channel, add a workflow that posts to the channel when a webhook request is received. In Teams, that is **Workflows**, the template **Post to a channel when a webhook request is received**.
2. Copy the address it gives you.
3. In NerdPoll, choose the **Microsoft Teams** format.

NerdPoll sends an Adaptive Card, the message such a workflow posts.

### Limit a webhook to networks and sites

A webhook gets the events of every network, unless you limit it. Under **Networks** and **Sites**, choose **Only the networks I choose** or **Only the sites I choose**, then tick them. With both, an event has to match both.

- **A network's events** are those of its scans, its crypto scans, its syncs, and its feeds.
- **An event about a device** is at the device's site. A lost link is at the site of either end. An expiring certificate is at the site of each device that sends it.
- **An event about no device NerdPoll has**, such as a failed scan or a removed device, is at its network's site.
- **An event of the whole installation** belongs to no network, such as `node.offline`, or a failed sync of a combined diagram. A limited webhook still gets it when it is ticked.
- **A deleted network** leaves the webhook's list. When none is left, the webhook gets no network's events.

**Send test** works whatever the limits. The row shows what a webhook is limited to.

## Events

| Event | When | Example text |
| --- | --- | --- |
| `device.new` | A scan found a device NerdPoll did not have. | `core1.example.com: found, new to NerdPoll (up)` |
| `device.unreachable` | A device stopped answering. | `core1.example.com: status up → unreachable` |
| `device.back` | A device that was unreachable answered again. The text says so when it gives no management access. | `core1.example.com: status unreachable → up` |
| `device.no_access` | A device that was up still answers TCP, but neither SNMP nor SSH. | `core1.example.com: status up → no management access` |
| `device.stale` | A device passed its network's **Stale after** days. See [Stale devices](discovery.md#stale-devices). | `core1.example.com: stale: not seen in the last 30 days` |
| `device.removed` | A device was removed: its network's **Remove after** days passed, or a cloud resource or a controller's device is gone. | `core1.example.com: removed: not seen in the last 60 days` |
| `link.lost` | A link between two devices, or a [hybrid link](cloud.md#hybrid-links), is gone. | `dist1.example.com: link lost: Ethernet3 to access2 Gi1/0/1 (LLDP)` |
| `peer.down` | An OSPF, BGP, EIGRP, or IS-IS session went down, or the device no longer reports it. Not for the sessions of a device that itself stopped answering. | `core1.example.com: routing peer BGP 203.0.113.45 AS 64500 down` |
| `peer.up` | A session that was down is up again. A session NerdPoll sees for the first time sends nothing. | `core1.example.com: routing peer BGP 203.0.113.45 AS 64500 up` |
| `redundancy.changed` | A device became active or standby in a gateway group or a firewall pair, or primary or secondary in an MLAG pair. A failover is one event for each device. See [Redundancy](discovery.md#redundancy). | `core1.example.com: HSRP group 10 on Vlan10 (192.0.2.1): active → standby` |
| `os.changed` | A device's OS version changed. | `core1.example.com: OS version 17.9.4a → 17.12.1` |
| `serial.changed` | A device's serial number changed. | `core1.example.com: serial number LAB0000A001 → LAB0000A002: the hardware may have been replaced` |
| `hardware.changed` | A [part](discovery.md#hardware) was added, removed, or replaced. | `core1.example.com: hardware removed: Power Supply 2 (PWR-C1-715WAC)` |
| `config.changed` | A device's configuration changed: a scan kept a new [configuration backup](discovery.md#configuration-backups). The first backup does not raise it. The text never holds a line of the configuration. | `edge1.example.com: configuration changed: backup 12 → backup 15 (+3 −1 lines)` |
| `config.rule_broken` | A device that followed one of your [configuration rules](configurations.md#rules) no longer does. Once. Not for a new rule, a first backup, or a device accepted for that rule. The text has the rule's own line, never one of the configuration. | `edge1.example.com: no longer follows the rule Our NTP server: missing "ntp server 192.0.2.1"` |
| `host_key.changed` | A device presented a different SSH host key than the one NerdPoll pinned, so NerdPoll did not sign in. | `edge1.example.com: presented a different SSH host key than the one stored. NerdPoll did not sign in.` |
| `scan.failed` | A scan failed. | `Scan failed: No region could be read. See the log for each region's error.` |
| `sync.failed` | A NerdGram sync, after a scan or by hand, could not send a network. | `<connection>: <network>: <the sync's error>` |
| `feed.failed` | A delivery to an [HTTP feed](integrations.md#push-the-topology-after-each-scan) failed for good, after its retries or at once. A test does not raise it. | `<feed>: <network>: HTTP 500. Gave up after 5 attempts.` |
| `netbox.failed` | A [NetBox](integrations.md#netbox) sync, after a scan or from **Sync now**, could not run, or NetBox refused some objects. It cannot run when NetBox is out of reach, or the token is refused or missing. A dry run does not raise it. | `<connection>: <network>: Could not reach NetBox at https://netbox.example.com: ECONNREFUSED.` or `<connection>: Created 0, changed 2, 40 unchanged. 2 refused by NetBox.` |
| `cloud.failing` | A cloud scan could not read a region, subscription, or project, a [controller](controllers.md) scan could not read a site or organization, a [virtualization](virtualization.md) scan could not read a datacenter or node, or any of them could read nothing at all. | `AWS prod: could not read eu-west-1. See the scan's log.` |
| `cabling.differs` | A [cabling check](nerdgram.md#cabling-checked-against-neighbors) finds a port whose neighbor differs from a NerdGram cable map. The check runs after a sync or from **Check cabling now**. Once for each finding the check before did not have. | `NerdGram: Sites/HQ.cablemap.json: core1 GigabitEthernet1/0/2 sees dist3 Ethernet1. C-102 records core1 Gi1/0/2 to dist2 Ethernet1.` |
| `ipplan.differs` | An [IP and VLAN plan check](nerdgram.md#ip-and-vlan-plans-checked-against-what-is-in-use) finds an address, VRF, gateway, VLAN, or host that differs from a NerdGram plan. It runs after a sync or from **Check IP plans now**. Once for each finding the check before did not have. | `NerdGram: HQ addressing: core1 Vlan20: 198.51.100.10 is not the gateway of 198.51.100.0/24. The plan's gateway is 198.51.100.1.` |
| `crypto.certificate_expiring` | A certificate an endpoint sends came within the [certificate expiry warning](crypto.md#certificate-expiry-alerts-and-metrics) (30 days unless you change it), or expired. Once for each, per certificate and network. Also for NerdPoll's own [HTTPS certificate](https.md#before-the-certificate-expires), with no network. | `Certificate www.example.com: expires 2027-01-31, in 12 days. Sent by 192.0.2.10:443 (edge1.example.com).` |
| `crypto.drift` | A crypto scan found [weaker cryptography than the scan before](cbom.md#told-when-it-gets-worse). Once for each. See [below](#what-counts-as-crypto-drift). | `RC4-128 is new on this network (broken or too weak today; NIST's transition does not allow it): at 192.0.2.250:992` |
| `node.offline` | On the master of a [cluster](distributed.md): a node has not answered for 16 seconds. Once, until it is back. The text names the networks that no other node polls. For the HA master, it says that nobody can take over. | `branch-poller (slave) is offline. No other node polls Branch.` |
| `node.back` | A node that was told offline answers again. | `branch-poller (slave) is back.` |
| `cluster.master_changed` | Another node became the master: the HA master took over, or an administrator switched. The new master sends it. | `poller2 is the master now: poller1 was silent for 31 seconds.` |

- The device events come from the scan's [change history](discovery.md#change-history), so the texts match the **Changes** page.
- A scan that changed nothing an endpoint chose sends it nothing.
- A cancelled scan sends what it found before it stopped.
- For `ipplan.differs`, a row planned but not seen sends nothing.

### Changes that send nothing

These kinds of change are on the **Changes** page and send no event:

| Kind | Why |
| --- | --- |
| `interface_added`, `interface_removed`, `interface_status`, `interface_addresses` | On an access switch, they would send a message for every laptop. |
| `link_gained`, `hybrid_link_gained`, `device_moved`, `device_seen_again` | They need nobody's attention. |
| `spanning_tree_changed` | One new root would send a message for every switch. |
| `host_key_changed` | The scan sends `host_key.changed` itself, at each scan that meets the other key. |
| `crypto_endpoint_new`, `crypto_endpoint_gone`, `crypto_certificate_changed` | `crypto.drift` tells you what got weaker. |
| `cabling_differs`, `cabling_cleared`, `ipplan_differs`, `ipplan_cleared` | The checks send `cabling.differs` and `ipplan.differs` themselves. |

### What counts as crypto drift

`crypto.drift` tells you about:

- a new algorithm that is broken, quantum-vulnerable, or not allowed
- a new old version
- an endpoint that no longer meets the policy

## Formats

### JSON

The **JSON (NerdPoll)** format, for your own systems:

```json
{
  "type": "nerdpoll.events",
  "deliveryId": 42,
  "createdAt": "2026-01-01T12:00:00.000Z",
  "network": { "id": 3, "name": "HQ" },
  "run": { "id": 118, "status": "completed" },
  "summary": "1 device unreachable, 1 link lost",
  "events": [
    {
      "event": "device.unreachable",
      "text": "access2.example.com: status up → unreachable",
      "device": { "id": 9, "name": "access2.example.com", "address": "192.0.2.22" },
      "before": "up",
      "after": "unreachable",
      "nerdgram": [{ "connection": "Main NerdGram", "path": "NerdPoll/HQ.mmd", "url": "https://nerdgram.example.com/edit/NerdPoll/HQ.mmd" }]
    },
    {
      "event": "link.lost",
      "text": "dist1.example.com: link lost: Ethernet3 to access2 Gi1/0/1 (LLDP)",
      "device": { "id": 4, "name": "dist1.example.com", "address": "192.0.2.11" },
      "subject": "Ethernet3 to access2 Gi1/0/1 (LLDP)",
      "before": "up",
      "after": "",
      "nerdgram": [{ "connection": "Main NerdGram", "path": "NerdPoll/HQ.mmd", "url": "https://nerdgram.example.com/edit/NerdPoll/HQ.mmd" }]
    }
  ],
  "more": 0
}
```

| Field | What it holds |
| --- | --- |
| `type` | Always `nerdpoll.events`. |
| `deliveryId`, `createdAt` | The delivery's ID, the same on every retry, and when it was queued. |
| `network` | The network the events are about, or `null`. See [By event](#by-event). |
| `run` | The scan. `run.status` is `completed`, `cancelled`, or `failed`. `null` for an event that does not come from a discovery or cloud scan. |
| `summary` | How many of each event, as the Slack and Teams title says it. |
| `events` | At most 50 events. Each has `event` and `text`. `device`, `subject`, `before`, and `after` are there when they apply. |
| `more` | How many events are not listed. |

An event never holds a credential, an SNMP community, or an SSH host key.

#### By event

These events have no `run`:

| Event | `network` | `subject` | `before` and `after` |
| --- | --- | --- | --- |
| `test` | `null` | | |
| `sync.failed` | The network, or `null` for a connection's [combined diagram](nerdgram.md#combined-diagrams), which the text names | The connection | |
| `feed.failed` | The network | The feed | |
| `netbox.failed` | The network whose scan started the sync, or `null` for **Sync now**, which syncs every network the connection takes | The connection | |
| `crypto.certificate_expiring` | The network. `null` for NerdPoll's own certificate | The certificate's name | `after`: its expiry date |
| `crypto.drift` | The network | The algorithm, the version, or the endpoint | `after`: where it was found, or `cannot meet it` |
| `cabling.differs` | The network of the checked diagram, or `null` for a combined diagram | The port | `before`: the cable's ID in the map. `after`: the neighbor seen and its port |
| `ipplan.differs` | The network of the checked diagram, or `null` for a combined diagram | The address, or `VLAN <id>` | |
| `node.offline`, `node.back` | `null` | The node's name | `online` and `offline`; the other way round for `node.back` |
| `cluster.master_changed` | `null` | The node's name | The old and the new master |

The `device` of two of them can be one NerdPoll does not hold:

- **`cabling.differs`:** the device NerdGram reported. Its `id` is `null` when NerdPoll does not hold it.
- **`ipplan.differs`:** the device the finding is about. Its `id` is `null`, and its name empty, for a finding about the plan alone, such as a gateway no interface holds.

#### Links to NerdGram

`nerdgram` links the drawing. It is a list of `{connection, path, url}`, one for each [diagram NerdGram holds](nerdgram.md#links-back-to-nerdgram):

| Event | Diagrams linked |
| --- | --- |
| `device.*`, `link.lost`, `config.changed`, `config.rule_broken`, `host_key.changed`, `scan.failed` | Those that draw the event's network, from each connection that is on: the network's own diagram, then each combined diagram it is in. |
| `sync.failed` | The diagram that failed, as NerdGram holds it from the send before. None for one it never took. |
| `test` | One diagram NerdGram holds, if there is one, so you can see how a link looks. |

- The list is `[]` when no diagram draws the network. Other events have no `nerdgram`.
- The addresses are those of connections an administrator set up: NerdPoll adds no destination.
- A device found by a scan is drawn there at the connection's next sync. That is right after the scan when **Sync after each scan** is on.

### Slack and Microsoft Teams

Both get a title line and one line per event, at most 50, then `and <n> more.`:

```text
NerdPoll1337 · HQ: 1 device unreachable, 1 link lost
• access2.example.com: status up → unreachable
• dist1.example.com: link lost: Ethernet3 to access2 Gi1/0/1 (LLDP)
Open in NerdGram: NerdPoll/HQ.mmd · NerdPoll/Everything.mmd
```

When the events link [diagrams in NerdGram](nerdgram.md#links-back-to-nerdgram), each diagram is listed once, at most 5:

- **Slack** gets a last line, **Open in NerdGram:**, with a link for each diagram, and counts the rest.
- **Teams** gets a button for each: **Open in NerdGram** when there is one, `Open <path> in NerdGram` when there are more.

A diagram is named by its path, and its connection too when they come from more than one.

## Check the signature

Every delivery has these headers. `X-NerdPoll-Signature` is there only when the endpoint has a signing secret:

| Header | Value |
| --- | --- |
| `X-NerdPoll-Event` | The event name when the delivery has one kind of event, else `nerdpoll.events`. `test` for a test. |
| `X-NerdPoll-Delivery` | The delivery's ID, the same on every retry. Use it to drop a delivery you already handled. |
| `X-NerdPoll-Signature` | `t=<unix seconds>,v1=<hex>`, where `<hex>` is the HMAC-SHA256 of `<t>.<body>` with the secret. |

Every delivery also has `Content-Type: application/json` and `User-Agent: NerdPoll1337-Webhook`.

To check a delivery:

1. Compute the HMAC of the timestamp, a dot, and the raw body as received.
2. Compare it with `v1` in constant time.
3. Refuse a `t` more than five minutes from your clock.

In Node.js:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

/** True when the delivery is from NerdPoll and recent. rawBody is the request body as received, not re-serialized. */
export function verify(secret, rawBody, header, now = Date.now()) {
  const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header ?? "");
  if (!match) return false;
  const [, t, v1] = match;
  if (Math.abs(now / 1000 - Number(t)) > 300) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest();
  return timingSafeEqual(expected, Buffer.from(v1, "hex"));
}
```

In Python 3:

```python
import hashlib
import hmac
import re
import time


def verify(secret: str, raw_body: bytes, header: str) -> bool:
    """True when the delivery is from NerdPoll and recent."""
    match = re.fullmatch(r"t=(\d+),v1=([0-9a-f]{64})", header or "")
    if not match:
        return False
    t, v1 = match.groups()
    if abs(time.time() - int(t)) > 300:
        return False
    expected = hmac.new(secret.encode(), t.encode() + b"." + raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, v1)
```

## Delivery and retries

- NerdPoll sends each delivery as soon as the scan or sync finishes, and waits at most 10 seconds for an answer.
- Any `2xx` answer is delivered.
- A network error, no answer, `408`, `429`, or `5xx` is tried again after 1, 5, 30, and 120 minutes: five attempts in all. Then the delivery is `failed`.
- Any other answer fails at once. `401` and `403` say `Check the address and the secret.`, and `404` says `Check the address.`
- NerdPoll does not follow redirects. A `3xx` answer fails with `the endpoint redirects, and NerdPoll does not follow redirects. Use the final address.`
- Retries run with the scheduler, every 30 seconds. A delivery waiting when NerdPoll stops is sent after it starts again.
- Turning an endpoint off stops its retries: a waiting delivery fails with `The endpoint is turned off.` Deleting an endpoint deletes its deliveries, waiting ones too.

## The delivery log

**Deliveries** on an endpoint lists its 50 newest deliveries. Each shows:

- when it was queued, and its events
- its status (`pending`, `retrying`, `delivered`, or `failed`) and its attempts; a retrying delivery shows its next try
- the answer or the error
- the NerdGram diagrams it linked, each opening in NerdGram in a new tab

**Send test** says which diagram the test linked: `<endpoint>: Delivered: HTTP 204. It links NerdPoll/HQ.mmd in NerdGram, as events about a device or a link do.`

Delivered and failed deliveries are deleted after **Delivery log (days)** (30 by default, 1 to 365), in **Scanning** on the same page. The same setting covers [HTTP feed](integrations.md#retries-and-the-delivery-log) deliveries. Each delivery keeps the body it sent, with device names and addresses.

## Security

- The address and the signing secret are encrypted like every other secret (see [Stored credentials](security.md#stored-credentials)). The API and the web app show only the address's origin and whether a secret is set. Error messages and logs never contain the address.
- An endpoint receives device names, addresses, and the event texts. It never receives a credential, a community, a token, or a host key.
- Only administrators can add, change, test, or delete an endpoint, or read its deliveries. Each change is in the audit log, with the address's origin only.
- NerdPoll sends to the address an administrator entered, from the NerdPoll machine. Like a NerdGram address, it can be an internal address: give the administrator role only to people you trust with that.

## When a delivery fails

| Message | What to do |
| --- | --- |
| `Could not connect (ECONNREFUSED).` or `(ENOTFOUND)` | The NerdPoll machine cannot reach the address. Check the address, DNS, and any proxy or firewall between them. |
| `No answer within 10 seconds.` | The endpoint is slow or a firewall drops the traffic. |
| `HTTP 401. Check the address and the secret.` or `HTTP 403. Check the address and the secret.` | The endpoint refused the delivery. A Slack or Teams address may have been revoked: create a new one and paste it in **Edit**. |
| `HTTP 404. Check the address.` | The address is wrong or the webhook was deleted at the service. |
| `HTTP 302: the endpoint redirects ...` | Use the address the redirect points to. |
| `The stored address or secret cannot be read with this encryption key. Enter them again in Edit.` | The [encryption key](data-and-backups.md#the-encryption-key) changed. Enter the address, and the secret if it had one, in **Edit**. |
| `Gave up after 5 attempts.` | The endpoint failed for over two and a half hours. Fix it, then **Send test**. |

## See also

- [Sending diagrams to NerdGram](nerdgram.md)
- [HTTP feeds](integrations.md#push-the-topology-after-each-scan): the whole network, not only what changed
- [Change history](discovery.md#change-history)
- [HTTP API](api.md)
- [Security](security.md)
