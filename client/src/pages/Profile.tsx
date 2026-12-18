import { useEffect, useState, type FormEvent } from "react";
import { ProfileFields, type ProfileForm } from "../components/ProfileFields";
import { Banner, Empty, Field, PageHead } from "../components/ui";
import { errorText, get, post, put } from "../lib/api";
import { dateTime, relativeTime } from "../lib/format";
import { qrDataUrl } from "../lib/qr";
import { useSession } from "../lib/session";
import type { Session, User } from "../lib/types";
import { useLoad } from "../lib/useLoad";

export function ProfilePage() {
  const { user, setUser } = useSession();
  const profile = useLoad(() => get<{ user: User; recoveryCodesLeft: number }>("/profile"), []);
  if (!user) return null;
  return (
    <>
      <PageHead title="Your profile" lead={`Signed in as ${user.username} · ${user.role === "admin" ? "Administrator" : "Viewer"}`} />
      <DetailsCard user={user} onSaved={setUser} />
      <div className="grid-2 gap-top">
        <PasswordCard onSaved={setUser} />
        <MfaCard user={user} recoveryCodesLeft={profile.data?.recoveryCodesLeft ?? 0} onChanged={(next) => { setUser(next); void profile.reload(); }} />
      </div>
      <SessionsCard />
    </>
  );
}

function DetailsCard({ user, onSaved }: { user: User; onSaved: (user: User) => void }) {
  const [form, setForm] = useState<ProfileForm>({ username: user.username, firstName: user.firstName, lastName: user.lastName, email: user.email, phone: user.phone, notes: user.notes });
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    setMessage("");
    try {
      const body: Partial<ProfileForm> = { ...form };
      if (user.builtin) delete body.username;
      const res = await put<{ user: User }>("/profile", body);
      onSaved(res.user);
      setMessage("Saved.");
    } catch (failure) {
      setError(errorText(failure));
    }
  };
  return (
    <section className="card">
      <h2>Details</h2>
      <Banner>{error}</Banner>
      <Banner kind="ok">{message}</Banner>
      <form onSubmit={submit}>
        <ProfileFields form={form} onChange={setForm} usernameLocked={user.builtin} />
        <div className="form-actions">
          <button type="submit" className="btn btn-primary">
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
      <form className="stack" onSubmit={submit}>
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
          <button type="submit" className="btn btn-primary">
            Change password
          </button>
        </div>
      </form>
    </section>
  );
}

function MfaCard({ user, recoveryCodesLeft, onChanged }: { user: User; recoveryCodesLeft: number; onChanged: (user: User) => void }) {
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
          <p className="muted">Your account asks for an authenticator code at sign-in. {recoveryCodesLeft} unused recovery codes remain.</p>
          {recoveryCodesLeft <= 3 ? <Banner kind="warn">You are running low on recovery codes. Turn two-factor off and on again to get a new set.</Banner> : null}
          <button type="button" className="btn btn-danger" onClick={() => { reset(); setStage("disable"); }}>
            Turn off
          </button>
        </>
      ) : null}
      {stage === "password" ? (
        <form className="stack" onSubmit={begin}>
          <Field label="Confirm your password">
            <input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required />
          </Field>
          <div className="form-actions">
            <button type="button" className="btn" onClick={() => setStage("idle")}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary">
              Continue
            </button>
          </div>
        </form>
      ) : null}
      {stage === "scan" && setup ? (
        <form className="stack" onSubmit={enable}>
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
            <button type="submit" className="btn btn-primary">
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
        <form className="stack" onSubmit={disable}>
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
            <button type="submit" className="btn btn-danger">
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
  const [message, setMessage] = useState("");
  const others = (data?.items ?? []).filter((item) => !item.current).length;
  return (
    <section className="card">
      <div className="card-head">
        <h2>Sessions</h2>
        <button
          type="button"
          className="btn btn-small"
          disabled={others === 0}
          onClick={() =>
            void post("/profile/sessions/revoke-others").then(() => {
              setMessage("Signed out everywhere else.");
              void reload();
            })
          }
        >
          Sign out other sessions
        </button>
      </div>
      <Banner>{error}</Banner>
      <Banner kind="ok">{message}</Banner>
      {data && data.items.length === 0 ? <Empty>No sessions.</Empty> : null}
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
            {(data?.items ?? []).map((item, index) => (
              <tr key={index}>
                <td className="small">
                  {item.current ? <span className="pill pill-accent">This browser</span> : null} {item.userAgent.slice(0, 90) || "—"}
                </td>
                <td className="mono small">{item.ip || "—"}</td>
                <td className="small">{dateTime(item.createdAt)}</td>
                <td className="small">{relativeTime(item.lastSeenAt)}</td>
                <td className="small">{dateTime(item.expiresAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
