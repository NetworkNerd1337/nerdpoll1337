import { useState, type FormEvent } from "react";
import { errorText, get, post, put } from "../lib/api";
import { ROLE_NAMES } from "../lib/roles";
import type { OidcSettings, OidcTest } from "../lib/types";
import { useLoad } from "../lib/useLoad";
import { Banner, Empty, Field, Modal, When } from "./ui";

type Loaded = { settings: OidcSettings; redirectUri: string };

const groupCount = (text: string) => text.split("\n").filter((line) => line.trim()).length;

/** Who single sign-on lets in, in a sentence. */
export function accessSummary(settings: Pick<OidcSettings, "adminGroups" | "operatorGroups" | "viewerGroups" | "defaultRole">): string {
  const parts = (
    [
      ["admin", settings.adminGroups],
      ["operator", settings.operatorGroups],
      ["user", settings.viewerGroups],
    ] as const
  ).flatMap(([role, groups]) => {
    const count = groupCount(groups);
    return count ? [`${count} ${ROLE_NAMES[role].toLowerCase()} group${count === 1 ? "" : "s"}`] : [];
  });
  const listed = parts.length > 2 ? `${parts.slice(0, -1).join(", ")}, and ${parts.at(-1)}` : parts.join(" and ");
  const rest = settings.defaultRole === "user" ? "everyone else as a viewer" : "no one else";
  return parts.length ? `${listed}; ${rest}` : settings.defaultRole === "user" ? "Everyone, as a viewer" : "No one yet";
}

/** Single sign-on with OpenID Connect (#135): an identity provider signs users in; groups give the role. */
export function SsoCard() {
  const { data, error, reload } = useLoad(() => get<Loaded>("/settings/oidc"), []);
  const [editing, setEditing] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [found, setFound] = useState<OidcTest | null>(null);
  const settings = data?.settings;

  const test = async () => {
    if (!settings) return;
    setTesting(true);
    setMessage(null);
    setFound(null);
    try {
      const res = await post<OidcTest>("/settings/oidc/test", { issuer: settings.issuer, allowHttp: settings.allowHttp });
      setFound(res);
      setMessage({ kind: res.ok ? "ok" : "error", text: res.message });
    } catch (failure) {
      setMessage({ kind: "error", text: errorText(failure) });
    } finally {
      setTesting(false);
    }
  };

  return (
    <section className="card" aria-labelledby="sso-title">
      <div className="card-head">
        <div>
          <h2 id="sso-title">Single sign-on</h2>
          <p className="muted small">
            Let people sign in with your identity provider (Microsoft Entra ID, Okta, Keycloak, Google, or any OpenID Connect provider). Their groups there decide whether they
            are an administrator, an operator, or a viewer, and the provider keeps their password and second factor. The built-in admin always keeps its own password.
          </p>
        </div>
        <div className="actions wrap">
          {settings?.issuer ? (
            <button type="button" className="btn" disabled={testing} onClick={() => void test()}>
              {testing ? "Testing…" : "Test"}
            </button>
          ) : null}
          <button type="button" className="btn btn-primary" disabled={!data} onClick={() => setEditing(true)}>
            {settings?.issuer ? "Edit" : "Set up single sign-on"}
          </button>
        </div>
      </div>
      <Banner>{error}</Banner>
      {message ? <Banner kind={message.kind}>{message.text}</Banner> : null}
      {found ? (
        <dl className="sso-found">
          <dt>Sign-in page</dt>
          <dd className="mono">{found.authorizationEndpoint}</dd>
          <dt>Token endpoint</dt>
          <dd className="mono">{found.tokenEndpoint}</dd>
          <dt>Signing</dt>
          <dd>
            {found.signingAlgorithms.length ? found.signingAlgorithms.join(", ") : "Not listed"} · {found.keys} key{found.keys === 1 ? "" : "s"} · PKCE{" "}
            {found.pkceS256 === null ? "not listed" : found.pkceS256 ? "S256" : "not offered"}
          </dd>
          {found.notes.map((note) => (
            <dd key={note} className="sso-note">
              {note}
            </dd>
          ))}
        </dl>
      ) : null}
      {!settings ? (
        error ? null : <Empty>Loading single sign-on…</Empty>
      ) : !settings.issuer ? (
        <Empty>Single sign-on is not set up. Everyone signs in with a NerdPoll user name and password.</Empty>
      ) : (
        <div className="sso-summary">
          <div>
            <span className="sso-label">State</span>
            <span className={`pill${settings.enabled ? " pill-ok" : " pill-warn"}`}>{settings.enabled ? "On" : "Off"}</span>
          </div>
          <div>
            <span className="sso-label">Button</span>
            <span>Sign in with {settings.name || "single sign-on"}</span>
          </div>
          <div className="sso-wide">
            <span className="sso-label">Issuer</span>
            <span className="mono">{settings.issuer}</span>
          </div>
          <div>
            <span className="sso-label">Who gets in</span>
            <span>{accessSummary(settings)}</span>
          </div>
          <div>
            <span className="sso-label">Passwords</span>
            <span>{settings.localSignIn === "builtin" ? "Only the built-in admin" : "Everyone may still use one"}</span>
          </div>
          <div className="sso-wide">
            <span className="sso-label">Redirect URI</span>
            <span className="mono">{data!.redirectUri}</span>
          </div>
          <div>
            <span className="sso-label">Changed</span>
            <When at={settings.updatedAt} />
          </div>
        </div>
      )}
      {editing && data ? (
        <SsoForm
          loaded={data}
          onClose={() => setEditing(false)}
          onSaved={(saved) => {
            setEditing(false);
            setFound(null);
            setMessage({ kind: "ok", text: saved.enabled ? `Saved. The sign-in page now offers Sign in with ${saved.name || "single sign-on"}.` : "Saved. Single sign-on is off." });
            void reload();
          }}
        />
      ) : null}
    </section>
  );
}

