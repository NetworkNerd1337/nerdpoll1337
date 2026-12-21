import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { dateTime, relativeTime } from "../lib/format";
import type { ScanStatus } from "../lib/types";

export function Banner({ kind = "error", children }: { kind?: "error" | "ok" | "warn" | "info"; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  // An error can appear far from the button that caused it (the top of a long
  // form in a scrolling dialog). Bring it into view so the action never looks
  // like it did nothing.
  useEffect(() => {
    if (kind === "error" && children) ref.current?.scrollIntoView?.({ block: "nearest" });
  }, [kind, children]);
  if (!children) return null;
  return (
    <div ref={ref} className={`banner banner-${kind}`} role={kind === "error" ? "alert" : "status"}>
      {children}
    </div>
  );
}

const FOCUSABLE = "input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), a[href]";

export function Modal({
  title,
  onClose,
  children,
  wide,
  narrow,
  alert,
  describedBy,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
  narrow?: boolean;
  /**
   * A question that needs an answer (role alertdialog): a click outside does
   * not close it, so the second click of a double click on the button that
   * opened it cannot dismiss it unseen. Escape, ✕, and Cancel still do.
   */
  alert?: boolean;
  describedBy?: string;
}) {
  const titleId = useId();
  const ref = useRef<HTMLDivElement>(null);
  // Parents pass a new onClose on every render (and pages re-render when they
  // poll). Keep it in a ref so the effect below runs once per opening: running
  // it again would move focus while the user types.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const dialog = ref.current;
    const previous = document.activeElement as HTMLElement | null;
    // The first field of the dialog's body, not the close button in its header.
    const inBody = FOCUSABLE.split(", ")
      .map((selector) => `:scope > :not(.modal-head) ${selector}`)
      .join(", ");
    const body = dialog?.querySelector<HTMLElement>(inBody);
    (body ?? dialog)?.focus();
    const onKey = (event: KeyboardEvent) => {
      // Only the dialog on top answers, when one opens over another.
      if (dialog && [...document.querySelectorAll(".modal")].at(-1) !== dialog) return;
      if (event.key === "Escape") {
        closeRef.current();
        return;
      }
      if (event.key !== "Tab" || !dialog) return;
      // Keep Tab inside the dialog.
      const items = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)];
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      previous?.focus?.();
    };
  }, []);
  return (
    <div className="modal-backdrop" onMouseDown={(event) => !alert && event.target === event.currentTarget && closeRef.current()}>
      <div
        className={`modal${wide ? " wide" : ""}${narrow ? " narrow" : ""}`}
        role={alert ? "alertdialog" : "dialog"}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={describedBy}
        ref={ref}
        tabIndex={-1}
      >
        <div className="modal-head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="btn btn-ghost btn-small" onClick={() => closeRef.current()} aria-label="Close">
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint ? <small>{hint}</small> : null}
    </label>
  );
}

const STATUS_CLASS: Record<string, string> = {
  up: "pill-ok",
  completed: "pill-ok",
  ok: "pill-ok",
  running: "pill-accent",
  queued: "pill-accent",
  unreachable: "pill-bad",
  reachable: "pill-warn",
  failed: "pill-bad",
  cancelled: "pill-warn",
  partial: "pill-warn",
  // Webhook and feed deliveries.
  delivered: "pill-ok",
  pending: "pill-accent",
  retrying: "pill-warn",
  // Interface states.
  down: "pill-bad",
  lowerLayerDown: "pill-bad",
  testing: "pill-warn",
  dormant: "pill-warn",
};

/** Words for a status whose API value would not say enough on its own. */
const STATUS_LABEL: Record<string, string> = {
  // A device that answers TCP on a management port but neither SNMP nor SSH.
  reachable: "no management access",
};

export function StatusPill({ status }: { status: ScanStatus | "up" | "reachable" | "unreachable" | string }) {
  if (!status) return <span className="muted">—</span>;
  return (
    <span className={`pill ${STATUS_CLASS[status] ?? ""}`}>
      <span className="dot" aria-hidden="true" />
      {STATUS_LABEL[status] ?? status}
    </span>
  );
}

