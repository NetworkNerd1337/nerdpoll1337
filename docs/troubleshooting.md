# Troubleshooting

Problems you may meet when starting NerdPoll, signing in, scanning, or sending diagrams to NerdGram, and what to do about each. Messages are quoted as NerdPoll shows them.

[Back to the documentation index](README.md)

## Contents

- [Where to look first](#where-to-look-first)
- [Starting NerdPoll](#starting-nerdpoll)
  - [The image does not build](#the-image-does-not-build)
  - [Other lines at start](#other-lines-at-start)
  - [I cannot find the admin password](#i-cannot-find-the-admin-password)
- [Signing in](#signing-in)
  - [Passwords and codes](#passwords-and-codes)
  - [Sessions](#sessions)
  - [Single sign-on](#single-sign-on)
- [HTTPS](#https)
- [Behind a reverse proxy](#behind-a-reverse-proxy)
- [Scans](#scans)
  - [A scan finds no devices](#a-scan-finds-no-devices)
  - [Some devices are missing](#some-devices-are-missing)
  - [Scan messages](#scan-messages)
  - [SSH neighbor collection](#ssh-neighbor-collection)
  - [gNMI](#gnmi)
  - [A scan waits or does not start](#a-scan-waits-or-does-not-start)
  - [Device messages](#device-messages)
  - [Controller scans](#controller-scans)
  - [AWS scans](#aws-scans)
  - [Azure scans](#azure-scans)
  - [GCP scans](#gcp-scans)
- [Credentials](#credentials)
- [NerdGram](#nerdgram)
- [NetBox](#netbox)
- [Cluster](#cluster)
  - [A node does not join](#a-node-does-not-join)
  - [A node has a problem](#a-node-has-a-problem)
  - [The HA master](#the-ha-master)
- [Report a problem](#report-a-problem)
- [See also](#see-also)

## Where to look first

- **The scan log.** Open **Scans** and choose the run. Every address that answered, every credential that failed, and every SSH attempt is there. See [Scan details](features.md#scan-details).
- **The server log.** With systemd, `journalctl -u nerdpoll`; with Docker, `docker compose logs nerdpoll`. It is short by design: the detail of a scan is in its own log. See [Logging](configuration.md#logging).
- **The audit log.** Administrators see who signed in, failed to sign in, changed what, and started which scan. See [Audit log](users.md#audit-log).
- **The health check.** `curl http://127.0.0.1:8790/api/health` answers `{"ok":true,...}` when the server is up. With [HTTPS](https.md) on, use `curl -k https://127.0.0.1:8790/api/health`.

## Starting NerdPoll

When NerdPoll cannot start it logs `NerdPoll1337 could not start` with the reason, and exits with status 1. When the HTTP port cannot be opened, the line is `The HTTP server failed` instead.

| Message | Cause | Fix |
| --- | --- | --- |
| `listen EADDRINUSE: address already in use 127.0.0.1:8790` (after `The HTTP server failed`) | Another program, or another copy of NerdPoll, uses the port. | Find it with `sudo ss -ltnp 'sport = :8790'` and stop it, or set `PORT` to a free port. In Docker, change the left side of the `ports` mapping instead. |
| `The data directory is not writable. A bind mount must be owned by uid 1001 ...` | Docker uses a host folder that uid 1001 does not own. | Run `sudo chown -R 1001:1001` on that folder, or use the named volume. See [A folder on the host](install.md#a-folder-on-the-host-instead-of-the-volume). |
| `The data directory is not writable by the user running NerdPoll. ...` | Node.js: the service account does not own the folder. | Give it ownership, or set `NERDPOLL_DATA_DIR` to a folder it owns. |
| `NERDPOLL_ADMIN_PASSWORD is not allowed: ...` | The password you set for the built-in admin does not meet the [password rules](users.md#passwords). The message says which rule. | Choose another, or unset the variable to get a random one. |
| `Configuration value ... must be a whole number from ... to ...` | A numeric variable such as `PORT` or `NERDPOLL_SESSION_IDLE_MINUTES` is out of range. | Correct it. See [Environment variables](configuration.md#environment-variables). |
| `This database was changed by a newer NerdPoll (migration <n>; this version knows up to <m>) ...` | A newer NerdPoll has run on this data folder: this one is a rollback, or an old image or checkout. It changed nothing. | Start the newer version again, or [roll back](upgrading.md#roll-back) by restoring the backup made before the upgrade. |
| `NERDPOLL_SECRET_KEY must be 32 bytes, written as 64 hex characters or base64. ...` or `secret.key in the data folder must be 32 bytes, ...` | The key the message names is not 64 hex characters or base64 of 32 bytes. | Check for a missing character or stray quotes. Do not generate a new key unless you accept losing stored secrets. See [The encryption key](data-and-backups.md#the-encryption-key). |
| `A key rotation was interrupted: secret.key.new is in the data folder. ...` | The machine stopped during `rotate-key`. | Run `rotate-key` again. Do not delete `secret.key.new`. See [If a rotation stops part-way](data-and-backups.md#if-a-rotation-stops-part-way). |

### The image does not build

- **Symptom:** a [build from a checkout](install.md#build-the-image-from-a-checkout) stops with `the --mount option requires BuildKit`, after `buildx Docker CLI plugin not found: falling back to the classic builder`.
- **Cause:** the `docker buildx` plugin is missing.
- **Fix:** run the [published image](install.md#the-published-image) with `docker compose up -d`, which needs no build, or install the plugin. It comes with Docker Desktop, and on Ubuntu and Debian it is the `docker-buildx-plugin` package.

### Other lines at start

| Line | What it means | What to do |
| --- | --- | --- |
| `ExperimentalWarning: SQLite is an experimental feature` | Node's notice about the built-in `node:sqlite` module, not an error. | Nothing. |
| `Resuming scans left by the last shutdown` (and `Resuming crypto scans left by the last shutdown`) | NerdPoll stopped while scans ran or waited. They go on where they left off. | Nothing. See [When NerdPoll restarts during a scan](discovery.md#when-nerdpoll-restarts-during-a-scan). |
| `Created a new secret key.` on a machine that already had data | NerdPoll did not find `secret.key` and `NERDPOLL_SECRET_KEY` is not set, so stored secrets will not decrypt. | Stop NerdPoll and restore the key before going further. See [Restore](data-and-backups.md#restore). |

### I cannot find the admin password

The first start writes it to `initial-admin-password.txt` in the data folder, unless you set `NERDPOLL_ADMIN_PASSWORD`.

- **Docker:** `docker compose exec nerdpoll cat /data/initial-admin-password.txt`.
- **Node.js:** `cat data/initial-admin-password.txt`, or the same file in `NERDPOLL_DATA_DIR`.

The file is written once. If it is gone and you never signed in, reset the account. See [Locked out of the admin account](install.md#locked-out-of-the-admin-account).

## Signing in

### Passwords and codes

| Message or symptom | Cause | Fix |
| --- | --- | --- |
| `Sign-in failed. Check the username and password, or ask an administrator.` | The user name or password is wrong, the account is disabled, or it is locked after 5 failed attempts. NerdPoll does not say which, on purpose. | Check both. A lock ends after 15 minutes, or an administrator chooses **Unlock** on the Users page. |
| `Too many sign-in attempts. Wait a minute and try again.` | More than 20 attempts a minute from your address, or 10 for one user name. | Wait a minute. |
| `That code did not work. Try the current code from your authenticator app.` | The clock on your phone is wrong, as codes depend on the time, or the code was already used. | Set the clock automatically, and use the next code. |
| `Too many wrong codes. Enter your username and password again.` or `The sign-in expired. ...` | 5 wrong codes, or 5 minutes between the password and the code. | Start again. |
| Lost the authenticator | | Use one of your recovery codes in place of the code. Without one, an administrator chooses **Reset 2FA** for you. For the built-in admin, see [Locked out](install.md#locked-out-of-the-admin-account). |
| `Change your password to continue.` | The first sign-in of the built-in admin, or an administrator set a password for you (**Must change password**). | Choose a new password. |
| `Set up two-factor sign-in to continue. The built-in admin must use it.` | The built-in admin has not set it up yet: its first sign-in, or after **Reset 2FA** or `NERDPOLL_RESET_ADMIN`. | Sign in to the web app and follow **Set up two-factor sign-in**. |

### Sessions

| Symptom | Cause | Fix |
| --- | --- | --- |
| Signed out often | Sessions end after 30 minutes without activity and 12 hours in any case. A password change or reset also signs out other sessions. | Change the times with `NERDPOLL_SESSION_IDLE_MINUTES` and `NERDPOLL_SESSION_MAX_HOURS`. |
| The sign-in page comes back after signing in | The browser did not keep the session cookie. This happens when `NERDPOLL_COOKIE_SECURE=true` and you open NerdPoll over plain HTTP from another machine. | Use [HTTPS](https.md), or leave the setting at `auto`. |

### Single sign-on

The sign-in page says why a sign-in through the provider was refused. The audit log has more, as `auth.oidc_failed`.

| Message | Cause | Fix |
| --- | --- | --- |
| `The identity provider did not sign you in. ...` | The provider refused the sign-in. | Check that the person is assigned to NerdPoll there. |
| `NerdPoll could not reach the identity provider. ...` | The provider is down, or NerdPoll cannot reach its address. | Choose **Test** under **Users** › **Single sign-on**, and check the **Issuer**. |
| `You are signed in at the identity provider, but in no group that may use NerdPoll. ...` | None of the person's groups is listed, or the provider sends no groups claim. | Check the [groups and the groups claim](users.md#single-sign-on-fields). |
| `A NerdPoll user already has your user name and is not linked to single sign-on. ...` | A local account has the same name. | Rename or remove that account. |
| `Single sign-on did not work: NerdPoll could not confirm who you are. ...` | A check of the sign-in failed. | Read the reason in the audit log. |
| `That single sign-on took too long or was already used. Start again.` | More than 10 minutes at the provider, or another browser. | Start again. |
| `Your NerdPoll account is disabled. ...` | An administrator disabled it in NerdPoll. | Turn it back on under **Users**. |
| `Sign in with <button name>: password sign-in is only for the built-in admin.` | **Only the built-in admin signs in with a password** is on. | Use the provider's button. |

## HTTPS

| Message or symptom | Cause | Fix |
| --- | --- | --- |
| The page does not open at `https://` | HTTPS is not on, or the browser asks another port. | Try `http://` with the same port. See [HTTPS](https.md#how-it-works). |
| A script or MCP client gets `403` with the code `https_required` | HTTPS is on, and the client's address starts with `http://`. | Change it to `https://`. See [Change what connects to NerdPoll](https.md#change-what-connects-to-nerdpoll). |
| The browser says the connection is not private | NerdPoll generated the certificate itself, this computer does not trust your CA, the name is not in the certificate, or it has expired. | See [When something is wrong](https.md#when-something-is-wrong). |
| `unable to verify the first certificate`, or `unable to get local issuer certificate` | The client does not know your CA, or the certificate NerdPoll generated. | Give it that certificate: `--cacert` for `curl`, `NODE_EXTRA_CA_CERTS` for Node.js, `ca_file` for Prometheus. |
| You cannot get in over HTTPS at all | The certificate does not suit any browser you have. | Start with `NERDPOLL_HTTPS=off`. See [If you cannot get in over HTTPS](https.md#if-you-cannot-get-in-over-https). |
| A changed variable, such as `NERDPOLL_HTTPS=off`, does nothing in Docker | The container was restarted, and kept its old settings. Or `compose.yaml` does not pass the variable on. | Run `docker compose up -d`. See [Restart NerdPoll](install.md#with-docker-compose). |
| NerdPoll stops at start and names the HTTPS private key | The encryption key is not the one the key was stored with. | Bring back the right [encryption key](data-and-backups.md#if-the-key-is-lost-or-changed), or start with `NERDPOLL_HTTPS=off` and upload or generate a certificate again. |

The upload's own messages are in [When something is wrong](https.md#when-something-is-wrong).

## Behind a reverse proxy

| Message or symptom | Cause | Fix |
| --- | --- | --- |
| `Cross-site requests are not allowed.` on every change | The browser's `Origin` does not match the host NerdPoll sees. | Pass the original host to NerdPoll (`proxy_set_header Host $http_host;` in nginx). Set `NERDPOLL_TRUST_PROXY=1` when the proxy sets `X-Forwarded-Host`. See [Remote access](configuration.md#remote-access). |
| Audit log and rate limits show the proxy's address for everyone | NerdPoll does not trust the proxy's headers. | Set `NERDPOLL_TRUST_PROXY` to the number of proxies in front of NerdPoll, usually `1`. |
| `The request body is too large.` when importing a MIB | A MIB file can be up to 8 MB. | Check that it is a MIB. The largest vendor MIBs are a few MB. |
| A MIB **Can't be read** | The file is damaged, or is not written as the standard says. The review names the line. | Look at that line, or download the file again from the vendor. The other files import without it. |
| **Some names missing** beside a MIB | Its names depend on another MIB, which NerdPoll names there. | Import that MIB. The names complete by themselves. See [Import MIBs](discovery.md#import-mibs). |
| A MIB or CBOM import fails with the proxy's own error, such as `413` | The proxy allows less than NerdPoll: 3 MB for most MIBs, 12 MB for the largest, and 20 MB for an imported CBOM. | Raise `client_max_body_size` in nginx. |
| `502`, with a text that names `https://` | HTTPS is on in NerdPoll, and the proxy still connects over plain HTTP. | Point the proxy at `https://`. See [Behind a reverse proxy](https.md#behind-a-reverse-proxy). |
| `502 Bad Gateway` from the proxy | NerdPoll is not running, or listens on another address or port than the proxy expects. | Try the health check from the proxy's machine. |

## Scans

### A scan finds no devices

The scan completes and its log ends with `Done: 0 devices answered, 0 new.` Addresses that do not answer SNMP at all are not logged one by one. A quiet log usually means nothing answered in time.

Check, in order:

1. **The device answers SNMP from this machine.** SNMP uses UDP port 161. Check firewalls on the way, the device's SNMP access list, and that its SNMP agent is on. A tool such as `snmpget`, run with the same credential from the machine (or container host) that runs NerdPoll, tells you quickly.
2. **The credential.** Use **Test** on the Credentials page against one device you know. A wrong SNMPv2c community gets no answer at all, so it looks the same as a firewall. A wrong SNMPv3 user or passphrase usually gets an error in the log.
3. **The network has the credential.** A network only tries the credentials selected on it.
4. **The targets.** Open the network: under **Targets** the form counts the addresses and names any line it cannot read. An exclusion may cover the device, or a host name may resolve to an address you did not expect.
5. **Timing.** Slow devices, or devices across a WAN, may need a longer **SNMP timeout** or more **Retries** on the network. See [SNMP](discovery.md#snmp).
6. **Docker.** The container must be able to reach the devices. It uses Docker's bridge network, so routes and firewalls of the host apply. Any rule on the devices must allow the host's address, not the container's.

### Some devices are missing

| Symptom | Cause | Fix |
| --- | --- | --- |
| The log says `same device as ..., already polled at ...` | The [same device answers at two addresses](#the-same-device-at-two-addresses). NerdPoll records it once. | Nothing. |
| A neighbor is not in the inventory | Crawling is off, or the neighbor is outside its limits. | See [Neighbors not followed](#neighbors-not-followed). |
| `The targets add up to ... addresses. One network can scan at most 65536.` | The network has too many addresses. | Split the targets into more networks. |
| A device is marked **unreachable** | A known device did not answer, and its address was part of this scan. It is not removed. | Work through [the checks above](#a-scan-finds-no-devices). |
| A device is marked **no management access** | It answered the [TCP probe](discovery.md#reachability), but neither SNMP nor SSH. | See [No management access](#no-management-access). |

#### The same device at two addresses

NerdPoll records each device once. It compares, in order:

1. the management address;
2. the serial number and sysObjectID;
3. the sysName and sysObjectID.

A device read over SSH alone has no sysObjectID. NerdPoll compares its serial number, then its name.

#### Neighbors not followed

Crawling is off by default. When it is on, it stays inside the **Crawl scope** (private ranges when empty), stops after **Hops from the targets**, and never enters an exclusion.

The scan log names each neighbor it skipped and why:

- **Outside the scope:** `not following 2 neighbors outside the crawl scope: ...`. Add the block to **Crawl scope** to follow them.
- **Excluded:** `not following 1 excluded neighbor: ...`. Exclusions always win.
- **No address:** `reports no management address, is not in the ARP table, and does not resolve.`

When a neighbor reports no management address, NerdPoll looks for it in the polling device's ARP table by its MAC, then in DNS by its name. The last message means that both failed. Do one of these:

- Add a DNS record for the neighbor.
- Make sure the polling device has it in its ARP table, and that LLDP advertises the chassis MAC.

#### No management access

The device is up, so look at what changed on it: the SNMP community or SNMPv3 user, the SNMP and SSH access lists, or a firewall between NerdPoll and the device.

**TCP** on its page lists the ports that answered. If only `refused` answers appear and the device may be down, a firewall in the path may be rejecting for it.

### Scan messages

| Message in the scan log | Cause | Fix |
| --- | --- | --- |
| `<address>: SNMP with <credential> failed: ...` | The device answered with an error for that credential. NerdPoll tries the next one. | With SNMPv3, check the user name, the authentication and privacy protocols, and both passphrases against the device. |
| `DES privacy is turned off in this Node.js build. ...` | The credential uses SNMPv3 DES privacy, which Node.js 17 and later do not load by default. | Change the device and the credential to AES. If you cannot, start NerdPoll with `NODE_OPTIONS=--openssl-legacy-provider`. |
| `<name>: the name did not resolve, or every address it resolves to is excluded.` | A host-name target did not resolve on the NerdPoll machine, or all its addresses are in the exclusions. | Check DNS there (in Docker, inside the container), and the exclusions. |
| `<name>: resolves to <a>, <b>; trying each until one answers.` | The name has more than one address. NerdPoll tries them in turn, IPv4 first, and stops at the first that answers. | Nothing. |
| `<name>: none of its addresses answered.` | No address the name resolves to answered SNMP (or SSH, with SSH discovery on). | Work through [the checks above](#a-scan-finds-no-devices). |
| `Scan failed: ... The network has no SNMP credential. Add one, or turn on SSH discovery or gNMI with a credential.` | The network has nothing to poll with. | Edit the network and select at least one SNMP credential, or turn on SSH discovery or gNMI. |
| `Scan failed: ... A stored secret cannot be decrypted with the current secret key. ...` | The encryption key changed. | Restore the key, or enter the secret again. See [The encryption key](data-and-backups.md#the-encryption-key). |
| `<address>: not following <n> neighbors outside the crawl scope: ...` or `<address>: not following <n> excluded neighbors: ...` | The crawl's limits. | See [Neighbors not followed](#neighbors-not-followed). |
| `NerdPoll stopped while this scan was running.` | Shown by scans from before NerdPoll resumed scans after a restart. | Run it again. |
| `The network's targets, exclusions, or crawl settings changed while NerdPoll was stopped, so the scan starts again from the first address.` | The scan resumed after a restart, but its checkpoint was for other targets. | Nothing. It scans the new targets in full. |
| `The network was deleted.` | The network was deleted before its queued scan started. | Nothing. |

### SSH neighbor collection

SSH runs only when the network asks for it, with one of these:

- **SSH neighbors for SNMP devices** set to **When SNMP finds no neighbors** or **Always, in addition to SNMP**. See [SSH neighbor collection](discovery.md#ssh-neighbor-collection).
- **Poll devices that do not answer SNMP over SSH** ticked. See [SSH discovery](discovery.md#ssh-discovery).

An address where nothing listens on port 22 is skipped without a log line.

| Message in the scan log | Cause | Fix |
| --- | --- | --- |
| `The device presented a different SSH host key than the one stored. ...` | The device's key changed, or something else answers at its address. NerdPoll stops using SSH with this device until you act. | See [A changed SSH host key](#a-changed-ssh-host-key). |
| `SSH with <credential> failed: ... All configured authentication methods failed` | Wrong user name, password, or key, or the account is not allowed SSH. | Test the credential on the Credentials page. |
| `SSH with <credential> failed: ... ECONNREFUSED` or a timeout | SSH (TCP port 22) is closed or filtered on the way. | Turn SSH on, or open the port. |
| `The command did not finish in 20 seconds.` | The device was slow to answer a command, or the account landed in a menu or a pager. | Give the account a plain command prompt. |
| `SSH with <credential> (<platform> commands) found 0 neighbors.` | The sign-in worked, but the output had no neighbors NerdPoll recognises. | Check that CDP or LLDP runs on the device, and that the [commands](discovery.md#command-sets) are valid on its platform. |
| `<address>: signed in over SSH with <credential>, but no version command (show version, display version, show system info, get system status, /system resource print) names a network operating system NerdPoll knows. Skipped.` | SSH discovery reached something NerdPoll cannot read, such as a server. | Exclude the address, or ignore the line. |
| `<address>: no SNMP answer; signed in over SSH with <credential> and read it with the <platform> commands.` | SSH discovery polled a device that does not answer SNMP. | Give it SNMP for a fuller poll if you can. |

#### A changed SSH host key

The device's page has a banner with the time NerdPoll first saw the other key. Check, in this order:

1. Was the device replaced, reinstalled, or given a new key? Ask who works on it.
2. Did its serial number or OS version change too? Look at **History** on its page.
3. Does another device answer at the address, after an address was given out twice?
4. Compare the key's fingerprint with the one the device shows on its console.

If the change is expected, choose **Forget host key** on the device's page. The next scan stores the new key. If it is not, someone may be between NerdPoll and the device: do not forget the key.

### gNMI

These appear in the scan log, and as the result of **Test** on a gNMI credential.

| Message | Cause | Fix |
| --- | --- | --- |
| `Nothing answers gNMI at <address>:<port>: the connection was refused.` | gNMI is off, or listens on another port. | [Turn on gNMI](discovery.md#turn-on-gnmi), and check the port. 9339, 57400, and 6030 are common. |
| `No gNMI answer from <address>:<port> within <n> seconds.` | A firewall, or a slow device. | Open the port from NerdPoll to the device. |
| `The TLS handshake with <address>:<port> failed: ...` | The device's certificate is not trusted or names something else, or the device does not serve gNMI over TLS. | Check the CA certificate and the TLS name on the credential. |
| `<address>:<port> refused the user name or password: ...` or `... does not let this user read over gNMI: ...` | The credential is wrong, or the account has no gNMI access. | Check both on the device. |

### A scan waits or does not start

| Symptom | Cause | Fix |
| --- | --- | --- |
| The scan stays **Queued** | At most **Scans at the same time** (2 by default) run at once; others wait. | Raise it in **Settings & outputs**, up to 8. |
| Starting a scan shows an older run | The network is already scanning. NerdPoll shows that run instead of starting a second. | Wait for it, or cancel it. |
| Scheduled scans do not run | The schedule is off, or the scheduler is. It checks every 30 seconds. | Check that the network's schedule is on and has a next run time, and that `NERDPOLL_SCHEDULER` is not `off`. |
| `Starting a scan needs an administrator.` | Viewers can start and cancel scans only when an administrator allows it. | Turn on **Let viewers (non-admin users) start and cancel scans** in **Settings & outputs**. |

### Device messages

A device sent a trap or a syslog message, and no scan came. **Settings & outputs** › **Device messages** counts what arrives. See [Device messages](discovery.md#device-messages).

| What the card says | Cause | Fix |
| --- | --- | --- |
| Every count stays 0 | Nothing arrives. | Check the address and the port on the device, the firewall, and in Docker that the port is published with `/udp`. |
| **Not from a device here** goes up | The address it came from is no device's, or two devices have it. Or its network does not use device messages. | Compare the address the card names with the device's addresses. Set the source interface on the device, or tick the option on the network. |
| The same, with the address of a router or of Docker | A NAT is on the way. | Send past it. Docker Desktop always does this: run NerdPoll on Linux, or with Node.js. |
| **About something else** goes up | The message says nothing that NerdPoll reads, or the trap is encrypted or an inform. | See [What starts a scan](discovery.md#what-starts-a-scan). |
| **About a change** goes up, and there is no scan yet | NerdPoll waits 15 seconds, and 5 minutes between two scans of a device. | Wait, or lower **Minutes between two scans of a device**. |
| **Not listening**: `NerdPoll may not open a port below 1024.` | NerdPoll does not run as root. | Keep the port above 1023, and [send the usual port on to it](discovery.md#the-usual-ports). |
| **Not listening**: `Another program has it.` | A syslog or trap server runs on the same machine. | Choose another port. |

### Controller scans

These are the scans of [network controllers](controllers.md): UniFi, Meraki, Juniper Mist, Aruba Central, and Catalyst Center. **Test** on the credential lists what it can read. A site or organization that cannot be read keeps the devices found there before. The scan fails only when none can be read.

| Message | Cause | Fix |
| --- | --- | --- |
| `<host> refused the API key (HTTP 401).`<br>The same with `the API token`, `the API client`, or `the user` | It is wrong, or was revoked. For Meraki, Mist, and Aruba Central, the **Region** can also be another one than the account's. | Check the region, then make a new one and edit the credential. |
| `<host> does not let the API key read this (HTTP 403).` | The account behind the key has no access to that site or organization, or API access is off for the Meraki organization. | Give it read access, or name only the sites it can read on the network. |
| `This release of Catalyst Center does not say which site a device is in, ...` | It is older than 2.3.7.6, or the user may not read the sites. | NerdPoll reads every device, without its site. Update Catalyst Center to have them. |
| `Catalyst Center does not give the wired hosts. ...` | It is older than 2.3.7. | The same. |
| `Central does not give the ... of some devices.` | Aruba Central has none for that device, often one that is offline. | Nothing, unless it stays while the device is online. |
| `<host>: its certificate is not trusted (...)` | The console or server made its own certificate. | Paste it into the credential. See [The console's certificate](controllers.md#the-consoles-certificate). |
| `<host>: its certificate is for another name.` | The address in the credential is not in the certificate. | Enter a name from the certificate under **TLS name**. |
| `<host> redirects (HTTP 302), and NerdPoll does not follow redirects ...` | The address is not the console's own. | Enter the console's own address, without a path. |
| `<host> did not answer in JSON. Check the address.` | Something else answers there, such as a sign-in page. | The same. |
| `the key sees no such site` | The name on the network is not a site's name, or the key cannot see it. | Compare it with the list **Test** shows. |
| `... the console does not give this key its port details ...` | The console refused the calls its own pages use. | NerdPoll stores the devices and port states without labels, neighbors, and hosts. See [the calls NerdPoll makes](controllers.md#the-calls-nerdpoll-makes-to-unifi). |
| `<host> still says to slow down (HTTP 429).` | Other programs use up the dashboard's limit for the organization. | Scan at another time, or less often. |

### Virtualization scans

These are the scans of [VMware vCenter and Proxmox VE](virtualization.md). The messages above about the certificate, the address, and the sign-in mean the same here.

| Message or symptom | Cause | Fix |
| --- | --- | --- |
| `... It needs vCenter 8.0 Update 1 or later.` | The vCenter is older, and has no such API. | Update vCenter, or poll the ESXi hosts over SNMP. |
| `<datacenter>: the user cannot read the host <id>.` | The user has no rights on that host. | Give it the role **Read-only** higher up, with **Propagate to children**. |
| `<node>: the token may not ask the guest agent, ...` | The role PVEAuditor does not allow it in Proxmox VE 8. | See [Addresses of virtual machines](virtualization.md#addresses-of-virtual-machines). |
| The Proxmox VE scan finds nodes and no virtual machines | The token has no rights of its own. | Give the role PVEAuditor on `/` to the token, not only to its user. |
| A virtual machine has no IP address | VMware Tools or the guest agent is not running in it. | Install it. See [Addresses of virtual machines](virtualization.md#addresses-of-virtual-machines). |
| A host has no link to its switch | The switch's network does not collect endpoints, was not scanned since, or several switches learned the address. | See [Links to switch ports](virtualization.md#links-to-switch-ports). |

### AWS scans

**Test** on the credential checks sign-in alone. A region that cannot be read keeps the resources found there before. The scan fails only when no region can be read.

| Message | Cause | Fix |
| --- | --- | --- |
| `AWS sign-in failed: InvalidClientTokenId: ...` | The access key ID is wrong or deleted. | Edit the credential and enter it again. |
| `SignatureDoesNotMatch` | The secret access key is wrong. | Edit the credential and enter it again. |
| `AWS sign-in failed: AccessDenied: ... sts:AssumeRole ...` | The key may not assume the role, or the role's trust policy wants another external ID. | See [Give NerdPoll read-only access](cloud.md#1-give-nerdpoll-read-only-access). |
| `<region>: could not be read: UnauthorizedOperation: ...` | The policy lacks an action NerdPoll calls, or a service control policy denies the region. | Attach the whole [IAM policy](cloud.md#the-iam-policy). |
| `AuthFailure` or `OptInRequired` | Usually, the region is not enabled for the account. | Enable it, or remove the region from the network. |

### Azure scans

| Message | Cause | Fix |
| --- | --- | --- |
| `Azure sign-in failed: ... AADSTS7000215: Invalid client secret provided.` | The client secret is wrong, or you entered the secret's ID instead of its value. | Add a new secret to the app registration and edit the credential. |
| `AADSTS7000222` | The client secret has expired. | The same. |
| `AADSTS700016: Application ... was not found` | The application (client) ID is wrong, or the app is in another tenant. | Correct the credential. |
| `AADSTS90002: Tenant ... not found` | The directory (tenant) ID is wrong. | Correct the credential. |
| `The credential can read no subscription.` | The service principal has no role on any subscription. | Give it **Reader**: see [Give NerdPoll the Reader role](cloud.md#azure-1-give-nerdpoll-the-reader-role). A new role assignment can take a few minutes to apply. |
| `<subscription>: could not be read: the credential cannot see this subscription.` | A subscription you listed is not one the principal can read. | Check the ID, or give the principal Reader there. |
| `AuthorizationFailed` | The principal can list the subscription, but not query it. | Give it Reader there. |
| `RateLimiting` | Resource Graph throttles each principal. NerdPoll waits and retries. | If it still fails, scan less often or split the subscriptions across networks. |

If a hub connection to a Virtual WAN hub is missing, see [Virtual WAN hubs](cloud.md#virtual-wan-hubs).

### GCP scans

| Message | Cause | Fix |
| --- | --- | --- |
| `secrets.secret: This is not a service account key ...` | You pasted another kind of file: a user's credentials (`authorized_user`) or a workload identity federation file (`external_account`). | Create a key for a service account. See [Give NerdPoll a read-only service account](cloud.md#gcp-1-give-nerdpoll-a-read-only-service-account). |
| `GCP sign-in failed: invalid_grant: Invalid JWT Signature.` | The key was deleted or disabled in GCP, or the service account was. | Create a new key and paste it into the credential. |
| `invalid_grant: Invalid grant: account not found` | The service account itself is gone. | Create a service account and a key for it. |
| `<project>: could not be read: PERMISSION_DENIED: Required 'compute....' permission ...` | The service account has no role in that project, or its role lacks the permission named. | Bind the custom role in that project. A new binding can take a few minutes to apply. |
| `PERMISSION_DENIED: Compute Engine API has not been used in project ... or it is disabled.` | The Compute Engine API is off in that project. | Enable it, or remove the project from the network: a project without it has no VPC networks. |
| `NOT_FOUND` or `INVALID_ARGUMENT` for a project | Usually, the project ID is wrong. | Enter the ID, such as `example-project`, not the project's name or number. |
| `RESOURCE_EXHAUSTED` | Compute Engine throttles each project. NerdPoll waits and retries three times. | If it still fails, scan less often. |
| A Cloud Router's BGP session shows no state, or **Disabled** | Google reported no session for that peer, because it is turned off or not set up yet. | Bring both sides up. The next scan then shows **Established**. |

## Credentials

| Message or symptom | Cause | Fix |
| --- | --- | --- |
| **Test** says `No SNMP answer. Check the address, the credential, the device's SNMP access list, and any firewall on UDP 161.` | The device did not answer. The test uses port 161, a 3 second timeout, and one retry. | As in [A scan finds no devices](#a-scan-finds-no-devices). |
| **Test** of an SSH credential fails with a host key message | The test checks against the key stored for that device, if any, and never stores one. | Use **Forget host key** on the device if the change is expected. |
| A field shows **Set** and no value | That is by design. NerdPoll never shows a stored secret. | Enter a new value to change it. |
| Viewers see no details | Viewers see only the name, kind, and description of each credential. | Nothing. |

## NerdGram

The connection's status on **Settings & outputs** and the result of **Test** name the problem. The full list of messages and fixes is in [When a sync fails](nerdgram.md#when-a-sync-fails). The most common:

| Message or symptom | Cause | Fix |
| --- | --- | --- |
| `Could not reach NerdGram at ...` | The end of the message says why, such as `nothing listens there`. In Docker, `127.0.0.1` is the container itself. | See [Why NerdGram cannot be reached](nerdgram.md#why-nerdgram-cannot-be-reached). |
| **Open in NerdGram** opens a page the browser cannot find | The connection uses an address only NerdPoll knows, such as a container name. | Fill in [Address for links](nerdgram.md#links-when-the-addresses-differ). |
| `NerdGram answered 401` | The token is wrong or revoked. | Enter a new token. |
| `NerdGram answered 403` | The token is read-only, or NerdGram does not accept the host name NerdPoll used. | Use a read-write token, or add the host name to `NERDGRAM_ALLOWED_HOSTS`. |
| `NerdGram answered 409` | A diagram that you drew by hand already uses that path. | Rename or move it in NerdGram, or choose another **Folder in NerdGram**. |
| `Skipped: no devices discovered yet.` | The network has no devices yet. | Run a scan first. |
| No diagram after a scan | Automatic sync is off, or the scan did not complete. Failed and cancelled scans are not sent. | Turn on **Send a network's diagram after each completed scan** on the connection. |

## NetBox

The report of **Test**, **Dry run**, or **Sync now**, and the connection's last sync on **Settings & outputs**, name the problem. The full list is in [NetBox troubleshooting](integrations.md#troubleshooting) and [Conflicts](integrations.md#conflicts). The most common:

| Message or symptom | Cause | Fix |
| --- | --- | --- |
| `NetBox answered 403 to …` | NetBox does not know the token, the token is not write enabled, or its user lacks a permission. | See [Make a token in NetBox](integrations.md#make-a-token-in-netbox). |
| `Could not reach NetBox at ...` | Wrong address, NetBox down, or a certificate NerdPoll does not trust. | Check the address. In Docker, `127.0.0.1` is the container itself. |
| A conflict line | NetBox already has an object NerdPoll did not create where NerdPoll would put its own. NerdPoll leaves it alone. | Do what the line says. |
| Nothing in NetBox after a scan | The connection does not sync this network after scans, or the scan did not complete. Failed and cancelled scans are not synced. | Check that **Sync after scans** is on, the connection is enabled, and the network is one it syncs. |

## Cluster

### A node does not join

| What you see | Cause | Fix |
| --- | --- | --- |
| `<address> did not answer: nothing listens there.` | The address is right, but the port is closed. | Check that the master runs, that its **Cluster** page has no red banner, and, in Docker, that the port is [published](distributed.md#make-the-master). |
| `<address> did not answer: no answer.` or `<address> did not answer: no route to it.` | A firewall or a wrong address. | From the slave, try `nc -vz <address> 8791`. |
| `The join token is not valid: it was used, it expired, or it was withdrawn.` | A token works once, for an hour. | Make a new one on the master. |
| `<address> answered, but it is not a master of this cluster.` | Something else answers at that address, or the cluster was made anew. | Make a new token on the right master. |
| `The cluster port is closed` on the master | Another program has the port, or `NERDPOLL_CLUSTER_HOST` is not an address of this machine. The banner gives the reason. | Free the port or correct the variable. NerdPoll tries again every few seconds. |

### A node has a problem

| What you see | Cause | Fix |
| --- | --- | --- |
| A node shows **Other version** | The node and the master run different versions. | [Upgrade](upgrading.md#upgrade-a-cluster) it, or the master, so that both run the same version. |
| A node flips between **Online** and **Offline** | The path between them drops traffic. A node is **Offline** after 16 seconds without a heartbeat. | Fix the path between them. |
| Your password does not work on one node | A slave has accounts of its own, and its sign-in page says so. The HA master takes the accounts of the master. | On a slave, use one of its own accounts. On the HA master, use the master's. |
| A scan finds nothing, or every device of a network turned unreachable after a takeover | The node that polls it may not reach it. | Choose one that does under [**Polled by**](distributed.md#choose-which-nodes-poll-a-network). |
| A polling agent on a switch was not installed, or does not join | The reason is on its entry under **Polling agents**, and in its **Log**. | See [When something fails](agent.md#when-something-fails). |

### The HA master

| What you see | Cause | Fix |
| --- | --- | --- |
| **High availability** says `This master does not reach <node>` | The HA master's address is wrong, or its cluster port is closed. | From the master, try `nc -vz <address> 8791`. **Edit** on its tile changes the address. |
| A slave's tile says it does not reach a master | A closed port. The slave could not follow that master after a takeover. | Open the cluster port between them. |
| A slave shows **Other master** | Another master took over while this one was cut off, and the slaves follow it. | Work there. This one becomes the HA master when the two meet again: see [Two masters at once](distributed.md#two-masters-at-once). |
| The HA master does not take over | Its **Cluster** page says what it waits for. | An administrator can choose **Take over** there. |
| `NERDPOLL_SECRET_KEY here is not the master's secret key` | The two masters have different keys set. | Set the same key on both masters, or remove the variable on the HA master, and restart it. |
| The proxy in front of both masters answers `503` | No node says it is in charge at [`/api/health/active`](distributed.md#one-address-for-both-masters). | Open each master's own address. Its **Cluster** page says what it is and what it waits for. |
| `This node is the HA master of a cluster, and its database is a copy` from `rotate-key` | The key is rotated on the master. | [Rotate the key](distributed.md#rotate-the-key) there. |

## Report a problem

Open an issue in the repository with:

- the NerdPoll version (from `/api/health`);
- how you run it: Docker or Node.js, and the Node.js version;
- what you did, and the message you got.

Leave out anything sensitive: credentials, communities, tokens, real addresses, host names, and customer names. Replace them with placeholders such as `192.0.2.10` and `core1.example.com`. Report security problems privately, as [SECURITY.md](../SECURITY.md) explains.

## See also

- [FAQ](faq.md)
- [Discovering networks](discovery.md)
- [Sending diagrams to NerdGram](nerdgram.md)
- [Configuration](configuration.md)
- [Data and backups](data-and-backups.md)
