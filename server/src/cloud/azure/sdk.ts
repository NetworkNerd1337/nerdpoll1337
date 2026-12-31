import { ResourceGraphClient } from "@azure/arm-resourcegraph";
import { ClientSecretCredential } from "@azure/identity";
import {
  AZURE_CLOUDS,
  AZURE_SUBSCRIPTIONS_QUERY,
  azureResourcesQuery,
  scrubKeys,
  type AzureApi,
  type AzureApiFactory,
  type AzureCredential,
  type AzureResource,
  type AzureSubscription,
} from "./api.js";

/** A guard against a paging loop: 500 pages of 1000 rows. */
const MAX_PAGES = 500;
const PAGE_SIZE = 1000;
const REQUEST_TIMEOUT_MS = 30_000;

type Row = Record<string, unknown>;
/** The SDK's HTTP client, as its credential options name it. */
type HttpClient = NonNullable<NonNullable<ConstructorParameters<typeof ClientSecretCredential>[3]>["httpClient"]>;

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

/** A Resource Graph row as an AzureResource, with key material removed before anything else sees it. */
export function toAzureResource(row: Row): AzureResource {
  const tags: Record<string, string> = {};
  for (const [key, value] of Object.entries(record(row.tags))) if (typeof value === "string") tags[key] = value;
  return {
    id: text(row.id).toLowerCase(),
    name: text(row.name),
    type: text(row.type).toLowerCase(),
    location: text(row.location).toLowerCase(),
    resourceGroup: text(row.resourceGroup),
    subscriptionId: text(row.subscriptionId).toLowerCase(),
    tags,
    sku: scrubKeys(record(row.sku)),
    properties: scrubKeys(record(row.properties)),
  };
}

/**
 * The Azure SDK behind the AzureApi seam: a client-secret credential (the
 * OAuth 2.0 client-credentials flow with the sign-in of the credential's cloud,
 * its token cached in memory until shortly before it expires) and the Resource
 * Graph client on that cloud's Resource Manager (AZURE_CLOUDS). The SDK's pipeline retries throttled
 * requests (HTTP 429) after the Retry-After the service sends.
 *
 * httpClient replaces the network, for tests with canned responses.
 */
export function azureSdkFactory(options: { httpClient?: HttpClient } = {}): AzureApiFactory {
  return (credential: AzureCredential): AzureApi => {
    const common = options.httpClient ? { httpClient: options.httpClient } : {};
    const { signIn, manager } = AZURE_CLOUDS[credential.cloud];
    const identity = new ClientSecretCredential(credential.tenantId, credential.clientId, credential.clientSecret, {
      ...common,
      authorityHost: `https://${signIn}`,
      // Each cloud's authority is known; no discovery call is needed.
      disableInstanceDiscovery: true,
      retryOptions: { maxRetries: 2 },
    });
    const client = new ResourceGraphClient(identity, {
      ...common,
      endpoint: `https://${manager}`,
      // The SDK asks for the worldwide cloud's token unless it is told.
      credentials: { scopes: [`https://${manager}/.default`] },
      retryOptions: { maxRetries: 3 },
    });

    const query = async (body: { query: string; subscriptions?: string[] }): Promise<Row[]> => {
      const rows: Row[] = [];
      let skipToken: string | undefined;
      for (let page = 0; page < MAX_PAGES; page += 1) {
        const response = await client.resources(
          { ...body, options: { top: PAGE_SIZE, ...(skipToken ? { skipToken } : {}) } },
          { requestOptions: { timeout: REQUEST_TIMEOUT_MS } },
        );
        const data: unknown = response.data;
        if (Array.isArray(data)) rows.push(...(data as Row[]));
        skipToken = response.skipToken;
        if (!skipToken) return rows;
      }
      throw new Error(`Resource Graph returned more than ${MAX_PAGES} pages.`);
    };

    return {
      async subscriptions(): Promise<AzureSubscription[]> {
        const rows = await query({ query: AZURE_SUBSCRIPTIONS_QUERY });
        return rows.map((row) => ({ id: text(row.subscriptionId).toLowerCase(), name: text(row.name), state: text(row.state) })).filter((row) => row.id);
      },
      async resources(subscriptionId, types) {
        const rows = await query({ query: azureResourcesQuery(types), subscriptions: [subscriptionId] });
        return rows.map(toAzureResource);
      },
      close() {},
    };
  };
}
