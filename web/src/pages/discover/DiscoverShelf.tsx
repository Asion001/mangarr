import { useEffect, useMemo, useState } from "react";
import clsx from "clsx";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, RefreshCw, Sparkles } from "lucide-react";
import { Link, Navigate, useParams, useSearchParams } from "react-router";
import { ApiError, type S } from "../../api/client";
import { MoreMenu, type RowAction } from "../../components/list/actions";
import { DataList, Sentinel } from "../../components/list/DataList";
import { FilterPanel, SearchBar, SortFold } from "../../components/list/filters";
import { SortButton, viewAction, ViewMenu, type SortOption } from "../../components/list/settings";
import { TopBarMenu } from "../../components/TopBar";
import { Button, EmptyState, ErrorBox } from "../../components/ui";
import { useAccount } from "../../lib/account";
import { useDocumentTitle } from "../../lib/documentTitle";
import { languageName } from "../../lib/format";
import { genreName } from "../../lib/genres";
import { t, type MessageKey } from "../../lib/i18n/core";
import { useKeptPlace } from "../../lib/keptPlace";
import { useKeptText } from "../../lib/keptText";
import { parseQuery, serverQuery, type FilterField } from "../../lib/listQuery";
import { useListView, type ListSource } from "../../lib/listView";
import { formatName } from "../../lib/names";
import { useOldFilters } from "../../lib/useOldFilters";
import { useSettled } from "../../lib/useServerList";
import { coverGrid, LibraryCardsLoading } from "../series/LibraryCards";
import { previewPermissions, useOpenPreview } from "../series/Preview";
import { LibraryCard, SourceCard } from "./Discover";
import { libraryRow, shelfColumns, shownColumns, sourceRow, type ShelfRow } from "./shelfColumns";
import { shelfQueryOptions } from "./shelfQuery";
import { oldFilter, oldFilters, shelfKeys, shelfSort, shelfText, shelves, usualSort, type Shelf } from "./shelfState";
import { SourceProblems } from "./SourceProblems";
import { useTitleInfo } from "./titleInfo";

type Options = S["DiscoverShelfOptions"];

const names: Record<Shelf, MessageKey> = { recommendations: "Recommendations", "recently-updated": "Recently updated", popular: "Popular" };

export function DiscoverShelfPage() {
  const { shelf } = useParams();
  const { account } = useAccount();
  const viewer = `${account?.kind}:${account?.id}`;
  if (!shelves.includes(shelf as Shelf)) return <Navigate to="/discover" replace />;
  return <ShelfPage key={`${viewer}:${shelf}`} shelf={shelf as Shelf} viewer={viewer} />;
}

/** sortsOf are the orders a shelf offers, its usual one first. */
function sortsOf(shelf: Shelf): (SortOption & { desc?: boolean })[] {
  const updated = { id: "updated", label: t("Recently updated"), desc: true };
  if (shelf === "popular") return [{ id: "", label: t("Popularity"), fixed: true }, { ...updated, fixed: true }];
  const rest = [{ id: "added", label: t("Newest"), desc: true }, { id: "title", label: t("Title") }, { id: "rating", label: t("Rating"), desc: true }];
  return shelf === "recommendations" ? [{ id: "", label: t("Recommended"), fixed: true }, updated, ...rest] : [updated, ...rest];
}

