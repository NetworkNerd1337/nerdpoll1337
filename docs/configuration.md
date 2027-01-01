# Configuration

Every environment variable, the settings an administrator changes in the app, logging, and remote access.

[Back to the documentation index](README.md)

## Contents

- [Where settings live](#where-settings-live)
- [Environment variables](#environment-variables)
  - [Proxy trust values](#proxy-trust-values)
  - [Turning the scheduler off](#turning-the-scheduler-off)
  - [Setting a variable](#setting-a-variable)
- [Settings in the app](#settings-in-the-app)
- [Port and listen address](#port-and-listen-address)
- [Remote access](#remote-access)
  - [Caddy](#caddy)
  - [nginx](#nginx)
- [Logging](#logging)
- [See also](#see-also)

## Where settings live

| Kind | Where | When it applies |
| --- | --- | --- |
| How NerdPoll runs: port, data folder, keys, cookies, sessions | Environment variables | At start. [Restart NerdPoll](install.md#restart-nerdpoll) after a change; in Docker that means a new container. |
| [HTTPS](https.md), how scans behave, and the outputs: NerdGram connections, HTTP feeds, NetBox, webhooks | **Settings & outputs** in the app, stored in the database | At once |
| Networks, credentials, users, MIBs | Their pages in the app, stored in the database | At once |

## Environment variables

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `8790` | The port of the web interface, the API, and MCP, 1 to 65535. The same one for HTTP and [HTTPS](https.md). |
| `HOST` | `127.0.0.1` (`0.0.0.0` in the image) | The address to listen on. See [Port and listen address](#port-and-listen-address). |
| `NERDPOLL_DATA_DIR` | `data/` in the project folder (`/data` in the image) | The folder for the database, the secret key, and the first-start password file. A relative path is relative to the folder NerdPoll starts in. See [Data and backups](data-and-backups.md). |
| `NERDPOLL_SECRET_KEY` | unset | The key that encrypts stored credentials: 64 hex characters, or base64 of 32 bytes. Unset: NerdPoll creates `secret.key` in the data folder. See [The encryption key](data-and-backups.md#the-encryption-key). |
| `NERDPOLL_NEW_SECRET_KEY` | unset | The new key, in the same form, when you rotate a key kept in `NERDPOLL_SECRET_KEY`. Read only by the `rotate-key` command, never by the server. See [Rotate the key](data-and-backups.md#rotate-the-key). |
| `NERDPOLL_ADMIN_PASSWORD` | unset | The built-in admin's password at first start, and after a reset. Must meet the [password rules](users.md#passwords). Unset: a random one is written to `initial-admin-password.txt`. |
| `NERDPOLL_RESET_ADMIN` | unset | Any new value resets the built-in admin at the next start. Each value works once. See [Locked out](install.md#locked-out-of-the-admin-account). |
| `NERDPOLL_HTTPS` | `auto` | `auto`: HTTPS when an administrator turned it on in the app. `off`: plain HTTP, whatever the app says. The [way back in](https.md#if-you-cannot-get-in-over-https) when a certificate locks you out. |
| `NERDPOLL_COOKIE_SECURE` | `auto` | When to mark the session cookie `Secure`. `auto`: when the request came over HTTPS. `true` or `always`: always. `false` or `never`: never. |
| `NERDPOLL_TRUST_PROXY` | `false` | Whether to trust `X-Forwarded-*` headers. Use `1` for one reverse proxy. See [Proxy trust values](#proxy-trust-values). |
| `NERDPOLL_SESSION_IDLE_MINUTES` | `30` | Sign out after this long without activity, 5 to 1440. |
| `NERDPOLL_SESSION_MAX_HOURS` | `12` | Sign out after this long in any case, 1 to 720. |
| `NERDPOLL_SCHEDULER` | on | `off` stops the 30-second background check. See [Turning the scheduler off](#turning-the-scheduler-off). |
| `NERDPOLL_MESSAGES_HOST` | unset | The address the ports for [SNMP traps and syslog](discovery.md#device-messages) listen on. Unset: every address of the machine. The ports open only when an administrator turns device messages on. |
| `NERDPOLL_CLUSTER_PORT` | `8791` | The port the master of a [cluster](distributed.md) listens on for its other nodes, 1 to 65535. Open only while this NerdPoll is a master, or the HA master. |
| `NERDPOLL_CLUSTER_HOST` | unset | The address the cluster port listens on. Unset: every address of the machine. |
| `NERDPOLL_CLUSTER_ADDRESS` | unset | Where the other nodes reach this one, such as `poller2.example.com:8791`. Needed only to join as the [HA master](distributed.md#add-an-ha-master) with `NERDPOLL_JOIN`. Otherwise it only fills in the form. |
| `NERDPOLL_NODE_NAME` | the host name | This node's name when it makes or joins a cluster. It can be changed later on **Cluster**. |
| `NERDPOLL_JOIN` | unset | A join token. A NerdPoll that is in no cluster joins with it at start, and keeps trying until the master answers. Ignored once it has joined. See [A new one in Docker](distributed.md#a-new-one-in-docker). |
| `NERDPOLL_JOIN_1` to `NERDPOLL_JOIN_9` | unset | The join token in parts, for a [polling agent](agent.md#run-it-with-docker) on a device that limits the length of a value. Read by the agent only, and only when `NERDPOLL_JOIN` is unset. |
| `NERDPOLL_AGENT_RUNTIME` | unset | The folder with the parts for the [polling agent's file](agent.md#the-agents-file), when they are not in `agent-runtime/`. The Docker image has them. |
| `NERDPOLL_LOG_LEVEL` | `info` | `info`, `warn`, or `error`, in lower case. Any other value is taken as `info`. `debug` is accepted and is the same as `info`, as NerdPoll writes no debug lines. See [Logging](#logging). |
| `NODE_OPTIONS` | unset | Set `--openssl-legacy-provider` only if a device needs SNMPv3 DES privacy. Prefer AES. |

An empty value counts as unset. A number outside its range stops NerdPoll at start with a message that names the value and the range.

The image also sets `NERDPOLL_INSTALL=docker` and `NERDPOLL_COMMIT` (the git commit it was built from, when given at build time). They only change what `/api/health` and `/api/about` report. Do not set them yourself.

### Proxy trust values

| `NERDPOLL_TRUST_PROXY` | What it trusts |
| --- | --- |
| `false`, or unset | No proxy. |
| A number | That many proxy hops: `1` for one reverse proxy. |
| `true` | Every hop. |
| Anything else | Passed to Express as its `trust proxy` setting, such as `loopback` or a comma-separated list of proxy addresses. |

### Turning the scheduler off

`NERDPOLL_SCHEDULER=off` stops everything the background check does:

- scheduled discovery and crypto scans;
- ending expired sessions;
- certificate expiry warnings, and the daily look at NerdPoll's own certificate with its automatic renewal;
- retries of webhook and HTTP feed deliveries;
- pruning their delivery logs;
- another try for a [device message](discovery.md#device-messages) port that did not open.

Scans started by hand still run. Use it to keep a second copy of a data folder quiet, not on the NerdPoll that does the work.

### Setting a variable

- **Node.js in a terminal**: put it before the command, as in `PORT=8800 npm start`, or `export` it first.
- **systemd**: an `Environment=` line in the unit, or an `EnvironmentFile=`. See [Run it as a service](install.md#run-it-as-a-service).
- **Docker Compose**: put it in your shell or a `.env` file next to `compose.yaml`, if `compose.yaml` passes it on. Add any other in a `compose.override.yaml`. See [Set options for the container](install.md#set-options-for-the-container) for both.

Keep `NERDPOLL_SECRET_KEY` and `NERDPOLL_ADMIN_PASSWORD` out of shell history and world-readable files. A `.env` file should be readable by its owner only (`chmod 600 .env`).

## Settings in the app

Administrators change these on **Settings & outputs**. They are stored in the database and apply at once.

| Setting | Default | Range | What it does |
| --- | --- | --- | --- |
| **HTTPS** | Off | | Whether NerdPoll takes HTTPS only, with a certificate you generate or upload. The card also holds the CA certificates NerdPoll trusts. See [HTTPS](https.md). |
| **Scans at the same time** | 2 | 1 to 8 | More scans wait in a queue. |
| **Scan history kept per network** | 50 | 5 to 1000 | Older runs and their logs are deleted. |
| **Let viewers (non-admin users) start and cancel scans** | Off | | It counts for operators too. They still cannot change networks or credentials. |
| **MCP server** | Off | | Whether an assistant can read the inventory over MCP at `/api/mcp`. Turning it off ends the sessions open now. See [MCP server](mcp.md). |
| **MCP server** › **Changes** | Not allowed | | Whether an assistant with a scan or admin token can also change things. See [Tools that change something](mcp.md#tools-that-change-something). |
| **Device messages** | Off | | Whether NerdPoll listens for SNMP traps and syslog, and scans a device again when it says that something changed. See [Device messages](discovery.md#device-messages) for the ports. |
| **AI identification** | Off | | Whether an AI model may suggest what unknown hosts are. See [AI identification](ai.md#settings) for the provider, the model, and the limits. |

The rest of the scan settings are in [Features](features.md#settings-and-outputs), and the crypto scan limits in [Crypto inventory](crypto.md#limits-and-settings).

The outputs are on the same page:

- NerdGram connections: see [Sending diagrams to NerdGram](nerdgram.md).
- HTTP feeds: see [Push the topology after each scan](integrations.md#push-the-topology-after-each-scan).
- NetBox connections: see [NetBox](integrations.md#netbox).
- Webhooks: see [Webhooks](webhooks.md).

Each network has its own SNMP timeout, retries, hosts at once, SSH, crawl, and schedule. See [Define a network](discovery.md#2-define-a-network).

## Port and listen address

NerdPoll serves the web UI, the API, and MCP on one port, over HTTP or over [HTTPS](https.md).

- **From source**, it listens on `127.0.0.1:8790`, so only this machine can reach it. That is the safe default.
- **In Docker**, it listens on `0.0.0.0:8790` inside the container, and `compose.yaml` publishes it on `127.0.0.1:8790` on the host.

To change the host port in Docker, change the left side of `ports:`, for example `"127.0.0.1:8800:8790"`. Leave `HOST` and `PORT` inside the container as they are.

To let other machines reach NerdPoll, see [Remote access](#remote-access). Setting `HOST=0.0.0.0`, or publishing the container port on every interface, also works without HTTPS on a network you trust. Sign-in and session cookies then cross the network without encryption.

The master of a [cluster](distributed.md) also listens on `NERDPOLL_CLUSTER_PORT`, for its other nodes only.

## Remote access

There are two ways to reach NerdPoll over HTTPS from other machines:

- **HTTPS in NerdPoll:** generate or upload a certificate, then open the port. Nothing else to run. See [HTTPS](https.md).
- **A reverse proxy** that terminates TLS. It suits you if you have one already, or if it should get certificates by itself.

NerdPoll has its own sign-in, but it should still not face the internet directly. Let only the networks that need it reach it.

For a reverse proxy, keep NerdPoll on `127.0.0.1` and set:

```text
NERDPOLL_COOKIE_SECURE=true
NERDPOLL_TRUST_PROXY=1
```

The proxy must:

- pass the host name the browser used, including any port, as `Host` or as `X-Forwarded-Host`. `X-Forwarded-Host` is read only when `NERDPOLL_TRUST_PROXY` is set;
- set `X-Forwarded-Proto`, so NerdPoll knows the request came over HTTPS;
- set `X-Forwarded-For`, so the audit log and the sign-in rate limit see the real client address.

NerdPoll compares the browser's `Origin` with that host name. It refuses a change request from a different host with `Cross-site requests are not allowed.`

When HTTPS is on in NerdPoll as well, the proxy must connect to `https://`. See [Behind a reverse proxy](https.md#behind-a-reverse-proxy).

Make sure the proxy allows NerdPoll's largest request bodies: 3 MB for most requests, 12 MB for the largest MIB files, and 20 MB for a [CBOM imported from another tool](cbom.md#cboms-from-other-tools).

Turn on the hybrid post-quantum key exchange `X25519MLKEM768` at the proxy. Caddy 2.10 or later does it by default; nginx does with OpenSSL 3.5 or later. See [Post-quantum readiness](security.md#post-quantum-readiness).

### Caddy

Caddy gets a certificate on its own and passes `Host` and the `X-Forwarded-*` headers by default:

```text
nerdpoll.example.com {
    reverse_proxy 127.0.0.1:8790
}
```

### nginx

```nginx
server {
    listen 443 ssl;
    server_name nerdpoll.example.com;

    ssl_certificate     /etc/ssl/certs/nerdpoll.example.com.pem;
    ssl_certificate_key /etc/ssl/private/nerdpoll.example.com.key;

    client_max_body_size 20m;

    location / {
        proxy_pass http://127.0.0.1:8790;
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-Host $http_host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
```

- Use `$http_host`, not `$host`. `$host` drops the port, and a site on a port other than 443 would then fail the origin check.
- `client_max_body_size` is `20m` because NerdPoll takes an imported CBOM of up to 20 MB.

## Logging

NerdPoll writes one JSON object per line: `time`, `level`, `msg`, and fields. `info` goes to standard output, `warn` and `error` to standard error.

```json
{"time":"2026-12-18T09:59:50.120Z","level":"info","msg":"NerdPoll1337 is listening","host":"127.0.0.1","port":8790,"version":"1.8.0","install":"node"}
```

- With Docker: `docker compose logs nerdpoll`.
- With systemd: `journalctl -u nerdpoll`.

Any field whose name looks like a secret (password, token, community, key, cookie, code) is replaced with `[redacted]` before it is written. Error messages never include a secret, a stack trace, or a file path.

Scan details are in each scan's log in the app, not in the process log. Sign-ins and changes are in the [audit log](users.md#audit-log).

## See also

- [Install](install.md)
- [HTTPS](https.md)
- [Data and backups](data-and-backups.md)
- [Security](security.md#running-it-safely)
- [Troubleshooting](troubleshooting.md)
