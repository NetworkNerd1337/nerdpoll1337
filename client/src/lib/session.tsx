import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { get, onAuthProblem, post } from "./api";
import type { NodeRole, User } from "./types";

type SessionValue = {
  /** undefined while the first check runs, null when signed out. */
  user: User | null | undefined;
  isAdmin: boolean;
  /** What this NerdPoll is among distributed nodes (#162); null until the server has said. */
  nodeRole: NodeRole | null;
  setUser: (user: User | null) => void;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
};

const SessionContext = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null | undefined>(undefined);

  const [nodeRole, setNodeRole] = useState<NodeRole | null>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await get<{ user: User; node?: { role: NodeRole } }>("/auth/me");
      setNodeRole(res.node?.role ?? "standalone");
      setUser(res.user);
    } catch {
      setUser(null);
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
      setUser(null);
    }
  }, []);

  const value = useMemo(() => ({ user, isAdmin: user?.role === "admin", nodeRole, setUser, refresh, signOut }), [user, nodeRole, refresh, signOut]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useSession needs a SessionProvider.");
  return value;
}
