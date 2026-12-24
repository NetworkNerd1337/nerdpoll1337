import { useEffect, useState, type FormEvent } from "react";
import { ProfileFields, type ProfileForm } from "../components/ProfileFields";
import { Banner, ConfirmButton, Empty, Field, PageHead, Pager, When, useBusy } from "../components/ui";
import { errorText, get, post, put } from "../lib/api";
import { qrDataUrl } from "../lib/qr";
import { useSession } from "../lib/session";
import { usePaged } from "../lib/paging";
import type { Session, User } from "../lib/types";
import { useLoad } from "../lib/useLoad";

export function ProfilePage() {
  const { user, setUser } = useSession();
  const profile = useLoad(() => get<{ user: User; recoveryCodesLeft: number }>("/profile"), []);
  // A password change and turning on two-factor sign-in both sign out the
  // other sessions on the server. Bumping this key reloads the sessions list.
  const [sessionsKey, setSessionsKey] = useState(0);
  const sessionsChanged = () => setSessionsKey((key) => key + 1);
  if (!user) return null;
  return (
    <>
      <PageHead title="Your profile" lead={`Signed in as ${user.username} · ${user.role === "admin" ? "Administrator" : "Viewer"}`} />
      <DetailsCard user={user} onSaved={setUser} />
      {user.sso ? (
        <section className="card gap-top" aria-labelledby="sso-profile">
          <div className="card-head">
            <h2 id="sso-profile">Password and two-factor sign-in</h2>
            <span className="pill pill-accent">Single sign-on</span>
          </div>
          <p className="muted">
            You sign in through your organization&apos;s identity provider. It keeps your password and second factor: change them there. Your role here comes from your groups
            at the provider, and is updated each time you sign in.
          </p>
        </section>
      ) : (
      <div className="grid-2 gap-top">
        <PasswordCard
          onSaved={(next) => {
            setUser(next);
            sessionsChanged();
          }}
        />
        <MfaCard
          user={user}
          recoveryCodesLeft={profile.data?.recoveryCodesLeft}
          onChanged={(next) => {
            setUser(next);
            void profile.reload();
            sessionsChanged();
          }}
        />
      </div>
      )}
      <SessionsCard key={sessionsKey} />
    </>
  );
}

function DetailsCard({ user, onSaved }: { user: User; onSaved: (user: User) => void }) {
  const [form, setForm] = useState<ProfileForm>({ username: user.username, firstName: user.firstName, lastName: user.lastName, email: user.email, phone: user.phone, notes: user.notes });
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const { busy, submit: guard } = useBusy();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    setMessage("");
    try {
      const body: Partial<ProfileForm> = { ...form };
      if (user.builtin) delete body.username;
      const res = await put<{ user: User }>("/profile", body);
      onSaved(res.user);
      setMessage("Saved details.");
    } catch (failure) {
      setError(errorText(failure));
    }
  };
  return (
    <section className="card">
      <h2>Details</h2>
      <Banner>{error}</Banner>
      <Banner kind="ok">{message}</Banner>
      <form onSubmit={guard(submit)}>
        <ProfileFields form={form} onChange={setForm} usernameLocked={user.builtin} />
        <div className="form-actions">
          <button type="submit" className="btn btn-primary" disabled={busy}>
            Save details
          </button>
        </div>
      </form>
    </section>
  );
}

function PasswordCard({ onSaved }: { onSaved: (user: User) => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const { busy, submit: guard } = useBusy();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    setMessage("");
    if (next !== confirm) {
      setError("The new passwords do not match.");
      return;
    }
    try {
      const res = await post<{ user: User }>("/profile/password", { currentPassword: current, newPassword: next });
      onSaved(res.user);
      setCurrent("");
      setNext("");
      setConfirm("");
      setMessage("Password changed. Your other sessions were signed out.");
    } catch (failure) {
      setError(errorText(failure));
    }
  };
  return (
    <section className="card">
      <h2>Password</h2>
      <Banner>{error}</Banner>
      <Banner kind="ok">{message}</Banner>
      <form className="stack" onSubmit={guard(submit)}>
        <Field label="Current password">
          <input type="password" autoComplete="current-password" value={current} onChange={(event) => setCurrent(event.target.value)} required />
        </Field>
        <Field label="New password" hint="At least 12 characters, not containing your username.">
          <input type="password" autoComplete="new-password" value={next} onChange={(event) => setNext(event.target.value)} required minLength={12} maxLength={256} />
        </Field>
        <Field label="Confirm new password">
          <input type="password" autoComplete="new-password" value={confirm} onChange={(event) => setConfirm(event.target.value)} required />
        </Field>
        <div className="form-actions">
          <button type="submit" className="btn btn-primary" disabled={busy}>
            Change password
          </button>
        </div>
      </form>
    </section>
  );
}

