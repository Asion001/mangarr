import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import clsx from "clsx";
import { ArrowDown, ArrowUp, Columns3, GripVertical, Layers, LayoutGrid, List } from "lucide-react";
import { t } from "../../lib/i18n/core";
import { maxGroups, type ListView } from "../../lib/listView";
import { Button, Segmented, Sheet, sheetRow, Switch, TextButton } from "../ui";
import { Panel } from "../Panel";
import { Popover } from "../Popover";
import type { RowAction } from "./actions";
import { SortFold } from "./filters";

type Item = { id: string; label: string; note?: string };

/** OrderList is a list of things in an order: drag the handle, press the arrows, or use the arrow keys on the handle. */
function OrderList({ items, onOrder, onOff, large }: { items: Item[]; onOrder: (ids: string[]) => void; onOff: (id: string) => void; large?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ id: string; ids: string[] }>();
  const ids = drag?.ids ?? items.map((i) => i.id);
  const place = (id: string, to: number, from = ids) => {
    const next = from.filter((x) => x !== id);
    next.splice(Math.max(0, Math.min(to, next.length)), 0, id);
    return next;
  };
  const move = (e: PointerEvent) => {
    if (!drag || !box.current) return;
    const rect = box.current.getBoundingClientRect();
    const to = Math.floor((e.clientY - rect.top) / (rect.height / items.length));
    const next = place(drag.id, to);
    if (next.join() !== drag.ids.join()) setDrag({ id: drag.id, ids: next });
  };
  const drop = () => {
    if (drag && drag.ids.join() !== items.map((i) => i.id).join()) onOrder(drag.ids);
    setDrag(undefined);
  };
  const arrow = "inline-flex size-6 items-center justify-center rounded text-muted hover:text-fg disabled:opacity-30";
  return (
    <div ref={box}>
      {ids.map((id, i) => {
        const it = items.find((x) => x.id === id)!;
        const step = (by: number) => i + by >= 0 && i + by < ids.length && onOrder(place(id, i + by));
        const key = (e: KeyboardEvent) => {
          if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
          e.preventDefault();
          step(e.key === "ArrowUp" ? -1 : 1);
        };
        const handle = (
          <button type="button" aria-label={t("Move {name}", { name: it.label })} onKeyDown={key} onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); setDrag({ id, ids }); }} onPointerMove={move} onPointerUp={drop} onPointerCancel={() => setDrag(undefined)} className={clsx("inline-flex shrink-0 cursor-grab touch-none items-center justify-center text-muted", large ? "size-11 -ml-3" : "size-6")}>
            <GripVertical className={large ? "size-5" : "size-3.5"} />
          </button>
        );
        return large ? (
          <div key={id} className={clsx("flex min-h-14 items-center gap-1 border-b border-border", drag?.id === id && "bg-panel-2")}>
            {handle}
            <OnOff item={it} on onChange={() => onOff(id)} />
          </div>
        ) : (
          <div key={id} className={clsx("flex h-7.5 items-center gap-1.5 rounded text-sm", drag?.id === id ? "bg-panel-2" : "hover:bg-panel-2")}>
            {handle}
            <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5"><input type="checkbox" className="size-4 accent-(--color-accent)" checked onChange={() => onOff(id)} /><span className="truncate">{it.label}</span></label>
            <button type="button" className={arrow} aria-label={t("Move {name} up", { name: it.label })} disabled={i === 0} onClick={() => step(-1)}><ArrowUp className="size-3.5" /></button>
            <button type="button" className={arrow} aria-label={t("Move {name} down", { name: it.label })} disabled={i === ids.length - 1} onClick={() => step(1)}><ArrowDown className="size-3.5" /></button>
          </div>
        );
      })}
    </div>
  );
}

/** OnOff is a phone's row with a switch at its end; all of it can be pressed. */
function OnOff({ item, on, onChange, disabled }: { item: Item; on: boolean; onChange: () => void; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} disabled={disabled} onClick={onChange} className="flex min-h-14 min-w-0 flex-1 items-center gap-3 text-left disabled:opacity-50">
      <span className="min-w-0 flex-1"><span className="block text-base">{item.label}</span>{item.note && <span className="block truncate text-sm text-muted">{item.note}</span>}</span>
      <span aria-hidden className={clsx("relative h-7 w-12 shrink-0 rounded-full transition-colors", on ? "bg-ok" : "bg-border")}><span className={clsx("absolute top-1 size-5 rounded-full bg-white transition-all", on ? "left-6" : "left-1")} /></span>
    </button>
  );
}

const Heading = ({ children, large }: { children: ReactNode; large?: boolean }) => <div className={clsx("font-semibold text-muted", large ? "pb-1 pt-4 text-sm" : "pb-1 pt-2 text-xs")}>{children}</div>;

