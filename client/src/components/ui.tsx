import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { copyText } from "../lib/copy";
import type { DocsPage } from "../lib/docsLinks";
import { dateTime, relativeTime } from "../lib/format";
import { usePageTitle } from "../lib/pageTitle";
import { PAGE_SIZES, pageCount, pageNumbers, type PageState } from "../lib/paging";
import type { ScanStatus } from "../lib/types";
import { AboutButton } from "./About";
import { DocsButton } from "./DocsButton";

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
  // A form something was entered in (#347): a click beside the dialog does not throw that away.
  const entered = useRef(false);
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
    <div className="modal-backdrop" onMouseDown={(event) => !alert && !entered.current && event.target === event.currentTarget && closeRef.current()}>
      <div
        className={`modal${wide ? " wide" : ""}${narrow ? " narrow" : ""}`}
        role={alert ? "alertdialog" : "dialog"}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={describedBy}
        ref={ref}
        tabIndex={-1}
        onChange={() => (entered.current = true)}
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
  if (!status) return <Dash />;
  return (
    <span className={`pill ${STATUS_CLASS[status] ?? ""}`}>
      <span className="dot" aria-hidden="true" />
      {STATUS_LABEL[status] ?? status}
    </span>
  );
}

/** A scan that NerdPoll resumed after it restarted (#110): how many times, with what that means on hover. Nothing for one never resumed. */
export function ResumedTag({ resumes }: { resumes: number | undefined }) {
  if (!resumes) return null;
  const times = resumes === 1 ? "once" : `${resumes} times`;
  return (
    <span className="tag-resumed" title={`NerdPoll restarted while this scan ran, and the scan carried on where it stopped (${times}).`}>
      <span aria-hidden="true">↻</span> Resumed{resumes > 1 ? ` ×${resumes}` : ""}
    </span>
  );
}

export function DownloadIcon() {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M8 2.5v7.5M4.75 7 8 10.25 11.25 7M3 12.75h10" />
    </svg>
  );
}

/** A file to download: every download in the interface is this link, or an ExportLink or ExportMenu made of the same parts. */
export function DownloadLink({
  href,
  children = "Download",
  title,
  name,
  filename,
  small = false,
  className = "",
}: {
  href: string;
  children?: ReactNode;
  title?: string;
  /** The accessible name, when the page has more than one like it. */
  name?: string;
  /** The file's name, for a response that does not name itself. */
  filename?: string;
  small?: boolean;
  className?: string;
}) {
  return (
    <a className={`btn btn-icon${small ? " btn-small" : ""}${className ? ` ${className}` : ""}`} href={href} download={filename ?? true} title={title} aria-label={name}>
      <DownloadIcon />
      {children}
    </a>
  );
}

/**
 * A download of what a list holds, every page of it, as a file (#104). It
 * stands at the end of the list's filters, or in the page's head when the list
 * has none, and follows the filters the page shows.
 */
export function ExportLink({
  label = "Export CSV",
  end = false,
  ...link
}: {
  href: string;
  label?: string;
  title?: string;
  name?: string;
  filename?: string;
  small?: boolean;
  /** At the end of a row of filters. */
  end?: boolean;
}) {
  return (
    <DownloadLink {...link} className={end ? "toolbar-end" : ""}>
      {label}
    </DownloadLink>
  );
}

function CopyIcon({ done }: { done: boolean }) {
  return (
    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      {done ? <path d="m3.5 8.5 3 3 6-7" /> : <path d="M6 5.5h6.5v8H6zM3.5 10.5v-8H10" />}
    </svg>
  );
}

/**
 * Copies a text, and says for two seconds that it did. Where the browser refuses, it says to select the text and copy
 * it by hand: every place that has this button shows the text beside it.
 */
export function CopyButton({
  text,
  children = "Copy",
  name,
  small = false,
  primary = false,
}: {
  text: string;
  children?: ReactNode;
  /** The accessible name, when the page has more than one Copy. */
  name?: string;
  small?: boolean;
  primary?: boolean;
}) {
  const [state, setState] = useState<"" | "copied" | "failed">("");
  useEffect(() => {
    if (state !== "copied") return;
    const timer = window.setTimeout(() => setState(""), 2_000);
    return () => window.clearTimeout(timer);
  }, [state]);
  const said = state === "copied" ? "Copied" : state === "failed" ? "Select it and copy" : "";
  return (
    <>
      <button
        type="button"
        className={`btn btn-icon${small ? " btn-small" : ""}${primary ? " btn-primary" : ""}`}
        onClick={() => void copyText(text).then((done) => setState(done ? "copied" : "failed"))}
        aria-label={name}
      >
        <CopyIcon done={state === "copied"} />
        {said || children}
      </button>
      <span className="sr-only" aria-live="polite">
        {said}
      </span>
    </>
  );
}

/** One line of a ChoiceMenu: a download (href) or something to do (onChoose). */
export type MenuChoice = { label: string; detail: string; tag?: string } & ({ href: string; onChoose?: undefined } | { onChoose: () => void; href?: undefined });

/**
 * Several choices behind one button: each with its name and a line on what it is. A disclosure: Escape or a click
 * outside closes it, and so does a choice.
 */
