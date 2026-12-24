# Crypto inventory

Find the cryptography your network uses: the TLS versions, cipher suites, key exchange groups, and certificates every address offers, the algorithms and host keys of its SSH servers, what its VPN gateways take in IKE and its DTLS services offer over UDP, and what discovery already knows about SNMP and VPN crypto, so you can retire what is weak and plan the move to post-quantum key exchange.

[Back to the documentation index](README.md)

A crypto scan is not part of discovery. An administrator allows it for one network, starts it by hand or [on its own schedule](#scheduled-crypto-scans), and it reads only that network's addresses. It is visible on the network by design: plain TCP connections, ordinary TLS handshakes, and SSH openings that name NerdPoll, at a fixed, modest rate. Tell your security team before the first scan; [For your security team](#for-your-security-team) is written for them.

## Contents

- [What a crypto scan reads](#what-a-crypto-scan-reads)
  - [SSH](#ssh)
  - [STARTTLS](#starttls)
  - [UDP: IKE and DTLS](#udp-ike-and-dtls)
- [Allow crypto scans of a network](#allow-crypto-scans-of-a-network)
- [Choose the ports](#choose-the-ports)
  - [The estimate](#the-estimate)
- [Run a crypto scan](#run-a-crypto-scan)
  - [What changed](#what-changed)
- [Scheduled crypto scans](#scheduled-crypto-scans)
- [Read the inventory](#read-the-inventory)
  - [Endpoints](#endpoints)
  - [The SSH tab](#the-ssh-tab)
  - [Certificates](#certificates)
  - [From discovery](#from-discovery)
  - [On a device's page](#on-a-devices-page)
- [VPNs checked from both ends](#vpns-checked-from-both-ends)
- [Findings and post-quantum readiness](#findings-and-post-quantum-readiness)
  - [Finding rules](#finding-rules)
- [CBOM and CSV exports](#cbom-and-csv-exports)
  - [CBOM](#cbom)
  - [CSV](#csv)
- [Certificate expiry alerts and metrics](#certificate-expiry-alerts-and-metrics)
- [Limits and settings](#limits-and-settings)
- [For your security team](#for-your-security-team)
- [What it cannot see yet](#what-it-cannot-see-yet)
- [Ports](#ports)
  - [Default ports](#default-ports)
  - [Extended ports](#extended-ports)
  - [UDP ports](#udp-ports)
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
| **What OpenSSL cannot offer** | SSL 3.0, and RC4, 3DES, single DES, export, and NULL suites, which the OpenSSL in Node.js leaves out. NerdPoll builds the ClientHello for these itself, the first message any client of that time sent, listing only the suites it asks about: one for SSL 3.0, one up to TLS 1.2, each repeated without the suite the server picked, until it refuses. It reads the server's first answer, a ServerHello or an alert, and closes the connection: no key exchange starts. A server that takes only these is found too: it refuses every ordinary handshake, so it shows as **Legacy only**, with what it takes. |
| **Trust** | Whether the chain verifies to a CA in the [Mozilla CA store that Node.js ships](https://nodejs.org/api/tls.html#tlsrootcertificates), and if not, OpenSSL's reason, such as `DEPTH_ZERO_SELF_SIGNED_CERT` or `CERT_HAS_EXPIRED`. Whether the certificate names the address, or the device's name when NerdPoll knows one. |

A port that accepts the connection but speaks neither TLS nor SSH is recorded as open, **not TLS**, after one handshake.

A typical TLS server takes 20 to 40 handshakes, two of them hand-built.

![A legacy-only endpoint's details in the dark theme: 192.0.2.250:992, Telnet over TLS, trust Legacy only in red; TLS 1.3, 1.2, and 1.1 refused, TLS 1.0 and SSL 3.0 accepted in red; a note that a modern client is refused and NerdPoll found these with ClientHellos it builds itself; and four suites, 3DES and RC4, in TLS 1.0 and SSL 3.0.](images/crypto-legacy-dark.png) A certificate is stored once, by its fingerprint, however many ports send it. When NerdPoll knows the device at an address, it sends the device's name as SNI, so a server with several certificates shows the one for that name.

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

### UDP: IKE and DTLS

VPN gateways negotiate IPsec in IKE, and some VPNs, Remote Desktop gateways, and IoT devices speak DTLS, which is TLS over UDP. Neither listens on TCP, so a crypto scan reads them only when the network asks for it: tick **Also probe UDP (IKEv2 on 500 and 4500, DTLS on 4433, 3391, and 5684)** under **Crypto inventory**. It is off by default. NerdPoll then tries the [UDP ports](#udp-ports) on each address after its TCP ports.

![The Crypto inventory part of a network's form in the light theme: Ports to scan on Default, then Also probe UDP (IKEv2 on 500 and 4500, DTLS on 4433, 3391, and 5684) ticked in teal, with its warning that gateways log each probe as a failed negotiation; the estimate below counts 4 addresses, 61 TCP ports each, 244 connections at least, 420 UDP datagrams at most, 5 ports each (in teal), and about 2 s at 500 a second.](images/crypto-udp.png)

**IKE on UDP 500** (RFC 7296). NerdPoll sends an IKE_SA_INIT, the first message of IKEv2, offering every encryption, PRF, integrity, and key exchange transform it knows, AEAD and CBC, with ML-KEM-768, -512, and -1024 as additional key exchanges (RFC 9370). The gateway answers with the proposal it chose, or `NO_PROPOSAL_CHOSEN`. NerdPoll answers a `COOKIE` request and an `INVALID_KE_PAYLOAD` (the gateway wants another group) once each, as any initiator does, with real public keys. Then it asks once per transform, offering that one alone in a proposal the gateway takes otherwise, and lists each one the gateway accepts: about 28 more messages. Last, it sends an IKEv1 Main Mode first message, strongest transforms first, then one with only the broken ones, weakest first, to see whether the gateway still takes IKEv1, and the worst it takes. Every message carries the Vendor ID `NerdPoll_crypto`.

NerdPoll never sends IKE_AUTH, the message that proves who a peer is: it holds no pre-shared key or certificate for your VPN, and it never goes past the gateway's first answer, so no IKE SA is made. For each IKE endpoint it records:

| What | How NerdPoll finds it |
| --- | --- |
| **Versions** | IKEv2, IKEv1, or both, as they answered. |
| **What it chose** | The encryption, PRF, integrity, key exchange, and additional key exchange from the first IKE_SA_INIT, such as `AES-GCM-16-256, HMAC-SHA2-512, Curve25519 (31), ML-KEM-768 (36)`. |
| **Each transform it takes** | By type: encryption (with key length), PRF, integrity, key exchange groups by IANA name and number, such as `MODP-2048 (14)`, and additional key exchanges. |
| **Post-quantum** | Whether it takes ML-KEM (FIPS 203) as an additional key exchange (RFC 9370) or its main one. |
| **IKEv1** | The transform it chose in Main Mode (encryption, hash, group, authentication method), and the weakest it still takes. |

**IKE on UDP 4500** (RFC 3948): the same IKE_SA_INIT after the four zero bytes of the non-ESP marker, sent once, since gateways that use NAT traversal answer there with the choices they make on 500. NerdPoll does not ask about each transform there, and sends no IKEv1.

**DTLS on 4433, 3391, and 5684** (RFC 6347, RFC 9147). NerdPoll builds the ClientHello itself, since Node.js has no DTLS. It answers a HelloVerifyRequest's cookie, as every DTLS client must, puts a certificate sent in several datagrams back together, and reads DTLS 1.2 with every suite and then each suite left by elimination, as for TLS; DTLS 1.0; and DTLS 1.3 with each of its suites. It reads the ServerHello, the certificate chain, and the key exchange group, then stops: no key exchange is finished. A DTLS endpoint is listed with the TLS ones, its versions `DTLS 1.3`, `DTLS 1.2`, and `DTLS 1.0`, and its chain checked against the same CAs.

![The VPN (IKE) tab in the light theme: four IKE endpoints. 192.0.2.11:500/udp answers IKEv2 and IKEv1 (IKEv1 in red), chose AES-CBC-256, HMAC-SHA2-256, HMAC-SHA2-256-128, and MODP-2048 (14), and in IKEv1 still takes 3DES, SHA1, MODP-1024 (2) in red; 192.0.2.21:500/udp answers IKEv1 only, its weakest DES, MD5, MODP-768 (1), pre-shared key in red; 192.0.2.254 on 500 and 4500 answers IKEv2 alone and chose AES-GCM-16-256, HMAC-SHA2-512, Curve25519 (31), and ML-KEM-768 (36), marked PQ.](images/crypto-ike.png)

An IKE endpoint's **Details** shows which versions answered, what it chose, and each transform it takes by type, the weak ones in red:

![An IKE endpoint's details in the dark theme: IKEv2 Answered, IKEv1 No answer, a note that NerdPoll never sends IKE_AUTH, what it chose with ML-KEM-768 (36) marked PQ, and each transform it takes: encryption AES-GCM-16-256 and -128, three PRFs, integrity None: AEAD ciphers only, and key exchange groups.](images/crypto-ike-detail-dark.png)

UDP gives no sign of a closed port unless the host sends an ICMP port unreachable, and many hosts and firewalls drop UDP they do not want. So a UDP port that does not answer is never recorded as closed: NerdPoll sends each first message twice, then logs `No answer: open or filtered, UDP cannot tell` and moves on. Only a port that answers is an endpoint; one that sent ICMP port unreachable is logged as closed. A VPN gateway answers only peers it is set up for, on some models, so silence on 500 does not prove there is no VPN.

## Allow crypto scans of a network

Crypto scans are off for every network until an administrator turns them on:

1. On **Networks**, edit the network.
2. Under **Crypto inventory**, tick **Allow crypto scans of this network's addresses**.
3. NerdPoll asks you to confirm that you are authorized to scan the network's addresses for cryptography, and that the people who run them know it may set off intrusion detection. **Allow crypto scans** ticks it; **Cancel** leaves it off. Then **Save network**.

NerdPoll records who confirmed it and when (**Edit** says `Allowed by <name>`), marks the network `Crypto scans allowed` on **Networks**, and writes `network.crypto_authorize` to the audit log. Unticking it warns that saving revokes it; saved, NerdPoll writes `network.crypto_revoke` and cancels a crypto scan of the network that is running. What earlier scans found is kept. A cloud network has no addresses NerdPoll scans, so it cannot allow crypto scans.

## Choose the ports

Once crypto scans are allowed, **Ports to scan** under **Crypto inventory** chooses the TCP ports a crypto scan of the network tries on each address. **Save network** keeps the choice; each crypto scan of the network, by hand or on its schedule, uses it.

| Choice | Ports on each address | When to choose it |
| --- | --- | --- |
| **Default** | The 61 [default ports](#default-ports) | Where TLS and SSH usually listen: web, mail, directory, remote access, and management. The choice for a first scan. |
| **Extended** | The default ports and the 51 [extended ports](#extended-ports), 112 in all | Less common ports where TLS is often found: alternate HTTPS, appliance consoles, message queues, databases, secret stores, and cluster APIs. |
| **Custom** | The default ports, and the ports and ranges you list | A service you know of on a port of its own. Separate the ports and ranges with commas, spaces, or new lines: `8000-8100, 9999`. A port is from 1 to 65535; a range runs from the lower port to the higher; up to 4,096 ports in all. A port in the default list is tried once. |
| **All ports** | Every TCP port, 1 to 65,535 | Only when you must find every TLS service, and only after the network's owners agree: it is slow, and intrusion detection will see a port scan. |

The tier changes which ports a scan tries, nothing else: each open port is read as in [What a crypto scan reads](#what-a-crypto-scan-reads), and a port no list names is listed as `TCP <port>`. A crypto scan of every port of one address that answers nothing takes 65,535 connections, about 55 minutes at 20 a second; NerdPoll sends them at the same fixed rate as any other.

### The estimate

Under the choice, NerdPoll counts what a crypto scan of every target address would send, from the form as it is before you save it: the addresses (the targets less the exclusions, each name once), the ports each, the connections the scan starts with, and how long they take at the rate in [Limits and settings](#limits-and-settings). For a /24 on **All ports** at 100 a second, that is 254 addresses, 65,535 ports each, 16,645,890 connections, about 46.2 h.

With **Also probe UDP** ticked, it adds the UDP ports and about how many datagrams they take on addresses that answer on every one, counted in the time at the same rate: 105 more for each address. That is about the most an address that answers on every UDP port takes, when its gateway does not ask for a cookie each time; an address that answers nothing takes 18.

**All ports**, or a custom list of 1,000 ports or more, adds a warning with the count and the time, and asks you to tell your security team first. The [Crypto scan](#run-a-crypto-scan) dialog shows the same warning before such a scan starts. Scanning the discovered devices only sends less: their count, not the targets', times the ports.

![The Crypto inventory part of a network's form: Ports to scan with Default, Extended, Custom, and All ports, All ports chosen; for targets of 198.51.100.0/24, 254 addresses, 65,535 TCP ports each, 16,645,890 connections at least, about 9.3 h at 500 a second, and a warning to tell the security team first; below, Run crypto scans on a schedule, every day, of every target address.](images/crypto-ports.png)

## Run a crypto scan

On **Networks**, an administrator sees **Crypto scan** on each network that allows crypto scans. Choose what to scan:

- **Discovered devices**: the management address of each device the network's scans polled over SNMP or SSH. Its name is sent as the TLS server name (SNI).
- **Every target address**: the network's targets (names resolved when the scan runs), less its exclusions, and its devices. At most 65,536 addresses, as many as one network's targets; the estimate on the network's form says how long they take at its rate.

The dialog counts the addresses, the ports each (from the network's [port choice](#choose-the-ports), which it names), the connections the scan starts with, and how long that takes at the rate in [Limits and settings](#limits-and-settings). **Start crypto scan** queues it and opens its log on **Crypto inventory**. One crypto scan runs at a time, apart from discovery scans; others wait in order. In a [cluster](distributed.md), the nodes that poll the network run the scan; the dialog names them, and the log says which read each port.

![The Crypto scan dialog for HQ devices: Discovered devices chosen, 7 addresses, 61 TCP ports each, 427 connections at least, about 1 s at 500 a second, Ports: Default as the network's settings choose, and a note that only TCP connects, TLS handshakes (after STARTTLS where a service needs it), and SSH openings that name NerdPoll and end before login are sent.](images/crypto-scan.png)

The **Crypto scans** tab of **Crypto inventory** lists every crypto scan with its ports, its progress (with the time left while it runs, from its rate so far), what changed, and who started it (**Scheduled** for one that started on its schedule); **Log** shows what each found, one line per open port, and what changed (the log pages, searches, keeps its problems only, and downloads whole: see [Scan logs](features.md#scan-logs)), and an administrator can **Cancel scan** one that is queued or running. A cancelled scan keeps what it found. A crypto scan running when NerdPoll stops saves how far through its addresses it has gone and resumes from there when NerdPoll starts again, with what it had counted; a queued one stays queued. It is marked **Resumed**. If the addresses or ports to scan changed in between, it starts again from the first address. See [When NerdPoll restarts during a scan](discovery.md#when-nerdpoll-restarts-during-a-scan).

A new scan of an address replaces what the last one found there on the ports it tried. A port it tried that answered before and does not now is removed from the inventory, and so is a certificate no endpoint sends any more. A port it did not try is kept as the last scan that tried it found it: a custom scan of `8000-8100` does not forget what an extended scan found on 15671. When a crypto scan completes, it also removes what was found at an address that has left the network: one that is no longer a device of it nor in its targets, or that is now excluded. An address in the targets that a scan of the discovered devices did not read stays, and so does the address of a name DNS does not find. Deleting a network deletes its crypto inventory.

### What changed

Each crypto scan after a network's first compares what it finds with the inventory before it, on the ports it tries, and lists:

| Change | When | What it says |
| --- | --- | --- |
| **New** | An endpoint the inventory did not have | Whether it speaks TLS or SSH, or is open; for TLS, the certificate's name and expiry. |
| **Gone** | An endpoint that answered before and does not now | What it was: TLS, SSH, or open. |
| **Certificate changed** | An endpoint that now sends another certificate | The old certificate's name and expiry, and the new one's. |

The counts are on the **Crypto scans** tab (`2 new`, `1 gone`, `1 certificate`, or `No change`; a network's first scan says `First scan`), the scan's log ends with them (`Since the last crypto scan: 1 new endpoint, 1 endpoint gone, 1 certificate changed.`), and **Log** lists each, up to 500 a scan. A cancelled scan lists what it compared before it stopped.

![A scheduled crypto scan's log in the dark theme: custom ports, 162 each, started on its schedule; What changed since the scan before lists Certificate changed on 198.51.100.40:15671, with the old expiry and the new, and Gone on 198.51.100.40:443, which was TLS; the log ends with the counts.](images/crypto-changes-dark.png)

## Scheduled crypto scans

A network that allows crypto scans can run them on a schedule of their own, apart from discovery. Under **Crypto inventory**, tick **Run crypto scans on a schedule**, choose **Crypto scan frequency** (every 6 or 12 hours, every day, every week, or every 30 days) and **Crypto scan addresses** (**Discovered devices**, the default, or **Every target address**), and **Save network**. The schedule uses the network's [port choice](#choose-the-ports). **Networks** shows the schedule and the next run under the discovery schedule.

- It is off for every network until an administrator turns it on, and it needs crypto scans allowed. Revoking the authorization turns the schedule off; allowing it again leaves the schedule off until you turn it on.
- It never runs with discovery: a scheduled crypto scan waits while a discovery scan of the network is queued or running, and a scheduled discovery scan waits while a crypto scan of the network is. Neither is lost; each starts when the other is done, within half a minute.
- It never overlaps another crypto scan of the network. When one is queued or running at the time, that run is skipped and the next is one interval later.
- It runs within half a minute of its time, while NerdPoll runs. A run missed while NerdPoll was stopped starts once, when it starts again.
- Each run is listed on the **Crypto scans** tab with its start, its end, and [what changed](#what-changed), and in the audit log as `crypto.scan_start` with `scheduled` in its detail and no user. One that cannot start, such as **Discovered devices** before discovery has found any, is listed as failed with the reason.

A scheduled crypto scan is as visible as one started by hand: tell your security team its times, so they expect it.

## Read the inventory

**Crypto inventory** is in the menu after **Map**. Every user can read it. Its **Overview** counts, for one network or all, [findings](#findings-and-post-quantum-readiness) by severity, then in three groups. **TLS**: TLS endpoints, endpoints that take a post-quantum key exchange group (with their share of the TLS endpoints), endpoints that take TLS 1.3, endpoints that still take SSL 3.0, TLS 1.0, or 1.1, certificates that have expired and that expire within the warning window (30 days unless you change it), self-signed certificates, and TLS endpoints whose chain does not verify. **SSH**: SSH endpoints, those that offer a post-quantum key exchange (with their share), those that offer a legacy algorithm, and distinct host keys. **STARTTLS**: the ports where a service starts in plain text and can switch to TLS, those that did (with their share), and those left in **plain text only** (no STARTTLS, or it refused), in red. **VPN and DTLS**, once a network allows UDP or a scan found IKE or DTLS: IKE endpoints, post-quantum IKE, those that still take IKEv1, and DTLS endpoints. Each card opens the endpoints, SSH servers, or certificates it counts. Below them is **Post-quantum readiness**. The tabs are **Findings**, the first, **Endpoints**, **SSH**, **VPN (IKE)**, **Certificates**, **From discovery**, and **Crypto scans**. The page's address keeps its tab and filters, so a filtered view can be bookmarked or shared.

Before a network's first crypto scan its overview shows **Start your crypto inventory** in place of the cards: allow crypto scans (marked done, with the networks that allow them, and which also allow UDP), tell your security team, and run one. With **All networks**, it counts every network of devices.

With **All networks**, each row of **Endpoints**, **SSH**, and **VPN (IKE)** names the network whose crypto scan found it, under its service and device. Two networks that scan the same address each have their own row, and they can differ: a network that scans its discovered devices sends each device's name as the TLS server name, while one that scans bare addresses does not, so the same certificate can verify in one and show `Name differs` in the other.

![Crypto inventory's overview after a completed crypto scan of HQ devices: four findings tiles over a bar split by severity (2 critical, tinted red; 19 high; 7 medium; 2 low), then the TLS cards: 14 TLS endpoints of 20 open ports, 8 with post-quantum key exchange at 57%, 8 taking TLS 1.3, 4 taking SSL 3.0, TLS 1.0, or 1.1 in red, 1 expired certificate of 8, 1 expiring within 30 days, 5 self-signed, and 4 not verifying.](images/crypto.png)

### Endpoints

One row per open port: the address and its device, the port and its service, the TLS versions (TLS 1.3 in green, 1.0, 1.1, and SSL 3.0 in red), what a modern client gets, the certificate's name, key, and expiry, and whether it verifies (`Verifies`, `Name differs`, `Self-signed`, `Unknown CA`, `Expired`, `Not yet valid`, or `Not trusted`, with OpenSSL's reason on hover; `Legacy only` when only SSL 3.0 or an old suite gets an answer, `Handshake refused` when no handshake completes). An SSH port shows its software, whether its key exchange is post-quantum, how many legacy algorithms it offers, and its host keys instead. Filter by network, TLS version (or **Takes SSL 3.0, TLS 1.0 or 1.1, or DTLS 1.0**), key type, expiry, protocol (TLS, any STARTTLS port, TLS after STARTTLS, plain text with no STARTTLS, SSH, any UDP port, IKE (VPN, UDP), DTLS (UDP), or neither), and text. A STARTTLS port has a pill by its address: green `STARTTLS · SMTP` when it switched to TLS, red `Plain text · POP3` when it did not, and why (`Its EHLO reply lists no STARTTLS`) where the suite would be. **Details** opens every version accepted or refused, every key exchange group (post-quantum ones marked **PQ**, the one a modern client gets outlined), every suite by version, ALPN, and the whole chain, each certificate with **Download PEM**. On a STARTTLS port it also lists, in order, exactly what NerdPoll sent before TLS on that port (no `QUIT` after an upgrade, no `STARTTLS` where none was offered), and what came of it.

![An endpoint's details in the dark theme: only TLS 1.3 accepted, the groups SecP256r1MLKEM768 and X25519MLKEM768 marked PQ, and its three TLS 1.3 suites.](images/crypto-endpoint-dark.png)

### The SSH tab

One row per SSH server: the address and its device, its software, **Post-quantum** or **Classical only** key exchange, how many legacy algorithms it offers (the names on hover), and each host key with its type and size (DSA and RSA under 2048 bits in red), the start of its fingerprint, and **Pinned** on the key discovery pinned. Filter by key exchange, legacy algorithms or not, host key type, and text (address, name, or software). **Details** opens the identification line, every key exchange (post-quantum ones marked **PQ**), host key algorithm, cipher, and MAC, the legacy ones in red and listed together, each host key with its whole fingerprint, whether the server still presents the key discovery pinned, and why any key could not be read.

![The SSH tab: five servers. OpenSSH_9.6 with ECDSA P-384 and Ed25519 keys; Cisco-1.25 offering seven legacy algorithms and a 1024-bit RSA key in red; dropbear, whose KEXINIT is malformed; OpenSSH_10.0 with post-quantum key exchange only, its key not read; and OpenSSH_9.8 on edge1, offering two legacy algorithms.](images/crypto-ssh.png)

### Certificates

One row per certificate, soonest expiry first: names, issuer, key (RSA under 2048 bits in red), signature algorithm (SHA-1 and MD5 in red), expiry, and how many endpoints send it. Filter by key type, expiry, self-signed or not, and text (names, issuer, or fingerprint). **Details** opens everything the certificate says (subject, names, issuer, key, signature, validity, serial, SHA-256 fingerprint, CA and self-signed, first and last seen) and **Sent by**: every endpoint that sends it, with its device and network, as `Its own certificate` or in its chain (`In its chain: the CA that signed it`, or how many steps up). An endpoint's **Details** there opens that endpoint; closing it comes back to the certificate. **Download** saves the certificate as a PEM file. A certificate is public, so NerdPoll stores it; it never holds a private key.

### From discovery

Before any crypto scan, NerdPoll already knows some of your crypto from discovery. **From discovery** lists it, read from what discovery stored, with no packet sent and no secret shown:

| What | Rating |
| --- | --- |
| **SNMP**: the version each device answered, and for SNMPv3 the security level and the authentication and privacy protocols of its credential. | SNMP v1 and v2c send the community in clear text: **Unprotected**. SNMPv3 `noAuthNoPriv` is **Unprotected**; `authNoPriv` (no encryption), or MD5, SHA-1, or DES, is **Weak**; `authPriv` with SHA-256 or stronger and AES is **Current**. |
| **SSH host key**: the key discovery pinned when it signed in over SSH. | **Noted** when a crypto scan saw the same key, or has read none yet; **Weak** when the last scan saw other keys at the address. |
| **IPsec tunnel**: the IKE version the cloud provider reports for a VPN tunnel (Google Cloud VPN). | IKEv1 is **Weak**; IKEv2 is **Current**. |

Filter by kind. It is paged, like the other tabs. The community string, passphrases, and keys stay encrypted where they are; this lists only how they protect.

### On a device's page

Once a crypto scan has found an open port at a device's management address, or discovery knows something of its crypto, its page has a **Cryptography** card. **From discovery** shows the device's SNMP protection, pinned SSH host key, and VPN tunnels, each rated. **From crypto scans** lists each open port with its TLS versions or SSH software, what a modern client gets, and its certificate or host keys, each with **Details**. **Open in Crypto inventory** shows the same there.

## VPNs checked from both ends

A site-to-site VPN has two ends: a cloud gateway that a [cloud scan](cloud.md) reads, and the router or firewall at its peer address that a crypto scan with **Also probe UDP** reads. Each end alone can look fine. **Cloud tunnels**, a view on the **VPN (IKE)** tab, puts the two side by side, so you see whether they can agree, what they would agree on, and whether one end takes something weaker than the other asks for.

For each IPsec tunnel a cloud scan read (AWS Site-to-Site VPN, Azure VPN Gateway connections, Google Cloud VPN), NerdPoll knows from the provider which IKE versions, ciphers, integrity and PRF algorithms, and Diffie-Hellman groups its cloud side allows. Where the tunnel sets none, the provider's documented defaults stand in, marked as such ([the defaults](cloud.md#ike-settings-of-vpn-tunnels)). The pre-shared key is never read. NerdPoll then looks for an IKE endpoint, on UDP 500 or 4500, whose address is exactly the tunnel's peer address, in any network of devices. No new packet is sent: the view joins what the two scans stored.

Each tunnel is one row: the cloud gateway and tunnel, the peer address (and the polled device that holds it, on an interface or as its management address, as [hybrid links](cloud.md#hybrid-links) find it; none when two devices hold it), and its match:

| Match | What it means |
| --- | --- |
| **Strong match** | Both ends share a proposal with no weak part, and both take ML-KEM. |
| A severity and the findings | Both ends were read and something is wrong: see the rules below. |
| **Gateway not scanned** | No crypto scan with UDP has read IKE at the peer address. Add the address to a network's targets, tick **Also probe UDP**, and run a crypto scan of every target address. Not a finding: NerdPoll cannot tell yet. |
| **No IKE answer** | A crypto scan sent IKE to the peer address and nothing answered. Many gateways answer only peers they know, so this is not a finding either. |

**Compare** opens the two ends side by side: what the cloud side asks for (versions, encryption, integrity and PRF, groups) and whether it is configured or the provider's defaults, what the gateway takes (its IKE endpoint, which opens its details, and whether its lists are whole), what the two have in common, whether each takes ML-KEM, and each finding with what was seen. Filter by match, and search by cloud gateway, tunnel, or peer address.

A gateway's lists are *whole* when NerdPoll asked it about each IKEv2 transform; otherwise only the proposal it chose is known. NerdPoll raises **No common proposal** only from whole lists, so a gateway it knows only in part is never called incompatible.

The tunnel findings are in the findings list with the others, under the cloud gateway and in the tunnel's network:

| Rule | Severity | When |
| --- | --- | --- |
| `vpn-version-mismatch` | High | The two ends share no IKE version: the cloud allows only IKEv2 and the gateway answers only IKEv1, or the other way round. |
| `vpn-no-common` | High | They share a version, but no proposal both take, from the gateway's whole lists. The detail names what is missing: encryption, integrity, or a group. |
| `vpn-weak-common` | High | What they would agree on is weak: IKEv1 (RFC 9395), or a cipher, hash, or group RFC 8247 says not to use. |
| `vpn-gateway-weaker` | Medium | The gateway also takes weak things the cloud side never asks for: an attacker in the middle can't make the cloud use them, but the gateway takes them from anyone. Remove them from its IKE policy. |
| `vpn-no-pq` | Low | Not both ends take ML-KEM (RFC 9370 additional key exchange), so the tunnel's keys are classical only. The detail says which end is missing it. |

The match filter's **With findings**, and its count, leave out `vpn-no-pq`: for now it is true of most tunnels.

On a device's page, the cloud gateway and the polled device at the peer address both have a **VPN tunnels, checked from both ends** card with the same rows. The [CBOM](#cbom) holds each tunnel whose gateway is in its networks, and the findings [CSV](#csv) has a row for each tunnel finding.

From a script, with a Viewer token, list every tunnel whose two ends disagree:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" 'http://127.0.0.1:8790/api/crypto/tunnels?status=findings&pageSize=200' | jq -r '.items[] | "\(.device.name) \(.interface) -> \(.peerAddress): \([.findings[].rule] | join(", "))"'
```

## Findings and post-quantum readiness

**Findings** is the first tab after **Overview**. It lists what the inventory shows to be past its time, most severe first: one row per rule an endpoint, a certificate, or a device breaks, with the severity, the rule, what it is about, what NerdPoll saw (`TLS 1.1, TLS 1.0`, `RSA 1024`, `Its EHLO reply lists no STARTTLS`), and the standard behind the rule. **Why and what to do** opens the rule's reason and its fix. Filter by severity, rule, network, and text; the severity buttons keep their counts as you filter, so you can see what is left at each level. A certificate is one finding, however many endpoints send it, and says how many do. What a finding is about opens: an endpoint's details, a certificate on **Certificates**, or a device's page.

![The Findings tab: severity buttons All 30, Critical 2, High 19, Medium 7, and Low 2, a search box and a rule filter, then the list, most severe first. SSL 3.0 offered on 192.0.2.250:992 Telnet over TLS is open, showing why it matters (POODLE), what to do (turn SSL 3.0 off), and its source, RFC 7568; below it Certificate expired on access1's certificate, then high findings for SHA-1 SSH key exchange, a 1024-bit SSH host key, and TLS 1.0 and 1.1.](images/crypto-findings.png)

Findings are worked out each time you read them, from what crypto scans and discovery stored: nothing is sent to a device, and a fixed endpoint loses its findings with the next crypto scan that sees it fixed. SNMP findings come from discovery alone, so a network has them before its first crypto scan.

The **Overview** counts findings by severity, and has a **Post-quantum readiness** group:

- **Key exchange**: of the endpoints whose key exchange NerdPoll read (a completed TLS handshake, or an SSH server's offer), how many offer a post-quantum one (ML-KEM, FIPS 203; or `mlkem768x25519-sha256` and `sntrup761x25519-sha512` in SSH). This is the part that protects traffic recorded today from being read later.
- **Certificate keys** and **SSH host keys**: each key type in use and how many, post-quantum (ML-DSA, FIPS 204; SLH-DSA, FIPS 205) or classical. Authentication can move later than key exchange, but every classical key here is one to replace before a quantum computer can break it.

Each type opens the certificates or SSH servers that use it, and **TLS without it**, **SSH without it**, and, where a scan found VPN gateways, **VPN without it** open the endpoints that offer no post-quantum key exchange.

![Post-quantum readiness in the dark theme: key exchange 56%, 9 of 16 endpoints offering ML-KEM or another post-quantum key exchange, with a bar and the buttons TLS without it and SSH without it; certificate keys 0 of 8 post-quantum, RSA 5 and EC 3, both Classical; SSH host keys 0 of 3, ECDSA P-384, Ed25519, and ssh-rsa, all Classical.](images/crypto-readiness-dark.png)

**Certificate expiry warning (days)**, on **Settings & outputs** under **Crypto scans**, sets when a certificate counts as expiring: 30 days by default, 1 to 365. The Overview's expiring card, the `certificate-expiring` finding, and the [expiry alert](#certificate-expiry-alerts-and-metrics) all use it.

### Finding rules

| Rule | Severity | Title | Why, and what to do | Source |
| --- | --- | --- | --- | --- |
| `tls-ssl3` | Critical | SSL 3.0 offered | SSL 3.0 is broken: POODLE recovers what it carries, and nothing fixes it. Turn SSL 3.0 off. | RFC 7568 |
| `tls-null` | Critical | NULL suites offered | A NULL suite encrypts nothing: everything travels in clear text inside TLS records. Remove the NULL suites. | NIST SP 800-52 Rev. 2, section 3.3.1 |
| `tls-export` | Critical | Export suites offered | Export suites use 40-bit keys that are broken in minutes; FREAK and Logjam downgrade to them. Remove the export suites. | RFC 4346 (TLS 1.1), appendix A.5; NIST SP 800-52 Rev. 2, section 3.3.1 |
| `tls-des` | Critical | Single DES suites offered | DES has a 56-bit key, found by brute force in hours. Remove the DES suites. | NIST SP 800-131A Rev. 2, section 2 |
| `ike-des` | Critical | IKE with DES or NULL encryption | DES has a 56-bit key, found by brute force in hours, and NULL encrypts nothing; the IKE SA protects the keys of every IPsec tunnel under it. Remove DES and NULL from the gateway's IKE proposals; use AES-GCM or AES-CBC with a SHA-2 integrity algorithm. | RFC 8247, section 2.1 |
| `certificate-expired` | Critical | Certificate expired | Clients that check refuse it; clients that do not have learned to ignore warnings. Renew the certificate and install it on every endpoint that sends it. | RFC 5280, section 4.1.2.5 |
| `tls-legacy-version` | High | TLS 1.0 or 1.1 offered | TLS 1.0 and 1.1, and DTLS 1.0, which is TLS 1.1 over UDP, are deprecated: they rely on SHA-1 and MD5 and lack modern suites. Offer TLS 1.2 and 1.3 only (DTLS 1.2 and 1.3 over UDP). | RFC 8996; NIST SP 800-52 Rev. 2, section 3.1 |
| `tls-rc4` | High | RC4 suites offered | RC4's keystream is biased, so repeated secrets such as cookies can be recovered. Remove the RC4 suites. | RFC 7465 |
| `tls-3des` | High | 3DES suites offered | 3DES has a 64-bit block, so long sessions leak data (SWEET32), and NIST disallows it for encryption after 2023. Remove the 3DES suites. | NIST SP 800-131A Rev. 2, section 2; CVE-2016-2183 |
| `ike-3des` | High | IKE with 3DES | 3DES has a 64-bit block and NIST disallows it for encryption after 2023; IKEv2 deprecates it. Remove 3DES from the gateway's IKE proposals; use AES-GCM or AES-CBC. | RFC 8247, section 2.1; NIST SP 800-131A Rev. 2, section 2 |
| `ike-weak-group` | High | IKE with a weak Diffie-Hellman group | Groups 1, 2, and 5 (768, 1024, and 1536-bit MODP) are within reach of a well-funded attacker (Logjam), and groups 22 to 24 have small subgroups. Offer group 19, 20, or 31 (elliptic curves) or group 14 or larger MODP, and a post-quantum ML-KEM exchange where the gateway has one. | RFC 8247, section 2.4; NIST SP 800-77 Rev. 1, section 3.3 |
| `ike-v1-only` | High | IKEv1 only | IKEv1 is deprecated: its aggressive mode gives away a hash of the pre-shared key to crack offline, and it has none of IKEv2's fixes, AEAD ciphers, or post-quantum key exchange. Move the VPN to IKEv2, then turn IKEv1 off. | RFC 9395; NIST SP 800-77 Rev. 1, section 3 |
| `vpn-version-mismatch` | High | VPN: no common IKE version | The cloud side of the tunnel and the gateway do not speak the same IKE version, so the tunnel cannot come up, or comes up only through a setting NerdPoll did not see. Set the tunnel's IKE versions on both ends to IKEv2. | RFC 9395; NIST SP 800-77 Rev. 1, section 3 |
| `vpn-no-common` | High | VPN: no common proposal | Nothing the cloud side asks for in IKE is taken by the gateway, in the version both speak: the tunnel cannot come up, or flaps between rekeys. Add one of the cloud side's proposals to the gateway, or set the tunnel's IKE options in the cloud to what the gateway takes, preferring AES-GCM, SHA-2, and group 19, 20, or 14. | RFC 7296, section 2.7; RFC 8247 |
| `vpn-weak-common` | High | VPN: weak proposal in common | The two ends share a weak proposal (IKEv1, 3DES, DES, MD5, SHA-1, or group 1, 2, or 5), so the tunnel can be set up with it. Remove the weak transforms from both ends, keeping a common strong proposal: IKEv2 with AES-GCM or AES-CBC, SHA-2, and group 19, 20, or 14. | RFC 8247; RFC 9395 |
| `certificate-rsa-small` | High | RSA key under 2048 bits | RSA keys under 2048 bits give under 112 bits of security, which NIST disallows. Issue a new certificate with an RSA 3072 or EC P-256 key. | NIST SP 800-131A Rev. 2, section 3 |
| `certificate-weak-signature` | High | SHA-1 or MD5 signature | SHA-1 and MD5 collisions are practical, so a certificate signed with them can be forged. Reissue the certificate signed with SHA-256 or stronger. | NIST SP 800-131A Rev. 2, section 9; CA/Browser Forum Baseline Requirements, section 7.1.3 |
| `plain-text-only` | High | Plain text only: no STARTTLS | A mail, file, chat, directory, or database service without STARTTLS sends passwords and data in clear text. Turn on STARTTLS, or the service's TLS port, and require it. | RFC 8314 (mail); RFC 4513, section 3 (LDAP); RFC 4217 (FTP) |
| `rdp-standard-security` | High | Remote Desktop without TLS | Standard RDP Security encrypts with RC4 and does not prove the server is who it says. Require TLS or Network Level Authentication for Remote Desktop. | MS-RDPBCGR, section 5.3 |
| `ssh-kex-sha1` | High | SSH key exchange with SHA-1 | SHA-1 key exchanges are weak; diffie-hellman-group1-sha1 also uses a 1024-bit group. Offer curve25519-sha256, ecdh-sha2-nistp256, or a post-quantum hybrid instead. | RFC 9142, section 4 |
| `ssh-dss` | High | ssh-dss host key offered | DSA is limited to 1024-bit keys in SSH and withdrawn from FIPS 186-5. Remove the DSA host key; use Ed25519 or ECDSA. | FIPS 186-5; RFC 9142, section 3 |
| `ssh-rsa-small` | High | SSH RSA host key under 2048 bits | An RSA host key under 2048 bits gives under 112 bits of security. Generate a new host key: Ed25519, or RSA 3072. | NIST SP 800-131A Rev. 2, section 3 |
| `snmp-unprotected` | High | SNMP without protection | SNMP v1 and v2c send the community in clear text, and SNMPv3 noAuthNoPriv proves and hides nothing. Move the device to SNMPv3 authPriv with SHA-2 and AES. | RFC 3414; RFC 3410, section 6 |
| `snmp-weak-v3` | High | SNMPv3 with MD5 or DES | MD5 and SHA-1 authentication and DES privacy are past their time. Use SHA-256 or stronger authentication (RFC 7860) and AES privacy (RFC 3826). | RFC 7860; RFC 3826 |
| `ike-v1` | Medium | IKEv1 accepted beside IKEv2 | A gateway that still takes IKEv1 keeps IKEv1's weaknesses for any peer that asks for it, whatever its IKEv2 settings are. Move the peers that still use IKEv1 to IKEv2, then turn IKEv1 off. | RFC 9395 |
| `ike-weak-integrity` | Medium | IKE with MD5 or SHA-1 | HMAC-MD5 is not to be used in IKE, and HMAC-SHA-1 is on its way out as both PRF and integrity algorithm. Use HMAC-SHA2-256 or stronger as PRF and integrity algorithm, or an AEAD cipher. | RFC 8247, sections 2.2 and 2.3 |
| `vpn-gateway-weaker` | Medium | VPN: gateway takes weaker than the cloud needs | The gateway takes weak transforms the cloud side never asks for: a downgrade an attacker, or a misconfigured peer, can use with this gateway. Remove from the gateway the weak transforms this tunnel does not need, once no other peer uses them. | RFC 8247; NIST SP 800-77 Rev. 1, section 3 |
| `certificate-expiring` | Medium | Certificate expires soon | Clients refuse it once it expires. Renew it before it expires, on every endpoint that sends it. | RFC 5280, section 4.1.2.5 |
| `tls-untrusted` | Medium | Chain does not verify | A client cannot tell this server from an impostor without trusting the certificate by hand. Use a certificate from a CA the clients trust, with its whole chain. | NIST SP 800-52 Rev. 2, section 4.5.2 |
| `tls-name-mismatch` | Medium | Certificate does not name the host | The certificate does not name the host name NerdPoll reached the endpoint by, so a client that checks refuses it. Issue the certificate for the names and addresses clients use. | RFC 6125, section 6 |
| `ssh-rsa-sha1` | Medium | ssh-rsa (SHA-1) signatures offered | ssh-rsa signs with SHA-1; OpenSSH turned it off by default in 8.8. Offer rsa-sha2-256 and rsa-sha2-512, or an Ed25519 host key. | RFC 8332; RFC 9142, section 3 |
| `ssh-weak-cipher` | Medium | SSH CBC, 3DES, or RC4 ciphers offered | CBC modes in SSH leak plaintext, 3DES has a 64-bit block, and RC4 is broken. Offer chacha20-poly1305 and AES-GCM or AES-CTR only. | RFC 4344, section 4; RFC 8758 |
| `ssh-terrapin` | Medium | Open to Terrapin | It offers ChaCha20-Poly1305 or an encrypt-then-MAC mode without strict key exchange, so an attacker on the path can drop messages from the handshake. Update the SSH server to one with strict key exchange (OpenSSH 9.6 or later). | CVE-2023-48795 |
| `tls-cbc-only` | Low | Only CBC suites | Every suite it takes is CBC mode with a separate MAC, which padding-oracle attacks target; none is AEAD. Offer AES-GCM or ChaCha20-Poly1305 suites, and TLS 1.3. | NIST SP 800-52 Rev. 2, section 3.3.1 |
| `ssh-weak-mac` | Low | SSH MD5 or SHA-1 MACs offered | MD5 and SHA-1 MACs, and 64-bit UMAC, are past their time. Offer hmac-sha2-256-etm and hmac-sha2-512-etm. | RFC 6668 |
| `vpn-no-pq` | Low | VPN: no ML-KEM in common | The tunnel's keys come from a classical exchange alone, so traffic recorded now could be decrypted by a future quantum computer. Offer ML-KEM as an additional key exchange (RFC 9370) on both ends, where the cloud and the gateway support it. | RFC 9370; FIPS 203; NIST IR 8547 |

`tls-name-mismatch` is checked only where NerdPoll sent a name, the device's name, as SNI: reached by address alone, a certificate need not name the address. `certificate-weak-signature` leaves out a self-signed CA certificate, a root, whose own signature no client checks. A rule that covers suites (`tls-rc4`, `tls-3des`, and the rest) counts the suites the OpenSSL in Node.js offers and those the hand-built ClientHello finds. `ssh-terrapin` is a finding only where the server offers the affected modes and not `kex-strict-s-v00@openssh.com`.

## CBOM and CSV exports

### CBOM

The [**CBOM** page](cbom.md) shows it in the app: each asset and what depends on it, the policies, and the migration plan. **Download CBOM** › **CycloneDX 1.7**, on that page and beside the network picker on the Overview here, saves a CBOM (cryptographic bill of materials) of the network chosen there, or of every network of devices: a [CycloneDX 1.7](https://cyclonedx.org/docs/1.7/json/) JSON file, `nerdpoll-cbom-<network>.cdx.json`, that tools which read CycloneDX can load, compare, and track. **CycloneDX 1.6** in the same menu saves the same as [CycloneDX 1.6](https://cyclonedx.org/docs/1.6/json/), for a tool that does not read 1.7 yet: what 1.6 has no field for becomes a `nerdpoll:` property. It holds what crypto scans found, as components:

| Component | What it holds |
| --- | --- |
| Protocol | One for each TLS or DTLS version an endpoint takes (`TLS 1.3 at 192.0.2.10:443`, `SSL 3.0 at 192.0.2.250:992`), with its cipher suites, each with its algorithms, its key exchange groups, and, for the TLS 1.3 suites, the common TLS 1.2 ones, and the legacy ones, its IANA code point (`0x13`, `0x02`), and the certificates it uses. One for each SSH server (`SSH 2.0 at 192.0.2.10:22`), with every algorithm it offers and its host keys; and one for each version of IKE a gateway answers, with every transform it takes. Its properties give the network, address, port, service, device, when it was first and last seen, the STARTTLS protocol, whether it is the version a modern client gets (`nerdpoll:negotiated`), and whether the chain verifies; an SSH server's give its software and its legacy algorithms. |
| Certificate | Subject, issuer, serial number, validity and state (`active`, `deactivated` once expired, `pre-activation` before it starts), SHA-256 fingerprint, subject alternative names, and links to its signature algorithm and its public key. Its properties say whether it is self-signed or a CA. |
| Related crypto material | Each public key: a certificate's, or an SSH host key, with its algorithm, size, and fingerprint. A key that several certificates hold is one component, named `… and 1 more`, so a key reused across certificates shows. A CBOM never holds a private key or a secret: NerdPoll has none. |
| Algorithm | Each algorithm once, however many endpoints use it: its primitive (`kem`, `key-agree`, `signature`, `pke`, `ae`, `block-cipher`, `mac`, `hash`, …), its family and elliptic curve as the [CycloneDX cryptography registry](https://cyclonedx.org/registry/cryptography/) names them, parameter set, mode, what it does, its classical security level in bits ([NIST SP 800-57](https://csrc.nist.gov/pubs/sp/800/57/pt1/r5/final), tables 2 and 3), and its NIST quantum security level: 0 for what a quantum computer would break (RSA, ECDH, ECDSA, finite-field Diffie-Hellman) or what is already below the lowest category (MD5, SHA-1, DES, 3DES, RC4), and 1 to 5 as NIST IR 8547 gives them for AES, SHA-2, ML-KEM, ML-DSA, and SLH-DSA. A signature algorithm has its OID. A post-quantum one has `nerdpoll:postQuantum`. |
| Device | Each device NerdPoll polls that runs one of the protocols: vendor, model, software version, serial number, platform, and address. |

A name differs between protocols; the family and the curve do not. `ecdh-sha2-nistp256` in SSH, `P-256` in TLS, and `ECP-256` in IKE are all family `ECDH` on `nist/P-256`.

**How TLS agrees its keys** is read for each version by itself. TLS 1.3 lists the groups the server takes. An older version lists what its suites name: the elliptic curves for ECDHE, and RSA key transport (`RSA-PKCS1-1.5-2048`, by the size of the certificate's key) for `TLS_RSA_WITH_…`, which has no forward secrecy. ML-KEM works only in TLS 1.3, so an older version never lists it, even on a server that takes both. Where a scan did not see the group, the suite's own word stands (`ECDHE`, `DHE`).

Each asset lists where it was seen (`occurrences`: the address and port, with the service, network, and device), and `dependencies` say what uses what: the networks use their devices, a device its protocols, a protocol its algorithms, groups, and certificates, a certificate its signature algorithm, its key, and its issuer, and a key its algorithm. The references come from what a thing is (network, address and port, fingerprint, name), so they stay the same from one download to the next and two CBOMs can be compared; each download has its own serial number and time.

**What is wrong** is in `vulnerabilities`: each [finding rule](#findings-and-post-quantum-readiness) that applies, with its severity, why it matters, what to do, its source (`nerdpoll:basis`), any CVE, the components it affects, and each place with what was seen there (`nerdpoll:seen`). SNMP without encryption, and a service that answers only in plain text, are no protocol component: they affect the device.

**How complete it is** is said too. `metadata` has the lifecycle phase `discovery`, the networks covered with the time their last crypto scan finished (`nerdpoll:lastCryptoScan`), and those never scanned (`nerdpoll:networksNotScanned`). `compositions` marks the whole `incomplete`: a scan sees what answers on the ports it reads, never everything a network's software uses.

A cloud VPN tunnel whose gateway is in the CBOM's networks is a protocol component too (`IKE at core-tgw vpn-0a1b2c3d4e5f60001 tunnel 1 (cloud side)`): its properties give the provider, the cloud network, the tunnel, the peer address, the IKE versions the cloud allows and whether that is `configured` or the `provider defaults`, the gateway's endpoint, the match (`common proposal`, `no common proposal`, `gateway did not answer IKE`, or `gateway not scanned`), the proposal in common, and the [tunnel findings](#vpns-checked-from-both-ends).

A CBOM has no protocol for a port that answered in plain text, for what NerdPoll knows only [from discovery](#from-discovery) (SNMP, and a tunnel whose gateway is in none of its networks), or the certificate of a [legacy-only server](#what-it-cannot-see-yet).

From a script, with a Viewer token:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" -o hq.cdx.json 'http://127.0.0.1:8790/api/crypto/cbom?networkIds=1'
```

What a quantum computer would break, and where each is used:

```bash
jq -r '.components[] | select(.cryptoProperties.algorithmProperties.nistQuantumSecurityLevel == 0) | "\(.name): \([.evidence.occurrences[].location] | join(", "))"' hq.cdx.json
```

### CSV

The **Endpoints**, **Certificates**, and **Findings** tabs each have **Download CSV**, at the end of their filters: every row the filters match (at most 100,000), not only the page shown, as a CSV file for a spreadsheet (UTF-8, comma-separated, a header row). A field that starts with `=`, `+`, `-`, `@`, a tab, or a carriage return gets a leading `'`, so a spreadsheet never reads what a device sent as a formula.

- **Endpoints** (`nerdpoll-crypto-endpoints.csv`): network, device, address, port, service, protocol (`TLS`, `STARTTLS`, `plain text`, `SSH`), TLS versions, what a modern client gets, post-quantum, groups, suites, trust, the certificate's subject, fingerprint, expiry, and key, and for SSH its software, algorithm lists, legacy algorithms, and host keys.
- **Certificates** (`nerdpoll-crypto-certificates.csv`): names, subject, SANs, issuer, serial, fingerprint, validity, days left (negative once expired), key, signature algorithm, self-signed, CA, and how many endpoints send it.
- **Findings** (`nerdpoll-crypto-findings.csv`): severity, rule, title, what it is about, what NerdPoll saw, network, device, certificate fingerprint, the fix, and its source.

## Certificate expiry alerts and metrics

The `crypto.certificate_expiring` [webhook event](webhooks.md#events) tells you once when a certificate an endpoint sends comes within the **Certificate expiry warning**, and once more when it expires, for each network that has it: `Certificate www.example.com: expires 2027-01-31, in 12 days. Sent by 192.0.2.10:443 (edge1.example.com).` It names up to three endpoints, then how many more. NerdPoll checks after each crypto scan, every 30 seconds, and when the warning's days change, from what it stored: it connects to nothing to check. A certificate first seen already expired is told once, as expired. A renewed certificate has a new fingerprint, so it starts afresh. A new webhook endpoint has the event ticked; tick it on an endpoint you added before.

The [metrics](monitoring.md#metrics) have `nerdpoll_crypto_certificate_expiry_timestamp_seconds`, when each certificate each endpoint sends expires, and `nerdpoll_crypto_findings`, the findings by network and severity. A Prometheus alert two weeks before:

```yaml
- alert: CertificateExpiresSoon
  expr: nerdpoll_crypto_certificate_expiry_timestamp_seconds{chain_position="0"} - time() < 14 * 86400
  annotations:
    summary: "{{ $labels.subject }} on {{ $labels.endpoint }} expires within two weeks."
```

## Limits and settings

**Settings & outputs** has a **Crypto scans** card, for administrators. **Save crypto limits** saves them; the next crypto scan uses them.

| Setting | Default | Range | What it limits |
| --- | --- | --- | --- |
| New connections a second | 20 | 1 to 500 | New TCP connections, TLS handshakes, and SSH connections a second, for the whole scan, spaced evenly. With UDP, each datagram counts as one: UDP has no connection, so the limit counts packets. |
| Connections open at once | 16 | 1 to 128 | Connections open at the same time, for the whole scan. |
| Connections to one address at once | 2 | 1 to 8 | So no one device sees more than this many at a time. |
| Time to answer (ms) | 3000 | 500 to 15000 | How long NerdPoll waits for a connection or a handshake, and for an answer to a UDP datagram. |
| Certificate expiry warning (days) | 30 | 1 to 365 | Not a limit: when a certificate counts as expiring, for the Overview, findings, and the expiry alert. |

At the defaults, an address that answers nothing takes 61 connections, three seconds at 20 a second; a TLS server takes 20 to 40 more. 254 addresses with five TLS servers take about 13 minutes. Every target address of a /20 (4,094) takes about 3.5 hours at 20 a second and 8 minutes at 500; scan the discovered devices only, or raise the rate where your network and its intrusion detection allow, for large ranges. With UDP, an address that answers nothing takes 18 datagrams more (each first message sent twice: IKEv2 and IKEv1 on 500, DTLS 1.2 and 1.3 on each DTLS port), and waits for each answer, two ports at a time. A cancel takes effect within a tenth of a second, even at the slowest rate. When several nodes of a [cluster](distributed.md#choose-which-nodes-poll-a-network) share a scan, these limits are still totals: each node gets an equal part of the rate, and the connections open at once are counted over all of them.

## For your security team

A crypto scan looks like what it is: an inventory tool reading TLS and SSH. It does not try to hide, and you should not ask your security tools to stop watching. Allowlist the NerdPoll host in your detection tools instead, so its scans are recognized, and keep detection on for everything else. In a [cluster](distributed.md), allowlist each node that polls the network: a scan comes from their addresses, not from the master's, unless the master polls it too.

What a crypto scan does:

- Opens plain TCP connections (a full handshake, from the NerdPoll host's own address) to the ports in [Ports](#ports). No raw packets, no SYN scan, no spoofed addresses, no decoys, no fragmentation.
- On a port that accepts, sends TLS ClientHellos and closes the connection once the server has answered. It sends no request after the handshake, offers no client certificate, and logs in to nothing.
- On an SSH server, identifies itself as `SSH-2.0-NerdPoll_crypto`, so the server's log names it. It reads the server's algorithm lists and host keys and closes each connection before authentication: no user name, password, or key is ever sent. Servers may log these as connections closed before authentication (OpenSSH: `Connection closed by … [preauth]`).
- Paces itself at the rate in [Limits and settings](#limits-and-settings): evenly spaced, never in bursts, with no random timing.
- Reads only the addresses of a network an administrator allowed, and records who started each scan in the audit log; a scheduled one is recorded as `scheduled`.
- Tries the network's [port choice](#choose-the-ports): 61 ports on each address by default, 112 on **Extended**, every TCP port on **All ports**. All ports is a port scan in your tools' eyes; ask the network's owners before choosing it.
- Stores certificates, which are public, and what the handshakes showed. It stores no secret.
- Only when the network asks for UDP: sends IKE_SA_INIT and IKEv1 Main Mode first messages, each with the Vendor ID `NerdPoll_crypto`, to UDP 500 and 4500, and DTLS ClientHellos to 4433, 3391, and 5684, from its own address, at the same rate (a datagram counts as a connection). It never sends IKE_AUTH or a key exchange, and makes no IKE SA or tunnel.

What your tools will see: many short TLS connections from one host to many ports, some that fail on purpose (a handshake limited to one old version or one suite), and a few short SSH connections to each SSH server that end before login. IDS rules for TLS version or cipher probing, or for SSH connections without a login, may fire; that is expected. They are not brute force: NerdPoll never tries a login.

With UDP, VPN gateways log each IKE_SA_INIT NerdPoll sends as a failed or half-open negotiation from an unknown peer (`NO_PROPOSAL_CHOSEN` for the questions they refuse, and an IKE SA that times out for the ones they take), and may count them toward a rate limit or a ban of the address for a while. About 35 messages reach each gateway on 500 and a few on 4500. Tell the people who run the VPN first, and allowlist the NerdPoll host if their gateway blocks peers that fail often. DTLS servers log a handshake that stopped after the server's first flight.

## What it cannot see yet

- **The certificate of a legacy-only server.** A server that takes only SSL 3.0 or suites OpenSSL cannot offer is read by hand-built ClientHellos that stop at its first answer, so its versions and suites are listed but not its certificate.
- **MySQL's and Microsoft SQL Server's TLS**, which start inside their own protocols' handshakes. Their ports show as open and not TLS.
- **A VPN gateway's authentication.** NerdPoll stops before IKE_AUTH, so the gateway's certificate or the kind of pre-shared key it uses, and the IPsec (ESP) proposals of its tunnels, are not read. No IPsec MIB is read over SNMP. A cloud VPN tunnel's IKE settings, from the provider's API, are compared with its gateway under [VPNs checked from both ends](#vpns-checked-from-both-ends); a tunnel between two gateways that are not in a cloud is not.
- **QUIC** on UDP 443, which needs a QUIC client.
- **A UDP service that answers only peers it knows**: silence is recorded as silence, never as closed.
- **The host key of an SSH server that offers only post-quantum key exchange**: NerdPoll's SSH client has none, so the key is listed as not read. Its algorithms are read.

The plan is [issue #87](https://github.com/NetworkNerd1337/nerdpoll1337/issues/87).

## Ports

A crypto scan tries the default ports first, in this order, then the ports its [port choice](#choose-the-ports) adds, lowest first.

### Default ports

Every crypto scan tries these.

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

### Extended ports

**Extended** tries these too. None of them is in the default list.

| Port | Service |
| --- | --- |
| 631 | IPP (printing) |
| 902 | VMware ESXi (TLS) |
| 1443 | HTTPS (alternate) |
| 2222 | SSH (alternate) |
| 2377 | Docker Swarm (TLS) |
| 2443 | HTTPS (alternate) |
| 3443 | HTTPS (alternate) |
| 4222 | NATS (TLS) |
| 4433 | HTTPS (alternate) |
| 4646 | Nomad API |
| 4848 | GlassFish admin over TLS |
| 5000 | Container registry |
| 5001 | HTTPS (Synology) |
| 5349 | TURN over TLS |
| 5480 | VMware appliance (VAMI) |
| 6379 | Redis |
| 6380 | Redis over TLS |
| 7002 | WebLogic over TLS |
| 7071 | Zimbra admin over TLS |
| 7473 | Neo4j over HTTPS |
| 7687 | Neo4j Bolt |
| 8007 | HTTPS (Proxmox Backup) |
| 8089 | Splunk management |
| 8172 | IIS Web Deploy over TLS |
| 8181 | HTTPS (alternate) |
| 8200 | HashiCorp Vault |
| 8243 | HTTPS (WSO2) |
| 8444 | HTTPS (alternate) |
| 8501 | Consul over HTTPS |
| 8843 | HTTPS (UniFi) |
| 9042 | Cassandra CQL |
| 9043 | WebSphere admin over TLS |
| 9094 | Kafka over TLS (alternate) |
| 9142 | Cassandra CQL over TLS |
| 9243 | HTTPS (Elastic) |
| 9300 | Elasticsearch transport |
| 9392 | HTTPS (Greenbone) |
| 9440 | HTTPS (Nutanix Prism) |
| 9444 | HTTPS (alternate) |
| 10000 | HTTPS (Webmin) |
| 10257 | Kubernetes controller manager |
| 10259 | Kubernetes scheduler |
| 11207 | Couchbase over TLS |
| 12443 | HTTPS (alternate) |
| 15671 | RabbitMQ management over TLS |
| 18091 | Couchbase admin over TLS |
| 26257 | CockroachDB |
| 27018 | MongoDB shard |
| 27019 | MongoDB config server |
| 61614 | ActiveMQ STOMP over TLS |
| 61617 | ActiveMQ over TLS |

### UDP ports

Only when the network asks for UDP. **Datagrams** is about the most the port takes when it answers, in the [estimate](#the-estimate).

| Port | Service | Protocol | Datagrams |
| --- | --- | --- | --- |
| 500 | IKE (IPsec VPN) | IKE | 33 |
| 3391 | Remote Desktop Gateway (DTLS) | DTLS | 23 |
| 4433 | DTLS VPN (F5 and others) | DTLS | 23 |
| 4500 | IKE NAT traversal (IPsec VPN) | IKE | 3 |
| 5684 | CoAP over DTLS | DTLS | 23 |

UDP 443 is not tried: QUIC there needs a QUIC client.

## The API

Every user may read; an administrator starts and cancels crypto scans. Each route is in the [route table](api.md#routes).

| Route | What it does |
| --- | --- |
| `GET /api/networks/:id/crypto-plan?scope=` | How many addresses and connections a crypto scan of the network would start with, or why it cannot run: `{scope, portTier, addresses, devices, ports, connections, udpPorts, datagrams, perSecond, seconds, error}`. `scope` is `all` (default) or `devices`. The network's port choice, unless `portTier` (`default`, `extended`, `custom`, `all`) and `customPorts` count another, and `udp` (`true` or `false`) another UDP choice. `seconds` counts connections and datagrams. |
| `POST /api/networks/crypto-estimate` | [The estimate](#the-estimate) for a form not yet saved: `{targets, exclusions, portTier, customPorts, udp}` gives `{addresses, ports, connections, udpPorts, datagrams, perSecond, seconds, tooMany, error}`. Admin. |
| `POST /api/networks/:id/crypto-scan` | Start a crypto scan: `{"scope": "all"}` or `{"scope": "devices"}`. `202` with the scan; `200` with the one already running. |
| `GET /api/crypto/summary?networkId=` | The counts on the page's cards, and the last scan; `findings` by severity; `expiringSoon` within `expiringDays`, the setting; and `readiness`: `keyExchange` (`endpoints` read, how many `postQuantum`; an IKE endpoint counts once its gateway chose a proposal), `certificateKeys` and `hostKeys` (each `{type, count, postQuantum}`). With UDP: `ikeEndpoints`, `ikePostQuantum`, `ikeV1` (still takes IKEv1), and `dtlsEndpoints`. |
| `GET /api/crypto/findings` | [Findings](#findings-and-post-quantum-readiness), most severe first, paged (`page`, `pageSize` up to 500): `{items, total, counts, byRule, rules}`. Each item is `{key, rule, severity, title, detail, label, target, device, networkId, networkName}`; `target` is an `endpoint` (with its address, port, and service), a `certificate` (with its fingerprint and how many endpoints send it), a `device`, or a `tunnel` (`{deviceId, interface, peerAddress, endpointId, peerDeviceId}`). `counts` (by severity) and `byRule` count everything in scope before the `severity` and `rule` filters; `rules` is the rule table. Filters: `networkId`, `deviceId`, `severity` (`critical`, `high`, `medium`, `low`), `rule` (a rule's id), `q`. |
| `GET /api/crypto/endpoints` | Endpoints, paged (`page`, `pageSize` up to 200). Filters: `networkId`, `deviceId`, `address`, `port`, `tlsVersion` (`TLSv1.3`, `TLSv1.2`, `TLSv1.1`, `TLSv1`, `SSLv3`, `DTLSv1.3`, `DTLSv1.2`, `DTLSv1`, or `legacy` for SSL 3.0, TLS 1.0, 1.1, or DTLS 1.0), `transport` (`tcp` or `udp`), `ike` (`true`: IKE endpoints only), `ikeVersion` (`IKEv2` or `IKEv1`: answered in it), `ikePostQuantum` (takes ML-KEM, or `false`), `keyType` (`RSA`, `EC`, `Ed25519`, …), `expiresBefore` and `expiresAfter` (a date or time), `tls`, `ssh`, `postQuantum` (takes a post-quantum group, or `false`: a TLS endpoint that takes none), `trusted` (`false`: completed a handshake whose chain does not verify), each `true` or `false`, `starttls` (`any` STARTTLS port, `upgraded` to TLS, or `missing`: plain text only), and `q` (address, service, name, certificate subject, or SSH software). |
| `GET /api/crypto/endpoints/:id` | One endpoint, with its whole certificate chain. Each endpoint has `transport` (`tcp` or `udp`) and `ike`: on an IKE port, `{versions, natT, chosen, accepted, enumerated, incomplete, v1, postQuantum, notes}`, `chosen` being `{encr, prf, integ, ke, addke}`, `accepted` each transform it takes by those types, and `v1` `{chosen, weak}`, each `{encr, hash, auth, group}`; `null` elsewhere. |
| `GET /api/crypto/ssh` | SSH servers, paged, with their algorithms, legacy algorithms, and host keys. Filters: `networkId`, `deviceId`, `address`, `port`, `postQuantum` (offers a post-quantum key exchange, or `false`: offers none), `legacy` (offers a legacy algorithm, or `false`: none), `algorithm` (an exact name, in any list), `hostKeyType` (such as `ssh-ed25519` or `ssh-rsa`), and `q` (address, name, or software). `postQuantum=false` and `legacy=false` leave out a server whose algorithms could not be read. The endpoint list takes `ssh=true` too. |
| `GET /api/crypto/known` | What discovery knows: `{items, total}`, each `{kind, device, networkId, networkName, subject, detail, tone, advice}`, `kind` being `snmp`, `sshHostKey`, or `ipsec`, and `tone` `ok`, `warn`, `bad`, or empty. Filters: `networkId`, `deviceId`, `kind`. |
| `GET /api/crypto/tunnels` | [Cloud tunnels](#vpns-checked-from-both-ends), paged (`page`, `pageSize` up to 200): `{items, total, page, pageSize, counts}`. Each item is `{device, networkId, networkName, interface, peerAddress, peerName, state, policy, status, gateway, peerDevice, common, postQuantum, findings}`: `policy` is `{versions, encryption, integrity, groups, addke, source}` (`configured` or `default`); `status` is `matched`, `not_scanned`, or `silent`; `gateway` is the IKE endpoint at the peer address (`{endpointId, address, port, networkId, networkName, versions, complete, lastSeenAt}`) or `null`; `common` is `{version, encryption, integrity, groups}` or `null`; each finding is `{rule, severity, title, detail}`. `counts` is `{all, matched, notScanned, silent, findings}` before the `status` filter. Filters: `networkId` (the cloud network or the gateway's), `deviceId` (the cloud gateway or the polled device at the peer address), `status` (`matched`, `not_scanned`, `silent`, or `findings`: with a finding other than `vpn-no-pq`), `q`. |
| `GET /api/crypto/certificates` | Certificates, paged, soonest expiry first. Filters: `networkId`, `keyType`, `expiresBefore`, `expiresAfter`, `selfSigned`, `q`. |
| `GET /api/crypto/certificates/:id` | One certificate, and every endpoint that sends it: its network, device, and `position` in that endpoint's chain (`0` its own certificate, `1` the CA that signed it). |
| `GET /api/crypto/certificates/:id/pem` | The certificate as a PEM file. |
| `GET /api/crypto/cbom?networkIds=&specVersion=` | The [CBOM](#cbom), as `application/vnd.cyclonedx+json; version=1.7`, or CycloneDX 1.6 with `specVersion=1.6`. `networkIds` is a comma-separated list of networks of devices; none, all of them. An unknown network is `404`. |
| `GET /api/crypto/cbom/assets`, `GET /api/crypto/cbom/policies`, `GET /api/crypto/plan`, and the rest of the CBOM page | See [CBOM](cbom.md#the-api). |
| `GET /api/crypto/endpoints.csv`, `GET /api/crypto/certificates.csv`, `GET /api/crypto/findings.csv` | The [CSV exports](#csv), as `text/csv`: every row the list's filters match, without `page` or `pageSize`. |
| `GET /api/crypto/scans`, `GET /api/crypto/scans/:id` | Crypto scans, newest first, each with its `trigger` (`manual` or `schedule`), `portTier`, and `changes` (`{endpointsNew, endpointsGone, certificatesChanged}`, or `null` for a network's first), and with UDP `udpPorts`, `datagrams`, `ikeEndpoints`, and `dtlsEndpoints`; one scan with its log and `changes`, each `{kind, address, port, transport, service, detail}`, `kind` being `new`, `gone`, or `certificate`. |
| `POST /api/crypto/scans/:id/cancel` | Cancel a crypto scan that is queued or running. |

A network's crypto settings are fields of the network (`POST` and `PUT /api/networks`): `cryptoPortTier` (`default`, `extended`, `custom`, or `all`), `cryptoCustomPorts` (such as `"8000-8100, 9999"`), `cryptoScheduleEnabled`, `cryptoScheduleMinutes` (60 to 43200), `cryptoScheduleScope` (`devices` or `all`), and `cryptoUdp` (also try the UDP ports; off by default). Each one a `PUT` leaves out keeps its value, as `cryptoAllowed` does, and `"cryptoAllowed": false` turns the schedule off. A network also returns `cryptoNextRunAt` and `cryptoLastRunAt`.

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
