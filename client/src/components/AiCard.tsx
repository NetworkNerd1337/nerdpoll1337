import { useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { isReady, leavesNetwork, LOCAL_ADDRESSES, needsHttpSwitch } from "../lib/ai";
import { del, errorText, get, post, put } from "../lib/api";
import type { AiKind, AiModel, AiProvider, AiSettings, AiSetup, AiTestResult } from "../lib/types";
import { useLoad } from "../lib/useLoad";
import { FoldCard, OnOff } from "./FoldCard";
import { VerdictLine } from "./AiBits";
import { Banner, ConfirmButton, CopyButton, Empty, Field, Modal, useBusy, When } from "./ui";

export const AI_DOCS = "https://github.com/NetworkNerd1337/nerdpoll1337/blob/main/docs/ai.md";

const TILE_DETAIL: Record<AiKind, string> = {
  ollama: "Runs models on your own computer. The simplest way to start.",
  compatible: "LM Studio, llama.cpp, vLLM, or another server with the OpenAI API.",
  anthropic: "Claude, with your own API key.",
  openai: "GPT, with your own API key.",
  xai: "Grok, with your own API key.",
};

/** "After each crypto scan and discovery scan, and when you ask" */
function whenItAsks({ afterScans, afterDiscovery }: AiSettings): string {
  const scans = [afterDiscovery ? "discovery scan" : "", afterScans ? "crypto scan" : ""].filter(Boolean);
  return scans.length > 0 ? `After each ${scans.join(" and ")}, and when you ask` : "Only when you ask";
}

/** AI identification (#199): off by default. Turning it on starts with choosing who answers. */
export function AiCard() {
  const { data, error, reload, setData } = useLoad(() => get<AiSetup>("/ai/settings"), []);
  const [editing, setEditing] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const { busy, run } = useBusy();
  const [testing, setTesting] = useState(false);

  const settings = data?.settings;
  const provider = data?.providers.find((item) => item.kind === settings?.provider);
  const enabled = settings?.enabled ?? false;

  const act = (work: () => Promise<string>) =>
    run(async () => {
      setMessage(null);
      try {
        setMessage({ kind: "ok", text: await work() });
      } catch (failure) {
        setMessage({ kind: "error", text: errorText(failure) });
      }
    });
  const save = (patch: Partial<AiSettings>, done: string) =>
    act(async () => {
      setData(await put<AiSetup>("/ai/settings", patch));
      return done;
    });
  const test = () =>
    run(async () => {
      setMessage(null);
      setTesting(true);
      try {
        const result = await post<AiTestResult>("/ai/test", { provider: provider!.kind });
        setMessage({ kind: result.ok ? "ok" : "error", text: result.message });
        await reload();
      } catch (failure) {
        setMessage({ kind: "error", text: errorText(failure) });
      } finally {
        setTesting(false);
      }
    });

  return (
    <FoldCard
      id="ai"
      fold="settings.ai"
      title="AI identification"
      summary="Let an AI model suggest what the hosts are that NerdPoll does not poll."
      status={data ? <OnOff on={enabled} /> : null}
      className="ai-card"
      about={
        <>
          Crypto scans find hosts that NerdPoll does not poll. An AI model can suggest what each one is, from the certificates, banners, and names already stored. You decide which suggestions to keep.{" "}
          <a href={AI_DOCS} target="_blank" rel="noreferrer">
          Setup guide
          </a>
        </>
      }
      actions={
        data ? (
          enabled ? (
            <ConfirmButton
              className="btn"
              label="Turn off"
              question="Turn off AI identification? A run under way stops, and nothing more is sent. NerdPoll works as it did before. Your settings and decisions are kept for when you turn it on again."
              onConfirm={() => save({ enabled: false }, "AI identification is off. Nothing is sent.")}
              disabled={busy}
            />
          ) : isReady(provider) ? (
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save({ enabled: true }, "AI identification is on. Find the hosts under Devices, Unknown hosts.")}>
              Turn on
            </button>
          ) : (
            <button type="button" className="btn btn-primary" onClick={() => setEditing(true)}>
              Set up
            </button>
          )
        ) : null
      }
    >
      <Banner>{error}</Banner>
      {message ? <Banner kind={message.kind}>{message.text}</Banner> : null}
      {!data || !settings ? (
        error ? null : <Empty>Loading…</Empty>
      ) : (
        <>
          <ul className="ai-points">
            <li>
              <strong>Off by default</strong>
              <span>While it is off, nothing is sent to any model.</span>
            </li>
            <li>
              <strong>Suggestions only</strong>
              <span>A model has no tools, changes nothing, and never decides what cryptography a host uses.</span>
            </li>
            <li>
              <strong>No addresses, no credentials</strong>
              <span>
                IP addresses are masked, and MAC addresses keep only their maker's part. Passwords, private keys, and SNMP communities are never part of a question.
              </span>
            </li>
          </ul>
          {provider ? (
            <dl className="mcp-facts">
              <div>
                <dt>State</dt>
                <dd>
                  <span className={`pill ${enabled ? "pill-ok" : ""}`}>
                    <span className="dot" aria-hidden="true" />
                    {enabled ? "On" : "Off"}
                  </span>
                  {enabled ? (
                    <Link className="ai-goto small" to="/devices?tab=hosts">
                      Unknown hosts
                    </Link>
                  ) : null}
                </dd>
              </div>
              <div>
                <dt>Provider and model</dt>
                <dd>
                  {provider.label}
                  {provider.model ? (
                    <>
                      {" · "}
                      <span className="mono">{provider.model}</span>
                    </>
                  ) : null}
                  <div className="chips tight">
                    <WherePill leaves={provider.leaves || (provider.local && provider.confirmed !== null)} />
                    {provider.local && provider.url ? <span className="pill mono">{provider.url}</span> : null}
                    {provider.hasKey ? <span className="pill">API key stored</span> : null}
                  </div>
                </dd>
              </div>
              <div>
                <dt>When it asks</dt>
                <dd className="small">
                  {whenItAsks(settings)}. At most {settings.maxHosts} {settings.maxHosts === 1 ? "host" : "hosts"} at a time.
                  {settings.includeNames ? "" : " Host and domain names are left out."}
                  {settings.includeLabels ? " VLAN names and port descriptions are sent." : ""}
                </dd>
              </div>
              <div>
                <dt>Last test</dt>
                <dd className="small">
                  {provider.lastTest ? (
                    <>
                      <span className={`pill ${provider.lastTest.ok ? "pill-ok" : "pill-bad"}`}>{provider.lastTest.ok ? "Passed" : "Failed"}</span> <When at={provider.lastTest.at} />
                      <div className="muted ai-last-test">{provider.lastTest.message}</div>
                    </>
                  ) : (
                    <span className="muted">Not tested with these settings</span>
                  )}
                </dd>
              </div>
            </dl>
          ) : null}
          {provider ? (
            <div className="ai-actions">
              <button type="button" className="btn btn-small" onClick={() => setEditing(true)}>
                Change setup
              </button>
              {isReady(provider) || provider.hasKey || provider.url ? (
                <button type="button" className="btn btn-small" disabled={busy || !provider.model} onClick={() => void test()}>
                  {testing ? "Asking the model…" : "Test"}
                </button>
              ) : null}
              <ConfirmButton
                label="Forget all suggestions"
                question="Forget everything the models suggested, and every decision made on it? The hosts themselves stay in the inventory, and the migration plan lists them as not known again."
                disabled={busy}
                onConfirm={() =>
                  act(async () => {
                    const { forgotten } = await del<{ forgotten: number }>("/ai/identities");
                    return forgotten === 0 ? "There was nothing to forget." : `Forgot what ${forgotten} ${forgotten === 1 ? "host" : "hosts"} had been taken for.`;
                  })
                }
              />
            </div>
          ) : null}
        </>
      )}
      {editing && data ? (
        <SetupDialog
          setup={data}
          onClose={() => setEditing(false)}
          onSaved={(next, words) => {
            setData(next);
            setEditing(false);
            setMessage({ kind: "ok", text: words });
          }}
        />
      ) : null}
    </FoldCard>
  );
}

