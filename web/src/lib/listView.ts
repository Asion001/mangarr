// What a list shows and how: its columns, grouping, sorting and paging,
// saved to the account for each kind of device, and the search text (in the
// address, never saved).
import { useCallback, useEffect, useMemo, useState } from "react";
import { useMedia } from "./media";
import { useUIPreferences, type TableView } from "./uiPreferences";
import { useQueryParam } from "./urlState";
import { useToast } from "./toast";
import { filterRows, type FilterField } from "./listQuery";
import { sortRows, type Column, type Grouping } from "./listSort";

export * from "./listSort";

export type Device = "phone" | "tablet" | "computer";

/** useDevice is the kind of screen this is; list settings are kept for each. */
export function useDevice(): Device {
  const phone = useMedia("(max-width: 767px)");
  const tablet = useMedia("(max-width: 1179px), (pointer: coarse)");
  return phone ? "phone" : tablet ? "tablet" : "computer";
}

export type ListConfig<T> = {
  /** id is the name the settings are kept under */
  id: string;
  columns: Column<T>[];
  /** shown are the ids of the columns shown at first, besides the name; phone has its own when given */
  shown: string[];
  phoneShown?: string[];
  groupings?: Grouping<T>[];
  /** group is how the list is grouped at first, outside first */
  group?: string[];
  /** phoneGroup is the same for phones, when they differ */
  phoneGroup?: string[];
  /** usual is the usual order's column ("-time"), when a column shows it */
  usual?: string;
  /** pageSizes are how many rows a page can have, the usual one in the middle */
  pageSizes?: readonly [number, number, number];
  /** titles: titles can stand on the left, with one's rows beside them */
  titles?: boolean;
  /** orders are what the list can also be sorted by without a column for it */
  orders?: readonly string[];
  /** covers: the list can show covers instead of its table, and does at first */
  covers?: boolean;
  /** cursor: the list only goes on from where it is, so it has no pages */
  cursor?: boolean;
  /** param is the search text's name in the address (default "q"; "" keeps it out of the address) */
  param?: string;
};

export type ListView<T> = ReturnType<typeof useListView<T>>;

export const maxGroups = 3;

export function useListView<T>(config: ListConfig<T>) {
  const device = useDevice();
  const { preferences, saveTable } = useUIPreferences();
  const toast = useToast();
  const saved: TableView = preferences.options?.tables?.[device]?.[config.id] ?? {};
  const save = (change: TableView) => void saveTable(device, config.id, change).catch((e) => toast.fromError(e));

  const [name, ...rest] = config.columns;
  const usualColumns = (device === "phone" && config.phoneShown) || config.shown;
  const wanted = saved.columns?.length ? saved.columns : usualColumns;
  const optional = wanted.map((id) => rest.find((c) => c.id === id)).filter((c): c is Column<T> => !!c);
  const groupings = config.groupings ?? [];
  const groupIds = saved.group ? (saved.group === "-" ? [] : saved.group.split(",")) : (device === "phone" && config.phoneGroup) || config.group || [];
  const groups = groupIds.map((id) => groupings.find((g) => g.id === id)).filter((g): g is Grouping<T> => !!g).slice(0, maxGroups);
  const sortId = (saved.sort ?? "").replace(/^-/, "");
  const sort = config.orders?.includes(sortId) || config.columns.some((c) => c.sort && c.id === sortId) ? saved.sort! : "";

  const inAddress = config.param !== "";
  const [param, setParam] = useQueryParam(config.param || "q");
  const [own, setOwn] = useState("");
  const text = inAddress ? param : own;
  const [page, setPage] = useState(1);
  // a different search, order or grouping starts from the first page
  const pageSizes = config.pageSizes ?? usualSizes;
  const pageSize = pageSizes.find((n) => n === saved.size) ?? pageSizes[1];
  const start = `${pageSize}|${text}|${sort}|${groups.map((g) => g.id).join()}`;
  const [pageOf, setPageOf] = useState(start);
  if (pageOf !== start) {
    setPageOf(start);
    setPage(1);
  }
  const titlesLeft = !!config.titles && groups[0]?.id === "title" && saved.titles !== "inside";
  return {
    config,
    device,
    phone: device === "phone",
    /** columns are the ones shown, the name first */
    columns: [name, ...optional],
    /** drawn leaves out the title when the rows stand under it */
    drawn: [name, ...optional.filter((c) => c.id !== "title" || !groups.some((g) => g.id === "title"))],
    more: rest.filter((c) => !optional.includes(c)),
    setColumns: (ids: string[]) => save({ columns: [name.id, ...ids] }),
    resetColumns: () => save({ columns: undefined, scroll: undefined, size: undefined, widths: undefined }),
    /** widths are the columns' own widths in pixels, empty until one was dragged */
    widths: saved.widths ?? {},
    setWidths: (widths: Record<string, number>) => save({ widths }),
    pageSizes,
    pageSize,
    setPageSize: (n: number) => save({ size: n === pageSizes[1] ? undefined : n }),
    sort,
    setSort: (s: string) => save({ sort: s || undefined }),
    groups,
    /** rowGroups are the groups inside the table: titles on the left are not */
    rowGroups: titlesLeft ? groups.slice(1) : groups,
    setGroups: (ids: string[]) => save({ group: ids.join(",") || "-" }),
    resetGroups: () => save({ group: undefined, titles: undefined }),
    titlesLeft,
    setTitlesLeft: (on: boolean) => save({ titles: on ? undefined : "inside" }),
    /** endless loads more on scrolling; phones and lists with titles on the left always do */
    endless: !!config.cursor || device === "phone" || titlesLeft || saved.scroll === "endless",
    setEndless: (on: boolean) => save({ scroll: on ? "endless" : undefined }),
    /** covers: covers stand in place of the table */
    covers: !!config.covers && saved.view !== "table",
    setCovers: (on: boolean) => save({ view: on ? undefined : "table" }),
    text,
    setText: inAddress ? setParam : setOwn,
    page,
    setPage: setPage as (n: number) => void,
  };
}

