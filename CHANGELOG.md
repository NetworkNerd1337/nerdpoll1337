# Changelog

Release notes for GitHub Releases. The heading for a release is `## X.Y.Z "Code name" - YYYY-MM-DD`.

`## Unreleased` is everything that is not in a numbered release yet. When that list is empty, the section is `_No unreleased items._`. Bullets start with `**Added:**`, `**Changed:**`, `**Fixed:**`, `**Docs:**`, or `**Upgrade:**`.

## Unreleased

- **Added:** The NerdPoll1337 application: a Node.js and TypeScript server (Express, `node:sqlite`) and a React web UI in NerdGram's style with light and dark themes. Runs with Node.js 24 LTS (24.11.0 or later), or in Docker.
- **Added:** Sign-in with administrator and viewer roles, a built-in `admin` account that cannot be deleted, user management, profiles (name, user name, email, phone, password, notes), optional authenticator-app two-factor sign-in with recovery codes, account lockout, and an audit log.
- **Added:** Encrypted credential sets for SNMPv2c, SNMPv3, and SSH. Secrets are encrypted with AES-256-GCM and never returned by the API.
- **Added:** Network discovery: networks defined by CIDR blocks, ranges, addresses, and host names; scans on demand and on a schedule; SNMP collection of the system group, interfaces, addresses, LLDP, CDP, and ENTITY-MIB; CDP and LLDP over SSH with pinned host keys; and neighbor crawling inside a crawl scope.
- **Added:** Vendor and platform identification, built-in standard MIBs, custom MIB import, and OID lookup.
- **Added:** A paginated, searchable device inventory on the dashboard and the Devices page, with device details and CSV export.
- **Added:** NerdGram integration: NerdPoll sends each network to NerdGram1337's automation API as a network diagram, automatically after each scan or on demand.
- **Added:** `NERDPOLL_RESET_ADMIN` recovers the built-in admin account when its password and authenticator are lost.
- **Added:** A Docker image (non-root, read-only root file system) with Compose file and health check, and `npm run dev` for development.
- **Added:** CI for the server and client on Node.js 24, a Docker build and smoke test, a dependency allowlist that also checks lockfile sources and licenses, and Dependabot for npm and the base image.
- **Docs:** A full user guide in `docs/`, with screenshots: getting started, install, features, discovery, NerdGram, users, configuration, data and backups, upgrading, troubleshooting, FAQ, security, the HTTP API, releases, roadmap, and developing.
- **Added:** Functional gates. `scripts/check-routes.mjs` (run in CI) fails when a route is missing from the API docs, when a route has no server test of what it does, or when the web app calls a route the server does not have. A server test calls every documented route as an anonymous caller and as a viewer and checks that the server enforces who may call it. Tests now cover every route, including network edit and delete, scan cancel, device edit and delete, MIB source, NerdGram connection delete, two-factor reset, and signing out other sessions.
- **Added:** `npm run lab --prefix server`: the real app with synthetic devices and realistic SNMP timing, for walking the new acceptance checklist (`docs/acceptance.md`) in a browser. It sends nothing on the network.
- **Added:** The browser gate. Every row of the acceptance checklist (`docs/acceptance.md`) is now a Playwright test in `e2e/tests/`, run in Chromium against the lab by a new CI job, **browser acceptance**, that `verify` requires. `scripts/check-acceptance.mjs` (run in CI) fails if a row has no browser test, a test has no row, or a test is skipped. `@playwright/test` is approved for `e2e/` only (issue #2).
- **Added:** The lab has a UPS at HQ, an edge router that answers SSH with a neighbor and a host key, and a fake NerdGram on `127.0.0.1` with a read-write and a read-only token, so SSH fallback, **Forget host key**, and NerdGram **Test** and **Sync now** can be checked without a network.
- **Fixed:** **Networks**, **Credentials**, **MIBs & vendors**, **Audit log**, the NerdGram connections, and the dashboard's recent scans say they are loading instead of showing an empty table, and the vendor table says when the filter matches nothing.
- **Fixed:** The two-factor step of sign-in puts the cursor in the code box, and puts it back there after a wrong code, so you can type the code without clicking first.
- **Changed:** OID lookup accepts a name without its module (`ifName`) and with an instance (`sysName.0`), in the web app and the API.
- **Changed:** A scan's log names the neighbors the crawl did not follow because they are outside the crawl scope or excluded.
- **Changed:** **Cancel scan** asks first. **Scan again** opens the new scan. Deleting a NerdGram connection says **Delete**, like every other delete, and asks first. **Sign out other sessions** asks first and reports a failure.
- **Changed:** Every button that sends a request is disabled until it returns, so a double click does one thing. Pages say when they are loading, and a viewer's empty **Scans** page says that an administrator starts scans.
- **Changed:** Any signed-in user can open an imported MIB's **Source**, as the API already allowed. **Scans** has a page-size choice. Interface status pills show `down`, `testing`, and `dormant` in color.
- **Fixed:** A dialog no longer moves focus to its close button every few seconds while a page refreshes in the background, which could close the dialog and lose what was typed. Focus starts in the first field and Tab stays inside the dialog.
- **Fixed:** The NerdGram folder field's pattern was invalid in current browsers, so the browser ignored it and logged an error; folder names are checked again.
- **Fixed:** The dashboard greets the built-in admin by user name instead of `Hello, Built-in`, and its six tiles fit on one row.
- **Fixed:** Deleting a device no longer shows a not-found error while returning to **Devices**.
- **Fixed:** Editing your own name in **Users** updates the sidebar. Changing your password or turning on two-factor sign-in refreshes the sessions list. The recovery-code count no longer flashes a warning before the profile loads.
- **Fixed:** Errors while a scan page refreshes are shown, and an error banner scrolls into view. Secret fields on credential forms have one label each, and the dashboard's NerdGram status no longer nests a pill in a pill.
- **Changed:** The built-in `admin` must use two-factor sign-in. Its first sign-in asks for a new password, then **Set up two-factor sign-in**, and the server refuses every other request until both are done. It cannot turn two-factor sign-in off; after **Reset 2FA** or `NERDPOLL_RESET_ADMIN` it sets it up again at the next sign-in. Other accounts stay optional.
- **Changed:** NerdPoll deletes `initial-admin-password.txt` once the built-in admin's password has changed.
- **Changed:** NerdPoll needs Node.js 24 LTS, version 24.11.0 or later (issue #4). `npm ci` refuses an older Node.js, and the server refuses to start on one. Node 24's OpenSSL 3.5 gives HTTPS to NerdGram the hybrid post-quantum key exchange `X25519MLKEM768` when NerdGram offers it.
- **Changed:** Stronger password hashing: scrypt with N=2^15, r=8, p=3 (an OWASP setting). Existing hashes keep working and are upgraded at the next sign-in.
- **Changed:** Recovery codes are 16 characters (80 random bits, `xxxx-xxxx-xxxx-xxxx`) and stored as HMAC-SHA-256 under a key derived from the secret key, so a copy of the database alone gives no way to guess them. Codes issued earlier keep working until used.
- **Changed:** Over HTTPS, NerdPoll sends `Strict-Transport-Security`. The SNMPv3 form labels MD5 and SHA-1 as legacy and says that DES is weak.
- **Upgrade:** On a Node.js install, move to Node.js 24.11.0 or later before updating. See [Upgrading](docs/upgrading.md#upgrade-nodejs).
- **Added:** SSH discovery. With **Poll devices that do not answer SNMP over SSH** on, an address that no SNMP credential answers is polled over SSH: `show version` (or `display version`) picks the platform, and that platform's read-only commands give the device's name, model, serial, interfaces and addresses, neighbors, ARP table, and OSPF and BGP neighbors. A network can now be polled over SSH alone. The device's page says **Read by** `SSH only (no SNMP answer)`.
- **Added:** Command sets for Cisco IOS and IOS-XE, Cisco NX-OS, Arista EOS, Juniper Junos, Huawei VRP, and H3C and HPE Comware, used for SSH discovery and for SSH neighbor collection on SNMP devices. Other platforms keep the Cisco-style commands.
- **Added:** Neighbors that report no management address are looked up in the polling device's ARP table by their MAC, then in DNS by name, so the crawl can follow them. The device's page says `found by ARP` or `found by DNS`.
- **Added:** IPv6. Targets take IPv6 blocks of `/112` or smaller; exclusions and the crawl scope take IPv6 blocks of any size; host names are tried at every IPv4 and IPv6 address they resolve to; interfaces' IPv6 addresses are read from IP-MIB and sent to NerdGram; and IPv6 management addresses from LLDP, CDP, and the CLI are followed by the crawl.
- **Added:** OSPF neighbors (OSPF-MIB, or the CLI) and BGP peers (BGP4-MIB, or the CLI) are collected, shown under **Routing peers** on the device's page, and followed by the crawl when they are up.
- **Added:** Links beyond CDP and LLDP. OSPF and BGP adjacencies, and point-to-point subnets that two polled devices share, add inferred links (drawn dashed in NerdGram, with a label such as `OSPF`, `BGP AS 64500`, or `subnet 198.51.100.72/30`) between devices that CDP and LLDP do not already join. The device's page lists every link under **Links**.
- **Added:** The lab has a WAN area with two routers running OSPF, a BGP peer, a firewall on a /30, switches that advertise no address, IPv6 switches, a name with two addresses, and a Junos switch that answers only SSH. Acceptance rows N5, C8, C9, C10, and D9 cover them.
- **Docs:** Discovery describes SSH discovery, the command sets, address recovery, IPv6 targets, and links, and the security guide says what SSH discovery sends where.
- **Upgrade:** The database gains columns for IPv6 addresses, how a device was read, how a neighbor's address was found, and SSH discovery, and a table for routing peers. This happens on the first start and needs nothing from you. An empty **Crawl scope** now also includes the IPv6 unique local block `fc00::/7`.
- **Upgrade:** If the built-in admin does not use two-factor sign-in yet, its next sign-in asks to set it up, with an authenticator app, before anything else works. Scripts that sign in as `admin` must use another administrator account.
- **Docs:** The roadmap and developer guide no longer hold back the hyperscaler collectors (issue #6). The choice between cloud SDKs and plain API calls still comes first.
- **Docs:** [Post-quantum readiness](docs/security.md#post-quantum-readiness): what NerdPoll's cryptography is exposed to, what is already hybrid post-quantum, how to turn on `X25519MLKEM768` at a Caddy or nginx reverse proxy, and the SSH gap.
- **Docs:** API docs: `POST /api/auth/logout` works without a session; bare names in OID lookup. Settings is named **Settings & NerdGram** throughout, the crawl's **Hops from the targets** is named as the form names it, and screenshots match the current UI.
- **Fixed:** `compose.yaml` now passes `NERDPOLL_RESET_ADMIN` to the container, so recovering the built-in admin works in Docker.
- **Fixed:** When the port is already in use, the log no longer says `NerdPoll1337 is listening` before the error.
- **Added:** Repository setup: pull request, issue, and discussion templates, code owners, Dependabot for GitHub Actions, and a CI workflow with a required `verify` check that runs the supply-chain and repository checks.
