import { randomBytes, scrypt as scryptCallback, timingSafeEqual, type ScryptOptions } from "node:crypto";

/**
 * Password hashing with scrypt from node:crypto. No native add-on.
 * Stored form: `scrypt$N$r$p$<salt>$<hash>`, base64url. Parameters live in the
 * hash, so raising them does not break existing accounts: a hash made with
 * weaker parameters still verifies, and sign-in replaces it (passwordNeedsRehash).
 *
 * N=2^15, r=8, p=3 is one of OWASP's recommended scrypt settings (32 MiB per
 * hash, the same strength as N=2^17, r=8, p=1 with a quarter of the memory).
 */

const N = 2 ** 15;
const R = 8;
const P = 3;
const KEY_LENGTH = 64;
const MAX_MEMORY = 128 * N * R * 2;
/** Refuse to run scrypt with absurd stored parameters (a damaged or planted hash). */
const MAX_COST = 2 ** 20;
const MAX_PARALLEL = 16;

export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 256;

function scrypt(password: string, salt: Buffer, keyLength: number, options: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password.normalize("NFKC"), salt, keyLength, options, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, KEY_LENGTH, { N, r: R, p: P, maxmem: MAX_MEMORY });
  return ["scrypt", N, R, P, salt.toString("base64url"), key.toString("base64url")].join("$");
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const [, n, r, p, saltText, hashText] = parts as [string, string, string, string, string, string];
  const cost = Number(n);
  const blockSize = Number(r);
  const parallel = Number(p);
  if (![cost, blockSize, parallel].every((value) => Number.isInteger(value) && value > 0)) return false;
  if (cost > MAX_COST || blockSize > 32 || parallel > MAX_PARALLEL) return false;
  const expected = Buffer.from(hashText, "base64url");
  const actual = await scrypt(password, Buffer.from(saltText, "base64url"), expected.length, {
    N: cost,
    r: blockSize,
    p: parallel,
    maxmem: 128 * cost * blockSize * 2,
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * True when a stored hash was made with weaker scrypt parameters than the
 * current ones. Call it after a successful verify and store a fresh hash.
 */
export function passwordNeedsRehash(stored: string): boolean {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return true;
  const [, n, r, p, , hashText] = parts;
  return (
    Number(n) < N ||
    Number(r) < R ||
    Number(p) < P ||
    Buffer.from(hashText ?? "", "base64url").length < KEY_LENGTH
  );
}

/** A hash to compare against when the user does not exist, so timing does not reveal it. */
let dummyHash: Promise<string> | undefined;
export function dummyPasswordHash(): Promise<string> {
  dummyHash ??= hashPassword(randomBytes(18).toString("base64url"));
  return dummyHash;
}

/** Returns a reason the password is not allowed, or null when it is acceptable. */
export function passwordProblem(password: string, username?: string): string | null {
  if (password.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
  if (password.length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters.`;
  if (username && password.toLowerCase().includes(username.toLowerCase())) {
    return "The password must not contain the username.";
  }
  if (new Set(password).size < 5) return "Use a password with more different characters.";
  return null;
}

/** A random password that meets the policy, for first start and admin resets. */
export function generatePassword(): string {
  return randomBytes(18).toString("base64url");
}
