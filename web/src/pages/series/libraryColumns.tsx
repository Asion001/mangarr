import { useState } from "react";
import clsx from "clsx";
import { Link } from "react-router";
import { Star } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { api, unwrap, type Series } from "../../api/client";
import { Badge, Progress } from "../../components/ui";
import { bytes, dateTime, languageName, relative } from "../../lib/format";
import { genreName } from "../../lib/genres";
import { t } from "../../lib/i18n/core";
import type { Column, Grouping } from "../../lib/listView";
import { formatName, seriesStatus } from "../../lib/names";
import { requesterName } from "../../lib/requester";
import { useToast } from "../../lib/toast";
import { outOf10, RatingHover } from "./Ratings";

export function statusTone(s: string) {
  return s === "ongoing" ? "ok" : s === "completed" ? "info" : s === "hiatus" ? "warn" : s === "cancelled" ? "err" : "default";
}

function progressOf(s: Series) {
  const { fileCount, monitoredCount, missingCount } = s.stats;
  if (monitoredCount === 0) return { pct: 0, tone: "accent" as const };
  const pct = ((monitoredCount - missingCount) / monitoredCount) * 100;
  return { pct, tone: missingCount === 0 ? ("ok" as const) : fileCount === 0 ? ("err" as const) : ("warn" as const) };
}

/** editionIds are the series a library row stands for: its editions, or itself. */
export const editionIds = (s: Series) => (s.editions?.length ? s.editions.map((e) => e.id) : [s.id]);
export const titleOf = (s: Series) => s.displayTitle || s.title;
const languagesOf = (s: Series) => (s.editions?.length ? s.editions.map((e) => e.language) : [s.language]).map((l) => (l ? languageName(l) : "")).filter(Boolean).join(", ");
const votesOf = (s: Series) => Object.values(s.metadata.ratings ?? {}).reduce((n, r) => n + (r.votes ?? 0), 0);
const number = (n?: number) => (n ? n.toLocaleString() : "");

function directionName(d: string) {
  return { rtl: t("Right to left"), ltr: t("Left to right"), vertical: t("Vertical"), webtoon: t("Long strip") }[d] ?? "";
}

