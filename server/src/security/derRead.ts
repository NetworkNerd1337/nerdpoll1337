/**
 * Reads the DER, and the looser BER, that certificates and PKCS #12 files are
 * written in (X.690). security/der.ts writes it. The input is a file someone
 * uploaded, so every length is checked and nesting is limited.
 */

export class DerError extends Error {
  constructor(message = "The data is not valid DER.") {
    super(message);
    this.name = "DerError";
  }
}

export type DerNode = {
  tag: number;
  /** The bytes inside, without tag and length. */
  content: Buffer;
  /** The whole element. */
  raw: Buffer;
};

const MAX_DEPTH = 32;

/** The element at `at`, and where the next one starts. */
function readAt(data: Buffer, at: number, depth: number): { node: DerNode; next: number } {
  if (depth > MAX_DEPTH) throw new DerError("The data is nested too deeply.");
  const tag = data[at];
  let first = data[at + 1];
  // Tags above 30 take more bytes. Nothing here uses them.
  if (tag === undefined || first === undefined || (tag & 0x1f) === 0x1f) throw new DerError();
  let start = at + 2;
  if (first === 0x80) {
    // BER's indefinite length: elements up to an end marker. Some programs write PKCS #12 this way.
    if ((tag & 0x20) === 0) throw new DerError();
    let next = start;
    while (!(data[next] === 0 && data[next + 1] === 0)) next = readAt(data, next, depth + 1).next;
    return { node: { tag, content: data.subarray(start, next), raw: data.subarray(at, next + 2) }, next: next + 2 };
  }
  if (first > 0x80) {
    const bytes = first & 0x7f;
    if (bytes > 4 || start + bytes > data.length) throw new DerError();
    first = data.readUIntBE(start, bytes);
    start += bytes;
  }
  const end = start + first;
  if (end > data.length) throw new DerError("The data ends too early.");
  return { node: { tag, content: data.subarray(start, end), raw: data.subarray(at, end) }, next: end };
}

/** The first element of the data. What follows it is ignored, as openssl does. */
export function readDer(data: Buffer): DerNode {
  return readAt(data, 0, 0).node;
}

/** The elements inside a constructed one. */
export function children(node: DerNode, depth = 0): DerNode[] {
  if ((node.tag & 0x20) === 0) throw new DerError();
  const out: DerNode[] = [];
  let at = 0;
  while (at < node.content.length) {
    const { node: child, next } = readAt(node.content, at, depth);
    out.push(child);
    at = next;
  }
  return out;
}

/** The element at a place among the children, with the tag it must have. */
export function child(node: DerNode, index: number, tag?: number): DerNode {
  const found = children(node)[index];
  if (!found || (tag !== undefined && found.tag !== tag)) throw new DerError();
  return found;
}

/** The bytes of an OCTET STRING, in one piece or, in BER, in several. `implicit` is a context tag in its place. */
export function octetsOf(node: DerNode, depth = 0): Buffer {
  if (depth > MAX_DEPTH) throw new DerError();
  const universal = node.tag === 0x04 || node.tag === 0x24;
  const implicit = (node.tag & 0xc0) === 0x80;
  if (!universal && !implicit) throw new DerError();
  if ((node.tag & 0x20) === 0) return node.content;
  return Buffer.concat(children(node).map((part) => octetsOf(part, depth + 1)));
}

export function oidOf(node: DerNode): string {
  if (node.tag !== 0x06 || node.content.length === 0) throw new DerError();
  const first = node.content[0]!;
  const parts = first < 80 ? [Math.floor(first / 40), first % 40] : [2, first - 80];
  let value = 0;
  for (const byte of node.content.subarray(1)) {
    value = value * 128 + (byte & 0x7f);
    if ((byte & 0x80) === 0) {
      parts.push(value);
      value = 0;
    }
  }
  return parts.join(".");
}

/** A small whole number, such as a version or an iteration count. */
export function smallInteger(node: DerNode): number {
  if (node.tag !== 0x02 || node.content.length === 0 || node.content.length > 6) throw new DerError();
  return node.content.readUIntBE(0, node.content.length);
}
