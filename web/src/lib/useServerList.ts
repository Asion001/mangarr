// Lists the server filters, sorts and pages: the queue, the recycle bin,
// history, wanted and the library.
import { useEffect, useMemo, useState } from "react";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { serverQuery, type FilterField } from "./listQuery";
import { chunk, type ListSource, type ListView, type RowKey } from "./listView";
import { useListParam } from "./urlState";

export type ServerPage<T> = { items: T[] | null; total: number; /** all is how many there are without the search */ all?: number };
export type ServerSearch = { q?: string; sort?: string };

/** useSettled is value once it has stopped changing for a moment. */
export function useSettled(value: string, wait = 250) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (value === settled) return;
    const timer = setTimeout(() => setSettled(value), wait);
    return () => clearTimeout(timer);
  }, [value, settled, wait]);
  return settled;
}

/** useServerText is a list's search text as the server reads it, a moment after typing stops. */
export const useServerText = <T,>(text: string, filters: readonly FilterField<T>[]) => useSettled(serverQuery(text, filters as unknown as FilterField<never>[]));

/**
 * useServerList feeds a DataList from an endpoint. Its own query key starts
 * with queryKey, so refreshing that refreshes the list. The names of columns
 * and groupings are the ones the server sorts by.
 */
export function useServerList<T, P extends ServerPage<T> = ServerPage<T>>(view: ListView<T>, { queryKey, load, keys, filters = [], found, enabled = true }: {
  queryKey: readonly unknown[];
  load: (search: ServerSearch & { page: number; pageSize: number }) => Promise<P>;
  keys: (search: ServerSearch) => Promise<RowKey[]>;
  filters?: FilterField<T>[];
  /** found is how many rows the search finds when the page holds only one title's */
  found?: number;
  enabled?: boolean;
}): ListSource<T> & { search: ServerSearch; first?: P } {
  const text = useServerText(view.text, filters);
  const sort = [...view.rowGroups.map((g) => (g.desc ? "-" : "") + g.id), view.sort].filter(Boolean).join(",");
  const search: ServerSearch = { q: text || undefined, sort: sort || undefined };
  const key = [...queryKey, "list", search];
  const { pageSize } = view;
  const paged = useQuery({
    queryKey: [...key, view.page, pageSize],
    queryFn: () => load({ ...search, page: view.page, pageSize }),
    placeholderData: keepPreviousData,
    enabled: enabled && !view.endless,
  });
  const endless = useInfiniteQuery({
    queryKey: [...key, "endless"],
    queryFn: ({ pageParam }) => load({ ...search, page: pageParam, pageSize: chunk }),
    initialPageParam: 1,
    getNextPageParam: (last, all) => (all.length * chunk < last.total && last.items?.length ? all.length + 1 : undefined),
    placeholderData: keepPreviousData,
    enabled: enabled && view.endless,
  });
  const rows = useMemo(() => (view.endless ? endless.data?.pages.flatMap((p) => p.items ?? []) : paged.data?.items) ?? [], [view.endless, endless.data, paged.data]);
  const first = view.endless ? endless.data?.pages[0] : paged.data;
  const from = view.endless ? endless : paged;
  const own = first?.total ?? 0;
  // a page past the end, when rows went away meanwhile
  const last = Math.max(1, Math.ceil(own / pageSize));
  useEffect(() => {
    if (!view.endless && paged.data && !paged.isPlaceholderData && view.page > last) view.setPage(last);
  });
  return {
    rows,
    found: found ?? own,
    total: Math.max(first?.all ?? own, found ?? own),
    loading: !enabled || from.isLoading,
    error: from.data ? undefined : from.error,
    pageSize,
    more: view.endless && endless.hasNextPage ? () => void (endless.isFetchingNextPage || endless.fetchNextPage()) : undefined,
    keys: () => keys({ q: search.q }),
    search,
    first,
  };
}

/**
 * useCurrentTitle is the title open beside the list of titles. It is kept in
 * the address, so Back returns to the titles on a phone; a computer always
 * shows one, the first to begin with.
 */
export function useCurrentTitle(view: { phone: boolean; titlesLeft: boolean }, ids: readonly string[] | undefined): [string, (id: string) => void] {
  const [picked, choose] = useListParam("title");
  if (!view.titlesLeft) return ["", choose];
  if (view.phone) return [picked, choose];
  return [ids && !ids.includes(picked) ? ids[0] ?? "" : picked, choose];
}
