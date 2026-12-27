// Reading and checking what an administrator uploads for HTTPS (#219).
import { createCipheriv, createHash, createPrivateKey, generateKeyPairSync, X509Certificate } from "node:crypto";
import { describe, expect, it } from "vitest";
import { covers, readAuthorities, readUpload, type Upload } from "../src/https/material.js";
import { tryHandshake } from "../src/https/handshake.js";
import { rc4 } from "../src/https/pbe.js";
import { Pkcs12Error, readPkcs12 } from "../src/https/pkcs12.js";
import { rc2CbcDecrypt } from "../src/https/rc2.js";
import { explicit, integer, oid, octets, seq, set, tlv } from "../src/security/der.js";
import { children, DerError, octetsOf, readDer } from "../src/security/derRead.js";
import { makeCertificate, type CertificateOptions } from "./certs.js";
import { makePfx } from "./pfx.js";

/** A certificate alone, no key, exported by OpenSSL with "40-bit RC2", as older Windows and macOS exports have it. The password is placeholder. */
const RC2_P12 = Buffer.from("MIICXAIBAzCCAiIGCSqGSIb3DQEHAaCCAhMEggIPMIICCzCCAgcGCSqGSIb3DQEHBqCCAfgwggH0AgEAMIIB7QYJKoZIhvcNAQcBMBwGCiqGSIb3DQEMAQYwDgQIc7z0F/e18pMCAggAgIIBwMPDOY1yiwL3/DSXaYCRUKblPEqtFYp1gFEBmcmazhkMG1oXol6F8jGbysP/SvTRC5qwzekQM/EcZepVzYUgcVGC0AkX4L8KZ6YKOCBAuIwEDpBhJl05KUj3V5YitSr7NhcpZ1DMo6Qz0evqb8X7Q31KFlcljpRQga+R+IAV0rvQvAF1ml5cVP8eKvGslh8cFYM6ZPyEHWXBCmNdFyIxB1a2gDXPGUwWat8lt7tiJ3H4tBKF8i/uNmyiHgYgAqj0vylUY4EEtsKQfp5ddN6kl/fzCftKS1c1PxG514mLir1a6AYYfSdZ8g2aMLsqsEugLeJhTVNZJYCF9Gw7KRE6pUUu6xsRTCzG39e4tD15zMb47WZKOCSbyQj84fY12dHWtKc1RxsXxsPRZUzQLqp0KkoxeLIsHs6NNgNSkonxAluLYbRhi5SuTv/yQkpvVLKVBZgl5Hd59EOr2eufPFJ1wE4jsWC3uNELVvDlSjuF8vrMAEYqJLqgubC6ThncznaYo3WJcuVxE1++zqoPBQO3gxr9lvP+qN7k2vYSbJM+DVlMvs13DCs0HTUTD6+GB6gxwgTB7jkT50ch9VBZ0WYiEyMwMTAhMAkGBSsOAwIaBQAEFPW3ndCCOsB0b3TXZIe0vkGyb5oFBAjm6Ph9/qqIvAICCAA=", "base64");
const DAY = 86_400_000;
const PASSWORD = "Placeholder-Pfx-1";
const from = (days: number) => new Date(Date.now() + days * DAY);

const ca = makeCertificate({ commonName: "Example Root CA", isCa: true });
const other = makeCertificate({ commonName: "Other CA", isCa: true });
const middle = makeCertificate({ commonName: "Example Issuing CA", isCa: true, issuer: ca });
const leaf = (options: Partial<CertificateOptions> = {}) => makeCertificate({ commonName: "nerdpoll.example.com", dnsNames: ["nerdpoll.example.com", "localhost"], ipAddresses: ["192.0.2.10", "2001:db8::10"], usage: "server", issuer: ca, ...options });
const good = leaf();
const pem = (...parts: string[]) => Buffer.from(parts.join("\n"));
const read = (upload: Upload, host = "nerdpoll.example.com") => readUpload(upload, { host });
const texts = (upload: Upload, host?: string) => read(upload, host).problems.map((problem) => `${problem.field}: ${problem.text}`);

