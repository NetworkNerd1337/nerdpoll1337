import type { ReactNode } from "react";

/** Line icons for the menu, drawn in the text color on a 16 by 16 grid, like NerdGram's. */
const ICONS = {
  dashboard: <path d="M2.5 2.5h4.5v5H2.5zM9 2.5h4.5v3H9zM9 7.5h4.5v6H9zM2.5 9.5h4.5v4H2.5z" />,
  devices: <path d="M2 3h12v4H2zM2 9h12v4H2zM4.4 5h.1M4.4 11h.1M7 5h4.5M7 11h4.5" />,
  map: <path d="M6 2.5h4v3H6zM1.8 10.5h4v3h-4zM10.2 10.5h4v3h-4zM8 5.5V8M3.8 10.5V8h8.4v2.5" />,
  subnets: <path d="M2.2 2.5h11.6v3.4H2.2zM2.2 10.1h3.2v3.4H2.2zM6.4 10.1h3.2v3.4H6.4zM10.6 10.1h3.2v3.4h-3.2zM8 5.9v4.2M3.8 10.1V8h8.4v2.1" />,
  configurations: <path d="M3.2 1.8h6.4l3.2 3.2v9.2H3.2zM9.4 2v3.2h3.2M5.4 8h5.2M5.4 10.6h3.4" />,
  changes: <path d="M2.4 6.2A5.8 5.8 0 0 1 13 5M13.6 9.8A5.8 5.8 0 0 1 3 11M13.2 2.2V5h-2.8M2.8 13.8V11h2.8" />,
  checks: <path d="M2.2 4.2l1.3 1.3 2.3-2.6M2.2 11l1.3 1.3 2.3-2.6M8.2 4.5h5.6M8.2 11.3h5.6" />,
  networks: <path d="M8 2a6 6 0 1 1 0 12A6 6 0 0 1 8 2zM2 8h12M8 2c1.9 1.7 2.8 3.7 2.8 6S9.9 12.3 8 14c-1.9-1.7-2.8-3.7-2.8-6S6.1 3.7 8 2z" />,
  scans: <path d="M8 8l4.2-4.2M12.2 3.8A6 6 0 1 0 14 8M10.1 5.9A3 3 0 1 0 11 8M8 8h.1" />,
  credentials: <path d="M5.2 7.4a2.9 2.9 0 1 1 0 5.8 2.9 2.9 0 0 1 0-5.8zM7.3 8.3l5.9-5.8M10.6 5l1.9 1.9M8.9 6.7l1.3 1.3" />,
  mibs: <path d="M8 4c-1.3-1-3.2-1.3-5.5-1.2v9.7c2.3-.1 4.2.2 5.5 1.2 1.3-1 3.2-1.3 5.5-1.2V2.8C11.2 2.7 9.3 3 8 4zM8 4v9.6" />,
  crypto: <path d="M8 1.8l5 1.9v3.8c0 3.1-2 5.5-5 6.7-3-1.2-5-3.6-5-6.7V3.7zM5.8 7.9l1.6 1.6 2.9-3.1" />,
  cbom: <path d="M3.5 2h9v12h-9zM6 5h.1M8 5h2.5M6 8h.1M8 8h2.5M6 11h.1M8 11h2.5" />,
  settings: <path d="M2.5 4.5h5M11 4.5h2.5M9.2 2.8a1.7 1.7 0 1 1 0 3.4 1.7 1.7 0 0 1 0-3.4zM2.5 11.5H5M8.5 11.5h5M6.8 9.8a1.7 1.7 0 1 1 0 3.4 1.7 1.7 0 0 1 0-3.4z" />,
  cluster: <path d="M8 1.8l5.4 3.1v6.2L8 14.2l-5.4-3.1V4.9zM8 8l5.2-3M8 8v6M8 8L2.8 5" />,
  users: <path d="M6 3a2.2 2.2 0 1 1 0 4.4A2.2 2.2 0 0 1 6 3zM2 13c0-2.4 1.7-3.8 4-3.8s4 1.4 4 3.8M10.6 3.3a2.1 2.1 0 0 1 0 3.9M11.8 9.6c1.4.5 2.2 1.7 2.2 3.4" />,
  tokens: <path d="M5 4 1.8 8 5 12M11 4l3.2 4L11 12M9.2 2.8 6.8 13.2" />,
  audit: <path d="M4 3h8v10.5H4zM6 1.8h4V4H6zM6 7h4M6 9.2h4M6 11.4h2.5" />,
  signOut: <path d="M6.5 2.8h-4v10.4h4M6.2 8h7.3M10.8 5.2 13.6 8l-2.8 2.8" />,
  search: <path d="M7 2.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9zM10.3 10.3l3.4 3.4" />,
} satisfies Record<string, ReactNode>;

export type NavIconName = keyof typeof ICONS;

export function NavIcon({ name }: { name: NavIconName }) {
  return (
    <svg className="nav-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      {ICONS[name]}
    </svg>
  );
}
