# NerdPoll1337 documentation

| Guide | What it covers |
| --- | --- |
| [Developing](developing.md) | Repository layout, checks, CI, the technology stack policy, and repository settings |

User guides (install, configuration, discovery sources, the NerdGram integration) are added as the features land.

## Adding documentation

- One topic per page. Add each new page to the table above.
- Write short, plain sentences. Name buttons, settings, and commands exactly as they appear.
- Use relative links between pages. `node scripts/check-repo.mjs` fails when a relative link or `#anchor` does not resolve.
- Examples use synthetic data only: documentation IP ranges (`192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24`, `2001:db8::/32`), `example.com` names, and placeholder credentials.
