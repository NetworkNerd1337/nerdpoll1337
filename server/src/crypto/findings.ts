import { withAcceptances, type Acceptance, type AcceptanceStore, type AcceptedFilter } from "../acceptances/store.js";
import type { Database } from "../db/database.js";
import { ownerSql, type AddressHolder } from "../devices/addresses.js";
import { helloSuiteByName, versionText } from "./tls.js";
import { isWeakEncryption, isWeakGroup, isWeakHash, keId, type IkeFound } from "./ike.js";
import { knownCrypto, withCredentials } from "./known.js";
import { cloudTunnels } from "./vpn.js";
import { deviceTunnels, tunnelName } from "../devices/ipsec.js";
import type { CryptoStore, PublicCertificate, PublicCryptoEndpoint } from "./store.js";

/**
 * Crypto findings (#91): what is past its time, read from what crypto scans
 * and discovery stored. Nothing here sends a packet. Each finding names the
 * rule it breaks, how much it matters, and the standard behind the rule; a
 * finding is about one endpoint (an address and port), one certificate
 * (wherever it is sent), or one device (what discovery knows of it).
 *
 * Findings are worked out each time they are read, so they always match the
 * inventory and the rules of this version, and a fixed endpoint drops its
 * findings with the next scan that sees it fixed.
 */

export type FindingSeverity = "critical" | "high" | "medium" | "low";
export const SEVERITIES: readonly FindingSeverity[] = ["critical", "high", "medium", "low"];

export type FindingRule = {
  id: string;
  severity: FindingSeverity;
  /** A short name: `TLS 1.0 or 1.1 offered`. */
  title: string;
  /** Why it matters, in a sentence or two. */
  why: string;
  /** What to do about it. */
  fix: string;
  /** The standards behind the rule. */
  source: string;
};

