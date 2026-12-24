# Upgrading

How to move an install to a newer NerdPoll, and back again if you need to.

[Back to the documentation index](README.md)

## Contents

- [Before you upgrade](#before-you-upgrade)
- [Upgrade a Docker install](#upgrade-a-docker-install)
- [Upgrade a Node.js install](#upgrade-a-nodejs-install)
- [Upgrade a cluster](#upgrade-a-cluster)
- [After the upgrade](#after-the-upgrade)
- [What happens to your data](#what-happens-to-your-data)
- [Roll back](#roll-back)
- [Upgrade Node.js](#upgrade-nodejs)
- [Notes for each version](#notes-for-each-version)
- [See also](#see-also)

## Before you upgrade

1. Read the `## Unreleased` section, or the release you are moving to, in the [changelog](../CHANGELOG.md). Bullets that start with **Upgrade:** need action from you.
2. Make a backup, and keep the key with it. The [`backup` command](data-and-backups.md#online-backup) makes one and checks it before you stop NerdPoll; an [offline backup](data-and-backups.md#offline-backup) of the whole data folder also works, since you stop NerdPoll for the upgrade anyway. Run `backup` with the version you have now, before you move the checkout; a version from before the command was added needs the offline backup.
3. Pick a quiet time. A scan that is running when NerdPoll stops resumes where it left off when it starts again, and a queued one stays queued; scheduled scans that fall due while it is stopped run at the next scheduler check after it starts. A resumed scan runs on the new version, so a scan between two releases may read some devices with each.

Releases are tagged `vX.Y.Z`. Move a checkout to the new tag, or Docker to the new [published image](install.md#the-published-image); see [Releases](releases.md).

## Upgrade a Docker install

### Upgrade the published image

If you run the [published image](install.md#the-published-image) on the `latest` tag, make the backup first, then from the folder with `compose.yaml`:

```bash
docker compose pull nerdpoll
```

```bash
docker compose up -d
```

Compose replaces the container with the newest release and keeps the `nerdpoll-data` volume. With `pull_policy: always`, any `docker compose up -d` does this, so make the backup before every one. On a pinned tag such as `1.0.5`, change the tag in `compose.override.yaml` to the new version first.

### Upgrade a build from the checkout

From the folder with `compose.yaml`:

```bash
git pull --ff-only
```

```bash
docker compose up -d --build
```

Compose builds the new image, replaces the container, and keeps the `nerdpoll-data` volume. If you changed `compose.yaml` yourself, `git pull` may stop with a conflict; keep your own settings in `compose.override.yaml` and a `.env` file instead, so the shipped file can change freely. See [Set options for the container](install.md#set-options-for-the-container).

Old images stay on disk. Remove unused ones when you are sure you do not need to go back:

```bash
docker image prune
```

## Upgrade a Node.js install

With the systemd service from [Install](install.md#run-it-as-a-service):

```bash
sudo systemctl stop nerdpoll
```

```bash
cd /opt/nerdpoll1337
```

```bash
sudo git pull --ff-only
```

```bash
sudo npm ci --prefix server
```

```bash
sudo npm ci --prefix client
```

```bash
sudo npm run build
```

```bash
sudo systemctl start nerdpoll
```

If you run NerdPoll from a checkout in a terminal, do the same without `sudo` and without systemd: stop it, pull, run both `npm ci` commands and `npm run build`, then `npm start`.

Always use `npm ci`, not `npm install`. `npm ci` installs exactly what the lockfiles name, which is what was tested.

## Upgrade a cluster

The nodes of a [cluster](distributed.md) work together only when they all run the same version. Upgrade them in this order, each as above:

1. **The HA master**, if there is one. Until the master runs the new version too, it copies nothing and does not take over by itself. **High availability** on the master says so.
2. **The master**, right after. The slaves keep trying until it is back, and the HA master takes a whole new copy.
3. **The slaves**, in any order. Until it is upgraded, a slave shows **Other version** and is given no work. A network that only it polls waits: its scans fail and say so, and its devices keep the state they had.

Back up the master before you start. If the master does not come back after its upgrade, **Take over** on the HA master makes it the master, with the copy it had when you upgraded it.

Do not upgrade the master first: with it stopped for more than 30 seconds, the HA master takes over with the old version, and the upgraded one cannot copy from it.

A cluster without an HA master: the master first, then the slaves.

## After the upgrade

- Check the version and that the server answers:

  ```bash
  curl -s http://127.0.0.1:8790/api/health
  ```

- Watch the log for warnings: `journalctl -u nerdpoll -f`, or `docker compose logs -f nerdpoll`.
- Sign in and reload the page once, so the browser loads the new web app.
- Run a scan of a small network and a NerdGram **Test**.

## What happens to your data

The data folder is never replaced. At start, NerdPoll checks which database changes (migrations) it has applied, and applies any new ones in order, each in one transaction. If one fails, NerdPoll stops with an error and the database stays as it was before that migration: the migrations before it stay applied, and the next start tries that one again.

Everything carries over: the encryption key, users with their passwords, authenticators, and unused recovery codes, sessions, settings, credentials and every stored secret, MIBs, networks and their schedules, scan history, the inventory with its interfaces and neighbors, NerdGram connections, and the audit log. Each row keeps its id, so links and bookmarks to a device or a scan still work. What later versions added, such as change history, starts empty and fills from the next scan. Sessions stay valid, so people stay signed in, unless NerdPoll is stopped longer than the [session idle timeout](configuration.md#environment-variables) (30 minutes by default). A password hashed by an earlier version is hashed again with the current settings the next time its user signs in.

You can check, before the upgrade, that the new version upgrades your database cleanly: once the new version is built or pulled, and before you start it, run its [`verify-backup`](data-and-backups.md#verify-a-backup) on the backup you made. For a database from an earlier version it says `Schema: migration <n>, from an older NerdPoll.` and that the newer migrations apply cleanly. It works on a copy and never changes the backup.

A test builds a database as the first version left it, with data in every table, and checks that the current version upgrades it this way: the same schema as a new install, every row and value kept, every stored secret readable, the old sign-ins working, and a scan running on it. The browser acceptance suite starts a NerdPoll on such a database, signs in, and uses its inventory and NerdGram connection.

Migrations only go forward. An older NerdPoll does not know how to undo a newer one, or what its changes mean, so it refuses to start on a database a newer version has changed:

```text
This database was changed by a newer NerdPoll (migration 22; this version knows up to 21), so this version does not start on it. Start the newer version, or restore the backup made before the upgrade.
```

It changes nothing when it refuses. Rolling back therefore means restoring a backup.

## Roll back

1. Stop NerdPoll.
2. Move the checkout back: `git checkout <commit-or-tag>` (`git log` shows the commits; the one you came from is in `git reflog`).
3. Rebuild: for Docker `docker compose up -d --build` after step 4; for Node.js both `npm ci` commands and `npm run build`.
4. [Restore](data-and-backups.md#restore) the backup you made before the upgrade. The old version refuses to start on the database the newer one changed (`This database was changed by a newer NerdPoll`), so this step is needed. If you [rotated the key](data-and-backups.md#rotate-the-key) after that backup, restore the key it was made with too.
5. Start NerdPoll.

Anything that changed after the backup, such as scans and new devices, is lost. Run the scans again.

## Upgrade Node.js

For a Node.js install, NerdPoll needs Node.js 24 LTS, version 24.11.0 or later. You can move to a newer Node.js 24 release, or a later LTS line, at any time. NerdPoll has no native add-ons, so nothing needs rebuilding: stop NerdPoll, upgrade Node.js with your package manager (for NodeSource, run the setup script for the new major line, then `sudo apt-get install -y nodejs`), and start NerdPoll again. The Docker image carries its own Node.js and changes it only through a NerdPoll update.

If you run NerdPoll on Node.js 22, upgrade to Node.js 24 before you update NerdPoll: earlier builds ran on Node.js 22.13 or later, and current builds refuse to install (`npm ci` stops with `EBADENGINE`) or start on it. On Ubuntu and Debian with NodeSource, download and run `https://deb.nodesource.com/setup_24.x`, then `sudo apt-get install -y nodejs`. Check that `node -v` prints `v24.11.0` or later.

## Notes for each version

### 1.0.5

The first release. If you ran a checkout of `main` from before it, read the **Upgrade:** bullets in its [changelog](../CHANGELOG.md) section: the database migrations run by themselves at the first start, and the built-in admin is asked to set up two-factor sign-in if it has not. A later release that needs action from you lists it here and as **Upgrade:** bullets.

## See also

- [Releases](releases.md)
- [Data and backups](data-and-backups.md)
- [Install](install.md)
- [Troubleshooting](troubleshooting.md)
