# Data and backups

Where NerdPoll keeps its data, how to back it up and restore it, and how to look after the encryption key.

[Back to the documentation index](README.md)

## Contents

- [What is in the data folder](#what-is-in-the-data-folder)
- [Back up](#back-up)
  - [Offline backup](#offline-backup)
  - [Online backup](#online-backup)
- [Restore](#restore)
- [The encryption key](#the-encryption-key)
- [Move to another machine or install type](#move-to-another-machine-or-install-type)
- [What NerdPoll keeps and for how long](#what-nerdpoll-keeps-and-for-how-long)
- [Remove all data](#remove-all-data)
- [See also](#see-also)

## What is in the data folder

Everything NerdPoll knows lives in one folder: `data/` in the repository for a Node.js install (or `NERDPOLL_DATA_DIR`), and the `nerdpoll-data` volume, mounted at `/data`, in Docker.

| File | What it holds |
| --- | --- |
| `nerdpoll.db` | The database: users, sessions, settings, credentials (encrypted), networks, scan history, devices, interfaces, neighbors, endpoints (when a network collects them), change history, imported MIBs, NerdGram connections, and the audit log. |
| `nerdpoll.db-wal`, `nerdpoll.db-shm` | SQLite's write-ahead log and its index. They exist while NerdPoll runs and hold changes not yet merged into `nerdpoll.db`. |
| `secret.key` | The key that encrypts every stored secret. Not present when you set `NERDPOLL_SECRET_KEY`. See [The encryption key](#the-encryption-key). |
| `initial-admin-password.txt` | The one-time password of the built-in `admin` account. Written only when NerdPoll creates or resets that account. NerdPoll deletes it when the built-in admin's password is changed. |

NerdPoll creates the folder with mode 0700 and every file in it with mode 0600, so only the account that runs NerdPoll (uid 1001 in Docker) can read them. Imported MIBs are stored in the database, not as files.

## Back up

A backup is the database plus the key. With only the database you keep your networks, inventory, and users, but every stored secret is lost. With both, anyone who has the backup has your device credentials, so store it like a password vault: encrypted, and not on the same machine.

### Offline backup

The simplest backup that is always consistent: stop NerdPoll, copy the folder, start it again. A scan that is running when you stop it is marked as failed at the next start.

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

Docker, with the `nerdpoll-data` volume. This uses the NerdPoll image itself to read the volume, so nothing else is downloaded:

```bash
docker compose stop
```

```bash
docker run --rm --user 0 --entrypoint tar -v nerdpoll-data:/data:ro -v "$PWD":/backup nerdpoll1337:local -czf /backup/nerdpoll-backup-$(date +%F).tar.gz -C /data .
```

```bash
docker compose start
```

With a bind mount, stop the container and archive the host folder with `tar` as for a Node.js install.

### Online backup

To back up without stopping NerdPoll, ask SQLite for a consistent copy of the database with Node's built-in `node:sqlite` module. It is safe while scans run; changes made during the copy are not in it.

Node.js install, from the repository folder (adjust the path if `NERDPOLL_DATA_DIR` points elsewhere):

```bash
node -e "const { DatabaseSync, backup } = require('node:sqlite'); backup(new DatabaseSync('data/nerdpoll.db', { readOnly: true }), 'nerdpoll-backup.db').then(() => console.log('Backup written.'))"
```

Docker. The copy is written into the volume, then copied out and removed:

```bash
docker compose exec nerdpoll node -e "const { DatabaseSync, backup } = require('node:sqlite'); backup(new DatabaseSync('/data/nerdpoll.db', { readOnly: true }), '/data/nerdpoll-backup.db').then(() => console.log('Backup written.'))"
```

```bash
docker compose cp nerdpoll:/data/nerdpoll-backup.db ./nerdpoll-backup-$(date +%F).db
```

```bash
docker compose exec nerdpoll rm /data/nerdpoll-backup.db
```

The key does not change, so back up `secret.key` once (or keep `NERDPOLL_SECRET_KEY` in your secret store) and store it apart from the database copies. Node.js may print an `ExperimentalWarning` for `node:sqlite`; the backup is still complete.

A copied file is readable by whoever can read the folder you put it in. Keep backups in a folder only you can read, or set `chmod 600` on them.

Do not copy `nerdpoll.db` with `cp` or a file-level snapshot while NerdPoll runs: recent changes are in `nerdpoll.db-wal`, and a copy taken mid-write can be unusable.

## Restore

1. Stop NerdPoll.
2. Delete `nerdpoll.db-wal` and `nerdpoll.db-shm` from the data folder if they exist. A leftover write-ahead log from the old database must not be applied to the restored one.
3. Put the backed-up `nerdpoll.db` in the data folder, and `secret.key` too unless you use `NERDPOLL_SECRET_KEY`. Keep the owner and mode: the files must belong to the account that runs NerdPoll (uid 1001 in Docker) and be mode 0600.
4. Start NerdPoll. It applies any newer database migrations at start.

Docker, from an offline backup archive:

```bash
docker compose stop
```

```bash
docker run --rm --user 0 --entrypoint sh -v nerdpoll-data:/data -v "$PWD":/backup nerdpoll1337:local -c 'rm -rf /data/* && tar -xzf /backup/nerdpoll-backup-2026-12-18.tar.gz -C /data && chown -R 1001:1001 /data && chmod 700 /data && chmod 600 /data/*'
```

```bash
docker compose start
```

Sessions in the restored database are those of the backup, so people may need to sign in again. A backup from before a password change restores the old password.

## The encryption key

Every stored secret (SNMP communities, SNMPv3 passphrases, SSH passwords and keys, cloud keys, NerdGram tokens, webhook addresses and signing secrets, and authenticator secrets for two-factor sign-in) is encrypted with one 256-bit key. NerdPoll takes it from `NERDPOLL_SECRET_KEY` when that is set, and otherwise from `secret.key` in the data folder, which it creates at first start. See [Security](security.md#stored-credentials) for how the encryption works.

### Keep the key outside the data folder

Keeping the key apart from the database means a stolen database or backup is useless on its own. To move an existing key into the environment:

1. Read the key from the data folder. It is 64 hex characters.

   ```bash
   sudo cat /var/lib/nerdpoll/secret.key
   ```

2. Store it in your secret store, and give it to NerdPoll as `NERDPOLL_SECRET_KEY` (for example in the systemd unit's `EnvironmentFile`, or in a `.env` file next to `compose.yaml` that only root can read). See [Configuration](configuration.md#setting-a-variable).
3. Restart NerdPoll and check that a credential test still passes.
4. Then delete `secret.key` from the data folder and from new backups.

When `NERDPOLL_SECRET_KEY` is set, `secret.key` is ignored.

### Start with your own key

To choose the key before the first start, generate one:

```bash
openssl rand -hex 32
```

Set it as `NERDPOLL_SECRET_KEY` before NerdPoll starts for the first time. A base64 value of 32 bytes (`openssl rand -base64 32`) also works.

### If the key is lost or changed

NerdPoll still starts, and everything that is not a secret still works: users and their passwords, networks, the inventory, scan history, MIBs, settings, and the audit log. Anything that needs a secret stops with `A stored secret cannot be decrypted with the current secret key. Enter the secret again, or restore the key it was saved with.`

To recover without the old key:

- Open each credential set, enter its secrets again, and save.
- Open each NerdGram connection, enter the token again, and save.
- Open each webhook endpoint, enter its address (and its signing secret, if it had one) again, and save. Until then its deliveries fail with `The stored address or secret cannot be read with this encryption key. Enter them again in Edit.`
- Users with two-factor sign-in cannot finish signing in. An administrator chooses **Reset 2FA** for each of them on the Users page. If the built-in admin is one of them, use [`NERDPOLL_RESET_ADMIN`](install.md#locked-out-of-the-admin-account).

NerdPoll has no command that re-encrypts stored secrets with a new key. To change the key, follow the steps above with the new key in place.

## Move to another machine or install type

The data folder is the same for a Node.js install and Docker, so moving between them, or to another machine, is a copy:

1. On the old machine, stop NerdPoll and make an [offline backup](#offline-backup).
2. Install NerdPoll on the new machine, at the same or a newer version. See [Install](install.md). Do not start it yet, or stop it if it started and created its own data.
3. [Restore](#restore) the backup into the new data folder. For Docker the owner must be uid 1001; for a Node.js service, the service account.
4. If you use `NERDPOLL_SECRET_KEY`, set the same value on the new machine.
5. Start NerdPoll and sign in with your existing account.
6. If the address changed, update your reverse proxy, and check the NerdGram connections: a URL such as `http://127.0.0.1:8787` means something different inside a container. See [NerdGram](nerdgram.md#nerdgram-on-another-machine-or-in-docker).

## What NerdPoll keeps and for how long

| Data | Kept |
| --- | --- |
| Scan history | The newest runs per network, 50 by default. Older runs are removed after each scan. Change it in **Settings & NerdGram**, from 5 to 1,000. |
| Devices, interfaces, neighbors | Until you delete the device, or its network's **Remove after** days pass without an answer (off by default; checked after each completed scan; see [Stale devices](discovery.md#stale-devices)). Otherwise a device that stops answering is marked **unreachable** (or **no management access** when it still answers TCP), and **stale** after the network's **Stale after** days, not removed. A cloud scan removes a resource that is gone from what it read. Deleting a network keeps its devices, without a network. |
| Endpoints (MAC and IP addresses of hosts on access ports) | Only for networks with **Collect endpoints** on. One not seen for **Endpoint retention** days (30 by default, 1 to 365) is deleted after the next completed scan of a network of devices. A switch keeps at most **Endpoints kept per device** (2,000 by default). Turning collection off on a network, or deleting the device, deletes them. See [Endpoints](discovery.md#endpoints). |
| Change history (what each scan found had changed) | **Change history** days (90 by default, 1 to 3,650). Older changes are deleted after each scan. Deleting a device or a network keeps its changes, with the device's name. See [Change history](discovery.md#change-history). |
| Webhook deliveries (what was sent to each endpoint, with device names and addresses) | **Webhook delivery log (days)** (30 by default, 1 to 365) once delivered or failed; checked every 30 seconds. Deleting an endpoint deletes its deliveries. See [The delivery log](webhooks.md#the-delivery-log). |
| Audit log | Forever. NerdPoll never prunes it. |
| Sessions | Until they expire (idle and maximum age), the user signs out, or they are revoked. |
| Users, credentials, networks, MIBs, NerdGram connections, webhook endpoints | Until an administrator deletes them. Deleted rows are overwritten in the database (`secure_delete`). |

NerdPoll writes nothing to disk outside the data folder, apart from short-lived temporary files while a MIB is imported. Logs go to standard output and standard error; how long they are kept is up to systemd's journal or Docker's log driver.

## Remove all data

To start over or retire NerdPoll, stop it and delete the data folder (Node.js) or the volume (Docker):

```bash
docker compose down
```

```bash
docker volume rm nerdpoll-data
```

The next start creates a new database, a new key, and a new admin password. Revoke the NerdGram tokens NerdPoll used in NerdGram, and remove NerdPoll's device accounts and SNMP users if you no longer need them. Destroy old backups the same way you would old password vault exports.

## See also

- [Install](install.md)
- [Upgrading](upgrading.md)
- [Security](security.md)
- [Configuration](configuration.md)
- [Troubleshooting](troubleshooting.md)
