/**
 * The channel between nodes (#162): HTTPS on the masters' cluster port, TLS 1.3
 * only, JSON both ways. Every node has a certificate from the cluster's own
 * authority, and both ends check the other's; no public authority is trusted
 * and no host name is compared, so a node may be reached by any address that
 * routes to it. OpenSSL 3.5 offers X25519MLKEM768 first, so the traffic is safe
 * from being recorded now and decrypted by a quantum computer later.
 *
 * One path takes a caller with no certificate: `join`, which needs a join
 * token. A joining node learns the authority from the server itself and checks
 * it against the SHA-256 in the token before it sends anything.
 */
import { X509Certificate } from "node:crypto";
import { Agent, createServer, request, type Server } from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createReadStream, createWriteStream } from "node:fs";
import type { AddressInfo, Socket } from "node:net";
import { pipeline } from "node:stream/promises";
import { connect, type PeerCertificate, type TLSSocket } from "node:tls";
import { constants as zlib, createGunzip, createGzip } from "node:zlib";
import { errorSummary } from "../http.js";
import { logger } from "../logger.js";
import { formatAddress, type ClusterAddress } from "./address.js";
import { fingerprint, readNodeCertificate, publicKeyHash, type NodeRole } from "./certificates.js";

const BASE = "/cluster/v1/";
export const MAX_BODY = 64 * 1024 * 1024;
const JOIN_MAX_BODY = 16 * 1024;

export type ChannelErrorCode = "bad_token" | "removed" | "version" | "conflict" | "not_active" | "invalid" | "rate_limited" | "not_found" | "internal";

/** An answer other than 200. The message is for the administrator of the node that asked. */
export class ChannelRefusal extends Error {
  constructor(
    readonly code: ChannelErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ChannelRefusal";
  }
}

export type CallErrorKind =
  /** No connection, or no answer in time. */
  | "unreachable"
  /** Something answered that is not a master of this cluster. */
  | "untrusted"
  /** The master answered with a refusal. */
  | "refused";

export class ChannelCallError extends Error {
  constructor(
    readonly kind: CallErrorKind,
    message: string,
    readonly code: ChannelErrorCode | "" = "",
  ) {
    super(message);
    this.name = "ChannelCallError";
  }
}

export type Peer = { nodeId: string; role: NodeRole; ip: string };

/** An answer that is a file, sent compressed as it is read: the copy of a database (#165) does not fit in one message. */
export class FileAnswer {
  constructor(
    readonly path: string,
    readonly facts: Record<string, string | number>,
    /** Called once the file was sent, or could not be. */
    readonly done: () => void,
  ) {}
}
const FACTS_HEADER = "x-nerdpoll-facts";
/** A file that sends nothing for this long is given up. */
const FILE_IDLE_MS = 60_000;

export type ChannelHandlers = {
  /** The node behind a certificate, if it is still one of the cluster's: its ID and the SHA-256 of its public key. */
  knows: (nodeId: string, keyHash: string) => boolean;
  join: (body: unknown, ip: string) => Promise<unknown> | unknown;
  /** Each path under /cluster/v1/ that a node may call. `aborted` ends when the caller goes away, for a long poll. */
  calls: Record<string, (body: unknown, peer: Peer, aborted: AbortSignal) => Promise<unknown> | unknown>;
};

export type ServerCredentials = { certificate: string; authority: string; privateKeyPem: string };

const STATUS: Record<ChannelErrorCode, number> = { bad_token: 403, removed: 403, version: 409, conflict: 409, not_active: 409, invalid: 400, rate_limited: 429, not_found: 404, internal: 500 };

const plainIp = (socket: Socket) => (socket.remoteAddress ?? "").replace(/^::ffff:/, "");

function readBody(req: IncomingMessage, limit: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new ChannelRefusal("invalid", "The message is too large."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("error", reject);
    req.on("end", () => {
      try {
        resolve(size === 0 ? {} : JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new ChannelRefusal("invalid", "The message is not JSON."));
      }
    });
  });
}

/** The cluster port of a master. */
export class ChannelServer {
  #server: Server | null = null;
  /** Each connection after its handshake, with the node it belongs to. */
  readonly #sockets = new Map<Socket, string>();
  /** Every TCP connection, those still in their handshake too: any one left open would keep the server from closing. */
  readonly #connections = new Set<Socket>();
  port = 0;

