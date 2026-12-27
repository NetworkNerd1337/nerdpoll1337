// HTTPS (#218): the files an administrator chooses, and the guide that shows how to make them on each system.
import type { HttpsExpiry, HttpsStatus } from "./types";

/** A file as the API takes it. */
export async function fileToBase64(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}

/** The same place over the other protocol. The port stays: NerdPoll has one. */
export const addressOver = (protocol: "https" | "http", location: Pick<Location, "host" | "pathname" | "search" | "hash"> = window.location): string =>
  `${protocol}://${location.host}${location.pathname}${location.search}${location.hash}`;

/** While the page tells what just happened, a refused request must not carry the reader off (lib/api.ts). */
let holding = false;
export const holdJump = (hold: boolean): void => {
  holding = hold;
};

/** This NerdPoll takes HTTPS only now, and the page is still from before. */
export function jumpToHttps(): void {
  if (holding || typeof window === "undefined" || window.location.protocol !== "http:") return;
  window.location.replace(addressOver("https"));
}

/** navigator.clipboard exists only over HTTPS and on this computer: whoever needs this page most does not have it. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.className = "copy-area";
    // Inside the dialog, when one is open: focus must not leave it.
    const place = [...document.querySelectorAll(".modal")].at(-1) ?? document.body;
    const back = document.activeElement as HTMLElement | null;
    place.append(area);
    area.select();
    const done = document.execCommand("copy");
    area.remove();
    back?.focus();
    return done;
  }
}

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

export function expiryText(certificate: NonNullable<HttpsStatus["certificate"]>): { label: string; pill: string } {
  if (certificate.expired) return { label: `Expired ${day(certificate.notAfter)}`, pill: "pill-bad" };
  const left = certificate.daysLeft === 1 ? "1 day left" : `${certificate.daysLeft} days left`;
  return { label: `${day(certificate.notAfter)}, ${left}`, pill: certificate.expiring ? "pill-warn" : "pill-ok" };
}

// --- the warning on the dashboard (#224) ------------------------------------------

export type ExpiryWarning = { title: string; text: string; action: string; expired: boolean };

/** What the warning says; null while more than 60 days are left. */
export function expiryWarning(expiry: HttpsExpiry | null): ExpiryWarning | null {
  if (!expiry?.due) return null;
  const { daysLeft, expired, generated, autoRenew } = expiry;
  const action = generated ? "Renew certificate" : "Replace certificate";
  const failed = autoRenew ? " NerdPoll could not renew it by itself, and tries again every day." : "";
  if (expired) return { title: "The HTTPS certificate has expired", text: `It expired on ${day(expiry.notAfter)}. Browsers warn everyone who opens NerdPoll.${failed}`, action, expired };
  const when = daysLeft === 0 ? "in less than a day" : daysLeft === 1 ? "in 1 day" : `in ${daysLeft} days`;
  return { title: `The HTTPS certificate expires ${when}`, text: `It is good until ${day(expiry.notAfter)}. ${generated ? "Renew" : "Replace"} it before then: nobody is signed out.${failed}`, action, expired };
}

const DISMISSED = "nerdpoll-https-expiry-dismissed";

/** Dismissed for this look at the expiry. The next one, a day later, has another time. */
export function isDismissed(expiry: HttpsExpiry): boolean {
  try {
    return localStorage.getItem(DISMISSED) === expiry.checkedAt;
  } catch {
    return false;
  }
}

export function dismissExpiry(expiry: HttpsExpiry): void {
  try {
    localStorage.setItem(DISMISSED, expiry.checkedAt);
  } catch {
    // Storage is off in this browser: it is gone until the page is loaded again.
  }
}

/** Told when the certificate changed on this page, so the warning asks again. */
export const HTTPS_CHANGED = "nerdpoll:https-changed";

// --- the guide -----------------------------------------------------------------

export type Os = "macos" | "windows" | "linux";
export const SYSTEMS: { id: Os; label: string; shell: string }[] = [
  { id: "macos", label: "macOS", shell: "Terminal" },
  { id: "windows", label: "Windows", shell: "Windows PowerShell" },
  { id: "linux", label: "Linux", shell: "Terminal" },
];

export function osOf(agent: string): Os {
  if (/windows/i.test(agent)) return "windows";
  if (/mac os|macintosh|iphone|ipad/i.test(agent)) return "macos";
  return "linux";
}

