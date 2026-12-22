# Crypto inventory

Find the cryptography your network uses: the TLS versions, cipher suites, key exchange groups, and certificates every address offers, the algorithms and host keys of its SSH servers, and what discovery already knows about SNMP and VPN crypto, so you can retire what is weak and plan the move to post-quantum key exchange.

[Back to the documentation index](README.md)

A crypto scan is not part of discovery. An administrator allows it for one network, starts it by hand, and it reads only that network's addresses. It is visible on the network by design: plain TCP connections, ordinary TLS handshakes, and SSH openings that name NerdPoll, at a fixed, modest rate. Tell your security team before the first scan; [For your security team](#for-your-security-team) is written for them.

## Contents

- [What a crypto scan reads](#what-a-crypto-scan-reads)
  - [SSH](#ssh)
  - [STARTTLS](#starttls)
- [Allow crypto scans of a network](#allow-crypto-scans-of-a-network)
- [Run a crypto scan](#run-a-crypto-scan)
- [Read the inventory](#read-the-inventory)
  - [Endpoints](#endpoints)
  - [The SSH tab](#the-ssh-tab)
  - [Certificates](#certificates)
  - [From discovery](#from-discovery)
  - [On a device's page](#on-a-devices-page)
- [Limits and settings](#limits-and-settings)
- [For your security team](#for-your-security-team)
- [What it cannot see yet](#what-it-cannot-see-yet)
- [Ports](#ports)
- [The API](#the-api)
- [See also](#see-also)

## What a crypto scan reads

For each address, NerdPoll tries a TCP connection to each port in [Ports](#ports). On every port that accepts it, NerdPoll tries TLS (on 22 and 830, SSH first; see [SSH](#ssh); on the mail, file, chat, directory, database, and Remote Desktop ports, after STARTTLS; see [STARTTLS](#starttls)), and when the port speaks TLS it records:

| What | How NerdPoll finds it |
| --- | --- |
| **TLS versions** | One handshake as a modern client makes it, then one limited to each version it did not get: TLS 1.3, 1.2, 1.1, and 1.0. |
| **Cipher suites** | TLS 1.3: one handshake per suite. TLS 1.2 and earlier: NerdPoll offers every suite, notes the one the server picks, and offers the rest again, until the server refuses. That lists exactly the suites the server takes. |
| **Key exchange groups** | One handshake per group at the newest version the server speaks: the post-quantum groups `X25519MLKEM768`, `SecP256r1MLKEM768`, `SecP384r1MLKEM1024`, and `MLKEM512`, `MLKEM768`, `MLKEM1024` (ML-KEM, FIPS 203), then X25519, X448, P-256, P-384, P-521, and the finite-field groups `ffdhe2048` to `ffdhe8192`. A group whose name has `MLKEM` in it is post-quantum. |
| **ALPN** | Whether the server picks `h2` or `http/1.1`. Not offered after STARTTLS: mail, file, chat, directory, and database protocols do not use it. |
| **What a modern client gets** | The version, suite, and group of the first handshake. |
| **The certificate chain** | Each certificate the server sends: subject, names (SANs), issuer, serial number, validity, key type and size (RSA bits, or the EC curve), signature algorithm, SHA-256 fingerprint, and whether it is self-signed or a CA. |
| **Trust** | Whether the chain verifies to a CA in the [Mozilla CA store that Node.js ships](https://nodejs.org/api/tls.html#tlsrootcertificates), and if not, OpenSSL's reason, such as `DEPTH_ZERO_SELF_SIGNED_CERT` or `CERT_HAS_EXPIRED`. Whether the certificate names the address, or the device's name when NerdPoll knows one. |

A port that accepts the connection but speaks neither TLS nor SSH is recorded as open, **not TLS**, after one handshake.

A typical TLS server takes 20 to 40 handshakes. A certificate is stored once, by its fingerprint, however many ports send it. When NerdPoll knows the device at an address, it sends the device's name as SNI, so a server with several certificates shows the one for that name.

### SSH

On ports 22 and 830 (NETCONF over SSH) NerdPoll reads SSH first, and tries TLS only when the port is not SSH. On any other port that is not TLS, it checks for SSH too, so SSH on 2222 or 8022 is found as well. An SSH server speaks first, so one connection shows what it offers:

| What | How NerdPoll finds it |
| --- | --- |
| **Identification line** | The line the server sends first, such as `SSH-2.0-OpenSSH_9.6`; the software is the part after the version. A server that speaks only SSH protocol 1 is recorded and skipped. |
| **Algorithms** | The server's `SSH_MSG_KEXINIT` (RFC 4253, section 7.1): the key exchange, host key, cipher, MAC, and compression algorithms it takes, in its order of preference. NerdPoll sends its own line, `SSH-2.0-NerdPoll_crypto`, reads the KEXINIT, and closes the connection. No key exchange, no login. |
| **Post-quantum key exchange** | A key exchange whose name has `mlkem` (ML-KEM, FIPS 203, such as `mlkem768x25519-sha256`, OpenSSH 9.9 and later) or `sntrup` (Streamlined NTRU Prime, such as `sntrup761x25519-sha512`, OpenSSH 9.0 and later) in it. |
| **Legacy algorithms** | Offered algorithms past their time: SHA-1 key exchange (`diffie-hellman-group14-sha1`, `diffie-hellman-group1-sha1`, `diffie-hellman-group-exchange-sha1`), `ssh-rsa` (SHA-1 signatures) and `ssh-dss` host keys, CBC, 3DES, RC4, Blowfish, and CAST ciphers, and MD5, SHA-1, RIPEMD, and 64-bit UMAC MACs. A server that offers one gives it to a client that asks for it. |
| **Host keys** | One more connection per host key type the server offers that NerdPoll's SSH client can use (Ed25519, ECDSA P-256, P-384, and P-521, RSA, DSA): a key exchange up to the server's signed reply, which carries its host key, then NerdPoll hangs up before it would log in. For each key: its type, size (RSA and DSA bits, or the curve), and SHA-256 fingerprint, written as OpenSSH writes it (`SHA256:…`). RSA is read once, with the best signature the server offers. |
| **Pinned key** | When discovery signs in to a device over SSH it pins the device's host key. NerdPoll shows whether the scan saw that same key at the device's address. |

A server whose KEXINIT cannot be read (a list that runs past its message, a packet length out of range) is recorded as SSH with what went wrong, and the scan moves on. A host key NerdPoll's SSH client cannot read is listed with the reason: a server that offers only post-quantum key exchange, for example, has no key exchange in common with it, so its algorithms are read but its host key is not. Host key certificates are listed among the algorithms but not read. The markers `kex-strict-s-v00@openssh.com` (strict key exchange, the fix for the Terrapin attack, CVE-2023-48795) and `ext-info-s` (RFC 8308) sit in the key exchange list but are not key exchanges: NerdPoll keeps them as sent and does not count or show them.

An SSH server takes one connection, plus one per host key type, usually three or four.

### STARTTLS

Some services start in plain text and switch to TLS when the client asks: mail, file transfer, chat, directories, and databases. Remote Desktop asks for TLS in its first message, so NerdPoll treats it the same way. On their ports NerdPoll speaks the protocol just far enough to ask, then reads TLS as on any other port, so each handshake in the list above follows the same few messages. It sends only what the upgrade needs: never a sender (`MAIL FROM`), a login, a user name, a password, or a query.

| Protocol | Ports | What NerdPoll sends, in order |
| --- | --- | --- |
| **SMTP** | 25, 587 | `EHLO nerdpoll-crypto.invalid`, `STARTTLS`; `QUIT` when there is no upgrade (RFC 3207) |
| **IMAP** | 143 | `a1 CAPABILITY`, `a2 STARTTLS`; `a2 LOGOUT` when there is no upgrade (RFC 3501) |
| **POP3** | 110 | `CAPA`, `STLS`; `QUIT` when there is no upgrade (RFC 2595) |
| **FTP** | 21 | `FEAT`, `AUTH TLS`; `QUIT` when there is no upgrade (RFC 4217) |
| **XMPP** | 5222 | `<stream:stream to='…'>` (the device's name, else its address), `<starttls/>`; `</stream:stream>` when there is no upgrade (RFC 6120) |
| **LDAP** | 389 | One `StartTLS extended request` (OID `1.3.6.1.4.1.1466.20037`, RFC 4511) |
| **PostgreSQL** | 5432 | One `SSLRequest` (8 bytes); the server answers `S` or `N` |
| **RDP** | 3389 | One `X.224 Connection Request asking for TLS or CredSSP` (19 bytes, with no cookie or routing token, so no user name; MS-RDPBCGR 2.2.1.1); CredSSP's authentication runs inside TLS, after the handshake NerdPoll reads, so it is never reached |

`nerdpoll-crypto.invalid` is a reserved name (RFC 2606) that says what is asking. Each such port shows one of:

- **Upgraded**: the service took STARTTLS. Its TLS versions, suites, groups, and certificate are listed as for any TLS port, marked **STARTTLS**.
- **No STARTTLS**: the service does not offer it (its capability list does not name it, LDAP answers `protocolError`, PostgreSQL answers `N`). Everything on that port, passwords and mail included, travels in plain text.
- **STARTTLS refused**: it offers STARTTLS and said no, with its reason (`454 TLS not available`, `-ERR …`). Also plain text only.
- On Remote Desktop, **TLS · RDP** or **No TLS · RDP**: a server without TLS uses Standard RDP Security, which encrypts with RC4 and does not prove the server is who it says, so it is shown in red too, with the server's reason (`SSL_NOT_ALLOWED_BY_SERVER`, `SSL_CERT_NOT_ON_SERVER`).

![The Endpoints tab filtered to Any STARTTLS port: FTP, SMTP, IMAP, and LDAP each marked with a green STARTTLS pill, LDAP's TLS 1.1 and 1.0 in red, and Remote Desktop marked TLS · RDP with a self-signed RSA 2048 certificate; most take TLS 1.3 with the post-quantum group X25519MLKEM768.](images/crypto-starttls.png)

![A POP3 port's details in the dark theme: Plain text · POP3 in red, and what NerdPoll sent, in order: CAPA, STLS, and QUIT, then, in red, that it offers STARTTLS but refused it, so everything on the port travels in plain text, and that no sender, login, user name, password, or query is ever sent.](images/crypto-starttls-dark.png)

When what answers on one of these ports is not that protocol (an HTTPS server on 25, say), NerdPoll reads the port as it reads any other: TLS, then SSH. A PostgreSQL server that sends anything after its `S` before TLS starts is recorded as refusing (the bytes could not be trusted; CVE-2021-23222).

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

![The Crypto scan dialog for HQ devices: Discovered devices chosen, 7 addresses, 61 TCP ports each, 427 connections at least, about 1 s at 500 a second, and a note that only TCP connects, TLS handshakes (after STARTTLS where a service needs it), and SSH openings that name NerdPoll and end before login are sent.](images/crypto-scan.png)

The **Crypto scans** tab of **Crypto inventory** lists every crypto scan with its progress; **Log** shows what each found, one line per open port, and an administrator can **Cancel scan** one that is queued or running. A cancelled scan keeps what it found. A scan that was running when NerdPoll stopped is marked failed when it starts again.

A new scan of an address replaces what the last one found there. A port that answered before and does not now is removed from the inventory, and so is a certificate no endpoint sends any more. Deleting a network deletes its crypto inventory.

## Read the inventory

**Crypto inventory** is in the menu after **Map**. Every user can read it. Its **Overview** counts, for one network or all, in three groups. **TLS**: TLS endpoints, endpoints that take a post-quantum key exchange group (with their share of the TLS endpoints), endpoints that take TLS 1.3, endpoints that still take TLS 1.0 or 1.1, certificates that have expired and that expire within 30 days, self-signed certificates, and TLS endpoints whose chain does not verify. **SSH**: SSH endpoints, those that offer a post-quantum key exchange (with their share), those that offer a legacy algorithm, and distinct host keys. **STARTTLS**: the ports where a service starts in plain text and can switch to TLS, those that did (with their share), and those left in **plain text only** (no STARTTLS, or it refused), in red. Each card opens the endpoints, SSH servers, or certificates it counts. The tabs are **Endpoints**, **SSH**, **Certificates**, **From discovery**, and **Crypto scans**. The page's address keeps its tab and filters, so a filtered view can be bookmarked or shared.

![Crypto inventory's overview after a completed crypto scan of HQ devices: eight TLS cards (13 TLS endpoints of 20 open ports, 8 with post-quantum key exchange at 62%, 8 taking TLS 1.3, 3 taking TLS 1.0 or 1.1 in red, 1 expired certificate of 8, 1 expiring, 5 self-signed, 4 not verifying), four SSH cards (5 SSH endpoints, 1 post-quantum, 2 offering legacy algorithms in red, 4 host keys), and three STARTTLS cards (9 STARTTLS ports, 7 upgrading to TLS at 78% in green, 2 plain text only in red).](images/crypto.png)

### Endpoints

One row per open port: the address and its device, the port and its service, the TLS versions (TLS 1.3 in green, 1.0 and 1.1 in red), what a modern client gets, the certificate's name, key, and expiry, and whether it verifies (`Verifies`, `Name differs`, `Self-signed`, `Unknown CA`, `Expired`, or `Not trusted`, with OpenSSL's reason on hover). An SSH port shows its software, whether its key exchange is post-quantum, how many legacy algorithms it offers, and its host keys instead. Filter by network, TLS version (or **Takes TLS 1.0 or 1.1**), key type, expiry, protocol (TLS, any STARTTLS port, TLS after STARTTLS, plain text with no STARTTLS, SSH, or neither), and text. A STARTTLS port has a pill by its address: green `STARTTLS · SMTP` when it switched to TLS, red `Plain text · POP3` when it did not, and why (`Its EHLO reply lists no STARTTLS`) where the suite would be. **Details** opens every version accepted or refused, every key exchange group (post-quantum ones marked **PQ**, the one a modern client gets outlined), every suite by version, ALPN, and the whole chain, each certificate with **Download PEM**. On a STARTTLS port it also lists, in order, exactly what NerdPoll sent before TLS on that port (no `QUIT` after an upgrade, no `STARTTLS` where none was offered), and what came of it.

![An endpoint's details in the dark theme: only TLS 1.3 accepted, the groups SecP256r1MLKEM768 and X25519MLKEM768 marked PQ, and its three TLS 1.3 suites.](images/crypto-endpoint-dark.png)

### The SSH tab

One row per SSH server: the address and its device, its software, **Post-quantum** or **Classical only** key exchange, how many legacy algorithms it offers (the names on hover), and each host key with its type and size (DSA and RSA under 2048 bits in red), the start of its fingerprint, and **Pinned** on the key discovery pinned. Filter by key exchange, legacy algorithms or not, host key type, and text (address, name, or software). **Details** opens the identification line, every key exchange (post-quantum ones marked **PQ**), host key algorithm, cipher, and MAC, the legacy ones in red and listed together, each host key with its whole fingerprint, whether the server still presents the key discovery pinned, and why any key could not be read.

![The SSH tab: five servers. OpenSSH_9.6 with ECDSA P-384 and Ed25519 keys; Cisco-1.25 offering seven legacy algorithms and a 1024-bit RSA key in red; dropbear, whose KEXINIT is malformed; OpenSSH_10.0 with post-quantum key exchange only, its key not read; and OpenSSH_9.8 on edge1, offering two legacy algorithms.](images/crypto-ssh.png)

### Certificates

One row per certificate, soonest expiry first: names, issuer, key (RSA under 2048 bits in red), signature algorithm (SHA-1 and MD5 in red), expiry, and how many endpoints send it. Filter by key type, expiry, self-signed or not, and text (names, issuer, or fingerprint). **Download** saves the certificate as a PEM file. A certificate is public, so NerdPoll stores it; it never holds a private key.

### From discovery

Before any crypto scan, NerdPoll already knows some of your crypto from discovery. **From discovery** lists it, read from what discovery stored, with no packet sent and no secret shown:

| What | Rating |
| --- | --- |
| **SNMP**: the version each device answered, and for SNMPv3 the security level and the authentication and privacy protocols of its credential. | SNMP v1 and v2c send the community in clear text: **Unprotected**. SNMPv3 `noAuthNoPriv` is **Unprotected**; `authNoPriv` (no encryption), or MD5, SHA-1, or DES, is **Weak**; `authPriv` with SHA-256 or stronger and AES is **Current**. |
| **SSH host key**: the key discovery pinned when it signed in over SSH. | **Noted** when a crypto scan saw the same key, or has read none yet; **Weak** when the last scan saw other keys at the address. |
| **IPsec tunnel**: the IKE version the cloud provider reports for a VPN tunnel (Google Cloud VPN). | IKEv1 is **Weak**; IKEv2 is **Current**. |

Filter by kind. The community string, passphrases, and keys stay encrypted where they are; this lists only how they protect.

### On a device's page

Once a crypto scan has found an open port at a device's management address, or discovery knows something of its crypto, its page has a **Cryptography** card. **From discovery** shows the device's SNMP protection, pinned SSH host key, and VPN tunnels, each rated. **From crypto scans** lists each open port with its TLS versions or SSH software, what a modern client gets, and its certificate or host keys, each with **Details**. **Open in Crypto inventory** shows the same there.

## Limits and settings

**Settings & outputs** has a **Crypto scans** card, for administrators. **Save crypto limits** saves them; the next crypto scan uses them.

| Setting | Default | Range | What it limits |
| --- | --- | --- | --- |
| New connections a second | 20 | 1 to 500 | New TCP connections, TLS handshakes, and SSH connections a second, for the whole scan, spaced evenly. |
| Connections open at once | 16 | 1 to 128 | Connections open at the same time, for the whole scan. |
| Connections to one address at once | 2 | 1 to 8 | So no one device sees more than this many at a time. |
| Time to answer (ms) | 3000 | 500 to 15000 | How long NerdPoll waits for a connection or a handshake. |

At the defaults, an address that answers nothing takes 61 connections, three seconds at 20 a second; a TLS server takes 20 to 40 more. 254 addresses with five TLS servers take about 13 minutes. A cancel takes effect within a tenth of a second, even at the slowest rate.

## For your security team

A crypto scan looks like what it is: an inventory tool reading TLS and SSH. It does not try to hide, and you should not ask your security tools to stop watching. Allowlist the NerdPoll host in your detection tools instead, so its scans are recognized, and keep detection on for everything else.

What a crypto scan does:

- Opens plain TCP connections (a full handshake, from the NerdPoll host's own address) to the ports in [Ports](#ports). No raw packets, no SYN scan, no spoofed addresses, no decoys, no fragmentation.
- On a port that accepts, sends TLS ClientHellos and closes the connection once the server has answered. It sends no request after the handshake, offers no client certificate, and logs in to nothing.
- On an SSH server, identifies itself as `SSH-2.0-NerdPoll_crypto`, so the server's log names it. It reads the server's algorithm lists and host keys and closes each connection before authentication: no user name, password, or key is ever sent. Servers may log these as connections closed before authentication (OpenSSH: `Connection closed by … [preauth]`).
- Paces itself at the rate in [Limits and settings](#limits-and-settings): evenly spaced, never in bursts, with no random timing.
- Reads only the addresses of a network an administrator allowed, and records who started each scan in the audit log.
- Stores certificates, which are public, and what the handshakes showed. It stores no secret.

What your tools will see: many short TLS connections from one host to many ports, some that fail on purpose (a handshake limited to one old version or one suite), and a few short SSH connections to each SSH server that end before login. IDS rules for TLS version or cipher probing, or for SSH connections without a login, may fire; that is expected. They are not brute force: NerdPoll never tries a login.

## What it cannot see yet

- **SSL 3.0, RC4, export, NULL, and 3DES suites.** The OpenSSL in Node.js cannot offer them, so a server that takes only those shows as refusing the handshake. A later step adds a hand-written ClientHello that can.
- **MySQL's and Microsoft SQL Server's TLS**, which start inside their own protocols' handshakes, and **IKEv2 and DTLS** over UDP (step 6). Their ports show as open and not TLS.
- **The host key of an SSH server that offers only post-quantum key exchange**: NerdPoll's SSH client has none, so the key is listed as not read. Its algorithms are read.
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
| 3389 | Remote Desktop (X.224, then TLS) |
| 4343 | HTTPS (Aruba) |
| 4443 | HTTPS (alternate) |
| 5061 | SIP over TLS |
| 5222 | XMPP (STARTTLS) |
| 5223 | XMPP over TLS |
| 5432 | PostgreSQL (SSLRequest) |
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
| `GET /api/crypto/endpoints` | Endpoints, paged (`page`, `pageSize` up to 200). Filters: `networkId`, `deviceId`, `address`, `port`, `tlsVersion` (`TLSv1.3`, `TLSv1.2`, `TLSv1.1`, `TLSv1`, or `legacy` for TLS 1.0 or 1.1), `keyType` (`RSA`, `EC`, `Ed25519`, …), `expiresBefore` and `expiresAfter` (a date or time), `tls`, `ssh`, `postQuantum` (takes a post-quantum group, or `false`: a TLS endpoint that takes none), `trusted` (`false`: completed a handshake whose chain does not verify), each `true` or `false`, `starttls` (`any` STARTTLS port, `upgraded` to TLS, or `missing`: plain text only), and `q` (address, service, name, certificate subject, or SSH software). |
| `GET /api/crypto/endpoints/:id` | One endpoint, with its whole certificate chain. |
| `GET /api/crypto/ssh` | SSH servers, paged, with their algorithms, legacy algorithms, and host keys. Filters: `networkId`, `deviceId`, `address`, `port`, `postQuantum` (offers a post-quantum key exchange, or `false`: offers none), `legacy` (offers a legacy algorithm, or `false`: none), `algorithm` (an exact name, in any list), `hostKeyType` (such as `ssh-ed25519` or `ssh-rsa`), and `q` (address, name, or software). `postQuantum=false` and `legacy=false` leave out a server whose algorithms could not be read. The endpoint list takes `ssh=true` too. |
| `GET /api/crypto/known` | What discovery knows: `{items, total}`, each `{kind, device, networkId, networkName, subject, detail, tone, advice}`, `kind` being `snmp`, `sshHostKey`, or `ipsec`, and `tone` `ok`, `warn`, `bad`, or empty. Filters: `networkId`, `deviceId`, `kind`. |
| `GET /api/crypto/certificates` | Certificates, paged, soonest expiry first. Filters: `networkId`, `keyType`, `expiresBefore`, `expiresAfter`, `selfSigned`, `q`. |
| `GET /api/crypto/certificates/:id/pem` | The certificate as a PEM file. |
| `GET /api/crypto/scans`, `GET /api/crypto/scans/:id` | Crypto scans, newest first; one scan with its log. |
| `POST /api/crypto/scans/:id/cancel` | Cancel a crypto scan that is queued or running. |

List every endpoint that still takes TLS 1.0:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" 'http://127.0.0.1:8790/api/crypto/endpoints?tlsVersion=TLSv1&pageSize=200'
```

List every SSH server that still offers 3DES, with its software:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" 'http://127.0.0.1:8790/api/crypto/ssh?algorithm=3des-cbc&pageSize=200' | jq -r '.items[] | "\(.address):\(.port) \(.sshSoftware)"'
```

## See also

- [Security](security.md#post-quantum-readiness): NerdPoll's own TLS and post-quantum key exchange.
- [Features](features.md#crypto-inventory)
- [Networks and scans](discovery.md)
