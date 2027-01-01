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
Dockerfile                the container image
compose.yaml              runs the published image
compose.build.yaml        merged over it, builds and runs this tree
CHANGELOG.md              release notes. Pending work goes under ## Unreleased
SECURITY.md               vulnerability reporting policy
.github/workflows/ci.yml  runs on pull requests and pushes to main
```

The server keeps discovery and output apart:

- **Collectors** in `server/src/discovery/` write devices, interfaces, and neighbors to the inventory (`server/src/devices/`).
- **Consumers** in `server/src/consumers/` read the inventory and send it on. NerdGram is the first consumer.

A new consumer needs no change to the collectors.

### The model list

`server/src/mibs/models.ts` holds the models NerdPoll knows by sysObjectID. A script writes it from the vendors' product MIBs, which are not in the repository:

1. Get the MIBs, for example as a clone of [netdisco-mibs](https://github.com/netdisco/netdisco-mibs), in a folder outside the repository.
2. Run `node scripts/build-model-names.mjs <folder>`. It takes more than one folder, and uses the newest copy of each MIB.
3. Read the difference. The script puts back the hyphens a MIB cannot hold, and stops if a name has a letter or digit the MIB does not have.

Refresh it now and then, such as before a release. Never commit a vendor's MIB file.

### The polling agent

`server/src/agent/` holds the [polling agent](agent.md) and its installer:

- **`main.ts`** is the agent's process. Its file holds this module and what it imports, so keep its imports few.
- **`package.ts`** makes the file, a Docker archive, without Docker.
- **`iosxe.ts`** reads a Catalyst's answers and writes its commands. **`installer.ts`** runs them, through the seam in **`session.ts`**.

From source, NerdPoll lacks the x86-64 runtime the file needs. To make a real file, [add it once](agent.md#the-agents-file) in `agent-runtime/`, which git ignores. The tests use a stand-in.

### The guides

The **Docs** button opens the files in `docs/`, `README.md`, `CHANGELOG.md`, and `SECURITY.md`. Vite builds them into the client, so there is no API route for them:

- **`client/src/lib/docs.ts`** finds and loads the guides and their screenshots, and says where a link in one leads.
- **`client/src/lib/docsLinks.ts`** names the guide each page's button opens.
- **`client/src/lib/markdown.ts`** reads the Markdown the guides use, and **`client/src/components/DocMarkdown.tsx`** draws it as React elements, never as HTML.

`client/test/docs.test.ts` reads every guide. It fails on Markdown the docs tab does not draw, and on a link, a picture, or a page's section that does not exist.

### HTTPS

`server/src/https/` turns [HTTPS](https.md) on and holds the trust store:

- **`material.ts`** reads the uploaded files and builds the chain. **`pkcs12.ts`**, **`pbe.ts`**, and **`rc2.ts`** open PFX files and encrypted keys, the old kinds too.
- **`generate.ts`** makes the self-signed certificate.
- **`handshake.ts`** makes a real connection to itself with the certificate. Only that decides whether NerdPoll takes it.
- **`door.ts`** is the one listener. It looks at the first byte of each connection, and gives it to the HTTP or the TLS side.
- **`trust.ts`** adds the trusted CAs for every outbound connection.

The tests make their keys at run time. No private key is in the repository.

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

Open http://localhost:5174. `npm run dev` starts:

- the API on `127.0.0.1:8790`, which restarts on save
- Vite on `localhost:5174`, with hot reload, which forwards `/api` to the server

Data goes to `./data`, which git ignores. The first start prints where to find the admin password. See [Install](install.md#first-sign-in).

To run the production build instead:

```bash
npm run build
```

```bash
npm start
```

`npm stop` in another terminal stops it. The command is `server/src/cli/stop.ts`: it reads the process ID the server keeps in its database, and ends that process only when it is NerdPoll.

## Checks

| Command | What it checks |
| --- | --- |
| `node scripts/check-supply-chain.mjs` | The workflows, manifests, and lockfiles. See [Repository scripts](#repository-scripts). |
| `node scripts/check-repo.mjs` | Relative Markdown links and anchors resolve.<br>`CHANGELOG.md` has `## Unreleased`, and no bullet outside a section.<br>The root, `server`, and `client` versions agree.<br>The Compose files name the right images.<br>No script with `pipefail` pipes into `grep -q`. |
| `node scripts/check-routes.mjs` | The route gate. See [Repository scripts](#repository-scripts). |
| `node scripts/check-acceptance.mjs` | The acceptance gate. See [Repository scripts](#repository-scripts). |
| `npm run typecheck --prefix server` (and `client`) | TypeScript, strict. |
| `npm run lint --prefix server` (and `client`) | oxlint. |
| `npm test --prefix server` (and `client`) | Vitest. See [Server and client tests](#server-and-client-tests). |
| `npm run build --prefix server` (and `client`) | The production build. |
| `npm test --prefix e2e` | The browser gate: every acceptance row in Chromium. See [Browser tests](#browser-tests). |
| `npm run test:quick --prefix e2e` | The quick set of those rows. |
| `node scripts/browser-scope.mjs origin/main` | Says which browser tests your change needs. See [Which browser tests run](#which-browser-tests-run). |
| `scripts/docker-smoke.sh <image>` | Runs a built image read-only as uid 1001.<br>It checks sign-in, the forced password change, an encrypted credential, a loopback SNMP scan, and a restart.<br>It also checks the guides behind the **Docs** button, HTTPS with a certificate made by `openssl`, and an unwritable data directory. |
| `scripts/agent-smoke.sh <image>` | Makes the [polling agent's](agent.md) file in a built image, loads it into Docker, and joins a master with it. Checks that it runs as uid 1001 and opens no port. |

### Repository scripts

The four repository scripts use Node built-ins only and need no install.

`check-supply-chain.mjs` checks that:

- workflow `uses:` lines are SHA-pinned
- no `package.json` has an install hook
- every `package.json` and every direct dependency is on the allowlist
- each lockfile matches its manifest
- every package in a lockfile resolves from the npm registry with a sha512 hash and an allowed license

`check-routes.mjs` checks that:

- every route the server registers is in the route table in [HTTP API](api.md#routes), and every row there is a route
- every route is called by a server test that does more than expect a refusal
- every API call in `client/src` names a registered route

`check-acceptance.mjs` checks that:

- every row of the [acceptance checklist](acceptance.md) has a browser test in `e2e/tests/` whose title starts with its ID
- every browser test has a row
- every row is in a table with the columns **ID**, **Check**, and **Server test**
- no test is skipped, focused, or marked fixme
- CI runs every group of the full set

### Server and client tests

Discovery tests use synthetic devices. One suite runs net-snmp's own agent on `127.0.0.1`. `server/test/routes.test.ts` calls every route in the API table as an anonymous caller, a viewer, and an operator, and checks that the server enforces its **Who**.

Tests never touch a real network or cloud account. They use the documentation ranges (`192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24`, `2001:db8::/32`), `example.com` names, and placeholder credentials.

### Browser tests

Build the client and the server first. Install the suite with `npm ci --prefix e2e`, and Chromium once with `npx playwright install chromium` in `e2e/`.

- The suite runs against a lab it starts on ports 8797 and 8798.
- The key rotation, backup, and upgrade rows also start a NerdPoll of their own (`e2e/tests/ownServer.ts`) from `server/dist` on port 8799.
- The cluster rows start several of them, as a cluster, on ports 8799 to 8804. A synthetic switch on 8805 takes the polling agent.
- `npm run typecheck --prefix e2e` and `npm run lint --prefix e2e` check the suite itself.
- `npm test --prefix e2e -- tests/30-devices.spec.ts` runs one file, after the first sign-in. Some files need rows of earlier files, and pass only in the full set.

### Which browser tests run

The full set takes about 26 minutes of tests. CI runs it as [four groups at once](#the-groups-of-the-full-set), and only where it is worth it. `scripts/browser-scope.mjs` decides from the files a pull request changes. The file that needs the most wins.

| What changes | Browser tests |
| --- | --- |
| Only `docs/`, the Markdown files at the root, `LICENSE`, or `.github/` | None |
| Ordinary code: anything else in `client/src/` and `server/src/`, server and client tests, scripts, and container files | Quick |
| Sign-in and security: `security`, `auth`, `users`, `tokens`, `credentials`, `https`, `cluster`, and `agent` in `server/src/` | Full |
| The database: `server/src/db/` | Full |
| Packages: a `package.json`, lockfile, or `.npmrc` | Full |
| Code shared by many pages: a client file that 5 or more pages use, what is around every page, the styles, and the files directly in `client/src/` and `server/src/` | Full |
| The browser tests, their lab, or how they run (`ci.yml`, `browser-tests.yml`, and the script) | Full |
| A path no rule knows | Full |
| A release: its pull request, which changes `package.json`, and its tag | Full |
| A push to `main` | None: its pull request ran them |

- **More than the files ask for.** Put the label `full browser tests` on the pull request. The full set starts at once, and every later push runs it too. The run the label starts is a check of its own, which **verify** does not wait for: wait for it before you merge.
- **The quick set** is the tests tagged `@quick`, which pass without the others. They cover:
  - signing in and out, users, and viewers;
  - credentials, networks, scans, devices, changes, MIBs, and subnets;
  - the crypto inventory, the CBOM, and NerdGram connections;
  - every page, opened once without an error.
- **What it can miss.** A change to one page can break a row only the full set has. The release finds it, before anything is published.
- **The guides.** The app shows them, but a change to them runs no browser test: `client/test/docs.test.ts` and `check-repo.mjs` check their Markdown, links, and pictures.

### The groups of the full set

Within a lab, the tests run one after another, because a file can use what an earlier one made. So CI splits the files into four groups, and runs each on a runner of its own with its own lab.

- `e2e/groups.json` names the first file of each group. A group goes on to the start of the next one, in the order the files run, so a new file is always in exactly one.
- Every group starts with the first sign-in (`first-run.spec.ts`).
- `E2E_GROUP=2 npm test --prefix e2e` runs one group. Without it, the whole set runs, one file after another.
- A file must pass with only the files before it in its group.
- To even the groups out again, or add one, change `e2e/groups.json` and the list in `.github/workflows/browser-tests.yml`. `check-acceptance.mjs` fails when the two differ.

## Functional gates

What is built is shown to work before anything is added.

- **Checks green first.** No feature work starts while a check fails, or while a row of the [acceptance checklist](acceptance.md) is known to fail.
- **Routes.** A new route goes into the route table in [HTTP API](api.md#routes) with who may call it, and gets a server test of what it does. `check-routes.mjs` and `routes.test.ts` fail the build otherwise.
- **Bug fixes.** Each fix comes with a test that fails without it: a server or client test, or a browser test when only a browser can show the bug.
- **Pages.** Every row of the [acceptance checklist](acceptance.md) is a browser test. A change to a page runs that page's rows and [the set the change needs](#which-browser-tests-run), and lists the page's row IDs in the pull request. No test is skipped or loosened to get green.
- **New features.** A new feature adds its rows, each with a browser test named by its ID.
- **Browser.** `check-acceptance.mjs` fails if a row has no browser test or a test has no row.
- **Docs are claims.** When the docs and the app disagree, the change fixes whichever is wrong.
- **Cloud collectors.** They use the providers' SDKs, through read-only seams. See [Cloud collectors](#cloud-collectors).

### Cloud collectors

The cloud collectors use the providers' SDKs (approved in issue #9). Each reads through its own seam, so tests use a fake account and never a real one:

| Provider | Seam |
| --- | --- |
| Network controllers | `ControllerGet` and `ControllerSignIn` in `server/src/controllers/http.ts` |
| AWS | `AwsApiFactory` in `server/src/cloud/aws/api.ts` |
| Azure | `AzureApiFactory` in `server/src/cloud/azure/api.ts` |
| GCP | `GcpApiFactory` in `server/src/cloud/gcp/api.ts` |

A seam exposes only read calls, and its adapter keeps no key material:

- The AWS adapter copies only the fields it maps.
- The Azure and GCP adapters remove every key, secret, and password property as items arrive (`scrubKeys` in `server/src/cloud/build.ts`).

The GCP adapter takes a `fetchImplementation`, so its tests answer the token endpoint and the Compute Engine API from canned responses. Test keys are made at run time, never committed.

## The acceptance lab

`npm run lab --prefix server` runs the real app on `127.0.0.1:8795`, and a fake NerdGram on `8796`. Build the client first (`npm run build --prefix client`).

The lab sends nothing on the network. Behind the seams it has synthetic devices (SNMP, SSH, TCP probe, and gNMI), a fake AWS account, a fake Azure tenant, and a fake GCP service account. A fake AI provider (`server/test/fakeAi.ts`) answers as Ollama, Anthropic, OpenAI, and xAI on the fake NerdGram's port.

Silent addresses wait out the SNMP timeout, as on a real network. A scan of a `/24` takes about 15 seconds: long enough to watch it and cancel it.

The sign-in, community, targets, and NerdGram tokens are in [The lab](acceptance.md#the-lab). The browser suite starts its own lab.

## Continuous integration

`.github/workflows/ci.yml` runs on every pull request and every push to `main`. A push to `main` runs no browser tests.

- **repo checks** runs the four repository scripts.
- **server / client (node 24)** run `npm ci`, `npm audit signatures`, `npm audit --omit=dev --audit-level=high`, typecheck, lint, test, and build.
- **docker image** builds the image and runs `scripts/docker-smoke.sh` and `scripts/agent-smoke.sh`.
- **browser scope** runs `scripts/browser-scope.mjs`. See [Which browser tests run](#which-browser-tests-run).
- **browser acceptance** calls `.github/workflows/browser-tests.yml`, unless the scope is none. It installs the server, client, and `e2e/` from their lockfiles, and builds the client and the server. It installs Chromium, checks the suite's types and lint, and runs the quick or the full set against the lab.
- **verify** passes only when every job it `needs` succeeded. Only **browser acceptance** may be skipped, and only when the scope is none. The branch ruleset requires this one check by name, so a new job goes into its `needs` list and the required check never changes.

Every job in both workflows has a time limit, `timeout-minutes`, of about twice its slowest normal run or more. A job that hangs then fails, instead of running for GitHub's default of 6 hours. A new job needs a limit too, and a job that has become slower needs a higher one.

`ci.yml` can also be called by another workflow. `.github/workflows/release.yml` calls it on a release tag. It then builds, smoke-tests, signs, and publishes the image and the GitHub Release. See [What the release workflow does](releases.md#what-the-release-workflow-does).

The release workflow also runs on some pull requests, without publishing: those that change the workflow, the `Dockerfile`, `.dockerignore`, `scripts/release-notes.mjs`, or the smoke tests.

## Technology stack

The stack below is approved. To add, remove, or swap a dependency, language, runtime, framework, database, or external service, get written approval in an issue first. That includes dev dependencies, `@types` packages, and a package that only replaces one already approved.

| Package | Where | Why |
| --- | --- | --- |
| Node.js 24 LTS, 24.11.0 or later | runtime | The only supported runtime (issue #4). Its OpenSSL 3.5 gives outbound HTTPS a hybrid post-quantum key exchange. See [Security](security.md#post-quantum-readiness). `engines` and `engine-strict` enforce it at install, and the server at start. |
| express | server | HTTP server and routing. The same as NerdGram. |
| zod | server | Validates every request body and query. |
| net-snmp | server | SNMP v2c and v3 client. Pure JavaScript. |
| ssh2 | server | SSH to read neighbors from the CLI, and to poll devices that answer only SSH. Uses its JavaScript crypto (install scripts are off). |
| @aws-sdk/client-ec2, @aws-sdk/client-elastic-load-balancing-v2, @aws-sdk/client-network-firewall, @aws-sdk/client-direct-connect, @aws-sdk/client-sts | server | Read-only calls to AWS for the AWS collector, signed with SigV4. Approved in issue #9. |
| @azure/identity, @azure/arm-resourcegraph | server | Sign-in with a service principal's client secret, and read-only Azure Resource Graph queries, for the Azure collector. Approved in issue #9. |
| @google-cloud/compute | server | Read-only Compute Engine list calls and Cloud Router status for the GCP collector, signed in with a service account key. It brings google-auth-library and google-gax. Approved in issue #9. |
| @grpc/grpc-js, protobufjs | server | gNMI: the gRPC client, in pure JavaScript, and the codec for the gNMI messages. Approved in issue #146. See [gNMI packages](#gnmi-packages). |
| node:sqlite | server | The database. Built into Node, so it is not a package. |
| react, react-dom, react-router-dom | client | The UI. |
| qrcode-generator | client | The QR code for authenticator-app setup. No dependencies. |
| three | client | The 3-D view of a cluster: light, shadows, and reflections, through WebGL. No dependencies. Loaded only when that view opens, as a file of its own. Its types are our own (`client/src/lib/three.d.ts`). Approved in issue #321. |
| typescript, vite, @vitejs/plugin-react, tsx | dev | Build and dev server. |
| vitest, supertest, oxlint, @types/* | dev | Tests, API tests, lint, type declarations. |
| @playwright/test | e2e (dev) | The browser gate: every acceptance row in Chromium. Pinned exactly. Approved in issue #2 for `e2e/` only. Its browser is downloaded by `npx playwright install`, not by an install script. |

### gNMI packages

- The messages come from OpenConfig's `gnmi.proto`, vendored in `server/proto`.
- The client is built with only the `Capabilities` and `Get` calls.
- @google-cloud/compute also installs both packages.
- protobufjs has a postinstall script that only checks its command-line tool. It is skipped (`ignore-scripts`).

### Not approved without an issue

- Cloud SDKs other than those above.
- ORMs and query builders, and other databases or caches.
- CSS frameworks, component libraries, and state-management libraries.
- Date libraries and HTTP client libraries (Node has `fetch`).
- Native add-ons and process managers.

### The allowlist

`scripts/allowed-dependencies.json` is the allowlist:

- `packages` maps each manifest path to its approved `dependencies` and `devDependencies`. Every `package.json` in the repository must be listed.
- `licenses` lists the licenses any installed package may use. `devOnlyLicenses` lists licenses allowed only for packages that never reach the runtime (MPL-2.0, for Vite's `lightningcss`).
- `licenseOverrides` gives the license for a package whose lockfile entry has none because its `package.json` uses the old `licenses` array. Check the package before you add one.
- `installScripts` acknowledges a package that declares an install script, with the reason it works without it.

To add an approved package:

1. Run `npm install <name> --prefix server` (or `client`).
2. Add it to the allowlist and to the table above.
3. Run every check.
4. Commit the manifest and the lockfile together.

## Install hygiene

- Every `.npmrc` (root, `server/`, `client/`, `e2e/`) sets `ignore-scripts=true`, `engine-strict=true`, and `audit-level=high`. Dependency install scripts never run on a developer machine, in CI, or in the image. Those files are committed on purpose and hold no secrets.
- Install with `npm ci`, never `npm install`, unless you are changing a dependency.
- Dependabot opens one weekly pull request each for Actions, `server/`, `client/`, and the Docker base image. Those pull requests move versions. They cannot add a package, because the allowlist check would fail.
- Dependabot skips major versions of `@types/node`, which stays on the runtime's line (Node 24). A move to a new Node.js LTS line updates it by hand, in the same change.

## Repository supply chain

- Actions in `.github/workflows` are pinned to a full commit SHA, with the version in a comment on the same line.
- Checkout steps set `persist-credentials: false`, and each workflow starts at `contents: read`.
- The Docker base image is pinned by digest.
- `.github/CODEOWNERS` names `@NetworkNerd1337` for `.github/`, the supply-chain files, and the manifests, lockfiles, and `.npmrc` files of the root, `server/`, and `client/`. It also covers the container files and the security and sign-in code.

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
