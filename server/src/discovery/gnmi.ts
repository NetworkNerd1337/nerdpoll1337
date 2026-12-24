// gNMI (#155): the seam discovery reads devices through over gNMI, as SnmpClientFactory and SshRunner are for SNMP
// and SSH. The client is read-only by construction: its gRPC service definition holds only Capabilities and Get, so
// there is no method that could send a Set, whatever OpenConfig's gnmi.proto defines (GNMI_METHODS, gnmi.test.ts).
// TLS is on unless a credential asks for plain text, and the device's certificate is always checked: against the
// credential's CA when it has one, otherwise against the system's trusted roots. Nothing here skips that check.
import { createPrivateKey } from "node:crypto";
import { isIP } from "node:net";
import { createRequire } from "node:module";
import * as grpc from "@grpc/grpc-js";
import protobuf from "protobufjs";
import type { ResolvedCredential } from "../credentials/store.js";
import { errorSummary } from "../http.js";
import { GNMI_EXT_PROTO, GNMI_PROTO } from "./gnmiProto.js";

/** The IANA port for gNMI. 57400 (Cisco, Nokia) and 6030 (Arista) are common too. */
export const GNMI_DEFAULT_PORT = 9339;
/** The only gNMI calls NerdPoll makes. Never Set; Subscribe is not used either. */
export const GNMI_METHODS = ["Capabilities", "Get"] as const;
/** The largest answer a Get may bring: a big chassis's /interfaces in JSON can pass gRPC's 4 MiB default. */
export const GNMI_MAX_MESSAGE_BYTES = 64 * 1024 * 1024;

export type GnmiCredential = Extract<ResolvedCredential, { kind: "gnmi" }>;
export type GnmiTarget = { host: string; port: number; timeoutMs: number };
export type GnmiModel = { name: string; organization: string; version: string };
export type GnmiCapabilities = { version: string; encodings: string[]; models: GnmiModel[]; tls: boolean };
export type GnmiEncoding = "JSON_IETF" | "JSON";
/** One value a Get returned: its whole path (prefix included) as a gNMI path string, and the decoded value. */
export type GnmiUpdate = { path: string; value: unknown };

export interface GnmiClient {
  capabilities(): Promise<GnmiCapabilities>;
  get(paths: string[], encoding: GnmiEncoding): Promise<GnmiUpdate[]>;
  close(): void;
}
export type GnmiClientFactory = (target: GnmiTarget, credential: GnmiCredential) => GnmiClient;

export type GnmiErrorKind = "unreachable" | "refused" | "tls" | "auth" | "timeout" | "unsupported" | "invalid" | "failed";

/** A gNMI failure, in words for the scan log and the credential test. Never holds a secret or a file path. */
export class GnmiError extends Error {
  constructor(
    message: string,
    readonly kind: GnmiErrorKind,
  ) {
    super(message);
    this.name = "GnmiError";
  }
}

// --- Messages -------------------------------------------------------------------------------------------------

type Messages = Record<"CapabilityRequest" | "CapabilityResponse" | "GetRequest" | "GetResponse", protobuf.Type>;
let messages: Messages | undefined;
let parsedRoot: protobuf.Root | undefined;

/**
 * The parsed protos, for tests: the fake gNMI server answers Set and Subscribe with them to prove no client sends
 * either. The client itself uses only gnmiMessages().
 */
export function gnmiRoot(): protobuf.Root {
  gnmiMessages();
  return parsedRoot!;
}

/** The gNMI message types, parsed once from the vendored protos (gnmiProto.ts). */
export function gnmiMessages(): Messages {
  if (messages) return messages;
  const require = createRequire(import.meta.url);
  const root = new protobuf.Root();
  // gnmi.proto imports descriptor.proto (for its gnmi_service file option), any.proto, and, through gnmi_ext.proto,
  // duration.proto. protobufjs carries all three.
  root.addJSON((require("protobufjs/google/protobuf/descriptor.json") as { nested: protobuf.INamespace["nested"] }).nested!);
  root.addJSON(protobuf.common.get("google/protobuf/any.proto")!.nested!);
  root.addJSON(protobuf.common.get("google/protobuf/duration.proto")!.nested!);
  protobuf.parse(GNMI_EXT_PROTO, root, { keepCase: true });
  protobuf.parse(GNMI_PROTO, root, { keepCase: true });
  root.resolveAll();
  parsedRoot = root;
  messages = {
    CapabilityRequest: root.lookupType("gnmi.CapabilityRequest"),
    CapabilityResponse: root.lookupType("gnmi.CapabilityResponse"),
    GetRequest: root.lookupType("gnmi.GetRequest"),
    GetResponse: root.lookupType("gnmi.GetResponse"),
  };
  return messages;
}