export type RowKey = { key: string; /** of is the title it belongs to */ of?: string };

/** ListSource is where a DataList's rows come from: a whole list in the browser, or pages from the server. */
export type ListSource<T> = {
  /** rows are the ones on screen, in order */
  rows: T[];
  /** found is how many the search found, total how many there are */
  found: number;
  total: number;
  loading?: boolean;
  error?: unknown;
  pageSize: number;
  /** more loads the next rows of an endless list */
  more?: () => void;
  /** keys lists every row the search found, also those not loaded */
  keys: () => Promise<RowKey[]>;
  /** reveal brings a row on screen: its page, or enough rows to reach it */
  reveal?: (key: string) => void;
};

const usualSizes = [25, 50, 100] as const;
/** chunk is how many rows an endless list adds at a time. */
export const chunk = 100;

/** useLocalList filters, sorts and pages a list the browser has all of. */
export function useLocalList<T>(view: ListView<T>, { rows, rowKey, titleOf, filters = [], words, loading, error }: {
  rows: readonly T[] | undefined;
  rowKey: (row: T) => string;
  titleOf?: (row: T) => string;
  filters?: FilterField<T>[];
  /** words is the text plain words are looked for in (default: every column's) */
  words?: (row: T) => string;
  loading?: boolean;
  error?: unknown;
}): ListSource<T> {
  const all = rows ?? [];
  const { columns } = view.config;
  const found = useMemo(
    () => sortRows(filterRows(all, view.text, filters, words ?? ((r) => columns.map((c) => c.text(r)).join("\n"))), columns, view.sort, view.rowGroups),
    // filters and columns are made anew on every render; what they say depends on the rows
    [rows, view.text, view.sort, view.rowGroups.map((g) => g.id).join(), filters.length],
  );
  const [limit, setLimit] = useState(chunk);
  const { pageSize } = view;
  useEffect(() => setLimit(chunk), [view.text, view.sort]);
  const more = useCallback(() => setLimit((n) => n + chunk), []);
  const from = (view.page - 1) * pageSize;
  return {
    rows: view.endless ? found.slice(0, limit) : found.slice(from, from + pageSize),
    found: found.length,
    total: all.length,
    loading: loading && !rows,
    error,
    pageSize,
    more: view.endless && limit < found.length ? more : undefined,
    keys: async () => found.map((r) => ({ key: rowKey(r), of: titleOf?.(r) })),
    reveal: (key) => {
      const i = found.findIndex((r) => rowKey(r) === key);
      if (i < 0) return;
      if (view.endless) setLimit((n) => Math.max(n, i + chunk));
      else view.setPage(Math.floor(i / pageSize) + 1);
    },
  };
}
