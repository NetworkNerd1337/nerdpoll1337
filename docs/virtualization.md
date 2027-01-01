# Reading virtualization hosts

How NerdPoll reads the hosts and virtual machines of VMware vCenter and Proxmox VE, what you set up for it, and what each scan stores.

[Back to the documentation index](README.md)

vCenter and Proxmox VE already know their hosts, and which virtual machine runs on which. NerdPoll asks them over their API, so the hosts need no SNMP and no SSH. Administrators set up the credential and the network. Everyone can browse the results.

## Contents

- [What NerdPoll reads](#what-nerdpoll-reads)
- [VMware vCenter](#vmware-vcenter)
  - [Make a vCenter user](#make-a-vcenter-user)
  - [Add the vCenter credential](#add-the-vcenter-credential)
  - [vCenter's certificate](#vcenters-certificate)
  - [Add a vCenter network](#add-a-vcenter-network)
  - [The calls NerdPoll makes to vCenter](#the-calls-nerdpoll-makes-to-vcenter)
- [Proxmox VE](#proxmox-ve)
  - [Make a Proxmox VE API token](#make-a-proxmox-ve-api-token)
  - [Add the Proxmox VE credential](#add-the-proxmox-ve-credential)
  - [Proxmox VE's certificate](#proxmox-ves-certificate)
  - [Add a Proxmox VE network](#add-a-proxmox-ve-network)
  - [The calls NerdPoll makes to Proxmox VE](#the-calls-nerdpoll-makes-to-proxmox-ve)
- [What a scan stores](#what-a-scan-stores)
  - [Virtual machines](#virtual-machines)
  - [Addresses of virtual machines](#addresses-of-virtual-machines)
  - [Links to switch ports](#links-to-switch-ports)
  - [Offline and removed hosts](#offline-and-removed-hosts)
  - [Hosts NerdPoll also polls itself](#hosts-nerdpoll-also-polls-itself)
- [Security](#security)
- [See also](#see-also)

## What NerdPoll reads

| Product | Hosts | Interfaces | Virtual machines |
| --- | --- | --- | --- |
| [VMware vCenter](#vmware-vcenter) | ESXi hosts, with model, serial number, and version | Physical cards with speed and MAC address, and VMkernel interfaces with their addresses | Each with its power state, system, cards, port groups, and VLANs |
| [Proxmox VE](#proxmox-ve) | The nodes of a cluster, with version | Cards, bonds, bridges, and VLANs, with their addresses | Virtual machines and LXC containers, each with its state, system, cards, bridges, and VLANs |

NerdPoll does not read performance, storage, or snapshots, and it cannot start, stop, or change a virtual machine. Templates are left out.

## VMware vCenter

NerdPoll reads vCenter 8.0 Update 1 and later. It signs in to vCenter only, never to an ESXi host.

### Make a vCenter user

1. Sign in to the vSphere Client as an administrator, and open **Administration** › **Users and Groups**.
2. In the domain `vsphere.local`, or the one your vCenter has, add a user for NerdPoll, such as `nerdpoll`.
3. Open **Administration** › **Global Permissions**, and add that user with the role **Read-only** and **Propagate to children**.

To let NerdPoll see only a part, give the permission on a datacenter instead, with **Propagate to children**.

### Add the vCenter credential

On **Credentials**, choose **Add credential** › **Add vCenter**.

| Field | What to enter |
| --- | --- |
| **vCenter address** | `https://` and its name or address, such as `https://vcenter.example.com`, with the port when it is not 443. |
| **User name** and **Password** | The user you made, with its domain, such as `nerdpoll@vsphere.local`. |
| **Certificate** | Its certificate, or that of the CA that signed it, when no system trusts it. See [below](#vcenters-certificate). |
| **TLS name** | The name in the certificate, when it is not the address above. |

**Test** signs in and lists the datacenters the user can read.

### vCenter's certificate

NerdPoll checks vCenter's certificate before it sends the password. vCenter has a CA of its own that signs it, and no system trusts that one. Paste the certificate into **Certificate**.

To read it, run this on a computer you trust, on vCenter's own network:

```bash
openssl s_client -connect vcenter.example.com:443 </dev/null 2>/dev/null | openssl x509
```

The CA's certificate lasts longer. vCenter offers it on its start page, under **Download trusted root CA certificates**. Paste the one that ends in `.crt`, or [add the CA to NerdPoll](https.md) for everything it connects to.

### Add a vCenter network

On **Networks**, choose **Add network**, and set **Kind** to **VMware vCenter**.

| Field | What to enter |
| --- | --- |
| **vCenter credential** | The credential from the step before. |
| **Datacenters** | One name per line. Empty reads every datacenter the user can read. |
| **Site** | One name for every host. Empty gives each host its datacenter. |

Then **Scan now**, or set a schedule.

### The calls NerdPoll makes to vCenter

NerdPoll signs in with one `POST` to `/sdk/vim25/8.0.1.0/SessionManager/SessionManager/Login` at the credential's address, which gives a session for the calls below. Every other call is a `GET`. There are no others.

| Call | What it gives |
| --- | --- |
| `GET /sdk/vim25/8.0.1.0/ServiceInstance/ServiceInstance/content` | Which vCenter it is, and its top folder |
| `GET /sdk/vim25/8.0.1.0/Folder/{id}/childEntity` | What is in a folder |
| `GET /sdk/vim25/8.0.1.0/Datacenter/{id}/name` | A datacenter's name |
| `GET /sdk/vim25/8.0.1.0/Datacenter/{id}/hostFolder` | The folder of its hosts |
| `GET /sdk/vim25/8.0.1.0/ComputeResource/{id}/host` | The host that is in no cluster |
| `GET /sdk/vim25/8.0.1.0/ClusterComputeResource/{id}/host` | The hosts of a cluster |
| `GET /sdk/vim25/8.0.1.0/HostSystem/{id}/summary` | A host's name, model, serial number, version, uptime, and state |
| `GET /sdk/vim25/8.0.1.0/HostSystem/{id}/configManager` | Where its network settings are |
| `GET /sdk/vim25/8.0.1.0/HostNetworkSystem/{id}/networkInfo` | Its cards, VMkernel interfaces, switches, and port groups |
| `GET /sdk/vim25/8.0.1.0/HostSystem/{id}/vm` | Which virtual machines are on it |
| `GET /sdk/vim25/8.0.1.0/VirtualMachine/{id}/config` | A virtual machine's name, system, and cards |
| `GET /sdk/vim25/8.0.1.0/VirtualMachine/{id}/runtime` | Whether it is on |
| `GET /sdk/vim25/8.0.1.0/VirtualMachine/{id}/guest` | Its host name and addresses, from VMware Tools |
| `GET /sdk/vim25/8.0.1.0/DistributedVirtualPortgroup/{id}/config` | The name and VLAN of a port group on a distributed switch |

## Proxmox VE

NerdPoll reads a single node or a cluster. One node answers for the whole cluster, so one credential and one network are enough.

### Make a Proxmox VE API token

In Proxmox VE's own interface, under **Datacenter** › **Permissions**:

1. Under **Users**, add a user for NerdPoll, such as `nerdpoll` in the realm **Proxmox VE authentication server**.
2. Under **API Tokens**, add a token for that user, such as `discovery`. Leave **Privilege Separation** on. Copy the secret: Proxmox VE shows it once.
3. Under **Permissions**, add two on the path `/` with the role **PVEAuditor** and **Propagate**: a **User Permission** for the user, and an **API Token Permission** for the token.

A token has only the rights that both it and its user have, which is why both need the role.

Or run this as root on a node. The third command shows the token's secret:

```bash
pveum user add nerdpoll@pve
pveum acl modify / --users nerdpoll@pve --roles PVEAuditor
pveum user token add nerdpoll@pve discovery --privsep 1
pveum acl modify / --tokens 'nerdpoll@pve!discovery' --roles PVEAuditor
```

### Add the Proxmox VE credential

On **Credentials**, choose **Add credential** › **Add Proxmox VE**.

| Field | What to enter |
| --- | --- |
| **Proxmox VE address** | `https://`, the name or address of any node, and the port, which is usually 8006: `https://pve1.example.com:8006`. |
| **Token ID** | The whole ID, such as `nerdpoll@pve!discovery`. |
| **Token secret** | The secret Proxmox VE showed. |
| **Certificate** | The cluster's CA certificate, when no system trusts it. See [below](#proxmox-ves-certificate). |
| **TLS name** | The name in the certificate, when it is not the address above. |

**Test** lists the nodes the token can read.

### Proxmox VE's certificate

NerdPoll checks the certificate before it sends the token. Every cluster has a CA of its own that signs its nodes' certificates, and no system trusts that one. Paste the CA's certificate, from any node:

```bash
cat /etc/pve/pve-root-ca.pem
```

That file is the public certificate. Never paste a `.key` file.

### Add a Proxmox VE network

On **Networks**, choose **Add network**, and set **Kind** to **Proxmox VE**.

| Field | What to enter |
| --- | --- |
| **Proxmox VE credential** | The credential from the step before. |
| **Nodes** | One name per line. Empty reads every node of the cluster. |
| **Site** | One name for every node. Empty gives each node the cluster's name. |

Then **Scan now**, or set a schedule.

### The calls NerdPoll makes to Proxmox VE

NerdPoll sends the token with each call, and signs in nowhere. Every call is a `GET`. There are no others.

| Call | What it gives |
| --- | --- |
| `GET /api2/json/nodes` | The nodes, and whether each is online |
| `GET /api2/json/cluster/status` | The cluster's name, and each node's address |
| `GET /api2/json/cluster/resources` | The virtual machines and containers, with their node and state |
| `GET /api2/json/nodes/{node}/status` | A node's version and uptime |
| `GET /api2/json/nodes/{node}/network` | Its cards, bonds, bridges, and VLANs |
| `GET /api2/json/nodes/{node}/qemu/{vmid}/config` | A virtual machine's system and cards |
| `GET /api2/json/nodes/{node}/qemu/{vmid}/agent/network-get-interfaces` | Its addresses, from the guest agent |
| `GET /api2/json/nodes/{node}/lxc/{vmid}/config` | A container's system and cards |
| `GET /api2/json/nodes/{node}/lxc/{vmid}/interfaces` | Its addresses |

## What a scan stores

Each host becomes a device with the role **server**, its interfaces, and its links. **Read by** on its page says `vCenter` or `Proxmox VE`.

- **It takes part as a polled device does** in the [map](features.md#map), the [change history](discovery.md#change-history), [NerdGram diagrams](nerdgram.md), the [exports](features.md#exports), and the [NetBox sync](integrations.md#netbox).
- **It is left out** of the Ansible inventory and the Prometheus target list, as a [controller's devices](controllers.md#what-a-scan-stores) are.

### Virtual machines

A virtual machine or container is part of its host, not a device of its own. It is not counted as a device, and the change history does not follow it.

- **On the host's page:** the **Virtual machines** card lists each one with its state, system, addresses, MAC addresses, port group or bridge, and VLAN. The card says how many are off. You can filter it and export it as CSV.
- **In the search:** the search on **Devices** finds the host by a virtual machine's name, host name, MAC address, or IP address.
- **On a switch:** an [endpoint](discovery.md#endpoints) or a neighbor whose MAC address belongs to a virtual machine says which one it is, and on which host. It is not an [unknown host](features.md#unknown-hosts).
- **In the topology:** the [topology document](api.md#topology)'s `virtualMachines` lists them.

One that moves to another host is on that host from the next scan. One that NerdPoll also polls, over SNMP for example, is linked to its own page.

### Addresses of virtual machines

The IP addresses come from inside the virtual machine:

| Product | What gives the addresses |
| --- | --- |
| VMware vCenter | VMware Tools, while the virtual machine is on |
| Proxmox VE, virtual machine | The QEMU guest agent, installed in the guest and turned on in the virtual machine's options |
| Proxmox VE, container | The container itself, or its settings when it is off |

Without them, the virtual machine is listed with its MAC addresses only.

In Proxmox VE 9, the role PVEAuditor may ask the guest agent. In Proxmox VE 8 it may not, and the scan's log says so. To allow it there, make a role with the privilege `VM.Monitor`, and give it to the user and the token on `/vms`, beside PVEAuditor.

That privilege also lets the token use a virtual machine's monitor, so decide whether the addresses are worth it.

### Links to switch ports

Hosts seldom speak LLDP or CDP. NerdPoll finds a host's switch port by MAC address: the port on which a switch learned the host's address. The link is dashed on the map, because an unmanaged switch may sit in between.

It needs the switch in a network of devices with [**Collect endpoints**](discovery.md#endpoints) on.

- **When it appears:** at the switch's next scan after the host was read. NerdPoll has to know the host's MAC addresses before it can look for them.
- **Which address counts:** the host's own first. When no switch learned one of those, the addresses of its virtual machines. Proxmox VE does not say its cards' MAC addresses, so a node is found by its virtual machines and containers.
- **When there is no link:** when an address was learned on several ports, or two hosts have the same one. NerdPoll does not guess between them. A host whose switches are chained is an example: every switch on the way learns its address.
- **When CDP or LLDP already names the host:** that link stays, and no other is added for the same two devices.
- **In the change history:** these links are left out, because an address comes and goes with the traffic.

### Offline and removed hosts

- **Offline:** a host that vCenter cannot reach, or a node that is offline, is **Unreachable**. NerdPoll keeps what it read of it before.
- **Removed:** a host that is no longer in vCenter or in the cluster is removed at the next scan. A datacenter or node that could not be read removes nothing.

When a datacenter or node cannot be read, NerdPoll reads the others and says why in the scan's log. The scan fails only when it could read none. Either way it sends the `cloud.failing` [webhook event](webhooks.md#events).

### Hosts NerdPoll also polls itself

A host can also answer SNMP or SSH in one of your networks of devices. NerdPoll stores it once, there. What it reads from the host itself counts, and vCenter or Proxmox VE adds the virtual machines. The scan's log says so:

`HQ already has esx1.example.com. NerdPoll leaves it there, and adds the virtual machines.`

NerdPoll knows it by its serial number, its MAC address, or its name together with its address.

## Security

- **Reading only:** NerdPoll has no way to send anything but the calls listed above. The one `POST` signs in to vCenter, and changes nothing.
- **The password or token secret:** it is encrypted in the database and never shown again. NerdPoll sends it to the address in the credential and to no other. It follows no redirect, and a changed address needs the secret again.
- **vCenter's session:** it is kept in memory for one scan or test, and never stored or logged. NerdPoll does not end it: vCenter does, once it is idle.
- **The certificate:** it is always checked. There is no switch to turn that off.
- **What is dropped:** a virtual machine's settings can hold a password or keys, such as those for cloud-init. NerdPoll takes only the fields it stores and drops the rest.
- **In a cluster:** the master reads vCenter and Proxmox VE. A slave never gets the password or token.

## See also

- [Reading network controllers](controllers.md)
- [Discovering networks](discovery.md)
- [Troubleshooting](troubleshooting.md)
