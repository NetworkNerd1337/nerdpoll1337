import { useId, useState } from "react";
import { AT_ONCE, AT_START, restartGuide, WAYS, wayOf, type RestartStep, type RunsAs, type Way } from "../lib/restart";
import { Step } from "./HttpsGuide";
import { Modal } from "./ui";

const ICON = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;

function Steps({ steps }: { steps: RestartStep[] }) {
  return (
    <ol className="https-steps">
      {steps.map((step, at) => (
        <Step key={step.title} step={step} number={steps.length > 1 ? at + 1 : undefined} shell="Terminal" />
      ))}
    </ol>
  );
}

/** When NerdPoll needs a restart, and how to do it for each way of running it (#226). */
export function RestartHelp({ runs, start = "restart", onClose }: { runs?: RunsAs; /** `rescue` opens on the way back to plain HTTP. */ start?: "restart" | "rescue"; onClose: () => void }) {
  const [way, setWay] = useState<Way>(() => wayOf(runs));
  const id = useId();
  const guide = restartGuide(way);
  const rescue = (
    <section aria-labelledby={`${id}-rescue`} key="rescue">
      <h3 id={`${id}-rescue`}>Locked out? Go back to plain HTTP</h3>
      <p className="muted small">
        When no browser opens NerdPoll over HTTPS any more, <code>NERDPOLL_HTTPS=off</code> keeps it on plain HTTP until you have put the certificate right.
      </p>
      <Steps steps={guide.rescue} />
    </section>
  );
  return (
    <Modal title="Restart NerdPoll" onClose={onClose} wide>
      <div className="https-guide restart-help">
        <div className="restart-when">
          <section className="ok" aria-labelledby={`${id}-once`}>
            <span className="restart-when-icon">
              <svg {...ICON}>
                <path d="m5 12.5 4.5 4.5L19 7.5" />
              </svg>
            </span>
            <div>
              <h3 id={`${id}-once`}>No restart needed</h3>
              <ul className="small">
                {AT_ONCE.map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
            </div>
          </section>
          <section className="need" aria-labelledby={`${id}-start`}>
            <span className="restart-when-icon">
              <svg {...ICON}>
                <path d="M19.5 12a7.5 7.5 0 1 1-2.4-5.5M19.5 3.5v4h-4" />
              </svg>
            </span>
            <div>
              <h3 id={`${id}-start`}>Restart needed</h3>
              <ul className="small">
                {AT_START.map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
            </div>
          </section>
        </div>
        <p className="muted small">Scans that run go on after a restart where they stopped. How do you run NerdPoll?</p>
        <div className="tabs" role="tablist" aria-label="How NerdPoll runs">
          {WAYS.map((item) => (
            <button key={item.id} type="button" role="tab" id={`${id}-${item.id}`} aria-selected={way === item.id} aria-controls={`${id}-panel`} className={`tab${way === item.id ? " active" : ""}`} onClick={() => setWay(item.id)}>
              {item.label}
            </button>
          ))}
        </div>
        <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${way}`} className="https-guide-panel">
          <p className="restart-where">{guide.where}</p>
          {start === "rescue" ? rescue : null}
          <section aria-labelledby={`${id}-again`}>
            <h3 id={`${id}-again`}>Restart it</h3>
            <Steps steps={guide.restart} />
          </section>
          <section aria-labelledby={`${id}-change`}>
            <h3 id={`${id}-change`}>After you change a variable or the port</h3>
            <Steps steps={guide.change} />
          </section>
          {guide.keeps ? (
            <section aria-labelledby={`${id}-keeps`}>
              <h3 id={`${id}-keeps`}>What each command keeps</h3>
              <div className="table-wrap restart-keeps">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Command</th>
                      <th scope="col">Container</th>
                      <th scope="col">Data</th>
                    </tr>
                  </thead>
                  <tbody>
                    {guide.keeps.map((row) => (
                      <tr key={row.command} className={row.danger ? "danger" : undefined}>
                        <th scope="row">
                          <code>{row.command}</code>
                        </th>
                        <td data-label="Container">{row.container}</td>
                        <td data-label="Data">{row.data}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}
          {start === "rescue" ? null : rescue}
          {guide.note ? <p className="restart-where">{guide.note}</p> : null}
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
