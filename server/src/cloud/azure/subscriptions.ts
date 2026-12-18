const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The lines that are not Azure subscription IDs, each as a sentence. */
export function subscriptionErrors(lines: string[]): string[] {
  if (lines.length > 200) return ["List at most 200 subscriptions."];
  return lines.filter((line) => !GUID.test(line)).map((line) => `"${line.slice(0, 60)}" is not a subscription ID, which is a GUID such as 00000000-0000-0000-0000-000000000000.`);
}
