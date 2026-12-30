import { useEffect, useId, useRef, useState } from "react";
import { certificateFile, guideFor, KEYS, osOf, readNames, startNames, SYSTEMS, trustOwn, type GuideStep, type KeyChoice, type Os } from "../lib/https";
import { CopyButton, DownloadLink, Field, Modal } from "./ui";

const ICON = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;

export function LockIcon({ open = false }: { open?: boolean }) {
  return (
    <svg {...ICON}>
      <rect x="5" y="10.5" width="14" height="10" rx="2.2" />
      <path d={open ? "M8 10.5V7a4 4 0 0 1 7.6-1.7" : "M8 10.5V7a4 4 0 0 1 8 0v3.5"} />
      <path d="M12 14.6v2" />
    </svg>
  );
}
export function CertificateIcon() {
  return (
    <svg {...ICON}>
      <path d="M11 17.5H5a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v5" />
      <path d="M6.5 8.5h8M6.5 12h4.5" />
      <circle cx="17" cy="15.5" r="2.7" />
      <path d="m15.4 17.8-.7 3.7 2.3-1.3 2.3 1.3-.7-3.7" />
    </svg>
  );
}
export function KeyIcon() {
  return (
    <svg {...ICON}>
      <circle cx="8" cy="15.5" r="4" />
      <path d="m11 12.7 8.5-8.5M16 7.7l2.6 2.6M13.4 10.3l1.8 1.8" />
    </svg>
  );
}
export function AuthorityIcon() {
  return (
    <svg {...ICON}>
      <path d="M12 2.8 19.5 6v5.4c0 4.6-3.1 8-7.5 9.8-4.4-1.8-7.5-5.2-7.5-9.8V6z" />
      <path d="m8.8 11.8 2.3 2.3 4.2-4.4" />
    </svg>
  );
}
function LaptopIcon() {
  return (
    <svg {...ICON}>
      <rect x="5" y="4.5" width="14" height="10" rx="1.6" />
      <path d="M2.5 18.5h19" />
    </svg>
  );
}

const iconFor = (slot: string) => (slot === "Private key" ? <KeyIcon /> : slot === "CA certificate" ? <AuthorityIcon /> : <CertificateIcon />);

/** The whole way in one picture: what is made, what signs what, and where each part goes. */
function WayPicture() {
  const parts = [
    { icon: <AuthorityIcon />, title: "Your CA", text: "Made once" },
    { icon: <CertificateIcon />, title: "Certificate", text: "For NerdPoll" },
    { icon: <LockIcon />, title: "NerdPoll", text: "Serves HTTPS" },
    { icon: <LaptopIcon />, title: "Your computers", text: "Trust the CA" },
  ];
  const links = ["signs", "is uploaded to", "is opened by"];
  return (
    <ol className="https-way" aria-label="How it fits together">
      {parts.map((part, at) => (
        <li key={part.title}>
          <span className="https-way-icon">{part.icon}</span>
          <strong>{part.title}</strong>
          <span className="small muted">{part.text}</span>
          {links[at] ? <span className="https-way-link small">{links[at]}</span> : null}
        </li>
      ))}
    </ol>
  );
}

export function Commands({ code, shell, label }: { code: string; shell: string; label: string }) {
  return (
    <div className="https-shell">
      <div className="https-shell-bar">
        <span className="https-shell-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span className="https-shell-name">{shell}</span>
        <CopyButton small text={code} name={`Copy the commands: ${label}`} />
      </div>
      {/* Scrolls sideways, so the keyboard must reach it. */}
      <pre tabIndex={0} aria-label={`Commands: ${label}`}>
        {code}
      </pre>
    </div>
  );
}

