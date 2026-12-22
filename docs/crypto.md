# Crypto inventory

Find the cryptography your network uses: the TLS versions, cipher suites, key exchange groups, and certificates every address offers, so you can retire what is weak and plan the move to post-quantum key exchange.

[Back to the documentation index](README.md)

A crypto scan is not part of discovery. An administrator allows it for one network, starts it by hand, and it reads only that network's addresses. It is visible on the network by design: plain TCP connections and ordinary TLS handshakes, at a fixed, modest rate. Tell your security team before the first scan; [For your security team](#for-your-security-team) is written for them.

## Contents

- [What a crypto scan reads](#what-a-crypto-scan-reads)
- [Allow crypto scans of a network](#allow-crypto-scans-of-a-network)
- [Run a crypto scan](#run-a-crypto-scan)
- [Read the inventory](#read-the-inventory)
  - [Endpoints](#endpoints)
  - [Certificates](#certificates)
  - [On a device's page](#on-a-devices-page)
- [Limits and settings](#limits-and-settings)
- [For your security team](#for-your-security-team)
- [What it cannot see yet](#what-it-cannot-see-yet)
- [Ports](#ports)
- [The API](#the-api)
- [See also](#see-also)

## What a crypto scan reads

For each address, NerdPoll tries a TCP connection to each port in [Ports](#ports). On every port that accepts it, NerdPoll tries TLS, and when the port speaks TLS it records:

| What | How NerdPoll finds it |
| --- | --- |
| **TLS versions** | One handshake as a modern client makes it, then one limited to each version it did not get: TLS 1.3, 1.2, 1.1, and 1.0. |
| **Cipher suites** | TLS 1.3: one handshake per suite. TLS 1.2 and earlier: NerdPoll offers every suite, notes the one the server picks, and offers the rest again, until the server refuses. That lists exactly the suites the server takes. |
| **Key exchange groups** | One handshake per group at the newest version the server speaks: the post-quantum groups `X25519MLKEM768`, `SecP256r1MLKEM768`, `SecP384r1MLKEM1024`, and `MLKEM512`, `MLKEM768`, `MLKEM1024` (ML-KEM, FIPS 203), then X25519, X448, P-256, P-384, P-521, and the finite-field groups `ffdhe2048` to `ffdhe8192`. A group whose name has `MLKEM` in it is post-quantum. |
| **ALPN** | Whether the server picks `h2` or `http/1.1`. |
| **What a modern client gets** | The version, suite, and group of the first handshake. |
| **The certificate chain** | Each certificate the server sends: subject, names (SANs), issuer, serial number, validity, key type and size (RSA bits, or the EC curve), signature algorithm, SHA-256 fingerprint, and whether it is self-signed or a CA. |
| **Trust** | Whether the chain verifies to a CA in the [Mozilla CA store that Node.js ships](https://nodejs.org/api/tls.html#tlsrootcertificates), and if not, OpenSSL's reason, such as `DEPTH_ZERO_SELF_SIGNED_CERT` or `CERT_HAS_EXPIRED`. Whether the certificate names the address, or the device's name when NerdPoll knows one. |

A port that accepts the connection but does not speak TLS, such as SSH on 22, is recorded as open and **not TLS** after one handshake. Later steps of the plan read SSH algorithms and protocols that start in plain text and switch to TLS (STARTTLS); see [What it cannot see yet](#what-it-cannot-see-yet).

A typical TLS server takes 20 to 40 handshakes. A certificate is stored once, by its fingerprint, however many ports send it. When NerdPoll knows the device at an address, it sends the device's name as SNI, so a server with several certificates shows the one for that name.

## Allow crypto scans of a network

Crypto scans are off for every network until an administrator turns them on:

1. On **Networks**, edit the network.
2. Under **Crypto inventory**, tick **Allow crypto scans of this network's addresses**.
3. NerdPoll asks you to confirm that you are authorized to scan the network's addresses for cryptography, and that the people who run them know it may set off intrusion detection. **Allow crypto scans** ticks it; **Cancel** leaves it off. Then **Save network**.

NerdPoll records who confirmed it and when (**Edit** says `Allowed by <name>`), marks the network `Crypto scans allowed` on **Networks**, and writes `network.crypto_authorize` to the audit log. Unticking it warns that saving revokes it; saved, NerdPoll writes `network.crypto_revoke` and cancels a crypto scan of the network that is running. What earlier scans found is kept. A cloud network has no addresses NerdPoll scans, so it cannot allow crypto scans.

## Run a crypto scan

On **Networks**, an administrator sees **Crypto scan** on each network that allows crypto scans. Choose what to scan:

- **Discovered devices**: the management address of each device the network's scans polled over SNMP or SSH. Its name is sent as the TLS server name (SNI).
- **Every target address**: the network's targets (names resolved when the scan runs), less its exclusions, and its devices. At most 4,096 addresses; scan the devices only, or split the targets, for more.

The dialog counts the addresses, the ports each, the connections the scan starts with, and how long that takes at the rate in [Limits and settings](#limits-and-settings). **Start crypto scan** queues it and opens its log on **Crypto inventory**. One crypto scan runs at a time, apart from discovery scans; others wait in order.

![The Crypto scan dialog for HQ devices: Discovered devices chosen, 7 addresses, 60 TCP ports each, 420 connections at least, about 1 s at 500 a second, and a note that only TCP connects and TLS handshakes are sent.](images/crypto-scan.png)

The **Crypto scans** tab of **Crypto inventory** lists every crypto scan with its progress; **Log** shows what each found, one line per open port, and an administrator can **Cancel scan** one that is queued or running. A cancelled scan keeps what it found. A scan that was running when NerdPoll stopped is marked failed when it starts again.

A new scan of an address replaces what the last one found there. A port that answered before and does not now is removed from the inventory, and so is a certificate no endpoint sends any more. Deleting a network deletes its crypto inventory.

## Read the inventory

**Crypto inventory** is in the menu after **Map**. Every user can read it. Its **Overview** counts, for one network or all: TLS endpoints, endpoints that take a post-quantum key exchange group (with their share of the TLS endpoints), endpoints that take TLS 1.3, endpoints that still take TLS 1.0 or 1.1, certificates that have expired and that expire within 30 days, self-signed certificates, and TLS endpoints whose chain does not verify. Each card opens the endpoints or certificates it counts. The page's address keeps its tab and filters, so a filtered view can be bookmarked or shared.

![Crypto inventory: eight cards over the endpoints of HQ devices, with TLS versions coloured by age, the suite and group a modern client gets, post-quantum groups marked PQ, each certificate's key and expiry, and whether it verifies.](images/crypto.png)

### Endpoints

One row per open port: the address and its device, the port and its service, the TLS versions (TLS 1.3 in green, 1.0 and 1.1 in red), what a modern client gets, the certificate's name, key, and expiry, and whether it verifies (`Verifies`, `Name differs`, `Self-signed`, `Unknown CA`, `Expired`, or `Not trusted`, with OpenSSL's reason on hover). Filter by network, TLS version (or **Takes TLS 1.0 or 1.1**), key type, expiry, TLS or not, and text. **Details** opens every version accepted or refused, every key exchange group (post-quantum ones marked **PQ**, the one a modern client gets outlined), every suite by version, ALPN, and the whole chain, each certificate with **Download PEM**.

![An endpoint's details in the dark theme: only TLS 1.3 accepted, the groups SecP256r1MLKEM768 and X25519MLKEM768 marked PQ, and its three TLS 1.3 suites.](images/crypto-endpoint-dark.png)

### Certificates

One row per certificate, soonest expiry first: names, issuer, key (RSA under 2048 bits in red), signature algorithm (SHA-1 and MD5 in red), expiry, and how many endpoints send it. Filter by key type, expiry, self-signed or not, and text (names, issuer, or fingerprint). **Download** saves the certificate as a PEM file. A certificate is public, so NerdPoll stores it; it never holds a private key.

### On a device's page

Once a crypto scan has found an open port at a device's management address, its page has a **Cryptography** card: each such port with its TLS versions, what a modern client gets, its certificate, and whether it verifies, each with **Details**. **Open in Crypto inventory** shows the same endpoints there.

## Limits and settings

**Settings & outputs** has a **Crypto scans** card, for administrators. **Save crypto limits** saves them; the next crypto scan uses them.

| Setting | Default | Range | What it limits |
| --- | --- | --- | --- |
| New connections a second | 20 | 1 to 500 | New TCP connections and TLS handshakes a second, for the whole scan, spaced evenly. |
| Connections open at once | 16 | 1 to 128 | Connections open at the same time, for the whole scan. |
| Connections to one address at once | 2 | 1 to 8 | So no one device sees more than this many at a time. |
| Time to answer (ms) | 3000 | 500 to 15000 | How long NerdPoll waits for a connection or a handshake. |

At the defaults, an address that answers nothing takes 60 connections, three seconds at 20 a second; a TLS server takes 20 to 40 more. 254 addresses with five TLS servers take about 13 minutes. A cancel takes effect within a tenth of a second, even at the slowest rate.

## For your security team

A crypto scan looks like what it is: an inventory tool reading TLS. It does not try to hide, and you should not ask your security tools to stop watching. Allowlist the NerdPoll host in your detection tools instead, so its scans are recognized, and keep detection on for everything else.

What a crypto scan does:

- Opens plain TCP connections (a full handshake, from the NerdPoll host's own address) to the ports in [Ports](#ports). No raw packets, no SYN scan, no spoofed addresses, no decoys, no fragmentation.
- On a port that accepts, sends TLS ClientHellos and closes the connection once the server has answered. It sends no request after the handshake, offers no client certificate, and logs in to nothing.
- Paces itself at the rate in [Limits and settings](#limits-and-settings): evenly spaced, never in bursts, with no random timing.
- Reads only the addresses of a network an administrator allowed, and records who started each scan in the audit log.
- Stores certificates, which are public, and what the handshakes showed. It stores no secret.

What your tools will see: many short TLS connections from one host to many ports, some that fail on purpose (a handshake limited to one old version or one suite). IDS rules for TLS version or cipher probing may fire; that is expected.

## What it cannot see yet

- **SSL 3.0, RC4, export, NULL, and 3DES suites.** The OpenSSL in Node.js cannot offer them, so a server that takes only those shows as refusing the handshake. A later step adds a hand-written ClientHello that can.
- **SSH algorithms and host keys** (step 2), **STARTTLS** on SMTP, IMAP, POP3, LDAP, FTP, PostgreSQL, and RDP (step 3), and **IKEv2 and DTLS** over UDP (step 6). Until then their ports show as open and not TLS.
- **Findings and post-quantum readiness** (weak keys, weak signatures, legacy versions, expiry, graded), a CycloneDX CBOM export, CSV export, webhooks, and metrics (step 4).

The plan is [issue #87](https://github.com/NetworkNerd1337/nerdpoll1337/issues/87).

## Ports

A crypto scan tries each of these TCP ports on each address, in this order.

| Port | Service |
| --- | --- |
| 21 | FTP (STARTTLS) |
| 22 | SSH |
| 25 | SMTP (STARTTLS) |
| 110 | POP3 (STARTTLS) |
| 143 | IMAP (STARTTLS) |
| 389 | LDAP (StartTLS) |
| 443 | HTTPS |
| 444 | HTTPS (alternate) |
| 465 | SMTP over TLS |
| 563 | NNTP over TLS |
| 587 | SMTP submission (STARTTLS) |
| 636 | LDAP over TLS |
| 830 | NETCONF over SSH |
| 853 | DNS over TLS |
| 989 | FTPS data |
| 990 | FTPS |
| 992 | Telnet over TLS |
| 993 | IMAP over TLS |
| 994 | IRC over TLS |
| 995 | POP3 over TLS |
| 1433 | Microsoft SQL Server |
| 1521 | Oracle listener |
| 2083 | cPanel over TLS |
| 2087 | WHM over TLS |
| 2376 | Docker API over TLS |
| 2379 | etcd client |
| 2380 | etcd peer |
| 2484 | Oracle over TLS |
| 3269 | Global Catalog over TLS |
| 3306 | MySQL |
| 3389 | Remote Desktop |
| 4343 | HTTPS (Aruba) |
| 4443 | HTTPS (alternate) |
| 5061 | SIP over TLS |
| 5223 | XMPP over TLS |
| 5432 | PostgreSQL |
| 5443 | HTTPS (alternate) |
| 5671 | AMQP over TLS |
| 5986 | WinRM over HTTPS |
| 5989 | CIM over HTTPS |
| 6443 | Kubernetes API |
| 6514 | Syslog over TLS |
| 6697 | IRC over TLS |
| 7443 | HTTPS (alternate) |
| 8006 | HTTPS (Proxmox) |
| 8140 | Puppet over TLS |
| 8443 | HTTPS (alternate) |
| 8531 | WSUS over TLS |
| 8834 | HTTPS (Nessus) |
| 8883 | MQTT over TLS |
| 9090 | HTTPS (Cockpit) |
| 9093 | Kafka over TLS |
| 9200 | Elasticsearch |
| 9443 | HTTPS (alternate) |
| 10250 | Kubernetes kubelet |
| 10443 | HTTPS (SSL VPN) |
| 16443 | Kubernetes API (alternate) |
| 17990 | iLO remote console |
| 27017 | MongoDB |
| 50000 | SAP over TLS |

## The API

Every user may read; an administrator starts and cancels crypto scans. Each route is in the [route table](api.md#routes).

| Route | What it does |
| --- | --- |
| `GET /api/networks/:id/crypto-plan?scope=` | How many addresses and connections a crypto scan of the network would start with, or why it cannot run. `scope` is `all` (default) or `devices`. |
| `POST /api/networks/:id/crypto-scan` | Start a crypto scan: `{"scope": "all"}` or `{"scope": "devices"}`. `202` with the scan; `200` with the one already running. |
| `GET /api/crypto/summary?networkId=` | The counts on the page's cards, and the last scan. |
| `GET /api/crypto/endpoints` | Endpoints, paged (`page`, `pageSize` up to 200). Filters: `networkId`, `deviceId`, `address`, `port`, `tlsVersion` (`TLSv1.3`, `TLSv1.2`, `TLSv1.1`, `TLSv1`, or `legacy` for TLS 1.0 or 1.1), `keyType` (`RSA`, `EC`, `Ed25519`, …), `expiresBefore` and `expiresAfter` (a date or time), `tls`, `postQuantum` (takes a post-quantum group, or `false`: a TLS endpoint that takes none), `trusted` (`false`: completed a handshake whose chain does not verify), each `true` or `false`, and `q` (address, service, name, or certificate subject). |
| `GET /api/crypto/endpoints/:id` | One endpoint, with its whole certificate chain. |
| `GET /api/crypto/certificates` | Certificates, paged, soonest expiry first. Filters: `networkId`, `keyType`, `expiresBefore`, `expiresAfter`, `selfSigned`, `q`. |
| `GET /api/crypto/certificates/:id/pem` | The certificate as a PEM file. |
| `GET /api/crypto/scans`, `GET /api/crypto/scans/:id` | Crypto scans, newest first; one scan with its log. |
| `POST /api/crypto/scans/:id/cancel` | Cancel a crypto scan that is queued or running. |

List every endpoint that still takes TLS 1.0:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" 'http://127.0.0.1:8790/api/crypto/endpoints?tlsVersion=TLSv1&pageSize=200'
```

## See also

- [Security](security.md#post-quantum-readiness): NerdPoll's own TLS and post-quantum key exchange.
- [Features](features.md#crypto-inventory)
- [Networks and scans](discovery.md)
