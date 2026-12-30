# Users, roles, and sign-in

Who can do what in NerdPoll, how accounts are managed, and how sign-in is protected.

[Back to the documentation index](README.md)

Everyone signs in on the landing page. There is no self-registration: administrators create accounts.

## Contents

- [Roles](#roles)
- [The built-in administrator](#the-built-in-administrator)
- [Managing users](#managing-users)
- [Your profile](#your-profile)
- [Passwords](#passwords)
- [Two-factor sign-in](#two-factor-sign-in)
- [Single sign-on](#single-sign-on)
- [Sessions](#sessions)
- [Audit log](#audit-log)
- [See also](#see-also)

## Roles

There are three roles:

- **Viewer** sees data and changes no configuration.
- **Operator** can do what a viewer can, and also import, replace, and delete MIB files. Give it to someone who looks after the vendor MIBs and needs nothing else.
- **Administrator** can do everything.

| | Administrator | Operator | Viewer |
| --- | --- | --- | --- |
| Dashboard, devices, device details, the Map, the crypto inventory, changes, and exports | Yes | Yes | Yes |
| Networks, scans and their logs | Yes | View | View |
| Start and cancel scans | Yes | Only if **Settings & outputs** allows it | Only if **Settings & outputs** allows it |
| Credentials | Yes | Names and kinds only, never a secret | Names and kinds only, never a secret |
| MIBs: browse, OID lookup | Yes | Yes | Yes |
| MIBs: import, replace, delete, and rename a vendor | Yes | Yes | No |
| Add, change, or delete networks, credentials, devices | Yes | No | No |
| Allow, start, and cancel crypto scans | Yes | No | No |
| CBOM: assets, policies, plan, history, and downloads | Yes | Yes | Yes |
| CBOM: set rules and priorities, take or delete snapshots, import CBOMs | Yes | No | No |
| Configuration backups | Yes, and can download one with its secrets | With secrets masked | With secrets masked |
| Cluster page | Yes | View | View |
| Settings and outputs: NerdGram connections, HTTP feeds, NetBox, webhooks | Yes | No | No |
| API tokens | Yes | No | No |
| Users and the audit log | Yes | No | No |
| Own profile, password, and two-factor sign-in | Yes | Yes | Yes |

The server enforces every rule in this table. The UI only hides what a role cannot use. Someone who calls the API for an administrator's action gets `This needs an administrator.` A viewer who calls it to change MIB files gets `This needs an operator or an administrator.`

## The built-in administrator

`admin` is created on first start. See [First sign-in](install.md#first-sign-in).

- It cannot be deleted or disabled, cannot become an operator or a viewer, and keeps the username `admin`.
- It must use [two-factor sign-in](#two-factor-sign-in), and cannot turn it off. If another administrator chooses **Reset 2FA** for it, it sets two-factor sign-in up again at the next sign-in.
- Its first sign-in asks for a new password, then two-factor setup. No other page opens until both are done.
- If you lose its password and its authenticator, see [Locked out of the admin account](install.md#locked-out-of-the-admin-account).

NerdPoll also refuses any change that would leave no enabled administrator. You cannot remove your own administrator role, disable your own account, or delete yourself.

## Managing users

Administrators open **Users**.

![The Users page: the built-in admin, another administrator, and two viewers, one of whom must change their password, with their 2FA and password states.](images/users.png)

- **Add user**: username, role, first and last name, email, phone, notes, and an **Initial password**. Leave the password empty and NerdPoll makes one and shows it once. Either way, the user chooses their own password at first sign-in.
- **Edit**: change a user's details and role, or tick **Disabled (cannot sign in)**. A disabled user is signed out at once.
- **Reset password**: a new one-time password, shown once in a banner. The user must change it at next sign-in, and their sessions are signed out. Give it to them over a safe channel.
- **Reset 2FA**: turns off a user's two-factor sign-in, for a user who lost their phone. They can set it up again from their profile. The built-in admin must set it up again at its next sign-in.
- **Unlock**: for an account locked after failed sign-ins.
- **Delete**: removes the account for good.

Usernames are 3 to 64 letters, digits, dots, dashes, or underscores, and are not case-sensitive: `Jordan` and `jordan` are the same account.

## Your profile

Your name at the bottom of the menu opens **Profile**.

- **Details**: first name, last name, username, email address, phone number, and notes. **Save details**.
- **Password**: enter the current one and the new one twice, then **Change password**. Your other sessions are signed out.
- **Two-factor sign-in**: see below.
- **Sessions**: see below.

## Passwords

A password must:

- be 12 to 256 characters;
- not contain the username (case ignored);
- use at least 5 different characters;
- differ from the current one, when you change your own.

Long passphrases are welcome. The same rules apply to `NERDPOLL_ADMIN_PASSWORD`.

Sign-in attempts are limited in three ways:

- **Lockout:** after 5 wrong passwords in a row an account is locked for 15 minutes. An administrator can **Unlock** it sooner; setting its password does too.
- **Per client address:** 20 sign-in attempts a minute.
- **Per username:** 10 sign-in attempts a minute.

A failed sign-in never says whether the username exists, the password was wrong, or the account is locked or disabled.

## Two-factor sign-in

Two-factor sign-in is required for the built-in `admin` and optional for every other account. It uses any authenticator app that supports TOTP (RFC 6238) six-digit codes, such as 1Password, Bitwarden, Google Authenticator, Microsoft Authenticator, or Aegis. The app lists the account as NerdPoll1337.

### Turn it on

1. On **Profile**, choose **Set up two-factor sign-in** and confirm your password.
2. Scan the QR code with the app, or open **Can't scan? Enter the key by hand** and type the key.
3. Enter the six-digit code from the app and choose **Turn on**. Your other sessions are signed out.
4. Save the 10 recovery codes that NerdPoll shows once. Each works one time in place of a code. A recovery code has 16 characters, such as `abcd-efgh-ijkl-mnop`; the dashes and letter case do not matter.

### Sign in with a code

NerdPoll asks for a code after the password. A code cannot be used twice. You have 5 minutes and 5 tries to enter it; after that, start again with your username and password. If the code is refused, check that the phone's clock is set automatically.

### Get new recovery codes

When three or fewer recovery codes are left, your profile warns you. Turn two-factor sign-in off and on again to get a new set.

The built-in admin cannot turn it off. Another administrator chooses **Reset 2FA** for it, and it sets two-factor sign-in up again with a new set.

### Turn it off

Any account but the built-in admin can turn it off. Choose **Turn off** on **Profile**, then enter your password and a code from the app (or a recovery code).

If you lose both the app and the recovery codes, an administrator can **Reset 2FA** for you. For the built-in admin, see [Locked out of the admin account](install.md#locked-out-of-the-admin-account).

## Single sign-on

People can sign in with your identity provider over OpenID Connect. NerdPoll works with Microsoft Entra ID, Okta, Keycloak, Authentik, Google, or any provider that offers the authorization code flow.

The provider checks their password and second factor. Their groups there decide whether they are an administrator, an operator, or a viewer in NerdPoll. The built-in admin always keeps its own password and two-factor sign-in, so a provider outage never locks you out.

### Set it up

1. At the provider, register a web application (a confidential client) for NerdPoll.
   - **Redirect URI:** NerdPoll's address followed by `/api/auth/oidc/callback`, such as `https://nerdpoll.example.com/api/auth/oidc/callback`. **Users** › **Single sign-on** shows the one to use. It changes when you turn [HTTPS](https.md) on or off.
   - **Client ID and client secret:** note both.
   - **Groups:** have the provider send a groups claim in the ID token. See [Provider settings](#provider-settings).
2. On **Users**, choose **Set up single sign-on**, then fill in the [fields](#single-sign-on-fields).
3. **Save single sign-on**, then **Test**. NerdPoll reads the provider's discovery document and key set and says what it found.
4. Open the sign-in page in a private window and choose **Sign in with …**.

#### Single sign-on fields

| Field | What to enter |
| --- | --- |
| **Button name** | Shown as **Sign in with …** on the sign-in page. |
| **Client ID** | From the provider. |
| **Client secret** | From the provider. NerdPoll encrypts it and never shows it again. Leave it empty for a public client, which signs in with PKCE alone. |
| **Issuer** | The address before `/.well-known/openid-configuration`. |
| **Administrator groups**, **Operator groups**, and **Viewer groups** | One group a line, exactly as the provider names them, with case. A user in several gets the highest role. |
| **Everyone else** | Whether users in none of those groups cannot sign in (the default) or sign in as viewers. |

These are under **Claims, scopes, and address**:

| Field | Default | What it does |
| --- | --- | --- |
| **User name claim** | `preferred_username`, then the email, then the subject | The claim that names the user. |
| **Groups claim** | `groups` | The claim that lists the groups. A dotted path such as `realm_access.roles` reads a nested claim. |
| **Scopes** | `openid profile email` | The scopes to ask for. `openid` is required. |
| **Redirect URI** | Worked out from the request | For when a proxy changes the address NerdPoll sees. |

The issuer and every provider endpoint must be `https://` unless **Allow plain HTTP for single sign-on** is on. Use that only to try a provider on a network you control.

#### Provider settings

| Provider | Issuer | Groups |
| --- | --- | --- |
| Microsoft Entra ID | `https://login.microsoftonline.com/<tenant ID>/v2.0` | Under **Token configuration**, add a groups claim. Entra sends each group's object ID, so list the IDs. Or use app roles and set **Groups claim** to `roles`. |
| Okta | `https://<your org>.okta.com` (the org authorization server) or `https://<your org>.okta.com/oauth2/default` | Add a groups claim to the ID token with a filter on the groups that use NerdPoll. With a custom authorization server, also add `groups` to **Scopes**. |
| Keycloak | `https://<host>/realms/<realm>` | Add a **Group Membership** mapper to the client, named `groups`, with **Add to ID token** on. With **Full group path** on, groups read `/nerdpoll/admins`. Or use realm roles with **Groups claim** `realm_access.roles`. |
| Google | `https://accounts.google.com` | Google sends no groups, so only **Everyone else** › **Signs in as a viewer** lets anyone in. Set the OAuth consent screen's user type to **Internal**, or every Google account could sign in. |

### How it works

**Signing in**

- Each sign-in is the authorization code flow with PKCE (S256), a random state and nonce, and a cookie that ties it to the browser that started it.
- A sign-in left at the provider for over 10 minutes, or brought back to another browser, is refused.
- NerdPoll checks the ID token's signature against the provider's published keys (RS256, PS256, ES256, or EdDSA). It never accepts an unsigned token or a shared secret. It also checks the issuer, audience, expiry, and nonce.
- NerdPoll reads groups from the ID token, or from the userinfo endpoint when the token has none.
- A refused sign-in comes back to the sign-in page with the reason in plain words. The audit log has it as `auth.oidc_failed` with what was wrong, never a token or a code.

**Accounts and roles**

- A user is linked to the provider by the token's subject, never by name.
- The first sign-in creates the NerdPoll account, with the name, email, and role the provider gives.
- Each later sign-in updates the role from their groups, and the name and email if the provider sends them. A role you set on **Users** lasts only until their next sign-in.
- A NerdPoll user who already has the name and is not linked is never taken over. The sign-in is refused, and an administrator renames or removes that account first.

**Ending access**

- **Disabled** on **Users** still refuses a single sign-on user, whatever the provider says.
- Taking someone out of the provider's groups stops their next sign-in, not a session they already have. Disable them in NerdPoll to end it at once.

**Passwords and API tokens**

- A single sign-on user has no NerdPoll password and no NerdPoll two-factor sign-in. **Profile** says so, and **Reset password** is not offered.
- A single sign-on administrator cannot make an [API token](api.md#api-tokens), because that needs NerdPoll's own two-factor sign-in. Use a local administrator account for scripts.
- With **Only the built-in admin signs in with a password**, every other account signs in through the provider. Local users' passwords are refused with a message that says so.

## Sessions

A session ends:

- after 30 minutes without activity;
- after 12 hours in total;
- when you sign out, change your password (your other sessions), or have it reset;
- when you turn two-factor sign-in on (your other sessions), or an administrator resets it;
- when an administrator disables your account.

The two times can be changed with `NERDPOLL_SESSION_IDLE_MINUTES` and `NERDPOLL_SESSION_MAX_HOURS`. See [Configuration](configuration.md#environment-variables).

**Sessions** on your profile lists every browser where you are signed in, with its address, when it signed in, when it was last active, and when it expires. **Sign out other sessions** ends all but this one.

The session cookie is `HttpOnly` and `SameSite=Strict`, and `Secure` over HTTPS. See [Security](security.md#accounts).

## Audit log

**Audit log** (administrators) records each event with the user, the time, and the client address. It never records a password, code, token, or community string.

### People and sign-in

| Recorded | Action |
| --- | --- |
| Sign-ins. One through the provider says `single sign-on (<button name>)`. | `auth.login` |
| Failed sign-ins, and why: unknown user, bad password, locked, disabled, or a password that single sign-on does not allow | `auth.login_failed` |
| Refused single sign-ons, with the reason | `auth.oidc_failed` |
| Wrong two-factor codes, and recovery codes used | `auth.mfa_failed`, `auth.recovery_code_used` |
| Sign-outs, and **Sign out other sessions** | `auth.logout`, `profile.sessions_revoked` |
| Your own profile and password changes | `profile.update`, `profile.password_changed` |
| Two-factor sign-in turned on or off | `profile.mfa_enabled`, `profile.mfa_disabled` |
| Users created, changed, deleted, and unlocked | `user.create`, `user.update`, `user.delete`, `user.unlock` |
| Passwords and two-factor sign-in reset | `user.password_reset`, `user.mfa_reset` |
| Roles that a single sign-on changed from the groups | `user.role_from_sso` |

### Configuration

| Recorded | Action |
| --- | --- |
| Credentials created, changed, deleted, and tested | `credential.create`, `credential.update`, `credential.delete`, `credential.test` |
| Networks created, changed, and deleted | `network.create`, `network.update`, `network.delete` |
| Networks imported from a CSV file or NetBox, with what it created and updated | `network.import` |
| Devices changed and deleted, and SSH host keys cleared | `device.update`, `device.delete`, `device.clear_host_key` |
| MIBs imported, replaced, and deleted, and vendors named by a MIB renamed | `mib.import`, `mib.delete`, `mib.vendor` |
| Settings changed | `settings.update` |
| [HTTPS](https.md) turned on and off | `https.on`, `https.off` |
| NerdPoll's certificate generated, renewed, uploaded in place of another, and deleted. A renewal NerdPoll did by itself has no user. | `https.generate`, `https.renew`, `https.replace`, `https.certificate_delete` |
| A signing request created, and deleted with its key | `https.request`, `https.request_delete` |
| **Renew automatically** turned on or off | `https.auto_renew` |
| CA certificates trusted, and no longer trusted | `https.trust`, `https.distrust` |
| Single sign-on settings changed, with whether the client secret changed, never the secret | `settings.oidc` |

### Outputs

| Recorded | Action |
| --- | --- |
| NerdGram connections created, changed, and deleted | `nerdgram.create`, `nerdgram.update`, `nerdgram.delete` |
| HTTP feeds created, changed, and deleted | `feed.create`, `feed.update`, `feed.delete` |
| NetBox connections created, changed, and deleted | `netbox.create`, `netbox.update`, `netbox.delete` |
| Webhook endpoints created, changed, and deleted | `webhook.create`, `webhook.update`, `webhook.delete` |
| Syncs started by hand. Syncs after a scan are in the scan's log, not here. | `nerdgram.sync`, `netbox.sync` |
| Cabling and IP plan checks started by hand | `nerdgram.cabling`, `nerdgram.ipplans` |
| Feed and webhook tests, and **Send now** | `feed.test`, `webhook.test`, `feed.send` |

### Scans, crypto, and exports

| Recorded | Action |
| --- | --- |
| Scans started and cancelled | `scan.start`, `scan.cancel` |
| Crypto scans allowed and stopped on a network | `network.crypto_authorize`, `network.crypto_revoke` |
| Crypto scans started and cancelled | `crypto.scan_start`, `crypto.scan_cancel` |
| Your crypto policy, and the migration plan's priorities | `crypto.policy`, `crypto.plan` |
| Snapshots of the CBOM taken and deleted | `crypto.snapshot`, `crypto.snapshot_delete` |
| CBOMs from other tools imported, changed, and deleted | `crypto.import`, `crypto.import_update`, `crypto.import_delete` |
| [AI identification](ai.md) set up, turned on or off, and tested, never the key | `ai.settings`, `ai.test` |
| Runs that asked a model about hosts, and ones stopped | `ai.identify`, `ai.cancel` |
| Suggestions accepted, rejected, and forgotten | `ai.accept`, `ai.reject`, `ai.forget` |
| Unknown hosts named by hand or from an IP plan, one entry each, and those names forgotten | `host.name`, `host.forget` |
| Configuration backups downloaded unmasked, with the device and the backup, never its text | `config.download` |

Every [export](features.md#exports) is recorded with how many rows it held:

- **Devices and scans:** `device.export`, `interface.export`, `endpoint.export`, `device.table_export`, `network.export`, `scan.export`, and `change.export`.
- **Administration:** `credential.export`, `user.export`, and `audit.export`.
- **Crypto:** `crypto.export`, for the CBOM and the crypto CSVs.

### API tokens and assistants

| Recorded | Action |
| --- | --- |
| API tokens created and deleted | `token.create`, `token.delete` |
| Wrong codes when creating a token | `token.create_failed` |
| Every call a token makes that changes something, with the method, path, and status | `token.use` |
| [MCP](mcp.md) sessions opened and ended | `mcp.session` |
| Every MCP tool called that changes something, and whether it was done, failed, or was refused | `mcp.call` |

What a token does is recorded under `<administrator> via token <prefix>`.

### Cluster

| Recorded | Action |
| --- | --- |
| A cluster made, renamed, joined, or left | `cluster.create`, `cluster.update`, `cluster.join`, `cluster.leave` |
| Join tokens made, withdrawn, or asked for with a wrong code, never the token | `cluster.token_create`, `cluster.token_delete`, `cluster.token_failed` |
| Nodes that joined, left, or took another's place | `cluster.node_joined`, `cluster.node_left`, `cluster.node_replaced` |
| Nodes renamed, removed, or given another address | `cluster.node_rename`, `cluster.node_remove`, `cluster.node_address` |
| Nodes that were refused | `cluster.join_failed` |
| Takeovers and switches of the HA master, with why | `cluster.takeover` |
| Whether the HA master takes over by itself | `cluster.auto_takeover` |
| The [polling agent](agent.md)'s file downloaded | `agent.download` |
| A switch checked for an agent, or a wrong code | `agent.check`, `agent.code_failed` |
| An agent's installation, update, or removal started | `agent.install_start`, `agent.update_start`, `agent.remove_start` |
| How that work ended | `agent.install`, `agent.update`, `agent.remove`, or `agent.failed` with the reason |
| An agent dropped from the list | `agent.forget` |

What people do on the HA master is here too, with `on <node>`.

### Commands and startup

The user is blank for these, because they run outside the web app.

| Recorded | Action |
| --- | --- |
| Built-in admin resets at startup | `admin.reset_at_startup` |
| Encryption key rotations, with the number of secrets re-encrypted | `key.rotate` |
| Backups, with the file name | `backup.create` |

![The audit log: time, user, action, target, detail, and client address.](images/audit.png)

## See also

- [Features](features.md#users)
- [Security](security.md)
- [Install](install.md#first-sign-in)
