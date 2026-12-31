/** The clouds NerdPoll reads: a kind of network, and polled_via on their resources. Apart from the cloud code, which a polling agent does not hold. */
export type CloudProvider = "aws" | "azure" | "gcp";
export const CLOUD_PROVIDERS: readonly CloudProvider[] = ["aws", "azure", "gcp"];
export const isCloudProvider = (kind: string): kind is CloudProvider => (CLOUD_PROVIDERS as readonly string[]).includes(kind);
/** The providers as an SQL list, for `IN`. */
export const CLOUD_SQL = "('aws', 'azure', 'gcp')";
