import { Fragment, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Banner, ChoiceMenu, ExportLink, ConfirmButton, Empty, Field, Modal, PageHead, Pager, When, Dash } from "../components/ui";
import { del, errorText, get, post, put, query } from "../lib/api";
import { CONTROLLER_KINDS, CONTROLLERS, hostIn, inSentence, isController, REGIONS, type ControllerKind } from "../lib/controllers";
import { pillClass } from "../lib/crypto";
import { KIND_LABEL } from "../lib/format";
import { useSession } from "../lib/session";
import { usePaged } from "../lib/paging";
import type { AzureCloud, ClusterStatus, Credential, CredentialKind, SecretField, SnmpLevel } from "../lib/types";
import { useLoad } from "../lib/useLoad";

const AUTH = ["sha", "sha256", "sha384", "sha512", "sha224", "md5"];
const PRIV = ["aes", "aes256b", "aes256r", "des"];
const AUTH_LABEL: Record<string, string> = { sha: "SHA (SHA-1)", sha256: "SHA256", sha384: "SHA384", sha512: "SHA512", sha224: "SHA224", md5: "MD5 (legacy)" };
const PRIV_LABEL: Record<string, string> = { aes: "AES-128", aes256b: "AES-256 (Blumenthal)", aes256r: "AES-256 (Reeder / Cisco)", des: "DES (legacy)" };

/** What Add credential offers, in this order. */
const KINDS: { kind: CredentialKind; detail: string }[] = [
  { kind: "snmp_v2c", detail: "A community string, for older devices." },
  { kind: "snmp_v3", detail: "A user with authentication and privacy keys." },
  { kind: "ssh", detail: "A login with a password or a private key." },
  { kind: "gnmi", detail: "A login or a client certificate, for devices that speak gNMI." },
  ...CONTROLLER_KINDS.map((kind) => ({ kind, detail: CONTROLLERS[kind].detail })),
  { kind: "aws", detail: "An access key, with a role to assume if you use one." },
  { kind: "azure", detail: "A service principal: tenant, application, client secret." },
  { kind: "gcp", detail: "A service account's JSON key." },
];

