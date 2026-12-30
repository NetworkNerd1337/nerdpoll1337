# HTTPS

Encrypt the web interface, the API, and MCP, with a certificate NerdPoll makes for you or one you upload.

[Back to the documentation index](README.md)

## Contents

- [How it works](#how-it-works)
- [Generate or upload](#generate-or-upload)
- [Generate a certificate](#generate-a-certificate)
  - [Open NerdPoll without the warning](#open-nerdpoll-without-the-warning)
- [Get a certificate from a CA](#get-a-certificate-from-a-ca)
  - [Create a signing request](#create-a-signing-request)
  - [Upload the signed certificate](#upload-the-signed-certificate)
- [What you need to upload](#what-you-need-to-upload)
- [Make a certificate](#make-a-certificate)
  - [On macOS](#on-macos)
  - [On Windows](#on-windows)
  - [On Linux](#on-linux)
  - [With a public or company CA](#with-a-public-or-company-ca)
- [Upload the certificate](#upload-the-certificate)
- [Trust the CA on your computers](#trust-the-ca-on-your-computers)
- [Open NerdPoll to other machines](#open-nerdpoll-to-other-machines)
- [Change what connects to NerdPoll](#change-what-connects-to-nerdpoll)
- [Before the certificate expires](#before-the-certificate-expires)
  - [Renew a generated certificate](#renew-a-generated-certificate)
  - [Replace an uploaded certificate](#replace-an-uploaded-certificate)
  - [Renew from a script](#renew-from-a-script)
- [Turn off HTTPS](#turn-off-https)
  - [If you cannot get in over HTTPS](#if-you-cannot-get-in-over-https)
- [The CA certificates NerdPoll trusts](#the-ca-certificates-nerdpoll-trusts)
- [Files NerdPoll takes](#files-nerdpoll-takes)
  - [Keys and signatures](#keys-and-signatures)
  - [File formats](#file-formats)
- [Behind a reverse proxy](#behind-a-reverse-proxy)
- [In a cluster](#in-a-cluster)
- [When something is wrong](#when-something-is-wrong)
- [See also](#see-also)

## How it works

NerdPoll starts on plain HTTP. HTTPS is your choice, and it takes one button.

| | Without a certificate | With a certificate |
| --- | --- | --- |
| Address | `http://<host>:8790` | `https://<host>:8790` |
| Web interface, API, and MCP | Plain HTTP | HTTPS only |
| A request over plain HTTP | Answered | Pages move to `https://`. The API and MCP answer `403` with the code `https_required`. |

- **One port.** The port does not change. NerdPoll never answers the application over HTTP and HTTPS at the same time.
- **At once.** HTTPS starts with the next connection, [without a restart](install.md#restart-nerdpoll). Scans go on.
- **TLS 1.2 and 1.3 only.** TLS 1.3 connections use a post-quantum key exchange when the browser offers one.
- **The private key** is stored encrypted, like every other secret. NerdPoll never shows it again.

![The HTTPS card: HTTPS is on, the certificate in use with its names, key, fingerprint, and expiry, and its chain of trust.](images/https-card.png)

## Generate or upload

| | **Generate my own certificate** | **Upload a certificate** |
| --- | --- | --- |
| Best for | A quick start, and people who accept the browser's warning once | Many computers, and companies with a CA |
| What you need | Nothing | The certificate, its key, and the CA certificate. With a [signing request](#get-a-certificate-from-a-ca), no key |
| Who signs it | NerdPoll, with the certificate's own key | Your CA, your company's, or a public one |
| Browsers | Warn the first time | Open NerdPoll without a warning, once the computer trusts the CA |
| The connection | Encrypted | Encrypted |
| Renewal | One button, or by itself | You upload the next one |

Either one can take the place of the other at any time.

## Generate a certificate

1. Open **Settings & outputs** › **HTTPS** and choose **Generate my own certificate**.
2. Check the names. NerdPoll fills in the address in your browser, this computer's name and addresses, `localhost`, and `127.0.0.1`. Add every other name people type to open it.
3. Choose the key. **RSA 4096** works everywhere. RSA 8192 can take a minute to make.
4. Tick **Renew automatically** if NerdPoll should [make the next one by itself](#renew-a-generated-certificate).
5. Choose **Generate and turn on HTTPS**. NerdPoll makes the certificate and tests a connection with it. If that fails, nothing changes.
6. Choose **Open NerdPoll over HTTPS**, accept the browser's warning, and sign in again.

![The dialog that generates a certificate: the names NerdPoll filled in, the key, automatic renewal, and what to expect.](images/https-generate.png)

- **In a container,** NerdPoll does not know the name and addresses of the computer it runs on. Add them to the list.
- **The certificate** is good for 824 days, a little over two years. Apple's software takes no more than 825 in all.
- **The private key** is made in NerdPoll and stored encrypted. Nobody can download it.
- **It is no CA.** Whoever trusts it trusts this one NerdPoll, and nothing else.

Everyone is signed out, as with an uploaded certificate. See [what happens then](#upload-the-certificate).

### Open NerdPoll without the warning

Browsers warn about a generated certificate, because no CA vouches for it. Choose **Advanced** and go on to the page. Most browsers remember that for a while.

To be sure that it is NerdPoll you see, compare the SHA-256 fingerprint in the browser with the one on the card.

**Firefox**, and browsers on phones and tablets: accept the warning.

To end the warning in other browsers on a computer, choose **Download certificate** on the card and trust the file. The commands are for a certificate with the name `nerdpoll.example.com`:

**macOS**, for Safari and Chrome:

```bash
sudo security add-trusted-cert -d -r trustRoot \
  -k /Library/Keychains/System.keychain ~/Downloads/nerdpoll.example.com.crt
```

**Windows**, in PowerShell as administrator, for Chrome and Edge:

```powershell
Import-Certificate -FilePath "$HOME\Downloads\nerdpoll.example.com.crt" -CertStoreLocation Cert:\LocalMachine\Root
```

**Ubuntu and Debian**, for `curl` and other programs:

```bash
sudo cp ~/Downloads/nerdpoll.example.com.crt /usr/local/share/ca-certificates/
sudo update-ca-certificates
```

**Chrome on Linux** keeps a list of its own: open `chrome://certificate-manager` and import the file as a trusted certificate.

A script can be given the file as well: `curl --cacert nerdpoll.example.com.crt https://…`. After a renewal, computers and scripts need the new file.

**How to trust it** on the card shows the same commands.

The other settings of what connects to NerdPoll change as with any certificate. See [Change what connects to NerdPoll](#change-what-connects-to-nerdpoll).

## Get a certificate from a CA

A public CA, or your company's, signs a certificate for a **certificate signing request (CSR)**. NerdPoll makes the request and its private key. You send the request to the CA, and upload the certificate that comes back. The key never leaves NerdPoll.

Making a request changes nothing else: HTTPS stays on or off, and the certificate in use stays in use.

### Create a signing request

1. Open **Settings & outputs** › **HTTPS** and choose **Create a signing request**.
2. Check the names. NerdPoll fills in those of the certificate in use, or the ones it knows. List every name and address people type to open it.
3. Choose the key. **RSA 4096** works everywhere.
4. Fill in the organization details if your CA wants them. All are optional. The country is its code of two letters, such as `US`.
5. Choose **Create signing request**.
6. Choose **Copy** or **Download**, and give the request to your CA. It holds no secret.

![The card with a signing request that waits for its certificate: the names it asks for, its key, the request itself, and the buttons to upload, copy, download, and discard.](images/https-request.png)

- **A public CA does not sign private addresses or internal names**, such as `192.168.1.10`, `localhost`, or `nerdpoll.local`. NerdPoll names the ones in your list, and **Leave them out** removes them. Your company's CA can sign them.
- **Take your time.** The request waits through restarts, and it is in every [backup](data-and-backups.md).
- **One request at a time.** While one waits, the card shows it in place of **Create a signing request**. To make another, choose **Discard** first. That deletes the request and its key, so a certificate made from it can no longer be used.

### Upload the signed certificate

1. On the card, choose **Upload the signed certificate**.
2. Choose the certificate your CA sent. Add the CA certificates, those in between included, if they are not in the same file. A public CA's own certificate is not needed.
3. Read the result, and choose **Turn on HTTPS** or **Replace certificate**.

NerdPoll checks that the certificate belongs to the key of the request:

- **It does not belong to it:** NerdPoll refuses it and says so. The request keeps waiting for the right one.
- **Your CA left out names you asked for:** NerdPoll says which, and you can use the certificate all the same. Browsers warn at those names.
- **It fits:** the certificate is used at once, and the request is gone. See [what happens then](#upload-the-certificate).

You can still upload or generate another certificate while a request waits. The request stays.

## What you need to upload

| File | What it is |
| --- | --- |
| **Identity certificate** | Says which names and addresses NerdPoll has. |
| **Private key** | Proves that the certificate is NerdPoll's. It is made together with the certificate. |
| **CA certificate** | Belongs to the certificate authority (CA) that signed the identity certificate. Computers that trust the CA trust NerdPoll. |

A Windows `.pfx` file holds the first two in one file.

For a certificate made from a [signing request](#get-a-certificate-from-a-ca), NerdPoll has the private key already.

You can make all of them yourself in a few minutes. NerdPoll never needs the key of your CA, so keep that key off this server.

## Make a certificate

Choose **How to make a certificate** on the **HTTPS** card. The guide shows the commands for macOS, Windows, and Linux, with your names filled in and a **Copy** button on each step.

![The guide: how the CA, the certificate, NerdPoll, and your computers fit together, and the first steps with their commands.](images/https-guide.png)

The commands below are the same, for `nerdpoll.example.com` and `192.0.2.10`. Put your own names in their place:

- List every name and address people type to open NerdPoll. The certificate is good for those only.
- The keys are RSA with 4096 bits. The guide also offers RSA with 2048 or 8192 bits, and EC keys.
- The certificate is valid for 820 days. Apple's software takes no more than 825.

Run them on the computer NerdPoll runs on, or on your own.

### On macOS

Open **Terminal**.

1. **Make a folder.** Everything goes in one place, which only you can read.

   ```bash
   mkdir -p ~/nerdpoll-https
   chmod 700 ~/nerdpoll-https
   cd ~/nerdpoll-https
   ```

2. **Make your own CA.** A CA is what computers trust. It signs NerdPoll's certificate, and it can sign the next one too.

   ```bash
   cat > ca.cnf <<'EOF'
   [req]
   distinguished_name = dn
   x509_extensions = ca
   prompt = no
   [dn]
   CN = NerdPoll CA
   [ca]
   basicConstraints = critical,CA:TRUE
   keyUsage = critical,keyCertSign,cRLSign
   subjectKeyIdentifier = hash
   EOF
   openssl genrsa -out ca.key 4096
   openssl req -x509 -new -key ca.key -sha256 -days 3650 -config ca.cnf -out ca.crt
   ```

3. **Make NerdPoll's certificate.** It is for the names and addresses, and signed by your CA.

   ```bash
   cat > nerdpoll.cnf <<'EOF'
   [req]
   distinguished_name = dn
   prompt = no
   [dn]
   CN = nerdpoll.example.com
   [server]
   basicConstraints = CA:FALSE
   keyUsage = critical,digitalSignature,keyEncipherment
   extendedKeyUsage = serverAuth
   subjectAltName = DNS:nerdpoll.example.com,IP:192.0.2.10,DNS:localhost,IP:127.0.0.1
   EOF
   openssl genrsa -out nerdpoll.key 4096
   openssl req -new -key nerdpoll.key -config nerdpoll.cnf -out nerdpoll.csr
   openssl x509 -req -in nerdpoll.csr -CA ca.crt -CAkey ca.key -CAcreateserial \
     -sha256 -days 820 -extfile nerdpoll.cnf -extensions server -out nerdpoll.crt
   ```

4. **Find the files.** Finder opens on the folder. Drag the files from there into NerdPoll.

   ```bash
   open ~/nerdpoll-https
   ```

Upload `nerdpoll.crt` as the **Identity certificate**, `nerdpoll.key` as the **Private key**, and `ca.crt` as the **CA certificate**.

### On Windows

Windows makes the certificates with PowerShell. Nothing needs to be installed.

1. **Make a folder.** Open Windows PowerShell from the Start menu. It does not need to run as administrator.

   ```powershell
   New-Item -ItemType Directory -Force "$HOME\nerdpoll-https" | Out-Null
   Set-Location "$HOME\nerdpoll-https"
   ```

2. **Make your own CA.** A CA is what computers trust. It signs NerdPoll's certificate, and it can sign the next one too. Windows keeps its key in your personal certificate store.

   ```powershell
   $ca = New-SelfSignedCertificate -Type Custom -Subject "CN=NerdPoll CA" `
     -KeyAlgorithm RSA -KeyLength 4096 -HashAlgorithm SHA256 `
     -KeyExportPolicy Exportable -KeyUsage CertSign,CRLSign,DigitalSignature `
     -TextExtension @("2.5.29.19={critical}{text}ca=TRUE") `
     -NotAfter (Get-Date).AddYears(10) -CertStoreLocation Cert:\CurrentUser\My
   ```

3. **Make NerdPoll's certificate.** It is for the names and addresses, and signed by your CA. Use the same window: it still knows the CA.

   ```powershell
   $cert = New-SelfSignedCertificate -Type Custom -Subject "CN=nerdpoll.example.com" -Signer $ca `
     -KeyAlgorithm RSA -KeyLength 4096 -HashAlgorithm SHA256 `
     -KeyExportPolicy Exportable -KeyUsage DigitalSignature,KeyEncipherment `
     -TextExtension @("2.5.29.17={text}DNS=nerdpoll.example.com&IPAddress=192.0.2.10&DNS=localhost&IPAddress=127.0.0.1", `
       "2.5.29.37={text}1.3.6.1.5.5.7.3.1") `
     -NotAfter (Get-Date).AddDays(820) -CertStoreLocation Cert:\CurrentUser\My
   ```

4. **Export both to files.** Windows asks for a password for the PFX file, which holds the key. Choose one, and enter it in NerdPoll later.

   ```powershell
   $password = Read-Host "Choose a password for the PFX file" -AsSecureString
   Export-PfxCertificate -Cert $cert -FilePath nerdpoll.pfx -Password $password | Out-Null
   Export-Certificate -Cert $ca -FilePath ca.cer | Out-Null
   ```

5. **Find the files.** File Explorer opens on the folder. Drag the files from there into NerdPoll.

   ```powershell
   explorer .
   ```

Upload `nerdpoll.pfx` as the **Identity certificate**, enter its password, and upload `ca.cer` as the **CA certificate**. The **Private key** box stays empty.

### On Linux

The commands need `openssl`. On Ubuntu and Debian, `sudo apt install openssl` installs it.

1. **Make a folder.** Everything goes in one place, which only you can read.

   ```bash
   mkdir -p ~/nerdpoll-https
   chmod 700 ~/nerdpoll-https
   cd ~/nerdpoll-https
   ```

2. **Make your own CA.** A CA is what computers trust. It signs NerdPoll's certificate, and it can sign the next one too.

   ```bash
   cat > ca.cnf <<'EOF'
   [req]
   distinguished_name = dn
   x509_extensions = ca
   prompt = no
   [dn]
   CN = NerdPoll CA
   [ca]
   basicConstraints = critical,CA:TRUE
   keyUsage = critical,keyCertSign,cRLSign
   subjectKeyIdentifier = hash
   EOF
   openssl genrsa -out ca.key 4096
   openssl req -x509 -new -key ca.key -sha256 -days 3650 -config ca.cnf -out ca.crt
   ```

3. **Make NerdPoll's certificate.** It is for the names and addresses, and signed by your CA.

   ```bash
   cat > nerdpoll.cnf <<'EOF'
   [req]
   distinguished_name = dn
   prompt = no
   [dn]
   CN = nerdpoll.example.com
   [server]
   basicConstraints = CA:FALSE
   keyUsage = critical,digitalSignature,keyEncipherment
   extendedKeyUsage = serverAuth
   subjectAltName = DNS:nerdpoll.example.com,IP:192.0.2.10,DNS:localhost,IP:127.0.0.1
   EOF
   openssl genrsa -out nerdpoll.key 4096
   openssl req -new -key nerdpoll.key -config nerdpoll.cnf -out nerdpoll.csr
   openssl x509 -req -in nerdpoll.csr -CA ca.crt -CAkey ca.key -CAcreateserial \
     -sha256 -days 820 -extfile nerdpoll.cnf -extensions server -out nerdpoll.crt
   ```

4. **Find the files.** On a desktop, the file manager opens on the folder.

   ```bash
   xdg-open ~/nerdpoll-https
   ```

5. **Or fetch them from a server.** Run this on your own computer, with your user name and the server's address. On Windows, put it on one line, without the backslashes.

   ```bash
   scp user@nerdpoll.example.com:nerdpoll-https/nerdpoll.crt \
     user@nerdpoll.example.com:nerdpoll-https/nerdpoll.key \
     user@nerdpoll.example.com:nerdpoll-https/ca.crt .
   ```

Upload `nerdpoll.crt` as the **Identity certificate**, `nerdpoll.key` as the **Private key**, and `ca.crt` as the **CA certificate**.

> **Keep `ca.key` safe.** Whoever has it can make certificates that your computers trust. NerdPoll never needs it. You need it to sign the next certificate, so do not delete it.

### With a public or company CA

A certificate from a public CA, such as Let's Encrypt, or from your company's CA works the same way.

- **Let's Encrypt with certbot:** upload `fullchain.pem` as the **Identity certificate** and `privkey.pem` as the **Private key**. Leave the CA box empty. Browsers trust it already.
- **A company CA, or a public one that takes a request:** [create a signing request](#create-a-signing-request) in NerdPoll and send it to them. The certificate needs a Subject Alternative Name for each name and address, and the request asks for them.
- **A certificate somebody made for you, with its key:** upload it with its key and the CA certificates, those in between included.

## Upload the certificate

1. Open **Settings & outputs** › **HTTPS** and choose **Upload a certificate**.
2. Drop each file in its box, or choose **Drop a file here, or browse**.
3. Enter the password, if NerdPoll asks for one. It is used once and not stored.
4. Read the result. NerdPoll checks the files as you add them, and shows the names, the key, and the chain of trust.
5. Choose **Turn on HTTPS**. NerdPoll first makes a test connection to itself with the certificate. If that fails, nothing changes.
6. Choose **Open NerdPoll over HTTPS** and sign in again.

![The dialog with the three files chosen: they fit together, with the names, the key, and the chain of trust.](images/https-setup.png)

What happens then:

- Everyone is signed out, because sessions from plain HTTP could have been read on the way.
- An open page moves to `https://` by itself with its next request.
- Scripts and MCP clients are refused until their address starts with `https://`. See [Change what connects to NerdPoll](#change-what-connects-to-nerdpoll).
- [API tokens](api.md#api-tokens) keep working. If they crossed a network over plain HTTP before, make new ones.

## Trust the CA on your computers

This is for an uploaded certificate. For one that NerdPoll made, see [Open NerdPoll without the warning](#open-nerdpoll-without-the-warning).

A browser that does not know your CA shows a warning. The connection is encrypted all the same. To end the warning, trust the CA once on each computer.

Get the file from **Download CA certificate** on the card, or use the one you made. It holds no secret.

**macOS**, for Safari, Chrome, and Firefox:

```bash
sudo security add-trusted-cert -d -r trustRoot \
  -k /Library/Keychains/System.keychain ~/nerdpoll-https/ca.crt
```

**Windows**, in PowerShell as administrator, for Chrome, Edge, and Firefox:

```powershell
Import-Certificate -FilePath "$HOME\nerdpoll-https\ca.cer" -CertStoreLocation Cert:\LocalMachine\Root
```

**Ubuntu and Debian**, for `curl` and other programs:

```bash
sudo cp ~/nerdpoll-https/ca.crt /usr/local/share/ca-certificates/nerdpoll-ca.crt
sudo update-ca-certificates
```

**Browsers on Linux** keep lists of their own:

- **Firefox:** **Settings** › **Privacy & Security** › **View Certificates** › **Authorities** › **Import**.
- **Chrome:** open `chrome://certificate-manager` and import it as a trusted certificate.

**iPhone and iPad:** open the file and install the profile in **Settings**. Then turn it on under **General** › **About** › **Certificate Trust Settings**.

**Android:** import it as a **CA certificate** in **Settings**, under the encryption and credentials settings.

## Open NerdPoll to other machines

NerdPoll listens for this machine only until you change that. Turn HTTPS on first.

**Docker Compose:** change the left side of `ports:` in `compose.yaml`, then run `docker compose up -d`. With `443`, the address needs no port:

```yaml
    ports:
      - "443:8790"
```

**Node.js:** set `HOST=0.0.0.0`. To use port 443 with [systemd](install.md#run-it-as-a-service), add these lines to the unit:

```ini
Environment=HOST=0.0.0.0 PORT=443
AmbientCapabilities=CAP_NET_BIND_SERVICE
```

NerdPoll has no second port for `http://`. It does not listen on port 80.

## Change what connects to NerdPoll

| What | What to change |
| --- | --- |
| Scripts | The address, and the CA: `curl --cacert ca.crt https://…` |
| [MCP clients](mcp.md) | The address. For Claude Code and other Node.js clients, start them with `NODE_EXTRA_CA_CERTS` set to the CA file's path. |
| [Prometheus](monitoring.md#metrics) | `scheme: https`, and `tls_config` with `ca_file` |
| [Single sign-on](users.md#single-sign-on) | The redirect URI at your identity provider now starts with `https://`. |
| A load balancer or probe | `https://` for [the health check](install.md#health-check) |
| [A reverse proxy](#behind-a-reverse-proxy) | Its connection to NerdPoll must use `https://`. |

The container's own health check needs no change. A certificate from a public CA needs no CA file anywhere. For a [generated certificate](#open-nerdpoll-without-the-warning), the certificate itself takes the place of the CA file.

## Before the certificate expires

A certificate expires. NerdPoll tells you before it does:

- **On the dashboard**, administrators see a warning from 60 days before, with the days left and a button that leads to the renewal. On a [slave](distributed.md), it is on the **Cluster** page.
- **The card** shows the days left at any time.
- A [webhook](webhooks.md) with the event `crypto.certificate_expiring` is sent once when the expiry comes near, and once when the certificate has expired.
- The [metric](monitoring.md#metrics) `nerdpoll_https_certificate_expiry_timestamp_seconds` holds the date.

![The warning on the dashboard: how many days are left, Replace certificate, and Dismiss.](images/https-expiry.png)

**About the warning on the dashboard:**

- NerdPoll looks at the expiry once a day, and at once when the certificate changes. Loading a page does not look again.
- **Dismiss** puts the warning away in this browser, for page loads and new sign-ins too.
- It comes back after the next daily look, as long as 60 days or less are left.
- A certificate with more than 60 days left ends it.

The webhook comes 30 days before, or as set in **Certificate expiry warning** under [the crypto scan settings](crypto.md#limits-and-settings).

After it expires, NerdPoll keeps using the certificate. It never goes back to plain HTTP by itself.

### Renew a generated certificate

Choose **Renew** on the card. NerdPoll makes a new certificate for the same names, with the same kind of key, and uses it at once. Nobody is signed out.

With **Renew automatically**, NerdPoll does that by itself 60 days before the expiry:

- It works while HTTPS is on. It is off until you turn it on, because browsers warn once more after each renewal, and computers and scripts that trust the old certificate need the new one.
- Each renewal is in the [audit log](users.md#audit-log) as `https.renew`.
- If a renewal fails, NerdPoll tries again every day, and the warning on the dashboard says so.
- It applies to generated certificates only.

To change the names or the key, choose **Generate my own certificate** again.

### Replace an uploaded certificate

With a CA that takes requests, [create a signing request](#create-a-signing-request) again, and [upload the signed certificate](#upload-the-signed-certificate). Otherwise:

1. Make a new certificate. With your own CA, run only the step **Make NerdPoll's certificate** again, in the same folder. Your computers trust it already.
   On Windows, a new PowerShell window no longer knows the CA. Get it back first, and run the export step again after:

   ```powershell
   $ca = Get-ChildItem Cert:\CurrentUser\My | Where-Object Subject -eq "CN=NerdPoll CA" | Select-Object -First 1
   ```

2. Choose **Replace certificate** and upload the new files. NerdPoll has the CA certificate from last time, so that box can stay empty.

Nobody is signed out. Connections that are open finish with the old certificate.

### Renew from a script

An administrator's [API token](api.md#api-tokens) can do it too.

**A generated certificate:** this makes the next one. `--cacert` names the certificate from before, as [downloaded](#open-nerdpoll-without-the-warning).

```bash
curl --fail-with-body --cacert nerdpoll.example.com.crt -X POST "$NERDPOLL_URL/api/https/renew" \
  -H "Authorization: Bearer $NERDPOLL_TOKEN"
```

Download the new certificate then. Everything that trusted the old one needs it, this script too.

**An uploaded certificate:** this sends the new files. It needs `curl` and `jq`:

```bash
jq -n --rawfile certificate nerdpoll.crt --rawfile key nerdpoll.key \
  '{certificate: $certificate, key: $key}' |
  curl --fail-with-body --cacert ca.crt -X PUT "$NERDPOLL_URL/api/https" \
    -H "Authorization: Bearer $NERDPOLL_TOKEN" \
    -H "Content-Type: application/json" --data-binary @-
```

With certbot, put it in a script under `/etc/letsencrypt/renewal-hooks/deploy/`. The files are then `$RENEWED_LINEAGE/fullchain.pem` and `$RENEWED_LINEAGE/privkey.pem`, and `--cacert` is not needed.

See [the API](api.md#https) for every field and answer.

## Turn off HTTPS

Choose **Turn off HTTPS** on the card. NerdPoll goes back to plain HTTP at once, and everyone is signed out.

- The certificate stays stored. **Turn on HTTPS** uses it again.
- **Delete certificate** removes it and its private key. It is there while HTTPS is off.

### If you cannot get in over HTTPS

Start NerdPoll with `NERDPOLL_HTTPS=off`. It is then on plain HTTP, whatever the app says:

1. Start it with the variable, as below for the way you run it.
2. Open its `http://` address and sign in.
3. On the **HTTPS** card, generate or upload a certificate that works, or turn HTTPS off.
4. Start it without the variable.

The app shows the same steps under **When and how to restart** on the card. [Restart NerdPoll](install.md#restart-nerdpoll) has the commands for other changes.

#### Docker Compose

Your `compose.yaml` must pass the variable on. The file of release 1.2.1 and older does not. Look for this line under `environment:`, and add it if it is missing:

```yaml
      NERDPOLL_HTTPS: ${NERDPOLL_HTTPS:-}
```

In the folder that holds `compose.yaml`:

```bash
printf '\nNERDPOLL_HTTPS=off\n' >> .env
docker compose up -d
```

In Windows PowerShell:

```powershell
Add-Content .env "`nNERDPOLL_HTTPS=off"
docker compose up -d
```

A restart, or a stop and start, is not enough: the container keeps its old settings. `up -d` makes a new one and keeps the data.

To go back to HTTPS, delete the line `NERDPOLL_HTTPS=off` from `.env`, then run:

```bash
docker compose up -d
```

#### docker run

The old container is put aside, and a new one uses the same data. Use the options you started NerdPoll with. First [see where the data is](install.md#with-docker-run).

```bash
docker stop nerdpoll1337
docker rename nerdpoll1337 nerdpoll1337-old
docker run -d --name nerdpoll1337 --restart unless-stopped \
  -p 127.0.0.1:8790:8790 -v nerdpoll-data:/data \
  -e NERDPOLL_HTTPS=off \
  ghcr.io/networknerd1337/nerdpoll1337:latest
```

In Windows PowerShell:

```powershell
docker stop nerdpoll1337
docker rename nerdpoll1337 nerdpoll1337-old
docker run -d --name nerdpoll1337 --restart unless-stopped `
  -p 127.0.0.1:8790:8790 -v nerdpoll-data:/data `
  -e NERDPOLL_HTTPS=off `
  ghcr.io/networknerd1337/nerdpoll1337:latest
```

To go back to HTTPS, start the old container again. It does not have the variable:

```bash
docker stop nerdpoll1337
docker rm nerdpoll1337
docker rename nerdpoll1337-old nerdpoll1337
docker start nerdpoll1337
```

#### Linux service

For NerdPoll [under systemd](install.md#run-it-as-a-service). The variable goes in a small file beside the service's own:

```bash
sudo mkdir -p /etc/systemd/system/nerdpoll.service.d
printf '[Service]\nEnvironment=NERDPOLL_HTTPS=off\n' |
  sudo tee /etc/systemd/system/nerdpoll.service.d/https-off.conf
sudo systemctl daemon-reload
sudo systemctl restart nerdpoll
```

To go back to HTTPS:

```bash
sudo rm /etc/systemd/system/nerdpoll.service.d/https-off.conf
sudo systemctl daemon-reload
sudo systemctl restart nerdpoll
```

#### In a terminal

Stop NerdPoll with Ctrl+C or `npm stop`. Then:

```bash
NERDPOLL_HTTPS=off npm start
```

In Windows PowerShell:

```powershell
$env:NERDPOLL_HTTPS = "off"
npm start
```

To go back to HTTPS, stop it and start it as usual with `npm start`. In PowerShell, take the variable away first:

```powershell
Remove-Item Env:NERDPOLL_HTTPS
npm start
```

## The CA certificates NerdPoll trusts

NerdPoll also opens connections itself: to NerdGram, NetBox, webhooks, HTTP feeds, your identity provider, and an AI server. It trusts the public CAs. For a server whose certificate your own CA signed, add that CA. For a server that signed its certificate itself, add that certificate:

1. On the **HTTPS** card, choose **Add CA certificate**.
2. Choose the file. It can hold several certificates.
3. Choose **Trust it**. It counts for the next connection, without a restart.

- HTTPS does not need to be on for this.
- The CA of an uploaded certificate is added with it. It stays while the certificate is in use.
- **Remove** stops trusting a CA.
- **A self-signed server certificate** stops working when that server renews it. Add the new one then. NerdPoll never trusts a certificate that you did not add.
- `NODE_EXTRA_CA_CERTS` still works, beside this list.
- [gNMI](discovery.md#gnmi-polling) credentials keep their own CA, and [crypto scans](crypto.md) judge certificates by the public CAs alone.

## Files NerdPoll takes

NerdPoll takes what the tools on macOS, Windows, and Linux make. The test connection decides: when it works, NerdPoll can use the certificate.

### Keys and signatures

| Key | NerdPoll | Browsers |
| --- | --- | --- |
| RSA 2048, 3072, 4096, 8192, and larger | Yes | Yes |
| EC P-256 and P-384 | Yes | Yes |
| EC P-521 | Yes | Most |
| RSA under 2048 bits | Yes, after you confirm | No |
| RSA-PSS, Ed25519, Ed448, Brainpool curves, ML-DSA | Yes, after you confirm | No |
| DSA, secp256k1, secp224r1 | No. TLS 1.2 and 1.3 have no use for them. | No |

RSA keys can have up to 16384 bits, the most that TLS software takes. A larger key makes each new connection slower: 4096 bits is a good choice, and beyond 8192 the wait can be felt.

A certificate that browsers turn down can still serve scripts. NerdPoll says why browsers refuse it, and asks you to tick **Use it anyway**.

NerdPoll chooses the ciphers. TLS 1.3 uses AES-GCM or ChaCha20-Poly1305 with any of these keys. TLS 1.2 is there for older programs.

### File formats

| Format | Usual endings |
| --- | --- |
| PEM, with one or more certificates and keys in a file | `.pem`, `.crt`, `.cer`, `.key` |
| DER | `.der`, `.cer`, `.crt`, `.key` |
| PKCS #12, with a password or without | `.pfx`, `.p12` |
| PKCS #7, certificates only | `.p7b`, `.p7c` |

- **The ending does not matter.** NerdPoll looks at what is inside.
- **The order does not matter.** It finds the certificate that belongs to the key, and sorts the CAs.
- **Encrypted keys** open with their password: PKCS #8, and the older PEM encryption with AES, 3DES, or DES.
- **PFX files** open with the older encryption of Windows too: 3DES, RC2, and RC4, as well as AES.
- **Java keystores** (`.jks`) and keys in OpenSSH's own format are not taken. NerdPoll names the command that converts them.

## Behind a reverse proxy

You can keep a reverse proxy, with or without HTTPS in NerdPoll:

- **HTTPS in the proxy only** works as before. NerdPoll stays on plain HTTP behind it. See [Remote access](configuration.md#remote-access).
- **HTTPS in both:** the proxy must connect to NerdPoll over `https://`. Until you change that, visitors get an error that says so.

nginx, with your CA's certificate on the proxy's machine. For a generated certificate, use that certificate as the file:

```nginx
location / {
    proxy_pass https://192.0.2.10:8790;
    proxy_ssl_trusted_certificate /etc/nginx/nerdpoll-ca.crt;
    proxy_ssl_verify on;
    proxy_ssl_name nerdpoll.example.com;
    proxy_ssl_server_name on;
}
```

Keep the other lines of the [nginx example](configuration.md#nginx).

Caddy:

```text
nerdpoll.example.com {
    reverse_proxy https://192.0.2.10:8790 {
        transport http {
            tls_trust_pool file /etc/caddy/nerdpoll-ca.crt
        }
    }
}
```

The certificate must be for the address the proxy connects to.

## In a cluster

Each node of a [cluster](distributed.md) has its own certificate, and turns HTTPS on for itself.

- **On the master**, the card is on **Settings & outputs**. **On an HA master and a slave**, it is on their **Cluster** page.
- **A certificate is never copied** between nodes, not even to the HA master. Give both masters one before you need the second, uploaded or [generated](#generate-a-certificate).
- **A signing request** is each node's own too. Upload the certificate on the node that made the request.
- **The trust store** is each node's own as well. Add the same CAs on the HA master, so that outputs work after a takeover.
- **The cluster port** is not affected. Nodes always talk to each other over TLS, with certificates of the cluster's own.
- **A polling agent** has no web interface, so it needs no certificate.

## When something is wrong

| Message or symptom | What to do |
| --- | --- |
| The browser warns that the certificate is not trusted | [Trust the CA](#trust-the-ca-on-your-computers) on this computer. For a generated certificate, [accept the warning or trust it](#open-nerdpoll-without-the-warning). |
| The browser warns that the name does not match | The certificate is not for the name you typed. Make or generate one that lists it. |
| `The private key does not belong to the certificate …` | The files are from two different runs. Upload the `.crt` and `.key` made together. |
| `The certificate was signed by …, which is not here.` | Add that CA's certificate in the CA box. |
| `The certificate was signed by another CA of the name …` | You made the CA more than once. Upload the one that signed this certificate, or make the certificate again. |
| `This file has a password.` | Enter the password you chose at the export. |
| `The certificate … belongs to another key, not to the one of your signing request.` | Upload the certificate your CA made from the request on the card. If the request was discarded since, create a new one and send that. |
| `Your CA left out names that the request asked for` | Use it all the same, or ask your CA for one with every name. |
| `NerdPoll cannot read the private key of the signing request` | The secret key of NerdPoll changed. Discard the request and create a new one. |
| `This is a certificate request (CSR), not a certificate.` | Send it to your CA, and upload the `.crt` you get back. |
| `The certificate has no Subject Alternative Name …` | Browsers ignore the common name. Make it again with the names listed. |
| A script gets `403` with `https_required` | Change its address to `https://`. |
| A script reports an unknown issuer | Give it the CA certificate, such as `curl --cacert ca.crt`. For a generated certificate, give it that certificate. |
| A reverse proxy answers `502` and names `https://` | [Point it at](#behind-a-reverse-proxy) `https://`. |
| You cannot sign in at all | [Start with `NERDPOLL_HTTPS=off`](#if-you-cannot-get-in-over-https). |

## See also

- [Security](security.md)
- [Configuration](configuration.md)
- [HTTP API: HTTPS](api.md#https)
- [Troubleshooting](troubleshooting.md)
