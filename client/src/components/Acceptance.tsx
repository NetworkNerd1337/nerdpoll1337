import { useState, type FormEvent } from "react";
import { del, errorText, post } from "../lib/api";
import { dayText } from "../lib/format";
import { useSession } from "../lib/session";
import type { Acceptance, AcceptanceSource } from "../lib/types";
import { Banner, ConfirmButton, Field, Modal, useBusy, When } from "./ui";

/** Accepted findings (#273), the same on every list that has them: the filter, who accepted one and why, and the buttons. */

/** Which of a list's findings to show: "" is as the list opens, without those accepted. */
export function AcceptedFilter({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <select className="input" aria-label="Accepted" value={value} onChange={(event) => onChange(event.target.value)}>
      <option value="">Not accepted</option>
      <option value="true">Accepted</option>
      <option value="any">Accepted or not</option>
    </select>
  );
}

/** Who accepted a finding, when, until when, and why. */
export function AcceptedNote({ accepted }: { accepted: Acceptance | null }) {
  if (!accepted) return null;
  return (
    <div className="accepted-note small">
      <span className="pill">Accepted</span> {accepted.by ? `by ${accepted.by} ` : ""}
      <When at={accepted.at} />
      {accepted.until ? `, until ${dayText(accepted.until)}` : ""}: {accepted.reason}
    </div>
  );
}

/** **Accept**, or **Stop accepting** for one accepted. Nothing for a viewer. */
export function AcceptButton({ source, item, about, onChanged, onError }: { source: AcceptanceSource; item: { key: string; accepted: Acceptance | null }; /** The finding, in a line. */ about: string; onChanged: () => void; onError: (message: string) => void }) {
  const { isAdmin } = useSession();
  const [open, setOpen] = useState(false);
  if (!isAdmin) return null;
  const { accepted } = item;
  if (accepted) {
    const stop = async () => {
      try {
        await del(`/acceptances/${accepted.id}`);
        onError("");
        onChanged();
      } catch (failure) {
        onError(errorText(failure));
      }
    };
    return <ConfirmButton label="Stop accepting" className="btn btn-small" question={`${about} It counts again at once: in this list, in Needs attention, and wherever else its kind is counted.`} onConfirm={stop} />;
  }
  return (
    <>
      <button type="button" className="btn btn-small" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        Accept
      </button>
      {open ? (
        <AcceptDialog
          source={source}
          findingKey={item.key}
          about={about}
          onClose={() => setOpen(false)}
          onAccepted={() => {
            setOpen(false);
            onChanged();
          }}
        />
      ) : null}
    </>
  );
}

function AcceptDialog({ source, findingKey, about, onClose, onAccepted }: { source: AcceptanceSource; findingKey: string; about: string; onClose: () => void; onAccepted: () => void }) {
  const [reason, setReason] = useState("");
  const [until, setUntil] = useState("");
  const [error, setError] = useState("");
  const { busy, run } = useBusy();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      try {
        await post("/acceptances", { source, key: findingKey, reason, until: until || null });
        onAccepted();
      } catch (failure) {
        setError(errorText(failure));
      }
    });
  };
  return (
    <Modal title="Accept this finding" onClose={onClose} narrow>
      <form onSubmit={submit}>
        <Banner>{error}</Banner>
        <p className="accept-about">{about}</p>
        <Field label="Reason" hint="Everyone who can see the finding can read it.">
          <textarea rows={3} required maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} />
        </Field>
        <Field label="Last day (optional)" hint="After this day, in UTC, it counts again. Without one it stays accepted until someone stops it.">
          <input className="input" type="date" min={new Date().toISOString().slice(0, 10)} value={until} onChange={(event) => setUntil(event.target.value)} />
        </Field>
        <p className="muted small">It leaves this list and its counts. Nothing on the device changes. The same finding in another place is still listed.</p>
        <div className="form-actions">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || !reason.trim()}>
            Accept
          </button>
        </div>
      </form>
    </Modal>
  );
}
