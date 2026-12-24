// A fake gNMI device on 127.0.0.1 (#155), for the tests and the lab: a real gRPC server speaking OpenConfig's gNMI
// over TLS (certificates from certs.ts, made in memory when it starts) or plain text. It answers Capabilities and
// Get from a table of paths, checks the user name and password a device would, and records every call it gets. It
// also answers Set and Subscribe, only to record that something asked: the tests check no NerdPoll call ever does.
import * as grpc from "@grpc/grpc-js";
import { gnmiCodec, gnmiPathString, gnmiRoot, parseGnmiPath, type GnmiModel } from "../src/discovery/gnmi.js";
import type { MadeCertificate } from "./certs.js";

export type FakeGnmiDevice = {
  /** When set, every call must carry this user name and password as metadata, or it is refused UNAUTHENTICATED. */
  username?: string;
  password?: string;
  version?: string;
  encodings?: string[];
  models?: GnmiModel[];
  /** Path → the JSON value Get answers for it, sent as json_ietf_val. A Get for a path answers every entry under it. */
  paths?: Record<string, unknown>;
  /** Each call waits this long first, for timeouts. */
  delayMs?: number;
};

export type FakeGnmiCall = { method: string; paths: string[]; encoding: string; username: string; clientCertificate: boolean };

export type FakeGnmiTls = {
  /** The device's certificate. */
  leaf: MadeCertificate;
  /** When set, the device asks for a client certificate signed by this CA, and refuses a connection without one. */
  clientCa?: MadeCertificate;
};

export type FakeGnmi = { port: number; calls: FakeGnmiCall[]; device: FakeGnmiDevice; close(): Promise<void> };

export const OPENCONFIG_MODELS: GnmiModel[] = [
  { name: "openconfig-interfaces", organization: "OpenConfig working group", version: "3.7.1" },
  { name: "openconfig-lldp", organization: "OpenConfig working group", version: "0.2.1" },
  { name: "openconfig-network-instance", organization: "OpenConfig working group", version: "4.4.1" },
  { name: "openconfig-platform", organization: "OpenConfig working group", version: "0.24.0" },
  { name: "openconfig-system", organization: "OpenConfig working group", version: "2.1.0" },
  { name: "example-vendor-extensions", organization: "Example Networks", version: "1.0.0" },
];

function definition(): grpc.ServiceDefinition {
  const root = gnmiRoot();
  const unary = (name: string, request: string, response: string) => {
    const inCodec = gnmiCodec(root.lookupType(`gnmi.${request}`));
    const outCodec = gnmiCodec(root.lookupType(`gnmi.${response}`));
    return {
      path: `/gnmi.gNMI/${name}`,
      requestStream: name === "Subscribe",
      responseStream: name === "Subscribe",
      requestSerialize: inCodec.serialize,
      requestDeserialize: inCodec.deserialize,
      responseSerialize: outCodec.serialize,
      responseDeserialize: outCodec.deserialize,
    };
  };
  return {
    Capabilities: unary("Capabilities", "CapabilityRequest", "CapabilityResponse"),
    Get: unary("Get", "GetRequest", "GetResponse"),
    Set: unary("Set", "SetRequest", "SetResponse"),
    Subscribe: unary("Subscribe", "SubscribeRequest", "SubscribeResponse"),
  };
}

type Elem = { name: string; key?: Record<string, string> };
const pathOf = (path: { elem?: Elem[] } | null | undefined) => gnmiPathString(path?.elem ?? []);