/** Every rule, most severe first. docs/crypto.md lists the same, and cryptoFindings.test.ts fails if the two differ. */
export const FINDING_RULES: readonly FindingRule[] = [
  {
    id: "tls-ssl3",
    severity: "critical",
    title: "SSL 3.0 offered",
    why: "SSL 3.0 is broken: POODLE recovers what it carries, and nothing fixes it.",
    fix: "Turn SSL 3.0 off.",
    source: "RFC 7568",
  },
  {
    id: "tls-null",
    severity: "critical",
    title: "NULL suites offered",
    why: "A NULL suite encrypts nothing: everything travels in clear text inside TLS records.",
    fix: "Remove the NULL suites.",
    source: "NIST SP 800-52 Rev. 2, section 3.3.1",
  },
  {
    id: "tls-export",
    severity: "critical",
    title: "Export suites offered",
    why: "Export suites use 40-bit keys that are broken in minutes; FREAK and Logjam downgrade to them.",
    fix: "Remove the export suites.",
    source: "RFC 4346 (TLS 1.1), appendix A.5; NIST SP 800-52 Rev. 2, section 3.3.1",
  },
  {
    id: "tls-des",
    severity: "critical",
    title: "Single DES suites offered",
    why: "DES has a 56-bit key, found by brute force in hours.",
    fix: "Remove the DES suites.",
    source: "NIST SP 800-131A Rev. 2, section 2",
  },
  {
    id: "ike-des",
    severity: "critical",
    title: "IKE with DES or NULL encryption",
    why: "DES has a 56-bit key, found by brute force in hours, and NULL encrypts nothing; the IKE SA protects the keys of every IPsec tunnel under it.",
    fix: "Remove DES and NULL from the gateway's IKE proposals; use AES-GCM or AES-CBC with a SHA-2 integrity algorithm.",
    source: "RFC 8247, section 2.1",
  },
  {
    id: "certificate-expired",
    severity: "critical",
    title: "Certificate expired",
    why: "Clients that check refuse it; clients that do not have learned to ignore warnings.",
    fix: "Renew the certificate and install it on every endpoint that sends it.",
    source: "RFC 5280, section 4.1.2.5",
  },
  {
    id: "tls-legacy-version",
    severity: "high",
    title: "TLS 1.0 or 1.1 offered",
    why: "TLS 1.0 and 1.1, and DTLS 1.0, which is TLS 1.1 over UDP, are deprecated: they rely on SHA-1 and MD5 and lack modern suites.",
    fix: "Offer TLS 1.2 and 1.3 only (DTLS 1.2 and 1.3 over UDP).",
    source: "RFC 8996; NIST SP 800-52 Rev. 2, section 3.1",
  },
  {
    id: "tls-rc4",
    severity: "high",
    title: "RC4 suites offered",
    why: "RC4's keystream is biased, so repeated secrets such as cookies can be recovered.",
    fix: "Remove the RC4 suites.",
    source: "RFC 7465",
  },
  {
    id: "tls-3des",
    severity: "high",
    title: "3DES suites offered",
    why: "3DES has a 64-bit block, so long sessions leak data (SWEET32), and NIST disallows it for encryption after 2023.",
    fix: "Remove the 3DES suites.",
    source: "NIST SP 800-131A Rev. 2, section 2; CVE-2016-2183",
  },
  {
    id: "ike-3des",
    severity: "high",
    title: "IKE with 3DES",
    why: "3DES has a 64-bit block and NIST disallows it for encryption after 2023; IKEv2 deprecates it.",
    fix: "Remove 3DES from the gateway's IKE proposals; use AES-GCM or AES-CBC.",
    source: "RFC 8247, section 2.1; NIST SP 800-131A Rev. 2, section 2",
  },
  {
    id: "ike-weak-group",
    severity: "high",
    title: "IKE with a weak Diffie-Hellman group",
    why: "Groups 1, 2, and 5 (768, 1024, and 1536-bit MODP) are within reach of a well-funded attacker (Logjam), and groups 22 to 24 have small subgroups.",
    fix: "Offer group 19, 20, or 31 (elliptic curves) or group 14 or larger MODP, and a post-quantum ML-KEM exchange where the gateway has one.",
    source: "RFC 8247, section 2.4; NIST SP 800-77 Rev. 1, section 3.3",
  },
  {
    id: "ike-v1-only",
    severity: "high",
    title: "IKEv1 only",
    why: "IKEv1 is deprecated: its aggressive mode gives away a hash of the pre-shared key to crack offline, and it has none of IKEv2's fixes, AEAD ciphers, or post-quantum key exchange.",
    fix: "Move the VPN to IKEv2, then turn IKEv1 off.",
    source: "RFC 9395; NIST SP 800-77 Rev. 1, section 3",
  },
  {
    id: "vpn-version-mismatch",
    severity: "high",
    title: "VPN: no common IKE version",
    why: "The cloud side of the tunnel and the gateway do not speak the same IKE version, so the tunnel cannot come up, or comes up only through a setting NerdPoll did not see.",
    fix: "Set the tunnel's IKE versions on both ends to IKEv2.",
    source: "RFC 9395; NIST SP 800-77 Rev. 1, section 3",
  },
  {
    id: "vpn-no-common",
    severity: "high",
    title: "VPN: no common proposal",
    why: "Nothing the cloud side asks for in IKE is taken by the gateway, in the version both speak: the tunnel cannot come up, or flaps between rekeys.",
    fix: "Add one of the cloud side's proposals to the gateway, or set the tunnel's IKE options in the cloud to what the gateway takes, preferring AES-GCM, SHA-2, and group 19, 20, or 14.",
    source: "RFC 7296, section 2.7; RFC 8247",
  },
  {
    id: "vpn-weak-common",
    severity: "high",
    title: "VPN: weak proposal in common",
    why: "The two ends share a weak proposal (IKEv1, 3DES, DES, MD5, SHA-1, or group 1, 2, or 5), so the tunnel can be set up with it.",
    fix: "Remove the weak transforms from both ends, keeping a common strong proposal: IKEv2 with AES-GCM or AES-CBC, SHA-2, and group 19, 20, or 14.",
    source: "RFC 8247; RFC 9395",
  },
  {
    id: "ipsec-weak",
    severity: "high",
    title: "IPsec tunnel with a weak algorithm in use",
    why: "The device says that the tunnel runs now with IKEv1, or with a cipher, hash, or group that is past its time (DES, 3DES, NULL, MD5, SHA-1, or group 1, 2, 5, or 22 to 24), so what crosses it is not well protected.",
    fix: "Change both ends of the tunnel to IKEv2 with AES-GCM or AES-CBC, SHA-2, and group 19, 20, or 14, then remove the weak proposals.",
    source: "RFC 8247; RFC 8221; RFC 9395",
  },
  {
    id: "certificate-rsa-small",
    severity: "high",
    title: "RSA key under 2048 bits",
    why: "RSA keys under 2048 bits give under 112 bits of security, which NIST disallows.",
    fix: "Issue a new certificate with an RSA 3072 or EC P-256 key.",
    source: "NIST SP 800-131A Rev. 2, section 3",
  },
  {
    id: "certificate-weak-signature",
    severity: "high",
    title: "SHA-1 or MD5 signature",
    why: "SHA-1 and MD5 collisions are practical, so a certificate signed with them can be forged.",
    fix: "Reissue the certificate signed with SHA-256 or stronger.",
    source: "NIST SP 800-131A Rev. 2, section 9; CA/Browser Forum Baseline Requirements, section 7.1.3",
  },
  {
    id: "plain-text-only",
    severity: "high",
    title: "Plain text only: no STARTTLS",
    why: "A mail, file, chat, directory, or database service without STARTTLS sends passwords and data in clear text.",
    fix: "Turn on STARTTLS, or the service's TLS port, and require it.",
    source: "RFC 8314 (mail); RFC 4513, section 3 (LDAP); RFC 4217 (FTP)",
  },
  {
    id: "rdp-standard-security",
    severity: "high",
    title: "Remote Desktop without TLS",
    why: "Standard RDP Security encrypts with RC4 and does not prove the server is who it says.",
    fix: "Require TLS or Network Level Authentication for Remote Desktop.",
    source: "MS-RDPBCGR, section 5.3",
  },
  {
    id: "ssh-kex-sha1",
    severity: "high",
    title: "SSH key exchange with SHA-1",
    why: "SHA-1 key exchanges are weak; diffie-hellman-group1-sha1 also uses a 1024-bit group.",
    fix: "Offer curve25519-sha256, ecdh-sha2-nistp256, or a post-quantum hybrid instead.",
    source: "RFC 9142, section 4",
  },
  {
    id: "ssh-dss",
    severity: "high",
    title: "ssh-dss host key offered",
    why: "DSA is limited to 1024-bit keys in SSH and withdrawn from FIPS 186-5.",
    fix: "Remove the DSA host key; use Ed25519 or ECDSA.",
    source: "FIPS 186-5; RFC 9142, section 3",
  },
  {
    id: "ssh-rsa-small",
    severity: "high",
    title: "SSH RSA host key under 2048 bits",
    why: "An RSA host key under 2048 bits gives under 112 bits of security.",
    fix: "Generate a new host key: Ed25519, or RSA 3072.",
    source: "NIST SP 800-131A Rev. 2, section 3",
  },
  {
    id: "snmp-unprotected",
    severity: "high",
    title: "SNMP without protection",
    why: "SNMP v1 and v2c send the community in clear text, and SNMPv3 noAuthNoPriv proves and hides nothing.",
    fix: "Move the device to SNMPv3 authPriv with SHA-2 and AES.",
    source: "RFC 3414; RFC 3410, section 6",
  },
  {
    id: "snmp-weak-v3",
    severity: "high",
    title: "SNMPv3 with MD5 or DES",
    why: "MD5 and SHA-1 authentication and DES privacy are past their time.",
    fix: "Use SHA-256 or stronger authentication (RFC 7860) and AES privacy (RFC 3826).",
    source: "RFC 7860; RFC 3826",
  },
  {
    id: "ike-v1",
    severity: "medium",
    title: "IKEv1 accepted beside IKEv2",
    why: "A gateway that still takes IKEv1 keeps IKEv1's weaknesses for any peer that asks for it, whatever its IKEv2 settings are.",
    fix: "Move the peers that still use IKEv1 to IKEv2, then turn IKEv1 off.",
    source: "RFC 9395",
  },
  {
    id: "ike-weak-integrity",
    severity: "medium",
    title: "IKE with MD5 or SHA-1",
    why: "HMAC-MD5 is not to be used in IKE, and HMAC-SHA-1 is on its way out as both PRF and integrity algorithm.",
    fix: "Use HMAC-SHA2-256 or stronger as PRF and integrity algorithm, or an AEAD cipher.",
    source: "RFC 8247, sections 2.2 and 2.3",
  },
  {
    id: "vpn-gateway-weaker",
    severity: "medium",
    title: "VPN: gateway takes weaker than the cloud needs",
    why: "The gateway takes weak transforms the cloud side never asks for: a downgrade an attacker, or a misconfigured peer, can use with this gateway.",
    fix: "Remove from the gateway the weak transforms this tunnel does not need, once no other peer uses them.",
    source: "RFC 8247; NIST SP 800-77 Rev. 1, section 3",
  },
  {
    id: "certificate-expiring",
    severity: "medium",
    title: "Certificate expires soon",
    why: "Clients refuse it once it expires.",
    fix: "Renew it before it expires, on every endpoint that sends it.",
    source: "RFC 5280, section 4.1.2.5",
  },
  {
    id: "tls-untrusted",
    severity: "medium",
    title: "Chain does not verify",
    why: "A client cannot tell this server from an impostor without trusting the certificate by hand.",
    fix: "Use a certificate from a CA the clients trust, with its whole chain.",
    source: "NIST SP 800-52 Rev. 2, section 4.5.2",
  },
  {
    id: "tls-name-mismatch",
    severity: "medium",
    title: "Certificate does not name the host",
    why: "The certificate does not name the host name NerdPoll reached the endpoint by, so a client that checks refuses it.",
    fix: "Issue the certificate for the names and addresses clients use.",
    source: "RFC 6125, section 6",
  },
  {
    id: "ssh-rsa-sha1",
    severity: "medium",
    title: "ssh-rsa (SHA-1) signatures offered",
    why: "ssh-rsa signs with SHA-1; OpenSSH turned it off by default in 8.8.",
    fix: "Offer rsa-sha2-256 and rsa-sha2-512, or an Ed25519 host key.",
    source: "RFC 8332; RFC 9142, section 3",
  },
  {
    id: "ssh-weak-cipher",
    severity: "medium",
    title: "SSH CBC, 3DES, or RC4 ciphers offered",
    why: "CBC modes in SSH leak plaintext, 3DES has a 64-bit block, and RC4 is broken.",
    fix: "Offer chacha20-poly1305 and AES-GCM or AES-CTR only.",
    source: "RFC 4344, section 4; RFC 8758",
  },
  {
    id: "ssh-terrapin",
    severity: "medium",
    title: "Open to Terrapin",
    why: "It offers ChaCha20-Poly1305 or an encrypt-then-MAC mode without strict key exchange, so an attacker on the path can drop messages from the handshake.",
    fix: "Update the SSH server to one with strict key exchange (OpenSSH 9.6 or later).",
    source: "CVE-2023-48795",
  },
  {
    id: "tls-cbc-only",
    severity: "low",
    title: "Only CBC suites",
    why: "Every suite it takes is CBC mode with a separate MAC, which padding-oracle attacks target; none is AEAD.",
    fix: "Offer AES-GCM or ChaCha20-Poly1305 suites, and TLS 1.3.",
    source: "NIST SP 800-52 Rev. 2, section 3.3.1",
  },
  {
    id: "ssh-weak-mac",
    severity: "low",
    title: "SSH MD5 or SHA-1 MACs offered",
    why: "MD5 and SHA-1 MACs, and 64-bit UMAC, are past their time.",
    fix: "Offer hmac-sha2-256-etm and hmac-sha2-512-etm.",
    source: "RFC 6668",
  },
  {
    id: "vpn-no-pq",
    severity: "low",
    title: "VPN: no ML-KEM in common",
    why: "The tunnel's keys come from a classical exchange alone, so traffic recorded now could be decrypted by a future quantum computer.",
    fix: "Offer ML-KEM as an additional key exchange (RFC 9370) on both ends, where the cloud and the gateway support it.",
    source: "RFC 9370; FIPS 203; NIST IR 8547",
  },
];

