/**
 * The certificate authorities NerdPoll trusts when it connects out (#218):
 * the public ones Node.js ships, any in NODE_EXTRA_CA_CERTS, and those in the
 * trust store. A change counts at once, for fetch, the cloud SDKs, and all
 * other TLS, with verification on as before.
 *
 * Crypto scans do not use the trust store: they go on judging a chain by the
 * CAs NerdPoll started with, so an upload here changes no finding.
 */
import { createSecureContext, getCACertificates, setDefaultCACertificates, type SecureContext, type SecureContextOptions } from "node:tls";

let started: string[] | null = null;
let added: readonly string[] = [];
const contexts = new Map<string, SecureContext>();

/** The CAs of this process before the trust store added any. */
export function startingAuthorities(): readonly string[] {
  started ??= getCACertificates("default");
  return started;
}

export function trustAuthorities(certificates: readonly string[]): void {
  if (certificates.length === added.length && certificates.every((item, i) => item === added[i])) return;
  setDefaultCACertificates([...startingAuthorities(), ...certificates]);
  added = [...certificates];
}

/**
 * For a crypto scan's handshake: a context with the starting CAs, or null while the trust store is empty and
 * Node's own default is just that. Kept by what it offers, because reading 140 CAs takes milliseconds each time.
 */
export function contextWithoutTrustStore(options: Pick<SecureContextOptions, "minVersion" | "maxVersion" | "ciphers" | "ecdhCurve">): SecureContext | null {
  if (added.length === 0) return null;
  const key = JSON.stringify(options);
  let context = contexts.get(key);
  if (!context) {
    if (contexts.size > 100) contexts.clear();
    context = createSecureContext({ ...options, ca: [...startingAuthorities()] });
    contexts.set(key, context);
  }
  return context;
}
