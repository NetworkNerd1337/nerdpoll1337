import { useEffect, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { initials } from "../lib/format";
import { slaveHasPage } from "../lib/cluster";
import { get } from "../lib/api";
import { expiryNotice } from "../lib/https";
import { useSession } from "../lib/session";
import { takeSignInNotice } from "../lib/signIn";
import type { HttpsStatus } from "../lib/types";
import { AppearanceToggle } from "./AppearanceToggle";
import { Brand } from "./Brand";

type Item = { to: string; label: string; icon: string; admin?: boolean };

const MAIN: Item[] = [
  { to: "/dashboard", label: "Dashboard", icon: "◎" },
  { to: "/devices", label: "Devices", icon: "▦" },
  { to: "/map", label: "Map", icon: "⌖" },
  { to: "/crypto", label: "Crypto inventory", icon: "◈" },
  { to: "/cbom", label: "CBOM", icon: "⛁" },
  { to: "/networks", label: "Networks", icon: "⌗" },
  { to: "/scans", label: "Scans", icon: "↻" },
  { to: "/changes", label: "Changes", icon: "Δ" },
];

const CONFIG: Item[] = [
  { to: "/credentials", label: "Credentials", icon: "⚿" },
  { to: "/mibs", label: "MIBs & vendors", icon: "≣" },
  { to: "/settings", label: "Settings & outputs", icon: "⚙", admin: true },
  { to: "/cluster", label: "Cluster", icon: "⬡" },
  { to: "/users", label: "Users", icon: "☺", admin: true },
  { to: "/tokens", label: "API tokens", icon: "⚷", admin: true },
  { to: "/audit", label: "Audit log", icon: "☰", admin: true },
];

export function Layout() {
  const { user, isAdmin, isClusterAdmin, nodeRole, masterName, refresh, signOut } = useSession();
  const [open, setOpen] = useState(false);
  // A warning the sign-in page kept for the first page after it (few recovery codes left).
  const [notice, setNotice] = useState(() => takeSignInNotice());
  const [expiry, setExpiry] = useState("");
  const location = useLocation();
  // Each node has its own certificate (#218). The pages where it is replaced ask again.
  const onHttpsPage = location.pathname === "/settings" || location.pathname === "/cluster";
  useEffect(() => {
    if (!isClusterAdmin) return;
    get<{ https: HttpsStatus }>("/https").then(
      ({ https }) => setExpiry(expiryNotice(https)),
      () => undefined,
    );
  }, [isClusterAdmin, onHttpsPage]);
  useEffect(() => setOpen(false), [location.pathname]);
  // The master role can move to the other master while pages are open (#165), so each page asks again.
  const paired = nodeRole === "master" || nodeRole === "standby";
  useEffect(() => {
    if (paired) void refresh();
  }, [location.pathname, paired, refresh]);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  if (!user) return null;

  const links = (items: Item[]) =>
    items
      .filter((item) => (!item.admin || isAdmin) && (nodeRole !== "slave" || slaveHasPage(item.to)))
      .map((item) => (
        <NavLink key={item.to} to={item.to}>
          <span className="nav-icon" aria-hidden="true">
            {item.icon}
          </span>
          {item.label}
        </NavLink>
      ));

  return (
    <div className="shell">
      <div className="mobile-bar">
        <Brand to="/dashboard" />
        <button type="button" className="btn btn-small" aria-expanded={open} aria-controls="sidebar" onClick={() => setOpen((value) => !value)}>
          Menu
        </button>
      </div>
      {open && <button type="button" className="sidebar-backdrop" aria-label="Close menu" onClick={() => setOpen(false)} />}
      <aside id="sidebar" className={`sidebar${open ? " open" : ""}`}>
        <Brand to="/dashboard" />
        <nav className="nav" aria-label="Main">
          {links(MAIN)}
          <div className="nav-heading">{nodeRole === "slave" ? "This slave" : "Configuration"}</div>
          {links(CONFIG)}
        </nav>
        <div className="sidebar-foot">
          <NavLink to="/profile" className="user-chip" title="Your profile">
            <span className="avatar" aria-hidden="true">
              {initials(user.firstName, user.lastName, user.username)}
            </span>
            <span className="chip-text">
              <span>{[user.firstName, user.lastName].filter(Boolean).join(" ") || user.username}</span>
              <span className="muted small">
                {user.username} · {user.role === "admin" ? "Administrator" : "Viewer"}
              </span>
            </span>
          </NavLink>
          <div className="spread">
            <AppearanceToggle />
            <button type="button" className="btn btn-small btn-ghost" onClick={() => void signOut()}>
              Sign out
            </button>
          </div>
        </div>
      </aside>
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
        {expiry && !onHttpsPage ? (
          <div className="banner banner-warn" role="status">
            {expiry} <Link to={nodeRole === "slave" || nodeRole === "standby" ? "/cluster#https" : "/settings#https"}>Replace it</Link>
          </div>
        ) : null}
        <Outlet />
      </main>
    </div>
  );
}