export function WherePill({ leaves }: { leaves: boolean }) {
  return leaves ? <span className="pill pill-warn">Leaves your network</span> : <span className="pill pill-ok">Stays on your network</span>;
}

/** A command to run, with a button that copies it. */
function Command({ text }: { text: string }) {
  return (
    <span className="ai-command">
      <code>{text}</code>
      <CopyButton small text={text} name={`Copy ${text}`} />
    </span>
  );
}

function Step({ number, title, children }: { number: number; title: string; children: ReactNode }) {
  return (
    <section className="ai-step" aria-labelledby={`ai-step-${number}`}>
      <h3 id={`ai-step-${number}`}>
        <span className="ai-step-number" aria-hidden="true">
          {number}
        </span>
        {title}
      </h3>
      {children}
    </section>
  );
}

/** What to do before the form can be filled in, for each provider. */
function Preparation({ provider }: { provider: AiProvider }) {
  if (provider.kind === "ollama") {
    return (
      <ol className="ai-prepare small">
        <li>
          Install Ollama from{" "}
          <a href="https://ollama.com/download" target="_blank" rel="noreferrer">
            ollama.com/download
          </a>{" "}
          and start it. On a Mac, run it on the Mac itself, not in Docker, so it can use the graphics cores.
        </li>
        <li>
          Download a model. For 64 GB of memory:
          <Command text="ollama pull qwen4:35b-a3b" />
          For 32 to 48 GB:
          <Command text="ollama pull qwen3.8:27b" />
        </li>
        <li>
          On another computer, Ollama must accept connections from the network. The{" "}
          <a href={`${AI_DOCS}#ollama-on-another-computer`} target="_blank" rel="noreferrer">
            setup guide
          </a>{" "}
          has the steps.
        </li>
      </ol>
    );
  }
  if (provider.kind === "compatible") {
    return (
      <ol className="ai-prepare small">
        <li>Start the server and load a model. In LM Studio, open Developer and start the server.</li>
        <li>Enter the address it shows, without the path. NerdPoll adds /v1 itself.</li>
      </ol>
    );
  }
  return (
    <ol className="ai-prepare small">
      <li>
        Make an API key at{" "}
        <a href={provider.keyUrl} target="_blank" rel="noreferrer">
          {provider.keyUrl.replace("https://", "")}
        </a>
        . The account needs credit: {provider.label} bills you for each question.
      </li>
      <li>Paste it here. NerdPoll encrypts it and never shows it again.</li>
    </ol>
  );
}

