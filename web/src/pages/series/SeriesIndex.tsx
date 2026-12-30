import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { useNavigationType } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { CheckSquare, Inbox, Layers, LayoutGrid, List, MoreHorizontal, Plus, RefreshCw, Settings2, X } from "lucide-react";
import { api, apiUrl, unwrap, type Series } from "../../api/client";
import { useProfiles, usePushCommand, useRootFolders, useSeriesPages, useSeriesSearch } from "../../api/queries";
import { ActionButton, SheetActions, type RowAction } from "../../components/list/actions";
import { DataList, firstNames, SelectionBar, Sentinel } from "../../components/list/DataList";
import { TopBarActions } from "../../components/TopBar";
import { FilterPanel, SearchBar } from "../../components/list/filters";
import { GroupSheet, HeaderMenus, PageChoices } from "../../components/list/settings";
import { Popover } from "../../components/Popover";
import { Button, ButtonLink, EmptyState, ErrorBox, Sheet } from "../../components/ui";
import { useAccount } from "../../lib/account";
import { useDocumentTitle } from "../../lib/documentTitle";
import { bytes, languageName } from "../../lib/format";
import { genreName } from "../../lib/genres";
import { t } from "../../lib/i18n/core";
import { parseQuery, serverQuery, setRules, type FilterField } from "../../lib/listQuery";
import { useListView, type ListSource } from "../../lib/listView";
import { useReachable } from "../../lib/offline/connection";
import { useSavedChapters } from "../../lib/offline/store";
import { readingListName, readingStatusName, readingStatuses, useReadingLists, type ReadingStatus } from "../../lib/readingLists";
import { scrollBox } from "../../lib/scroll";
import { useToast } from "../../lib/toast";
import { useUIMode, useUIPreferences } from "../../lib/uiPreferences";
import { sessionState, useListParam, useStoredListParam } from "../../lib/urlState";
import { useSettled } from "../../lib/useServerList";
import { RequestSearch } from "../requests/Requests";
import { ContinueReading } from "./ContinueReading";
import { LibraryCards, LibraryCardsLoading } from "./LibraryCards";
import { libraryColumns, libraryGroupings, titleOf } from "./libraryColumns";
import { serverSort, sorts, viewSort, type Order, type Sort } from "./librarySort";
import { useMassEdit } from "./Organize";
import { SetupChecklist } from "./SetupChecklist";
import { SortFolds, SortMenu, voteChoices, votesNumber } from "./SortMenu";
import { useLibraryText } from "./useLibraryText";

const stateKey = (name: string) => `mangarr:library:${name}`;
const defaultColumns = ["status", "chapters", "latest", "size", "added"];
const phoneColumns = ["chapters", "size", "status", "missing"];

/** scrollerOf is what scrolls the titles inside el: the table's own box, a box around the page, or in a phone's browser tab the page itself. */
const scrollerOf = (el: HTMLElement) => el.querySelector("[data-scroller]") ?? scrollBox(el) ?? document.scrollingElement!;

/** useKeptPlace puts the page, or the table inside it, back where it was when someone returns with Back. */
function useKeptPlace(ready: boolean, table: boolean) {
  const back = useNavigationType() === "POP";
  const box = useRef<HTMLDivElement>(null);
  const done = useRef(false);
  useLayoutEffect(() => {
    if (!ready || done.current || !box.current) return;
    done.current = true;
    const place = back ? sessionState.get(stateKey("place"), 0) : 0;
    if (place > 0) scrollerOf(box.current).scrollTop = place;
  }, [ready]);
  useEffect(() => {
    if (!ready || !box.current) return;
    const scroller = scrollerOf(box.current);
    // the page's own scrolling is told to the document
    const says = scroller === document.scrollingElement ? document : scroller;
    let at = scroller.scrollTop;
    const moved = () => { at = scroller.scrollTop; };
    says.addEventListener("scroll", moved, { passive: true });
    return () => {
      says.removeEventListener("scroll", moved);
      sessionState.set(stateKey("place"), at);
    };
  }, [table, ready]);
  return box;
}

