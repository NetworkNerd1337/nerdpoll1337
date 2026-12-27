import { useEffect, useRef, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { setOpen, useOpen } from "../lib/fold";

export function Chevron() {
  return (
    <svg className="chevron" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
      <path d="M6 3.5 10.5 8 6 12.5" />
    </svg>
  );
}

/**
 * A card that folds to its heading (#231), as NerdGram's settings and dashboard do. It stays as it was left in this
 * browser. Folded, it says what it is for in one line; its content stays loaded, so its state is always known.
 * The page's address with `#id` opens it and brings it into view.
 */
export function FoldCard({
  id,
  fold,
  title,
  status,
  summary,
  about,
  actions,
  defaultOpen = false,
  className = "",
  children,
}: {
  /** The card's anchor in the address, and what its parts are named after. */
  id: string;
  /** What its open state is kept as. */
  fold: string;
  title: string;
  /** Beside the title: a pill or a count. */
  status?: ReactNode;
  /** One line, while folded. */
  summary?: string;
  /** What the card is for, while open. */
  about?: ReactNode;
  /** The card's buttons, while open. */
  actions?: ReactNode;
  defaultOpen?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const open = useOpen(fold, defaultOpen);
  const ref = useRef<HTMLElement>(null);
  const { hash, key } = useLocation();
  const asked = hash === `#${id}`;
  useEffect(() => {
    if (asked) setOpen(fold, true);
  }, [asked, key, fold]);
  useEffect(() => {
    const card = ref.current;
    if (!asked || !card) return;
    const show = () => card.scrollIntoView?.({ block: "start" });
    show();
    // The cards above may still be loading, and grow: hold the place for two seconds, or until the reader moves.
    if (typeof ResizeObserver === "undefined" || !card.parentElement) return;
    const watcher = new ResizeObserver(show);
    for (const beside of card.parentElement.children) watcher.observe(beside);
    const moves = ["wheel", "touchstart", "pointerdown", "keydown"];
    const stop = () => {
      watcher.disconnect();
      window.clearTimeout(timer);
      for (const move of moves) window.removeEventListener(move, stop);
    };
    const timer = window.setTimeout(stop, 2_000);
    for (const move of moves) window.addEventListener(move, stop, { passive: true });
    return stop;
  }, [asked, key]);
  return (
    <section className={`card fold${open ? "" : " is-folded"}${className ? ` ${className}` : ""}`} id={id} aria-labelledby={`${id}-title`} ref={ref}>
      <div className="card-head">
        <div className="fold-head">
          <div className="fold-line">
            <h2 id={`${id}-title`}>
              <button type="button" className="fold-toggle" aria-expanded={open} aria-controls={`${id}-body`} onClick={() => setOpen(fold, !open)}>
                <Chevron />
                {title}
              </button>
            </h2>
            {status}
          </div>
          {open ? about ? <p className="muted small">{about}</p> : null : summary ? <p className="muted small">{summary}</p> : null}
        </div>
        {actions && open ? <div className="row fold-actions">{actions}</div> : null}
      </div>
      <div id={`${id}-body`} hidden={!open}>
        {children}
      </div>
    </section>
  );
}

/** Whether something is on, beside a card's title. */
export function OnOff({ on, words }: { on: boolean; words?: string }) {
  return (
    <span className={`pill${on ? " pill-ok" : ""}`}>
      <span className="dot" aria-hidden="true" />
      {words ?? (on ? "On" : "Off")}
    </span>
  );
}

/** How many a list holds, beside its card's title, and what a folded card must not hide: one that is off, or failed last time. */
export function ListStatus({ items }: { items: readonly { enabled: boolean; failed: boolean }[] | undefined }) {
  if (!items) return null;
  if (items.length === 0) return <span className="pill">None yet</span>;
  const off = items.filter((item) => !item.enabled).length;
  const failed = items.filter((item) => item.enabled && item.failed).length;
  return (
    <>
      <span className="nav-count">{items.length}</span>
      {failed ? <span className="pill pill-bad">{failed} failed</span> : null}
      {off ? <span className="pill">{off} off</span> : null}
    </>
  );
}