describe("DER and BER", () => {
  it("reads indefinite lengths and an octet string in pieces, and refuses what ends early or nests without end", () => {
    const pieces = Buffer.concat([Buffer.from([0x24, 0x80]), octets(Buffer.from("ab")), octets(Buffer.from("cd")), Buffer.from([0, 0])]);
    expect(octetsOf(readDer(pieces)).toString()).toBe("abcd");
    const file = Buffer.concat([Buffer.from([0x30, 0x80]), pieces, oid("1.2.3"), Buffer.from([0, 0])]);
    expect(children(readDer(file))).toHaveLength(2);
    for (const bad of [Buffer.alloc(0), Buffer.from([0x30]), Buffer.from([0x30, 0x05, 0x01]), Buffer.from([0x30, 0x84, 0xff, 0xff, 0xff, 0xff]), Buffer.from([0x30, 0x80, 0x01]), Buffer.from([0x04, 0x80, 0, 0]), Buffer.alloc(4000, Buffer.from([0x30, 0x80]))]) {
      expect(() => readDer(bad)).toThrow(DerError);
    }
  });
});

describe("RC2", () => {
  it("decrypts the examples of RFC 2268", () => {
    const examples: [string, number, string, string][] = [
      ["0000000000000000", 63, "0000000000000000", "ebb773f993278eff"],
      ["ffffffffffffffff", 64, "ffffffffffffffff", "278b27e42e2f0d49"],
      ["3000000000000000", 64, "1000000000000001", "30649edf9be7d2c2"],
      ["88", 64, "0000000000000000", "61a8a244adacccf0"],
      ["88bca90e90875a", 64, "0000000000000000", "6ccf4308974c267f"],
      ["88bca90e90875a7f0f79c384627bafb2", 64, "0000000000000000", "1a807d272bbe5db1"],
      ["88bca90e90875a7f0f79c384627bafb2", 128, "0000000000000000", "2269552ab0f85ca6"],
      ["88bca90e90875a7f0f79c384627bafb216f80a6f85920584c42fceb0be255daf1e", 129, "0000000000000000", "5b78d3a43dfff1f1"],
    ];
    for (const [key, effective, plain, cipher] of examples) {
      expect(rc2CbcDecrypt(Buffer.from(cipher, "hex"), Buffer.from(key, "hex"), Buffer.alloc(8), effective)?.toString("hex")).toBe(plain);
    }
    expect(rc2CbcDecrypt(Buffer.alloc(7), Buffer.alloc(8), Buffer.alloc(8), 64)).toBeNull();
  });
});

describe("PKCS #12", () => {
  it("gives the key and every certificate, with AES and with 3DES", () => {
    for (const how of ["aes", "3des"] as const) {
      const found = readPkcs12(makePfx({ identity: good, also: [ca], password: PASSWORD, how }), PASSWORD);
      expect(found.keys.map((key) => key.export({ type: "pkcs8", format: "pem" }))).toEqual([good.key]);
      expect(found.certificates.map((der) => new X509Certificate(der).fingerprint256)).toEqual([good.fingerprint256, ca.fingerprint256]);
    }
  });

  it("reads the RC2 encryption OpenSSL 3 no longer does", () => {
    const found = readPkcs12(RC2_P12, "placeholder");
    expect(found.keys).toEqual([]);
    expect(found.certificates.map((der) => new X509Certificate(der).subject)).toEqual(["CN=Example Root CA"]);
  });

  it("tells a wrong password from a damaged file, and never throws anything else", () => {
    const file = makePfx({ identity: good, password: PASSWORD });
    const reasonOf = (data: Buffer, password: string) => {
      try {
        readPkcs12(data, password);
        return "read";
      } catch (error) {
        return error instanceof Pkcs12Error ? error.reason : String(error);
      }
    };
    expect(reasonOf(file, "wrong")).toBe("password");
    expect(reasonOf(file, "")).toBe("password");
    expect(reasonOf(RC2_P12, "wrong")).toBe("password");
    expect(reasonOf(file.subarray(0, 200), PASSWORD)).toBe("file");
    for (let at = 0; at < file.length; at += 7) {
      const damaged = Buffer.from(file);
      damaged[at] = damaged[at]! ^ 0x55;
      expect(["read", "password", "file"]).toContain(reasonOf(damaged, PASSWORD));
    }
  });
});

