# Data and backups

Where NerdPoll keeps its data, how to back it up and restore it, and how to look after the encryption key.

[Back to the documentation index](README.md)

## Contents

- [What is in the data folder](#what-is-in-the-data-folder)
- [Back up](#back-up)
  - [Offline backup](#offline-backup)
  - [Online backup](#online-backup)
- [Verify a backup](#verify-a-backup)
- [Restore](#restore)
- [The encryption key](#the-encryption-key)
  - [Rotate the key](#rotate-the-key)
- [Move to another machine or install type](#move-to-another-machine-or-install-type)
- [What NerdPoll keeps and for how long](#what-nerdpoll-keeps-and-for-how-long)
- [Remove all data](#remove-all-data)
- [See also](#see-also)

## What is in the data folder

Everything NerdPoll knows lives in one folder:

- **Node.js:** `data/` in the repository, or `NERDPOLL_DATA_DIR`.
- **Docker:** the `nerdpoll-data` volume, mounted at `/data`.

| File | What it holds |
| --- | --- |
| `nerdpoll.db` | The [database](#what-the-database-holds). |
| `nerdpoll.db-wal`, `nerdpoll.db-shm` | SQLite's write-ahead log and its index. They exist while NerdPoll runs and hold changes not yet merged into `nerdpoll.db`. |
| `secret.key` | The key that encrypts every stored secret. Not present when you set `NERDPOLL_SECRET_KEY`. See [The encryption key](#the-encryption-key). |
| `node.json` | This NerdPoll's place in a [cluster](distributed.md): its certificate, and its private key, encrypted with the key above. Only in a node of a cluster. The `backup` command does not copy it. A [polling agent](agent.md) has only this file, its own `secret.key`, and `status.json`, and needs no backup. |
| `before-joining.db`, `before-stepping-down.db` | What this node held before it copied another master's database, as the [HA master](distributed.md#add-an-ha-master) of a cluster. NerdPoll does not read them; delete them when you no longer need them. |
| `before-joining.key` | This node's old key from that time, when it had its own. Delete it with the files above. |
| `backups/` | Backups made by the [`backup` command](#online-backup), unless you sent them elsewhere. Mode 0700, each file 0600. |
| `initial-admin-password.txt` | The one-time password of the built-in `admin` account. Written only when NerdPoll creates or resets that account. NerdPoll deletes it when the built-in admin's password is changed. |

NerdPoll creates the folder with mode 0700 and every file in it with mode 0600, so only the account that runs NerdPoll (uid 1001 in Docker) can read them.

### What the database holds

- **People:** users, sessions, API tokens (hashed), and the audit log.
- **Setup:** settings, networks, credentials (encrypted), and imported MIBs, which are not kept as files.
- **HTTPS:** NerdPoll's certificate, its private key (encrypted), and the CA certificates it trusts.
- **Inventory:** devices, interfaces, neighbors, endpoints (when a network collects them), scan history, and change history.
- **Configuration backups** (encrypted), when a network takes them.
- **Cryptography:** the crypto inventory, crypto scans, CBOM snapshots, and imported CBOMs.
- **Outputs:** NerdGram and NetBox connections, HTTP feeds, webhook endpoints, and their delivery logs.

## Back up

A backup is the database plus the key.

- **With only the database** you keep your networks, inventory, and users, but every stored secret is lost.
- **With both**, anyone who has the backup has your device credentials. Store it like a password vault: encrypted, and not on the same machine.

### Offline backup

The simplest backup that is always consistent: stop NerdPoll, copy the folder, start it again. A scan that is running when you stop it [resumes](troubleshooting.md#scans) where it left off when NerdPoll starts again.

Node.js install, with the systemd unit from [Install](install.md#run-it-as-a-service):

```bash
sudo systemctl stop nerdpoll
```

```bash
sudo tar -czf nerdpoll-backup-$(date +%F).tar.gz -C /var/lib/nerdpoll .
```

```bash
sudo systemctl start nerdpoll
```

If you run it from the repository instead, stop it and archive `data/`.

Docker, with the `nerdpoll-data` volume. This uses the NerdPoll image itself to read the volume, so nothing else is downloaded.

The commands name the [published image](install.md#the-published-image). If you run another tag, or the image you [built from a checkout](install.md#build-the-image-from-a-checkout), `nerdpoll1337:local`, put it in its place. `docker compose config --images` prints the one you run.

```bash
docker compose stop
```

```bash
docker run --rm --user 0 --entrypoint tar -v nerdpoll-data:/data:ro -v "$PWD":/backup ghcr.io/networknerd1337/nerdpoll1337:latest -czf /backup/nerdpoll-backup-$(date +%F).tar.gz -C /data .
```

```bash
docker compose start
```

With a bind mount, stop the container and archive the host folder with `tar` as for a Node.js install.

### Online backup

The `backup` command copies the database while NerdPoll runs, through SQLite's backup API. The copy is consistent as of one moment, and is safe while scans run. Changes made during the copy are not in it.

The command then:

1. Checks the copy as [`verify-backup`](#verify-a-backup) does: SQLite's integrity check, the schema, and that the current key decrypts every stored secret. A copy that fails is removed, and nothing is left behind.
2. Writes it to `backups/nerdpoll-<UTC time>.db` in the data folder, mode 0600, as one file with no `-wal` or `-shm` beside it. Give a file or a folder after the command to write it elsewhere. It never writes over an existing file.
3. Records `backup.create` in the audit log, with the file name.

In a [cluster](distributed.md#backups), back up the master. A backup made on the HA master is of its copy, and is not in the audit log.

The backup holds no key. It does hold every stored secret, encrypted, so keep it where only you can read it.

#### Run it in Docker

```bash
docker compose run --rm nerdpoll backup
```

It prints, for example:

```text
Wrote backups/nerdpoll-2026-12-19T151200Z.db in the data folder, and checked it:
Integrity check: ok.
Schema: migration 54, the current one.
Secrets: 12 stored secrets decrypt with the current key.
It holds 3 users, 4 networks, 41 devices, and 5 credential sets. Its newest audit entry is from 2026-12-19 15:11 UTC.
It holds every stored secret, encrypted: keep it where only you can read it. Restoring it needs the current key, which is not in it: store the key apart from it.
```

Copy it off the machine, then remove it from the volume if you do not keep backups there:

```bash
docker compose cp nerdpoll:/data/backups/nerdpoll-2026-12-19T151200Z.db .
```

```bash
docker compose exec nerdpoll rm /data/backups/nerdpoll-2026-12-19T151200Z.db
```

#### Run it with Node.js

From the project folder:

```bash
npm run backup --prefix server
```

To write it elsewhere, add a file or a folder: `npm run backup --prefix server -- /srv/backups/`.

Under systemd, as in [Run it as a service](install.md#run-it-as-a-service), run it as the service account:

```bash
sudo -u nerdpoll env NERDPOLL_DATA_DIR=/var/lib/nerdpoll /usr/bin/node --disable-warning=ExperimentalWarning /opt/nerdpoll1337/server/dist/index.js backup
```

#### Back up every night

Run the same command from cron or a systemd timer, and delete old backups on the same schedule. For example, in root's crontab for a Docker install in `/opt/nerdpoll`:

```text
17 2 * * * cd /opt/nerdpoll && docker compose run --rm -T nerdpoll backup >/dev/null && docker compose exec -T nerdpoll find /data/backups -name 'nerdpoll-*.db' -mtime +14 -delete
```

The exit code lets cron tell you when something is wrong:

- **1:** it made no backup. It prints why.
- **2:** the command line is mistyped: an unknown command, or `backup` or `verify-backup` with the wrong arguments. It prints the usage.

#### Keep in mind

- **The key:** a database backup opens only with the key that was in use when it was made. The key changes only when you [rotate it](#rotate-the-key). Back up `secret.key` now and after each rotation, or keep `NERDPOLL_SECRET_KEY` in your secret store. Store it apart from the database copies.
- **File permissions:** a copied file is readable by whoever can read the folder you put it in. Keep backups in a folder only you can read, or set `chmod 600` on them.
- **Do not copy `nerdpoll.db`** with `cp` or a file-level snapshot while NerdPoll runs. Recent changes are in `nerdpoll.db-wal`, and a copy taken mid-write can be unusable.
- **`ExperimentalWarning`:** Node.js may print one for `node:sqlite`. The backup is still complete.

## Verify a backup

`verify-backup` checks a backup before you need it. It never changes the file. It works on a private copy in the system's temporary folder (`nerdpoll-verify-*` under `$TMPDIR`, or `/tmp`), and removes it. That folder needs room for a copy of the database.

It checks:

- **Integrity:** SQLite's `integrity_check` finds no damage.
- **Schema:** it is a NerdPoll database, and not one from a newer NerdPoll. If it is from an older one, the migrations NerdPoll would apply when it starts on it apply cleanly.
- **The key:** the current key, from `NERDPOLL_SECRET_KEY` or `secret.key` as the server reads it, is the backup's key, and decrypts every stored secret.

It then says what the backup holds and exits 0, or says what is wrong and exits 1.

Docker, for a backup on the host: `-` reads it from standard input, so nothing needs to be mounted:

```bash
docker compose run --rm -T nerdpoll verify-backup - < nerdpoll-2026-12-19T151200Z.db
```

A Node.js install:

```bash
npm run verify-backup --prefix server -- /srv/backups/nerdpoll-2026-12-19T151200Z.db
```

A good backup prints, for example:

```text
The backup is good.
Integrity check: ok.
Schema: migration 54, the current one.
Secrets: 12 stored secrets decrypt with the current key.
It holds 3 users, 4 networks, 41 devices, and 5 credential sets. Its newest audit entry is from 2026-12-19 15:11 UTC.
```

When it fails:

| It says | What to do |
| --- | --- |
| `It is damaged; use another backup.` | The file was damaged after it was written, or copied while NerdPoll was writing it. Use another backup, and make a new one with `backup`. |
| `It was made by a newer NerdPoll` | Restore it with that version or a later one. |
| `The current key is not the one this backup was saved with` | It was made before a [key rotation](#rotate-the-key), or on another install. Check it with the key it was made with, below. |
| `The current key cannot read <n> stored values` | It lists where. Check it with the key it was made with. If none works, enter those secrets again after a restore. |

To check a backup with another key, such as the key from before a rotation, set `NERDPOLL_SECRET_KEY` for the command only. With Docker Compose, paste the key at the prompt so it stays out of shell history:

```bash
read -rsp 'Key: ' NERDPOLL_SECRET_KEY && export NERDPOLL_SECRET_KEY
```

```bash
docker compose run --rm -T nerdpoll verify-backup - < nerdpoll-2026-12-01T020000Z.db
```

```bash
unset NERDPOLL_SECRET_KEY
```

## Restore

1. Check the backup with [`verify-backup`](#verify-a-backup), with the key you will restore with.
2. Stop NerdPoll.
3. Delete `nerdpoll.db-wal` and `nerdpoll.db-shm` from the data folder if they exist. A leftover write-ahead log from the old database must not be applied to the restored one.
4. Put the backed-up database in the data folder as `nerdpoll.db`. A file from `backup` is the whole database. Put `secret.key` there too, unless you use `NERDPOLL_SECRET_KEY`.
   - The files must belong to the account that runs NerdPoll (uid 1001 in Docker) and be mode 0600.
5. Start NerdPoll. It applies any newer database migrations at start.

Docker, from a file made by `backup`. The image writes it into the volume as uid 1001, mode 0600:

```bash
docker compose stop
```

```bash
docker compose run --rm -T --entrypoint sh nerdpoll -c 'umask 077 && rm -f /data/nerdpoll.db-wal /data/nerdpoll.db-shm && cat > /data/nerdpoll.db' < nerdpoll-2026-12-19T151200Z.db
```

```bash
docker compose start
```

Docker, from an offline backup archive, with the image named as in [Offline backup](#offline-backup). Folders get mode 0700 and files 0600, so `backups/` stays usable for the next `backup`:

```bash
docker compose stop
```

```bash
docker run --rm --user 0 --entrypoint sh -v nerdpoll-data:/data -v "$PWD":/backup ghcr.io/networknerd1337/nerdpoll1337:latest -c 'rm -rf /data/* && tar -xzf /backup/nerdpoll-backup-2026-12-18.tar.gz -C /data && chown -R 1001:1001 /data && find /data -type d -exec chmod 700 {} + && find /data -type f -exec chmod 600 {} +'
```

```bash
docker compose start
```

Sessions in the restored database are those of the backup, so people may need to sign in again. A backup from before a password change restores the old password.

## The encryption key

Every stored secret and [configuration backup](discovery.md#configuration-backups) is encrypted with one 256-bit key. [Stored credentials](security.md#stored-credentials) lists what is encrypted, and how.

NerdPoll takes the key from `NERDPOLL_SECRET_KEY` when that is set. Otherwise it uses `secret.key` in the data folder, which it creates at first start.

### Keep the key outside the data folder

Keeping the key apart from the database means a stolen database or backup is useless on its own. To move an existing key into the environment:

1. Read the key from the data folder. It is 64 hex characters.

   ```bash
   sudo cat /var/lib/nerdpoll/secret.key
   ```

2. Store it in your secret store, and give it to NerdPoll as `NERDPOLL_SECRET_KEY`. Use the systemd unit's `EnvironmentFile`, or a `.env` file next to `compose.yaml` that only root can read. See [Configuration](configuration.md#setting-a-variable).
3. Restart NerdPoll and check that a credential test still passes.
4. Then delete `secret.key` from the data folder and from new backups.

When `NERDPOLL_SECRET_KEY` is set, `secret.key` is ignored.

At each start NerdPoll checks the key against a check value in the database. If the key is not the one the database was saved with, it still starts and logs this warning:

> `The secret key is not the one this database was saved with: stored secrets cannot be read until the right key is restored or each secret is entered again.`

### Start with your own key

To choose the key before the first start, generate one:

```bash
openssl rand -hex 32
```

Set it as `NERDPOLL_SECRET_KEY` before NerdPoll starts for the first time. A base64 value of 32 bytes (`openssl rand -base64 32`) also works.

### If the key is lost or changed

NerdPoll still starts, and everything that is not a secret still works: users and their passwords, networks, the inventory, scan history, MIBs, settings, and the audit log. Anything that needs a secret stops with this message:

> `A stored secret cannot be decrypted with the current secret key. Enter the secret again, or restore the key it was saved with.`

To recover without the old key:

- Open each credential set, enter its secrets again, and save.
- Open each NerdGram connection, enter the token again, and save.
- Open each webhook endpoint and HTTP feed, enter its address (and its signing secret, if it had one) again, and save. Until then its deliveries fail with `The stored address or secret cannot be read with this encryption key. Enter them again in Edit.`
- Open each NetBox connection, enter its token again, and save. Until then **Test** and syncs say `The stored token cannot be read with this encryption key. Enter it again in Edit.`
- If you use single sign-on with a client secret, enter it again on **Users**.
- Users with two-factor sign-in cannot finish signing in. An administrator chooses **Reset 2FA** for each of them on the Users page. If the built-in admin is one of them, use [`NERDPOLL_RESET_ADMIN`](install.md#locked-out-of-the-admin-account).

[Configuration backups](discovery.md#configuration-backups) taken under the old key cannot be read without it.

To change the key on purpose, [rotate it](#rotate-the-key) instead: nothing has to be entered again.

### Rotate the key

The `rotate-key` command re-encrypts every stored secret under a new key in one transaction. It checks that each one decrypts with the new key, and only then puts the new key in place.

Rotate when someone who knew the key leaves, when a backup with the key may have been exposed, or on a schedule your policy sets.

**Before you run it:**

- NerdPoll must be stopped. The command refuses while a NerdPoll server runs on the same data folder. After a crash, wait 90 seconds before you run it.
- Run it as the account that runs NerdPoll, with the same `NERDPOLL_DATA_DIR` and, if you use it, the same `NERDPOLL_SECRET_KEY`.
- In a [cluster](distributed.md#rotate-the-key), rotate on the master. With an HA master, turn off **Take over by itself** first.

**When it refuses:** it changes nothing if the current key is not the one the database was saved with, or cannot read some stored value. It lists those values, such as `credentials 3 (secret_enc)`. Enter them again in the web app, or delete what holds them, then rotate again.

**What stays and what changes:**

- Sign-ins keep working: authenticator apps and unused recovery codes do not change. Sessions and API tokens do not change either.
- The audit log gets a `key.rotate` entry with the number of secrets re-encrypted.
- The command never prints a key.

Backups made before a rotation still need the old key. Keep the old key with them for as long as you keep them, or make a new backup right after rotating and destroy the old ones.

#### With `secret.key` in the data folder

NerdPoll makes the new key, re-encrypts, and replaces `secret.key` itself.

Docker:

```bash
docker compose stop
```

```bash
docker compose run --rm nerdpoll rotate-key
```

```bash
docker compose start
```

A Node.js install, from the project folder:

```bash
npm run rotate-key --prefix server
```

Under systemd, as in [Run it as a service](install.md#run-it-as-a-service):

```bash
sudo systemctl stop nerdpoll
```

```bash
sudo -u nerdpoll env NERDPOLL_DATA_DIR=/var/lib/nerdpoll /usr/bin/node --disable-warning=ExperimentalWarning /opt/nerdpoll1337/server/dist/index.js rotate-key
```

```bash
sudo systemctl start nerdpoll
```

It prints, for example:

```text
Re-encrypted 12 stored secrets under the new key and checked that each decrypts. Recovery codes keep working.
secret.key now holds the new key. Start NerdPoll. The old key no longer opens this database.
Backups made before now still need the old key. Make a new backup now.
```

Then back up the new `secret.key`.

#### With `NERDPOLL_SECRET_KEY`

NerdPoll cannot store a key it does not own, so you make the new key and give it to the command as `NERDPOLL_NEW_SECRET_KEY`, beside the current `NERDPOLL_SECRET_KEY`:

1. Make the new key and save it in your secret store. Keep the old key until the rotation has succeeded.

   ```bash
   openssl rand -hex 32
   ```

2. Stop NerdPoll.
3. Run `rotate-key` with both keys set. With Docker Compose, where `.env` holds `NERDPOLL_SECRET_KEY`, paste the new key at the prompt so it stays out of shell history:

   ```bash
   read -rsp 'New key: ' NERDPOLL_NEW_SECRET_KEY && export NERDPOLL_NEW_SECRET_KEY
   ```

   ```bash
   docker compose run --rm -e NERDPOLL_NEW_SECRET_KEY nerdpoll rotate-key
   ```

   ```bash
   unset NERDPOLL_NEW_SECRET_KEY
   ```

4. Put the new key in `NERDPOLL_SECRET_KEY` (in `.env`, or the unit's `EnvironmentFile`), and start NerdPoll.
5. Check that a credential test passes, then remove the old key from your secret store, unless older backups still need it.

`NERDPOLL_NEW_SECRET_KEY` is read only by `rotate-key`; the server ignores it.

If you run the command again before step 4, it sees that the database is already under the new key and changes nothing. It says:

> `The database is already under the key in NERDPOLL_NEW_SECRET_KEY, so nothing was changed. Put that key in NERDPOLL_SECRET_KEY, remove NERDPOLL_NEW_SECRET_KEY, and start NerdPoll.`

#### If a rotation stops part-way

The database changes in one transaction. A rotation that fails or is stopped before it commits leaves the database and the key as they were. One that fails says `The key rotation failed, and nothing was changed`.

With `secret.key`, the new key is written to `secret.key.new` before the database changes and renamed over `secret.key` after. If the machine stops between the two, NerdPoll refuses to start and says:

> `A key rotation was interrupted: secret.key.new is in the data folder. Run the rotate-key command again to finish it, then start NerdPoll.`

Run `rotate-key` again. It works out which key the database is under, then does one of two things and says which:

- It finishes the rotation.
- It discards the unused new key, and rotates under a fresh one.

Do not delete `secret.key.new` by hand. It may be the only copy of the key the database is now under.

## Move to another machine or install type

The data folder is the same for a Node.js install and Docker, so moving between them, or to another machine, is a copy:

1. On the old machine, stop NerdPoll and make an [offline backup](#offline-backup).
2. Install NerdPoll on the new machine, at the same or a newer version. See [Install](install.md). Do not start it yet, or stop it if it started and created its own data.
3. [Restore](#restore) the backup into the new data folder. For Docker the owner must be uid 1001; for a Node.js service, the service account.
4. If you use `NERDPOLL_SECRET_KEY`, set the same value on the new machine.
5. Start NerdPoll and sign in with your existing account.
6. With [HTTPS](https.md) on, NerdPoll starts with the same certificate. If the new machine has another name or address, generate or upload a certificate for it.
7. If the address changed, update your reverse proxy and check the NerdGram connections. A URL such as `http://127.0.0.1:8787` means something different inside a container. See [NerdGram](nerdgram.md#nerdgram-on-another-machine-or-in-docker).

## What NerdPoll keeps and for how long

An administrator sets the limits below on **Settings & outputs**. **Collect endpoints**, **Stale after**, and **Remove after** are on each network's form.

### Scans and inventory

| Data | Kept |
| --- | --- |
| Scan history, for discovery and for crypto scans | **Scan history kept per network**: the newest 50 runs of each kind by default, 5 to 1,000. Older runs are removed after each scan. |
| Devices, interfaces, neighbors | Until you delete the device, or a timer removes it. See [When a device is removed](#when-a-device-is-removed). |
| Endpoints (MAC and IP addresses of hosts on access ports) | **Endpoint retention** days after they were last seen: 30 by default, 1 to 365. See [When an endpoint is removed](#when-an-endpoint-is-removed). |
| Change history (what each scan found had changed) | **Change history** days: 90 by default, 1 to 3,650. Older changes are deleted after each scan. Deleting a device or a network keeps its changes, with the device's name. See [Change history](discovery.md#change-history). |
| [Configuration backups](discovery.md#configuration-backups) | **Configuration backups kept per device**: the newest 50 by default, 1 to 1,000. Deleting a device deletes its backups. |

#### When a device is removed

- **By a timer:** when its network's **Remove after** days pass without an answer. This is off by default, and checked after each completed scan. See [Stale devices](discovery.md#stale-devices).
- **By a cloud scan:** a resource that is gone from what the scan read.
- **Not by silence alone:** a device that stops answering is marked **unreachable**, or **no management access** when it still answers TCP. After the network's **Stale after** days it is also marked **stale**.
- **Not with its network:** deleting a network keeps its devices, without a network.

#### When an endpoint is removed

- Endpoints are stored only for networks with **Collect endpoints** on.
- One not seen for **Endpoint retention** days is deleted after the next completed scan of a network of devices.
- A switch keeps at most **Endpoints kept per device** (2,000 by default).
- Turning collection off on a network, or deleting the device, deletes them. See [Endpoints](discovery.md#endpoints).

### Cryptography

| Data | Kept |
| --- | --- |
| [Crypto inventory](crypto.md) (endpoints, certificates, SSH algorithms and host keys) | Until a later crypto scan finds it gone, or the network is deleted. |
| CBOM [snapshots](cbom.md#snapshots) after crypto scans | The whole CBOM of a network's last 30, and the numbers of its last 1,000. These limits are fixed. |
| CBOM snapshots an administrator takes | Until deleted, up to 100 for a network. Deleting a network deletes all its snapshots. |
| [CBOMs from other tools](cbom.md#cboms-from-other-tools) | Until an administrator deletes them, up to 200. |

### Outputs

| Data | Kept |
| --- | --- |
| Webhook deliveries (what was sent to each endpoint, with device names and addresses) | **Delivery log (days)** once delivered or failed: 30 by default, 1 to 365. Checked every 30 seconds. Deleting an endpoint deletes its deliveries. See [The delivery log](webhooks.md#the-delivery-log). |
| HTTP feed deliveries (when each network was sent, how it went, and the body's size and device count, not the body) | **Delivery log (days)** once delivered, failed, or replaced. Checked every 30 seconds. Deleting a feed deletes its deliveries. See [Retries and the delivery log](integrations.md#retries-and-the-delivery-log). |
| What each NerdGram connection sent (each diagram's path in NerdGram, when it was last sent, its device count, and how the last send went) | One row per diagram, replaced at each send. Deleting the network, or the connection, deletes its rows. The diagrams stay in NerdGram. |

### Accounts and setup

| Data | Kept |
| --- | --- |
| Audit log | Forever. NerdPoll never prunes it. |
| Sessions | Until they expire (idle and maximum age), the user signs out, or they are revoked. |
| Users, credentials, networks, MIBs, NerdGram connections, HTTP feeds, NetBox connections, webhook endpoints, API tokens | Until an administrator deletes them, or an operator the MIBs. Deleted rows are overwritten in the database (`secure_delete`). |

### Outside the data folder

NerdPoll writes nothing to disk outside the data folder, apart from short-lived temporary files while `verify-backup` checks a backup. Logs go to standard output and standard error. How long they are kept is up to systemd's journal or Docker's log driver.

## Remove all data

To start over or retire NerdPoll, stop it and delete the data folder (Node.js) or the volume (Docker):

```bash
docker compose down
```

```bash
docker volume rm nerdpoll-data
```

The next start creates a new database, a new key, and a new admin password. Revoke the NerdGram and NetBox tokens NerdPoll used in those apps, and remove NerdPoll's device accounts and SNMP users if you no longer need them. Destroy old backups the same way you would old password vault exports.

## See also

- [Install](install.md)
- [Upgrading](upgrading.md)
- [Security](security.md)
- [Configuration](configuration.md)
- [Troubleshooting](troubleshooting.md)
