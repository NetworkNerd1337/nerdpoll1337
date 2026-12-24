# Documentation

Guides for installing NerdPoll1337, using it, and working on it.

[Back to the README](../README.md)

## Pages

Start here:

- [Getting started](getting-started.md). From a fresh install to a scanned network and a diagram in NerdGram, step by step.
- [Install](install.md). Run NerdPoll with Docker, or with Node.js on the machine, then sign in for the first time.
- [FAQ](faq.md). Short answers to the questions that come up first, with a link to the page that has the detail.

Using NerdPoll:

- [Features](features.md). A tour of every screen: the dashboard, devices, the map, the crypto inventory, the CBOM, networks, scans, credentials, MIBs, settings, users, the audit log, and your profile.
- [Discovering networks](discovery.md). Credentials, targets, SNMP and SSH, neighbor crawling, schedules, vendor identification, MIBs, and what each scan reads.
- [Crypto inventory](crypto.md). Allow crypto scans of a network, run one, and read the TLS versions, cipher suites, key exchange groups (post-quantum included), and certificates each address offers, its SSH servers' algorithms and host keys, and the crypto discovery already knows; the ports to scan, with an estimate first, and scheduled crypto scans with what changed; findings and post-quantum readiness; a CycloneDX CBOM, CSV exports, and certificate expiry alerts; what a crypto scan sends, for your security team.
- [CBOM](cbom.md). The cryptography bill of materials in the app: every asset and what stops if you turn it off, whether NIST's transition, CNSA 2.0, and your own policy allow it, a post-quantum migration plan with dates, priorities, and the upgrades that move the most, its history with what each scan changed, and CBOMs from source code scanners in the same bill.
- [Reading cloud accounts](cloud.md). AWS: the read-only IAM policy, the credential and network, what each resource becomes, links, and regions that cannot be read. Azure: the Reader role, the service principal, what is read and how it maps, and subscriptions that cannot be read. GCP: the read-only custom role, the service account key, what is read and how it maps, Cloud Router BGP sessions, and projects that cannot be read.
- [Sending diagrams to NerdGram](nerdgram.md). Connect NerdGram1337, choose a diagram view, and see what is sent.
- [Using NerdPoll with other tools](integrations.md). Read a whole network's devices, interfaces, and links in one call, with an API token, or have NerdPoll push it after each scan, for scripts, a CMDB, or your own apps; give Prometheus the devices to poll with snmp_exporter; keep NetBox up to date; give Ansible its inventory; let an assistant such as Claude read the inventory over MCP; and what else other tools can use.
- [Webhooks](webhooks.md). Tell Slack, Microsoft Teams, or your own systems when a device stops answering, a link is lost, or a scan or sync fails, with signed deliveries and retries.
- [Users, roles, and sign-in](users.md). Administrators and viewers, the built-in admin, profiles, passwords, two-factor sign-in, sessions, and the audit log.

Running NerdPoll:

- [Configuration](configuration.md). Every environment variable, the settings an administrator changes in the app, logging, and remote access behind a reverse proxy.
- [Data and backups](data-and-backups.md). What lives in the data folder, how to back it up, check a backup, and restore it, and how to look after and rotate the encryption key.
- [Distributed nodes](distributed.md). Run several NerdPolls as one: a master that holds the inventory, and slaves at other sites, joined over mutual TLS.
- [Monitoring](monitoring.md). Watch NerdPoll with Prometheus: a scrape job with a viewer API token, every metric, and example alerts for failing scans, syncs, and cloud reads.
- [Upgrading](upgrading.md). Take a backup, replace the app, and roll back if you need to.
- [Troubleshooting](troubleshooting.md). Start-up errors, scans that find nothing, sign-in problems, and NerdGram sync failures.
- [Security](security.md). How credentials and accounts are protected, and how to run NerdPoll safely. How to report a vulnerability is in the [security policy](../SECURITY.md).

Reference:

- [HTTP API](api.md). The JSON API the web app uses, for scripts that read the inventory or start scans, and the API tokens they use.
- [Versions and releases](releases.md). How versions are numbered and where the changes are listed.
- [Roadmap](roadmap.md). What is built, and what is planned.
- [Developing](developing.md). The project folders, the npm scripts, the checks, CI, and the technology stack policy.
- [Acceptance checklist](acceptance.md). Every feature, how to check it in the web app, and the test that covers it. The gate before new features.

## Adding documentation

A new feature gets a section in the right page, or a new page when it is a whole topic, and a line in Pages above. The README only gets a one-line feature bullet and a link, never the reference detail.

A pull request does not bump the version. Add the change under `## Unreleased` in `CHANGELOG.md`. See [Versions and releases](releases.md).

### Writing rules

- Write short, plain sentences. Name buttons, fields, and menu items exactly as the app shows them, in bold: **Scan now**, **Settings & outputs**.
- Use relative links between pages. `node scripts/check-repo.mjs` fails when a relative link or a `#anchor` does not resolve.
- Examples use synthetic data only: documentation IP ranges (`192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24`, `2001:db8::/32`), `example.com` names, and placeholder credentials. Never a real host name, address, community, or token.
- Give each shell command its own code block, so it can be copied on its own.
- Screenshots go in `images/`, taken at 1280 by 800 from a lab with synthetic devices. Every image has alt text that says what it shows.

### Page template

Every page starts with an H1 and a one-line summary, then a link back to this index. A page with more than about four sections has a Contents list. Sections are H2. Subsections are H3. The page ends with See also, a list of related pages. This index links back to the README. The other pages link here.

```text
# Title

One sentence that says what the page is.

[Back to the documentation index](README.md)

## Contents

- [Section](#section)

## Section

### Subsection

## See also

- [Related page](related.md)
```

Leave out Contents when the page has fewer than about four sections. See also stays.

### Where a new topic goes

Put the section on the page a reader would open for that topic. Install steps go in [Install](install.md). A setting goes in [Configuration](configuration.md). Something you do on a screen goes in [Features](features.md), with the detail on the topic page: a new discovery source in [Discovering networks](discovery.md), a new consumer on its own page like [Sending diagrams to NerdGram](nerdgram.md), or, for an output to tools other than NerdGram, a section in [Using NerdPoll with other tools](integrations.md). A problem and its fix go in [Troubleshooting](troubleshooting.md).

A cloud source goes in [Reading cloud accounts](cloud.md): AWS, Azure, and GCP today.

## See also

- [NerdPoll1337](../README.md)
- [Changelog](../CHANGELOG.md)
- [License](../LICENSE)
