import type { CryptoCertificate, CryptoEndpoint, CryptoPortTier, IkeFound, IkeV1Chosen, SshHostKey, Transport } from "./types";

/** How the crypto inventory (#88) says things, in one place for its page and the device card. */

export type Tone = "ok" | "warn" | "bad" | "accent" | "";

const DAY = 86_400_000;

export const TLS_VERSIONS = ["TLSv1.3", "TLSv1.2", "TLSv1.1", "TLSv1"] as const;
/** With SSL 3.0, which only a hand-built ClientHello can offer (#91). */
export const ALL_VERSIONS = [...TLS_VERSIONS, "SSLv3"] as const;

/** DTLS, TLS over UDP (#93): 1.3 (RFC 9147), 1.2 (RFC 6347), and 1.0, deprecated with TLS 1.1 (RFC 8996). */
export const DTLS_VERSIONS = ["DTLSv1.3", "DTLSv1.2", "DTLSv1"] as const;

/** QUIC (#332) always carries TLS 1.3. */
export const QUIC_TLS_VERSIONS = ["TLSv1.3"] as const;

/** QUICv1 → QUIC 1. */
export function quicLabel(version: string): string {
  return version.replace(/^QUICv/, "QUIC ");
}

/** TLSv1 → TLS 1.0, TLSv1.3 → TLS 1.3, SSLv3 → SSL 3.0, DTLSv1 → DTLS 1.0, DTLSv1.2 → DTLS 1.2. */
export function versionLabel(version: string): string {
  if (version === "SSLv3") return "SSL 3.0";
  if (version === "DTLSv1") return "DTLS 1.0";
  if (version.startsWith("DTLSv")) return version.replace(/^DTLSv/, "DTLS ");
  return version === "TLSv1" ? "TLS 1.0" : version.replace(/^TLSv/, "TLS ");
}

/** TLS and DTLS 1.3 are good, 1.2 is fine, TLS 1.1 and 1.0 and DTLS 1.0 are deprecated (RFC 8996), SSL 3.0 is broken (RFC 7568). */
export function versionTone(version: string): Tone {
  if (version === "TLSv1.3" || version === "DTLSv1.3") return "ok";
  if (version === "TLSv1.2" || version === "DTLSv1.2") return "";
  return "bad";
}

/** "EC P-256", "RSA 2048", "Ed25519". */
export function keyText(cert: Pick<CryptoCertificate, "keyType" | "keyBits" | "keyCurve">): string {
  if (cert.keyCurve) return `${cert.keyType} ${cert.keyCurve}`;
  if (cert.keyType === "RSA" || cert.keyType === "RSA-PSS" || cert.keyType === "DSA") return cert.keyBits ? `${cert.keyType} ${cert.keyBits}` : cert.keyType;
  return cert.keyType || "Unknown";
}

/** RSA or DSA under 2048 bits is weak (NIST SP 800-131A). */
export function keyTone(cert: Pick<CryptoCertificate, "keyType" | "keyBits">): Tone {
  if ((cert.keyType === "RSA" || cert.keyType === "RSA-PSS" || cert.keyType === "DSA") && cert.keyBits !== null && cert.keyBits < 2048) return "bad";
  return "";
}

/** A signature made with SHA-1 or MD5 is weak. */
export function signatureTone(algorithm: string): Tone {
  return /sha1|md5|md2/i.test(algorithm) ? "bad" : "";
}

/** "sha256WithRSAEncryption" → "SHA-256 with RSA", "ecdsa-with-SHA384" → "ECDSA with SHA-384". */
export function signatureText(algorithm: string): string {
  const rsa = /^(sha\d+|md5)WithRSA(?:Encryption)?$/i.exec(algorithm);
  if (rsa) return `${hashName(rsa[1]!)} with RSA`;
  const ecdsa = /^ecdsa-with-(SHA\d+)$/i.exec(algorithm);
  if (ecdsa) return `ECDSA with ${hashName(ecdsa[1]!)}`;
  if (/^ED25519$/i.test(algorithm)) return "Ed25519";
  if (/^ED448$/i.test(algorithm)) return "Ed448";
  if (/rsassaPss/i.test(algorithm)) return "RSA-PSS";
  return algorithm || "—";
}

function hashName(text: string): string {
  const lower = text.toLowerCase();
  if (lower === "md5") return "MD5";
  return `SHA-${lower.replace(/^sha/, "") === "1" ? "1" : lower.replace(/^sha/, "")}`;
}

export function expiryTone(notAfter: string, now = Date.now()): Tone {
  const at = Date.parse(notAfter);
  if (at < now) return "bad";
  if (at < now + 30 * DAY) return "warn";
  return "";
}

/** "Expired 30 days ago", "Expires in 20 days", "Expires 2027-12-22". */
export function expiryText(notAfter: string, now = Date.now()): string {
  const at = Date.parse(notAfter);
  const days = Math.round((at - now) / DAY);
  if (at < now) return days === 0 ? "Expired today" : `Expired ${-days} day${days === -1 ? "" : "s"} ago`;
  if (days <= 90) return days === 0 ? "Expires today" : `Expires in ${days} day${days === 1 ? "" : "s"}`;
  return `Expires ${notAfter.slice(0, 10)}`;
}