/** MonitorStar shows whether a title is monitored; people who edit the library press it to change that. */
export function MonitorStar({ s, edit }: { s: Series; edit: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const icon = <Star className={clsx("size-4", s.monitored ? "fill-current text-accent-2" : "text-muted")} />;
  if (!edit) return <span role="img" title={s.monitored ? t("Monitored") : t("Not monitored")} aria-label={s.monitored ? t("Monitored") : t("Not monitored")} className="inline-flex size-6 shrink-0 items-center justify-center">{icon}</span>;
  const label = s.monitored ? t("Stop monitoring") : t("Monitor");
  const flip = async () => {
    setBusy(true);
    try {
      await unwrap(api.POST("/api/v1/series/editor", { body: { seriesIds: editionIds(s), monitored: !s.monitored } }));
      await qc.invalidateQueries({ queryKey: ["series"] });
    } catch (e) {
      toast.fromError(e);
    } finally {
      setBusy(false);
    }
  };
  return <button type="button" disabled={busy} aria-pressed={s.monitored} title={label} aria-label={label} onClick={() => void flip()} className="inline-flex size-6 shrink-0 items-center justify-center rounded hover:bg-panel-2 disabled:opacity-50">{icon}</button>;
}

/**
 * libraryColumns is everything the library's table can show about a title.
 * What is shown first is in the page's view; the server sorts by the ids.
 */
export function libraryColumns({ edit, requests, library, profiles }: {
  edit: boolean;
  /** requests: this person manages requests, so sees who asked for a title */
  requests: boolean;
  library: (id: number) => string;
  profiles: Map<number, string>;
}): Column<Series>[] {
  const nowrap = "whitespace-nowrap";
  const when = (id: string, label: string, get: (s: Series) => string | null | undefined): Column<Series> => ({
    id, label, desc: true, sort: "server", className: nowrap,
    text: (s) => { const at = get(s); return at ? relative(at) : ""; },
    cell: (s) => { const at = get(s); return at ? <span title={dateTime(at)}>{relative(at)}</span> : null; },
  });
  const count = (id: string, label: string, get: (s: Series) => number | undefined): Column<Series> => ({ id, label, desc: true, sort: "server", right: true, text: (s) => number(get(s)) });
  const long = (id: string, label: string, get: (s: Series) => string): Column<Series> => ({
    id, label, text: get, cell: (s) => (get(s) ? <span className="block max-w-64 truncate" title={get(s)}>{get(s)}</span> : null),
  });
  return [
    {
      id: "title", label: t("Title"), text: titleOf, sort: "server", className: "min-w-64",
      cell: (s) => (
        <span className="flex items-center gap-2">
          <span className="min-w-0 flex-1">
            <Link to={`/series/${s.id}`} className="hover:text-accent-2">{titleOf(s)}</Link>
            {languagesOf(s) && <span className="block text-xs font-normal text-muted">{languagesOf(s)}</span>}
          </span>
          <MonitorStar s={s} edit={edit} />
        </span>
      ),
    },
    { id: "status", label: t("Status"), text: (s) => seriesStatus(s.status), cell: (s) => <Badge tone={statusTone(s.status)}>{seriesStatus(s.status)}</Badge>, sort: "server", below: (s) => <Badge tone={statusTone(s.status)}>{seriesStatus(s.status)}</Badge> },
    {
      id: "chapters", label: t("Chapters"), sort: "server", desc: true, className: nowrap,
      text: (s) => t("{shown} of {total} chapters", { shown: s.stats.fileCount, total: s.stats.chapterCount }),
      cell: (s) => { const p = progressOf(s); return <span className="block w-30">{t("{shown} of {total}", { shown: s.stats.fileCount, total: s.stats.chapterCount })}<span className="mt-1 block"><Progress value={p.pct} tone={p.tone} /></span></span>; },
    },
    count("count", t("Number of chapters"), (s) => s.stats.chapterCount),
    count("latest", t("Latest"), (s) => s.stats.lastChapter),
    { id: "size", label: t("Size"), text: (s) => (s.stats.sizeOnDisk ? bytes(s.stats.sizeOnDisk) : ""), sort: "server", desc: true, right: true, className: nowrap },
    when("added", t("Added"), (s) => s.addedAt),
    { id: "missing", label: t("Missing"), text: (s) => number(s.stats.missingCount), cell: (s) => (s.stats.missingCount ? <Badge tone="warn">{number(s.stats.missingCount)}</Badge> : null), sort: "server", desc: true, right: true, below: (s) => (s.stats.missingCount ? <Badge tone="warn">{t("{count} missing", { count: number(s.stats.missingCount) })}</Badge> : null) },
    { id: "read", label: t("Read"), text: (s) => t("{shown} of {total}", { shown: s.stats.readCount, total: s.stats.chapterCount }), sort: "server", desc: true, className: nowrap },
    count("reading", t("In progress"), (s) => s.stats.inProgressCount),
    when("lastRead", t("Last read"), (s) => s.stats.lastReadAt),
    { id: "rating", label: t("Rating"), text: (s) => (s.score != null ? outOf10(s.score) : ""), cell: (s) => (s.score != null ? <RatingHover series={s} side="below" className="-mx-1.5 px-1.5 py-0.5"><b className="font-semibold tabular-nums">{outOf10(s.score)}</b></RatingHover> : null), sort: "server", desc: true },
    count("votes", t("Votes"), votesOf),
    { id: "languages", label: t("Languages"), text: languagesOf },
    { id: "root", label: t("Library"), text: (s) => library(s.rootFolderId), sort: "server", className: nowrap },
    long("genres", t("Genres"), (s) => (s.metadata.genres ?? []).map(genreName).join(", ")),
    count("sources", t("Sources"), (s) => s.sourceCount),
    { id: "year", label: t("Year"), text: (s) => (s.metadata.year ? String(s.metadata.year) : ""), sort: "server", desc: true, right: true },
    ...(requests ? [
      { id: "requestedBy", label: t("Requested by"), text: (s) => (s.requestedBy ?? []).map((r) => r.name).join(", ") },
      when("requested", t("Requested on"), (s) => s.requestedAt),
      { id: "addedBy", label: t("Added by"), text: (s) => (s.addedBy ? requesterName(s.addedBy) : "") },
    ] satisfies Column<Series>[] : []),
    { id: "following", label: t("Following"), text: (s) => (s.following ? t("Following") : ""), cell: (s) => (s.following ? t("Yes") : null), sort: "server", desc: true },
    { id: "profile", label: t("Profile"), text: (s) => profiles.get(s.profileId) ?? "", sort: "server", className: nowrap },
    { id: "new", label: t("New chapters"), text: (s) => (s.monitorNew === "all" ? t("Downloaded") : t("Not downloaded")) },
    long("authors", t("Authors"), (s) => (s.metadata.authors ?? []).join(", ")),
    long("artists", t("Artists"), (s) => (s.metadata.artists ?? []).join(", ")),
    long("publisher", t("Publisher"), (s) => s.metadata.publisher ?? ""),
    { id: "kind", label: t("Kind"), text: (s) => (s.metadata.format ? formatName(s.metadata.format) : ""), sort: "server", className: nowrap },
    { id: "direction", label: t("Reading direction"), text: (s) => directionName(s.readingDirection), className: nowrap },
    count("total", t("Chapters in total"), (s) => s.metadata.totalChapters),
    count("cleaned", t("Cleaned up"), (s) => s.stats.cleanedCount),
    { id: "saved", label: t("Space saved"), text: (s) => (s.stats.spaceSaved > 0 ? bytes(s.stats.spaceSaved) : ""), sort: "server", desc: true, right: true, className: nowrap },
    long("titles", t("Other titles"), (s) => (s.metadata.altTitles ?? []).join(", ")),
    when("refreshed", t("Details refreshed"), (s) => s.lastMetadataRefresh),
    long("folder", t("Folder"), (s) => s.path),
  ];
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