const RULES = new Map(FINDING_RULES.map((rule) => [rule.id, rule]));

export type FindingTarget =
  | { kind: "endpoint"; endpointId: number; address: string; port: number; service: string }
  | { kind: "certificate"; certificateId: number; fingerprint: string; commonName: string; endpointCount: number }
  | { kind: "device" }
  /** A cloud IPsec tunnel checked against its gateway (#136): the cloud gateway's tunnel, and the gateway's IKE endpoint. */
  | { kind: "tunnel"; deviceId: number; interface: string; peerAddress: string; endpointId: number | null; peerDeviceId: number | null };

export type CryptoFinding = {
  /** Stable while the finding stands: the rule and the place it is about, not a row a scan writes again. An acceptance (#273) is of this. */
  key: string;
  rule: string;
  severity: FindingSeverity;
  title: string;
  /** What was seen: `TLS 1.0, TLS 1.1` or `RSA 1024`. */
  detail: string;
  /** What it is about, in a few words: `192.0.2.21:8443 HTTPS (alternate)`. */
  label: string;
  target: FindingTarget;
  /** The device it is about. interface is set when a crypto scan found it at an address of that port (#253). */
  device: { id: number; name: string; interface?: string } | null;
  /** For an endpoint whose address several devices hold: those devices. device is null then. */
  heldBy: AddressHolder[];
  networkId: number | null;
  networkName: string;
  /** Who accepted it, when, why, and until when (#273); null while no one has. */
  accepted: Acceptance | null;
};

