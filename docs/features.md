# Features

A tour of every screen in NerdPoll, what it shows, and who can use it.

[Back to the documentation index](README.md)

## Contents

- [Landing page and sign-in](#landing-page-and-sign-in)
- [The menu](#the-menu)
  - [The Docs button](#the-docs-button)
  - [Appearance](#appearance)
  - [Small screens](#small-screens)
  - [Questions before an action](#questions-before-an-action)
  - [Times](#times)
  - [Long lists](#long-lists)
- [Dashboard](#dashboard)
  - [Needs attention](#needs-attention)
- [Devices](#devices)
  - [Search, filters, and sorting](#search-filters-and-sorting)
  - [Interfaces and endpoints](#interfaces-and-endpoints)
  - [Unknown hosts](#unknown-hosts)
  - [Export](#export)
- [Device details](#device-details)
  - [What the device is](#what-the-device-is)
  - [What it connects to](#what-it-connects-to)
  - [Interfaces and VLANs](#interfaces-and-vlans)
  - [Configuration, history, and crypto](#configuration-history-and-crypto)
  - [What administrators can change](#what-administrators-can-change)
- [Map](#map)
  - [What the map draws](#what-the-map-draws)
  - [Tables](#tables)
  - [Overlays](#overlays)
  - [Moving around](#moving-around)
  - [Download SVG](#download-svg)
  - [Download JSON](#download-json)
  - [Large networks](#large-networks)
- [Crypto inventory](#crypto-inventory)
- [CBOM](#cbom)
- [Networks](#networks)
  - [The network form](#the-network-form)
  - [Import networks](#import-networks)
- [Scans](#scans)
  - [Scan details](#scan-details)
  - [Scan logs](#scan-logs)
- [Subnets and VLANs](#subnets-and-vlans)
  - [Subnets](#subnets)
  - [VLANs](#vlans)
  - [Duplicate addresses](#duplicate-addresses)
- [Configurations](#configurations)
- [Changes](#changes)
- [Credentials](#credentials)
- [MIBs and vendors](#mibs-and-vendors)
- [Settings and outputs](#settings-and-outputs)
  - [HTTPS](#https)
  - [NerdGram connections](#nerdgram-connections)
  - [HTTP feeds](#http-feeds)
  - [NetBox](#netbox)
  - [Webhooks](#webhooks)
  - [MCP server](#mcp-server)
  - [AI identification](#ai-identification)
  - [Scanning](#scanning)
  - [Device messages](#device-messages)
  - [Crypto scans](#crypto-scans)
- [Cluster](#cluster)
- [Users](#users)
- [API tokens](#api-tokens)
- [Audit log](#audit-log)
- [Your profile](#your-profile)
- [Exports](#exports)
- [Who can use what](#who-can-use-what)

## Landing page and sign-in

Everyone who is not signed in sees the landing page: the sign-in form, and under it what NerdPoll does. That part is the same on every NerdPoll and shows nothing of yours. There is no self-registration. An administrator creates every account, or turns on [single sign-on](users.md#single-sign-on).

![The landing page: the NetworkNerd1337 mascot, the headline, the sign-in form, and the start of the drawing of what NerdPoll reads and feeds.](images/landing.png)

1. Enter your **Username** and **Password**, then **Sign in**.
2. If your account has two-factor sign-in, enter the six-digit **Authentication code** from your app, or one of your recovery codes. Choose **Verify**.
3. If an administrator set a temporary password for you, **Choose a new password** before anything else. The built-in admin does this at its first sign-in too.
4. The built-in admin must use two-factor sign-in. Until it is on, NerdPoll shows **Set up two-factor sign-in** before anything else.

With single sign-on turned on, **Sign in with …** comes first and signs you in through your organization's identity provider. The password form is under it, as **Sign in with password**.

After you sign in, NerdPoll opens the page you asked for, such as a link from an alert, or the dashboard. A session ends by itself after a time. The sign-in page then says `Your session ended. Sign in to go on where you were.`, and signing in brings you back. After **Sign out**, you start at the dashboard.

A failed sign-in always says `Sign-in failed. Check the username and password, or ask an administrator.` It never says which part was wrong. See [Users, roles, and sign-in](users.md).

## The menu

The menu on the left has three sections, and **Settings** under them.

![The menu in the dark theme: Find a device, the sections Workspace, Discovery, and Cryptography, and the appearance switch, Settings, the profile, and Sign out at its foot.](images/dashboard-dark.png)

| Section | Item | What it opens |
| --- | --- | --- |
| **Workspace** | **Dashboard** | Totals, the first page of devices, recent scans, vendors, and each output's last result |
| | **Devices** | The full device inventory |
| | **Map** | A drawing of one network, or all of them together |
| | **Subnets & VLANs** | What is in use: each subnet, VLAN, and duplicate address |
| | **Configurations** | A line in any device's configuration, and the rules they are checked against |
| | **Changes** | What each scan found had changed |
| | **Checks** | Where the network differs from NerdGram's cable maps and IP plans. It shows once a NerdGram connection exists. See [The Checks page](nerdgram.md#the-checks-page). |
| **Discovery** | **Networks** | The networks NerdPoll scans |
| | **Scans** | Every scan, with progress and logs |
| | **Credentials** | SNMP, SSH, gNMI, controller, and cloud credential sets. Viewers see names and kinds only. |
| | **MIBs & vendors** | OID lookup, loaded MIBs, MIB import, vendor identification |
| **Cryptography** | **Crypto inventory** | The TLS, SSH, and certificates crypto scans found, and the crypto discovery already knows |
| | **CBOM** | Every cryptographic asset, the policies, the post-quantum migration plan, its history, and CBOMs from other tools |

The numbers beside **Devices** and **Networks** say how many there are. **Scans** has one while scans run.

- **Find a device**, above the sections, searches the inventory from any page. Type a name, any address, a port description, or a serial number and press Enter. It matches what [the search on Devices](#search-filters-and-sorting) matches.
- **The arrow beside a section's title** turns its names into a row of icons, and back. Point at an icon for its name.
- **The menu's edge** changes its width. Drag it, or select it and press the arrow keys, with Shift for bigger steps. Home, or a double-click, brings back the usual width. The menu takes half the window at most.

This browser remembers the width and what is folded.

At the foot are the appearance switch, **Settings**, your name, which opens [your profile](#your-profile), and **Sign out**.

### The settings pages

**Settings** opens five pages with tabs from one to the next:

| Tab | What it holds | Who sees it |
| --- | --- | --- |
| [**Settings & outputs**](#settings-and-outputs) | HTTPS, NerdGram connections, HTTP feeds, NetBox, webhooks, the MCP server, AI identification, and scan settings | Administrators |
| **Cluster** | This NerdPoll's place among [distributed nodes](distributed.md) | Everyone |
| [**Users**](#users) | User accounts | Administrators |
| [**API tokens**](#api-tokens) | Tokens that let scripts call the API | Administrators |
| [**Audit log**](#audit-log) | Who did what | Administrators |

A viewer or an operator has only **Cluster**, so the menu shows **Cluster** in place of **Settings**.

In a cluster, the menu depends on the node:

- **On a slave** it holds only **Cluster**, **Users**, **API tokens**, and **Audit log**, with no tabs over them.
- **On the HA master** it holds what a viewer has. A line on every page says which master it copies.

### The Docs button

**Docs**, at the top right of every page, opens the guide to that page in a new tab, at the section about it. The page you were on stays as it is. On the dashboard it opens the [documentation index](README.md).

- **The guides come with NerdPoll.** They are those of the version you run, named at the top of the tab with its [code name](releases.md#code-names), and they need no internet access.
- **Links between guides** stay in the tab. A link marked with an arrow leaves NerdPoll and opens a tab of its own.
- **Everyone who is signed in** can read them, on every node of a [cluster](distributed.md).

On a narrow window the button is its icon alone.

### The About button

**About**, beside **Docs**, opens a pop-up that says what is running:

- the version, its [code name](releases.md#code-names), and how NerdPoll was installed
- the commit it was built from, when the build says so
- the version of three.js, when this NerdPoll has it

It also links to the project on GitHub, the releases, bug reports, these guides, and the license.

NerdPoll never checks for a newer version by itself. To see whether there is one, open **Releases** in the pop-up.

On a narrow window the button is its icon alone.

### Appearance

Choose **Light**, **Dark**, or **Auto** (follow the operating system). The choice is kept in this browser and also applies to the landing page.

![Your profile in the dark theme.](images/profile-dark.png)

### Small screens

On a phone or a narrow window the menu folds into a **Menu** button at the top. It closes when you choose a page, tap ✕ or outside it, or press Escape.

A wide table keeps its columns readable and scrolls sideways in its own box.

### Questions before an action

NerdPoll asks first before an action that deletes something or cannot be undone. Examples are **Delete**, **Reset password**, **Cancel scan**, and **Sign out other sessions**.

- The dialog is NerdPoll's own, in the current theme. It says what will happen, and its confirm button repeats the action's name.
- Focus starts on **Cancel**, so pressing Enter alone does nothing.
- **Cancel**, Escape, or ✕ closes it without doing anything. A click outside it does not close it.

### Forms

A form closes on **Cancel**, Escape, or ✕. A click outside it closes it only while you have entered nothing, so a slip of the mouse does not lose what you typed.

### Times

| Where | What it shows |
| --- | --- |
| A list | How long ago, such as `3 min ago` or `in 2 h`. Point at it for the exact time. Anything older than a week shows its date. |
| A detail field, such as **First seen** on a device | The exact time first, then how long ago. |
| Records: the **Audit log**, and a webhook's or feed's **Deliveries** | Exact times. |

### Long lists

Every list that can grow past one screen pages the same way, 10 rows at a time to start. That covers every inventory and configuration list, every tab of **Crypto inventory** and **CBOM**, and each table on a device's page. Under the list:

- **The count**, such as `11–20 of 87`, says which rows are on screen, out of how many.
- **Previous** and **Next** move a page. The numbers between them go straight to a page, with the current one marked.
- **More than seven pages:** the numbers keep the first, the last, and those around the current page, with `…` between.
- **Per page** shows 10 to 100 rows, in steps of 10. A new size starts again at page 1.

Also:

- A list that fits on one page shows none of this.
- A new search or filter starts again at page 1.
- When rows are deleted or a filter narrows the list, a page that no longer exists falls back to the last one.
- For a list that is a page of its own, the address keeps the page and its size (`?page=3&size=20`). A reload, a bookmark, or a shared link opens the same rows.
- On a phone the page numbers give way to `Page 3 of 9`.

## Dashboard

The dashboard greets you by first name. It shows what NerdPoll has found and what it is doing now. It refreshes every 10 seconds.

![The dashboard: device counts, then the discovered-devices table with search and filters.](images/dashboard.png)

The counts at the top. Select one to open the list it counts:

| Count | What it means |
| --- | --- |
| **Devices discovered** | Every device in the inventory. |
| **Answering** | Devices whose status is up. |
| **No management access** | Devices that answer TCP but neither SNMP nor SSH. Amber when not zero. |
| **Unreachable** | Devices that did not answer. Red when not zero. |
| **New in 24 hours** | Devices first found in the last 24 hours. |
| **Networks** | How many networks there are, and how many are scheduled. |
| **Scans running** | Scans in progress now. |

Below them are five sections. Each folds to its title, and this browser remembers which you folded:

- **Needs attention**: what is wrong now, as [below](#needs-attention).
- **Discovered devices**: the same table as [Devices](#devices), 10 rows to a page. **Open device inventory** goes to the full page.
- **Recent scans**: the last eight runs, with their status, how many devices answered, and when. Select one to open it.
- **Vendors and platforms**: how many devices of each. Select one to list its devices.
- **Outputs**: each NerdGram connection, then each HTTP feed, then each NetBox connection. Each shows whether it is on, when it last synced or sent, and how that went. Administrators get **Manage outputs**. With no output yet, it says so and links to **Settings & outputs**.

Before any network exists, a banner says what to do first: add a credential, define a network, then scan. A viewer sees `No networks are defined yet. An administrator sets them up.` instead.

### Needs attention

Each line has a count. Select it to open the list it counts, already filtered:

| Line | What it opens |
| --- | --- |
| Critical and high crypto findings | [Crypto inventory](#crypto-inventory), **Findings** |
| Certificates expired, or within the [expiry warning](crypto.md#certificate-expiry-alerts-and-metrics) | **Crypto inventory**, **Certificates** |
| Devices that presented another SSH host key than the one stored | [Devices](#devices), **SSH host key changed** |
| Differences from the cabling and IP plans | [Checks](nerdgram.md#the-checks-page) |
| Times devices break a [configuration rule](configurations.md#rules) | **Configurations**, **Rules** |
| Stale devices | **Devices**, **Stale** |
| Networks whose last scan failed | [Scans](#scans), **Failed last time** |
| Outputs that failed last time, for administrators | [Settings & outputs](#settings-and-outputs) |
| Suggested names that wait for a decision, for administrators | [Unknown hosts](#unknown-hosts) |

- Only what is above zero shows. With none, the card says `Nothing needs attention.`
- `Not checked: crypto, plans` names what NerdPoll has never looked at. It has nothing to say about those: no crypto scan has finished, or no plan was compared. A finding from discovery, such as SNMP v2c, still shows.
- **Changes since the last scan**, under the card, has the summary of what each network's last scan changed, and opens [Changes](#changes).
- **Unreachable** and **No management access** are among the counts at the top, so the card does not repeat them.
- An administrator can [accept](crypto.md#accept-a-finding) a crypto finding, a difference, or a broken rule that is known. It no longer counts here.
- In a large inventory, a count can be up to half a minute old while a scan runs.

## Devices

**Devices** is the whole inventory: every device NerdPoll has discovered on any network. The table refreshes every 15 seconds, so a running scan fills it as you watch.

![The Devices page: the search, the filters, the Export menu, and the sortable table.](images/devices.png)

| Column | What it shows |
| --- | --- |
| Device | The name, with its role under it. |
| **Management IP** | The address NerdPoll reads it at. |
| **Status** | `up`, `unreachable`, or `no management access` for a device that answers TCP but neither SNMP nor SSH. |
| **Vendor** | The maker. |
| **Platform** | The platform, with the OS version under it. A device read over [gNMI](discovery.md#gnmi-polling) has a `gNMI` tag. |
| **Model** | The model, or, when the device does not report one, the name NerdPoll [knows it by](discovery.md#models) or an imported MIB has for it. |
| **Network** | The network it was found on. Select it to list its devices. |
| **Last seen** | When it last answered. |

A [stale](discovery.md#stale-devices) device's row is dimmed, with a `stale` pill next to its status.

### Search, filters, and sorting

**Search** matches:

- a device's name, host name, management address, role, vendor, platform, OS version, model, serial number, location, and site;
- the name, description, MAC address, or IPv4 or IPv6 address of any of its interfaces, such as a loopback or a circuit ID in a port description;
- the serial number of a part in its [hardware](discovery.md#hardware), such as a module, power supply, or optic;
- the name, serial number, MAC address, or IP address of an [access point](discovery.md#access-points) it manages;
- the name, host name, MAC address, or IP address of a [virtual machine](virtualization.md#virtual-machines) on it;
- an [endpoint's](discovery.md#endpoints) MAC address (in any common form) or IP address. It lists the switch the host is plugged into.

A MAC address matches in any common form, and an IPv6 address in any way of writing it.

When no column shows what matched, a line under the device's name says it: `Loopback0 · 198.51.100.7`. With more than one match, it gives the first and counts the rest.

A device whose name, address, or serial number is exactly what you typed comes first, until you sort by a column.

Under the search, a line says how many [interfaces and endpoints](#interfaces-and-endpoints) the same search finds. Select either to see them.

To narrow and order the list:

- **All networks**, **All sites**, **Any vendor**, **Any platform**, and **Any role** are the [filters pages share](#filters-pages-share). Once you choose a platform, **Any version** lists its OS versions.
- **Any status** takes **Up**, **No management access**, **Unreachable**, **Stale**, or **New in 24 hours**.
- Select a column heading to sort by it. Select it again to reverse. **Last seen** sorts newest first, and IP addresses sort numerically.
- The pager under the table moves between pages and sets how many rows a page shows. See [Long lists](#long-lists).

The address keeps the search, the filters, the page, and its size. A link such as `/devices?search=core1&status=up` opens the list that way.

#### Filters pages share

These filters have the same order, names, and choices on every page that has them:

| Page | Filters |
| --- | --- |
| **Devices** | Network, site, vendor, platform, OS version, and role |
| **Configurations** › **Search** | Network, site, vendor, platform, and role |
| **Interfaces** and **Endpoints**, **Subnets & VLANs**, **Configurations** › **Rules**, **Changes**, **Crypto inventory**, **CBOM**, and **Checks** | Network and site |

- Each lists only values in use. **None** finds the devices with no value set.
- **Clear filters** takes them all away. On **Crypto inventory** and **CBOM**, **Clear network and site** does.
- The address keeps them as `networkId`, `site`, `vendor`, `platform`, `osVersion`, and `role`, with `none` for **None**. A link such as `/devices?platform=IOS+XE&osVersion=17.9.1` opens the list that way.
- Each page's export holds exactly what its filters match.
- A site is a device's. With one chosen, a page leaves out what belongs to no device, such as a crypto endpoint at an address no device holds, or a change whose device was deleted. It says how many.

### Interfaces and endpoints

Two tabs of **Devices** list the ports and the hosts of every device at once:

- **Interfaces:** each port's device, name, description, state, speed, addresses, VRF, VLANs, and port-channel.
- **Endpoints:** each [host learned on an access port](discovery.md#endpoints), with the device, port, VLAN, MAC and IP addresses, [name](#unknown-hosts) or [virtual machine](virtualization.md#virtual-machines), and when it was first and last seen.

To find something:

| Question | What to do |
| --- | --- |
| Which ports are in VLAN 20? | On **Interfaces**, type `20` in **Any VLAN** and press Enter. It lists each access port in the VLAN and each trunk that carries it. |
| Where is this MAC address? | On **Endpoints**, search for it, in any common form. |
| Which ports are down on one switch? | On **Interfaces**, type the switch in **Any device** and choose it, then **Down**. |
| What has been seen lately? | On **Endpoints**, choose **Seen in 24 hours**, **7 days**, or **30 days**. |

Select a column heading to sort by it. A device's name opens its page. **Export CSV** holds every row the filters match.

**Endpoints** says so when no network collects them. An administrator turns on **Collect endpoints** in [the network form](#the-network-form).

### Unknown hosts

**Devices** has a second tab, **Unknown hosts**, for everyone. It lists the hosts NerdPoll knows of and does not poll, with how each was found and where it connects:

- neighbors that polled devices report over CDP or LLDP;
- hosts on switch ports, with the switch, the port, and the VLAN;
- addresses that answer TCP and take no SNMP or SSH sign-in;
- what crypto scans found.

See [Which hosts it lists](ai.md#which-hosts-it-lists) for the details. No device is added for them, and nothing is sent to them.

An administrator says what a host is in one of three ways:

| Way | How | Marked |
| --- | --- | --- |
| **By hand** | **Name this host**: its maker, product, operating system, and type | `named by` and the user |
| **From an IP plan** | **Use this name**, when a checked [IP plan of NerdGram](nerdgram.md#names-for-unknown-hosts) has the address | `from the IP plan` and its name |
| **With AI** | Accept what a model suggests, while [AI identification](ai.md#identify-hosts) is on | `identified by AI` |

- The name shows on the Map, on device pages, in the migration plan, in the topology and feeds, and in NerdGram's diagrams. See [Where accepted names show](ai.md#where-accepted-names-show).
- **Draw identified hosts**, under the list, keeps all of them off the Map, NerdGram's diagrams, and the topology.
- An identified host is still not polled, and never counts as a device. A name says nothing about its cryptography.
- **Forget** and **Correct** are under **Clues** on the host's row. The [audit log](users.md#audit-log) has each name given or forgotten.

### Export

**Export** opens four downloads of the devices the search and filters match. Each holds every page of them, not just the page on screen.

| Choice | File | What it holds |
| --- | --- | --- |
| **Devices**, CSV | `nerdpoll-devices.csv` | One row a device. See the columns below. |
| **Devices**, JSON | `nerdpoll-devices.json` | Every field of each device, as `GET /api/devices` gives it, for a script: `{format, schemaVersion, exportedAt, count, devices}`. |
| **Interfaces**, CSV | `nerdpoll-interfaces.csv` | One row an interface of those devices. See the columns below. |
| **Endpoints**, CSV | `nerdpoll-endpoints.csv` | The hosts learned on those devices' access ports: the device, port, VLAN, MAC, IP addresses, and when each was first and last seen. |

- **Device columns:** `name`, `managementIp`, `status`, `vendor`, `platform`, `osVersion`, `model`, `serial`, `role`, `site`, `networkName`, `sysLocation`, `lastSeenAt`, and `staleSince`. The last is empty when the device is not stale.
- **Interface columns:** the device with its address and network, then the interface:
  - its index, name, description, alias, states, speed, MTU, and MAC;
  - its IPv4 and IPv6 addresses, VRF, port-channel, and switch port.

See [Exports](#exports) for every other list.

## Device details

Select a device for everything NerdPoll knows about it. Some cards show only when they apply.

![A device's page: identity, polling details, neighbors with links to known devices, and interfaces.](images/device-detail.png)

A [stale](discovery.md#stale-devices) device's page opens with `Stale since <time>: it last answered <time>. A scan that reaches it again clears this.`

A device that presents a [different SSH host key](discovery.md#ssh-host-keys) than the one stored has a banner that says since when, and what to check.

**Show on map** opens the [Map](#map) of the device's network with the device in the middle.

### What the device is

**Identity**: sysName, vendor, platform, version, model, serial, sysObjectID (with its MIB name when known), role, site, location, and contact.

**Polling**: the device's network, which opens its devices, and how NerdPoll reads the device.

| Field | What it shows |
| --- | --- |
| **Read by** | `SNMP`, `SSH only (no SNMP answer)` for a device found by SSH discovery, `gNMI (OpenConfig)` for one read over [gNMI](discovery.md#gnmi-polling), `UniFi controller`, `Meraki dashboard`, `Juniper Mist`, `Aruba Central`, or `Catalyst Center` for one read through its [controller](controllers.md), `vCenter` or `Proxmox VE` for a [virtualization host](virtualization.md), `AWS`, `Azure`, or `GCP`. In a [cluster](distributed.md), also the node that read it. |
| Version and credential | The SNMP version and credential that answered. For a device read over gNMI, **gNMI** and the gNMI credential instead. |
| Controller | For a device read through a controller: its site there, its Meraki network, its vCenter datacenter, or its Proxmox VE cluster, and the MAC address the controller knows it by. |
| Times | Uptime, and when the device was first seen, last answered, and last polled. |
| SSH host key | The pinned key. |
| **TCP** | For a device with **no management access**: the ports that answered the [TCP probe](discovery.md#reachability), such as `22 open, 830 open`. |
| **sysDescr** | Opens the device's full description. |

**Hardware**, when the device's ENTITY-MIB, or OpenConfig over gNMI, lists any: its chassis, modules, power supplies, fans, and optics as a tree. Each part is under the one it sits in.

- Each part shows its model, maker, serial number, revisions (`HW`, `FW`, `SW`), whether it is field-replaceable, and when NerdPoll first saw it.
- The heading counts each kind, such as `1 chassis · 2 modules · 2 power supplies · 4 optics`.
- Choose one kind, or filter by name, model, or serial number. **Export CSV** downloads every part.
- See [Hardware](discovery.md#hardware).

**Cloud**, for a resource read from a cloud account: its resource ID, account, region, and what the provider reports about it, such as a VPC's CIDR blocks or a gateway's state. A VPC also lists its routes. See [Reading cloud accounts](cloud.md).

### What it connects to

**Neighbors** lists the CDP and LLDP neighbors.

- Each has the local and remote interfaces, the neighbor's address and platform, and how it was learned (`LLDP · SNMP`, `CDP · SSH`, and so on).
- A neighbor that NerdPoll also polled links to its page.
- An address NerdPoll found itself, because the neighbor reported none, says `found by ARP` or `found by DNS`.
- An access point has the name, model, and serial number its wireless controller gives, and a link to the controller.
- A [virtual machine](virtualization.md#virtual-machines) has its name, and a link to its host.

**Access points**, on a wireless controller: each access point it manages, with its status, model, serial number, address, MAC address, version, and location.

- The card says how many are down.
- **Filter access points** matches any of those. **Export CSV** downloads every access point.
- See [Access points](discovery.md#access-points).

**Virtual machines**, on a [virtualization host](virtualization.md): each virtual machine and container on it, with its state, system, addresses, MAC addresses, network, and VLAN.

- The card says how many are off.
- **Filter virtual machines** matches any of those. **Export CSV** downloads every one.

**Redundancy**, on a gateway that shares an address over HSRP or VRRP, or a firewall in a pair:

- Each group has its protocol and number, interface, shared address, and priority.
- **This device** says whether it is active or standby.
- **Other members** names the others and what they do, linked when NerdPoll polls them. When a firewall does not say which device its peer is, the card says so.
- See [Redundancy](discovery.md#redundancy).

**IPsec tunnels**, on a router or a firewall that has site-to-site VPNs: each tunnel with its far end, linked when NerdPoll polls it, whether it is up, and the algorithms it runs with, as far as the device says. A weak one is marked. See [IPsec tunnels](discovery.md#ipsec-tunnels).

**Routing peers** lists OSPF neighbors (OSPFv2 and OSPFv3), BGP peers over IPv4 and IPv6, and EIGRP and IS-IS neighbors.

| Column | What it shows |
| --- | --- |
| Local interface | The interface the session is on. |
| Neighbor address | Linked when NerdPoll polled the neighbor, or when a [hybrid link](cloud.md#hybrid-links) joins it to a cloud gateway. A link-local address is marked `link-local`. |
| VRF | Shown when any peer is in one. |
| Router ID | For a neighbor with no address of its own, linked to the router that has that ID. For IS-IS, the system ID. |
| **Own router ID** | The device's own, shown when any session reports one. |
| AS and state | The neighbor's AS (for EIGRP, the AS both share), and whether the session is up or down. |
| Learned by | SNMP, SSH, gNMI, AWS, Azure, or GCP. |

Cloud gateways and routers list their BGP sessions here too:

- **AWS**: VPN tunnels and Direct Connect interfaces.
- **Azure**: IPsec connections and ExpressRoute peerings.
- **GCP**: Cloud Router peers.

**Links** lists the lines NerdGram draws for this device, with the interface at each end and the label.

- They are cloud, CDP, and LLDP links, and inferred routing (OSPF, OSPFv3, BGP, EIGRP, and IS-IS) and shared-subnet links. See [Links](discovery.md#links).
- A port-channel is one link labeled `LAG, <n> members`, with its member ports listed under each end.
- Two interfaces in different VRFs are never linked. See [VRFs](discovery.md#vrfs).
- A VPN tunnel or circuit to a router NerdPoll polls in another network links to that router's page, and the router's page links back. See [Hybrid links](cloud.md#hybrid-links).

![A router's routing peers (three BGP, one OSPF, and one OSPFv3 neighbor) and the start of its links: two cloud IPsec tunnels to a transit gateway, then LLDP links.](images/device-links.png)

**VPN tunnels, checked from both ends** is on a cloud gateway's page and on the page of the router at the other end. See [VPNs checked from both ends](crypto.md#vpns-checked-from-both-ends).

**Endpoints**, on a switch in a network that collects them: each host learned on an access port. See [Endpoints](discovery.md#endpoints).

- Each row has the port, VLAN, MAC, IP address, and when it was last seen (first seen on hover).
- **Filter endpoints** matches a port, a VLAN, part of a MAC in any form, or an IP address.

**In NerdGram** shows when a NerdGram connection that is on draws the device's network. **Look up in NerdGram** asks it three things:

- **Where the device sits** in its rack elevations: rack, U, face, model, serial, status, and power feeds. A `NerdPoll read …` flag shows where the model or serial differs.
- **What depends on it**, from NerdGram's impact report: devices that lose a connection, circuits, cables, addresses, and documents to check.
- **Which documents** name the device or hold its management address.

An administrator gets links into NerdGram. See [NerdGram facts on a device page](nerdgram.md#nerdgram-facts-on-a-device-page).

### Interfaces and VLANs

**Interfaces** lists each interface's index, name, description, status, speed, IPv4 and IPv6 addresses, and MAC. **Only up or addressed** hides the rest. More columns show when they apply:

| Column | When it shows, and what it says |
| --- | --- |
| VRF | When any interface has one. For a VPC, each subnet is an interface whose VRF is the VPC. |
| Port-channel | When the device has any: each member's port-channel, and each port-channel's member count. |
| VLANs | On a switch: each port's VLANs, such as `Access 10 (USERS)` or `Trunk 10,20 · native 1 (default)`. |
| **Cabling** | When a NerdGram diagram that draws the device's network was [checked against a cable map](nerdgram.md#cabling-checked-against-neighbors). |

**Cabling** marks each port that does not match the map, with NerdGram's message on hover:

- `Other device`, `Other port`, or `Not in map`: the neighbor differs from the map.
- `Not seen`: the map cables the port, but NerdPoll sees nothing there.

When a diagram was [checked against an IP and VLAN plan](nerdgram.md#ip-and-vlan-plans-checked-against-what-is-in-use), the card also lists each way the device differs from the plan:

- addresses: `Not planned`, `Other VRF`, `Prefix length`, `Gateway`, `Duplicate`, and `Host moved`;
- VLANs: `VLAN not planned` and `VLAN name`.

**VLANs**, on a switch, lists each VLAN with its name, its access ports, and the trunks that carry it. See [VLANs](discovery.md#vlans).

### Configuration, history, and crypto

**Configuration**, in a network that backs up configurations, holds the device's [configuration backups](discovery.md#configuration-backups), newest first.

- Each has when it was taken, its lines, and how many lines it changed (`+3 −1`, or `first backup`).
- The selected backup shows with numbered lines and every secret it recognizes as `<masked>`.
- **Compare** puts two backups side by side. Each removed line is in red beside the line added in its place in green, with three lines around each change. The page's address keeps the comparison, so it can be bookmarked or shared.
- **Rules broken**, above the backups, lists each [configuration rule](configurations.md#rules) the device breaks, and why. It shows only when there are any.
- An administrator's **Download** saves a backup as the device printed it, secrets included. It asks for confirmation, and the audit log records it.

**History** shows the device's 10 most recent changes, its own and those of links that reach it. **All changes** opens them all on [Changes](#changes).

**Cryptography** shows once a crypto scan has found a port at the device's address, or discovery knows something of its crypto. See [On a device's page](crypto.md#on-a-devices-page).

### What administrators can change

- **Edit role & site**. The role sets the device's shape in NerdGram. Suggestions are router, switch, firewall, wireless, server, phone, and host, or type your own. A later scan keeps what you set.
- **Forget host key**, when a device's SSH host key changed for a known reason. See [SSH](discovery.md#ssh-neighbor-collection).
- **Delete** the device. It comes back if a later scan finds it again.

## Map

**Map** draws your networks as NerdPoll found them. It uses the same [topology export](integrations.md#read-the-topology) scripts read, so it needs no NerdGram. It is view only: to lay out, edit, and share diagrams, see [Sending diagrams to NerdGram](nerdgram.md).

![The Map with every network together: the AWS gateways in the top layer, the WAN routers below them joined to the transit gateway by IPsec tunnels, dashed OSPF and BGP links between the routers, and switches and load balancers in the layers underneath.](images/map.png)

- **Network:** choose one, or **All networks** to draw every network in one picture with the [hybrid links](cloud.md#hybrid-links) between them. That takes the first 200 networks, by name.
- **Site** narrows it to one site's devices.
- **Show stale devices**, on by default, draws [stale](discovery.md#stale-devices) devices. Turn it off to leave them out.
- **Show identified hosts** is there when [identified hosts](#unknown-hosts) are on switch ports. Turn it off to leave them out.
- **A link from a device's page** (**Show on map**) opens the map with the device in the middle and a ring around it. When the device is not drawn, a message says why, such as a stale device while those are left out.
- **Select a device** to open its page. A neighbor NerdPoll did not poll has no page, so it opens nothing.

The address keeps what you chose, so a link to the map opens the same view. The summary above the drawing counts the devices, the neighbors at the edge, and the links, with how many are inferred. The legend under it says what each mark means.

### What the map draws

**Layers.** Each device is in a layer by its role:

| Layer | What is in it |
| --- | --- |
| **Cloud and WAN** | Cloud gateways and routers |
| **Core** | Routers and firewalls |
| **Distribution** | Switches linked to the core |
| **Access** | Other switches, and wireless |
| **Endpoints** | Servers, load balancers, and UPSes and PDUs, drawn with a bolt |

- A role you set yourself to `wan`, `core`, `distribution`, or `access` puts the device in that layer.
- A device with no role sits under the device it links to, or in **Access** when it links to nothing.
- Each group of linked devices is laid out on its own, side by side. A lab, a branch, and a cloud account do not tangle.
- The layout comes only from the devices and links, so the same network looks the same every time.

**Devices.** Each has its name, a status badge, and an icon for its role: router, switch, firewall, wireless, server, power, cloud gateway, or unknown. The badge's shape says the status as well as its colour. Hover for the role and full status.

| Mark | What it means |
| --- | --- |
| A tick | **up** |
| `!`, and `no access` under its name | **no management access** |
| A cross | **unreachable** |
| A dashed outline, and `stale` under its name | [Stale](discovery.md#stale-devices) |
| Grey, with `not polled` | A neighbor NerdPoll did not poll |
| Grey, with `AI` | A host nobody polls, [identified by AI](ai.md#where-accepted-names-show) and accepted by a person. The name it was given is under it |
| Grey, with `ID` | The same, [named by hand or from an IP plan](#unknown-hosts) |
| `other network` | A device of a network not drawn, such as a cloud gateway at the end of a tunnel |
| `HSRP active`, `HA standby`, and the like | What the device does in its gateway groups, firewall pair, or MLAG pair: see [Redundancy](discovery.md#redundancy) |

**Links** follow the rule in [Links](discovery.md#links):

- CDP, LLDP, IPsec tunnel, and cloud links are solid. Routing and shared-subnet links are dashed, as inferred. So is the line from a switch port to an identified host.
- A port-channel is one thicker line. Two links between the same devices curve apart.
- A red cross near one end of a link means that the switch there blocks it: see [Spanning tree](discovery.md#spanning-tree).
- Hover over a link for both ends' interfaces and its label.

### Tables

**Tables** shows the same devices and links as two tables. It is the map's text alternative for a screen reader, and a quick way to find one device.

- **Devices:** each one's role, site, and status, and whether it is active or standby in a group.
- **Links:** each one's ends, how NerdPoll knows of it, and whether it is drawn solid or dashed.
- **With an overlay on**, each table gains the overlay's column, and the tables list removed devices and lost links too.

### Overlays

**Overlay** colours the same drawing by what changed, by what crypto scans found, or by how it differs from NerdGram's plans. Nothing moves: the layout is the plain map's.

- Each mark is a ring, a badge with a sign or a letter, and a colour, so it never relies on colour alone. A legend above the status legend shows each one.
- The address keeps the overlay and its window (`/map?overlay=changes&since=7d`), so a link opens the same view.

![The Map of the HQ network with the Crypto overlay: each device ringed and badged by its worst crypto finding, H in orange for high on the routers and switches, C in dark red for critical on the UPS, a PQ tag on the post-quantum ready firewall, with the Crypto legend above the status legend, and core1's findings listed under the map.](images/map-overlays.png)

#### Changes on the map

**Changes** marks what [change history](discovery.md#change-history) recorded in a window you choose:

- **Since the last scan**: each network's most recent finished scan, and what crypto scans and checks found since it started, as on the [Changes](#changes) page.
- **Last 24 hours** or **Last 7 days**.
- **Since a date**: from midnight UTC that day.

| What happened | How it is drawn |
| --- | --- |
| A device was found, or moved in from another network | **new**: `+`, green ring |
| A device had any other change | **changed**: `Δ`, orange ring |
| A device did not change | Faded |
| A link was gained between two devices NerdPoll knew before | A heavy green line. Every link of a new device is new with it. |
| A link was lost between two devices still drawn | A dotted red line, where the link was |
| A link was lost to a neighbor NerdPoll did not poll | Not drawn, as it has no far end. The device's list names it. |
| A device was [removed](discovery.md#stale-devices) for age | A dashed ghost with `−`, on a row of its own under the map, **Removed** |

- A removed device stands alone, because NerdPoll no longer holds its links. It is not drawn when a device of that name is back.
- With a site chosen, removed devices are left out: a removed device has no site.
- The summary counts each. It also says when a window held more than 20,000 changes and the oldest were left out.

#### Crypto on the map

**Crypto** marks each device by its worst [crypto finding](crypto.md#findings-and-post-quantum-readiness):

| Badge | Meaning |
| --- | --- |
| **C** | Critical |
| **H** | High |
| **M** | Medium |
| **L** | Low |
| **✓** | Scanned, with no findings |
| **?** | No crypto scan of any of its addresses, and no finding |
| **PQ** tag | Every key exchange a crypto scan agreed with the device was post-quantum (ML-KEM) |

- What discovery knows counts even without a crypto scan. A device read over SNMP v2c has the `snmp-unprotected` finding, and its hover text says `known from discovery, no crypto scan`.
- A crypto scan's endpoint belongs to the device that holds its address, on any interface. See [Which device an address belongs to](crypto.md#which-device-an-address-belongs-to).
- An address that several devices hold marks none of them.

#### Plans on the map

**Plans** marks each device by how many times it differs from NerdGram's cable maps and IP plans, as the [Checks](nerdgram.md#the-checks-page) page counts them. It shows once NerdGram holds a diagram of a network on the map.

| Mark | Meaning |
| --- | --- |
| A number, orange ring | How many differences the device has |
| **✓**, green ring | Checked, and as planned |
| **?**, dotted ring | Its network was not checked against a plan |
| A heavy orange line of dashes and dots | The cabling of a port on this link differs from the cable map. Point at it for what differs. |

A difference that names no device, such as a gateway no interface holds, is in the summary above the map.

#### Select a device with an overlay on

**With an overlay on, a click on a device lists what the overlay found for it** instead of opening its page. Enter does the same from the keyboard.

- **Changes** lists the newest 20 in the window, newest first, with **Open in Changes**.
- **Crypto** lists the first 20 findings, with **Open in the crypto inventory**.
- **Plans** lists the first 20 differences, with **Open in Checks**.
- **Open the device page** goes to the device. **Close** closes the list.

### Moving around

| To | Mouse or touch | Keyboard (the drawing focused) |
| --- | --- | --- |
| Move | Drag | Arrow keys |
| Zoom | Wheel, or pinch | `+` and `-`, or **Zoom in** and **Zoom out** |
| See it all | **Fit to screen** | `0` |
| Open a device (list it, with an overlay) | Click it | Tab to it, then Enter |

### Download SVG

**Download SVG**, in the map view (not in **Tables**), saves the whole drawing, whatever part is on screen.

| What is drawn | File |
| --- | --- |
| One network | `nerdpoll-map-<network>.svg` |
| One network and a site | `nerdpoll-map-<network>-<site>.svg` |
| Every network | `nerdpoll-map-all-networks.svg` |

- The file stands alone. It carries its own light colours and dashed lines, and has no script or link. It opens in a browser or a drawing app and can go into a document.
- It draws its legend under the map, so the file explains itself.
- With an overlay on, it keeps the overlay's marks, and the overlay's keys come first in the legend. Its title names the overlay and window, such as `NerdPoll map: Changes, changes last 7 days`.

### Download JSON

**Download JSON** saves the [topology document](integrations.md#read-the-topology) the map is drawn from, as `nerdpoll-topology-<network>.json`. It shows once there is a device to draw.

- It holds every device, interface, and link of the network chosen, or of every network, whatever site is chosen.
- With **Show stale devices** off, it leaves them out too.

### Large networks

The map draws up to 500 devices at once. Over that it draws nothing and asks you to choose one network or a site. **Devices** lists every device whatever the count. A layer with many devices wraps onto several rows.

## Crypto inventory

**Crypto inventory** lists the cryptography your network's addresses offer, and what discovery already knows about it. [Crypto inventory](crypto.md) says what a crypto scan sends, how to tell your security team, and every limit.

A crypto scan is never part of a discovery scan. An administrator allows it per network, confirms they are authorized to, and starts it from **Networks** with **Crypto scan**.

![Crypto inventory: findings by severity, then TLS, SSH, and STARTTLS cards for every network, each card counting what it opens: TLS versions, post-quantum key exchange, certificates, SSH algorithms and host keys, and which mail, file, chat, directory, database, and Remote Desktop ports upgrade to TLS and which stay in plain text](images/crypto.png)

What it finds:

- **TLS**: each port's versions, cipher suites, key exchange groups (post-quantum ones marked **PQ**), ALPN, certificate chain, and whether the chain verifies.
- **SSH**: each server's software, algorithms (legacy ones in red), and host keys.
- **STARTTLS**: which mail, file, chat, directory, database, and Remote Desktop services switch to TLS, and which stay in plain text.
- **VPN gateways, DTLS, and QUIC**, on networks that also ask for UDP: what each gateway takes in IKE (IKEv2 and IKEv1, every transform, and ML-KEM), and what DTLS and QUIC services offer. QUIC is HTTP/3, DNS over QUIC, and SMB over QUIC.
- **Cloud VPN tunnels**, each checked against the gateway at its other end.
- **From discovery**: SNMP, pinned SSH keys, and cloud VPN tunnels.

The **Overview** at the top is for one network or all. Each card opens what it counts:

| Group | What it counts |
| --- | --- |
| **Findings** | Critical, high, medium, and low, over a bar split by severity. |
| TLS | Endpoints, post-quantum key exchange with a bar for its share, TLS 1.3, and SSL 3.0, TLS 1.0, or 1.1. Certificates that are expired, expire within the warning window (30 days by default), or are self-signed. Endpoints that do not verify. |
| SSH | Endpoints, post-quantum key exchange, legacy algorithms, and host keys. |
| STARTTLS | Ports, those that upgrade to TLS, and those left in plain text, in red. |
| **VPN, DTLS, and QUIC** | Once a network asks for UDP: IKE endpoints, post-quantum IKE, gateways that still take IKEv1, and DTLS and QUIC endpoints. |
| **Post-quantum readiness** | The share of endpoints with post-quantum key exchange, and each certificate and SSH host key type, classical or post-quantum. |

Under it are the tabs. Most have filters and a search, and **Details** on each row:

| Tab | What it lists |
| --- | --- |
| **Findings**, the first | Every rule an endpoint, certificate, or device breaks, most severe first. There are 36 rules, each with its severity. **Why and what to do** gives the reason, the fix, and the source (an RFC, a NIST publication, or a CVE). See [Findings](crypto.md#findings-and-post-quantum-readiness). |
| **Endpoints** | One row per open port. Pills mark STARTTLS and UDP ports. **Details** shows every version, group, and suite, and the chain, each certificate with **Download PEM**. See [Endpoints](crypto.md#endpoints). |
| **SSH** | One row per SSH server: its software, **Post-quantum** or **Classical only** key exchange, legacy algorithms, and host keys, with **Pinned** on the key discovery pinned. See [The SSH tab](crypto.md#the-ssh-tab). |
| **VPN (IKE)** | One row per IKE endpoint on UDP 500 or 4500: its IKE versions, the proposal it chose, and the transforms it takes. **Cloud tunnels**, beside it, compares each cloud tunnel with its gateway, and **Device tunnels** lists the [tunnels between your own devices](crypto.md#tunnels-between-devices). |
| **Certificates** | Each certificate once, soonest expiry first, with weak keys and SHA-1 signatures in red. **Download** saves it as PEM. See [Certificates](crypto.md#certificates). |
| **From discovery** | Without a crypto scan: SNMP versions and protocols, pinned SSH host keys, and the IPsec tunnels of clouds and devices. Each is rated **Current**, **Weak**, **Unprotected**, or **Noted**. No secret is shown. |
| **Crypto scans** | Every crypto scan with its ports, progress, and log, and who started it (**Scheduled** for its schedule). [What changed](crypto.md#what-changed) counts what differs from the scan before. **Log** lists each change. |

- **Pills on Endpoints:** `STARTTLS · SMTP` in green switched to TLS, and `Plain text · POP3` in red did not. `UDP · DTLS`, `UDP · QUIC`, and `UDP · IKE` are in teal, with the address ending `/udp`. **Details** of a STARTTLS port shows exactly what NerdPoll sent before TLS.
- **Cloud tunnels** covers AWS, Azure, and Google Cloud IPsec tunnels. It shows the IKE policy the cloud side asks for (configured, or the provider's defaults) against what the gateway takes. Where their versions, proposals, or ML-KEM do not meet, it is a finding. See [VPNs checked from both ends](crypto.md#vpns-checked-from-both-ends) and [UDP: IKE, DTLS, and QUIC](crypto.md#udp-ike-dtls-and-quic).
- **Changes on Crypto scans** read like `1 new`, `1 gone`, `1 certificate`. An administrator can **Cancel scan**.

To take it elsewhere:

- **Download CBOM** saves the inventory of one network or all as a [CycloneDX 1.7 CBOM](crypto.md#cbom) (or 1.6), for tools that track cryptography.
- **Export CSV**, on the Endpoints, Certificates, and Findings tabs, saves the rows their filters match.
- A [webhook](crypto.md#certificate-expiry-alerts-and-metrics) tells you when a certificate comes within the warning or expires.
- The [metrics](monitoring.md#metrics) carry each certificate's expiry and the findings by severity.

## CBOM

**CBOM** is the cryptography bill of materials of what crypto scans found, and of what you import from other tools. [CBOM](cbom.md) explains each part.

| Tab | What it shows |
| --- | --- |
| **Assets** | Each protocol, certificate, key, and algorithm once, the broken ones first, with its quantum status, strength, and places. |
| **Policies** | Every endpoint against NIST's transition and CNSA 2.0, today and at the start of 2031 and 2036, and against rules an administrator sets. Each endpoint that fails says what it lacks or what to turn off. |
| **Migration plan** | What each endpoint has to do to be post-quantum, in order and by when. It also says which are exposed to someone who records traffic today, and which model and software version to upgrade first. |
| **History** | A snapshot after every crypto scan, the trend, and what changed between any two snapshots, or one and now. |
| **Unknown hosts** | While [AI identification](ai.md) is on: the hosts crypto scans found and NerdPoll does not poll, what a model suggests each one is, and why. An administrator accepts, corrects, or rejects it. |
| **Imported** | CBOMs that scanners of source code, containers, or binaries made. Their assets join the network's, held to the same policies. |

- **Details** on an asset says what depends on it and what each policy says of it. For an algorithm, it names the endpoints that would stop if you turned it off.
- **Your own rules** can set the oldest TLS version, the smallest RSA key, the longest certificate, post-quantum key exchange, and banned algorithms.
- **The trend** follows post-quantum key exchange, the policy, and broken assets.
- **Download CBOM** saves CycloneDX 1.7 or 1.6, with or without the imported CBOMs. **Export CSV** saves the assets, the plan, or the changes as filtered.
- A [webhook](cbom.md#told-when-it-gets-worse) tells you when a scan finds weaker cryptography than the one before.

An administrator sets the rules, each network's priority, and how long its data must stay secret, and can keep a snapshot under a label.

## Networks

**Networks** lists the address ranges, controllers, and cloud accounts NerdPoll scans.

![The Networks page with four networks, one of them in AWS, with their schedules, device counts, and last scans.](images/networks.png)

Each row shows the network's site and description, targets, schedule, device count, and last scan. Select the device count to list those devices. It also shows, when they apply:

- **Crypto scans allowed**, and the crypto scan schedule under the discovery schedule.
- **NetBox**, on a network made from a NetBox site.
- Which nodes poll it, on the master of a [cluster](distributed.md). It says **No node polls it** when the only one was removed.
- **NerdGram**, for administrators: how the network's diagram was last sent. See [What NerdPoll has sent](nerdgram.md#what-nerdpoll-has-sent).

What you can do:

- **Scan now** starts a scan and opens it. If that network is already scanning, you go to the running scan instead.
- **Crypto scan** (administrators) shows once crypto scans are allowed on the network. See [Run a crypto scan](crypto.md#run-a-crypto-scan).
- **Export CSV** downloads every network as `nerdpoll-networks.csv`, credentials by name (see [Exports](#exports)).
- **Add network**, **Edit**, and **Delete** are for administrators. Deleting a network stops its scan if one is running. Its devices stay in the inventory, without a network.
- **Import** (administrators) adds or updates many networks at once. See [Import networks](#import-networks).

### The network form

A network's **Kind** cannot change once saved:

| Kind | What the form asks for | More |
| --- | --- | --- |
| **Devices (SNMP and SSH)** | Targets, credentials, and how to read the devices, as below | [Discovering networks](discovery.md#2-define-a-network) |
| **UniFi console** | A **UniFi credential**, optional **Sites** (empty reads every one), and whether to **Collect endpoints** | [Add a UniFi network](controllers.md#add-a-unifi-network) |
| **Meraki organizations** | A **Meraki credential**, optional **Organizations and networks** (empty reads every one the key can read), and whether to **Collect endpoints** | [Add a Meraki network](controllers.md#add-a-meraki-network) |
| **Juniper Mist organizations** | A **Juniper Mist credential**, optional **Organizations and sites** (empty reads every one the token can read), and whether to **Collect endpoints** | [Add a Mist network](controllers.md#add-a-mist-network) |
| **Aruba Central account** | An **Aruba Central credential**, optional **Sites** (empty reads every one), and whether to **Collect endpoints** | [Add an Aruba Central network](controllers.md#add-an-aruba-central-network) |
| **Cisco Catalyst Center** | A **Catalyst Center credential**, optional **Sites** (empty reads every one), and whether to **Collect endpoints** | [Add a Catalyst Center network](controllers.md#add-a-catalyst-center-network) |
| **VMware vCenter** | A **vCenter credential**, and optional **Datacenters** (empty reads every one) | [Add a vCenter network](virtualization.md#add-a-vcenter-network) |
| **Proxmox VE** | A **Proxmox VE credential**, and optional **Nodes** (empty reads every one) | [Add a Proxmox VE network](virtualization.md#add-a-proxmox-ve-network) |
| **AWS account** | An **AWS credential**, the **Regions** to read, and whether to **Include EC2 instances** | [Add an AWS network](cloud.md#3-add-an-aws-network) |
| **Azure subscriptions** | An **Azure credential**, optional **Subscriptions** (empty reads every one the credential can read), and whether to **Include virtual machines** | [Add an Azure network](cloud.md#azure-3-add-an-azure-network) |
| **GCP projects** | A **GCP credential**, the **Projects** to read, and whether to **Include VM instances** | [Add a GCP network](cloud.md#gcp-3-add-a-gcp-network) |

For a network of devices, the form has:

- the targets and exclusions, the SNMP credentials to try, and SNMP timing;
- SSH neighbor collection and SSH discovery;
- [gNMI](discovery.md#gnmi-polling): never, for devices that do not answer SNMP, or first, with the port and the gNMI credentials;
- neighbor crawling, and [endpoints](discovery.md#endpoints);
- [configuration backups](discovery.md#configuration-backups), which need an SSH credential;
- [device messages](discovery.md#device-messages): whether a trap or a syslog message starts a scan of the device that sent it;
- the schedule;
- **Polled by**, on the master of a cluster: one node, several that share the addresses, or every node. They run the network's crypto scans too. See [Choose which nodes poll a network](distributed.md#choose-which-nodes-poll-a-network).

As you type targets, it shows how many addresses they add up to, and how long a scan takes at most when nothing answers. Every field is explained in [Discovering networks](discovery.md#2-define-a-network).

![The network form: name, site, description, targets, exclusions, and the SNMP credentials to try.](images/network-form.png)

![The rest of the network form: SSH neighbor collection and SSH discovery, gNMI, and the neighbor crawl with its scope.](images/network-form-options.png)

**Stale devices** is on every kind of network. See [Stale devices](discovery.md#stale-devices).

- **Stale after (days)** and **Remove after (days)**. The second has a warning, since a scan then deletes devices.
- **Leave stale devices out of outputs** covers NerdGram diagrams and HTTP feeds. A NetBox sync leaves them as NetBox has them.

**Crypto inventory** is where an administrator [allows crypto scans](crypto.md#allow-crypto-scans-of-a-network) of a network of devices. It then also has:

- **The ports** a crypto scan tries: **Default**, **Extended**, **Custom**, or **All ports**. See [Choose the ports](crypto.md#choose-the-ports).
- **Also probe UDP**, off by default, for [IKE, DTLS, and QUIC](crypto.md#udp-ike-dtls-and-quic). VPN gateways log each probe, so tell the people who run them first.
- **An estimate**, before you save, of what a crypto scan of every target address would send: addresses, ports, connections, UDP datagrams, and time. It warns before All ports or a wide custom range.
- **A schedule** of its own, apart from discovery. See [Scheduled crypto scans](crypto.md#scheduled-crypto-scans).

### Import networks

**Import** on **Networks** reads networks of devices from a **CSV file** or from **NetBox**. It is for administrators.

1. Choose the source, and fill in what it needs (below).
2. Choose **Preview**. It lists each row with what Import would do, and creates nothing.
3. Choose **Import N networks**. It creates the new rows and changes the updates. A row with an error is left out, and the others are still imported.

Each row of the preview is one of these:

| What happens | Meaning |
| --- | --- |
| **New** | No network has this name: Import creates it. |
| **Update** | A network has this name (in any case) or, from NetBox, was made from this site. Import changes what the preview lists under it, such as `targets: +192.0.2.224/27`. |
| **Unchanged** | The network already has everything the row says. |
| **Skipped** | From NetBox, a site with no prefix to scan. |
| **Error** | The row cannot be imported, and the reason says why. |

A row passes the network form's own checks:

- It has a name, and targets that can be read. If not: `targets: 203.0.113.300 is not a valid address, range, or CIDR block.`
- It has at least one SNMP credential, or SSH discovery with an SSH credential. A name NerdPoll does not know gives `snmp_credentials: No credential is named "Lab v4". Add it under Credentials first.`
- No target overlaps another network's, or an earlier row's. If one does: `targets: 192.0.2.100 overlaps 192.0.2.0/25 of the network HQ.`

Import never deletes a network. It never changes a network's kind, crypto settings, or anything the file has no column for. Each import writes `network.import` to the audit log, with how many networks it created and updated.

#### From a CSV file

Choose a file or paste the text. **Download template** gives a file to start from. A file holds at most 1,000 rows and 1 MB.

| Column | What it holds |
| --- | --- |
| `name` | Needed. The network's name. A network of that name is updated. |
| `site`, `description` | As on the form. |
| `targets`, `exclusions` | Addresses, ranges, blocks, or host names, one after another. Separate them with spaces, `;`, `,`, or line breaks in a quoted field. |
| `snmp_credentials`, `ssh_credentials` | Credential names as **Credentials** lists them, tried in the order given, with `;` between two. |
| `schedule` | `off`, minutes (`90`), or `30m`, `6h`, `1d`, `hourly`, `daily`, `weekly`: from 15 minutes to 30 days. |

- **Header:** it names the columns, in any order and any case. `snmp_credentials`, `SNMP credentials`, and `snmpCredentials` are one column.
- **Quoting:** a field with a comma, a quote, or a line break goes in double quotes, with each quote in it doubled, as a spreadsheet saves it.
- **SSH credentials** read neighbors, as on the form. SSH discovery stays as the network has it, off for a new one.
- **An update** changes only the columns the file has. A file of `name,targets` changes targets alone.
- **The networks [export](#exports)** is a file Import reads too. Its `scheduleEnabled` and `scheduleMinutes` columns set the schedule. The preview names the columns it does not read, such as `deviceCount`.

#### From NetBox

Choose a [NetBox connection](integrations.md#import-networks-from-netbox) and the credentials and schedule a new network gets. You can also name a tag that sites must have, by its slug, such as `scan`.

- Each site becomes a network of that name and site, with the site's description. Its prefixes become the targets.
- A prefix too large to scan is left out, and the preview says so. That is one larger than a /16, or an IPv6 block larger than a /112.
- **Active sites and prefixes only** (on by default) leaves out planned, retired, and container ones.
- A network made from a site remembers it, and **Networks** marks it `NetBox`. A later import updates its targets as NetBox's prefixes change, even after you rename it in NerdPoll. It keeps its own credentials, schedule, and description.

## Scans

**Scans** lists every scan, newest first, and refreshes every 4 seconds. Filter by network above the list. **Export CSV** downloads every run the filter matches.

![The Scans page: each run's status, progress, devices found, start time, and trigger.](images/scans.png)

| Column | What it shows |
| --- | --- |
| Network and status | The network scanned, and the scan's status (below). |
| Progress | How far it is. A running scan shows the time left, from its rate so far (`about 12 min left`). See [How long a scan takes](discovery.md#how-long-a-scan-takes). |
| Devices | How many answered, and how many were new. |
| Changes | What changed since the scan before, such as `1 device found, 1 link lost`, or **None**. A dash while it runs, and for scans from before change history. |
| Started and trigger | When it started, and who or what started it: a user name, **Schedule**, or **Device message** with what it was about. See [Device messages](discovery.md#device-messages). |

A scan's status is one of:

| Status | Meaning |
| --- | --- |
| `queued` | Waiting for a free slot. See **Scans at the same time** in [Settings](#scanning). A queued scan stays queued across a restart. |
| `running` | Probing addresses now. |
| `completed` | Finished. Devices that did not answer are marked unreachable, or no management access when they answer TCP. |
| `failed` | Stopped by an error, such as a network with no usable credential. The scan's page says why. |
| `cancelled` | Stopped by a user. |

A scan running when NerdPoll stops stays `running`, and resumes from its checkpoint when NerdPoll starts again. It is then marked **Resumed** beside its status. See [When NerdPoll restarts during a scan](discovery.md#when-nerdpoll-restarts-during-a-scan).

Administrators can always start and cancel scans. Viewers and operators can when **Settings & outputs** allows it.

### Scan details

Open a scan for its counters, its [log](#scan-logs), and what it changed.

![A finished scan's page: counters and the log.](images/scan-detail.png)

| Network | Counters |
| --- | --- |
| Devices | **Addresses probed**, **Devices answered**, **New devices** |
| UniFi, Aruba Central, and Catalyst Center | **Sites read**, **Devices found**, **New devices** |
| Meraki and Juniper Mist | **Organizations read** instead of **Sites read** |
| vCenter | **Datacenters read** instead of **Sites read** |
| Proxmox VE | **Nodes read** instead of **Sites read** |
| AWS | **Regions read**, **Resources found**, **New resources** |
| Azure | **Subscriptions read** instead of **Regions read** |
| GCP | **Projects read** instead of **Regions read** |

- **While it runs**, the log updates every 2 seconds and follows the newest lines. **Cancel scan** stops it after you confirm. Devices it already found are kept.
- **When it is done**, **Scan again** starts a new scan of the same network and opens its page.
- **See the devices of** the network opens [Devices](#devices) filtered to it.
- **Changes**, with their number, on a finished scan, has the summary and the first 50 changes, or `No changes since the last scan.` **Open on Changes** shows them all on the [Changes](#changes) page.
- **In NerdGram** shows to administrators when the NerdGram sync after the scan changed a diagram. It has:
  - the [baseline](nerdgram.md#baselines-in-nerdgrams-history) NerdPoll named for it in NerdGram's history, and the one before;
  - what NerdGram found added, removed, and changed between them, and **Open in NerdGram**.

### Scan logs

The log of a discovery scan names each device that answered, with its platform and how many interfaces and neighbors it has. It also lists:

- names that did not resolve, and the addresses tried for names with several;
- devices read over SSH alone, and the command set used;
- credentials that failed for a reason other than silence, and SSH results;
- neighbor addresses found by ARP or DNS, and neighbors followed by the crawl;
- neighbors the crawl did not follow, because they are outside its scope or excluded;
- devices marked unreachable.

A log never contains a secret.

**What is kept.** Logs are kept line by line, for discovery and crypto scans alike:

- A log keeps up to 50,000 lines: its first 45,000 and its newest 5,000. A longer log says how many lines from the middle were not kept.
- The start (what was scanned, with which credentials) and the end (the summary) are always kept.
- A single line longer than 2,000 characters is cut there, ending in `…`.
- A log goes with its scan when scan history drops it.

**Reading it:**

- **Paged**: 100 lines a page with the shared pager, each with its number and time. While the scan runs, **Follow newest lines** keeps the last page in view. Paging back turns it off.
- **Search** (on Enter, or when you leave the box) finds the lines that contain the text, case ignored, such as an address or a credential's name. The count says how many match: `5 of 1,207 lines match.`
- **Problems only** keeps the lines that report a failure, a timeout, a refusal, or something not read. Problems are marked in red in every view.
- **Download log** saves every line kept, each with its UTC time. The file is `nerdpoll-scan-<id>.log`, or `nerdpoll-crypto-scan-<id>.log` from a crypto scan's dialog.

**Over the API**, `GET /api/scans/:id/log` and `GET /api/crypto/scans/:id/log` give the lines. `log` in a scan's own answer is still its newest 500 lines. Scans from before line-by-line logs keep their log as it was, at most 64 KB, and are read the same way.

## Subnets and VLANs

**Subnets & VLANs** shows the addressing in use, from what devices report. It needs no plan and no NerdGram. Opening it asks no device anything.

It has three tabs. Each has a search, the [network and site filters](#filters-pages-share), headings to sort by, and **Export CSV**. With a site chosen, a list keeps each subnet, VLAN, or address that a device at the site has.

### Subnets

**Subnets** lists every subnet that an interface has an address in, by network and VRF. For a cloud network, the VRF is the VPC, VNet, or network the subnet is in.

| Column | What it shows |
| --- | --- |
| **Subnet** | The subnet, and the bigger one it is inside, when there is one. Select it for its addresses. |
| **Seen in use** | How many addresses were seen, of how many the subnet has. Under it, how many are on devices, and how many are [hosts NerdPoll does not poll](#unknown-hosts). |
| **Share** | The part seen in use. IPv6 subnets have none, because they are too big to fill. |
| **Gateways** | The devices with an address here and in another subnet of the VRF. |
| **VLAN** | The VLANs of the interfaces in it. |

Search for an address to find the subnets that hold it.

The window a subnet opens lists each address seen, with the device and interface, or the host and its switch port. Under them, **Not seen in use** has the ranges that nothing was seen in.

- **Not seen is not free.** A host that was off when NerdPoll looked is not seen. Check before you give an address out.
- NerdPoll sees hosts best on networks that [collect endpoints](discovery.md#endpoints). The page says how many of the networks shown do not.
- In a cloud subnet, the addresses the provider keeps for itself are not taken off.
- A line under the filters counts the addresses that no subnet here can hold. They are in no subnet of an interface, or in one that more than one VRF has.

### VLANs

**VLANs** lists each VLAN of each network:

- **Name** has what the switches call it. When they do not agree, an amber pill counts the names, and each is listed with how many switches use it. **More than one name** keeps only those VLANs. A name a switch made up, such as `VLAN0020`, does not count.
- **Switches** counts the switches that have the VLAN.
- **Ports** counts its access ports and the trunks that carry it, and opens them on [Interfaces](#interfaces-and-endpoints).
- **Hosts** counts the hosts seen in it, and opens them on **Endpoints**.
- **Subnets** has the subnets of its interfaces.

One number in two networks is two VLANs.

### Duplicate addresses

**Duplicate addresses** lists each address that more than one device has on an interface, in one network and VRF. An address that a routing design shares on purpose, such as an anycast address or a shared gateway, is listed too.

## Configurations

**Configurations** finds a line in every device's newest configuration backup, and checks the devices against rules you set. See [Configurations](configurations.md).

## Changes

**Changes** lists what scans and checks found had changed. See [Change history](discovery.md#change-history) for what counts as a change.

| Kind | What it covers |
| --- | --- |
| Devices | Found, moved, or removed, and status, OS version, and serial number changes, and a [different SSH host key](discovery.md#ssh-host-keys) |
| Hardware | Parts added, removed, or replaced |
| Configuration | Configurations changed |
| Interfaces | Added, removed, up or down, or readdressed |
| Links | Gained or lost |
| Routing peers | Up or down |
| Redundancy | A device that became active or standby in a gateway group or firewall pair, or primary or secondary in an MLAG pair |
| Spanning tree | Another root, and ports that started or stopped blocking |
| Cryptography | Endpoints new or gone, and certificates changed, from crypto scans |
| Plans | Differences from NerdGram's cable maps and IP plans, found and cleared |

To narrow the list:

- **When**: **Since the last scan** (the default: each network's most recent finished scan, and what crypto scans and checks found since it started), **24 hours**, **7 days**, or **All** that is kept. That is 90 days by default; see **Change history** in [Settings](#scanning).
- **Network**, **Site**, and **Kind**. A link between two devices is at the site of each. The choices are in the page's address, so a reload or a bookmark keeps them.
- Opened from a device's **History** or a scan's **Changes**, the page shows a pill, `Device: <name>` or `Scan run <id>`. Its **✕** shows every device or scan again.

A line above the table counts what matches, such as `4 changes: 1 device found, 1 OS version changed, 1 interface added, 1 link gained.` Each row has:

- when, which opens the scan or crypto scan that found it, while its history is kept. A check has nothing to open;
- the network;
- the device, which opens its page, while NerdPoll holds it;
- the change, with losses in red. A changed configuration opens the [comparison](#configuration-history-and-crypto) of its two backups.

**Export CSV** downloads what the page shows, every page of it, as `nerdpoll-changes.csv`. It has the time, network, device, kind, the change in words, its subject, before and after, the scan run, what found it, and the crypto scan. The audit log records each export.

## Credentials

**Credentials** holds what networks sign in with: SNMP communities, SNMPv3 users, SSH logins, gNMI logins and certificates, API keys and logins of [network controllers](controllers.md), logins and API tokens of [virtualization products](virtualization.md), AWS access keys, Azure service principals, and GCP service accounts.

![The Credentials page: an AWS, an SNMPv2c, an SNMPv3, and an SSH credential, with what is stored and which networks use each.](images/credentials.png)

Each row shows the kind, what is stored (for example `Community stored`), and which networks use it. It also has:

- **Devices**: how many devices last answered to it. Select the count to list them, before you rotate a password or move devices to SNMPv3. A device read over SNMP that also takes an SSH sign-in counts for both. A cloud credential counts the resources read with it. An amber `0` marks a credential that networks list and no device uses.
- **Protection**, for SNMP: how well it protects what a device answers, and what to use instead. It is the rating [Crypto inventory](crypto.md#from-discovery) gives those devices.

A device's page and an SNMP finding name the credential, and the name opens its row here.

Administrators can:

- **Add credential**. The menu says what each kind is: **Add SNMP v2c**, **Add SNMP v3**, **Add SSH**, **Add gNMI**, **Add UniFi**, **Add Meraki**, **Add Juniper Mist**, **Add Aruba Central**, **Add Catalyst Center**, **Add vCenter**, **Add Proxmox VE**, **Add AWS**, **Add Azure**, or **Add GCP**. A credential's kind cannot change later.
- **Test** a credential now (below).
- **Edit** it, or **Delete** it once no network uses it. Both say how many devices last answered to it.
- **Export CSV**: every credential's name, kind, and where it is used, with whether a secret is set, never the secret (see [Exports](#exports)).

What **Test** does depends on the kind:

| Kind | What it does |
| --- | --- |
| SNMP and SSH | Tries the credential against one device you name. |
| gNMI | Asks one device you name for its capabilities, on the port you give. |
| UniFi | Signs in to the console and lists the sites the key can read. |
| Meraki | Signs in to the dashboard and lists the organizations the key can read. |
| Juniper Mist | Signs in to the Mist cloud and lists the organizations the token can read. |
| Aruba Central | Signs in at HPE and lists the sites the client can read. |
| Catalyst Center | Signs in and lists the sites the user can read. |
| vCenter | Signs in and lists the datacenters the user can read. |
| Proxmox VE | Lists the nodes the token can read. |
| AWS | Signs in to AWS and shows the account and identity. |
| Azure | Signs in to Azure and lists the subscriptions it can read. |
| GCP | Signs in as the service account and counts the VPC networks in its key's project. |

On the master of a [cluster](distributed.md), you also choose the node that contacts the device.

![Editing an SNMPv3 credential. The passphrase fields say Stored. Leave empty to keep it.](images/credential-snmpv3.png)

Secrets are encrypted the moment you save them and never shown again. An edit form shows `Stored. Leave empty to keep it.` in a secret field. Type a new value to replace it.

Viewers see each credential's name, kind, and description, never the details. See [Add credentials](discovery.md#1-add-credentials) and [Stored credentials](security.md#stored-credentials).

## MIBs and vendors

**MIBs & vendors** has four parts.

![The MIBs & vendors page: the area to drop MIB files on, and imported MIBs by vendor with their version, size, and the devices they name.](images/mibs.png)

- **Imported MIBs**: drop a vendor's files, folder, or `.zip` here. NerdPoll says what each file would do before it stores anything. The list has every imported MIB by vendor, with its version date, size, names, who imported it when, and how many devices it names. Anyone signed in can open **Source** and **Download** the files. Operators and administrators can also import, **Replace**, and **Delete**.
- **OID lookup**: type an OID (`1.3.6.1.2.1.31.1.1.1.1`) or a name (`ifName`, `sysName.0`, or `IF-MIB::ifName`) and choose **Translate**. A name without its module is looked up in every loaded module.
- **Loaded modules**: the built-in standard MIBs and every MIB you imported.
- **Vendor identification**: the IANA enterprise numbers NerdPoll knows, with a filter box for a vendor name or an enterprise number. A vendor that only an imported MIB names is marked with that MIB, and operators and administrators can **Rename** it.

See [MIBs](discovery.md#mibs) and [Vendor and platform](discovery.md#vendor-and-platform).

## Settings and outputs

**Settings & outputs** is for administrators. Choose **Settings** in the menu. Its ten cards start folded, each with its state beside its name:

| Card | What it sets |
| --- | --- |
| [HTTPS](#https) | Whether NerdPoll takes HTTPS only, its certificate, and the CAs it trusts |
| [NerdGram connections](#nerdgram-connections) | Where NerdPoll sends diagrams |
| [HTTP feeds](#http-feeds) | Where NerdPoll pushes each network's topology |
| [NetBox](#netbox) | The NetBox instances NerdPoll keeps up to date |
| [Webhooks](#webhooks) | Who NerdPoll tells about changes |
| [MCP server](#mcp-server) | Whether an assistant may read the inventory, and change it |
| [AI identification](#ai-identification) | Whether an AI model may suggest what unknown hosts are |
| [Scanning](#scanning) | How scans behave, and what NerdPoll keeps |
| [Device messages](#device-messages) | Whether a device's SNMP trap or syslog message starts a scan of it |
| [Crypto scans](#crypto-scans) | How hard a crypto scan may push |

- Select a card's name to open or fold it. **Expand all** and **Collapse all** do it for every card. This browser remembers which are open.
- The links above the cards stay in view as you scroll. Each opens its card and goes to it.
- An address with a card's name opens that card, for a bookmark or a link: `/settings#nerdgram`. The names are `https`, `nerdgram`, `feeds`, `netbox`, `webhooks`, `mcp`, `ai`, `scanning`, `messages`, and `crypto-scans`.

![Settings & outputs: the tabs of the settings pages, the links to each card, and the cards folded to their names, states, and one line each.](images/settings.png)

### HTTPS

NerdPoll is on plain HTTP until you turn HTTPS on here. From then on the web interface, the API, and MCP take HTTPS only. See [HTTPS](https.md).

- **Generate my own certificate** turns HTTPS on without any file. NerdPoll makes the certificate, for the names it knows and those you add. Browsers warn until you accept it. See [Generate or upload](https.md#generate-or-upload).
- **Upload a certificate** takes the identity certificate, its private key, and the CA certificate. NerdPoll checks the files as you add them, and shows what they are for and whether they fit together.
- **Create a signing request** is for a certificate from a public CA or your company's. NerdPoll makes the request (CSR) and keeps its private key. **Copy** or **Download** the request, send it to the CA, and upload the signed certificate when it comes back. See [Get a certificate from a CA](https.md#get-a-certificate-from-a-ca).
- **How to make a certificate** opens a guide with a picture and the commands for macOS, Windows, and Linux. It fills in your names, and each command has a **Copy** button.
- **The certificate** shows its names, key, expiry, and chain of trust. **Replace certificate** and **Turn off HTTPS** are above it, and **Download CA certificate** is below it.
- **Renew** makes a new certificate in place of a generated one, for the same names. **Renew automatically** does it 60 days before the expiry.
- **Trusted CA certificates** lists the CAs NerdPoll trusts when it connects to NerdGram, NetBox, and other servers. **Add CA certificate** adds one, or the certificate of a server that signed it itself.
- **When and how to restart** says what counts at once and what needs a restart. It opens on the way this NerdPoll runs: Docker Compose, Docker, a Linux service, or Node.js in a terminal. Each has its commands with **Copy**, what they keep, and the way back in when HTTPS locks you out. See [Restart NerdPoll](install.md#restart-nerdpoll).
- **The circled i** beside a word, such as **Chain of trust**, says what it means. Point at it, tap it, or reach it with Tab. Escape closes it.
- **From 60 days before it expires**, administrators see a warning on the **Dashboard**, with **Renew certificate** or **Replace certificate**. **Dismiss** puts it away until the next daily look. See [Before the certificate expires](https.md#before-the-certificate-expires).

![The HTTPS card: HTTPS is on, the certificate in use with its names, key, fingerprint, and expiry, and its chain of trust.](images/https-card.png)

### NerdGram connections

**NerdGram connections** is where NerdPoll sends diagrams. [Sending diagrams to NerdGram](nerdgram.md#2-add-the-connection-in-nerdpoll) explains each field.

- **Add NerdGram**, then **Test**, **Sync now**, **Edit**, and **Delete** on each connection. **Delete** asks first. Diagrams already in NerdGram stay.
- **Sync sends** chooses whether **Sync now** sends every network the connection sends, or one.
- **After a sync**, each network's result is listed with the path it was written to, and **Open in NerdGram** for each diagram NerdGram holds.
- **Connecting to a NerdGram on another machine** explains NerdGram's host check.

Each row shows:

- pills when the connection is **Off**, sends **Auto sync after scans**, has **No token**, or uses **Plain HTTP**;
- the diagrams' [layout](nerdgram.md#layout), such as `Layer 3 (subnets) · grouped by VRF · top to bottom`;
- the [networks it sends](nerdgram.md#which-networks-a-connection-sends): `Every network`, or `Only HQ, Branch`;
- the name and networks of its [combined diagram](nerdgram.md#combined-diagrams), one drawing of networks you choose with the links between them.

![The NerdGram connection form: name, address, address for links, API token, folder, diagram view, and the switches.](images/nerdgram-form.png)

**Diagrams** lists what the connection has sent: each diagram's path, when it was last sent, its device count, and the last result. See [What NerdPoll has sent](nerdgram.md#what-nerdpoll-has-sent). It also has:

- what [NerdGram's checks](nerdgram.md#nerdgrams-checks-and-pictures) found in each diagram, and its last baseline;
- **Show**, the diagram as NerdGram draws it, with **Download SVG** and **Download PNG**;
- **Open in NerdGram**, and **Download JSON** of what a sync would send now;
- **Cabling**, how many neighbors match NerdGram's cable maps and how many differ, with **Check cabling now**. See [Cabling checked against neighbors](nerdgram.md#cabling-checked-against-neighbors);
- **IP and VLAN plans**, how much of what is in use is as planned and how much differs, with **Check IP plans now** and **Open the plan in NerdGram**. See [IP and VLAN plans](nerdgram.md#ip-and-vlan-plans-checked-against-what-is-in-use).

What a connection does in NerdGram:

- **Renames:** a renamed network or folder moves its diagram at the next sync.
- **Tag diagrams with NerdPoll facts** (on to start) sets `nerdpoll:` tags on each device after each sync. Tick the facts you want: role, vendor, stale, worst crypto finding, post-quantum key exchange, and changed in the last scan. It never touches tags you set. See [NerdPoll facts as tags](nerdgram.md#nerdpoll-facts-as-tags).
- **Baselines to keep** (30 to start; 0 turns it off): after a send that changes a diagram, NerdPoll names that version a baseline in NerdGram's history. It keeps this many of its own per diagram. See [Baselines in NerdGram's history](nerdgram.md#baselines-in-nerdgrams-history).

### HTTP feeds

**HTTP feeds** push each network's topology to any app that accepts an HTTP POST.

- **Add feed**, then **Send now**, **Send test**, **Deliveries**, **Edit**, and **Delete** on each feed. **Delete** asks first, and deletes the feed's delivery log.
- **Each row** shows only the origin of the feed's address, whether it sends after each scan or only with **Send now**, and its networks. It says when the feed leaves out stale devices.
- **Pills** show when it is **Off**, **Signed**, or uses **Plain HTTP**.
- **Send now** sends each of the feed's networks at once. **Send test** sends a small test body that is never retried.
- **Deliveries** lists the newest 50 deliveries, with the network, why it was sent, status, attempts, size, and the answer or error.

![The Add feed form: name, address, signing secret, networks, and the switches.](images/feed-form.png)

See [Push the topology after each scan](integrations.md#push-the-topology-after-each-scan) for the fields, the body, signatures, and retries.

### NetBox

**NetBox** lists the NetBox instances NerdPoll keeps up to date with devices, interfaces, IP addresses, VLANs, and cables from CDP and LLDP.

- **Add NetBox**, then **Sync now**, **Dry run**, **Test**, **Edit**, and **Delete** on each connection. **Delete** asks first. Nothing in NetBox is changed.
- **Each row** shows NetBox's address and version, whether it syncs after each scan or only with **Sync now**, its networks, and its last sync with its result.
- **Pills** show when it is **Off**, **Deletes removed devices**, or uses **Plain HTTP**.
- **Dry run** and **Sync now** open a report: the totals, then a line for each object created, changed, deleted, left in NetBox, in conflict, or refused by NetBox.

![A NetBox dry run: the totals, then a line for each object a sync would create, with its kind, name, and detail.](images/netbox-dry-run.png)

See [NetBox](integrations.md#netbox) for the token, what NerdPoll writes and never touches, and conflicts.

### Webhooks

**Webhooks** are who NerdPoll tells about changes.

- **Add webhook**, then **Send test**, **Deliveries**, **Edit**, and **Delete** on each endpoint. **Delete** asks first, and deletes the endpoint's delivery log.
- **Each row** shows only the origin of the endpoint's address, its format (Slack, Microsoft Teams, or JSON), its events, and its last delivery.
- **Pills** show when it is **Off**, **Signed**, or uses **Plain HTTP**.
- **Deliveries** lists the newest 50 deliveries, with status, attempts, and the answer or error.

See [Webhooks](webhooks.md) for the events, the formats, signatures, and retries.

### MCP server

**MCP server** lets an assistant such as Claude work with the inventory. Its tools only read until you allow changes.

- It is **Off** until you choose **Turn on**. **Turn off** asks first, and ends the sessions open now.
- The card shows the address to connect to, and a ready-made configuration for Claude Code and one for other clients, each with **Copy**.
- Both configurations read the token from `NERDPOLL_TOKEN`, so no token is on the page or in a file you commit. A viewer [API token](api.md#api-tokens) is enough to read.
- **Allow changes** asks first. An assistant with a scan token can then start scans, and one with an admin token can use every tool. **Stop changes** ends that at once.
- The list of tools is by area. Each says which token it needs, and whether it changes something.

See [MCP server](mcp.md) for the setup and every tool.

### AI identification

**AI identification** lets a model suggest what the hosts are that NerdPoll does not poll.

- It is **Off** until you choose **Set up** and turn it on. While it is off, nothing is sent to any model.
- The setup has four steps: who answers, how to connect, the model with a test, and what is sent.
- **Ollama** and other local servers keep the clues on your network. **Anthropic**, **OpenAI**, and **xAI** need your own API key and a confirmation, because the clues leave it.
- The card shows the provider, the model, where the clues go, when it asks, and the last test.
- The hosts are under **Devices** › [**Unknown hosts**](#unknown-hosts). A name you accept shows on the Map, on device pages, in NerdGram, and in the migration plan.

See [AI identification](ai.md) for the setup of each provider and what is sent.

### Scanning

| Setting | Default | What it does |
| --- | --- | --- |
| **Scans at the same time** | 2 | 1 to 8. More scans wait in a queue. |
| **Scan history kept per network** | 50 | 5 to 1000. Older runs and their logs are deleted. |
| **Endpoints kept per device** | 2000 | 100 to 50000. For networks that [collect endpoints](discovery.md#endpoints): a switch with more keeps the first, in port order. |
| **Endpoint retention (days)** | 30 | 1 to 365. An endpoint not seen for this long is deleted after the next completed scan. |
| **Change history (days)** | 90 | 1 to 3650. Changes that scans and checks found are kept this long, then deleted after the next scan. See [Change history](discovery.md#change-history). |
| **Delivery log (days)** | 30 | 1 to 365. Delivered and failed webhook and feed deliveries are kept this long. See [The delivery log](webhooks.md#the-delivery-log). |
| **Configuration backups kept per device** | 50 | 1 to 1000. For networks that [back up configurations](discovery.md#configuration-backups). When a device has more, the oldest go first. |
| **Let viewers (non-admin users) start and cancel scans** | Off | It counts for operators too. They still cannot change networks or credentials. |

Choose **Save settings**. The settings take effect at once and are kept in the database.

### Device messages

Opens the ports for SNMP traps and syslog, and counts what arrives. See [Device messages](discovery.md#device-messages) for the setup, and what starts a scan.

| Setting | Default | What it does |
| --- | --- | --- |
| **Turn on**, **Turn off** | Off | Whether NerdPoll listens. |
| **SNMP trap port (UDP)** | 1162 | 0 leaves traps out. |
| **Syslog port (UDP)** | 1514 | 0 leaves syslog out. |
| **Minutes between two scans of a device** | 5 | 1 to 1440. |

If a port does not open, the card says **Not listening**, and why.

### Crypto scans

These limits apply to every [crypto scan](crypto.md), and are the same every time. The people who watch the network then know what to expect. **Save crypto limits** saves them. See [Limits and settings](crypto.md#limits-and-settings).

| Setting | Default | Range |
| --- | --- | --- |
| **New connections a second** | 20 | 1 to 500, for the whole scan |
| **Connections open at once** | 16 | 1 to 128, for the whole scan |
| **Connections to one address at once** | 2 | 1 to 8 |
| **Time to answer (ms)** | 3000 | 500 to 15000 |
| **Certificate expiry warning (days)** | 30 | 1 to 365. When a certificate counts as expiring, for findings and the overview. |

## Cluster

**Cluster** says what this NerdPoll is among others: on its own, the master of a cluster, the HA master, or a slave. See [Distributed nodes](distributed.md).

| This NerdPoll is | What the page has |
| --- | --- |
| On its own | An administrator makes it the master, or joins it to a cluster with a token from the master. |
| The master | The nodes and their connections as a picture in 3-D or 2-D, and a tile for each with its state, version, address, last contact, the networks it polls, and what it is reading now. |
| The HA master | The copy, why it waits, **Copy again**, **Take over**, and the picture of the cluster. |
| A slave | Its connection to each master, in words and as a picture. The menu holds only the pages a slave has. |

An HA master and a slave also have the [HTTPS](#https) card here, as each node has its own certificate.

On the master:

- The page warns about a clock that is off or a version that differs.
- A node's name opens [its page](distributed.md#the-page-of-a-node): its addresses, what it runs on, how long it has run, its latest problems, and its history.
- **Add a node**, **Rename**, **Remove**, and **Edit** manage the nodes.
- **High availability** adds an HA master and shows how its copy stands. **Compare the copies** checks that both masters hold the same, **Copy again** makes a whole new copy, and **Switch over** hands over. The card also sets whether it takes over by itself.
- **Polling agents** has the file of the agent that runs on a switch, and installs, updates, and removes it over SSH. See [Polling agent](agent.md).
- [Webhooks](webhooks.md#events) tell when a node goes offline and when the master changes. [Metrics](monitoring.md#in-a-cluster) count each node's work.

## Users

**Users** is for administrators: every account, its role, contact details, security state, and last sign-in.

![The Users page: the built-in admin, another administrator, and two viewers, one of whom must change their password, with their 2FA and password states.](images/users.png)

- **Add user** creates an account.
- **Edit** changes details, role, and **Disabled**. Your own role and Disabled, and the built-in admin's, cannot be changed here.
- **Unlock** appears for a locked account.
- **Reset password** makes a one-time password, shown once in a banner. It signs the user out everywhere, and ends a lockout.
- **Reset 2FA** turns off two-factor sign-in for a user who lost their phone, and signs them out everywhere.
- **Delete** removes the account, and the API tokens it made. It is not offered for the built-in admin or for yourself.
- **Export CSV** downloads every account's name, contact, role, and state, with no password or MFA secret.

**Reset password** and **Reset 2FA** are not offered for yourself: use your [profile](#your-profile). Pills show **Built-in**, **Disabled**, **Locked**, **2FA on** or **2FA off**, and **Must change password**. See [Users, roles, and sign-in](users.md#managing-users).

**Single sign-on**, under the list, lets people sign in with your identity provider over OpenID Connect. It has administrator, operator, and viewer groups, **Test**, and the redirect URI to register. A user who signs in that way shows **Single sign-on** instead of their two-factor state. They have no **Reset password**, because the identity provider keeps their password. See [Single sign-on](users.md#single-sign-on).

## API tokens

**API tokens** is for administrators: the tokens scripts use to call the [HTTP API](api.md#api-tokens) without a password.

**Create token** is offered only once you have turned on two-factor sign-in on your profile. It asks for:

| Field | What to enter |
| --- | --- |
| **Name** | What the script does. |
| **Role** | **Viewer: reads**, **Scan: reads, starts and cancels scans**, or **Administrator: reads and changes configuration**. |
| **Expires after** | 30, 90, 180, or 365 days. 90 by default. |
| **Code from your authenticator app** | The current code. A recovery code does not work. |

The token is shown once, with **Copy**. NerdPoll keeps only a hash of it. If it is lost, delete it and make another.

The list shows, for each token:

- its name, first 11 characters, and role;
- who made it and when, and when it expires (or **Expired**);
- when it was last used, from which address, and how many calls it has made (or **Never used**).

**Delete** asks first. A token stops working at once when it is deleted or expires, or when the administrator who made it is disabled, deleted, or no longer an administrator. A token can never reach sign-in, profiles, users, or tokens.

A **Viewer** token is enough to read a whole network's devices, interfaces, and links in one call for another tool. See [Using NerdPoll with other tools](integrations.md).

## Audit log

**Audit log** is for administrators: who signed in, and who changed what, newest first.

![The audit log: time, user, action, target, detail, and client address.](images/audit.png)

Each entry has **When**, **User**, **Action** (such as `auth.login`, `network.update`, `scan.start`), **Target**, **Detail**, and the client **Address**. Search by action, user, or target. **Export CSV** downloads every entry the search matches. Secret values are never recorded. The list of what is recorded is in [Audit log](users.md#audit-log).

## Your profile

Open **Profile** from your name at the bottom of the menu.

- **Details**: first name, last name, username, email address, phone number, and notes. **Save details**. The built-in admin's username cannot change.
- **Password**: the current password and the new one twice. Your other sessions are signed out.
- **Two-factor sign-in**: set it up or turn it off. The built-in admin's is always on. See [Two-factor sign-in](users.md#two-factor-sign-in).
- **Sessions**: every browser where you are signed in, with its address and times. **Sign out other sessions** ends all but this one.

## Exports

Every inventory list downloads as a file, with the list's search and filters and every page of it. A CSV file opens in a spreadsheet, and a JSON file is for a script. The [API](api.md#routes) serves the same files, so a script with an [API token](#api-tokens) can fetch them too.

| Where | Button | File |
| --- | --- | --- |
| **Devices** | **Export**: devices (CSV or JSON), interfaces, endpoints | `nerdpoll-devices.csv`, `.json`, `nerdpoll-interfaces.csv`, `nerdpoll-endpoints.csv` |
| A device's page | **Export CSV** on Hardware, Neighbors, Access points, Redundancy, Routing peers, Links, VLANs, Interfaces, and Endpoints | `nerdpoll-<device>-<table>.csv`: every row of that table, whatever its filter |
| **Map** | **Download SVG**, **Download JSON** | The drawing, and the topology it is drawn from |
| **Networks** | **Export CSV** | `nerdpoll-networks.csv`: each network's kind, site, targets, exclusions, credentials by name, schedule, last scan, device count, crypto settings, and whether [device messages](#device-messages) scan its devices |
| **Scans** | **Export CSV** | `nerdpoll-scans.csv`: every run the network filter matches, newest first |
| **Subnets & VLANs** | **Export CSV** on each tab | `nerdpoll-subnets.csv`, `nerdpoll-vlans.csv`, `nerdpoll-duplicate-addresses.csv` |
| **Configurations** | **Export CSV** on each tab | `nerdpoll-configuration-search.csv`, `nerdpoll-configuration-rules.csv` |
| **Changes** | **Export CSV** | `nerdpoll-changes.csv` |
| **Checks** | **Export CSV** | `nerdpoll-checks.csv` |
| **CBOM** | **Export CSV** on Assets, Migration plan, and History, **Download CBOM**, **Download** on a snapshot | See [CBOM](cbom.md) |
| **Crypto inventory** | **Export CSV** on each list, **Download CBOM** | See [CBOM and CSV exports](crypto.md#cbom-and-csv-exports) |
| **Credentials** (administrators) | **Export CSV** | `nerdpoll-credentials.csv`: names, kinds, an SNMPv3 or SSH user name, SNMPv3 protocols, whether a secret is set, the networks that use each, how many devices answer to it, and its rating |
| **Users** (administrators) | **Export CSV** | `nerdpoll-users.csv`: names, contact, role, and state |
| **Audit log** (administrators) | **Export CSV** | `nerdpoll-audit.csv`: every entry the search matches |

- **No export holds a secret.** The credentials file says only whether a secret is set, never the secret, a cloud key, account, or tenant. The users file holds no password, MFA secret, or recovery code.
- **Formulas are defused.** A cell that starts with `=`, `+`, `-`, `@`, a tab, or a carriage return gets a leading `'`. A spreadsheet then does not run what a device sent as a formula.
- **Limit:** a file holds at most 100,000 rows.
- **The audit log** records each export, with how many rows it held.

## Who can use what

| | Administrator | Operator | Viewer |
| --- | --- | --- | --- |
| Dashboard, devices, device details, the map, subnets and VLANs, changes, and their exports | Yes | Yes | Yes |
| Crypto inventory: endpoints, SSH servers, certificates, what discovery knows, crypto scans and their logs | Yes | Yes | Yes |
| Allow, start, and cancel crypto scans | Yes | No | No |
| Accept crypto findings and differences on **Checks**, and stop accepting them | Yes | View | View |
| CBOM: read and download it | Yes | Yes | Yes |
| CBOM: unknown hosts, their clues, and suggestions | Yes | View | View |
| CBOM: set the policy and priorities, take and delete snapshots, import CBOMs | Yes | No | No |
| Networks and scans, with their logs | Yes | View | View |
| Start and cancel scans | Yes | Only if **Settings & outputs** allows it | Only if **Settings & outputs** allows it |
| Credentials | Yes | Names and kinds only | Names and kinds only |
| MIBs: lookup and browse | Yes | Yes | Yes |
| MIBs: import, replace, delete, and rename a vendor | Yes | Yes | No |
| Add, change, or delete networks, credentials, devices | Yes | No | No |
| A device's configuration backups: view masked | Yes | Yes | Yes |
| [Configurations](configurations.md): search, and read the rules and results | Yes | Yes | Yes |
| Configurations: add, change, and delete rules, and accept a device that breaks one | Yes | No | No |
| A device's configuration backups: download with secrets | Yes | No | No |
| Settings and outputs (NerdGram connections, HTTP feeds, NetBox, webhooks, the MCP server, AI identification), users, API tokens, audit log | Yes | No | No |
| The cluster: see its nodes | Yes | Yes | Yes |
| The cluster: make one, join, add, rename, and remove nodes, switch over, and take over | Yes | No | No |
| [Polling agents](agent.md): download the file, install, update, and remove them | Yes | No | No |
| Own profile, password, and two-factor sign-in | Yes | Yes | Yes |

The server enforces every rule in this table. The menu only hides what a role cannot use.

## See also

- [Getting started](getting-started.md)
- [Discovering networks](discovery.md)
- [Sending diagrams to NerdGram](nerdgram.md)
- [Using NerdPoll with other tools](integrations.md)
- [Users, roles, and sign-in](users.md)
