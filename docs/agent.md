# Polling agent for network devices

A small NerdPoll slave that runs in a container on a network device, such as a Cisco Catalyst switch, and polls what is near it.

[Back to the documentation index](README.md)

> The agent and its installer are tested against a synthetic switch and with Docker. They have not been tried on a physical Catalyst. Try them on a switch outside production first, and [report](troubleshooting.md#report-a-problem) what differs.

## Contents

- [What it is](#what-it-is)
- [Where it runs](#where-it-runs)
  - [Cisco Catalyst 9000](#cisco-catalyst-9000)
  - [Other devices](#other-devices)
- [Before you start](#before-you-start)
- [Install it from NerdPoll](#install-it-from-nerdpoll)
  - [What the check looks at](#what-the-check-looks-at)
  - [What changes on the switch](#what-changes-on-the-switch)
- [Install it yourself on a switch](#install-it-yourself-on-a-switch)
- [Run it with Docker](#run-it-with-docker)
- [Choose what it polls](#choose-what-it-polls)
- [See how it stands](#see-how-it-stands)
- [Update it](#update-it)
- [Remove it](#remove-it)
- [Stacks and switchovers](#stacks-and-switchovers)
- [The agent's file](#the-agents-file)
- [Security](#security)
- [When something fails](#when-something-fails)
- [See also](#see-also)

## What it is

The agent is a [slave](distributed.md) without the rest of NerdPoll. It connects to your master by IP, reads the devices the master gives it, and sends the answers back.

| | A full slave | The polling agent |
| --- | --- | --- |
| Runs on | A server | A switch, or any x86-64 Docker host |
| Polls with SNMP, SSH, and gNMI, and runs crypto scans | Yes | Yes |
| Web page, users, and API | Yes | No |
| Open ports | The web port | None |
| Can work on its own | Yes | No, only for a master |

Use it at a branch that has a Catalyst switch and no server.

## Where it runs

### Cisco Catalyst 9000

From Cisco's application hosting guides:

| Model | IOS XE from | How the agent connects |
| --- | --- | --- |
| Catalyst 9300, 9300L | 16.12.1 | Application port or management port |
| Catalyst 9300X | 17.6.1 | Application port or management port |
| Catalyst 9300LM | 17.9.1 | Application port or management port |
| Catalyst 9400 | 17.1.1 | Application port or management port |
| Catalyst 9410 | 17.5.1 | Application port or management port. See the note below. |
| Catalyst 9500X | 17.8.1 | Application port or management port |
| Catalyst 9500 High Performance | 17.5.1 | Management port only |
| Catalyst 9600 | 17.5.1 | Management port only |
| Catalyst 9200, other Catalyst 9500 | Never | These cannot run containers. |

The switch also needs:

- **An SSD.** IOS XE runs applications that Cisco did not sign only from one. On a Catalyst 9300 it is the USB 3.0 SSD at the back (`usbflash1:`). On the others it is the M.2 SATA SSD (`disk0:`).
- **A Cisco DNA Advantage license or higher**, which Cisco asks for application hosting. NerdPoll does not check it.
- **Free resources:** 3,700 CPU units, 1,024 MB of memory, and four times the size of the agent's file on the SSD. On a Catalyst 9300 that is half of what applications may use.

> **Catalyst 9410:** with a Supervisor 1, 1XL, or 1XL-Y, the application port works only after the command `enable` on it. Port `4/0/48` then does not. NerdPoll does not type that command.

### Other devices

The agent's file is a standard Docker image for x86-64. It runs on any device or machine where you can load one: see [Run it with Docker](#run-it-with-docker).

NerdPoll installs it over SSH on Cisco IOS XE only. There is no image for ARM.

## Before you start

1. **Make a master.** Open **Cluster** on your NerdPoll and choose [**Make this the master**](distributed.md#make-the-master). Use an address the switch can reach, over IPv4.
2. **Open the path** from the agent's own address to the master's cluster port, TCP `8791` by default. The agent needs no port open towards it.
3. **Turn on two-factor sign-in** on your **Profile**. Installing needs a code from your authenticator app.
4. **Choose an address** for the agent: a free IPv4 address of its own, with its gateway. The agent does not use DHCP.
5. **Know the VLAN**, for the application port. It must exist on the switch.

To let NerdPoll do the installation, also add an SSH credential on **Credentials**:

- Its user must sign in at privilege level 15. NerdPoll does not type an enable password.
- NerdPoll must reach the switch over SSH, from the master.

Use an account of its own for this, not the read-only one that polls. You can delete the credential afterwards, and choose another for an update.

## Install it from NerdPoll

On the master, open **Cluster**. **Polling agents** has the file, and the agents NerdPoll installed.

![The Polling agents card: the agent's file with its size and checksum, and an agent on a Catalyst 9300 that is online.](images/agents.png)

1. Choose **Install an agent**, then **Let NerdPoll install it over SSH**.
2. Enter the switch's address, the SSH credential, and the agent's name, port, VLAN, address, and gateway.
3. Choose **Check the switch**. NerdPoll reads the switch and changes nothing.
4. Read what it found, and every command it would send.
5. Enter a code from your authenticator app, and choose **Install the agent**.

![The result of a check: the model, the SSD, the resources, and what NerdPoll will change.](images/agent-check.png)

The log shows each command and the switch's answer. You can close it: the work goes on, and **Log** opens it again.

Plan for several minutes. The file is about 145 MB, and a switch may take minutes to start its container service for the first time.

| Field | What to enter |
| --- | --- |
| **The switch's address** | An IP address or a name. Add the port if SSH is not on 22. |
| **SSH credential** | One with privilege level 15. |
| **The agent's name** | Its name on **Cluster**. Letters, digits, dots, dashes, and underscores. |
| **How it connects** | **In a VLAN, by the application port**, or **By the management port**. |
| **VLAN** | For the application port only. |
| **The agent's own address** | With its prefix, such as `192.0.2.50/24`. |
| **Gateway** | In the same subnet. |
| **DNS server** | Needed when the master is known by name, or when the agent polls targets by name. |
| **Save the switch's configuration at the end** | On by default. It saves every change to the running configuration, not only these. |
| **Let the switch run applications that are not signed** | Off by default. See [below](#what-the-check-looks-at). |

### What the check looks at

Each line is **Good**, a **Note**, or a **Problem**. A problem stops the installation until you solve it.

- **Privilege level, model, and IOS XE release.**
- **The SSD** and its free space.
- **The container service (IOx).** NerdPoll turns it on if it is off.
- **Signatures.** If the switch runs signed applications only, the agent cannot start: Cisco has not signed it. Tick **Let the switch run applications that are not signed** to change that. It applies to every application on the switch.
- **CPU and memory** that other applications leave free.
- **The application port and the VLAN.** A port that is an access port is a problem: NerdPoll does not change it.
- **The SCP server**, which receives the file.

NerdPoll checks once more when you choose **Install the agent**. If the switch would now need other commands than those you saw, nothing is sent.

### What changes on the switch

| What | Changed when | After a removal |
| --- | --- | --- |
| `app-hosting appid nerdpoll`, with the agent's address and resources | Always | Gone |
| The agent's file on the SSD | Always | Gone |
| `iox` | It was off | Stays |
| The application port: trunk mode, and the VLAN added | It did not carry the VLAN | Stays |
| `ip scp server enable` | It was off | Turned off again right after the copy |
| `app-hosting verification disable` | You ticked the box, and signatures were checked | Stays |

If the work stops halfway, the entry says **Not installed** and why. Choose **Remove** to take back what is there, then install again.

## Install it yourself on a switch

Use this when NerdPoll cannot reach the switch over SSH, or when you want to type the commands.

1. Choose **Install an agent**, then **Type the commands on the switch yourself**.
2. Fill in the form, enter a code, and choose **Show the commands**. They hold a [join token](distributed.md#add-a-slave) that works once, for an hour, and are shown once.
3. **Download** the file, and copy it to the switch's SSD. If its SCP server is on, for example:

   ```bash
   scp -O nerdpoll-agent-1.2.0-amd64.tar admin@192.0.2.1:usbflash1:nerdpoll-agent-1.2.0-amd64.tar
   ```

4. Type the commands in order. Wait after the install command until `show app-hosting list` says `DEPLOYED`.

- **On a Catalyst 9400, 9500, or 9600**, write `disk0:` in place of `usbflash1:`.
- **If the application port is a trunk already**, use `switchport trunk allowed vlan add` and leave its other VLANs.

The agent shows among the slaves within a minute of its start. It is not in the list under **Polling agents**, which holds only what NerdPoll installed.

## Run it with Docker

For another vendor's device that runs Docker containers, or any x86-64 machine. Choose **Install an agent**, then **Run it on a Docker host**. The commands look like this:

```bash
docker load -i nerdpoll-agent-1.2.0-amd64.tar
```

```bash
docker run -d --name nerdpoll-agent --restart unless-stopped --memory 1g \
  -v nerdpoll-agent:/data \
  -e NERDPOLL_NODE_NAME=site-7 \
  -e NERDPOLL_JOIN_1=npj_... \
  nerdpoll-agent:1.2.0
```

On a device that manages containers in its own way, give it the same three things:

| Setting | Value |
| --- | --- |
| A folder that survives a restart | Mounted at `/data`. It holds the agent's place in the cluster. |
| `NERDPOLL_NODE_NAME` | The agent's name. |
| `NERDPOLL_JOIN` | The join token. If the device limits the length of a value, split it over `NERDPOLL_JOIN_1`, `NERDPOLL_JOIN_2`, up to `NERDPOLL_JOIN_9`. |

## Choose what it polls

A new agent polls nothing. On the master, open **Networks**, **Edit** a network, and tick the agent under [**Polled by**](distributed.md#choose-which-nodes-poll-a-network).

- **A branch:** give it a network of its own, and tick only the agent.
- **Hosts at once** on that network sets how many devices it reads together. Start at 8 on a switch, and raise it if scans are slow.
- **Every node** as the choice under **Polled by** includes agents.
- **The switch itself** can be a target, if the agent can reach one of its addresses.

[Crypto scans](crypto.md) of the network come from the agent too, when they are allowed.

## See how it stands

**On the Cluster page**, the agent's tile says `Slave · polling agent`, with its state, version, and what it reads. The list under **Polling agents** also shows its switch:

| State | What it means |
| --- | --- |
| **Online**, **Offline** | As for [every node](distributed.md#the-cluster-page). |
| **Installing**, **Updating**, **Removing** | NerdPoll is working on the switch. |
| **Not installed**, **Not updated**, **Not removed** | The last work failed. The entry and its **Log** say why. |
| **Update it** | It runs another version than the master, and is given no work. |
| **Not in the cluster** | Its node was removed on **Cluster**. Remove it from the switch, and install it again if you need it. |

**On the switch:**

```text
show app-hosting list
app-hosting connect appid nerdpoll session
status
```

**On a Docker host:**

```bash
docker exec nerdpoll-agent status
```

`status` names the node and the master, and says why the agent is not connected when it is not. `docker logs nerdpoll-agent` has its log.

## Update it

The agent must run the master's version. [Upgrade the master](upgrading.md#upgrade-a-cluster) first. It then has the new agent's file.

**An agent NerdPoll installed:** choose **Update** in the list. As for an installation, NerdPoll checks the switch, shows the commands, and asks for a code. It keeps the agent's name, networks, and settings.

**An agent you installed yourself:**

1. On its tile on **Cluster**, choose **Replace**, enter a code, and choose **Make a join token**.
2. Download the new file there, and copy it to the switch or the machine.
3. Type the commands shown, for the switch or for Docker.

The agent then has its old place in the cluster, with its networks. While it is being replaced, scans of a network that only it polls wait a minute, then fail and say so.

## Remove it

- **An agent NerdPoll installed:** choose **Remove** in the list. NerdPoll stops it, takes its configuration and file off the switch, and removes its node.
- **An agent you installed on a switch:** type these commands, delete the file from the SSD, and choose **Remove** on its tile.

  ```text
  app-hosting stop appid nerdpoll
  app-hosting deactivate appid nerdpoll
  app-hosting uninstall appid nerdpoll
  configure terminal
  no app-hosting appid nerdpoll
  end
  write memory
  ```

- **An agent on a Docker host:** run `docker rm -f nerdpoll-agent`, delete the volume with `docker volume rm nerdpoll-agent`, and choose **Remove** on its tile.
- **A switch that is gone:** choose **Forget** in the list, and **Remove** on the tile. **Forget** does not contact the switch.

**Remove** on the tile alone shuts the agent out of the cluster at once. The container goes on running, without credentials or work, until you take it off the switch.

## Stacks and switchovers

- The agent runs on the active switch of a stack, or the active supervisor.
- NerdPoll configures the application port of every switch in the stack, as Cisco asks. A switch you add later needs it too.
- The agent's file and data are on one SSD. After another switch takes over, the agent may not be there. If it stays **Offline**, use **Remove**, then install it again.

IOS XE decides whether applications start again after a reload. If the agent is **Offline** after one, look at `show app-hosting list`.

## The agent's file

`nerdpoll-agent-<version>-amd64.tar` is a Docker image archive. NerdPoll makes it from its own files when you ask for it, so it always matches the master's version. Nothing is downloaded from the internet.

- **What is in it:** Node.js, the system libraries it needs, and the part of NerdPoll that polls. No package manager, and nothing of the web interface.
- **Checksum:** the card shows its SHA-256. The same version always gives the same file.
- **From a script:** `GET /api/agents/package` with an administrator's [API token](api.md#polling-agents).

NerdPoll in Docker makes the file by itself, on x86-64 and on ARM. NerdPoll that runs from source lacks the parts for the switch, and the card says so. Add them once, on a machine with Docker, in the NerdPoll folder. Then restart NerdPoll:

```bash
docker build --target agent-runtime --output agent-runtime .
```

If you put that folder elsewhere, name it in [`NERDPOLL_AGENT_RUNTIME`](configuration.md#environment-variables).

## Security

The agent holds to the same rules as [every slave](security.md#what-a-slave-gets). In short:

- **It is given** the credentials of the networks it polls, only while it reads a device. They stay in its memory.
- **Its data folder** holds its certificate and key for the cluster, and how it stands. No inventory and no device credential.
- **It opens no port.** Its connection to the master is TLS 1.3, and both sides show a certificate.
- **It gives up root** at its start, before it opens a connection, and runs as uid 1001. If the device does not allow that, its log says so.

Whoever administers the switch can read the memory of its containers. Choose a switch you trust with the credentials of the networks it polls.

About the installation:

- **This is the only thing NerdPoll changes on a network device.** It needs an administrator's own session and a two-factor code each time. No API token and no assistant can start it.
- **The join token** stands in the switch's configuration. It worked once, for an hour, so it is worth nothing afterwards. NerdPoll masks it in the log.
- **The switch's SSH host key** is shown at the first check, and must be the same from then on.
- **Everything is recorded** in the [audit log](users.md#cluster), as `agent.` entries.

## When something fails

| What you see | Cause | Fix |
| --- | --- | --- |
| **The credential may not configure the switch** | Its user does not sign in at privilege level 15. | Use another user, or give this one level 15. NerdPoll types no enable password. |
| **No SSD** | No `usbflash1:` or `disk0:`, or it is not formatted for IOS XE. | Fit one, or format it. The front USB port and `flash:` do not work. |
| **The switch runs signed applications only** | The switch checks signatures. | Tick **Let the switch run applications that are not signed**, and check again. |
| **Another application uses the resources** | Too little CPU or memory is free. | Stop the other application, or use another switch. |
| `… is an access port` | The application port is not a trunk. | Make it a trunk yourself, or use the management port. |
| `The switch says: …` in the log | IOS XE refused the application. | The text is the switch's own. `show logging` has more. |
| It runs, but does not join | It cannot reach the master, or its token expired. | Run `status` in the container. Check the VLAN, the gateway, and the path to TCP `8791`. |
| **Not installed**, but the agent then joins | It took longer than NerdPoll waited. | Nothing: the list corrects itself. |
| The commands you typed fail at `activate` | The installation was not done. | Wait for `DEPLOYED` in `show app-hosting list`, then go on. |

For a node that does not join, see also [Troubleshooting](troubleshooting.md#a-node-does-not-join).

## See also

- [Distributed nodes](distributed.md)
- [Discovering networks](discovery.md)
- [Security](security.md#distributed-nodes)
- [HTTP API: polling agents](api.md#polling-agents)