const TO_OBJECT: protobuf.IConversionOptions = { enums: String, longs: String, bytes: Buffer, defaults: true, oneofs: true, arrays: true };

/** Encodes and decodes one message type, for gRPC. */
export function gnmiCodec(type: protobuf.Type) {
  return {
    serialize: (value: object): Buffer => Buffer.from(type.encode(type.fromObject(value)).finish()),
    deserialize: (bytes: Buffer): Record<string, unknown> => type.toObject(type.decode(bytes), TO_OBJECT),
  };
}

function method(name: (typeof GNMI_METHODS)[number], request: protobuf.Type, response: protobuf.Type): grpc.MethodDefinition<object, Record<string, unknown>> {
  const inCodec = gnmiCodec(request);
  const outCodec = gnmiCodec(response);
  return {
    path: `/gnmi.gNMI/${name}`,
    requestStream: false,
    responseStream: false,
    requestSerialize: inCodec.serialize,
    requestDeserialize: inCodec.deserialize,
    responseSerialize: outCodec.serialize,
    responseDeserialize: outCodec.deserialize,
  };
}

/**
 * The gRPC service definition NerdPoll's client is built from: Capabilities and Get, and nothing else. A test
 * checks its keys are exactly GNMI_METHODS.
 */
export function gnmiReadOnlyService(): grpc.ServiceDefinition {
  const m = gnmiMessages();
  return {
    Capabilities: method("Capabilities", m.CapabilityRequest, m.CapabilityResponse),
    Get: method("Get", m.GetRequest, m.GetResponse),
  };
}

// --- Paths ----------------------------------------------------------------------------------------------------

export type PathElem = { name: string; key: Record<string, string> };

/**
 * A gNMI path string, such as /interfaces/interface[name=Ethernet1/1]/state, as path elements. A key's value may
 * hold / and =; ] and \ in it are escaped with \.
 */
export function parseGnmiPath(text: string): PathElem[] {
  const elems: PathElem[] = [];
  let i = text.startsWith("/") ? 1 : 0;
  while (i < text.length) {
    let name = "";
    while (i < text.length && text[i] !== "/" && text[i] !== "[") name += text[i++];
    const key: Record<string, string> = {};
    while (text[i] === "[") {
      i++;
      let keyName = "";
      while (i < text.length && text[i] !== "=") keyName += text[i++];
      if (text[i] !== "=") throw new GnmiError(`The path ${text} has a key without a value.`, "invalid");
      i++;
      let value = "";
      while (i < text.length && text[i] !== "]") {
        if (text[i] === "\\" && i + 1 < text.length) i++;
        value += text[i++];
      }
      if (text[i] !== "]") throw new GnmiError(`The path ${text} has a key that is not closed with ].`, "invalid");
      i++;
      key[keyName] = value;
    }
    if (!name) throw new GnmiError(`The path ${text} has an empty element.`, "invalid");
    elems.push({ name, key });
    if (text[i] === "/") i++;
  }
  return elems;
}

/** Path elements as a gNMI path string, keys in the order given. */
export function gnmiPathString(elems: { name: string; key?: Record<string, string> | null }[]): string {
  return (
    "/" +
    elems
      .map((elem) => elem.name + Object.entries(elem.key ?? {}).map(([name, value]) => `[${name}=${value.replace(/[\\\]]/g, (c) => `\\${c}`)}]`).join(""))
      .join("/")
  );
}

// --- Values ---------------------------------------------------------------------------------------------------

type TypedValue = Record<string, unknown> & { value?: string };

function numberOf(text: unknown): number | string {
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : String(text);
}