export function ChoiceMenu({ label, icon, primary = false, end = false, choices }: { label: string; icon?: ReactNode; primary?: boolean; /** At the end of a row of filters. */ end?: boolean; choices: MenuChoice[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const listId = useId();
  // Under the button's right edge, moved over as far as it must be to stay on screen (a phone).
  useLayoutEffect(() => {
    const element = list.current;
    if (!open || !element) return;
    element.style.transform = "";
    const box = element.getBoundingClientRect();
    const margin = 8;
    let shift = 0;
    if (box.left < margin) shift = margin - box.left;
    else if (box.right > window.innerWidth - margin) shift = window.innerWidth - margin - box.right;
    if (shift) element.style.transform = `translateX(${shift}px)`;
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
    };
    document.addEventListener("mousedown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  return (
    <div className={`choice-menu${end ? " toolbar-end" : ""}`} ref={ref}>
      <button type="button" className={`btn btn-icon${primary ? " btn-primary" : ""}`} aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)}>
        {icon}
        {label}
        <svg className="choice-menu-caret" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3.5 6 8 10.5 12.5 6" />
        </svg>
      </button>
      {open ? (
        <ul className="choice-menu-list" ref={list} id={listId} aria-label={label}>
          {choices.map((choice) => {
            const inside = (
              <>
                <span className="choice-menu-head">
                  <span className="choice-menu-label">{choice.label}</span>
                  {choice.tag ? <span className="choice-menu-tag">{choice.tag}</span> : null}
                </span>
                <span className="choice-menu-detail">{choice.detail}</span>
              </>
            );
            return (
              <li key={`${choice.label} ${choice.tag ?? ""}`}>
                {choice.href !== undefined ? (
                  <a href={choice.href} download onClick={() => setOpen(false)}>
                    {inside}
                  </a>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      choice.onChoose();
                    }}
                  >
                    {inside}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

export type ExportChoice = { label: string; format: string; detail: string; href: string };

/** Several downloads of one list behind one button (#104): each a file, with its format and what it holds. */
export function ExportMenu({ label = "Export", end = false, choices }: { label?: string; end?: boolean; choices: ExportChoice[] }) {
  return <ChoiceMenu label={label} end={end} icon={<DownloadIcon />} choices={choices.map(({ format, ...choice }) => ({ ...choice, tag: format }))} />;
}

/** A value there is none of, the same quiet dash in every table and list of facts. */
export function Dash() {
  return <span className="muted">—</span>;
}

/**
 * The one pagination control (#103): the rows shown and the total, Previous, the page numbers (on a phone, `Page 2
 * of 5`), Next, and Per page from 10 to 100. Hidden while every row fits on one page of the smallest size.
 */
export function Pager({ state, total, label = "Pages" }: { state: PageState; total: number; label?: string }) {
  if (total <= PAGE_SIZES[0]!) return null;
  const pages = pageCount(total, state.pageSize);
  const page = Math.min(state.page, pages);
  const first = (page - 1) * state.pageSize + 1;
  const last = Math.min(total, page * state.pageSize);
  return (
    <nav className="pager" aria-label={label}>
      <p className="pager-count">
        <strong>
          {first.toLocaleString()}–{last.toLocaleString()}
        </strong>{" "}
        of <strong>{total.toLocaleString()}</strong>
      </p>
      <div className="pager-pages">
        <button type="button" className="pager-step" disabled={page <= 1} onClick={() => state.setPage(page - 1)}>
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M10 3.5 5.5 8l4.5 4.5" />
          </svg>
          Previous
        </button>
        <ul className="pager-numbers">
          {pageNumbers(page, pages).map((number, index) =>
            number === "gap" ? (
              <li key={`gap-${index}`} className="pager-gap" aria-hidden="true">
                …
              </li>
            ) : (
              <li key={number}>
                <button
                  type="button"
                  className="pager-number"
                  aria-current={number === page ? "page" : undefined}
                  aria-label={`Page ${number}`}
                  onClick={() => state.setPage(number)}
                >
                  {number}
                </button>
              </li>
            ),
          )}
        </ul>
        <span className="pager-where">
          Page {page} of {pages}
        </span>
        <button type="button" className="pager-step" disabled={page >= pages} onClick={() => state.setPage(page + 1)}>
          Next
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M6 3.5 10.5 8 6 12.5" />
          </svg>
        </button>
      </div>
      <label className="pager-size">
        <span>Per page</span>
        <select className="input" value={state.pageSize} onChange={(event) => state.setPageSize(Number(event.target.value))}>
          {PAGE_SIZES.map((size) => (
            <option key={size} value={size}>
              {size}
            </option>
          ))}
        </select>
      </label>
    </nav>
  );
}

/** A page's title, its Docs button, and its own buttons. `docs` names the guide the button opens: every page has one. */
export function PageHead({ title, docs, lead, children }: { title: string; docs: DocsPage; lead?: ReactNode; children?: ReactNode }) {
  usePageTitle(title);
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {lead ? <p>{lead}</p> : null}
      </div>
      <div className="toolbar">
        <AboutButton />
        <DocsButton page={docs} />
        {children}
      </div>
    </div>
  );
}

/** A page whose device, scan, or other thing could not be read (#345): what it was, why, and the way back to its list. */
export function MissingPage({ title, docs, error, children }: { title: string; docs: DocsPage; error: string; children: ReactNode }) {
  return (
    <>
      <PageHead title={title} docs={docs} />
      <Banner>{error}</Banner>
      <section className="card">
        <div className="empty">{children}</div>
      </section>
    </>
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
  if (relative === "—") return <Dash />;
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
