import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { Link, useHref, useNavigate } from "react-router";
import clsx from "clsx";
import { ArrowDown, ArrowLeft, ArrowUp, ArrowUpDown, Check, ChevronRight, ChevronsUpDown, Columns3, Layers, MoreHorizontal } from "lucide-react";
import { apiUrl } from "../../api/client";
import { t } from "../../lib/i18n/core";
import type { FilterField } from "../../lib/listQuery";
import { nextSort, type Column, type Grouping, type ListSource, type ListView, type RowKey } from "../../lib/listView";
import { useToast } from "../../lib/toast";
import { Cover } from "../Cover";
import { Button, ErrorBox, Loading, Sheet, sheetRow } from "../ui";
import { ActionButton, MoreMenu, RowActions, SheetActions, type RowAction } from "./actions";
import { TopBarActions } from "../TopBar";
import { FilterPanel, SearchBar } from "./filters";
import { ColumnSheet, GroupSheet, HeaderMenus, SortSheet, ViewSort } from "./settings";

/** TitleItem is one title of a list with titles on the left. */
export type TitleItem = {
  id: string;
  seriesId?: number | null;
  title: string;
  note?: ReactNode;
  count: number;
  /** section puts it under a heading, like "Needs attention" */
  section?: string;
};

export type TitleList = {
  items: TitleItem[];
  loading?: boolean;
  /** current is the open title; on a phone "" is the list of titles */
  current: string;
  choose: (id: string) => void;
  /** summary stands above the titles, like "10 titles, 192 chapters" */
  summary: string;
  /** sort is the menu titles are ordered by */
  sort?: { label: string; items: RowAction[] };
  sub?: (item: TitleItem) => ReactNode;
  actions?: (item: TitleItem) => RowAction[];
  /** keys lists a title's rows under the search, to select all of them */
  keys: (id: string) => Promise<RowKey[]>;
};

export type Selection = { keys: string[]; /** rows are the same with the title each belongs to */ rows: RowKey[]; clear: () => void; /** drop takes some out, like rows that are gone */ drop: (keys: string[]) => void };

export type DataListProps<T> = {
  view: ListView<T>;
  source: ListSource<T>;
  rowKey: (row: T) => string;
  /** heading is the page's name beside the search, for pages without tabs above */
  heading?: string;
  /** section names the list on a page with more than one */
  section?: { title: string; note?: ReactNode };
  /** intro says what the page is, where there is no search bar */
  intro?: ReactNode;
  /** lead is a control before the name in a table, like an on switch; on a phone it belongs in the row's sheet */
  lead?: { label: string; cell: (row: T) => ReactNode };
  /** label names the list for screen readers */
  label: string;
  /** count says a number of rows in words: "192 chapters" */
  count: (n: number) => string;
  filters?: FilterField<T>[];
  /** common is how many filters show before "more filters" */
  common?: number;
  placeholder?: string;
  /** search: false leaves the search bar out, for lists of a few rows */
  search?: boolean;
  /** bar stands in the search bar's place, for a page with a search row of its own; panel is that page's filters */
  bar?: ReactNode;
  panel?: ReactNode;
  /** above is what else stands between the search row and the list */
  above?: ReactNode;
  /** summary is said under the table instead of which rows are shown */
  summary?: ReactNode;
  /** rowLink is the page a row opens, instead of its tap action; rowRun does what a row without one is pressed for */
  rowLink?: (row: T) => string | undefined;
  rowRun?: (row: T) => (() => void) | undefined;
  actions?: (row: T) => RowAction[];
  /** bulk are the actions on a selection; without them rows can't be selected */
  bulk?: (selection: Selection) => RowAction[];
  /** pageActions are the page's own, beside the search bar and in a phone's menu */
  pageActions?: RowAction[];
  /** coverOf is the title whose cover stands before the name, or a picture's address */
  coverOf?: (row: T) => number | string | null | undefined;
  titles?: TitleList;
  /** rowTitle is the title a row belongs to, for the count beside each title; without titles it names the selected rows */
  rowTitle?: (row: T) => string;
  /** seriesName is the title of a row whose own name says only its chapter: shown when rows aren't grouped by title */
  seriesName?: (row: T) => string;
  empty: ReactNode;
  /** tint marks a row that stands out, like the chapter to read next */
  tint?: (row: T) => boolean;
  /** detail opens under a table's row while it returns something */
  detail?: (row: T) => ReactNode;
  /** rowSheet is what a phone's row opens, instead of the list of actions */
  rowSheet?: (row: T, close: () => void) => ReactNode;
  /** focus is the key of a row to go to and outline */
  focus?: string;
  /** fill keeps the page still and scrolls inside the table */
  fill?: boolean;
  className?: string;
};

export const seriesCover = (id: number) => apiUrl(`/api/v1/series/${id}/cover`);

/** SmallCover is a title's cover by its id, or a picture by its address. */
export function SmallCover({ id, className = "w-7" }: { id?: number | string | null; className?: string }) {
  return <Cover src={typeof id === "string" ? id : id ? seriesCover(id) : undefined} alt="" className={clsx("aspect-[2/3] shrink-0 rounded-sm", className)} />;
}

/** TitleLink opens a title's page; a removed title, or a picture that is no title's, is only text. */
export function TitleLink({ id, className, children }: { id?: number | string | null; className?: string; children: ReactNode }) {
  if (typeof id !== "number" || !id) return <span className={className}>{children}</span>;
  return <Link to={`/series/${id}`} className={clsx(className, "hover:text-accent-2")}>{children}</Link>;
}

/** foldLabel names the arrow that folds a group, apart from the link beside it. */
function foldLabel<T>(g: Grouping<T>, row: T) {
  const head = g.head(row);
  return typeof head === "string" ? `${g.label}: ${head}` : g.label;
}

/** useFill is how tall a box may be to end at the bottom of the window. */
function useFill(on: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number>();
  useLayoutEffect(() => {
    if (!on) return setHeight(undefined);
    const measure = () => {
      const el = ref.current;
      if (!el) return;
      const scroller = el.closest("main");
      const top = el.getBoundingClientRect().top + (scroller?.scrollTop ?? 0);
      const foot = el.nextElementSibling instanceof HTMLElement ? el.nextElementSibling.offsetHeight : 0;
      setHeight(Math.max(320, Math.floor(window.innerHeight - top - foot - 24)));
    };
    measure();
    const watch = new ResizeObserver(measure);
    if (ref.current?.parentElement) watch.observe(ref.current.parentElement);
    window.addEventListener("resize", measure);
    return () => {
      watch.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [on]);
  return [ref, height] as const;
}

/** useRaisedToasts keeps the messages in the corner above a bar at the bottom of the screen. */
function useRaisedToasts() {
  const [bar, setBar] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!bar) return;
    const root = document.documentElement.style;
    const watch = new ResizeObserver(() => root.setProperty("--bar-h", `${bar.offsetHeight}px`));
    watch.observe(bar);
    return () => {
      watch.disconnect();
      root.removeProperty("--bar-h");
    };
  }, [bar]);
  return setBar;
}

