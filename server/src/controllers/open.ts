import type { ResolvedCredential } from "../credentials/store.js";
import { controllerReader, type ControllerGet } from "./http.js";
import { merakiApi } from "./meraki.js";
import type { ControllerApi } from "./model.js";
import { isController, type ControllerKind } from "./products.js";
import { unifiApi } from "./unifi.js";

export type ControllerCredential = Extract<ResolvedCredential, { kind: ControllerKind }>;

export const isControllerCredential = (credential: ResolvedCredential): credential is ControllerCredential => isController(credential.kind);

/** Open a controller with its credential. Nothing is sent until the first read. */
export function openController(credential: ControllerCredential, transport: ControllerGet, options: { sleep?: (ms: number) => Promise<void>; stopped?: () => boolean } = {}): ControllerApi {
  const common = { base: credential.url, transport, caCertificate: credential.caCertificate, tlsServerName: credential.tlsServerName, ...options };
  if (credential.kind === "unifi") return unifiApi(controllerReader({ ...common, headers: { "x-api-key": credential.apiKey } }));
  return merakiApi(controllerReader({ ...common, headers: { authorization: `Bearer ${credential.apiKey}` } }));
}
