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
2. Make a backup, and make sure you have the key it needs. Use one of:
   - The [`backup` command](data-and-backups.md#online-backup), which makes one and checks it before you stop NerdPoll. Run it with the version you have now, before you move the checkout.
   - An [offline backup](data-and-backups.md#offline-backup) of the whole data folder, since you stop NerdPoll for the upgrade anyway. A version from before the `backup` command was added needs this one.
3. Pick a quiet time. Stopping NerdPoll affects scans like this:
   - **Running:** it resumes where it left off when NerdPoll starts again. It resumes on the new version, so it may read some devices with each.
   - **Queued:** it stays queued.
   - **Scheduled:** one that falls due while NerdPoll is stopped runs at the next scheduler check after it starts.

Releases are tagged `vX.Y.Z`. Move a checkout to the new tag, or Docker to the new [published image](install.md#the-published-image); see [Releases](releases.md).

## Upgrade a Docker install

### Upgrade the published image

`compose.yaml` runs the [published image](install.md#the-published-image) on the `latest` tag. Make the backup first, then from the folder with `compose.yaml`:

```bash
docker compose pull
```

```bash
docker compose up -d
```

Compose replaces the container with the newest release and keeps the `nerdpoll-data` volume. Without the pull, `docker compose up -d` keeps the version you have. The exception is a `compose.override.yaml` with `pull_policy: always`: then every `docker compose up -d` can upgrade.

On a pinned tag such as `1.8.0`, change the tag in `compose.override.yaml` to the new version first.

### Upgrade a build from the checkout

This is for an image you [build yourself](install.md#build-the-image-from-a-checkout). From the checkout:

```bash
git pull --ff-only
```

```bash
docker compose -f compose.yaml -f compose.build.yaml up -d --build
```

Compose builds the new image, replaces the container, and keeps the `nerdpoll-data` volume.

If you changed `compose.yaml` yourself, `git pull` may stop with a conflict. Keep your own settings in `compose.override.yaml` and a `.env` file instead, so the shipped file can change freely. See [Set options for the container](install.md#set-options-for-the-container).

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

If you run NerdPoll from a checkout in a terminal, do the same without `sudo` and without systemd. Stop it with Ctrl+C or [`npm stop`](install.md#in-a-terminal), pull, run both `npm ci` commands and `npm run build`, then run `npm start`.

Always use `npm ci`, not `npm install`. `npm ci` installs exactly what the lockfiles name, which is what was tested.

## Upgrade a cluster

The nodes of a [cluster](distributed.md) work together only when they all run the same version. Upgrade them in this order, each as above:

1. **The HA master**, if there is one. Until the master runs the new version too, it copies nothing and does not take over by itself. **High availability** on the master says so.
2. **The master**, right after. The slaves keep trying until it is back, and the HA master takes a whole new copy.
3. **The slaves**, in any order. Until it is upgraded, a slave shows **Other version** and is given no work. A network that only it polls waits: its scans fail and say so, and its devices keep the state they had.
4. **The [polling agents](agent.md#update-it)**, from the upgraded master. **Update** in the list under **Polling agents** does it over SSH.

Back up the master before you start. If the master does not come back after its upgrade, **Take over** on the HA master makes it the master, with the copy it had when you upgraded it.

Do not upgrade the master first: with it stopped for more than 30 seconds, the HA master takes over with the old version, and the upgraded one cannot copy from it.

In a cluster without an HA master, upgrade the master first, then the slaves.

## After the upgrade

- Check the version and that the server answers:

  ```bash
  curl -s http://127.0.0.1:8790/api/health
  ```

  With [HTTPS](https.md) on, use `curl -sk https://127.0.0.1:8790/api/health`.

- Watch the log for warnings: `journalctl -u nerdpoll -f`, or `docker compose logs -f nerdpoll`.
- Sign in and reload the page once, so the browser loads the new web app.
- Run a scan of a small network and a NerdGram **Test**.

## What happens to your data

The data folder is never replaced. At start, NerdPoll checks which database changes (migrations) it has applied, and applies any new ones in order, each in one transaction.

If one fails, NerdPoll stops with an error and the database stays as it was before that migration. The migrations before it stay applied, and the next start tries that one again.

### What carries over

Everything carries over:

- **Accounts:** users with their passwords, authenticators, and unused recovery codes, and sessions.
- **Setup:** the encryption key, settings, credentials and every stored secret, MIBs, and networks and their schedules.
- **Data:** scan history, the inventory with its interfaces and neighbors, NerdGram connections, and the audit log.

Some details:

- **Links:** each row keeps its id, so links and bookmarks to a device or a scan still work.
- **New features:** what later versions added, such as change history, starts empty and fills from the next scan.
- **Sessions** stay valid, so people stay signed in. The exception is when NerdPoll is stopped longer than the [session idle timeout](configuration.md#environment-variables) (30 minutes by default).
- **Passwords** hashed by an earlier version are hashed again with the current settings the next time their user signs in.

### Check your database before the upgrade

You can check that the new version upgrades your database cleanly:

1. Build or pull the new version, but do not start it.
2. Run its [`verify-backup`](data-and-backups.md#verify-a-backup) on the backup you made.

For a database from an earlier version it says `Schema: migration <n>, from an older NerdPoll.` and that the newer migrations apply cleanly. It works on a copy and never changes the backup.

### How upgrades are tested

A test builds a database as the first version left it, with data in every table, and upgrades it with the current version. It checks that:

- the schema is the same as a new install's;
- every row and value is kept, and every stored secret is readable;
- the old sign-ins work, and a scan runs on it.

The browser acceptance suite starts a NerdPoll on such a database, signs in, and uses its inventory and NerdGram connection.

### Going back

Migrations only go forward. An older NerdPoll does not know how to undo a newer one, or what its changes mean. It refuses to start on a database a newer version has changed:

```text
This database was changed by a newer NerdPoll (migration 22; this version knows up to 21), so this version does not start on it. Start the newer version, or restore the backup made before the upgrade.
```

It changes nothing when it refuses. Rolling back therefore means [restoring a backup](#roll-back).

## Roll back

1. Stop NerdPoll.
2. Move back to the version you came from:
   - **A checkout:** `git checkout <commit-or-tag>`. `git log` shows the commits; the one you came from is in `git reflog`.
   - **The published image:** name the old version's tag, such as `1.0.5`, in `compose.override.yaml`.
3. For Node.js, rebuild with both `npm ci` commands and `npm run build`. A Docker build waits for step 5.
4. [Restore](data-and-backups.md#restore) the backup you made before the upgrade.
   - This step is needed. The old version refuses to start on the database the newer one changed (`This database was changed by a newer NerdPoll`).
   - If you [rotated the key](data-and-backups.md#rotate-the-key) after that backup, restore the key it was made with too.
   - With Docker, leave out the last command, `docker compose start`. It would start the newer version, which upgrades the database again.
5. Start NerdPoll. With Docker, use `docker compose up -d` for the published image, or `docker compose -f compose.yaml -f compose.build.yaml up -d --build` for a checkout. A checkout from before `1.2.1` has no `compose.build.yaml`: use `docker compose up -d --build` there.

Anything that changed after the backup, such as scans and new devices, is lost. Run the scans again.

## Upgrade Node.js

For a Node.js install, NerdPoll needs Node.js 24 LTS, version 24.11.0 or later. You can move to a newer Node.js 24 release, or a later LTS line, at any time. NerdPoll has no native add-ons, so nothing needs rebuilding.

1. Stop NerdPoll.
2. Upgrade Node.js with your package manager. For NodeSource, run the setup script for the new major line, then `sudo apt-get install -y nodejs`.
3. Start NerdPoll again.

The Docker image carries its own Node.js and changes it only through a NerdPoll update.

### From Node.js 22

Upgrade to Node.js 24 before you update NerdPoll. Earlier builds ran on Node.js 22.13 or later. Current builds refuse to start on it, and to install: `npm ci` stops with `EBADENGINE`.

On Ubuntu and Debian with NodeSource, download and run `https://deb.nodesource.com/setup_24.x`, then `sudo apt-get install -y nodejs`. Check that `node -v` prints `v24.11.0` or later.

## Notes for each version

### 1.0.5

The first release. If you ran a checkout of `main` from before it, read the **Upgrade:** bullets in its [changelog](../CHANGELOG.md) section. The database migrations run by themselves at the first start. The built-in admin is asked to set up two-factor sign-in if it has not.

### 1.1.0

Moving from `1.0.5`, the database upgrades itself at the first start, and connections, credentials, and networks keep working. These are off until you turn them on: crypto scans, gNMI, configuration backups, clusters, single sign-on, and the MCP server.

Check these before you upgrade:

| If you | Then |
| --- | --- |
| Have a script that creates or changes a NerdGram connection with an `http://` address | Send `allowHttp: true` with it. Saved connections get it by themselves. |
| Have a script that filters devices, scans, the audit log, or `GET /api/mibs/translate` | Check its parameters' names. One NerdPoll does not know now answers `400`. Before, it was ignored. |
| Send diagrams to NerdGram | After the next sync, NerdPoll also tags the diagram, names a baseline version, and checks it against NerdGram's cable, IP, and VLAN plans. Each is a choice under **Edit** on the connection. |
| Gave out an API token with the admin role | It can now read users (names, emails, and phone numbers) and list API tokens, never a token itself. Delete one that should not. |

Going back to `1.0.5` needs the backup you made before the upgrade. See [Roll back](#roll-back).

### 1.2.0

Moving from `1.1.0` needs no action beyond a backup. The database upgrades itself at the first start, and everything keeps working. The two new features do nothing until you use them:

- **[AI identification](ai.md)** is off, and sends nothing, until an administrator turns it on.
- **[Polling agents](agent.md):** NerdPoll changes no switch until an administrator installs an agent on one.

Two notes:

- **A cluster:** upgrade every node, in the [usual order](#upgrade-a-cluster). Nodes on `1.1.0` get no work from a master on `1.2.0`.
- **Ollama on the Docker host, on Linux:** take the new `compose.yaml` too. It lets the container reach the host as `host.docker.internal`.

Going back to `1.1.0` needs the backup you made before the upgrade. See [Roll back](#roll-back).

### 1.2.1

Moving from `1.2.0` needs a backup, and one change if you build the Docker image yourself. The database upgrades itself at the first start, and your NerdGram connections keep working as they are.

**If you build the image from a checkout:** `compose.yaml` now runs the published image, and `docker compose up -d --build` no longer builds. Use both files instead, or name them once in `.env`. See [Build the image from a checkout](install.md#build-the-image-from-a-checkout).

```bash
docker compose -f compose.yaml -f compose.build.yaml up -d --build
```

Other notes:

- **The published image:** a `compose.override.yaml` that names it is no longer needed, and still works. Without `pull_policy: always`, only `docker compose pull` moves you to a new release.
- **Both apps in Docker:** if you joined them with `docker network connect`, move that into `compose.override.yaml`, and fill in **Address for links**. See [Both in Docker on one host](nerdgram.md#both-in-docker-on-one-host).
- **A cluster:** upgrade every node, in the [usual order](#upgrade-a-cluster). Nodes on `1.2.0` get no work from a master on `1.2.1`.
- **Polling agents** are nodes too. [Update each one](agent.md#update-it) once the master is upgraded.

Going back to `1.2.0` needs the backup you made before the upgrade. See [Roll back](#roll-back).

### 1.3.0

Moving from `1.2.1` needs a backup, and a new `compose.yaml` if you use Docker Compose. The database upgrades itself at the first start. NerdPoll stays on plain HTTP, and nothing changes for browsers, scripts, or MCP clients, until an administrator turns [HTTPS](https.md) on.

**With Docker Compose:** take the new `compose.yaml` before you turn HTTPS on, or add this line under `environment:` in yours. It lets `NERDPOLL_HTTPS=off` reach the container, which is the way back in if a certificate locks you out. See [If you cannot get in over HTTPS](https.md#if-you-cannot-get-in-over-https).

```yaml
      NERDPOLL_HTTPS: ${NERDPOLL_HTTPS:-}
```

Other notes:

- **HTTPS through a reverse proxy** keeps working. NerdPoll needs no certificate of its own there.
- **When you turn HTTPS on,** plain HTTP stops. Change the address in scripts, monitoring, and MCP clients to `https://`. See [Change what connects to NerdPoll](https.md#change-what-connects-to-nerdpoll).
- **A cluster:** upgrade every node, in the [usual order](#upgrade-a-cluster). Nodes on `1.2.1` get no work from a master on `1.3.0`. Each node has its own certificate for its web interface.
- **Polling agents** are nodes too. [Update each one](agent.md#update-it) once the master is upgraded.

Going back to `1.2.1` needs the backup you made before the upgrade. See [Roll back](#roll-back).

### 1.3.1

Moving from `1.3.0` needs no action beyond a backup. The database does not change, and HTTPS, scripts, and MCP clients keep working as they are.

What moved in the web interface:

| Before | Now |
| --- | --- |
| **Settings & outputs**, **Cluster**, **Users**, **API tokens**, and **Audit log** in the menu | Tabs behind **Settings**, at the foot of the menu |
| A button for each kind on **Credentials** | One menu, **Add credential** |
| **Download CSV** on **Crypto inventory** | **Export CSV** |

Other notes:

- **A cluster:** upgrade every node, in the [usual order](#upgrade-a-cluster). Nodes on `1.3.0` get no work from a master on `1.3.1`.
- **Polling agents** are nodes too. [Update each one](agent.md#update-it) once the master is upgraded.

Going back to `1.3.0` does not need the backup, because both versions use the same database. Skip step 4 of [Roll back](#roll-back).

### 1.4.0

Moving from `1.3.1` needs no action beyond a backup. The database upgrades itself at the first start, and HTTPS, scripts, and MCP clients keep working as they are.

If [AI identification](ai.md) is off, it stays off, and what NerdPoll draws and sends does not change. If you use it, check these:

| What changes | What you can do |
| --- | --- |
| Hosts you accepted are drawn on the Map, and in NerdGram's diagrams after the next sync | To keep them off, turn off **Draw identified hosts** (**Draw accepted hosts** in 1.4.0 and 1.5.0) under [**Unknown hosts**](features.md#unknown-hosts) |
| **Unknown hosts** lists more: neighbors, hosts on switch ports, and addresses that answer TCP | A run without a filter asks about these too, up to the limit you set. With a cloud provider, each question is billed |
| The [topology](api.md#topology-links) and HTTP feeds can have links of the kind `port`, and the field `identified` | Check a script that expects only the kinds it knows |

**Ask after each discovery scan** and **Send VLAN names and port descriptions** are off until you turn them on.

Other notes:

- **From a checkout, with Node.js:** stop `1.3.1` with Ctrl+C before you pull. `npm stop` came with `1.4.0`.
- **A cluster:** upgrade every node, in the [usual order](#upgrade-a-cluster). Nodes on `1.3.1` get no work from a master on `1.4.0`.
- **Polling agents** are nodes too. [Update each one](agent.md#update-it) once the master is upgraded.

Going back to `1.3.1` needs the backup you made before the upgrade. See [Roll back](#roll-back).

### 1.5.0

Moving from `1.4.0` needs no action. The database does not change, and settings, scripts, and MCP clients keep working as they are.

Other notes:

- **A cluster:** upgrade every node, in the [usual order](#upgrade-a-cluster). Nodes on `1.4.0` get no work from a master on `1.5.0`.
- **Polling agents** are nodes too. [Update each one](agent.md#update-it) once the master is upgraded.

Going back to `1.4.0` does not need the backup, because both versions use the same database. Skip step 4 of [Roll back](#roll-back).

### 1.6.0

Moving from `1.5.0` needs no action beyond a backup. The database upgrades itself at the first start, and settings, scripts, and MCP clients keep working as they are.

What you may notice:

| What changes | What you can do |
| --- | --- |
| Turning AI identification off keeps the names you accepted. If it is off now, names you once accepted show again on the Map, in the migration plan, and in NerdGram's diagrams | Use **Forget** on a host's row under **Devices** › [**Unknown hosts**](features.md#unknown-hosts), or turn off **Draw identified hosts** there |
| **Changes**, a device's **History**, and `GET /api/changes` also have what crypto scans and plan checks found | Check a script that expects only the [kinds](api.md#routes) it knows |
| What a crypto scan finds belongs to the device that holds the address on [any interface](crypto.md#which-device-an-address-belongs-to) | A finding that had no device may now have one |
| The CSV of **Credentials** has two more columns at the end, `deviceCount` and `protection` | Check a script that counts columns |

The new [webhook events](webhooks.md#events) are off for the webhooks you have, until you tick them.

Other notes:

- **A cluster:** upgrade every node, in the [usual order](#upgrade-a-cluster). Nodes on `1.5.0` get no work from a master on `1.6.0`.
- **Polling agents** are nodes too. [Update each one](agent.md#update-it) once the master is upgraded.

Going back to `1.5.0` needs the backup you made before the upgrade. See [Roll back](#roll-back).

### 1.7.0

Moving from `1.6.0` needs no action beyond a backup. The database upgrades itself at the first start, and settings, scripts, webhooks, and MCP clients keep working as they are.

What you may notice:

| What changes | What you can do |
| --- | --- |
| The CSV of crypto **Findings** has four more columns at the end, `accepted_by`, `accepted_at`, `accepted_reason`, and `accepted_until` | Check a script that counts columns |
| The menu has two more pages, **Subnets & VLANs** and **Configurations** | Nothing. Configurations is empty until a network has [configuration backups](discovery.md#configuration-backups) on |

The new [webhook event](webhooks.md#events) `config.rule_broken` is off for the webhooks you have, until you tick it.

Other notes:

- **A cluster:** upgrade every node, in the [usual order](#upgrade-a-cluster). Nodes on `1.6.0` get no work from a master on `1.7.0`.
- **Polling agents** are nodes too. [Update each one](agent.md#update-it) once the master is upgraded.

Going back to `1.6.0` needs the backup you made before the upgrade. See [Roll back](#roll-back).

### 1.8.0

Moving from `1.7.0` needs no action beyond a backup. The database upgrades itself at the first start, and everyone keeps the role they have.

What you may notice:

| What changes | What you can do |
| --- | --- |
| Devices that had no model get one when the new version starts, also in exports, NerdGram diagrams, and the NetBox, Ansible, and feed outputs | Nothing. In NetBox, such a device gets its product name as its device type in place of its platform |
| After the next scan, many Cisco devices shown as **Cisco IOS** are **Cisco IOS-XE** | If a [configuration rule](configurations.md) or a filter of your own is for the platform `Cisco IOS`, add one for `Cisco IOS-XE` |
| After the next scan, some devices have another vendor, platform, or role, such as UniFi and Check Point devices that were taken for Linux servers | If you set a role yourself and it changed, set it once more, and it stays |
| A MIB file can be 8 MB | Behind a reverse proxy that limits request bodies, allow 12 MB. See [Remote access](configuration.md#remote-access) |
| In the [API](api.md#mib-fields), deleting a MIB that others build on works, where it answered `409` | Check a script that relies on the refusal |

If the SNMP view on your devices is limited, allow the objects in [Facts from the vendor's MIB](discovery.md#facts-from-the-vendors-mib) to get more models, versions, and serial numbers.

Other notes:

- **A cluster:** upgrade every node, in the [usual order](#upgrade-a-cluster). Nodes on `1.7.0` get no work from a master on `1.8.0`.
- **Polling agents** are nodes too. [Update each one](agent.md#update-it) once the master is upgraded.

Going back to `1.7.0` needs the backup you made before the upgrade. See [Roll back](#roll-back).

### Later releases

A later release that needs action from you lists it here and as **Upgrade:** bullets.

## See also

- [Releases](releases.md)
- [Data and backups](data-and-backups.md)
- [Install](install.md)
- [Troubleshooting](troubleshooting.md)
