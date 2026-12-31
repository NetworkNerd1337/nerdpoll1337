# Distributed nodes

Run several NerdPolls as one: a master with the inventory, an HA master with a copy, and slaves where the master cannot reach or cannot keep up alone.

[Back to the documentation index](README.md)

## Contents

- [When you need more than one](#when-you-need-more-than-one)
- [How it works](#how-it-works)
- [What each node needs](#what-each-node-needs)
- [Make the master](#make-the-master)
- [Add a slave](#add-a-slave)
  - [One that is already running](#one-that-is-already-running)
  - [A new one in Docker](#a-new-one-in-docker)
  - [One inside a switch](#one-inside-a-switch)
- [Choose which nodes poll a network](#choose-which-nodes-poll-a-network)
- [Add an HA master](#add-an-ha-master)
  - [Compare the copies, or copy again](#compare-the-copies-or-copy-again)
  - [When the HA master takes over](#when-the-ha-master-takes-over)
  - [Switch over for planned work](#switch-over-for-planned-work)
  - [Two masters at once](#two-masters-at-once)
- [When a node goes away](#when-a-node-goes-away)
- [The Cluster page](#the-cluster-page)
  - [The picture of the cluster](#the-picture-of-the-cluster)
  - [The page of a node](#the-page-of-a-node)
- [What a slave can do](#what-a-slave-can-do)
- [What the HA master can do](#what-the-ha-master-can-do)
- [Replace a slave](#replace-a-slave)
- [Rename, remove, and leave](#rename-remove-and-leave)
- [Run a cluster](#run-a-cluster)
  - [Hear about lost nodes](#hear-about-lost-nodes)
  - [One address for both masters](#one-address-for-both-masters)
  - [Backups](#backups)
  - [Rotate the key](#rotate-the-key)
  - [Upgrades](#upgrades)
- [Restore a master from a backup](#restore-a-master-from-a-backup)
- [How nodes trust each other](#how-nodes-trust-each-other)
- [See also](#see-also)

## When you need more than one

One NerdPoll is enough for most sites. Add nodes when:

- one machine cannot finish its scans in the time you have;
- some networks can only be reached from another place: a branch, a second data center, a network behind a firewall;
- you want the polling traffic to start close to the devices;
- scans, alerts, and outputs must go on when the master's machine is lost.

A NerdPoll that is not in a cluster works on its own. Nothing changes until an administrator makes a cluster.

## How it works

| Node | What it does |
| --- | --- |
| **Master** | Holds everything: networks, devices, credentials, settings, scan results, and the outputs to NerdGram and other tools. You work with NerdPoll there. |
| **HA master** | Optional, one per cluster. Holds a copy of everything the master has, about a second old, and takes over when the master is gone. Until then it changes, scans, and sends nothing. |
| **Slave** | Polls devices for the master and sends back what it reads. It keeps no inventory of its own. |

### Who connects to whom

- Nodes talk over IP only. Each can be on its own subnet, at another site, or across a VPN.
- Slaves connect to the masters, never the other way round. Only the masters need a port open, and a slave behind NAT works.
- The two masters connect to each other. They need no shared address or layer 2 link.

### How a scan runs

1. The scan runs on the master. It hands out the network's addresses one at a time, each with the credentials to try, to the nodes that poll that network.
2. A node reads the device over SNMP, SSH, or gNMI, as the network says, and answers with what it found.
3. The master compares, stores, and sends it on. Links, changes, and diagrams join devices that different nodes read.

[Crypto scans](crypto.md) are shared the same way. Controllers and cloud networks are read by the master, through their API.

[Device messages](discovery.md#device-messages) also go to the master: slaves do not listen for them. Have your devices send to both masters. Only the one in charge listens.

## What each node needs

- **The same version** of NerdPoll as the master. A node with another version stays in the cluster, shows as **Other version**, and is given no work.
- **A clock that is right**, for example with NTP. The page warns when a slave's clock is 30 seconds or more away from the master's.
- **A TCP connection** from each slave to the master's cluster port, `8791` by default. With an HA master, open the port from each slave to both masters, and between the masters both ways.

## Make the master

1. On the NerdPoll that has your networks, or a new one, open **Cluster**.
2. Under **Make this the master**, enter a name for the cluster and for this node, and the **Address for the other nodes**. That is a name or an IP address every other node can reach. Add `:port` if it is not `8791`, and write an IPv6 address with a port as `[2001:db8::10]:8791`.
3. Choose **Make this the master**.

NerdPoll opens the cluster port at once, on every address of the machine. To listen on one address only, or on another port, set `NERDPOLL_CLUSTER_HOST` or `NERDPOLL_CLUSTER_PORT` (see [Configuration](configuration.md#environment-variables)).

In Docker, also publish the port. Put this in a `compose.override.yaml` next to `compose.yaml`, then run `docker compose up -d`:

```yaml
services:
  nerdpoll:
    ports:
      - "8791:8791"
```

The web interface stays on `127.0.0.1:8790`. The two ports are separate: nobody can sign in through the cluster port, and no node can use the web port to join.

## Add a slave

1. On the master, open **Cluster** and choose **Add a node**.
2. Enter a code from your authenticator app. Letting a machine in needs an administrator with two-factor sign-in, as an API token does.
3. Copy the join token. NerdPoll shows it once.

The token works for one node, for an hour. It holds the master's address, a one-time secret, and the fingerprint of the cluster's own certificate authority. The new node uses the fingerprint to know it reached the right master before it sends anything.

Treat the token like a password: whoever has it can put a machine in your cluster. **Withdraw** one that you did not use.

### One that is already running

1. Sign in to the NerdPoll that should become a slave, and open **Cluster**.
2. Under **Join a cluster**, paste the token and give the node a name.
3. Choose **Join as a slave**.

While it is a slave, it stops scanning its own networks and sends nothing to its outputs. Its own networks and devices stay in its database, and come back when it leaves. A NerdPoll with a scan running refuses to join until the scan ends.

### A new one in Docker

The dialog gives a command with the token in it. Run it on the other machine:

```bash
docker run -d --name nerdpoll-slave --restart unless-stopped \
  -v nerdpoll-slave-data:/data \
  -p 127.0.0.1:8790:8790 \
  -e NERDPOLL_NODE_NAME="$(hostname)" \
  -e NERDPOLL_JOIN=npj_... \
  ghcr.io/networknerd1337/nerdpoll1337:1.8.0
```

With Compose, put `NERDPOLL_JOIN` and `NERDPOLL_NODE_NAME` in the `.env` next to `compose.yaml` and run `docker compose up -d`.

- **It joins by itself** at its first start, and nobody has to sign in to it. If the master does not answer yet, it keeps trying.
- **`NERDPOLL_JOIN` is ignored** once it has joined, so the container can keep it.
- **Keep the volume.** It holds the node's place in the cluster. Without it, a new container must join again with a new token.

### One inside a switch

The [polling agent](agent.md) is a slave without a web page, small enough for a container on a Cisco Catalyst switch or any x86-64 Docker host. NerdPoll can install it over SSH. Use it at a site with a switch and no server.

## Choose which nodes poll a network

On the master, open **Networks** and **Edit** a network. In a cluster, its form has a **Polled by** section:

| Tick | What happens |
| --- | --- |
| One node | That node reads every address of the network. Use this for a branch that only its own slave can reach. |
| Several nodes | They share the addresses. Each takes the next one as it finishes, so a faster node reads more. |
| **Every node, and each one that joins later** | For a large network that all of them reach. A new slave helps with the next scan, or the one under way. |
| Nothing | The master polls the network, as it did before there was a cluster. |

Each node reads up to **Hosts at once** addresses at a time: two nodes at 32 read 64.

> Several nodes share a network only when each of them can reach all of it. NerdPoll tries an address it does not know yet from one node only, so a device that this node cannot reach is not found. Give each place that only one node reaches a network of its own.

- **Names:** host names in **Targets**, and neighbors that report only a name, are looked up in the DNS of the node that polls them. A branch's own names work.
- **Who read what:** **Networks** shows which nodes poll each network. The scan log says which node read each device, and the device's page says it under **Read by**.
- **Nothing found:** when a scan by the master finds nothing while other nodes are online, the scan log names them. One of those may be the node that reaches the network.

### Crypto scans from several nodes

Crypto scans come from the same nodes as discovery.

- The limits on **Settings & outputs** stay totals for the scan, however many nodes share it. With 20 new connections a second, two nodes open 10 each.
- An address that a node found a device at is read by that node, when it is online.
- The **Crypto scan** dialog and the scan's log name the nodes. Tell your security team to expect [each of them](crypto.md#for-your-security-team).

### Test a credential from a node

On the master, **Test** on **Credentials** has **From**: the node that contacts the device. Before you scan, use it to check that a slave reaches a branch's devices and that they accept its address.

## Add an HA master

The HA master keeps a copy of everything: networks, devices, credentials, users, settings, scan results, and the audit log. Whichever of the two is the master holds the truth.

A cluster has one HA master at most. Put it on a machine that does not fail together with the master, at another site if you can.

> The HA master is given the whole database and the key that opens its credentials. Choose a machine you trust as much as the master, and protect its data folder the same way.

1. On the master, open **Cluster** and choose **Add an HA master**, or **Add a node** and then **The HA master**. Enter a code from your authenticator app, and copy the join token.
2. On the other NerdPoll, open **Cluster**, and paste the token under **Join a cluster**.
3. The form then asks for the **Address for the other nodes**. Enter a name or an IP address the master and every slave can reach.
4. Choose **Join as the HA master**.
5. You are signed out, because the master's database replaces the node's own, users included. Sign in with your account on the master, with the same password and authenticator.

What the node held before is kept in `before-joining.db` in its data folder. Its old key, when it had its own, is in `before-joining.key`.

### An HA master in Docker

**With Compose:**

1. Set `NERDPOLL_JOIN`, `NERDPOLL_NODE_NAME`, and `NERDPOLL_CLUSTER_ADDRESS` in the `.env` next to `compose.yaml`.
2. Publish `8791` as on [the master](#make-the-master).
3. Run `docker compose up -d`.

**Without Compose**, the dialog gives a command that starts one and joins it. It publishes the cluster port and sets `NERDPOLL_CLUSTER_ADDRESS`, the address the others reach it by:

```bash
docker run -d --name nerdpoll-ha --restart unless-stopped \
  -v nerdpoll-ha-data:/data \
  -p 127.0.0.1:8790:8790 \
  -p 8791:8791 \
  -e NERDPOLL_NODE_NAME="$(hostname)" \
  -e NERDPOLL_CLUSTER_ADDRESS=poller2.example.com:8791 \
  -e NERDPOLL_JOIN=npj_... \
  ghcr.io/networknerd1337/nerdpoll1337:1.8.0
```

### The key and the copy

If you set the key with `NERDPOLL_SECRET_KEY`, set the same one on both masters. Otherwise the HA master takes the master's key over by itself, over the encrypted connection.

**High availability** on the master's Cluster page shows how the copy stands:

| State | What it means |
| --- | --- |
| **In step** | The copy is about a second behind. |
| **Copying** | It takes a whole copy: at first, after a restart of the master, and when you choose **Copy again**. |
| How far it is behind | Changes are waiting to be copied. |
| **Not connected** | The HA master is not connected to the master. |

### Compare the copies, or copy again

Both are under **High availability** on the master.

- **Compare the copies** checks every table on both masters, row by row, at the same moment. Work goes on meanwhile. It says that they are the same, or which tables differ and how many rows each side has. The two may differ in when someone last signed in or used an API token, because each master counts that itself.
- **Copy again** replaces the whole copy on the HA master with a new one. Use it when a comparison finds a difference, or when the copy does not catch up. Scans go on, but the HA master cannot take over until it is done. It is also on the HA master's own Cluster page.

### When the HA master takes over

It takes over by itself when all of this is true:

- it has not heard from the master for 30 seconds;
- its copy was up to date when the master went silent;
- no slave still reaches the master, and at least one slave confirms that it is gone. In a cluster that has no slave, the silence alone decides.

The slaves have a say because two machines alone cannot tell a master that is gone from a broken line between them.

After a takeover:

- The slaves follow the new master within seconds.
- The scans that were under way go on from their last checkpoint.
- What the master did in its last second or so, before it was lost, may not be in the copy.
- People and programs that use the web interface or the API must go to the new master's address. To give them one address for both, see [One address for both masters](#one-address-for-both-masters).

#### Networks the master polls

The new master polls these networks from then on, from where it is. If it cannot reach those devices, its scans find them silent and mark them unreachable.

**High availability** names the networks this concerns. For those, tick a slave at their site under **Polled by**, alone or beside the master.

#### Decide yourself

Turn off **Take over by itself** on the master's Cluster page. The HA master then waits, and says so.

To take over, sign in to the HA master and choose **Take over** on its **Cluster** page. This works whenever the master does not answer, also when the HA master waits for another reason, which the page gives.

#### When the old master comes back

It finds that the other took over, becomes the HA master, and copies the new master's database. What it held is kept in `before-stepping-down.db` in its data folder.

If it is gone for good, **Remove** it on the new master, and [add another HA master](#add-an-ha-master).

### Switch over for planned work

Before you update or restart the master's machine, choose **Switch over** under **High availability**:

1. The master stops its scans at a checkpoint.
2. It waits until the HA master has every change.
3. It hands over, and the scans go on there. Nothing is lost.

The two have then changed places. If the HA master does not take every change within 15 seconds, the switch is called off and the master goes on.

### Two masters at once

When the network splits, both masters can be running and not see each other. A slave that still reaches the master keeps the HA master from taking over.

Both can still end up in charge, for example after **Take over** while the old master was only cut off. Then:

- **The one that took over last wins**, as soon as they see each other.
- **The other steps down.** It keeps what it held in `before-stepping-down.db`, and copies the winner.
- **Changes made on the losing side** in between are not merged.
- **Slaves** only ever work for the one that took over last.

The losing side can learn from a slave that the other took over, before the two masters meet. It then shows the slave as **Other master** and gives it no work. **High availability** warns that changes made there are lost.

**Without a slave**, a cluster of two masters has nobody to ask. When the line between them breaks for 30 seconds, both are in charge until it is back. Add a slave, best at a third place, or turn off **Take over by itself**.

## When a node goes away

| What happens | What the scan does |
| --- | --- |
| A node goes offline during a scan | Its unfinished addresses go to the network's other nodes. A device may be read twice, but nothing is stored twice. |
| A node goes offline during a crypto scan | Another node of the network reads its address again, from the port it was at. |
| No node of the network is online | The scan waits a minute, then fails and says which nodes it waited for. Devices keep the state they had: a poller that is down marks none of them unreachable. |
| A device NerdPoll knows does not answer one node | The network's other nodes try it before it counts as unreachable. |
| The master restarts | The scan [goes on where it was](discovery.md#when-nerdpoll-restarts-during-a-scan) as soon as its nodes are back. |
| The master is lost, with an HA master | The scan [goes on there](#when-the-ha-master-takes-over) from its last checkpoint. |
| A node is removed | It polls nothing any more. A network that only it polled shows **No node polls it** on **Networks**. |

A network that no node polls fails its scans until you choose another node. The master does not take it over by itself, because it may not reach those addresses.

## The Cluster page

On either master, the page has a [picture of the cluster](#the-picture-of-the-cluster), then a tile for each node: the masters first, then the slaves. A tile shows:

- its state and version;
- the address it connects from, and when it was last heard;
- the networks it polls, and how many reads it has under way.

| State | What it means |
| --- | --- |
| **Online** | The node answers. |
| **Offline** | The master has not heard from it for 16 seconds, about three heartbeats. |
| **Other version** | It answers, but runs another version than the master. |
| **Other master** | It answers, but works for the other master, which took over while this one was cut off. See [Two masters at once](#two-masters-at-once). |

A slave that does not reach the HA master, while the master does, says so on its tile. After a takeover it could not follow.

On a slave, the page shows its master, a picture of its connections, whether it is connected, when it last had contact, and how many reads it has under way. When it is not connected, the page says why. A slave that loses its master keeps trying, and comes back by itself.

Every signed-in user can see the page. Only administrators can change anything on it. Of these changes, an [API token](api.md#what-a-token-cannot-do) can only switch over.

### The picture of the cluster

Each node is drawn as what it is: a master as a server tower, a slave as a small appliance, and a polling agent as a switch. The connections are as they are now:

| Connection | What it means |
| --- | --- |
| **Works for** | From a slave to its master. The marks on it move faster while the slave reads. |
| **Copies** | From the master to the HA master. |
| **Ready for a takeover** | The slave also reaches the HA master, so it can follow after a takeover. |
| **Not connected** | One side does not answer the other. |

- **Turn and zoom:** drag to turn the 3-D view, or to move the 2-D one. Hold Ctrl or ⌘ and scroll, or pinch, to zoom. On a keyboard, use the arrow keys, **+**, **−**, and **0**.
- **See more:** choose a node or a connection. Its state, address, version, and how fast it answers show beside the picture, and the rest steps back.
- **What it shows:** **Paths to the HA master** and **Movement** turn those on and off. The browser remembers both, and the view.

The 3-D view needs WebGL, which every current browser has. When a browser has it turned off, the 2-D view shows instead and says so. On a computer without a graphics card, such as many virtual machines, the lights in the 3-D view stand still, so that the page stays quick.

What is wrong is also listed in words beside the picture.

### The page of a node

Choose a node's name on its tile to open its page. On either master, it shows:

- **Now:** what it is doing, how long it has run, and how many reads it has done since it started.
- **What it runs on:** a container, a machine, or a switch, with its system, processor, memory, and versions.
- **Addresses:** every IP address of the node, by interface, and the one it connects from. In a container, these are the container's own.
- **Connections** to the other nodes, and the **networks it polls**.
- **Latest warnings and errors** from its log since it started, for administrators. Secrets are left out of them, as they are of the log.
- **History in the cluster:** when it joined, started, stopped answering, came back, and changed its name, version, or role. The last 200 are kept.

A node tells this about itself when it connects. One that runs an older version shows less until it is updated.

## What a slave can do

A slave's web interface has **Cluster**, **Users**, **API tokens**, **Audit log**, and your profile. Everything else is on the master.

- **Its own accounts:** you sign in to a slave with its accounts, not the master's. Its sign-in page says so.
- **Changes over the [HTTP API](api.md)** are refused with `409` and the code `not_master`.
- **No schedules or outputs:** a slave does not start scheduled scans, sync to NerdGram or NetBox, or send webhooks and feeds.

## What the HA master can do

Sign in to it with your account on the master. Every page shows the copy, to look at, with a line that names the master.

- **Changes** are refused: the [HTTP API](api.md) answers with `409` and `not_master`.
- **Reading** works with API tokens, and so does the [MCP server](mcp.md).
- **Signing in** is by password and authenticator. [Single sign-on](users.md#single-sign-on) and recovery codes work on the master only.
- **Audit log:** what people do there is recorded in the master's audit log, with the name of the node.
- **Polling:** it polls no network, so it is not offered under **Polled by**. "Every node" means the master and the slaves.
- **Schedules and outputs:** it starts no schedule and sends nothing to NerdGram, NetBox, webhooks, or feeds. Otherwise both masters would send.

## Replace a slave

When a slave's machine is lost, or gets new hardware, another machine can take its place. It gets the same name and polls the same networks, so there is no network to edit.

1. On the master, open **Cluster** and choose **Replace** on the slave's tile. Enter a code from your authenticator app, and copy the join token.
2. Join the new machine with it, as you would [add a slave](#add-a-slave). It must run the same version. The name you give it there does not count, because it takes the old one's.

- **The old machine** goes on working until the new one joins. From then on the master refuses it, and its **Cluster** page says that it was removed. Choose **Leave the cluster** there to use it for something else.
- **The new machine** starts with users and passwords of its own, as every new slave does.
- **A [polling agent](agent.md#update-it)** you installed by hand is updated this way: the dialog shows the commands for the switch and for Docker.
- **An HA master** is not replaced this way. **Remove** the old one and [add another](#add-an-ha-master). It polls nothing, so there is nothing else to change.

## Rename, remove, and leave

### On the master

- **Rename** changes a node's name on every page. The slave learns it at its next heartbeat.
- **Remove** shuts a node out at once: the master closes its connection and refuses it from then on. The node says that it was removed. To bring it back, choose **Leave the cluster** on it, then join with a new token.
- **Edit** on the HA master's tile changes its name and address.
- **Edit** also changes the cluster's name and address. Connected slaves learn a new address by themselves, so keep the old one working until each has been online once.

With an HA master, a mistake in the cluster's address is easy to undo. Correct it, and the master tells the HA master, which tells the slaves that no longer find the master.

### Leave the cluster

- **A slave** tells the master, and works on its own again.
- **The HA master** does the same. It keeps its copy of the inventory, with every schedule and output turned off, so that nothing is scanned or sent twice.
- **The master** can leave only when you have removed the other nodes. **Leave the cluster** then ends the cluster and closes the cluster port. The master keeps all its data.

## Run a cluster

### Hear about lost nodes

- **[Webhooks](webhooks.md#events)** tell Slack, Teams, or your own system when a node goes offline, when it is back, and when another node becomes the master.
- **[Metrics](monitoring.md#in-a-cluster)** give Prometheus each node's state and reads, and how far the copy is behind. Scrape both masters.

About the webhook events:

- **Turn them on:** a new endpoint has these events ticked. For an endpoint from before them, tick them in **Edit**.
- **Between the loss and the takeover** nobody sends anything, because the master is the one that sends. If **Take over by itself** is off, that lasts until an administrator takes over: watch both masters from outside as well.
- **Late events:** a master that was cut off from every other node sends what it could not send before, as soon as its line is back. So a late `node.offline` can name a node that is well.

### One address for both masters

After a takeover, the web interface and the API are at the new master's address. A reverse proxy or a load balancer in front of both can send everyone to the one in charge.

`GET /api/health/active` tells it which one that is, with no sign-in: `200` from the node in charge and `503` from any other.

For example, HAProxy on a machine that reaches both, with a certificate for `nerdpoll.example.com`:

```text
frontend nerdpoll
    mode http
    bind :443 ssl crt /etc/haproxy/nerdpoll.pem
    http-request set-header X-Forwarded-Proto https
    http-request set-header X-Forwarded-For %[src]
    default_backend masters

backend masters
    mode http
    option httpchk GET /api/health/active
    http-check expect status 200
    default-server check inter 2s fall 2 rise 3
    server poller1 192.0.2.10:8790
    server poller2 198.51.100.10:8790
```

- **Reaching the nodes:** the proxy must reach port `8790` of both. Each node must listen on an address the proxy reaches (`HOST` for Node.js, the published port in Docker), and allow only the proxy to it.
- **The path from the proxy to NerdPoll** is plain HTTP in this example. To encrypt it, turn on [HTTPS](https.md#in-a-cluster) on both masters and add this to `default-server`: `ssl verify required ca-file /etc/haproxy/nerdpoll-ca.crt`. For [generated certificates](https.md#generate-a-certificate), put both nodes' certificates in that file. The certificates must be for the addresses the proxy checks: add `verifyhost` with the name in the certificate.
- **Settings on both nodes:** `NERDPOLL_TRUST_PROXY=1` and `NERDPOLL_COOKIE_SECURE=true`. See [Remote access](configuration.md#remote-access).
- **Keep `rise` at 3 or more.** A master that comes back after it was replaced says for a moment that it is in charge, until it has asked the other one. Three good answers in a row, 2 seconds apart, take longer than that.
- **Sessions are not copied.** After a takeover or a switch, people sign in again. API tokens go on working.
- **To open the HA master itself**, for example to take over by hand, use its own address.
- **Keep the cluster port off the proxy.** This address is for people and programs. Nodes find both masters by themselves.

### Backups

- **The master:** [back it up](data-and-backups.md#back-up) as you would one NerdPoll.
- **The HA master is not a backup.** What someone deletes by mistake is gone from the copy a second later.
- **Schedule the backup on both masters.** After a takeover or a switch, it must run on the new one. `backup` also works on the HA master, and says that it saved the copy. The audit log does not name that backup.
- **A slave** needs no backup. If its data is lost, [replace it](#replace-a-slave): the new one gets its name and its networks.

### Rotate the key

[`rotate-key`](data-and-backups.md#rotate-the-key) needs a stopped NerdPoll. In a cluster, run it on the master:

1. With an HA master, turn off **Take over by itself**, so that it does not step in while the master is stopped.
2. Stop the master, run `rotate-key`, and start it.
3. The HA master takes the new key over by itself, over the encrypted connection. When **High availability** says **In step** again, turn **Take over by itself** on.

With `NERDPOLL_SECRET_KEY`, NerdPoll cannot hand the key over. Instead:

1. Stop both masters.
2. Run `rotate-key` on both with the same new key.
3. Put the new key in `NERDPOLL_SECRET_KEY` on both.
4. Start the master first.

A slave has a key of its own. Rotate it there, at any time.

### Upgrades

Upgrade the HA master first, then the master, then the slaves. See [Upgrade a cluster](upgrading.md#upgrade-a-cluster).

## Restore a master from a backup

Do this only when the old master is gone for good. With an HA master you do not need it: [that one takes over](#when-the-ha-master-takes-over).

A [backup](data-and-backups.md#back-up) of the master holds the cluster too. After you restore it, NerdPoll starts on its own, not as the master, so that two copies never both act as one.

1. Open **Cluster**. It says which cluster the database holds.
2. Choose **Make this the master**, with the address the old one had.

The slaves come back by themselves, also when the backup is from before a takeover.

## How nodes trust each other

- **Keys:** each node makes its own key pair. The private key never leaves the node, and is stored encrypted in `node.json` in its data folder.
- **Certificate authority:** the master runs one for the cluster alone, and signs a certificate for each node that joins. The authority's key is stored encrypted in the master's database.
- **Connections:** every one is TLS 1.3, with both sides showing their certificate. A node talks only to a master that this authority signed.
- **Removed nodes:** the master takes only nodes in its list, so a removed node is out at once, whatever its certificate says.
- **Renewal:** certificates last two years and renew by themselves after one.
- **Key rotation:** [`rotate-key`](data-and-backups.md#rotate-the-key) re-encrypts these keys with the others.

What crosses these connections:

- **To a slave:** the credentials for a job. They stay in its memory while the job runs, and are never written to its disk.
- **From a slave:** what it reads, its own addresses and system, and its latest warnings and errors.
- **To the HA master:** the database and its key. They go to that one node, over the same connection and nowhere else.

See [Security](security.md#distributed-nodes) for more on what crosses the network, and [Troubleshooting](troubleshooting.md#cluster) for what to check when a node does not join.

## See also

- [Polling agent for network devices](agent.md)
- [Install](install.md)
- [Configuration](configuration.md)
- [Monitoring](monitoring.md#in-a-cluster)
- [Upgrading](upgrading.md#upgrade-a-cluster)
- [Security](security.md)
- [Troubleshooting](troubleshooting.md)
