import { useEffect } from "react";

const APP = "NerdPoll1337";

/** The browser tab's title, as NerdGram writes it: the page first, so tabs side by side can be told apart. */
export const pageTitle = (page: string): string => (page.trim() ? `${page.trim()} · ${APP}` : APP);

/** Name the page in the browser's tab, its bookmarks, and its history. */
export function usePageTitle(page: string): void {
  useEffect(() => {
    document.title = pageTitle(page);
  }, [page]);
}