function MfaCard({ user, recoveryCodesLeft, onChanged }: { user: User; recoveryCodesLeft: number | undefined; onChanged: (user: User) => void }) {
  const { busy, submit: guard } = useBusy();
  const [stage, setStage] = useState<"idle" | "password" | "scan" | "codes" | "disable">("idle");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [codes, setCodes] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [qr, setQr] = useState("");

  useEffect(() => setQr(setup ? qrDataUrl(setup.uri) : ""), [setup]);

  const reset = () => {
    setPassword("");
    setCode("");
    setError("");
  };

  const begin = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    try {
      setSetup(await post<{ secret: string; uri: string }>("/profile/mfa/setup", { password }));
      setPassword("");
      setStage("scan");
    } catch (failure) {
      setError(errorText(failure));
    }
  };

  const enable = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    try {
      const res = await post<{ user: User; recoveryCodes: string[] }>("/profile/mfa/enable", { code });
      setCodes(res.recoveryCodes);
      setSetup(null);
      setCode("");
      setStage("codes");
      onChanged(res.user);
    } catch (failure) {
      setError(errorText(failure));
    }
  };

  const disable = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    try {
      const res = await post<{ user: User }>("/profile/mfa/disable", { password, code });
      reset();
      setStage("idle");
      onChanged(res.user);
    } catch (failure) {
      setError(errorText(failure));
    }
  };

  return (
    <section className="card">
      <div className="card-head">
        <h2>Two-factor sign-in</h2>
        <span className={`pill ${user.mfaEnabled ? "pill-ok" : ""}`}>{user.mfaEnabled ? "On" : "Off"}</span>
      </div>
      <Banner>{error}</Banner>
      {stage === "idle" && !user.mfaEnabled ? (
        <>
          <p className="muted">Use an authenticator app (such as Google Authenticator, Microsoft Authenticator, 1Password, or Aegis) for a six-digit code at each sign-in.</p>
          <button type="button" className="btn btn-primary" onClick={() => { reset(); setStage("password"); }}>
            Set up two-factor sign-in
          </button>
        </>
      ) : null}
      {stage === "idle" && user.mfaEnabled ? (
        <>
          <p className="muted">
            Your account asks for an authenticator code at sign-in.
            {recoveryCodesLeft === undefined ? "" : ` ${recoveryCodesLeft} unused recovery code${recoveryCodesLeft === 1 ? "" : "s"} remain${recoveryCodesLeft === 1 ? "s" : ""}.`}
          </p>
          {user.builtin ? (
            <>
              {recoveryCodesLeft !== undefined && recoveryCodesLeft <= 3 ? <Banner kind="warn">You are running low on recovery codes.</Banner> : null}
              <p className="muted">
                The built-in admin must use two-factor sign-in, so it cannot be turned off. For a new phone or new recovery codes, another administrator chooses <strong>Reset 2FA</strong> on
                <strong> Users</strong>, and you set it up again at your next sign-in. With no other administrator, use <code>NERDPOLL_RESET_ADMIN</code> (see the install guide).
              </p>
            </>
          ) : (
            <>
              {recoveryCodesLeft !== undefined && recoveryCodesLeft <= 3 ? <Banner kind="warn">You are running low on recovery codes. Turn two-factor off and on again to get a new set.</Banner> : null}
              <button type="button" className="btn btn-danger" onClick={() => { reset(); setStage("disable"); }}>
                Turn off
              </button>
            </>
          )}
        </>
      ) : null}
      {stage === "password" ? (
        <form className="stack" onSubmit={guard(begin)}>
          <Field label="Confirm your password">
            <input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required />
          </Field>
          <div className="form-actions">
            <button type="button" className="btn" onClick={() => setStage("idle")}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              Continue
            </button>
          </div>
        </form>
      ) : null}
      {stage === "scan" && setup ? (
        <form className="stack" onSubmit={guard(enable)}>
          <p>Scan this code with your authenticator app, then enter the six-digit code it shows.</p>
          {qr ? <img className="qr" src={qr} alt="QR code for your authenticator app" width={200} height={200} /> : null}
          <details>
            <summary>Can't scan? Enter the key by hand</summary>
            <p className="mono gap-top">{setup.secret.replace(/(.{4})/g, "$1 ").trim()}</p>
          </details>
          <Field label="Code from the app">
            <input value={code} onChange={(event) => setCode(event.target.value)} inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required />
          </Field>
          <div className="form-actions">
            <button type="button" className="btn" onClick={() => { setSetup(null); setStage("idle"); }}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              Turn on
            </button>
          </div>
        </form>
      ) : null}
      {stage === "codes" ? (
        <div>
          <Banner kind="ok">Two-factor sign-in is on. Your other sessions were signed out.</Banner>
          <p>
            <strong>Save these recovery codes now.</strong> Each works once if you lose your phone. They are not shown again.
          </p>
          <div className="codes">
            {codes.map((item) => (
              <span key={item}>{item}</span>
            ))}
          </div>
          <div className="row">
            <button type="button" className="btn" onClick={() => void navigator.clipboard?.writeText(codes.join("\n"))}>
              Copy
            </button>
            <button type="button" className="btn btn-primary" onClick={() => { setCodes([]); setStage("idle"); }}>
              I saved them
            </button>
          </div>
        </div>
      ) : null}
      {stage === "disable" ? (
        <form className="stack" onSubmit={guard(disable)}>
          <Field label="Password">
            <input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required />
          </Field>
          <Field label="Code from your app, or a recovery code">
            <input value={code} onChange={(event) => setCode(event.target.value)} autoComplete="one-time-code" required maxLength={32} />
          </Field>
          <div className="form-actions">
            <button type="button" className="btn" onClick={() => setStage("idle")}>
              Cancel
            </button>
            <button type="submit" className="btn btn-danger" disabled={busy}>
              Turn off two-factor
            </button>
          </div>
        </form>
      ) : null}
    </section>
  );
}