export function Pager({
  page,
  pages,
  total,
  pageSize,
  onPage,
  onPageSize,
  sizes = [10, 25, 50, 100],
}: {
  page: number;
  pages: number;
  total: number;
  pageSize: number;
  onPage: (page: number) => void;
  onPageSize?: (size: number) => void;
  sizes?: number[];
}) {
  const first = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const last = Math.min(total, page * pageSize);
  return (
    <nav className="pager" aria-label="Pages">
      <span className="muted">
        {first}–{last} of {total}
      </span>
      <div className="toolbar">
        {onPageSize ? (
          <label className="row small">
            <span className="muted">Per page</span>
            <select className="input" value={pageSize} onChange={(event) => onPageSize(Number(event.target.value))}>
              {sizes.map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <button type="button" className="btn btn-small" disabled={page <= 1} onClick={() => onPage(1)} aria-label="First page">
          «
        </button>
        <button type="button" className="btn btn-small" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          Previous
        </button>
        <span className="small">
          Page {Math.min(page, Math.max(pages, 1))} of {Math.max(pages, 1)}
        </span>
        <button type="button" className="btn btn-small" disabled={page >= pages} onClick={() => onPage(page + 1)}>
          Next
        </button>
        <button type="button" className="btn btn-small" disabled={page >= pages} onClick={() => onPage(pages)} aria-label="Last page">
          »
        </button>
      </div>
    </nav>
  );
}

export function PageHead({ title, lead, children }: { title: string; lead?: ReactNode; children?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {lead ? <p>{lead}</p> : null}
      </div>
      {children ? <div className="toolbar">{children}</div> : null}
    </div>
  );
}

/**
 * A moment, said the same way on every page: "3 min ago" (or "in 2 h"), with
 * the exact time on hover; `exact` shows the exact time first, for a detail
 * field. It never wraps. Logs (the audit log, webhook deliveries) show
 * dateTime() on its own instead.
 */
export function When({ at, exact, prefix }: { at: string | null | undefined; exact?: boolean; prefix?: string }) {
  const relative = relativeTime(at);
  if (relative === "—") return <span className="muted">—</span>;
  const full = dateTime(at);
  return (
    <time className="when" dateTime={at ?? undefined} title={full}>
      {`${prefix ? `${prefix} ` : ""}${exact ? `${full} (${relative})` : relative}`}
    </time>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

/**
 * The question asked before a destructive or disruptive action, in the app's
 * own dialog, never the browser's. Focus starts on Cancel, so Enter alone
 * does nothing; the confirm button repeats the action's name.
 */
export function ConfirmDialog({
  title,
  question,
  confirmLabel,
  cancelLabel = "Cancel",
  danger,
  onConfirm,
  onCancel,
}: {
  title: string;
  question: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const questionId = useId();
  // On document.body: a button in a table cell would otherwise put the dialog
  // inside the cell, under its nowrap and right alignment, and in its row's text.
  return createPortal(
    <Modal title={title} onClose={onCancel} narrow alert describedBy={questionId}>
      <p id={questionId} className="confirm-question">
        {question}
      </p>
      <div className="form-actions">
        <button type="button" className="btn" onClick={onCancel}>
          {cancelLabel}
        </button>
        <button type="button" className={`btn ${danger ? "btn-danger" : "btn-primary"}`} onClick={onConfirm}>
          {confirmLabel}
        </button>
      </div>
    </Modal>,
    document.body,
  );
}

/**
 * A button for a destructive or disruptive action. It asks once in a
 * ConfirmDialog, then stays disabled until the action finishes, so a double
 * click cannot send it twice.
 */
export function ConfirmButton({
  label,
  question,
  onConfirm,
  className = "btn btn-small btn-danger",
  disabled,
  cancelLabel,
}: {
  label: string;
  question: string;
  onConfirm: () => unknown;
  className?: string;
  disabled?: boolean;
  /** The dismiss button's words, when "Cancel" would read as the action itself (Cancel scan). */
  cancelLabel?: string;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  const confirm = async () => {
    setAsking(false);
    if (busy) return;
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  return (
    <>
      <button
        type="button"
        className={className}
        disabled={disabled || busy}
        aria-busy={busy || undefined}
        aria-haspopup="dialog"
        onClick={() => !busy && setAsking(true)}
      >
        {label}
      </button>
      {asking ? (
        <ConfirmDialog
          title={label}
          question={question}
          confirmLabel={label}
          cancelLabel={cancelLabel}
          danger={className.split(/\s+/).includes("btn-danger")}
          onConfirm={() => void confirm()}
          onCancel={() => setAsking(false)}
        />
      ) : null}
    </>
  );
}

/**
 * Run one async action at a time. `busy` is true while it runs; a second call
 * while busy is ignored. Use it for every button and form that sends a request.
 */
export function useBusy() {
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  const run = useCallback(async (action: () => Promise<unknown>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await action();
    } finally {
      running.current = false;
      if (mounted.current) setBusy(false);
    }
  }, []);
  /** Wrap a form's submit handler: prevent the page load, and ignore a second submit while one runs. */
  const submit = useCallback(
    (handler: (event: FormEvent) => Promise<unknown>) => (event: FormEvent) => {
      event.preventDefault();
      void run(() => handler(event));
    },
    [run],
  );
  return { busy, run, submit };
}
