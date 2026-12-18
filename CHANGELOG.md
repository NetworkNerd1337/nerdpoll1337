# Changelog

Release notes for GitHub Releases. The heading for a release is `## X.Y.Z "Code name" - YYYY-MM-DD`.

`## Unreleased` is everything that is not in a numbered release yet. When that list is empty, the section is `_No unreleased items._`. Bullets start with `**Added:**`, `**Changed:**`, `**Fixed:**`, `**Docs:**`, or `**Upgrade:**`.

## Unreleased

- **Added:** The NerdPoll1337 application: a Node.js and TypeScript server (Express, `node:sqlite`) and a React web UI in NerdGram's style with light and dark themes. Runs with Node.js 22.13 or later, or in Docker.
- **Added:** Sign-in with administrator and viewer roles, a built-in `admin` account that cannot be deleted, user management, profiles (name, user name, email, phone, password, notes), optional authenticator-app two-factor sign-in with recovery codes, account lockout, and an audit log.
- **Added:** Encrypted credential sets for SNMPv2c, SNMPv3, and SSH. Secrets are encrypted with AES-256-GCM and never returned by the API.
- **Added:** Network discovery: networks defined by CIDR blocks, ranges, addresses, and host names; scans on demand and on a schedule; SNMP collection of the system group, interfaces, addresses, LLDP, CDP, and ENTITY-MIB; CDP and LLDP over SSH with pinned host keys; and neighbor crawling inside a crawl scope.
- **Added:** Vendor and platform identification, built-in standard MIBs, custom MIB import, and OID lookup.
- **Added:** A paginated, searchable device inventory on the dashboard and the Devices page, with device details and CSV export.
- **Added:** NerdGram integration: NerdPoll sends each network to NerdGram1337's automation API as a network diagram, automatically after each scan or on demand.
- **Added:** `NERDPOLL_RESET_ADMIN` recovers the built-in admin account when its password and authenticator are lost.
- **Added:** A Docker image (non-root, read-only root file system) with Compose file and health check, and `npm run dev` for development.
- **Added:** CI for the server and client on Node.js 22 and 24, a Docker build and smoke test, a dependency allowlist that also checks lockfile sources and licenses, and Dependabot for npm and the base image.
- **Docs:** A full user guide in `docs/`, with screenshots: getting started, install, features, discovery, NerdGram, users, configuration, data and backups, upgrading, troubleshooting, FAQ, security, the HTTP API, releases, roadmap, and developing.
- **Fixed:** `compose.yaml` now passes `NERDPOLL_RESET_ADMIN` to the container, so recovering the built-in admin works in Docker.
- **Fixed:** When the port is already in use, the log no longer says `NerdPoll1337 is listening` before the error.
- **Added:** Repository setup: pull request, issue, and discussion templates, code owners, Dependabot for GitHub Actions, and a CI workflow with a required `verify` check that runs the supply-chain and repository checks.
