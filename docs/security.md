# Security

How NerdPoll protects the credentials and data it holds, and what you should do as the operator.

[Back to the documentation index](README.md)

NerdPoll holds the keys to your network: SNMP communities, SNMPv3 passphrases, SSH passwords and keys, and the NerdGram token. To report a vulnerability, see [SECURITY.md](../SECURITY.md).

## Contents

- [Stored credentials](#stored-credentials)
- [Accounts](#accounts)
- [The web app](#the-web-app)
- [Discovery](#discovery)
- [Running it safely](#running-it-safely)
- [Supply chain](#supply-chain)
- [See also](#see-also)

## Stored credentials

- Every secret (community strings, SNMPv3 authentication and privacy passphrases, SSH passwords, private keys and their passphrases, NerdGram tokens, authenticator secrets) is encrypted with AES-256-GCM before it reaches the database. Each value has its own random nonce and is bound to its row and column, so a value copied to another row or field does not decrypt.
- The key is `NERDPOLL_SECRET_KEY` if set, otherwise `secret.key` in the data folder, created with mode 0600 on first start. It is never logged and never sent anywhere.
- The API never returns a secret. Forms show only whether one is set. To change a secret, enter a new one; to remove it, use the clear option.
- Secrets are decrypted only in memory, at the moment a scan, a credential test, or a sync needs them.
- The database runs with `secure_delete`, so deleted rows are overwritten. The data folder is mode 0700 and its files 0600.

Someone who copies the database without the key gets nothing usable. Someone who copies both gets everything, so treat a backup of the data folder like a password vault. For a stronger split, set `NERDPOLL_SECRET_KEY` from a secret store and keep it out of the data folder and its backups.

If the key is lost or replaced, NerdPoll still starts and everything that is not a secret still works. A scan, credential test, or sync that needs an unreadable secret stops with a message that says so. Enter each credential's secrets and the NerdGram token again. Users with two-factor sign-in cannot finish signing in until an administrator chooses **Reset 2FA** for them; for the built-in admin, use [NERDPOLL_RESET_ADMIN](install.md#locked-out-of-the-admin-account).

## Accounts

- Passwords are hashed with scrypt (N = 2^15, r = 8, p = 1) and a random salt. The policy is in [Users](users.md#passwords).
- Optional TOTP two-factor sign-in, with replay protection and 10 single-use recovery codes, stored as hashes.
- Lockout after 5 failed passwords for 15 minutes, and rate limits per address and per user name. Sign-in errors do not reveal whether a user name exists.
- Sessions are random 256-bit tokens. The database keeps only their SHA-256 hash. They expire when idle and after a maximum age, and are revoked on sign-out, password change, password reset, and disable.
- The first-start admin password is random unless you set one, and must be changed at first sign-in.

## The web app

- Every change request must be JSON and must come from the same origin (`Origin` and `Sec-Fetch-Site` checks), so other sites cannot act with your session. The session cookie is `HttpOnly` and `SameSite=Strict`, and `Secure` over HTTPS.
- A strict Content Security Policy allows only NerdPoll's own scripts, styles, fonts, and images. No inline scripts, no third-party content, no framing.
- Other headers: `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Cross-Origin-Opener-Policy` and `Cross-Origin-Resource-Policy: same-origin`, and a `Permissions-Policy` that turns off camera, microphone, location, and payment.
- API responses are `Cache-Control: no-store`.
- Every request body is validated against a strict schema, and unknown fields are refused. Query parameters are validated too.
- Errors shown to users or written to the log never include a secret, a stack trace, or a file path.
- Every configuration change requires the administrator role on the server, not just in the UI.

## Discovery

- NerdPoll only reads. SNMP is GET and walk; it never sets a value. Over SSH it runs only `show cdp neighbors detail` and `show lldp neighbors detail`.
- SSH host keys are pinned on first use. A changed key stops SSH to that device until an administrator chooses **Forget host key**.
- Neighbor crawling stays inside the crawl scope (private ranges by default) and never enters an exclusion.
- Scan logs name the credential that was tried, never its secret.
- Discovered data goes only to the NerdGram connections an administrator configured. NerdPoll sends no telemetry.

## Running it safely

- Keep NerdPoll on `127.0.0.1` (the default) and reach it through a TLS reverse proxy. See [Remote access](configuration.md#remote-access).
- Use the container as shipped: non-root (uid 1001), read-only root file system, all capabilities dropped, `no-new-privileges`.
- Turn on two-factor sign-in for every administrator, and keep a second administrator account.
- Give NerdPoll read-only device accounts: an SNMPv3 user with a read view, and an SSH account limited to `show` commands.
- Prefer SNMPv3 authPriv with SHA256 or stronger and AES. SNMPv2c sends the community in clear text on the wire.
- Give the NerdGram token only the read-write scope it needs, and revoke it in NerdGram if NerdPoll is retired.
- Review the audit log.
- Back up the data folder, and keep the key apart from it. See [Data and backups](data-and-backups.md).

## Supply chain

NerdPoll uses a small, fixed set of packages. Dependency install scripts never run. Every package comes from the npm registry with an integrity hash and an allowed license, and CI checks registry signatures. See [Developing](developing.md#technology-stack).

## See also

- [Data and backups](data-and-backups.md)
- [Users, roles, and sign-in](users.md)
- [Configuration](configuration.md)
- [Developing](developing.md)
