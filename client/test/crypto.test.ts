import { describe, expect, it } from "vitest";
import {
  chosenList,
  ikeTone,
  ikeVersionTone,
  isPostQuantumKe,
  v1Text,
  v1Tone,
  expiryText,
  expiryTone,
  hostKeyText,
  hostKeyTone,
  isPostQuantumKex,
  keyText,
  keyTone,
  place,
  sanText,
  scanEstimate,
  tierTitle,
  shortFingerprint,
  signatureText,
  signatureTone,
  sshKexSummary,
  starttlsOf,
  trustOf,
  versionLabel,
  versionTone,
} from "../src/lib/crypto";

const DAY = 86_400_000;

describe("crypto inventory helpers", () => {
  it("names DTLS versions and marks DTLS 1.0 deprecated, and marks a UDP endpoint's place (#93)", () => {
    expect(["DTLSv1.3", "DTLSv1.2", "DTLSv1"].map(versionLabel)).toEqual(["DTLS 1.3", "DTLS 1.2", "DTLS 1.0"]);
    expect(["DTLSv1.3", "DTLSv1.2", "DTLSv1"].map(versionTone)).toEqual(["ok", "", "bad"]);
    expect(place("192.0.2.254", 4433, "udp")).toBe("192.0.2.254:4433/udp");
    expect(place("2001:db8::1", 500, "udp")).toBe("[2001:db8::1]:500/udp");
    expect(place("192.0.2.254", 4433, "tcp")).toBe("192.0.2.254:4433");
  });

  it("reads IKE transforms as the findings do: DES, 3DES, MD5, SHA-1, and weak MODP groups are weak; ML-KEM is post-quantum (#93)", () => {
    expect(["DES", "3DES", "AES-CBC-256", "AES-GCM-16-256", "HMAC-SHA1", "HMAC-SHA1-96", "HMAC-MD5", "SHA1", "HMAC-SHA2-256", "MODP-768 (1)", "MODP-1024 (2)", "MODP-1536 (5)", "MODP-2048 (14)", "Curve25519 (31)"].map(ikeTone)).toEqual([
      "bad", "bad", "", "", "bad", "bad", "bad", "bad", "", "bad", "bad", "bad", "", "",
    ]);
    expect(["ML-KEM-768 (36)", "ML-KEM-1024 (37)", "Curve25519 (31)", "MODP-2048 (14)"].map(isPostQuantumKe)).toEqual([true, true, false, false]);
    expect(ikeVersionTone("IKEv2")).toBe("ok");
    expect(ikeVersionTone("IKEv1")).toBe("bad");
    const weak = { encr: "DES", hash: "MD5", group: "MODP-768 (1)", auth: "pre-shared key" };
    expect(v1Text(weak)).toBe("DES, MD5, MODP-768 (1), pre-shared key");
    expect(v1Tone(weak)).toBe("bad");
    expect(v1Tone({ encr: "AES-CBC-256", hash: "SHA2-256", group: "MODP-2048 (14)", auth: "pre-shared key" })).toBe("");
    const ike = {
      versions: ["IKEv2" as const],
      natT: false,
      chosen: { encr: "AES-GCM-16-256", prf: "HMAC-SHA2-512", integ: "", ke: "Curve25519 (31)", addke: ["ML-KEM-768 (36)"] },
      accepted: { encr: [], prf: [], integ: [], ke: [], addke: [] },
      enumerated: true,
      incomplete: false,
      v1: null,
      postQuantum: true,
      notes: [],
    };
    // An AEAD cipher has no integrity transform: none is listed.
    expect(chosenList(ike)).toEqual(["AES-GCM-16-256", "HMAC-SHA2-512", "Curve25519 (31)", "ML-KEM-768 (36)"]);
    expect(chosenList({ ...ike, chosen: null })).toEqual([]);
  });

  it("names TLS versions and marks the deprecated ones", () => {
    expect(versionLabel("TLSv1")).toBe("TLS 1.0");
    expect(versionLabel("TLSv1.3")).toBe("TLS 1.3");
    expect(versionLabel("SSLv3")).toBe("SSL 3.0");
    expect(versionTone("SSLv3")).toBe("bad");
    expect(versionTone("TLSv1.3")).toBe("ok");
    expect(versionTone("TLSv1.2")).toBe("");
    expect(versionTone("TLSv1.1")).toBe("bad");
    expect(versionTone("TLSv1")).toBe("bad");
  });

  it("describes keys, and calls RSA under 2048 bits weak", () => {
    expect(keyText({ keyType: "EC", keyBits: 256, keyCurve: "P-256" })).toBe("EC P-256");
    expect(keyText({ keyType: "RSA", keyBits: 2048, keyCurve: "" })).toBe("RSA 2048");
    expect(keyText({ keyType: "Ed25519", keyBits: null, keyCurve: "" })).toBe("Ed25519");
    expect(keyText({ keyType: "", keyBits: null, keyCurve: "" })).toBe("Unknown");
    expect(keyTone({ keyType: "RSA", keyBits: 1024 })).toBe("bad");
    expect(keyTone({ keyType: "RSA", keyBits: 2048 })).toBe("");
    expect(keyTone({ keyType: "EC", keyBits: 256 })).toBe("");
  });

  it("reads signature algorithms, and calls SHA-1 and MD5 weak", () => {
    expect(signatureText("sha256WithRSAEncryption")).toBe("SHA-256 with RSA");
    expect(signatureText("sha1WithRSAEncryption")).toBe("SHA-1 with RSA");
    expect(signatureText("ecdsa-with-SHA384")).toBe("ECDSA with SHA-384");
    expect(signatureText("ED25519")).toBe("Ed25519");
    expect(signatureText("")).toBe("—");
    expect(signatureTone("sha1WithRSAEncryption")).toBe("bad");
    expect(signatureTone("md5WithRSAEncryption")).toBe("bad");
    expect(signatureTone("sha256WithRSAEncryption")).toBe("");
  });

  it("says how far off an expiry is", () => {
    const now = Date.parse("2026-06-01T00:00:00Z");
    expect(expiryText(new Date(now - 3 * DAY).toISOString(), now)).toBe("Expired 3 days ago");
    expect(expiryText(new Date(now - 1 * DAY).toISOString(), now)).toBe("Expired 1 day ago");
    expect(expiryText(new Date(now + 20 * DAY).toISOString(), now)).toBe("Expires in 20 days");
    expect(expiryText("2027-12-22T00:00:00.000Z", now)).toBe("Expires 2027-12-22");
    expect(expiryTone(new Date(now - DAY).toISOString(), now)).toBe("bad");
    expect(expiryTone(new Date(now + 20 * DAY).toISOString(), now)).toBe("warn");
    expect(expiryTone(new Date(now + 200 * DAY).toISOString(), now)).toBe("");
  });

  it("puts the trust check in words", () => {
    const base = { tls: true, negotiated: { version: "TLSv1.3", suite: "TLS_AES_128_GCM_SHA256", group: "X25519" }, trusted: true, trustError: "", nameMatches: true };
    expect(trustOf(base).label).toBe("Verifies");
    expect(trustOf({ ...base, nameMatches: false }).label).toBe("Name differs");
    expect(trustOf({ ...base, trusted: false, trustError: "DEPTH_ZERO_SELF_SIGNED_CERT" })).toMatchObject({ label: "Self-signed", tone: "warn" });
    expect(trustOf({ ...base, trusted: false, trustError: "CERT_HAS_EXPIRED" })).toMatchObject({ label: "Expired", tone: "bad" });
    expect(trustOf({ ...base, trusted: false, trustError: "SOMETHING_ELSE" })).toMatchObject({ label: "Not trusted", detail: "SOMETHING_ELSE" });
    expect(trustOf({ ...base, negotiated: null }).label).toBe("Handshake refused");
    // A legacy-only server (#91): a modern client is refused, but a hand-built ClientHello found what it takes.
    expect(trustOf({ ...base, negotiated: null, tlsVersions: ["TLSv1", "SSLv3"] })).toMatchObject({ label: "Legacy only", tone: "bad" });
    expect(trustOf({ ...base, tls: false }).label).toBe("—");
  });

  it("writes an IPv6 address with its port in brackets, and estimates a scan's length", () => {
    expect(place("192.0.2.1", 443)).toBe("192.0.2.1:443");
    expect(place("2001:db8::1", 443)).toBe("[2001:db8::1]:443");
    expect(scanEstimate(120, 20)).toBe("about 6 s");
    expect(scanEstimate(15240, 20)).toBe("about 13 min");
    expect(scanEstimate(15240 * 16, 20)).toBe("about 3.4 h");
    // All ports of a /24 at 100 a second (#92): hours up to three days, then days.
    expect(scanEstimate(254 * 65535, 100)).toBe("about 46.2 h");
    expect(scanEstimate(254 * 65535, 20)).toBe("about 9.6 days");
    expect(["default", "extended", "custom", "all"].map((tier) => tierTitle(tier as "default"))).toEqual(["Default", "Extended", "Custom", "All ports"]);
  });

  it("shows a subject alternative name without its DNS: or IP: prefix", () => {
    expect(sanText("DNS:fw1.example.com")).toBe("fw1.example.com");
    expect(sanText("IP:192.0.2.1")).toBe("192.0.2.1");
    expect(sanText("email:noc@example.com")).toBe("email:noc@example.com");
  });

  it("names SSH host keys, calls DSA and short RSA weak, and marks post-quantum key exchange", () => {
    expect(hostKeyText({ type: "ssh-ed25519", bits: 256, curve: "" })).toBe("Ed25519");
    expect(hostKeyText({ type: "ecdsa-sha2-nistp384", bits: 384, curve: "P-384" })).toBe("ECDSA P-384");
    expect(hostKeyText({ type: "ssh-rsa", bits: 3072, curve: "" })).toBe("RSA 3072");
    expect(hostKeyText({ type: "ssh-dss", bits: 1024, curve: "" })).toBe("DSA 1024");
    expect(hostKeyTone({ type: "ssh-rsa", bits: 1024 })).toBe("bad");
    expect(hostKeyTone({ type: "ssh-rsa", bits: 2048 })).toBe("");
    expect(hostKeyTone({ type: "ssh-dss", bits: 1024 })).toBe("bad");
    expect(hostKeyTone({ type: "ssh-ed25519", bits: 256 })).toBe("");
    expect(isPostQuantumKex("mlkem768x25519-sha256")).toBe(true);
    expect(isPostQuantumKex("sntrup761x25519-sha512@openssh.com")).toBe(true);
    expect(isPostQuantumKex("curve25519-sha256")).toBe(false);
    expect(shortFingerprint("SHA256:+MhfuyPGwv3lv4Gu+qk2GL4AQTupptcIhWVEjDZCar4")).toBe("SHA256:+MhfuyPGwv3l…");
    const algorithms = { kex: ["curve25519-sha256"], hostKey: [], ciphers: [], macs: [], compression: [] };
    expect(sshKexSummary({ sshAlgorithms: null, sshPostQuantum: false })).toEqual({ label: "Not read", tone: "" });
    expect(sshKexSummary({ sshAlgorithms: algorithms, sshPostQuantum: true })).toEqual({ label: "Post-quantum", tone: "pq" });
    expect(sshKexSummary({ sshAlgorithms: algorithms, sshPostQuantum: false })).toEqual({ label: "Classical only", tone: "" });
  });

  it("says what STARTTLS did on a port, and that plain text is bad", () => {
    expect(starttlsOf(null)).toBeNull();
    const base = { protocol: "smtp", label: "SMTP", detail: "", sent: ["EHLO nerdpoll-crypto.invalid", "STARTTLS"] };
    expect(starttlsOf({ ...base, status: "upgraded" })).toMatchObject({ label: "STARTTLS · SMTP", tone: "ok" });
    expect(starttlsOf({ ...base, status: "notOffered", detail: "Its EHLO reply lists no STARTTLS" })).toEqual({
      label: "Plain text · SMTP",
      tone: "bad",
      detail: "Its EHLO reply lists no STARTTLS. Everything on this port, passwords included, travels in plain text.",
    });
    expect(starttlsOf({ ...base, protocol: "pop3", label: "POP3", status: "refused", detail: "TLS is turned off" })).toEqual({
      label: "Plain text · POP3",
      tone: "bad",
      detail: "It offers STARTTLS but refused it: TLS is turned off. Everything on this port travels in plain text.",
    });
    // Without TLS, RDP is not plain text: Standard RDP Security uses RC4, and does not authenticate the server.
    const rdp = { protocol: "rdp", label: "RDP", sent: [], detail: "It allows only standard RDP security, which uses no TLS (SSL_NOT_ALLOWED_BY_SERVER)" };
    expect(starttlsOf({ ...rdp, status: "notOffered" })).toEqual({
      label: "No TLS · RDP",
      tone: "bad",
      detail: "It allows only standard RDP security, which uses no TLS (SSL_NOT_ALLOWED_BY_SERVER). Standard RDP Security encrypts with RC4 and does not prove the server is who it says.",
    });
    expect(starttlsOf({ ...rdp, status: "upgraded", detail: "" })).toMatchObject({ label: "TLS · RDP", tone: "ok" });
  });
});
