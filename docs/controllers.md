# Reading network controllers

How NerdPoll reads the devices that UniFi, Meraki, Juniper Mist, Aruba Central, or Catalyst Center manages, what you set up for it, and what each scan stores.

[Back to the documentation index](README.md)

A controller already knows its gateways, switches, and access points. NerdPoll asks it for them over its API, so those devices need no SNMP and no SSH. Administrators set up the credential and the network. Everyone can browse the results.

## Contents

- [What NerdPoll reads](#what-nerdpoll-reads)
- [UniFi](#unifi)
  - [Make a UniFi API key](#make-a-unifi-api-key)
  - [Add the UniFi credential](#add-the-unifi-credential)
  - [The console's certificate](#the-consoles-certificate)
  - [Add a UniFi network](#add-a-unifi-network)
  - [The calls NerdPoll makes to UniFi](#the-calls-nerdpoll-makes-to-unifi)
- [Meraki](#meraki)
  - [Make a Meraki API key](#make-a-meraki-api-key)
  - [Add the Meraki credential](#add-the-meraki-credential)
  - [Add a Meraki network](#add-a-meraki-network)
  - [The calls NerdPoll makes to Meraki](#the-calls-nerdpoll-makes-to-meraki)
- [Juniper Mist](#juniper-mist)
  - [Make a Mist API token](#make-a-mist-api-token)
  - [Add the Mist credential](#add-the-mist-credential)
  - [Add a Mist network](#add-a-mist-network)
  - [The calls NerdPoll makes to Mist](#the-calls-nerdpoll-makes-to-mist)
- [Aruba Central](#aruba-central)
  - [Make an Aruba Central client](#make-an-aruba-central-client)
  - [Add the Aruba Central credential](#add-the-aruba-central-credential)
  - [Add an Aruba Central network](#add-an-aruba-central-network)
  - [The calls NerdPoll makes to Aruba Central](#the-calls-nerdpoll-makes-to-aruba-central)
- [Catalyst Center](#catalyst-center)
  - [Make a Catalyst Center user](#make-a-catalyst-center-user)
  - [Add the Catalyst Center credential](#add-the-catalyst-center-credential)
  - [Add a Catalyst Center network](#add-a-catalyst-center-network)
  - [The calls NerdPoll makes to Catalyst Center](#the-calls-nerdpoll-makes-to-catalyst-center)
- [What a scan stores](#what-a-scan-stores)
  - [Sites](#sites)
  - [Offline and removed devices](#offline-and-removed-devices)
  - [Devices NerdPoll also polls itself](#devices-nerdpoll-also-polls-itself)
  - [Sites that cannot be read](#sites-that-cannot-be-read)
- [Security](#security)
- [See also](#see-also)

## What NerdPoll reads

| Controller | Devices | Ports | Neighbors |
| --- | --- | --- | --- |
| [UniFi](#unifi) | Gateways, switches, and access points | Name, label, state, speed, and bundle | LLDP |
| [Meraki](#meraki) | Security appliances, switches, access points, and cellular gateways | Name, label, state, speed, and VLANs | LLDP and CDP on switch ports |
| [Juniper Mist](#juniper-mist) | Gateways, switches, and access points | Name, state, and speed | LLDP |
| [Aruba Central](#aruba-central) | Switches and stacks, gateways, wireless controllers, and access points | Name, label, state, speed, bundle, and VLANs | As Central names them |
| [Catalyst Center](#catalyst-center) | Routers, switches, wireless controllers, and access points | Name, label, state, speed, and access VLAN | The links of its topology |

- **Each device** has its model, version, and serial number, and its management address. A gateway, a switch, or a router also has the addresses of its ports and VLANs that the controller gives.
- **Pairs:** two Meraki appliances that are a warm spare pair.
- **Endpoints:** wired hosts with their port, when the network collects them.

Wireless clients are not read. Cameras, sensors, phones, Mist Edge, and other products that are no network devices are left out, and the scan's log says how many.

## UniFi

NerdPoll reads a console on your own network: a UniFi gateway or Cloud Key, or a self-hosted UniFi OS Server. It asks the console itself, not Ubiquiti's cloud.

### Make a UniFi API key

1. Sign in to the console, and open the **Network** application.
2. Open **Settings** › **Control Plane** › **Integrations**. Some versions put **Integrations** in another place in the settings.
3. Create an API key, and copy it. The console shows it once.

If there is no **Integrations** page, update the Network application first. A UniFi key has the rights of the account that made it, so make it with an account that can only view, if your version lets such an account make one. NerdPoll only reads, whatever the key allows.

### Add the UniFi credential

On **Credentials**, choose **Add credential** › **Add UniFi**.

| Field | What to enter |
| --- | --- |
| **Console address** | `https://` and the console's address or name, such as `https://192.0.2.1`, with the port when it is not 443. |
| **API key** | The key you copied. |
| **Certificate** | The console's certificate, when it made its own. See [The console's certificate](#the-consoles-certificate). |
| **TLS name** | The name in the certificate, when it is not the address above. |

**Test** signs in and lists the sites the key can read.

### The console's certificate

NerdPoll checks the console's certificate before it sends the key. A console makes its own certificate until you give it another, and no system trusts that one. Paste it into **Certificate**.

To read it, run this on a computer you trust, on the console's own network:

```bash
openssl s_client -connect 192.0.2.1:443 -showcerts </dev/null 2>/dev/null | openssl x509
```

To see the names in it:

```bash
openssl s_client -connect 192.0.2.1:443 </dev/null 2>/dev/null | openssl x509 -noout -text | grep -E "Subject:|DNS:"
```

If the console's address is not among the names, enter one of them under **TLS name**. When the console gets a new certificate, paste that one: the scan fails until you do, and says why.

A certificate from your own CA works too: paste the CA's certificate, or [add the CA to NerdPoll](https.md) for everything it connects to.

### Add a UniFi network

On **Networks**, choose **Add network**, and set **Kind** to **UniFi console**.

| Field | What to enter |
| --- | --- |
| **UniFi credential** | The credential from the step before. |
| **Sites** | One site name per line. Empty reads every site of the console, also one added later. |
| **Collect endpoints** | Also store the wired hosts, with their ports and addresses. |
| **Site** | One name for every device. Empty gives each device its UniFi site. |

Then **Scan now**, or set a schedule.

### The calls NerdPoll makes to UniFi

Every call is a `GET`. There are no others.

| Call | What it gives |
| --- | --- |
| `GET /proxy/network/integration/v1/sites` | The sites |
| `GET /proxy/network/integration/v1/sites/{site}/devices` | The devices of a site, with name, model, version, address, and state |
| `GET /proxy/network/integration/v1/sites/{site}/devices/{device}` | A device's ports, only when the next call is refused |
| `GET /proxy/network/api/s/{site}/stat/device` | Port labels, port addresses, networks, bundles, serial numbers, and LLDP neighbors |
| `GET /proxy/network/api/s/{site}/stat/sta` | The hosts, only when the network collects endpoints |

The first three are Ubiquiti's documented API. It has no neighbors and no port labels, so NerdPoll also makes the last two, which are the ones the console's own pages use. Ubiquiti does not document them, and an update can change them. When the console refuses them, NerdPoll stores the devices and the states of their ports, and the scan's log says what is missing.

## Meraki

NerdPoll reads the Meraki dashboard's API over the internet, so the computer NerdPoll runs on needs HTTPS to the region's address.

### Make a Meraki API key

1. In the dashboard, make an administrator with **read-only** access to the organization, or to the networks NerdPoll should read.
2. Sign in as that administrator, and open the profile page.
3. Under **API access**, generate an API key, and copy it. The dashboard shows it once.

The key has the rights of its administrator. API access must be on for the organization.

### Add the Meraki credential

On **Credentials**, choose **Add credential** › **Add Meraki**.

| Field | What to enter |
| --- | --- |
| **Region** | Where the dashboard account is. Most accounts are under **Worldwide**. Canada, China, India, and the US government have their own. |
| **API key** | The key you copied. |

**Test** signs in and lists the organizations the key can read.

### Add a Meraki network

On **Networks**, choose **Add network**, and set **Kind** to **Meraki organizations**.

| Field | What to enter |
| --- | --- |
| **Meraki credential** | The credential from the step before. |
| **Organizations and networks** | One per line. An organization's name reads all of its networks. `Example Retail / Store 7` reads one. Empty reads everything the key can read. |
| **Collect endpoints** | Also store the wired hosts, with their ports and addresses. |
| **Site** | One name for every device. Empty gives each device the Meraki network it is in. |

Then **Scan now**, or set a schedule. The dashboard limits how many calls an organization answers in a second. NerdPoll makes two at a time, and waits as long as the dashboard tells it to.

### The calls NerdPoll makes to Meraki

Every call is a `GET`. There are no others.

| Call | What it gives |
| --- | --- |
| `GET /api/v1/organizations` | The organizations |
| `GET /api/v1/organizations/{organization}/networks` | The networks of an organization |
| `GET /api/v1/organizations/{organization}/devices` | The devices, with name, model, version, serial number, and address |
| `GET /api/v1/organizations/{organization}/devices/availabilities` | Which devices are online |
| `GET /api/v1/organizations/{organization}/uplinks/statuses` | WAN addresses, and which appliance of a pair is the primary |
| `GET /api/v1/organizations/{organization}/switch/ports/bySwitch` | Port labels and VLANs |
| `GET /api/v1/organizations/{organization}/switch/ports/statuses/bySwitch` | Port states and speeds |
| `GET /api/v1/organizations/{organization}/switch/ports/topology/discovery/byDevice` | LLDP and CDP neighbors |
| `GET /api/v1/networks/{network}/appliance/vlans` | An appliance's address in each VLAN |
| `GET /api/v1/networks/{network}/clients` | The hosts, only when the network collects endpoints |

## Juniper Mist

NerdPoll reads the Mist cloud's API over the internet, so the computer NerdPoll runs on needs HTTPS to your cloud's address.

### Make a Mist API token

1. In the Mist portal, open **Organization** › **Admin** › **Settings**, and find **API Token**.
2. Choose **Create Token**, and give it the access level **Observer** for the whole organization.
3. Choose **Generate**, and copy the key. The portal shows it once. Then save the settings.

A token of the organization reads that organization. A token of a user, made under the user's own account, reads each organization the user can, with the user's rights.

### Add the Mist credential

On **Credentials**, choose **Add credential** › **Add Juniper Mist**.

| Field | What to enter |
| --- | --- |
| **Region** | The cloud your portal is on. The portal's own address says which: `manage.mist.com` is **Global 01** (`api.mist.com`), and `manage.eu.mist.com` is **EMEA 01** (`api.eu.mist.com`). |
| **API token** | The key you copied. |

**Test** signs in and lists the organizations the token can read.

### Add a Mist network

On **Networks**, choose **Add network**, and set **Kind** to **Juniper Mist organizations**.

| Field | What to enter |
| --- | --- |
| **Juniper Mist credential** | The credential from the step before. |
| **Organizations and sites** | One per line. An organization's name reads all of its sites. `Example Campus / Depot` reads one. Empty reads everything the token can read. |
| **Collect endpoints** | Also store the wired hosts, with their ports and addresses. |
| **Site** | One name for every device. Empty gives each device its Mist site. |

Then **Scan now**, or set a schedule. NerdPoll reads access points, switches, and gateways that are in the organization's inventory with their state. A switch or gateway that only shows up as a neighbor stays a neighbor.

### The calls NerdPoll makes to Mist

Every call is a `GET`. There are no others.

| Call | What it gives |
| --- | --- |
| `GET /api/v1/self` | The organizations the token can read |
| `GET /api/v1/orgs/{org}/sites` | The sites of an organization |
| `GET /api/v1/orgs/{org}/stats/devices` | The devices, with name, model, version, serial number, state, addresses, and what an access point is connected to |
| `GET /api/v1/orgs/{org}/stats/ports/search` | The ports of switches and gateways, with state, speed, and LLDP neighbors |
| `GET /api/v1/orgs/{org}/wired_clients/search` | The hosts of the last day, only when the network collects endpoints |

## Aruba Central

NerdPoll reads the new HPE Aruba Networking Central over the internet, so the computer NerdPoll runs on needs HTTPS to your region's address and to `sso.common.cloud.hpe.com`. Classic Central, and Central On-Premises, have another API, which NerdPoll does not read.

### Make an Aruba Central client

An API client has the rights of the user who makes it. So make it as a user who can only view in Central.

1. Sign in to HPE GreenLake as that user, and open **Manage Workspace** › **Personal API clients**.
2. Choose **Create Personal API client**, give it a name, and choose your Central instance.
3. Copy the client ID and the client secret. HPE GreenLake shows the secret once.

### Add the Aruba Central credential

On **Credentials**, choose **Add credential** › **Add Aruba Central**.

| Field | What to enter |
| --- | --- |
| **Region** | The region your account is in, by the start of its API address: **Germany 1 (de1)** is `de1.api.central.arubanetworks.com`. |
| **Client ID** | The client ID you copied. |
| **Client secret** | The client secret you copied. |

**Test** signs in and lists the sites the client can read.

### Add an Aruba Central network

On **Networks**, choose **Add network**, and set **Kind** to **Aruba Central account**.

| Field | What to enter |
| --- | --- |
| **Aruba Central credential** | The credential from the step before. |
| **Sites** | One site name per line. `No site` reads the devices that are in none. Empty reads everything. |
| **Collect endpoints** | Also store the wired hosts, with their ports and addresses. |
| **Site** | One name for every device. Empty gives each device its Aruba Central site. |

Then **Scan now**, or set a schedule. A stack of switches is one device, with the ports of all its members.

### The calls NerdPoll makes to Aruba Central

NerdPoll signs in with one `POST` to `https://sso.common.cloud.hpe.com/as/token.oauth2`, HPE's sign-in, which gives a token for the calls below. Every other call is a `GET`. There are no others.

| Call | What it gives |
| --- | --- |
| `GET /network-monitoring/v1/switches` | The switches, with name, model, version, serial number, address, site, and stack |
| `GET /network-monitoring/v1/aps` | The access points |
| `GET /network-monitoring/v1/gateways` | The gateways and wireless controllers |
| `GET /network-monitoring/v1/switches/{serial}/interfaces` | A switch's ports, with state, speed, bundle, and what each is connected to |
| `GET /network-monitoring/v1/switches/{serial}/vlans` | A switch's VLANs, with their ports and addresses |
| `GET /network-monitoring/v1/gateways/{serial}/ports` | A gateway's ports |
| `GET /network-monitoring/v1/gateways/{serial}/vlans` | A gateway's address in each VLAN |
| `GET /network-monitoring/v1/neighbours/{serial}` | What an access point or a gateway is connected to |
| `GET /network-monitoring/v1/clients` | The hosts, only when the network collects endpoints |

## Catalyst Center

NerdPoll reads Cisco Catalyst Center, once called DNA Center, on your own network.

### Make a Catalyst Center user

1. Sign in to Catalyst Center as an administrator, and open the users under **System** › **Users & Roles**.
2. Add a user for NerdPoll with the role **OBSERVER-ROLE**. That role can only view.
3. Sign in once as that user, in case Catalyst Center asks for a new password.

### Add the Catalyst Center credential

On **Credentials**, choose **Add credential** › **Add Catalyst Center**.

| Field | What to enter |
| --- | --- |
| **Catalyst Center address** | `https://` and its address or name, such as `https://192.0.2.1`, with the port when it is not 443. |
| **User name** and **Password** | The user you made. |
| **Certificate** | Its certificate, or that of the CA that signed it, when no system trusts it. [The console's certificate](#the-consoles-certificate) shows how to read one. |
| **TLS name** | The name in the certificate, when it is not the address above. |

**Test** signs in and lists the sites the user can read.

### Add a Catalyst Center network

On **Networks**, choose **Add network**, and set **Kind** to **Cisco Catalyst Center**.

| Field | What to enter |
| --- | --- |
| **Catalyst Center credential** | The credential from the step before. |
| **Sites** | One per line, as `Campus East/Building A`. An area or a building also reads everything below it. `No site` reads the devices that are in none. Empty reads everything. |
| **Collect endpoints** | Also store the wired hosts, with their ports and addresses. |
| **Site** | One name for every device. Empty gives each device its Catalyst Center site. |

Then **Scan now**, or set a schedule.

- **Older releases:** the sites need release 2.3.7.6 or later, and the hosts 2.3.7 or later. Without them, NerdPoll stores the devices, ports, and links, and the scan's log says what is missing.
- **Links:** Catalyst Center says which port is connected to which, and not whether CDP or LLDP found it. NerdPoll shows those links as `CDP`.
- **Trunks:** Catalyst Center says that a port is a trunk, and not which VLANs it carries. NerdPoll shows no VLANs for it.

### The calls NerdPoll makes to Catalyst Center

NerdPoll signs in with one `POST` to `/dna/system/api/v1/auth/token` at the credential's address, which gives a token for the calls below. Every other call is a `GET`. There are no others.

| Call | What it gives |
| --- | --- |
| `GET /dna/intent/api/v1/network-device` | The devices, with name, model, version, serial number, address, and whether they answer |
| `GET /dna/intent/api/v1/sites` | The areas, buildings, and floors |
| `GET /dna/intent/api/v1/networkDevices/assignedToSite` | Which site each device is in |
| `GET /dna/intent/api/v1/interface` | The ports, with label, state, speed, access VLAN, and address |
| `GET /dna/intent/api/v1/topology/physical-topology` | Which port is connected to which |
| `GET /dna/data/api/v1/clients` | The hosts, only when the network collects endpoints |

## What a scan stores

Each device a controller manages becomes a device in the inventory, with its interfaces, neighbors, and links. **Read by** on its page names the controller, such as `UniFi controller` or `Meraki dashboard`. It takes part in the [map](features.md#map), the [change history](discovery.md#change-history), [NerdGram diagrams](nerdgram.md), the [exports](features.md#exports), and the [NetBox sync](integrations.md#netbox) as a polled device does.

It is left out where another program would have to sign in to it or ask it by SNMP: the Ansible inventory and the Prometheus target list. [Crypto scans](crypto.md) need a network of devices.

### Sites

Many sites use the same private addresses. NerdPoll keeps them apart: it links devices only as the controller says they are connected, and lists the [subnets](features.md#subnets-and-vlans) of each site on their own.

A device that moves to another site stays the same device, with its history.

### Offline and removed devices

- **Offline:** a device the controller cannot reach is **Unreachable**. NerdPoll keeps what it read of it before.
- **Removed:** a device that is no longer in the controller is removed from the inventory at the next scan. A site that could not be read removes nothing. Its change history keeps its name.

### Devices NerdPoll also polls itself

A device can be in a controller and answer SNMP, SSH, or gNMI in one of your networks of devices. NerdPoll stores it once. What it reads from the device itself counts, and links from the controller's other devices end on it. The scan's log says so:

`HQ already has mk-usw1.example.com. NerdPoll leaves it there, and links to it.`

NerdPoll knows it by its serial number, its MAC address, or its name together with its address.

### Sites that cannot be read

When a site or an organization cannot be read, NerdPoll reads the others, keeps what it stored for that one, and says why in the scan's log. The scan fails only when it could read none. Either way it sends the `cloud.failing` [webhook event](webhooks.md#events).

## Security

- **Reading only:** NerdPoll has no way to send a controller anything but the `GET` calls listed above. The one exception is the sign-in of Aruba Central and Catalyst Center: a `POST` that asks for a token, and changes nothing.
- **The key, token, client secret, or password:** it is encrypted in the database and never shown again. NerdPoll sends it to the address in the credential and to no other, except that Aruba Central's client signs in at HPE's own address. It follows no redirect, and a changed address needs the secret again.
- **The token of a sign-in:** it is kept in memory for one scan or test, and never stored or logged.
- **The certificate:** it is always checked. There is no switch to turn that off.
- **What is dropped:** a UniFi console's answers hold the keys its devices sign in to it with. NerdPoll takes only the fields it stores and drops the rest.
- **In a cluster:** the master reads the controllers. A slave never gets a controller's key or password.

## See also

- [Discovering networks](discovery.md)
- [Reading virtualization hosts](virtualization.md)
- [Reading cloud accounts](cloud.md)
- [Troubleshooting](troubleshooting.md)
