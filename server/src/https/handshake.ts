/**
 * Whether TLS works with a certificate (#219): serve it on loopback, and connect
 * as a program that trusts its CA. This, and no list of kinds of keys, decides
 * what NerdPoll takes. A certificate that nobody can connect to must not close
 * the only way in.
 */
import type { AddressInfo } from "node:net";
import { connect, createSecureContext, createServer, DEFAULT_CIPHERS, type SecureContextOptions } from "node:tls";
import { briefOf, type Material } from "./material.js";

/** Certificate and key, PEM. */
export type DoorKeys = { cert: string; key: string };

/** OpenSSL's floor: 112 bits of security. Below it are RSA keys under 2048 bits, and CAs with those or with SHA-1 or MD5 signatures. */
const NO_FLOOR = `${DEFAULT_CIPHERS}:@SECLEVEL=0`;

/**
 * How HTTPS is served with these. TLS 1.2 and 1.3, always. The floor is taken away only for a certificate that is below
 * it, and only from that certificate's own server. Throws when OpenSSL cannot use the key at all.
 */
export function serverOptions(keys: DoorKeys): SecureContextOptions {
  const options: SecureContextOptions = { ...keys, minVersion: "TLSv1.2" };
  try {
    createSecureContext(options);
    return options;
  } catch (error) {
    if (!/_(TOO_SMALL|TOO_WEAK)$/.test((error as { code?: string }).code ?? "")) throw error;
  }
  const low = { ...options, ciphers: NO_FLOOR };
  createSecureContext(low);
  return low;
}

export function keysOf(material: Pick<Material, "certificate" | "key" | "intermediates">): DoorKeys {
  return { cert: [material.certificate, ...material.intermediates].map(String).join(""), key: material.key.export({ type: "pkcs8", format: "pem" }) as string };
}

/** Why no connection can be made, in words; null when one was made. */
export async function tryHandshake(material: Material): Promise<string | null> {
  let options: SecureContextOptions;
  try {
    options = serverOptions(keysOf(material));
  } catch {
    return "TLS cannot use this certificate and key. Make them again with an RSA or EC key.";
  }
  const server = createServer(options, (socket) => {
    socket.on("error", () => undefined);
    socket.end();
  });
  server.on("tlsClientError", () => undefined);
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const { port } = server.address() as AddressInfo;
    const code = await new Promise<string>((resolve) => {
      const socket = connect(
        // The signatures are judged elsewhere: here it is whether the parts work together.
        { host: "127.0.0.1", port, ca: material.root.toString(), allowPartialTrustChain: true, ciphers: NO_FLOOR, rejectUnauthorized: false, checkServerIdentity: () => undefined },
        () => {
          resolve(socket.authorized ? "" : String(socket.authorizationError));
          socket.destroy();
        },
      );
      // A key of 16384 bits takes its time.
      socket.setTimeout(15_000, () => socket.destroy(new Error("No answer")));
      socket.once("error", (error) => resolve((error as { code?: string }).code ?? "NO_ANSWER"));
    });
    if (code === "" || code === "CERT_NOT_YET_VALID") return null;
    if (code === "INVALID_PURPOSE" || code === "INVALID_CA") return "The certificate does not work for a server: its key usage, or that of its CA, does not allow it. Make it again for server authentication.";
    if (code.startsWith("ERR_SSL")) return `No browser or program could connect with this certificate: TLS does not work with its key. Make it again with an RSA or EC P-256 key.`;
    return `A test connection with the certificate ${briefOf(material.certificate).name} failed (${code}). Check that the certificate, the key, and the CA certificate belong together.`;
  } finally {
    server.close();
  }
}
