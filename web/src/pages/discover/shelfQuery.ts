import { infiniteQueryOptions, keepPreviousData } from "@tanstack/react-query";
import { api, unwrap } from "../../api/client";
import { nextShelfCursor, type Shelf, type ShelfSearch } from "./shelfState";

export function shelfQueryOptions(shelf: Shelf, search: ShelfSearch, viewer: string) {
  return infiniteQueryOptions({
    queryKey: ["discover", "shelf", viewer, shelf, search],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => unwrap(api.GET("/api/v1/discover/{shelf}", {
      params: { path: { shelf }, query: { ...search, pageSize: 36, cursor: pageParam } },
      signal,
    })),
    getNextPageParam: nextShelfCursor,
    placeholderData: keepPreviousData,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
}
