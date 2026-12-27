import { useEffect, useRef, useState, type ReactNode } from "react";
import { agentSettings, agentState, allCommands, EMPTY_AGENT, masterByName, megabytes, type AgentForm } from "../lib/agents";
import { ApiError, del, errorText, get, post } from "../lib/api";
import type { AgentCheck, AgentFile, AgentInstall, AgentStep, Credential } from "../lib/types";
import { useLoad } from "../lib/useLoad";
import { Banner, ConfirmButton, Empty, Field, Modal, useBusy, When } from "./ui";

type Agents = { file: AgentFile | null; problem: string; installs: AgentInstall[] };
type Open = { kind: "install" } | { kind: "work"; id: number } | { kind: "update" | "remove"; agent: AgentInstall };

/** Polling agents on network devices (#204): their file, the ones on switches, and installing them. */
export function AgentsCard({ isAdmin, mfa, master }: { isAdmin: boolean; mfa: boolean; master: string }) {
  const { data, error, reload } = useLoad(() => get<Agents>("/agents"), [], 3000);
  const [open, setOpen] = useState<Open | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const close = () => {
    setOpen(null);
    void reload();
  };
  const work = (id: number) => {
    setMessage(null);
    setOpen({ kind: "work", id });
    void reload();
  };
  const forget = async (agent: AgentInstall) => {
    try {
      await del(`/agents/${agent.id}`);
      setMessage({ kind: "ok", text: `Dropped ${agent.name} from this list.` });
    } catch (failure) {
      setMessage({ kind: "error", text: errorText(failure) });
    }
    void reload();
  };
  const file = data?.file;
  return (
    <section className="card" aria-labelledby="agents-title">
      <div className="card-head">
        <div>
          <h2 id="agents-title">Polling agents</h2>
          <p className="muted small cluster-sub">A slave small enough to run inside a switch. It polls what is near that switch, holds no inventory, and has no web page or open port.</p>
        </div>
        {isAdmin ? (
          <button type="button" className="btn btn-primary" onClick={() => setOpen({ kind: "install" })} disabled={!mfa || !file}>
            Install an agent
          </button>
        ) : null}
      </div>
      <Banner>{error}</Banner>
      {message ? <Banner kind={message.kind}>{message.text}</Banner> : null}
      {isAdmin && !mfa ? <Banner kind="info">Turn on two-factor sign-in on your Profile to install an agent.</Banner> : null}
      {data?.problem ? <p className="muted small">{data.problem}</p> : null}
      {file ? (
        <div className="agent-file">
          <div>
            <strong className="mono">{file.name}</strong>
            <span className="muted small">
              {megabytes(file.size)} · x86-64 · for Cisco Catalyst 9000 and Docker
            </span>
            <span className="muted small">
              SHA-256 <span className="mono agent-sha">{file.sha256}</span>
            </span>
          </div>
          {isAdmin ? (
            <a className="btn" href="/api/agents/package" download={file.name}>
              Download
            </a>
          ) : null}
        </div>
      ) : null}
      {data && data.installs.length === 0 ? (
        <Empty>NerdPoll has installed no agent yet. One that was installed by hand shows among the slaves above.</Empty>
      ) : (
        <ul className="agent-list" aria-label="Installed agents">
          {data?.installs.map((agent) => {
            const state = agentState(agent);
            const busy = agent.status === "working";
            return (
              <li key={agent.id}>
                <div className="agent-who">
                  <strong>{agent.name}</strong>
                  <span className="muted small">
                    on <span className="mono">{agent.address}</span>
                    {agent.device ? `, ${agent.device}` : ""}
                  </span>
                  <span className="muted small">
                    Its own address <span className="mono">{`${agent.settings.address}/${agent.settings.prefix}`}</span>
                    {agent.settings.vlan ? `, VLAN ${agent.settings.vlan}` : ", management port"}
                    {agent.version ? ` · version ${agent.version}` : ""}
                  </span>
                  {agent.error ? <span className="small agent-error">{agent.error}</span> : null}
                </div>
                <span className={`pill ${state.pill}`}>{state.label}</span>
                {isAdmin ? (
                  <div className="agent-actions">
                    <button type="button" className="btn btn-small btn-ghost" onClick={() => setOpen({ kind: "work", id: agent.id })} aria-label={`Log of ${agent.name}`}>
                      Log
                    </button>
                    <button type="button" className="btn btn-small" onClick={() => setOpen({ kind: "update", agent })} disabled={busy || !mfa || !file || !agent.node} aria-label={`Update ${agent.name}`}>
                      Update
                    </button>
                    <button type="button" className="btn btn-small btn-danger" onClick={() => setOpen({ kind: "remove", agent })} disabled={busy || !mfa} aria-label={`Remove ${agent.name} from its switch`}>
                      Remove
                    </button>
                    <ConfirmButton
                      label="Forget"
                      className="btn btn-small btn-ghost"
                      disabled={busy}
                      question={`Drop ${agent.name} from this list? For a switch that is gone. NerdPoll does not connect to it: an agent that still runs there goes on, and its node stays in the cluster until you remove it above.`}
                      onConfirm={() => forget(agent)}
                    />
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {open?.kind === "install" && file ? <InstallDialog file={file} master={master} onClose={close} onStarted={work} /> : null}
      {open?.kind === "work" ? <WorkDialog id={open.id} onClose={close} /> : null}
      {open?.kind === "update" || open?.kind === "remove" ? <ChangeDialog action={open.kind} agent={open.agent} onClose={close} onStarted={work} /> : null}
    </section>
  );
}

const WAYS = [
  { value: "ssh", title: "Let NerdPoll install it over SSH", detail: "On a Cisco Catalyst 9000. NerdPoll checks the switch first, then shows every command before it sends one." },
  { value: "iosxe", title: "Type the commands on the switch yourself", detail: "On a Cisco Catalyst 9000. Download the file, copy it to the switch's SSD, and paste the commands." },
  { value: "docker", title: "Run it on a Docker host", detail: "For another vendor's device that runs Docker containers, or any x86-64 machine." },
] as const;
type Way = (typeof WAYS)[number]["value"];

function InstallDialog({ file, master, onClose, onStarted }: { file: AgentFile; master: string; onClose: () => void; onStarted: (id: number) => void }) {
  const [way, setWay] = useState<Way>("ssh");
  const [form, setForm] = useState<AgentForm>(EMPTY_AGENT);
  const [address, setAddress] = useState("");
  const [credentialId, setCredentialId] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [checked, setChecked] = useState<AgentCheck | null>(null);
  const [made, setMade] = useState<{ steps: AgentStep[]; warning: string } | null>(null);
  const { busy, submit } = useBusy();
  const set = (change: Partial<AgentForm>) => setForm((now) => ({ ...now, ...change }));
  const settings = agentSettings(form);
  const target = { address: address.trim(), credentialId: Number(credentialId), settings };

  const next = submit(async () => {
    setError("");
    try {
      if (way === "ssh") setChecked(await post<AgentCheck>("/agents/check", target));
      else setMade(await post<{ steps: AgentStep[]; warning: string }>("/agents/commands", way === "docker" ? { platform: way, name: settings.name, code } : { platform: way, settings, code }));
    } catch (failure) {
      setError(errorText(failure));
      setCode("");
    }
  });
  const install = submit(async () => {
    setError("");
    try {
      onStarted((await post<AgentInstall>("/agents", { ...target, plan: checked!.plan, code })).id);
    } catch (failure) {
      setError(errorText(failure));
      setCode("");
    }
  });

  if (made) return <CommandsDialog file={file} way={way} steps={made.steps} warning={made.warning} onClose={onClose} />;
  if (checked) {
    return (
      <Modal title={`Install ${form.name} on ${checked.facts.hostname || address}`} onClose={onClose} wide>
        <Banner>{error}</Banner>
        <form onSubmit={install} className="stack">
          <CheckResult checked={checked} />
          {checked.ready ? <CodeField value={code} onChange={setCode} /> : null}
          <div className="form-actions">
            <button type="button" className="btn" onClick={() => setChecked(null)} disabled={busy}>
              Back
            </button>
            {checked.ready ? (
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy ? "Starting…" : "Install the agent"}
              </button>
            ) : null}
          </div>
        </form>
      </Modal>
    );
  }
  return (
    <Modal title="Install an agent" onClose={onClose} wide>
      <Banner>{error}</Banner>
      <form onSubmit={next} className="stack">
        <fieldset className="scope-choice">
          <legend>How</legend>
          {WAYS.map((option) => (
            <label key={option.value} className={`scope-option${way === option.value ? " selected" : ""}`}>
              <input type="radio" name="agent-way" value={option.value} checked={way === option.value} onChange={() => setWay(option.value)} />
              <span>
                <strong>{option.title}</strong>
                <span className="muted small">{option.detail}</span>
              </span>
            </label>
          ))}
        </fieldset>
        {way === "ssh" ? (
          <div className="form-grid">
            <Field label="The switch's address" hint="An IP address or a name. Add the port if SSH is not on 22.">
              <input value={address} onChange={(event) => setAddress(event.target.value)} required maxLength={253} placeholder="192.0.2.1" spellCheck={false} />
            </Field>
            <CredentialField value={credentialId} onChange={setCredentialId} />
          </div>
        ) : null}
        <div className="form-grid">
          <Field label="The agent's name" hint="It shows on the Cluster page. Letters, digits, dots, and dashes.">
            <input value={form.name} onChange={(event) => set({ name: event.target.value })} required maxLength={60} pattern="[A-Za-z0-9][A-Za-z0-9._\-]*" placeholder="branch-sw1" spellCheck={false} />
          </Field>
          {way === "docker" ? null : (
            <Field label="How it connects">
              <select value={form.port} onChange={(event) => set({ port: event.target.value as AgentForm["port"] })}>
                <option value="app">In a VLAN, by the application port</option>
                <option value="management">By the management port</option>
              </select>
            </Field>
          )}
          {way !== "docker" && form.port === "app" ? (
            <Field label="VLAN" hint="It must exist on the switch.">
              <input value={form.vlan} onChange={(event) => set({ vlan: event.target.value })} required inputMode="numeric" pattern="[0-9]{1,4}" maxLength={4} placeholder="10" />
            </Field>
          ) : null}
          {way === "docker" ? null : (
            <>
              <Field label="The agent's own address" hint="A free IPv4 address with its prefix, in that VLAN or the management network.">
                <input value={form.address} onChange={(event) => set({ address: event.target.value })} required maxLength={18} placeholder="192.0.2.50/24" spellCheck={false} />
              </Field>
              <Field label="Gateway">
                <input value={form.gateway} onChange={(event) => set({ gateway: event.target.value })} required maxLength={15} placeholder="192.0.2.254" spellCheck={false} />
              </Field>
              <Field label={masterByName(master) ? "DNS server" : "DNS server (optional)"} hint={masterByName(master) ? "It finds the master by name." : "Only for networks whose targets are names."}>
                <input value={form.dns} onChange={(event) => set({ dns: event.target.value })} required={masterByName(master)} maxLength={15} spellCheck={false} />
              </Field>
            </>
          )}
        </div>
        {way === "docker" ? null : <Choices value={form} onChange={set} unsigned />}
        <p className="muted small cluster-fine">
          The agent connects to <span className="mono">{master}</span>. It is given the credentials of the networks it polls, while it polls them, so choose a device you trust with them.
        </p>
        {way === "ssh" ? null : <CodeField value={code} onChange={setCode} />}
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {way === "ssh" ? (busy ? "Reading the switch…" : "Check the switch") : busy ? "Writing the commands…" : "Show the commands"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function Choices({ value, onChange, unsigned }: { value: { save: boolean; allowUnsigned: boolean }; onChange: (change: { save?: boolean; allowUnsigned?: boolean }) => void; unsigned: boolean }) {
  return (
    <div className="agent-choices">
      <label className="check">
        <input type="checkbox" checked={value.save} onChange={(event) => onChange({ save: event.target.checked })} />
        <span>
          Save the switch&apos;s configuration at the end
          <span className="muted small">With write memory. It saves every change to the running configuration, not only these.</span>
        </span>
      </label>
      {unsigned ? (
        <label className="check">
          <input type="checkbox" checked={value.allowUnsigned} onChange={(event) => onChange({ allowUnsigned: event.target.checked })} />
          <span>
            Let the switch run applications that are not signed
            <span className="muted small">Only for a switch that checks signatures: the agent has none from Cisco. It applies to every application on the switch.</span>
          </span>
        </label>
      ) : null}
    </div>
  );
}

function CredentialField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const { data } = useLoad(() => get<{ items: Credential[] }>("/credentials"), []);
  const choices = (data?.items ?? []).filter((credential) => credential.kind === "ssh");
  return (
    <Field label="SSH credential" hint={data && choices.length === 0 ? "Add an SSH credential with privilege 15 on the Credentials page first." : "Its user needs privilege 15 from sign-in."}>
      <select value={choices.some((each) => String(each.id) === value) ? value : ""} onChange={(event) => onChange(event.target.value)} required>
        <option value="">Choose one</option>
        {choices.map((credential) => (
          <option key={credential.id} value={credential.id}>
            {credential.name}
          </option>
        ))}
      </select>
    </Field>
  );
}

function CodeField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <Field label="Code from your authenticator app" hint="A recovery code does not work here.">
      <input value={value} onChange={(event) => onChange(event.target.value)} required inputMode="numeric" autoComplete="one-time-code" pattern="\s*\d{3}\s?\d{3}\s*" maxLength={8} />
    </Field>
  );
}

const LEVEL = { ok: "Good", warning: "Note", problem: "Problem" } as const;

/** What the switch said, and every command that would be typed on it. */
function CheckResult({ checked }: { checked: AgentCheck }) {
  const { facts } = checked;
  return (
    <>
      <p className="cluster-fine">
        <strong>{facts.hostname}</strong> is a <span className="mono">{facts.model}</span> with IOS XE <span className="mono">{facts.version}</span>. Nothing on it was changed.
      </p>
      <ul className="agent-findings" aria-label="What the check found">
        {checked.findings.map((finding) => (
          <li key={finding.title} className={`agent-finding-${finding.level}`}>
            <span className="agent-level">{LEVEL[finding.level]}</span>
            <span>
              <strong>{finding.title}</strong>
              {finding.detail ? <span className="small">{finding.detail}</span> : null}
            </span>
          </li>
        ))}
      </ul>
      {checked.hostKeyKnown ? null : (
        <p className="muted small cluster-fine">
          NerdPoll has not seen this switch before. Its SSH host key is <span className="mono agent-sha">{checked.hostKey}</span>. It is remembered from now on.
        </p>
      )}
      {checked.ready ? (
        <>
          <h3 className="agent-heading">What NerdPoll will do on the switch</h3>
          <Steps steps={checked.steps} />
        </>
      ) : (
        <Banner kind="warn">Solve the problems above, then check again. No command was sent that changes anything.</Banner>
      )}
    </>
  );
}

function Steps({ steps, copy }: { steps: AgentStep[]; copy?: (step: AgentStep) => ReactNode }) {
  return (
    <ol className="agent-steps">
      {steps.map((step, index) => (
        <li key={`${index} ${step.title}`}>
          <div className="agent-step-head">
            <span>{step.title}</span>
            {copy?.(step)}
          </div>
          {step.commands.length ? (
            <pre className="cluster-command" tabIndex={0} aria-label={`Commands: ${step.title}`}>
              {step.commands.join("\n")}
            </pre>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

/** The commands to type by hand. They hold a join token, so they are shown once. */
function CommandsDialog({ file, way, steps, warning, onClose }: { file: AgentFile; way: Way; steps: AgentStep[]; warning: string; onClose: () => void }) {
  const [copied, setCopied] = useState("");
  const [error, setError] = useState("");
  const copy = async (what: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
    } catch {
      setError("Copy did not work here. Select the text and copy it by hand.");
    }
  };
  return (
    <Modal title="Commands for the agent" onClose={onClose} wide>
      <Banner kind="ok">The commands are ready. Copy them now: they hold a join token, which is not shown again. It works once, for an hour.</Banner>
      {warning ? <Banner kind="warn">{warning}</Banner> : null}
      <Banner>{error}</Banner>
      <ol className="agent-steps">
        <li>
          <div className="agent-step-head">
            <span>
              Download <span className="mono">{file.name}</span>{" "}
              {way === "docker" ? "and copy it to that machine" : "and copy it to the switch's SSD: usbflash1: on a Catalyst 9300, disk0: on the others. Change the name of the disk in the commands if yours is another"}
            </span>
            <a className="btn btn-small" href="/api/agents/package" download={file.name}>
              Download
            </a>
          </div>
        </li>
      </ol>
      <Steps
        steps={steps}
        copy={(step) => (
          <button type="button" className="btn btn-small" onClick={() => void copy(step.title, step.commands.join("\n"))} aria-label={`Copy: ${step.title}`}>
            {copied === step.title ? "Copied" : "Copy"}
          </button>
        )}
      />
      <p className="muted small agent-after">The agent shows among the slaves within a minute of its start.</p>
      <div className="form-actions">
        <button type="button" className="btn" onClick={() => void copy("all", allCommands(steps))}>
          {copied === "all" ? "Copied" : "Copy every command"}
        </button>
        <button type="button" className="btn btn-primary" onClick={onClose}>
          Done
        </button>
      </div>
    </Modal>
  );
}

function ChangeDialog({ action, agent, onClose, onStarted }: { action: "update" | "remove"; agent: AgentInstall; onClose: () => void; onStarted: (id: number) => void }) {
  const [credentialId, setCredentialId] = useState(agent.credentialId === null ? "" : String(agent.credentialId));
  const [choices, setChoices] = useState({ save: agent.settings.save, allowUnsigned: agent.settings.allowUnsigned });
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [checked, setChecked] = useState<AgentCheck | null>(null);
  const { busy, submit } = useBusy();
  const body = { action, credentialId: Number(credentialId), ...choices };
  const go = submit(async () => {
    setError("");
    try {
      if (!checked) setChecked(await post<AgentCheck>(`/agents/${agent.id}/check`, body));
      else {
        await post<AgentInstall>(`/agents/${agent.id}/change`, { ...body, plan: checked.plan, code });
        onStarted(agent.id);
      }
    } catch (failure) {
      setError(errorText(failure));
      setCode("");
    }
  });
  const verb = action === "update" ? "Update" : "Remove";
  return (
    <Modal title={`${verb} ${agent.name}`} onClose={onClose} wide>
      <Banner>{error}</Banner>
      <form onSubmit={go} className="stack">
        {checked ? (
          <CheckResult checked={checked} />
        ) : (
          <>
            <p className="cluster-fine">
              {action === "update"
                ? `Replaces the agent on ${agent.address} with this NerdPoll's version. It keeps its name and its networks. They are not polled by it for some minutes.`
                : `Takes the agent off ${agent.address} and out of the cluster. The container service and the settings of the application port stay as they are: other applications may use them.`}
            </p>
            <div className="form-grid">
              <CredentialField value={credentialId} onChange={setCredentialId} />
            </div>
            <Choices value={choices} onChange={(change) => setChoices((now) => ({ ...now, ...change }))} unsigned={action === "update"} />
          </>
        )}
        {checked?.ready ? <CodeField value={code} onChange={setCode} /> : null}
        <div className="form-actions">
          <button type="button" className="btn" onClick={checked ? () => setChecked(null) : onClose} disabled={busy}>
            {checked ? "Back" : "Cancel"}
          </button>
          {checked && !checked.ready ? null : (
            <button type="submit" className={`btn ${checked && action === "remove" ? "btn-danger" : "btn-primary"}`} disabled={busy}>
              {checked ? (busy ? "Starting…" : `${verb} the agent`) : busy ? "Reading the switch…" : "Check the switch"}
            </button>
          )}
        </div>
      </form>
    </Modal>
  );
}

const WORKING = { install: "Installing. This takes some minutes, most of them to copy the file.", update: "Updating. This takes some minutes, most of them to copy the file.", remove: "Removing the agent." } as const;

/** The log of the work on a switch, as it grows. The work goes on when this is closed. */
function WorkDialog({ id, onClose }: { id: number; onClose: () => void }) {
  const [agent, setAgent] = useState<(AgentInstall & { log: string }) | null>(null);
  const [gone, setGone] = useState(false);
  const [error, setError] = useState("");
  const pre = useRef<HTMLPreElement>(null);
  useEffect(() => {
    let live = true;
    let timer = 0;
    const ask = async () => {
      let again = true;
      try {
        const now = await get<AgentInstall & { log: string }>(`/agents/${id}`);
        if (!live) return;
        setAgent(now);
        setError("");
        again = now.status === "working";
      } catch (failure) {
        if (!live) return;
        // A removed agent leaves the list.
        if (failure instanceof ApiError && failure.status === 404) {
          setGone(true);
          again = false;
        } else setError(errorText(failure));
      }
      if (again) timer = window.setTimeout(() => void ask(), 1500);
    };
    void ask();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [id]);
  const log = agent?.log;
  useEffect(() => {
    if (pre.current) pre.current.scrollTop = pre.current.scrollHeight;
  }, [log]);
  const name = agent?.name ?? "the agent";
  return (
    <Modal title={agent ? `${agent.name} on ${agent.address}` : "The agent"} onClose={onClose} wide>
      <Banner>{error}</Banner>
      {gone ? (
        <Banner kind="ok">{`Removed ${name} from the switch and the cluster.`}</Banner>
      ) : agent?.status === "working" ? (
        <Banner kind="info">{`${WORKING[agent.action]} You can close this: it goes on.`}</Banner>
      ) : agent?.status === "failed" ? (
        <Banner>{agent.error}</Banner>
      ) : agent ? (
        <Banner kind="ok">{agent.action === "update" ? `${name} runs version ${agent.version}.` : `${name} runs, and has joined the cluster. Choose the networks it polls on their forms.`}</Banner>
      ) : null}
      {agent ? (
        <>
          <p className="muted small cluster-fine">
            Started by {agent.startedBy} <When at={agent.startedAt} />
          </p>
          <pre ref={pre} className="cluster-command agent-log" tabIndex={0} aria-label="Log">
            {agent.log || "Nothing yet."}
          </pre>
        </>
      ) : null}
      <div className="form-actions">
        <button type="button" className="btn btn-primary" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
}
