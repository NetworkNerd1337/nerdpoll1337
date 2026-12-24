import { useEffect, useRef, useState, type FormEvent } from "react";
import { AppearanceToggle } from "../components/AppearanceToggle";
import { Brand } from "../components/Brand";
import { Banner, Field } from "../components/ui";
import { errorText, get, post } from "../lib/api";
import { accountsText } from "../lib/cluster";
import { useSession } from "../lib/session";
import { codeStepEnded, keepSignInNotice, recoveryWarning } from "../lib/signIn";
import type { OidcPublic, User } from "../lib/types";

const FEATURES = [
  { title: "SNMP v2c & v3 discovery", text: "Walks system, interface, address, ENTITY, LLDP, and CDP tables on any vendor." },
  { title: "SSH discovery", text: "Polls devices without SNMP, and reads neighbors with each vendor's own commands, with pinned host keys." },
  { title: "Scheduled & on-demand scans", text: "Define networks by CIDR, range, or name, then scan now or on a schedule." },
  { title: "Diagrams in NerdGram", text: "Sends what it finds to NerdGram1337, so your diagrams stay current on their own." },
];

/** What a single sign-on refusal (#135) means, from the `sso` the server puts in the address. */
export const SSO_REFUSALS: Record<string, string> = {
  off: "Single sign-on is off. Sign in with your NerdPoll user name and password.",
  expired: "That single sign-on took too long or was already used. Start again.",
  provider: "The identity provider did not sign you in. Ask your administrator to check that you are assigned to NerdPoll there.",
  unavailable: "NerdPoll could not reach the identity provider. Try again, or ask your administrator to test single sign-on in Settings.",
  failed: "Single sign-on did not work: NerdPoll could not confirm who you are. Your administrator can see why in the audit log.",
  no_access: "You are signed in at the identity provider, but in no group that may use NerdPoll. Ask your administrator for access.",
  disabled: "Your NerdPoll account is disabled. Ask an administrator to turn it back on.",
  conflict: "A NerdPoll user already has your user name and is not linked to single sign-on. Ask an administrator to rename or remove it.",
};

/** A small animated topology: the polling engine at the center, devices answering around it. */
function PulseMap() {
  const nodes = [
    { x: 40, y: 30 },
    { x: 40, y: 82 },
    { x: 170, y: 56, hot: true },
    { x: 300, y: 22 },
    { x: 300, y: 90 },
    { x: 235, y: 100 },
  ];
  const hub = nodes[2]!;
  return (
    <svg className="pulse-map" viewBox="0 0 340 112" aria-hidden="true">
      {nodes.map((node, i) => (i === 2 ? null : <line key={`l${i}`} x1={hub.x} y1={hub.y} x2={node.x} y2={node.y} />))}
      <line x1={40} y1={30} x2={40} y2={82} />
      <line x1={300} y1={22} x2={300} y2={90} />
      {nodes.map((node, i) => (
        <circle key={`c${i}`} cx={node.x} cy={node.y} r={node.hot ? 11 : 8} className={node.hot ? "hot" : undefined} />
      ))}
    </svg>
  );
}

