import { useSyncExternalStore } from "react";

// What is open and what is folded (#231): the settings cards, the dashboard's sections, and the sidebar's sections.
// One small store, so "Expand all" reaches every card, and this browser remembers each.

export const FOLD_KEY = "nerdpoll.open";

let held: Record<string, boolean> | undefined;
const listeners = new Set<() => void>();

function read(): Record<string, boolean> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(FOLD_KEY) ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean"));
  } catch {
    return {};
  }
}

const state = () => (held ??= read());

/** Whether `id` is open: as it was left, or `byDefault` when nobody touched it. */
export function isOpen(id: string, byDefault: boolean): boolean {
  return state()[id] ?? byDefault;
}

/** Open or fold one or several at once. */
export function setOpen(ids: string | readonly string[], open: boolean): void {
  const next = { ...state() };
  for (const id of typeof ids === "string" ? [ids] : ids) next[id] = open;
  held = next;
  try {
    localStorage.setItem(FOLD_KEY, JSON.stringify(next));
  } catch {
    // Storage can be blocked. It still counts until the page is loaded again.
  }
  for (const listener of listeners) listener();
}

/** Read the browser's storage again: for tests. */
export function forgetFolds(): void {
  held = undefined;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useOpen(id: string, byDefault: boolean): boolean {
  return useSyncExternalStore(
    subscribe,
    () => isOpen(id, byDefault),
    () => byDefault,
  );
}
