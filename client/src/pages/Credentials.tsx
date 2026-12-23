import { Fragment, useId, useState, type FormEvent } from "react";
import { Banner, ExportLink, ConfirmButton, Empty, Field, Modal, PageHead, Pager, When } from "../components/ui";
import { del, errorText, get, post, put } from "../lib/api";
import { KIND_LABEL } from "../lib/format";
import { useSession } from "../lib/session";
import { usePaged } from "../lib/paging";
import type { Credential, CredentialKind, SecretField, SnmpLevel } from "../lib/types";
import { useLoad } from "../lib/useLoad";

const AUTH = ["sha", "sha256", "sha384", "sha512", "sha224", "md5"];
const PRIV = ["aes", "aes256b", "aes256r", "des"];
const AUTH_LABEL: Record<string, string> = { sha: "SHA (SHA-1)", sha256: "SHA256", sha384: "SHA384", sha512: "SHA512", sha224: "SHA224", md5: "MD5 (legacy)" };
const PRIV_LABEL: Record<string, string> = { aes: "AES-128", aes256b: "AES-256 (Blumenthal)", aes256r: "AES-256 (Reeder / Cisco)", des: "DES (legacy)" };

export function CredentialsPage() {
  const { isAdmin } = useSession();
  const { data, error, reload } = useLoad(() => get<{ items: Credential[] }>("/credentials"), []);
  const paged = usePaged(data?.items, "");
  const [editing, setEditing] = useState<Credential | CredentialKind | null>(null);
  const [testing, setTesting] = useState<Credential | null>(null);
  const [message, setMessage] = useState("");
  const [actionError, setActionError] = useState("");

  const remove = async (credential: Credential) => {
    setActionError("");
    setMessage("");
    try {
      await del(`/credentials/${credential.id}`);
      setMessage(`Deleted ${credential.name}.`);
      await reload();
    } catch (failure) {
      setActionError(errorText(failure));
    }
  };

  return (
    <>
      <PageHead
        title="Credentials"
        lead={
          isAdmin
            ? "SNMP communities, SNMPv3 users, SSH logins, AWS access keys, Azure service principals, and GCP service accounts. Secrets are encrypted at rest and never shown again after you save them."
            : "Credentials NerdPoll can use. Only administrators can see their details or change them."
        }
      >
        {isAdmin ? (
          <>
            <ExportLink href="/api/credentials/export.csv" title="Names, kinds, and where each is used. Whether a secret is set, never the secret." />
            <button type="button" className="btn" onClick={() => setEditing("snmp_v2c")}>
              Add SNMP v2c
            </button>
            <button type="button" className="btn" onClick={() => setEditing("snmp_v3")}>
              Add SNMP v3
            </button>
            <button type="button" className="btn" onClick={() => setEditing("ssh")}>
              Add SSH
            </button>
            <button type="button" className="btn" onClick={() => setEditing("aws")}>
              Add AWS
            </button>
            <button type="button" className="btn" onClick={() => setEditing("azure")}>
              Add Azure
            </button>
            <button type="button" className="btn" onClick={() => setEditing("gcp")}>
              Add GCP
            </button>
          </>
        ) : null}
      </PageHead>
      <Banner>{error || actionError}</Banner>
      <Banner kind="ok">{message}</Banner>
      <section className="card">
        {!data ? (
          error ? null : <Empty>Loading credentials…</Empty>
        ) : data.items.length === 0 ? (
          <Empty>No credentials yet.</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Kind</th>
                  {isAdmin ? <th>Details</th> : null}
                  {isAdmin ? <th>Used by</th> : null}
                  {isAdmin ? <th /> : null}
                </tr>
              </thead>
              <tbody>
                {paged.shown.map((credential) => (
                  <tr key={credential.id}>
                    <td>
                      <strong>{credential.name}</strong>
                      {credential.description ? <div className="muted small">{credential.description}</div> : null}
                    </td>
                    <td>
                      <span className="pill">{KIND_LABEL[credential.kind]}</span>
                    </td>
                    {isAdmin ? (
                      <td className="small">
                        {credential.kind === "snmp_v2c" ? (credential.has?.secret ? "Community stored" : "No community") : null}
                        {credential.kind === "snmp_v3" ? (
                          <>
                            User <span className="mono">{credential.username}</span> · {credential.snmpLevel}
                            {credential.authProtocol ? ` · ${AUTH_LABEL[credential.authProtocol] ?? credential.authProtocol}` : ""}
                            {credential.privProtocol ? ` · ${PRIV_LABEL[credential.privProtocol] ?? credential.privProtocol}` : ""}
                          </>
                        ) : null}
                        {credential.kind === "aws" ? (
                          <>
                            Key <span className="mono">{credential.username}</span>
                            {credential.roleArn ? (
                              <>
                                {" "}
                                · role <span className="mono">{credential.roleArn}</span>
                                {credential.has?.externalId ? " · external ID stored" : ""}
                              </>
                            ) : null}
                          </>
                        ) : null}
                        {credential.kind === "azure" ? (
                          <>
                            Tenant <span className="mono">{credential.tenantId}</span> · app <span className="mono">{credential.username}</span>
                            {credential.has?.secret ? " · client secret stored" : ""}
                          </>
                        ) : null}
                        {credential.kind === "gcp" ? (
                          <>
                            Service account <span className="mono">{credential.username}</span> · project <span className="mono">{credential.projectId}</span>
                            {credential.has?.secret ? " · key stored" : ""}
                          </>
                        ) : null}
                        {credential.kind === "ssh" ? (
                          <>
                            User <span className="mono">{credential.username}</span> · {[credential.has?.secret ? "password" : "", credential.has?.privateKey ? "private key" : ""].filter(Boolean).join(" + ")}
                          </>
                        ) : null}
                        <div className="muted">
                          <When at={credential.updatedAt} prefix="Updated" />
                        </div>
                      </td>
                    ) : null}
                    {isAdmin ? <td className="small">{credential.usedBy?.map((network) => network.name).join(", ") || <span className="muted">Not used</span>}</td> : null}
                    {isAdmin ? (
                      <td className="actions">
                        <button type="button" className="btn btn-small" onClick={() => setTesting(credential)}>
                          Test
                        </button>
                        <button type="button" className="btn btn-small" onClick={() => setEditing(credential)}>
                          Edit
                        </button>
                        <ConfirmButton label="Delete" question={`Delete the credential ${credential.name}?`} onConfirm={() => remove(credential)} />
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pager state={paged.state} total={paged.total} label="Credential pages" />
      </section>
      {editing ? (
        <CredentialForm
          credential={typeof editing === "string" ? null : editing}
          kind={typeof editing === "string" ? editing : editing.kind}
          onClose={() => setEditing(null)}
          onSaved={(name) => {
            setEditing(null);
            setMessage(`Saved ${name}.`);
            void reload();
          }}
        />
      ) : null}
      {testing ? <TestCredential credential={testing} onClose={() => setTesting(null)} /> : null}
    </>
  );
}

/** A secret input. Empty keeps the stored value when editing; "Clear" removes it. */
function SecretInput({
  label,
  hint,
  stored,
  value,
  onChange,
  cleared,
  onClear,
  multiline,
}: {
  label: string;
  hint?: string;
  stored: boolean;
  value: string;
  onChange: (value: string) => void;
  cleared: boolean;
  onClear?: (cleared: boolean) => void;
  multiline?: boolean;
}) {
  const placeholder = stored && !cleared ? "Stored. Leave empty to keep it." : "";
  const id = useId();
  // Not <Field>: the "remove" checkbox has its own label, and a label must not
  // sit inside another label.
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {multiline ? (
        <textarea id={id} value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} autoComplete="off" spellCheck={false} />
      ) : (
        <input id={id} type="password" value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} autoComplete="new-password" />
      )}
      {hint ? <small>{hint}</small> : null}
      {stored && onClear ? (
        <label className="check small">
          <input type="checkbox" checked={cleared} onChange={(event) => onClear(event.target.checked)} /> Remove the stored value
        </label>
      ) : null}
    </div>
  );
}

function CredentialForm({ credential, kind, onClose, onSaved }: { credential: Credential | null; kind: CredentialKind; onClose: () => void; onSaved: (name: string) => void }) {
  const [name, setName] = useState(credential?.name ?? "");
  const [description, setDescription] = useState(credential?.description ?? "");
  const [username, setUsername] = useState(credential?.username ?? "");
  const [level, setLevel] = useState<SnmpLevel>(credential?.snmpLevel ?? "authPriv");
  const [authProtocol, setAuthProtocol] = useState(credential?.authProtocol ?? "sha256");
  const [privProtocol, setPrivProtocol] = useState(credential?.privProtocol ?? "aes");
  const [context, setContext] = useState(credential?.context ?? "");
  const [roleArn, setRoleArn] = useState(credential?.roleArn ?? "");
  const [tenantId, setTenantId] = useState(credential?.tenantId ?? "");
  const [secrets, setSecrets] = useState<Record<SecretField, string>>({ secret: "", authKey: "", privKey: "", privateKey: "", passphrase: "", externalId: "" });
  const [cleared, setCleared] = useState<Record<SecretField, boolean>>({
    secret: false,
    authKey: false,
    privKey: false,
    privateKey: false,
    passphrase: false,
    externalId: false,
  });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const has = credential?.has;
  const setSecret = (field: SecretField) => (value: string) => setSecrets((current) => ({ ...current, [field]: value }));
  const setClear = (field: SecretField) => (value: boolean) => setCleared((current) => ({ ...current, [field]: value }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    const secretPayload = (fields: SecretField[]) => {
      const out: Record<string, string | null> = {};
      for (const field of fields) {
        if (secrets[field]) out[field] = secrets[field];
        else if (cleared[field]) out[field] = null;
      }
      return out;
    };
    const body =
      kind === "snmp_v2c"
        ? { kind, name, description, secrets: secretPayload(["secret"]) }
        : kind === "snmp_v3"
          ? {
              kind,
              name,
              description,
              username,
              snmpLevel: level,
              authProtocol: level === "noAuthNoPriv" ? null : authProtocol,
              privProtocol: level === "authPriv" ? privProtocol : null,
              context,
              secrets: secretPayload(["authKey", "privKey"]),
            }
          : kind === "aws"
            ? { kind, name, description, username: username.trim(), roleArn: roleArn.trim(), secrets: secretPayload(["secret", "externalId"]) }
            : kind === "azure"
              ? { kind, name, description, tenantId: tenantId.trim(), username: username.trim(), secrets: secretPayload(["secret"]) }
              : kind === "gcp"
                ? { kind, name, description, secrets: secretPayload(["secret"]) }
                : { kind, name, description, username, secrets: secretPayload(["secret", "privateKey", "passphrase"]) };
    try {
      if (credential) await put(`/credentials/${credential.id}`, body);
      else await post("/credentials", body);
      onSaved(name);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`${credential ? "Edit" : "Add"} ${KIND_LABEL[kind]} credential`} onClose={onClose}>
      <Banner>{error}</Banner>
      <form onSubmit={submit}>
        <div className="form-grid">
          <Field label="Name">
            <input value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} />
          </Field>
          <Field label="Description">
            <input value={description} onChange={(event) => setDescription(event.target.value)} maxLength={500} />
          </Field>
          {kind === "snmp_v2c" ? (
            <SecretInput label="Community string" stored={!!has?.secret} value={secrets.secret} onChange={setSecret("secret")} cleared={false} />
          ) : null}
          {kind === "aws" ? (
            <>
              <Field label="Access key ID" hint="The access key of an IAM user with NerdPoll's read-only policy, or with sts:AssumeRole on a role that has it.">
                <input value={username} onChange={(event) => setUsername(event.target.value)} required maxLength={128} autoComplete="off" spellCheck={false} placeholder="AKIA…" />
              </Field>
              <SecretInput label="Secret access key" stored={!!has?.secret} value={secrets.secret} onChange={setSecret("secret")} cleared={false} />
              <div className="wide">
                <Field label="Role ARN" hint="Optional. NerdPoll assumes this role and reads with its permissions. Leave it empty to use the key's own.">
                  <input value={roleArn} onChange={(event) => setRoleArn(event.target.value)} maxLength={2048} spellCheck={false} placeholder="arn:aws:iam::111122223333:role/NerdPollReadOnly" />
                </Field>
              </div>
              <SecretInput
                label="External ID"
                hint="Optional. The external ID the role's trust policy asks for."
                stored={!!has?.externalId}
                value={secrets.externalId}
                onChange={setSecret("externalId")}
                cleared={cleared.externalId}
                onClear={setClear("externalId")}
              />
            </>
          ) : null}
          {kind === "azure" ? (
            <>
              <Field label="Directory (tenant) ID" hint="The Microsoft Entra tenant the service principal is in.">
                <input value={tenantId} onChange={(event) => setTenantId(event.target.value)} required maxLength={36} autoComplete="off" spellCheck={false} placeholder="00000000-0000-0000-0000-000000000000" />
              </Field>
              <Field label="Application (client) ID" hint="The app registration of a service principal with the Reader role.">
                <input value={username} onChange={(event) => setUsername(event.target.value)} required maxLength={36} autoComplete="off" spellCheck={false} placeholder="00000000-0000-0000-0000-000000000000" />
              </Field>
              <SecretInput label="Client secret" hint="The secret's value, not its ID." stored={!!has?.secret} value={secrets.secret} onChange={setSecret("secret")} cleared={false} />
            </>
          ) : null}
          {kind === "gcp" ? (
            <div className="wide">
              {credential ? (
                <p className="muted small">
                  Service account <span className="mono">{credential.username}</span> in project <span className="mono">{credential.projectId}</span>. Paste a new key file to replace it.
                </p>
              ) : null}
              <SecretInput
                label="Service account key (JSON)"
                hint="Paste the whole key file. NerdPoll keeps its client_email, project_id, and private_key (encrypted), and drops the rest."
                stored={!!has?.secret}
                value={secrets.secret}
                onChange={setSecret("secret")}
                cleared={false}
                multiline
              />
            </div>
          ) : null}
          {kind !== "snmp_v2c" && kind !== "aws" && kind !== "azure" && kind !== "gcp" ? (
            <Field label={kind === "ssh" ? "SSH user name" : "SNMPv3 user name"}>
              <input value={username} onChange={(event) => setUsername(event.target.value)} required maxLength={64} autoComplete="off" />
            </Field>
          ) : null}
          {kind === "snmp_v3" ? (
            <>
              <Field label="Security level">
                <select value={level} onChange={(event) => setLevel(event.target.value as SnmpLevel)}>
                  <option value="authPriv">authPriv (authentication and encryption)</option>
                  <option value="authNoPriv">authNoPriv (authentication only)</option>
                  <option value="noAuthNoPriv">noAuthNoPriv</option>
                </select>
              </Field>
              {level !== "noAuthNoPriv" ? (
                <>
                  <Field label="Authentication protocol" hint={authProtocol === "md5" || authProtocol === "sha" ? "MD5 and SHA-1 are legacy. Prefer SHA256 or stronger if the device supports it." : undefined}>
                    <select value={authProtocol} onChange={(event) => setAuthProtocol(event.target.value)}>
                      {AUTH.map((value) => (
                        <option key={value} value={value}>
                          {AUTH_LABEL[value]}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <SecretInput label="Authentication passphrase" hint="At least 8 characters." stored={!!has?.authKey} value={secrets.authKey} onChange={setSecret("authKey")} cleared={false} />
                </>
              ) : null}
              {level === "authPriv" ? (
                <>
                  <Field label="Privacy protocol" hint={privProtocol === "des" ? "DES is weak (56-bit key) and needs Node's legacy OpenSSL provider. Prefer AES." : undefined}>
                    <select value={privProtocol} onChange={(event) => setPrivProtocol(event.target.value)}>
                      {PRIV.map((value) => (
                        <option key={value} value={value}>
                          {PRIV_LABEL[value]}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <SecretInput label="Privacy passphrase" hint="At least 8 characters." stored={!!has?.privKey} value={secrets.privKey} onChange={setSecret("privKey")} cleared={false} />
                </>
              ) : null}
              <Field label="Context" hint="Usually empty.">
                <input value={context} onChange={(event) => setContext(event.target.value)} maxLength={64} />
              </Field>
            </>
          ) : null}
          {kind === "ssh" ? (
            <>
              <SecretInput label="Password" stored={!!has?.secret} value={secrets.secret} onChange={setSecret("secret")} cleared={cleared.secret} onClear={setClear("secret")} />
              <div className="wide">
                <SecretInput
                  label="Private key"
                  hint="Optional. PEM or OpenSSH format. Use a password, a key, or both."
                  stored={!!has?.privateKey}
                  value={secrets.privateKey}
                  onChange={setSecret("privateKey")}
                  cleared={cleared.privateKey}
                  onClear={setClear("privateKey")}
                  multiline
                />
              </div>
              <SecretInput label="Key passphrase" stored={!!has?.passphrase} value={secrets.passphrase} onChange={setSecret("passphrase")} cleared={cleared.passphrase} onClear={setClear("passphrase")} />
            </>
          ) : null}
        </div>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Saving…" : "Save credential"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function TestCredential({ credential, onClose }: { credential: Credential; onClose: () => void }) {
  const cloud = credential.kind === "aws" || credential.kind === "azure" || credential.kind === "gcp";
  const [host, setHost] = useState("");
  const [result, setResult] = useState<{ ok: boolean; message: string; details?: Record<string, string> } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    setResult(null);
    try {
      setResult(await post(`/credentials/${credential.id}/test`, cloud ? {} : { host }));
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`Test ${credential.name}`} onClose={onClose}>
      <p className="muted">
        {credential.kind === "aws"
          ? "NerdPoll signs in to AWS now with this credential, and shows the account and identity it signs in as."
          : credential.kind === "azure"
            ? "NerdPoll signs in to Azure now with this credential, and lists the subscriptions it can read."
            : credential.kind === "gcp"
              ? "NerdPoll signs in to GCP now with this service account, and lists the VPC networks in its key's project."
              : "NerdPoll contacts the device you name now, with this credential."}
      </p>
      <Banner>{error}</Banner>
      {result ? <Banner kind={result.ok ? "ok" : "error"}>{result.message}</Banner> : null}
      {result?.details ? (
        <dl className="facts mb">
          {Object.entries(result.details).map(([key, value]) => (
            <Fragment key={key}>
              <dt>{key}</dt>
              <dd className="mono">{value || "—"}</dd>
            </Fragment>
          ))}
        </dl>
      ) : null}
      <form onSubmit={submit}>
        {cloud ? null : (
          <Field label="Device address or host name">
            <input value={host} onChange={(event) => setHost(event.target.value)} required maxLength={253} placeholder="10.20.0.1" />
          </Field>
        )}
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Testing…" : "Run test"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