/** Sentinel asks for more rows shortly before the end of the list comes into view. */
export function Sentinel({ more, rows }: { more: () => void; rows: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef(more);
  useEffect(() => {
    latest.current = more;
  });
  useEffect(() => {
    if (!ref.current) return;
    const seen = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && latest.current());
    seen.observe(ref.current);
    return () => seen.disconnect();
  }, [rows]);
  return <div className="relative"><div ref={ref} aria-hidden className="pointer-events-none absolute bottom-0 h-150 w-px" /><p className="py-3 text-center text-xs text-muted">{t("Loading more…")}</p></div>;
}

/** onControl says a click was for something in the row with a job of its own. */
function onControl(e: MouseEvent<HTMLElement>) {
  const at = e.target as Element;
  // a menu's clicks come here too, though it stands outside the row
  return e.defaultPrevented || !e.currentTarget.contains(at) || !!at.closest("a, button, input, select, textarea, label, summary, [data-still]");
}

/** useRowPress does what a row is for when it is clicked beside its own links and buttons; a page opens in a new tab with ctrl or cmd. */
export function useRowPress() {
  const navigate = useNavigate();
  const root = useHref("/").replace(/\/$/, "");
  return (e: MouseEvent<HTMLElement>, tap?: Pick<RowAction, "to" | "run">) => {
    // marking text in a row is not pressing it
    if (!tap || onControl(e) || window.getSelection()?.toString()) return;
    if (!tap.to) return void tap.run?.();
    if (e.metaKey || e.ctrlKey) window.open(root + tap.to, "_blank", "noopener");
    else void navigate(tap.to);
  };
}

/** tapOf is what pressing a row does, if anything. */
function tapOf<T>(p: Pick<DataListProps<T>, "rowLink" | "rowRun" | "actions">, row: T): Pick<RowAction, "to" | "run"> | undefined {
  const to = p.rowLink?.(row);
  if (to) return { to };
  const run = p.rowRun?.(row);
  if (run) return { run };
  return p.actions?.(row).find((a) => a.tap && !a.disabled);
}

type Entry<T> = { row: T; key: string } | { group: Grouping<T>; depth: number; path: string; row: T; rows: T[]; whole: boolean };

/** entriesOf puts a heading before the first row of every group. */
function entriesOf<T>(rows: T[], groups: Grouping<T>[], rowKey: (r: T) => string, closed: Set<string>, whole: { start: boolean; end: boolean }): Entry<T>[] {
  const out: Entry<T>[] = [];
  const open: { path: string; rows: T[] }[] = [];
  rows.forEach((row) => {
    let path = "";
    let hidden = false;
    groups.forEach((group, depth) => {
      path += `\n${group.id}=${group.key(row)}`;
      if (open[depth]?.path !== path) {
        open.length = depth;
        const mine: T[] = [];
        open.push({ path, rows: mine });
        if (!hidden) out.push({ group, depth, path, row, rows: mine, whole: true });
      }
      open[depth].rows.push(row);
      hidden ||= closed.has(path);
    });
    if (!hidden) out.push({ row, key: rowKey(row) });
  });
  // a group cut by the page doesn't have all of its rows here
  for (const e of out) if ("group" in e && ((!whole.start && e.rows[0] === rows[0]) || (!whole.end && e.rows.at(-1) === rows.at(-1)))) e.whole = false;
  return out;
}

const box = "block size-4 cursor-pointer accent-(--color-accent)";

function Tick({ label, on, some, onChange, onClick }: { label: string; on: boolean; some?: boolean; onChange: () => void; onClick?: (e: MouseEvent) => void }) {
  return <input type="checkbox" aria-label={label} className={box} checked={on} ref={(el) => { if (el) el.indeterminate = !!some && !on; }} onChange={onChange} onClick={onClick} />;
}

type Widths = Record<string, number>;

/**
 * useWidths is how wide the columns are. They fit what they hold until an
 * edge is dragged; from then on every column keeps the width it had, so only
 * the dragged one changes, and the room left over goes to the row's end.
 */
function useWidths<T>(view: ListView<T>) {
  const [live, setLive] = useState<Widths>();
  // the dragged widths count until the saved ones are here
  const saved = JSON.stringify(view.widths);
  useEffect(() => setLive(undefined), [saved]);
  const widths = live ?? view.widths;
  const own = view.drawn.some((c) => widths[c.id]);
  const drag = useRef<{ x: number; from: number; now: Widths } | undefined>(undefined);
  /** measure is what every column takes now, and the pressed one's share */
  const measure = (handle: HTMLElement, id: string) => {
    const now: Widths = { ...widths };
    for (const th of handle.closest("tr")!.querySelectorAll<HTMLElement>("th[data-col]")) now[th.dataset.col!] = th.offsetWidth;
    return { from: now[id], now };
  };
  const wide = (n: number) => Math.round(Math.min(1000, Math.max(56, n)));
  const edge = (c: Column<T>) => ({
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { x: e.clientX, ...measure(e.currentTarget, c.id) };
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      const d = drag.current;
      if (!d || (e.clientX === d.x && d.now[c.id] === d.from)) return;
      d.now = { ...d.now, [c.id]: wide(d.from + e.clientX - d.x) };
      setLive(d.now);
    },
    onPointerUp: () => {
      const d = drag.current;
      drag.current = undefined;
      if (d && d.now[c.id] !== d.from) view.setWidths(d.now);
    },
    onPointerCancel: () => {
      drag.current = undefined;
      setLive(undefined);
    },
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      const { from, now } = measure(e.currentTarget, c.id);
      const next = { ...now, [c.id]: wide(from + (e.key === "ArrowRight" ? 16 : -16)) };
      setLive(next);
      view.setWidths(next);
    },
    onDoubleClick: () => {
      const { [c.id]: _, ...rest } = widths;
      setLive(rest);
      view.setWidths(rest);
    },
  });
  const style = (c: Column<T>): CSSProperties | undefined => (widths[c.id] ? { width: widths[c.id], minWidth: widths[c.id], maxWidth: widths[c.id] } : own ? { minWidth: 128 } : undefined);
  return { widths, own, edge, style };
}

/**
 * DataList is every table and list of the app: a search bar with typed
 * filters, a table whose titles sort it and whose columns and grouping can be
 * changed, titles on the left when there are many rows to a title, and on a
 * phone large rows that open a sheet.
 */
