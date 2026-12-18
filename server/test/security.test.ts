import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { errorSummary } from "../src/http.js";
import { redact } from "../src/logger.js";
import { generatePassword, hashPassword, passwordNeedsRehash, passwordProblem, verifyPassword } from "../src/security/passwords.js";
import { isSupportedNode, MIN_NODE } from "../src/runtime.js";
import { loadMasterKey, parseKey, SecretBox } from "../src/security/secretBox.js";
import { Throttle } from "../src/security/throttle.js";
import {
  base32Decode,
  base32Encode,
  generateRecoveryCodes,
  hotp,
  normalizeRecoveryCode,
  otpauthUri,
  totp,
  totpCounter,
  verifyTotp,
} from "../src/security/totp.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("SecretBox", () => {
  const box = new SecretBox(Buffer.alloc(32, 1));

  it("round-trips and binds the ciphertext to its context", () => {
    const stored = box.encrypt("placeholder-secret", "credentials:1:secret");
    expect(stored).toMatch(/^v1:/);
    expect(stored).not.toContain("placeholder-secret");
    expect(box.decrypt(stored, "credentials:1:secret")).toBe("placeholder-secret");
    expect(() => box.decrypt(stored, "credentials:2:secret")).toThrow();
  });

  it("uses a fresh IV each time and rejects tampering", () => {
    const a = box.encrypt("same", "ctx");
    const b = box.encrypt("same", "ctx");
    expect(a).not.toBe(b);
    const parts = a.split(":");
    parts[3] = Buffer.from("tampered").toString("base64url");
    expect(() => box.decrypt(parts.join(":"), "ctx")).toThrow();
  });

  it("treats empty optional values as null", () => {
    expect(box.encryptOptional("", "ctx")).toBeNull();
    expect(box.decryptOptional(null, "ctx")).toBeNull();
  });

  it("derives a separate MAC key: keyed, context-bound, and stable", () => {
    const macBox = new SecretBox(Buffer.alloc(32, 7));
    const mac = macBox.mac("abcdabcdabcdabcd", "recovery_codes:user:1");
    expect(mac).toMatch(/^[0-9a-f]{64}$/);
    expect(macBox.mac("abcdabcdabcdabcd", "recovery_codes:user:1")).toBe(mac);
    expect(macBox.mac("abcdabcdabcdabcd", "recovery_codes:user:2")).not.toBe(mac);
    expect(new SecretBox(Buffer.alloc(32, 8)).mac("abcdabcdabcdabcd", "recovery_codes:user:1")).not.toBe(mac);
  });

  it("rejects a wrong-size key", () => {
    expect(() => new SecretBox(Buffer.alloc(16))).toThrow();
    expect(() => parseKey("abc")).toThrow();
    expect(parseKey("00".repeat(32)).length).toBe(32);
    expect(parseKey(Buffer.alloc(32, 9).toString("base64")).length).toBe(32);
  });

  it("creates a 0600 key file once and reuses it", () => {
    const dir = mkdtempSync(join(tmpdir(), "nerdpoll-key-"));
    dirs.push(dir);
    const first = loadMasterKey(dir, undefined);
    const second = loadMasterKey(dir, undefined);
    expect(first.equals(second)).toBe(true);
    expect(statSync(join(dir, "secret.key")).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(dir, "secret.key"), "utf8").trim()).toHaveLength(64);
  });
});

describe("passwords", () => {
  it("hashes with scrypt and verifies", async () => {
    const hash = await hashPassword("Placeholder-Pass-123");
    // OWASP's N=2^15, r=8, p=3 setting.
    expect(hash).toMatch(/^scrypt\$32768\$8\$3\$/);
    expect(await verifyPassword("Placeholder-Pass-123", hash)).toBe(true);
    expect(await verifyPassword("Placeholder-Pass-124", hash)).toBe(false);
    expect(await verifyPassword("anything", "not-a-hash")).toBe(false);
  });

  it("flags hashes made with weaker parameters for a rehash, and refuses absurd ones", async () => {
    const current = await hashPassword("Placeholder-Pass-123");
    expect(passwordNeedsRehash(current)).toBe(false);
    const [, , , , salt, key] = current.split("$");
    expect(passwordNeedsRehash(["scrypt", 32768, 8, 1, salt, key].join("$"))).toBe(true);
    expect(passwordNeedsRehash(["scrypt", 16384, 8, 3, salt, key].join("$"))).toBe(true);
    expect(passwordNeedsRehash("not-a-hash")).toBe(true);
    expect(await verifyPassword("Placeholder-Pass-123", ["scrypt", 2 ** 30, 8, 3, salt, key].join("$"))).toBe(false);
  });

  it("enforces the policy", () => {
    expect(passwordProblem("short")).toMatch(/at least 12/);
    expect(passwordProblem("aaaaaaaaaaaaaaaa")).toMatch(/different characters/);
    expect(passwordProblem("my-name-jdoe-is-long", "jdoe")).toMatch(/username/);
    expect(passwordProblem("x".repeat(257))).toMatch(/at most/);
    expect(passwordProblem("Placeholder-Pass-123", "jdoe")).toBeNull();
    expect(passwordProblem(generatePassword())).toBeNull();
  });
});

