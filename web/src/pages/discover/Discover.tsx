import clsx from "clsx";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, BookOpen, ChevronRight, Clock3, Compass, RefreshCw, Sparkles } from "lucide-react";
import { Link } from "react-router";
import { api, apiUrl, unwrap, type S } from "../../api/client";
import { Cover } from "../../components/Cover";
import { Badge, Button, EmptyState, ErrorBox, PageHeader, ButtonLink, Spinner } from "../../components/ui";
import { TopBarActions, topBarButton } from "../../components/TopBar";
import { useAccount } from "../../lib/account";
import { useDocumentTitle } from "../../lib/documentTitle";
import { relative } from "../../lib/format";
import { useKeptPlace } from "../../lib/keptPlace";
import { useDevice } from "../../lib/listView";
import { edgeRow } from "../../lib/scroll";
import { label, t } from "../../lib/i18n/core";
import { formatName } from "../../lib/names";
import { languageName } from "../../lib/format";
import { genreName } from "../../lib/genres";
import { ContinueReading, useReadingShelf } from "../series/ContinueReading";
import { coverScore } from "../series/LibraryCards";
import { previewPermissions, useOpenPreview } from "../series/Preview";
import { ScoreBadge } from "../series/Ratings";
import { capital } from "../series/SeriesFacts";
import { recommendationReason } from "./reasons";
import { SourceProblems } from "./SourceProblems";
import { useTitleInfo, type TitleInfo } from "./titleInfo";

type LibraryItem = S["DiscoverLibraryItem"];
type SourceItem = S["DiscoverSourceItem"];

function useDiscover() {
  return useQuery({
    queryKey: ["discover"],
    queryFn: () => unwrap(api.GET("/api/v1/discover", { params: { query: { limit: 24 } } })),
    staleTime: 5 * 60_000,
  });
}

function Shelf({ title, subtitle, icon, href, children }: { href: string; title: string; subtitle?: string; icon: React.ReactNode; children: React.ReactNode }) {
  const phone = useDevice() === "phone";
  return (
    <section className={phone ? "mb-6" : "mb-8"} aria-label={title}>
      {phone ? (
        <Link to={href} className="mb-1 flex min-h-11 items-center justify-between gap-3">
          <h2 className="min-w-0 truncate text-base font-semibold">{title}</h2>
          <span className="flex shrink-0 items-center gap-1 text-sm font-medium text-accent-2">{t("See all")}<ChevronRight aria-hidden className="size-4" /></span>
        </Link>
      ) : (
        <div className="mb-3 flex items-end justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold">{icon}{title}</h2>
            {subtitle && <p className="mt-0.5 text-sm text-muted">{subtitle}</p>}
          </div>
          <Link to={href} className="flex shrink-0 items-center gap-1 rounded-md py-2 text-sm font-medium text-accent-2 hover:underline">{t("See all")}<ArrowRight className="size-4" /></Link>
        </div>
      )}
      <div className={`${edgeRow} snap-x snap-mandatory gap-4 pb-3`}>{children}</div>
    </section>
  );
}

export function LibraryCard({ item, recommendation = false, grid = false }: { item: LibraryItem; recommendation?: boolean; grid?: boolean }) {
  const detail = recommendation ? recommendationReason(item) : item.latestChapter ? `${t("Chapter")} ${item.latestChapter}` : t("Library updated");
  return (
    <Link to={`/series/${item.seriesId}`} className={grid ? "group min-w-0" : "group w-36 shrink-0 snap-start sm:w-40"} aria-label={`${t("Open series")}: ${item.title}`}>
      <div className="relative">
        <Cover src={apiUrl(item.coverUrl)} alt={item.title} className="aspect-[2/3] w-full ring-accent/60 transition duration-200 group-hover:-translate-y-1 group-hover:ring-2" />
        {item.unread > 0 && <span className="absolute right-1.5 top-1.5"><Badge tone="cover">{item.unread} {t("unread")}</Badge></span>}
        {item.score ? <ScoreBadge score={item.score} className={`absolute bottom-1.5 left-1.5 ${coverScore}`} /> : null}
      </div>
      <div className="mt-2 line-clamp-2 text-sm font-medium leading-tight group-hover:text-accent-2">{item.title}</div>
      <div className="mt-1 line-clamp-2 min-h-8 text-xs leading-4 text-muted">{detail}</div>
    </Link>
  );
}