export function Step({ step, number, shell }: { step: GuideStep & { /** The same in Windows PowerShell. */ windows?: string }; number?: number; shell: string }) {
  return (
    <li className={`https-step${number === undefined ? " single" : ""}`}>
      {number === undefined ? null : (
        <span className="https-step-number" aria-hidden="true">
          {number}
        </span>
      )}
      <div className="https-step-body">
        <h4>{step.title}</h4>
        <p className="muted small">{step.text}</p>
        {step.code ? <Commands code={step.code} shell={step.windows ? "macOS and Linux" : shell} label={step.title} /> : null}
        {step.windows ? <Commands code={step.windows} shell="Windows PowerShell" label={`${step.title}, in Windows PowerShell`} /> : null}
        {step.makes ? (
          <ul className="https-makes" aria-label="Files this makes">
            {step.makes.map((item) => (
              <li key={item.file} className={item.secret ? "secret" : undefined}>
                <code>{item.file}</code>
                <span className="small muted">{item.what}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </li>
  );
}

/** How to make a certificate on macOS, Windows, or Linux, get the files, and trust the CA (#221). */
export function HttpsGuide({ onClose, onRequest, start = "make" }: { onClose: () => void; /** Opens the signing request; none while one waits. */ onRequest?: () => void; start?: "make" | "trust" }) {
  const [os, setOs] = useState<Os>(() => osOf(navigator.userAgent));
  const [typed, setTyped] = useState(() => startNames(window.location.hostname));
  const [key, setKey] = useState<KeyChoice>("rsa-4096");
  const id = useId();
  const trust = useRef<HTMLElement>(null);
  // Opened for the CA alone: that part is at the end.
  useEffect(() => {
    if (start === "trust") trust.current?.scrollIntoView?.({ block: "start" });
  }, [start]);
  const { names, bad } = readNames(typed);
  const system = SYSTEMS.find((item) => item.id === os)!;
  const guide = guideFor(os, names, key);
  const count = guide.make.length + guide.fetch.length;
  return (
    <Modal title="How to make a certificate" onClose={onClose} wide>
      <div className="https-guide">
        <p className="muted">
          Run these commands on the computer NerdPoll runs on, or on your own. They make a small CA of your own and a certificate for NerdPoll.
        </p>
        {onRequest ? (
          <section className="https-what" aria-labelledby={`${id}-ca`}>
            <h3 id={`${id}-ca`}>Do you use a public CA or your company's CA?</h3>
            <p className="small">Then you do not need these commands. NerdPoll can make the private key and the request that the CA signs.</p>
            <button type="button" className="btn btn-small" onClick={onRequest}>
              Create a signing request
            </button>
          </section>
        ) : null}
        <WayPicture />
        <div className="https-guide-form">
          <Field label="Names and addresses people open NerdPoll at" hint="Everything that can stand in the browser's address, with commas between. The certificate is good for these only.">
            <input value={typed} onChange={(event) => setTyped(event.target.value)} spellCheck={false} autoComplete="off" aria-invalid={bad.length > 0 || names.length === 0 || undefined} />
          </Field>
          <Field label="Key">
            <select value={key} onChange={(event) => setKey(event.target.value as KeyChoice)}>
              {KEYS.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </Field>
        </div>
        {bad.length > 0 || names.length === 0 ? (
          <p className="https-inline-problem" role="alert">
            {names.length === 0 && bad.length === 0 ? "Enter at least one name or address." : `Not a host name or an address, so it is left out: ${bad.join(", ")}`}
          </p>
        ) : null}
        <div className="tabs" role="tablist" aria-label="System">
          {SYSTEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              id={`${id}-${item.id}`}
              aria-selected={os === item.id}
              aria-controls={`${id}-panel`}
              className={`tab${os === item.id ? " active" : ""}`}
              onClick={() => setOs(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${os}`} className="https-guide-panel">
          <section aria-labelledby={`${id}-make`}>
            <h3 id={`${id}-make`}>Make the certificate</h3>
            <ol className="https-steps">
              {guide.make.map((step, at) => (
                <Step key={step.title} step={step} number={at + 1} shell={system.shell} />
              ))}
            </ol>
          </section>
          <section aria-labelledby={`${id}-fetch`}>
            <h3 id={`${id}-fetch`}>Get the files and upload them</h3>
            <ol className="https-steps">
              {guide.fetch.map((step, at) => (
                <Step key={step.title} step={step} number={guide.make.length + at + 1} shell={system.shell} />
              ))}
              <li className="https-step">
                <span className="https-step-number" aria-hidden="true">
                  {count + 1}
                </span>
                <div className="https-step-body">
                  <h4>Put each file in its box</h4>
                  <ul className="https-files" aria-label="Which file goes where">
                    {guide.files.map((item) => (
                      <li key={item.file}>
                        <code>{item.file}</code>
                        <span className="https-files-arrow" aria-hidden="true">
                          →
                        </span>
                        <span className="https-files-slot">
                          <span className="https-files-icon">{iconFor(item.slot)}</span>
                          <span>
                            <strong>{item.slot}</strong>
                            <span className="small muted">{item.what}</span>
                          </span>
                        </span>
                      </li>
                    ))}
                  </ul>
                  <p className="https-keep small">{guide.keep}</p>
                </div>
              </li>
            </ol>
          </section>
          <section aria-labelledby={`${id}-trust`} ref={trust}>
            <h3 id={`${id}-trust`}>Trust the CA on every computer that opens NerdPoll</h3>
            <p className="muted small">
              Until then, the connection is encrypted and the browser still warns, because it does not know your CA. Anyone signed in can download the CA certificate from
              NerdPoll. On an iPhone or iPad, open the file, install the profile in Settings, and turn it on under General, About, Certificate Trust Settings.
            </p>
            <ol className="https-steps">
              {guide.trust.map((step, at) => (
                <Step key={step.title} step={step} number={count + 2 + at} shell={system.shell} />
              ))}
            </ol>
          </section>
        </div>
        <div className="form-actions">
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** For a certificate NerdPoll made: accept the warning, or end it for good on a computer. */
export function TrustGuide({ name, download, onClose }: { name: string; download: string; onClose: () => void }) {
  const [os, setOs] = useState<Os>(() => osOf(navigator.userAgent));
  const id = useId();
  const system = SYSTEMS.find((item) => item.id === os)!;
  return (
    <Modal title="Open NerdPoll without the warning" onClose={onClose} wide>
      <div className="https-guide">
        <section className="https-what" aria-label="Accept the warning">
          <h3>Accept the warning once</h3>
          <p className="small">
            NerdPoll signed its certificate itself, so browsers do not know it and warn. The connection is encrypted all the same. Choose <strong>Advanced</strong>, then go on to the page.
            For most people that is all.
          </p>
        </section>
        <section aria-labelledby={`${id}-trust`}>
          <h3 id={`${id}-trust`}>Or trust the certificate on a computer</h3>
          <p className="muted small">The browser then opens NerdPoll without a warning, until the certificate is renewed. In Firefox, and on phones and tablets, accept the warning instead.</p>
          <div className="tabs" role="tablist" aria-label="System">
            {SYSTEMS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                id={`${id}-${item.id}`}
                aria-selected={os === item.id}
                aria-controls={`${id}-panel`}
                className={`tab${os === item.id ? " active" : ""}`}
                onClick={() => setOs(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${os}`} className="https-guide-panel">
            <ol className="https-steps">
              <li className="https-step">
                <span className="https-step-number" aria-hidden="true">
                  1
                </span>
                <div className="https-step-body">
                  <h4>Download the certificate</h4>
                  <p className="small muted">Save it in your Downloads folder. It holds no secret.</p>
                  <DownloadLink small href={download}>
                    Download certificate
                  </DownloadLink>
                </div>
              </li>
              {trustOwn(os, certificateFile(name)).map((step, at) => (
                <Step key={step.title} step={step} number={at + 2} shell={system.shell} />
              ))}
            </ol>
          </div>
        </section>
        <div className="form-actions">
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </Modal>
  );
}
