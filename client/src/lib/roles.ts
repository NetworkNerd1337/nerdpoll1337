import type { Role } from "./types";

/** What the interface calls each role, from most to least. To rename one, change it here, in ROLE_WORDS on the server, and in the guides. */
export const ROLE_NAMES: Record<Role, string> = { admin: "Administrator", operator: "Operator", user: "Viewer" };

/** The choices of a role on Users, from least to most, each with what it may do. */
export const ROLE_CHOICES: { role: Role; label: string }[] = [
  { role: "user", label: `${ROLE_NAMES.user} — sees data, no configuration` },
  { role: "operator", label: `${ROLE_NAMES.operator} — sees data, manages MIB files` },
  { role: "admin", label: `${ROLE_NAMES.admin} — every function` },
];

/** Managing MIB files (#285) is for operators too. */
export const mayManageMibs = (role: Role | undefined): boolean => role === "operator" || role === "admin";
