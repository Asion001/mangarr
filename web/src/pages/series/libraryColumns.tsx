// What the library can show, sort and group its titles by. The server does
// the sorting and grouping (internal/api/series_search.go).
import type { Series } from "../../api/client";
import { bytes, date, languageName, relative } from "../../lib/format";
import { genreName } from "../../lib/genres";
import { t } from "../../lib/i18n/core";
import type { Column, Grouping } from "../../lib/listSort";
import { seriesStatus } from "../../lib/names";
import { sortOrder, type Order, type Sort } from "./LibraryTable";
import { outOf10 } from "./Ratings";

const none = "";

export function libraryColumns(requests: boolean, library: (id: number) => string): Column<Series>[] {
  const all: Column<Series>[] = [
    { id: "title", label: t("Title"), text: (s) => s.displayTitle || s.title, sort: "server" },
    { id: "monitored", label: t("Monitored"), text: (s) => (s.monitored ? t("Monitored") : t("Not monitored")) },
    { id: "status", label: t("Status"), text: (s) => seriesStatus(s.status), sort: "server" },
    { id: "chapters", label: t("Downloaded %"), text: (s) => `${s.stats.fileCount}/${s.stats.chapterCount}`, sort: "server", desc: true },
    { id: "count", label: t("Chapters"), text: (s) => String(s.stats.chapterCount), sort: "server", desc: true },
    { id: "missing", label: t("Missing"), text: (s) => String(s.stats.missingCount), sort: "server", desc: true },
    { id: "read", label: t("Read"), text: (s) => `${s.stats.readCount}/${s.stats.chapterCount}` },
    { id: "latest", label: t("Latest"), text: (s) => String(s.stats.lastChapter || none), sort: "server", desc: true },
    { id: "size", label: t("Size"), text: (s) => bytes(s.stats.sizeOnDisk), sort: "server", desc: true },
    { id: "lastRead", label: t("Last read"), text: (s) => (s.stats.lastReadAt ? relative(s.stats.lastReadAt) : none), sort: "server", desc: true },
    { id: "added", label: t("Added"), text: (s) => date(s.addedAt), sort: "server", desc: true },
    { id: "requestedBy", label: t("Requested by"), text: (s) => (s.requestedBy ?? []).map((r) => r.name).join(", "), sort: "server", desc: true },
    { id: "languages", label: t("Languages"), text: (s) => (s.editions?.length ? s.editions.map((e) => e.language) : [s.language]).filter((l): l is string => !!l).map(languageName).join(", ") },
    { id: "root", label: t("Library"), text: (s) => library(s.rootFolderId) },
    { id: "year", label: t("Year"), text: (s) => String(s.metadata.year || none), sort: "server", desc: true },
    { id: "rating", label: t("Rating"), text: (s) => (s.score != null ? outOf10(s.score) : none), sort: "server", desc: true },
    { id: "genres", label: t("Genres"), text: (s) => (s.metadata.genres ?? []).map(genreName).join(", ") },
    { id: "sources", label: t("Sources"), text: (s) => String(s.sourceCount ?? 0) },
    { id: "following", label: t("Following"), text: (s) => (s.following ? t("Yes") : none) },
  ];
  return requests ? all : all.filter((c) => c.id !== "requestedBy");
}

const readingOf = ({ readCount, inProgressCount, chapterCount }: Series["stats"]) =>
  readCount === 0 && inProgressCount === 0 ? t("Not started") : readCount >= chapterCount ? t("Finished") : t("Started reading");
const downloadsOf = ({ fileCount, missingCount }: Series["stats"]) =>
  fileCount === 0 ? t("Nothing downloaded yet") : missingCount > 0 ? t("Missing chapters") : t("All downloaded");

/** libraryGroupings are named as the server's group parameter has them. */
export function libraryGroupings(library: (id: number) => string): Grouping<Series>[] {
  const by = (id: string, label: string, key: (s: Series) => string): Grouping<Series> => ({ id, label, key, head: key });
  return [
    by("reading", t("Reading"), (s) => readingOf(s.stats)),
    by("status", t("Status"), (s) => seriesStatus(s.status)),
    by("downloads", t("Downloads"), (s) => downloadsOf(s.stats)),
    by("library", t("Library"), (s) => library(s.rootFolderId)),
    by("year", t("Year"), (s) => String(s.metadata.year || t("No year"))),
    by("monitored", t("Monitoring"), (s) => (s.monitored ? t("Monitored") : t("Not monitored"))),
  ];
}

// columns whose name isn't the server's name for sorting by them
const sortOf: Record<string, Sort> = { chapters: "progress", count: "chapters", lastRead: "read", requestedBy: "requested" };
const columnOf = Object.fromEntries(Object.entries(sortOf).map(([column, sort]) => [sort, column])) as Partial<Record<Sort, string>>;

/** viewSort is a sort as a list view keeps it: the column, with "-" for descending. */
export const viewSort = (sort: Sort, order: Order | "") => (sortOrder(sort, order) === "desc" ? "-" : "") + (columnOf[sort] ?? sort);

/** serverSort reads it back. */
export function serverSort(saved: string): { sort: Sort; order: Order } {
  const id = saved.replace(/^-/, "") || "title";
  return { sort: sortOf[id] ?? (id as Sort), order: saved.startsWith("-") ? "desc" : "asc" };
}