/** SourceCard is a catalog's title: its page when it's in the library, else it opens as a preview. */
export function SourceCard({ item, info, preview, grid = false }: { item: SourceItem; info?: TitleInfo | null; preview: boolean; grid?: boolean }) {
  const { open, opening } = useOpenPreview();
  const facts = info ? [info.format && formatName(info.format), info.year && String(info.year), info.status && info.status !== "unknown" && label(capital(info.status))].filter(Boolean).join(" · ") : "";
  const genres = info?.genres?.slice(0, 2).map(genreName).join(", ");
  const card = (
    <>
      <span className="relative block">
        <Cover src={item.thumbnailUrl ? apiUrl(item.thumbnailUrl) : undefined} alt={item.title} className="aspect-[2/3] w-full ring-accent/60 transition duration-200 group-hover:-translate-y-1 group-hover:ring-2" />
        <span className="absolute left-1.5 top-1.5"><Badge tone="cover">{item.existingSeriesId ? t("In library") : languageName(item.language)}</Badge></span>
        {info?.score ? <ScoreBadge score={info.score} className={`absolute bottom-1.5 left-1.5 ${coverScore}`} /> : null}
        {opening && <span className="absolute inset-0 flex items-center justify-center rounded-md bg-black/60 text-white"><Spinner /></span>}
      </span>
      <span className="mt-2 line-clamp-2 text-sm font-medium leading-tight group-hover:text-accent-2">{item.title}</span>
      {facts && <span className="mt-1 line-clamp-2 text-xs text-fg/80">{facts}</span>}
      {genres && <span className="mt-0.5 line-clamp-1 text-xs text-muted">{genres}</span>}
      <span className="mt-0.5 line-clamp-1 text-xs text-muted">{item.sourceName}</span>
    </>
  );
  const className = grid ? "group min-w-0" : "group w-36 shrink-0 snap-start sm:w-40";
  if (item.existingSeriesId) return <Link to={`/series/${item.existingSeriesId}`} className={className} aria-label={`${t("Open series")}: ${item.title}`}>{card}</Link>;
  const token = item.previewToken;
  if (!preview || !token) return <article className={className}>{card}</article>;
  return (
    <button type="button" disabled={!!opening} aria-busy={!!opening} className={`${className} flex flex-col items-stretch text-left`} aria-label={`${t("Preview")}: ${item.title}`} onClick={() => void open(token, { discoverToken: token })}>
      {card}
    </button>
  );
}

function Spotlight({ item }: { item: LibraryItem }) {
  if (useDevice() === "phone") {
    return (
      <section className="mb-4 flex gap-3.5 rounded-xl border border-border bg-panel p-3.5">
        <Cover src={apiUrl(item.coverUrl)} alt={item.title} className="aspect-[2/3] w-23 shrink-0 self-start" />
        <div className="min-w-0 flex-1">
          <p className="text-sm text-accent-2">{recommendationReason(item) || t("Recently updated")}</p>
          <h2 className="mt-0.5 line-clamp-2 text-lg font-semibold leading-6">{item.title}</h2>
          {item.description && <p className="mt-1 line-clamp-3 text-sm text-fg/80">{item.description}</p>}
          <ButtonLink to={`/series/${item.seriesId}`} variant="primary" className="mt-2 h-11!" icon={<BookOpen className="size-4" />}>{t("Open series")}</ButtonLink>
        </div>
      </section>
    );
  }
  return (
    <section className="relative mb-8 min-h-72 overflow-hidden rounded-xl border border-border bg-panel">
      <img src={apiUrl(item.coverUrl)} alt="" aria-hidden className="absolute inset-0 h-full w-full scale-110 object-cover opacity-25 blur-xl" />
      <div className="absolute inset-0 bg-gradient-to-r from-bg via-bg/90 to-bg/25" />
      <div className="relative flex min-h-72 items-center gap-6 p-6 sm:p-8">
        <Cover src={apiUrl(item.coverUrl)} alt={item.title} className="hidden aspect-[2/3] w-36 shrink-0 shadow-2xl sm:block" />
        <div className="max-w-2xl">
          <div className="mb-3 flex flex-wrap gap-2">
            <Badge tone="accent">{item.reason === "recent-update" ? t("Recently updated") : t("Recommended for you")}</Badge>
            {item.genres.slice(0, 3).map((genre) => <Badge key={genre}>{genreName(genre)}</Badge>)}
          </div>
          <h2 className="text-2xl font-semibold sm:text-3xl">{item.title}</h2>
          {recommendationReason(item) && <p className="mt-2 text-sm text-accent-2">{recommendationReason(item)}</p>}
          {item.description && <p className="mt-3 line-clamp-3 max-w-xl text-sm leading-6 text-fg/80">{item.description}</p>}
          <div className="mt-5 flex flex-wrap items-center gap-3">
            <ButtonLink to={`/series/${item.seriesId}`} variant="primary" icon={<BookOpen className="size-4" />}>{t("Open series")}</ButtonLink>
            {item.unread > 0 && <span className="text-sm text-muted">{item.unread} {t("unread chapters")}</span>}
          </div>
        </div>
      </div>
    </section>
  );
}

