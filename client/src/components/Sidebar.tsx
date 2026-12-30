import { useState, type FormEvent } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router-dom";
import { get } from "../lib/api";
import { ROLE_NAMES } from "../lib/roles";
import { setOpen, useOpen } from "../lib/fold";
import { initials } from "../lib/format";
import { inSettings, menuSections, settingsLink, type MenuItem, type MenuSection } from "../lib/menu";
import { useSession } from "../lib/session";
import type { Dashboard, User } from "../lib/types";
import { useLoad } from "../lib/useLoad";
import { AppearanceToggle } from "./AppearanceToggle";
import { Brand } from "./Brand";
import { Chevron } from "./FoldCard";
import { NavIcon } from "./NavIcon";

const COUNTS_MS = 30_000;

/** What the menu holds, from the brand to Sign out. The shell gives it its place: a column, or on a phone a drawer. */
export function Sidebar({ user, onClose }: { user: User; onClose?: () => void }) {
  const { isAdmin, nodeRole, signOut } = useSession();
  const { pathname } = useLocation();
  const slave = nodeRole === "slave";
  // Asked again on every page, so a network just added counts at once.
  const { data } = useLoad(() => (slave ? Promise.resolve(undefined) : get<Dashboard>("/dashboard")), [slave, pathname], COUNTS_MS);
  const counts = data ? { devices: data.devices.total, networks: data.networks, scans: data.activeScans } : null;
  const settings = settingsLink(nodeRole, isAdmin);
  const name = [user.firstName, user.lastName].filter(Boolean).join(" ") || user.username;
  return (
    <>
      <div className="sidebar-head">
        <Brand to="/dashboard" />
        {onClose ? (
          <button type="button" className="btn btn-ghost btn-small" aria-label="Close menu" onClick={onClose}>
            ✕
          </button>
        ) : null}
      </div>
      <div className="sidebar-scroll">
        {slave ? null : <FindDevice />}
        <nav className="nav" aria-label="Main">
          {menuSections(nodeRole, isAdmin, (data?.consumers.length ?? 0) > 0).map((section) => (
            <NavSection key={section.id} section={section} counts={counts} />
          ))}
        </nav>
      </div>
      <div className="sidebar-foot">
        <AppearanceToggle />
        <nav className="foot-links" aria-label="Settings and account">
          {settings ? (
            <Link to={settings.to} aria-current={inSettings(pathname) ? "page" : undefined}>
              <NavIcon name={settings.icon} />
              <span className="foot-label">{settings.label}</span>
            </Link>
          ) : null}
          <NavLink to="/profile" title={`Your profile: ${user.username}, ${ROLE_NAMES[user.role].toLowerCase()}`}>
            <span className="avatar" aria-hidden="true">
              {initials(user.firstName, user.lastName, user.username)}
            </span>
            <span className="foot-label">{name}</span>
          </NavLink>
          <button type="button" onClick={() => void signOut()}>
            <NavIcon name="signOut" />
            <span className="foot-label">Sign out</span>
          </button>
        </nav>
      </div>
    </>
  );
}

type Counts = Record<NonNullable<MenuItem["count"]>, number> | null;

/** A section of the menu. Its chevron turns the names into a row of icons, and back. */
function NavSection({ section, counts }: { section: MenuSection; counts: Counts }) {
  const names = useOpen(`menu.${section.id}`, true);
  const titleId = `menu-${section.id}`;
  return (
    <div className={`nav-section${names ? "" : " is-icons"}`} role="group" aria-labelledby={titleId}>
      <div className="nav-heading">
        <span id={titleId}>{section.title}</span>
        <button
          type="button"
          className="nav-fold"
          aria-expanded={names}
          aria-label={`${section.title} names`}
          title={names ? "Show icons only" : "Show names"}
          onClick={() => setOpen(`menu.${section.id}`, !names)}
        >
          <Chevron />
        </button>
      </div>
      <div className="nav-links">
        {section.items.map((item) => (
          <NavLink key={item.to} to={item.to} title={names ? undefined : item.label}>
            <NavIcon name={item.icon} />
            <span className="nav-label">{item.label}</span>
            <NavCount item={item} counts={counts} />
          </NavLink>
        ))}
      </div>
    </div>
  );
}

/** How many there are, at the end of a row. For the eye only: the page itself says it in words. */
function NavCount({ item, counts }: { item: MenuItem; counts: Counts }) {
  const count = item.count ? counts?.[item.count] : undefined;
  if (count === undefined || (item.count === "scans" && count === 0)) return null;
  return (
    <span className={`nav-count${item.count === "scans" ? " is-live" : ""}`} aria-hidden="true" title={item.count === "scans" ? `${count} running` : undefined}>
      {count.toLocaleString()}
    </span>
  );
}

/** From any page to the devices that match. */
function FindDevice() {
  const [text, setText] = useState("");
  const navigate = useNavigate();
  const find = (event: FormEvent) => {
    event.preventDefault();
    const search = text.trim();
    navigate(search ? `/devices?${new URLSearchParams({ search }).toString()}` : "/devices");
    setText("");
  };
  return (
    <form role="search" className="nav-search" onSubmit={find}>
      <NavIcon name="search" />
      <input className="input" type="search" aria-label="Find a device" placeholder="Find a device" value={text} maxLength={200} onChange={(event) => setText(event.target.value)} />
    </form>
  );
}
