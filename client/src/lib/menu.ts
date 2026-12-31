import type { NavIconName } from "../components/NavIcon";
import { slaveHasPage } from "./cluster";
import type { NodeRole } from "./types";

// What the menu holds (#231), for whom, and on which node.

export type MenuItem = { to: string; label: string; icon: NavIconName; admin?: boolean; /** Only with a NerdGram connection (#257). */ nerdgram?: boolean; count?: "devices" | "networks" | "scans" };
export type MenuSection = { id: string; title: string; items: MenuItem[] };

const SECTIONS: MenuSection[] = [
  {
    id: "workspace",
    title: "Workspace",
    items: [
      { to: "/dashboard", label: "Dashboard", icon: "dashboard" },
      { to: "/devices", label: "Devices", icon: "devices", count: "devices" },
      { to: "/map", label: "Map", icon: "map" },
      { to: "/subnets", label: "Subnets & VLANs", icon: "subnets" },
      { to: "/configurations", label: "Configurations", icon: "configurations" },
      { to: "/changes", label: "Changes", icon: "changes" },
      { to: "/checks", label: "Checks", icon: "checks", nerdgram: true },
    ],
  },
  {
    id: "discovery",
    title: "Discovery",
    items: [
      { to: "/networks", label: "Networks", icon: "networks", count: "networks" },
      { to: "/scans", label: "Scans", icon: "scans", count: "scans" },
      { to: "/credentials", label: "Credentials", icon: "credentials" },
      { to: "/mibs", label: "MIBs & vendors", icon: "mibs" },
    ],
  },
  {
    id: "cryptography",
    title: "Cryptography",
    items: [
      { to: "/crypto", label: "Crypto inventory", icon: "crypto" },
      { to: "/cbom", label: "CBOM", icon: "cbom" },
    ],
  },
];

/** The settings area: tabs over these pages, behind Settings at the foot of the menu. */
const SETTINGS: MenuItem[] = [
  { to: "/settings", label: "Settings & outputs", icon: "settings", admin: true },
  { to: "/cluster", label: "Cluster", icon: "cluster" },
  { to: "/users", label: "Users", icon: "users", admin: true },
  { to: "/tokens", label: "API tokens", icon: "tokens", admin: true },
  { to: "/audit", label: "Audit log", icon: "audit", admin: true },
];

/** The settings pages this person may open here. */
export function settingsPages(isAdmin: boolean): MenuItem[] {
  return SETTINGS.filter((item) => isAdmin || !item.admin);
}

/** The menu's sections. A slave (#162) holds no inventory: its menu is the settings pages it does have. */
export function menuSections(role: NodeRole | null, isAdmin: boolean, nerdgram: boolean): MenuSection[] {
  if (role === "slave") return [{ id: "slave", title: "This slave", items: settingsPages(isAdmin).filter((item) => slaveHasPage(item.to)) }];
  return SECTIONS.map((section) => ({ ...section, items: section.items.filter((item) => nerdgram || !item.nerdgram) }));
}

/**
 * The link at the foot of the menu: Settings, or for whoever has one settings page only, that page.
 * On a slave they are in the menu itself.
 */
export function settingsLink(role: NodeRole | null, isAdmin: boolean): MenuItem | null {
  if (role === "slave") return null;
  const pages = settingsPages(isAdmin);
  return pages.length > 1 ? { ...pages[0]!, label: "Settings" } : (pages[0] ?? null);
}

export const inSettings = (path: string): boolean => SETTINGS.some((item) => path === item.to) || path.startsWith("/cluster/");
