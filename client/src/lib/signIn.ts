import { ApiError } from "./api";

/**
 * Whether a failed code step ends the sign-in, so the page asks for the
 * username and password again: only when the server says the sign-in is over
 * (it expired, or too many wrong codes). A wrong code, or the per-address
 * limit ("Wait a minute and try again."), keeps the code step.
 */
export function codeStepEnded(error: unknown): boolean {
  return error instanceof ApiError && error.code === "unauthorized";
}

/** The warning for a sign-in that leaves few recovery codes; '' when there are enough. */
export function recoveryWarning(left: number): string {
  if (left > 3) return "";
  if (left === 0) return "You have no recovery codes left. Your profile says how to get a new set.";
  return `You have ${left} recovery code${left === 1 ? "" : "s"} left. Your profile says how to get a new set.`;
}

const KEY = "nerdpoll.signInNotice";
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/**
 * Keep a notice for the first page after sign-in: signing in moves to another
 * page at once, so a notice on the sign-in page itself is never seen.
 */
export function keepSignInNotice(text: string, store: Store | undefined = safeSession()): void {
  if (!store) return;
  try {
    if (text) store.setItem(KEY, text);
    else store.removeItem(KEY);
  } catch {
    // Storage can be full or blocked; the profile still shows the count.
  }
}

/** The kept notice, once: it is removed as it is read. */
export function takeSignInNotice(store: Store | undefined = safeSession()): string {
  if (!store) return "";
  try {
    const text = store.getItem(KEY) ?? "";
    store.removeItem(KEY);
    return text;
  } catch {
    return "";
  }
}

function safeSession(): Store | undefined {
  try {
    return typeof sessionStorage === "undefined" ? undefined : sessionStorage;
  } catch {
    return undefined;
  }
}