function Off({ items, onPick, large, disabled }: { items: Item[]; onPick: (id: string) => void; large?: boolean; disabled?: boolean }) {
  return items.map((it) =>
    large ? (
      <div key={it.id} className="flex border-b border-border"><OnOff item={it} on={false} disabled={disabled} onChange={() => onPick(it.id)} /></div>
    ) : (
      <label key={it.id} className={clsx("flex h-7.5 items-center gap-2.5 rounded pl-7.5 text-sm hover:bg-panel-2", disabled ? "opacity-50" : "cursor-pointer")}><input type="checkbox" className="size-4 accent-(--color-accent)" checked={false} disabled={disabled} onChange={() => onPick(it.id)} />{it.label}</label>
    ),
  );
}

/** ColumnChoices turns a list's columns on and off and orders them. first is a row to show what each would say. */
function ColumnChoices<T>({ view, first, large }: { view: ListView<T>; first?: T; large?: boolean }) {
  const [name, ...shown] = view.columns;
  const item = (c: (typeof shown)[number]): Item => ({ id: c.id, label: c.label, note: large && first ? c.text(first) || "—" : undefined });
  const ids = shown.map((c) => c.id);
  return (
    <>
      <Heading large={large}>{large ? t("Shown, hold and drag to move") : t("Shown")}</Heading>
      {!large && <div className="flex h-7.5 items-center gap-2.5 pl-7.5 text-sm text-muted"><input type="checkbox" className="size-4 accent-(--color-accent)" checked disabled aria-label={name.label} /><span className="flex-1">{name.label}</span><span className="text-xs">{t("always first")}</span></div>}
      <OrderList items={shown.map(item)} onOrder={view.setColumns} onOff={(id) => view.setColumns(ids.filter((x) => x !== id))} large={large} />
      {view.more.length > 0 && <Heading large={large}>{t("More")}</Heading>}
      <Off items={view.more.map(item)} onPick={(id) => view.setColumns([...ids, id])} large={large} />
    </>
  );
}

export function GroupChoices<T>({ view, large }: { view: ListView<T>; large?: boolean }) {
  const ids = view.groups.map((g) => g.id);
  const rest = (view.config.groupings ?? []).filter((g) => !ids.includes(g.id));
  return (
    <>
      {ids.length > 0 && <Heading large={large}>{t("Grouped by, outside first")}</Heading>}
      <OrderList items={view.groups} onOrder={view.setGroups} onOff={(id) => view.setGroups(ids.filter((x) => x !== id))} large={large} />
      {rest.length > 0 && <Heading large={large}>{ids.length ? t("Add a level") : t("Group by")}</Heading>}
      <Off items={rest} onPick={(id) => view.setGroups([...ids, id])} large={large} disabled={ids.length >= maxGroups} />
      {view.config.titles && ids[0] === "title" && !large && (
        <label className="mt-2 flex cursor-pointer gap-2.5 border-t border-border pt-3 text-sm">
          <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-(--color-accent)" checked={view.titlesLeft} onChange={(e) => view.setTitlesLeft(e.target.checked)} />
          <span><span className="block font-medium">{t("Titles on the left")}</span><span className="block text-xs text-muted">{t("Turn off to open titles inside the list, several at once.")}</span></span>
        </label>
      )}
    </>
  );
}

/** PageChoices is how a list goes on past its first rows: loading more on scrolling, or pages of a size. */
export function PageChoices<T>({ view, label }: { view: ListView<T>; /** label is what a page has: "Rows on a page" */ label: string }) {
  return (
    <div className="flex flex-col gap-3">
      <Switch checked={view.endless} onChange={view.setEndless} label={t("Infinite scroll")} />
      {!view.endless && (
        <div className="flex items-center justify-between gap-3 text-sm">
          <span>{label}</span>
          <Segmented label={label} value={String(view.pageSize)} onChange={(n) => view.setPageSize(Number(n))} options={view.pageSizes.map((n) => ({ value: String(n), label: String(n) }))} />
        </div>
      )}
    </div>
  );
}

