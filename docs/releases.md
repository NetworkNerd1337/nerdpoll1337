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
- [What the release workflow does](#what-the-release-workflow-does)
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

No release has been published yet. The tree is at `0.1.0` and is pre-release: anything may change before `1.0.0`. The release workflow is ready; the first release publishes the first image to `ghcr.io/networknerd1337/nerdpoll1337`. Until then, Compose builds `nerdpoll1337:local` from your checkout. See [Install](install.md).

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

Releases are made by the maintainer, who names the version and the code name. In short:

1. On a branch, move the `## Unreleased` bullets under a new heading, `## X.Y.Z "Code name" - YYYY-MM-DD` (the code name is optional), and leave `_No unreleased items._` under `## Unreleased`.
2. Set the same version in the root, `server`, and `client` folders with `npm version X.Y.Z --no-git-tag-version` in each. It updates `package.json`, and the lockfile's own version where there is one, and changes no dependency.
3. Check it: `node scripts/release-notes.mjs vX.Y.Z` prints the notes, or says what does not match. Run every check in [Developing](developing.md).
4. Merge the pull request to `main`.
5. Tag the merge commit and push the tag:

   ```bash
   git tag -a vX.Y.Z -m "X.Y.Z" <merge commit>
   ```

   Use `-s` instead of `-a` to sign the tag with your own key.

   ```bash
   git push origin vX.Y.Z
   ```

   The [release workflow](#what-the-release-workflow-does) does the rest.
6. **First release only:** the image's package starts private on GHCR. Make it public under the package's **Package settings**, **Change visibility** (decided in issue #21), and check that `docker pull ghcr.io/networknerd1337/nerdpoll1337:X.Y.Z` works signed out.

If the workflow fails before the image is pushed, nothing was published: fix the cause, delete the tag, and tag again. If it fails after, a tag on GHCR or the GitHub Release may exist; make a new patch release rather than moving a published tag.

## What the release workflow does

`.github/workflows/release.yml` runs on a `vX.Y.Z` tag:

1. **Release checks**: the tag is on a commit of `main`, every `package.json` and lockfile is at `X.Y.Z`, and `CHANGELOG.md` has its section with at least one bullet (`scripts/release-notes.mjs`).
2. **Every check**: it runs `ci.yml`, exactly what a pull request runs.
3. **Images**: builds the linux/amd64 image and the linux/arm64 one (under emulation), and runs `scripts/docker-smoke.sh` on each, before anything is pushed.
4. **Publish**: pushes both to `ghcr.io/networknerd1337/nerdpoll1337` as `X.Y.Z`, `X.Y`, and `latest`, with BuildKit's SBOM and provenance, adds a GitHub build-provenance attestation, and signs the image with cosign, keyless, then verifies the signature as [Verify the image](install.md#verify-the-image) tells users to.
5. **GitHub Release**: named `X.Y.Z "Code name"`, with the changelog section as its notes, followed by the image digest and the commands to verify it.

A pull request that changes the workflow, the `Dockerfile`, `.dockerignore`, the notes script, or the smoke test runs steps 1 (on the current version, with the Unreleased section) and 3, and publishes nothing.

## See also

- [Upgrading](upgrading.md)
- [Roadmap](roadmap.md)
- [Developing](developing.md)
