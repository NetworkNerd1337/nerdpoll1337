# Acceptance checklist

Every feature NerdPoll has today, how to check it in the web app, and which automated test covers it. This is the gate before new features: see [Functional gates](developing.md#functional-gates).

[Back to the documentation index](README.md)

## Contents

- [How to use this list](#how-to-use-this-list)
- [The lab](#the-lab)
- [Sign-in and first run](#sign-in-and-first-run)
- [Dashboard and devices](#dashboard-and-devices)
- [Port-channels](#port-channels)
- [VRFs](#vrfs)
- [VLANs](#vlans)
- [IPv6 routing peers](#ipv6-routing-peers)
- [More platforms over SSH](#more-platforms-over-ssh)
- [Reachability](#reachability)
- [Endpoints](#endpoints)
- [Change history](#change-history)
- [Stale devices](#stale-devices)
- [Networks and scans](#networks-and-scans)
- [Credentials](#credentials)
- [Cloud accounts](#cloud-accounts)
- [Hybrid links](#hybrid-links)
- [Map](#map)
- [Crypto inventory](#crypto-inventory)
- [MIBs and vendors](#mibs-and-vendors)
- [Settings and outputs](#settings-and-outputs)
- [Webhooks](#webhooks)
- [Users, audit log, and profile](#users-audit-log-and-profile)
- [API tokens](#api-tokens)
- [Metrics](#metrics)
- [Topology export](#topology-export)
- [HTTP feeds](#http-feeds)
- [Prometheus targets](#prometheus-targets)
- [NetBox](#netbox)
- [Ansible inventory](#ansible-inventory)
- [Encryption key rotation](#encryption-key-rotation)
- [Backups](#backups)
- [Upgrades](#upgrades)
- [Viewers](#viewers)
- [Every page](#every-page)
- [See also](#see-also)

## How to use this list

Each row has an ID, what must be true in the web app, and the server test that covers the server side (— where the row is only about the page). Every row is also a browser test: `e2e/tests/` has one Playwright test whose title starts with the row's ID, and it checks the row in Chromium against the lab. CI runs the suite on every pull request (the `browser acceptance` job), and `node scripts/check-acceptance.mjs` fails if a row has no test, a test has no row, or a test is skipped.

- A pull request that changes a page runs the suite and lists that page's row IDs under **Testing notes**.
- A pull request that adds a feature adds its rows here, and a browser test for each, named by the ID.
- A row that fails is a bug. Fix it, or open an issue, before new feature work. Do not skip or loosen a test to get green.

Server test names are written `file › test`. The files are in `server/test/`. `smoke` is `scripts/docker-smoke.sh`.

To run the suite, install it, build the web app the lab serves, and run it:

```bash
npm ci --prefix e2e
```

```bash
npm run build --prefix client
```

```bash
npm test --prefix e2e
```

The suite starts its own lab on ports 8797 and 8798, and stops it at the end. It needs Chromium: run `npx playwright install chromium` in `e2e/` once (add `--with-deps` to install the system libraries with apt).

## The lab

The lab is the real NerdPoll with synthetic devices behind the SNMP, SSH, and TCP probe seams, a fake AWS account behind the AWS seam, a fake Azure tenant behind the Azure seam, a fake GCP service account behind the GCP seam, and a fake NerdGram, which is also a webhook endpoint, on `127.0.0.1`. It sends nothing on the network, and its data is removed when it stops.

```bash
npm run build --prefix client
```

```bash
npm run lab --prefix server
```

Open `http://127.0.0.1:8795`. Set `LAB_PORT` for another port, `LAB_NERDGRAM_PORT` for the fake NerdGram's port (8796), and `LAB_DATA` to a folder to keep the data between runs.

| What | Value |
| --- | --- |
| Built-in admin | `admin`, first password `Placeholder-Lab-Pass-1` |
| SNMPv2c community | `placeholder-lab` (any SNMPv3 user and passphrases also answer) |
| HQ targets | `192.0.2.0/24`: core1, dist1, dist2, access1, access2, ups1 (`.250`), fw1. core1 also reports a neighbor at `203.0.113.1`, outside the scope. dist1 and dist2 are joined by Port-Channel2000 (Ethernet47 and Ethernet48), with LLDP on each member: dist1 reports the bundle in IEEE8023-LAG-MIB, and dist2 only in IF-MIB `ifStackTable`. VLANs 1 `default`, 10 `USERS`, 20 `VOICE`, and 100 `MGMT`: dist1 and dist2 report them in Q-BRIDGE-MIB, with Port-Channel2000 tagging all four and Ethernet1 tagging 10, 20, and 100 with `default` untagged; access1 and access2 report them in CISCO-VTP-MIB and CISCO-VLAN-MEMBERSHIP-MIB, with VLAN 1002 `fddi-default`, GigabitEthernet1/1/1 a trunk of 10, 20, and 100 with native VLAN 1, and GigabitEthernet1/0/5 an access port in VLAN 10. Endpoints: access1 reports its forwarding table per VLAN (community `placeholder-lab@10`), with `02:00:00:a1:00:01` and `02:00:00:a1:00:03` on GigabitEthernet1/0/5 and `02:00:00:a1:00:99` behind its uplink GigabitEthernet1/1/1; core1's ARP table on Vlan10 has `192.0.2.161` for `02:00:00:a1:00:01` (and `192.0.2.162` for a MAC no switch reports). |
| Branch targets | `198.51.100.0/28` and `198.51.100.20`: br-rtr1, br-sw1, br-ap1. br-ap1 stops answering 5 seconds after its first poll. br-rtr1 has the fake Azure local network gateway's address (`198.51.100.1`) and a BGP peer `203.0.113.142` in AS 65515, the Azure VPN gateway. |
| Edge target | `203.0.113.10`: edge1. It reports no neighbors over SNMP. Over SSH, with any credential, it reports upstream.example.net at `203.0.113.9` and presents a fixed host key, for SSH fallback and **Forget host key**. Every other address refuses SSH but wan-sw3 and the four `Edge platforms` devices. |
| WAN targets | `198.51.100.65`, `198.51.100.74`, `198.51.100.83`, and `wan-dual.example.com`, crawl scope `198.51.100.64/26` and `2001:db8:66::/64`. wan-rtr1 (`.65`, also answering on `.69`) has an OSPF neighbor wan-rtr2 (`.70`), a BGP peer `203.0.113.45` in AS 64500, the fake AWS customer gateway's address `203.0.113.46` on GigabitEthernet0/0/1, IPsec tunnels Tunnel1 (`169.254.11.2/30`) and Tunnel2 (`169.254.10.2/30`) with BGP peers `169.254.11.1` and `169.254.10.1` in AS 64512, wan-fw1 (`.74`) on a /30, and LLDP neighbors wan-sw1 and wan-sw2 that report no address: wan-sw1's MAC is `198.51.100.81` in wan-rtr1's ARP table, and wan-sw2.example.com resolves to `198.51.100.82`. wan-rtr2 has an LLDP neighbor v6-sw1 at `2001:db8:66::10`. IPv6 routing: wan-rtr2 (router ID `198.51.100.66`) has an IPv6 BGP peer wan-rtr3 at `2001:db8:66::a1` in AS 65003, in CISCO-BGP4-MIB, from GigabitEthernet0/0/4 (`2001:db8:66::a0/127`, where wan-rtr2 also answers). wan-rtr3 (Arista, router ID `198.51.100.67` on Loopback0) lists that session in ARISTA-BGP4V2-MIB and has an OSPFv3 neighbor wan-rtr1 (router ID `198.51.100.65`) at `fe80::65` on Ethernet2, in OSPFV3-MIB; wan-rtr1 lists wan-rtr3 at `fe80::67` on GigabitEthernet0/0/5. wan-sw3 (`.83`) answers only SSH, as Junos. VRFs, in MPLS-L3VPN-STD-MIB: wan-rtr2 has GigabitEthernet0/0/2 in GUEST (`203.0.113.201/30`) and GigabitEthernet0/0/3 in LAB (`203.0.113.205/30`); wan-sw1 has Ethernet2 in GUEST (`203.0.113.202/30`); wan-sw2 reuses both subnets the other way round, Ethernet4 in LAB (`203.0.113.201/30`) and Ethernet5 in GUEST (`203.0.113.206/30`). wan-sw3 has ge-0/0/46 (`203.0.113.209/30`) in the routing instance GUEST, with a BGP peer `203.0.113.210` in AS 64999. wan-sw3's VLANs: ge-0/0/1 is an access port in 80 `SERVERS`, and ge-0/0/47 tags 80 and sends 1 `default` untagged. |
| Edge platforms targets | `198.51.100.161-162`, `198.51.100.166`, and `198.51.100.177`, which answer only SSH, each refusing the other platforms' version commands in its own words. core-rtr9 (`.161`, MikroTik RouterOS) and edge-fw9 (`.162`, FortiOS) are OSPF neighbors on a /30; edge-fw9 (port2, `198.51.100.165`) and pa-fw9 (`.166`, PAN-OS) are BGP peers in AS 65010 and 65020; core-rtr9 (ether2) and pa-fw9 (ethernet1/2) are LLDP neighbors on `198.51.100.168/30`. pa-fw9 bundles ethernet1/3 and ethernet1/4 in ae1, and ae1.20 is in the virtual router dmz-vr with a BGP peer `203.0.113.230`. agg41 (`.177`, Huawei VRP) has OSPF and BGP peers no device in the lab is. The outputs are in `server/test/platformLab.ts`. |
| Locked out targets | `198.51.100.201-203`. lock-sw1 (`.201`, Cisco, serial `LAB0000L001`) answers SNMP with the lab community and answers TCP on 22 and 830. `.202` answers only TCP (22 refused). `.203` answers nothing. No other lab address answers TCP: the lab's TCP probe is a table in `server/test/lab.ts`, and it never opens a connection. |
| Changes target | `198.51.100.211`: chg-sw1 (Arista EOS 4.30.1F, serial `LAB0000X001`). From its second poll on it answers as upgraded: EOS 4.31.2F, a new port Ethernet2, and on it an LLDP neighbor chg-ap1.example.com (`eth0`) that the lab does not poll. |
| Ageing targets | `198.51.100.221-222`. age-sw1 (`.221`) answers until NerdPoll holds it, then never again, and each later scan of its network finds it last seen 45 days further back: 45 days after one completed scan, 90 after two. age-sw2 (`.222`) always answers. |
| DNS | The lab resolves names from a table, never from DNS: `wan-sw2.example.com` is `198.51.100.82`, and `wan-dual.example.com` is `198.51.100.90` (silent) and `2001:db8:66::20` (an IPv6-only switch). Other names do not resolve. |
| AWS | Access key ID `AKIAPLACEHOLDER00001`, secret access key `placeholder-aws-secret-access-key-0001`: account `111122223333`. The key may assume the role `arn:aws:iam::111122223333:role/NerdPollReadOnly` with the external ID `placeholder-external-id`. `us-east-1` reads: VPCs prod-vpc and shared-vpc, a transit gateway core-tgw (AS 64512) with two VPN tunnels to the customer gateway hq-wan-rtr1 (`203.0.113.46`), with BGP inside each (tunnel 1 is up, inside `169.254.11.0/30`; tunnel 2 is down, inside `169.254.10.0/30`), an internet gateway, a NAT gateway, an endpoint, a load balancer, a peering to account `444455556666`, a Direct Connect gateway, and the instances web-1 and web-2. `eu-west-1` refuses with `UnauthorizedOperation`. Other regions refuse as unknown. |
| Azure | Directory (tenant) ID `aaaaaaaa-0000-4000-8000-000000000001`, application (client) ID `bbbbbbbb-0000-4000-8000-000000000001`, client secret `placeholder-azure-client-secret-0001`. Subscription lab-connectivity (`00000000-0000-0000-0000-000000000000`) reads: a hub VNet hub-vnet peered with the spoke spoke-app and with partner-vnet in another subscription, the VPN gateway hub-vpngw with an IPsec connection to the local network gateway branch-lng (`198.51.100.1`), the ExpressRoute gateway hub-ergw and circuit corp-er (VLAN 200, customer addresses `198.51.100.245` and `.249`), an Azure Firewall, a NAT gateway, Bastion, a load balancer, an application gateway, a private endpoint, the Virtual WAN hub core-hub, and the VMs app-vm-1 and app-vm-2. Subscription lab-locked (`…0002`) refuses with `AuthorizationFailed`. |
| GCP | Service account `nerdpoll-reader@lab-network-01.iam.gserviceaccount.com`, project `lab-network-01`. The lab accepts a key file with that `client_email` and any RSA `private_key`: make a placeholder key at run time (the browser test does), never paste a real one. Project lab-network-01 reads: VPC networks prod-network and shared-network, peered with each other and with partner-network in partner-shared-01; the Cloud Router cr-central (AS 64512) with BGP sessions over two HA VPN tunnels from ha-vpn-central to the external VPN gateway branch-peer (`203.0.113.46` and `.45`; tunnel-1 is down) and over the Partner Interconnect VLAN attachment ic-vlan-100 (VLAN 100, customer router `169.254.20.2`); the Classic VPN gateway classic-vpn-east with a tunnel to `203.0.113.50`; the forwarding rules app-int-lb and web-lb; and the VM instances app-gce-1 and app-gce-2. Project lab-locked-01 refuses with `PERMISSION_DENIED`. |
| NerdGram | `http://127.0.0.1:8796`. The token `placeholder-lab-token` has the read-write scope. `placeholder-lab-readonly` has the read scope, and NerdGram refuses its uploads. |
| Crypto TLS servers | Crypto scans reach TLS servers the lab runs on `127.0.0.1` with certificates it makes at start (`server/test/cryptoLab.ts`); every other port of an HQ address refuses at once. core1 (`192.0.2.1`): 443 takes TLS 1.2 and 1.3, an EC P-256 certificate from `NerdPoll Lab CA`, and ALPN h2; 22 is an SSH banner. dist1 (`.11`) 443: TLS 1.2 only, a self-signed RSA 2048 certificate, three suites. access1 (`.21`) 8443: TLS 1.0 to 1.2, a self-signed RSA 1024 certificate signed with SHA-1 that expired. fw1 (`.254`) 443 and 10443: TLS 1.3 only, one EC P-384 certificate from the lab CA that expires in 20 days, groups X25519MLKEM768, SecP256r1MLKEM768, and X25519. ups1 (`.250`) 443: TLS 1.0 and 1.1 only. |
| Webhook endpoint | The fake NerdGram is also a webhook endpoint: `POST /hook/ok` (and any path under it) answers `204`, `/hook/fail` answers `500`, and `/hook/redirect` answers `302`. `GET /hook/received` lists what it got: each request's path, `X-NerdPoll-Event`, whether it was signed, and its body. |

## Sign-in and first run

| ID | Check | Server test |
| --- | --- | --- |
| S1 | The landing page shows the sign-in form. A wrong password, or an unknown user, says `Sign-in failed. Check the username and password, or ask an administrator.` and nothing more. | auth › gives one message for unknown users and wrong passwords |
| S2 | The first sign-in as admin goes to **Change password**. No other page opens until the password is changed. | auth › forces the first password change; smoke |
| S7 | After the password change, the built-in admin goes to **Set up two-factor sign-in**. No other page opens until it is on: confirm the password, scan the QR code (or enter the key by hand, with the cursor in the code box), enter a code (a wrong one says so), then save the 10 recovery codes shown once. | auth › must set up two-factor sign-in after the password change; auth › sets it up again after another administrator resets it |
| S3 | After two-factor setup, the dashboard says **Hello, admin** (or your first name once set). | — |
| S4 | With two-factor sign-in on, the second step asks for a code, with the cursor in the code box (and back in it, empty, after a wrong code); a recovery code works once. | auth › sets up TOTP, requires it at sign-in |
| S5 | **Sign out** returns to the landing page, and the back button does not show a signed-in page. | routes › refuses every route that needs a sign-in |
| S6 | Light, Dark, and Auto change the theme, on the landing page and in the app, and the choice is kept after a reload. | — |

## Dashboard and devices

| ID | Check | Server test |
| --- | --- | --- |
| D1 | With nothing scanned, the dashboard says what to do first and links to **Networks**. Its **Outputs** card says `No output yet. Add a NerdGram connection to draw each network as a diagram, an HTTP feed to send each network's topology to another app, or a NetBox to keep its inventory, under Settings & outputs.`, and the link opens **Settings & outputs**, marked current in the sidebar. | — |
| D2 | After scans, the seven tiles show devices, answering, no management access, unreachable, new in 24 hours, networks, and scans running, on one row at 1280 pixels. | — |
| D3 | The device table searches, filters by status, vendor, and network, sorts by each column, and pages. | discovery › discover devices, crawl neighbors in scope, and list them with pagination |
| D4 | **Export CSV** downloads the filtered list. | discovery › discover devices, crawl neighbors in scope, and list them with pagination |
| D5 | A device's page shows its details, interfaces with status pills, addresses, and neighbors; a neighbor NerdPoll knows links to its page. | discovery › discover devices, crawl neighbors in scope, and list them with pagination |
| D6 | **Edit** on a device saves role and site; a later scan keeps them. | routes › PATCH and DELETE /api/devices/:id |
| D7 | **Delete** on a device asks first, then returns to **Devices** without an error. A device that still answers comes back on the next scan. | routes › PATCH and DELETE /api/devices/:id |
| D8 | **Forget host key** clears a pinned SSH key. | discovery › adds SSH neighbors in fallback mode and refuses a changed host key |
| D9 | After the WAN scan, wan-rtr1's page lists its OSPF neighbor, three BGP peers, and an OSPFv3 neighbor (row I2) under **Routing peers** (the OSPF one links to wan-rtr2), and under **Links** an OSPF link to wan-rtr2, a `BGP AS 64500` link to `203.0.113.45`, and a `subnet 198.51.100.72/30` link to wan-fw1, each marked inferred, beside a solid LLDP link to wan-sw1. | reach › collects OSPF and BGP neighbors, crawls OSPF neighbors, and draws OSPF, BGP, and subnet links; reach › draws no subnet link for a LAN, a loopback, or a pair CDP or LLDP already joins |
| D10 | With an HTTP feed that delivered (row K19), the dashboard's **Outputs** card lists each NerdGram connection first, marked `NerdGram`, then each feed, marked `HTTP feed`, with when it was sent and a `delivered` pill; **Manage outputs** opens **Settings & outputs**. Neither the page nor `GET /api/dashboard` shows a feed's address. | `feeds.test.ts` shows each feed's last delivery on the dashboard, without its address, to a viewer too |

## Port-channels

A port-channel (LAG) is drawn as one link: see [Links](discovery.md#links). These rows run after the HQ scan.

| ID | Check | Server test |
| --- | --- | --- |
| B1 | dist1's page lists one `LLDP` link to dist2, from Port-Channel2000 to Port-Channel2000, labeled `LAG, 2 members`, with Ethernet47 and Ethernet48 under each end; dist2's page lists the same link back to dist1. | bundles › bundles through a scan stores each member's bundle, and lists one link with its members on both devices' pages; bundles › one link per bundle joins members reported from both ends into one link between the bundles, labeled with its member count |
| B2 | On dist1's and dist2's pages, **Interfaces** has a **Port-channel** column: Ethernet47 and Ethernet48 say `Member of Port-Channel2000`, and Port-Channel2000 says `2 members`. A device with no port-channel shows no such column. | bundles › bundle membership over SNMP reads members from IEEE8023-LAG-MIB's attached aggregator; bundles › bundle membership over SNMP reads members from ifStackTable under a port-channel, by its type or its name, and not sub-interfaces or VLAN interfaces |

## VRFs

The VRF of each interface and routing peer, and links that never join two different VRFs: see [VRFs](discovery.md#vrfs). These rows run after the WAN scan.

| ID | Check | Server test |
| --- | --- | --- |
| V1 | wan-rtr2's page has a **VRF** column under **Interfaces**: GigabitEthernet0/0/2 is in `GUEST`, GigabitEthernet0/0/3 in `LAB`, and Loopback0 shows `—`. Under **Links**, one inferred link from GigabitEthernet0/0/2 to wan-sw1's Ethernet2, labeled `subnet 203.0.113.200/30, VRF GUEST`, which opens wan-sw1's page with the same link back. There is no link to wan-sw2, which reuses both subnets in the other VRF. | vrfs › VRFs over SNMP reads each interface's VRF from MPLS-L3VPN-STD-MIB, and stores the default table as no VRF; vrfs › links and VRFs draws no subnet link between two devices that reuse a subnet in different VRFs; vrfs › links and VRFs pairs a subnet reused in two VRFs by VRF name, labeled with the VRF |
| V2 | wan-sw3's page lists the BGP peer `203.0.113.210` under **Routing peers** with a **VRF** column reading `GUEST`, on ge-0/0/46, AS 64999, Established. ge-0/0/46 shows `GUEST` and `203.0.113.209/30` under **Interfaces**, and **Links** has a `BGP AS 64999` link from ge-0/0/46 to `203.0.113.210`, marked inferred. | vrfs › VRFs over SSH reads each BGP peer's VRF from NX-OS and EOS vrf all headers and from the Junos instance under each peer; vrfs › VRFs over SSH puts a Junos unit's VRF on the port that holds its address; vrfs › VRFs through a scan stores interface and peer VRFs from SNMP and SSH, and links only within compatible VRFs |

## VLANs

Each switch's VLANs and each switch port's: see [VLANs](discovery.md#vlans). T1 and T2 run after the HQ scan, T3 after the WAN scan.

| ID | Check | Server test |
| --- | --- | --- |
| T1 | dist1's page has a **VLANs (4)** card: 1 `default`, 10 `USERS`, 20 `VOICE`, 100 `MGMT`. VLAN 10 has no access ports, and its **Trunks** are `Ethernet1, Port-Channel2000`, not the port-channel's members. **Interfaces** has a **VLANs** column: Ethernet1 reads `Trunk 1,10,20,100 · native 1 (default)`, Port-Channel2000 `Trunk 1,10,20,100` with no native VLAN, and Management1 neither. | vlans › VLANs over SNMP reads VLAN names and access and trunk ports from Q-BRIDGE-MIB, through BRIDGE-MIB's port numbers; vlans › VLANs through a scan stores VLANs and switch ports from SNMP and SSH, returns them from the API, and sends them to NerdGram |
| T2 | access1's page lists VLANs 1, 10, 20, and 100, and not `fddi-default`. VLAN 10's access port is GigabitEthernet1/0/5 and its trunk GigabitEthernet1/1/1. Under **Interfaces**, GigabitEthernet1/0/5 reads `Access 10 (USERS)` and GigabitEthernet1/1/1 `Trunk 10,20,100 · native 1 (default)`. | vlans › VLANs over SNMP falls back to CISCO-VTP-MIB and CISCO-VLAN-MEMBERSHIP-MIB, and leaves out Cisco's FDDI and Token Ring VLANs |
| T3 | wan-sw3's page lists VLANs 1 `default` and 80 `SERVERS`; VLAN 80's access port is ge-0/0/1 and its trunk ge-0/0/47. ge-0/0/1 reads `Access 80 (SERVERS)` and ge-0/0/47 `Trunk 1,80 · native 1 (default)`. wan-rtr2, a router, has no **VLANs** card and no **VLANs** column. | vlans › VLANs over SSH parses Junos show vlans extensive, in the ELS and the older form; vlans › VLANs over SNMP reads no VLANs from a router that has none; vlans › VLANs through a scan stores VLANs and switch ports from SNMP and SSH, returns them from the API, and sends them to NerdGram |

## IPv6 routing peers

IPv6 BGP sessions from the vendors' BGP MIBs, OSPFv3 neighbors, each session's own router ID, and links between routers that know each other only by router ID: see [IPv6 routing peers](discovery.md#ipv6-routing-peers). These rows run after the WAN scan.

| ID | Check | Server test |
| --- | --- | --- |
| I1 | The WAN log follows wan-rtr2's BGP peer `2001:db8:66::a1` and never a link-local `fe80::` address. wan-rtr2's page has an **Own router ID** column under **Routing peers** and lists that peer as `BGP` on GigabitEthernet0/0/4, router ID `198.51.100.67`, own router ID `198.51.100.66`, AS 65003, Established; **Links** has one inferred `BGP AS 65003` link from GigabitEthernet0/0/4 to wan-rtr3. The peer opens wan-rtr3's page, serial `LAB0000G009`. | ipv6peers › IPv6 routing peers over SNMP reads IPv4 and IPv6 sessions from CISCO-BGP4-MIB, taking a session BGP4-MIB also lists from the vendor table; ipv6peers › links between routers known by router ID links an IPv6 BGP session by the global address the far router holds; ipv6peers › IPv6 routing peers in a scan crawls an IPv6 BGP peer, not a link-local OSPFv3 one, and links all three routers |
| I2 | wan-rtr1's page lists an `OSPFv3` neighbor at `fe80::67`, marked `link-local`, on GigabitEthernet0/0/5, router ID `198.51.100.67`, Full; its OSPFv2 neighbor `198.51.100.70` stays `OSPF`. **Links** has one inferred `OSPFv3` link from GigabitEthernet0/0/5 to wan-rtr3's Ethernet2. The neighbor opens wan-rtr3's page. | ipv6peers › IPv6 routing peers over SNMP reads OSPFv3 neighbors with their interface from the index, their router ID, and the device's own; ipv6peers › links between routers known by router ID pairs two OSPFv3 neighbors by router ID, the far one by the IDs its sessions report or by a loopback it holds; ipv6peers › links between routers known by router ID does not pair a router-ID match with the far router's OSPFv2 session, nor draw one link per side |
| I3 | wan-rtr3's page lists **Routing peers (2)**, both learned by SNMP: `BGP` to `2001:db8:66::a0` on Ethernet1, AS 65002, own router ID `198.51.100.67`, and `OSPFv3` to `fe80::65` on Ethernet2, router ID `198.51.100.65`. **Links** has a BGP link to wan-rtr2 and an `OSPFv3` link to wan-rtr1, which opens wan-rtr1's page. | ipv6peers › IPv6 routing peers over SNMP reads the Juniper and Arista tables in the lowest routing instance only, with BGP4-MIB's identifier where the table has none; ipv6peers › IPv6 routing peers in a scan crawls an IPv6 BGP peer, not a link-local OSPFv3 one, and links all three routers |

## More platforms over SSH

FortiOS, PAN-OS, and MikroTik RouterOS command sets, and OSPF and BGP over SSH on Huawei VRP: see [Command sets](discovery.md#command-sets). The network `Edge platforms` (`198.51.100.161-162`, `198.51.100.166`, `198.51.100.177`, SSH discovery on) is created by the first row.

| ID | Check | Server test |
| --- | --- | --- |
| F1 | Scanning `Edge platforms` finds 4 devices. The log says `198.51.100.162` was read with the `Fortinet FortiOS commands`, `198.51.100.166` with the `Palo Alto Networks PAN-OS commands`, `198.51.100.161` with the `MikroTik RouterOS commands`, and `198.51.100.177` with the `Huawei VRP commands`. The network's **Edit** form says, under **SSH**, that the commands are read-only show, display, get, and print commands, and names FortiOS, PAN-OS, and RouterOS. | platforms › FortiOS, PAN-OS, and RouterOS in a scan finds each platform by its version command, reads it over SSH alone, and links the three devices; platforms › command sets for FortiOS, PAN-OS, and RouterOS are picked by platform, ask only read-only commands, and ask the version first; reach › falls back to display version, and skips an SSH host that is not a known network operating system |
| F2 | edge-fw9's page shows `Fortinet`, `FortiOS`, version `7.4.3 build 2573`, model `FortiGate-60F`, serial `LAB0000H001`, role `firewall`, and **Read by** `SSH only (no SNMP answer)`. port1 has `198.51.100.162/30` and port2 `2001:db8:a1::1/64`. **Routing peers** lists `OSPF` to `198.51.100.161` (router ID `198.51.100.190`, Full) and a BGP peer `203.0.113.229` in AS 65030, Active. **Links** has one link from port1 to core-rtr9 ether1 and one BGP link (`BGP AS 65020` or `BGP AS 65010`, by the side it was drawn from) from port2 to pa-fw9 ethernet1/1. | platforms › FortiOS over SSH reads get system status: platform, firewall role, model, version and build, host name, and serial number; platforms › FortiOS over SSH reads get system interface physical: each port's addresses, status, and speed, and not the group line; platforms › FortiOS over SSH reads get router info ospf neighbor and get router info bgp summary |
| F3 | pa-fw9's page shows `Palo Alto Networks`, `PAN-OS`, `11.1.2`, `PA-440`, serial `LAB0000P001`, role `firewall`. **Interfaces** has a **Port-channel** column: ethernet1/3 and ethernet1/4 are in `ae1`; ae1.20 is in `dmz-vr` with `203.0.113.225/28` and `203.0.113.241/28`. **Routing peers** lists `203.0.113.230` on ae1.20 in `dmz-vr`, AS 65021, Active. **Neighbors** lists core-rtr9 on ethernet1/2, its port ether2, `LLDP · SSH`, and opens core-rtr9's page. | platforms › PAN-OS over SSH reads show system info, and leaves out a serial number a VM reports as unknown; platforms › PAN-OS over SSH reads show interface all: hardware ports with state, speed, and MAC, logical interfaces with every address; platforms › PAN-OS over SSH reads show lldp neighbors all, skipping a port with no neighbor; platforms › PAN-OS over SSH reads show routing protocol bgp summary: each virtual router's peers, its router ID, and the virtual router as the VRF |
| F4 | core-rtr9's page shows `MikroTik RouterOS`, `7.15.3`, model `RB5009UG+S+IN`, serial `LAB0000M001`, role `router`. **Neighbors** links pa-fw9, lists ap9 on ether3 (not its bridge) as `LLDP · SSH`, and sw9.example.com as `CDP · SSH`. **Routing peers** lists `OSPF` to `198.51.100.162` on ether1, router ID `198.51.100.189`, and a BGP peer `203.0.113.233` in AS 65050, Established, own router ID `198.51.100.190`. | platforms › MikroTik RouterOS over SSH reads /system resource, identity, and routerboard print together; platforms › MikroTik RouterOS over SSH reads /ip neighbor print detail: the local port, not the bridge, and CDP only for a neighbor CDP alone found; platforms › MikroTik RouterOS over SSH reads /routing ospf neighbor print and /routing bgp session print; platforms › MikroTik RouterOS over SSH splits print output into items with their flags, comments, and fields, continuing a dotted key's prefix |
| F5 | agg41's page shows `Huawei VRP` and role `router`. **Routing peers** has an **Own router ID** column and lists `OSPF` to `198.51.100.178` on Vlanif10, router ID `198.51.100.142`, own router ID `198.51.100.141`, Full; `OSPF` to `203.0.113.130` on GigabitEthernet0/0/2, Exstart; a BGP peer `198.51.100.178` in AS `4259840020` (asdot `65000.20`), Established; and `203.0.113.130` in AS 64512, Idle. | platforms › Huawei VRP and H3C Comware routing peers over SSH reads VRP display ospf peer: the interface from each area line, the address and router ID, and the device's own router ID; platforms › Huawei VRP and H3C Comware routing peers over SSH reads VRP display bgp peer with asdot AS numbers, and Comware display bgp peer ipv4 with its dynamic-peer mark; platforms › Huawei VRP and H3C Comware routing peers over SSH asks VRP and Comware for their OSPF and BGP peers |

## Reachability

A device that answers neither SNMP nor SSH but answers TCP on 22, 443, or 830: see [Reachability](discovery.md#reachability). The network `Locked out` (`198.51.100.201-203`) is scanned first with the lab community, then with the credential `Old community` (`placeholder-old-community`), which the lab does not answer, then with the lab community again.

| ID | Check | Server test |
| --- | --- | --- |
| W1 | After the scan with `Old community`, lock-sw1's page shows the status **no management access** and, under **Polling**, **TCP** `Answers on 22 open, 830 open, but neither SNMP nor SSH answered.` | `reachability.test.ts` a known device … no management access |
| W2 | That scan's log says `198.51.100.201: lock-sw1.example.com answered neither SNMP nor SSH, but answers TCP (22 open, 830 open); marked no management access.` and `1 address answers TCP but neither SNMP nor SSH, so NerdPoll cannot read it: 198.51.100.202 (22 refused).` It does not name `198.51.100.203`, and marks nothing unreachable. | `reachability.test.ts` an address that answers only TCP |
| W3 | The dashboard's **No management access** tile says `1` in amber. The device table's **Status** filter **No management access** shows lock-sw1 alone, with that pill. | `reachability.test.ts` a known device … no management access |
| W4 | After a scan with the lab community, lock-sw1 is `up`, its page has no **TCP** line, and the tile says `0`, not in amber. | `reachability.test.ts` a known device … up again |

## Endpoints

The hosts on the switches' access ports: see [Endpoints](discovery.md#endpoints). The network `HQ devices` (the seven HQ devices' addresses) collects them from J1 to J5, and J5 turns collection off again.

| ID | Check | Server test |
| --- | --- | --- |
| J1 | `HQ devices`' **Edit** form has **Collect endpoints** unticked, with the personal-data note; ticking it and saving says `Saved HQ devices.` A scan of it logs `192.0.2.21: 2 endpoints on its access ports.` and `Endpoints: 2 endpoints on 1 device, 1 with an IP address from the ARP tables.` | `endpoints.test.ts` is off by default; keeps the hosts on access ports …; reads a Cisco switch per VLAN |
| J2 | access1's page has **Endpoints (2)**: GigabitEthernet1/0/5, VLAN `10`, `02:00:00:a1:00:01`, `192.0.2.161`, and `02:00:00:a1:00:03` with no address. `02:00:00:a1:00:99`, behind the uplink, is not listed. **Filter endpoints** with `0200.00a1.0003` or `192.0.2.161` leaves one row, and with a term that matches nothing says `No endpoint matches the filter.` | `endpoints.test.ts` keeps the hosts on access ports, leaves out uplinks, trunks, entries not learned, and its own MAC, and names them from ARP |
| J3 | **Search devices** with `0200.00a1.0001`, `02-00-00-A1-00-03`, or `192.0.2.161` lists access1 alone; with `02:00:00:a1:00:99` it lists nothing. | `endpoints.test.ts` finds the switch from a device search by an endpoint's MAC, in any form, or IP address |
| J4 | **Settings › Scanning** saves **Endpoints kept per device** and **Endpoint retention (days)**, and they show after a reload; the server refuses a retention of 0. | `endpoints.test.ts` refuses endpoint collection without an SNMP credential, and settings out of range; keeps at most Endpoints kept per device; deletes endpoints not seen for Endpoint retention days |
| J5 | Unticking **Collect endpoints** on `HQ devices` warns `Saving deletes the endpoints already collected in this network.`; saving deletes them, and access1's page has no **Endpoints** section. | `endpoints.test.ts` turning the switch off deletes the network's endpoints, and is audited |

## Change history

What changed in a network between two scans: see [Change history](discovery.md#change-history). The network `Changes` (`198.51.100.211`) is scanned three times; X3 to X6 read what those scans found.

| ID | Check | Server test |
| --- | --- | --- |
| X1 | The first scan's log says `Changes since the last scan: 1 device found.` and `chg-sw1.example.com: found, new to NerdPoll (up).` The second says `Changes since the last scan: 1 OS version changed, 1 interface added, 1 link gained.`, `chg-sw1.example.com: OS version 4.30.1F → 4.31.2F.`, `chg-sw1.example.com: interface Ethernet2 added.`, and `chg-sw1.example.com: link gained: Ethernet2 to chg-ap1 eth0 (LLDP).` The third says `No changes since the last scan.` | `changes.test.ts` records what changed between scans, logs it, and finds nothing when nothing changed; records interface and routing peer changes, and a device that stops answering; records a cloud resource that is gone as removed |
| X2 | **Settings › Scanning** shows **Change history (days)** at `90`, saves `365`, and shows it after a reload; the server refuses 0 and 3651. | `changes.test.ts` keeps 90 days by default and takes 1 to 3650; deletes history past its retention, and logs how much |
| X3 | **Scans**, for the network `Changes`, shows each run's changes: `1 device found`, then `1 OS version changed, 1 interface added, 1 link gained`, then `None`. The second run's page has **Changes (3)** with that summary and the three changes; **Open on Changes** shows them on **Changes** with the pill `Scan run <id>` and **All** chosen. The third run's page has **Changes (0)** and `No changes since the last scan.` | `changes.test.ts` each finished run has how many changes it found and their summary; filters by network, device (either end of a link), scan run, kind, and time, and pages |
| X4 | **Changes**, in the sidebar, opens on **Since the last scan**; for `Changes` it says `No changes since the last scan.` **24 hours** shows `4 changes: 1 device found, 1 OS version changed, 1 interface added, 1 link gained.` and the four changes, newest scan first. **Kind** `Links` leaves `link gained: Ethernet2 to chg-ap1 eth0 (LLDP)`, and a reload keeps the choices. **7 days** shows the four again, and the device opens chg-sw1's page. | `changes.test.ts` lists every change, newest scan first …; latest=true lists only each network's most recent finished scan; refuses unknown kinds, bad times, and unknown parameters; is open to viewers |
| X5 | **Export CSV** downloads `nerdpoll-changes.csv` with the header `at,networkName,deviceName,kind,description,subject,before,after,runId` and the four changes the page shows. | `changes.test.ts` exports the filtered changes, neutralizes formulas, and is audited |
| X6 | chg-sw1's page has **History (4)** with its four changes; **All changes** opens **Changes** with the pill `Device: chg-sw1.example.com` and **All** chosen, and **Show every device** (✕) clears the pill. | `changes.test.ts` filters by network, device (either end of a link) …; keeps a change after its scan run is pruned |

## Stale devices

A device that stops answering goes stale, then is removed: see [Stale devices](discovery.md#stale-devices). The network `Ageing` (`198.51.100.221-222`) marks a device stale after 30 days and removes it after 60, and leaves stale devices out of outputs. It is scanned three times: the second scan marks age-sw1 stale and the third removes it. These rows run after [Settings and outputs](#settings-and-outputs).

| ID | Check | Server test |
| --- | --- | --- |
| Y1 | **Edit** on `Ageing` has **Stale devices**, off. Ticking **Mark a device stale when it stops answering** shows **Stale after (days)** at `30`, **Leave stale devices out of outputs**, and a note that NerdGram diagrams and HTTP feeds then leave stale devices out, a NetBox sync leaves them as NetBox has them, while the topology export does only when asked; ticking **Remove a device when it has not answered for longer** shows **Remove after (days)** at `90` and a warning that a completed scan deletes the device. Saving with Remove after `30` says `removeAfterDays: Remove after more days than Stale after, so a device is stale before it is removed.`; `60` and the outputs box save, and **Edit** shows them. The server refuses `omitStale` without Stale after. | `stale.test.ts` validates the timers, and a longer or no Stale after takes the mark off; migration 15 adds the ageing timers, off |
| Y2 | The second scan's log says `Changes since the last scan: 1 status change, 1 device went stale.` and `age-sw1.example.com: stale: not seen in the last 30 days.` **Devices**, **Status** `Stale`, lists only age-sw1, dimmed, with a `stale` pill; age-sw2 is not dimmed. age-sw1's page says `Stale since <time>: it last answered <time>. A scan that reaches it again clears this.` | `stale.test.ts` marks a silent device stale, sees it again, then removes it …; does not age devices after a failed or cancelled scan, or when the timers are off; keeps a device that still answers TCP; ages a cloud network's resources the same way |
| Y3 | **Sync now** on `Lab NerdGram` reports `Sent 1 devices. Left out 1 stale.` for `Ageing`. | `stale.test.ts` sends a network without its stale devices when it says so, and says how many it left out; drops a stale device's rows and the hybrid joins that end on it |
| Y4 | The third scan's log says `Changes since the last scan: 1 device removed.` and `age-sw1.example.com: removed: not seen in the last 60 days.`; only age-sw2 is left in `Ageing`. **Changes** for `Ageing`, kind `Devices`, **All**, lists `removed: not seen in the last 60 days` and `stale: not seen in the last 30 days`, and age-sw1 is no longer a link. | `stale.test.ts` marks a silent device stale, sees it again, then removes it, with events, log lines, and the device list |

## Networks and scans

| ID | Check | Server test |
| --- | --- | --- |
| N1 | **Add network** and **Edit** save a network with targets, exclusions, credentials, SSH mode, crawl, and a schedule. Bad targets are listed under the field before saving. | discovery › validates networks; routes › PUT and DELETE /api/networks/:id; targets › * |
| N2 | The form keeps what you typed while scans finish in the background, and Tab stays inside the form. | — |
| N3 | **Scan now** starts a scan and opens its page. On a network that is already scanning, it opens the running scan instead of starting another. | discovery › discover devices; routes › POST /api/scans/:id/cancel |
| N5 | A network with no SNMP credential and SSH discovery off is refused with `Choose at least one SNMP credential, or turn on SSH discovery for devices without SNMP.`; with SSH discovery on and no SSH credential, with `Choose an SSH credential, or turn SSH discovery off.` With both set it saves. An IPv6 /120 counts 255 addresses to probe. | reach › validates SSH discovery settings; reach › accepts small IPv6 blocks as targets and any IPv6 block as an exclusion or scope |
| N4 | **Delete** on a network asks first; its devices stay in the inventory without a network. Deleting a network while it scans stops the scan. | routes › PUT and DELETE /api/networks/:id; routes › DELETE /api/networks/:id during a scan |
| C1 | **Scans** lists runs newest first, filters by network, and pages with a choice of page size. | routes › POST /api/scans/:id/cancel |
| C2 | A running scan's page updates its counters and log every 2 seconds. | — |
| C3 | **Cancel scan** asks first, then the run ends as `cancelled`; a queued scan is cancelled before it starts. | routes › POST /api/scans/:id/cancel |
| C4 | **Scan again** starts a new run of the same network and opens its page. | — |
| C5 | With HQ crawl on and an empty scope, the log names `isp-edge.example.net (203.0.113.1)` as outside the crawl scope. | routes › logs the neighbors the crawl does not follow |
| C6 | Scanning the branch twice marks br-ap1 `unreachable`, and the dashboard counts it. | discovery › marks devices unreachable when they stop answering |
| C8 | Scanning WAN polls wan-sw3, which answers only SSH: the log says it was read with the `Juniper Junos commands`, and its page shows **Read by** `SSH only (no SNMP answer)`, its serial, its address from `show interfaces terse`, and its LLDP neighbor wan-sw2, linked. | reach › polls a device that answers only SSH, picking the command set from its version output; reach › falls back to display version, and skips an SSH host that is not a known network operating system; reach › uses the vendor's own neighbor command when SSH adds neighbors to an SNMP device |
| C9 | The WAN log finds wan-sw1's address in the ARP table and wan-sw2's in DNS, and the crawl polls both. On wan-rtr1's page those neighbors show `found by ARP` and `found by DNS`. | reach › finds the address in the ARP table, then in DNS, and crawls to it |
| C10 | The WAN log tries both addresses of `wan-dual.example.com`, and the device is listed at `2001:db8:66::20`. The crawl follows v6-sw1's IPv6 address, and its page shows the IPv6 address under the interface's addresses. | reach › tries every address a name resolves to, polls IPv6 targets, and crawls IPv6 neighbors in scope; reach › read IPv6 addresses, IPv6 management addresses, the ARP table, and BGP and OSPF neighbors |
| C7 | No scan log, page, or API answer shows a community, passphrase, or password. | discovery › discover devices; config › stores secrets encrypted and never returns them |

## Credentials

| ID | Check | Server test |
| --- | --- | --- |
| K1 | **Add SNMP v2c**, **Add SNMP v3**, and **Add SSH** each open their own form; each field has a label, and saving lists the credential with what is stored. | config › stores secrets encrypted and never returns them |
| K2 | Editing shows `Stored. Leave empty to keep it.` in each stored secret field; leaving it empty keeps the secret. On an SSH credential, **Remove the stored value** clears the password or the key passphrase. | config › stores secrets encrypted and never returns them; routes › GET /api/credentials/:id |
| K3 | **Test**, then **Run test** against `192.0.2.1` with the lab community answers with the device's name; with a wrong community it says no answer. | config › refuses to delete a credential a network uses, and tests one against a host |
| K4 | **Delete** on a credential a network uses says which network; once unused, it deletes. | config › refuses to delete a credential a network uses |

## Cloud accounts

| ID | Check | Server test |
| --- | --- | --- |
| A1 | **Add AWS** opens a form with a label on every field; a malformed access key ID is refused; saving lists the credential as `Key AKIA…` without its secret, and **Test**, then **Run test**, asks for no host and says `Signed in to AWS account 111122223333.` | cloud › AWS credentials stores the key encrypted, returns only whether secrets are set, and tests by signing in; cloud › AWS credentials rejects a malformed key ID, role ARN, or external ID, and an external ID without a role; cloud › AWS credentials asks for a host when testing a device credential, and needs none for AWS |
| A2 | **Add network** with **Kind** set to **AWS account** asks for an **AWS credential** and **Regions** instead of targets and SNMP; a bad region name is refused; the saved network shows an AWS pill and its regions, and its kind cannot be changed. | cloud › AWS networks need an AWS credential and valid regions, store no device fields, and keep their kind; cloud › AWS networks checks region names |
| A3 | **Scan now** on the AWS network logs the account it signed in to, the resources found in `us-east-1`, and that `eu-west-1` could not be read; the scan completes with **Regions read**, **Resources found**, and **New resources**, and shows no secret access key or VPN pre-shared key. | cloud › AWS scans map VPCs, subnets, gateways, the transit gateway, VPN tunnels, peering, and Direct Connect; cloud › AWS scans keep a region's devices when the region cannot be read, and fail when no region can; cloud › AWS scans never store, return, or log a VPN pre-shared key or the secret access key |
| A4 | prod-vpc's page shows a **Cloud** card with its VPC ID, account, region, CIDR blocks, and routes; its subnets as interfaces with a **VRF**; and a solid **Cloud** link to core-tgw, whose page lists two `IPsec tunnel` links to wan-rtr1, which has the customer gateway's address. | cloud › AWS scans map VPCs, subnets, gateways, the transit gateway, VPN tunnels, peering, and Direct Connect |
| A5 | **Include EC2 instances** adds web-1 and web-2 at the next scan; turning it off removes them at the scan after. | cloud › AWS scans add instances only when the network includes them, and remove what is gone |
| Z1 | **Add Azure** opens a form with a label on every field; a tenant ID that is not a GUID is refused; saving lists the credential with its tenant and application IDs and `client secret stored`, never the secret; **Test**, then **Run test**, asks for no host, says `Signed in to Azure tenant … The credential can read 2 subscriptions.`, and lists them. | azure › Azure credentials store the client secret encrypted, return the tenant but never the secret, and test by listing subscriptions; azure › Azure credentials reject a tenant or client ID that is not a GUID, and a missing secret |
| Z2 | **Add network** with **Kind** set to **Azure subscriptions** asks for an **Azure credential** (only Azure ones are offered) and optional **Subscriptions** instead of targets, regions, and SNMP; a subscription that is not a GUID is refused; with none listed, the saved network shows an Azure pill and `Every subscription`; its kind cannot be changed. | azure › Azure networks need an Azure credential and subscription IDs, or none for every subscription |
| Z3 | **Scan now** on the Azure network logs the tenant it signed in to, the resources found in lab-connectivity, and that lab-locked could not be read; the scan completes with **Subscriptions read** and **Resources found**, and shows no client secret, shared key, or ExpressRoute key. | azure › Azure scans map VNets, subnets, gateways, connections, ExpressRoute, peerings, and the Virtual WAN hub; azure › Azure scans keep a subscription's devices when it cannot be read, skip one the credential cannot see, and fail when none can be read; azure › Azure scans never store, return, or log a shared key, an ExpressRoute key, a password, or the client secret |
| Z4 | spoke-app's page shows a **Cloud** card with its **Subscription**, **Location**, address space, and routes; its subnets as interfaces with a **VRF**; a `hub connection` link to core-hub and a solid **Cloud** `VNet peering` link to hub-vnet, whose page links partner-vnet and hub-vpngw; hub-vpngw has an `IPsec tunnel` to br-rtr1, which has the local network gateway's address, and corp-er has two `ExpressRoute VLAN 200` links to the customer router and an `ExpressRoute` link to hub-ergw. | azure › Azure scans map VNets, subnets, gateways, connections, ExpressRoute, peerings, and the Virtual WAN hub |
| Z5 | **Include virtual machines** adds app-vm-1 and app-vm-2 at the next scan; turning it off removes them at the scan after. | azure › Azure scans add virtual machines only when the network includes them, and remove what is gone |
| Q1 | **Add GCP** opens a form with a label on every field and a **Service account key (JSON)** box; a key file that is not a service account's is refused; saving lists the credential as `Service account … · project lab-network-01 · key stored`, never the key; **Test**, then **Run test**, asks for no host and says `Signed in to GCP as … Project lab-network-01 has 2 VPC networks.` | gcp › GCP credentials keep only the key file's email, project, and private key, return the email and project but never the key, and test by listing networks; gcp › GCP credentials refuse what is not a service account key |
| Q2 | **Add network** with **Kind** set to **GCP projects** asks for a **GCP credential** (only GCP ones are offered) and **Projects** instead of targets, regions, and SNMP; a project that is not a project ID is refused; the saved network shows a GCP pill and its projects, and its kind cannot be changed. | gcp › GCP networks need a GCP credential and at least one project ID |
| Q3 | **Scan now** on the GCP network logs the service account it signs in as, the resources found in lab-network-01, and that lab-locked-01 could not be read; the scan completes with **Projects read** and **Resources found**, and shows no private key, tunnel shared secret, or pairing key. | gcp › GCP scans map VPC networks, subnets, peerings, the Cloud Router and its BGP sessions, VPN tunnels, the VLAN attachment, and forwarding rules; gcp › GCP scans keep a project's devices when it cannot be read, and fail when none can be read or the key is refused; gcp › GCP scans never store, return, or log a tunnel's shared secret, a pairing key, or the private key |
| Q4 | cr-central's page shows a **Cloud** card with its **Project**, **Region or zone**, BGP AS, and best routes; **Routing peers (3)**, learned by **GCP**, with their states; cloud links to its VLAN attachment, its VPC network, and `BGP over IPsec` to ha-vpn-central, whose page has two `IPsec tunnel` links: tunnel-0 to wan-rtr1, which has its peer address `203.0.113.46`, and tunnel-1 to branch-peer; prod-network's subnets are interfaces with a **VRF**, peered with shared-network and partner-network; ic-vlan-100 has an `Interconnect VLAN 100` link to the customer router. | gcp › GCP scans map VPC networks, subnets, peerings, the Cloud Router and its BGP sessions, VPN tunnels, the VLAN attachment, and forwarding rules |
| Q5 | **Include VM instances** adds app-gce-1 and app-gce-2 at the next scan; turning it off removes them at the scan after. | gcp › GCP scans add VM instances only when the network includes them, and remove what is gone |

## Hybrid links

Where a cloud network meets a polled router: see [Hybrid links](cloud.md#hybrid-links). These rows run after the WAN, branch, AWS, Azure, and GCP scans.

| ID | Check | Server test |
| --- | --- | --- |
| H1 | core-tgw's page lists its two `IPsec tunnel` links ending on wan-rtr1's GigabitEthernet0/0/1, which has the customer gateway's address, not on hq-wan-rtr1, and a `BGP AS 65010` link, marked inferred, from tunnel 1 to wan-rtr1's Tunnel1 that opens wan-rtr1's page. | hybrid › hybrid links end to end join cloud tunnels, circuits, and BGP sessions to polled routers, and log what they cannot settle; hybrid › hybrid joins: a cloud link's far address ends on the one polled device with that address, on the interface that holds it; hybrid › hybrid joins: BGP sessions lets the session with more evidence win: the tunnel's outside address as well as the AS |
| H2 | wan-rtr1's page lists `IPsec tunnel` links from GigabitEthernet0/0/1 to core-tgw (two) and ha-vpn-central, and a `BGP AS 64512` link from Tunnel1 to core-tgw; its routing peer `169.254.11.1` opens core-tgw's page. br-rtr1's page lists an `IPsec tunnel` link to hub-vpngw, and its routing peer `203.0.113.142` opens hub-vpngw's page. | hybrid › hybrid links end to end join cloud tunnels, circuits, and BGP sessions to polled routers, and log what they cannot settle; hybrid › hybrid joins: BGP sessions pairs a cloud session with the polled router's peer at its address, on the interface that holds the far address; hybrid › hybrid joins: BGP sessions matches a link-local inside address only with the AS or the tunnel's outside address |
| H3 | A WAN scan logs `Hybrid links: joined to core-tgw (AWS), ha-vpn-central (GCP) in other networks.` and that wan-rtr1's BGP peer `169.254.10.1 (AS 64512)` matches 2 cloud BGP sessions, core-tgw's and cr-central's, `Not drawn.` That peer links to no device, wan-rtr1's Tunnel2 link ends at `169.254.10.1`, and cr-central has no link to wan-rtr1. | hybrid › hybrid links end to end join cloud tunnels, circuits, and BGP sessions to polled routers, and log what they cannot settle; hybrid › hybrid joins: BGP sessions notes a router's peer that fits two cloud sessions equally, and draws neither; hybrid › hybrid joins: a cloud link's far address notes an address two polled devices have, and draws neither |

## Map

[The Map](features.md#map). These rows run after the [Hybrid links](#hybrid-links) rows, so the map holds every network of the lab: the WAN, the branch, HQ, the edge, AWS, Azure, and GCP. They take their counts from `GET /api/topology` of every network, the document the page draws. Their IDs follow the MIB rows' because every letter is in use.

| ID | Check | Server test |
| --- | --- | --- |
| M6 | **Map** with **All networks** draws each device of every network once and each link of the topology once, and its summary says `All networks: <n> devices` and `<n> links`; the hybrid `IPsec tunnel` links join wan-rtr1 and core-tgw as cloud links. Devices sit in named layers, **Cloud and WAN** at the top, so core-tgw is above wan-rtr1. The legend names each status, line, and mark in words, and the page links to `Sending diagrams to NerdGram`. | mapLayout › the map model makes a node of each device and each neighbor at the edge, and a line of each link; mapLayout › the map layout puts devices in layers by role: cloud and WAN, core, distribution, access, endpoints; mapLayout › the map layout gives the same network the same layout, in whatever order its devices and links come; mapLayout › the map model lays out groups of linked devices side by side, and devices linked to nothing last; topology › topology export puts several networks in one document, each device once, and checks the ids it is given |
| M7 | Each OSPF, BGP, and shared-subnet link is dashed and every CDP, LLDP, and cloud link solid; the summary counts the inferred ones as `(<n> inferred, dashed)`. dist1 and dist2's Port-Channel2000 is one line, thicker than the rest, whose hover text names both ends' interfaces and `port-channel of 2`. | mapLayout › the map model says what a link is, both ends and how NerdPoll knows of it; mapLayout › the map model curves links between the same two devices apart; topology › topology export gives one network's devices, interfaces, and links in one document, a port-channel as one link with its members |
| M8 | A click on core1 opens its device page; a click on a neighbor NerdPoll did not poll opens nothing. Each device's hover text names it, its role, and its status. | — |
| M9 | **Download SVG**, zoomed in or not, saves `nerdpoll-map-all-networks.svg`: an SVG file of the whole map, titled `NerdPoll map: all networks`, with its own styles (dashed lines included), and no script, link, or focus handle; a browser opens it as an image. | — |
| M10 | With more than 500 devices, the page draws nothing and says `That is <n> devices, more than the 500 the map draws at once. Choose one network or a site to see it here, or see every device on Devices.`, with a link to **Devices**. Choosing a site with fewer draws it, and the address keeps the site. | mapLayout › the map layout wraps a long layer onto rows and draws the most the page allows quickly; mapLayout › the map model draws one site: its devices, their neighbors, and the links between them |
| M11 | Every control works from the keyboard: **Show stale devices** (off asks for the topology without stale devices, and the address keeps it); the map takes the focus, the arrow keys move it, `+` and `-` zoom, and `0` fits it again, as **Fit to screen** does; Tab reaches a device and Enter opens its page. **Tables** shows the same devices and links as two tables, a link's line `Dashed (inferred)` or `Solid`, and a device's name opens its page. | — |

## Crypto inventory

[Crypto scans](crypto.md) of `HQ devices` against the lab's TLS servers (see [The lab](#the-lab)). The rows raise the crypto scan rate on **Settings & outputs** so a scan takes seconds, and put the limits back at the end. Their IDs follow the Ansible inventory's because every letter is in use.

| ID | Check | Server test |
| --- | --- | --- |
| K28 | **Networks** shows no **Crypto scan** on `HQ devices` until an administrator allows it. **Edit** has a **Crypto inventory** fieldset that says what a crypto scan sends; ticking **Allow crypto scans of this network's addresses** asks `I am authorized to scan the addresses of HQ devices …`: **Cancel** leaves it off, and **Allow crypto scans** ticks it. Saved, the row shows `Crypto scans allowed` and **Crypto scan**, and **Edit** says `Allowed by admin`. A cloud network's form has no such fieldset. The audit log has `network.crypto_authorize`. | `crypto.test.ts` allows crypto scans of a network only for an administrator, records who and when, audits it, and refuses it for a cloud network; adds migration 22 |
| K29 | **Settings & outputs** has **Crypto scans** with the four limits; it saves `500`, `64`, `4`, and `2000` and says `Saved the crypto scan limits.`, and saving **Scanning** keeps them. **Crypto scan** on `HQ devices` opens `Crypto scan of HQ devices` with **Discovered devices** chosen: `7 addresses`, `60 TCP ports each`, `420 connections at least`, `at 500 a second`. **Start crypto scan** opens the scan's log on **Crypto inventory**, which says what it sends and at what rate, a line for each open port (`192.0.2.254:443 (fw1.example.com) HTTPS: TLS. TLS 1.3; …`, `192.0.2.1:22 (core1.example.com) SSH: open, not TLS.`), and `Done: 7 addresses, 7 open ports, 6 speaking TLS, 6 certificates`. The audit log has `crypto.scan_start`. | `crypto.test.ts` plans a scan of the discovered devices or every target address; scans at the set rate, a few connections to each address at once; records each open port and what TLS it takes; checks the settings' limits |
| K30 | **Crypto inventory** counts `6` TLS endpoints of `7` open ports, `3` with post-quantum key exchange (`50%`), `3` that take TLS 1.3, `2` that take TLS 1.0 or 1.1, `1` expired certificate of `6`, `1` that expires within 30 days, `4` self-signed, and `3` that do not verify. Each card opens the endpoints or certificates it counts (post-quantum: 3; TLS 1.0 or 1.1: 2, `TLS 1.0` in red; do not verify: 3). The filters narrow the list (EC keys: 3; `access1`: `192.0.2.21:8443`, `RSA 1024`, `Expired`). **Details** of `192.0.2.254:443` shows only TLS 1.3 accepted, X25519MLKEM768 and SecP256r1MLKEM768 marked PQ, its suites, and a chain of two: fw1.example.com (EC P-384) and NerdPoll Lab CA, `Verifies` (the lab trusts its CA); **Download PEM** saves `fw1.example.com.pem`. | `crypto.test.ts` lists versions, suites by version, groups, ALPN, and the chain of each lab server; filters endpoints by version, legacy TLS, key, expiry, TLS, post-quantum, trust, port, address, and text; counts the summary |
| K31 | **Certificates** lists `6`, fw1's once with `2` endpoints. **Expired** gives access1's (`SHA-1 with RSA`, in red); **Expires within 30 days** gives fw1's, `Expires in …`; **Self-signed only** gives 4; a search for `vpn.example` finds fw1's by its name, and **Download** saves `fw1.example.com.pem`, a PEM certificate. | `crypto.test.ts` stores each certificate once by fingerprint; filters certificates by expiry, key, self-signed, and text; serves the PEM; forgets certificates no endpoint sends any more |
| K32 | core1's page has **Cryptography (2)**: 443 with TLS 1.3 and its core1.example.com certificate, and SSH `Not TLS`. **Open in Crypto inventory** shows those 2 endpoints, `Showing only endpoints of one device.` dist2, which runs no TLS server, has no such card. | `crypto.test.ts` joins an endpoint to the device at its address |
| K33 | With a rate of 1 a second, a viewer sees the running crypto scan on **Crypto inventory** and `Crypto scans allowed` on **Networks**, but no **Crypto scan** or **Cancel scan**, and the server answers `403` to both. The administrator's **Cancel scan** asks `Cancel the crypto scan of HQ devices? What it found so far is kept.`; the scan shows `cancelled`, its log `Cancelled by a user.`, and the inventory keeps what earlier scans found. Unticking **Allow crypto scans** warns that saving revokes it and cancels a running crypto scan; saved, the running scan is cancelled, **Crypto scan** is gone, and starting one answers `400`. The audit log has `crypto.scan_cancel` and `network.crypto_revoke`. | `crypto.test.ts` cancels a scan and keeps what it found; revoking cancels the network's scan; a viewer reads the inventory and cannot start or cancel; a crypto scan that was running when NerdPoll stopped is marked failed |

## MIBs and vendors

| ID | Check | Server test |
| --- | --- | --- |
| M1 | **Translate** turns `1.3.6.1.2.1.31.1.1.1.1` into `IF-MIB::ifName`, and `ifName`, `sysName.0`, and `IF-MIB::ifName` into OIDs. An unknown name answers `No loaded MIB defines …`. | config › translates standard OIDs; routes › GET /api/mibs/:id/source and name lookups |
| M2 | **Import MIB files** imports one or several files; a file that imports a module not loaded is refused with that module's name. | config › imports a custom MIB, names products, and refuses bad or dependent files |
| M3 | **Source** opens the imported file's text, for viewers too. | routes › GET /api/mibs/:id/source |
| M4 | **Delete** refuses a MIB another MIB imports, and deletes it once nothing does. | config › imports a custom MIB |
| M5 | The vendor table filters by name or number. | config › translates standard OIDs out of the box |

## Settings and outputs

| ID | Check | Server test |
| --- | --- | --- |
| G1 | **Add NerdGram** saves a connection; the token is never shown again, and the folder field refuses characters other than letters, numbers, spaces, and `_ . / -`. | config › tests the token, syncs discovered networks, and never returns the token |
| G2 | **Test** reports the token's name and scope; a read-only token is reported as unusable. | config › tests the token; config › reports a read-only token as not usable |
| G3 | **Sync now** lists each network's result and path. | config › tests the token, syncs discovered networks |
| G4 | **Delete** on a connection asks first and says diagrams in NerdGram stay. | routes › DELETE /api/nerdgram/:id |
| G5 | **Scanning** saves scans at the same time, history per network, and the viewer-scan switch, and says `Saved settings.` | config › validates settings and records changes |
| G6 | A connection's **combined diagram** of WAN and AWS prod (name, and two or more networks; Save waits for the second) shows in the table, and **Sync now** sends it after every network's own diagram as `Combined/WAN and AWS.mmd`: each device of both networks once, wan-rtr1's two IPsec tunnels ending on core-tgw's tunnel interfaces, while WAN's own diagram keeps core-tgw at its edge. A sync of only WAN sends it too; a sync of another network does not. | hybrid › combined diagrams › draw each device of several networks once, with hybrid links between real devices, sent on sync and after a scan |
| G7 | A combined diagram named like a network (`wan`, whose diagram would be the WAN network's) is refused with the clash named; turning it off removes it. | hybrid › combined diagrams › needs two networks that exist and a name no network's diagram has |

## Webhooks

An endpoint NerdPoll tells about changes: see [Webhooks](webhooks.md). The rows use the lab's [webhook endpoint](#the-lab) and the network `AWS prod` from [Cloud accounts](#cloud-accounts), and run after [Settings and outputs](#settings-and-outputs). They delete their endpoints at the end.

| ID | Check | Server test |
| --- | --- | --- |
| O1 | **Settings & outputs** has **Webhooks**, empty: `No webhook yet. Add one to hear about changes without opening NerdPoll.` **Add webhook** starts with **A device stops answering**, **A device answers again**, **A device presents a different SSH host key**, **A scan fails**, **A NerdGram sync fails**, **A feed delivery fails**, and **A cloud region, subscription, or project cannot be read** ticked. Saving an `http://` address says `url: Use an https:// address, or turn on Allow plain HTTP for this endpoint.`; ticking **Allow plain HTTP for this endpoint** shows a warning, and it saves. The row shows only the address's origin, `Slack`, and a `Plain HTTP` pill; neither the page nor the API shows the rest of the address. | `webhooks.test.ts` stores the address and secret encrypted and never returns them; checks the address, the name, and the events |
| O2 | **Send test** says `Lab alerts: Delivered: HTTP 204.`, and the endpoint gets a Slack message `*NerdPoll1337 · 1 test event*`. **Edit** shows the address field empty with `Leave empty to keep the address`; adding a signing secret keeps the address, shows a `Signed` pill, and the next delivery is signed. **Deliveries** lists both, newest first: `1 test event`, `delivered`, `1 attempt`, `HTTP 204`. | `webhooks.test.ts` sends a signed test delivery and logs it; sends Slack and Microsoft Teams messages; keeps the address and secret on a change that leaves them empty, and replaces or removes them |
| O3 | An endpoint at `/hook/fail`: **Send test** says `Lab failing: Not delivered: HTTP 500.` in a red banner, and the row shows `failed` and `HTTP 500.` At `/hook/redirect` it says `Not delivered: HTTP 302: the endpoint redirects, and NerdPoll does not follow redirects. Use the final address.` | `webhooks.test.ts` retries a server error after 1, 5, 30, and 120 minutes, then gives up; does not follow a redirect, does not retry a refusal, and times out; names neither the address nor the secret when it cannot connect |
| O4 | Scanning `AWS prod` sends `Lab alerts` one signed message, `*NerdPoll1337 · AWS prod: 1 cloud read failing*` with `• AWS prod: could not read eu-west-1. See the scan's log.`; the endpoint that is turned off gets nothing. **Deliveries** shows it `delivered`. | `webhooks.test.ts` tells an endpoint about new, unreachable, and returning devices and lost links, with only the events it chose; that a device presented a different SSH host key; that a cloud scan failed, and which scopes could not be read; that a NerdGram sync failed |
| O5 | **Scanning** saves **Delivery log (days)**. **Delete** on each endpoint asks `Delete the webhook <name> and its delivery log?` and says `Deleted <name>.`; the list is empty again, and the audit log has `webhook.delete` and not the address. | `webhooks.test.ts` deletes finished deliveries past the delivery log's days; keeps the delivery log 30 days by default, 1 to 365; adds migration 16 |

## Users, audit log, and profile

| ID | Check | Server test |
| --- | --- | --- |
| U1 | **Add user** creates a viewer or an administrator, and the list shows every account. A generated password is shown once in a warning banner. | auth › lets admins create, edit, reset, and delete users; routes › GET /api/users |
| U2 | Editing your own name in **Users** updates the name in the sidebar at once. | — |
| U3 | **Reset password**, **Unlock**, **Reset 2FA**, and **Delete** work, each asking first except **Unlock**; the built-in admin cannot be deleted or demoted, and you cannot delete yourself. | auth › lets admins create, edit, reset, and delete users; routes › POST /api/users/:id/mfa/reset |
| L1 | **Audit log** lists sign-ins and every change, newest first, and searches. | config › validates settings and records changes |
| P1 | **Profile** saves your details and says `Saved details.` | auth › keeps non-admins out of user administration but lets them edit their own profile |
| P2 | Changing your password signs out your other sessions, and the sessions list updates. | auth › forces the first password change; routes › POST /api/profile/sessions/revoke-others |
| P3 | Turning on two-factor shows a QR code and the secret, then recovery codes once; the count of codes left shows after a reload. | auth › sets up TOTP |
| P4 | **Sign out other sessions** asks first and leaves this session signed in. | routes › POST /api/profile/sessions/revoke-others |
| P5 | The built-in admin's **Profile** shows two-factor sign-in as on, with no **Turn off**, and says how to move it to a new phone. | auth › must set up two-factor sign-in after the password change |

## API tokens

Bearer tokens for scripts: see [API tokens](api.md#api-tokens). The rows sign in as `tara`, an administrator with two-factor sign-in, and call the API as a script does, with the token and no session. They leave the scan token for the [Every page](#every-page) rows.

| ID | Check | Server test |
| --- | --- | --- |
| K5 | **API tokens** is empty: `No API token yet. Create one for each script, with the smallest role it needs.` **Create token** expires after 90 days unless changed; a wrong code says `That code did not work. Enter the current six-digit code from your authenticator app.` and empties the field. With a current code it shows `The token is ready. Copy it now: it is not shown again.` and the token, `np_` and 43 more characters; **Copy** puts it on the clipboard. The list shows its name, its first 11 characters, `Viewer`, `by tara`, and `Never used`, and never the token again. | `tokens.test.ts` creates a token once, stores only its hash, and never shows it again; needs a current authenticator code, not a recovery code, and two-factor sign-in turned on |
| K6 | A viewer token reads (`GET /api/auth/me` names `tara` and the token), is refused a change with `403`, and gets `An API token cannot be used here. Sign in to the web interface for this.` from `/api/users`. The list shows `just now` and `from 127.0.0.1 · 4 calls`; the audit log has `token.use` by `tara via token <prefix>` with `POST /api/networks → 403`. | `tokens.test.ts` a viewer token reads, and records when and from where it was used; can never reach sign-in, profiles, users, or tokens; `routes.test.ts` gives each token role exactly what its Who allows |
| K7 | A scan token starts a scan of `HQ devices` (`202`); the scan says `started by tara via token <prefix>`, and so does `scan.start` in the audit log. It cannot create a network. | `tokens.test.ts` a scan token starts and cancels scans but changes no configuration, and its writes are audited |
| K8 | **Delete** asks `Delete the API token Inventory export? Scripts that use it stop working at once.` and says `Deleted Inventory export. It no longer works.`; the token then answers `401` with `The API token is not valid: it is unknown, expired, or was deleted.`, and the audit log has `token.delete`. | `tokens.test.ts` refuses an unknown, expired, or deleted token, even beside a good session; stops working when its creator is disabled, deleted, or no longer an administrator |

## Metrics

[Monitoring](monitoring.md). The rows read `/api/metrics` as Prometheus does, with only a viewer token named `Prometheus` that `tara` makes, and compare the numbers before and after a scan or a sync. They delete the token and the connection they add.

| ID | Check | Server test |
| --- | --- | --- |
| K13 | Without its token, `/api/metrics` answers `401`. After scans of `HQ devices` and `AWS prod`, the token reads `text/plain; version=0.0.4; charset=utf-8`: `nerdpoll_scans_total{network="HQ devices",status="completed"}` and the scan duration count rose by 1, `nerdpoll_last_scan_success` is 1, and `nerdpoll_devices` for `up`, `reachable`, and `unreachable` match the **Devices** totals for `HQ devices`. `nerdpoll_cloud_collection_errors_total{network="AWS prod",provider="aws"}` rose by 1 and `nerdpoll_cloud_scopes_unread` is 1, for eu-west-1. Signed in, `/api/metrics` opens in the browser. **API tokens** shows the token used `from 127.0.0.1 · 2 calls`, and the audit log has no `token.use` for it. | `metrics.test.ts` is for signed-in users and API tokens, in the Prometheus text format; counts scans, their duration, devices by status, and each network's last scan; counts a failed scan, and a scan cancelled before it started without a duration; counts cloud collection errors and the scopes the last cloud scan could not read; `routes.test.ts` refuses it to an anonymous caller |
| K14 | **Sync now** on `Lab NerdGram` adds 1 to `nerdpoll_consumer_syncs_total{consumer="Lab NerdGram",result="ok"}` and sets its last sync success to 1. On a connection to an address where nothing listens, every network with devices fails: it adds 1 to `result="partial"`, or to `result="failed"` when no network is skipped for having no devices, and sets last sync success to 0. Once that connection is deleted, it is gone from the metrics. | `metrics.test.ts` counts NerdGram syncs by result, and shows each connection's last sync |

## Topology export

[Using NerdPoll with other tools](integrations.md). The row reads a network's topology as another tool does, with only a viewer token named `Topology export` that `tara` makes, and deletes the token.

| ID | Check | Server test |
| --- | --- | --- |
| K17 | After a scan of `HQ devices`, the token reads `GET /api/networks/<id>/topology`: `format` is `nerdpoll.topology`, `schemaVersion` 1, `networks` is `HQ devices` alone, and `devices` are the devices the **Devices** list shows for `HQ devices`, with more interfaces than devices. The **Links (n)** heading on `core1.example.com`'s page counts the links the document has for it. `GET /api/topology?networkIds=<id>,<id>` lists the network and its devices once. Without the token, the export answers `401`. **API tokens** shows the token used `2 calls`. | `topology.test.ts` gives one network's devices, every interface, and its links, a port-channel as one link with its members, the same links as each device's page; puts several networks in one document, each device once, and checks the ids; leaves stale devices out and adds endpoints when asked; answers a viewer token; `hybrid.test.ts` the topology export has every device page's links, hybrid ones included, and joins two networks' devices; `routes.test.ts` refuses both routes to an anonymous caller |

## HTTP feeds

[Using NerdPoll with other tools](integrations.md#push-the-topology-after-each-scan). The lab's fake NerdGram is also a feed receiver: `POST /feed/ok…` answers `204`, `/feed/fail` `500`, and `GET /feed/received` lists what it got, each body decompressed, with its signature header. The rows check the signature with the secret they set, and delete their feeds at the end.

| ID | Check | Server test |
| --- | --- | --- |
| K18 | **Settings & outputs** has **HTTP feeds**, empty: `No feed yet. Add one to send each network's topology to another app after every scan.` **Add feed** starts with **Every network, including ones added later** and **Send after scans** on and **Leave out stale devices** off; with **Only the networks I choose** and no network ticked, **Save feed** is disabled. Saving an `http://` address says `url: Use an https:// address, or turn on Allow plain HTTP for this feed.`; ticking **Allow plain HTTP for this feed** shows a warning, and `Lab inventory` saves with `HQ devices` and a signing secret. The row shows only the address's origin, `After each scan`, `HQ devices`, and `Signed` and `Plain HTTP` pills, and its five actions wrap inside their cell so the table is no wider than its card, at 1100 pixels too; neither the page nor the API shows the rest of the address or the secret, and **Edit** leaves the address empty and says a secret is stored. | `feeds.test.ts` stores the address and secret encrypted and never returns them; checks the address, the name, and the networks; keeps the address and secret on a change that leaves them empty, and replaces or removes them; is for administrators only; `keys.test.ts` re-encrypts every secret |
| K19 | **Send test** says `Lab inventory: Delivered: HTTP 204.`; the receiver gets a `test` event, `nerdpoll.feed.test`, whose `X-NerdPoll-Signature` checks out with the secret. **Send now** says `Lab inventory: Sent 1 network.`; the receiver gets a `topology` event, signed, whose `format` is `nerdpoll.topology` and whose devices are the **Devices** list for `HQ devices`. **Deliveries** lists both, newest first: `HQ devices`, `Send now`, `delivered`, `1 attempt`, `HTTP 204`, and the device count, then `Test`. | `feeds.test.ts` sends a signed test body that is not a topology, and logs it; Send now sends every network the feed takes, or one of them, and refuses a feed that is off; gzip-compresses a body over the size limit and signs the JSON before compression |
| K20 | A scan of `HQ devices` posts its topology to `Lab inventory` once; **Deliveries** shows it `After a scan`, and `nerdpoll_feed_deliveries_total{feed="Lab inventory",result="delivered"}` rises by 1, with last delivery success 1. A feed `Lab failing` to an address that answers `500`, with **Send after scans** off, shows `Only with Send now`; **Send now** says `Lab failing: Sent 0 of 1 networks. HQ devices: HTTP 500. Trying again in 1 minute.`, its row shows `retrying`, and **Deliveries** shows when it tries next. | `feeds.test.ts` posts each network's topology after a scan, signed, the same as the topology export, only to the feeds that take it; retries a server error after 1, 5, 30, and 120 minutes, then gives up, raises feed.failed, and counts it; replaces a delivery still waiting with a newer one of the same network; leaves stale devices out when the feed asks; fails a delivery at once when its network was deleted or the key cannot read the address |
| K21 | **Delete** on each feed asks `Delete the feed <name> and its delivery log?` and says `Deleted <name>.`; the list is empty again, and the audit log has `feed.delete` and `feed.send` and neither the address's path nor the secret. | `feeds.test.ts` deletes finished deliveries past the delivery log's days; adds migration 20 |

## Prometheus targets

[Using NerdPoll with other tools](integrations.md#prometheus). The row reads the target list as Prometheus does, with only a viewer token named `Prometheus SD` that `tara` makes, and deletes the token.

| ID | Check | Server test |
| --- | --- | --- |
| K22 | After a scan of `HQ devices`, the token reads `GET /api/integrations/prometheus`: one target per device the **Devices** list shows as read over SNMP, across every network, and none read over SSH alone or from a cloud; every label value is a string, and no label holds a credential's name. `?networkId=<id>` gives `HQ devices`' SNMP devices, and `core1.example.com`'s labels name it, its device ID, `HQ devices`, and its vendor. `?vendor=` in lower case gives that vendor's devices; a vendor with no device gives `[]`. Without the token, it answers `401`. **API tokens** shows the token used `4 calls`. | `integrations.test.ts` lists every SNMP-polled device in Prometheus's format with its labels, and leaves out SSH-only devices and cloud resources; filters by network, status, vendor (case ignored), and stale devices; keeps an unreachable device as a target; answers `[]` when nothing matches, `404` for an unknown network, and `400` for a bad query; is for any signed-in user and a viewer API token; `routes.test.ts` refuses it to an anonymous caller |

## NetBox

[NetBox](integrations.md#netbox). The lab's fake NerdGram is also a fake NetBox 4.7 at `/netbox` (`server/test/fakeNetbox.ts`), which keeps what it is sent and refuses what NetBox refuses. Its tokens are `placeholder-lab-netbox-token`, which can write, and `placeholder-lab-netbox-readonly`, which can only read. The rows read NetBox back through its own REST API with the lab token, and delete their connection at the end.

| ID | Check | Server test |
| --- | --- | --- |
| K23 | **Settings & outputs** has **NetBox**, empty: `No NetBox connection yet. Add one to keep a NetBox up to date with what NerdPoll discovers.` **Add NetBox** starts with **Every network, including ones added later** and **Sync after scans** on and **Delete removed devices** off; ticking **Delete removed devices** warns that the next sync deletes a device that Remove after took out, with its interfaces, their addresses, and its cables, and only devices NerdPoll created. With **Only the networks I choose** and no network ticked, **Save connection** is disabled. Saving an `http://` address says `url: Use an https:// address, or turn on Allow plain HTTP for this connection.`; ticking that shows a warning that the token crosses the network unencrypted, and it saves: `Saved Lab NetBox. Use Test, then Dry run, to check it.` The row shows the address, `Only with Sync now`, `HQ devices`, **Plain HTTP**, and `Never`; neither the page nor `GET /api/netbox` holds the token. **Test** with the read-only token says `Lab NetBox: Connected to NetBox 4.7.7. The token can read devices. Run a dry run to see what a sync would write.` and the row shows `NetBox 4.7.7`. **Edit** shows `A token is stored. Leave empty to keep it.`; with a token NetBox does not know, **Test** says `Lab NetBox: NetBox answered 403 to GET /api/status/: Invalid v1 token. Check the API token, that it is write enabled, and that its user has the permissions in the NetBox section of the docs.` | `netbox.test.ts` stores the token encrypted, never returns it, and checks the address; tests the connection; sends a v2 token as Bearer; adds migration 21 |
| K24 | With the write token, **Dry run** opens `Dry run: Lab NetBox`: `Would create <n>, change 0, and leave 0 as they are.`, `Nothing was written to NetBox.`, and a **Create** line for the tag `NerdPoll`, the custom field `nerdpoll_device_id`, and each device of `HQ devices` read over SNMP or SSH. NetBox still has no device, and the row still says `Never`. **Sync now** opens `Sync: Lab NetBox`: `Created <n>, changed 0, <n> unchanged.`, and the row shows **ok**. NetBox then has each of those devices, at its own site or else the network's site `HQ`, tagged `nerdpoll`, with its NerdPoll device ID in `nerdpoll_device_id` and a primary IPv4 address. A second **Dry run** says `Would create 0, change 0, and leave <n> as they are.` The dashboard's **Outputs** card lists `Lab NetBox` as **NetBox**, `synced` just now, **ok**. | `netbox.test.ts`: a dry run writes nothing; a sync creates devices, interfaces, addresses, cables from LLDP, and VLANs, each tagged, then changes nothing; the dashboard shows the last sync without the address or token |
| K25 | Someone renames one of NerdPoll's devices in NetBox and adds a device of their own with its old name. **Dry run** lists one line: **Change**, `device`, the device's name, `name`. **Sync now** says `Created 0, changed 0, <n> unchanged. 1 refused by NetBox.` with an **Error** line `Not changed: NetBox answered 400…`, and the row shows **partial**; their device is left as it was, untagged and `planned`. Once they delete theirs, **Sync now** says `Created 0, changed 1, <n> unchanged.` and NerdPoll's device has its name back, with the same NerdPoll device ID. | `netbox.test.ts`: keeps the fields it maps in step and leaves the rest alone; leaves alone what someone else made; a write NetBox refuses is reported and the sync goes on |
| K26 | **Delete** asks `Delete the NetBox connection Lab NetBox? Nothing in NetBox is changed.` and says `Deleted Lab NetBox. Nothing in NetBox was changed.`; the list is empty again and NetBox keeps every device. The audit log has `netbox.create`, `netbox.update`, `netbox.sync`, and `netbox.delete`, and neither token. | `netbox.test.ts`: deletes a device only when Remove after removed it and Delete removed devices is on; syncs after a scan when asked, only the networks it takes, and leaves stale devices alone; device ids are never used twice |

## Ansible inventory

[Ansible](integrations.md#ansible). The row reads the inventory as an inventory script does, with only a viewer token named `Ansible inventory` that `tara` makes, and deletes the token.

| ID | Check | Server test |
| --- | --- | --- |
| K27 | After a scan of `HQ devices`, a viewer API token reads `GET /api/integrations/ansible`: `_meta.hostvars` has one host per device the **Devices** list shows as read over SNMP or SSH with an address, across every network, and none from a cloud; each host's `ansible_host` is its management address and `nerdpoll_device_id` its ID. Every group is `{hosts}` with a name of lower case letters, digits, and underscores, and every host is in its network's group (none when its network was deleted) and in its vendor's group; no credential's name is in the answer. `?networkId=<id>` gives `HQ devices`' hosts. Without the token, it answers `401`. | `integrations.test.ts` lists every device polled at an address in the format of an inventory script's `--list`, grouped by network, site, role, vendor, and platform, and leaves out cloud resources; filters by network, status, and stale devices; keeps a device whose network was deleted, with no network group; gives two devices with one name each its own host; answers an empty inventory, `404` for an unknown network, and `400` for a bad query; is for any signed-in user and a viewer API token; makes names safe for Ansible groups; `routes.test.ts` refuses it to an anonymous caller |

## Encryption key rotation

[Rotate the key](data-and-backups.md#rotate-the-key). The lab cannot be stopped mid-suite, so these rows, and the [Backups](#backups) rows, start a NerdPoll of their own (`e2e/tests/ownServer.ts`) from `server/dist` (build it with `npm run build --prefix server`) on port 8799, with a temporary data folder and a key file. They set the built-in admin's password and two-factor sign-in, and add a NerdGram connection to the lab's fake NerdGram and a webhook endpoint with a signing secret on its `/hook/ok/` path. These rows then stop it, run `node server/dist/index.js rotate-key`, and start it again.

| ID | Check | Server test |
| --- | --- | --- |
| K9 | `rotate-key` beside the running server exits 1 with `NerdPoll is running on this data folder (it was last seen <n> seconds ago), so nothing was changed.` Once it is stopped, the command exits 0 with `Re-encrypted 4 stored secrets under the new key and checked that each decrypts. Recovery codes keep working.`; `secret.key` holds a new key, mode 600, that the output never shows, and no `secret.key.new` is left. After a restart, the admin signs in with an authenticator code, NerdGram **Test** says `Connected as token "lab" with read-write scope.`, **Send test** says `Rotation alerts: Delivered: HTTP 204.` and the delivery is signed, and the audit log has `key.rotate` with no user and `4 stored secrets re-encrypted under a new key`. | `keys.test.ts` re-encrypts every secret, each still readable through its own store, and recovery codes and TOTP keep working; with a key file: makes the new key, puts it in secret.key, and never prints a key; refuses while a server runs on the data folder |
| K10 | A recovery code saved before the rotation signs in after it, and the profile then says `9 unused recovery codes remain.` | `keys.test.ts` re-encrypts every secret, each still readable through its own store, and recovery codes and TOTP keep working; can be carried over to a box with another key |

## Backups

[Back up](data-and-backups.md#back-up) and [Verify a backup](data-and-backups.md#verify-a-backup). These rows start a NerdPoll of their own, as the [Encryption key rotation](#encryption-key-rotation) rows do, with the webhook endpoint `Backup alerts`.

| ID | Check | Server test |
| --- | --- | --- |
| K11 | `backup` beside the running server exits 0 with `Wrote backups/nerdpoll-<UTC time>.db in the data folder, and checked it:`, `Integrity check: ok.`, `Schema: migration 21, the current one.`, and `Secrets: 4 stored secrets decrypt with the current key.`; the file is mode 600 and the output never shows the key. `verify-backup` of it says `The backup is good.`, and says the same when the backup comes on standard input (`verify-backup -`). A copy with its pages overwritten fails with `It is damaged; use another backup.` The audit log has `backup.create` with no user, the file name, and `4 stored secrets; checked with the current key`. | `backup.test.ts` copies a running NerdPoll into a standalone 0600 file in backups/, checks it, and records it; passes a good backup, read from a file or from input, and never changes it; fails a damaged file, a file that is not a NerdPoll backup, and one from a newer NerdPoll |
| K12 | With NerdPoll stopped, an empty data folder gets the key; `verify-backup` of the backup passes there, and the backup becomes its `nerdpoll.db`. NerdPoll starts on it; the admin signs in with an authenticator code; NerdGram **Test** and **Send test** on `Backup alerts` work. A webhook endpoint added after the backup is not there, and neither is the backup's own `backup.create` entry. | `backup.test.ts` copies a running NerdPoll into a standalone 0600 file in backups/, checks it, and records it; fails under another key, says how to check a backup from before a rotation, and lists values it cannot read |

## Upgrades

[Upgrading](upgrading.md). These rows start a NerdPoll of their own, as the [Backups](#backups) rows do, on a data folder the first build left: its key file and a database at migration 1, with the first build's stored formats.

| ID | Check | Server test |
| --- | --- | --- |
| K15 | `verify-backup` of a copy of the old database says `Schema: migration 1, from an older NerdPoll. The 20 newer migrations NerdPoll applies when it starts on it apply cleanly.` and `Secrets: 3 stored secrets decrypt with the current key.` NerdPoll starts on it; the admin signs in with the old password and authenticator code. **Devices** lists the 2 devices of `Old HQ`; `old-core` shows its model, 2 interfaces with `192.0.2.1/24`, and a neighbor that links to `old-dist`. **Credentials** lists `Old community` as `SNMP v2c`; NerdGram **Test** on `Old NerdGram` says `Connected as token "lab" with read-write scope.`; the audit log has the old `network.create` entry. | `upgrade.test.ts` upgrades a first-build database to the current schema with every row, value, and secret, and the app works on it; leaves the database as it was before a migration that fails |
| K16 | Once a newer NerdPoll has changed the database, NerdPoll exits 1 at start with `This database was changed by a newer NerdPoll (migration <n>; this version knows up to <n-1>), so this version does not start on it. Start the newer version, or restore the backup made before the upgrade.` The database is unchanged and holds no server presence. With the database as it was before, it starts and the admin signs in. | `upgrade.test.ts` refuses to start on a database a newer NerdPoll has changed, and changes nothing |

## Viewers

| ID | Check | Server test |
| --- | --- | --- |
| R1 | A viewer sees no **Users**, **API tokens**, **Audit log**, or **Settings & outputs** in the sidebar, and opening those addresses goes to the dashboard. The dashboard shows the **Outputs** card without **Manage outputs**. | — |
| R2 | A viewer sees no add, edit, or delete buttons on any page; credentials show name, kind, and description only. | config › shows non-admins names only and refuses changes |
| R3 | The server refuses every administrator route to a viewer, and scan routes unless **Let viewers start and cancel scans** is on. | routes › refuses admin routes, and scan routes unless allowed, to a viewer |
| R4 | With viewer scans off, **Scans** tells a viewer that an administrator starts scans. | — |

## Every page

| ID | Check | Server test |
| --- | --- | --- |
| E1 | Every page shows `Loading …` while it loads, and an empty state when there is nothing. | — |
| E2 | An error shows in a red banner near the top of the page, scrolled into view; a success shows in a green banner. | — |
| E3 | Every button that sends a request is disabled until it returns, so a double click does one thing; a double click on **Delete** opens one question, and one yes deletes once. | — |
| E4 | Every dialog puts focus in its first field, keeps Tab inside it, and closes on Escape, the backdrop, or ✕. | — |
| E5 | Every destructive action asks first, in NerdPoll's own dialog and never the browser's, and the button says **Delete**. The dialog repeats **Delete** on a red button beside **Cancel**, starts with focus on **Cancel**, keeps Tab inside, and ignores a click outside it. **Cancel**, Escape, or ✕ deletes nothing. No row of this list may open a browser `confirm`, `alert`, or `prompt`. | — |
| E6 | The browser console shows no script errors on any page. The only network errors it logs are requests the server refused on purpose: `/api/auth/me` before sign-in, a wrong password, or a form the page answers with a message. | — |
| E7 | Every API call the web app makes is to a route the server has. | `node scripts/check-routes.mjs` |
| E8 | The same thing looks the same on every page, as an administrator at 1280 px wide. Every time that says how long ago (`3 min ago`, `in 2 h`, `just now`) shows its exact time on hover and stays on one line, and so does an exact time in a table, like the audit log's. No table is wider than its card, and no row's actions sit past its edge. A list's search box and filters sit inside its card, above the table, never in the page heading. A page's buttons and a card's action stay at the right of its heading, however long the lead, and a link there is a small button. No dialog's submit button says only **Save**: it names what it saves. | — |

## See also

- [Developing](developing.md)
- [Features](features.md)
- [HTTP API](api.md)
