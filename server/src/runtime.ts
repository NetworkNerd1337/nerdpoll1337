/**
 * The oldest Node.js NerdPoll runs on: the first long-term-support release of
 * Node 24. Its OpenSSL 3.5 offers the hybrid post-quantum key exchange
 * X25519MLKEM768 on outbound HTTPS by default. See docs/security.md.
 */
export const MIN_NODE = "24.11.0";

function parts(version: string): [number, number, number] {
  const [major = 0, minor = 0, patch = 0] = version.replace(/^v/, "").split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  return [major, minor, patch];
}

/** True when `version` (such as process.versions.node) is MIN_NODE or later. */
export function isSupportedNode(version: string): boolean {
  const have = parts(version);
  const need = parts(MIN_NODE);
  for (let i = 0; i < 3; i += 1) {
    if (have[i]! !== need[i]!) return have[i]! > need[i]!;
  }
  return true;
}

/** Stop at start on an older Node.js, with a message that says what to install. */
export function assertSupportedNode(version = process.versions.node): void {
  if (!isSupportedNode(version)) {
    throw new Error(`NerdPoll needs Node.js ${MIN_NODE} or later; this is Node.js ${version}. Install the current Node.js 24 LTS.`);
  }
}