/** A TypedValue as plain data: JSON values parsed, numbers as numbers (as strings past 2^53), bytes as base64. */
export function decodeTypedValue(typed: TypedValue | null | undefined): unknown {
  if (!typed || !typed.value) return null;
  const raw = typed[typed.value];
  switch (typed.value) {
    case "json_ietf_val":
    case "json_val": {
      const text = Buffer.from(raw as Buffer).toString("utf8");
      try {
        return JSON.parse(text);
      } catch {
        throw new GnmiError("The device sent a JSON value that does not parse.", "invalid");
      }
    }
    case "string_val":
    case "ascii_val":
      return String(raw);
    case "int_val":
    case "uint_val":
      return numberOf(raw);
    case "bool_val":
      return Boolean(raw);
    case "float_val":
    case "double_val":
      return Number(raw);
    case "decimal_val": {
      const { digits, precision } = raw as { digits: string; precision: number };
      return Number(digits) / 10 ** precision;
    }
    case "bytes_val":
      return Buffer.from(raw as Buffer).toString("base64");
    case "leaflist_val":
      return ((raw as { element?: TypedValue[] }).element ?? []).map((element) => decodeTypedValue(element));
    default:
      // any_val and proto_bytes need the device's own protos: NerdPoll asks for JSON, so it does not read them.
      return null;
  }
}

type WirePath = { elem?: { name: string; key?: Record<string, string> }[] } | null;
type WireNotification = { prefix?: WirePath; update?: { path?: WirePath; val?: TypedValue }[] };

/** A GetResponse's notifications as updates, each with its prefix joined to its path. */
export function updatesOf(response: Record<string, unknown>): GnmiUpdate[] {
  const updates: GnmiUpdate[] = [];
  for (const notification of (response.notification as WireNotification[] | undefined) ?? []) {
    const prefix = notification.prefix?.elem ?? [];
    for (const update of notification.update ?? []) {
      updates.push({ path: gnmiPathString([...prefix, ...(update.path?.elem ?? [])]), value: decodeTypedValue(update.val) });
    }
  }
  return updates;
}

// --- Errors ---------------------------------------------------------------------------------------------------

const TLS_FAILURE = /certificate|self[- ]signed|ssl|tls|handshake|altname|unable to verify|wrong version number|CERT_/i;

/** A gRPC failure as a GnmiError, in words a network engineer can act on. */
export function gnmiErrorOf(error: unknown, target: GnmiTarget): GnmiError {
  if (error instanceof GnmiError) return error;
  const where = `${target.host}:${target.port}`;
  const status = (error as { code?: unknown }).code;
  const details = errorSummary(new Error(String((error as { details?: unknown }).details ?? (error as Error).message ?? error))).replace(/^Error: /, "");
  switch (status) {
    case grpc.status.DEADLINE_EXCEEDED:
      return new GnmiError(`No gNMI answer from ${where} within ${Math.round(target.timeoutMs / 1000)} seconds.`, "timeout");
    case grpc.status.UNAUTHENTICATED:
      return new GnmiError(`${where} refused the user name or password: ${details}`, "auth");
    case grpc.status.PERMISSION_DENIED:
      return new GnmiError(`${where} does not let this user read over gNMI: ${details}`, "auth");
    case grpc.status.UNIMPLEMENTED:
      return new GnmiError(`${where} does not offer this gNMI call: ${details}`, "unsupported");
    case grpc.status.INVALID_ARGUMENT:
    case grpc.status.NOT_FOUND:
      return new GnmiError(`${where} did not take the request: ${details}`, "invalid");
    case grpc.status.UNAVAILABLE:
      if (TLS_FAILURE.test(details)) return new GnmiError(`The TLS handshake with ${where} failed: ${details}`, "tls");
      if (/ECONNREFUSED|refused/i.test(details)) return new GnmiError(`Nothing answers gNMI at ${where}: the connection was refused.`, "refused");
      return new GnmiError(`${where} could not be reached over gNMI: ${details}`, "unreachable");
    default:
      return new GnmiError(`gNMI with ${where} failed: ${details}`, "failed");
  }
}

// --- The client -----------------------------------------------------------------------------------------------

const GnmiServiceClient = (() => {
  let constructor: grpc.ServiceClientConstructor | undefined;
  return () => (constructor ??= grpc.makeGenericClientConstructor(gnmiReadOnlyService(), "gNMI"));
})();

/** The address gRPC dials: an IP as itself, so no DNS is asked; a name through DNS. */
function grpcTarget(host: string, port: number): string {
  const family = isIP(host);
  if (family === 6) return `ipv6:[${host}]:${port}`;
  if (family === 4) return `ipv4:${host}:${port}`;
  return `dns:${host}:${port}`;
}

/** The client key as PKCS #8 PEM, decrypted with its passphrase when it has one. */
function clientKey(credential: GnmiCredential): Buffer | null {
  if (!credential.clientKey) return null;
  try {
    const key = createPrivateKey({ key: credential.clientKey, format: "pem", ...(credential.passphrase ? { passphrase: credential.passphrase } : {}) });
    return Buffer.from(key.export({ format: "pem", type: "pkcs8" }) as string);
  } catch {
    throw new GnmiError("The credential's client key could not be read. Check the key and its passphrase.", "invalid");
  }
}

