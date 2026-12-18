# Acceptance checklist

Every feature NerdPoll has today, how to check it in the web app, and which automated test covers it. This is the gate before new features: see [Functional gates](developing.md#functional-gates).

[Back to the documentation index](README.md)

## Contents

- [How to use this list](#how-to-use-this-list)
- [The lab](#the-lab)
- [Sign-in and first run](#sign-in-and-first-run)
- [Dashboard and devices](#dashboard-and-devices)
- [Networks and scans](#networks-and-scans)
- [Credentials](#credentials)
- [MIBs and vendors](#mibs-and-vendors)
- [Settings and NerdGram](#settings-and-nerdgram)
- [Users, audit log, and profile](#users-audit-log-and-profile)
- [Viewers](#viewers)
- [Every page](#every-page)
- [See also](#see-also)

## How to use this list

Each row has an ID, what must be true in the web app, and the automated check that covers the server side. A row marked **browser** has no automated check of what the page shows yet; only a person, or a future browser test, can check it.

- A pull request that changes a page walks every row for that page in the lab, and lists the IDs it walked under **Testing notes**.
- A pull request that adds a feature adds its rows here, with the test that covers each.
- A row that fails is a bug. Fix it, or open an issue, before new feature work.

Test names are written `file › test`. The files are in `server/test/`. `smoke` is `scripts/docker-smoke.sh`.

## The lab

The lab is the real NerdPoll with synthetic devices behind the SNMP seam. It sends nothing on the network, and its data is removed when it stops.

```bash
npm run build --prefix client
```

```bash
npm run lab --prefix server
```

Open `http://127.0.0.1:8795`. Set `LAB_PORT` for another port, and `LAB_DATA` to a folder to keep the data between runs.

| What | Value |
| --- | --- |
| Built-in admin | `admin`, first password `Placeholder-Lab-Pass-1` |
| SNMPv2c community | `placeholder-lab` (any SNMPv3 user and passphrases also answer) |
| HQ targets | `192.0.2.0/24`: core1, dist1, dist2, access1, access2, fw1. core1 also reports a neighbor at `203.0.113.1`, outside the scope. |
| Branch targets | `198.51.100.0/28` and `198.51.100.20`: br-rtr1, br-sw1, br-ap1. br-ap1 stops answering 5 seconds after its first poll. |

## Sign-in and first run

| ID | Check | Automated by |
| --- | --- | --- |
| S1 | The landing page shows the sign-in form. A wrong password, or an unknown user, says `Sign-in failed. Check the username and password, or ask an administrator.` and nothing more. | auth › gives one message for unknown users and wrong passwords |
| S2 | The first sign-in as admin goes to **Change password**. No other page opens until the password is changed. | auth › forces the first password change; smoke |
| S3 | After the change, the dashboard says **Hello, admin** (or your first name once set). | browser |
| S4 | With two-factor sign-in on, the second step asks for a code; a recovery code works once. | auth › sets up TOTP, requires it at sign-in |
| S5 | **Sign out** returns to the landing page, and the back button does not show a signed-in page. | routes › refuses every route that needs a sign-in |
| S6 | Light, Dark, and Auto change the theme, on the landing page and in the app, and the choice is kept after a reload. | browser |

## Dashboard and devices

| ID | Check | Automated by |
| --- | --- | --- |
| D1 | With nothing scanned, the dashboard says what to do first and links to **Networks**. | browser |
| D2 | After scans, the six tiles show devices, answering, unreachable, new in 24 hours, networks, and scans running, on one row at 1280 pixels. | browser |
| D3 | The device table searches, filters by status, vendor, and network, sorts by each column, and pages. | discovery › discover devices, crawl neighbors in scope, and list them with pagination |
| D4 | **Export CSV** downloads the filtered list. | discovery › discover devices, crawl neighbors in scope, and list them with pagination |
| D5 | A device's page shows its details, interfaces with status pills, addresses, and neighbors; a neighbor NerdPoll knows links to its page. | discovery › discover devices, crawl neighbors in scope, and list them with pagination |
| D6 | **Edit** on a device saves role and site; a later scan keeps them. | routes › PATCH and DELETE /api/devices/:id |
| D7 | **Delete** on a device asks first, then returns to **Devices** without an error. A device that still answers comes back on the next scan. | routes › PATCH and DELETE /api/devices/:id |
| D8 | **Forget host key** clears a pinned SSH key. | discovery › adds SSH neighbors in fallback mode and refuses a changed host key |

## Networks and scans

| ID | Check | Automated by |
| --- | --- | --- |
| N1 | **Add network** and **Edit** save a network with targets, exclusions, credentials, SSH mode, crawl, and a schedule. Bad targets are listed under the field before saving. | discovery › validates networks; routes › PUT and DELETE /api/networks/:id; targets › * |
| N2 | The form keeps what you typed while scans finish in the background, and Tab stays inside the form. | browser |
| N3 | **Scan now** starts a scan and opens its page. On a network that is already scanning, it opens the running scan instead of starting another. | discovery › discover devices; routes › POST /api/scans/:id/cancel |
| N4 | **Delete** on a network asks first; its devices stay in the inventory without a network. Deleting a network while it scans stops the scan. | routes › PUT and DELETE /api/networks/:id; routes › DELETE /api/networks/:id during a scan |
| C1 | **Scans** lists runs newest first, filters by network, and pages with a choice of page size. | routes › POST /api/scans/:id/cancel |
| C2 | A running scan's page updates its counters and log every 2 seconds. | browser |
| C3 | **Cancel scan** asks first, then the run ends as `cancelled`; a queued scan is cancelled before it starts. | routes › POST /api/scans/:id/cancel |
| C4 | **Scan again** starts a new run of the same network and opens its page. | browser |
| C5 | With HQ crawl on and an empty scope, the log names `isp-edge.example.net (203.0.113.1)` as outside the crawl scope. | routes › logs the neighbors the crawl does not follow |
| C6 | Scanning the branch twice marks br-ap1 `unreachable`, and the dashboard counts it. | discovery › marks devices unreachable when they stop answering |
| C7 | No scan log, page, or API answer shows a community, passphrase, or password. | discovery › discover devices; config › stores secrets encrypted and never returns them |

## Credentials

| ID | Check | Automated by |
| --- | --- | --- |
| K1 | **Add SNMP v2c**, **Add SNMP v3**, and **Add SSH** each open their own form; each field has a label, and saving lists the credential with what is stored. | config › stores secrets encrypted and never returns them |
| K2 | Editing shows `Stored. Leave empty to keep it.` in each stored secret field; leaving it empty keeps the secret. On an SSH credential, **Remove the stored value** clears the password or the key passphrase. | config › stores secrets encrypted and never returns them; routes › GET /api/credentials/:id |
| K3 | **Test**, then **Run test** against `192.0.2.1` with the lab community answers with the device's name; with a wrong community it says no answer. | config › refuses to delete a credential a network uses, and tests one against a host |
| K4 | **Delete** on a credential a network uses says which network; once unused, it deletes. | config › refuses to delete a credential a network uses |

## MIBs and vendors

| ID | Check | Automated by |
| --- | --- | --- |
| M1 | **Translate** turns `1.3.6.1.2.1.31.1.1.1.1` into `IF-MIB::ifName`, and `ifName`, `sysName.0`, and `IF-MIB::ifName` into OIDs. An unknown name answers `No loaded MIB defines …`. | config › translates standard OIDs; routes › GET /api/mibs/:id/source and name lookups |
| M2 | **Import MIB files** imports one or several files; a file that imports a module not loaded is refused with that module's name. | config › imports a custom MIB, names products, and refuses bad or dependent files |
| M3 | **Source** opens the imported file's text, for viewers too. | routes › GET /api/mibs/:id/source |
| M4 | **Delete** refuses a MIB another MIB imports, and deletes it once nothing does. | config › imports a custom MIB |
| M5 | The vendor table filters by name or number. | config › translates standard OIDs out of the box |

## Settings and NerdGram

| ID | Check | Automated by |
| --- | --- | --- |
| G1 | **Add NerdGram** saves a connection; the token is never shown again, and the folder field refuses characters other than letters, numbers, spaces, and `_ . / -`. | config › tests the token, syncs discovered networks, and never returns the token |
| G2 | **Test** reports the token's name and scope; a read-only token is reported as unusable. | config › tests the token; config › reports a read-only token as not usable |
| G3 | **Sync now** lists each network's result and path. | config › tests the token, syncs discovered networks |
| G4 | **Delete** on a connection asks first and says diagrams in NerdGram stay. | routes › DELETE /api/nerdgram/:id |
| G5 | **Scanning** saves scans at the same time, history per network, and the viewer-scan switch, and says `Saved settings.` | config › validates settings and records changes |

## Users, audit log, and profile

| ID | Check | Automated by |
| --- | --- | --- |
| U1 | **Add user** creates a viewer or an administrator, and the list shows every account. A generated password is shown once in a warning banner. | auth › lets admins create, edit, reset, and delete users; routes › GET /api/users |
| U2 | Editing your own name in **Users** updates the name in the sidebar at once. | browser |
| U3 | **Reset password**, **Unlock**, **Reset 2FA**, and **Delete** work, each asking first except **Unlock**; the built-in admin cannot be deleted or demoted, and you cannot delete yourself. | auth › lets admins create, edit, reset, and delete users; routes › POST /api/users/:id/mfa/reset |
| L1 | **Audit log** lists sign-ins and every change, newest first, and searches. | config › validates settings and records changes |
| P1 | **Profile** saves your details and says `Saved details.` | auth › keeps non-admins out of user administration but lets them edit their own profile |
| P2 | Changing your password signs out your other sessions, and the sessions list updates. | auth › forces the first password change; routes › POST /api/profile/sessions/revoke-others |
| P3 | Turning on two-factor shows a QR code and the secret, then recovery codes once; the count of codes left shows after a reload. | auth › sets up TOTP |
| P4 | **Sign out other sessions** asks first and leaves this session signed in. | routes › POST /api/profile/sessions/revoke-others |

## Viewers

| ID | Check | Automated by |
| --- | --- | --- |
| R1 | A viewer sees no **Users**, **Audit log**, or **Settings & NerdGram** in the sidebar, and opening those addresses goes to the dashboard. | browser |
| R2 | A viewer sees no add, edit, or delete buttons on any page; credentials show name, kind, and description only. | config › shows non-admins names only and refuses changes |
| R3 | The server refuses every administrator route to a viewer, and scan routes unless **Let viewers start and cancel scans** is on. | routes › refuses admin routes, and scan routes unless allowed, to a viewer |
| R4 | With viewer scans off, **Scans** tells a viewer that an administrator starts scans. | browser |

## Every page

| ID | Check | Automated by |
| --- | --- | --- |
| E1 | Every page shows `Loading …` while it loads, and an empty state when there is nothing. | browser |
| E2 | An error shows in a red banner near the top of the page, scrolled into view; a success shows in a green banner. | browser |
| E3 | Every button that sends a request is disabled until it returns, so a double click does one thing. | browser |
| E4 | Every dialog puts focus in its first field, keeps Tab inside it, and closes on Escape, the backdrop, or ✕. | browser |
| E5 | Every destructive action asks first, and the button says **Delete**. | browser |
| E6 | The browser console shows no script errors on any page. The only network errors it logs are requests the server refused on purpose: `/api/auth/me` before sign-in, a wrong password, or a form the page answers with a message. | browser |
| E7 | Every API call the web app makes is to a route the server has. | `node scripts/check-routes.mjs` |

## See also

- [Developing](developing.md)
- [Features](features.md)
- [HTTP API](api.md)