export function SeriesIndex() {
  const { data: roots } = useRootFolders();
  const { data: profiles } = useProfiles();
  const { editing } = useUIMode();
  const account = useAccount();
  const toast = useToast();
  const manage = account.can("library.edit") && editing;
  // adding is offered in both modes: it's how a title gets into the library
  const adds = account.can("library.add");
  // people who ask for titles instead of adding them
  const requester = !adds && account.can("requests.create");
  const requests = account.can("requests.manage");
  const seesOthersLists = account.can("library.manage");
  const push = usePushCommand();
  useDocumentTitle(t("Series"));
  // what the account chose before lists kept their own settings
  const { preferences, save: saveUI } = useUIPreferences();
  const ui = preferences.options ?? {};
  const saveOption = (options: typeof ui) => void saveUI({ options }).catch(() => undefined);

  const [mode, setMode] = useState<"posters" | "table">(() => (localStorage.getItem("seriesView") as "posters" | "table") || ui.libraryView || "posters");
  const chooseMode = (v: "posters" | "table") => {
    setMode(v);
    localStorage.setItem("seriesView", v);
    saveOption({ libraryView: v });
  };
  const table = mode === "table";
  const library = (id: number) => { const r = roots?.find((x) => x.id === id); return r?.name || r?.path || t("Removed library"); };
  const usual = viewSort((sorts as readonly string[]).includes(ui.librarySort ?? "") ? (ui.librarySort as Sort) : "title", "");
  const own = useListView<Series>({
    id: "library",
    columns: libraryColumns({ edit: manage, requests, library, profiles: new Map((profiles ?? []).map((p) => [p.id, p.name])) }),
    shown: ui.libraryColumns?.length ? ui.libraryColumns : defaultColumns,
    phoneShown: phoneColumns,
    groupings: libraryGroupings(library),
    usual,
    pageSizes: [24, 48, 96],
  });
  const { pageSize } = own;

  // whose lists the list filter means, for people who manage the library
  const { data: owners } = useQuery({ queryKey: ["reading-lists", "owners"], queryFn: () => unwrap(api.GET("/api/v1/reading-lists/owners")), enabled: seesOthersLists });
  const ownerName = (o: { displayName?: string; username: string }) => o.displayName || o.username;
  const typedOwner = parseQuery(own.text, [{ key: "owner" }]).rules[0]?.any[0]?.[0]?.toLowerCase();
  const owner = seesOthersLists && typedOwner ? owners?.find((o) => ownerName(o).toLowerCase() === typedOwner)?.id : undefined;
  const { data: lists } = useReadingLists(!!account.account, owner);
  const [requesters, setRequesters] = useState<{ id: number; name: string }[]>();

  const [text, setText] = useLibraryText(own.text, own.setText, (field, id) => {
    if (field === "library") return roots && library(Number(id));
    if (field === "owner") { const o = owners?.find((x) => String(x.id) === id); return owners && (o ? ownerName(o) : ""); }
    if (field === "by") return id === "none" ? id : requesters && (requesters.find((r) => String(r.id) === id)?.name ?? id);
    if ((readingStatuses as readonly string[]).includes(id)) return id;
    const l = lists?.lists?.find((x) => String(x.id) === id);
    return lists && (l ? readingListName(l) : "");
  });
  // a sort in the address, from a link, goes before the saved one
  const [sortParam, setSortParam] = useListParam("sort");
  const [orderParam, setOrderParam] = useListParam("order");
  const linked = (sorts as readonly string[]).includes(sortParam);
  const { sort, order } = serverSort(linked ? viewSort(sortParam as Sort, orderParam as Order | "") : own.sort || usual);
  const setSort = (by: Sort, next: Order | "") => {
    if (linked) { setSortParam(""); setOrderParam(""); }
    own.setSort(viewSort(by, next));
  };
  // whose score shows, and how many votes it needs: each person's own choice, on every device of theirs
  const [scoreParam, setScoreOnly] = useStoredListParam("score", ui.libraryScoreFrom ?? "", stateKey("score"));
  const scoreFrom = /^[a-z]+$/.test(scoreParam) ? scoreParam : "";
  const setScore = (v: string) => { setScoreOnly(v); saveOption({ libraryScoreFrom: v }); };
  const [minVotes, setMinVotesOnly] = useStoredListParam("minVotes", (voteChoices as readonly string[]).includes(ui.libraryMinVotes ?? "") ? ui.libraryMinVotes ?? "" : "", stateKey("minVotes"), voteChoices);
  const setMinVotes = (v: string) => { setMinVotesOnly(v); saveOption({ libraryMinVotes: v }); };

  // the page is in the address, so Back returns to it
  const [pageParam, setPageParam] = useListParam("page", "1");
  const page = Math.max(1, Number(pageParam) || 1);
  const setPage = (n: number) => { setPageParam(String(n)); if (box.current) scrollerOf(box.current).scrollTop = 0; };
  const { groups } = own;

  // the filters' options come with the answer, so the last one is kept
  const [answer, setAnswer] = useState<{ languages: string[]; genres: string[] }>({ languages: [], genres: [] });
  const typed = (key: string) => parseQuery(text, [{ key }]).rules.length > 0;
  const many = (key: string, n: number) => n > 1 || typed(key);
  const choice = (key: string, label: string, options: FilterField["options"], more?: Partial<FilterField<Series>>): FilterField<Series> => ({ key, label, kind: "choice", options, ...more });
  const number = (key: string, label: string, kind: FilterField["kind"] = "number", hint?: string): FilterField<Series> => ({ key, label, kind, hint });
  const listOptions = [
    ...(lists?.statuses ?? []).filter((x) => x.count > 0).map((x) => ({ value: x.status, label: readingStatusName(x.status as ReadingStatus) })),
    ...(lists?.lists ?? []).filter((x) => x.count > 0).map((x) => ({ value: readingListName(x), label: readingListName(x), send: String(x.id) })),
  ];
  const yesNo = [{ value: "yes", label: t("Yes") }, { value: "no", label: t("No") }];
  // the most used first
  const filters: FilterField<Series>[] = [
    choice("status", t("Status"), [{ value: "ongoing", label: t("Ongoing") }, { value: "completed", label: t("Completed") }, { value: "hiatus", label: t("Hiatus") }, { value: "cancelled", label: t("Cancelled") }]),
    choice("reading", t("Reading"), [{ value: "unstarted", label: t("Not started") }, { value: "reading", label: t("Started reading") }, { value: "finished", label: t("Finished") }, { value: "unread", label: t("With unread chapters") }]),
    choice("genre", t("Genres and tags"), answer.genres.map((g) => ({ value: g, label: genreName(g) })), { multi: true }),
    ...(many("list", listOptions.length + 1) && (listOptions.length > 0 || typed("list")) ? [choice("list", t("List"), listOptions, { multi: true })] : []),
    choice("downloads", t("Downloads"), [{ value: "missing", label: t("Missing chapters") }, { value: "complete", label: t("All downloaded") }, { value: "none", label: t("Nothing downloaded yet") }]),
    ...(many("language", answer.languages.length) ? [choice("language", t("Language"), answer.languages.map((l) => ({ value: l, label: languageName(l) })))] : []),
    ...(many("library", roots?.length ?? 0) ? [choice("library", t("Library"), (roots ?? []).map((r) => ({ value: r.name || r.path, label: r.name || r.path })))] : []),
    choice("following", t("Following"), yesNo),
    choice("monitored", t("Monitored"), yesNo),
    ...(requests && (requesters?.length || typed("by")) ? [choice("by", t("Requested by"), [...(requesters ?? []).map((r) => ({ value: r.name, label: r.name })), { value: "none", label: t("Nobody") }])] : []),
    ...(seesOthersLists && (owners?.some((o) => o.id !== account.account?.id) || typed("owner")) ? [choice("owner", t("Whose lists"), (owners ?? []).filter((o) => o.id !== account.account?.id).map((o) => ({ value: ownerName(o), label: ownerName(o) })))] : []),
    number("score", t("Rating"), "number", ">7"),
    number("votes", t("Votes"), "number", ">100"),
    number("year", t("Year"), "number", ">2015"),
    number("chapters", t("Chapters"), "number", ">50"),
    number("missing", t("Missing"), "number", ">0"),
    number("size", t("Size"), "size"),
    number("added", t("Days since added"), "days"),
    number("read", t("Days since last read"), "days"),
  ];
  const fields = filters as unknown as FilterField<never>[];

  const sent = useSettled(serverQuery(setRules(text, "owner", []), fields));
  const { words } = parseQuery(text, fields);
  const search = {
    q: sent || undefined,
    sort,
    order,
    group: groups.map((g) => g.id).join(",") || undefined,
    listUser: owner,
    scoreFrom: scoreFrom || undefined,
    minVotes: Number(minVotes) || undefined,
  };
  // a filter by list is asked for once its lists are known by id
  const ready = !typed("list") || !!lists;
  const paged = useSeriesSearch({ ...search, page, pageSize }, ready && !own.endless);
  const endless = useSeriesPages({ ...search, pageSize }, ready && own.endless);
  const from = own.endless ? endless : paged;
  const data = own.endless ? endless.data?.pages[0] : paged.data;
  const loaded = useMemo(() => (own.endless ? endless.data?.pages.flatMap((p) => p.items) : paged.data?.items) ?? [], [own.endless, endless.data, paged.data]);
  useEffect(() => {
    if (!data) return;
    setAnswer({ languages: data.languages ?? [], genres: data.genres ?? [] });
    if (data.requesters) setRequesters(data.requesters);
  }, [data]);
  // until the answer to a new grouping comes, the titles stand under their old headings
  const grouped = useRef(groups);
  if (!from.isPlaceholderData) grouped.current = groups;
  const box = useKeptPlace(loaded.length > 0, table);

  // another search, order or grouping starts from the first page
  const start = JSON.stringify([search, pageSize]);
  const [startOf, setStartOf] = useState(start);
  useEffect(() => {
    if (startOf === start) return;
    setStartOf(start);
    if (page > 1) setPage(1);
  }, [start]);
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / pageSize));
  useEffect(() => {
    if (!own.endless && data?.total && !paged.isPlaceholderData && page > pages) setPageParam(String(pages));
  }, [data, page, pages]);

  // offline, the library keeps to the series with chapters saved on this device
  const reachable = useReachable();
  const saved = useSavedChapters();
  const savedSeries = useMemo(() => new Set(Object.values(saved).map((c) => c.seriesId)), [saved]);
  const list = !reachable && savedSeries.size > 0 ? loaded.filter((s) => savedSeries.has(s.id)) : loaded;

  const [selecting, setSelecting] = useState(false);
  // selected maps id to title, so the bar can list series from other pages
  const [selected, setSelected] = useState<Map<number, string>>(new Map());
  const [lastClicked, setLastClicked] = useState<number | null>(null);
  const [selectingAll, setSelectingAll] = useState(false);
  const stopSelecting = () => { setSelecting(false); setSelected(new Map()); };
  useEffect(() => { if (!manage) stopSelecting(); }, [manage]);
  // a shift-click range starts on this page, not where the last one was clicked
  useEffect(() => setLastClicked(null), [start, page]);
  /** toggle flips one series; shift+click sets the whole range from the last click the same way. */
  const toggle = (idx: number, shift = false) => {
    const s = list[idx];
    setSelected((cur) => {
      const n = new Map(cur);
      const on = !cur.has(s.id);
      const last = lastClicked !== null && lastClicked < list.length ? lastClicked : null;
      const [a, b] = shift && last !== null ? [Math.min(last, idx), Math.max(last, idx)] : [idx, idx];
      for (let i = a; i <= b; i++) on ? n.set(list[i].id, titleOf(list[i])) : n.delete(list[i].id);
      return n;
    });
    setLastClicked(idx);
  };
  /** allMatching finds every title of the search, also on pages not loaded. */
  const allMatching = async () => {
    const all: Series[] = [];
    for (let p = 1; ; p++) {
      const r = await unwrap(api.GET("/api/v1/series/search", { params: { query: { ...search, page: p, pageSize: 100 } } }));
      all.push(...r.items);
      if (r.items.length < 100 || all.length >= r.total) return all;
    }
  };
  const selectAllMatching = async () => {
    setSelectingAll(true);
    try {
      setSelected(new Map((await allMatching()).map((s) => [s.id, titleOf(s)])));
    } catch (e) {
      toast.fromError(e);
    } finally {
      setSelectingAll(false);
    }
  };
  const massEdit = useMassEdit();

  // on a computer the filters are a column that stays open, also next time; elsewhere they open over the page
  const { phone, device } = own;
  const [columnOpen, setColumnOpen] = useState(() => localStorage.getItem(stateKey("filtersOpen")) === "1");
  const [overOpen, setOverOpen] = useState(false);
  const panelOpen = device === "computer" ? columnOpen : overOpen;
  const openPanel = (open: boolean) => {
    if (device !== "computer") return setOverOpen(open);
    setColumnOpen(open);
    try {
      localStorage.setItem(stateKey("filtersOpen"), open ? "1" : "");
    } catch {
      /* private mode */
    }
  };
  const [sheet, setSheet] = useState<"" | "menu" | "group">("");
  const [cardMenu, setCardMenu] = useState(false);
  const cardButton = useRef<HTMLButtonElement>(null);

  const total = data?.total ?? 0;
  const countText = total === 1 ? t("1 title") : t("{count} titles", { count: total });
  const narrowed = !!text || !!minVotes;
  const add: RowAction | undefined = adds
    ? { label: t("Add series"), icon: <Plus className="size-4" />, to: "/add", primary: true }
    : requester ? { label: t("Request a title"), icon: <Inbox className="size-4" />, to: words ? `/requests?tab=ask&q=${encodeURIComponent(words)}` : "/requests?tab=ask", primary: true } : undefined;
  const select: RowAction = { label: selecting ? t("Stop selecting") : t("Select"), icon: <CheckSquare className="size-4" />, run: () => (selecting ? stopSelecting() : setSelecting(true)) };
  const check: RowAction = { label: t("Check now"), icon: <RefreshCw className="size-4" />, run: () => push.mutate({ name: "RefreshSources", label: t("Checking sources for new chapters") }) };
  const views = [{ id: "posters", label: t("Covers"), icon: <LayoutGrid className="size-4" /> }, { id: "table", label: t("Table"), icon: <List className="size-4" /> }] as const;
  const phoneMenu: RowAction[] = [
    ...(add ? [add] : []),
    ...(table ? [] : [{ label: t("Group by"), icon: <Layers />, run: () => setSheet("group") }]), // a table's menu has its own
    ...views.filter((v) => v.id !== mode).map((v) => ({ label: v.id === "table" ? t("Show as a table") : t("Show as covers"), icon: v.icon, run: () => chooseMode(v.id) })),
    ...(manage ? (table ? [check] : [select, check]) : []),
  ];
  const round = "inline-flex size-10 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-panel-2 hover:text-fg max-sm:size-11";
  const ofCards = { ...own, config: { ...own.config, columns: own.config.columns.slice(0, 1) } };

  const cardActions = selecting && selected.size > 0
    ? massEdit.actions([...selected.keys()], (gone) => setSelected((cur) => new Map([...cur].filter(([id]) => !gone.includes(id)))))
    : [];

  const searchBar = <SearchBar phone={phone} fields={fields} text={text} setText={setText} placeholder={phone ? t("Search titles") : undefined} found={data ? countText : undefined} open={panelOpen} onOpen={() => openPanel(!panelOpen)} />;
  const sorting = {
    sort,
    order,
    onSort: setSort,
    requests,
    score: scoreFrom || (data?.scoreFrom ?? "average"),
    picked: scoreFrom,
    providers: data?.scoreProviders ?? [],
    onScore: setScore,
    minVotes,
    onMinVotes: setMinVotes,
    hidden: data?.hiddenByVotes ?? 0,
  };
  const sortMenu = !phone && <SortMenu {...sorting} />;
  const viewSwitch = (
    <div className="inline-flex shrink-0 overflow-hidden rounded-lg border border-border" role="group" aria-label={t("View")}>
      {views.map((v) => <button key={v.id} type="button" aria-pressed={mode === v.id} aria-label={v.label} title={v.label} onClick={() => chooseMode(v.id)} className={clsx("inline-flex h-9.5 w-9 items-center justify-center", mode === v.id ? "bg-border text-fg" : "bg-panel text-muted hover:text-fg")}>{v.icon}</button>)}
    </div>
  );
  const pageButtons = (
    <>
      {manage && <button type="button" title={t("Check sources for new chapters now")} aria-label={t("Check now")} onClick={check.run} className={round}><RefreshCw className="size-4" /></button>}
      {add && <ActionButton action={add} size="md" className="h-10!" />}
    </>
  );
  const votesChip = minVotes && (
    <span className="inline-flex h-7 items-center gap-1 rounded-full bg-accent/15 pl-3 pr-1 text-xs text-accent-2">
      {t("At least {count} votes", { count: votesNumber(minVotes) })}
      <button type="button" onClick={() => setMinVotes("")} aria-label={t("Remove the minimum votes")} className="inline-flex size-5 items-center justify-center rounded-full hover:bg-accent/25"><X className="size-3" /></button>
    </span>
  );
  const nothing = !narrowed ? (
    account.isAdmin ? <SetupChecklist /> : (
      <EmptyState title={t("No series yet")}>
        {account.can(["library.add", "requests.manage"]) ? (
          <ButtonLink to="/add" variant="primary">{t("Add series")}</ButtonLink>
        ) : requester ? (
          <ButtonLink to="/requests?tab=ask" variant="primary" icon={<Inbox className="size-4" />}>{t("Request a title")}</ButtonLink>
        ) : (
          t("The library is empty. Ask an admin to add series.")
        )}
      </EmptyState>
    )
  ) : <EmptyState title={t("No series match these filters")}>{t("Try a shorter title or clear one of the filters.")}</EmptyState>;
  const filterPanel = panelOpen && <FilterPanel device={device} onClose={() => openPanel(false)} found={countText} fields={fields} common={5} text={text} setText={setText} sorting={phone && <SortFolds {...sorting} />} />;
  const elsewhere = add && words.length > 1 && page === 1 && (
    <section aria-labelledby="request-results" className="mt-8">
      <h2 id="request-results" className="mb-1 text-lg font-semibold">{t("Not in the library?")}</h2>
      <p className="mb-3 text-sm text-muted">
        {adds ? t("Titles matching “{query}” you can add.", { query: words }) : t("Titles matching “{query}” you can ask for.", { query: words })}
      </p>
      <RequestSearch query={words} hideInput add={adds} />
    </section>
  );

  if (table) {
    const source: ListSource<Series> = {
      rows: list,
      found: total,
      total,
      loading: from.isLoading || !ready,
      error: from.error,
      pageSize,
      more: own.endless && endless.hasNextPage ? () => void (endless.isFetchingNextPage || endless.fetchNextPage()) : undefined,
      keys: async () => (await allMatching()).map((s) => ({ key: String(s.id), of: titleOf(s) })),
    };
    return (
      <div ref={box}>
        <h1 className="sr-only">{t("Series")}</h1>
        <DataList
          // the sort of a link and the page in the address go before the saved ones
          view={{ ...own, rowGroups: grouped.current, text, page, setPage, sort: viewSort(sort, order), setSort: (by) => { if (linked) { setSortParam(""); setOrderParam(""); } own.setSort(by); } }}
          source={source}
          rowKey={(s) => String(s.id)}
          label={t("Series")}
          count={(n) => (n === 1 ? t("1 title") : t("{count} titles", { count: n }))}
          bar={phone ? searchBar : <>{searchBar}{sortMenu}{viewSwitch}{pageButtons}</>}
          panel={filterPanel}
          above={votesChip && <div className="-mt-1 mb-3">{votesChip}</div>}
          summary={data && (manage ? t("{count}, {size} on disk", { count: countText, size: bytes(data.totalSize) }) : countText)}
          pageActions={phone ? phoneMenu : []}
          coverOf={(s) => s.coverUrl && apiUrl(s.coverUrl)}
          rowTitle={titleOf}
          rowLink={(s) => `/series/${s.id}`}
          actions={manage ? (s) => massEdit.rowActions(s.id) : undefined}
          bulk={manage ? (sel) => massEdit.actions(sel.keys.map(Number), (gone) => sel.drop(gone.map(String))) : undefined}
          empty={nothing}
        />
        {elsewhere}
        {massEdit.dialogs}
      </div>
    );
  }

  return (
    <div ref={box} className={clsx(phone && cardActions.length > 0 && "pb-40")}>
      <h1 className="sr-only">{t("Series")}</h1>
      {cardActions.length > 0 && !phone ? (
        <SelectionBar
          count={selected.size}
          said={firstNames([...selected.values()])}
          actions={cardActions}
          clear={() => setSelected(new Map())}
        />
      ) : (
        <div className="mb-4 flex items-center gap-2 max-sm:gap-1.5">
          {searchBar}
          {sortMenu}
          {phone ? phoneMenu.length > 0 && (
            <TopBarActions><button type="button" aria-label={t("More actions")} aria-expanded={sheet === "menu"} onClick={() => setSheet("menu")} className={round}><MoreHorizontal className="size-5" /></button></TopBarActions>
          ) : (
            <>
              <HeaderMenus view={ofCards} className="[&>button]:size-10 [&>button]:rounded-lg" />
              <button ref={cardButton} type="button" title={t("Card settings")} aria-label={t("Card settings")} aria-expanded={cardMenu} onClick={() => setCardMenu(!cardMenu)} className={clsx(round, cardMenu && "bg-panel-2 text-fg")}><Settings2 className="size-4" /></button>
              {cardMenu && (
                <Popover anchor={cardButton} label={t("Card settings")} onClose={() => setCardMenu(false)} className="w-72 p-4">
                  <h2 className="mb-3 text-sm font-semibold">{t("Card settings")}</h2>
                  <PageChoices view={own} label={t("Titles on a page")} />
                </Popover>
              )}
              {viewSwitch}
              {manage && <Button className="h-10!" aria-pressed={selecting} onClick={select.run}>{t("Select")}</Button>}
              {pageButtons}
            </>
          )}
        </div>
      )}
      {sheet === "menu" && <Sheet title={t("Series")} onClose={() => setSheet("")}><SheetActions actions={phoneMenu} done={() => setSheet("")} /></Sheet>}
      {sheet === "group" && <GroupSheet view={own} onClose={() => setSheet("")} />}
      <div className="flex items-start gap-5">
        <div className="min-w-0 flex-1">
          {(minVotes || selecting) && (
            <div className="-mt-1 mb-4 flex flex-wrap items-center gap-2">
              {votesChip}
              {selecting && (
                <span className="ml-auto flex flex-wrap items-center gap-2">
                  <Button size="sm" onClick={() => setSelected((cur) => new Map([...cur, ...list.map((s) => [s.id, titleOf(s)] as [number, string])]))}>{t("All shown")}</Button>
                  {total > list.length && <Button size="sm" loading={selectingAll} onClick={() => void selectAllMatching()}>{t("Select all {count}", { count: total })}</Button>}
                  <Button size="sm" variant="primary" onClick={stopSelecting}>{t("Done")}</Button>
                </span>
              )}
            </div>
          )}
          {!narrowed && <ContinueReading />}
          {/* the bar's row is always there so showing it never moves the list; it only shows while a new filter or page loads, not on live refreshes */}
          <div className={clsx("mb-2 h-0.5 overflow-hidden rounded", from.isPlaceholderData ? "bg-panel-2" : "invisible")} aria-hidden={!from.isPlaceholderData}><div className="h-full w-1/3 animate-pulse rounded bg-accent" /></div>
          {(from.isLoading || !ready) && <LibraryCardsLoading />}
          {from.error && <ErrorBox error={from.error} />}
          {data && total === 0 && nothing}
          {list.length > 0 && <LibraryCards list={list} groups={grouped.current} manage={manage} languages={answer.languages.length > 1} selecting={selecting} selected={selected} onToggle={toggle} />}
          {own.endless && endless.hasNextPage && <Sentinel rows={loaded.length} more={() => void (endless.isFetchingNextPage || endless.fetchNextPage())} />}
          {!own.endless && total > pageSize && (
            <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
              <span className="mr-auto text-sm text-muted">{t("{from} to {to} of {total}", { from: (page - 1) * pageSize + 1, to: Math.min(page * pageSize, total), total: countText })}</span>
              <Button size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t("Previous")}</Button>
              <span className="px-2 text-sm text-muted">{t("Page {page} of {pages}", { page, pages })}</span>
              <Button size="sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>{t("Next")}</Button>
            </div>
          )}
          {data && total > 0 && !manage && (own.endless ? !endless.hasNextPage : total <= pageSize) && <p className="mt-6 text-center text-sm text-muted">{countText}</p>}
          {data && total > 0 && manage && (
            <p className="mt-6 text-center text-sm text-muted">
              {t(narrowed ? "{count} matching series · {size} on disk" : "{count} series · {size} on disk", { count: total, size: bytes(data.totalSize) })}
            </p>
          )}
          {elsewhere}
        </div>
        {filterPanel && <div className="sticky top-0 flex max-h-[calc(100dvh-3rem)] shrink-0">{filterPanel}</div>}
      </div>
      {phone && cardActions.length > 0 && <SelectionBar phone count={selected.size} said={firstNames([...selected.values()])} actions={cardActions} />}
      {massEdit.dialogs}
    </div>
  );
}
