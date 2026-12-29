import { useSearchParams } from "react-router-dom";

export type ParamChanges = Record<string, string | undefined>;

/**
 * The address's query as a page's state, so that any view of the page can be linked to. `update` sets or clears some of
 * it and goes back to the first page of a list. `open` starts afresh on another tab, but for the parameters in `keep`.
 */
export function useAddress(keep: readonly string[]) {
  const [params, setParams] = useSearchParams();
  // Both start from the address as it is now, not from `params`: a handler can run before React Router renders the last change.
  const update = (changes: ParamChanges) => {
    const next = new URLSearchParams(window.location.search);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    if (!("page" in changes)) next.delete("page");
    setParams(next, { replace: true });
  };
  const open = (tab: string | undefined) => {
    const current = new URLSearchParams(window.location.search);
    const next = new URLSearchParams();
    for (const key of keep) {
      const value = current.get(key);
      if (value) next.set(key, value);
    }
    if (tab) next.set("tab", tab);
    setParams(next, { replace: true });
  };
  return { params, update, open };
}
