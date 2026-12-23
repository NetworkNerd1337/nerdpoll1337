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

- A machine that can reach your devices on UDP 161 (SNMP), and on TCP 22 if you want neighbors over SSH or devices that answer only SSH. NerdPoll also tries TCP 22, 443, and 830 on a device that does not answer, to tell one with no management access from one that is down. NerdPoll only sends requests out. Devices never connect to it.
- Docker with Compose, or Node.js 24 LTS (24.11.0 or later). See [Install](install.md).
- A read-only SNMP account on your devices: an SNMPv3 user (preferred) or an SNMPv2c community. See [Prepare your devices](discovery.md#prepare-your-devices).
- Optional: a running [NerdGram1337](https://github.com/NetworkNerd1337/NerdGram1337) 3.2 or later, if you want diagrams.

## 1. Install and sign in

With Docker, from a checkout of this repository:

```bash
docker compose up -d --build
```

```bash
docker compose exec nerdpoll cat /data/initial-admin-password.txt
```

Open http://127.0.0.1:8790. The landing page has the sign-in form.

![The landing page with the sign-in form on the right.](images/landing.png)

Sign in as `admin` with the password from the file. Two steps come before anything else:

1. Choose a new password of at least 12 characters that does not contain `admin`. NerdPoll then deletes the password file.
2. Set up two-factor sign-in, which the built-in admin must use: confirm your password, scan the QR code with an authenticator app on your phone, enter the code, and save the recovery codes.

Node.js, other options, and the details are in [Install](install.md).

## 2. Secure the admin account

Open **Profile** from your name at the bottom of the menu.

Fill in your name and email under **Details**, then **Save details**. **Two-factor sign-in** already shows **On**.

Then open **Users** and add a second administrator for someone you trust, so you are never down to one account. See [Users, roles, and sign-in](users.md).

## 3. Add a credential

Open **Credentials** and choose **Add SNMP v3** (or **Add SNMP v2c**).

For SNMPv3, enter the user name, choose **authPriv**, **SHA256** (or stronger) and **AES-128** (or AES-256), and enter both passphrases. **Save credential**. The passphrases are encrypted at once and never shown again.

Choose **Test** on the new credential and enter one device's address. A working credential reports the device's sysName, for example `SNMP answered: core1.example.com.`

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

The **Dashboard** shows the totals and the first page of devices. **Devices** is the full inventory, with search, filters, sorting, and **Export CSV**. Select a device for its identity, neighbors, and interfaces.

![The dashboard: device counts, then the discovered-devices table with search and filters.](images/dashboard.png)

To see it drawn, open **Map** and choose the network: devices in layers by role, solid lines for CDP and LLDP links, dashed for the ones NerdPoll inferred, and a click on a device opens its page. See [Map](features.md#map).

When the first scan looks right, edit the network and turn on **Scan on a schedule**.

## 7. Send it to NerdGram

In NerdGram, create an automation token with the **read-write** scope (**Settings**, **Automation tokens**).

In NerdPoll, open **Settings & outputs**, choose **Add NerdGram**, and enter NerdGram's address and the token. Turn on **Send a network's diagram after each completed scan**. Choose **Test**, then **Sync now**.

Each network becomes a diagram in NerdGram under the folder you chose (`NerdPoll/HQ campus.mmd` by default). See [Sending diagrams to NerdGram](nerdgram.md).

Not using NerdGram? Add an **HTTP feed** on the same page to send each network's topology to another app after every scan, or read it with an API token. See [Using NerdPoll with other tools](integrations.md). The dashboard's **Outputs** card shows how each output last went.

## 8. Invite your team

Open **Users**, then **Add user**. Give people the **Viewer** role unless they need to change configuration. Leave **Initial password** empty and NerdPoll makes a one-time password, shown once, that they change at first sign-in.

## What next

- Add the rest of your networks, and SSH credentials for devices that do not expose CDP or LLDP over SNMP or do not run SNMP at all. See [Discovering networks](discovery.md).
- Import vendor product MIBs so NerdPoll can name models. See [MIBs](discovery.md#mibs).
- Put NerdPoll behind a TLS reverse proxy before others use it. See [Remote access](configuration.md#remote-access).
- Set up backups of the data folder, including the encryption key. See [Data and backups](data-and-backups.md).

## See also

- [Features](features.md)
- [Install](install.md)
- [FAQ](faq.md)
