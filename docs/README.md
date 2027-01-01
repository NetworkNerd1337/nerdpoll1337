# Documentation

Guides for installing NerdPoll1337, using it, and working on it. They ship with NerdPoll: the **Docs** button on every page opens the copy for the version you run. See [The Docs button](features.md#the-docs-button).

[Back to the README](../README.md)

## Pages

### Start here

| Page | What it covers |
| --- | --- |
| [Getting started](getting-started.md) | From a fresh install to a scanned network and a diagram in NerdGram |
| [Install](install.md) | Docker or Node.js, running as a service, and the first sign-in |
| [FAQ](faq.md) | Short answers to common first questions |

### Using NerdPoll

| Page | What it covers |
| --- | --- |
| [Features](features.md) | A tour of every screen |
| [Discovering networks](discovery.md) | Credentials, targets, SNMP, SSH, gNMI, neighbors, schedules, MIBs, and what a scan reads |
| [Reading network controllers](controllers.md) | UniFi, Meraki, Juniper Mist, Aruba Central, and Catalyst Center: the sign-in each needs, what is read, and how it maps |
| [Reading virtualization hosts](virtualization.md) | VMware vCenter and Proxmox VE: the read-only access each needs, the hosts and virtual machines, and their links to switches |
| [Reading cloud accounts](cloud.md) | AWS, Azure, and GCP: the read-only access each needs, what is read, and how it maps |
| [Crypto inventory](crypto.md) | Allow and run crypto scans, read the findings, and what a scan sends |
| [Configurations](configurations.md) | Search every configuration backup, and check devices against your own rules |
| [CBOM](cbom.md) | Assets, policies, the post-quantum migration plan, history, and imported CBOMs |
| [AI identification](ai.md) | Let a local or cloud AI model suggest what unknown hosts are: setup, what is sent, and how to decide |
| [Sending diagrams to NerdGram](nerdgram.md) | Connect NerdGram, choose a view, and see what is sent |
| [Using NerdPoll with other tools](integrations.md) | The topology export, HTTP feeds, Prometheus, NetBox, and Ansible |
| [MCP server](mcp.md) | Connect an assistant such as Claude: setup, every tool, and what it can never do |
| [Webhooks](webhooks.md) | Tell Slack, Microsoft Teams, or your own systems what changed or failed |
| [Users, roles, and sign-in](users.md) | Administrators, operators, and viewers, passwords, two-factor sign-in, sessions, and the audit log |

### Running NerdPoll

| Page | What it covers |
| --- | --- |
| [HTTPS](https.md) | Let NerdPoll generate a certificate, or make one on macOS, Windows, or Linux and upload it. Trust, renew, and replace it. The CAs NerdPoll trusts. |
| [Configuration](configuration.md) | Environment variables, settings in the app, logging, and remote access behind a reverse proxy |
| [Data and backups](data-and-backups.md) | The data folder, backups, checking and restoring them, and the encryption key |
| [Distributed nodes](distributed.md) | A master, slaves at other sites, and an HA master that can take over |
| [Polling agent for network devices](agent.md) | A slave in a container on a Cisco Catalyst or a Docker host: install, update, and remove it |
| [Monitoring](monitoring.md) | The Prometheus scrape job, every metric, and example alerts |
| [Upgrading](upgrading.md) | Back up, replace the app, and roll back |
| [Troubleshooting](troubleshooting.md) | Start-up errors, scans that find nothing, sign-in problems, and failed syncs |
| [Security](security.md) | How credentials and accounts are protected, and how to run NerdPoll safely |

To report a vulnerability, see the [security policy](../SECURITY.md).

### Reference

| Page | What it covers |
| --- | --- |
| [HTTP API](api.md) | Every route, its fields, API tokens, and the OpenAPI document |
| [Versions and releases](releases.md) | How versions are numbered, and where changes are listed |
| [Roadmap](roadmap.md) | What is built, and what is planned |
| [Developing](developing.md) | Project folders, npm scripts, checks, CI, and the technology stack |
| [Acceptance checklist](acceptance.md) | Every feature, how to check it, and the test that covers it |

## Adding documentation

- A new feature gets a section on the right page. A whole new topic gets its own page and a row in [Pages](#pages).
- The README gets one line and a link, never the detail.

A pull request does not bump the version. Add the change under `## Unreleased` in `CHANGELOG.md`. See [Versions and releases](releases.md).

### Writing rules

- **One idea per sentence.** Aim for 10 to 20 words, and stay under about 30.
- **Short paragraphs.** One to three sentences. Three or more parallel facts are a list, and fields, options, or limits are a table.
- **Short table cells.** One or two sentences. Longer detail goes in a section, linked from the cell.
- **Say it once.** Put a fact on the page a reader would open for it, and link to it from the others.
- **Complete.** Give defaults, limits, and exceptions. Shorter never means leaving out a condition.
- **Exact names.** Name buttons, fields, and menu items exactly as the app shows them, in bold: **Scan now**, **Settings & outputs**.
- Use relative links between pages. `node scripts/check-repo.mjs` fails when a relative link or a `#anchor` does not resolve.
- Examples use synthetic data only: documentation IP ranges (`192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24`, `2001:db8::/32`), `example.com` names, and placeholder credentials. Never a real host name, address, community, or token.
- Give each shell command its own code block, so it can be copied on its own.
- **Use only the Markdown NerdPoll draws.** `client/test/docs.test.ts` fails on what it does not know, and other HTML shows as text. These work:
  - headings, paragraphs, lists, tables, quotes, and fenced code blocks;
  - links, images, bold, italics, and code;
  - `<br>`, and comments on a line of their own.
- Screenshots go in `images/`, taken at 1280 by 800 from a lab with synthetic devices. Every image has alt text that says what it shows.

### Page template

- The page starts with an H1, a one-line summary, and a link back to this index.
- A page with more than about four sections has a Contents list.
- Sections are H2. Subsections are H3.
- The page ends with See also, a list of related pages.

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

### Where a new topic goes

| Topic | Page |
| --- | --- |
| An install step | [Install](install.md) |
| A setting | [Configuration](configuration.md) |
| Something you do on a screen | [Features](features.md), with the detail on the topic's page |
| A new discovery source | [Discovering networks](discovery.md) |
| A controller | [Reading network controllers](controllers.md) |
| A virtualization product | [Reading virtualization hosts](virtualization.md) |
| A cloud source | [Reading cloud accounts](cloud.md) |
| An output to another tool | [Using NerdPoll with other tools](integrations.md), or its own page if it is as large as [NerdGram's](nerdgram.md) |
| A problem and its fix | [Troubleshooting](troubleshooting.md) |

## See also

- [NerdPoll1337](../README.md)
- [Changelog](../CHANGELOG.md)
- [License](../LICENSE)