/** filtersOf are the filters of a shelf; one with a single choice is left out until it is typed. */
function filtersOf(shelf: Shelf, options: Options | undefined, text: string): FilterField<ShelfRow>[] {
  const typed = (key: string) => parseQuery(text, [{ key }]).rules.length > 0;
  const choice = (key: string, label: string, values: string[] = [], say: (v: string) => string = (v) => v, more?: Partial<FilterField<ShelfRow>>): FilterField<ShelfRow> => ({ key, label, kind: "choice", options: values.map((value) => ({ value, label: say(value) })), ...more });
  const some = (field: FilterField<ShelfRow>, least = 2) => ((field.options?.length ?? 0) >= least || typed(field.key) ? [field] : []);
  const language = some(choice("language", t("Language"), options?.languages, languageName));
  const source = some(choice("source", t("Source"), options?.sources));
  const library = some(choice("library", t("Library"), options?.libraries));
  if (shelf === "popular") return [...language, ...source, choice("added", t("In library"), ["yes", "no"], (v) => (v === "yes" ? t("Yes") : t("No"))), ...library];
  const statuses: Record<string, string> = { ongoing: t("Ongoing"), completed: t("Completed"), hiatus: t("Hiatus"), cancelled: t("Cancelled") };
  return [
    choice("status", t("Status"), Object.keys(statuses), (v) => statuses[v]),
    choice("genre", t("Genres and tags"), options?.genres, genreName, { multi: true }),
    choice("format", t("Format"), ["manga", "manhwa", "manhua"], formatName),
    ...language,
    ...library,
    ...source,
    ...some(choice("tag", t("Library tag"), options?.tags, undefined, { multi: true }), 1),
    { key: "score", label: t("Rating"), kind: "number", hint: ">7" },
    { key: "year", label: t("Year"), kind: "number", hint: ">2015" },
    { key: "added", label: t("Days since added"), kind: "days" },
  ];
}