function SetupDialog({ setup, onClose, onSaved }: { setup: AiSetup; onClose: () => void; onSaved: (next: AiSetup, words: string) => void }) {
  const { settings, providers } = setup;
  const [kind, setKind] = useState<AiKind | null>(settings.provider);
  const stored = providers.find((item) => item.kind === kind);
  const [url, setUrl] = useState(stored?.url ?? "");
  const [allowHttp, setAllowHttp] = useState(stored?.allowHttp ?? false);
  const [key, setKey] = useState("");
  const [forgetKey, setForgetKey] = useState(false);
  const [model, setModel] = useState(stored?.model ?? "");
  const [models, setModels] = useState<AiModel[] | null>(null);
  const [test, setTest] = useState<AiTestResult | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [includeNames, setIncludeNames] = useState(settings.includeNames);
  const [includeLabels, setIncludeLabels] = useState(settings.includeLabels);
  const [afterScans, setAfterScans] = useState(settings.afterScans);
  const [afterDiscovery, setAfterDiscovery] = useState(settings.afterDiscovery);
  const [drawAccepted, setDrawAccepted] = useState(settings.drawAccepted);
  const [maxHosts, setMaxHosts] = useState(String(settings.maxHosts));
  const [timeoutSeconds, setTimeoutSeconds] = useState(String(settings.timeoutSeconds));
  const [error, setError] = useState("");
  const [doing, setDoing] = useState<"models" | "test" | "save" | "on" | null>(null);

  const choose = (next: AiProvider) => {
    setKind(next.kind);
    setUrl(next.url || (LOCAL_ADDRESSES[next.kind]?.[0]?.url ?? ""));
    setAllowHttp(next.allowHttp);
    setModel(next.model || (next.local ? "" : (next.suggested[0]?.id ?? "")));
    setKey("");
    setForgetKey(false);
    setModels(null);
    setTest(null);
    setConfirm(false);
    setError("");
  };
  /** Another address or key may have other models, and no test of it was made. */
  const connect = (change: () => void) => {
    change();
    setModels(null);
    setTest(null);
    setError("");
  };

  const remote = models?.some((item) => item.id === model && item.remote) ?? false;
  const leaves = stored ? leavesNetwork(stored, url) || remote : false;
  const sameHost = stored && (!stored.local || url.trim() === stored.url);
  const keyKept = Boolean(stored?.hasKey && sameHost && !forgetKey);
  const confirmed = Boolean(stored?.confirmed && sameHost);
  const connection = () => ({ provider: kind, ...(stored?.local ? { url: url.trim(), allowHttp } : {}), ...(key.trim() ? { key: key.trim() } : {}) });
  const reachable = stored ? (stored.local ? url.trim() !== "" : key.trim() !== "" || keyKept) : false;

  const work = async (what: "models" | "test" | "save" | "on", action: () => Promise<void>) => {
    if (doing) return;
    setDoing(what);
    setError("");
    try {
      await action();
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setDoing(null);
    }
  };
  const load = () =>
    work("models", async () => {
      const { items } = await post<{ items: AiModel[] }>("/ai/models", connection());
      setModels(items);
      if (items.length === 0) setError("It answered, but has no model yet. Download one first, then load the list again.");
      else if (!items.some((item) => item.id === model)) setModel(stored!.suggested.find((item) => items.some((have) => have.id === item.id))?.id ?? (model || (items.length === 1 ? items[0]!.id : "")));
    });
  const tryIt = () =>
    work("test", async () => {
      setTest(null);
      setTest(await post<AiTestResult>("/ai/test", { ...connection(), model }));
    });
  const save = (enabled: boolean) =>
    work(enabled && !settings.enabled ? "on" : "save", async () => {
      const next = await put<AiSetup>("/ai/settings", {
        ...connection(),
        model,
        ...(forgetKey && !key.trim() ? { forgetKey: true } : {}),
        ...(confirm && leaves ? { confirm: true } : {}),
        enabled,
        includeNames,
        includeLabels,
        afterScans,
        afterDiscovery,
        drawAccepted,
        maxHosts: Number(maxHosts),
        timeoutSeconds: Number(timeoutSeconds),
      });
      onSaved(next, enabled && !settings.enabled ? "AI identification is on. Find the hosts under Devices, Unknown hosts." : "Saved the setup.");
    });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void save(true);
  };
  const unlisted = models !== null && model !== "" && !models.some((item) => item.id === model);

  return (
    <Modal title="Set up AI identification" onClose={onClose} wide>
      <form onSubmit={submit} className="ai-setup">
        <Step number={1} title="Choose who answers">
          <div className="ai-tiles" role="radiogroup" aria-label="Provider">
            {providers.map((item) => (
              <label key={item.kind} className={`ai-tile${kind === item.kind ? " active" : ""}`}>
                <input type="radio" name="ai-provider" checked={kind === item.kind} onChange={() => choose(item)} />
                <span className="ai-tile-name">{item.label}</span>
                <span className="ai-tile-detail">{TILE_DETAIL[item.kind]}</span>
                <WherePill leaves={!item.local} />
              </label>
            ))}
          </div>
        </Step>
        {stored ? (
          <>
            <Step number={2} title={`Connect to ${stored.kind === "compatible" ? "the server" : stored.label}`}>
              <Preparation provider={stored} />
              <div className="form-grid">
                {stored.local ? (
                  <div className="wide">
                    <Field label="Address" hint="Where NerdPoll reaches it. In Docker, localhost is the container itself, so use host.docker.internal for the computer it runs on.">
                      <input type="url" value={url} required maxLength={2000} autoComplete="off" onChange={(event) => connect(() => setUrl(event.target.value))} />
                    </Field>
                    <div className="chips ai-quick" role="group" aria-label="Usual addresses">
                      {(LOCAL_ADDRESSES[stored.kind] ?? []).map((item) => (
                        <button key={item.url} type="button" className="btn btn-small" aria-pressed={url === item.url} title={item.url} onClick={() => connect(() => setUrl(item.url))}>
                          {item.label}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
                {stored.local && needsHttpSwitch(url) ? (
                  <label className="check wide">
                    <input type="checkbox" checked={allowHttp} onChange={(event) => connect(() => setAllowHttp(event.target.checked))} />
                    <span>
                      Allow plain HTTP to this server
                      <small className="muted ai-check-hint">The questions and answers cross the network unencrypted. Use it only on a network you control.</small>
                    </span>
                  </label>
                ) : null}
                <div className="wide">
                  <Field
                    label={stored.local ? "API key (only if the server asks for one)" : "API key"}
                    hint={keyKept ? "A key is stored. Leave empty to keep it." : stored.hasKey && !sameHost ? "The stored key belongs to the old address. Saving a new address forgets it." : undefined}
                  >
                    <input type="password" value={key} maxLength={1000} autoComplete="off" required={!stored.local && !keyKept} onChange={(event) => connect(() => setKey(event.target.value))} />
                  </Field>
                  {stored.hasKey && sameHost && !key && (stored.local || !settings.enabled) ? (
                    <label className="check ai-forget">
                      <input type="checkbox" checked={forgetKey} onChange={(event) => setForgetKey(event.target.checked)} />
                      <span>Forget the stored key</span>
                    </label>
                  ) : null}
                </div>
              </div>
            </Step>
            <Step number={3} title="Choose a model and test it">
              <div className="ai-model">
                {models && models.length > 0 ? (
                  <Field label="Model">
                    <select value={model} required onChange={(event) => (setModel(event.target.value), setTest(null))}>
                      <option value="">Choose a model</option>
                      {unlisted ? <option value={model}>{model} (not in the list)</option> : null}
                      {models.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.id}
                          {item.detail ? ` · ${item.detail}` : ""}
                          {item.remote ? " · runs in Ollama's cloud" : ""}
                        </option>
                      ))}
                    </select>
                  </Field>
                ) : (
                  <Field label="Model">
                    <input value={model} required maxLength={200} autoComplete="off" placeholder={stored.suggested[0]?.id ?? "The model's name"} onChange={(event) => (setModel(event.target.value), setTest(null))} />
                  </Field>
                )}
                <button type="button" className="btn" disabled={!reachable || doing !== null} onClick={() => void load()}>
                  {doing === "models" ? "Loading…" : "Load models"}
                </button>
                <button type="button" className="btn" disabled={!reachable || !model || doing !== null} onClick={() => void tryIt()}>
                  {doing === "test" ? "Asking…" : "Test"}
                </button>
              </div>
              {stored.suggested.length > 0 ? (
                <div className="chips ai-quick" role="group" aria-label="Suggested models">
                  {stored.suggested.map((item) => (
                    <button key={item.id} type="button" className="btn btn-small" aria-pressed={model === item.id} onClick={() => (setModel(item.id), setTest(null))}>
                      <span className="mono">{item.id}</span>
                      <span className="muted">{item.note}</span>
                    </button>
                  ))}
                </div>
              ) : null}
              {unlisted && stored.kind === "ollama" ? (
                <Banner kind="warn">
                  Ollama does not have {model} yet. Download it, then load the list again:
                  <Command text={`ollama pull ${model}`} />
                </Banner>
              ) : null}
              <p className="muted small ai-note">The test asks about a made-up host. Nothing of your network is sent.{stored.local ? " The first answer can take a minute while the model loads." : ""}</p>
              {test ? (
                <Banner kind={test.ok ? "ok" : "error"}>
                  {test.message}
                  {test.verdict ? <VerdictLine verdict={test.verdict} /> : null}
                </Banner>
              ) : null}
            </Step>
            <Step number={4} title="Decide what is sent, when, and where names show">
              <div className="form-grid">
                <label className="check wide">
                  <input type="checkbox" checked={includeNames} onChange={(event) => setIncludeNames(event.target.checked)} />
                  <span>
                    Send host and domain names
                    <small className="muted ai-check-hint">Names in certificates and banners often say what a host is. Without them, more hosts stay unknown.</small>
                  </span>
                </label>
                <label className="check wide">
                  <input type="checkbox" checked={includeLabels} onChange={(event) => setIncludeLabels(event.target.checked)} />
                  <span>
                    Send VLAN names and port descriptions
                    <small className="muted ai-check-hint">What your network calls the port a host is on, such as Printers or Lobby camera. Often the only clue to a host that runs no server.</small>
                  </span>
                </label>
                <label className="check wide">
                  <input type="checkbox" checked={afterDiscovery} onChange={(event) => setAfterDiscovery(event.target.checked)} />
                  <span>
                    Ask after each discovery scan
                    <small className="muted ai-check-hint">About neighbors and hosts on switch ports no model has looked at yet.</small>
                  </span>
                </label>
                <label className="check wide">
                  <input type="checkbox" checked={afterScans} onChange={(event) => setAfterScans(event.target.checked)} />
                  <span>
                    Ask after each crypto scan
                    <small className="muted ai-check-hint">About hosts no model has looked at yet. With both off, NerdPoll asks only when an administrator does.</small>
                  </span>
                </label>
                <label className="check wide">
                  <input type="checkbox" checked={drawAccepted} onChange={(event) => setDrawAccepted(event.target.checked)} />
                  <span>
                    Draw accepted hosts
                    <small className="muted ai-check-hint">On the Map, in NerdGram&apos;s diagrams, and in the topology for other apps, marked as identified by AI.</small>
                  </span>
                </label>
                <Field label="Most hosts at a time" hint="Each host is one question.">
                  <input type="number" min={1} max={1000} required value={maxHosts} onChange={(event) => setMaxHosts(event.target.value)} />
                </Field>
                <Field label="Seconds to wait for an answer" hint="A large model on a small computer needs longer.">
                  <input type="number" min={10} max={290} required value={timeoutSeconds} onChange={(event) => setTimeoutSeconds(event.target.value)} />
                </Field>
              </div>
              {leaves ? (
                <div className="ai-leaves">
                  <strong>These clues leave your network</strong>
                  <p className="small">
                    {remote ? `${model} runs in Ollama's cloud. ` : ""}
                    For each unknown host, NerdPoll sends its open ports, certificate and SSH details, banners, and neighbor facts{includeLabels ? ", and the VLAN name and port description of its switch port," : ""} to {stored.local ? (remote ? "Ollama's cloud" : url) : stored.label}. IP addresses are masked, and MAC addresses keep only their maker's part.
                    {includeNames ? " Host and domain names are sent." : " Host and domain names are left out."} You can see the exact text for each host before you ask.
                  </p>
                  {confirmed ? (
                    <p className="small muted">
                      {stored.confirmed!.by} confirmed this <When at={stored.confirmed!.at} />.
                    </p>
                  ) : (
                    <label className="check">
                      <input type="checkbox" checked={confirm} onChange={(event) => setConfirm(event.target.checked)} />
                      <span>I may send this information there</span>
                    </label>
                  )}
                </div>
              ) : null}
            </Step>
          </>
        ) : (
          <p className="muted small">Your choice decides the next steps. You can change it at any time.</p>
        )}
        <Banner>{error}</Banner>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          {stored && !settings.enabled ? (
            <button type="button" className="btn" disabled={doing !== null} onClick={() => void save(false)}>
              {doing === "save" ? "Saving…" : "Save, keep off"}
            </button>
          ) : null}
          <button type="submit" className="btn btn-primary" disabled={!stored || doing !== null || (leaves && !confirmed && !confirm)}>
            {settings.enabled ? (doing === "save" ? "Saving…" : "Save setup") : doing === "on" ? "Turning on…" : "Save and turn on"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