/** What the findings are worked out with. Without `acceptances` every finding is there, as the CBOM needs them. */
export type FindingOptions = { now?: number; expiringDays: number; acceptances?: AcceptanceStore };

export type FindingFilter = { networkId?: number; site?: string; deviceId?: number; severity?: FindingSeverity | FindingSeverity[]; rule?: string; q?: string; accepted?: AcceptedFilter };

export type FindingCounts = Record<FindingSeverity, number>;

const DAY = 86_400_000;

function versionName(version: string): string {
  return versionText(version);
}

/** What an IKE endpoint takes, in IKEv2 and IKEv1, as `IKEv2 3DES` and `IKEv1 DES`: each name once per version. */
function ikeNames(ike: IkeFound, pick: (names: { encr: string[]; integrity: string[]; groups: string[] }) => string[]): string[] {
  const v2 = {
    encr: [...ike.accepted.encr, ...(ike.chosen ? [ike.chosen.encr] : [])],
    integrity: [...ike.accepted.prf, ...ike.accepted.integ, ...(ike.chosen ? [ike.chosen.prf, ike.chosen.integ] : [])],
    groups: [...ike.accepted.ke, ...(ike.chosen ? [ike.chosen.ke] : [])],
  };
  const taken = [ike.v1?.chosen, ike.v1?.weak].filter((item) => !!item);
  const v1 = { encr: taken.map((item) => item.encr), integrity: taken.map((item) => item.hash), groups: taken.map((item) => item.group) };
  const label = (version: string, names: string[]) => [...new Set(names.filter(Boolean))].map((name) => `${version} ${name}`);
  return [...label("IKEv2", pick(v2)), ...label("IKEv1", pick(v1))];
}