export function CredentialsPage() {
  const { isAdmin } = useSession();
  const { data, error, reload } = useLoad(() => get<{ items: Credential[] }>("/credentials"), []);
  const paged = usePaged(data?.items, "");
  const [editing, setEditing] = useState<Credential | CredentialKind | null>(null);
  const [testing, setTesting] = useState<Credential | null>(null);
  const [message, setMessage] = useState("");
  const [actionError, setActionError] = useState("");

  // A link from a device or a finding opens the page at one credential's row (#264).
  const [params] = useSearchParams();
  const asked = Number(params.get("credential")) || null;
  const place = data && asked !== null ? data.items.findIndex((item) => item.id === asked) : -1;
  const row = useRef<HTMLTableRowElement>(null);
  const shownFor = useRef<number | null>(null);
  useEffect(() => {
    if (place < 0 || shownFor.current === asked) return;
    const page = Math.floor(place / paged.state.pageSize) + 1;
    if (paged.state.page !== page) return paged.state.setPage(page);
    shownFor.current = asked;
    row.current?.scrollIntoView?.({ block: "center" });
  }, [asked, place, paged.state]);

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
        docs="credentials"
        lead={
          isAdmin
            ? "SNMP communities, SNMPv3 users, SSH logins, gNMI logins and certificates, API keys and logins of network controllers and hypervisors, AWS access keys, Azure service principals, and GCP service accounts. Secrets are encrypted at rest and never shown again after you save them."
            : "Credentials NerdPoll can use. Only administrators can see their details or change them."
        }
      >
        {isAdmin ? (
          <>
            <ExportLink href="/api/credentials/export.csv" title="Names, kinds, and where each is used. Whether a secret is set, never the secret." />
            <ChoiceMenu label="Add credential" primary choices={KINDS.map(({ kind, detail }) => ({ label: `Add ${KIND_LABEL[kind]}`, detail, onChoose: () => setEditing(kind) }))} />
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
                  {isAdmin ? <th>Devices</th> : null}
                  {isAdmin ? <th>Protection</th> : null}
                  {isAdmin ? <th /> : null}
                </tr>
              </thead>
              <tbody>
                {paged.shown.map((credential) => (
                  <tr key={credential.id} ref={credential.id === asked ? row : undefined} className={credential.id === asked ? "asked" : undefined}>
                    <td>
                      <strong>{credential.name}</strong>
                      {credential.description ? <div className="muted small">{credential.description}</div> : null}
                    </td>
                    <td>
                      <span className="pill">{KIND_LABEL[credential.kind]}</span>
                    </td>
                    {isAdmin ? (
                      <td className="small credential-details">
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
                            {credential.cloud && credential.cloud !== "public" ? `${azureCloudName(credential.cloud)} · tenant ` : "Tenant "}
                            <span className="mono">{credential.tenantId}</span> · app <span className="mono">{credential.username}</span>
                            {credential.has?.secret ? " · client secret stored" : ""}
                          </>
                        ) : null}
                        {credential.kind === "gcp" ? (
                          <>
                            Service account <span className="mono">{credential.username}</span> · project <span className="mono">{credential.projectId}</span>
                            {credential.has?.secret ? " · key stored" : ""}
                          </>
                        ) : null}
                        {credential.controller && isController(credential.kind) ? (
                          <>
                            {CONTROLLERS[credential.kind].username ? (
                              <>
                                {CONTROLLERS[credential.kind].username!.short} <span className="mono">{credential.username}</span> ·{" "}
                              </>
                            ) : null}
                            <span className="mono">{hostIn(credential.controller.url)}</span>
                            {credential.has?.secret ? ` · ${inSentence(CONTROLLERS[credential.kind].secret.label)} stored` : ""}
                            {credential.controller.caCertificate ? " · own certificate" : ""}
                          </>
                        ) : null}
                        {credential.kind === "gnmi" ? <GnmiSummary credential={credential} /> : null}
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
                    {isAdmin ? <td className="small">{<DeviceCount credential={credential} />}</td> : null}
                    {isAdmin ? <td className="small">{credential.protection ? <Protection protection={credential.protection} /> : <Dash />}</td> : null}
                    {isAdmin ? (
                      <td className="actions">
                        <button type="button" className="btn btn-small" onClick={() => setTesting(credential)}>
                          Test
                        </button>
                        <button type="button" className="btn btn-small" onClick={() => setEditing(credential)}>
                          Edit
                        </button>
                        <ConfirmButton label="Delete" question={`Delete the credential ${credential.name}?${answeredText(credential)}`} onConfirm={() => remove(credential)} />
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

/** Azure's clouds (#330): each signs in at a host of its own. */
const AZURE_CLOUDS: { value: AzureCloud; label: string; name: string }[] = [
  { value: "public", label: "Azure (worldwide)", name: "Azure" },
  { value: "usgovernment", label: "Azure Government (US)", name: "Azure Government" },
  { value: "china", label: "Azure China (21Vianet)", name: "Azure China" },
];
const azureCloudName = (cloud: AzureCloud | null | undefined) => AZURE_CLOUDS.find((item) => item.value === cloud)?.name ?? "Azure";

const isCloud = (credential: Credential) => ["aws", "azure", "gcp"].includes(credential.kind);

/** ` 12 devices last answered to it.`, or "" when none did. */
function answeredText(credential: Credential): string {
  const count = credential.deviceCount ?? 0;
  if (count === 0) return "";
  const one = count === 1;
  if (isController(credential.kind)) return ` ${count.toLocaleString()} ${one ? "device was" : "devices were"} read with it.`;
  return isCloud(credential) ? ` ${count.toLocaleString()} cloud ${one ? "resource was" : "resources were"} read with it.` : ` ${count.toLocaleString()} ${one ? "device" : "devices"} last answered to it.`;
}

/** How many devices last answered to a credential, opening them. Zero stands out when networks list the credential. */
function DeviceCount({ credential }: { credential: Credential }) {
  const count = credential.deviceCount ?? 0;
  if (count > 0) {
    return (
      <Link to={`/devices${query({ credentialId: credential.id })}`}>
        {count.toLocaleString()}
        {isCloud(credential) ? (count === 1 ? " resource" : " resources") : ""}
      </Link>
    );
  }
  if (!credential.usedBy?.length) return <span className="muted">0</span>;
  return (
    <span className="pill pill-warn" title={isCloud(credential) || isController(credential.kind) ? "A network lists it, and nothing was read with it." : "Networks list it, and no device answers to it."}>
      0
    </span>
  );
}

const RATING = { current: { label: "Current", tone: "ok" }, weak: { label: "Weak", tone: "warn" }, unprotected: { label: "Unprotected", tone: "bad" } } as const;

/** An SNMP credential's rating, as Crypto inventory rates a device that answers to it. */
function Protection({ protection }: { protection: NonNullable<Credential["protection"]> }) {
  const { label, tone } = RATING[protection.rating];
  return (
    <>
      <span className={pillClass(tone)}>{label}</span>
      {protection.advice ? <div className="muted credential-advice">{protection.advice}</div> : null}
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
  const [cloud, setCloud] = useState<AzureCloud>(credential?.cloud ?? "public");
  const [url, setUrl] = useState(credential?.controller?.url ?? (isController(kind) ? (REGIONS[kind]?.[0]?.url ?? "") : ""));
  const [caCertificate, setCaCertificate] = useState(credential?.gnmi?.caCertificate ?? credential?.controller?.caCertificate ?? "");
  const [clientCertificate, setClientCertificate] = useState(credential?.gnmi?.clientCertificate ?? "");
  const [tlsServerName, setTlsServerName] = useState(credential?.gnmi?.tlsServerName ?? credential?.controller?.tlsServerName ?? "");
  const [plaintext, setPlaintext] = useState(credential?.gnmi?.plaintext ?? false);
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
  // A stored key goes to the address it was entered for, and to no other: another address needs it again.
  const movedCloud = kind === "azure" && !!credential && cloud !== (credential.cloud ?? "public");
  const moved = !!credential?.controller && url.trim().replace(/\/$/, "") !== credential.controller.url;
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
              ? { kind, name, description, cloud, tenantId: tenantId.trim(), username: username.trim(), secrets: secretPayload(["secret"]) }
              : kind === "gcp"
                ? { kind, name, description, secrets: secretPayload(["secret"]) }
                : isController(kind)
                ? {
                    kind,
                    name,
                    description,
                    url: url.trim(),
                    ...(CONTROLLERS[kind].username ? { username: username.trim() } : {}),
                    ...(CONTROLLERS[kind].address ? { caCertificate, tlsServerName: tlsServerName.trim() } : {}),
                    secrets: secretPayload(["secret"]),
                  }
                : kind === "gnmi"
                  ? {
                      kind,
                      name,
                      description,
                      username: username.trim(),
                      caCertificate: plaintext ? "" : caCertificate,
                      clientCertificate: plaintext ? "" : clientCertificate,
                      tlsServerName: plaintext ? "" : tlsServerName.trim(),
                      plaintext,
                      secrets: secretPayload(["secret", "privateKey", "passphrase"]),
                    }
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
      {credential && answeredText(credential) ? <p className="muted small">{`${answeredText(credential).trim()} NerdPoll uses what you save here from its next scan on.`}</p> : null}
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
              <Field label="Cloud" hint="Where the subscriptions are. Azure Government and Azure China are separate from the worldwide Azure, each with its own sign-in.">
                <select value={cloud} onChange={(event) => setCloud(event.target.value as AzureCloud)}>
                  {AZURE_CLOUDS.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Directory (tenant) ID" hint="The Microsoft Entra tenant the service principal is in.">
                <input value={tenantId} onChange={(event) => setTenantId(event.target.value)} required maxLength={36} autoComplete="off" spellCheck={false} placeholder="00000000-0000-0000-0000-000000000000" />
              </Field>
              <Field label="Application (client) ID" hint="The app registration of a service principal with the Reader role.">
                <input value={username} onChange={(event) => setUsername(event.target.value)} required maxLength={36} autoComplete="off" spellCheck={false} placeholder="00000000-0000-0000-0000-000000000000" />
              </Field>
              <SecretInput label="Client secret" hint={movedCloud ? "Enter the client secret again: NerdPoll sends a stored one only to the cloud it was saved for." : "The secret's value, not its ID."} stored={!!has?.secret && !movedCloud} value={secrets.secret} onChange={setSecret("secret")} cleared={false} />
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
          {isController(kind) ? (
            <ControllerFields
              kind={kind}
              stored={!!has?.secret}
              moved={moved}
              url={url}
              onUrl={setUrl}
              username={username}
              onUsername={setUsername}
              secret={secrets.secret}
              onSecret={setSecret("secret")}
              caCertificate={caCertificate}
              onCaCertificate={setCaCertificate}
              tlsServerName={tlsServerName}
              onTlsServerName={setTlsServerName}
            />
          ) : null}
          {kind === "gnmi" ? (
            <>
              <Field label="gNMI user name" hint="Sent with each call as gRPC metadata. Leave empty to sign in with a client certificate only.">
                <input value={username} onChange={(event) => setUsername(event.target.value)} maxLength={64} autoComplete="off" spellCheck={false} />
              </Field>
              <SecretInput label="Password" stored={!!has?.secret} value={secrets.secret} onChange={setSecret("secret")} cleared={cleared.secret} onClear={setClear("secret")} />
              <div className="wide">
                <label className="check">
                  <input type="checkbox" checked={plaintext} onChange={(event) => setPlaintext(event.target.checked)} />
                  <span>Connect without TLS (plain text)</span>
                </label>
                {plaintext ? (
                  <p className="banner banner-warn small gnmi-plaintext-warning">The user name, password, and everything the device sends cross the network unencrypted. Use it only on a lab or an isolated management network.</p>
                ) : null}
              </div>
              {!plaintext ? (
                <>
                  <div className="wide">
                    <Field label="CA certificate" hint="Optional. The PEM certificate of the CA that signs the devices' gNMI certificates. Empty checks them against the system's trusted roots. NerdPoll always checks the certificate.">
                      <textarea value={caCertificate} onChange={(event) => setCaCertificate(event.target.value)} spellCheck={false} placeholder="-----BEGIN CERTIFICATE-----" />
                    </Field>
                  </div>
                  <Field label="TLS name" hint="Optional. The name the devices' certificates hold, when it is not each device's address.">
                    <input value={tlsServerName} onChange={(event) => setTlsServerName(event.target.value)} maxLength={253} spellCheck={false} placeholder="gnmi.example.com" />
                  </Field>
                  <div className="wide">
                    <Field label="Client certificate" hint="Optional, for mutual TLS: the PEM certificate NerdPoll presents. Give its key below.">
                      <textarea value={clientCertificate} onChange={(event) => setClientCertificate(event.target.value)} spellCheck={false} placeholder="-----BEGIN CERTIFICATE-----" />
                    </Field>
                  </div>
                  <div className="wide">
                    <SecretInput
                      label="Client key"
                      hint="The client certificate's private key, in PEM. Stored encrypted."
                      stored={!!has?.privateKey}
                      value={secrets.privateKey}
                      onChange={setSecret("privateKey")}
                      cleared={cleared.privateKey}
                      onClear={setClear("privateKey")}
                      multiline
                    />
                  </div>
                  <SecretInput label="Key passphrase" hint="Only if the client key is encrypted." stored={!!has?.passphrase} value={secrets.passphrase} onChange={setSecret("passphrase")} cleared={cleared.passphrase} onClear={setClear("passphrase")} />
                </>
              ) : null}
            </>
          ) : null}
          {kind === "ssh" || kind === "snmp_v3" ? (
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

type ControllerFieldsProps = {
  kind: ControllerKind;
  stored: boolean;
  moved: boolean;
  url: string;
  onUrl: (value: string) => void;
  username: string;
  onUsername: (value: string) => void;
  secret: string;
  onSecret: (value: string) => void;
  caCertificate: string;
  onCaCertificate: (value: string) => void;
  tlsServerName: string;
  onTlsServerName: (value: string) => void;
};

/** A controller's address, who signs in, and the secret. A stored secret is kept only while the address stays the same. */
function ControllerFields({ kind, stored, moved, url, onUrl, username, onUsername, secret, onSecret, caCertificate, onCaCertificate, tlsServerName, onTlsServerName }: ControllerFieldsProps) {
  const { address, region, username: user, secret: field } = CONTROLLERS[kind];
  return (
    <>
      {address ? (
        <Field label={address.label} hint={address.hint}>
          <input value={url} onChange={(event) => onUrl(event.target.value)} required maxLength={300} autoComplete="off" spellCheck={false} placeholder={address.placeholder} />
        </Field>
      ) : (
        <Field label="Region" hint={region}>
          <select value={url} onChange={(event) => onUrl(event.target.value)}>
            {REGIONS[kind]?.map((item) => (
              <option key={item.url} value={item.url}>
                {item.label}
              </option>
            ))}
          </select>
        </Field>
      )}
      {user ? (
        <Field label={user.label} hint={user.hint}>
          <input value={username} onChange={(event) => onUsername(event.target.value)} required maxLength={user.maxLength} autoComplete="off" spellCheck={false} placeholder={user.placeholder} />
        </Field>
      ) : null}
      <SecretInput
        label={field.label}
        hint={moved ? `Enter the ${inSentence(field.label)} again: NerdPoll sends a stored one only to the address it was saved for.` : field.hint}
        stored={stored && !moved}
        value={secret}
        onChange={onSecret}
        cleared={false}
      />
      {address ? (
        <>
          <div className="wide">
            <Field label="Certificate" hint={address.certificateHint}>
              <textarea value={caCertificate} onChange={(event) => onCaCertificate(event.target.value)} spellCheck={false} placeholder="-----BEGIN CERTIFICATE-----" />
            </Field>
          </div>
          <Field label="TLS name" hint={address.tlsNameHint}>
            <input value={tlsServerName} onChange={(event) => onTlsServerName(event.target.value)} maxLength={253} spellCheck={false} placeholder={address.tlsNamePlaceholder} />
          </Field>
        </>
      ) : null}
    </>
  );
}

function TestCredential({ credential, onClose }: { credential: Credential; onClose: () => void }) {
  const cloud = isCloud(credential) || isController(credential.kind);
  const [host, setHost] = useState("");
  const [port, setPort] = useState("9339");
  // On the master of a cluster, a test can run from any node: a branch's devices may answer only its own.
  const cluster = useLoad(() => get<ClusterStatus>("/cluster"), []);
  const nodes = !cloud && cluster.data?.role === "master" && cluster.data.nodes.length > 1 ? cluster.data.nodes : [];
  const [node, setNode] = useState("master");
  const [result, setResult] = useState<{ ok: boolean; message: string; details?: Record<string, string> } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    setResult(null);
    try {
      const body = cloud ? {} : { host, ...(credential.kind === "gnmi" ? { port: Number(port) } : {}), ...(nodes.length > 0 ? { node } : {}) };
      setResult(await post(`/credentials/${credential.id}/test`, body));
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`Test ${credential.name}`} onClose={onClose}>
      <p className="muted">
        {isController(credential.kind)
          ? CONTROLLERS[credential.kind].testing
          : credential.kind === "aws"
          ? "NerdPoll signs in to AWS now with this credential, and shows the account and identity it signs in as."
          : credential.kind === "azure"
            ? `NerdPoll signs in to ${azureCloudName(credential.cloud)} now with this credential, and lists the subscriptions it can read.`
            : credential.kind === "gcp"
              ? "NerdPoll signs in to GCP now with this service account, and lists the VPC networks in its key's project."
              : credential.kind === "gnmi"
                ? "NerdPoll asks the device you name for its gNMI capabilities now, with this credential: the gNMI version, encodings, and models it supports. It reads nothing else and changes nothing."
                : "NerdPoll contacts the device you name now, with this credential."}
      </p>
      <Banner>{error}</Banner>
      {result ? <Banner kind={result.ok ? "ok" : "error"}>{result.message}</Banner> : null}
      {result?.details ? (
        <dl className="facts mb">
          {Object.entries(result.details).map(([key, value]) => (
            <Fragment key={key}>
              <dt>{key}</dt>
              <dd className="mono">{value || <Dash />}</dd>
            </Fragment>
          ))}
        </dl>
      ) : null}
      <form onSubmit={submit}>
        {cloud ? null : (
          <div className={credential.kind === "gnmi" || nodes.length > 0 ? "form-grid" : undefined}>
            <Field label="Device address or host name">
              <input value={host} onChange={(event) => setHost(event.target.value)} required maxLength={253} placeholder="10.20.0.1" />
            </Field>
            {credential.kind === "gnmi" ? (
              <Field label="gNMI port" hint="9339 is the IANA port. 57400 and 6030 are common too.">
                <input type="number" value={port} onChange={(event) => setPort(event.target.value)} required min={1} max={65535} />
              </Field>
            ) : null}
            {nodes.length > 0 ? (
              <Field label="From" hint="The node that contacts the device.">
                <select value={node} onChange={(event) => setNode(event.target.value)}>
                  {nodes.map((each) => (
                    <option key={each.id} value={each.self ? "master" : each.id} disabled={each.state !== "online"}>
                      {each.name}
                      {each.self ? " (the master)" : each.state === "online" ? "" : each.state === "version" ? " (other version)" : each.state === "away" ? " (other master)" : " (offline)"}
                    </option>
                  ))}
                </select>
              </Field>
            ) : null}
          </div>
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

/** A gNMI credential in the table: how it signs in and how it checks the device. */
function GnmiSummary({ credential }: { credential: Credential }) {
  const gnmi = credential.gnmi;
  const signIn = [credential.username ? `user ${credential.username}` : "", gnmi?.clientCertificate ? "client certificate" : ""].filter(Boolean).join(" + ");
  const transport = gnmi?.plaintext ? "plain text, no TLS" : gnmi?.caCertificate ? "TLS, own CA" : "TLS, system roots";
  return (
    <>
      {signIn ? <span className="mono">{signIn}</span> : "No sign-in"} · <span className={gnmi?.plaintext ? "gnmi-plaintext" : undefined}>{transport}</span>
      {gnmi?.tlsServerName ? (
        <>
          {" "}
          · name <span className="mono">{gnmi.tlsServerName}</span>
        </>
      ) : null}
    </>
  );
}
