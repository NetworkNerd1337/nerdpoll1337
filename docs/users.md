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
- [Sessions](#sessions)
- [Audit log](#audit-log)

## Roles

There are two roles. The app calls them **Administrator** and **Viewer**.

| | Administrator | Viewer |
| --- | --- | --- |
| Dashboard, devices, device details, the Map, the crypto inventory, changes, and exports | Yes | Yes |
| Networks, scans and their logs | Yes | View |
| Start and cancel scans | Yes | Only if **Settings & outputs** allows it |
| Credentials | Yes | Names and kinds only, never a secret |
| MIBs: browse, OID lookup | Yes | Yes |
| MIBs: import and delete | Yes | No |
| Add, change, or delete networks, credentials, devices | Yes | No |
| Allow, start, and cancel crypto scans | Yes | No |
| Settings and outputs: NerdGram connections, HTTP feeds, NetBox, webhooks | Yes | No |
| API tokens | Yes | No |
| Users and the audit log | Yes | No |
| Own profile, password, and two-factor sign-in | Yes | Yes |

The server enforces every rule in this table. The UI only hides what a role cannot use. A viewer who calls the API for an administrator's action gets `This needs an administrator.`

## The built-in administrator

`admin` is created on first start. See [First sign-in](install.md#first-sign-in).

- It cannot be deleted or disabled, cannot become a viewer, and keeps the username `admin`.
- It must use [two-factor sign-in](#two-factor-sign-in). Its first sign-in asks for a new password, then two-factor setup, and no other page opens until both are done. It cannot turn two-factor sign-in off. If another administrator chooses **Reset 2FA** for it, it sets two-factor sign-in up again at the next sign-in.
- If you lose its password and its authenticator, see [Locked out of the admin account](install.md#locked-out-of-the-admin-account).

NerdPoll also refuses any change that would leave no enabled administrator, and you cannot remove your own administrator role, disable your own account, or delete yourself.

## Managing users

Administrators open **Users**.

![The Users page: the built-in admin, another administrator, and two viewers, one of whom must change their password, with their 2FA and password states.](images/users.png)

- **Add user**: username, role, first and last name, email, phone, notes, and an **Initial password**. Leave the password empty and NerdPoll makes one, shows it once, and asks the user to change it at first sign-in. Either way, the user chooses their own password at first sign-in.
- **Edit**: change a user's details and role, or tick **Disabled (cannot sign in)**. A disabled user is signed out at once.
- **Reset password**: a new one-time password, shown once in a banner. The user must change it at next sign-in, and their sessions are signed out. Give it to them over a safe channel.
- **Reset 2FA**: turns off a user's two-factor sign-in, for a user who lost their phone. They can set it up again from their profile. The built-in admin must set it up again at its next sign-in.
- **Unlock**: for an account locked after failed sign-ins.
- **Delete**: removes the account for good.

Usernames are 3 to 64 letters, digits, dots, dashes, or underscores, and are not case-sensitive: `Jordan` and `jordan` are the same account.

## Your profile

Open **Profile** from your name at the bottom of the menu.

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

After 5 wrong passwords in a row an account is locked for 15 minutes. An administrator can **Unlock** it sooner; setting its password does too. Sign-in attempts are also rate-limited per client address (20 a minute) and per username (10 a minute). A failed sign-in never says whether the username exists, the password was wrong, or the account is locked or disabled.

## Two-factor sign-in

Two-factor sign-in is required for the built-in `admin` and optional for every other account. It uses any authenticator app that supports TOTP (RFC 6238) six-digit codes, such as 1Password, Bitwarden, Google Authenticator, Microsoft Authenticator, or Aegis. The app lists the account as NerdPoll1337.

To turn it on:

1. On **Profile**, choose **Set up two-factor sign-in** and confirm your password.
2. Scan the QR code with the app, or open **Can't scan? Enter the key by hand** and type the key.
3. Enter the six-digit code from the app and choose **Turn on**. Your other sessions are signed out.
4. Save the 10 recovery codes that NerdPoll shows once. Each works one time in place of a code. A recovery code has 16 characters, such as `abcd-efgh-ijkl-mnop`; the dashes and letter case do not matter.

At sign-in NerdPoll then asks for a code after the password. A code cannot be used twice. You have 5 minutes and 5 tries to enter it; after that, start again with your username and password. If the code is refused, check that the phone's clock is set automatically.

When three or fewer recovery codes are left, your profile warns you. Turn two-factor sign-in off and on again to get a new set. The built-in admin cannot turn it off: another administrator chooses **Reset 2FA** for it, and it sets it up again with a new set.

To turn it off (any account but the built-in admin), choose **Turn off** on **Profile**, then enter your password and a code from the app (or a recovery code). If you lose both the app and the recovery codes, an administrator can **Reset 2FA** for you. For the built-in admin, see [Locked out of the admin account](install.md#locked-out-of-the-admin-account).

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

**Audit log** (administrators) records, with the user, the time, and the client address:

- sign-ins, failed sign-ins (and why: unknown user, bad password, locked, disabled), failed codes, recovery codes used, sign-outs, and **Sign out other sessions** (`profile.sessions_revoked`);
- profile changes, password changes, and two-factor sign-in turned on or off;
- users created, changed, deleted, unlocked, and passwords and two-factor sign-in reset;
- credentials created, changed, deleted, and tested;
- networks, devices (and SSH host keys cleared), MIBs, settings, NerdGram connections, HTTP feeds, NetBox connections, and webhook endpoints changed; crypto scans allowed and stopped on a network (`network.crypto_authorize`, `network.crypto_revoke`); networks imported from a CSV file or NetBox (`network.import`, with what it created and updated); NerdGram and NetBox syncs started by hand (syncs after a scan are in the scan's log, not here); and feed and webhook tests and **Send now**;
- configuration backups downloaded unmasked (`config.download`, with the device and the backup, never its text);
- scans and crypto scans started and cancelled (`crypto.scan_start`, `crypto.scan_cancel`), and every [export](features.md#exports) (`device.export`, `interface.export`, `endpoint.export`, `device.table_export`, `network.export`, `scan.export`, `change.export`, `credential.export`, `user.export`, `audit.export`, and `crypto.export` for the CBOM and the crypto CSVs), with how many rows it held;
- API tokens created (and wrong codes when creating one) and deleted, and every call a token makes that changes something (`token.use`, with the method, path, and status). What a token does is recorded under `<administrator> via token <prefix>`;
- built-in admin resets at startup, encryption key rotations (`key.rotate`, with the number of secrets re-encrypted), and backups (`backup.create`, with the file name). The user is blank for these: the commands run outside the web app.

It never records a password, code, token, or community string.

![The audit log: time, user, action, target, detail, and client address.](images/audit.png)

## See also

- [Features](features.md#users)
- [Security](security.md)
- [Install](install.md#first-sign-in)