/** What the trust check says, in words, and how it reads. */
export function trustOf(
  endpoint: Pick<CryptoEndpoint, "tls" | "negotiated" | "trusted" | "trustError" | "nameMatches"> & { tlsVersions?: string[]; certificate?: CryptoEndpoint["certificate"] },
): { label: string; tone: Tone; detail: string } {
  if (!endpoint.tls) return { label: "—", tone: "", detail: "" };
  if (!endpoint.negotiated && endpoint.tlsVersions?.length) {
    return { label: "Legacy only", tone: "bad", detail: `A modern client is refused; only a ClientHello for SSL 3.0 or legacy suites got an answer.${endpoint.certificate ? "" : " No certificate came with it."}` };
  }
  if (!endpoint.negotiated) return { label: "Handshake refused", tone: "", detail: "The server refused every handshake NerdPoll offered." };
  if (endpoint.trusted) {
    return endpoint.nameMatches
      ? { label: "Verifies", tone: "ok", detail: "The chain verifies to a trusted CA, and the certificate names this host." }
      : { label: "Name differs", tone: "warn", detail: "The chain verifies to a trusted CA, but the certificate does not name this address or device." };
  }
  const reasons: Record<string, { label: string; tone: Tone; detail: string }> = {
    CERT_HAS_EXPIRED: { label: "Expired", tone: "bad", detail: "The certificate has expired." },
    CERT_NOT_YET_VALID: { label: "Not yet valid", tone: "bad", detail: "The certificate's validity starts in the future." },
    DEPTH_ZERO_SELF_SIGNED_CERT: { label: "Self-signed", tone: "warn", detail: "The server's certificate signs itself." },
    SELF_SIGNED_CERT_IN_CHAIN: { label: "Unknown CA", tone: "warn", detail: "The chain ends at a CA that is not in the trusted store, such as a company's own CA." },
    UNABLE_TO_GET_ISSUER_CERT_LOCALLY: { label: "Unknown CA", tone: "warn", detail: "The issuer is not in the trusted store, and the server did not send it." },
    UNABLE_TO_VERIFY_LEAF_SIGNATURE: { label: "Unknown CA", tone: "warn", detail: "The server sent only its own certificate, and its issuer is not in the trusted store." },
  };
  const known = reasons[endpoint.trustError];
  if (known) return { ...known, detail: `${known.detail} (${endpoint.trustError})` };
  return { label: "Not trusted", tone: "bad", detail: endpoint.trustError || "The chain does not verify." };
}

/** What STARTTLS did on a port, in words: the pill's text and tone, and a sentence for the details. */
export function starttlsOf(starttls: CryptoEndpoint["starttls"]): { label: string; tone: Tone; detail: string } | null {
  if (!starttls) return null;
  if (starttls.protocol === "rdp") {
    // RDP asks for TLS in its own first message; without it, Standard RDP Security uses RC4 and does not authenticate the server.
    if (starttls.status === "upgraded") return { label: "TLS · RDP", tone: "ok", detail: "It chose TLS in its first answer, before anything else was sent." };
    return {
      label: "No TLS · RDP",
      tone: "bad",
      detail: `${starttls.detail || "It does not take TLS"}. Standard RDP Security encrypts with RC4 and does not prove the server is who it says.`,
    };
  }
  if (starttls.status === "upgraded") {
    return { label: `STARTTLS · ${starttls.label}`, tone: "ok", detail: `It took STARTTLS: ${starttls.label} switched to TLS before anything else was sent.${starttls.detail ? ` ${starttls.detail}.` : ""}` };
  }
  if (starttls.status === "refused") {
    return { label: `Plain text · ${starttls.label}`, tone: "bad", detail: `It offers STARTTLS but refused it${starttls.detail ? `: ${starttls.detail}` : ""}. Everything on this port travels in plain text.` };
  }
  return { label: `Plain text · ${starttls.label}`, tone: "bad", detail: `${starttls.detail || "It does not offer STARTTLS"}. Everything on this port${starttls.protocol === "mysql" ? "" : ", passwords included,"} travels in plain text.` };
}

export function pillClass(tone: Tone): string {
  return tone ? `pill pill-${tone}` : "pill";
}

/** A subject alternative name as a reader wants it: the name or address, without "DNS:" or "IP:". Other kinds keep theirs. */
export function sanText(san: string): string {
  return san.replace(/^(DNS|IP):/, "");
}

/** An address and port as a URL writes it: [2001:db8::1]:443, and 192.0.2.254:500/udp for IKE, DTLS (#93), and QUIC (#332). */
export function place(address: string, port: number, transport: Transport = "tcp"): string {
  return `${address.includes(":") ? `[${address}]` : address}:${port}${transport === "udp" ? "/udp" : ""}`;
}

// --- IKE (#93) -------------------------------------------------------------------

