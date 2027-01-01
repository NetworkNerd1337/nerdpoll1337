# Sending diagrams to NerdGram

How NerdPoll turns each discovered network into a network diagram in NerdGram1337, and keeps it current.

[Back to the documentation index](README.md)

NerdPoll sends to [NerdGram1337](https://github.com/NetworkNerd1337/NerdGram1337) through NerdGram's automation API. You need NerdGram 3.2.5 or later. Some steps need a [newer one](#nerdgram-versions).

NerdGram is the first consumer of NerdPoll's inventory. Other NetworkNerd1337 apps can be added the same way.

## Contents

- [NerdGram versions](#nerdgram-versions)
- [1. Create a token in NerdGram](#1-create-a-token-in-nerdgram)
- [2. Add the connection in NerdPoll](#2-add-the-connection-in-nerdpoll)
- [3. Test and send](#3-test-and-send)
- [What a sync does, in order](#what-a-sync-does-in-order)
- [What NerdPoll never changes in NerdGram](#what-nerdpoll-never-changes-in-nerdgram)
- [Diagram views](#diagram-views)
- [Layout](#layout)
- [Which networks a connection sends](#which-networks-a-connection-sends)
- [What is sent](#what-is-sent)
- [Hybrid links](#hybrid-links)
- [Combined diagrams](#combined-diagrams)
- [Where diagrams go](#where-diagrams-go)
- [What NerdPoll has sent](#what-nerdpoll-has-sent)
- [Baselines in NerdGram's history](#baselines-in-nerdgrams-history)
- [NerdPoll facts as tags](#nerdpoll-facts-as-tags)
- [NerdGram's checks and pictures](#nerdgrams-checks-and-pictures)
- [Cabling checked against neighbors](#cabling-checked-against-neighbors)
- [IP and VLAN plans checked against what is in use](#ip-and-vlan-plans-checked-against-what-is-in-use)
- [The Checks page](#the-checks-page)
- [NerdGram facts on a device page](#nerdgram-facts-on-a-device-page)
- [From one diagram to another](#from-one-diagram-to-another)
- [Links back to NerdGram](#links-back-to-nerdgram)
- [NerdGram on another machine or in Docker](#nerdgram-on-another-machine-or-in-docker)
- [When a sync fails](#when-a-sync-fails)

## NerdGram versions

An older NerdGram still gets its diagrams. Only the step it cannot do is left out, and the result says so.

| What NerdPoll does | NerdGram |
| --- | --- |
| Send diagrams, move renamed ones, name baselines, run NerdGram's checks, and show pictures | 3.2.5 or later |
| [Check IP and VLAN plans](#ip-and-vlan-plans-checked-against-what-is-in-use) named on the connection | 3.2.10 or later |
| [Tag devices](#nerdpoll-facts-as-tags), and find the cable maps and IP plans a diagram links | 3.5.0 or later |
| [Look devices up](#nerdgram-facts-on-a-device-page) in racks and documents | 3.5.1 or later |
| [Check cabling](#cabling-checked-against-neighbors) | 3.5.3 or later |

## 1. Create a token in NerdGram

The token needs the **read-write** scope.

- NerdGram on Node.js: **Settings**, **Automation tokens**. The token is shown once.
- NerdGram in Docker: on the Docker host, run

```bash
docker exec nerdgram1337 nerdgram token create --name nerdpoll --scope read-write
```

Name it after NerdPoll, so NerdGram's own logs show which tool wrote each diagram.

## 2. Add the connection in NerdPoll

As an administrator, open **Settings & outputs** › **NerdGram connections** and choose **Add NerdGram**.

![The NerdGram connection form: name, address, address for links, API token, folder, diagram view, and the switches.](images/nerdgram-form.png)

You can add more than one connection, for example a production NerdGram and a test one. Each is sent to on its own.

### Address and token

| Field | What to enter |
| --- | --- |
| **Name** | A unique label, such as `NerdGram`. |
| **NerdGram address** | Where NerdPoll reaches NerdGram, without `/api`, such as `https://nerdgram.example.com`. For a NerdGram on the same machine, `http://127.0.0.1:8787`. |
| **Address for links** | Empty by default. Fill it in when your browser opens NerdGram at another address than NerdPoll does. See [Links when the addresses differ](#links-when-the-addresses-differ). |
| **API token** | The token from step 1. It is encrypted at once and never shown again. |
| **Allow plain HTTP for this connection** | Off by default. An `http://` address needs it. |
| **Enabled** | On by default. Off keeps the connection without sending anything, by hand or after scans. |

- **Both addresses:** only `http://` and `https://` are accepted, with no user name or password in the address. A `?query`, a `#fragment`, and a trailing `/` are dropped.
- **Replacing the token:** edit the connection and enter a new one. The field says `A token is stored. Leave empty to keep it.`
- **Plain HTTP:** the read-write token and the whole network cross the network unencrypted. Use it only for a NerdGram on this machine or a network you control. The connection's row shows **Plain HTTP**.
- **Older connections:** one saved with an `http://` address before this option existed has it on, so it keeps working.

### What to send, and when

| Field | What to enter |
| --- | --- |
| **Networks to send** | **Every network, including ones added later** (the default), or **Only the networks I choose**, with at least one ticked. See [Which networks a connection sends](#which-networks-a-connection-sends). |
| **Send a network's diagram after each completed scan** | On by default: every completed scan sends that network. Off: send with **Sync now** only. |
| **Also send a combined diagram of several networks** | Off by default. On: give the diagram a name and choose two or more networks. See [Combined diagrams](#combined-diagrams). |

### How diagrams look

| Field | What to enter |
| --- | --- |
| **Folder in NerdGram** | Where diagrams go. Default `NerdPoll`. Letters, digits, spaces, and `_ . - /` only, and no `..` folder. See [Where diagrams go](#where-diagrams-go). |
| **Diagram view** | **Layer 2 (links)** (the default), **Layer 3 (subnets)**, or **Layered (both)**. See [Diagram views](#diagram-views). |
| **Group devices by** | **No grouping** (the default), or a value the view can group by. See [Layout](#layout). |
| **Direction** | **Left to right** (the default) or **Top to bottom**. |
| **Draw links that are down** | Off by default: NerdGram leaves out a link whose interface is down. On: it draws it. |

### Tags, checks, and baselines

| Field | What to enter |
| --- | --- |
| **Tag diagrams with NerdPoll facts** | On by default, with every fact ticked. NerdPoll sets `nerdpoll:` tags on each device it drew. See [NerdPoll facts as tags](#nerdpoll-facts-as-tags). |
| **Check cabling against NerdGram's cable maps** | On by default. NerdGram compares its cable maps with the CDP and LLDP neighbors NerdPoll found. See [Cabling checked against neighbors](#cabling-checked-against-neighbors). |
| **Cable maps** | Maps for a diagram that links none: one NerdGram path per line, up to 20, each ending in `.cablemap.json`. |
| **Check what is in use against NerdGram's IP and VLAN plans** | On by default. NerdPoll reads the plans and compares them with what it found. See [IP and VLAN plans checked against what is in use](#ip-and-vlan-plans-checked-against-what-is-in-use). |
| **IP plans** | Plans for a diagram that links none: one NerdGram path per line, up to 20, each ending in `.ipplan.json`. |
| **Baselines to keep** | `30` by default, from `0` to `100` for each diagram. `0` names none. See [Baselines in NerdGram's history](#baselines-in-nerdgrams-history). |

## 3. Test and send

![The Settings page: a NerdGram connection with Test, Sync now, Edit, and Delete, and below it the HTTP feeds card.](images/nerdgram-connections.png)

- **Test** calls NerdGram's `whoami` and reports the token's name and scope: `Connected as token "nerdpoll" with read-write scope.` A read-only token is reported as such and cannot send.
- **Sync now** sends every network the connection sends, or the one chosen in **Sync sends**.
- **Diagrams** lists what the connection has sent. See [What NerdPoll has sent](#what-nerdpoll-has-sent).
- **Delete** deletes the connection after you confirm. Diagrams already in NerdGram stay.

### When diagrams are sent

- **By hand:** when an administrator chooses **Sync now**.
- **After a scan:** with **Send a network's diagram after each completed scan** on, a scan that finishes as `completed` sends its network. It goes to every enabled connection that sends that network.
- **Not after a failed or cancelled scan:** such a scan sends nothing.
- **In a cluster:** only the [master](distributed.md) sends.

A failed send is logged and shown on the connection. It never fails the scan.

### Reading the result

**Sync now** lists each network with its path in NerdGram and what happened:

| Result | Meaning |
| --- | --- |
| `Sent 9 devices.` | The diagram is in NerdGram. |
| `Unchanged in NerdGram.` | The diagram was sent, and is the same as before. |
| `Sent 8 devices. Left out 1 stale.` | The network leaves [stale devices](discovery.md#stale-devices) out of outputs. The rest were sent. |
| `Skipped: no devices discovered yet.` | There is nothing to draw. Scan the network first. |
| `Skipped: every device is stale.` | The network leaves stale devices out, and every device is stale. |

An error stands in the same place: see [When a sync fails](#when-a-sync-fails). A [combined diagram](#combined-diagrams) is sent after the networks, as the last line.

The line above the list sums it up: `Sent 3 networks to NerdGram. Skipped 1 network with nothing to draw.`

The connection shows when it last sent and how that went: `ok`, `partial` (some networks failed), or `failed`. The dashboard shows the same.

## What a sync does, in order

NerdPoll takes steps 1 to 4 for each diagram in turn. Once every diagram is sent, it takes steps 5 to 7 for each. A link from one diagram to another is then never reported as broken only because the other had not been sent yet.

| Step | What NerdPoll does | Writes to NerdGram |
| --- | --- | --- |
| 1. Rename | Moves the diagram, only when its name or folder changed. See [Renames](#renames). | Yes |
| 2. Send | Sends the network JSON. NerdGram draws the diagram from it. See [What is sent](#what-is-sent). | Yes |
| 3. Tag | Sets and removes `nerdpoll:` tags. See [NerdPoll facts as tags](#nerdpoll-facts-as-tags). | Yes |
| 4. Baseline | Names the new version, only when the diagram changed. See [Baselines in NerdGram's history](#baselines-in-nerdgrams-history). | Yes |
| 5. Diagram checks | Asks NerdGram to check the diagram. See [NerdGram's checks and pictures](#nerdgrams-checks-and-pictures). | No |
| 6. Cabling | Asks NerdGram to compare its cable maps with the neighbors found. See [Cabling checked against neighbors](#cabling-checked-against-neighbors). | No |
| 7. IP plans | Reads the plans and compares them with what is in use. See [IP and VLAN plans](#ip-and-vlan-plans-checked-against-what-is-in-use). | No |

If step 1 or 2 fails, the diagram fails and the later steps do not run. If a later step fails, the diagram still counts as sent, and its result says why.

## What NerdPoll never changes in NerdGram

- **Your part of a diagram.** NerdGram replaces only the generated block. Edits you make outside it are kept.
- **Diagrams that were not generated from data.** NerdGram refuses to overwrite one, and the network fails with `NerdGram answered 409 ...`.
- **Tags** that do not start with `nerdpoll:`, whether you or NerdGram set them.
- **Baselines** you named yourself.
- **Cable maps, IP and VLAN plans, rack elevations, and other documents.** NerdPoll only reads them or asks NerdGram to compare them.
- **Existing diagrams, by deletion.** NerdPoll never deletes a diagram. When you delete a network or a connection in NerdPoll, its diagrams stay.

A [rename](#renames) is the one time another diagram changes: NerdGram updates the links that point to the diagram that moved.

## Diagram views

| View | What NerdGram draws |
| --- | --- |
| **Layer 2 (links)** | Devices and the links between them, with interface names on each end. CDP and LLDP links are solid. Inferred routing and shared-subnet links are dashed. |
| **Layer 3 (subnets)** | Devices joined by their IPv4 and IPv6 subnets. Two interfaces in one `/30` or `/31` are a link. A larger subnet shared by several devices is drawn as a segment. |
| **Layered (both)** | One diagram with the Layer 2 links and the Layer 3 edges, tagged so you can switch layers in NerdGram. |

NerdGram does the drawing. NerdPoll chooses the view and the [layout](#layout). See NerdGram's own documentation for how each view looks and how layers work.

## Layout

Each diagram is sent with the connection's layout, which NerdGram applies when it draws. The [combined diagram](#combined-diagrams) uses the same layout.

- **Group devices by** puts a box around the devices that share a value.
- **Direction** is left to right, as NerdGram draws network diagrams by default, or top to bottom. Top to bottom suits a tall core-distribution-access tree.
- **Draw links that are down** keeps a link in the picture when its interface is administratively or operationally down. Without it, NerdGram leaves the link out, so a link that went down simply disappears.

What you can group by depends on the view:

| View | Groups by |
| --- | --- |
| Layer 2 | **Site**, **Role**, or **Platform** |
| Layer 3 | **VRF** (each device in the group of its VRFs), **Site**, or **Role** |
| Layered | Nothing. It tags site, VRF, and VLAN on each element instead. |

Changing the view on the form drops a grouping the new view does not take. NerdGram refuses a grouping in the layered view, and so does NerdPoll: `groupBy: The layered view tags site, VRF, and VLAN instead of grouping. Choose no grouping, or another view.`

A connection's row sums its layout up, such as `Layer 3 (subnets) · grouped by VRF · top to bottom · down links drawn`.

## Which networks a connection sends

A connection sends every network, including ones added later, unless you choose **Only the networks I choose** and tick some. Choose networks to keep a lab out of a production NerdGram, or to give each team's NerdGram only its own networks.

- **Sync now**, the **Sync sends** picker, and syncs after scans all follow the choice.
- A scan of a network the connection does not send sends it nothing, and leaves its last sync as it was.
- Choosing such a network in **Sync sends** is refused: `This connection does not send Lab. Edit it to add the network.`
- The connection's row says `Every network` or `Only HQ, Branch`.
- A network you delete drops out of the list. With none left, **Sync now** says `This connection has no network to send. Edit it and choose one.`

The [combined diagram](#combined-diagrams) chooses its own networks. It can include a network whose own diagram the connection does not send.

## What is sent

For each diagram, NerdPoll sends NerdGram's network JSON (`format: "network"`), built from the inventory. It holds [devices](#devices), [interfaces](#interfaces), [VLANs](#vlans), and [links](#links). To see it, use **Download JSON** in [Diagrams](#what-nerdpoll-has-sent).

NerdGram stores the JSON beside the diagram and regenerates the diagram's generated block at each sync.

### Devices

Each polled device is sent with its short host name, platform, model, role, site, and management address. When two devices share a short name, the second is sent as `core1-2`.

A gateway that shares an address over HSRP or VRRP, a firewall in a pair, or a switch in an MLAG pair, says what it does after its platform: `Cisco IOS-XE, HSRP active` or `FortiOS, HA standby`. See [Redundancy](discovery.md#redundancy).

The diagram also shows the edge of what was scanned, as extra devices:

- **Neighbors that were not polled:** CDP and LLDP neighbors and routing neighbors, with what was reported about them.
- **An access point** that a switch sees has the name and model [its wireless controller](discovery.md#access-points) gives.
- **A BGP peer** is described as `BGP peer, AS <number>`.
- **An OSPFv3 neighbor known only by router ID** is named by that router ID, as `OSPFv3 neighbor, router ID <id>`.
- **A routing neighbor that was not polled** is one device per VRF.
- **An identified host:** a neighbor or a host on a switch port that NerdPoll does not poll and [a person named](features.md#unknown-hosts). Its platform ends in what named it: `(identified by AI)`, `(named by hand)`, or `(from the IP plan HQ addressing)`. A host with no name of its own is named by its address.
- **The far end of a VPN tunnel or a Direct Connect interface** is added the same way.

A resource read from a cloud account keeps its whole name (`prod-vpc`). It has a management address only when the cloud gives it one. See [Reading cloud accounts](cloud.md).

### Interfaces

Only interfaces with an address or a link are sent. Other ports are left out to keep the diagram readable. Each has:

- its name, description, speed, and admin and operational status;
- its IPv4 and IPv6 addresses, but no loopback (`127.0.0.0/8` or `::1`) or link-local ones;
- its VRF, or for a cloud subnet, its VPC;
- on a switch port, its VLANs: `switchportMode` (`access` or `trunk`), `accessVlan`, `trunkVlans`, and `nativeVlan`.

`trunkVlans` is left out when the trunk carries every VLAN.

Names are sent as the device spells them. NerdGram shortens them for display: `Ethernet49/1` shows as `Eth49/1`.

### VLANs

The network has one `vlans` list, with each ID once and its name. See [VLANs](discovery.md#vlans).

NerdGram writes the VLANs a Layer 2 link carries on its label, from the ports' fields: `access 10 USERS` or `10,20 native 99`. NerdPoll does not put VLANs in its own labels.

### Links

There is one link per pair of interfaces. A link that both devices report is sent once.

| Order | Links | Drawn |
| --- | --- | --- |
| 1 | Cloud links: a subnet to its gateway, a VPC to its transit gateway, a VPN tunnel to the customer gateway, a VNet peering | Solid |
| 2 | CDP and LLDP links | Solid |
| 3 | OSPF, BGP, EIGRP, and IS-IS adjacencies, and point-to-point subnets that two polled devices share | Dashed |
| 4 | An [identified host](#devices), on the switch port it was learned on | Dashed |

- **Inferred links** are those in the third and fourth rows, sent with `inferred: true`. Those in the third are added only between devices not already joined. Their label says why: `OSPF`, `OSPFv3`, `BGP AS 64500`, `EIGRP AS 100`, `IS-IS`, or `subnet 198.51.100.72/30`.
- **OSPFv3 over link-local addresses:** two routers are paired by router ID. See [IPv6 routing peers](discovery.md#ipv6-routing-peers).
- **A port-channel** is one link between the two port-channel interfaces, not one per member port. Its label gives the member count, such as `LAG, 2 members`.
- **VRFs:** a subnet link within one VRF names it, as in `subnet 203.0.113.200/30, VRF GUEST`. Two interfaces in different VRFs are never linked.

See [Links](discovery.md#links) and [VRFs](discovery.md#vrfs) for how NerdPoll finds them. Where a cloud network meets a polled router, each diagram shows the other side at its edge: see [Hybrid links](#hybrid-links).

### What else goes to NerdGram

Besides the network JSON, NerdPoll sends only what a step needs:

- the values of its [tags](#nerdpoll-facts-as-tags);
- the name and note of a [baseline](#baselines-in-nerdgrams-history);
- the [neighbor text](#cabling-checked-against-neighbors) for a cabling check;
- a device's name and address, when someone [looks it up](#nerdgram-facts-on-a-device-page).

NerdPoll never sends credentials, SNMP or SSH output, scan logs, or users. It contacts only the NerdGram addresses an administrator configured, does not follow redirects, and gives up on a call after 20 seconds.

## Hybrid links

A cloud network and the network of the routers it connects to stay two diagrams. Where NerdPoll joins them (see [Hybrid links](cloud.md#hybrid-links)), each shows the other side at its edge:

- **The cloud network's diagram** shows the router, named as in its own diagram (`wan-rtr1`), with its platform, role, and management address. The VPN tunnels end on the interface that has the customer gateway's address. A BGP session inside a tunnel ends on the tunnel interface, dashed, as `BGP AS 65010`.
- **The router's network's diagram** shows the cloud gateway (`core-tgw`, platform `AWS Transit Gateway`), with the tunnels and the BGP session from the router's side.

A scan sends only its own network's diagram. The other side's diagram shows a new join at its own next sync. To see both sides as one picture, use a [combined diagram](#combined-diagrams).

## Combined diagrams

A connection can also send one diagram of several networks, such as your WAN and an AWS account. Turn on **Also send a combined diagram of several networks**, name it, and choose two or more networks. It goes to `Folder/Name.mmd`, beside each network's own diagram.

### What it shows

- Each device of the chosen networks is drawn once, with what its own diagram shows of it.
- Where two chosen networks meet, the link joins the two real devices. For example, wan-rtr1's VPN tunnels end on core-tgw's tunnel interfaces, and the BGP session inside a tunnel joins the two.
- A routing neighbor known only by address, such as a BGP peer inside a tunnel, is drawn as the chosen networks' device that has that address.
- A join to a network you did not choose stays an edge device, as in the network's own diagram. See [Hybrid links](cloud.md#hybrid-links).
- A stale device is left out only when its own network leaves stale devices out. The result says `Sent 31 devices from 2 networks. Left out 1 stale.`

### When it is sent

- **Sync now** sends it after the networks. A sync of one network sends it too, when that network is in it.
- With **Send a network's diagram after each completed scan** on, a completed scan of any of its networks sends it. This holds even when the connection does not send that network's own diagram.

### Its name and networks

- **Its name must differ from every network's.** With the folder `NerdPoll`, a combined diagram named `WAN` would overwrite the `WAN` network's diagram. Saving it is refused: `combined: The network WAN has the same diagram, NerdPoll/WAN.mmd. Give the combined diagram another name.`
- **A network added later with that name** makes only the combined diagram fail, with `The network WAN has the same diagram, so the combined diagram was not sent. Give it another name.`
- **A network you delete** drops out of it. With none left, a sync says `Skipped: none of its networks exist any more.`
- **One per connection.** For two, add a second connection to the same NerdGram with another folder.

## Where diagrams go

Each network becomes `Folder/Network name.mmd`. With the default folder, the network `HQ campus` becomes `NerdPoll/HQ campus.mmd`. A [combined diagram](#combined-diagrams) follows the same rules, under the name you gave it.

- **Characters:** anything but letters, digits, spaces, `_`, `.`, and `-` in the folder or the network name becomes `-`.
- **Subfolders:** a folder can have them, as in `Sites/East`.
- **Two networks with one path:** `HQ/East` and `HQ-East` both give `NerdPoll/HQ-East.mmd`. NerdPoll sends the first by name and fails the other with `The network HQ-East has the same diagram, NerdPoll/HQ-East.mmd. Rename one of them.`
- **Two NerdPoll installs** that send to one NerdGram should use different folders.

### Renames

When you rename a network, a combined diagram, or the connection's **Folder in NerdGram**, the next sync moves the diagram before it sends it. NerdPoll uses NerdGram's own rename, so these come along:

- the notes you keep outside the generated block;
- the diagram's history and data file;
- the links other diagrams have to it.

The result says `Renamed NerdPoll/HQ.mmd to NerdPoll/HQ campus.mmd in NerdGram. Sent 7 devices.` A rename can also meet one of these:

| In NerdGram | What happens |
| --- | --- |
| The old diagram was deleted | The new one is sent. The result says `NerdPoll/HQ.mmd was no longer in NerdGram.` |
| The new path is taken | The old diagram is left as it is, and the result says so. The diagram is sent to the new path. |
| The diagram is open for editing | Nothing is renamed or sent. The network fails with `Could not rename … NerdGram answered 423: …`, and the next sync tries again. |

## What NerdPoll has sent

NerdPoll remembers each diagram a connection sends. **Diagrams** on a connection lists every one it has sent, or tried to:

| Column | What it shows |
| --- | --- |
| **Diagram** | Its network (or **Combined**) and its path in NerdGram. |
| **Last sent** | When it was last sent, and with how many devices. |
| **Last sync** | How the last send went, with the reason when it did not work. |
| **Baseline** | The last [baseline](#baselines-in-nerdgrams-history) NerdPoll named for it, and when. |
| **Checks** | What [NerdGram's checks](#nerdgrams-checks-and-pictures) found after the last send. |
| **Cabling** | How its neighbors compare with its [cable maps](#cabling-checked-against-neighbors). |
| **IP plans** | How what is in use compares with its [IP and VLAN plans](#ip-and-vlan-plans-checked-against-what-is-in-use). |

Networks the connection sends that have never been sent are named below the list. Each diagram has these actions:

- **Show** draws the diagram as NerdGram does. See [Pictures](#pictures).
- **Open in NerdGram** opens it in NerdGram's editor in a new tab (`<address>/edit/<path>`). The results of **Sync now** have the same link.
- **Download JSON** saves exactly the network JSON a sync would send now (`HQ-campus.network.json`), and sends nothing. Use it to see what NerdGram is given, or to load it into NerdGram by hand.

**Networks** has a **NerdGram** column for administrators, with one line for each connection that sends the network. With more than one connection, each line has the connection's name. A line says one of these:

- `Sent 5 min ago`, with a link to the diagram;
- `Failed`, with the reason on hover;
- `Nothing to send yet`;
- `Not sent yet`.

A network no connection sends says `Not sent`.

Deleting a network deletes its record, and deleting a connection deletes all of its records. The diagrams stay in NerdGram.

## Baselines in NerdGram's history

NerdGram keeps the earlier versions of each diagram in its history. A version with a name is a **baseline**, which NerdGram keeps until the name is taken off.

After a send that changed a diagram, NerdPoll names that version a baseline. The network as each scan found it then stays in NerdGram, and NerdGram can compare any two.

- **Its name** says where it came from: `NerdPoll scan 42 · 2026-05-04 09:30:12 UTC` after a scan, `NerdPoll sync · 2026-05-04 09:31:40 UTC` after **Sync now**. Its note says how many devices were sent. A second one in the same second gets ` (2)` after its name.
- **No change, no baseline.** A send that left NerdGram's diagram as it was says `Unchanged in NerdGram.`
- **Your own baselines** are never touched. Name them in NerdGram (`Before the core swap`), and NerdGram compares them with NerdPoll's like any other.

### How many are kept

**Baselines to keep** is how many of its own baselines NerdPoll keeps per diagram: 30 by default, up to 100. **0** names none.

When a new one goes past the limit, NerdPoll takes the name off its oldest. NerdGram keeps that version as an ordinary revision until its own history limit drops it.

NerdGram allows 100 baselines per diagram, yours and NerdPoll's together. At that limit the send still succeeds, and its result says that no baseline was named. Remove some in NerdGram, or lower **Baselines to keep**.

### Compare two scans

A scan's page shows administrators **In NerdGram**, for each diagram the sync after the scan changed:

- the scan's baseline and the one before it;
- NerdGram's comparison of the two: nodes and links added, removed, and changed, with its summary lines (`1 node added: access1`);
- **Open in NerdGram**.

NerdGram does the comparison, so it shows what NerdGram drew, layout included. A scan whose sync changed nothing in NerdGram has no such card.

In NerdGram, **History** on the diagram lists the baselines. Its compare view shows the same comparison drawn on the diagram.

## NerdPoll facts as tags

NerdGram keeps tags on each node and link of a diagram, as `%% nerdgram:tag <node> <tag> …` lines in its text. After each send, NerdPoll tags each device it drew with what it knows of it, so the facts travel with the diagram:

| Fact | Tag | When |
| --- | --- | --- |
| Role | `nerdpoll:role=switch` | The device has a role, found by discovery or set by hand. |
| Vendor | `nerdpoll:vendor=Juniper%20Networks` | Discovery named the vendor. |
| Stale devices | `nerdpoll:stale` | The device is [stale](discovery.md#stale-devices): recent scans did not find it. A network that leaves stale devices out draws none, so none is tagged. |
| Worst crypto finding | `nerdpoll:crypto=high` | The [crypto inventory](crypto.md) holds something of the device. The value is its worst severity (`critical`, `high`, `medium`, or `low`), or `ok` with no finding. |
| Post-quantum key exchange | `nerdpoll:pq-ready` | Every endpoint of the device whose key exchange NerdPoll read (TLS, SSH, or IKEv2) offers a post-quantum one. Set with the crypto fact. |
| Changed in the last scan | `nerdpoll:changed` | Its network's last scan recorded a [change](features.md#changes) on the device or one of its links. The next scan that changes nothing on it takes the tag off. |

A certificate's finding counts for each device that sends that certificate. A value with a space or `%` in it is written with `%20` and `%25`, as NerdGram does, because a tag cannot hold a space.

### How tags are set and removed

- **Only its own.** NerdPoll changes only tags that start with `nerdpoll:`. Other tags, and every other line of the diagram, stay as they are.
- **When a fact stops being true**, the next sync takes its tag off, also from a device the diagram no longer draws.
- **When you untick a fact**, or **Tag diagrams with NerdPoll facts**, the next sync takes those tags off. With all of them off, the result says `Took <n> NerdPoll tags off.`
- **The result** says how many devices were tagged: `Sent 12 devices. Tagged 12 devices with NerdPoll facts.`
- **Names that clash:** two names that give NerdGram the same node ID (`core-1` and `Core 1`) are left untagged, because NerdPoll cannot tell which node is which.
- **Tags alone are not a change.** A sync that changes only NerdPoll's tags names no [baseline](#baselines-in-nerdgrams-history) and says `Unchanged in NerdGram.`

### If someone edits the diagram at the same time

NerdPoll reads the diagram's tags, then changes them against the version it read. If someone saves the diagram in between, NerdGram refuses the change, and NerdPoll reads the tags again, once.

If NerdGram still refuses, or someone has the diagram open (`423`), the send still counts as sent. Its result says `Could not set NerdPoll tags:` and why, and the next sync tries again.

### Where the tag lines sit

- **Layer 2** and **Layer 3** views: after the diagram's generated block, so NerdGram keeps them when the diagram is sent again.
- **Layered** view: inside the block, which has a tag line for every node. Each send writes the block anew, and NerdPoll sets its tags again straight after.

### See the tags in NerdGram

- In the diagram's code, as `%% nerdgram:tag` lines.
- In the **inspector**, when the diagram has layers on, as the Layered view does. Click a device to see its tags as chips.
- From scripts and agents, with `GET /api/v1/diagrams/tags`, the `nerdgram tags` command, or the `nerdgram_tags` MCP tool. For example, list every device tagged `nerdpoll:stale`.

## NerdGram's checks and pictures

A sync can work while the diagram still has problems: a click link to a diagram that is gone, a node someone emptied, or text Mermaid cannot read. Once every diagram is sent, NerdPoll asks NerdGram to check the diagram (`GET /api/v1/lint`). These are the same checks as **Diagram checks** in NerdGram's editor.

- **The result** says what was found: `Sent 12 devices. NerdGram's checks found 1 error and 2 warnings.` A clean diagram adds nothing.
- **The Checks column** of **Diagrams** says `No problems`, or shows a pill for the errors and one for the warnings. Below them are the first five messages, errors first, each with its line in the diagram.
- **Before the first check**, the column says `Not checked yet`.
- **Open in NerdGram** shows the rest, with NerdGram's own fixes.
- **A device with no link** gives a warning, `unconnected-node`. That is common in a small network, or one whose neighbors NerdPoll cannot read.
- **If the checks fail**, the send still counts as sent. Its result says `Could not run NerdGram's checks:` and why, and **Diagrams** keeps what the last checks found.
- **No webhook** is sent for what the checks find.

### Pictures

**Show** in **Diagrams** draws a diagram as NerdGram does (`GET /api/v1/render`), so you can see it without leaving NerdPoll. **Download SVG** and **Download PNG** save the picture under the diagram's name.

- **How current it is:** NerdPoll keeps each picture for 10 minutes, or until a sync changes the diagram. An edit made in NerdGram may not show until then. **Open in NerdGram** always shows the diagram as it is.
- **Limit:** NerdGram draws at most 30 pictures a minute for a token. Past that, **Show** says `NerdGram is busy; try again in <n> seconds.`
- **Colors:** the picture has NerdGram's colors in both of NerdPoll's themes. NerdGram leaves the page color out of an SVG, so NerdPoll adds one: dark behind light lines, white behind dark ones. **Download SVG** has it too.

NerdPoll does not trust the picture, because it comes from another app:

- It is shown only as an image, never put into the page, so a script in an SVG cannot run.
- The API serves it with a sandboxing `Content-Security-Policy` and `X-Content-Type-Options: nosniff`.
- NerdPoll refuses anything NerdGram sends that is not the picture asked for.

## Cabling checked against neighbors

A NerdGram cable map records which port is cabled to which. The neighbors NerdPoll discovers say what each port actually sees. After each send, NerdPoll gives NerdGram the neighbors of the devices it drew (`POST /api/v1/cablemaps/check-neighbors`), and NerdGram compares the two.

NerdGram follows patch panels in the map to the device at the far end. This needs NerdGram 3.5.3 or later, and a token with the read scope or more.

### Which maps are checked

1. The cable maps the diagram links in NerdGram (**Link a document** in its editor).
2. For a diagram that links none, the maps named in the connection's **Cable maps**.
3. With neither, nothing is checked.

### What the check sends

NerdPoll writes text in the form of `show cdp neighbors detail` and `show lldp neighbors detail` from the neighbors it holds. The text has only each device's name and port, and each neighbor's name and port. NerdGram neither saves nor logs it.

- **CDP first.** An LLDP neighbor on a port CDP already reports is left out, so a port is never counted twice.
- **Left out and counted:** a neighbor without a local port, a name, or a port of its own cannot be compared. The result says `Left out 2 neighbors without a port or a name.`
- **Device names:** a device's neighbors are also left out when NerdGram cannot read the device's name. The name must start with a letter, have only letters, digits, `_`, `.`, and `-`, and be at most 64 characters.
- **Large networks** are sent in parts of at most 4 MiB and 40,000 neighbors each.

### Where you see the result

- **The result of the send:** `Cabling against Sites/HQ.cablemap.json: 12 matched, 2 differences, 1 recorded cable not seen.`
- **The Cabling column** of **Diagrams:** a pill for the differences and one for the cables not seen, or `All 12 matched`.
- **Cabling**, below that table: each diagram's last check against each map, with the counts, the time, and NerdGram's notes.
- **[The Checks page](#the-checks-page):** every difference, for everyone signed in.
- **A device's page:** a **Cabling** column on **Interfaces**, when a diagram that draws its network was checked. A port with a finding says `Other device`, `Other port`, `Not in map`, or `Not seen`, with NerdGram's message on hover. A line above the table names the maps.
- **Webhooks:** a port that newly differs from the map sends the `cabling.differs` event, once for each new finding. See [Webhooks](webhooks.md#events).

A device NerdPoll holds links to its page. The first 500 findings of each check are kept, and the rest are counted.

**Check cabling now**, in **Cabling**, checks again from the neighbors stored now, without a sync. Use it after you fix a map in NerdGram.

### What the findings mean

| Kind | Meaning |
| --- | --- |
| **Another device than the map records** (`different`) | The port sees a device the map does not cable it to. |
| **The right device, another port** (`port`) | The port sees the device the map records, on another of its ports. |
| **No cable recorded** (`missing`) | Neither port has a cable in use in the map. |
| **A cable recorded without its port** (`no-port`), **A cable that leads nowhere** (`incomplete`) | The map's record of the cable is not complete. |
| **A neighbor without a name** (`unnamed`) | The device reported a neighbor NerdGram could not name. Not a difference. |
| **Recorded, but no neighbor seen** (`unseen`) | The map cables a port of a device NerdPoll reported, but the device sees nothing there. Not a difference: the far end may not speak CDP or LLDP. |

### If a check fails, or you turn it off

A map NerdGram does not have, or a check that fails, says `Could not check cabling against <map>:` and why. The send still counts as sent, and the last check that worked is kept.

Turn **Check cabling against NerdGram's cable maps** off on the connection to stop checking. NerdPoll then sends no neighbor text, and **Cabling** says the check is off.

## IP and VLAN plans checked against what is in use

A NerdGram IP and VLAN plan says which subnets, gateways, VLANs, and host addresses are meant to exist. After each send, NerdPoll reads each plan (`GET /api/v1/ipplans/content`) and compares it with what it found:

- the addresses and VRFs on each interface;
- each switch's VLANs;
- with [endpoint collection](discovery.md#endpoints), the hosts seen on access ports.

NerdPoll does the comparison itself and writes nothing to NerdGram. This needs NerdGram 3.2.10 or later, and a token with the read scope or more.

### Which plans are checked

1. The IP and VLAN plans the diagram links in NerdGram (**Link a document** in its editor).
2. For a diagram that links none, the plans named in the connection's **IP plans**.
3. With neither, nothing is checked.

### How it compares

The rules are those of NerdGram's own configuration check:

- **Subnet:** an address belongs to the longest planned subnet that holds it, in its own VRF. A VRF named `default` or `global` is the global table.
- **Addresses never compared:** link-local, loopback, and unspecified ones.
- **Longer prefixes that are fine:** a `/32` or `/128`, and an address in a subnet whose purpose is `Loopbacks`, `Point-to-point`, or `Transit`. Such pools are carved into smaller prefixes.
- **VLANs that need no plan:** VLAN 1 and 1002 to 1005.
- **VLAN names** compare without case. A blank name on either side is no difference.

### Where to see the result

- **The result of the send**, for each plan: `IP plan Plans/HQ.ipplan.json: 120 addresses and 14 VLANs compared, 3 differences, 2 planned but not seen.`
- **The IP plans column** of **Diagrams:** a pill for the differences and one for the rows not seen, or `All 120 as planned`.
- **IP and VLAN plans**, below that table: each diagram's last check against each plan, with the counts and the time. **Open the plan in NerdGram** opens the plan.
- **[The Checks page](#the-checks-page):** every difference, for everyone signed in.
- **A device's page**, above **Interfaces**: the plans it was checked against, when, and each finding about the device. It shows when a diagram that draws its network was checked.
- **Webhooks:** a difference the check before did not find sends the `ipplan.differs` event, once for each new finding. A row planned but not seen sends nothing. See [Webhooks](webhooks.md#events).

A device NerdPoll holds links to its page. The first 500 findings of each check are kept, and the rest are counted.

**Check IP plans now**, in **IP and VLAN plans**, checks again from what NerdPoll holds now, without a sync. Use it after you fix a plan in NerdGram.

### What the plan findings mean

| Kind | Meaning |
| --- | --- |
| **An address in no planned subnet** (`no-subnet`) | No subnet of the plan holds the address, in any VRF. |
| **An address in another VRF than planned** (`vrf`) | A subnet holds the address, but in another VRF than the interface's. |
| **Another prefix length than planned** (`prefix-length`) | The interface's prefix length is not its subnet's (see the exceptions above). |
| **A gateway that differs from the plan** (`gateway`) | An SVI or IRB interface (`Vlan100`, `irb.100`, `BVI1`, `ve10`) holds another address than its subnet's gateway. Or no interface holds the gateway of a subnet that is in use. |
| **One address on two devices** (`duplicate`) | Two devices hold the same address in one VRF. |
| **A planned host somewhere else** (`host`) | A planned host's address is on another device or port than the plan says, or was seen with another MAC address. |
| **A VLAN the plan does not have** (`vlan-missing`) | A switch has a VLAN the plan does not list. Once per VLAN. |
| **A VLAN named otherwise than planned** (`vlan-name`) | A switch names a planned VLAN otherwise. |
| **Active in the plan, but not seen** (`unseen`) | A planned row NerdPoll did not see in use. Not a difference. |

Only rows whose status is `Active` can be `unseen`. `Planned`, `Reserved`, and `Deprecated` rows are never findings. A row is `unseen` when it is one of these:

- a subnet with no address in use;
- a VLAN no switch has, only when NerdPoll reads VLANs;
- a host NerdPoll did not see, only for a host on a device it polls, or with endpoint collection.

### Names for unknown hosts

A plan's **Hosts** table often names what NerdPoll finds and cannot poll, such as a printer on a switch port. Each check keeps those rows, and **Devices** › [**Unknown hosts**](features.md#unknown-hosts) offers the names, marked `from the IP plan` and its name:

- **Use this name** takes one. **Use every planned name** takes all that are listed, after a question that says how many. Both are for administrators. Nothing is named until then.
- **The name** is the row's **Hostname**, or its **Device** when that is empty. A **Role** such as Printer, Camera, or Access point sets the type.
- **Never offered:** a row that is `Planned`, `Reserved`, or `Deprecated`.
- **Another MAC address:** when the host was seen with another MAC address than the plan has, the row says so. **Use every planned name** leaves it out.
- **Two plans, two names:** both are shown, and **Use every planned name** takes neither. Choose one yourself.
- **When the plan changes,** the offer follows at the next check. A name you took stays, and the row says that the plan has another name now.

NerdPoll writes nothing to the plan, and never sends a planned name to an AI provider.

### If a plan check fails, or you turn it off

A plan NerdGram does not have, or a read that fails, says `Could not check IP plan <plan>:` and why. The send still counts as sent, and the last check that worked is kept.

Turn **Check what is in use against NerdGram's IP and VLAN plans** off on the connection to stop checking. NerdPoll then reads no plan, **IP and VLAN plans** says the check is off, and names from the plans are no longer offered. Those you took stay.

## The Checks page

**Checks**, in the menu, lists every way the network differs from NerdGram's cable maps and IP plans. Everyone signed in sees it. It shows once a NerdGram connection exists.

| Column | What it shows |
| --- | --- |
| **Device** | The device and its network. `In the plan` stands for a plan row that names no device NerdPoll has, such as a gateway no interface holds. |
| **Port or address** | The port, the address, or the VLAN. |
| **Planned** | What the cable map or the plan says. |
| **Found** | What NerdPoll found. |
| **Kind** | See [the cabling kinds](#what-the-findings-mean) and [the plan kinds](#what-the-plan-findings-mean). |
| **Plan** | The plan or cable map, each diagram that was checked against it, and when. |

- **The newest check is first.** A difference that several diagrams report is one row that names each of them.
- **Network**, **Site**, and **Kind** choose what to list. The address keeps them, so a link opens the same list.
- **Planned, but not seen** is under **Not a difference** in **Kind**, and is listed only when you choose it.
- **Export CSV** saves what the filters match.
- **Accept,** for an administrator, takes a known difference out of the list and its counts, with a reason. See [Accept a finding](crypto.md#accept-a-finding).
- **Plans and cable maps**, below, says when each one was last checked, how many differences it has, and why a check failed.
- **At most 500 findings** of each check are kept. When there are more, the page says how many are not listed.
- **On the Map,** the [Plans overlay](features.md#plans-on-the-map) shows the same differences.

A check that is turned off on its connection is not listed. A viewer sees no address of NerdGram. An administrator checks again with **Check cabling now** and **Check IP plans now**, on **Settings & outputs**, under **Diagrams** of the connection.

## NerdGram facts on a device page

Before you change or replace a device, you want to know where it sits and what depends on it. NerdGram knows the rack and unit, the power feeding it, the cables and circuits on it, and the documents that name it.

A device's page has an **In NerdGram** card when an enabled NerdGram connection draws the device's network, as its own diagram or in a combined one. This needs NerdGram 3.5.1 or later, and a token with the read scope or more.

### When NerdGram is asked

- Opening the page asks NerdGram nothing. **Look up in NerdGram** asks each connection that draws the network.
- NerdPoll keeps the answer for 5 minutes, so a second look by anyone asks nothing.
- **Refresh** asks again once 15 seconds have passed. Changing the connection starts afresh.

### What the lookup sends and reads

NerdPoll sends only the device's short name (`core1` for `core1.example.com`) and its management address, to `GET /api/v1/find`. Nothing is written to NerdGram. It then reads:

- each rack elevation that names the device, at most 3 (`GET /api/v1/racks/content`);
- NerdGram's impact report for its row (`GET /api/v1/impact`).

A field counts as the device when it holds the device's full or short name, without case and as a whole word: `core1` is not `core10`. So does a field that is its management address. For an IP and VLAN plan, the subnet that holds the address counts too.

### What the card shows

- **Where it is:** each rack elevation row that names the device or holds its address. It gives the rack, U and height, face, model, serial, status, and each power supply's PDU and outlet. Where the model or serial differs from what NerdPoll read, the card says `NerdPoll read …`.
- **What depends on it:** NerdGram's impact report for the row. It counts the devices that lose a connection, and the circuits, cables, addresses, and documents to check. The first 25 circuits and cables are listed, with **Open impact in NerdGram**.
- **Documents that name it:** where in each document, whether the name or the address was found, and a link to its editor. The first 40 documents are listed, with the first 5 places in each.

Documents are listed in this order: diagrams, cable maps, circuit inventories, change runbooks, rack elevations, and IP and VLAN plans.

**Several rows.** When more than one row matches, NerdPoll uses the one that has both the device's name and its address, if there is exactly one. Otherwise it does not guess: the card lists the rows, each with **Impact** in NerdGram, and reads no impact report.

**Links into NerdGram** are for administrators, because they show NerdGram's address. Anyone signed in sees the same facts without them.

When NerdGram cannot answer, the card says why:

- `This NerdGram cannot look up devices. Update it to 3.5.1 or later.`
- `NerdGram has no rack elevation <path>.` for one that went away between the two reads.
- NerdGram's own refusal.

## From one diagram to another

A diagram leads to the others NerdPoll sends with the same connection. NerdGram turns a device's `diagram` field into a click through to that diagram.

- In a network's own diagram, a device at the edge that NerdPoll holds in another network opens that network's diagram. An example is the router at the far end of a cloud VPN, in the AWS account's diagram.
- In a [combined diagram](#combined-diagrams), every device opens its own network's diagram.
- Only networks the connection sends are linked. A network whose name gives the same path as another's is not.
- Only a diagram that is there is linked: one that goes in the same sync, or one NerdGram already holds. A network you have never sent is linked from the sync after its first.

## Links back to NerdGram

What NerdPoll tells other apps links to the drawing. A reader goes from "link lost: core1 Gi0/1 to dist2 Gi0/48" to the diagram in one click.

### Which diagrams are linked

For a network, NerdPoll links its own diagram, then each [combined diagram](#combined-diagrams) it is in. They come from each enabled connection that sends the network, once NerdGram has taken the diagram.

Each link is `{connection, path, url}`: the connection's name, where NerdGram holds the diagram, and the address that opens it there. A connection turned off, or one that no longer sends the network, links nothing for it.

### Where the links appear

- **[Webhooks](webhooks.md#json):** each event about a device or a link (`device.*`, `link.lost`, `config.changed`, `config.rule_broken`, `host_key.changed`), and `scan.failed`, carries the network's diagrams in `nerdgram`. `sync.failed` carries the diagram that failed.
- **Slack and Teams:** Slack messages end with an **Open in NerdGram:** line. Teams cards get an **Open in NerdGram** button for each diagram. **Deliveries** on the endpoint lists them too.
- **[HTTP feeds](integrations.md#push-the-topology-after-each-scan) and the [topology export](api.md#topology-fields):** each network and device in the document lists the same diagrams in `nerdgram`. The format gains the field within schema version 1.

### Who sees the addresses

NerdPoll uses only the addresses of connections an administrator set up, and adds no destination. Webhooks and feeds, which an administrator sets up, carry them.

In `GET /api/networks/:id/topology` and `GET /api/topology`, `url` is `null` for anyone but an administrator, a viewer token included.

### New devices

A device found by a scan is drawn at the connection's next sync. With **Send a network's diagram after each completed scan** on, that is right after the scan. The link in its `device.new` event then opens the diagram that holds it moments later.

## NerdGram on another machine or in Docker

NerdGram checks the `Host` header of every API request, so it must allow the name NerdPoll uses.

### Same machine, both on Node.js

Use `http://127.0.0.1:8787` and tick **Allow plain HTTP for this connection**. The traffic never leaves the machine.

### Another machine

1. Set NerdGram's **Host** setting (or `HOST`) so it listens on an address NerdPoll can reach.
2. If NerdPoll uses a DNS name, add that name, without the port, to `NERDGRAM_ALLOWED_HOSTS` on the NerdGram server.
3. Use HTTPS, through a reverse proxy, when the traffic crosses a network you do not control.

### Both in Docker on one host

A container cannot reach the other's `127.0.0.1`. Put both on one Docker network, where each finds the other by its container name.

1. Make the network, once:

   ```bash
   docker network create nerdnet
   ```

2. Next to NerdGram's `compose.yaml`, make a `compose.override.yaml`. It joins the network, and allows the name NerdPoll uses:

   ```yaml
   services:
     nerdgram:
       networks: [default, nerdnet]
       environment:
         NERDGRAM_ALLOWED_HOSTS: nerdgram1337

   networks:
     nerdnet:
       external: true
   ```

3. Next to NerdPoll's `compose.yaml`, make one too. If you already have one, add the `networks` parts to it:

   ```yaml
   services:
     nerdpoll:
       networks: [default, nerdnet]

   networks:
     nerdnet:
       external: true
   ```

4. In each of the two folders, apply it:

   ```bash
   docker compose up -d
   ```

5. On NerdPoll's connection, enter:

   | Field | Value |
   | --- | --- |
   | **NerdGram address** | `http://nerdgram1337:8787` |
   | **Address for links** | `http://127.0.0.1:8787`, or the address your browser opens NerdGram at |
   | **Allow plain HTTP for this connection** | Ticked. The traffic stays on the Docker host. |

6. Choose **Test**.

`docker network connect nerdnet nerdgram1337` joins a running container without the files. It lasts only until Compose makes the container anew, as an update does.

### Links when the addresses differ

NerdPoll builds each **Open in NerdGram** link from the address it sends to. A browser cannot open that address when only NerdPoll knows it, as with a container name.

**Address for links** is then where the links open instead. It is used for every link: in the results, **Diagrams**, **Networks**, device pages, webhooks, feeds, and the topology export. NerdPoll sends no token and no data to it.

### NerdGram with a private CA

NerdPoll trusts the public certificate authorities. For a certificate your own CA signed, give NerdPoll that CA's certificate. Verification stays on.

1. On **Settings & outputs** › **HTTPS**, choose **Add CA certificate**.
2. Choose the CA's certificate file, then **Trust it**. For a NerdGram that signed its certificate itself, choose that certificate.
3. Choose **Test** on the NerdGram connection. No restart is needed.

NerdPoll need not use HTTPS itself for this. See [The CA certificates NerdPoll trusts](https.md#the-ca-certificates-nerdpoll-trusts).

You can also name the file in the environment, for a server that is set up by a script. On Node.js:

```bash
NODE_EXTRA_CA_CERTS=/etc/ssl/certs/example-ca.pem npm start
```

As a systemd service, add `Environment=NODE_EXTRA_CA_CERTS=/etc/ssl/certs/example-ca.pem` to the unit.

In Docker, mount the file and name it in `compose.override.yaml`:

```yaml
services:
  nerdpoll:
    environment:
      NODE_EXTRA_CA_CERTS: /etc/nerdpoll/ca.pem
    volumes:
      - ./ca.pem:/etc/nerdpoll/ca.pem:ro
```

The file must be readable by every user, because the container runs as uid 1001. NerdPoll reads it at its start.

## When a sync fails

The connection's status and the **Test** result say what went wrong. To hear about a failed sync without opening NerdPoll, add a [webhook](webhooks.md) with the event `sync.failed`.

A failed sync never fails the scan. The scan's devices are kept, and the next sync sends them.

### Connection and token

| Message | Fix |
| --- | --- |
| `Could not reach NerdGram at ...` | The end of the message says why. See [Why NerdGram cannot be reached](#why-nerdgram-cannot-be-reached). |
| `NerdGram answered 401 ... Check the API token.` | The token is wrong or was revoked. Create a new one and edit the connection. |
| `NerdGram answered 403 ... The token needs the read-write scope.` | Create a read-write token. |
| `NerdGram answered 403 ... Add this address to NERDGRAM_ALLOWED_HOSTS on the NerdGram server.` | NerdGram does not accept the host name NerdPoll used. See [Another machine](#another-machine). |
| `NerdGram answered 404 ...` | The address ends in `/api`, points at another app, or NerdGram is older than the automation API (`/api/v1`). Use the address you open NerdGram at, and update NerdGram if it is old. |
| `NerdGram did not return a token scope.` | Another app answers at this address, or a proxy in front of NerdGram changed the answer. Check the address. |
| `The answer did not name the diagram, so another app may answer at this address.` | Nothing was sent. Check the address. |
| `This NerdGram connection is turned off.` | Turn on **Enabled** on the connection. |
| `This connection has no API token.` | Edit the connection and enter a token. |
| `baseUrl: Use an https:// address, or turn on Allow plain HTTP for this connection.` | Use NerdGram's `https://` address. For a NerdGram on this machine or a network you control, you can tick **Allow plain HTTP for this connection** instead. |
| `A stored secret cannot be decrypted with the current secret key.` | The encryption key changed. Enter the token again. See [Data and backups](data-and-backups.md#the-encryption-key). |

### Why NerdGram cannot be reached

| The message ends with | Fix |
| --- | --- |
| `nothing listens there` | NerdGram is not running, or the port is wrong. In a container, `127.0.0.1` is the container itself: see [Both in Docker on one host](#both-in-docker-on-one-host). |
| `the name does not resolve` | The name is misspelled, or this machine's DNS does not know it. Two containers find each other by name only on a Docker network they share. |
| `there is no route to it` | The address is on a network this machine cannot reach. |
| `the request timed out`, `nothing answered` | A firewall drops the traffic, or NerdGram is overloaded. NerdPoll waits 20 seconds. |
| `the connection was closed` | Something between the two ended it, often a proxy. |
| `it redirects to another address` | Use the address it redirects to, usually `https://` instead of `http://`. NerdPoll never follows a redirect with the token. |
| `it does not speak HTTPS on that port` | The port serves plain HTTP. Use NerdGram's HTTPS port, or an `http://` address. |
| `its certificate is not trusted (...)` | A private CA signed it, the server signed it itself, or its server leaves out the intermediate certificate. See [NerdGram with a private CA](#nerdgram-with-a-private-ca). |
| `its certificate has expired` | Renew NerdGram's certificate. |
| `its certificate is for another name` | Use the name in the certificate as the address. |
| `web clients never use that port` | Node.js refuses a few ports, such as 25 and 6000, as browsers do. Give NerdGram another port. |
| `the connection failed (...)` | The code in brackets is Node.js's own. NerdGram's own log may say more. |

### Networks and diagrams

| Message | Fix |
| --- | --- |
| `NerdGram answered 409 ...` | A diagram that was not generated from data already exists at that path in NerdGram. Rename or move it in NerdGram, or choose another **Folder in NerdGram**. |
| `The network ... has the same diagram, ... Rename one of them.` | Two networks' names give one diagram path. Rename one network. See [Where diagrams go](#where-diagrams-go). |
| `The network ... has the same diagram, so the combined diagram was not sent.` | A network has the combined diagram's name. Rename one of them. See [Combined diagrams](#combined-diagrams). |
| `This connection does not send ...` | The connection sends only the networks it was given. Edit it and tick the network, or choose another under **Sync sends**. |
| `Could not set NerdPoll tags: This NerdGram cannot tag devices.` | The diagram was sent. NerdGram is older than 3.5.0. Update it, or untick **Tag diagrams with NerdPoll facts**. |

### Cabling and IP plan checks

The send itself worked when you see one of these:

| Message | Fix |
| --- | --- |
| `Could not check cabling against <map>: NerdGram has no cable map <map>.` | The map's path is wrong, or it was moved. Fix **Cable maps** on the connection, or the link in the diagram. |
| `Could not check cabling against <map>: This NerdGram cannot check cable maps against neighbors.` | NerdGram is older than 3.5.3. Update NerdGram, or turn off **Check cabling against NerdGram's cable maps**. |
| `Could not check cabling: No device in this diagram has a CDP or LLDP neighbor with both ports named.` | There is nothing to compare. Check that CDP or LLDP is on, and that a scan reads it. |
| `Could not check IP plan <plan>: NerdGram has no IP and VLAN plan <plan>.` | The plan's path is wrong, or it was moved. Fix **IP plans** on the connection, or the link in the diagram. |
| `Could not check IP plan <plan>: This NerdGram cannot read IP and VLAN plans.` | NerdGram is older than 3.2.10. Update NerdGram, or turn off **Check what is in use against NerdGram's IP and VLAN plans**. |

## See also

- [Getting started](getting-started.md#7-send-it-to-nerdgram)
- [Features](features.md#settings-and-outputs)
- [Troubleshooting](troubleshooting.md#nerdgram)
- [NerdGram1337](https://github.com/NetworkNerd1337/NerdGram1337)