export function LandingPage() {
  const { setUser } = useSession();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"password" | "mfa">("password");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const codeRef = useRef<HTMLInputElement>(null);
  const [sso, setSso] = useState<OidcPublic | null>(null);
  const [accounts, setAccounts] = useState("");
  const [ssoError] = useState(() => {
    const reason = new URLSearchParams(window.location.search).get("sso");
    return reason ? (SSO_REFUSALS[reason] ?? SSO_REFUSALS.failed!) : "";
  });

  // Single sign-on, when an administrator has turned it on: its button goes first.
  useEffect(() => {
    let live = true;
    get<OidcPublic>("/auth/oidc")
      .then((answer) => live && setSso(answer))
      .catch(() => live && setSso(null));
    // In a cluster, say whose accounts this node takes (#174).
    get<{ role?: string }>("/health")
      .then((answer) => live && setAccounts(accountsText(answer.role)))
      .catch(() => undefined);
    // The refusal is read once; a reload should not show it again.
    if (window.location.search.includes("sso=")) window.history.replaceState(null, "", window.location.pathname);
    return () => {
      live = false;
    };
  }, []);
  const builtinOnly = sso?.enabled === true && sso.localSignIn === "builtin";

  // The second step asks for one thing: put the cursor there.
  useEffect(() => {
    if (step === "mfa") codeRef.current?.focus();
  }, [step]);

  const submitPassword = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res = await post<{ mfaRequired: boolean; user?: User }>("/auth/login", { username, password });
      setPassword("");
      if (res.mfaRequired) {
        setStep("mfa");
      } else if (res.user) {
        setUser(res.user);
      }
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };

  const submitCode = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res = await post<{ user: User; recoveryCodesLeft: number }>("/auth/mfa", { code });
      // Signing in opens another page at once: the warning goes with it (Layout shows it).
      keepSignInNotice(recoveryWarning(res.recoveryCodesLeft));
      setUser(res.user);
    } catch (failure) {
      setError(errorText(failure));
      setCode("");
      if (codeStepEnded(failure)) setStep("password");
      // Clicking Verify moved focus to the button; a wrong code goes back to the box.
      else codeRef.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="landing">
      <header className="landing-top">
        <Brand />
        <AppearanceToggle />
      </header>
      <main className="landing-main">
        <section className="hero">
          <div className="hero-art">
            <img src="/branding/networknerd1337.jpg" alt="NetworkNerd1337" width={112} height={112} />
            <PulseMap />
          </div>
          <span className="hero-kicker">Part of the NetworkNerd1337 ecosystem</span>
          <h1>
            Know every device. <em>Keep every diagram current.</em>
          </h1>
          <p className="hero-lead">
            NerdPoll1337 is the polling engine for your networks. It discovers and interrogates devices over SNMP and SSH, keeps an
            inventory of what it finds, and feeds NerdGram1337 so your network diagrams build and maintain themselves.
          </p>
          <div className="features">
            {FEATURES.map((feature) => (
              <div className="feature" key={feature.title}>
                <strong>{feature.title}</strong>
                <span>{feature.text}</span>
              </div>
            ))}
          </div>
        </section>
        <section className="card login-card" aria-labelledby="login-title">
          <h2 id="login-title">{step === "password" ? "Sign in" : "Two-factor check"}</h2>
          <p className="muted small">
            {step === "password"
              ? builtinOnly
                ? `Sign in with ${sso!.name}. Password sign-in is only for the built-in admin.`
                : "Use the account your NerdPoll administrator gave you."
              : "Enter the six-digit code from your authenticator app, or one of your recovery codes."}
          </p>
          {step === "password" && accounts ? <Banner kind="info">{accounts}</Banner> : null}
          <Banner>{error || (step === "password" ? ssoError : "")}</Banner>
          {step === "password" && sso?.enabled ? (
            <div className="sso-block">
              <a className="btn btn-primary sso-button" href="/api/auth/oidc/start">
                <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
                  <path d="M10 2.5 3.5 5v4.6c0 4 2.8 7 6.5 7.9 3.7-.9 6.5-3.9 6.5-7.9V5L10 2.5Z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
                  <path d="m7 10 2.1 2.1L13.3 8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                Sign in with {sso.name}
              </a>
              <div className="sso-divider" role="separator">
                <span>{builtinOnly ? "or, for the built-in admin" : "or with a NerdPoll password"}</span>
              </div>
            </div>
          ) : null}
          {step === "password" ? (
            <form onSubmit={submitPassword}>
              <Field label="Username">
                <input autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} required maxLength={64} />
              </Field>
              <Field label="Password">
                <input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required maxLength={256} />
              </Field>
              <button className={sso?.enabled ? "btn" : "btn btn-primary"} type="submit" disabled={busy}>
                {busy ? "Signing in…" : sso?.enabled ? "Sign in with password" : "Sign in"}
              </button>
            </form>
          ) : (
            <form onSubmit={submitCode}>
              <Field label="Authentication code">
                <input
                  ref={codeRef}
                  autoComplete="one-time-code"
                  inputMode="text"
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                  required
                  maxLength={32}
                  placeholder="123456"
                />
              </Field>
              <button className="btn btn-primary" type="submit" disabled={busy}>
                {busy ? "Checking…" : "Verify"}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setStep("password");
                  setCode("");
                  setError("");
                }}
              >
                Start over
              </button>
            </form>
          )}
        </section>
      </main>
      <footer className="landing-foot">NerdPoll1337 · discovery and polling for NerdGram1337 · by NetworkNerd1337</footer>
    </div>
  );
}
