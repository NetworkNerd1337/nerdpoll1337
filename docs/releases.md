# Versioning and releases

How NerdPoll is numbered, where to see the version you run, and how releases are made.

[Back to the documentation index](README.md)

## Contents

- [Version numbers](#version-numbers)
- [Where the version is shown](#where-the-version-is-shown)
- [Current state](#current-state)
- [The changelog](#the-changelog)
- [Supported versions](#supported-versions)
- [Cutting a release](#cutting-a-release)
- [See also](#see-also)

## Version numbers

Releases use semantic versions, `X.Y.Z`:

- `X`, the major version, changes when an upgrade needs action that could break an install or a script, such as a change to the [HTTP API](api.md) or to a setting.
- `Y`, the minor version, adds features. Upgrading needs no action beyond [the usual steps](upgrading.md).
- `Z`, the patch, fixes problems.

The root `package.json` `version` is the version of the tree you have; `server/package.json` and `client/package.json` carry the same number. A git tag and a GitHub Release use the same numbers with a leading `v`, such as `v0.1.0`. A release may also have a code name, written in its changelog heading.

## Where the version is shown

- `GET /api/health` answers with `version` and `install` (`docker` or `node`), without signing in:

  ```bash
  curl -s http://127.0.0.1:8790/api/health
  ```

- `GET /api/about`, for a signed-in user, adds `commit`: the git commit the image was built from, when it was given at build time (`NERDPOLL_COMMIT`).
- The server log's first line, `NerdPoll1337 is listening`, includes the version and install type.

## Current state

No release has been published yet. The tree is at `0.1.0` and is pre-release: anything may change before `1.0.0`. There is no published Docker image; Compose builds `nerdpoll1337:local` from your checkout. See [Install](install.md).

## The changelog

[CHANGELOG.md](../CHANGELOG.md) lists every user-visible change. Work that is not in a release yet is under `## Unreleased`. A release moves those bullets under a heading of the form `## X.Y.Z "Code name" - YYYY-MM-DD`.

Each bullet starts with its kind:

| Prefix | Meaning |
| --- | --- |
| **Added:** | A new feature. |
| **Changed:** | Something works differently. |
| **Fixed:** | A bug fix. |
| **Docs:** | Documentation only. |
| **Upgrade:** | Something you must do when you upgrade. Read these before every upgrade. |

## Supported versions

Until the first release, only the latest commit on `main` is supported. Once releases exist, fixes, including security fixes, go into the newest release. Report security problems as [SECURITY.md](../SECURITY.md) explains.

## Cutting a release

Releases are made by the maintainer. In short:

1. Move the `## Unreleased` bullets under a new version heading, and leave `_No unreleased items._` under `## Unreleased`.
2. Set the same version in the root, `server`, and `client` folders with `npm version X.Y.Z --no-git-tag-version` in each. It updates `package.json`, and the lockfile's own version where there is one, and changes no dependency.
3. Run every check in [Developing](developing.md), and build and smoke-test the Docker image.
4. Merge to `main`, tag the merge commit `vX.Y.Z`, and publish a GitHub Release with the changelog section as its notes.

## See also

- [Upgrading](upgrading.md)
- [Roadmap](roadmap.md)
- [Developing](developing.md)
