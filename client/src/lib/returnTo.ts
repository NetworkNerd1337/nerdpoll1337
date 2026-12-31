import { useEffect } from "react";
import { useNavigate } from "react-router-dom";

// The page someone asked for before they signed in (#342), kept in this browser tab until they have. It outlives the way to an identity
// provider and back.

const KEY = "nerdpoll.returnTo";
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Whether the person signed out themselves: then the next sign-in starts at the dashboard. */
let left = false;

function session(): Store | undefined {
  try {
    return typeof sessionStorage === "undefined" ? undefined : sessionStorage;
  } catch {
    return undefined;
  }
}

/** Only a page of NerdPoll itself, never another site's address. */
const isPage = (path: string): boolean => /^\/[^/\\]/.test(path);

/** Keep the page to go on to after the next sign-in. */
export function rememberPage(path: string, store: Store | undefined = session()): void {
  if (left || !isPage(path)) return;
  try {
    store?.setItem(KEY, path);
  } catch {
    // Storage can be full or blocked; sign-in then opens the dashboard.
  }
}

/** The page kept, or "" for none. */
export function rememberedPage(store: Store | undefined = session()): string {
  try {
    const path = store?.getItem(KEY) ?? "";
    return isPage(path) ? path : "";
  } catch {
    return "";
  }
}

/** Forget the page: it was opened, or (signedOut) its reader signed out. */
export function forgetPage(signedOut = false, store: Store | undefined = session()): void {
  left = signedOut;
  try {
    store?.removeItem(KEY);
  } catch {
    // Nothing was kept.
  }
}

/** To the sign-in page, keeping the page that was asked for. */
export function SignInFirst({ path }: { path: string }) {
  const navigate = useNavigate();
  useEffect(() => {
    rememberPage(path);
    void navigate("/", { replace: true });
  }, [path, navigate]);
  return null;
}