/** The findings of an IKE endpoint (#93): the versions it speaks, and each weak algorithm it takes. */
function ikeFindings(ike: IkeFound): { rule: string; detail: string }[] {
  const out: { rule: string; detail: string }[] = [];
  const v1 = ike.versions.includes("IKEv1");
  if (v1 && !ike.versions.includes("IKEv2")) out.push({ rule: "ike-v1-only", detail: "IKEv1 answered; IKEv2 did not" });
  else if (v1) out.push({ rule: "ike-v1", detail: "IKEv1 and IKEv2 both answered" });
  const des = ikeNames(ike, (names) => names.encr.filter((name) => isWeakEncryption(name) && !name.startsWith("3DES")));
  if (des.length) out.push({ rule: "ike-des", detail: des.join(", ") });
  const triple = ikeNames(ike, (names) => names.encr.filter((name) => name.startsWith("3DES")));
  if (triple.length) out.push({ rule: "ike-3des", detail: triple.join(", ") });
  const groups = ikeNames(ike, (names) => names.groups.filter((name) => isWeakGroup(keId(name) ?? 0)));
  if (groups.length) out.push({ rule: "ike-weak-group", detail: groups.join(", ") });
  const hashes = ikeNames(ike, (names) => names.integrity.filter((name) => isWeakHash(name)));
  if (hashes.length) out.push({ rule: "ike-weak-integrity", detail: hashes.join(", ") });
  return out;
}

/** What kind of suite this is, by the rules above: one only a hand-built ClientHello finds, or by its IANA name. */
function suiteKind(suite: { name: string; standardName: string }): string {
  const kind = helloSuiteByName(suite.name)?.kind;
  if (kind && kind !== "CBC") return kind;
  const name = suite.standardName;
  if (/_EXPORT/.test(name)) return "EXPORT";
  if (/_WITH_NULL_/.test(name)) return "NULL";
  if (/_RC4_/.test(name)) return "RC4";
  if (/_3DES_/.test(name)) return "3DES";
  if (/_WITH_DES_|_DES40_/.test(name)) return "DES";
  if (/_CBC_/.test(name)) return "CBC";
  return "AEAD";
}

function place(endpoint: PublicCryptoEndpoint): string {
  return `${endpoint.address.includes(":") ? `[${endpoint.address}]` : endpoint.address}:${endpoint.port}`;
}

function suitesText(names: string[]): string {
  return names.length <= 3 ? names.join(", ") : `${names.slice(0, 3).join(", ")}, and ${names.length - 3} more`;
}