  constructor(private readonly handlers: ChannelHandlers) {}

  async listen(credentials: ServerCredentials, port: number, host: string | undefined): Promise<void> {
    const server = createServer(
      {
        key: credentials.privateKeyPem,
        // The authority goes with the certificate, so a node that joins can check it against its token.
        cert: `${credentials.certificate}${credentials.authority}`,
        ca: credentials.authority,
        requestCert: true,
        // Checked per request below: a joining node has no certificate yet.
        rejectUnauthorized: false,
        minVersion: "TLSv1.3",
        handshakeTimeout: 10_000,
      },
      (req, res) => void this.#answer(req, res),
    );
    // Long polls and large results: the callers set their own limits.
    server.requestTimeout = 120_000;
    server.keepAliveTimeout = 75_000;
    server.on("connection", (socket: Socket) => {
      this.#connections.add(socket);
      socket.on("close", () => this.#connections.delete(socket));
    });
    server.on("secureConnection", (socket) => {
      this.#sockets.set(socket, "");
      socket.on("close", () => this.#sockets.delete(socket));
    });
    server.on("tlsClientError", (error) => logger.debug("A cluster connection failed its TLS handshake", { error: errorSummary(error) }));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, () => {
        server.off("error", reject);
        resolve();
      });
    });
    server.on("error", (error) => logger.error("The cluster listener failed", { error: errorSummary(error) }));
    this.#server = server;
    this.port = (server.address() as AddressInfo).port;
  }

  /** Serve with a renewed certificate; open connections go on with the old one. */
  renew(credentials: ServerCredentials): void {
    this.#server?.setSecureContext({ key: credentials.privateKeyPem, cert: `${credentials.certificate}${credentials.authority}`, ca: credentials.authority, minVersion: "TLSv1.3" });
  }

  /** Close a node's connections, when it was removed. */
  drop(nodeId: string): void {
    for (const [socket, id] of this.#sockets) if (id === nodeId) socket.destroy();
  }

  async close(): Promise<void> {
    const server = this.#server;
    if (!server) return;
    this.#server = null;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      for (const socket of this.#sockets.keys()) socket.destroy();
      server.closeAllConnections();
      for (const socket of this.#connections) socket.destroy();
    });
  }

  /** The node a connection belongs to, by the certificate it proved, or null. */
  #peer(socket: TLSSocket): Peer | null {
    if (!socket.authorized) return null;
    const raw = socket.getPeerCertificate()?.raw;
    if (!raw) return null;
    const cert = new X509Certificate(raw);
    const name = readNodeCertificate(cert);
    if (!name) return null;
    const keyHash = publicKeyHash(cert.publicKey.export({ type: "spki", format: "der" }).toString("base64"));
    if (!this.handlers.knows(name.nodeId, keyHash)) throw new ChannelRefusal("removed", "This node was removed from the cluster.");
    return { nodeId: name.nodeId, role: name.role, ip: plainIp(socket) };
  }

  async #answer(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const send = (status: number, body: unknown) => {
      if (res.headersSent || res.destroyed) return;
      const text = JSON.stringify(body);
      res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text), "Cache-Control": "no-store" });
      res.end(text);
    };
    const socket = req.socket as TLSSocket;
    try {
      const path = req.url ?? "";
      if (req.method !== "POST" || !path.startsWith(BASE)) throw new ChannelRefusal("not_found", "Not found.");
      const call = path.slice(BASE.length);
      if (call === "join") {
        send(200, await this.handlers.join(await readBody(req, JOIN_MAX_BODY), plainIp(socket)));
        return;
      }
      const peer = this.#peer(socket);
      if (!peer) throw new ChannelRefusal("not_found", "Not found.");
      this.#sockets.set(socket, peer.nodeId);
      const handler = Object.hasOwn(this.handlers.calls, call) ? this.handlers.calls[call] : undefined;
      if (!handler) throw new ChannelRefusal("not_found", "This master does not know that call. Run the same version on every node.");
      const gone = new AbortController();
      res.on("close", () => gone.abort());
      const answer = await handler(await readBody(req, MAX_BODY), peer, gone.signal);
      if (!(answer instanceof FileAnswer)) {
        send(200, answer);
        return;
      }
      try {
        res.writeHead(200, { "Content-Type": "application/octet-stream", "Cache-Control": "no-store", [FACTS_HEADER]: JSON.stringify(answer.facts) });
        await pipeline(createReadStream(answer.path), createGzip({ level: zlib.Z_BEST_SPEED }), res);
      } catch (error) {
        // The node that asked went away, or gave up; it asks again.
        logger.warn("Sending a copy of the database did not finish", { error: errorSummary(error) });
      } finally {
        answer.done();
      }
    } catch (error) {
      if (error instanceof ChannelRefusal) {
        send(STATUS[error.code], { code: error.code, error: error.message });
        return;
      }
      if (req.destroyed && !req.complete) return;
      logger.error("A cluster call failed", { call: (req.url ?? "").slice(0, 80), error: errorSummary(error) });
      send(500, { code: "internal", error: "Something went wrong on the master." });
    }
  }
}