export async function startFakeGnmi(device: FakeGnmiDevice, tls: FakeGnmiTls | "plaintext"): Promise<FakeGnmi> {
  const calls: FakeGnmiCall[] = [];
  const server = new grpc.Server();
  const record = (method: string, call: grpc.ServerUnaryCall<Record<string, unknown>, unknown> | grpc.ServerDuplexStream<Record<string, unknown>, unknown>, paths: string[], encoding = "") => {
    const metadata = call.metadata.getMap();
    calls.push({
      method,
      paths,
      encoding,
      username: String(metadata.username ?? ""),
      clientCertificate: Boolean((call as unknown as { getAuthContext?: () => { sslPeerCertificate?: unknown } }).getAuthContext?.()?.sslPeerCertificate),
    });
    return metadata;
  };
  const refusal = (metadata: grpc.MetadataValue | Record<string, grpc.MetadataValue>) => {
    const map = metadata as Record<string, grpc.MetadataValue>;
    if (device.username === undefined) return null;
    if (map.username !== device.username || map.password !== device.password) return { code: grpc.status.UNAUTHENTICATED, details: "authentication failed" };
    return null;
  };
  const later = (fn: () => void) => (device.delayMs ? setTimeout(fn, device.delayMs) : fn());
  server.addService(definition(), {
    Capabilities: (call: grpc.ServerUnaryCall<Record<string, unknown>, unknown>, callback: grpc.sendUnaryData<unknown>) => {
      const refused = refusal(record("Capabilities", call, []));
      later(() =>
        refused
          ? callback(refused)
          : callback(null, { supported_models: device.models ?? OPENCONFIG_MODELS, supported_encodings: device.encodings ?? ["JSON", "JSON_IETF", "PROTO"], gNMI_version: device.version ?? "0.10.0" }),
      );
    },
    Get: (call: grpc.ServerUnaryCall<Record<string, unknown>, unknown>, callback: grpc.sendUnaryData<unknown>) => {
      const request = call.request as { path?: { elem?: Elem[] }[]; prefix?: { elem?: Elem[] }; encoding?: string };
      const prefix = request.prefix?.elem ?? [];
      const asked = (request.path ?? []).map((path) => gnmiPathString([...prefix, ...(path.elem ?? [])]));
      const refused = refusal(record("Get", call, asked, String(request.encoding ?? "")));
      later(() => {
        if (refused) return callback(refused);
        const table = device.paths ?? {};
        const update: { path: { elem: Elem[] }; val: { json_ietf_val: Buffer } }[] = [];
        for (const path of asked) {
          const under = Object.keys(table).filter((key) => key === path || key.startsWith(`${path}/`) || path === "/");
          if (under.length === 0) return callback({ code: grpc.status.NOT_FOUND, details: `no data at ${path}` });
          for (const key of under) update.push({ path: { elem: parseGnmiPath(key) }, val: { json_ietf_val: Buffer.from(JSON.stringify(table[key])) } });
        }
        callback(null, { notification: [{ timestamp: String(BigInt(Date.now()) * 1_000_000n), update }] });
      });
    },
    Set: (call: grpc.ServerUnaryCall<Record<string, unknown>, unknown>, callback: grpc.sendUnaryData<unknown>) => {
      record("Set", call, []);
      callback({ code: grpc.status.PERMISSION_DENIED, details: "the fake device takes no Set" });
    },
    Subscribe: (call: grpc.ServerDuplexStream<Record<string, unknown>, unknown>) => {
      record("Subscribe", call, []);
      call.emit("error", { code: grpc.status.UNIMPLEMENTED, details: "the fake device takes no Subscribe" });
      call.end();
    },
  });
  const credentials =
    tls === "plaintext"
      ? grpc.ServerCredentials.createInsecure()
      : grpc.ServerCredentials.createSsl(
          tls.clientCa ? Buffer.from(tls.clientCa.cert) : null,
          [{ private_key: Buffer.from(tls.leaf.key), cert_chain: Buffer.from(tls.leaf.cert) }],
          Boolean(tls.clientCa),
        );
  const port = await new Promise<number>((resolve, reject) => server.bindAsync("127.0.0.1:0", credentials, (error, bound) => (error ? reject(error) : resolve(bound))));
  return {
    port,
    calls,
    device,
    close: () => new Promise<void>((resolve) => server.tryShutdown(() => resolve())),
  };
}

/** A path table key, for readability in tests: the same as parseGnmiPath then gnmiPathString. */
export const pathKey = (path: string) => pathOf({ elem: parseGnmiPath(path) });
