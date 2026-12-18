/** AWS region names: us-east-1, eu-central-2, ap-southeast-4, us-gov-west-1, cn-north-1, and the like. */
const REGION = /^[a-z]{2}(-[a-z]+)+-\d{1,2}$/;

/** Errors for a list of region names, one message per bad line. */
export function regionErrors(regions: string[]): string[] {
  const errors: string[] = [];
  if (regions.length > 40) errors.push(`List at most 40 regions (${regions.length} given).`);
  for (const region of regions) {
    if (!REGION.test(region)) errors.push(`"${region.slice(0, 40)}" is not an AWS region name such as us-east-1.`);
  }
  return errors;
}

/** The partition of a region, for building ARNs and choosing STS endpoints. */
export function partitionOf(region: string): "aws" | "aws-us-gov" | "aws-cn" {
  if (region.startsWith("us-gov-")) return "aws-us-gov";
  if (region.startsWith("cn-")) return "aws-cn";
  return "aws";
}

/** The region NerdPoll asks STS in: the first region in scope, or us-east-1. */
export function stsRegion(regions: string[]): string {
  return regions[0] ?? "us-east-1";
}
