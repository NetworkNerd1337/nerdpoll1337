import { useEffect, useId, useRef, useState, type DragEvent, type ReactNode } from "react";
import { dayOf } from "../lib/format";
import { del, errorText, get, patch, post, put } from "../lib/api";
import { addressOver, expiryText, fileToBase64, holdJump, HTTPS_CHANGED, innerNames, KEYS, readNames, type KeyChoice } from "../lib/https";
import type { CertificateBrief, HttpsCheck, HttpsField, HttpsStatus, RequestSubject } from "../lib/types";
import { useLoad } from "../lib/useLoad";
import { FoldCard } from "./FoldCard";
import { AuthorityIcon, CertificateIcon, HttpsGuide, KeyIcon, LockIcon, TrustGuide } from "./HttpsGuide";
import { InfoTip } from "./InfoTip";
import { RestartHelp } from "./RestartHelp";
import { Banner, ConfirmButton, CopyButton, DownloadLink, Empty, Field, Modal, useBusy, When } from "./ui";

type Answer = { https: HttpsStatus };
const idOf = (fingerprint: string) => fingerprint.replaceAll(":", "").toLowerCase();
/** What the words of the workflow mean, in a sentence or two. */
const MEANS = {
  "Identity certificate": "Says which names and addresses NerdPoll has. Browsers compare it with the address they opened. It is public.",
  "Private key": "The secret half of the certificate. It proves that the certificate is NerdPoll's own. NerdPoll stores it encrypted and never shows it again.",
  "CA certificate": "Belongs to the certificate authority (CA) that signed the identity certificate. A computer that trusts the CA trusts NerdPoll. It is public.",
  "Chain of trust": "Who vouches for whom. The one at the top signed the next, down to NerdPoll's certificate. A browser that trusts the top trusts them all.",
  "Trusted CA certificates": "The trust store of NerdPoll itself, for servers it connects to. It does not change what your browser trusts.",
  "Signing request": "What a CA needs to sign a certificate: the names, and the public half of a key. It is also called a CSR. It holds no secret.",
  "SHA-256 fingerprint": "A short sum of the whole certificate. Compare it with the one the browser shows, to be sure you see this certificate and not another.",
} as const;
const Means = ({ word }: { word: keyof typeof MEANS }) => <InfoTip about={word}>{MEANS[word]}</InfoTip>;

/** On, and for how long yet: a folded card must not hide a certificate that runs out, or a request that waits. */
function Connected({ status }: { status: HttpsStatus }) {
  const waits = status.request ? <span className="pill pill-accent">Waiting for a CA</span> : null;
  if (!status.on)
    return (
      <>
        <span className="pill">{status.heldOff ? "Held off" : "Plain HTTP"}</span>
        {waits}
      </>
    );
  const expiry = status.certificate ? expiryText(status.certificate) : null;
  return (
    <>
      <span className="pill pill-ok">
        <span className="dot" aria-hidden="true" />
        On
      </span>
      {expiry && expiry.pill !== "pill-ok" ? <span className={`pill ${expiry.pill}`}>{expiry.label}</span> : null}
      {waits}
    </>
  );
}

