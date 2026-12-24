# Sending diagrams to NerdGram

How NerdPoll turns each discovered network into a network diagram in NerdGram1337, and keeps it current.

[Back to the documentation index](README.md)

NerdPoll sends to [NerdGram1337](https://github.com/NetworkNerd1337/NerdGram1337) through NerdGram's automation API. This needs NerdGram 3.2 or later. NerdGram is the first consumer of NerdPoll's inventory; other NetworkNerd1337 apps can be added the same way.

## Contents

- [1. Create a token in NerdGram](#1-create-a-token-in-nerdgram)
- [2. Add the connection in NerdPoll](#2-add-the-connection-in-nerdpoll)
- [3. Test and send](#3-test-and-send)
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
- [NerdGram facts on a device page](#nerdgram-facts-on-a-device-page)
- [From one diagram to another](#from-one-diagram-to-another)
- [Links back to NerdGram](#links-back-to-nerdgram)
- [NerdGram on another machine or in Docker](#nerdgram-on-another-machine-or-in-docker)
- [When a sync fails](#when-a-sync-fails)

## 1. Create a token in NerdGram

The token needs the **read-write** scope.

- NerdGram on Node.js: **Settings**, **Automation tokens**. The token is shown once.
- NerdGram in Docker: on the Docker host, run

```bash
docker exec nerdgram1337 nerdgram token create --name nerdpoll --scope read-write
```

Name it after NerdPoll, so NerdGram's own logs show which tool wrote each diagram.

## 2. Add the connection in NerdPoll

As an administrator, open **Settings & outputs**, then **Add NerdGram**.

![The NerdGram connection form: name, address, API token, folder, diagram view, and the switches.](images/nerdgram-form.png)

| Field | What to enter |
| --- | --- |
| **Name** | A unique label, such as `NerdGram`. |
| **NerdGram address** | The address you open NerdGram at, without `/api`, such as `https://nerdgram.example.com`, or `http://127.0.0.1:8787` for a NerdGram on the same machine. Only `http://` and `https://` are accepted, and the address must not contain a user name or password. A `?query` or `#fragment` is dropped, as is a trailing `/`. An `http://` address needs **Allow plain HTTP for this connection**. |
| **API token** | The token from step 1. It is encrypted at once and never shown again. To replace it, edit the connection and enter a new one. On edit, the field says `A token is stored. Leave empty to keep it.` |
| **Folder in NerdGram** | Where diagrams go. Default `NerdPoll`. Letters, digits, spaces, and `_ . - /` only, and no `..` folder. See [Where diagrams go](#where-diagrams-go). |
| **Diagram view** | **Layer 2 (links)**, **Layer 3 (subnets)**, or **Layered (both)**. See [Diagram views](#diagram-views). |
| **Group devices by** | **No grouping** (the default), or what NerdGram groups the view by: Layer 2 by **Site**, **Role**, or **Platform**; Layer 3 by **VRF**, **Site**, or **Role**. The layered view groups nothing. See [Layout](#layout). |
| **Direction** | **Left to right** (the default) or **Top to bottom**. |
| **Draw links that are down** | Off by default: NerdGram leaves out a link whose interface is down. On: it draws it. |
| **Tag diagrams with NerdPoll facts** | On to start, with every fact ticked. After each sync, NerdPoll sets `nerdpoll:` tags on each device it drew. Untick a fact to stop setting it, or untick the box to set none; the next sync takes NerdPoll's tags off. See [NerdPoll facts as tags](#nerdpoll-facts-as-tags). |
| **Check cabling against NerdGram's cable maps** | On to start. After each sync, NerdGram compares the cable maps each diagram links with the CDP and LLDP neighbors NerdPoll found. **Cable maps** names maps, one NerdGram path per line (up to 20, each ending in `.cablemap.json`), for a diagram that links none. See [Cabling checked against neighbors](#cabling-checked-against-neighbors). |
| **Check what is in use against NerdGram's IP and VLAN plans** | On to start. After each sync, NerdPoll reads the IP and VLAN plans each diagram links and compares them with the addresses, VRFs, VLANs, and hosts it found. **IP plans** names plans, one NerdGram path per line (up to 20, each ending in `.ipplan.json`), for a diagram that links none. Nothing is written to NerdGram. See [IP and VLAN plans checked against what is in use](#ip-and-vlan-plans-checked-against-what-is-in-use). |
| **Baselines to keep** | `30` to start, `0` to `100`. After a send that changes a diagram, NerdPoll names that version a baseline in NerdGram's history and keeps this many of its own per diagram; `0` names none. See [Baselines in NerdGram's history](#baselines-in-nerdgrams-history). |
| **Networks to send** | **Every network, including ones added later** (the default), or **Only the networks I choose**, with at least one ticked. See [Which networks a connection sends](#which-networks-a-connection-sends). |
| **Allow plain HTTP for this connection** | Off by default, and needed for an `http://` address. Over plain HTTP the read-write token and the whole network cross the network unencrypted, so tick it only for a NerdGram on this machine or a network you control. The row shows **Plain HTTP**. Connections saved with an `http://` address before this option existed have it on, so they keep working. |
| **Enabled** | Off keeps the connection without sending anything, by hand or after scans. |
| **Send a network's diagram after each completed scan** | On: every completed scan sends that network. Off: send with **Sync now** only. |
| **Also send a combined diagram of several networks** | Off by default. On: give the diagram a name and choose two or more networks. See [Combined diagrams](#combined-diagrams). |

You can add more than one connection, for example a production NerdGram and a test one. Each is sent to on its own.

## 3. Test and send

![The Settings page: a NerdGram connection with Test, Sync now, Edit, and Delete, and below it the HTTP feeds card.](images/settings.png)

- **Test** calls NerdGram's `whoami` with the token and reports the token's name and scope, for example `Connected as token "nerdpoll" with read-write scope.` A read-only token is reported as such and cannot send.
- **Sync now** sends every network the connection sends, or the one network chosen in **Sync sends**; a network the connection does not send is refused with `networkId: This connection does not send Lab. Edit it to add the network.` Each network's result is listed with its path in NerdGram: `Sent 9 devices.`, `Skipped: no devices discovered yet.`, or the error. A network set to leave [stale devices](discovery.md#stale-devices) out sends the rest and says `Sent 8 devices. Left out 1 stale.`, or `Skipped: every device is stale.` A connection's [combined diagram](#combined-diagrams) is sent after the networks, as the last line.
- The connection shows when it last sent and whether that was `ok`, `partial` (some networks failed), or `failed`. The dashboard shows the same.
- **Delete** deletes the connection after you confirm. Diagrams already in NerdGram stay.

With **Send a network's diagram after each completed scan** on, a scan that finishes as `completed` sends its network to every enabled connection that sends it. A failed or cancelled scan sends nothing. A failed send is logged and shown on the connection. It never fails the scan.

## Diagram views

| View | What NerdGram draws |
| --- | --- |
| **Layer 2 (links)** | Devices and the links between them, with interface names on each end: CDP and LLDP links solid, and inferred OSPF, BGP, and shared-subnet links dashed. |
| **Layer 3 (subnets)** | Devices joined by their IPv4 and IPv6 subnets. Two interfaces in one `/30` or `/31` are a link. A larger subnet shared by several devices is drawn as a segment. |
| **Layered (both)** | One diagram with the Layer 2 links and the Layer 3 edges, tagged so you can switch layers in NerdGram. |

NerdGram does the drawing. NerdPoll chooses the view and the [layout](#layout). See NerdGram's own documentation for how each view looks and how layers work.

## Layout

Each diagram is sent with the connection's layout, which NerdGram applies when it draws:

- **Group devices by** puts a box around the devices that share a value. Layer 2 groups by **Site**, **Role**, or **Platform**; Layer 3 by **VRF** (each device in the group of its VRFs), **Site**, or **Role**. The layered view tags site, VRF, and VLAN on each element instead, so it groups nothing: NerdGram refuses a grouping there, and so does NerdPoll (`groupBy: The layered view tags site, VRF, and VLAN instead of grouping. Choose no grouping, or another view.`). Changing the view on the form drops a grouping the new view does not take.
- **Direction**: left to right, as NerdGram draws network diagrams by default, or top to bottom, which suits a tall core-distribution-access tree.
- **Draw links that are down**: NerdGram leaves out links whose interfaces are administratively or operationally down, so a link that went down simply disappears. Turn this on to keep it in the picture.

The row of a connection sums its layout up, such as `Layer 3 (subnets) · grouped by VRF · top to bottom · down links drawn`. The [combined diagram](#combined-diagrams) uses the same layout.

## Which networks a connection sends

A connection sends every network, including ones added later, unless you choose **Only the networks I choose** and tick the ones it should send. Use it to keep a lab or a test range out of a production NerdGram, or to give each team's NerdGram only its own networks.

- **Sync now**, the **Sync sends** picker, and syncs after scans all follow it. A scan of a network the connection does not send sends it nothing, and leaves its last sync as it was.
- The row says `Every network` or `Only HQ, Branch`.
- A network you delete drops out of the list. With none left, **Sync now** says `This connection has no network to send. Edit it and choose one.`
- The [combined diagram](#combined-diagrams) chooses its own networks: it is sent, after a scan of any of them, even when the connection does not send that network's own diagram.

## What is sent

For one network, NerdPoll sends NerdGram's network JSON (`format: "network"`), built from the inventory:

- **Devices**: each polled device's short host name, platform, model, role, site, and management address. A CDP or LLDP neighbor, OSPF neighbor, or BGP peer that was not polled is added too, with what was reported about it (a BGP peer as `BGP peer, AS <number>`; an OSPFv3 neighbor known only by router ID is named by that router ID, as `OSPFv3 neighbor, router ID <id>`), so the diagram shows the edge of what was scanned. A resource read from a cloud account is sent by its name in full (`prod-vpc`, not shortened), with its management address only when it has one; the far end of a VPN tunnel or a Direct Connect interface is added the same way as an unpolled neighbor. See [Reading cloud accounts](cloud.md).
- **Interfaces**: the ones with an address or a link, with name, description, speed, admin and operational status, IPv4 and IPv6 addresses (loopback and link-local addresses are left out), the VRF (for a cloud subnet, its VPC), and, on a switch port, its VLANs: `switchportMode` (`access` or `trunk`), `accessVlan`, `trunkVlans` (left out when the trunk carries every VLAN), and `nativeVlan`. Other ports are left out to keep the diagram readable.
- **VLANs**: one `vlans` list for the network, each ID once with its name. NerdGram writes the VLANs a Layer 2 link carries on its label from the ports' fields, for example `access 10 USERS` or `10,20 native 99`; NerdPoll does not put VLANs in its own labels. See [VLANs](discovery.md#vlans).
- **Links**: one per pair of interfaces. The two sides of a link that both devices report are sent once. Cloud links (a subnet to its gateway, a VPC to its transit gateway, a VPN tunnel to the customer gateway, a VNet peering) come first, then CDP and LLDP links; OSPF and BGP adjacencies and point-to-point subnets that two polled devices share add links between devices not already joined, with `inferred: true` and a label such as `OSPF`, `OSPFv3`, `BGP AS 64500`, or `subnet 198.51.100.72/30`. Two routers that are OSPFv3 neighbors over link-local addresses are paired by router ID; see [IPv6 routing peers](discovery.md#ipv6-routing-peers). NerdGram draws inferred links dashed. A port-channel is sent as one link between the two port-channel interfaces, labeled `LAG, 2 members` (with its member count), not one per member port. A subnet link within one VRF names it, as in `subnet 203.0.113.200/30, VRF GUEST`, and two interfaces in different VRFs are never linked; a routing neighbor NerdPoll did not poll is one device per VRF. See [Links](discovery.md#links) and [VRFs](discovery.md#vrfs). Interface names are sent as the device spells them; NerdGram shortens them for display (`Ethernet49/1` shows as `Eth49/1`).

Where a cloud network meets a polled router, each diagram shows the other side at its edge: see [Hybrid links](#hybrid-links).

NerdGram stores the JSON beside the diagram and regenerates the diagram's generated block. Each later sync replaces that block, so edits you make outside the generated block in NerdGram are kept.

Nothing else is sent: no credentials, no SNMP or SSH output, no scan logs, no users. NerdPoll contacts only the NerdGram addresses an administrator configured, does not follow redirects, and gives up after 20 seconds.

## Hybrid links

A cloud network and the network of the routers it connects to stay two diagrams. Where NerdPoll joins them (see [Hybrid links](cloud.md#hybrid-links)):

- The cloud network's diagram shows the router at its edge, as an extra device named as in its own diagram (`wan-rtr1`), with its platform, role, and management address. The VPN tunnels end on the interface that has the customer gateway's address, and a BGP session inside a tunnel ends on the tunnel interface, as `BGP AS 65010`, dashed.
- The router's network's diagram shows the cloud gateway at its edge (`core-tgw`, platform `AWS Transit Gateway`), with the tunnels and the BGP session from the router's side.

A scan sends only its own network's diagram, so the other side's diagram shows a new join at its own next sync. To see both sides as one picture, use a [combined diagram](#combined-diagrams).

## Combined diagrams

A connection can also send one diagram of several networks you choose, such as your WAN and an AWS account. Turn on **Also send a combined diagram of several networks**, name it, and choose two or more networks. Each network's own diagram is still sent; the combined one is one more diagram, `Folder/Name.mmd`.

- Each device of the chosen networks is drawn once, with what its own diagram shows of it.
- Where two chosen networks meet, the link is drawn between the two real devices: wan-rtr1's VPN tunnels end on core-tgw's tunnel interfaces, and the BGP session inside a tunnel joins the two, instead of each side's diagram showing the other at its edge. A routing neighbor that one network's diagram shows at its edge by address, such as a BGP peer inside a tunnel, is drawn as the device of another chosen network that has that address. A join to a network you did not choose stays an edge device, as in the network's own diagram. See [Hybrid links](cloud.md#hybrid-links).
- **Sync now** sends it after the networks. A sync of one network sends it too when that network is in it. With **Send a network's diagram after each completed scan** on, a completed scan of any of its networks sends it.
- A stale device is left out only when its own network leaves stale devices out. Its result says `Sent 31 devices from 2 networks. Left out 1 stale.`
- Its name must give a different diagram from every network's: with the folder `NerdPoll`, a combined diagram named `WAN` would overwrite the `WAN` network's diagram, so saving it is refused with `combined: The network WAN has the same diagram, NerdPoll/WAN.mmd. Give the combined diagram another name.` A network added later with that name makes the sync fail for the combined diagram only, with `The network WAN has the same diagram, so the combined diagram was not sent. Give it another name.`
- A network you delete drops out of it. With none left, a sync says `Skipped: none of its networks exist any more.`
- One combined diagram per connection. For two, add a second connection to the same NerdGram with another folder.

## Where diagrams go

Each network becomes `Folder/Network name.mmd`. With the default folder, the network `HQ campus` becomes `NerdPoll/HQ campus.mmd`.

- Characters other than letters, digits, spaces, `_`, `.`, and `-` in the folder or the network name become `-`. A folder can have subfolders: `Sites/East`.
- Two networks whose names give one path, such as `HQ/East` and `HQ-East` (both `NerdPoll/HQ-East.mmd`), would overwrite each other's diagram. NerdPoll sends the first by name and fails the other with `The network HQ-East has the same diagram, NerdPoll/HQ-East.mmd. Rename one of them.`
- Renaming a network in NerdPoll, a combined diagram, or the connection's **Folder in NerdGram** moves the diagram in NerdGram at the next sync, before it is sent, with NerdGram's own rename: the notes you keep outside the generated block, its history, its data file, and the links other diagrams have to it come along. The result says `Renamed NerdPoll/HQ.mmd to NerdPoll/HQ campus.mmd in NerdGram. Sent 7 devices.`
  - The old diagram deleted in NerdGram: the new one is sent, and the result says `NerdPoll/HQ.mmd was no longer in NerdGram.`
  - The new path already taken in NerdGram: the old diagram is left as it is, and the result says so. The diagram is sent to the new path.
  - The diagram open for editing in NerdGram: nothing is renamed or sent, and the network fails with `Could not rename … NerdGram answered 423: …`. The next sync tries again.
- A [combined diagram](#combined-diagrams) goes to `Folder/Name.mmd` the same way, under the name you gave it.
- Two NerdPoll installs that send to one NerdGram should use different folders.

## What NerdPoll has sent

NerdPoll remembers each diagram a connection sends: where it is in NerdGram, when it was last sent, its device count, and how the last send went.

- **Sync now** lists each result with **Open in NerdGram**, which opens the diagram in NerdGram's editor in a new tab (`<address>/edit/<path>`).
- **Diagrams** on a connection lists every diagram it has sent, or tried to: path, network (or **Combined**), when it was last sent, how many devices, and the last result. Networks the connection sends that have never been sent are named below the list.
- **Download JSON** on each saves exactly the network JSON a sync would send now (`HQ-campus.network.json`). Nothing is sent. Use it when a diagram looks wrong, to see what NerdGram was given, or to load it into NerdGram by hand.
- **Networks** shows a **NerdGram** column to administrators: for each connection that sends the network, `Sent 5 min ago` with a link to the diagram, `Failed` (the reason on hover), `Nothing to send yet`, or `Not sent yet`. With more than one connection, each connection's name stands above its line.
- Deleting a network deletes its record; its diagram stays in NerdGram. Deleting a connection deletes all of its records.
- **Diagrams** also has a **Checks** column, with what [NerdGram's checks](#nerdgrams-checks-and-pictures) found after the last send, and **Show**, which draws the diagram as NerdGram does.
- **Diagrams** also has a **Baseline** column: the last [baseline](#baselines-in-nerdgrams-history) NerdPoll named for each diagram, and when.

## Baselines in NerdGram's history

NerdGram keeps the earlier versions of each diagram in its history, and a version given a name is a **baseline**, which NerdGram keeps until the name is taken off. After a send that changed a diagram, NerdPoll names that version a baseline, so the network as each scan found it stays in NerdGram, and NerdGram can compare any two.

- The name says where it came from: `NerdPoll scan 42 · 2026-05-04 09:30:12 UTC` after a scan, `NerdPoll sync · 2026-05-04 09:31:40 UTC` after **Sync now**. Its note says how many devices were sent.
- A send that left NerdGram's diagram as it was names nothing, and its result says `Unchanged in NerdGram.`
- **Baselines to keep** on the connection (30 to start, up to 100) is how many of its own baselines NerdPoll keeps per diagram. When a new one goes past it, NerdPoll takes the name off its oldest; NerdGram keeps that version as an ordinary revision until its own history limit drops it. **0** names none.
- NerdPoll only ever touches the baselines it named. Name your own in NerdGram (`Before the core swap`); NerdPoll leaves them, and NerdGram compares them with NerdPoll's like any other.
- NerdGram allows 100 baselines per diagram, yours and NerdPoll's together. At that limit the send still succeeds, and its result says that no baseline was named: remove some in NerdGram, or lower **Baselines to keep**.
- A scan's page shows administrators **In NerdGram**: for each diagram the sync after the scan changed, the scan's baseline, the one before it, and NerdGram's comparison of the two: nodes and links added, removed, and changed, with NerdGram's summary lines (`1 node added: access1`), and **Open in NerdGram**. NerdGram does the comparison, so it shows what NerdGram drew, layout included. A scan whose sync changed nothing in NerdGram has no such card.
- In NerdGram, **History** on the diagram lists the baselines, and its compare view shows the same comparison drawn on the diagram.

## NerdPoll facts as tags

NerdGram keeps tags on each node and link of a diagram, as `%% nerdgram:tag <node> <tag> …` lines in its text. After each sync, NerdPoll sets tags on each device it drew from what it knows of that device, so the facts travel with the diagram:

| Fact | Tag | When |
| --- | --- | --- |
| Role | `nerdpoll:role=switch` | The device has a role, found by discovery or set by hand. |
| Vendor | `nerdpoll:vendor=Juniper%20Networks` | Discovery named the vendor. |
| Stale devices | `nerdpoll:stale` | The device is [stale](discovery.md#stale-devices): recent scans did not find it. A network that leaves stale devices out of diagrams draws none, so none is tagged. |
| Worst crypto finding | `nerdpoll:crypto=high` | The [crypto inventory](crypto.md) holds something of the device: the worst severity of its findings (`critical`, `high`, `medium`, `low`), or `ok` with none. A certificate's finding counts for each device that sends it. |
| Post-quantum key exchange | `nerdpoll:pq-ready` | Every endpoint of the device whose key exchange NerdPoll read (TLS, SSH, or IKEv2) offers a post-quantum one. Set with the crypto fact. |
| Changed in the last scan | `nerdpoll:changed` | Its network's last scan recorded a [change](features.md#changes) on the device or one of its links. The next scan that changes nothing on it takes the tag off. |

- A value with a space or `%` in it is written as NerdGram writes one, with `%20` and `%25`, because a tag cannot hold a space.
- NerdPoll changes only tags that start with `nerdpoll:`. Tags you or NerdGram set on the same device stay as they are, and so does every other line of the diagram.
- When a fact stops being true, NerdPoll takes its tag off at the next sync, including from a device the diagram no longer draws. Unticking a fact, or **Tag diagrams with NerdPoll facts**, takes those tags off at the next sync too, and the result says `Took <n> NerdPoll tags off.`
- The result of each send says how many devices it tagged: `Sent 12 devices. Tagged 12 devices with NerdPoll facts.` A device is tagged only when NerdPoll can tell which node it is: two device names that give NerdGram the same node id (`core-1` and `Core 1`) are left untagged.
- NerdPoll reads the diagram's tags, then changes them in one request with the version it read. If someone saves the diagram in between, NerdGram refuses the change and NerdPoll reads it again, once. If NerdGram still refuses, or someone has the diagram open (`423`), the send still counts as sent and its result says `Could not set NerdPoll tags:` and why; the next sync tries again.
- The tags alone never make a diagram changed: a sync whose only change in NerdGram is to NerdPoll's tags names no [baseline](#baselines-in-nerdgrams-history) and says `Unchanged in NerdGram.`
- With the **Layer 2** and **Layer 3** views, NerdPoll's tag lines sit after the diagram's generated block, so NerdGram keeps them when the diagram is sent again. The **Layered** view writes a tag line for every node inside the block, so NerdPoll's tags join those lines; each send writes the block anew and NerdPoll sets them again straight after.

In NerdGram, the tags show in the diagram's code as `%% nerdgram:tag` lines, and in the **inspector** when the diagram has layers on (the Layered view turns them on): click a device to see its tags as chips. Scripts and agents read them with NerdGram's `GET /api/v1/diagrams/tags`, the `nerdgram tags` command, or the `nerdgram_tags` MCP tool, for example to list every device tagged `nerdpoll:stale` in a diagram.

## NerdGram's checks and pictures

A sync can work while the diagram it wrote still has problems: a click link to a diagram that is gone, a node someone emptied in NerdGram, or text Mermaid cannot read. After each sync, NerdPoll asks NerdGram to check the diagram (`GET /api/v1/lint`), with the same checks as **Diagram checks** in NerdGram's editor, and keeps what they found.

- The result of the send says what was found: `Sent 12 devices. NerdGram's checks found 1 error and 2 warnings.` A clean diagram adds nothing.
- **Diagrams** has a **Checks** column: `No problems`, `Not checked yet` before the first send that ran them, or a pill for the errors and one for the warnings, then the first five messages, errors first, each with its line in the diagram. **Open in NerdGram** shows the rest, with NerdGram's own fixes.
- If NerdGram's checks fail, the send still counts as sent, its result says `Could not run NerdGram's checks:` and why, and **Diagrams** keeps what the last checks found.
- No webhook is sent for what the checks find: it is shown, not alerted.

**Show** on a diagram in **Diagrams** draws it as NerdGram does (`GET /api/v1/render`), with the connection's token, so you can see it without leaving NerdPoll. **Download SVG** and **Download PNG** save the picture under the diagram's name.

- NerdGram draws at most 30 pictures a minute for a token. NerdPoll keeps each picture for 10 minutes, until a sync changes the diagram, so showing it again costs nothing. An edit made in NerdGram since then may not show for up to 10 minutes; **Open in NerdGram** always shows it as it is. When NerdGram is busy, **Show** says `NerdGram is busy; try again in <n> seconds.`
- The picture comes from NerdGram, so NerdPoll does not trust it. It is shown only as an image, never put into the page, so a script in an SVG cannot run, and the API serves it with a sandboxing `Content-Security-Policy` and `X-Content-Type-Options: nosniff`. NerdPoll refuses anything NerdGram sends that is not the picture asked for.
- The picture sits on white in both themes, since it brings its own colors.

## Cabling checked against neighbors

A NerdGram cable map records which port is cabled to which. The neighbors NerdPoll discovers say what each port actually sees. After each sync, NerdPoll sends NerdGram the neighbors of the devices it drew (`POST /api/v1/cablemaps/check-neighbors`), and NerdGram compares them with the cable map. NerdGram follows patch panels in the map to the device at the far end. This needs a NerdGram release after 3.5.2, and a token with the read scope or more.

- **Which maps.** The cable maps the diagram links in NerdGram (**Link a document** in its editor). For a diagram that links none, the maps named in the connection's **Cable maps** are used. With neither, nothing is checked.
- **What is sent.** Only `show cdp neighbors detail` and `show lldp neighbors detail` text, written from the neighbors NerdPoll holds: each device's name and port, and each neighbor's name, port, address, and platform. NerdGram neither saves nor logs it. CDP is sent first. An LLDP neighbor on a port CDP already reports is left out, so a port is never counted twice. A neighbor without a local port, a name, or a port of its own cannot be compared, and is left out and counted (`Left out 2 neighbors without a port or a name.`). Large networks are sent in parts of at most 4 MiB and 40,000 neighbors each.
- **The result of the send** says what NerdGram found: `Cabling against Sites/HQ.cablemap.json: 12 matched, 2 differences, 1 recorded cable not seen.` A map NerdGram does not have, or a check that fails, says `Could not check cabling against <map>:` and why. The send still counts as sent, and the last check that worked is kept.
- **Diagrams** has a **Cabling** column with a pill for the differences and one for the cables not seen (`All 12 matched` when there are none). Below the table, **Cabling** lists each diagram's last check against each map: how many neighbors were compared, matched, differed, and were not seen; when it was checked; NerdGram's notes; and each finding by kind, with the device and port, the neighbor seen, the cable's ID in the map, and what NerdGram says. A device NerdPoll holds links to its page. NerdGram keeps the first 500 findings of each check; the rest are counted.
- **Check cabling now**, in **Cabling**, checks again from the neighbors stored now, without a sync. Use it after you fix a map in NerdGram.
- **A device's page** has a **Cabling** column on **Interfaces** when a diagram that draws its network was checked: `Other device`, `Other port`, `Not in map`, or `Not seen` on each port with a finding, with NerdGram's message on hover, and a line above the table with the maps, when, and the counts.
- **Webhooks.** A port whose neighbor differs from the map, when the check before did not find that, sends the `cabling.differs` event, once for each new finding. See [Webhooks](webhooks.md#events).

| Kind | Meaning |
| --- | --- |
| **Another device than the map records** (`different`) | The port sees a device the map does not cable it to. |
| **The right device, another port** (`port`) | The port sees the device the map records, on another of its ports. |
| **No cable recorded** (`missing`) | Neither port has a cable in use in the map. |
| **A cable recorded without its port** (`no-port`), **A cable that leads nowhere** (`incomplete`) | The map's record of the cable is not complete. |
| **A neighbor without a name** (`unnamed`) | The device reported a neighbor NerdGram could not name. Not a difference. |
| **Recorded, but no neighbor seen** (`unseen`) | The map cables a port of a device NerdPoll reported, but the device sees nothing there. Not a difference: the far end may not speak CDP or LLDP. |

Turn **Check cabling against NerdGram's cable maps** off on the connection to stop checking. NerdPoll then sends no neighbor text, and **Check cabling now** says it is off.

## IP and VLAN plans checked against what is in use

A NerdGram IP and VLAN plan says which subnets, gateways, VLANs, and host addresses are meant to exist. NerdPoll knows what is in use: the addresses and VRFs on each interface, each switch's VLANs, and, with [endpoint collection](discovery.md#endpoints), the hosts seen on access ports. After each sync, NerdPoll reads each plan (`GET /api/v1/ipplans/content`) and compares the two itself. It writes nothing to NerdGram. This needs NerdGram 3.2.10 or later, and a token with the read scope or more.

- **Which plans.** The IP and VLAN plans the diagram links in NerdGram (**Link a document** in its editor). For a diagram that links none, the plans named in the connection's **IP plans** are used. With neither, nothing is checked.
- **How it compares.** As NerdGram's own configuration check does. An address belongs to the longest planned subnet that holds it, in its own VRF; a VRF named `default` or `global` is the global table. Link-local, loopback, and unspecified addresses are never compared. A `/32` or `/128`, and an address inside a subnet whose purpose is `Loopbacks`, `Point-to-point`, or `Transit`, may be longer than its subnet: such pools are carved into smaller prefixes. VLAN 1 and 1002 to 1005 need not be planned. VLAN names compare without case, and a blank name on either side is no difference.
- **The result of the send** says what NerdPoll found, for each plan: `IP plan Plans/HQ.ipplan.json: 120 addresses and 14 VLANs compared, 3 differences, 2 planned but not seen.` A plan NerdGram does not have, or a read that fails, says `Could not check IP plan <plan>:` and why. The send still counts as sent, and the last check that worked is kept.
- **Diagrams** has an **IP plans** column with a pill for the differences and one for the rows not seen (`All 120 as planned` when there are none). Below the table, **IP and VLAN plans** lists each diagram's last check against each plan: the plan's name and path, how many addresses and VLANs were compared, how many were as planned, differed, or were not seen, when it was checked, and each finding by kind, with the device and interface, the address or VLAN, the plan's table and row id, and what differs. A device NerdPoll holds links to its page. An administrator also gets **Open the plan in NerdGram**. The first 500 findings of each check are kept; the rest are counted.
- **Check IP plans now**, in **IP and VLAN plans**, checks again from what NerdPoll holds now, without a sync. Use it after you fix a plan in NerdGram.
- **A device's page** lists, above **Interfaces**, the plans it was checked against, when, and each finding about the device, when a diagram that draws its network was checked.
- **Webhooks.** A difference the check before did not find sends the `ipplan.differs` event, once for each new finding. A row planned but not seen sends nothing. See [Webhooks](webhooks.md#events).

| Kind | Meaning |
| --- | --- |
| **An address in no planned subnet** (`no-subnet`) | No subnet of the plan holds the address, in any VRF. |
| **An address in another VRF than planned** (`vrf`) | A subnet holds the address, but in another VRF than the interface's. |
| **Another prefix length than planned** (`prefix-length`) | The interface's prefix length is not its subnet's (see the exceptions above). |
| **A gateway that differs from the plan** (`gateway`) | An SVI or IRB interface (`Vlan100`, `irb.100`, `BVI1`, `ve10`) holds another address than its subnet's gateway, or no interface holds the gateway of a subnet that is in use. |
| **One address on two devices** (`duplicate`) | Two devices hold the same address in one VRF. |
| **A planned host somewhere else** (`host`) | A planned host's address is on another device or port than the plan says, or was seen with another MAC address. |
| **A VLAN the plan does not have** (`vlan-missing`) | A switch has a VLAN the plan does not list. Once per VLAN. |
| **A VLAN named otherwise than planned** (`vlan-name`) | A switch names a planned VLAN otherwise. |
| **Active in the plan, but not seen** (`unseen`) | A subnet with no address in use, a VLAN no switch has (only when NerdPoll reads VLANs), or a host NerdPoll did not see (only for a host on a device it polls, or with endpoint collection). Only rows whose status is `Active`: `Planned`, `Reserved`, and `Deprecated` rows are never findings. Not a difference. |

Turn **Check what is in use against NerdGram's IP and VLAN plans** off on the connection to stop checking. NerdPoll then reads no plan, and **Check IP plans now** says it is off.

## NerdGram facts on a device page

Before you change or replace a device, you want to know where it sits and what depends on it. NerdGram knows the rack and unit, the power feeding it, the cables and circuits on it, and the documents that name it. A device's page has an **In NerdGram** card when a NerdGram connection that is on draws the device's network, as its own diagram or in a combined one. This needs NerdGram 3.5.1 or later, and a token with the read scope or more.

- **Only when asked.** Opening the page asks NerdGram nothing. **Look up in NerdGram** asks each connection that draws the network. NerdPoll keeps the answer for 5 minutes, so a second look, by you or anyone else, asks nothing; **Refresh** asks again once 15 seconds have passed. Changing the connection starts afresh.
- **What is sent.** Only the device's short name (`core1` for `core1.example.com`) and its management address, to `GET /api/v1/find`. Then NerdPoll reads each rack elevation that names it (`GET /api/v1/racks/content`, at most 3) and NerdGram's impact report for its row (`GET /api/v1/impact`). Nothing is written to NerdGram.
- **What counts as the device.** A field whose value is the device's full or short name, without case and as a whole word (`core1` is not `core10`), or that is its management address. For an IP and VLAN plan, the subnet that holds the address counts too.
- **Where it is.** Each rack elevation row that names the device or holds its address: the rack, U and height, face, model, serial, status, and each power supply's PDU and outlet. Where the model or serial differs from what NerdPoll read, the card says `NerdPoll read …`.
- **Several rows.** When more than one row matches and exactly one of them has both the device's name and its address, that row is used. Otherwise the card lists the rows, each with **Impact** in NerdGram, and reads no impact report: NerdPoll does not guess.
- **What depends on it.** NerdGram's impact report for the row: how many devices lose a connection, the circuits, cables, addresses, and documents to check, with the circuits and cables listed (the first 25 of each) and **Open impact in NerdGram**.
- **Documents that name it.** Each diagram, cable map, circuit inventory, change runbook, rack elevation, and IP and VLAN plan that names the device or holds its address, in that order: where in it, whether it was found by the device's name or its address, and a link to its editor. The first 40 documents are listed, with the first 5 places in each.
- **Links.** Links into NerdGram are for administrators, because they show NerdGram's address. Anyone signed in sees the same facts without them.
- **When NerdGram cannot answer**, the card says why: `This NerdGram cannot look up devices. Update it to 3.5.1 or later.`, NerdGram's own refusal, or `NerdGram has no rack elevation <path>.` for one that went away between the two reads.

## From one diagram to another

A diagram leads to the others NerdPoll sends with the same connection. NerdGram turns a device's `diagram` into a click through to that diagram.

- In a network's own diagram, a device at the edge that NerdPoll holds in another network, such as the router at the far end of a cloud VPN in the AWS account's diagram, opens that network's diagram.
- In a [combined diagram](#combined-diagrams), every device opens its own network's diagram.
- Only networks the connection sends are linked, under their path now. A network whose name gives the same path as another's is not linked.

## Links back to NerdGram

What NerdPoll tells other apps links to the drawing, so a reader goes from "link lost: core1 Gi0/1 to dist2 Gi0/48" to the diagram in one click.

- **Which diagrams.** For a network: its own diagram, then each [combined diagram](#combined-diagrams) it is in, from each connection that is on and sends it, once NerdGram has taken it (see [What NerdPoll has sent](#what-nerdpoll-has-sent)). Each is `{connection, path, url}`: the connection's name, where NerdGram holds the diagram, and the address that opens it there. A connection turned off, or one that no longer sends the network, links nothing for it.
- **[Webhooks](webhooks.md#json).** Each event about a device or a link (`device.*`, `link.lost`, `config.changed`, `host_key.changed`), and `scan.failed`, carries the network's diagrams in `nerdgram`; `sync.failed` carries the diagram that failed. Slack messages end with an **Open in NerdGram:** line, and Teams cards get an **Open in NerdGram** button for each diagram. **Deliveries** on the endpoint lists them too.
- **[HTTP feeds](integrations.md#push-the-topology-after-each-scan) and the [topology export](api.md#topology-fields).** Each network and device in the document lists the same diagrams in `nerdgram`, so the receiving app can link back. The format gains the field within schema version 1.
- **Addresses.** Only the addresses of connections an administrator set up are used: NerdPoll adds no destination. Webhooks and feeds, which an administrator sets up, carry them; in `GET /api/networks/:id/topology` and `GET /api/topology`, `url` is `null` for anyone but an administrator (a viewer token included), as every NerdGram address is.
- **New devices.** A device found by a scan is drawn in the diagram at the connection's next sync: with **Sync after each scan** on, that is right after the scan, so the link in its `device.new` event opens the diagram that holds it moments later.

## NerdGram on another machine or in Docker

NerdGram checks the `Host` header of every API request.

- **Same machine, both on Node.js**: use `http://127.0.0.1:8787` and tick **Allow plain HTTP for this connection**: the traffic never leaves the machine.
- **Another machine**: set NerdGram's **Host** setting (or `HOST`) so it listens on an address NerdPoll can reach. If NerdPoll uses a DNS name, add that name, without the port, to `NERDGRAM_ALLOWED_HOSTS` on the NerdGram server. Use HTTPS, through a reverse proxy, when the traffic crosses a network you do not control.
- **Both in Docker on one host**: a container cannot reach the other's `127.0.0.1`. Put both on one Docker network and use the container name:

```bash
docker network create nerdnet
```

```bash
docker network connect nerdnet nerdgram1337
```

```bash
docker network connect nerdnet nerdpoll1337
```

Then use `http://nerdgram1337:8787` as the NerdGram address, tick **Allow plain HTTP for this connection** (the traffic stays on the Docker host), and set `NERDGRAM_ALLOWED_HOSTS=nerdgram1337` on NerdGram.

## When a sync fails

The connection's status and the **Test** result say what went wrong. To hear about a failed sync without opening NerdPoll, add a [webhook](webhooks.md) with the event `sync.failed`.

| Message | Fix |
| --- | --- |
| `Could not reach NerdGram at ...` | Check the address, that NerdGram is running, and that this machine or container can reach it. `the request timed out` means nothing answered within 20 seconds. |
| `NerdGram answered 401 ... Check the API token.` | The token is wrong or was revoked. Create a new one and edit the connection. |
| `NerdGram answered 403 ... The token needs the read-write scope.` | Create a read-write token. |
| `NerdGram answered 403 ... Add this address to NERDGRAM_ALLOWED_HOSTS on the NerdGram server.` | NerdGram does not accept the host name NerdPoll used. See above. |
| `NerdGram answered 409 ...` | A diagram that was not generated from data already exists at that path in NerdGram. Rename or move it in NerdGram, or choose another **Folder in NerdGram**. |
| `NerdGram answered 404 ...` | The address ends in `/api`, points at another app, or NerdGram is older than the automation API (`/api/v1`). Use the address you open NerdGram at, without `/api`, and update NerdGram if it is old. |
| `NerdGram did not return a token scope.` | The address answers, but not as NerdGram does: it is another app, or a proxy in front of NerdGram changed the answer. Check the address. |
| `This NerdGram connection is turned off.` | Turn on **Enabled** on the connection. |
| `baseUrl: Use an https:// address, or turn on Allow plain HTTP for this connection.` | Use NerdGram's `https://` address, or tick **Allow plain HTTP for this connection** for a NerdGram on this machine or a network you control. |
| `The network ... has the same diagram, ... Rename one of them.` | Two networks' names give one diagram path. Rename one network. See [Where diagrams go](#where-diagrams-go). |
| `networkId: This connection does not send ...` | The connection sends only the networks it was given. Edit it and tick the network, or choose another under **Sync sends**. |
| `This connection has no API token.` | Edit the connection and enter a token. |
| `The network ... has the same diagram, so the combined diagram was not sent.` | A network has the combined diagram's name. Rename one of them. See [Combined diagrams](#combined-diagrams). |
| `Could not check cabling against <map>: NerdGram has no cable map <map>.` | The map's path is wrong, or it was moved. Fix **Cable maps** on the connection, or the link in the diagram. The send itself worked. |
| `Could not check cabling against <map>: This NerdGram cannot check cable maps against neighbors.` | NerdGram is older than the neighbor check. Update NerdGram, or turn off **Check cabling against NerdGram's cable maps**. |
| `Could not check IP plan <plan>: NerdGram has no IP and VLAN plan <plan>.` | The plan's path is wrong, or it was moved. Fix **IP plans** on the connection, or the link in the diagram. The send itself worked. |
| `Could not check IP plan <plan>: This NerdGram cannot read IP and VLAN plans.` | NerdGram is older than 3.2.10. Update NerdGram, or turn off **Check what is in use against NerdGram's IP and VLAN plans**. |
| `A stored secret cannot be decrypted with the current secret key.` | The encryption key changed. Enter the token again. See [Data and backups](data-and-backups.md#the-encryption-key). |

A failed sync never fails the scan. The scan's devices are kept, and the next sync sends them.

## See also

- [Getting started](getting-started.md#7-send-it-to-nerdgram)
- [Features](features.md#settings-and-outputs)
- [Troubleshooting](troubleshooting.md#nerdgram)
- [NerdGram1337](https://github.com/NetworkNerd1337/NerdGram1337)
