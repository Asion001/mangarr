// What the library can be sorted by. The server does the sorting
// (internal/api/series_search.go and series_sorts.go).
import type { SeriesSearchQuery } from "../../api/queries";
import { t } from "../../lib/i18n/core";

export type Sort = NonNullable<SeriesSearchQuery["sort"]>;
export type Order = "asc" | "desc";

/** sorts are the ones the sort menu offers; a table's columns sort by the others too. */
export const sorts: readonly Sort[] = ["title", "added", "latest", "missing", "progress", "chapters", "size", "read", "year", "rating", "status", "requested"];

const ascendingSorts = new Set<Sort>(["title", "status", "kind", "library", "profile"]);
/** sortOrder is the order asked for, or the sort's own: the biggest or newest first, names from A (as the server does). */
export const sortOrder = (sort: Sort, order: string): Order => (order === "asc" || order === "desc" ? order : ascendingSorts.has(sort) ? "asc" : "desc");

export function sortLabel(sort: Sort): string {
  const labels: Record<Sort, string> = {
    title: t("Title"),
    added: t("Recently added"),
    latest: t("Latest chapter"),
    missing: t("Missing chapters"),
    progress: t("Downloaded %"),
    chapters: t("Chapters"),
    size: t("Size"),
    read: t("Recently read"),
    year: t("Year"),
    status: t("Status"),
    requested: t("Requested on"),
    rating: t("Rating"),
    readChapters: t("Read"),
    inProgress: t("In progress"),
    votes: t("Votes"),
    sources: t("Sources"),
    totalChapters: t("Chapters in total"),
    cleaned: t("Cleaned up"),
    spaceSaved: t("Space saved"),
    refreshed: t("Details refreshed"),
    kind: t("Kind"),
    library: t("Library"),
    profile: t("Profile"),
    following: t("Following"),
  };
  return labels[sort];
}

// columns whose name isn't the server's name for sorting by them
const sortOf: Record<string, Sort> = {
  chapters: "progress", count: "chapters", lastRead: "read", read: "readChapters", reading: "inProgress",
  root: "library", total: "totalChapters", saved: "spaceSaved",
};
const columnOf = Object.fromEntries(Object.entries(sortOf).map(([column, sort]) => [sort, column])) as Partial<Record<Sort, string>>;

/** viewSort is a sort as a list view keeps it: the column, with "-" for descending. */
export const viewSort = (sort: Sort, order: Order | "") => (sortOrder(sort, order) === "desc" ? "-" : "") + (columnOf[sort] ?? sort);

/** serverSort reads it back. */
export function serverSort(saved: string): { sort: Sort; order: Order } {
  const id = saved.replace(/^-/, "") || "title";
  return { sort: sortOf[id] ?? (id as Sort), order: saved.startsWith("-") ? "desc" : "asc" };
}
