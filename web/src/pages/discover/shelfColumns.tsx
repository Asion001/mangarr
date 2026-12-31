import { Link } from "react-router";
import { apiUrl, type S } from "../../api/client";
import { Badge, Spinner } from "../../components/ui";
import { languageName, relative } from "../../lib/format";
import { genreName } from "../../lib/genres";
import { label, t } from "../../lib/i18n/core";
import type { Column } from "../../lib/listView";
import { formatName } from "../../lib/names";
import { outOf10, ScoreBadge } from "../series/Ratings";
import { capital } from "../series/SeriesFacts";
import { recommendationReason } from "./reasons";
import type { Shelf } from "./shelfState";
import type { TitleInfo } from "./titleInfo";

type LibraryItem = S["DiscoverLibraryItem"];
type SourceItem = S["DiscoverSourceItem"];

/** ShelfRow is a title of a shelf: one of the library, or one of a source. */
export type ShelfRow = {
  key: string;
  title: string;
  cover?: string;
  /** seriesId is its page, when the library has it */
  seriesId?: number;
  language: string;
  facts?: Partial<TitleInfo> | null;
  library?: LibraryItem;
  source?: SourceItem;
};

export const libraryRow = (item: LibraryItem): ShelfRow => ({ key: String(item.seriesId), title: item.title, cover: item.coverUrl && apiUrl(item.coverUrl), seriesId: item.seriesId, language: item.language, facts: item, library: item });
export const sourceRow = (item: SourceItem, info?: TitleInfo | null): ShelfRow => ({ key: `${item.moduleId}:${item.sourceId}:${item.url}`, title: item.title, cover: item.thumbnailUrl && apiUrl(item.thumbnailUrl), seriesId: item.existingSeriesId || undefined, language: item.language, facts: info, source: item });

/** shownColumns are the columns a shelf's table starts with, and a phone's rows. */
export const shownColumns: Record<Shelf, { table: string[]; phone: string[] }> = {
  popular: { table: ["rating", "format", "year", "status", "genres", "source"], phone: ["rating", "format", "status", "source"] },
  recommendations: { table: ["rating", "why", "format", "status", "genres", "unread"], phone: ["rating", "status", "unread", "why"] },
  "recently-updated": { table: ["latest", "updated", "rating", "status", "genres", "unread"], phone: ["latest", "updated", "unread"] },
};

/** shelfColumns are what a shelf's table can show; press opens a source's title that isn't in the library. */
export function shelfColumns(shelf: Shelf, press: (row: ShelfRow) => (() => void) | undefined, opening: string): Column<ShelfRow>[] {
  const popular = shelf === "popular";
  const nowrap = "whitespace-nowrap";
  const when = (id: string, name: string, at: (item: LibraryItem) => string): Column<ShelfRow> => ({ id, label: name, text: (r) => (r.library ? relative(at(r.library)) : ""), sort: "server", desc: true, className: nowrap });
  return [
    {
      id: "title",
      label: t("Title"),
      text: (r) => r.title,
      sort: popular ? undefined : "server",
      cell: (r) => {
        const run = r.seriesId ? undefined : press(r);
        return (
          <span className="flex min-w-0 items-center gap-2.5">
            {r.seriesId ? <Link to={`/series/${r.seriesId}`} className="line-clamp-2 hover:text-accent-2">{r.title}</Link>
              : run ? <button type="button" onClick={run} disabled={!!opening} className="line-clamp-2 text-left hover:text-accent-2">{r.title}</button>
              : <span className="line-clamp-2">{r.title}</span>}
            {popular && !!r.seriesId && <span className="shrink-0"><Badge>{t("In library")}</Badge></span>}
            {!!opening && opening === r.source?.previewToken && <Spinner />}
          </span>
        );
      },
    },
    { id: "rating", label: t("Rating"), text: (r) => (r.facts?.score ? `★ ${outOf10(r.facts.score)}` : ""), cell: (r) => (r.facts?.score ? <ScoreBadge score={r.facts.score} /> : null), sort: popular ? undefined : "server", desc: true },
    ...(shelf === "recommendations" ? [{ id: "why", label: t("Why"), text: (r) => (r.library ? recommendationReason(r.library) : ""), className: "min-w-44" } satisfies Column<ShelfRow>] : []),
    ...(shelf === "recently-updated" ? [{ id: "latest", label: t("Latest chapter"), text: (r) => (r.library?.latestChapter ? `${t("Chapter")} ${r.library.latestChapter}` : ""), className: nowrap } satisfies Column<ShelfRow>] : []),
    ...(popular ? [] : [when("updated", t("Updated"), (i) => i.changedAt), when("added", t("Added"), (i) => i.addedAt)]),
    { id: "format", label: t("Format"), text: (r) => (r.facts?.format ? formatName(r.facts.format) : "") },
    { id: "year", label: t("Year"), text: (r) => (r.facts?.year ? String(r.facts.year) : "") },
    { id: "status", label: t("Status"), text: (r) => (r.facts?.status && r.facts.status !== "unknown" ? label(capital(r.facts.status)) : "") },
    { id: "genres", label: t("Genres"), text: (r) => (r.facts?.genres ?? []).map(genreName).join(", "), cell: (r) => <span className="line-clamp-2">{(r.facts?.genres ?? []).slice(0, 3).map(genreName).join(", ")}</span> },
    ...(popular ? [{ id: "source", label: t("Source"), text: (r) => r.source?.sourceName ?? "" } satisfies Column<ShelfRow>] : [{ id: "unread", label: t("Unread"), text: (r) => (r.library?.unread ? `${r.library.unread} ${t("unread")}` : ""), cell: (r) => r.library?.unread || null, right: true } satisfies Column<ShelfRow>]),
    { id: "language", label: t("Language"), text: (r) => (r.language ? languageName(r.language) : "") },
  ];
}
