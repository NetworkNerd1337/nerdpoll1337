/**
 * The one port of NerdPoll (#220). Without a certificate it is a plain HTTP
 * server. With one, the first byte of each connection says what it is: a TLS
 * handshake goes on to the HTTPS server, and anything else gets an answer that
 * only says where to go. No request over plain HTTP reaches the application.
 *
 * It changes between the two while it runs. Requests under way finish.
 */
import { createServer, type IncomingMessage, type RequestListener, type Server, type ServerResponse } from "node:http";
import { createServer as createSecureServer, type Server as SecureServer } from "node:https";
import { createServer as createSocketServer, type AddressInfo, type Server as SocketServer, type Socket } from "node:net";
import { serverOptions, type DoorKeys } from "./handshake.js";

/** The first byte of a TLS handshake. */
const HANDSHAKE = 0x16;
/** How long a connection may stay silent before it says what it is, or finish its TLS handshake. */
const FIRST_BYTE_MS = 10_000;

export const HTTPS_ONLY = "This NerdPoll takes HTTPS only. Use https:// in its address.";

function end(res: ServerResponse, status: number, type: string, body: string, headers: Record<string, string> = {}): void {
  res.writeHead(status, {
    "Content-Type": type,
    "Content-Length": String(Buffer.byteLength(body)),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'",
    Connection: "close",
    ...headers,
  });
  res.end(body);
}

/** What a request over plain HTTP gets while HTTPS is on. Tokens and forms are never redirected: they crossed the network already. */
export function refusePlain(req: IncomingMessage, res: ServerResponse): void {
  const url = req.url?.startsWith("/") ? req.url : "/";
  if (/^\/api(\/|\?|$)/i.test(url)) {
    end(res, 403, "application/json; charset=utf-8", JSON.stringify({ error: HTTPS_ONLY, code: "https_required" }));
    return;
  }
  if (req.headers["x-forwarded-proto"] === "https") {
    // A redirect would go around in circles: the browser is on HTTPS already, and the proxy in between is not.
    end(res, 502, "text/plain; charset=utf-8", "NerdPoll takes HTTPS only, and the reverse proxy in front of it still connects over plain HTTP. Point the proxy at https://, or turn off HTTPS in NerdPoll.\n");
    return;
  }
  const host = req.headers.host ?? "";
  if ((req.method !== "GET" && req.method !== "HEAD") || !/^[\w.:[\]-]+$/.test(host)) {
    end(res, 403, "text/plain; charset=utf-8", `${HTTPS_ONLY}\n`);
    return;
  }
  // Temporary: a browser must not remember it, because HTTPS can be turned off again.
  end(res, 307, "text/plain; charset=utf-8", `${HTTPS_ONLY}\n`, { Location: `https://${host}${url}` });
}

export class FrontDoor {
  readonly #sockets = new Set<Socket>();
  readonly #server: SocketServer;
  readonly #plain: Server;
  #secure: SecureServer | null = null;

  constructor(private readonly app: RequestListener) {
    this.#plain = createServer((req, res) => (this.#secure ? refusePlain(req, res) : this.app(req, res)));
    // Neither inner server listens itself. This starts their watch over slow and idle connections.
    this.#plain.emit("listening");
    // As http.Server opens its own port.
    this.#server = createSocketServer({ allowHalfOpen: true, noDelay: true }, (socket) => this.#take(socket));
  }

  get secure(): boolean {
    return this.#secure !== null;
  }

  address(): AddressInfo {
    return this.#server.address() as AddressInfo;
  }

  #take(socket: Socket): void {
    this.#sockets.add(socket);
    socket.once("close", () => this.#sockets.delete(socket));
    if (!this.#secure) {
      this.#plain.emit("connection", socket);
      return;
    }
    const drop = () => socket.destroy();
    const timer = setTimeout(drop, FIRST_BYTE_MS);
    socket.once("error", drop);
    // Allowed to close its half without a word.
    socket.once("end", drop);
    socket.once("close", () => clearTimeout(timer));
    socket.once("data", (first: Buffer) => {
      clearTimeout(timer);
      socket.pause();
      socket.removeListener("error", drop);
      socket.removeListener("end", drop);
      socket.unshift(first);
      if (first[0] === HANDSHAKE && this.#secure) this.#secure.emit("connection", socket);
      else {
        this.#plain.emit("connection", socket);
        socket.resume();
      }
    });
  }

  /** Serve HTTPS with these keys, from the next connection on; null for plain HTTP. */
  setKeys(keys: DoorKeys | null): void {
    if (keys && this.#secure) {
      this.#secure.setSecureContext(serverOptions(keys));
      return;
    }
    if (keys) {
      const secure = createSecureServer({ ...serverOptions(keys), handshakeTimeout: FIRST_BYTE_MS }, (req, res) => {
        // A connection from before HTTPS was turned off or on anew: this answer is its last.
        if (this.#secure !== secure) res.setHeader("Connection", "close");
        this.app(req, res);
      });
      secure.emit("listening");
      this.#secure = secure;
      this.#plain.closeIdleConnections();
      return;
    }
    // Ends its idle connections and its timers. A request under way finishes.
    this.#secure?.close(() => undefined);
    this.#secure = null;
  }

  listen(port: number, host: string, listening?: () => void): this {
    this.#server.listen(port, host, listening);
    return this;
  }

  onError(listener: (error: Error) => void): void {
    this.#server.on("error", listener);
  }

  /** Takes no more connections. `done` runs once every one that is open has ended. */
  close(done?: () => void): void {
    this.#server.close(() => done?.());
    // Only to stop their timers: neither was listening.
    this.#plain.close(() => undefined);
    this.#secure?.close(() => undefined);
  }

  closeAllConnections(): void {
    for (const socket of this.#sockets) socket.destroy();
  }
}
