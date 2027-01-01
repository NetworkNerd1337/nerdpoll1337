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
- [Network controllers](#network-controllers)
- [Cloud accounts](#cloud-accounts)
- [Distributed nodes](#distributed-nodes)
- [Running it safely](#running-it-safely)
- [Post-quantum readiness](#post-quantum-readiness)
- [Supply chain](#supply-chain)
- [See also](#see-also)

## Stored credentials

### What is encrypted

Every secret below, and every [configuration backup](#configuration-backups), is encrypted with AES-256-GCM before it reaches the database:

- **SNMP:** community strings, and SNMPv3 authentication and privacy passphrases.
- **SSH and gNMI:** passwords, private keys, and their passphrases.
- **Controllers:** API keys of UniFi and Meraki, API tokens of Juniper Mist, client secrets of Aruba Central, and passwords of Catalyst Center.
- **Virtualization:** passwords of vCenter users and secrets of Proxmox VE tokens.
- **Cloud:** AWS secret access keys and external IDs, Azure client secrets, and GCP service account private keys.
- **Outputs:** NerdGram tokens, NetBox API tokens, and the addresses and signing secrets of webhooks and HTTP feeds.
- **AI identification:** the API key of each provider.
- **Sign-in:** authenticator secrets, and the single sign-on client secret.
- **HTTPS:** the private key of NerdPoll's certificate, and of a signing request that waits for one.
- **Cluster:** the private key of the cluster's certificate authority.

Each value has its own random nonce and is bound to its row and column. A value copied to another row or field does not decrypt.

### The key

- The key is `NERDPOLL_SECRET_KEY` if set, otherwise `secret.key` in the data folder, created with mode 0600 on first start.
- It is never logged. It is never sent anywhere, except to the [HA master](#distributed-nodes) of a cluster, if you add one.
- The database holds a check value encrypted under the key. At start, NerdPoll uses it to tell whether it has the key the database was saved with, and warns in its log if not.

### Key rotation

[`rotate-key`](data-and-backups.md#rotate-the-key) re-encrypts every secret under a new key in one transaction, while NerdPoll is stopped. It checks that each secret decrypts before the new key replaces the old one. The old key then opens only backups made before the rotation.

Recovery codes keep working, because the key they are checked against is kept, encrypted under the new key. Nothing else is derived from the encryption key.

Someone who has the old key can still compute that recovery code key. They could then test guesses against recovery codes in a newer copy of the database. At 80 random bits a code, that is not a practical attack.

### How secrets are used and shown

- The API never returns a secret. Forms show only whether one is set. To change a secret, enter a new one.
- **Remove the stored value** takes out an optional credential secret: an SSH or gNMI password, private key, or key passphrase, or an AWS external ID.
- **Remove the stored secret** does the same for a webhook's or feed's signing secret, and for the single sign-on client secret of a public client.
- A required secret can only be replaced. Examples are a community, an SNMPv3 passphrase, and a NerdGram or NetBox token.
- Secrets are decrypted only in memory, at the moment a scan, a credential test, or a sync needs them.
- The database runs with `secure_delete`, so deleted rows are overwritten. The data folder is mode 0700 and its files 0600.

### Metrics, target lists, and inventories

Three outputs are read by other tools. Each needs a sign-in or an API token, so give each tool a viewer token.

| Output | What it holds | What it never holds |
| --- | --- | --- |
| [`/api/metrics`](monitoring.md) | Counts, and the names of networks, NerdGram and NetBox connections, HTTP feeds, and cluster nodes. Also the addresses and names of certificates crypto scans found, which any viewer sees on Crypto inventory. | A credential, private key, or token |
| [Prometheus target list](integrations.md#prometheus) | What any viewer sees on **Devices**: names, addresses, networks, sites, roles, vendors, and status | A credential or its name. snmp_exporter keeps its own SNMP settings. |
| [Ansible inventory](integrations.md#ansible) | What any viewer sees on **Devices** | A credential or its name. Ansible keeps its own. |

Keep Ansible's token in an environment variable, not in the inventory script.

### Backup commands

- [`backup`](data-and-backups.md#online-backup) writes mode 0600 files to a 0700 folder and never puts the key in them. Each backup is in the audit log as `backup.create`.
- [`verify-backup`](data-and-backups.md#verify-a-backup) shows that the key opens a backup's secrets. It decrypts them only in memory, from a private temporary copy it removes, and prints none of them.

### If the database or the key is lost

Someone who copies the database without the key cannot use its secrets. They can read the rest, such as the inventory, networks, and user names, which is not encrypted. Someone who copies both gets everything, so treat a backup of the data folder like a password vault.

For a stronger split, set `NERDPOLL_SECRET_KEY` from a secret store and keep it out of the data folder and its backups.

If the key is lost or replaced without `rotate-key`, NerdPoll still starts and everything that is not a secret still works. A scan, credential test, or sync that needs an unreadable secret stops with a message that says so.

To recover, [enter each secret again](data-and-backups.md#if-the-key-is-lost-or-changed). Users with two-factor sign-in cannot finish signing in until an administrator chooses **Reset 2FA** for them. For the built-in admin, use [NERDPOLL_RESET_ADMIN](install.md#locked-out-of-the-admin-account).

## Accounts

### Passwords and two-factor sign-in

- **Passwords** are hashed with scrypt (N = 2^15, r = 8, p = 3, one of OWASP's recommended settings) and a random 128-bit salt. The policy is in [Users](users.md#passwords).
- **Older hashes** still work, because each hash is stored with its parameters. A weaker one is replaced with a current one at the user's next sign-in.
- **Two-factor sign-in** is TOTP with replay protection. It is required for the built-in admin and optional for other accounts. The authenticator secret is encrypted like any other secret.
- **Recovery codes:** 10 single-use codes per account, each 80 random bits, stored only as HMAC-SHA-256 values.
- **The recovery code key** is derived from the secret key with HKDF-SHA-256. It is separate from the encryption key and kept across key rotations. A copy of the database without the key gives no way to test guesses offline.
- **Lockout:** an account locks for 15 minutes after 5 failed passwords. Rate limits also apply per address and per user name.
- **Sign-in errors** do not reveal whether a user name exists.
- **The first-start admin password** is random unless you set one, and must be changed at first sign-in. NerdPoll then deletes `initial-admin-password.txt`. Two-factor setup comes next. Until both are done, the server refuses every other request from the built-in admin.

### Sessions

Sessions are random 256-bit tokens, and the database keeps only their SHA-256 hash. They expire when idle and after a maximum age. Sign-out, a password change, a password reset, and disabling the account revoke them.

### API tokens

[API tokens](api.md#api-tokens) are random 256-bit values that start with `np_`, shown once.

- **Stored:** only the token's SHA-256 hash and its first 11 characters.
- **Making one** takes an administrator with two-factor sign-in and a current authenticator code, not a recovery code.
- **Limits:** each has a role (viewer, scan, or administrator) and expires after at most 365 days. It works only while the administrator who made it is enabled and still an administrator.
- **Out of reach:** a token can never reach sign-in, profiles, users, or other tokens. A leaked token cannot make accounts, change passwords, or make more tokens.
- **Recorded:** every request a token makes that changes something is in the audit log as `token.use`. Its reads update its last use, address, and count.

## Single sign-on

[Single sign-on](users.md#single-sign-on) is OpenID Connect's authorization code flow, written on Node's own `fetch` and `crypto`, with no other package.

### Each sign-in

- **PKCE (S256), state, and nonce** are made for each sign-in, kept in memory for 10 minutes, and used once.
- **A cookie** binds the sign-in to the browser that started it. The server keeps only its hash. The cookie is `HttpOnly`, applies only on `/api/auth/oidc`, and is `SameSite=Lax` so it comes back from the provider.
- **The session** is NerdPoll's own, as for a password sign-in: `SameSite=Strict`, idle and maximum ages, revoked by **Disabled**.
- **What the audit log keeps** of a refused sign-in is the reason. It never keeps the code, a token, or the secret. A reason reads like `The ID token's signature does not match the provider's keys.`

### The ID token

**The ID token is checked** against the provider's published keys with RS256, PS256, ES256, or EdDSA. NerdPoll refuses:

- `none` and shared-secret (HS) algorithms;
- a key of the wrong type;
- a token with another issuer, audience, or nonce;
- a token that has expired (60 seconds of clock skew allowed), or one issued in the future.

NerdPoll fetches the key set again for a key ID it does not know, at most once a minute.

### The provider

- **The provider must be who it says.** Its discovery document must name the issuer you entered. Every endpoint must be `https://` unless plain HTTP is allowed for single sign-on.
- **Limits:** NerdPoll follows no redirect, waits 10 seconds at most, and reads at most 1 MB from the provider.
- **Linked by subject.** A user is the provider's issuer and subject, never a name or email. An account at the provider with the same email as a NerdPoll user cannot take it over. A first sign-in under a name a local user has is refused.
- **The client secret** is encrypted like every stored secret, sent only to the provider's token endpoint, and never returned by the API.

## The web app

### HTTPS

NerdPoll runs on plain HTTP until an administrator generates or uploads a certificate. From then on the web interface, the API, and MCP take HTTPS only. See [HTTPS](https.md).

- **No way around it:** over plain HTTP, a page moves to `https://`, and every API and MCP request is refused. NerdPoll never falls back to HTTP by itself, not even with an expired certificate.
- **If the private key cannot be read** at start, NerdPoll stops with a message. It does not start on HTTP instead.
- **Protocols:** TLS 1.2 and 1.3. TLS 1.3 offers the post-quantum key exchange `X25519MLKEM768`.
- **A generated certificate** encrypts as well as any other. Nobody vouches for it, so compare the SHA-256 fingerprint the first time. It is no CA, so trusting it does not let NerdPoll vouch for other servers. Its key is made here, stored encrypted, and never shown.
- **A signing request** holds no secret. Its private key is made here, stored encrypted, and never shown or downloaded. NerdPoll takes a certificate for it only when both have the same public key. The key is deleted with the request, or becomes the certificate's.
- **Sessions** from before end when HTTPS is turned on or off.
- **A token sent over plain HTTP** has already crossed the network when NerdPoll refuses it. Make a new one if that network is not yours.
- **Who can change it:** administrators, and scripts with an administrator's token. No MCP tool can. Every change is in the audit log as `https.generate`, `https.renew`, `https.auto_renew`, `https.on`, `https.off`, `https.replace`, `https.request`, `https.request_delete`, `https.certificate_delete`, `https.trust`, or `https.distrust`.
- **`NERDPOLL_HTTPS=off`** turns it off from outside the app. Whoever can set it can restart NerdPoll on this machine anyway.

### Requests

- **Cross-site requests:** every change request must be JSON and must come from the same origin (`Origin` and `Sec-Fetch-Site` checks). Other sites cannot act with your session.
- **The session cookie** is `HttpOnly` and `SameSite=Strict`, and `Secure` over HTTPS. With HTTPS in NerdPoll it is a `__Host-` cookie, which only this host can set.
- **Roles:** every configuration change requires the administrator role on the server, not just in the UI. The one exception is MIB files, which an [operator](users.md#roles) can also import, replace, and delete.
- **Validation:** every request body is validated against a strict schema, and unknown fields are refused. Query parameters are validated too.
- **Errors** shown to users or written to the log never include a secret, a stack trace, or a file path.
- **API tokens:** a script that sends one in an `Authorization` header is not exposed to cross-site requests, because a browser never adds that header by itself.
- **Other `Authorization` headers:** NerdPoll reads only `Bearer np_…` as a token and ignores the rest. A reverse proxy's own sign-in does not get in the way.

### Response headers

| Header | Value and effect |
| --- | --- |
| Content Security Policy | Only NerdPoll's own scripts, styles, fonts, and images. No inline scripts, no third-party content, no framing. |
| `Strict-Transport-Security: max-age=31536000` | The browser keeps using HTTPS. Sent through an HTTPS proxy trusted with `NERDPOLL_TRUST_PROXY`. Not sent with [HTTPS in NerdPoll](https.md): it would lock you out if you turned HTTPS off, and NerdPoll moves pages to HTTPS itself. |
| `X-Content-Type-Options: nosniff` | The browser does not guess content types. |
| `Referrer-Policy: no-referrer` | Links tell other sites nothing about the page. |
| `X-Frame-Options: DENY` | No page can be framed. |
| `Cross-Origin-Opener-Policy` and `Cross-Origin-Resource-Policy: same-origin` | Keeps NerdPoll's pages and files apart from other origins. |
| `Permissions-Policy` | Turns off camera, microphone, location, and payment. |
| `Cache-Control: no-store` | On every API response. |

### MCP server

The [MCP server](mcp.md) is off until an administrator turns it on.

- **Access:** it answers only at `/api/mcp`, behind the same sign-in, role check, and cross-site check as the rest of the API. A web page cannot reach it through your browser.
- **Read-only by default:** a tool that changes something works only after an administrator allows changes, and only for a scan or admin token.
- **Same checks:** a tool is a route of the API, called as the same caller. It can do nothing the token could not do itself.
- **No secrets:** no tool takes or gives a credential, a token, or an output's address. A stored configuration is read with its secrets masked.
- **Kept for people:** no tool allows crypto scans, moves the addresses they cover, or changes who has access. See [What no tool does](mcp.md#what-no-tool-does).
- **Text from devices:** a device's name or banner could try to steer an assistant. The server tells the assistant to treat it as data. That lowers the risk but does not remove it, so allow changes only when you need them.
- **Targets carry credentials:** a scan offers a network's credentials to every address in its targets. An assistant with an admin token and changes allowed can set those targets. Read them before you agree.
- **Sessions:** a session is bound to the token or sign-in that opened it, ends after 30 minutes idle, and is recorded in the audit log. So is each call that changes something.
- **Where the data goes:** what an assistant reads goes to the assistant's model provider. Give it a viewer token, and turn the server off if that is not allowed where you work.

### AI identification

[AI identification](ai.md) is off until an administrator turns it on. While it is off, nothing goes to any model.

- **One place:** questions go only to the provider an administrator set up. NerdPoll follows no redirect to another address.
- **Leaving your network:** a cloud provider needs a recorded confirmation first. So does an Ollama model that runs in Ollama's cloud.
- **What is sent:** clues about one host from the inventory and the crypto inventory, with its address masked. VLAN names and port descriptions go only when chosen. Never a credential, a network's name, or a configuration. **See what is sent** shows the exact text. See [What is sent](ai.md#what-is-sent).
- **Keys:** encrypted like every other secret, sent only to their own provider, and never returned or logged.
- **Text from hosts:** a certificate or banner could try to steer the model. The model has no tools and changes nothing. Its answer must fit a fixed form, and a person accepts it before it counts.
- **Plain HTTP** to another computer needs a choice of its own. The clues, and a key if you set one, cross the network unencrypted.
- **Local servers:** Ollama has no sign-in. Allow only NerdPoll to reach it. See [Ollama on another computer](ai.md#ollama-on-another-computer).

## Discovery

### What NerdPoll sends to devices

Discovery only reads. The one thing NerdPoll ever changes on a device is a [polling agent](#polling-agents) that an administrator installs, updates, or removes.

- **SNMP** is GET and walk; it never sets a value.
- **SSH** runs only read-only `show`, `display`, and `get` commands, and RouterOS `print` commands, chosen for the device's platform. A test checks every command NerdPoll can send against that rule. See [Command sets](discovery.md#command-sets). The exceptions only print too:
  - On FortiOS, `diagnose lldprx neighbor details` and `diagnose lldp rx neighbor details` list LLDP neighbors.
  - On RouterOS, a [configuration backup](#configuration-backups) uses `/export terse`.
- **gNMI** uses only the `Capabilities` and `Get` calls. See [gNMI](#gnmi).
- **Scan logs** name the credential that was tried, never its secret.

### SNMP

In the SNMPv3 credential form, MD5, SHA-1, and DES are labelled legacy. NerdPoll supports them for older devices, but prefer SHA256 or stronger and AES.

### SSH

- **Host keys** are pinned on first use. A changed key stops SSH to that device until an administrator chooses **Forget host key**.
- **Modern algorithms come first:** curve25519 key exchange, Ed25519 and ECDSA host keys, AES-GCM, AES-CTR, and ChaCha20-Poly1305 ciphers, and SHA-2 MACs.
- **Accepted when a device offers nothing newer:** `ssh-rsa` host keys and HMAC-SHA1, because many network devices offer only those.
- **Never used:** CBC ciphers, 3DES, or SHA-1 key exchange.

**SSH discovery** (off by default) sends the network's SSH credentials to every target address that answers on port 22 but not SNMP. Something listening on port 22 that is not your device would receive the user name and, for a password credential, the password.

- Turn it on only for targets you trust.
- Prefer SSH keys. A key is never sent; only a signature is.
- Give the account read-only rights.

A host's key is pinned on the first sign-in like any other SSH connection.

### TCP probe

The [TCP probe](discovery.md#reachability) opens a connection to ports 22, 443, and 830 of each scanned address that answers neither SNMP nor SSH. It closes the connection as soon as it opens, and sends no data and no credential.

An intrusion detection system may report it as a port scan from the NerdPoll machine. Tell your security team, or allow the NerdPoll address, before the first scan of a large range.

### gNMI

[gNMI](discovery.md#1-add-credentials) only reads. NerdPoll's gRPC client is built from a service definition that holds only the gNMI `Capabilities` and `Get` calls. It has no way to send a `Set` or open a `Subscribe`.

- **Certificates:** a TLS connection always checks the device's certificate; nothing turns that check off. It is checked against the credential's CA or the system's trusted roots, for the device's address or the credential's TLS name.
- **Credentials:** the user name and password go as gRPC metadata inside the TLS connection. A client key for mutual TLS is encrypted at rest like any other secret, and is only reported as set.
- **Plain text:** gNMI uses TLS unless a credential asks for plain text. Such a credential sends the password unencrypted, and the form says so. Use it only on a lab or an isolated management network.
- **Which devices:** a network dials gNMI only when its **Use gNMI** is on, and only its targets, with the credentials it lists. Like SSH discovery, that sends each credential to every target that answers the gNMI port, so keep the account read-only.

### Neighbor crawling and DNS

- Crawling stays inside the crawl scope (private ranges, IPv4 and IPv6, by default) and never enters an exclusion. That includes OSPF and BGP neighbors, and addresses found by ARP or DNS.
- Address recovery looks up neighbors' names in DNS with the NerdPoll machine's resolver. The query reveals the name to that resolver, and nothing else.

### Crypto scans

A [crypto scan](crypto.md) is off for every network until an administrator allows it, confirming they are authorized to. It hides nothing: intrusion detection will see a TLS scan from the NerdPoll machine.

Tell your security team first. Have them allowlist the NerdPoll address rather than turn detection off. [For your security team](crypto.md#for-your-security-team) is written for them.

**Over TCP**, at a fixed rate an administrator sets, a scan:

- opens plain connections to 61 ports of each address of that network. It tries more if an administrator chooses the extended list, their own ports, or all ports. The form shows the count and the time first;
- sends TLS handshakes. On mail, file, chat, directory, and database ports it asks for STARTTLS first, with no login, sender, or query;
- reads the algorithms and host keys of SSH servers as `SSH-2.0-NerdPoll_crypto`, and ends each connection before login.

**Over UDP**, only if the network also asks for it (off by default), a scan:

- sends the first message of IKE, with the Vendor ID `NerdPoll_crypto`: IKE_SA_INIT to UDP 500 and 4500, and IKEv1 Main Mode to UDP 500;
- sends DTLS ClientHellos to 4433, 3391, and 5684;
- opens QUIC on 443 and 853, up to the server's certificate, and never finishes the handshake;
- stops at the first answer. It never sends IKE_AUTH, so no IKE SA or tunnel is made, though VPN gateways log each as a failed negotiation.

**It never sends** a request after a handshake, a client certificate, or a credential, and it never tries an SSH login.

**It stores** certificates, which are public, and never a private key.

**The audit log** records each authorization, revocation, start (a scheduled one marked `scheduled`), and cancel.

**Scheduled crypto scans** are off until an administrator turns them on. They need the same authorization, and stop when it is revoked.

### Device messages

[Device messages](discovery.md#device-messages) are off by default, as a whole and for each network. While on, NerdPoll takes SNMP traps and syslog over UDP, on ports an administrator chose.

- **Anyone who reaches the port can send one, with any source address.** NerdPoll never believes a message. All it can do is start a scan of a device NerdPoll scans anyway, with the credentials of its network, to the address NerdPoll already has.
- **How often:** at most once in 5 minutes for each device, or as you set it. NerdPoll looks at no more than 1,000 messages a second, and drops the rest.
- **Not kept:** the text of a message, its values, and its SNMP community. NerdPoll does not log them either. A scan's log says only what the message was about, such as `link`.
- **No answer:** NerdPoll sends nothing back.
- **Who can reach it:** let only your devices reach the two ports, with a firewall. The community in a trap goes over the network in the clear, so use one for traps that opens nothing else.

### Endpoint collection

[Endpoint collection](discovery.md#endpoints) (off by default, per network) stores the MAC and IP addresses of the hosts on your switches' access ports: people's computers and phones. That can be personal data.

- Turn it on only where you have a reason to, and keep **Endpoint retention** short.
- A backup of the data folder holds endpoints too.
- Turning it off on a network deletes that network's endpoints.
- Any signed-in user can see them, like the rest of the inventory.

**On the wire:** over SNMPv2c, NerdPoll sends `<community>@<vlan>` to a Cisco switch for each access VLAN. The community goes out once per VLAN, in the clear as all SNMPv2c is. SNMPv3 uses the context `vlan-<vlan>` with the same protection as any other request.

### Change history

[Change history](discovery.md#change-history) records names, interfaces, addresses, versions, serial numbers, links, and routing peers, as the inventory shows them. It never holds a credential, an SNMP community, or an SSH host key. Any signed-in user can read it, like the inventory, and the audit log records each CSV export.

### Where discovered data goes

Discovered data goes only where an administrator set it up:

- **Outputs:** NerdGram connections, [HTTP feeds](integrations.md#push-the-topology-after-each-scan), [NetBox connections](integrations.md#netbox), and [webhook endpoints](webhooks.md).
- **[AI identification](#ai-identification)**, when on, sends clues about unknown hosts to the provider you chose.
- **Readers:** an assistant on the [MCP server](#mcp-server), or a tool with an API token, reads what you let it.
- **A [cluster](#distributed-nodes):** the HA master holds a copy.

NerdPoll sends no telemetry.

#### HTTP feeds

- **Sent:** a whole network, with every device's name, management address, serial number, and interfaces, with their addresses.
- **Never sent:** a credential, a community, a token, or a host key.
- **Where to point one:** only at an app you would let read the inventory, over `https://`, with a signing secret the app checks.
- **Who:** only administrators can add, change, test, send, or delete a feed. Each change is in the audit log with the address's origin only.

#### NetBox connections

- **Written to NetBox:** device names, serial numbers, models, interfaces, addresses, VLANs, and cables. Never a credential, a community, or a host key.
- **The API token** is encrypted, never returned by the API, and never in an error message or the audit log. Give it a NetBox user of its own with only the [permissions it needs](integrations.md#make-a-token-in-netbox).
- **Where the token goes:** only to the address you set, over `https://` unless an administrator allows plain HTTP for that connection. NerdPoll does not follow a redirect.
- **What NerdPoll changes:** only NetBox objects it created and tagged `nerdpoll`. It deletes a device only when **Delete removed devices** is on and a network's **Remove after** removed it.
- **Who:** only administrators can add, change, test, sync, or delete a connection, and each is in the audit log.

#### Webhooks

- **Sent:** device names, addresses, and event texts. Never a credential, a community, or a host key.
- **The address** is encrypted, since a chat service's webhook address is itself a secret. Neither the API nor an error message or log shows more than its origin.
- **Transport:** NerdPoll does not follow a redirect, and wants `https://` unless an administrator allows plain HTTP for that endpoint.
- **Signing:** with a signing secret, each delivery is signed with HMAC-SHA256 over a timestamp and the body. The endpoint can then refuse forged or replayed ones. See [Check the signature](webhooks.md#check-the-signature).

## Configuration backups

[Configuration backups](discovery.md#configuration-backups) (off by default, per network) sign in over SSH like SSH neighbor collection. They run one read-only command per platform (`show running-config` and the like), and a test checks each against the read-only rule.

A device's configuration holds its secrets: passwords and their hashes, SNMP communities, TACACS+, RADIUS, routing protocol, and IKE keys. NerdPoll treats each backup as a secret.

- **Encrypted at rest** with AES-256-GCM under the key every stored secret uses, bound to its row, and re-encrypted by `rotate-key`. A copy of the database without the key holds no configuration text.
- **Stored beside it, unencrypted:** only line and byte counts, how many secrets were masked, and a SHA-256 hash of the masked text. The hash tells whether a configuration changed.
- **Masked when shown.** Pages, diffs, and the API return the text with each secret NerdPoll recognizes as `<masked>`. Any signed-in user can read the masked text, like the rest of the inventory.
- **Masking is not a guarantee.** It is a set of patterns for the platforms NerdPoll reads. A secret in a place it does not know, such as a password in a description or a banner, is shown. Keep secrets out of free-text fields.
- **Unmasked for administrators only**, from **Download**, after a confirmation. The file is sent with `Cache-Control: no-store`. A viewer and a viewer's API token get `403`.
- **Each download is recorded** in the audit log as `config.download` with the device and the backup, never the text.
- **Nowhere else.** Configurations are not in the topology document, HTTP feeds, NerdGram diagrams, NetBox, webhooks, metrics, exports, or the scan log. A change event says how many lines changed, never which.
- **Backups of the data folder** hold the encrypted configurations. The key opens them, so keep the key [apart](#if-the-database-or-the-key-is-lost).

## Network controllers

NerdPoll reads [UniFi, Meraki, Juniper Mist, Aruba Central, and Catalyst Center](controllers.md) with an API key, a token, an API client, or a user.

- **Access:** only `GET` calls, from the fixed lists for [UniFi](controllers.md#the-calls-nerdpoll-makes-to-unifi), [Meraki](controllers.md#the-calls-nerdpoll-makes-to-meraki), [Juniper Mist](controllers.md#the-calls-nerdpoll-makes-to-mist), [Aruba Central](controllers.md#the-calls-nerdpoll-makes-to-aruba-central), and [Catalyst Center](controllers.md#the-calls-nerdpoll-makes-to-catalyst-center). Aruba Central and Catalyst Center give a token for one `POST` that signs in, and that is the only `POST`.
- **Rights:** give NerdPoll read-only access:
  - Meraki: the key of a read-only administrator.
  - Mist: a token with the access level Observer.
  - Aruba Central: a client of a user who can only view.
  - Catalyst Center: a user with OBSERVER-ROLE.
- **Where the secret goes:** only to the address in the credential, over HTTPS, after its certificate is checked. For Aruba Central, it goes to HPE's sign-in at `sso.common.cloud.hpe.com` instead. NerdPoll follows no redirect and no link to another host. A changed address needs the secret again.
- **What is dropped:** a UniFi console's answers hold the keys its devices use with it. NerdPoll takes only the fields it stores. None of those keys is stored, logged, or returned.
- **Offline machines:** Meraki, Juniper Mist, and Aruba Central networks need the internet. UniFi and Catalyst Center networks need only the console or the server.

## Virtualization hosts

NerdPoll reads [VMware vCenter and Proxmox VE](virtualization.md) with a user or an API token.

- **Access:** only `GET` calls, from the fixed lists for [vCenter](virtualization.md#the-calls-nerdpoll-makes-to-vcenter) and [Proxmox VE](virtualization.md#the-calls-nerdpoll-makes-to-proxmox-ve). vCenter gives a session for one `POST` that signs in, and that is the only `POST`.
- **Rights:** give the vCenter user the role Read-only, and the Proxmox VE user and token the role PVEAuditor.
- **Where the secret goes:** only to the address in the credential, over HTTPS, after its certificate is checked. A changed address needs the secret again.
- **What is dropped:** a virtual machine's settings can hold passwords and keys. NerdPoll takes only the fields it stores.

## Cloud accounts

### AWS

- **Access:** NerdPoll uses only the read-only actions listed in [the IAM policy](cloud.md#the-iam-policy), and calls no other action. Give it a user or role with that policy and nothing more; prefer a role with an external ID.
- **The secret access key** signs requests to AWS. Only AWS receives the SigV4 signature, and the key is never sent in clear.
- **With a role:** when a role is set, NerdPoll assumes it with AWS STS and signs with the short-lived session, which it keeps in memory only.
- **Where requests go:** over HTTPS with Node's TLS, through the provider's own endpoints only. A credential has no custom endpoint.
- **Pre-shared keys:** a VPN connection's customer gateway configuration holds the tunnels' pre-shared keys, and NerdPoll never reads it. The AWS adapter keeps only the fields it maps, so a pre-shared key is never stored, logged, or returned.

### Azure

- **Access:** NerdPoll reads Azure with Azure Resource Graph queries it builds from a fixed list of resource types (see [What NerdPoll reads in Azure](cloud.md#what-nerdpoll-reads-in-azure)). Give its service principal the built-in **Reader** role and nothing more.
- **The client secret** is sent only to Microsoft Entra ID, over HTTPS, to get a token for Azure Resource Manager. The hosts depend on the credential's cloud:
  - Azure: `login.microsoftonline.com` and `management.azure.com`.
  - Azure Government: `login.microsoftonline.us` and `management.usgovcloudapi.net`.
  - Azure China: `login.partner.microsoftonline.cn` and `management.chinacloudapi.cn`.
- **No other host:** a credential cannot name one, and its cloud changes only with the secret entered again. NerdPoll also turns off Entra ID's instance discovery.
- **The token** is kept in memory for the scan and never stored.
- **Key material:** Resource Graph returns whole resources. Some hold a VPN connection's shared key, an ExpressRoute authorization or service key, or a VM's admin password.
- **What is removed:** the Azure adapter removes every property whose name is a key, secret, or password as each row arrives. None is stored, returned, or logged; a test checks this.

### GCP

- **Access:** give the service account the custom role in [Give NerdPoll a read-only service account](cloud.md#gcp-1-give-nerdpoll-a-read-only-service-account) and nothing more.
- **The credential** is a service account's JSON key file. NerdPoll keeps its email, its project, and its private key (encrypted), and drops every other field, the file's `token_uri` among them.
- **Where requests go:** the key signs a token request sent only to `oauth2.googleapis.com`, for the read-only scope `compute.readonly`. Reads go only to `compute.googleapis.com`, over HTTPS.
- **The token** is kept in memory for the scan and never stored.
- **Key material:** the Compute Engine API returns a VPN tunnel's shared secret (and its hash), a Partner Interconnect pairing key, and a Cloud Router's BGP MD5 keys.
- **What is removed:** the GCP adapter removes them with the same rule as the Azure adapter, as each item arrives. A test checks that none is stored, returned, or logged.

## Distributed nodes

A [cluster](distributed.md) of several NerdPolls exists only when an administrator makes one. Until then no cluster port is open. What you do on **Cluster** is in the [audit log](users.md#audit-log), as `cluster.` entries.

### The cluster port

- The master's cluster port (TCP 8791 by default) speaks TLS 1.3 only. It serves nothing of the web interface.
- Every call but the first join needs a certificate that the cluster's own authority signed, for a node that is in the master's list.
- A node removed on **Cluster** is refused at once: the list decides, not the certificate's expiry.

### Joining

- **A join token** is a random 256-bit secret with the authority's SHA-256 fingerprint. It works for one node within an hour, and only its hash is stored.
- **Making one** takes an administrator with two-factor sign-in and a current authenticator code, never an API token.
- **The new node checks the fingerprint** before it sends anything, so a machine in the middle learns nothing.
- **Wrong tokens** are rate limited by address and written to the audit log (`cluster.join_failed`).

### Private keys

- Each node's private key is made on that node and never leaves it. It is stored in `node.json` (mode 0600), encrypted with the node's own encryption key.
- The authority's key is in the master's database, encrypted like every other secret. A backup of a master holds it too, encrypted.
- A restored copy does not act as a master until an administrator says so on **Cluster**.

### What a slave gets

A slave needs credentials to poll. The master sends it only the ones a job can use:

- the network's SNMP, SSH, and gNMI credentials, for an address that slave was chosen to poll;
- the credential you **Test** from it.

They go only over the cluster connection, and only to a node an administrator let in. Cloud credentials never go to a slave.

A slave holds them in memory while it reads the device, and writes them to no file, database, or log. It drops them when the job ends or the master cancels it. What a slave reads goes back to the master alone, and is stored only there.

Choose for a network only nodes you trust with its credentials: whoever controls a slave can read what it is given.

### Polling agents

A [polling agent](agent.md) on a switch is a slave, with the same limits. It opens no port, and its data folder holds only its certificate, its key, and how it stands.

Installing one is the only case where NerdPoll changes a network device:

- **Who:** an administrator signed in with two-factor sign-in, with a fresh code for each installation, update, and removal. An API token cannot, and no [MCP](#mcp-server) tool exists for it.
- **What:** NerdPoll shows every command before it sends one. It sends nothing when the switch would now need other commands than those.
- **With which account:** an SSH credential you choose each time. Keep it apart from the read-only one that polls, and delete it afterwards if you like.
- **Host key:** pinned at the first check, as for all [SSH](#ssh).
- **The join token** stands in the switch's configuration. It works once, for an hour, and is worth nothing after that. The log shows `<join token>` in its place.
- **Signatures:** the agent is not signed by Cisco. A switch that checks signatures refuses it unless you let NerdPoll turn that check off, which applies to every application on the switch.

Each step is in the [audit log](users.md#cluster), as `agent.` entries.

### What an HA master gets

An [HA master](distributed.md#add-an-ha-master) is the one node that is given everything, so that it can take over: the whole database and the encryption key, over the same connection.

- Only a node that joined with a token made for an HA master gets them. There is one at most, and a slave that asks is refused.
- It writes the database and the key to its data folder with mode 0600, as the master does. Its stored secrets stay encrypted. Protect it like the master.
- What either master held before it took a copy stays in its data folder, as `before-joining.db` or `before-stepping-down.db`, also mode 0600. Delete the file when you no longer need it.

## Running it safely

- Turn on [HTTPS](https.md) before other machines reach NerdPoll. Or keep it on `127.0.0.1` (the default) behind a TLS [reverse proxy](configuration.md#remote-access).
- Keep the key of your own CA off this server. NerdPoll needs only the CA's certificate.
- Use the container as shipped: non-root (uid 1001), read-only root file system, all capabilities dropped, `no-new-privileges`.
- Turn on two-factor sign-in for every administrator (the built-in admin always has it), and keep a second administrator account.
- Give NerdPoll read-only device accounts:
  - an SNMPv3 user with a read view;
  - an SSH account limited to read-only commands, such as a FortiOS read-only profile, a PAN-OS read-only administrator, or a RouterOS `read` group user.
- Prefer SNMPv3 authPriv with SHA256 or stronger and AES. SNMPv2c sends the community in clear text on the wire.
- Give the NerdGram token only the read-write scope it needs, and revoke it in NerdGram if NerdPoll is retired.
- Let only your NerdPoll nodes reach the cluster port, if you use one.
- Review the audit log.
- Back up the data folder, and keep the key apart from it. See [Data and backups](data-and-backups.md).

## Post-quantum readiness

A large quantum computer, if one is built, would break today's **public-key** cryptography: RSA, elliptic-curve key exchange (ECDH, X25519), and elliptic-curve signatures. The risk now is "harvest now, decrypt later": someone records encrypted traffic today and decrypts it once such a computer exists.

Symmetric encryption and hashes are only modestly weakened. AES-256 keeps about 128 bits of strength against a quantum attacker. NIST and the NSA's CNSA 2.0 keep AES-256 and SHA-2 for the post-quantum era.

The new standards replace only the public-key part: ML-KEM (FIPS 203) for key exchange, and ML-DSA (FIPS 204) for signatures.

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
| Browser → NerdPoll, with [HTTPS](https.md) on | TLS 1.3 from Node.js | Key exchange | **Hybrid post-quantum** (`X25519MLKEM768`) when the browser offers it. |
| Browser → your reverse proxy | TLS at the proxy | Key exchange | **Your proxy's setting.** See below. |
| NerdPoll's certificate | RSA or elliptic curve | Signature | Browsers take no post-quantum certificates yet. A signature cannot be harvested to decrypt later. |
| NerdPoll → devices over SSH | curve25519, ECDH, Diffie-Hellman | Key exchange | **Not yet.** See [Gaps](#gaps). |

NerdPoll needs Node.js 24.11.0 or later, the first long-term-support release of Node 24, and refuses to start on anything older. Node 24.11 and later ship OpenSSL 3.5. The Docker image uses the same Node.js line, and its smoke test checks the Node.js and OpenSSL versions.

By default, OpenSSL 3.5's TLS client offers the hybrid key exchange `X25519MLKEM768` first. It combines X25519 with ML-KEM-768, so a connection is safe if either one holds. When the server does not offer it, the connection falls back to X25519, as before.

### What you should do

- **Use `https://` for the NerdGram address.** With `http://`, the token and the discovered network travel in clear text, and no key exchange protects them. NerdPoll refuses an `http://` address unless **Allow plain HTTP for this connection** is ticked, as for HTTP feeds, NetBox, and webhooks.
- **Turn on hybrid key exchange at NerdGram's TLS terminator.** It should offer `X25519MLKEM768`; the proxy advice below applies to it too.
- **Turn on hybrid key exchange at your reverse proxy**, if you use one, so browser sessions (and the session cookie) get it too. Current Chrome, Edge, and Firefox offer `X25519MLKEM768` by default; recent Safari releases do as well.
  - **Caddy** 2.10 or later offers it by default. Nothing to configure.
  - **nginx** linked against OpenSSL 3.5 or later offers it by default (`ssl_ecdh_curve auto`). To set the order yourself, add `ssl_ecdh_curve X25519MLKEM768:X25519:prime256v1;` to the `server` block.
  - **An older OpenSSL** cannot offer it. Ubuntu 24.04, for example, has OpenSSL 3.0. Check the version nginx uses with `nginx -V`.
  - Keep TLS 1.2 and 1.3 only. The hybrid exchange needs TLS 1.3.
- **Check it.** In Chrome, open DevTools, **Security**: the connection should name `X25519MLKEM768`. From a machine with OpenSSL 3.5, the following connects only if the server offers it:

  ```bash
  openssl s_client -connect nerdpoll.example.com:443 -groups X25519MLKEM768 </dev/null
  ```

- **Keep Node.js current** within the 24 LTS line (or a later LTS), so OpenSSL keeps its post-quantum updates. See [Upgrading](upgrading.md#upgrade-nodejs).

### Gaps

**SSH to devices.** NerdPoll offers the hybrid key exchange `mlkem768x25519-sha256` first. Most network devices do not have it yet, so the connection falls back to X25519, ECDH, or Diffie-Hellman. A device that offers only `sntrup761x25519-sha512` as its post-quantum choice falls back too.

Discovery sessions are short and run only read-only commands, but they do send the device's SSH password. SSH discovery sends it to any target that answers on port 22. Until your devices have a post-quantum key exchange:

- prefer SNMPv3 where you can;
- keep SSH on a management network;
- use SSH keys rather than passwords.

**SSH host keys and TLS certificates** are still RSA or elliptic-curve signatures. Forging one needs a quantum computer at the time of the connection, so recorded traffic is not at risk. This waits for ML-DSA certificates and SSH host keys to become available.

## Supply chain

NerdPoll uses a small, fixed set of packages. Dependency install scripts never run. Every package comes from the npm registry with an integrity hash and an allowed license, and CI checks registry signatures. See [Developing](developing.md#technology-stack).

## See also

- [HTTPS](https.md)
- [Data and backups](data-and-backups.md)
- [Users, roles, and sign-in](users.md)
- [Configuration](configuration.md)
- [Developing](developing.md)
