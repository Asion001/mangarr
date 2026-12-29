import { useEffect } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Eye, RefreshCw } from "lucide-react";
import { api, ApiError, unwrap, type LookupResult } from "../../api/client";
import { Cover } from "../../components/Cover";
import { Button, ErrorBox, Loading, Spinner } from "../../components/ui";
import { useDocumentTitle } from "../../lib/documentTitle";
import { genreName } from "../../lib/genres";
import { label, t } from "../../lib/i18n/core";
import { formatName } from "../../lib/names";
import { useBack } from "../../lib/navigation";
import { isNovel } from "./MetadataSearch";
import { RatingPill } from "./Ratings";
import { TitleAction } from "./Recommendations";
import { capital, Dot, statusClass } from "./SeriesFacts";

/**
 * TitlePage shows what a metadata provider says about a title while the
 * sources are searched for its chapters, then hands over to its preview (or
 * its own page when it's in the library). The info stays when no source has it.
 */
export function TitlePage() {
  const { moduleId = "", metaId = "" } = useParams();
  const [params] = useSearchParams();
  const lang = params.get("lang") ?? "";
  const nav = useNavigate();
  const back = useBack("/");
  // the list it was opened from already knows the title and cover
  const from = (useLocation().state as { item?: LookupResult } | null)?.item;
  const lookup = useQuery({
    queryKey: ["lookup-item", Number(moduleId), metaId, ""],
    queryFn: () => unwrap(api.GET("/api/v1/series/lookup/{moduleId}/{id}", { params: { path: { moduleId: Number(moduleId), id: metaId } } })),
    staleTime: 30 * 60_000,
    retry: false,
  });
  const item = lookup.data ?? from;
  const novel = !!item && isNovel(item.format);
  useDocumentTitle(item?.title);
  const search = useQuery({
    queryKey: ["title-search", Number(moduleId), metaId, lang],
    queryFn: () =>
      unwrap(api.POST("/api/v1/previews", {
        body: {
          metadata: { moduleId: Number(moduleId), provider: item!.provider, id: metaId },
          title: item!.title,
          titles: (item!.altTitles ?? []).slice(0, 20),
          preferredLanguage: lang || undefined,
        },
      })),
    // the full record has the other names to search by
    enabled: !!item && !novel && !item.existingSeriesId && !lookup.isPending,
    retry: false,
    gcTime: 0,
    staleTime: Infinity,
    // a search that found nothing would start over each time the tab is opened again
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const seriesId = item?.existingSeriesId || search.data?.seriesId;
  useEffect(() => {
    if (seriesId) nav(`/series/${seriesId}`, { replace: true });
  }, [seriesId, nav]);

  if (!item) return lookup.error ? <ErrorBox error={lookup.error} /> : <Loading />;
  const none = search.error instanceof ApiError && search.error.status === 404;
  // sources that were blocked or too slow may still have it
  const silent = none ? (search.error as ApiError).details.filter((d) => d.location === "source" && d.message).map((d) => d.message) : [];
  const genres = item.genres ?? [];
  return (
    <>
      <button onClick={back} className="mb-4 hidden items-center gap-1.5 rounded-md py-1 text-sm text-muted hover:text-fg md:inline-flex"><ArrowLeft className="size-4" />{t("Back")}</button>
      <div className="mb-6 grid grid-cols-[6.5rem_minmax(0,1fr)] gap-4 sm:flex sm:items-start sm:gap-9">
        <Cover src={item.coverUrl ?? from?.coverUrl} alt={item.title} className="aspect-[2/3] w-full rounded-lg sm:w-50 sm:flex-none" />
        <div className="contents sm:flex sm:min-w-0 sm:flex-1 sm:flex-col sm:gap-4 sm:pt-1">
          <div className="flex min-w-0 flex-col gap-2 self-end sm:self-auto">
            <p className="inline-flex items-center gap-1.5 text-xs font-medium text-info"><Eye className="size-3.5" aria-hidden />{t("Preview, not in your library")}</p>
            <h1 className="text-xl font-bold leading-tight sm:text-3xl">{item.title}</h1>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-sm text-muted">
              {item.status && (
                <span className={`inline-flex items-center gap-1.5 ${statusClass[item.status] ?? ""}`}>
                  <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />{label(capital(item.status))}
                </span>
              )}
              {(item.format || item.year) && <Dot>{[item.format ? formatName(item.format) : "", item.year ? String(item.year) : ""].filter(Boolean).join(", ")}</Dot>}
              <RatingPill rating={item.rating ?? from?.rating} />
            </div>
          </div>
          <div className="col-span-2 flex flex-col gap-3">
            {novel ? (
              <p role="status" className="text-sm text-muted">{t("Manga sources have no chapters of novels")}</p>
            ) : search.error ? (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <p role="status" className="text-sm text-warn">{none ? (silent.length > 0 ? t("None of the sources that answered has this title.") : t("None of your sources has this title, so there are no chapters to try.")) : search.error.message}</p>
                {silent.length > 0 && <p className="basis-full text-sm text-muted">{t("No answer from: {sources}", { sources: silent.join(", ") })}</p>}
                <Button size="sm" icon={<RefreshCw className="size-3.5" />} loading={search.isFetching} onClick={() => void search.refetch()}>{t("Search again")}</Button>
              </div>
            ) : (
              <p role="status" className="flex items-center gap-2 text-sm text-muted"><Spinner className="size-4" />{t("Looking for chapters in your sources…")}</p>
            )}
            <div><TitleAction item={item} onDone={() => void lookup.refetch()} /></div>
          </div>
          {item.description && <p className="col-span-2 max-w-[70ch] whitespace-pre-line text-sm leading-relaxed text-fg/85">{item.description}</p>}
          {genres.length > 0 && (
            <ul aria-label={t("Genres")} className="col-span-2 flex flex-wrap gap-1.5">
              {genres.map((g) => <li key={g} className="inline-flex h-7 items-center rounded-full bg-panel-2 px-2.5 text-xs font-medium text-fg/80">{genreName(g)}</li>)}
            </ul>
          )}
        </div>
      </div>
    </>
  );
}
