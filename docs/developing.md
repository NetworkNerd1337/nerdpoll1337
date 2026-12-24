# Developing NerdPoll1337

How to run NerdPoll from source, run the checks, and change it safely.

[Back to the documentation index](README.md)

## Contents

- [Repository layout](#repository-layout)
- [Run it from source](#run-it-from-source)
- [Checks](#checks)
- [Functional gates](#functional-gates)
- [The acceptance lab](#the-acceptance-lab)
- [Continuous integration](#continuous-integration)
- [Technology stack](#technology-stack)
- [Install hygiene](#install-hygiene)
- [Repository supply chain](#repository-supply-chain)
- [Repository settings](#repository-settings)
- [See also](#see-also)

## Repository layout

```
server/                   API, discovery, storage (Express, node:sqlite). See server/src/
client/                   web UI (React, Vite). Built to client/dist and served by the server
e2e/                      the browser gate: Playwright tests, one per acceptance row (not in the image)
scripts/                  repository checks, the dev runner, the Docker smoke test
docs/                     guides. docs/README.md is the index
Dockerfile, compose.yaml  the container image and how to run it
CHANGELOG.md              release notes. Pending work goes under ## Unreleased
SECURITY.md               vulnerability reporting policy
.github/workflows/ci.yml  runs on pull requests and pushes to main
```

The server keeps discovery and output apart. Collectors in `server/src/discovery/` write devices, interfaces, and neighbors to the inventory (`server/src/devices/`). Consumers in `server/src/consumers/` read the inventory and send it on. NerdGram is the first consumer. A new consumer needs no change to the collectors.

## Run it from source

You need Node.js 24 LTS (24.11.0 or later) and npm 11 or later.

```bash
npm ci --prefix server
```

```bash
npm ci --prefix client
```

```bash
npm run dev
```

`npm run dev` starts the API on `127.0.0.1:8790` (restarts on save) and Vite on `localhost:5174` (hot reload). Open http://localhost:5174. Vite forwards `/api` to the server. Data goes to `./data`, which git ignores. The first start prints where to find the admin password; see [Install](install.md#first-sign-in).

To run the production build instead:

```bash
npm run build
```

```bash
npm start
```

## Checks

| Command | What it checks |
| --- | --- |
| `node scripts/check-supply-chain.mjs` | Workflow `uses:` lines are SHA-pinned. No `package.json` has an install hook. Every `package.json` and every direct dependency is on the allowlist. Each lockfile matches its manifest, and every package in it resolves from the npm registry with a sha512 hash and an allowed license. |
| `node scripts/check-repo.mjs` | Relative Markdown links and anchors resolve, `CHANGELOG.md` has `## Unreleased`, and the root, `server`, and `client` versions agree. |
| `node scripts/check-routes.mjs` | The route gate. Every route the server registers is in the route table in [HTTP API](api.md#routes), and every row there is a route. Every route is called by a server test that does more than expect a refusal. Every API call in `client/src` names a registered route. |
| `npm run typecheck --prefix server` (and `client`) | TypeScript, strict. |
| `npm run lint --prefix server` (and `client`) | oxlint. |
| `npm test --prefix server` (and `client`) | Vitest. Discovery tests use synthetic devices; one suite runs net-snmp's own agent on `127.0.0.1`. `server/test/routes.test.ts` calls every route in the API table as an anonymous caller and as a viewer, and checks that the server enforces its **Who**. |
| `npm run build --prefix server` (and `client`) | The production build. |
| `node scripts/check-acceptance.mjs` | The acceptance gate. Every row of the [acceptance checklist](acceptance.md) has a browser test in `e2e/tests/` whose title starts with its ID, and every browser test has a row. No test is skipped, focused, or marked fixme. |
| `npm test --prefix e2e` | The browser gate. Runs every acceptance row in Chromium against a lab it starts on ports 8797 and 8798; the key rotation and backup rows also start a NerdPoll of their own (`e2e/tests/ownServer.ts`) from `server/dist` on port 8799. Build the client and the server first; install Chromium once with `npx playwright install chromium` in `e2e/`. `npm run typecheck --prefix e2e` and `npm run lint --prefix e2e` check the suite itself. |
| `scripts/docker-smoke.sh <image>` | Runs a built image read-only as uid 1001: sign-in, the forced password change, an encrypted credential, a loopback SNMP scan, restart, and an unwritable data directory. |

The four repository scripts use Node built-ins only and need no install.

Tests never touch a real network or cloud account. They use the documentation ranges (`192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24`, `2001:db8::/32`), `example.com` names, and placeholder credentials.

## Functional gates

What is built is shown to work before anything is added.

- **Checks green first.** No feature work starts while a check fails, or while a row of the [acceptance checklist](acceptance.md) is known to fail.
- **Routes.** A new route goes into the route table in [HTTP API](api.md#routes) with who may call it, and gets a server test of what it does. `check-routes.mjs` and `routes.test.ts` fail the build otherwise.
- **Bug fixes.** Each fix comes with a test that fails without it: a server or client test, or a browser test when only a browser can show the bug.
- **Pages.** Every row of the [acceptance checklist](acceptance.md) is a browser test, run in CI. A change to a page runs the suite and lists that page's row IDs in the pull request. A new feature adds its rows, each with a browser test named by its ID. No test is skipped or loosened to get green.
- **Browser.** `check-acceptance.mjs` fails if a row has no browser test or a test has no row.
- **Docs are claims.** When the docs and the app disagree, the change fixes whichever is wrong.
- **Cloud collectors.** The cloud collectors use the providers' SDKs (approved in issue #9). Each reads through its own seam (`AwsApiFactory` in `server/src/cloud/aws/api.ts`, `AzureApiFactory` in `server/src/cloud/azure/api.ts`, `GcpApiFactory` in `server/src/cloud/gcp/api.ts`), so tests use a fake account and never a real one. A seam exposes only read calls, and its adapter keeps no key material: the AWS adapter copies only the fields it maps, and the Azure and GCP adapters remove every key, secret, and password property (`scrubKeys` in `server/src/cloud/build.ts`) as items arrive. The GCP adapter takes a `fetchImplementation`, so its tests answer the token endpoint and the Compute Engine API from canned responses; test keys are made at run time, never committed.

## The acceptance lab

`npm run lab --prefix server` runs the real app with synthetic devices behind the SNMP, SSH, and TCP probe seams, a fake AWS account behind the AWS seam, a fake Azure tenant behind the Azure seam, a fake GCP service account behind the GCP seam, and a fake NerdGram, on `127.0.0.1:8795` and `8796`. It sends nothing on the network. Silent addresses wait out the SNMP timeout, as on a real network, so a scan of a `/24` takes about 15 seconds: long enough to watch it and cancel it. Build the client first (`npm run build --prefix client`). The sign-in, community, targets, and NerdGram tokens are in [The lab](acceptance.md#the-lab). The browser suite starts its own lab.

## Continuous integration

`.github/workflows/ci.yml` runs on every pull request and every push to `main`.

- **repo checks** runs the four repository scripts.
- **server / client (node 24)** run `npm ci`, `npm audit signatures`, `npm audit --omit=dev --audit-level=high`, typecheck, lint, test, and build.
- **docker image** builds the image and runs `scripts/docker-smoke.sh`.
- **browser acceptance** installs the server, client, and `e2e/` from their lockfiles, builds the client, installs Chromium, and runs every acceptance row in the browser against the lab.
- **verify** passes only when every job it `needs` succeeded. The branch ruleset requires this one check by name, so a new job goes into its `needs` list and the required check never changes.

`ci.yml` can also be called by another workflow. `.github/workflows/release.yml` calls it on a release tag, then builds, smoke-tests, signs, and publishes the image and the GitHub Release; see [What the release workflow does](releases.md#what-the-release-workflow-does). It runs on a pull request too, without publishing, when the pull request changes the workflow, the `Dockerfile`, `.dockerignore`, `scripts/release-notes.mjs`, or `scripts/docker-smoke.sh`.

## Technology stack

The stack below is approved. Adding, removing, or swapping a dependency, language, runtime, framework, database, or external service needs written approval in an issue first. That includes dev dependencies, `@types` packages, and a package that only replaces one already approved.

| Package | Where | Why |
| --- | --- | --- |
| Node.js 24 LTS, 24.11.0 or later | runtime | The only supported runtime (issue #4). Its OpenSSL 3.5 gives outbound HTTPS a hybrid post-quantum key exchange; see [Security](security.md#post-quantum-readiness). `engines` and `engine-strict` enforce it at install, and the server at start. |
| express | server | HTTP server and routing. The same as NerdGram. |
| zod | server | Validates every request body and query. |
| net-snmp | server | SNMP v2c and v3 client, MIB parsing. Pure JavaScript. |
| ssh2 | server | SSH to read neighbors from the CLI, and to poll devices that answer only SSH. Uses its JavaScript crypto (install scripts are off). |
| @aws-sdk/client-ec2, @aws-sdk/client-elastic-load-balancing-v2, @aws-sdk/client-network-firewall, @aws-sdk/client-direct-connect, @aws-sdk/client-sts | server | Read-only calls to AWS for the AWS collector, signed with SigV4. Approved in issue #9. |
| @azure/identity, @azure/arm-resourcegraph | server | Sign-in with a service principal's client secret, and read-only Azure Resource Graph queries, for the Azure collector. Approved in issue #9. |
| @google-cloud/compute | server | Read-only Compute Engine list calls and Cloud Router status for the GCP collector, signed in with a service account key (it brings google-auth-library and google-gax). Approved in issue #9. Its dependency protobufjs has a postinstall script that only checks its command-line tool; it is skipped (`ignore-scripts`). |
| @grpc/grpc-js, protobufjs | server | gNMI (#146): the gRPC client, in pure JavaScript, and the codec for the gNMI messages from OpenConfig's `gnmi.proto`, vendored in `server/proto`. The client is built with only the `Capabilities` and `Get` calls. Approved in issue #146. Both were already installed through @google-cloud/compute; they are direct dependencies now. protobufjs's postinstall script is skipped, as above. |
| node:sqlite | server | The database. Built into Node, so it is not a package. |
| react, react-dom, react-router-dom | client | The UI. |
| qrcode-generator | client | The QR code for authenticator-app setup. No dependencies. |
| typescript, vite, @vitejs/plugin-react, tsx | dev | Build and dev server. |
| vitest, supertest, oxlint, @types/* | dev | Tests, API tests, lint, type declarations. |
| @playwright/test | e2e (dev) | The browser gate: every acceptance row in Chromium. Pinned exactly; approved in issue #2 for `e2e/` only. Its browser is downloaded by `npx playwright install`, not by an install script. |

Not approved without an issue: other cloud SDKs than those above, ORMs and query builders, other databases or caches, CSS frameworks and component libraries, state-management libraries, date libraries, HTTP client libraries (Node has `fetch`), native add-ons, and process managers.

`scripts/allowed-dependencies.json` is the allowlist:

- `packages` maps each manifest path to its approved `dependencies` and `devDependencies`. Every `package.json` in the repository must be listed.
- `licenses` lists the licenses any installed package may use. `devOnlyLicenses` lists licenses allowed only for packages that never reach the runtime (MPL-2.0, for Vite's `lightningcss`).
- `licenseOverrides` gives the license for a package whose lockfile entry has none because its `package.json` uses the old `licenses` array. Check the package before you add one.
- `installScripts` acknowledges a package that declares an install script, with the reason it works without it.

To add an approved package: `npm install <name> --prefix server` (or `client`), add it to the allowlist and to the table above, run every check, and commit the manifest and the lockfile together.

## Install hygiene

- Every `.npmrc` (root, `server/`, `client/`) sets `ignore-scripts=true`, `engine-strict=true`, and `audit-level=high`. Dependency install scripts never run on a developer machine, in CI, or in the image. Those files are committed on purpose and hold no secrets.
- Install with `npm ci`, never `npm install`, unless you are changing a dependency.
- Dependabot opens one weekly pull request each for Actions, `server/`, `client/`, and the Docker base image. Those pull requests move versions; they cannot add a package, because the allowlist check would fail. They skip major versions of `@types/node`, which stays on the runtime's line (Node 24); a move to a new Node.js LTS line updates it by hand, in the same change.

## Repository supply chain

Actions in `.github/workflows` are pinned to a full commit SHA, with the version in a comment on the same line. Checkout steps set `persist-credentials: false`, and each workflow starts at `contents: read`. The Docker base image is pinned by digest. `.github/CODEOWNERS` names `@NetworkNerd1337` for `.github/`, the supply-chain files, every manifest, lockfile, and `.npmrc`, the container files, and the security and sign-in code.

## Repository settings

These are owner settings. The files in the repository do not turn them on.

- **Ruleset on `main`.** Require a pull request before merging. Require the **verify** check. Block force pushes. Require a review from code owners.
- **Actions.** Require approval before a workflow runs from an outside collaborator (Settings, Actions, General).
- **Secret scanning and push protection.** Turn both on (Settings, Code security).
- **Private vulnerability reporting.** Turn it on (Settings, Code security) so [SECURITY.md](../SECURITY.md) works.
- **Discussions.** Turn it on (Settings, General, Features) so the Questions link in the issue chooser works.

## See also

- [Security](security.md)
- [Releases](releases.md)
- [HTTP API](api.md)