/** HeaderMenus are the two small buttons at the end of a table's header: how rows are grouped, and which columns show. */
export function HeaderMenus<T>({ view, className }: { view: ListView<T>; className?: string }) {
  const [open, setOpen] = useState<"" | "group" | "columns">("");
  const groupButton = useRef<HTMLButtonElement>(null);
  const columnButton = useRef<HTMLButtonElement>(null);
  const close = () => setOpen("");
  const total = view.config.columns.length;
  const canGroup = !!view.config.groupings?.length;
  const icon = (on: boolean) => clsx("inline-flex size-6.5 items-center justify-center rounded hover:bg-panel-2 hover:text-fg", on ? "bg-panel-2 text-fg" : "text-muted");
  const foot = "sticky bottom-0 flex items-center gap-3 border-t border-border bg-panel px-3.5 py-2.5";
  return (
    <span className={clsx("inline-flex items-center gap-1 normal-case tracking-normal", className)}>
      {canGroup && <button ref={groupButton} type="button" title={t("Group by")} aria-label={t("Group by")} aria-expanded={open === "group"} onClick={() => setOpen(open === "group" ? "" : "group")} className={icon(open === "group")}><Layers className="size-4" /></button>}
      {total > 1 && <button ref={columnButton} type="button" title={t("Table settings")} aria-label={t("Table settings")} aria-expanded={open === "columns"} onClick={() => setOpen(open === "columns" ? "" : "columns")} className={icon(open === "columns")}><Columns3 className="size-4" /></button>}
      {open === "group" && (
        <Popover anchor={groupButton} label={t("Group by")} onClose={close} className="w-72 font-normal text-fg">
          <div className="px-3.5 pb-3 pt-3">
            <h2 className="text-sm font-semibold">{t("Group by")}</h2>
            <GroupChoices view={view} />
          </div>
          <div className={foot}>
            {view.groups.length > 0 && <TextButton className="text-xs" onClick={() => view.setGroups([])}>{t("No grouping")}</TextButton>}
            <button type="button" className="text-xs text-muted hover:text-fg" onClick={view.resetGroups}>{t("Reset")}</button>
            <span className="flex-1" />
            <Button size="sm" onClick={close}>{t("Done")}</Button>
          </div>
        </Popover>
      )}
      {open === "columns" && (
        <Popover anchor={columnButton} label={t("Table settings")} onClose={close} className="w-72 font-normal text-fg">
          <div className="px-3.5 pb-3 pt-3">
            <div className="flex items-baseline justify-between"><h2 className="text-sm font-semibold">{t("Table settings")}</h2><span className="text-xs text-muted">{t("{shown} of {total}", { shown: view.columns.length, total })}</span></div>
            <ColumnChoices view={view} />
          </div>
          {/* the columns scroll above these when there are many */}
          <div className="sticky bottom-0 border-t border-border bg-panel">
            {!view.titlesLeft && !view.config.cursor && <div className="px-3.5 pt-3"><PageChoices view={view} label={t("Rows on a page")} /></div>}
            <div className="flex items-center gap-3 px-3.5 py-2.5">
              <TextButton className="text-xs" onClick={view.resetColumns}>{t("Reset to default")}</TextButton>
              <span className="flex-1" />
              <Button size="sm" onClick={close}>{t("Done")}</Button>
            </div>
          </div>
        </Popover>
      )}
    </span>
  );
}

const barButton = "inline-flex h-10 min-w-0 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-border bg-panel-2 px-3 text-sm font-medium hover:bg-border [&>svg]:size-4 [&>svg]:shrink-0";

export type SortOption = { id: string; label: string; /** fixed: it goes one way only */ fixed?: boolean };

/** SortChoices are the orders of a list as rows; pressing the chosen one turns it around. */
export function SortChoices({ options, now, down, pick, className }: { options: readonly SortOption[]; now: string; down: boolean; pick: (id: string) => void; className?: string }) {
  const Arrow = down ? ArrowDown : ArrowUp;
  return (
    <div role="group" aria-label={t("Sort by")} className={clsx("flex flex-col", className)}>
      {options.map((o) => {
        const on = o.id === now;
        return <button key={o.id} type="button" aria-pressed={on} onClick={() => pick(o.id)} className={clsx("inline-flex h-8.5 shrink-0 items-center justify-between rounded-md px-2.5 text-sm hover:bg-panel-2", on && "bg-panel-2")}>{o.label}{on && !o.fixed && <Arrow role="img" aria-label={down ? t("Descending") : t("Ascending")} className="size-4 text-accent-2" />}</button>;
      })}
      {options.some((o) => !o.fixed) && <p className="w-full px-2.5 pt-2 text-xs text-muted">{t("Press the chosen one again to turn it around.")}</p>}
    </div>
  );
}

