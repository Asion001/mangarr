import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { useIsFetching, useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { Check, PlusCircle } from "lucide-react";
import { api, apiUrl, unwrap, type LookupResult, type S } from "../../api/client";
import { Cover } from "../../components/Cover";
import { Badge, Button } from "../../components/ui";
import { useAccount } from "../../lib/account";
import { genreName } from "../../lib/genres";
import { edgeRow } from "../../lib/scroll";
import { t } from "../../lib/i18n/core";
import { formatName } from "../../lib/names";
import { AskModal } from "../requests/Requests";
import { RatingPill } from "./Ratings";

type Item = S["RecommendationItem"];

function relationName(relation: string) {
  switch (relation) {
    case "sequel": return t("Sequel");
    case "prequel": return t("Prequel");
    case "side_story": return t("Side story");
    case "spin_off": return t("Spin-off");
    case "alternative": return t("Alternative version");
    case "parent": return t("Main story");
    case "source": return t("Original");
    case "summary": return t("Summary");
    case "compilation": return t("Compilation");
    case "contains": return t("Contains");
  }
  return relation.replace(/_/g, " ");
}

function why(item: Item) {
  if (item.sharedGenres?.length) return t("Same genres: {genres}", { genres: item.sharedGenres.slice(0, 3).map(genreName).join(", ") });
  return t("Recommended on {provider}", { provider: item.moduleName });
}

/**
 * Recommendations closes a title's page: titles in the same story (sequels,
 * prequels, side stories) and titles like it, from the metadata provider's
 * recommendations and the library's titles with the same genres. Each opens
 * its page, says whether it's in the library, or offers the add or request flow.
 */
export function Recommendations({ seriesId, language }: { seriesId: number; language?: string }) {
  // Recommendations wait for the title and its chapters, and for the reader
  // to scroll near them, so they never hold up what the page opens with.
  const near = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = near.current;
    if (!el || visible) return;
    if (typeof IntersectionObserver === "undefined") return setVisible(true);
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setVisible(true), { rootMargin: "800px 0px" });
    io.observe(el);
    return () => io.disconnect();
  }, [visible]);
  const pageLoading = useIsFetching({ predicate: (q) => q.queryKey[0] === "series" && q.queryKey[1] === seriesId && q.queryKey[2] !== "recommendations" }) > 0;
  const { data, refetch } = useQuery({
    queryKey: ["series", seriesId, "recommendations"],
    queryFn: () => unwrap(api.GET("/api/v1/series/{id}/recommendations", { params: { path: { id: seriesId } } })),
    staleTime: 10 * 60_000,
    enabled: visible && !pageLoading,
  });
  const [filter, setFilter] = useState<"all" | "library" | "new">("all");
  const [asking, setAsking] = useState<LookupResult | null>(null);
  const relatedId = useId();
  const similarId = useId();
  // an answer without both lists (an older server, a stubbed one) shows nothing
  if (!Array.isArray(data?.related) || !Array.isArray(data?.similar) || (data.related.length === 0 && data.similar.length === 0)) return <div ref={near} aria-hidden />;
  const inLibrary = data.similar.filter((i) => i.existingSeriesId).length;
  const notAdded = data.similar.length - inLibrary;
  const similar = data.similar.filter((i) => filter === "all" || (filter === "library") === !!i.existingSeriesId);
  const filters = [
    { value: "all" as const, label: `${t("All")} ${data.similar.length}` },
    { value: "library" as const, label: `${t("In library")} ${inLibrary}` },
    { value: "new" as const, label: `${t("Not added")} ${notAdded}` },
  ];
  return (
    <div className="mt-8 flex flex-col gap-8 border-t border-border pt-6">
      {data.related.length > 0 && (
        <section aria-labelledby={relatedId}>
          <div className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h2 id={relatedId} className="text-lg font-semibold">{t("Same story")}</h2>
            <span className="text-xs text-muted">{t("Sequels, prequels and spin-offs")}</span>
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)] gap-2 md:grid-cols-2 xl:grid-cols-3">
            {data.related.map((item) => (
              <RelatedRow key={`${item.moduleId}:${item.id}`} item={item} language={language} onAsk={setAsking} />
            ))}
          </div>
        </section>
      )}
      {data.similar.length > 0 && (
        <section aria-labelledby={similarId}>
          <div className="mb-3 flex flex-wrap items-center gap-3">
            <h2 id={similarId} className="text-lg font-semibold">{t("More like this")}</h2>
            {inLibrary > 0 && notAdded > 0 && (
              <div role="group" aria-label={t("Filter recommendations")} className="flex gap-0.5 rounded-lg border border-border bg-panel p-0.5">
                {filters.map((f) => (
                  <button
                    key={f.value}
                    type="button"
                    aria-pressed={filter === f.value}
                    onClick={() => setFilter(f.value)}
                    className={clsx(
                      "h-8 rounded-md px-3 text-sm sm:h-7",
                      filter === f.value ? "bg-panel-2 font-semibold text-fg" : "text-muted hover:text-fg",
                    )}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className={`${edgeRow} gap-4 pb-2`}>
            {similar.map((item) => (
              <Card key={item.existingSeriesId ? `s${item.existingSeriesId}` : `${item.moduleId}:${item.id}`} item={item} language={language} onAsk={setAsking} />
            ))}
          </div>
        </section>
      )}
      {asking && (
        <AskModal
          result={asking}
          onClose={() => setAsking(null)}
          onDone={() => void refetch()}
        />
      )}
    </div>
  );
}

function coverOf(item: Item) {
  return item.seriesCoverUrl ? apiUrl(item.seriesCoverUrl) : item.coverUrl;
}

/** titlePath is the page of a title that may not be in the library; lang is searched first. */
export function titlePath(moduleId: number, id: string, lang?: string) {
  return `/title/${moduleId}/${encodeURIComponent(id)}${lang ? `?lang=${encodeURIComponent(lang)}` : ""}`;
}

/** ItemLink opens a title: its page in the library, or what is known about it with chapters to try. */
function ItemLink({ item, language, className, children }: { item: Item; language?: string; className: string; children: ReactNode }) {
  if (item.existingSeriesId) return <Link to={`/series/${item.existingSeriesId}`} className={className}>{children}</Link>;
  return <Link to={titlePath(item.moduleId, item.id, language)} state={{ item }} className={className}>{children}</Link>;
}

/** Action is In library, Requested, or the add or request button. */
function Action({ item, onAsk, compact }: { item: LookupResult; onAsk: (i: LookupResult) => void; compact?: boolean }) {
  const { can } = useAccount();
  const nav = useNavigate();
  if (item.existingSeriesId) return compact ? <Badge tone="ok"><Check className="size-3" />{t("In library")}</Badge> : null;
  if (can("library.add")) {
    return (
      <Button size="sm" icon={<PlusCircle className="size-4" />} onClick={() => nav(`/add/${item.moduleId}/${encodeURIComponent(item.id)}/sources`)}>
        {t("Add…")}
      </Button>
    );
  }
  if (!can("requests.create")) return null;
  if (item.request?.mine) return <Badge tone="info"><Check className="size-3" />{t("Requested")}</Badge>;
  return (
    <Button size="sm" variant="primary" icon={<PlusCircle className="size-4" />} onClick={() => onAsk(item)}>
      {item.request ? t("Request too") : t("Request")}
    </Button>
  );
}

/** TitleAction is Action with its own request dialog. */
export function TitleAction({ item, onDone }: { item: LookupResult; onDone: () => void }) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Action item={item} onAsk={() => setAsking(true)} />
      {asking && <AskModal result={item} onClose={() => setAsking(false)} onDone={onDone} />}
    </>
  );
}

function RelatedRow({ item, language, onAsk }: { item: Item; language?: string; onAsk: (i: LookupResult) => void }) {
  const meta = [item.relation ? relationName(item.relation) : "", item.format ? formatName(item.format) : "", item.year ? String(item.year) : ""].filter(Boolean).join(" · ");
  const body = (
    <>
      <Cover src={coverOf(item)} alt="" className="aspect-[2/3] w-9 shrink-0 rounded-sm" />
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 text-sm font-medium leading-snug" title={item.title}>{item.title}</span>
        <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted">{meta}<RatingPill rating={item.rating} /></span>
      </span>
    </>
  );
  return (
    <div className="flex min-h-16 items-center gap-2.5 rounded-lg border border-border bg-panel py-2 pl-2 pr-3">
      <ItemLink item={item} language={language} className="flex min-w-0 flex-1 items-center gap-2.5 hover:text-accent-2">{body}</ItemLink>
      <Action item={item} onAsk={onAsk} compact />
    </div>
  );
}

function Card({ item, language, onAsk }: { item: Item; language?: string; onAsk: (i: LookupResult) => void }) {
  const cover = (
    <>
      <Cover src={coverOf(item)} alt={item.title} className="aspect-[2/3] w-full" />
      {item.existingSeriesId ? (
        <span className="absolute left-1.5 top-1.5 inline-flex items-center gap-1 rounded-full bg-ok px-2 py-0.5 text-xs font-semibold text-bg shadow">
          <Check className="size-3" />{t("In library")}
        </span>
      ) : item.request?.mine ? (
        <span className="absolute left-1.5 top-1.5 rounded-full bg-info px-2 py-0.5 text-xs font-semibold text-bg shadow">{t("Requested")}</span>
      ) : null}
      {item.rating && <RatingPill rating={item.rating} className="absolute bottom-1.5 left-1.5 border-none bg-black/80 text-white" />}
    </>
  );
  const title = <span className="line-clamp-2 text-sm font-medium leading-snug" title={item.title}>{item.title}</span>;
  return (
    <div className="flex w-32 shrink-0 flex-col gap-1.5 sm:w-36">
      <ItemLink item={item} language={language} className="flex flex-col gap-1.5 hover:text-accent-2">
        <span className="relative block">{cover}</span>
        {title}
      </ItemLink>
      <span className="line-clamp-2 text-xs text-muted">{why(item)}</span>
      {!item.request?.mine && <Action item={item} onAsk={onAsk} />}
    </div>
  );
}
