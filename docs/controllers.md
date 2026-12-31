# Reading network controllers

How NerdPoll reads the devices a UniFi console or the Meraki dashboard manages, what you set up for it, and what each scan stores.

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
- [What a scan stores](#what-a-scan-stores)
  - [Sites](#sites)
  - [Offline and removed devices](#offline-and-removed-devices)
  - [Devices NerdPoll also polls itself](#devices-nerdpoll-also-polls-itself)
  - [Sites that cannot be read](#sites-that-cannot-be-read)
- [Security](#security)
- [See also](#see-also)

## What NerdPoll reads

| | UniFi | Meraki |
| --- | --- | --- |
| Devices | Gateways, switches, and access points, with model, version, and serial number | Security appliances, switches, access points, and cellular gateways, with model, version, and serial number |
| Ports | Name, label, state, speed, and bundle | Name, label, state, speed, and VLANs |
| Addresses | The management address, and a gateway's address in each network | The management address, the WAN addresses, and an appliance's address in each VLAN |
| Neighbors | LLDP | LLDP and CDP on switch ports |
| Pairs | Not read | Two appliances as a warm spare pair |
| Endpoints | Wired hosts, when the network collects them | Wired hosts seen in the last day, when the network collects them |

Wireless clients are not read. Cameras, sensors, phones, and other products that are no network devices are left out, and the scan's log says how many.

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

## What a scan stores

Each device a controller manages becomes a device in the inventory, with its interfaces, neighbors, and links. **Read by** on its page says `UniFi controller` or `Meraki dashboard`. It takes part in the [map](features.md#map), the [change history](discovery.md#change-history), [NerdGram diagrams](nerdgram.md), the [exports](features.md#exports), and the [NetBox sync](integrations.md#netbox) as a polled device does.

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

- **Reading only:** NerdPoll has no way to send a controller anything but the `GET` calls listed above.
- **The key:** it is encrypted in the database and never shown again. NerdPoll sends it to the address in the credential and to no other: it follows no redirect, and a changed address needs the key again.
- **The certificate:** it is always checked. There is no switch to turn that off.
- **What is dropped:** a UniFi console's answers hold the keys its devices sign in to it with. NerdPoll takes only the fields it stores and drops the rest.
- **In a cluster:** the master reads the controllers. A slave never gets a controller's key.

## See also

- [Discovering networks](discovery.md)
- [Reading cloud accounts](cloud.md)
- [Troubleshooting](troubleshooting.md)
