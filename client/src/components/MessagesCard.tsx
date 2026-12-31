import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { errorText, get, put } from "../lib/api";
import { messageProblem, messageState } from "../lib/deviceMessages";
import type { DeviceMessageStatus, Settings } from "../lib/types";
import { useLoad } from "../lib/useLoad";
import { FoldCard } from "./FoldCard";
import { Banner, Empty, Field, useBusy } from "./ui";

type Answer = { settings: Settings; deviceMessages: DeviceMessageStatus };
type Form = Pick<Settings, "trapPort" | "syslogPort" | "messageRescanMinutes">;

const PROTOCOLS = [
  { id: "trap", label: "SNMP traps" },
  { id: "syslog", label: "Syslog" },
] as const;

/** SNMP traps and syslog as a reason to read a device again (#309): on or off, the ports, and what came in. */
export function MessagesCard() {
  const { data, error, reload } = useLoad(() => get<Answer>("/settings"), [], 15_000);
  const [form, setForm] = useState<Form | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const { busy, run } = useBusy();
  // The counts are read again and again; what someone types stays.
  useEffect(() => {
    if (data) setForm((mine) => mine ?? { trapPort: data.settings.trapPort, syslogPort: data.settings.syslogPort, messageRescanMinutes: data.settings.messageRescanMinutes });
  }, [data]);

  const save = (patch: Partial<Settings>, done: string) =>
    void run(async () => {
      setMessage(null);
      try {
        const res = await put<Answer>("/settings", patch);
        setForm({ trapPort: res.settings.trapPort, syslogPort: res.settings.syslogPort, messageRescanMinutes: res.settings.messageRescanMinutes });
        const problem = res.settings.deviceMessages ? messageProblem(res.deviceMessages) : "";
        setMessage(problem ? null : { kind: "ok", text: done });
        await reload();
      } catch (failure) {
        setMessage({ kind: "error", text: errorText(failure) });
      }
    });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (form) save(form, "Saved.");
  };

  const on = data?.settings.deviceMessages ?? false;
  const status = data?.deviceMessages;
  const problem = on && status ? messageProblem(status) : "";
  const about = (
    <>
      A device that sends an SNMP trap or a syslog message about a link, a neighbor, or its configuration is scanned again by itself, so a change shows within a
      minute instead of at the next scan. It works for the networks whose settings ask for it, under <Link to="/networks">Networks</Link>. NerdPoll keeps nothing of
      a message.
    </>
  );
  return (
    <FoldCard
      id="messages"
      fold="settings.messages"
      title="Device messages"
      summary="Scan a device again when its SNMP trap or syslog message says that something changed."
      status={
        data ? (
          <span className={`pill${problem ? " pill-bad" : on ? " pill-ok" : ""}`}>
            <span className="dot" aria-hidden="true" />
            {problem ? "Not listening" : on ? "On" : "Off"}
          </span>
        ) : null
      }
      about={about}
      actions={
        data && form ? (
          on ? (
            <button type="button" className="btn" disabled={busy} onClick={() => save({ deviceMessages: false }, "NerdPoll no longer listens. Its ports are closed.")}>
              Turn off
            </button>
          ) : (
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => save({ ...form, deviceMessages: true }, "NerdPoll listens for device messages.")}>
              Turn on
            </button>
          )
        ) : null
      }
    >
      <Banner>{error || problem}</Banner>
      {message ? <Banner kind={message.kind}>{message.text}</Banner> : null}
      {!form || !status ? (
        error ? null : <Empty>Loading…</Empty>
      ) : (
        <>
          <form onSubmit={submit}>
            <div className="form-grid">
              <Field label="SNMP trap port (UDP)" hint="Devices send to 162 unless told otherwise. 0 leaves traps out.">
                <input type="number" min={0} max={65535} value={form.trapPort} onChange={(event) => setForm({ ...form, trapPort: Number(event.target.value) })} />
              </Field>
              <Field label="Syslog port (UDP)" hint="Devices send to 514 unless told otherwise. 0 leaves syslog out.">
                <input type="number" min={0} max={65535} value={form.syslogPort} onChange={(event) => setForm({ ...form, syslogPort: Number(event.target.value) })} />
              </Field>
              <Field label="Minutes between two scans of a device" hint="A device that keeps sending waits this long for its next scan.">
                <input type="number" min={1} max={1440} value={form.messageRescanMinutes} onChange={(event) => setForm({ ...form, messageRescanMinutes: Number(event.target.value) })} />
              </Field>
            </div>
            <div className="form-actions">
              <button type="submit" className="btn btn-primary" disabled={busy}>
                Save device messages
              </button>
            </div>
          </form>
          {on ? (
            <>
              <div className="table-wrap gap-top">
                <table aria-label="Device messages since NerdPoll started">
                  <thead>
                    <tr>
                      <th>Since NerdPoll started</th>
                      <th>Port</th>
                      <th>About a change</th>
                      <th>About something else</th>
                      <th>Not from a device here</th>
                      <th>Too many at once</th>
                    </tr>
                  </thead>
                  <tbody>
                    {PROTOCOLS.map(({ id, label }) => (
                      <tr key={id}>
                        <td>{label}</td>
                        <td>{messageState(status.listeners[id])}</td>
                        <td>{status.counts[id].rescan}</td>
                        <td>{status.counts[id].ignored}</td>
                        <td>{status.counts[id].unknown}</td>
                        <td>{status.counts[id].dropped}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="small muted">
                {status.scans === 1 ? "1 scan was" : `${status.scans} scans were`} started by these messages.
                {status.lastUnknown ? (
                  <>
                    {" "}
                    The last message that was not from a device here came from <span className="mono">{status.lastUnknown}</span>: no single device in a network with
                    device messages on has that address.
                  </>
                ) : null}
              </p>
            </>
          ) : null}
        </>
      )}
    </FoldCard>
  );
}
