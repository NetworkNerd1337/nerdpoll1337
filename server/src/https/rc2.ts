/**
 * RC2 decryption in CBC mode (RFC 2268), for the certificates in older
 * PKCS #12 files: Windows and macOS exports can still have them under
 * "40-bit RC2", and OpenSSL 3 no longer reads that. Only to read a file its
 * owner uploads. NerdPoll encrypts nothing with it.
 */

const PITABLE = Buffer.from(
  "d978f9c419ddb5ed28e9fd794aa0d89dc67e37832b76538e624c6488448bfba2" +
    "179a59f587b34f1361456d8d09817d32bd8f40eb86b77b0bf09521225c6b4e82" +
    "54d66593ce60b21c7356c014a78cf1dc1275ca1f3bbee4d1423dd430a33cb626" +
    "6fbf0eda4669075727f21d9bbc944303f811c7f690ef3ee706c3d52fc8661ed7" +
    "08e8eade8052eef784aa72ac354d6a2a961ad2715a1549744b9fd05e0418a4ec" +
    "c2e0416e0f51cbcc2491af50a1f47039997c3a8523b8b47afc02365b25559731" +
    "2d5dfa98e38a92ae05df2910676cbac9d300e6cfe19ea82c6316013f58e289a9" +
    "0d38341bab33ffb0bb480c5fb9b1cd2ec5f3db47e5a59c770aa62068fe7fc1ad",
  "hex",
);

function expandKey(key: Buffer, effectiveBits: number): Uint16Array {
  const bytes = Buffer.alloc(128);
  key.copy(bytes);
  for (let i = key.length; i < 128; i += 1) bytes[i] = PITABLE[(bytes[i - 1]! + bytes[i - key.length]!) & 0xff]!;
  const length = Math.ceil(effectiveBits / 8);
  const mask = 0xff >> (8 * length - effectiveBits);
  bytes[128 - length] = PITABLE[bytes[128 - length]! & mask]!;
  for (let i = 127 - length; i >= 0; i -= 1) bytes[i] = PITABLE[bytes[i + 1]! ^ bytes[i + length]!]!;
  return Uint16Array.from({ length: 64 }, (_, i) => bytes.readUInt16LE(i * 2));
}

const SHIFTS = [1, 2, 3, 5] as const;

function decryptBlock(block: Buffer, k: Uint16Array): Buffer {
  const r = Uint16Array.from({ length: 4 }, (_, i) => block.readUInt16LE(i * 2));
  let j = 63;
  const mix = () => {
    for (let i = 3; i >= 0; i -= 1) {
      const s = SHIFTS[i]!;
      const turned = ((r[i]! >>> s) | (r[i]! << (16 - s))) & 0xffff;
      const a = r[(i + 3) & 3]!;
      r[i] = turned - k[j]! - (a & r[(i + 2) & 3]!) - (~a & r[(i + 1) & 3]!);
      j -= 1;
    }
  };
  const mash = () => {
    for (let i = 3; i >= 0; i -= 1) r[i] = r[i]! - k[r[(i + 3) & 3]! & 63]!;
  };
  for (let round = 0; round < 5; round += 1) mix();
  mash();
  for (let round = 0; round < 6; round += 1) mix();
  mash();
  for (let round = 0; round < 5; round += 1) mix();
  const out = Buffer.alloc(8);
  r.forEach((word, i) => out.writeUInt16LE(word, i * 2));
  return out;
}

/** The data with its padding, or null when its length cannot be right. */
export function rc2CbcDecrypt(data: Buffer, key: Buffer, iv: Buffer, effectiveBits: number): Buffer | null {
  if (data.length === 0 || data.length % 8 !== 0) return null;
  const k = expandKey(key, effectiveBits);
  const out = Buffer.alloc(data.length);
  let before = iv;
  for (let at = 0; at < data.length; at += 8) {
    const block = data.subarray(at, at + 8);
    const plain = decryptBlock(block, k);
    for (let i = 0; i < 8; i += 1) out[at + i] = plain[i]! ^ before[i]!;
    before = block;
  }
  return out;
}
