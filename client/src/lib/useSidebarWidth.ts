import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { NARROW, SIDEBAR_DEFAULT, clampSidebarWidth, readSidebarWidth, sidebarBounds, widthForKey, writeSidebarWidth } from "./sidebarWidth";

/** Whether the window is narrow enough for the sidebar to be a drawer. */
export function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => window.matchMedia(NARROW).matches);
  useEffect(() => {
    const media = window.matchMedia(NARROW);
    const follow = () => setNarrow(media.matches);
    follow();
    media.addEventListener("change", follow);
    return () => media.removeEventListener("change", follow);
  }, []);
  return narrow;
}

/** The sidebar's width, and what its divider needs to change it by mouse, touch, and keyboard. */
export function useSidebarWidth() {
  // The width that was asked for. A small window shows less of it, and a larger one gives it back.
  const wanted = useRef(readSidebarWidth());
  const [width, setWidth] = useState(() => clampSidebarWidth(wanted.current, window.innerWidth));
  const [bounds, setBounds] = useState(() => sidebarBounds(window.innerWidth));
  const [dragging, setDragging] = useState(false);
  const start = useRef<{ x: number; width: number } | null>(null);

  useEffect(() => {
    const fit = () => {
      setBounds(sidebarBounds(window.innerWidth));
      setWidth(clampSidebarWidth(wanted.current, window.innerWidth));
    };
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);
  // The pointer leaves the thin divider while it drags: the whole page shows what is going on.
  useEffect(() => {
    document.body.classList.toggle("is-col-resizing", dragging);
    return () => document.body.classList.remove("is-col-resizing");
  }, [dragging]);

  const choose = useCallback((next: number) => {
    const fitting = clampSidebarWidth(next, window.innerWidth);
    wanted.current = fitting;
    setWidth(fitting);
    return fitting;
  }, []);
  const reset = useCallback(() => writeSidebarWidth(choose(SIDEBAR_DEFAULT)), [choose]);

  const onKeyDown = (event: KeyboardEvent) => {
    const next = widthForKey(event.key, event.shiftKey, width, window.innerWidth);
    if (next === null) return;
    event.preventDefault();
    writeSidebarWidth(choose(next));
  };
  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    start.current = { x: event.clientX, width };
    setDragging(true);
  };
  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    if (start.current) choose(start.current.width + event.clientX - start.current.x);
  };
  const finish = () => {
    if (!start.current) return;
    const moved = start.current.width !== wanted.current;
    start.current = null;
    setDragging(false);
    if (moved) writeSidebarWidth(wanted.current);
  };
  return { width, bounds, dragging, divider: { onKeyDown, onPointerDown, onPointerMove, onPointerUp: finish, onPointerCancel: finish, onLostPointerCapture: finish, onDoubleClick: reset } };
}
