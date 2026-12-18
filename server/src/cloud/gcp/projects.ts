/**
 * A GCP project ID: 6 to 30 lowercase letters, digits, and hyphens, starting
 * with a letter and not ending with a hyphen. An older project can be scoped to
 * a domain, as in example.com:my-project.
 */
export const GCP_PROJECT_ID = /^(?:[a-z0-9][a-z0-9.-]{0,61}[a-z0-9]:)?[a-z][a-z0-9-]{4,28}[a-z0-9]$/;

/** The lines that are not GCP project IDs, each as a sentence. */
export function projectErrors(lines: string[]): string[] {
  if (lines.length > 200) return ["List at most 200 projects."];
  return lines
    .filter((line) => !GCP_PROJECT_ID.test(line))
    .map((line) => `"${line.slice(0, 60)}" is not a project ID, which is 6 to 30 lowercase letters, digits, and hyphens, such as example-project.`);
}
