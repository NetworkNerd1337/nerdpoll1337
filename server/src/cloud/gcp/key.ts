import { createPrivateKey } from "node:crypto";
import { GCP_PROJECT_ID } from "./projects.js";

/** What NerdPoll keeps of a service account key file. The rest of the file is dropped. */
export type GcpKey = { clientEmail: string; privateKey: string; projectId: string };

const EMAIL = /^[a-z0-9][a-z0-9._-]{0,99}@[a-z0-9][a-z0-9.-]{0,150}\.gserviceaccount\.com$/;

/**
 * Read a service account's JSON key file, as Google Cloud downloads it. Only a
 * key of type service_account is accepted, with an RSA private key. NerdPoll
 * keeps the email, the private key, and the project, and ignores every other
 * field: the token endpoint, the universe domain, and any URL the file names
 * are never used, so a doctored file cannot send the signed sign-in elsewhere.
 * Errors name the field that is wrong, never its value.
 */
export function parseGcpKey(text: string): GcpKey | { error: string } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { error: "Paste the service account's JSON key file. This is not JSON." };
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) return { error: "Paste the service account's JSON key file." };
  const file = json as Record<string, unknown>;
  if (file.type !== "service_account") return { error: 'This is not a service account key: its "type" must be "service_account".' };
  const clientEmail = typeof file.client_email === "string" ? file.client_email.trim().toLowerCase() : "";
  if (!EMAIL.test(clientEmail)) return { error: 'The key file\'s "client_email" is not a service account email.' };
  const projectId = typeof file.project_id === "string" ? file.project_id.trim() : "";
  if (!GCP_PROJECT_ID.test(projectId)) return { error: 'The key file\'s "project_id" is not a project ID.' };
  if (typeof file.private_key !== "string" || !file.private_key.includes("PRIVATE KEY")) return { error: 'The key file has no "private_key".' };
  try {
    const key = createPrivateKey(file.private_key);
    if (key.asymmetricKeyType !== "rsa") return { error: 'The key file\'s "private_key" is not an RSA key.' };
    return { clientEmail, projectId, privateKey: key.export({ type: "pkcs8", format: "pem" }).toString() };
  } catch {
    return { error: 'The key file\'s "private_key" cannot be read.' };
  }
}