/** The findings of one endpoint: its TLS versions and suites, its chain, its STARTTLS, and its SSH algorithms and host keys. */
export function endpointFindings(endpoint: PublicCryptoEndpoint): { rule: string; detail: string }[] {
  const out: { rule: string; detail: string }[] = [];
  if (endpoint.ike) out.push(...ikeFindings(endpoint.ike));
  if (endpoint.starttls && endpoint.starttls.status !== "upgraded") {
    out.push({
      rule: endpoint.starttls.protocol === "rdp" ? "rdp-standard-security" : "plain-text-only",
      detail: `${endpoint.starttls.label}: ${endpoint.starttls.detail}`,
    });
  }
  if (endpoint.tls) {
    const versions = endpoint.tlsVersions;
    if (versions.includes("SSLv3")) out.push({ rule: "tls-ssl3", detail: "SSL 3.0" });
    const legacy = versions.filter((version) => version === "TLSv1" || version === "TLSv1.1" || version === "DTLSv1");
    if (legacy.length) out.push({ rule: "tls-legacy-version", detail: legacy.map(versionName).join(", ") });
    const byKind = new Map<string, Set<string>>();
    for (const suite of endpoint.suites) {
      const kind = suiteKind(suite);
      if (!byKind.has(kind)) byKind.set(kind, new Set());
      byKind.get(kind)!.add(suite.standardName);
    }
    for (const [kind, rule] of [
      ["NULL", "tls-null"],
      ["EXPORT", "tls-export"],
      ["DES", "tls-des"],
      ["RC4", "tls-rc4"],
      ["3DES", "tls-3des"],
    ] as const) {
      const names = byKind.get(kind);
      if (names) out.push({ rule, detail: suitesText([...names]) });
    }
    // Before TLS 1.3 (DTLS 1.3), every suite CBC: no AEAD to fall back to. TLS 1.3 suites are all AEAD.
    const older = endpoint.suites.filter((suite) => suite.version !== "TLSv1.3" && suite.version !== "DTLSv1.3");
    if (older.length > 0 && !versions.includes("TLSv1.3") && !versions.includes("DTLSv1.3") && older.every((suite) => suiteKind(suite) === "CBC")) {
      out.push({ rule: "tls-cbc-only", detail: `${older.length} CBC suite${older.length === 1 ? "" : "s"}, no AES-GCM or ChaCha20-Poly1305` });
    }
    if (endpoint.certificate) {
      if (!endpoint.trusted) out.push({ rule: "tls-untrusted", detail: endpoint.trustError || "It does not verify" });
      // Only a name NerdPoll sent can be checked: reached by address alone, a certificate need not name the address.
      if (!endpoint.nameMatches && endpoint.servername) {
        out.push({ rule: "tls-name-mismatch", detail: `Reached as ${endpoint.servername}; it names ${endpoint.certificate.sans.map((name) => name.replace(/^(DNS|IP):/, "")).join(", ") || endpoint.certificate.commonName || "nothing"}` });
      }
    }
  }
  if (endpoint.ssh && endpoint.sshAlgorithms) {
    const a = endpoint.sshAlgorithms;
    const kexSha1 = a.kex.filter((name) => /-sha1(@|$)|^rsa1024-/.test(name));
    if (kexSha1.length) out.push({ rule: "ssh-kex-sha1", detail: kexSha1.join(", ") });
    const dss = a.hostKey.filter((name) => name.startsWith("ssh-dss"));
    if (dss.length) out.push({ rule: "ssh-dss", detail: dss.join(", ") });
    if (a.hostKey.some((name) => /^ssh-rsa(-cert|$)/.test(name))) out.push({ rule: "ssh-rsa-sha1", detail: a.hostKey.filter((name) => /^ssh-rsa(-cert|$)/.test(name)).join(", ") });
    const ciphers = a.ciphers.filter((name) => /-cbc(@|$)|^3des|^arcfour|^blowfish|^cast128|^des|^rijndael-cbc|^none$/.test(name));
    if (ciphers.length) out.push({ rule: "ssh-weak-cipher", detail: ciphers.join(", ") });
    const macs = a.macs.filter((name) => /^hmac-md5|^hmac-sha1|^umac-64|^hmac-ripemd|^none$/.test(name));
    if (macs.length) out.push({ rule: "ssh-weak-mac", detail: macs.join(", ") });
    const strict = a.kex.includes("kex-strict-s-v00@openssh.com");
    const chacha = a.ciphers.includes("chacha20-poly1305@openssh.com");
    const cbcEtm = a.ciphers.some((name) => /-cbc(@|$)/.test(name)) && a.macs.some((name) => name.endsWith("-etm@openssh.com"));
    if (!strict && (chacha || cbcEtm)) {
      out.push({ rule: "ssh-terrapin", detail: `${chacha ? "chacha20-poly1305@openssh.com" : "CBC with encrypt-then-MAC"}, no kex-strict-s-v00@openssh.com` });
    }
    for (const key of endpoint.hostKeys) {
      if (/rsa/i.test(key.type) && key.bits !== null && key.bits < 2048) out.push({ rule: "ssh-rsa-small", detail: `RSA ${key.bits}, ${key.fingerprint}` });
    }
  }
  return out;
}

/** The findings of one certificate, wherever it is sent. Expiring: within `expiringDays`. */
export function certificateFindings(cert: PublicCertificate, now: number, expiringDays: number): { rule: string; detail: string }[] {
  const out: { rule: string; detail: string }[] = [];
  const notAfter = Date.parse(cert.notAfter);
  if (notAfter < now) out.push({ rule: "certificate-expired", detail: `Expired ${cert.notAfter.slice(0, 10)}` });
  else if (notAfter < now + expiringDays * DAY) {
    const days = Math.max(0, Math.ceil((notAfter - now) / DAY));
    out.push({ rule: "certificate-expiring", detail: `Expires ${cert.notAfter.slice(0, 10)}, in ${days} day${days === 1 ? "" : "s"}` });
  }
  if ((cert.keyType === "RSA" || cert.keyType === "RSA-PSS") && cert.keyBits !== null && cert.keyBits < 2048) out.push({ rule: "certificate-rsa-small", detail: `RSA ${cert.keyBits}` });
  // A root's own signature is never checked, so only what a root signs is held to this.
  if (/sha1|md5|md2/i.test(cert.signatureAlgorithm) && !(cert.selfSigned && cert.isCa)) out.push({ rule: "certificate-weak-signature", detail: cert.signatureAlgorithm });
  return out;
}

function matches(finding: CryptoFinding, filter: FindingFilter): boolean {
  if (filter.severity && ![filter.severity].flat().includes(finding.severity)) return false;
  if (filter.rule && finding.rule !== filter.rule) return false;
  if (filter.deviceId && finding.device?.id !== filter.deviceId && !(finding.target.kind === "tunnel" && finding.target.peerDeviceId === filter.deviceId)) return false;
  if (filter.q) {
    const q = filter.q.toLowerCase();
    const text = [finding.title, finding.detail, finding.label, finding.device?.name ?? "", finding.device?.interface ?? "", ...finding.heldBy.map((device) => device.name), finding.networkName, finding.target.kind === "certificate" ? finding.target.fingerprint : ""].join(" ").toLowerCase();
    if (!text.includes(q)) return false;
  }
  return true;
}

