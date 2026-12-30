// Columns, groupings and the order they put rows in.
import type { ReactNode } from "react";
import { getLocale } from "./i18n/core";

export type SortValue = string | number | null | undefined;

/** Column is something a list can show about a row. The first one is the row's name and always shown first. */
export type Column<T> = {
  id: string;
  label: string;
  /** text is the value in words: phone rows show it, and tables without a cell */
  text: (row: T) => string;
  cell?: (row: T) => ReactNode;
  /** sort is what pressing the title orders by; "server" when the server does it */
  sort?: ((row: T) => SortValue) | "server";
  /** desc: the first press puts the largest or newest first */
  desc?: boolean;
  right?: boolean;
  className?: string;
  /** badge: on a phone it stands at the right of the row instead of in the line below the name */
  badge?: boolean;
  /** below: on a phone it is drawn like this in a line of its own under the others, like a row of badges */
  below?: (row: T) => ReactNode;
  /** tone colors the text on a phone */
  tone?: (row: T) => string | undefined;
  /** alone: the text says what it is by itself, so a phone sheet leaves the label out */
  alone?: boolean;
};

/** Grouping is something rows can be put together by. */
export type Grouping<T> = {
  id: string;
  label: string;
  /** key is the same for rows that belong together */
  key: (row: T) => string;
  head: (row: T) => ReactNode;
  /** order puts the groups in order (default: by key) */
  order?: (row: T) => SortValue;
  desc?: boolean;
  /** coverOf is the series whose cover the group shows */
  coverOf?: (row: T) => number | null | undefined;
};

/** nextSort is what pressing a column's title does: that column, then the other way round, then the usual order. */
export function nextSort(current: string, column: { id: string; desc?: boolean }, usual = ""): string {
  const first = column.desc ? `-${column.id}` : column.id;
  const flipped = column.desc ? column.id : `-${column.id}`;
  const now = current || usual;
  if (now === first) return flipped;
  return now === flipped ? "" : first;
}

/** compareValues orders two values; empty ones come last whichever way it goes. */
export function compareValues(a: SortValue, b: SortValue, desc = false): number {
  const noA = a === null || a === undefined || a === "" || Number.isNaN(a);
  const noB = b === null || b === undefined || b === "" || Number.isNaN(b);
  if (noA || noB) return noA && noB ? 0 : noA ? 1 : -1;
  const by = typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), getLocale(), { numeric: true, sensitivity: "base" });
  return desc ? -by : by;
}

/** sortRows puts rows in groups, then by the chosen column; the rest keeps its order. */
export function sortRows<T>(rows: readonly T[], columns: readonly Column<T>[], sort: string, groups: readonly Grouping<T>[]): T[] {
  const desc = sort.startsWith("-");
  const by = columns.find((c) => c.id === sort.replace(/^-/, ""))?.sort;
  if (typeof by !== "function" && !groups.length) return [...rows];
  return [...rows].sort((a, b) => {
    for (const g of groups) {
      const order = compareValues((g.order ?? g.key)(a), (g.order ?? g.key)(b), g.desc) || compareValues(g.key(a), g.key(b));
      if (order) return order;
    }
    return typeof by === "function" ? compareValues(by(a), by(b), desc) : 0;
  });
}
