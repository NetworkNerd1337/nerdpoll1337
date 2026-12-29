import { Link } from "react-router-dom";

/** The address of one credential's row on Credentials (#264). */
export const credentialAt = (id: number) => `/credentials?credential=${id}`;

/** The credential a device answered to, under what NerdPoll knows of it. The API names it to an administrator only. */
export function CredentialLink({ credential }: { credential: { id: number; name: string } }) {
  return (
    <div className="small credential-link">
      Credential: <Link to={credentialAt(credential.id)}>{credential.name}</Link>
    </div>
  );
}
