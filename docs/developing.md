# Developing NerdPoll1337

## Repository layout

```
AGENTS.md                 rules for coding agents. CLAUDE.md points at it
CHANGELOG.md              release notes. Pending work goes under ## Unreleased
SECURITY.md               vulnerability reporting policy
docs/                     guides. docs/README.md is the index
scripts/                  repository checks. Node built-ins only, no install needed
.github/workflows/ci.yml  runs on pull requests and pushes to main
```

## Checks

Both scripts need only Node 22 or later. They do not install anything.

| Command | What it checks |
| --- | --- |
| `node scripts/check-supply-chain.mjs` | Every workflow `uses:` is a 40-character commit SHA, no `package.json` has an install hook, and direct dependencies match `scripts/allowed-dependencies.json` |
| `node scripts/check-repo.mjs` | Relative Markdown links and anchors resolve, and `CHANGELOG.md` has `## Unreleased` |

## Continuous integration

`.github/workflows/ci.yml` runs on every pull request and every push to `main`.

- **repo checks** runs both scripts above.
- **verify** passes only when every job it `needs` succeeded. The branch ruleset requires this one check by name, so jobs added later (install, lint, build, test, Docker) go into its `needs` list and the required check never changes.

Release and container publishing workflows are added once the stack and version source are chosen.

## Technology stack

The application language, framework, and storage are not chosen yet. Until they are, and afterwards for each new one, adding a dependency, language, runtime, framework, database, or external service needs written approval in the issue first. That includes dev dependencies and swapping one package for another.

`scripts/allowed-dependencies.json` is the allowlist. `packages` maps each manifest path to its approved `dependencies` and `devDependencies`. `licenses` lists the licenses a dependency may use.

## Repository supply chain

Actions in `.github/workflows` are pinned to a full commit SHA, with the version in a comment on the same line. Checkout steps set `persist-credentials: false`, and each workflow starts at `contents: read`. Dependabot opens one weekly pull request for Actions. `.github/CODEOWNERS` names `@NetworkNerd1337` for `.github/` and the supply-chain files.

## Repository settings

These are owner settings. The files in the repository do not turn them on.

- **Ruleset on `main`.** Require a pull request before merging. Require the **verify** check. Block force pushes. Require a review from code owners.
- **Actions.** Require approval before a workflow runs from an outside collaborator (Settings, Actions, General).
- **Secret scanning and push protection.** Turn both on (Settings, Code security).
- **Private vulnerability reporting.** Turn it on (Settings, Code security) so [SECURITY.md](../SECURITY.md) works.
- **Discussions.** Turn it on (Settings, General, Features) so the Questions link in the issue chooser works.