function make(rule: string, detail: string, label: string, target: FindingTarget, device: CryptoFinding["device"], networkId: number | null, networkName: string, key: string, heldBy: AddressHolder[] = []): CryptoFinding {
  const found = RULES.get(rule);
  if (!found) throw new Error(`Unknown finding rule ${rule}`);
  return { key: `${rule}:${key}`, rule, severity: found.severity, title: found.title, detail, label, target, device, heldBy, networkId, networkName, accepted: null };
}

/** Most severe first, then by what they are about. */
function order(a: CryptoFinding, b: CryptoFinding): number {
  return SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || a.label.localeCompare(b.label, undefined, { numeric: true }) || a.rule.localeCompare(b.rule);
}

/** Every finding in scope, filtered, most severe first; counts are by severity before the severity and rule filters. An accepted one is in neither, unless the filter asks for it. */
export function cryptoFindings(
  db: Database,
  store: CryptoStore,
  filter: FindingFilter,
  options: FindingOptions,
): { items: CryptoFinding[]; counts: FindingCounts; byRule: Record<string, number> } {
  const now = options.now ?? Date.now();
  const found: CryptoFinding[] = [];
  const endpoints = store.endpoints({ networkId: filter.networkId, site: filter.site, deviceId: filter.deviceId }, 0, 1_000_000).items;
  for (const endpoint of endpoints) {
    const label = `${place(endpoint)}${endpoint.transport === "udp" ? " UDP" : ""} ${endpoint.service}`;
    const target: FindingTarget = { kind: "endpoint", endpointId: endpoint.id, address: endpoint.address, port: endpoint.port, service: endpoint.service };
    const key = `endpoint:${endpoint.networkId}:${endpoint.transport}:${endpoint.port}:${endpoint.address}`;
    for (const item of endpointFindings(endpoint)) {
      found.push(make(item.rule, item.detail, label, target, endpoint.device, endpoint.networkId, endpoint.networkName, key, endpoint.heldBy));
    }
  }
  // A certificate once, wherever it is sent; with a device only when the scope is one device.
  const certificates = filter.deviceId
    ? [...new Map(endpoints.flatMap((endpoint) => store.chain(endpoint.id)).map((cert) => [cert.id, cert])).values()]
    : store.certificates({ networkId: filter.networkId, site: filter.site }, 0, 1_000_000).items;
  const sender = filter.deviceId ? endpoints.find((endpoint) => endpoint.device)?.device : undefined;
  const device = sender ? { id: sender.id, name: sender.name } : null;
  for (const cert of certificates) {
    const label = `${cert.commonName || cert.subject || "(no name)"} (certificate)`;
    const target: FindingTarget = { kind: "certificate", certificateId: cert.id, fingerprint: cert.fingerprint, commonName: cert.commonName, endpointCount: cert.endpointCount };
    for (const item of certificateFindings(cert, now, options.expiringDays)) {
      found.push(make(item.rule, item.detail, label, target, device, filter.networkId ?? null, "", `certificate:${cert.fingerprint}`));
    }
  }
  for (const known of knownCrypto(db, { networkId: filter.networkId, site: filter.site, deviceId: filter.deviceId, kind: "snmp" })) {
    // authNoPriv proves who answered but hides nothing, so it counts as unprotected.
    const rule = known.tone === "bad" || known.detail.startsWith("authNoPriv") ? "snmp-unprotected" : known.tone === "warn" ? "snmp-weak-v3" : "";
    if (!rule) continue;
    found.push(make(rule, `${known.subject}: ${known.detail}`, known.device.name, { kind: "device" }, known.device, known.networkId, known.networkName, `device:${known.device.id}`));
  }
  // Cloud tunnels checked against their gateways (#136), each about the cloud gateway's tunnel.
  for (const tunnel of cloudTunnels(db, store, { networkId: filter.networkId, site: filter.site, deviceId: filter.deviceId })) {
    const label = `${tunnel.device.name} ${tunnel.interface} to ${tunnel.peerAddress}`;
    const target: FindingTarget = {
      kind: "tunnel",
      deviceId: tunnel.device.id,
      interface: tunnel.interface,
      peerAddress: tunnel.peerAddress,
      endpointId: tunnel.gateway?.endpointId ?? null,
      peerDeviceId: tunnel.peerDevice?.id ?? null,
    };
    for (const item of tunnel.findings) {
      found.push(make(item.rule, item.detail, label, target, { id: tunnel.device.id, name: tunnel.device.name }, tunnel.networkId, tunnel.networkName, `tunnel:${tunnel.device.id}:${tunnel.interface}`));
    }
  }
  // Tunnels between the devices themselves (#334), each once, about the end whose name comes first. What is down runs with nothing.
  for (const tunnel of deviceTunnels(db, { networkId: filter.networkId, site: filter.site, deviceId: filter.deviceId })) {
    if (tunnel.weak.length === 0 || tunnel.state === "down") continue;
    const name = tunnelName(tunnel.a, tunnel.remoteAddress);
    const target: FindingTarget = { kind: "tunnel", deviceId: tunnel.a.deviceId, interface: name, peerAddress: tunnel.remoteAddress, endpointId: null, peerDeviceId: tunnel.b?.deviceId ?? null };
    found.push(
      make("ipsec-weak", tunnel.weak.join(", "), `${tunnel.a.deviceName} ${name} to ${tunnel.remoteAddress}`, target, { id: tunnel.a.deviceId, name: tunnel.a.deviceName }, tunnel.a.networkId, tunnel.a.networkName, `ipsec:${tunnel.a.deviceId}:${name}:${tunnel.remoteAddress}`),
    );
  }
  const all = options.acceptances ? withAcceptances(found, options.acceptances.current("crypto", now), filter.accepted) : found;
  const scoped = all.filter((finding) => matches(finding, { ...filter, severity: undefined, rule: undefined }));
  const counts: FindingCounts = { critical: 0, high: 0, medium: 0, low: 0 };
  const byRule: Record<string, number> = {};
  for (const finding of scoped) {
    counts[finding.severity] += 1;
    byRule[finding.rule] = (byRule[finding.rule] ?? 0) + 1;
  }
  return { items: scoped.filter((finding) => matches(finding, filter)).sort(order), counts, byRule };
}