/** HTTPS for the whole application (#218): on or off, the certificate, and the trust store. */
export function HttpsCard({ on }: { /** The page it is on: a slave and an HA master have it on Cluster. */ on: "settings" | "cluster" }) {
  const { data, error, setData } = useLoad(() => get<Answer>("/https"), []);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  /** What is uploaded: a certificate with its own key, or the one a CA made from the signing request. */
  const [setup, setSetup] = useState<"own" | "signed" | null>(null);
  const [requesting, setRequesting] = useState(false);
  const [generate, setGenerate] = useState(false);
  const [guide, setGuide] = useState<"make" | "trust" | null>(null);
  const [adding, setAdding] = useState(false);
  const [restart, setRestart] = useState<"restart" | "rescue" | null>(null);
  /** The port changed its protocol: this page's address no longer works. */
  const [moved, setMoved] = useState<"https" | "http" | null>(null);
  const status = data?.https;
  useEffect(() => () => holdJump(false), []);
  // The warning on the same page asks again (#224).
  const fingerprint = status?.certificate?.fingerprint;
  useEffect(() => {
    window.dispatchEvent(new Event(HTTPS_CHANGED));
  }, [fingerprint, status?.on]);

  /** A new certificate, uploaded or made here. */
  const installed = (answer: Answer) => {
    setData(answer);
    if (answer.https.on && !status?.on) setMoved("https");
    else {
      holdJump(false);
      setMessage({ kind: "ok", text: answer.https.on ? "The new certificate is in use. Nobody was signed out." : "The certificate is stored. HTTPS starts once NERDPOLL_HTTPS=off is removed." });
    }
  };

  const act = async (action: () => Promise<Answer>, done: string | ((answer: Answer) => string)) => {
    setMessage(null);
    // Whether the answer moves the page is known only with it.
    holdJump(true);
    try {
      const answer = await action();
      const was = status?.on;
      setData(answer);
      if (answer.https.on !== was) setMoved(answer.https.on ? "https" : "http");
      else {
        holdJump(false);
        setMessage({ kind: "ok", text: typeof done === "string" ? done : done(answer) });
      }
    } catch (failure) {
      holdJump(false);
      setMessage({ kind: "error", text: errorText(failure) });
    }
  };

  const certificate = status?.certificate ?? null;
  const root = certificate ? (certificate.chain.at(-1) ?? certificate) : null;
  const expiry = certificate ? expiryText(certificate) : null;
  return (
    <FoldCard
      id="https"
      fold={`${on}.https`}
      title="HTTPS"
      summary="Encrypt the web interface, the API, and MCP, with a certificate of your own or one NerdPoll makes."
      status={status ? <Connected status={status} /> : null}
      defaultOpen={on === "cluster"}
      className="https-card"
      about="Encrypts the web interface, the API, and MCP. With a certificate, NerdPoll takes HTTPS only. Without one, it stays on plain HTTP."
      actions={
        <>
          <button type="button" className="btn" onClick={() => setGuide("make")}>
            How to make a certificate
          </button>
          {status ? (
            <>
              <button type="button" className="btn" onClick={() => setSetup("own")}>
                {certificate ? "Replace certificate" : "Upload a certificate"}
              </button>
              {status.request ? null : (
                <button type="button" className="btn" onClick={() => setRequesting(true)}>
                  Create a signing request
                </button>
              )}
              <button type="button" className={certificate || status.request ? "btn" : "btn btn-primary"} onClick={() => setGenerate(true)}>
                Generate my own certificate
              </button>
            </>
          ) : null}
          {status && certificate && !status.on && !status.heldOff ? (
            <ConfirmButton
              className="btn btn-primary"
              label="Turn on HTTPS"
              question={`Turn on HTTPS with the stored certificate ${certificate.name}? Everyone is signed out, and plain HTTP stops working at once, for scripts too.`}
              onConfirm={() => act(() => post<Answer>("/https/on"), "")}
            />
          ) : null}
          {status && (status.on || status.heldOff) ? (
            <ConfirmButton
              label="Turn off HTTPS"
              className="btn btn-danger"
              question="Turn off HTTPS? Passwords, API tokens, and everything on these pages then cross the network in the clear. Everyone is signed out. The certificate stays stored, so you can turn HTTPS on again."
              onConfirm={() => act(() => post<Answer>("/https/off"), "HTTPS is turned off.")}
            />
          ) : null}
        </>
      }
    >
      <Banner>{error}</Banner>
      {message ? <Banner kind={message.kind}>{message.text}</Banner> : null}
      {!status ? (
        error ? null : <Empty>Loading…</Empty>
      ) : (
        <>
          <Connection status={status} />
          <Notes status={status} onRestart={() => setRestart("restart")} />
          <p className="https-restart small muted">
            <span>Changes here count at once. NerdPoll does not need a restart.</span>
            <button type="button" className="text-link" onClick={() => setRestart("restart")}>
              When and how to restart
            </button>
          </p>
          {status.request ? (
            <WaitingRequest
              request={status.request}
              onUpload={() => setSetup("signed")}
              onDiscard={() => act(() => del<Answer>("/https/request"), "Discarded the signing request and its private key.")}
            />
          ) : null}
          {certificate && root && expiry ? (
            <div className="https-identity">
              <div className="https-identity-main">
                <h3>{status.on ? "The certificate in use" : "The stored certificate"}</h3>
                <dl className="mcp-facts">
                  <div>
                    <dt>Name</dt>
                    <dd className="https-break">{certificate.name}</dd>
                  </div>
                  <div>
                    <dt>Expires</dt>
                    <dd>
                      <span className={`pill ${expiry.pill}`}>
                        <span className="dot" aria-hidden="true" />
                        {expiry.label}
                      </span>
                    </dd>
                  </div>
                  <div>
                    <dt>Good for</dt>
                    <dd>
                      <Names names={certificate.names} />
                    </dd>
                  </div>
                  <div>
                    <dt>Key</dt>
                    <dd>{certificate.key}</dd>
                  </div>
                  <div>
                    <dt>{certificate.generated ? "Made" : "Added"}</dt>
                    <dd>
                      <When at={certificate.addedAt} /> by {certificate.addedBy}
                    </dd>
                  </div>
                  <div>
                    <dt>
                      SHA-256 fingerprint <Means word="SHA-256 fingerprint" />
                    </dt>
                    <dd>
                      <code className="https-print">{certificate.fingerprint}</code>
                    </dd>
                  </div>
                </dl>
                {certificate.generated ? (
                  <label className="check https-auto-renew">
                    <input
                      type="checkbox"
                      checked={certificate.autoRenew}
                      onChange={(event) => {
                        const autoRenew = event.target.checked;
                        void act(() => patch<Answer>("/https", { autoRenew }), autoRenew ? "NerdPoll renews this certificate by itself." : "NerdPoll no longer renews this certificate by itself.");
                      }}
                    />
                    <span>
                      <strong>Renew automatically</strong>
                      <span className="small muted">NerdPoll makes the next certificate 60 days before this one expires. Browsers then warn once more.</span>
                    </span>
                  </label>
                ) : null}
                <div className="row">
                  {certificate.generated ? (
                    <ConfirmButton
                      label="Renew"
                      className={`btn btn-small${certificate.expiring || certificate.expired ? " btn-primary" : ""}`}
                      question={`Make a new certificate for the same names, with the same kind of key? ${status.on ? "It is used at once, and nobody is signed out. " : ""}Browsers warn once more, and a computer or script that trusts this certificate needs the new one.`}
                      onConfirm={() => act(() => post<Answer>("/https/renew"), (answer) => `Renewed. The new certificate is good until ${dayOf(answer.https.certificate!.notAfter)}.`)}
                    />
                  ) : null}
                  {certificate.publicAuthority ? null : (
                    <>
                      <DownloadLink small href={`/api/https/authorities/${idOf(root.fingerprint)}`}>
                        {certificate.selfSigned ? "Download certificate" : "Download CA certificate"}
                      </DownloadLink>
                      <button type="button" className="btn btn-small" onClick={() => setGuide("trust")}>
                        How to trust it
                      </button>
                    </>
                  )}
                  {!status.on && !status.heldOff ? (
                    <ConfirmButton
                      label="Delete certificate"
                      question={`Delete the certificate ${certificate.name} and its private key from NerdPoll? To turn HTTPS on again, you generate or upload a certificate.`}
                      onConfirm={() => act(() => del<Answer>("/https/certificate"), "Deleted the certificate and its private key.")}
                    />
                  ) : null}
                </div>
              </div>
              <Chain leaf={certificate} chain={certificate.chain} publicAuthority={certificate.publicAuthority} generated={certificate.generated} />
            </div>
          ) : null}
          <div className="https-trust">
            <div className="https-trust-head">
              <div>
                <h3>
                  Trusted CA certificates <Means word="Trusted CA certificates" />
                </h3>
                <p className="muted small">NerdPoll trusts these beside the public CAs when it connects to NerdGram, NetBox, a webhook, single sign-on, or an AI server.</p>
              </div>
              <button type="button" className="btn btn-small" onClick={() => setAdding(true)}>
                Add CA certificate
              </button>
            </div>
            {status.authorities.length === 0 ? (
              <Empty>No CA certificate of your own yet. NerdPoll trusts the public CAs.</Empty>
            ) : (
              <ul className="https-authorities">
                {status.authorities.map((item) => (
                  <li key={item.fingerprint}>
                    <span className="https-authority-icon">
                      <AuthorityIcon />
                    </span>
                    <div className="https-authority-text">
                      <strong className="https-break">{item.name}</strong>
                      <span className="small muted">
                        Until {dayOf(item.notAfter)}. Added <When at={item.addedAt} /> by {item.addedBy}.
                      </span>
                    </div>
                    {item.used ? <span className="pill pill-accent">Signed NerdPoll's certificate</span> : null}
                    <span className="row https-authority-actions">
                      <DownloadLink small href={`/api/https/authorities/${idOf(item.fingerprint)}`} name={`Download ${item.name}`} />
                      {item.used ? null : (
                        <ConfirmButton
                          label="Remove"
                          question={`Stop trusting ${item.name}? NerdPoll then refuses servers whose certificate only this CA signed.`}
                          onConfirm={() => act(() => del<Answer>(`/https/authorities/${idOf(item.fingerprint)}`), `NerdPoll no longer trusts ${item.name}.`)}
                        />
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
      {setup && status ? (
        <SetupDialog
          key={setup}
          status={status}
          signed={setup === "signed"}
          onClose={() => setSetup(null)}
          onGuide={() => setGuide("make")}
          onRequest={() => {
            setSetup(null);
            setRequesting(true);
          }}
          onSigned={() => setSetup("signed")}
          onRestart={() => setRestart("restart")}
          onRescue={() => setRestart("rescue")}
          onDone={(answer) => {
            setSetup(null);
            installed(answer);
          }}
        />
      ) : null}
      {requesting && status ? (
        <RequestDialog
          status={status}
          onClose={() => setRequesting(false)}
          onDone={(answer) => {
            setRequesting(false);
            setData(answer);
            setMessage({ kind: "ok", text: "The signing request is ready. Send it to your CA." });
          }}
        />
      ) : null}
      {generate && status ? (
        <GenerateDialog
          status={status}
          onClose={() => setGenerate(false)}
          onRescue={() => setRestart("rescue")}
          onDone={(answer) => {
            setGenerate(false);
            installed(answer);
          }}
        />
      ) : null}
      {adding ? (
        <AuthorityDialog
          onClose={() => setAdding(false)}
          onDone={(answer) => {
            setAdding(false);
            setData(answer);
            const names = answer.added.map((item) => item.name).join(", ");
            setMessage({ kind: "ok", text: names ? `NerdPoll now trusts ${names}.` : "NerdPoll trusted it already." });
          }}
        />
      ) : null}
      {moved ? <MovedDialog to={moved} certificate={certificate} onGuide={() => setGuide("trust")} onRescue={() => setRestart("rescue")} /> : null}
      {restart ? <RestartHelp key={restart} runs={status?.runs} start={restart} onClose={() => setRestart(null)} /> : null}
      {guide === "trust" && certificate?.selfSigned ? (
        <TrustGuide name={certificate.name} download={`/api/https/authorities/${idOf(certificate.fingerprint)}`} onClose={() => setGuide(null)} />
      ) : guide ? (
        <HttpsGuide
          start={guide}
          onClose={() => setGuide(null)}
          onRequest={
            status && !status.request
              ? () => {
                  setGuide(null);
                  setSetup(null);
                  setRequesting(true);
                }
              : undefined
          }
        />
      ) : null}
    </FoldCard>
  );
}

function Names({ names }: { names: string[] }) {
  if (names.length === 0) return <span className="muted">No names listed</span>;
  return (
    <ul className="https-names">
      {names.map((name) => (
        <li key={name} className="mono">
          {name}
        </li>
      ))}
    </ul>
  );
}

/** The signing request that waits for a CA (#278): send it, then upload what comes back. */
function WaitingRequest({ request, onUpload, onDiscard }: { request: NonNullable<HttpsStatus["request"]>; onUpload: () => void; onDiscard: () => Promise<void> }) {
  const { organization, unit, city, state, country } = request.subject;
  const about = [organization, unit, city, state, country].filter(Boolean).join(", ");
  return (
    <section className="https-request" aria-labelledby="https-request-title">
      <div>
        <h3 id="https-request-title">
          Signing request <Means word="Signing request" />
        </h3>
        <p className="muted small">Send this request to your CA. When the signed certificate comes back, upload it here. NerdPoll keeps the private key, encrypted, so you need no key file.</p>
      </div>
      <dl className="mcp-facts">
        <div>
          <dt>Asks for</dt>
          <dd>
            <Names names={request.names} />
          </dd>
        </div>
        <div>
          <dt>Key</dt>
          <dd>{request.key}</dd>
        </div>
        {about ? (
          <div>
            <dt>Organization details</dt>
            <dd className="https-break">{about}</dd>
          </div>
        ) : null}
        <div>
          <dt>Created</dt>
          <dd>
            <When at={request.createdAt} /> by {request.createdBy}
          </dd>
        </div>
      </dl>
      <div className="https-shell">
        {/* Scrolls, so the keyboard must reach it. */}
        <pre tabIndex={0} aria-label="The signing request">
          {request.csr}
        </pre>
      </div>
      <div className="row">
        <button type="button" className="btn btn-primary" onClick={onUpload}>
          Upload the signed certificate
        </button>
        <CopyButton text={request.csr} name="Copy the signing request" />
        <DownloadLink href="/api/https/request" name="Download the signing request" />
        <ConfirmButton
          label="Discard"
          className="btn btn-danger"
          question={`Discard the signing request for ${request.names[0]} and its private key? A certificate your CA makes from it, or made already, can then no longer be used.`}
          onConfirm={onDiscard}
        />
      </div>
    </section>
  );
}

/** How the browser reaches NerdPoll now, in a picture. */
function Connection({ status }: { status: HttpsStatus }) {
  const safe = status.reached !== "http";
  const words = {
    https: { title: "HTTPS is on", text: "Plain HTTP is refused. The web interface, the API, and MCP go over HTTPS." },
    proxy: { title: status.on ? "HTTPS is on" : "HTTPS through a reverse proxy", text: status.on ? "Plain HTTP is refused, from the proxy too." : "The proxy speaks HTTPS with you. It reaches NerdPoll over plain HTTP." },
    http: { title: status.on ? "HTTPS is on" : "Plain HTTP", text: status.on ? "Plain HTTP is refused." : "Anyone on the path can read passwords and tokens. That is fine on this computer only." },
  }[status.reached];
  return (
    <div className={`https-connection ${status.on || safe ? "safe" : "open"}`} role="group" aria-label="Connection">
      <span className="https-connection-lock">
        <LockIcon open={!status.on && !safe} />
      </span>
      <div>
        <strong>{words.title}</strong>
        <p className="small muted">{words.text}</p>
      </div>
      <code className="https-connection-address">{`${status.on || safe ? "https" : "http"}://${window.location.host}`}</code>
    </div>
  );
}

function Notes({ status, onRestart }: { status: HttpsStatus; onRestart: () => void }) {
  const how = (
    <button type="button" className="text-link" onClick={onRestart}>
      How to do that
    </button>
  );
  return (
    <>
      {status.heldOff ? (
        <Banner kind="warn">
          HTTPS is turned on, but <code>NERDPOLL_HTTPS=off</code> keeps NerdPoll on plain HTTP. Generate or upload a certificate that works, or turn HTTPS off, then remove the variable and start NerdPoll without it. {how}
        </Banner>
      ) : status.offByEnvironment ? (
        <Banner kind="info">
          <code>NERDPOLL_HTTPS=off</code> is set, so HTTPS stays off. You can generate or upload a certificate now. It is used once NerdPoll starts without the variable. {how}
        </Banner>
      ) : null}
      {status.on && status.certificate?.expired ? <Banner kind="error">The certificate has expired, so browsers warn everyone. {status.certificate.generated ? "Renew" : "Replace"} it.</Banner> : null}
      {status.on && status.certificate?.expiring ? <Banner kind="warn">The certificate expires soon. {status.certificate.generated ? "Renew" : "Replace"} it before then: nobody is signed out.</Banner> : null}
      {status.on && status.coversHost === false && status.reached === "https" ? (
        <Banner kind="warn">You opened NerdPoll at {status.host}, and the certificate is not for that name. Browsers warn there.</Banner>
      ) : null}
    </>
  );
}

/** From the certificate up to the CA that computers must trust. */
function Chain({ leaf, chain, publicAuthority, generated = false }: { leaf: CertificateBrief; chain: CertificateBrief[]; publicAuthority: boolean; generated?: boolean }) {
  const all = chain.toReversed();
  const top = all[0];
  return (
    <div className="https-chain-box">
      <h3>
        Chain of trust <Means word="Chain of trust" />
      </h3>
      <ol className="https-chain" aria-label="Chain of trust, from the top">
        {all.map((item) => (
          <li key={item.fingerprint}>
            <span className="https-chain-icon">
              <AuthorityIcon />
            </span>
            <div>
              <strong className="https-break">{item.name}</strong>
              <span className="small muted">{item === top ? (publicAuthority ? "Public CA, which browsers trust" : "Your CA. Computers must trust it") : "CA in between"}</span>
            </div>
          </li>
        ))}
        <li className="leaf">
          <span className="https-chain-icon">
            <CertificateIcon />
          </span>
          <div>
            <strong className="https-break">{leaf.name}</strong>
            <span className="small muted">{chain.length ? "NerdPoll's certificate" : generated ? "NerdPoll made and signed it itself. Browsers warn until you accept it" : "Signed by itself. Computers must trust it"}</span>
          </div>
        </li>
      </ol>
    </div>
  );
}

// --- choosing files ----------------------------------------------------------------

type Chosen = { name: string; data: string };
const ACCEPT = ".pem,.crt,.cer,.der,.key,.pfx,.p12,.p7b,.p7c";
/** Past any certificate, and what the server takes. */
const MAX_FILE = 512 * 1024;

function FileSlot({
  title,
  about,
  hint,
  icon,
  files,
  multiple = false,
  state,
  notes,
  onFiles,
  onRemove,
}: {
  title: string;
  /** What the word means. */
  about?: ReactNode;
  hint: string;
  icon: ReactNode;
  files: Chosen[];
  multiple?: boolean;
  state: "" | "ok" | "bad";
  notes: string[];
  onFiles: (files: Chosen[]) => void;
  onRemove: (at: number) => void;
}) {
  const [over, setOver] = useState(false);
  const [refused, setRefused] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const take = async (list: FileList | null) => {
    const chosen = [...(list ?? [])].slice(0, multiple ? 20 : 1);
    if (chosen.length === 0) return;
    const large = chosen.find((file) => file.size > MAX_FILE);
    setRefused(large ? `${large.name} is too large for a certificate or a key.` : "");
    if (!large) onFiles(await Promise.all(chosen.map(async (file) => ({ name: file.name, data: await fileToBase64(file) }))));
    // The same file can be chosen again, after it was made anew.
    if (input.current) input.current.value = "";
  };
  const drop = (event: DragEvent) => {
    event.preventDefault();
    setOver(false);
    void take(event.dataTransfer.files);
  };
  const lines = refused ? [refused] : notes;
  return (
    <div
      className={`https-slot ${refused ? "bad" : state}${over ? " over" : ""}${files.length ? " filled" : ""}`}
      role="group"
      aria-labelledby={`${id}-title`}
      onDragOver={(event) => {
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={(event) => !event.currentTarget.contains(event.relatedTarget as Node | null) && setOver(false)}
      onDrop={drop}
    >
      <span className="https-slot-icon">{icon}</span>
      <span className="https-slot-title">
        <strong id={`${id}-title`}>{title}</strong>
        {about}
      </span>
      <span className="small muted https-slot-hint">{hint}</span>
      {files.length ? (
        <ul className="https-chosen">
          {files.map((file, at) => (
            <li key={`${file.name}-${at}`}>
              <code>{file.name}</code>
              <button type="button" className="btn btn-small btn-ghost" onClick={() => onRemove(at)} aria-label={`Remove ${file.name}`}>
                ✕
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <label className="btn btn-small https-browse">
        {files.length ? (multiple ? "Add another" : "Choose another") : "Drop a file here, or browse"}
        <input ref={input} type="file" accept={ACCEPT} multiple={multiple} aria-label={title} onChange={(event) => void take(event.target.files)} />
      </label>
      {lines.map((line) => (
        <p key={line} className="https-slot-note small">
          {line}
        </p>
      ))}
    </div>
  );
}

const without = (files: Chosen[], at: number) => files.filter((_, index) => index !== at);

type SetupProps = { status: HttpsStatus; /** The certificate made from the signing request: its key is here already. */ signed: boolean; onClose: () => void; onGuide: () => void; onRequest: () => void; onSigned: () => void; onRestart: () => void; onRescue: () => void; onDone: (answer: Answer) => void };

function SetupDialog({ status, signed, onClose, onGuide, onRequest, onSigned, onRestart, onRescue, onDone }: SetupProps) {
  const [certificate, setCertificate] = useState<Chosen[]>([]);
  const [key, setKey] = useState<Chosen[]>([]);
  const [authorities, setAuthorities] = useState<Chosen[]>([]);
  const [password, setPassword] = useState("");
  const [askPassword, setAskPassword] = useState(false);
  const [check, setCheck] = useState<HttpsCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [anyway, setAnyway] = useState(false);
  const [error, setError] = useState("");
  const { busy, submit } = useBusy();
  const upload = {
    certificate: certificate[0]?.data ?? "",
    ...(key[0] ? { key: key[0].data } : {}),
    ...(password ? { password } : {}),
    authorities: authorities.map((file) => file.data),
    ...(signed ? { signed } : {}),
  };
  const chosen = JSON.stringify(upload);

  // Checked as soon as there is something to check, and again with every change.
  useEffect(() => {
    setError("");
    setAnyway(false);
    if (!upload.certificate) {
      setCheck(null);
      setChecking(false);
      return;
    }
    let current = true;
    setChecking(true);
    const timer = window.setTimeout(() => {
      post<{ check: HttpsCheck }>("/https/check", JSON.parse(chosen)).then(
        (answer) => {
          if (!current) return;
          setCheck(answer.check);
          setChecking(false);
          if (answer.check.problems.some((problem) => problem.field === "password")) setAskPassword(true);
        },
        (failure: unknown) => {
          if (!current) return;
          setCheck(null);
          setChecking(false);
          setError(errorText(failure));
        },
      );
    }, 350);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
    // The files and the password are all in `chosen`.
  }, [chosen, upload.certificate]);

  const problems = (field: HttpsField) => check?.problems.filter((problem) => problem.field === field).map((problem) => problem.text) ?? [];
  /** A box nobody filled yet is not wrong, it is next. */
  const stateOf = (field: HttpsField, files: Chosen[]) => (files.length === 0 || checking || !check ? "" : problems(field).length ? "bad" : check.ok ? "ok" : "");
  const ready = check?.ok === true && !checking && (check.refusals.length === 0 || anyway);
  const replacing = status.on;
  const save = submit(async () => {
    setError("");
    holdJump(true);
    try {
      onDone(await put<Answer>("/https", { ...upload, ...(check?.refusals.length ? { anyway } : {}) }));
    } catch (failure) {
      holdJump(false);
      setError(errorText(failure));
    }
  });
  const label = status.certificate ? "Replace certificate" : "Turn on HTTPS";
  return (
    <Modal title={signed ? "Upload the signed certificate" : label} onClose={onClose} wide>
      <form className="https-setup" onSubmit={save}>
        {signed ? (
          <p className="muted">
            Upload the certificate your CA made from the signing request, and the certificate of the CA. NerdPoll has the private key. It checks that the certificate belongs to it before it
            changes anything.
          </p>
        ) : (
          <div className="https-setup-lead">
            <div>
              <p className="muted">Upload NerdPoll's certificate, its private key, and the certificate of the CA that signed it. NerdPoll checks them before it changes anything.</p>
              <p className="https-setup-hint muted small">
                {status.request ? "Did your CA sign the request from NerdPoll?" : "No certificate yet? NerdPoll can make the request your CA signs, and keep the private key."}{" "}
                <button type="button" className="text-link" onClick={status.request ? onSigned : onRequest}>
                  {status.request ? "Upload the signed certificate" : "Create a signing request"}
                </button>
              </p>
            </div>
            <button type="button" className="btn btn-small" onClick={onGuide}>
              How to make a certificate
            </button>
          </div>
        )}
        <div className={`https-slots${signed ? " two" : ""}`}>
          <FileSlot
            title="Identity certificate"
            about={<Means word="Identity certificate" />}
            hint={signed ? "What your CA sent back: .crt, .cer, .pem, or .p7b" : ".crt, .cer, .pem, .p7b, or a .pfx or .p12 with the key inside"}
            icon={<CertificateIcon />}
            files={certificate}
            state={stateOf("certificate", certificate)}
            notes={problems("certificate")}
            onFiles={setCertificate}
            onRemove={() => setCertificate([])}
          />
          {signed ? null : (
            <FileSlot
              title="Private key"
              about={<Means word="Private key" />}
              hint=".key or .pem. Leave it empty when the key is in the .pfx file"
              icon={<KeyIcon />}
              files={key}
              state={stateOf("key", key)}
              notes={problems("key")}
              onFiles={setKey}
              onRemove={() => setKey([])}
            />
          )}
          <FileSlot
            title="CA certificate"
            about={<Means word="CA certificate" />}
            hint={signed ? "Who signed it. Leave it empty for a public CA, or when it is in the same file" : "Who signed it. With CAs in between, add them all"}
            icon={<AuthorityIcon />}
            files={authorities}
            multiple
            state={stateOf("authorities", authorities)}
            notes={problems("authorities")}
            onFiles={(files) => setAuthorities((before) => [...before, ...files].slice(0, 20))}
            onRemove={(at) => setAuthorities((before) => without(before, at))}
          />
        </div>
        {askPassword ? (
          <div className="https-password">
            <Field label="Password of the file" hint={problems("password")[0] ?? "The password it was exported with. NerdPoll uses it once and does not keep it."}>
              <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="off" aria-invalid={problems("password").length > 0 || undefined} />
            </Field>
          </div>
        ) : null}
        <div aria-live="polite" className="https-verdict">
          {checking ? <p className="small muted">Checking the files…</p> : null}
          {!checking && check?.certificate ? (
            <div className={`https-preview ${check.ok ? (check.refusals.length ? "warn" : "ok") : "bad"}`}>
              <div>
                <h3>{check.ok ? (check.refusals.length ? "It works, but browsers turn it down" : "The files fit together") : "Not ready yet"}</h3>
                <dl className="mcp-facts">
                  <div>
                    <dt>Good for</dt>
                    <dd>
                      <Names names={check.certificate.names} />
                    </dd>
                  </div>
                  <div>
                    <dt>Key</dt>
                    <dd>{check.certificate.key}</dd>
                  </div>
                  <div>
                    <dt>Valid until</dt>
                    <dd>{dayOf(check.certificate.notAfter)}</dd>
                  </div>
                </dl>
                {check.refusals.length ? (
                  <>
                    <ul className="https-reasons small">
                      {check.refusals.map((text) => (
                        <li key={text}>{text}</li>
                      ))}
                    </ul>
                    {check.ok ? (
                      <label className="check">
                        <input type="checkbox" checked={anyway} onChange={(event) => setAnyway(event.target.checked)} />
                        <span>Use it anyway. I may not be able to open NerdPoll in a browser.</span>
                      </label>
                    ) : null}
                  </>
                ) : null}
                {check.warnings.length ? (
                  <ul className="https-reasons https-warnings small" aria-label="Worth knowing">
                    {check.warnings.map((text) => (
                      <li key={text}>{text}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
              <Chain leaf={check.certificate} chain={check.certificate.chain} publicAuthority={check.certificate.publicAuthority} />
            </div>
          ) : null}
        </div>
        {replacing || status.offByEnvironment ? null : (
          <div className="https-what">
            <h3>What happens then</h3>
            <ul>
              <li>
                HTTPS starts at once. NerdPoll does not restart, and scans go on.{" "}
                <button type="button" className="text-link" onClick={onRestart}>
                  When and how to restart
                </button>
              </li>
              <li>Everyone is signed out, and signs in again over HTTPS.</li>
              <li>
                Plain HTTP stops working at once. Scripts, monitoring, and MCP clients need <code>https://</code> in their address, and must trust your CA.
              </li>
              {status.reached === "proxy" ? (
                <li>
                  You reach NerdPoll through a reverse proxy. It must connect to NerdPoll over <code>https://</code> too, or it gets an error.
                </li>
              ) : null}
              <li>
                If you get locked out, start NerdPoll with <code>NERDPOLL_HTTPS=off</code>. It is then back on plain HTTP.{" "}
                <button type="button" className="text-link" onClick={onRescue}>
                  How to do that
                </button>
              </li>
            </ul>
          </div>
        )}
        {replacing ? (
          <p className="https-restart small muted">
            <span>The new certificate counts at once, without a restart. Nobody is signed out.</span>
            <button type="button" className="text-link" onClick={onRestart}>
              When and how to restart
            </button>
          </p>
        ) : null}
        <Banner>{error}</Banner>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={!ready || busy}>
            {busy ? "Testing a connection…" : label}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** The names and addresses for a certificate, and what is wrong with them. */
function NamesField({ typed, onChange }: { typed: string; onChange: (typed: string) => void }) {
  const { names, bad } = readNames(typed);
  const here = window.location.hostname.replace(/^\[|\]$/g, "");
  return (
    <>
      <Field label="Names and addresses people open NerdPoll at" hint="What can stand in the browser's address, with commas between. NerdPoll filled in what it knows.">
        <textarea rows={3} value={typed} onChange={(event) => onChange(event.target.value)} spellCheck={false} autoComplete="off" aria-invalid={bad.length > 0 || names.length === 0 || undefined} />
      </Field>
      {bad.length > 0 || names.length === 0 ? (
        <p className="https-inline-problem" role="alert">
          {bad.length > 0 ? `Not a host name or an address: ${bad.join(", ")}` : "Enter at least one name or address."}
        </p>
      ) : !names.includes(here) ? (
        <p className="small muted" role="status">
          You opened NerdPoll at {here}, which is not in the list.
        </p>
      ) : null}
    </>
  );
}

function KeyField({ value, onChange }: { value: KeyChoice; onChange: (key: KeyChoice) => void }) {
  return (
    <Field label="Key" hint={value === "rsa-8192" ? "This key can take a minute to make." : undefined}>
      <select value={value} onChange={(event) => onChange(event.target.value as KeyChoice)}>
        {KEYS.map((item) => (
          <option key={item.id} value={item.id}>
            {item.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

const DETAILS: { id: keyof RequestSubject; label: string; max: number }[] = [
  { id: "organization", label: "Organization", max: 64 },
  { id: "unit", label: "Unit or department", max: 64 },
  { id: "city", label: "City", max: 128 },
  { id: "state", label: "State or province", max: 128 },
  { id: "country", label: "Country, two letters", max: 2 },
];

/** For a certificate from a CA (#278): NerdPoll makes the key and the request, and keeps the key. */
function RequestDialog({ status, onClose, onDone }: { status: HttpsStatus; onClose: () => void; onDone: (answer: Answer) => void }) {
  const [typed, setTyped] = useState(() => (status.certificate?.names.length ? status.certificate.names : status.suggestedNames).join(", "));
  const [key, setKey] = useState<KeyChoice>("rsa-4096");
  const [subject, setSubject] = useState<RequestSubject>({ organization: "", unit: "", city: "", state: "", country: "" });
  const [error, setError] = useState("");
  const { busy, submit } = useBusy();
  const { names, bad } = readNames(typed);
  const inner = innerNames(names);
  const save = submit(async () => {
    setError("");
    try {
      onDone(await post<Answer>("/https/request", { names, key, ...subject }));
    } catch (failure) {
      setError(errorText(failure));
    }
  });
  return (
    <Modal title="Create a signing request" onClose={onClose}>
      <form className="https-setup" onSubmit={save}>
        <p className="muted">For a certificate from a public CA or your company's CA. NerdPoll makes the private key and the request (CSR). You send the request to the CA. The key stays here.</p>
        <NamesField typed={typed} onChange={setTyped} />
        {inner.length > 0 ? (
          <Banner kind="warn">
            A public CA does not sign private addresses or internal names: {inner.join(", ")}. Your company's CA can.{" "}
            {inner.length < names.length ? (
              <button type="button" className="text-link" onClick={() => setTyped([...names.filter((name) => !inner.includes(name)), ...bad].join(", "))}>
                Leave them out
              </button>
            ) : null}
          </Banner>
        ) : null}
        <KeyField value={key} onChange={setKey} />
        <fieldset className="https-details">
          <legend>Organization details</legend>
          <p className="small muted">Optional. Some CAs want them in the request.</p>
          <div className="form-grid">
            {DETAILS.map((item) => (
              <Field key={item.id} label={item.label}>
                <input
                  value={subject[item.id]}
                  maxLength={item.max}
                  autoComplete="off"
                  onChange={(event) => setSubject((before) => ({ ...before, [item.id]: item.id === "country" ? event.target.value.toUpperCase() : event.target.value }))}
                />
              </Field>
            ))}
          </div>
        </fieldset>
        <Banner>{error}</Banner>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || bad.length > 0 || names.length === 0}>
            {busy ? "Making the key…" : "Create signing request"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** One button to HTTPS: NerdPoll makes the certificate and its key (#223). */
function GenerateDialog({ status, onClose, onRescue, onDone }: { status: HttpsStatus; onClose: () => void; onRescue: () => void; onDone: (answer: Answer) => void }) {
  const before = status.certificate?.generated ? status.certificate : null;
  const [typed, setTyped] = useState(() => (before?.names ?? status.suggestedNames).join(", "));
  const [key, setKey] = useState<KeyChoice>("rsa-4096");
  const [autoRenew, setAutoRenew] = useState(before?.autoRenew ?? false);
  const [error, setError] = useState("");
  const { busy, submit } = useBusy();
  const { names, bad } = readNames(typed);
  const turnsOn = !status.on && !status.offByEnvironment;
  const save = submit(async () => {
    setError("");
    holdJump(true);
    try {
      onDone(await post<Answer>("/https/generate", { names, key, autoRenew }));
    } catch (failure) {
      holdJump(false);
      setError(errorText(failure));
    }
  });
  return (
    <Modal title="Generate my own certificate" onClose={onClose}>
      <form className="https-setup https-generate" onSubmit={save}>
        <p className="muted">NerdPoll makes a certificate and its private key and signs it itself. You need no CA and no files.</p>
        <NamesField typed={typed} onChange={setTyped} />
        <KeyField value={key} onChange={setKey} />
        <label className="check https-auto-renew">
          <input type="checkbox" checked={autoRenew} onChange={(event) => setAutoRenew(event.target.checked)} />
          <span>
            <strong>Renew automatically</strong>
            <span className="small muted">The certificate is good for a little over two years. NerdPoll makes the next one 60 days before the end.</span>
          </span>
        </label>
        <div className="https-what">
          <h3>What to expect</h3>
          <ul>
            <li>Browsers warn the first time, because no CA vouches for the certificate. Choose Advanced and go on. The connection is encrypted.</li>
            <li>Scripts, monitoring, and MCP clients must be given the certificate, or told to accept it. You can download it here afterwards.</li>
            {turnsOn ? (
              <>
                <li>HTTPS starts at once. Everyone is signed out, and plain HTTP stops working.</li>
                {status.reached === "proxy" ? (
                  <li>
                    You reach NerdPoll through a reverse proxy. It must connect to NerdPoll over <code>https://</code> too, or it gets an error.
                  </li>
                ) : null}
                <li>
                  If you get locked out, start NerdPoll with <code>NERDPOLL_HTTPS=off</code>.{" "}
                  <button type="button" className="text-link" onClick={onRescue}>
                    How to do that
                  </button>
                </li>
              </>
            ) : null}
            {status.on ? <li>It takes the place of {status.certificate?.name} at once. Nobody is signed out.</li> : null}
          </ul>
        </div>
        <Banner>{error}</Banner>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || bad.length > 0 || names.length === 0}>
            {busy ? "Making the certificate…" : turnsOn ? "Generate and turn on HTTPS" : "Generate certificate"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function AuthorityDialog({ onClose, onDone }: { onClose: () => void; onDone: (answer: Answer & { added: CertificateBrief[] }) => void }) {
  const [files, setFiles] = useState<Chosen[]>([]);
  const [error, setError] = useState("");
  const { busy, submit } = useBusy();
  const save = submit(async () => {
    setError("");
    try {
      onDone(await post<Answer & { added: CertificateBrief[] }>("/https/authorities", { authorities: files.map((file) => file.data) }));
    } catch (failure) {
      setError(errorText(failure));
    }
  });
  return (
    <Modal title="Add CA certificate" onClose={onClose}>
      <form className="https-setup" onSubmit={save}>
        <p className="muted">
          For a NerdGram, NetBox, or other server whose certificate a private CA signed. When the server signed its certificate itself, add that certificate here. NerdPoll trusts it from
          then on.
        </p>
        <FileSlot
          title="CA certificate"
          hint="A CA's certificate, or a server's self-signed one: .crt, .cer, .pem, or .p7b. Never the key"
          icon={<AuthorityIcon />}
          files={files}
          multiple
          state={error ? "bad" : ""}
          notes={error ? [error] : []}
          onFiles={(chosen) => {
            setError("");
            setFiles((before) => [...before, ...chosen].slice(0, 20));
          }}
          onRemove={(at) => {
            setError("");
            setFiles((before) => without(before, at));
          }}
        />
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={files.length === 0 || busy}>
            Trust it
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** The page's own address stopped working with the change. This says where to go, before anything else does. */
function MovedDialog({ to, certificate, onGuide, onRescue }: { to: "https" | "http"; certificate: HttpsStatus["certificate"]; onGuide: () => void; onRescue: () => void }) {
  const address = addressOver(to, { host: window.location.host, pathname: "/", search: "", hash: "" });
  const go = () => window.location.assign(address);
  const on = to === "https";
  return (
    <Modal title={on ? "HTTPS is on" : "HTTPS is off"} onClose={go} alert>
      <div className={`https-moved ${on ? "on" : "off"}`}>
        <span className="https-moved-icon">
          <LockIcon open={!on} />
        </span>
        <p>
          NerdPoll is now at <code>{address}</code>. Everyone was signed out. Sign in again there.
        </p>
        {on && certificate && !certificate.publicAuthority ? (
          <p className="muted small">
            {certificate.selfSigned
              ? "The browser warns first, because NerdPoll signed its certificate itself. Choose Advanced and go on to the page. The connection is encrypted all the same."
              : `A computer that does not trust ${certificate.chain.at(-1)?.name ?? "this certificate"} yet shows a warning first. The connection is encrypted all the same.`}
          </p>
        ) : null}
        <p className="muted small">
          {on
            ? "Change the address in scripts, monitoring, and MCP clients, and the redirect URI at your single sign-on provider. If API tokens crossed the network over plain HTTP before, make new ones."
            : "Scripts, monitoring, MCP clients, and the single sign-on redirect URI need http:// in their address again."}
        </p>
        {on ? (
          <p className="muted small">
            NerdPoll did not have to restart. If no browser opens it over HTTPS, you can go back.{" "}
            <button type="button" className="text-link" onClick={onRescue}>
              How to get back in
            </button>
          </p>
        ) : null}
      </div>
      <div className="form-actions">
        {on && certificate && !certificate.publicAuthority ? (
          <button type="button" className="btn" onClick={onGuide}>
            {certificate.selfSigned ? "About the warning" : "How to trust the CA"}
          </button>
        ) : null}
        <button type="button" className="btn btn-primary" onClick={go}>
          Open NerdPoll over {on ? "HTTPS" : "HTTP"}
        </button>
      </div>
    </Modal>
  );
}
