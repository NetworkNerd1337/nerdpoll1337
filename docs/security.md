# Security

How NerdPoll protects the credentials and data it holds, and what you should do as the operator.

[Back to the documentation index](README.md)

NerdPoll holds the keys to your network: SNMP communities, SNMPv3 passphrases, SSH passwords and keys, and the NerdGram token. To report a vulnerability, see [SECURITY.md](../SECURITY.md).

## Contents

- [Stored credentials](#stored-credentials)
- [Accounts](#accounts)
- [Single sign-on](#single-sign-on)
- [The web app](#the-web-app)
- [Discovery](#discovery)
- [Configuration backups](#configuration-backups)
- [Cloud accounts](#cloud-accounts)
- [Distributed nodes](#distributed-nodes)
- [Running it safely](#running-it-safely)
- [Post-quantum readiness](#post-quantum-readiness)
- [Supply chain](#supply-chain)
- [See also](#see-also)

## Stored credentials

- Every secret (community strings, SNMPv3 authentication and privacy passphrases, SSH passwords, private keys and their passphrases, AWS secret access keys and external IDs, Azure client secrets, GCP service account private keys, NerdGram tokens, NetBox API tokens, the single sign-on client secret, webhook and HTTP feed addresses and signing secrets, authenticator secrets) and every [configuration backup](#configuration-backups) is encrypted with AES-256-GCM before it reaches the database. Each value has its own random nonce and is bound to its row and column, so a value copied to another row or field does not decrypt.
- The key is `NERDPOLL_SECRET_KEY` if set, otherwise `secret.key` in the data folder, created with mode 0600 on first start. It is never logged and never sent anywhere.
- The database holds a check value encrypted under the key, so NerdPoll can tell at start whether it has the key the database was saved with, and warns in its log if not.
- [`rotate-key`](data-and-backups.md#rotate-the-key) re-encrypts every secret under a new key in one transaction, while NerdPoll is stopped, and checks that each decrypts before the new key replaces the old one. The key that recovery codes are checked against is kept, encrypted under the new key, so recovery codes keep working; nothing else is derived from the key. Someone who has the old key can still compute that one, which would let them test guesses against recovery codes in a newer copy of the database; at 80 random bits a code, that is not a practical attack. The old key then opens only backups made before the rotation.
- The API never returns a secret. Forms show only whether one is set. To change a secret, enter a new one. Where a secret is optional (an SSH password, private key, or key passphrase, an AWS external ID, a webhook's or feed's signing secret), **Remove the stored value** takes it out; a required one, such as a community, an SNMPv3 passphrase, or a NerdGram or NetBox token, can only be replaced.
- Secrets are decrypted only in memory, at the moment a scan, a credential test, or a sync needs them.
- The database runs with `secure_delete`, so deleted rows are overwritten. The data folder is mode 0700 and its files 0600.
- [`/api/metrics`](monitoring.md) needs a sign-in or an API token; give Prometheus a viewer token. It holds network, NerdGram connection, and HTTP feed names and counts, and the addresses and names of the certificates crypto scans found, what any viewer sees on Crypto inventory; never a credential, private key, or token.
- The [Prometheus target list](integrations.md#prometheus) needs a sign-in or an API token; give Prometheus a viewer token. It holds what any viewer sees on **Devices**: names, addresses, networks, sites, roles, vendors, and status. It never holds a credential or its name: snmp_exporter keeps its own SNMP settings.
- The [Ansible inventory](integrations.md#ansible) needs a sign-in or an API token; give Ansible a viewer token, kept in an environment variable rather than in the inventory script. It holds what any viewer sees on **Devices**, never a credential or its name: Ansible keeps its own.
- [`backup`](data-and-backups.md#online-backup) writes mode 0600 files to a 0700 folder and never puts the key in them; each backup is in the audit log as `backup.create`. [`verify-backup`](data-and-backups.md#verify-a-backup) decrypts a backup's secrets only in memory, from a private temporary copy it removes, to show that the key opens them, and prints none of them.

Someone who copies the database without the key gets nothing usable. Someone who copies both gets everything, so treat a backup of the data folder like a password vault. For a stronger split, set `NERDPOLL_SECRET_KEY` from a secret store and keep it out of the data folder and its backups.

If the key is lost or replaced without `rotate-key`, NerdPoll still starts and everything that is not a secret still works. A scan, credential test, or sync that needs an unreadable secret stops with a message that says so. Enter each credential's secrets and the NerdGram token again. Users with two-factor sign-in cannot finish signing in until an administrator chooses **Reset 2FA** for them; for the built-in admin, use [NERDPOLL_RESET_ADMIN](install.md#locked-out-of-the-admin-account).

## Accounts

- Passwords are hashed with scrypt (N = 2^15, r = 8, p = 3, one of OWASP's recommended settings) and a random 128-bit salt. The parameters are stored with each hash, so a hash made with older, weaker parameters still works and is replaced with a current one at the user's next sign-in. The policy is in [Users](users.md#passwords).
- TOTP two-factor sign-in, with replay protection: required for the built-in admin, optional for other accounts. The authenticator secret is encrypted like any other secret.
- 10 single-use recovery codes per account, each 80 random bits. They are stored only as HMAC-SHA-256 values under a key derived from the secret key (HKDF-SHA-256, separate from the encryption key, and kept across key rotations), so a copy of the database without the key gives no way to test guesses offline.
- Lockout after 5 failed passwords for 15 minutes, and rate limits per address and per user name. Sign-in errors do not reveal whether a user name exists.
- Sessions are random 256-bit tokens. The database keeps only their SHA-256 hash. They expire when idle and after a maximum age, and are revoked on sign-out, password change, password reset, and disable.
- [API tokens](api.md#api-tokens) are random 256-bit values that start with `np_`, shown once. The database keeps only their SHA-256 hash and their first 11 characters. Making one takes an administrator with two-factor sign-in and a current authenticator code (not a recovery code). Each has a role (viewer, scan, or administrator) and expires after at most 365 days. A token works only while the administrator who made it is enabled and still an administrator, and it can never reach sign-in, profiles, users, or other tokens, so a leaked token cannot make accounts, change passwords, or make more tokens. Every request a token makes that changes something is in the audit log as `token.use`; its reads update its last use, address, and count.
- The first-start admin password is random unless you set one, and must be changed at first sign-in. NerdPoll then deletes `initial-admin-password.txt`. Two-factor setup comes next; until both are done, the server refuses every other request from the built-in admin.

## Single sign-on

[Single sign-on](users.md#single-sign-on) is OpenID Connect's authorization code flow, written on Node's own `fetch` and `crypto`, with no other package.

- **PKCE (S256), state, and nonce** for each sign-in, kept in memory for 10 minutes and used once. A cookie (`HttpOnly`, `SameSite=Lax` so it comes back from the provider, and only on `/api/auth/oidc`) binds the sign-in to the browser that started it; the server keeps only its hash.
- **The ID token is checked** against the provider's published keys with RS256, PS256, ES256, or EdDSA. NerdPoll refuses `none` and shared-secret (HS) algorithms, a key of the wrong type, and a token with another issuer, audience, or nonce, one that has expired (60 seconds of clock skew allowed), and one issued in the future. The key set is fetched again for a key ID it does not know, at most once a minute.
- **The provider must be who it says.** Its discovery document must name the issuer you entered, and every endpoint must be `https://` unless plain HTTP is allowed for single sign-on. NerdPoll follows no redirect, waits 10 seconds at most, and reads at most 1 MB from the provider.
- **Linked by subject.** A user is the provider's issuer and subject, never a name or email, so an account at the provider with the same email as a NerdPoll user cannot take it over. A first sign-in under a name a local user has is refused.
- **The client secret** is encrypted like every stored secret, sent only to the provider's token endpoint, and never returned by the API.
- **What the audit log keeps** of a refused sign-in is the reason, such as `The ID token's signature does not match the provider's keys.`: never the code, a token, or the secret.
- **The session** is NerdPoll's own, as for a password sign-in: `SameSite=Strict`, idle and maximum ages, revoked by **Disabled**.

## The web app

- Every change request must be JSON and must come from the same origin (`Origin` and `Sec-Fetch-Site` checks), so other sites cannot act with your session. The session cookie is `HttpOnly` and `SameSite=Strict`, and `Secure` over HTTPS.
- A strict Content Security Policy allows only NerdPoll's own scripts, styles, fonts, and images. No inline scripts, no third-party content, no framing.
- Over HTTPS (directly, or through a proxy trusted with `NERDPOLL_TRUST_PROXY`), `Strict-Transport-Security: max-age=31536000`, so the browser keeps using HTTPS.
- Other headers: `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Cross-Origin-Opener-Policy` and `Cross-Origin-Resource-Policy: same-origin`, and a `Permissions-Policy` that turns off camera, microphone, location, and payment.
- API responses are `Cache-Control: no-store`.
- Every request body is validated against a strict schema, and unknown fields are refused. Query parameters are validated too.
- Errors shown to users or written to the log never include a secret, a stack trace, or a file path.
- Every configuration change requires the administrator role on the server, not just in the UI.
- The [MCP server](integrations.md#ask-an-assistant-over-mcp) is off until an administrator turns it on. It answers only at `/api/mcp`, behind the same sign-in, role check, and cross-site check as the rest of the API, so a web page cannot reach it through your browser. Every tool reads, never a secret or a stored configuration's text, and none starts a scan or reaches a device. A session is bound to the token or sign-in that opened it, ends after 30 minutes idle, and is recorded in the audit log. What an assistant reads goes to the assistant's model provider: give it a viewer token, and turn the server off if that is not allowed where you work.
- A script that sends an API token in an `Authorization` header is not exposed to cross-site requests: a browser never adds that header by itself. NerdPoll reads only `Bearer np_…` as a token and ignores any other `Authorization` header, so a reverse proxy's own sign-in does not get in the way.

## Discovery

- NerdPoll only reads. SNMP is GET and walk; it never sets a value. Over SSH it runs only read-only `show`, `display`, and `get` commands, and RouterOS `print` commands, chosen for the device's platform. A test checks every command NerdPoll can send against that rule. See [Command sets](discovery.md#command-sets).
- **SSH discovery** (off by default) sends the network's SSH credentials to every target address that answers on port 22 but not SNMP. Something listening on port 22 that is not your device would receive the user name and, for a password credential, the password. Turn it on only for targets you trust, prefer SSH keys (a key is never sent; only a signature is), and give the account read-only rights. A host's key is pinned on the first sign-in like any other SSH connection.
- The [TCP probe](discovery.md#reachability) opens a connection to ports 22, 443, and 830 of each scanned address that answers neither SNMP nor SSH, and closes it as soon as it opens. It sends no data and no credential. An intrusion detection system may report it as a port scan from the NerdPoll machine: tell your security team, or allow the NerdPoll address, before the first scan of a large range.
- A [crypto scan](crypto.md) (off for every network until an administrator allows it, confirming they are authorized to) opens plain TCP connections to 61 ports of each address of that network (more if an administrator chooses the extended list, their own ports, or all ports; the form shows the count and the time first) and sends TLS handshakes (on mail, file, chat, directory, and database ports after asking for STARTTLS, with no login, sender, or query), and on SSH servers reads the algorithms and host keys as `SSH-2.0-NerdPoll_crypto`, ending each connection before login, at a fixed rate an administrator sets. Only if the network also asks for UDP (off by default), it sends the first message of IKE (IKE_SA_INIT and IKEv1 Main Mode, with the Vendor ID `NerdPoll_crypto`) to UDP 500 and 4500 and DTLS ClientHellos to 4433, 3391, and 5684, and stops at the first answer: never IKE_AUTH, so no IKE SA or tunnel is made, though VPN gateways log each as a failed negotiation. It sends no request after a handshake, no client certificate, and no credential: it never tries an SSH login, and it hides nothing: intrusion detection will see a TLS scan from the NerdPoll machine, which is what it is. Tell your security team first and have them allowlist the NerdPoll address rather than turn detection off; [For your security team](crypto.md#for-your-security-team) is written for them. It stores certificates, which are public, and never a private key. Each authorization, revocation, start (a scheduled one marked `scheduled`), and cancel is in the audit log. Crypto scans on a schedule are off until an administrator turns them on, need the same authorization, and stop when it is revoked.
- Address recovery looks up neighbors' names in DNS with the NerdPoll machine's resolver. The query reveals the name to that resolver, and nothing else.
- SSH host keys are pinned on first use. A changed key stops SSH to that device until an administrator chooses **Forget host key**.
- SSH offers modern algorithms first (curve25519 key exchange, Ed25519 and ECDSA host keys, AES-GCM, AES-CTR, and ChaCha20-Poly1305 ciphers, SHA-2 MACs). It still accepts `ssh-rsa` host keys and HMAC-SHA1 when a device offers nothing newer, because many network devices offer only those. It never uses CBC ciphers, 3DES, or SHA-1 key exchange.
- In the SNMPv3 credential form, MD5, SHA-1, and DES are labelled legacy. NerdPoll supports them for older devices, but prefer SHA256 or stronger and AES.
- Neighbor crawling, including OSPF and BGP neighbors and addresses found by ARP or DNS, stays inside the crawl scope (private ranges, IPv4 and IPv6, by default) and never enters an exclusion.
- Scan logs name the credential that was tried, never its secret.
- [gNMI](discovery.md#1-add-credentials) only reads: NerdPoll's gRPC client is built from a service definition that holds only the gNMI `Capabilities` and `Get` calls, so it has no way to send a `Set` or open a `Subscribe`. It uses TLS unless a credential asks for plain text, and always checks the device's certificate, against the credential's CA or the system's trusted roots, for the device's address or the credential's TLS name; nothing turns that check off. The user name and password go as gRPC metadata inside the TLS connection; a client key for mutual TLS is encrypted at rest like any other secret, and is only reported as set. A plain-text credential sends the password unencrypted, and the form says so: use it only on a lab or an isolated management network. A network dials gNMI only when its **Use gNMI** is on, and only its targets, with the credentials it lists; like SSH discovery, that sends each credential to every target that answers the gNMI port, so keep the account read-only.
- [Endpoint collection](discovery.md#endpoints) (off by default, per network) stores the MAC and IP addresses of the hosts on your switches' access ports: people's computers and phones. That can be personal data. Turn it on only where you have a reason to, keep **Endpoint retention** short, and remember that a backup of the data folder holds them too. Turning it off on a network deletes that network's endpoints. Any signed-in user can see them, like the rest of the inventory. Over SNMPv2c, NerdPoll sends `<community>@<vlan>` to a Cisco switch for each access VLAN, so the community goes out once per VLAN, in the clear as all SNMPv2c is; SNMPv3 uses the context `vlan-<vlan>` with the same protection as any other request.
- [Configuration backups](discovery.md#configuration-backups) (off by default, per network) sign in over SSH like SSH neighbor collection and run one read-only command per platform (`show running-config` and the like); a test checks each against the read-only rule. See [Configuration backups](#configuration-backups).
- [Change history](discovery.md#change-history) records names, interfaces, addresses, versions, serial numbers, links, and routing peers, as the inventory shows them. It never holds a credential, an SNMP community, or an SSH host key. Any signed-in user can read it, like the inventory, and the audit log records each CSV export.
- Discovered data goes only to the NerdGram connections, [HTTP feeds](integrations.md#push-the-topology-after-each-scan), [NetBox connections](integrations.md#netbox), and [webhook endpoints](webhooks.md) an administrator configured. NerdPoll sends no telemetry.
- An HTTP feed receives a whole network: every device's name, management address, serial number, and interfaces, with their addresses. Point a feed only at an app you would let read the inventory, over `https://`, with a signing secret the app checks. It never receives a credential, a community, a token, or a host key. Only administrators can add, change, test, send, or delete a feed, and each change is in the audit log with the address's origin only.
- A NetBox connection writes device names, serial numbers, models, interfaces, addresses, VLANs, and cables into NetBox, never a credential, a community, or a host key. Its API token is encrypted, never returned by the API, and never in an error message or the audit log. Give the token a NetBox user of its own with only the [permissions it needs](integrations.md#make-a-token-in-netbox); it is sent only to the address you set, over `https://` unless an administrator allows plain HTTP for that connection, and NerdPoll does not follow a redirect. NerdPoll changes only NetBox objects it created and tagged `nerdpoll`, and deletes a device only when **Delete removed devices** is on and a network's **Remove after** removed it. Only administrators can add, change, test, sync, or delete a connection, and each is in the audit log.
- A webhook delivery holds device names, addresses, and event texts, never a credential, a community, or a host key. Its address is encrypted, since a chat service's webhook address is itself a secret, and neither the API nor an error message or log shows more than its origin. NerdPoll does not follow a redirect, and wants `https://` unless an administrator allows plain HTTP for that endpoint. With a signing secret, each delivery is signed with HMAC-SHA256 over a timestamp and the body, so the endpoint can refuse forged or replayed ones; see [Check the signature](webhooks.md#check-the-signature).

## Configuration backups

A device's configuration holds its secrets: passwords and their hashes, SNMP communities, TACACS+, RADIUS, routing protocol, and IKE keys. NerdPoll treats each backup as a secret.

- **Encrypted at rest** with AES-256-GCM under the key every stored secret uses, bound to its row, and re-encrypted by `rotate-key`. A copy of the database without the key holds no configuration text; the database keeps, beside it, only line and byte counts, how many secrets were masked, and a SHA-256 hash of the masked text, used to tell whether a configuration changed.
- **Masked when shown.** Pages, diffs, and the API return the text with each secret NerdPoll recognizes as `<masked>`. Masking is a set of patterns for the platforms NerdPoll reads, not a guarantee: a secret in a place it does not know, such as a password in a description or a banner, is shown. Any signed-in user can read the masked text, like the rest of the inventory; keep secrets out of free-text fields.
- **Unmasked for administrators only**, from **Download**, after a confirmation. The file is sent with `Cache-Control: no-store`, and each download is in the audit log as `config.download` with the device and the backup, never the text. A viewer and a viewer's API token get `403`.
- **Nowhere else.** Configurations are not in the topology document, HTTP feeds, NerdGram diagrams, NetBox, webhooks, metrics, exports, or the scan log. A change event says how many lines changed, never which.
- **Backups of the data folder** hold the encrypted configurations; the key opens them, so keep the key apart as above.

## Cloud accounts

- NerdPoll reads AWS with the read-only actions listed in [the IAM policy](cloud.md#the-iam-policy), and calls no other action. Give it a user or role with that policy and nothing more; prefer a role with an external ID.
- The AWS secret access key is sent only to AWS, as a SigV4 signature, never in clear. When a role is set, NerdPoll assumes it with AWS STS and signs with the short-lived session, which it keeps in memory only.
- NerdPoll never reads a VPN connection's customer gateway configuration, which holds the tunnels' pre-shared keys: the AWS adapter keeps only the fields it maps, so a pre-shared key is never stored, logged, or returned.
- AWS calls use HTTPS with Node's TLS, through the provider's own endpoints only; a credential has no custom endpoint.
- NerdPoll reads Azure with Azure Resource Graph queries it builds from a fixed list of resource types (see [What NerdPoll reads in Azure](cloud.md#what-nerdpoll-reads-in-azure)). Give its service principal the built-in **Reader** role and nothing more.
- The Azure client secret is sent only to Microsoft Entra ID (`login.microsoftonline.com`), over HTTPS, to get a token for Azure Resource Manager (`management.azure.com`). The token is kept in memory for the scan and never stored. NerdPoll turns off Entra ID's instance discovery, so it contacts no other host.
- Resource Graph returns whole resources, and some hold key material: a VPN connection's shared key, an ExpressRoute authorization or service key, a VM's admin password. The Azure adapter removes every property whose name is a key, secret, or password as each row arrives, so none is stored, returned, or logged; a test checks this.
- A GCP credential is a service account's JSON key file. NerdPoll keeps its email, its project, and its private key (encrypted), and drops every other field, the file's `token_uri` among them. The key signs a token request sent only to `oauth2.googleapis.com`, for the read-only scope `compute.readonly`; reads go only to `compute.googleapis.com`, over HTTPS. The token is kept in memory for the scan and never stored. Give the service account the custom role in [Give NerdPoll a read-only service account](cloud.md#gcp-1-give-nerdpoll-a-read-only-service-account) and nothing more.
- The Compute Engine API returns a VPN tunnel's shared secret (and its hash), a Partner Interconnect pairing key, and a Cloud Router's BGP MD5 keys. The GCP adapter removes them with the same rule as the Azure adapter, as each item arrives; a test checks that none is stored, returned, or logged.

## Distributed nodes

A [cluster](distributed.md) of several NerdPolls exists only when an administrator makes one. Until then no cluster port is open.

- The master's cluster port (TCP 8791 by default) speaks TLS 1.3 only, and every call but the first join needs a certificate that the cluster's own authority signed, for a node that is in the master's list. A node removed on **Cluster** is refused at once: the list decides, not the certificate's expiry. The port serves nothing of the web interface.
- A join token is a random 256-bit secret with the authority's SHA-256 fingerprint. It works for one node within an hour, only its hash is stored, and making one takes an administrator with two-factor sign-in and a current authenticator code, never an API token. The new node checks the fingerprint before it sends anything, so a machine in the middle learns nothing. Wrong tokens are rate limited by address and written to the audit log (`cluster.join_failed`).
- Each node's private key is made on that node and never leaves it. It is stored in `node.json` (mode 0600), encrypted with the node's own encryption key; the authority's key is in the master's database, encrypted like every other secret.
- A slave needs credentials to poll. The master sends it only the ones a job can use (the network's SNMP, SSH, and gNMI credentials, for an address that slave was chosen to poll, or the one you **Test** from it), only over that connection, and only to a node an administrator let in. A slave holds them in memory while it reads the device, writes them to no file, database, or log, and drops them when the job ends or the master cancels it. Cloud credentials never go to a slave. Choose for a network only nodes you trust with its credentials: whoever controls a slave can read what it is given.
- What a slave reads goes back to the master alone, and is stored only there.
- An [HA master](distributed.md#add-an-ha-master) is the one node that is given everything: the whole database and the encryption key, over the same connection, so that it can take over. Only a node that joined with a token made for an HA master gets them, there is one at most, and a slave that asks is refused. It writes the database and the key to its data folder with mode 0600, as the master does. Its stored secrets stay encrypted. Protect it like the master.
- What an HA master or a returning master held before it took a copy is kept in its data folder, as `before-joining.db` or `before-stepping-down.db`, also mode 0600. Delete the file when you no longer need it.
- A backup of a master holds the authority's key, encrypted. A restored copy does not act as a master until an administrator says so on **Cluster**.
- What you do on **Cluster** is in the [audit log](users.md#audit-log), as `cluster.` entries.

## Running it safely

- Keep NerdPoll on `127.0.0.1` (the default) and reach it through a TLS reverse proxy. See [Remote access](configuration.md#remote-access).
- Use the container as shipped: non-root (uid 1001), read-only root file system, all capabilities dropped, `no-new-privileges`.
- Turn on two-factor sign-in for every administrator (the built-in admin always has it), and keep a second administrator account.
- Give NerdPoll read-only device accounts: an SNMPv3 user with a read view, and an SSH account limited to read-only commands (a FortiOS read-only profile, a PAN-OS read-only administrator, a RouterOS `read` group user).
- Prefer SNMPv3 authPriv with SHA256 or stronger and AES. SNMPv2c sends the community in clear text on the wire.
- Give the NerdGram token only the read-write scope it needs, and revoke it in NerdGram if NerdPoll is retired.
- Let only your NerdPoll nodes reach the cluster port, if you use one.
- Review the audit log.
- Back up the data folder, and keep the key apart from it. See [Data and backups](data-and-backups.md).

## Post-quantum readiness

A large quantum computer, if one is built, would break today's **public-key** cryptography: RSA, elliptic-curve key exchange (ECDH, X25519), and elliptic-curve signatures. The risk now is "harvest now, decrypt later": someone records encrypted traffic today and decrypts it once such a computer exists. Symmetric encryption and hashes are only modestly weakened. AES-256 keeps about 128 bits of strength against a quantum attacker, and NIST and the NSA's CNSA 2.0 keep AES-256 and SHA-2 for the post-quantum era. The new standards (ML-KEM, FIPS 203, for key exchange; ML-DSA, FIPS 204, for signatures) replace only the public-key part.

### What NerdPoll uses, and where it stands

| Where | Algorithm | Quantum exposure | Status |
| --- | --- | --- | --- |
| Stored secrets | AES-256-GCM | Low | Post-quantum grade. No change needed. |
| Passwords | scrypt | Low (a hash) | No change needed. |
| Session tokens, recovery codes | 256-bit and 80-bit random values; SHA-256, HMAC-SHA-256 | Low | No change needed. |
| Two-factor codes | TOTP (HMAC-SHA1, the authenticator-app standard), 30-second codes | Low | No change needed. |
| SSH host-key fingerprints | SHA-256 | Low | No change needed. |
| SNMPv3 | HMAC-SHA-2 and AES, keys from passphrases; no key exchange | Low | No change needed. MD5 and DES are the real weakness; avoid them. |
| NerdPoll → NerdGram | HTTPS from Node.js | Key exchange | **Hybrid post-quantum** (`X25519MLKEM768`) when NerdGram's TLS offers it. |
| Browser → NerdPoll | TLS at your reverse proxy | Key exchange | **Your proxy's setting.** See below. |
| NerdPoll → devices over SSH | curve25519, ECDH, Diffie-Hellman | Key exchange | **Not yet.** See [Gaps](#gaps). |

NerdPoll needs Node.js 24.11.0 or later, the first long-term-support release of Node 24, and refuses to start on anything older. Node 24.11 and later ship OpenSSL 3.5, whose TLS client offers the hybrid key exchange `X25519MLKEM768` (X25519 combined with ML-KEM-768) first, by default. A connection is then safe if either X25519 or ML-KEM holds. When the server does not offer it, the connection falls back to X25519, as before. The Docker image uses the same Node.js line, and its smoke test checks the Node.js and OpenSSL versions.

### What you should do

- **Use `https://` for the NerdGram address.** With `http://`, the token and the discovered network travel in clear text, and no key exchange protects them, so an `http://` address is refused unless **Allow plain HTTP for this connection** is ticked, as for HTTP feeds, NetBox, and webhooks. NerdGram's TLS terminator should offer `X25519MLKEM768`; the same proxy advice below applies to it.
- **Turn on hybrid key exchange at your reverse proxy**, so browser sessions (and the session cookie) get it too. Current Chrome, Edge, and Firefox offer `X25519MLKEM768` by default; recent Safari releases do as well.
  - **Caddy** 2.10 or later offers it by default. Nothing to configure.
  - **nginx** linked against OpenSSL 3.5 or later offers it by default (`ssl_ecdh_curve auto`). To set the order yourself, add `ssl_ecdh_curve X25519MLKEM768:X25519:prime256v1;` to the `server` block. Check the OpenSSL version nginx uses with `nginx -V`; a distribution with an older OpenSSL (for example, Ubuntu 24.04 has OpenSSL 3.0) cannot offer it.
  - Keep TLS 1.2 and 1.3 only; the hybrid exchange needs TLS 1.3.
- **Check it.** In Chrome, open DevTools, **Security**: the connection should name `X25519MLKEM768`. From a machine with OpenSSL 3.5, the following connects only if the server offers it:

  ```bash
  openssl s_client -connect nerdpoll.example.com:443 -groups X25519MLKEM768 </dev/null
  ```

- **Keep Node.js current** within the 24 LTS line (or a later LTS), so OpenSSL keeps its post-quantum updates. See [Upgrading](upgrading.md#upgrade-nodejs).

### Gaps

- **SSH to devices.** The SSH library (ssh2) has no post-quantum key exchange, and most network devices do not offer one yet (`mlkem768x25519-sha256`, `sntrup761x25519-sha512`). Discovery sessions are short and run only read-only commands, but they do send the device's SSH password, and SSH discovery sends it to any target that answers on port 22. Prefer SNMPv3 where you can, keep SSH on a management network, and use SSH keys rather than passwords. NerdPoll turns on a post-quantum SSH key exchange when the library and the devices support one.
- **SSH host keys and TLS certificates** are still RSA or elliptic-curve signatures. Forging one needs a quantum computer at the time of the connection, so recorded traffic is not at risk; this waits for ML-DSA certificates and SSH host keys to become available.

## Supply chain

NerdPoll uses a small, fixed set of packages. Dependency install scripts never run. Every package comes from the npm registry with an integrity hash and an allowed license, and CI checks registry signatures. See [Developing](developing.md#technology-stack).

## See also

- [Data and backups](data-and-backups.md)
- [Users, roles, and sign-in](users.md)
- [Configuration](configuration.md)
- [Developing](developing.md)