export type ClientCredentials = ServerCredentials & { clusterId: string };

const NETWORK_WORDS: Record<string, string> = {
  ECONNREFUSED: "nothing listens there",
  EHOSTUNREACH: "no route to it",
  ENETUNREACH: "no route to it",
  ETIMEDOUT: "no answer",
  ECONNRESET: "the connection was closed",
  ENOTFOUND: "the name does not resolve",
  EAI_AGAIN: "the name does not resolve",
};

function callError(address: ClusterAddress, error: unknown): ChannelCallError {
  if (error instanceof ChannelCallError) return error;
  const code = String((error as { code?: unknown })?.code ?? "");
  const where = formatAddress(address);
  if (code in NETWORK_WORDS) return new ChannelCallError("unreachable", `${where} did not answer: ${NETWORK_WORDS[code]}.`);
  if (/CERT|SELF_SIGNED|ISSUER|VERIFY/.test(code)) return new ChannelCallError("untrusted", `${where} answered, but it is not a master of this cluster.`);
  return new ChannelCallError("unreachable", `${where} did not answer (${code || "connection failed"}).`);
}

/** The error an answer other than 200 carries. */
function refusalOf(address: ClusterAddress, answer: unknown): ChannelCallError {
  const refusal = answer as { code?: unknown; error?: unknown };
  return typeof refusal.code === "string" && Object.hasOwn(STATUS, refusal.code)
    ? new ChannelCallError("refused", String(refusal.error ?? "The master refused.").slice(0, 500), refusal.code as ChannelErrorCode)
    : new ChannelCallError("untrusted", `${formatAddress(address)} answered, but not as a NerdPoll master.`);
}

function post(address: ClusterAddress, call: string, body: unknown, agent: Agent, options: { timeoutMs: number; signal?: AbortSignal }): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const text = Buffer.from(JSON.stringify(body));
    const req = request(
      {
        host: address.host,
        port: address.port,
        path: `${BASE}${call}`,
        method: "POST",
        agent,
        headers: { "Content-Type": "application/json", "Content-Length": text.length },
        ...(options.signal ? { signal: options.signal } : {}),
      },
      (res) => {
        readBody(res, MAX_BODY).then(
          (answer) => {
            clearTimeout(timer);
            if (res.statusCode === 200) {
              resolve(answer);
              return;
            }
            reject(refusalOf(address, answer));
          },
          (error: unknown) => {
            clearTimeout(timer);
            reject(error instanceof ChannelRefusal ? new ChannelCallError("untrusted", `${formatAddress(address)} answered, but not as a NerdPoll master.`) : callError(address, error));
          },
        );
      },
    );
    // A deadline for the whole call. A socket timeout would not catch a peer that sends a byte now and then.
    const timer = setTimeout(() => req.destroy(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })), options.timeoutMs);
    req.on("error", (error) => {
      clearTimeout(timer);
      reject(callError(address, error));
    });
    req.end(text);
  });
}

/** A node's side: calls to the masters, over connections that stay open. */
export class ChannelClient {
  #agent: Agent;

  constructor(credentials: ClientCredentials) {
    this.#agent = ChannelClient.#agentFor(credentials);
  }

