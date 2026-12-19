import { useState, type FormEvent } from "react";
import { Banner, ConfirmButton, Empty, Field, Modal, PageHead } from "../components/ui";
import { del, errorText, get, post } from "../lib/api";
import { dateTime, relativeTime } from "../lib/format";
import { useSession } from "../lib/session";
import type { ApiToken, ApiTokenRole } from "../lib/types";
import { useLoad } from "../lib/useLoad";

export const TOKEN_ROLE_LABEL: Record<ApiTokenRole, string> = {
  viewer: "Viewer: reads",
  scan: "Scan: reads, starts and cancels scans",
  admin: "Administrator: reads and changes configuration",
};
const ROLE_SHORT: Record<ApiTokenRole, string> = { viewer: "Viewer", scan: "Scan", admin: "Administrator" };
const LIFETIMES = [30, 90, 180, 365] as const;

export function TokensPage() {
  const { user } = useSession();
  const { data, error, reload } = useLoad(() => get<{ items: ApiToken[] }>("/tokens"), []);
  const [creating, setCreating] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const remove = async (token: ApiToken) => {
    setMessage(null);
    try {
      await del(`/tokens/${token.id}`);
      setMessage({ kind: "ok", text: `Deleted ${token.name}. It no longer works.` });
      await reload();
    } catch (failure) {
      setMessage({ kind: "error", text: errorText(failure) });
    }
  };

  return (
    <>
      <PageHead
        title="API tokens"
        lead="Let a script call the NerdPoll API without a password. A token is shown once, when it is made; NerdPoll keeps only a hash of it."
      >
        <button type="button" className="btn btn-primary" onClick={() => setCreating(true)} disabled={!user?.mfaEnabled}>
          Create token
        </button>
      </PageHead>
      {user && !user.mfaEnabled ? <Banner kind="info">Turn on two-factor sign-in on your Profile to create API tokens.</Banner> : null}
      <Banner>{error}</Banner>
      {message ? <Banner kind={message.kind}>{message.text}</Banner> : null}
      <section className="card">
        {!data ? (
          error ? null : <Empty>Loading API tokens…</Empty>
        ) : data.items.length === 0 ? (
          <Empty>No API token yet. Create one for each script, with the smallest role it needs.</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Role</th>
                  <th>Created</th>
                  <th>Expires</th>
                  <th>Last used</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.items.map((token) => (
                  <tr key={token.id}>
                    <td>
                      <strong>{token.name}</strong>
                      <div className="mono small muted">{token.prefix}…</div>
                    </td>
                    <td>
                      <span className={`pill${token.role === "admin" ? " pill-warn" : ""}`}>{ROLE_SHORT[token.role]}</span>
                    </td>
                    <td className="small">
                      <span title={dateTime(token.createdAt)}>{relativeTime(token.createdAt)}</span>
                      <div className="muted">by {token.createdBy}</div>
                    </td>
                    <td className="small nowrap">
                      {token.expired ? <span className="pill pill-bad">Expired</span> : <span title={dateTime(token.expiresAt)}>{new Date(token.expiresAt).toLocaleDateString()}</span>}
                    </td>
                    <td className="small">
                      {token.lastUsedAt ? (
                        <>
                          <span title={dateTime(token.lastUsedAt)}>{relativeTime(token.lastUsedAt)}</span>
                          <div className="muted">
                            from <span className="mono">{token.lastUsedIp || "—"}</span> · {token.useCount} call{token.useCount === 1 ? "" : "s"}
                          </div>
                        </>
                      ) : (
                        <span className="muted">Never used</span>
                      )}
                    </td>
                    <td className="actions">
                      <ConfirmButton label="Delete" question={`Delete the API token ${token.name}? Scripts that use it stop working at once.`} onConfirm={() => remove(token)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {creating ? (
        <CreateTokenDialog
          onClose={() => {
            setCreating(false);
            void reload();
          }}
        />
      ) : null}
    </>
  );
}

function CreateTokenDialog({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState("");
  const [role, setRole] = useState<ApiTokenRole>("viewer");
  const [expiresInDays, setExpiresInDays] = useState<number>(90);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ token: ApiToken; secret: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      setCreated(await post<{ token: ApiToken; secret: string }>("/tokens", { name, role, expiresInDays, code }));
    } catch (failure) {
      setError(errorText(failure));
      setCode("");
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.secret);
      setCopied(true);
    } catch {
      setError("Copy did not work here. Select the token and copy it by hand.");
    }
  };

  if (created) {
    return (
      <Modal title={`Token ${created.token.name}`} onClose={onClose}>
        <Banner kind="ok">The token is ready. Copy it now: it is not shown again.</Banner>
        <Banner>{error}</Banner>
        <p className="small muted">
          Send it as <span className="mono">Authorization: Bearer &lt;token&gt;</span>. Keep it in the script's secret store, not in code or on a command line.
        </p>
        <code className="token-secret" aria-label="The new API token">
          {created.secret}
        </code>
        <div className="form-actions">
          <button type="button" className="btn" onClick={() => void copy()}>
            {copied ? "Copied" : "Copy"}
          </button>
          <button type="button" className="btn btn-primary" onClick={onClose}>
            I saved it
          </button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="Create API token" onClose={onClose}>
      <Banner>{error}</Banner>
      <form onSubmit={submit} className="stack">
        <Field label="Name" hint="What the script does, so the audit log and this list make sense.">
          <input value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} placeholder="Nightly inventory export" />
        </Field>
        <Field label="Role" hint="Give the script the smallest role it needs.">
          <select value={role} onChange={(event) => setRole(event.target.value as ApiTokenRole)}>
            {(Object.keys(TOKEN_ROLE_LABEL) as ApiTokenRole[]).map((value) => (
              <option key={value} value={value}>
                {TOKEN_ROLE_LABEL[value]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Expires after">
          <select value={expiresInDays} onChange={(event) => setExpiresInDays(Number(event.target.value))}>
            {LIFETIMES.map((days) => (
              <option key={days} value={days}>
                {days} days
              </option>
            ))}
          </select>
        </Field>
        <Field label="Code from your authenticator app" hint="A recovery code does not work here.">
          <input
            value={code}
            onChange={(event) => setCode(event.target.value)}
            required
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\s*\d{3}\s?\d{3}\s*"
            maxLength={8}
          />
        </Field>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Creating…" : "Create token"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
