import type { operations } from "../../api/schema";
import { rulesOnly } from "../../lib/keptText";
import { joinValues, parseQuery } from "../../lib/listQuery";

export type Shelf = operations["discover-shelf"]["parameters"]["path"]["shelf"];
export type ShelfQuery = NonNullable<operations["discover-shelf"]["parameters"]["query"]>;
export type ShelfSearch = Pick<ShelfQuery, "q" | "sort" | "order">;
export const shelves: readonly Shelf[] = ["recommendations", "recently-updated", "popular"];

/** shelfKeys are every filter a shelf knows. */
export const shelfKeys: Record<Shelf, readonly string[]> = {
  popular: ["language", "source", "added", "library"],
  recommendations: ["status", "genre", "format", "language", "source", "library", "tag", "score", "year", "added"],
  "recently-updated": ["status", "genre", "format", "language", "source", "library", "tag", "score", "year", "added"],
};

/** usualSort is the order a shelf has at first; without one it has an order of its own that no column shows. */
export const usualSort: Record<Shelf, string> = { recommendations: "", "recently-updated": "-updated", popular: "" };

const serverSorts: Record<string, NonNullable<ShelfQuery["sort"]>> = { updated: "recently-updated", added: "newest", title: "title", rating: "rating" };

/** shelfSort is a list's sort ("-updated") as the server is asked for it. */
export function shelfSort(shelf: Shelf, sort: string): Pick<ShelfSearch, "sort" | "order"> {
  const id = (sort || usualSort[shelf]).replace(/^-/, "");
  if (shelf === "popular") return { sort: id === "updated" ? "recently-updated" : "popularity" };
  if (!serverSorts[id]) return { sort: "recommended" };
  const down = (sort || usualSort[shelf]).startsWith("-");
  // names go from A to Z, everything else from the newest or best
  return { sort: serverSorts[id], order: down === (id !== "title") ? undefined : down ? "desc" : "asc" };
}

/**
 * shelfText is what of the search text goes to the server. The sources of
 * popular titles can't be searched without reading them to the end, so words
 * there only look through what is loaded.
 */
export function shelfText(shelf: Shelf, text: string): { sent: string; words: string[] } {
  const keys = shelfKeys[shelf];
  if (shelf !== "popular") return { sent: text, words: [] };
  return { sent: rulesOnly(text, keys), words: parseQuery(text, keys.map((key) => ({ key }))).words.toLowerCase().split(" ").filter(Boolean) };
}

/** oldFilters are the parameters older links filter by. */
export const oldFilters = ["lang", "genre", "tag", "tagId", "format", "status", "source", "inLibrary", "rootFolderId"] as const;

/** oldFilter is the rule such a parameter means now; one the shelf doesn't know is dropped. */
export function oldFilter(shelf: Shelf, name: string, value: string): [string, string[]] {
  const key = { lang: "language", tag: "genre", tagId: "tag", inLibrary: "added", rootFolderId: "library" }[name] ?? name;
  if (!shelfKeys[shelf].includes(key) || (name === "inLibrary" && shelf !== "popular")) return ["", []];
  return [key, joinValues(value ? [name === "inLibrary" ? (value === "true" ? "yes" : "no") : value] : [], false)];
}

// An empty page can still have a continuation after server-side source filtering.
export function nextShelfCursor(page: { nextCursor?: string }): string | undefined {
  return page.nextCursor || undefined;
}