function SsoForm({ loaded, onClose, onSaved }: { loaded: Loaded; onClose: () => void; onSaved: (settings: OidcSettings) => void }) {
  const start = loaded.settings;
  const [form, setForm] = useState({
    enabled: start.issuer ? start.enabled : true,
    name: start.name,
    issuer: start.issuer,
    clientId: start.clientId,
    scopes: start.scopes,
    usernameClaim: start.usernameClaim,
    groupsClaim: start.groupsClaim,
    adminGroups: start.adminGroups,
    operatorGroups: start.operatorGroups,
    viewerGroups: start.viewerGroups,
    defaultRole: start.defaultRole,
    localSignIn: start.localSignIn,
    redirectUri: start.redirectUri,
    allowHttp: start.allowHttp,
  });
  const [secret, setSecret] = useState("");
  const [removeSecret, setRemoveSecret] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm((current) => ({ ...current, [key]: value }));
  const redirect = form.redirectUri || loaded.redirectUri;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    const body: Record<string, unknown> = { ...form, localSignIn: form.enabled ? form.localSignIn : "everyone" };
    if (secret) body.clientSecret = secret;
    else if (removeSecret) body.clientSecret = null;
    try {
      const res = await put<Loaded>("/settings/oidc", body);
      onSaved(res.settings);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Single sign-on" onClose={onClose} wide>
      <Banner>{error}</Banner>
      <form onSubmit={submit}>
        <div className="form-grid">
          <label className="check wide">
            <input type="checkbox" checked={form.enabled} onChange={(event) => set("enabled", event.target.checked)} />
            <span>Offer single sign-on on the sign-in page</span>
          </label>
          <Field label="Button name" hint="Shown as Sign in with …, such as Contoso or Okta.">
            <input value={form.name} onChange={(event) => set("name", event.target.value)} maxLength={40} placeholder="Okta" />
          </Field>
          <Field label="Client ID" hint="From the application you registered for NerdPoll at the provider.">
            <input value={form.clientId} onChange={(event) => set("clientId", event.target.value)} maxLength={255} autoComplete="off" required={form.enabled} />
          </Field>
          <div className="wide">
            <Field label="Issuer" hint="The provider's address before /.well-known/openid-configuration, such as https://login.microsoftonline.com/<tenant>/v2.0.">
              <input
                type="url"
                value={form.issuer}
                onChange={(event) => set("issuer", event.target.value)}
                maxLength={500}
                autoComplete="off"
                required={form.enabled}
                placeholder="https://login.example.com/realms/ops"
              />
            </Field>
          </div>
          <div className="wide">
            <Field
              label="Client secret"
              hint={
                start.hasClientSecret
                  ? "A secret is stored. Leave empty to keep it."
                  : "NerdPoll encrypts it and never shows it again. Leave empty for a public client, which signs in with PKCE alone."
              }
            >
              <input type="password" value={secret} onChange={(event) => setSecret(event.target.value)} maxLength={1000} autoComplete="off" disabled={removeSecret} />
            </Field>
            {start.hasClientSecret ? (
              <label className="check">
                <input type="checkbox" checked={removeSecret} onChange={(event) => setRemoveSecret(event.target.checked)} disabled={secret !== ""} />
                <span>Remove the stored secret (a public client)</span>
              </label>
            ) : null}
          </div>
          <div className="wide sso-redirect">
            <span className="sso-label">Register this redirect URI at the provider</span>
            <code>{redirect}</code>
          </div>
          <fieldset className="wide">
            <legend>Who gets in, and as what</legend>
            <div className="form-grid sso-pair">
              <Field label="Administrator groups" hint="One group a line. A member is an administrator.">
                <textarea rows={3} value={form.adminGroups} onChange={(event) => set("adminGroups", event.target.value)} maxLength={10000} placeholder="nerdpoll-admins" />
              </Field>
              <Field label={`${ROLE_NAMES.operator} groups`} hint="One group a line. A member sees data and manages MIB files.">
                <textarea rows={3} value={form.operatorGroups} onChange={(event) => set("operatorGroups", event.target.value)} maxLength={10000} placeholder="network-engineers" />
              </Field>
              <Field label="Viewer groups" hint="One group a line. A member is a viewer.">
                <textarea rows={3} value={form.viewerGroups} onChange={(event) => set("viewerGroups", event.target.value)} maxLength={10000} placeholder="network-team" />
              </Field>
              <div className="wide">
                <Field label="Everyone else" hint="Users in none of these groups. Groups are matched exactly, with case. A user in several gets the highest role.">
                  <select value={form.defaultRole} onChange={(event) => set("defaultRole", event.target.value as "none" | "user")}>
                    <option value="none">Cannot sign in</option>
                    <option value="user">Signs in as a viewer</option>
                  </select>
                </Field>
              </div>
            </div>
          </fieldset>
          <fieldset className="wide">
            <legend>Passwords</legend>
            <label className="check">
              <input type="radio" name="sso-local" checked={form.localSignIn === "everyone"} onChange={() => set("localSignIn", "everyone")} />
              <span>Local users may still sign in with a NerdPoll password</span>
            </label>
            <label className="check">
              <input type="radio" name="sso-local" checked={form.localSignIn === "builtin"} disabled={!form.enabled} onChange={() => set("localSignIn", "builtin")} />
              <span>Only the built-in admin signs in with a password; everyone else through the provider</span>
            </label>
          </fieldset>
          <details className="wide sso-advanced">
            <summary>Claims, scopes, and address</summary>
            <div className="form-grid sso-pair">
              <Field label="User name claim" hint="Falls back to email, then the subject.">
                <input value={form.usernameClaim} onChange={(event) => set("usernameClaim", event.target.value)} maxLength={100} required />
              </Field>
              <Field label="Groups claim" hint="A dotted path reads a nested claim, such as realm_access.roles.">
                <input value={form.groupsClaim} onChange={(event) => set("groupsClaim", event.target.value)} maxLength={100} required />
              </Field>
              <div className="wide">
                <Field label="Scopes" hint="Separated by spaces; openid is required. Add groups if your provider needs it to send them.">
                  <input value={form.scopes} onChange={(event) => set("scopes", event.target.value)} maxLength={500} required />
                </Field>
              </div>
              <div className="wide">
                <Field label="Redirect URI" hint="Leave empty to use the address NerdPoll is opened at. Set it behind a proxy that changes the address.">
                  <input
                    type="url"
                    value={form.redirectUri}
                    onChange={(event) => set("redirectUri", event.target.value)}
                    maxLength={500}
                    placeholder={loaded.redirectUri}
                    autoComplete="off"
                  />
                </Field>
              </div>
              <label className="check wide">
                <input type="checkbox" checked={form.allowHttp} onChange={(event) => set("allowHttp", event.target.checked)} />
                <span>Allow plain HTTP for single sign-on</span>
              </label>
              {form.allowHttp ? (
                <div className="wide">
                  <Banner kind="warn">
                    Over plain HTTP, the client secret and the sign-in code cross the network unencrypted, and anyone on the path can sign in as your users. Use it only to try a
                    provider on a network you control.
                  </Banner>
                </div>
              ) : null}
            </div>
          </details>
        </div>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Saving…" : "Save single sign-on"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
