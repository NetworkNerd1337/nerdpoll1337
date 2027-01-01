# Getting started

From a fresh install to a scanned network and a diagram in NerdGram, step by step.

[Back to the documentation index](README.md)

## Contents

- [Before you start](#before-you-start)
- [1. Install and sign in](#1-install-and-sign-in)
- [2. Secure the admin account](#2-secure-the-admin-account)
- [3. Add a credential](#3-add-a-credential)
- [4. Define a network](#4-define-a-network)
- [5. Run a scan](#5-run-a-scan)
- [6. Browse what was found](#6-browse-what-was-found)
- [7. Send it to NerdGram](#7-send-it-to-nerdgram)
- [8. Invite your team](#8-invite-your-team)
- [What next](#what-next)

## Before you start

You need:

- **A machine that can reach your devices.** NerdPoll only sends requests out. Devices never connect to it.
- **Docker with Compose**, or Node.js 24 LTS (24.11.0 or later). See [Install](install.md).
- **A read-only SNMP account on your devices**: an SNMPv3 user (preferred) or an SNMPv2c community. See [Prepare your devices](discovery.md#prepare-your-devices).
- **Optional:** a running [NerdGram1337](https://github.com/NetworkNerd1337/NerdGram1337) 3.2.5 or later, if you want diagrams.

The machine must reach the devices on these ports:

| Port | What it is for |
| --- | --- |
| UDP 161 | SNMP. |
| TCP 22 | SSH, if you want neighbors over SSH or have devices that answer only SSH. |
| TCP 22, 443, and 830 | A check of a device that does not answer. It tells one with no management access from one that is down. |

## 1. Install and sign in

With Docker, make a folder for NerdPoll and put [compose.yaml](../compose.yaml) in it. In that folder, start NerdPoll and read the first password:

```bash
curl -fsSLO https://raw.githubusercontent.com/NetworkNerd1337/nerdpoll1337/main/compose.yaml
```

```bash
docker compose pull
```

```bash
docker compose up -d
```

```bash
docker compose exec nerdpoll cat /data/initial-admin-password.txt
```

Open http://127.0.0.1:8790. The landing page has the sign-in form.

![The landing page with the sign-in form on the right.](images/landing.png)

Sign in as `admin` with the password from the file. Two steps come before anything else:

1. **Choose a new password** of at least 12 characters that does not contain `admin`. NerdPoll then deletes the password file.
2. **Set up two-factor sign-in**, which the built-in admin must use. Confirm your password, scan the QR code with an authenticator app on your phone, and enter the code. Save the recovery codes.

Node.js, other options, and the details are in [Install](install.md).

## 2. Secure the admin account

1. Open **Profile** from your name at the bottom of the menu.
2. Fill in your name and email under **Details**, then **Save details**. **Two-factor sign-in** already shows **On**.
3. Open **Users** and add a second administrator for someone you trust, so you are never down to one account.

See [Users, roles, and sign-in](users.md).

## 3. Add a credential

1. Open **Credentials** and choose **Add credential**, then **Add SNMP v3** (or **Add SNMP v2c**).
2. For SNMPv3, enter the user name. Choose **authPriv**, **SHA256** (or stronger), and **AES-128** (or AES-256), and enter both passphrases.
3. Choose **Save credential**. The passphrases are encrypted at once and never shown again.
4. Choose **Test** on the new credential and enter one device's address.

A working credential reports the device's sysName, for example `SNMP answered: core1.example.com.`

## 4. Define a network

Open **Networks**, then **Add network**.

- **Name**: `HQ campus`.
- **Site**: `HQ`. Devices found here get this site.
- **Targets**: one per line, for example `192.0.2.0/24`.
- **SNMP**: tick the credential from step 3.

Leave the rest as it is for now and choose **Save network**. Every field is explained in [Discovering networks](discovery.md#2-define-a-network).

## 5. Run a scan

Choose **Scan now** on the network. NerdPoll opens the scan, with its progress and a log that updates every 2 seconds.

![A finished scan: addresses probed, devices that answered, new devices, and the log.](images/scan-detail.png)

A /24 with a few devices usually finishes in under a minute. Addresses that do not answer are not logged one by one. If nothing answers, see [A scan finds no devices](troubleshooting.md#a-scan-finds-no-devices).

## 6. Browse what was found

- **Dashboard** shows the totals and the first page of devices.
- **Devices** is the full inventory, with search, filters, sorting, and **Export**. Select a device for its identity, neighbors, and interfaces.
- **Map** draws a network you choose, with devices in layers by role. Solid lines are CDP and LLDP links, and dashed ones are those NerdPoll inferred. Click a device to open its page. See [Map](features.md#map).

![The dashboard: device counts, then the discovered-devices table with search and filters.](images/dashboard.png)

When the first scan looks right, edit the network and turn on **Scan on a schedule**.

## 7. Send it to NerdGram

1. In NerdGram, create an automation token with the **read-write** scope (**Settings**, **Automation tokens**).
2. In NerdPoll, open **Settings & outputs** › **NerdGram connections**, choose **Add NerdGram**, and enter NerdGram's address and the token.
3. If the address starts with `http://`, tick **Allow plain HTTP for this connection**. Do so only for a NerdGram on the same machine or a network you control. With both in Docker, follow [Both in Docker on one host](nerdgram.md#both-in-docker-on-one-host).
4. Leave **Send a network's diagram after each completed scan** on, and choose **Save connection**.
5. Choose **Test**, then **Sync now**.

Each network becomes a diagram in NerdGram under the folder you chose (`NerdPoll/HQ campus.mmd` by default). See [Sending diagrams to NerdGram](nerdgram.md).

**Not using NerdGram?** On the same page, an **HTTP feed** sends each network's topology to another app after every scan. An app can also read it with an API token. See [Using NerdPoll with other tools](integrations.md).

The dashboard's **Outputs** card shows how each output last went.

## 8. Invite your team

1. Open **Users**, then **Add user**.
2. Give people the **Viewer** role unless they need to change configuration.
3. Leave **Initial password** empty. NerdPoll makes a one-time password, shown once, that they change at first sign-in.

To let people sign in with your identity provider instead, set up [single sign-on](users.md#single-sign-on).

## What next

- Add the rest of your networks. Add SSH credentials for devices that do not expose CDP or LLDP over SNMP, or do not run SNMP at all. See [Discovering networks](discovery.md).
- Read your UniFi, Meraki, Mist, Aruba Central, or Catalyst Center devices from their controller. See [Reading network controllers](controllers.md).
- Read your VMware or Proxmox VE hosts and their virtual machines. See [Reading virtualization hosts](virtualization.md).
- Read your AWS, Azure, and GCP accounts beside your devices. See [Reading cloud accounts](cloud.md).
- Import vendor product MIBs to name models NerdPoll does not know. See [MIBs](discovery.md#mibs).
- Hear about changes in Slack, Microsoft Teams, or your own systems. See [Webhooks](webhooks.md).
- List the cryptography your network offers, after you allow crypto scans of it. See [Crypto inventory](crypto.md).
- Turn on [HTTPS](https.md) before others use it: **Generate my own certificate** does it with one button. Or put NerdPoll behind a TLS [reverse proxy](configuration.md#remote-access).
- Set up backups of the data folder, including the encryption key. See [Data and backups](data-and-backups.md).

## See also

- [Features](features.md)
- [Install](install.md)
- [FAQ](faq.md)