describe("an upload", () => {
  it("takes a certificate, its key, and its CA as PEM", () => {
    const { problems, warnings, material, facts } = read({ certificate: pem(good.cert), key: pem(good.key), authorities: [pem(ca.cert)] });
    expect([problems, warnings]).toEqual([[], []]);
    expect(facts).toMatchObject({
      name: "nerdpoll.example.com",
      issuer: "CN=Example Root CA",
      names: ["nerdpoll.example.com", "localhost", "192.0.2.10", "2001:db8::10"],
      key: "EC P-256",
      selfSigned: false,
      publicAuthority: false,
      fingerprint: good.fingerprint256,
      chain: [{ name: "Example Root CA", fingerprint: ca.fingerprint256 }],
    });
    expect(material!.root.fingerprint256).toBe(ca.fingerprint256);
    expect(material!.intermediates).toEqual([]);
    expect(material!.authorities.map((item) => item.fingerprint256)).toEqual([ca.fingerprint256]);
  });

  it("finds the parts whichever file and order they are in, also as DER and as Windows writes text", () => {
    const issued = leaf({ issuer: middle });
    const uploads: Upload[] = [
      { certificate: pem(issued.cert, middle.cert, ca.cert, issued.key) },
      { certificate: pem(ca.cert, middle.cert, issued.cert), key: pem(issued.key) },
      { certificate: pem(issued.cert), key: pem(issued.key), authorities: [pem(ca.cert), pem(middle.cert)] },
      { certificate: issued.der, key: issued.privateKey.export({ type: "pkcs8", format: "der" }), authorities: [middle.der, ca.der] },
      { certificate: issued.der, key: issued.privateKey.export({ type: "sec1", format: "der" }) as Buffer, authorities: [middle.der, ca.der] },
      { certificate: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(issued.cert, "utf16le")]), key: pem(issued.key), authorities: [middle.der, ca.der] },
      { certificate: makePfx({ identity: issued, also: [middle, ca], password: PASSWORD }), password: PASSWORD },
      { certificate: makePfx({ identity: issued, password: PASSWORD, how: "3des" }), password: PASSWORD, authorities: [pem(ca.cert, middle.cert)] },
    ];
    for (const upload of uploads) {
      const { problems, material } = read(upload);
      expect(problems).toEqual([]);
      expect(material!.certificate.fingerprint256).toBe(issued.fingerprint256);
      expect(material!.intermediates.map((item) => item.fingerprint256)).toEqual([middle.fingerprint256]);
      expect(material!.root.fingerprint256).toBe(ca.fingerprint256);
      expect(material!.certificate.checkPrivateKey(material!.key)).toBe(true);
    }
  });

  it("opens a key with a password, and asks for it", () => {
    const locked = createPrivateKey(good.key).export({ type: "pkcs8", format: "pem", cipher: "aes-256-cbc", passphrase: PASSWORD }) as string;
    const upload = { certificate: pem(good.cert), key: pem(locked), authorities: [pem(ca.cert)] };
    expect(texts(upload)).toEqual(["password: The private key has a password. Enter it."]);
    expect(texts({ ...upload, password: "wrong" })).toEqual(["password: The password does not open the private key."]);
    expect(texts({ ...upload, password: PASSWORD })).toEqual([]);
    const der = createPrivateKey(good.key).export({ type: "pkcs8", format: "der", cipher: "aes-128-cbc", passphrase: PASSWORD }) as Buffer;
    expect(texts({ ...upload, key: der })).toEqual(["password: The private key has a password. Enter it."]);
    expect(texts({ ...upload, key: der, password: PASSWORD })).toEqual([]);
    const pfx = { certificate: makePfx({ identity: good, also: [ca], password: PASSWORD }) };
    expect(texts(pfx)).toEqual(["password: This file has a password. Enter the one it was exported with."]);
    expect(texts({ ...pfx, password: "wrong" })).toEqual(["password: The password does not open this file."]);
  });

  it("takes a self-signed certificate as its own CA", () => {
    const own = leaf({ issuer: undefined });
    const { problems, facts, material } = read({ certificate: pem(own.cert), key: pem(own.key) });
    expect(problems).toEqual([]);
    expect(facts).toMatchObject({ selfSigned: true, chain: [] });
    expect(material!.root.fingerprint256).toBe(own.fingerprint256);
  });

  it("uses a CA that is in the trust store already", () => {
    const upload = { certificate: pem(good.cert), key: pem(good.key) };
    expect(readUpload(upload, { stored: [new X509Certificate(ca.cert)] }).material!.root.fingerprint256).toBe(ca.fingerprint256);
    expect(texts(upload)).toEqual(["authorities: The certificate was signed by Example Root CA, which is not here. Upload the certificate of that CA."]);
  });

  it("says what is in the wrong place", () => {
    const authorities = [pem(ca.cert)];
    expect(texts({ certificate: pem(good.cert), authorities })).toEqual([expect.stringMatching(/^key: Upload the private key/)]);
    expect(texts({ certificate: pem(good.key), key: pem(good.key) })).toEqual([expect.stringMatching(/^certificate: This file holds a private key, not a certificate/)]);
    expect(texts({ certificate: pem(good.cert), key: pem(good.cert) })).toEqual([expect.stringMatching(/^key: This file holds a certificate, not a private key/)]);
    expect(texts({ certificate: pem(good.cert), key: pem(leaf().key), authorities })).toEqual(["key: The private key does not belong to the certificate nerdpoll.example.com. Upload the key that was made with it."]);
    expect(texts({ certificate: pem(ca.cert), key: pem(good.key), authorities: [pem(good.cert)] })).toEqual([expect.stringMatching(/^certificate: The key belongs to nerdpoll\.example\.com.*wrong way round/)]);
    expect(texts({ certificate: pem(good.cert), key: pem(good.key), authorities: [pem(ca.key)] })).toEqual([expect.stringMatching(/^authorities: This file holds a private key/), expect.stringMatching(/^authorities: The certificate was signed by/)]);
    expect(texts({ certificate: Buffer.from("hello"), key: pem(good.key) })).toEqual([expect.stringMatching(/^certificate: This file holds no certificate and no key/)]);
    expect(texts({ certificate: Buffer.alloc(0), key: pem(good.key) })).toEqual(["certificate: This file is empty."]);
    expect(texts({ certificate: pem("-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----"), key: pem(good.key) })).toEqual([expect.stringMatching(/damaged/)]);
    expect(texts({ certificate: pem("-----BEGIN CERTIFICATE REQUEST-----\nAAAA\n-----END CERTIFICATE REQUEST-----"), key: pem(good.key) })).toEqual([expect.stringMatching(/certificate request \(CSR\)/)]);
    expect(texts({ certificate: Buffer.concat([Buffer.from([0xfe, 0xed, 0xfe, 0xed]), Buffer.alloc(40)]), key: pem(good.key) })).toEqual([expect.stringMatching(/Java keystore/)]);
    expect(texts({ certificate: pem(good.cert), key: pem("-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----"), authorities })).toEqual([expect.stringMatching(/^key: This is an SSH key/)]);
    expect(texts({ certificate: pem(good.cert), key: pem(good.key), authorities: [makePfx({ identity: ca, password: PASSWORD })] })[0]).toMatch(/^authorities: This PFX file has a password/);
  });

  it("refuses a CA of the same name that did not sign it", () => {
    const twin = makeCertificate({ commonName: "Example Root CA", isCa: true });
    expect(texts({ certificate: pem(good.cert), key: pem(good.key), authorities: [pem(twin.cert)] })).toEqual([expect.stringMatching(/signed by another CA of the name Example Root CA/)]);
    expect(texts({ certificate: pem(good.cert), key: pem(good.key), authorities: [pem(other.cert)] })).toEqual([expect.stringMatching(/signed by Example Root CA, which is not here/)]);
  });

  it("refuses what no program takes, and tells what browsers alone turn down", () => {
    const judge = (options: Partial<CertificateOptions>, issuer = ca) => {
      const made = leaf({ issuer, ...options });
      const { problems, refusals } = read({ certificate: pem(made.cert), key: pem(made.key), authorities: [pem(issuer.cert)] });
      return [...problems.map((problem) => `${problem.field}: ${problem.text}`), ...refusals];
    };
    expect(judge({ notBefore: from(-20), notAfter: from(-1) })).toEqual([expect.stringMatching(/^certificate: .* expired on \d{4}-\d\d-\d\d\. Upload a new one\.$/)]);
    expect(judge({ notBefore: from(2) })).toEqual([expect.stringMatching(/^certificate: .*valid only from/)]);
    expect(judge({ notBefore: from(0.02) })).toEqual([]);
    expect(judge({ usage: "client" })).toEqual([expect.stringMatching(/^certificate: .*not for servers/)]);
    expect(judge({ usage: undefined })).toEqual([]);
    const expiredCa = makeCertificate({ commonName: "Old CA", isCa: true, notBefore: from(-20), notAfter: from(-1) });
    expect(judge({}, expiredCa)).toEqual([expect.stringMatching(/^authorities: The CA certificate Old CA expired/)]);
    // Turned down by browsers only.
    expect(judge({ dnsNames: [], ipAddresses: [] })).toEqual([expect.stringMatching(/^The certificate has no Subject Alternative Name/)]);
    expect(judge({ key: { type: "rsa", bits: 1024 } })).toEqual([expect.stringMatching(/^The RSA key has 1024 bits/)]);
    expect(judge({ key: { type: "ed25519" } })).toEqual([expect.stringMatching(/^Browsers cannot connect .*Ed25519/)]);
    expect(judge({ key: { type: "ml-dsa-65" } })).toEqual([expect.stringMatching(/^Browsers cannot connect .*ML-DSA-65/)]);
    expect(judge({ hash: "sha1" })).toEqual([expect.stringMatching(/SHA-1/)]);
  });

  it("reads PKCS #7 chains, base64 without its first line, and text with indents or a byte order mark", () => {
    const issued = leaf({ issuer: middle });
    const data = oid("1.2.840.113549.1.7.1");
    const p7b = seq(oid("1.2.840.113549.1.7.2"), explicit(0, seq(integer(Buffer.from([1])), set(), seq(data), tlv(0xa0, Buffer.concat([issued.der, middle.der, ca.der])), set())));
    const key = pem(issued.key);
    const chain = `-----BEGIN PKCS7-----\r\n${p7b.toString("base64").replace(/.{64}/g, "$&\r\n")}\r\n-----END PKCS7-----\r\n`;
    const utf16be = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(issued.cert, "utf16le").swap16()]);
    const authorities = [pem(middle.cert), pem(ca.cert)];
    const uploads: Upload[] = [
      { certificate: p7b, key },
      { certificate: pem(chain), key },
      { certificate: Buffer.from(issued.der.toString("base64")), key, authorities },
      { certificate: pem(issued.cert.replace(/^/gm, "    ")), key: pem(issued.key.replaceAll("\n", "  \r\n")), authorities },
      { certificate: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), pem("Bag Attributes: x", issued.cert)]), key, authorities },
      { certificate: utf16be, key, authorities },
      { certificate: pem(issued.cert), key, authorities: [p7b] },
      // A key in a PFX file, beside the certificate by itself.
      { certificate: pem(issued.cert), key: makePfx({ identity: issued, password: PASSWORD }), password: PASSWORD, authorities },
      { certificate: makePfx({ identity: issued, also: [middle, ca], password: "" }) },
    ];
    for (const [at, upload] of uploads.entries()) {
      const { problems, material } = read(upload);
      expect(problems, String(at)).toEqual([]);
      expect([material!.certificate, ...material!.intermediates, material!.root].map((item) => item.fingerprint256), String(at)).toEqual([issued, middle, ca].map((item) => item.fingerprint256));
    }
  });

  it("opens keys in the encryption of OpenSSL 1 that OpenSSL 3 does not: MD5 with DES", () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const iv = Buffer.from("0102030405060708", "hex");
    const secret = createHash("md5").update(PASSWORD).update(iv).digest().subarray(0, 8);
    const cipher = createCipheriv("des-ede3-cbc", Buffer.concat([secret, secret, secret]), iv);
    const body = Buffer.concat([cipher.update(privateKey.export({ type: "pkcs1", format: "der" })), cipher.final()]).toString("base64").replace(/.{64}/g, "$&\n");
    const old = pem(`-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: DES-CBC,0102030405060708\n\n${body}\n-----END RSA PRIVATE KEY-----`);
    const mismatch = [expect.stringMatching(/^key: The private key does not belong/)];
    // It is opened, and found not to belong.
    expect(texts({ certificate: pem(good.cert), key: old, password: PASSWORD, authorities: [pem(ca.cert)] })).toEqual(mismatch);
    expect(texts({ certificate: pem(good.cert), key: old, password: "wrong", authorities: [pem(ca.cert)] })).toEqual(["password: The password does not open the private key."]);
  });

  it("decrypts RC4 as RFC 6229 has it", () => {
    expect(rc4(Buffer.from("0102030405", "hex"), Buffer.alloc(16)).toString("hex")).toBe("b2396305f03dc027ccc3524a0a1118a8");
  });

  it("uses a CA in the middle when the one at the top is not here, and sends it along", async () => {
    const issued = leaf({ issuer: middle });
    const { problems, warnings, material, facts } = read({ certificate: pem(issued.cert), key: pem(issued.key), authorities: [pem(middle.cert)] });
    expect(problems).toEqual([]);
    expect(warnings).toEqual(["Example Issuing CA was signed by Example Root CA, which is not here. Computers that do not trust Example Root CA already must trust Example Issuing CA."]);
    expect(facts!.chain.map((item) => item.name)).toEqual(["Example Issuing CA"]);
    expect(material!.intermediates.map((item) => item.fingerprint256)).toEqual([middle.fingerprint256]);
    expect(await tryHandshake(material!)).toBeNull();
  });

  it("takes the later of two certificates of a CA that was renewed", () => {
    const old = makeCertificate({ commonName: "Renewed CA", isCa: true, notBefore: from(-20), notAfter: from(-1) });
    const renewed = makeCertificate({ commonName: "Renewed CA", isCa: true, privateKey: old.privateKey });
    const issued = leaf({ issuer: old });
    expect(texts({ certificate: pem(issued.cert), key: pem(issued.key), authorities: [pem(old.cert), pem(renewed.cert)] })).toEqual([]);
  });

  it("warns about what may be meant", () => {
    const warned = (options: Partial<CertificateOptions>, host = "nerdpoll.example.com") => {
      const made = leaf(options);
      const { problems, warnings } = readUpload({ certificate: pem(made.cert), key: pem(made.key), authorities: [pem(ca.cert, ca.key)] }, { host });
      expect(problems).toEqual([]);
      return warnings.filter((text) => !text.startsWith("The CA file has a private key"));
    };
    expect(warned({}, "192.0.2.10")).toEqual([]);
    expect(warned({}, "[2001:db8::10]")).toEqual([]);
    expect(warned({}, "192.0.2.11")).toEqual([expect.stringMatching(/^You opened NerdPoll at 192\.0\.2\.11, and the certificate is not for that name/)]);
    expect(warned({ notAfter: from(10.5) })).toEqual([expect.stringMatching(/expires on .*, in 10 days/)]);
    expect(warned({ notAfter: from(1000) })).toEqual([expect.stringMatching(/valid for 1001 days\. Safari/)]);
    const { warnings } = read({ certificate: pem(good.cert), key: pem(good.key), authorities: [pem(ca.cert, ca.key)] });
    expect(warnings).toEqual([expect.stringMatching(/private key in it as well/)]);
  });

  it("goes by the names listed, as browsers do, wildcards included", () => {
    const wild = new X509Certificate(leaf({ dnsNames: ["*.example.com"], ipAddresses: [] }).cert);
    expect(["a.example.com", "example.com", "a.b.example.com", "192.0.2.10"].map((host) => covers(wild, host))).toEqual([true, false, false, false]);
    const bare = new X509Certificate(leaf({ dnsNames: [], ipAddresses: ["192.0.2.10"] }).cert);
    expect(covers(bare, "nerdpoll.example.com")).toBe(false);
  });
});

