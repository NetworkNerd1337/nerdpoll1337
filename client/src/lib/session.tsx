import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ApiError, get, onAuthProblem, post } from "./api";
import { forgetPage } from "./returnTo";
import { mayManageMibs } from "./roles";
import type { NodeRole, User } from "./types";

type SessionValue = {
  /** undefined while the first check runs, null when signed out. */
  user: User | null | undefined;
  /** Whether this user may change things here. Nobody may on an HA master (#165), whose data is the master's. */
  isAdmin: boolean;
  /** Whether this user may import and delete MIB files here (#285): an operator or an administrator, and nobody on an HA master. */
  canManageMibs: boolean;
  /** An administrator, on an HA master too: for the Cluster page. */
  isClusterAdmin: boolean;
  /** On a slave or an HA master, the name of the master. */
  masterName: string;
  /** What this NerdPoll is among distributed nodes (#162); null until the server has said. */
  nodeRole: NodeRole | null;
  /** The session ended by itself, not by Sign out (#342): the sign-in page says so. */
  ended: boolean;
  setUser: (user: User | null) => void;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
};

const SessionContext = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null | undefined>(undefined);

  const [nodeRole, setNodeRole] = useState<NodeRole | null>(null);
  const [masterName, setMasterName] = useState("");
  const [ended, setEnded] = useState(false);
  const signedIn = useRef(false);
  useEffect(() => {
    signedIn.current = Boolean(user);
    if (user) setEnded(false);
  }, [user]);

  const refresh = useCallback(async () => {
    try {
      const res = await get<{ user: User; node?: { role: NodeRole; master?: string } }>("/auth/me");
      setNodeRole(res.node?.role ?? "standalone");
      setMasterName(res.node?.master ?? "");
      setUser(res.user);
    } catch (error) {
      // A server that does not answer for a moment has not signed anyone out.
      if (error instanceof ApiError && error.code === "network") setUser((current) => current ?? null);
      else {
        if (signedIn.current) setEnded(true);
        setUser(null);
      }
    }
  }, []);

  useEffect(() => {
    void refresh();
    // A request that finds the session gone, or a forced password change, re-checks who is signed in.
    return onAuthProblem(() => void refresh());
  }, [refresh]);

  // Signing in answers with the user alone, so ask what this node is.
  useEffect(() => {
    if (user && nodeRole === null) void refresh();
  }, [user, nodeRole, refresh]);

  const signOut = useCallback(async () => {
    try {
      await post("/auth/logout");
    } finally {
      forgetPage(true);
      setUser(null);
    }
  }, []);

  const value = useMemo(() => {
    const isClusterAdmin = user?.role === "admin";
    return { user, isAdmin: isClusterAdmin && nodeRole !== "standby", canManageMibs: mayManageMibs(user?.role) && nodeRole !== "standby", isClusterAdmin, nodeRole, masterName, ended, setUser, refresh, signOut };
  }, [user, nodeRole, masterName, ended, refresh, signOut]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useSession needs a SessionProvider.");
  return value;
}
