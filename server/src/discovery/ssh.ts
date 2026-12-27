import { createHash } from "node:crypto";
import ssh2 from "ssh2";
import type { ResolvedCredential } from "../credentials/store.js";

/**
 * The SSH seam. Discovery runs show commands through SshRunner, so tests can
 * answer with fixture text and production uses ssh2.
 *
 * Host keys are trust-on-first-use: the first key a device presents is stored,
 * and a later connection that presents a different key is refused before the
 * password or private key is sent.
 */

export type SshCredential = Extract<ResolvedCredential, { kind: "ssh" }>;

export type SshResult = { hostKey: string; outputs: Record<string, string> };

export interface SshRunner {
  /**
   * Run each command on its own exec channel. timeoutMs bounds each command;
   * connectTimeoutMs, when given, bounds the connection and sign-in, so an
   * address with nothing listening on port 22 does not hold a scan for long.
   */
  run(
    host: string,
    port: number,
    credential: SshCredential,
    commands: string[],
    knownHostKey: string,
    timeoutMs: number,
    connectTimeoutMs?: number,
  ): Promise<SshResult>;
}

/** Errors that mean nothing usable answers SSH at the address, so other credentials would fail the same way. */
export function isUnreachable(error: unknown): boolean {
  const text = error instanceof Error ? `${(error as NodeJS.ErrnoException).code ?? ""} ${error.message}` : String(error);
  return /ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|EHOSTDOWN|Timed out while waiting for handshake/i.test(text);
}

export class HostKeyMismatchError extends Error {
  constructor() {
    super("The device presented a different SSH host key than the one stored. Clear the stored key if the change is expected.");
    this.name = "HostKeyMismatchError";
  }
}

export function fingerprint(key: Buffer): string {
  return `SHA256:${createHash("sha256").update(key).digest("base64").replace(/=+$/, "")}`;
}

/** The most output kept from one command; a command that prints more is cut off here. */
export const MAX_OUTPUT = 2 * 1024 * 1024;

/** Connect and sign in. The host key is checked before anything secret is sent. */
export function connect(host: string, port: number, credential: SshCredential, knownHostKey: string, timeoutMs: number) {
  return new Promise<{ client: ssh2.Client; hostKey: string }>((resolve, reject) => {
    const client = new ssh2.Client();
    let presented = "";
    let mismatch = false;
    client.on("ready", () => resolve({ client, hostKey: presented }));
    client.on("error", (error) => reject(mismatch ? new HostKeyMismatchError() : error));
    client.connect({
      host,
      port,
      username: credential.username,
      ...(credential.password ? { password: credential.password } : {}),
      ...(credential.privateKey ? { privateKey: credential.privateKey, ...(credential.passphrase ? { passphrase: credential.passphrase } : {}) } : {}),
      readyTimeout: timeoutMs,
      tryKeyboard: Boolean(credential.password),
      hostVerifier: (key: Buffer) => {
        presented = fingerprint(key);
        if (knownHostKey && knownHostKey !== presented) {
          mismatch = true;
          return false;
        }
        return true;
      },
    });
    client.on("keyboard-interactive", (_name, _instructions, _lang, prompts, finish) => {
      finish(prompts.map(() => credential.password ?? ""));
    });
  });
}

function exec(client: ssh2.Client, command: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`The command did not finish in ${Math.round(timeoutMs / 1000)} seconds.`)), timeoutMs);
    client.exec(command, (error, stream) => {
      if (error) {
        clearTimeout(timer);
        reject(error);
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      const take = (chunk: Buffer) => {
        if (size >= MAX_OUTPUT) return;
        chunks.push(chunk);
        size += chunk.length;
      };
      stream.on("data", take);
      stream.stderr.on("data", take);
      stream.on("close", () => {
        clearTimeout(timer);
        resolve(Buffer.concat(chunks).toString("utf8"));
      });
    });
  });
}

export const ssh2Runner: SshRunner = {
  async run(host, port, credential, commands, knownHostKey, timeoutMs, connectTimeoutMs = timeoutMs) {
    const outputs: Record<string, string> = {};
    let hostKey = knownHostKey;
    // One connection per command: many network operating systems close the
    // session after a single exec channel.
    for (const command of commands) {
      const { client, hostKey: presented } = await connect(host, port, credential, hostKey, connectTimeoutMs);
      hostKey = presented || hostKey;
      try {
        outputs[command] = await exec(client, command, timeoutMs);
      } catch (error) {
        outputs[command] = "";
        if (!(error instanceof Error) || !/did not finish/.test(error.message)) throw error;
      } finally {
        client.end();
      }
    }
    return { hostKey, outputs };
  },
};