/** Findings as a list shows them (#264): one about a device's SNMP names the credential to replace, to an administrator. */
export function findingsWithCredentials(db: Database, items: CryptoFinding[], admin: boolean) {
  return withCredentials(db, items, (item) => (item.target.kind === "device" ? (item.device?.id ?? null) : null), admin);
}

/**
 * Each device's crypto in a few words (#127), for tags on NerdGram diagrams: the worst severity of the
 * findings about it (ok: NerdPoll holds crypto for it and found nothing), and pqReady: every endpoint
 * of it whose key exchange NerdPoll read offers a post-quantum one. A certificate finding counts for
 * each device that sends the certificate, and an accepted finding for none. Devices NerdPoll holds no crypto for are left out.
 */
export function deviceCrypto(
  db: Database,
  store: CryptoStore,
  networkIds: number[],
  options: FindingOptions,
): Map<number, { worst: FindingSeverity | "ok"; pqReady: boolean }> {
  const out = new Map<number, { worst: FindingSeverity | "ok"; pqReady: boolean; read: number; pq: number }>();
  const entry = (id: number) => {
    let found = out.get(id);
    if (!found) out.set(id, (found = { worst: "ok", pqReady: false, read: 0, pq: 0 }));
    return found;
  };
  const rank = (severity: FindingSeverity | "ok") => (severity === "ok" ? SEVERITIES.length : SEVERITIES.indexOf(severity));
  const bump = (id: number, severity: FindingSeverity) => {
    const found = entry(id);
    if (rank(severity) < rank(found.worst)) found.worst = severity;
  };
  for (const networkId of networkIds) {
    for (const endpoint of store.endpoints({ networkId }, 0, 1_000_000).items) {
      if (!endpoint.device) continue;
      const found = entry(endpoint.device.id);
      const tlsRead = endpoint.tls && endpoint.negotiated !== null;
      const sshRead = endpoint.ssh && endpoint.sshAlgorithms !== null;
      const ikeRead = endpoint.ike !== null && endpoint.ike.chosen !== null;
      if (!tlsRead && !sshRead && !ikeRead) continue;
      found.read += 1;
      const pq = (tlsRead && endpoint.groups.some((group) => group.postQuantum)) || (sshRead && endpoint.sshPostQuantum) || (ikeRead && endpoint.ike!.postQuantum);
      if (pq) found.pq += 1;
    }
    const senders = new Map<number, number[]>();
    for (const item of db.all<{ certificate_id: number; device_id: number }>(
      `SELECT DISTINCT ec.certificate_id, d.id AS device_id FROM crypto_endpoint_certificates ec
         JOIN crypto_endpoints e ON e.id = ec.endpoint_id
         JOIN devices d ON d.id = ${ownerSql("e.address", "e.network_id")}
        WHERE e.network_id = ?`,
      [networkId],
    )) {
      senders.set(item.certificate_id, [...(senders.get(item.certificate_id) ?? []), item.device_id]);
    }
    for (const finding of cryptoFindings(db, store, { networkId }, options).items) {
      if (finding.device) bump(finding.device.id, finding.severity);
      else if (finding.target.kind === "certificate") for (const id of senders.get(finding.target.certificateId) ?? []) bump(id, finding.severity);
    }
  }
  return new Map([...out].map(([id, found]) => [id, { worst: found.worst, pqReady: found.read > 0 && found.pq === found.read }]));
}
