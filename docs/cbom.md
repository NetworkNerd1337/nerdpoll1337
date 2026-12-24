# CBOM

The cryptography bill of materials: every protocol, certificate, key, and algorithm your network uses, what depends on each, whether it is allowed today and once each deadline has passed, and what to change by when.

[Back to the documentation index](README.md)

A crypto scan reads what each address really offers, so this CBOM is of the network as it runs. What a source code or container scanner found inside your software can join it: [import its CBOM](#cboms-from-other-tools). The page needs a [crypto scan](crypto.md#run-a-crypto-scan) first; nothing on this page sends anything to a device.

## Contents

- [Assets](#assets)
  - [Quantum status](#quantum-status)
  - [An asset's details](#an-assets-details)
- [Policies](#policies)
  - [NIST transition](#nist-transition)
  - [CNSA 2.0](#cnsa-20)
  - [Your policy](#your-policy)
  - [How an endpoint is judged](#how-an-endpoint-is-judged)
- [The migration plan](#the-migration-plan)
  - [The steps](#the-steps)
  - [Priorities and secrecy](#priorities-and-secrecy)
  - [Move many at once](#move-many-at-once)
- [History](#history)
  - [What changed](#what-changed)
  - [Snapshots](#snapshots)
  - [Told when it gets worse](#told-when-it-gets-worse)
- [CBOMs from other tools](#cboms-from-other-tools)
  - [Import one](#import-one)
  - [What NerdPoll reads](#what-nerdpoll-reads)
  - [From a pipeline](#from-a-pipeline)
- [Download it](#download-it)
- [Check a policy from a script](#check-a-policy-from-a-script)
- [The API](#the-api)

## Assets

**CBOM** in the menu opens on **Assets**: each asset once, however many addresses use it, the broken ones first. The network picker above the tabs chooses one network or all of them, for every tab.

![The CBOM page's Assets tab: a bar of every asset by quantum status, then the list, with each asset's type, quantum status, strength in bits, and how many places use it](images/cbom.png)

- **The bar** splits the assets by [quantum status](#quantum-status). The buttons under it filter by one.
- **Search** takes an algorithm, a certificate's name, an address and port, or a device: `192.0.2.10:443` lists every asset seen there.
- **Kind** (protocols, certificates, keys, algorithms), **Family** (`ECDH`, `RSA`, `AES`, …), and **Reuse** narrow the list. The same algorithm under its TLS, SSH, and IKE names is in one family.
- **Source** says who saw an asset: a crypto scan on the network, an [imported CBOM](#cboms-from-other-tools), or both. It is there once a CBOM is imported, and an asset from one is marked **Imported** or **Network and imported**.
- **Reused** marks a server's certificate or a key found at more than one address where each should have its own. Whoever takes it from one of them can pass for the others.
- **Export CSV** saves the assets the filters match, with every place each was seen.

### Quantum status

| Status | What it means |
| --- | --- |
| **Broken now** | Too weak or broken, whatever quantum computers do: RSA under 2048 bits, MD5, SHA-1 signatures, 3DES, RC4, SSL 3.0, TLS 1.0 and 1.1. |
| **Quantum-vulnerable** | A quantum computer breaks it: RSA, Diffie-Hellman, elliptic curves, and a protocol, certificate, or key that rests on them alone. |
| **Key exchange safe** | A protocol that takes post-quantum key exchange, but proves who it is with a classical certificate or host key. |
| **Quantum-safe** | Post-quantum, or symmetric with at least 128 bits, which NIST counts as safe ([IR 8547](https://csrc.nist.gov/pubs/ir/8547/final)). |
| **Not known** | NerdPoll does not know the algorithm. |

### An asset's details

**Details** answers what a list cannot:

- **If you turn it off**, for an algorithm: how many of the places that offer it would keep working with something else they offer, and which would stop, with what each would be left without (key exchange, encryption, integrity, or a certificate). It is worked out from what each endpoint offers. A client that takes nothing else is not visible to a scan, so try it on one endpoint first.
- **What the policies say**: whether [NIST, CNSA 2.0, and your policy](#policies) take it, why, and from when not.
- **Findings** about it, each with what to do.
- **Devices that depend on it**, each a link to the device.
- **Used by** and **Uses**: walk from an algorithm to the certificate made with it, to the protocol that sends it, and back.
- **Seen at**: every address and port.

![An algorithm's details in the dark theme: HMAC-SHA-1, with If you turn it off naming the two places that would stop and what each is left without, then what NIST and CNSA 2.0 say of it](images/cbom-asset-dark.png)

The page's address holds the asset and the filters, so a link to it opens the same view.

## Policies

**Policies** checks every endpoint against NIST's transition and CNSA 2.0 as of today, the start of 2031, and the start of 2036, and against your own rules as of today. Choose a day on a card to see what fails then.

![The Policies tab: NIST transition, CNSA 2.0, and Your policy, each with a bar for today, 2031, and 2036, then what the chosen policy does not accept and why](images/cbom-policies.png)

### NIST transition

What NIST approves, and until when ([IR 8547](https://csrc.nist.gov/pubs/ir/8547/final), [SP 800-131A Rev. 2](https://csrc.nist.gov/pubs/sp/800/131/a/r2/final), and [SP 800-52 Rev. 2](https://csrc.nist.gov/pubs/sp/800/52/r2/final)):

- RSA, elliptic curves, and Diffie-Hellman are deprecated after 2030 and disallowed after 2035. Under 112 bits of strength they are disallowed already, as is RSA key transport (`TLS_RSA_WITH_…`).
- SHA-1 is disallowed for signatures now, and for everything after 2030.
- 3DES, RC4, DES, and MD5 are disallowed, and so is anything older than TLS 1.2.
- **Not approved** is what no NIST standard names, such as ChaCha20-Poly1305, or X25519 by itself. X25519 together with ML-KEM may be used.

### CNSA 2.0

NSA's algorithms for national security systems: ML-KEM-1024, ML-DSA-87, AES-256, and SHA-384 or SHA-512, as NSA's profiles for [TLS](https://datatracker.ietf.org/doc/draft-becker-cnsa2-tls-profile/), [SSH](https://datatracker.ietf.org/doc/draft-becker-cnsa2-ssh-profile/), and [IPsec](https://datatracker.ietf.org/doc/draft-guthrie-cnsa2-ipsec-profile/) name them. CNSA 1.0 (P-384, RSA and Diffie-Hellman of 3072 bits or more) counts as deprecated until NSA's date for the kind of equipment: the end of 2030 for VPNs and network equipment, which here is IKE and SSH, and of 2033 for web servers and cloud services, which here is TLS. The profiles are drafts; check the dates that apply to your system with whoever accredits it.

### Your policy

An administrator chooses **Set rules** (then **Edit rules**):

| Rule | What it does |
| --- | --- |
| **Oldest TLS version** | TLS 1.2 or 1.3. DTLS follows the same number. |
| **Smallest RSA key** | For certificates, host keys, and RSA key transport. |
| **Longest certificate, in days** | From its start to its end, for a server's own certificate and not a CA's. |
| **Key exchange must be post-quantum** | Key exchange without ML-KEM or another post-quantum algorithm is not allowed. |
| **Banned algorithms** | One a line: a name or a family, in any case, with `*` for any letters. `RSA` bans the whole family, `*-CBC` every CBC cipher, `HMAC-SHA-1` one algorithm, `TLS 1.2` a protocol version. |

Until a rule is set, the card says **No rules yet** and nothing passes.

### How an endpoint is judged

| Result | What it means |
| --- | --- |
| **Meet it** | Everything it offers is allowed. |
| **Can, once something is off** | It has something allowed for each thing it must do, and offers more that is not. **Turn off** lists it. |
| **Cannot meet it** | It has nothing allowed for its protocol version, key exchange, certificate or host key, encryption, or integrity. **Has no allowed …** says which. |

**Relies on a deprecated …** marks an endpoint that is allowed only by means of something the policy will drop. **What it does not accept** lists each algorithm, key, certificate, and protocol version with its reason, those not allowed first; its name opens the [asset](#an-assets-details).

A policy passes when every endpoint meets it. With no endpoint scanned, it does not pass: an empty inventory proves nothing.

## The migration plan

**Migration plan** turns the inventory into work: what each endpoint does next, by when, and which upgrade moves the most.

![The Migration plan tab: how many endpoints are ready, to fix now, exposed to later decryption, and on priority systems, then the steps in order with their progress and dates](images/cbom-plan.png)

- **Ready**: its key exchange and its certificate or host key are post-quantum. An endpoint whose certificate or host key the scan could not see is not counted as ready. For IKE, only the key exchange counts: a crypto scan never goes as far as the signature.
- **To fix now**: a step whose time has passed, whatever quantum computers do.
- **Exposed to later decryption**: someone who records its traffic today can read it once a quantum computer exists, while its data must still be secret (see [below](#priorities-and-secrecy)).
- **On priority systems**: endpoints with the earlier dates.

Each tile, step, and platform filters the list under it. **Steps** in a row lists what that endpoint has to do, with what was seen there. **Export CSV** saves the endpoints the filters match, with the fields OMB M-23-02 asks an inventory for that NerdPoll knows: algorithm, service, key length, vendor, model, and operating system.

### The steps

| Step | Priority systems | Every other | Source |
| --- | --- | --- | --- |
| Turn off SSL 3.0, TLS 1.0, TLS 1.1, and DTLS 1.0 | Now | Now | RFC 8996, RFC 7568 |
| Move from IKEv1 to IKEv2 | Now | Now | RFC 9395 |
| Replace RSA keys under 2048 bits | Now | Now | NIST SP 800-131A |
| Turn on TLS 1.3 | January 2, 2030 | January 2, 2030 | OMB M-26-15, EO 14306 |
| Turn on ML-KEM key exchange | December 31, 2030 | December 31, 2035 | OMB M-26-15, NIST IR 8547 |
| Replace certificates and host keys with ML-DSA | December 31, 2031 | December 31, 2035 | OMB M-26-15, NIST IR 8547 |
| Turn off key exchange without ML-KEM | December 31, 2035 | December 31, 2035 | NIST IR 8547 |

The dates bind United States federal agencies. For anyone else they are a sound schedule.

### Priorities and secrecy

An administrator opens **Priorities and secrecy**:

- **Plan for a quantum computer in** is the year you expect one that breaks RSA and elliptic curves: 2035 unless you change it.
- **Priority system**, for each network: a high value asset or a high impact system, with the earlier dates.
- **Secret for (years)**, for each network: how long its data must stay secret. When that reaches the year above and an endpoint has no post-quantum key exchange, the endpoint is **Exposed**. Data that must still be secret in 2030 makes the network a priority too, as M-26-15 says.

One device can differ from its network: open **Steps** in one of its rows, then **Priority of** the device.

The list puts exposed endpoints first, then priority systems, then what is due first.

### Move many at once

Devices with the same vendor, model, and software version change together, so **Move many at once** lists the work by those, the ones that move the most first. **ML-KEM seen on 17.9.4a** says NerdPoll saw another device of the same vendor and platform, on that version, take ML-KEM for the same protocol: an upgrade to it is likely to be enough. Endpoints at no polled device are one row, **Not a known device**.

## History

NerdPoll keeps a snapshot of a network's CBOM each time a crypto scan of it completes, so **History** shows where the network is heading. With all networks chosen, it lists each network's latest snapshot; choose one for its trend.

![The History tab for one network: three charts over eleven snapshots, post-quantum key exchange rising, endpoints that can meet NIST's transition rising, and broken assets level at 19, over the filters of what changed between the last two snapshots](images/cbom-history.png)

The charts show, at each snapshot:

- **Take post-quantum key exchange**: the share of endpoints that take ML-KEM.
- **Can meet NIST's transition today**: the share that meets it, or would once something is turned off. With [rules of your own](#your-policy), it is your policy instead, by the rules as they were at each snapshot.
- **Broken assets**: how many protocols, certificates, keys, and algorithms are [broken now](#quantum-status).

Point at a chart for a snapshot's numbers. The list of snapshots below has the same numbers as a table. The first snapshot is taken by the first crypto scan that completes after you install or upgrade to a NerdPoll with this page.

### What changed

**What changed** compares any two snapshots of a network, or one with now. It starts with what the last scan changed.

- **New**: an asset the earlier one does not have. **Gone**: one the later one does not have.
- **Changed**: an asset at other addresses than before, or a protocol that uses other algorithms, keys, or certificates. The row names what came and what left.
- Filter by kind and quantum status, search by name or address, and **Export CSV** to attach the difference to a change request.

This is a check after a change window: take a snapshot before, change the servers, scan, and compare.

### Snapshots

- **Take a snapshot** (administrators) keeps the CBOM as it is now, with a label such as `Before the TLS 1.3 change`. It stays until you delete it, up to 100 for a network.
- **Download** saves the CBOM as it was then, as CycloneDX 1.7.
- NerdPoll keeps the whole CBOM of the last 30 scans of a network, and the numbers of the last 1,000, for the trend. An older one can no longer be compared or downloaded.
- Deleting a network deletes its history.

### Told when it gets worse

The [`crypto.drift` webhook event](webhooks.md#events) tells you when a crypto scan finds weaker cryptography than the scan before it:

- an algorithm the network did not use that is broken, that a quantum computer breaks, or that the policy does not allow;
- a version the network did not have: SSL, TLS or DTLS 1.0 or 1.1, or IKEv1;
- an endpoint that cannot meet the policy, and could before or was not there.

The policy is yours once it has rules, and NIST's transition as of today until then. What was there before is not told again. For example: `RC4-128 is new on this network (broken or too weak today; NIST's transition does not allow it): at 192.0.2.250:992`.

The [metrics](monitoring.md#metrics) carry the same numbers, for a dashboard that follows the migration.

## CBOMs from other tools

A crypto scan sees what the network shows. It cannot see that an application hashes with MD5 or stores data under RSA. Scanners of source code, containers, and binaries can, and write what they find as a CycloneDX CBOM. Import it, and both are in one bill: the same algorithm is one asset, whether a server offers it or a line of code uses it.

![The Imported tab: a CBOM of payments-api, made by a source code scanner, running on core1.example.com, with 7 assets, 2 of them broken and 1 quantum-vulnerable](images/cbom-imported.png)

### Import one

On **Imported**, an administrator chooses **Import a CBOM**:

- **CycloneDX file**: a JSON file of CycloneDX 1.4 to 1.7, up to 20 MB, with at least one cryptographic asset.
- **Name**: filled in from the file, or its name. Importing under a name that is there already replaces that CBOM.
- **Runs on**: the device the software runs on, if you want it in that network. Without one, it counts under **All networks** only.

Then:

- **Assets** has its algorithms, keys, certificates, and protocols, with the same quantum status and strength as the network's. **Details** lists where the tool saw each, such as `src/Vault.java:42`.
- **Policies** holds it to the same rules. An imported CBOM that uses something the policy does not allow is listed under **Imported CBOMs**, and the policy does not pass until it is replaced by one that does not. What an application must have is not judged, only what it uses.
- **Download CBOM** › **With imported CBOMs** saves one file of both. The other downloads hold what NerdPoll saw itself.

The migration plan, the history, and the findings are of the network alone.

### What NerdPoll reads

NerdPoll keeps the cryptographic assets of the file, the software it describes, and the tool that made it. Libraries and other components are left out, but where the file says no place for an asset, the component that uses it is named as its place. Of an asset it takes the name, the CycloneDX properties, the OID, and where it was seen. A file that holds a private or secret key's value has that value dropped: a CBOM should never carry one.

An algorithm is matched by name, so `AES` with 256 bits in GCM mode in the file is the network's `AES-256-GCM`. What NerdPoll does not recognize is kept and marked **Not known**.

### From a pipeline

Make a scanner's CBOM part of each build. With an administrator's [API token](api.md#api-tokens), send the file as the body; the same `name` replaces the last build's:

```bash
curl -sf -X POST -H "Authorization: Bearer $NERDPOLL_TOKEN" -H 'Content-Type: application/json' --data-binary @payments.cdx.json 'http://127.0.0.1:8790/api/crypto/cbom/imports?name=payments-api'
```

Add `&deviceId=12` for the device it runs on; left out, a replaced CBOM stays on its device, and `deviceId=none` takes it off. Then [ask whether the policy passes](#check-a-policy-from-a-script). Behind a proxy, allow a body as large as your files: nginx takes 1 MB unless you set `client_max_body_size`.

## Download it

**Download CBOM** saves the network chosen, or all of them, as **CycloneDX 1.7** or **CycloneDX 1.6** JSON for other tools, or **With imported CBOMs**, as one 1.7 file. [CBOM](crypto.md#cbom) describes what the file holds.

## Check a policy from a script

A pipeline or a monitor can ask whether a policy passes, with a Viewer [API token](api.md#api-tokens). This fails when any endpoint does not meet your policy:

```bash
curl -sf -H "Authorization: Bearer $NERDPOLL_TOKEN" 'http://127.0.0.1:8790/api/crypto/cbom/policies/own' | jq -e '.pass'
```

This lists what cannot meet NIST's rules at the start of 2036, and what each lacks:

```bash
curl -s -H "Authorization: Bearer $NERDPOLL_TOKEN" 'http://127.0.0.1:8790/api/crypto/cbom/policies/nist?at=2036-01-01&state=fails&pageSize=200' | jq -r '.items[] | "\(.location) \(.device): \(.missing | join(", "))"'
```

An assistant such as Claude can ask the same questions over [MCP](integrations.md#ask-an-assistant-over-mcp).

## The API

Every user may read; an administrator sets the policy and the priorities, takes and deletes snapshots, and imports CBOMs. Each route is in the [route table](api.md#routes). Where a route takes `networkIds`, it is a comma-separated list of networks of devices; none, all of them. An unknown network is `404`.

| Route | What it does |
| --- | --- |
| `GET /api/crypto/cbom?networkIds=&specVersion=&imports=` | The [CBOM](crypto.md#cbom) as a CycloneDX file; with `imports=true`, the [imported CBOMs](#cboms-from-other-tools) too. |
| `GET /api/crypto/cbom/assets` | The assets, paged (`page`, `pageSize` up to 200): `{items, total, page, pageSize, counts, families, sources}`. Each item is `{ref, name, kind, type, family, quantum, strength, places, usedBy, reused, network, imports}`: `network` says whether a crypto scan saw it, and `imports` names the imported CBOMs that have it. `sources` counts the assets that are only `imported` and those from `both`. `counts` is `{kinds, quantum, reused}`, each counted with the other filters on. Filters: `networkIds`, `kind` (`protocol`, `certificate`, `key`, `algorithm`), `quantum` (`weak`, `vulnerable`, `partly`, `safe`, `unknown`), `family`, `reused` (`true` or `false`), `source` (`network`, `imported`, `both`), `q`. |
| `GET /api/crypto/cbom/assets.csv` | The same as a CSV file, by the same filters, without paging. |
| `GET /api/crypto/cbom/asset?ref=` | One asset by its `ref`: `{asset, facts, places, devices, usedBy, uses, findings, policies, without}`. `without`, for an algorithm, is `{works, breaks, broken}`; `null` for the rest. |
| `GET /api/crypto/cbom/snapshots?networkId=` | A network's [snapshots](#snapshots), the newest first; without `networkId`, the latest of each network: `{items}`, each `{id, networkId, networkName, takenAt, takenBy, label, whole, counts}`. `whole` is `false` once only its numbers are kept. |
| `POST /api/crypto/cbom/snapshots` | Take one: `{networkId, label}`. Admin. |
| `DELETE /api/crypto/cbom/snapshots/:id` | Delete one. Admin. |
| `GET /api/crypto/cbom/snapshots/:id/cbom?specVersion=` | The CBOM as it was then, as a CycloneDX file. `409` once only its numbers are kept. |
| `GET /api/crypto/cbom/compare?from=&to=` | [What changed](#what-changed) between two snapshots of a network, or from one to `now`: `{from, to, counts, items, total, page, pageSize}`. Filters: `change` (`added`, `gone`, `changed`), `kind`, `quantum`, `q`. |
| `GET /api/crypto/cbom/compare.csv` | The same as a CSV file, by the same filters, without paging. |
| `GET /api/crypto/cbom/imports` | The [imported CBOMs](#cboms-from-other-tools): `{items}`. |
| `POST /api/crypto/cbom/imports?name=&deviceId=` | Import the CycloneDX file in the body, up to 20 MB: `201`, or `200` when it replaces the one of that name. Admin. |
| `PUT /api/crypto/cbom/imports/:id` | `{name, deviceId}`; `deviceId` is `null` for no device. Admin. |
| `DELETE /api/crypto/cbom/imports/:id` | Delete one. Admin. |
| `GET /api/crypto/cbom/policies` | Each policy's counts: `{policies}`, each `{id, name, description, sources, configured, days}`, each day `{label, at, pass, counts, issues, imports}`, with how many imported CBOMs there are and how many fail. |
| `GET /api/crypto/cbom/policies/:id` | One policy (`nist`, `cnsa`, `own`) on the day `at` (today unless given): `{policy, at, pass, counts, issues, imports, items, total, page, pageSize}`. `pass` and `counts` are of every endpoint, whatever the filters; `pass` is also `false` when one of `imports` uses what the policy does not allow. Each item is `{location, network, device, service, protocol, state, missing, turnOff, notes, deprecated}`. Filters: `networkIds`, `state` (`meets`, `partly`, `fails`, `deprecated`), `q`. |
| `GET /api/crypto/policy` | Your policy's rules: `{policy, configured}`. |
| `PUT /api/crypto/policy` | Change them: any of `minTls` (`""`, `1.2`, `1.3`), `minRsaBits`, `banned`, `postQuantumKeyExchange`, `maxCertificateDays`, and `quantumYear`. A field left out keeps its value. Admin. |
| `GET /api/crypto/plan` | The plan: `{quantumYear, summary, milestones, platforms, items, total, page, pageSize}`. Filters: `networkIds`, `step` (a milestone's `id`), `platform` (a platform's `key`), `only` (`exposed`, `priority`, `now`, `done`), `q`. |
| `GET /api/crypto/plan.csv` | The plan as a CSV file, by the same filters, without paging. |
| `GET /api/crypto/plan/settings` | Each network's priority and secrecy, and the devices that differ. |
| `PUT /api/crypto/plan/networks/:id` | `{priority, secretYears}` for a network. Admin. |
| `PUT /api/crypto/plan/devices/:id` | `{priority, secretYears}` for a device; `null` is as its network. Admin. |

## See also

- [Crypto inventory](crypto.md): the scans the CBOM is made from, the findings, and what the CycloneDX file holds.
- [Using NerdPoll with other tools](integrations.md): the MCP tools for the CBOM, the policies, and the plan.
- [Monitoring](monitoring.md): certificate expiry and findings as metrics.
