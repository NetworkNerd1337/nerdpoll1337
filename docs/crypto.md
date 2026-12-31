# Crypto inventory

Find the cryptography your network uses, retire what is weak, and plan the move to post-quantum key exchange.

[Back to the documentation index](README.md)

A crypto scan reads what each address offers:

- **TLS:** the versions, cipher suites, key exchange groups, and certificates.
- **SSH:** the algorithms and host keys of each server.
- **UDP, when you allow it:** what VPN gateways take in IKE, and what DTLS services offer.

NerdPoll adds what discovery already knows about SNMP and VPN crypto.

A crypto scan is not part of discovery:

- An administrator allows it for one network, and it reads only that network's addresses.
- It starts by hand or [on its own schedule](#scheduled-crypto-scans).
- It is visible on the network by design. It makes plain TCP connections, ordinary TLS handshakes, and SSH openings that name NerdPoll, at a fixed, modest rate.

Tell your security team before the first scan. [For your security team](#for-your-security-team) is written for them.

## Contents

- [What a crypto scan reads](#what-a-crypto-scan-reads)
  - [TLS](#tls)
  - [SSH](#ssh)
  - [STARTTLS](#starttls)
  - [UDP: IKE, DTLS, and QUIC](#udp-ike-dtls-and-quic)
- [Allow crypto scans of a network](#allow-crypto-scans-of-a-network)
- [Choose the ports](#choose-the-ports)
  - [The estimate](#the-estimate)
- [Run a crypto scan](#run-a-crypto-scan)
  - [The Crypto scans tab](#the-crypto-scans-tab)
  - [What a new scan replaces](#what-a-new-scan-replaces)
  - [What changed](#what-changed)
- [Scheduled crypto scans](#scheduled-crypto-scans)
- [Read the inventory](#read-the-inventory)
  - [The Overview](#the-overview)
  - [Endpoints](#endpoints)
  - [The SSH tab](#the-ssh-tab)
  - [Certificates](#certificates)
  - [From discovery](#from-discovery)
  - [Which device an address belongs to](#which-device-an-address-belongs-to)
  - [On a device's page](#on-a-devices-page)
- [VPNs checked from both ends](#vpns-checked-from-both-ends)
  - [Tunnel matches](#tunnel-matches)
  - [Tunnel findings](#tunnel-findings)
  - [Tunnels between devices](#tunnels-between-devices)
- [Findings and post-quantum readiness](#findings-and-post-quantum-readiness)
  - [Accept a finding](#accept-a-finding)
  - [Post-quantum readiness](#post-quantum-readiness)
  - [Finding rules](#finding-rules)
- [CBOM and CSV exports](#cbom-and-csv-exports)
  - [CBOM](#cbom)
  - [CSV](#csv)
- [Certificate expiry alerts and metrics](#certificate-expiry-alerts-and-metrics)
- [Limits and settings](#limits-and-settings)
  - [How long a scan takes](#how-long-a-scan-takes)
- [For your security team](#for-your-security-team)
  - [What a scan sends](#what-a-scan-sends)
  - [What a scan never sends](#what-a-scan-never-sends)
  - [What your tools will see](#what-your-tools-will-see)
- [What it cannot see yet](#what-it-cannot-see-yet)
- [Ports](#ports)
  - [Default ports](#default-ports)
  - [Extended ports](#extended-ports)
  - [UDP ports](#udp-ports)
- [The API](#the-api)
  - [Routes](#routes)
  - [Filters](#filters)
  - [Answers](#answers)
  - [A network's crypto settings](#a-networks-crypto-settings)
  - [Examples](#examples)
- [See also](#see-also)

## What a crypto scan reads

For each address, NerdPoll tries a TCP connection to each port in [Ports](#ports). What it tries on an open port depends on the port:

| Open port | What NerdPoll tries |
| --- | --- |
| 22, 830, and 2222 | [SSH](#ssh) first, then TLS when the port is not SSH. |
| Mail, file, chat, directory, database, and Remote Desktop ports | [STARTTLS](#starttls), then TLS. |
| Any other port | TLS first, then SSH when the port is not TLS. |

A port that accepts the connection but speaks neither TLS nor SSH is recorded as open, **not TLS**. That takes one handshake and usually one SSH opening.

### TLS

When a port speaks TLS, NerdPoll records:

| What | How NerdPoll finds it |
| --- | --- |
| **TLS versions** | One handshake as a modern client makes it. Then one limited to each version it did not get: TLS 1.3, 1.2, 1.1, and 1.0. |
| **Cipher suites** | Each suite the server takes. See [Cipher suites](#cipher-suites). |
| **Key exchange groups** | One handshake per group, at the newest version the server speaks. See [Key exchange groups](#key-exchange-groups). |
| **ALPN** | Whether the server picks `h2` or `http/1.1`. Not offered after STARTTLS: mail, file, chat, directory, and database protocols do not use it. |
| **What a modern client gets** | The version, suite, and group of the first handshake. |
| **The certificate chain** | Each certificate the server sends. See [The certificate chain](#the-certificate-chain). |
| **What OpenSSL cannot offer** | SSL 3.0 and the oldest suites, with a hand-built first message. See [SSL 3.0 and legacy suites](#ssl-30-and-legacy-suites). |
| **Trust** | Whether the chain verifies, and whether the certificate names the address. See [Trust](#trust). |

A typical TLS server takes 20 to 40 handshakes, two of them hand-built. After three handshakes without an answer, NerdPoll stops asking that port. Its **Details** then says `Incomplete: some handshakes got no answer`.

#### Cipher suites

- **TLS 1.3:** one handshake per suite.
- **TLS 1.2 and earlier:** NerdPoll offers every suite and notes the one the server picks. It offers the rest again until the server refuses. That lists exactly the suites the server takes.

#### Key exchange groups

| Kind | Groups |
| --- | --- |
| Post-quantum (ML-KEM, FIPS 203) | `X25519MLKEM768`, `SecP256r1MLKEM768`, `SecP384r1MLKEM1024`, `MLKEM512`, `MLKEM768`, `MLKEM1024` |
| Elliptic curves | X25519, X448, P-256, P-384, P-521 |
| Finite field | `ffdhe2048` to `ffdhe8192` |

A group whose name has `MLKEM` in it is post-quantum. NerdPoll asks about the post-quantum and finite-field groups only on a server that speaks TLS 1.3.

#### The certificate chain

For each certificate, NerdPoll records:

- the subject, names (SANs), issuer, and serial number
- the validity
- the key type and size (RSA bits, or the EC curve)
- the signature algorithm and the SHA-256 fingerprint
- whether it is self-signed or a CA

A certificate is stored once, by its fingerprint, however many ports send it.

#### Trust

- **The chain:** whether it verifies to a CA in the [Mozilla CA store that Node.js ships](https://nodejs.org/api/tls.html#tlsrootcertificates). If not, NerdPoll keeps OpenSSL's reason, such as `DEPTH_ZERO_SELF_SIGNED_CERT` or `CERT_HAS_EXPIRED`.
- **The name:** whether the certificate names the address, or the device's name when NerdPoll knows one.

When NerdPoll knows the device at an address, it sends the device's full DNS name as SNI. A server with several certificates then shows the one for that name. For a host name in the network's targets, it sends that name.

#### SSL 3.0 and legacy suites

The OpenSSL in Node.js leaves out SSL 3.0, and RC4, 3DES, single DES, export, and NULL suites. NerdPoll builds the ClientHello for these itself. It is the first message any client of that time sent, and it lists only the suites it asks about.

1. NerdPoll sends one ClientHello for SSL 3.0, and one for versions up to TLS 1.2.
2. It repeats each without the suite the server picked, until the server refuses.
3. It reads the server's first answer, a ServerHello or an alert, and closes the connection. No key exchange starts.
4. When no ordinary handshake gave a certificate, one of these connections also waits for the certificates the server sends after its ServerHello, in clear text.

A server that takes only these refuses every ordinary handshake. NerdPoll finds it too, and shows it as **Legacy only**, with what it takes and its certificate. The chain is checked as any other.

![A legacy-only endpoint's details in the dark theme: 192.0.2.250:992, Telnet over TLS, trust Legacy only in red; TLS 1.3, 1.2, and 1.1 refused, TLS 1.0 and SSL 3.0 accepted in red; a note that a modern client is refused and NerdPoll found these with ClientHellos it builds itself; and four suites, 3DES and RC4, in TLS 1.0 and SSL 3.0.](images/crypto-legacy-dark.png)

### SSH

NerdPoll reads SSH first on ports 22 and 830 (NETCONF over SSH), and on 2222 when the scan's ports include it. On any other port that is not TLS, it checks for SSH too, so SSH on 8022 is found as well.

An SSH server speaks first, so one connection shows what it offers:

| What | How NerdPoll finds it |
| --- | --- |
| **Identification line** | The line the server sends first, such as `SSH-2.0-OpenSSH_9.6`. The software is the part after the version. A server that speaks only SSH protocol 1 is recorded and skipped. |
| **Algorithms** | The server's `SSH_MSG_KEXINIT` (RFC 4253, section 7.1). It lists the key exchange, host key, cipher, MAC, and compression algorithms the server takes, in its order of preference. |
| **Post-quantum key exchange** | A key exchange with `mlkem` or `sntrup` in its name. See [Post-quantum key exchange in SSH](#post-quantum-key-exchange-in-ssh). |
| **Legacy algorithms** | Offered algorithms past their time. See [Legacy SSH algorithms](#legacy-ssh-algorithms). |
| **Host keys** | One more connection per host key type. See [Host keys](#host-keys). |
| **Pinned key** | Discovery pins a device's host key when it signs in over SSH. NerdPoll shows whether the scan saw that same key at the device's address. |

To read the algorithms, NerdPoll sends its own line, `SSH-2.0-NerdPoll_crypto`, reads the KEXINIT, and closes the connection. There is no key exchange and no login.

An SSH server takes one connection, plus one per host key type, usually three or four.

#### Post-quantum key exchange in SSH

| Name has | What it is | Example |
| --- | --- | --- |
| `mlkem` | ML-KEM, FIPS 203 | `mlkem768x25519-sha256`, in OpenSSH 9.9 and later |
| `sntrup` | Streamlined NTRU Prime | `sntrup761x25519-sha512`, in OpenSSH 9.0 and later |

#### Legacy SSH algorithms

A server that offers one of these gives it to a client that asks for it:

- **Key exchange:** SHA-1 (`diffie-hellman-group14-sha1`, `diffie-hellman-group1-sha1`, `diffie-hellman-group-exchange-sha1`).
- **Host keys:** `ssh-rsa` (SHA-1 signatures) and `ssh-dss`.
- **Ciphers:** CBC, 3DES, RC4, Blowfish, and CAST.
- **MACs:** MD5, SHA-1, RIPEMD, and 64-bit UMAC.

#### Host keys

NerdPoll makes one connection for each host key type the server offers that its SSH client can use: Ed25519, ECDSA P-256, P-384, and P-521, RSA, and DSA. Each runs a key exchange up to the server's signed reply, which carries its host key. NerdPoll then hangs up, before it would log in.

Some servers take only post-quantum key exchanges that NerdPoll's SSH client does not have: `sntrup761x25519-sha512`, `mlkem768nistp256-sha256`, or `mlkem1024nistp384-sha384`. There NerdPoll opens the key exchange itself. It sends the client's public keys, reads the host key from the server's reply, and hangs up. This takes one more connection for the first key type.

NerdPoll records the host key a server presents. It does not check the signature that proves the server holds the private half, so an inventory entry is not proof of who answered.

For each key it records the type, the size (RSA and DSA bits, or the curve), and the SHA-256 fingerprint, written as OpenSSH writes it (`SHA256:…`). RSA is read once, with the best signature the server offers.

#### What it cannot read from an SSH server

- **A broken KEXINIT**, such as a list that runs past its message or a packet length out of range. The server is recorded as SSH with what went wrong, and the scan moves on.
- **A host key behind a key exchange NerdPoll does not have.** It is listed with the reason. The algorithms are read all the same.
- **Host key certificates.** They are listed among the algorithms but not read.

Two markers sit in the key exchange list but are not key exchanges. NerdPoll keeps them as sent and does not count or show them:

- `kex-strict-s-v00@openssh.com`: strict key exchange, the fix for the Terrapin attack (CVE-2023-48795).
- `ext-info-s`: extension negotiation (RFC 8308).

### STARTTLS

Some services start in plain text and switch to TLS when the client asks: mail, file transfer, chat, directories, and databases. Remote Desktop asks for TLS in its first message, so NerdPoll treats it the same way.

On their ports, NerdPoll speaks the protocol just far enough to ask, then reads TLS as on any other port. Each handshake in the [TLS](#tls) list follows the same few messages. NerdPoll sends only what the upgrade needs: never a sender (`MAIL FROM`), a login, a user name, a password, or a query.

| Protocol | Ports | What NerdPoll sends, in order |
| --- | --- | --- |
| **SMTP** | 25, 587 | `EHLO nerdpoll-crypto.invalid`, `STARTTLS`; `QUIT` when there is no upgrade (RFC 3207) |
| **IMAP** | 143 | `a1 CAPABILITY`, `a2 STARTTLS`; `a2 LOGOUT` when there is no upgrade (RFC 3501) |
| **POP3** | 110 | `CAPA`, `STLS`; `QUIT` when there is no upgrade (RFC 2595) |
| **FTP** | 21 | `FEAT`, `AUTH TLS`; `QUIT` when there is no upgrade (RFC 4217) |
| **XMPP** | 5222 | `<stream:stream to='…'>` (the device's name, else its address), `<starttls/>`; `</stream:stream>` when there is no upgrade (RFC 6120) |
| **LDAP** | 389 | One `StartTLS extended request` (OID `1.3.6.1.4.1.1466.20037`, RFC 4511) |
| **PostgreSQL** | 5432 | One `SSLRequest` (8 bytes). The server answers `S` or `N`. |
| **RDP** | 3389 | One `X.224 Connection Request asking for TLS or CredSSP` (19 bytes; MS-RDPBCGR 2.2.1.1). It has no cookie or routing token, so no user name. |
| **MySQL** | 3306 | `SSLRequest`: 36 bytes, which name no user, once the greeting offers TLS |
| **SQL Server** | 1433 | `PRELOGIN asking for encryption`: 47 bytes; then the TLS handshake in PRELOGIN packets |

`nerdpoll-crypto.invalid` is a reserved name (RFC 2606) that says what is asking. CredSSP's authentication runs inside TLS, after the handshake NerdPoll reads, so NerdPoll never reaches it.

#### MySQL in few connections

MySQL and MariaDB block an address after 100 connections in a row that end before a login (`max_connect_errors`). A TLS handshake alone is one. So NerdPoll asks a MySQL port only for what a modern client gets and which versions it takes: about 7 connections a scan.

- Its suites and groups are the ones it chose, not all it takes. The endpoint's details say so.
- A login from the NerdPoll host sets MySQL's count back to zero. NerdPoll never logs in, so many scans of one server can still add up: after about 14, MySQL answers `Host … is blocked`, and NerdPoll shows **STARTTLS refused**. Run `FLUSH HOSTS` (from MySQL 8.4 on, `TRUNCATE TABLE performance_schema.host_cache`) there, or raise `max_connect_errors` on a server that you scan often.

#### What a STARTTLS port shows

| Result | What it means |
| --- | --- |
| **Upgraded** | The service took STARTTLS. Its TLS versions, suites, groups, and certificate are listed as for any TLS port, marked **STARTTLS**. |
| **No STARTTLS** | The service does not offer it. Everything on that port, passwords and mail included, travels in plain text. |
| **STARTTLS refused** | The service offers STARTTLS and said no, with its reason (`454 TLS not available`, `-ERR …`). Also plain text only. |
| **TLS · RDP** | Remote Desktop with TLS. |
| **No TLS · RDP** | Remote Desktop without TLS, in red, with the server's reason (`SSL_NOT_ALLOWED_BY_SERVER`, `SSL_CERT_NOT_ON_SERVER`). |

- NerdPoll records **No STARTTLS** when the capability list does not name it, LDAP answers `protocolError`, PostgreSQL answers `N`, MySQL's greeting does not offer TLS, or SQL Server answers that encryption is not available.
- A Remote Desktop server without TLS uses Standard RDP Security. That encrypts with RC4 and does not prove the server is who it says.

![The Endpoints tab filtered to Any STARTTLS port: FTP, SMTP, IMAP, and LDAP each marked with a green STARTTLS pill, LDAP's TLS 1.1 and 1.0 in red, and Remote Desktop marked TLS · RDP with a self-signed RSA 2048 certificate; most take TLS 1.3 with the post-quantum group X25519MLKEM768.](images/crypto-starttls.png)

![A POP3 port's details in the dark theme: Plain text · POP3 in red, and what NerdPoll sent, in order: CAPA, STLS, and QUIT, then, in red, that it offers STARTTLS but refused it, so everything on the port travels in plain text, and that no sender, login, user name, password, or query is ever sent.](images/crypto-starttls-dark.png)

When what answers is not that protocol (an HTTPS server on 25, say), NerdPoll reads the port as it reads any other: TLS, then SSH.

A PostgreSQL server that sends anything after its `S`, before TLS starts, is recorded as refusing. Those bytes could not be trusted (CVE-2021-23222).

### UDP: IKE, DTLS, and QUIC

VPN gateways negotiate IPsec in IKE. Some VPNs, Remote Desktop gateways, and IoT devices speak DTLS, which is TLS over UDP. Web servers, DNS servers, and Windows file servers may also speak QUIC, which carries TLS 1.3. None of the three listens on TCP.

A crypto scan reads them only when the network asks for it, and that is off by default. Under **Crypto inventory** on the network's form, tick **Also probe UDP (IKEv2 on 500 and 4500, DTLS on 4433, 3391, and 5684, QUIC on 443 and 853)**. NerdPoll then tries the [UDP ports](#udp-ports) on each address after its TCP ports.

![The Crypto inventory part of a network's form in the light theme: Ports to scan on Default, then Also probe UDP (IKEv2 on 500 and 4500, DTLS on 4433, 3391, and 5684, QUIC on 443 and 853) ticked in teal, with its warning that gateways log each probe as a failed negotiation; the estimate below counts 4 addresses, 61 TCP ports each, 244 connections at least, 620 UDP datagrams at most, 7 ports each (in teal), and about 2 s at 500 a second.](images/crypto-udp.png)

#### IKE on UDP 500

NerdPoll reads a gateway in three steps (RFC 7296):

1. **One broad IKE_SA_INIT**, the first message of IKEv2. The gateway answers with the proposal it chose, or `NO_PROPOSAL_CHOSEN`.
2. **One IKE_SA_INIT per other transform**, about 28 more messages. Each offers that one alone, in a proposal the gateway takes otherwise. NerdPoll lists each one the gateway accepts.
3. **One IKEv1 Main Mode first message**, strongest transforms first, to see whether the gateway still takes IKEv1. If it does, one more with only the broken ones, weakest first, shows the worst it takes.

The broad message offers:

- every encryption, PRF, integrity, and key exchange transform NerdPoll knows, AEAD and CBC
- ML-KEM-768, -512, and -1024 as additional key exchanges (RFC 9370)

NerdPoll answers a `COOKIE` request and an `INVALID_KE_PAYLOAD` (the gateway wants another group) once each, as any initiator does, with real public keys. Every message carries the Vendor ID `NerdPoll_crypto`.

NerdPoll never sends IKE_AUTH, the message that proves who a peer is. It holds no pre-shared key or certificate for your VPN. It never goes past the gateway's first answer, so no IKE SA is completed and no tunnel is made.

For each IKE endpoint it records:

| What | How NerdPoll finds it |
| --- | --- |
| **Versions** | IKEv2, IKEv1, or both, as they answered. |
| **What it chose** | The proposal from the first IKE_SA_INIT, such as `AES-GCM-16-256, HMAC-SHA2-512, Curve25519 (31), ML-KEM-768 (36)`. That is the encryption, PRF, integrity, key exchange, and additional key exchange. |
| **Each transform it takes** | By type: encryption (with key length), PRF, integrity, key exchange groups by IANA name and number, such as `MODP-2048 (14)`, and additional key exchanges. |
| **Post-quantum** | Whether it takes ML-KEM (FIPS 203) as an additional key exchange (RFC 9370) or its main one. |
| **IKEv1** | The transform it chose in Main Mode (encryption, hash, group, authentication method), and the weakest it still takes. |

![The VPN (IKE) tab in the light theme: four IKE endpoints. 192.0.2.11:500/udp answers IKEv2 and IKEv1 (IKEv1 in red), chose AES-CBC-256, HMAC-SHA2-256, HMAC-SHA2-256-128, and MODP-2048 (14), and in IKEv1 still takes 3DES, SHA1, MODP-1024 (2) in red; 192.0.2.21:500/udp answers IKEv1 only, its weakest DES, MD5, MODP-768 (1), pre-shared key in red; 192.0.2.254 on 500 and 4500 answers IKEv2 alone and chose AES-GCM-16-256, HMAC-SHA2-512, Curve25519 (31), and ML-KEM-768 (36), marked PQ.](images/crypto-ike.png)

An IKE endpoint's **Details** shows which versions answered, what it chose, and each transform it takes by type, the weak ones in red:

![An IKE endpoint's details in the dark theme: IKEv2 Answered, IKEv1 No answer, a note that NerdPoll never sends IKE_AUTH, what it chose with ML-KEM-768 (36) marked PQ, and each transform it takes: encryption AES-GCM-16-256 and -128, three PRFs, integrity None: AEAD ciphers only, and key exchange groups.](images/crypto-ike-detail-dark.png)

#### IKE on UDP 4500

NerdPoll sends the same broad IKE_SA_INIT after the four zero bytes of the non-ESP marker (RFC 3948). Gateways that use NAT traversal answer there with the choices they make on 500. So NerdPoll does not ask about each transform on 4500, and sends no IKEv1 there.

#### DTLS on UDP 4433, 3391, and 5684

Node.js has no DTLS, so NerdPoll builds the ClientHello itself (RFC 6347, RFC 9147). It asks about:

- **DTLS 1.2:** every suite, then each suite left by elimination, as for TLS.
- **DTLS 1.0:** whether the server still takes it.
- **DTLS 1.3:** each of its suites.

NerdPoll answers a HelloVerifyRequest's cookie, as every DTLS client must. It puts a certificate sent in several datagrams back together. It reads the ServerHello, the certificate chain, and the key exchange group, then stops: no key exchange is finished.

A DTLS endpoint is listed with the TLS ones. Its versions read `DTLS 1.3`, `DTLS 1.2`, and `DTLS 1.0`, and its chain is checked against the same CAs.

#### QUIC on UDP 443 and 853

HTTP/3 and SMB over QUIC use UDP 443, and DNS over QUIC uses 853. A service can offer other suites and groups there than on TCP, so reading TCP 443 does not answer for it. Node.js has no QUIC client, so NerdPoll builds the first packets itself (RFC 9000, RFC 9001, and RFC 9369).

| What | How NerdPoll finds it |
| --- | --- |
| **QUIC versions** | It asks with a version number that no server has, and the server lists its own. A server that does not answer that is tried in QUIC 1. |
| **Certificate chain** | One connection as a client makes it. TLS 1.3 encrypts the certificate, so NerdPoll agrees on the handshake keys, reads it, and closes the connection. |
| **Key exchange groups** | One question per group, ML-KEM included, by leaving out the ones the server already chose. |
| **Cipher suites** | One question per TLS 1.3 suite, the same way. |
| **Protocol** | Which of `h3`, `doq`, and `smb` the server picks (ALPN). |

NerdPoll closes each connection before the handshake is finished, so no request can be sent. It answers a server that first checks the address (Retry), as every client must.

A QUIC endpoint is listed with the TLS ones, with the pill `UDP · QUIC`. Its **Details** names the versions of QUIC. A server that lists only versions NerdPoll does not speak, such as an old draft, is recorded as QUIC, with its versions and no certificate.

#### When a UDP port does not answer

UDP gives no sign of a closed port unless the host sends an ICMP port unreachable. Many hosts and firewalls drop UDP they do not want. So a UDP port that does not answer is never recorded as closed:

- **No answer:** NerdPoll sends two first messages, then logs `No answer: open or filtered, UDP cannot tell` and moves on.
- **ICMP port unreachable:** the port is logged as closed.
- **An answer:** only then is the port an endpoint.

Some VPN gateways answer only peers they are set up for. Silence on 500 does not prove there is no VPN.

## Allow crypto scans of a network

Crypto scans are off for every network until an administrator turns them on:

1. On **Networks**, edit the network.
2. Under **Crypto inventory**, tick **Allow crypto scans of this network's addresses**.
3. Confirm what NerdPoll asks: you are authorized to scan the network's addresses for cryptography, and the people who run them know it may set off intrusion detection. **Allow crypto scans** ticks the box; **Cancel** leaves it off.
4. Choose **Save network**.

NerdPoll then:

- records who confirmed it and when (**Edit** says `Allowed by <name>`)
- marks the network `Crypto scans allowed` on **Networks**
- writes `network.crypto_authorize` to the audit log

To revoke it, untick the box. NerdPoll warns that saving revokes it. Once you save, it writes `network.crypto_revoke` and cancels a crypto scan of the network that is running. What earlier scans found is kept.

A cloud network has no addresses NerdPoll scans, so it cannot allow crypto scans.

## Choose the ports

Once crypto scans are allowed, **Ports to scan** under **Crypto inventory** chooses the TCP ports a crypto scan tries on each address. **Save network** keeps the choice. Each crypto scan of the network, by hand or on its schedule, uses it.

| Choice | Ports on each address | When to choose it |
| --- | --- | --- |
| **Default** | The 61 [default ports](#default-ports) | For a first scan. This is where TLS and SSH usually listen: web, mail, directory, remote access, and management. |
| **Extended** | The default ports and the 51 [extended ports](#extended-ports), 112 in all | For less common TLS ports: alternate HTTPS, appliance consoles, message queues, databases, secret stores, and cluster APIs. |
| **Custom** | The default ports, and the ports and ranges you list | For a service you know of on a port of its own. |
| **All ports** | Every TCP port, 1 to 65,535 | Only when you must find every TLS service, and only after the network's owners agree. It is slow, and intrusion detection will see a port scan. |

For **Custom**, separate the ports and ranges with commas, spaces, or new lines: `8000-8100, 9999`.

- A port is from 1 to 65535.
- A range runs from the lower port to the higher.
- The list takes up to 4,096 ports in all.
- A port in the default list is tried once.

The tier changes which ports a scan tries, nothing else. Each open port is read as in [What a crypto scan reads](#what-a-crypto-scan-reads), and at the same fixed rate. A port no list names is listed as `TCP <port>`.

A crypto scan of every port of one address that answers nothing takes 65,535 connections, about 55 minutes at 20 a second.

### The estimate

Under the choice, NerdPoll counts what a crypto scan of every target address would send. It counts from the form as it is, before you save it:

- the addresses: the targets less the exclusions, each name once
- the ports each
- the connections the scan starts with
- how long they take at the rate in [Limits and settings](#limits-and-settings)

For a /24 on **All ports** at 100 a second, that is 254 addresses, 65,535 ports each, 16,645,890 connections, about 46.2 h.

With **Also probe UDP** ticked, it adds the UDP ports and their datagrams, counted in the time at the same rate:

- It counts 155 datagrams for each address. That is about the most an address takes when it answers on every UDP port. A gateway that asks for a cookie each time takes more.
- An address that answers nothing takes 22.

**All ports**, or a custom list of 1,000 ports or more, adds a warning with the count and the time, and asks you to tell your security team first. The [Crypto scan](#run-a-crypto-scan) dialog shows the same warning before such a scan starts.

Scanning the discovered devices only sends less: their count, not the targets', times the ports.

![The Crypto inventory part of a network's form: Ports to scan with Default, Extended, Custom, and All ports, All ports chosen; for targets of 198.51.100.0/24, 254 addresses, 65,535 TCP ports each, 16,645,890 connections at least, about 9.3 h at 500 a second, and a warning to tell the security team first; below, Run crypto scans on a schedule, every day, of every target address.](images/crypto-ports.png)

## Run a crypto scan

On **Networks**, an administrator sees **Crypto scan** on each network that allows crypto scans. Choose what to scan:

- **Discovered devices**: the management address of each device the network's scans polled over SNMP, SSH, or gNMI. Its full DNS name is sent as the TLS server name (SNI).
- **Every target address**: the network's targets, less its exclusions, and its devices. Names are resolved when the scan runs. At most 65,536 addresses, as many as one network's targets.

The dialog counts the addresses, the ports each, the connections the scan starts with, and how long that takes at the rate in [Limits and settings](#limits-and-settings). It names the network's [port choice](#choose-the-ports). The estimate on the network's form gives the same for every target address.

**Start crypto scan** queues the scan and opens its log on **Crypto inventory**. One crypto scan runs at a time, apart from discovery scans; others wait in order.

In a [cluster](distributed.md), the nodes that poll the network run the scan. The dialog names them, and the log says which read each port.

![The Crypto scan dialog for HQ devices: Discovered devices chosen, 7 addresses, 61 TCP ports each, 427 connections at least, about 1 s at 500 a second, Ports: Default as the network's settings choose, and a note that only TCP connects, TLS handshakes (after STARTTLS where a service needs it), and SSH openings that name NerdPoll and end before login are sent.](images/crypto-scan.png)

### The Crypto scans tab

The **Crypto scans** tab of **Crypto inventory** lists every crypto scan:

- its ports
- its progress, with the time left while it runs, from its rate so far
- [what changed](#what-changed)
- who started it: **Scheduled** for one that started on its schedule

**Log** shows what a scan found, one line per open port, and what changed. The log pages, searches, keeps its problems only, and downloads whole: see [Scan logs](features.md#scan-logs).

An administrator can **Cancel scan** one that is queued or running. A cancelled scan keeps what it found.

**When NerdPoll stops during a scan**, the scan saves how far through its addresses it has gone:

- When NerdPoll starts again, the scan resumes from there with what it had counted, marked **Resumed**.
- If the addresses or ports to scan changed in between, it starts again from the first address.
- A queued scan stays queued.

See [When NerdPoll restarts during a scan](discovery.md#when-nerdpoll-restarts-during-a-scan).

### What a new scan replaces

A new scan of an address replaces what the last one found there, on the ports it tried:

- A port that answered before and does not now is removed from the inventory. So is a certificate no endpoint sends any more.
- A port the scan did not try is kept as the last scan that tried it found it. A custom scan of `8000-8100` does not forget what an extended scan found on 15671.

When a crypto scan completes, it also removes what was found at an address that has left the network. That is an address that is no longer a device of it nor in its targets, or that is now excluded. Two kinds of address stay:

- one in the targets that a scan of the discovered devices did not read
- the address of a name DNS does not find

Deleting a network deletes its crypto inventory.

### What changed

Each crypto scan after a network's first compares what it finds with the inventory before it, on the ports it tries. It lists:

| Change | When | What it says |
| --- | --- | --- |
| **New** | An endpoint the inventory did not have | Whether it speaks TLS or SSH, or is open; for TLS, the certificate's name and expiry. |
| **Gone** | An endpoint that answered before and does not now | What it was: TLS, SSH, or open. |
| **Certificate changed** | An endpoint that now sends another certificate | The old certificate's name and expiry, and the new one's. |

- The **Crypto scans** tab has the counts: `2 new`, `1 gone`, `1 certificate`, or `No change`. A network's first scan says `First scan`.
- The scan's log ends with them: `Since the last crypto scan: 1 new endpoint, 1 endpoint gone, 1 certificate changed.`
- **Log** lists each change, up to 500 a scan, and the [device that holds the address](#which-device-an-address-belongs-to). Select the device to open its page. A cancelled scan lists what it compared before it stopped.
- Each change listed is also on [Changes](features.md#changes) and in the device's **History**, after the scan ends.

![A scheduled crypto scan's log in the dark theme: custom ports, 162 each, started on its schedule; What changed since the scan before lists Certificate changed on 198.51.100.40:15671, with the old expiry and the new, and Gone on 198.51.100.40:443, which was TLS; the log ends with the counts.](images/crypto-changes-dark.png)

## Scheduled crypto scans

A network that allows crypto scans can run them on a schedule of their own, apart from discovery:

1. Under **Crypto inventory**, tick **Run crypto scans on a schedule**.
2. Choose **Crypto scan frequency**: every 6 or 12 hours, every day, every week, or every 30 days.
3. Choose **Crypto scan addresses**: **Discovered devices**, the default, or **Every target address**.
4. Choose **Save network**.

The schedule uses the network's [port choice](#choose-the-ports). **Networks** shows the schedule and the next run under the discovery schedule.

- **Off by default:** an administrator turns it on, and it needs crypto scans allowed. Revoking the authorization turns the schedule off. Allowing it again leaves the schedule off until you turn it on.
- **Never with discovery:** a scheduled crypto scan waits while a discovery scan of the network is queued or running. A scheduled discovery scan waits for a crypto scan the same way. Neither is lost: each starts within half a minute of the other's end.
- **Never two at once:** when another crypto scan of the network is queued or running at the time, that run is skipped. The next is one interval later.
- **Timing:** it runs within half a minute of its time, while NerdPoll runs. A run missed while NerdPoll was stopped starts once, when it starts again.
- **Where to see it:** each run is on the **Crypto scans** tab with its start, its end, and [what changed](#what-changed). The audit log has it as `crypto.scan_start`, with `scheduled` in its detail and no user.
- **When it cannot start**, such as **Discovered devices** before discovery has found any, it is listed as failed with the reason.

A scheduled crypto scan is as visible as one started by hand. Tell your security team its times, so they expect it.

## Read the inventory

**Crypto inventory** is in the menu under **Cryptography**. Every user can read it. The page has an **Overview**, then these tabs: **Findings**, the first, **Endpoints**, **SSH**, **VPN (IKE)**, **Certificates**, **From discovery**, and **Crypto scans**.

The page's address keeps its tab and filters, so a filtered view can be bookmarked or shared.

### The Overview

The **Overview** counts, for one network or all, [findings](#findings-and-post-quantum-readiness) by severity, then these groups. Each card opens the endpoints, SSH servers, or certificates it counts.

| Group | What it counts |
| --- | --- |
| **TLS** | TLS endpoints: all, with a post-quantum group (and their share), with TLS 1.3, still taking SSL 3.0, TLS 1.0, or 1.1, and with a chain that does not verify. Certificates: expired, expiring within the warning window, and self-signed. |
| **SSH** | SSH endpoints, those that offer a post-quantum key exchange (with their share), those that offer a legacy algorithm, and distinct host keys. |
| **STARTTLS** | The ports where a service starts in plain text and can switch to TLS, and those that did (with their share). Those left in **plain text only** (no STARTTLS, or it refused) are in red. |
| **VPN, DTLS, and QUIC** | IKE endpoints, post-quantum IKE, those that still take IKEv1, DTLS endpoints, and QUIC endpoints. Shown once a network allows UDP or a scan found one of them. |

The warning window is 30 days unless you [change it](#limits-and-settings). Below the groups is [**Post-quantum readiness**](#post-quantum-readiness).

**Before the first scan.** A network that has not had a crypto scan shows **Start your crypto inventory** in place of the cards. It has three steps:

1. Allow crypto scans. It is marked done, with the networks that allow them and which also allow UDP.
2. Tell your security team.
3. Run one.

With **All networks**, it counts every network of devices.

**With All networks chosen**, each row of **Endpoints**, **SSH**, and **VPN (IKE)** names the network whose crypto scan found it, under its service and device. Two networks that scan the same address each have their own row, and they can differ.

A scan of discovered devices sends each device's name as the TLS server name. A scan of bare addresses does not. So the same certificate can verify in one and show `Name differs` in the other.

![Crypto inventory's overview after a completed crypto scan of HQ devices: four findings tiles over a bar split by severity (2 critical, tinted red; 19 high; 7 medium; 2 low), then the TLS cards: 14 TLS endpoints of 20 open ports, 8 with post-quantum key exchange at 57%, 8 taking TLS 1.3, 4 taking SSL 3.0, TLS 1.0, or 1.1 in red, 1 expired certificate of 8, 1 expiring within 30 days, 5 self-signed, and 4 not verifying.](images/crypto.png)

### Endpoints

The tab has one row per open port:

- the address and its device, the port and its service
- the TLS versions: TLS 1.3 in green, and 1.0, 1.1, and SSL 3.0 in red
- what a modern client gets
- the certificate's name, key, and expiry, and whether it verifies

An SSH port shows its software, whether its key exchange is post-quantum, how many legacy algorithms it offers, and its host keys instead.

| Trust | What it means |
| --- | --- |
| `Verifies` | The chain and the name are good. |
| `Name differs`, `Self-signed`, `Unknown CA`, `Expired`, `Not yet valid`, `Not trusted` | Why it does not. OpenSSL's reason shows on hover. |
| `Legacy only` | Only SSL 3.0 or an old suite gets an answer. |
| `Handshake refused` | No handshake completes. |

A STARTTLS port has a pill by its address:

- green `STARTTLS · SMTP` when it switched to TLS
- red `Plain text · POP3` when it did not, and why (`Its EHLO reply lists no STARTTLS`) where the suite would be

**Filters:**

- network, key type, expiry, and text
- TLS version, or **Takes SSL 3.0, TLS 1.0 or 1.1, or DTLS 1.0**
- protocol: TLS, any STARTTLS port, TLS after STARTTLS, plain text with no STARTTLS, SSH, any UDP port, IKE (VPN, UDP), DTLS (UDP), or neither

**Details** opens:

- every version accepted or refused, and every suite by version
- every key exchange group: post-quantum ones marked **PQ**, the one a modern client gets outlined
- ALPN
- the whole chain, each certificate with **Download PEM**
- on a STARTTLS port, exactly what NerdPoll sent before TLS, in order, and what came of it (no `QUIT` after an upgrade, no `STARTTLS` where none was offered)

![An endpoint's details in the dark theme: only TLS 1.3 accepted, the groups SecP256r1MLKEM768 and X25519MLKEM768 marked PQ, and its three TLS 1.3 suites.](images/crypto-endpoint-dark.png)

### The SSH tab

The tab has one row per SSH server:

- the address, its device, and its software
- **Post-quantum** or **Classical only** key exchange
- how many legacy algorithms it offers, with the names on hover
- each host key with its type and size (DSA and RSA under 2048 bits in red), the start of its fingerprint, and **Pinned** on the key discovery pinned

Filter by key exchange, legacy algorithms or not, host key type, and text (address, name, or software).

**Details** opens:

- the identification line
- every key exchange (post-quantum ones marked **PQ**), host key algorithm, cipher, and MAC, the legacy ones in red and listed together
- each host key with its whole fingerprint, and why any key could not be read
- whether the server still presents the key discovery pinned

![The SSH tab: four servers. OpenSSH_9.6 with ECDSA P-384 and Ed25519 keys; Cisco-1.25 offering seven legacy algorithms and a 1024-bit RSA key in red; dropbear, whose KEXINIT is malformed; and OpenSSH_10.0 with post-quantum key exchange only and an Ed25519 key.](images/crypto-ssh.png)

### Certificates

The tab has one row per certificate, soonest expiry first. Each shows the names, issuer, key (RSA under 2048 bits in red), signature algorithm (SHA-1 and MD5 in red), expiry, and how many endpoints send it. Filter by key type, expiry, self-signed or not, and text (names, issuer, or fingerprint).

**Details** opens:

- **Everything the certificate says:** subject, names, issuer, key, signature, validity, serial, SHA-256 fingerprint, and whether it is a CA or self-signed. NerdPoll adds when it was first and last seen.
- **Sent by**: every endpoint that sends it, with its device and network. Each says `Its own certificate`, `In its chain: the CA that signed it`, or how many steps up the chain it is.

An endpoint's **Details** there opens that endpoint; closing it comes back to the certificate.

**Download** saves the certificate as a PEM file. A certificate is public, so NerdPoll stores it. It never holds a private key.

### From discovery

Before any crypto scan, NerdPoll already knows some of your crypto. **From discovery** lists it from what discovery stored, with no packet sent and no secret shown:

| What | What it lists |
| --- | --- |
| **SNMP** | The version each device answered. For SNMPv3, also the security level and the authentication and privacy protocols of its credential. |
| **SSH host key** | The key discovery pinned when it signed in over SSH. |
| **IPsec tunnel** | The IKE version the cloud provider reports for a VPN tunnel (Google Cloud VPN), and what each [tunnel a router or firewall lists](#tunnels-between-devices) runs with. |

Each has a rating:

| Rating | SNMP | SSH host key | IPsec tunnel |
| --- | --- | --- | --- |
| **Unprotected** | SNMP v1 and v2c, which send the community in clear text. SNMPv3 `noAuthNoPriv`. | | |
| **Weak** | SNMPv3 `authNoPriv` (no encryption), or MD5, SHA-1, or DES. | The last crypto scan saw other keys at the address. | IKEv1, or a weak cipher, hash, or group in use |
| **Current** | SNMPv3 `authPriv` with SHA-2 (SHA-224 or stronger) and AES. | | IKEv2 |
| **Noted** | | A crypto scan saw the same key, or has read none yet. | |

Filter by kind. The list is paged, like the other tabs. For an administrator, an SNMP row names the credential the device answered to, and opens it on [Credentials](features.md#credentials). The community string, passphrases, and keys stay encrypted where they are; this lists only how they protect.

### Which device an address belongs to

NerdPoll names the device behind each address a crypto scan read, in the network the scan was of:

1. The device with that management address.
2. Otherwise, the device with that address on one of its interfaces. The port is named too: `rtr30.example.com · Loopback0`.

NerdPoll never guesses:

- When several devices hold the address, such as a shared gateway or an anycast address, it chooses none. It says `held by 2 devices` and names them. No device's findings, card, or mark on the Map count that endpoint.
- The same address in another network is another address.
- Loopback, link-local, and unspecified addresses name no device.

The endpoints, certificates, findings, migration plan, CBOM, exports, metrics, webhooks, and MCP tools all go by this, and so does the [Map](features.md#crypto-on-the-map). It uses the interfaces stored now, so a later discovery scan can name a device without a new crypto scan.

A device's pinned SSH host key is still compared only at its management address, where discovery read it.

### On a device's page

A device's page has a **Cryptography** card once a crypto scan has found an open port at one of its addresses, or discovery knows something of its crypto.

- **From discovery** shows the device's SNMP protection, pinned SSH host key, and VPN tunnels, each rated.
- **From crypto scans** lists each open port with its TLS versions or SSH software, what a modern client gets, and its certificate or host keys, each with **Details**. A port at an address other than the management address shows that address and its interface.
- **Open in Crypto inventory** shows the same there.

## VPNs checked from both ends

A site-to-site VPN has two ends. A [cloud scan](cloud.md) reads the cloud gateway. A crypto scan with **Also probe UDP** reads the router or firewall at its peer address. Each end alone can look fine.

**Cloud tunnels**, a view on the **VPN (IKE)** tab, puts the two side by side. You see whether they can agree, what they would agree on, and whether one end takes something weaker than the other asks for. The tab's other views are **Gateways**, the IKE endpoints, and **Device tunnels**: see [Tunnels between devices](#tunnels-between-devices).

NerdPoll reads the two ends like this:

- **The cloud side:** the provider says which IKE versions, ciphers, integrity and PRF algorithms, and Diffie-Hellman groups each IPsec tunnel allows. NerdPoll reads AWS Site-to-Site VPN, Azure VPN Gateway connections, and Google Cloud VPN. The pre-shared key is never read.
- **Defaults:** where the tunnel sets none, the provider's documented defaults stand in, marked as such ([the defaults](cloud.md#ike-settings-of-vpn-tunnels)).
- **The gateway:** NerdPoll looks for an IKE endpoint, on UDP 500 or 4500, whose address is exactly the tunnel's peer address, in any network of devices.

No new packet is sent: the view joins what the two scans stored.

### Tunnel matches

Each tunnel is one row: the cloud gateway and tunnel, the peer address, and its match. The row also names the polled device that holds the peer address, on an interface or as its management address, as [hybrid links](cloud.md#hybrid-links) find it. It names none when two devices hold the address.

| Match | What it means |
| --- | --- |
| **Strong match** | Both ends share a proposal with no weak part, and both take ML-KEM. |
| **Classical key exchange only** | The only finding is `vpn-no-pq`. |
| A severity and the findings | Both ends were read and something is wrong: see [Tunnel findings](#tunnel-findings). |
| **Gateway not scanned** | NerdPoll holds no IKE answer from the peer address. Not a finding: NerdPoll cannot tell yet. |
| **No IKE answer** | The gateway's IKE endpoint answered in no IKE version. Not a finding either. |

**Gateway not scanned** has two causes:

- **No crypto scan with UDP has read the peer address.** Add the address to a network's targets, tick **Also probe UDP**, and run a crypto scan of every target address.
- **A scan sent IKE there and nothing answered.** A silent UDP port is logged, not kept as an endpoint. Many gateways answer only peers they know. Look for the address in the scan's log.

**Compare** opens the two ends side by side:

- what the cloud side asks for (versions, encryption, integrity and PRF, groups), and whether it is configured or the provider's defaults
- what the gateway takes: its IKE endpoint, which opens its details, and whether its lists are whole
- what the two have in common, and whether each takes ML-KEM
- each finding with what was seen

A gateway's lists are *whole* when NerdPoll asked it about each IKEv2 transform and got every answer, or when it answers only IKEv1. Otherwise only part of what it takes is known, such as the proposal it chose. NerdPoll raises **No common proposal** only from whole lists, so a gateway it knows only in part is never called incompatible.

Filter by match, and search by cloud gateway, tunnel, or peer address. **With findings**, and its count, leave out `vpn-no-pq`: for now it is true of most tunnels.

### Tunnel findings

The tunnel findings are in the findings list with the others, under the cloud gateway and in the tunnel's network:

| Rule | Severity | When |
| --- | --- | --- |
| `vpn-version-mismatch` | High | The two ends share no IKE version: the cloud allows only IKEv2 and the gateway answers only IKEv1, or the other way round. |
| `vpn-no-common` | High | They share a version, but no proposal both take, from the gateway's whole lists. The detail names what is missing: encryption, integrity, or a group. |
| `vpn-weak-common` | High | What they would agree on is weak: IKEv1 (RFC 9395), or a cipher, hash, or group RFC 8247 says not to use. |
| `vpn-gateway-weaker` | Medium | The gateway also takes weak things the cloud side never asks for. An attacker in the middle can't make the cloud use them, but the gateway takes them from anyone. Remove them from its IKE policy. |
| `vpn-no-pq` | Low | Not both ends take ML-KEM (RFC 9370 additional key exchange), so the tunnel's keys are classical only. The detail says which end is missing it. |

You find the same rows elsewhere:

- **On a device's page**, the cloud gateway and the polled device at the peer address both have a **VPN tunnels, checked from both ends** card.
- **In exports**, the [CBOM](#cbom) holds each tunnel whose gateway is in its networks. The findings [CSV](#csv) has a row for each tunnel finding.

From a script, with a Viewer token, list every tunnel whose two ends disagree:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" 'http://127.0.0.1:8790/api/crypto/tunnels?status=findings&pageSize=200' | jq -r '.items[] | "\(.device.name) \(.interface) -> \(.peerAddress): \([.findings[].rule] | join(", "))"'
```

### Tunnels between devices

**Device tunnels**, the third view on the **VPN (IKE)** tab, lists the IPsec tunnels your own routers and firewalls say they have, each once for both of its ends. It comes from discovery, so it needs no crypto scan and no UDP. [IPsec tunnels](discovery.md#ipsec-tunnels) says which devices tell, and how.

- **One end and Other end:** the device, its name for the tunnel, its interface, and its address. *Not a device here* means that NerdPoll holds no single device with the far address.
- **State:** *Up*, *Down*, or *Not said*. When the two ends differ, the tunnel is down only if neither says that it is up.
- **In use:** the IKE version and the algorithms the tunnel runs with now, as far as one end says them. *Weak* names what is past its time.

Filter by state, or by **Weak algorithm in use**, and search by device, tunnel, address, or algorithm.

A tunnel that runs with a weak algorithm is the finding `ipsec-weak`. A tunnel that is down is not one. A crypto scan of the same gateway says more: what it would *take*, not only what it uses. The [CBOM](#cbom) holds what crypto scans and clouds say, not these tunnels.

## Findings and post-quantum readiness

**Findings** is the first tab after **Overview**. It lists what the inventory shows to be past its time, most severe first. There is one row per rule an endpoint, a certificate, or a device breaks. Each row has:

- the severity, the rule, and what it is about
- what NerdPoll saw (`TLS 1.1, TLS 1.0`, `RSA 1024`, `Its EHLO reply lists no STARTTLS`)
- the standard behind the rule
- **Why and what to do**, which opens the rule's reason and its fix

What a finding is about opens: an endpoint's details, a certificate on **Certificates**, or a device's page. A certificate is one finding, however many endpoints send it, and says how many do.

Filter by severity, rule, network, and text. The severity buttons keep their counts as you filter, so you can see what is left at each level.

![The Findings tab: severity buttons All 30, Critical 2, High 19, Medium 7, and Low 2, a search box and a rule filter, then the list, most severe first. SSL 3.0 offered on 192.0.2.250:992 Telnet over TLS is open, showing why it matters (POODLE), what to do (turn SSL 3.0 off), and its source, RFC 7568; below it Certificate expired on access1's certificate, then high findings for SHA-1 SSH key exchange, a 1024-bit SSH host key, and TLS 1.0 and 1.1.](images/crypto-findings.png)

Findings are worked out each time you read them, from what crypto scans and discovery stored. Nothing is sent to a device. A fixed endpoint loses its findings with the next crypto scan that sees it fixed. SNMP findings come from discovery alone, so a network has them before its first crypto scan.

**Certificate expiry warning (days)**, on **Settings & outputs** under **Crypto scans**, sets when a certificate counts as expiring: 30 days by default, 1 to 365. The Overview's expiring card, the `certificate-expiring` finding, and the [expiry alert](#certificate-expiry-alerts-and-metrics) all use it.

### Accept a finding

Some findings are known and stay for now, such as a printer that only has TLS 1.0. An administrator can accept one, so that it no longer hides what is new:

1. Select **Accept** on its row.
2. Give a **Reason**. Everyone who can see the finding can read it.
3. Give a **Last day** if the finding should come back by itself. Without one, it stays accepted until someone stops it.
4. Select **Accept**.

An accepted finding leaves the list and every count of findings: the Overview, [Needs attention](features.md#needs-attention), the Map's Crypto overlay, NerdGram's crypto tags, and the metrics.

- **To see it again,** choose **Accepted** in the filters. The row says who accepted it, when, why, and until when. **Accepted or not** lists both.
- **It covers one finding in one place:** one rule, at one address and port, on one device, on one tunnel, or on one certificate. The same rule somewhere else is still a finding. So is a new certificate.
- **A new scan keeps it.** The finding can go and come back, and is still accepted.
- **After the last day,** in UTC, it counts again. **Stop accepting** does so at once.
- **An expiring certificate** that expires is another rule, so it is a new finding.
- **The CBOM, the policies, and the migration plan do not change.** Accepting a finding makes no cryptography stronger. The **Certificates** line of **Needs attention**, and webhooks about certificates, do not change either.

The audit log records who accepted a finding, who stopped, and why. Differences on the [Checks page](nerdgram.md#the-checks-page) are accepted the same way.

### Post-quantum readiness

The **Overview** has a **Post-quantum readiness** group:

- **Key exchange**: how many endpoints offer a post-quantum one, of those whose key exchange NerdPoll read. That means a completed TLS handshake, an SSH server's offer, or the proposal a VPN gateway chose. This part protects traffic recorded today from being read later.
- **Certificate keys** and **SSH host keys**: each key type in use and how many, post-quantum or classical. Authentication can move later than key exchange. Still, every classical key here is one to replace before a quantum computer can break it.

| Use | Post-quantum algorithms |
| --- | --- |
| Key exchange in TLS and IKE | ML-KEM (FIPS 203) |
| Key exchange in SSH | `mlkem768x25519-sha256`, `sntrup761x25519-sha512` |
| Certificate and host keys | ML-DSA (FIPS 204), SLH-DSA (FIPS 205) |

Each key type opens the certificates or SSH servers that use it. **TLS without it**, **SSH without it**, and, where a scan found VPN gateways, **VPN without it** open the endpoints that offer no post-quantum key exchange.

![Post-quantum readiness in the dark theme: key exchange 56%, 9 of 16 endpoints offering ML-KEM or another post-quantum key exchange, with a bar and the buttons TLS without it and SSH without it; certificate keys 0 of 8 post-quantum, RSA 5 and EC 3, both Classical; SSH host keys 0 of 3, ECDSA P-384, Ed25519, and ssh-rsa, all Classical.](images/crypto-readiness-dark.png)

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
| `ike-weak-group` | High | IKE with a weak Diffie-Hellman group | Groups 1, 2, and 5 (768, 1024, and 1536-bit MODP) are within reach of a well-funded attacker (Logjam). Groups 22 to 24 have small subgroups. Offer group 19, 20, or 31 (elliptic curves), group 14 or larger MODP, and ML-KEM where the gateway has it. | RFC 8247, section 2.4; NIST SP 800-77 Rev. 1, section 3.3 |
| `ike-v1-only` | High | IKEv1 only | IKEv1 is deprecated: its aggressive mode gives away a hash of the pre-shared key to crack offline, and it has none of IKEv2's fixes, AEAD ciphers, or post-quantum key exchange. Move the VPN to IKEv2, then turn IKEv1 off. | RFC 9395; NIST SP 800-77 Rev. 1, section 3 |
| `vpn-version-mismatch` | High | VPN: no common IKE version | The cloud side and the gateway do not speak the same IKE version. The tunnel cannot come up, or comes up only through a setting NerdPoll did not see. Set the tunnel's IKE versions on both ends to IKEv2. | RFC 9395; NIST SP 800-77 Rev. 1, section 3 |
| `vpn-no-common` | High | VPN: no common proposal | The gateway takes nothing the cloud side asks for, in the version both speak. The tunnel cannot come up, or flaps between rekeys. Give both ends a common proposal, preferring AES-GCM, SHA-2, and group 19, 20, or 14. | RFC 7296, section 2.7; RFC 8247 |
| `vpn-weak-common` | High | VPN: weak proposal in common | Both ends take IKEv1, 3DES, DES, MD5, SHA-1, or group 1, 2, or 5, so the tunnel can use it. Remove these from both. Keep a common strong proposal: IKEv2 with AES-GCM or AES-CBC, SHA-2, and group 19, 20, or 14. | RFC 8247; RFC 9395 |
| `ipsec-weak` | High | IPsec tunnel with a weak algorithm in use | The device says that the tunnel runs now with IKEv1, or with DES, 3DES, NULL, MD5, SHA-1, or group 1, 2, 5, or 22 to 24. Change both ends to IKEv2 with AES-GCM or AES-CBC, SHA-2, and group 19, 20, or 14, then remove the weak proposals. | RFC 8247; RFC 8221; RFC 9395 |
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

More about some rules:

- `vpn-no-common` can be fixed on either end. Add one of the cloud side's proposals to the gateway, or set the tunnel's IKE options in the cloud to what the gateway takes.
- `tls-name-mismatch` is checked only where NerdPoll sent a name as SNI: the device's, or a target's host name. Reached by address alone, a certificate need not name the address.
- `certificate-weak-signature` leaves out a self-signed CA certificate, a root, whose own signature no client checks.
- A rule that covers suites (`tls-rc4`, `tls-3des`, and the rest) counts the suites the OpenSSL in Node.js offers and those the hand-built ClientHello finds.
- `ssh-terrapin` is a finding only where the server offers the affected modes and not `kex-strict-s-v00@openssh.com`.

## CBOM and CSV exports

### CBOM

A CBOM (cryptographic bill of materials) is a JSON file that tools which read CycloneDX can load, compare, and track. The [**CBOM** page](cbom.md) shows it in the app: each asset and what depends on it, the policies, and the migration plan.

**Download CBOM** is on that page, and beside the network picker on the Overview here. It covers the network chosen there, or every network of devices:

- **CycloneDX 1.7** saves a [CycloneDX 1.7](https://cyclonedx.org/docs/1.7/json/) file, `nerdpoll-cbom-<network>.cdx.json`.
- **CycloneDX 1.6** saves the same as [CycloneDX 1.6](https://cyclonedx.org/docs/1.6/json/), for a tool that does not read 1.7 yet. What 1.6 has no field for becomes a `nerdpoll:` property.

It holds what crypto scans found, as components:

| Component | What it holds |
| --- | --- |
| Protocol | One for each TLS or DTLS version an endpoint takes, each SSH server, and each version of IKE a gateway answers. See [Protocols](#protocols). |
| Certificate | Its names, issuer, validity, and state, with links to its signature algorithm and its public key. See [Certificates and keys](#certificates-and-keys). |
| Related crypto material | Each public key: a certificate's, or an SSH host key, with its algorithm, size, and fingerprint. |
| Algorithm | Each algorithm once, however many endpoints use it, with its security levels. See [Algorithms](#algorithms). |
| Device | Each device NerdPoll polls that runs one of the protocols: vendor, model, software version, serial number, platform, and address. |

A CBOM never holds a private key or a secret: NerdPoll has none.

#### Protocols

| Protocol | Example name | What it lists |
| --- | --- | --- |
| TLS or DTLS version | `TLS 1.3 at 192.0.2.10:443`, `SSL 3.0 at 192.0.2.250:992` | Its cipher suites, each with its algorithms, its key exchange groups, and the certificates it uses. |
| SSH server | `SSH 2.0 at 192.0.2.10:22` | Every algorithm it offers and its host keys. |
| IKE version | | Every transform the gateway takes. |

The TLS 1.3 suites, the common TLS 1.2 ones, and the legacy ones also have their IANA code point (`0x13`, `0x02`).

Each protocol's properties give:

- the network, address, port, service, and device
- when it was first and last seen
- the STARTTLS protocol
- whether it is the version a modern client gets (`nerdpoll:negotiated`)
- whether the chain verifies
- for an SSH server, its software and its legacy algorithms

#### Certificates and keys

A certificate has its subject, issuer, serial number, validity, SHA-256 fingerprint, and subject alternative names. Its state is `active`, `deactivated` once expired, or `pre-activation` before it starts. Its properties say whether it is self-signed or a CA.

A key that several certificates hold is one component, named `… and 1 more`. So a key reused across certificates shows.

#### Algorithms

| Field | What it holds |
| --- | --- |
| Primitive | `kem`, `key-agree`, `signature`, `pke`, `ae`, `block-cipher`, `mac`, `hash`, … |
| Family and elliptic curve | As the [CycloneDX cryptography registry](https://cyclonedx.org/registry/cryptography/) names them. |
| Parameters | The parameter set, the mode, and what it does. |
| Classical security level | In bits ([NIST SP 800-57](https://csrc.nist.gov/pubs/sp/800/57/pt1/r5/final), tables 2 and 3). |
| NIST quantum security level | 0 to 5. See below. |
| OID | For a signature algorithm. |
| `nerdpoll:postQuantum` | For a post-quantum one. |

The NIST quantum security level is:

- **0** for what a quantum computer would break: RSA, ECDH, ECDSA, and finite-field Diffie-Hellman.
- **0** too for what is already below the lowest category: MD5, SHA-1, DES, 3DES, and RC4.
- **1 to 5** as NIST IR 8547 gives them for AES, SHA-2, ML-KEM, ML-DSA, and SLH-DSA.

A name differs between protocols; the family and the curve do not. `ecdh-sha2-nistp256` in SSH, `P-256` in TLS, and `ECP-256` in IKE are all family `ECDH` on `nist/P-256`.

**How TLS agrees its keys** is read for each version by itself:

- **TLS 1.3** lists the groups the server takes.
- **An older version** lists what its suites name. That is the elliptic curves for ECDHE, and RSA key transport for `TLS_RSA_WITH_…`, which has no forward secrecy. RSA key transport is named by the size of the certificate's key, such as `RSA-PKCS1-1.5-2048`.
- **ML-KEM** works only in TLS 1.3, so an older version never lists it, even on a server that takes both.
- **Where a scan did not see the group**, the suite's own word stands (`ECDHE`, `DHE`).

#### Places, dependencies, and references

- **Places:** each asset lists where it was seen in `occurrences`: the address and port, with the service, network, and device.
- **Dependencies:** `dependencies` say what uses what. The networks use their devices, and a device its protocols. A protocol uses its algorithms, groups, and certificates. A certificate uses its signature algorithm, its key, and its issuer. A key uses its algorithm.
- **References** come from what a thing is: network, address and port, fingerprint, name. They stay the same from one download to the next, so two CBOMs can be compared.
- **Each download** has its own serial number and time.

#### What is wrong, and how complete it is

**What is wrong** is in `vulnerabilities`: each [finding rule](#finding-rules) that applies, with:

- its severity, why it matters, and what to do
- its source (`nerdpoll:basis`) and any CVE
- the components it affects, and each place with what was seen there (`nerdpoll:seen`)

SNMP without encryption, and a service that answers only in plain text, are no protocol component. They affect the device.

**How complete it is** is said too:

- `metadata` has the lifecycle phase `discovery`.
- `metadata` also lists the networks covered, with the time their last crypto scan finished (`nerdpoll:lastCryptoScan`), and those never scanned (`nerdpoll:networksNotScanned`).
- `compositions` marks the whole `incomplete`. A scan sees what answers on the ports it reads, never everything a network's software uses.

#### Cloud VPN tunnels

A cloud VPN tunnel whose gateway is in the CBOM's networks is a protocol component too, such as `IKE at core-tgw vpn-0a1b2c3d4e5f60001 tunnel 1 (cloud side)`. Its properties give:

- the provider, the cloud network, the tunnel, and the peer address
- the IKE versions the cloud allows, and whether that is `configured` or the `provider defaults`
- the gateway's endpoint, and the proposal in common
- the match: `common proposal`, `no common proposal`, `gateway did not answer IKE`, or `gateway not scanned`
- the [tunnel findings](#tunnel-findings)

#### What a CBOM leaves out

- a port that answered in plain text
- what NerdPoll knows only [from discovery](#from-discovery): SNMP, and a tunnel whose gateway is in none of its networks

#### Download a CBOM from a script

With a Viewer token:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" -o hq.cdx.json 'http://127.0.0.1:8790/api/crypto/cbom?networkIds=1'
```

What a quantum computer would break, and where each is used:

```bash
jq -r '.components[] | select(.cryptoProperties.algorithmProperties.nistQuantumSecurityLevel == 0) | "\(.name): \([.evidence.occurrences[].location] | join(", "))"' hq.cdx.json
```

### CSV

The **Endpoints**, **Certificates**, and **Findings** tabs each have **Export CSV**, at the end of their filters. It saves every row the filters match (at most 100,000), not only the page shown. The file is for a spreadsheet: UTF-8, comma-separated, with a header row.

A field that starts with `=`, `+`, `-`, `@`, a tab, or a carriage return gets a leading `'`. So a spreadsheet never reads what a device sent as a formula.

**Endpoints** (`nerdpoll-crypto-endpoints.csv`):

- network, device, address, port, transport, service, and protocol (`TLS`, `STARTTLS`, `plain text`, `SSH`, `DTLS`, `IKE`, or `other`)
- TLS versions, what a modern client gets, post-quantum, groups, suites, and trust
- the certificate's subject, fingerprint, expiry, and key
- for SSH, its software, algorithm lists, legacy algorithms, and host keys
- for IKE, its versions, what it chose, each transform it takes, and what IKEv1 chose and the weakest it takes
- NerdPoll's note, and when it was last seen
- `device_interface`, the port that has the address when it is not the management address, and `held_by`, the devices when several hold it

**Certificates** (`nerdpoll-crypto-certificates.csv`):

- names, subject, SANs, issuer, serial, and fingerprint
- validity, and days left (negative once expired)
- key, signature algorithm, self-signed, and CA
- how many endpoints send it, and when it was first and last seen

**Findings** (`nerdpoll-crypto-findings.csv`):

- severity, rule, title, what it is about, and what NerdPoll saw
- network, device, and certificate fingerprint
- the fix, and its source
- `device_interface` and `held_by`, as for endpoints
- who [accepted](#accept-a-finding) it, when, why, and until when

## Certificate expiry alerts and metrics

The `crypto.certificate_expiring` [webhook event](webhooks.md#events) tells you about a certificate an endpoint sends, for each network that has it. It comes once when the certificate comes within the **Certificate expiry warning**, and once more when it expires:

`Certificate www.example.com: expires 2027-01-31, in 12 days. Sent by 192.0.2.10:443 (edge1.example.com).`

- It names up to three endpoints, then how many more.
- NerdPoll checks after each crypto scan, every 30 seconds, and when the warning's days change. It checks what it stored and connects to nothing.
- A certificate first seen already expired is told once, as expired.
- A renewed certificate has a new fingerprint, so it starts afresh.
- A new webhook endpoint has the event ticked. Tick it on an endpoint you added before the event existed.

The [metrics](monitoring.md#metrics) have:

- `nerdpoll_crypto_certificate_expiry_timestamp_seconds`: when each certificate each endpoint sends expires.
- `nerdpoll_crypto_findings`: the findings by network and severity.

A Prometheus alert two weeks before:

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
| New connections a second | 20 | 1 to 500 | New TCP connections, TLS handshakes, and SSH connections a second, for the whole scan, spaced evenly. With UDP, each datagram counts as one. |
| Connections open at once | 16 | 1 to 128 | Connections open at the same time, for the whole scan. |
| Connections to one address at once | 2 | 1 to 8 | So no one device sees more than this many at a time. |
| Time to answer (ms) | 3000 | 500 to 15000 | How long NerdPoll waits for a connection or a handshake, and for an answer to a UDP datagram. |
| Certificate expiry warning (days) | 30 | 1 to 365 | Not a limit: when a certificate counts as expiring, for the Overview, findings, and the expiry alert. |

A cancel takes effect within a tenth of a second, even at the slowest rate.

When several nodes of a [cluster](distributed.md#choose-which-nodes-poll-a-network) share a scan, these limits are still totals. Each node gets an equal part of the rate, and the connections open at once are counted over all of them.

### How long a scan takes

On the default ports and at the default limits, unless the table says otherwise:

| What is scanned | What it takes |
| --- | --- |
| An address that answers nothing | 61 connections, three seconds at 20 a second. |
| A TLS server | 20 to 40 more connections. |
| 254 addresses with five TLS servers | About 13 minutes. |
| Every target address of a /20 (4,094) | About 3.5 hours at 20 a second, and 8 minutes at 500. |

For large ranges, scan the discovered devices only, or raise the rate where your network and its intrusion detection allow.

With UDP, an address that answers nothing takes 22 datagrams more, and NerdPoll waits for each answer, two ports at a time. Each first message is sent twice:

- IKEv2 and IKEv1 on 500
- IKEv2 on 4500
- DTLS 1.2 and 1.3 on each DTLS port

On each QUIC port it sends the version question and one QUIC 1 opening.

## For your security team

A crypto scan looks like what it is: an inventory tool reading TLS and SSH. It does not try to hide, and you should not ask your security tools to stop watching.

Allowlist the NerdPoll host in your detection tools instead, so its scans are recognized. Keep detection on for everything else. In a [cluster](distributed.md), allowlist each node that polls the network. A scan comes from their addresses, not from the master's, unless the master polls it too.

A crypto scan reads only the addresses of a network an administrator allowed. The audit log records who started each scan; a scheduled one is recorded as `scheduled`.

### What a scan sends

**Over TCP**, to the ports in [Ports](#ports):

- **Plain TCP connections**, with a full handshake, from the NerdPoll host's own address. By default it tries 61 ports on each address, 112 on **Extended**, and every TCP port on **All ports** (see the [port choice](#choose-the-ports)). All ports is a port scan in your tools' eyes: ask the network's owners before choosing it.
- **TLS handshakes**, on a port that accepts. An ordinary handshake runs to its end, then NerdPoll closes the connection. A [hand-built ClientHello](#ssl-30-and-legacy-suites) ends at the server's first answer.
- **The device's name**, when NerdPoll knows it, or a target's host name, as the TLS server name (SNI).
- **The STARTTLS messages** of a mail, file, chat, directory, or database port, and one connection request on Remote Desktop. The table under [STARTTLS](#starttls) lists every message.
- **An SSH identification line**, `SSH-2.0-NerdPoll_crypto`, so the server's log names it. NerdPoll sends it on ports 22, 830, and 2222, and on any other open port that speaks neither TLS nor its STARTTLS protocol.
- **An SSH key exchange** for each host key type, up to the server's signed reply. NerdPoll reads the server's algorithm lists and host keys, and closes each connection before authentication.

**Over UDP**, only when the network asks for it, from the NerdPoll host's own address:

- **IKE_SA_INIT** to UDP 500 and 4500. It carries a real public key, as the protocol requires. NerdPoll sends it again when the gateway asks for a cookie or another group.
- **IKEv1 Main Mode first messages** to UDP 500.
- **DTLS ClientHellos** to UDP 4433, 3391, and 5684.
- **QUIC openings** to UDP 443 and 853: a version question, then Initial packets. One connection goes on until NerdPoll has the server's certificate, which takes acknowledgements. Each ends with a CONNECTION_CLOSE.

Each IKE message has the Vendor ID `NerdPoll_crypto`.

**The pace** is the rate in [Limits and settings](#limits-and-settings): evenly spaced, never in bursts, with no random timing. A datagram counts as a connection.

**What is kept:** certificates, which are public, and what the handshakes showed. NerdPoll stores no secret.

### What a scan never sends

- **No tricks:** no raw packets, no SYN scan, no spoofed addresses, no decoys, no fragmentation.
- **No login over TLS:** no request after the handshake and no client certificate. It logs in to nothing.
- **No login over SSH:** no user name, password, or key is ever sent.
- **No mail or query over STARTTLS:** no sender, login, user name, password, or query.
- **No IKE_AUTH**, and no message after IKE_SA_INIT or the first of Main Mode. No IKE SA is completed and no tunnel is made.
- **No finished DTLS key exchange:** NerdPoll stops after the server's first flight.
- **No finished QUIC handshake:** NerdPoll never sends its Finished message, so the connection is not made and no request goes with it.

### What your tools will see

- **Many short TLS connections** from one host to many ports. Some fail on purpose: a handshake limited to one old version or one suite.
- **A few short SSH connections** to each SSH server that end before login. Servers may log these as connections closed before authentication (OpenSSH: `Connection closed by … [preauth]`).

IDS rules for TLS version or cipher probing, or for SSH connections without a login, may fire; that is expected. They are not brute force: NerdPoll never tries a login.

**With UDP**, VPN gateways log each IKE_SA_INIT as a failed or half-open negotiation from an unknown peer. A question the gateway refuses shows as `NO_PROPOSAL_CHOSEN`. One it takes shows as an IKE SA that times out.

- A gateway may count these toward a rate limit, or a ban of the address for a while.
- About 33 messages reach a gateway that answers on 500, and up to 3 on 4500. A gateway that asks for a cookie each time gets more.
- DTLS and QUIC servers log handshakes that stopped before they were finished.

Tell the people who run the VPN first. Allowlist the NerdPoll host if their gateway blocks peers that fail often.

## What it cannot see yet

- **Every suite and group MySQL takes.** NerdPoll reads its versions and certificate, and [stops there](#mysql-in-few-connections).
- **A VPN gateway's authentication.** NerdPoll stops before IKE_AUTH. So it does not read the gateway's certificate, the kind of pre-shared key it uses, or the IPsec (ESP) proposals it would take. What its tunnels run with now, the device itself can say: see [Tunnels between devices](#tunnels-between-devices).
- **What a gateway outside a cloud is configured to offer.** Only a cloud VPN tunnel's IKE settings, from the provider's API, are compared with its gateway, under [VPNs checked from both ends](#vpns-checked-from-both-ends). A tunnel between two devices shows what it runs with, not what else its ends would take.
- **A UDP service that answers only peers it knows**: silence is recorded as silence, never as closed.
- **The host key of an SSH server that offers only key exchanges NerdPoll does not have.** The key is listed as not read. Its algorithms are read.

The plan is [issue #87](https://github.com/NetworkNerd1337/nerdpoll1337/issues/87).

## Ports

A crypto scan tries the default ports first, in this order, then the ports its [port choice](#choose-the-ports) adds, lowest first. **All ports** goes from 1 to 65,535 in order.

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
| 1433 | Microsoft SQL Server (PRELOGIN) |
| 1521 | Oracle listener |
| 2083 | cPanel over TLS |
| 2087 | WHM over TLS |
| 2376 | Docker API over TLS |
| 2379 | etcd client |
| 2380 | etcd peer |
| 2484 | Oracle over TLS |
| 3269 | Global Catalog over TLS |
| 3306 | MySQL (SSLRequest) |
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
| 443 | HTTP/3 and SMB over QUIC | QUIC | 25 |
| 500 | IKE (IPsec VPN) | IKE | 33 |
| 853 | DNS over QUIC | QUIC | 25 |
| 3391 | Remote Desktop Gateway (DTLS) | DTLS | 23 |
| 4433 | DTLS VPN (F5 and others) | DTLS | 23 |
| 4500 | IKE NAT traversal (IPsec VPN) | IKE | 3 |
| 5684 | CoAP over DTLS | DTLS | 23 |

## The API

Every user may read; an administrator starts and cancels crypto scans. Each route is in the [route table](api.md#routes).

### Routes

| Route | What it does |
| --- | --- |
| `GET /api/networks/:id/crypto-plan?scope=` | How many addresses and connections a crypto scan of the network would start with, or why it cannot run. See [Plans and estimates](#plans-and-estimates). |
| `POST /api/networks/crypto-estimate` | [The estimate](#the-estimate) for a form not yet saved. Admin. |
| `POST /api/networks/:id/crypto-scan` | Start a crypto scan: `{"scope": "all"}` or `{"scope": "devices"}`. `202` with the scan; `200` with the one already queued or running. Admin. |
| `GET /api/crypto/summary?networkId=` | [The counts](#summary) on the page's cards, and the last scan. |
| `GET /api/crypto/findings` | [Findings](#findings-and-post-quantum-readiness), most severe first, paged. |
| `GET /api/crypto/endpoints` | Endpoints, paged. |
| `GET /api/crypto/endpoints/:id` | One endpoint, with its whole certificate chain. |
| `GET /api/crypto/ssh` | SSH servers, paged, with their algorithms, legacy algorithms, and host keys. The endpoint list takes `ssh=true` too. |
| `GET /api/crypto/known` | What discovery knows, paged. |
| `GET /api/crypto/tunnels` | [Cloud tunnels](#vpns-checked-from-both-ends), paged. |
| `GET /api/crypto/device-tunnels` | [Tunnels between devices](#tunnels-between-devices), paged. Its [fields and filters](api.md#device-tunnel-fields). |
| `GET /api/crypto/certificates` | Certificates, paged, soonest expiry first. |
| `GET /api/crypto/certificates/:id` | One certificate, and every endpoint that sends it: its network, device, and `position` in that endpoint's chain (`0` its own certificate, `1` the CA that signed it). |
| `GET /api/crypto/certificates/:id/pem` | The certificate as a PEM file. |
| `GET /api/crypto/cbom?networkIds=&specVersion=` | The [CBOM](#cbom), as `application/vnd.cyclonedx+json; version=1.7`, or CycloneDX 1.6 with `specVersion=1.6`. |
| `GET /api/crypto/cbom/assets`, `GET /api/crypto/cbom/policies`, `GET /api/crypto/plan`, and the rest of the CBOM page | See [CBOM](cbom.md#the-api). |
| `GET /api/crypto/endpoints.csv`, `GET /api/crypto/certificates.csv`, `GET /api/crypto/findings.csv` | The [CSV exports](#csv), as `text/csv`: every row the list's filters match, without `page` or `pageSize`. |
| `GET /api/crypto/scans` | Crypto scans, newest first, paged. Filter by `networkId`. |
| `GET /api/crypto/scans/:id` | One crypto scan, with its newest log lines and its `changes`. |
| `GET /api/crypto/scans/:id/log`, `GET /api/crypto/scans/:id/log.txt` | A scan's whole log: paged and searchable, or as a text file. |
| `POST /api/crypto/scans/:id/cancel` | Cancel a crypto scan that is queued or running. Admin. |

For the CBOM, `networkIds` is a comma-separated list of networks of devices; none, all of them. An unknown network is `404`.

### Filters

Paged lists take `page` and `pageSize`, up to 200. The findings and a scan's log take up to 500.

**`GET /api/crypto/endpoints`**, where a flag is `true` or `false`:

| Filter | Values |
| --- | --- |
| `networkId`, `deviceId`, `address`, `port` | One of each. |
| `tlsVersion` | `TLSv1.3`, `TLSv1.2`, `TLSv1.1`, `TLSv1`, `SSLv3`, `DTLSv1.3`, `DTLSv1.2`, `DTLSv1`, or `legacy` for SSL 3.0, TLS 1.0, 1.1, or DTLS 1.0 |
| `transport` | `tcp` or `udp` |
| `ike` | `true`: IKE endpoints only |
| `ikeVersion` | `IKEv2` or `IKEv1`: answered in it |
| `ikePostQuantum` | Takes ML-KEM, or `false` |
| `quic` | `true`: QUIC endpoints only |
| `keyType` | `RSA`, `EC`, `Ed25519`, … |
| `expiresBefore`, `expiresAfter` | A date or time |
| `tls`, `ssh` | Flags |
| `postQuantum` | Takes a post-quantum group, or `false`: a TLS endpoint that takes none |
| `trusted` | `false`: completed a handshake whose chain does not verify |
| `starttls` | `any` STARTTLS port, `upgraded` to TLS, or `missing`: plain text only |
| `q` | Address, service, name, certificate subject, or SSH software |

**`GET /api/crypto/ssh`**:

| Filter | Values |
| --- | --- |
| `networkId`, `deviceId`, `address`, `port` | One of each. |
| `postQuantum` | Offers a post-quantum key exchange, or `false`: offers none |
| `legacy` | Offers a legacy algorithm, or `false`: none |
| `algorithm` | An exact name, in any list |
| `hostKeyType` | Such as `ssh-ed25519` or `ssh-rsa` |
| `q` | Address, name, or software |

`postQuantum=false` and `legacy=false` leave out a server whose algorithms could not be read.

**The other lists**:

| List | Filters |
| --- | --- |
| Findings | `networkId`, `deviceId`, `severity` (`critical`, `high`, `medium`, `low`), `rule` (a rule's id), `q` |
| What discovery knows | `networkId`, `deviceId`, `kind` |
| Certificates | `networkId`, `keyType`, `expiresBefore`, `expiresAfter`, `selfSigned`, `q` |
| Cloud tunnels | `networkId`, `deviceId`, `status`, `q` |

For the cloud tunnels:

- `networkId` is the cloud network or the gateway's.
- `deviceId` is the cloud gateway or the polled device at the peer address.
- `status` is `matched`, `not_scanned`, `silent`, or `findings`: with a finding other than `vpn-no-pq`.

### Answers

A paged answer also has the `page` and `pageSize` it was given.

#### Plans and estimates

| Route | Answer |
| --- | --- |
| `crypto-plan` | `{scope, portTier, addresses, devices, ports, connections, udpPorts, datagrams, perSecond, seconds, nodes, error}` |
| `crypto-estimate`, sent `{targets, exclusions, portTier, customPorts, udp}` | `{addresses, ports, connections, udpPorts, datagrams, perSecond, seconds, tooMany, error}` |

- `scope` is `all` (default) or `devices`.
- The plan uses the network's port choice, unless `portTier` (`default`, `extended`, `custom`, `all`) and `customPorts` count another. `udp` (`true` or `false`) counts another UDP choice.
- `seconds` counts connections and datagrams.
- `nodes` names the [cluster](distributed.md) nodes that would run the scan.

#### Summary

- `findings`: by severity.
- `expiringSoon`: certificates that expire within `expiringDays`, the setting.
- `readiness.keyExchange`: the `endpoints` read, and how many are `postQuantum`. An IKE endpoint counts once its gateway chose a proposal.
- `readiness.certificateKeys` and `readiness.hostKeys`: each `{type, count, postQuantum}`.
- With UDP: `ikeEndpoints`, `ikePostQuantum`, `ikeV1` (still takes IKEv1), `dtlsEndpoints`, and `quicEndpoints`.

#### Findings

The answer is `{items, total, counts, byRule, rules}`.

- Each item is `{key, rule, severity, title, detail, label, target, device, heldBy, networkId, networkName}`.
- `device` is `{id, name, interface}`. See [Devices of an endpoint](#devices-of-an-endpoint).
- `counts` (by severity) and `byRule` count everything in scope before the `severity` and `rule` filters.
- `rules` is the [rule table](#finding-rules).

| `target` | What it has |
| --- | --- |
| `endpoint` | Its address, port, and service |
| `certificate` | Its fingerprint and how many endpoints send it |
| `device` | The device |
| `tunnel` | `{deviceId, interface, peerAddress, endpointId, peerDeviceId}` |

#### Devices of an endpoint

An endpoint, a certificate's endpoint, a finding, and a [migration plan](cbom.md) item each say whose address it is:

| Field | What it holds |
| --- | --- |
| `device` | The one device that [holds the address](#which-device-an-address-belongs-to), or `null`. |
| `device.interface` | The port that has it. Empty for the management address. On a plan item it is `interface`, beside `device`. |
| `heldBy` | Each device, `{id, name, interface}`, when several hold the address. Otherwise empty. |

#### IKE endpoints

Each endpoint has `transport` (`tcp` or `udp`) and `ike`. On an IKE port, `ike` is `{versions, natT, chosen, accepted, enumerated, incomplete, v1, postQuantum, notes}`; it is `null` elsewhere.

- `chosen` is `{encr, prf, integ, ke, addke}`.
- `accepted` is each transform it takes, by those types.
- `v1` is `{chosen, weak}`, each `{encr, hash, auth, group}`.

#### QUIC endpoints

On a QUIC port, `quic` is the list of its versions, such as `["QUICv1", "QUICv2"]`; it is `null` elsewhere. The TLS 1.3 it carries is in the fields every TLS endpoint has.

#### What discovery knows

The answer is `{items, total}`, each item `{kind, device, networkId, networkName, subject, detail, tone, advice}`.

- `kind` is `snmp`, `sshHostKey`, or `ipsec`.
- `tone` is `ok`, `warn`, `bad`, or empty.

#### Cloud tunnels

The answer is `{items, total, page, pageSize, counts}`. `counts` is `{all, matched, notScanned, silent, findings}` before the `status` filter. Each item is `{device, networkId, networkName, interface, peerAddress, peerName, state, policy, status, gateway, peerDevice, common, postQuantum, findings}`:

| Field | What it holds |
| --- | --- |
| `policy` | `{versions, encryption, integrity, groups, addke, source}`; `source` is `configured` or `default` |
| `status` | `matched`, `not_scanned`, or `silent` |
| `gateway` | The IKE endpoint at the peer address, `{endpointId, address, port, networkId, networkName, versions, complete, lastSeenAt}`, or `null` |
| `common` | `{version, encryption, integrity, groups}` or `null` |
| `findings` | Each `{rule, severity, title, detail}` |

#### Crypto scans

- `trigger` is `manual` or `schedule`, and `portTier` the port choice.
- In the list, `changes` is `{endpointsNew, endpointsGone, certificatesChanged}`, or `null` for a network's first.
- For one scan, the top-level `changes` lists each `{kind, address, port, transport, service, detail}`. `kind` is `new`, `gone`, or `certificate`.
- With UDP, a scan has `udpPorts`, `datagrams`, `ikeEndpoints`, `dtlsEndpoints`, and `quicEndpoints`.

### A network's crypto settings

A network's crypto settings are fields of the network (`POST` and `PUT /api/networks`):

| Field | Values |
| --- | --- |
| `cryptoAllowed` | `true` allows crypto scans. `"cryptoAllowed": false` turns the schedule off too. |
| `cryptoPortTier` | `default`, `extended`, `custom`, or `all` |
| `cryptoCustomPorts` | Such as `"8000-8100, 9999"` |
| `cryptoScheduleEnabled` | `true` or `false` |
| `cryptoScheduleMinutes` | 60 to 43200 |
| `cryptoScheduleScope` | `devices` or `all` |
| `cryptoUdp` | `true` also tries the UDP ports. Off by default. |

Each one a `PUT` leaves out keeps its value. A network also returns `cryptoNextRunAt` and `cryptoLastRunAt`.

### Examples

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
