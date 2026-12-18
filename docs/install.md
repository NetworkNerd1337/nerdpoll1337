# Install and run NerdPoll1337

NerdPoll runs as a Node.js app or as a Docker container. Both serve the web UI and the API on one port, 8790 by default, and keep everything in one data folder.

## Docker

You need Docker with Compose. From a checkout of this repository:

```bash
docker compose up -d --build
```

The container listens on `127.0.0.1:8790` on the host. It runs as uid 1001 with a read-only root file system, no Linux capabilities, and `no-new-privileges`. Data lives in the named volume `nerdpoll-data`.

To use a folder on the host instead of the named volume, the folder must be owned by uid 1001:

```bash
sudo chown -R 1001:1001 /path/to/nerdpoll-data
```

If it is not, the container stops at start with a message that says so.

SNMP and SSH discovery work from the default bridge network: the container reaches your devices through the host's routing. Nothing extra needs to be published, because NerdPoll only sends requests out.

## Node.js

You need Node.js 22.13 or later and npm 10 or later.

```bash
npm ci --prefix server
```

```bash
npm ci --prefix client
```

```bash
npm run build
```

```bash
npm start
```

NerdPoll listens on `127.0.0.1:8790` and keeps its data in `./data`. Set `NERDPOLL_DATA_DIR` to put it elsewhere. The user that runs NerdPoll must own that folder.

## First sign-in

NerdPoll creates one built-in administrator, `admin`. It cannot be deleted, disabled, or made a viewer.

- If `NERDPOLL_ADMIN_PASSWORD` is set at first start, that is the admin's password.
- Otherwise NerdPoll writes a random password to `initial-admin-password.txt` in the data folder (mode 0600) and logs only the file name. With Docker:

```bash
docker compose exec nerdpoll cat /data/initial-admin-password.txt
```

Open http://127.0.0.1:8790, sign in as `admin`, and choose a new password. NerdPoll asks for it before anything else. Then delete the password file. Turn on two-factor sign-in under **Profile**, and create a second administrator under **Users** so you are never down to one account.

## Settings

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `8790` | The HTTP port. |
| `HOST` | `127.0.0.1` (`0.0.0.0` in the image) | The address to listen on. Keep it on loopback and use a reverse proxy for remote access. |
| `NERDPOLL_DATA_DIR` | `./data` (`/data` in the image) | The database, the secret key, and the first-start password file. |
| `NERDPOLL_SECRET_KEY` | unset | The key that encrypts stored credentials: 64 hex characters, or base64 of 32 bytes. Unset: NerdPoll creates `secret.key` in the data folder. |
| `NERDPOLL_ADMIN_PASSWORD` | unset | The built-in admin's password at first start, and after a [reset](#locked-out-of-the-admin-account). |
| `NERDPOLL_RESET_ADMIN` | unset | Any new value resets the built-in admin at the next start. See [Locked out](#locked-out-of-the-admin-account). |
| `NERDPOLL_COOKIE_SECURE` | `auto` | `true` always marks the session cookie Secure. `auto` does when the request came over HTTPS. |
| `NERDPOLL_TRUST_PROXY` | `false` | Trust `X-Forwarded-*` from this many proxy hops (for example `1`), so HTTPS and client addresses are seen correctly behind a reverse proxy. |
| `NERDPOLL_SESSION_IDLE_MINUTES` | `30` | Sign out after this long without activity (5 to 1440). |
| `NERDPOLL_SESSION_MAX_HOURS` | `12` | Sign out after this long in any case (1 to 720). |
| `NERDPOLL_SCHEDULER` | on | `off` stops scheduled scans. On-demand scans still run. |
| `NODE_OPTIONS` | unset | Set `--openssl-legacy-provider` only if a device needs SNMPv3 DES privacy. Prefer AES. |

An empty value counts as unset.

## Remote access

NerdPoll has its own sign-in, but it should still not face the internet directly. Put it behind a reverse proxy that terminates TLS (Caddy, nginx, Traefik), keep NerdPoll on `127.0.0.1`, and set:

```
NERDPOLL_COOKIE_SECURE=true
NERDPOLL_TRUST_PROXY=1
```

The proxy must pass the host name the browser used, as `Host` or as `X-Forwarded-Host` (read only when `NERDPOLL_TRUST_PROXY` is set). NerdPoll refuses a change request whose `Origin` names a different host.

## Back up and restore

Everything is in the data folder:

| File | What it is |
| --- | --- |
| `nerdpoll.db` (with `-wal` and `-shm` while running) | Users, credentials (encrypted), networks, devices, scans, settings, the audit log. |
| `secret.key` | The key for stored credentials, unless you use `NERDPOLL_SECRET_KEY`. |

Stop NerdPoll, copy the folder, start it again. Keep the key with the database: without it, stored credentials cannot be decrypted and must be entered again. Everything else still works.

With Docker:

```bash
docker compose stop
```

```bash
docker run --rm -v nerdpoll-data:/data -v "$PWD":/backup busybox tar czf /backup/nerdpoll-data.tgz -C /data .
```

```bash
docker compose start
```

The backup holds the encryption key. Store it like a password.

## Upgrade

Pull the new version, then rebuild and restart:

```bash
git pull
```

```bash
docker compose up -d --build
```

From source, run `npm ci --prefix server`, `npm ci --prefix client`, and `npm run build` again, then restart. Database changes apply on start. Take a backup first.

## Locked out of the admin account

If the built-in admin's password, authenticator, and recovery codes are all lost, someone with access to the host can reset it:

1. Set `NERDPOLL_RESET_ADMIN` to any new value, for example today's date, and restart NerdPoll.
2. The built-in admin gets a new one-time password (`NERDPOLL_ADMIN_PASSWORD` if set, otherwise a new `initial-admin-password.txt`). Two-factor sign-in is turned off, the account is unlocked, and its sessions are signed out. The audit log records the reset.
3. Remove `NERDPOLL_RESET_ADMIN`.

Each value works once, so a variable left in place does not reset the account again. Use a different value for the next reset.

Another administrator can do the same for any other account from **Users** (**Reset password**, **Reset 2FA**, unlock).

## Health check

`GET /api/health` answers without signing in:

```json
{ "ok": true, "name": "NerdPoll1337", "version": "0.1.0", "install": "docker" }
```

The image's Docker health check uses it.
