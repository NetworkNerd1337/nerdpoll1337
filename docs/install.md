# Install

Run NerdPoll with Docker, or with Node.js on the machine, then sign in for the first time.

[Back to the documentation index](README.md)

## Contents

- [Requirements](#requirements)
- [Choose Docker or Node.js](#choose-docker-or-nodejs)
- [Docker](#docker)
  - [A folder on the host instead of the volume](#a-folder-on-the-host-instead-of-the-volume)
  - [Set options for the container](#set-options-for-the-container)
  - [The published image](#the-published-image)
  - [Verify the image](#verify-the-image)
- [Node.js](#nodejs)
  - [Run it as a service](#run-it-as-a-service)
- [First sign-in](#first-sign-in)
- [Next steps](#next-steps)
- [Locked out of the admin account](#locked-out-of-the-admin-account)
- [Health check](#health-check)

## Requirements

| | Docker | Node.js |
| --- | --- | --- |
| Software | Docker Engine with the Compose plugin | Node.js 24 LTS (24.11.0 or later) and npm 11 or later. The image uses Node 24 too. |
| Operating system | Any that runs Linux containers | Linux, macOS, or Windows. The examples use Ubuntu or Debian. |
| Resources | One Node.js process. The database grows with the inventory and the scan history. | Same |
| Network | Outbound UDP 161 to your devices for SNMP, outbound TCP 22 for SSH, and TCP 22, 443, and 830 to tell a device with no management access from one that is down. HTTPS to the cloud providers' APIs for cloud networks, and to the outputs you add (NerdGram, HTTP feeds, NetBox, webhooks). A [crypto scan](crypto.md), when you allow one, connects to the TCP ports of its port list, and with UDP to UDP 500, 4500, and the DTLS ports. Inbound only to the web port (8790 by default). | Same |

NerdPoll needs no internet access to run. Building it downloads npm packages, and the Docker build downloads the base image.

## Choose Docker or Node.js

- **Docker** is the simplest to run and to keep isolated: a non-root user, a read-only file system, and no Linux capabilities. Choose it unless you have a reason not to.
- **Node.js** suits a machine where you already run Node apps, or a development checkout. You look after the service, the user, and the file permissions yourself.

Both serve the web UI and the API on one port and keep everything in one data folder. You can move from one to the other by copying the data folder. See [Data and backups](data-and-backups.md#move-to-another-machine-or-install-type).

## Docker

Install Docker Engine and the Compose plugin from [docs.docker.com](https://docs.docker.com/engine/install/). On Ubuntu and Debian those are the `docker-ce` and `docker-compose-plugin` packages from Docker's apt repository.

To run a release you need nothing more: see [The published image](#the-published-image). To build the image from a checkout you also need BuildKit, the `docker buildx` plugin: it comes with Docker Desktop, and on Ubuntu and Debian it is the `docker-buildx-plugin` package. Without it the build stops with `the --mount option requires BuildKit`.

Get the code and start the container:

```bash
git clone https://github.com/NetworkNerd1337/nerdpoll1337.git
```

```bash
cd nerdpoll1337
```

```bash
docker compose up -d --build
```

Compose builds `nerdpoll1337:local` from this checkout. To run a published release instead, see [The published image](#the-published-image). The container is named `nerdpoll1337`, and it:

- listens on `127.0.0.1:8790` on the host only;
- runs as uid 1001 with a read-only root file system, no Linux capabilities, and `no-new-privileges`;
- keeps its data in the named volume `nerdpoll-data`, mounted at `/data`;
- restarts unless you stop it, and reports its health to Docker.

SNMP and SSH discovery work from the default bridge network. The container reaches your devices through the host's routing. Nothing else needs to be published, because NerdPoll only sends requests out.

Check that it started:

```bash
docker compose ps
```

```bash
docker compose logs --tail 20 nerdpoll
```

Then go to [First sign-in](#first-sign-in).

### A folder on the host instead of the volume

To keep the data in a folder you choose, replace the volume in `compose.yaml` with a bind mount, for example `- /srv/nerdpoll-data:/data`. The folder must be owned by uid 1001:

```bash
sudo mkdir -p /srv/nerdpoll-data
```

```bash
sudo chown -R 1001:1001 /srv/nerdpoll-data
```

If it is not, the container stops at start with `The data directory is not writable. A bind mount must be owned by uid 1001`.

### Set options for the container

`compose.yaml` passes these variables from your shell, or from a `.env` file next to it: `NERDPOLL_ADMIN_PASSWORD`, `NERDPOLL_SECRET_KEY`, `NERDPOLL_COOKIE_SECURE`, `NERDPOLL_TRUST_PROXY`, and `NERDPOLL_RESET_ADMIN`. For example:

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

Each release is published as `ghcr.io/networknerd1337/nerdpoll1337`, for linux/amd64 and linux/arm64, tagged with its version (`1.0.5`), its minor version (`1.0`, which moves to each patch), and `latest`. The first release is `1.0.5`. See [Releases](releases.md).

To run the newest release instead of building, put the `latest` tag in a `compose.override.yaml` next to `compose.yaml`, then pull and start it:

```yaml
services:
  nerdpoll:
    image: ghcr.io/networknerd1337/nerdpoll1337:latest
    pull_policy: always
```

```bash
docker compose pull nerdpoll
```

```bash
docker compose up -d
```

`latest` always names the newest release; it never names a build of `main` between releases. With `pull_policy: always`, each `docker compose up -d` checks for a newer release and moves to it, so back up before you run it (see [Upgrading](upgrading.md#upgrade-the-published-image)): a newer release upgrades the database at its first start, and going back means restoring that backup. A restart by Docker, after a reboot or a crash, keeps the image you have.

To choose when you upgrade, name a tag that moves less: `1.0` takes only the patch releases of 1.0, and `1.0.5` never moves. Put it in place of `latest`. The image is the same one `compose.yaml` builds, with the same user, read-only root, and health check.

### Verify the image

Each release's image is signed with [Sigstore cosign](https://docs.sigstore.dev/), keyless: the signature's certificate names this repository's release workflow and the release tag, so a signature made anywhere else does not match. It also has a GitHub build-provenance attestation, and BuildKit's SBOM and provenance. The release notes give its digest. With [cosign](https://docs.sigstore.dev/cosign/system_config/installation/) 2 or later:

```bash
cosign verify ghcr.io/networknerd1337/nerdpoll1337:1.0.5 \
  --certificate-identity "https://github.com/NetworkNerd1337/nerdpoll1337/.github/workflows/release.yml@refs/tags/v1.0.5" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

With the [GitHub CLI](https://cli.github.com/):

```bash
gh attestation verify oci://ghcr.io/networknerd1337/nerdpoll1337:1.0.5 --repo NetworkNerd1337/nerdpoll1337
```

Both print what they checked and exit with an error if the image does not match. To list the packages in the image from its SBOM:

```bash
docker buildx imagetools inspect ghcr.io/networknerd1337/nerdpoll1337:1.0.5 --format '{{ json .SBOM }}'
```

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

Check the versions. `node -v` must print `v24.11.0` or later, and `npm -v` `11` or later. With an older Node.js, `npm ci` stops with an `EBADENGINE` error and NerdPoll refuses to start, saying which version it needs.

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

NerdPoll listens on `127.0.0.1:8790` and keeps its data in `data/` in the project folder. Set `NERDPOLL_DATA_DIR` to put it elsewhere. The user that runs NerdPoll must own that folder. Stop it with Ctrl+C.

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

2. **Set up two-factor sign-in.** The built-in admin must use it. Have an authenticator app ready on your phone (such as 1Password, Bitwarden, Google Authenticator, Microsoft Authenticator, or Aegis). Confirm your password, scan the QR code (or open **Can't scan? Enter the key by hand**), enter the six-digit code, and choose **Turn on**. Save the 10 recovery codes that NerdPoll shows once, then choose **I saved them, continue**.

From then on, every sign-in as `admin` asks for a code from the app after the password. The built-in admin cannot turn two-factor sign-in off. To move it to a new phone, another administrator chooses **Reset 2FA** for `admin` on **Users**, and `admin` sets it up again at the next sign-in. With no other administrator, use [`NERDPOLL_RESET_ADMIN`](#locked-out-of-the-admin-account). Other accounts can choose whether to use two-factor sign-in.

## Next steps

1. Create a second administrator under **Users**, so you are never down to one account.
3. Back up the data folder, including the encryption key. See [Data and backups](data-and-backups.md).
4. Before anyone else uses it, put NerdPoll behind a TLS reverse proxy. See [Remote access](configuration.md#remote-access).
5. Add credentials and your first network. See [Getting started](getting-started.md#3-add-a-credential).

## Locked out of the admin account

If the built-in admin's password, authenticator, and recovery codes are all lost, someone with access to the host can reset it.

1. Set `NERDPOLL_RESET_ADMIN` to any new value, for example today's date, and restart NerdPoll.
2. The built-in admin gets a new one-time password: `NERDPOLL_ADMIN_PASSWORD` if it is set, otherwise a new `initial-admin-password.txt`. Two-factor sign-in is turned off, the account is enabled and unlocked, and its sessions are signed out. The audit log records the reset as `admin.reset_at_startup`.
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
{ "ok": true, "name": "NerdPoll1337", "version": "1.0.5", "install": "docker", "active": true }
```

The image's Docker health check calls it every 15 seconds. Use it for a load balancer or a monitoring probe too. `install` is `docker` in the image and `node` otherwise. `active` is `false` only on the HA master and the slaves of a [cluster](distributed.md); a load balancer in front of both masters uses [`/api/health/active`](distributed.md#one-address-for-both-masters).

## See also

- [Getting started](getting-started.md)
- [Configuration](configuration.md)
- [Data and backups](data-and-backups.md)
- [Upgrading](upgrading.md)
- [Troubleshooting](troubleshooting.md)
