import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { inSettings, settingsPages } from "../lib/menu";
import { useSession } from "../lib/session";
import { takeSignInNotice } from "../lib/signIn";
import { useNarrow, useSidebarWidth } from "../lib/useSidebarWidth";
import { Brand } from "./Brand";
import { ExpiryToast } from "./ExpiryToast";
import { Sidebar } from "./Sidebar";
import { SidebarDivider } from "./SidebarDivider";

const REACHABLE = "a[href], button:not([disabled]), input:not([disabled])";

export function Layout() {
  const { user, isAdmin, isClusterAdmin, nodeRole, masterName, refresh } = useSession();
  const [open, setOpen] = useState(false);
  const narrow = useNarrow();
  const sidebar = useSidebarWidth();
  const drawer = useRef<HTMLElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  // A warning the sign-in page kept for the first page after it (few recovery codes left).
  const [notice, setNotice] = useState(() => takeSignInNotice());
  const location = useLocation();
  // Each node has its own certificate (#218). A slave has no dashboard, so its warning is on the page it does have.
  const warnsHere = isClusterAdmin && location.pathname === (nodeRole === "slave" ? "/cluster" : "/dashboard");
  // The master role can move to the other master while pages are open (#165), so each page asks again.
  const paired = nodeRole === "master" || nodeRole === "standby";
  useEffect(() => {
    if (paired) void refresh();
  }, [location.pathname, paired, refresh]);

  // The drawer (#233): focus goes in when it opens, and back to Menu when it closes.
  const isDrawer = narrow && open;
  const wasDrawer = useRef(false);
  useEffect(() => setOpen(false), [location.key, narrow]);
  useEffect(() => {
    if (isDrawer) drawer.current?.querySelector<HTMLElement>(REACHABLE.replace("a[href], ", ""))?.focus();
    else if (wasDrawer.current) toggle.current?.focus();
    wasDrawer.current = isDrawer;
  }, [isDrawer]);
  const close = useCallback(() => setOpen(false), []);
  const onDrawerKey = (event: KeyboardEvent) => {
    if (!isDrawer) return;
    if (event.key === "Escape") return close();
    if (event.key !== "Tab") return;
    const items = [...(drawer.current?.querySelectorAll<HTMLElement>(REACHABLE) ?? [])];
    const edge = event.shiftKey ? items[0] : items.at(-1);
    if (document.activeElement !== edge) return;
    event.preventDefault();
    (event.shiftKey ? items.at(-1) : items[0])?.focus();
  };
  if (!user) return null;

  const pages = settingsPages(isAdmin);
  return (
    <div className="shell" style={{ "--sidebar-width": `${sidebar.width}px` } as CSSProperties}>
      <div className="mobile-bar">
        <Brand to="/dashboard" />
        <button type="button" className="btn btn-small" ref={toggle} aria-expanded={open} aria-controls="sidebar" onClick={() => setOpen((value) => !value)}>
          Menu
        </button>
      </div>
      {isDrawer ? <div className="sidebar-backdrop" onClick={close} /> : null}
      <aside
        id="sidebar"
        className={`sidebar${isDrawer ? " open" : ""}`}
        ref={drawer}
        inert={narrow && !open}
        role={isDrawer ? "dialog" : undefined}
        aria-modal={isDrawer || undefined}
        aria-label={isDrawer ? "Menu" : undefined}
        onKeyDown={onDrawerKey}
      >
        <Sidebar user={user} onClose={narrow ? close : undefined} />
      </aside>
      {narrow ? null : <SidebarDivider {...sidebar} />}
      <main className="main" id="main">
        {nodeRole === "standby" ? (
          <p className="standby-note" role="note">
            <span className="pill pill-accent">HA master</span>
            <span>
              This is a copy of {masterName || "the master"}, to look at. Make changes on the master. <Link to="/cluster">Cluster</Link>
            </span>
          </p>
        ) : null}
        {notice ? (
          <div className="banner banner-warn sign-in-notice" role="status">
            <span>
              {notice} <Link to="/profile" onClick={() => setNotice("")}>Open your profile</Link>
            </span>
            <button type="button" className="btn btn-small btn-ghost" onClick={() => setNotice("")}>
              Dismiss
            </button>
          </div>
        ) : null}
        {nodeRole !== "slave" && inSettings(location.pathname) && pages.length > 1 ? (
          <nav className="tabs area-tabs" aria-label="Settings pages">
            {pages.map((page) => (
              <NavLink key={page.to} to={page.to} className={({ isActive }) => `tab${isActive ? " active" : ""}`}>
                {page.label}
              </NavLink>
            ))}
          </nav>
        ) : null}
        <Outlet />
      </main>
      {warnsHere ? <ExpiryToast to={nodeRole === "slave" || nodeRole === "standby" ? "/cluster#https" : "/settings#https"} /> : null}
    </div>
  );
}