export function DataList<T>(props: DataListProps<T>) {
  // a row that names only its chapter shows its title too, unless it stands under it
  const alone = !props.seriesName || props.view.groups.some((g) => g.id === "title");
  const coverOf = props.seriesName && alone ? undefined : props.coverOf;
  const seriesName = alone ? undefined : props.seriesName;
  const { view, source, rowKey, label, count, filters = [], common = 5, placeholder, search = true, actions, bulk, pageActions = [], titles, rowTitle, bar, above, summary, empty, heading, section, intro, lead, tint, detail, focus, fill = true, className } = props;
  const { phone, device } = view;
  const toast = useToast();
  const go = useRowPress();
  const [panel, setPanel] = useState(false);
  const [selected, setSelected] = useState<Map<string, string>>(new Map());
  const [selecting, setSelecting] = useState(false);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [opened, setOpened] = useState<string>();
  const columnWidths = useWidths(view);
  const [sheet, setSheet] = useState<"" | "menu" | "sort" | "group" | "columns">("");
  const last = useRef<string>(undefined);
  const fields = filters as unknown as FilterField<never>[];
  const left = view.titlesLeft && titles;
  const current = left ? titles.items.find((i) => i.id === titles.current) : undefined;

  const of = useCallback((r: T) => rowTitle?.(r) ?? "", [rowTitle]);
  const keys = useMemo(() => source.rows.map(rowKey), [source.rows]);
  const clear = () => {
    setSelected(new Map());
    setSelecting(false);
  };
  const change = (rows: { key: string; of?: string }[], on: boolean) =>
    setSelected((old) => {
      const next = new Map(old);
      for (const r of rows) on ? next.set(r.key, r.of ?? "") : next.delete(r.key);
      return next;
    });
  const pick = (row: T, shift: boolean) => {
    const key = rowKey(row);
    const on = !selected.has(key);
    const from = last.current === undefined ? -1 : keys.indexOf(last.current);
    const to = keys.indexOf(key);
    const range = shift && from >= 0 ? source.rows.slice(Math.min(from, to), Math.max(from, to) + 1) : [row];
    change(range.map((r) => ({ key: rowKey(r), of: of(r) })), on);
    last.current = key;
  };
  /** press is a click on a row beside its own links and buttons. While rows are selected it ticks one more. */
  const press = (e: MouseEvent<HTMLElement>, row: T) => {
    if (onControl(e)) return;
    if (!selectable || !(selected.size > 0 || e.shiftKey)) return go(e, tapOf(props, row));
    // shift marks the text up to here as well
    window.getSelection()?.removeAllRanges();
    pick(row, e.shiftKey);
  };
  const pickAll = async () => {
    if (phone && current) {
      setSelecting(true);
      return pickTitle(current.id, true);
    }
    try {
      change(await source.keys(), true);
      if (phone) setSelecting(true);
    } catch (e) {
      toast.fromError(e);
    }
  };
  const pickTitle = async (id: string, on: boolean) => {
    if (!on) return change([...selected].filter(([, title]) => title === id).map(([key]) => ({ key })), false);
    try {
      change((await titles!.keys(id)).map((k) => ({ ...k, of: id })), true);
    } catch (e) {
      toast.fromError(e);
    }
  };
  const perTitle = useMemo(() => {
    const n = new Map<string, number>();
    for (const title of selected.values()) n.set(title, (n.get(title) ?? 0) + 1);
    return n;
  }, [selected]);

  // changing the search keeps the selection, and says what it hides
  const [hidden, setHidden] = useState(0);
  useEffect(() => {
    if (!selected.size || !view.text) return setHidden(0);
    let live = true;
    void source.keys().then((found) => {
      if (!live) return;
      const there = new Set(found.map((k) => k.key));
      setHidden([...selected.keys()].filter((k) => !there.has(k)).length);
    }, () => {});
    return () => { live = false; };
  }, [view.text, selected, source.found]);

  const selection: Selection = { keys: [...selected.keys()], rows: [...selected].map(([key, of]) => ({ key, of })), clear, drop: (gone) => change(gone.map((key) => ({ key })), false) };
  const bulkActions = selected.size && bulk ? bulk(selection) : [];
  const selectable = !!bulk;
  const foundText = t("{found} of {total}", { found: source.found.toLocaleString(), total: count(source.total) });
  const pages = Math.max(1, Math.ceil(source.found / source.pageSize));
  const entries = useMemo(
    () => entriesOf(source.rows, view.rowGroups, rowKey, closed, { start: view.endless || view.page === 1, end: view.endless ? !source.more : view.page >= pages }),
    [source.rows, view.rowGroups.map((g) => g.id).join(), closed, view.page, view.endless, source.more, pages],
  );
  const toggleGroup = (path: string) => setClosed((old) => {
    const next = new Set(old);
    if (!next.delete(path)) next.add(path);
    return next;
  });

  // go to the row asked for once: its page first, then into view
  const gone = useRef<string>(undefined);
  useEffect(() => {
    if (!focus || gone.current === focus || !source.rows.length) return;
    if (!keys.includes(focus)) return source.reveal?.(focus);
    gone.current = focus;
    document.querySelector(`[data-row="${CSS.escape(focus)}"]`)?.scrollIntoView({ block: "center" });
  }, [focus, keys]);

  const nothing = !source.loading && !source.error && source.total === 0 && !view.text;
  const [frame, height] = useFill(fill && !phone && !nothing);
  const headline = section && <div className="mb-2 flex flex-wrap items-baseline gap-x-2.5"><h2 className="font-semibold">{section.title}</h2>{section.note && <span className="text-sm text-muted">{section.note}</span>}</div>;
  if (nothing) {
    return (
      <div className={className}>
        {heading && !phone && <h1 className="mb-3 text-xl font-semibold">{heading}</h1>}
        {bar && <div className="mb-3 flex items-center gap-2">{bar}</div>}
        {above}
        {pageActions.length > 0 && !bar ? (
          <div className="mb-3 flex flex-wrap items-center justify-end gap-2">
            <div className="min-w-0 flex-[1_1_14rem]">{section && <h2 className="font-semibold">{section.title}</h2>}<p className="text-sm text-muted">{section?.note ?? intro}</p></div>
            {pageActions.map((a) => <ActionButton key={a.label} action={a} size="md" />)}
          </div>
        ) : headline}
        {empty}
      </div>
    );
  }

  const selectedText = !titles ? [...selected.values()].filter(Boolean) : [...perTitle].filter(([id]) => id).map(([id, n]) => {
    const item = titles?.items.find((i) => i.id === id);
    return item && (n >= item.count ? t("{title} (all {count})", { title: item.title, count: n }) : t("{title} ({count} of {total})", { title: item.title, count: n, total: item.count }));
  }).filter((x) => !!x).map(String);
  const said = [firstNames(selectedText), hidden > 0 && t("{count} hidden by the search", { count: hidden })].filter(Boolean).join(" · ");

  const sortable = view.config.columns.some((c) => c.sort);
  const filterPanel = bar ? props.panel : panel && <FilterPanel device={device} onClose={() => setPanel(false)} found={count(source.found)} fields={fields} common={common} text={view.text} setText={view.setText} sorting={phone && sortable ? <ViewSort view={view} /> : undefined} />;

  if (phone) {
    return (
      <PhoneList {...props} {...{ coverOf, seriesName, entries, selected, selecting, setSelecting, change, clear, bulkActions, said, opened, setOpened, sheet, setSheet, pickAll, toggleGroup, closed, foundText, current, keys, ownBar: !!bar, sortsInFilters: !!bar || (search && fields.length > 0) }}
        bar={bar ?? (search && <SearchBar phone fields={fields} text={view.text} setText={view.setText} placeholder={placeholder ?? t("Search")} open={panel} onOpen={() => setPanel(true)} />)}
        panel={filterPanel}
      />
    );
  }

  const here = source.rows.length > 0 && keys.every((k) => selected.has(k));
  const some = keys.some((k) => selected.has(k));
  const toggleHere = async () => {
    if (here) return change(keys.map((key) => ({ key })), false);
    // titles on the left and endless lists tick everything, loaded or not
    if (left && titles.current) return pickTitle(titles.current, true);
    if (view.endless) return pickAll();
    change(source.rows.map((r) => ({ key: rowKey(r), of: of(r) })), true);
  };
  const [name, ...cols] = view.drawn;
  const span = view.drawn.length + (selectable ? 1 : 0) + (lead ? 1 : 0) + 1;
  const sorted = view.sort || view.config.usual || "";
  const head = (c: Column<T>, i: number) => {
    const on = sorted.replace(/^-/, "") === c.id;
    const down = sorted.startsWith("-");
    return (
      <th key={c.id} data-col={c.id} style={columnWidths.style(c)} scope="col" aria-sort={on ? (down ? "descending" : "ascending") : undefined} className={clsx("sticky top-0 z-10 h-9 whitespace-nowrap border-b border-border bg-panel px-3 text-xs font-semibold text-muted", c.right && "text-right", i === 0 && "left-0 z-20", i === 0 && selectable && "left-10")}>
        {c.sort ? (
          <button type="button" onClick={() => view.setSort(nextSort(view.sort, c, view.config.usual))} className={clsx("inline-flex items-center gap-1 rounded hover:text-fg", on && "text-fg")}>
            {c.label}
            {on && (down ? <ArrowDown className="size-3 text-accent-2" /> : <ArrowUp className="size-3 text-accent-2" />)}
          </button>
        ) : c.label}
        <span role="separator" tabIndex={0} aria-orientation="vertical" aria-label={t("Width of {name}", { name: c.label })} aria-valuenow={columnWidths.widths[c.id]} title={t("Drag to change the width, double-click to fit")} {...columnWidths.edge(c)} className="absolute inset-y-0 right-0 z-10 flex w-2.5 cursor-col-resize touch-none justify-end before:my-2 before:w-px before:bg-border hover:before:my-0 hover:before:w-0.5 hover:before:bg-accent focus-visible:outline-none focus-visible:before:w-0.5 focus-visible:before:bg-accent" />
      </th>
    );
  };
  const table = (
    <table aria-label={label} className="w-full border-separate border-spacing-0 text-left text-sm">
      <thead>
        <tr>
          {selectable && <th scope="col" className="sticky left-0 top-0 z-20 h-9 w-10 min-w-10 border-b border-border bg-panel pl-3 text-left align-middle"><Tick label={t("Select all")} on={here} some={some} onChange={() => void toggleHere()} /></th>}
          {lead && <th scope="col" className="sticky top-0 z-10 h-9 border-b border-border bg-panel px-3 text-xs font-semibold text-muted">{lead.label}</th>}
          {[name, ...cols].map(head)}
          <th scope="col" className={clsx("sticky right-0 top-0 z-20 h-9 border-b border-border bg-panel px-2 text-right", columnWidths.own && "w-full")}><HeaderMenus view={view} /></th>
        </tr>
      </thead>
      <tbody>
        {entries.map((e) => {
          if ("group" in e) {
            const shut = closed.has(e.path);
            const mine = e.rows.map(rowKey);
            const cover = e.group.coverOf?.(e.row);
            const item = e.group.id === "title" && e.depth === 0 ? titles?.items.find((i) => i.id === of(e.row)) : undefined;
            const n = item ? perTitle.get(item.id) ?? 0 : 0;
            const arrow = <ChevronRight className={clsx("size-3.5 shrink-0 text-muted transition-transform", !shut && "rotate-90")} />;
            const says = <span className="min-w-0"><span className="block truncate">{e.group.head(e.row)}</span>{item?.note && <span className="block truncate text-xs font-normal text-muted">{item.note}</span>}</span>;
            const howMany = (item || e.whole) && <span className="shrink-0 text-xs font-normal text-muted">{count(item?.count ?? e.rows.length)}</span>;
            return (
              <tr key={e.path}>
                <td colSpan={span} className="border-b border-border bg-panel/60 py-1.5 pr-3" style={{ paddingLeft: 12 + e.depth * 20 }}>
                  <span className="flex items-center gap-2.5">
                    {selectable && item && <Tick label={t("Select {name}", { name: item.title })} on={n >= item.count} some={n > 0} onChange={() => void pickTitle(item.id, n < item.count)} />}
                    {selectable && !item && e.whole && <Tick label={t("Select {name}", { name: e.group.key(e.row) })} on={mine.every((k) => selected.has(k))} some={mine.some((k) => selected.has(k))} onChange={() => change(e.rows.map((r) => ({ key: rowKey(r), of: of(r) })), !mine.every((k) => selected.has(k)))} />}
                    {cover ? (
                      // a title's heading opens the title; the arrow folds the group
                      <span className="flex min-w-0 flex-1 items-center gap-1.5 font-semibold">
                        <button type="button" aria-label={foldLabel(e.group, e.row)} aria-expanded={!shut} onClick={() => toggleGroup(e.path)} className="-ml-1.5 inline-flex size-7 shrink-0 items-center justify-center rounded text-muted hover:bg-panel-2 hover:text-fg">{arrow}</button>
                        <TitleLink id={cover} className="flex min-w-0 items-center gap-2.5"><SmallCover id={cover} />{says}</TitleLink>
                        {howMany}
                      </span>
                    ) : (
                      <button type="button" aria-expanded={!shut} onClick={() => toggleGroup(e.path)} className="flex min-w-0 flex-1 items-center gap-2.5 text-left font-semibold">
                        {arrow}
                        {cover !== undefined && <SmallCover id={cover} />}
                        {says}
                        {howMany}
                      </button>
                    )}
                    {item && titles?.actions && <MoreMenu items={titles.actions(item)} />}
                  </span>
                </td>
              </tr>
            );
          }
          const on = selected.has(e.key);
          const bg = on ? "bg-[color-mix(in_srgb,var(--color-accent)_10%,var(--color-bg))]" : tint?.(e.row) ? "bg-[color-mix(in_srgb,var(--color-accent)_7%,var(--color-bg))]" : "bg-bg group-hover:bg-panel";
          const more = detail?.(e.row);
          const td = clsx("h-11 border-b border-border/60 py-1.5 align-middle", bg);
          return (
            <Fragment key={e.key}>
            <tr data-row={e.key} aria-selected={selectable ? on : undefined} onClick={(ev) => press(ev, e.row)} className={clsx("group", (selected.size > 0 || tapOf(props, e.row)) && "cursor-pointer", focus === e.key && "outline-2 -outline-offset-2 outline-accent")}>
              {selectable && <td data-still className={clsx(td, "cursor-auto sticky left-0 z-[1] w-10 min-w-10 pl-3")}><Tick label={t("Select {name}", { name: name.text(e.row) })} on={on} onChange={() => {}} onClick={(ev) => pick(e.row, ev.shiftKey)} /></td>}
              {lead && <td data-still className={clsx(td, "w-14 cursor-auto px-3")}>{lead.cell(e.row)}</td>}
              {view.drawn.map((c, i) => (
                <td key={c.id} style={columnWidths.style(c)} className={clsx(td, "px-3", c.right && "text-right tabular-nums", i === 0 && "sticky z-[1] min-w-40 font-medium", i === 0 && (selectable ? "left-10" : "left-0"), c.className, columnWidths.widths[c.id] && "truncate")}>
                  {i === 0 && coverOf ? <span className="flex items-center gap-2.5">{seriesName ? <TitleLink id={coverOf(e.row)} className="shrink-0"><SmallCover id={coverOf(e.row)} /></TitleLink> : <SmallCover id={coverOf(e.row)} />}<span className="min-w-0 flex-1">{seriesName && <TitleLink id={coverOf(e.row)} className="block truncate">{seriesName(e.row)}</TitleLink>}<span className={clsx(seriesName && "text-xs font-normal text-muted")}>{c.cell?.(e.row) ?? c.text(e.row)}</span></span></span> : c.cell?.(e.row) ?? (c.text(e.row) || <span className="text-muted">—</span>)}
                </td>
              ))}
              <td data-still className={clsx(td, "sticky right-0 z-[1] cursor-auto whitespace-nowrap px-2 text-right")}>{actions && <RowActions actions={actions(e.row)} />}</td>
            </tr>
            {more && <tr><td colSpan={span} className="border-b border-border/60 bg-panel px-3 py-2">{more}</td></tr>}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
  const body = source.error ? <div className="p-4"><ErrorBox error={source.error} /></div> : (
    <>
      {table}
      {source.loading && <Loading />}
      {!source.loading && source.rows.length === 0 && <p className="px-4 py-10 text-center text-sm text-muted">{t("Nothing matches the search.")}</p>}
      {source.more && <Sentinel more={source.more} rows={source.rows.length} />}
    </>
  );

  return (
    <div className={clsx("flex min-w-0 flex-col", className)}>
      {bulkActions.length > 0 ? (
        <SelectionBar
          count={selected.size}
          said={said}
          actions={bulkActions}
          clear={clear}
          all={keys.length < source.found && keys.every((k) => selected.has(k)) && selected.size - hidden < source.found ? { count: source.found, run: () => void pickAll() } : undefined}
        />
      ) : bar ? <div className="mb-3 flex items-center gap-2">{bar}</div> : (search || pageActions.length > 0) && (
        <div className="mb-3 flex items-center gap-2">
          {heading && <h1 className="mr-2 text-xl font-semibold">{heading}</h1>}
          {search ? (
            <SearchBar fields={fields} text={view.text} setText={view.setText} placeholder={placeholder} found={foundText} open={panel} onOpen={() => setPanel(!panel)}>
              {selectable && source.found > 0 && <button type="button" onClick={() => void pickAll()} className="h-7 shrink-0 rounded-md bg-panel-2 px-2.5 text-xs font-medium hover:bg-border">{t("Select all {count}", { count: source.found })}</button>}
            </SearchBar>
          ) : <div className="min-w-0 flex-1">{section && <h2 className="font-semibold">{section.title}</h2>}<p className="text-sm text-muted">{section?.note ?? intro}</p></div>}
          {pageActions.filter((a) => a.main).map((a) => <ActionButton key={a.label} action={a} size="md" className="h-10!" />)}
          <MoreMenu items={pageActions.filter((a) => !a.main)} />
        </div>
      )}
      {(search || pageActions.length === 0) && headline}
      {above}
      <div ref={frame} className="flex min-w-0 items-start gap-3" style={left ? { height } : { maxHeight: height }}>
        <div className={clsx("min-w-0 flex-1 overflow-hidden rounded-lg border border-border", left ? "grid h-full grid-cols-[minmax(13rem,19.5rem)_minmax(0,1fr)]" : "flex max-h-[inherit] flex-col")}>
          {left && <TitleRail titles={titles} selected={perTitle} onSelect={selectable ? pickTitle : undefined} />}
          <div className={clsx("flex min-h-0 min-w-0 flex-col", left && "border-l border-border")}>
            {left && current && <TitleHead titles={titles} item={current} />}
            <div data-scroller className="min-h-0 flex-1 overflow-auto">{body}</div>
          </div>
        </div>
        {filterPanel}
      </div>
      {(!view.endless && pages > 1) || (summary && source.found > 0) ? (
        <nav aria-label={t("Pages")} className="flex items-center gap-3 pt-3 text-xs text-muted">
          <span className="flex-1">{summary ?? t("{from} to {to} of {total}", { from: ((view.page - 1) * source.pageSize + 1).toLocaleString(), to: Math.min(view.page * source.pageSize, source.found).toLocaleString(), total: count(source.found) })}</span>
          {!view.endless && pages > 1 && <><Button size="sm" disabled={view.page <= 1} onClick={() => view.setPage(view.page - 1)}>{t("Previous")}</Button>
          <span>{t("Page {page} of {pages}", { page: view.page, pages })}</span>
          <Button size="sm" disabled={view.page >= pages} onClick={() => view.setPage(view.page + 1)}>{t("Next")}</Button></>}
        </nav>
      ) : <div />}
    </div>
  );
}

/** firstNames names the first two of a selection and counts the rest. */
export const firstNames = (names: string[]) => names.slice(0, 2).join(", ") + (names.length > 2 ? ` +${names.length - 2}` : "");

/** SelectionBar takes the search row's place while rows are selected; on a phone it stands at the bottom of the screen. */
export function SelectionBar({ phone, count, said, actions, clear, all, children }: {
  phone?: boolean;
  count: number;
  /** said names what is selected */
  said?: ReactNode;
  actions: RowAction[];
  clear?: () => void;
  /** all selects everything the search found */
  all?: { count: number; run: () => void };
  /** children stand over a phone's buttons */
  children?: ReactNode;
}) {
  const raised = useRaisedToasts();
  if (phone) {
    const first = actions.length > 3 ? 2 : 3;
    return (
      <div ref={raised} role="toolbar" aria-label={t("Selection")} className="fixed inset-x-0 bottom-0 z-30 border-t border-accent bg-[color-mix(in_srgb,var(--color-accent)_12%,var(--color-bg))] px-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3">
        <p className="pb-2 text-sm"><b className="font-semibold">{t("{count} selected", { count })}</b>{said && <span className="text-muted"> · {said}</span>}</p>
        {children}
        <div className="flex gap-2">
          {actions.slice(0, first).map((a) => <ActionButton key={a.label} action={a} className="h-12! min-w-0 flex-1 px-2! text-sm!" />)}
          {actions.length > first && <PhoneMenu label={t("More actions")} items={actions.slice(first)} framed />}
        </div>
      </div>
    );
  }
  return (
    <div role="toolbar" aria-label={t("Selection")} className="mb-3 flex min-h-10 flex-wrap items-center gap-2 rounded-lg border border-accent bg-accent/10 py-1 pl-3 pr-1.5">
      <span className="shrink-0 text-sm font-semibold">{t("{count} selected", { count })}</span>
      {all && <Button size="sm" onClick={all.run}>{t("Select all {count}", { count: all.count.toLocaleString() })}</Button>}
      <span className="min-w-0 flex-1 truncate text-xs text-muted">{said}</span>
      {actions.map((a) => <ActionButton key={a.label} action={a} />)}
      {clear && <Button size="sm" variant="ghost" onClick={clear}>{t("Clear")}</Button>}
    </div>
  );
}

function sections(items: TitleItem[]) {
  const out: { name: string; items: TitleItem[] }[] = [];
  for (const i of items) {
    if (out.at(-1)?.name !== (i.section ?? "")) out.push({ name: i.section ?? "", items: [] });
    out.at(-1)!.items.push(i);
  }
  return out;
}

/** TitleRail is the titles on the left; pressing one shows its rows. */
function TitleRail({ titles, selected, onSelect }: { titles: TitleList; selected: Map<string, number>; onSelect?: (id: string, on: boolean) => void }) {
  return (
    <div className="flex min-h-0 flex-col bg-panel">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border pl-3 pr-1.5 text-xs text-muted">
        <span className="min-w-0 flex-1 truncate">{titles.summary}</span>
        {titles.sort && <ActionButton action={titles.sort} className="border-transparent! bg-transparent!" />}
      </div>
      <nav aria-label={t("Titles")} className="min-h-0 flex-1 overflow-y-auto">
        {titles.loading && <Loading />}
        {sections(titles.items).map((s) => (
          <section key={s.name}>
            {s.name && <h2 className="flex justify-between border-b border-border bg-bg/60 px-3 py-1.5 text-xs font-semibold text-muted"><span>{s.name}</span><span className="font-normal">{s.items.length}</span></h2>}
            {s.items.map((i) => {
              const on = i.id === titles.current;
              const n = selected.get(i.id) ?? 0;
              return (
                <div key={i.id} className={clsx("flex items-center gap-2.5 border-b border-border/60 pl-3", on ? "bg-accent/15 shadow-[inset_0_0_0_1px_var(--color-accent)]" : "hover:bg-panel-2")}>
                  {onSelect && <Tick label={t("Select {name}", { name: i.title })} on={n > 0 && n >= i.count} some={n > 0} onChange={() => onSelect(i.id, !(n > 0 && n >= i.count))} />}
                  <button type="button" aria-current={on || undefined} onClick={() => titles.choose(i.id)} className="flex min-w-0 flex-1 items-center gap-2.5 py-1.5 pr-3 text-left">
                    <SmallCover id={i.seriesId} className="w-7.5" />
                    <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{i.title}</span>{i.note && <span className="block truncate text-xs text-muted">{i.note}</span>}</span>
                    <span className="shrink-0 text-xs text-muted tabular-nums">{n > 0 && n < i.count ? t("{shown} of {total}", { shown: n, total: i.count }) : i.count}</span>
                  </button>
                </div>
              );
            })}
          </section>
        ))}
      </nav>
    </div>
  );
}

/** opens is a title's name with an arrow that says pressing it goes somewhere. */
const opens = (item: TitleItem) => <><span className="truncate">{item.title}</span>{!!item.seriesId && <ChevronRight aria-hidden className="size-4 shrink-0 text-muted" />}</>;

function TitleHead({ titles, item }: { titles: TitleList; item: TitleItem }) {
  const actions = titles.actions?.(item) ?? [];
  return (
    <header className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-2.5">
      <TitleLink id={item.seriesId} className="shrink-0"><SmallCover id={item.seriesId} className="w-9 rounded" /></TitleLink>
      <div className="min-w-0 flex-1">
        <h2 className="font-semibold"><TitleLink id={item.seriesId} className="flex max-w-full items-center gap-1">{opens(item)}</TitleLink></h2>
        <p className="truncate text-xs text-muted">{titles.sub?.(item)}</p>
      </div>
      {actions.filter((a) => a.main).map((a) => <ActionButton key={a.label} action={a} />)}
      <MoreMenu items={actions.filter((a) => !a.main)} />
    </header>
  );
}

type PhoneProps<T> = DataListProps<T> & {
  bar: ReactNode;
  panel: ReactNode;
  entries: Entry<T>[];
  selected: Map<string, string>;
  selecting: boolean;
  setSelecting: (on: boolean) => void;
  change: (rows: { key: string; of?: string }[], on: boolean) => void;
  clear: () => void;
  bulkActions: RowAction[];
  said: string;
  opened?: string;
  setOpened: (key?: string) => void;
  sheet: string;
  setSheet: (s: "" | "menu" | "sort" | "group" | "columns") => void;
  pickAll: () => Promise<void>;
  toggleGroup: (path: string) => void;
  closed: Set<string>;
  foundText: string;
  current?: TitleItem;
  keys: string[];
  /** sortsInFilters: the filters hold the order, so the menu leaves it out */
  sortsInFilters: boolean;
  /** ownBar: the page brought its search row, which then has the whole width; the menu is in the top bar */
  ownBar: boolean;
};

const phoneButton = "inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-lg border border-border bg-panel-2 px-3.5 text-sm font-medium active:bg-border disabled:opacity-50";

/** PhoneList is a DataList on a phone: large rows with one control at the end, everything else in a sheet. */
function PhoneList<T>(p: PhoneProps<T>) {
  const { view, source, rowKey, label, count, actions, bulk, pageActions = [], coverOf, titles, rowTitle, entries, selected, selecting, current, tint, rowSheet, rowLink, rowRun, focus, seriesName, section } = p;
  const title = (r: T) => seriesName?.(r) ?? view.drawn[0].text(r);
  const left = view.titlesLeft && titles;
  const card = "divide-y divide-border overflow-hidden rounded-lg border border-border bg-panel";
  const sheets = (
    <>
      {p.sheet === "menu" && (
        <Sheet title={label} onClose={() => p.setSheet("")}>
          <SheetActions done={() => {}} actions={pageActions.filter((a) => !(section && a.main)).map((a) => ({ ...a, run: a.run && (() => { p.setSheet(""); a.run!(); }) }))} />
          {!p.sortsInFilters && view.config.columns.some((c) => c.sort) && <button type="button" className={sheetRow} onClick={() => p.setSheet("sort")}><ArrowUpDown className="size-5" />{t("Sort by")}</button>}
          {(view.config.groupings?.length ?? 0) > 0 && <button type="button" className={sheetRow} onClick={() => p.setSheet("group")}><Layers className="size-5" />{t("Group by")}</button>}
          {view.config.columns.length > 1 && <button type="button" className={sheetRow} onClick={() => p.setSheet("columns")}><Columns3 className="size-5" />{t("Details in each row")}</button>}
        </Sheet>
      )}
      {p.sheet === "sort" && <SortSheet view={view} onClose={() => p.setSheet("")} />}
      {p.sheet === "group" && <GroupSheet view={view} onClose={() => p.setSheet("")} />}
      {p.sheet === "columns" && <ColumnSheet view={view} first={source.rows[0]} onClose={() => p.setSheet("")} />}
      {p.panel}
    </>
  );
  const menu = <button type="button" aria-label={t("More actions")} aria-haspopup="dialog" onClick={() => p.setSheet("menu")} className="-mr-2 inline-flex size-11 shrink-0 items-center justify-center rounded-lg active:bg-panel-2"><MoreHorizontal className="size-5" /></button>;
  const dots = p.ownBar ? <TopBarActions>{menu}</TopBarActions> : menu;

  if (left && !current) {
    return (
      <div>
        <div className="mb-3 flex items-center gap-1">{p.bar || <span className="flex-1" />}{titles.sort && <PhoneMenu label={titles.sort.label} items={titles.sort.items} />}{dots}</div>
        {titles.loading && <Loading />}
        {view.text && !titles.loading && titles.items.length === 0 && <p className="py-10 text-center text-sm text-muted">{t("Nothing matches the search.")}</p>}
        {sections(titles.items).map((s) => (
          <section key={s.name} className="mb-4">
            {s.name && <h2 className="pb-1.5 text-sm font-semibold text-muted">{s.name}</h2>}
            <div className={card}>
              {s.items.map((i) => (
                <button key={i.id} type="button" onClick={() => titles.choose(i.id)} className="flex min-h-17 w-full items-center gap-3 px-3 py-2.5 text-left active:bg-panel-2">
                  <SmallCover id={i.seriesId} className="w-8 rounded" />
                  <span className="min-w-0 flex-1"><span className="block truncate text-base font-medium leading-5">{i.title}</span>{i.note && <span className="block truncate text-sm text-muted">{i.note}</span>}</span>
                  <span className="text-sm text-muted tabular-nums">{i.count}</span>
                  <ChevronRight aria-hidden className="size-5 shrink-0 text-muted" />
                </button>
              ))}
            </div>
          </section>
        ))}
        {sheets}
      </div>
    );
  }

  const [name, ...rest] = view.drawn;
  const badge = rest.find((c) => c.badge);
  const lines = rest.filter((c) => c !== badge && !c.below);
  const below = rest.filter((c) => c.below);
  // a range: its first and last row are ticked, the ones between can be filled in
  const ticked = p.keys.flatMap((k, i) => (selected.has(k) ? [i] : []));
  const between = ticked.length === 2 ? p.keys.slice(ticked[0] + 1, ticked[1]) : [];
  const openRow = p.opened === undefined ? undefined : source.rows.find((r) => rowKey(r) === p.opened);
  const titleActions = left && current ? titles.actions?.(current) ?? [] : [];

  const line = (e: Entry<T>) => {
    if ("group" in e) return null;
    const r = e.row;
    const on = selected.has(e.key);
    const own = actions?.(r) ?? [];
    const tap = rowSheet ? undefined : own.find((a) => a.tap && !a.disabled);
    const others = own.filter((a) => a !== tap);
    // beside a row that opens something, a slip of the finger must not delete
    const only = others.length === 1 && others[0].run && others[0].icon && !(tap && others[0].danger) ? others[0] : undefined;
    const said = (seriesName ? [name, ...lines] : lines).map((c) => ({ c, s: c.text(r) })).filter((x) => x.s);
    const inside = (
      <>
        {coverOf && <SmallCover id={coverOf(r)} className="w-8 rounded" />}
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2"><span className="min-w-0 flex-1 truncate text-base font-medium leading-6">{title(r)}</span>{badge && badge.text(r) && <span className="shrink-0 text-[13px]">{badge.cell?.(r) ?? badge.text(r)}</span>}</span>
          {said.length > 0 && <span className="line-clamp-2 text-sm text-muted">{said.map(({ c, s }, i) => <Fragment key={c.id}>{i > 0 && ", "}<span className={c.tone?.(r)}>{s}</span></Fragment>)}</span>}
          {below.length > 0 && <span className="mt-0.5 flex flex-wrap gap-1.5 empty:hidden">{below.map((c) => <Fragment key={c.id}>{c.below!(r)}</Fragment>)}</span>}
        </span>
      </>
    );
    const cls = clsx("flex min-h-15 w-full items-center gap-3 py-2 pl-4 pr-3 text-left", (on || tint?.(r)) && "bg-accent/10", focus === e.key && "outline-2 -outline-offset-2 outline-accent", between.includes(e.key) && "shadow-[inset_3px_0_0_var(--color-accent)]");
    if (selecting) {
      return (
        <button key={e.key} data-row={e.key} type="button" role="checkbox" aria-checked={on} onClick={() => p.change([{ key: e.key, of: rowTitle?.(r) }], !on)} className={cls}>
          {inside}
          <span aria-hidden className={clsx("inline-flex size-6 shrink-0 items-center justify-center rounded border-2", on ? "border-accent bg-accent text-white" : "border-muted")}>{on && <Check className="size-4" strokeWidth={3} />}</span>
        </button>
      );
    }
    const arrow = <ChevronRight aria-hidden className="size-5 shrink-0 text-muted" />;
    const to = rowLink?.(r);
    if (to) return <Link key={e.key} data-row={e.key} to={to} className={clsx(cls, "active:bg-panel-2")}>{inside}{arrow}</Link>;
    const run = rowRun?.(r);
    if (run) return <button key={e.key} data-row={e.key} type="button" onClick={run} className={clsx(cls, "active:bg-panel-2")}>{inside}{arrow}</button>;
    const onlyButton = only && <button type="button" aria-label={`${only.label}: ${name.text(r)}`} disabled={only.disabled} onClick={() => only.run?.()} className={clsx("-my-2 -mr-2 inline-flex size-11 shrink-0 items-center justify-center rounded-md active:bg-panel-2 disabled:opacity-50 [&_svg]:size-5", only.danger ? "text-err" : "text-fg")}>{only.icon}</button>;
    if (tap) {
      // the row does its main action, and the arrow opens the others
      const body = clsx("flex min-w-0 flex-1 items-center gap-3 self-stretch py-2 pl-4 text-left active:bg-panel-2", !others.length && "pr-3");
      const says = <>{inside}{!others.length && arrow}</>;
      return (
        <div key={e.key} data-row={e.key} className={clsx(cls, "py-0! pl-0!", !only && "pr-0!")}>
          {tap.to ? <Link to={tap.to} className={body}>{says}</Link> : <button type="button" onClick={() => void tap.run?.()} className={body}>{says}</button>}
          {onlyButton || (others.length > 0 && <button type="button" aria-haspopup="dialog" aria-label={`${t("More actions")}: ${title(r)}`} onClick={() => p.setOpened(e.key)} className="-ml-1 my-2.5 inline-flex w-11 shrink-0 items-center justify-center self-stretch border-l border-border active:bg-panel-2">{arrow}</button>)}
        </div>
      );
    }
    if (!rowSheet && (only || !own.length)) return <div key={e.key} data-row={e.key} className={cls}>{inside}{onlyButton}</div>;
    return <button key={e.key} data-row={e.key} type="button" aria-haspopup="dialog" onClick={() => p.setOpened(e.key)} className={clsx(cls, "active:bg-panel-2")}>{inside}{arrow}</button>;
  };
  // rows between two group headings share a card
  const blocks: { head?: Extract<Entry<T>, { path: string }>; rows: Entry<T>[] }[] = [];
  for (const e of entries) {
    if ("group" in e) blocks.push({ head: e, rows: [] });
    else {
      if (!blocks.length) blocks.push({ rows: [] });
      blocks.at(-1)!.rows.push(e);
    }
  }

  return (
    <div className={clsx(p.className, selected.size > 0 && "pb-40")}>
      {left && current && (
        <div className="mb-3">
          <button type="button" onClick={() => titles.choose("")} className="-ml-2 inline-flex h-11 items-center gap-1.5 px-2 text-sm font-medium text-muted"><ArrowLeft className="size-5" />{t("All titles")}</button>
          <TitleLink id={current.seriesId} className="flex items-center gap-3 active:opacity-70">
            <SmallCover id={current.seriesId} className="w-14 rounded" />
            <div className="min-w-0 flex-1"><h2 className="text-lg font-semibold leading-6">{current.title}</h2><p className="text-sm text-muted">{titles.sub?.(current)}</p></div>
            {!!current.seriesId && <ChevronRight aria-hidden className="size-5 shrink-0 text-muted" />}
          </TitleLink>
        </div>
      )}
      <div className="mb-3 flex items-center gap-2">
        {p.bar || <span className="min-w-0 flex-1">{section && <h2 className="font-semibold">{section.title}</h2>}{(section ? section.note : p.intro ?? count(source.found)) && <span className="text-sm text-muted">{section ? section.note : p.intro ?? count(source.found)}</span>}</span>}
        {bulk && !selecting && source.found > 0 && <button type="button" className={phoneButton} onClick={() => p.setSelecting(true)}>{t("Select")}</button>}
        {dots}
      </div>
      {/* a section has no search bar to add from, so its main action stays in sight */}
      {section && !selecting && pageActions.some((a) => a.main) && (
        <div className="mb-3 flex gap-2">{pageActions.filter((a) => a.main).map((a) => <ActionButton key={a.label} action={a} size="md" className="h-11! flex-1" />)}</div>
      )}
      {selecting ? (
        <div className="mb-3 grid grid-cols-2 gap-2">
          <button type="button" className={phoneButton} onClick={() => void p.pickAll()}>{t("Select all {count}", { count: current?.count ?? source.found })}</button>
          <button type="button" className={phoneButton} onClick={p.clear}>{t("Done")}</button>
        </div>
      ) : titleActions.some((a) => a.main) && (
        <div className="mb-3 flex gap-2">{titleActions.filter((a) => a.main).map((a) => <ActionButton key={a.label} action={a} className="h-11! flex-1 text-sm!" />)}</div>
      )}
      {p.bar && section && <div className="mb-2 flex flex-wrap items-baseline gap-x-2.5"><h2 className="font-semibold">{section.title}</h2>{section.note && <span className="text-sm text-muted">{section.note}</span>}</div>}
      {p.above}
      {view.text && !p.above && !current && <p role="status" className="mb-2 text-sm text-muted">{p.foundText}</p>}
      {source.error ? <ErrorBox error={source.error} /> : source.loading ? <Loading /> : source.rows.length === 0 ? <p className="py-10 text-center text-sm text-muted">{t("Nothing matches the search.")}</p> : (
        <div aria-label={label} role="group">
          {blocks.map((b, i) => (
            <Fragment key={b.head?.path ?? i}>
              {b.head && (
                <PhoneHead head={b.head} shut={p.closed.has(b.head.path)} toggle={() => p.toggleGroup(b.head!.path)} count={count} link={!selecting} />
              )}
              {b.rows.length > 0 && <div className={clsx(card, "mb-3")}>{b.rows.map(line)}</div>}
            </Fragment>
          ))}
          {source.more && <Sentinel more={source.more} rows={source.rows.length} />}
        </div>
      )}
      {selected.size > 0 && (
        <SelectionBar phone count={selected.size} said={p.said} actions={p.bulkActions}>
          {between.length > 0 && <Button variant="primary" className="mb-2.5 h-12! w-full text-base!" icon={<ChevronsUpDown className="size-5" />} onClick={() => p.change(source.rows.filter((r) => between.includes(rowKey(r))).map((r) => ({ key: rowKey(r), of: rowTitle?.(r) })), true)}>{t("Fill in the {count} between", { count: between.length })}</Button>}
        </SelectionBar>
      )}
      {openRow && (
        <Sheet
          title={title(openRow)}
          lead={(p.coverOf || current) && <SmallCover id={coverOf ? coverOf(openRow) : current?.seriesId} className="w-12 rounded" />}
          sub={<>{current && <span className="block">{current.title}</span>}{(seriesName ? view.drawn : rest).map((c) => ({ c, s: c.text(openRow) })).filter((x) => x.s).map(({ c, s }) => <span key={c.id} className="block"><span className={c.tone?.(openRow)}>{c.alone ? s[0].toUpperCase() + s.slice(1) : `${c.label}: ${s}`}</span></span>)}</>}
          onClose={() => p.setOpened(undefined)}
        >
          {rowSheet ? rowSheet(openRow, () => p.setOpened(undefined)) : <SheetActions actions={actions?.(openRow) ?? []} done={() => p.setOpened(undefined)} />}
        </Sheet>
      )}
      {sheets}
    </div>
  );
}

/** PhoneHead is a group's heading on a phone. Pressing it folds the group; a title's opens the title, and its arrow folds. */
function PhoneHead<T>({ head: h, shut, toggle, count, link }: { head: Extract<Entry<T>, { path: string }>; shut: boolean; toggle: () => void; count: (n: number) => string; /** link is off while selecting, when leaving would lose the ticks */ link: boolean }) {
  const cover = h.group.coverOf?.(h.row);
  const says = <>{h.group.coverOf && <SmallCover id={cover} className="w-6" />}<span className="min-w-0 flex-1 truncate">{h.group.head(h.row)}</span></>;
  const fold = <>{h.whole && <span className="font-normal">{count(h.rows.length)}</span>}<ChevronRight className={clsx("size-4 transition-transform", !shut && "rotate-90")} /></>;
  const cls = "flex min-h-11 w-full items-center gap-2 text-left text-sm font-semibold text-muted";
  if (!link || !cover) return <button type="button" aria-expanded={!shut} onClick={toggle} style={{ paddingLeft: h.depth * 12 }} className={cls}>{says}{fold}</button>;
  return (
    <div style={{ paddingLeft: h.depth * 12 }} className={cls}>
      <TitleLink id={cover} className="flex min-h-11 min-w-0 flex-1 items-center gap-2">{says}</TitleLink>
      <button type="button" aria-label={foldLabel(h.group, h.row)} aria-expanded={!shut} onClick={toggle} className="-mr-2 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-end gap-2 pr-2">{fold}</button>
    </div>
  );
}

/** PhoneMenu is a button that opens a sheet of choices. */
function PhoneMenu({ label, items, framed }: { label: string; items: RowAction[]; framed?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" aria-label={label} aria-haspopup="dialog" onClick={() => setOpen(true)} className={framed ? clsx(phoneButton, "h-12!") : "inline-flex size-11 shrink-0 items-center justify-center rounded-lg active:bg-panel-2"}>{framed ? <MoreHorizontal className="size-5" /> : <ArrowUpDown className="size-5" />}</button>
      {open && <Sheet title={label} onClose={() => setOpen(false)}><SheetActions actions={items} done={() => setOpen(false)} /></Sheet>}
    </>
  );
}
