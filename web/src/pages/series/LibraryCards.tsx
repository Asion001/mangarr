import { type ReactNode } from "react";
import clsx from "clsx";
import { Link } from "react-router";
import { Check } from "lucide-react";
import { apiUrl, type Series } from "../../api/client";
import { Cover } from "../../components/Cover";
import { Badge, Progress } from "../../components/ui";
import { languageName } from "../../lib/format";
import { t } from "../../lib/i18n/core";
import type { Grouping } from "../../lib/listSort";
import { RatingHover, ScoreBadge } from "./Ratings";

/** CardProgress is a cover's bar and the line that says what it means: your
 * reading, or while managing, what is downloaded out of every chapter. */
function CardProgress({ s, manage }: { s: Series; manage: boolean }) {
  const { chapterCount: total, readCount: read, fileCount: have, cleanedCount: cleaned } = s.stats;
  const done = manage ? have + cleaned : read;
  const all = total > 0 && done >= total;
  const text = manage
    ? all && cleaned === 0 ? t("All {count} downloaded", { count: total }) : t("{have} of {total} downloaded", { have, total })
    : read === 0 ? t("{count} chapters", { count: total })
    : all ? t("All {count} read", { count: total }) : t("{read} of {total} read", { read, total });
  return (
    <>
      <div className={clsx(!manage && read === 0 && "invisible")}>
        <Progress value={done > 0 && total > 0 ? Math.min(100, Math.max(2, (100 * done) / total)) : 0} tone={all ? "ok" : manage ? "warn" : "accent"} />
      </div>
      <div className="line-clamp-2 text-sm font-medium leading-tight">{s.displayTitle || s.title}</div>
      <div className="-mt-1 text-[13px] text-muted">{text}</div>
    </>
  );
}

/** coverScore is how a score looks on a cover. */
export const coverScore = "rounded bg-black/80 px-1.5 py-0.5 text-xs text-white";

/** coverGrid is how covers stand on a page, the same everywhere. */
export const coverGrid = "grid grid-cols-2 gap-x-3.5 gap-y-5 sm:grid-cols-[repeat(auto-fill,minmax(150px,1fr))] sm:gap-x-4 sm:gap-y-6";

export function LibraryCardsLoading() {
  return (
    <div aria-label={t("Loading titles…")} role="status" className={coverGrid}>
      {Array.from({ length: 12 }, (_, i) => (
        <div key={i} aria-hidden className="flex flex-col gap-2">
          <div className="cover-shimmer relative aspect-[2/3] w-full rounded-md" />
          <div className="cover-shimmer relative h-1.5 w-full rounded" />
          <div className="cover-shimmer relative h-4 w-3/4 rounded" />
        </div>
      ))}
    </div>
  );
}

type Part = { key: string; heads: { level: number; text: ReactNode }[]; from: number; rows: Series[] };

/** partsOf cuts titles that come in groups where a group ends, with the headings that start there. */
export function partsOf(list: Series[], groups: Grouping<Series>[]): Part[] {
  const parts: Part[] = [];
  let last: string[] = [];
  list.forEach((s, i) => {
    const path = groups.map((g) => g.key(s));
    const at = path.findIndex((k, n) => k !== last[n]);
    if (!parts.length || at >= 0) {
      parts.push({ key: path.join("\n"), heads: at < 0 ? [] : groups.slice(at).map((g, n) => ({ level: at + n, text: g.head(s) })), from: i, rows: [] });
      last = path;
    }
    parts[parts.length - 1].rows.push(s);
  });
  return parts;
}

/** LibraryCards is the library as covers, under headings when it is grouped. */
export function LibraryCards({ list, groups, manage, languages, selecting, selected, onToggle }: {
  list: Series[];
  groups: Grouping<Series>[];
  manage: boolean;
  /** languages: the library has more than one, so covers say theirs */
  languages: boolean;
  selecting: boolean;
  selected: Map<number, string>;
  onToggle: (idx: number, shift: boolean) => void;
}) {
  const card = (s: Series, idx: number) => {
    const on = selecting && selected.has(s.id);
    return (
      <Link
        key={s.id}
        to={`/series/${s.id}`}
        role={selecting ? "checkbox" : undefined}
        aria-checked={selecting ? on : undefined}
        onClick={(e) => {
          if (!selecting) return;
          e.preventDefault();
          onToggle(idx, e.shiftKey);
        }}
        className={clsx("group flex min-w-0 flex-col gap-2", on && "rounded-md ring-2 ring-accent ring-offset-2 ring-offset-bg")}
      >
        <div className="relative">
          {selecting && (
            <span aria-hidden className={clsx("absolute left-1.5 top-1.5 z-10 flex size-6 items-center justify-center rounded-md border-2", on ? "border-primary bg-primary text-white" : "border-white/80 bg-black/50")}>
              {on && <Check className="size-4" />}
            </span>
          )}
          <Cover eager={idx < 18} src={apiUrl(s.coverUrl)} alt={s.displayTitle || s.title} className="aspect-[2/3] w-full ring-accent/60 transition group-hover:ring-2" />
          {(manage ? !s.monitored : (s.stats.newCount ?? 0) > 0) && (
            <div className="pointer-events-none absolute right-1.5 top-1.5 flex">
              <Badge tone="cover">{manage ? t("Not monitored") : t("{count} new", { count: s.stats.newCount ?? 0 })}</Badge>
            </div>
          )}
          {s.score != null && (
            <RatingHover series={s} side="above" className="absolute bottom-1.5 left-1.5 flex">
              <ScoreBadge score={s.score} className={coverScore} />
            </RatingHover>
          )}
        </div>
        <CardProgress s={s} manage={manage} />
        {languages && (s.editions?.length ?? 0) > 0 && (
          <div className="flex flex-wrap gap-1">
            {(s.editions ?? []).map((edition) => <Badge key={edition.id}>{edition.language ? languageName(edition.language) : "—"}</Badge>)}
          </div>
        )}
      </Link>
    );
  };
  return partsOf(list, groups).map((p, i) => (
    <section key={`${p.key}${p.from}`} className={clsx(i > 0 && "mt-8")}>
      {p.heads.map((h) => (h.level === 0
        ? <h2 key={h.level} className="mb-3 text-lg font-semibold">{h.text}</h2>
        : <h3 key={h.level} className="mb-3 text-sm font-semibold text-muted">{h.text}</h3>))}
      <div className={coverGrid}>{p.rows.map((s, n) => card(s, p.from + n))}</div>
    </section>
  ));
}
