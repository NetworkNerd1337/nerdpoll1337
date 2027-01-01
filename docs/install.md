# Install

Run NerdPoll with Docker, or with Node.js on the machine, then sign in for the first time.

[Back to the documentation index](README.md)

## Contents

- [Requirements](#requirements)
  - [Network access](#network-access)
- [Choose Docker or Node.js](#choose-docker-or-nodejs)
- [Docker](#docker)
  - [A folder on the host instead of the volume](#a-folder-on-the-host-instead-of-the-volume)
  - [Set options for the container](#set-options-for-the-container)
  - [The published image](#the-published-image)
  - [Pin a version](#pin-a-version)
  - [Verify the image](#verify-the-image)
  - [Build the image from a checkout](#build-the-image-from-a-checkout)
- [Node.js](#nodejs)
  - [Run it as a service](#run-it-as-a-service)
- [Restart NerdPoll](#restart-nerdpoll)
  - [With Docker Compose](#with-docker-compose)
  - [With docker run](#with-docker-run)
  - [As a Linux service](#as-a-linux-service)
  - [In a terminal](#in-a-terminal)
- [First sign-in](#first-sign-in)
- [Next steps](#next-steps)
- [Locked out of the admin account](#locked-out-of-the-admin-account)
- [Health check](#health-check)
- [See also](#see-also)

## Requirements

| | Docker | Node.js |
| --- | --- | --- |
| Software | Docker Engine with the Compose plugin | Node.js 24 LTS (24.11.0 or later) and npm 11 or later. The image uses Node 24 too. |
| Operating system | Any that runs Linux containers | Linux, macOS, or Windows. The examples use Ubuntu or Debian. |
| Resources | One Node.js process. The database grows with the inventory and the scan history. | Same |
| Network | See [Network access](#network-access) | Same |

NerdPoll needs no internet access to run. Building it downloads npm packages, and the Docker build downloads the base image.

### Network access

Outbound, from NerdPoll:

| Port | To | For |
| --- | --- | --- |
| UDP 161 | Your devices | SNMP |
| TCP 22 | Your devices | SSH |
| TCP 22, 443, and 830 | Your devices | Telling a device with no management access from one that is down |
| TCP 443 by default | Your UniFi console or Catalyst Center, or Meraki, Juniper Mist, or Aruba Central on the internet | [Controllers](controllers.md), on networks that use them |
| TCP 443 for vCenter, TCP 8006 for Proxmox VE, by default | Your vCenter or a Proxmox VE node | [Virtualization hosts](virtualization.md), on networks that use them |
| TCP 9339 by default | Your devices | [gNMI](discovery.md#gnmi-polling), on networks that use it |
| HTTPS | The cloud providers' APIs | Cloud networks |
| HTTPS | Your outputs: NerdGram, HTTP feeds, NetBox, webhooks | The outputs you add |
| HTTPS | Your identity provider | [Single sign-on](users.md#single-sign-on), if you use it |
| The TCP ports of its port list, and with UDP to UDP 500, 4500, and the DTLS and QUIC ports | Your devices | A [crypto scan](crypto.md), when you allow one |

Inbound, NerdPoll needs only the web port (8790 by default). The masters of a [cluster](distributed.md) also need the cluster port (8791 by default) open to the other nodes. For [device messages](discovery.md#device-messages), your devices need to reach UDP 1162 for SNMP traps and UDP 1514 for syslog, if you turn them on.

## Choose Docker or Node.js

- **Docker** is the simplest to run and to keep isolated. It uses a non-root user, a read-only file system, and no Linux capabilities. Choose it unless you have a reason not to.
- **Node.js** suits a machine where you already run Node apps, or a development checkout. You look after the service, the user, and the file permissions yourself.

Both serve the web UI and the API on one port and keep everything in one data folder. You can move from one to the other by copying the data folder. See [Data and backups](data-and-backups.md#move-to-another-machine-or-install-type).

## Docker

Install Docker Engine and the Compose plugin from [docs.docker.com](https://docs.docker.com/engine/install/). On Ubuntu and Debian those are the `docker-ce` and `docker-compose-plugin` packages from Docker's apt repository.

Make a folder for NerdPoll and download its Compose file into it. A checkout of this repository has the file too.

```bash
mkdir nerdpoll && cd nerdpoll
```

```bash
curl -fsSLO https://raw.githubusercontent.com/NetworkNerd1337/nerdpoll1337/main/compose.yaml
```

Then fetch the newest release and start it:

```bash
docker compose pull
```

```bash
docker compose up -d
```

The container is named `nerdpoll1337`, and it:

- runs the [published image](#the-published-image), `ghcr.io/networknerd1337/nerdpoll1337:latest`;
- listens on `127.0.0.1:8790` on the host only;
- runs as uid 1001 with a read-only root file system, no Linux capabilities, and `no-new-privileges`;
- keeps its data in the named volume `nerdpoll-data`, mounted at `/data`;
- restarts unless you stop it, and reports its health to Docker.

SNMP and SSH discovery work from the default bridge network. The container reaches your devices through the host's routing. Nothing else needs to be published, because NerdPoll only sends requests out. The exception is the master of a cluster: see [Make the master](distributed.md#make-the-master).

Check that it started:

```bash
docker compose ps
```

```bash
docker compose logs --tail 20 nerdpoll
```

Then go to [First sign-in](#first-sign-in).

### A folder on the host instead of the volume

To keep the data in a folder you choose, mount it at `/data` in a `compose.override.yaml` next to `compose.yaml`. It takes the place of the volume:

```yaml
services:
  nerdpoll:
    volumes:
      - /srv/nerdpoll-data:/data
```

The folder must be owned by uid 1001:

```bash
sudo mkdir -p /srv/nerdpoll-data
```

```bash
sudo chown -R 1001:1001 /srv/nerdpoll-data
```

If it is not, the container stops at start with `The data directory is not writable. A bind mount must be owned by uid 1001`.

### Set options for the container

`compose.yaml` passes these variables from your shell, or from a `.env` file next to it:

- **Accounts and secrets:** `NERDPOLL_ADMIN_PASSWORD`, `NERDPOLL_RESET_ADMIN`, and `NERDPOLL_SECRET_KEY`.
- **HTTPS:** `NERDPOLL_HTTPS`. See [If you cannot get in over HTTPS](https.md#if-you-cannot-get-in-over-https).
- **Reverse proxy:** `NERDPOLL_COOKIE_SECURE` and `NERDPOLL_TRUST_PROXY`.
- **Cluster:** `NERDPOLL_NODE_NAME`, `NERDPOLL_JOIN`, and `NERDPOLL_CLUSTER_ADDRESS`.

For example:

```bash
NERDPOLL_TRUST_PROXY=1 NERDPOLL_COOKIE_SECURE=true docker compose up -d
```

For any other variable, add it under `environment:` in a `compose.override.yaml` next to `compose.yaml`. Compose reads that file automatically:

```yaml
services:
  nerdpoll:
    environment:
      NERDPOLL_SESSION_IDLE_MINUTES: "60"
      NERDPOLL_LOG_LEVEL: warn
```

Every variable is listed in [Configuration](configuration.md#environment-variables).

### The published image

Each release is published as `ghcr.io/networknerd1337/nerdpoll1337`, for linux/amd64 and linux/arm64. The newest release is `1.9.0`. See [Releases](releases.md).

| Tag | What it names |
| --- | --- |
| `latest` | The newest release. It never names a build of `main` between releases. |
| `1.9` | The newest patch release of 1.9. |
| `1.9.0` | That release. It never moves. |

`compose.yaml` runs `latest`. Docker keeps the `latest` it has until you run `docker compose pull`, so a restart, a reboot, or `docker compose up -d` does not change the version.

**Back up before each `docker compose pull`.** A newer release upgrades the database at its first start, and going back means restoring that backup. See [Upgrading](upgrading.md#upgrade-the-published-image).

### Pin a version

To choose when you move to a new release, name a tag that moves less, `1.9` or `1.9.0`, in `compose.override.yaml`:

```yaml
services:
  nerdpoll:
    image: ghcr.io/networknerd1337/nerdpoll1337:1.9.0
```

Then run `docker compose pull` and `docker compose up -d`.

### Verify the image

Each release's image has:

- a keyless [Sigstore cosign](https://docs.sigstore.dev/) signature. Its certificate names this repository's release workflow and the release tag, so a signature made anywhere else does not match;
- a GitHub build-provenance attestation;
- BuildKit's SBOM and provenance.

The release notes give its digest.

With [cosign](https://docs.sigstore.dev/cosign/system_config/installation/) 2 or later:

```bash
cosign verify ghcr.io/networknerd1337/nerdpoll1337:1.9.0 \
  --certificate-identity "https://github.com/NetworkNerd1337/nerdpoll1337/.github/workflows/release.yml@refs/tags/v1.9.0" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

With the [GitHub CLI](https://cli.github.com/):

```bash
gh attestation verify oci://ghcr.io/networknerd1337/nerdpoll1337:1.9.0 --repo NetworkNerd1337/nerdpoll1337
```

Both print what they checked and exit with an error if the image does not match. To list the packages in the image from its SBOM:

```bash
docker buildx imagetools inspect ghcr.io/networknerd1337/nerdpoll1337:1.9.0 --format '{{ json .SBOM }}'
```

### Build the image from a checkout

`compose.build.yaml` builds the image from the code you have, as `nerdpoll1337:local`, in place of the published one. You need BuildKit, the `docker buildx` plugin. It comes with Docker Desktop, and on Ubuntu and Debian it is the `docker-buildx-plugin` package.

```bash
git clone https://github.com/NetworkNerd1337/nerdpoll1337.git
```

```bash
cd nerdpoll1337
```

```bash
docker compose -f compose.yaml -f compose.build.yaml up -d --build
```

Every `docker compose` command in these guides then needs both files, or it uses the published image. To set that once, name them in a `.env` file next to `compose.yaml`:

```bash
echo 'COMPOSE_FILE=compose.yaml:compose.build.yaml' >> .env
```

After that, plain commands such as `docker compose up -d --build` use your build.

- **With a `compose.override.yaml`:** add it at the end, as in `COMPOSE_FILE=compose.yaml:compose.build.yaml:compose.override.yaml`. Compose reads that file by itself only when you name no others.
- **On Windows:** separate the names with `;`.

## Node.js

Install Node.js 24 LTS, version 24.11.0 or later. On Ubuntu and Debian, the distribution's `nodejs` package is older than that. Use the NodeSource repository, or another source of the Node.js 24 LTS release:

```bash
curl -fsSL https://deb.nodesource.com/setup_24.x -o nodesource_setup.sh
```

```bash
sudo bash nodesource_setup.sh
```

```bash
sudo apt-get install -y nodejs git
```

Check the versions. `node -v` must print `v24.11.0` or later, and `npm -v` `11` or later. With an older Node.js, `npm ci` stops with an `EBADENGINE` error. NerdPoll also refuses to start, and says which version it needs.

```bash
node -v
```

```bash
npm -v
```

Get the code, install the exact dependency versions from the lockfiles, and build:

```bash
git clone https://github.com/NetworkNerd1337/nerdpoll1337.git
```

```bash
cd nerdpoll1337
```

```bash
npm ci --prefix server
```

```bash
npm ci --prefix client
```

```bash
npm run build
```

Start it:

```bash
npm start
```

NerdPoll listens on `127.0.0.1:8790` and keeps its data in `data/` in the project folder. Set `NERDPOLL_DATA_DIR` to put the data elsewhere. The user that runs NerdPoll must own that folder.

Stop it with Ctrl+C, or from any other terminal in the project folder:

```bash
npm stop
```

`npm stop` finds the NerdPoll that uses this data folder, asks it to finish its work, and waits until it has. A running scan goes on at the next start. More about it is under [In a terminal](#in-a-terminal).

Dependency install scripts never run: each `.npmrc` sets `ignore-scripts=true`. See [Supply chain](security.md#supply-chain).

### Run it as a service

On a server, run NerdPoll under systemd as its own user. This example keeps the application in `/opt/nerdpoll1337` and the data in `/var/lib/nerdpoll`.

Get the code into `/opt` and build it there, as above:

```bash
sudo git clone https://github.com/NetworkNerd1337/nerdpoll1337.git /opt/nerdpoll1337
```

```bash
cd /opt/nerdpoll1337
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

The checkout stays owned by root, so the service can read the application but not change it, as in the Docker image.

Create the user the service runs as:

```bash
sudo useradd --system --home-dir /var/lib/nerdpoll --shell /usr/sbin/nologin nerdpoll
```

Create `/etc/systemd/system/nerdpoll.service`:

```ini
[Unit]
Description=NerdPoll1337 network discovery
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=nerdpoll
Group=nerdpoll
WorkingDirectory=/opt/nerdpoll1337
Environment=NERDPOLL_DATA_DIR=/var/lib/nerdpoll
ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning server/dist/index.js
Restart=on-failure
StateDirectory=nerdpoll
StateDirectoryMode=0700
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

`StateDirectory` creates `/var/lib/nerdpoll`, owned by the service user, and keeps it writable while `ProtectSystem=strict` makes the rest of the system read-only for the service. If `node` is not at `/usr/bin/node`, use the path that `command -v node` prints.

Start it and follow the log:

```bash
sudo systemctl daemon-reload
```

```bash
sudo systemctl enable --now nerdpoll
```

```bash
journalctl -u nerdpoll -f
```

Put other variables in the unit as more `Environment=` lines, or in an `EnvironmentFile=` readable only by root. Keep `NERDPOLL_SECRET_KEY` and `NERDPOLL_ADMIN_PASSWORD` out of world-readable files.

## Restart NerdPoll

Most changes in the app count at once. What NerdPoll reads as it starts needs a restart.

| Change | Restart |
| --- | --- |
| A setting in the app, [HTTPS](https.md) on or off, a new certificate, a trusted CA certificate | No |
| An environment variable, such as `NERDPOLL_HTTPS` | Yes |
| The port or the address NerdPoll listens on | Yes |

- Nobody is signed out by a restart, and the data stays.
- Scans that run [go on where they stopped](discovery.md#when-nerdpoll-restarts-during-a-scan).
- The app shows these commands too: **Settings & outputs** › **HTTPS** › **When and how to restart**.

![Restart NerdPoll in the app: what needs no restart and what does, a tab for each way of running NerdPoll, and the commands for Docker Compose.](images/restart-help.png)

### With Docker Compose

Run these in the folder that holds `compose.yaml`. To restart the container:

```bash
docker compose restart
```

**After you change a variable or the port**, in `compose.yaml`, `compose.override.yaml`, or `.env`, use `up -d` instead. It makes a new container with the new setting and keeps the data. A restart, or a stop and start, goes on with the old setting.

```bash
docker compose up -d
```

What each command keeps:

| Command | Container | Data |
| --- | --- | --- |
| `docker compose restart` | Kept | Kept |
| `docker compose stop`, then `start` | Kept | Kept |
| `docker compose up -d` | New, if a setting changed | Kept |
| `docker compose down` | Deleted. `up -d` makes a new one | Kept in the volume `nerdpoll-data` |
| `docker compose down -v` | Deleted | Deleted for good |

In Docker Desktop, the restart, stop, and start buttons under **Containers** do the same as the first two rows. A changed setting needs `docker compose up -d` there too.

### With docker run

For a container you started with `docker run`. Put its name in place of `nerdpoll1337`, if you gave it another. To restart it:

```bash
docker restart nerdpoll1337
```

**After you change a variable or the port**, you need a new container, because a container keeps the settings it was made with.

1. See where the data is. The answer must name a volume or a folder for `/data`. If it does not, the data is lost with the container: make a [backup](data-and-backups.md) first.

```bash
docker inspect --format '{{json .Mounts}}' nerdpoll1337
```

2. Put the old container aside:

```bash
docker stop nerdpoll1337
docker rename nerdpoll1337 nerdpoll1337-old
```

3. Make a new one. Use the options you started NerdPoll with, and change the one you need: `-e` for a variable, `-p` for the port.

```bash
docker run -d --name nerdpoll1337 --restart unless-stopped \
  -p 127.0.0.1:8790:8790 -v nerdpoll-data:/data \
  ghcr.io/networknerd1337/nerdpoll1337:latest
```

In Windows PowerShell:

```powershell
docker run -d --name nerdpoll1337 --restart unless-stopped `
  -p 127.0.0.1:8790:8790 -v nerdpoll-data:/data `
  ghcr.io/networknerd1337/nerdpoll1337:latest
```

Once it works, `docker rm nerdpoll1337-old` deletes the old one.

What each command keeps:

| Command | Container | Data |
| --- | --- | --- |
| `docker restart` | Kept | Kept |
| `docker stop`, then `docker start` | Kept | Kept |
| `docker rm` | Deleted | Kept, when it is in a named volume or a folder |
| `docker volume rm nerdpoll-data` | Kept | Deleted for good |

### As a Linux service

For NerdPoll [under systemd](#run-it-as-a-service):

```bash
sudo systemctl restart nerdpoll
```

**After you change a variable or the port**, restart it the same way. To change one, open the service's settings. Under `[Service]`, write one line for each variable, such as `Environment=PORT=8443`:

```bash
sudo systemctl edit nerdpoll
```

### In a terminal

Stop NerdPoll with Ctrl+C in the window it runs in. Or run this in any other terminal, in the project folder:

```bash
npm stop
```

Then start it again:

```bash
npm start
```

`npm restart` does both in one step.

How `npm stop` works:

- It stops the NerdPoll that uses this data folder, and no other. If you start NerdPoll with `NERDPOLL_DATA_DIR`, set it for `npm stop` too.
- It says `NerdPoll has stopped.` once the process has ended, or `NerdPoll is not running on this data folder.`
- Run it as the user that runs NerdPoll.
- It does not stop a container or `npm run dev`, and says how to stop them. A [Linux service](#as-a-linux-service) is stopped with `sudo systemctl stop nerdpoll`.
- On Windows, NerdPoll ends at once, without finishing what it is sending. The next start goes on from the stored data. Ctrl+C lets it finish.

**To change a variable or the port**, put it in front of the command. It counts for this start only:

```bash
PORT=8443 npm start
```

In Windows PowerShell:

```powershell
$env:PORT = "8443"
npm start
```

Started by another program, such as launchd or pm2? Set the variable and restart NerdPoll there.

## First sign-in

NerdPoll creates one built-in administrator, `admin`, at first start. It cannot be deleted, disabled, or made a viewer.

- If `NERDPOLL_ADMIN_PASSWORD` is set at first start, that is the admin's password. It must meet the [password rules](users.md#passwords), or NerdPoll does not start.
- Otherwise NerdPoll writes a random password to `initial-admin-password.txt` in the data folder (mode 0600) and logs only the file name.

Read the file. With Docker:

```bash
docker compose exec nerdpoll cat /data/initial-admin-password.txt
```

From source, it is `data/initial-admin-password.txt` in the project folder (or in `NERDPOLL_DATA_DIR`).

Open http://127.0.0.1:8790 and sign in as `admin`. The first sign-in has two required steps, and no other page opens until both are done. The server enforces them for the API as well as the web app.

1. **Choose a new password.** At least 12 characters, not containing `admin`. When you save it, NerdPoll deletes `initial-admin-password.txt`, because the password in it no longer works.

   ![Choose a new password: the built-in administrator's first sign-in.](images/change-password.png)

2. **Set up two-factor sign-in.** The built-in admin must use it. Have an authenticator app ready on your phone, such as 1Password, Bitwarden, Google Authenticator, Microsoft Authenticator, or Aegis.
   - Confirm your password.
   - Scan the QR code, or open **Can't scan? Enter the key by hand**.
   - Enter the six-digit code and choose **Turn on**.
   - Save the 10 recovery codes that NerdPoll shows once, then choose **I saved them, continue**.

From then on, every sign-in as `admin` asks for a code from the app after the password. The built-in admin cannot turn two-factor sign-in off. Other accounts can choose whether to use it.

To move `admin` to a new phone, another administrator chooses **Reset 2FA** for it on **Users**. `admin` then sets two-factor sign-in up again at the next sign-in. With no other administrator, use [`NERDPOLL_RESET_ADMIN`](#locked-out-of-the-admin-account).

## Next steps

1. Create a second administrator under **Users**, so you are never down to one account.
2. Back up the data folder, including the encryption key. See [Data and backups](data-and-backups.md).
3. Before anyone else uses it, turn on [HTTPS](https.md), or put NerdPoll behind a TLS [reverse proxy](configuration.md#remote-access).
4. Add credentials and your first network. See [Getting started](getting-started.md#3-add-a-credential).

## Locked out of the admin account

If the built-in admin's password, authenticator, and recovery codes are all lost, someone with access to the host can reset it.

1. Set `NERDPOLL_RESET_ADMIN` to any new value, for example today's date, and [start NerdPoll with it](#restart-nerdpoll).
2. NerdPoll resets the account at start, and the audit log records it as `admin.reset_at_startup`:
   - The admin gets a new one-time password: `NERDPOLL_ADMIN_PASSWORD` if it is set, otherwise a new `initial-admin-password.txt`.
   - Two-factor sign-in is turned off.
   - The account is enabled and unlocked, and its sessions are signed out.
3. Sign in, choose a new password, set up two-factor sign-in again, and remove `NERDPOLL_RESET_ADMIN`.

With Docker:

```bash
NERDPOLL_RESET_ADMIN=2026-12-18 docker compose up -d
```

```bash
docker compose exec nerdpoll cat /data/initial-admin-password.txt
```

After you have signed in, start it again without the variable:

```bash
docker compose up -d
```

Each value works once. A variable left in place does not reset the account again; NerdPoll logs a warning that the value was already used. Use a different value for the next reset.

Another administrator can do the same for any other account from **Users**: **Reset password**, **Reset 2FA**, and **Unlock**.

## Health check

`GET /api/health` answers without signing in:

```json
{ "ok": true, "name": "NerdPoll1337", "version": "1.9.0", "install": "docker", "active": true }
```

The image's Docker health check calls it every 15 seconds. Use it for a load balancer or a monitoring probe too. With [HTTPS](https.md) on, the address starts with `https://`. The image's own check finds that out by itself.

- `install` is `docker` in the image and `node` otherwise.
- `active` is `false` only on the HA master and the slaves of a [cluster](distributed.md). A load balancer in front of both masters uses [`/api/health/active`](distributed.md#one-address-for-both-masters).
- The answer also has `role`: `standalone`, or in a cluster `master`, `standby` (the HA master), or `slave`.

## See also

- [Getting started](getting-started.md)
- [Configuration](configuration.md)
- [Data and backups](data-and-backups.md)
- [Upgrading](upgrading.md)
- [Troubleshooting](troubleshooting.md)