export type KeyChoice = "rsa-4096" | "rsa-2048" | "rsa-8192" | "ec-256" | "ec-384";
export const KEYS: { id: KeyChoice; label: string }[] = [
  { id: "rsa-4096", label: "RSA 4096 (works everywhere)" },
  { id: "rsa-2048", label: "RSA 2048 (works everywhere, smaller)" },
  { id: "rsa-8192", label: "RSA 8192 (slower to connect)" },
  { id: "ec-256", label: "EC P-256 (modern, fast)" },
  { id: "ec-384", label: "EC P-384 (modern)" },
];

const IPV4 = /^(\d{1,3}\.){3}\d{1,3}$/;
const isAddress = (name: string) => (IPV4.test(name) ? name.split(".").every((part) => Number(part) < 256) : /^[0-9a-f:]*:[0-9a-f:.]*$/i.test(name));
/** Goes into commands people run: a name or an address, and nothing a shell would read. A name that ends in a number is a mistyped address. */
const isName = (name: string) => !/(^|\.)\d+$/.test(name) && /^(\*\.)?[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)*$/i.test(name);

/** Host names and addresses as typed, with commas or spaces between. */
export function readNames(text: string): { names: string[]; bad: string[] } {
  const all = [...new Set(text.split(/[\s,;]+/).map((item) => item.replace(/^https?:\/\//i, "").replace(/\/.*$/, "").replace(/^\[|\]$/g, "")).filter(Boolean))];
  return { names: all.filter((item) => isAddress(item) || isName(item)), bad: all.filter((item) => !isAddress(item) && !isName(item)) };
}

/** What the guide starts with: how this browser reaches NerdPoll, and the computer it runs on. */
export function startNames(hostname: string): string {
  const here = hostname.replace(/^\[|\]$/g, "");
  return [...new Set([here || "localhost", "localhost", "127.0.0.1"])].join(", ");
}

export type GuideStep = {
  title: string;
  text: string;
  /** Commands to run; none for a step done by hand. */
  code?: string;
  /** What the step leaves in the folder. */
  makes?: { file: string; what: string; secret?: boolean }[];
};
export type GuideFile = { file: string; slot: string; what: string };
export type Guide = { make: GuideStep[]; fetch: GuideStep[]; files: GuideFile[]; keep: string; trust: GuideStep[] };

const ec = (key: KeyChoice) => key.startsWith("ec-");
const bits = (key: KeyChoice) => key.slice(key.indexOf("-") + 1);

function opensslSteps(names: string[], key: KeyChoice): GuideStep[] {
  const first = names[0] ?? "localhost";
  const san = names.map((name) => `${isAddress(name) ? "IP" : "DNS"}:${name}`).join(",");
  const make = (file: string) => (ec(key) ? `openssl ecparam -name ${bits(key) === "256" ? "prime256v1" : "secp384r1"} -genkey -noout -out ${file}` : `openssl genrsa -out ${file} ${bits(key)}`);
  return [
    { title: "Make a folder", text: "Everything goes in one place, which only you can read.", code: "mkdir -p ~/nerdpoll-https\nchmod 700 ~/nerdpoll-https\ncd ~/nerdpoll-https" },
    {
      title: "Make your own CA",
      text: "A CA is what computers trust. It signs NerdPoll's certificate, and it can sign the next one too.",
      code: [
        "cat > ca.cnf <<'EOF'",
        "[req]",
        "distinguished_name = dn",
        "x509_extensions = ca",
        "prompt = no",
        "[dn]",
        "CN = NerdPoll CA",
        "[ca]",
        "basicConstraints = critical,CA:TRUE",
        "keyUsage = critical,keyCertSign,cRLSign",
        "subjectKeyIdentifier = hash",
        "EOF",
        make("ca.key"),
        "openssl req -x509 -new -key ca.key -sha256 -days 3650 -config ca.cnf -out ca.crt",
      ].join("\n"),
      makes: [
        { file: "ca.crt", what: "CA certificate" },
        { file: "ca.key", what: "Key of the CA. Never upload it.", secret: true },
      ],
    },
    {
      title: "Make NerdPoll's certificate",
      text: "It is for the names and addresses above, and signed by your CA.",
      code: [
        // The name stands in the file: the openssl of macOS (LibreSSL) ignores -subj beside prompt = no.
        "cat > nerdpoll.cnf <<'EOF'",
        "[req]",
        "distinguished_name = dn",
        "prompt = no",
        "[dn]",
        `CN = ${first}`,
        "[server]",
        "basicConstraints = CA:FALSE",
        `keyUsage = critical,digitalSignature${ec(key) ? "" : ",keyEncipherment"}`,
        "extendedKeyUsage = serverAuth",
        `subjectAltName = ${san}`,
        "EOF",
        make("nerdpoll.key"),
        "openssl req -new -key nerdpoll.key -config nerdpoll.cnf -out nerdpoll.csr",
        "openssl x509 -req -in nerdpoll.csr -CA ca.crt -CAkey ca.key -CAcreateserial \\",
        "  -sha256 -days 820 -extfile nerdpoll.cnf -extensions server -out nerdpoll.crt",
      ].join("\n"),
      makes: [
        { file: "nerdpoll.crt", what: "Identity certificate" },
        { file: "nerdpoll.key", what: "Private key", secret: true },
      ],
    },
  ];
}

const OPENSSL_FILES: GuideFile[] = [
  { file: "nerdpoll.crt", slot: "Identity certificate", what: "Says who NerdPoll is" },
  { file: "nerdpoll.key", slot: "Private key", what: "Proves it" },
  { file: "ca.crt", slot: "CA certificate", what: "Signed it" },
];
const remoteName = (names: string[]) => names.find((name) => !name.startsWith("*") && !name.includes(":") && !["localhost", "127.0.0.1"].includes(name)) ?? "server.example.com";
const KEEP = "Keep ca.key to yourself, off this computer if you can. Whoever has it can make certificates your computers trust. NerdPoll never needs it.";
const FIREFOX = "Firefox on Linux keeps its own list: Settings, Privacy & Security, View Certificates, Authorities, Import. Chrome does too: open chrome://certificate-manager and import it as a trusted certificate.";

/** Every command for one system, with the names filled in. */
export function guideFor(os: Os, names: string[], key: KeyChoice): Guide {
  if (os === "windows") {
    const first = names[0] ?? "localhost";
    const san = names.map((name) => `${isAddress(name) ? "IPAddress" : "DNS"}=${name}`).join("&");
    const algorithm = ec(key) ? `-KeyAlgorithm ECDSA_nistP${bits(key)} -CurveExport CurveName` : `-KeyAlgorithm RSA -KeyLength ${bits(key)}`;
    return {
      make: [
        { title: "Make a folder", text: "Open Windows PowerShell from the Start menu. It does not need to run as administrator.", code: 'New-Item -ItemType Directory -Force "$HOME\\nerdpoll-https" | Out-Null\nSet-Location "$HOME\\nerdpoll-https"' },
        {
          title: "Make your own CA",
          text: "A CA is what computers trust. It signs NerdPoll's certificate, and it can sign the next one too. Windows keeps its key in your personal certificate store.",
          code: `$ca = New-SelfSignedCertificate -Type Custom -Subject "CN=NerdPoll CA" \`\n  ${algorithm} -HashAlgorithm SHA256 \`\n  -KeyExportPolicy Exportable -KeyUsage CertSign,CRLSign,DigitalSignature \`\n  -TextExtension @("2.5.29.19={critical}{text}ca=TRUE") \`\n  -NotAfter (Get-Date).AddYears(10) -CertStoreLocation Cert:\\CurrentUser\\My`,
        },
        {
          title: "Make NerdPoll's certificate",
          text: "It is for the names and addresses above, and signed by your CA. Use the same window: it still knows the CA.",
          code: `$cert = New-SelfSignedCertificate -Type Custom -Subject "CN=${first}" -Signer $ca \`\n  ${algorithm} -HashAlgorithm SHA256 \`\n  -KeyExportPolicy Exportable -KeyUsage DigitalSignature${ec(key) ? "" : ",KeyEncipherment"} \`\n  -TextExtension @("2.5.29.17={text}${san}", \`\n    "2.5.29.37={text}1.3.6.1.5.5.7.3.1") \`\n  -NotAfter (Get-Date).AddDays(820) -CertStoreLocation Cert:\\CurrentUser\\My`,
        },
        {
          title: "Export both to files",
          text: "Windows asks for a password for the PFX file, which holds the key. Choose one, and enter it in NerdPoll later.",
          code: `$password = Read-Host "Choose a password for the PFX file" -AsSecureString\nExport-PfxCertificate -Cert $cert -FilePath nerdpoll.pfx -Password $password | Out-Null\nExport-Certificate -Cert $ca -FilePath ca.cer | Out-Null`,
          makes: [
            { file: "nerdpoll.pfx", what: "Identity certificate with its key", secret: true },
            { file: "ca.cer", what: "CA certificate" },
          ],
        },
      ],
      fetch: [{ title: "Find the files", text: "File Explorer opens on the folder. Drag the files from there into NerdPoll.", code: "explorer ." }],
      files: [
        { file: "nerdpoll.pfx", slot: "Identity certificate", what: "With its key inside. Enter its password." },
        { file: "ca.cer", slot: "CA certificate", what: "Signed it" },
      ],
      keep: "The key of the CA stays in your Windows certificate store. Whoever has it can make certificates your computers trust. NerdPoll never needs it.",
      trust: [
        {
          title: "Trust the CA on this computer",
          text: "Open PowerShell as administrator for this step. Chrome, Edge, and Firefox then open NerdPoll without a warning.",
          code: 'Import-Certificate -FilePath "$HOME\\nerdpoll-https\\ca.cer" -CertStoreLocation Cert:\\LocalMachine\\Root',
        },
      ],
    };
  }
  const mac = os === "macos";
  return {
    make: opensslSteps(names, key),
    fetch: mac
      ? [{ title: "Find the files", text: "Finder opens on the folder. Drag the files from there into NerdPoll.", code: "open ~/nerdpoll-https" }]
      : [
          { title: "Find the files", text: "On a desktop, the file manager opens on the folder.", code: "xdg-open ~/nerdpoll-https" },
          {
            title: "Or fetch them from a server",
            text: "Run this on your own computer, with your user name and the server's address. On Windows, put it on one line, without the backslashes.",
            code: `scp ${OPENSSL_FILES.map(({ file }) => `user@${remoteName(names)}:nerdpoll-https/${file}`).join(" \\\n  ")} .`,
          },
        ],
    files: OPENSSL_FILES,
    keep: KEEP,
    trust: mac
      ? [
          {
            title: "Trust the CA on this Mac",
            text: "It asks for your password. Safari, Chrome, and Firefox then open NerdPoll without a warning.",
            code: "sudo security add-trusted-cert -d -r trustRoot \\\n  -k /Library/Keychains/System.keychain ~/nerdpoll-https/ca.crt",
          },
        ]
      : [
          { title: "Trust the CA on Ubuntu and Debian", text: "For curl and other programs.", code: "sudo cp ~/nerdpoll-https/ca.crt /usr/local/share/ca-certificates/nerdpoll-ca.crt\nsudo update-ca-certificates" },
          { title: "And in the browser", text: FIREFOX },
        ],
  };
}

// --- trusting a certificate NerdPoll made ------------------------------------------

/** The name the certificate is downloaded under, as the server makes it. */
export const certificateFile = (name: string): string => `${name.replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "ca"}.crt`;

/** How a computer takes a self-signed certificate, once it is in its Downloads folder. docs/https.md shows the same. */
export function trustOwn(os: Os, file: string): GuideStep[] {
  if (os === "macos")
    return [{ title: "Trust it on this Mac", text: "For Safari and Chrome.", code: `sudo security add-trusted-cert -d -r trustRoot \\\n  -k /Library/Keychains/System.keychain ~/Downloads/${file}` }];
  if (os === "windows")
    return [{ title: "Trust it on this computer", text: "Open PowerShell as administrator. For Chrome and Edge.", code: `Import-Certificate -FilePath "$HOME\\Downloads\\${file}" -CertStoreLocation Cert:\\LocalMachine\\Root` }];
  return [
    { title: "Trust it on Ubuntu or Debian", text: "For curl and other programs.", code: `sudo cp ~/Downloads/${file} /usr/local/share/ca-certificates/\nsudo update-ca-certificates` },
    { title: "Trust it in Chrome", text: "Chrome on Linux keeps its own list: open chrome://certificate-manager and import it as a trusted certificate." },
  ];
}