/** The IANA number at the end of a key exchange's name: "MODP-2048 (14)" → 14. */
function keId(name: string): number | null {
  const match = /\((\d+)\)$/.exec(name);
  return match ? Number(match[1]) : null;
}

/** ML-KEM (FIPS 203), as IKEv2 names it: ML-KEM-512, -768, -1024 (35 to 37). */
export function isPostQuantumKe(name: string): boolean {
  const id = keId(name);
  return id !== null ? id >= 35 && id <= 37 : /ML-KEM/i.test(name);
}

/**
 * How an IKE transform reads, as the findings do (RFC 8247): DES and 3DES, MD5 and SHA-1, and MODP groups
 * under 2048 bits or with small subgroups are weak.
 */
export function ikeTone(name: string): Tone {
  if (/^(DES|DES-IV64|3DES|NULL)(-|$)/.test(name)) return "bad";
  if (/MD5|SHA1/.test(name)) return "bad";
  const id = keId(name);
  if (id !== null && [1, 2, 5, 22, 23, 24].includes(id)) return "bad";
  return "";
}

/** An IKEv1 transform in words: "3DES, SHA1, MODP-1024 (2), pre-shared key". */
export function v1Text(chosen: IkeV1Chosen): string {
  return [chosen.encr, chosen.hash, chosen.group, chosen.auth].join(", ");
}

export function v1Tone(chosen: IkeV1Chosen): Tone {
  return ikeTone(chosen.encr) || ikeTone(chosen.hash) || ikeTone(chosen.group);
}

/** IKEv2 only is current; a gateway that still takes IKEv1 (RFC 9395 deprecates it) reads as weak. */
export function ikeVersionTone(version: string): Tone {
  return version === "IKEv2" ? "ok" : "bad";
}

/** The chosen proposal's transforms, in order: encryption, PRF, integrity (none with AEAD), key exchange, then additional ones. */
export function chosenList(ike: IkeFound): string[] {
  if (!ike.chosen) return [];
  return [ike.chosen.encr, ike.chosen.prf, ike.chosen.integ, ike.chosen.ke, ...ike.chosen.addke].filter(Boolean);
}

/** The time a crypto scan of `addresses` takes at least: every port of each, paced at the rate. */
/** A port tier's name, as Networks and Crypto inventory show it (#92). */
export function tierTitle(tier: CryptoPortTier): string {
  return { default: "Default", extended: "Extended", custom: "Custom", all: "All ports" }[tier];
}

export function scanEstimate(connections: number, perSecond: number): string {
  const seconds = Math.ceil(connections / Math.max(1, perSecond));
  if (seconds < 90) return `about ${seconds} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `about ${minutes} min`;
  const hours = minutes / 60;
  if (hours < 72) return `about ${Math.round(hours * 10) / 10} h`;
  return `about ${Math.round((hours / 24) * 10) / 10} days`;
}

// --- SSH (#89) -------------------------------------------------------------------

/** ssh-ed25519 → Ed25519, ecdsa-sha2-nistp384 → ECDSA P-384, ssh-rsa with 3072 bits → RSA 3072. */
export function hostKeyText(key: Pick<SshHostKey, "type" | "bits" | "curve">): string {
  if (key.type === "ssh-ed25519") return "Ed25519";
  if (key.type === "ssh-ed448") return "Ed448";
  if (key.type.startsWith("ecdsa-sha2-")) return `ECDSA ${key.curve || key.type.replace("ecdsa-sha2-", "")}`;
  if (key.type === "ssh-rsa") return key.bits ? `RSA ${key.bits}` : "RSA";
  if (key.type === "ssh-dss") return key.bits ? `DSA ${key.bits}` : "DSA";
  return key.type;
}

/** DSA, and RSA under 2048 bits, are weak host keys (NIST SP 800-131A; OpenSSH dropped DSA in 9.8). */
export function hostKeyTone(key: Pick<SshHostKey, "type" | "bits">): Tone {
  if (key.type === "ssh-dss") return "bad";
  if (key.type === "ssh-rsa" && key.bits !== null && key.bits < 2048) return "bad";
  return "";
}

/** ML-KEM or Streamlined NTRU Prime hybrids, as the server names them. */
export function isPostQuantumKex(name: string): boolean {
  return /mlkem|sntrup/i.test(name);
}

/** A fingerprint short enough for a table: SHA256: and its first 12 characters. */
export function shortFingerprint(fingerprint: string): string {
  return fingerprint.length > 19 ? `${fingerprint.slice(0, 19)}…` : fingerprint;
}

/** What an SSH endpoint's key exchange offers, in words. */
export function sshKexSummary(endpoint: Pick<CryptoEndpoint, "sshAlgorithms" | "sshPostQuantum">): { label: string; tone: Tone | "pq" } {
  if (!endpoint.sshAlgorithms) return { label: "Not read", tone: "" };
  if (endpoint.sshPostQuantum) return { label: "Post-quantum", tone: "pq" };
  return { label: "Classical only", tone: "" };
}