describe("a TLS connection with it", () => {
  const connects = async (options: Partial<CertificateOptions>, issuer: Partial<CertificateOptions> | null = {}) => {
    const authority = issuer ? makeCertificate({ commonName: "Kind CA", isCa: true, ...issuer }) : undefined;
    const made = leaf({ issuer: authority, ...options });
    const { problems, material } = read({ certificate: pem(made.cert), key: pem(made.key), ...(authority ? { authorities: [pem(authority.cert)] } : {}) });
    expect(problems).toEqual([]);
    return tryHandshake(material!);
  };
  const rsa = (bits: number) => ({ key: { type: "rsa" as const, bits } });
  const ec = (curve: "P-256" | "P-384" | "P-521" | "secp256k1" | "brainpoolP384r1") => ({ key: { type: "ec" as const, curve } });

  it("works with RSA keys from 1024 to 8192 bits, and every usual hash", async () => {
    expect(await connects({ ...rsa(2048), hash: "sha256" }, { ...rsa(2048), hash: "sha256" })).toBeNull();
    expect(await connects({ ...rsa(3072), hash: "sha384" }, { ...rsa(4096), hash: "sha384" })).toBeNull();
    expect(await connects({ ...rsa(4096), hash: "sha512" }, { ...rsa(4096), hash: "sha512" })).toBeNull();
    expect(await connects({ ...rsa(8192), hash: "sha512" }, null)).toBeNull();
    expect(await connects(rsa(1024))).toBeNull();
    expect(await connects({ hash: "sha1" }, rsa(1024))).toBeNull();
  }, 60_000);

  it("works with EC, Edwards, and ML-DSA keys", async () => {
    for (const curve of ["P-256", "P-384", "P-521", "brainpoolP384r1"] as const) expect(await connects({ ...ec(curve), hash: "sha384" }, ec("P-384")), curve).toBeNull();
    for (const type of ["ed25519", "ed448", "ml-dsa-65"] as const) expect(await connects({ key: { type } }, { key: { type } }), type).toBeNull();
  });

  it("works with a self-signed certificate that is no CA, as Windows makes it", async () => {
    expect(await connects({ signsOnly: true, ...rsa(2048) }, null)).toBeNull();
  });

  it("says so when no program could connect", async () => {
    expect(await connects(ec("secp256k1"))).toMatch(/^No browser or program could connect/);
    // Its key may only sign certificates.
    expect(await connects({ isCa: true, usage: undefined }, {})).toMatch(/key usage/);
  });
});

describe("CA certificates by themselves", () => {
  it("takes several in a file, once each, and no server's certificate", () => {
    const { problems, authorities } = readAuthorities([pem(ca.cert, other.cert), ca.der]);
    expect(problems).toEqual([]);
    expect(authorities.map((item) => item.fingerprint256)).toEqual([ca.fingerprint256, other.fingerprint256]);
    expect(readAuthorities([pem(good.cert)]).problems).toEqual([{ field: "authorities", text: "nerdpoll.example.com is not a CA certificate. Upload the certificate of the CA that signed it: Example Root CA." }]);
    expect(readAuthorities([pem(ca.key)]).problems[0]!.text).toMatch(/private key/);
  });
});
