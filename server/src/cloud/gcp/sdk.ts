import compute from "@google-cloud/compute";
import { scrubKeys } from "../build.js";
import { GCP_LISTS, GCP_SCOPE, type GcpApi, type GcpApiFactory, type GcpCredential, type GcpItem, type GcpList } from "./api.js";

/**
 * The GCP seam over @google-cloud/compute, on its REST transport. One service
 * account key signs one JWT (RS256, scope compute.readonly), exchanged once at
 * oauth2.googleapis.com for an access token that every client shares. NerdPoll
 * sets no endpoint: the clients use compute.googleapis.com.
 *
 * Every item is turned into plain JSON and scrubbed of key material before it
 * leaves this file: a VPN tunnel's sharedSecret and sharedSecretHash, a Partner
 * Interconnect pairingKey.
 */

const { ExternalVpnGatewaysClient, ForwardingRulesClient, InstancesClient, InterconnectAttachmentsClient, NetworksClient, RoutersClient, SubnetworksClient, TargetVpnGatewaysClient, VpnGatewaysClient, VpnTunnelsClient } =
  compute;

/** One call's time limit. */
const TIMEOUT_MS = 30_000;
/** A list longer than this is refused rather than read without end. */
const MAX_ITEMS = 100_000;
/** Retries of a throttled or unavailable call. */
const RETRIES = 3;

/** A REST request handler, for tests: the SDK sends every request (the token exchange included) through it. */
export type GcpFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** A Compute Engine item as plain JSON: without the SDK's own `_field` markers, and without key material. */
export function plainItem(value: unknown): GcpItem {
  const strip = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(strip);
    if (item && typeof item === "object") {
      const out: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(item as Record<string, unknown>)) if (!key.startsWith("_")) out[key] = strip(entry);
      return out;
    }
    return item;
  };
  const json = JSON.parse(JSON.stringify(value ?? {})) as unknown;
  return scrubKeys(strip(json) as GcpItem);
}

/** True for an error worth retrying: HTTP 429 or 503, or gRPC RESOURCE_EXHAUSTED or UNAVAILABLE. */
export function retryable(error: unknown): boolean {
  const { code, httpStatusCode } = (error ?? {}) as { code?: unknown; httpStatusCode?: unknown };
  return httpStatusCode === 429 || httpStatusCode === 503 || code === 8 || code === 14;
}

/**
 * The SDK warns that the `credentials` option is deprecated, to stop programs
 * passing an unchecked credential file to Google. NerdPoll checks the key file
 * itself (cloud/gcp/key.ts) and passes only its client_email and
 * private_key: never a token_uri, universe domain, or external-account
 * source. Only that one warning is silenced, while the client is built.
 */
function quietly<T>(build: () => T): T {
  const warn = console.warn;
  console.warn = (...args: unknown[]) => {
    if (typeof args[0] === "string" && args[0].startsWith("The `credentials` option is deprecated")) return;
    warn(...args);
  };
  try {
    return build();
  } finally {
    console.warn = warn;
  }
}

type Paged = { listAsync?: unknown; aggregatedListAsync?: unknown };

export function gcpSdkFactory(options: { fetchImplementation?: GcpFetch; retryDelayMs?: number } = {}): GcpApiFactory {
  const delay = options.retryDelayMs ?? 1000;
  return (credential: GcpCredential): GcpApi => {
    const networks = quietly(
      () =>
        new NetworksClient({
          credentials: { client_email: credential.clientEmail, private_key: credential.privateKey },
          projectId: credential.projectId,
          scopes: [GCP_SCOPE],
          clientOptions: options.fetchImplementation ? { transporterOptions: { fetchImplementation: options.fetchImplementation } } : {},
        }),
    );
    const shared = { auth: networks.auth, projectId: credential.projectId };
    const clients = {
      networks,
      subnetworks: new SubnetworksClient(shared),
      routers: new RoutersClient(shared),
      vpnGateways: new VpnGatewaysClient(shared),
      targetVpnGateways: new TargetVpnGatewaysClient(shared),
      vpnTunnels: new VpnTunnelsClient(shared),
      externalVpnGateways: new ExternalVpnGatewaysClient(shared),
      interconnectAttachments: new InterconnectAttachmentsClient(shared),
      forwardingRules: new ForwardingRulesClient(shared),
      instances: new InstancesClient(shared),
    } satisfies Record<GcpList, unknown>;

    /** Run a read, retrying with backoff when it is throttled. A list is read again from its first page. */
    const withRetry = async <T>(read: () => Promise<T>): Promise<T> => {
      for (let attempt = 0; ; attempt += 1) {
        try {
          return await read();
        } catch (error) {
          if (attempt >= RETRIES || !retryable(error)) throw error;
          await new Promise((resolve) => setTimeout(resolve, delay * 2 ** attempt));
        }
      }
    };

    const readAll = async (project: string, list: GcpList): Promise<GcpItem[]> => {
      const client = clients[list] as Paged;
      const request = { project, maxResults: 500 };
      const call = { autoPaginate: false, timeout: TIMEOUT_MS };
      const items: GcpItem[] = [];
      const keep = (item: unknown) => {
        if (items.length >= MAX_ITEMS) throw new Error(`The ${list} list of ${project} has more than ${MAX_ITEMS} items. NerdPoll stops there.`);
        items.push(plainItem(item));
      };
      if (GCP_LISTS[list].aggregated) {
        const pages = (client.aggregatedListAsync as (req: object, opts: object) => AsyncIterable<[string, Record<string, unknown>]>).call(client, request, call);
        for await (const [, scoped] of pages) for (const item of (scoped[list] as unknown[] | undefined) ?? []) keep(item);
      } else {
        const pages = (client.listAsync as (req: object, opts: object) => AsyncIterable<unknown>).call(client, request, call);
        for await (const item of pages) keep(item);
      }
      return items;
    };

    return {
      async signIn() {
        await networks.auth.getAccessToken();
      },
      list: (project, list) => withRetry(() => readAll(project, list)),
      routerStatus: (project, region, router) =>
        withRetry(async () => {
          const [response] = await clients.routers.getRouterStatus({ project, region, router }, { timeout: TIMEOUT_MS });
          return plainItem(response.result ?? {});
        }),
      close() {
        for (const client of Object.values(clients)) void client.close().catch(() => undefined);
      },
    };
  };
}