function ShelfPage({ shelf, viewer }: { shelf: Shelf; viewer: string }) {
  const popular = shelf === "popular";
  const name = t(names[shelf]);
  useDocumentTitle(name);
  const storageKey = `mangarr:discover:${viewer}:${shelf}`;
  const { can } = useAccount();
  const canPreview = can(previewPermissions);
  const { open, opening } = useOpenPreview();
  const press = (row: ShelfRow) => {
    const token = row.source?.previewToken;
    return canPreview && token && !row.seriesId ? () => void open(token, { discoverToken: token }) : undefined;
  };
  const view = useListView<ShelfRow>({
    id: `discover-${shelf}`,
    columns: shelfColumns(shelf, press, opening),
    shown: shownColumns[shelf].table,
    phoneShown: shownColumns[shelf].phone,
    usual: usualSort[shelf],
    orders: popular ? ["updated"] : [],
    covers: true,
    cursor: true,
  });
  const { device, phone, covers, setCovers } = view;

  // links from before the filters were text
  const [params] = useSearchParams();
  useOldFilters(oldFilters, (key, value) => oldFilter(shelf, key, value));
  const [text, setText] = useKeptText({ keys: shelfKeys[shelf], storageKey: `${storageKey}:filters`, text: view.text, setText: view.setText, own: params.has("q") || oldFilters.some((key) => params.has(key)) });
  // the choices come with a first page, so the last ones are kept
  const [options, setOptions] = useState<Options>();
  const filters = filtersOf(shelf, options, text);
  const fields = filters as unknown as FilterField<never>[];
  const { sent, words } = shelfText(shelf, text);
  const q = useSettled(serverQuery(sent, fields));

  const query = useInfiniteQuery(shelfQueryOptions(shelf, { q: q || undefined, ...shelfSort(shelf, view.sort) }, viewer));
  const { data, hasNextPage, isFetching, isError, fetchNextPage } = query;
  const qc = useQueryClient();
  const restart = () => void qc.resetQueries({ queryKey: ["discover", "shelf", viewer, shelf] });
  const first = data?.pages[0];
  useEffect(() => {
    if (first?.options) setOptions(first.options);
  }, [first]);
  const items = useMemo(() => data?.pages.flatMap((page) => page.popular) ?? [], [data]);
  const infoOf = useTitleInfo(items);
  const loaded = popular ? items.map((item) => sourceRow(item, infoOf(item))) : data?.pages.flatMap((page) => page.library.map(libraryRow)) ?? [];
  const rows = words.length ? loaded.filter((row) => words.every((word) => row.title.toLowerCase().includes(word))) : loaded;
  const errors = [...new Map((data?.pages ?? []).flatMap((page) => page.sourceErrors).map((error) => [error.source, error])).values()];
  const expired = query.error instanceof ApiError && query.error.status === 410;

  // words only look through what is loaded: scrolling on would read the sources to their end
  const goesOn = hasNextPage && !isError && !words.length;
  const more = () => void (isFetching || fetchNextPage({ cancelRefetch: false }));
  // a page can be empty and still have more after it
  const lastEmpty = !!data && !data.pages.at(-1)!.popular.length && !data.pages.at(-1)!.library.length;
  useEffect(() => {
    if (goesOn && lastEmpty && !isFetching) void fetchNextPage({ cancelRefetch: false });
  }, [goesOn, lastEmpty, isFetching, fetchNextPage]);
  const waiting = query.isPending || (!rows.length && goesOn);

  const count = (n: number) => (n === 1 ? t("1 title") : t("{count} titles", { count: n }));
  const total = first?.total ?? rows.length;
  const found = popular && hasNextPage ? (rows.length === 1 ? t("1 title so far") : t("{count} titles so far", { count: rows.length })) : count(total);

  const sorts = sortsOf(shelf);
  const sorted = view.sort || usualSort[shelf];
  const now = sorted.replace(/^-/, "");
  const down = sorted.startsWith("-");
  const pick = (id: string) => {
    const option = sorts.find((s) => s.id === id)!;
    const next = id === now && !option.fixed ? (down ? id : `-${id}`) : option.desc ? `-${id}` : id;
    view.setSort(next === usualSort[shelf] ? "" : next);
  };

  // on a computer the filters are a column that stays open, also next time; elsewhere they open over the page
  const openKey = "mangarr:discover:filtersOpen";
  const [columnOpen, setColumnOpen] = useState(() => localStorage.getItem(openKey) === "1");
  const [overOpen, setOverOpen] = useState(false);
  const panelOpen = device === "computer" ? columnOpen : overOpen;
  const openPanel = (on: boolean) => {
    if (device !== "computer") return setOverOpen(on);
    setColumnOpen(on);
    try {
      localStorage.setItem(openKey, on ? "1" : "");
    } catch {
      /* private mode */
    }
  };
  const filterPanel = panelOpen && <FilterPanel device={device} onClose={() => openPanel(false)} found={found} fields={fields} common={5} text={text} setText={setText} sorting={phone && <SortFold options={sorts} now={now} down={down} usual={!view.sort} pick={pick} />} />;

  const refresh: RowAction = { label: t("Refresh"), icon: <RefreshCw className="size-4" />, run: restart };
  const phoneMenu = [refresh, viewAction(covers, setCovers)];
  const heading = !phone && (
    <div className="flex shrink-0 items-center gap-1.5">
      <Link to="/discover" aria-label={t("Back to Discover")} title={t("Back to Discover")} className="-ml-2 inline-flex size-9 items-center justify-center rounded-md text-muted hover:bg-panel-2 hover:text-fg"><ArrowLeft className="size-5" /></Link>
      <h1 className="mr-2 text-lg font-semibold">{name}</h1>
    </div>
  );
  const searchBar = <SearchBar phone={phone} fields={fields} text={text} setText={setText} placeholder={phone ? t("Search titles") : undefined} found={data ? found : undefined} open={panelOpen} onOpen={() => openPanel(!panelOpen)} />;
  const bar = phone ? searchBar : (
    <>
      {device === "computer" && heading}
      {searchBar}
      <SortButton options={sorts} now={now} down={down} pick={pick} />
      <ViewMenu covers={covers} setCovers={setCovers} />
      <MoreMenu items={[refresh]} />
    </>
  );

  const again = isError && (
    <div role="alert" className="space-y-3">
      <ErrorBox error={expired ? t("This browsing session expired. Restart to load fresh results.") : query.error} />
      <div className="flex gap-2">
        {!expired && <Button onClick={() => void (query.isFetchNextPageError ? fetchNextPage() : query.refetch())}>{t("Try again")}</Button>}
        {(expired || !!data) && <Button onClick={restart}>{t("Restart browsing")}</Button>}
      </div>
    </div>
  );
  const above = (errors.length > 0 || (words.length > 0 && hasNextPage)) && (
    <div className="-mt-1 mb-3 flex flex-wrap items-center gap-x-4 gap-y-1">
      <SourceProblems errors={errors} retry={restart} busy={isFetching} />
      {words.length > 0 && hasNextPage && (
        <p className="flex flex-wrap items-center gap-2.5 text-sm text-muted">
          {t("Only the {count} titles loaded so far are searched.", { count: loaded.length })}
          <Button size="sm" className="max-md:h-10!" loading={isFetching} onClick={more}>{t("Load more")}</Button>
        </p>
      )}
    </div>
  );
  const nothing = text ? (
    <EmptyState title={t("No matching titles")} icon={<Sparkles className="size-8" />}>
      <p>{t("Try changing your filters or check back later.")}</p>
      <Button className="mt-3" onClick={() => setText("")}>{t("Clear filters")}</Button>
    </EmptyState>
  ) : <EmptyState title={t("Nothing to discover yet")} icon={<Sparkles className="size-8" />}>{t("Add series or enable source catalogs to fill this page.")}</EmptyState>;

  const box = useKeptPlace(`${storageKey}:place`, rows.length > 0, !covers);
  const top = <>{device === "tablet" && <div className="mb-3">{heading}</div>}{phone && <h1 className="sr-only">{name}</h1>}</>;

  if (!covers) {
    const source: ListSource<ShelfRow> = {
      rows,
      found: rows.length ? total : 0,
      total: rows.length ? total : 0,
      loading: waiting && !isError,
      pageSize: Math.max(1, rows.length),
      more: goesOn ? more : undefined,
      keys: async () => rows.map((row) => ({ key: row.key, of: row.title })),
    };
    return (
      <div ref={box}>
        {top}
        <DataList
          view={{ ...view, text, setText }}
          source={source}
          rowKey={(row) => row.key}
          label={name}
          count={count}
          bar={bar}
          panel={filterPanel}
          above={<>{above}{again && <div className="mb-3">{again}</div>}</>}
          summary={found}
          pageActions={phone ? phoneMenu : []}
          coverOf={(row) => row.cover}
          rowLink={(row) => (row.seriesId ? `/series/${row.seriesId}` : undefined)}
          rowRun={press}
          empty={isError ? null : nothing}
        />
      </div>
    );
  }

  return (
    <div ref={box}>
      {top}
      <div className="mb-4 flex items-center gap-2 max-sm:gap-1.5">{bar}</div>
      {phone && <TopBarMenu title={name} actions={phoneMenu} />}
      {above}
      <div className="flex items-start gap-5">
        <div className="min-w-0 flex-1">
          {/* the bar's row is always there so showing it never moves the covers */}
          <div className={clsx("mb-2 h-0.5 overflow-hidden rounded", query.isPlaceholderData ? "bg-panel-2" : "invisible")} aria-hidden={!query.isPlaceholderData}><div className="h-full w-1/3 animate-pulse rounded bg-accent" /></div>
          {rows.length > 0 && (
            <div className={`${coverGrid} [&>*]:[contain-intrinsic-size:auto_360px] [&>*]:[content-visibility:auto]`} role="group" aria-label={name} aria-busy={isFetching}>
              {rows.map((row) => (row.library ? <LibraryCard key={row.key} item={row.library} recommendation={shelf === "recommendations"} grid /> : <SourceCard key={row.key} item={row.source!} info={infoOf(row.source!)} preview={canPreview} grid />))}
            </div>
          )}
          {waiting && !isError && <LibraryCardsLoading />}
          {again && <div className="mt-5">{again}</div>}
          {!waiting && !isError && !rows.length && nothing}
          {rows.length > 0 && goesOn && <Sentinel rows={rows.length} more={more} />}
          {rows.length > 0 && !hasNextPage && !isError && <p role="status" className="mt-6 text-center text-sm text-muted">{found}</p>}
        </div>
        {filterPanel && <div className="sticky top-0 flex max-h-[calc(100dvh-3rem)] shrink-0">{filterPanel}</div>}
      </div>
    </div>
  );
}
