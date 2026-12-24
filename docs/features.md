# Features

A tour of every screen in NerdPoll, what it shows, and who can use it.

[Back to the documentation index](README.md)

## Contents

- [Landing page and sign-in](#landing-page-and-sign-in)
- [The menu](#the-menu)
  - [Appearance](#appearance)
  - [Small screens](#small-screens)
  - [Questions before an action](#questions-before-an-action)
  - [Times](#times)
  - [Long lists](#long-lists)
- [Dashboard](#dashboard)
- [Devices](#devices)
  - [Search, filters, and sorting](#search-filters-and-sorting)
  - [Export](#export)
- [Device details](#device-details)
- [Map](#map)
  - [Moving around](#moving-around)
  - [Download SVG](#download-svg)
  - [Download JSON](#download-json)
  - [Large networks](#large-networks)
- [Crypto inventory](#crypto-inventory)
- [CBOM](#cbom)
- [Networks](#networks)
- [Scans](#scans)
  - [Scan details](#scan-details)
  - [Scan logs](#scan-logs)
- [Changes](#changes)
- [Credentials](#credentials)
- [MIBs and vendors](#mibs-and-vendors)
- [Settings and outputs](#settings-and-outputs)
- [Cluster](#cluster)
- [Users](#users)
- [API tokens](#api-tokens)
- [Audit log](#audit-log)
- [Your profile](#your-profile)
- [Exports](#exports)
- [Who can use what](#who-can-use-what)

## Landing page and sign-in

Everyone who is not signed in sees the landing page: what NerdPoll does, and the sign-in form. There is no self-registration. An administrator creates every account.

![The landing page: the NetworkNerd1337 mascot, the headline, four feature cards, and the sign-in form.](images/landing.png)

1. Enter your **Username** and **Password**, then **Sign in**. When an administrator has turned on [single sign-on](users.md#single-sign-on), **Sign in with …** comes first: it signs you in through your organization's identity provider, and the password form is under it as **Sign in with password**.
2. If your account has two-factor sign-in, NerdPoll asks for the six-digit **Authentication code** from your app, or one of your recovery codes. Choose **Verify**.
3. If an administrator set a temporary password for you, or this is the built-in admin's first sign-in, NerdPoll asks you to **Choose a new password** before anything else.
4. The built-in admin must use two-factor sign-in. Until it is on, NerdPoll shows **Set up two-factor sign-in** before anything else.

A failed sign-in always says `Sign-in failed. Check the username and password, or ask an administrator.` It never says which part was wrong. See [Users, roles, and sign-in](users.md).

## The menu

The menu on the left has two groups.

| Item | What it opens | Who sees it |
| --- | --- | --- |
| **Dashboard** | Totals, the first page of devices, recent scans, vendors, and each output's last result | Everyone |
| **Devices** | The full device inventory | Everyone |
| **Map** | A drawing of one network, or all of them together | Everyone |
| **Crypto inventory** | The TLS, SSH, and certificates crypto scans found, and the crypto discovery already knows | Everyone |
| **CBOM** | Every cryptographic asset and what depends on it, whether the policies allow it, the post-quantum migration plan, its history, and CBOMs from other tools | Everyone |
| **Networks** | The networks NerdPoll scans | Everyone |
| **Scans** | Every scan, with progress and logs | Everyone |
| **Changes** | What each scan found had changed | Everyone |
| **Credentials** | SNMP, SSH, gNMI, and cloud credential sets | Everyone. Viewers see names and kinds only. |
| **MIBs & vendors** | OID lookup, loaded MIBs, MIB import, vendor identification | Everyone |
| **Settings & outputs** | NerdGram connections, HTTP feeds, NetBox, webhooks, the MCP server, and scan settings | Administrators |
| **Cluster** | This NerdPoll's place among [distributed nodes](distributed.md) | Everyone |
| **Users** | User accounts | Administrators |
| **API tokens** | Tokens that let scripts call the API | Administrators |
| **Audit log** | Who did what | Administrators |

On a slave of a cluster the menu holds only **Cluster**, **Users**, **API tokens**, and **Audit log**. On the HA master it holds the pages a viewer has, and a line on every page says which master it copies.

At the bottom are your name and role, which open [your profile](#your-profile), the appearance switch, and **Sign out**.

### Appearance

**Light**, **Dark**, or **Auto** (follow the operating system). The choice is kept in this browser and also applies to the landing page.

![Your profile in the dark theme.](images/profile-dark.png)

### Small screens

On a phone or a narrow window the menu folds into a **Menu** button at the top. It closes when you choose a page, tap outside it, or press Escape.

### Questions before an action

An action that deletes something or cannot be undone, such as **Delete**, **Reset password**, **Cancel scan**, or **Sign out other sessions**, asks first in NerdPoll's own dialog, in the current theme. The dialog says what will happen, and its confirm button repeats the action's name. Focus starts on **Cancel**, so pressing Enter alone does nothing. **Cancel**, Escape, or ✕ closes it without doing anything; a click outside it does not.

### Times

A list says how long ago something happened, such as `3 min ago` or `in 2 h`, and shows the exact time when you point at it. Anything older than a week shows its date. A detail field, such as **First seen** on a device, shows the exact time first and how long ago after it. The **Audit log** and a webhook's or feed's **Deliveries** are records, so they show exact times.

### Long lists

Every list that can grow past one screen pages the same way, 10 rows at a time to start: devices, scans, changes, the audit log, every tab of **Crypto inventory** and of **CBOM**, networks, credentials, MIBs and vendors, users, API tokens, your sessions, webhooks, feeds, NetBox and NerdGram connections and their deliveries, and each table on a device's page. Under the list:

- `11–20 of 87` says which rows are on screen, out of how many.
- **Previous** and **Next** move a page; the numbers between them go straight to a page, with the current one marked. Past seven pages, the numbers keep the first, the last, and those around the current page, with `…` between.
- **Per page** shows 10 to 100 rows, in steps of 10. A new size starts again at page 1.

A list that fits on one page shows none of this. A new search or filter starts again at page 1, and a page that no longer exists, after rows are deleted or a filter narrows the list, falls back to the last one. On a page of its own, the address keeps the page and its size (`?page=3&size=20`), so a reload, a bookmark, or a link you share opens the same rows. On a phone the page numbers give way to `Page 3 of 9`.

## Dashboard

The dashboard greets you by first name and answers "what has NerdPoll found, and what is it doing now". It refreshes every 10 seconds.

![The dashboard: device counts, then the discovered-devices table with search and filters.](images/dashboard.png)

- **Counts**: **Devices discovered**, **Answering**, **No management access** (devices that answer TCP but neither SNMP nor SSH; amber when not zero), **Unreachable** (red when not zero), **New in 24 hours**, **Networks** with how many are scheduled, and **Scans running**.
- **Discovered devices**: the same table as [Devices](#devices), 10 rows to a page. **Open device inventory** goes to the full page.
- **Recent scans**: the last eight runs, with their status, how many devices answered, and when. Select one to open it.
- **Vendors** and **Platforms**: how many devices of each.
- **Outputs**: each NerdGram connection, then each HTTP feed, then each NetBox connection, whether it is on, and when it last synced or sent and how that went. Administrators get **Manage outputs**. With no output yet, it says so and links to **Settings & outputs**.

Before any network exists, a banner says what to do first: add a credential, define a network, then scan. A viewer sees `No networks are defined yet. An administrator sets them up.` instead.

## Devices

**Devices** is the whole inventory: every device NerdPoll has discovered on any network, 10 to a page by default.

![The Devices page: search, status, vendor, and network filters, Export CSV, and the sortable table.](images/devices.png)

Each row shows the device name (and its role under it), **Management IP**, **Status** (`up`, `no management access` for a device that answers TCP but neither SNMP nor SSH, or `unreachable`), **Vendor**, **Platform** with the OS version under it (and a `gNMI` tag for a device read over [gNMI](discovery.md#gnmi-polling)), **Model**, **Network**, and **Last seen**. The model falls back to the product name from an imported MIB when the device does not report one. A [stale](discovery.md#stale-devices) device's row is dimmed, with a `stale` pill next to its status.

The table refreshes every 15 seconds, so a running scan fills it as you watch.

### Search, filters, and sorting

- **Search** matches name, IP address, vendor, platform, model, serial number, location, and site, the serial number of a part in the device's [hardware](discovery.md#hardware) (a module, power supply, or optic), and an [endpoint's](discovery.md#endpoints) MAC address (in any common form) or IP address: it lists the switch the host is plugged into.
- **Any status** (**Up**, **No management access**, **Unreachable**, or **Stale**), **Any vendor**, and **Any network** narrow the list.
- Select a column heading to sort by it. Select it again to reverse. **Last seen** sorts newest first. IP addresses sort numerically.
- The pager under the table moves between pages and sets how many rows a page shows (see [Long lists](#long-lists)).
- The address keeps the search, the filters, the page, and its size, so a link such as `/devices?search=core1&status=up` opens the list that way.

### Export

**Export** opens four downloads of the devices the search and filters match, every page of them, not just the page on screen:

| Choice | File | What it holds |
| --- | --- | --- |
| **Devices**, CSV | `nerdpoll-devices.csv` | One row a device: `name`, `managementIp`, `status`, `vendor`, `platform`, `osVersion`, `model`, `serial`, `role`, `site`, `networkName`, `sysLocation`, `lastSeenAt`, and `staleSince` (empty when the device is not stale). |
| **Devices**, JSON | `nerdpoll-devices.json` | Every field of each device, as `GET /api/devices` gives it, for a script: `{format, schemaVersion, exportedAt, count, devices}`. |
| **Interfaces**, CSV | `nerdpoll-interfaces.csv` | One row an interface of those devices: the device, its address and network, then the interface's index, name, description, alias, states, speed, MTU, MAC, IPv4 and IPv6 addresses, VRF, port-channel, and switch port. |
| **Endpoints**, CSV | `nerdpoll-endpoints.csv` | The hosts learned on those devices' access ports: the device, then the port, VLAN, MAC, IP addresses, and when each was first and last seen. |

See [Exports](#exports) for every other list.

## Device details

Select a device for everything NerdPoll knows about it.

![A device's page: identity, polling details, neighbors with links to known devices, and interfaces.](images/device-detail.png)

A [stale](discovery.md#stale-devices) device's page opens with `Stale since <time>: it last answered <time>. A scan that reaches it again clears this.`

- **Identity**: sysName, vendor, platform, version, model, serial, sysObjectID (with its MIB name when known), role, site, location, and contact.
- **Cloud**, for a resource read from a cloud account: its resource ID, account, region, what the provider reports about it (a VPC's CIDR blocks, a gateway's state), and a VPC's routes. See [Reading cloud accounts](cloud.md).
- **In NerdGram**, when a NerdGram connection that is on draws the device's network: **Look up in NerdGram** asks it where the device sits in its rack elevations (rack, U, face, model, serial, status, and power feeds, with a `NerdPoll read …` flag where the model or serial differs), what depends on it (NerdGram's impact report: devices that lose a connection, circuits, cables, addresses, and documents to check), and the documents that name the device or hold its management address. An administrator gets links into NerdGram. See [NerdGram facts on a device page](nerdgram.md#nerdgram-facts-on-a-device-page).
- **Hardware**, when the device's ENTITY-MIB lists any: its chassis, modules, power supplies, fans, and optics as a tree, each part under the one it sits in, with its model, maker, serial number, revisions (`HW`, `FW`, `SW`), whether it is field-replaceable, and when NerdPoll first saw it. The heading counts each kind, such as `1 chassis · 2 modules · 2 power supplies · 4 optics`. Choose one kind, or filter by name, model, or serial number; **Export CSV** downloads every part. See [Hardware](discovery.md#hardware).
- **Polling**: the network, **Read by** (`SNMP`, `SSH only (no SNMP answer)` for a device found by SSH discovery, `gNMI (OpenConfig)` for a device read over [gNMI](discovery.md#gnmi-polling), `AWS`, `Azure`, or `GCP`), the SNMP version and credential that answered (for a device read over gNMI, **gNMI** and the gNMI credential instead), uptime, when the device was first seen, last answered, and last polled, and the pinned SSH host key. A device with **no management access** also shows **TCP**: the ports that answered the [TCP probe](discovery.md#reachability), such as `22 open, 830 open`. **sysDescr** opens the device's full description.
- **Neighbors**: CDP and LLDP neighbors, with the local and remote interfaces, the neighbor's address and platform, and how it was learned (`LLDP · SNMP`, `CDP · SSH`, and so on). A neighbor that NerdPoll also polled links to its page. An address NerdPoll found itself, because the neighbor reported none, says `found by ARP` or `found by DNS`.
- **Routing peers**: OSPF (OSPFv2 and OSPFv3) neighbors and BGP peers over IPv4 and IPv6, with the local interface, the neighbor's address (linked when NerdPoll polled it, or when a [hybrid link](cloud.md#hybrid-links) joins it to a cloud gateway; a link-local address is marked `link-local`), router ID (linked, for a neighbor with no address of its own, to the router that has that ID), the device's **Own router ID** when any session reports one, AS, state (up or down), the VRF when any peer is in one, and whether SNMP or SSH reported it. Cloud gateways and routers list their BGP sessions here, reported by AWS, Azure, or GCP: AWS VPN tunnels and Direct Connect interfaces, Azure IPsec connections and ExpressRoute peerings, GCP Cloud Router peers.
- **Links**: the lines NerdGram draws for this device: cloud, CDP, and LLDP links, and inferred OSPF, OSPFv3, BGP, and shared-subnet links, with the interface at each end and the label. A port-channel is one link labeled `LAG, <n> members`, with its member ports listed under each end. Two interfaces in different VRFs are never linked; see [VRFs](discovery.md#vrfs). A VPN tunnel or circuit to a router NerdPoll polls in another network links to that router's page, and the router's page links back. See [Links](discovery.md#links) and [Hybrid links](cloud.md#hybrid-links).
- **Interfaces**: index, name, description, status, speed, IPv4 and IPv6 addresses, MAC, the VRF when any interface has one (for a VPC, each subnet is an interface whose VRF is the VPC), when the device has port-channels, each member's port-channel and each port-channel's member count, and, on a switch, each port's VLANs: `Access 10 (USERS)` or `Trunk 10,20 · native 1 (default)`. **Only up or addressed** hides the rest. When a NerdGram diagram that draws the device's network was [checked against a cable map](nerdgram.md#cabling-checked-against-neighbors), a **Cabling** column marks each port whose neighbor differs from the map (`Other device`, `Other port`, `Not in map`) or that the map cables but sees nothing (`Not seen`), with NerdGram's message on hover. When one was [checked against an IP and VLAN plan](nerdgram.md#ip-and-vlan-plans-checked-against-what-is-in-use), the card lists each way the device's addresses and VLANs differ from the plan (`Not planned`, `Other VRF`, `Prefix length`, `Gateway`, `Duplicate`, `Host moved`, `VLAN not planned`, `VLAN name`).
- **VLANs**: on a switch, each VLAN with its name, its access ports, and the trunks that carry it. See [VLANs](discovery.md#vlans).
- **Configuration**, in a network that backs up configurations: the device's [configuration backups](discovery.md#configuration-backups), newest first, each with when it was taken, its lines, and how many lines it changed (`+3 −1`, or `first backup`); the selected backup with numbered lines and every secret it recognizes as `<masked>`; and **Compare**, which puts two backups side by side, each removed line in red beside the line added in its place in green, with three lines around each change. An administrator's **Download** saves a backup as the device printed it, secrets included, after a confirmation, and the audit log records it.
- **History**: the device's 10 most recent changes, its own and those of links that reach it. **All changes** opens them all on [Changes](#changes).
- **Endpoints**, on a switch in a network that collects them: each host learned on an access port, with port, VLAN, MAC, IP address, and when it was last seen (first seen on hover). **Filter endpoints** matches a port, a VLAN, part of a MAC in any form, or an IP address. See [Endpoints](discovery.md#endpoints).

![A router's routing peers (three BGP, one OSPF, and one OSPFv3 neighbor) and the start of its links: two cloud IPsec tunnels to a transit gateway, then LLDP links.](images/device-links.png)

Administrators can also:

- **Edit role & site**. The role sets the device's shape in NerdGram. Suggestions are router, switch, firewall, wireless, server, phone, and host, or type your own. A later scan keeps what you set.
- **Forget host key**, when a device's SSH host key changed for a known reason. See [SSH](discovery.md#ssh-neighbor-collection).
- **Delete** the device. It comes back if a later scan finds it again.

## Map

**Map** draws your networks as NerdPoll found them, from the same [topology export](integrations.md#read-the-topology) scripts read, so it needs no NerdGram. It is view only: to lay out, edit, and share diagrams, see [Sending diagrams to NerdGram](nerdgram.md).

![The Map with every network together: AWS, Azure, and GCP gateways in the top layer, the WAN routers below them joined to the transit gateway by IPsec tunnels, dashed OSPF and BGP links between the routers, and switches and load balancers in the layers underneath.](images/map.png)

Choose a network, or **All networks** to draw every network in one picture (the first 200 networks, by name) with the [hybrid links](cloud.md#hybrid-links) between them. **Site** narrows it to one site's devices. The address keeps what you chose, so a link to the map opens the same view.

- **Devices** are drawn in layers by role: **Cloud and WAN** (cloud gateways and routers), **Core** (routers and firewalls), **Distribution** (switches linked to the core), **Access** (other switches and wireless), and **Endpoints** (servers, load balancers, and UPSes and PDUs, drawn with a bolt). A role you set yourself to `wan`, `core`, `distribution`, or `access` puts the device in that layer. A device with no role sits under the device it links to, or in **Access** when it links to nothing. Each group of linked devices is laid out on its own, side by side, so a lab, a branch, and a cloud account do not tangle. The layout comes only from the devices and links: the same network looks the same every time.
- **Each device** has an icon for its role (router, switch, firewall, wireless, server, power, cloud gateway, or unknown), its name, and its status: **up** (a tick), **no management access** (`!`, and `no access` under its name), or **unreachable** (a cross). The badge's shape says it as well as its colour. A [stale](discovery.md#stale-devices) device has a dashed outline and `stale` under its name. A neighbor NerdPoll did not poll is grey, with `not polled`; a device of a network not drawn, such as a cloud gateway at the end of a tunnel, says `other network`. Hover for its role and full status.
- **Links** follow the rule in [Links](discovery.md#links): CDP, LLDP, and cloud links are solid, and OSPF, BGP, and shared-subnet links are dashed, as inferred. A port-channel is one thicker line. Two links between the same devices curve apart. Hover over a link for both ends' interfaces and its label.
- **Show stale devices**, on by default, draws stale devices; turn it off to leave them out.
- **Select a device** to open its page. A neighbor NerdPoll did not poll has no page, so it opens nothing.

The summary above the drawing counts the devices, the neighbors at the edge, and the links, with how many are inferred. The legend under it says what each mark means.

**Tables** shows the same devices and links as two tables: each device's role, site, and status, and each link's ends, how NerdPoll knows of it, and whether it is drawn solid or dashed. It is the map's text alternative for a screen reader, and a quick way to find one device. With an overlay on, each table gains the overlay's column, and the tables list removed devices and lost links too.

### Overlays

**Overlay** colours the same drawing by what changed, or by what crypto scans found, so you do not leave the Map for the Changes page or the crypto inventory. Nothing moves: the layout is the plain map's. Each mark is a ring, a badge with a sign or a letter, and a colour, so it never relies on colour alone; the legend above the status legend shows each one, in the light and the dark theme. The address keeps the overlay and its window (`/map?overlay=changes&since=7d`), so a link opens the same view.

![The Map of the HQ network with the Crypto overlay: each device ringed and badged by its worst crypto finding, H in orange for high on the routers and switches, C in dark red for critical on the UPS, a PQ tag on the post-quantum ready firewall, with the Crypto legend above the status legend, and core1's findings listed under the map.](images/map-overlays.png)

- **Changes** marks what [change history](discovery.md#change-history) recorded in a window: **Since the last scan** (each network's most recent finished scan, as on the Changes page), **Last 24 hours**, **Last 7 days**, or **Since a date** (from midnight UTC that day).
  - A device found, or moved in from another network, is **new** (`+`, green ring); one with any other change is **changed** (`Δ`, orange ring); the rest are faded.
  - A link gained between two devices NerdPoll knew before is a heavy green line; every link of a new device is new with it. A link lost between two devices still drawn is drawn again where it was, as a dotted red line. A link lost to a neighbor NerdPoll did not poll has no far end to draw to: the device's list names it.
  - A device ageing [removed](discovery.md#stale-devices) is drawn as a dashed ghost with `−` on a row of its own, **Removed**, under the map, unless a device of that name is back. NerdPoll no longer holds its links, so it stands alone. With a site chosen it is left out: a removed device has no site.
  - The summary counts each, and says when a window held more than 20,000 changes and the oldest were left out.
- **Crypto** marks each device by its worst [crypto finding](crypto.md#findings-and-post-quantum-readiness): **C** critical, **H** high, **M** medium, **L** low, **✓** scanned with no findings, or **?** with no crypto scan of its management address and no finding. What discovery knows counts even without a crypto scan: a device read over SNMP v2c has the `snmp-unprotected` finding, and its hover text says `known from discovery, no crypto scan`. A **PQ** tag marks a device whose every key exchange a crypto scan agreed was post-quantum (ML-KEM). A crypto scan's endpoint belongs to the device whose management address it is, in the same network.
- **With an overlay on, a click on a device lists what the overlay found for it** instead of opening its page: its changes in the window, newest first (the newest 20), or its findings (the first 20), with **Open in Changes** or **Open in the crypto inventory**, and **Open the device page**. Enter does the same from the keyboard; **Close** closes the list.

### Moving around

| To | Mouse or touch | Keyboard (the drawing focused) |
| --- | --- | --- |
| Move | Drag | Arrow keys |
| Zoom | Wheel, or pinch | `+` and `-`, or **Zoom in** and **Zoom out** |
| See it all | **Fit to screen** | `0` |
| Open a device (list it, with an overlay) | Click it | Tab to it, then Enter |

### Download SVG

**Download SVG**, in the map view (not in **Tables**), saves the whole drawing, whatever part is on screen, as `nerdpoll-map-<network>.svg`, or `nerdpoll-map-<network>-<site>.svg` with a site chosen (`nerdpoll-map-all-networks.svg` for every network). The file stands alone: it carries its own light colours and dashed lines, and has no script or link, so it opens in a browser or a drawing app and can go into a document. It draws its legend under the map, so the file explains itself. With an overlay on, it keeps the overlay's marks, its title names the overlay and window (`NerdPoll map: Changes, changes last 7 days`), and the overlay's keys come first in the legend.

### Download JSON

**Download JSON**, shown once there is a device to draw, saves the [topology document](integrations.md#read-the-topology) the map is drawn from, as `nerdpoll-topology-<network>.json`: every device, interface, and link of the network chosen, or of every network, whatever site is chosen. With **Show stale devices** off, it leaves them out too.

### Large networks

The map draws up to 500 devices at once. Over that it draws nothing and asks you to choose one network or a site; **Devices** lists every device whatever the count. A layer with many devices wraps onto several rows.

## Crypto inventory

**Crypto inventory** lists the cryptography your network's addresses offer: each port's TLS versions, cipher suites, key exchange groups (post-quantum ones marked **PQ**), ALPN, and certificate chain, and whether the chain verifies; each SSH server's software, algorithms (legacy ones in red), and host keys; which mail, file, chat, directory, database, and Remote Desktop services switch to TLS (STARTTLS) and which stay in plain text; on networks that also ask for UDP, what each VPN gateway takes in IKE (IKEv2 and IKEv1, every transform, and ML-KEM) and what DTLS services offer; each cloud VPN tunnel checked against the gateway at its other end; and what discovery already knows about SNMP, pinned SSH keys, and cloud VPN tunnels. **Findings** grade all of it against 36 rules, each with its severity and the standard behind it, and **Post-quantum readiness** shows how far key exchange and keys have moved. A crypto scan is never part of a discovery scan: an administrator allows it per network, confirms they are authorized to, and starts it from **Networks** with **Crypto scan**. [Crypto inventory](crypto.md) says what it sends, how to tell your security team, and every limit.

![Crypto inventory: findings by severity, then TLS, SSH, and STARTTLS cards for every network, each card counting what it opens: TLS versions, post-quantum key exchange, certificates, SSH algorithms and host keys, and which mail, file, chat, directory, database, and Remote Desktop ports upgrade to TLS and which stay in plain text](images/crypto.png)

- **Overview**: for one network or all, four **Findings** tiles (critical, high, medium, and low, over a bar split by severity), eight TLS cards (TLS endpoints, post-quantum key exchange with a bar for its share, TLS 1.3, SSL 3.0, TLS 1.0, or 1.1, expired certificates, certificates that expire within the warning window (30 days by default), self-signed certificates, and endpoints that do not verify) four SSH cards (SSH endpoints, post-quantum key exchange, legacy algorithms, and host keys), three STARTTLS cards (STARTTLS ports, those that upgrade to TLS, and those left in plain text, in red), four **VPN and DTLS** cards once a network asks for UDP (IKE endpoints, post-quantum IKE, gateways that still take IKEv1, and DTLS endpoints), and **Post-quantum readiness**: the share of endpoints with post-quantum key exchange, and each certificate and SSH host key type, classical or post-quantum. Each opens what it counts.
- **Findings**, the first tab: every rule an endpoint, certificate, or device breaks, most severe first, such as SSL 3.0, RC4, TLS 1.0, an expired certificate, a 1024-bit RSA key, a SHA-1 signature, plain text with no STARTTLS, SSH with SHA-1 key exchange or open to Terrapin, and SNMP without protection. Filter by severity, rule, and text; **Why and what to do** gives the reason, the fix, and the source (an RFC, a NIST publication, or a CVE).
- **Endpoints**: one row per open port, filtered by TLS version, key, expiry, protocol (TLS, any STARTTLS port, TLS after STARTTLS, plain text with no STARTTLS, SSH, DTLS, IKE, any UDP port, or neither), and text; a STARTTLS port carries a pill (`STARTTLS · SMTP` in green, `Plain text · POP3` in red), and a UDP one `UDP · DTLS` or `UDP · IKE` in teal, its address ending `/udp`. **Details** shows every version accepted or refused, every group, every suite by version, ALPN, and the chain, each certificate with **Download PEM**, and on a STARTTLS port exactly what NerdPoll sent before TLS.
- **SSH**: one row per SSH server: its software, **Post-quantum** or **Classical only** key exchange, legacy algorithms, and host keys (with **Pinned** on the key discovery pinned), filtered by key exchange, legacy or not, host key type, and text. **Details** lists every algorithm and the whole fingerprint of each key.
- **VPN (IKE)**: one row per IKE endpoint on UDP 500 or 4500: the IKE versions it answers (IKEv1 in red), the proposal it chose (ML-KEM marked **PQ**), how many transforms it takes, and in IKEv1 what it chose and the weakest it still takes, filtered by version, post-quantum or not, and text. **Details** lists each transform it takes by type, the weak ones in red. See [UDP: IKE and DTLS](crypto.md#udp-ike-and-dtls). **Cloud tunnels**, beside it, lists each AWS, Azure, and Google Cloud IPsec tunnel with the IKE policy its cloud side asks for (configured, or the provider's defaults) against what the gateway at its peer address takes: what they share, and whether their versions, proposals, or ML-KEM do not meet, as findings. A cloud gateway's page and the router's at the other end list the same. See [VPNs checked from both ends](crypto.md#vpns-checked-from-both-ends).
- **Certificates**: each certificate once, soonest expiry first, with its issuer, key, signature, expiry, and how many endpoints send it; weak keys and SHA-1 signatures in red. **Download** saves it as PEM.
- **Download CBOM** saves the inventory of one network or all as a [CycloneDX 1.7 CBOM](crypto.md#cbom) (or 1.6): every protocol, certificate, key, and algorithm with its security levels and where it is used, the devices that run them, and the findings, for tools that track cryptography; the Endpoints, Certificates, and Findings tabs each have **Download CSV** for the rows their filters match. A [webhook](crypto.md#certificate-expiry-alerts-and-metrics) tells you when a certificate comes within the warning or expires, and the [metrics](monitoring.md#metrics) carry each certificate's expiry and the findings by severity.
- **From discovery**: with no crypto scan, each device's SNMP version and SNMPv3 protocols, its pinned SSH host key, and cloud VPN tunnels' IKE versions, each rated **Current**, **Weak**, **Unprotected**, or **Noted**. No secret is shown.
- **Crypto scans**: every crypto scan with its ports, progress, and log, who started it (**Scheduled** for one its schedule started), and [what changed](crypto.md#what-changed) since the scan before (`1 new`, `1 gone`, `1 certificate`); **Log** lists each change. An administrator can **Cancel scan**.
- A device's page has a **Cryptography** card once a crypto scan has found a port at its address or discovery knows something of its crypto.

## CBOM

**CBOM** is the cryptography bill of materials of what crypto scans found, and of what you import from other tools. [CBOM](cbom.md) explains each part.

- **Assets**: each protocol, certificate, key, and algorithm once, the broken ones first, with its quantum status, strength, and places. **Details** says what depends on it, what each policy says of it, and, for an algorithm, which endpoints would stop if you turned it off.
- **Policies**: every endpoint against NIST's transition and CNSA 2.0, today and at the start of 2031 and 2036, and against rules an administrator sets: the oldest TLS version, the smallest RSA key, the longest certificate, post-quantum key exchange, and banned algorithms. Each endpoint that fails says what it lacks or what to turn off.
- **Migration plan**: what each endpoint has to do to be post-quantum, in order and by when; which are exposed to someone who records traffic today; and which model and software version to upgrade first. An administrator sets each network's priority and how long its data must stay secret.
- **History**: a snapshot after every crypto scan, the trend of post-quantum key exchange, the policy, and broken assets, and what changed between any two snapshots, or one and now. An administrator can keep one under a label. A [webhook](cbom.md#told-when-it-gets-worse) tells you when a scan finds weaker cryptography than the one before.
- **Imported**: CBOMs that scanners of source code, containers, or binaries made. Their assets join the network's, held to the same policies.
- **Download CBOM** saves CycloneDX 1.7 or 1.6, with or without the imported CBOMs; **Export CSV** saves the assets, the plan, or the changes as filtered.

## Networks

**Networks** lists the address ranges and cloud accounts NerdPoll scans, with each network's targets, schedule, device count, and last scan.

![The Networks page with four networks, one of them in AWS, with their schedules, device counts, and last scans.](images/networks.png)

- **Export CSV** downloads every network as `nerdpoll-networks.csv`, credentials by name (see [Exports](#exports)).
- **Scan now** starts a scan and opens it. If that network is already scanning, you go to the running scan instead.
- **Add network**, **Edit**, and **Delete** are for administrators. Deleting a network stops its scan if one is running. Its devices stay in the inventory, without a network.
- **Import** adds or updates many networks at once, from a CSV file or from NetBox's sites and prefixes, for administrators. See [Import networks](#import-networks).

A network's **Kind** is **Devices (SNMP and SSH)**, **AWS account**, **Azure subscriptions**, or **GCP projects**, and cannot change once saved. An AWS network asks for an **AWS credential**, the **Regions** to read, and whether to **Include EC2 instances**, instead of targets; see [Add an AWS network](cloud.md#3-add-an-aws-network). An Azure network asks for an **Azure credential**, optional **Subscriptions** (empty reads every subscription the credential can read), and whether to **Include virtual machines**; see [Add an Azure network](cloud.md#azure-3-add-an-azure-network). A GCP network asks for a **GCP credential**, the **Projects** to read, and whether to **Include VM instances**; see [Add a GCP network](cloud.md#gcp-3-add-a-gcp-network). The rest of this section is about networks of devices.

The network form has the targets, the credentials to try, SNMP timing, SSH neighbor collection and SSH discovery, [gNMI](discovery.md#gnmi-polling) (never, for devices that do not answer SNMP, or first; the port; and the gNMI credentials), neighbor crawling, endpoints, [configuration backups](discovery.md#configuration-backups) (needs an SSH credential), the schedule, and **Stale devices**: **Stale after (days)**, **Remove after (days)** (with a warning, since a scan then deletes devices), and **Leave stale devices out of outputs** (NerdGram diagrams and HTTP feeds; a NetBox sync leaves them as NetBox has them). Stale devices is on every kind of network; see [Stale devices](discovery.md#stale-devices). As you type targets, it shows how many addresses they add up to.

![The network form: name, site, description, targets, exclusions, and the SNMP credentials to try.](images/network-form.png)

![The rest of the network form: SNMP timing, SSH neighbor collection and SSH discovery, and the neighbor crawl with its scope.](images/network-form-options.png)

Every field is explained in [Discovering networks](discovery.md#2-define-a-network).

Once an administrator allows crypto scans of a network, its form's **Crypto inventory** also chooses the [ports a crypto scan tries](crypto.md#choose-the-ports) (**Default**, **Extended**, **Custom**, or **All ports**), can **Also probe UDP** for [IKE and DTLS](crypto.md#udp-ike-and-dtls) (off by default; VPN gateways log each probe, so tell the people who run them first), shows what a crypto scan of every target address would send before you save (addresses, ports, connections, UDP datagrams, and time, with a warning before All ports or a wide custom range), and can [run crypto scans on a schedule](crypto.md#scheduled-crypto-scans) of their own, apart from discovery. **Networks** shows that schedule under the discovery schedule.

### Import networks

On the master of a [cluster](distributed.md), the form also has **Polled by**: the nodes that read the network's devices and run its crypto scans, one, several that share the addresses, or every node. **Networks** shows them, and says **No node polls it** when the only one was removed. See [Choose which nodes poll a network](distributed.md#choose-which-nodes-poll-a-network).

**Import** on **Networks** reads networks of devices from a **CSV file** or from **NetBox**. Either way, **Preview** comes first: it lists each row with what Import would do, and creates nothing. Each row is one of these:

| What happens | Meaning |
| --- | --- |
| **New** | No network has this name: Import creates it. |
| **Update** | A network has this name (in any case), or, from NetBox, was made from this site: Import changes what the preview lists under it, such as `targets: +192.0.2.224/27`. |
| **Unchanged** | The network already has everything the row says. |
| **Skipped** | From NetBox, a site with no prefix to scan. |
| **Error** | The row cannot be imported, and the reason says why, such as `targets: 203.0.113.300 is not a valid address, range, or CIDR block.` or `snmp_credentials: No credential is named "Lab v4". Add it under Credentials first.` |

**Import N networks** then creates the new rows and changes the updates. A row with an error is left out; the others are still imported. Import never deletes a network, and never changes a network's kind, crypto settings, or anything the file has no column for. Each import writes `network.import` to the audit log, with how many networks it created and updated.

The checks a row passes are the network form's: a name, targets that can be read, at least one SNMP credential (or SSH discovery with an SSH credential), and no target that overlaps another network's, or an earlier row's, such as `targets: 192.0.2.100 overlaps 192.0.2.0/25 of the network HQ.`

**From a CSV file.** Choose a file or paste the text. **Download template** gives a file to start from. A file holds at most 1,000 rows and 1 MB. The header names the columns, in any order and any case (`snmp_credentials`, `SNMP credentials`, and `snmpCredentials` are one column):

| Column | What it holds |
| --- | --- |
| `name` | Needed. The network's name; a network of that name is updated. |
| `site`, `description` | As on the form. |
| `targets`, `exclusions` | Addresses, ranges, blocks, or host names, one after another with spaces, `;`, `,`, or line breaks in a quoted field. |
| `snmp_credentials`, `ssh_credentials` | Credential names as **Credentials** lists them, tried in the order given, with `;` between two. SSH credentials read neighbors as on the form; SSH discovery stays as the network has it, off for a new one. |
| `schedule` | `off`, minutes (`90`), or `30m`, `6h`, `1d`, `hourly`, `daily`, `weekly`: from 15 minutes to 30 days. |

A field with a comma, a quote, or a line break goes in double quotes, with each quote in it doubled, as a spreadsheet saves it. The networks [export](#exports) is a file Import reads too: its `scheduleEnabled` and `scheduleMinutes` columns set the schedule, and the preview names the columns it does not read, such as `deviceCount`. An update changes only the columns the file has: a file of `name,targets` changes targets alone.

**From NetBox.** Choose a [NetBox connection](integrations.md#import-networks-from-netbox), optionally a tag that sites must have (its slug, such as `scan`), and the credentials and schedule a new network gets. Each site becomes a network of that name and site, with the site's description, and its prefixes become the targets. A prefix too large to scan (larger than a /16, or an IPv6 block larger than a /112) is left out, and the preview says so. A network made from a site remembers it, and **Networks** marks it `NetBox`: a later import updates its targets as NetBox's prefixes change, even after you rename it in NerdPoll, and keeps its own credentials, schedule, and description. **Active sites and prefixes only** (on by default) leaves out planned, retired, and container ones.

## Scans

**Scans** lists every scan, newest first: the network, the status, progress, how many devices answered and how many were new, what changed since the scan before (such as `1 device found, 1 link lost`, or **None**; a dash while it runs, and for scans from before change history), when it started, and who or what started it (a user name, or **Schedule**). A running scan's progress shows the time left, from its rate so far (`about 12 min left`); see [How long a scan takes](discovery.md#how-long-a-scan-takes). Filter by network above the list; **Export CSV** downloads every run the filter matches. It refreshes every 4 seconds.

![The Scans page: each run's status, progress, devices found, start time, and trigger.](images/scans.png)

A scan's status is one of:

| Status | Meaning |
| --- | --- |
| `queued` | Waiting for a free slot. See **Scans at the same time** in [Settings](#settings-and-outputs). A queued scan stays queued across a restart. |
| `running` | Probing addresses now. A scan running when NerdPoll stops stays `running` and resumes from its checkpoint when NerdPoll starts again; it is then marked **Resumed** beside its status. See [When NerdPoll restarts during a scan](discovery.md#when-nerdpoll-restarts-during-a-scan). |
| `completed` | Finished. Devices that did not answer are marked unreachable, or no management access when they answer TCP. |
| `failed` | Stopped by an error, such as a network with no usable credential. The scan's page says why. |
| `cancelled` | Stopped by a user. |

### Scan details

Open a scan for its counters (**Addresses probed**, **Devices answered**, **New devices**; for an AWS network, **Regions read**, **Resources found**, **New resources**; for an Azure network, **Subscriptions read** instead of **Regions read**; for a GCP network, **Projects read**) and its [log](#scan-logs). While it runs, the log updates every 2 seconds and follows the newest lines, and **Cancel scan** stops it after you confirm. Devices it already found are kept. When it is done, **Scan again** starts a new scan of the same network and opens its page.

![A finished scan's page: counters and the log.](images/scan-detail.png)

The log names each device that answered, with its platform and how many interfaces and neighbors it has. It also lists names that did not resolve (and the addresses tried for names with several), devices read over SSH alone and the command set used, neighbor addresses found by ARP or DNS, credentials that failed for a reason other than silence, SSH results, neighbors followed by the crawl, neighbors the crawl did not follow because they are outside its scope or excluded, and devices marked unreachable. It never contains a secret.

### Scan logs

A scan's log is kept line by line, for discovery and crypto scans alike, so a scan of a /16 keeps every line it writes, up to 50,000: its first 45,000 and its newest 5,000. A longer log says how many lines from the middle were not kept; the start (what was scanned, with which credentials) and the end (the summary) always are. A single line longer than 2,000 characters is cut there, ending in `…`.

- **Paged**: 100 lines a page with the shared pager, each with its number and time. While the scan runs, **Follow newest lines** keeps the last page in view; paging back turns it off.
- **Search** (on Enter, or when you leave the box) finds the lines that contain the text, case ignored, such as an address or a credential's name. The count says how many match: `5 of 1,207 lines match.`
- **Problems only** keeps the lines that report a failure, a timeout, a refusal, or something not read. Problems are marked in red in every view.
- **Download log** saves every line kept, each with its UTC time: `nerdpoll-scan-<id>.log`, or `nerdpoll-crypto-scan-<id>.log` from a crypto scan's dialog.

The API gives the lines at `GET /api/scans/:id/log` and `GET /api/crypto/scans/:id/log`; `log` in a scan's own answer is still its newest 500 lines. Scans from before line-by-line logs keep their log as it was, at most 64 KB, and are read the same way. A log goes with its scan when scan history drops it.

A finished scan's page also has **Changes (<n>)**: the summary and the first 50 changes the scan found, or `No changes since the last scan.` **Open on Changes** shows them all on the [Changes](#changes) page.

When the NerdGram sync after a scan changed a diagram, administrators also get **In NerdGram**: the [baseline](nerdgram.md#baselines-in-nerdgrams-history) NerdPoll named for it in NerdGram's history, the one before, what NerdGram found added, removed, and changed between them, and **Open in NerdGram**.

Administrators can always start and cancel scans. Viewers can when **Settings & outputs** allows it.

## Changes

**Changes** lists what the scans found had changed since the scan before: devices found, moved, or removed, status, OS version, and serial number changes, hardware added, removed, or replaced, configurations changed, interfaces added, removed, up or down, or readdressed, links gained or lost, and routing peers up or down. See [Change history](discovery.md#change-history) for what counts as a change.

- **When**: **Since the last scan** (the default: each network's most recent finished scan), **24 hours**, **7 days**, or **All** that is kept (90 days by default; see **Change history** in [Settings](#settings-and-outputs)).
- **Network** and **Kind** (devices, hardware, configuration, interfaces, links, or routing peers) narrow the list. The choices are in the page's address, so a reload or a bookmark keeps them.
- A line above the table counts what matches, such as `4 changes: 1 device found, 1 OS version changed, 1 interface added, 1 link gained.`
- Each row has when (which opens the scan that found it, while scan history keeps it), the network, the device (which opens its page, while NerdPoll holds it), and the change. Losses are shown in red.
- Opened from a device's **History** or a scan's **Changes**, the page shows a pill, `Device: <name>` or `Scan run <id>`; its **✕** shows every device or scan again.
- **Export CSV** downloads what the page shows, every page of it, as `nerdpoll-changes.csv`: time, network, device, kind, the change in words, its subject, before and after, and the scan run. The audit log records each export.

## Credentials

**Credentials** holds the SNMP communities, SNMPv3 users, SSH logins, gNMI logins and certificates, AWS access keys, Azure service principals, and GCP service accounts that networks use.

![The Credentials page: an AWS, an SNMPv2c, an SNMPv3, and an SSH credential, with what is stored and which networks use each.](images/credentials.png)

- **Add SNMP v2c**, **Add SNMP v3**, **Add SSH**, **Add gNMI**, **Add AWS**, **Add Azure**, and **Add GCP** open the form for that kind. A credential's kind cannot change later.
- **Export CSV** (administrators) downloads every credential's name, kind, and where it is used, with whether a secret is set, never the secret (see [Exports](#exports)).
- Each row shows the kind, what is stored (for example `Community stored`), and which networks use it.
- **Test** tries the credential against one device you name, now, on the master of a [cluster](distributed.md) from the node you choose; for a gNMI credential, on the port you give, by asking for its capabilities. For an AWS credential it signs in to AWS and shows the account and identity; for an Azure credential it signs in to Azure and lists the subscriptions it can read; for a GCP credential it signs in as the service account and counts the VPC networks in its key's project. **Edit** changes it. **Delete** removes it, once no network uses it.

![Editing an SNMPv3 credential. The passphrase fields say Stored. Leave empty to keep it.](images/credential-snmpv3.png)

Secrets are encrypted the moment you save them and never shown again. An edit form shows `Stored. Leave empty to keep it.` in a secret field. Type a new value to replace it.

Viewers see each credential's name, kind, and description, never the details. See [Add credentials](discovery.md#1-add-credentials) and [Stored credentials](security.md#stored-credentials).

## MIBs and vendors

**MIBs & vendors** has four parts.

![The MIBs & vendors page: OID lookup, loaded modules, an imported product MIB, and the vendor table.](images/mibs.png)

- **OID lookup**: type an OID (`1.3.6.1.2.1.31.1.1.1.1`) or a name (`ifName`, `sysName.0`, or `IF-MIB::ifName`) and choose **Translate**. A name without its module is looked up in every loaded module.
- **Loaded modules**: the built-in standard MIBs and every MIB you imported.
- **Imported MIBs**: each imported module with its file, object count, the modules it imports, its status, and who imported it when. Anyone signed in can open **Source** to see the file. Administrators can **Import MIB files** (several at once) and **Delete**.
- **Vendor identification**: the IANA enterprise numbers NerdPoll knows, with a filter box for a vendor name or an enterprise number.

See [MIBs](discovery.md#mibs) and [Vendor and platform](discovery.md#vendor-and-platform).

## Settings and outputs

**Settings & outputs** is for administrators. It lists where NerdPoll sends what it discovers, then who it tells about changes, then what an assistant may read over MCP, then how scans and crypto scans behave, in seven cards. The address stays `/settings`.

![The Settings page: a NerdGram connection with Test, Sync now, Edit, and Delete, then the HTTP feeds card with two signed feeds, one sent after each scan and one only with Send now.](images/settings.png)

**NerdGram connections**: where NerdPoll sends diagrams.

- **Add NerdGram**, then **Test**, **Sync now**, **Edit**, and **Delete** on each connection. **Delete** asks first; diagrams already in NerdGram stay.
- **Sync sends** chooses whether **Sync now** sends every network the connection sends, or one.
- Pills show when a connection is **Off**, sends **Auto sync after scans**, has **No token**, or uses **Plain HTTP**.
- Each row sums up the diagrams' layout (`Layer 3 (subnets) · grouped by VRF · top to bottom`) and the networks it sends (`Every network`, or `Only HQ, Branch`). See [Layout](nerdgram.md#layout) and [Which networks a connection sends](nerdgram.md#which-networks-a-connection-sends).
- After a sync, each network's result is listed with the path it was written to in NerdGram, and **Open in NerdGram** for each diagram NerdGram holds.
- **Diagrams** lists what the connection has sent: each diagram's path, when it was last sent, its device count, the last result, what NerdGram's checks found in it, how its neighbors compare with its cable maps, how what is in use compares with its IP and VLAN plans, **Show** (the diagram as NerdGram draws it, with **Download SVG** and **Download PNG**), **Open in NerdGram**, and **Download JSON** of what a sync would send now. Below the table, **Cabling** lists each finding by kind, with **Check cabling now**, and **IP and VLAN plans** does the same for the plans, with **Check IP plans now** and, for an administrator, **Open the plan in NerdGram**. See [What NerdPoll has sent](nerdgram.md#what-nerdpoll-has-sent), [NerdGram's checks and pictures](nerdgram.md#nerdgrams-checks-and-pictures), [Cabling checked against neighbors](nerdgram.md#cabling-checked-against-neighbors), and [IP and VLAN plans checked against what is in use](nerdgram.md#ip-and-vlan-plans-checked-against-what-is-in-use).
- A renamed network or folder moves its diagram in NerdGram at the next sync.
- **Tag diagrams with NerdPoll facts** (on to start): after each sync, NerdPoll sets `nerdpoll:` tags on each device it drew: its role, vendor, whether it is stale, its worst crypto finding and whether its key exchange is post-quantum, and whether the last scan changed it. Tick the facts you want. It never touches tags you set. See [NerdPoll facts as tags](nerdgram.md#nerdpoll-facts-as-tags).
- **Baselines to keep** (30 to start; 0 turns it off): after a send that changes a diagram, NerdPoll names that version a baseline in NerdGram's history, and keeps this many of its own per diagram. **Diagrams** shows each diagram's last one. See [Baselines in NerdGram's history](nerdgram.md#baselines-in-nerdgrams-history).
- A connection can also send a **combined diagram** of networks you choose, drawn once with the links between them; the table shows its name and networks. See [Combined diagrams](nerdgram.md#combined-diagrams).
- **Connecting to a NerdGram on another machine** explains NerdGram's host check.

![The NerdGram connection form: name, address, API token, folder, diagram view, and the switches.](images/nerdgram-form.png)

The fields are in [Sending diagrams to NerdGram](nerdgram.md#2-add-the-connection-in-nerdpoll).

**HTTP feeds**: where NerdPoll pushes each network's topology, for any app that accepts an HTTP POST.

- **Add feed**, then **Send now**, **Send test**, **Deliveries**, **Edit**, and **Delete** on each feed. **Delete** asks first, and deletes the feed's delivery log.
- Each row shows only the origin of the feed's address, whether it sends after each scan or only with **Send now**, and its networks. Pills show when it is **Off**, **Signed**, or uses **Plain HTTP**, and the row says when it leaves out stale devices.
- **Send now** sends each of the feed's networks at once; **Send test** sends a small test body that is never retried.
- **Deliveries** lists the newest 50 deliveries, with the network, why it was sent, status, attempts, size, and the answer or error.

![The Add feed form: name, address, signing secret, networks, and the switches.](images/feed-form.png)

See [Push the topology after each scan](integrations.md#push-the-topology-after-each-scan) for the fields, the body, signatures, and retries.

**NetBox**: NetBox instances NerdPoll keeps up to date with devices, interfaces, IP addresses, VLANs, and cables from CDP and LLDP.

- **Add NetBox**, then **Sync now**, **Dry run**, **Test**, **Edit**, and **Delete** on each connection. **Delete** asks first; nothing in NetBox is changed.
- Each row shows NetBox's address and version, whether it syncs after each scan or only with **Sync now**, its networks, and its last sync with its result. Pills show when it is **Off**, **Deletes removed devices**, or uses **Plain HTTP**.
- **Dry run** and **Sync now** open a report: the totals, then a line for each object created, changed, deleted, left in NetBox, in conflict, or refused by NetBox.

![A NetBox dry run: the totals, then a line for each object a sync would create, with its kind, name, and detail.](images/netbox-dry-run.png)

See [NetBox](integrations.md#netbox) for the token, what NerdPoll writes and never touches, and conflicts.

**Webhooks**: who NerdPoll tells about changes.

- **Add webhook**, then **Send test**, **Deliveries**, **Edit**, and **Delete** on each endpoint. **Delete** asks first, and deletes the endpoint's delivery log.
- Each row shows only the origin of the endpoint's address, its format (Slack, Microsoft Teams, or JSON), its events, and its last delivery. Pills show when it is **Off**, **Signed**, or uses **Plain HTTP**.
- **Deliveries** lists the newest 50 deliveries, with status, attempts, and the answer or error.
- See [Webhooks](webhooks.md) for the events, the formats, signatures, and retries.

**MCP server**: lets an assistant such as Claude answer questions from the inventory, with thirteen tools that only read.

- **Off** until you choose **Turn on**. **Turn off** asks first, and ends the sessions open now.
- The card shows the address to connect to, with **Copy**, and a ready-made configuration for Claude Code and one for other clients, each with **Copy**. Both read the token from `NERDPOLL_TOKEN`, so no token is on the page or in a file you commit.
- **The 13 tools** lists what an assistant can ask. Give it a viewer [API token](api.md#api-tokens).
- See [Ask an assistant over MCP](integrations.md#ask-an-assistant-over-mcp).

**Scanning**:

| Setting | Default | What it does |
| --- | --- | --- |
| **Scans at the same time** | 2 | 1 to 8. More scans wait in a queue. |
| **Scan history kept per network** | 50 | 5 to 1000. Older runs and their logs are deleted. |
| **Endpoints kept per device** | 2000 | 100 to 50000. For networks that [collect endpoints](discovery.md#endpoints): a switch with more keeps the first, in port order. |
| **Endpoint retention (days)** | 30 | 1 to 365. An endpoint not seen for this long is deleted after the next completed scan. |
| **Change history (days)** | 90 | 1 to 3650. Changes the scans found are kept this long, then deleted after the next scan. See [Change history](discovery.md#change-history). |
| **Delivery log (days)** | 30 | 1 to 365. Delivered and failed webhook and feed deliveries are kept this long. See [The delivery log](webhooks.md#the-delivery-log). |
| **Let viewers (non-admin users) start and cancel scans** | Off | Viewers still cannot change networks or credentials. |

Choose **Save settings**. The settings take effect at once and are kept in the database.

**Crypto scans**: how hard a [crypto scan](crypto.md) may push, the same every time so the people who watch the network know what to expect: **New connections a second** (20), **Connections open at once** (16), **Connections to one address at once** (2), **Time to answer (ms)** (3000), and **Certificate expiry warning (days)** (30), when a certificate counts as expiring for findings and the overview. **Save crypto limits** saves them. See [Limits and settings](crypto.md#limits-and-settings).

## Cluster

What this NerdPoll is among others: on its own, the master of a cluster, the HA master, or a slave. An administrator makes this one the master, or joins it to a cluster with a token from the master. On the master, the page draws every node with its state, version, address, last contact, the networks it polls, and what it is reading now, warns about a clock that is off or a version that differs, and has **Add a node**, **Rename**, **Remove**, and **Edit**. **High availability** adds an HA master, shows how its copy stands, hands over to it with **Switch over**, and says whether it takes over by itself. On the HA master, the page shows the copy, why it waits, and **Take over**. On a slave it shows the connection to the master, and the menu holds only the pages a slave has. [Webhooks](webhooks.md#events) tell when a node goes offline and when the master changes, and [metrics](monitoring.md#in-a-cluster) count each node's work. See [Distributed nodes](distributed.md).

## Users

**Users** is for administrators: every account, its role, contact details, security state, and last sign-in.

![The Users page: the built-in admin, another administrator, and two viewers, one of whom must change their password, with their 2FA and password states.](images/users.png)

- **Add user** creates an account. **Edit** changes details, role, and **Disabled**; your own role and Disabled, and the built-in admin's, cannot be changed here.
- **Export CSV** downloads every account's name, contact, role, and state, with no password or MFA secret.
- **Unlock** appears for a locked account.
- **Reset password** makes a one-time password, shown once in a banner, signs the user out everywhere, and ends a lockout.
- **Reset 2FA** turns off two-factor sign-in for a user who lost their phone, and signs them out everywhere.
- **Reset password** and **Reset 2FA** are not offered for yourself: use your [profile](#your-profile).
- **Delete** removes the account, and the API tokens it made. It is not offered for the built-in admin or for yourself.
- A user who signs in through single sign-on shows **Single sign-on** instead of their two-factor state, and has no **Reset password**: the identity provider keeps their password.
- **Single sign-on**, under the list, lets people sign in with your identity provider over OpenID Connect, with administrator and viewer groups, **Test**, and the redirect URI to register. See [Single sign-on](users.md#single-sign-on).

Pills show **Built-in**, **Disabled**, **Locked**, **2FA on** or **2FA off**, and **Must change password**. See [Users, roles, and sign-in](users.md#managing-users).

## API tokens

**API tokens** is for administrators: the tokens scripts use to call the [HTTP API](api.md#api-tokens) without a password.

- **Create token** asks for a **Name**, a **Role** (**Viewer: reads**, **Scan: reads, starts and cancels scans**, or **Administrator: reads and changes configuration**), when it **Expires after** (30, 90, 180, or 365 days; 90 by default), and a **Code from your authenticator app**. It is offered only once you have turned on two-factor sign-in on your profile, and a recovery code does not work.
- The token is shown once, with **Copy**. NerdPoll keeps only a hash of it; if it is lost, delete it and make another.
- The list shows each token's name and first 11 characters, its role, who made it and when, when it expires (or **Expired**), and when it was last used, from which address, and how many calls it has made (or **Never used**).
- **Delete** asks first. The token stops working at once.

A token stops working when it expires, is deleted, or when the administrator who made it is disabled, deleted, or no longer an administrator. A token can never reach sign-in, profiles, users, or tokens. See [API tokens](api.md#api-tokens).

A **Viewer** token is enough to read a whole network's devices, interfaces, and links in one call for another tool. See [Using NerdPoll with other tools](integrations.md).

## Audit log

**Audit log** is for administrators: who signed in, and who changed what, newest first.

![The audit log: time, user, action, target, detail, and client address.](images/audit.png)

Each entry has **When**, **User**, **Action** (such as `auth.login`, `network.update`, `scan.start`), **Target**, **Detail**, and the client **Address**. Search by action, user, or target; **Export CSV** downloads every entry the search matches. Secret values are never recorded. The list of what is recorded is in [Audit log](users.md#audit-log).

## Your profile

Open **Profile** from your name at the bottom of the menu.

- **Details**: first name, last name, username, email address, phone number, and notes. **Save details**. The built-in admin's username cannot change.
- **Password**: the current password and the new one twice. Your other sessions are signed out.
- **Two-factor sign-in**: set it up or turn it off. The built-in admin's is always on. See [Two-factor sign-in](users.md#two-factor-sign-in).
- **Sessions**: every browser where you are signed in, with its address and times. **Sign out other sessions** ends all but this one.

## Exports

Every inventory list downloads as a file, with the list's search and filters and every page of it. A CSV file opens in a spreadsheet; a JSON file is for a script. The [API](api.md#routes) serves the same files, so a script with an [API token](#api-tokens) can fetch them too.

| Where | Button | File |
| --- | --- | --- |
| **Devices** | **Export**: devices (CSV or JSON), interfaces, endpoints | `nerdpoll-devices.csv`, `.json`, `nerdpoll-interfaces.csv`, `nerdpoll-endpoints.csv` |
| A device's page | **Export CSV** on Neighbors, Routing peers, Links, VLANs, Interfaces, and Endpoints | `nerdpoll-<device>-<table>.csv`: every row of that table, whatever its filter |
| **Map** | **Download SVG**, **Download JSON** | The drawing, and the topology it is drawn from |
| **Networks** | **Export CSV** | `nerdpoll-networks.csv`: each network's kind, site, targets, exclusions, credentials by name, schedule, last scan, device count, and crypto settings |
| **Scans** | **Export CSV** | `nerdpoll-scans.csv`: every run the network filter matches, newest first |
| **Changes** | **Export CSV** | `nerdpoll-changes.csv` |
| **CBOM** | **Export CSV** on Assets, Migration plan, and History, **Download CBOM**, **Download** on a snapshot | See [CBOM](cbom.md) |
| **Crypto inventory** | **Download CSV** on each list, **Download CBOM** | See [CBOM and CSV exports](crypto.md#cbom-and-csv-exports) |
| **Credentials** (administrators) | **Export CSV** | `nerdpoll-credentials.csv`: names, kinds, an SNMPv3 or SSH user name, SNMPv3 protocols, whether a secret is set, and the networks that use each |
| **Users** (administrators) | **Export CSV** | `nerdpoll-users.csv`: names, contact, role, and state |
| **Audit log** (administrators) | **Export CSV** | `nerdpoll-audit.csv`: every entry the search matches |

No export holds a secret. The credentials file says only whether a secret is set, never the secret, a cloud key, account, or tenant; the users file holds no password, MFA secret, or recovery code.

A cell that starts with `=`, `+`, `-`, `@`, a tab, or a carriage return gets a leading `'`, so a spreadsheet does not run what a device sent as a formula. A file holds at most 100,000 rows. The audit log records each export, with how many rows it held.

## Who can use what

| | Administrator | Viewer |
| --- | --- | --- |
| Dashboard, devices, device details, the map, changes, and their exports | Yes | Yes |
| Crypto inventory: endpoints, SSH servers, certificates, what discovery knows, crypto scans and their logs | Yes | Yes |
| Allow, start, and cancel crypto scans | Yes | No |
| Networks and scans, with their logs | Yes | View |
| Start and cancel scans | Yes | Only if **Settings & outputs** allows it |
| Credentials | Yes | Names and kinds only |
| MIBs: lookup and browse | Yes | Yes |
| MIBs: import and delete | Yes | No |
| Add, change, or delete networks, credentials, devices | Yes | No |
| Settings and outputs (NerdGram connections, HTTP feeds, NetBox, webhooks), users, API tokens, audit log | Yes | No |
| The cluster: see its nodes | Yes | Yes |
| The cluster: make one, join, add, rename, and remove nodes, switch over, and take over | Yes | No |
| Own profile, password, and two-factor sign-in | Yes | Yes |

The server enforces every rule in this table. The menu only hides what a role cannot use.

## See also

- [Getting started](getting-started.md)
- [Discovering networks](discovery.md)
- [Sending diagrams to NerdGram](nerdgram.md)
- [Using NerdPoll with other tools](integrations.md)
- [Users, roles, and sign-in](users.md)