/** SortButton stands beside a list's search and says what it is sorted by; children are what its menu holds instead of only the orders. */
export function SortButton({ options, now, down, pick, text, title, width = "w-60", children }: { options: readonly SortOption[]; now: string; down: boolean; pick: (id: string) => void; /** text says the order when its label doesn't say enough */ text?: string; title?: string; width?: string; children?: (choices: ReactNode) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const chosen = options.find((o) => o.id === now);
  const Arrow = down || chosen?.fixed ? ArrowDown : ArrowUp;
  const says = text ?? chosen?.label ?? "";
  const choices = <SortChoices options={options} now={now} down={down} pick={pick} className={children && "w-48 shrink-0"} />;
  return (
    <div ref={ref} className="relative flex min-w-0">
      <button type="button" aria-haspopup="dialog" aria-expanded={open} aria-label={`${t("Sort")}: ${says}${chosen?.fixed ? "" : `, ${down ? t("Descending") : t("Ascending")}`}`} title={t("Sort")} onClick={() => setOpen(!open)} className={clsx(barButton, "shrink!")}>
        <Arrow aria-hidden />
        <span className="truncate">{says}</span>
      </button>
      {open && <Panel title={title ?? t("Sort by")} anchor={ref} onClose={() => setOpen(false)} className={clsx(width, "p-2")}>{children ? children(choices) : choices}</Panel>}
    </div>
  );
}

/** ViewMenu switches a list between covers and its table; children are more about how the covers stand. */
export function ViewMenu({ covers, setCovers, children }: { covers: boolean; setCovers: (on: boolean) => void; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={button} type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)} className={barButton}>{covers ? <LayoutGrid /> : <List />}{t("View")}</button>
      {open && (
        <Popover anchor={button} label={t("View")} onClose={() => setOpen(false)} className="w-72">
          <div className="p-3.5"><Segmented label={t("View")} value={covers ? "covers" : "table"} onChange={(v) => setCovers(v === "covers")} options={[{ value: "covers", label: t("Covers") }, { value: "table", label: t("Table") }]} /></div>
          {children}
        </Popover>
      )}
    </>
  );
}

/** viewAction is the same switch in a phone's menu. */
export const viewAction = (covers: boolean, setCovers: (on: boolean) => void): RowAction => covers
  ? { label: t("Show as a table"), icon: <List className="size-4" />, run: () => setCovers(false) }
  : { label: t("Show as covers"), icon: <LayoutGrid className="size-4" />, run: () => setCovers(true) };

/** ViewSort is a list's order as the first row of a phone's filters. */
export function ViewSort<T>({ view }: { view: ListView<T> }) {
  const now = view.sort.replace(/^-/, "");
  const down = view.sort.startsWith("-");
  const columns = view.config.columns.filter((c) => c.sort);
  if (!columns.length) return null;
  return (
    <SortFold
      options={[{ id: "", label: t("Usual order") }, ...columns]}
      now={now}
      down={down}
      usual={!now}
      pick={(id) => view.setSort(!id ? "" : id === now ? (down ? id : `-${id}`) : columns.find((c) => c.id === id)?.desc ? `-${id}` : id)}
    />
  );
}

/** SortSheet picks what a phone's list is ordered by. */
export function SortSheet<T>({ view, onClose }: { view: ListView<T>; onClose: () => void }) {
  const row = (on: boolean) => clsx(sheetRow, "justify-between", on && "bg-accent/15 font-medium");
  const now = view.sort;
  return (
    <Sheet title={t("Sort by")} onClose={onClose}>
      <button type="button" aria-pressed={!now} className={row(!now)} onClick={() => { view.setSort(""); onClose(); }}>{t("Usual order")}</button>
      {view.config.columns.filter((c) => c.sort).map((c) => {
        const on = now.replace(/^-/, "") === c.id;
        const down = now.startsWith("-");
        return (
          <button key={c.id} type="button" aria-pressed={on} className={row(on)} onClick={() => view.setSort(on ? (down ? c.id : `-${c.id}`) : c.desc ? `-${c.id}` : c.id)}>
            {c.label}
            {on && <span role="img" aria-label={down ? t("Descending") : t("Ascending")} className="text-accent-2">{down ? <ArrowDown className="size-5" /> : <ArrowUp className="size-5" />}</span>}
          </button>
        );
      })}
      <p className="px-2 pt-2 text-sm text-muted">{t("Tap the chosen one again to turn it around.")}</p>
    </Sheet>
  );
}

const bottom = "h-12! text-base!";

export function GroupSheet<T>({ view, onClose }: { view: ListView<T>; onClose: () => void }) {
  return (
    <Sheet full title={t("Group by")} onClose={onClose} footer={<><Button className={bottom} onClick={view.resetGroups}>{t("Reset")}</Button><Button className={bottom} variant="primary" onClick={onClose}>{t("Done")}</Button></>}>
      <GroupChoices view={view} large />
      {view.config.titles && view.groups[0]?.id === "title" && <div className="flex border-b border-border"><OnOff item={{ id: "titles", label: t("Titles first"), note: t("Open a title to see its rows") }} on={view.titlesLeft} onChange={() => view.setTitlesLeft(!view.titlesLeft)} /></div>}
    </Sheet>
  );
}

export function ColumnSheet<T>({ view, first, onClose }: { view: ListView<T>; first?: T; onClose: () => void }) {
  return (
    <Sheet full title={t("Details in each row")} onClose={onClose} footer={<><Button className={bottom} onClick={view.resetColumns}>{t("Reset")}</Button><Button className={bottom} variant="primary" onClick={onClose}>{t("Done")}</Button></>}>
      <ColumnChoices view={view} first={first} large />
    </Sheet>
  );
}