function channelCredentials(credential: GnmiCredential): grpc.ChannelCredentials {
  if (credential.plaintext) return grpc.credentials.createInsecure();
  const key = clientKey(credential);
  const cert = credential.clientCertificate ? Buffer.from(credential.clientCertificate) : null;
  if ((key === null) !== (cert === null)) throw new GnmiError("Mutual TLS needs both the client certificate and its key.", "invalid");
  return grpc.credentials.createSsl(credential.caCertificate ? Buffer.from(credential.caCertificate) : null, key, cert);
}

/**
 * A gNMI client over gRPC. connect is where to dial (the device itself, or in tests and the lab a stand-in on
 * 127.0.0.1); the certificate is checked against the credential's TLS name, or else the device's address.
 */
export function grpcGnmiClient(target: GnmiTarget, credential: GnmiCredential, connect: { host: string; port: number } = target): GnmiClient {
  const serverName = credential.tlsServerName || target.host;
  const options: grpc.ChannelOptions = {
    "grpc.max_receive_message_length": GNMI_MAX_MESSAGE_BYTES,
    "grpc.enable_retries": 0,
    // gRPC would check the certificate against the dialled address; the device's name is what it must prove.
    ...(credential.plaintext ? {} : { "grpc.ssl_target_name_override": serverName, "grpc.default_authority": serverName }),
  };
  let client: grpc.Client | undefined;
  const open = () => {
    if (client) return client;
    const Client = GnmiServiceClient();
    client = new Client(grpcTarget(connect.host, connect.port), channelCredentials(credential), options);
    return client;
  };
  const metadata = () => {
    const meta = new grpc.Metadata();
    if (credential.username) meta.set("username", credential.username);
    if (credential.password) meta.set("password", credential.password);
    return meta;
  };
  const call = (name: (typeof GNMI_METHODS)[number], request: object) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      let unary: grpc.Client;
      try {
        unary = open();
      } catch (error) {
        reject(gnmiErrorOf(error, target));
        return;
      }
      // The generic client names its methods as the service definition does: Capabilities and Get, nothing else.
      const fn = (unary as unknown as Record<string, (...args: unknown[]) => unknown>)[name]!;
      fn.call(unary, request, metadata(), { deadline: Date.now() + target.timeoutMs }, (error: unknown, response: Record<string, unknown>) =>
        error ? reject(gnmiErrorOf(error, target)) : resolve(response),
      );
    });
  return {
    async capabilities() {
      const response = await call("Capabilities", {});
      return {
        version: String(response.gNMI_version ?? ""),
        encodings: ((response.supported_encodings as string[] | undefined) ?? []).map(String),
        models: ((response.supported_models as GnmiModel[] | undefined) ?? []).map((model) => ({
          name: String(model.name ?? ""),
          organization: String(model.organization ?? ""),
          version: String(model.version ?? ""),
        })),
        tls: !credential.plaintext,
      };
    },
    async get(paths, encoding) {
      const response = await call("Get", { path: paths.map((path) => ({ elem: parseGnmiPath(path) })), encoding, type: "ALL" });
      try {
        return updatesOf(response);
      } catch (error) {
        throw gnmiErrorOf(error, target);
      }
    },
    close() {
      client?.close();
      client = undefined;
    },
  };
}

/** The factory discovery uses: dials each device itself. */
export const grpcGnmiFactory: GnmiClientFactory = (target, credential) => grpcGnmiClient(target, credential);

/**
 * For tests and the lab: dials 127.0.0.1 in place of the device, from a table of address to port to local port,
 * and still checks the certificate against the device's name. A device not in the table is refused at once: no
 * connection to a documentation address is ever tried.
 */
export function redirectGnmiFactory(table: Record<string, Record<number, number>>): GnmiClientFactory {
  return (target, credential) => {
    const local = table[target.host]?.[target.port];
    if (local === undefined) {
      const refused = () => Promise.reject(new GnmiError(`Nothing answers gNMI at ${target.host}:${target.port}: the connection was refused.`, "refused"));
      return { capabilities: refused, get: refused, close() {} };
    }
    return grpcGnmiClient(target, credential, { host: "127.0.0.1", port: local });
  };
}
