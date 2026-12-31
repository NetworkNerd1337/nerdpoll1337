/**
 * The guide each page's Docs button opens (#243), as in NerdGram: at the section about that page. The dashboard is the
 * only page that opens the index. client/test/docs.test.ts checks that each is a section of a guide that ships.
 */
export const PAGE_DOCS = {
  dashboard: "docs/README.md",
  devices: "docs/features.md#devices",
  device: "docs/features.md#device-details",
  map: "docs/features.md#map",
  subnets: "docs/features.md#subnets-and-vlans",
  configurations: "docs/configurations.md",
  changes: "docs/features.md#changes",
  checks: "docs/nerdgram.md#the-checks-page",
  networks: "docs/features.md#networks",
  scans: "docs/features.md#scans",
  scan: "docs/features.md#scan-details",
  credentials: "docs/features.md#credentials",
  mibs: "docs/features.md#mibs-and-vendors",
  crypto: "docs/crypto.md",
  cbom: "docs/cbom.md",
  settings: "docs/features.md#settings-and-outputs",
  cluster: "docs/distributed.md#the-cluster-page",
  clusterNode: "docs/distributed.md#the-page-of-a-node",
  users: "docs/users.md",
  tokens: "docs/features.md#api-tokens",
  audit: "docs/users.md#audit-log",
  profile: "docs/features.md#your-profile",
} as const;

export type DocsPage = keyof typeof PAGE_DOCS;

/** The address in NerdPoll of a guide, by its path in the repository, with an optional #section. */
export const guideHref = (target: string): string => `/docs/${target}`;