function DiscoverSkeleton() {
  return (
    <div aria-label={t("Loading discovery")} className="animate-pulse">
      <div className="mb-8 h-72 rounded-xl bg-panel" />
      <div className="mb-8 flex gap-4 overflow-hidden">{Array.from({ length: 7 }, (_, i) => <div key={i} className="h-64 w-36 shrink-0 rounded-md bg-panel sm:w-40" />)}</div>
    </div>
  );
}

export function DiscoverPage() {
  useDocumentTitle(t("Discover"));
  const phone = useDevice() === "phone";
  const query = useDiscover();
  const { can } = useAccount();
  const data = query.data;
  const infoOf = useTitleInfo(data?.popular ?? []);
  // the spotlight is for something new: never a series already on the Continue reading shelf
  const shelf = useReadingShelf();
  const reading = new Set((shelf.data?.items ?? []).map((i) => i.seriesId));
  const spotlight = shelf.isPending ? undefined : (data?.recommendations.find((i) => !reading.has(i.seriesId)) ?? data?.updates.find((i) => !reading.has(i.seriesId)));
  const box = useKeptPlace("mangarr:discover:place", !!data && !shelf.isPending);
  const empty = data && data.recommendations.length === 0 && data.updates.length === 0 && data.popular.length === 0;
  return (
    <div ref={box}>
      {phone ? (
        <>
          <h1 className="sr-only">{t("Discover")}</h1>
          <TopBarActions><button type="button" aria-label={t("Refresh")} disabled={query.isFetching} onClick={() => void query.refetch()} className={topBarButton}><RefreshCw className={clsx("size-5", query.isFetching && "animate-spin")} /></button></TopBarActions>
        </>
      ) : (
        <PageHeader
          title={t("Discover")}
          subtitle={data ? t("Updated {when}", { when: relative(data.generatedAt) }) : t("Recommendations, library updates and popular titles in one place.")}
          actions={<Button size="sm" loading={query.isFetching} icon={<RefreshCw className="size-4" />} onClick={() => void query.refetch()}>{t("Refresh")}</Button>}
        />
      )}
      {query.isLoading && <DiscoverSkeleton />}
      {query.error && <ErrorBox error={query.error} />}
      {data && (
        <>
          {spotlight && <Spotlight item={spotlight} />}
          <ContinueReading />
          {data.recommendations.length > 0 && (
            <Shelf href="/discover/recommendations" title={t("Recommendations")} subtitle={t("Picked from your unread library using what you read and follow.")} icon={<Sparkles className="size-4 text-accent-2" />}>
              {data.recommendations.map((item) => <LibraryCard key={item.seriesId} item={item} recommendation />)}
            </Shelf>
          )}
          {data.updates.length > 0 && (
            <Shelf href="/discover/recently-updated" title={t("Recently updated")} subtitle={t("The latest changes across your library.")} icon={<Clock3 className="size-4 text-info" />}>
              {data.updates.map((item) => <LibraryCard key={item.seriesId} item={item} />)}
            </Shelf>
          )}
          {data.popular.length > 0 && (
            <Shelf href="/discover/popular" title={t("Popular from your sources")} subtitle={t("Prioritized using your library and language source order.")} icon={<Compass className="size-4 text-ok" />}>
              {data.popular.map((item) => <SourceCard key={`${item.moduleId}:${item.sourceId}:${item.url}`} item={item} info={infoOf(item)} preview={can(previewPermissions)} />)}
            </Shelf>
          )}
          {empty && <EmptyState title={t("Nothing to discover yet")} icon={<Sparkles className="size-8" />}>{t("Add series or enable source catalogs to fill this page.")}</EmptyState>}
          <SourceProblems errors={data.sourceErrors} retry={() => void query.refetch()} busy={query.isFetching} />
        </>
      )}
    </div>
  );
}
