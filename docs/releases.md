# Versioning and releases

How NerdPoll is numbered, where to see the version you run, and how releases are made.

[Back to the documentation index](README.md)

## Contents

- [Version numbers](#version-numbers)
- [Code names](#code-names)
- [Where the version is shown](#where-the-version-is-shown)
- [Current state](#current-state)
- [The changelog](#the-changelog)
- [Supported versions](#supported-versions)
- [Cutting a release](#cutting-a-release)
- [What the release workflow does](#what-the-release-workflow-does)
- [See also](#see-also)

## Version numbers

Releases use semantic versions, `X.Y.Z`:

| Part | When it changes |
| --- | --- |
| `X`, the major version | An upgrade needs action that could break an install or a script, such as a change to the [HTTP API](api.md) or to a setting. |
| `Y`, the minor version | The release adds features. Upgrading needs no action beyond [the usual steps](upgrading.md). |
| `Z`, the patch | The release fixes problems. |

The root `package.json` `version` is the version of the tree you have. `server/package.json` and `client/package.json` carry the same number.

A git tag and a GitHub Release use the same numbers with a leading `v`, such as `v1.9.0`.

## Code names

From `1.6` on, each minor version has a code name. Its patches keep it, so `1.6.1` would also be Lookout. The names come from keeping watch and finding the way at sea, as NerdGram's come from navigation.

| Versions | Code name | First release |
| --- | --- | --- |
| `1.0` to `1.5` | None | `1.0.5` |
| `1.6` | Lookout | `1.6.0` |
| `1.7` | Sounding | `1.7.0` |
| `1.8` | Spyglass | `1.8.0` |
| `1.9` | Crow's Nest | `1.9.0` |

The `codenames` in the root `package.json` are what NerdPoll reads. A changelog heading has the same name, and [the release check](#what-the-release-workflow-does) fails when they differ. The [roadmap](roadmap.md#milestones) says what each release was for.

## Where the version is shown

- The [docs tab](features.md#the-docs-button) has the version and its code name at the top.
- `GET /api/health` answers with `version` and `install` (`docker` or `node`), without signing in:

  ```bash
  curl -s http://127.0.0.1:8790/api/health
  ```

- `GET /api/about`, for a signed-in user, adds `codename` and `commit`. `commit` is the git commit the image was built from, when one was given at build time (`NERDPOLL_COMMIT`).
- The server log's first line, `NerdPoll1337 is listening`, includes the version and install type.

## Current state

The newest release is `1.9.0`, Crow's Nest. There are two images (see [Install](install.md#docker)):

- **Published:** `ghcr.io/networknerd1337/nerdpoll1337:1.9.0`. `latest` names it until the next release, and `compose.yaml` runs `latest`.
- **Built from your checkout:** `compose.build.yaml` builds `nerdpoll1337:local`.

From here on the numbers follow [Version numbers](#version-numbers). A change that needs action from you, such as a change to the HTTP API, raises the major version.

Three releases are exceptions, by the maintainer's choice:

- **`1.1.0`**, a minor version, has two small changes to the HTTP API that can stop a script. [Upgrading](upgrading.md#110) lists them.
- **`1.2.1`**, a patch, changes the command that builds the Docker image from a checkout. See [Upgrading](upgrading.md#121).
- **`1.3.1`**, a patch, adds features to the web interface and a filter to the API.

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

Fixes, including security fixes, go into the newest release. Upgrade to it to get them. Report security problems as [SECURITY.md](../SECURITY.md) explains.

## Cutting a release

Releases are made by the maintainer, who names the version and the code name. In short:

1. On a branch, move the `## Unreleased` bullets under a new heading, `## X.Y.Z "Code name" - YYYY-MM-DD`. A new minor version gets its name under `codenames` in the root `package.json`, and a row in [Code names](#code-names) and in the [roadmap](roadmap.md#milestones). Leave `_No unreleased items._` under `## Unreleased`.
2. Set the same version in the root, `server`, and `client` folders: run `npm version X.Y.Z --no-git-tag-version` in each. It updates `package.json`, and the lockfile's own version where there is one. It changes no dependency.
3. Check it: `node scripts/release-notes.mjs vX.Y.Z` prints the notes, or says what does not match. Run every check in [Developing](developing.md).
4. Merge the pull request to `main`.
5. Tag the merge commit and push the tag:

   ```bash
   git tag -a vX.Y.Z -m "vX.Y.Z Code name" <merge commit>
   ```

   Use `-s` instead of `-a` to sign the tag with your own key.

   ```bash
   git push origin vX.Y.Z
   ```

   The [release workflow](#what-the-release-workflow-does) does the rest.
6. **First release only:** the image's package starts private on GHCR. Make it public under the package's **Package settings**, **Change visibility** (decided in issue #21). Then check that `docker pull ghcr.io/networknerd1337/nerdpoll1337:X.Y.Z` works signed out.

If the workflow fails:

- **Before the image is pushed:** nothing was published. Fix the cause, delete the tag, and tag again.
- **After the image is pushed:** a tag on GHCR or the GitHub Release may exist. Make a new patch release rather than moving a published tag.

## What the release workflow does

`.github/workflows/release.yml` runs on a `vX.Y.Z` tag:

1. **Release checks**: the tag is on a commit of `main`. `scripts/release-notes.mjs` then checks that every `package.json` and lockfile is at `X.Y.Z`. `CHANGELOG.md` must have that version's section, with the code name of `package.json` and at least one bullet.
2. **Every check**: it runs `ci.yml`, as a pull request does, with [the full set of browser tests](developing.md#which-browser-tests-run).
3. **Images**: it builds the linux/amd64 image and the linux/arm64 one (under emulation). It runs `scripts/docker-smoke.sh` on each, before anything is pushed.
4. **Publish**: it pushes, attests, and signs the image. See below.
5. **GitHub Release**: it is named `vX.Y.Z Code name`, as the tag's message is. Its notes are the changelog section, the image digest, and the commands to verify it.

The publish step does this:

- It pushes both images to `ghcr.io/networknerd1337/nerdpoll1337` as `X.Y.Z`, `X.Y`, and `latest`, with BuildKit's SBOM and provenance.
- It adds a GitHub build-provenance attestation.
- It signs the image with cosign, keyless. Then it verifies the signature as [Verify the image](install.md#verify-the-image) tells users to.

Some pull requests run steps 1 and 3 and publish nothing: those that change the workflow, the `Dockerfile`, `.dockerignore`, the notes script, or the smoke test. Step 1 then checks the current version and the Unreleased section.

## See also

- [Upgrading](upgrading.md)
- [Roadmap](roadmap.md)
- [Developing](developing.md)
