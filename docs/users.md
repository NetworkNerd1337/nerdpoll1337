# Users, roles, and sign-in

Everyone signs in on the landing page. There is no self-registration: administrators create accounts.

## Roles

| | Administrator | Viewer |
| --- | --- | --- |
| Dashboard, devices, device details, CSV export | Yes | Yes |
| Networks, scans and their logs | Yes | View |
| Start and cancel scans | Yes | Only if **Settings** allows it |
| Credentials | Yes | Names and types only, never a secret |
| MIBs: browse, OID lookup | Yes | Yes |
| MIBs: import and delete | Yes | No |
| Add, change, or delete networks, credentials, devices | Yes | No |
| Settings and NerdGram connections | Yes | No |
| Users and the audit log | Yes | No |
| Own profile, password, and two-factor sign-in | Yes | Yes |

The server enforces every rule in this table. The UI only hides what a role cannot use.

## The built-in administrator

`admin` is created on first start (see [Install](install.md#first-sign-in)). It cannot be deleted or disabled, cannot become a viewer, and keeps the user name `admin`. If you lose its password and its authenticator, see [Locked out of the admin account](install.md#locked-out-of-the-admin-account).

NerdPoll also refuses any change that would leave no active administrator.

## Managing users

Administrators open **Users** to:

- **Add user**: user name, role, name, email, phone, notes, and an **Initial password**. Leave the password empty and NerdPoll makes one, shows it once, and asks the user to change it at first sign-in.
- Edit a user's details and role, or disable the account. A disabled user is signed out and cannot sign in.
- **Reset password**: a new temporary password, shown once. The user must change it at next sign-in, and their sessions are signed out.
- **Reset 2FA**: turns off a user's two-factor sign-in, for a user who lost their phone.
- Unlock an account that was locked after failed sign-ins.
- **Delete** a user. You cannot delete yourself.

## Your profile

Open **Profile** from your name at the bottom of the menu.

- **Details**: first and last name, user name, email, phone number, and notes.
- **Password**: enter the current one and the new one. Other sessions are signed out.
- **Two-factor sign-in**: see below.
- **Sessions**: where you are signed in. **Sign out other sessions** ends all but this one.

## Passwords

A password must be 12 to 256 characters, must not contain the user name, and must use at least 5 different characters. Long passphrases are welcome.

After 5 wrong passwords in a row an account is locked for 15 minutes. Sign-in attempts are also rate-limited per address and per user name. The error never says whether the user name exists.

## Two-factor sign-in

Two-factor sign-in uses any authenticator app that supports TOTP (RFC 6238), such as 1Password, Bitwarden, Google Authenticator, Microsoft Authenticator, or Aegis.

1. On **Profile**, start the setup. Scan the QR code, or open **Can't scan? Enter the key by hand** and type the key.
2. Enter the six-digit code from the app and choose **Turn on**.
3. Save the 10 recovery codes that NerdPoll shows once. Each works one time in place of a code.

At sign-in NerdPoll then asks for a code after the password. A code cannot be used twice. To turn two-factor sign-in off, confirm your password on **Profile**. If you lose both the app and the recovery codes, an administrator can **Reset 2FA** for you.

## Sessions

A session ends after 30 minutes without activity or 12 hours in total (both can be changed, see [Install](install.md#settings)), when you sign out, or when your password changes. The session cookie is `HttpOnly` and `SameSite=Strict`.

## Audit log

**Audit log** (administrators) records sign-ins and failed sign-ins, password and two-factor changes, user changes, credential, network, device, MIB, settings, and NerdGram changes, scans started and cancelled, credential tests, CSV exports, and admin resets, with the user, the time, and the client address. It never records a password, code, token, or community string.
