import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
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

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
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
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && closeRef.current()}>
      <div className={`modal${wide ? " wide" : ""}`} role="dialog" aria-modal="true" aria-labelledby={titleId} ref={ref} tabIndex={-1}>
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
  // Webhook deliveries.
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

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

/**
 * A button for a destructive or disruptive action. It asks once with the
 * browser's confirm dialog, then stays disabled until the action finishes, so
 * a double click cannot send it twice.
 */
export function ConfirmButton({
  label,
  question,
  onConfirm,
  className = "btn btn-small btn-danger",
  disabled,
}: {
  label: string;
  question: string;
  onConfirm: () => unknown;
  className?: string;
  disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  const click = async () => {
    if (busy || !window.confirm(question)) return;
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  return (
    <button type="button" className={className} disabled={disabled || busy} aria-busy={busy || undefined} onClick={() => void click()}>
      {label}
    </button>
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