function SessionsCard() {
  const { data, error, reload } = useLoad(() => get<{ items: Session[] }>("/profile/sessions"), []);
  const paged = usePaged(data?.items);
  const [message, setMessage] = useState("");
  const [actionError, setActionError] = useState("");
  const others = (data?.items ?? []).filter((item) => !item.current).length;
  const signOutOthers = async () => {
    setMessage("");
    setActionError("");
    try {
      await post("/profile/sessions/revoke-others");
      setMessage("Signed out everywhere else.");
      await reload();
    } catch (failure) {
      setActionError(errorText(failure));
    }
  };
  return (
    <section className="card">
      <div className="card-head">
        <h2>Sessions</h2>
        <ConfirmButton
          label="Sign out other sessions"
          className="btn btn-small"
          disabled={others === 0}
          question={`Sign out your ${others} other session${others === 1 ? "" : "s"}?`}
          onConfirm={signOutOthers}
        />
      </div>
      <Banner>{error || actionError}</Banner>
      <Banner kind="ok">{message}</Banner>
      {!data && !error ? <Empty>Loading sessions…</Empty> : null}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Browser</th>
              <th>Address</th>
              <th>Signed in</th>
              <th>Last active</th>
              <th>Expires</th>
            </tr>
          </thead>
          <tbody>
            {paged.shown.map((item, index) => (
              <tr key={index}>
                <td className="small">
                  {item.current ? <span className="pill pill-accent">This browser</span> : null} {item.userAgent.slice(0, 90) || "—"}
                </td>
                <td className="mono small">{item.ip || "—"}</td>
                <td className="small">
                  <When at={item.createdAt} />
                </td>
                <td className="small">
                  <When at={item.lastSeenAt} />
                </td>
                <td className="small">
                  <When at={item.expiresAt} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager state={paged.state} total={paged.total} label="Session pages" />
    </section>
  );
}
