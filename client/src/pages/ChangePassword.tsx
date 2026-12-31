import { useState, type FormEvent } from "react";
import { Brand } from "../components/Brand";
import { Banner, Field } from "../components/ui";
import { errorText, post } from "../lib/api";
import { usePageTitle } from "../lib/pageTitle";
import { useSession } from "../lib/session";
import type { User } from "../lib/types";

/** Shown when an administrator set a temporary password, and on the built-in admin's first sign-in. */
export function ChangePasswordPage() {
  usePageTitle("Choose a new password");
  const { user, setUser, signOut } = useSession();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (next !== confirm) {
      setError("The new passwords do not match.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await post<{ user: User }>("/profile/password", { currentPassword: current, newPassword: next });
      setUser(res.user);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="center-page">
      <div className="card">
        <Brand />
        <h1 className="gap-top">Choose a new password</h1>
        <p className="muted">
          {user?.builtin
            ? "This is the built-in administrator's first sign-in. Replace the initial password before you continue."
            : "An administrator set a temporary password for you. Choose your own to continue."}
        </p>
        <Banner>{error}</Banner>
        <form className="stack" onSubmit={submit}>
          <Field label="Current password">
            <input type="password" autoComplete="current-password" value={current} onChange={(event) => setCurrent(event.target.value)} required />
          </Field>
          <Field label="New password" hint="At least 12 characters. It must not contain your username.">
            <input type="password" autoComplete="new-password" value={next} onChange={(event) => setNext(event.target.value)} required minLength={12} maxLength={256} />
          </Field>
          <Field label="Confirm new password">
            <input type="password" autoComplete="new-password" value={confirm} onChange={(event) => setConfirm(event.target.value)} required />
          </Field>
          <div className="form-actions">
            <button type="button" className="btn btn-ghost" onClick={() => void signOut()}>
              Sign out
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? "Saving…" : "Save and continue"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