  static #agentFor(credentials: ClientCredentials): Agent {
    return new Agent({
      keepAlive: true,
      maxSockets: 64,
      // Without a resumed session, every new connection proves both certificates again.
      maxCachedSessions: 0,
      key: credentials.privateKeyPem,
      cert: credentials.certificate,
      ca: credentials.authority,
      minVersion: "TLSv1.3",
      // Our own check, in place of the host name: a master of this cluster, not a slave's certificate.
      checkServerIdentity: (_host: string, peer: PeerCertificate) => {
        const name = readNodeCertificate(new X509Certificate(peer.raw));
        if (name?.role === "master" && name.clusterId === credentials.clusterId) return undefined;
        return Object.assign(new Error("Not a master of this cluster."), { code: "ERR_CLUSTER_CERT" });
      },
    });
  }

  renew(credentials: ClientCredentials): void {
    this.#agent.destroy();
    this.#agent = ChannelClient.#agentFor(credentials);
  }

  call<T>(address: ClusterAddress, call: string, body: unknown, options: { timeoutMs: number; signal?: AbortSignal }): Promise<T> {
    return post(address, call, body, this.#agent, options) as Promise<T>;
  }

  /** Ask for an answer that is a file, and write it to `path`. Its facts come back. */
  download(address: ClusterAddress, call: string, body: unknown, path: string, signal: AbortSignal): Promise<Record<string, string | number>> {
    return new Promise((resolve, reject) => {
      const text = Buffer.from(JSON.stringify(body));
      const req = request(
        { host: address.host, port: address.port, path: `${BASE}${call}`, method: "POST", agent: this.#agent, signal, headers: { "Content-Type": "application/json", "Content-Length": text.length } },
        (res) => {
          const facts = res.headers[FACTS_HEADER];
          if (res.statusCode !== 200 || typeof facts !== "string") {
            readBody(res, JOIN_MAX_BODY).then(
              (answer) => reject(refusalOf(address, answer)),
              () => reject(new ChannelCallError("untrusted", `${formatAddress(address)} answered, but not as a NerdPoll master.`)),
            );
            return;
          }
          pipeline(res, createGunzip(), createWriteStream(path, { mode: 0o600 })).then(
            () => resolve(JSON.parse(facts) as Record<string, string | number>),
            (error: unknown) => reject(new ChannelCallError("unreachable", `The copy from ${formatAddress(address)} broke off (${errorSummary(error)}).`)),
          );
        },
      );
      req.setTimeout(FILE_IDLE_MS, () => req.destroy(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })));
      req.on("error", (error) => reject(callError(address, error)));
      req.end(text);
    });
  }

  close(): void {
    this.#agent.destroy();
  }
}

/** The authority a master presents, if it is the one the token pins: PEM. Nothing is sent to the server but the handshake. */
function pinnedAuthority(address: ClusterAddress, authority: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: address.host, port: address.port, rejectUnauthorized: false, minVersion: "TLSv1.3", timeout: timeoutMs });
    const fail = (error: unknown) => {
      socket.destroy();
      reject(callError(address, error));
    };
    socket.once("error", fail);
    socket.once("timeout", () => fail(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })));
    socket.once("secureConnect", () => {
      const issuer = socket.getPeerCertificate(true)?.issuerCertificate;
      if (!issuer?.raw || fingerprint(issuer.raw) !== authority) {
        fail(new ChannelCallError("untrusted", `${formatAddress(address)} answered, but it is not the cluster this token is for.`));
        return;
      }
      socket.destroy();
      resolve(new X509Certificate(issuer.raw).toString());
    });
  });
}

/** Ask to join: check the authority against the token's pin, then send the request over a connection that authority vouches for. */
export async function callJoin(address: ClusterAddress, authority: string, body: unknown, timeoutMs = 15_000): Promise<{ answer: unknown; authority: string }> {
  const ca = await pinnedAuthority(address, authority, timeoutMs);
  const agent = new Agent({
    ca,
    minVersion: "TLSv1.3",
    checkServerIdentity: (_host: string, peer: PeerCertificate) =>
      readNodeCertificate(new X509Certificate(peer.raw))?.role === "master" ? undefined : Object.assign(new Error("Not a master."), { code: "ERR_CLUSTER_CERT" }),
  });
  try {
    return { answer: await post(address, "join", body, agent, { timeoutMs }), authority: ca };
  } finally {
    agent.destroy();
  }
}
