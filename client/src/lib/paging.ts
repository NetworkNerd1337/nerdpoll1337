import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";

// Pagination (#103): every list pages the same way, with these settings.

/** Every list's page sizes: 10 to 100 in steps of 10. */
export const PAGE_SIZES = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
/** Every list starts at 10 a page. */
export const DEFAULT_PAGE_SIZE = 10;

/** A page size from the address or a caller: one of PAGE_SIZES, else the default. */
export function pageSizeOf(value: string | number | null | undefined): number {
  const size = Number(value);
  return PAGE_SIZES.includes(size) ? size : DEFAULT_PAGE_SIZE;
}

/** A page number from the address: a whole number from 1, else 1. */
export function pageOf(value: string | number | null | undefined): number {
  const page = Number(value);
  return Number.isInteger(page) && page >= 1 ? page : 1;
}

/** How many pages `total` rows fill, at least 1. */
export function pageCount(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(total / pageSize));
}

/**
 * The page numbers to show: the first, the last, and those around the current page, with a gap where pages are
 * left out. Never more than 9 entries, so the control keeps its width as you page.
 */
export function pageNumbers(page: number, pages: number): (number | "gap")[] {
  if (pages <= 7) return Array.from({ length: pages }, (_, index) => index + 1);
  let from = Math.max(2, Math.min(page - 2, pages - 5));
  let to = Math.min(pages - 1, Math.max(page + 2, 6));
  // A gap stands for two pages or more: one page alone is shown in its place.
  if (from === 3) from = 2;
  if (to === pages - 2) to = pages - 1;
  const list: (number | "gap")[] = [1];
  if (from > 2) list.push("gap");
  for (let number = from; number <= to; number++) list.push(number);
  if (to < pages - 1) list.push("gap");
  list.push(pages);
  return list;
}

export type PageState = {
  page: number;
  pageSize: number;
  setPage: (page: number) => void;
  /** A new size starts again at page 1. */
  setPageSize: (size: number) => void;
};

/**
 * A list's page and page size. With `key`, they live in the address (`page` and `size`, or `<key>Page` and
 * `<key>Size` for a second list on the page), so a paged view can be bookmarked or shared; without it, in the
 * component, for a table in a card or dialog.
 */
export function usePageState(key?: string): PageState {
  const [params, setParams] = useSearchParams();
  const [local, setLocal] = useState({ page: 1, pageSize: DEFAULT_PAGE_SIZE });
  const names = key === undefined ? null : key ? { page: `${key}Page`, size: `${key}Size` } : { page: "page", size: "size" };
  const page = names ? pageOf(params.get(names.page)) : local.page;
  const pageSize = names ? pageSizeOf(params.get(names.size)) : local.pageSize;
  const write = useCallback(
    (next: { page: number; pageSize: number }) => {
      if (!names) {
        setLocal(next);
        return;
      }
      // From the address as it is now: a filter may have changed it in the same event.
      const search = new URLSearchParams(window.location.search);
      if (next.page > 1) search.set(names.page, String(next.page));
      else search.delete(names.page);
      if (next.pageSize !== DEFAULT_PAGE_SIZE) search.set(names.size, String(next.pageSize));
      else search.delete(names.size);
      setParams(search, { replace: true });
    },
    // names follows key alone.
    [key, setParams],
  );
  return {
    page,
    pageSize,
    setPage: (next) => write({ page: next, pageSize }),
    setPageSize: (size) => write({ page: 1, pageSize: pageSizeOf(size) }),
  };
}

/**
 * Keep a list on a page that exists. A change to one of the filters in `resetOn` (compared by value) starts again
 * at page 1; otherwise a page past the end, after rows are deleted or the list shrinks, falls back to the last one.
 * `total` is undefined while the list loads. One effect does both, so a filter that also shortens the list lands on
 * page 1, not on the last page. A page from a bookmarked address stays when the list first shows.
 */
export function useKeepPage(state: PageState, total: number | undefined, resetOn: unknown[] = []): { resetting: boolean } {
  const key = JSON.stringify(resetOn);
  const seen = useRef(key);
  const pages = total === undefined ? undefined : pageCount(total, state.pageSize);
  useEffect(() => {
    if (seen.current !== key) {
      seen.current = key;
      if (state.page !== 1) state.setPage(1);
      return;
    }
    if (pages !== undefined && state.page > pages) state.setPage(pages);
    // Only when the filters, the number of pages, or the page change: setPage is new on every render.
  }, [key, pages, state.page]);
  return { resetting: seen.current !== key };
}

/**
 * A whole list, paged in the browser: the rows of this page, and the state for its Pager. `resetOn` are the filters
 * that narrow `items`: a change to one starts again at page 1.
 */
export function usePaged<T>(items: readonly T[] | undefined, key?: string, resetOn: unknown[] = []): { shown: T[]; total: number; state: PageState } {
  const state = usePageState(key);
  const total = items?.length ?? 0;
  const { resetting } = useKeepPage(state, items ? total : undefined, resetOn);
  const page = resetting ? 1 : Math.min(state.page, pageCount(total, state.pageSize));
  const shown = useMemo(() => (items ?? []).slice((page - 1) * state.pageSize, page * state.pageSize), [items, page, state.pageSize]);
  return { shown, total, state: { ...state, page } };
}
