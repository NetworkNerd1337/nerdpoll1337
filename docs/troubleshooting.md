# Troubleshooting

Problems you may meet when starting NerdPoll, signing in, scanning, or sending diagrams to NerdGram, and what to do about each. Messages are quoted as NerdPoll shows them.

[Back to the documentation index](README.md)

## Contents

- [Where to look first](#where-to-look-first)
- [Starting NerdPoll](#starting-nerdpoll)
- [Signing in](#signing-in)
- [Behind a reverse proxy](#behind-a-reverse-proxy)
- [Scans](#scans)
  - [A scan finds no devices](#a-scan-finds-no-devices)
  - [Some devices are missing](#some-devices-are-missing)
  - [Scan messages](#scan-messages)
  - [SSH neighbor collection](#ssh-neighbor-collection)
  - [A scan waits or does not start](#a-scan-waits-or-does-not-start)
  - [AWS scans](#aws-scans)
  - [Azure scans](#azure-scans)
  - [GCP scans](#gcp-scans)
- [Credentials](#credentials)
- [NerdGram](#nerdgram)
- [NetBox](#netbox)
- [Cluster](#cluster)
- [Report a problem](#report-a-problem)
- [See also](#see-also)

## Where to look first

- **The scan log.** Open **Scans** and choose the run. Every address that answered, every credential that failed, and every SSH attempt is there. See [Scan details](features.md#scan-details).
- **The server log.** NerdPoll writes one JSON line per event to standard output (info) and standard error (warnings and errors). With systemd, `journalctl -u nerdpoll`; with Docker, `docker compose logs nerdpoll`. The server log is short by design: the detail of a scan is in its own log. See [Logging](configuration.md#logging).
- **The audit log.** Administrators see who signed in, failed to sign in, changed what, and started which scan. See [Audit log](users.md#audit-log).
- **The health check.** `curl http://127.0.0.1:8790/api/health` answers `{"ok":true,...}` when the server is up.

## Starting NerdPoll

When NerdPoll cannot start it logs `NerdPoll1337 could not start` with the reason, and exits with status 1. When the HTTP port cannot be opened, the line is `The HTTP server failed` instead.

| Message | What to do |
| --- | --- |
| `listen EADDRINUSE: address already in use 127.0.0.1:8790` (after `The HTTP server failed`) | Another program, or another copy of NerdPoll, uses the port. Find it with `sudo ss -ltnp 'sport = :8790'`, stop it, or set `PORT` to a free port. In Docker, change the left side of the `ports` mapping instead. |
| `The data directory is not writable. A bind mount must be owned by uid 1001 ...` | Docker with a host folder: run `sudo chown -R 1001:1001` on that folder, or use the named volume. See [A folder on the host](install.md#a-folder-on-the-host-instead-of-the-volume). |
| `The data directory is not writable by the user running NerdPoll. ...` | Node.js: give the service account ownership of the folder, or set `NERDPOLL_DATA_DIR` to a folder it owns. |
| `NERDPOLL_ADMIN_PASSWORD is not allowed: ...` | The password you set for the built-in admin does not meet the [password rules](users.md#passwords). The message says which rule. Choose another, or unset the variable to get a random one. |
| `Configuration value ... must be a whole number from ... to ...` | A numeric variable such as `PORT` or `NERDPOLL_SESSION_IDLE_MINUTES` is out of range. See [Environment variables](configuration.md#environment-variables). |
| `This database was changed by a newer NerdPoll (migration <n>; this version knows up to <m>) ...` | A newer NerdPoll has run on this data folder, and this one is older: a rollback, or an old image or checkout. Start the newer version again, or [roll back](upgrading.md#roll-back) by restoring the backup made before the upgrade. NerdPoll changed nothing. |
| `NERDPOLL_SECRET_KEY must be 32 bytes, written as 64 hex characters or base64. ...` or `secret.key in the data folder must be 32 bytes, ...` | The key the message names is not 64 hex characters or base64 of 32 bytes. Check for a missing character or stray quotes. Do not generate a new key unless you accept losing stored secrets; see [The encryption key](data-and-backups.md#the-encryption-key). |

Building the image with `docker compose up -d --build` stops with `the --mount option requires BuildKit` (after `buildx Docker CLI plugin not found: falling back to the classic builder`) when the `docker buildx` plugin is missing. Run the [published image](install.md#the-published-image) instead, which needs no build, or install the plugin: it comes with Docker Desktop, and on Ubuntu and Debian it is the `docker-buildx-plugin` package.

Other things you may see at start:

- `ExperimentalWarning: SQLite is an experimental feature`. It is Node's notice about the built-in `node:sqlite` module, not an error.
- `Resuming scans left by the last shutdown` (and `Resuming crypto scans left by the last shutdown`). NerdPoll stopped while scans ran or waited; they go on where they left off. See [When NerdPoll restarts during a scan](discovery.md#when-nerdpoll-restarts-during-a-scan).
- `Created a new secret key.` on a machine that already had data. NerdPoll did not find `secret.key` and `NERDPOLL_SECRET_KEY` is not set, so stored secrets will not decrypt. Stop NerdPoll and restore the key before going further. See [Restore](data-and-backups.md#restore).

### I cannot find the admin password

The first start writes it to `initial-admin-password.txt` in the data folder, unless you set `NERDPOLL_ADMIN_PASSWORD`. Docker: `docker compose exec nerdpoll cat /data/initial-admin-password.txt`. Node.js: `cat data/initial-admin-password.txt`, or the folder in `NERDPOLL_DATA_DIR`. The file is written once. If it is gone and you never signed in, reset the account; see [Locked out of the admin account](install.md#locked-out-of-the-admin-account).

## Signing in

| Message or symptom | What to do |
| --- | --- |
| `Sign-in failed. Check the username and password, or ask an administrator.` | The user name or password is wrong, the account is disabled, or it is locked after 5 failed attempts. NerdPoll does not say which, on purpose. A lock ends after 15 minutes, or an administrator chooses **Unlock** on the Users page. |
| `Too many sign-in attempts. Wait a minute and try again.` | More than 20 attempts a minute from your address, or 10 for one user name. Wait a minute. |
| `That code did not work. Try the current code from your authenticator app.` | Check that the clock on your phone is right; codes depend on the time. A code that was already used does not work twice. |
| `Too many wrong codes. Enter your username and password again.` or `The sign-in expired. ...` | After 5 wrong codes, or 5 minutes between the password and the code, start again. |
| Lost the authenticator | Use one of your recovery codes in place of the code. Without one, an administrator chooses **Reset 2FA** for you. For the built-in admin, see [Locked out](install.md#locked-out-of-the-admin-account). |
| `Change your password to continue.` | The account must change its password first: the first sign-in of the built-in admin, or after an administrator set a password with **Must change password**. |
| `Set up two-factor sign-in to continue. The built-in admin must use it.` | The built-in admin has not set up two-factor sign-in yet: its first sign-in, or after **Reset 2FA** or `NERDPOLL_RESET_ADMIN`. Sign in to the web app and follow **Set up two-factor sign-in**. |
| Signed out often | Sessions end after 30 minutes without activity and 12 hours in any case. Change them with `NERDPOLL_SESSION_IDLE_MINUTES` and `NERDPOLL_SESSION_MAX_HOURS`. A password change or reset also signs out other sessions. |
| The sign-in page comes back after signing in | The browser did not keep the session cookie. This happens when `NERDPOLL_COOKIE_SECURE=true` and you open NerdPoll over plain HTTP from another machine. Use HTTPS, or leave the setting at `auto`. |

## Behind a reverse proxy

| Message or symptom | What to do |
| --- | --- |
| `Cross-site requests are not allowed.` on every change | The browser's `Origin` does not match the host NerdPoll sees. Pass the original host to NerdPoll (`proxy_set_header Host $http_host;` in nginx), and set `NERDPOLL_TRUST_PROXY=1` when the proxy sets `X-Forwarded-Host`. See [Remote access](configuration.md#remote-access). |
| Audit log and rate limits show the proxy's address for everyone | Set `NERDPOLL_TRUST_PROXY` to the number of proxies in front of NerdPoll, usually `1`. |
| `The request body is too large.` when importing a MIB | NerdPoll accepts up to 3 MB. Your proxy may allow less: raise `client_max_body_size` in nginx. |
| `502 Bad Gateway` from the proxy | NerdPoll is not running, or listens on another address or port than the proxy expects. Check the health check from the proxy's machine. |

## Scans

### A scan finds no devices

The scan completes and its log ends with `Done: 0 devices answered, 0 new.` Addresses that do not answer SNMP at all are not logged one by one, so a quiet log usually means nothing answered in time. Check, in order:

1. **The device answers SNMP from this machine.** SNMP uses UDP port 161. Check firewalls on the way, the device's SNMP access list, and that its SNMP agent is on. From the machine (or container host) that runs NerdPoll, a tool such as `snmpget` with the same credential tells you quickly whether the device answers.
2. **The credential.** Use **Test** on the Credentials page against one device you know. A wrong SNMPv2c community gets no answer at all, so it looks the same as a firewall. A wrong SNMPv3 user or passphrase usually gets an error in the log.
3. **The network has the credential.** A network only tries the credentials selected on it.
4. **The targets.** Open the network: under **Targets** the form counts the addresses and names any line it cannot read. An exclusion may cover the device, or a host name may resolve to an address you did not expect.
5. **Timing.** Slow devices, or devices across a WAN, may need a longer **SNMP timeout** or more **Retries** on the network. See [SNMP](discovery.md#snmp).
6. **Docker.** The container must be able to reach the devices. It uses Docker's bridge network, so routes and firewalls of the host apply, and any rule on the devices must allow the host's address, not the container's.

### Some devices are missing

- **Same device at two addresses.** NerdPoll records each device once, by its management address, then by serial number and sysObjectID, then by sysName and sysObjectID (a device read over SSH alone, which has no sysObjectID, by serial number, then name). The log says `same device as ..., already polled at ...`.
- **Neighbors not followed.** Crawling is off by default, stays inside the **Crawl scope** (private ranges when empty), stops after **Hops from the targets**, and never enters an exclusion. A neighbor that reports no management address is looked up in the polling device's ARP table by its MAC, then in DNS by its name; the log says `reports no management address, is not in the ARP table, and does not resolve.` when both fail. Add a DNS record for it, or make sure the polling device has it in its ARP table (LLDP must advertise the chassis MAC). The scan log names each neighbor it skipped and why: `not following 2 neighbors outside the crawl scope: ...` or `not following 1 excluded neighbor: ...`. Add the block to **Crawl scope** to follow them.
- **Too many addresses.** `The targets add up to ... addresses. One network can scan at most 65536.` Split the targets into more networks.
- **Unreachable.** A known device that did not answer is marked **unreachable**, not removed, and only when its address was part of this scan.
- **No management access.** The device answered the [TCP probe](discovery.md#reachability) but neither SNMP nor SSH. It is up, so look at what changed on it: the SNMP community or SNMPv3 user, the SNMP and SSH access lists, or a firewall between NerdPoll and the device. **TCP** on its page lists the ports that answered. If only `refused` answers appear and the device may be down, a firewall in the path may be rejecting for it.

### Scan messages

| Message in the scan log | What it means |
| --- | --- |
| `<address>: SNMP with <credential> failed: ...` | The device answered with an error for that credential. With SNMPv3, check the user name, the authentication and privacy protocols, and both passphrases against the device. NerdPoll tries the next credential. |
| `DES privacy is turned off in this Node.js build. ...` | The credential uses SNMPv3 DES privacy, which Node.js 17 and later do not load by default. Change the device and the credential to AES. If you cannot, start NerdPoll with `NODE_OPTIONS=--openssl-legacy-provider`. |
| `<name>: the name did not resolve, or every address it resolves to is excluded.` | A host-name target did not resolve on the NerdPoll machine, or all its addresses are in the exclusions. Check DNS there (in Docker, inside the container). |
| `<name>: resolves to <a>, <b>; trying each until one answers.` | The name has more than one address. NerdPoll tries them in turn, IPv4 first, and stops at the first that answers. |
| `<name>: none of its addresses answered.` | No address the name resolves to answered SNMP (or SSH, with SSH discovery on). |
| `Scan failed: ... The network has no SNMP credential. Add one, or turn on SSH discovery with an SSH credential.` | Edit the network and select at least one SNMP credential, or turn on SSH discovery. |
| `Scan failed: ... A stored secret cannot be decrypted with the current secret key. ...` | The encryption key changed. See [The encryption key](data-and-backups.md#the-encryption-key). |
| `<address>: not following <n> neighbors outside the crawl scope: ...` | The device reported neighbors whose addresses are outside **Crawl scope**. Add their block to the scope to follow them. |
| `<address>: not following <n> excluded neighbors: ...` | The neighbors' addresses are in the network's exclusions. Exclusions always win. |
| `NerdPoll stopped while this scan was running.` | Shown by scans from before NerdPoll resumed scans after a restart. Run it again. |
| `The network's targets, exclusions, or crawl settings changed while NerdPoll was stopped, so the scan starts again from the first address.` | The scan resumed after a restart, but its checkpoint was for other targets. Nothing to do: it scans the new targets in full. |
| `The network was deleted.` | The network was deleted before its queued scan started. |

### SSH neighbor collection

| Message in the scan log | What to do |
| --- | --- |
| `The device presented a different SSH host key than the one stored. ...` | NerdPoll stops using SSH with this device until you act. If the key changed for a known reason (new device, new image, regenerated key), open the device and choose **Forget host key**; the next scan stores the new key. If not, find out why before you do. |
| `SSH with <credential> failed: ... All configured authentication methods failed` | Wrong user name, password, or key, or the account is not allowed SSH. Test the credential on the Credentials page. |
| `SSH with <credential> failed: ... ECONNREFUSED` or a timeout | SSH (TCP port 22) is closed or filtered on the way. |
| `The command did not finish in 20 seconds.` | The device was slow to answer a command, or the account landed in a menu or a pager instead of a command prompt. |
| `SSH with <credential> (<platform> commands) found 0 neighbors.` | The sign-in worked, but the output had no neighbors NerdPoll recognises. Check that CDP or LLDP runs on the device, and that the commands in [Command sets](discovery.md#command-sets) are valid on its platform. |
| `<address>: signed in over SSH with <credential>, but no version command (show version, display version, show system info, get system status, /system resource print) names a network operating system NerdPoll knows. Skipped.` | SSH discovery reached something that is not a network device NerdPoll can read, such as a server. Exclude the address, or ignore the line. |
| `<address>: no SNMP answer; signed in over SSH with <credential> and read it with the <platform> commands.` | SSH discovery polled a device that does not answer SNMP. Give it SNMP for a fuller poll if you can. |

SSH runs only when the network asks for it: **SSH neighbors for SNMP devices** set to **When SNMP finds no neighbors** or **Always, in addition to SNMP**, or **Poll devices that do not answer SNMP over SSH** ticked. An address where nothing listens on port 22 is skipped without a log line. See [SSH neighbor collection](discovery.md#ssh-neighbor-collection) and [SSH discovery](discovery.md#ssh-discovery).

### A scan waits or does not start

- **Queued.** At most **Scans at the same time** (2 by default) run at once; others wait. Raise it in **Settings & outputs**, up to 8.
- **Already running.** Starting a network that is already scanning shows that run instead of starting a second.
- **Scheduled scans do not run.** Check that the network's schedule is on and has a next run time, and that `NERDPOLL_SCHEDULER` is not `off`. The scheduler checks every 30 seconds.
- **`Starting a scan needs an administrator.`** Viewers can start and cancel scans only when an administrator turns on **Let viewers (non-admin users) start and cancel scans** in **Settings & outputs**.

### AWS scans

- **`AWS sign-in failed: InvalidClientTokenId: ...`** The access key ID is wrong or deleted. **`SignatureDoesNotMatch`** means the secret access key is wrong: edit the credential and enter it again.
- **`AWS sign-in failed: AccessDenied: ... sts:AssumeRole ...`** The key may not assume the role, or the role's trust policy wants another external ID. See [Give NerdPoll read-only access](cloud.md#1-give-nerdpoll-read-only-access).
- **`<region>: could not be read: UnauthorizedOperation: ...`** The policy lacks an action NerdPoll calls, or a service control policy denies the region. Attach the whole [IAM policy](cloud.md#the-iam-policy). **`AuthFailure`** or **`OptInRequired`** usually means the region is not enabled for the account.
- A region that cannot be read keeps the resources found there before; the scan fails only when no region can be read. **Test** on the credential checks sign-in alone.

### Azure scans

- **`Azure sign-in failed: ... AADSTS7000215: Invalid client secret provided.`** The client secret is wrong, or you entered the secret's ID instead of its value. **`AADSTS7000222`** means it has expired. Add a new secret to the app registration and edit the credential.
- **`AADSTS700016: Application ... was not found`** The application (client) ID is wrong, or the app is in another tenant. **`AADSTS90002: Tenant ... not found`** means the directory (tenant) ID is wrong.
- **`The credential can read no subscription.`** The service principal has no role on any subscription. Give it **Reader**: see [Give NerdPoll the Reader role](cloud.md#azure-1-give-nerdpoll-the-reader-role). A new role assignment can take a few minutes to apply.
- **`<subscription>: could not be read: the credential cannot see this subscription.`** A subscription you listed is not one the principal can read: check the ID, or give the principal Reader there. **`AuthorizationFailed`** means the same for a subscription it can list but not query.
- **`RateLimiting`** Resource Graph throttles each principal. NerdPoll waits and retries; if it still fails, scan less often or split the subscriptions across networks.
- A hub connection to a Virtual WAN hub is missing: see [Virtual WAN hubs](cloud.md#virtual-wan-hubs).

### GCP scans

- **`secrets.secret: This is not a service account key ...`** You pasted another kind of file: a user's credentials (`authorized_user`) or a workload identity federation file (`external_account`). Create a key for a service account: see [Give NerdPoll a read-only service account](cloud.md#gcp-1-give-nerdpoll-a-read-only-service-account).
- **`GCP sign-in failed: invalid_grant: Invalid JWT Signature.`** The key was deleted or disabled in GCP, or the service account was. Create a new key and paste it into the credential. **`invalid_grant: Invalid grant: account not found`** means the service account itself is gone.
- **`<project>: could not be read: PERMISSION_DENIED: Required 'compute....' permission ...`** The service account has no role in that project, or its role lacks the permission named. Bind the custom role in that project. A new binding can take a few minutes to apply.
- **`PERMISSION_DENIED: Compute Engine API has not been used in project ... or it is disabled.`** Enable the Compute Engine API in that project, or remove the project from the network: a project without it has no VPC networks.
- **`NOT_FOUND`** or **`INVALID_ARGUMENT`** for a project usually means the project ID is wrong. It is the ID, such as `example-project`, not the project's name or number.
- **`RESOURCE_EXHAUSTED`** Compute Engine throttles each project. NerdPoll waits and retries three times; if it still fails, scan less often.
- A Cloud Router's BGP session shows no state, or **Disabled**: Google reported no session for that peer, because it is turned off or not set up yet. The session shows **Established** once both sides are up and the next scan reads it.

## Credentials

| Message or symptom | What to do |
| --- | --- |
| **Test** says `No SNMP answer. Check the address, the credential, the device's SNMP access list, and any firewall on UDP 161.` | As in [A scan finds no devices](#a-scan-finds-no-devices). The test uses port 161, a 3 second timeout, and one retry. |
| **Test** of an SSH credential fails with a host key message | The test checks against the key stored for that device, if any, and never stores one. Use **Forget host key** on the device if the change is expected. |
| A field shows **Set** and no value | That is by design. NerdPoll never shows a stored secret. Enter a new value to change it. |
| Viewers see no details | Viewers see only the name, kind, and description of each credential. |

## NerdGram

The connection's status on **Settings & outputs** and the result of **Test** name the problem. The full list of messages and fixes is in [When a sync fails](nerdgram.md#when-a-sync-fails). The most common:

- **`Could not reach NerdGram at ...`.** Wrong address, NerdGram not running, or NerdPoll in Docker trying `127.0.0.1`, which is the container itself. See [NerdGram on another machine or in Docker](nerdgram.md#nerdgram-on-another-machine-or-in-docker).
- **`NerdGram answered 401`.** The token is wrong or revoked.
- **`NerdGram answered 403`.** The token is read-only, or NerdGram does not accept the host name NerdPoll used (`NERDGRAM_ALLOWED_HOSTS`).
- **`NerdGram answered 409`.** A diagram that you drew by hand already uses that path.
- **`Skipped: no devices discovered yet.`** The network has no devices yet. Run a scan first.
- **No diagram after a scan.** Automatic sync needs **Send a network's diagram after each completed scan** on the connection and a scan that completed. Failed and cancelled scans are not sent.

## NetBox

The report of **Test**, **Dry run**, or **Sync now**, and the connection's last sync on **Settings & outputs**, name the problem. The full list is in [NetBox troubleshooting](integrations.md#troubleshooting) and [Conflicts](integrations.md#conflicts). The most common:

- **`NetBox answered 403 to …`.** NetBox does not know the token, the token is not write enabled, or its user lacks a permission. See [Make a token in NetBox](integrations.md#make-a-token-in-netbox).
- **`Could not reach NetBox at ...`.** Wrong address, NetBox down, or a certificate NerdPoll does not trust. In Docker, `127.0.0.1` is the container itself.
- **A conflict line.** NetBox already has an object NerdPoll did not create where NerdPoll would put its own. NerdPoll leaves it alone; the line says what to do.
- **Nothing in NetBox after a scan.** **Sync after scans** must be on, the connection enabled, and the scanned network one the connection syncs. Failed and cancelled scans are not synced.

## Cluster

| What you see | What to do |
| --- | --- |
| `<address> did not answer: nothing listens there.` | The address is right, but the port is closed. Check that the master runs, that its **Cluster** page has no red banner, and, in Docker, that the port is [published](distributed.md#make-the-master). |
| `<address> did not answer` within the time, or `there is no route to it` | A firewall or a wrong address. From the slave, try `nc -vz <address> 8791`. |
| `The cluster port is closed` on the master | Another program has the port, or `NERDPOLL_CLUSTER_HOST` is not an address of this machine. The banner gives the reason. NerdPoll tries again every few seconds. |
| `The join token is not valid: it was used, it expired, or it was withdrawn.` | A token works once, for an hour. Make a new one on the master. |
| `<address> answered, but it is not a master of this cluster.` | Something else answers at that address, or the cluster was made anew. Make a new token on the right master. |
| A node shows **Other version** | [Upgrade](upgrading.md) it, or the master, so that both run the same version. |
| **High availability** says `This master does not reach <node>` | The HA master's address is wrong, or its cluster port is closed. From the master, try `nc -vz <address> 8791`. **Edit** on its tile changes the address. |
| A slave's tile says it does not reach a master | It could not follow that master after a takeover. Open the cluster port between them. |
| A slave shows **Other master** | Another master took over while this one was cut off, and the slaves follow it. Work there. This one becomes the HA master when the two meet again: see [Two masters at once](distributed.md#two-masters-at-once). |
| Your password does not work on one node | A slave has accounts of its own, and its sign-in page says so. The HA master takes the accounts of the master. |
| A scan finds nothing, or every device of a network turned unreachable after a takeover | The node that polls it may not reach it. Choose one that does under [**Polled by**](distributed.md#choose-which-nodes-poll-a-network). |
| The HA master does not take over | Its **Cluster** page says what it waits for. An administrator can choose **Take over** there. |
| `NERDPOLL_SECRET_KEY here is not the master's secret key` | Set the same key on both masters, or remove the variable on the HA master, and restart it. |
| The proxy in front of both masters answers `503` | No node says it is in charge at [`/api/health/active`](distributed.md#one-address-for-both-masters). Open each master's own address: its **Cluster** page says what it is and what it waits for. |
| `This node is the HA master of a cluster, and its database is a copy` from `rotate-key` | [Rotate the key](distributed.md#rotate-the-key) on the master. |
| A node flips between **Online** and **Offline** | The path between them drops traffic. A node is **Offline** after 16 seconds without a heartbeat. |

## Report a problem

Open an issue in the repository with the NerdPoll version (from `/api/health`), how you run it (Docker or Node.js, and the Node.js version), what you did, and the message you got.

Leave out anything sensitive: credentials, communities, tokens, real addresses, host names, and customer names. Replace them with placeholders such as `192.0.2.10` and `core1.example.com`. Report security problems privately, as [SECURITY.md](../SECURITY.md) explains.

## See also

- [FAQ](faq.md)
- [Discovering networks](discovery.md)
- [Sending diagrams to NerdGram](nerdgram.md)
- [Configuration](configuration.md)
- [Data and backups](data-and-backups.md)
