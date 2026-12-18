# NerdPoll1337 documentation

| Guide | What it covers |
| --- | --- |
| [Install](install.md) | Docker and Node.js installs, first sign-in, settings, remote access, backup, upgrade, admin recovery |
| [Discovering networks](discovery.md) | Credentials, networks and targets, SNMP and SSH, crawling, schedules, MIBs, the inventory |
| [Sending diagrams to NerdGram](nerdgram.md) | Connecting NerdGram1337, what is sent, NerdGram on another machine or in Docker |
| [Users, roles, and sign-in](users.md) | Administrators and viewers, user management, profiles, passwords, two-factor sign-in |
| [Security](security.md) | How credentials and accounts are protected, and how to run NerdPoll safely |
| [Developing](developing.md) | Repository layout, running from source, checks, CI, the technology stack policy, repository settings |

Hyperscaler sources (AWS, Azure, GCP) are planned. Their guide is added when they land.

## Adding documentation

- One topic per page. Add each new page to the table above.
- Write short, plain sentences. Name buttons, settings, and commands exactly as they appear.
- Use relative links between pages. `node scripts/check-repo.mjs` fails when a relative link or `#anchor` does not resolve.
- Examples use synthetic data only: documentation IP ranges (`192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24`, `2001:db8::/32`), `example.com` names, and placeholder credentials.