describe("TOTP", () => {
  // RFC 6238 appendix B, SHA-1, 8 digits.
  const rfcSecret = Buffer.from("12345678901234567890", "ascii");
  it.each([
    [59, "94287082"],
    [1111111109, "07081804"],
    [1111111111, "14050471"],
    [1234567890, "89005924"],
    [2000000000, "69279037"],
  ])("matches the RFC 6238 vector at T=%i", (seconds, expected) => {
    expect(hotp(rfcSecret, totpCounter(seconds * 1000), 8)).toBe(expected);
  });

  it("base32 round-trips", () => {
    const data = Buffer.from("12345678901234567890");
    expect(base32Encode(data)).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(base32Decode("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ").equals(data)).toBe(true);
  });

  it("verifies within one step and refuses replays", () => {
    const secret = base32Encode(Buffer.from("12345678901234567890"));
    const now = 1_700_000_000_000;
    const code = totp(secret, now);
    const counter = verifyTotp(secret, code, { nowMs: now });
    expect(counter).toBe(totpCounter(now));
    expect(verifyTotp(secret, code, { nowMs: now + 30_000 })).toBe(counter);
    expect(verifyTotp(secret, code, { nowMs: now + 90_000 })).toBeNull();
    expect(verifyTotp(secret, code, { nowMs: now, lastCounter: counter })).toBeNull();
    expect(verifyTotp(secret, "12345", { nowMs: now })).toBeNull();
  });

  it("builds an otpauth URI and recovery codes", () => {
    expect(otpauthUri("ABC", "admin", "NerdPoll1337")).toBe(
      "otpauth://totp/NerdPoll1337%3Aadmin?secret=ABC&issuer=NerdPoll1337&algorithm=SHA1&digits=6&period=30",
    );
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    // 16 base32 characters: 80 random bits each.
    for (const code of codes) expect(code).toMatch(/^[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{4}-[a-z2-7]{4}$/);
    expect(normalizeRecoveryCode(" ABCDE-fghij ")).toBe("abcdefghij");
  });
});

describe("runtime", () => {
  it("needs Node.js 24.11.0 or later", () => {
    expect(MIN_NODE).toBe("24.11.0");
    expect(isSupportedNode("24.11.0")).toBe(true);
    expect(isSupportedNode("v24.24.0")).toBe(true);
    expect(isSupportedNode("25.0.0")).toBe(true);
    expect(isSupportedNode("24.10.9")).toBe(false);
    expect(isSupportedNode("22.23.5")).toBe(false);
    expect(isSupportedNode(process.versions.node)).toBe(true);
  });
});

describe("Throttle", () => {
  it("limits within the window and recovers after it", () => {
    const throttle = new Throttle(2, 1000);
    expect(throttle.hit("k", 0)).toBe(0);
    expect(throttle.hit("k", 10)).toBe(0);
    expect(throttle.hit("k", 20)).toBeGreaterThan(0);
    expect(throttle.hit("k", 2000)).toBe(0);
  });
});

describe("errorSummary", () => {
  it("drops the absolute paths Node puts in file errors", () => {
    const error = Object.assign(new Error("EACCES: permission denied, open '/data/nerdpoll.db'"), { code: "EACCES" });
    expect(errorSummary(error)).toBe("Error (EACCES): EACCES: permission denied, open '<path>'");
    expect(errorSummary(new Error("ENOENT: no such file, rename 'C:\\x\\a' -> '/y/b'"))).toBe("Error: ENOENT: no such file, rename '<path>' -> '<path>'");
    expect(errorSummary(new Error("Bad value 'abc'"))).toBe("Error: Bad value 'abc'");
  });
});

describe("logger redaction", () => {
  it("hides secret-looking keys", () => {
    expect(redact({ community: "x", password: "y", authKey: "z", host: "192.0.2.1", nested: { token: "t" } })).toEqual({
      community: "[redacted]",
      password: "[redacted]",
      authKey: "[redacted]",
      host: "192.0.2.1",
      nested: { token: "[redacted]" },
    });
  });
});
