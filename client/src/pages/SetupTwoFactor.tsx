import { useEffect, useRef, useState, type FormEvent } from "react";
import { Brand } from "../components/Brand";
import { Banner, Field, useBusy } from "../components/ui";
import { errorText, post } from "../lib/api";
import { qrDataUrl } from "../lib/qr";
import { useSession } from "../lib/session";
import type { User } from "../lib/types";

/**
 * The built-in admin's required two-factor setup: shown after the first
 * password change, and again after an administrator resets its two-factor
 * sign-in. The server refuses every other page's requests until it is done.
 */
export function SetupTwoFactorPage() {
  const { setUser, signOut } = useSession();
  const { busy, submit: guard } = useBusy();
  const [stage, setStage] = useState<"password" | "scan" | "codes">("password");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [qr, setQr] = useState("");
  const [codes, setCodes] = useState<string[]>([]);
  const [done, setDone] = useState<User | null>(null);
  const [error, setError] = useState("");
  const codeRef = useRef<HTMLInputElement>(null);

  useEffect(() => setQr(setup ? qrDataUrl(setup.uri) : ""), [setup]);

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
      setDone(res.user);
      setSetup(null);
      setCode("");
      setStage("codes");
    } catch (failure) {
      setError(errorText(failure));
      setCode("");
      codeRef.current?.focus();
    }
  };

  return (
    <div className="center-page">
      <div className="card">
        <Brand />
        <h1 className="gap-top">Set up two-factor sign-in</h1>
        <p className="muted">
          The built-in administrator must use two-factor sign-in. Use an authenticator app (such as Google Authenticator, Microsoft Authenticator, 1Password, or Aegis)
          for a six-digit code at each sign-in.
        </p>
        <Banner>{error}</Banner>
        {stage === "password" ? (
          <form className="stack" onSubmit={guard(begin)}>
            <Field label="Confirm your password">
              <input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required autoFocus />
            </Field>
            <div className="form-actions">
              <button type="button" className="btn btn-ghost" onClick={() => void signOut()}>
                Sign out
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
              <input
                ref={codeRef}
                value={code}
                onChange={(event) => setCode(event.target.value)}
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="\d{6}"
                maxLength={6}
                required
                autoFocus
              />
            </Field>
            <div className="form-actions">
              <button type="button" className="btn btn-ghost" onClick={() => void signOut()}>
                Sign out
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                Turn on
              </button>
            </div>
          </form>
        ) : null}
        {stage === "codes" ? (
          <div className="stack">
            <Banner kind="ok">Two-factor sign-in is on.</Banner>
            <p>
              <strong>Save these recovery codes now.</strong> Each works once if you lose your phone. They are not shown again.
            </p>
            <div className="codes">
              {codes.map((item) => (
                <span key={item}>{item}</span>
              ))}
            </div>
            <div className="form-actions">
              <button type="button" className="btn" onClick={() => void navigator.clipboard?.writeText(codes.join("\n"))}>
                Copy
              </button>
              <button type="button" className="btn btn-primary" onClick={() => done && setUser(done)}>
                I saved them, continue
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
