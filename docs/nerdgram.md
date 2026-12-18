# Sending diagrams to NerdGram

NerdPoll turns each discovered network into a network diagram in [NerdGram1337](https://github.com/NetworkNerd1337/NerdGram1337) through NerdGram's automation API. After each completed scan, the diagram is regenerated from the current inventory.

This needs NerdGram 3.2 or later, with its automation API.

## 1. Create a token in NerdGram

The token needs the **read-write** scope.

- NerdGram on Node.js: **Settings**, **Automation tokens**. The token is shown once.
- NerdGram in Docker: on the Docker host, run

```bash
docker exec nerdgram1337 nerdgram token create --name nerdpoll --scope read-write
```

## 2. Add the connection in NerdPoll

As an administrator, open **Settings & NerdGram**, then **Add NerdGram**.

| Field | What to enter |
| --- | --- |
| **Name** | A label, such as `NerdGram`. |
| **NerdGram address** | The address you open NerdGram at, without `/api`, such as `http://127.0.0.1:8787`. |
| **API token** | The token from step 1. It is encrypted at once and never shown again. To replace it, edit the connection and enter a new one. |
| **Folder in NerdGram** | Where diagrams go. Each network becomes `Folder/Network name.mmd`. |
| **Diagram view** | **Layer 2 (links)**, **Layer 3 (subnets)**, or **Layered (both)**. |
| **Enabled** | Off keeps the connection without sending anything. |
| **Send a network's diagram after each completed scan** | On: every completed scan sends that network. Off: send by hand. |

**Test** checks the address and the token and reports the token's name and scope. A read-only token is reported as such and cannot send.

**Sync now** sends every network now, or one network you choose. The connection shows when it last sent and whether that worked.

## What is sent

For one network, NerdPoll sends NerdGram's network JSON (`format: "network"`), built from the inventory:

- **Devices**: each polled device's short host name, platform, model, role, site, and management address. A CDP or LLDP neighbor that was not polled is added too, with what the neighbor reported, so the diagram shows the edge of what was scanned.
- **Interfaces**: the ones with an IPv4 address or a link, with name, description, speed, admin and operational status, and addresses. Other ports are left out to keep the diagram readable.
- **Links**: one per neighbor pair. The two sides of a link that both devices report are sent once. Interface names are sent as the device spells them; NerdGram shortens them for display (`Ethernet49/1` shows as `Eth49/1`).

NerdGram stores the JSON beside the diagram and regenerates the diagram's generated block. Each later sync replaces that block.

Nothing else is sent: no credentials, no SNMP or SSH output, no scan logs, no users. NerdPoll contacts only the NerdGram addresses an administrator configured, does not follow redirects, and gives up after a timeout.

## NerdGram on another machine or in Docker

NerdGram checks the `Host` header of every API request.

- **Same machine, both on Node.js**: use `http://127.0.0.1:8787`. Nothing else to set.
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

Then use `http://nerdgram1337:8787` as the NerdGram address, and set `NERDGRAM_ALLOWED_HOSTS=nerdgram1337` on NerdGram.

## When a sync fails

The connection's status and the **Test** result say what went wrong:

| Message | Fix |
| --- | --- |
| Could not reach NerdGram | Check the address, that NerdGram is running, and that this machine or container can reach it. |
| NerdGram answered 401. Check the API token. | The token is wrong or was revoked. Create a new one and edit the connection. |
| NerdGram answered 403 ... The token needs the read-write scope. | Create a read-write token. |
| NerdGram answered 403 ... Add this address to NERDGRAM_ALLOWED_HOSTS | NerdGram does not accept the host name NerdPoll used. See above. |

A failed sync never fails the scan. The scan's devices are kept, and the next sync sends them.
