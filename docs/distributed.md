# Distributed nodes

Run several NerdPolls as one: a master that holds the inventory, and slaves in the places it cannot reach or cannot keep up with alone.

[Back to the documentation index](README.md)

## Contents

- [When you need more than one](#when-you-need-more-than-one)
- [How it works](#how-it-works)
- [What each node needs](#what-each-node-needs)
- [Make the master](#make-the-master)
- [Add a slave](#add-a-slave)
  - [One that is already running](#one-that-is-already-running)
  - [A new one in Docker](#a-new-one-in-docker)
- [The Cluster page](#the-cluster-page)
- [What a slave can do](#what-a-slave-can-do)
- [Rename, remove, and leave](#rename-remove-and-leave)
- [Restore a master from a backup](#restore-a-master-from-a-backup)
- [How nodes trust each other](#how-nodes-trust-each-other)
- [See also](#see-also)

## When you need more than one

One NerdPoll is enough for most sites. Add nodes when:

- one machine cannot finish its scans in the time you have;
- some networks can only be reached from another place: a branch, a second data center, a network behind a firewall;
- you want the polling traffic to start close to the devices.

A NerdPoll that is not in a cluster works exactly as before. Nothing changes until an administrator makes a cluster.

## How it works

| Node | What it does |
| --- | --- |
| **Master** | Holds everything: networks, devices, credentials, settings, scan results, and the outputs to NerdGram and other tools. You work with NerdPoll there. |
| **Slave** | Works for the master. It keeps no inventory of its own. |

Nodes talk over IP only, so each can be on its own subnet, at another site, or across a VPN. Slaves connect to the master, never the other way round, so only the master needs a port open, and a slave behind NAT works.

> Slaves can join, and the master shows their state. Sharing the scans among them is the next step of the plan; until it is built, the master still polls every network itself. See [Roadmap](roadmap.md#distributed-nodes).

## What each node needs

- The same version of NerdPoll as the master. A node with another version stays in the cluster, shows as **Other version**, and is given no work.
- A clock that is right, for example with NTP. The page warns when a slave's clock is 30 seconds or more away from the master's.
- A TCP connection from each slave to the master's cluster port, `8791` by default. Open that one port in the firewalls between them.

## Make the master

1. On the NerdPoll that has your networks, or a new one, open **Cluster**.
2. Under **Make this the master**, enter a name for the cluster and for this node, and the **Address for the other nodes**: a name or an IP address that every other node can reach. Add `:port` if it is not `8791`; write an IPv6 address with a port as `[2001:db8::10]:8791`.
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

On the master, open **Cluster** and choose **Add a node**. Enter a code from your authenticator app: letting a machine in needs an administrator with two-factor sign-in, as an API token does. NerdPoll shows a join token once. It works for one node, for an hour.

A join token holds the master's address, a one-time secret, and the fingerprint of the cluster's own certificate authority, so the new node knows it reached the right master before it sends anything. Treat it like a password: whoever has it can put a machine in your cluster. **Withdraw** one that you did not use.

### One that is already running

1. Sign in to the NerdPoll that should become a slave, and open **Cluster**.
2. Under **Join a cluster**, paste the token and give the node a name.
3. Choose **Join as a slave**.

Its own networks and devices, if it has any, stay in its database, but it stops scanning them and sends nothing to its outputs while it is a slave. They come back when it leaves. A NerdPoll with a scan running refuses to join until the scan ends.

### A new one in Docker

The dialog gives a command with the token in it. Run it on the other machine:

```bash
docker run -d --name nerdpoll-slave --restart unless-stopped \
  -v nerdpoll-slave-data:/data \
  -p 127.0.0.1:8790:8790 \
  -e NERDPOLL_NODE_NAME="$(hostname)" \
  -e NERDPOLL_JOIN=npj_... \
  ghcr.io/networknerd1337/nerdpoll1337:1.0.5
```

It joins by itself at its first start; nobody has to sign in to it. If the master does not answer yet, it keeps trying. Once it has joined, `NERDPOLL_JOIN` is ignored, so the container can keep it. The volume holds the node's place in the cluster: without it, a new container must join again with a new token.

## The Cluster page

On the master, the page draws the master above its slaves. Each node shows its state, version, the address it connects from, and when it was last heard:

| State | What it means |
| --- | --- |
| **Online** | The node answers. |
| **Offline** | The master has not heard from it for 16 seconds, about three heartbeats. |
| **Other version** | It answers, but runs another version than the master. |

On a slave, the page shows its master, whether it is connected, when it last had contact, and, when it is not connected, why. A slave that loses its master keeps trying, and comes back by itself.

Every signed-in user can see the page. Only administrators can change anything on it, and never with an [API token](api.md#what-a-token-cannot-do).

## What a slave can do

A slave's web interface has **Cluster**, **Users**, **API tokens**, **Audit log**, and your profile. These are the slave's own: signing in to a slave uses its own accounts, not the master's. Everything else is on the master. Through the [HTTP API](api.md), a slave refuses changes with `409` and the code `not_master`.

A slave does not start scheduled scans, sync to NerdGram or NetBox, or send webhooks and feeds.

## Rename, remove, and leave

- **Rename** changes a node's name on every page. The slave learns it at its next heartbeat.
- **Remove** shuts a node out at once: the master closes its connection and refuses it from then on. The node says that it was removed. To bring it back, choose **Leave the cluster** on it, then join with a new token.
- **Leave the cluster** on a slave tells the master and makes the node work on its own again.
- On the master, remove the other nodes first. **Leave the cluster** then ends it, and closes the cluster port. The master keeps all its data.
- **Edit** changes the cluster's name and address. Connected slaves learn a new address by themselves, so keep the old one working until each has been online once.

## Restore a master from a backup

A [backup](data-and-backups.md#back-up) of the master holds the cluster too. After you restore it, NerdPoll starts on its own, not as the master, so that two copies never both act as one. Open **Cluster**: it says which cluster the database holds. Choose **Make this the master** with the address the old one had, and the slaves come back by themselves.

Do this only when the old master is gone for good.

## How nodes trust each other

- Each node makes its own key pair. The private key never leaves the node, and is stored encrypted in `node.json` in its data folder.
- The master runs a certificate authority for the cluster alone. It signs a certificate for each node that joins, and its key is stored encrypted in the master's database.
- Every connection is TLS 1.3 with both sides showing their certificate. A node talks only to a master that this authority signed; the master takes only nodes in its list, so a removed node is out at once, whatever its certificate says.
- Certificates last two years and renew by themselves after one.
- [`rotate-key`](data-and-backups.md#rotate-the-key) re-encrypts these keys with the others.

See [Security](security.md#distributed-nodes) for what crosses the network, and [Troubleshooting](troubleshooting.md#cluster) for what to check when a node does not join.

## See also

- [Install](install.md)
- [Configuration](configuration.md)
- [Security](security.md)
- [Troubleshooting](troubleshooting.md)
