import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/**
 * A short explanation beside a word (#226). It opens by pointer, by touch, and
 * by keyboard, stays while the pointer is on it, and Escape closes it without
 * closing the dialog it stands in.
 */
export function InfoTip({ about, children }: { /** The word it explains. */ about: string; children: string }) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [pinned, setPinned] = useState(false);
  const open = hovered || focused || pinned;
  const button = useRef<HTMLButtonElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  const leaving = useRef(0);
  const id = useId();
  const close = () => {
    window.clearTimeout(leaving.current);
    setHovered(false);
    setFocused(false);
    setPinned(false);
  };
  // The pointer may cross the gap between the button and the text.
  const leave = () => {
    window.clearTimeout(leaving.current);
    leaving.current = window.setTimeout(() => setHovered(false), 150);
  };
  const enter = (event: { pointerType: string }) => {
    window.clearTimeout(leaving.current);
    if (event.pointerType === "mouse") setHovered(true);
  };
  useEffect(() => () => window.clearTimeout(leaving.current), []);
  // Under the button, or above it when there is no room, and never past the side of the screen.
  useLayoutEffect(() => {
    if (!open || !button.current || !tip.current) return;
    const at = button.current.getBoundingClientRect();
    const box = tip.current.getBoundingClientRect();
    const margin = 8;
    const left = Math.max(margin, Math.min(at.left + at.width / 2 - box.width / 2, document.documentElement.clientWidth - box.width - margin));
    const below = at.bottom + margin + box.height <= window.innerHeight;
    tip.current.style.left = `${left}px`;
    tip.current.style.top = `${below ? at.bottom + margin : Math.max(margin, at.top - margin - box.height)}px`;
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      close();
    };
    const outside = (event: PointerEvent) => {
      if (!button.current?.contains(event.target as Node) && !tip.current?.contains(event.target as Node)) close();
    };
    // Its place is fixed: once what it belongs to moves, it goes.
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);
  return (
    <>
      <button
        type="button"
        ref={button}
        className="info-tip"
        aria-label={`What is this: ${about}`}
        aria-describedby={open ? id : undefined}
        onPointerEnter={enter}
        onPointerLeave={leave}
        onFocus={(event) => event.currentTarget.matches(":focus-visible") && setFocused(true)}
        onBlur={close}
        onClick={() => setPinned(true)}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <circle cx="8" cy="8" r="6.4" />
          <path d="M8 7.4v3.7M8 4.9v.1" strokeWidth="1.8" />
        </svg>
      </button>
      {open
        ? createPortal(
            <span role="tooltip" id={id} ref={tip} className="info-tip-text" onPointerEnter={enter} onPointerLeave={leave}>
              {children}
            </span>,
            document.body,
          )
        : null}
    </>
  );
}
