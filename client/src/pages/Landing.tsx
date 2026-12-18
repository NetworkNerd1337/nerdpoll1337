import { useEffect, useRef, useState, type FormEvent } from "react";
import { AppearanceToggle } from "../components/AppearanceToggle";
import { Brand } from "../components/Brand";
import { Banner, Field } from "../components/ui";
import { errorText, post } from "../lib/api";
import { useSession } from "../lib/session";
import type { User } from "../lib/types";

const FEATURES = [
  { title: "SNMP v2c & v3 discovery", text: "Walks system, interface, address, ENTITY, LLDP, and CDP tables on any vendor." },
  { title: "SSH discovery", text: "Polls devices without SNMP, and reads neighbors with each vendor's own commands, with pinned host keys." },
  { title: "Scheduled & on-demand scans", text: "Define networks by CIDR, range, or name, then scan now or on a schedule." },
  { title: "Diagrams in NerdGram", text: "Sends what it finds to NerdGram1337, so your diagrams stay current on their own." },
];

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
  const [notice, setNotice] = useState("");
  const codeRef = useRef<HTMLInputElement>(null);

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
      if (res.recoveryCodesLeft <= 3) setNotice(`You have ${res.recoveryCodesLeft} recovery codes left.`);
      setUser(res.user);
    } catch (failure) {
      setError(errorText(failure));
      setCode("");
      if (failure instanceof Error && /expired|again/i.test(failure.message)) setStep("password");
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
              ? "Use the account your NerdPoll administrator gave you."
              : "Enter the six-digit code from your authenticator app, or one of your recovery codes."}
          </p>
          <Banner>{error}</Banner>
          <Banner kind="warn">{notice}</Banner>
          {step === "password" ? (
            <form onSubmit={submitPassword}>
              <Field label="Username">
                <input autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} required maxLength={64} />
              </Field>
              <Field label="Password">
                <input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required maxLength={256} />
              </Field>
              <button className="btn btn-primary" type="submit" disabled={busy}>
                {busy ? "Signing in…" : "Sign in"}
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
