import type { ResolvedCredential } from "../credentials/store.js";
import { arubaCentralApi } from "./arubaCentral.js";
import { catalystCenterApi } from "./catalystCenter.js";
import { controllerReader, type ControllerGet, type ControllerSignIn, type ReaderOptions } from "./http.js";
import { merakiApi } from "./meraki.js";
import { mistApi } from "./mist.js";
import type { ControllerApi } from "./model.js";
import { proxmoxApi } from "./proxmox.js";
import { CONTROLLERS, isController, type ControllerKind } from "./products.js";
import { tokenHeaders, vcenterStatus, type SIGN_INS } from "./signIn.js";
import { unifiApi } from "./unifi.js";
import { vcenterApi } from "./vcenter.js";

export type ControllerCredential = Extract<ResolvedCredential, { kind: ControllerKind }>;

export const isControllerCredential = (credential: ResolvedCredential): credential is ControllerCredential => isController(credential.kind);

export type ControllerTransport = { get: ControllerGet; signIn: ControllerSignIn };

/** Open a controller with its credential. Nothing is sent until the first read. */
export function openController(credential: ControllerCredential, transport: ControllerTransport, options: { sleep?: (ms: number) => Promise<void>; stopped?: () => boolean } = {}): ControllerApi {
  const { kind, url: base, caCertificate, tlsServerName } = credential;
  const who = CONTROLLERS[kind].whoInFull;
  const reader = (headers: ReaderOptions["headers"], statusOf?: ReaderOptions["statusOf"]) => controllerReader({ base, headers, who, statusOf, transport: transport.get, caCertificate, tlsServerName, ...options });
  const token = (product: keyof typeof SIGN_INS) =>
    tokenHeaders({ product, base, name: credential.username, secret: credential.secret, who, caCertificate, tlsServerName, transport: transport.signIn, ...options });
  switch (kind) {
    case "unifi":
      return unifiApi(reader({ "x-api-key": credential.secret }));
    case "meraki":
      return merakiApi(reader({ authorization: `Bearer ${credential.secret}` }));
    case "mist":
      return mistApi(reader({ authorization: `Token ${credential.secret}` }));
    case "aruba_central":
      return arubaCentralApi(reader(token(kind)));
    case "catalyst_center":
      return catalystCenterApi(reader(token(kind)));
    case "vcenter":
      return vcenterApi(reader(token(kind), vcenterStatus));
    case "proxmox":
      return proxmoxApi(reader({ authorization: `PVEAPIToken=${credential.username}=${credential.secret}` }), credential.id);
  }
}
